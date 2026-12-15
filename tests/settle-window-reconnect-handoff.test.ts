/** b.8mu Test 28: accepted deferred recovery owns its lifetime across retry stop. */
import { afterEach, expect, test } from 'bun:test'
import { AsyncResource } from 'node:async_hooks'
import type { GetResult, StatusResult } from 'agent-director'
import { createDeliveryLifecycle, NOT_NOW_RETRY_MS, type DeliveryLifecycle } from '../src/delivery-lifecycle.ts'
import { ENTER_DELAY_MS } from '../src/delivery-constants.ts'
import { _buildIsSessionAliveAdapter, _buildReconnectSessionAdapter, _setDeliveryLifecycle } from '../src/server.ts'
import { inspectPersonaUpgrade, setSubmissionInputServices } from '../src/session-manager.ts'
import { getSessionByPersona } from '../src/registry.ts'
import { _resetHealthCheckState, _runHealthCheckTickForTest, initHealthCheck } from '../src/health-check.ts'
import { clearOutageFlag, getOutageFlags } from '../src/outage-state.ts'
import { setOwnRowSettleServices } from '../src/own-row-settle.ts'
import { isInsideAttempt, isInsideTimerRetry, ownRowRetryReadGoes, UNAVAILABLE_RETRY_CAUSE_CONFIG, UNAVAILABLE_RETRY_CONDITION_TMUX_UNAVAILABLE } from '../src/unavailable-retry.ts'
import { runningAgentOf, runningAgentProfileOf } from '../src/running-agent.ts'
import { hasDeliveryReceiptSinceMcpConnected } from '../src/mcp-delivery-state.ts'
import { cannedStatusResult, errConfigMalformed, errTmuxNotAvailable } from './test-helpers/agent-director-stub.ts'
import { makeRecoveryHarness, personaOf, personaRow, installRecoverySubmissionInputServices, type RecoveryHarness } from './test-helpers/recovery-harness.ts'
import { makeInputHoldFixture } from './test-helpers/ad-input-holds.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

function deferred<T>() {
  let resolve!: (answer: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const rigs: Array<{ h: RecoveryHarness; life: DeliveryLifecycle; errors: unknown[]; settle: Array<() => void> }> = []
afterEach(async () => {
  _resetHealthCheckState()
  const failures: unknown[] = []
  for (const { h, life, errors, settle } of rigs.splice(0)) {
    for (const finish of settle) { try { finish() } catch (error) { failures.push(error) } }
    try { await life.stop() } catch (error) { failures.push(error) }
    try { await h.controller.whenRunSettled(h.keys[0]!) } catch (error) { failures.push(error) }
    try { assertNoLeak({ ...h.captured(), lifecycleErrors: errors }) } catch (error) { failures.push(error) }
    failures.push(...errors)
    _setDeliveryLifecycle(undefined)
    setSubmissionInputServices(undefined)
    setOwnRowSettleServices()
    try { h.cleanup() } catch (error) { failures.push(error) }
  }
  if (failures.length) throw new AggregateError(failures, 'reconnect handoff cleanup failed')
})

async function rig(settleMs = 0) {
  const h = makeRecoveryHarness({ harnessNow: true, personas: [{ name: 'handoff', agent_delivery: 'typed' }] })
  const key = h.keys[0]!
  const errors: unknown[] = [], settle: Array<() => void> = []
  // Unlike the general manual clock, native timers retain their scheduling
  // AsyncLocalStorage. Bind here so a stale retry context cannot disappear.
  const life = createDeliveryLifecycle({ clock: { ...h.clock,
    setTimeout: (callback, ms) => h.clock.setTimeout(AsyncResource.bind(callback), ms),
  }, onError: error => { errors.push(error) } })
  rigs.push({ h, life, errors, settle })
  _setDeliveryLifecycle(life)
  setOwnRowSettleServices({ clock: h.clock, effectiveWaitMs: () => settleMs })
  const base = personaRow(h, key, { state: 'waiting', session_id: 'typed-handoff-session' })
  const row = { ...base, labels: { ...base.labels, tag_prompt: '1' } }
  h.script({ getResult: row, statusResult: cannedStatusResult({ state: 'waiting' }) })
  const disk = await makeInputHoldFixture(h.stateDir, h.clock.now)
  disk.store.load(key)
  await installRecoverySubmissionInputServices(h, disk.store)
  const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k), k => h.latch.isLatched(k), k => personaOf(h, k), { noNotice: true })
  const scopes: Array<{ retryCurrent: boolean; attempt: boolean; timerRetry: boolean }> = []
  life.setReconnect(async k => {
    scopes.push({ retryCurrent: ownRowRetryReadGoes(k), attempt: isInsideAttempt(k), timerRetry: isInsideTimerRetry(k) })
    await adapter(k)
  })
  const scheduled: string[] = [], inspections: string[] = []
  // The production health wiring (src/server.ts initHealthCheck): the tick
  // reads the persona's Running Agent profile, and an unknown one schedules
  // nothing (tests/health-check.test.ts "exact disconnected threshold").
  initHealthCheck({
    runningAgentProfile: runningAgentProfileOf,
    hasDeliveryReceiptSinceMcpConnected,
    isSessionAlive: _buildIsSessionAliveAdapter(() => h.config),
    inspectUpgrade: async k => { const result = await inspectPersonaUpgrade(k); inspections.push(result); return result !== 'current' },
    isSessionConnected: k => getSessionByPersona(k)?.connected === true,
    isReconnectDeferred: k => !!life.deferred(k),
    isRestartPendingOrActive: () => false, isAtCap: () => false,
    statRoute: async () => true, scheduleRestart: k => { scheduled.push(k) },
    isShuttingDown: () => false, getPersonas: () => ({ [key]: personaOf(h, key).working_directory }),
    isRetryArmed: k => h.controller.isArmed(k), armRetryTimer: k => { h.controller.arm(k, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG }) },
    now: h.clock.now,
  })
  return { h, key, life, row, disk, adapter, scopes, scheduled, inspections, settle }
}

async function startDeferred(f: Awaited<ReturnType<typeof rig>>) {
  const { h, key } = f
  let refused = false
  h.script({ sendKeysFn: params => {
    if (params.no_enter && !refused) { refused = true; return errTmuxNotAvailable() }
    return {}
  } })
  h.setAction(async k => { await f.adapter(k); return { kind: 'again', reason: 'deferred reconnect owns recovery' } })
  h.controller.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
  await h.clock.advanceTo(h.controller.view(key)!.dueAt!)
  await h.controller.whenRunSettled(key)
  expect(refused).toBe(true)
  expect(h.controller.view(key)?.phase).toBe('waiting')
  expect(f.life.deferred(key)).toBeDefined()
  expect(getOutageFlags(key).has('tmux-unavailable')).toBe(true)
  expect(f.disk.store.get(key).kind).toBe('clear')
}

test.each([0, 1500])('settle %d: deferred typed reconnect sends Enter after text clears its originating retry', async settleMs => {
  const f = await rig(settleMs), { h, key, life } = f
  await startDeferred(f)
  const callsBefore = h.stub.calls.sendKeysCalls.length
  h.connectOnNextEnter(key)
  await h.clock.advance(NOT_NOW_RETRY_MS[0])
  expect(h.controller.isArmed(key)).toBe(false)
  expect(getOutageFlags(key).size).toBe(0)
  expect(f.disk.store.get(key)).toMatchObject({ kind: 'record', record: { step: 'text-ready' } })
  expect(life.owner(key)).toBe('reconnect')
  const beforeEnter = h.timedCalls.length
  await h.clock.advance(ENTER_DELAY_MS)
  expect(h.timedCalls.slice(beforeEnter).map(call => call.verb)).toEqual(['get', 'sendKeys'])
  expect(h.stub.calls.sendKeysCalls.slice(callsBefore)).toEqual([
    { instance_id: f.row.instance_id, text: '/mcp reconnect slack-channel-router', no_enter: true },
    { instance_id: f.row.instance_id, key: 'Enter' },
  ])
  expect(f.scopes).toEqual([{ retryCurrent: true, attempt: true, timerRetry: false }])
  expect(getSessionByPersona(key)?.connected).toBe(true)
  expect(f.disk.store.get(key).kind).toBe('clear')
  expect(life.reconnectInput(key)).toBeUndefined()
  expect(life.deferred(key)).toBeUndefined()
  expect(life.owner(key)).toBe('free')
  const keysAfter = h.stub.calls.sendKeysCalls.length
  await _runHealthCheckTickForTest()
  await _runHealthCheckTickForTest()
  expect(f.inspections).toEqual(['current', 'current'])
  expect(f.scheduled).toEqual([])
  expect(h.stub.calls.sendKeysCalls).toHaveLength(keysAfter)
  expect(h.controller.isArmed(key)).toBe(false)
  expect(h.stub.calls.killCalls).toEqual([])
  expect(h.stub.calls.spawnCalls).toEqual([])
  expect(h.stub.calls.resumeCalls).toEqual([])
  expect(h.episodeNotices).toEqual([])
  expect(h.clock.pendingCount()).toBe(0)
})

test.each(['defer', 'covered request', 'covered run'] as const)('stopped retry cannot grant a late lifecycle %s', async via => {
  const f = await rig(), { h, key, life } = f, barrier = deferred<void>()
  f.settle.push(() => barrier.resolve())
  h.setAction(async k => {
    await barrier.promise
    if (via === 'defer') life.defer(k)
    else if (via === 'covered request') life.requestCoveredReconnect(k, 'late-request', f.row.session_id)
    else life.beginCoveredReconnect(k, f.row.session_id)
    return { kind: 'again' }
  })
  h.controller.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
  await h.clock.advanceTo(h.controller.view(key)!.dueAt!)
  h.controller.stop(key, 'explicit caller stop')
  barrier.resolve()
  await h.controller.whenRunSettled(key)
  expect(life.deferred(key)).toBeUndefined()
  expect(life.coveredReconnect(key)).toBeUndefined()
  expect(life.coveredReconnectRun(key)).toBeUndefined()
  expect(h.clock.pendingCount()).toBe(0)
  expect(f.scopes).toEqual([])
  expect(h.stub.calls.getCalls).toEqual([])
  expect(h.stub.calls.sendKeysCalls).toEqual([])
})

test.each(['waiting', 'error'] as const)('explicit stop before the adapter initial %s answer creates no handoff', async answer => {
  const f = await rig(), { h, key, life } = f, status = deferred<StatusResult>()
  f.settle.push(() => status.resolve(cannedStatusResult({ state: 'waiting' })))
  h.stub.client.status = () => status.promise
  h.setAction(async k => { await f.adapter(k); return { kind: 'again' } })
  h.controller.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
  await h.clock.advanceTo(h.controller.view(key)!.dueAt!)
  h.controller.stop(key, 'explicit caller stop')
  if (answer === 'error') status.reject(errConfigMalformed())
  else status.resolve(cannedStatusResult({ state: 'waiting' }))
  await h.controller.whenRunSettled(key)
  expect(life.deferred(key)).toBeUndefined()
  expect(f.scopes).toEqual([])
  expect(getOutageFlags(key).size).toBe(0)
  expect(h.controller.isArmed(key)).toBe(false)
  expect(h.clock.pendingCount()).toBe(0)
  expect(h.stub.calls.sendKeysCalls).toEqual([])
  expect(h.episodeNotices).toEqual([])
})

test('health joins an in-flight lifecycle inspection after the originating retry stops', async () => {
  const f = await rig(), { h, key, life } = f
  await startDeferred(f)
  const inspection = deferred<GetResult>(), readStarted = deferred<void>()
  f.settle.push(() => inspection.resolve(f.row))
  let gets = 0
  h.stub.client.get = () => { gets++; readStarted.resolve(); return inspection.promise }
  const release = life.acquire(key, 'delivery')!
  f.settle.push(release)
  await h.clock.advance(NOT_NOW_RETRY_MS[0])
  await readStarted.promise
  // The deferred timer is running, but the retry controller's own action is
  // waiting. This condition end must not invalidate the lifecycle's read.
  expect(h.controller.conditionEnded(key, UNAVAILABLE_RETRY_CONDITION_TMUX_UNAVAILABLE)).toBe('stopped')
  // Clear through the same successful tmux call in the normal regression;
  // here the flag is cleared explicitly to isolate the shared inspection.
  clearOutageFlag(key, 'tmux-unavailable')
  let tickFinished = false
  const tick = _runHealthCheckTickForTest().then(() => { tickFinished = true })
  await h.clock.flush()
  expect(tickFinished).toBe(false)
  expect(gets).toBe(1)
  inspection.resolve(f.row)
  await tick
  expect(tickFinished).toBe(true)
  await h.clock.flush()
  expect(f.inspections).toEqual(['current'])
  expect(f.scheduled).toEqual([])
  h.stub.client.get = async () => { gets++; return f.row }
  await _runHealthCheckTickForTest()
  expect(f.inspections).toEqual(['current', 'current'])
  // The row's own Agent is the Running Agent: Claude's profile reconnects.
  expect(runningAgentOf(key)).toBe('claude')
  expect(f.scheduled).toEqual([key])
  release()
  h.connectOnNextEnter(key)
  await h.clock.advance(NOT_NOW_RETRY_MS[0] + ENTER_DELAY_MS)
  expect(getSessionByPersona(key)?.connected).toBe(true)
  await _runHealthCheckTickForTest()
  expect(f.scheduled).toEqual([key])
  expect(h.controller.isArmed(key)).toBe(false)
  expect(life.deferred(key)).toBeUndefined()
})

test.each(['forget', 'stop', 'hold'] as const)('lifecycle %s still prevents Enter after an accepted recovery handoff', async stopped => {
  const f = await rig(), { h, key, life } = f
  await startDeferred(f)
  const afterRefusal = h.stub.calls.sendKeysCalls.length
  await h.clock.advance(NOT_NOW_RETRY_MS[0])
  expect(h.stub.calls.sendKeysCalls.length).toBe(afterRefusal + 1)
  if (stopped === 'forget') life.forget(key)
  else if (stopped === 'hold') life.holdInput(key)
  else await life.stop()
  await h.clock.advance(ENTER_DELAY_MS)
  expect(h.stub.calls.sendKeysCalls.slice(afterRefusal).every(call => call.no_enter)).toBe(true)
  expect(getSessionByPersona(key)).toBeUndefined()
  expect(h.controller.isArmed(key)).toBe(false)
})
