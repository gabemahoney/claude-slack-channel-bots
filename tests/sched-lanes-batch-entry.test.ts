import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const repo = resolve(import.meta.dir, '..'), roots: string[] = []
const scripts = ['test-1-bootstrap.sh', 'test-44-first-burst.sh', 'test-48-middle-burst.sh', 'test-31-ack-burst.sh']
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture(mode: 'pass' | 'middle-failure' | 'deadline' = 'pass') {
  const root = mkdtempSync(join(tmpdir(), 'sched-batch-entry-')); roots.push(root)
  for (const dir of ['bin', 'integration', 'out', 'test-results']) mkdirSync(join(root, dir))
  for (const script of scripts) writeFileSync(join(root, 'integration', script), '# inert assigned script\n')
  writeFileSync(join(root, 'cgroup.subtree_control'), '')
  const common = readFileSync(join(repo, 'scripts/sched-lanes/template/common.sh'), 'utf8')
  const start = common.indexOf('\ncollect_evidence() {')
  expect(start).toBeGreaterThan(0)
  // As in the heavy entry probe, remove contained image/tini setup only;
  // retain the real collectors and their safety checks under a scratch root.
  writeFileSync(join(root, 'common.sh'), `${common.split('\n').find(line => line.startsWith('setup_fail()'))}\n${common.slice(start)}`)
  writeFileSync(join(root, 'lane-report.sh'), readFileSync(join(repo, 'scripts/sched-lanes/template/lane-report.sh')))
  let entry = readFileSync(join(repo, 'scripts/sched-lanes/template/entry-lane.sh'), 'utf8')
  for (const [from, to] of [
    ['source /opt/sched-lanes/common.sh', `source "${root}/common.sh"`],
    ['/usr/local/bin/entrypoint.sh', `${root}/bin/entrypoint.sh`],
    ['/opt/sched-lanes/lane-report.sh', `${root}/lane-report.sh`],
    ['/tests/integration/', `${root}/integration/`],
    ['/sys/fs/cgroup/cgroup.subtree_control', `${root}/cgroup.subtree_control`],
    ['/tmp/sched-lanes-tick', `${root}/tick`],
    ['/test-results', `${root}/test-results`],
  ]) {
    expect(entry).toContain(from!)
    entry = entry.replaceAll(from!, to!)
  }
  writeFileSync(join(root, 'entry-lane.sh'), entry)
  writeFileSync(join(root, 'bin/entrypoint.sh'), `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$@" > "$SCHED_TEST_ROOT/runner-args"
shift 3 # shard, persisted canary, --keep-going
for name in "$@"; do
  printf 'complete log for %s\\n' "$name" > "$SCHED_TEST_ROOT/test-results/$name.log"
  printf 'start %s\\n' "$name" >> "$SCHED_TEST_ROOT/test-results/result.txt"
  if [[ "$SCHED_TEST_MODE" == deadline && "$name" == test-48-* ]]; then
    # A builtin-only overrun. The staged entry advances SECONDS with its tick
    # read below, so this exercises deadline collection without a timed sleep.
    printf 'partial log\\n' >> "$SCHED_TEST_ROOT/test-results/$name.log"
    printf 'ready\\n' > "$SCHED_TEST_ROOT/partial-ready"
    while :; do :; done
  fi
  outcome=pass
  [[ "$SCHED_TEST_MODE" != middle-failure || "$name" != test-48-* ]] || outcome=fail
  printf 'end %s %s 3.000\\n' "$name" "$outcome" >> "$SCHED_TEST_ROOT/test-results/result.txt"
done
printf 'done\\n' >> "$SCHED_TEST_ROOT/test-results/result.txt"
printf 'done\\n' > "$SCHED_TEST_ROOT/tick"
`)
  chmodSync(join(root, 'bin/entrypoint.sh'), 0o755)
  if (mode === 'deadline') {
    // Replace only the blocking tick read in the staged copy. Wait until the
    // fake runner reaches its partial-result barrier, then advance the real
    // entry's clock. Production deadline/result/kill/report logic stays intact.
    const tick = 'read -r -t 15 -u 3 _ || true'
    expect(entry.split(tick)).toHaveLength(2)
    entry = entry.replace(tick, `while [[ ! -f "${root}/partial-ready" ]]; do :; done; SECONDS=2`)
    writeFileSync(join(root, 'entry-lane.sh'), entry)
  }
  function run(assigned: readonly string[] = scripts) {
    const result = Bun.spawnSync(['bash', join(root, 'entry-lane.sh'), ...assigned], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'mkfifo', 'cp', 'find', 'stat', 'chmod', 'mkdir', 'cat'], extras: {
        SCHED_TEST_ROOT: root, SCHED_TEST_MODE: mode, SCHED_LANES_EVIDENCE_TEST_ROOT: root,
        SCHED_DEADLINE_S: '1', SCHED_PIDS_LIMIT: '2048', SCHED_CANARY: 'a'.repeat(32),
      } }),
      stdout: 'pipe', stderr: 'pipe', timeout: 3000,
    })
    const output = { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
    expect(result.signalCode ?? null).toBeNull()
    assertNoLeak({ ...output, evidence: writtenFile(join(root, 'out')) })
    return output
  }
  return { root, run }
}

describe('b.4uo sched-lanes batch entry', () => {
  test('accepts bootstrap plus two bursts and ACK, forwards order and retains every script result and log', () => {
    const { root, run } = fixture(), result = run()
    expect(result.code).toBe(0)
    expect(readFileSync(join(root, 'runner-args'), 'utf8').split('\n')).toEqual(['1', 'a'.repeat(32), '--keep-going', ...scripts, ''])
    expect(result.stdout.split('\n').filter(line => line.startsWith('SCHED-LANES-EXPECT ')))
      .toEqual(scripts.map(script => `SCHED-LANES-EXPECT ${script}`))
    expect(result.stdout.split('\n').filter(line => line.startsWith('SCHED-LANES-SCRIPT ')))
      .toEqual(scripts.map(script => `SCHED-LANES-SCRIPT ${script} pass 3.000`))
    expect(result.stdout).toContain('SCHED-LANES PASS: 4/4 scripts passed')
    const kept = join(root, 'out/runner/shard-1')
    for (const script of scripts) expect(readFileSync(join(kept, script + '.log'), 'utf8')).toBe(`complete log for ${script}\n`)
    expect(readFileSync(join(kept, 'result.txt'), 'utf8')).toEndWith('done\n')
  })

  test.each([
    { label: 'no workload', assigned: [scripts[0]!] },
    { label: 'missing bootstrap', assigned: scripts.slice(1) },
    { label: 'repeated bootstrap', assigned: [scripts[0]!, scripts[0]!] },
    { label: 'repeated workload', assigned: [scripts[0]!, scripts[1]!, scripts[1]!] },
    { label: 'repeated ACK', assigned: [...scripts, scripts[3]!] },
    { label: 'ACK before a burst', assigned: [scripts[0]!, scripts[3]!, scripts[1]!] },
    { label: 'path traversal', assigned: [scripts[0]!, '../test-48-middle-burst.sh'] },
    { label: 'missing script', assigned: [scripts[0]!, 'test-999-absent.sh'] },
  ])('refuses $label before invoking the runner', ({ assigned }) => {
    const { root, run } = fixture(), result = run(assigned)
    expect(result.code).toBe(2)
    expect(result.stdout).toContain('SCHED-LANES FAIL: setup:')
    expect(existsSync(join(root, 'runner-args'))).toBe(false)
  })

  test('middle failure preserves the final ACK result and all retained logs', () => {
    const { root, run } = fixture('middle-failure'), result = run()
    expect(result.code).toBe(1)
    expect(result.stdout).toContain(`SCHED-LANES-SCRIPT ${scripts[2]} fail 3.000`)
    expect(result.stdout).toContain(`SCHED-LANES-SCRIPT ${scripts[3]} pass 3.000`)
    expect(result.stdout).toContain('SCHED-LANES-RUNNER done')
    for (const script of scripts) expect(existsSync(join(root, 'out/runner/shard-1', script + '.log'))).toBe(true)
    expect(result.stdout).toContain('SCHED-LANES FAIL: incomplete or failed lane')
  })

  test('deadline kills the runner, retains partial middle evidence and refuses an unfinished final ACK', () => {
    const { root, run } = fixture('deadline'), result = run()
    expect(result.code).toBe(1)
    expect(result.stdout).toContain('SCHED-LANES-RUNNER deadline')
    for (const script of scripts.slice(2)) expect(result.stdout).toContain(`SCHED-LANES-SCRIPT ${script} unfinished -`)
    const kept = join(root, 'out/runner/shard-1')
    expect(readFileSync(join(kept, scripts[2] + '.log'), 'utf8')).toContain('partial log')
    expect(readFileSync(join(kept, 'result.txt'), 'utf8')).not.toContain('done')
    expect(result.stdout).toContain('SCHED-LANES FAIL: incomplete or failed lane')
  })
})
