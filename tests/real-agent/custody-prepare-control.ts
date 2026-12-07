/** Execute only the real setup function with inert Bash builtins. No launch. */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { hostSafeChildEnv } from '../test-helpers/host-safe-env.ts'

export function assertCustodyPrepare(source: string, root: string) {
  const boundary = source.match(/^custody_prepare\(\) \{[\s\S]*?^\}/m)?.[0]
  assert(boundary, 'missing custody_prepare boundary')
  for (const mode of ['current', 'abandon']) {
    const result: SpawnSyncReturns<string> = spawnSync('bash', ['-c', `set -euo pipefail
require_ci_image() { :; }
require_scenario_home() { :; }
write_ad_settings() { printf 'CONTROL:settings'; printf '\\t%s' "$@"; printf '\\n'; }
real_prepare() { printf 'CONTROL:prepare\\n'; }
custody_disable_auto_background() { :; }
real_persona() { :; }
real_write_config() { :; }
custody_ctl() { :; }
real_start_stub() { :; }
start_server() { :; }
real_wait_launch() { :; }
wait_until() { :; }
fail() { exit 1; }
${boundary}
custody_prepare "$1"
`, 'custody-prepare-control', mode], { encoding: 'utf8', timeout: 4000,
      env: hostSafeChildEnv(root, { tools: ['bash'], extras: { SCENARIO_ROOT: root, SCENARIO_FIXTURES: root,
        SCENARIO_AD_SHIM_LOG: root + '/shim', SCENARIO_SLACK_RECORD: root + '/slack', SERVER_PID: '123', REAL_KEY: 'fixture' } }) })
    assert.equal(result.error, undefined)
    assert.equal(result.status, 0)
    assert.equal(result.stderr, '')
    const trace = result.stdout.split('\n').filter(line => line.startsWith('CONTROL:'))
    assert.deepEqual(trace, mode === 'current' ? [
      'CONTROL:settings\t--state\tidle_screen_timeout_seconds=2\t--state\tneeds_intelligence_timeout_seconds=30',
      'CONTROL:prepare',
    ] : ['CONTROL:prepare'], 'custody display settings changed scope, values or preparation order')
  }
}
