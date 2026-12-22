/** Recorded test-101 diagnostics and synthetic AD/subagent proof; no native agent or credentials. */
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertDenialEligible, assertSubagentProvenGone, denyClickToken } from './integration/fixtures/real-case-assertions.ts'
import { DELIVERY_STUCK_AFTER_MS } from '../src/delivery-constants.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runFixture } from './test-helpers/test33-receipt-boundary.ts'
import { makeDeliveryNoticeHarness } from './test-helpers/delivery-notices.ts'
import { holdFirstSync } from './test-helpers/durable-io.ts'
import { fixedRecord, deliveredRecord } from './test-helpers/delivery-queue.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const INSTANCE = 'cscb_busy'
const TOKEN = '0d6f6c1e-8a2b-4c3d-9e4f-5a6b7c8d9e0f'
const click = (actionId = `perm_deny_${INSTANCE}_${TOKEN}`, actions?: unknown[]) => ({
  label: 'busy', interactive: { type: 'block_actions', user: { id: 'U0BUSY' }, channel: { id: 'D0BUSY' },
    message: { ts: '1.000001' }, actions: actions ?? [{ type: 'button', action_id: actionId, value: 'deny' }] } })
const permission = (changes: Record<string, unknown> = {}) => ({
  request_token: TOKEN, request_id: 7, tool_name: 'Bash', tool_input: '{"command":"printf subagent-deny-probe"}',
  requested_at: '2026-11-21T04:57:18.900Z', decision: 'deny', decision_reason: null, decided_at: '2026-11-21T04:57:19.400Z',
  delivery: 'delivered', proven_gone_at: '2026-11-21T04:57:22.230Z', proven_gone_how: 'turn_end', unproven_since: null, ...changes })
const row = (changes: Record<string, unknown> = {}) => ({
  instance_id: INSTANCE, state: 'waiting', permission_requests: [], unproven_requests: [], ...changes })

test('deny click token is the trailing request token of this instance\'s Deny action', () => {
  expect(denyClickToken(click(), INSTANCE)).toBe(TOKEN)
  // The instance itself may hold underscores; the prefix, not a split, finds the token.
  expect(denyClickToken(click(`perm_deny_cscb_two_part_${TOKEN}`), 'cscb_two_part')).toBe(TOKEN)
})

test.each([
  ['allow action', click(`perm_allow_${INSTANCE}_${TOKEN}`), 'not a Deny for this instance'],
  ['another instance', click(`perm_deny_cscb_other_${TOKEN}`), 'not a Deny for this instance'],
  ['prefix-sharing instance', click(`perm_deny_${INSTANCE}_x_${TOKEN}`), 'no request token'],
  ['no token', click(`perm_deny_${INSTANCE}_`), 'no request token'],
  ['two actions', click('', [{ action_id: `perm_deny_${INSTANCE}_${TOKEN}` }, { action_id: `perm_deny_${INSTANCE}_${TOKEN}` }]), 'no single action'],
  ['no actions', click('', []), 'no single action'],
  ['unreadable', undefined, 'no single action'],
] as const)('deny click token rejects %s', (_name, value, reason) => {
  expect(() => denyClickToken(value, INSTANCE)).toThrow(reason)
})

test('regression: AD >= 0.18 proves the denied Claude subagent request gone at turn end and the row holds no dialog', () => {
  expect(assertSubagentProvenGone(TOKEN, permission(), row(), INSTANCE))
    .toEqual({ proven_gone_at: '2026-11-21T04:57:22.230Z', decided_at: '2026-11-21T04:57:19.400Z' })
})

test.each([
  // AD 0.17 kept a denied subagent request unproven until the agent ended.
  ['AD 0.17 hold: never proven', permission({ proven_gone_at: null, proven_gone_how: null, unproven_since: '2026-11-21T04:57:19.500Z' }), row({ unproven_requests: [permission({ proven_gone_at: null, proven_gone_how: null })] }), 'not proven gone at turn end'],
  ['proven by agent end', permission({ proven_gone_how: 'agent_gone' }), row(), 'not proven gone at turn end'],
  ['proven without a time', permission({ proven_gone_at: null }), row(), 'not proven gone at turn end'],
  ['proven at an unreadable time', permission({ proven_gone_at: 'later' }), row(), 'not proven gone at turn end'],
  ['still unproven since', permission({ unproven_since: '2026-11-21T04:57:19.500Z' }), row(), 'not proven gone at turn end'],
  ['unproven_since missing', (({ unproven_since: _, ...rest }) => rest)(permission()), row(), 'not proven gone at turn end'],
  ['allowed request', permission({ decision: 'allow' }), row(), 'not recorded as denied'],
  ['undecided request', permission({ decision: null }), row(), 'not recorded as denied'],
  ['main-agent probe', permission({ tool_input: '{"command":"printf permission-probe"}' }), row(), 'not the subagent probe'],
  ['another token', permission({ request_token: 'other' }), row(), 'wrong token'],
  ['row still holds a request', permission(), row({ unproven_requests: [{ request_token: 'other' }] }), 'still holds an unproven request'],
  ['row without the unproven list', permission(), (({ unproven_requests: _, ...rest }) => rest)(row()), 'still holds an unproven request'],
  ['row at a prompt', permission(), row({ state: 'check_permission' }), 'not the waiting persona'],
  ['row working', permission(), row({ state: 'working' }), 'not the waiting persona'],
  ['another row', permission(), row({ instance_id: 'cscb_other' }), 'not the waiting persona'],
] as const)('subagent proof rejects %s', (_name, request, adRow, reason) => {
  expect(() => assertSubagentProvenGone(TOKEN, request, adRow, INSTANCE)).toThrow(reason)
})

// AD stores created_at in whole seconds; get-permission prints it as RFC 3339.
const open = (changes: Record<string, unknown> = {}) => permission({ requested_at: '2026-11-21T04:57:18Z', decision: null,
  decision_reason: null, decided_at: null, proven_gone_at: null, proven_gone_how: null, unproven_since: '2026-11-21T04:57:18Z', ...changes })
const REQUESTED_MS = Date.parse('2026-11-21T04:57:18Z')

test('regression: Deny waits until the request\'s recorded second has passed (AD turn_end cuts at the hook\'s whole second)', () => {
  expect(assertDenialEligible(TOKEN, open(), REQUESTED_MS + 1000))
    .toEqual({ requested_at: '2026-11-21T04:57:18Z', denied_after_ms: REQUESTED_MS + 1000 })
  expect(() => assertDenialEligible(TOKEN, open(), REQUESTED_MS + 2500)).not.toThrow()
  // Same second as the request: a SubagentStop starting now could not prove it.
  for (const now of [REQUESTED_MS, REQUESTED_MS + 1, REQUESTED_MS + 999])
    expect(() => assertDenialEligible(TOKEN, open(), now)).toThrow('denial pending')
  // A fractional requested_at still compares by its whole second.
  expect(() => assertDenialEligible(TOKEN, open({ requested_at: '2026-11-21T04:57:18.900Z' }), REQUESTED_MS + 999)).toThrow('denial pending')
  expect(() => assertDenialEligible(TOKEN, open({ requested_at: '2026-11-21T04:57:18.900Z' }), REQUESTED_MS + 1000)).not.toThrow()
})

test.each([
  ['another token', open({ request_token: 'other' }), 'wrong token'],
  ['main-agent probe', open({ tool_input: '{"command":"printf permission-probe"}' }), 'not the subagent probe'],
  ['already decided', open({ decision: 'deny' }), 'no longer open'],
  ['already proven', open({ proven_gone_at: '2026-11-21T04:57:19Z' }), 'no longer open'],
  ['requested_at missing', open({ requested_at: null }), 'no readable requested_at'],
  ['requested_at unreadable', open({ requested_at: 'soon' }), 'no readable requested_at'],
  ['unreadable read', undefined, 'wrong token'],
] as const)('denial eligibility rejects %s', (_name, request, reason) => {
  expect(() => assertDenialEligible(TOKEN, request, REQUESTED_MS + 5000)).toThrow(reason)
})

function files(values: { click?: unknown; request?: unknown; row?: unknown }) {
  const root = mkdtempSync(join(tmpdir(), 'subagent-proof-')); roots.push(root)
  const path = (name: string, value: unknown) => {
    const file = join(root, name)
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
  return { root, click: path('deny-click.json', values.click ?? click()),
    request: path('denied-request.json', values.request ?? permission()), row: path('denied-row.json', values.row ?? row()) }
}
const cli = (h: ReturnType<typeof files>, command: string, ...args: string[]) =>
  runFixture('fixtures/real-case-assertions.ts', [command, h.root, 'busy', join(h.root, 'shim.log'), h.root, ...args])

// f1fe5ce3 heavy matrix job 3, run.log lines 21784-21785, 21814, 21817,
// 21819-21820, 21822, kept verbatim; all other lines trimmed. Remove only the
// failure printer's server.log gutter at replay. The AD proof supplies the
// real closeout time; click/request/row envelopes below are synthetic.
const dialogHoldFixture = readFileSync(join(import.meta.dir, 'fixtures/test-101-dialog-hold.log'), 'utf8').split('\n')
const recorded = (prefix: string) => JSON.parse(dialogHoldFixture.find(line => line.startsWith(prefix))!.slice(prefix.length))
const settled = recorded('recorded: denied subagent settled ')
const gone = recorded('recorded: denied subagent request proven gone at turn end ')
const dialogHoldLog = dialogHoldFixture.filter(line => line.startsWith('  | ')).map(line => line.slice(4)).join('\n') + '\n'
const reminderDelivery = dialogHoldLog.split('\n').find(line => line.includes('message-delivered:') && line.includes('source=interject'))!
const reminderNotice = dialogHoldLog.split('\n').find(line => line.includes('delivery-stuck:'))!
function dialogHoldReplay(log = dialogHoldLog, requestChanges: Record<string, unknown> = {}) {
  const h = files({ click: click(`perm_deny_${INSTANCE}_${settled.request_token}`),
    request: permission({ request_token: settled.request_token, requested_at: '2026-11-24T09:06:24Z', ...gone, ...requestChanges }) })
  writeFileSync(join(h.root, 'server.log'), log)
  // This measured historical fixture explicitly ran test-101's lowered threshold.
  writeFileSync(join(h.root, 'config.json'), JSON.stringify({ test_timer_overrides: { delivery_stuck_after_ms: 3000 } }))
  return { ...h, run: () => cli(h, 'no-stuck', h.click, h.request, h.row) }
}

test('regression: test-101 permits the recorded pre-proof reply-reminder dialog hold with one post-proof delivery', async () => {
  const result = await dialogHoldReplay().run()
  expect(result).toMatchObject({ code: 0, err: [] })
})

function completedStall(identity: string, receivedAt: number, threshold: number) {
  const line = (at: number, kind: string, detail = '') => `[${new Date(at).toISOString()}] [slack] ${kind}: ${identity}${detail}\n`
  return line(receivedAt, 'message-received')
    + line(receivedAt + threshold, 'delivery-stuck', ` reason=covered-held age_ms=${threshold} ad_wait=turn_running`)
    + line(receivedAt + threshold + 1000, 'message-delivered', ` at=${receivedAt + threshold + 1000} wait_ms=${threshold + 1000}`)
}

test('round 3 mixed history keeps earlier completed Stalls outside the later denied-dialog proof', async () => {
  const identity = 'persona="busy" (key=busy) source=slack chat_id="D0BUSY" ts="1795511160.000001" sender_id="U0BUSY"'
  const earlier = completedStall(identity, Date.parse('2026-11-24T09:06:00Z'), 3000)
  const h = dialogHoldReplay(earlier + dialogHoldLog), result = await h.run()
  expect(result).toMatchObject({ code: 0, err: [] })
  assertNoLeak({ earlier, result })
})

test('round 3 an item accepted after denied-dialog proof gets the general Head/Stall checks', async () => {
  const identity = 'persona="busy" (key=busy) source=slack chat_id="D0BUSY" ts="1795511220.000001" sender_id="U0BUSY"'
  const later = completedStall(identity, Date.parse('2026-11-24T09:07:00Z'), 3000)
  const h = dialogHoldReplay(dialogHoldLog + later), result = await h.run()
  expect(result).toMatchObject({ code: 0, err: [] })
  assertNoLeak({ later, result })
})

test('SR-16 accepts the measured full-Stall report during permission hold without requiring a future AD proof', async () => {
  const h = dialogHoldReplay()
  expect(await cli(h, 'no-stuck')).toMatchObject({ code: 0, err: [] })
})

test('SR-16 rejects a report for a second reminder still behind the open Head', async () => {
  const second = dialogHoldLog.split('\n').filter(line => line.includes('source=interject'))
    .map(line => line.replace('ts="1795511186.855000"', 'ts="1795511186.856000"')).join('\n')
  expect((await dialogHoldReplay(dialogHoldLog + second + '\n').run()).code).toBe(1)
})

test('no-stuck passes with no notices, with and without the scoped AD proof', async () => {
  const h = dialogHoldReplay(dialogHoldLog.replace(reminderNotice + '\n', ''))
  expect((await h.run()).code).toBe(0)
  expect((await cli(h, 'no-stuck')).code).toBe(0)
})

test.each([
  ['missing proof', { proven_gone_at: null }],
  ['unreadable proof', { proven_gone_at: 'later' }],
  ['another request', { request_token: TOKEN }],
  ['still held', { unproven_since: gone.decided_at }],
  ['missing request onset', { requested_at: null }],
  ['unreadable request onset', { requested_at: 'later' }],
  ['request onset after proof', { requested_at: '2026-11-24T09:07:00Z' }],
] as const)('scoped no-stuck rejects %s', async (_name, requestChanges) => {
  expect((await dialogHoldReplay(dialogHoldLog, requestChanges).run()).code).toBe(1)
})

test.each([
  ['another reason', dialogHoldLog.replace('reason=dialog-hold', 'reason=receipt-wait')],
  ['accepted after proof', dialogHoldLog.replace('09:06:26.859Z', '09:06:30.174Z')],
  ['accepted exactly at proof', dialogHoldLog.replace('09:06:26.859Z', '09:06:30.173Z')],
  ['never delivered', dialogHoldLog.replace(reminderDelivery + '\n', '')],
  ['delivered twice', dialogHoldLog + reminderDelivery + '\n'],
  ['delivered before proof', dialogHoldLog.replace('09:06:43.906Z', '09:06:30.172Z').replace('at=1795511203906', 'at=1795511190172')],
  ['a second stuck item without its own delivery', dialogHoldLog + reminderNotice.replace('ts="1795511186.855000"', 'ts="1795511186.856000"') + '\n'],
  ['missing acceptance', dialogHoldLog.replace(/^.*message-received:.*source=interject.*\n/m, '')],
  ['another delivery identity', dialogHoldLog.replace(reminderDelivery, reminderDelivery.replace('ts="1795511186.855000"', 'ts="1795511186.856000"'))],
  ['another persona', dialogHoldLog.replaceAll('(key=busy)', '(key=other)')],
] as const)('scoped no-stuck rejects %s', async (_name, log) => {
  expect((await dialogHoldReplay(log).run()).code).toBe(1)
})

function stallReplay(options: { afterMs?: number; duplicate?: boolean; wrongItem?: boolean; progressAt?: number; published?: boolean } = {}) {
  const h = files({}), start = REQUESTED_MS
  const identity = 'persona="busy" (key=busy) source=slack chat_id="D0BUSY" ts="1797000043.173039" sender_id="U0BUSY"'
  const line = (at: number, kind: string, body: string) => `[${new Date(at).toISOString()}] [slack] ${kind}: ${body}`
  const after = options.afterMs ?? DELIVERY_STUCK_AFTER_MS
  const notice = line(start + after, 'delivery-stuck', `${options.wrongItem ? identity.replace('1797000043.173039', '1797000043.999999') : identity} reason=covered-held age_ms=${after} ad_wait=turn_running`)
  const predecessor = identity.replace('1797000043.173039', '1797000043.173038')
  const log = [
    ...(options.published ? [line(start - 1, 'message-received', predecessor)] : []),
    line(start, 'message-received', identity),
    ...(options.published ? [line(start + options.progressAt!, 'message-delivered',
      `${predecessor} at=${start + options.progressAt!} wait_ms=${options.progressAt! + 1}`)] : []), notice,
    ...(options.duplicate ? [line(start + after + 1, 'delivery-stuck', `${identity} reason=covered-held age_ms=${after + 1} ad_wait=compaction`)] : [])].join('\n') + '\n'
  writeFileSync(join(h.root, 'server.log'), log)
  if (options.progressAt !== undefined) {
    mkdirSync(join(h.root, 'queue'))
    writeFileSync(join(h.root, 'queue/busy.jsonl'), [
      ...(options.published ? [{ v: 1, kind: 'accepted', seq: 1, source: 'slack', channel: 'D0BUSY',
        ts: '1797000043.173038', user: 'U0BUSY', received_at: start - 1 }] : []),
      { v: 1, kind: 'accepted', seq: options.published ? 2 : 1, source: 'slack', channel: 'D0BUSY', ts: '1797000043.173039', user: 'U0BUSY', received_at: start },
      // A preceding completion diagnostic proves this Progress was observed;
      // neither its timestamp nor merged journal position proves that alone.
      { v: 1, kind: 'delivered', seq: 1, part: 1, at: start + options.progressAt },
    ].map(row => JSON.stringify(row)).join('\n') + '\n')
  }
  return { ...h, log, run: () => cli(h, 'no-stuck') }
}

test('SR-16 permission hold accepts one report naming its item after 300 seconds without Progress', async () => {
  const h = stallReplay(), result = await h.run()
  expect(result).toMatchObject({ code: 0, err: [] })
  assertNoLeak({ log: h.log, result })
})

test.each([
  ['early', { afterMs: DELIVERY_STUCK_AFTER_MS - 1 }, 'before a full no-Progress Stall'],
  ['duplicate in the same Stall', { duplicate: true }, 'second Delivery stuck'],
  ['another item', { wrongItem: true }, 'lacks one exact acceptance'],
  ['part Progress less than 300 seconds ago', { progressAt: DELIVERY_STUCK_AFTER_MS - 1, published: true }, 'before a full no-Progress Stall'],
])('SR-16 permission hold rejects a report that is %s', async (_label, options, reason) => {
  const h = stallReplay(options), result = await h.run()
  expect(result.code).toBe(1)
  expect(result.err.join(' ')).toContain(reason)
  assertNoLeak({ log: h.log, result })
})

test('SR-16 a full new Stall after durable part Progress may report again for the same open item', async () => {
  const h = stallReplay({ afterMs: DELIVERY_STUCK_AFTER_MS * 2, progressAt: DELIVERY_STUCK_AFTER_MS })
  // An earlier report belongs to the Stall before the durable part arrived.
  const beforeProgress = h.log.split('\n').find(line => line.includes('delivery-stuck:'))!
    .replace(new Date(REQUESTED_MS + DELIVERY_STUCK_AFTER_MS * 2).toISOString(), new Date(REQUESTED_MS + DELIVERY_STUCK_AFTER_MS).toISOString())
  // Put Progress one ms after that first report and a full interval before the second.
  const records = readFileSync(join(h.root, 'queue/busy.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  records[1].at++
  writeFileSync(join(h.root, 'queue/busy.jsonl'), records.map(record => JSON.stringify(record)).join('\n') + '\n')
  const final = h.log.replace(new Date(REQUESTED_MS + DELIVERY_STUCK_AFTER_MS * 2).toISOString(), new Date(REQUESTED_MS + DELIVERY_STUCK_AFTER_MS * 2 + 1).toISOString())
  writeFileSync(join(h.root, 'server.log'), beforeProgress + '\n' + final)
  expect(await h.run()).toMatchObject({ code: 0, err: [] })
})

// b.vz9: journal clocks precede the diagnostic lines. The initial case pins
// the recorded 27.027 / 27.030 / 30.029 timestamps (a 2,999 ms log gap).
const CLOCK_RACE_THRESHOLD_MS = 3000 // test-101's explicit timer override
function clockRaceReplay(boundary: 'acceptance' | 'successor' | 'progress', early = false) {
  const h = files({}), journalAt = Date.parse('2026-12-15T09:55:27.027Z')
  const accepted = (seq: number, received_at: number) => ({ v: 1, kind: 'accepted', seq,
    source: 'slack', channel: 'D0BUSY', ts: seq === 1 ? '1797328526.990741' : '1797328526.990742',
    user: 'U0BUSY', received_at })
  const identity = (a: ReturnType<typeof accepted>) =>
    `persona="busy" (key=busy) source=slack chat_id="${a.channel}" ts="${a.ts}" sender_id="${a.user}"`
  const line = (at: number, kind: string, body: string) => `[${new Date(at).toISOString()}] [slack] ${kind}: ${body}`
  const predecessor = accepted(1, journalAt - 1000)
  // In the Progress case, the successor arrives after durable completion but
  // before its log line: only the late diagnostic would extend that Stall.
  const inputAt = boundary === 'progress' ? journalAt + 1 : journalAt - 100
  const head = boundary === 'acceptance' ? accepted(1, journalAt) : accepted(2, inputAt)
  const bound = boundary === 'progress' ? inputAt : journalAt
  const stuckAt = bound + CLOCK_RACE_THRESHOLD_MS + (early ? -1 : boundary === 'progress' ? 0 : 2)
  const records: unknown[] = boundary === 'acceptance' ? [head] : [predecessor, head,
    { v: 1, kind: 'delivered', seq: predecessor.seq, part: 1, at: journalAt }]
  const log = [
    ...(boundary === 'acceptance' ? [] : [line(predecessor.received_at, 'message-received', identity(predecessor))]),
    line(boundary === 'acceptance' ? journalAt + 3 : inputAt, 'message-received', identity(head)),
    ...(boundary === 'acceptance' ? [] : [line(journalAt + 3, 'message-delivered',
      `${identity(predecessor)} at=${journalAt + 2} wait_ms=1002`)]),
    line(stuckAt, 'delivery-stuck', `${identity(head)} reason=covered-held age_ms=${stuckAt - head.received_at} ad_wait=dialog`),
  ].join('\n') + '\n'
  mkdirSync(join(h.root, 'queue'))
  writeFileSync(join(h.root, 'queue/busy.jsonl'), records.map(record => JSON.stringify(record)).join('\n') + '\n')
  writeFileSync(join(h.root, 'server.log'), log)
  writeFileSync(join(h.root, 'config.json'), JSON.stringify({ test_timer_overrides: { delivery_stuck_after_ms: CLOCK_RACE_THRESHOLD_MS } }))
  return { ...h, log, run: () => cli(h, 'no-stuck') }
}

test.each(['acceptance', 'successor', 'progress'] as const)('b.vz9 no-stuck bounds %s before its late log line', async boundary => {
  const h = clockRaceReplay(boundary), result = await h.run()
  expect(result).toMatchObject({ code: 0, err: [] })
  assertNoLeak({ log: h.log, result })
})

test.each(['acceptance', 'successor', 'progress'] as const)('b.vz9 no-stuck rejects %s one ms before the journal bound permits', async boundary => {
  const h = clockRaceReplay(boundary, true), result = await h.run()
  expect(result.code).toBe(1)
  expect(result.err.join(' ')).toContain('before a full no-Progress Stall')
  assertNoLeak({ log: h.log, result })
})

test.each([['one notice', 1, false], ['two notices', 2, false], ['one notice after compaction', 1, true]] as const)(
  'b.vz9 replays %s across delayed part publication', async (_label, count, compact) => {
  const held = holdFirstSync(path => path.endsWith('/alpha.jsonl'), { armed: false })
  const n = await makeDeliveryNoticeHarness({ fs: held.io.fs })
  const push = n.logs.push.bind(n.logs)
  n.logs.push = (...lines) => push(...lines.map(line => `[${new Date(n.h.clock.now()).toISOString()}] ${line}`))
  try {
    const item = await n.accept()
    n.reporting.received(n.alpha, item)
    await n.queue.append(n.alpha, fixedRecord(item.accepted.seq, ['one', 'two']))
    if (compact) {
      await n.queue.append(n.alpha, { v: 1, kind: 'submitted', seq: item.accepted.seq, attempt: 1, part: 1,
        at: n.h.clock.now(), caller_uuid: n.queue.callerUuid!(), delivery_request_id: 'cscb/alpha/compaction/1',
        instance_id: 'cscb_alpha', session_id: 'compaction-session' })
      const tail = await n.accept({ ts: '1700000000.000002', key: { chat_id: 'C0TEST001', ts: '1700000000.000002' } })
      n.reporting.received(n.alpha, tail)
    }
    await n.h.clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
    held.state.armed = true
    const append = n.queue.append(n.alpha, deliveredRecord(item.accepted.seq, n.h.clock.now()))
    await held.reached()
    expect(n.queue.item(n.alpha, item.accepted.seq)!.records.some(r => r.kind === 'delivered')).toBe(false)
    await n.h.clock.advance(1)
    expect(n.logs.filter(line => line.includes('delivery-stuck:'))).toHaveLength(1)
    held.gate.release()
    await append
    await n.flush()
    if (count === 2) await n.h.clock.advance(DELIVERY_STUCK_AFTER_MS)
    expect(n.logs.filter(line => line.includes('delivery-stuck:'))).toHaveLength(count)
    const replay = () => runFixture('fixtures/real-case-assertions.ts', ['no-stuck', n.root, n.alpha, join(n.root, 'shim.log'), n.root])
    writeFileSync(join(n.root, 'server.log'), n.logs.join('\n') + '\n')
    const result = await replay()
    expect(result).toMatchObject({ code: 0, err: [] })
    assertNoLeak({ log: n.logs, result })
    if (compact) {
      // Replay captures receipt history. Compaction normalizes acceptances;
      // merging that history must not change the same notice's verdict.
      await n.queue.compact(n.alpha)
      const after = await replay()
      expect(after).toMatchObject({ code: 0, err: [] })
      assertNoLeak(after)
    }
    if (count === 2) {
      // One ambiguous part can account for one reset, not repeated resets.
      const last = n.logs.filter(line => line.includes('delivery-stuck:')).at(-1)!
      const duplicate = last.replace(/^\[[^\]]+\]/, `[${new Date(n.h.clock.now() + DELIVERY_STUCK_AFTER_MS).toISOString()}]`)
      writeFileSync(join(n.root, 'server.log'), [...n.logs, duplicate].join('\n') + '\n')
      const rejected = await replay()
      expect(rejected.code).toBe(1)
      expect(rejected.err.join(' ')).toContain('second Delivery stuck')
      assertNoLeak(rejected)
    }
  } finally { held.gate.release(); await n.cleanup() }
})

test('b.vz9 another persona completion cannot prove local part publication', async () => {
  const h = stallReplay({ progressAt: DELIVERY_STUCK_AFTER_MS - 1 })
  const other = h.log.split('\n')[0]!.replace('message-received:', 'message-delivered:').replace('(key=busy)', '(key=other)')
    .replace(new Date(REQUESTED_MS).toISOString(), new Date(REQUESTED_MS + DELIVERY_STUCK_AFTER_MS - 1).toISOString())
  const log = h.log.replace(/(?=^.*delivery-stuck:)/m, other + '\n')
  writeFileSync(join(h.root, 'server.log'), log)
  const result = await h.run()
  expect(result).toMatchObject({ code: 0, err: [] })
  assertNoLeak({ log, result })
})

test.each([
  ['source', dialogHoldLog.replaceAll('source=interject', 'source=cron')],
  ['sender', dialogHoldLog.replaceAll('sender="reply-reminder"', 'sender="other"')],
])('SR-16 checks exact acceptance and delivery for any item %s', async (_label, log) => {
  expect((await dialogHoldReplay(log).run()).code).toBe(0)
})

test('CLI deny-token prints only the token; subagent-proven-gone records the proof', async () => {
  const h = files({})
  const token = await cli(h, 'deny-token', h.click)
  expect({ code: token.code, out: token.out }).toEqual({ code: 0, out: [TOKEN] })
  const proof = await cli(h, 'subagent-proven-gone', h.click, h.request, h.row)
  expect(proof.code).toBe(0)
  expect(proof.out.join('\n')).toContain('recorded: denied subagent request proven gone at turn end {"proven_gone_at":"2026-11-21T04:57:22.230Z"')
})

test('CLI denial-eligible passes once the recorded second has passed and fails while it has not', async () => {
  const past = files({ request: open() })
  const ok = await cli(past, 'denial-eligible', past.click, past.request)
  expect(ok.code).toBe(0)
  expect(ok.out.join('\n')).toContain('recorded: subagent denial eligible for turn-end proof {"requested_at":"2026-11-21T04:57:18Z"')
  const now = new Date(Date.now() + 60_000).toISOString().replace(/\.\d+Z$/, 'Z')
  const pending = files({ request: open({ requested_at: now }) })
  expect((await cli(pending, 'denial-eligible', pending.click, pending.request)).code).toBe(1)
  const decided = files({ request: open({ decision: 'deny' }) })
  expect((await cli(decided, 'denial-eligible', decided.click, decided.request)).code).toBe(1)
  const unreadable = files({ request: 'nope' })
  expect((await cli(unreadable, 'denial-eligible', unreadable.click, unreadable.request)).code).toBe(1)
})

test.each([
  ['malformed click', { click: '{' }, 'deny-token'],
  ['unproven request', { request: permission({ proven_gone_at: null, proven_gone_how: null }) }, 'subagent-proven-gone'],
  ['unreadable request', { request: 'not json' }, 'subagent-proven-gone'],
  ['unreadable row', { row: '' }, 'subagent-proven-gone'],
  ['allow click', { click: click(`perm_allow_${INSTANCE}_${TOKEN}`) }, 'subagent-proven-gone'],
] as const)('CLI fails on %s', async (_name, values, command) => {
  const h = files(values)
  const result = await cli(h, command, h.click, h.request, h.row)
  expect(result.code).toBe(1)
})

test('test-101 sends its Deny only after the request\'s recorded second has passed', async () => {
  const text = await Bun.file(join(import.meta.dir, 'real-agent/test-101-fmk-real-busy.sh')).text()
  const opened = text.indexOf("case_assert subagent-permission")
  const at = (needle: string) => { const i = text.indexOf(needle, opened); expect(i).toBeGreaterThan(opened); return i }
  const recorded = at('> "${SCENARIO_ROOT}/deny-click.json"')
  const token = at('DENY_TOKEN="$(case_assert deny-token "${SCENARIO_ROOT}/deny-click.json")"')
  const eligible = at("wait_until 10 'subagent request never became eligible for its turn-end proof' denial_eligible")
  const push = at('"${SCENARIO_SLACK_STUB_URL}/_push" > "${SCENARIO_ROOT}/deny-action.json"')
  expect([recorded, token, eligible, push]).toEqual([recorded, token, eligible, push].sort((a, b) => a - b))
  const helper = text.slice(text.indexOf('denial_eligible() {'), eligible)
  expect(helper).toContain('real_ad get-permission --request-token "${DENY_TOKEN}"')
  expect(helper).toContain('case_assert denial-eligible "${SCENARIO_ROOT}/deny-click.json"')
  expect(text.match(/DENY_TOKEN=/g)).toHaveLength(1)
})

test('test-101 proves message eight still open after the kill with the server stopped, and requires recovery to deliver it', async () => {
  const text = await Bun.file(join(import.meta.dir, 'real-agent/test-101-fmk-real-busy.sh')).text()
  const six = text.indexOf('real_wait_delivery "${REAL_KEY}" 6')
  const at = (needle: string) => { const i = text.indexOf(needle, six); expect(i).toBeGreaterThan(six); return i }
  const sleep = "busy_active_tool 'sleep 20 20 20' "
  const order = [
    at('case_check no-stuck'),
    at("real_dm \"${REAL_LABEL}\" 'Run exactly sleep 20 20 20 with Bash now, in the foreground (do not set run_in_background).'"),
    at(`wait_until 180 'recovery sleep never observed active' ${sleep}"\${SCENARIO_ROOT}/recovery-tool.json"`),
    at("real_dm \"${REAL_LABEL}\" 'message held across busy recovery'"),
    at('case_assert accepted 8'),
    // Setup snapshot just before the kill: the sleep has no result yet, and eight is open.
    at(`${sleep}"\${SCENARIO_ROOT}/recovery-tool-at-kill.json"`),
    at('case_check open 8'),
    at('real_kill_and_reconcile "${REAL_KEY}"'),
    at('start_server --live'),
    at('real_wait_relaunch "${REAL_KEY}"'),
    at('real_wait_delivery "${REAL_KEY}" 8'),
  ]
  expect(order).toEqual([...order].sort((a, b) => a - b))
  // The pre-kill snapshot runs once, bare (not retried in a wait), right before the kill.
  expect(text[order[5]! - 1]).toBe('\n')
  const lines = (from: number, to: number) => text.slice(from, to).split('\n').filter(line => line && !line.startsWith('#'))
  expect(lines(order[5]!, order[7]!))
    .toEqual([`${sleep}"\${SCENARIO_ROOT}/recovery-tool-at-kill.json"`, 'case_check open 8', "echo 'recorded: busy kill/recovery started'"])
  // The proof: between the kill (agent killed, server stopped) and the restart,
  // a bare open check must pass, so a completion before the kill fails the run.
  expect(lines(order[7]!, order[8]!)).toEqual([
    'real_kill_and_reconcile "${REAL_KEY}"',
    'case_check open 8',
    "echo 'recorded: message eight open after kill, server stopped'",
  ])
  // real_kill_and_reconcile stops the server, so nothing can complete eight before the check.
  const recovery = await Bun.file(join(import.meta.dir, 'integration/lib/real-recovery.sh')).text()
  const helper = recovery.slice(recovery.indexOf('real_kill_and_reconcile() {'))
  expect(helper.indexOf('_real_checked_kill "${instance}" 1')).toBeGreaterThan(0)
  expect(helper.indexOf('stop_server')).toBeGreaterThan(helper.indexOf('_real_checked_kill "${instance}" 1'))
  expect(helper.slice(0, helper.indexOf('\n}\n'))).not.toContain('start_server')
  // The harness self-check proves open fails for an already completed head.
  const assertions = await Bun.file(join(import.meta.dir, 'integration/fixtures/real-case-assertions.ts')).text()
  expect(assertions).toContain("expectControl('open rejects a head completed before the check',()=>invokeCompact('open','5'),'expected head is already complete')")
  // Nothing new is sent after the eighth DM: recovery must deliver it itself.
  expect(text.slice(order[3]! + 1, order.at(-1)!)).not.toContain('real_dm')
  // The sleep is pre-allowed, so no prompt is left open for the resumed session.
  expect(text).toContain("real_prepare \"${REAL_AGENT_CLAUDE_VERSION:-2.1.296}\" --permission-relay 'Bash(sleep *)'")
  expect(text).not.toContain('permission-probe again')
  // Native Claude blocks a lone foreground `sleep N` with N >= 25: every
  // requested sleep is several arguments or a single one under 25 s.
  for (const [, args] of text.matchAll(/'Run exactly sleep ([\d ]+) with Bash now, in the foreground \(do not set run_in_background\)\.'/g)) {
    const seconds = args!.trim().split(/\s+/).map(Number)
    expect(seconds.length > 1 || seconds[0]! < 25).toBe(true)
  }
  expect([...text.matchAll(/'Run exactly sleep ([\d ]+) with Bash now, in the foreground \(do not set run_in_background\)\.'/g)].map(m => m[1])).toEqual(['20 20 20'])
})

test.each([0,1,2].flatMap(status => (['next_step','after_turn'] as const).map(timing => ({status,timing}))))('test-101 active-tool wrapper handles exit $status, $timing through the actual wait without wall-clock polling',({status,timing})=>{
  const root=mkdtempSync(join(tmpdir(),'busy-active-wrapper-'));roots.push(root)
  const checkpoint=join(root,'checkpoint.json');writeFileSync(checkpoint,'{}')
  const script=readFileSync(join(import.meta.dir,'real-agent/test-101-fmk-real-busy.sh'),'utf8')
  const wrapper=script.match(/^busy_active_tool\(\) \{[\s\S]*?^\}/m)?.[0]
  expect(wrapper).toBeDefined()
  const scenario=readFileSync(join(import.meta.dir,'integration/lib/scenario.sh'),'utf8')
  const polling=['_scenario_poll_until','_scenario_check_timeout','wait_until'].map(name=>{
    const body=scenario.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`,'m'))?.[0]
    expect(body).toBeDefined();return body!
  }).join('\n')
  const r=Bun.spawnSync(['bash','-c',[
    'set -euo pipefail',`TIMING=${timing}`,wrapper!,polling,'_scenario_now_ms() { printf 1000; }','SCENARIO_POLL_S=0.1',
    // A second poll is forbidden for terminal status, and observable for 1.
    "sleep() { printf 'POLL\\n'; exit 91; }",
    `case_assert() { printf 'CASE:%s\\n' "$*"; return ${status}; }`,
    `fail() { printf 'FAIL:%s\\n' "$*"; exit 1; }`,
    "wait_until 180 'sleep not active' busy_active_tool 'sleep 20' \"$1\"",
    "printf 'CONTINUED\\n'",
  ].join('\n'),'inert-active-wrapper',checkpoint],{env:hostSafeChildEnv(root,{tools:['bash','jq','mv']}),stdout:'pipe',stderr:'pipe'})
  expect(r.stderr.toString()).toBe('')
  expect(r.exitCode).toBe(status===0?0:status===2?1:91)
  expect(r.stdout.toString()).toBe(`CASE:active-tool sleep 20 ${checkpoint}\n`+(status===0?'CONTINUED\n':status===2?'FAIL:agent ran the requested sleep in the background\n':'POLL\n'))
  expect(script).toContain('Never use run_in_background. Otherwise acknowledge OK.')
  expect(JSON.parse(readFileSync(checkpoint,'utf8'))).toEqual(status===0?{busy_send_timing:timing}:{})
  expect(script.match(/Run exactly four separate sequential Bash calls of sleep 20, each in the foreground\./g)).toHaveLength(2)
  expect(script.match(/wait_until 180 '[^']*' busy_active_tool /g)).toHaveLength(3)
})

test('test-101 reads the denied request, then the row, before its next DM and passes that proof only to the second no-stuck check', async () => {
  const text = await Bun.file(join(import.meta.dir, 'real-agent/test-101-fmk-real-busy.sh')).text()
  const settled = text.indexOf('busy_denial_settled\n', text.indexOf('wait_until 180 \'denied subagent did not settle'))
  const at = (needle: string) => { const i = text.indexOf(needle, settled); expect(i).toBeGreaterThan(settled); return i }
  const permissionRead = at('real_ad get-permission --request-token "${DENY_TOKEN}"')
  const rowRead = at('real_ad get --instance-id')
  const proof = at('case_check subagent-proven-gone')
  const dm = at("real_dm \"${REAL_LABEL}\" 'message after denied subagent request'")
  const delivered = at('real_wait_delivery "${REAL_KEY}" 6')
  const noStuck = at('case_check no-stuck "${SCENARIO_ROOT}/deny-click.json" "${SCENARIO_ROOT}/denied-request.json" "${SCENARIO_ROOT}/denied-row.json"')
  const kill = at('real_kill_and_reconcile')
  expect(at('real_wait_idle "${REAL_KEY}"')).toBeLessThan(permissionRead)
  expect([permissionRead, rowRead, proof, dm, delivered, noStuck, kill]).toEqual([permissionRead, rowRead, proof, dm, delivered, noStuck, kill].sort((a, b) => a - b))
  // The recovery leg keeps its relaunch and proves the held delivery after it.
  const relaunch = at('real_wait_relaunch "${REAL_KEY}"')
  expect(text.indexOf('real_wait_delivery "${REAL_KEY}" 8', relaunch)).toBeGreaterThan(relaunch)
  expect(text).not.toContain('dialog-notice')
  // The earlier permission-hold proof and the measured timer stay exact.
  expect(text.match(/^case_check no-stuck$/gm)).toHaveLength(1)
  expect(text).toContain('real_write_config \'{"test_timer_overrides":{"delivery_stuck_after_ms":3000}}\'')
})

test.each([0,1,2,75])('decision40 case_check preserves the assertion exit %s in its FAIL diagnostic',status=>{
  const root=mkdtempSync(join(tmpdir(),'case-check-'));roots.push(root)
  const script=readFileSync(join(import.meta.dir,'real-agent/test-101-fmk-real-busy.sh'),'utf8')
  const wrapper=script.match(/^case_check\(\) \{[^\n]*\}/m)?.[0]
  expect(wrapper).toBeDefined()
  const scenario=readFileSync(join(import.meta.dir,'integration/lib/scenario.sh'),'utf8')
  const fail=scenario.match(/^fail\(\) \{[\s\S]*?^\}/m)?.[0]
  expect(fail).toBeDefined()
  const r=Bun.spawnSync(['bash','-c',[
    'set -euo pipefail','TEST_NAME=test-101-fmk-real-busy',wrapper!,fail!,
    `case_assert() { if [[ ${status} -ne 0 ]]; then printf 'oracle reason\\n' >&2; fi; return ${status}; }`,
    'case_check no-send marker row.json 4',"printf 'CONTINUED\\n'",
  ].join('\n')],{env:hostSafeChildEnv(root,{tools:['bash']}),stdout:'pipe',stderr:'pipe'})
  expect(r.exitCode).toBe(status===0?0:1)
  expect(r.stdout.toString()).toBe(status===0?'CONTINUED\n':'')
  expect(r.stderr.toString()).toBe(status===0?'':`oracle reason\nFAIL: test-101-fmk-real-busy: case assertion no-send failed (exit ${status})\n`)
})

test('decision40 test-101 has no bare case_assert outside its permitted wrappers',()=>{
  const script=readFileSync(join(import.meta.dir,'real-agent/test-101-fmk-real-busy.sh'),'utf8')
  const allowed=new Set(['case_assert','case_check','busy_active_tool','busy_denial_settled','denial_eligible'])
  const bare=(text:string)=>text.replace(/^(\w+)\(\) \{(?:[^\n]*\}\n|[\s\S]*?^\}\n)/gm,(definition,name)=>{
    if(/\bcase_assert\b/.test(definition)) expect(allowed.has(name)).toBe(true)
    return definition.includes('case_assert')&&allowed.has(name)?'':definition
  }).match(/^\s*case_assert\b|(?:;|&&|\|\|)\s*case_assert\b/gm)??[]
  expect(bare(script)).toEqual([])
  expect(bare(script+'\ncase_assert no-stuck\n')).toHaveLength(1)
  expect([...script.matchAll(/^case_check (\S+)/gm)].map(m=>m[1])).toEqual([
    'delivery-launch','busy-proof-wait','no-send','no-stuck','held-after-decision','subagent-proven-gone','no-stuck','open','open','delivery-resume','busy-proof-wait','delivery-resume','launches',
  ])
  expect(script).not.toMatch(/^wait_until[^\n]*case_check/m)
  expect(script).toContain('case_assert active-tool "$@" || rc=$?')
  expect(script).toContain('&& case_assert denial-eligible')
  expect(script).toContain('case_check no-send "${MARK}" "${SCENARIO_ROOT}/busy-fresh-row.json" 4 "${LAUNCHED_SEND_MODE}"')
  expect(script).toContain('LAUNCHED_SEND_MODE=steer_turn; [[ "${TIMING}" != after_turn ]] || LAUNCHED_SEND_MODE=wait_turn')
  expect(script).toContain('case_check held-after-decision 4 "${SCENARIO_SLACK_RECORD}" "${SCENARIO_ROOT}/busy-fresh-row.json" "${MARK}" "${LAUNCHED_SEND_MODE}"')
  const relay=script.indexOf("wait_until 180 'Allow click did not reach CSCB relay'")
  const delivered=script.indexOf('real_wait_delivery "${REAL_KEY}" 4',relay)
  const after=script.indexOf('case_check held-after-decision 4 "${SCENARIO_SLACK_RECORD}" "${SCENARIO_ROOT}/busy-fresh-row.json" "${MARK}"',delivered)
  const idle=script.indexOf('real_wait_idle "${REAL_KEY}"',after)
  expect(relay).toBeGreaterThan(0);expect(delivered).toBeGreaterThan(relay);expect(after).toBeGreaterThan(delivered);expect(idle).toBeGreaterThan(after)
})

test('test-32 pre-allows only the harmless router acknowledgements; reply stays CSCB\'s launch pair', async () => {
  const text = await Bun.file(join(import.meta.dir, 'integration/test-32-fmk-real-order.sh')).text()
  const prepare = text.slice(text.indexOf('\nreal_prepare '), text.indexOf('\n', text.indexOf('edit_message', text.indexOf('\nreal_prepare '))))
  expect(prepare.match(/mcp__[\w-]+/g)).toEqual(['mcp__slack-channel-router__react', 'mcp__slack-channel-router__edit_message'])
  expect(text.match(/^real_prepare\b/gm)).toHaveLength(1)
  expect(text).toContain('choose reply_in="thread" with its thread_ts for a thread, or reply_in="channel" without thread_ts for the main conversation (DMs too). Call no other tool.\'')
  expect(text).toContain('case_assert reply-permission-resume')
})
