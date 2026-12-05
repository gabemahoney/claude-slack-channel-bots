/** Production engine + server adapter, retained journals and authoritative AD facts. */
import type { Client, SendKeysParams } from 'agent-director'
import { describe, expect, test } from 'bun:test'
import { _buildReconnectSessionAdapter, _setDeliveryLifecycle } from '../src/server.ts'
import { applyDeliveryOwnRowRead, clearNotConnectedEpisodes, forgetNotConnectedEpisode, reconnectMcpWithCause, restartCapReachedNoticeText, setDeliveryPersonaLookup, startupSessionManager, launchSession, waitForWaitingAndReconnectWithCause, SPAWN_ACTION_RECONNECT_DISABLED } from '../src/session-manager.ts'
import { createDeliveryAdScope } from '../src/delivery-ad-scope.ts'
import { createDeliveryLifecycle, NOT_NOW_RETRY_MS } from '../src/delivery-lifecycle.ts'
import { RESTART_FAILURE_CAP, recordLaunchResultOutsideRestartWork, scheduleRestart } from '../src/restart.ts'
import { getFailureCount, nextBackoffDelay } from '../src/backoff.ts'
import { DELIVERY_ROW_POLL_MS } from '../src/delivery-engine.ts'
import { COVERED_RECONNECT_RECONCILE_MS } from '../src/delivery-constants.ts'
import { buildCoveredRecoveryUnconfirmedNotice, COVERED_DELIVERY_RETRY_MS } from '../src/covered-delivery.ts'
import { latchRowStateRead } from '../src/conflict-latch.ts'
import { registerSession, unregisterSession } from '../src/registry.ts'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { expectPendingOnlyWatch, makeRecoveryHarness, personaOf, personaRow, recordCallOrder, retryNow, retryWaitMs } from './test-helpers/recovery-harness.ts'
import { cannedBusyResult, cannedDeliveryLookup, cannedSpawnResult, cannedStatusResult, errCallTimeout, errCwdNotFound, errInstanceIdCollision, errInvalidFlags, errJsonlMissing, errJsonlNeverWritten, errNoSessionId, errSpawnNotFound, errSpawnNotPausableExitUncertain, errTmuxSessionConflict, errTmuxSessionCreate } from './test-helpers/agent-director-stub.ts'
import { CI_AD_RUNTIME_VERSION, COVERED_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { makeTransport, makeSessionServer } from './test-helpers/persona-routing-harness.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

describe('b.1w4 reconnect regression', () => {
  test.each(['restart-required', 'stale conversation', 'exhausted resume'] as const)('A: retryDisabled from %s is never answered or counted as retrying and promises no timer', async reason => {
    const h = makeRecoveryHarness({ personas: [{}], harnessNow: true })
    const key = h.keys[0]!
    const row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    // The stale route belongs to the ladder's first row. AD replaces that
    // conversation before reconnect's required fresh read.
    let starting = false, startupReads = 0
    h.script({ binaryVersion: reason === 'restart-required' ? CI_AD_RUNTIME_VERSION : COVERED_AD_VERSION,
      spawnFn: () => { throw errInstanceIdCollision() },
      getFn: () => reason === 'stale conversation' && starting && startupReads++ === 0 ? { ...row, session_id: 'old-conversation' } : row,
      statusFn: () => cannedStatusResult({ state: 'waiting' }),
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const arrange = () => {
      if (reason === 'stale conversation') {
        life.observeRow(key, { state: 'waiting', session_id: 'old-conversation' })
        life.requestCoveredReconnect(key, 'old-route', 'old-conversation')
      }
      if (reason === 'exhausted resume') {
        const run = life.beginCoveredReconnect(key, row.session_id)!
        run.resumeAttempt = { instance: row.instance_id, rowStartedAt: row.started_at, unknown: true, reconcileBy: h.clock.now() - 1 }
      }
    }
    try {
      arrange()
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient', retryDisabled: true })
      arrange(); starting = true
      const result = await startupSessionManager(h.config, { concurrency: 1 })
      expect(result.perPersona).toHaveLength(1)
      expect(result.perPersona).toEqual([{ key, action: SPAWN_ACTION_RECONNECT_DISABLED }])
      expect({ notReconnected: result.notReconnected, succeeded: result.succeeded, failed: result.failed })
        .toEqual({ notReconnected: 1, succeeded: 0, failed: 0 })
      expect(life.deferred(key)).toBeUndefined()
      expect(h.controller.isArmed(key)).toBe(false)
      expect(h.stub.calls.pauseCalls).toEqual([]); expect(h.stub.calls.resumeCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.sendKeysCalls).toEqual([])
      assertNoLeak([result, h.errors, h.notices])
      expect({
        retrying: result.retrying,
        retryingPersonas: result.perPersona.filter(p => p.action === 'retrying'),
        timerPromises: h.errors.filter(line => line.includes('the per-persona deferred-reconnect timer owns its retry')),
      }).toEqual({ retrying: 0, retryingPersonas: [], timerPromises: [] })
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['wait result', 'working ladder', 'launchSession waiting', 'launchSession working'] as const)('A: %s preserves disabled reconnect metadata without claiming success or a retry owner', async entry => {
    const h = makeRecoveryHarness({ personas: [{}], harnessNow: true })
    const key = h.keys[0]!
    const waiting = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    let reads = 0
    h.script({ binaryVersion: CI_AD_RUNTIME_VERSION,
      spawnFn: () => { throw errInstanceIdCollision() },
      // Only the collision ladder sees working. Its sweep/status and fresh
      // upgrade/reconnect reads then observe AD's waiting transition.
      getFn: () => ++reads === 1 && (entry === 'working ladder' || entry === 'launchSession working') ? { ...waiting, state: 'working' } : waiting,
      statusFn: () => cannedStatusResult({ state: 'waiting' }),
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    try {
      if (entry === 'wait result') {
        expect(await waitForWaitingAndReconnectWithCause(key, h.config))
          .toEqual({ outcome: 'transient', retryDisabled: true, lastRead: latchRowStateRead('waiting') })
      } else if (entry === 'working ladder') {
        expect(await h.drive(h.launch(key))).toEqual({ key, action: SPAWN_ACTION_RECONNECT_DISABLED })
      } else {
        expect(await h.drive(launchSession(key, h.config))).toBe('skipped')
      }
      expect(getFailureCount(key)).toBe(0)
      expect(h.controller.isArmed(key)).toBe(false); expect(life.deferred(key)).toBeUndefined()
      expect(h.stub.calls.pauseCalls).toEqual([]); expect(h.stub.calls.resumeCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.sendKeysCalls).toEqual([])
      expect(h.errors.filter(line => line.includes('the per-persona deferred-reconnect timer owns its retry'))).toEqual([])
      assertNoLeak([h.errors, h.notices])
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test('B: exit_uncertain follows the known-cause row reread without a raw covered-reconnect error log', async () => {
    const h = makeRecoveryHarness({ personas: [{}], harnessNow: true })
    const key = h.keys[0]!
    let paused = false, afterPauseReads = 0
    const row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (paused) afterPauseReads++; return { ...row, state: paused ? 'working' : 'waiting' } },
      pauseFn: () => { paused = true; throw errSpawnNotPausableExitUncertain() },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    try {
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(life.deferred(key)).toEqual({ due: false })
      expect(life.owner(key)).toBe('free')
      expect(h.stub.calls.resumeCalls).toEqual([]); expect(h.stub.calls.sendKeysCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.spawnCalls).toEqual([])
      expect(getFailureCount(key)).toBe(0)
      assertNoLeak([h.errors, h.notices])
      expect({ afterPauseReads, rawFailures: h.errors.filter(line => line.includes('ErrSpawnNotPausable')) })
        .toEqual({ afterPauseReads: 1, rawFailures: [] })
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })
})

describe('b.6hj CR1 interrupted conditional reconnect', () => {
  test.each(['ended', 'pending'] as const)('no-transcript reuse preserves launch failure policy with the row %s', async failedState => {
    // After reconnect hands off, ordinary restart policy replaces finished
    // rows here. This also proves the covered continuation never resumes again.
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true, resumeEnabled: false })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'cr5-counted', transcript_status: 'never_written' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    const reuseTimes: number[] = []
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => row,
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => { expect(params.only_if_waiting).toBe(true); row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { throw errJsonlNeverWritten() },
      spawnFn: params => {
        // The ordinary collision ladder first attempts its plain spawn.
        if (!params.reuse_finished) throw errInstanceIdCollision()
        expect(params.instance_id).toBe(row.instance_id); expect(params.agent).toBe(row.agent)
        reuseTimes.push(h.clock.now())
        if (reuseTimes.length === 1) row = { ...row, state: failedState, launch_started_at: new Date(h.clock.now()).toISOString() }
        throw errTmuxSessionCreate()
      },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    life.setReconnect(async k => { await adapter(k) })
    try {
      await reconnectMcpWithCause(key, latchRowStateRead('waiting'))
      expect(getFailureCount(key)).toBe(1)
      expectPendingOnlyWatch(h, key)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.coveredReconnect(key)).toBeUndefined()
      expect(life.deferred(key)).toBeUndefined()
      // No reconnect-cadence launch competes with the pending-only owner.
      await h.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
      expect(reuseTimes).toHaveLength(1)
      if (failedState === 'pending') {
        for (let refused = 0; refused < 3; refused++) {
          const view = h.controller.view(key)!
          expect(view.dueAt! - h.clock.now()).toBe(refused === 0 ? retryWaitMs(0) - NOT_NOW_RETRY_MS[0] * 2 : retryWaitMs(refused))
          await retryNow(h, key)
          expect(reuseTimes).toHaveLength(1); expect(getFailureCount(key)).toBe(1)
          expectPendingOnlyWatch(h, key)
        }
        row = { ...row, state: 'ended' }
      }
      for (let count = 1; count < RESTART_FAILURE_CAP; count++) {
        const before = reuseTimes.length
        const dueAt = h.controller.view(key)!.dueAt!
        await h.clock.advance(dueAt - h.clock.now() - 1)
        expect(reuseTimes).toHaveLength(before)
        await h.clock.advance(1); await h.settle()
        expect(reuseTimes).toHaveLength(count + 1)
        expect(getFailureCount(key)).toBe(count + 1)
        // Counting also feeds the existing restart backoff arithmetic.
        expect(nextBackoffDelay(key, 1)).toBe(2 ** (count + 1))
      }
      expect(h.capReached).toEqual([key])
      expect(h.notices.filter(n => n.text === restartCapReachedNoticeText())).toHaveLength(1)
      expect(h.controller.isArmed(key)).toBe(false)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length]).toEqual([1, 1])
      expect(reuseTimes).toHaveLength(RESTART_FAILURE_CAP)
      const calls = structuredClone(h.stub.calls), notices = structuredClone(h.notices)
      await h.clock.advance(retryWaitMs(20) * 2)
      expect(h.stub.calls).toEqual(calls); expect(h.notices).toEqual(notices)
      expect(h.capReached).toEqual([key]); expect(life.deferred(key)).toBeUndefined()
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.errors, h.notices])
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test('no-transcript reuse hold retires only its matching covered owner', async () => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'cr5-held', transcript_status: 'never_written' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'original', row.session_id)
    let newer: ReturnType<typeof life.coveredReconnect>
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => row,
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { throw errJsonlNeverWritten() },
      spawnFn: () => {
        life.requestCoveredReconnect(key, 'newer', row.session_id)
        newer = life.coveredReconnect(key)
        throw errInvalidFlags()
      },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    life.setReconnect(async k => { await adapter(k) })
    try {
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toMatchObject({ outcome: 'transient', retryDisabled: true })
      expect(h.invalidFlagsHold.isHeld(key)).toBe(true)
      expect(getFailureCount(key)).toBe(0); expect(h.controller.isArmed(key)).toBe(false)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.coveredReconnect(key)).toBe(newer)
      expect(life.deferred(key)).toBeUndefined()
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(retryWaitMs(20) * 2)
      expect(h.stub.calls).toEqual(calls)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 1])
      assertNoLeak([h.errors, h.notices])
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['timeout', 'unclassified', 'collision', 'directory', 'latched', 'stopping'] as const)('no-transcript reuse keeps the %s outcome under launch policy', async outcome => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'cr5-outcome', transcript_status: 'never_written' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    const recheck = outcome === 'stopping' ? h.recheckAnswers('0.1.0') : undefined
    const retryOwned = ['timeout', 'unclassified', 'collision'].includes(outcome)
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => row,
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => { expect(params.only_if_waiting).toBe(true); row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { throw errJsonlNeverWritten() },
      spawnFn: () => {
        if (outcome === 'timeout') throw errCallTimeout('spawn')
        if (outcome === 'unclassified') throw new Error('unclassified reuse control')
        if (outcome === 'collision') throw errInstanceIdCollision()
        if (outcome === 'directory') throw errCwdNotFound()
        if (outcome === 'latched') throw errTmuxSessionConflict('spawn', 'not-this-launch')
        throw errInvalidFlags('spawn')
      },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    life.setReconnect(async k => { await adapter(k) })
    try {
      const answer = await reconnectMcpWithCause(key, latchRowStateRead('waiting'))
      expect(answer).toMatchObject({ outcome: 'transient', retryDisabled: true })
      if (outcome === 'latched') expect(answer).toMatchObject({ latched: true })
      if (outcome === 'stopping') { expect(answer).toMatchObject({ stopping: true }); expect(recheck!.stops).toHaveLength(1) }
      expect(getFailureCount(key)).toBe(outcome === 'directory' ? 1 : 0)
      expect(h.controller.isArmed(key)).toBe(retryOwned)
      if (retryOwned) expect(h.controller.view(key)).toMatchObject({ mode: 'full', dueAt: retryWaitMs(0) })
      expect(life.coveredReconnectRun(key)).toBeUndefined(); expect(life.deferred(key)).toBeUndefined()
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(retryOwned ? NOT_NOW_RETRY_MS[0] * 2 : retryWaitMs(20) * 2)
      expect(h.stub.calls).toEqual(calls)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 1])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.errors, h.notices])
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each([
    ['startup', errJsonlNeverWritten, 'normal'], ['route', errJsonlNeverWritten, 'normal'],
    ['startup', errJsonlMissing, 'normal'], ['startup', errNoSessionId, 'normal'],
    ['startup', errJsonlMissing, 'teardown'], ['startup', errJsonlMissing, 'conversation-change'],
    ['startup', errJsonlMissing, 'retry-diagnosis'], ['startup', errJsonlMissing, 'cap-during-diagnosis'],
  ] as const)('%s hands the definite no-transcript refusal %s to same-id reuse (%s)', async (trigger, refusal, guard) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    const oldSession = 'cr-jsonl-old'
    let row = personaRow(h, key, { busy_send: 'covered', session_id: oldSession, transcript_status: 'never_written' })
    let original: SendKeysParams | undefined, resumed = false, spawned = false, registered = false, diagnosisRefused = false, capRecorded = false
    const order: string[] = []
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let session = registerSession(persona.working_directory, key, makeTransport('cr-jsonl-old'), makeSessionServer([]))
    const held = () => cannedBusyResult({ instance_id: row.instance_id, session_id: oldSession, class: 'held', final: false,
      reason: trigger === 'route' ? 'route_unavailable' : 'launch_ended', wait: { reason: trigger === 'route' ? 'route_unavailable' : 'launch_ended', since: '' } })
    const delivered = () => cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id, class: 'delivered_confirmed', final: true, reason: 'delivered' })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => {
        if (resumed && !spawned) {
          order.push('diagnosis-get')
          if (guard === 'teardown') engine!.lifecycle.forget(key)
          if (guard === 'conversation-change') row = { ...row, state: 'waiting', session_id: 'independent-conversation' }
          if (guard === 'retry-diagnosis' && !diagnosisRefused) { diagnosisRefused = true; throw errCallTimeout('get') }
          if (guard === 'cap-during-diagnosis' && !capRecorded) {
            capRecorded = true
            for (let count = 0; count < RESTART_FAILURE_CAP; count++) recordLaunchResultOutsideRestartWork(key, false)
          }
        }
        return row
      },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true); order.push('pause')
        row = { ...row, state: 'ended' }; session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: () => {
        order.push('resume'); resumed = true
        if (refusal === errNoSessionId) row = { ...row, session_id: '' }
        throw refusal()
      },
      spawnFn: params => {
        expect(params.instance_id).toBe(row.instance_id); expect(params.agent).toBe(row.agent); expect(params.reuse_finished).toBe(true)
        if (guard === 'retry-diagnosis') {
          expect(order.slice(0, 2)).toEqual(['pause', 'resume'])
          expect(diagnosisRefused).toBe(true)
          expect(order.filter(step => step === 'resume')).toHaveLength(1)
        } else expect(order).toEqual(refusal === errJsonlMissing ? ['pause', 'resume', 'diagnosis-get'] : ['pause', 'resume'])
        order.push('reuse'); spawned = true
        row = { ...row, state: 'pending', session_id: '' }
        return cannedSpawnResult(row.instance_id)
      },
      sendKeysFn: params => {
        if (!original) { original = params; return held() }
        expect(registered).toBe(true)
        expect(params.delivery_request_id).not.toBe(original.delivery_request_id)
        return delivered()
      },
      getDeliveryFn: params => {
        expect(params).toEqual({ caller_uuid: original!.caller_uuid!, delivery_request_id: original!.delivery_request_id! })
        // AD closes Held requests when reuse publishes a fresh conversation.
        // Only this explicit safe-new-id result allows the head to be offered anew.
        return cannedDeliveryLookup(spawned ? cannedBusyResult({ instance_id: row.instance_id, session_id: oldSession,
          class: 'not_started', final: true, reason: 'conversation_replaced', resend_safe: true, retry_with: 'new_id' }) : held())
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
      await engine.accept('head', key); await engine.accept('tail', key); await engine.tick(key)
      if (trigger === 'startup') await reconnectMcpWithCause(key, latchRowStateRead('waiting'), undefined, { isStartup: true })
      if (guard === 'cap-during-diagnosis') {
        expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 0])
        expect(getFailureCount(key)).toBe(RESTART_FAILURE_CAP)
        expect(h.capReached).toEqual([key]); expect(h.notices.map(n => n.text)).toEqual([restartCapReachedNoticeText()])
        expect(engine.lifecycle.coveredReconnectRun(key)).toBeUndefined(); expect(engine.lifecycle.deferred(key)).toBeUndefined()
        const launchCalls = () => [h.stub.calls.pauseCalls, h.stub.calls.resumeCalls, h.stub.calls.spawnCalls, h.stub.calls.sendKeysCalls]
        const calls = structuredClone(launchCalls())
        await h.clock.advance(COVERED_RECONNECT_RECONCILE_MS * 2)
        expect(launchCalls()).toEqual(calls)
        // The queued original request keeps its lookup custody after the
        // launch cap. Its getDelivery stub above verifies the exact pair.
        expect(h.stub.calls.getDeliveryCalls.length).toBeGreaterThan(0)
        expect(getFailureCount(key)).toBe(RESTART_FAILURE_CAP)
        expect(h.notices.map(n => n.text)).toEqual([restartCapReachedNoticeText()])
        expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
        return
      }
      if (guard === 'teardown' || guard === 'conversation-change') {
        expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 0])
        expect(h.notices).toEqual([])
        expect(engine.lifecycle.deferred(key)).toBeUndefined()
        return
      }
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.calls.resumeCalls).toHaveLength(1); expect(h.stub.calls.pauseCalls).toHaveLength(1)
      expect(h.stub.calls.sendKeysCalls).toHaveLength(1)
      expect(engine.lifecycle.coveredReconnectRun(key)).toBeUndefined()
      expect(engine.lifecycle.coveredReconnect(key)).toBeUndefined()
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      row = { ...row, state: 'waiting', session_id: 'cr-jsonl-new' }
      session = registerSession(persona.working_directory, key, makeTransport('cr-jsonl-new'), makeSessionServer([]))
      forgetNotConnectedEpisode(key); registered = true; engine.p(key).connected = true
      for (let elapsed = 0; elapsed < COVERED_DELIVERY_RETRY_MS * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.stub.calls.sendKeysCalls.map(call => call.text)).toEqual(['head', 'head', 'tail'])
      expect(h.stub.calls.sendKeysCalls.filter(call => call.delivery_request_id === original!.delivery_request_id)).toHaveLength(1)
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
      expect(engine.queue.openCount(key)).toBe(0)
      expect(engine.lifecycle.coveredReconnectRun(key)).toBeUndefined()
      expect(engine.lifecycle.coveredReconnect(key)).toBeUndefined()
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      expect(h.notices.map(n => n.text)).not.toContain(buildCoveredRecoveryUnconfirmedNotice({ key, name: persona.name }))
      expect(h.notices).toHaveLength(refusal === errJsonlMissing ? 1 : 0)
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(COVERED_RECONNECT_RECONCILE_MS * 2)
      expect(h.stub.calls).toEqual(calls)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 1])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.errors, engine.errors, h.notices])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  // R5-CR4: the covered reconnect's no-transcript reuse after ErrJsonlMissing
  // reports on the row its diagnosis get read (the newest read before the
  // reuse), not on the matching row its resume was decided on; a diagnosis
  // that read no row gives the no-row clause. The run above, to its reuse.
  test.each([
    ['the other Agent\'s row', 'switch'],
    ['an unreadable Agent\'s row', 'switch'],
    ['its matching row', 'same'],
    ['no row', 'no-row'],
  ] as const)('R5-CR4: startup hands ErrJsonlMissing to same-id reuse and the diagnosis get reads %s: the reuse\'s history clause follows that read', async (label, clause) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    const oldSession = 'cr-r5-old'
    let row = personaRow(h, key, { busy_send: 'covered', session_id: oldSession, transcript_status: 'never_written' })
    let original: SendKeysParams | undefined, resumed = false, spawned = false
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    const session = registerSession(persona.working_directory, key, makeTransport('cr-r5-old'), makeSessionServer([]))
    const held = () => cannedBusyResult({ instance_id: row.instance_id, session_id: oldSession, class: 'held', final: false, reason: 'launch_ended', wait: { reason: 'launch_ended', since: '' } })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => {
        if (!resumed || spawned) return row
        // the diagnosis get, after the resume answered ErrJsonlMissing and before the reuse.
        if (clause === 'no-row') return errSpawnNotFound()
        if (clause === 'same') return row
        return label === 'an unreadable Agent\'s row' ? { ...row, agent: undefined } as unknown as typeof row : { ...row, agent: 'codex' }
      },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => {
        row = { ...row, state: 'ended' }; session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: () => { resumed = true; throw errJsonlMissing() },
      spawnFn: () => {
        spawned = true
        row = { ...row, state: 'pending', session_id: '' }
        return cannedSpawnResult(row.instance_id)
      },
      sendKeysFn: params => {
        if (!original) original = params
        return held()
      },
      getDeliveryFn: () => cannedDeliveryLookup(spawned ? cannedBusyResult({ instance_id: row.instance_id, session_id: oldSession,
        class: 'not_started', final: true, reason: 'conversation_replaced', resend_safe: true, retry_with: 'new_id' }) : held()),
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
      await engine.accept('head', key); await engine.tick(key)
      await reconnectMcpWithCause(key, latchRowStateRead('waiting'), undefined, { isStartup: true })
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 2 && !spawned; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 1])
      expect(h.stub.calls.spawnCalls[0]).toMatchObject({ instance_id: row.instance_id, reuse_finished: true })
      const lines = h.errors.filter(line => line.includes('reuseSpawnForPersona: reuse-spawned ') && line.includes(`instanceId=${row.instance_id} `))
      expect(lines).toHaveLength(1)
      const switchClause = 'earlier history and records stay inspectable; an Agent switch starts a new life and never resumes the earlier conversation, even after switching back'
      if (clause === 'switch') expect(lines[0]!.endsWith(`; ${switchClause}`)).toBe(true)
      else if (clause === 'same') expect(lines[0]!.endsWith('; its Claude row retains its AD life and prior sessions')).toBe(true)
      else expect(lines[0]!.endsWith('; the id had no row when last read (an ordinary fresh spawn), so no prior sessions are kept')).toBe(true)
      assertNoLeak([h.errors, engine.errors, h.notices])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test('unknown-resume reconciliation budget is pinned', () => { expect(COVERED_RECONNECT_RECONCILE_MS).toBe(60_000) })

  test.each(['startup', 'route', 'empty', 'empty-unreadable'] as const)('%s stops unknown-resume polling when every pending observation was missed', async trigger => {
    const empty = trigger.startsWith('empty')
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'cr1-missed-pending', state_changed_at: '2026-12-02T12:00:00Z' })
    let intent: SendKeysParams | undefined, registered = false, releaseCustody = trigger !== 'route'
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let session = registerSession(persona.working_directory, key, makeTransport('cr1-missed-old'), makeSessionServer([]))
    const result = (final = false) => cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id,
      class: final ? 'delivered_confirmed' : 'held', final, reason: final ? 'delivered' : trigger === 'route' ? 'route_unavailable' : 'launch_ended',
      wait: final ? null : { reason: trigger === 'route' ? 'route_unavailable' : 'launch_ended', since: '' } })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { expect(row.state).not.toBe('pending'); return row },
      statusFn: () => { if (registered && trigger === 'empty-unreadable') throw errCallTimeout('status'); return cannedStatusResult({ state: row.state }) },
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, state: 'ended', ended_at: '2026-12-02T12:00:01Z' }
        session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: () => {
        // AD completes the launch and MCP registers before the timeout reply;
        // no reader ever saw the pending launch's now-omitted start.
        row = { ...row, state: 'waiting', ended_at: undefined, launch_started_at: undefined, state_changed_at: '2026-12-02T12:00:03Z' }
        session = registerSession(persona.working_directory, key, makeTransport('cr1-missed-new'), makeSessionServer([]))
        forgetNotConnectedEpisode(key)
        registered = true; engine!.p(key).connected = true
        throw errCallTimeout('resume')
      },
      sendKeysFn: params => {
        if (!intent) { intent = params; return result() }
        expect(registered && releaseCustody).toBe(true)
        return result(true)
      },
      getDeliveryFn: params => {
        expect(params).toEqual({ caller_uuid: intent!.caller_uuid!, delivery_request_id: intent!.delivery_request_id! })
        return cannedDeliveryLookup(result(registered && releaseCustody))
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(h, k))
      if (!empty) {
        await engine.accept('head', key); await engine.accept('tail', key); await engine.tick(key)
        expect(h.stub.calls.sendKeysCalls).toHaveLength(1)
      }
      if (trigger !== 'route') expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      // A newer identity must survive the old operation's terminal cleanup.
      if (empty) engine.lifecycle.requestCoveredReconnect(key, 'newer-request', row.session_id)
      const newerRequest = empty ? engine.lifecycle.coveredReconnect(key) : undefined
      // Well beyond the intended finite reconciliation window; all progress
      // is autonomous, including the lifecycle's empty-queue timer handoff.
      for (let elapsed = 0; elapsed < COVERED_RECONNECT_RECONCILE_MS * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.notices).toHaveLength(1)
      expect(h.notices[0]!.text.toLowerCase()).toContain('unconfirmed')
      expect(h.notices[0]!.text.toLowerCase()).not.toContain('not connected')
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      if (empty) expect(engine.lifecycle.coveredReconnect(key)).toBe(newerRequest)
      const exhaustedRun = engine.lifecycle.coveredReconnectRun(key)!
      expect(exhaustedRun.exhausted).toBe(true)
      engine.lifecycle.finishCoveredReconnectRun(key, exhaustedRun)
      expect(engine.lifecycle.coveredReconnectRun(key)).toBe(exhaustedRun)
      releaseCustody = true
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length]).toEqual([1, 1])
      expect(h.stub.calls.sendKeysCalls.map(call => call.text)).toEqual(empty ? [] : ['head', 'tail'])
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual(empty ? [] : [1, 2])
      if (!empty) expect(engine.records(key).filter(r => r.kind === 'submitted')).toHaveLength(2)
      expect(engine.queue.openCount(key)).toBe(0)
      const calls = structuredClone(h.stub.calls)
      forgetNotConnectedEpisode(key)
      if (intent) engine.lifecycle.requestCoveredReconnect(key, JSON.stringify([intent.caller_uuid, intent.delivery_request_id]), row.session_id)
      engine.lifecycle.defer(key); engine.lifecycle.engineRunning(key, false)
      expect(await adapter(key)).toBe('transient')
      for (let elapsed = 0; elapsed < COVERED_RECONNECT_RECONCILE_MS * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.stub.calls).toEqual(calls)
      expect(h.notices).toHaveLength(1)
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.errors, engine.errors, h.notices])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each([
    ['startup', 'before'], ['startup', 'after'], ['route', 'before'], ['route', 'after'],
  ] as const)('%s reconciles an unknown resume with registration %s the timeout settles', async (trigger, registration) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0 })
    const key = h.keys[0]!, persona = personaOf(h, key)
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'cr1-unknown', state_changed_at: '2026-12-02T12:00:00Z' })
    let recovered = false, intent: SendKeysParams | undefined
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let session = registerSession(persona.working_directory, key, makeTransport('cr1-old'), makeSessionServer([]))
    const result = (final = false) => cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id,
      class: final ? 'delivered_confirmed' : 'held', final, reason: final ? 'delivered' : trigger === 'route' ? 'route_unavailable' : 'launch_ended',
      wait: final ? null : { reason: trigger === 'route' ? 'route_unavailable' : 'launch_ended', since: '' } })
    const register = () => {
      recovered = true
      row = { ...row, state: 'waiting', launch_started_at: undefined, state_changed_at: '2026-12-02T12:00:03Z' }
      // The production registration promotes a new entry, then resets its notice episode.
      session = registerSession(persona.working_directory, key, makeTransport('cr1-new'), makeSessionServer([]))
      forgetNotConnectedEpisode(key)
      engine!.p(key).connected = true
    }
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => row, statusFn: () => cannedStatusResult({ state: row.state, launch_started_at: row.launch_started_at }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, state: 'ended', ended_at: '2026-12-02T12:00:01Z', state_changed_at: '2026-12-02T12:00:01Z' }
        session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: async () => {
        // An ordinary own-row poll can observe AD's pending launch while the resume is outstanding.
        row = { ...row, state: 'pending', ended_at: undefined, launch_started_at: '2026-12-02T12:00:02Z' }
        applyDeliveryOwnRowRead(key, await h.stub.client.get({ instance_id: row.instance_id }))
        if (registration === 'before') register()
        throw errCallTimeout('resume')
      },
      sendKeysFn: params => {
        if (!intent) { intent = params; return result() }
        expect(recovered).toBe(true)
        return result(true)
      },
      getDeliveryFn: params => {
        expect(params).toEqual({ caller_uuid: intent!.caller_uuid!, delivery_request_id: intent!.delivery_request_id! })
        return cannedDeliveryLookup(result(recovered))
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(h, k))
      await engine.accept('head', key); await engine.accept('tail', key); await engine.tick(key)
      expect(h.stub.calls.sendKeysCalls).toHaveLength(1)
      if (trigger === 'startup') {
        session.connected = false; engine.p(key).connected = false
        expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      } else {
        for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      }
      expect(h.stub.calls.resumeCalls).toHaveLength(1)
      if (registration === 'after') register()
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 6; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length]).toEqual([1, 1])
      expect(engine.lifecycle.coveredReconnectRun(key)).toBeUndefined()
      expect(engine.lifecycle.coveredReconnect(key)).toBeUndefined()
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      expect(h.stub.calls.sendKeysCalls.map(call => call.text)).toEqual(['head', 'tail'])
      expect(engine.records(key).filter(r => r.kind === 'submitted')).toHaveLength(2)
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
      expect(engine.queue.openCount(key)).toBe(0)
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(NOT_NOW_RETRY_MS[0] * 6)
      expect(h.stub.calls).toEqual(calls)
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.errors, engine.errors])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['launch_ended', 'route_unavailable'] as const)('engine retains autonomous resume through repeated same-conversation %s results', async reason => {
    const scope = createDeliveryAdScope()
    const recovery = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0 })
    const key = recovery.keys[0]!, persona = personaOf(recovery, key)
    let row = personaRow(recovery, key, { busy_send: 'covered', session_id: 'cr1-session' })
    let attempts = 0, recovered = false, endedReads = 0, intent: SendKeysParams | undefined
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    const session = registerSession(persona.working_directory, key, makeTransport('cr1-route'), makeSessionServer([]))
    const result = (why: string, final = false) => cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id,
      class: final ? 'delivered_confirmed' : 'held', final, reason: why, wait: final ? null : { reason: why, since: '' } })
    recovery.script({
      binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (attempts === 1 && row.state === 'ended') endedReads++; return row },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, state: 'ended' }; session.connected = false
        engine!.p(key).connected = false
        return {}
      },
      resumeFn: () => {
        if (++attempts === 1) return errTmuxSessionCreate()
        recovered = true; row = { ...row, state: 'waiting' }; session.connected = true
        engine!.p(key).connected = true
        return { instance_id: row.instance_id }
      },
      sendKeysFn: params => {
        if (!intent) { intent = params; return result('route_unavailable') }
        expect(recovered).toBe(true)
        return result('delivered', true)
      },
      getDeliveryFn: params => {
        expect(params).toEqual({ caller_uuid: intent!.caller_uuid!, delivery_request_id: intent!.delivery_request_id! })
        return cannedDeliveryLookup(result(recovered ? 'delivered' : attempts ? reason : 'route_unavailable', recovered))
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(recovery, k))
      engine = await makeEngineHarness({ keys: [key], clock: recovery.clock,
        clientFor: async () => recovery.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(recovery, k))
      expect([recovery.config.session_restart_delay, recovery.config.health_check_interval]).toEqual([0, 0])
      await engine.accept('head', key); await engine.accept('tail', key)
      await engine.tick(key)
      expect(recovery.stub.calls.sendKeysCalls).toHaveLength(1)
      // All further progress is driven by the injected timer, with no new message or health check.
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 6; elapsed += DELIVERY_ROW_POLL_MS) await recovery.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(attempts).toBe(2)
      expect(endedReads).toBeGreaterThanOrEqual(2)
      expect(recovery.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(recovery.stub.calls.sendKeysCalls.map(call => call.text)).toEqual(['head', 'tail'])
      expect(engine.records(key).filter(r => r.kind === 'submitted')).toHaveLength(2)
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
      expect(engine.queue.openCount(key)).toBe(0)
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      expect(engine.lifecycle.coveredReconnect(key)).toBeUndefined()
      await recovery.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
      expect([recovery.stub.calls.pauseCalls.length, recovery.stub.calls.resumeCalls.length]).toEqual([1, 2])
      expect(recovery.stub.calls.killCalls).toEqual([]); expect(recovery.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([recovery.errors, engine.errors])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); recovery.cleanup()
    }
  })

  test('startup without a route request retries resume after a failed launch leaves the conversation ended', async () => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0 })
    const key = h.keys[0]!
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'cr1-session' }), attempts = 0
    const life = createDeliveryLifecycle({ clock: h.clock })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => row, statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { if (++attempts === 1) return errTmuxSessionCreate(); row = { ...row, state: 'waiting' }; return { instance_id: row.instance_id } },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      life.setReconnect(async k => { await adapter(k) })
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      // The no-engine lifecycle timer must finish the startup reconnect on its own.
      await h.clock.advance(NOT_NOW_RETRY_MS[0] * 4)
      expect(attempts).toBe(2)
      expect(h.stub.calls.pauseCalls).toHaveLength(1)
      expect(life.deferred(key)).toBeUndefined()
      expect(h.stub.calls.sendKeysCalls).toEqual([])
      assertNoLeak(h.errors)
    } finally { await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined); clearNotConnectedEpisodes(); h.cleanup() }
  })
})

// b.1w4 C and Decision 3 option 2: one counter above both retry owners,
// and one installed kill-failure hold below every reconnect entry.
import { afterEach } from 'bun:test'
import { makeRefusalHarness, REFUSAL_KIND, REFUSAL_CAUSES, type RefusalHarness } from './test-helpers/covered-reconnect-refusals.ts'
import { NOT_NOW_RETRY_MS as REFUSAL_RETRY_MS, ENTER_DELAY_MS as REFUSAL_ENTER_DELAY_MS } from '../src/delivery-constants.ts'
import { errTmuxSessionCreate as refusalResumeFailure } from './test-helpers/agent-director-stub.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
const refusalHarnesses: RefusalHarness[] = []
afterEach(async () => { for (const f of refusalHarnesses.splice(0).reverse()) await f.cleanup() })
async function refusalHarness(options: Parameters<typeof makeRefusalHarness>[0] = {}) {
  const f = await makeRefusalHarness(options); refusalHarnesses.push(f); return f
}
async function refuse(f: RefusalHarness, count: number, key = 'alpha') {
  for (let i = 0; i < count; i++) await f.run(key)
  await f.h.clock.flush()
}
const sampledCounts = (f: RefusalHarness) => f.refusalLines().map(line => Number(line.match(/count[=: ]+(\d+)/)?.[1]))
function expectNoRefusalRecoveryMutations(f: RefusalHarness) {
  expect(f.h.stub.calls.killCalls).toEqual([])
  expect(f.h.stub.calls.spawnCalls).toEqual([])
  expect(f.h.stub.calls.resumeCalls).toEqual([])
  expect(f.h.stub.calls.sendKeysCalls).toEqual([])
  expect(f.h.restartAsks).toEqual([])
  if (f.engine) expect(f.engine.restarts).toEqual([])
}

describe('b.1w4 C counted covered-pause refusals', () => {
  test.each([...REFUSAL_CAUSES])('%s logs only refusal 1 and each fifth with cumulative count, without raw error duplicates', async cause => {
    const f = await refusalHarness({ cause })
    await refuse(f, 10)
    expect(f.pauses).toHaveLength(10)
    expect(sampledCounts(f)).toEqual([1, 5, 10])
    expect(f.refusalLines()).toEqual([1, 5, 10].map(count => f.api.buildCoveredReconnectRefusalLog?.('alpha', cause === 'future-cause' ? 'unknown' : cause, count, REFUSAL_RETRY_MS[Math.min(count - 1, REFUSAL_RETRY_MS.length - 1)]!) ?? ''))
    expect(f.refusalLines().every(line => line.includes(`cause=${cause === 'future-cause' ? 'unknown' : cause}`))).toBe(true)
    expect(f.h.errors.filter(line => line.includes('ErrSpawnNotPausable'))).toEqual([])
    expect(f.api.COVERED_RECONNECT_REFUSAL_LOG_EVERY).toBe(5)
    expect(f.count()).toBe(10)
    expectNoRefusalRecoveryMutations(f)
  })

  test.each([...REFUSAL_CAUSES])('%s posts exactly once at refusal five through its episode and persona Notice Destination', async cause => {
    const f = await refusalHarness({ cause })
    let clears = 0
    const clearDeferred = f.life.clearDeferred.bind(f.life)
    f.life.clearDeferred = key => { clears++; clearDeferred(key) }
    await refuse(f, 4)
    expect(f.posts).toEqual([]); expect(f.notifier.totalPosts()).toBe(0)
    expectNoRefusalRecoveryMutations(f)
    await refuse(f, 1)
    expectNoRefusalRecoveryMutations(f)
    expect(f.posts).toHaveLength(1)
    expect(f.posts[0]).toMatchObject({ key: 'alpha', kindOpen: true })
    const text = f.api.buildCoveredReconnectRefusedNotice?.(personaOf(f.h, 'alpha'), cause === 'future-cause' ? 'unknown' : cause)
    expect(f.posts[0]!.text).toBe(text!)
    expect(f.notifier.posts('alpha')).toMatchObject([{ channel: personaOf(f.h, 'alpha').permission_prompts,
      text: formatPersonaNotice(personaOf(f.h, 'alpha'), text!) }])
    expect(f.notifier.posts('beta')).toEqual([])
    expect(f.api.COVERED_RECONNECT_REFUSAL_NOTICE_AFTER).toBe(5)
    await refuse(f, 7)
    expect(f.posts).toHaveLength(1); expect(f.notifier.totalPosts()).toBe(1)
    expect(clears).toBe(0)
    expect(f.life.coveredReconnectRun('alpha')?.exhausted).toBeUndefined()
    expect(f.life.deferred('alpha')).toBeDefined()
    expectNoRefusalRecoveryMutations(f)
  })

  test.each(['timer', 'engine'] as const)('%s owner uses refusal-count 5/10/20/40/60-second spacing and keeps retrying at the ceiling', async owner => {
    const f = await refusalHarness({ engine: owner === 'engine' })
    if (f.engine) { await f.engine.accept('queued work'); f.engine.engine.wake('alpha'); await f.engine.tick() }
    expect(await f.run()).toEqual({ outcome: 'transient' })
    expectNoRefusalRecoveryMutations(f)
    for (let completed = 1; completed <= 9; completed++) {
      const before = f.pauses.length, lastAt = f.pauses.at(-1)!.at
      const delay = REFUSAL_RETRY_MS[Math.min(completed - 1, REFUSAL_RETRY_MS.length - 1)]!
      await f.advance(delay - 1)
      expect(f.pauses).toHaveLength(before)
      await f.advance(1)
      expect(f.pauses).toHaveLength(before + 1)
      expect(f.pauses.at(-1)!.at - lastAt).toBe(delay)
      expect(f.life.deferred('alpha')).toBeDefined()
      expect(f.life.coveredReconnectRun('alpha')?.exhausted).toBeUndefined()
      expectNoRefusalRecoveryMutations(f)
    }
    expect(f.count()).toBe(10)
    expect(f.posts).toHaveLength(1)
    expect(await f.run()).toEqual({ outcome: 'transient' })
    expect(getFailureCount('alpha')).toBe(0)
    if (f.engine) expect(f.engine.queue.openCount('alpha')).toBe(1)
    expectNoRefusalRecoveryMutations(f)
  })

  test('owner swap and an intermediate plain defer retain one refusal count, selected delay and notice episode', async () => {
    const f = await refusalHarness({ engine: true })
    await f.engine!.accept('head'); f.engine!.engine.wake('alpha'); await f.engine!.tick()
    await f.run(); await f.advance(REFUSAL_RETRY_MS[0])
    expect(f.pauses).toHaveLength(2)
    // Abandoning the open head transfers the reconnect to the lifecycle timer.
    expect(await f.engine!.engine.abandonHead('alpha', 1)).toBe('abandoned')
    await f.h.clock.flush()
    f.life.defer('alpha')
    const before = f.pauses.length
    await f.advance(REFUSAL_RETRY_MS[1] - 1)
    expect(f.pauses).toHaveLength(before)
    await f.advance(1)
    expect(f.pauses).toHaveLength(before + 1)
    expect(f.count()).toBe(3)
    await f.advance(REFUSAL_RETRY_MS[2]); await f.advance(REFUSAL_RETRY_MS[3])
    expect(f.count()).toBe(5); expect(f.posts).toHaveLength(1)
    expect(sampledCounts(f)).toEqual([1, 5])
    expectNoRefusalRecoveryMutations(f)
  })

  test('a cause change or plain defer does not restart the count or duplicate the notice', async () => {
    const f = await refusalHarness()
    await refuse(f, 4)
    f.setCause('turn_pending'); f.life.defer('alpha')
    await refuse(f, 1)
    expect(f.count()).toBe(5); expect(f.posts).toHaveLength(1)
    const episode = f.episodes.view('alpha', REFUSAL_KIND)?.episode
    f.setCause('pause_in_progress'); await refuse(f, 5)
    expect(f.count()).toBe(10); expect(f.posts).toHaveLength(1)
    expect(f.episodes.view('alpha', REFUSAL_KIND)?.episode).toBe(episode)
    expectNoRefusalRecoveryMutations(f)
  })

  test.each(['pause accepted', 'reconnect success', 'new conversation', 'new run'] as const)('%s clears count, backoff and episode; the next refusal starts at one', async progress => {
    const f = await refusalHarness()
    await refuse(f, 5)
    const old = f.life.coveredReconnectRun('alpha')!
    const oldEpisode = f.episodes.view('alpha', REFUSAL_KIND)?.episode
    if (progress === 'pause accepted' || progress === 'reconnect success') {
      f.setCause(undefined)
      if (progress === 'pause accepted') f.setResumeError(refusalResumeFailure())
      await f.run()
    } else if (progress === 'new conversation') {
      const row = { ...f.rows.get('alpha')!, session_id: 'new-conversation' }
      f.rows.set('alpha', row); f.life.observeRow('alpha', row)
    } else f.life.finishCoveredReconnectRun('alpha', old)
    expect(f.count()).toBe(0); expect(f.open()).toBe(false)
    expect((f.life.coveredReconnectRun('alpha') as { retryDelayMs?: number } | undefined)?.retryDelayMs).toBeUndefined()
    f.setResumeError(undefined); f.setCause('pause_uncertain')
    // A failed resume has its own retained continuation; start a fresh pause run.
    if (progress === 'pause accepted') {
      const retained = f.life.coveredReconnectRun('alpha')!
      expect(retained).toBeDefined()
      f.life.finishCoveredReconnectRun('alpha', retained)
    }
    f.rows.set('alpha', { ...f.rows.get('alpha')!, state: 'waiting' })
    await f.run()
    expect(f.count()).toBe(1); expect(f.posts).toHaveLength(1)
    expect(f.episodes.view('alpha', REFUSAL_KIND)?.episode).not.toBe(oldEpisode)
    const at = f.pauses.at(-1)!.at
    await f.advance(REFUSAL_RETRY_MS[0])
    expect(f.pauses.at(-1)!.at - at).toBe(REFUSAL_RETRY_MS[0])
    expect(f.count()).toBe(2)
  })

  test('fresh same-conversation finished evidence clears refusal state before checked resume', async () => {
    const f = await refusalHarness()
    await refuse(f, 5)
    f.setBeforePause(key => { f.rows.set(key, { ...f.rows.get(key)!, state: 'ended' }) })
    const before = f.pauses.length
    expect(await f.run()).toEqual({ outcome: 'ok' })
    expect(f.pauses).toHaveLength(before + 1)
    expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
    expect(f.count()).toBe(0); expect(f.open()).toBe(false)
    expect(f.life.coveredReconnectRun('alpha')).toBeUndefined()
    expect(f.life.deferred('alpha')).toBeUndefined()
    expect(f.posts).toHaveLength(1)
  })

  test('a stale completion cannot clear a newer run, its delay or its notice episode', async () => {
    const f = await refusalHarness()
    await refuse(f, 5)
    const old = f.life.coveredReconnectRun('alpha')!
    f.life.finishCoveredReconnectRun('alpha', old)
    expect(f.count()).toBe(0); expect(f.open()).toBe(false)
    await refuse(f, 5)
    const current = f.life.coveredReconnectRun('alpha')!
    const episode = f.episodes.view('alpha', REFUSAL_KIND)?.episode
    f.tracker?.clear('alpha', old, 'pause accepted')
    expect(f.count()).toBe(5); expect(f.open()).toBe(true)
    expect(f.life.coveredReconnectRun('alpha')).toBe(current)
    expect(f.episodes.view('alpha', REFUSAL_KIND)?.episode).toBe(episode)
    const at = f.pauses.at(-1)!.at
    await f.advance(REFUSAL_RETRY_MS.at(-1)!)
    expect(f.pauses.at(-1)!.at - at).toBe(REFUSAL_RETRY_MS.at(-1)!)
    expect(f.posts).toHaveLength(2)
    expectNoRefusalRecoveryMutations(f)
  })

  test('a late successful pause from an invalidated run cannot clear the replacement conversation refusal episode', async () => {
    const f = await refusalHarness()
    await refuse(f, 5)
    let release!: () => void, entered!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const reached = new Promise<void>(resolve => { entered = resolve })
    f.setCause(undefined)
    f.setBeforePause(async () => { entered(); await blocked })
    const staleWork = f.run()
    await reached
    try {
      const fresh = { ...f.rows.get('alpha')!, session_id: 'replacement-conversation' }
      f.rows.set('alpha', fresh); f.life.observeRow('alpha', fresh)
      expect(f.count()).toBe(0); expect(f.open()).toBe(false)
      f.setBeforePause(undefined); f.setCause('pause_uncertain')
      await refuse(f, 5)
      const replacement = f.life.coveredReconnectRun('alpha')!
      const episode = f.episodes.view('alpha', REFUSAL_KIND)?.episode
      release(); await staleWork
      expect(f.count()).toBe(5); expect(f.open()).toBe(true)
      expect(f.life.coveredReconnectRun('alpha')).toBe(replacement)
      expect(f.episodes.view('alpha', REFUSAL_KIND)?.episode).toBe(episode)
      expect(f.posts).toHaveLength(2)
      expectNoRefusalRecoveryMutations(f)
    } finally { release(); await staleWork }
  })

  test.each(['forget', 'shutdown'] as const)('%s clears the refusal episode and cancels further retry work', async stop => {
    const f = await refusalHarness()
    await refuse(f, 5)
    if (stop === 'forget') f.life.forget('alpha')
    else await f.life.stop()
    expect(f.count()).toBe(0); expect(f.open()).toBe(false)
    if (stop === 'forget') f.episodes.forget('alpha')
    else f.episodes.close()
    const attempts = f.pauses.length
    await f.advance(REFUSAL_RETRY_MS.at(-1)! * 3)
    expect(f.pauses).toHaveLength(attempts)
    expect(f.posts).toHaveLength(1)
    expectNoRefusalRecoveryMutations(f)
    if (stop === 'forget') {
      f.life.activate('alpha')
      await refuse(f, 1)
      expect(f.count()).toBe(1); expect(f.posts).toHaveLength(1)
      await refuse(f, 4)
      expect(f.count()).toBe(5); expect(f.posts).toHaveLength(2)
    }
  })

  test('persona counts, notice episodes and retry delays are independent', async () => {
    const f = await refusalHarness()
    await refuse(f, 5, 'alpha'); await refuse(f, 1, 'beta')
    expect([f.count('alpha'), f.count('beta')]).toEqual([5, 1])
    expect(f.posts.map(p => p.key)).toEqual(['alpha'])
    const alphaAttempts = f.pauses.filter(p => p.key === 'alpha').length
    await f.advance(REFUSAL_RETRY_MS[0])
    expect(f.pauses.filter(p => p.key === 'alpha')).toHaveLength(alphaAttempts)
    expect(f.pauses.filter(p => p.key === 'beta')).toHaveLength(2)
    expectNoRefusalRecoveryMutations(f)
  })
})

describe('b.1w4 :613 installed kill-failure alert guard', () => {
  test.each(['direct', 'timer'] as const)('%s entry stays transient and performs no pause/resume/keys while held; a sibling proceeds and ending the alert releases retry', async entry => {
    const f = await refusalHarness()
    f.hold('alpha'); expect(f.alerts.isOpen('alpha')).toBe(true)
    f.setCause(undefined)
    if (entry === 'direct') expect(await f.run()).toEqual({ outcome: 'transient' })
    else { f.life.defer('alpha'); await f.advance(REFUSAL_RETRY_MS[0] + DELIVERY_ROW_POLL_MS) }
    expect(f.h.stub.calls.pauseCalls).toEqual([])
    expect(f.h.stub.calls.resumeCalls).toEqual([]); expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    expect(f.life.deferred('alpha')).toBeDefined()
    expect(await f.run('beta')).toEqual({ outcome: 'ok' })
    expect(f.h.stub.calls.pauseCalls.map(p => p.instance_id)).toEqual(['cscb_beta'])
    f.release('alpha'); expect(f.alerts.isOpen('alpha')).toBe(false)
    await f.advance(REFUSAL_RETRY_MS[0] + DELIVERY_ROW_POLL_MS)
    expect(f.h.stub.calls.pauseCalls.filter(p => p.instance_id === 'cscb_alpha')).toHaveLength(1)
    expect(f.h.stub.calls.resumeCalls.filter(p => p.instance_id === 'cscb_alpha')).toHaveLength(1)
    expect(f.h.stub.calls.sendKeysCalls).toEqual([])
  })

  test.each(['recovery', 'fresh get', 'pause'] as const)('an alert opening during awaited %s stops subsequent reconnect mutations and preserves retry', async step => {
    const f = await refusalHarness()
    f.setCause(undefined)
    let reads = 0
    f.setBeforeRead(() => { reads++; if (step === 'fresh get') f.hold() })
    if (step === 'recovery') f.life.setRecovery(async () => { await Promise.resolve(); f.hold(); return true })
    if (step === 'pause') f.setBeforePause(async () => { await Promise.resolve(); f.hold() })
    expect(await f.run()).toEqual({ outcome: 'transient' })
    expect(f.h.stub.calls.pauseCalls).toHaveLength(step === 'pause' ? 1 : 0)
    expect(reads).toBe(step === 'recovery' ? 0 : step === 'fresh get' ? 1 : 2)
    expect(f.h.stub.calls.resumeCalls).toEqual([]); expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    expect(f.life.deferred('alpha')).toBeDefined()
    expect(f.alerts.isOpen('alpha')).toBe(true)
  })

  test('engine retry rechecks an alert opened during its awaited recovery, and resumes after the alert ends', async () => {
    const f = await refusalHarness({ engine: true })
    f.setCause(undefined)
    await f.engine!.accept('queued work'); f.engine!.engine.wake('alpha'); await f.engine!.tick()
    f.life.setRecovery(async key => { await Promise.resolve(); if (key === 'alpha') f.hold(key); return true })
    f.life.defer('alpha')
    await f.advance(REFUSAL_RETRY_MS[0])
    expect(f.h.stub.calls.pauseCalls).toEqual([])
    expect(f.alerts.isOpen('alpha')).toBe(true)
    expect(f.h.stub.calls.resumeCalls).toEqual([]); expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    expect(f.life.deferred('alpha')).toBeDefined()
    expect(await f.run('beta')).toEqual({ outcome: 'ok' })
    f.life.setRecovery(async () => true); f.release('alpha')
    await f.advance(REFUSAL_RETRY_MS[0] + DELIVERY_ROW_POLL_MS)
    expect(f.h.stub.calls.pauseCalls.filter(p => p.instance_id === 'cscb_alpha')).toHaveLength(1)
    expect(f.h.stub.calls.resumeCalls.filter(p => p.instance_id === 'cscb_alpha')).toHaveLength(1)
  })

  test.each(['before text', 'before Enter'] as const)('legacy reconnect rechecks an alert opened %s and preserves the guarded continuation', async step => {
    const f = await refusalHarness()
    f.rows.set('alpha', { ...f.rows.get('alpha')!, busy_send: undefined })
    let reads = 0
    f.setBeforeRead(key => { if (key === 'alpha' && ++reads === (step === 'before text' ? 2 : 3)) f.hold(key) })
    const work = f.run()
    await f.h.clock.flush(); await f.advance(REFUSAL_ENTER_DELAY_MS)
    expect(await work).toEqual({ outcome: 'transient' })
    expect(reads).toBe(step === 'before text' ? 2 : 3)
    expect(f.h.stub.calls.sendKeysCalls.filter(call => call.key === 'Enter')).toEqual([])
    expect(f.h.stub.calls.sendKeysCalls.filter(call => call.no_enter)).toHaveLength(step === 'before text' ? 0 : 1)
    expect(f.h.stub.calls.pauseCalls).toEqual([]); expect(f.h.stub.calls.resumeCalls).toEqual([])
    expect(f.life.deferred('alpha')).toBeDefined()
  })

})

// ---------------------------------------------------------------------------
// SR-4.7 leaves switches already visible before the pause to a real Launch.
// SR-4.6 / SR-4.8 still decide on the fresh finished same-session row after it. A
// different Row Agent (or, for Codex, a missing Bot MCP URL label) is not
// resumed: one line and the shared finished replacement, a reuse naming the
// Bot's Agent, under this run's ownership; only this run's continuation is
// retired and a newer request survives. An unreadable Agent defers with its
// one line and no launch. A matching row resumes with the instance id only.
// ---------------------------------------------------------------------------

import { CLAUDE_PROFILE, CODEX_PROFILE, agentProfileFor, type SupportedAgent } from '../src/agent-profiles.ts'
import { createLaunchPromptPreparer } from '../src/bot-system-prompt.ts'
import { BOT_MCP_URL_LABEL_KEY, botMcpUrl, botMcpUrlLabelValue } from '../src/bot-mcp-url.ts'
import { agentSwitchFreshStartLine, agentUnreadableDeferLine, mcpUrlFreshStartLine } from '../src/live-row-sequence.ts'
import { renderPersonaRef } from '../src/persona-identity.ts'
import { AGENT_SWITCH_WHY, MCP_URL_DIFFER_WHY, setSystemPromptPreparer } from '../src/session-manager.ts'
import type { PersonaGetResultOverrides } from './test-helpers/agent-director-stub.ts'

describe('the covered reconnect\'s Agent decisions before and after its pause', () => {
  const OTHER = { [CLAUDE_PROFILE.agent]: CODEX_PROFILE.agent, [CODEX_PROFILE.agent]: CLAUDE_PROFILE.agent } as Record<SupportedAgent, SupportedAgent>

  type IdentityChange = Pick<PersonaGetResultOverrides, 'agent' | 'labels'>
  type IdentityOf = (h: ReturnType<typeof makeRecoveryHarness>, key: string) => IdentityChange
  /** Change identity at a specified read/pause, or queue a newer request during replacement/reporting. */
  async function coveredRun(agent: SupportedAgent, overrides: IdentityOf, options: { newerAtSpawn?: boolean; newerAtNotice?: boolean; afterPause?: IdentityOf; beforePauseRead?: IdentityOf; startup?: boolean } = {}) {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true, personas: [{ agent }, {}] })
    const key = h.keys[0]!
    setSystemPromptPreparer(createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir, removeLegacyReplyHooks: () => {}, log: line => h.errors.push(line) }))
    const url: Record<string, string> = agentProfileFor(agent).mcpUrlChangeStartsNewConversation ? { [BOT_MCP_URL_LABEL_KEY]: botMcpUrlLabelValue(botMcpUrl(h.config)) } : {}
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'covered-switch', labels: { ...personaRow(h, key).labels, ...url }, ...overrides(h, key) })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'original', row.session_id)
    const request = life.coveredReconnect(key)!
    let newer: ReturnType<typeof life.coveredReconnect>
    let reads = 0
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => {
      if (++reads === 2 && options.beforePauseRead) row = { ...row, ...options.beforePauseRead(h, key) }
      return row
    },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, ...options.afterPause?.(h, key), state: 'ended' }
        return {}
      },
      spawnFn: params => {
        if (!params.reuse_finished) throw errInstanceIdCollision()
        if (options.newerAtSpawn) { life.requestCoveredReconnect(key, 'newer', row.session_id); newer = life.coveredReconnect(key) }
        row = { ...row, state: 'waiting', agent, session_id: 'replacement-session' }
        return cannedSpawnResult(params.instance_id)
      },
    })
    const order = recordCallOrder(h)
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const log = console.error
    console.error = (...args: unknown[]) => {
      log(...args)
      if (options.newerAtNotice && String(args[0]).includes('raising a not-connected notice')) {
        life.requestCoveredReconnect(key, 'newer', row.session_id); newer = life.coveredReconnect(key)
      }
    }
    let result: Awaited<ReturnType<typeof reconnectMcpWithCause>> | undefined
    let startup: Awaited<ReturnType<typeof startupSessionManager>> | undefined
    try {
      if (options.startup) startup = await startupSessionManager({ ...h.config, personas: [personaOf(h, key)] }, { concurrency: 1 })
      else result = await reconnectMcpWithCause(key, latchRowStateRead('waiting'))
    } finally { console.error = log }
    return { h, key, life, result, request, order, row: () => row,
      startup,
      setIdentity: (identity: IdentityChange) => { row = { ...row, ...identity } },
      newer: () => newer, ref: renderPersonaRef(personaOf(h, key).name, key) }
  }

  async function done(f: Awaited<ReturnType<typeof coveredRun>>) {
    try { assertNoLeak([f.h.errors, f.h.notices]) } finally {
      await f.life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined); setSystemPromptPreparer(undefined)
      clearNotConnectedEpisodes(); f.h.cleanup()
    }
  }

  const switchAndUrlLines = (f: Awaited<ReturnType<typeof coveredRun>>) => f.h.errors.filter(line => line.startsWith(`[slack] spawnForPersona: ${f.ref} agent changed from `) || line === agentUnreadableDeferLine(f.ref) || line === mcpUrlFreshStartLine(f.ref))

  const waitingSwitches: { agent: SupportedAgent; rowAgent: SupportedAgent; template: string; line: string }[] = [
    { agent: 'claude', rowAgent: 'codex', template: 'slack-channel-bot', line: '[slack] reconnect: "test_bot_1" (key=test_bot_1) agent switch from "codex" to "claude" waits for its next Launch (clean_restart test_bot_1) — leaving the running conversation unchanged' },
    { agent: 'codex', rowAgent: 'claude', template: 'slack-channel-bot-codex', line: '[slack] reconnect: "test_bot_1" (key=test_bot_1) agent switch from "claude" to "codex" waits for its next Launch (clean_restart test_bot_1) — leaving the running conversation unchanged' },
  ]
  const waitingNotice = ':warning: Persona "test_bot_1" (key=test_bot_1) is not connected. Restart the persona with `claude-slack-channel-bots clean_restart test_bot_1` to reconnect it. If `session_restart_delay` is 0, use `claude-slack-channel-bots clean_restart --server`. Queued messages are kept until it is connected again.'

  test.each(waitingSwitches)('a $agent Bot already on the other Agent before pause keeps its conversation and retires recovery', async ({ agent, rowAgent, line }) => {
    const f = await coveredRun(agent, () => ({ agent: rowAgent }))
    try {
      expect(f.result).toEqual({ outcome: 'transient', retryDisabled: true })
      expect(f.order).toEqual(['get', 'get'])
      expect([f.h.stub.calls.pauseCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.spawnCalls, f.h.stub.calls.killCalls, f.h.stub.calls.sendKeysCalls, f.h.stub.calls.readPaneCalls]).toEqual([[], [], [], [], [], []])
      expect(f.h.errors.filter(text => text.includes('agent switch from'))).toEqual([line])
      expect(switchAndUrlLines(f)).toEqual([])
      expect(f.h.notices.map(n => n.text)).toEqual([waitingNotice])
      expect(f.row()).toMatchObject({ instance_id: 'cscb_test_bot_1', session_id: 'covered-switch', state: 'waiting', agent: rowAgent })
      expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
      expect(f.life.coveredReconnect(f.key)).toBeUndefined()
      expect(f.life.deferred(f.key)).toBeUndefined()
      expect(f.life.owner(f.key)).toBe('free')
      expect(f.h.controller.isArmed(f.key)).toBe(false)
      expect(getFailureCount(f.key)).toBe(0)
      const calls = structuredClone(f.h.stub.calls), logs = [...f.h.errors], notices = structuredClone(f.h.notices)
      await f.h.clock.advance(COVERED_RECONNECT_RECONCILE_MS + COVERED_DELIVERY_RETRY_MS)
      expect(f.h.stub.calls).toEqual(calls); expect(f.h.errors).toEqual(logs); expect(f.h.notices).toEqual(notices)
    } finally { await done(f) }
  })

  test.each(waitingSwitches)('a $agent Bot decides on the last read before pause and preserves a newer request', async ({ agent, rowAgent, line }) => {
    const f = await coveredRun(agent, () => ({ agent }), { beforePauseRead: () => ({ agent: rowAgent }), newerAtNotice: true })
    try {
      expect(f.result).toEqual({ outcome: 'transient', retryDisabled: true })
      expect(f.order).toEqual(['get', 'get'])
      expect([f.h.stub.calls.pauseCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.spawnCalls, f.h.stub.calls.killCalls]).toEqual([[], [], [], []])
      expect(f.h.errors.filter(text => text.includes('agent switch from'))).toEqual([line])
      expect(f.h.notices.map(n => n.text)).toEqual([waitingNotice])
      expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
      expect(f.newer()).toEqual({ identity: 'newer', session: 'covered-switch' })
      expect(f.life.coveredReconnect(f.key)).toBe(f.newer())
      expect(f.life.coveredReconnect(f.key)).not.toBe(f.request)
    } finally { await done(f) }
  })

  test.each(['claude', 'codex'] as const)('a %s Bot with an unreadable Agent before pause defers without touching its row, then recovers on a matching read', async agent => {
    const f = await coveredRun(agent, () => ({ agent: undefined }))
    try {
      expect(f.result).toEqual({ outcome: 'transient' })
      expect(f.order).toEqual(['get', 'get'])
      expect([f.h.stub.calls.pauseCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.spawnCalls, f.h.stub.calls.killCalls]).toEqual([[], [], [], []])
      expect(switchAndUrlLines(f)).toEqual(['[slack] spawnForPersona: "test_bot_1" (key=test_bot_1) its row\'s agent could not be read — not resuming or replacing it; the Bot waits for a reading that names its agent'])
      expect(f.h.notices).toEqual([])
      expect(f.row()).toMatchObject({ state: 'waiting', agent: undefined, session_id: 'covered-switch' })
      const run = f.life.coveredReconnectRun(f.key)
      expect(run?.resumePending).toBeUndefined()
      expect(run?.resumeAttempt).toBeUndefined()
      expect(f.life.coveredReconnect(f.key)).toBe(f.request)
      expect(f.life.deferred(f.key)).toEqual({ due: false })
      expect(getFailureCount(f.key)).toBe(0)
      f.setIdentity({ agent })
      expect(await reconnectMcpWithCause(f.key, latchRowStateRead('waiting'))).toEqual({ outcome: 'ok' })
      expect(f.order).toEqual(['get', 'get', 'get', 'get', 'pause', 'get', 'resume'])
      expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: 'cscb_test_bot_1', only_if_waiting: true }])
      expect(f.h.stub.calls.resumeCalls).toEqual([{ instance_id: 'cscb_test_bot_1' }])
      expect([f.h.stub.calls.spawnCalls, f.h.stub.calls.killCalls]).toEqual([[], []])
      expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
      expect(f.life.coveredReconnect(f.key)).toBeUndefined()
      expect(f.life.deferred(f.key)).toBeUndefined()
    } finally { await done(f) }
  })

  test('an unsupported Row Agent waits without printing its value', async () => {
    const f = await coveredRun('codex', () => ({ agent: 'unsupported-private-agent' as SupportedAgent }))
    try {
      expect(f.result).toEqual({ outcome: 'transient', retryDisabled: true })
      expect(f.order).toEqual(['get', 'get'])
      expect([f.h.stub.calls.pauseCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.spawnCalls, f.h.stub.calls.killCalls]).toEqual([[], [], [], []])
      expect(f.h.errors.filter(text => text.includes('agent switch from'))).toEqual(['[slack] reconnect: "test_bot_1" (key=test_bot_1) agent switch from an unsupported agent to "codex" waits for its next Launch (clean_restart test_bot_1) — leaving the running conversation unchanged'])
      expect(JSON.stringify([f.h.errors, f.h.notices])).not.toContain('unsupported-private-agent')
      expect(f.h.notices.map(n => n.text)).toEqual([waitingNotice])
    } finally { await done(f) }
  })

  test.each(waitingSwitches)('plain-start recovery keeps a $agent Bot on its Row Agent; a later real Launch applies the switch', async ({ agent, rowAgent, template, line }) => {
    const f = await coveredRun(agent, () => ({ agent: rowAgent }), { startup: true })
    try {
      expect(f.startup?.perPersona).toEqual([{ key: 'test_bot_1', action: 'reconnect-disabled' }])
      expect(f.h.errors.filter(text => text.includes('agent switch from'))).toEqual([line])
      expect(f.h.notices.map(n => n.text)).toEqual([waitingNotice])
      expect([f.h.stub.calls.pauseCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.killCalls]).toEqual([[], [], []])
      expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
      expect(f.h.stub.calls.spawnCalls[0]?.reuse_finished).toBeUndefined()
      expect(f.row()).toMatchObject({ state: 'waiting', session_id: 'covered-switch', agent: rowAgent })
      expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
      expect(f.life.deferred(f.key)).toBeUndefined()

      // A later death is a real Launch. The ordinary ladder must still replace.
      f.setIdentity({ agent: rowAgent })
      f.h.script({ binaryVersion: COVERED_AD_VERSION,
        getFn: () => ({ ...f.row(), state: 'ended' }),
        spawnFn: params => { if (!params.reuse_finished) throw errInstanceIdCollision(); return cannedSpawnResult(params.instance_id) },
      })
      expect(await f.h.drive(f.h.launch(f.key))).toMatchObject({ key: 'test_bot_1', action: 'spawned' })
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.h.stub.calls.spawnCalls.filter(p => p.reuse_finished).map(p => ({ instance_id: p.instance_id, agent: p.agent, template: p.template })))
        .toEqual([{ instance_id: 'cscb_test_bot_1', agent, template }])
    } finally { await done(f) }
  })

  test.each([CLAUDE_PROFILE.agent, CODEX_PROFILE.agent])('a %s Bot matching before pause whose paused row is the other Agent\'s: one switch line, no resume, one reuse naming the Bot\'s Agent under the run; only this run is retired, a newer request survives', async agent => {
    const f = await coveredRun(agent, () => ({ agent }), { afterPause: () => ({ agent: OTHER[agent] }), newerAtSpawn: true })
    try {
      const profile = agentProfileFor(agent)
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.h.stub.calls.pauseCalls).toHaveLength(1)
      expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: `cscb_${f.key}`, only_if_waiting: true }])
      expect(f.order).toEqual(['get', 'get', 'pause', 'get', 'spawn'])
      expect(f.h.stub.calls.spawnCalls).toEqual([expect.objectContaining({ instance_id: `cscb_${f.key}`, agent: profile.agent, template: profile.templateName, reuse_finished: true })])
      expect(switchAndUrlLines(f)).toEqual([agentSwitchFreshStartLine(f.ref, OTHER[agent], agent)])
      expect(f.h.errors.filter(line => line.includes(`(${AGENT_SWITCH_WHY}; `))).toHaveLength(1)
      // the existing handoff precedent: the reuse is the launch policy's answer, never a reconnect of the old session.
      expect(f.result).toEqual({ outcome: 'ok' })
      expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
      expect(f.life.coveredReconnect(f.key)).toBe(f.newer())
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(getFailureCount(f.key)).toBe(0)
    } finally { await done(f) }
  })

  test.each([CLAUDE_PROFILE.agent, CODEX_PROFILE.agent].flatMap(agent => [false, true].map(matchedInitially => [agent, matchedInitially] as const)))('a %s Bot whose paused row\'s Agent cannot be read (matched initially: %p): one defer line, no resume and no launch; the completed pause is kept for a later reading', async (agent, matchedInitially) => {
    // The decisive pre-pause read matches, even if the entry read was unreadable.
    const f = await coveredRun(agent, () => ({ agent: matchedInitially ? agent : undefined }), { beforePauseRead: () => ({ agent }), afterPause: () => ({ agent: undefined }) })
    try {
      expect([f.h.stub.calls.resumeCalls, f.h.stub.calls.spawnCalls, f.h.stub.calls.killCalls]).toEqual([[], [], []])
      expect(f.h.stub.calls.pauseCalls).toHaveLength(1)
      expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: `cscb_${f.key}`, only_if_waiting: true }])
      expect(f.order).toEqual(['get', 'get', 'pause', 'get'])
      expect(switchAndUrlLines(f)).toEqual([agentUnreadableDeferLine(f.ref)])
      expect(f.result).not.toEqual({ outcome: 'ok' })
      expect(f.result).toEqual({ outcome: 'transient' })
      expect(f.row()).toMatchObject({ instance_id: `cscb_${f.key}`, session_id: 'covered-switch', state: 'ended', agent: undefined })
      const continuation = f.life.coveredReconnectRun(f.key)
      expect(continuation).toMatchObject({ session: 'covered-switch', request: f.request, resumePending: true })
      expect(continuation?.resumeAttempt).toBeUndefined()
      expect(f.life.coveredReconnect(f.key)).toBe(f.request)
      expect(f.life.deferred(f.key)).toEqual({ due: false })
      expect(f.life.owner(f.key)).toBe('free')
      expect(f.h.controller.isArmed(f.key)).toBe(false)
      expect(getFailureCount(f.key)).toBe(0)

      f.setIdentity({ agent })
      expect(f.life.coveredReconnectRun(f.key)).toBe(continuation)
      expect(await reconnectMcpWithCause(f.key, latchRowStateRead('ended'))).toEqual({ outcome: 'ok' })
      expect(f.order).toEqual(['get', 'get', 'pause', 'get', 'get', 'get', 'get', 'resume'])
      expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: `cscb_${f.key}`, only_if_waiting: true }])
      expect(f.h.stub.calls.resumeCalls).toEqual([{ instance_id: `cscb_${f.key}` }])
      expect([f.h.stub.calls.spawnCalls, f.h.stub.calls.killCalls]).toEqual([[], []])
      expect(switchAndUrlLines(f)).toEqual([agentUnreadableDeferLine(f.ref)])
      expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
      expect(f.life.coveredReconnect(f.key)).toBeUndefined()
      expect(f.life.deferred(f.key)).toBeUndefined()
      expect(getFailureCount(f.key)).toBe(0)
    } finally { await done(f) }
  })

  test.each([false, true])('a Codex Bot whose paused matching row has no Bot MCP URL label (matched before pause: %p): one URL line, no resume, one reuse naming Codex', async matchedBefore => {
    const withoutUrl: IdentityOf = (h, key) => { const { [BOT_MCP_URL_LABEL_KEY]: _url, ...labels } = personaRow(h, key).labels; return { labels } }
    const f = await coveredRun(CODEX_PROFILE.agent, matchedBefore ? () => ({}) : withoutUrl, { afterPause: withoutUrl })
    try {
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.h.stub.calls.spawnCalls).toEqual([expect.objectContaining({ agent: CODEX_PROFILE.agent, reuse_finished: true })])
      expect(f.h.stub.calls.spawnCalls).toEqual([expect.objectContaining({ instance_id: `cscb_${f.key}`, agent: CODEX_PROFILE.agent, template: CODEX_PROFILE.templateName, reuse_finished: true })])
      expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: `cscb_${f.key}`, only_if_waiting: true }])
      expect(f.order).toEqual(['get', 'get', 'pause', 'get', 'spawn'])
      expect(f.result).toEqual({ outcome: 'ok' })
      expect(switchAndUrlLines(f)).toEqual([mcpUrlFreshStartLine(f.ref)])
      expect(f.h.errors.filter(line => line.includes(`(${MCP_URL_DIFFER_WHY}; `))).toHaveLength(1)
    } finally { await done(f) }
  })

  test.each([CLAUDE_PROFILE.agent, CODEX_PROFILE.agent].flatMap(agent => [false, true].map(differedInitially => [agent, differedInitially] as const)))('the control: a %s Bot whose row matches before and after pause (differed initially: %p) resumes it with the instance id only; no spawn and no line', async (agent, differedInitially) => {
    // Recovery uses its last pre-pause read, not the earlier entry read.
    const f = await coveredRun(agent, () => ({ agent: differedInitially ? OTHER[agent] : agent }), { beforePauseRead: () => ({ agent }), afterPause: () => ({ agent }) })
    try {
      expect(f.h.stub.calls.resumeCalls).toEqual([{ instance_id: `cscb_${f.key}` }])
      expect([f.h.stub.calls.spawnCalls, switchAndUrlLines(f)]).toEqual([[], []])
      expect(f.result).toEqual({ outcome: 'ok' })
      expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: `cscb_${f.key}`, only_if_waiting: true }])
      expect(f.order).toEqual(['get', 'get', 'pause', 'get', 'resume'])
      expect(f.row()).toMatchObject({ instance_id: `cscb_${f.key}`, session_id: 'covered-switch', agent })
    } finally { await done(f) }
  })
})
