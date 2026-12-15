/** b.8mu: real own-row readers must qualify AD's settled pending projection.
 * No real AD, agent, pane classification or wall-clock wait. */
import { afterEach, describe, expect, test } from 'bun:test'
import type { Client, GetResult, StatusResult } from 'agent-director'
import { setClientForTests } from '../src/agent-director-client.ts'
import { createDeliveryAdScope } from '../src/delivery-ad-scope.ts'
import { getOutageFlags } from '../src/outage-state.ts'
import { AD_STATE_SETTLE_MAX_MS, adSettleWaitMsInEffect } from '../src/ad-settings.ts'
import { HOLD_RECOVERY_HEAD, LATCH_RECHECK_INTERVAL_MS, latchRowStateRead,
  createConflictLatch, bindConflictNotice,
  LATCH_CASE_NOT_THIS_LAUNCH, LATCH_CASE_UNUSABLE_RECORDED_NAME, REFUSED_OPERATION_NONE } from '../src/conflict-latch.ts'
import { getFailureCount, recordFailure } from '../src/backoff.ts'
import { personaInstanceId, renderPersonaRef } from '../src/persona-identity.ts'
import { setOwnRowSettleServices, cancelOwnRowSettles } from '../src/own-row-settle.ts'
import { UNAVAILABLE_RETRY_STOP_LATCHED, UNAVAILABLE_RETRY_STOP_ROW_LIVE } from '../src/unavailable-retry.ts'
import {
  applyDeliveryOwnRowRead, readAndStepPendingRow, readPersonaOwnRow,
  readPersonaOwnRowStatus, retryPendingRowStep, setDeliveryLifecycle,
  resumedLaunchFailedLine,
  launchSession, latchClearRetryAtOnceLineHead,
  buildLatchRecheck, setConflictLatch,
} from '../src/session-manager.ts'
import { _buildIsSessionAliveAdapter, _buildReconnectSessionAdapter } from '../src/server.ts'
import { decideOwnRowRead, ROW_READ_NO_DECISION, ROW_READ_LAUNCH_START_NOT_RECORDED } from '../src/row-read-rules.ts'
import { decidePendingRowCover, type PendingRowComparison, type PendingRowCover } from '../src/pending-row.ts'
import { KILL_RETRY_SPACING_MS } from '../src/kill-retry.ts'
import { isRestartPendingOrActive } from '../src/restart.ts'
import { COVERED_DELIVERY_POLL_MS } from '../src/covered-delivery.ts'
import { cannedListRow, cannedStatusResult, errInstanceIdCollision, errSpawnNotFound, provenanceNote, SAMPLE_LAUNCH_START_DEFAULT,
  cannedBusyResult, cannedDeliveryLookup, makeStubCallLog, makeStubClient,
  errTmuxKillFailed, errConfigMalformed, type CannedGetResult } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { beginApplyHold } from './test-helpers/old-life.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { makeRecoveryHarness, personaOf, personaRow, type RecoveryHarness } from './test-helpers/recovery-harness.ts'
import { RESUME_FIRST_READ_AT, RESUME_SETTLED_WORKING_AT, RESUME_SETTLE_MS,
  RESUME_WORKING_AT, resumeRawChangedAt, settledResumeStatus } from './test-helpers/ad-settled-status.ts'

const SITE = { site: 'settle-window regression', what: 'read own row' }
const SETTLE_MS = 1500
const SETTINGS = [0, SETTLE_MS]
const SHAPES = ['no launch start', 'launch start retained'] as const
type WindowShape = typeof SHAPES[number]
const recoveryRuns: RecoveryHarness[] = []
const engines: EngineHarness[] = []
const rechecks: ReturnType<typeof buildLatchRecheck>[] = []
const unbinds: Array<() => void> = []
const settlingCaptures: unknown[] = []

afterEach(async () => {
  try {
    for (const recheck of rechecks.splice(0)) recheck.stopAll()
    for (const unbind of unbinds.splice(0)) unbind()
    for (const engine of engines.splice(0)) {
      try { assertNoLeak({ errors: engine.errors, events: engine.events, calls: engine.calls, restarts: engine.restarts }) }
      finally { await engine.cleanup() }
    }
  } finally {
    setDeliveryLifecycle(undefined)
    setOwnRowSettleServices()
    for (const h of recoveryRuns.splice(0)) {
      try { assertNoLeak(h.captured()) }
      finally { h.cleanup() }
    }
    assertNoLeak(settlingCaptures.splice(0))
  }
})

function rig(settleMs: number, options: Parameters<typeof makeRecoveryHarness>[0] = {}): RecoveryHarness {
  const h = makeRecoveryHarness({ harnessNow: true, adSettings: { extra: { state: { settle_ms: BigInt(settleMs) } } }, ...options })
  recoveryRuns.push(h)
  setOwnRowSettleServices({ clock: h.clock, effectiveWaitMs: adSettleWaitMsInEffect })
  return h
}

function windowRow(h: RecoveryHarness, key: string, shape: WindowShape = 'no launch start'): CannedGetResult {
  return personaRow(h, key, { state: 'pending', launch_started_at: shape === 'no launch start' ? undefined : SAMPLE_LAUNCH_START_DEFAULT })
}

function destructiveCalls(h: RecoveryHarness) {
  return { kill: h.stub.calls.killCalls, spawn: h.stub.calls.spawnCalls,
    resume: h.stub.calls.resumeCalls, keys: h.stub.calls.sendKeysCalls, delete: h.stub.calls.deleteCalls }
}

function expectNoDestruction(h: RecoveryHarness): void {
  expect(destructiveCalls(h)).toEqual({ kill: [], spawn: [], resume: [], keys: [], delete: [] })
}

/** Capture observations before the boundary, but settle the operation before
 * asserting so a deliberately red test leaves no qualifier in flight. */
async function throughWindow<T>(h: RecoveryHarness, work: Promise<T>, waitMs: number) {
  let finished = false
  void work.then(() => { finished = true }, () => { finished = true })
  await h.clock.flush()
  if (waitMs > 0) await h.clock.advance(waitMs - 1)
  const before = { finished, reads: h.stub.calls.getCalls.length, statuses: h.stub.calls.statusCalls.length,
    notices: [...h.episodeNotices], latched: h.keys.map(key => h.latch.isLatched(key)),
    destructive: Object.fromEntries(Object.entries(destructiveCalls(h)).map(([verb, calls]) => [verb, calls.length])) }
  if (waitMs > 0) await h.clock.advance(1)
  return { before, result: await work }
}

function expectWaitingBoundary(before: Awaited<ReturnType<typeof throughWindow>>['before']): void {
  expect(before.finished).toBe(false)
  expect(before.latched).toEqual([false, false])
  expect(before.notices).toEqual([])
  expect(before.destructive).toEqual({ kill: 0, spawn: 0, resume: 0, keys: 0, delete: 0 })
}

describe('pure qualification precedence', () => {
  const matching: PendingRowComparison = { cwdMatches: true, cwdCheckDeferred: false,
    configDirResolved: true, configDirMatches: true, tagPrompt: true }
  const comparisons: ReadonlyArray<readonly [string, PendingRowComparison, boolean, PendingRowCover]> = [
    ['matching', matching, false, { answer: 'covered' }],
    ['cwd mismatch', { ...matching, cwdMatches: false }, false, { answer: 'not-covered', reason: 'cwd-mismatch' }],
    ['cwd unresolved', { ...matching, cwdMatches: false, cwdCheckDeferred: true }, false, { answer: 'undecided', reason: 'cwd-unresolved' }],
    ['config directory unresolved', { ...matching, configDirResolved: false }, false, { answer: 'undecided', reason: 'config-dir-unresolved' }],
    ['retired old life', matching, true, { answer: 'not-covered', reason: 'retired-key-old-life' }],
    ['config label mismatch', { ...matching, configDirMatches: false }, false, { answer: 'not-covered', reason: 'config-dir-mismatch' }],
    ['old tag', { ...matching, tagPrompt: false }, false, { answer: 'not-covered', reason: 'tag-prompt-missing' }],
  ]
  const qualificationCases = [undefined, false, true].flatMap(qualified =>
    [undefined, SAMPLE_LAUNCH_START_DEFAULT].map<[boolean | undefined, string | undefined]>(start => [qualified, start]))
  test.each(qualificationCases.flatMap(([qualified, start]) =>
    comparisons.map<[string, PendingRowComparison, boolean, PendingRowCover, boolean | undefined, string | undefined]>(
      ([name, comparison, retired, ordinary]) => [
        `cover qualified=${qualified}, start=${start !== undefined}, ${name}: no stale replacement verdict`,
        comparison, retired, ordinary, qualified, start,
      ]),
  ))('%s', (_title, comparison, retired, ordinary, qualified, start) => {
    expect(decidePendingRowCover({ row: { state: 'pending', launch_started_at: start }, ownConfigured: true,
      ...(qualified === undefined ? {} : { launchStartQualified: qualified }),
      retired: { recorded: retired, marked: false }, comparison })).toEqual(start !== undefined ? ordinary
      : qualified ? { answer: 'no-launch-start' } : { answer: 'undecided', reason: 'launch-start-unqualified' })
  })
  test.each(qualificationCases.flatMap(([qualified, start]) =>
    [undefined, provenanceNote].map<[string, typeof provenanceNote | undefined, boolean | undefined, string | undefined]>(note => [
      `own row qualified=${qualified}, start=${start !== undefined}`, note, qualified, start,
    ]),
  ))('%s, note=%p', (_title, note, qualified, start) => {
    const decision = decideOwnRowRead({ key: 'alpha', configured: true,
      ...(qualified === undefined ? {} : { launchStartQualified: qualified }),
      row: { instance_id: personaInstanceId('alpha'), state: 'pending', launch_started_at: start, liveness_note: note } })
    if (start === undefined) expect(decision).toEqual(qualified ? ROW_READ_LAUNCH_START_NOT_RECORDED : ROW_READ_NO_DECISION)
    else if (note) expect(decision).toMatchObject({ latch: { latchCase: 'conflicting-labels' } })
    else expect(decision).toEqual(ROW_READ_NO_DECISION)
  })
  test.each([null, '', 'invalid launch start'])('invalid start %p still requires qualification before either pure verdict', start => {
    const row = { instance_id: personaInstanceId('alpha'), state: 'pending', launch_started_at: start, liveness_note: provenanceNote }
    expect(decideOwnRowRead({ key: 'alpha', configured: true, row })).toEqual(ROW_READ_NO_DECISION)
    expect(decideOwnRowRead({ key: 'alpha', configured: true, row, launchStartQualified: true })).toEqual(ROW_READ_LAUNCH_START_NOT_RECORDED)
    expect(decidePendingRowCover({ row, ownConfigured: true, comparison: { ...matching, cwdMatches: false },
      retired: { recorded: true, marked: false } })).toEqual({ answer: 'undecided', reason: 'launch-start-unqualified' })
  })
  test.each([false, true])('qualification=%p grants no own-row latch to an unconfigured or different id', launchStartQualified => {
    for (const [configured, id] of [[false, personaInstanceId('alpha')], [true, personaInstanceId('other')]] as const) {
      expect(decideOwnRowRead({ key: 'alpha', configured, launchStartQualified,
        row: { instance_id: id, state: 'pending', launch_started_at: undefined, liveness_note: provenanceNote } })).toEqual(ROW_READ_NO_DECISION)
    }
    expect(decidePendingRowCover({ row: { state: 'pending' }, ownConfigured: false, launchStartQualified,
      comparison: { ...matching, cwdMatches: false }, retired: { recorded: true, marked: false } }))
      .toEqual({ answer: 'not-covered', reason: 'cwd-mismatch' })
  })
})

describe('shared get qualification', () => {
  test.each(
    SETTINGS.flatMap(settleMs => SHAPES.flatMap(shape => (['waiting', 'working'] as const).map<[string, number, WindowShape, 'waiting' | 'working']>(final => [
      `settle ${settleMs}, ${shape}: pending → fresh ${final}`, settleMs, shape, final,
    ]))),
  )('%s', async (_title, settleMs, shape, final) => {
    const h = rig(settleMs), key = h.keys[0]!
    let reads = 0
    h.script({ getFn: () => reads++ === 0 ? windowRow(h, key, shape) : personaRow(h, key, { state: final }) })
    const { before, result } = await throughWindow(h, readPersonaOwnRow(key, SITE), settleMs)
    if (shape === 'no launch start') {
      if (settleMs > 0) { expectWaitingBoundary(before); expect(before.reads).toBe(1) }
      expect(h.callTimes('get', key)).toEqual([0, settleMs])
      expect(result).toMatchObject({ kind: 'row', latched: false, row: { state: final } })
    } else {
      expect(before.finished).toBe(true)
      expect(h.callTimes('get', key)).toEqual([0])
      expect(result).toMatchObject({ kind: 'row', latched: false, row: { state: 'pending' } })
      expect(await readPersonaOwnRow(key, SITE)).toMatchObject({ row: { state: final }, latched: false })
    }
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    expectNoDestruction(h)
  })

  test.each(SETTINGS)('settle %p: genuinely stuck latches once after exactly one fresh read', async settleMs => {
    const h = rig(settleMs), key = h.keys[0]!
    h.script({ getResult: windowRow(h, key) })
    const { before, result } = await throughWindow(h, readPersonaOwnRow(key, SITE), settleMs)
    if (settleMs > 0) { expectWaitingBoundary(before); expect(before.reads).toBe(1) }
    expect(result).toMatchObject({ kind: 'row', latched: true, row: { state: 'pending' } })
    expect(h.latch.record(key)).toMatchObject({ latchCase: 'launch-start-not-recorded' })
    expect(h.callTimes('get', key)).toEqual([0, settleMs])
    expect(h.episodeNotices).toHaveLength(1)
    expectNoDestruction(h)
  })

  test.each(['missing file', 'missing key'] as const)('%s qualifies a stuck row with one immediate fresh read', async kind => {
    const h = rig(0, { adSettings: kind === 'missing file' ? undefined : {} }), key = h.keys[0]!
    h.script({ getResult: windowRow(h, key) })
    expect(await readPersonaOwnRow(key, SITE)).toMatchObject({ latched: true })
    expect(h.callTimes('get', key)).toEqual([0, 0])
    expect(h.episodeNotices).toHaveLength(1)
    expectNoDestruction(h)
  })

  test.each(['invalid value', 'refused first read'] as const)('%s waits the documented maximum, then reads once more', async kind => {
    const h = rig(0, { adSettings: kind === 'invalid value'
      ? { extra: { state: { settle_ms: 'unknown' } } } : { notToml: true } }), key = h.keys[0]!
    h.script({ getFn: () => h.clock.now() < AD_STATE_SETTLE_MAX_MS ? windowRow(h, key) : personaRow(h, key, { state: 'waiting' }) })
    const { before, result } = await throughWindow(h, readPersonaOwnRow(key, SITE), AD_STATE_SETTLE_MAX_MS)
    expectWaitingBoundary(before)
    expect(before.reads).toBe(1)
    expect(result).toMatchObject({ latched: false, row: { state: 'waiting' } })
    expect(h.callTimes('get', key)).toEqual([0, AD_STATE_SETTLE_MAX_MS])
    expect(h.episodeNotices).toEqual([])
    expectNoDestruction(h)
  })

  test.each(
    SETTINGS.flatMap(settleMs => [false, true].map<[string, number, boolean]>(gone => [
      `settle ${settleMs}: fresh ${gone ? 'absent row' : 'read error'} never latches the stale row`, settleMs, gone,
    ])),
  )('%s', async (_title, settleMs, gone) => {
    const h = rig(settleMs), key = h.keys[0]!, error = gone ? errSpawnNotFound() : new Error('scripted get failure')
    let reads = 0
    h.script({ getFn: () => reads++ === 0 ? windowRow(h, key) : error })
    const { before, result } = await throughWindow(h, readPersonaOwnRow(key, SITE), settleMs)
    if (settleMs > 0) expectWaitingBoundary(before)
    expect(result).toEqual(gone ? { kind: 'absent' } : { kind: 'refused', error })
    expect(h.callTimes('get', key)).toEqual([0, settleMs])
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    expectNoDestruction(h)
  })
})

describe('AD settling evidence qualification', () => {
  // AD timestamps must be strictly after the epoch; keep all test time on
  // the harness clock and exercise the real shared reader/latch composition.
  const base = AD_STATE_SETTLE_MAX_MS * 2
  const settings = ['1500', 'unknown'] as const
  function setup(setting: typeof settings[number]) {
    const h = setting === 'unknown'
      ? rig(0, { adSettings: { extra: { state: { settle_ms: 'unknown' } } } }) : rig(SETTLE_MS)
    const key = h.keys[0]!, latches: unknown[] = [], results: unknown[] = []
    unbinds.push(h.latch.addSetObserver(event => { latches.push(event) }))
    settlingCaptures.push({ latches, results })
    return { h, key, latches, results, settle: setting === 'unknown' ? AD_STATE_SETTLE_MAX_MS : SETTLE_MS }
  }
  function pending(h: RecoveryHarness, key: string, changedAt: string | undefined): CannedGetResult {
    const row = windowRow(h, key)
    // Missing timestamp is deliberately malformed AD input, while the
    // installed client's GetResult type requires that property.
    if (changedAt === undefined) Reflect.deleteProperty(row, 'state_changed_at')
    else row.state_changed_at = changedAt
    return row
  }
  const successCases = [
    ['1500', 1], ['1500', 3], ['unknown', 1],
  ] as const
  test.each(successCases.flatMap(([setting, extensions]) => (['waiting', 'working'] as const).map(final =>
    [`settle ${setting}, ${extensions} extension(s), then ${final}`, setting, extensions, final] as const,
  )))('%s', async (_title, setting, extensions, final) => {
    const { h, key, latches, results, settle } = setup(setting)
    await h.clock.advanceTo(base)
    let reads = 0
    h.script({ getFn: () => {
      const index = reads++
      return index === 0 ? windowRow(h, key) : index <= extensions
        ? pending(h, key, new Date(h.clock.now() - settle / 2).toISOString())
        : personaRow(h, key, { state: final })
    } })
    const work = readPersonaOwnRow(key, SITE).then(answer => { results.push(answer); return answer })
    await h.clock.advance(settle - 1)
    expect(h.callTimes('get', key)).toEqual([base])
    await h.clock.advance(1)
    // Each raw change supplies a new half-window. No transient latch or
    // notice is permitted while any of those extensions is outstanding.
    for (let index = 0; index < extensions; index++) {
      await h.clock.advance(settle / 2 - 1)
      expect(h.callTimes('get', key)).toHaveLength(index + 2)
      expect(latches).toEqual([])
      expect(h.episodeNotices).toEqual([])
      await h.clock.advance(1)
    }
    expect(await work).toMatchObject({ kind: 'row', latched: false, row: { state: final } })
    expect(h.callTimes('get', key)).toEqual([base, ...Array.from({ length: extensions + 1 }, (_, i) => base + settle + i * settle / 2)])
    expect(latches).toEqual([])
    expect(h.episodeNotices).toEqual([])
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.clock.pending()).toEqual([])
    expectNoDestruction(h)
  })

  test.each(settings.flatMap(setting => (['old', 'missing', 'epoch', 'unparsable'] as const).map(stamp =>
    [`settle ${setting}, ${stamp} timestamp: exactly two reads then latch`, setting, stamp] as const,
  )))('%s', async (_title, setting, stamp) => {
    const { h, key, latches, results, settle } = setup(setting)
    await h.clock.advanceTo(base)
    h.script({ getResult: pending(h, key, stamp === 'old' ? new Date(base).toISOString()
      : stamp === 'missing' ? undefined : stamp === 'epoch' ? new Date(0).toISOString() : 'invalid AD timestamp') })
    const work = readPersonaOwnRow(key, SITE).then(answer => { results.push(answer); return answer })
    await h.clock.advance(settle)
    expect(await work).toMatchObject({ kind: 'row', latched: true, row: { state: 'pending' } })
    expect(h.callTimes('get', key)).toEqual([base, base + settle])
    expect(h.latch.record(key)).toMatchObject({ latchCase: 'launch-start-not-recorded' })
    expect(latches).toHaveLength(1)
    expect(h.episodeNotices).toHaveLength(1)
    expect(h.clock.pending()).toEqual([])
    expectNoDestruction(h)
  })

  test.each(['waiting', 'working', 'pending'] as const)('settle 0: fresh timestamp adds no extension; judge %s', async final => {
    const h = rig(0), key = h.keys[0]!
    await h.clock.advanceTo(base)
    let reads = 0
    h.script({ getFn: () => reads++ === 0 ? windowRow(h, key)
      : { ...personaRow(h, key, { state: final, launch_started_at: undefined }), state_changed_at: new Date(base).toISOString() } })
    const answer = await readPersonaOwnRow(key, SITE)
    settlingCaptures.push(answer)
    expect(answer).toMatchObject({ kind: 'row', latched: final === 'pending', row: { state: final } })
    expect(h.callTimes('get', key)).toEqual([base, base])
    expect(h.episodeNotices).toHaveLength(final === 'pending' ? 1 : 0)
    expect(h.clock.pending()).toEqual([])
    expectNoDestruction(h)
  })

  test.each(settings.flatMap(setting => (['pending', 'waiting', 'working'] as const).map(final =>
    [`settle ${setting}, cap reached: last ${final} read is judged`, setting, final] as const,
  )))('%s', async (_title, setting, final) => {
    const { h, key, latches, results, settle } = setup(setting)
    await h.clock.advanceTo(base)
    const step = settle / 2, times = [base]
    for (let at = base + settle; ; at += step) {
      times.push(at)
      // Equality still permits a wait; only exceeding the cap stops one.
      if (at - base > AD_STATE_SETTLE_MAX_MS) break
    }
    let reads = 0
    h.script({ getFn: () => {
      if (reads++ === 0) return windowRow(h, key)
      const changedAt = new Date(h.clock.now() - step).toISOString()
      return h.clock.now() > base + AD_STATE_SETTLE_MAX_MS && final !== 'pending'
        ? personaRow(h, key, { state: final }) : pending(h, key, changedAt)
    } })
    const work = readPersonaOwnRow(key, SITE).then(answer => { results.push(answer); return answer })
    await h.clock.advanceTo(times.at(-1)!)
    expect(await work).toMatchObject({ kind: 'row', latched: final === 'pending', row: { state: final } })
    expect(h.callTimes('get', key)).toEqual(times)
    expect(latches).toHaveLength(final === 'pending' ? 1 : 0)
    expect(h.episodeNotices).toHaveLength(final === 'pending' ? 1 : 0)
    expect(h.clock.pending()).toEqual([])
    expectNoDestruction(h)
  })

  test.each([...settings])('settle %s: cancellation during extension wait has no later effects', async setting => {
    const { h, key, latches, results, settle } = setup(setting)
    await h.clock.advanceTo(base)
    h.script({ getFn: () => pending(h, key, new Date(h.clock.now() - settle / 2).toISOString()) })
    const work = readPersonaOwnRow(key, SITE).then(answer => { results.push(answer); return answer })
    await h.clock.advance(settle + settle / 2 - 1)
    const timersBeforeCancel = h.clock.pending()
    cancelOwnRowSettles(key)
    await h.clock.flush()
    const answer = await work
    await h.clock.advance(AD_STATE_SETTLE_MAX_MS * 2)
    expect(timersBeforeCancel).toHaveLength(1)
    expect(answer).toEqual({ kind: 'skipped' })
    expect(h.callTimes('get', key)).toEqual([base, base + settle])
    expect(latches).toEqual([])
    expect(h.episodeNotices).toEqual([])
    expect(h.clock.pending()).toEqual([])
    expectNoDestruction(h)
  })
})

describe('shared status qualification', () => {
  test.each(
    SETTINGS.flatMap(settleMs => [false, true].map<[string, number, boolean]>(stuck => [
      `settle ${settleMs}: ${stuck ? 'stuck pending latches' : 'window becomes waiting without a hold'}`, settleMs, stuck,
    ])),
  )('%s', async (_title, settleMs, stuck) => {
    const h = rig(settleMs), key = h.keys[0]!
    let reads = 0
    h.script({ statusFn: () => cannedStatusResult(stuck || reads++ === 0
      ? { state: 'pending', launch_started_at: undefined } : { state: 'waiting' }) })
    const { before, result } = await throughWindow(h, readPersonaOwnRowStatus(key, SITE), settleMs)
    if (settleMs > 0) { expectWaitingBoundary(before); expect(before.statuses).toBe(1) }
    expect(result).toMatchObject(stuck ? { kind: 'latched' } : { kind: 'state', state: 'waiting' })
    expect(h.callTimes('status', key)).toEqual([0, settleMs])
    expect(h.episodeNotices).toHaveLength(stuck ? 1 : 0)
    expectNoDestruction(h)
  })

  test.each(SETTINGS)('settle %p: a future AD retaining the launch start stays pending safely, then reports working', async settleMs => {
    const h = rig(settleMs), key = h.keys[0]!
    h.script({ statusFn: () => cannedStatusResult(h.clock.now() < settleMs
      ? { state: 'pending', launch_started_at: SAMPLE_LAUNCH_START_DEFAULT } : { state: 'working' }) })
    expect(await readPersonaOwnRowStatus(key, SITE)).toMatchObject({ kind: 'state', state: settleMs > 0 ? 'pending' : 'working' })
    expect(h.callTimes('status', key)).toEqual([0])
    await h.clock.advance(settleMs)
    expect(await readPersonaOwnRowStatus(key, SITE)).toEqual({ kind: 'state', state: 'working' })
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    expectNoDestruction(h)
  })
})

describe('b.qky status readers use one get for raw settling evidence', () => {
  const sites = ['isSessionAlive', 'reconnect', 'shared status', 'old-life status'] as const
  type StatusSite = typeof sites[number]
  const origin = AD_STATE_SETTLE_MAX_MS * 2

  function start(h: RecoveryHarness, key: string, site: StatusSite): Promise<unknown> {
    if (site === 'isSessionAlive') return _buildIsSessionAliveAdapter(() => h.config)(key)
    if (site === 'reconnect') return _buildReconnectSessionAdapter(k => personaOf(h, k), k => h.latch.isLatched(k),
      k => personaOf(h, k), { noNotice: true })(key)
    if (site === 'shared status') return readPersonaOwnRowStatus(key, SITE)
    beginApplyHold(h, key)
    return h.startOldLifeWait(personaInstanceId(key))
  }

  test.each([...sites])('%s: raw pending @0, waiting @681, working @1546 never latches before @3046', async site => {
    const scope = createDeliveryAdScope(), budgetCalls: number[] = []
    const h = rig(RESUME_SETTLE_MS, { deliveryScope: scope }), key = h.keys[0]!
    const decoyCalls = makeStubCallLog(), decoy = makeStubClient(decoyCalls)
    const latches: unknown[] = [], statusRows: ReturnType<typeof cannedStatusResult>[] = []
    unbinds.push(h.latch.addSetObserver(event => { latches.push(event) }))
    const evidenceGets: number[] = []
    h.script({ killError: errTmuxKillFailed(), statusFn: () => {
      const row = settledResumeStatus(h.clock.now() - origin, origin)
      statusRows.push(row)
      // Replacing the shared client while this read waits must not redirect
      // its confirmation or evidence get to another persona's client.
      if (statusRows.length === 1) setClientForTests(decoy as unknown as Client)
      return row
    }, getFn: () => {
      // Reconnect's upgrade inspection precedes the status under test. Keep
      // that independent preflight live so the target status owns the race.
      if (statusRows.length === 0 || statusRows.at(-1)!.state === 'working') return personaRow(h, key, { state: 'working' })
      evidenceGets.push(h.clock.now())
      return personaRow(h, key, { state: 'pending', launch_started_at: undefined,
        state_changed_at: resumeRawChangedAt(h.clock.now() - origin, origin) })
    } })
    const first = origin + RESUME_FIRST_READ_AT
    await h.clock.advanceTo(first - (site === 'old-life status' ? KILL_RETRY_SPACING_MS : 0))
    const work = scope.run(key, h.stub.client as unknown as Client, () => { budgetCalls.push(h.clock.now()) }, () => start(h, key, site))
    await h.clock.advanceTo(first)
    await h.clock.advanceTo(origin + RESUME_SETTLED_WORKING_AT - 1)
    const before = { latches: [...latches], notices: [...h.episodeNotices],
      states: statusRows.map(row => row.state), evidenceGets: [...evidenceGets] }
    await h.clock.advance(1)
    // A live old-life row correctly keeps its existing replacement hold;
    // stop that outer wait after it consumes working, before another try.
    if (site === 'old-life status') h.shutdown()
    const result = await work
    expect(before).toEqual({ latches: [], notices: [], states: ['pending', 'pending'],
      evidenceGets: [first + RESUME_SETTLE_MS] })
    expect(statusRows.map(row => row.state)).toEqual(['pending', 'pending', 'working'])
    expect(h.callTimes('status', key)).toEqual([first, first + RESUME_SETTLE_MS, origin + RESUME_SETTLED_WORKING_AT])
    expect(evidenceGets).toEqual([first + RESUME_SETTLE_MS])
    expect(decoyCalls.getCalls).toEqual([])
    expect(decoyCalls.statusCalls).toEqual([])
    // isSessionAlive has bare calls; old-life waits run outside delivery
    // scope. Both wrapped in-scope sites charge status and evidence get.
    expect(budgetCalls.filter(at => at === first + RESUME_SETTLE_MS))
      .toHaveLength(site === 'reconnect' || site === 'shared status' ? 2 : 0)
    const qualifiedCalls = h.timedCalls.slice(h.timedCalls.findIndex(call => call.verb === 'status'))
    expect(qualifiedCalls.slice(0, 4).map(call => call.verb)).toEqual(['status', 'status', 'get', 'status'])
    // Both verbs use the installed persona client and the same own id.
    expect(h.stub.calls.statusCalls.every(call => call.instance_id === personaInstanceId(key))).toBe(true)
    expect(h.stub.calls.getCalls.every(call => call.instance_id === personaInstanceId(key))).toBe(true)
    if (site === 'isSessionAlive') expect(result).toEqual({ kind: 'live' })
    else if (site === 'shared status') expect(result).toEqual({ kind: 'state', state: 'working' })
    else if (site === 'reconnect') expect(result).toBe('transient')
    else expect(h.errors.some(line => line.includes('status read before kill try 2') && line.includes('state=working'))).toBe(true)
    expect(latches).toEqual([])
    expect(h.episodeNotices).toEqual([])
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.stub.calls.sendKeysCalls).toEqual([])
    expect(h.stub.calls.spawnCalls).toEqual([])
    expect(h.stub.calls.resumeCalls).toEqual([])
  })

  test.each(sites.flatMap(site => (['old', 'absent'] as const).map(stamp => [site, stamp] as const)))(
    '%s: stuck status with %s get timestamp latches after status, status, get only', async (site, stamp) => {
      const h = rig(RESUME_SETTLE_MS), key = h.keys[0]!, sequence: string[] = []
      h.script({ killError: errTmuxKillFailed(), statusFn: () => {
        sequence.push('status')
        return cannedStatusResult({ state: 'pending', launch_started_at: undefined })
      }, getFn: () => {
        if (sequence.length === 0) return personaRow(h, key, { state: 'working' })
        sequence.push('get')
        const row = personaRow(h, key, { state: 'pending', launch_started_at: undefined,
          state_changed_at: new Date(origin).toISOString() })
        if (stamp === 'absent') Reflect.deleteProperty(row, 'state_changed_at')
        return row
      } })
      const first = origin + RESUME_FIRST_READ_AT
      await h.clock.advanceTo(first - (site === 'old-life status' ? KILL_RETRY_SPACING_MS : 0))
      const work = start(h, key, site)
      await h.clock.advanceTo(first + RESUME_SETTLE_MS)
      await work
      expect(sequence).toEqual(['status', 'status', 'get'])
      expect(h.latch.record(key)).toMatchObject({ latchCase: 'launch-start-not-recorded' })
      expect(h.episodeNotices).toHaveLength(1)
      await h.clock.advance(AD_STATE_SETTLE_MAX_MS * 2)
      expect(sequence).toEqual(['status', 'status', 'get'])
      expect(h.stub.calls.statusCalls).toHaveLength(2)
    },
  )

  test.each([...sites])('%s: settle zero keeps exactly status/status, no evidence get, then latches', async site => {
    const h = rig(0), key = h.keys[0]!, sequence: string[] = []
    h.script({ killError: errTmuxKillFailed(), statusFn: () => {
      sequence.push('status')
      return cannedStatusResult({ state: 'pending', launch_started_at: undefined })
    }, getFn: () => {
      if (sequence.length === 0) return personaRow(h, key, { state: 'working' })
      sequence.push('get')
      return personaRow(h, key, { state: 'pending', launch_started_at: undefined,
        state_changed_at: new Date(h.clock.now()).toISOString() })
    } })
    await h.clock.advanceTo(origin)
    const work = start(h, key, site)
    await h.clock.advance(site === 'old-life status' ? KILL_RETRY_SPACING_MS : 0)
    await work
    expect(sequence).toEqual(['status', 'status'])
    expect(h.stub.calls.getCalls).toHaveLength(site === 'reconnect' ? 1 : 0) // independent upgrade preflight only
    expect(h.latch.record(key)).toMatchObject({ latchCase: 'launch-start-not-recorded' })
    expect(h.episodeNotices).toHaveLength(1)
    expect(h.clock.pendingCount()).toBe(0)
    await h.clock.advance(AD_STATE_SETTLE_MAX_MS * 2)
    expect(sequence).toEqual(['status', 'status'])
  })

  const errorSites = ['isSessionAlive', 'shared status'] as const
  test.each(errorSites.flatMap(site => (['config', 'unclassified'] as const).map(kind => [site, kind] as const)))(
    '%s: evidence get %s error follows read-error policy without judging stale pending', async (site, kind) => {
      // Disable only automatic outage retry scheduling. Outage detection and
      // notices remain real, so zero pending timers identifies qualifier work.
      const h = rig(RESUME_SETTLE_MS, { triggerSink: false }), key = h.keys[0]!, sequence: string[] = []
      const error = kind === 'config' ? errConfigMalformed() : new Error('scripted evidence read failed')
      h.script({ statusFn: () => {
        sequence.push('status')
        return cannedStatusResult({ state: 'pending', launch_started_at: undefined })
      }, getFn: () => { sequence.push('get'); return error } })
      await h.clock.advanceTo(origin)
      const work = start(h, key, site)
      await h.clock.advance(RESUME_SETTLE_MS)
      const result = await work
      expect(result).toEqual(site === 'isSessionAlive' ? { kind: 'unknown' } : { kind: 'refused', error })
      expect(sequence).toEqual(['status', 'status', 'get'])
      expect([...getOutageFlags(key)]).toEqual(kind === 'config' ? ['ad-config-malformed'] : [])
      expect(h.outageNotices).toHaveLength(kind === 'config' ? 1 : 0)
      expect(h.latch.isLatched(key)).toBe(false)
      expect(h.episodeNotices).toEqual([])
      expect(h.clock.pendingCount()).toBe(0)
      expect(h.errors.filter(line => line.includes('own-row-settle:'))).toEqual([])
      await h.clock.advance(AD_STATE_SETTLE_MAX_MS * 2)
      expect(sequence).toEqual(['status', 'status', 'get'])
      expect(h.latch.isLatched(key)).toBe(false)
    },
  )

  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
  }

  test.each(sites.flatMap(site => (['confirmation status', 'evidence get'] as const).map(slow => [site, slow] as const)))(
    '%s: suspended %s resolves after X + T and still requests fresh working status', async (site, slow) => {
      const h = rig(RESUME_SETTLE_MS), key = h.keys[0]!
      const confirmation = deferred<StatusResult>(), evidence = deferred<GetResult>()
      const statusRows: StatusResult[] = [], evidenceGets: number[] = [], latches: unknown[] = []
      let evidenceSample!: GetResult
      unbinds.push(h.latch.addSetObserver(event => { latches.push(event) }))
      h.script({ killError: errTmuxKillFailed(), statusFn: () => {
        // Sample at invocation, not when the deferred call is released.
        const row = settledResumeStatus(h.clock.now() - origin, origin)
        statusRows.push(row)
        return row
      }, getFn: () => {
        if (statusRows.length === 0 || statusRows.at(-1)!.state === 'working') return personaRow(h, key, { state: 'working' })
        evidenceGets.push(h.clock.now())
        evidenceSample = personaRow(h, key, {
          state: settledResumeStatus(h.clock.now() - origin, origin).state,
          launch_started_at: undefined, state_changed_at: new Date(origin + RESUME_WORKING_AT).toISOString(),
        })
        return evidenceSample
      } })
      const status = h.stub.client.status.bind(h.stub.client), get = h.stub.client.get.bind(h.stub.client)
      h.stub.client.status = async params => {
        const sampled = await status(params)
        return slow === 'confirmation status' && statusRows.length === 2 ? confirmation.promise : sampled
      }
      h.stub.client.get = async params => {
        const sampled = await get(params)
        return slow === 'evidence get' && statusRows.length === 2 ? evidence.promise : sampled
      }
      const first = origin + RESUME_FIRST_READ_AT, confirmationAt = first + RESUME_SETTLE_MS, resolvedAt = confirmationAt + 500
      await h.clock.advanceTo(first - (site === 'old-life status' ? KILL_RETRY_SPACING_MS : 0))
      let finished = false
      const work = start(h, key, site).then(result => { finished = true; return result })
      await h.clock.advanceTo(confirmationAt)
      expect(statusRows.map(row => row.state)).toEqual(['pending', 'pending'])
      expect(finished).toBe(false)
      await h.clock.advanceTo(resolvedAt)
      expect(h.clock.now()).toBeGreaterThan(origin + RESUME_SETTLED_WORKING_AT)
      expect(finished).toBe(false) // the selected AD call is genuinely suspended across X + T
      expect(evidenceGets).toEqual(slow === 'evidence get' ? [confirmationAt] : [])
      expect(latches).toEqual([])
      expect(h.episodeNotices).toEqual([])
      expect(h.clock.pendingCount()).toBe(0)
      if (slow === 'confirmation status') confirmation.resolve(statusRows[1]!)
      else evidence.resolve(evidenceSample)
      await h.clock.flush()
      if (site === 'old-life status') h.shutdown()
      const result = await work
      expect(latches).toEqual([])
      expect(statusRows.map(row => row.state)).toEqual(['pending', 'pending', 'working'])
      expect(h.callTimes('status', key)).toEqual([first, confirmationAt, resolvedAt])
      expect(evidenceGets).toEqual([slow === 'evidence get' ? confirmationAt : resolvedAt])
      const calls = h.timedCalls.slice(h.timedCalls.findIndex(call => call.verb === 'status'),
        h.timedCalls.findIndex(call => call.verb === 'status') + 4)
      expect(calls.map(call => call.verb)).toEqual(['status', 'status', 'get', 'status'])
      if (site === 'isSessionAlive') expect(result).toEqual({ kind: 'live' })
      else if (site === 'shared status') expect(result).toEqual({ kind: 'state', state: 'working' })
      else if (site === 'reconnect') expect(result).toBe('transient')
      else expect(h.errors.some(line => line.includes('status read before kill try 2') && line.includes('state=working'))).toBe(true)
      expect(h.latch.isLatched(key)).toBe(false)
      expect(h.episodeNotices).toEqual([])
      expect(h.clock.pendingCount()).toBe(0)
      expect(h.stub.calls.sendKeysCalls).toEqual([])
      expect(h.stub.calls.spawnCalls).toEqual([])
      expect(h.stub.calls.resumeCalls).toEqual([])
    },
  )

  test.each(errorSites.flatMap(site => (['recent timestamp', 'config error'] as const).map(answer => [site, answer] as const)))(
    '%s: cancellation during pending evidence get ignores late %s with no timer or status', async (site, answer) => {
      const h = rig(RESUME_SETTLE_MS), key = h.keys[0]!, sequence: string[] = []
      const initial = deferred<StatusResult>(), evidence = deferred<GetResult>()
      const pending = cannedStatusResult({ state: 'pending', launch_started_at: undefined })
      h.stub.client.status = () => {
        sequence.push('status')
        return sequence.length === 1 ? initial.promise : Promise.resolve(pending)
      }
      h.stub.client.get = () => { sequence.push('get'); return evidence.promise }
      await h.clock.advanceTo(origin)
      let finished = false
      const work = start(h, key, site).then(result => { finished = true; return result })
      await h.clock.flush()
      expect(sequence).toEqual(['status']) // initial await is genuinely suspended
      expect(finished).toBe(false)
      initial.resolve(pending)
      await h.clock.advance(RESUME_SETTLE_MS)
      expect(sequence).toEqual(['status', 'status', 'get'])
      expect(finished).toBe(false) // evidence await is genuinely suspended
      cancelOwnRowSettles(key)
      if (answer === 'config error') evidence.reject(errConfigMalformed())
      else evidence.resolve(personaRow(h, key, { state: 'pending', launch_started_at: undefined,
        state_changed_at: new Date(h.clock.now() - 100).toISOString() }))
      await h.clock.flush()
      // Capture before advancing the clock so even an extension timer that
      // later cancels cannot hide behind the final clean state.
      const after = { finished, timers: h.clock.pendingCount(), sequence: [...sequence] }
      await h.clock.advance(AD_STATE_SETTLE_MAX_MS * 2)
      const result = await work
      expect(after).toEqual({ finished: true, timers: 0, sequence: ['status', 'status', 'get'] })
      expect(result).toEqual(site === 'isSessionAlive' ? { kind: 'unknown' } : { kind: 'skipped' })
      expect(sequence).toEqual(['status', 'status', 'get'])
      expect(h.clock.pendingCount()).toBe(0)
      expect(h.latch.isLatched(key)).toBe(false)
      expect(h.episodeNotices).toEqual([])
      expect(h.outageNotices).toEqual([])
      expect([...getOutageFlags(key)]).toEqual([])
    },
  )
})

describe('start sweep qualification barrier', () => {
  test.each(SETTINGS)('settle %p: two independent waits overlap; fresh rows keep their list positions before any cwd decision', async settleMs => {
    const h = rig(settleMs), keys = [...h.keys].reverse()
    const reads = new Map<string, number>()
    const listed = keys.map(key => cannedListRow({ state: 'pending', launch_started_at: undefined, cwd: h.home }, personaOf(h, key), h.home, 'light'))
    h.script({ listResult: { spawns: listed }, getFn: params => {
      const key = keys.find(key => personaInstanceId(key) === params.instance_id)!
      const count = reads.get(key) ?? 0
      reads.set(key, count + 1)
      return count === 0 ? { ...windowRow(h, key), cwd: h.home } : personaRow(h, key, { state: 'waiting' })
    } })
    const { before, result } = await throughWindow(h, h.startSweep(), settleMs)
    if (settleMs > 0) { expectWaitingBoundary(before); expect(before.reads).toBe(2) }
    // Cross-persona call ordering at T=0 is unconstrained; each result must
    // remain paired with its own listed id and cwd.
    expect(h.stub.calls.getCalls.map(call => call.instance_id).sort()).toEqual([...keys, ...keys].map(personaInstanceId).sort())
    for (const key of keys) expect(h.callTimes('get', key)).toEqual([0, settleMs])
    expect(h.clock.now()).toBe(settleMs)
    expect(result.leftForLatch).toBe(0)
    expect(h.episodeNotices).toEqual([])
    expectNoDestruction(h)
  })
})

describe('server direct status adapters qualify their own response', () => {
  test.each(
    SETTINGS.flatMap(settleMs => (['health', 'reconnect'] as const).flatMap(adapter => (['stuck', 'reported-in', 'launch-start'] as const).map<[string, number, 'health' | 'reconnect', 'stuck' | 'reported-in' | 'launch-start']>(final => [
      `${adapter}, settle ${settleMs}, ${final}: exactly one confirmation before status effects`, settleMs, adapter, final,
    ]))),
  )('%s', async (_title, settleMs, adapter, final) => {
    const h = rig(settleMs), key = h.keys[0]!
    let reads = 0
    h.script({ getResult: personaRow(h, key, { state: 'waiting' }),
      statusFn: () => cannedStatusResult(reads++ === 0 || final === 'stuck'
        ? { state: 'pending', launch_started_at: undefined }
        : final === 'launch-start' ? { state: 'pending', launch_started_at: SAMPLE_LAUNCH_START_DEFAULT }
        : { state: 'ask_user' }) })
    const work = adapter === 'health' ? _buildIsSessionAliveAdapter(() => h.config)(key)
      : _buildReconnectSessionAdapter(k => personaOf(h, k), k => h.latch.isLatched(k), k => personaOf(h, k), { noNotice: true })(key)
    const { before, result } = await throughWindow<Awaited<typeof work>>(h, work, settleMs)
    if (settleMs > 0) { expectWaitingBoundary(before); expect(before.statuses).toBe(1) }
    expect(h.callTimes('status', key)).toEqual([0, settleMs])
    expect(h.latch.isLatched(key)).toBe(final === 'stuck')
    expect(h.episodeNotices).toHaveLength(final === 'stuck' ? 1 : 0)
    if (adapter === 'health') expect(result).toMatchObject({ kind: final === 'stuck' ? 'unknown' : final === 'launch-start' ? 'pending' : 'live' })
    else expect(result).toBe(final === 'launch-start' ? 'pending' : 'transient')
    expectNoDestruction(h)
  })

  test.each(
    SETTINGS.flatMap(settleMs => (['health', 'reconnect'] as const).map<[string, number, 'health' | 'reconnect']>(adapter => [
      `${adapter}, settle ${settleMs}: a retained launch start needs only one status`, settleMs, adapter,
    ])),
  )('%s', async (_title, settleMs, adapter) => {
    const h = rig(settleMs), key = h.keys[0]!
    h.script({ getResult: personaRow(h, key, { state: 'waiting' }),
      statusResult: cannedStatusResult({ state: 'pending', launch_started_at: SAMPLE_LAUNCH_START_DEFAULT }) })
    const result = adapter === 'health' ? await _buildIsSessionAliveAdapter(() => h.config)(key)
      : await _buildReconnectSessionAdapter(k => personaOf(h, k), k => h.latch.isLatched(k))(key)
    if (adapter === 'health') expect(result).toMatchObject({ kind: 'pending' })
    else expect(result).toBe('pending')
    expect(h.callTimes('status', key)).toEqual([0])
    expect(h.episodeNotices).toEqual([])
    expectNoDestruction(h)
  })
})

describe('old-life kill retry status qualification', () => {
  test.each(
    SETTINGS.flatMap(settleMs => [false, true].map<[string, number, boolean]>(stuck => [
      `settle ${settleMs}, stuck ${stuck}: the status between kill tries cannot use the initial ambiguous row`, settleMs, stuck,
    ])),
  )('%s', async (_title, settleMs, stuck) => {
    const h = rig(settleMs), key = h.keys[0]!, id = personaInstanceId(key)
    beginApplyHold(h, key)
    let reads = 0
    h.script({ killError: errTmuxKillFailed(), statusFn: () => cannedStatusResult(stuck || reads++ === 0
      ? { state: 'pending', launch_started_at: undefined } : { state: 'ended' }) })
    const work = h.startOldLifeWait(id)
    await h.clock.flush()
    await h.clock.advance(KILL_RETRY_SPACING_MS)
    const { before, result } = await throughWindow(h, work, settleMs)
    if (settleMs > 0) {
      expect(before.finished).toBe(false)
      expect(before.statuses).toBe(1)
      expect(before.latched).toEqual([false, false])
      expect(before.notices).toEqual([])
      expect(before.destructive).toEqual({ kill: 1, spawn: 0, resume: 0, keys: 0, delete: 0 })
    }
    expect(h.callTimes('status', key)).toEqual([KILL_RETRY_SPACING_MS, KILL_RETRY_SPACING_MS + settleMs])
    expect(h.stub.calls.killCalls).toHaveLength(1)
    expect(h.latch.isLatched(key)).toBe(stuck)
    expect(h.oldLifeHolds.holdOf(id) !== undefined).toBe(stuck)
    expect(result).toMatchObject(stuck ? { kind: 'stopped', reason: 'latched' } : { kind: 'stopped', reason: 'hold-ended' })
    expect(h.stub.calls.sendKeysCalls).toEqual([])
    expect(h.stub.calls.spawnCalls).toEqual([])
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(h.stub.calls.deleteCalls).toEqual([])
  })
})

describe('pending-row step and unavailable retry', () => {
  test.each(
    SETTINGS.flatMap(settleMs => [false, true].map<[string, number, boolean]>(stuck => [
      `pending step, settle ${settleMs}, stuck ${stuck}: qualification precedes latch and mismatched cwd replacement`, settleMs, stuck,
    ])),
  )('%s', async (_title, settleMs, stuck) => {
    const h = rig(settleMs), key = h.keys[0]!, persona = personaOf(h, key)
    let reads = 0
    h.script({ getFn: () => stuck || reads++ === 0
      ? { ...windowRow(h, key), cwd: h.home } : personaRow(h, key, { state: 'waiting' }) })
    const { before, result } = await throughWindow(h, readAndStepPendingRow(persona), settleMs)
    if (settleMs > 0) expectWaitingBoundary(before)
    expect(result).toMatchObject(stuck ? { kind: 'latched' } : { kind: 'not-pending', state: 'waiting' })
    expect(h.sequenceRunning(key)).toBe(false)
    expect(h.episodeNotices).toHaveLength(stuck ? 1 : 0)
    expectNoDestruction(h)
  })

  test.each(
    SETTINGS.flatMap(settleMs => [false, true].map<[string, number, boolean]>(stuck => [
      `retry pending step, settle ${settleMs}, stuck ${stuck}: settling never returns terminal latched or starts replacement`, settleMs, stuck,
    ])),
  )('%s', async (_title, settleMs, stuck) => {
    const h = rig(settleMs), key = h.keys[0]!
    let reads = 0
    h.script({ getFn: () => stuck || reads++ === 0 ? windowRow(h, key) : personaRow(h, key, { state: 'waiting' }) })
    const { before, result } = await throughWindow(h, retryPendingRowStep(key, personaOf(h, key)), settleMs)
    if (settleMs > 0) expectWaitingBoundary(before)
    expect(result).toMatchObject(stuck ? { kind: 'latched' } : { kind: 'row', state: 'waiting' })
    expect(h.episodeNotices).toHaveLength(stuck ? 1 : 0)
    expectNoDestruction(h)
  })

  test.each(
    SETTINGS.flatMap(settleMs => [false, true].map<[string, number, boolean]>(stuck => [
      `controller pending-only retry, settle ${settleMs}, stuck ${stuck}: wait for its get qualification before deciding to stop`, settleMs, stuck,
    ])),
  )('%s', async (_title, settleMs, stuck) => {
    const h = rig(settleMs), key = h.keys[0]!
    h.controller.armPendingOnly(key)
    const due = h.controller.view(key)!.dueAt!
    let reads = 0
    h.script({
      // Exercise the actual pending-step get, independently of status.
      statusResult: cannedStatusResult({ state: 'pending', launch_started_at: SAMPLE_LAUNCH_START_DEFAULT }),
      getFn: () => stuck || reads++ === 0 ? windowRow(h, key) : personaRow(h, key, { state: 'waiting' }),
    })
    await h.clock.advanceTo(due)
    if (settleMs > 0) await h.clock.advance(settleMs - 1)
    const before = { latched: h.latch.isLatched(key), stops: [...h.stops], notices: [...h.episodeNotices],
      calls: h.stub.calls.getCalls.length, phase: h.controller.view(key)?.phase }
    if (settleMs > 0) await h.clock.advance(1)
    await h.settle()
    if (settleMs > 0) expect(before).toEqual({ latched: false, stops: [], notices: [], calls: 1, phase: 'running' })
    expect(h.stops).toEqual([{ key, reason: stuck ? UNAVAILABLE_RETRY_STOP_LATCHED : UNAVAILABLE_RETRY_STOP_ROW_LIVE }])
    expect(h.latch.isLatched(key)).toBe(stuck)
    expect(h.episodeNotices).toHaveLength(stuck ? 1 : 0)
    expect(h.callTimes('get', key)).toEqual([due, due + settleMs])
    expect(h.sequenceRunning(key)).toBe(false)
    expectNoDestruction(h)
  })
})

/** Compose the existing engine harness with production latch routing, as
 * main's onRow does; the engine uses its own isolated stub client. */
async function deliveryRig(h: RecoveryHarness, isHeld = (key: string) => h.latch.isLatched(key)) {
  const key = h.keys[0]!
  const e = await makeEngineHarness({ keys: [key], clock: h.clock,
    isHeld, onRow: applyDeliveryOwnRowRead })
  engines.push(e)
  setDeliveryLifecycle(e.lifecycle)
  const row = e.p(key).row
  e.p(key).row = { ...personaRow(h, key, { state: 'waiting' }), session_id: row.session_id,
    jsonl_path: row.jsonl_path, transcript_status: 'present', labels: { ...personaRow(h, key).labels, tag_prompt: '1' } }
  return e
}

describe('delivery get and the normal resume sequence (P0)', () => {
  test.each(
    SETTINGS.flatMap(settleMs => SHAPES.map<[string, number, WindowShape]>(shape => [
      `delivery, settle ${settleMs}, ${shape}: no hold and queued message delivers after report-in`, settleMs, shape,
    ])),
  )('%s', async (_title, settleMs, shape) => {
    const h = rig(settleMs), key = h.keys[0]!, e = await deliveryRig(h)
    const waiting = e.p(key).row
    let reads = 0
    e.p(key).getHook = () => { e.p(key).row = reads++ === 0 || h.clock.now() < settleMs ? { ...waiting, ...windowRow(h, key, shape), jsonl_path: waiting.jsonl_path } : waiting }
    await e.accept('settle regression', key)
    const work = e.tick(key)
    await h.clock.flush()
    await h.clock.advance(Math.max(0, settleMs - 1))
    const before = { latched: h.latch.isLatched(key), notices: [...h.episodeNotices], reads: e.calls.filter(c => c.verb === 'get').length }
    if (settleMs > 0) await h.clock.advance(1)
    await work
    expect(before.latched).toBe(false)
    expect(before.notices).toEqual([])
    if (shape === 'no launch start') {
      if (settleMs > 0) expect(before.reads).toBe(1)
      expect(e.calls.filter(c => c.verb === 'get').slice(0, 2).map(c => c.at)).toEqual([0, settleMs])
    }
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    await e.until(() => e.queue.openCount(key) === 0, 15000)
    expect(e.events.filter(event => event.type === 'item-delivered').map(event => event.key)).toEqual([key])
    expect(e.errors).toEqual([])
    expectNoDestruction(h)
  })

  test.each(
    SETTINGS.flatMap(settleMs => SHAPES.map<[string, number, WindowShape]>(shape => [
      `resume → pending-only arm → delivery get, settle ${settleMs}, ${shape}: no human hold`, settleMs, shape,
    ])),
  )('%s', async (_title, settleMs, shape) => {
    const h = rig(settleMs, { resumeEnabled: true }), key = h.keys[0]!
    let resumed = false
    h.script({
      spawnError: errInstanceIdCollision(),
      getFn: () => personaRow(h, key, { state: resumed ? 'pending' : 'ended', launch_started_at: resumed ? SAMPLE_LAUNCH_START_DEFAULT : undefined }),
      resumeFn: () => { resumed = true; return { instance_id: personaInstanceId(key) } },
    })
    recordFailure(key)
    expect(await launchSession(key, h.config)).toBe('resumed-unreported')
    expect(h.stub.calls.resumeCalls).toHaveLength(1)
    expect(h.controller.view(key)).toMatchObject({ mode: 'pending-only' })
    h.setConnected(key, true)
    const e = await deliveryRig(h), waiting = e.p(key).row
    const start = h.clock.now()
    let reads = 0
    e.p(key).getHook = () => { e.p(key).row = reads++ === 0 || h.clock.now() < start + settleMs
      ? { ...waiting, ...windowRow(h, key, shape), jsonl_path: waiting.jsonl_path } : waiting }
    await e.accept('queued during resume', key)
    const work = e.tick(key)
    await h.clock.flush()
    await h.clock.advance(settleMs)
    await work
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices).toEqual([])
    await e.until(() => e.queue.openCount(key) === 0, 15000)
    expect(getFailureCount(key)).toBe(0)
    // A later terminal read must not count this successfully reported-in
    // resume as having ended before reporting in.
    h.script({ getFn: () => personaRow(h, key, { state: 'ended' }) })
    await readPersonaOwnRow(key, SITE)
    expect(getFailureCount(key)).toBe(0)
    expect(h.errors.filter(line => line.includes('ended before reporting in'))).toEqual([])
    expect(h.errors).not.toContain(resumedLaunchFailedLine(key))
    expect(h.stops.filter(stop => stop.reason.includes('latched'))).toEqual([])
    expect(e.events.filter(event => event.type === 'item-delivered').map(event => event.key)).toEqual([key])
    expect(h.stub.calls.killCalls).toEqual([])
    expect(h.stub.calls.spawnCalls).toHaveLength(1)
    expect(h.stub.calls.spawnCalls[0]?.reuse_finished).not.toBe(true)
  })

  test.each(SETTINGS)('delivery settle %p: a truly stuck row still latches after the qualification boundary', async settleMs => {
    const h = rig(settleMs), key = h.keys[0]!, e = await deliveryRig(h)
    e.p(key).row = { ...e.p(key).row, state: 'pending', launch_started_at: undefined }
    await e.accept('held until repaired', key)
    const work = e.tick(key)
    await h.clock.flush()
    if (settleMs > 0) await h.clock.advance(settleMs - 1)
    const latchedBefore = h.latch.isLatched(key)
    if (settleMs > 0) await h.clock.advance(1)
    await work
    if (settleMs > 0) expect(latchedBefore).toBe(false)
    expect(h.latch.isLatched(key)).toBe(true)
    expect(h.episodeNotices).toHaveLength(1)
    expect(e.calls.filter(call => call.verb === 'get').map(call => call.at)).toEqual([0, settleMs])
    expect(e.keyCalls(key)).toEqual([])
    expect(e.queue.openCount(key)).toBe(1)
  })
})

const REPORTED_STATES = ['waiting', 'working', 'ask_user', 'check_permission'] as const
const OBSERVERS = ['shared get', 'shared status', 'health status adapter', 'delivery callback'] as const
type Observer = typeof OBSERVERS[number]

async function observe(h: RecoveryHarness, key: string, via: Observer, state: typeof REPORTED_STATES[number]) {
  if (via === 'shared get') return readPersonaOwnRow(key, SITE)
  if (via === 'shared status') return readPersonaOwnRowStatus(key, SITE)
  if (via === 'health status adapter') return _buildIsSessionAliveAdapter(() => h.config)(key)
  return applyDeliveryOwnRowRead(key, personaRow(h, key, { state }))
}

function handoffs(h: RecoveryHarness, key: string): string[] {
  const persona = personaOf(h, key)
  return h.errors.filter(line => line.startsWith(latchClearRetryAtOnceLineHead(renderPersonaRef(persona.name, key))))
}

function seedHold(h: RecoveryHarness, key: string): void {
  h.latchSet.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
}

function coveredDelivery(e: EngineHarness, key: string) {
  const calls = makeStubCallLog()
  const terminal = cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'exact_intake', wait: null,
    instance_id: personaInstanceId(key), session_id: e.p(key).row.session_id })
  const client = makeStubClient({ ...calls, sendKeysResult: terminal, getDeliveryResult: cannedDeliveryLookup(terminal) })
  e.client(key).sendKeys = client.sendKeys.bind(client)
  e.client(key).getDelivery = client.getDelivery.bind(client)
  e.p(key).row = { ...e.p(key).row, busy_send: 'covered' }
  return calls
}

describe('ordinary reported-in observations clear an existing hold (P0)', () => {
  test.each(
    SETTINGS.flatMap(settleMs => REPORTED_STATES.flatMap(state => OBSERVERS.map<[string, number, typeof REPORTED_STATES[number], Observer]>(via => [
      `settle ${settleMs}, ${via} reads ${state}: clear now, one automatic handoff, no failure-count reset`, settleMs, state, via,
    ]))),
  )('%s', async (_title, settleMs, state, via) => {
    const h = rig(settleMs, { latchRecheck: true }), key = h.keys[0]!, e = await deliveryRig(h)
    h.setConnected(key, true)
    recordFailure(key); recordFailure(key)
    e.p(key).row = { ...e.p(key).row, state }
    // Working can accept input only through the already-supported covered
    // transport; prompt states prove clearance separately from delivery.
    const covered = state === 'working' ? coveredDelivery(e, key) : undefined
    await e.accept('queued before the observation', key)
    seedHold(h, key)
    await e.tick(key)
    expect(e.keyCalls(key)).toEqual([])
    expect(h.latchRecheck.nextDueAt()).toBe(LATCH_RECHECK_INTERVAL_MS)
    h.script({ getResult: personaRow(h, key, { state }), statusResult: cannedStatusResult({ state }) })

    await observe(h, key, via, state)
    await h.clock.flush()
    await h.settle()

    expect(h.clock.now()).toBe(0)
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.latchRecheck.isArmed(key)).toBe(false)
    expect(h.episodeNotices.filter(notice => notice.text.startsWith(HOLD_RECOVERY_HEAD))).toHaveLength(1)
    expect(handoffs(h, key)).toHaveLength(1)
    expect(getFailureCount(key)).toBe(2)
    if (state === 'ask_user' || state === 'check_permission') {
      await e.advance(2000)
      expect(e.keyCalls(key)).toEqual([])
      expect(e.queue.openCount(key)).toBe(1)
    } else {
      // Only the retained engine timer progresses this accepted work:
      // there is no new acceptance, wake, or Slack event after clearance.
      await e.until(() => e.queue.openCount(key) === 0, 15000)
      expect(e.events.filter(event => event.type === 'item-delivered').map(event => event.key)).toEqual([key])
      if (covered) {
        expect(covered.sendKeysCalls).toHaveLength(1)
        expect(covered.sendKeysCalls[0]?.delivery_request_id).toBeDefined()
        expect(e.keyCalls(key)).toEqual([])
        expect(e.records(key).some(record => record.kind === 'delivered')).toBe(true)
      } else expect(e.textCalls(key)).toHaveLength(1)
    }
    await observe(h, key, via, state)
    await h.settle()
    expect(h.episodeNotices.filter(notice => notice.text.startsWith(HOLD_RECOVERY_HEAD))).toHaveLength(1)
    expect(handoffs(h, key)).toHaveLength(1)
    expect(getFailureCount(key)).toBe(2)
    expect(h.stub.calls.killCalls).toEqual([])
    expect(h.stub.calls.spawnCalls).toEqual([])
    expect(h.stub.calls.resumeCalls).toEqual([])
  })

  test.each(SETTINGS)('settle %p: an already-issued delivery get clears a hold set while its answer was outstanding', async settleMs => {
    const h = rig(settleMs, { latchRecheck: true }), key = h.keys[0]!, e = await deliveryRig(h)
    h.setConnected(key, true)
    recordFailure(key)
    const covered = coveredDelivery(e, key)
    e.p(key).row = { ...e.p(key).row, state: 'working' }
    h.script({ getResult: personaRow(h, key, { state: 'working' }), statusResult: cannedStatusResult({ state: 'working' }) })
    let seeded = false
    e.p(key).getHook = () => { if (!seeded) { seeded = true; seedHold(h, key) } }
    await e.accept('in-flight get', key)
    await e.tick(key)
    await h.settle()
    expect(seeded).toBe(true)
    expect(h.latch.isLatched(key)).toBe(false)
    expect(h.episodeNotices.filter(notice => notice.text.startsWith(HOLD_RECOVERY_HEAD))).toHaveLength(1)
    expect(handoffs(h, key)).toHaveLength(1)
    expect(getFailureCount(key)).toBe(1)
    await e.until(() => e.queue.openCount(key) === 0, 15000)
    expect(covered.sendKeysCalls).toHaveLength(1)
    expect(e.keyCalls(key)).toEqual([])
  })

  test.each(SETTINGS)('settle %p: a delivery get never clears a hold first set after its answer arrived, before its row callback', async settleMs => {
    const h = rig(settleMs, { latchRecheck: true }), key = h.keys[0]!, e = await deliveryRig(h)
    h.setConnected(key, true)
    recordFailure(key)
    const covered = coveredDelivery(e, key)
    e.p(key).row = { ...e.p(key).row, state: 'working' }
    h.script({ getResult: personaRow(h, key, { state: 'working' }), statusResult: cannedStatusResult({ state: 'working' }) })
    // The engine's own lifecycle observation runs after the answer and its
    // custody bookkeeping, before onRow: a hold begun there is newer than it.
    const life = e.lifecycle, observeRow = life.observeRow.bind(life)
    let seeded = false
    life.observeRow = (k, row) => { if (!seeded) { seeded = true; seedHold(h, key) } observeRow(k, row) }
    await e.accept('answer predates the hold', key)
    await e.tick(key)
    await h.settle()
    expect(seeded).toBe(true)
    expect(h.latch.isLatched(key)).toBe(true)
    expect(h.episodeNotices.filter(notice => notice.text.startsWith(HOLD_RECOVERY_HEAD))).toHaveLength(0)
    expect(handoffs(h, key)).toHaveLength(0)
    expect(covered.sendKeysCalls).toHaveLength(0)
    expect(e.queue.openCount(key)).toBe(1)
    // A reading that postdates the hold still clears it and delivers.
    await observe(h, key, 'shared get', 'working')
    await h.clock.flush()
    await h.settle()
    expect(h.latch.isLatched(key)).toBe(false)
    expect(handoffs(h, key)).toHaveLength(1)
    await e.until(() => e.queue.openCount(key) === 0, 15000)
    expect(covered.sendKeysCalls).toHaveLength(1)
    expect(getFailureCount(key)).toBe(1)
  })
})

describe('observation-clear boundaries', () => {
  test.each(
    SETTINGS.flatMap(settleMs => SHAPES.map<[string, number, WindowShape]>(shape => [
      `settle ${settleMs}, still pending ${shape}: keep the seeded hold`, settleMs, shape,
    ])),
  )('%s', async (_title, settleMs, shape) => {
    const h = rig(settleMs, { latchRecheck: true }), key = h.keys[0]!
    seedHold(h, key)
    const record = h.latch.record(key)
    h.script({ getResult: windowRow(h, key, shape) })
    await throughWindow(h, readPersonaOwnRow(key, SITE), shape === 'no launch start' ? settleMs : 0)
    expect(h.latch.record(key)).toEqual(record)
    expect(h.episodeNotices).toHaveLength(1)
    expect(handoffs(h, key)).toEqual([])
    expectNoDestruction(h)
  })

  test.each(
    SETTINGS.flatMap(settleMs => (['shared get', 'shared status'] as const).map<[string, number, 'shared get' | 'shared status']>(via => [
      `settle ${settleMs}, ${via} fails: keep the hold`, settleMs, via,
    ])),
  )('%s', async (_title, settleMs, via) => {
    const h = rig(settleMs, { latchRecheck: true }), key = h.keys[0]!, error = new Error('scripted observation failure')
    seedHold(h, key)
    const record = h.latch.record(key)
    h.script({ getError: error, statusError: error })
    await observe(h, key, via, 'working')
    expect(h.latch.record(key)).toEqual(record)
    expect(h.episodeNotices).toHaveLength(1)
    expect(handoffs(h, key)).toEqual([])
    expectNoDestruction(h)
  })

  test.each(SETTINGS)('settle %p: working full row with provenance conflict relatches without a recovery notice', async settleMs => {
    const h = rig(settleMs, { latchRecheck: true }), key = h.keys[0]!
    seedHold(h, key)
    h.script({ getResult: personaRow(h, key, { state: 'working', liveness_note: provenanceNote }) })
    await readPersonaOwnRow(key, SITE)
    expect(h.latch.record(key)).toMatchObject({ latchCase: 'conflicting-labels' })
    expect(h.episodeNotices.filter(notice => notice.text.startsWith(HOLD_RECOVERY_HEAD))).toEqual([])
    expect(handoffs(h, key)).toEqual([])
    expectNoDestruction(h)
  })

  test.each(
    SETTINGS.flatMap(settleMs => ([LATCH_CASE_NOT_THIS_LAUNCH, LATCH_CASE_UNUSABLE_RECORDED_NAME] as const).map<[string, number, typeof LATCH_CASE_NOT_THIS_LAUNCH | typeof LATCH_CASE_UNUSABLE_RECORDED_NAME]>(latchCase => [
      `settle ${settleMs}: reported-in observation cannot clear ${latchCase}`, settleMs, latchCase,
    ])),
  )('%s', async (_title, settleMs, latchCase) => {
    const h = rig(settleMs, { latchRecheck: true }), key = h.keys[0]!
    h.latchSet.set(key, { latchCase, refusedOperation: REFUSED_OPERATION_NONE, rowState: latchRowStateRead('pending') })
    const record = h.latch.record(key)
    h.script({ getResult: personaRow(h, key, { state: 'working' }), statusResult: cannedStatusResult({ state: 'working' }) })
    await readPersonaOwnRow(key, SITE)
    await readPersonaOwnRowStatus(key, SITE)
    expect(h.latch.record(key)).toEqual(record)
    expect(handoffs(h, key)).toEqual([])
    expect(h.episodeNotices.filter(notice => notice.text.startsWith(HOLD_RECOVERY_HEAD))).toEqual([])
    expectNoDestruction(h)
  })
})

/** Rebuild the production composition with its wake callback, which the
 * general recovery harness deliberately leaves to callers. */
function wakeWiring(h: RecoveryHarness, wake: (key: string) => void) {
  const latch = createConflictLatch({ log: line => h.errors.push(line) })
  setConflictLatch(latch)
  unbinds.push(bindConflictNotice(latch, h.episodes))
  const recheck = buildLatchRecheck({ latch, clock: h.clock, serialize: h.serializer.run,
    appliedConfig: () => h.config, log: line => h.errors.push(line), episodes: h.episodes,
    wakeDelivery: wake })
  rechecks.push(recheck)
  return { latch, recheck }
}

describe('observation-clear delivery wake wiring', () => {
  test.each(
    SETTINGS.flatMap(settleMs => (['working', 'waiting'] as const).map<[string, number, 'working' | 'waiting']>(state => [
      `settle ${settleMs}, ordinary ${state}: the wake immediately re-polls the retained Held pair without another send or turn`, settleMs, state,
    ])),
  )('%s', async (_title, settleMs, state) => {
    const h = rig(settleMs), key = h.keys[0]!, wakes: string[] = []
    let e!: EngineHarness
    const { latch } = wakeWiring(h, k => { wakes.push(k); e.engine.wake(k) })
    e = await deliveryRig(h, k => latch.isLatched(k))
    h.setConnected(key, true)
    const calls = makeStubCallLog()
    const identity = { instance_id: personaInstanceId(key), session_id: e.p(key).row.session_id }
    let answer = cannedBusyResult({ ...identity, class: 'held', final: false, reason: 'custody_retained',
      wait: { reason: 'launch_ended', since: '' }, launch_token: null })
    const client = makeStubClient({ ...calls, sendKeysFn: () => answer,
      getDeliveryFn: () => cannedDeliveryLookup(answer) })
    e.client(key).sendKeys = client.sendKeys.bind(client)
    e.client(key).getDelivery = client.getDelivery.bind(client)
    e.p(key).row = { ...e.p(key).row, busy_send: 'covered', state }
    await e.accept('already Held in AD before the observation', key)
    await e.tick(key)
    expect(calls.sendKeysCalls).toHaveLength(1)
    expect(e.queue.openCount(key)).toBe(1)
    const intent = e.records(key).find(record => record.kind === 'submitted')!
    if (intent.kind !== 'submitted') throw new Error('missing submitted pair')
    latch.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
    // The ordinary Held lookup interval elapses while CSCB is held. Its
    // later timer remains armed; the observation's wake must replace it.
    await h.clock.advance(COVERED_DELIVERY_POLL_MS)
    expect(calls.getDeliveryCalls).toEqual([])
    expect(e.events.filter(event => event.type === 'item-delivered')).toEqual([])
    answer = cannedBusyResult({ ...identity, class: 'delivered_confirmed', final: true,
      reason: 'exact_intake', wait: null, launch_token: 'resumed-held-launch' })
    h.script({ getResult: personaRow(h, key, { state }), statusResult: cannedStatusResult({ state }) })
    await readPersonaOwnRow(key, SITE)
    await h.serializer.run(key, () => {})
    await h.clock.flush()
    expect(latch.isLatched(key)).toBe(false)
    expect(wakes).toEqual([key])
    const clearAt = h.clock.now()
    expect(calls.getDeliveryCalls).toEqual([])
    // No explicit tick, clock-to-two-minutes, new intake or turn end.
    await h.clock.advance(1)
    expect(calls.getDeliveryCalls).toEqual([{ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }])
    expect(e.queue.openCount(key)).toBe(0)
    expect(e.events.filter(event => event.type === 'item-delivered')).toMatchObject([{ key, at: clearAt + 1 }])
    expect(calls.sendKeysCalls).toHaveLength(1)
    expect(e.keyCalls(key)).toEqual([])
    expect(e.records(key).filter(record => record.kind === 'submitted')).toHaveLength(1)
    expect(e.records(key).find(record => record.kind === 'delivered')).toMatchObject({ ad: { launch_token: 'resumed-held-launch' } })
    expectNoDestruction(h)
    assertNoLeak(calls)
  })

  test.each(SETTINGS)('settle %p: wake once after the serialized handoff releases its active hold, with no retained delivery timer', async settleMs => {
    const h = rig(settleMs), key = h.keys[0]!, wakes: Array<{ key: string; active: boolean }> = []
    let engine: EngineHarness | undefined
    const { latch } = wakeWiring(h, k => { wakes.push({ key: k, active: isRestartPendingOrActive(k) }); engine!.engine.wake(k) })
    engine = await deliveryRig(h, k => latch.isLatched(k))
    const e = engine
    h.setConnected(key, true)
    recordFailure(key); recordFailure(key)
    await e.accept('retained work needs the clear wake', key)
    // Drop the engine's poll timer while retaining the durable queued item.
    await e.engine.forget(key)
    latch.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
    h.script({ getResult: personaRow(h, key, { state: 'waiting' }), statusResult: cannedStatusResult({ state: 'waiting' }) })
    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    const occupied = h.serializer.run(key, () => barrier)
    try {
      await readPersonaOwnRow(key, SITE)
      await h.clock.flush()
      expect(latch.isLatched(key)).toBe(false)
      expect(isRestartPendingOrActive(key)).toBe(true)
      expect(wakes).toEqual([])
      expect(e.queue.openCount(key)).toBe(1)
      expect(e.keyCalls(key)).toEqual([])
    } finally { release(); await occupied }
    await h.settle()
    await h.clock.flush()
    expect(wakes).toEqual([{ key, active: false }])
    expect(getFailureCount(key)).toBe(2)
    // Advance the clock only: unlike e.until/e.advance, this cannot tick
    // the engine manually and therefore requires the wired wake to work.
    await h.clock.advance(1)
    await h.clock.advance(5000)
    expect(e.queue.openCount(key)).toBe(0)
    expect(e.events.filter(event => event.type === 'item-delivered').map(event => event.key)).toEqual([key])
    expect(e.textCalls(key)).toHaveLength(1)
    expect(h.episodeNotices.filter(notice => notice.text.startsWith(HOLD_RECOVERY_HEAD))).toHaveLength(1)
    expect(handoffs(h, key)).toHaveLength(1)
    await readPersonaOwnRow(key, SITE)
    await h.settle()
    expect(wakes).toEqual([{ key, active: false }])
    expectNoDestruction(h)
  })

  test('stopAll removes the observation callback and wake; stopping an old composition preserves its replacement', async () => {
    const h = rig(0), key = h.keys[0]!, oldWakes: string[] = [], newWakes: string[] = []
    h.setConnected(key, true)
    h.script({ getResult: personaRow(h, key, { state: 'working' }) })
    const old = wakeWiring(h, k => oldWakes.push(k))
    old.recheck.stopAll()
    old.latch.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
    await readPersonaOwnRow(key, SITE)
    await h.settle()
    expect(old.latch.isLatched(key)).toBe(true)
    expect(oldWakes).toEqual([])
    const fresh = wakeWiring(h, k => newWakes.push(k))
    old.recheck.stopAll()
    fresh.latch.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
    await readPersonaOwnRow(key, SITE)
    await h.settle()
    await h.serializer.run(key, () => {})
    await h.clock.flush()
    expect(fresh.latch.isLatched(key)).toBe(false)
    expect(newWakes).toEqual([key])
    expect(oldWakes).toEqual([])
    expectNoDestruction(h)
  })
})
