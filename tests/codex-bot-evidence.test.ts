/** Synthetic refusal controls, never native acceptance or native execution. */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CODEX_PROFILE } from '../src/agent-profiles.ts'
import { BOT_LEGS, nativeRecords, verifyBotReceipts, verifyContinuation, verifyLegs, verifyNativeTools,
  verifyPermission, verifyReactions, verifyRouting, verifySlackReply, verifyLaunchArguments, verifyToolEffects,
  verifyLongInstruction, safeLegResult, verifyMcpRecovery, lastMcpAdmission, botEvidenceFailureReason,
  verifyFreshConversation, verifyLifecycleTransition, verifyOutputPopulation, requireEvidence } from './integration/fixtures/codex-bot-records.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, writtenFile } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import * as botProof from './integration/fixtures/codex-bot-records.ts'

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
  const args = { chat_id: 'C0CODEX78', thread_ts: '1.000001', text }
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
function fixture(toolOnly = false) {
  const rows: any[] = [{ type: 'session_meta', timestamp: 0, payload: { id: session } }]
  const journal: any[] = [], sends: { instanceId: string; at: number; text: string }[] = []
  for (let i = 1; i <= 2; i++) {
    const text = `<channel>distinct ${i} Ω</channel>`, at = i * 1000, turn_id = `turn-${i}`, offset = jsonl(rows).length
    rows.push({ type: 'event_msg', timestamp: at + 10, payload: { type: 'task_started', turn_id } },
      { type: 'turn_context', timestamp: at + 20, payload: { turn_id, model } })
    const receiptOffset = jsonl(rows).length
    rows.push({ type: 'response_item', timestamp: at + 30, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
      ...(toolOnly ? replyRows('item', turn_id, at + 40, at + 50) : [{ type: 'response_item', timestamp: at + 50, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } }]),
      { type: 'event_msg', timestamp: at + 60, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i * 10, output_tokens: i * 5, cached_input_tokens: 0 } } } },
      { type: 'event_msg', timestamp: at + 70, payload: { type: 'task_complete', turn_id } })
    journal.push({ kind: 'accepted', seq: i, source: 'slack', received_at: at - 100, channel: 'C0CODEX78', ts: `1.00000${i}` },
      { kind: 'fixed', seq: i, parts: [text] },
      { kind: 'sent', seq: i, part: 1, send_kind: 'text', at, session_id: session, transcript_path: path, transcript_size: offset },
      { kind: 'delivered', seq: i, part: 1, at: at + 40, receipt: { path, offset: receiptOffset } })
    sends.push({ instanceId: instance, text, at: at + 1 })
  }
  return { rows, journal, sends, bindings: [{ instance, session, path, bytes: jsonl(rows) }], instance, model, parse }
}
function refuse(fn: () => unknown) {
  let error: unknown
  try { fn() } catch (caught) { error = caught }
  expect(error).toBeInstanceOf(Error)
  assertNoLeak(error)
}

describe('test 78 exact native receipt and completion controls', () => {
  test.each([false, true])('complete serving turn, tool-only=%s', toolOnly => {
    const f = fixture(toolOnly), result = verifyBotReceipts(f)
    expect(result).toMatchObject({ originals: 2, reminders: 0, parts: 2, duplicates: 0 })
    assertNoLeak(result)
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
    'stale native receipt': f => { f.rows[3].timestamp = 1 },
    'duplicate intake': f => { f.rows.push(f.rows[3]) },
    'fabricated offset': f => { f.journal[3].receipt.offset++ },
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
    expect(outputs).toHaveLength(1)
    expect(outputs[0].output.content).toEqual([{ type: 'text', text: 'sent' }])
    expect(JSON.parse(outputs[0].arguments)).toEqual({ chat_id: 'C0CODEX78', thread_ts: '1.000001', text: 'answer' })
  })
  test('the tools turn must prove both the top-level post and the final threaded reply', () => {
    const rows = replyRows('item', 'turn-1', 1040, 1050, session, 'TOOLS78-DONE')
    const first = structuredClone(rows[1])
    first.payload.item.id = 'exec-00466db2-1d56-4c70-a28b-65bdc426ff2b'
    first.payload.item.arguments = { chat_id: 'C0CODEX78', text: 'TOOLS78-FIRST' }
    rows.splice(1, 0, first)
    const calls = verifyNativeTools(rows.map(value => ({ at: value.timestamp, value })), 1030, 1070, ['reply'], { session, turn: 'turn-1' })
    const target = { label: 'codex78', channel: 'C0CODEX78', thread: '1.000001', since: 1030, text: 'TOOLS78-DONE' }
    const post = { event: 'api', method: 'chat.postMessage', label: target.label, channel: target.channel,
      answer: 'ok', ts: new Date(1045).toISOString() }
    const records = [{ ...post, text: 'TOOLS78-FIRST' }, { ...post, thread_ts: target.thread, text: target.text }]
    expect(botProof.verifyReplyEffects(calls, records, target)).toBe(records[1])
    refuse(() => botProof.verifyReplyEffects(calls.slice(1), records, target))
    refuse(() => botProof.verifyReplyEffects(calls, records.slice(1), target))
    refuse(() => botProof.verifyReplyEffects(calls, [...records, records[1]], target))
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
  const marker = `} else if (command === '${command}') {`
  const start = text.indexOf(marker) + marker.length, end = text.indexOf(`} else if (command === '${next}')`, start)
  expect(start).toBeGreaterThan(marker.length); expect(end).toBeGreaterThan(start)
  return new Bun.Transpiler({ loader: 'ts' }).transformSync(text.slice(start, end))
}

test('actual ready/fresh observer accepts no-session readiness, then binds first-input publication', async () => {
  const before = { instance_id: instance, agent: 'codex', session_id: 'previous', jsonl_path: '/private/previous', state: 'waiting' }
  let after = { ...before, labels: { tag_prompt: '1' }, session_id: '', jsonl_path: '', transcript_status: 'no_session' }
  let completions: { seq: number; session: string }[] = []
  const ready = new Function('row', 'remember', 'proof', 'args', `return (async()=>{${observationBranch('ready', 'expect-input')}})()`)
  const fresh = new Function('json', 'join', 'dir', 'args', 'observe', 'target', 'proof', `return (async()=>{${observationBranch('fresh-row', 'transition-mark')}})()`)
  const runFresh = () => fresh(() => before, join, '/private', ['before.json', '1.000001'], async () => ({ value: after, journal: [], result: { completions } }),
    () => ({ seq: 1 }), { verifyFreshConversation })
  await ready(async () => after, () => {}, { requireEvidence }, [instance])
  await expect(runFresh()).rejects.toThrow('fresh-conversation-missing')
  after = { ...after, session_id: 'published', jsonl_path: '/private/published', transcript_status: 'available' }
  completions = [{ seq: 1, session: 'published' }]
  await runFresh()
  for (const mutation of [{ session_id: 'previous' }, { instance_id: 'cscb_peer78' }, { agent: 'claude' }]) {
    const saved = after; after = { ...after, ...mutation }
    await expect(runFresh()).rejects.toThrow('fresh-conversation-missing'); after = saved
  }
  completions = [{ seq: 1, session: 'foreign-completion' }]
  await expect(runFresh()).rejects.toThrow('fresh-conversation-missing')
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
stop_server() { :; }; start_server() { :; }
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
  return { before, after: { ...before, started_at: new Date(1200).toISOString() }, kind, since: 1000, takeAt: 1500, until: 1800,
    launches: [{ at: 1250, instance, resume: true, session }] }
}
test.each(['clean', 'stop-start', 'death'])('%s requires its own new launch and matching cold resume', kind => {
  const f = transitionFixture(kind); verifyLifecycleTransition(f)
  for (const change of [{ started_at: f.before.started_at }, { started_at: new Date(900).toISOString() },
    { session_id: 'other' }, { instance_id: 'cscb_peer78' }]) refuse(() => verifyLifecycleTransition({ ...f, after: { ...f.after, ...change } }))
  for (const launches of [[], [{ ...f.launches[0], at: 900 }], [{ ...f.launches[0], instance: 'cscb_peer78' }],
    [{ ...f.launches[0], session: 'other' }], [{ ...f.launches[0], resume: false }], [...f.launches, ...f.launches]]) {
    refuse(() => verifyLifecycleTransition({ ...f, launches }))
  }
  assertNoLeak(f)
})
test('server-only restart keeps the native launch and allows no selector launch', () => {
  const f = transitionFixture('server'); f.after = { ...f.before }; f.launches = []
  verifyLifecycleTransition(f)
  refuse(() => verifyLifecycleTransition({ ...f, after: { ...f.after, started_at: new Date(1200).toISOString() } }))
})
test('actual transition observer rejects successful clean_restart no-op despite another leg resume', async () => {
  const f = transitionFixture(), prior = { ...f.launches[0], at: 800 }
  const before = { ...f.before, observedAt: f.since, launches: [prior] }
  const branch = new Function('json', 'join', 'dir', 'args', 'observe', 'target', 'lines', 'proof',
    `return (async()=>{${observationBranch('transition', 'source-count')}})()`)
  const invoke = (after: typeof f.after, launches: typeof f.launches) => branch(() => before, join, '/private', ['before.json', '1.000001', 'clean'],
    async () => ({ value: after, journal: [], result: { completions: [{ seq: 1, receiptAt: f.takeAt, at: f.until }] } }),
    () => ({ seq: 1 }), () => launches, { requireEvidence, verifyLifecycleTransition })
  await expect(invoke(f.before, [prior])).rejects.toThrow('native-relaunch-missing')
  await expect(invoke(f.after, [prior])).rejects.toThrow('transition-resume-missing')
  await invoke(f.after, [prior, ...f.launches])
})

function restartControl(root: string, omitExecSubshell = false) {
  const source = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
  let clean = source.match(/^bot_clean_restart\(\) \([\s\S]*?^\)/m)![0]
  const restore = source.match(/^bot_restore_restart\(\) \{[\s\S]*?^\}/m)![0]
  const shared = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const exec = shared.match(/^_scenario_cscb_exec\(\) \{[\s\S]*?^\}/m)![0]
  if (omitExecSubshell) {
    const mutated = clean.replace('( _scenario_cscb_exec clean_restart "${SCENARIO_CLI}" clean_restart codex78 )',
      '_scenario_cscb_exec clean_restart "${SCENARIO_CLI}" clean_restart codex78')
    expect(mutated).not.toBe(clean)
    clean = mutated
  }
  const config = join(root, 'config.json'), applied = join(root, 'applied.json'), calls = join(root, 'calls')
  // applied.json is the fake apply adapter's durable setting, not a product record.
  for (const file of [config, applied]) writeFileSync(file, '{"session_restart_delay":0}\n')
  writeFileSync(calls, '')
  const cli = join(root, 'inert-cli')
  writeFileSync(cli, `#!/usr/bin/env bash
set -euo pipefail
[[ "$#" == 2 && "$1" == clean_restart && "$2" == codex78 ]]
jq -e '.session_restart_delay == 1' "$SLACK_STATE_DIR/config.json" "$SLACK_STATE_DIR/applied.json" > /dev/null
echo invoked >> "$SLACK_STATE_DIR/calls"
echo restarted
exit "$RESTART_EXIT"
`, { mode: 0o700 })
  return {
    run(status: number) {
      const child = spawnSync('bash', ['-c', `set -euo pipefail
${clean}
${restore}
${exec}
bot_apply() {
    local next
    next="$(jq -c "$1" "$SLACK_STATE_DIR/config.json")"
    printf '%s\n' "$next" > "$SLACK_STATE_DIR/config.json"
    # An unchanged applied setting cannot produce another pending review.
    if [[ "$next" == "$(jq -c . "$SLACK_STATE_DIR/applied.json")" ]]; then
        echo unchanged-configuration >&2
        return 65
    fi
    printf '%s\n' "$next" > "$SLACK_STATE_DIR/applied.json"
    jq -r '"applied=" + (.session_restart_delay | tostring)' "$SLACK_STATE_DIR/applied.json"
}
bot_clean_restart
`], { cwd: root, env: hostSafeChildEnv(root, { tools: ['bash', 'jq'], extras: {
        SLACK_STATE_DIR: root, SCENARIO_CLI: cli, SCENARIO_FMK: '0', RESTART_EXIT: String(status),
      } }), encoding: 'utf8', timeout: 3000 })
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error,
        config: writtenFile(config), applied: writtenFile(applied), calls: writtenFile(calls) })
      expect(child.error).toBeUndefined()
      expect(child.signal).toBeNull()
      return child
    },
    settings: () => [config, applied].map(file => JSON.parse(readFileSync(file, 'utf8')).session_restart_delay),
    calls: () => readFileSync(calls, 'utf8'),
  }
}

test.each([0, 23])('named restart preserves CLI status %s and restores applied settings across successive calls', firstStatus => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-clean-'))
  try {
    const control = restartControl(root)
    // Separate shell calls preserve errexit while sharing the applied state.
    for (const status of [firstStatus, 0, 0]) {
      const child = control.run(status)
      expect(child.status).toBe(status)
      expect(control.settings()).toEqual([0, 0])
      expect(child.stdout).toBe('applied=1\nrestarted\napplied=0\n')
      expect(child.stderr).toBe('')
    }
    expect(control.calls()).toBe('invoked\n'.repeat(3))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([0, 23])('removing the exec subshell leaks the applied setting after CLI status %s and blocks the next call', status => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-clean-mutant-'))
  try {
    const control = restartControl(root, true), child = control.run(status)
    expect(child.status).toBe(status)
    expect(control.settings()).toEqual([1, 1])
    expect(child.stdout).toBe('applied=1\nrestarted\n')
    expect(child.stderr).toBe('')
    const next = control.run(0)
    expect(next.status).toBe(65)
    expect(next.stderr).toBe('unchanged-configuration\n')
    expect(next.stdout).toBe('applied=0\n')
    expect(control.settings()).toEqual([0, 0])
    expect(control.calls()).toBe('invoked\n')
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
    expect(error).toBeInstanceOf(Error)
    expect(botEvidenceFailureReason(error)).toBe(`mcp-recovery-${reason}`)
    assertNoLeak(error)
  })
  test('HTTP/admission contamination and arbitrary failure text never reach diagnostics', () => {
    const f = mcpFixture(), token = fakeToken(BOT_TOKEN_PREFIX)
    f.after.log = f.after.log.replace('to persona=codex78', `to persona=${token}`)
    let error: unknown
    try { verifyMcpRecovery(f) } catch (caught) { error = caught }
    expect(botEvidenceFailureReason(error)).toBe('mcp-recovery-log-invalid')
    expect(botEvidenceFailureReason(new Error(token))).toBe('evidence-unavailable-or-rejected')
    assertNoLeak({ error, diagnostic: botEvidenceFailureReason(new Error(token)) })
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
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-refusal-'))
  try {
    for (const name of ['codex-bot-assertions.ts', 'codex-bot-file-host.ts']) {
      const child = runInFakeHome({ home: root, scriptPath: join(import.meta.dir, 'integration/fixtures', name), args: ['prepare', root], tools: [], timeoutMs: 5000 })
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
      expect(child.observedHomedir).toBe(root); expect(child.status).toBe(1)
      expect(child.payloadStdout).toBe('')
      if (name === 'codex-bot-assertions.ts') expect(child.stderr).toBe('FAIL: codex-bot image-required\n')
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('leg runner preserves failure and continues independent legs', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-leg-'))
  try {
    const source = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
    const leg = source.match(/^bot_leg\(\) \{[\s\S]*?^\}/m)![0]
    const child = spawnSync('bash', ['-c', `set -euo pipefail\n${leg}\nbot_assert() { printf '%s %s\\n' "$2" "$3"; }\nbot_retain_failure() { printf 'retained %s\\n' "$1"; }\nfirst() { false; echo FALSE_PASS; }\nsecond() { :; }\nbot_leg first first\nbot_leg second second\n`], {
      env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000,
    })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    expect(child.status).toBe(0); expect(child.stdout).toBe('retained first\nfirst 1\nsecond 0\n')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('native argv accepts AD settings but refuses any initial prompt, including after resume', () => {
  const args = ['--config=mcp_servers.slack.tools.reply.approval_mode="approve"',
    '--config=mcp_servers.slack.http_headers={"X-CSCB-Persona"="codex78"}', '--disable=goals', '--model=gpt-6.1-sol',
    '--no-alt-screen', '--no-daemon', '-c', 'hooks.SessionStart=[]', '--enable', 'write_stdin_approval']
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

test.each([false, true])('actual selector policy lands after the resume selector and preserves CSCB argv, resume=%s', resume => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-policy-'))
  try {
    const fake = join(root, 'synthetic-native'), script = readFileSync(join(import.meta.dir, 'integration/fixtures/codex-bot-native.sh'), 'utf8')
    writeFileSync(fake, '#!/bin/bash\nprintf "%s\\n" "$@"\n', { mode: 0o700 })
    const policy = script.slice(script.indexOf('policy=('))
    const tail = ['--model=gpt-6.1-sol', '--config=developer_instructions="synthetic tail"'], original = resume ? ['resume', session, ...tail] : tail
    const child = spawnSync('bash', ['-c', `native="$1"; shift\n${policy}`, 'test', fake, ...original], {
      env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000,
    })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    expect(child.status).toBe(0)
    const prefix = ['-c', 'cli_auth_credentials_store="file"', '-c', 'tui.show_tooltips=false', '-a', 'on-request', '-s', 'workspace-write']
    expect(child.stdout.trim().split('\n')).toEqual(resume ? ['resume', session, ...prefix, ...tail] : [...prefix, ...tail])
  } finally { rmSync(root, { recursive: true, force: true }) }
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
    expect(new Set(pushes).size).toBe(6)
    expect(child.stdout).toContain('peer\n')
  } finally { rmSync(root, { recursive: true, force: true }) }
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
  ]) await expect(run(config)).rejects.toThrow('reminder-opt-out-not-applied')
})

test.each(['claude', 'codex'])('PM-V2-2 actual switch carries accepted undelivered input through restart into %s', agent => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-switch-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_switch')}
BOT_DIR="$1"; SCENARIO_ROOT="$1"; BOT_CHANNEL=C0CODEX78; BOT_ID=cscb_codex78; BOT_TS=1.000001
bot_assert() { echo "assert $*"; }; bot_wait() { echo "wait $*"; }; bot_apply() { echo apply; }
stop_server() { echo stop; }; start_server() { echo start; }; bot_clean_restart() { echo launch; }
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
    expect(child.stdout.slice(stopped, restart)).toContain(`assert switch-queued before-switch-${agent}.json 1.000001`)
    expect(child.stdout.indexOf('wait switch ', restart)).toBeGreaterThan(restart)
    expect(child.stdout).toContain('peer\n')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('PM-V2-3 instruction scenario exercises source edits after the established Agent-file turn', () => {
  const root = mkdtempSync(join(tmpdir(), 'cscb-bot-edit-'))
  try {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${scenarioFunction('bot_instruction')}
BOT_CHANNEL=C0CODEX78; BOT_TS=1.000001
bot_push() { echo input; }; bot_wait() { echo "proved $*"; }
bot_instruction_edits() { echo edits; }
bot_instruction agent
`], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
    expect(child.stdout).toBe('input\nproved instruction 1.000001 agent\nedits\n')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['strict', 'open'])('PM-V2-1 delivery population requires ordered channel and DM completions in %s', mode => {
  const entries = Array.from({ length: 6 }, (_, i) => ({ ts: `1.00000${i + 1}`, answer: `${mode}-${i < 3 ? 'channel' : 'dm'}-${i % 3 + 1}` }))
  const journal = entries.map((e, i) => ({ kind: 'accepted', source: 'slack', ts: e.ts, seq: i + 1, channel: i < 3 ? 'C0CODEX78' : 'D0CODEX78' }))
  const completions = journal.map(r => ({ seq: r.seq, receiptAt: r.seq * 1000 }))
  botProof.verifyDeliveryMode(mode, entries, journal, completions)
  refuse(() => botProof.verifyDeliveryMode(mode, entries.slice(0, 3), journal, completions))
  refuse(() => botProof.verifyDeliveryMode(mode, [...entries].reverse(), journal, completions))
  refuse(() => botProof.verifyDeliveryMode(mode, entries, journal.map(r => ({ ...r, channel: 'C0CODEX78' })), completions))
  refuse(() => botProof.verifyDeliveryMode(mode, entries, journal, completions.slice(1)))
  refuse(() => botProof.verifyDeliveryMode(mode, entries, journal, [...completions, completions[0]]))
  refuse(() => botProof.verifyDeliveryMode(mode, entries, journal, completions.map(r => ({ ...r, receiptAt: 7000 - r.receiptAt }))))
  assertNoLeak({ entries, journal, completions })
})

function switchFixture(agent: string) {
  const before = { instance_id: instance, agent: agent === 'codex' ? 'claude' : 'codex', session_id: 'old-session',
    jsonl_path: '/private/old', started_at: new Date(100).toISOString(), state: 'waiting' }
  const item = { kind: 'accepted', source: 'slack', seq: 1, ts: '1.000001', channel: 'C0CODEX78', received_at: 200 }
  const queued = botProof.verifySwitchQueued(before, { ...before, state: 'ended' }, [item], item.ts, 300)
  const after = { ...before, agent, session_id: 'new-session', jsonl_path: '/private/new', started_at: new Date(400).toISOString() }
  const text = 'queued switch input', receipt = { path: after.jsonl_path, offset: 50, uuid: 'receipt-one' }
  return { before, after, queued: structuredClone(queued), agent,
    journal: [item, { kind: 'fixed', seq: 1, parts: [text] },
      { kind: 'sent', seq: 1, part: 1, send_kind: 'text', at: 500, session_id: after.session_id, transcript_path: after.jsonl_path, transcript_size: 0 },
      { kind: 'delivered', seq: 1, part: 1, at: 700, receipt }],
    takes: [{ session: after.session_id, path: after.jsonl_path, text, at: 600, offset: 50, uuid: 'receipt-one' }],
    sends: [{ instanceId: instance, text, at: 500 }] }
}

test.each(['claude', 'codex'])('PM-V2-2 queued switch into %s refuses loss, replay and old-life receipt proof', agent => {
  const f = switchFixture(agent)
  expect(botProof.verifySwitchDelivery(f)).toBe(1)
  const recovered = structuredClone(f)
  Object.assign(recovered.journal[0], { attempt_high_watermark: 1 })
  expect(botProof.verifySwitchDelivery(recovered)).toBe(1)
  recovered.journal.push(Object.assign({}, recovered.journal[0], { compact: 'key' }))
  expect(botProof.verifySwitchDelivery(recovered)).toBe(1)
  for (const change of [
    (c: any) => { c.queued = undefined },
    (c: any) => { c.queued.records.push(c.journal[2]) },
    (c: any) => { c.queued.row.state = 'waiting' },
    (c: any) => { c.journal[0].channel = 'C0PEER78' },
    (c: any) => { c.journal.splice(3, 1) },
    (c: any) => { c.journal.push(c.journal[2]) },
    (c: any) => { c.takes = [] },
    (c: any) => { c.takes.push({ ...c.takes[0], session: c.before.session_id, path: c.before.jsonl_path }) },
    (c: any) => { c.takes[0].session = c.before.session_id; c.takes[0].path = c.before.jsonl_path },
    (c: any) => { c.after.started_at = c.before.started_at },
    (c: any) => { c.after.session_id = c.before.session_id },
    (c: any) => { c.after.instance_id = 'cscb_peer78' },
    (c: any) => { c.journal[2].session_id = c.before.session_id },
    (c: any) => { delete c.journal[2].session_id },
    (c: any) => { c.journal[2].at = 250 },
    (c: any) => { c.sends[0].at = 250 },
    (c: any) => { c.sends.push(c.sends[0]) },
  ]) {
    const copy = structuredClone(f); change(copy); refuse(() => botProof.verifySwitchDelivery(copy))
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
${body}
BOT_DIR="$1"; BOT_CHANNEL=C0CODEX78; BOT_TS=1.000001; phase=original; resume=true
bot_restore_resume() { if [[ "$resume" != true ]]; then bot_apply '.resume_enabled=true'; fi; [[ "$resume" == true ]] && echo restored; }
# File-only edits do not create a pending review. Model the applied value so
# an unchanged apply fails instead of silently bypassing the production wait.
bot_apply() {
    local next
    case "$1" in '.') next="$resume";; '.resume_enabled=false') next=false;; '.resume_enabled=true') next=true;; *) return 64;; esac
    if [[ "$next" == "$resume" ]]; then echo unchanged-apply-no-review >&2; return 65; fi
    resume="$next"
}
bot_clean_restart() { phase=resumed; }
stop_server() { :; }; start_server() { if [[ "$resume" == false ]]; then phase=fresh; fi; }
bot_push() { :; }
bot_wait() {
    if [[ "$1" == instruction ]]; then
        case "$3" in agent-edited|own-resumed) [[ "$phase" == resumed ]];; own-edited) [[ "$phase" == fresh ]];; *) return 1;; esac
        echo "$3"
    fi
}
bot_assert() {
    case "$1" in transition|instruction-session) [[ "$phase" == resumed ]];; fresh-row|adopt-instructions) [[ "$phase" == fresh ]];; *) :;; esac
}
bot_instruction_edits
`, 'control', root], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error, files: writtenFile(root) })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(mode === 'pass' ? 0 : mode === 'unchanged-apply' ? 65 : 1)
    if (mode === 'pass') expect(child.stdout).toBe('agent-edited\nown-resumed\nown-edited\nrestored\n')
    if (mode === 'unchanged-apply') expect(child.stdout).toBe('restored\n')
    expect(child.stderr).toBe(mode === 'unchanged-apply' ? 'unchanged-apply-no-review\n' : '')
    expect(child.stdout.trim().split('\n').at(-1)).toBe('restored')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('PM-V2-3 resumed Operator proof rejects a different native session or completion', async () => {
  const before = { instance_id: instance, agent: 'codex', session_id: 'original', jsonl_path: '/private/original' }
  const branch = new Function('json', 'join', 'dir', 'args', 'observe', 'target', 'proof',
    `return (async()=>{${observationBranch('instruction-session', 'adopt-instructions')}})()`)
  const run = (value: any, session: string) => branch(() => before, join, '/private', ['before.json', '1.000001'],
    async () => ({ value, journal: [], result: { completions: [{ seq: 1, session }] } }), () => ({ seq: 1 }), botProof)
  await run({ ...before, state: 'waiting' }, before.session_id)
  await expect(run({ ...before, state: 'waiting', session_id: 'new' }, 'new')).rejects.toThrow('instruction-resumed-conversation-missing')
  await expect(run({ ...before, state: 'waiting' }, 'foreign')).rejects.toThrow('instruction-resumed-conversation-missing')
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
