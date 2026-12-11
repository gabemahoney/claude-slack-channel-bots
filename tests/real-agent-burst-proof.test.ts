/** Pure native-record oracles; no agent, client, Docker or model runs here. */
import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { CLAUDE_COVERED_FORM_A_FIXTURE_VERSION } from './fixtures/claude-covered-versions.ts'
import { assertHeldBurst, assertBurstFinal, type HeldBurst } from './real-agent/burst-proof.ts'
import { assertTypedQueue, assertTypedSwitch, assertCoveredReturn, assertLegacySwitch, assertNoCompletedResend, type SwitchSnapshot } from './real-agent/burst-switch-proof.ts'
import { CUSTODY_TOOL } from './real-agent/covered-custody-proof.ts'
import { claudeWakePrefix, claudeWakeSuffix, type TranscriptEntry } from './integration/fixtures/transcript-receipts.ts'
import { combineBurstReports } from './real-agent/burst-reports.ts'

const nonce = '1bc432a0-4e81-4e00-a691-7fd1de155111'
const row = { instance_id: 'cscb_burst', agent: 'claude', session_id: 'session', jsonl_path: '/scratch/session.jsonl',
  cwd: '/scratch/work', busy_send: 'covered', state: 'working' }
const text = (n: number) => `<channel message_id="${n}">burst ${n}</channel>`
const block = (name: string, gate: string, id: string) => ({ type: 'tool_use', name, id, input: { gate, nonce } })
function native(offset: number, at: number, value: any): TranscriptEntry {
  return { path: row.jsonl_path, offset, at, kind: 'other', value: { sessionId: row.session_id, uuid: 'native-' + offset, ...value } }
}
const assistant = (offset: number, at: number, content: any[], stop_reason = 'tool_use') => native(offset, at,
  { type: 'assistant', message: { role: 'assistant', content, stop_reason, id: 'message-' + offset } })
const result = (offset: number, at: number, id: string) => native(offset, at, { type: 'user', message: { role: 'user',
  content: [{ type: 'tool_result', tool_use_id: id, content: 'The requested gate was released. Acknowledge and end your turn.' }] } })
function batch(timing: 'next_step' | 'after_turn', texts = [text(1), text(2), text(3)], offset = timing === 'next_step' ? 30 : 90) {
  const body = texts.map((t, i) => `[agent-director: message ${i + 1} of ${texts.length}]\n${t}`).join('\n\n')
  return native(offset, timing === 'next_step' ? 110 : 230, timing === 'next_step'
    ? { type: 'attachment', attachment: { type: 'hook_additional_context', content: [body], hookEvent: 'PostToolBatch', hookName: 'PostToolBatch' } }
    : { type: 'user', origin: { kind: 'task-notification', producer: 'session-task' }, version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION,
      message: { role: 'user', content: claudeWakePrefix + body + claudeWakeSuffix } })
}
function fixture(timing: 'next_step' | 'after_turn' = 'next_step') {
  const journal: any[] = []
  for (const seq of [1, 2, 3]) journal.push(
    { kind: 'accepted', seq, source: 'slack', text: 'input ' + seq, received_at: 29 + seq },
    { kind: 'fixed', seq, parts: [text(seq)] },
    { kind: 'submitted', seq, part: 1, attempt: 1, at: 39 + seq, instance_id: row.instance_id,
      session_id: row.session_id, caller_uuid: 'caller', delivery_request_id: 'pair-' + seq })
  const lookups = [1, 2, 3].map(seq => ({ at: 49 + seq, value: { lookup: 'found', result: {
    class: 'held', final: false, instance_id: row.instance_id, caller_uuid: 'caller', request_id: 'pair-' + seq, launch_token: null,
  } } }))
  const seed = assistant(10, 10, [block(CUSTODY_TOOL, 'seed', 'tool-seed')])
  const held: HeldBurst = { instance: row.instance_id, launch: 'same-launch', seqs: [1, 2, 3], journal,
    lookups, barrier: { gate: 'seed', nonce, before: { row: { ...row }, at: 20 }, after: { row: { ...row }, at: 60 },
      lookupAt: 50, entered: { gate: 'seed', nonce, at: 15 }, released: false, ended: false, entries: [seed] } }
  const finalJournal = structuredClone(journal)
  for (const seq of [1, 2, 3]) finalJournal.push({ kind: 'delivered', seq, part: 1, at: 240 + seq,
    receipt: { path: 'agent-director:get-delivery', uuid: 'pair-' + seq },
    ad: { launch_token: 'same-launch', session_id: row.session_id, evidence_kind: 'transcript' } })
  const finalLookups = lookups.map(l => ({ ...l, value: { lookup: 'found', result: { ...l.value.result,
    final: true, class: 'delivered_confirmed', session_id: row.session_id, launch_token: 'same-launch', evidence_kind: 'transcript' } } }))
  const entries = [assistant(1, 1, [{ type: 'tool_use', name: 'Bash', id: 'tool-start', input: { command: 'printf burst-start' } }]),
    seed, result(20, 100, 'tool-seed'), assistant(40, 120, [block(CUSTODY_TOOL, 'head', 'tool-head')]),
    result(50, 180, 'tool-head'), assistant(60, 200, [{ type: 'text', text: 'OK' }], 'end_turn'), batch(timing)]
    .sort((a, b) => a.offset - b.offset)
  const final = { row: { ...row }, journal: finalJournal, entries, lookups: finalLookups }
  return { held, final }
}
const cleanAudit = () => ({ duplicates: 0 })
function inertEntry(script: string, args: string[], imagePresent = false) {
  const root = mkdtempSync(join(tmpdir(), 'burst-entry-guard-'))
  try {
    const bin = join(root, 'bin'), entry = join(root, script), marker = join(root, 'image-marker')
    const evidence = join(root, 'evidence'), probe = join(root, 'processes')
    mkdirSync(bin)
    if (imagePresent) writeFileSync(marker, '')
    // Redirect only the image observation in a scratch copy. Even inside the
    // CI image this proves refusal with the marker absent. Every other byte
    // of the actual entry is retained; its support file and PATH are inert.
    writeFileSync(entry, readFileSync(join(import.meta.dir, 'real-agent', script), 'utf8')
      .replaceAll('/etc/cscb-ci-image', marker))
    writeFileSync(join(root, 'burst-scenario.sh'), 'printf "support-sourced\\n" >> "$PROBE_LOG"\nexit 91\n')
    writeFileSync(join(bin, 'dirname'), '#!/bin/bash\nprintf "%s\\n" "$0" >> "$PROBE_LOG"\nprintf "%s\\n" "$ENTRY_SUPPORT_DIR"\n', { mode: 0o700 })
    for (const tool of ['mktemp', 'mkdir', 'bash', 'bun', 'node', 'claude', 'codex', 'rm']) {
      writeFileSync(join(bin, tool), '#!/bin/bash\nprintf "%s\\n" "$0" >> "$PROBE_LOG"\nexit 91\n', { mode: 0o700 })
    }
    const child = spawnSync('/bin/bash', [entry, ...args], {
      env: hostSafeChildEnv(root, { tools: [], pathDirs: [bin], extras: {
        REAL_AGENT_EVIDENCE_DIR: evidence, PROBE_LOG: probe, ENTRY_SUPPORT_DIR: root, TMPDIR: root,
      } }), encoding: 'utf8', timeout: 5000,
    })
    return { child, evidenceCreated: existsSync(evidence), started: existsSync(probe) ? readFileSync(probe, 'utf8') : '' }
  } finally { rmSync(root, { recursive: true, force: true }) }
}
test.each([
  ['test-109-fmk-real-burst.sh', []],
  ['test-109-fmk-real-burst.sh', ['next_step-fresh']],
  ['test-110-fmk-real-delivery-switch.sh', []],
  ['test-110-fmk-real-delivery-switch.sh', ['multi-held']],
  ['test-110-fmk-real-delivery-switch.sh', ['legacy']],
] as const)('entry %s args=%j refuses before sourcing, evidence writes or report/native processes', (script, args) => {
  const result = inertEntry(script, [...args])
  expect(result.child.error).toBeUndefined(); expect(result.child.status).toBe(2)
  expect(result.child.stdout).toBe('')
  expect(result.child.stderr).toBe('FAIL: ' + script.slice(0, -3) + ' requires the CI image\n')
  expect(result.evidenceCreated).toBe(false); expect(result.started).toBe('')
})
test('entry refusal probe detects work when its scratch marker is present', () => {
  const result = inertEntry('test-109-fmk-real-burst.sh', [], true)
  expect(result.child.error).toBeUndefined()
  expect(result.child.status).not.toBe(2)
  expect(result.started).toContain('/bin/dirname')
  expect(result.started).toContain('support-sourced')
  expect(result.evidenceCreated).toBe(false)
})
test.each(['burst_ctl', 'burst_push', 'burst_prepare', 'burst_seed', 'burst_confirm', 'burst_restart'])(
  '%s refuses before mutation when either image or scenario HOME guard fails', entry => {
    const root = mkdtempSync(join(tmpdir(), 'burst-helper-guard-'))
    try {
      const source = readFileSync(join(import.meta.dir, 'real-agent/burst-scenario.sh'), 'utf8')
      const functions = source.slice(source.indexOf('burst_matrix()'))
      const guards = `
require_ci_image() { printf 'image:%s\\n' "$1"; if [[ "$GUARD_FAILURE" == image ]]; then exit 71; fi; }
require_scenario_home() { printf 'home:%s\\n' "$1"; exit 72; }
`
      for (const failure of ['image', 'home']) {
        const child = spawnSync('/bin/bash', ['-c', 'set -euo pipefail\n' + guards + functions + '\n' + entry + ' value next_step'], {
          env: hostSafeChildEnv(root, { tools: [], extras: {
            GUARD_FAILURE: failure, SCENARIO_ROOT: root, SLACK_STATE_DIR: join(root, 'state'),
          } }), encoding: 'utf8', timeout: 5000,
        })
        expect(child.error).toBeUndefined(); expect(child.status).toBe(failure === 'image' ? 71 : 72)
        expect(child.stdout).toBe('image:' + entry + '\n' + (failure === 'home' ? 'home:' + entry + '\n' : ''))
        expect(child.stderr).toBe('')
        expect(existsSync(join(root, 'burst-config.json'))).toBe(false)
        expect(existsSync(join(root, 'burst-restart.out'))).toBe(false)
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
test.skipIf(existsSync('/etc/cscb-ci-image'))('image-only burst driver refuses on the host before loading package/config', () => {
  const home = mkdtempSync(join(tmpdir(), 'burst-guard-'))
  try {
    const child = runInFakeHome({ scriptPath: join(import.meta.dir, 'real-agent/burst-driver.ts'), args: ['setup', 'unused'],
      home, tools: [], timeoutMs: 5000,
    })
    expect(child.observedHomedir).toBe(home); expect(child.status).toBe(2)
    expect(child.payloadStdout).toBe('')
    expect(child.stderr).toBe('FAIL: burst-driver requires the CI image\n')
  } finally { rmSync(home, { recursive: true, force: true }) }
})
test.each(['next_step', 'after_turn'] as const)('three Held parts arrive in one exact native %s batch', timing => {
  const f = fixture(timing)
  expect(assertHeldBurst(f.held)).toHaveLength(3)
  let audits = 0
  expect(assertBurstFinal(f.held, f.final, timing, () => { audits++; return cleanAudit() })).toMatchObject({ parts: 3, timing })
  expect(audits).toBe(1)
})
test.each([
  ['one missing Held', (f: ReturnType<typeof fixture>) => { f.held.lookups.pop() }],
  ['one not found', (f: ReturnType<typeof fixture>) => { f.held.lookups[1]!.value.lookup = 'unknown' }],
  ['one already final', (f: ReturnType<typeof fixture>) => { f.held.lookups[2]!.value.result.final = true }],
  ['one merely queued', (f: ReturnType<typeof fixture>) => { f.held.lookups[1]!.value.result.class = 'queued' }],
  ['late Held', (f: ReturnType<typeof fixture>) => { f.held.lookups[2]!.at = 61 }],
  ['release before checkpoint', (f: ReturnType<typeof fixture>) => { f.held.barrier.released = true }],
  ['tool ended', (f: ReturnType<typeof fixture>) => { f.held.barrier.ended = true }],
  ['not authoritative working', (f: ReturnType<typeof fixture>) => { f.held.barrier.after.row.state = 'waiting' }],
  ['foreign Held', (f: ReturnType<typeof fixture>) => { f.held.lookups[1]!.value.result.request_id = 'other' }],
  ['oversized wrapped burst', (f: ReturnType<typeof fixture>) => { f.held.journal.find(r => r.kind === 'fixed').parts = ['x'.repeat(9600)] }],
  ['swapped Pair order', (f: ReturnType<typeof fixture>) => {
    const rows = f.held.journal, a = rows.findIndex(r => r.kind === 'submitted'), b = rows.findIndex(r => r.kind === 'submitted' && r.seq === 2)
    ;[rows[a], rows[b]] = [rows[b], rows[a]]
  }],
] as const)('Held checkpoint rejects %s', (_name, mutate) => {
  const f = fixture(); mutate(f)
  expect(() => assertHeldBurst(f.held)).toThrow()
})
test.each([
  ['split across two hand-overs with equal launch tokens', (f: ReturnType<typeof fixture>) => {
    f.final.entries = f.final.entries.filter(e => e.value.type !== 'attachment')
    f.final.entries.push(batch('next_step', [text(1)], 30), batch('next_step', [text(2), text(3)], 35))
  }],
  ['swapped order', (f: ReturnType<typeof fixture>) => {
    f.final.entries = f.final.entries.filter(e => e.value.type !== 'attachment')
    f.final.entries.push(batch('next_step', [text(2), text(1), text(3)]))
  }],
  ['foreign receipt', (f: ReturnType<typeof fixture>) => { f.final.entries.find(e => e.value.type === 'attachment')!.value.sessionId = 'foreign' }],
  ['foreign batch slot', (f: ReturnType<typeof fixture>) => {
    f.final.entries = f.final.entries.filter(e => e.value.type !== 'attachment')
    f.final.entries.push(batch('next_step', [text(1), text(2), text(3), 'foreign']))
  }],
  ['extra take-in', (f: ReturnType<typeof fixture>) => { f.final.entries.push(batch('next_step', [text(1)], 80)) }],
  ['missing take-in', (f: ReturnType<typeof fixture>) => { f.final.entries = f.final.entries.filter(e => e.value.type !== 'attachment') }],
  ['receipt before tool result', (f: ReturnType<typeof fixture>) => { f.final.entries.find(e => e.value.type === 'attachment')!.offset = 15 }],
  ['receipt after next tool', (f: ReturnType<typeof fixture>) => { f.final.entries.find(e => e.value.type === 'attachment')!.offset = 45 }],
  ['changed Conversation', (f: ReturnType<typeof fixture>) => { f.final.row.session_id = 'new-session' }],
  ['wrong completing Result', (f: ReturnType<typeof fixture>) => { f.final.lookups[1]!.value.result.request_id = 'other' }],
  ['foreign durable binding', (f: ReturnType<typeof fixture>) => { f.final.journal.find(r => r.kind === 'delivered').ad.launch_token = 'other' }],
  ['matching foreign launch in Result and queue', (f: ReturnType<typeof fixture>) => {
    f.final.lookups[0]!.value.result.launch_token = 'foreign-launch'
    f.final.journal.find(r => r.kind === 'delivered').ad.launch_token = 'foreign-launch'
  }],
  ['missing initial tool step', (f: ReturnType<typeof fixture>) => { f.final.entries = f.final.entries.filter(e => e.offset !== 1) }],
  ['extra boundary before intake', (f: ReturnType<typeof fixture>) => {
    f.final.entries.push(assistant(25, 105, [{ type: 'tool_use', name: 'Bash', id: 'extra', input: { command: 'true' } }]))
  }],
  ['intake timestamp before release checkpoint', (f: ReturnType<typeof fixture>) => {
    f.final.entries.find(e => e.value.type === 'attachment')!.at = 45
  }],
  ['missing durable completion', (f: ReturnType<typeof fixture>) => { f.final.journal.pop() }],
  ['swapped durable completions', (f: ReturnType<typeof fixture>) => { f.final.journal.push(f.final.journal.splice(9, 1)[0]) }],
] as const)('final burst rejects %s', (_name, mutate) => {
  const f = fixture(); mutate(f)
  expect(() => assertBurstFinal(f.held, f.final, 'next_step', cleanAudit)).toThrow()
})
test('turn-end wake cannot certify next_step; same-turn batch cannot certify after_turn', () => {
  const wait = fixture('after_turn'), steer = fixture()
  expect(() => assertBurstFinal(wait.held, wait.final, 'next_step', cleanAudit)).toThrow()
  expect(() => assertBurstFinal(steer.held, steer.final, 'after_turn', cleanAudit)).toThrow()
  wait.final.entries = wait.final.entries.filter(e => e.value.message?.stop_reason !== 'end_turn')
  expect(() => assertBurstFinal(wait.held, wait.final, 'after_turn', cleanAudit)).toThrow()
})
test('shared full-queue audit is required even when the local hand-over proof passes', () => {
  const f = fixture()
  expect(() => assertBurstFinal(f.held, f.final, 'next_step', () => { throw new Error('shared audit missing receipt') })).toThrow('shared audit')
  expect(() => assertBurstFinal(f.held, f.final, 'next_step', () => ({ duplicates: 1 }))).toThrow('extra take-in')
})

function typedFixture() {
  const { held } = fixture(), journal = structuredClone(held.journal)
  const entries: TranscriptEntry[] = [], calls: SwitchSnapshot['calls'] = []
  const lookups = held.lookups.map(l => ({ ...l, value: { lookup: 'found', result: {
    ...l.value.result, final: true, class: 'not_started', reason: 'delivery_switched', resend_safe: true, retry_with: 'new_id',
  } } }))
  for (const seq of held.seqs) {
    journal.push({ kind: 'refused', seq, attempt: 1, at: 80 },
      { kind: 'sent', seq, part: 1, attempt: 2, send_kind: 'text', at: 90 + 20 * seq, session_id: row.session_id },
      { kind: 'delivered', seq, part: 1, at: 100 + 20 * seq, receipt: { path: row.jsonl_path, uuid: 'typed-' + seq } })
    entries.push({ ...native(100 * seq, 95 + 20 * seq, { type: 'user', uuid: 'typed-' + seq,
      message: { role: 'user', content: text(seq) } }), kind: 'take-in', text: text(seq), uuid: 'typed-' + seq })
    calls.push({ at: 39 + seq, words: ['send-keys', '--instance-id', row.instance_id, '--text', text(seq), '--caller-uuid', 'caller', '--delivery-request-id', 'pair-' + seq] },
      { at: 90 + 20 * seq, words: ['send-keys', '--instance-id', row.instance_id, '--text', text(seq), '--no-enter'] },
      { at: 91 + 20 * seq, words: ['send-keys', '--instance-id', row.instance_id, '--key', 'Enter'] })
  }
  const snapshot: SwitchSnapshot = { row: { ...row, busy_send: 'not_covered' }, journal, entries, calls, lookups }
  return { held, snapshot }
}
test('three real Held Finals are refused then typed exactly once in FIFO in the same Conversation', () => {
  const f = typedFixture()
  expect(assertTypedSwitch(f.held, f.snapshot, cleanAudit)).toEqual({ refused: 3, typed: 3 })
})
function queuedTypedFixture() {
  const { held } = fixture(), barrier = structuredClone(held.barrier)
  barrier.gate = 'head'; barrier.entered.gate = 'head'
  barrier.before.row.busy_send = 'not_covered'; barrier.after.row.busy_send = 'not_covered'
  barrier.entries = [assistant(10, 10, [block(CUSTODY_TOOL, 'head', 'tool-head')])]
  return { before: { ...row, busy_send: 'not_covered' }, barrier,
    journal: [{ kind: 'accepted', seq: 4, received_at: 30 }, { kind: 'fixed', seq: 4, parts: ['waiting'] }] as any[] }
}
test('Typed to Busy Send keeps a waiting message in the same Conversation', () => {
  const f = queuedTypedFixture()
  expect(() => assertTypedQueue(f.before, f.journal, 4, f.barrier)).not.toThrow()
  f.barrier.entries = [] // native MCP entry can precede the transcript flush
  expect(() => assertTypedQueue(f.before, f.journal, 4, f.barrier)).not.toThrow()
})
test.each(['sent', 'submitted', 'delivered', 'submission-blocked', 'refused', 'abandoned'])(
  'waiting Typed return rejects %s before the switching Launch', kind => {
    const f = queuedTypedFixture(); f.journal.push({ kind, seq: 4 })
    expect(() => assertTypedQueue(f.before, f.journal, 4, f.barrier)).toThrow()
  })
test('waiting Typed return rejects changed Conversation, completed gate and non-working coverage', () => {
  const f = queuedTypedFixture()
  f.barrier.after.row.session_id = 'foreign'
  expect(() => assertTypedQueue(f.before, f.journal, 4, f.barrier)).toThrow()
  const g = queuedTypedFixture(); g.barrier.ended = true
  expect(() => assertTypedQueue(g.before, g.journal, 4, g.barrier)).toThrow()
  const h = queuedTypedFixture(); h.barrier.after.row.state = 'waiting'
  expect(() => assertTypedQueue(h.before, h.journal, 4, h.barrier)).toThrow()
})
test.each([
  ['not every Pair ended', (f: ReturnType<typeof typedFixture>) => { f.snapshot.lookups.pop() }],
  ['unsafe Final', (f: ReturnType<typeof typedFixture>) => { f.snapshot.lookups[1]!.value.result.resend_safe = false }],
  ['not a switch Final', (f: ReturnType<typeof typedFixture>) => { f.snapshot.lookups[1]!.value.result.reason = 'conversation_replaced' }],
  ['missing refusal', (f: ReturnType<typeof typedFixture>) => { f.snapshot.journal = f.snapshot.journal.filter(r => r.kind !== 'refused' || r.seq !== 2) }],
  ['typed before own refusal', (f: ReturnType<typeof typedFixture>) => { f.snapshot.journal.find(r => r.kind === 'refused').at = 999 }],
  ['typed twice', (f: ReturnType<typeof typedFixture>) => { f.snapshot.calls.push(f.snapshot.calls[1]!) }],
  ['duplicate Enter', (f: ReturnType<typeof typedFixture>) => { f.snapshot.calls.push(f.snapshot.calls[2]!) }],
  ['missing Enter', (f: ReturnType<typeof typedFixture>) => { f.snapshot.calls.splice(2, 1) }],
  ['duplicate take-in', (f: ReturnType<typeof typedFixture>) => { f.snapshot.entries.push(f.snapshot.entries[1]!) }],
  ['reordered take-in', (f: ReturnType<typeof typedFixture>) => { f.snapshot.entries.reverse() }],
  ['replaced Conversation', (f: ReturnType<typeof typedFixture>) => { f.snapshot.row.session_id = 'other' }],
  ['old Pair dispatched again', (f: ReturnType<typeof typedFixture>) => { f.snapshot.calls.push(f.snapshot.calls[0]!) }],
  ['foreign receipt', (f: ReturnType<typeof typedFixture>) => { f.snapshot.entries[1]!.path = '/foreign/session.jsonl' }],
] as const)('multi-Held switch rejects %s', (_name, mutate) => {
  const f = typedFixture(); mutate(f)
  expect(() => assertTypedSwitch(f.held, f.snapshot, cleanAudit)).toThrow()
})

function legacyFixture() {
  const f = fixture()
  const beforeJournal = f.held.journal.filter(r => r.kind !== 'submitted')
  const sent = { kind: 'sent', seq: 1, attempt: 1, part: 1, send_kind: 'text', at: 40, session_id: 'previous-session' }
  beforeJournal.push(sent)
  const snapshot: SwitchSnapshot = { ...f.final, calls: [1, 2, 3].map(seq => ({ at: 39 + seq,
    words: ['send-keys', '--instance-id', row.instance_id, '--text', text(seq), '--delivery-request-id', 'pair-' + seq] })) }
  snapshot.journal.push(sent)
  return { before: { row: { ...row, session_id: 'previous-session', busy_send: 'not_covered' }, journal: beforeJournal, seqs: [1, 2, 3] }, snapshot }
}
test('previous-session legacy sent head submits covered and every successor follows', () => {
  const f = legacyFixture()
  expect(() => assertLegacySwitch(f.before, f.snapshot, cleanAudit)).not.toThrow()
})
test.each([
  ['same-session legacy head', (f: ReturnType<typeof legacyFixture>) => { f.before.row.session_id = row.session_id; f.before.journal.at(-1)!.session_id = row.session_id }],
  ['already-receipted head', (f: ReturnType<typeof legacyFixture>) => { f.before.journal.push({ kind: 'delivered', seq: 1 }) }],
  ['successor passed pending head', (f: ReturnType<typeof legacyFixture>) => { f.before.journal.push({ kind: 'sent', seq: 2 }) }],
  ['head never submitted covered', (f: ReturnType<typeof legacyFixture>) => { f.snapshot.journal = f.snapshot.journal.filter(r => r.kind !== 'submitted' || r.seq !== 1) }],
  ['later part typed', (f: ReturnType<typeof legacyFixture>) => { f.snapshot.journal.push({ kind: 'sent', seq: 2 }) }],
  ['reordered covered handover', (f: ReturnType<typeof legacyFixture>) => {
    f.snapshot.entries = f.snapshot.entries.filter(e => e.value.type !== 'attachment')
    f.snapshot.entries.push(batch('next_step', [text(2), text(1), text(3)]))
  }],
] as const)('legacy switch rejects %s', (_name, mutate) => {
  const f = legacyFixture(); mutate(f)
  expect(() => assertLegacySwitch(f.before, f.snapshot, cleanAudit)).toThrow()
})
test('switch back requires actual coverage, same Conversation, own Final and shared exact audit', () => {
  const f = legacyFixture(), s = f.snapshot
  s.journal = s.journal.filter(r => r.seq === 1)
  s.lookups = s.lookups.slice(0, 1)
  s.entries = [batch('next_step', [text(1)])]
  expect(() => assertCoveredReturn(row, s, 1, cleanAudit)).not.toThrow()
  expect(() => assertCoveredReturn(row, s, 1, () => ({ duplicates: 1 }))).toThrow()
  s.row = { ...row, busy_send: 'not_covered' }
  expect(() => assertCoveredReturn(row, s, 1, cleanAudit)).toThrow()
})
test('switch back forbids even a same-Pair repeat call for already completed parts', () => {
  const { snapshot: before } = typedFixture(), after = structuredClone(before)
  after.row.busy_send = 'covered'
  expect(() => assertNoCompletedResend(before, after, [1, 2, 3])).not.toThrow()
  after.calls.push({ ...after.calls[0]!, at: 999 })
  expect(() => assertNoCompletedResend(before, after, [1, 2, 3])).toThrow('resent')
  after.calls.pop(); after.journal.push({ kind: 'sent', seq: 1, at: 999 })
  expect(() => assertNoCompletedResend(before, after, [1, 2, 3])).toThrow('reopened')
})
const usage = 'duplicates: 0\ntokens: {"input":2,"output":3,"cache_read":0,"cache_creation":1}\n'
test('all four burst legs and both switch legs contribute once to matrix accounting', () => {
  expect(combineBurstReports('burst', [usage, usage, usage, usage])).toMatchObject({ duplicates: 0, tokens: { input: 8, output: 12 } })
  expect(combineBurstReports('switch', [usage, usage])).toMatchObject({ duplicates: 0, tokens: { input: 4, output: 6 } })
  for (const logs of [[usage], [usage, ''], [usage, usage, usage], [usage + usage, usage]]) {
    expect(() => combineBurstReports('burst', logs)).toThrow()
    expect(() => combineBurstReports('switch', logs)).toThrow()
  }
})
function dryLeg(script: string, leg: string) {
  const root = mkdtempSync(join(tmpdir(), 'burst-dry-'))
  try {
    // Execute the real entry body; replace only its sourced I/O boundary with
    // inert shell functions. No image, HOME, AD, native or model launch runs.
    const marker = join(root, 'ci-image')
    writeFileSync(marker, '')
    const source = readFileSync(join(import.meta.dir, 'real-agent', script), 'utf8')
      .replaceAll('/etc/cscb-ci-image', marker).replace(/^source .*$/gm, ':')
    const stubs = `
burst_prepare() { printf 'prepare %s %s\\n' "$1" "$2"; REAL_KEY=key; SERVER_PID=123; SCENARIO_AD_SHIM_LOG="$DRY_ROOT/ad.log"; }
burst_matrix() { return 8; }
burst_ctl() { printf 'ctl %s\\n' "$*"; }
burst_seed() { printf 'seed\\n'; }
burst_push() { printf 'push %s\\n' "$1"; }
burst_confirm() { printf 'confirm %s\\n' "$1"; }
burst_restart() { printf 'restart\\n'; }
real_prove_resume() { printf 'resume %s\\n' "$*"; }
real_wait_delivery() { printf 'delivery %s\\n' "$*"; }
real_wait_idle() { :; }
real_wait_launch() { :; }
real_finish() { :; }
real_fault() { printf 'fault %s\\n' "$*"; }
start_server() { printf 'start\\n'; }
stop_server() { printf 'stop %s\\n' "$*"; }
wait_until() { shift 2; "$@"; }
fail() { exit 9; }
`
    return spawnSync('bash', ['-c', stubs + source, 'burst-dry', leg], {
      env: hostSafeChildEnv(root, { tools: ['bash'], extras: { DRY_ROOT: root } }), encoding: 'utf8', timeout: 5000,
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
}
test.each(['next_step-fresh', 'next_step-resume', 'after_turn-fresh', 'after_turn-resume'])(
  'burst shell dry run retains three Held admissions before gate release: %s', leg => {
    const run = dryLeg('test-109-fmk-real-burst.sh', leg)
    expect(run.error).toBeUndefined(); expect(run.status).toBe(0); expect(run.stderr).toBe('')
    const lines = run.stdout.split('\n')
    expect(lines.filter(l => l.startsWith('push '))).toEqual(['push 1', 'push 2', 'push 3'])
    expect(lines.indexOf('push 3')).toBeLessThan(lines.indexOf('ctl held'))
    expect(lines.indexOf('ctl held')).toBeLessThan(lines.indexOf('ctl release seed'))
    expect(lines.indexOf('ctl head')).toBeLessThan(lines.indexOf('ctl release head'))
    expect(lines.indexOf('ctl release head')).toBeLessThan(lines.indexOf('ctl final'))
    expect(lines.filter(l => l === 'resume key busy_send')).toHaveLength(leg.endsWith('resume') ? 1 : 0)
  })
test('switch shell dry run retains both switches and the legacy in-flight precondition', () => {
  const multi = dryLeg('test-110-fmk-real-delivery-switch.sh', 'multi-held')
  expect(multi.status).toBe(0); expect(multi.stderr).toBe('')
  expect(multi.stdout).toContain('ctl held\nconfirm typed\nctl held\nrestart\ndelivery key 3\nctl typed')
  expect(multi.stdout).toContain('ctl typed-seed\nctl typed-head\npush 4\nctl queued-return\nconfirm busy_send\nctl queued-return\nrestart\ndelivery key 4\nctl return')
  const legacy = dryLeg('test-110-fmk-real-delivery-switch.sh', 'legacy')
  expect(legacy.status).toBe(0); expect(legacy.stderr).toBe('')
  expect(legacy.stdout).toContain('fault send-keys no_enter swallow 99999')
  expect(legacy.stdout).toContain('ctl legacy-before\nconfirm busy_send\nstop --stop-bots\nstart')
  expect(legacy.stdout).toContain('ctl legacy-final')
})
