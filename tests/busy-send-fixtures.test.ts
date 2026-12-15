/** Exercise production covered delivery through the actual synthetic AD shim. */
import { expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { makeStubClient } from './test-helpers/agent-director-stub.ts'
import { AGENT_DELIVERY_VERSION } from './test-helpers/agent-director-versions.ts'

// The 80 shim starts took up to 4.1 s on four contended CPUs; allow margin
// in the child's hang guard and another 5 s for output and cleanup.
const BUSY_SHIM_CONTROL_TIMEOUT_MS = 20000
const BUSY_SHIM_CONTROL_TEST_TIMEOUT_MS = 25000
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
}, BUSY_SHIM_CONTROL_TEST_TIMEOUT_MS)

test.each(['next_step', 'after_turn'] as const)('%s held-idle shim retains two Messages through engine polls without resubmitting either Pair', async timing => {
  const home = mkdtempSync('/tmp/busy-send-held-idle-home-')
  const captured: { stdout: string; stderr: string }[] = []
  let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
  try {
    const shim = join(home, 'agent-director'), real = `${shim}.real`
    const control = join(home, 'agent-director-busy-send.json')
    for (const name of ['agent-director-shim.sh', 'agent-director-busy-send.ts', 'busy-result.ts']) {
      copyFileSync(join(import.meta.dir, 'integration/fixtures', name), name.endsWith('.sh') ? shim : join(home, name))
    }
    symlinkSync(process.execPath, join(home, 'agent-director-busy-bun'))
    writeFileSync(real, '#!/bin/bash\ncat -- "${0}.json"\n', { mode: 0o755 })
    // Fixture-owned wire encoding exercises the parser; only image Test 42
    // qualifies the real client serializer. Host clients always use the stub.
    const invoke = (verb: string, params: object) => {
      const args = [shim, verb]
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined) continue
        const flag = '--' + key.replaceAll('_', '-')
        if (typeof value === 'boolean') args.push(`${flag}=${value}`)
        else args.push(flag, String(value))
      }
      const result = spawnSync('bash', args, { encoding: 'utf8', timeout: 1000,
        env: hostSafeChildEnv(home, { tools: ['bun', 'bash', 'cat'] }) })
      captured.push({ stdout: result.stdout, stderr: result.stderr })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(0)
      return JSON.parse(result.stdout)
    }
    const client = makeStubClient({ binaryVersion: AGENT_DELIVERY_VERSION,
      getFn: params => invoke('get', params), sendKeysFn: params => invoke('send-keys', params),
      getDeliveryFn: params => invoke('get-delivery', params) })
    engine = await makeEngineHarness({ clientFor: async () => client, busySendTiming: () => timing })
    // Deliberately working underneath: only the selected mode projects waiting.
    writeFileSync(`${real}.json`, JSON.stringify({ ...engine.p().row, state: 'working' }))
    writeFileSync(control, JSON.stringify({ instance_id: 'cscb_alpha', busy_send: 'covered', lookup: 'held_idle',
      session_id: engine.p().row.session_id, send_mode: timing === 'after_turn' ? 'wait_turn' : 'steer_turn' }))
    await engine.accept('held head')
    await engine.tick()
    await engine.accept('queued successor')
    await engine.tick()
    await engine.advance(2500)
    expect(engine.errors).toEqual([])
    expect(engine.queue.openCount('alpha')).toBe(2)
    const config = JSON.parse(readFileSync(control, 'utf8'))
    expect(config.message_count).toBe(2)
    expect(config.lookup_count).toBeGreaterThanOrEqual(2)
    const owned = Object.values(config.pairs) as { result: unknown }[]
    expect(owned).toHaveLength(2)
    for (const pair of owned) expect(pair.result).toMatchObject({ class: 'held', final: false, reason: 'readiness_unknown', wait: { reason: 'readiness_unknown' } })
    expect((await client.get({ instance_id: 'cscb_alpha' })).state).toBe('waiting')
    const calls = readFileSync(join(home, 'agent-director-shim.log'), 'utf8').split('\n')
    const firstPair = engine.records().find(record => record.kind === 'submitted')!
    const lookups = calls.filter(line => line.includes('get-delivery'))
    expect(lookups.length).toBeGreaterThanOrEqual(2)
    for (const lookup of lookups) expect(lookup).toContain(firstPair.delivery_request_id)
    expect(calls.filter(line => line.includes('send-keys'))).toHaveLength(2)
    expect(calls.find(line => line.includes('send-keys'))).toContain('--confirmed-delivery=true')
    expect(engine.records().filter(record => record.kind === 'submitted')).toHaveLength(2)
    expect(engine.records().filter(record => record.kind === 'delivered')).toEqual([])
    // Fresh pairs keep these guards on the admission path (not idempotent
    // replay). Native true encoding must not admit false/malformed/missing
    // confirmation, wrong timing or an incomplete custody identity.
    for (const fault of ['missing-confirmation', 'false', 'malformed', 'wrong-mode', 'missing-caller', 'missing-request']) {
      const mode = timing === 'after_turn' ? 'wait_turn' : 'steer_turn'
      const args = [shim, 'send-keys', '--instance-id', 'cscb_alpha', '--text', 'refused fixture probe',
        '--send-mode', fault === 'wrong-mode' ? (mode === 'wait_turn' ? 'steer_turn' : 'wait_turn') : mode]
      if (fault !== 'missing-confirmation') args.push('--confirmed-delivery=' + (fault === 'false' ? 'false' : fault === 'malformed' ? 'invalid' : 'true'))
      if (fault !== 'missing-caller') args.push('--caller-uuid', 'fixture-caller')
      if (fault !== 'missing-request') args.push('--delivery-request-id', 'refused-' + fault)
      const result = spawnSync('bash', args, { encoding: 'utf8', timeout: 1000,
        env: hostSafeChildEnv(home, { tools: ['bun', 'bash', 'cat'] }) })
      captured.push({ stdout: result.stdout, stderr: result.stderr })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain(fault === 'wrong-mode' ? 'wrong busy-send timing' :
        ['missing-caller', 'missing-request'].includes(fault) ? 'missing custody identity' : 'missing confirmation')
    }
    const afterRefusals = JSON.parse(readFileSync(control, 'utf8'))
    expect(afterRefusals.message_count).toBe(2)
    expect(Object.keys(afterRefusals.pairs)).toHaveLength(2)
  } finally {
    await engine?.cleanup()
    assertNoLeak({ captured, errors: engine?.errors })
    rmSync(home, { recursive: true, force: true })
  }
})
