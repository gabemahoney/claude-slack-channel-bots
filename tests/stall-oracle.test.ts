/** SR-14.1 / SR-16 standing oracle. A new path that can stall delivery MUST
 * join STALL_PATHS below (or have an explicit coverage exclusion in review).
 * Real engine, journal, reporter, episodes and notifier; only AD/Slack stubbed. */
import { afterEach, expect, test } from 'bun:test'
import { DELIVERY_ROW_POLL_MS, DELIVERY_STUCK_AFTER_MS, RECEIPT_WAIT_MS, RETYPE_BACKOFF_MS, NOT_NOW_RETRY_MS } from '../src/delivery-constants.ts'
import { buildDeliveryStuckNotice, buildMessagesWaitingNotice, buildMessageNotTakenInNotice, deliveryStuckRemedy } from '../src/delivery-notices.ts'
import { buildCoveredDeliveryBlockedNotice, COVERED_DELIVERY_POLL_MS } from '../src/covered-delivery.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
import { buildAdDeliveryUnconfirmedNotice } from '../src/ad-input-notices.ts'
import { makeStallOracleHarness, type StallOracleHarness } from './test-helpers/stall-oracle.ts'
import { callCounts, expectPrivateResume, expectResumeHeld, makeRecoveryHarness, personaRow, RESUME_REFUSALS, type RecoveryHarness } from './test-helpers/recovery-harness.ts'
import { DEFAULT_ACK_REACTION, DEFAULT_QUEUED_ACK_REACTION } from '../src/config.ts'
import { _resetAckTracker } from '../src/ack-tracker.ts'
import { makeQueuedAckHarness } from './test-helpers/queued-ack.ts'
import { errInstanceIdCollision, resumeRefusal, stubCallCount, cannedBusyResult, cannedDeliveryLookup, cannedPermissionRequest, errCantSend, errDialogMaybeOpen, errPaneChanged, errRelayFallenBack, errSendKeysWhileRelayed, errSubmissionUnconfirmed, makeStubCallLog, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { deliveredRecord, fixedRecord, sentRecord, slackInput } from './test-helpers/delivery-queue.ts'
import { assertNoLeak, LEAK_SENTINEL, sentinelInMessage, writtenFile } from './test-helpers/credentials.ts'
import type { DeliveryClient, DeliveryReason } from '../src/delivery-engine.ts'
import type { QueueItem, SubmittedRecord } from '../src/delivery-queue.ts'
import { unresolvedInputBlocks } from '../src/ad-input-custody.ts'

/** Backstop per-test timeout for the STALL_PATHS matrix (docs/testing-guide.md,
 * Framework: a named constant sized to the measured cost with margin). Each case
 * is CPU-bound, not waiting: about 85 min of virtual time fires about 5,100
 * production-cadence engine polls over a head journal that grows to 168 records
 * in the retrying modes. Measured cost: 2.1–3.9 s per case in the job
 * scheduler's 4-CPU containers, 2.2–2.4 s on an idle dev box (b.c22), which
 * leaves too little headroom under Bun's 5 s default. 20 s is about 5× the worst
 * tail. No case's own work can hang: every advance and `until` has a finite
 * virtual bound, and the only real waits are the queue's own fsync/rename, so
 * only a stuck host filesystem could stall one, which this timeout then fails. */
const STALL_ORACLE_CASE_TIMEOUT_MS = 20_000

const runs: StallOracleHarness[] = []
const recoveries: RecoveryHarness[] = []
/** Harnesses whose case has ended. Bun doesn't cancel a timed-out body, so
 * advance() parks a body whose harness afterEach already cleaned up, instead of
 * letting it keep firing timers into the next case. Parking on a promise that
 * never settles (and holds no timer) stops the body without the unhandled error
 * a throw would raise between tests; Bun has already failed the timed-out case.
 * A live case never reaches it: harnesses end only in afterEach. */
const ended = new WeakSet<StallOracleHarness>()
afterEach(async () => {
  try {
    for (const r of runs.splice(0).reverse()) { ended.add(r); await r.cleanup() }
  } finally { for (const h of recoveries.splice(0)) h.cleanup() }
})
const parked = () => new Promise<never>(() => {})

test.each([0, 120, 360])('b.a4n grace %ss keeps Head/Stall arbitration and reporting adds no AD reads', async seconds => {
  const r = await makeStallOracleHarness({}, { messagesWaitingGracePeriod: seconds }); runs.push(r)
  r.e.p().row.state = 'ended'; r.e.p().connected = false
  await r.e.accept('private grace oracle original'); await r.e.tick(); await r.n.flush()
  const start = r.clock.now(), before = r.e.calls.length
  r.e.engine.reportingStatus('alpha')
  expect(r.e.calls.length).toBe(before)
  const waiting = () => r.posts().filter(p => p.text.includes('*Messages waiting*'))
  const stuck = () => r.posts().filter(p => p.text.includes('*Delivery stuck*'))
  expect(waiting()).toHaveLength(seconds === 0 ? 1 : 0)
  if (seconds > 0) {
    await advance(r, seconds * 1000 - 1)
    expect(waiting()).toEqual([])
    expect(stuck()).toHaveLength(seconds > 300 ? 1 : 0)
    await advance(r, 1)
    expect(waiting()).toHaveLength(1)
  }
  await advance(r, 2 * DELIVERY_STUCK_AFTER_MS)
  expect(waiting()).toHaveLength(1)
  expect(stuck()).toHaveLength(seconds > 300 ? 1 : 0)
  expect(r.clock.now()).toBeGreaterThan(start)
  expect(JSON.stringify(r.posts())).not.toContain('private grace oracle original')
})

test('b.a4n a server restart gives an old recovered down item a fresh full grace', async () => {
  const r = await makeStallOracleHarness(); runs.push(r)
  r.e.p().row.state = 'ended'; r.e.p().connected = false
  await r.e.accept('private recovered grace item'); await r.e.tick()
  await advance(r, 100_000)
  await r.restart()
  await advance(r, 119_999)
  expect(r.posts().filter(p => p.text.includes('*Messages waiting*'))).toEqual([])
  await advance(r, 1)
  expect(r.posts().filter(p => p.text.includes('*Messages waiting*'))).toHaveLength(1)
})

/** Fire every production timer on the shared clock, without adding the engine
 * harness's manual half-poll ticks. The 30-minute horizons retain every actual
 * engine poll, backoff and reporting deadline at their production cadence. */
async function advance(r: StallOracleHarness, ms: number) {
  if (ended.has(r)) return parked()
  await r.clock.advance(ms)
  if (ended.has(r)) return parked()
  await r.n.flush()
}

type Path = {
  name: string; mode: string; covered: boolean; wait?: string
  reason: DeliveryReason; detail?: 'prepare' | 'receipt-only' | 'gate'; error?: 'Error'
  immediate?: 'legacy' | 'blocked' | 'messages-waiting' | 'custody'
  durableReplay?: boolean; successor?: boolean
  refusal?: (typeof RESUME_REFUSALS)[number][0]
}
// Assertions stay collectable before DeliveryReason gains the two new tokens.
const RELAY_PATHS: Path[] = ['relay-held', 'relay-fallen-back'].map(mode => ({ name: `b.x8y Typed ${mode}`, mode, covered: false, reason: mode as DeliveryReason }))
const STALL_PATHS: Path[] = [
  ...RELAY_PATHS,
  ...RESUME_REFUSALS.flatMap(([refusal]) => [false, true].map(covered => ({
    name: `resume preparation ${refusal} (${covered ? 'Busy Send' : 'Typed'})`, mode: 'resume-refused',
    covered, refusal, reason: 'held' as const, immediate: 'messages-waiting' as const,
  }))),
  { name: '1a/C10 legacy-same-session', mode: 'legacy', covered: true, reason: 'held', immediate: 'legacy', durableReplay: true },
  { name: '1b retained-ad-input', mode: 'retained', covered: true, reason: 'held', detail: 'receipt-only', immediate: 'legacy', durableReplay: true },
  ...['relay-off', 'unmarked', 'mcp', 'input-held'].map(mode => ({ name: `1c/C9 ${mode}`, mode, covered: true, reason: 'covered-held' as const })),
  { name: '1d/C11 no-caller-uuid', mode: 'no-uuid', covered: true, reason: 'held' },
  { name: '1d/E17 caller-uuid-throws hostile Error', mode: 'uuid-throws', covered: true, reason: 'state', error: 'Error' },
  { name: '1e/C1 durable covered block only', mode: 'durable', covered: true, reason: 'held', immediate: 'blocked', durableReplay: true },
  { name: '1e/C1 durable covered block with successor', mode: 'durable', covered: true, reason: 'held', immediate: 'blocked', durableReplay: true, successor: true },
  ...['turn_running', 'readiness_unknown', 'handover_in_progress', 'awaiting_proof', 'input_unresolved', 'earlier_message', 'route_unavailable', 'dialog', 'compaction', 'agent_starting', 'launch_ended'].map(wait => ({
    name: `1f/E9/C5 ${wait}`, mode: 'ad-wait', covered: true, wait, reason: 'covered-held' as const,
  })),
  ...[false, true].flatMap(covered => [
    { name: `E1 local hold (${covered ? 'Busy Send' : 'Typed'})`, mode: 'local-hold', covered, reason: 'held' as const },
    { name: `E1 not up (${covered ? 'Busy Send' : 'Typed'})`, mode: 'not-up', covered, reason: 'held' as const },
    { name: `E2 unwritable (${covered ? 'Busy Send' : 'Typed'})`, mode: 'unwritable', covered, reason: 'queue-unwritable' as const },
    { name: `E1 Messages waiting (${covered ? 'Busy Send' : 'Typed'})`, mode: 'latched', covered, reason: 'held' as const, immediate: 'messages-waiting' as const },
    { name: `E3/E6 onRow hold (${covered ? 'Busy Send' : 'Typed'})`, mode: 'on-row', covered, reason: 'held' as const },
    { name: `E4 marker (${covered ? 'Busy Send' : 'Typed'})`, mode: 'marker', covered, reason: 'marker' as const },
    { name: `E7 prepareHead false (${covered ? 'Busy Send' : 'Typed'})`, mode: 'prepare', covered, reason: 'state' as const, detail: 'prepare' as const },
    { name: `E5/E17 get throws (${covered ? 'Busy Send' : 'Typed'})`, mode: 'read-error', covered, reason: 'state' as const, error: 'Error' as const },
  ]),
  { name: 'E10 receipt-only observe false (legacy notice first)', mode: 'receipt-only', covered: true, reason: 'held', detail: 'receipt-only', immediate: 'legacy', durableReplay: true },
  { name: 'E11/E12 saved input uncertainty', mode: 'uncertain', covered: false, reason: 'held', immediate: 'custody' },
  { name: 'E13 dialog hold', mode: 'dialog-hold', covered: false, reason: 'dialog-hold' },
  { name: 'E13 not-now refusals', mode: 'not-now', covered: false, reason: 'not-now' },
  { name: 'E14 receipt during working', mode: 'receipt', covered: false, reason: 'receipt' },
  { name: 'E14 transcript unreadable', mode: 'transcript-unreadable', covered: false, reason: 'transcript-unreadable' },
  { name: 'E16 held reconnect gate', mode: 'gate', covered: false, reason: 'state', detail: 'gate' },
  ...['relay-off', 'mcp', 'state', 'input-held'].map(mode => ({ name: `E15 Typed ${mode}`, mode, covered: false, reason: (mode === 'input-held' ? 'held' : mode) as DeliveryReason })),
  { name: 'C3 missing getDelivery', mode: 'no-lookup', covered: true, reason: 'held', immediate: 'blocked' },
  { name: 'E8/C4 unsafe refusal', mode: 'unsafe', covered: true, reason: 'held', immediate: 'blocked', durableReplay: true },
  { name: 'C6 unknown requiring repair', mode: 'unknown-repair', covered: true, reason: 'covered-held', immediate: 'blocked' },
  { name: 'C7 unknown while not ready', mode: 'unknown-not-ready', covered: true, reason: 'covered-held' },
  { name: 'C8 other lookup result', mode: 'lookup-other', covered: true, reason: 'covered-held', immediate: 'blocked' },
  { name: 'C12 agent_not_covered reread', mode: 'reread', covered: true, reason: 'covered-held' },
  ...['held_count', 'held_bytes'].map(mode => ({ name: `C2/C13 ${mode} backoff`, mode, covered: true, reason: 'covered-held' as const })),
]

test.each(RESUME_REFUSALS)('resume preparation %s preserves durable FIFO and queued reactions as a sibling delivers', async (cause, _latchCase, notice) => {
  _resetAckTracker()
  const q = await makeQueuedAckHarness()
  const { e, n } = q
  const h = makeRecoveryHarness({
    personas: [{ name: 'alpha', agent_delivery: 'typed' }, { name: 'beta' }], resumeEnabled: true, latchRecheck: true,
    episodeNoticeSink: (key, text) => { void n.h.notifier.notify(key, text) },
  })
  try {
    const refusal = resumeRefusal(cause)
    const times = [q.event.ts, '1700000000.000002'] as const
    const body = 'private queued resume body'
    Object.defineProperty(e.p(), 'latched', { get: () => h.latch.isLatched('alpha') })
    for (const ts of times) await q.receive('alpha', { ts, text: body })
    expect(q.envelopeAcks).toBe(2)
    const accepted = () => e.records().filter(r => r.kind === 'accepted')
    const saved = accepted()
    expect(saved).toEqual(times.map(ts => expect.objectContaining({
      channel: q.event.channel, ts, key: { chat_id: q.event.channel, ts }, via: 'receive_all_shared',
    })))
    const calls = [...e.calls], afterIntake = n.logs.length
    e.p().row = personaRow(h, 'alpha', { state: 'ended', session_id: 'kept-through-restart', jsonl_path: e.p().path })
    h.script({ spawnError: errInstanceIdCollision(), getResult: e.p().row, resumeError: refusal.error })
    expect(await h.launch('alpha')).toEqual({ key: 'alpha', action: 'latched' })
    await n.flush()
    expect(n.h.posts('alpha').map(p => [p.channel, p.text])).toEqual([
      ['C0ALPHA01', formatPersonaNotice(n.config.personas[0]!, notice())],
    ])
    await e.tick('alpha')
    const beta = { channel: 'C0BETA001', ts: '1700000000.000003' }
    await q.receive('beta', beta)
    const { seq } = q.item('beta', beta.ts).accepted
    await q.deliver('beta')
    await e.advance(DELIVERY_STUCK_AFTER_MS + DELIVERY_ROW_POLL_MS)
    expect(q.envelopeAcks).toBe(3)
    expect(q.visible('beta', beta.ts, beta.channel)).toEqual([DEFAULT_ACK_REACTION])
    const journal = e.records('beta')
    expect(journal.filter(r => r.kind === 'accepted')).toEqual([
      expect.objectContaining({ seq, ...beta, key: { chat_id: beta.channel, ts: beta.ts }, via: 'receive_all_shared' }),
    ])
    expect(journal.filter(r => r.kind === 'delivered')).toEqual([
      expect.objectContaining({ seq, part: 1, receipt: expect.objectContaining({ path: e.p('beta').path }) }),
    ])
    expect(e.events.filter(event => event.type === 'item-delivered')).toEqual([
      expect.objectContaining({ key: 'beta', seq }),
    ])
    expect(e.calls.filter(c => c.key !== 'beta')).toEqual(calls)
    expect(e.keyCalls('alpha')).toEqual([])
    const sends = e.textCalls('beta')
    expect(sends).toHaveLength(1)
    const tag = sends[0]!.params.text?.match(/^<channel [^>]*>/)?.[0]
    expect(tag).toContain(` chat_id="${beta.channel}"`)
    expect(tag).toContain(' via="receive_all_shared"')
    expect(e.restarts).toEqual([])
    expect(accepted()).toEqual(saved)
    expect(e.queue.items('alpha').map(i => [i.accepted.ts, i.delivered])).toEqual(times.map(ts => [ts, false]))
    expect(e.records().filter(r => ['delivered', 'sent', 'submitted'].includes(r.kind))).toEqual([])
    expect(q.trail).toEqual([
      ...times.map(ts => ({ key: 'alpha', method: 'add' as const, name: DEFAULT_QUEUED_ACK_REACTION, channel: q.event.channel, ts })),
      { key: 'beta', ...beta, method: 'add', name: DEFAULT_QUEUED_ACK_REACTION },
      { key: 'beta', ...beta, method: 'remove', name: DEFAULT_QUEUED_ACK_REACTION },
      { key: 'beta', ...beta, method: 'add', name: DEFAULT_ACK_REACTION },
    ])
    expect(q.order.filter(step => step !== 'envelope-ack')).toEqual([
      ...times.flatMap(() => ['store:alpha:accepted', `add:alpha:${DEFAULT_QUEUED_ACK_REACTION}`]),
      'store:beta:accepted', `add:beta:${DEFAULT_QUEUED_ACK_REACTION}`,
      `remove:beta:${DEFAULT_QUEUED_ACK_REACTION}`, `add:beta:${DEFAULT_ACK_REACTION}`,
    ])
    expectResumeHeld(h, 'alpha', cause, refusal, 0)
    const outputs = [n.h.allPosts(), n.h.logs, e.errors, e.events, q.trail, q.order]
    expectPrivateResume(h, refusal, [n.logs, outputs, writtenFile(e.root)])
    // The intake fixture logs its raw input. No recovery output can quote it.
    expect(JSON.stringify([h.captured(), n.logs.slice(afterIntake), outputs])).not.toContain(body)
  } finally {
    try { await q.cleanup() } finally { _resetAckTracker(); h.cleanup() }
  }
})

async function stalled(path: Path, timing: 'next_step' | 'after_turn' = 'next_step') {
  let r!: StallOracleHarness
  let wait = path.wait ?? 'turn_running'
  let result = () => cannedBusyResult({ class: 'queued', final: false, reason: 'agent_busy', wait: { reason: wait, since: '1970-01-01T00:00:00.000Z' } })
  const calls = makeStubCallLog()
  const sendAt: number[] = []
  const script: Parameters<typeof makeStubClient>[0] = { ...calls,
    getFn: () => {
      if (path.mode === 'read-error') throw new Error('injected own-row read failure')
      return r.e.p().row
    },
    sendKeysFn: () => {
      sendAt.push(r.clock.now())
      if (['held_count', 'held_bytes', 'reread', 'unsafe'].includes(path.mode))
        throw errCantSend({ reason: path.mode === 'reread' ? 'agent_not_covered' : path.mode === 'unsafe' ? 'text_bytes' : path.mode,
          resend_safe: path.mode !== 'unsafe', retry_with: 'new_send' })
      return result()
    },
    getDeliveryFn: () => {
      if (path.mode.startsWith('unknown')) return cannedDeliveryLookup(null, 'unknown')
      if (path.mode === 'lookup-other') return cannedDeliveryLookup(null, 'retention_expired')
      return cannedDeliveryLookup(result())
    },
  }
  const client: DeliveryClient = makeStubClient(script)
  if (path.mode === 'no-lookup') client.getDelivery = undefined
  const recovery = path.refusal && makeRecoveryHarness({
    personas: [{ name: 'alpha', ...(path.covered ? { agent_delivery: 'busy_send' as const, busy_send_timing: timing } : { agent_delivery: 'typed' as const }) }],
    resumeEnabled: true, latchRecheck: true,
  })
  if (recovery) recoveries.push(recovery)
  r = await makeStallOracleHarness({ clock: recovery?.clock, busySendTiming: () => timing,
    clientFor: async key => path.covered ? client : r.e.client(key),
    onRow: path.mode === 'on-row' ? () => true : undefined,
    inspectUpgrade: path.mode === 'marker' ? async () => {} : undefined,
  })
  runs.push(r)
  const e = r.e, p = e.p()
  Object.assign(p.row, { busy_send: path.covered ? 'covered' : 'not_covered', relay_mode: 'on', state: 'waiting' })
  if (path.mode === 'local-hold') p.held = true
  if (path.mode === 'not-up') p.up = false
  if (path.mode === 'latched') p.latched = true
  if (path.mode === 'relay-off') p.row.relay_mode = 'off'
  if (path.mode === 'mcp') p.connected = false
  if (path.mode === 'marker' || path.mode === 'unmarked') p.row.labels = {}
  if (['state', 'receipt', 'transcript-unreadable'].includes(path.mode) || path.wait === 'turn_running') p.row.state = 'working'
  if (path.mode === 'read-error' && !path.covered) p.getError = new Error('injected own-row read failure')
  if (path.mode === 'transcript-unreadable') p.row.jsonl_path = `${e.root}/private-missing-transcript.jsonl`
  if (path.mode === 'dialog-hold') {
    p.row.unproven_requests = [cannedPermissionRequest({ decision: 'deny' })]
    p.keyHook = () => errDialogMaybeOpen()
  }
  if (path.mode === 'not-now') p.keyHook = () => errPaneChanged()
  if (path.mode === 'relay-held') p.keyHook = () => errSendKeysWhileRelayed()
  if (path.mode === 'relay-fallen-back') p.keyHook = () => errRelayFallenBack()
  if (path.mode === 'uncertain') p.keyHook = () => errSubmissionUnconfirmed({ outcome: 'submission_unconfirmed', keys_sent: true, submission_confirmed: false, enter_may_have_been_sent: true })
  const body = 'private SR-16 queued message body'
  const accepted = await e.queue.accept('alpha', slackInput({ text: body }))
  if (accepted.status !== 'accepted') throw new Error('oracle acceptance failed')
  const seq = accepted.seq
  if (path.mode !== 'prepare') await e.queue.append('alpha', fixedRecord(seq, Array.from({ length: 4 }, (_, i) => `${body} part ${i + 1}`)))
  if (['legacy', 'retained', 'receipt-only'].includes(path.mode)) {
    await e.queue.append('alpha', sentRecord(seq, 1, 'text', { at: e.clock.now(), session_id: p.row.session_id, transcript_path: p.path, transcript_size: 0 }))
    if (path.mode === 'retained') await e.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq, attempt: 1, at: e.clock.now(), reason: 'ad-input-unconfirmed' })
  }
  if (['durable', 'ad-wait', 'unknown-repair', 'unknown-not-ready', 'lookup-other'].includes(path.mode)) {
    await e.queue.append('alpha', { v: 1, kind: 'submitted', seq, attempt: 1, part: 1, at: e.clock.now(), caller_uuid: e.queue.callerUuid!(),
      delivery_request_id: `cscb/alpha/oracle/${seq}`, instance_id: p.row.instance_id, session_id: p.row.session_id })
    if (path.mode === 'durable') await e.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq, attempt: 1, at: e.clock.now(), reason: 'cant_send:text_bytes' })
    if (path.mode === 'unknown-repair') p.row.busy_send = 'not_covered'
    if (path.mode === 'unknown-not-ready') p.row.relay_mode = 'off'
  }
  if (path.mode === 'receipt-only') await e.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq, attempt: 1, at: e.clock.now(), reason: 'ad-input-unconfirmed' })
  if (path.mode === 'input-held') e.lifecycle.holdInput('alpha')
  if (path.mode === 'gate') e.lifecycle.acquire('alpha', 'reconnect')
  if (path.mode === 'unwritable') e.queue.isWritable = () => false
  if (['receipt', 'transcript-unreadable'].includes(path.mode)) {
    await e.queue.append('alpha', sentRecord(seq, 1, 'text', { at: e.clock.now(), session_id: p.row.session_id,
      transcript_path: path.mode === 'transcript-unreadable' ? p.row.jsonl_path! : p.path, transcript_size: 0 }))
    p.autoReceipt = false
  }
  if (path.mode === 'no-uuid') e.queue.callerUuid = () => undefined as never
  if (path.mode === 'uuid-throws') e.queue.callerUuid = () => { throw Object.assign(new Error(`${sentinelInMessage('uuid')} ${e.root}/private-error-path`), { name: LEAK_SENTINEL }) }
  if (path.successor) await e.accept('private successor body')
  // The fixed refusal belongs to the recovery episode. The delivery reporter
  // coordinates Messages waiting and the stall backstop independently.
  let checkRefusal: (() => void) | undefined
  if (recovery && path.refusal) {
    const cause = path.refusal, refusal = resumeRefusal(cause)
    const row = personaRow(recovery, 'alpha', {
      state: 'ended', session_id: 'original-session', busy_send: p.row.busy_send, jsonl_path: p.path,
    })
    p.row = row
    Object.defineProperty(p, 'latched', { get: () => recovery.latch.isLatched('alpha') })
    recovery.script({ spawnError: errInstanceIdCollision(), getResult: row, resumeError: refusal.error })
    expect(await recovery.launch('alpha')).toEqual({ key: 'alpha', action: 'latched' })
    checkRefusal = () => {
      expectResumeHeld(recovery, 'alpha', cause, refusal, 0)
      expect(callCounts(recovery)).toEqual({ spawnCalls: 1, getCalls: 1, resumeCalls: 1 })
      expect(stubCallCount(calls)).toBe(0)
      expect([e.calls, e.restarts, r.n.delivered]).toEqual([[], [], []])
      expect(e.queue.items('alpha').map(i => i.accepted.seq)).toEqual([seq])
      expect(p.row.session_id).toBe('original-session')
      expectPrivateResume(recovery, refusal, [r.n.h.allPosts(), r.n.logs, e.events, e.errors, writtenFile(e.root)])
    }
    checkRefusal()
  }
  r.n.states.get('alpha')!.up = p.up
  await e.tick(); await r.n.flush()
  if (path.mode === 'receipt-only') {
    // A block without its sent attempt is not custody. Covered legacy notice
    // precedes observe(), but the same run must still reach its no-wait exit.
    expect(unresolvedInputBlocks(e.queue.item('alpha', seq)!, 1)).toMatchObject([
      { sent: { attempt: 1, part: 1 }, block: { attempt: 1, reason: 'ad-input-unconfirmed' } },
    ])
    expect(e.events).toContainEqual(expect.objectContaining({ type: 'poll', key: 'alpha', seq, reason: 'held', detail: 'receipt-only' }))
    expect(calls.sendKeysCalls).toEqual([])
    expect(calls.getDeliveryCalls).toEqual([])
  }
  return { r, path, seq, body, calls, sendAt, checkRefusal,
    item: () => e.queue.item('alpha', seq)!,
    changeReason() {
      wait = wait === 'turn_running' ? 'compaction' : 'turn_running'
      if (path.mode === 'relay-held' || path.mode === 'relay-fallen-back') {
        const other = path.mode === 'relay-held' ? errRelayFallenBack : errSendKeysWhileRelayed
        p.keyHook = wait === 'turn_running' ? () => (path.mode === 'relay-held' ? errSendKeysWhileRelayed() : errRelayFallenBack()) : () => other()
      }
    },
    deliverCovered() {
      let available = true
      result = () => {
        if (!available) return cannedBusyResult({ class: 'queued', final: false, reason: 'agent_busy', wait: { reason: wait, since: '1970-01-01T00:00:00.000Z' } })
        available = false
        return cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'delivered', wait: null })
      }
    },
    holdCovered() { result = () => cannedBusyResult({ class: 'queued', final: false, reason: 'agent_busy', wait: { reason: wait, since: '1970-01-01T00:00:00.000Z' } }) },
  }
}
type Stalled = Awaited<ReturnType<typeof stalled>>

function assertPrivate(s: Stalled) {
  const { r, body } = s
  const captured = { posts: r.n.h.allPosts(), logs: [...r.n.logs, ...r.n.h.logs, ...r.n.rig.lines], events: r.e.events }
  assertNoLeak(captured)
  // Dispatch has the separately documented first-typing excerpt; operational
  // notices and stall diagnostics cannot copy it.
  const text = JSON.stringify({ ...captured, logs: captured.logs.filter(line => !line.startsWith('[slack] dispatch:')) })
  expect(text).not.toContain(body)
  expect(text).not.toContain('private successor body')
  // Operational logs may correctly name a transcript reference; Slack never does.
  const posts = JSON.stringify(r.n.h.allPosts())
  expect(posts).not.toContain(r.e.root)
  expect(posts).not.toContain('private-error-path')
  expect(posts).not.toMatch(/clear[-_ ]latch|abandon[-_ ]message/i)
  expect(r.posts('beta')).toEqual([])
  expect(r.posts().every(post => post.channel === 'C0ALPHA01')).toBe(true)
}

function immediateText(s: Stalled) {
  const { r, path } = s, persona = r.n.config.personas.find(p => p.key === 'alpha')!
  const body = path.immediate === 'messages-waiting'
    ? buildMessagesWaitingNotice(r.n.ref(), r.e.queue.openCount('alpha'), r.clock.now() - s.item().accepted.received_at, 'latched')
    : path.immediate === 'custody' ? buildAdDeliveryUnconfirmedNotice(persona)
      : buildCoveredDeliveryBlockedNotice(persona, path.immediate === 'legacy' ? s.item().accepted.ts : undefined,
        path.mode === 'legacy' ? 'receipt-undecided' : 'unknown-outcome')
  return formatPersonaNotice(persona, body)
}

function backstopText(s: Stalled, at: number, stallMs = DELIVERY_STUCK_AFTER_MS) {
  const { r, path } = s, item = s.item(), status = r.e.engine.status('alpha')
  // The current engine observation can legitimately differ from the first
  // exit (e.g. not-now becomes backoff). Match that observation, never infer
  // an AD state from time spent waiting or from another queue item.
  const observation = r.e.events.filter(event => event.type === 'waiting' && event.seq === s.seq).at(-1)
  const relayHold = path.mode === 'relay-held' || path.mode === 'relay-fallen-back'
  const engineReason = relayHold || path.error || path.detail ? path.reason : observation?.type === 'waiting' ? observation.reason : path.reason
  const adWait = observation?.type === 'waiting' ? observation.status?.adWait : undefined
  const reason = path.error ? { kind: 'error' as const, errorClass: path.error } : {
    kind: 'wait' as const, engine: engineReason,
    ...(engineReason === 'covered-held' && adWait ? { adWait } : {}),
    ...(path.detail ? { detail: path.detail } : {}),
  }
  const remedy = relayHold ? path.mode as Parameters<typeof buildDeliveryStuckNotice>[4]
    : engineReason === 'transcript-unreadable' ? 'transcript' as const : engineReason === 'not-now' ? 'refused' as const
    : engineReason === 'relay-off' || engineReason === 'mcp' || engineReason === 'dialog-hold' || engineReason === 'queue-unwritable' ? engineReason
    : engineReason === 'covered-held' && status?.row === 'waiting' && adWait && ['readiness_unknown', 'handover_in_progress', 'awaiting_proof', 'input_unresolved', 'earlier_message', 'route_unavailable'].includes(adWait) ? 'covered-held' as const : 'stalled' as const
  const body = buildDeliveryStuckNotice(r.n.ref(), 'alpha', r.e.queue.openCount('alpha'), at - item.accepted.received_at,
    remedy, (status?.retypeCount ?? 0) + 1, !!status?.partialReceipt, adWait,
    { ts: item.accepted.ts!, stallMs, reason })
  return formatPersonaNotice(r.n.config.personas.find(p => p.key === 'alpha')!, body)
}

function assertBackstop(s: Stalled, text: string, expected: string) {
  expect(text).toBe(expected)
  // The old builder ignores the trailing details; independent assertions keep
  // fail-before evidence about the missing contract, not just builder parity.
  expect(text).toContain(`Head Slack ts ${s.item().accepted.ts}`)
  expect(text).toContain('Reason: ')
  if (s.path.error) expect(text).toContain(`error=${s.path.error}`)
  if (s.path.mode === 'relay-held' || s.path.mode === 'relay-fallen-back') {
    expect(text).toContain(`Reason: ${s.path.mode}.`)
    expect(text).toContain(deliveryStuckRemedy(s.path.mode as Parameters<typeof deliveryStuckRemedy>[0], 'alpha', 1))
    expect(text).not.toContain('agent-director wait=')
    expect(s.r.n.logs.filter(line => line.includes('delivery-stuck'))).toHaveLength(1)
    expect(s.r.n.logs.find(line => line.includes('delivery-stuck'))).toContain(`reason=${s.path.mode}`)
  }
}

async function progress(s: Stalled) {
  const { r, seq } = s
  if (s.item().fixed) {
    await r.e.queue.append('alpha', deliveredRecord(seq, r.clock.now(), { part: 4, receipt: { path: r.e.p().path, uuid: 'new-oracle-part' } }))
  } else {
    // SR-16 Progress also includes a later part completing behind the Head.
    const tail = await r.e.accept('private progress tail')
    await r.e.queue.append('alpha', deliveredRecord(tail.accepted.seq, r.clock.now(), { receipt: { path: r.e.p().path, uuid: 'tail-progress' } }))
  }
  await r.n.flush()
  expect(s.item().delivered).toBe(false)
}

test.each(STALL_PATHS.flatMap(path => (path.covered ? ['next_step', 'after_turn'] as const : ['next_step'] as const)
  .map(timing => ({ ...path, timing, name: `${path.name} (${timing})` }))))('$name: B300, dedup, restart, Progress and destination recovery', async path => {
  const s = await stalled(path, path.timing), { r } = s
  const immediate = path.immediate ? immediateText(s) : undefined
  expect(r.posts().map(p => p.text)).toEqual(immediate ? [immediate] : [])
  await advance(r, DELIVERY_STUCK_AFTER_MS - 1)
  expect(r.posts().map(p => p.text)).toEqual(immediate ? [immediate] : [])
  const expected = immediate ?? backstopText(s, r.clock.now() + 1)
  await advance(r, 1)
  await advance(r, DELIVERY_ROW_POLL_MS)
  expect(r.posts().map(p => p.text)).toEqual([expected])
  if (!immediate) assertBackstop(s, r.posts()[0]!.text, expected)
  if (path.mode === 'ad-wait') {
    // The timer-only driver must retain production polling through the bound,
    // rather than accidentally running faster by leaving async ticks pending.
    expect(s.calls.getDeliveryCalls.length).toBeGreaterThanOrEqual(Math.floor(DELIVERY_STUCK_AFTER_MS / Math.max(DELIVERY_ROW_POLL_MS, COVERED_DELIVERY_POLL_MS)))
    // SR-15 admits the remaining parts behind the seeded Held Pair. Routine
    // polling still belongs exclusively to the oldest unfinished Pair.
    expect(s.calls.sendKeysCalls).toHaveLength(3)
    expect(r.e.records().filter(record => record.kind === 'submitted').map(record => record.part)).toEqual([1, 2, 3, 4])
    expect(s.calls.getDeliveryCalls.every(pair => pair.delivery_request_id === `cscb/alpha/oracle/${s.seq}`)).toBe(true)
  }
  if (['legacy', 'retained', 'receipt-only', 'durable', 'relay-off', 'unmarked', 'mcp', 'input-held', 'no-uuid', 'uuid-throws'].includes(path.mode) && path.covered)
    expect(s.calls.sendKeysCalls).toEqual([])
  if (['held_count', 'held_bytes'].includes(path.mode)) {
    expect(s.sendAt.length).toBeGreaterThan(NOT_NOW_RETRY_MS.length)
    for (let i = 1; i < s.sendAt.length; i++)
      expect(s.sendAt[i]! - s.sendAt[i - 1]!).toBeGreaterThanOrEqual(NOT_NOW_RETRY_MS[Math.min(i - 1, NOT_NOW_RETRY_MS.length - 1)]!)
    expect(s.calls.getDeliveryCalls).toEqual([]) // definitely refused intents are retired
    expect(s.calls.sendKeysCalls.every(call => call.send_mode === (path.timing === 'next_step' ? 'steer_turn' : 'wait_turn'))).toBe(true)
  }
  s.changeReason()
  await advance(r, 30 * 60_000 - r.clock.now())
  expect(r.posts().map(p => p.text)).toEqual([expected])
  assertPrivate(s)

  s.checkRefusal?.()
  // Fresh reporter, episodes, notifier, engine and reopened durable queue.
  // Restore the AD wait so the restarted exact-text assertion is independent.
  s.changeReason()
  await r.restart(e => {
    r.n.states.get('alpha')!.up = e.p().up
    if (path.mode === 'input-held') e.lifecycle.holdInput('alpha')
    if (path.mode === 'gate') e.lifecycle.acquire('alpha', 'reconnect')
    if (path.mode === 'unwritable') e.queue.isWritable = () => false
    if (path.mode === 'no-uuid') e.queue.callerUuid = () => undefined as never
    if (path.mode === 'uuid-throws') e.queue.callerUuid = () => { throw Object.assign(new Error(`${sentinelInMessage('uuid')} ${e.root}/private-error-path`), { name: LEAK_SENTINEL }) }
  })
  const restart = r.clock.now()
  const replay = path.durableReplay || path.immediate === 'messages-waiting' || path.immediate === 'custody' || ['no-lookup', 'unknown-repair', 'lookup-other'].includes(path.mode)
  const restartText = replay ? immediateText(s) : undefined
  expect(r.posts().map(p => p.text)).toEqual(restartText ? [restartText] : [])
  await advance(r, DELIVERY_STUCK_AFTER_MS - 1)
  expect(r.posts().map(p => p.text)).toEqual(restartText ? [restartText] : [])
  const afterRestart = restartText ?? backstopText(s, restart + DELIVERY_STUCK_AFTER_MS)
  await advance(r, 1)
  await advance(r, DELIVERY_ROW_POLL_MS)
  expect(r.posts().map(p => p.text)).toEqual([afterRestart])
  await advance(r, DELIVERY_STUCK_AFTER_MS)
  expect(r.posts().map(p => p.text)).toEqual([afterRestart])

  // Live per-path reports from the old Stall must not suppress the next one.
  // Keep the destination unavailable until well after the new deadline: one
  // retained report, one eventual actual Slack call, no per-poll queue flood.
  r.n.h.validated.delete('alpha')
  await progress(s)
  const progressedAt = r.clock.now()
  await advance(r, DELIVERY_STUCK_AFTER_MS - 1)
  expect(r.posts()).toHaveLength(1)
  const afterProgress = backstopText(s, progressedAt + DELIVERY_STUCK_AFTER_MS)
  await advance(r, 1)
  await advance(r, DELIVERY_ROW_POLL_MS + 30 * 60_000)
  expect(r.posts()).toHaveLength(1)
  r.n.h.validate('alpha'); await r.n.h.notifier.flush('alpha'); await r.n.flush()
  expect(r.posts().map(p => p.text)).toEqual([afterRestart, afterProgress])
  await advance(r, DELIVERY_STUCK_AFTER_MS)
  expect(r.posts()).toHaveLength(2)
  assertPrivate(s)
  s.checkRefusal?.()
}, STALL_ORACLE_CASE_TIMEOUT_MS)

test.each(RELAY_PATHS)('$name: an old successor gets its own Head interval and named notice', async path => {
  const s = await stalled(path), { r } = s
  const successor = await r.e.queue.accept('alpha', slackInput({ text: 'private successor body', ts: '1700000000.000002', key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } }))
  if (successor.status !== 'accepted') throw new Error('relay successor acceptance failed')
  await r.e.queue.append('alpha', fixedRecord(successor.seq))
  await advance(r, DELIVERY_STUCK_AFTER_MS + DELIVERY_ROW_POLL_MS)
  expect(r.posts()).toHaveLength(1)
  await r.e.queue.abandon('alpha', s.seq, r.clock.now())
  await advance(r, DELIVERY_STUCK_AFTER_MS - 1)
  expect(r.posts()).toHaveLength(1)
  await advance(r, 1 + DELIVERY_ROW_POLL_MS)
  expect(r.posts()).toHaveLength(2)
  expect(r.e.engine.status('alpha')?.seq).toBe(successor.seq)
  const notice = r.posts()[1]!.text
  expect(notice).toContain(`Head Slack ts ${successor.item!.accepted.ts}`)
  expect(notice).not.toContain(`Head Slack ts ${s.item().accepted.ts}`)
  await advance(r, DELIVERY_STUCK_AFTER_MS)
  expect(r.posts()).toHaveLength(2)
  assertPrivate(s)
  expect(notice).toContain(`Reason: ${path.mode}.`)
  expect(notice).toContain(deliveryStuckRemedy(path.mode as Parameters<typeof deliveryStuckRemedy>[0], 'alpha', 1))
})

test.each(RELAY_PATHS.flatMap(path => ['before', 'after'].map(order => ({ ...path, order }))))(
  '$name: per-Head notice arbitration $order the generic deadline', async path => {
    const s = await stalled(path), { r } = s
    if (path.order === 'after') await advance(r, DELIVERY_STUCK_AFTER_MS + DELIVERY_ROW_POLL_MS)
    else await advance(r, DELIVERY_STUCK_AFTER_MS - DELIVERY_ROW_POLL_MS)
    const observation = r.e.events.filter(event => event.type === 'waiting').at(-1)
    r.n.reporting.engineEvent({ type: 'first-unconfirmed-retype', key: 'alpha', seq: s.seq, part: 1, count: 1 })
    await r.n.flush()
    await advance(r, DELIVERY_STUCK_AFTER_MS * 2)
    expect(r.posts()).toHaveLength(path.order === 'before' ? 1 : 2)
    expect(r.posts().at(-1)!.text).toBe(formatPersonaNotice(r.n.config.personas[0]!, buildMessageNotTakenInNotice(r.n.ref(), s.item().accepted.user!)))
    assertPrivate(s)
    expect(observation).toMatchObject({ reason: path.reason, seq: s.seq })
  })

test.each(RELAY_PATHS.flatMap(path => ['Progress', 'Head closure', 'forget', 'stop'].map(cancel => ({ ...path, cancel }))))(
  '$name: $cancel cancels the pending deadline and reporting adds no AD calls', async path => {
    const s = await stalled(path), { r } = s
    await advance(r, DELIVERY_STUCK_AFTER_MS - 1)
    const observation = r.e.events.filter(event => event.type === 'waiting').at(-1)
    // Freeze dispatch at the cancellation boundary. The reporter's own fake
    // clock continues, so its expired callback cannot hide behind engine polls.
    await r.e.engine.stop()
    const calls = [...r.e.calls]
    if (path.cancel === 'Progress') await progress(s)
    else if (path.cancel === 'Head closure') await r.e.queue.abandon('alpha', s.seq, r.clock.now())
    else if (path.cancel === 'forget') r.n.reporting.forget('alpha')
    else r.n.reporting.stop()
    await advance(r, DELIVERY_ROW_POLL_MS * 2)
    expect(r.posts()).toEqual([])
    if (path.cancel === 'Progress') {
      const expected = backstopText(s, 2 * DELIVERY_STUCK_AFTER_MS - 1)
      await advance(r, DELIVERY_STUCK_AFTER_MS)
      expect(r.posts().map(post => post.text)).toEqual([expected])
    } else {
      await advance(r, DELIVERY_STUCK_AFTER_MS * 2)
      expect(r.posts()).toEqual([])
    }
    expect(r.e.calls).toEqual(calls)
    assertPrivate(s)
    expect(observation).toMatchObject({ reason: path.reason, seq: s.seq })
  })

test.each(['next_step', 'after_turn'] as const)('moving multipart Busy Send (%s) never posts', async timing => {
  const s = await stalled({ name: 'moving', mode: 'ad-wait', covered: true, wait: 'turn_running', reason: 'covered-held' }, timing)
  for (let part = 1; part <= 4; part++) {
    await advance(s.r, DELIVERY_STUCK_AFTER_MS - DELIVERY_ROW_POLL_MS * 2)
    expect(s.r.posts()).toEqual([])
    s.deliverCovered()
    await s.r.e.until(() => s.r.e.records().filter(record => record.kind === 'delivered').length >= part, DELIVERY_ROW_POLL_MS * 2)
    s.holdCovered()
    if (part < 4) {
      // Each AD-confirmed part is real durable Progress. Keep the next part
      // Held before the next poll (one covered completion per run at this base).
      expect(s.r.e.records().filter(record => record.kind === 'delivered').length).toBeGreaterThanOrEqual(part)
    }
    if (s.item().delivered) break
  }
  await advance(s.r, DELIVERY_STUCK_AFTER_MS * 2)
  expect(s.r.posts()).toEqual([])
  expect(s.item().delivered).toBe(true)
  assertPrivate(s)
})

test.each(['post', 'memory'].flatMap(kind => [false, true].map(open => ({ kind, open }))))(
  'withdrawn $kind hold never becomes a stall Head (open successor=$open)', async ({ kind, open }) => {
    const { heldSlackInput, postHold, memoryHold } = await import('./test-helpers/delivery-queue.ts')
    const r = await makeStallOracleHarness(); runs.push(r)
    r.e.p().held = true
    const input = heldSlackInput((kind === 'post' ? postHold : memoryHold)(r.clock.now()))
    const held = await r.e.queue.acceptDecided('alpha', input.key, () => ({ store: input }), undefined)
    if (held.status !== 'accepted') throw new Error('withdrawn-hold oracle acceptance failed')
    await r.e.queue.resolveHolds('alpha', [{ seq: held.seq, outcome: 'withdrawn', at: r.clock.now() }])
    expect(r.e.queue.item('alpha', held.seq)!.hold?.state).toBe('withdrawn')
    const next = open ? await r.e.queue.accept('alpha', slackInput({ text: 'private open successor body' })) : undefined
    if (next && next.status !== 'accepted') throw new Error('withdrawn-hold successor acceptance failed')
    await r.e.tick(); await r.n.flush()
    if (next?.status === 'accepted') expect(r.e.engine.status('alpha')?.seq).toBe(next.seq)
    expect(r.e.queue.openCount('alpha')).toBe(open ? 1 : 0)
    expect(r.posts()).toEqual([])
    await advance(r, DELIVERY_STUCK_AFTER_MS - 1)
    expect(r.posts()).toEqual([])
    await advance(r, 1 + DELIVERY_ROW_POLL_MS)
    if (next?.status === 'accepted') {
      expect(r.posts()).toHaveLength(1)
      expect(r.posts()[0]!.text).toContain(`Head Slack ts ${next.item!.accepted.ts}`)
      expect(r.posts()[0]!.text).toContain('Reason: held')
      expect(r.posts()[0]!.text).not.toContain(`Head Slack ts ${input.ts}`)
    } else expect(r.posts()).toEqual([])
    // Only withdrawn holds leave no Head; an unchanged open successor keeps
    // its one existing Stall and cannot generate a duplicate backstop.
    await advance(r, DELIVERY_STUCK_AFTER_MS * 2)
    expect(r.e.queue.openCount('alpha')).toBe(open ? 1 : 0)
    expect(r.posts()).toHaveLength(open ? 1 : 0)
    expect(r.posts().every(post => !post.text.includes(`Head Slack ts ${input.ts}`))).toBe(true)
    expect(r.posts('beta')).toEqual([])
    assertNoLeak({ posts: r.n.h.allPosts(), logs: r.n.logs })
    expect(JSON.stringify(r.n.h.allPosts())).not.toContain('private open successor body')
  })

test('old accepted successor gets a full new Stall when selected', async () => {
  const s = await stalled({ name: 'successor', mode: 'local-hold', covered: false, reason: 'held' })
  const tail = await s.r.e.queue.accept('alpha', slackInput({ text: 'private successor body', ts: '1700000000.000002', key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } }))
  if (tail.status !== 'accepted') throw new Error('successor acceptance failed')
  await s.r.e.queue.append('alpha', fixedRecord(tail.seq))
  await advance(s.r, 3 * 3600_000)
  expect(s.r.posts()).toHaveLength(1)
  expect(await s.r.e.queue.abandon('alpha', s.seq, s.r.clock.now())).toBe('abandoned')
  expect(s.item().abandoned).toMatchObject({ at: s.r.clock.now() })
  await advance(s.r, DELIVERY_ROW_POLL_MS)
  const selectedAt = s.r.clock.now()
  const before = s.r.posts().length
  await advance(s.r, DELIVERY_STUCK_AFTER_MS - DELIVERY_ROW_POLL_MS - 1)
  expect(s.r.posts()).toHaveLength(before)
  await advance(s.r, DELIVERY_ROW_POLL_MS * 2)
  expect(s.r.posts()).toHaveLength(before + 1)
  expect(s.r.posts().at(-1)!.text).toContain(`Head Slack ts ${tail.item!.accepted.ts}`)
  expect(s.r.clock.now() - selectedAt).toBeGreaterThanOrEqual(DELIVERY_STUCK_AFTER_MS)
  assertPrivate(s)
})

test('a blocked covered Head alerts on its own reason only after later submitted completions stop', async () => {
  const s = await stalled({ name: 'burst Progress', mode: 'durable', covered: true, reason: 'held', immediate: 'blocked' }), { r } = s
  const initialNotice = immediateText(s)
  expect(r.posts().map(post => post.text)).toEqual([initialNotice])
  expect(s.item().records).toContainEqual(expect.objectContaining({ kind: 'submitted', part: 1, attempt: 1 }))
  expect(s.item().records).toContainEqual(expect.objectContaining({ kind: 'submission-blocked', attempt: 1, reason: 'cant_send:text_bytes' }))

  // The engine has exercised the real durable-block notice boundary. This
  // remainder is the reporter oracle over queue facts/observations: b.zww owns
  // dispatching and observing several live Pairs behind that blocked Head.
  await r.e.engine.stop()
  r.n.waiting(s.item(), 'held')
  async function submit(item: QueueItem, part: number): Promise<SubmittedRecord> {
    const record: SubmittedRecord = { v: 1, kind: 'submitted', seq: item.accepted.seq, attempt: part, part, at: r.clock.now(),
      caller_uuid: r.e.queue.callerUuid!(), delivery_request_id: `cscb/alpha/burst-${item.accepted.seq}/${part}`,
      instance_id: r.e.p().row.instance_id, session_id: r.e.p().row.session_id }
    await r.e.queue.append('alpha', record)
    return record
  }
  const burst = []
  for (let i = 0; i < 6; i++) {
    const item = await r.e.accept('private burst body', 'alpha', ['burst one', 'burst two'])
    burst.push({ item, pairs: [await submit(item, 1), await submit(item, 2)] })
  }
  const later = await r.e.accept('private held Pair body')
  const laterPair = await submit(later, 1)
  r.n.waiting(later, 'covered-held', { row: 'working', adWait: 'turn_running' })
  let lastProgressAt = r.clock.now()
  for (const { item, pairs } of burst) {
    await advance(r, DELIVERY_STUCK_AFTER_MS - DELIVERY_ROW_POLL_MS * 2)
    expect(r.posts().map(post => post.text)).toEqual([initialNotice])
    // Exact Pair-bound AD completion facts, in submission order, including
    // distinct parts at one timestamp. No send or receipt policy is simulated.
    for (const pair of pairs) await r.e.queue.append('alpha', {
      ...deliveredRecord(pair.seq, r.clock.now(), { part: pair.part,
        receipt: { path: 'agent-director:get-delivery', uuid: pair.delivery_request_id } }),
      ad: { launch_token: null, session_id: pair.session_id, evidence_kind: null },
    })
    await r.n.flush()
    lastProgressAt = r.clock.now()
    expect(r.e.queue.item('alpha', item.accepted.seq)!.delivered).toBe(true)
    // Keep a different, still-open Pair's wait current, including after each
    // Progress. It must never become the blocked Head's reason or identity.
    r.n.waiting(later, 'covered-held', { row: 'working', adWait: 'turn_running' })
    await advance(r, DELIVERY_ROW_POLL_MS)
    expect(s.item().delivered).toBe(false)
    expect(r.posts().map(post => post.text)).toEqual([initialNotice])
  }
  const deadline = lastProgressAt + DELIVERY_STUCK_AFTER_MS
  await advance(r, deadline - r.clock.now() - 1)
  expect(r.posts().map(post => post.text)).toEqual([initialNotice])
  expect(r.e.queue.openCount('alpha')).toBe(2)
  expect(r.e.queue.item('alpha', laterPair.seq)!.delivered).toBe(false)
  const expected = formatPersonaNotice(r.n.config.personas[0]!, buildDeliveryStuckNotice(r.n.ref(), 'alpha', 2,
    deadline - s.item().accepted.received_at, 'stalled', 1, false, undefined,
    { ts: s.item().accepted.ts!, stallMs: DELIVERY_STUCK_AFTER_MS, reason: { kind: 'wait', engine: 'held' } }))
  await advance(r, 1 + DELIVERY_ROW_POLL_MS)
  expect(r.posts().map(post => post.text)).toEqual([initialNotice, expected])
  expect(r.posts()[1]!.text).toContain(`Head Slack ts ${s.item().accepted.ts}`)
  expect(r.posts()[1]!.text).toContain('Reason: held.')
  expect(r.posts()[1]!.text).not.toContain('turn_running')
  expect(r.posts()[1]!.text).not.toContain('covered-held')
  r.n.waiting(later, 'covered-held', { row: 'working', adWait: 'compaction' })
  await advance(r, 30 * 60_000)
  expect(r.posts().map(post => post.text)).toEqual([initialNotice, expected])
  expect(s.calls.sendKeysCalls).toEqual([])
  // SR-15's recovery sweep revalidates durable custody once, even when the
  // Head is blocked; it makes no routine poll or new admission afterward.
  expect(s.calls.getDeliveryCalls).toEqual([{ caller_uuid: s.item().records.find((record): record is SubmittedRecord => record.kind === 'submitted')!.caller_uuid,
    delivery_request_id: `cscb/alpha/oracle/${s.seq}` }])
  expect(JSON.stringify(r.n.h.allPosts())).not.toContain('private burst body')
  expect(JSON.stringify(r.n.h.allPosts())).not.toContain('private held Pair body')
  assertPrivate(s)
})

test.each(['next_step', 'after_turn'] as const)('live burst reporting (%s) keeps a blocked Head separate from the oldest Pair wait', async timing => {
  let r!: StallOracleHarness, finishSecond = false
  const client = makeStubClient({
    getFn: () => r.e.p().row,
    sendKeysFn: () => { throw new Error('seeded custody must never be sent again') },
    getDeliveryFn: pair => cannedDeliveryLookup(pair.delivery_request_id === 'stall-pair-2' && finishSecond
      ? cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'delivered', wait: null })
      : cannedBusyResult({ class: 'queued', final: false, reason: 'agent_busy', wait: {
        reason: pair.delivery_request_id === 'stall-pair-2' ? 'compaction' : 'readiness_unknown', since: '1970-01-01T00:00:00.000Z',
      } })),
  })
  r = await makeStallOracleHarness({ busySendTiming: () => timing, clientFor: async () => client }); runs.push(r)
  r.e.p().row.busy_send = 'covered'; r.e.p().row.state = 'working'
  const items: QueueItem[] = []
  for (let seq = 1; seq <= 3; seq++) {
    const item = await r.e.accept(`private live burst ${seq}`); items.push(item)
    await r.e.queue.append('alpha', { v: 1, kind: 'submitted', seq: item.accepted.seq, attempt: 1, part: 1, at: r.clock.now(),
      caller_uuid: r.e.queue.callerUuid!(), delivery_request_id: `stall-pair-${seq}`,
      instance_id: r.e.p().row.instance_id, session_id: r.e.p().row.session_id })
  }
  await r.e.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq: items[0]!.accepted.seq, attempt: 1, at: r.clock.now(), reason: 'cant_send:text_bytes' })
  await r.e.tick(); await r.n.flush()
  expect(r.posts()).toHaveLength(1)
  expect(r.e.engine.status('alpha')?.adWait).toBe('compaction')
  const ownWait = () => r.e.events.filter(event => event.type === 'waiting' && event.seq === items[0]!.accepted.seq).at(-1)
  expect(ownWait()).toMatchObject({ reason: 'held', status: { seq: items[0]!.accepted.seq, adWait: undefined } })
  await advance(r, DELIVERY_STUCK_AFTER_MS - DELIVERY_ROW_POLL_MS * 2)
  finishSecond = true
  await r.e.advance(DELIVERY_ROW_POLL_MS * 2); await r.n.flush()
  expect(r.e.queue.item('alpha', items[1]!.accepted.seq)!.delivered).toBe(true)
  expect(r.e.engine.status('alpha')?.adWait).toBe('readiness_unknown')
  const progressedAt = r.clock.now()
  await advance(r, DELIVERY_STUCK_AFTER_MS - DELIVERY_ROW_POLL_MS - 1)
  expect(r.posts()).toHaveLength(1)
  await advance(r, DELIVERY_ROW_POLL_MS * 2)
  expect(r.posts()).toHaveLength(2)
  expect(r.posts()[1]!.text).toContain(`Head Slack ts ${items[0]!.accepted.ts}`)
  expect(r.posts()[1]!.text).toContain('Reason: held.')
  expect(r.posts()[1]!.text).not.toMatch(/compaction|readiness_unknown|agent-director wait=/)
  expect(r.clock.now() - progressedAt).toBeGreaterThanOrEqual(DELIVERY_STUCK_AFTER_MS)
  expect(ownWait()).toMatchObject({ reason: 'held', status: { adWait: undefined } })
})

test('a per-path notice for another item cannot suppress this Head', async () => {
  const s = await stalled({ name: 'different item', mode: 'local-hold', covered: false, reason: 'held' })
  const other = await s.r.e.accept('private successor body')
  // Exercise the real first-retype reporting boundary for B, while A remains Head.
  s.r.n.reporting.engineEvent({ type: 'first-unconfirmed-retype', key: 'alpha', seq: other.accepted.seq, part: 1, count: 1 })
  await s.r.n.flush()
  expect(s.r.posts()).toHaveLength(1)
  expect(s.r.posts()[0]!.text).toBe(formatPersonaNotice(s.r.n.config.personas[0]!, buildMessageNotTakenInNotice(s.r.n.ref(), 'interject')))
  await advance(s.r, DELIVERY_STUCK_AFTER_MS + DELIVERY_ROW_POLL_MS)
  expect(s.r.posts()).toHaveLength(2)
  expect(s.r.posts()[1]!.text).toContain(`Head Slack ts ${s.item().accepted.ts}`)
  assertPrivate(s)
})

test('slow but moving Typed receipt waits never post', async () => {
  const r = await makeStallOracleHarness(); runs.push(r)
  const item = await r.e.accept('private receipt body', 'alpha', ['one', 'two', 'three', 'four'])
  r.e.p().autoReceipt = false
  // Working extends the receipt window; each exact native receipt is still
  // credited through the production transcript adapter, never a fake wait.
  const { appendTranscript, promptEntry } = await import('./test-helpers/working-row-panes.ts')
  for (const part of item.fixed?.parts ?? r.e.queue.item('alpha', item.accepted.seq)!.fixed!.parts) {
    r.e.p().row.state = 'waiting'; await r.e.tick()
    await advance(r, DELIVERY_ROW_POLL_MS)
    r.e.p().row.state = 'working'
    await advance(r, DELIVERY_STUCK_AFTER_MS - DELIVERY_ROW_POLL_MS * 3)
    expect(r.posts()).toEqual([])
    appendTranscript(r.e.p().path, [promptEntry(part)])
    await advance(r, DELIVERY_ROW_POLL_MS)
  }
  r.e.p().row.state = 'waiting'
  await r.e.until(() => r.e.queue.openCount('alpha') === 0)
  expect(r.posts()).toEqual([])
  assertNoLeak(r.n.h.allPosts())
})

test.each(['prepare', 'own-row read'] as const)('a pending %s cannot stop the independent reporting deadline', async pending => {
  let release!: () => void, entered = false
  const blocked = new Promise<void>(resolve => { release = resolve })
  let r!: StallOracleHarness
  const adCalls = makeStubCallLog()
  const client = makeStubClient(adCalls)
  client.get = async params => { adCalls.getCalls.push(params); entered = true; await blocked; return r.e.p().row }
  r = await makeStallOracleHarness(pending === 'prepare'
    ? { prepare: async () => { entered = true; await blocked } }
    : { clientFor: async () => client })
  runs.push(r)
  const accepted = await r.e.queue.accept('alpha', slackInput({ text: 'private pending body' }))
  if (accepted.status !== 'accepted') throw new Error('pending fixture acceptance failed')
  if (pending !== 'prepare') await r.e.queue.append('alpha', fixedRecord(accepted.seq))
  const work = r.e.tick()
  try {
    await r.clock.flush()
    expect(entered).toBe(true)
    const calls = r.e.calls.length
    const gets = adCalls.getCalls.length
    await r.clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(r.posts()).toEqual([])
    await r.clock.advance(1 + DELIVERY_ROW_POLL_MS)
    expect(r.posts()).toHaveLength(1)
    expect(r.posts()[0]!.text).toContain(`Head Slack ts ${accepted.item!.accepted.ts}`)
    expect(r.posts()[0]!.text).toContain('Reason: state')
    await r.clock.advance(30 * 60_000)
    expect(r.posts()).toHaveLength(1)
    expect(r.e.calls).toHaveLength(calls) // reporting cannot poll AD or type
    expect(adCalls.getCalls).toHaveLength(gets)
    expect(adCalls.sendKeysCalls).toEqual([])
    expect(adCalls.readPaneCalls).toEqual([])
    assertNoLeak({ posts: r.n.h.allPosts(), logs: r.n.logs })
    expect(JSON.stringify(r.n.h.allPosts())).not.toContain('private pending body')
  } finally {
    r.e.p().held = true; release(); await work
  }
})

test('a live first-retype notice wins; a historical noticed record after restart does not', async () => {
  const r = await makeStallOracleHarness(); runs.push(r)
  const item = await r.e.queue.accept('alpha', slackInput({ text: 'private unconfirmed body' }))
  if (item.status !== 'accepted') throw new Error('retype fixture acceptance failed')
  await r.e.queue.append('alpha', fixedRecord(item.seq))
  r.e.p().autoReceipt = false
  await r.e.tick()
  await r.e.until(() => r.posts().length > 0, RECEIPT_WAIT_MS * 3 + RETYPE_BACKOFF_MS[0]! + DELIVERY_ROW_POLL_MS * 4)
  expect(r.posts().map(p => p.text)).toEqual([formatPersonaNotice(r.n.config.personas[0]!, buildMessageNotTakenInNotice(r.n.ref(), 'U0TEST001'))])
  expect(r.e.records().filter(record => record.kind === 'noticed')).toHaveLength(1)
  // Keep the existing per-item notice, then prove it suppresses this Stall.
  await advance(r, DELIVERY_STUCK_AFTER_MS * 2)
  expect(r.posts()).toHaveLength(1)
  r.e.p().held = true
  await r.restart()
  expect(r.posts()).toEqual([])
  await advance(r, DELIVERY_STUCK_AFTER_MS - 1)
  expect(r.posts()).toEqual([])
  await advance(r, 1 + DELIVERY_ROW_POLL_MS)
  expect(r.posts()).toHaveLength(1)
  expect(r.posts()[0]!.text).toContain(`Head Slack ts ${item.item!.accepted.ts}`)
  expect(r.e.records().filter(record => record.kind === 'noticed')).toHaveLength(1)
  assertNoLeak({ posts: r.n.h.allPosts(), logs: r.n.logs })
})

test('a first-retype notice falling due after the backstop still posts', async () => {
  const s = await stalled({ name: 'late per-path', mode: 'local-hold', covered: false, reason: 'held' }), { r } = s
  await advance(r, DELIVERY_STUCK_AFTER_MS + DELIVERY_ROW_POLL_MS)
  expect(r.posts()).toHaveLength(1)
  r.e.p().autoReceipt = false; r.e.p().held = false
  await r.e.tick()
  await r.e.until(() => r.e.records().some(record => record.kind === 'noticed'), RECEIPT_WAIT_MS * 3 + RETYPE_BACKOFF_MS[0]! + DELIVERY_ROW_POLL_MS * 4)
  await r.n.flush()
  expect(r.posts()).toHaveLength(2)
  expect(r.posts()[1]!.text).toBe(formatPersonaNotice(r.n.config.personas[0]!, buildMessageNotTakenInNotice(r.n.ref(), 'U0TEST001')))
  await advance(r, 30 * 60_000)
  expect(r.posts()).toHaveLength(2)
  assertPrivate(s)
})
