import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { expectedPostTidySetAsideLines, expectedSetAsideLines } from './integration/fixtures/downgrade-set-aside.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX } from './test-helpers/credentials.ts'
import { REPLY_REMINDER_POLL_MS } from '../src/reply-reminder.ts'

type Row = Record<string, unknown>
const journal = (rows: Row[]) => rows.map(row => JSON.stringify({ v: 1, ...row })).join('\n') + '\n'
const decisions = [
  { kind: 'released', seq: 1, at: 1 },
  { kind: 'hold-withdrawn', seq: 2, at: 1 },
  { kind: 'parked', seq: 3, at: 1 },
]
const fixed = (seq: number, parts = ['scenario one', 'scenario two']) => ({ kind: 'fixed', seq, parts })
const submitted = (seq: number, part: number, attempt = part) => ({
  kind: 'submitted', seq, part, attempt, at: 1, caller_uuid: 'fixture-caller',
  delivery_request_id: `fixture-${attempt}`, instance_id: 'fixture-instance', session_id: 'fixture-session',
})
const delivered = (seq: number, part: number) => ({ kind: 'delivered', seq, part, at: 2, receipt: { path: '/fixture/transcript', offset: part } })
const covered = [...decisions, fixed(4), submitted(4, 1), delivered(4, 1), submitted(4, 2), delivered(4, 2)]

// Kind list pinned to v0.18.0:src/delivery-queue.ts isQueueRecord, lines 137-161.
// These controls model only the kind discriminator; test-40 still executes that release's real parser.
const earlierKinds = ['accepted', 'fixed', 'sent', 'delivered', 'refused', 'reply-reminder', 'noticed']
const rejectedLines = (rows: Row[]) => rows.flatMap((row, i) =>
  typeof row.kind === 'string' && earlierKinds.includes(row.kind) ? [] : [i + 1])
const nonStringKinds: readonly (readonly [string, unknown])[] = [
  ['decision array', ['released']], ['withdrawn decision array', ['hold-withdrawn']],
  ['parked decision array', ['parked']], ['decision number', 1],
  ['submitted array', ['submitted']], ['submitted number', 2],
]

const downgradeScript = () => readFileSync(join(import.meta.dir, 'integration/test-40-fmk-real-downgrade.sh'), 'utf8')
function scriptBlock(script: string, first: string, last: string): string {
  const start = script.indexOf(first), end = script.indexOf(last, start + first.length)
  expect(start).toBeGreaterThan(-1); expect(end).toBeGreaterThan(start)
  return script.slice(start, end)
}

// Original job-2/job-3 rejected lines 9/8 become 4/3 after removing only
// the five completed compact-key rows. Boundary/checkpoints are reconstructed
// from the final journals and shutdown timestamps; they were not exported.
test.each([
  ['job-2', 3, 4], ['job-2 late checkpoint', 4, 4], ['job-3', 4, 3],
] as const)('post-tidy item-state regression: %s', (shape, checkpointCount, rejected) => {
  const name = shape.startsWith('job-2') ? 'job-2' : 'job-3'
  const final = readFileSync(join(import.meta.dir, 'fixtures/downgrade-set-aside', name + '.jsonl'), 'utf8')
  assertNoLeak({ journal: final })
  const rows: Row[] = final.trimEnd().split('\n').map(line => JSON.parse(line))
  const boundary = rows.filter(row => row.kind !== 'delivered' && (name === 'job-3' || row.kind !== 'submitted'))
  expect(expectedPostTidySetAsideLines(final, journal(boundary), journal(rows.slice(0, checkpointCount)))).toEqual([rejected])
})

test.each(['full records', 'compact key'] as const)('post-tidy rejects a surviving submission delivered at the boundary: %s', shape => {
  const rows = [{ kind: 'accepted', seq: 4 }, fixed(4), submitted(4, 1), delivered(4, 1), submitted(4, 2), delivered(4, 2)]
  const boundary = shape === 'compact key' ? [{ kind: 'accepted', seq: 4, compact: 'key', delivered_at: 2 }] : rows
  expect(expectedPostTidySetAsideLines(journal(rows), journal(boundary), journal(rows))).toEqual([])
  expect(rejectedLines(rows)).not.toEqual([])
})

test.each(['stable', 'sleep', 'drain', 'snapshot', 'after-stable', 'undelivered', 'never-stable'])(
  'test-40 retries a full reminder interval after the last journal change: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'downgrade-settle-'))
  try {
    const script = downgradeScript(), queue = join(root, 'queue.jsonl')
    writeFileSync(queue, journal([{ kind: 'accepted', seq: 1 }]))
    const functions = scriptBlock(script, '\ncopy_tidy_boundary() {', '\nquarantined()')
    const window = scriptBlock(script, '\n# src/reply-reminder.ts exports', '\njq -se')
    const result = spawnSync('bash', ['-c', `set -euo pipefail
mutated=0
change() { printf '\\n' >> "$QUEUE_JOURNAL"; printf 'change\\n' >> "$HOME/trace"; mutated=1; }
printed() { [[ "$1" == REPLY_REMINDER_POLL_MS ]]; printf '%s' "$POLL_MS"; }
sleep() { printf 'sleep:%s\\n' "$1" >> "$HOME/trace"; if [[ "$MODE" == never-stable || ( "$MODE" == sleep && "$mutated" == 0 ) ]]; then change; fi; }
cmp() {
  local result=0
  command cmp "$@" || result=$?
  if [[ "$result" == 0 && "$MODE" == after-stable && "$mutated" == 0 ]]; then change; fi
  return "$result"
}
queue_all_delivered() {
  if [[ "$MODE" == drain && "$mutated" == 0 ]]; then change; fi
  [[ "$MODE" != undelivered ]]
}
shared_queue_snapshot() {
  cp -- "$QUEUE_JOURNAL" "$1"
  if [[ "$MODE" == snapshot && "$mutated" == 0 ]]; then change; fi
}
wait_until() {
  local limit="$1" reason="$2" lap
  shift 2
  for lap in 1 2 3; do if "$@"; then return 0; fi; done
  printf 'FAIL: %s (not within %ss)\\n' "$reason" "$limit" >&2
  return 1
}
${functions}
${window}
printf 'stop\\n' >> "$HOME/trace"
`], { encoding: 'utf8', timeout: 3000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'cp', 'cmp'], extras: {
        EVIDENCE: root, QUEUE_JOURNAL: queue, REAL_KEY: 'control', POLL_MS: String(REPLY_REMINDER_POLL_MS), MODE: mode,
      } }),
    })
    const fails = ['undelivered', 'never-stable'].includes(mode)
    expect(result.error).toBeUndefined(); expect(result.status).toBe(fails ? 1 : 0)
    const trace = readFileSync(join(root, 'trace'), 'utf8').trimEnd().split('\n')
    const sleeps = trace.filter(line => line.startsWith('sleep:'))
    expect(sleeps).toHaveLength(fails ? 3 : mode === 'stable' ? 1 : 2)
    for (const sleep of sleeps) expect(Number(sleep.split(':')[1]) * 1000).toBeGreaterThan(REPLY_REMINDER_POLL_MS)
    expect(result.stdout).toBe('')
    if (fails) {
      expect(trace).not.toContain('stop')
      expect(result.stderr).toBe('FAIL: queue never settled across the reply-reminder poll before tidy (not within 180s)\n')
    } else {
      expect(result.stderr).toBe(''); expect(trace.at(-1)).toBe('stop')
      expect(trace.lastIndexOf(sleeps.at(-1)!)).toBeGreaterThan(trace.lastIndexOf('change'))
      expect(readFileSync(join(root, 'queue-settle.jsonl'), 'utf8')).toBe(readFileSync(queue, 'utf8'))
      expect(readFileSync(join(root, 'queue-before-tidy.jsonl'), 'utf8')).toBe(readFileSync(queue, 'utf8'))
    }
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([0, 1])('test-40 exports both redacted snapshots only on failure: status=%s', status => {
  const root = mkdtempSync(join(tmpdir(), 'downgrade-export-'))
  try {
    const output = join(root, 'export'), secret = fakeToken(BOT_TOKEN_PREFIX, 'downgrade-export')
    const names = ['queue-tidy-boundary.jsonl', 'queue-tidied.jsonl']
    const content = journal([{ kind: 'accepted', seq: 1, text: secret }])
    for (const name of names) writeFileSync(join(root, name), content)
    const hook = scriptBlock(downgradeScript(), '\nexport_downgrade_evidence() {', '\nprinted()')
    const result = spawnSync('bash', ['-c', `set -euo pipefail
on_failure() { [[ "$1" == export_downgrade_evidence ]]; }
${hook}
export_downgrade_evidence "$STATUS"
`], { encoding: 'utf8', timeout: 3000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'bun'], extras: { EVIDENCE: root, REAL_AGENT_EVIDENCE_DIR: output,
        SCENARIO_FIXTURES: join(import.meta.dir, 'integration/fixtures'), STATUS: String(status), TEST_SECRET: secret } }),
    })
    expect(result.error).toBeUndefined(); expect(result.status).toBe(0)
    expect(result.stdout).toBe(''); expect(result.stderr).toBe('')
    const retained: string[] = []
    for (const name of names) {
      const file = join(output, 'downgrade-evidence', name)
      if (status === 0) expect(existsSync(file)).toBe(false)
      else {
        const kept = readFileSync(file, 'utf8')
        expect(kept).toBe(content.replaceAll(secret, '[redacted]'))
        retained.push(kept)
      }
    }
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr, retained })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test-40 lane 2a retains redacted failure snapshots in its log after cleanup', () => {
  const root = mkdtempSync(join(tmpdir(), 'downgrade-lane2a-')), evidence = join(root, 'scenario')
  try {
    mkdirSync(evidence)
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'downgrade-lane2a')
    const content = journal([{ kind: 'accepted', seq: 1, text: secret }])
    for (const name of ['queue-tidy-boundary.jsonl', 'queue-tidied.jsonl']) writeFileSync(join(evidence, name), content)
    const hook = scriptBlock(downgradeScript(), '\nexport_downgrade_evidence() {', '\nprinted()')
    const result = spawnSync('bash', ['-c', `set -euo pipefail
on_failure() { [[ "$1" == export_downgrade_evidence ]]; }
${hook}
cleanup() { local status=$?; export_downgrade_evidence "$status"; rm -rf -- "$EVIDENCE"; }
trap cleanup EXIT
exit 7
`], { encoding: 'utf8', timeout: 3000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'bun', 'rm'], extras: { EVIDENCE: evidence,
        SCENARIO_FIXTURES: join(import.meta.dir, 'integration/fixtures'), TEST_SECRET: secret } }),
    })
    expect(result.error).toBeUndefined(); expect(result.status).toBe(7); expect(existsSync(evidence)).toBe(false)
    const log = join(root, 'test-40.log')
    writeFileSync(log, result.stdout + result.stderr) // Ordinary runner's retained stdout/stderr contract.
    const retained = readFileSync(log, 'utf8')
    for (const name of ['queue-tidy-boundary.jsonl', 'queue-tidied.jsonl']) {
      expect(retained).toContain(`--- BEGIN downgrade-evidence/${name} ---\n${content.replaceAll(secret, '[redacted]')}--- END downgrade-evidence/${name} ---`)
    }
    expect(result.stderr).toBe('')
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr, retained })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['covered', 'no-later-records', 'pre-tidy', 'in-tidy-snapshot', 'undelivered', 'other-kind', 'unknown-kind', 'non-string-kind',
  'refused-accepted', 'reader-failed', 'bad-boundary'])('test-40 post-tidy shell check: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'downgrade-post-tidy-'))
  try {
    const script = downgradeScript(), boundary = [{ kind: 'accepted', compact: 'allocation', seq: mode === 'pre-tidy' ? 4 : 3 }]
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'post-tidy-private')
    const rows: Row[] = mode === 'no-later-records' ? [...boundary] : [...boundary,
      { kind: 'accepted', seq: 4, source: 'interject', reminder_for: 1, text: secret }, fixed(4),
      submitted(4, 1), delivered(4, 1), submitted(4, 2), ...(mode === 'undelivered' ? [] : [delivered(4, 2)])]
    if (mode === 'other-kind') rows.push({ kind: 'released', seq: 5, at: 2 })
    if (mode === 'unknown-kind') rows.push({ kind: secret + '\nforged-line', seq: secret, reminder_for: { text: secret }, text: secret, key: { chat_id: secret, ts: secret } })
    if (mode === 'non-string-kind') rows.push({ kind: ['submitted'], seq: 5 })
    if (mode === 'refused-accepted') rows.push({ kind: 'accepted', seq: 5, text: secret })
    const rejected = [...rejectedLines(rows), ...(mode === 'refused-accepted' ? [rows.length] : [])]
    writeFileSync(join(root, 'queue.jsonl'), journal(rows))
    writeFileSync(join(root, 'queue-tidy-boundary.jsonl'), mode === 'bad-boundary' ? '{' : journal(mode === 'pre-tidy' ? rows : boundary))
    writeFileSync(join(root, 'queue-tidied.jsonl'), journal(mode === 'in-tidy-snapshot' ? [...boundary, submitted(4, 1)] : boundary))
    const diagnostic = script.includes('\ntidied_failure() {') ? scriptBlock(script, '\ntidied_failure() {', '\ndowngrade_coverage() {') : ''
    const check = scriptBlock(script, '\nearlier_rejected_lines "${QUEUE_JOURNAL}" > "${EVIDENCE}/tidied-rejected-lines"', '\nrestore_pre_tidy_queue')
    const result = spawnSync('bash', ['-c', `set -euo pipefail
fail() { printf 'FAIL: %s\\n' "$*" >&2; exit 1; }
earlier_rejected_lines() { [[ "$MODE" != reader-failed ]] || return 1; printf '%s' "$REJECTED"; }
${diagnostic}
${check}
`], { encoding: 'utf8', timeout: 3000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'bun', 'cmp'], extras: { EVIDENCE: root, QUEUE_JOURNAL: join(root, 'queue.jsonl'),
        SCENARIO_FIXTURES: join(import.meta.dir, 'integration/fixtures'), MODE: mode, REJECTED: rejected.map(n => `${n}\n`).join('') } }),
    })
    expect(result.error).toBeUndefined()
    const passes = ['covered', 'no-later-records', 'in-tidy-snapshot'].includes(mode)
    expect(result.status).toBe(passes ? 0 : 1)
    if (passes) {
      expect(result.stdout).toBe(''); expect(result.stderr).toBe('')
      expect(readFileSync(join(root, 'tidied-expected-lines'), 'utf8')).toBe(rejected.map(n => `${n}\n`).join(''))
    } else {
      const expected = mode === 'reader-failed' ? [] : rejected.map(line => {
        const row = rows[line - 1], kind = [...earlierKinds, 'submitted', 'released'].includes(row.kind as string) ? row.kind : 'other'
        return `recorded: downgrade rejected line=${line} kind=${kind} seq=${Number.isSafeInteger(row.seq) ? row.seq : 'unknown'} reminder_for=${Object.hasOwn(row, 'reminder_for') ? 'yes' : 'no'}`
      })
      expect(result.stdout).toBe(expected.map(line => line + '\n').join(''))
      expect(result.stderr).toMatch(/^FAIL: (?:earlier queue reader failed|invalid post-tidy set-aside expectation|earlier release cannot read a tidied queue record)\n$/)
    }
    expect(result.stdout + result.stderr).not.toContain(secret); assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test-40 refused-record diagnostic projects only fixed safe metadata fields', () => {
  const diagnostic = scriptBlock(downgradeScript(), '\ntidied_failure() {', '\ndowngrade_coverage() {')
  expect([...new Set([...diagnostic.matchAll(/row(?:\?\.|\.)([a-z_]+)/g)].map(match => match[1]))].sort()).toEqual(['kind', 'seq'])
  expect(diagnostic).toContain('Object.hasOwn(row, "reminder_for") ? "yes" : "no"')
  expect(diagnostic).toContain('kinds.includes(row?.kind) ? row.kind : "other"')
  expect(diagnostic).toContain('Number.isSafeInteger(row?.seq) && row.seq >= 0 ? row.seq : "unknown"')
  expect(diagnostic).toContain('console.log(`recorded: downgrade rejected line=${line} kind=${kind} seq=${seq} reminder_for=${reminder}`)')
  expect(diagnostic.match(/console\.log\(/g)).toHaveLength(2)
  expect(diagnostic).toContain('2>/dev/null || true')
})

test.each([false, true])('test-40 pre-tidy drain is feasible with resolved holds; reminder delivered=%s', reminderDelivered => {
  const root = mkdtempSync(join(tmpdir(), 'downgrade-pre-tidy-'))
  try {
    const rows = [{ kind: 'accepted', seq: 1, hold: { on: 'memory' } }, fixed(1), { kind: 'released', seq: 1, at: 1 }, delivered(1, 1), delivered(1, 2),
      { kind: 'accepted', seq: 2, hold: { on: 'memory' } }, { kind: 'hold-withdrawn', seq: 2, at: 1 },
      { kind: 'accepted', seq: 3, reminder_for: 1 }, ...(reminderDelivered ? [fixed(3), delivered(3, 1), delivered(3, 2)] : [])]
    writeFileSync(join(root, 'queue.jsonl'), journal(rows))
    const check = scriptBlock(downgradeScript(), '\nall_delivered_in() {', '\nqueue_all_delivered() {')
    const result = spawnSync('bash', ['-c', check + '\nall_delivered_in "$HOME/queue.jsonl"'], { encoding: 'utf8', timeout: 3000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'python3'] }) })
    expect(result.error).toBeUndefined(); expect(result.status).toBe(reminderDelivered ? 0 : 1)
    expect(result.stdout).toBe(''); expect(result.stderr).toBe('')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test-40 drains around AD idle before snapshot/stop and records the stopped allocation boundary', () => {
  const script = downgradeScript(), settle = scriptBlock(script,
    "echo 'recorded: R55 step 1 every Thread Memory outage report followed by recovered'", "echo 'recorded: R55 step 1 restart tidied the queue at start'")
  const steps = ["wait_until 180 'received items were not all delivered before tidy' queue_all_delivered", 'real_wait_idle "${REAL_KEY}"',
    "wait_until 180 'queue never settled across the reply-reminder poll before tidy' copy_tidy_boundary",
    '\nstop_server\n', 'cp -- "${QUEUE_JOURNAL}" "${EVIDENCE}/queue-tidy-boundary.jsonl"', '\nstart_server --live\n', "wait_until 30 'restart did not tidy the queue' queue_tidied"]
  let offset = -1
  for (const step of steps) { const next = settle.indexOf(step, offset + 1); expect(next).toBeGreaterThan(offset); offset = next }
})

test('pinned earlier kind model rejects non-string kinds without coercion', () => {
  const rows = [...earlierKinds.map(kind => ({ kind: [kind] })), { kind: 1 }]
  expect(rejectedLines(rows)).toEqual(rows.map((_, i) => i + 1))
})

test.each(nonStringKinds)('non-string kind is never expected: %s', (_, kind) => {
  const rows = [...covered, { ...submitted(4, 1), kind }]
  expect(expectedSetAsideLines(journal(rows))).not.toContain(rows.length)
  expect(expectedSetAsideLines(journal(rows))).not.toEqual(rejectedLines(rows))
})

test('covered pre-tidy journal includes every fully delivered submitted line alongside hold decisions', () => {
  expect(expectedSetAsideLines(journal(covered))).toEqual(rejectedLines(covered))
})

test('non-covered pre-tidy journal retains exactly the decision-only expectation', () => {
  const rows = [...decisions, fixed(4), delivered(4, 1), delivered(4, 2)]
  expect(expectedSetAsideLines(journal(rows))).toEqual([1, 2, 3])
  expect(expectedSetAsideLines(journal(rows))).toEqual(rejectedLines(rows))
})

test.each([
  ['partly delivered', [fixed(4), submitted(4, 1), delivered(4, 1)]],
  ['undelivered', [fixed(4), submitted(4, 1)]],
  ['missing fixed', [submitted(4, 1), delivered(4, 1)]],
  ['other seq delivered', [fixed(4), submitted(4, 1), delivered(5, 1), delivered(5, 2)]],
  ['duplicate part receipts', [fixed(4), submitted(4, 1), delivered(4, 1), delivered(4, 1)]],
] as const)('rejects a covered submission: %s', (_, rows) => {
  expect(() => expectedSetAsideLines(journal([...decisions, ...rows])))
    .toThrow('earlier release would set aside a covered submission of an undelivered item')
})

test('delivery is per seq and part, independent of submitted attempt numbers', () => {
  const rows = [...decisions, fixed(4), submitted(4, 1, 7), submitted(4, 1, 8),
    submitted(4, 2, 9), delivered(4, 2), delivered(4, 1), fixed(5, ['third']), submitted(5, 1, 10), delivered(5, 1)]
  expect(expectedSetAsideLines(journal(rows))).toEqual(rejectedLines(rows))
})

test.each(['released-extra', 'submitted-extra', 'unknown'])('unexpected rejected kind %s is never expected', kind => {
  const rows = [...covered, { ...submitted(4, 1), kind }]
  expect(expectedSetAsideLines(journal(rows))).not.toContain(rows.length)
  expect(expectedSetAsideLines(journal(rows))).not.toEqual(rejectedLines(rows))
})

test.each([
  ['covered', covered, undefined, false],
  ['non-covered', decisions, undefined, false],
  ['released-extra', [...covered, { kind: 'released-extra', seq: 4 }], undefined, true],
  ['submitted-extra', [...covered, { kind: 'submitted-extra', seq: 4 }], undefined, true],
  ['undelivered', [...decisions, fixed(4), submitted(4, 1)], undefined, true],
  ['no rejected lines', covered, '', true],
  ['reader failed', covered, '', true],
  ['expected file unopenable', covered, undefined, true],
  ...nonStringKinds.map(([label, kind]) => [label, [...covered, { ...submitted(4, 1), kind }], undefined, true] as const),
] as const)('test-40 set-aside shell check: %s', (mode, rows, override, fails) => {
  const root = mkdtempSync(join(tmpdir(), 'downgrade-set-aside-'))
  try {
    const script = readFileSync(join(import.meta.dir, 'integration/test-40-fmk-real-downgrade.sh'), 'utf8')
    const start = script.indexOf('\nset_aside_failure() {')
    // The current-release Agent-removal leg computes SEAL before downgrade.
    // Stop after SET_ASIDE is populated, before the unrelated snapshot hash.
    const end = script.indexOf('\nsha256sum "${THREAD_JOURNAL}"', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const text = journal([...rows]), preTidy = join(root, 'queue-pre-tidy.jsonl')
    writeFileSync(preTidy, text)
    const rejected = override ?? rejectedLines([...rows]).map(n => `${n}\n`).join('')
    if (mode === 'expected file unopenable') {
      mkdirSync(join(root, 'decision-lines'))
      writeFileSync(join(root, 'set-aside-lines'), rejected)
    }
    const result = spawnSync('bash', ['-c', `set -euo pipefail
fail() { printf 'FAIL: %s\\n' "$*" >&2; exit 1; }
earlier_rejected_lines() {
  if [[ "$MODE" == 'reader failed' ]]; then return 1; fi
  printf '%s' "$REJECTED"
}
${script.slice(start, end)}
printf 'SET_ASIDE=%s\\n' "\${SET_ASIDE[*]}"
`], { encoding: 'utf8', timeout: 3000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'bun', 'cat', 'cmp'], extras: {
        EVIDENCE: root, PRE_TIDY: preTidy, SCENARIO_FIXTURES: join(import.meta.dir, 'integration/fixtures'),
        MODE: mode, REJECTED: rejected,
      } }),
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(fails ? 1 : 0)
    if (fails) {
      for (const name of ['set-aside-lines', 'decision-lines', 'queue-pre-tidy.jsonl']) {
        expect(result.stdout).toContain(`--- BEGIN ${name} ---`)
        expect(result.stdout).toContain(`--- END ${name} ---`)
        if (mode === 'expected file unopenable' && name === 'decision-lines') continue
        const content = readFileSync(join(root, name), 'utf8')
        expect(result.stdout).toContain(`--- BEGIN ${name} ---\n${content}\n--- END ${name} ---`)
      }
      expect(result.stdout).toContain(text)
      if (mode === 'undelivered') expect(result.stderr).toContain('earlier release would set aside a covered submission of an undelivered item')
    } else {
      expect(result.stdout).toBe(`SET_ASIDE=${rejectedLines([...rows]).join(' ')}\n`)
      expect(readFileSync(join(root, 'decision-lines'), 'utf8')).toBe(rejected)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})
