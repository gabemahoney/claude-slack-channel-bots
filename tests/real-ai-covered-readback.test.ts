/** Job-2's FileChanged take-in and completed reply, using the production parser. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { receiptTextMatches } from '../src/delivery-receipt.ts'
import { CLAUDE_PROFILE } from '../src/agent-profiles.ts'
const parseDeliveryTranscriptRecord = (_agent: 'claude', value: unknown) => CLAUDE_PROFILE.deliveryTranscript.parseRecord(value)
import { CLAUDE_COVERED_FORM_A_FIXTURE_VERSION } from './fixtures/claude-covered-versions.ts'
import { MIN_CLAUDE_CODE_VERSION, LIVE_CLAUDE_CODE_VERSION } from './test-helpers/agent-director-versions.ts'
import { auditReceipts, personaTranscripts, readTranscripts, receiptTakes } from './integration/fixtures/transcript-receipts.ts'
import * as receiptEvidence from './integration/fixtures/transcript-receipts.ts'
import { completedAIReadback } from './real-agent/ai-readback.ts'
import * as readbackOracle from './real-agent/ai-readback.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

type CoveredSendMode = 'wait_turn' | 'steer_turn'
function coveredReadback(sendMode: CoveredSendMode = 'steer_turn') {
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
  const previousRows: any[] = []
  const log = [['message-received', received + 6], ['message-delivered', delivered + 2]].map(([kind, at]) =>
    `[${new Date(at as number).toISOString()}] [slack] ${kind}: persona="${key}" (key=${key}) source=slack chat_id="${expected.attributes.chat_id}" ts="${expected.attributes.ts}" sender_id="${expected.attributes.user_id}"`)
  const adapters = { parseDeliveryTranscriptRecord, receiptTextMatches }
  const save = () => {
    mkdirSync(join(root, 'queue'), { recursive: true })
    mkdirSync(transcriptRoot, { recursive: true })
    writeFileSync(join(root, 'queue', `${key}.jsonl`), journal.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(root, 'server.log'), log.join('\n') + '\n')
    writeFileSync(path, [rows[0], ...previousRows, ...rows.slice(1)].map(r => JSON.stringify(r)).join('\n') + '\n')
    const quote = (value: string) => "$'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n') + "'"
    writeFileSync(shimLog, journal.filter(r => r.kind === 'submitted').map(intent => {
      const part = journal.find(r => r.kind === 'fixed' && r.seq === intent.seq).parts[intent.part - 1]
      return `call\t${intent.at / 1000}\t1\t0\t0\tsend-keys --instance-id cscb_${key} --text ${quote(part)} --send-mode ${sendMode} --caller-uuid caller --delivery-request-id ${intent.delivery_request_id}\n`
    }).join(''))
    return personaTranscripts(key, journal, log, readTranscripts([path], adapters))
  }
  const evidence = () => ({ seq: 1, expected, journal, own: save(), adapters, model, key, log, requireDontAsk: true })
  return { root, transcriptRoot, path, shimLog, rows, previousRows, journal, text, taken, evidence, adapters, key }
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

// Azure AC20's failure shape: the original is complete, then its reminder
// arrives between the ready audit and the post-idle record audit. Drive the
// actual ordinary/diagnostic caller, wait and CLI; only image/installed-adapter
// loading, prior ready/completion snapshots and clock are inert.
test.each(['post-idle', 'diagnostic'].flatMap(caller =>
  ['settles', 'never delivers', 'missing diagnostic', 'wrong readback'].map(outcome => [caller, outcome])))(
  '%s record settles an in-flight reply reminder: %s', (caller, outcome) => {
    const h = coveredReadback(), e = h.evidence(), tests = join(import.meta.dir)
    const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"
    const declaration = (source: string, name: string) => {
      const match = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))
      expect(match).not.toBeNull()
      return match![0]
    }
    const shell = readFileSync(join(tests, 'real-agent/ai-scenario.sh'), 'utf8')
    const diagnosticShell = readFileSync(join(tests, 'real-agent/ac20-diagnostics.sh'), 'utf8')
    const wait = readFileSync(join(tests, 'integration/lib/real-scenario.sh'), 'utf8')
    const source = readFileSync(join(tests, 'real-agent/ai-readback.ts'), 'utf8')
    const main = source.slice(source.indexOf('if (import.meta.main) {'))
    writeFileSync(join(h.root, 'ai-readback.ts'), `
import { existsSync as actualExistsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { auditReceipts, personaTranscripts, profileReceiptAdapters, readTranscripts, receiptJournal, transcriptFiles, workloadItem } from ${JSON.stringify(join(tests, 'integration/fixtures/transcript-receipts.ts'))}
import { completedAIReadback, reportNativeShapeFailure } from ${JSON.stringify(join(tests, 'real-agent/ai-readback.ts'))}
import { AI_FAILURE_PREFIX, scrubDiagnosticText, reportFailureOnce } from ${JSON.stringify(join(tests, 'real-agent/ai-failure-diagnostics.ts'))}
import { receiptTextMatches } from ${JSON.stringify(join(tests, '../src/delivery-receipt.ts'))}
import { CLAUDE_PROFILE } from ${JSON.stringify(join(tests, '../src/agent-profiles.ts'))}
const existsSync = (path: string) => path === '/etc/cscb-ci-image' || actualExistsSync(path)
const packedReceiptAdapters = async () => profileReceiptAdapters(CLAUDE_PROFILE.deliveryTranscript, receiptTextMatches)
function check(value: unknown, reason: string): asserts value { if (!value) throw new Error(reason) }
${main}
`)
    const expected = join(h.root, '1.json')
    writeFileSync(expected, JSON.stringify(outcome === 'wrong readback' ? { ...e.expected, body: 'wrong' } : e.expected))
    writeFileSync(join(h.root, 'corpus.json'), JSON.stringify([{ msg: { chat_id: 'C0POSTGATE' } }]))
    writeFileSync(join(h.root, 'posts.jsonl'), JSON.stringify({ event: 'api', method: 'chat.postMessage',
      channel: 'C0POSTGATE', text: JSON.stringify(e.expected) }) + '\n')
    writeFileSync(join(h.root, 'posts-driver.ts'), `
import { runFixture } from ${JSON.stringify(join(tests, 'test-helpers/test33-receipt-boundary.ts'))}
const result = await runFixture('fixtures/real-case-assertions.ts', ['posts', process.env.HOME!, 'control', '', '', ...process.argv.slice(2)])
for (const line of result.err) console.error(line)
process.exitCode = result.code
`)
    mkdirSync(join(h.root, '.claude'))
    symlinkSync(h.transcriptRoot, join(h.root, '.claude/projects'))
    const at = 1796740100000, ts = '1796740100.000000', reminder = '<channel source="slack-channel-router">Please reply</channel>'
    const request = 'cscb/aiac11/reminder/1', sessionId = h.rows[1].sessionId
    h.journal.push({ kind: 'accepted', seq: 2, source: 'interject', sender: 'reply-reminder', reminder_for: 1, received_at: at, ts },
      { kind: 'fixed', seq: 2, parts: [reminder] },
      { kind: 'submitted', seq: 2, part: 1, attempt: 1, at: at + 1, caller_uuid: 'caller',
        instance_id: `cscb_${h.key}`, session_id: sessionId, delivery_request_id: request })
    const diagnostic = (kind: string, time: number) => `[${new Date(time).toISOString()}] [slack] ${kind}: persona="${h.key}" (key=${h.key}) source=interject sender="reply-reminder" ts="${ts}" sender_id="reply-reminder"`
    e.log.push(diagnostic('message-received', at))
    h.evidence()
    writeFileSync(join(h.root, 'server.log'), e.log.join('\n') + '\n')
    // Save the exact failing snapshot before preparing the later delivery.
    const pendingQueue = readFileSync(join(h.root, 'queue', h.key + '.jsonl'), 'utf8')
    const pendingTranscript = readFileSync(h.path, 'utf8')
    const pendingLog = readFileSync(join(h.root, 'server.log'), 'utf8')
    h.journal.push({ kind: 'delivered', seq: 2, part: 1, at: at + 3,
      receipt: { path: 'agent-director:get-delivery', uuid: request }, ad: { session_id: sessionId } })
    h.rows.push({ ...h.rows[1], uuid: 'reminder-take', parentUuid: 'final', timestamp: at + 2,
      message: { role: 'user', content: h.rows[1].message.content.replace(h.text, reminder) } })
    h.evidence()
    if (outcome !== 'missing diagnostic') e.log.push(diagnostic('message-delivered', at + 4))
    writeFileSync(join(h.root, 'settled-log'), e.log.join('\n') + '\n')
    writeFileSync(join(h.root, 'settled-queue'), readFileSync(join(h.root, 'queue', h.key + '.jsonl')))
    writeFileSync(join(h.root, 'settled-transcript'), readFileSync(h.path))
    writeFileSync(join(h.root, 'queue', h.key + '.jsonl'), pendingQueue)
    writeFileSync(h.path, pendingTranscript)
    writeFileSync(join(h.root, 'server.log'), pendingLog)
    const start = shell.indexOf('        real_wait_idle "${REAL_KEY}"\n')
    const end = shell.indexOf('        if [[ "${FIXTURE}"', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const script = [
      'set -eu', `REAL_KEY=${h.key}`, 'AI_CRITERION=20', 'n=1', `EXPECTED=${q(h.root)}`,
      'REAL_RECEIPTS=receipts', 'SCENARIO_SLACK_RECORD="$HOME/posts.jsonl"',
      `case_assert() { [[ "$1" == posts ]] || return 1; shift; ${q(process.execPath)} "$HOME/posts-driver.ts" "$@" || return $?; echo posts-passed; }`,
      `SCENARIO_AD_SHIM_LOG=${q(h.shimLog)}`, 'REAL_DELIVERY_WAIT_S=3', 'REAL_DELIVERY_MAX_WAIT_S=5', 'SCENARIO_POLL_S=1', 'clock=0',
      '_scenario_check_timeout() { :; }', '_scenario_now_ms() { echo "$clock"; }',
      'fail() { echo "$*" >&2; exit 1; }', '_real_delivery_diagnostic() { echo diagnostic; }',
      'real_wait_idle() { :; }', declaration(wait, 'real_wait_delivery'), declaration(shell, 'ai_readback'),
      'REAL_AGENT_AC20_DIAGNOSTICS=decision21c', 'AC20_DIAGNOSTIC_HELPER=diagnostic', 'AC20_DIAGNOSTIC_DIR=owned',
      declaration(diagnosticShell, 'real_ac20_diagnostic_readback'),
      // The ready audit can succeed on an older snapshot. The actual record
      // CLI sees the newer reminder on every attempt, including after retry.
      `bun() { if [[ "$1" == receipts ]]; then [[ "$2" != progress ]] || echo 1; elif [[ "$1" == diagnostic ]]; then [[ "$2" == wait && "$4" == 0 ]] || return 2; echo completion-proven; else local status=0; ${q(process.execPath)} "$@" || status=$?; echo "record-exit:$status" >&2; return "$status"; fi; }`,
      `sleep() { clock=$((clock+1000)); ${outcome === 'never delivers' ? ':' : `cp "$HOME/settled-log" "$HOME/server.log"; cp "$HOME/settled-queue" "$HOME/queue/${h.key}.jsonl"; cp "$HOME/settled-transcript" ${q(h.path)}`}; }`,
      caller === 'diagnostic' ? 'real_ac20_diagnostic_readback "$EXPECTED/1.json" 1' : shell.slice(start, end), 'echo record-complete',
    ].join('\n')
    const scriptPath = join(h.root, 'ai-scenario.sh')
    writeFileSync(scriptPath, script)
    const result = spawnSync('/bin/bash', [scriptPath], {
      env: hostSafeChildEnv(h.root, { tools: ['cp', 'jq'], extras: { SLACK_STATE_DIR: h.root, REAL_AGENT_MODEL_PIN: e.model } }),
      encoding: 'utf8', timeout: 3500,
    })
    expect(result.error).toBeUndefined()
    expect(result.stderr).toContain('no valid message-delivered timestamp')
    expect(result.stderr).toContain('record-exit:75')
    if (caller === 'diagnostic') expect(result.stdout.match(/completion-proven/g)).toHaveLength(1)
    expect(result.stdout.includes('posts-passed')).toBe(caller !== 'diagnostic' && outcome === 'settles')
    if (outcome === 'settles') {
      expect(result.status).toBe(0)
      expect(result.stderr).toContain('record-exit:0')
      expect(result.stdout).toContain('record-complete')
    } else {
      expect(result.status).toBe(1)
      expect(result.stdout).not.toContain('record-complete')
      if (outcome === 'wrong readback') {
        expect(result.stderr).toContain('AI read-back field differs')
        expect(result.stderr.match(/record-exit:75/g)).toHaveLength(1)
        expect(result.stderr.match(/record-exit:1\n/g)).toHaveLength(1)
        expect(result.stderr).not.toContain('watchdog')
      }
      else expect(result.stderr).toContain('no-progress watchdog')
    }
  })

const missingReceipt = 'AI readback has missing/ambiguous own receipt'
test.each([
  ['foreign request', (h) => { h.journal[3].receipt.uuid = 'foreign' }, missingReceipt],
  ['foreign AD session', (h) => { h.journal[3].ad.session_id = 'foreign' }, missingReceipt],
  ['refused intent', (h) => { h.journal.push({ kind: 'refused', seq: 1, attempt: 1, at: h.taken }) }, missingReceipt],
  ['late intent', (h) => { h.journal[2].at = h.taken + 1 }, missingReceipt],
  ['intent before acceptance', (h) => { h.journal[2].at = h.journal[0].received_at - 1 }, missingReceipt],
  ['untimed intent', (h) => { h.journal[2].at = null }, missingReceipt],
  ['text mismatch', (h) => { h.journal[1].parts[0] += ' ' }, missingReceipt],
  ['take before acceptance', (h) => { h.rows[1].timestamp = h.journal[0].received_at - 1 }, missingReceipt],
  ['duplicate take', (h) => { h.rows.splice(2, 0, { ...h.rows[1], uuid: 'duplicate' }) }, missingReceipt],
  ['sidechain take', (h) => { h.rows[1].isSidechain = true }, missingReceipt],
  ['meta take', (h) => { h.rows[1].isMeta = true }, missingReceipt],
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

function coveredMultipart(sendMode: CoveredSendMode = 'steer_turn') {
  const h = coveredReadback(sendMode)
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
    // Secondary copies fall after the next item's acceptance; an identical
    // copy inside the canonical selection window is ambiguous under D-prime.
    h.journal.push({ kind: 'accepted', seq: 2, received_at: h.taken + 250 })
    const copy = { ...take, uuid: 'late-copy', timestamp: h.taken + 300 }
    const response = { ...ack, uuid: 'copy-response', parentUuid: copy.uuid, timestamp: h.taken + 310,
      message: { ...ack.message, id: 'copy-message', content: [{ type: 'text', text: '{"status":"received"}' }] } }
    h.rows.push(copy, response)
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


type CoveredFixture = ReturnType<typeof coveredReadback> | ReturnType<typeof coveredMultipart>
describe.each(['wait_turn', 'steer_turn'] as const)('D-prime %s send mode with FileChanged wake-route persistence', sendMode => {
  function modeFixture(multipart = false) {
    const h = multipart ? coveredMultipart(sendMode) : coveredReadback(sendMode)
    if (sendMode === 'steer_turn') {
      // Native persistence order follows the existing previous-turn fixture:
      // the previous completion line precedes this wake, but its clock is later.
      // Steer mode here covers idle/fallback wake persistence with clock
      // overlap, not working-turn PostToolBatch steering.
      const takes = h.rows.filter(r => r.origin?.kind === 'task-notification')
      for (const take of takes.slice(1)) {
        h.rows.find(r => r.uuid === take.parentUuid).timestamp = take.timestamp + 5
      }
      const take = takes[0], end = h.rows.at(-1)
      h.previousRows.push({ ...take, uuid: 'previous', timestamp: take.timestamp - 100,
        message: { role: 'user', content: take.message.content.replace(h.journal.find(r => r.kind === 'fixed').parts[0], 'previous input') } },
      { ...end, uuid: 'previous-end', parentUuid: 'previous', timestamp: take.timestamp + 5,
        message: { ...end.message, content: [{ type: 'text', text: '{"status":"received"}' }] } })
    }
    return h
  }
  function readEvidence(h: CoveredFixture) {
    const e = h.evidence(), sends = receiptEvidence.shimSends(receiptEvidence.readShimLog(h.shimLog))
    expect(sends).toHaveLength(h.journal.filter(r => r.kind === 'submitted').length)
    for (const send of sends) expect(send.words[send.words.indexOf('--send-mode') + 1]).toBe(sendMode)
    if (sendMode === 'steer_turn') {
      const native = readTranscripts([h.path], h.adapters)
      const receipts = h.rows.filter(r => r.uuid === 'take' || /^part-[1-9][0-9]*$/.test(r.uuid))
      for (const [index, receipt] of receipts.entries()) {
        const take = native.find(r => r.value.uuid === receipt.uuid)!
        const previousEnd = native.find(r => r.value.uuid === (index ? receipt.parentUuid : 'previous-end'))!
        expect(take.at).toBeLessThan(previousEnd.at)
        expect(previousEnd.value.message.stop_reason).toBe('end_turn')
      }
    }
    return e
  }

  // D-prime replays the measured relative clocks on existing native fixtures;
  // it does not introduce a guessed 2.1.339 transcript shape.
  test.each([[159, '2.1.296 AC91'], [3, '2.1.339 AC15']] as const)(
    'D-prime accepts a take-in %s ms after delivered (%s)', (delay, measured) => {
      const h = modeFixture(measured.endsWith('AC15'))
      const take = h.rows.filter(r => r.origin?.kind === 'task-notification').at(-1)!
      const delivered = h.journal.filter(r => r.kind === 'delivered').at(-1)!
      delivered.at = take.timestamp - delay
      expect(take.timestamp - delivered.at).toBe(delay)
      const e = readEvidence(h)
      expect(auditReceipts({ stateDir: h.root, key: h.key, shimLog: h.shimLog, transcripts: [h.path], expectedCount: 1 }, e.own, h.adapters))
        .toMatchObject({ items: 1, duplicates: 0 })
      expect(completedAIReadback(e)).toMatchObject({ receipt_uuid: take.uuid, part: delivered.part })
    })

  test.each([
    ['delivery before its submitted intent', (h) => { h.journal[3].at = h.journal[2].at - 1 }],
    ...(['other request', 'other instance', 'refused', 'before acceptance'] as const).map(kind => [
      `delivery cannot borrow chronology from an earlier ${kind} intent`, (h: CoveredFixture) => {
        const earlier = { ...h.journal[2], attempt: 2, at: h.journal[0].received_at + 1 }
        h.journal[3].at = h.journal[2].at - 1
        if (kind === 'other request') earlier.delivery_request_id = 'unrelated-request'
        if (kind === 'other instance') earlier.instance_id = 'cscb_another'
        if (kind === 'refused') h.journal.push({ kind: 'refused', seq: 1, attempt: 2, at: earlier.at })
        if (kind === 'before acceptance') earlier.at = h.journal[0].received_at - 1
        h.journal.push(earlier)
      },
    ] as [string, (h: CoveredFixture) => void]),
    ['delivery uuid', (h) => { h.journal[3].receipt.uuid = 'another-request' }],
    ['AD session', (h) => { h.journal[3].ad.session_id = 'another-session' }],
    ['native session', (h) => { h.rows[1].sessionId = 'another-session' }],
    ['wrong text', (h) => { h.rows[1].message.content = h.rows[1].message.content.replace(h.text, 'wrong input') }],
    ['non-unique text', (h) => { h.rows.splice(2, 0, { ...h.rows[1], uuid: 'second-matching-take' }) }],
    ['post-delivery non-unique text', (h) => {
      h.rows.push({ ...h.rows[1], uuid: 'later-matching-take', timestamp: h.taken + 10 })
    }],
    ['before acceptance', (h) => {
      h.rows[1].timestamp = h.journal[0].received_at - 1
      h.journal[2].at = h.rows[1].timestamp - 1
    }],
  ] satisfies [string, (h: CoveredFixture) => void][])('D-prime rejects %s despite the accepted delivery race', (_name, mutate) => {
    const h = modeFixture()
    h.journal[3].at = h.taken - 159
    expect(completedAIReadback(readEvidence(h)).receipt_uuid).toBe('take')
    mutate(h)
    expect(() => completedAIReadback(readEvidence(h))).toThrow(missingReceipt)
  })

  test.each(['ordinary', 'reminder', 'compacted'])(
    'D-prime uses the next same-key %s item acceptance as an exclusive bound', kind => {
      const h = modeFixture()
      const next: any = { kind: 'accepted', seq: 2, source: 'slack', channel: 'another-channel', received_at: h.taken + 1 }
      if (kind === 'reminder') next.reminder_for = 1
      if (kind === 'compacted') next.compact = 'key'
      h.journal.push(next)
      expect(completedAIReadback(readEvidence(h)).receipt_uuid).toBe('take')
      for (const received of [h.taken, h.taken - 1]) {
        next.received_at = received
        expect(() => completedAIReadback(readEvidence(h))).toThrow(missingReceipt)
      }
    })

  test('D-prime uses the next item by queue sequence, including unordered historical journal rows', () => {
    const h = modeFixture()
    h.journal.push({ kind: 'accepted', seq: 3, received_at: h.taken + 1000 },
      { kind: 'accepted', seq: 2, received_at: h.taken },
      { kind: 'fixed', seq: 2, at: h.taken + 1000 })
    expect(() => completedAIReadback(readEvidence(h))).toThrow(missingReceipt)
  })

  test.each([MIN_CLAUDE_CODE_VERSION, LIVE_CLAUDE_CODE_VERSION])('D-prime preserves receipt identity and the exclusive next acceptance on %s', version => {
    const h = modeFixture()
    h.rows[1].version = version
    if (version === MIN_CLAUDE_CODE_VERSION) h.rows[1].origin = { kind: 'task-notification' }
    h.journal[3].at = h.taken - 159
    expect(completedAIReadback(readEvidence(h)).receipt_uuid).toBe('take')
    h.journal.push({ kind: 'accepted', seq: 2, received_at: h.taken })
    expect(() => completedAIReadback(readEvidence(h))).toThrow(missingReceipt)
  })

  test('D-prime has no elapsed-time tolerance when there is no next item', () => {
    const h = modeFixture(), elapsed = 60_000
    for (const row of [...h.rows, ...h.previousRows]) if (typeof row.timestamp === 'number') row.timestamp += elapsed
    expect(completedAIReadback(readEvidence(h)).receipt_uuid).toBe('take')
  })

  test.each([undefined, NaN])('D-prime rejects a next acceptance with no usable timestamp: %s', received_at => {
    const h = modeFixture()
    h.journal.push({ kind: 'accepted', seq: 2, received_at })
    expect(() => completedAIReadback(readEvidence(h))).toThrow(missingReceipt)
  })

  test.each(['equal', 'earlier live attempt'] as const)('D-prime permits completion at/after an eligible submission: %s', kind => {
    const h = modeFixture()
    h.journal[3].at = h.journal[2].at
    if (kind === 'earlier live attempt') {
      h.journal[3].at--
      h.journal.push({ ...h.journal[2], attempt: 2, at: h.journal[0].received_at + 1 })
    }
    expect(completedAIReadback(readEvidence(h)).receipt_uuid).toBe('take')
  })

})


// Same conversion as postToolBatchTake in tests/transcript-receipts.test.ts:
// reuse the merged parser fixture, with native identity and ancestry untouched.
function postToolBatchReadback(multipart = false) {
  const h = multipart ? coveredMultipart('steer_turn') : coveredReadback('steer_turn')
  for (const [index, take] of h.rows.entries()) {
    if (take.origin?.kind !== 'task-notification') continue
    const { message, origin, ...identity } = take
    h.rows[index] = { ...identity, type: 'attachment', isSidechain: false, attachment: {
      type: 'hook_additional_context', content: [message.content.slice(receiptEvidence.claudeWakePrefix.length, -receiptEvidence.claudeWakeSuffix.length)],
      hookName: 'PostToolBatch', hookEvent: 'PostToolBatch', toolUseID: 'fixture-tool', accountMemoryBatch: [],
    } }
  }
  return h
}

test.each([false, true])('PostToolBatch composes the shared audit, D-prime and completed AI readback: multipart=%s', multipart => {
  const h = postToolBatchReadback(multipart), e = h.evidence(), takes = receiptTakes(e.own)
  expect(auditReceipts({ stateDir: h.root, key: h.key, shimLog: h.shimLog, transcripts: [h.path], expectedCount: 1 }, e.own, h.adapters))
    .toMatchObject({ items: 1, duplicates: 0 })
  for (const take of takes) {
    const delivered = h.journal.find(r => r.kind === 'delivered' && r.part === (multipart ? Number(take.value.uuid.slice(5)) : 1))
    const text = h.journal.find(r => r.kind === 'fixed').parts[delivered.part - 1]
    expect(readbackOracle.coveredOwnReceipt(h.journal, h.key, delivered, take, text, h.journal[0].received_at)).toBe(true)
  }
  expect(completedAIReadback(e)).toMatchObject({ seq: 1, part: multipart ? 3 : 1, receipt_uuid: multipart ? 'part-3' : 'take', actual_model: e.model })
  const views = readbackOracle.coveredTakeInView(e.own)
  for (const take of takes) {
    const raw = e.own.find(entry => entry.path === take.path && entry.offset === take.offset)!
    const view = views.find(entry => entry.path === take.path && entry.offset === take.offset)!
    expect(raw.value).not.toHaveProperty('message')
    expect(view.value).toBe(raw.value)
    expect(view).toMatchObject({ path: raw.path, offset: raw.offset, at: raw.at, uuid: raw.value.uuid, kind: 'take-in', text: raw.value.attachment.content[0] })
    expect(readbackOracle.nativeTakeIn(view, e.adapters)).toBe(true)
    expect(raw.value.type).toBe('attachment')
  }
})


test.each([
  ['refused intent', h => { h.journal.push({ kind: 'refused', seq: 1, attempt: 1, at: h.taken }) }, missingReceipt],
  ['missing intent', h => { h.journal.splice(h.journal.findIndex(r => r.kind === 'submitted'), 1) }, missingReceipt],
  ['text mismatch', h => { h.rows[1].attachment.content[0] += ' ' }, missingReceipt],
  ['delivery uuid mismatch', h => { h.journal[3].receipt.uuid = 'another-request' }, missingReceipt],
  ['AD session mismatch', h => { h.journal[3].ad.session_id = 'foreign' }, missingReceipt],
  ['native session mismatch', h => { h.rows[1].sessionId = 'foreign' }, missingReceipt],
  ['native uuid breaks ancestry', h => { h.rows[1].uuid = 'another-native-uuid' }, 'AI readback has invalid native assistant response'],
  ['meta receipt', h => { h.rows[1].isMeta = true }, missingReceipt],
  ['unrecognized hook event', h => { h.rows[1].attachment.hookEvent = 'PostToolUse' }, missingReceipt],
  ['unrecognized hook name', h => { h.rows[1].attachment.hookName = 'Stop' }, missingReceipt],
  ['unrecognized attachment', h => { h.rows[1].attachment.type = 'queued_command' }, missingReceipt],
  ['multiple context strings', h => { h.rows[1].attachment.content.push(h.rows[1].attachment.content[0]) }, missingReceipt],
  ['before acceptance', h => { h.rows[1].timestamp = h.journal[0].received_at - 1; h.journal[2].at = h.rows[1].timestamp - 1 }, missingReceipt],
  ['at next acceptance', h => { h.journal.push({ kind: 'accepted', seq: 2, received_at: h.taken }) }, missingReceipt],
  ['after next acceptance', h => { h.journal.push({ kind: 'accepted', seq: 2, received_at: h.taken - 1 }) }, missingReceipt],
  ['completion before submission', h => { h.journal[3].at = h.journal[2].at - 1 }, missingReceipt],
] satisfies [string, (h: ReturnType<typeof postToolBatchReadback>) => void, string][])('PostToolBatch completed readback rejects %s', (_name, mutate, reason) => {
  const h = postToolBatchReadback()
  expect(completedAIReadback(h.evidence()).receipt_uuid).toBe('take')
  mutate(h)
  expect(() => completedAIReadback(h.evidence())).toThrow(reason)
})

test.each(['action', 'earlier text', 'final request'])('PostToolBatch AC15 retains every-part exchange and binding checks: %s', fault => {
  const h = postToolBatchReadback(true)
  expect(completedAIReadback(h.evidence()).receipt_uuid).toBe('part-3')
  if (fault === 'action') h.rows[2].message.content.push({ type: 'tool_use', name: 'Write', id: 'forbidden', input: {} })
  if (fault === 'earlier text') h.rows[1].attachment.content[0] += ' '
  if (fault === 'final request') h.journal.find(r => r.kind === 'delivered' && r.part === 3).receipt.uuid = 'other-request'
  expect(() => completedAIReadback(h.evidence())).toThrow(fault === 'action' ? 'non-reply tool action observed' : missingReceipt)
})

test('an unrecognized attachment cannot acquire the protected covered take-in marker', () => {
  const h = postToolBatchReadback()
  h.rows[1].attachment.hookEvent = 'PostToolUse'
  const e = h.evidence(), views = readbackOracle.coveredTakeInView(e.own)
  const raw = e.own.find(entry => entry.value.uuid === 'take')!, view = views.find(entry => entry.value.uuid === 'take')!
  expect(view).toBe(raw)
  expect(readbackOracle.nativeTakeIn(view, e.adapters)).toBe(false)
  expect(receiptTakes(e.own)).toEqual([])
})


test.each([false, true])('previous PostToolBatch receipts retain the native setup time floor: stale=%s', stale => {
  const h = postToolBatchReadback(), take = h.rows[1]
  const previous = { ...take, uuid: 'previous-post', timestamp: h.taken - 100,
    attachment: { ...take.attachment, content: [take.attachment.content[0].replace(h.text, 'previous input')] } }
  const previousEnd = { ...h.rows.at(-1), uuid: 'previous-post-end', parentUuid: previous.uuid, timestamp: h.taken + 5,
    message: { ...h.rows.at(-1).message, content: [{ type: 'text', text: '{"status":"received"}' }] } }
  h.rows.splice(1, 0, previous, previousEnd)
  h.rows.splice(4, 0, { type: 'attachment', uuid: 'post-setup', parentUuid: take.uuid, sessionId: take.sessionId,
    timestamp: h.taken + (stale ? 1 : 6), attachment: { type: 'environment' } })
  h.rows.find(r => r.uuid === 'reply').parentUuid = 'post-setup'
  if (stale) expect(() => completedAIReadback(h.evidence())).toThrow('AI readback has invalid native assistant response')
  else expect(completedAIReadback(h.evidence()).receipt_uuid).toBe('take')
})
