import { expect, test } from 'bun:test'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { downgradeCoverage, coveredDowngradeLimit, undeliveredSeqs } from './integration/fixtures/downgrade-covered-limit.ts'

const before = [
  { kind: 'accepted', seq: 1 }, { kind: 'fixed', seq: 1, parts: ['done'] },
  { kind: 'delivered', seq: 1, part: 1, at: 1 },
  { kind: 'accepted', seq: 2, hold: { on: 'memory' } },
  { kind: 'accepted', seq: 3, hold: { on: 'post' } }, { kind: 'released', seq: 3 },
]
const sent = (seq: number, attempt = 4) => ({ kind: 'sent', seq, part: 1, attempt, at: 10 })
const refused = (seq: number, attempt = 4) => ({ kind: 'refused', seq, attempt, at: 11 })
const refusedBoth = [sent(2), refused(2), sent(3), refused(3)]

test.each([
  ['covered', 'covered'], [undefined, 'not-covered'], ['not_covered', 'not-covered'], ['other', 'not-covered'],
] as const)('coverage selection: %s', (busy_send, expected) => {
  expect(downgradeCoverage(JSON.stringify({ instance_id: 'fixture-persona', busy_send }))).toBe(expected)
})
test.each(['', '{', 'null', '[]', '{}', '{"error":"unreadable"}'])('unreadable AD row fails closed: %s', row => {
  expect(() => downgradeCoverage(row)).toThrow()
})
test('pending items include waiting and decided items, excluding fully delivered and compacted keys', () => {
  expect(undeliveredSeqs([...before, { kind: 'accepted', seq: 4, compact: 'key' }])).toEqual([2, 3])
})
test('covered limit accepts sent then refused with matching attempts for every waiting item', () => {
  expect(coveredDowngradeLimit(before, [...before, ...refusedBoth])).toBe(true)
})
test.each([
  ['waiting item delivered', [...refusedBoth, { kind: 'delivered', seq: 2, part: 1, at: 12 }]],
  ['no matching sent', [refused(2), sent(3), refused(3)]],
  ['still pending', [sent(2), sent(3), refused(3)]],
  ['mismatched attempt', [sent(2), refused(2, 5), sent(3), refused(3)]],
  ['refusal before sent', [refused(2), sent(2), sent(3), refused(3)]],
  ['other item false delivery', [...refusedBoth, { kind: 'delivered', seq: 1, part: 2, at: 12 }]],
])('covered limit rejects %s', (_, extra) => {
  expect(coveredDowngradeLimit(before, [...before, ...extra])).toBe(false)
})
test('covered limit fails on a lost pending acceptance or empty workload', () => {
  expect(coveredDowngradeLimit(before, [...before.filter(r => r.seq !== 2), ...refusedBoth])).toBe(false)
  expect(() => coveredDowngradeLimit(before.slice(0, 3), before.slice(0, 3))).toThrow()
})
test('a pre-start refusal cannot stand in for the earlier release attempt', () => {
  const baseline = [...before, ...refusedBoth]
  expect(coveredDowngradeLimit(baseline, baseline)).toBe(false)
  expect(coveredDowngradeLimit(baseline, [...baseline, refused(2, 5), refused(3, 5)])).toBe(false)
  expect(coveredDowngradeLimit(baseline, [...baseline, sent(2, 5), refused(2, 5), sent(3, 5), refused(3, 5)])).toBe(true)
})

test.each(['covered', 'not-covered', 'unreadable'])('real shell coverage and post-upgrade drain: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'downgrade-limit-'))
  try {
    const script = readFileSync(join(import.meta.dir, 'integration/test-40-fmk-real-downgrade.sh'), 'utf8')
    const start = script.indexOf('\ndowngrade_coverage() {')
    const end = script.indexOf('\n# End covered downgrade helpers', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const result = spawnSync('bash', ['-c', `set -euo pipefail
fail() { printf 'FAIL: %s\\n' "$*" >&2; exit 1; }
real_instance() { printf 'fixture-persona'; }
real_ad() {
  [[ "$*" == 'get --instance-id fixture-persona' ]] || exit 2
  if [[ "$MODE" == unreadable ]]; then return 1; fi
  if [[ "$MODE" == covered ]]; then printf '{"instance_id":"fixture-persona","busy_send":"covered"}';
  else printf '{"instance_id":"fixture-persona"}'; fi
}
shared_wait_queue_drained() { printf 'DRAIN:%s\\n' "$*"; }
${script.slice(start, end)}
DOWNGRADE_COVERAGE="$(downgrade_coverage)" || fail 'cannot read downgrade coverage'
downgrade_upgrade_drain
`], { encoding: 'utf8', timeout: 3000, env: hostSafeChildEnv(root, { tools: ['bash', 'bun'], extras: {
      MODE: mode, REAL_KEY: 'fixture-key', PRE_TIDY_SNAPSHOT: '/fixture/original',
      SCENARIO_FIXTURES: join(import.meta.dir, 'integration/fixtures'),
    } }) })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(mode === 'unreadable' ? 1 : 0)
    expect(result.stdout).toBe(mode === 'covered' ? 'DRAIN:fixture-key /fixture/original /fixture/original\n' : '')
    // Pin the live call sites too: isolated helper tests must not mask unwired helpers.
    expect(script).toContain('DOWNGRADE_COVERAGE="$(downgrade_coverage)" || fail')
    expect(script.indexOf('\ndowngrade_upgrade_drain\n')).toBeGreaterThan(script.indexOf("echo 'recorded: upgrading again"))
  } finally { rmSync(root, { recursive: true, force: true }) }
})
