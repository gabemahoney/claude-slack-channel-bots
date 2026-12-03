/** Production engine + server adapter, retained journals and authoritative AD facts. */
import type { Client, SendKeysParams } from 'agent-director'
import { describe, expect, test } from 'bun:test'
import { _buildReconnectSessionAdapter, _setDeliveryLifecycle } from '../src/server.ts'
import { applyDeliveryOwnRowRead, clearNotConnectedEpisodes, forgetNotConnectedEpisode, reconnectMcpWithCause, restartCapReachedNoticeText, setDeliveryPersonaLookup } from '../src/session-manager.ts'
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
import { expectPendingOnlyWatch, makeRecoveryHarness, personaOf, personaRow, retryNow, retryWaitMs } from './test-helpers/recovery-harness.ts'
import { cannedBusyResult, cannedDeliveryLookup, cannedSpawnResult, cannedStatusResult, errCallTimeout, errCwdNotFound, errInstanceIdCollision, errInvalidFlags, errJsonlMissing, errJsonlNeverWritten, errNoSessionId, errTmuxSessionConflict, errTmuxSessionCreate } from './test-helpers/agent-director-stub.ts'
import { COVERED_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { makeTransport, makeSessionServer } from './test-helpers/persona-routing-harness.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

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
