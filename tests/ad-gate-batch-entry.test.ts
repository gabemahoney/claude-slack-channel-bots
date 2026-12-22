import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseRunLog } from '../scripts/ad-gate/ad-gate.ts'
import { SYNTHETIC_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const repo = resolve(import.meta.dir, '..')
const roots: string[] = []
const BATCH = ['test-1-install-startup.sh', 'test-44-fmk-thread-burst.sh', 'test-48-fmk-membership-load-open.sh', 'test-31-fmk-ack-burst.sh']
// These inert shell probes measured 30-35 ms/case. Allow 100x launch
// contention, and another 1 s for termination, output and cleanup below 5 s.
const AD_ENTRY_CHILD_TIMEOUT_MS = 3_500
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function entryProbe(mode: 'pass' | 'fail-middle' | 'unfinished-middle') {
  const root = mkdtempSync(join(tmpdir(), 'ad-gate-batch-entry-'))
  roots.push(root)
  for (const path of ['tests/integration', 'results', 'out', 'run', 'inputs']) mkdirSync(join(root, path), { recursive: true })
  for (const name of BATCH) writeFileSync(join(root, 'tests/integration', name), '#!/usr/bin/env bash\nexit 0\n')
  writeFileSync(join(root, 'tests/runner.sh'), '# fixture interface: [--keep-going]\n')
  writeFileSync(join(root, 'inputs/manifest.json'), '{}\n')
  const source = readFileSync(join(repo, 'scripts/ad-gate/template/entry.sh'), 'utf8')
  const marker = '\n# --- The scripts '
  expect(source.split(marker)).toHaveLength(2)
  // Retain the production selection, ordering, launch, deadline, collectors
  // and protocol. Only container/filter setup and absolute mounts are inert.
  let entry = source.slice(source.indexOf(marker))
  const mounts = new Map([
    ['/usr/local/bin/entrypoint.sh', join(root, 'entrypoint.sh')],
    ['/opt/ad-gate/inputs/manifest.json', join(root, 'inputs/manifest.json')],
    ['/out/test-results', join(root, 'out/test-results')],
    ['/test-results', join(root, 'results')],
    ['/tests', join(root, 'tests')],
    ['/run/cscb-ci-performance.lock', join(root, 'run/performance.lock')],
    ['/tmp/ad-gate', join(root, 'tick-dir')],
    ['/out', join(root, 'out')],
  ])
  entry = entry.replace(new RegExp([...mounts.keys()].map(path => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g'), path => mounts.get(path)!)
  const prefix = `#!/usr/bin/env bash
set -uo pipefail
TESTS="\$AD_ENTRY_ROOT/tests/integration"
RESULTS="\$AD_ENTRY_ROOT/results"
DEADLINE_S=5
GATE_FILTER=0
FILTER_LINE='FILTER-REGRESSION SKIPPED: fixture'
FILTER_OUTCOME=skipped
FILTER_PASS=1
AD_JSON='{"version":"${SYNTHETIC_AD_VERSION}","commit":"fixture"}'
SUBJECT=fixture
say() { printf 'ad-gate: %s\\n' "\$*"; }
setup_fail() { printf 'AD-GATE FAIL: setup: %s\\n' "\$*"; exit 2; }
`
  writeFileSync(join(root, 'entry.sh'), prefix + entry)
  // The entrypoint forwards runner flags/scripts unchanged. The inert runner
  // emits result.txt and wakes the production FIFO loop without a sleep.
  writeFileSync(join(root, 'entrypoint.sh'), `#!/usr/bin/env bash
exec bash "\$AD_ENTRY_ROOT/runner.sh" "\$@"
`)
  writeFileSync(join(root, 'runner.sh'), `#!/usr/bin/env bash
set -eu
printf '%s\\n' "\$@" > "\$AD_ENTRY_ROOT/runner-args"
shift 2
[[ "\${1:-}" != --keep-going ]] || shift
for name in "\$@"; do
    printf 'retained %s\\n' "\$name" > "\$AD_ENTRY_ROOT/results/\$name.log"
    if [[ "\$AD_ENTRY_MODE" == unfinished-middle && "\$name" == test-48-* ]]; then continue; fi
    outcome=pass
    if [[ "\$AD_ENTRY_MODE" == fail-middle && "\$name" == test-48-* ]]; then outcome=fail; fi
    printf 'end %s %s 0.001\\n' "\$name" "\$outcome" >> "\$AD_ENTRY_ROOT/results/result.txt"
done
printf 'done\\n' >> "\$AD_ENTRY_ROOT/results/result.txt"
printf 'done\\n' > "\$AD_ENTRY_ROOT/tick-dir/tick"
`)
  chmodSync(join(root, 'entrypoint.sh'), 0o755)
  const result = Bun.spawnSync(['bash', join(root, 'entry.sh'), ...BATCH], {
    env: hostSafeChildEnv(root, { tools: ['bash', 'grep', 'awk', 'cat', 'mkdir', 'cp', 'touch', 'od', 'tr', 'mkfifo', 'sort', 'cut', 'wc'], extras: { AD_ENTRY_ROOT: root, AD_ENTRY_MODE: mode } }),
    stdout: 'pipe', stderr: 'pipe', timeout: AD_ENTRY_CHILD_TIMEOUT_MS,
  })
  expect(result.signalCode ?? null).toBeNull()
  return { root, code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}

describe('AD timing batch entry order (b.4uo)', () => {
  test('forwards and announces 1,44,48,31 in plan order, with complete per-script PASS protocol', () => {
    const run = entryProbe('pass')
    expect([run.code, run.stderr]).toEqual([0, ''])
    const args = readFileSync(join(run.root, 'runner-args'), 'utf8').trim().split('\n')
    expect(args[0]).toBe('1')
    expect(args[1]).toMatch(/^[a-f0-9]{32}$/)
    expect(args.slice(2)).toEqual(['--keep-going', ...BATCH])
    const log = parseRunLog(run.stdout)
    expect(log.expected).toEqual(BATCH)
    expect(log.scripts.map(row => [row.file, row.outcome])).toEqual(BATCH.map(name => [name, 'pass']))
    expect([log.runner, log.filter, log.verdict, log.problems]).toEqual(['done', 'skipped', 'pass', []])
    expect(readFileSync(join(run.root, 'out/expected-scripts.txt'), 'utf8')).toBe(BATCH.join('\n') + '\n')
  })

  test.each(['fail-middle', 'unfinished-middle'] as const)('%s retains later ACK evidence and fails the batch', mode => {
    const run = entryProbe(mode)
    expect(run.code).toBe(1)
    const log = parseRunLog(run.stdout)
    expect(log.expected).toEqual(BATCH)
    expect(log.scripts.map(row => [row.file, row.outcome])).toEqual(BATCH.map(name => [name, name === BATCH[2] ? (mode === 'fail-middle' ? 'fail' : 'unfinished') : 'pass']))
    expect([log.runner, log.verdict, log.problems]).toEqual(['done', 'fail', []])
    expect(readFileSync(join(run.root, 'out/test-results', BATCH[3]! + '.log'), 'utf8')).toBe(`retained ${BATCH[3]}\n`)
    expect(run.stdout).toContain(`----- BEGIN full ${BATCH[2]}.log`)
  })
})
