import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { expectedSetAsideLines } from './integration/fixtures/downgrade-set-aside.ts'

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
