/** Synthetic refusal controls, never native acceptance or native execution. */
import { expectRejection, expectRejectionToThrow, expectResolution } from './test-helpers/promise-assertions.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { MCP_SERVER_NAME } from '../src/config.ts'
import { buildCodexAgentArgs } from '../src/codex-launch-args.ts'
import { CODEX_PROFILE } from '../src/agent-profiles.ts'
import { isQueueRecord } from '../src/delivery-queue.ts'
import { buildMessagesWaitingNotice } from '../src/delivery-notices.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
import { renderPersonaRef } from '../src/persona-identity.ts'
import { deliveredRecord, fixedRecord, makeQueue, sentRecord, slackInput } from './test-helpers/delivery-queue.ts'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { buildPermissionBlocks } from '../src/permission-poller.ts'
import { encodePermissionActionId, parsePermissionActionId } from '../src/permission-action-id.ts'
import { BOT_LEGS, nativeRecords, verifyBotReceipts, verifyContinuation, verifyLegs, verifyNativeTools,
  verifyPermission, verifyReactions, verifyRouting, verifySlackReply, verifyLaunchArguments, verifyToolEffects,
  verifyLongInstruction, safeLegResult, verifyMcpRecovery, lastMcpAdmission, botEvidenceFailureReason,
  verifyFreshConversation, verifyLifecycleTransition, verifyOutputPopulation, requireEvidence } from './integration/fixtures/codex-bot-records.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, LEAK_SENTINEL, writtenFile } from './test-helpers/credentials.ts'
import { expectCredentialSafeRefusal, syntheticGrants } from './test-helpers/codex-driver-grants.ts'
import { CODEX_BOT_REPLAY_TIMEOUT_MS, replayCodexBotRun } from './test-helpers/codex-bot-whole-run.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import * as snapshot from './real-agent/codex-failure-snapshot.ts'
import { readAdFixture } from './integration/fixtures/ad-read-retry.ts'
import * as botProof from './integration/fixtures/codex-bot-records.ts'
import * as receipts from './integration/fixtures/transcript-receipts.ts'
import { trackCodexConsumers, codexAuthRecords } from '../scripts/ci-run.ts'
import { verifyCodexAuth } from '../scripts/codex-auth-evidence.ts'
import { CODEX_NATIVE, verifyCodexInstall, createCodexScan, createScratchCodexLifecycle, loginSummary } from './real-agent/codex-guards.ts'
import { MAX_ROLLOUT_BYTES } from './real-agent/codex-failure.ts'
import { createLoginControl, readCodexLogin, readObservedLogin, TMPFS_MAGIC } from '../ci-live/lib/codex-auth.ts'
import { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys } from '../src/codex-config-keys.ts'
import { CODEX_RELEASE, hasCodexGateEvidence, shardScriptLogPath } from '../scripts/ci-run.ts'

const instance = 'cscb_codex78', session = 'synthetic-session', path = '/private/rollout.jsonl', model = 'gpt-6.1-sol'
const parse = CODEX_PROFILE.deliveryTranscript.parseRecord
const jsonl = (rows: unknown[]) => Buffer.from(rows.map(r => JSON.stringify(r) + '\n').join(''))
// Sanitized Codex 0.166.0 fixtures, openai/codex 6ff1e1ca, paths under codex-rs/.
// core/tests/suite/rmcp_client.rs:1142-1150 (exec vs namespaced direct),
// codex-mcp/src/tools.rs:139-146,228-234 and codex-mcp/src/mcp/mod.rs:600-616
// (only the model-facing namespace replaces '-' with '_').
// core/src/tools/code_mode/delegate.rs:323-334 and code-mode-protocol/src/lib.rs:60
// (each nested id is an independent exec-UUID, not the outer call id).
function replyRows(mode: 'item' | 'legacy' | 'direct', turn_id = 'turn-1', start = 1040, end = 1050,
  thread_id = session, text = 'answer') {
  const args = { chat_id: 'C0CODEX78', reply_in: 'thread', thread_ts: '1.000001', text }
  const server = 'slack-channel-router', tool = 'reply', call_id = 'call-' + turn_id
  const id = mode === 'direct' ? call_id : 'exec-95ba9892-6aa8-4d72-b620-1a355c9e70fa'
  const invocation = { server, tool, arguments: args }, result = { content: [{ type: 'text', text: 'sent' }], isError: false }
  const duration = { secs: 0, nanos: 1000000 }
  // rollout/src/policy.rs:142-156,252-284 persists one of these, with
  // core/src/mcp_tool_call.rs:1060-1104 defining id, status and result.
  // protocol/src/protocol.rs:2930-2965,5761-5811 (legacy end and Ok wrapper).
  const completed = mode === 'legacy' ? { type: 'mcp_tool_call_end', turn_id, call_id: id, invocation, duration, result: { Ok: result } }
    // protocol/src/protocol.rs:2164-2177, protocol/src/items.rs:44-78,454-506.
    : { type: 'item_completed', thread_id, turn_id, started_at_ms: start, completed_at_ms: end - 1,
      item: { type: 'McpToolCall', id, ...invocation, status: 'completed', result, duration } }
  const rows: any[] = [
    { type: 'response_item', timestamp: start, payload: mode === 'direct'
      ? { type: 'function_call', namespace: 'mcp__slack_channel_router', name: tool, call_id, arguments: JSON.stringify(args) }
      : { type: 'custom_tool_call', name: 'exec', call_id, input: 'omitted' } },
    { type: 'event_msg', timestamp: end - 1, payload: completed },
    // core/src/tools/context_tests.rs:12-28,90-132 and protocol/src/models.rs:2418-2439.
    { type: 'response_item', timestamp: end, payload: mode === 'direct'
      ? { type: 'function_call_output', call_id, output: [{ type: 'input_text', text: 'Wall time: 0.0010 seconds\nOutput:' },
        { type: 'input_text', text: 'sent' }] }
      : { type: 'custom_tool_call_output', call_id, output: 'omitted' } },
  ]
  return rows
}
function fixture(toolOnly = false, { slow, failed }: { slow?: number; failed?: number } = {}) {
  const rows: any[] = [{ type: 'session_meta', timestamp: 0, payload: { id: session } }]
  const journal: any[] = [], sends: { instanceId: string; at: number; text: string }[] = []
  for (let i = 1; i <= 2; i++) {
    const text = `<channel>distinct ${i} Ω</channel>`, at = i * 1000 + (slow === 1 && i === 2 ? 200000 : 0), turn_id = `turn-${i}`, offset = jsonl(rows).length
    rows.push({ type: 'event_msg', timestamp: at + 10, payload: { type: 'task_started', turn_id } },
      { type: 'turn_context', timestamp: at + 20, payload: { turn_id, model } })
    const receiptOffset = jsonl(rows).length
    rows.push({ type: 'response_item', timestamp: at + 30, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
      ...(toolOnly ? replyRows('item', turn_id, at + 40, at + 50) : [{ type: 'response_item', timestamp: at + 50, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } }]),
      { type: 'event_msg', timestamp: at + 60, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i * 10, output_tokens: i * 5, cached_input_tokens: 0 } } } },
      { type: 'event_msg', timestamp: at + (slow === i ? 180001 : 70), payload: { type: 'task_complete', turn_id,
        error: failed === i ? { codex_error_info: 'invalid_prompt' } : undefined } })
    journal.push({ kind: 'accepted', seq: i, source: 'slack', received_at: at - 100, channel: 'C0CODEX78', ts: `1.00000${i}` },
      { kind: 'fixed', seq: i, parts: [text] },
      { kind: 'sent', seq: i, part: 1, send_kind: 'text', at, session_id: session, transcript_path: path, transcript_size: offset },
      { kind: 'delivered', seq: i, part: 1, at: at + 40, receipt: { path, offset: receiptOffset } })
    sends.push({ instanceId: instance, text, at: at + 1 })
  }
  return { rows, journal, sends, bindings: [{ instance, session, path, bytes: jsonl(rows) }], instance, model, parse }
}
type ReceiptFixture = ReturnType<typeof fixture>
const receiptDamage = {
  noDelivery: (f: Pick<ReceiptFixture, 'journal'>) => { f.journal.splice(3, 1) },
  stale: (f: Pick<ReceiptFixture, 'rows'>) => { f.rows[3].timestamp = 1 },
  beforeEof: (f: Pick<ReceiptFixture, 'journal'>) => { f.journal[2].transcript_size = f.journal[3].receipt.offset + 1 },
  offset: (f: Pick<ReceiptFixture, 'journal'>) => { f.journal[3].receipt.offset++ },
}
function exactRefusal(error: unknown, reason: string) {
  assertNoLeak(error)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe(reason)
  expect(botEvidenceFailureReason(error)).toBe(reason)
}
function refuse(fn: () => unknown, reason?: string) {
  let error: unknown
  try { fn() } catch (caught) { error = caught }
  if (reason) return exactRefusal(error, reason)
  assertNoLeak(error)
  expect(error).toBeInstanceOf(Error)
}

describe('test 78 exact native receipt and completion controls', () => {
  test.each([false, true])('complete serving turn, tool-only=%s', toolOnly => {
    const f = fixture(toolOnly), result = verifyBotReceipts(f)
    expect(result).toMatchObject({ originals: 2, reminders: 0, parts: 2, duplicates: 0 })
    assertNoLeak(result)
  })
  test('a tool-only completion with an explicit null error succeeds', () => {
    const f = fixture(true)
    f.rows.at(-1).payload.error = null
    f.bindings[0].bytes = jsonl(f.rows)
    expect(verifyBotReceipts(f).completions.map(c => c.seq)).toEqual([1, 2])
  })
  test.each(['slow', 'failed'] as const)('only the owning leg and final audit reject a %s turn', issue => {
    // Insert the error before computing later offsets. Keep output and usage valid.
    const affected = (seq: number) => fixture(issue === 'failed', { [issue]: seq })
    const f = affected(1)
    const inputs = [1, 2].map(n => ({ key: 'codex78', ts: `1.00000${n}`, accepted: true, leg: n === 1 ? 'tools' : 'n3' }))
    const seqs = (leg: string) => botProof.botCompletionSeqs(f.journal, inputs, leg)
    const later = verifyBotReceipts({ ...f, completionSeqs: seqs('n3') })
    expect(later.completions.map(c => c.seq)).toEqual([2])
    expect(later.parts).toBe(1)
    expect(() => verifyBotReceipts({ ...f, completionSeqs: seqs('tools') })).toThrow('native-completion-invalid')
    expect(() => verifyBotReceipts(f)).toThrow('native-completion-invalid')
    expect(() => verifyBotReceipts({ ...affected(2), completionSeqs: seqs('n3') })).toThrow('native-completion-invalid')
    inputs[0].leg = 'n3'
    expect(() => verifyBotReceipts({ ...f, completionSeqs: seqs('n3') })).toThrow('native-completion-invalid')
  })
  test('completion ownership follows the Slack input, reminder parent, scheduled sources and exact recovery checkpoint', () => {
    const inputs = ['restart-server', 'restart-server', 'reminder', 'n3', 'n3'].map((leg, i) =>
      ({ key: i === 3 ? 'peer78' : 'codex78', ts: String(i), leg, accepted: i !== 4 }))
    const journal: any[] = inputs.map(({ ts }, i) => ({ kind: 'accepted', source: 'slack', ts, seq: i + 1 }))
    journal.unshift({ kind: 'accepted', source: 'interject', reminder_for: 3, seq: 6 })
    journal.push({ kind: 'accepted', source: 'cron', seq: 7 }, { kind: 'accepted', source: 'interject', seq: 8 })
    const owned = (leg: string, ts?: string) => [...botProof.botCompletionSeqs(journal, inputs, leg, ts)]
    expect(owned('reminder')).toEqual([3, 6])
    expect(owned('schedule-interject')).toEqual([7, 8])
    expect(owned('restart-server')).toEqual([1, 2])
    expect(owned('mcp-recovery', '1')).toEqual([2])
    expect(owned('mcp-recovery', '2')).toEqual([])
    expect(owned('n3')).toEqual([])
    inputs[0].leg = inputs[1].leg = 'files'
    expect(owned('files', '1')).toEqual([2])
    expect(() => owned('unknown')).toThrow('unknown-leg')
  })
  test.each(['queued', 'stuck', 'send', 'receipt', 'fifo', 'offset', 'attribution'])('only the owner and final audit reject historical %s defects', change => {
    const f = fixture()
    if (change === 'queued' || change === 'stuck') {
      f.journal.splice(change === 'queued' ? 1 : 2, change === 'queued' ? 3 : 2)
      f.sends.shift()
    }
    if (change === 'send') f.journal.push(f.journal[2])
    if (change === 'receipt') receiptDamage.noDelivery(f)
    if (change === 'fifo') f.journal[3].at = 999
    if (change === 'offset') receiptDamage.beforeEof(f)
    if (change === 'attribution') f.sends.shift()
    expect(verifyBotReceipts({ ...f, completionSeqs: new Set([2]) }).completions.map(c => c.seq)).toEqual([2])
    refuse(() => verifyBotReceipts({ ...f, completionSeqs: new Set([1]) }))
    refuse(() => verifyBotReceipts(f))
  })
  test('a second successful send of a prior leg fails even with no current item or prior durable receipt', () => {
    const f = fixture()
    receiptDamage.noDelivery(f)
    f.sends.push({ ...f.sends[0], at: 3000 })
    for (const seqs of [[], [2]]) expect(() => verifyBotReceipts({ ...f, completionSeqs: new Set(seqs) })).toThrow('attributed-send-invalid')
  })
  const mutations: Record<string, (f: ReturnType<typeof fixture>) => void> = {
    'missing binding': f => { f.bindings = [] },
    'foreign instance': f => { f.bindings[0].instance = 'cscb_peer78' },
    'wrong native session': f => { f.rows[0].payload.id = 'foreign' },
    'duplicate session metadata': f => { f.rows.push(f.rows[0]) },
    'missing take-in': f => { f.rows.splice(3, 1) },
    'assistant copying input': f => { f.rows[3].payload.role = 'assistant' },
    'foreign model': f => { f.rows[2].payload.model = 'another-model' },
    'missing model': f => { delete f.rows[2].payload.model },
    'missing task start': f => { f.rows[1].payload.type = 'other' },
    'foreign turn completion': f => { f.rows[6].payload.turn_id = 'other' },
    'missing completion': f => { f.rows[6].payload.type = 'other' },
    'missing output': f => { f.rows[4].payload.type = 'other' },
    'missing usage': f => { f.rows[5].payload.type = 'other' },
    'native abort': f => { f.rows[4].payload.type = 'turn_aborted' },
    'stale native receipt': receiptDamage.stale,
    'duplicate intake': f => { f.rows.push(f.rows[3]) },
    'fabricated offset': receiptDamage.offset,
    'foreign receipt path': f => { f.journal[3].receipt.path = '/private/peer.jsonl' },
    'missing sent session': f => { delete f.journal[2].session_id },
    'foreign sent session': f => { f.journal[2].session_id = 'wrong' },
    'past EOF': f => { f.journal[2].transcript_size = 9999999 },
    'negative EOF': f => { f.journal[2].transcript_size = -1 },
    'missing durable sent': f => { f.journal.splice(2, 1) },
    'duplicate durable send': f => { f.journal.push({ ...f.journal[2] }) },
    'duplicate durable receipt': f => { f.journal.push({ ...f.journal[3] }) },
    'unknown send': f => { f.journal[2].unknown_outcome = true },
    'FIFO violation': f => { f.journal[6].at = 1010 },
    'missing shim send': f => { f.sends.pop() },
    'duplicate shim send': f => { f.sends.push(f.sends[0]) },
    'peer shim send': f => { f.sends[0].instanceId = 'cscb_peer78' },
    'forged reminder': f => { f.journal[0].reminder_for = 99 },
  }
  test.each(Object.entries(mutations))('%s cannot pass', (_, mutate) => {
    const f = fixture(); mutate(f); if (f.bindings[0]) f.bindings[0].bytes = jsonl(f.rows)
    refuse(() => verifyBotReceipts(f))
  })
  test('partial native JSONL and redacted malformed ownership fail closed', () => {
    const f = fixture(); f.bindings[0].bytes = Buffer.concat([f.bindings[0].bytes, Buffer.from('{')])
    refuse(() => verifyBotReceipts(f))
    f.bindings[0].session = fakeToken(BOT_TOKEN_PREFIX)
    refuse(() => nativeRecords(f.bindings[0], parse))
  })
  test('prepare refuses an absent or non-executable Code Mode host with the fixed reason', () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-host-'))
    try {
      const host = join(root, 'codex-code-mode-host')
      expect(() => botProof.verifyCodeModeHost(host)).toThrow('code-mode-host-unavailable')
      writeFileSync(host, '', { mode: 0o600 })
      expect(() => botProof.verifyCodeModeHost(host)).toThrow('code-mode-host-unavailable')
      botProof.verifyCodeModeHost('/usr/bin/true')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['item', 'legacy', 'direct'] as const)('structured MCP reply succeeds for %s', mode => {
    const raw = replyRows(mode).map(value => ({ at: value.timestamp, value }))
    const outputs = verifyNativeTools(raw, 1030, 1070, ['reply'], { session, turn: 'turn-1' })
    expect(verifyNativeTools(raw, 1030, 1070, ['reply'], { session, turn: 'turn-1', exact: true })).toEqual(outputs)
    expect(outputs).toHaveLength(1)
    expect(outputs[0].output.content).toEqual([{ type: 'text', text: 'sent' }])
    expect(JSON.parse(outputs[0].arguments)).toEqual({ chat_id: 'C0CODEX78', reply_in: 'thread', thread_ts: '1.000001', text: 'answer' })
  })
  function toolsTurnReplies() {
    const rows = replyRows('item', 'turn-1', 1040, 1050, session, 'TOOLS78-DONE')
    const first = structuredClone(rows[1])
    first.payload.item.id = 'exec-00466db2-1d56-4c70-a28b-65bdc426ff2b'
    first.payload.item.arguments = { chat_id: 'C0CODEX78', reply_in: 'channel', text: 'TOOLS78-FIRST' }
    rows.splice(1, 0, first)
    const calls = verifyNativeTools(rows.map(value => ({ at: value.timestamp, value })), 1030, 1070, ['reply'], { session, turn: 'turn-1' })
    const target = { label: 'codex78', channel: 'C0CODEX78', thread: '1.000001', since: 1030, text: 'TOOLS78-DONE' }
    const post = { event: 'api', method: 'chat.postMessage', label: target.label, channel: target.channel,
      answer: 'ok', ts: new Date(1045).toISOString() }
    const records = [{ ...post, text: 'TOOLS78-FIRST' }, { ...post, thread_ts: target.thread, text: target.text }]
    return { calls, records, target }
  }
  test('the tools turn must prove both the top-level post and the final threaded reply', () => {
    const { calls, records, target } = toolsTurnReplies()
    expect(botProof.verifyReplyEffects(calls, records, target)).toBe(records[1])
    refuse(() => botProof.verifyReplyEffects(calls.slice(1), records, target))
    refuse(() => botProof.verifyReplyEffects(calls, records.slice(1), target))
    refuse(() => botProof.verifyReplyEffects(calls, [...records, records[1]], target))
  })
  test.each([
    ['channel omits reply_in', 'TOOLS78-FIRST', { reply_in: undefined }],
    ['channel chooses thread', 'TOOLS78-FIRST', { reply_in: 'thread' }],
    ['channel includes null thread_ts', 'TOOLS78-FIRST', { thread_ts: null }],
    ['channel includes a timestamp', 'TOOLS78-FIRST', { thread_ts: '1.000001' }],
    ['thread omits reply_in', 'TOOLS78-DONE', { reply_in: undefined }],
    ['thread chooses channel', 'TOOLS78-DONE', { reply_in: 'channel' }],
    ['thread omits thread_ts', 'TOOLS78-DONE', { thread_ts: undefined }],
    ['thread names another message', 'TOOLS78-DONE', { thread_ts: '2.000002' }],
  ] as const)('the tools turn rejects one invalid destination when %s', (_name, text, patch) => {
    const { calls, records, target } = toolsTurnReplies()
    const selected = calls.find(c => JSON.parse(c.arguments).text === text)!
    const invalid = { ...selected, arguments: JSON.stringify({ ...JSON.parse(selected.arguments), ...patch }) }
    refuse(() => botProof.verifyReplyEffects(calls.map(c => c === selected ? invalid : c), records, target),
      'reply-destination-or-count-invalid')
  })
  const changes: [string, 'item' | 'direct' | 'legacy', (rows: any[]) => void][] = [
    ['exec only', 'item', r => { r.splice(1, 1) }],
    ['outer missing', 'item', r => { r.shift() }],
    ['outer output missing', 'item', r => { r.pop() }],
    ['unrelated custom call', 'item', r => { r[0].payload.name = 'other' }],
    ['unrelated nested id', 'item', r => { r[1].payload.item.id = 'call-other' }],
    ['duplicate completion', 'item', r => { r.splice(1, 0, r[1]) }],
    ['duplicate outer output', 'item', r => { r.push(r[2]) }],
    ['wrong turn', 'item', r => { r[1].payload.turn_id = 'other' }],
    ['wrong session', 'item', r => { r[1].payload.thread_id = 'other' }],
    ['failed result', 'item', r => { r[1].payload.item.status = 'failed' }],
    ['MCP error', 'item', r => { r[1].payload.item.result.isError = true }],
    ['foreign server', 'legacy', r => { r[1].payload.invocation.server = 'peer' }],
    ['wrong tool', 'legacy', r => { r[1].payload.invocation.tool = 'react' }],
    ['transport error', 'legacy', r => { r[1].payload.result = { Err: fakeToken(BOT_TOKEN_PREFIX) } }],
    ['tool error', 'legacy', r => { r[1].payload.result.Ok.isError = true }],
    ['direct output only', 'direct', r => { r.splice(1, 1) }],
    ['direct without result', 'direct', r => { r.pop() }],
    ['foreign namespace', 'direct', r => { r[0].payload.namespace = 'mcp__peer' }],
    ['wrong direct call', 'direct', r => { r[1].payload.item.id = 'other' }],
    ['wrong output id', 'direct', r => { r[2].payload.call_id = 'other' }],
    ['reordered result', 'direct', r => { r.reverse() }],
    ['mismatched arguments', 'direct', r => { r[0].payload.arguments = '{}' }],
    ['outside turn', 'direct', r => { r[1].timestamp = 1090 }],
  ]
  test.each(changes)('rejects %s', (_label, mode, change) => {
    const rows = replyRows(mode)
    change(rows)
    refuse(() => verifyNativeTools(rows.map(value => ({ at: value.timestamp, value })), 1030, 1070, ['reply'], { session, turn: 'turn-1' }))
  })
})

test('own-post edits and fetched history must bind to the actual Slack post', () => {
  const channel = 'C0CODEX78', incoming = '1.000001', posted = '2.000001'
  const operations = [
    { method: 'chat.postMessage', channel, text: 'TOOLS78-FIRST', response_ts: posted },
    { method: 'chat.update', channel, text: 'TOOLS78-EDITED', message_ts: posted },
    { method: 'reactions.add', channel, name: 'white_check_mark', timestamp: incoming },
    { method: 'conversations.history', channel },
  ]
  const history = [{ name: 'fetch_messages', output: { content: [{ type: 'text', text: JSON.stringify([{ ts: posted, text: 'TOOLS78-FIRST' }]) }] } }]
  verifyToolEffects(operations, history, channel, incoming)
  refuse(() => verifyToolEffects(operations.map(r => r.method === 'chat.update' ? { ...r, message_ts: incoming } : r), history, channel, incoming))
  refuse(() => verifyToolEffects(operations, [], channel, incoming))
  refuse(() => verifyToolEffects(operations, [{ name: 'fetch_messages', output: { content: [{ type: 'text', text: '[]' }] } }], channel, incoming))
  refuse(() => verifyToolEffects(operations.filter(r => r.method !== 'chat.postMessage'), history, channel, incoming))
  assertNoLeak({ operations, history })
})

test('long instructions require the sole source marker beyond the UTF-8 boundary', () => {
  const signature = 'SOURCE-ONLY-SIGNATURE'
  verifyLongInstruction(Buffer.from('Ω'.repeat(8193) + signature), signature)
  refuse(() => verifyLongInstruction(Buffer.from(signature + ' '.repeat(20000)), signature))
  refuse(() => verifyLongInstruction(Buffer.from(' '.repeat(20000)), signature))
  refuse(() => verifyLongInstruction(Buffer.from(' '.repeat(20000) + signature + signature), signature))
  refuse(() => verifyLongInstruction(Buffer.from(' '.repeat(131072) + signature), signature))
})

test.each(['C0CODEX78', 'D0CODEX78'])('routing and Slack reply/reaction proof reject a peer destination, duplicates and missing intake in %s', channel => {
  const ts = '1.000001', label = 'codex78', text = 'OK'
  const records = [{ event: 'api', method: 'chat.postMessage', ts: new Date(1000).toISOString(), label, channel, thread_ts: ts, text, answer: 'ok' }]
  const expectation = { label, channel, thread: ts, text, since: 900 }
  expect(verifySlackReply(records, expectation)).toEqual(records[0])
  refuse(() => verifySlackReply([...records, ...records], expectation))
  refuse(() => verifySlackReply([{ ...records[0], label: 'peer78' }], expectation))
  refuse(() => verifySlackReply([{ ...records[0], thread_ts: '2.000001' }], expectation))
  const journals = { codex78: [{ kind: 'accepted', source: 'slack', channel, ts }], peer78: [] as any[] }
  const expected = [{ key: label, channel, ts, accepted: true }]
  const outputs = [{ method: 'chat.postMessage' as const, label, channel, thread: ts, text, since: 900, until: 1100 }]
  verifyRouting(journals, records, expected, outputs)
  journals.peer78.push(journals.codex78[0]); refuse(() => verifyRouting(journals, records, expected, outputs))
  journals.peer78 = []; refuse(() => verifyRouting(journals, records, [{ ...expected[0], accepted: false }]))
  const reactions = ['queued', 'delivered'].map((name, index) => ({ seq: index + 1, event: 'api', method: 'reactions.add', label, channel, timestamp: ts, name, answer: 'ok' }))
  const want = { label, channel, ts, queued: 'queued', delivered: 'delivered' }
  verifyReactions(reactions, want)
  refuse(() => verifyReactions(reactions.slice(1), want))
  refuse(() => verifyReactions([...reactions, reactions[0]], want))
  assertNoLeak({ records, reactions })
})

test('conversation identity alone and echoing an old fact into a fresh session cannot establish continuity', () => {
  const before = { instance_id: instance, session_id: 'old' }, after = { ...before }, fact = 'conversation-only-secret'
  verifyContinuation(before, after, fact, fact)
  refuse(() => verifyContinuation(before, { ...after, session_id: 'new' }, fact, fact))
  refuse(() => verifyContinuation(before, after, fact, 'missing'))
  verifyContinuation(before, { ...after, session_id: 'new' }, fact, 'new answer', true)
  refuse(() => verifyContinuation(before, { ...after, session_id: 'new' }, fact, fact, true))
})

// Extract guarded command bodies without importing/executing the observer.
function observationBranch(command: string, next: string) {
  const text = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-assertions.ts'), 'utf8')
  const marker = command === 'ready' ? "} else if (command === 'ready' || command === 'drain') {"
    : command === 'switch-checkpoint' ? "} else if (command === 'switch-stopped' || command === 'switch-queued' || command === 'switch-checkpoint') {"
    : command === 'upload' ? "} else if (command === 'upload' || command === 'files') {"
    : `} else if (command === '${command}') {`
  const start = text.indexOf(marker) + marker.length, end = text.indexOf(`} else if (command === '${next}'`, start)
  expect(start).toBeGreaterThan(marker.length); expect(end).toBeGreaterThan(start)
  return new Bun.Transpiler({ loader: 'ts' }).transformSync(text.slice(start, end))
}

function onFirstUse<T>(load: () => T) {
  let value: T | undefined
  return () => value ??= load()
}
describe('Test 78 private AD observations', () => {
  // Exercise the guarded observer with inert pipes and the real retry helper.
  const compile = onFirstUse(() => {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-assertions.ts'), 'utf8')
    const body = source.match(/^    const readPipe = [\s\S]*?(?=^    const remember = )/m)![0]
    return new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(body)} return { ad, row } }`)
  })
  const work = '/private/bot', good = { instance_id: instance, cwd: work, state: 'waiting' }
  const busy = JSON.stringify({ err_name: 'ErrStoreBusy', message: LEAK_SENTINEL })
  type Answer = { code: number; err?: string; out?: string; elapsed?: number; signal?: string }
  function fixture(...answers: Answer[]) {
    const calls: string[][] = [], waits: number[] = [], timers: number[] = []
    let now = 0
    const clock = { now: () => now, sleep: async (ms: number) => { waits.push(ms); now += ms } }
    async function* pipe(text: string) {
      yield Buffer.from(text.slice(0, 3))
      yield Buffer.from(text.slice(3))
    }
    const facts: object[] = []
    const { ad, row } = compile()({
      snapshot, rememberFacts: (patch: object) => facts.push(patch),
      instance, work, proof: botProof, paths: { home: '/private' }, guard: { under: () => true },
      join, realpathSync: (path: string) => path, process: { env: {} }, Date: clock,
      setTimeout: (_fn: () => void, ms: number) => timers.push(ms), clearTimeout() {},
      readAdFixture: (verb: string, read: () => Promise<unknown>, deadline: number, isBusy: (error: unknown) => boolean) =>
        readAdFixture(verb, read, deadline, isBusy, clock),
      Bun: { spawn: (argv: string[]) => {
        calls.push(argv.slice(1))
        const answer = answers.shift()!
        return { stdout: pipe(answer.out ?? ''), stderr: pipe(answer.err ?? ''), exitCode: answer.code,
          signalCode: answer.signal, exited: Promise.resolve().then(() => { now += answer.elapsed ?? 0; return answer.code }) }
      } },
    })
    return { ad, row, calls, waits, timers, facts }
  }
  test('one busy row read retries within its original allowance and checks the returned identity', async () => {
    const h = fixture({ code: 1, err: busy, elapsed: 20 }, { code: 0, out: JSON.stringify(good) })
    expect(await h.row()).toEqual(good)
    expect(h.facts).toEqual([{ row: snapshot.projectCodexRowSummary(good, instance, work), rollout: null }])
    expect(h.calls).toEqual(Array(2).fill(['get', '--instance-id', instance]))
    expect(h.waits).toEqual([250])
    expect(h.timers).toEqual([10000, 9730])
    const wrong = fixture({ code: 1, err: busy }, { code: 0, out: JSON.stringify({ ...good, cwd: '/other' }) })
    exactRefusal(await expectRejection(wrong.row()), 'ad-row-binding-invalid')
  })
  test('a busy row exhausts five attempts without disclosing stderr', async () => {
    const h = fixture(...Array(6).fill({ code: 1, err: busy }))
    exactRefusal(await expectRejection(h.row()), 'ad-observation-failed')
    expect(h.calls).toHaveLength(5)
    expect(h.waits).toEqual([250, 250, 250, 250])
  })
  test.each(['version', 'get-permission'])('%s stays single-attempt on a busy envelope', async verb => {
    const h = fixture({ code: 1, err: busy })
    exactRefusal(await expectRejection(h.ad(verb)), 'ad-observation-failed')
    expect(h.calls).toEqual([[verb]])
    expect(h.waits).toEqual([])
  })
  const errors: [string, Answer][] = [
    ['another error', { code: 1, err: JSON.stringify({ err_name: 'ErrInternal', message: LEAK_SENTINEL }) }],
    ['invalid JSON', { code: 1, err: LEAK_SENTINEL + busy }],
    ['two envelopes', { code: 1, err: busy + '\n' + busy }],
    ['a wrapped envelope', { code: 1, err: '[' + busy + ']' }],
    ['a zero exit with invalid stdout', { code: 0, err: busy, out: LEAK_SENTINEL }],
    ['a signal', { code: 137, err: busy, signal: 'SIGKILL' }],
    ['oversized stderr', { code: 1, err: busy + ' '.repeat(1024 * 1024) }],
    ['oversized stdout', { code: 0, out: JSON.stringify(good) + ' '.repeat(1024 * 1024) }],
  ]
  test.each(errors)('%s cannot trigger a retry or escape the closed diagnostic', async (_name, answer) => {
    const h = fixture(answer)
    exactRefusal(await expectRejection(h.row()), 'ad-observation-failed')
    expect(h.calls).toHaveLength(1)
    expect(h.waits).toEqual([])
  })
  test('the earlier launch deadline caps the wait and forbids late rows', async () => {
    const h = fixture({ code: 1, err: busy, elapsed: 40 })
    exactRefusal(await expectRejection(h.row(instance, 100)), 'ad-observation-failed')
    expect(h.calls).toHaveLength(1)
    expect(h.timers).toEqual([100])
    expect(h.waits).toEqual([60])
    const late = fixture({ code: 0, out: JSON.stringify(good), elapsed: 10000 })
    exactRefusal(await expectRejection(late.row()), 'ad-observation-failed')
    expect(late.calls).toHaveLength(1)
    const expired = fixture()
    exactRefusal(await expectRejection(expired.row(instance, 0)), 'ad-observation-failed')
    expect(expired.calls).toEqual([])
  })
})

function lazyObserver(body: () => string) {
  const compile = onFirstUse(() => new Function('deps', `with (deps) { return (async () => { ${body()} })() }`))
  return (deps: Record<string, unknown>): Promise<void> => compile()(deps)
}
function fixtureFile<T>(files: Record<string, T>, name: string): T {
  if (!Object.hasOwn(files, name)) throw new Error('unexpected fixture read')
  return files[name]!
}
const transitionFiles = { selectors: 'selectors', trail: 'trail', shim: 'shim', server: 'server' }
const markTransition = lazyObserver(() => observationBranch('transition-mark', 'edit-instructions'))
async function savedTransition(name: string, row: unknown, prefix: Record<string, Buffer>, inputs: unknown[], at: number) {
  const saved: Record<string, any> = {}
  await markTransition({ args: [name], row: async () => row, remember: () => {}, proof: botProof, transitionFiles,
    save: (file: string, value: unknown) => { saved[file] = structuredClone(value) },
    read: (file: string) => fixtureFile(prefix, file), json: (file: string) => fixtureFile({ 'inputs.json': inputs }, file),
    dir: '.', join, Date: { now: () => at } })
  return fixtureFile(saved, name)
}

test('actual ready/fresh observer accepts no-session readiness, then binds first-input publication', async () => {
  const before = { instance_id: instance, agent: 'codex', session_id: 'previous', jsonl_path: '/private/previous', state: 'waiting' }
  let after = { ...before, labels: { tag_prompt: '1' }, session_id: '', jsonl_path: '', transcript_status: 'no_session' }
  let completions: { seq: number; session: string }[] = []
  const ready = new Function('row', 'remember', 'proof', 'args', `const command = 'ready'; return (async()=>{${observationBranch('ready', 'expect-input')}})()`)
  const fresh = new Function('json', 'join', 'dir', 'args', 'observe', 'target', 'proof', `return (async()=>{${observationBranch('fresh-row', 'transition-mark')}})()`)
  const runFresh = () => fresh(() => before, join, '/private', ['before.json', '1.000001'], async () => ({ value: after, journal: [], result: { completions } }),
    () => ({ seq: 1 }), { verifyFreshConversation })
  await ready(async () => after, () => {}, { requireEvidence }, [instance])
  await expectRejectionToThrow(runFresh(), 'fresh-conversation-missing')
  after = { ...after, session_id: 'published', jsonl_path: '/private/published', transcript_status: 'available' }
  completions = [{ seq: 1, session: 'published' }]
  await runFresh()
  for (const mutation of [{ session_id: 'previous' }, { instance_id: 'cscb_peer78' }, { agent: 'claude' }]) {
    const saved = after; after = { ...after, ...mutation }
    await expectRejectionToThrow(runFresh(), 'fresh-conversation-missing'); after = saved
  }
  completions = [{ seq: 1, session: 'foreign-completion' }]
  await expectRejectionToThrow(runFresh(), 'fresh-conversation-missing')
  assertNoLeak({ before, after, completions })
})

test.each(['pass', 'input-fails', 'fresh-fails', 'early-check'] as const)('instruction scenario handles first-input sequencing and restores resume: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-instructions-'))
  try {
    const source = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
    let instruction = source.match(/^bot_instruction\(\) \{[\s\S]*?^\}/m)![0]
    if (mode === 'early-check') instruction = instruction.replace('        bot_wait ready', '        bot_wait ready\n        bot_assert fresh-row before-instructions.json')
    const restore = source.match(/^bot_restore_resume\(\) \{[\s\S]*?^\}/m)![0]
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${instruction}
${restore}
SLACK_STATE_DIR=private; BOT_CHANNEL=C0CODEX78; BOT_TS=1.000001; published=0; resume=1
bot_apply() { if [[ "$1" == *false* ]]; then resume=0; else resume=1; echo restored; fi; }
jq() { [[ "$resume" == 1 ]]; }
stop_server() { :; }; bot_start_server() { :; }
bot_wait() { if [[ "$1" == ready ]]; then [[ "$published" == 0 ]]; echo ready-without-session; else echo completed; fi; }
bot_push() { echo first-input; [[ '${mode}' != input-fails ]]; published=1; }
bot_assert() { if [[ "$1" == fresh-row ]]; then [[ "$published" == 1 && '${mode}' != fresh-fails ]]; echo fresh; fi; }
bot_instruction own
`], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    expect(child.status).toBe(mode === 'pass' ? 0 : 1)
    expect(child.stdout.trim().split('\n').at(-1)).toBe('restored')
    if (mode === 'pass') expect(child.stdout).toBe('ready-without-session\nfirst-input\ncompleted\nfresh\nrestored\n')
    if (mode === 'early-check') expect(child.stdout).not.toContain('first-input')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

function transitionFixture(kind = 'clean') {
  const before = { instance_id: instance, agent: 'codex', session_id: session, jsonl_path: path, started_at: new Date(500).toISOString(), state: 'waiting' }
  return { before, after: { ...before }, kind, since: 1000, takeAt: 1500, until: 1800, completedSession: session,
    launches: [{ at: 1250, instance, resume: true, session }], resumeCalls: [1100], successes: [1200],
    trail: [{ event: 'ad.resume.moved_to_pending', instance_id: instance, session_id: session, source: 'ad_resume',
      prior_state: 'ended', ts: new Date(1150).toISOString() }] }
}
test.each(['clean', 'stop-start', 'death'])('%s requires its own new launch and matching cold resume', kind => {
  const f = transitionFixture(kind); verifyLifecycleTransition(f)
  for (const change of [{ started_at: new Date(1200).toISOString() }, { started_at: new Date(900).toISOString() },
    { session_id: 'other' }, { instance_id: 'cscb_peer78' }]) refuse(() => verifyLifecycleTransition({ ...f, after: { ...f.after, ...change } }))
  for (const launches of [[], [{ ...f.launches[0], at: 900 }], [{ ...f.launches[0], at: 1501 }], [{ ...f.launches[0], instance: 'cscb_peer78' }],
    [{ ...f.launches[0], session: 'other' }], [{ ...f.launches[0], resume: false }], [...f.launches, ...f.launches]]) {
    refuse(() => verifyLifecycleTransition({ ...f, launches }))
  }
  const move = f.trail[0]
  for (const trail of [[], [move, move], [{ ...move, instance_id: 'cscb_peer78' }], [{ ...move, session_id: 'other' }],
    [{ ...move, source: 'other' }], [{ ...move, ts: new Date(1099).toISOString() }], [{ ...move, ts: new Date(1201).toISOString() }],
    ...['ad.resume.restored', 'ad.spawn.reused', 'ad.spawn.reuse_restored'].map(event => [move, { ...move, event }])]) {
    refuse(() => verifyLifecycleTransition({ ...f, trail }))
  }
  for (const changes of [{ completedSession: 'other' }, { resumeCalls: [] }, { resumeCalls: [1100, 1120] },
    { successes: [] }, { successes: [1150, 1200] }, { successes: [1600] }]) {
    refuse(() => verifyLifecycleTransition({ ...f, ...changes }))
  }
  verifyLifecycleTransition({ ...f, trail: [move, { ...move, instance_id: 'cscb_peer78' }] })
  assertNoLeak(f)
})
test('server-only restart keeps the native launch and allows no selector launch', () => {
  const cold = transitionFixture('server'), f = { ...cold, launches: [], resumeCalls: [], successes: [], trail: [] }
  verifyLifecycleTransition(f)
  for (const changes of [{ after: { ...f.after, started_at: new Date(1200).toISOString() } },
    { launches: cold.launches }, { trail: cold.trail }, { resumeCalls: cold.resumeCalls }, { successes: cold.successes }])
    refuse(() => verifyLifecycleTransition({ ...f, ...changes }))
})

// Run the scenario's actual marked call filter against a recorded process lifetime.
// Only the Bun handoff is intercepted. No live process discovery or AD invocation.
function transitionCalls(before: unknown, shim: string, kind: string, command = 'transition') {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-resumes-'))
  try {
    writeFileSync(join(root, command === 'switch' ? 'queued-before.json' : 'before.json'), JSON.stringify(before))
    writeFileSync(join(root, 'shim'), shim)
    const end = command === 'switch' ? '2.800000' : '1.110000'
    writeFileSync(join(root, 'processes'), `proc\tserver\t456\t77\t1.050000\tserver\ngone\t456\t77\t${end}\n`)
    const shared = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
    const helpers = ['_scenario_to_us', '_scenario_record_load', '_scenario_role_at', '_scenario_split_line',
      '_scenario_eval_words', '_scenario_decode_words', '_scenario_ad_verb', '_scenario_shim_diagnostic',
      '_scenario_read_log', '_scenario_query_prep', '_scenario_cscb_ad_scan', 'cscb_ad_calls',
      '_scenario_log_mark', 'ad_shim_mark', '_scenario_ad_window', 'cscb_ad_calls_between']
      .map(name => shared.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0])
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${helpers.join('\n')}
${scenarioFunction('bot_assert')}
require_ci_image() { :; }; require_scenario_home() { :; }; fail() { exit 17; }
SCENARIO_ROOT="$HOME"; SCENARIO_FMK=1; SCENARIO_AD_SHIM_LOG="$HOME/shim"
SCENARIO_CSCB_RECORD="$HOME/processes"; _SCENARIO_REAL_CSCB_RECORD="$HOME/unused"
BOT_DIR="$HOME"; BOT_ASSERT=observer
expected="$2"
bun() { [[ "$1" == observer && "$2" == "$expected" && "$#" == 6 ]] || exit 18; cat "$6"; }
bot_assert "$2" before.json 1.000001 "$1"
`, 'observer-test', kind, command], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'wc', 'tr', 'mkdir', 'mktemp', 'sed', 'cat'] }),
      encoding: 'utf8', timeout: 3000,
    })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.status).toBe(0)
    return Buffer.from(child.stdout)
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test('actual transition observer checks marked prefixes, CSCB caller lifetime, AD success and the bound completion', async () => {
  const f = transitionFixture()
  const rows = {
    selectors: jsonl(f.launches), trail: jsonl(f.trail),
    shim: Buffer.from('call\t1.100000\t123\t456\tcscb\t--store-path store resume --instance-id cscb_codex78\n'),
    server: Buffer.from('[1970-01-01T00:00:01.200Z] [slack] spawnForPersona: resumed "codex78" (key=codex78)\n'),
  }
  const prefix = { ...rows, selectors: jsonl([{ ...f.launches[0], at: 800 }]),
    'shim.send-exits': Buffer.from('send-v1\t0.900000\t101\t456\t0\n') }
  const before = await savedTransition('before.json', f.before, prefix, [{ key: 'codex78', ts: 'seed' }], f.since)
  expect(before.inputCount).toBe(1)
  expect(before.marks.exits).toEqual(botProof.transitionMark(prefix['shim.send-exits']))
  const branch = new Function('json', 'join', 'dir', 'args', 'observe', 'target', 'proof', 'transitionFiles', 'read', 'receipts', 'instance',
    `return (async()=>{${observationBranch('transition', 'source-count')}})()`)
  const filtered = new Map<string, Buffer>()
  const invoke = (suffix: Partial<typeof rows>, previous = prefix, completed = session, kind = 'clean') => {
    const read = (name: keyof typeof rows) => Buffer.concat([fixtureFile(previous, name), suffix[name] ?? Buffer.alloc(0)])
    const shim = read('shim').toString(), key = kind + '\n' + shim
    if (!filtered.has(key)) filtered.set(key, transitionCalls(before, shim, kind))
    return branch((name: string) => fixtureFile({ '/private/before.json': before }, name), join, '/private', ['before.json', '1.000001', kind, 'calls'],
      async () => ({ value: f.after, journal: [], result: { completions: [{ seq: 1, session: completed, receiptAt: f.takeAt, at: f.until }] } }),
      () => ({ seq: 1 }), botProof, transitionFiles, (name: keyof typeof rows | 'calls') =>
        name === 'calls' ? filtered.get(key) : read(name), receipts, instance)
  }
  await invoke(rows)
  // A convincing command name cannot establish caller identity, even on a recycled PID.
  const unrelated = Buffer.from(rows.shim.toString().replace('123\t456', '321\t987'))
  const afterExit = Buffer.from(rows.shim.toString().replace('1.100000', '1.120000'))
  const second = Buffer.from(rows.shim.toString().replace('1.100000\t123', '1.105000\t124'))
  for (const shim of [unrelated, afterExit, Buffer.concat([rows.shim, second])])
    await expectRejectionToThrow(invoke({ ...rows, shim }), 'native-relaunch-missing')
  await invoke({ ...rows, shim: Buffer.concat([unrelated, rows.shim]) })
  await invoke({ shim: unrelated }, prefix, session, 'server')
  await expectRejectionToThrow(invoke({ shim: rows.shim }, prefix, session, 'server'), 'server-restarted-native-launch')
  await expectRejectionToThrow(invoke({}), 'native-relaunch-missing')
  await expectRejectionToThrow(invoke(rows, prefix, 'foreign'), 'transition-conversation-changed')
  for (const name of Object.keys(rows) as (keyof typeof rows)[]) {
    await expectRejectionToThrow(invoke({ ...rows, [name]: undefined }), name === 'selectors' ? 'transition-resume-missing' : 'native-relaunch-missing')
    await expectRejectionToThrow(invoke(rows, { ...prefix, [name]: Buffer.from('tampered\n') }), 'transition-boundary-lost')
  }
  for (const name of ['server', 'shim'] as const) {
    const foreign = Buffer.from(rows[name].toString().replaceAll('codex78', 'peer78'))
    await expectRejectionToThrow(invoke({ ...rows, [name]: foreign }), 'native-relaunch-missing')
    await invoke({ ...rows, [name]: Buffer.concat([foreign, rows[name]]) })
  }
})

test('Test 78 starts between the two Slack socket snapshots and their per-persona waits', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-sockets-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_socket_query')}
${scenarioFunction('bot_start_server')}
BOT_KEY=codex78; SCENARIO_FIXTURES=fixtures; SCENARIO_ROOT=root
SLACK_STATE_DIR=state; SCENARIO_AD_SHIM_LOG=shim; SCENARIO_SLACK_RECORD=record
bun() {
    [[ "$1" == fixtures/real-case-assertions.ts && "$3" == state && "$5" == shim && "$6" == root && "$7" == record && "$4" == "$8" ]]
    echo "$2 $8 \${9:-snapshot}" >&2
    if [[ "$2" == socket-tickets ]]; then echo "old-$8"; fi
}
bot_assert() { echo "mark $*" >&2; }
start_server() { echo "start $*" >&2; }
bot_wait() { echo "wait $*" >&2; }
wait_until() { [[ "$1" == 60 ]]; shift 2; "$@"; }
bot_start_server --live
`], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.status).toBe(0)
    expect(child.stderr.trim().split('\n')).toEqual([
      'socket-tickets codex78 snapshot', 'socket-tickets peer78 snapshot',
      'mark startup-warnings mark', 'start --live', 'wait startup-warnings register',
      'socket-reopened codex78 old-codex78', 'socket-reopened peer78 old-peer78',
    ])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([0, 23])('named restart inherits the startup delay and preserves CLI status %s', status => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-clean-'))
  try {
    const shared = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
    const exec = shared.match(/^_scenario_cscb_exec\(\) \{[\s\S]*?^\}/m)![0]
    const config = join(root, 'config.json'), cli = join(root, 'inert-cli')
    const prepare = scenarioFunction('bot_prepare')
    expect(prepare).toContain('health_check_interval:0,session_restart_delay:1')
    expect(prepare).toContain('messages_waiting_grace_period:0,')
    writeFileSync(config, '{"session_restart_delay":1,"resume_enabled":true}\n')
    writeFileSync(config + '.last-applied', 'original')
    writeFileSync(cli, `#!/usr/bin/env bash
[[ "$#" == 2 && "$1" == clean_restart && "$2" == codex78 ]] || exit 34
echo restarted
exit "$RESTART_EXIT"
`, { mode: 0o700 })
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${exec}
${scenarioFunction('bot_clean_restart')}
${scenarioFunction('bot_disable_restart')}
${scenarioFunction('bot_restart')}
bot_apply() { exit 33; }
bot_seed_conversation() { :; }; bot_assert() { :; }
_scenario_harness_tmux() { [[ "$1" == --private ]]; }; bot_stopped() { :; }
configuration_record_matches() { [[ "$(< "$2")" == original && "$3" == applied ]]; }
stop_server() { [[ "$1" == --stop-bots ]]; echo stopped; }
bot_start_server() {
    [[ "$1" == --live && ! -e "$SLACK_STATE_DIR/config.json.last-applied" ]]
    jq -e '.session_restart_delay == 0 and .resume_enabled' "$SLACK_STATE_DIR/config.json"
    exit 0
}
bot_clean_restart
bot_clean_restart
bot_restart stop-start
`], { cwd: root, env: hostSafeChildEnv(root, { tools: ['bash', 'date', 'jq', 'mv'], extras: {
      SCENARIO_ROOT: root, BOT_DIR: root, SLACK_STATE_DIR: root, SCENARIO_CLI: cli, SCENARIO_FMK: '0', RESTART_EXIT: String(status),
    } }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(root) })
    expect(child.error).toBeUndefined()
    expect(child.status).toBe(status)
    expect(child.stdout).toBe(status ? 'restarted\n' : 'restarted\nrestarted\nstopped\ntrue\n')
    expect(child.stderr).toBe('')
    expect(readFileSync(status ? config + '.last-applied' : join(root, 'before-manual-restarts.last-applied'), 'utf8')).toBe('original')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('composed routing audits every post, including explicit tools, permission and lifecycle effects', () => {
  const label = 'codex78', channel = 'C0CODEX78', ts = '1.000001'
  const journals = { codex78: [{ kind: 'accepted', source: 'slack', channel, ts }], peer78: [] }
  const inputs = [{ key: label, channel, ts, accepted: true }]
  const expected = [
    { method: 'chat.postMessage' as const, label, channel, thread: ts, text: 'expected reply', since: 900, until: 1100 },
    { method: 'chat.postMessage' as const, label, channel, thread: null, text: 'TOOLS78-FIRST', since: 900, until: 1100 },
    { method: 'chat.postMessage' as const, label, channel, thread: null, text: 'validated permission request', since: 900, until: 1100 },
    { method: 'chat.postMessage' as const, label, channel, thread: null, text: 'explicit required lifecycle notice', since: 900, until: 1100 },
  ]
  const records = expected.map(e => ({ event: 'api', method: e.method, label, channel, thread_ts: e.thread, text: e.text, answer: 'ok', ts: new Date(1000).toISOString() }))
  const check = (rows: typeof records) => {
    verifySlackReply(rows, { label, channel, thread: ts, text: 'expected reply', since: 900 })
    verifyRouting(journals, rows, inputs, expected)
  }
  check(records)
  for (const [bytes, thread_ts] of [[35, '2.000001'], [501, null]] as const) {
    const extra = { ...records[0], text: 'x'.repeat(bytes), thread_ts }
    expect(() => check([...records, extra])).toThrow('unexpected-output-count')
  }
  for (const extra of [{ ...records[0], text: 'unintended', channel: 'C0PEER78', thread_ts: null },
    { ...records[0], text: 'unintended', thread_ts: '2.000001' }, { ...records[0], label: 'peer78', thread_ts: null },
    { ...records[0], text: 'unintended', thread_ts: null }]) refuse(() => check([...records, extra]))
  for (const i of [1, 2, 3]) {
    refuse(() => check(records.map((r, j) => j === i ? { ...r, channel: 'C0PEER78' } : r)))
    refuse(() => check(records.filter((_, j) => j !== i)))
  }
  refuse(() => verifyOutputPopulation(records, expected.slice(0, 3)))
  assertNoLeak({ records, expected })
})

const mcpLine = (at: number, text: string) => `[${new Date(at).toISOString()}] ${text}\n`
function mcpFixture() {
  const key = 'codex78', text = 'MEMORY78-COPPER-ORBIT', channel = 'C0CODEX78', thread = '1.000001'
  const native = { instance_id: 'cscb_codex78', agent: 'codex', session_id: 'native-session', started_at: 'native-start', jsonl_path: '/private/native.jsonl' }
  const before = { server: { pid: 78, startTicks: '100', port: 4178, observedAt: 1000 }, native: { ...native }, session: 'old-session', log:
    mcpLine(800, '[slack] HTTP POST /mcp session=(none)') +
    mcpLine(810, '[slack] HTTP POST /mcp session=old-session') +
    mcpLine(811, '[slack] Session "old-session" initialized') +
    mcpLine(812, '[registry] Mapped MCP session ID "old-session" to persona=codex78') +
    mcpLine(900, '[registry] Mapped MCP session ID "old-peer" to persona=peer78') }
  const after = { server: { pid: 79, startTicks: '200', port: 4178, observedAt: 2000 }, native: { ...native }, log:
    // The peer may initialize before I; its unambiguous mapping cannot be
    // misclassified as this Bot's init or discarded to conceal an early init.
    mcpLine(2020, '[slack] HTTP POST /mcp session=(none)') +
    mcpLine(2021, '[slack] HTTP GET /mcp session=new-peer') +
    mcpLine(2022, '[slack] HTTP POST /mcp session=new-peer') +
    mcpLine(2023, '[slack] Session "new-peer" initialized') +
    mcpLine(2024, '[registry] Mapped MCP session ID "new-peer" to persona=peer78') +
    mcpLine(2170, '[slack] HTTP POST /mcp session=old-session') +
    mcpLine(2180, '[slack] HTTP POST /mcp session=(none)') +
    mcpLine(2190, '[slack] HTTP POST /mcp session=new-session') +
    mcpLine(2191, '[slack] Session "new-session" initialized') +
    mcpLine(2192, '[registry] Mapped MCP session ID "new-session" to persona=codex78') +
    mcpLine(2200, '[slack] HTTP POST /mcp session=new-session') }
  return { key, before, after, seq: 1, takeAt: 2130, completeAt: 2400, replyText: text,
    journal: [{ kind: 'accepted', seq: 1, source: 'slack', received_at: 2100, channel, ts: thread },
      { kind: 'delivered', seq: 1, at: 2140 }],
    turn: 'turn-1', native: replyRows('item', 'turn-1', 2160, 2350, native.session_id, text).map(value => ({ at: value.timestamp, value })),
    slack: [{ event: 'api', method: 'chat.postMessage', label: key, channel, thread_ts: thread, text, answer: 'ok', ts: new Date(2210).toISOString() }],
  }
}
const orderMcpLines = (text: string) => text.trimEnd().split('\n').sort().join('\n') + '\n'

describe('same-port MCP recovery uses existing access/admission and own-turn evidence', () => {
  test('input precedes the Bot init; an independently mapped peer may initialize earlier', () => {
    const f = mcpFixture()
    expect(lastMcpAdmission(f.before.log, f.key).session).toBe('old-session')
    const result = verifyMcpRecovery(f)
    expect(result).toEqual({ serverChanged: true, samePort: true, inputBeforeInit: true, oldSessionUsed: true,
      reinitialized: true, samePersona: true, replyOnNewSession: true })
    assertNoLeak(result)
  })
  const mutations: [string, string, (f: ReturnType<typeof mcpFixture>) => void][] = [
    ['init before native take-in', 'init-before-input', f => { f.after.log = orderMcpLines(f.after.log.replace(
      mcpLine(2180, '[slack] HTTP POST /mcp session=(none)'), mcpLine(2110, '[slack] HTTP POST /mcp session=(none)'))) }],
    ['no old-session request', 'old-session-missing', f => { f.after.log = f.after.log.replace(mcpLine(2170, '[slack] HTTP POST /mcp session=old-session'), '') }],
    ['new session equals old', 'session-reused', f => { f.after.log = f.after.log.replaceAll('new-session', 'old-session') }],
    ['different admitted persona', 'persona-changed', f => { f.after.log = f.after.log.replace('to persona=codex78', 'to persona=other78') }],
    ['reply uses old session', 'reply-session-invalid', f => { f.after.log = f.after.log.replace(mcpLine(2200, '[slack] HTTP POST /mcp session=new-session'), mcpLine(2200, '[slack] HTTP POST /mcp session=old-session')) }],
    ['same server process', 'server-unchanged', f => { f.after.server = { ...f.before.server, observedAt: 2000 } }],
    ['changed listener port', 'port-changed', f => { f.after.server.port++ }],
    ['changed native conversation', 'native-changed', f => { f.after.native.session_id = 'another-native-session' }],
    ['missing pre-restart admission', 'old-admission-missing', f => { f.before.log = '' }],
    ['wrong pre-restart session snapshot', 'old-admission-missing', f => { f.before.session = 'wrong-session' }],
    ['not first input after restart', 'input-not-first', f => { f.journal.unshift({ kind: 'accepted', seq: 0, source: 'slack', received_at: 2050, channel: 'C0CODEX78', ts: '1.000000' }) }],
    ['earlier intake before the new-server checkpoint', 'input-not-first', f => { f.journal.unshift({ kind: 'accepted', seq: 0, source: 'slack', received_at: 1995, channel: 'C0CODEX78', ts: '1.000000' }) }],
    ['receipt before take-in', 'input-order-invalid', f => { f.journal[1].at = 2101 }],
    ['missing new admission', 'new-admission-missing', f => { f.after.log = f.after.log.replace(mcpLine(2192, '[registry] Mapped MCP session ID "new-session" to persona=codex78'), '') }],
    ['ambiguous anonymous init', 'init-unbound', f => { f.after.log = orderMcpLines(f.after.log + mcpLine(2179, '[slack] HTTP POST /mcp session=(none)')) }],
    ['missing initialized notification', 'init-order-invalid', f => { f.after.log = f.after.log.replace(mcpLine(2191, '[slack] Session "new-session" initialized'), '') }],
    ['missing successful native reply result', 'reply-missing', f => { f.native.pop() }],
    ['unrelated native text', 'reply-missing', f => { f.native[1].value.payload.item.arguments.text = 'other' }],
    ['foreign native channel', 'reply-missing', f => { f.native[1].value.payload.item.arguments.chat_id = 'C0PEER78' }],
    ['unrelated native thread', 'reply-missing', f => { f.native[1].value.payload.item.arguments.thread_ts = '2.000001' }],
    ['slack effect before request', 'reply-missing', f => { f.slack[0].ts = new Date(2159).toISOString() }],
    ['slack effect after result', 'reply-missing', f => { f.slack[0].ts = new Date(2360).toISOString() }],
    ['second native reply id for one post', 'reply-missing', f => {
      const another = structuredClone(f.native[1])
      another.value.payload.item.id = 'exec-00466db2-1d56-4c70-a28b-65bdc426ff2b'
      f.native.splice(1, 0, another)
    }],
    ['wrong Slack reply thread', 'reply-missing', f => { f.slack[0].thread_ts = '2.000001' }],
    ['unintended peer post in I thread', 'cross-post', f => { f.slack.push({ ...f.slack[0], label: 'peer78', text: 'unintended' }) }],
    ['reply lacks a new-session access', 'reply-session-invalid', f => { f.after.log = f.after.log.replace(mcpLine(2200, '[slack] HTTP POST /mcp session=new-session'), '') }],
    ['incomplete log line', 'log-invalid', f => { f.after.log = f.after.log.trimEnd() }],
  ]
  test.each(mutations)('%s fails with its specific safe reason', (_name, reason, mutate) => {
    const f = mcpFixture(); mutate(f)
    let error: unknown
    try { verifyMcpRecovery(f) } catch (caught) { error = caught }
    assertNoLeak(error)
    expect(error).toBeInstanceOf(Error)
    expect(botEvidenceFailureReason(error)).toBe(`mcp-recovery-${reason}`)
  })
  test('HTTP/admission contamination and arbitrary failure text never reach diagnostics', () => {
    const f = mcpFixture(), token = fakeToken(BOT_TOKEN_PREFIX)
    f.after.log = f.after.log.replace('to persona=codex78', `to persona=${token}`)
    let error: unknown
    try { verifyMcpRecovery(f) } catch (caught) { error = caught }
    const diagnostic = botEvidenceFailureReason(new Error(token))
    assertNoLeak({ error, diagnostic })
    expect(botEvidenceFailureReason(error)).toBe('mcp-recovery-log-invalid')
    expect(diagnostic).toBe('evidence-unavailable-or-rejected')
  })
})

// Synthetic unexpected permission records, used only to test refusal/cleanup.
function toolTurn(phase: 'exercise' | 'restore' | 'download' | 'upload' = 'exercise') {
  const channel = 'C0CODEX78', label = 'codex78', ts = '1700000000.000001', own = '1700000000.000002'
  const stamp = (n: number) => new Date(n).toISOString()
  const assignment = { channel, delivery: phase === 'exercise' ? 'mentions' : 'all', intent: 'assignment', attempt_id: phase }
  const tools = phase === 'exercise' ? {
    edit_message: { chat_id: channel, message_id: own, text: 'TOOLS78-EDITED' },
    react: { chat_id: channel, message_id: ts, emoji: 'white_check_mark' },
    fetch_messages: { channel }, set_channel_delivery: assignment,
  } : phase === 'restore' ? { set_channel_delivery: assignment } : {
    ...(phase === 'download' ? { download_attachment: { chat_id: channel, message_id: own } } : {}),
  }
  const post = { event: 'api', method: 'chat.postMessage', label, channel, answer: 'ok' }
  const before: any[] = [], native: any[] = [], records: any[] = []
  if (phase === 'exercise') records.push({ ...post, response_ts: own, text: 'TOOLS78-FIRST', ts: stamp(1020) })
  for (const [i, [name, args]] of Object.entries(tools).entries()) {
    const request_token = `efe0cafe-1111-4000-8000-12345678900${i}`, at = 1100 + i * 100
    const tool_name = 'mcp__slack_channel_router__' + name
    const request = { request_token, request_id: i + 1, requested_at: stamp(1000), tool_name, tool_input: JSON.stringify(args), decision: null, hook_alive: true }
    before.push(request)
    const response_ts = `1700000001.00000${i}`
    records.push({ ...post, ts: stamp(at + 5), response_ts, text: tool_name,
      blocks: buildPermissionBlocks(tool_name, args, instance, request_token) })
    records.push({ event: 'push', event_type: 'block_actions', label, channel, user: 'U0HUMAN78', message_ts: response_ts,
      ts: stamp(at + 10), actions: [{ type: 'button', action_id: encodePermissionActionId('allow', instance, request_token) }] })
    native.push({ name, arguments: request.tool_input, at, resultAt: at + 20, output: { content: [] } })
  }
  const turn = { item: { channel, ts, received_at: 1000 }, phase, records, parseAction: parsePermissionActionId, attachmentTs: own }
  const row = { state: 'check_permission', instance_id: instance, agent: 'codex', permission_requests: structuredClone(before) }
  return { turn, row, before, native, records }
}

describe('stale CSCB prompts at leg boundaries', () => {
  const getObserver = onFirstUse(() => new Function('command', 'args', 'row', 'remember', 'proof', 'instance', 'permissionActions', 'ad',
    'slack', 'join', 'paths', 'toolRequests', 'existsSync', 'lines', 'json', 'writeFileSync', 'appendFileSync', 'process', 'console',
    `return (async()=>{${observationBranch('ready', 'expect-input')}})()`))
  test.each(['drain', 'ready'])('%s denies each matching prompt once and journals each reason outside the retry', async command => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-stale-'))
    try {
      const observer = getObserver()
      const f = toolTurn(), log: string[] = [], reads: string[] = []
      const requests = join(root, 'bot-stale-attempts.jsonl'), click = join(root, 'bot-tool-click.json')
      const text = (file: string) => readFileSync(file, 'utf8')
      const posts = f.records.filter(r => r.event === 'api')
      let records = posts.slice(0, 1), substitute = false
      const observe = () => observer(command, [], () => f.row, () => {}, botProof, instance, () => ({ parsePermissionActionId }),
        (verb: string, flag: string, token: string) => {
          expect([verb, flag]).toEqual(['get-permission', '--request-token'])
          reads.push(token)
          return substitute ? f.before[0] : f.before.find(r => r.request_token === token)
        }, () => records, join, { root }, requests, existsSync,
        (path: string) => text(path).trim().split('\n').map(line => JSON.parse(line)),
        (path: string) => JSON.parse(text(path)), writeFileSync, appendFileSync, { env: { BOT_DIAGNOSTIC_LEG: 'files' } },
        { log: (s: string) => log.push(s) })
      // Already attempted by the previous turn, with an uncertain acknowledgment.
      writeFileSync(requests, JSON.stringify(f.before[0].request_token) + '\n')
      await expectRejectionToThrow(observe(), 'permission-destination-invalid')
      records = posts
      substitute = true
      await expectRejectionToThrow(observe(), 'tool-permission-invalid')
      substitute = false
      expect(existsSync(click)).toBe(false)
      // The earlier post is late. It cannot block a second, already bound prompt.
      const order = [f.before[2], f.before[1], f.before[3]]
      records = posts.filter(p => p !== posts[2])
      for (const request of order) {
        await observe()
        records = posts
        const action = JSON.parse(text(click)).interactive.actions[0]
        expect(parsePermissionActionId(action.action_id)).toEqual({ decision: 'deny', instanceId: instance, requestToken: request.request_token })
      }
      // AD has not yet removed the rows. No replay, even from a later poll.
      if (command === 'ready') await expectRejectionToThrow(observe(), 'ad-not-ready')
      else await observe()
      expect(reads.slice(1)).toEqual(order.map(r => r.request_token))
      expect(log).toEqual(['click', 'click', 'click'])
      const reasons = text(join(root, 'bot-reasons-files.log'))
      const expected = ['fetch_messages', 'react', 'set_channel_delivery'].map(n => 'stale-tool-prompt:' + n)
      expect(reasons.trim().split('\n')).toEqual(expected)
      expect(botProof.recentReasons(reasons + '1-2\tad-not-ready\n1-2\tok\n').reason).toBe(expected[0])
      assertNoLeak({ log, reasons })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['unknown', 'hostile'])('%s router denial closes the request for the next leg without replay or disclosure', async mode => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-stale-'))
    try {
      const observer = getObserver()
      const f = toolTurn('download'), request = f.before[0], log: string[] = [], reads: string[] = []
      const name = mode === 'hostile' ? fakeToken(BOT_TOKEN_PREFIX) + LEAK_SENTINEL + '\nunsafe' : 'future_tool'
      request.tool_name = 'mcp__slack_channel_router__' + name
      f.row.permission_requests[0].tool_name = request.tool_name
      f.records[0].blocks = buildPermissionBlocks(request.tool_name, JSON.parse(request.tool_input), instance, request.request_token)
      const text = (file: string) => readFileSync(file, 'utf8')
      const clickPath = join(root, 'bot-tool-click.json')
      const observe = (command: string, leg: string) => observer(command, [], () => f.row, () => {}, botProof, instance,
        () => ({ parsePermissionActionId }), (verb: string, flag: string, token: string) => {
          expect([verb, flag, token]).toEqual(['get-permission', '--request-token', request.request_token])
          reads.push(token); return request
        }, () => f.records, join, { root }, join(root, 'tool-requests'), existsSync,
        (path: string) => text(path).trim().split('\n').map(line => JSON.parse(line)),
        (path: string) => JSON.parse(text(path)), writeFileSync, appendFileSync,
        { env: { BOT_DIAGNOSTIC_LEG: leg } }, { log: (s: string) => log.push(s) })
      // An unknown name is handled only by this sticky-failure Deny path.
      await observe('ready', 'files')
      const click = JSON.parse(text(clickPath))
      expect(click.interactive.actions).toEqual([{ type: 'button',
        action_id: encodePermissionActionId('deny', instance, request.request_token) }])
      expect(click.interactive.message.ts).toBe(f.records[0].response_ts)
      expect(click.label).toBe('codex78')
      // An uncertain ACK with the same request still open cannot cause replay,
      // including during cleanup or the following leg's real readiness check.
      await observe('drain', 'files')
      await expectCredentialSafeRefusal(observe('ready', 'n3'), 'ad-not-ready')
      expect(log).toEqual(['click'])
      expect(reads).toEqual([request.request_token])
      // The inert AD fixture closes the exact denied request, then publishes
      // waiting. Both the old leg and the next leg now call actual readiness.
      request.decision = 'deny'; request.hook_alive = false
      Object.assign(f.row.permission_requests[0], request)
      f.row.state = 'waiting'
      Object.assign(f.row, { labels: { tag_prompt: '1' } })
      await observe('ready', 'files')
      await observe('ready', 'n3')
      const reasons = text(join(root, 'bot-reasons-files.log'))
      expect(reasons).toBe('stale-tool-prompt:unknown\n')
      expect(botProof.recentReasons(reasons + '1-2\tok\n').reason).toBe('stale-tool-prompt:unknown')
      expect(existsSync(join(root, 'bot-reasons-n3.log'))).toBe(false)
      expect(log).toEqual(['click'])
      expect(reads).toEqual([request.request_token])
      assertNoLeak({ log, click, reasons, files: writtenFile(root) })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['known', 'unknown'].flatMap(name =>
    ['peer', 'mismatched', 'closed', 'decided', 'wrong-channel', 'wrong-deny', 'shell'].map(mode => [name, mode])))('refuses %s %s without an action', (name, mode) => {
    const f = toolTurn('download'), open = f.row.permission_requests[0]
    if (name === 'unknown') {
      open.tool_name = f.before[0].tool_name = 'mcp__slack_channel_router__future_tool'
      f.records[0].blocks = buildPermissionBlocks(open.tool_name, JSON.parse(open.tool_input), instance, open.request_token)
    }
    if (mode === 'peer') f.row.instance_id = 'cscb_peer78'
    if (mode === 'mismatched') open.request_id++
    if (mode === 'closed') open.hook_alive = false
    if (mode === 'decided') open.decision = 'allow'
    if (mode === 'wrong-channel') f.records[0].channel = 'C0OTHER'
    if (mode === 'wrong-deny') f.records[0].blocks[1].elements[1].action_id = encodePermissionActionId('deny', 'cscb_peer78', open.request_token)
    if (mode === 'shell') open.tool_name = f.before[0].tool_name = 'exec_command'
    expect(() => botProof.staleToolDenial(f.row, f.before[0], f.records, parsePermissionActionId)).toThrow()
  })
  test.each(['late', 'on-failure', 'ack-lost', 'refused'])('%s fails the affected leg and checks readiness again in the next leg', mode => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-drain-'))
    try {
      const child = spawnSync('bash', ['-c', `set -euo pipefail
${['bot_leg', 'bot_poll', 'bot_wait', 'bot_prompt_progress', 'bot_drain_failure'].map(scenarioFunction).join('\n')}
BOT_POLL_SEQUENCE=0 SCENARIO_ROOT="$HOME" mode="$1"
wait_until() { shift 2; "$@" || "$@" || "$@" || exit 55; }
bot_assert() {
    case "$1" in
        leg) echo "leg $2 $3" ;;
        ready)
            if [[ "$BOT_CURRENT_LEG" == n3 ]]; then
                echo 'ready n3' >&2
                [[ -e "$HOME/click" ]] || return 1
                return 0
            fi
            if [[ ! -e "$HOME/poll" ]]; then : > "$HOME/poll"; return 1; fi
            if [[ "$mode" == refused ]]; then echo refused; elif [[ ! -e "$HOME/click" ]]; then echo click; fi ;;
        drain) if [[ "$mode" == on-failure && ! -e "$HOME/click" ]]; then echo click; fi ;;
    esac
}
bot_submit_click() {
    [[ ! -e "$HOME/click" && "$1" == "$HOME/bot-tool-click.json" ]] || exit 32
    : > "$HOME/click"
    echo "click $BOT_CURRENT_LEG"
    [[ "$mode" != ack-lost ]] || return 29
}
bot_retain_evidence() { [[ "$#" == 4 ]] || echo "retained $1"; }
first() { if [[ "$mode" == on-failure ]]; then return 17; fi; bot_wait ready; echo should-not-pass; }
bot_leg files first
bot_leg n3 bot_wait ready
`, 'drain', mode], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000 })
      expect(child.status).toBe(0)
      const rc = mode === 'on-failure' ? 17 : mode === 'ack-lost' ? 29 : 1
      expect(child.stdout).toBe((mode === 'refused' ? '' : 'click files\n') + `retained files\nleg files ${rc}\n`
        + (mode === 'refused' ? 'retained n3\nleg n3 55\n' : 'leg n3 0\n'))
      expect(child.stderr).toBe('ready n3\n'.repeat(mode === 'refused' ? 3 : 1))
      assertNoLeak([child.stdout, child.stderr])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

// Synthetic current tool turns, never a native capture or acceptance result.
function promptFreeTurn(phase: 'exercise' | 'restore' | 'download' | 'upload' = 'exercise') {
  const rejected = toolTurn(phase)
  const reply = (text: string) => ({ name: 'reply', arguments: JSON.stringify({ chat_id: rejected.turn.item.channel,
    reply_in: 'thread', thread_ts: rejected.turn.item.ts, text }), output: { content: [{ type: 'text', text: 'sent' }] } })
  const first = { ...reply('TOOLS78-FIRST'), arguments: JSON.stringify({ chat_id: rejected.turn.item.channel,
    reply_in: 'channel', text: 'TOOLS78-FIRST' }) }
  const calls = phase === 'exercise' ? [first, ...rejected.native, reply('TOOLS78-DONE')]
    : [...rejected.native, reply(phase === 'restore' ? 'RESTORED78' : phase === 'download' ? 'FILES78-DONE' : 'UPLOAD78-DONE')]
  const raw: { at: number; value: any }[] = calls.flatMap((call, i) => {
    const at = 1100 + i * 100, call_id = `synthetic-tool-${i}`, args = JSON.parse(call.arguments)
    return [
      { at, value: { type: 'response_item', payload: { type: 'function_call', namespace: 'mcp__slack_channel_router',
        name: call.name, call_id, arguments: call.arguments } } },
      { at: at + 20, value: { type: 'event_msg', payload: { type: 'item_completed', thread_id: session, turn_id: 'turn-1',
        item: { type: 'McpToolCall', id: call_id, server: 'slack-channel-router', tool: call.name,
          arguments: args, status: 'completed', result: call.output } } } },
      { at: at + 21, value: { type: 'response_item', payload: { type: 'function_call_output', call_id, output: 'synthetic output' } } },
    ]
  })
  const row = { permission_requests: [] as any[], unproven_requests: [] as any[] }
  const turn = { ...rejected.turn, records: rejected.records.filter(r => r.text === 'TOOLS78-FIRST') }
  const trail = [{ instance_id: instance, ts: new Date(1800).toISOString(), event: 'ad.hook.fired', event_name: 'Stop' }]
  const decode = () => verifyNativeTools(raw, 1000, 2000, ['reply', ...botProof.requestedTools(phase)], { session, turn: 'turn-1', exact: true })
  return { turn, row, trail, raw, rejected, decode,
    verify: () => botProof.verifyPromptFreeTools(turn, row, decode(), trail),
    changeArgs(index: number, change: (args: any) => void) {
      const args = raw[index * 3 + 1].value.payload.item!.arguments
      change(args); raw[index * 3].value.payload.arguments = JSON.stringify(args)
    },
  }
}

function directLifecycle(f: ReturnType<typeof promptFreeTurn>, wrongOrder = false) {
  const [edit, editEnd, editOutput, react, reactEnd, reactOutput] = structuredClone(f.raw.slice(3, 9))
  const begin = (request: typeof edit, end: typeof editEnd, at: number) => ({ at,
    value: { type: 'event_msg', payload: { type: 'mcp_tool_call_begin', turn_id: 'turn-1',
      call_id: request.value.payload.call_id, invocation: { server: 'slack-channel-router',
        tool: end.value.payload.item!.tool, arguments: structuredClone(end.value.payload.item!.arguments) } } } })
  const first = wrongOrder ? react : edit, second = wrongOrder ? edit : react
  first.at = 1200; second.at = 1210
  // The wrong-order case has precisely the expected COMPLETION sequence.
  // The positive reverses completion order while retaining invocation order.
  const ends = wrongOrder ? [editEnd, editOutput, reactEnd, reactOutput] : [reactEnd, reactOutput, editEnd, editOutput]
  ends.forEach((r, i) => { r.at = 1220 + i })
  f.raw.splice(3, 6, first, begin(first, wrongOrder ? reactEnd : editEnd, 1201),
    second, begin(second, wrongOrder ? editEnd : reactEnd, 1211), ...ends)
}

function nestedLifecycle(f: ReturnType<typeof promptFreeTurn>, mode: 'item' | 'legacy' = 'item', starts = true) {
  const children = []
  for (let i = 0; i < f.raw.length; i += 3) {
    const [request, end] = structuredClone(f.raw.slice(i, i + 3)), call = end.value.payload.item!
    const id = `exec-00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
    const invocation = { server: call.server, tool: call.tool, arguments: call.arguments }
    if (starts) children.push({ at: request.at + 1, value: { type: 'event_msg', payload: {
      type: 'mcp_tool_call_begin', turn_id: 'turn-1', call_id: id, invocation: structuredClone(invocation) } } })
    if (mode === 'legacy') children.push({ at: end.at, value: { type: 'event_msg', payload: {
      type: 'mcp_tool_call_end', turn_id: 'turn-1', call_id: id, invocation, result: { Ok: call.result } } } })
    else {
      call.id = id
      Object.assign(end.value.payload, { started_at_ms: request.at + 1, completed_at_ms: end.at })
      children.push(end)
    }
  }
  // Deliberately opaque/invalid source and printed text: only structured
  // children prove native invocations, never the enclosing cell's strings.
  f.raw.splice(0, f.raw.length,
    { at: 1080, value: { type: 'response_item', payload: {
      type: 'custom_tool_call', name: 'exec', call_id: 'cell', input: 'not valid Code Mode source' } } },
    ...children,
    { at: 1790, value: { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'cell', output: 'not native evidence' } } })
}

function extraNestedBegin(f: ReturnType<typeof promptFreeTurn>) {
  nestedLifecycle(f)
  const begin = structuredClone(f.raw[1])
  begin.at = 1780
  begin.value.payload.call_id = 'exec-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  f.raw.splice(-1, 0, begin)
}

function unsupportedNativeItem(f: ReturnType<typeof promptFreeTurn>, envelope: string) {
  const row = structuredClone(f.raw.find(r => r.value.payload.type === 'item_completed')!)
  row.at = 1780
  row.value.type = envelope
  row.value.payload.type = 'item_unknown'
  row.value.payload.item.id = 'exec-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  f.raw.splice(-1, 0, row)
}

describe('preapproved router tools retain complete native evidence', () => {
  test.each(['event_msg', 'unknown_envelope'])('non-strict consumers retain their existing MCP item filtering: %s', envelope => {
    const f = promptFreeTurn(); nestedLifecycle(f); unsupportedNativeItem(f, envelope)
    const calls = verifyNativeTools(f.raw, 1000, 2000, ['reply', ...botProof.requestedTools('exercise')], { session, turn: 'turn-1' })
    expect(calls.map(call => call.name)).toEqual(['reply', 'edit_message', 'react', 'fetch_messages', 'set_channel_delivery', 'reply'])
  })
  test('CAX1-TR1 rejects wrong invocation order despite the expected completion sequence', () => {
    const f = promptFreeTurn(); directLifecycle(f, true)
    expect(f.raw.filter(r => r.value.payload.type === 'item_completed').map(r => r.value.payload.item!.tool))
      .toEqual(['reply', 'edit_message', 'react', 'fetch_messages', 'set_channel_delivery', 'reply'])
    refuse(f.verify, 'native-tool-result-invalid')
  })
  test('CAX1-TR1 rejects an unfinished nested begin inside a completed opaque Code Mode cell', () => {
    const f = promptFreeTurn(); extraNestedBegin(f)
    refuse(f.verify, 'native-tool-result-missing')
  })
  test('native invocation order is independent of completion order', () => {
    const f = promptFreeTurn(); directLifecycle(f)
    expect(f.raw.filter(r => r.value.payload.type === 'item_completed').map(r => r.value.payload.item!.tool))
      .toEqual(['reply', 'react', 'edit_message', 'fetch_messages', 'set_channel_delivery', 'reply'])
    f.verify()
    expect(f.decode().map(c => c.name)).toEqual(['reply', 'edit_message', 'react', 'fetch_messages', 'set_channel_delivery', 'reply'])
  })
  test.each(['item', 'legacy'] as const)('nested %s starts close and order multiple invocations in one cell', mode => {
    const f = promptFreeTurn(); nestedLifecycle(f, mode)
    f.verify()
    // Reordering only native begins must fail even if end order still fits.
    const begins = f.raw.filter(r => r.value.payload.type === 'mcp_tool_call_begin')
    const a = f.raw.indexOf(begins[1]), b = f.raw.indexOf(begins[2])
    ;[f.raw[a], f.raw[b]] = [f.raw[b], f.raw[a]]
    refuse(f.verify)
  })
  test('completed-item native start timestamps can order nested calls without persisted begins', () => {
    const f = promptFreeTurn(); nestedLifecycle(f, 'item', false)
    // Complete reaction before edit, retaining each native start timestamp.
    const a = f.raw[2], b = f.raw[3]
    a.at = 1330; a.value.payload.completed_at_ms = 1330
    ;[f.raw[2], f.raw[3]] = [b, a]
    f.verify()
    // Equal native start stamps alone cannot order children in a shared cell.
    a.value.payload.started_at_ms = b.value.payload.started_at_ms
    refuse(f.verify, 'native-tool-result-invalid')
  })
  test.each(['item', 'legacy'] as const)('nested %s invocation order cannot be replaced by end order', mode => {
    const f = promptFreeTurn(); nestedLifecycle(f, mode)
    const begins = f.raw.filter(r => r.value.payload.type === 'mcp_tool_call_begin')
    const ends = f.raw.filter(r => ['item_completed', 'mcp_tool_call_end'].includes(r.value.payload.type))
    const schedule = () => {
      begins.forEach((r, i) => { r.at = 1100 + i * 10 })
      ends.forEach((r, i) => {
        r.at = 1500 + i * 10
        if (mode === 'item') {
          r.value.payload.started_at_ms = begins.find(b => b.value.payload.call_id === r.value.payload.item.id)!.at
          r.value.payload.completed_at_ms = r.at
        }
      })
      f.raw.splice(1, f.raw.length - 2, ...begins, ...ends)
    }
    schedule(); f.verify()
    ;[begins[1], begins[2]] = [begins[2], begins[1]]
    schedule()
    refuse(f.verify, 'native-tool-result-invalid')
  })
  test('distinct observed begins resolve equal native millisecond start stamps', () => {
    const f = promptFreeTurn(); nestedLifecycle(f)
    for (const row of f.raw) if (row.value.payload.type === 'item_completed') row.value.payload.started_at_ms = 1090
    f.verify()
  })
  test('a direct legacy begin may precede its persisted request', () => {
    const rows = replyRows('direct'), end = rows[1].payload
    rows[1].payload = { type: 'mcp_tool_call_end', turn_id: 'turn-1', call_id: end.item.id,
      invocation: { server: end.item.server, tool: end.item.tool, arguments: end.item.arguments }, result: { Ok: end.item.result } }
    rows.unshift({ type: 'event_msg', timestamp: 1039, payload: { ...rows[1].payload, type: 'mcp_tool_call_begin', result: undefined } })
    expect(verifyNativeTools(rows.map(value => ({ at: value.timestamp, value })), 1030, 1070,
      ['reply'], { session, turn: 'turn-1', exact: true })).toHaveLength(1)
  })
  const lifecycleDamage: [string, (f: ReturnType<typeof promptFreeTurn>) => void][] = [
    ['duplicate begin', f => { f.raw.splice(2, 0, structuredClone(f.raw[1])) }],
    ['missing end', f => { f.raw.splice(2, 1) }],
    ['duplicate end', f => { f.raw.splice(3, 0, structuredClone(f.raw[2])) }],
    ['begin operation mismatch', f => { f.raw[1].value.payload.invocation.tool = 'react' }],
    ['begin arguments mismatch', f => { f.raw[1].value.payload.invocation.arguments = {} }],
    ['foreign begin server', f => { f.raw[1].value.payload.invocation.server = 'peer' }],
    ['foreign begin session', f => { (f.raw[1].value.payload as any).thread_id = 'peer' }],
    ['foreign begin turn', f => { f.raw[1].value.payload.turn_id = 'peer' }],
    ['nonfinite begin', f => { f.raw[1].at = NaN }],
    ['begin outside time window', f => { f.raw[1].at = 999 }],
    ['begin after end', f => { const begin = f.raw.splice(1, 1)[0]; f.raw.splice(2, 0, begin) }],
    ['begin outside enclosing cell', f => { const begin = f.raw.splice(1, 1)[0]; f.raw.unshift(begin) }],
    ['unrecognized lifecycle event', f => { f.raw[1].value.payload.type = 'mcp_tool_call_unknown' }],
    ['begin with unsupported envelope', f => { f.raw[1].value.type = 'response_item' }],
    ['end with unsupported envelope', f => { f.raw[2].value.type = 'response_item' }],
    ['unsupported MCP item event', f => { unsupportedNativeItem(f, 'event_msg') }],
    ['unsupported MCP item envelope', f => { unsupportedNativeItem(f, 'unknown_envelope') }],
    ['unsupported item-start variant', f => {
      const end = f.raw[2].value.payload
      f.raw[1].value.payload = { type: 'item_started', thread_id: session, turn_id: 'turn-1', item: end.item }
    }],
    ['foreign enclosing request owner', f => { (f.raw[0].value.payload as any).turn_id = 'peer' }],
    ['foreign enclosing output session', f => { (f.raw.at(-1)!.value.payload as any).thread_id = 'peer' }],
    ['failed enclosing output', f => { (f.raw.at(-1)!.value.payload as any).success = false }],
    ['wrong enclosing output kind', f => { f.raw.at(-1)!.value.payload.type = 'function_call_output' }],
    ['missing enclosing output', f => { f.raw.pop() }],
    ['extra closed empty cell', f => {
      const request = structuredClone(f.raw[0]), output = structuredClone(f.raw.at(-1)!)
      request.value.payload.call_id = output.value.payload.call_id = 'empty-cell'
      request.at = 1791; output.at = 1792
      f.raw.push(request, output)
    }],
    ['incomplete native timing', f => { delete (f.raw[2].value.payload as any).completed_at_ms }],
    ['native start outside cell', f => { (f.raw[2].value.payload as any).started_at_ms = 1070 }],
    ['native completion outside event', f => { (f.raw[2].value.payload as any).completed_at_ms = 1800 }],
    ['begin outside native timing', f => { f.raw[1].at = 1130 }],
    ['unproven legacy nested start order', f => {
      const rows = f.raw.filter(r => r.value.payload.type !== 'mcp_tool_call_begin')
      for (const row of rows) if (row.value.payload.type === 'item_completed') {
        const call = row.value.payload.item
        row.value.payload = { type: 'mcp_tool_call_end', turn_id: 'turn-1', call_id: call.id,
          invocation: { server: call.server, tool: call.tool, arguments: call.arguments }, result: { Ok: call.result } }
      }
      f.raw.splice(0, f.raw.length, ...rows)
    }],
  ]
  test.each(lifecycleDamage)('native lifecycle rejects %s', (_name, change) => {
    const f = promptFreeTurn(); nestedLifecycle(f); change(f); refuse(f.verify)
  })
  test.each(['exercise', 'restore', 'upload', 'download'] as const)('%s completes with exact calls and zero permission populations', phase => {
    const f = promptFreeTurn(phase)
    f.verify()
    expect(f.decode().map(c => c.name)).toEqual(phase === 'exercise'
      ? ['reply', 'edit_message', 'react', 'fetch_messages', 'set_channel_delivery', 'reply']
      : phase === 'restore' ? ['set_channel_delivery', 'reply'] : phase === 'download' ? ['download_attachment', 'reply'] : ['reply'])
    verifyOutputPopulation(f.turn.records, phase === 'exercise' ? [{ method: 'chat.postMessage', label: 'codex78',
      channel: f.turn.item.channel, thread: null, text: 'TOOLS78-FIRST', since: 1000, until: 2000 }] : [])
    assertNoLeak(f.decode())
  })
  test.each(botProof.BOT_SLACK_TOOLS.flatMap(name => ['request', 'unproven', 'prompt', 'click', 'hook', 'decision'].map(kind => [name, kind])))
   ('rejects unexpected %s %s in the full permission population', (name, kind) => {
      const f = promptFreeTurn()
      const request = { ...f.rejected.before[0], tool_name: 'mcp__slack_channel_router__' + name }
      if (kind === 'request') f.row.permission_requests.push(request)
      if (kind === 'unproven') f.row.unproven_requests.push(request)
      if (kind === 'prompt') f.turn.records.push({ ...f.rejected.records[1], text: request.tool_name,
        blocks: buildPermissionBlocks(request.tool_name, {}, instance, request.request_token) })
      if (kind === 'click') f.turn.records.push({ ...f.rejected.records[2], tool_name: request.tool_name })
      if (kind === 'hook') f.trail.push(Object.assign({ ...f.trail[0], event_name: 'PermissionRequest' }, { tool_name: request.tool_name }))
      if (kind === 'decision') f.trail.push(Object.assign({ ...f.trail[0], event: 'ad.decide.called' }, { tool_name: request.tool_name }))
      refuse(f.verify, 'tool-permission-count-invalid')
    })
  test('unrelated or stale completion evidence cannot replace the own Stop trail', () => {
    const f = promptFreeTurn()
    f.trail[0].instance_id = 'cscb_peer78'
    refuse(f.verify, 'ad-completion-trail-missing')
    f.trail[0].instance_id = instance; f.trail[0].ts = new Date(900).toISOString()
    refuse(f.verify, 'ad-completion-trail-missing')
  })
  const mutations: [string, (f: ReturnType<typeof promptFreeTurn>) => void][] = [
    ['missing call', f => { f.raw.splice(3, 3) }],
    ['extra call', f => { const rows = structuredClone(f.raw.slice(3, 6)); for (const r of rows) {
      if (r.value.payload.call_id) r.value.payload.call_id += '-extra'
      if (r.value.payload.item) r.value.payload.item.id += '-extra'
    } f.raw.splice(6, 0, ...rows) }],
    ['wrong order', f => { const a = f.raw.splice(3, 3); f.raw.splice(6, 0, ...a) }],
    ['wrong owner turn', f => { f.raw[4].value.payload.turn_id = 'foreign' }],
    ['wrong native session', f => { f.raw[4].value.payload.thread_id = 'foreign' }],
    ['wrong server', f => { f.raw[4].value.payload.item!.server = 'foreign' }],
    ['failed native result', f => { f.raw[4].value.payload.item!.status = 'failed' }],
    ['missing MCP result', f => { delete (f.raw[4].value.payload.item as any).result }],
    ['error content', f => { (f.raw[4].value.payload.item!.result as any).isError = true }],
    ['missing outer output', f => { f.raw.splice(5, 1) }],
    ['request/result argument mismatch', f => { f.raw[3].value.payload.arguments = '{}' }],
    ['wrong edit destination', f => { f.changeArgs(1, a => { a.chat_id = 'C0PEER78' }) }],
    ['wrong edit target', f => { f.changeArgs(1, a => { a.message_id = f.turn.item.ts }) }],
    ['wrong edit text', f => { f.changeArgs(1, a => { a.text = 'changed' }) }],
    ['extra argument', f => { f.changeArgs(1, a => { a.extra = true }) }],
    ['wrong reaction target', f => { f.changeArgs(2, a => { a.message_id = 'foreign' }) }],
    ['wrong reaction emoji', f => { f.changeArgs(2, a => { a.emoji = 'other' }) }],
    ['wrong history target', f => { f.changeArgs(3, a => { a.channel = 'C0PEER78' }) }],
    ['unrequested history thread', f => { f.changeArgs(3, a => { a.thread_ts = f.turn.item.ts }) }],
    ['wrong assignment', f => { f.changeArgs(4, a => { a.delivery = 'all' }) }],
    ['missing assignment intent', f => { f.changeArgs(4, a => { delete a.intent }) }],
    ['empty assignment id', f => { f.changeArgs(4, a => { a.attempt_id = ' ' }) }],
    ['unrequested MCP call', f => { const r = structuredClone(f.raw[4]); r.value.payload.item!.tool = 'download_attachment'; f.raw.splice(5, 0, r) }],
    ['unfinished extra router request', f => { const r = structuredClone(f.raw[3]); r.value.payload.call_id += '-extra'; r.value.payload.name = 'download_attachment'; f.raw.push(r) }],
    ['extra foreign request', f => { const r = structuredClone(f.raw[3]); r.value.payload.call_id += '-foreign'; r.value.payload.namespace = 'foreign'; f.raw.push(r) }],
    ['orphan output', f => { const r = structuredClone(f.raw[5]); r.value.payload.call_id += '-orphan'; f.raw.push(r) }],
  ]
  test.each(mutations)('rejects %s despite zero approval evidence', (_name, change) => {
    const f = promptFreeTurn(); change(f); refuse(f.verify)
  })
  test.each(['restore', 'download'] as const)('%s requires its own exact operation arguments', phase => {
    const f = promptFreeTurn(phase)
    f.changeArgs(0, a => { if (phase === 'restore') a.delivery = 'mentions'; else a.message_id = f.turn.item.ts })
    refuse(f.verify, 'native-tool-result-invalid')
  })

  test.each((['tools', 'upload', 'files'] as const).flatMap(command =>
    ['none', 'request', 'unproven', 'prompt', 'click', 'hook', 'decision', 'wrong-operation', 'wrong-arguments', 'missing-output', 'no-completion',
      'unfinished-nested-begin', 'unsupported-mcp-item-event', 'unsupported-mcp-item-envelope',
      ...(command === 'tools' ? ['wrong-invocation-order', 'valid-invocation-order'] : [])]
      .map(damage => [command, damage] as const)))('the actual %s observer connects zero-permission and complete-native checks: %s', async (command, damage) => {
    const phase = command === 'tools' ? 'exercise' : command === 'files' ? 'download' : 'upload'
    const source = observationBranch(command === 'tools' ? 'tools' : 'upload', command === 'tools' ? 'upload' : 'download-unavailable')
      .replace(/await import\(['"]\.\/codex-bot-file-host\.ts['"]\)/, 'await fileHost()')
    const f = promptFreeTurn(phase), complete = { seq: 1, session, turn: 'turn-1', receiptAt: 1000, at: 2000 }
    const item = { ...f.turn.item, seq: 1 }
    if (phase === 'exercise') {
      f.turn.records[0].ts = new Date(1110).toISOString()
      f.turn.records.push(
        { event: 'api', method: 'chat.update', label: 'codex78', answer: 'ok', channel: item.channel,
          message_ts: f.turn.records[0].response_ts, text: 'TOOLS78-EDITED', ts: new Date(1210).toISOString() },
        { event: 'api', method: 'reactions.add', label: 'codex78', answer: 'ok', channel: item.channel,
          name: 'white_check_mark', timestamp: item.ts, ts: new Date(1310).toISOString() },
        { event: 'api', method: 'conversations.history', label: 'codex78', answer: 'ok', channel: item.channel, ts: new Date(1410).toISOString() },
      )
      f.raw[10].value.payload.item!.result = { content: [{ type: 'text', text: JSON.stringify([
        { ts: f.turn.records[0].response_ts, text: 'TOOLS78-FIRST' },
      ]) }] }
    }
    if (damage === 'request') f.row.permission_requests.push(f.rejected.before[0] ?? {})
    if (damage === 'unproven') f.row.unproven_requests.push({})
    if (damage === 'prompt') f.turn.records.push({ event: 'api', method: 'chat.postMessage', ts: new Date(1500).toISOString(), blocks: [{ elements: [{}] }] })
    if (damage === 'click') f.turn.records.push({ event: 'push', event_type: 'block_actions', ts: new Date(1500).toISOString() })
    if (damage === 'hook') f.trail.push({ ...f.trail[0], event_name: 'PermissionRequest' })
    if (damage === 'decision') f.trail.push({ ...f.trail[0], event: 'ad.decide.called' })
    if (damage === 'wrong-operation') f.raw[1].value.payload.item!.tool = 'fetch_messages'
    if (damage === 'wrong-arguments') {
      if (phase === 'upload') f.raw[1].value.payload.item!.arguments = {}
      else f.changeArgs(phase === 'exercise' ? 1 : 0, a => { a.chat_id = 'C0PEER78' })
    }
    if (damage === 'missing-output') f.raw.pop()
    if (damage === 'unfinished-nested-begin') extraNestedBegin(f)
    if (damage === 'unsupported-mcp-item-event' || damage === 'unsupported-mcp-item-envelope') {
      nestedLifecycle(f)
      unsupportedNativeItem(f, damage === 'unsupported-mcp-item-event' ? 'event_msg' : 'unknown_envelope')
    }
    if (damage === 'wrong-invocation-order' || damage === 'valid-invocation-order') directLifecycle(f, damage === 'wrong-invocation-order')
    let terminal = false
    const context = {
      proof: botProof, command, args: [item.ts, phase === 'exercise' ? 'exercise' : f.turn.attachmentTs],
      observe: async () => ({ journal: [], bindings: [], result: { completions: damage === 'no-completion' ? [] : [complete] },
        value: { state: 'waiting', ...f.row } }), target: () => item, slack: () => f.turn.records, ownNative: () => f.raw,
      lines: (path: string) => path.endsWith('ad-trail.jsonl') ? f.trail : [], join, paths: { home: '/private' }, key: 'codex78',
      expectReply() { terminal = true }, expectOutput() { terminal = true }, dir: '/private', state: '/private/state', Buffer,
      fileHost: async () => ({ FILE_BYTES: 'synthetic fixture', digest: () => 'synthetic-digest',
        verifyUpload: () => { terminal = true; return { file_ids: ['F78'] } }, verifyDownload: () => { terminal = true } }),
      json: () => ({ path: '/fixture' }), existsSync: () => true,
      readdirSync: () => [{ isDirectory: () => false, name: 'fixture' }], read: () => Buffer.from('synthetic fixture'),
    }
    const run = () => new Function(...Object.keys(context), `return (async()=>{${source}})()`)(...Object.values(context))
    if (damage === 'none' || damage === 'valid-invocation-order') { await run(); expect(terminal).toBe(true) }
    else {
      if (damage.startsWith('unsupported-mcp-item-')) await expectRejectionToThrow(run(), 'native-tool-result-invalid')
      else await expectRejectionToThrow(run())
      expect(terminal).toBe(false)
    }
  })
})

test.each(['allow', 'deny'] as const)('permission %s needs exact command, clicked AD token, delivered verdict and effect', decision => {
  const command = 'printf harmless > /private/probe'
  const before = { request_token: 'request-78', decision: null, tool_input: JSON.stringify({ command: ['bash', '-c', command] }) }
  const after = { ...before, decision, delivery: 'delivered' }, action = 'synthetic-action'
  const prompt = { response_ts: '1.000001', blocks: [{ text: { text: command } }, { elements: [{ action_id: action }] }] }
  const click = { event: 'push', message_ts: prompt.response_ts, actions: [{ action_id: action }] }
  const f = { before, after, command, instance, decision, prompt, click, effect: decision === 'allow',
    parseAction: () => ({ instanceId: instance, requestToken: before.request_token, decision }) }
  verifyPermission(f)
  refuse(() => verifyPermission({ ...f, effect: !f.effect }))
  refuse(() => verifyPermission({ ...f, command: command + ' changed' }))
  refuse(() => verifyPermission({ ...f, after: { ...after, delivery: 'not_confirmed' } }))
  refuse(() => verifyPermission({ ...f, click: { ...click, message_ts: '2.000001' } }))
  refuse(() => verifyPermission({ ...f, parseAction: () => ({ instanceId: 'peer', requestToken: before.request_token, decision }) }))
  assertNoLeak(f)
})

test('every required leg must independently pass exactly once', () => {
  const rows = BOT_LEGS.map(leg => safeLegResult(leg, true))
  expect(verifyLegs(rows).verdict).toBe('PASS')
  for (let i = 0; i < rows.length; i++) {
    refuse(() => verifyLegs(rows.filter((_, j) => j !== i)))
    refuse(() => verifyLegs(rows.map((r, j) => j === i ? safeLegResult(r.leg, false) : r)))
  }
  refuse(() => verifyLegs([...rows, rows[0]]))
  refuse(() => safeLegResult(fakeToken(BOT_TOKEN_PREFIX), true))
  assertNoLeak(rows)
})

test('guarded CLIs refuse a host before filesystem effects or native execution', () => {
  for (const name of ['codex-bot-assertions.ts', 'codex-bot-file-host.ts']) {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures', name), 'utf8')
    const first = source.match(/^async function main\(\) \{\n([^\n]+)/m)![1]!
    const seen: string[] = []
    const refuse = new Function('existsSync', first)
    expect(() => refuse((path: string) => { seen.push(path); return false })).toThrow('image-required')
    expect(seen).toEqual(['/etc/cscb-ci-image'])
    assertNoLeak(seen)
  }
})

test('leg runner preserves failure and continues independent legs', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-leg-'))
  try {
    const source = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
    const leg = source.match(/^bot_leg\(\) \{[\s\S]*?^\}/m)![0]
    const child = spawnSync('bash', ['-c', `set -euo pipefail\n${leg}\nbot_drain_failure() { :; }\nbot_assert() { case "$1" in helper-mark|helper-check) return 0 ;; esac; printf '%s %s\\n' "$2" "$3"; }\nbot_retain_evidence() { [[ "$#" == 4 ]] || printf 'retained %s\\n' "$1"; }\nfirst() { false; echo FALSE_PASS; }\nsecond() { :; }\nbot_leg first first\nbot_leg second second\n`], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000,
    })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    expect(child.status).toBe(0); expect(child.stdout).toBe('retained first\nfirst 1\nsecond 0\n')
    expect(child.stderr).toBe('')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

const launchArgs = ['--config=mcp_servers.slack.tools.reply.approval_mode="approve"',
  '--config=mcp_servers.slack.http_headers={"X-CSCB-Persona"="codex78"}', '--disable=goals', '--model=gpt-6.1-sol',
  '--no-alt-screen', '--no-daemon', '-c', 'hooks.SessionStart=[]', '--enable', 'write_stdin_approval']

test.each(['success', 'leg-failure', 'early-failure'] as const)('d1 r3 whole run %s obeys the source shell owner protocol', async mode => {
  const result = await replayCodexBotRun(mode)
  const refused = result.ops.filter(row => row.refused)
  if (mode === 'early-failure') {
    expect(result.status).not.toBe(0)
    expect(result.events).not.toContain('activate')
    expect(result.publications).toEqual([])
    expect(refused.length).toBeGreaterThan(0)
    expect(refused.every(row => row.refused === 'private-evidence-required')).toBe(true)
  } else {
    expect(result.output).not.toMatch(/unbound variable|receipt capture unavailable|external predicate failed/)
    expect(result.output).not.toContain('No such file')
    expect(result.output).not.toContain('command not found')
    expect(result.output).not.toContain('external ready file missing')
    expect(refused).toEqual([])
    expect(result.ops.find(row => row.op === 'launched')).toBeDefined()
    expect(result.legs.map(row => row.leg)).toEqual(result.declaredLegs)
    expect([...result.declaredLegs].sort()).toEqual([...BOT_LEGS].sort())
    expect(result.ops.filter(row => row.op === 'helper-mark')).toHaveLength(BOT_LEGS.length)
    expect(result.ops.some(row => row.op === 'ready' && row.leg === 'exit')).toBe(true)
    expect(result.ops.filter(row => row.op === 'capture')).toHaveLength(3)
    expect(result.ops.filter(row => row.op === 'scan-probe')).toHaveLength(1)
    if (mode === 'success') {
      expect(result.status).toBe(0)
      expect(result.legs.every(row => row.verdict === 'PASS')).toBe(true)
      expect(result.ops.slice(-3).map(row => row.op)).toEqual(['usage', 'guard', 'finish'])
      expect(result.publications).toEqual([true])
      expect(result.ops.some(row => row.op === 'terminal')).toBe(true)
    } else {
      expect(result.status).not.toBe(0)
      expect(result.legs.filter(row => row.verdict === 'FAIL').map(row => row.leg)).toEqual(['tools'])
      expect(result.ops.at(-1)?.op).toBe('abort')
      expect(result.events).toContain('retain:tools')
      expect(result.events).toContain('retain:exit')
      expect(result.publications).toEqual([false])
    }
  }
  assertNoLeak(result)
}, CODEX_BOT_REPLAY_TIMEOUT_MS)

test('d1 r4 missing server start cancels the timed-out replay before removing its root', async () => {
  const result = await replayCodexBotRun('success', { missingStart: true, childTimeoutMs: 1500, watchDeadlineMs: 4000 })
  expect(result.status).not.toBe(0)
  expect(result.events).toContain('activate')
  expect(result.ops.some(row => row.op === 'watch-launch')).toBe(true)
  expect(result.ops.some(row => row.op === 'launched')).toBe(false)
  expect(result.resources.pendingWatches).toBe(0)
  expect(result.resources.pendingDispatches).toBe(0)
  expect(result.resources.connections).toBe(0)
  expect(result.resources.pendingWaits).toBe(0)
  expect(result.resources.listenerOpen).toBe(false)
  expect(result.resources.watchRequests).toBe(1)
  expect(result.resources.settledWatchRequests).toBe(1)
  expect(result.resources.cancelledWatches).toBe(1)
  expect(existsSync(result.root)).toBe(false)
  assertNoLeak(result)
})

describe('Test 78 single-owner login and publication', () => {
  const loginObservers = onFirstUse(() => {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-assertions.ts'), 'utf8')
    const owner = source.match(/^function createBotOwner\([\s\S]*?^\}/m)![0]
    const create = new Function(new Bun.Transpiler({ loader: 'ts' }).transformSync(owner + '\nreturn createBotOwner'))()
    const stopBlock = source.match(/^  if \(command === 'server-stopped'\) \{[\s\S]*?^  \}/m)![0]
    const checkStop = new Function('command', 'paths', 'join', 'read', new Bun.Transpiler({ loader: 'ts' }).transformSync(stopBlock))
    const failureSource = readFileSync(join(import.meta.dir, 'real-agent/bot-failure-evidence.ts'), 'utf8')
    const ts = require('typescript') as typeof import('typescript')
    const retentionTree = ts.createSourceFile('retention.ts', failureSource, ts.ScriptTarget.Latest, true)
    let rowBlock = ''
    const findRow = (node: any) => { if (ts.isVariableDeclaration(node) && node.name.getText(retentionTree) === 'row') rowBlock = 'const ' + node.getText(retentionTree); ts.forEachChild(node, findRow) }
    findRow(retentionTree); expect(rowBlock).not.toBe('')
    const makeRowReader = new Function('deps', `with (deps) {
      ${new Bun.Transpiler({ loader: 'ts' }).transformSync(rowBlock)}
      return row;
    }`)
    const serve = new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(
      source.match(/^function serveBotLogin\([\s\S]*?^\}/m)![0])}; return serveBotLogin; }`)
    return { create, checkStop, makeRowReader, serve }
  })
  const roots: string[] = []
  afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }) })
  function harness(options: { stopOutput?: string; row?: (id: string, cwd: string) => unknown; leg?: string } = {}) {
    const { create, checkStop, makeRowReader, serve } = loginObservers()
    const root = mkdtempSync(join(tmpdir(), 'codex-bot-login-')), home = join(root, 'home'), stateDir = join(root, 'bot')
    roots.push(root)
    for (const dir of [home, stateDir]) mkdirSync(dir, { mode: 0o700 })
    const auth = join(home, 'auth.json'), mount = join(root, 'mount'), scan = createCodexScan()
    const grants = syntheticGrants('original', 'refreshed')
    const login = (file: string, name: string) => writeFileSync(file, JSON.stringify(grants[name]), { flag: 'wx', mode: 0o600 })
    login(mount, 'original')
    scan.collect(readCodexLogin(mount))
    const lease = createLoginControl({ uid: process.getuid!(), initial: readCodexLogin(mount), host: () => readCodexLogin(mount), unlock() {} })
    const script = 'test-78-fmk-real-codex-bot.sh'
    const tracker = trackCodexConsumers({ ...lease, model, source: mount, hostConfigKeys: encodeCodexHostConfigKeys([['model']]) }, script, 0)
    const bridge = tracker.control.start({ mount, home: dir => ({ dir, close() {} }), _fsType: () => TMPFS_MAGIC })
    const events: string[] = [], records: string[] = [], published: boolean[] = []
    const lifecycle = createScratchCodexLifecycle({ root, home, stateDir, scan, receiptInstance: instance,
      consumer: () => `${script}:0:${instance}`,
      _fsType: () => TMPFS_MAGIC, hostProjection: encodeCodexHostConfigKeys([['model']]), checkConfigKeys: checkCodexScratchConfigKeys,
      observeLogin: async (base, path) => {
        expect(base === '/tmp' && path === home).toBe(true)
        events.push('observe')
        return readObservedLogin(auth, async stamp => bridge.observe(path, stamp))
      },
      request: async (base, op, path, stopped) => {
        expect(base === '/tmp' && path === home).toBe(true)
        events.push(op)
        if (op === 'finish') bridge.finish(path, stopped!)
        else if (op === 'fail') lease.fail()
        else bridge[op](path)
      }, onCheck: (checkpoint, fields) => records.push('recorded: codex-auth-contract ' + JSON.stringify({ checkpoint, instance, ...fields })) })
    const queries: string[] = [], rowErrors: unknown[] = []
    const handle = create(lifecycle, instance, 'own', (passed: boolean) => {
      expect(existsSync(auth)).toBe(false)
      records.push(...loginSummary(script, 0))
      scan.check(records.join('\n'))
      published.push(passed)
    }, async (_args: string[], stopped: () => void) => {
      const row = makeRowReader({ paths: { root }, join, name: options.leg ?? 'exit', binary: '/inert/agent-director',
        BOT_FAILURE_FILE_BYTES: 1024 * 1024, process: { env: {} }, checkedScan: scan.check, onStopped: stopped,
        setTimeout: () => 1, clearTimeout: () => {},
        Bun: { spawn: ([, , , id]: [string, string, string, string]) => {
          queries.push(id)
          const value = options.row?.(id, join(root, 'work', 'codex78')) ?? null
          return { stdout: (async function* () { yield Buffer.from(JSON.stringify(value)) })(), exited: Promise.resolve(value === null ? 1 : 0), kill() {} }
        } },
      })
      // The collector still asks for the peer when the primary lookup failed.
      for (const id of [instance, 'cscb_peer78']) {
        try { await row(id) } catch (error) { rowErrors.push(error) }
      }
    })
    const call = async (op: string, ...args: string[]): Promise<void> => {
      checkStop(op, { root }, join, () => Buffer.from(options.stopOutput ?? '[slack] stop --stop-bots: gracefully exiting managed bots\n'))
      return handle(op, ['server-stopped', 'abort', 'finish'].includes(op) && !args.length ? ['own'] : args)
    }
    // Run the actual socket failure handler over an inert connection. Its
    // refusal must poison the owner; no real listener or AD process is used.
    const stderr: unknown[][] = [], stdout: unknown[][] = [], proc = { exitCode: 0 }
    let connect!: (socket: any) => void, closed = false
    const server = { close() { closed = true }, listen(_path: string, ready: () => void) { ready() } }
    serve({ createServer: (_options: unknown, connected: typeof connect) => { connect = connected; return server },
      join, writeFileSync, console: { log: (...args: unknown[]) => stdout.push(args), error: (...args: unknown[]) => stderr.push(args) }, process: proc,
    })(root, handle, lifecycle.reject)
    const request = (op: string, ...args: string[]) => new Promise<string | undefined>((resolve, reject) => {
      if (closed) { reject(new Error('owner closed')); return }
      const handlers: Record<string, (...args: any[]) => void> = {}
      connect({ setTimeout() {}, on(event: string, fn: (...args: any[]) => void) { handlers[event] = fn },
        end(text: string) { resolve(text) }, destroy() { resolve(undefined) } })
      handlers.data!(JSON.stringify([op, ...args])); handlers.end!()
    })
    const refresh = () => { login(join(home, 'replacement'), 'refreshed'); renameSync(join(home, 'replacement'), auth) }
    return { call, request, root, home, auth, stateDir, mount, refresh, events, records, published, script, tracker, grants, scan, stdout, stderr, proc, queries, rowErrors }
  }

  // Exercise the real owner and scratch guard before handing their compact
  // records to the same reader used for retained local and archived proof.
  async function r4Timeline(retry: 'none' | 'before' | 'after' = 'none', observations: readonly string[] = []) {
    const f = harness()
    for (const op of ['prepare', 'watch-launch', 'selector']) await f.call(op)
    if (retry === 'before') await f.call('selector')
    writeFileSync(join(f.home, 'config.toml'), '[tui]\nscreen_reader_detection_done = true\n', { mode: 0o600 })
    await f.call('launched')
    if (retry === 'after') await f.call('selector')
    for (const op of observations) await f.call(op)
    for (const op of ['ready', 'recovery-mark', 'recovery-stopped', 'recovery-restarted', 'mcp-recovery',
      'server-stopped', 'final', 'terminal', 'finish']) await f.call(op)
    expect(f.tracker.complete()).toBe(true)
    expect(f.published).toEqual([true])
    assertNoLeak({ records: f.records, events: f.events, published: f.published })
    return f
  }
  test('d1 r2 real owner checkpoint records remain valid through the strict host reader', async () => {
    const f = await r4Timeline('none', ['helper-mark', 'helper-check', 'capture'])
    expect(verifyCodexAuth(f.script, 0, f.records)).toEqual({ ok: true, consumers: [instance] })
    assertNoLeak(f.records)
  })
  test.each(['none', 'before', 'after'] as const)('R4 accepts the first postspawn config and a %s selector retry', async retry => {
    const f = await r4Timeline(retry)
    const rows = f.records.filter(line => line.startsWith('recorded: codex-auth-contract '))
      .map(line => JSON.parse(line.slice('recorded: codex-auth-contract '.length)))
    const postspawn = rows.filter(row => row.checkpoint === 'postspawn')
    expect(postspawn.map(row => [row.scratchConfigPresent, row.nativeSpawnRecorded])).toEqual([[true, false], [true, true]])
    expect(rows.filter(row => row.checkpoint === 'selector').map(row => row.nativeSpawnRecorded))
      .toEqual(retry === 'before' ? [false, false] : retry === 'after' ? [false, true] : [false])
    expect(verifyCodexAuth(f.script, 0, f.records)).toEqual({ ok: true, consumers: [instance] })
  })
  test.each(['repeat-premature', 'repeat-then-postspawn', 'orphan-leaf', 'early-receipt', 'repeat-receipt',
    'missing-receipt', 'late-receipt-loss'] as const)('R4 rejects %s in an otherwise complete actual driver timeline', async fault => {
    const f = await r4Timeline('after'), prefix = 'recorded: codex-auth-contract '
    let selectors = 0, postspawns = 0
    const lines = f.records.flatMap(line => {
      if (!line.startsWith(prefix)) return [line]
      const row = JSON.parse(line.slice(prefix.length))
      if (row.checkpoint === 'selector' && ++selectors === 1) {
        if (fault === 'early-receipt') row.nativeSpawnRecorded = true
        if (fault.startsWith('repeat-') && fault !== 'repeat-receipt') {
          const premature = { ...row, scratchConfigPresent: true, keyNames: ['tui.screen_reader_detection_done', 'tui'] }
          return [line, prefix + JSON.stringify(premature)]
        }
        if (fault === 'repeat-receipt') return [line, prefix + JSON.stringify({ ...row, nativeSpawnRecorded: true })]
      }
      if (row.checkpoint === 'postspawn') {
        postspawns++
        if (fault === 'repeat-premature') { row.scratchConfigPresent = false; row.keyNames = [] }
        if (fault === 'missing-receipt' && postspawns === 2) row.nativeSpawnRecorded = false
        if (fault === 'orphan-leaf') row.keyNames = ['tui.screen_reader_detection_done']
      }
      if (fault === 'late-receipt-loss' && row.checkpoint === 'selector' && selectors === 2) row.nativeSpawnRecorded = false
      return [prefix + JSON.stringify(row)]
    })
    expect(lines).not.toEqual(f.records)
    const result = verifyCodexAuth(f.script, 0, lines)
    expect(result).toEqual({ ok: false, reason: 'Codex login proof incomplete or invalid' })
    const dir = join(f.root, 'public'); mkdirSync(dir)
    writeFileSync(shardScriptLogPath(dir, f.script), [`recorded: codex-bot native=${JSON.stringify(CODEX_RELEASE)} model=${model}`, ...lines].join('\n') + '\n')
    expect(hasCodexGateEvidence(dir, f.script, model, 1)).toBe(false)
    assertNoLeak({ result, lines, files: writtenFile(dir) })
  })
  test('R4 owner refuses a repeated selector with config before the first returned spawn', async () => {
    const f = harness()
    for (const op of ['prepare', 'watch-launch', 'selector']) await f.call(op)
    writeFileSync(join(f.home, 'config.toml'), '[tui]\nscreen_reader_detection_done = true\n', { mode: 0o600 })
    await expectCredentialSafeRefusal(f.call('selector'))
    await expectCredentialSafeRefusal(f.call('launched'))
    expect(f.published).toEqual([])
    expect(f.events.filter(op => op !== 'observe')).toEqual(['activate', 'fail'])
    expect(existsSync(join(f.stateDir, 'codex-native-spawn.json'))).toBe(false)
    assertNoLeak({ records: f.records, events: f.events, published: f.published })
  })
  test('real owner holds the refreshed generation through recovery, restarts, switches and the last hook', async () => {
    const f = harness()
    for (const value of Object.values(f.grants.refreshed!.tokens)) expect(() => f.scan.check(value)).not.toThrow()
    await f.call('prepare')
    expect(existsSync(f.auth)).toBe(false)
    expect(f.events).toEqual([])
    for (const op of ['watch-launch', 'selector', 'launched', 'ready']) await f.call(op)
    f.refresh()
    const bytes = readFileSync(f.auth), label = join(f.home, '.cscb-consumer'), labelBytes = readFileSync(label), labelInode = lstatSync(label).ino
    expect(labelBytes.toString('ascii')).toBe(`${f.script}:0:${instance}`)
    for (const op of ['recovery-mark', 'recovery-stopped', 'recovery-restarted', 'mcp-recovery', 'selector', 'transition', 'stopped', 'selector', 'switch',
      'switch-queued', 'selector', 'switch', 'guard', 'server-stopped', 'final', 'terminal', 'usage', 'guard']) {
      await f.call(op)
      expect(readFileSync(f.auth).equals(bytes)).toBe(true)
      expect(readFileSync(f.mount).equals(bytes)).toBe(false)
      expect(readFileSync(label).equals(labelBytes)).toBe(true)
      expect(lstatSync(label).ino).toBe(labelInode)
    }
    expect(f.published).toEqual([])
    await f.call('finish')
    await expectCredentialSafeRefusal(f.call('finish'), 'private-evidence-required')
    expect(readFileSync(f.mount).equals(bytes)).toBe(true)
    expect(f.events.filter(op => op !== 'observe')).toEqual(['activate', 'finish'])
    expect(f.published).toEqual([true])
    expect(f.tracker.complete()).toBe(true)
    expect(existsSync(label)).toBe(false)
    expect(f.records.slice(-3)).toEqual(codexAuthRecords(f.script, 0))
    const dir = join(f.root, 'public'); mkdirSync(dir)
    const valid = (lines: string[]) => {
      writeFileSync(shardScriptLogPath(dir, f.script), [`recorded: codex-bot native=${JSON.stringify(CODEX_RELEASE)} model=${model}`, ...lines].join('\n') + '\n')
      assertNoLeak(writtenFile(dir))
      return hasCodexGateEvidence(dir, f.script, model, 1)
    }
    assertNoLeak({ events: f.events, records: f.records, published: f.published })
    expect(valid(f.records)).toBe(true)
    expect(valid(f.records.map(line => line.replace(instance, 'foreign')))).toBe(false)
    expect(valid(f.records.filter(line => !line.includes('"authPhase":"cleaned"')))).toBe(false)
    expect(valid(['recorded: codex-auth-symlink true', ...f.records.slice(-3)])).toBe(false)
  })
  test.each(['existing', 'wrong-consumer', 'removed'])('bot owner refuses a %s label without finish or publication', async kind => {
    const f = harness(), label = join(f.home, '.cscb-consumer')
    await f.call('prepare')
    if (kind === 'existing') {
      writeFileSync(label, `${f.script}:0:${instance}`, { mode: 0o600 })
      await expectCredentialSafeRefusal(f.call('watch-launch'))
      expect(f.events).toEqual(['fail'])
    } else {
      for (const op of ['watch-launch', 'selector', 'launched']) await f.call(op)
      f.refresh()
      if (kind === 'removed') unlinkSync(label)
      else writeFileSync(label, `${f.script}:0:cscb_foreign`)
      await expectCredentialSafeRefusal(f.call('guard'))
      await expectCredentialSafeRefusal(f.call('abort'))
      expect(f.events.includes('finish')).toBe(false)
    }
    expect(f.published).toEqual([])
    expect(f.tracker.complete()).toBe(false)
    expect(f.records.some(line => line.includes('persistenceVerified'))).toBe(false)
    assertNoLeak({ records: f.records, events: f.events, published: f.published })
  })
  test('foreign finish goes through the server failure handler and permanently refuses reuse', async () => {
    const f = harness()
    for (const op of ['prepare', 'watch-launch', 'selector', 'launched']) await f.call(op)
    f.refresh()
    await f.call('server-stopped'); await f.call('terminal')
    const host = readFileSync(f.mount)
    expect(await f.request('finish', 'foreign')).toBeUndefined()
    expect(f.proc.exitCode).toBe(1)
    expect(f.stdout).toEqual([['FAIL: codex-bot login verification failed']])
    await expectCredentialSafeRefusal(f.call('finish'))
    await expectCredentialSafeRefusal(f.call('watch-launch'), 'private-evidence-required')
    await expectCredentialSafeRefusal(f.request('finish', 'own'), 'owner closed')
    expect(readFileSync(f.mount).equals(host)).toBe(true)
    expect(f.events.includes('finish')).toBe(false)
    expect(f.published).toEqual([])
    await expectCredentialSafeRefusal(() => f.scan.check('late output'))
    assertNoLeak({ records: f.records, events: f.events, published: f.published, stdout: f.stdout, stderr: f.stderr })
  })
  test.each(['missing-positive', 'survivor', 'non-exit-leg', 'foreign-instance', 'foreign-cwd', 'foreign-agent',
    'missing-row', 'live-row', 'missing-stop', 'own-ended', 'own-ended-claude'])('actual stop and retained-row decisions govern failed-leg finalization: %s', async kind => {
    const f = harness({
      stopOutput: kind === 'missing-positive' ? 'configuration unreadable\n'
        : '[slack] stop --stop-bots: gracefully exiting managed bots\n' + (kind === 'survivor' ? 'Process outlived kill\n' : ''),
      leg: kind === 'non-exit-leg' ? 'switch-codex' : 'exit',
      row(id, cwd) {
        if (id === 'cscb_peer78') {
          // Even an ended peer with the same cwd and an allowed agent cannot prove this writer stopped.
          return cannedGetResult({ instance_id: id, cwd, agent: 'codex',
            state: kind === 'live-row' || kind === 'missing-row' ? 'ended' : 'working' })
        }
        if (kind === 'missing-row') return null
        const own = cannedGetResult({ instance_id: instance, cwd, agent: kind === 'own-ended-claude' ? 'claude' : 'codex',
          state: kind === 'live-row' ? 'working' : 'ended' })
        if (kind === 'foreign-instance') return { ...own, instance_id: 'cscb_foreign' }
        if (kind === 'foreign-cwd') return { ...own, cwd: join(cwd, 'foreign') }
        if (kind === 'foreign-agent') return { ...own, agent: 'foreign' }
        return own
      },
    })
    for (const op of ['prepare', 'watch-launch', 'selector', 'launched']) await f.call(op)
    f.refresh()
    const host = readFileSync(f.mount), fresh = readFileSync(f.auth), errors: unknown[] = []
    if (kind !== 'missing-stop') {
      try { await f.call('server-stopped') } catch (error) { errors.push(error) }
    }
    await f.call('retain')
    assertNoLeak({ errors, rowErrors: f.rowErrors, queries: f.queries })
    expect(f.queries).toEqual([instance, 'cscb_peer78'])
    expect(f.rowErrors).toHaveLength(kind === 'missing-row' ? 1 : 0)
    const valid = kind.startsWith('own-ended')
    if (valid) await f.call('abort')
    else await expectCredentialSafeRefusal(f.call('abort'))
    expect(readFileSync(f.mount).equals(valid ? fresh : host)).toBe(true)
    expect(f.events.filter(op => op === 'finish')).toHaveLength(1)
    expect(f.published).toEqual(valid ? [false] : [])
    expect(f.records.some(line => line.includes('persistenceVerified'))).toBe(valid)
    expect(f.tracker.complete()).toBe(valid)
    await expectCredentialSafeRefusal(f.call('watch-launch'), 'private-evidence-required')
    assertNoLeak({ records: f.records, events: f.events, published: f.published, stdout: f.stdout, stderr: f.stderr })
  })
  test.each(['before', 'renamed-link', 'foreign-receipt'])('owner refuses uncertainty for %s', async kind => {
    const f = harness()
    await f.call('prepare')
    if (kind === 'before') await expectCredentialSafeRefusal(f.call('selector'), 'private-evidence-required')
    else {
      for (const op of ['watch-launch', 'selector', 'launched']) await f.call(op)
      f.refresh()
      if (kind === 'renamed-link') {
        unlinkSync(f.auth); symlinkSync(f.mount, f.auth)
        await expectCredentialSafeRefusal(f.call('selector'))
      } else {
        const file = join(f.stateDir, 'codex-native-spawn.json'), value = JSON.parse(readFileSync(file, 'utf8'))
        unlinkSync(file); writeFileSync(file, JSON.stringify({ ...value, instance: 'foreign' }), { mode: 0o400 })
        await expectCredentialSafeRefusal(f.call('switch'))
      }
    }
    expect(f.published).toEqual([])
    assertNoLeak({ events: f.events, records: f.records, published: f.published })
  })
})

describe('Test 78 verified preparation and native selector (inert boundaries)', () => {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  const run = lazyObserver(() => {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-assertions.ts'), 'utf8')
    const body = source.match(/^    const selectorPath = [\s\S]*?^    \}(?= else if \(command === 'watch-launch'\))/m)![0]
    return new Bun.Transpiler({ loader: 'ts' }).transformSync(body)
  })
  const token = fakeToken(BOT_TOKEN_PREFIX, 'native-proof')
  const wrapper = '/scratch/bin/codex-bot-native'
  const expected = JSON.stringify(CODEX_RELEASE)
  const preparation = { id: '0'.repeat(24), began: 123, install: { selected: CODEX_NATIVE, release: CODEX_RELEASE } }
  const old = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/codex-0.166.0/provenance.json'), 'utf8')).native
  const verifyCall = { argv: ['/bin/bash', '/opt/cscb-ci/install-real-codex.sh', '--verify', CODEX_NATIVE],
    options: { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env: { PATH: '/usr/bin:/bin' } } }
  const host = join(CODEX_RELEASE.executable, '..', 'codex-code-mode-host')
  const badOutput: Record<string, string> = {
    'missing proof': '', truncated: expected, malformed: token, duplicate: (expected + '\n').repeat(2),
    old: JSON.stringify(old) + '\n', 'foreign target': expected.replace(CODEX_RELEASE.executable, old.executable) + '\n',
    'wrong digest': expected.replace(CODEX_RELEASE.archiveSha256, token) + '\n',
    'banner only': `codex-cli ${CODEX_RELEASE.version}\n`,
  }
  function fixture(fault = '') {
    const calls: unknown[] = [], launches: unknown[] = [], selected: string[] = [], log: string[] = []
    const files: Record<string, { content: string; mode: number; flag?: string }> = {}, reads: string[] = []
    const invoke = (command: 'prepare' | 'selector', args: string[] = []) => run({
      command, args, instance, key: 'codex78', join, paths: { root: '/scratch', home: '/scratch/home', model },
      pkg: '/packed', dir: '/scratch/bot', state: '/scratch/state', existsSync: (file: string) => Object.hasOwn(files, file), work: '/scratch/work', transitionFiles: { selectors: '/scratch/launches' },
      Date: { now: () => 123 }, randomBytes: () => Buffer.alloc(12),
      writeFileSync: (file: string, content: string, options: { mode: number; flag?: string }) => { files[file] = { content, ...options } },
      save: (name: string, value: unknown) => { files[join('/scratch/bot', name)] = { content: JSON.stringify(value), mode: 0o600 } },
      json: (file: string) => { reads.push(file); return JSON.parse(fixtureFile(files, file).content) },
      lstatSync: (file: string) => fixtureFile({ [wrapper]: { mode: fault === 'public selector' ? 0o755 : 0o700 } }, file),
      read: (file: string) => Buffer.from(fixtureFile({ [wrapper]: fault === 'changed selector' ? token : 'reviewed' }, file)),
      readFileSync: (file: string) => fixtureFile({
        '/tests/integration/fixtures/codex-bot-native.sh': Buffer.from('reviewed'),
        '/packed/package.json': Buffer.from('{"version":"synthetic","dependencies":{"agent-director":"synthetic"}}'),
      }, file),
      guard: { CODEX_NATIVE, verifyCodexInstall, configureScratchCodex: (...args: string[]) => calls.push(args) },
      proof: { ...botProof, verifyCodeModeHost: (path: string) => {
        calls.push(path)
        if (fault === 'missing host') throw new Error('code-mode-host-unavailable')
      } },
      Bun: { spawnSync: (argv: string[], options: unknown) => {
        calls.push({ argv, options })
        if (fault === 'missing verifier') throw new Error(token)
        return { success: fault !== 'substitution', exitCode: fault === 'substitution' ? 1 : 0,
          stdout: Buffer.from(badOutput[fault] ?? expected + '\n'), stderr: Buffer.from(token) }
      } },
      ad: async (verb: string) => { calls.push(verb); return { version: 'synthetic' } },
      console: { log: (line: string) => log.push(line) }, process: { env: { PRIVATE: token }, stdout: { write: (s: string) => selected.push(s) } },
      appendFileSync: (file: string, line: string) => launches.push([file, JSON.parse(line)]),
    })
    return { invoke, captured: { calls, launches, selected, log, files, reads } }
  }
  test('d1 r2 prepare creates the empty startup mark consumed by helper-check startup', async () => {
    const f = fixture(); await f.invoke('prepare')
    const files = f.captured.files, markPath = '/scratch/bot-helper-mark.json'
    const read = (path: string) => Buffer.from(fixtureFile(files, path).content)
    files['/scratch/launches'] = { content: JSON.stringify({ at: 124, instance, resume: false, session: null }) + '\n', mode: 0o600 }
    const helperCheck = lazyObserver(() => observationBranch('helper-check', 'startup-warnings'))
    await helperCheck({ json: (name: string) => JSON.parse(read(name).toString()), join, paths: { root: '/scratch' },
      args: ['startup'], row: async () => ({ state: 'waiting' }), proof: botProof, read,
      transitionFiles: { selectors: '/scratch/launches' }, Date: { now: () => 125 } })
    expect(JSON.parse(files[markPath].content)).toEqual({ at: 123, helpers: botProof.transitionMark(Buffer.alloc(0)), selectors: botProof.transitionMark(Buffer.alloc(0)) })
    expect(files[markPath]).toMatchObject({ mode: 0o600, flag: 'wx' })
    expect(JSON.parse(files['/scratch/bot-startup-mark.json']!.content)).toEqual(botProof.initialStartupMark(123, Buffer.alloc(0), Buffer.alloc(0)))
    expect(files['/scratch/bot-startup-mark.json']).toMatchObject({ mode: 0o600, flag: 'wx' })
    assertNoLeak(f.captured)
  })
  test('preparation configures the guarded wrapper and emits one runner-readable native record', async () => {
    const { invoke, captured } = fixture()
    await expectResolution(invoke('prepare'))
    assertNoLeak(captured)
    expect(captured.calls).toEqual([host, verifyCall, ['/scratch', '/scratch/home', wrapper], 'version'])
    expect(captured.log[0]).toBe(`recorded: codex-bot native=${expected} model=${model}`)
    expect(captured.log[1]).toBe(`recorded: codex-bot first-run ${JSON.stringify(preparation)}`)
    expect(captured.files['/scratch/bot-first-run.json']).toEqual({ content: JSON.stringify(preparation), mode: 0o600, flag: 'wx' })
    expect(captured.selected).toEqual([]); expect(captured.launches).toEqual([])
    const dir = mkdtempSync(join(tmpdir(), 'codex-bot-verified-'))
    roots.push(dir)
    const script = 'test-78-fmk-real-codex-bot.sh'
    writeFileSync(shardScriptLogPath(dir, script), captured.log.join('\n') + '\n')
    assertNoLeak(writtenFile(dir))
    expect(hasCodexGateEvidence(dir, script, model)).toBe(false) // no login proof at preparation
  })
  test('each AD probe, spawn and resume rechecks the selected binary and only launches are counted', async () => {
    const { invoke, captured } = fixture()
    await expectResolution(invoke('prepare'))
    assertNoLeak(captured)
    captured.calls.length = captured.log.length = 0
    for (const args of [['--version'], launchArgs, ['--version'], ['resume', session, ...launchArgs]]) {
      await expectResolution(invoke('selector', args))
    }
    assertNoLeak(captured)
    expect(captured.calls).toEqual(Array(4).fill([host, verifyCall]).flat())
    expect(captured.reads).toEqual(['/scratch/bot-first-run.json', '/scratch/bot-first-run.json'])
    expect(captured.selected).toEqual(Array(4).fill(CODEX_NATIVE))
    expect(captured.log).toEqual([])
    expect(captured.launches).toEqual([
      ['/scratch/launches', { at: 123, instance, resume: false, session: null, run: preparation.id, install: preparation.install }],
      ['/scratch/launches', { at: 123, instance, resume: true, session, run: preparation.id, install: preparation.install }],
    ])
    const error = await expectRejection(invoke('selector', ['--version', ...launchArgs]))
    assertNoLeak({ error, captured })
    expect(botEvidenceFailureReason(error)).toBe('unexpected-native-launch-argument')
    expect(captured.selected).toHaveLength(4); expect(captured.launches).toHaveLength(2)
  })
  test.each(['missing verifier', ...Object.keys(badOutput), 'substitution', 'missing host', 'changed selector', 'public selector'])(
    '%s blocks preparation, probe, spawn and resume before any passing record or exec path', async fault => {
      for (const args of [undefined, ['--version'], launchArgs, ['resume', session, ...launchArgs]]) {
        const { invoke, captured } = fixture(fault)
        const error = await expectRejection(invoke(args ? 'selector' : 'prepare', args))
        assertNoLeak({ error, captured })
        expect(botEvidenceFailureReason(error)).toBe(fault === 'missing host' ? 'code-mode-host-unavailable' : 'native-version-mismatch')
        expect(captured.calls).toEqual(fault.endsWith('selector') ? [] : fault === 'missing host' ? [host] : [host, verifyCall])
        expect(captured.selected).toEqual([]); expect(captured.launches).toEqual([]); expect(captured.log).toEqual([])
      }
    })
  test.each(['probe', 'spawn', 'resume'])('actual selector preserves the %s argv and places policy only on launches', kind => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-bot-policy-'))
    roots.push(root)
    const fake = join(root, 'synthetic-native'), script = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-native.sh'), 'utf8')
    writeFileSync(fake, '#!/bin/bash\nif [[ $# == 1 && "$1" == --version ]]; then echo "changed banner"; else printf "%s\\n" "$@"; fi\n', { mode: 0o700 })
    const policy = script.slice(script.indexOf('if [[ $# == 1'))
    const tail = ['--model=gpt-6.1-sol', '--config=developer_instructions="synthetic tail"']
    const original = kind === 'probe' ? ['--version'] : kind === 'resume' ? ['resume', session, ...tail] : tail
    const child = spawnSync('bash', ['-c', `native="$1"; shift\n${policy}`, 'test', fake, ...original], {
      env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000,
    })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    expect(child.status).toBe(0)
    const prefix = ['-c', 'cli_auth_credentials_store="file"', '-c', 'tui.show_tooltips=false', '-a', 'on-request', '-s', 'workspace-write']
    expect(child.stdout.trim().split('\n')).toEqual(kind === 'probe' ? ['changed banner']
      : kind === 'resume' ? ['resume', session, ...prefix, ...tail] : [...prefix, ...tail])
  })
})

test('native argv accepts AD settings but refuses any initial prompt, including after resume', () => {
  const args = launchArgs
  expect(verifyLaunchArguments(args, 'codex78')).toEqual({ resume: false })
  expect(verifyLaunchArguments(['resume', session, ...args], 'codex78')).toEqual({ resume: true })
  for (const prefix of [[], ['resume', session]]) {
    refusedArg([...prefix, ...args, 'initial prompt'])
    refusedArg([...prefix, ...args, '--', 'initial prompt'])
    refusedArg([...prefix, ...args, '-c'])
  }
  refusedArg(args.filter(arg => !arg.includes('http_headers')))
  refusedArg(args.map(arg => arg.replace('codex78', 'peer78')))
  function refusedArg(values: string[]) { refuse(() => verifyLaunchArguments(values, 'codex78')) }
})

function scenarioFunction(name: string) {
  const source = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
  const body = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))
  expect(body).not.toBeNull()
  return body![0]
}

test.each(['strict', 'open'])('PM-V2-1 actual delivery scenario includes three channel and three DM inputs in %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-dm-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_delivery')}
BOT_DIR="$1"; BOT_CHANNEL=C0CODEX78; BOT_DM=D0CODEX78; BOT_TS=0; SCENARIO_FIXTURES=/private
bot_apply() { :; }; bot_wait() { :; }; bot_assert() { :; }; bot_peer() { echo peer; }; bun() { echo reaction; }
bot_push() { BOT_TS=$((BOT_TS+1)); printf 'push %s %s %s\n' "$1" "$2" "$3"; }
bot_delivery "$2"
`, 'control', root, mode], { env: hostSafeChildEnv(root, { tools: ['bash', 'date'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
    const pushes = child.stdout.split('\n').filter(line => line.startsWith('push '))
    expect(pushes.filter(line => line.includes(' C0CODEX78 '))).toHaveLength(3)
    expect(pushes.filter(line => line.includes(' D0CODEX78 '))).toHaveLength(3)
    const answers = ['channel', 'dm'].flatMap(route => [1, 2, 3].map(n => `${mode.toUpperCase()}78-${route.toUpperCase()}-${n}`))
    expect(pushes.map(p => p.split(' ').slice(3).join(' '))).toEqual(answers.map(a => `Reply with exactly ${a} and nothing else`))
    expect(readFileSync(join(root, mode + '.tsv'), 'utf8')).toBe(answers.map((a, i) => `${i + 1}\t${a}\n`).join(''))
    expect(child.stdout).toContain('peer\n')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['pass', 'exercise-failed', 'restore-failed'])('tools scenario preserves prompt-free operations and restoration: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-tools-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${['bot_tool_turn', 'bot_tools_body', 'bot_tools'].map(scenarioFunction).join('\n')}
BOT_CHANNEL=C0CODEX78 BOT_TS=0
bot_push() { BOT_TS=$((BOT_TS+1)); }
bot_wait() { echo "$*"; }
bot_assert() { echo "$*"; if [[ "$1" == tools && "$3" == "${mode === 'exercise-failed' ? 'exercise' : mode === 'restore-failed' ? 'restore' : 'none'}" ]]; then return 17; fi; }
bot_turn() { echo "$2"; }
bot_apply() { [[ "$1" == '.personas[0].channels[0].delivery="all"' ]]; echo restored-by-config; }
bot_submit_click() { exit 99; }
sleep() { :; }
bot_tools
`], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    expect(child.status).toBe(mode === 'pass' ? 0 : 17)
    expect(child.stderr).toBe('')
    expect(child.stdout.trim().split('\n')).toEqual(mode === 'pass' ? [
      'ready', 'reply 1 TOOLS78-DONE', 'tools 1 exercise', 'routing', 'ready',
      'reply 3 RESTORED78', 'tools 3 restore', 'ROUTING78-RESTORED', 'routing',
    ] : ['ready', 'reply 1 TOOLS78-DONE', 'tools 1 exercise', ...(mode === 'restore-failed' ? ['routing', 'ready', 'reply 3 RESTORED78', 'tools 3 restore'] : []), 'restored-by-config'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['normal', 'upload-failed', 'download-failed', 'no-transport'])('files scenario checks both prompt-free turns independently: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-file-turn-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${['bot_files', 'bot_upload', 'bot_download', 'bot_file_turn'].map(scenarioFunction).join('\n')}
BOT_DIR="$HOME" SCENARIO_ROOT="$HOME" BOT_FILES_READY=${mode === 'no-transport' ? 0 : 1} BOT_CHANNEL=C0CODEX78
scenario_ts() { echo 1.000001; }
jq() { echo /fixture; }
mv() { :; }
bot_wait() { if [[ "$1" == reply ]]; then echo "$3"; fi; }
bot_push() { BOT_TS=2.000001; }
bot_submit_click() { exit 99; }
bot_assert() {
    case "$1" in
        upload) echo upload; [[ "${mode}" != upload-failed ]] ;;
        download-unavailable) echo unavailable; return 1 ;;
        files) echo "download $3"; [[ "$3" == 1.000001 && "${mode}" != download-failed ]] ;;
        *) exit 21 ;;
    esac
}
bot_files
`], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    expect(child.status).toBe(mode === 'normal' ? 0 : 1)
    expect(child.stderr).toBe('')
    expect(child.stdout.trim().split('\n')).toEqual(['UPLOAD78-DONE', 'upload',
      ...(mode === 'no-transport' ? ['unavailable'] : ['FILES78-DONE', 'download 1.000001']),
      `recorded: codex-bot files upload_exit=${mode === 'upload-failed' ? 1 : 0} download_exit=${mode === 'no-transport' || mode === 'download-failed' ? 1 : 0}`])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Test 78 reply tokens and generated signatures are delimited by whitespace', () => {
  const shell = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
  const observer = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-assertions.ts'), 'utf8')
  const prompts = [shell, observer].join('\n')
  const adjacent = (text: string) => text.match(/(?:\b[A-Z]+78[-\w]*(?:\$\{\w+\})?|N3-\$\{n\}|(?<=exactly )\$\{(?:agent|shared|own|answer)\})[.,!?:;]/g) ?? []
  expect(adjacent(prompts)).toEqual([])
  expect(prompts.match(/exactly \$\{(?:agent|shared|own)\} and nothing else/g)).toHaveLength(3)
  expect(adjacent('Reply exactly TOOLS78-DONE.')).toEqual(['TOOLS78-DONE.'])
  expect(adjacent('signature exactly ${shared}.')).toEqual(['${shared}.'])
})

test('PM-V2-4 reaction oracle refuses authoritative delivered-before-queued sequence', () => {
  const want = { label: 'codex78', channel: 'D0CODEX78', ts: '1.000001', queued: 'queued', delivered: 'delivered' }
  const rows = ['delivered', 'queued'].map((name, i) => ({ event: 'api', method: 'reactions.add', label: want.label,
    channel: want.channel, timestamp: want.ts, answer: 'ok', name, seq: i + 1 }))
  refuse(() => verifyReactions(rows, want))
  const valid = rows.map(row => ({ ...row, seq: 3 - row.seq }))
  verifyReactions(valid, want) // Array layout is not the authoritative sequence.
  for (const seq of [undefined, 0, 1, NaN]) refuse(() => verifyReactions(valid.map(row => ({ ...row, seq })), want))
  assertNoLeak({ rows, valid })
})

test('PM-V2-5 reminder observer requires the Codex override with the server default enabled', async () => {
  const branch = new Function('observe', 'target', 'args', 'json', 'join', 'state', 'key', 'proof',
    `return (async()=>{${observationBranch('reminders', 'tools')}})()`)
  const item = { seq: 1 }, journal: any[] = []
  const run = (config: any) => branch(async () => ({ journal, result: { completions: [{ seq: 1 }] } }), () => item,
    ['1.000001', '0'], () => config, join, '/private', 'codex78', botProof)
  await run({ stop_hook_bootstrap: true, personas: [{ name: 'codex78', stop_hook_bootstrap: false }] })
  for (const config of [
    { stop_hook_bootstrap: false, personas: [{ name: 'codex78' }] },
    { stop_hook_bootstrap: true, personas: [{ name: 'codex78' }] },
    { stop_hook_bootstrap: true, personas: [{ name: 'peer78', stop_hook_bootstrap: false }, { name: 'codex78' }] },
  ]) await expectRejectionToThrow(run(config), 'reminder-opt-out-not-applied')
})

test.each(['claude', 'codex'])('PM-V2-2 actual switch carries accepted undelivered input through restart into %s', agent => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-switch-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_switch')}
BOT_DIR="$1"; SCENARIO_ROOT="$1"; BOT_CHANNEL=C0CODEX78; BOT_ID=cscb_codex78; BOT_KEY=codex78; BOT_TS=1.000001
completion_match() { echo "completed-$1"; }; count_log() { [[ "$1" == completed-2 ]]; echo 7; }
wait_for_count() { echo "startup $1 $2"; }
slack_post_mark() { echo marked >&2; echo 31; }
slack_wait_messages_waiting() { echo "notice $*" >&2; echo observed; }
bot_assert() { echo "assert $*"; }; bot_wait() { echo "wait $*"; }; bot_apply() { echo apply; }
stop_server() { echo stop; }; bot_start_server() { echo start; }; bot_disable_restart() { :; }; bot_clean_restart() { echo launch; }
bot_pause_for_switch() { echo paused; }; bot_push() { echo queued; }; bot_peer() { echo peer; }
bot_turn() { echo post-launch-input; }; shared_stub_notice_setup() { :; }
bot_switch "$2"
`, 'control', root, agent], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
    expect(child.stdout).toContain(`wait switch-queued before-switch-${agent}.json 1.000001`)
    const queue = child.stdout.indexOf('queued\n'), stopped = child.stdout.indexOf('stop\n', queue), restart = child.stdout.indexOf('start\n', stopped)
    expect(queue).toBeGreaterThan(child.stdout.indexOf('paused\n'))
    expect(stopped).toBeGreaterThan(queue); expect(restart).toBeGreaterThan(stopped)
    expect(child.stdout.slice(stopped, restart)).toContain(`assert switch-checkpoint before-switch-${agent}.json 1.000001 31 observed`)
    expect(child.stderr).toBe('marked\nnotice codex78 C0CODEX78 31 codex78 codex78 1\n')
    expect(child.stdout).toContain(`start\nstartup completed-2 8\nassert same-row peer-switch-${agent}.json cscb_peer78\nassert same-row before-switch-${agent}.json\npaused\n`)
    expect(child.stdout.indexOf('wait switch ', restart)).toBeGreaterThan(restart)
    expect(child.stdout.indexOf('peer\n')).toBeGreaterThan(child.stdout.indexOf('wait switch ', restart))
    expect(child.stdout.includes('wait reply 1.000001 SWITCH78-WAITING-codex')).toBe(agent === 'codex')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('PM-V2-3 instruction scenario exercises source edits after the established Agent-file turn', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-edit-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_instruction')}
BOT_CHANNEL=C0CODEX78; BOT_TS=1.000001
bot_push() { echo input; }; bot_wait() { echo "proved $*"; }
stop_server() { [[ "$#" == 0 ]]; echo stopped; }; bot_start_server() { [[ "$1" == --live ]]; echo started; }
bot_assert() { echo "$*"; }
bot_instruction_edits() { echo edits; }
bot_instruction agent
`], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
    expect(child.stdout.trim().split('\n')).toEqual(['transition-mark before-instruction-server.json', 'stopped', 'started',
      'proved ready', 'input', 'proved instruction 1.000001 agent', 'transition before-instruction-server.json 1.000001 server', 'edits'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['strict', 'open'])('PM-V2-1 delivery population requires ordered channel and DM completions in %s', mode => {
  const entries = Array.from({ length: 6 }, (_, i) => ({ ts: `1.00000${i + 1}`, answer: `${mode.toUpperCase()}78-${i < 3 ? 'CHANNEL' : 'DM'}-${i % 3 + 1}` }))
  const journal = entries.map((e, i) => ({ kind: 'accepted', source: 'slack', ts: e.ts, seq: i + 1, channel: i < 3 ? 'C0CODEX78' : 'D0CODEX78' }))
  const completions = journal.map(r => ({ seq: r.seq, receiptAt: r.seq * 1000 }))
  botProof.verifyDeliveryMode(mode, entries, journal, completions)
  refuse(() => botProof.verifyDeliveryMode(mode, entries.map(e => ({ ...e, answer: e.answer + '.' })), journal, completions))
  refuse(() => botProof.verifyDeliveryMode(mode, entries.slice(0, 3), journal, completions))
  refuse(() => botProof.verifyDeliveryMode(mode, [...entries].reverse(), journal, completions))
  refuse(() => botProof.verifyDeliveryMode(mode, entries, journal.map(r => ({ ...r, channel: 'C0CODEX78' })), completions))
  refuse(() => botProof.verifyDeliveryMode(mode, entries, journal, completions.slice(1)))
  refuse(() => botProof.verifyDeliveryMode(mode, entries, journal, [...completions, completions[0]]))
  refuse(() => botProof.verifyDeliveryMode(mode, entries, journal, completions.map(r => ({ ...r, receiptAt: 7000 - r.receiptAt }))))
  assertNoLeak({ entries, journal, completions })
})

// All clocks, rows and bytes below are synthetic. A successful control
// establishes neither native receipt compatibility nor image qualification.
describe('Test 78 first delivery after each actual Start', () => {
  const run = { id: 'a'.repeat(24), began: 100, install: { selected: CODEX_NATIVE, release: CODEX_RELEASE } }
  const check = lazyObserver(() => observationBranch('check', 'receipt'))
  const capture = lazyObserver(() => observationBranch('capture', 'check'))
  const final = lazyObserver(() => observationBranch('final', 'usage'))
  const kinds = ['spawn', 'resume', 'reuse'] as const
  const time = (at: number) => new Date(at).toISOString()
  async function startFixture(kind: typeof kinds[number], withLater = kind === 'spawn', base = kinds.indexOf(kind) * 3000) {
    const index = kinds.indexOf(kind), at = base + 1000
    const { journal, rows } = fixture(), leg = ['delivery-strict', 'restart-clean', 'switch-codex'][index]
    const file = path + index, iso = (n: number) => time(base + n)
    const first = journal[0], ts = first.ts
    // Strict has multiple successful deliveries before its check. The other
    // legs check immediately, except when testing a later substitution.
    if (!withLater) { journal.splice(4); rows.splice(7) }
    rows[0].payload.id = session.slice(0, -1) + index
    const bound = rows[0].payload.id
    for (const row of rows.slice(1)) row.timestamp += base
    for (const record of journal) {
      record.seq += index === 0 ? 0 : index + 1
      if (record.at) record.at += base
      if (record.received_at) record.received_at += base
      if (record.receipt) record.receipt.path = file
      if (record.kind === 'sent') {
        const published = kind === 'resume' || record.seq !== first.seq
        record.session_id = published ? bound : ''
        record.transcript_path = published ? file : ''
        if (!published) record.transcript_size = 0
      }
    }
    const after = { ...transitionFixture().after, session_id: bound, jsonl_path: file, started_at: iso(kind === 'resume' ? -500 : 0) }
    const initial = { ...after, session_id: '', jsonl_path: '' }
    const inputs = journal.filter(r => r.kind === 'accepted').map(r => ({ key: 'codex78', accepted: true, ts: r.ts, leg }))
    const selector = { at: base + 650, instance, resume: kind === 'resume', session: kind === 'resume' ? bound : null,
      run: run.id, install: structuredClone(run.install) }
    const ref = '"codex78" (key=codex78)'
    const server = [`[${iso(700)}] [slack] ` + (kind === 'spawn' ? `spawnForPersona: spawned ${ref} instanceId=${instance}`
      : kind === 'resume' ? `spawnForPersona: resumed ${ref}` : `reuseSpawnForPersona: reuse-spawned ${ref} instanceId=${instance} — fresh`)]
    const called = (n: number, pid: number, args: string) =>
      `call\t${((base + n) / 1000).toFixed(6)}\t${pid}\t456\tcscb\t${args}\n`
    const spawn = `spawn --instance-id ${instance} --agent codex`, keys = `send-keys --instance-id ${instance}`
    const calls = [called(600, 121, kind === 'resume' ? `resume --instance-id ${instance}` : spawn + (kind === 'reuse' ? ' --reuse-finished' : ''))]
    const sendCalls = journal.filter(r => r.kind === 'fixed').flatMap((r, i) => [
      called(1001 + i * 1000, 122 + i * 2, `${keys} --text ${r.parts[0].replaceAll(' ', '\\ ')} --no-enter`),
      called(1002 + i * 1000, 123 + i * 2, `${keys} --key Enter`),
    ])
    const keyRows = sendCalls.map(line => ({ instance_id: instance, event: 'ad.send_keys.called', source: 'ad_send_keys',
      allow_pending: false, row_state: 'waiting', ts: time(Math.round(Number(line.split('\t')[1]) * 1000)), outcome: 'ok' }))
    const trail: any[] = [...keyRows]
    const exit = (line: string) => 'send-v1\t' + line.split('\t').slice(1, 4).join('\t') + '\t0\n'
    const exits = sendCalls.map(exit)
    const seed = called(200, 105, `${keys} --text seed --no-enter`) + called(201, 106, `${keys} --key Enter`)
    const prefix: Record<string, Buffer> = { selectors: Buffer.from('previous selector\n'), trail: Buffer.from('previous trail\n'),
      server: Buffer.from('previous server\n'), shim: Buffer.from(seed),
      'shim.send-exits': Buffer.from(seed.trimEnd().split('\n').map(exit).join('')) }
    const files: Record<string, unknown> = { 'bot-first-run.json': run, 'inputs.json': inputs }
    if (kind === 'spawn') files['initial-row.json'] = initial
    if (kind === 'resume') {
      trail.unshift({ ...transitionFixture().trail[0], session_id: bound, ts: iso(625) })
      const seedInput = { ...inputs[0], ts: 'seed' }
      files['before-clean.json'] = await savedTransition('before-clean.json', after, prefix, [seedInput], base + 420)
      inputs.unshift(seedInput)
    }
    if (kind === 'reuse') {
      server.unshift(`[${iso(550)}] [slack] spawnForPersona: ErrInstanceIdCollision for ${ref} — fetching current state`)
      calls.unshift(called(500, 120, spawn))
      trail.unshift({ ...switchLaunchFixture('codex').move, ts: iso(625) })
      const prior = switchFixture('codex').before
      first.received_at = base + 400
      const queued = botProof.verifySwitchQueued(prior, { ...prior, state: 'ended' }, [first], ts, base + 420)
      const boundary = botProof.transitionBoundary({ ...transitionFiles, exits: 'shim.send-exits' }, name => fixtureFile(prefix, name))
      const stopped = { ...queued, ...boundary }
      const launch = { calledAt: base + 600, returnedAt: base + 700, typed: [{ at: at + 1, enterAt: at + 2 }] }
      files['queued-before-switch-codex.json'] = stopped
      files['switch-codex-delivery.json'] = { before: prior, after: { ...after }, launch, queued: stopped }
    }
    const args = [kind, ts, 'calls'], output: string[] = [], selectors = [selector]
    function read(name: string) {
      const logs: Record<string, Buffer> = { selectors: jsonl(selectors), trail: jsonl(trail), server: Buffer.from(server.join('\n') + '\n'),
        shim: Buffer.from([...calls, ...sendCalls].join('')), 'shim.send-exits': Buffer.from(exits.join('')) }
      if (name === 'calls') return logs.shim
      const suffix = fixtureFile(logs, name)
      return kind === 'spawn' ? suffix : Buffer.concat([fixtureFile(prefix, name), suffix])
    }
    const observe = () => {
      const bindings = [{ instance, session: bound, path: file, bytes: jsonl(rows) }]
      const sends = receipts.shimSends(read('shim').toString(), read('shim.send-exits').toString())
      const result = verifyBotReceipts({ instance, model, parse, journal, bindings, sends })
      return { value: after, journal, bindings: [...Array(index).fill({}), ...bindings], result }
    }
    let observedAt = at + 1200
    const invoke = () => check({ args, join, dir: '.', paths: { root: '.' }, proof: botProof, receipts, transitionFiles, observe,
      Date: { now: () => observedAt }, json: (name: string) => fixtureFile(files, name), serverIdentity: () => ({ pid: 456 }),
      process: { env: { BOT_DIAGNOSTIC_LEG: leg } }, read, console: { log: (s: string) => output.push(s) } })
    let checkpoint: ReturnType<typeof botProof.botCaptureCheckpoint> | undefined
    if (kind === 'reuse') files['before-switch-codex.json'] = (files['switch-codex-delivery.json'] as any).before
    const invokeCapture = () => capture({ args: [args[0], 'calls'], join, dir: '.', paths: { root: '.' }, proof: botProof, receipts,
      transitionFiles, row: () => after, remember: () => {}, ownJournal: () => journal,
      Date: { now: () => observedAt }, json: (name: string) => fixtureFile(files, name), serverIdentity: () => ({ pid: 456 }),
      process: { env: { BOT_DIAGNOSTIC_LEG: leg } }, read,
      writeFileSync: (name: string, text: string, options: unknown) => {
        expect(name).toBe(`bot-capture-${kind}.json`)
        expect(options).toEqual({ flag: 'wx', mode: 0o600 }); checkpoint = JSON.parse(text)
      } })
    function earlierPair() {
      const pair = [called(901, 103, `${keys} --text earlier --no-enter`), called(902, 104, `${keys} --key Enter`)]
      sendCalls.unshift(...pair)
      exits.unshift(...pair.map(exit))
      trail.splice(trail.indexOf(keyRows[0]), 0, ...[901, 902].map(n => ({ ...keyRows[0], ts: iso(n) })))
    }
    return { args, initial, after, journal, rows, selector, selectors, sendCalls, keyRows, trail, exits, server, readEvidence: read, launchCalls: calls,
      observeAt: (value: number) => { observedAt = value },
      inputs, observe, output, invoke, earlierPair, invokeCapture, checkpoint: () => checkpoint }
  }
  const resumeCall = (at: number, pid: number, args: string) => `call\t${(at / 1000).toFixed(6)}\t${pid}\t456\tcscb\t${args}\n`
  async function resumedAfterLaterTraffic(collision: boolean) {
    const f = await startFixture('resume'), ref = '"codex78" (key=codex78)'
    if (collision) {
      f.launchCalls.unshift(resumeCall(3500, 120, `spawn --instance-id ${instance} --agent codex`))
      f.server.unshift(`[${time(3550)}] [slack] spawnForPersona: ErrInstanceIdCollision for ${ref} — fetching current state`)
    }
    f.observeAt(4200)
    await expectResolution(f.invoke()) // Actual F check before either later workload.
    expect(f.output).toHaveLength(1)
    const first = JSON.parse(f.output[0].slice('recorded: codex-bot first-delivery '.length))
    expect(first.kind).toBe('resume')
    const later = await startFixture('resume', true), oldText = later.journal[5].parts[0]
    const text = oldText.replace('distinct 2 Ω', 'Please give the operator signature.')
    later.journal[5].parts[0] = text; later.rows[9].payload.content[0].text = text
    later.sendCalls[2] = later.sendCalls[2].replace(oldText.replaceAll(' ', '\\ '), text.replaceAll(' ', '\\ '))
    f.journal.push(...later.journal.slice(4)); f.rows.push(...later.rows.slice(7))
    f.inputs.push(later.inputs.at(-1)!)
    f.sendCalls.push(...later.sendCalls.slice(2)); f.keyRows.push(...later.keyRows.slice(2))
    f.trail.push(...later.keyRows.slice(2)); f.exits.push(...later.exits.slice(2))
    const peer = [resumeCall(5100, 128, 'send-keys --instance-id cscb_peer78 --text independent --no-enter'),
      resumeCall(5101, 129, 'send-keys --instance-id cscb_peer78 --key Enter')]
    f.sendCalls.push(...peer)
    f.exits.push(...peer.map(line => 'send-v1\t' + line.split('\t').slice(1, 4).join('\t') + '\t0\n'))
    f.trail.push(...peer.map(line => ({ ...later.keyRows[0], instance_id: 'cscb_peer78',
      ts: time(Number(line.split('\t')[1]) * 1000) })))
    f.observeAt(5200)
    expect(f.observe().result.completions).toHaveLength(2)
    return { ...f, first }
  }
  test.each(['direct', 'collision'] as const)('hx resume capture binds the first dispatch after later signature and peer traffic (%s)', async prefix => {
    const f = await resumedAfterLaterTraffic(prefix === 'collision')
    await expectResolution(f.invokeCapture())
    const checkpoint = f.checkpoint()!
    expect(checkpoint.kind).toBe('resume')
    for (const key of ['calledAt', 'selectedAt', 'returnedAt', 'textAt', 'enterAt', 'firstSeq'] as const)
      expect(checkpoint[key]).toBe(f.first[key])
    expect(checkpoint.input.until).toBe(5000)
    expect(checkpoint.input.until).toBeLessThan(Number(f.sendCalls[2].split('\t')[1]) * 1000)
    const kept = botProof.collectBotReceiptCaptures([checkpoint], () => jsonl(f.rows), () => {}, 6000)
    expect(kept.captures).toHaveLength(1); expect(kept.missing).toEqual(['spawn', 'reuse'])
    expect(kept.nativeVerdict).toBe('separate')
    assertNoLeak({ proof: f.output, kept })
  })
  test.each([
    { name: 'ordered calls', spawnAt: 999, valid: true },
    { name: 'ordered calls within one rounded millisecond', spawnAt: 1000.05, valid: true },
    { name: 'fractional reversed calls', spawnAt: 1000.9, valid: false },
  ])('hx resume capture requires strict call ordering: $name', async ({ spawnAt, valid }) => {
    const f = await startFixture('resume', false, 0), ref = '"codex78" (key=codex78)'
    f.launchCalls.splice(0, f.launchCalls.length,
      resumeCall(spawnAt, 120, `spawn --instance-id ${instance} --agent codex`),
      resumeCall(1000.1, 121, `resume --instance-id ${instance}`))
    f.server.splice(0, f.server.length,
      `[${time(1000)}] [slack] spawnForPersona: ErrInstanceIdCollision for ${ref} — fetching current state`,
      `[${time(1100)}] [slack] spawnForPersona: resumed ${ref}`)
    f.selector.at = 1001; f.trail[0].ts = time(1050)
    f.journal[0].received_at = 1150; f.journal[2].at = 1199; f.journal[3].at = 1240
    for (const row of f.rows.slice(1)) row.timestamp += 200
    for (const [i, at] of [1200, 1201].entries()) {
      f.sendCalls[i] = resumeCall(at, 122 + i, f.sendCalls[i].split('\t')[5].trimEnd())
      f.keyRows[i].ts = time(at)
    }
    f.exits.splice(0, f.exits.length, ...f.sendCalls.map(line => 'send-v1\t' + line.split('\t').slice(1, 4).join('\t') + '\t0\n'))
    f.observeAt(2000)
    if (valid) {
      await expectResolution(f.invoke()); await expectResolution(f.invokeCapture())
      const first = JSON.parse(f.output[0].slice('recorded: codex-bot first-delivery '.length))
      expect(f.checkpoint()).toMatchObject({ calledAt: 1000.1, selectedAt: 1001, returnedAt: 1100, textAt: 1200, enterAt: 1201,
        firstSeq: first.firstSeq })
    } else {
      exactRefusal(await expectRejection(f.invokeCapture()), 'first-delivery-launch-invalid')
      exactRefusal(await expectRejection(f.invoke()), 'first-delivery-launch-invalid')
      expect(f.checkpoint()).toBeUndefined(); expect(f.output).toEqual([])
    }
  })
  test.each([
    ['wrong initial agent', 'first-delivery-launch-invalid', 'requireEvidence(outcomes.length === starts.length'],
    ['initial reuse flag', 'first-delivery-launch-invalid', 'requireEvidence(outcomes.length === starts.length'],
    ['missing collision', 'first-delivery-launch-invalid', 'requireEvidence(outcomes.length === starts.length'],
    ['normal spawn outcome', 'first-delivery-launch-invalid', 'requireEvidence(outcomes.length === starts.length'],
    ['extra leading resume', 'first-delivery-launch-invalid', 'requireEvidence(outcomes.length === starts.length'],
    ['later resume', 'first-delivery-launch-invalid', 'requireEvidence(index > 0 && call && text'],
    ['later outcome', 'first-delivery-launch-invalid', 'requireEvidence(outcomes.length === starts.length'],
    ['future call', 'first-delivery-launch-invalid', 'requireEvidence(calls.every(c => c.at <= observedAt)'],
    ['replaced conversation', 'first-delivery-dispatch-invalid', 'requireEvidence(Number.isSafeInteger(first.seq)'],
  ])('hx resume capture still rejects %s at its existing predicate', async (damage, reason, site) => {
    const f = await resumedAfterLaterTraffic(true)
    if (damage === 'wrong initial agent') f.launchCalls[0] = f.launchCalls[0].replace('--agent codex', '--agent claude')
    if (damage === 'initial reuse flag') f.launchCalls[0] = f.launchCalls[0].trimEnd() + ' --reuse-finished\n'
    if (damage === 'missing collision') f.server.shift()
    if (damage === 'normal spawn outcome') f.server[0] = `[${time(3550)}] [slack] spawnForPersona: spawned "codex78" (key=codex78) instanceId=${instance}`
    if (damage === 'extra leading resume') {
      f.launchCalls.splice(1, 0, resumeCall(3575, 130, `resume --instance-id ${instance}`))
      f.server.splice(1, 0, `[${time(3580)}] [slack] spawnForPersona: resumed "codex78" (key=codex78)`)
    }
    if (damage === 'later resume') f.sendCalls.push(resumeCall(5102, 130, `resume --instance-id ${instance}`))
    if (damage === 'later outcome') f.server.push(`[${time(5102)}] [slack] spawnForPersona: resumed "codex78" (key=codex78)`)
    if (damage === 'future call') f.sendCalls.push(resumeCall(6500, 130, `send-keys --instance-id ${instance} --text future --no-enter`))
    if (damage === 'replaced conversation') f.after.session_id = 'later-conversation'
    const error = await expectRejection(f.invokeCapture())
    exactRefusal(error, reason)
    // Pin the refusing predicate without coupling the test to fixed line numbers.
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-records.ts'), 'utf8')
    const pos = source.indexOf(site)
    expect(pos).toBeGreaterThan(0)
    expect((error as Error).stack).toContain(`codex-bot-records.ts:${source.slice(0, pos).split('\n').length}:`)
    expect(f.checkpoint()).toBeUndefined()
  })
  test.each([...kinds])('%s captures native envelopes after receipt/oracle failure without claiming qualification', async kind => {
    const f = await startFixture(kind)
    // A current native envelope outside the production profile and no answer
    // or durable receipt: capture still observes the first actual workload.
    f.rows.splice(3, f.rows.length - 3, { timestamp: f.journal[2].at + 30, type: 'event_msg',
      payload: { type: 'user_message', message: f.journal[1].parts[0] } })
    f.journal.splice(3, 1)
    await expectResolution(f.invokeCapture())
    const checkpoint = f.checkpoint()!
    expect(checkpoint).toMatchObject({ kind, instance, firstSeq: f.journal[0].seq,
      input: { offset: kind === 'resume' ? f.journal[2].transcript_size : 0, sentAt: f.keyRows[1].ts ? Date.parse(f.keyRows[1].ts) : -1 } })
    const output = botProof.collectBotReceiptCaptures([checkpoint], () => jsonl(f.rows), () => {}, 10000)
    expect(output.coverage).toBe('partial'); expect(output.nativeVerdict).toBe('separate')
    expect(output.missing).toEqual(kinds.filter(k => k !== kind))
    expect(output.captures).toHaveLength(1)
    assertNoLeak({ output, checkpoint })
    const error = await expectRejection(f.invoke())
    expect(error).toBeInstanceOf(Error); assertNoLeak(error)
  })
  async function capturePopulation() {
    const fixtures = await Promise.all(kinds.map(kind => startFixture(kind)))
    for (const f of fixtures) await expectResolution(f.invokeCapture())
    const checkpoints = fixtures.map(f => f.checkpoint()!)
    const files = new Map(checkpoints.map((c, i) => [c.path, jsonl(fixtures[i].rows)]))
    return { fixtures, checkpoints, files,
      collect: (scan: (value: string | Buffer) => void = () => {}) => botProof.collectBotReceiptCaptures(checkpoints,
        path => { const data = files.get(path); if (!data) throw new Error('private filesystem error'); return data }, scan, 10000) }
  }
  const collectCapture = (f: StartFixture) => botProof.collectBotReceiptCaptures([f.checkpoint()!], () => jsonl(f.rows), () => {}, 10000)
  function expectOwnCapture(f: StartFixture) {
    const output = collectCapture(f)
    expect(output.captures).toHaveLength(1)
    expect(output.missing).toEqual(kinds.filter(kind => kind !== f.checkpoint()!.kind))
    assertNoLeak(output)
    return output.captures[0] as { projection: { records: { input: number | null; offset: number }[] } }
  }
  function expectMissingCapture(f: StartFixture) {
    const output = collectCapture(f)
    expect(output).toEqual({ version: 1, coverage: 'partial', nativeVerdict: 'separate', missing: [...kinds], captures: [] })
    assertNoLeak(output)
  }
  async function publishedCapture(kind: typeof kinds[number]) {
    const f = await startFixture(kind, true)
    // An already published AD path is also supported at first dispatch.
    // Only the session metadata precedes this independently observed EOF.
    Object.assign(f.journal[2], { session_id: f.after.session_id, transcript_path: f.after.jsonl_path,
      transcript_size: jsonl(f.rows.slice(0, 1)).length })
    return f
  }
  test.each([...kinds])('capture %s excludes a later matching input when its first matching receipt is absent', async kind => {
    const f = await startFixture(kind, true), firstText = f.journal[1].parts[0], laterText = f.journal[5].parts[0]
    // Establish two genuine dispatches of the same text first. The sole
    // damaged fact below is absence of the first dispatch's matching receipt.
    f.journal[5].parts[0] = firstText
    f.sendCalls[2] = f.sendCalls[2].replace(laterText.replaceAll(' ', '\\ '), firstText.replaceAll(' ', '\\ '))
    const later = f.rows.find((r, i) => i > 3 && r.type === 'response_item' && r.payload.role === 'user')
    later.payload.content[0].text = firstText
    await expectResolution(f.invokeCapture())
    const retained = expectOwnCapture(f).projection.records.filter(r => r.input === 0)
    expect(retained.map(r => r.offset)).toContain(jsonl(f.rows.slice(0, 3)).length)
    f.rows[3].payload.content[0].text = 'unrelated synthetic input'
    expectMissingCapture(f)
  })
  test.each(kinds.flatMap(kind => ['EOF', 'pre-send time', 'next-input time'].map(bound => ({ kind, bound }))))(
    'capture $kind enforces its $bound bound independently', async ({ kind, bound }) => {
      const f = await publishedCapture(kind)
      await expectResolution(f.invokeCapture()); expectOwnCapture(f)
      if (bound === 'EOF') {
        // Move only the observed EOF past the otherwise unchanged receipt.
        f.journal[2].transcript_size = jsonl(f.rows.slice(0, 4)).length
        await expectResolution(f.invokeCapture())
      } else if (bound === 'pre-send time') f.rows[3].timestamp = f.checkpoint()!.enterAt - 1
      else f.rows[3].timestamp = f.checkpoint()!.input.until + 1
      expectMissingCapture(f)
    })
  test.each(kinds.flatMap(kind => ['session', 'path'].map(binding => ({ kind, binding }))))(
    'capture $kind rejects a foreign dispatch $binding independently', async ({ kind, binding }) => {
      const baseline = await publishedCapture(kind)
      await expectResolution(baseline.invokeCapture()); expectOwnCapture(baseline)
      const f = await publishedCapture(kind)
      f.journal[2][binding === 'session' ? 'session_id' : 'transcript_path'] = fakeToken(BOT_TOKEN_PREFIX, 'foreign-binding')
      const error = await expectRejection(f.invokeCapture())
      exactRefusal(error, 'first-delivery-dispatch-invalid')
      expect(f.checkpoint()).toBeUndefined(); assertNoLeak(f.output)
    })
  test.each(kinds.flatMap(kind => ['text', 'Enter'].flatMap((key, i) =>
    ['non-waiting', 'pending override', 'pending trail', 'trail outcome', 'exit failure'].map(damage => ({ kind, key, i, damage })))))(
    'capture $kind checks its first $key for $damage independently', async ({ kind, i, damage }) => {
      const baseline = await startFixture(kind)
      await expectResolution(baseline.invokeCapture()); expectOwnCapture(baseline)
      const f = await startFixture(kind)
      if (damage === 'non-waiting') f.keyRows[i].row_state = 'working'
      if (damage === 'pending override') f.sendCalls[i] = f.sendCalls[i].replace('--instance-id', '--allow-pending --instance-id')
      if (damage === 'pending trail') f.keyRows[i].allow_pending = true
      if (damage === 'trail outcome') f.keyRows[i].outcome = 'refused'
      if (damage === 'exit failure') f.exits[i] = f.exits[i].replace(/0\n$/, '1\n')
      const error = await expectRejection(f.invokeCapture())
      exactRefusal(error, kind === 'reuse' && damage === 'exit failure' ? 'switch-launch-invalid' : 'first-delivery-dispatch-invalid')
      expect(f.checkpoint()).toBeUndefined(); assertNoLeak(f.output)
    })
  test.each([...kinds])('capture %s accepts post-dispatch working while F still requires waiting', async kind => {
    const f = await startFixture(kind)
    f.after.state = 'working'
    await expectResolution(f.invokeCapture()); expectOwnCapture(f)
    exactRefusal(await expectRejection(f.invoke()), 'native-not-idle')
    expect(f.output).toEqual([]); assertNoLeak(f.output)
  })
  test('three independently bound captures retain exact envelopes, local identities and separate coverage', async () => {
    const f = await capturePopulation(), output = f.collect(), captures = output.captures as any[]
    expect({ ...output, captures: [] }).toEqual({ version: 1, coverage: 'complete', nativeVerdict: 'separate', missing: [], captures: [] })
    expect(captures.map(c => [c.kind, c.binding, c.firstSeq, c.projection.version])).toEqual([
      ['spawn', 1, 1, 2], ['resume', 2, 3, 2], ['reuse', 3, 4, 2],
    ])
    for (const [i, c] of captures.entries()) {
      expect(c.projection.records).toHaveLength(2)
      expect(c.projection.records[1].record).toEqual({ type: 'response_item', timestamp: f.fixtures[i].rows[3].timestamp,
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: f.fixtures[i].journal[1].parts[0] }] } })
      expect(Object.keys(c)).toEqual(['kind', 'leg', 'run', 'version', 'instance', 'binding', 'selectedAt', 'calledAt',
        'returnedAt', 'dispatch', 'firstSeq', 'textAt', 'enterAt', 'checkpointAt', 'projection'])
    }
    expect(JSON.stringify(output)).not.toContain('/private/')
    expect(JSON.stringify(output)).not.toContain('synthetic-session')
    assertNoLeak(output)
  })
  test('a genuine same-conversation resume can reuse identity only with a later disjoint EOF/time window', async () => {
    const f = await capturePopulation(), [spawn, resume] = f.checkpoints
    const prefix = f.files.get(spawn.path)!
    resume.session = spawn.session; resume.path = spawn.path; resume.input.offset = prefix.length
    f.files.set(spawn.path, Buffer.concat([prefix, jsonl(f.fixtures[1].rows.slice(1))]))
    const output = f.collect()
    expect(output.coverage).toBe('complete'); expect(output.missing).toEqual([])
    resume.input.offset = spawn.input.offset
    const refused = f.collect()
    expect(refused.coverage).toBe('partial'); expect(refused.missing).toEqual(['resume'])
    assertNoLeak({ output, refused })
  })
  test.each(kinds.flatMap(kind => ['session-reuse', 'path-reuse', 'foreign-owner', 'missing-path', 'past-window', 'before-eof',
    'missing-checkpoint', 'duplicate-checkpoint', 'missing-offset', 'missing-time', 'unknown-schema', 'partial-record'].map(damage => ({ kind, damage }))))(
    'capture coverage remains partial for $kind $damage while preserving the other independent observations', async ({ kind, damage }) => {
      const f = await capturePopulation(), index = kinds.indexOf(kind), c = f.checkpoints[index], other = f.checkpoints[(index + 1) % kinds.length]
      if (damage === 'session-reuse') c.session = other.session
      if (damage === 'path-reuse') c.path = other.path
      if (damage === 'foreign-owner') c.session = 'foreign'
      if (damage === 'missing-path') c.path = ''
      if (damage === 'past-window') c.input.until = c.input.sentAt
      if (damage === 'before-eof') c.input.offset = f.files.get(c.path)!.length
      if (damage === 'missing-checkpoint') f.checkpoints.splice(index, 1)
      if (damage === 'duplicate-checkpoint') f.checkpoints[(index + 1) % kinds.length] = c
      if (damage === 'missing-offset') delete (c.input as any).offset
      if (damage === 'missing-time') delete (c as any).enterAt
      if (damage === 'unknown-schema') f.fixtures[index].rows[3].payload.type = fakeToken(BOT_TOKEN_PREFIX)
      if (damage === 'unknown-schema') f.files.set(c.path, jsonl(f.fixtures[index].rows))
      if (damage === 'partial-record') f.files.set(c.path, f.files.get(c.path)!.subarray(0, -1))
      const output = f.collect()
      expect(output.coverage).toBe('partial'); expect(output.nativeVerdict).toBe('separate')
      expect(output.missing).toContain(kind)
      expect(output.captures.length).toBeLessThan(3); assertNoLeak(output)
    })
  test('a private read or scan refusal never exposes arbitrary bytes or upgrades capture coverage', async () => {
    const f = await capturePopulation(), secret = fakeToken(BOT_TOKEN_PREFIX)
    f.files.set(f.checkpoints[0].path, Buffer.from(secret))
    const output = f.collect(() => { throw new Error(secret) })
    expect(output).toEqual({ version: 1, coverage: 'partial', nativeVerdict: 'separate', missing: [...kinds], captures: [] })
    assertNoLeak(output)
  })
  test.each(['finish', 'abort', 'retirement-refused', 'scan-refused'] as const)('actual owner publication after %s keeps capture separate and waits for certified retirement', async op => {
    const f = await capturePopulation(), events: string[] = [], exported: unknown[] = [], stdout: string[] = []
    const diagnostics: { captureCount?: number; origin?: string } = {}
    const scan = createCodexScan(), secret = fakeToken(BOT_TOKEN_PREFIX)
    scan.collect({ json: { access_token: secret } } as any)
    if (op === 'scan-refused') f.files.set(f.checkpoints[0].path, Buffer.concat([f.files.get(f.checkpoints[0].path)!, Buffer.from(secret)]))
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-assertions.ts'), 'utf8')
    const block = source.slice(source.indexOf('    const publish = (passed: boolean) => {'), source.indexOf('    const owner = createBotOwner'))
    const publish = new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(block)}; return publish; }`)({
      captureProof: botProof, join, paths: { root: '/scratch' }, dir: '/scratch/codex-bot', home: '/scratch/home/.codex', checks: [],
      json: (path: string) => {
        if (path.endsWith('/bindings.json')) return []
        const index = kinds.findIndex(k => path.endsWith(`/bot-capture-${k}.json`))
        if (index < 0) throw new Error('private checkpoint unavailable')
        return f.checkpoints[index]
      }, read: () => Buffer.from('recorded: native scenario outcome\n'), Date: { now: () => 10000 },
      guard: { loginSummary, readCodexCapture: (_home: string, path: string) => { events.push('read'); return f.files.get(path)! } },
      pending: new Map(), scan,
      reportFailure: (_operation: string, boundary: string, _origin: null, count: number) => { expect(boundary).toBe('capture'); diagnostics.captureCount = count },
      requestWithFailureSnapshot: { origin: (origin: string) => { diagnostics.origin = origin } },
      mkdirSync: (path: string, options: unknown) => {
        expect(path).toBe('/test-results/test-78-fmk-real-codex-bot.sh.evidence')
        expect(options).toEqual({ recursive: true, mode: 0o700 })
      },
      bot: { exportBotEvidence: (pending: Map<string, Map<string, string>>) => {
        events.push('export')
        expect([...pending.keys()]).toEqual(['/test-results/test-78-fmk-real-codex-bot.sh.evidence/receipt-capture'])
        const files = [...pending.values()][0]
        expect([...files.keys()]).toEqual(['receipts.json']); exported.push(JSON.parse(files.get('receipts.json')!))
      } }, process: { stdout: { write: (text: string) => stdout.push(text) } },
    })
    const create = new Function(new Bun.Transpiler({ loader: 'ts' }).transformSync(
      source.match(/^function createBotOwner\([\s\S]*?^\}/m)![0] + '\nreturn createBotOwner'))()
    const handle = create({ absent() {}, activate() {}, beforeSpawn() {}, afterSpawn() {}, observe() {},
      finish(stopped: () => boolean) { expect(stopped()).toBe(true); events.push('retire'); if (op === 'retirement-refused') throw new Error('private refusal') },
    }, instance, 'own', publish, (_args: string[], stopped: () => void) => stopped())
    for (const name of ['prepare', 'watch-launch', 'launched']) await handle(name, [])
    await handle('server-stopped', ['own']); await handle('retain', [])
    if (op === 'retirement-refused' || op === 'scan-refused') {
      await expectRejection(handle('abort', ['own']))
      expect(events).toEqual(op === 'retirement-refused' ? ['retire'] : ['retire', 'read', 'read', 'read'])
      expect(exported).toEqual([]); expect(stdout).toEqual([])
    } else {
      await expectResolution(handle(op, ['own']))
      expect(events).toEqual(['retire', 'read', 'read', 'read', 'export'])
      expect(diagnostics).toEqual({ captureCount: 3 })
      expect(exported[0]).toMatchObject({ coverage: 'complete', nativeVerdict: op === 'finish' ? 'PASS' : 'FAIL', missing: [] })
      expect(stdout[0]).toContain(op === 'finish' ? 'PASS: test-78' : 'FAIL: codex-bot scenario failed')
    }
    assertNoLeak({ exported, stdout, diagnostics })
  })
  test.each(kinds.flatMap(kind => ['wrong Start kind', 'foreign instance', 'foreign selector', 'stale selector',
    'unverified executable', 'no return', 'duplicate selector', 'prior send', 'missing Enter', 'wrong text', 'implicit Enter',
    'foreign AD result'].map(name => ({ kind, name }))))('capture $kind refuses $name without writing a checkpoint', async ({ kind, name }) => {
    const f = await startFixture(kind), [, mutate] = changes[name]
    mutate(f)
    const error = await expectRejection(f.invokeCapture())
    expect(error).toBeInstanceOf(Error); expect(error).not.toBeInstanceOf(ReferenceError)
    expect((error as Error).message).toMatch(/^(?:first-delivery|transition|switch|native-relaunch)-[a-z-]+$/)
    expect(f.checkpoint()).toBeUndefined(); assertNoLeak({ error, output: f.output })
  })
  test.each([
    ['spawn', 'delivery-strict', 'bot_delivery strict', '0'],
    ['resume', 'restart-clean', 'bot_restart clean', '4'],
    ['reuse', 'switch-codex', 'bot_switch codex', '9'],
  ])('%s checks the marked first push, preserves its nonzero exit and proceeds to N3', (kind, leg, command, mark) => {
    const root = mkdtempSync(join(tmpdir(), 'bot-start-'))
    try {
      for (const [name, shimLines] of [['before-clean.json', 4], ['queued-before-switch-codex.json', 9]] as const)
        writeFileSync(join(root, name), JSON.stringify({ shimLines }))
      const child = spawnSync('bash', ['-c', `set -euo pipefail
${['bot_leg', 'bot_delivery', 'bot_restart', 'bot_switch', 'bot_assert'].map(scenarioFunction).join('\n')}
BOT_DIR="$HOME"; SCENARIO_ROOT="$HOME"; SCENARIO_FIXTURES="$HOME"; SLACK_STATE_DIR="$HOME"
BOT_KEY=codex78; BOT_CHANNEL=C0CODEX78; BOT_DM=D0CODEX78; BOT_TS=0; BOT_ASSERT=observer
bot_peer() { :; }; bot_apply() { :; }; bot_wait() { :; }; bot_pause_for_switch() { :; }
bot_disable_restart() { :; }; bot_drain_failure() { :; }; bot_retain_evidence() { :; }
completion_match() { echo done; }; count_log() { echo 1; }; wait_for_count() { :; }
slack_post_mark() { echo 1; }; slack_wait_messages_waiting() { echo identity; }
stop_server() { :; }; bot_start_server() { :; }; bot_clean_restart() { :; }
bot_seed_conversation() { BOT_TS=99; }; bot_push() { BOT_TS=$((BOT_TS+1)); }
cscb_ad_calls_between() { printf '%s|%s|%s' "$1" "$2" "$3"; }
bun() {
    if [[ "$1" != observer ]]; then echo reaction; return 0; fi
    case "$2" in
        check) printf '%s %s %s %s\\n' "$BOT_DIAGNOSTIC_LEG" "$3" "$4" "$(< "$5")"; return 47 ;;
        leg) echo "leg $3 $4" ;;
    esac
}
bot_leg ${leg} ${command}
bot_leg n3 true
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed', 'date', 'mktemp', 'jq'] }), encoding: 'utf8', timeout: 3000 })
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(root) })
      expect(child.status).toBe(0)
      expect(child.stdout).toBe(`${leg} ${kind} ${kind === 'resume' ? 100 : 1} ${mark}|-|\nleg ${leg} 47\nleg n3 0\n`)
      expect(child.stderr).toBe('')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  type StartFixture = Awaited<ReturnType<typeof startFixture>>
  const changes: Record<string, [reason: string, mutate: (f: StartFixture) => void, reuseReason?: string]> = {
    'wrong Start kind': ['first-delivery-launch-invalid', f => { f.args[0] = f.args[0] === 'spawn' ? 'reuse' : 'spawn' }],
    'foreign instance': ['first-delivery-launch-invalid', f => { f.after.instance_id = 'cscb_peer78' }],
    'foreign session': ['first-delivery-receipt-invalid', f => { f.after.session_id = 'other' }],
    'foreign AD path': ['first-delivery-receipt-invalid', f => { f.after.jsonl_path = 'other' }],
    'foreign selector': ['transition-resume-missing', f => { f.selector.instance = 'cscb_peer78' }],
    'stale selector': ['first-delivery-run-invalid', f => { f.selector.run = 'b'.repeat(24) }],
    'unverified executable': ['first-delivery-run-invalid', f => { f.selector.install.selected = LEAK_SENTINEL }],
    'no return': ['first-delivery-launch-invalid', f => { f.server.pop() }],
    'duplicate selector': ['first-delivery-run-invalid', f => { f.selectors.push(f.selector) }],
    'later input': ['first-delivery-dispatch-invalid', f => { f.args[1] = f.inputs.at(-1)!.ts }],
    'prior send': ['first-delivery-dispatch-invalid', f => f.earlierPair(), 'first-delivery-launch-invalid'],
    'missing Enter': ['first-delivery-launch-invalid', f => { f.sendCalls.splice(1, 1) }],
    'wrong text': ['attributed-send-invalid', f => { f.sendCalls[0] = f.sendCalls[0].replace('distinct', 'wrong') }],
    'implicit Enter': ['first-delivery-dispatch-invalid', f => { f.sendCalls[0] = f.sendCalls[0].replace(' --no-enter', '') },
      'switch-send-wrong-life'],
    'foreign AD result': ['first-delivery-dispatch-invalid', f => { f.keyRows[1].instance_id = 'other' }],
    'send only': ['durable-receipt-missing-or-duplicate', receiptDamage.noDelivery],
    'missing native take': ['native-take-missing-or-duplicate', f => { f.rows[3].payload.content[0].text = LEAK_SENTINEL }],
    'earlier life take': ['native-take-missing-or-duplicate', receiptDamage.stale],
    'take outside send window': ['receipt-binding-or-order-invalid', f => { f.rows[3].timestamp = f.journal[3].at + 1 }],
    'offset before EOF': ['receipt-binding-or-order-invalid', receiptDamage.beforeEof],
    'wrong byte offset': ['receipt-binding-or-order-invalid', receiptDamage.offset],
  }
  async function expectStartFailure(f: StartFixture, reason: string) {
    const error = await expectRejection(f.invoke())
    assertNoLeak(f.output)
    exactRefusal(error, reason)
    expect(f.output).toEqual([])
  }
  test.each(kinds.flatMap(kind => Object.keys(changes).map(name => ({ kind, name }))))(
    '$kind refuses $name before exporting any proof', async ({ kind, name }) => {
      const f = await startFixture(kind, kind === 'spawn' || name === 'later input')
      const [reason, mutate, reuseReason] = changes[name]
      mutate(f)
      // In strict, the second text still follows the first text if Enter disappears.
      await expectStartFailure(f, kind === 'spawn' && name === 'missing Enter' ? 'first-delivery-dispatch-invalid'
        : kind === 'reuse' && reuseReason ? reuseReason : reason)
    })
  test('strict selects the first of two successful pairs and refuses its non-waiting text despite later success', async () => {
    const f = await startFixture('spawn')
    const observed = f.observe()
    expect(observed.result.completions.map(c => [c.seq, c.receiptAt])).toEqual([[1, 1030], [2, 2030]])
    await expectResolution(f.invoke())
    assertNoLeak(f.output)
    expect(f.output).toHaveLength(1)
    const proof = JSON.parse(f.output[0].slice('recorded: codex-bot first-delivery '.length))
    expect(proof.textAt).toBeCloseTo(1001, 6)
    expect(proof.enterAt).toBe(1002)
    expect(proof.firstSeq).toBe(1)
    expect(proof.receipt).toEqual({ seq: 1, binding: 1, offset: f.journal[3].receipt.offset,
      at: 1030, deliveredAt: 1040, completedAt: 1070 })
    f.output.length = 0
    f.keyRows[0].row_state = 'working'
    await expectStartFailure(f, 'first-delivery-dispatch-invalid')
  })
  test.each(kinds.flatMap(kind => ['text', 'Enter'].flatMap((key, i) =>
    ['non-waiting', 'pending override', 'pending trail', 'failed exit'].map(damage => ({ kind, key, i, damage })))))(
    '$kind refuses $damage on the first $key call', async ({ kind, i, damage }) => {
      const f = await startFixture(kind)
      let reason = 'first-delivery-dispatch-invalid'
      if (damage === 'non-waiting') f.keyRows[i].row_state = 'pending'
      if (damage === 'pending override') f.sendCalls[i] = f.sendCalls[i].replace('--instance-id', '--allow-pending --instance-id')
      if (damage === 'pending trail') f.keyRows[i].allow_pending = true
      if (damage === 'failed exit') {
        f.exits[i] = f.exits[i].replace(/0\n$/, '1\n')
        // The receipt oracle first excludes unsuccessful text. Reuse then
        // verifies both exits before reaching the shared dispatch check.
        if (i === 0) reason = 'attributed-send-invalid'
        else if (kind === 'reuse') reason = 'switch-launch-invalid'
      }
      await expectStartFailure(f, reason)
    })
  test.each([...kinds])('%s requires its own launch predecessor', async kind => {
    const f = await startFixture(kind)
    if (kind === 'spawn') f.initial.started_at = time(9000)
    if (kind === 'resume') f.trail[0].session_id = 'old'
    if (kind === 'reuse') f.trail[0].archived_session_id = 'other'
    await expectStartFailure(f, { spawn: 'first-delivery-launch-invalid', resume: 'native-relaunch-missing',
      reuse: 'switch-launch-invalid' }[kind])
  })
  async function complete() {
    const fixtures = await Promise.all(kinds.map(kind => startFixture(kind)))
    const log = [`recorded: codex-bot native=${JSON.stringify(CODEX_RELEASE)} model=${model}`, botProof.firstRunLine(run)]
    for (const f of fixtures) {
      await expectResolution(f.invoke())
      expect(f.output.length).toBe(1)
      log.push(f.output[0], `recorded: codex-bot ${f.inputs[0].leg} PASS`)
    }
    const observations = fixtures.map(f => f.observe())
    const observed = { value: { agent: 'codex', state: 'ended' }, journal: observations.flatMap(o => o.journal),
      bindings: observations.map(o => o.bindings.at(-1)!), result: { originals: observations.reduce((sum, o) => sum + o.result.originals, 0),
        reminders: observations.reduce((sum, o) => sum + o.result.reminders, 0), parts: observations.reduce((sum, o) => sum + o.result.parts, 0),
        duplicates: 0, completions: observations.flatMap(o => o.result.completions) } }
    const launches = fixtures.map(f => f.selector)
    const legs = BOT_LEGS.map(leg => safeLegResult(leg, true))
    const output: string[] = []
    const invoke = () => final({ proof: botProof, join, dir: '.', paths: { root: '.' }, Date: { now: () => 8000 },
      json: (name: string) => fixtureFile({ 'bot-first-run.json': run }, name),
      lines: (name: string) => fixtureFile<unknown[]>({ 'legs.jsonl': legs, 'launches.jsonl': launches }, name),
      observe: () => observed, check: () => {}, checkRouting: () => {},
      read: (name: string) => fixtureFile({ 'bot-output.log': Buffer.from(log.join('\n') + '\n') }, name),
      verifyNative: () => run.install, console: { log: (s: string) => output.push(s) } })
    return { log, observed, invoke, output, fixtures, launches }
  }
  let startupReplay: ReturnType<typeof replayCodexBotRun> | undefined
  const pollAttempt = lazyObserver(() => {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-assertions.ts'), 'utf8')
    const marker = '    proof.recordBotAssertion(paths.root, process.env.BOT_DIAGNOSTIC_LEG, null, process.env.BOT_DIAGNOSTIC_POLL)'
    const start = source.indexOf(marker), end = source.indexOf('    // Bind the projection', start)
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start)
    // Execute the actual shared success/catch path through durable reason
    // recording; failure-only journal projection is outside this control.
    return new Bun.Transpiler({ loader: 'ts' }).transformSync('try { await attempt();\n' + source.slice(start, end) + '}')
  })
  async function resolvedPolls(root: string) {
    const output: string[] = [], journal = join(root, 'bot-reasons-delivery-strict.log')
    const reasons = ['first-delivery-launch-invalid', 'native-not-idle']
    for (const [i, reason] of reasons.entries()) {
      const poll = `${i + 1}-1`, env = { BOT_DIAGNOSTIC_LEG: 'delivery-strict', BOT_DIAGNOSTIC_POLL: poll }
      for (const failed of [true, false]) {
        const control = { env, exitCode: 0 }
        await pollAttempt({ proof: botProof, paths: { root }, process: control, command: 'ready',
          attempt() { if (failed) throw new Error(reason) }, console: { error: (line: string) => output.push(line) } })
        expect(control.exitCode).toBe(failed ? 1 : 0)
        const history = readFileSync(journal, 'utf8'), state = botProof.botAssertionState(history)
        if (failed) expect(state.selected?.reason).toBe(reason)
        else expect(state.selected).toBeUndefined()
        expect(state.unresolved.size).toBe(failed ? 1 : 0)
        expect(history.endsWith(`${poll}\t${failed ? reason : 'ok'}\n`)).toBe(true)
      }
    }
    expect(output).toEqual(reasons.map(reason => `recorded: codex-bot poll ${reason}`))
    return output
  }
  async function mixedFinal() {
    const f = await complete()
    const startup = await (startupReplay ??= replayCodexBotRun('success', { contracts: 'host' }))
    expect(startup.status).toBe(0)
    const warnings = startup.authRecords.filter(line => line.startsWith('recorded: codex-auth-contract ')
      && JSON.parse(line.slice('recorded: codex-auth-contract '.length)).checkpoint === 'startup-warnings')
    expect(warnings).toHaveLength(22) // mark and register for each of eleven starts
    const entry = readFileSync(join(import.meta.dir, 'integration/test-78-fmk-real-codex-bot.sh'), 'utf8')
    const order = [...entry.matchAll(/^bot_leg ([a-z0-9-]+) /gm)].map(match => match[1])
    expect(new Set(order)).toEqual(new Set(BOT_LEGS))
    expect(order).toHaveLength(21)
    const first = f.log.filter(line => line.startsWith('recorded: codex-bot first-delivery '))
    const args = order.map(leg => first.find(line => JSON.parse(line.slice('recorded: codex-bot first-delivery '.length)).leg === leg) ?? '-')
    const root = mkdtempSync(join(tmpdir(), 't78-mixed-'))
    try {
      // Run the real best-effort capture boundary. Only workload/native I/O
      // are inert; a capture refusal must still leave its leg PASS and visible.
      const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_leg')}
bot_assert() {
  case "$1" in
    capture)
      case "$2" in
        spawn) printf 'FAIL: codex-bot first-delivery-launch-invalid\\n' >&2 ;;
        resume) printf 'FAIL: codex-bot native-binding-invalid\\n' >&2 ;;
        reuse) printf 'FAIL: codex-bot first-delivery-dispatch-invalid\\n' >&2 ;;
      esac
      return 7 ;;
    leg) [[ "$3" == 0 ]]; printf 'recorded: codex-bot %s PASS\\n' "$2" ;;
  esac
}
bot_drain_failure() { :; }
bot_retain_evidence() { :; }
work() { if [[ "$1" != - ]]; then printf '%s\\n' "$1"; fi; }
${order.map(leg => `bot_leg ${leg} work "$1"\nshift`).join('\n')}
wait
`, 'mixed-final', ...args], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000 })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
      const verdicts = child.stdout.split('\n').filter(line => /^recorded: codex-bot [a-z0-9-]+ PASS$/.test(line))
      expect(verdicts).toEqual(order.map(leg => `recorded: codex-bot ${leg} PASS`))
      expect(child.stderr).toContain('recorded: codex-bot first-delivery-launch-invalid\n')
      expect(child.stderr).toContain('recorded: codex-bot native-binding-invalid\n')
      expect(child.stderr).toContain('recorded: codex-bot first-delivery-dispatch-invalid\n')
      expect(child.stderr.match(/recorded: codex-bot receipt capture unavailable/g)).toHaveLength(3)
      const polls = await resolvedPolls(root)
      f.log.splice(2, f.log.length - 2, ...warnings, ...child.stdout.trimEnd().split('\n'),
        ...child.stderr.trimEnd().split('\n'), ...polls)
      assertNoLeak(f.log)
    } finally { rmSync(root, { recursive: true, force: true }) }
    const proofIndexes = f.log.flatMap((line, i) => line.startsWith('recorded: codex-bot first-run ')
      || line.startsWith('recorded: codex-bot first-delivery ') || line.startsWith('recorded: codex-bot native=')
      || botProof.botStarts().some(start => line === `recorded: codex-bot ${start.leg} PASS`) ? [i] : [])
    expect(proofIndexes).toHaveLength(8)
    return { ...f, proofIndexes }
  }
  test('mixed final proof accepts all 21 legs with real startup records and nonfatal capture diagnostics', async () => {
    const f = await mixedFinal()
    await expectResolution(f.invoke())
    expect(f.output).toEqual(['duplicates: 0'])
    const summary = botProof.verifyBotFirstDeliveries(f.log.join('\n'), CODEX_RELEASE, run.began, 8000)
    expect(summary.checks.map(row => row.kind)).toEqual([...kinds])
    botProof.recheckBotFirstDeliveries(summary, run, f.observed, f.launches)
    assertNoLeak({ summary, output: f.output })
  }, CODEX_BOT_REPLAY_TIMEOUT_MS)
  test.each([
    ...Array.from({ length: 8 }, (_, slot) => ({ slot, damage: 'diagnostic lookalike', reason: 'first-delivery-proof-invalid' })),
    { slot: 0, damage: 'native header trailing bytes', reason: 'first-delivery-run-invalid' },
    { slot: 0, damage: 'native model prefix', reason: 'first-delivery-run-invalid' },
  ])('mixed final proof rejects $damage in slot $slot', async ({ slot, damage, reason }) => {
    const f = await mixedFinal(), index = f.proofIndexes[slot], line = f.log[index]
    const replacement = damage === 'native header trailing bytes' ? line + ' trailing-header-bytes'
      : damage === 'native model prefix' ? line + '-unapproved'
      : slot === 0 ? line.replace('native=', 'native-binding-invalid ')
      : slot === 1 ? line.replace('first-run ', 'first-run-unavailable ')
      : slot % 2 === 0 ? line.replace('first-delivery ', 'first-delivery-launch-invalid ')
      : line + ' capture unavailable'
    f.log[index] = replacement
    refuse(() => botProof.verifyBotFirstDeliveries(f.log.join('\n'), CODEX_RELEASE, run.began, 8000), reason)
    exactRefusal(await expectRejection(f.invoke()), reason)
    expect(f.output).toEqual([])
  }, CODEX_BOT_REPLAY_TIMEOUT_MS)
  test.each(['raw failure', 'leg failure', 'drop', 'duplicate', 'canonical', 'row', 'window', 'seq', 'binding'] as const)(
    'mixed final proof refuses %s after successful leg verdicts', async damage => {
      const f = await mixedFinal(), index = f.proofIndexes[4], prefix = 'recorded: codex-bot first-delivery '
      if (damage === 'raw failure') f.log.push('FAIL: codex-bot scenario failed')
      else if (damage === 'leg failure') f.log.push('recorded: codex-bot n3 FAIL')
      else if (damage === 'drop') f.log.splice(index, 1)
      else if (damage === 'duplicate') f.log.push(f.log[index])
      else if (damage === 'canonical') f.log[index] = f.log[index].replace('{', '{"kind":"resume",')
      else {
        const row = JSON.parse(f.log[index].slice(prefix.length))
        if (damage === 'row') row.extra = 'unexpected'
        if (damage === 'window') {
          // Internally ordered and after run start, but before the prior Start completed.
          for (const key of ['calledAt', 'selectedAt', 'returnedAt', 'textAt', 'enterAt']) row[key] -= 3500
          for (const key of ['at', 'deliveredAt', 'completedAt']) row.receipt[key] -= 3500
        }
        if (damage === 'seq') row.firstSeq = row.receipt.seq = 1
        if (damage === 'binding') row.binding = row.receipt.binding = 1
        f.log[index] = prefix + JSON.stringify(row)
      }
      refuse(() => botProof.verifyBotFirstDeliveries(f.log.join('\n'), CODEX_RELEASE, run.began, 8000), 'first-delivery-proof-invalid')
      exactRefusal(await expectRejection(f.invoke()), 'first-delivery-proof-invalid')
      expect(f.output).toEqual([])
    }, CODEX_BOT_REPLAY_TIMEOUT_MS)
  test.each(['launch', 'receipt', 'run'] as const)('mixed final proof rechecks the durable %s after a valid copied log', async damage => {
    const f = await mixedFinal()
    const summary = botProof.verifyBotFirstDeliveries(f.log.join('\n'), CODEX_RELEASE, run.began, 8000)
    expect(summary.checks).toHaveLength(3)
    if (damage === 'launch') f.launches[1].run = 'b'.repeat(24)
    if (damage === 'receipt') receiptDamage.offset(f.observed)
    if (damage === 'run') f.launches[0].install = { ...run.install, selected: LEAK_SENTINEL }
    exactRefusal(await expectRejection(f.invoke()), damage === 'receipt'
      ? 'first-delivery-receipt-invalid' : 'first-delivery-launch-invalid')
    expect(f.output).toEqual([])
    assertNoLeak(f.output)
  }, CODEX_BOT_REPLAY_TIMEOUT_MS)
  test('d1 real helper preserves the exact launch/start/input/count files and existing launch oracles', async () => {
    const f = await complete(), w = d1WrapperFixture(), state = join(w.root, 'state'), dir = join(w.root, 'codex-bot')
    const file = (name: string, data: string | Buffer) => {
      mkdirSync(dirname(name), { recursive: true, mode: 0o700 }); writeFileSync(name, data, { mode: 0o600 })
    }
    const readJson = (name: string) => JSON.parse(readFileSync(name, 'utf8'))
    const lines = (name: string) => readFileSync(name, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const snapshot = (root: string): Record<string, Buffer> => {
      const files: Record<string, Buffer> = {}
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        const name = join(root, entry.name)
        if (entry.isDirectory()) Object.assign(files, snapshot(name))
        else files[name.slice(w.root.length + 1)] = readFileSync(name)
      }
      return files
    }
    try {
      file(join(w.root, 'bot-first-run.json'), JSON.stringify(run))
      file(join(w.root, 'bot-output.log'), f.log.join('\n') + '\n')
      file(join(dir, 'launches.jsonl'), jsonl(f.launches))
      file(join(dir, 'inputs.json'), JSON.stringify(f.fixtures.flatMap(start => start.inputs)))
      file(join(dir, 'legs.jsonl'), jsonl(BOT_LEGS.map(leg => safeLegResult(leg, true))))
      file(join(state, 'queue/codex78.jsonl'), jsonl(f.observed.journal))
      file(join(state, 'server.log'), f.fixtures.flatMap(start => start.server).join('\n') + '\n')
      file(join(w.home, '.config/agent-director/ad-trail.jsonl'), jsonl(f.fixtures.flatMap(start => start.trail)))
      file(join(w.home, '.config/agent-director/bin/agent-director-shim.log'), Buffer.concat(f.fixtures.map(start => start.readEvidence('calls'))))
      file(join(w.home, '.config/agent-director/bin/agent-director-shim.log.send-exits'), f.fixtures.flatMap(start => start.exits).join(''))
      file(join(dir, 'bindings.json'), JSON.stringify(f.observed.bindings.map(({ bytes, ...binding }) => binding)))
      f.observed.bindings.forEach((binding, i) => file(join(w.root, `native-${i}.jsonl`), binding.bytes))
      const observe = () => ({ ...f.observed, journal: receipts.receiptJournal(state, 'codex78'),
        bindings: readJson(join(dir, 'bindings.json')).map((binding: any, i: number) => ({ ...binding, bytes: readFileSync(join(w.root, `native-${i}.jsonl`)) })) })
      const check = () => final({ proof: botProof, join, dir, paths: { root: w.root }, Date: { now: () => 8000 },
        json: readJson, lines, observe, check() {}, checkRouting() {}, read: readFileSync, verifyNative: () => run.install,
        console: { log(value: string) { expect(value).toBe('duplicates: 0') } } })
      await check()
      const before = snapshot(w.root), child = w.launch(d1Projection(d1Saved()))
      expect(child.status).toBe(0); expect(existsSync(w.execMarker)).toBe(true)
      const after = snapshot(w.root)
      expect(Object.keys(after).filter(name => !(name in before))).toEqual([botProof.BOT_GOAL_HELPER_FILE])
      for (const [name, bytes] of Object.entries(before)) expect(after[name]?.equals(bytes), 'unchanged evidence: ' + name).toBe(true)
      await check()
      const summary = botProof.verifyBotFirstDeliveries(readFileSync(join(w.root, 'bot-output.log'), 'utf8'), CODEX_RELEASE, 50, 8000)
      expect(summary.checks.map(row => row.kind)).toEqual(['spawn', 'resume', 'reuse'])
      botProof.recheckBotFirstDeliveries(summary, readJson(join(w.root, 'bot-first-run.json')), observe(), lines(join(dir, 'launches.jsonl')))
      expect(w.journal().map(row => row.outcome)).toEqual(['helper-accepted'])
      assertNoLeak({ files: writtenFile(w.root), trace: w.trace() })
    } finally { w.cleanup() }
  })
  test('delayed AD publication, real receipt chains, final audit and copied reader agree', async () => {
    const { log, invoke, output, observed } = await complete()
    const proof = botProof.verifyBotFirstDeliveries(log.join('\n'), CODEX_RELEASE, 50, 8000)
    expect(proof.checks.map(c => [c.kind, c.leg, c.dispatch, c.firstSeq, c.receipt.seq, c.receipt.offset])).toEqual([
      ['spawn', 'delivery-strict', 1, 1, 1, observed.journal[3].receipt.offset],
      ['resume', 'restart-clean', 1, 3, 3, observed.journal[11].receipt.offset],
      ['reuse', 'switch-codex', 1, 4, 4, observed.journal[15].receipt.offset],
    ])
    await expectResolution(invoke())
    expect(output).toEqual(['duplicates: 0'])
    assertNoLeak({ log, proof, output })
    expect(log.join('\n')).not.toMatch(/private|distinct|synthetic-session|turn-1/)
    receiptDamage.offset(observed)
    exactRefusal(await expectRejection(invoke()), 'first-delivery-receipt-invalid')
    expect(output).toEqual(['duplicates: 0'])
  })
  test.each([...kinds])('final audit rejects absent, failed, duplicated, malformed or contradictory %s proof', async kind => {
    const { log, invoke, output } = await complete()
    const i = 2 + 2 * kinds.indexOf(kind), line = log[i], prefix = 'recorded: codex-bot first-delivery '
    const check = JSON.parse(line.slice(prefix.length))
    const original = log.slice()
    log[i + 1] = log[i + 1].replace('PASS', 'FAIL')
    exactRefusal(await expectRejection(invoke()), 'first-delivery-proof-invalid')
    for (const replacement of [[], [line, line], [prefix + '{'], [line.replace('{', '{"kind":"stale",')],
      ...[{ verdict: 'FAIL' }, { run: '0'.repeat(24) }, { instance: 'cscb_peer78' }, { kind: 'wrong' }, { leg: 'n3' },
        { version: undefined }, { version: 'unknown' }, { selectedAt: 1 }, { dispatch: 2 }, { firstSeq: check.firstSeq + 1 },
        { receipt: undefined }, { receipt: { ...check.receipt, binding: 9 } }, { receipt: { ...check.receipt, offset: -1 } },
        { receipt: { ...check.receipt, at: 1 } }, { raw: LEAK_SENTINEL }].map(delta => [prefix + JSON.stringify({ ...check, ...delta })])]) {
      log.splice(0, log.length, ...original)
      log.splice(i, 1, ...replacement)
      const error = await expectRejection(invoke())
      assertNoLeak(output)
      exactRefusal(error, 'first-delivery-proof-invalid')
      expect(output).toEqual([])
    }
  })
  test.each(['Enter after end', 'launch after keys', 'launch tied with text', 'late completion',
    'offset at EOF', 'offset past EOF'])('first-delivery bounds reject %s', async damage => {
    const { log } = await complete()
    const prefix = 'recorded: codex-bot first-delivery ', row = JSON.parse(log[6].slice(prefix.length))
    let until = 8000
    if (damage === 'Enter after end') {
      row.enterAt = until + 0.5
      row.receipt.at = row.receipt.deliveredAt = row.receipt.completedAt = until
    } else if (damage.startsWith('launch')) {
      // All three shim calls are in the same reported millisecond.
      row.selectedAt = row.returnedAt = 7001
      row.textAt = 7001.25
      row.enterAt = 7001.5
      row.calledAt = damage === 'launch after keys' ? 7001.75 : row.textAt
    } else if (damage === 'late completion') {
      row.receipt.completedAt = Math.floor(row.textAt + botProof.BOT_COMPLETION_MS) + 1
      until = row.receipt.completedAt
    } else row.receipt.offset = MAX_ROLLOUT_BYTES + (damage === 'offset at EOF' ? 0 : 1)
    log[6] = prefix + JSON.stringify(row)
    refuse(() => botProof.verifyBotFirstDeliveries(log.join('\n'), CODEX_RELEASE, 50, until), 'first-delivery-proof-invalid')
  })
  test('first-delivery bounds allow rounded observations and an exact native deadline', async () => {
    const { log } = await complete()
    const prefix = 'recorded: codex-bot first-delivery ', row = JSON.parse(log[6].slice(prefix.length))
    row.calledAt = 6999.75
    row.selectedAt = row.returnedAt = 6999
    row.textAt = 7000
    row.enterAt = 7001.5
    row.receipt.at = 7001
    row.receipt.completedAt = row.textAt + botProof.BOT_COMPLETION_MS
    log[6] = prefix + JSON.stringify(row)
    const proof = botProof.verifyBotFirstDeliveries(log.join('\n'), CODEX_RELEASE, run.began, row.receipt.completedAt)
    assertNoLeak(proof)
    expect(proof.checks.at(-1)).toEqual(row)
  })
  test.each([
    [0, 'FAIL: codex-bot delivery-strict first-delivery-dispatch-invalid'],
    [4, 'FAIL: codex-bot restart-clean first-delivery-receipt-invalid'],
    [8, 'FAIL: codex-bot switch-codex first-delivery-launch-invalid'],
    [8, 'FAIL: codex-bot scenario failed'],
    [8, 'recorded: codex-bot n3 FAIL'],
  ] as const)('first-delivery scan refuses a definitive failure at line index %i (%s)', async (index, line) => {
    const { log } = await complete()
    log.splice(index, 0, line)
    refuse(() => botProof.verifyBotFirstDeliveries(log.join('\n'), CODEX_RELEASE, 50, 8000), 'first-delivery-proof-invalid')
  })
  test.each(['unrelated', 'overlong', 'extra'])('first-delivery scan bounds copies for %s lines', async kind => {
    const { log } = await complete()
    const noise = LEAK_SENTINEL.repeat(4096)
    if (kind === 'overlong') log[6] += noise
    if (kind === 'extra') log.push(log[6])
    const text = ['\n'.repeat(4096), noise, 'recorded: codex-bot poll ad-not-ready', ...log].join('\n')
    // Instrument just this input. Detect an unbounded copy even when a
    // later schema/count check would independently reject the same bytes.
    let copies = 0
    const input = Object.assign(new String(text), {
      split() { throw new Error('whole-log split') },
      slice(start: number, end: number) {
        if (++copies > 8 || end - start > 2048) throw new Error('unbounded record copy')
        return text.slice(start, end)
      },
    }) as unknown as string
    const read = () => botProof.verifyBotFirstDeliveries(input, CODEX_RELEASE, 50, 8000)
    if (kind === 'unrelated') {
      const proof = read()
      assertNoLeak(proof)
      expect(proof.checks.map(c => c.kind)).toEqual([...kinds])
    } else refuse(read, 'first-delivery-proof-invalid')
  })
  test('the copied reader requires a trusted current release, selected artifact and independent run interval', async () => {
    const { log } = await complete()
    const old = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/codex-0.166.0/provenance.json'), 'utf8')).native
    const bytes = log.join('\n')
    for (const bad of [log.slice(1).join('\n'), log[0], bytes + '\n' + log[1]]) {
      refuse(() => botProof.verifyBotFirstDeliveries(bad, CODEX_RELEASE, 50, 8000), 'first-delivery-proof-invalid')
    }
    for (const bad of [bytes.replace(run.install.selected, LEAK_SENTINEL),
      bytes.replaceAll(CODEX_RELEASE.archiveSha256, '0'.repeat(64)), bytes.replaceAll(JSON.stringify(CODEX_RELEASE), JSON.stringify(old)),
      bytes.replaceAll(CODEX_RELEASE.version, old.version)]) {
      refuse(() => botProof.verifyBotFirstDeliveries(bad, CODEX_RELEASE, 50, 8000), 'first-delivery-run-invalid')
    }
    refuse(() => botProof.verifyBotFirstDeliveries(bytes, undefined!, 50, 8000), 'first-delivery-run-invalid')
    refuse(() => botProof.verifyBotFirstDeliveries(bytes, CODEX_RELEASE, 101, 8000), 'first-delivery-run-invalid')
    refuse(() => botProof.verifyBotFirstDeliveries(bytes, CODEX_RELEASE, 50, 99), 'first-delivery-run-invalid')
    refuse(() => botProof.verifyBotFirstDeliveries(bytes, CODEX_RELEASE, 50, 7000), 'first-delivery-proof-invalid')
    refuse(() => botProof.verifyBotFirstDeliveries(bytes.replaceAll(CODEX_RELEASE.version, old.version),
      { ...CODEX_RELEASE, version: old.version }, 50, 8000), 'first-delivery-run-invalid')
  })
})

function switchFixture(agent: string) {
  const before = { instance_id: instance, agent: agent === 'codex' ? 'claude' : 'codex', session_id: 'old-session',
    jsonl_path: '/private/old', started_at: new Date(100).toISOString(), state: 'waiting' }
  const item = { kind: 'accepted', source: 'slack', seq: 1, ts: '1.000001', channel: 'C0CODEX78', received_at: 200 }
  const queued = botProof.verifySwitchQueued(before, { ...before, state: 'ended' }, [item], item.ts, 300)
  const after = { ...before, agent, session_id: 'new-session', jsonl_path: '/private/new', started_at: new Date(400).toISOString() }
  const text = 'queued switch input', receipt = { path: after.jsonl_path, offset: 50, uuid: 'receipt-one' }
  return { before, after, queued: structuredClone(queued), agent,
    launch: { calledAt: 360, returnedAt: 420, typed: [{ at: 500, enterAt: 550 }] },
    journal: [item, { kind: 'fixed', seq: 1, parts: [text] },
      { kind: 'sent', seq: 1, part: 1, send_kind: 'text', at: 500, session_id: after.session_id, transcript_path: after.jsonl_path, transcript_size: 0 },
      { kind: 'delivered', seq: 1, part: 1, at: 700, receipt }] as any[],
    takes: [{ session: after.session_id, path: after.jsonl_path, text, at: 600, offset: 50, uuid: 'receipt-one' }],
    sends: [{ instanceId: instance, text, at: 500 }] }
}

function switchLaunchFixture(agent: string) {
  const f = switchFixture(agent), ref = '"codex78" (key=codex78)'
  const command = (time: string, pid: number, args: string) => `call\t${time}\t${pid}\t456\tcscb\t--store-path store ${args}\n`
  const spawn = `spawn --instance-id ${instance} --agent ${agent}`
  const initial = command('1.200000', 121, spawn), reuse = command('1.980000', 122, spawn + ' --reuse-finished')
  const send = command('2.500000', 123, `send-keys --instance-id ${instance} --text queued\\ switch\\ input --no-enter`)
  const enter = command('2.550000', 124, `send-keys --instance-id ${instance} --key Enter`)
  const shim = initial + reuse + send + enter
  const time = (ms: number) => new Date(ms).toISOString()
  const returnedAt = agent === 'codex' ? 1998 : 2035
  const server = [
    `[${time(1210)}] [slack] spawnForPersona: ErrInstanceIdCollision for ${ref} — fetching current state`,
    `[${time(returnedAt)}] [slack] reuseSpawnForPersona: reuse-spawned ${ref} instanceId=${instance} — a fresh conversation on its own id`,
  ]
  const move = { instance_id: instance, event: 'ad.spawn.reused', source: 'ad_spawn', prior_state: 'ended',
    archived_session_id: f.before.session_id, ts: time(returnedAt - 5) }
  const selector = { instance, resume: false, session: null, at: 2100 }
  const exits = receipts.shimSendExits('send-v1\t2.500000\t123\t456\t0\nsend-v1\t2.550000\t124\t456\t0\n')
  const input = { agent, before: f.before, queued: { ...f.queued, observedAt: 1086 }, serverPid: 456,
    server, trail: [move], selectors: agent === 'codex' ? [selector] : [], exits }
  const check = (change: Partial<typeof input> = {}, calls = shim, suffix = calls) => botProof.verifySwitchLaunch({
    ...input, ...change, calls: botProof.markedCalls(suffix.trimEnd().split('\n'), calls, s => receipts.shimCommand(receipts.shimWords(s))),
  })
  return { check, initial, reuse, send, enter, shim, move, selector, server, exits, input, returnedAt }
}

test.each(['claude', 'codex'])('switch to %s pairs the stopped prefix with only the new server’s own successful reuse', agent => {
  const { check, initial, reuse, send, enter, shim, move, selector, server, exits, returnedAt } = switchLaunchFixture(agent)
  const filtered = (suffix: string) => transitionCalls({ shimLines: 1 }, reuse + suffix, agent, 'switch').toString()
  const result = check({}, filtered(shim), shim)
  expect(result).toEqual({ calledAt: 1980, returnedAt, typed: [{ at: 2500, enterAt: 2550 }] })
  const foreign = shim.replace(reuse, reuse.replace('\t456\t', '\t987\t'))
  refuse(() => check({}, filtered(foreign), foreign))
  refuse(() => check({}, filtered(shim.slice(initial.length + reuse.length)), shim))
  refuse(() => check({}, shim, initial + send + enter))
  for (const calls of [
    shim.replace(reuse, ''), shim.replace(reuse, reuse + reuse), shim.replace(reuse, reuse + initial),
    shim.replace(reuse, reuse.replace('1.980000', '1.010000')), shim.replace(reuse, reuse.replace(instance, 'cscb_peer78')),
    shim.replace(reuse, reuse.replace(`--agent ${agent}`, '--agent foreign')), shim.replace(' --reuse-finished', ''),
    shim.replace('--reuse-finished', '--reuse-finished=false'), shim.replace(reuse, reuse + reuse.replace('spawn ', 'resume ')),
    shim.replace('--reuse-finished', '--reuse-finished false'), shim.replace('--no-enter', '--no-enter false'),
    shim.replace('--key Enter', '--key Enter --no-enter'),
    shim.replace(send, ''), shim.replace(enter, ''), shim.replace(send, send + send), shim.replace(enter, enter + enter),
    shim.replace(send, send.replace('--no-enter', '')), shim.replace('--key Enter', '--key Escape'),
    initial + send + reuse + enter, initial + reuse + enter + send,
  ]) refuse(() => check({}, calls))
  for (const change of [
    { serverPid: 987 }, { server: [] }, { server: server.slice(1) }, { server: [server[0], server[1], server[1]] },
    { server: [server[0], server[1].replace('reuse-spawned', 'failed')] },
    { server: [server[0], server[1].replace(instance, 'cscb_peer78')] },
    ...[1900, 2501].map(at => ({ server: [server[0], server[1].replace(/\[.*?\]/, `[${new Date(at).toISOString()}]`)] })),
    { trail: [] }, { trail: [move, move] }, { trail: [{ ...move, archived_session_id: 'other' }] },
    ...['ad.resume.moved_to_pending', 'ad.resume.restored', 'ad.spawn.reuse_restored'].map(event => ({ trail: [move, { ...move, event }] })),
    { selectors: [{ ...selector, resume: true }] }, { selectors: [selector, selector] },
    ...[...exits.keys()].map(id => ({ exits: new Map(exits).set(id, 1) })),
  ]) refuse(() => check(change))
  assertNoLeak(result)
})

test.each(['claude', 'codex'])('switch observer to %s requires intact stopped evidence and saves only a fresh delivery', async agent => {
  const f = switchFixture(agent), launch = switchLaunchFixture(agent), item = f.queued.item
  const before = `before-switch-${agent}.json`, queued = 'queued-' + before
  const files: Record<string, any> = { 'config.json': { session_restart_delay: 0 }, [before]: f.before, [queued]: f.queued }
  const prefix = Buffer.from('earlier\n')
  const logs: Record<string, Buffer> = Object.fromEntries([...Object.values(transitionFiles), 'shim.send-exits'].map(k => [k, prefix]))
  const save = (name: string, value: unknown) => { files[name] = structuredClone(value) }
  const read = (name: string) => fixtureFile(logs, name)
  const observer = (command: string, next: string, extra: Record<string, unknown>) => {
    const context = { command, proof: botProof, dir: '.', state: '.', join, json: (name: string) => fixtureFile(files, name),
      transitionFiles, save, read, ...extra }
    return new Function(...Object.keys(context), `return (async()=>{${observationBranch(command, next)}})()`)(...Object.values(context))
  }
  const label = 'codex78', channel = item.channel, id = { seq: 3, label, channel, ts: '2.000001' }
  const text = formatPersonaNotice({ name: label, key: label },
    buildMessagesWaitingNotice(renderPersonaRef(label), 1, 0, 'down with automatic restarts off'))
  const outputs: unknown[] = []
  await observer('switch-checkpoint', 'switch', {
    args: [before, item.ts, '1', JSON.stringify(id)], row: () => f.queued.row, ownJournal: () => [item],
    Date: { now: () => 1086 }, existsSync: () => false, expectOutput: (v: unknown) => outputs.push(v),
    slack: () => [{ seq: 2, label, channel, event: 'push', event_type: 'message', event_ts: item.ts },
      { ...id, event: 'api', method: 'chat.postMessage', ts: new Date(250).toISOString(), response_ts: id.ts,
        text, answer: 'ok', status: 200, args_token_like: false }],
  })
  expect(outputs).toEqual([{ method: 'chat.postMessage', label, channel, thread: null, text, since: 250, until: 250 }])
  expect(files[queued].shimLines).toBe(1)
  const suffix = { selectors: jsonl(launch.input.selectors), trail: jsonl([launch.move]), shim: Buffer.from(launch.shim),
    server: Buffer.from(launch.server.join('\n') + '\n'),
    'shim.send-exits': Buffer.from([...launch.exits.keys()].map(id => `send-v1\t${id}\t0\n`).join('')) }
  for (const [name, bytes] of Object.entries(suffix)) logs[name] = Buffer.concat([prefix, bytes])
  logs.calls = transitionCalls(files[queued], logs.shim.toString(), agent, 'switch')
  const after = { ...f.after, started_at: new Date(agent === 'claude' ? 2000 : 1000).toISOString() }
  f.journal[2].at = 2400
  f.journal[3].at = 2700
  const run = () => observer('switch', 'recovery-mark', {
    args: [before, agent, item.ts, 'calls'], receipts, serverIdentity: () => ({ pid: 456 }), row: () => after,
    remember: () => {}, ownJournal: () => f.journal,
    deliveredSends: () => receipts.shimSends(launch.shim, suffix['shim.send-exits'].toString(), true),
    checkedSwitch: (snapshot: any, journal: any[], sends: any[]) => botProof.verifySwitchDelivery({
      ...snapshot, journal, sends, takes: [{ ...f.takes[0], at: 2600 }],
    }, isQueueRecord),
  })
  if (agent === 'codex') {
    files['before-switch-claude.json'] = after
    await expectRejectionToThrow(run(), 'switch-revived-conversation')
    files['before-switch-claude.json'] = { session_id: 'original-codex' }
  }
  for (const name of Object.keys(suffix)) {
    logs[name][0] ^= 1
    await expectRejectionToThrow(run(), 'transition-boundary-lost')
    logs[name][0] ^= 1
  }
  const delivered = `switch-${agent}-delivery.json`
  expect(files[delivered]).toBeUndefined()
  await run()
  expect(files[delivered].launch).toEqual(launch.check())
  assertNoLeak({ files, outputs })
})

test('both peer audits and final routing count the two queued-switch notices and only the Codex reply', () => {
  const label = 'codex78', channel = 'C0CODEX78'
  const records: any[] = [], inputs: any[] = [], outputs: botProof.ExpectedSlackOutput[] = []
  const journals = { codex78: [] as any[], peer78: [] as any[] }
  const route = () => verifyRouting(journals, records, inputs, outputs)
  const accept = (key: keyof typeof journals, channel: string, ts: string, received_at: number) => {
    inputs.push({ key, channel, ts, accepted: true })
    const item = { kind: 'accepted', seq: journals[key].length + 1, source: 'slack', channel, ts, received_at }
    journals[key].push(item)
    return item
  }
  for (const [i, agent] of ['claude', 'codex'].entries()) {
    const mark = records.length, received = 1000 + 100 * i, at = received + 1
    const item = accept(label, channel, `1700000000.00000${i + 1}`, received)
    const push = { event: 'push', event_type: 'message', event_ts: item.ts, seq: mark + 1, label, channel }
    const text = formatPersonaNotice({ name: label, key: label },
      buildMessagesWaitingNotice(renderPersonaRef(label), 1, 0, 'down with automatic restarts off'))
    const post = { seq: mark + 2, event: 'api', method: 'chat.postMessage', label, channel, answer: 'ok',
      status: 200, args_token_like: false, text, ts: new Date(at).toISOString(), response_ts: `1700000001.00000${i + 1}` }
    records.push(push, post)
    const identity = { seq: post.seq, label, channel, ts: post.response_ts }
    const queued = { item, observedAt: at + 1, row: {}, records: [item] }
    expect(route).toThrow('unexpected-output-count')
    const register = (rows: any[], id = identity) => botProof.switchWaitingOutput(queued, rows, mark, id)
    const output = register(records)
    expect(output).toEqual({ method: 'chat.postMessage', label, channel, thread: null, text, since: at, until: at })
    outputs.push(output)
    const prior = records.slice(0, mark)
    for (const rows of [[push], [push, post, { ...post, seq: post.seq + 1 }], [post, push],
      [{ ...push, event_ts: 'other' }, post], [push, { ...post, channel: 'C0PEER78' }], [push, { ...post, label: 'peer78' }],
      [push, { ...post, answer: 'error' }], [push, { ...post, thread_ts: item.ts }], [push, { ...post, ts: new Date(received - 1).toISOString() }]])
      refuse(() => register([...prior, ...rows]))
    refuse(() => register(records, { ...identity, ts: '9.999999' }))
    if (agent === 'codex') {
      const reply = { ...post, seq: post.seq + 1, thread_ts: item.ts, text: 'SWITCH78-WAITING-codex', ts: new Date(at + 5).toISOString() }
      records.push(reply)
      expect(route).toThrow('unexpected-output-count')
      const expected = { label, channel, thread: item.ts, text: reply.text, since: at + 4 }
      verifySlackReply(records, expected)
      outputs.push({ ...expected, method: 'chat.postMessage', until: at + 6 })
    }
    accept('peer78', 'C0PEER78', `1700000002.00000${i + 1}`, at + 10)
    route()
  }
  route()
  expect(outputs).toHaveLength(3)
  for (const post of records.filter(r => r.event === 'api')) {
    const old = post.text
    post.text = 'x'.repeat(old.length)
    expect(route).toThrow('output-destination-or-count-invalid')
    post.text = old
  }
  assertNoLeak({ records, outputs, journals })
})

// The two fr19 starts straddled a UTC second and fell in the checkpoint
// second respectively. Native offsets and times are controlled here.
test.each(['claude', 'codex'])('replayed switch into %s survives opt-out and compacted receipt history', async agent => {
  const dir = mkdtempSync(join(tmpdir(), 'cscb-switch-replay-')), key = 'codex78'
  const f = switchFixture(agent), text = f.takes[0].text
  const channel = 'C0CODEX78', ts = '1700000000.000001'
  const observedAt = 1086, start = agent === 'codex' ? 1000 : 2000
  const after = { ...f.after, started_at: new Date(start).toISOString() }
  const original = await makeQueue(dir, { now: () => 1050 })
  try {
    await original.accept(key, slackInput({ channel, ts, key: { chat_id: channel, ts }, text }))
    await original.append(key, fixedRecord(1, [text]))
    const queued = botProof.verifySwitchQueued(f.before, f.queued.row, receipts.receiptJournal(dir, key), ts, observedAt)
    await original.stop()
    const recovered = await makeQueue(dir, { now: () => 2701 })
    try {
      expect(recovered.openCount(key)).toBe(1)
      expect(recovered.item(key, 1)?.fixed?.parts).toEqual([text])
      const take = { ...f.takes[0], at: 2600 }
      await recovered.append(key, sentRecord(1, 1, 'text', { at: 2400,
        session_id: agent === 'codex' ? '' : after.session_id, transcript_path: agent === 'codex' ? '' : after.jsonl_path }))
      await recovered.append(key, deliveredRecord(1, 2700, { receipt: { path: take.path, offset: take.offset } }))
      const launch = switchLaunchFixture(agent).check()
      const check = (journal: any[]) => botProof.verifySwitchDelivery({ ...f, journal, after, queued, launch,
        takes: [take], sends: [{ instanceId: instance, text, at: 2500 }] }, isQueueRecord)
      const candidate = receipts.receiptJournal(dir, key)
      expect(candidate.filter(r => r.kind === 'reply-reminder').map(r => r.state)).toEqual(['observed'])
      expect(check(candidate)).toBe(1)
      const persona = makeMultiPersonaConfig([{ name: key }], dir).personas[0]!
      const row = cannedGetResult({ state: 'waiting', session_id: after.session_id }, persona, dir)
      expect(await recovered.observeReplyReminders(key, row, 'unused', false, () => true)).toEqual([])
      const cancelled = receipts.receiptJournal(dir, key)
      expect(cancelled.filter(r => r.kind === 'reply-reminder').map(r => r.state)).toEqual(['observed', 'cancelled'])
      expect(check(cancelled)).toBe(1)
      await recovered.compact(key)
      const compacted = receipts.receiptJournal(dir, key)
      expect(compacted.filter(r => r.compact).map(r => r.compact)).toEqual(['key', 'allocation'])
      expect(check(compacted)).toBe(1)
      assertNoLeak({ queued, candidate, cancelled, compacted })
    } finally { await recovered.stop() }
  } finally { await original.stop(); rmSync(dir, { recursive: true, force: true }) }
})

test.each(['claude', 'codex'])('PM-V2-2 queued switch into %s refuses loss, replay and old-life receipt proof', agent => {
  const f = switchFixture(agent)
  expect(botProof.verifySwitchDelivery(f, isQueueRecord)).toBe(1)
  const recovered = structuredClone(f)
  Object.assign(recovered.journal[0], { attempt_high_watermark: 1 })
  expect(botProof.verifySwitchDelivery(recovered, isQueueRecord)).toBe(1)
  recovered.journal.push({ v: 1, kind: 'accepted', seq: 1, compact: 'allocation' })
  expect(botProof.verifySwitchDelivery(recovered, isQueueRecord)).toBe(1)
  for (const change of [
    (c: any) => { c.queued = undefined },
    (c: any) => { c.queued.records.push(c.journal[2]) },
    (c: any) => { c.queued.records.push({ ...c.journal[0], compact: 'allocation' }) },
    (c: any) => { c.queued.records.push({ ...c.journal[1], parts: ['other'] }) },
    (c: any) => { c.queued.records.push({ v: 1, kind: 'reply-reminder', seq: 1, state: 'observed', at: 250 }) },
    (c: any) => { c.journal.push({ v: 1, kind: 'reply-reminder', seq: 1, state: 'unknown', at: 720 }) },
    (c: any) => { c.journal.push({ v: 1, kind: 'reply-reminder', seq: 1, state: 'observed', delivery_attempts: [0], at: 720 }) },
    (c: any) => { c.journal.push({ v: 1, kind: 'unexpected', seq: 1 }) },
    (c: any) => { c.journal.push({ ...c.journal[0], source: 'interject', sender: 'reply-reminder', reminder_for: 1 }) },
    (c: any) => { c.journal.push({ ...c.journal[0], compact: 'allocation' }) },
    (c: any) => { c.queued.row.state = 'waiting' },
    (c: any) => { c.journal[0].channel = 'C0PEER78' },
    receiptDamage.noDelivery,
    (c: any) => { c.journal.push(c.journal[2]) },
    (c: any) => { c.takes = [] },
    (c: any) => { c.takes.push({ ...c.takes[0], session: c.before.session_id, path: c.before.jsonl_path }) },
    (c: any) => { c.takes[0].session = c.before.session_id; c.takes[0].path = c.before.jsonl_path },
    (c: any) => { c.after.started_at = c.before.started_at },
    (c: any) => { c.after.session_id = c.before.session_id },
    (c: any) => { c.after.jsonl_path = c.before.jsonl_path },
    (c: any) => { c.after.started_at = new Date(-1000).toISOString() },
    (c: any) => { c.launch.calledAt = c.queued.observedAt - 1 },
    (c: any) => { c.launch.returnedAt = c.sends[0].at + 1 },
    receiptDamage.offset,
    (c: any) => { c.journal[3].receipt.path = c.before.jsonl_path },
    (c: any) => { c.sends = [] },
    (c: any) => { c.after.instance_id = 'cscb_peer78' },
    (c: any) => { c.journal[2].session_id = c.before.session_id },
    (c: any) => { delete c.journal[2].session_id },
    (c: any) => { c.journal[2].at = 250 },
    (c: any) => { c.sends[0].at = 250 },
    (c: any) => { c.sends.push(c.sends[0]) },
  ]) {
    const copy = structuredClone(f); change(copy); refuse(() => botProof.verifySwitchDelivery(copy, isQueueRecord))
  }
  assertNoLeak(f)
})

test('PM-V2-3 actual edit observer changes both source-only signatures and retains the old Operator bytes', async () => {
  const dir = '/private/fixture', work = '/private/work'
  const oldOwn = 'OWN-original-signature', oldAgent = 'AGENT-original-signature'
  const operator = 'padding\n'.repeat(3000) + `operator rule ${oldOwn}\n`
  const files = new Map<string, Buffer>([[join(dir, 'own.txt'), Buffer.from(operator)], [join(work, 'AGENTS.md'), Buffer.from(`agent rule ${oldAgent}\n`)]])
  let signatures: any = { own: oldOwn, agent: oldAgent }
  const before = { instance_id: instance, agent: 'codex', state: 'waiting', session_id: 'established' }
  const branch = new Function('row', 'json', 'join', 'dir', 'work', 'read', 'writeFileSync', 'randomBytes', 'save', 'proof',
    `return (async()=>{${observationBranch('edit-instructions', 'instruction-session')}})()`)
  await branch(async () => before, (path: string) => path.endsWith('instructions.json') ? signatures : before, join, dir, work,
    (path: string) => files.get(path), (path: string, bytes: string) => files.set(path, Buffer.from(bytes)), () => Buffer.from('synthetic-edit-nonce'),
    (_name: string, value: any) => { signatures = value }, botProof)
  expect(files.get(join(dir, 'own-resumed.txt'))!.toString()).toBe(operator)
  expect(signatures['own-resumed']).toBe(oldOwn)
  expect(files.get(join(dir, 'own.txt'))!.toString()).toContain(signatures['own-edited'])
  expect(files.get(join(dir, 'own.txt'))!.toString()).not.toContain(oldOwn)
  expect(files.get(join(work, 'AGENTS.md'))!.toString()).toContain(signatures['agent-edited'])
  expect(files.get(join(work, 'AGENTS.md'))!.toString()).not.toContain(oldAgent)
  botProof.verifyLongInstruction(files.get(join(dir, 'own.txt'))!, signatures['own-edited'])
  assertNoLeak({ files, signatures })
})

test.each(['pass', 'unchanged-apply', 'skip-resume', 'skip-fresh'] as const)('PM-V2-3 edited instruction orchestration enforces launch boundaries and refuses unchanged applies: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-edit-boundary-'))
  try {
    let body = scenarioFunction('bot_instruction_edits')
    if (mode === 'unchanged-apply') body = body.replace('    bot_clean_restart >', "    bot_apply '.'\n    bot_clean_restart >")
    if (mode === 'skip-resume') body = body.replace('    bot_clean_restart >', '    : >')
    if (mode === 'skip-fresh') body = body.replace("bot_apply '.resume_enabled=false'", ':')
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_instruction')}
${body}
BOT_DIR="$1"; BOT_CHANNEL=C0CODEX78; BOT_TS=1.000001; phase=original; resume=true; startup=false; stopped=no
bot_restore_resume() { if [[ "$resume" != true ]]; then bot_apply '.resume_enabled=true'; fi; [[ "$resume" == true ]] && echo restored; }
# File-only edits do not create a pending review. Model the applied value so
# an unchanged apply fails instead of silently bypassing the production wait.
bot_apply() {
    local next
    case "$1" in '.') next="$resume";; '.resume_enabled=false') next=false;; '.resume_enabled=true') next=true;; *) return 64;; esac
    if [[ "$next" == "$resume" ]]; then echo unchanged-apply-no-review >&2; return 65; fi
    resume="$next"
}
bot_clean_restart() { if [[ "$startup" == true ]]; then phase=resumed; else phase=fresh; fi; }
stop_server() { if [[ "$*" == --stop-bots ]]; then stopped=all; else stopped=server; fi; }
bot_start_server() {
    startup="$resume"
    if [[ "$stopped" == all ]]; then [[ "$startup" == false ]]; phase=fresh; else [[ "$phase" == original && "$startup" == true ]]; fi
}
bot_push() { :; }
bot_wait() {
    if [[ "$1" == instruction ]]; then
        case "$3" in agent) [[ "$phase" == original ]]; return;; agent-edited|own-resumed) [[ "$phase" == resumed ]];; own-edited) [[ "$phase" == fresh ]];; *) return 1;; esac
        echo "$3"
    fi
}
bot_assert() {
    case "$1" in
        transition) if [[ "$4" == server ]]; then [[ "$phase" == original && "$startup" == true ]]; else [[ "$phase" == resumed ]]; fi ;;
        instruction-session) [[ "$phase" == resumed ]];;
        fresh-row|adopt-instructions) [[ "$phase" == fresh ]];;
        *) :;;
    esac
}
bot_instruction agent
`, 'control', root], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(root) })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(mode === 'pass' ? 0 : mode === 'unchanged-apply' ? 65 : 1)
    if (mode === 'pass') expect(child.stdout).toBe('agent-edited\nown-resumed\nown-edited\nrestored\n')
    if (mode === 'unchanged-apply') expect(child.stdout).toBe('restored\n')
    expect(child.stderr).toBe(mode === 'unchanged-apply' ? 'unchanged-apply-no-review\n' : '')
    expect(child.stdout.trim().split('\n').at(-1)).toBe('restored')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('failed edited Agent proof never adopts a signature and blocks dependent probes without stopping N3', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-edit-failure-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${['bot_leg', 'bot_instruction_edits'].map(scenarioFunction).join('\n')}
BOT_DIR="$HOME"; BOT_CHANNEL=C0CODEX78; BOT_TS=1.000001
bot_restore_resume() { echo restored; }
bot_clean_restart() { :; }; bot_push() { :; }; bot_wait() { :; }
bot_drain_failure() { :; }; bot_retain_evidence() { :; }
bot_assert() {
    case "$1" in
        edit-instructions) echo edited ;;
        transition) return 1 ;;
        adopt-instructions) echo unsafe-adoption ;;
        instruction-blocked) echo blocked; return 1 ;;
        leg) echo "$2 $3" ;;
    esac
}
bot_leg instructions-agent bot_instruction_edits
bot_leg restart-server echo unsafe-probe
bot_leg n3 echo independent
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.status).toBe(0)
    expect(child.stdout.trim().split('\n')).toEqual(['edited', 'restored', 'instructions-agent 1', 'blocked', 'restart-server 1', 'independent', 'n3 0'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([
  { name: 'current executable', value: 'executable_unavailable', projected: 'executable_unavailable', failure: 'ad-readiness-executable-unavailable' },
  { name: 'current goal', value: 'resume_goal', projected: 'resume_goal', failure: 'ad-readiness-resume-goal' },
  { name: 'legacy version', value: 'version_unqualified', projected: 'version_unqualified', failure: 'ad-readiness-version-unqualified' },
  { name: 'absent', value: undefined, projected: null, failure: null },
  ...[
    ['benign unknown', 'private-readiness-context: diagnostic-excerpt'],
    ['credential', fakeToken(BOT_TOKEN_PREFIX)],
    ['leading space', ' executable_unavailable'],
    ['trailing space', 'resume_goal '],
    ['case mismatch', 'VERSION_UNQUALIFIED'],
    ['decorated executable', 'executable_unavailable: diagnostic-excerpt'],
    ['empty', ''], ['null', null], ['number', 1], ['boolean', false],
    ['array', ['resume_goal']],
    ['object', { reason: 'executable_unavailable', description: 'diagnostic-excerpt', token: fakeToken(BOT_TOKEN_PREFIX) }],
  ].map(([name, value]) => ({ name, value, projected: 'unknown', failure: 'ad-readiness-unknown' })),
])('actual stopped/ready readiness projection: $name', async ({ value, projected, failure }) => {
  const before = transitionFixture().before
  const stopped = new Function('row', 'args', 'save', 'json', 'join', 'dir', 'proof',
    `return (async()=>{${observationBranch('stopped', 'row')}})()`)
  const saved: Record<string, unknown> = {}, reads: (string | undefined)[] = []
  await expectResolution(stopped(async (id?: string) => {
    reads.push(id)
    return id ? { agent: 'claude', state: 'missing' }
      : { ...before, state: 'ended', readiness_unavailable: value, description: 'private-readiness-context', argv: [LEAK_SENTINEL] }
  }, ['true', 'true'], (name: string, output: unknown) => { saved[name] = output }, () => before, join, '/private', botProof))
  expect(reads).toEqual([undefined, 'cscb_peer78'])
  expect(saved).toEqual({ 'stop-start.json': { serverPresent: true, readiness: projected } })

  const ready = new Function('row', 'remember', 'proof', 'args', `const command = 'ready'; return (async()=>{${observationBranch('ready', 'expect-input')}})()`)
  const diagnostics: string[] = []
  for (const state of ['pending', 'waiting']) {
    const reads: string[] = []
    const result = ready(async (id: string) => {
      reads.push(id)
      return { ...before, state, labels: { tag_prompt: '1' }, ...(value === undefined ? {} : { readiness_unavailable: value }) }
    }, () => {}, botProof, [instance])
    if (failure === null && state === 'waiting') await expectResolution(result)
    else {
      const error = await expectRejection(result)
      assertNoLeak(error)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe(failure ?? 'ad-not-ready')
      diagnostics.push(`FAIL: codex-bot ${botEvidenceFailureReason(error)}`)
      expect(diagnostics.at(-1)).toBe(`FAIL: codex-bot ${failure ?? 'ad-not-ready'}`)
    }
    expect(reads).toEqual([instance])
  }
  assertNoLeak({ saved, diagnostics })
  const captured = JSON.stringify({ saved, diagnostics })
  for (const excerpt of ['private-readiness-context', 'diagnostic-excerpt']) expect(captured).not.toContain(excerpt)
})

test('stop-start requires server presence, an empty tmux and both stopped AD rows', async () => {
  const before = transitionFixture().before, peer = { agent: 'claude', state: 'missing' }
  const branch = new Function('row', 'args', 'save', 'json', 'join', 'dir', 'proof',
    `return (async()=>{${observationBranch('stopped', 'row')}})()`)
  let saved: unknown
  const run = (present: boolean, own = 'ended', other = 'missing', empty = true) =>
    branch(async (id?: string) => id ? { ...peer, state: other } : { ...before, state: own, readiness_unavailable: LEAK_SENTINEL },
      [String(present), String(empty)], (_: string, value: unknown) => { saved = value }, () => before, join, '/private', botProof)
  await run(true)
  assertNoLeak(saved)
  expect(saved).toEqual({ serverPresent: true, readiness: 'unknown' })
  await expectCredentialSafeRefusal(run(false), 'stop-start-server-missing')
  await expectCredentialSafeRefusal(run(true, 'ended', 'missing', false), 'stop-start-bots-not-stopped')
  await expectCredentialSafeRefusal(run(true, 'waiting'), 'stop-start-bots-not-stopped')
  await expectCredentialSafeRefusal(run(true, 'ended', 'working'), 'stop-start-bots-not-stopped')
  assertNoLeak(saved)
})

test('guarded private tmux setup retains the empty server identity and cleanup targets its socket', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-empty-')), socket = join(root, 'tmux/tmux-1/default')
  mkdirSync(join(root, 'tmux/tmux-1'), { recursive: true })
  // A scratch socket and a command double exercise the actual shell guards
  // and cleanup path without launching tmux or accessing an agent.
  const stub = Bun.serve({ unix: socket, fetch: () => new Response('') })
  try {
    const shared = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
    const helpers = ['_scenario_harness_tmux', '_scenario_tmux_check', '_scenario_tmux', '_scenario_stop_tmux']
      .map(name => shared.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0])
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${helpers.join('\n')}
${scenarioFunction('bot_stopped')}
SCENARIO_ROOT="$HOME"; SCENARIO_REAL_TMUX=fake_tmux; SCENARIO_FMK=1; SCENARIO_TMUX_STOP_S=3
TMUX_TMPDIR="$HOME/tmux"; fixtureSocket="$TMUX_TMPDIR/tmux-1/default"; fixtureTicks=111; fixtureSessions=two
require_ci_image() { :; }; require_scenario_home() { :; }; fail() { exit 17; }
_scenario_proc_starttime() { [[ "$1" == 4321 ]]; echo "$fixtureTicks"; }
fake_tmux() {
    case "$1" in
        start-server)
            [[ "$*" == 'start-server ; set-option -s exit-empty off ; display-message -p #{pid} #{socket_path}' ]] || exit 21
            echo "4321 $fixtureSocket" ;;
        display-message) echo "4321 $fixtureSocket" ;;
        list-sessions) echo "$fixtureSessions" ;;
        -S) [[ "$2" == "$fixtureSocket" && "$3" == kill-server ]] || exit 22; reaped=yes ;;
        *) exit 23 ;;
    esac
}
timeout() { [[ "$1" == 3 ]]; shift; "$@"; }
_scenario_poll_until() { [[ "$2" == _scenario_tmux_gone && "$reaped" == yes ]]; }
bot_assert() { echo "$*"; }
_scenario_harness_tmux --private
bot_stopped
fixtureSessions=''; bot_stopped
fixtureTicks=112; bot_stopped
fixtureTicks=111; reaped=no; _scenario_stop_tmux; echo "$reaped"
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'find'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(join(root, 'harness-tmux')) })
    expect(child.status).toBe(0)
    expect(child.stdout).toBe('stopped true false\nstopped true true\nstopped false false\nyes\n')
    expect(child.stderr).toBe('')
  } finally { await stub.stop(true); rmSync(root, { recursive: true, force: true }) }
})

test('after a private empty stop-start, death and both switches run independently', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-stop-start-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${['bot_restart', 'bot_switch'].map(scenarioFunction).join('\n')}
BOT_DIR="$HOME"; BOT_CHANNEL=C0CODEX78; BOT_KEY=codex78; BOT_TS=1.000001; SLACK_STATE_DIR="$HOME"
completion_match() { echo done; }; count_log() { echo 1; }; wait_for_count() { :; }
slack_post_mark() { echo 1; }; slack_wait_messages_waiting() { echo identity; }
server=running; bots=2; retained=0
_scenario_harness_tmux() { [[ "$1" == --private ]]; retained=1; }
stop_server() {
    if [[ "$*" == --stop-bots ]]; then bots=0; if [[ "$retained" == 0 ]]; then server=gone; fi; fi
}
bot_stopped() { [[ "$bots" == 0 && "$server" == running ]]; echo empty; }
bot_start_server() { [[ "$server" == running ]]; bots=2; }
bot_seed_conversation() { [[ "$bots" == 2 ]]; }
bot_assert() { if [[ "$1" == transition ]]; then echo "$4"; fi; }
bot_wait() { if [[ "$1" == switch ]]; then echo "$3"; fi; }
bot_disable_restart() { :; }; bot_peer() { :; }; bot_push() { :; }; jq() { :; }
bot_pause_for_switch() { :; }; bot_apply() { :; }
real_kill_and_reconcile() { [[ "$1" == codex78 ]]; echo killed; }
bot_restart stop-start
bot_restart death
bot_switch claude
bot_switch codex
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'date'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.status).toBe(0)
    expect(child.stdout).toBe('empty\nstop-start\nkilled\ndeath\nclaude\ncodex\n')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('PM-V2-3 resumed Operator proof rejects a different native session or completion', async () => {
  const before = { instance_id: instance, agent: 'codex', session_id: 'original', jsonl_path: '/private/original' }
  const branch = new Function('json', 'join', 'dir', 'args', 'observe', 'target', 'proof',
    `return (async()=>{${observationBranch('instruction-session', 'adopt-instructions')}})()`)
  const run = (value: any, session: string) => branch(() => before, join, '/private', ['before.json', '1.000001'],
    async () => ({ value, journal: [], result: { completions: [{ seq: 1, session }] } }), () => ({ seq: 1 }), botProof)
  await run({ ...before, state: 'waiting' }, before.session_id)
  await expectRejectionToThrow(run({ ...before, state: 'waiting', session_id: 'new' }, 'new'), 'instruction-resumed-conversation-missing')
  await expectRejectionToThrow(run({ ...before, state: 'waiting' }, 'foreign'), 'instruction-resumed-conversation-missing')
})

test.each([['C0CODEX78', 'channel'], ['D0CODEX78', 'im']])('PM-V2-1 actual push marks %s with Slack channel_type %s', (channel, type) => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-push-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_push')}
record="$1/calls"
scenario_ts() { echo 1.000001; }
bot_assert() { echo "$*" >> "$record"; }
slack_push_message() { printf '%s|%s|%s|%s|%s|%s\n' "$1" "$2" "$3" "$4" "$5" "$6" >> "$record"; echo envelope; }
slack_wait_one_ack() { [[ "$1" == envelope ]]; }
bot_push codex78 "$2" 'distinct input'
`, 'control', root, channel], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(root) })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
    expect(readFileSync(join(root, 'calls'), 'utf8')).toBe(`expect-input codex78 ${channel} 1.000001 yes\ncodex78|${channel}|distinct input|1.000001|U0HUMAN78|${type}\n`)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('contained Claude wrapper preserves the canonical stub required by its shared setup', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-stub-install-'))
  try {
    const source = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
    const start = source.indexOf('    SCENARIO_STUB_DIR='), end = source.indexOf('    mkdir -m 700 "${BOT_DIR}/files"', start)
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start)
    const child = spawnSync('bash', ['-c', `set -euo pipefail
SCENARIO_BIN="$1"; SCENARIO_FIXTURES="$2"
${source.slice(start, end)}
`, 'control', root, join(import.meta.dir, 'integration/fixtures')], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'mkdir', 'cp', 'chmod', 'cat'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(root) })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
    for (const name of ['claude', 'stub-mcp-session.ts']) expect(readFileSync(join(root, 'claude-stub', name), 'utf8'))
      .toBe(readFileSync(join(import.meta.dir, 'integration/fixtures', name === 'claude' ? 'stub-claude.sh' : name), 'utf8'))
    const wrapper = readFileSync(join(root, 'claude'), 'utf8')
    expect(wrapper).toContain('unset NODE_EXTRA_CA_CERTS HTTPS_PROXY NO_PROXY\nexec ')
    expect(wrapper).toContain('/claude-stub/claude" "$@"')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// AD 0.21.2 internal/spawn/codexgoals.go:113-149, codexargs.go:24.
// Mirror its canonical projection of the real saved argv; neutral options
// are discarded, not forwarded. Fail if the real builder gains another form.
function d1Projection(saved: string[]) {
  const result = ['--strict-config']
  for (let i = 0; i < saved.length; i++) {
    const arg = saved[i]
    if (arg === 'resume') { i++; continue }
    const config = arg.startsWith('--config=') ? arg.slice(9) : arg === '-c' || arg === '--config' ? saved[++i] : undefined
    if (config !== undefined) { result.push('--config', config); continue }
    const toggle = /^(--enable|--disable)(?:=(.*))?$/.exec(arg)
    if (toggle) {
      const feature = toggle[2] ?? saved[++i]
      if (feature !== 'goals') result.push(toggle[1], feature)
      continue
    }
    if (arg.startsWith('--model=')) continue
    if (['--no-alt-screen', '--no-daemon', '--dangerously-bypass-hook-trust', '--strict-config'].includes(arg)) continue
    throw new Error('unmirrored AD helper projection')
  }
  return [...result, '--enable', 'goals', 'app-server']
}
function d1Saved() {
  return buildCodexAgentArgs({ mcpServerName: MCP_SERVER_NAME, mcpUrl: 'http://127.0.0.1:8080/mcp', key: 'codex78',
    personaPromptText: 'Ordinary synthetic instructions.', model: 'gpt-6.1-sol', effort: 'low' })
}
/** The owned bun shim runs the actual extracted CLI selector, its real proof
 * module and real journal writer. Only image/installed-package/native/owner
 * dependencies are injected; the shell and its failure propagation stay real. */
function d1WrapperFixture(fault = 'none') {
  const temp = mkdtempSync('/tmp/d1-wrapper-'), root = join(temp, 'scenario'), control = join(temp, 'control')
  const home = join(root, 'home'), bin = join(root, 'bin'), script = join(bin, 'codex-bot-native')
  const marker = join(control, 'image'), execMarker = join(control, 'executed'), trace = join(control, 'selector.jsonl')
  for (const dir of [root, control, home, bin, join(root, 'tmux'), join(home, '.codex'), join(root, 'runner-home'), join(temp, 'outside-home')]) mkdirSync(dir, { mode: 0o700 })
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-assertions.ts'), 'utf8')
  const helper = source.match(/^async function selectGoalHelper\(\) \{[\s\S]*?^\}/m)![0]
    .replace("await import('./codex-bot-records.ts')", 'providedProof')
    .replace("await import('../../real-agent/codex-guards.ts')", 'providedGuard')
    .replace("await import('../../real-agent/bot-failure-evidence.ts')", 'providedBot')
  const wrapper = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-native.sh'), 'utf8')
    .replace('/etc/cscb-ci-image', marker)
  writeFileSync(script, wrapper, { mode: 0o700 }); writeFileSync(marker, '')
  const native = join(control, 'native'), runner = join(control, 'selector.ts'), shim = join(bin, 'bun')
  writeFileSync(native, '#!/bin/bash\nprintf "%s\\0" "$@" > "$D1_EXEC_MARK"\n[[ -z ${NODE_EXTRA_CA_CERTS+x} && -z ${HTTPS_PROXY+x} && -z ${NO_PROXY+x} ]]\n', { mode: 0o700 })
  writeFileSync(shim, '#!/bin/bash\nexec "$D1_BUN" "$D1_RUNNER" "$@"\n', { mode: 0o700 })
  const selector = observationBranch('selector', 'watch-launch')
  writeFileSync(runner, `import * as fs from 'node:fs'
import { join } from 'node:path'
import * as proof from ${JSON.stringify(join(import.meta.dir, 'integration/fixtures/codex-bot-records.ts'))}
import * as guard from ${JSON.stringify(join(import.meta.dir, 'real-agent/codex-guards.ts'))}
const env = { ...globalThis.process.env, HOME: globalThis.process.env.D1_HOME!, CODEX_HOME: globalThis.process.env.D1_CODEX_HOME!, TMUX_TMPDIR: join(globalThis.process.env.SCENARIO_ROOT!, 'tmux') }, root = env.SCENARIO_ROOT!, command = globalThis.process.argv[3], args = globalThis.process.argv.slice(4)
const record = (row: unknown) => fs.appendFileSync(env.D1_TRACE!, JSON.stringify(row)+'\\n')
if (env.D1_FAULT === 'selector-failure') globalThis.process.exit(23)
const selected = guard.CODEX_NATIVE
const process = { env, argv: ['bun','observer',command,...args], stdout: { write(value: string) {
  proof.requireEvidence(value === selected, 'private-evidence-required')
  globalThis.process.stdout.write(env.D1_NATIVE!)
} } }
const existsSync = (path: string) => path === '/etc/cscb-ci-image' ? env.D1_FAULT !== 'image' : fs.existsSync(path)
const realpathSync = (path: string) => path === '/test-repo/node_modules/claude-slack-channel-bots' ? path : fs.realpathSync(path)
const lstatSync = fs.lstatSync, appendFileSync = fs.appendFileSync
const readFileSync = (path: string) => fs.readFileSync(path === '/tests/integration/fixtures/codex-bot-native.sh' ? env.D1_SCRIPT! : path)
const providedProof = { ...proof, verifyCodeModeHost() {} }
const providedGuard = { ...guard, verifyCodexInstall() { return env.D1_FAULT === 'native' ? undefined : { selected } } }
const providedBot = { async botLoginRequest() {} }
const verifyNative = () => ({ selected }), key = 'codex78', instance = 'cscb_codex78', paths = { root }
const json = (path: string) => JSON.parse(fs.readFileSync(path, 'utf8'))
const transitionFiles = { selectors: join(root,'codex-bot/launches.jsonl') }
${helper}
try {
  if (command === 'selector-helper') await selectGoalHelper()
  else if (command === 'selector') { ${selector} }
  else throw new Error('private-evidence-required')
  record({ command, outcome: 'selected' })
} catch (error) {
  const reason = proof.botEvidenceFailureReason(error)
  record({ command, reason })
  console.error('FAIL: codex-bot '+reason)
  globalThis.process.exitCode = 1
}
`)
  const launch = (args: string[]) => {
    const actualHome = fault === 'home' ? join(temp, 'outside-home') : home
    const child = spawnSync('/bin/bash', [script, ...args], { env: hostSafeChildEnv(join(root, 'runner-home'), {
      pathDirs: [bin], tools: ['env'], extras: { SCENARIO_ROOT: root,
        CODEX_HOME: join(root, 'runner-home/.codex'), D1_HOME: actualHome,
        D1_CODEX_HOME: fault === 'codex-home' ? join(root, 'other') : join(actualHome, '.codex'), CODEX_TEST_MODEL: model,
        D1_BUN: process.execPath, D1_RUNNER: runner, D1_SCRIPT: script, D1_NATIVE: native, D1_EXEC_MARK: execMarker,
        D1_TRACE: trace, D1_FAULT: fault, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', NODE_EXTRA_CA_CERTS: '/synthetic/ca', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'synthetic' },
    }), encoding: 'utf8', timeout: 10000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
    return child
  }
  return { root, home, script, execMarker, launch,
    trace: () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    journal: () => existsSync(join(root, botProof.BOT_GOAL_HELPER_FILE)) ? botProof.botGoalHelperJournal(readFileSync(join(root, botProof.BOT_GOAL_HELPER_FILE), 'utf8')) : [],
    cleanup: () => rmSync(temp, { recursive: true, force: true }) }
}
const D1_MALFORMED = ['missing-strict', 'tail', 'missing-goals', 'double-goals', 'disable-goals', 'prompt', 'resume', 'exec',
  'remote', 'profile', 'cd', 'oss', 'local-provider', 'worktree', 'unknown', 'bad-config', 'short-config', 'joined-config', 'neutral']
function d1Malformed(kind: string) {
  const args = d1Projection(d1Saved()), secret = fakeToken('', 'd1-private')
  let bad = [...args]
  if (kind === 'missing-strict') bad.shift()
  else if (kind === 'tail') bad.push('--strict-config')
  else if (kind === 'missing-goals') bad.splice(-3, 2)
  else if (kind === 'double-goals') bad.splice(1, 0, '--enable', 'goals')
  else if (kind === 'disable-goals') bad.splice(1, 0, '--disable', 'goals')
  else if (kind === 'prompt') bad.splice(1, 0, secret)
  else if (kind === 'resume') bad.splice(1, 0, 'resume', secret)
  else if (kind === 'exec') bad.splice(1, 0, 'exec')
  else if (['remote','profile','cd','oss','local-provider','worktree','unknown','neutral'].includes(kind)) bad.splice(1, 0, kind === 'neutral' ? '--no-daemon' : '--' + kind)
  else if (kind === 'bad-config') bad = ['--strict-config', '--config', secret, '--enable', 'goals', 'app-server']
  else if (kind === 'short-config') bad = ['--strict-config', '-c', 'a=b', '--enable', 'goals', 'app-server']
  else if (kind === 'joined-config') bad = ['--strict-config', '--config=a=b', '--enable', 'goals', 'app-server']
  return bad
}
test('d1 real wrapper selects the actual helper and preserves argv without TUI policy', () => {
  const f = d1WrapperFixture()
  try {
    const args = d1Projection(d1Saved()), child = f.launch(args)
    expect({ status: child.status, trace: f.trace() }).toEqual({ status: 0, trace: [{ command: 'selector-helper', outcome: 'selected' }] })
    expect(readFileSync(f.execMarker, 'utf8').split('\0').slice(0, -1)).toEqual(args)
    expect(f.journal().map(row => row.outcome)).toEqual(['helper-accepted'])
    assertNoLeak({ journal: f.journal(), trace: f.trace() })
  } finally { f.cleanup() }
})
test.each([...D1_MALFORMED, 'empty-key', 'empty-value'])(
  'd1 real wrapper rejects %s before native exec', kind => {
    const f = d1WrapperFixture()
    try {
      const args = kind === 'empty-key' || kind === 'empty-value'
        ? ['--strict-config', '--config', kind === 'empty-key' ? '=value' : 'key=', '--enable', 'goals', 'app-server'] : d1Malformed(kind)
      const child = f.launch(args)
      expect(child.status).not.toBe(0); expect(existsSync(f.execMarker)).toBe(false)
      expect(f.trace()).toEqual([{ command: kind === 'tail' ? 'selector' : 'selector-helper', reason: 'unexpected-native-launch-argument' }])
      expect(f.journal().map(row => row.outcome)).toEqual(kind === 'tail' ? [] : ['rejected-grammar'])
      assertNoLeak({ journal: f.journal(), trace: f.trace(), files: writtenFile(f.root) })
    } finally { f.cleanup() }
  })
test.each(['image', 'home', 'codex-home', 'native', 'selector-failure'])(
  'd1 real wrapper propagates %s refusal without native exec', fault => {
    const f = d1WrapperFixture(fault)
    try {
      const child = f.launch(d1Projection(d1Saved()))
      expect(child.status).not.toBe(0); expect(existsSync(f.execMarker)).toBe(false)
      expect(f.journal().map(row => row.outcome)).toEqual(fault === 'selector-failure' ? [] : ['rejected-guard'])
      expect(f.trace()).toEqual(fault === 'selector-failure' ? [] : [{ command: 'selector-helper', reason: 'private-evidence-required' }])
      assertNoLeak({ journal: f.journal(), trace: f.trace(), files: writtenFile(f.root) })
    } finally { f.cleanup() }
  })
describe('d1 goal helper', () => {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  const api = botProof as any
  test.each(['spawn', 'resume'])('accepts the real saved %s projection and preserves interactive grammar', kind => {
    const saved = kind === 'resume' ? ['resume', 'fixture-session', ...d1Saved()] : d1Saved()
    expect(saved).toContain('--disable=mentions_v2')
    expect(verifyLaunchArguments(saved, 'codex78')).toEqual({ resume: kind === 'resume' })
    const helper = d1Projection(saved), feature = helper.indexOf('mentions_v2')
    expect(helper.slice(feature - 1, feature + 1)).toEqual(['--disable', 'mentions_v2'])
    expect(api.verifyBotGoalHelperArguments(helper)).toBeUndefined()
  })
  test.each(D1_MALFORMED)('rejects %s with the complete closed error', async kind => {
    const bad = d1Malformed(kind)
    await expectCredentialSafeRefusal(() => api.verifyBotGoalHelperArguments(bad), 'unexpected-native-launch-argument')
  })
  test.each(['image', 'home', 'codex-home', 'native'])('keeps the %s guard and journals one closed refusal', async fault => {
    const secret = fakeToken('', 'd1-guard'), rows: any[] = [], env = { SCENARIO_ROOT: '/tmp/fixture', HOME: '/tmp/fixture/home', CODEX_HOME: '/tmp/fixture/home/.codex' }
    if (fault === 'home') { env.HOME = '/private/' + secret; env.CODEX_HOME = env.HOME + '/.codex' }
    if (fault === 'codex-home') env.CODEX_HOME = '/private/' + secret
    await expectCredentialSafeRefusal(() => api.selectBotGoalHelper(d1Projection(d1Saved()), {
      image: fault !== 'image', env, containment() {},
      verify() { if (fault === 'native') throw new Error(secret); return CODEX_NATIVE },
      record(outcome: string) { rows.push({ outcome, at: 1000, instance: 'cscb_codex78' }) },
    }), 'private-evidence-required')
    expect(rows).toEqual([{ outcome: 'rejected-guard', at: 1000, instance: 'cscb_codex78' }]); assertNoLeak(rows)
  })
  test('malformed helper records only rejected-grammar and never verifies or selects native', async () => {
    const rows: string[] = [], secret = fakeToken('', 'd1-bad-helper')
    await expectCredentialSafeRefusal(() => api.selectBotGoalHelper(['--strict-config', 'resume', secret, '--enable', 'goals', 'app-server'], {
      image: true, env: { SCENARIO_ROOT: '/tmp/fixture', HOME: '/tmp/fixture/home', CODEX_HOME: '/tmp/fixture/home/.codex' },
      containment() {}, verify() { throw new Error('native must not be selected') }, record: (outcome: string) => rows.push(outcome),
    }), 'unexpected-native-launch-argument')
    expect(rows).toEqual(['rejected-grammar']); assertNoLeak(rows)
  })
  test.each(['key=value=', 'key==', 'key=a=b=c=', 'developer_instructions="ordinary" # trailing='])(
    'd1 config value remains opaque after its first separator (%s)', value => {
      expect(api.verifyBotGoalHelperArguments(['--strict-config', '--config', value, '--enable', 'goals', 'app-server'])).toBeUndefined()
    })
  test.each(['=value', 'key=', 'key'])('d1 refuses an empty key/value or missing separator (%s)', async value => {
    await expectCredentialSafeRefusal(() => api.verifyBotGoalHelperArguments(['--strict-config', '--config', value, '--enable', 'goals', 'app-server']), 'unexpected-native-launch-argument')
  })
  const accepted = { outcome: 'helper-accepted', at: 1100, instance: 'cscb_codex78' }
  test.each(['one','zero','two','rejected','late','pending','fresh','reuse','none'])(
    'enforces the actual resume and no-helper windows (%s)', async kind => {
      const events = kind === 'zero' || kind === 'none' ? [] : kind === 'two' ? [accepted, {...accepted, at:1150}]
        : kind === 'rejected' ? [{...accepted,outcome:'rejected-guard'}] : kind === 'late' ? [{...accepted,at:1300}] : [accepted]
      const launches = ['fresh','reuse'].includes(kind) ? [{at:1200, instance:'cscb_codex78',resume:false,session:null}]
        : kind === 'none' ? [] : [{at:1200, instance:'cscb_codex78',resume:true,session:'fixture'}]
      const invoke = () => api.verifyBotGoalHelperWindow(events, launches, 1000, 1400, kind === 'pending' ? 'pending' : 'waiting')
      if (kind === 'one' || kind === 'none') { invoke(); assertNoLeak(events) }
      else await expectCredentialSafeRefusal(invoke, 'transition-resume-missing')
    })
  test('retains only exact closed journal rows and rejects value-bearing extras', async () => {
    expect(api.botGoalHelperJournal(JSON.stringify(accepted)+'\n')).toEqual([accepted])
    const value = fakeToken('', 'd1-journal')
    for (const row of [{...accepted,args:[value]},{...accepted,env:value},{...accepted,path:value},{...accepted,outcome:value}])
      await expectCredentialSafeRefusal(() => api.botGoalHelperJournal(JSON.stringify(row)+'\n'), 'private-evidence-required')
    assertNoLeak(api.botGoalHelperJournal(JSON.stringify(accepted)+'\n'))
  })

})

// Exercise the actual helper selector with injected IO; no executable is run.
test.each(['accepted', 'image', 'home', 'codex-home', 'native'])('d1 actual helper selector keeps verification and writes only closed facts (%s)', async fault => {
  const source=readFileSync(join(import.meta.dir,'integration/fixtures/codex-bot-assertions.ts'),'utf8')
  const body=source.match(/^async function selectGoalHelper\(\) \{[\s\S]*?^\}/m)![0]
    .replace("await import('./codex-bot-records.ts')",'providedProof')
    .replace("await import('../../real-agent/codex-guards.ts')",'providedGuard')
    .replace("await import('../../real-agent/bot-failure-evidence.ts')",'providedBot')
  const rows:any[]=[],writes:any[]=[],nativeChecks:string[]=[], helperArgs=d1Projection(d1Saved()), secret=fakeToken('', 'd1-selector-private')
  helperArgs.splice(1,0,'--config','developer_instructions='+JSON.stringify(secret))
  const guardModule=await import('./real-agent/codex-guards.ts')
  const env={SCENARIO_ROOT:'/tmp/fixture',HOME:'/tmp/fixture/home',CODEX_HOME:'/tmp/fixture/home/.codex',TMUX_TMPDIR:'/tmp/fixture/tmux',CODEX_TEST_MODEL:model,PRIVATE:secret}
  const run=new Function('providedProof','providedGuard','providedBot','process','existsSync','realpathSync','join','lstatSync','readFileSync','Date','Bun','appendFileSync',
    new Bun.Transpiler({loader:'ts'}).transformSync(body+'; return selectGoalHelper()'))
  const fsStat={isFile:()=>true,nlink:1,mode:0o700}
  if (fault === 'home') { env.HOME = '/private/' + secret; env.CODEX_HOME = env.HOME + '/.codex' }
  if (fault === 'codex-home') env.CODEX_HOME = '/private/' + secret
  const invoke = () => run({...botProof, verifyCodeModeHost(){nativeChecks.push('host')}, recordBotGoalHelper(_root:string,outcome:string,at:number){rows.push({outcome,at,instance})}},
    {...guardModule,verifyCodexInstall(){nativeChecks.push('install');return fault === 'native' ? undefined : {selected:CODEX_NATIVE}}},
    {async botLoginRequest(_root:string,op:string){expect(op).toBe('selector')}},
    {argv:['bun','observer','selector-helper',...helperArgs],env,stdout:{write(value:string){writes.push(value)}}},
    ()=>fault !== 'image',(p:string)=>p,join,()=>fsStat,()=>Buffer.from('verified wrapper'),{now:()=>1000},{},()=>{writes.push('UNEXPECTED FILE WRITE')})
  if (fault === 'accepted') await invoke()
  else await expectCredentialSafeRefusal(invoke, 'private-evidence-required')
  expect(nativeChecks).toEqual(fault === 'accepted' || fault === 'native' ? ['host','install'] : [])
  expect(writes).toEqual(fault === 'accepted' ? [CODEX_NATIVE] : [])
  expect(rows).toEqual([{outcome:fault === 'accepted' ? 'helper-accepted' : 'rejected-guard',at:1000,instance}]);assertNoLeak(rows)
})

test.each(['one','zero','two','late','rejected','pending','fresh'])(
  'd1 actual observer parses the marked window and requires waiting (%s)', async kind => {
    const f=transitionFixture('clean'), helper={outcome:'helper-accepted',at:1100,instance}
    const helpers=kind==='zero'?[]:kind==='two'?[helper,helper]:[{...helper,...(kind==='late'?{at:1300}:{}),...(kind==='rejected'?{outcome:'rejected-grammar'}:{})}]
    const launch={at:1200,instance,resume:kind!=='fresh',session:kind==='fresh'?null:session}
    const mark={at:1000,helpers:botProof.transitionMark(Buffer.alloc(0)),selectors:botProof.transitionMark(Buffer.alloc(0))}
    const branch=observationBranch('helper-check','startup-warnings')
    const run=new Function('json','join','paths','args','row','proof','read','transitionFiles','Date',`return (async()=>{${branch}})()`)
    const invoke=()=>run(()=>mark,join,{root:'/tmp/fixture'},['restart-clean'],async()=>({state:kind==='pending'?'pending':'waiting'}),botProof,
      (path:string)=>path.endsWith(botProof.BOT_GOAL_HELPER_FILE)?jsonl(helpers):jsonl([launch]),{selectors:'selectors'},{now:()=>1400})
    if(kind==='one') await invoke()
    else await expectCredentialSafeRefusal(invoke,'transition-resume-missing')
  })

test('d1 actual leg invokes its helper assertion and a failed assertion defeats a passing body', () => {
  const root=mkdtempSync(join(tmpdir(),'d1-leg-'))
  try{
    const source=readFileSync(join(import.meta.dir,'integration/lib/codex-bot-scenario.sh'),'utf8'),leg=source.match(/^bot_leg\(\) \{[\s\S]*?^\}/m)![0]
    const child=spawnSync('bash',['-c',`set -euo pipefail
${leg}
bot_assert() { case "$1" in helper-mark) echo mark ;; helper-check) echo check; return 19 ;; leg) echo "leg $3" ;; esac; }
bot_drain_failure() { :; }
bot_retain_evidence() { :; }
body() { echo body; }
bot_leg restart-clean body
`],{env:hostSafeChildEnv(root,{tools:['bash','sed']}),encoding:'utf8',timeout:3000})
    expect(child.status).toBe(0);expect(child.stdout).toBe('mark\nbody\ncheck\nleg 19\n');assertNoLeak({stdout:child.stdout,stderr:child.stderr})
  }finally{rmSync(root,{recursive:true,force:true})}
})

test.each(['ordinary','symlink','hardlink'])('d1 journal writer admits only an owned private regular file (%s)', async kind => {
  const root=mkdtempSync(join(tmpdir(),'d1-journal-'))
  try{
    const file=join(root,botProof.BOT_GOAL_HELPER_FILE), target=join(root,'ordinary')
    if(kind!=='ordinary'){
      writeFileSync(target,'unchanged',{mode:0o600})
      if(kind==='symlink') symlinkSync(target,file);else linkSync(target,file)
      await expectCredentialSafeRefusal(()=>botProof.recordBotGoalHelper(root,'helper-accepted',1000),'private-evidence-required')
      expect(readFileSync(target,'utf8')).toBe('unchanged')
    }else{
      botProof.recordBotGoalHelper(root,'helper-accepted',1000)
      botProof.recordBotGoalHelper(root,'rejected-guard',2000)
      expect(lstatSync(file).mode & 0o777).toBe(0o600)
      expect(botProof.botGoalHelperJournal(readFileSync(file,'utf8'))).toEqual([{outcome:'helper-accepted',at:1000,instance},{outcome:'rejected-guard',at:2000,instance}])
      assertNoLeak(writtenFile(root))
    }
  }finally{rmSync(root,{recursive:true,force:true})}
})

// A 500 ms producer delay outlasts the observed 145 ms iteration spin while
// staying within the shell caller's existing 20 s readiness deadline.
test.each([0, 500])('su whole run registers all eleven server starts (ready delay %i ms)', async readyDelayMs => {
  const result = await replayCodexBotRun('success', { readyDelayMs })
  expect(result.status, result.output).toBe(0)
  expect(result.startupCalls.filter(row => row.mode === 'mark')).toHaveLength(11)
  expect(result.startupCalls.filter(row => row.mode === 'register')).toHaveLength(11)
  expect(result.ops.filter(row => row.refused)).toEqual([])
  const order = ['', 'instructions-own', 'instructions-agent', 'instructions-agent', 'restart-server',
    'restart-stop-start', 'restart-death', 'switch-claude', 'switch-claude', 'switch-codex', 'switch-codex']
  expect(result.startupCalls.filter(row => row.mode === 'mark').map(row => row.leg)).toEqual(order.map(leg => leg || 'exit'))
  expect(result.startupCalls.filter(row => row.mode === 'register').map(row => row.leg)).toEqual(order.map(leg => leg || 'exit'))
  expect(result.startupWindows.map(window => window.agent)).toEqual(['codex', 'codex', 'codex', 'codex', 'codex', 'codex', 'codex', 'claude', 'claude', 'codex', 'codex'])
  expect(result.startupWindows.every((window, i) => i === 0 || result.startupWindows[i - 1]!.until < window.since)).toBe(true)
  assertNoLeak(result)

}, CODEX_BOT_REPLAY_TIMEOUT_MS)

test.each(['host', 'scratch'] as const)('su r1 connected %s replay validates actual startup through the lifecycle and host reader', async contracts => {
  const result = await replayCodexBotRun('success', { contracts })
  console.log('SU-R1 ' + JSON.stringify({ contracts, status: result.status, hostProof: result.hostProof,
    firstRejectedCheckpoint: result.firstRejectedCheckpoint, origins: result.origins, bridgeOps: result.bridgeOps }))
  expect(result.status).toBe(0)
  expect(result.hostProof).toEqual({ ok: true, consumers: ['cscb_codex78'] })
  expect(result.ops.filter(row => row.refused)).toEqual([])
  expect(result.bridgeOps).toEqual(['activate', 'finish'])
  expect(result.notifierBoots).toBe(11); expect(result.cleanedNotifiers).toBe(11)
  expect(result.notifierRoots.every(path => !existsSync(path))).toBe(true)
  expect(result.startupWindows).toHaveLength(11)
  const contractsRead = result.authRecords.filter(line => line.startsWith('recorded: codex-auth-contract '))
    .map(line => JSON.parse(line.slice('recorded: codex-auth-contract '.length)))
  expect(contractsRead.slice(0, 7).map(row => row.checkpoint)).toEqual([
    'prepare', 'before-activation', 'activation', 'prespawn', 'selector', 'postspawn', 'postspawn'])
  expect(contractsRead.findIndex(row => row.checkpoint === 'startup-warnings')).toBeGreaterThan(6)
  expect(contractsRead.filter(row => row.checkpoint === 'postspawn').map(row => [row.scratchConfigPresent, row.nativeSpawnRecorded]))
    .toEqual([[contracts === 'scratch', false], [contracts === 'scratch', true]])
  assertNoLeak(result)
}, CODEX_BOT_REPLAY_TIMEOUT_MS)

test('su r1 initial mark requires empty log and Slack prefixes before any start', () => {
  const empty = Buffer.alloc(0), old = Buffer.from('prior-start\n')
  expect(botProof.initialStartupMark(123, empty, empty)).toEqual({ since: 123, agent: 'codex',
    log: botProof.transitionMark(empty), slack: botProof.transitionMark(empty) })
  for (const [log, slack] of [[old, empty], [empty, old], [old, old]])
    expect(() => botProof.initialStartupMark(123, log!, slack!)).toThrow('routing-expectations-missing')
})
