import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertNoLeak, fakeToken, writtenFile } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const repo = resolve(import.meta.dir, '..'), roots: string[] = []
// The 1 s deadline plus shell starts needs contention margin and 5 s for cleanup.
const HEAVY_ENTRY_SPAWN_TIMEOUT_MS = 10000
const HEAVY_ENTRY_TEST_TIMEOUT_MS = 15000
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture(overrun: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'sched-heavy-entry-')); roots.push(root)
  for (const dir of ['docker', 'bin', 'out', 'tmp/cscb-real-evidence']) mkdirSync(join(root, dir), { recursive: true })
  const common = readFileSync(join(repo, 'scripts/sched-lanes/template/common.sh'), 'utf8')
  const start = common.indexOf('\ncollect_evidence() {')
  expect(start).toBeGreaterThan(0)
  // Keep the actual collectors; replace only image/tini/host setup, exactly as
  // the existing common.sh collection harness does. All paths stay in root.
  writeFileSync(join(root, 'common.sh'), `${common.split('\n').find(line => line.startsWith('setup_fail()'))}\n${common.slice(start)}`)
  const entry = readFileSync(join(repo, 'scripts/sched-lanes/template/entry-heavy.sh'), 'utf8')
  expect(entry.split('source /opt/sched-lanes/common.sh')).toHaveLength(2)
  expect(entry.split('script=/opt/cscb-ci/real-agent-job.sh')).toHaveLength(2)
  writeFileSync(join(root, 'entry-heavy.sh'), entry
    .replace('source /opt/sched-lanes/common.sh', 'source "$SCHED_TEST_ROOT/common.sh"')
    .replace('script=/opt/cscb-ci/real-agent-job.sh', 'script="$SCHED_TEST_ROOT/docker/real-agent-job.sh"'))
  writeFileSync(join(root, 'docker/real-agent-job.sh'), `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$@" > "$SCHED_TEST_ROOT/runner-args"
printf 'trial 1 failed\\n' > "$SCHED_TEST_ROOT/tmp/cscb-real-evidence/trials.log"
trap 'printf "stopped\\n" > "$SCHED_TEST_ROOT/stopped"; exit 143' TERM
${overrun ? `bash -c 'trap "" TERM; sleep 2; printf "child finished\\n" > "$SCHED_TEST_ROOT/child-finished"' &
wait "$!"` : ':'}
printf 'all trials finished\\n' >> "$SCHED_TEST_ROOT/tmp/cscb-real-evidence/trials.log"
printf 'finished\\n' > "$SCHED_TEST_ROOT/finished"
exit 7
`)
  const timeout = Bun.which('timeout')
  expect(timeout).not.toBeNull()
  // Observe whether the production entry invokes timeout, while preserving
  // its real signal/process-group behavior for the overrun regression.
  writeFileSync(join(root, 'bin/timeout'), `#!/usr/bin/env bash
printf 'timeout\\n' >> "$SCHED_TEST_ROOT/timeout-calls"
exec "$SCHED_TEST_TIMEOUT" "$@"
`)
  chmodSync(join(root, 'bin/timeout'), 0o755)
  const args = ['2.1.999', '1', '--keep-going', 'real-agent/test-101-fmk-real-busy.sh:1:default']
  function run(deadline?: string) {
    const result = Bun.spawnSync(['bash', join(root, 'entry-heavy.sh'), 'claude', ...args], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'sleep', 'timeout', 'cp', 'find', 'stat', 'chmod'], pathDirs: [join(root, 'bin')], extras: {
        SCHED_TEST_ROOT: root, SCHED_TEST_TIMEOUT: timeout!, SCHED_LANES_EVIDENCE_TEST_ROOT: root, SCHED_RUNTIME_LATEST: args[0]!,
        CI_ANTHROPIC_API_KEY: fakeToken('', 'heavy-entry-key'), CI_ANTHROPIC_BASE_URL: 'https://example.invalid', CI_ANTHROPIC_MODEL: 'fixture/model',
        ...(deadline === undefined ? {} : { SCHED_DEADLINE_S: deadline }),
      } }),
      stdout: 'pipe', stderr: 'pipe', timeout: HEAVY_ENTRY_SPAWN_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: result.stdout.toString(), stderr: result.stderr.toString(), evidence: writtenFile(join(root, 'out')) })
    expect(result.signalCode ?? null).toBeNull()
    expect(readFileSync(join(root, 'runner-args'), 'utf8')).toBe(args.join('\n') + '\n')
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
  }
  return { root, run }
}

describe('selected-heavy entry collection deadline', () => {
  test('stops an overrun runner and collects partial evidence before reporting HEAVY FAIL', () => {
    const { root, run } = fixture(true), result = run('1')
    expect([124, 137]).toContain(result.code)
    expect(result.stdout.trimEnd().split('\n').at(-1)).toBe('SCHED-LANES-HEAVY FAIL')
    expect(existsSync(join(root, 'finished'))).toBe(false)
    // The child's inherited stdout pipe must close before spawnSync returns.
    // Killing only its parent leaves it alive to write this sentinel.
    expect(existsSync(join(root, 'child-finished'))).toBe(false)
    expect(readFileSync(join(root, 'out/cscb-real-evidence/trials.log'), 'utf8')).toBe('trial 1 failed\n')
    expect(readFileSync(join(root, 'timeout-calls'), 'utf8')).toBe('timeout\n')
  }, HEAVY_ENTRY_TEST_TIMEOUT_MS)
  test.each([undefined, '2'])('preserves a completed failing runner result and all evidence with deadline %s', deadline => {
    const { root, run } = fixture(false), result = run(deadline)
    expect(result.code).toBe(7)
    expect(result.stdout.trimEnd().split('\n').at(-1)).toBe('SCHED-LANES-HEAVY FAIL')
    expect(existsSync(join(root, 'stopped'))).toBe(false)
    expect(readFileSync(join(root, 'finished'), 'utf8')).toBe('finished\n')
    expect(readFileSync(join(root, 'out/cscb-real-evidence/trials.log'), 'utf8')).toBe('trial 1 failed\nall trials finished\n')
    expect(existsSync(join(root, 'timeout-calls'))).toBe(deadline !== undefined)
  }, HEAVY_ENTRY_TEST_TIMEOUT_MS)
})
