import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { expect, test } from 'bun:test'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { observeHeldResults, scenarioFailureEvidence, coveredScenarioAssertion, coveredReceiptPart, workerTypedPart, auditSubmissions, formatSubmissionIssues, fixtureEvidenceRow, pairReceipt, textHash, type HookRecord, type QueueRow } from './integration/fixtures/stub-submission-audit.ts'
import { createCoveredDelivery } from '../src/covered-delivery.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, APP_TOKEN_PREFIX } from './test-helpers/credentials.ts'

const queue = (n: number): QueueRow[] => Array.from({ length: n }, (_, i) => i + 1).flatMap(seq => [
  { kind: 'accepted', seq, channel: 'CROOM', ts: `${seq}.001` },
  { kind: 'fixed', seq, parts: [`item-${seq}`] },
  { kind: 'sent', seq, attempt: 1, send_kind: 'text', at: seq },
])
const submitted = (n: number, at = `${n}.5`): HookRecord => ({ command: 'submitted', text_hash: textHash(`item-${n}`), at })
const receipt = (n: number): HookRecord => ({ ...submitted(n), command: 'receipt' })

test('c1d282: 33 submissions for 32 accepted cannot shift the 32 releases', () => {
  const hooks = [submitted(1), receipt(1), submitted(1, '1.9'), receipt(1),
    ...Array.from({ length: 30 }, (_, i) => [submitted(i + 2), receipt(i + 2)]).flat(), submitted(32)]
  expect(hooks.filter(r => r.command === 'submitted')).toHaveLength(33)
  expect(hooks.filter(r => r.command === 'receipt')).toHaveLength(32)
  const issues = auditSubmissions(queue(32), hooks)
  expect(issues.map(r => [r.reason, r.identity, r.at, r.matches.map(m => m.seq)])).toEqual([
    ['duplicate', textHash('item-1'), '1.5', [1]], ['duplicate', textHash('item-1'), '1.9', [1]],
  ])
  expect(() => pairReceipt(queue(32), hooks)).toThrow()
})
test('duplicate submission reports both times and the matching sent attempts', () => {
  const issues = auditSubmissions(queue(1), [submitted(1), submitted(1, '9.5')])
  expect(issues.map(r => r.at)).toEqual(['1.5', '9.5'])
  expect(issues[1]?.matches).toEqual([{ seq: 1, part: 1, sent: [{ kind: 'sent', seq: 1, attempt: 1, send_kind: 'text', at: 1 }] }])
})
test('different text hashes cannot submit the same accepted item part twice', () => {
  const rows = [...queue(1), { kind: 'fixed', seq: 1, parts: ['item-2'] }]
  expect(auditSubmissions(rows, [submitted(1), submitted(2)]).map(r => [r.reason, r.matches[0]?.seq])).toEqual([
    ['duplicate', 1], ['duplicate', 1],
  ])
  expect(() => pairReceipt(rows, [submitted(1), receipt(1), submitted(2)])).toThrow(/duplicate/)
})
test('unknown submission identifies its hash and time', () => {
  expect(auditSubmissions(queue(1), [submitted(99)])).toEqual([
    { reason: 'unmatched', identity: textHash('item-99'), at: '99.5', matches: [] },
  ])
})
test('release for item X cannot release a different held accepted item', () => {
  expect(() => pairReceipt(queue(2), [submitted(2)], { channel: 'CROOM', ts: '1.001' })).toThrow(/not-yet-released/)
})
test('identity pair succeeds for its item and waits if nothing has been submitted', () => {
  expect(pairReceipt(queue(2), [submitted(1)], { channel: 'CROOM', ts: '1.001' })).toEqual(submitted(1))
  expect(pairReceipt(queue(2), [])).toBeUndefined()
  expect(auditSubmissions(queue(2), [submitted(1), receipt(1), submitted(2)])).toEqual([])
})
test('accepted reply-reminder interjects participate in pairing and auditing', () => {
  const rows = queue(1)
  Object.assign(rows[0]!, { source: 'interject', sender: 'reply-reminder', reminder_for: 99 })
  expect(auditSubmissions(rows, [submitted(1)])).toEqual([])
  expect(pairReceipt(rows, [submitted(1)])).toEqual(submitted(1))
})
test('a fresh manual worker pairs its FIFO head past durably completed history', () => {
  const rows = [...queue(2), { kind: 'delivered', seq: 1, part: 1 }]
  expect(pairReceipt(rows, [submitted(2)])).toEqual(submitted(2))
  expect(() => pairReceipt(rows, [submitted(1)])).toThrow(/not-yet-released/)
})
test('default selection refuses a later held item behind an unfinished predecessor without fixed text', () => {
  const rows = queue(2).filter(r => !(r.seq === 1 && r.kind !== 'accepted'))
  expect(() => pairReceipt(rows, [submitted(2)])).toThrow(/not-yet-released/)
})
test.each(['withdrawn', 'abandoned', 'hold-withdrawn', 'memory', 'parked-memory'])(
  'default selection preserves the legitimate predecessor exclusion: %s', kind => {
    const rows: QueueRow[] = queue(2).filter(r => !(r.seq === 1 && r.kind !== 'accepted'))
    if (kind === 'memory' || kind === 'parked-memory') {
      Object.assign(rows[0]!, { hold: { on: kind === 'memory' ? 'memory' : 'post', root_unknown: true } })
      if (kind === 'parked-memory') rows.push({ kind: 'parked', seq: 1 })
    } else rows.push({ kind, seq: 1 })
    expect(pairReceipt(rows, [submitted(2)])).toEqual(submitted(2))
  })
test.each(['post', 'released-memory', 'compacted-release'] as const)(
  'default selection keeps an unfinished predecessor eligible: %s', kind => {
    const rows: QueueRow[] = queue(2).filter(r => !(r.seq === 1 && r.kind !== 'accepted'))
    Object.assign(rows[0]!, { hold: { on: kind === 'post' ? 'post' : 'memory' } })
    if (kind === 'released-memory') rows.push({ kind: 'released', seq: 1 })
    if (kind === 'compacted-release') rows.push({ kind: 'accepted', seq: 1, released_at: 10 })
    expect(() => pairReceipt(rows, [submitted(2)])).toThrow(/not-yet-released/)
  })
test('ambiguous rendered text never identifies two accepted items as one', () => {
  const rows = queue(2)
  rows.find(r => r.kind === 'fixed' && r.seq === 2)!.parts = ['item-1']
  expect(auditSubmissions(rows, [submitted(1)])[0]).toMatchObject({ reason: 'ambiguous' })
  expect(() => pairReceipt(rows, [submitted(1)])).toThrow(/no-unique-accepted/)
})
test('archive observations deduplicate item definitions and retain every send attempt', () => {
  const rows = [...queue(1), ...queue(1), { kind: 'sent', seq: 1, attempt: 2, send_kind: 'text', at: 9 }]
  const issues = auditSubmissions(rows, [submitted(1), submitted(1, '9.5')])
  expect(issues[0]?.matches[0]?.sent.map(r => r.attempt)).toEqual([1, 2])
})
test('diagnostics escape arbitrary record fields and contain no message contents', () => {
  const output = formatSubmissionIssues([{ reason: 'unmatched', identity: fakeToken(BOT_TOKEN_PREFIX, 'submission-diagnostic'), at: 'line\nbreak', matches: [] }]).join('\n')
  expect(output).toBe('stub-submission-audit: {"reason":"unmatched","identity":"invalid","at":"invalid","matches":[]}')
  assertNoLeak(output)
})

test('complete evidence hashes fixture text, redacts nested credentials and escapes control bytes', async () => {
  const { redactSlackLogText } = await import('../src/slack-log-redaction.ts')
  const token = fakeToken(APP_TOKEN_PREFIX, 'kept-evidence')
  const value = fixtureEvidenceRow({ kind: 'fixed', seq: 7, text: 'fixture body', parts: ['fixture body'],
    receipt: { path: `path\n${token}\"tail` }, send_kind: token, raw_error: token }, redactSlackLogText)
  expect(value).toEqual({ kind: 'fixed', seq: 7, text: { text_hash: textHash('fixture body'), bytes: 12 },
    parts: [{ text_hash: textHash('fixture body'), bytes: 12 }],
    receipt: { path: `invalid:sha256:${textHash(`path\n${token}\"tail`)}:bytes:${Buffer.byteLength(`path\n${token}\"tail`)}` },
    send_kind: `invalid:sha256:${textHash(token)}:bytes:${Buffer.byteLength(token)}`,
    raw_error: `invalid:sha256:${textHash(token)}:bytes:${Buffer.byteLength(token)}` })
  const line = JSON.stringify(value)
  expect(line).not.toContain('\n')
  assertNoLeak(line)
})

test.each([BOT_TOKEN_PREFIX, APP_TOKEN_PREFIX])('evidence enum fields redact short and embedded prefixes: %s', async prefix => {
  const { redactSlackLogText } = await import('../src/slack-log-redaction.ts')
  for (const text of [prefix + 'a', 'known-' + prefix + 'a']) {
    const fields = ['kind', 'command', 'event', 'send_kind']
    const output = fixtureEvidenceRow(Object.fromEntries(fields.map(field => [field, text])), redactSlackLogText)
    assertNoLeak(JSON.stringify(output))
    for (const field of fields) expect(output[field]).toBe(`invalid:sha256:${textHash(text)}:bytes:${Buffer.byteLength(text)}`)
  }
})


test('covered AD completion cannot release the FIFO head before its worker receipt control', () => {
  const rows = [...queue(2), { kind: 'submitted', seq: 1, part: 1, instance_id: 'cscb_alpha', session_id: 'session' }, { kind: 'delivered', seq: 1, part: 1 }]
  const row = { busy_send: 'covered', instance_id: 'cscb_alpha', session_id: 'session' }
  const held = { ...submitted(1), instance_id: row.instance_id, session_id: row.session_id }
  // An AD UPS sighting can finish delivery while the stub still holds this turn.
  expect(pairReceipt(rows, [held], undefined, row)).toEqual(held)
  expect(pairReceipt(rows, [held, { ...held, command: 'receipt' }, { ...submitted(2), ...row }], undefined, row)?.text_hash).toBe(textHash('item-2'))
  expect(() => pairReceipt(rows, [{ ...submitted(2), ...row }], undefined, row)).toThrow(/not-yet-released/)
})


const coveredFixture = () => {
  const row = { busy_send: 'covered', instance_id: 'cscb_alpha', session_id: 'session' }
  const rows: any[] = [...queue(1).filter(r => r.kind !== 'sent'),
    { kind: 'submitted', seq: 1, part: 1, attempt: 1, at: 1000, instance_id: row.instance_id, session_id: row.session_id, delivery_request_id: 'request' },
    { kind: 'delivered', seq: 1, part: 1, at: 1100, receipt: { path: 'agent-director:get-delivery', uuid: 'request' }, ad: { session_id: row.session_id } }]
  const hook = { ...submitted(1, '1.05'), instance_id: row.instance_id, session_id: row.session_id }
  return { row, rows, hook, delivered: rows.at(-1) }
}
test('covered typed evidence requires its exact worker hash and same AD conversation', () => {
  const { row, rows, hook } = coveredFixture()
  expect(workerTypedPart(row, rows, [hook], 1)).toBe(true)
  for (const hooks of [[], [{ ...hook, text_hash: textHash('other') }], [{ ...hook, session_id: 'foreign' }], [{ ...hook, instance_id: 'cscb_other' }]]) {
    expect(workerTypedPart(row, rows, hooks, 1)).toBe(false)
  }
  expect(workerTypedPart(row, rows.filter(r => r.kind !== 'submitted'), [hook], 1)).toBe(false)
  expect(workerTypedPart({ ...row, busy_send: undefined }, rows, [hook], 1)).toBe(false)
  expect(workerTypedPart({ ...row, busy_send: undefined }, queue(1), [], 1)).toBe(true)
})
test('covered receipt binds prior intent, part, request, hash, time and session together', () => {
  const { row, rows, hook, delivered } = coveredFixture()
  expect(coveredReceiptPart(row, rows, [hook], delivered, 'item-1')).toEqual(hook)
  for (const hooks of [[], [{ ...hook, text_hash: textHash('other') }], [{ ...hook, session_id: 'foreign' }], [{ ...hook, at: '0.5' }]]) {
    expect(coveredReceiptPart(row, rows, hooks, delivered, 'item-1')).toBeUndefined()
  }
  for (const bad of [{ ...delivered, part: 2 }, { ...delivered, receipt: { ...delivered.receipt, uuid: 'other' } },
    { ...delivered, at: 999 }, { ...delivered, ad: { session_id: 'foreign' } }]) {
    expect(coveredReceiptPart(row, rows, [hook], bad, 'item-1')).toBeUndefined()
  }
  expect(coveredReceiptPart(row, [...rows, { kind: 'refused', seq: 1, attempt: 1 }], [hook], delivered, 'item-1')).toBeUndefined()
})


test('covered FIFO pairs a current held item past a prior conversation only with its own worker receipt', () => {
  const row = { busy_send: 'covered', instance_id: 'cscb_alpha', session_id: 'new-session' }
  const rows = [...queue(2), { kind: 'submitted', seq: 1, part: 1, instance_id: row.instance_id, session_id: 'old-session' },
    { kind: 'delivered', seq: 1, part: 1 }]
  const old = { ...submitted(1), instance_id: row.instance_id, session_id: 'old-session' }
  const held = { ...submitted(2), instance_id: row.instance_id, session_id: row.session_id }
  expect(pairReceipt(rows, [old, { ...old, command: 'receipt' }, held], undefined, row)).toEqual(held)
  expect(() => pairReceipt(rows, [old, held], undefined, row)).toThrow(/not-yet-released/)
  expect(() => pairReceipt(rows, [old, { ...old, command: 'receipt', session_id: 'foreign' }, held], undefined, row)).toThrow(/not-yet-released/)
})


test('F2 covered ordinary history completes before a new manual worker without a fabricated receipt control', () => {
  const { row: oldRow, rows, hook, delivered } = coveredFixture()
  const row = { ...oldRow, session_id: 'manual-session' }
  const held = { ...submitted(2, '2.01'), instance_id: row.instance_id, session_id: row.session_id, event: 'UserPromptSubmit' }
  const ordinary = { ...hook, event: 'none' }
  const complete = { ...ordinary, command: 'ordinary-receipt', at: '1.06' }
  const history = [...rows, ...queue(2).filter(r => r.seq === 2)]
  expect(pairReceipt(history, [ordinary, complete, held], undefined, row)).toEqual(held)
  for (const invalid of [[], [{ ...complete, session_id: 'foreign' }], [{ ...complete, text_hash: textHash('wrong') }], [{ ...complete, at: '0.5' }]]) {
    expect(() => pairReceipt(history, [ordinary, ...invalid, held], undefined, row)).toThrow(/not-yet-released/)
  }
  // A sighting from the manual route cannot borrow an ordinary completion.
  expect(() => pairReceipt(history, [{ ...ordinary, event: 'UserPromptSubmit' }, complete, held], undefined, row)).toThrow(/not-yet-released/)
  expect(() => pairReceipt(history.filter(r => r !== delivered), [ordinary, complete, held], undefined, row)).toThrow(/not-yet-released/)
  expect(() => pairReceipt([...history, { ...delivered, receipt: { path: 'agent-director:get-delivery', uuid: 'foreign' } }]
    .filter(r => r !== delivered), [ordinary, complete, held], undefined, row)).toThrow(/not-yet-released/)
})

// D1: a real covered producer can acquire Held custody before Stop.
// SR-15 permits worker send-ahead too, preserving Pair completion order.
async function heldProducer(timing: 'next_step' | 'after_turn' = 'next_step') {
  const row: any = { busy_send: 'covered', instance_id: 'cscb_probe', session_id: 'same-session', state: 'working' }
  const rows: any[] = Array.from({ length: 7 }, (_, i) => ({ kind: 'accepted', seq: i + 1,
    item_id: `item-${i + 1}`, ts: `${i + 1}.000001`, text: `part-${i + 1}`, received_at: 900 }))
  rows.push({ kind: 'fixed', seq: 1, parts: ['part-1'] },
    { kind: 'submitted', seq: 1, part: 1, attempt: 1, at: 1000, instance_id: row.instance_id,
      session_id: row.session_id, caller_uuid: 'caller', delivery_request_id: 'request-1' },
    { kind: 'delivered', seq: 1, part: 1, at: 1300, receipt: { path: 'agent-director:get-delivery', uuid: 'request-1' }, ad: { session_id: row.session_id } })
  const hooks: any[] = [{ command: 'submitted', event: 'UserPromptSubmit', instance_id: row.instance_id,
    session_id: row.session_id, text_hash: textHash('part-1'), at: '1.2' }]
  const fixed = { kind: 'fixed', seq: 2, parts: ['part-2'] }
  rows.push(fixed)
  const item: any = { accepted: rows[1], fixed, records: [], nextAttempt: 1 }, calls: any[] = []
  let durable: any
  const client: any = { async getDelivery(pair: any) {
    return { lookup: durable?.caller_uuid === pair.caller_uuid && durable?.request_id === pair.delivery_request_id ? 'found' : 'unknown', result: durable ?? null }
  }, async sendKeys(params: any) {
    calls.push(params)
    durable = { caller_uuid: params.caller_uuid, request_id: params.delivery_request_id, instance_id: params.instance_id,
      class: 'held', final: false, resend_safe: false, retry_with: 'none', launch_token: null, reason: 'turn_running' }
    return durable
  } }
  // The adapter checks current item lifetime and all existing Pair custody.
  // Supply journal-derived snapshots, including the completed predecessor,
  // rather than a write-only queue that bypasses those safety decisions.
  const snapshot = (seq: number) => {
    const accepted = rows.find(r => r.kind === 'accepted' && r.seq === seq)
    if (!accepted) return undefined
    const records = rows.filter(r => r.seq === seq)
    return { accepted, fixed: records.find(r => r.kind === 'fixed'), records,
      nextAttempt: Math.max(0, ...records.map(r => r.attempt ?? 0)) + 1,
      delivered: records.some(r => r.kind === 'delivered'), abandoned: records.find(r => r.kind === 'abandoned') }
  }
  const adapter = createCoveredDelivery({ queue: { callerUuid: () => 'caller',
    item: (_key: string, seq: number) => snapshot(seq),
    items: () => rows.filter(r => r.kind === 'accepted').map(r => snapshot(r.seq)),
    submittedPairs: () => rows.filter(r => r.kind === 'submitted'),
    async append(_key: string, r: any) { rows.push(r); item.records.push(r) },
  } as any, now: () => 1500, log() {} })
  expect(await adapter.step({ busySendTiming: timing, key: 'probe', row, item, part: 1, readRow: async () => row, ready: () => true,
    client: async () => client, call: async (_verb, run) => run(client), delivered() { throw Error('unexpected delivery') } })).toBe('waiting')
  expect(calls.map(c => c.send_mode)).toEqual([timing === 'after_turn' ? 'wait_turn' : 'steer_turn'])
  const intent = item.records[0]
  const results = await observeHeldResults(client, [intent], () => 1600)
  const check = (mode = 'held') => coveredScenarioAssertion(mode, row, rows, hooks,
    mode === 'held' ? ['1.000001', '-', '7'] : ['1.000001', '7'], [], results)
  return { row, rows, hooks, intent, results, check }
}

test.each(['next_step', 'after_turn'] as const)('D1 real producer: %s exact durable Held successor custody passes the seven-original held proof', async timing => {
  const f = await heldProducer(timing)
  expect(f.check()).toBe(true)
  expect(f.hooks).toHaveLength(1)
  expect(f.rows.filter(r => r.seq === 2 && r.kind === 'delivered')).toHaveLength(0)
})

test('R9 Held cannot reuse one durable Result for differently hashed successors', async () => {
  const f = await heldProducer()
  expect(f.check()).toBe(true)
  expect(textHash('part-2')).not.toBe(textHash('part-3'))
  f.rows.push({ kind: 'fixed', seq: 3, parts: ['part-3'] }, { ...f.intent, seq: 3 })
  expect(f.results).toHaveLength(1)
  expect(f.check()).toBe(false)
})
test('R9 independent callers may use the same request ID with independent Held evidence', async () => {
  const f = await heldProducer()
  const other = { ...f.intent, seq: 3, caller_uuid: 'other-caller' }
  f.rows.push({ kind: 'fixed', seq: 3, parts: ['part-3'] }, other)
  f.results.push({ ...f.results[0]!, caller_uuid: other.caller_uuid, result: { ...f.results[0]!.result!, caller_uuid: other.caller_uuid } })
  expect(f.check()).toBe(true)
})

test.each(['item', 'part', 'caller-case'] as const)('R9 durable observer rejects confirmed pair reuse across %s before any lookup', async owner => {
  const f = await heldProducer(), calls: unknown[] = []
  f.intent.caller_uuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const other = { ...f.intent, ...(owner === 'part' ? { part: 2 } : { seq: 3 }),
    ...(owner === 'caller-case' ? { caller_uuid: f.intent.caller_uuid.toUpperCase() } : {}) }
  await expectRejectionToThrow(observeHeldResults({ async getDelivery(pair) { calls.push(pair); return f.results[0] } }, [f.intent, other]), 'ambiguous confirmed pair ownership')
  expect(calls).toEqual([])
})

test.each(['missing-result', 'unknown', 'wrong-pair', 'foreign', 'not-held', 'refused', 'early', 'duplicate-intent',
  'unbound-take-in', 'unbound-handover', 'sent', 'delivered', 'head-receipt', 'duplicate-head', 'wrong-head-hash', 'count'])(
  'D1 held remains strict: %s', async fault => {
    const f = await heldProducer(), result = f.results[0]!
    if (fault === 'missing-result') f.results.length = 0
    if (fault === 'unknown') result.lookup = 'unknown'
    if (fault === 'wrong-pair') result.result!.request_id = 'foreign'
    if (fault === 'foreign') f.intent.instance_id = 'cscb_other'
    if (fault === 'not-held') result.result!.class = 'queued'
    if (fault === 'refused') f.rows.push({ kind: 'refused', seq: 2, attempt: 1 })
    if (fault === 'early') f.intent.at = NaN
    if (fault === 'duplicate-intent') f.rows.push({ ...f.intent })
    if (fault === 'unbound-take-in' || fault === 'unbound-handover') f.hooks.push({ ...f.hooks[0], command: fault === 'unbound-take-in' ? 'submitted' : 'covered-take-in', session_id: 'foreign', text_hash: textHash('part-2'), at: '1.6' })
    if (fault === 'sent' || fault === 'delivered') f.rows.push({ kind: fault, seq: 2, part: 1, at: 1600 })
    if (fault === 'head-receipt') f.hooks.push({ ...f.hooks[0], command: 'receipt' })
    if (fault === 'duplicate-head') f.hooks.push({ ...f.hooks[0] })
    if (fault === 'wrong-head-hash') f.hooks[0].text_hash = textHash('wrong')
    if (fault === 'count') f.rows.pop() // remove the successor intent first, then an acceptance
    if (fault === 'count') f.rows.splice(f.rows.findIndex(r => r.kind === 'accepted' && r.seq === 7), 1)
    expect(f.check()).toBe(false)
  })

test.each(['missing-result', 'take-in', 'count'])( 'covered worker-scenario names the safe failure reason: %s', async fault => {
  const f = await heldProducer()
  if (fault === 'missing-result') f.results.length = 0
  if (fault === 'take-in') f.hooks.push({ ...f.hooks[0], text_hash: textHash('part-2') })
  if (fault === 'count') f.rows.splice(f.rows.findIndex(r => r.kind === 'accepted' && r.seq === 7), 1)
  let reason = ''
  expect(coveredScenarioAssertion('held', f.row, f.rows, f.hooks, ['1.000001', '-', '7'], [], f.results, r => { reason = r })).toBe(false)
  expect(reason).toBe(fault === 'missing-result' ? 'successor-intent' : 'count/head-binding')
  const output = JSON.stringify(scenarioFailureEvidence(reason, f.row, f.rows, f.hooks, f.results))
  expect(output).not.toContain('part-1'); expect(output).not.toContain('request-1')
  expect(output).toContain(textHash('part-1'))
  assertNoLeak(output)
})
test('read-instability is distinct and arbitrary evidence payloads cannot leak', () => {
  const secret = fakeToken(BOT_TOKEN_PREFIX, 'scenario-evidence')
  const output = JSON.stringify(scenarioFailureEvidence('read-instability', { instance_id: secret, session_id: secret },
    [{ kind: secret, text: secret }], [{ command: secret, text_hash: secret }], [{ caller_uuid: secret,
      delivery_request_id: secret, at: 1, lookup: secret, result: { class: secret, final: false, resend_safe: false } }]))
  expect(output).toContain('read-instability')
  assertNoLeak(output)
})

function completeProducer(f: Awaited<ReturnType<typeof heldProducer>>) {
  f.hooks.push({ ...f.hooks[0], command: 'receipt', event: 'Stop', at: '2.0' })
  for (let seq = 2; seq <= 7; seq++) {
    const at = 2000 + (seq - 2) * 1000
    if (seq !== 2) f.rows.push({ kind: 'fixed', seq, parts: [`part-${seq}`] }, { ...f.intent, seq, at, delivery_request_id: `request-${seq}` })
    const intent = f.rows.find(r => r.kind === 'submitted' && r.seq === seq)
    f.rows.push({ kind: 'delivered', seq, part: 1, at: at + 200, receipt: { path: 'agent-director:get-delivery', uuid: intent.delivery_request_id }, ad: { session_id: f.row.session_id } })
    const take = { ...f.hooks[0], text_hash: textHash(`part-${seq}`), at: String((at + 100) / 1000) }
    f.hooks.push({ ...take, command: 'covered-take-in', event: 'FileChanged' }, take,
      { ...take, command: 'receipt', event: 'Stop', at: String((at + 900) / 1000) })
  }
}
test('D1 same-session FIFO preserves Pair completion order with earlier intent', async () => {
  const f = await heldProducer(); completeProducer(f)
  expect(f.check('fifo')).toBe(true)
})
test.each(['item', 'part', 'caller-case'] as const)('R9 FIFO rejects confirmed pair reuse across %s despite complete worker evidence', async owner => {
  const f = await heldProducer(); completeProducer(f)
  f.intent.caller_uuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  if (owner === 'part') {
    f.rows.find(r => r.seq === 2 && r.kind === 'fixed')!.parts.push('part-2-extra')
    const intent = { ...f.intent, part: 2, delivery_request_id: 'request-2-extra' }
    f.rows.splice(f.rows.findIndex(r => r.kind === 'submitted' && r.seq === 3), 0, intent)
    f.rows.splice(f.rows.findIndex(r => r.kind === 'delivered' && r.seq === 3), 0, { kind: 'delivered', seq: 2, part: 2, at: 2990,
      receipt: { path: 'agent-director:get-delivery', uuid: intent.delivery_request_id }, ad: { session_id: f.row.session_id } })
    const take = { ...f.hooks[0], text_hash: textHash('part-2-extra'), at: '2.95' }
    f.hooks.push(take, { ...take, command: 'receipt', event: 'Stop', at: '2.99' })
  }
  expect(f.check('fifo')).toBe(true)
  const seq = owner === 'part' ? 2 : 3, part = owner === 'part' ? 2 : 1
  const other = f.rows.find(r => r.kind === 'submitted' && r.seq === seq && r.part === part)!
  other.caller_uuid = f.intent.caller_uuid; other.delivery_request_id = f.intent.delivery_request_id
  if (owner === 'caller-case') other.caller_uuid = other.caller_uuid.toUpperCase()
  f.rows.find(r => r.kind === 'delivered' && r.seq === seq && r.part === part)!.receipt.uuid = f.intent.delivery_request_id
  expect(f.check('fifo')).toBe(false)
})
test.each(['take-in', 'handover'])('b.vz1 accept: covered %s before prior Stop preserves Pair order', async kind => {
  const f = await heldProducer(); completeProducer(f)
  f.hooks.find(h => h.command === (kind === 'take-in' ? 'submitted' : 'covered-take-in') && h.text_hash === textHash('part-2'))!.at = '1.9'
  if (kind === 'take-in') f.hooks.find(h => h.command === 'covered-take-in' && h.text_hash === textHash('part-2'))!.at = '1.8'
  expect(f.check('fifo')).toBe(true)
})
test('review TR1 FIFO rejects completion order alone after a valid baseline', async () => {
  const f = await heldProducer(); completeProducer(f)
  expect(f.check('fifo')).toBe(true)
  const receipt = f.hooks.find(h => h.command === 'receipt')!
  receipt.command = 'receipt-only'; receipt.event = 'none'
  f.hooks.push({ ...receipt, command: 'stop', event: 'Stop', at: '3.0' })
  // Head receipt stays 2.0; successor receipt/Stop stays 2.9. Every other
  // stream is unchanged, and each Stop follows its own receipt.
  let reason = ''
  expect(coveredScenarioAssertion('fifo', f.row, f.rows, f.hooks, ['1.000001', '7'], [], f.results, r => { reason = r })).toBe(false)
  expect(reason).toBe('overtake')
})
test.each(['take-in', 'handover', 'missing-stop', 'missing-receipt', 'duplicate', 'wrong-hash', 'refused', 'wrong-pair'])(
  'D1 FIFO rejects %s even with a later delivered record', async fault => {
    const f = await heldProducer(); completeProducer(f)
    const tailHash = textHash('part-2')
    if (fault === 'take-in') f.hooks.find(h => h.command === 'submitted' && h.text_hash === tailHash)!.at = '1.1'
    if (fault === 'handover') f.hooks.find(h => h.command === 'covered-take-in' && h.text_hash === tailHash)!.at = '1.1'
    if (fault === 'missing-stop') f.hooks.find(h => h.command === 'receipt')!.event = 'none'
    if (fault === 'missing-receipt') f.hooks.splice(f.hooks.findIndex(h => h.command === 'receipt'), 1)
    if (fault === 'duplicate') f.hooks.push({ ...f.hooks[0] })
    if (fault === 'wrong-hash') f.hooks.find(h => h.command === 'submitted' && h.text_hash === tailHash)!.text_hash = textHash('wrong')
    if (fault === 'refused') f.rows.push({ kind: 'refused', seq: 2, attempt: 1 })
    if (fault === 'wrong-pair') f.rows.find(r => r.kind === 'delivered' && r.seq === 2)!.receipt.uuid = 'wrong'
    expect(f.check('fifo')).toBe(false)
  })

// Declaration-only controls execute held() and its real bounded hook reader.
// No image entrypoint, client, process or global/module mock is involved.
function receiptBlock(source: string, first: string, last: string) {
  const start = source.indexOf(first), end = source.indexOf(last, start + first.length)
  if (start < 0 || end < start) throw new Error('receipt control source boundary missing')
  return source.slice(start, end)
}
async function heldReceiptControl(root: string) {
  const fixture = fs.readFileSync(join(import.meta.dir, 'integration/fixtures/shared-stub-permission.ts'), 'utf8')
  const audit = fs.readFileSync(join(import.meta.dir, 'integration/fixtures/stub-submission-audit.ts'), 'utf8')
  const readers = receiptBlock(audit, 'async function fixtureRows(', '/** Image-only observer.')
    .replace('export async function readStubHooks(', 'async function readStubHooks(')
    .replaceAll("await import('node:fs')", '({ ...fs, fstatSync: statForRead })')
  const held = receiptBlock(fixture, '      const held = async () => {', "      failureStep = 'receipt: no submitted record'")
  const metadata = receiptBlock(fixture, 'function failureMetadata()', 'function scratchPath(')
  const wait = receiptBlock(fixture, "      failureStep = 'receipt: no submitted record'", '      // Publish one validated snapshot')
  const file = join(root, 'held-control.ts')
  fs.writeFileSync(file, [
    `import { redactSlackLogText } from ${JSON.stringify(join(import.meta.dir, '../src/slack-log-redaction.ts'))}`,
    "import * as fs from 'node:fs'",
    `import { readReceiptRow, isStoreBusyEnvelope } from ${JSON.stringify(join(import.meta.dir, 'integration/fixtures/ad-read-retry.ts'))}`,
    `import { AgentDirectorError } from ${JSON.stringify(import.meta.resolve('agent-director'))}`,
    `import { pairReceipt, auditSubmissions, formatSubmissionIssues } from ${JSON.stringify(join(import.meta.dir, 'integration/fixtures/stub-submission-audit.ts'))}`,
    `export function readers(statForRead = fs.fstatSync) { ${readers}; return { fixtureRows, readStubHooks } }`,
    'export function control(deps) { const { root, id, first, observe, queue, readStubHooks, archive = true, target, auditSubmissions: audit = auditSubmissions, pairReceipt: pair = pairReceipt } = deps',
    'const failureFacts = {}; const failureState = "waiting"; const lines = []; const console = { error: line => lines.push(line) }; const requireFact = value => { if (!value) throw new Error("shared stub prerequisite or binding failed") }',
    metadata, held.replace('auditSubmissions(rows, all)', 'audit(rows, all)').replaceAll('auditSubmissions(rows, all)', 'audit(rows, all)').replace('pairReceipt(rows, all, target, first,', 'pair(rows, all, target, first,'),
    'async function waitForHeld() { let failureStep, releaseHash; const Date = deps.clock; const Bun = deps.bun; const client = deps.client; const bind = value => value; const waitStarted = Date.now(), deadline = waitStarted + 20000;',
    wait, 'return releaseHash }',
    'return { held, waitForHeld, facts: failureFacts, metadata: failureMetadata, lines } }',
  ].join('\n'))
  return import(file)
}
function heldRows(id: string, session: string) {
  return [...queue(1), { kind: 'submitted', seq: 1, part: 1, instance_id: id, session_id: session }, { kind: 'delivered', seq: 1, part: 1 }]
}

test('held receipt read retries only real fixtureRows read-instability and then pairs on a stable pass', async () => {
  const root = fs.mkdtempSync(join(process.env.HOME!, 'held-growing-'))
  const session = '11111111-2222-4333-8444-555555555555', id = 'cscb_alpha', bin = join(root, 'bin')
  fs.mkdirSync(bin)
  const path = join(bin, `stub-claude-hooks.${session}.jsonl`), hook = { ...submitted(1), instance_id: id, session_id: session }
  const line = JSON.stringify({ ...hook, command: 'inert-marker' }) + '\n'
  fs.writeFileSync(path, JSON.stringify(hook) + '\n')
  try {
    const api = await heldReceiptControl(root)
    let reads = 0
    const readers = api.readers((fd: number) => {
      if (++reads === 2) fs.appendFileSync(path, line) // real growth between the two fstats
      return fs.fstatSync(fd)
    })
    let instability
    try { await readers.fixtureRows(path, root) } catch (error) { instability = error }
    expect(instability).toMatchObject({ evidenceReason: 'read-instability' })
    reads = 0 // independently exercise the same physical growth through held()
    const control = api.control({ root, id, first: { busy_send: 'covered', instance_id: id, session_id: session },
      observe: () => [], queue: () => heldRows(id, session), readStubHooks: readers.readStubHooks })
    expect(await control.held()).toBeUndefined()
    expect(control.facts).toMatchObject({ held_read: 'hooks', read_instability: 1 })
    expect(await control.held()).toEqual(hook)
    expect(control.facts).toMatchObject({ held_read: 'pair', read_instability: 1 })
    const metadata = control.metadata()
    expect(metadata).toContain('held_read=pair'); expect(metadata).toContain('read_instability=1')
    expect(metadata).not.toContain('item-1'); expect(metadata).not.toContain(path); expect(metadata).not.toContain(hook.text_hash)
    assertNoLeak(metadata)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test.each(['parse', 'size', 'observe', 'queue', 'audit', 'pair', 'other-hook-error'])
('held receipt read preserves non-retry errors and fixed failure metadata: %s', async site => {
  const root = fs.mkdtempSync(join(process.env.HOME!, 'held-error-'))
  const session = '11111111-2222-4333-8444-555555555555', id = 'cscb_alpha', bin = join(root, 'bin')
  fs.mkdirSync(bin)
  const path = join(bin, `stub-claude-hooks.${session}.jsonl`)
  const secret = fakeToken(BOT_TOKEN_PREFIX, 'held-reader-body')
  fs.writeFileSync(path, site === 'parse' ? secret + '\n' : JSON.stringify({ ...submitted(1), instance_id: id, session_id: session }) + '\n')
  try {
    const api = await heldReceiptControl(root)
    const planted = Object.assign(new Error(secret), { evidenceReason: site === 'other-hook-error' ? 'other' : 'read-instability' })
    let calls = 0, captured: unknown
    const readers = api.readers(site === 'size' ? (fd: number) => {
      const st = fs.fstatSync(fd)
      Object.defineProperty(st, 'size', { value: 1024 * 1024 + 1 })
      return st
    } : undefined)
    const control = api.control({ root, id, first: { busy_send: 'covered', instance_id: id, session_id: session },
      observe: () => { if (site === 'observe') throw planted; return [] },
      queue: () => { if (site === 'queue') throw planted; return heldRows(id, session) },
      readStubHooks: async (...args: any[]) => { calls++; if (site === 'other-hook-error') throw planted; return readers.readStubHooks(...args) },
      auditSubmissions: (...args: any[]) => { if (site === 'audit') throw planted; return auditSubmissions(args[0], args[1]) },
      pairReceipt: (...args: any[]) => { if (site === 'pair') throw planted; return pairReceipt(args[0], args[1], args[2], args[3]) },
    })
    try { await control.held() } catch (error) { captured = error }
    expect(captured).toBeDefined()
    if (site === 'parse') expect(captured).toBeInstanceOf(SyntaxError)
    else if (site === 'size') expect((captured as Error).message).toBe('invalid fixture evidence file')
    else expect(captured).toBe(planted)
    expect(calls).toBe(['observe', 'queue'].includes(site) ? 0 : 1)
    const label = ['parse', 'size', 'observe', 'other-hook-error'].includes(site) ? 'hooks' : site
    expect(control.facts).toMatchObject({ held_read: label, read_instability: 0 })
    const metadata = control.metadata()
    expect(metadata).toContain('held_read=' + label); expect(metadata).toContain('read_instability=0')
    expect(metadata).not.toContain(secret); expect(metadata).not.toContain(path); assertNoLeak(metadata)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('held receipt read-instability stays inside the actual existing 20-second submission deadline', async () => {
  const root = fs.mkdtempSync(join(process.env.HOME!, 'held-deadline-'))
  let now = 0, reads = 0, adGets = 0
  try {
    const api = await heldReceiptControl(root)
    const control = api.control({ root, id: 'cscb_alpha', first: { busy_send: 'covered' }, observe: () => [], queue: () => [],
      readStubHooks: async () => { reads++; throw Object.assign(new Error('fixture evidence changed'), { evidenceReason: 'read-instability' }) },
      clock: { now: () => now }, bun: { sleep: async (ms: number) => { expect(ms).toBe(100); now += ms } },
      client: { get: async () => { adGets++; return {} } },
    })
    await expectRejectionToThrow(control.waitForHeld(), 'shared stub prerequisite or binding failed')
    expect(now).toBe(20000); expect(reads).toBe(201); expect(adGets).toBe(200)
    expect(control.facts).toMatchObject({ held_read: 'hooks', read_instability: 201, elapsed_ms: 20000 })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('legacy held receipt does not call the covered hook reader', async () => {
  const root = fs.mkdtempSync(join(process.env.HOME!, 'held-legacy-'))
  try {
    const api = await heldReceiptControl(root)
    const control = api.control({ first: {}, observe: () => [submitted(1)], queue: () => queue(1),
      readStubHooks: async () => { throw new Error('covered read forbidden') } })
    expect(await control.held()).toEqual(submitted(1))
    expect(control.facts).toMatchObject({ held_read: 'pair', read_instability: 0 })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
