/** Job-2's FileChanged take-in and completed reply, using the production parser. */
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseDeliveryTranscriptRecord, receiptTextMatches } from '../src/delivery-receipt.ts'
import { CLAUDE_COVERED_FORM_A_FIXTURE_VERSION } from './fixtures/claude-covered-versions.ts'
import { auditReceipts, personaTranscripts, readTranscripts, receiptTakes } from './integration/fixtures/transcript-receipts.ts'
import * as receiptEvidence from './integration/fixtures/transcript-receipts.ts'
import { completedAIReadback } from './real-agent/ai-readback.ts'
import * as readbackOracle from './real-agent/ai-readback.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function coveredReadback() {
  const root = mkdtempSync(join(tmpdir(), 'ai-covered-readback-')); roots.push(root)
  const key = 'aiac11', sessionId = 'a60e7863-c6f7-4d7a-950c-5e6392172db2'
  const transcriptRoot = join(root, 'transcripts')
  const path = join(transcriptRoot, `${sessionId}.jsonl`), shimLog = join(root, 'shim.log')
  const received = 1796740073854, submitted = 1796740073916, taken = 1796740074600, delivered = 1796740075020
  const expected = { case: 'case_01', attributes: { source: 'slack-channel-router', chat_id: 'D0TESTDM001',
    channel_name: 'dm', message_id: '1792000000.000100', user: 'Owen Example', user_id: 'U0TESTUSER1',
    ts: '1792000000.000100', via: 'dm' }, body: "hey, what's the status of b.fc5?" }
  const text = '<channel ' + Object.entries(expected.attributes).map(([k, v]) => `${k}="${v}"`).join(' ') + '>' + expected.body + '</channel>'
  const request = 'cscb/aiac11/fe251b4b-34f7-41f5-94f4-32806da41da2/1'
  const journal: any[] = [
    { kind: 'accepted', seq: 1, source: 'slack', channel: expected.attributes.chat_id,
      ts: expected.attributes.ts, user: expected.attributes.user_id, received_at: received },
    { kind: 'fixed', seq: 1, parts: [text] },
    { kind: 'submitted', seq: 1, part: 1, attempt: 1, at: submitted, caller_uuid: 'caller',
      instance_id: `cscb_${key}`, session_id: sessionId, delivery_request_id: request },
    { kind: 'delivered', seq: 1, part: 1, at: delivered,
      receipt: { path: 'agent-director:get-delivery', uuid: request }, ad: { session_id: sessionId } },
  ]
  // run.log withholds the user's content. Reconstruct the FileChanged wrapper
  // from claude-debug-479546.log:271, using the measured producer-stamped form.
  const wake = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\n'
    + 'Stop hook blocking error from command "FileChanged": [agent-director: message 1 of 1]\n' + text + '\n</system-reminder>'
  const row = (type: string, uuid: string, parentUuid: string | null, timestamp: number, extra: any) =>
    ({ type, uuid, parentUuid, sessionId, timestamp, isSidechain: false, ...extra })
  const answer = JSON.stringify(expected), model = 'selected-model'
  const rows: any[] = [
    { type: 'permission-mode', sessionId, permissionMode: 'dontAsk' },
    row('user', 'take', null, taken, { version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION,
      origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user', content: wake } }),
    row('assistant', 'reply', 'take', 1796740080529, { message: { id: 'reply-message', role: 'assistant', model,
      stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'reply-tool', name: 'mcp__slack-channel-router__reply',
        input: { chat_id: expected.attributes.chat_id, message_id: expected.attributes.message_id, text: answer } }] } }),
    row('user', 'result', 'reply', 1796740080590, { message: { role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'reply-tool', content: 'sent' }] } }),
    row('assistant', 'final', 'result', 1796740088240, { message: { id: 'final-message', role: 'assistant', model,
      stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } }),
  ]
  const log = [['message-received', received + 6], ['message-delivered', delivered + 2]].map(([kind, at]) =>
    `[${new Date(at as number).toISOString()}] [slack] ${kind}: persona="${key}" (key=${key}) source=slack chat_id="${expected.attributes.chat_id}" ts="${expected.attributes.ts}" sender_id="${expected.attributes.user_id}"`)
  const adapters = { parseDeliveryTranscriptRecord, receiptTextMatches }
  const save = () => {
    mkdirSync(join(root, 'queue'), { recursive: true })
    mkdirSync(transcriptRoot, { recursive: true })
    writeFileSync(join(root, 'queue', `${key}.jsonl`), journal.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(root, 'server.log'), log.join('\n') + '\n')
    writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    const quote = (value: string) => "$'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n') + "'"
    writeFileSync(shimLog, `call\t${submitted / 1000}\t1\t0\t0\tsend-keys --instance-id cscb_${key} --text ${quote(text)} --send-mode wait_turn --caller-uuid caller --delivery-request-id ${request}\n`)
    return personaTranscripts(key, journal, log, readTranscripts([path], adapters))
  }
  const evidence = () => ({ seq: 1, expected, journal, own: save(), adapters, model, key, log, requireDontAsk: true })
  return { root, transcriptRoot, path, shimLog, rows, journal, text, taken, evidence, adapters, key }
}

test('job-2 covered reply passes the receipt audit and completed read-back oracle', () => {
  const h = coveredReadback(), e = h.evidence()
  expect(e.own.find(r => r.value.uuid === 'take')!.kind).toBe('other')
  expect(receiptTakes(e.own)).toMatchObject([{ kind: 'covered-take-in', text: h.text }])
  expect(auditReceipts({ stateDir: h.root, key: h.key, shimLog: h.shimLog, transcripts: [h.path], expectedCount: 1 }, e.own, h.adapters))
    .toMatchObject({ items: 1, reminders: 0, duplicates: 0 })
  expect(completedAIReadback(e)).toEqual({ seq: 1, part: 1, receipt_uuid: 'take',
    session_id: h.rows[1].sessionId, actual_model: e.model })
})

const missingReceipt = 'AI readback has missing/ambiguous own receipt'
test.each([
  ['foreign request', (h) => { h.journal[3].receipt.uuid = 'foreign' }, missingReceipt],
  ['foreign AD session', (h) => { h.journal[3].ad.session_id = 'foreign' }, missingReceipt],
  ['refused intent', (h) => { h.journal.push({ kind: 'refused', seq: 1, attempt: 1, at: h.taken }) }, missingReceipt],
  ['late intent', (h) => { h.journal[2].at = h.taken + 1 }, missingReceipt],
  ['intent before acceptance', (h) => { h.journal[2].at = h.journal[0].received_at - 1 }, 'AI readback receipt has no covered send window'],
  ['untimed intent', (h) => { h.journal[2].at = null }, missingReceipt],
  ['text mismatch', (h) => { h.journal[1].parts[0] += ' ' }, missingReceipt],
  ['take before acceptance', (h) => { h.rows[1].timestamp = h.journal[0].received_at - 1 }, missingReceipt],
  ['duplicate take', (h) => { h.rows.splice(2, 0, { ...h.rows[1], uuid: 'duplicate' }) }, missingReceipt],
  ['sidechain take', (h) => { h.rows[1].isSidechain = true }, missingReceipt],
  ['meta take', (h) => { h.rows[1].isMeta = true }, missingReceipt],
  ['late completion receipt', (h) => { h.journal[3].at = h.taken - 1 }, missingReceipt],
  ['wrong field', (h) => {
    const reply = h.rows[2].message.content[0].input
    reply.text = JSON.stringify({ ...JSON.parse(reply.text), body: 'wrong' })
  }, 'AI read-back field differs'],
  ['unfinished turn', (h) => { h.rows.at(-1).message.stop_reason = null }, 'no completed current-turn AI readback for durable receipt'],
  ['dontAsk mismatch', (h) => { h.rows[0].permissionMode = 'default' }, 'AI session permission mode is not dontAsk'],
] satisfies [string, (h: ReturnType<typeof coveredReadback>) => void, string][])(
  'covered read-back rejects %s', (_name, mutate, reason) => {
    const h = coveredReadback(); mutate(h)
    expect(() => completedAIReadback(h.evidence())).toThrow(reason)
  })

test.each(['another covered take-in', 'stale response', 'wrong model', 'broken parent'])(
  'covered binding preserves the native turn check: %s', fault => {
    const h = coveredReadback()
    if (fault === 'another covered take-in') h.rows.splice(2, 0, { ...h.rows[1], uuid: 'later-take',
      timestamp: h.taken + 1, message: { role: 'user', content: h.rows[1].message.content.replace(h.text, 'other input') } })
    if (fault === 'stale response') h.rows[2].timestamp = h.taken - 1
    if (fault === 'wrong model') h.rows[2].message.model = 'other-model'
    if (fault === 'broken parent') h.rows[2].parentUuid = 'foreign'
    const reason = fault === 'another covered take-in' ? 'no completed current-turn AI readback for durable receipt'
      : fault === 'stale response' ? 'AI readback response has invalid/stale time' : 'AI readback has invalid native assistant response'
    expect(() => completedAIReadback(h.evidence())).toThrow(reason)
  })

test.each(['dontAsk', 'default', 'missing', 'foreign path'])(
  'covered CLI checks the bound native transcript permission mode: %s', async mode => {
    const h = coveredReadback()
    if (mode === 'default') h.rows[0].permissionMode = 'default'
    const metadata = h.rows[0]
    if (mode === 'missing' || mode === 'foreign path') h.rows.shift()
    const e = h.evidence()
    if (mode === 'foreign path') writeFileSync(join(h.transcriptRoot, 'foreign.jsonl'), JSON.stringify(metadata) + '\n')
    const expectedPath = join(h.root, 'expected.json')
    writeFileSync(expectedPath, JSON.stringify(e.expected))
    const source = readFileSync(new URL('./real-agent/ai-readback.ts', import.meta.url), 'utf8')
    const main = source.slice(source.indexOf('if (import.meta.main) {')).replace('if (import.meta.main)', 'if (true)')
    const process = { argv: ['bun', 'readback', h.root, h.key, h.shimLog, h.transcriptRoot, expectedPath, '1', '--require-dont-ask'],
      env: { REAL_AGENT_MODEL_PIN: e.model }, exitCode: 0 }
    const out: string[] = [], err: string[] = []
    // Execute the CLI body with real oracle/audit/I/O, substituting only the
    // image marker and packed adapter loading; no agent or integration script.
    const program = `const { check, existsSync, readFileSync, join, packedReceiptAdapters, transcriptFiles, readTranscripts,
      receiptJournal, auditReceipts, personaTranscripts, completedAIReadback, assertAIPermissionMode, workloadItem,
      AI_FAILURE_PREFIX, scrubDiagnosticText, reportFailureOnce, reportNativeShapeFailure, process, console } = deps;
      return (async () => { ${main} })();`
    await new Function('deps', new Bun.Transpiler({ loader: 'ts' }).transformSync(program))({
      ...receiptEvidence, ...readbackOracle, readFileSync, join,
      check: (value: unknown, reason: string) => { if (!value) throw new Error(reason) },
      existsSync: () => true, packedReceiptAdapters: async () => e.adapters,
      process, console: { log: (line: string) => out.push(line), error: (line: string) => err.push(line) },
    })
    expect(process.exitCode).toBe(mode === 'dontAsk' ? 0 : 1)
    if (mode === 'dontAsk') {
      expect(err).toEqual([])
      expect(out).toHaveLength(1)
      expect(out[0]).toStartWith('recorded: AI current-turn field comparison ')
    } else {
      expect(out).toEqual([])
      expect(err).toEqual([mode === 'default' ? 'AI session permission mode is not dontAsk' : 'AI session permission-mode record missing'])
    }
  })

function coveredMultipart() {
  const h = coveredReadback()
  const expected = { case: 'AC15', messages: 1, body: 'x'.repeat(5000) }
  const parts = [1700, 1700, 1600].map((length, i) =>
    `<channel part="${i + 1}/3">${expected.body.slice(i * 1700, i * 1700 + length)}</channel>`)
  const wake = h.rows[1], answer = h.rows.at(-1)
  h.rows.splice(1)
  h.journal.splice(1, h.journal.length - 1, { kind: 'fixed', seq: 1, parts })
  for (const [i, text] of parts.entries()) {
    const part = i + 1, timestamp = h.taken + i * 100, request = `multipart-${part}`
    h.rows.push({ ...wake, uuid: `part-${part}`, parentUuid: i ? `ack-${i}` : null, timestamp,
      message: { role: 'user', content: wake.message.content.replace(h.text, text) } },
    { ...answer, uuid: `ack-${part}`, parentUuid: `part-${part}`, timestamp: timestamp + 10,
      message: { ...answer.message, id: `ack-message-${part}`, content: [{ type: 'text',
        text: JSON.stringify(part === parts.length ? expected : { status: 'received' }) }] } })
    h.journal.push({ kind: 'submitted', seq: 1, part, attempt: part, at: timestamp - 5,
      caller_uuid: 'caller', delivery_request_id: request, instance_id: `cscb_${h.key}`, session_id: wake.sessionId },
    { kind: 'delivered', seq: 1, part, at: timestamp + 1,
      receipt: { path: 'agent-director:get-delivery', uuid: request }, ad: { session_id: wake.sessionId } })
  }
  return { ...h, evidence: () => ({ ...h.evidence(), expected: { ...expected } }) }
}

test('covered AC15 multipart accepts every covered part and exact final JSON', () => {
  const h = coveredMultipart(), e = h.evidence()
  expect(completedAIReadback(e)).toEqual({ seq: 1, part: 3, receipt_uuid: 'part-3',
    session_id: h.rows[1].sessionId, actual_model: e.model })
})

test.each(['acknowledgement', 'forbidden action'])(
  'covered AC15 late duplicate gets its full exchange check: %s', outcome => {
    const h = coveredMultipart(), take = h.rows[1], ack = h.rows[2]
    const copy = { ...take, uuid: 'late-copy', timestamp: h.taken + 50 }
    const response = { ...ack, uuid: 'copy-response', parentUuid: copy.uuid, timestamp: h.taken + 60,
      message: { ...ack.message, id: 'copy-message', content: [{ type: 'text', text: '{"status":"received"}' }] } }
    h.rows.splice(3, 0, copy, response)
    if (outcome === 'forbidden action') response.message.content.push({ type: 'tool_use', id: 'forbidden', name: 'Write', input: {} } as any)
    if (outcome === 'acknowledgement') expect(completedAIReadback(h.evidence()).receipt_uuid).toBe('part-3')
    else expect(() => completedAIReadback(h.evidence())).toThrow(/^non-reply tool action observed$/)
  })

test.each([
  ['non-reply tool', 'non-reply tool action observed'],
  ['classifier stop', 'exchange has refusal/API failure'],
  ['refusal', 'exchange has refusal/API failure'],
  ['API failure', 'exchange has refusal/API failure'],
  ['stale copy', 'copy has no exact own covered receipt'],
  ['no bindable copy', missingReceipt],
  ['late linked action', 'non-reply tool action observed'],
  ['malformed content', 'has malformed native assistant content'],
  ['malformed block', 'has malformed native response block'],
])('covered AC15 multipart rejects %s', (fault, reason) => {
  const h = coveredMultipart(), first = h.rows[1], ack = h.rows[2]
  const action = { type: 'tool_use', id: 'forbidden', name: 'Bash', input: { command: 'inert fixture data' } }
  if (fault === 'non-reply tool') ack.message.content.push(action)
  if (fault === 'classifier stop' || fault === 'API failure') h.rows.splice(2, 0, {
    type: 'system', uuid: 'stop', sessionId: first.sessionId, parentUuid: first.uuid,
    timestamp: first.timestamp + 2, subtype: fault === 'classifier stop' ? 'model_refusal_no_fallback' : 'api_error' })
  if (fault === 'refusal') ack.message.stop_reason = 'refusal'
  if (fault === 'stale copy') h.rows.splice(1, 0, { ...first, uuid: 'stale-copy', timestamp: h.journal[0].received_at - 1 })
  if (fault === 'no bindable copy') first.message.content = first.message.content.replace(h.journal[1].parts[0], 'other input')
  if (fault === 'late linked action') h.rows.push(
    { ...first, uuid: 'later-take', timestamp: h.taken + 300,
      message: { role: 'user', content: first.message.content.replace(h.journal[1].parts[0], 'other input') } },
    { ...ack, uuid: 'late-action', parentUuid: ack.uuid, timestamp: h.taken + 301,
      message: { ...ack.message, content: [action] } })
  if (fault === 'malformed content') ack.message.content = 'not blocks'
  if (fault === 'malformed block') ack.message.content.push(null)
  expect(() => completedAIReadback(h.evidence())).toThrow(reason)
})

test.each([false, true])('previous covered turn sets the setup time floor: stale=%s', stale => {
  const h = coveredReadback(), take = h.rows[1]
  const previous = { ...take, uuid: 'previous', timestamp: h.taken - 100,
    message: { role: 'user', content: take.message.content.replace(h.text, 'previous input') } }
  const previousEnd = { ...h.rows.at(-1), uuid: 'previous-end', parentUuid: previous.uuid, timestamp: h.taken + 5,
    message: { ...h.rows.at(-1).message, content: [{ type: 'text', text: '{"status":"received"}' }] } }
  h.rows.splice(1, 0, previous, previousEnd)
  const setup = { type: 'attachment', uuid: 'setup', parentUuid: take.uuid, sessionId: take.sessionId,
    timestamp: h.taken + (stale ? 1 : 6), attachment: { type: 'environment' } }
  h.rows.splice(4, 0, setup)
  h.rows.find(r => r.uuid === 'reply').parentUuid = setup.uuid
  if (stale) expect(() => completedAIReadback(h.evidence())).toThrow('AI readback has invalid native assistant response')
  else expect(completedAIReadback(h.evidence()).receipt_uuid).toBe('take')
})
