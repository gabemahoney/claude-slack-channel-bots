/** exact, offset-bounded, uncredited transcript evidence. */
import { CLAUDE_PROFILE, CODEX_PROFILE, agentProfileFor, type AgentProfile, type SupportedAgent } from '../src/agent-profiles.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { QueueItem, SentRecord } from '../src/delivery-queue.ts'
import { createDeliveryReceiptReader, createQueueDeliveryReceiptReader, deliveryTranscriptPath, receiptTextMatches, type DeliveryTranscriptRow } from '../src/delivery-receipt.ts'
import { buildWrapper, type TagMessage } from '../src/tag-wrapper.ts'
import { profileReceiptAdapters, deliveryFailureEvidence, readTranscripts } from './integration/fixtures/transcript-receipts.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, writtenFile } from './test-helpers/credentials.ts'
import { injectedInput, makeQueue, fixedRecord, sentRecord, refusedRecord, deliveredRecord, noticedRecord } from './test-helpers/delivery-queue.ts'
import { partialReceiptText, partialReceiptSuffix } from './test-helpers/partial-receipt.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { appendTranscript, codexPromptEntry, pastedText, promptEntry, queuedCommandEntry, queueOperationEntry, toolResultEntry, transcriptJsonl, writeTranscript, type TranscriptEntry } from './test-helpers/working-row-panes.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
async function fixture(agent: SupportedAgent = 'claude', text = 'one\ntwo', now?: () => number, parts = [text]) {
  const root = fs.mkdtempSync(join(tmpdir(), 'delivery-receipt-')), path = join(root, 'current.jsonl')
  const queue = await makeQueue(root, { now })
  cleanups.push(async () => { await queue.stop(); fs.rmSync(root, { recursive: true, force: true }) })
  fs.writeFileSync(path, '')
  const reader = createDeliveryReceiptReader()
  let seq = 0
  async function accept() {
    const result = await queue.accept('alpha', injectedInput({ text }))
    if (result.status === 'failed') throw new Error('fixture acceptance failed')
    seq = result.seq
    await queue.append('alpha', fixedRecord(seq, parts))
    return seq
  }
  await accept()
  const item = (): QueueItem => queue.items('alpha').find(i => i.accepted.seq === seq)!
  const row = { jsonl_path: path, transcript_status: 'present' as NonNullable<DeliveryTranscriptRow['transcript_status']>, session_id: 'current', cwd: root }
  async function send(offset = fs.statSync(path).size, sendPath = path) {
    const record: SentRecord = sentRecord(seq, item().nextAttempt, 'text', { session_id: row.session_id, transcript_path: sendPath, transcript_size: offset })
    await queue.append('alpha', record)
    return record
  }
  const read = () => reader.read(agentProfileFor(agent).deliveryTranscript, row, item(), 1, queue.items('alpha'))
  return { root, path, queue, row, reader, item, accept, send, read, text, append: (...entries: TranscriptEntry[]) => appendTranscript(path, entries) }
}

describe('real delivery timeout evidence (synthetic, no native launch)', () => {
  const adapters = profileReceiptAdapters(CLAUDE_PROFILE.deliveryTranscript, receiptTextMatches)
  test('delivery failure retains bounded exact own receipt evidence and AD state without private fields', async () => {
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'deliverydiagnostic'), h = await fixture('claude', secret)
    fs.writeFileSync(join(h.root, 'server.log'), '')
    fs.writeFileSync(join(h.root, 'shim.log'), '')
    const options = { stateDir: h.root, key: 'alpha', shimLog: join(h.root, 'shim.log'), transcripts: [h.path], expectedCount: 1 }
    const unsent = deliveryFailureEvidence(options, [], adapters, { state: 'waiting', credentials: secret, pane: secret })
    expect(unsent).toMatchObject({ reason: 'missing-receive-log', accepted: 1, open: 1, head: { seq: 1, part: 1, attempts: 0, exactReceipts: 0 }, rowState: 'waiting' })
    for (let n = 0; n < 12; n++) await h.send()
    h.append({ ...promptEntry(secret), sessionId: 'current', timestamp: new Date(h.item().accepted.received_at + 1).toISOString() })
    const entries = readTranscripts([h.path], adapters)
    const evidence = deliveryFailureEvidence(options, entries, adapters, { state: secret })
    expect(evidence.head).toMatchObject({ attempts: 12, exactReceipts: 1 })
    expect(evidence.head!.recentAttempts).toHaveLength(8)
    expect(evidence.rowState).toBe('unreadable')
    expect(JSON.stringify(evidence).length).toBeLessThan(3000)
    expect(JSON.stringify(evidence)).not.toContain(secret)
    expect(JSON.stringify(evidence)).not.toContain(h.path)
    expect(evidence).not.toHaveProperty('screen')
    assertNoLeak(evidence)
    const foreign = deliveryFailureEvidence(options, [{ ...entries[0]!, path: join(h.root, 'foreign.jsonl') }], adapters)
    expect(foreign.head!.exactReceipts).toBe(0)
  })
  test('damaged diagnostic evidence reports unavailability without echoing parser input', async () => {
    const h = await fixture(), secret = fakeToken(BOT_TOKEN_PREFIX, 'brokenjournal')
    fs.writeFileSync(join(h.root, 'queue/alpha.jsonl'), secret)
    const evidence = deliveryFailureEvidence({ stateDir: h.root, key: 'alpha', shimLog: '', transcripts: [] }, [], adapters)
    expect(evidence).toMatchObject({ reason: 'audit-unavailable', journalReadable: false, sessionEvidenceReadable: false, head: null })
    assertNoLeak(evidence)
    expect(JSON.stringify(evidence)).not.toContain(secret)
  })
  test.each(['own', 'absent', 'foreign-persona', 'foreign-instance', 'foreign-session', 'foreign-directory'] as const)(
    'pathless send accepts only independently observed AD transcript ownership: %s', async binding => {
      const h = await fixture()
      await h.send(0, '')
      h.append({ ...promptEntry(h.text), sessionId: 'current', timestamp: new Date(h.item().accepted.received_at + 1).toISOString() })
      // A delivered record alone must never establish ownership of its path.
      await h.queue.append('alpha', deliveredRecord(1, h.item().accepted.received_at + 2, { receipt: { path: h.path, uuid: 'receipt' } }))
      const reference = { key: 'alpha', instance_id: 'cscb_alpha', session_id: 'current', jsonl_path: h.path, at: 1500 }
      if (binding === 'foreign-persona') reference.key = 'beta'
      if (binding === 'foreign-instance') reference.instance_id = 'cscb_beta'
      if (binding === 'foreign-session') reference.session_id = 'other'
      if (binding === 'foreign-directory') reference.jsonl_path = join(h.root, 'foreign', 'current.jsonl')
      fs.writeFileSync(join(h.root, 'server.log'), binding === 'absent' ? '' : '[slack] delivery-transcript-reference: ' + JSON.stringify(reference) + '\n')
      fs.writeFileSync(join(h.root, 'shim.log'), '')
      const evidence = deliveryFailureEvidence({ stateDir: h.root, key: 'alpha', shimLog: join(h.root, 'shim.log'), transcripts: [h.path] }, readTranscripts([h.path], adapters), adapters)
      expect(evidence.sessionEntries).toBe(binding === 'own' ? 1 : 0)
    })
  test.each(['waiting', 'working', 'pending', 'ended', 'unknown'])('real readiness follows AD state %s without reading a pane', state => {
    const root = fs.mkdtempSync(join(tmpdir(), 'ad-waiting-control-'))
    try {
      const source = fs.readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
      const waiting = source.match(/^_real_waiting\(\) \{[\s\S]*?^\}/m)![0]
      const script = ['set -euo pipefail', 'real_instance() { echo own-row; }',
        `real_ad() { [[ "$*" == "status --instance-id own-row" ]] || return 9; printf '{"state":"%s","pane":"ignored"}\\n' "$STATE"; }`,
        'real_pane() { echo forbidden-pane-read; exit 9; }', waiting, '_real_waiting alpha'].join('\n')
      const path = join(root, 'control.sh'); fs.writeFileSync(path, script)
      const child = spawnSync('bash', [path], { env: hostSafeChildEnv(root, { tools: ['bash', 'jq'], extras: { STATE: state } }), encoding: 'utf8', timeout: 5000 })
      expect(child.error).toBeUndefined(); expect(child.stderr).toBe(''); expect(child.stdout).toBe('')
      expect(child.status).toBe(state === 'waiting' ? 0 : 1)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
  test.each([
    ['old waiting row', { session_id: 'old-session' }, false],
    ['old working row', { state: 'working', session_id: 'old-session' }, false],
    ['new pending row', { state: 'pending' }, false],
    ['new ended row', { state: 'ended' }, false],
    ['unbound row', { session_id: '' }, false],
    ['missing session', { session_id: null }, false],
    ['foreign row', { instance_id: 'neighbour-row' }, false],
    ['untagged row', { labels: {} }, false],
    ['new waiting session', {}, true],
    ['new working session', { state: 'working' }, true],
  ] as const)('replacement launch rejects historical connection plus %s', (_label, patch, ready) => {
    const root = fs.mkdtempSync(join(tmpdir(), 'replacement-launch-control-'))
    try {
      const source = fs.readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
      const connected = source.match(/^_real_connected\(\) \{[\s\S]*?^\}/m)![0]
      fs.writeFileSync(join(root, 'server.log'), '[historical] Session connected: persona "alpha" (key=alpha)\n')
      const row = { instance_id: 'own-row', state: 'waiting', session_id: 'new-session', labels: { tag_prompt: '1' }, ...patch }
      const script = ['set -euo pipefail', 'SLACK_STATE_DIR="$HOME"', 'real_instance() { echo own-row; }',
        'real_ad() { case "$*" in "status --instance-id own-row") echo \'{"state":"waiting"}\';; "get --instance-id own-row") printf "%s\\n" "$ROW";; *) exit 9;; esac; }',
        connected, '_real_connected alpha old-session'].join('\n')
      const path = join(root, 'control.sh'); fs.writeFileSync(path, script)
      const child = spawnSync('bash', [path], { env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'grep', 'tail'], extras: { ROW: JSON.stringify(row) } }), encoding: 'utf8', timeout: 5000 })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
      expect(child.stderr).toBe(''); expect(child.stdout).toBe('')
      expect(child.status).toBe(ready ? 0 : 1)
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
  test('replacement launch waits through the old live row and new pending row before AD binds a new session', () => {
    const root = fs.mkdtempSync(join(tmpdir(), 'replacement-sequence-control-'))
    try {
      const source = fs.readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
      const extract = (name: string) => source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]
      fs.writeFileSync(join(root, 'server.log'), '[historical] Session connected: persona "alpha" (key=alpha)\n')
      const script = ['set -euo pipefail', 'SLACK_STATE_DIR="$HOME"', 'REAL_LAUNCH_WAIT_S=300', 'real_instance() { echo own-row; }',
        'real_ad() { case "$*" in "status --instance-id own-row") printf \'{"state":"%s"}\\n\' "$ROW_STATE";; "get --instance-id own-row") printf \'{"instance_id":"own-row","state":"%s","session_id":"%s","labels":{"tag_prompt":"1"}}\\n\' "$ROW_STATE" "$ROW_SESSION";; *) exit 9;; esac; }',
        // No time passes: each explicit AD answer advances the actual predicate.
        'wait_until() { [[ "$1" == 300 ]]; shift 2; [[ "$*" == "_real_connected alpha old-session 0" ]]; ROW_STATE=waiting; ROW_SESSION=old-session; if "$@"; then exit 10; fi; echo old-rejected; ROW_STATE=pending; ROW_SESSION=""; if "$@"; then exit 11; fi; echo pending-rejected; ROW_STATE=waiting; ROW_SESSION=new-session; "$@"; echo new-bound; }',
        'real_wait_idle() { [[ "$*" == "alpha 300" ]]; echo ad-waiting; }', extract('_real_connected'), extract('real_wait_launch'),
        'real_wait_launch alpha old-session'].join('\n')
      const path = join(root, 'control.sh'); fs.writeFileSync(path, script)
      const child = spawnSync('bash', [path], { env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'grep', 'tail'] }), encoding: 'utf8', timeout: 5000 })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
      expect(child.stderr).toBe(''); expect(child.stdout).toBe('old-rejected\npending-rejected\nnew-bound\nad-waiting\n')
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['success', 'failure', 'diagnostic-failure'].flatMap(mode => [[mode, 'HOME'], [mode, 'REAL_PROJECTS_alpha']]))('%s with the %s transcript root preserves polling arguments, original failure and cleanup order', (mode, projects) => {
    const root = fs.mkdtempSync(join(tmpdir(), 'delivery-wait-control-'))
    try {
      const source = fs.readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
      const wait = source.match(/^real_wait_delivery\(\) \{[\s\S]*?^\}/m)![0]
      const own = projects === 'REAL_PROJECTS_alpha' ? ['REAL_PROJECTS_alpha=/scenario/claude-config/alpha/projects', 'REAL_PROJECTS_beta=/scenario/claude-config/beta/projects'] : []
      const script = ['set -euo pipefail', 'REAL_DELIVERY_WAIT_S=180', 'REAL_DELIVERY_MAX_WAIT_S=1800', 'CLOCK_MS=0', 'SCENARIO_POLL_S=1', '_scenario_now_ms() { echo "$CLOCK_MS"; }', 'sleep() { CLOCK_MS=$((CLOCK_MS+180000)); }', 'REAL_RECEIPTS=receipts', 'SLACK_STATE_DIR=state', 'SCENARIO_AD_SHIM_LOG=shim', ...own,
        'fail() { echo "FAIL: $*"; exit 17; }', '_scenario_check_timeout() { [[ "$1" == 180 || "$1" == 1800 ]]; }',
        'bun() { if [[ "$2" == progress ]]; then echo 0; return; fi; if ((CLOCK_MS == 0)); then printf "poll:%s:%s:%s:%s:%s:%s:%s:%s\\n" "$1" "$2" "$3" "$4" "$5" "$6" "$7" "$8"; fi; [[ "$MODE" == success ]]; }',
        '_real_delivery_diagnostic() { echo "evidence-before-cleanup:$*"; [[ "$MODE" != diagnostic-failure ]]; }',
        'trap \'echo cleanup\' EXIT', wait, 'real_wait_delivery alpha 13 no-retype', 'echo success'].join('\n')
      const path = join(root, 'control.sh'); fs.writeFileSync(path, script)
      const child = spawnSync('bash', [path], { env: hostSafeChildEnv(root, { tools: ['bash'], extras: { MODE: mode } }), encoding: 'utf8', timeout: 5000 })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.stderr).toBe('')
      const lines = child.stdout.trim().split('\n')
      const transcripts = own.length ? '/scenario/claude-config/alpha/projects' : join(root, '.claude/projects')
      expect(lines[0]).toBe(`poll:receipts:ready:state:alpha:shim:${transcripts}:13:no-retype`)
      if (mode === 'success') { expect(child.status).toBe(0); expect(lines.slice(1)).toEqual(['success', 'cleanup']) }
      else {
        expect(child.status).toBe(17)
        expect(lines[1]).toBe('evidence-before-cleanup:alpha 13 no-retype')
        expect(lines.slice(-2)).toEqual(['FAIL: real persona alpha has open/unconfirmed deliveries (no-progress watchdog; receipts=0; idle bound=180s; overall bound=1800s)', 'cleanup'])
        expect(lines.includes('recorded: delivery diagnostic unavailable')).toBe(mode === 'diagnostic-failure')
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['readable', 'unreadable', 'formatter-failure'])('%s diagnostic captures the live AD row before the original FAIL', mode => {
    const root = fs.mkdtempSync(join(tmpdir(), 'delivery-diagnostic-control-'))
    try {
      const source = fs.readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
      const declarations = ['real_wait_delivery', '_real_delivery_diagnostic'].map(name => source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]).join('\n')
      const script = ['set -euo pipefail', 'SCENARIO_ROOT="$1"', 'REAL_DELIVERY_WAIT_S=180', 'REAL_DELIVERY_MAX_WAIT_S=1800', 'CLOCK_MS=0', 'SCENARIO_POLL_S=1', '_scenario_now_ms() { echo "$CLOCK_MS"; }', 'sleep() { CLOCK_MS=$((CLOCK_MS+180000)); }', 'REAL_RECEIPTS=receipts', 'SLACK_STATE_DIR=state', 'SCENARIO_AD_SHIM_LOG=shim', 'SCENARIO_FIXTURES=fixtures',
        'fail() { echo "FAIL: $*"; exit 17; }', '_scenario_check_timeout() { :; }',
        'real_instance() { echo own-row; }', 'real_ad() { [[ "$*" == "status --instance-id own-row" ]] || return 8; [[ "$MODE" != unreadable ]] || return 1; echo \'{"state":"working","private":"withheld"}\'; }',
        'bun() { if [[ "$2" == ready ]]; then return 1; fi; if [[ "$2" == progress ]]; then echo 0; return; fi; [[ -s "$SCENARIO_ROOT/real-delivery-status.json" ]] || return 9; printf "capture:%s:%s\\n" "$1" "$2"; [[ "$MODE" != formatter-failure ]]; }',
        'trap \'echo cleanup\' EXIT', declarations, 'real_wait_delivery alpha 13 no-retype'].join('\n')
      const path = join(root, 'control.sh'); fs.writeFileSync(path, script)
      const child = spawnSync('bash', [path, root], { env: hostSafeChildEnv(root, { tools: ['bash'], extras: { MODE: mode } }), encoding: 'utf8', timeout: 5000 })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(17); expect(child.stderr).toBe('')
      const lines = child.stdout.trim().split('\n')
      expect(lines.indexOf('capture:receipts:diagnostic')).toBe(0)
      expect(lines.some(line => line.startsWith('capture:fixtures/real-observations.ts:'))).toBe(true)
      expect(lines.slice(-2)).toEqual(['FAIL: real persona alpha has open/unconfirmed deliveries (no-progress watchdog; receipts=0; idle bound=180s; overall bound=1800s)', 'cleanup'])
      expect(child.stdout.includes('private')).toBe(false)
      expect(JSON.parse(fs.readFileSync(join(root, 'real-delivery-status.json'), 'utf8'))).toEqual(mode === 'unreadable' ? {} : { state: 'working', private: 'withheld' })
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
  test.each([
    ['every root reports', 'all', ['tokens: {"input":111,"output":222,"cache_read":333,"cache_creation":444}', 'duplicates: 3']],
    ['one root omits its tokens line', 'omit-tokens', ['duplicates: 3']],
    ['one root omits its duplicates line', 'omit-duplicates', ['tokens: {"input":111,"output":222,"cache_read":333,"cache_creation":444}']],
  ])('usage report over the default and per-persona transcript roots when %s', (_label, mode, expected) => {
    const root = fs.mkdtempSync(join(tmpdir(), 'usage-roots-control-'))
    try {
      const source = fs.readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
      const declarations = ['real_report', '_real_report_roots'].map(name => source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]).join('\n')
      // One report per root; beta's report is the one the mode trims.
      const report = (input: number, duplicates: number, omit = '') => [omit === 'omit-tokens' ? '' : `echo 'tokens: {"input":${input},"output":${input * 2},"cache_read":${input * 3},"cache_creation":${input * 4}}'`,
        omit === 'omit-duplicates' ? '' : `echo 'duplicates: ${duplicates}'`, "echo 'receipts: unrelated'"].filter(Boolean).join('; ')
      const script = ['set -euo pipefail', 'SCENARIO_ROOT="$1"', 'REAL_USAGE_REPORTED=0', 'REAL_PRIOR_STATES=()', 'REAL_RECEIPTS=receipts', 'SLACK_STATE_DIR=state', 'SCENARIO_AD_SHIM_LOG=shim',
        'REAL_PROJECTS_alpha=/scenario/claude-config/alpha/projects', 'REAL_PROJECTS_beta=/scenario/claude-config/beta/projects',
        'bun() { [[ "$1 $2 $3 $4 $6" == "receipts report state shim job-arg" && $# == 6 ]] || exit 9; case "$5" in',
        `  "$HOME/.claude/projects") ${report(1, 1)};;`, `  /scenario/claude-config/alpha/projects) ${report(10, 0)};;`,
        `  /scenario/claude-config/beta/projects) ${report(100, 2, mode)};;`, '  *) exit 9;; esac; }',
        declarations, 'real_report job-arg', 'real_report job-arg'].join('\n')
      const path = join(root, 'control.sh'); fs.writeFileSync(path, script)
      const child = spawnSync('bash', [path, root], { env: hostSafeChildEnv(root, { tools: ['bash', 'python3', 'mkdir'] }), encoding: 'utf8', timeout: 5000 })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.stderr).toBe('')
      expect(child.status).toBe(0)
      expect(child.stdout.trim().split('\n')).toEqual(expected)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
})

describe('exact matching and agent schema', () => {
  test('b.88t never normalizes native rewrites or decodes typed decimal entities', () => {
    for (const [record, expected] of [['á', 'a\u0301'], ['ab', 'a\u200eb'], ['a\nb', 'a\u2029b'],
      ['a\u200eb', 'a&#8206;b'], ['a\u0300', 'a&#768;'], ['<\\pasted_content id="x">', '<pasted_content id="x">']]) {
      expect(receiptTextMatches(record!, expected!)).toBe(false)
    }
  })
  test.each([
    ['raw', 'a\nb', 'a\nb', true], ['meaningful LF', 'a\nb', 'ab', false],
    ['whole paste', pastedText('a\nb'), 'a\nb', true],
    ['mixed paste', `a\n\n${pastedText('b')}\n\nc`, 'abc', true],
    ['junction LF kept', `a\n\n${pastedText('b')}\n\nc`, 'a\nb\nc', true],
    ['two paste blocks', `a${pastedText('b', '1111')}c${pastedText('d', '2222')}`, 'abcd', true],
    ['spaces significant', ' a ', 'a', false], ['different id', '<pasted_content id="a">\nx\n</pasted_content id="b">', 'x', false],
    ['three optional LFs forbidden', `a\n\n\n${pastedText('b')}`, 'ab', false],
  ] as const)('%s', (_label, record, expected, matches) => expect(receiptTextMatches(record, expected)).toBe(matches))

  test.each([
    ['user string', promptEntry('x'), 'take-in', 'x'],
    ['other profile schema', codexPromptEntry('x'), 'other', undefined],
    ['user text blocks', { ...promptEntry(), message: { content: [{ type: 'text', text: 'a' }, { type: 'tool_result', content: 'ignored' }, { type: 'text', text: 'b' }] } }, 'take-in', 'ab'],
    ['human origin', { ...promptEntry('x'), origin: { kind: 'human' } }, 'take-in', 'x'],
    ['queued command', queuedCommandEntry('x'), 'take-in', 'x'],
    ['queued human', queuedCommandEntry('x', { attachment: { type: 'queued_command', prompt: 'x', origin: { kind: 'human' } } }), 'take-in', 'x'],
    ['sidechain', { ...promptEntry('x'), isSidechain: true }, 'other', undefined],
    ['agent origin', { ...promptEntry('x'), origin: { kind: 'agent' } }, 'other', undefined],
    ['queued nonhuman', queuedCommandEntry('x', { attachment: { type: 'queued_command', prompt: 'x', origin: { kind: 'agent' } } }), 'other', undefined],
    ['queued sidechain', queuedCommandEntry('x', { isSidechain: true }), 'other', undefined],
    ['meta', { ...promptEntry('x'), isMeta: true }, 'other', undefined],
    ['tool result', toolResultEntry(), 'take-in', undefined],
    ['enqueue never receipt', queueOperationEntry('enqueue', 'x'), 'other', undefined],
    ['background delivery never receipt', queueOperationEntry('remove', 'x', 'delivered_to_agent'), 'other', undefined],
  ] as const)('Claude %s', (_name, entry, kind, text) => {
    const actual = CLAUDE_PROFILE.deliveryTranscript.parseRecord(entry)
    expect([actual.kind, actual.text]).toEqual([kind, text])
  })
  test('Codex synthetic compatibility: user input_text blocks only', () => {
    expect(CODEX_PROFILE.deliveryTranscript.parseRecord(codexPromptEntry('x'))).toMatchObject({ kind: 'take-in', text: 'x' })
    expect(CODEX_PROFILE.deliveryTranscript.parseRecord({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a' }, { type: 'output_text', text: 'ignored' }, { type: 'input_text', text: 'b' }] } })).toMatchObject({ kind: 'take-in', text: 'ab' })
    for (const entry of [promptEntry('x'), queueOperationEntry('enqueue', 'x'), { type: 'response_item', payload: { type: 'message', role: 'assistant', content: 'x' } }]) {
      expect(CODEX_PROFILE.deliveryTranscript.parseRecord(entry).kind).toBe('other')
    }
  })
})

for (const dataset of ['codex-0.166.0', 'codex-0.179.0'] as const) describe(dataset === 'codex-0.166.0' ? 'captured Codex receipt envelopes' : 'current Codex receipt envelopes', () => {
  // qh/2n own fixture integrity/transfer verification. Replay their actual native
  // objects unchanged, partitioned by capture, never as one combined rollout.
  // Scratch-file offsets below describe reserialization, not original offsets.
  type NativeRecord = { type: string; timestamp: string; uuid?: string; payload?: {
    type: string; role: string; content: { type: string; text: string }[]; id: string
  } }
  type Capture = { script: string; trial: number; caseIndex: number | null; criterion: number | null
    records: { fixtureLine: number; input: number | null }[]
    inputBindings: { input: number; bytes: number; sha256: string }[] }
  const dir = join(import.meta.dir, 'fixtures', dataset)
  const provenance = JSON.parse(fs.readFileSync(join(dir, 'provenance.json'), 'utf8')) as { captures: Capture[] }
  const records: NativeRecord[] = fs.readFileSync(join(dir, 'receipt-records.jsonl'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line))
  const captures = provenance.captures.map((capture, index) => ({ ...capture, index }))
  const takes = (capture: Capture) => capture.records.filter(r => r.input !== null).map(ref => ({
    record: records[ref.fixtureLine - 1]!, binding: capture.inputBindings.find(b => b.input === ref.input)!,
  }))
  function capturedBaseline() {
    const capture = captures[0]
    expect(capture).toBeDefined()
    const record = takes(capture!)[0]?.record
    expect(record).toBeDefined()
    expect(typeof record!.payload?.content[0]?.text).toBe('string')
    const text = record!.payload!.content[0]!.text
    return { record: record!, text,
      withContent: (content: unknown) => ({ ...record!, payload: { ...record!.payload!, content } }),
    }
  }

  test.each(captures)(dataset === 'codex-0.166.0'
    ? 'native projection $index: $script trial $trial case $caseIndex'
    : 'native $kind first seq $firstSeq: profile, durable reader and transcript consumer', async capture => {
    const controls = capture.records.filter(r => r.input === null).map(ref => records[ref.fixtureLine - 1]!)
    for (const control of controls) expect(CODEX_PROFILE.deliveryTranscript.parseRecord(control)).toEqual({ kind: 'other' })
    for (const { record, binding } of takes(capture)) {
      // Expected input is independently bound to the captured send by digest;
      // no codexPromptEntry or flattened replacement supplies the envelope.
      const expected = record.payload!.content[0]!.text
      const expectedUuid = dataset === 'codex-0.166.0' ? undefined : record.uuid
      expect(Buffer.byteLength(expected)).toBe(binding.bytes)
      expect(createHash('sha256').update(expected).digest('hex')).toBe(binding.sha256)
      expect(CODEX_PROFILE.deliveryTranscript.parseRecord(record)).toEqual({ kind: 'take-in', text: expected, uuid: expectedUuid })
      expect(CLAUDE_PROFILE.deliveryTranscript.parseRecord(record)).toEqual({ kind: 'other' })
      const h = await fixture('codex', expected, createFakeClock().now)
      h.append(...controls)
      await h.send()
      expect(h.read().receipt).toBeUndefined()
      const offset = fs.statSync(h.path).size
      h.append(record)
      const observation = h.read()
      expect(observation).toMatchObject({ complete: true, receipt: {
        path: h.path, offset, end: fs.statSync(h.path).size, text: expected,
        kind: 'take-in', uuid: expectedUuid, at: Date.parse(record.timestamp),
      } })
      expect(observation.records).toEqual([observation.receipt!])
      const consumer = readTranscripts([h.path], profileReceiptAdapters(CODEX_PROFILE.deliveryTranscript, receiptTextMatches))
      const { end: _end, ...receipt } = observation.receipt!
      expect(consumer.filter(r => r.kind === 'take-in')).toEqual([{ ...receipt, at: Date.parse(record.timestamp), value: record }])
      await h.queue.append('alpha', deliveredRecord(1, Date.parse(record.timestamp) + 1, {
        receipt: { path: h.path, offset },
      }))
      assertNoLeak({ observation, consumer, files: writtenFile(h.root) })
    }
  })

  // All entries below are synthetic derivatives of the first captured take-in.
  // The capture contains no native assistant/tool/goal/control negatives beyond
  // session_meta; putting the exact own text in these cannot prove take-in.
  test.each<[string, (baseline: NativeRecord, text: string) => TranscriptEntry]>([
    ['assistant', baseline => ({ ...baseline, payload: { ...baseline.payload!, role: 'assistant' } })],
    ['tool', baseline => ({ ...baseline, payload: { ...baseline.payload!, role: 'tool' } })],
    ['function call', (baseline, text) => ({ ...baseline, payload: { ...baseline.payload!, type: 'function_call', arguments: text } })],
    ['event user message', (_baseline, text) => ({ type: 'event_msg', payload: { type: 'user_message', message: text } })],
    ['goal', (_baseline, text) => ({ type: 'event_msg', payload: { type: 'goal_updated', text } })],
    ['turn completed', (_baseline, text) => ({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: text } })],
    ['context', baseline => ({ ...baseline, type: 'turn_context' })],
    ['wrong top-level discriminator', baseline => ({ ...baseline, type: 'message' })],
    ['missing payload', (_baseline, text) => ({ type: 'response_item', text })],
  ])('synthetic unrelated %s cannot credit exact own text', async (_label, derive) => {
    const { record: baseline, text } = capturedBaseline()
    const record = derive(baseline, text)
    const h = await fixture('codex', text, createFakeClock().now)
    await h.send(); h.append(record)
    expect(CODEX_PROFILE.deliveryTranscript.parseRecord(record)).toEqual({ kind: 'other' })
    expect(h.read().receipt).toBeUndefined()
    h.append(baseline)
    expect(h.read().receipt?.text).toBe(text)
    assertNoLeak({ observation: h.read(), files: writtenFile(h.root) })
  })

  test.each<[string, (text: string) => unknown]>([
    ['null', () => null], ['number', () => 1], ['empty array', () => []],
    ['output_text', text => [{ type: 'output_text', text }]],
    ['non-string input_text', () => [{ type: 'input_text', text: 1 }]],
  ])('synthetic unusable content %s has no matching text', async (_label, content) => {
    const { record: baseline, text, withContent } = capturedBaseline()
    const h = await fixture('codex', text, createFakeClock().now), record = withContent(content(text))
    expect(CODEX_PROFILE.deliveryTranscript.parseRecord(record)).toEqual({ kind: 'take-in', text: undefined, uuid: undefined })
    await h.send(); h.append(record)
    expect(h.read().receipt).toBeUndefined()
    h.append(baseline)
    expect(h.read().receipt?.text).toBe(text)
  })

  test.each<[string, (text: string) => unknown]>([
    ['string', text => text],
    ['multiple blocks', text => [{ type: 'input_text', text: text.slice(0, 20) }, { type: 'input_text', text: text.slice(20) }]],
    ['mixed blocks', text => [{ type: 'input_text', text }, { type: 'output_text', text: 'ignored' }]],
  ])('synthetic compatibility retained by zc decision: %s', async (_label, content) => {
    // Unobserved allowances retained by the Main Agent, never evidence that
    // this version or the old native version emitted these shapes.
    const { text, withContent } = capturedBaseline()
    const h = await fixture('codex', text, createFakeClock().now)
    await h.send(); h.append(withContent(content(text)))
    expect(h.read().receipt?.text).toBe(text)
  })

  test.each(captures.filter(c => c.criterion === 106))('native AC106 trial $trial uses distinct offsets despite equal text', async capture => {
    const [first, duplicate] = takes(capture).map(t => t.record)
    const expected = first!.payload!.content[0]!.text
    expect(duplicate!.payload!.content[0]!.text).toBe(expected)
    const h = await fixture('codex', expected, createFakeClock().now)
    const reader = createQueueDeliveryReceiptReader(h.queue, 'alpha')
    const read = () => reader.read(CODEX_PROFILE.deliveryTranscript, h.row, h.item(), 1)
    await h.send(); h.append(first!)
    const credited = read().receipt!
    expect(credited).toMatchObject({ offset: 0, uuid: undefined, text: expected })
    await h.queue.append('alpha', deliveredRecord(1, Date.parse(first!.timestamp) + 1, {
      receipt: { path: credited.path, offset: credited.offset },
    }))
    await h.accept(); await h.send(0)
    // Rebuild from durable records with a window that includes the old take-in.
    reader.forget()
    expect(read().receipt).toBeUndefined()
    h.append(duplicate!)
    expect(read().receipt).toMatchObject({ offset: credited.end, uuid: undefined, text: expected })
    assertNoLeak({ observation: read(), files: writtenFile(h.root) })
  })

  test.each(['pre-send', 'foreign path', 'unfinished', 'malformed', 'wrong tag', 'wrong paste id', 'paste'] as const)(
    'synthetic reader boundary on native baseline: %s', async boundary => {
      const { record: baseline, text, withContent } = capturedBaseline()
      const h = await fixture('codex', text, createFakeClock().now), raw = transcriptJsonl([baseline])
      if (boundary === 'pre-send') h.append(baseline)
      if (boundary === 'foreign path') writeTranscript(join(h.root, 'unreferenced.jsonl'), [baseline])
      await h.send()
      if (boundary === 'unfinished') fs.appendFileSync(h.path, raw.slice(0, -1))
      if (boundary === 'malformed') fs.appendFileSync(h.path, raw.slice(0, -2) + '\n')
      if (boundary === 'wrong tag') h.append(withContent([{ type: 'input_text', text: text.replace('user=', 'sender=') }]))
      if (boundary === 'wrong paste id' || boundary === 'paste') h.append(withContent([{ type: 'input_text', text:
        boundary === 'paste' ? pastedText(text) : pastedText(text).replace('</pasted_content id="abcd">', '</pasted_content id="other">'),
      }]))
      const before = h.read()
      expect(before.receipt?.text).toBe(boundary === 'paste' ? pastedText(text) : undefined)
      if (boundary === 'unfinished' || boundary === 'malformed') expect(before.complete).toBe(false)
      if (boundary === 'unfinished') fs.appendFileSync(h.path, '\n')
      else if (boundary !== 'paste') h.append(baseline)
      expect(h.read().receipt).toBeDefined()
      assertNoLeak({ before, after: h.read(), files: writtenFile(h.root) })
    })

  test('native baseline binds only a later AD jsonl_path with canRefresh false', async () => {
    const { record: baseline, text } = capturedBaseline()
    const h = await fixture('codex', text, createFakeClock().now)
    const row = { session_id: h.row.session_id, cwd: h.root }
    expect(CODEX_PROFILE.deliveryTranscript.canRefresh).toBe(false)
    expect(deliveryTranscriptPath(row)).toBeUndefined()
    await h.send(0, '')
    h.append(baseline)
    expect(h.reader.read(CODEX_PROFILE.deliveryTranscript, row, h.item(), 1).receipt).toBeUndefined()
    expect(h.reader.read(CODEX_PROFILE.deliveryTranscript, { ...row, jsonl_path: h.path }, h.item(), 1).receipt)
      .toMatchObject({ path: h.path, offset: 0, text })
  })

  if (dataset === 'codex-0.179.0') {
    // All extra records below are labelled synthetic derivatives. Each native
    // positive above is replayed unchanged in its own capture identity domain.
    test.each(captures)('synthetic stale timestamp for current native $kind cannot finish an unknown send', async capture => {
      const { record, binding } = takes(capture)[0]!
      const text = record.payload!.content[0]!.text, sentAt = Date.parse(record.timestamp) + 1
      expect(createHash('sha256').update(text).digest('hex')).toBe(binding.sha256)
      const h = await fixture('codex', text, createFakeClock({ start: sentAt }).now)
      await h.queue.append('alpha', sentRecord(1, 1, { at: sentAt, unknown_outcome: true,
        quarantine: { path: join(h.root, 'quarantine'), line: 1 } }))
      h.append(record)
      const stale = h.read()
      expect(stale.receipt).toBeUndefined()
      h.append({ ...record, timestamp: new Date(sentAt).toISOString() })
      expect(h.read().receipt).toMatchObject({ at: sentAt, offset: stale.size, text })
      assertNoLeak({ stale, after: h.read(), files: writtenFile(h.root) })
    })

    test.each(['foreign session', 'pre-send timestamp', 'pre-launch send', 'pre-send EOF'] as const)(
      'synthetic partial on current native form rejects %s but preserves a full historical receipt', async boundary => {
        const { record, text, withContent } = capturedBaseline(), at = Date.parse(record.timestamp)
        const h = await fixture('codex', text, createFakeClock({ start: at }).now)
        const suffix = text.slice(20), partial = withContent([{ type: 'input_text', text: suffix }])
        const row = { ...h.row, session_id: boundary === 'foreign session' ? 'next-session' : h.row.session_id,
          launch_started_at: new Date(boundary === 'pre-launch send' ? at + 1 : at - 1).toISOString() }
        if (boundary === 'pre-send EOF') h.append(partial)
        await h.queue.append('alpha', sentRecord(1, 1, 'text', { session_id: h.row.session_id,
          at: boundary === 'pre-send timestamp' ? at + 1 : at,
          transcript_path: h.path, transcript_size: fs.statSync(h.path).size }))
        if (boundary !== 'pre-send EOF') h.append(partial)
        const read = () => h.reader.read(CODEX_PROFILE.deliveryTranscript, row, h.item(), 1)
        const before = read()
        expect(before.receipt).toBeUndefined()
        expect(before.partialReceipt).toBeUndefined()
        // A full receipt still completes its recorded send after a new Start.
        h.append(record)
        expect(read().receipt).toMatchObject({ path: h.path, text, offset: before.size })
        assertNoLeak({ before, after: read(), files: writtenFile(h.root) })
      })

    test('synthetic dated partial on the current native form stays evidence until the full receipt', async () => {
      const { record, text, withContent } = capturedBaseline(), at = Date.parse(record.timestamp)
      const h = await fixture('codex', text, createFakeClock({ start: at }).now)
      await h.queue.append('alpha', sentRecord(1, 1, 'text', { at, session_id: h.row.session_id,
        transcript_path: h.path, transcript_size: 0 }))
      const suffix = text.slice(20)
      h.append(withContent([{ type: 'input_text', text: suffix }]))
      const partial = h.read()
      expect(partial.receipt).toBeUndefined()
      expect(partial.partialReceipt).toMatchObject({ text: suffix, receivedBytes: Buffer.byteLength(suffix) })
      expect(h.queue.openCount('alpha')).toBe(1)
      h.append(record)
      expect(h.read().receipt?.text).toBe(text)
      expect(h.read().partialReceipt).toBeUndefined()
      assertNoLeak({ partial, after: h.read(), files: writtenFile(h.root) })
    })

    test.each([
      ['whitespace', ' \n\t ', ' '],
      ['Unicode normalization', 'é e\u0301 😀', 'é é 😀'],
    ] as const)('synthetic current native %s remains exact', async (_label, suffix, changed) => {
      const { text, withContent } = capturedBaseline()
      const expected = text.replace('</channel>', suffix + '</channel>')
      const h = await fixture('codex', expected, createFakeClock().now)
      await h.send()
      h.append(withContent([{ type: 'input_text', text: text.replace('</channel>', changed + '</channel>') }]))
      const before = h.read()
      expect(before.receipt).toBeUndefined()
      h.append(withContent([{ type: 'input_text', text: expected }]))
      expect(h.read().receipt).toMatchObject({ text: expected, offset: before.size })
      assertNoLeak({ before, after: h.read(), files: writtenFile(h.root) })
    })

    test('current native full receipt survives relaunch on its recorded path', async () => {
      const { record, text } = capturedBaseline()
      const h = await fixture('codex', text, createFakeClock().now)
      await h.send(); h.append(record)
      const current = join(h.root, 'next-session.jsonl')
      fs.writeFileSync(current, '')
      const row = { ...h.row, jsonl_path: current, session_id: 'next-session',
        launch_started_at: new Date(Date.parse(record.timestamp) + 1).toISOString() }
      const observed = h.reader.read(CODEX_PROFILE.deliveryTranscript, row, h.item(), 1)
      expect(observed.receipt).toMatchObject({ path: h.path, offset: 0, text })
      assertNoLeak({ observed, files: writtenFile(h.root) })
    })

    test('synthetic repeated multipart current native input needs a distinct offset after durable reopen', async () => {
      const { record, text } = capturedBaseline()
      const h = await fixture('codex', text, createFakeClock().now, [text, text])
      await h.send(); h.append(record)
      const first = h.read().receipt!
      expect(first).toMatchObject({ path: h.path, offset: 0, text })
      await h.queue.append('alpha', deliveredRecord(1, Date.parse(record.timestamp) + 1,
        { receipt: { path: first.path, offset: first.offset, uuid: first.uuid } }))
      // Keep part 1's durable credit in an unfinished multipart item. Completed
      // items may legitimately be compacted at startup; that is not credit loss.
      await h.queue.append('alpha', sentRecord(1, 2, 'text', { part: 2, session_id: h.row.session_id,
        transcript_path: h.path, transcript_size: 0 }))
      h.reader.forget()
      expect(h.reader.read(CODEX_PROFILE.deliveryTranscript, h.row, h.item(), 2).receipt).toBeUndefined()
      await h.queue.stop()
      const queue = await makeQueue(h.root, { now: createFakeClock().now })
      cleanups.push(() => queue.stop())
      const reader = createQueueDeliveryReceiptReader(queue, 'alpha')
      const read = () => reader.read(CODEX_PROFILE.deliveryTranscript, h.row, queue.items('alpha')[0]!, 2)
      expect(queue.items('alpha')[0]!.records.filter(r => r.kind === 'delivered')).toHaveLength(1)
      expect(queue.openCount('alpha')).toBe(1)
      const replay = read()
      expect(replay.receipt).toBeUndefined()
      // Re-appending the same projected object is a SYNTHETIC second take-in;
      // no second correlated representation occurs in the actual a14 data.
      h.append(record)
      expect(read().receipt).toMatchObject({ offset: first.end, text })
      await queue.append('alpha', deliveredRecord(1, Date.parse(record.timestamp) + 2,
        { part: 2, receipt: { path: h.path, offset: read().receipt!.offset } }))
      reader.forget()
      expect(read().receipt).toBeUndefined()
      expect(queue.openCount('alpha')).toBe(0)
      expect(queue.items('alpha')[0]!.records.filter(r => r.kind === 'delivered').map(r => r.part)).toEqual([1, 2])
      assertNoLeak({ replay, after: read(), files: writtenFile(h.root) })
    })
  }
})

describe('receipt reader', () => {
  // The snapshot reader retains the original whole-queue algorithm. Compare
  // every observation, including candidate detail, records, availability and size.
  function equivalentReaders(h: Awaited<ReturnType<typeof fixture>>, agent: SupportedAgent) {
    const incremental = createQueueDeliveryReceiptReader(h.queue, 'alpha')
    return {
      read(seq: number, row: DeliveryTranscriptRow = h.row, options = { profile: agentProfileFor(agent).deliveryTranscript as AgentProfile['deliveryTranscript'] | undefined }) {
        const items = h.queue.items('alpha'), item = items.find(i => i.accepted.seq === seq)!
        const expected = h.reader.read(options.profile, row, item, 1, items)
        const actual = incremental.read(options.profile, row, item, 1)
        expect(actual).toEqual(expected)
        return actual
      },
      forget() { h.reader.forget(); incremental.forget() },
    }
  }

  test.each(['claude', 'codex'] as const)('%s unknown profile does no native I/O or parsing, including with cached evidence', async agent => {
    const h = await fixture(agent)
    const entry = agent === 'claude' ? promptEntry : codexPromptEntry
    const foreignEntry = agent === 'claude' ? codexPromptEntry : promptEntry
    await h.send()
    h.append({ ...foreignEntry(h.text), uuid: 'wrong-schema' }, { ...entry(h.text), uuid: 'own-schema' })
    const calls: string[] = []
    const reader = createDeliveryReceiptReader({ fs: new Proxy(fs, {
      get(target, name) {
        const value = Reflect.get(target, name)
        return typeof value === 'function' ? (...args: unknown[]) => {
          calls.push(String(name)); return Reflect.apply(value, target, args)
        } : value
      },
    }) })
    const fact = agentProfileFor(agent).deliveryTranscript
    let parses = 0
    const profile = { ...fact, parseRecord(value: unknown) { parses++; return fact.parseRecord(value) } }
    const read = (selected: AgentProfile['deliveryTranscript'] | undefined) => reader.read(selected, h.row, h.item(), 1)
    const unknown = { path: h.path, size: 0, availability: 'unreadable' as const, records: [] }
    expect(read(undefined)).toEqual(unknown)
    expect(calls).toEqual([]); expect(parses).toBe(0)
    const known = read(profile)
    expect(known.receipt).toMatchObject({ uuid: 'own-schema', text: h.text })
    expect(known.records).toEqual([known.receipt!])
    expect(parses).toBe(2)
    calls.length = 0
    expect(read(undefined)).toEqual(unknown)
    expect(calls).toEqual([]); expect(parses).toBe(2)
    expect(read(profile)).toEqual(known)
    expect(parses).toBe(2) // Unknown suspended access without discarding parsed bytes.
  })

  test.each(['claude', 'codex'] as const)('%s unknown observations preserve send windows, queue changes and receipt credits', async agent => {
    const h = await fixture(agent), prior = join(h.root, 'prior.jsonl')
    const entry = agent === 'claude' ? promptEntry : codexPromptEntry
    const row = { ...h.row, prior_sessions: [{ jsonl_path: prior }] }, readers = equivalentReaders(h, agent)
    const before = { ...entry(h.text), uuid: 'before-send' }, receipt = { ...entry(h.text), uuid: 'after-send' }
    writeTranscript(prior, [before])
    expect(readers.read(1, row).receipt).toBeUndefined()
    await h.send()
    appendTranscript(prior, [receipt])
    expect(readers.read(1, row, { profile: undefined })).toEqual({ path: h.path, size: 0, availability: 'unreadable', records: [] })
    expect(readers.read(1, row).receipt?.uuid).toBe(receipt.uuid)
    await h.queue.append('alpha', deliveredRecord(1, 2000, { receipt: { path: prior, uuid: receipt.uuid } }))
    await h.accept(); await h.send()
    appendTranscript(prior, [receipt])
    expect(readers.read(2, row, { profile: undefined }).receipt).toBeUndefined()
    // Losing the queued credit or refreezing the window would misclassify this duplicate.
    expect(readers.read(2, row).receipt).toBeUndefined()
    await h.queue.compact('alpha')
    expect(h.queue.items('alpha').map(i => i.accepted.seq)).toEqual([2])
    expect(readers.read(2, row, { profile: undefined }).records).toEqual([])
    // Compaction removes the credit; the already-frozen send window still admits its later offset.
    expect(readers.read(2, row).receipt).toMatchObject({ path: prior, uuid: receipt.uuid,
      offset: Buffer.byteLength(transcriptJsonl([before, receipt])) })
  })

  test.each(['claude', 'codex'] as const)('%s cached records are re-parsed when the same path selects another profile', async agent => {
    const h = await fixture(agent), first = agentProfileFor(agent).deliveryTranscript
    const other = agentProfileFor(agent === 'claude' ? 'codex' : 'claude').deliveryTranscript
    const entry = agent === 'claude' ? promptEntry : codexPromptEntry
    const otherEntry = agent === 'claude' ? codexPromptEntry : promptEntry
    const readers = equivalentReaders(h, agent)
    await h.send()
    h.append({ ...entry(h.text), uuid: 'first-schema' })
    expect(readers.read(1).receipt?.uuid).toBe('first-schema')
    expect(readers.read(1, h.row, { profile: other })).toMatchObject({ records: [], receipt: undefined })
    const offset = fs.statSync(h.path).size
    h.append({ ...otherEntry(h.text), uuid: 'second-schema' })
    expect(readers.read(1, h.row, { profile: other }).receipt).toMatchObject({ uuid: 'second-schema', offset })
    expect(readers.read(1, h.row, { profile: first }).receipt).toMatchObject({ uuid: 'first-schema', offset: 0 })
    await h.queue.append('alpha', deliveredRecord(1, 2000, { receipt: { path: h.path, uuid: 'first-schema' } }))
    expect(readers.read(1, h.row, { profile: first }).receipt).toBeUndefined()
    expect(readers.read(1, h.row, { profile: other }).receipt?.uuid).toBe('second-schema')
    expect(readers.read(1, h.row, { profile: first }).receipt).toBeUndefined()
  })

  describe('b.8ss damage within the full-receipt send window', () => {
    const broken = '{broken α🙂 JSON\n', cut = '{"type":"assistant","message":'
    for (const agent of ['claude', 'codex'] as const) {
      const entry = agent === 'claude' ? promptEntry : codexPromptEntry
      test.each(['P0', 'P1', 'P2', 'P3', 'P4', 'equal-end'] as const)(`${agent} %s preserves absence and receipt boundaries`, async variant => {
        const h = await fixture(agent)
        if (variant === 'P1' || variant === 'P2') fs.writeFileSync(h.path, broken + '{}\n')
        if (variant === 'equal-end') fs.writeFileSync(h.path, broken)
        if (variant === 'P4') fs.writeFileSync(h.path, cut)
        await h.send()
        if (variant === 'P3') fs.appendFileSync(h.path, broken)
        if (variant === 'P2' || variant === 'P4') h.append(entry(h.text))
        const readers = equivalentReaders(h, agent)
        for (let lap = 0; lap < 2; lap++) {
          const observed = readers.read(1)
          const blocked = variant === 'P3' || variant === 'P4'
          expect(observed.complete).toBe(!blocked)
          expect(observed.candidates).toMatchObject([{ required: true, reasons: blocked ? ['malformed'] : [] }])
          expect(observed.receipt?.text).toBe(variant === 'P2' ? h.text : undefined)
          fs.appendFileSync(h.path, '{}\n')
        }
        readers.forget()
        expect(readers.read(1).complete).toBe(variant !== 'P3' && variant !== 'P4')
      })

      test(`${agent} interleaved sends retain independent damage windows through appends and resets`, async () => {
        const h = await fixture(agent)
        fs.writeFileSync(h.path, broken + '{}\n')
        await h.send(0)
        const early = h.item().accepted.seq
        const late = await h.accept(); await h.send()
        const readers = equivalentReaders(h, agent)
        for (const seq of [late, early, late, early]) {
          const observed = readers.read(seq)
          expect(observed.complete).toBe(seq === late)
          expect(observed.candidates?.[0]?.reasons).toEqual(seq === late ? [] : ['malformed'])
        }
        fs.appendFileSync(h.path, '{}\n')
        expect(readers.read(late).complete).toBe(true)
        expect(readers.read(early).complete).toBe(false)
        fs.appendFileSync(h.path, broken)
        expect(readers.read(late).candidates?.[0]?.reasons).toEqual(['malformed'])
        expect(readers.read(early).complete).toBe(false)
        readers.forget()
        expect(readers.read(late).complete).toBe(false)
        fs.renameSync(h.path, join(h.root, 'old.jsonl'))
        fs.writeFileSync(h.path, '{}\n')
        expect(readers.read(late).complete).toBe(true)
        fs.appendFileSync(h.path, broken)
        expect(readers.read(early).complete).toBe(false)
        fs.truncateSync(h.path, 0)
        expect(readers.read(early).complete).toBe(true)
      })

      test(`${agent} another path uses its frozen EOF, otherwise all damage remains in scope`, async () => {
        const h = await fixture(agent), prior = join(h.root, 'other.jsonl')
        fs.writeFileSync(prior, broken)
        const row = { ...h.row, prior_sessions: [{ jsonl_path: prior }] }
        const readers = equivalentReaders(h, agent)
        // No send: no byte window permits exempting any damaged line.
        expect(readers.read(1, row)).toMatchObject({ complete: false, candidates: [expect.anything(), { reasons: ['malformed'] }] })
        await h.send()
        expect(readers.read(1, row)).toMatchObject({ complete: true, candidates: [expect.anything(), { reasons: [] }] })
        // A fresh reader first sees this path after the send, with no frozen EOF.
        readers.forget()
        expect(readers.read(1, row)).toMatchObject({ complete: false, candidates: [expect.anything(), { reasons: ['malformed'] }] })
      })

      test(`${agent} unfinished pre-send tail stays open to a hidden receipt on append`, async () => {
        const h = await fixture(agent)
        fs.writeFileSync(h.path, broken + cut)
        await h.send()
        const readers = equivalentReaders(h, agent)
        expect(readers.read(1)).toMatchObject({ complete: false, candidates: [{ reasons: ['unfinished'] }], receipt: undefined })
        h.append(entry(h.text))
        expect(readers.read(1)).toMatchObject({ complete: false, candidates: [{ reasons: ['malformed'] }], receipt: undefined })
        fs.appendFileSync(h.path, '{}\n')
        expect(readers.read(1).complete).toBe(false)
      })

      test(`${agent} a later attempt cannot replace the first effective full-receipt window`, async () => {
        const h = await fixture(agent)
        await h.send(0)
        fs.appendFileSync(h.path, broken)
        await h.send()
        const readers = equivalentReaders(h, agent)
        expect(readers.read(1).candidates?.[0]?.reasons).toEqual(['malformed'])
        await h.queue.append('alpha', refusedRecord(1, 1, 2000))
        expect(readers.read(1)).toMatchObject({ complete: true, candidates: [{ reasons: [] }] })
        await h.queue.append('alpha', refusedRecord(1, 2, 2100))
        expect(readers.read(1)).toMatchObject({ complete: false, candidates: [{ reasons: ['malformed'] }] })
      })
    }

    test('chunked pending bytes keep the original damaged line end across the send boundary', async () => {
      const h = await fixture()
      fs.writeFileSync(h.path, broken + cut)
      await h.send()
      const reader = createDeliveryReceiptReader({ fs: { ...fs,
        readSync: ((fd: number, buffer: Buffer, offset: number, length: number, position: number) =>
          fs.readSync(fd, buffer, offset, Math.min(length, 7), position)) as typeof fs.readSync,
      } })
      const read = () => reader.read(CLAUDE_PROFILE.deliveryTranscript, h.row, h.item(), 1)
      expect(read()).toMatchObject({ complete: false, candidates: [{ reasons: ['unfinished'] }] })
      h.append(promptEntry(h.text))
      expect(read()).toMatchObject({ complete: false, candidates: [{ reasons: ['malformed'] }], receipt: undefined })
    })
  })

  describe('b.ehq candidate completeness', () => {
    const beforeSend = '1969-12-31T23:59:59Z', boundary = '1970-01-01T00:00:00Z'
    const failures = [
      ['missing', ['missing']], ['io', ['io']], ['nonregular', ['io']], ['short-read', ['io']],
      ['malformed', ['malformed']], ['unfinished', ['unfinished']], ['both', ['malformed', 'unfinished']],
    ] as const
    function damage(path: string, failure: string) {
      if (failure === 'missing') return
      if (failure === 'nonregular') { fs.mkdirSync(path); return }
      fs.writeFileSync(path, failure === 'malformed' ? 'broken JSON\n'
        : failure === 'unfinished' ? '{"unfinished":true}'
        : failure === 'both' ? 'broken JSON\n{"unfinished":true}' : '{}\n')
    }
    function readerFor(path: string, failure: string, failing = () => true) {
      return createDeliveryReceiptReader({ fs: { ...fs,
        openSync: ((...args: any[]) => {
          if (args[0] === path && failure === 'io' && failing()) throw Object.assign(new Error('fixture access failure'), { code: 'EACCES' })
          return (fs.openSync as any)(...args)
        }) as typeof fs.openSync,
        // Only the damaged file is nonempty in short-read cases.
        readSync: (failure === 'short-read' ? () => 0 : fs.readSync) as typeof fs.readSync,
      } })
    }

    test.each(([
      ['ENOENT', false, undefined], ['ENOENT', false, beforeSend],
      ['ENOTDIR', false, undefined], ['ENOTDIR', false, beforeSend],
      ['ENOENT', true, undefined], ['ENOENT', true, beforeSend],
      ['ENOTDIR', true, undefined], ['ENOTDIR', true, beforeSend],
    ] as const).map(([code, cached, recorded_at]) => [
      `${code} ${cached ? 'cached' : 'uncached'} ${recorded_at ? 'with archive time' : 'without archive time'}`, code, cached, recorded_at,
    ] as const))('gone history %s never vetoes or supplies stale evidence', async (_label, code, cached, recorded_at) => {
      const h = await fixture('claude', partialReceiptText), directory = join(h.root, 'history'), prior = join(directory, 'prior.jsonl')
      fs.mkdirSync(directory)
      const row = { ...h.row, prior_sessions: [{ jsonl_path: prior, recorded_at }] }
      await h.send()
      const full = promptEntry(h.text)
      if (cached) {
        writeTranscript(prior, [promptEntry(partialReceiptSuffix), full])
        expect(h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1).receipt).toMatchObject({ path: prior, uuid: full.uuid })
      }
      if (code === 'ENOTDIR') {
        fs.renameSync(directory, join(h.root, 'archived'))
        fs.writeFileSync(directory, 'parent is now a file')
      } else if (cached) fs.unlinkSync(prior)
      for (let lap = 0; lap < 2; lap++) {
        const observed = h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
        expect(observed).toMatchObject({ complete: true, records: [], receipt: undefined, partialReceipt: undefined })
        expect(observed).toMatchObject({ candidates: [
          { path: h.path, origins: ['current', 'sent'], required: true, basis: 'current', reasons: [] },
          { path: prior, origins: ['prior'], required: false, basis: 'history-gone', reasons: ['missing'] },
        ] })
      }
      // An earlier observation is not a durable delivery credit, even if its
      // now-gone record's UUID appears in a genuinely readable current file.
      h.append(full)
      expect(h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1).receipt).toMatchObject({ path: h.path, uuid: full.uuid })
    })

    const archiveCases = [
      ['older second', beforeSend, false, 'history-before-send'],
      ['second ends at send', boundary, false, 'history-before-send'],
      ['absent', undefined, true, 'history-unknown'],
      ['invalid', 'not-a-time', true, 'history-unknown'],
      ['post-send', '1970-01-01T00:00:02Z', true, 'history-after-send'],
      ['same second', '1970-01-01T00:00:01Z', true, 'history-after-send'],
    ] as const
    test.each(archiveCases.flatMap(([label, recorded_at, required, basis]) => failures.filter(([failure]) => ['io', 'malformed', 'unfinished', 'both'].includes(failure))
      .map(([failure, reasons]) => [`${label}: ${failure}`, recorded_at, required, basis, failure, reasons] as const)))(
      'history %s', async (_label, recorded_at, required, basis, failure, reasons) => {
        const h = await fixture(), prior = join(h.root, 'prior.jsonl')
        await h.send()
        damage(prior, failure)
        let failing = true
        const reader = readerFor(prior, failure, () => failing)
        const row = { ...h.row, prior_sessions: [{ jsonl_path: prior, recorded_at }] }
        const observed = reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
        expect(observed).toMatchObject({ complete: !required, receipt: undefined })
        expect(observed).toMatchObject({ candidates: [
          { path: h.path, origins: ['current', 'sent'], required: true, basis: 'current', reasons: [] },
          { path: prior, origins: ['prior'], required, basis, reasons },
        ] })
        expect(observed.availability).toBe(failure === 'io' ? 'unreadable' : 'not-yet-written')
        // Repair the same candidate without restarting the reader.
        fs.writeFileSync(prior, '')
        failing = false
        expect(reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1).complete).toBe(true)
      })

    test.each(['current', 'recorded-send'] as const)('ENOTDIR on required %s remains missing and incomplete', async role => {
      const h = await fixture(), path = join(h.path, 'not-a-directory.jsonl')
      await h.send(0, path)
      const row = role === 'current' ? { ...h.row, jsonl_path: path } : h.row
      const observed = h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
      expect(observed.complete).toBe(false)
      expect(observed).toMatchObject({ candidates: expect.arrayContaining([
        { path, origins: role === 'current' ? ['current', 'sent'] : ['sent'], required: true, basis: role, reasons: ['missing'] },
      ]) })
    })

    test.each(['malformed', 'unfinished'] as const)('excluded %s history is still searched for full receipts', async failure => {
      const h = await fixture(), prior = join(h.root, 'prior.jsonl'), full = { ...promptEntry(h.text), timestamp: 0, uuid: 'synthetic-excluded-history-receipt' }
      await h.send()
      writeTranscript(prior, [full])
      fs.appendFileSync(prior, failure === 'malformed' ? 'broken JSON\n' : '{"unfinished":true}')
      const row = { ...h.row, prior_sessions: [{ jsonl_path: prior, recorded_at: beforeSend }] }
      const observed = h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
      expect(observed).toMatchObject({ complete: true, receipt: { path: prior, offset: 0, uuid: full.uuid, at: 0 } })
      expect(observed).toMatchObject({ candidates: expect.arrayContaining([
        { path: prior, origins: ['prior'], required: false, basis: 'history-before-send', reasons: [failure] },
      ]) })
    })

    test.each((['current', 'recorded-send'] as const).flatMap(role => failures.map(failure => [role, ...failure] as const)))(
      'required %s with %s stays incomplete (%j)', async (role, failure, reasons) => {
        const h = await fixture(), path = role === 'current' ? h.path : join(h.root, 'sent.jsonl')
        await h.send(0, role === 'current' ? h.path : path)
        if (role === 'current') fs.unlinkSync(path)
        damage(path, failure)
        const observed = readerFor(path, failure).read(CLAUDE_PROFILE.deliveryTranscript, h.row, h.item(), 1)
        expect(observed.complete).toBe(false)
        expect(observed.receipt).toBeUndefined()
        expect(observed).toMatchObject({ candidates: expect.arrayContaining([
          { path, origins: role === 'current' ? ['current', 'sent'] : ['sent'], required: true, basis: role, reasons },
        ]) })
      })

    test.each(['current', 'recorded-send'] as const)('%s wins over pre-send prior metadata on the same path', async role => {
      const h = await fixture(), path = role === 'current' ? h.path : join(h.root, 'sent.jsonl')
      await h.send(0, path)
      damage(path, 'malformed')
      const row = { ...h.row, prior_sessions: [{ jsonl_path: path, recorded_at: beforeSend }] }
      const observed = h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
      expect(observed.complete).toBe(false)
      expect(observed).toMatchObject({ candidates: expect.arrayContaining([
        { path, origins: role === 'current' ? ['current', 'sent', 'prior'] : ['sent', 'prior'], required: true, basis: role, reasons: ['malformed'] },
      ]) })
    })

    test.each([
      ['new', '1970-01-01T00:00:02Z', 'history-after-send'],
      ['invalid', 'not-a-time', 'history-unknown'], ['absent', undefined, 'history-unknown'],
    ] as const)('duplicate history old + %s stays required in either entry order', async (_label, recorded_at, basis) => {
      const h = await fixture(), prior = join(h.root, 'prior.jsonl')
      await h.send(); damage(prior, 'unfinished')
      const entries = [{ jsonl_path: prior, recorded_at: beforeSend }, { jsonl_path: prior, recorded_at }]
      for (const prior_sessions of [entries, [...entries].reverse()]) {
        const observed = h.reader.read(CLAUDE_PROFILE.deliveryTranscript, { ...h.row, prior_sessions }, h.item(), 1)
        expect(observed.complete).toBe(false)
        expect(observed).toMatchObject({ candidates: [expect.anything(),
          { path: prior, origins: ['prior'], required: true, basis, reasons: ['unfinished'] },
        ] })
      }
    })

    test('all unrefused attempts remain required and history uses the earliest effective send', async () => {
      const h = await fixture(), old = join(h.root, 'old-send.jsonl'), prior = join(h.root, 'prior.jsonl')
      await h.queue.append('alpha', sentRecord(1, 1, 'text', { at: 1500, session_id: 'current', transcript_path: old }))
      await h.queue.append('alpha', sentRecord(1, 2, 'retype', { at: 3500, session_id: 'current', transcript_path: h.path }))
      damage(prior, 'unfinished')
      const row = { ...h.row, prior_sessions: [
        { jsonl_path: old, recorded_at: beforeSend }, { jsonl_path: prior, recorded_at: '1970-01-01T00:00:01Z' },
      ] }
      const read = () => h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
      expect(read().complete).toBe(false)
      expect(read()).toMatchObject({ candidates: [
        { path: h.path, origins: ['current', 'sent'], required: true, basis: 'current', reasons: [] },
        { path: old, origins: ['sent', 'prior'], required: true, basis: 'recorded-send', reasons: ['missing'] },
        { path: prior, origins: ['prior'], required: true, basis: 'history-after-send', reasons: ['unfinished'] },
      ] })
      fs.writeFileSync(prior, '')
      expect(read().complete).toBe(false) // The older recorded path alone vetoes.
      damage(prior, 'unfinished')
      fs.writeFileSync(old, '')
      expect(read().complete).toBe(false) // Intermediate history alone vetoes.
      fs.unlinkSync(old)
      // Refusal removes that attempt's requirement and moves the earliest
      // effective send beyond the archive's whole represented second.
      await h.queue.append('alpha', refusedRecord(1, 1, 4000))
      expect(read()).toMatchObject({ complete: true, candidates: [expect.anything(),
        { path: old, origins: ['prior'], required: false, basis: 'history-gone', reasons: ['missing'] },
        { path: prior, origins: ['prior'], required: false, basis: 'history-before-send', reasons: ['unfinished'] },
      ] })
    })

    test('a refused recorded path adds no candidate or missing-reference requirement', async () => {
      const h = await fixture()
      await h.send(0, join(h.root, 'refused.jsonl'))
      await h.queue.append('alpha', refusedRecord(1, 1, 1500))
      await h.send(0, '')
      await h.queue.append('alpha', refusedRecord(1, 2, 1600))
      await h.send()
      expect(h.read()).toMatchObject({ complete: true, candidates: [
        { path: h.path, origins: ['current', 'sent'], required: true, basis: 'current', reasons: [] },
      ] })
    })

    test.each(['current', 'sent', 'both'] as const)('empty required %s reference is incomplete despite readable alternatives', async missing => {
      const h = await fixture(), prior = join(h.root, 'prior.jsonl')
      writeTranscript(prior, [])
      await h.send(0, missing === 'sent' || missing === 'both' ? '' : h.path)
      const row = { ...h.row, jsonl_path: missing === 'current' || missing === 'both' ? '' : h.path,
        prior_sessions: [{ jsonl_path: prior, recorded_at: beforeSend }] }
      const observed = h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
      expect(observed.complete).toBe(false)
      expect(observed).toMatchObject({ candidates: expect.arrayContaining([
        { path: '', origins: missing === 'both' ? ['current', 'sent'] : [missing], required: true,
          basis: missing === 'sent' ? 'recorded-send' : 'current', reasons: ['missing'] },
      ]) })
    })

    test.each(['claude', 'codex'] as const)('%s empty required files and snapshot/incremental candidate detail agree through repair, compaction and forget', async agent => {
      const h = await fixture(agent), recorded = join(h.root, 'sent.jsonl'), prior = join(h.root, 'prior.jsonl')
      fs.writeFileSync(recorded, '')
      await h.send(0, recorded)
      const row = { ...h.row, prior_sessions: [{ jsonl_path: prior, recorded_at: boundary }] }, readers = equivalentReaders(h, agent)
      expect(readers.read(1, row)).toMatchObject({ complete: true, candidates: [
        { path: h.path, origins: ['current'], required: true, basis: 'current', reasons: [] },
        { path: recorded, origins: ['sent'], required: true, basis: 'recorded-send', reasons: [] },
        { path: prior, origins: ['prior'], required: false, basis: 'history-gone', reasons: ['missing'] },
      ] })
      damage(prior, 'both')
      expect(readers.read(1, row)).toMatchObject({ complete: true, candidates: expect.arrayContaining([
        { path: prior, origins: ['prior'], required: false, basis: 'history-before-send', reasons: ['malformed', 'unfinished'] },
      ]) })
      damage(recorded, 'unfinished')
      expect(readers.read(1, row).complete).toBe(false)
      fs.writeFileSync(recorded, '')
      expect(readers.read(1, row).complete).toBe(true)
      await h.queue.compact('alpha')
      readers.read(1, row)
      readers.forget()
      readers.read(1, row)
    })
  })

  test.each([['claude', 'text'], ['codex', 'text'], ['claude', 'enter'], ['codex', 'enter']] as const)('%s %s incremental windows and credits match full reads across other items, compaction and forget', async (agent, sendKind) => {
    const h = await fixture(agent), prior = join(h.root, 'prior.jsonl')
    const entry = agent === 'claude' ? promptEntry : codexPromptEntry
    const before = { ...entry(h.text), uuid: 'before' }, first = { ...entry(h.text), uuid: 'first' }, second = { ...entry(h.text), uuid: 'second' }
    const row = { ...h.row, prior_sessions: [{ jsonl_path: prior }] }, readers = equivalentReaders(h, agent)
    writeTranscript(prior, [before])
    expect(readers.read(1, row).receipt).toBeUndefined()
    await h.accept(); await h.accept()
    for (const seq of [1, 2, 3]) await h.queue.append('alpha', sentRecord(seq, 1, sendKind, { session_id: 'current', transcript_path: h.path }))
    await h.queue.append('alpha', refusedRecord(1, 1, 1001))
    // Observing item 1 must freeze the windows of items 2 and 3 as well,
    // even though their receipts have not appeared yet.
    expect(readers.read(1, row).receipt).toBeUndefined()
    appendTranscript(prior, [first])
    expect(readers.read(2, row).receipt?.uuid).toBe(first.uuid)
    expect(readers.read(3, row).receipt?.uuid).toBe(first.uuid)
    await h.queue.append('alpha', sentRecord(1, 2, 'retype', { at: 1002, session_id: 'current', transcript_path: h.path }))
    expect(readers.read(1, row).receipt).toBeUndefined()
    appendTranscript(prior, [second])
    expect(readers.read(1, row).receipt?.uuid).toBe(second.uuid)
    for (const [seq, uuid] of [[1, second.uuid], [1, first.uuid], [2, first.uuid]] as const) {
      await h.queue.append('alpha', deliveredRecord(seq, 2000, { receipt: { path: prior, uuid } }))
      readers.read(3, row)
    }
    expect(readers.read(3, row).receipt).toBeUndefined()
    // Replacing an item's snapshot must keep the other item's duplicate
    // credit, and must neither refreeze a send nor duplicate its credit.
    await h.queue.append('alpha', noticedRecord(1, 2001))
    expect(readers.read(3, row).receipt).toBeUndefined()
    await h.queue.compact('alpha')
    expect(h.queue.items('alpha').map(i => i.accepted.seq)).toEqual([3])
    expect(readers.read(3, row).receipt?.uuid).toBe(first.uuid)
    const late = join(h.root, 'late.jsonl')
    writeTranscript(late, [{ ...entry(h.text), timestamp: 0 }])
    expect(readers.read(3, { ...row, jsonl_path: late }).receipt).toMatchObject({ path: late, offset: 0, at: 0 })
    readers.forget()
    expect(readers.read(3, row).receipt?.uuid).toBe(before.uuid)
  })

  test.each([['claude', 'nonzero'], ['codex', 'nonzero'], ['claude', 'zero'], ['codex', 'zero']] as const)('%s incremental reads match unknown outcomes, %s offset credits, discovery order and unavailable files', async (agent, offsetKind) => {
    const h = await fixture(agent), late = join(h.root, 'late.jsonl')
    const entry = agent === 'claude' ? promptEntry : codexPromptEntry
    const row: DeliveryTranscriptRow = { ...h.row, jsonl_path: late, transcript_status: 'rotated', prior_sessions: [{ jsonl_path: h.path }] }
    const readers = equivalentReaders(h, agent)
    const before = { ...entry(h.text), uuid: undefined, timestamp: 999 }, after = { ...entry(h.text), uuid: undefined, timestamp: 1000 }
    writeTranscript(h.path, offsetKind === 'zero' ? [after] : [before, after])
    expect(readers.read(1, row).receipt).toBeUndefined()
    await h.queue.append('alpha', sentRecord(1, 1, { unknown_outcome: true, quarantine: { path: join(h.root, 'quarantine'), line: 1 } }))
    const found = readers.read(1, row)
    expect(found).toMatchObject({ path: late, size: 0, availability: 'not-yet-written', receipt: { path: h.path, at: 1000 } })
    if (offsetKind === 'zero') expect(found.receipt!.offset).toBe(0)
    await h.queue.append('alpha', deliveredRecord(1, 2000, { receipt: { path: h.path, offset: found.receipt!.offset } }))
    expect(readers.read(1, row).receipt).toBeUndefined()
    // A newly discovered current path wins over prior paths, regardless of
    // timestamp order, and offset zero remains eligible for the unknown send.
    writeTranscript(late, [{ ...entry(h.text), timestamp: 1001 }])
    expect(readers.read(1, row).receipt).toMatchObject({ path: late, offset: 0, at: 1001 })
    fs.unlinkSync(late); fs.mkdirSync(late)
    expect(readers.read(1, row)).toMatchObject({ availability: 'unreadable', receipt: undefined })
    fs.rmdirSync(late)
    // The original reader retains its last size when a cached file vanishes.
    expect(readers.read(1, row)).toMatchObject({ availability: 'readable', receipt: undefined })
    readers.forget()
    // Forget also resets the queue cursor: the existing offset credit is
    // restored even though no new queue record has appeared.
    expect(readers.read(1, row).receipt).toBeUndefined()
  })

  test.each([
    ['raw', 'claude', () => promptEntry(partialReceiptSuffix)],
    ['paste with framing LFs', 'claude', () => promptEntry(`\n\n${pastedText(partialReceiptSuffix)}\n\n`)],
    ['queued human command', 'claude', () => queuedCommandEntry(partialReceiptSuffix)],
    ['Codex input', 'codex', () => codexPromptEntry(partialReceiptSuffix)],
  ] as const)('b.x4j %s: distinctive suffix is partial evidence, never full receipt', async (_name, agent, entry) => {
    const h = await fixture(agent, partialReceiptText)
    await h.send()
    h.append(entry())
    const observed = h.read()
    expect(observed.receipt).toBeUndefined()
    expect(h.item().accepted.text).toBe(partialReceiptText)
    expect(h.item().fixed?.parts).toEqual([partialReceiptText])
    expect(h.item().delivered).toBe(false)
    expect(observed).toMatchObject({ partialReceipt: { path: h.path, offset: 0, kind: 'take-in', receivedBytes: Buffer.byteLength(partialReceiptSuffix) } })
  })

  // Exercise the documented floors through the reader, without importing its
  // private classifier. Distinct cyclic alphabets isolate the variety floor.
  const alphabet = Array.from({ length: 64 }, (_, i) => String.fromCodePoint(33 + i)).join('')
  test.each([
    ['127 UTF-8 bytes', alphabet.repeat(2).slice(0, 127), false],
    ['128 UTF-8 bytes', alphabet.repeat(2), true],
    ['95 nonspace code points', alphabet.repeat(2).slice(0, 95) + ' '.repeat(40), false],
    ['96 nonspace code points', alphabet.repeat(2).slice(0, 96) + ' '.repeat(40), true],
    ['47 distinct four-character sequences', alphabet.slice(0, 47).repeat(4), false],
    ['48 distinct four-character sequences', alphabet.slice(0, 48).repeat(4), true],
    ['95 multibyte code points', Array.from({ length: 95 }, (_, i) => String.fromCodePoint(0x1f300 + i)).join(''), false],
    ['96 multibyte code points', Array.from({ length: 96 }, (_, i) => String.fromCodePoint(0x1f300 + i)).join(''), true],
  ] as const)('b.x4j conservative distinctiveness: %s', async (_name, suffix, qualifies) => {
    const h = await fixture('claude', `lost prefix\n${suffix}`)
    await h.send(); h.append(promptEntry(suffix))
    const observed = h.read()
    expect(observed.receipt).toBeUndefined()
    if (qualifies) expect(observed).toMatchObject({ partialReceipt: { receivedBytes: Buffer.byteLength(suffix) } })
    else expect(observed).not.toHaveProperty('partialReceipt', expect.anything())
  })

  test.each(['several frames', 'literal paste-looking suffix', 'multibyte paste'] as const)(
    'b.x4j %s preserves exact suffix bytes', async kind => {
      const unicode = Array.from({ length: 100 }, (_, i) => String.fromCodePoint(0x1f300 + i)).join('')
      const suffix = kind === 'literal paste-looking suffix' ? pastedText(partialReceiptSuffix) : kind === 'multibyte paste' ? unicode : partialReceiptSuffix
      const record = kind === 'several frames' ? `${pastedText(suffix.slice(0, 150))}${pastedText(suffix.slice(150), 'second')}`
        : kind === 'multibyte paste' ? pastedText(suffix) : suffix
      const h = await fixture('claude', `lost prefix\n${suffix}`)
      await h.send(); h.append(promptEntry(record))
      expect(h.read()).toMatchObject({ receipt: undefined, partialReceipt: { receivedBytes: Buffer.byteLength(suffix) } })
    })

  test.each([
    ['before send', new Date(999).toISOString(), true],
    ['at send', new Date(1000).toISOString(), true],
    ['after send', new Date(1001).toISOString(), false],
    ['invalid non-null start', 'invalid-launch-start', false],
    ['space-separated start', '1970-01-01 00:00:00Z', false],
    ['invalid calendar date', '1969-02-29T00:00:00Z', false],
    ['supported leap second', '1969-12-31T23:59:60Z', true],
    ['missing start', undefined, true],
    ['null start', null, true],
  ] as const)('b.x4j replay scopes partial evidence to AD launch start: %s', async (_name, launch_started_at, qualifies) => {
    const h = await fixture('claude', partialReceiptText)
    await h.send(); h.append(promptEntry(partialReceiptSuffix))
    const reader = createDeliveryReceiptReader(), row = { ...h.row, launch_started_at }
    const read = () => reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
    expect(read().receipt).toBeUndefined()
    if (qualifies) expect(read()).toHaveProperty('partialReceipt', expect.anything())
    else expect(read()).not.toHaveProperty('partialReceipt', expect.anything())
    // A complete historical receipt can still finish this exact queued part.
    const full = promptEntry(partialReceiptText); h.append(full)
    expect(read()).toMatchObject({ receipt: { uuid: full.uuid } })
    expect(read()).not.toHaveProperty('partialReceipt', expect.anything())
  })

  test('b.x4j an old-session send cannot label a new session, but its full receipt remains valid', async () => {
    const h = await fixture('claude', partialReceiptText)
    await h.send(); h.append(promptEntry(partialReceiptSuffix))
    h.row.session_id = 'new-session'
    expect(h.read()).not.toHaveProperty('partialReceipt', expect.anything())
    const full = promptEntry(partialReceiptText); h.append(full)
    expect(h.read()).toMatchObject({ receipt: { uuid: full.uuid } })
  })

  test.each([
    ['prior path before launch', 'prior', 250, false],
    ['prior path after send', 'prior', 1001, false],
    ['late current path before launch', 'current', 250, false],
    ['late current path after launch but before send', 'current', 999, false],
    ['late current path without timestamp', 'current', undefined, false],
    ['late current path with invalid timestamp', 'current', 'invalid-record-time', false],
    ['late current path at send', 'current', 1000, true],
    ['late current path after send', 'current', 1001, true],
  ] as const)('b.x4j unknown pre-send EOF: %s', async (_name, location, at, qualifies) => {
    const h = await fixture('claude', partialReceiptText), prior = join(h.root, 'prior.jsonl')
    await h.send(0, location === 'current' ? '' : h.path)
    const fragment = promptEntry(partialReceiptSuffix)
    fragment.sessionId = location === 'current' ? h.row.session_id : 'prior-session'
    fragment.timestamp = typeof at === 'number' ? new Date(at).toISOString() : at
    const path = location === 'current' ? h.path : prior
    writeTranscript(path, [fragment])
    const row = { ...h.row, launch_started_at: new Date(500).toISOString(),
      prior_sessions: location === 'prior' ? [{ jsonl_path: prior, session_id: 'prior-session' }] : [] }
    // A fresh reader has neither an observed EOF nor a cached pre-send window.
    const observed = createDeliveryReceiptReader().read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
    expect(observed.receipt).toBeUndefined()
    if (qualifies) expect(observed.partialReceipt).toMatchObject({ path, uuid: fragment.uuid, at,
      receivedBytes: Buffer.byteLength(partialReceiptSuffix) })
    else expect(observed.partialReceipt).toBeUndefined()
  })

  test.each(['send path', 'observed prior path'] as const)(
    'b.x4j %s EOF accepts undated fragments but rejects explicitly pre-send timestamps', async location => {
      const h = await fixture('claude', partialReceiptText), prior = join(h.root, 'prior.jsonl')
      writeTranscript(prior, [promptEntry('unrelated earlier input')])
      const row = { ...h.row, launch_started_at: new Date(500).toISOString(), prior_sessions: [{ jsonl_path: prior }] }
      const read = () => h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
      read() // Observe the prior path before the durable send freezes its EOF.
      await h.send()
      const path = location === 'send path' ? h.path : prior
      appendTranscript(path, [{ ...promptEntry(partialReceiptSuffix), timestamp: new Date(999).toISOString() }])
      expect(read().partialReceipt).toBeUndefined()
      const fragment = promptEntry(partialReceiptSuffix)
      delete fragment.timestamp
      const offset = fs.statSync(path).size
      appendTranscript(path, [fragment])
      expect(read()).toMatchObject({ receipt: undefined, partialReceipt: { path, offset, uuid: fragment.uuid,
        receivedBytes: Buffer.byteLength(partialReceiptSuffix) } })
    })

  test('b.x4j dated historical full receipt supersedes a valid late-path partial receipt', async () => {
    const h = await fixture('claude', partialReceiptText), prior = join(h.root, 'prior.jsonl')
    await h.send(0, '')
    const row = { ...h.row, launch_started_at: new Date(500).toISOString(),
      prior_sessions: [{ jsonl_path: prior, session_id: 'prior-session' }] }
    writeTranscript(prior, [])
    h.append({ ...promptEntry(partialReceiptSuffix), sessionId: h.row.session_id, timestamp: new Date(1001).toISOString() })
    expect(h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1).partialReceipt).toBeDefined()
    const full = promptEntry(partialReceiptText)
    full.sessionId = 'prior-session'; full.timestamp = new Date(250).toISOString()
    appendTranscript(prior, [full])
    const observed = createDeliveryReceiptReader().read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1)
    expect(observed.receipt).toMatchObject({ path: prior, uuid: full.uuid, at: 250 })
    expect(observed.partialReceipt).toBeUndefined()
  })

  test('b.x4j an unknown-outcome marker alone permits full recovery, never partial classification', async () => {
    const h = await fixture('claude', partialReceiptText)
    await h.queue.append('alpha', sentRecord(1, 1, { unknown_outcome: true, quarantine: { path: join(h.root, 'quarantine'), line: 1 } }))
    h.append({ ...promptEntry(partialReceiptSuffix), timestamp: new Date(2000).toISOString() })
    expect(h.read().receipt).toBeUndefined()
    expect(h.read()).not.toHaveProperty('partialReceipt', expect.anything())
    const full = promptEntry(partialReceiptText); full.timestamp = new Date(2000).toISOString(); h.append(full)
    expect(h.read()).toMatchObject({ receipt: { uuid: full.uuid } })
  })

  test('b.x4j full receipt in a prior file takes precedence over current-file partial evidence', async () => {
    const h = await fixture('claude', partialReceiptText), prior = join(h.root, 'prior.jsonl')
    const full = promptEntry(partialReceiptText)
    await h.send(); h.append(promptEntry(partialReceiptSuffix)); writeTranscript(prior, [full])
    const observed = h.reader.read(CLAUDE_PROFILE.deliveryTranscript, { ...h.row, prior_sessions: [{ jsonl_path: prior }] }, h.item(), 1)
    expect(observed).toMatchObject({ receipt: { path: prior, uuid: full.uuid } })
    expect(observed).not.toHaveProperty('partialReceipt', expect.anything())
  })

  test.each([
    ['short common closing tag', partialReceiptText, '</channel>'],
    ['short ordinary tail', partialReceiptText, 'ACK.</channel>'],
    ['long repeated common text', `private prefix ${'ok '.repeat(120)}`, 'ok '.repeat(100)],
    ['whitespace only', `private prefix${' '.repeat(400)}`, ' '.repeat(349)],
    ['unrelated turn containing the tail', partialReceiptText, `Someone quoted: ${partialReceiptSuffix}`],
    ['prefix only', partialReceiptText, partialReceiptText.slice(0, 349)],
    ['meaningful newline lost', partialReceiptText, partialReceiptSuffix.replace('\n', '')],
    ['changed final byte', partialReceiptText, `${partialReceiptSuffix}!`],
    ['mismatched paste IDs', partialReceiptText, pastedText(partialReceiptSuffix).replace('</pasted_content id="abcd">', '</pasted_content id="other">')],
  ])('b.x4j rejects ambiguous or unrelated partial evidence: %s', async (_name, expected, record) => {
    const h = await fixture('claude', expected)
    await h.send()
    h.append(promptEntry(record))
    const observed = h.read()
    expect(observed.receipt).toBeUndefined()
    expect(observed).not.toHaveProperty('partialReceipt', expect.anything())
  })

  test.each(['unsent', 'pre-send', 'refused', 'meta', 'sidechain', 'agent-origin', 'queued-agent', 'queue-operation', 'assistant'] as const)(
    'b.x4j %s fragment cannot supply partial evidence', async kind => {
      const h = await fixture('claude', partialReceiptText)
      const entry = promptEntry(partialReceiptSuffix)
      if (kind === 'pre-send') h.append(entry)
      if (kind !== 'unsent') {
        const sent = await h.send()
        if (kind === 'refused') await h.queue.append('alpha', refusedRecord(1, sent.attempt, 1500))
      }
      if (kind !== 'pre-send') h.append(kind === 'queue-operation' ? queueOperationEntry('enqueue', partialReceiptSuffix)
        : kind === 'queued-agent' ? queuedCommandEntry(partialReceiptSuffix, { attachment: { type: 'queued_command', prompt: partialReceiptSuffix, origin: { kind: 'agent' } } })
        : { ...entry, ...(kind === 'meta' ? { isMeta: true } : kind === 'sidechain' ? { isSidechain: true }
          : kind === 'agent-origin' ? { origin: { kind: 'agent' } } : kind === 'assistant' ? { type: 'assistant' } : {}) })
      const observed = h.read()
      expect(observed.receipt).toBeUndefined()
      expect(observed).not.toHaveProperty('partialReceipt', expect.anything())
    })

  test('b.x4j a full record wins over earlier duplicate fragments and receives the only delivery credit', async () => {
    const h = await fixture('claude', partialReceiptText)
    await h.send()
    const fragment = promptEntry(partialReceiptSuffix)
    h.append(fragment, fragment)
    const beforeFull = h.read()
    expect(beforeFull.receipt).toBeUndefined()
    const fullOffset = fs.statSync(h.path).size
    const full = promptEntry(pastedText(partialReceiptText))
    h.append(full)
    const observed = h.read()
    expect(observed.receipt).toMatchObject({ path: h.path, offset: fullOffset, uuid: full.uuid })
    expect(observed).not.toHaveProperty('partialReceipt', expect.anything())
    await h.queue.append('alpha', deliveredRecord(1, 2000, { receipt: { path: h.path, uuid: observed.receipt!.uuid, offset: fullOffset } }))
    await h.accept()
    await h.send()
    h.append(full) // Same UUID is not another delivery, even at a new byte offset.
    expect(h.read().receipt).toBeUndefined()
    expect(h.read()).not.toHaveProperty('partialReceipt', expect.anything())
    h.append(promptEntry(partialReceiptText))
    expect(h.read().receipt).toBeDefined()
    expect(beforeFull).toMatchObject({ partialReceipt: { uuid: fragment.uuid } })
  })

  test('b.x4j previously observed prior-file EOF also bounds partial evidence', async () => {
    const h = await fixture('claude', partialReceiptText), prior = join(h.root, 'prior.jsonl')
    writeTranscript(prior, [promptEntry(partialReceiptSuffix)])
    const row = { ...h.row, prior_sessions: [{ jsonl_path: prior }] }
    const read = () => h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1, h.queue.items('alpha'))
    read()
    await h.send()
    expect(read()).not.toHaveProperty('partialReceipt', expect.anything())
    const offset = fs.statSync(prior).size
    appendTranscript(prior, [promptEntry(partialReceiptSuffix)])
    expect(read()).toMatchObject({ receipt: undefined, partialReceipt: { path: prior, offset } })
  })

  test('b.x4j a receipt already credited to another item cannot also be partial evidence', async () => {
    const h = await fixture('claude', partialReceiptText)
    await h.send()
    const fragment = promptEntry(partialReceiptSuffix)
    h.append(fragment)
    const earlier = await h.queue.accept('alpha', injectedInput({ text: partialReceiptSuffix }))
    if (earlier.status === 'failed') throw new Error('fixture acceptance failed')
    await h.queue.append('alpha', fixedRecord(earlier.seq, [partialReceiptSuffix]))
    await h.queue.append('alpha', deliveredRecord(earlier.seq, 2000, { receipt: { path: h.path, offset: 0, uuid: fragment.uuid as string } }))
    h.append(fragment)
    expect(h.read().receipt).toBeUndefined()
    expect(h.read()).not.toHaveProperty('partialReceipt', expect.anything())
    const newFragment = promptEntry(partialReceiptSuffix)
    h.append(newFragment)
    expect(h.read()).toMatchObject({ partialReceipt: { uuid: newFragment.uuid } })
  })

  test('b.x4j unreadable cached fragments cannot supply partial evidence', async () => {
    const h = await fixture('claude', partialReceiptText)
    await h.send()
    h.append(promptEntry(partialReceiptSuffix))
    let refused = false
    const reader = createDeliveryReceiptReader({ fs: { ...fs, openSync: ((...args: any[]) => {
      if (refused) throw Object.assign(new Error('refused'), { code: 'EACCES' })
      return (fs.openSync as any)(...args)
    }) as typeof fs.openSync } })
    const read = () => reader.read(CLAUDE_PROFILE.deliveryTranscript, h.row, h.item(), 1)
    const readable = read()
    refused = true
    expect(read()).toMatchObject({ availability: 'unreadable', receipt: undefined })
    expect(read()).not.toHaveProperty('partialReceipt', expect.anything())
    refused = false
    expect(read()).toEqual(readable)
    expect(readable).toMatchObject({ partialReceipt: { path: h.path, offset: 0 } })
  })

  test('Codex receipt matching preserves every wrapper newline', async () => {
    const own = buildWrapper({ source: 'slack', text: 'a long exact body', user: 'U0SENDER', channel: 'C0CHANNEL', ts: '1792000100.000001' } as TagMessage), h = await fixture('codex', own)
    await h.send()
    // These are display line breaks, not bytes in the accepted message.
    h.append(codexPromptEntry(own.replace(' message_id=', '\nmessage_id=').replace(' ts=', '\nts=')))
    expect(h.read().receipt).toBeUndefined()
    const exactOffset = fs.statSync(h.path).size
    h.append(codexPromptEntry(own))
    expect(h.read().receipt).toMatchObject({ path: h.path, offset: exactOffset, text: own })
  })
  test.each(['claude', 'codex'] as const)('%s needs a post-send record; identical items need distinct identities', async agent => {
    const h = await fixture(agent), entry = agent === 'claude' ? promptEntry : codexPromptEntry
    h.append(entry(h.text))
    await h.send()
    expect(h.read().receipt).toBeUndefined()
    const receipt = entry(h.text)
    h.append(receipt)
    const first = h.read().receipt!
    expect(first).toBeDefined()
    await h.queue.append('alpha', deliveredRecord(h.item().accepted.seq, 2000, { receipt: { path: first.path, uuid: first.uuid, offset: first.offset } }))
    await h.accept()
    await h.send(0)
    // Credit both earlier records to isolate the identity check from the window.
    const old = h.read().records[0]!
    await h.queue.append('alpha', deliveredRecord(1, 2000, { receipt: { path: old.path, uuid: old.uuid, offset: old.offset } }))
    expect(h.read().receipt).toBeUndefined()
    h.append(entry(h.text))
    expect(h.read().receipt?.offset).toBeGreaterThan(first.offset)
  })
  test('refused attempts cannot open the matching window', async () => {
    const h = await fixture()
    const refused = await h.send(0)
    await h.queue.append('alpha', refusedRecord(1, refused.attempt, 1500))
    h.append(promptEntry(h.text))
    expect(h.read().receipt).toBeUndefined()
    await h.send()
    expect(h.read().receipt).toBeUndefined()
    h.append(queuedCommandEntry(h.text))
    expect(h.read().receipt).toBeDefined()
  })

  test('rotated, prior and sent paths remain searchable; new transcript matches at any offset', async () => {
    const h = await fixture(), old = join(h.root, 'prior.jsonl')
    fs.writeFileSync(old, '')
    await h.send(0, old)
    writeTranscript(old, [promptEntry(h.text)])
    h.row.transcript_status = 'rotated'
    h.row.jsonl_path = join(h.root, 'not-written.jsonl')
    expect(h.read().receipt?.path).toBe(old)
    const priorOnly = h.reader.read(CLAUDE_PROFILE.deliveryTranscript, { ...h.row, prior_sessions: [{ jsonl_path: old }] }, h.item(), 1)
    expect(priorOnly.receipt?.path).toBe(old)
  })

  test.each(['claude', 'codex'] as const)('%s excludes pre-send receipts in a previously observed prior session', async agent => {
    const h = await fixture(agent), prior = join(h.root, 'prior.jsonl')
    const entry = agent === 'claude' ? promptEntry : codexPromptEntry
    writeTranscript(prior, [entry(h.text)])
    const row = { ...h.row, prior_sessions: [{ jsonl_path: prior }] }
    const read = () => h.reader.read(agentProfileFor(agent).deliveryTranscript, row, h.item(), 1, h.queue.items('alpha'))
    expect(read().receipt).toBeUndefined()
    const beforeSend = fs.statSync(prior).size
    await h.send()
    expect(read().receipt).toBeUndefined()
    appendTranscript(prior, [entry(h.text)])
    expect(read().receipt).toMatchObject({ path: prior, offset: beforeSend, text: h.text, kind: 'take-in' })
  })

  test.each(['claude', 'codex'] as const)('%s accepts offset-zero receipts in a prior file first discovered after the send', async agent => {
    const h = await fixture(agent), prior = join(h.root, 'newly-discovered.jsonl')
    const entry = agent === 'claude' ? promptEntry : codexPromptEntry
    h.read()
    await h.send()
    writeTranscript(prior, [{ ...entry(h.text), timestamp: '1970-01-01T00:00:00.000Z' }])
    const observed = h.reader.read(agentProfileFor(agent).deliveryTranscript, { ...h.row, prior_sessions: [{ jsonl_path: prior }] }, h.item(), 1)
    expect(observed.receipt).toMatchObject({ path: prior, offset: 0, at: 0, text: h.text, kind: 'take-in' })
  })

  test.each(['never_written', 'no_session', 'rotated', 'present'])('missing current path with transcript_status=%s', async transcript_status => {
    const h = await fixture()
    fs.unlinkSync(h.path)
    h.row.transcript_status = transcript_status
    expect(h.read().availability).toBe(transcript_status === 'present' ? 'unreadable' : 'not-yet-written')
    fs.writeFileSync(h.path, '')
    expect(h.read().availability).toBe('not-yet-written')
  })
  test.each([['prior session', 'ENOENT'], ['prior session', 'ENOTDIR'], ['earlier send', 'ENOENT'], ['earlier send', 'ENOTDIR']] as const)('b.eh9 a gone %s transcript (%s) leaves the current file\'s availability and receipt', async (location, code) => {
    const h = await fixture(), gone = code === 'ENOENT' ? join(h.root, 'gone.jsonl') : join(h.path, 'gone.jsonl')
    const row = location === 'prior session' ? { ...h.row, prior_sessions: [{ jsonl_path: gone }] } : h.row
    if (location === 'prior session') await h.send(); else await h.send(0, gone)
    const read = () => h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1, h.queue.items('alpha'))
    expect(read()).toMatchObject({ path: h.path, size: 0, availability: 'not-yet-written', records: [], receipt: undefined })
    h.append(promptEntry(h.text))
    expect(read()).toMatchObject({ path: h.path, size: fs.statSync(h.path).size, availability: 'readable', receipt: { path: h.path, offset: 0, text: h.text } })
  })
  test('b.eh9 a prior session removed after it was read contributes no records and never credits', async () => {
    const h = await fixture(), prior = join(h.root, 'prior.jsonl')
    fs.writeFileSync(prior, '')
    const row = { ...h.row, prior_sessions: [{ jsonl_path: prior }] }
    const read = () => h.reader.read(CLAUDE_PROFILE.deliveryTranscript, row, h.item(), 1, h.queue.items('alpha'))
    await h.send()
    appendTranscript(prior, [promptEntry(h.text)])
    expect(read().receipt?.path).toBe(prior)
    fs.unlinkSync(prior)
    expect(read()).toMatchObject({ path: h.path, availability: 'not-yet-written', records: [], receipt: undefined })
  })
  test.each(['EACCES', 'not a regular file'] as const)('b.eh9 an existing prior session that cannot be read (%s) stays unreadable while the current receipt is credited', async failure => {
    const h = await fixture(), prior = join(h.root, 'prior.jsonl')
    if (failure === 'EACCES') writeTranscript(prior, [promptEntry('unrelated')]); else fs.mkdirSync(prior)
    const reader = createDeliveryReceiptReader({ fs: { ...fs,
      openSync: ((...args: any[]) => {
        if (args[0] === prior) throw Object.assign(new Error('refused'), { code: 'EACCES' })
        return (fs.openSync as any)(...args)
      }) as typeof fs.openSync,
    } })
    await h.send()
    h.append(promptEntry(h.text))
    const observed = reader.read(CLAUDE_PROFILE.deliveryTranscript, { ...h.row, prior_sessions: [{ jsonl_path: prior }] }, h.item(), 1, h.queue.items('alpha'))
    expect(observed).toMatchObject({ path: h.path, availability: 'unreadable', receipt: { path: h.path, offset: 0, text: h.text } })
  })
  test('stat-first incremental reads handle partial JSON, replacement and truncation', async () => {
    const h = await fixture()
    await h.send()
    const calls: string[] = [], positions: number[] = []
    const reader = createDeliveryReceiptReader({ fs: { ...fs,
      statSync: ((...args: any[]) => { calls.push('stat'); return (fs.statSync as any)(...args) }) as typeof fs.statSync,
      openSync: ((...args: any[]) => { calls.push('open'); return (fs.openSync as any)(...args) }) as typeof fs.openSync,
      fstatSync: ((...args: any[]) => { calls.push('fstat'); return (fs.fstatSync as any)(...args) }) as typeof fs.fstatSync,
      readSync: ((fd: number, buffer: Buffer, offset: number, length: number, position: number) => { calls.push('read'); positions.push(position); return fs.readSync(fd, buffer, offset, length, position) }) as typeof fs.readSync,
    } })
    const read = () => reader.read(CLAUDE_PROFILE.deliveryTranscript, h.row, h.item(), 1)
    const json = transcriptJsonl([promptEntry(h.text)])
    fs.appendFileSync(h.path, json.slice(0, -2))
    expect(read().receipt).toBeUndefined()
    const size = fs.statSync(h.path).size
    calls.length = 0
    fs.appendFileSync(h.path, json.slice(-2))
    expect(read().receipt).toBeDefined()
    expect(calls.slice(0, 4)).toEqual(['stat', 'open', 'fstat', 'read'])
    expect(positions).toEqual([0, size])
    calls.length = 0
    read()
    expect(calls).toEqual(['stat', 'open', 'fstat'])
    fs.renameSync(h.path, join(h.root, 'rotated.jsonl'))
    fs.writeFileSync(h.path, 'broken JSON\n')
    expect(read().receipt).toBeUndefined()
    fs.truncateSync(h.path, 0)
    expect(read().records).toEqual([])
    writeTranscript(h.path, [promptEntry(h.text)])
    expect(read().receipt).toBeDefined()
    fs.truncateSync(h.path, 0)
    expect(read()).toMatchObject({ availability: 'not-yet-written', records: [], receipt: undefined })
  })

  test.each(['claude', 'codex'] as const)('%s rechecks cached receipts after EACCES and never credits an unreadable file', async agent => {
    const h = await fixture(agent)
    await h.send()
    h.append((agent === 'claude' ? promptEntry : codexPromptEntry)(h.text))
    let refused = false
    const reader = createDeliveryReceiptReader({ fs: { ...fs,
      openSync: ((...args: any[]) => {
        if (refused) throw Object.assign(new Error('refused'), { code: 'EACCES' })
        return (fs.openSync as any)(...args)
      }) as typeof fs.openSync,
    } })
    const read = () => reader.read(agentProfileFor(agent).deliveryTranscript, h.row, h.item(), 1)
    const readable = read()
    expect(readable.availability).toBe('readable')
    expect(readable.receipt).toMatchObject({ path: h.path, offset: 0, text: h.text })
    expect(readable.records).toEqual([readable.receipt!])
    refused = true
    expect(read()).toMatchObject({ availability: 'unreadable', receipt: undefined, records: readable.records })
    refused = false
    expect(read()).toEqual(readable)
  })

  test('uses AD transcript references without synthesizing a native path', () => {
    expect(deliveryTranscriptPath({ cwd: '/work', session_id: 'session' })).toBeUndefined()
    expect(deliveryTranscriptPath({ session_id: 'different-session', jsonl_path: '/ad/opaque.jsonl' })).toBe('/ad/opaque.jsonl')
  })
})
