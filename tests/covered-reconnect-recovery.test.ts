/** Production engine + server adapter, retained journals and authoritative AD facts. */
import type { Client, SendKeysParams } from 'agent-director'
import { describe, expect, test } from 'bun:test'
import { _buildReconnectSessionAdapter, _setDeliveryLifecycle } from '../src/server.ts'
import { applyDeliveryOwnRowRead, clearNotConnectedEpisodes, forgetNotConnectedEpisode, reconnectMcpWithCause, setDeliveryPersonaLookup } from '../src/session-manager.ts'
import { createDeliveryAdScope } from '../src/delivery-ad-scope.ts'
import { createDeliveryLifecycle, NOT_NOW_RETRY_MS } from '../src/delivery-lifecycle.ts'
import { scheduleRestart } from '../src/restart.ts'
import { DELIVERY_ROW_POLL_MS } from '../src/delivery-engine.ts'
import { COVERED_RECONNECT_RECONCILE_MS } from '../src/delivery-constants.ts'
import { latchRowStateRead } from '../src/conflict-latch.ts'
import { registerSession, unregisterSession } from '../src/registry.ts'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { makeRecoveryHarness, personaOf, personaRow } from './test-helpers/recovery-harness.ts'
import { cannedBusyResult, cannedDeliveryLookup, cannedStatusResult, errCallTimeout, errTmuxSessionCreate } from './test-helpers/agent-director-stub.ts'
import { COVERED_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { makeTransport, makeSessionServer } from './test-helpers/persona-routing-harness.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

describe('b.6hj CR1 interrupted conditional reconnect', () => {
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
    _setDeliveryLifecycle(life)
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
    } finally { await life.stop(); _setDeliveryLifecycle(undefined); clearNotConnectedEpisodes(); h.cleanup() }
  })
})
