/** Exercise production covered delivery through the actual synthetic AD shim. */
import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

// The complete shim/engine control took 1.1 s locally; the child's hang cap
// leaves time for collection/cleanup within Bun's default 5 s test timeout.
const BUSY_SHIM_CONTROL_TIMEOUT_MS = 4000
test.each(['steer_turn', 'wait_turn'] as const)('%s busy-send shim drives held/Final, unknown recovery and the bounded hold through the production engine', sendMode => {
  const home = mkdtempSync('/tmp/busy-send-fixture-home-')
  try {
    const result = spawnSync(process.execPath, [join(import.meta.dir, 'integration/fixtures/busy-send-controls.ts'), sendMode], {
      env: hostSafeChildEnv(home, { tools: ['bun', 'bash', 'cat'] }), encoding: 'utf8', timeout: BUSY_SHIM_CONTROL_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('actual shim get from a legacy waiting row')
    expect(result.stdout).toContain(`wrong-mode refusal preserved empty custody (${sendMode})`)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
