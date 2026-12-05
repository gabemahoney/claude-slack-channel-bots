/** Execute the integration decoder worker against inert executables only.
 * Candidate client is an explicit read-only package path; no native AD is discovered.
 */
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { clientHasBusySend } from './test-helpers/agent-director-client-coverage.ts'

describe('b.6hj CR2 real-client inert refusal worker', () => {
  const candidate = process.env.CSCB_TEST_AD_CLIENT_PACKAGE
  const clients = [{ label: 'installed', args: [] as string[], form: clientHasBusySend() ? 'native' : 'legacy-envelope' },
    ...(candidate ? [{ label: 'candidate', args: [candidate], form: 'native' }] : [])]
  test.each(clients)('$label exercises safe refusal cases and the actual reconnect invocation', ({ args, form }) => {
    const home = mkdtempSync(join(tmpdir(), 'inert-busy-client-'))
    try {
      const result = runInFakeHome({
        home, stateDir: join(home, 'state'),
        scriptPath: join(import.meta.dir, 'integration/fixtures/busy-send-client-controls.ts'), args,
        tools: ['bun', 'bash', 'cat'],
        env: { CSCB_CLIENT_CONTROL_SCRATCH: home },
      })
      expect(result.observedHomedir).toBe(home)
      expect(result.status, result.stderr).toBe(0)
      for (const reason of ['agent_not_covered', 'held_count', 'held_bytes']) expect(result.payloadStdout).toContain('PASS ' + form + ': ' + reason)
      expect(result.payloadStdout).toContain('PASS real decoder: malformed refusals rejected; native conditional-pause details retain checked resume')
      assertNoLeak([result.payloadStdout, result.stderr])
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})
