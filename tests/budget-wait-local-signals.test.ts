import { observeRunningAgentRow } from '../src/running-agent.ts'
import type { Client } from 'agent-director'
import { expect, test } from 'bun:test'
import { getFailureCount } from '../src/backoff.ts'
import { createCoveredReconnect, COVERED_RESUME_RESUMED } from '../src/covered-delivery.ts'
import { createDeliveryAdScope } from '../src/delivery-ad-scope.ts'
import { DeliveryBudgetWait } from '../src/delivery-engine.ts'
import { createDeliveryLifecycle, NOT_NOW_RETRY_MS } from '../src/delivery-lifecycle.ts'
import { beginOwnRowRead, cancelOwnRowSettles, OwnRowSettleCancelled } from '../src/own-row-settle.ts'
import { _buildReconnectSessionAdapter, _setDeliveryLifecycle } from '../src/server.ts'
import {
  handleDeliveryKeyError, handleDeliveryReadError, readPersonaOwnRow, readPersonaOwnRowStatus,
} from '../src/session-manager.ts'
import {
  cannedBusyResult, cannedDeliveryLookup, cannedGetResult, cannedStatusResult, errCallTimeout, makeStubClient,
} from './test-helpers/agent-director-stub.ts'
import { COVERED_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { makeBusyHarness } from './test-helpers/busy-send.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { runInFakeHomeTestCase } from './test-helpers/fake-home-subprocess.ts'
import { makeRecoveryHarness, personaOf, personaRow } from './test-helpers/recovery-harness.ts'

// Focused children take about 200 ms here. SIGKILL also bounds fake-clock
// promise spins and cleanup; Bun's own timeout cannot interrupt those spins.
const WATCHDOG_MS = 5_000
const signalKinds = ['budget', 'cancel'] as const
const signalOf = (kind: typeof signalKinds[number]) => kind === 'budget' ? new DeliveryBudgetWait(4321) : new OwnRowSettleCancelled()
function regression<T extends { name: string }>(rows: readonly T[], body: (row: T) => Promise<void>) {
  test.each([...rows])('$name', async row => {
    await runInFakeHomeTestCase({ testPath: import.meta.path, name: row.name, timeoutMs: WATCHDOG_MS }, () => body(row))
  }, WATCHDOG_MS + 2_000)
}
async function outcome(run: () => Promise<unknown>) {
  try { return { value: await run(), error: undefined } } catch (error) { return { value: undefined, error } }
}

regression((['shared', 'server'] as const).flatMap(entry => signalKinds.flatMap(kind =>
  (['current', 'revoked'] as const).map(owner => ({ entry, kind, owner, name: `${entry} status hook ${kind} with ${owner} reader` })))), async ({ entry, kind, owner }) => {
  const scope = createDeliveryAdScope(), h = makeRecoveryHarness({ deliveryScope: scope, harnessNow: true })
  const key = h.keys[0]!, signal = signalOf(kind)
  let armed = entry === 'shared', rejected = 0
  h.script({ getFn: () => { armed = true; return personaRow(h, key) } })
  const expectedCalls = structuredClone(h.stub.calls)
  if (entry === 'server') expectedCalls.getCalls.push({ instance_id: personaRow(h, key).instance_id })
  const run: () => Promise<unknown> = entry === 'shared' ? () => readPersonaOwnRowStatus(key, { site: 'local signal test', what: 'status' })
    : () => _buildReconnectSessionAdapter(k => personaOf(h, k))(key)
  try {
    const answer = await outcome(() => scope.run(key, h.stub.client as unknown as Client, () => {
      if (!armed) return
      rejected++
      if (owner === 'revoked') cancelOwnRowSettles(key)
      throw signal
    }, run))
    expect(rejected).toBe(1)
    expect(h.stub.calls.statusCalls).toEqual([])
    expect(h.stub.calls.getCalls).toHaveLength(entry === 'server' ? 1 : 0)
    expect(h.stub.calls).toEqual(expectedCalls)
    if (owner === 'current') { expect(answer.error).toBe(signal); expect(answer.value).toBeUndefined() }
    else { expect(answer.error).toBeUndefined(); expect(answer.value).toEqual(entry === 'shared' ? { kind: 'skipped' } : 'transient') }
    expect(h.errors).toEqual([])
    expect(h.notices).toEqual([])
    expect(getFailureCount(key)).toBe(0)
    expect(h.controller.isArmed(key)).toBe(false)
    expect(h.latch.isLatched(key)).toBe(false)
  } finally { try { assertNoLeak(h.captured()) } finally { h.cleanup() } }
})

// Qualification itself reports a stopped caller. The catch must recheck
// cancellation silently, rather than duplicate that single diagnostic.
regression((['get', 'status'] as const).map(verb => ({ verb, name: `shared ${verb} qualification reports its stopped caller once` })), async ({ verb }) => {
  const h = makeRecoveryHarness({ harnessNow: true }), key = h.keys[0]!
  h.script({ getFn: () => personaRow(h, key, { state: 'pending', launch_started_at: undefined }),
    statusFn: () => cannedStatusResult({ state: 'pending', launch_started_at: undefined }) })
  try {
    const at = { site: 'local signal test', what: verb, actGoes: () => false }
    expect(await (verb === 'get' ? readPersonaOwnRow(key, at) : readPersonaOwnRowStatus(key, at))).toEqual({ kind: 'skipped' })
    expect(h.errors.filter(line => line.includes('settled after its caller stopped'))).toHaveLength(1)
    expect(h.errors).toHaveLength(1)
    expect(h.stub.calls.getCalls).toHaveLength(verb === 'get' ? 1 : 0)
    expect(h.stub.calls.statusCalls).toHaveLength(verb === 'status' ? 1 : 0)
    expect(h.notices).toEqual([])
  } finally { try { assertNoLeak(h.captured()) } finally { h.cleanup() } }
})

regression((['shared', 'server'] as const).map(entry => ({ entry, name: `${entry} status budget reaches the engine deadline` })), async ({ entry }) => {
  const scope = createDeliveryAdScope(), h = makeRecoveryHarness({ deliveryScope: scope, harnessNow: true })
  const key = h.keys[0]!, delayMs = 4321, signal = new DeliveryBudgetWait(delayMs), escaped: unknown[] = [], attempts: number[] = []
  let armed = entry === 'shared', rejected = false
  h.script({ getFn: () => { armed = true; return personaRow(h, key) }, statusFn: () => cannedStatusResult({ state: 'pending', launch_started_at: '2026-12-17T00:00:00Z' }) })
  const run: () => Promise<unknown> = entry === 'shared' ? () => readPersonaOwnRowStatus(key, { site: 'local signal test', what: 'status' })
    : () => _buildReconnectSessionAdapter(k => personaOf(h, k))(key)
  const engine = await makeEngineHarness({ keys: [key], clock: h.clock, reconnect: (k, client, beforeCall) => {
    attempts.push(h.clock.now())
    return scope.run(k, client as unknown as Client, () => {
      if (armed && !rejected) { rejected = true; throw signal }
      beforeCall()
    }, async () => { try { await run() } catch (error) { escaped.push(error); throw error } })
  }, clientFor: async () => h.stub.client })
  try {
    _setDeliveryLifecycle(engine.lifecycle)
    observeRunningAgentRow(key, engine.p(key).row)
    engine.p(key).connected = false
    engine.lifecycle.defer(key)
    await h.clock.advance(NOT_NOW_RETRY_MS[0])
    expect(escaped).toHaveLength(1)
    expect(escaped[0]).toBe(signal)
    expect(h.errors).toEqual([])
    expect(engine.lifecycle.deferred(key)).toBeDefined()
    const before = structuredClone(h.stub.calls), started = attempts[0]!
    await h.clock.advance(delayMs - 1)
    expect(attempts).toEqual([started]); expect(h.stub.calls).toEqual(before)
    await h.clock.advance(1)
    expect(attempts).toEqual([started, started + delayMs])
    expect(h.stub.calls.statusCalls).toHaveLength(1)
    expect(engine.errors).toEqual([])
    expect(h.errors).toHaveLength(entry === 'server' ? 1 : 0) // The admitted retry reports its pending row.
  } finally {
    try { assertNoLeak([h.captured(), engine.errors, writtenFile(engine.root)]) }
    finally { await engine.cleanup(); _setDeliveryLifecycle(undefined); h.cleanup() }
  }
})

regression(signalKinds.flatMap(kind => (['current', 'not-ready'] as const).map(owner =>
  ({ kind, owner, name: `conditional pause ${kind} with ${owner} continuation` }))), async ({ kind, owner }) => {
  const client = makeStubClient({ binaryVersion: COVERED_AD_VERSION })
  const life = createDeliveryLifecycle({}), signal = signalOf(kind), key = 'alpha'
  let row = cannedGetResult({ instance_id: 'cscb_alpha', busy_send: 'covered' }), ready = true, blocked = true
  const continuation = life.beginCoveredReconnect(key, row.session_id)!, run = createCoveredReconnect()
  const calls: string[] = [], notices: string[] = [], refusals: string[] = []
  const input = { key, row, client, continuation, ready: () => ready,
    readRow: async () => { calls.push('get'); return row },
    pause: async () => {
      if (blocked) { if (owner === 'not-ready') ready = false; throw signal }
      calls.push('pause'); row = { ...row, state: 'ended' }
    }, resume: async (): Promise<typeof COVERED_RESUME_RESUMED> => { calls.push('resume'); return COVERED_RESUME_RESUMED },
    log: (line: string) => notices.push(line), notify: (line: string) => notices.push(line),
    onPauseRefused: (cause: string) => refusals.push(cause),
  }
  try {
    expect((await outcome(() => run(input))).error).toBe(signal)
    expect(continuation.resumePending).toBeUndefined()
    expect(continuation.resumeAttempt).toBeUndefined()
    expect(calls).toEqual(['get']); expect(refusals).toEqual([]); expect(notices).toEqual([])
    blocked = false; ready = true
    expect(await run(input)).toBe('ok')
    expect(calls).toEqual(['get', 'get', 'pause', 'get', 'resume'])
    expect(refusals).toEqual([]); expect(notices).toEqual([])
  } finally { assertNoLeak([calls, notices, refusals]); await life.stop() }
})

regression([{ name: 'conditional pause budget schedules the single still-needed native pause' }], async () => {
  const signal = new DeliveryBudgetWait(4321), key = 'alpha', run = createCoveredReconnect()
  let blocked = true, row = cannedGetResult({ instance_id: 'cscb_alpha', busy_send: 'covered' })
  const client = makeStubClient({ binaryVersion: COVERED_AD_VERSION,
    pauseFn: () => { row = { ...row, state: 'ended' }; return {} }, resumeFn: () => ({ instance_id: row.instance_id }) })
  const calls: string[] = [], notices: string[] = [], refused: string[] = []
  const h = await makeEngineHarness({ clientFor: async () => client, reconnect: async (_key, _client, beforeCall) => {
    const answer = await run({ key, row, client, continuation: h.lifecycle.coveredReconnectRun(key), ready: () => true,
      readRow: async () => row,
      pause: async () => { beforeCall(); if (blocked) { blocked = false; throw signal }; calls.push('pause'); await client.pause({ instance_id: row.instance_id, only_if_waiting: true }) },
      resume: async () => { beforeCall(); calls.push('resume'); await client.resume({ instance_id: row.instance_id }); return COVERED_RESUME_RESUMED },
      onPauseRefused: cause => refused.push(cause), log: line => notices.push(line), notify: line => notices.push(line),
    })
    if (answer === 'ok') h.lifecycle.clearDeferred(key)
  } })
  observeRunningAgentRow(key, row)
  h.p().connected = false
  const continuation = h.lifecycle.beginCoveredReconnect(key, row.session_id)!
  try {
    h.lifecycle.defer(key)
    await h.clock.advance(NOT_NOW_RETRY_MS[0])
    expect(h.lifecycle.coveredReconnectRun(key)).toBe(continuation)
    expect(continuation.resumePending).toBeUndefined()
    expect(continuation.retryDelayMs).toBeUndefined()
    expect(calls).toEqual([]); expect(refused).toEqual([]); expect(notices).toEqual([])
    await h.clock.advance(signal.delayMs - 1)
    expect(calls).toEqual([])
    await h.clock.advance(1)
    expect(calls).toEqual(['pause', 'resume'])
    expect(h.errors).toEqual([]); expect(refused).toEqual([]); expect(notices).toEqual([])
  } finally { try { assertNoLeak([h.errors, calls, refused, notices, writtenFile(h.root)]) } finally { await h.cleanup() } }
})

regression(signalKinds.flatMap(kind => (['current', 'revoked'] as const).map(owner =>
  ({ kind, owner, name: `covered fresh recovery ${kind} with ${owner} reader` }))), async ({ kind, owner }) => {
  const h = await makeBusyHarness(), signal = signalOf(kind)
  let current = true
  try {
    h.script.sendKeysError = errCallTimeout('send-keys')
    expect((await outcome(() => h.step())).error).toBe(h.script.sendKeysError)
    h.script.sendKeysError = undefined
    h.script.getDeliveryResult = cannedDeliveryLookup(null, 'unknown')
    await h.advance()
    const intent = h.intent()
    h.read(async () => { if (owner === 'revoked') current = false; throw signal })
    const answer = await outcome(() => h.step({ current: () => current }))
    if (owner === 'current') expect(answer.error).toBe(signal)
    else expect(answer.error).toBeInstanceOf(OwnRowSettleCancelled)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.intent()).toEqual(intent)
    expect(h.logs).toEqual([]); expect(h.notices).toEqual([]); expect(h.infos).toEqual([])
    h.read(async () => h.row); current = true
    h.script.sendKeysResult = cannedBusyResult({ class: 'delivered_confirmed', final: true, wait: null })
    // A local signal must retain only the normal observation spacing,
    // never the COVERED_DELIVERY_RETRY_MS read-failure hold (60 s).
    await h.advance()
    expect(await h.step({ current: () => current })).toBe('delivered')
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    expect(h.calls.sendKeysCalls[1]!.delivery_request_id).toBe(intent.delivery_request_id)
    expect(h.records().filter(record => record.kind === 'submitted')).toHaveLength(1)
    expect(h.records().filter(record => record.kind === 'delivered')).toHaveLength(1)
    expect(h.notices).toEqual([])
  } finally { try { assertNoLeak([h.logs, h.infos, h.notices, h.calls, writtenFile(h.root)]) } finally { await h.cleanup() } }
})

regression(signalKinds.flatMap(kind => (['current', 'revoked'] as const).map(owner =>
  ({ kind, owner, name: `executor dispatch ${kind} with ${owner} operation` }))), async ({ kind, owner }) => {
  const signal = signalOf(kind), diagnosed: unknown[] = []
  const h = await makeEngineHarness({ onKeyError: async (_key, error) => { diagnosed.push(error) } })
  let blocked = false
  try {
    await h.accept()
    h.p().keyHook = () => {
      blocked = true
      if (owner === 'revoked') cancelOwnRowSettles('alpha')
      return signal
    }
    await h.tick()
    expect(blocked).toBe(true)
    expect(diagnosed).toEqual([]); expect(h.errors).toEqual([])
    expect(h.keyCalls()).toHaveLength(1)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.restarts).toEqual([])
    expect(h.records().filter(record => ['refused', 'submission-blocked', 'delivered'].includes(record.kind))).toEqual([])
    const calls = [...h.calls]
    // Cancellation terminates this invocation; budget schedules exactly its
    // own delay. Neither path dispatches a second key inside that interval.
    if (kind === 'budget' && owner === 'current') {
      await h.clock.advance(signal instanceof DeliveryBudgetWait ? signal.delayMs - 1 : 0)
      expect(h.calls).toEqual(calls)
    }
  } finally { try { assertNoLeak([h.errors, diagnosed, h.events, writtenFile(h.root)]) } finally { await h.cleanup() } }
})

regression((['get', 'read-pane', 'key'] as const).flatMap(entry => signalKinds.map(kind =>
  ({ entry, kind, name: `delivery ${entry} adapter propagates retained ${kind}` }))), async ({ entry, kind }) => {
  const h = makeRecoveryHarness({ harnessNow: true }), key = h.keys[0]!, signal = signalOf(kind)
  const ownership = beginOwnRowRead(key), before = structuredClone(h.stub.calls)
  try {
    const answer = await outcome(() => entry === 'key' ? handleDeliveryKeyError(key, signal, personaRow(h, key)) : handleDeliveryReadError(key, signal, entry))
    expect(answer.error).toBe(signal)
    expect(ownership.current()).toBe(true)
    expect(h.stub.calls).toEqual(before)
    expect(h.errors).toEqual([]); expect(h.notices).toEqual([])
    expect(h.controller.isArmed(key)).toBe(false)
    expect(h.latch.isLatched(key)).toBe(false)
    expect(getFailureCount(key)).toBe(0)
  } finally { try { assertNoLeak(h.captured()) } finally { h.cleanup() } }
})
