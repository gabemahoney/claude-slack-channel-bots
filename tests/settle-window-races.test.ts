import { observeRunningAgentRow } from '../src/running-agent.ts'
import { requireClaudePersona } from './test-helpers/persona-config.ts'
/** b.8mu review regressions: ownership starts before the first AD await. */
import { afterEach, describe, expect, test } from 'bun:test'
import { AsyncResource } from 'node:async_hooks'
import { join } from 'node:path'
import { readFileSync, symlinkSync } from 'node:fs'
import type { Client, FindMissingResult, GetResult, StatusResult, ReadPaneResult } from 'agent-director'
import { HOLD_RECOVERY_HEAD, CONFLICT_RECOVERY_HEAD, latchRowStateRead, LATCH_CASE_CONFLICTING_LABELS, LATCH_CASE_OWN_ID, REFUSED_OPERATION_NONE, createConflictLatch, conflictLatchOwnerCount } from '../src/conflict-latch.ts'
import { applyDeliveryOwnRowRead, cancelWorkingRowWait, readPersonaOwnRow, readPersonaOwnRowStatus, buildLatchRecheck, setConflictLatch, inspectPersonaUpgrade, checkLaunchConfigDir, createOldLifeHoldEndRetry, refreshDeliveryTranscript, setDeliveryLifecycle } from '../src/session-manager.ts'
import { _buildReconnectSessionAdapter, _buildIsSessionAliveAdapter, _setDeliveryLifecycle } from '../src/server.ts'
import { createDeliveryLifecycle, NOT_NOW_RETRY_MS, type DeliveryLifecycle } from '../src/delivery-lifecycle.ts'
import { createCoveredReconnect } from '../src/covered-delivery.ts'
import { COVERED_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { setOwnRowSettleServices, closeOwnRowReads, beginOwnRowRead, cancelOwnRowSettles, ownRowReadOwnerCount, qualifyOwnRowRead, OwnRowSettleCancelled } from '../src/own-row-settle.ts'
import { AD_STATE_SETTLE_MAX_MS } from '../src/ad-settings.ts'
import { captureOwnRowObservation, setOwnRowObservationLatch } from '../src/own-row-observation.ts'
import { UNAVAILABLE_RETRY_CAUSE_CONFIG, ownRowRetryReadGoes, runOutsideAttempts, runDetachedRecoveryAttempt, runWithOwnRowRecoveryScope } from '../src/unavailable-retry.ts'
import { getOutageFlags, withOutageDetection } from '../src/outage-state.ts'
import { cannedStatusResult, cannedListRow, cannedKillResult, cannedFindMissing, errConfigMalformed, errInstanceIdCollision, errTmuxSessionConflict, errSpawnNotFound, cannedResumeResult, errSubmissionUnconfirmed, cannedBusyResult, cannedDeliveryLookup, makeStubClient, makeStubCallLog, errTmuxUnresponsive } from './test-helpers/agent-director-stub.ts'
import { cannedReadPaneResult } from './test-helpers/ad-results.ts'
import { makeRecoveryHarness, personaOf, personaRow, type RecoveryHarness } from './test-helpers/recovery-harness.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { isRestartPendingOrActive, scheduleRestart, _setRestartTimerClock } from '../src/restart.ts'
import { createLiveRowSequenceRegistry, LIVE_ROW_SEQUENCE_ENTRY_GET, LIVE_ROW_READ_REFUSED } from '../src/live-row-sequence.ts'
import { createPersonaEpisodes, createTmuxUnresponsiveCondition } from '../src/persona-episodes.ts'
import { createPersonaBringUpController } from '../src/persona-bringup-controller.ts'
import { makeConnectionHarness } from './test-helpers/persona-connection-harness.ts'
import { createReplyReminders } from '../src/reply-reminder.ts'
import { slackInput, fixedRecord, sentRecord, deliveredRecord } from './test-helpers/delivery-queue.ts'
import { createDeliveryAdScope } from '../src/delivery-ad-scope.ts'
import { makeInputHoldFixture } from './test-helpers/ad-input-holds.ts'
import { durableIo, holdFirstSync } from './test-helpers/durable-io.ts'
import { makeReloadHarness } from './test-helpers/reload-harness.ts'
import { confirmReload } from './test-helpers/reload-confirmation.ts'
import type { ReplyReminderQueue } from '../src/delivery-queue.ts'
import { OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1, OLD_LIFE_HOLD_END_READ_ENDED } from '../src/retired-keys.ts'

const runs: RecoveryHarness[] = [], engines: EngineHarness[] = []
const rechecks: ReturnType<typeof buildLatchRecheck>[] = []
const lifecycles: DeliveryLifecycle[] = []
const site = { site: 'initial read race', what: 'get/status' }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
function callsOf(h: RecoveryHarness) {
  return structuredClone(Object.fromEntries(Object.entries(h.stub.calls).filter(([name]) => name.endsWith('Calls'))))
}
function rig(settleMs = 0) {
  const h = makeRecoveryHarness({ harnessNow: true, latchRecheck: true })
  runs.push(h)
  setOwnRowSettleServices({ clock: h.clock, effectiveWaitMs: () => settleMs })
  return h
}
function preserveTimerContext(h: RecoveryHarness): void {
  const setTimer = h.clock.setTimeout
  h.clock.setTimeout = (callback, ms) => setTimer(AsyncResource.bind(callback), ms)
}
async function runOrigin(h: RecoveryHarness, action: () => void | Promise<void>): Promise<void> {
  const key = h.keys[0]!
  h.setAction(async () => { await action(); return { kind: 'stop', reason: 'independent owner accepted the handoff' } })
  h.controller.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
  await h.clock.advanceTo(h.controller.view(key)!.dueAt!)
  await h.controller.whenRunSettled(key)
  expect(h.controller.isArmed(key)).toBe(false)
}
function replace(h: RecoveryHarness, key: string) {
  h.latchSet.set(key, { latchCase: LATCH_CASE_CONFLICTING_LABELS, refusedOperation: REFUSED_OPERATION_NONE,
    rowState: latchRowStateRead('pending'), sessionName: 'diagnostic session' })
  h.latchSet.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
}
afterEach(async () => {
  const failures: unknown[] = []
  try {
    for (const controller of rechecks.splice(0)) {
      try { controller.stopAll() } catch (error) { failures.push(error) }
    }
    for (const life of lifecycles.splice(0)) {
      try { await life.stop() } catch (error) { failures.push(error) }
    }
    _setDeliveryLifecycle(undefined)
    for (const e of engines.splice(0)) {
      try { assertNoLeak({ errors: e.errors, events: e.events, calls: e.calls }) }
      catch (error) { failures.push(error) }
      finally { try { await e.cleanup() } catch (error) { failures.push(error) } }
    }
    for (const h of runs.splice(0)) {
      try { assertNoLeak(h.captured()) }
      catch (error) { failures.push(error) }
      finally { try { h.cleanup() } catch (error) { failures.push(error) } }
    }
  } finally { setOwnRowSettleServices() }
  if (failures.length > 0) throw new AggregateError(failures, 'race suite cleanup failed')
})

describe('request-time latch ownership', () => {
  const cases = (['get', 'status', 'health', 'delivery'] as const).flatMap(via => [false, true].map(existing =>
    [`${via}: ${existing ? 'existing' : 'first in-flight'} hold replaced before answer stays held`, via, existing] as const))
  test.each(cases)('%s', async (_title, via, existing) => {
    const h = rig(), key = h.keys[0]!
    if (existing) h.latchSet.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
    const get = deferred<GetResult>(), status = deferred<StatusResult>()
    let e: EngineHarness | undefined
    let work: Promise<unknown>
    if (via === 'delivery') {
      e = await makeEngineHarness({ keys: [key], clock: h.clock, isHeld: () => false, onRow: applyDeliveryOwnRowRead,
        clientFor: async () => ({ ...h.stub.client, get: () => get.promise }) })
      engines.push(e)
      await e.accept('queued request', key)
      work = e.tick(key)
    } else {
      h.stub.client.get = () => get.promise
      h.stub.client.status = () => status.promise
      work = via === 'get' ? readPersonaOwnRow(key, site) : via === 'status'
        ? readPersonaOwnRowStatus(key, site) : _buildIsSessionAliveAdapter(() => h.config)(key)
    }
    await h.clock.flush()
    if (!existing) h.latchSet.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
    replace(h, key)
    const replacement = h.latch.record(key)
    get.resolve(personaRow(h, key, { state: 'working' }))
    status.resolve(cannedStatusResult({ state: 'working' }))
    await work
    await h.clock.flush()
    expect(h.latch.record(key)).toBe(replacement)
    expect(h.episodeNotices.filter(n => n.text.startsWith(HOLD_RECOVERY_HEAD))).toEqual([])
    expect(h.stub.calls.spawnCalls).toEqual([])
    expect(h.stub.calls.resumeCalls).toEqual([])
  })
})

describe('cancellation before the initial AD response', () => {
  const cases = [0, 1500].flatMap(settleMs => (['get', 'status', 'health', 'reconnect'] as const).flatMap(via =>
    (['persona', 'shutdown'] as const).map(how => [`${via}, settle ${settleMs}, ${how}: late ambiguous answer has no effects`, settleMs, via, how] as const)))
  test.each(cases)('%s', async (_title, settleMs, via, how) => {
    const h = rig(settleMs), key = h.keys[0]!, get = deferred<GetResult>(), status = deferred<StatusResult>()
    const latch = createConflictLatch({ log: line => h.errors.push(line) })
    setConflictLatch(latch)
    const recheck = buildLatchRecheck({ latch, clock: h.clock, serialize: h.serializer.run,
      appliedConfig: () => h.config, episodes: h.episodes, log: line => h.errors.push(line) })
    rechecks.push(recheck)
    let calls = 0
    h.script({ getResult: personaRow(h, key, { state: 'waiting' }) })
    if (via !== 'reconnect') h.stub.client.get = () => { calls++; return get.promise }
    h.stub.client.status = () => { calls++; return status.promise }
    const read = () => via === 'get' ? readPersonaOwnRow(key, site) : via === 'status'
      ? readPersonaOwnRowStatus(key, site) : via === 'health' ? _buildIsSessionAliveAdapter(() => h.config)(key)
        : _buildReconnectSessionAdapter(k => personaOf(h, k), () => latch.isLatched(key), k => personaOf(h, k), { noNotice: true })(key)
    const work = read()
    await h.clock.flush()
    expect(calls).toBe(1)
    if (how === 'persona') cancelWorkingRowWait(key)
    else recheck.stopAll()
    get.resolve(personaRow(h, key, { state: 'pending', launch_started_at: undefined }))
    status.resolve(cannedStatusResult({ state: 'pending', launch_started_at: undefined }))
    await h.clock.flush()
    const timersAfterAnswer = h.clock.pendingCount()
    await h.clock.advance(settleMs)
    await work
    expect(timersAfterAnswer).toBe(0)
    expect(calls).toBe(1)
    expect(h.latch.isLatched(key)).toBe(false)
    expect(latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    expect(h.stub.calls.spawnCalls).toEqual([])
    expect(h.stub.calls.resumeCalls).toEqual([])
    if (how === 'persona') {
      h.stub.client.get = async () => { if (via === 'get') calls++; return personaRow(h, key, { state: 'working' }) }
      h.stub.client.status = async () => { calls++; return cannedStatusResult({ state: 'working' }) }
      await read()
      expect(calls).toBe(2)
    } else {
      if (via !== 'reconnect') { await read(); expect(calls).toBe(1) }
    }
    recheck.stopAll()
  })
})


describe('startup and delivery initial-read cancellation', () => {
  const cases = [0, 1500].flatMap(settleMs => (['persona', 'shutdown'] as const).map(how => [settleMs, how] as const))
  test.each(cases.map(([settleMs, how]) => [`startup settle ${settleMs}, ${how}: no late qualification or cleanup`, settleMs, how] as const))('%s', async (_title, settleMs, how) => {
    const h = rig(settleMs), key = h.keys[0]!, answer = deferred<GetResult>()
    h.script({ listResult: { spawns: [cannedListRow({ state: 'pending' }, personaOf(h, key), h.home, 'light')] } })
    let calls = 0
    h.stub.client.get = () => { calls++; return answer.promise }
    const work = h.startSweep()
    await h.clock.flush()
    expect(calls).toBe(1)
    if (how === 'persona') cancelWorkingRowWait(key)
    else closeOwnRowReads()
    answer.resolve(personaRow(h, key, { state: 'pending', launch_started_at: undefined }))
    await work
    expect(h.clock.pendingCount()).toBe(0)
    await h.clock.advance(settleMs)
    expect(calls).toBe(1)
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    expect(h.stub.calls.killCalls).toEqual([])
  })
  test.each(cases.map(([settleMs, how]) => [`delivery settle ${settleMs}, ${how}: no late timer, callback, keys or recovery`, settleMs, how] as const))('%s', async (_title, settleMs, how) => {
    const h = rig(settleMs), key = h.keys[0]!, answer = deferred<GetResult>()
    let calls = 0, observations = 0
    const e = await makeEngineHarness({ keys: [key], clock: h.clock, ownRowSettle: { clock: h.clock, effectiveWaitMs: () => settleMs },
      clientFor: async () => ({ ...h.stub.client, get: () => { calls++; return answer.promise } }),
      onRow: (key, row, observation) => { observations++; return applyDeliveryOwnRowRead(key, row, observation) } })
    engines.push(e)
    await e.accept('cancelled delivery read', key)
    const work = e.tick(key)
    await h.clock.flush()
    expect(calls).toBe(1)
    if (how === 'persona') cancelWorkingRowWait(key)
    else closeOwnRowReads()
    answer.resolve(personaRow(h, key, { state: 'pending', launch_started_at: undefined }))
    await work
    expect(h.clock.pendingCount()).toBe(0)
    await h.clock.advance(settleMs)
    expect(calls).toBe(1)
    expect(observations).toBe(0)
    expect(e.keyCalls(key)).toEqual([])
    expect(e.restarts).toEqual([])
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    expect(e.errors).toEqual([])
  })
})


test('startup enrichment retains ownership through the full-row barrier', async () => {
  const h = rig(), key = h.keys[0]!, answer = deferred<GetResult>()
  h.script({ listResult: { spawns: [cannedListRow({ state: 'working' }, personaOf(h, key), h.home, 'light')] } })
  h.stub.client.get = () => answer.promise
  h.latchSet.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
  const work = h.startSweep()
  await h.clock.flush()
  replace(h, key)
  const replacement = h.latch.record(key)
  answer.resolve(personaRow(h, key, { state: 'working' }))
  await work
  expect(h.latch.record(key)).toBe(replacement)
  expect(h.episodeNotices.filter(n => n.text.startsWith(HOLD_RECOVERY_HEAD))).toEqual([])
  expect(h.stub.calls.killCalls).toEqual([])
})

const stoppedCases = (['health', 'reconnect'] as const).flatMap(via => (['error', 'ambiguous', 'working'] as const).map(answer =>
  [`stopped ${via} retry discards its late initial ${answer} answer`, via, answer] as const))
test.each(stoppedCases)('%s', async (_title, via, answer) => {
  const h = rig(1500), key = h.keys[0]!, status = deferred<StatusResult>()
  h.script({ getResult: personaRow(h, key, { state: 'waiting' }) })
  observeRunningAgentRow(key, personaRow(h, key, { state: 'waiting' }))
  let calls = 0
  h.stub.client.status = () => { calls++; return status.promise }
  h.setAction(async k => {
    if (via === 'health') await _buildIsSessionAliveAdapter(() => h.config)(k)
    else await _buildReconnectSessionAdapter(k => personaOf(h, k), () => h.latch.isLatched(k), k => personaOf(h, k), { noNotice: true })(k)
    return { kind: 'again', reason: 'controlled adapter completed' }
  })
  h.controller.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
  await h.clock.advanceTo(h.controller.view(key)!.dueAt!)
  expect(calls).toBe(1)
  h.controller.stop(key, 'test caller stopped')
  if (answer === 'error') status.reject(errConfigMalformed())
  else status.resolve(cannedStatusResult({ state: answer === 'working' ? 'working' : 'pending', launch_started_at: undefined }))
  await h.clock.flush()
  expect(h.clock.pendingCount()).toBe(0)
  await h.controller.whenRunSettled(key)
  expect(h.controller.isArmed(key)).toBe(false)
  expect([...getOutageFlags(key)]).toEqual([])
  expect(h.latch.isLatched(key)).toBe(false)
  expect(h.episodeNotices).toEqual([])
  expect(calls).toBe(1)
  expect(h.stub.calls.killCalls).toEqual([])
  expect(h.stub.calls.sendKeysCalls).toEqual([])
  expect(h.stub.calls.spawnCalls).toEqual([])
})

test.each(['health', 'reconnect'] as const)('full-mode %s retry cannot rearm after its stopped adapter rejects', async via => {
  const h = rig(), key = h.keys[0]!, status = deferred<StatusResult>()
  h.script({ getResult: personaRow(h, key, { state: 'waiting' }) })
  observeRunningAgentRow(key, personaRow(h, key, { state: 'waiting' }))
  let calls = 0
  h.stub.client.status = () => {
    calls++
    if (via === 'reconnect' && calls === 1) return Promise.resolve(cannedStatusResult({ state: 'working' }))
    return status.promise
  }
  h.controller.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
  await h.clock.advanceTo(h.controller.view(key)!.dueAt!)
  expect(calls).toBe(via === 'health' ? 1 : 2)
  h.controller.stop(key, 'test caller stopped')
  status.reject(errConfigMalformed())
  await h.clock.flush()
  await h.controller.whenRunSettled(key)
  expect(h.controller.isArmed(key)).toBe(false)
  expect([...getOutageFlags(key)]).toEqual([])
  expect(h.episodeNotices).toEqual([])
  expect(h.stub.calls.killCalls).toEqual([])
  expect(h.stub.calls.spawnCalls).toEqual([])
  expect(h.stub.calls.sendKeysCalls).toEqual([])
})

test('stopping a retry wakes only its settle wait immediately', async () => {
  const h = rig(1500), key = h.keys[0]!
  h.script({ statusResult: cannedStatusResult({ state: 'pending', launch_started_at: undefined }),
    getResult: personaRow(h, key, { state: 'pending', launch_started_at: undefined }) })
  let otherDone = false
  h.controller.armPendingOnly(key)
  await h.clock.advanceTo(h.controller.view(key)!.dueAt!)
  // The independent read belongs to the same persona, at the retry's instant.
  const unrelated = readPersonaOwnRow(key, site)
  const watched = unrelated.then(result => { otherDone = true; return result })
  await h.clock.flush()
  expect(h.clock.pendingCount()).toBe(2)
  h.controller.stop(key, 'test caller stopped')
  expect(h.clock.pendingCount()).toBe(1)
  await h.clock.flush()
  await h.controller.whenRunSettled(key)
  expect(otherDone).toBe(false)
  await h.clock.advance(1500)
  await watched
  expect(otherDone).toBe(true)
})

test.each((['working', 'ended'] as const).map(state => [`cancelled completed startup ${state} enrichment has no authority after Q's barrier`, state] as const))('%s', async (_title, state) => {
  const h = rig(1500), [p, q] = h.keys as [string, string], barrier = deferred<GetResult>()
  const pRow = personaRow(h, p, { state, cwd: personaOf(h, q).working_directory })
  const qRow = personaRow(h, q, { state: 'pending', launch_started_at: undefined })
  h.retireKey(p)
  const hold = state === 'ended' ? h.beginOldLifeHold({ instanceId: pRow.instance_id, oldKey: p, directory: pRow.cwd, cause: 'start-sweep-listing' }) : undefined
  h.script({ listResult: { spawns: [p, q].map(k => cannedListRow({ state: 'working' }, personaOf(h, k), h.home, 'light')) } })
  const reads: string[] = []
  h.stub.client.get = ({ instance_id }) => { reads.push(instance_id); return instance_id === pRow.instance_id ? Promise.resolve(pRow) : barrier.promise }
  const work = h.startSweep()
  await h.clock.flush()
  expect(reads).toEqual([pRow.instance_id, qRow.instance_id])
  cancelWorkingRowWait(p)
  barrier.resolve(qRow)
  await h.clock.flush()
  await h.clock.advance(1500)
  await work
  expect(h.stub.calls.killCalls).toEqual([])
  expect(h.latch.isLatched(p)).toBe(false)
  expect(h.latch.isLatched(q)).toBe(true)
  expect(h.oldLifeHolds.holdOf(pRow.instance_id)).toEqual(hold)
  expect(h.oldLifeHolds.holdOf(qRow.instance_id)).toBeUndefined()
  expect(h.retiredEntry(p).recorded).toBe(true)
  expect(h.episodeNotices.map(notice => notice.key)).toEqual([q])
})

test('startup rechecks P ownership after awaiting the earlier Q kill', async () => {
  const h = rig(), [p, q] = h.keys as [string, string], kill = deferred<ReturnType<typeof cannedKillResult>>()
  const pRow = personaRow(h, p, { state: 'working', cwd: personaOf(h, q).working_directory })
  const qRow = personaRow(h, q, { state: 'working', cwd: personaOf(h, p).working_directory })
  h.script({ listResult: { spawns: [q, p].map(k => cannedListRow({ state: 'working' }, personaOf(h, k), h.home, 'light')) } })
  h.stub.client.get = async ({ instance_id }) => instance_id === pRow.instance_id ? pRow : qRow
  h.stub.client.kill = params => { h.stub.calls.killCalls.push(params); return kill.promise }
  const work = h.startSweep()
  await h.clock.flush()
  expect(h.stub.calls.killCalls).toEqual([{ instance_id: qRow.instance_id }])
  cancelWorkingRowWait(p)
  kill.resolve(cannedKillResult(true))
  await work
  expect(h.stub.calls.killCalls).toEqual([{ instance_id: qRow.instance_id }])
  expect(h.latch.isLatched(p)).toBe(false)
  expect(h.latch.isLatched(q)).toBe(false)
  expect(h.episodeNotices).toEqual([])
  expect(h.oldLifeHolds.holdOf(pRow.instance_id)).toBeUndefined()
})

test('teardown reclaims unique owner keys and permanently invalidates snapshots across reuse', () => {
  rig()
  const latch = createConflictLatch({ log: () => {} })
  setOwnRowObservationLatch(latch)
  const ownersBefore = ownRowReadOwnerCount()
  for (let i = 0; i < 200; i++) {
    const key = `removed-${i}`, beforeRead = beginOwnRowRead(key), beforeLatch = captureOwnRowObservation(key)
    latch.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
    expect(beforeLatch.ownsCurrent()).toBe(true)
    cancelOwnRowSettles(key)
    latch.forget(key)
    const reusedRead = beginOwnRowRead(key)
    latch.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
    expect(beforeRead.current()).toBe(false)
    expect(beforeLatch.ownsCurrent()).toBe(false)
    expect(reusedRead.current()).toBe(true)
    cancelOwnRowSettles(key)
    latch.forget(key)
    // Repeated teardown without a row/read must create no tombstone either.
    cancelOwnRowSettles(`never-read-${i}`)
    latch.forget(`never-read-${i}`)
  }
  expect(ownRowReadOwnerCount()).toBe(ownersBefore)
  expect(conflictLatchOwnerCount(latch)).toBe(0)
})

describe('automatic observation handoff retains its authorizing lifecycle', () => {
  test.each(['success', 'error'] as const)('accepted reconnect client %s after its persona lifetime ends is discarded', async answer => {
    const h = rig(), [p, q] = h.keys as [string, string]
    const client = deferred<ReturnType<EngineHarness['client']>>()
    let e!: EngineHarness
    e = await makeEngineHarness({ keys: [p, q], clock: h.clock, clientFor: key => key === p ? client.promise : Promise.resolve(e.client(key)) })
    engines.push(e)
    e.p(p).connected = false
    observeRunningAgentRow(p, e.p(p).row)
    e.lifecycle.engineRunning(p, true)
    e.lifecycle.defer(p)
    await h.clock.advance(NOT_NOW_RETRY_MS[0]!)
    const result = e.lifecycle.retryReconnect(p).then(() => 'settled', () => 'rejected')
    await h.clock.flush()
    cancelWorkingRowWait(p)
    if (answer === 'error') client.reject(errConfigMalformed())
    else client.resolve(e.client(p))
    expect(await result).toBe('settled')
    expect(e.calls.filter(call => call.key === p)).toEqual([])
    await e.accept('peer delivery after reconnect cancellation', q)
    e.engine.wake(q)
    await e.until(() => e.queue.openCount(q) === 0)
    expect(e.events.filter(event => event.type === 'item-delivered' && event.key === q)).toHaveLength(1)
    expect(e.errors).toEqual([])
  })

  test.each(['client', 'covered client', 'qualification wait', 'confirmation', 'read error handler', 'upgrade', 'transcript'] as const)(
    'awaited engine %s keeps the retry owner and cancels only its waits', async stage => {
    const h = rig(1500), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    const response = deferred<GetResult>(), client = deferred<ReturnType<EngineHarness['client']>>(), callback = deferred<void>()
    let reached = false, reads = 0, clients = 0
    const pending = (row: GetResult): GetResult => ({ ...row, state: 'pending', launch_started_at: undefined })
    let e!: EngineHarness
    e = await makeEngineHarness({ keys: [p, q], clock: h.clock, ownRowSettle: { clock: h.clock, effectiveWaitMs: () => 1500 },
      clientFor: async key => {
        if (key === p && stage === 'client') { reached = true; return client.promise }
        if (key === p && stage === 'covered client' && ++clients === 2) {
          reached = true
          const value = await client.promise
          return { get: value.get, sendKeys: value.sendKeys }
        }
        const original = e.client(key)
        return { ...original, get: params => {
          if (key !== p) return original.get(params)
          reads++
          if (stage === 'read error handler') return Promise.reject(errConfigMalformed())
          if (stage === 'qualification wait' || stage === 'confirmation') {
            reached = true
            return reads === 1 ? Promise.resolve(pending(e.p(p).row)) : response.promise
          }
          return original.get(params)
        } }
      },
      onRow: applyDeliveryOwnRowRead,
      onReadError: async () => { reached = true; await callback.promise },
      inspectUpgrade: stage === 'upgrade' ? async () => { reached = true; await callback.promise } : undefined,
      refreshTranscript: stage === 'transcript' ? async () => { reached = true; await callback.promise; return true } : undefined,
    })
    engines.push(e)
    if (stage === 'upgrade') e.p(p).row.labels = {}
    if (stage === 'covered client') e.p(p).row.busy_send = 'covered'
    if (stage === 'transcript') e.p(p).row.jsonl_path = ''
    const retained = await e.accept('awaited recovery stage', p)
    // An undecidable same-session send reports its hold before client acquisition.
    // Use a releasable old-session send to exercise this actual awaited boundary.
    const sentSession = stage === 'covered client' ? 'prior-covered-session' : e.p(p).row.session_id!
    await e.queue.append(p, sentRecord(retained.accepted.seq, 1, 'text', { session_id: sentSession, transcript_path: e.p(p).path }))
    // Q is independently qualifying at the same time. Stopping P must leave
    // Q's timer and exact read ownership intact.
    await e.accept('peer qualification', q)
    e.p(q).row = pending(e.p(q).row)
    let peer = Promise.resolve()
    h.setAction(async () => { await e.lifecycle.recoverBeforeReconnect(p); return { kind: 'again' } })
    h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
    await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
    try {
      expect(reached).toBe(true)
      if (stage === 'confirmation') await h.clock.advance(1500)
      peer = e.engine.tick(q)
      await h.clock.flush()
      const timers = h.clock.pendingCount(), events = [...e.events], errors = [...e.errors], beforeReads = reads
      h.controller.stop(p, 'end exact engine caller')
      if (stage === 'qualification wait') expect(h.clock.pendingCount()).toBe(timers - 1)
      response.resolve({ ...e.p(p).row, liveness_note: 'provenance_conflict' })
      client.resolve(e.client(p)); callback.resolve()
      await h.clock.flush()
      await h.controller.whenRunSettled(p)
      expect(reads).toBe(beforeReads)
      expect(e.events.filter(event => event.key === p)).toEqual(events.filter(event => event.key === p))
      expect(e.errors).toEqual(errors)
      expect(h.latch.isLatched(p)).toBe(false)
      const afterStop = h.clock.pendingCount()
      expect(afterStop).toBe(stage === 'qualification wait' ? timers - 1 : timers)
      e.p(q).row = { ...e.p(q).row, state: 'waiting' }
      await h.clock.advance(1500)
      await peer
      await e.until(() => e.queue.openCount(q) === 0)
      expect(e.events.filter(event => event.type === 'item-delivered' && event.key === q)).toHaveLength(1)
    } finally {
      response.resolve(e.p(p).row); client.resolve(e.client(p)); callback.resolve()
      await h.clock.advance(1500); await peer; await h.controller.whenRunSettled(p)
    }
  })

  const engineRaces = [0, 1500].flatMap(settle => (['observer replacement', 'retry stop'] as const).flatMap(how =>
    (['conflict', 'pending', 'error'] as const).map(answer => [settle, how, answer] as const)))
  test.each(engineRaces)('real retained engine recovery: settle %d, %s, late %s', async (settleMs, how, answer) => {
    const h = rig(settleMs), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    const response = deferred<GetResult>(), jobs: Promise<unknown>[] = [], wakes: string[] = []
    const latch = createConflictLatch({ log: line => h.errors.push(line) })
    setConflictLatch(latch)
    const makeRecheck = () => {
      const controller = buildLatchRecheck({ latch, clock: h.clock,
        serialize: (key, operation) => { const job = h.serializer.run(key, operation); jobs.push(job); return job },
        appliedConfig: () => h.config, episodes: h.episodes, log: line => h.errors.push(line), wakeDelivery: key => wakes.push(key) })
      rechecks.push(controller)
    }
    makeRecheck()
    let reads = 0, effects = 0
    let e!: EngineHarness
    e = await makeEngineHarness({ keys: [p, q], clock: h.clock, ownRowSettle: { clock: h.clock, effectiveWaitMs: () => settleMs },
      onRow: (key, row, observation) => { effects++; return applyDeliveryOwnRowRead(key, row, observation) },
      clientFor: async key => {
        const client = e.client(key)
        return { ...client, get: params => withOutageDetection(key, undefined, 'get', async () => {
          if (key === p && ++reads === 1) return response.promise
          return client.get(params)
        }, { client: client as unknown as Client }) }
      } })
    engines.push(e)
    _setDeliveryLifecycle(e.lifecycle)
    const retained = await e.accept('retained before reconnect', p)
    await e.queue.append(p, sentRecord(retained.accepted.seq, 1, 'text', { session_id: e.p(p).row.session_id!, transcript_path: e.p(p).path }))
    h.script({ getFn: params => personaRow(h, params.instance_id === `cscb_${p}` ? p : q, { state: 'working' }),
      statusResult: cannedStatusResult({ state: 'working' }) })
    const run = async () => { await readPersonaOwnRow(p, site); await h.clock.flush() }
    if (how === 'retry stop') {
      const reconnect = _buildReconnectSessionAdapter(key => personaOf(h, key), key => latch.isLatched(key), key => personaOf(h, key), { noNotice: true })
      h.setAction(async () => { await reconnect(p); return { kind: 'again' } })
      h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
      await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
    } else { latch.setLaunchStartNotRecorded(p, latchRowStateRead('pending')); await run() }
    try {
      expect(reads).toBe(1)
      expect(e.engine.running(p)).toBe(true)
      if (how === 'observer replacement') makeRecheck()
      else h.controller.stop(p, 'cancel real awaited engine recovery')
      // These timers were independently accepted before the stale answer.
      await e.accept('peer keeps delivering', q)
      e.engine.wake(q)
      const notices = [...h.episodeNotices], errors = [...h.errors], events = [...e.events], engineErrors = [...e.errors]
      const beforeEffects = effects, timers = h.clock.pendingCount(), records = e.queue.item(p, retained.accepted.seq)!.records.length
      if (answer === 'error') response.reject(errConfigMalformed())
      else response.resolve({ ...e.p(p).row, state: answer === 'pending' ? 'pending' : 'working', launch_started_at: undefined,
        ...(answer === 'conflict' ? { liveness_note: 'provenance_conflict' } : {}) })
      await h.clock.flush()
      const afterAnswer = { effects, timers: h.clock.pendingCount(), reads }
      await h.clock.advance(settleMs)
      await Promise.all(jobs)
      if (how === 'retry stop') await h.controller.whenRunSettled(p)
      expect(afterAnswer).toEqual({ effects: beforeEffects, timers, reads: 1 })
      expect(latch.isLatched(p)).toBe(false)
      expect(h.latchRecheck.isArmed(p)).toBe(false)
      expect(h.episodeNotices).toEqual(notices)
      expect(h.errors).toEqual(errors)
      expect(e.errors).toEqual(engineErrors)
      expect(e.events.filter(event => event.key === p)).toEqual(events.filter(event => event.key === p))
      expect(e.queue.item(p, retained.accepted.seq)!.records).toHaveLength(records)
      expect(wakes).not.toContain(p)
      // Fresh delivery on the same persona owns a new operation after cancellation.
      await e.until(() => e.queue.openCount(q) === 0)
      await e.accept('new independently accepted work', p)
      e.engine.wake(p)
      await e.until(() => e.queue.openCount(p) === 0)
      expect(e.queue.openCount(q)).toBe(0)
      expect(e.events.filter(event => event.type === 'item-delivered' && event.key === q)).toHaveLength(1)
      expect(e.events.filter(event => event.type === 'item-delivered' && event.key === p)).toHaveLength(2)
    } finally { response.resolve(e.p(p).row); await h.clock.flush(); await Promise.all(jobs) }
  })

  test.each(['success', 'error'] as const)('covered resume %s cannot mutate a revoked continuation', async answer => {
    const h = rig(), [p, q] = h.keys as [string, string], resume = deferred<void>()
    const life = createDeliveryLifecycle({ clock: h.clock })
    lifecycles.push(life)
    const continuation = life.beginCoveredReconnect(p, 'covered-session')!
    const run = createCoveredReconnect(), calls: string[] = [], notices: string[] = []
    let current = true, row = personaRow(h, p, { state: 'waiting', busy_send: 'covered', session_id: 'covered-session' })
    const input = { key: p, row, continuation, client: { ...h.stub.client, binaryVersion: COVERED_AD_VERSION }, ready: () => current, current: () => current,
      readRow: async () => row,
      pause: async () => { calls.push('pause'); row = { ...row, state: 'ended' } },
      resume: async () => { calls.push('resume'); await resume.promise; return 'resumed' as const },
      log: (line: string) => h.errors.push(line), notify: (line: string) => notices.push(line) }
    const work = run(input)
    try {
      await h.clock.flush()
      expect(calls).toEqual(['pause', 'resume'])
      expect(continuation.resumeAttempt?.unknown).toBe(true)
      // The same factory completes another persona while P awaits resume.
      let peerRow = personaRow(h, q, { state: 'waiting', busy_send: 'covered', session_id: 'peer-covered-session' })
      expect(await run({ ...input, key: q, row: peerRow, continuation: undefined,
        readRow: async () => peerRow, pause: async () => { peerRow = { ...peerRow, state: 'ended' } }, resume: async () => 'resumed' as const })).toBe('ok')
      current = false
      const before = structuredClone(continuation)
      if (answer === 'success') resume.resolve()
      else resume.reject(errConfigMalformed())
      expect(await work).toBe('deferred')
      expect(continuation).toEqual(before)
      expect(calls).toEqual(['pause', 'resume'])
      expect(h.errors).toEqual([])
      expect(notices).toEqual([])
    } finally { current = false; resume.resolve(); await work.catch(() => {}) }
  })

  const retryBoundaries = [0, 1500].flatMap(settleMs =>
    (['retry status', 'upgrade get', 'shared upgrade', 'reconnect status', 'reconnect recovery', 'prompt pane'] as const).flatMap(stage =>
      (['success', 'error'] as const).map(answer => [`settle ${settleMs}: ${stage} ${answer} after observer replacement`, settleMs, stage, answer] as const)))
  test.each(retryBoundaries)('%s', async (_title, settleMs, stage, answer) => {
    const status = deferred<StatusResult>(), get = deferred<GetResult>(), shared = deferred<boolean>(), recovery = deferred<boolean>()
    const pane = deferred<ReadPaneResult>()
    let p = '', statuses = 0, gets = 0, recoveries = 0
    const h = makeRecoveryHarness({ harnessNow: true, latchRecheck: true,
      restartDeps: { inspectUpgrade: async key => {
        if (key === p && stage === 'shared upgrade') return shared.promise
        return (await inspectPersonaUpgrade(key)) !== 'current'
      } } })
    runs.push(h)
    setOwnRowSettleServices({ clock: h.clock, effectiveWaitMs: () => settleMs })
    const q = h.keys[1]!
    p = h.keys[0]!
    const latch = createConflictLatch({ log: line => h.errors.push(line) })
    setConflictLatch(latch)
    const jobs: Promise<unknown>[] = [], wakes: string[] = []
    const makeRecheck = () => {
      const controller = buildLatchRecheck({ latch, clock: h.clock,
        serialize: (key, operation) => { const job = h.serializer.run(key, operation); jobs.push(job); return job },
        appliedConfig: () => h.config, episodes: h.episodes, log: line => h.errors.push(line), wakeDelivery: key => wakes.push(key) })
      rechecks.push(controller)
    }
    makeRecheck()
    const life = createDeliveryLifecycle({ clock: h.clock, onError: error => h.errors.push(String(error)) })
    lifecycles.push(life)
    _setDeliveryLifecycle(life)
    life.setRecovery(key => {
      if (key === p && ++recoveries === 1 && stage === 'reconnect recovery') return recovery.promise
      return Promise.resolve(true)
    })
    const row = (key: string) => personaRow(h, key, { state: 'working' })
    h.stub.client.get = params => {
      h.stub.calls.getCalls.push(params)
      const key = params.instance_id === `cscb_${p}` ? p : q
      if (key === p && ++gets === 2 && stage === 'upgrade get') return get.promise
      return Promise.resolve(row(key))
    }
    h.stub.client.status = params => {
      h.stub.calls.statusCalls.push(params)
      if (params.instance_id === `cscb_${p}`) {
        statuses++
        if ((stage === 'retry status' && statuses === 1) || (stage === 'reconnect status' && statuses === 2)) return status.promise
      }
      return Promise.resolve(cannedStatusResult({ state: params.instance_id === `cscb_${p}` && stage === 'prompt pane' && statuses === 2 ? 'ask_user' : 'working' }))
    }
    h.stub.client.readPane = params => { h.stub.calls.readPaneCalls.push(params); return pane.promise }
    latch.setLaunchStartNotRecorded(p, latchRowStateRead('pending'))
    try {
      await readPersonaOwnRow(p, site)
      await h.clock.flush()
      expect(h.stub.calls.findMissingCalls).toHaveLength(1)
      expect(isRestartPendingOrActive(p)).toBe(true)
      if (stage === 'retry status') expect(statuses).toBe(1)
      if (stage === 'upgrade get') expect(gets).toBe(2)
      if (stage === 'reconnect status') expect(statuses).toBe(2)
      if (stage === 'reconnect recovery') expect(recoveries).toBe(1)
      if (stage === 'prompt pane') expect(h.stub.calls.readPaneCalls).toHaveLength(1)
      // A peer clears and finishes real restart recovery while P is held.
      latch.setLaunchStartNotRecorded(q, latchRowStateRead('pending'))
      await readPersonaOwnRow(q, site)
      await h.clock.flush()
      await Promise.all(jobs.slice(1))
      expect(wakes).toEqual([q])
      makeRecheck()
      const calls = callsOf(h), notices = [...h.episodeNotices], triggers = [...h.triggers]
      const personaNotices = [...h.notices], retryLines = h.lines.length
      const outages = [...getOutageFlags(p)], lines = h.errors.length, timers = h.clock.pendingCount()
      const late = stage === 'retry status' || stage === 'reconnect status' ? status
        : stage === 'upgrade get' ? get : stage === 'shared upgrade' ? shared : stage === 'prompt pane' ? pane : recovery
      if (answer === 'error') late.reject(errConfigMalformed())
      else {
        status.resolve(cannedStatusResult({ state: 'working' }))
        get.resolve(personaRow(h, p, { state: 'waiting', labels: {} }))
        shared.resolve(false); recovery.resolve(true)
        pane.resolve(cannedReadPaneResult(''))
      }
      await Promise.all(jobs)
      await h.clock.flush()
      expect(callsOf(h)).toEqual(calls)
      expect([...getOutageFlags(p)]).toEqual(outages)
      expect(h.episodeNotices).toEqual(notices)
      expect(h.notices).toEqual(personaNotices)
      expect(h.triggers).toEqual(triggers)
      expect(h.controller.isArmed(p)).toBe(false)
      expect(h.errors.slice(lines)).toEqual([])
      expect(h.lines.slice(retryLines)).toEqual([])
      expect(h.clock.pendingCount()).toBe(timers)
      expect(life.deferred(p)).toBeUndefined()
      expect(life.coveredReconnect(p)).toBeUndefined()
      expect(life.coveredReconnectRun(p)).toBeUndefined()
      expect(wakes).toEqual([q])
      expect(isRestartPendingOrActive(p)).toBe(false)
    } finally {
      status.resolve(cannedStatusResult({ state: 'working' }))
      get.resolve(row(p)); shared.resolve(false); recovery.resolve(true)
      pane.resolve(cannedReadPaneResult(''))
      await Promise.all(jobs)
    }
  })

  test.each(['controller stop', 'shutdown', 'teardown and reuse', 'observer replacement'] as const)('%s before the queued turn cancels recovery and releases its hold', async how => {
    const h = rig(), [p, q] = h.keys as [string, string]
    const latch = createConflictLatch({ log: line => h.errors.push(line) })
    setConflictLatch(latch)
    const gate = deferred<void>(), jobs: Promise<unknown>[] = [], wakes: string[] = []
    const makeRecheck = () => {
      const controller = buildLatchRecheck({ latch, clock: h.clock,
        serialize: (key, operation) => { const job = h.serializer.run(key, operation); jobs.push(job); return job },
        appliedConfig: () => h.config, episodes: h.episodes, log: line => h.errors.push(line), wakeDelivery: key => wakes.push(key) })
      rechecks.push(controller)
      return controller
    }
    const controller = makeRecheck()
    const blocked = h.serializer.run(p, () => gate.promise)
    h.script({ getResult: personaRow(h, p, { state: 'working' }) })
    latch.setLaunchStartNotRecorded(p, latchRowStateRead('pending'))
    try {
      await readPersonaOwnRow(p, site)
      expect(latch.isLatched(p)).toBe(false)
      expect(jobs).toHaveLength(1)
      expect(isRestartPendingOrActive(p)).toBe(true)
      // P's queued turn does not block its peer, including normal recovery.
      h.script({ getResult: personaRow(h, q, { state: 'working' }) })
      latch.setLaunchStartNotRecorded(q, latchRowStateRead('pending'))
      await readPersonaOwnRow(q, site)
      await h.clock.flush()
      await Promise.all(jobs.slice(1))
      expect(latch.isLatched(q)).toBe(false)
      expect(wakes).toEqual([q])
      if (how === 'controller stop') controller.stopAll()
      else if (how === 'shutdown') { h.shutdown(); closeOwnRowReads() }
      else if (how === 'observer replacement') makeRecheck()
      else {
        cancelWorkingRowWait(p)
        h.teardown(p)
        // Install a fresh read token for the recreated key before the old job runs.
        await readPersonaOwnRow(p, site)
      }
      expect(isRestartPendingOrActive(p)).toBe(false)
      const calls = callsOf(h), notices = [...h.episodeNotices], triggers = [...h.triggers]
      const outages = [...getOutageFlags(p)], lines = h.errors.length
      h.script({ findMissingError: errConfigMalformed() })
      gate.resolve()
      await blocked
      await Promise.all(jobs)
      await h.clock.flush()
      expect(callsOf(h)).toEqual(calls)
      expect(h.episodeNotices).toEqual(notices)
      expect(h.triggers).toEqual(triggers)
      expect([...getOutageFlags(p)]).toEqual(outages)
      expect(h.errors.slice(lines)).toEqual([])
      expect(wakes).toEqual([q])
      expect(isRestartPendingOrActive(p)).toBe(false)
    } finally {
      gate.resolve()
      await blocked
      await Promise.all(jobs)
    }
  })

  const boundaries = (['sweep', 'post-sweep get'] as const).flatMap(stage => (['success', 'error'] as const).flatMap(answer =>
    (['controller stop', 'teardown and reuse'] as const).map(how => [`${stage} ${answer} after ${how} has no effects or wake`, stage, answer, how] as const)))
  test.each(boundaries)('%s', async (_title, stage, answer, how) => {
    const h = rig(), p = h.keys[0]!, sweep = deferred<FindMissingResult>(), get = deferred<GetResult>()
    const latch = createConflictLatch({ log: line => h.errors.push(line) })
    setConflictLatch(latch)
    const jobs: Promise<unknown>[] = [], wakes: string[] = []
    const controller = buildLatchRecheck({ latch, clock: h.clock,
      serialize: (key, operation) => { const job = h.serializer.run(key, operation); jobs.push(job); return job },
      appliedConfig: () => h.config, episodes: h.episodes, log: line => h.errors.push(line), wakeDelivery: key => wakes.push(key) })
    rechecks.push(controller)
    let gets = 0
    h.script({ findMissingFn: () => sweep.promise })
    h.stub.client.get = params => {
      h.stub.calls.getCalls.push(params)
      return ++gets === 1 || stage === 'sweep' ? Promise.resolve(personaRow(h, p, { state: 'working' })) : get.promise
    }
    latch.setLaunchStartNotRecorded(p, latchRowStateRead('pending'))
    await readPersonaOwnRow(p, site)
    await h.clock.flush()
    expect(h.stub.calls.findMissingCalls).toHaveLength(1)
    if (stage === 'post-sweep get') {
      sweep.resolve(cannedFindMissing({ unverified: 1, unverified_ids: [`cscb_${p}`] }))
      await h.clock.flush()
      expect(gets).toBe(2)
    }
    if (how === 'controller stop') controller.stopAll()
    else { cancelWorkingRowWait(p); h.teardown(p); beginOwnRowRead(p) }
    const calls = callsOf(h), notices = [...h.episodeNotices], triggers = [...h.triggers], outages = [...getOutageFlags(p)]
    if (stage === 'sweep') {
      if (answer === 'success') sweep.resolve(cannedFindMissing({ unverified: 1, unverified_ids: [`cscb_${p}`] }))
      else sweep.reject(errConfigMalformed())
    } else {
      if (answer === 'success') get.resolve(personaRow(h, p, { state: 'working' }))
      else get.reject(errConfigMalformed())
    }
    try {
      await Promise.all(jobs)
      await h.clock.flush()
      expect(callsOf(h)).toEqual(calls)
      expect(h.episodeNotices).toEqual(notices)
      expect(h.triggers).toEqual(triggers)
      expect([...getOutageFlags(p)]).toEqual(outages)
      expect(wakes).toEqual([])
      expect(isRestartPendingOrActive(p)).toBe(false)
    } finally {
      sweep.resolve(cannedFindMissing())
      get.resolve(personaRow(h, p, { state: 'working' }))
      await Promise.all(jobs)
    }
  })
})

test.each(['removed persona', 'stray instance'] as const)('completed old-life waits reclaim ownership for each unique %s', async form => {
  const h = rig(), p = h.keys[0]!
  const latch = createConflictLatch({ log: line => h.errors.push(line) })
  setConflictLatch(latch)
  // Allocate the current persona's ordinary ownership before measuring.
  h.script({ getResult: personaRow(h, p, { state: 'working' }) })
  await readPersonaOwnRow(p, site)
  const owners = ownRowReadOwnerCount(), latchOwners = conflictLatchOwnerCount(latch)
  for (let i = 0; i < 40; i++) {
    const oldKey = `removed-old-${i}`, instanceId = form === 'removed persona' ? `cscb_${oldKey}` : `stray-${i}`
    h.beginOldLifeHold({ instanceId, oldKey: form === 'removed persona' ? oldKey : instanceId,
      directory: personaOf(h, p).working_directory, cause: OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1 })
    h.script({ killError: errTmuxUnresponsive('kill'), statusResult: cannedStatusResult({ state: 'ended' }) })
    await h.runOldLifeWait(instanceId)
    expect(h.stub.calls.statusCalls.filter(call => call.instance_id === instanceId)).toHaveLength(1)
    expect(h.oldLifeHolds.holdOf(instanceId)).toBeUndefined()
    expect(h.oldLifeWaitRunning(instanceId)).toBe(false)
    expect(ownRowReadOwnerCount()).toBe(owners)
    expect(conflictLatchOwnerCount(latch)).toBe(latchOwners)
  }
})

describe('independent owners do not inherit a stopped retry (addendum 5)', () => {
  test('an accepted old-life hold-end event retries its waiting persona outside the stopped origin', async () => {
    const h = rig(), p = h.keys[0]!
    preserveTimerContext(h)
    const hold = h.beginOldLifeHold({ instanceId: 'removed-old', oldKey: 'removed-old', directory: personaOf(h, p).working_directory,
      cause: OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1 })
    const readings: string[] = []
    const observer = createOldLifeHoldEndRetry({ isApplied: key => key === p,
      runNow: key => h.controller.runNow(key, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG }, 'accepted hold end') })
    let runs = 0
    h.script({ statusResult: cannedStatusResult({ state: 'working' }) })
    h.setAction(async () => {
      if (++runs === 1) {
        h.controller.stop(p, 'origin stopped as hold ended')
        observer({ ...hold, waiting: [p] }, OLD_LIFE_HOLD_END_READ_ENDED)
      } else readings.push((await _buildIsSessionAliveAdapter(() => h.config)(p)).kind)
      return { kind: 'stop', reason: 'hold end handled' }
    })
    h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
    await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
    await h.clock.flush()
    await h.controller.whenRunSettled(p)
    expect(readings).toEqual(['live'])
    expect(h.stub.calls.statusCalls).toHaveLength(1)
    expect(runs).toBe(2)
  })

  test.each([0, 1500])('settle %d: resume own-id refusal arms a re-check that reads again and clears after removal', async settleMs => {
    const h = rig(settleMs), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    h.script({ spawnError: errInstanceIdCollision(), getResult: personaRow(h, p, { state: 'ended', session_id: 'prior-session' }),
      resumeError: errTmuxSessionConflict('resume', 'own-id') })
    await runOrigin(h, async () => { await h.launch(p) })
    expect(h.stub.calls.resumeCalls).toHaveLength(1)
    expect(h.latch.record(p)?.latchCase).toBe(LATCH_CASE_OWN_ID)
    expect(h.latchRecheck.isArmed(p)).toBe(true)
    // First round keeps the hold, but must make its own step-1 AD read.
    h.script({ statusFn: () => errTmuxUnresponsive('status') })
    const before = h.stub.calls.statusCalls.length
    await h.advanceToRecheck()
    expect(h.stub.calls.statusCalls).toHaveLength(before + 1)
    expect(h.latch.isLatched(p)).toBe(true)
    h.script({ statusFn: () => cannedStatusResult({ state: 'working' }) })
    expect((await _buildIsSessionAliveAdapter(() => h.config)(q)).kind).toBe('live')
    // Removal makes the next step-1 read absent; the after-clear retry reads live.
    let reads = 0
    h.script({ statusFn: () => ++reads === 1 ? errSpawnNotFound() : cannedStatusResult({ state: 'working' }) })
    h.setConnected(p, true)
    await h.advanceToRecheck()
    expect(reads).toBe(2)
    expect(h.latch.isLatched(p)).toBe(false)
    expect(h.latchRecheck.isArmed(p)).toBe(false)
    expect(h.episodeNotices.filter(n => n.text.startsWith(CONFLICT_RECOVERY_HEAD))).toHaveLength(1)
    expect(h.stub.calls.resumeCalls).toHaveLength(1)
    expect(h.stub.calls.killCalls).toEqual([])
  })

  test('accepted restart timer reads after its originating retry stops', async () => {
    const h = makeRecoveryHarness({ harnessNow: true, sessionRestartDelay: 1 })
    runs.push(h); preserveTimerContext(h); _setRestartTimerClock(h.clock)
    const p = h.keys[0]!
    h.script({ statusResult: cannedStatusResult({ state: 'working' }) })
    h.setConnected(p, true)
    await runOrigin(h, () => scheduleRestart(p, personaOf(h, p).working_directory))
    expect(isRestartPendingOrActive(p)).toBe(true)
    await h.clock.advance(1000)
    await h.settle()
    expect(h.stub.calls.statusCalls).toHaveLength(1)
    expect(isRestartPendingOrActive(p)).toBe(false)
    expect(h.stub.calls.spawnCalls).toEqual([])
  })

  test('stopped retry cannot create a late restart timer', async () => {
    const h = makeRecoveryHarness({ harnessNow: true, sessionRestartDelay: 1 })
    runs.push(h); preserveTimerContext(h); _setRestartTimerClock(h.clock)
    const p = h.keys[0]!, gate = deferred<void>()
    h.setAction(async () => { await gate.promise; scheduleRestart(p, personaOf(h, p).working_directory); return { kind: 'again' } })
    h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
    await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
    h.controller.stop(p, 'explicit stop before timer transfer')
    gate.resolve()
    await h.controller.whenRunSettled(p)
    expect(isRestartPendingOrActive(p)).toBe(false)
    expect(h.clock.pendingCount()).toBe(0)
  })

  test('a pending-only watch accepted by a peer owns its later stop handoff', async () => {
    const h = rig(), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    const readings: string[] = []
    h.script({ statusResult: cannedStatusResult({ state: 'working' }) })
    h.setAction(async key => {
      if (key === p) { h.controller.armPendingOnly(q); return { kind: 'stop', reason: 'watch transferred' } }
      return { kind: 'stop', reason: 'watch reported in', handOff: async () => {
        readings.push((await _buildIsSessionAliveAdapter(() => h.config)(p)).kind)
      } }
    })
    h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
    await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
    await h.controller.whenRunSettled(p)
    await h.clock.advanceTo(h.controller.view(q)!.dueAt!)
    await h.controller.whenRunSettled(q)
    expect(readings).toEqual(['live'])
    expect(h.stub.calls.statusCalls).toEqual([{ instance_id: `cscb_${p}` }])
  })

  test('an old-life registry completion retains authority to rearm its waiting persona', async () => {
    const h = rig(), p = h.keys[0]!, read = deferred<Awaited<ReturnType<typeof h.sequenceDeps.readRow>>>()
    preserveTimerContext(h)
    const registry = createLiveRowSequenceRegistry({ deps: { ...h.sequenceDeps, readRow: () => read.promise },
      runAttempt: runDetachedRecoveryAttempt, runOutsideAttempt: runOutsideAttempts })
    let currentAtEnd: boolean | undefined
    try {
      await runOrigin(h, () => {
        registry.start({ ...h.sequenceRequest(p, { lastReadState: 'working' }), entryStep: LIVE_ROW_SEQUENCE_ENTRY_GET, launches: false }, {
          onSettled: () => { currentAtEnd = ownRowRetryReadGoes(p); h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG }) },
        })
      })
      read.resolve({ kind: LIVE_ROW_READ_REFUSED, error: errConfigMalformed() })
      await registry._whenSettled(p)
      await h.clock.flush()
      expect(currentAtEnd).toBe(true)
      expect(h.controller.isArmed(p)).toBe(true)
    } finally { read.resolve({ kind: LIVE_ROW_READ_REFUSED, error: errConfigMalformed() }); await registry.close() }
  })

  test('an episode alert check belongs to its episode after the originating retry stops', async () => {
    const h = rig(), p = h.keys[0]!
    preserveTimerContext(h)
    const scopes: boolean[] = [], posts: string[] = []
    const episodes = createPersonaEpisodes({ clock: h.clock, log: line => h.lines.push(line),
      sink: (key, text) => { posts.push(text); scopes.push(ownRowRetryReadGoes(key)) } })
    const condition = createTmuxUnresponsiveCondition({ episodes, log: line => h.lines.push(line), alertThresholdMs: () => 10 })
    try {
      await runOrigin(h, () => { condition.start(p, 'send-keys', errTmuxUnresponsive('send-keys')) })
      await h.clock.advance(11)
      expect(posts).toHaveLength(1)
      expect(scopes).toEqual([true])
    } finally { episodes.close() }
  })

  test('a delivery wake owns its timer after the retry that woke the queue stops', async () => {
    const h = rig(), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    const scopes: boolean[] = []
    let e!: EngineHarness
    e = await makeEngineHarness({ keys: [p, q], clock: h.clock, clientFor: async key => {
      if (key === p) scopes.push(ownRowRetryReadGoes(key))
      const client = e.client(key)
      return { ...client, get: params => withOutageDetection(key, undefined, 'get', c => c.get(params), { client: client as unknown as Client }) }
    } })
    engines.push(e)
    await e.accept('peer progresses', q); await e.tick(q)
    expect(e.textCalls(q)).toHaveLength(1)
    await e.accept('independently woken delivery', p)
    await runOrigin(h, () => { e.engine.wake(p) })
    await h.clock.advance(1)
    expect(scopes.length).toBeGreaterThan(0)
    expect(scopes).toEqual(scopes.map(() => true))
    await e.tick(p)
    expect(e.textCalls(p)).toHaveLength(1)
    expect(e.errors).toEqual([])
  })

  test('a config-directory hold accepted during a retry can later launch through its own controller', async () => {
    const h = rig(), p = h.keys[0]!
    preserveTimerContext(h)
    const connections = makeConnectionHarness([{ key: p, name: personaOf(h, p).name, agent_delivery: 'typed' }], join(h.home, 'connection-fixture'), { files: true })
    const persona = { ...requireClaudePersona(connections.personas[0]!), claude_config_dir: join(h.home, 'not-created-config-dir') }
    symlinkSync(join(h.home, 'missing-config-target'), persona.claude_config_dir)
    const failure = checkLaunchConfigDir(persona)
    if (failure.ok) throw new Error('fixture config directory unexpectedly exists')
    let broken = false
    const launches: string[] = [], launchReadings: string[] = []
    const controller = createPersonaBringUpController({ clock: h.clock, connections: connections.manager,
      isShuttingDown: () => false, dryRun: false, appliedPersonas: () => [persona],
      log: line => h.lines.push(line), serialize: h.serializer.run,
      checkConfigDir: () => broken ? failure : { ok: true, realPath: persona.claude_config_dir },
      launch: async value => { launches.push(value.key); launchReadings.push((await _buildIsSessionAliveAdapter(() => h.config)(value.key)).kind); return { key: value.key, action: 'no-op' } },
    })
    connections.onStatus = (key, status) => controller.onConnectionStatus(key, status)
    h.script({ statusResult: cannedStatusResult({ state: 'working' }) })
    try {
      await controller.bringUp(persona, [persona])
      broken = true
      await runOrigin(h, () => { expect(controller.holdForConfigDir(persona, failure)).toBe(true) })
      broken = false
      await h.clock.advance(5000)
      await h.serializer.run(p, () => {})
      expect(launches).toEqual([p])
      expect(launchReadings).toEqual(['live'])
      expect(h.stub.calls.statusCalls).toHaveLength(1)
      assertNoLeak(connections.lines)
    } finally { controller.cancelAll(); await connections.manager.stopAll() }
  })

  test('a reply-reminder poll accepted during retry recovery reads in its own lifetime', async () => {
    const h = rig(), p = h.keys[0]!
    preserveTimerContext(h)
    const e = await makeEngineHarness({ keys: [p], clock: h.clock })
    engines.push(e)
    // The harness exposes the engine's queue view over the full real queue.
    const queue = e.queue as ReplyReminderQueue
    const accepted = await queue.accept(p, slackInput())
    if (accepted.status !== 'accepted') throw new Error('fixture Slack input not accepted')
    const seq = accepted.seq
    await e.queue.append(p, fixedRecord(seq, ['delivered message']))
    await e.queue.append(p, sentRecord(seq))
    await e.queue.append(p, deliveredRecord(seq))
    expect(queue.replyReminderItems(p)).toHaveLength(1)
    h.script({ getResult: personaRow(h, p, { state: 'working' }) })
    let read = false
    const errors: unknown[] = []
    const reminders = createReplyReminders({ queue, clock: h.clock, ready: () => true, enabled: () => true,
      getRow: async key => { read = true; const result = await readPersonaOwnRow(key, { site: 'independent reminder', what: 'get' }); return result.kind === 'row' ? result.row : undefined },
      prepare: async () => {}, onError: (_key, error) => errors.push(error),
    })
    try {
      await runOrigin(h, () => reminders.wake(p))
      await h.clock.advance(1)
      expect(read).toBe(true)
      expect(h.stub.calls.getCalls).toHaveLength(1)
      expect(errors).toEqual([])
    } finally { await reminders.stop() }
  })
})

describe('AD raw-change evidence extends qualification', () => {
  test('successive raw changes defer judgement until the last fresh row reports in', async () => {
    const h = rig(1500), p = h.keys[0]!
    await h.clock.advanceTo(100_000)
    const calls: number[] = []
    const initial = personaRow(h, p, { state: 'pending', launch_started_at: undefined })
    const final = personaRow(h, p, { state: 'working' })
    h.script({ getFn: () => {
      calls.push(h.clock.now())
      if (calls.length === 1) return initial
      if (calls.length < 4) return { ...initial, state_changed_at: new Date(h.clock.now() - 500).toISOString() }
      return final
    } })
    const work = readPersonaOwnRow(p, site)
    await h.clock.flush()
    await h.clock.advance(1500)
    const atFirstConfirmation = { held: h.latch.isLatched(p), timers: h.clock.pendingCount() }
    await h.clock.advance(2000)
    const result = await work
    expect(atFirstConfirmation).toEqual({ held: false, timers: 1 })
    expect(calls).toEqual([100_000, 101_500, 102_500, 103_500])
    expect(result).toMatchObject({ kind: 'row', row: { state: 'working' }, latched: false })
    expect(h.latch.isLatched(p)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    expect(h.errors.filter(line => line.includes('own-row-settle:'))).toHaveLength(2)
  })

  test('read invocation time recognizes settling even if its response arrives after X + T', async () => {
    const h = rig(1500), p = h.keys[0]!, response = deferred<GetResult>(), calls: number[] = []
    await h.clock.advanceTo(100_000)
    const pending = personaRow(h, p, { state: 'pending', launch_started_at: undefined })
    const work = qualifyOwnRowRead(pending, () => {
      calls.push(h.clock.now())
      return calls.length === 1 ? response.promise : Promise.resolve(personaRow(h, p, { state: 'working' }))
    }, { owner: p, goes: () => true })
    await h.clock.advance(3500)
    response.resolve({ ...pending, state_changed_at: new Date(101_000).toISOString() })
    await h.clock.flush()
    expect((await work).state).toBe('working')
    expect(calls).toEqual([101_500, 103_500])
    expect(h.clock.pendingCount()).toBe(0)
    expect(h.errors.filter(line => line.includes('own-row-settle:'))).toHaveLength(1)
  })

  test('continuous recent changes stop extending once the documented maximum has elapsed', async () => {
    const h = rig(1500), p = h.keys[0]!, calls: number[] = []
    await h.clock.advanceTo(100_000)
    const pending = personaRow(h, p, { state: 'pending', launch_started_at: undefined })
    const work = qualifyOwnRowRead(pending, async () => {
      calls.push(h.clock.now())
      return { ...pending, state_changed_at: new Date(h.clock.now() - 1).toISOString() }
    }, { owner: p, goes: () => true })
    await h.clock.advance(AD_STATE_SETTLE_MAX_MS + 1500)
    expect((await work).state).toBe('pending')
    expect(calls.length).toBeGreaterThan(2)
    expect(calls.at(-1)! - 100_000).toBeGreaterThan(AD_STATE_SETTLE_MAX_MS)
    expect(calls.at(-2)! - 100_000).toBeLessThanOrEqual(AD_STATE_SETTLE_MAX_MS)
    expect(h.clock.pendingCount()).toBe(0)
  })

  test.each(['extension wait', 'extension read'] as const)('cancellation during the %s releases the qualifier without later reads', async stage => {
    const h = rig(1500), p = h.keys[0]!, response = deferred<GetResult>()
    await h.clock.advanceTo(100_000)
    const pending = personaRow(h, p, { state: 'pending', launch_started_at: undefined })
    let reads = 0
    const work = qualifyOwnRowRead(pending, async () => {
      reads++
      return reads === 1 ? { ...pending, state_changed_at: new Date(101_000).toISOString() } : response.promise
    }, { owner: p, goes: () => true })
    const settled = work.then(value => value, error => error)
    await h.clock.advance(stage === 'extension wait' ? 1500 : 2500)
    const before = reads
    cancelWorkingRowWait(p)
    response.resolve(personaRow(h, p, { state: 'working' }))
    expect(await settled).toBeInstanceOf(OwnRowSettleCancelled)
    expect(before).toBe(stage === 'extension wait' ? 1 : 2)
    expect(reads).toBe(before)
    expect(h.clock.pendingCount()).toBe(0)
  })
})


describe('round 7: busy cancelled delivery retains independent wakes', () => {
  const cases = [0, 1500].flatMap(settle => (['wake', 'lifecycle deferral'] as const).flatMap(via =>
    (via === 'wake' ? ['typed', 'covered working'] as const : ['typed'] as const).flatMap(transport =>
    (['live', 'forget', 'shutdown', 'persona cancelled', 'no wake'] as const).map(end => [settle, via, transport, end] as const))))
  test.each(cases)('settle %d, %s, %s, %s: autonomous progress and cancellation', async (settle, via, transport, end) => {
    const h = rig(settle), [p, q] = h.keys as [string, string], response = deferred<GetResult>()
    preserveTimerContext(h)
    let reads = 0, effects = 0
    const coveredInputs: string[] = []
    let e!: EngineHarness
    e = await makeEngineHarness({ keys: [p, q], clock: h.clock,
      onRow: () => { effects++; return false },
      clientFor: async key => {
        const client = e.client(key)
        return { ...client, get: params => key === p && ++reads === 1 ? response.promise : client.get(params),
          getDelivery: async () => cannedDeliveryLookup(cannedBusyResult({ class: 'delivered_confirmed', final: true })),
          sendKeys: async params => {
            if (key !== p || transport === 'typed') return client.sendKeys(params)
            coveredInputs.push(params.text!)
            return cannedBusyResult({ class: 'delivered_confirmed', final: true })
          } }
      } })
    engines.push(e)
    if (transport === 'covered working') e.p(p).row = { ...e.p(p).row, busy_send: 'covered', state: 'working' }
    const retained = await e.accept('kept before cancelled tick', p)
    await e.queue.append(p, transport === 'typed'
      ? sentRecord(retained.accepted.seq, 1, 'text', { session_id: e.p(p).row.session_id!, transcript_path: e.p(p).path })
      : { v: 1, kind: 'submitted', seq: retained.accepted.seq, part: 1, attempt: 1, at: h.clock.now(),
        caller_uuid: 'caller-before-stop', delivery_request_id: 'held-before-stop', instance_id: e.p(p).row.instance_id, session_id: e.p(p).row.session_id! })
    h.setAction(async () => {
      if (transport === 'covered working') await e.engine.tick(p)
      else await e.lifecycle.recoverBeforeReconnect(p)
      if (end === 'no wake') e.engine.wake(p) // late cancelled caller cannot create work
      return { kind: 'again' }
    })
    h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
    await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
    let ending = Promise.resolve()
    try {
      expect(reads).toBe(1)
      h.controller.stop(p, 'revoke initial busy tick')
      await e.accept('peer autonomous work', q); e.engine.wake(q)
      await e.accept('new work while old get is held', p)
      if (end !== 'no wake') {
        if (via === 'wake') e.engine.wake(p)
        else {
          expect(await e.lifecycle.recoverBeforeReconnect(p)).toBe(false)
          e.lifecycle.defer(p)
          expect(e.lifecycle.reconnectInput(p)).toBeUndefined()
          expect(e.engine.running(p)).toBe(true)
        }
      }
      if (end === 'forget') ending = e.engine.forget(p)
      if (end === 'shutdown') ending = e.engine.stop()
      if (end === 'persona cancelled') cancelWorkingRowWait(p)
      const beforeEffects = effects
      response.resolve({ ...e.p(p).row, liveness_note: 'provenance_conflict' })
      await h.clock.flush(); await h.controller.whenRunSettled(p); await ending
      // The independent wake never grants authority over the old response.
      expect(effects).toBe(beforeEffects)
      expect(reads).toBe(1)
      // Only clock timers drive the new operation. No until()/advance() helper
      // that manually ticks engines, and no second wake after the old get.
      await h.clock.advance(transport === 'typed' ? 120000 : 10000)
      if (transport === 'covered working') {
        expect(e.p(p).row.state).toBe('working')
        expect(coveredInputs).toEqual(end === 'live' ? ['new work while old get is held'] : [])
      }
      expect(e.queue.openCount(p)).toBe(end === 'live' ? 0 : 2)
      expect(e.events.filter(event => event.type === 'item-delivered' && event.key === p)).toHaveLength(end === 'live' ? 2 : 0)
      expect(e.queue.openCount(q)).toBe(end === 'shutdown' ? 1 : 0)
      expect(e.errors).toEqual([])
      if (end !== 'live') expect(reads).toBe(1)
    } finally { response.resolve(e.p(p).row); await h.clock.flush(); await h.controller.whenRunSettled(p); await ending }
  })
})

describe('round 7: serialized inner delivery writes retain authority', () => {
  test.each(['uncertainty', 'compaction'] as const)('%s queued behind a held writer is cancelled before its writer turn', async operation => {
    const h = rig(), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    const hold = holdFirstSync(path => path.endsWith(`/${p}.jsonl`), { armed: false })
    const queueEvents: { type: string }[] = []
    const disk = await makeInputHoldFixture(h.home, h.clock.now)
    disk.store.load(p); disk.store.load(q)
    const e = await makeEngineHarness({ keys: [p, q], clock: h.clock, queueFs: hold.io.fs,
      queueOnEvent: event => queueEvents.push(event), inputHolds: disk.store })
    engines.push(e)
    for (const key of [p, q]) {
      e.p(key).row.started_at = new Date(0).toISOString()
      e.p(key).row.launch_started_at = new Date(0).toISOString()
    }
    const item = await e.accept('held writer regression', p), seq = item.accepted.seq
    let earlier = Promise.resolve(), enqueued = false
    const append = e.queue.append
    e.queue.append = (key, record, current) => {
      if (record.kind === 'submission-blocked') enqueued = true
      return append(key, record, current)
    }
    if (operation === 'uncertainty') e.p(p).keyHook = params => {
      if (!params.no_enter) return undefined
      hold.state.armed = true
      earlier = e.queue.append(p, { v: 1, kind: 'noticed', seq, at: h.clock.now() })
      return errSubmissionUnconfirmed({})
    }
    else {
      await e.queue.append(p, deliveredRecord(seq))
      hold.state.armed = true
      earlier = e.queue.append(p, { v: 1, kind: 'noticed', seq, at: h.clock.now() })
      await h.clock.flush()
      const writable = e.queue.isWritable
      e.queue.isWritable = key => key === p ? false : writable!(key)
      const compact = e.queue.compact
      e.queue.compact = (key, current) => { enqueued = true; return compact(key, current) }
    }
    h.setAction(async () => {
      if (operation === 'uncertainty') await e.engine.tick(p)
      else await e.lifecycle.recoverBeforeReconnect(p)
      return { kind: 'again' }
    })
    h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
    await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
    try {
      expect(e.errors).toEqual([])
      expect(enqueued).toBe(true); expect(hold.io.held()).toBe(1)
      if (operation === 'uncertainty') {
        expect(disk.fresh().load(p).kind).toBe('record')
        expect(disk.writes.length).toBeGreaterThan(0)
      }
      h.controller.stop(p, 'cancel queued writer operation')
      const bytes = readFileSync(join(e.root, 'queue', `${p}.jsonl`)), events = [...e.events], errors = [...e.errors], beforeQueueEvents = [...queueEvents]
      hold.gate.release(); await earlier; await h.clock.flush(); await h.controller.whenRunSettled(p)
      expect(readFileSync(join(e.root, 'queue', `${p}.jsonl`))).toEqual(bytes)
      expect(e.events).toEqual(events); expect(e.errors).toEqual(errors)
      expect(queueEvents).toEqual(beforeQueueEvents)
      expect(hold.io.steps.filter(step => step.op === 'rename')).toEqual([])
      expect(e.queue.item(p, seq)!.records.some(record => record.kind === 'submission-blocked')).toBe(false)
      await e.accept('peer writer remains available', q); e.engine.wake(q)
      await h.clock.advance(10000)
      expect(e.queue.openCount(q)).toBe(0)
    } finally { hold.gate.release(); await earlier; await h.clock.flush(); await h.controller.whenRunSettled(p) }
  })
})

describe('round 8: reconnect repair belongs to the engine key lifetime', () => {
  const cases = [false, true].flatMap(existing => (['success', 'failure'] as const).flatMap(outcome =>
    (['live', 'forget', 'forget then reuse'] as const).map(end => [existing, outcome, end] as const)))
  const scenarios = [...cases, [false, 'success', 'reload stop-delivery'], [false, 'failure', 'reload stop-delivery']] as const
  test.each(scenarios.map(([existing, outcome, end]) => [`state ${existing ? 'present' : 'absent'}, repair ${outcome}, ${end}`, existing, outcome, end] as const))(
    '%s', async (_title, existing, outcome, end) => {
      // The real reload controller can stop delivery in step 1, before any
      // persona teardown. Hold step 2 so that later cancellation cannot help.
      const reload = end === 'reload stop-delivery' ? makeReloadHarness() : undefined
      const teardown = deferred<void>(), teardownEntered = deferred<void>()
      let e!: EngineHarness, stopping: Promise<void> | undefined, applying: Promise<void> | undefined
      const reloadPersonas = reload ? [reload.persona('alpha'), reload.persona('bravo')] : []
      let stoppedKey: string | undefined
      if (reload) {
        reload.writeConfig({ personas: reloadPersonas })
        for (const persona of reloadPersonas) reload.writeCredentials(persona)
      }
      const run = await reload?.startDetecting({
        stopDelivery: key => {
          stoppedKey = key
          stopping = e.engine.forget(key)
          e.lifecycle.forget(key)
          return stopping
        },
        applySteps: { teardowns: async () => { teardownEntered.resolve(); await teardown.promise } },
      })
      const h = rig(), [p, q] = (reload ? reloadPersonas.map(persona => reload.key(persona.name)) : h.keys) as [string, string]
      let failRepair = outcome === 'failure'
      const io = durableIo({ before: step => {
        if (failRepair && step.op === 'rename') throw new Error('repair rename refused')
      } })
      const hold = holdFirstSync(path => path.endsWith(`/${p}.jsonl`), { armed: false, base: io.fs })
      const queueEvents: { type: string }[] = [], running: [string, boolean][] = []
      e = await makeEngineHarness({ keys: [p, q], clock: h.clock, queueFs: hold.io.fs, queueOnEvent: event => queueEvents.push(event) })
      engines.push(e)
      const engineRunning = e.lifecycle.engineRunning
      e.lifecycle.engineRunning = (key, value) => { running.push([key, value]); engineRunning(key, value) }
      const item = await e.accept('retained sent input', p), seq = item.accepted.seq
      await e.queue.append(p, sentRecord(seq))
      hold.state.armed = true
      const earlier = e.queue.append(p, { v: 1, kind: 'noticed', seq, at: h.clock.now() })
      await h.clock.flush()
      let needsRepair = true, captured: (() => boolean) | undefined
      const writable = e.queue.isWritable!, compact = e.queue.compact
      e.queue.isWritable = key => key === p && needsRepair ? false : writable(key)
      e.queue.compact = async (key, current) => {
        captured = current
        await compact(key, current)
        if (key === p && current?.()) needsRepair = false
      }
      if (existing) e.engine.wake(p)
      // Keep the retry and persona current throughout forget and writer release.
      // It finishes only after the recovery result is observed below.
      let result: boolean | undefined
      h.setAction(async () => { result = await e.lifecycle.recoverBeforeReconnect(p); return { kind: 'again' } })
      h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
      await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
      try {
        expect(captured).toBeDefined(); expect(captured!()).toBe(true)
        expect(hold.io.held()).toBe(1)
        expect(e.engine.running(p)).toBe(existing)
        const personaLife = beginOwnRowRead(p)
        if (reload && run) {
          const confirmation = await confirmReload(reload, run, { personas: [reloadPersonas[1]!] })
          applying = confirmation.applying
          await teardownEntered.promise
          expect(stoppedKey).toBe(p)
          await stopping
        } else if (end !== 'live') await e.engine.forget(p)
        if (end === 'forget then reuse') e.engine.wake(p)
        expect(personaLife.current()).toBe(true)
        expect(h.controller.view(p)?.phase).toBe('running')
        const recoveryCurrent = captured!
        const before = { bytes: readFileSync(join(e.root, 'queue', `${p}.jsonl`)), engine: e.engine.running(p) }
        // Peer work progresses while the same-key serialized writer is held.
        await e.accept('peer progresses beside held repair', q); e.engine.wake(q)
        await h.clock.advance(10000)
        expect(e.queue.openCount(q)).toBe(0)
        const peerSettled = { running: [...running], timers: h.clock.pending(), calls: [...e.calls], events: [...e.events], queueEvents: [...queueEvents] }
        hold.gate.release(); await earlier; await h.clock.flush(); await h.controller.whenRunSettled(p)
        if (end === 'live') {
          expect(captured!()).toBe(true)
          expect(io.steps.filter(step => step.op === 'rename')).toHaveLength(1)
          expect(queueEvents.filter(event => event.type === 'compaction-failed')).toHaveLength(outcome === 'failure' ? 1 : 0)
          if (outcome === 'success') expect(running).toContainEqual([p, true])
        } else {
          expect(queueEvents.filter(event => event.type === 'compaction-failed')).toEqual([])
          expect(io.steps.filter(step => step.op === 'rename')).toEqual([])
          expect(result).toBe(false)
          expect(captured!()).toBe(false)
          expect(readFileSync(join(e.root, 'queue', `${p}.jsonl`))).toEqual(before.bytes)
          expect(queueEvents).toEqual(peerSettled.queueEvents)
          expect(e.events).toEqual(peerSettled.events); expect(e.calls).toEqual(peerSettled.calls)
          expect(running).toEqual(peerSettled.running)
          expect(e.engine.running(p)).toBe(before.engine)
          // Only the still-current retry may add its next timer.
          expect(h.clock.pending().filter(timer => !h.controller.view(p)?.dueAt || timer.dueAt !== h.controller.view(p)?.dueAt)).toEqual(peerSettled.timers)
        }
        expect(personaLife.current()).toBe(true)
        failRepair = false
        if (end !== 'live') {
          // A fresh recovery repairs and drains the same key with the persona
          // and the originating retry untouched. Old authority stays revoked.
          await e.lifecycle.recoverBeforeReconnect(p)
          expect(captured!()).toBe(true)
          expect(recoveryCurrent()).toBe(false)
          await e.accept('fresh same-key work', p); e.engine.wake(p)
          await h.clock.advance(120000)
          expect(e.queue.openCount(p)).toBe(0)
        }
        expect(e.errors).toEqual([])
        if (run) { expect(run.slackPosts()).toEqual([]); assertNoLeak(run.captured()) }
      } finally {
        hold.gate.release(); await earlier; await h.clock.flush(); await h.controller.whenRunSettled(p)
        teardown.resolve(); await applying
        if (reload) await reload.cleanup()
      }
    })
})

describe('round 7: real transcript sweep cancellation', () => {
  const cases = (['success', 'error'] as const).flatMap(answer => (['persona', 'shutdown', 'engine forget', 'engine stop'] as const).map(end => [answer, end] as const))
  test.each(cases)('%s after %s has no inner effects', async (answer, end) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ harnessNow: true, deliveryScope: scope })
    runs.push(h)
    const [p, q] = h.keys as [string, string], response = deferred<FindMissingResult>()
    preserveTimerContext(h)
    let sweeps = 0
    const e = await makeEngineHarness({ keys: [p, q], clock: h.clock,
      refreshTranscript: (key, client, beforeCall, current) => scope.run(key, client as Client, beforeCall, () => refreshDeliveryTranscript(key, current)) })
    engines.push(e); setDeliveryLifecycle(e.lifecycle)
    const item = await e.accept('retained transcript work', p)
    await e.queue.append(p, sentRecord(item.accepted.seq, 1, 'text', { session_id: e.p(p).row.session_id!, transcript_path: '' }))
    e.p(p).row.jsonl_path = ''
    e.client(p).findMissing = () => { sweeps++; return response.promise }
    if (answer === 'success') {
      try { await withOutageDetection(p, undefined, 'get', async () => { throw errConfigMalformed() }, { client: e.client(p) as unknown as Client }) } catch {}
      expect(getOutageFlags(p).has('ad-config-malformed')).toBe(true)
    }
    const work = e.engine.tick(p)
    let ending = Promise.resolve()
    try {
      await h.clock.flush(); expect(sweeps).toBe(1)
      if (end === 'persona') cancelWorkingRowWait(p)
      if (end === 'shutdown') closeOwnRowReads()
      if (end === 'engine forget') ending = e.engine.forget(p)
      if (end === 'engine stop') ending = e.engine.stop()
      const before = { outages: getOutageFlags(p), notices: [...h.episodeNotices], outageNotices: [...h.outageNotices], lines: [...h.lines],
        errors: [...h.errors], events: [...e.events], engineErrors: [...e.errors], calls: callsOf(h), engineCalls: [...e.calls], journal: e.records(p) }
      if (answer === 'error') response.reject(errConfigMalformed())
      else response.resolve(cannedFindMissing({ count: 1, ids: [`cscb_${q}`] }))
      await work; await ending; await h.clock.flush()
      expect({ outages: getOutageFlags(p), notices: h.episodeNotices, outageNotices: h.outageNotices, lines: h.lines,
        errors: h.errors, events: e.events, engineErrors: e.errors, calls: callsOf(h), engineCalls: e.calls, journal: e.records(p) }).toEqual(before)
      // A cancelled success must not become a shared memo. A peer starts a
      // new real sweep at the same time, within the ordinary memo TTL.
      if (end !== 'shutdown') {
        if (end === 'engine stop') setDeliveryLifecycle(undefined) // peer's independent active composition
        let peerSweeps = 0
        observeRunningAgentRow(q, e.p(q).row)
        e.client(q).findMissing = async () => { peerSweeps++; return cannedFindMissing() }
        expect(await scope.run(q, e.client(q) as unknown as Client, () => {}, () => refreshDeliveryTranscript(q))).toBe(true)
        expect(peerSweeps).toBe(1)
      }
    } finally { response.resolve(cannedFindMissing()); await work; await ending; setDeliveryLifecycle(undefined) }
  })
})


describe('round 9: independent handoffs leave inherited engine frames', () => {
  const cases = (['success', 'failure'] as const).flatMap(outcome => (['live', 'observer replacement'] as const).map(end => [outcome, end] as const))
  test.each(cases)('observation clear inside tick A: repair %s, %s', async (outcome, end) => {
    const h = rig(), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    const latch = createConflictLatch({ log: line => h.errors.push(line) })
    setConflictLatch(latch)
    const jobs: Promise<unknown>[] = [], wakes: string[] = []
    const makeRecheck = () => {
      const recheck = buildLatchRecheck({ latch, clock: h.clock,
        serialize: (key, operation) => { const job = h.serializer.run(key, operation); jobs.push(job); return job },
        appliedConfig: () => h.config, episodes: h.episodes, log: line => h.errors.push(line), wakeDelivery: key => wakes.push(key) })
      rechecks.push(recheck)
    }
    makeRecheck()
    const io = durableIo({ before: step => { if (outcome === 'failure' && step.op === 'rename') throw new Error('repair rename refused') } })
    const hold = holdFirstSync(path => path.endsWith(`/${p}.jsonl`), { armed: false, base: io.fs })
    const queueEvents: { type: string }[] = [], answer = deferred<GetResult>()
    let first = true, authorityA: (() => boolean) | undefined
    const repairReads: Array<(() => boolean) | undefined> = []
    const e = await makeEngineHarness({ keys: [p, q], clock: h.clock, queueFs: hold.io.fs, queueOnEvent: event => queueEvents.push(event),
      call: async (key, _verb, client, run, current) => { if (key === p && !authorityA) authorityA = current; if (key === p && authorityB) repairReads.push(current); return run(client) },
      // A finishes its row callback without competing with B's held repair.
      onRow: (key, row, observation) => { if (key === p && latch.isLatched(p)) needsRepair = true; applyDeliveryOwnRowRead(key, row, observation); return key === p },
      clientFor: async key => {
        const client = e.client(key)
        return { ...client, get: params => key === p && first ? (first = false, answer.promise) : client.get(params) }
      } })
    engines.push(e); _setDeliveryLifecycle(e.lifecycle)
    h.script({ getFn: params => personaRow(h, params.instance_id === `cscb_${p}` ? p : q, { state: 'working' }), statusResult: cannedStatusResult({ state: 'working' }) })
    const item = await e.accept('retained for observation handoff', p), seq = item.accepted.seq
    await e.queue.append(p, sentRecord(seq))
    hold.state.armed = true
    const writer = e.queue.append(p, { v: 1, kind: 'noticed', seq, at: h.clock.now() })
    await h.clock.flush()
    let needsRepair = false, authorityB: (() => boolean) | undefined, compactCurrent: boolean | undefined
    const writable = e.queue.isWritable!, compact = e.queue.compact
    e.queue.isWritable = key => key === p && needsRepair ? false : writable(key)
    e.queue.compact = async (key, current) => {
      if (key === p) authorityB = current
      await compact(key, current)
      if (key === p) { compactCurrent = current?.(); if (compactCurrent) needsRepair = false }
    }
    const tickA = e.engine.tick(p)
    try {
      await h.clock.flush(); expect(first).toBe(false)
      // Request began unlatched; the hold appears during A's real AD get.
      latch.setLaunchStartNotRecorded(p, latchRowStateRead('pending'))
      answer.resolve(e.p(p).row)
      await tickA; await h.clock.flush()
      expect(latch.isLatched(p)).toBe(false)
      expect(jobs).toHaveLength(1)
      expect(authorityB).toBeDefined(); expect(authorityB!()).toBe(true)
      expect(hold.io.held()).toBe(1)
      await e.accept('peer remains independent of B', q); e.engine.wake(q)
      await e.until(() => e.queue.openCount(q) === 0)
      if (end === 'observer replacement') makeRecheck()
      expect(authorityA!()).toBe(true)
      const before = { bytes: readFileSync(join(e.root, 'queue', `${p}.jsonl`)), calls: [...e.calls], events: [...e.events],
        queueEvents: [...queueEvents], timers: h.clock.pending(), wakes: [...wakes], ad: callsOf(h), errors: [...e.errors] }
      hold.gate.release(); await writer; await h.clock.flush(); await Promise.all(jobs); await h.clock.flush()
      if (end === 'observer replacement') {
        expect(io.steps.filter(step => step.op === 'rename')).toEqual([])
        expect(queueEvents).toEqual(before.queueEvents)
        expect(compactCurrent).toBe(false); expect(authorityB!()).toBe(false)
        expect(readFileSync(join(e.root, 'queue', `${p}.jsonl`))).toEqual(before.bytes)
        expect(e.calls).toEqual(before.calls); expect(callsOf(h)).toEqual(before.ad)
        expect(e.events).toEqual(before.events); expect(e.errors).toEqual(before.errors)
        expect(h.clock.pending()).toEqual(before.timers); expect(wakes).toEqual(before.wakes)
      } else {
        expect(io.steps.filter(step => step.op === 'rename')).toHaveLength(1)
        expect(queueEvents.filter(event => event.type === 'compaction-failed')).toHaveLength(outcome === 'failure' ? 1 : 0)
        if (outcome === 'success') {
          expect(compactCurrent).toBe(true)
          expect(repairReads.length).toBeGreaterThan(0)
          expect(repairReads.every(current => current === authorityB)).toBe(true)
        }
        expect(wakes).toContain(p)
      }
      expect(authorityA!()).toBe(true)
      expect(e.queue.openCount(q)).toBe(0)
      expect(e.events.filter(event => event.type === 'item-delivered' && event.key === q)).toHaveLength(1)
    } finally { answer.resolve(e.p(p).row); hold.gate.release(); await writer; await tickA; await h.clock.flush(); await Promise.all(jobs) }
  })

  test.each(['live', 'initiating retry stopped'] as const)('inherited lifecycle handoff: %s keeps its own repair authority', async end => {
    const h = rig(), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    const hold = holdFirstSync(path => path.endsWith(`/${p}.jsonl`), { armed: false })
    const answer = deferred<GetResult>()
    let first = true, started = false, authorityA: (() => boolean) | undefined, authorityB: (() => boolean) | undefined
    let handoff: Promise<void> | undefined, result: boolean | undefined
    const e = await makeEngineHarness({ keys: [p, q], clock: h.clock, queueFs: hold.io.fs,
      call: async (key, _verb, client, run, current) => { if (key === p && !authorityA) authorityA = current; return run(client) },
      onRow: key => {
        if (key === p && !started) { started = true; needsRepair = true; handoff = e.lifecycle.retryReconnect(p) }
        return key === p
      },
      clientFor: async key => {
        const client = e.client(key)
        return { ...client, get: params => key === p && first ? (first = false, answer.promise) : client.get(params) }
      },
      reconnect: async key => { result = await e.engine.recoverBeforeReconnect(key) } })
    engines.push(e)
    const item = await e.accept('retained for lifecycle handoff', p), seq = item.accepted.seq
    await e.queue.append(p, sentRecord(seq))
    hold.state.armed = true
    const writer = e.queue.append(p, { v: 1, kind: 'noticed', seq, at: h.clock.now() })
    await h.clock.flush()
    const writable = e.queue.isWritable!, compact = e.queue.compact
    let needsRepair = false
    e.queue.isWritable = key => key === p && needsRepair ? false : writable(key)
    e.queue.compact = async (key, current) => { authorityB = current; await compact(key, current); if (current?.()) needsRepair = false }
    e.p(p).connected = false
    h.setAction(async () => { e.lifecycle.defer(p); await e.engine.tick(p); return { kind: 'again' } })
    h.controller.arm(p, { kind: UNAVAILABLE_RETRY_CAUSE_CONFIG })
    await h.clock.advanceTo(h.controller.view(p)!.dueAt!)
    try {
      // State creation cancels the lifecycle timer; make its deferred work due
      // while A's get is still outstanding, then admit B from A's row callback.
      await h.clock.advance(NOT_NOW_RETRY_MS[0])
      answer.resolve(e.p(p).row)
      await h.clock.flush(); await h.controller.whenRunSettled(p)
      expect(started).toBe(true); expect(authorityB).toBeDefined(); expect(authorityB!()).toBe(true)
      if (end !== 'live') h.controller.stop(p, 'only the initiating tick loses its retry owner')
      expect(authorityA!()).toBe(end === 'live')
      await e.accept('lifecycle peer', q); e.engine.wake(q)
      await e.until(() => e.queue.openCount(q) === 0)
      hold.gate.release(); await writer; await h.clock.flush(); await handoff
      expect(hold.io.steps.filter(step => step.op === 'rename')).toHaveLength(1)
      expect(needsRepair).toBe(false); expect(authorityB!()).toBe(true)
      expect(result).toBe(false) // retained input still needs delivery
      expect(e.queue.openCount(q)).toBe(0); expect(e.errors).toEqual([])
    } finally { answer.resolve(e.p(p).row); hold.gate.release(); await writer; await h.clock.flush(); await handoff; await h.controller.whenRunSettled(p) }
  })
})


describe('round 9: scope exit and caller identity', () => {
  test.each(['outside', 'detached', 'serializer', 'timer'] as const)('%s leaves the inherited AD client guard and restores the caller', async via => {
    const h = rig(), key = h.keys[0]!, scope = createDeliveryAdScope()
    preserveTimerContext(h)
    const beforeCall = () => { throw new Error('the previous operation owns this guard') }
    await scope.run(key, h.stub.client as unknown as Client, beforeCall, async () => {
      const parent = scope.current(key)
      const check = async () => { await Promise.resolve(); expect(scope.current(key)).toBeUndefined() }
      if (via === 'outside') await runOutsideAttempts(check)
      if (via === 'detached') await runDetachedRecoveryAttempt(key, check)
      if (via === 'serializer') await runOutsideAttempts(() => h.serializer.run(key, check))
      if (via === 'timer') {
        let child: Promise<void> | undefined
        runOutsideAttempts(() => h.clock.setTimeout(() => { child = check() }, 1))
        await h.clock.advance(1); await child
      }
      expect(scope.current(key)).toBe(parent)
      expect(scope.current(key)?.beforeCall).toBe(beforeCall)
    })
    expect(scope.current(key)).toBeUndefined()
  })

  test.each(['live', 'revoked'] as const)('a new recovery caller inside tick A uses its own %s owner', async end => {
    const h = rig(), key = h.keys[0]!, owner = {}
    const hold = holdFirstSync(path => path.endsWith(`/${key}.jsonl`), { armed: false })
    let needsRepair = false, live = true, started = false, authorityA: (() => boolean) | undefined, authorityB: (() => boolean) | undefined
    let handoff: Promise<boolean> | undefined
    const e = await makeEngineHarness({ keys: [key], clock: h.clock, queueFs: hold.io.fs,
      call: async (_key, _verb, client, run, current) => { authorityA ??= current; return run(client) },
      onRow: () => {
        if (!started) {
          started = true; needsRepair = true
          handoff = runWithOwnRowRecoveryScope(key, { owner, goes: () => live }, () => e.engine.recoverBeforeReconnect(key))
        }
        return true
      } })
    engines.push(e)
    const item = await e.accept('new caller inside existing frame', key), seq = item.accepted.seq
    await e.queue.append(key, sentRecord(seq))
    hold.state.armed = true
    const writer = e.queue.append(key, { v: 1, kind: 'noticed', seq, at: h.clock.now() })
    const writable = e.queue.isWritable!, compact = e.queue.compact
    e.queue.isWritable = k => needsRepair ? false : writable(k)
    e.queue.compact = async (k, current) => { authorityB = current; await compact(k, current); if (current?.()) needsRepair = false }
    try {
      await e.engine.tick(key); await h.clock.flush()
      expect(authorityB).toBeDefined(); expect(authorityB!()).toBe(true)
      if (end === 'revoked') live = false
      hold.gate.release(); await writer; await h.clock.flush(); await handoff
      expect(hold.io.steps.filter(step => step.op === 'rename')).toHaveLength(end === 'live' ? 1 : 0)
      expect(authorityB!()).toBe(end === 'live'); expect(authorityA!()).toBe(true)
      expect(e.errors).toEqual([])
    } finally { hold.gate.release(); await writer; await h.clock.flush(); await handoff }
  })
})

describe('round 10: observation completion wakes the real engine after reader A ends', () => {
  const cases = (['accepted', 'AD Held'] as const).flatMap(retained =>
    (['serializer', 'refused sweep'] as const).flatMap(boundary =>
      (['A ended', 'cancelled B', 'observer replacement', 'shutdown'] as const).map(end => [retained, boundary, end] as const)))
  test.each(cases)('%s, held at %s, %s', async (retained, boundary, end) => {
    const h = rig(), [p, q] = h.keys as [string, string]
    preserveTimerContext(h)
    const latch = createConflictLatch({ log: line => h.errors.push(line) })
    setConflictLatch(latch)
    const response = deferred<GetResult>(), barrier = deferred<void>(), sweep = deferred<FindMissingResult>()
    const ownerA = {}, lifeA = beginOwnRowRead(ownerA), personaLife = beginOwnRowRead(p)
    const calls = makeStubCallLog()
    let e!: EngineHarness, enteredSweep = false
    const jobs: Promise<unknown>[] = []
    const makeRecheck = () => {
      const recheck = buildLatchRecheck({ latch, clock: h.clock,
        serialize: (key, operation) => {
          const job = h.serializer.run(key, async () => { if (boundary === 'serializer') await barrier.promise; return operation() })
          jobs.push(job)
          return job
        },
        appliedConfig: () => h.config, episodes: h.episodes, log: line => h.errors.push(line),
        wakeDelivery: key => e.engine.wake(key) })
      rechecks.push(recheck)
      return recheck
    }
    const recheck = makeRecheck()
    e = await makeEngineHarness({ keys: [p, q], clock: h.clock, isHeld: key => latch.isLatched(key), onRow: applyDeliveryOwnRowRead })
    engines.push(e)
    h.setConnected(p, true)
    h.script({ getResult: personaRow(h, p, { state: 'waiting' }), statusResult: cannedStatusResult({ state: 'waiting' }) })
    const identity = { instance_id: e.p(p).row.instance_id, session_id: e.p(p).row.session_id }
    let delivery = cannedBusyResult({ ...identity, class: 'held', final: false, reason: 'custody_retained',
      wait: { reason: 'launch_ended', since: '' }, launch_token: null })
    if (retained === 'AD Held') {
      const client = makeStubClient({ ...calls, sendKeysFn: () => delivery, getDeliveryFn: () => cannedDeliveryLookup(delivery) })
      e.client(p).sendKeys = client.sendKeys.bind(client)
      e.client(p).getDelivery = client.getDelivery.bind(client)
      e.p(p).row = { ...e.p(p).row, busy_send: 'covered' }
    }
    const item = await e.accept('retained before the independent observation clear', p)
    if (retained === 'AD Held') {
      await e.tick(p)
      expect(calls.sendKeysCalls).toHaveLength(1)
      expect(e.records(p).filter(record => record.kind === 'submitted')).toHaveLength(1)
    }
    // Neither a prior delivery poll nor the restart retry may rescue a lost
    // completion wake. The durable item (and Held pair) stays in the queue.
    await e.engine.forget(p)
    const intent = e.records(p).find(record => record.kind === 'submitted')
    expect(e.engine.running(p)).toBe(false)
    expect(h.clock.pending()).toEqual([])
    const get = h.stub.client.get
    h.stub.client.get = () => response.promise
    if (boundary === 'refused sweep') h.stub.client.findMissing = () => { enteredSweep = true; return sweep.promise }
    // A starts its ordinary read unlatched, in its exact recovery scope.
    // Like holdForSequence's release, only A's object owner ends on return.
    const readA = runWithOwnRowRecoveryScope(p, { owner: ownerA, goes: lifeA.current }, async () => {
      try { return await readPersonaOwnRow(p, site) } finally { cancelOwnRowSettles(ownerA) }
    })
    try {
      await h.clock.flush()
      expect(lifeA.current()).toBe(true)
      latch.setLaunchStartNotRecorded(p, latchRowStateRead('pending'))
      response.resolve(personaRow(h, p, { state: 'waiting' }))
      await readA; await h.clock.flush()
      h.stub.client.get = get
      expect(lifeA.current()).toBe(false)
      expect(personaLife.current()).toBe(true)
      expect(latch.isLatched(p)).toBe(false)
      expect(jobs).toHaveLength(1)
      expect(enteredSweep).toBe(boundary === 'refused sweep')
      expect(isRestartPendingOrActive(p)).toBe(true)
      expect(e.engine.running(p)).toBe(false)
      // A sibling delivers while B is held; completing B must never wake
      // that sibling again or deliver P under a revoked B lifetime.
      await e.accept('peer delivery while B is held', q)
      e.engine.wake(q)
      await h.clock.advance(5000)
      expect(e.queue.openCount(q)).toBe(0)
      const peerCalls = e.calls.filter(call => call.key === q)
      if (end === 'cancelled B') cancelWorkingRowWait(p)
      if (end === 'observer replacement') makeRecheck()
      if (end === 'shutdown') recheck.stopAll()
      const before = { calls: [...e.calls], events: [...e.events], lookups: [...calls.getDeliveryCalls] }
      delivery = cannedBusyResult({ ...identity, class: 'delivered_confirmed', final: true,
        reason: 'exact_intake', wait: null, launch_token: 'held-launch-after-A' })
      barrier.resolve()
      // Refusal ends B before its delivery-recovery tick. The other branch
      // must take the real restart's already-connected shortcut.
      if (boundary === 'refused sweep') sweep.reject(errConfigMalformed())
      await Promise.all(jobs); await h.clock.flush()
      expect(isRestartPendingOrActive(p)).toBe(false)
      expect(e.queue.openCount(p)).toBe(1)
      expect(e.calls).toEqual(before.calls)
      expect(calls.getDeliveryCalls).toEqual(before.lookups)
      expect(e.engine.running(p)).toBe(end === 'A ended')
      if (end === 'A ended') {
        expect(h.clock.pending().some(timer => timer.dueAt === h.clock.now() + 1)).toBe(true)
        if (boundary === 'serializer') expect(h.errors.some(line => line.includes('Session already reconnected'))).toBe(true)
        else expect(h.errors.some(line => line.includes('bypassing find-missing') && line.includes('was refused'))).toBe(true)
      }
      // Clock advancement alone must drain: no explicit tick, new input,
      // turn end, reconnect or two-minute re-check can mask the wake.
      await h.clock.advance(1)
      await h.clock.advance(5000)
      expect(e.queue.openCount(p)).toBe(end === 'A ended' ? 0 : 1)
      expect(e.events.filter(event => event.type === 'item-delivered' && event.key === p)).toHaveLength(end === 'A ended' ? 1 : 0)
      expect(e.calls.filter(call => call.key === q)).toEqual(peerCalls)
      expect(e.events.filter(event => event.type === 'item-delivered' && event.key === q)).toHaveLength(1)
      if (end !== 'A ended') {
        expect(e.calls).toEqual(before.calls)
        expect(e.events).toEqual(before.events)
        expect(calls.getDeliveryCalls).toEqual(before.lookups)
      } else if (retained === 'AD Held') {
        if (intent?.kind !== 'submitted') throw new Error('missing Held pair')
        expect(calls.getDeliveryCalls).toEqual([{ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }])
        expect(e.records(p).find(record => record.kind === 'delivered')).toMatchObject({ seq: item.accepted.seq, ad: { launch_token: 'held-launch-after-A' } })
      } else expect(e.textCalls(p)).toHaveLength(1)
      expect(calls.sendKeysCalls).toHaveLength(retained === 'AD Held' ? 1 : 0)
      expect(h.stub.calls.spawnCalls).toEqual([])
      expect(h.stub.calls.resumeCalls).toEqual([])
      expect(e.errors).toEqual([])
    } finally {
      h.stub.client.get = get
      response.resolve(personaRow(h, p, { state: 'waiting' }))
      barrier.resolve(); sweep.resolve(cannedFindMissing())
      await readA; await Promise.allSettled(jobs)
      assertNoLeak(calls)
    }
  })
})
