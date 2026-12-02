import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { captureDebugLog, debugEvidenceIncomplete, keepDebugLog, type DebugStatus } from './real-agent/real-debug-log.ts'
import { assertNoLeak, fakeToken } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { writeAgentDirectorConfig } from './test-helpers/ad-settings.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

test('b.61y debug sink keeps request timing/errors while removing credentials across arbitrary chunks before disk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'real-debug-log-')); roots.push(root)
  const path = join(root, 'debug.log'), secret = fakeToken('', 'gateway'), slack = fakeToken('xoxb-', 'pane')
  const raw = `request started at 1800000000\napi key ${secret}\n${slack}\nAuthorization: Bearer hidden\nrequest failed: timed out after 180000ms\nfinal fragment ${secret}`
  const kept: string[] = []
  async function* chunks() { for (const byte of new TextEncoder().encode(raw)) yield new Uint8Array([byte]) }
  await keepDebugLog(chunks(), line => {
    assertNoLeak(line)
    expect(line).not.toContain(secret)
    kept.push(line)
    writeFileSync(path, line, { flag: 'a', mode: 0o600 })
  }, { ANTHROPIC_API_KEY: secret })
  expect(readFileSync(path, 'utf8')).toBe('request started at 1800000000\napi key [redacted]\n[redacted]\n[credential header withheld]\nrequest failed: timed out after 180000ms\nfinal fragment [redacted]\n')
  expect(kept).toHaveLength(6)
})

test('b.61y debug sink drops whole oversized lines and preserves UTF-8 and the next event', async () => {
  const kept: string[] = []
  const bytes = new TextEncoder().encode('x'.repeat(65537) + '\nrequest résumé\n')
  async function* chunks() { for (let i = 0; i < bytes.length; i += 7) yield bytes.slice(i, i + 7) }
  await keepDebugLog(chunks(), line => { kept.push(line) }, {})
  expect(kept).toEqual(['[oversized debug line withheld]\n', 'request résumé\n'])
})

test('b.61y actual async file adapter publishes complete status only after masked writes finish', async () => {
  const root = mkdtempSync(join(tmpdir(), 'debug-file-')); roots.push(root)
  const path = join(root, 'debug.log'), secret = fakeToken('', 'file-adapter')
  async function* chunks() { yield new TextEncoder().encode(`request started\nkey ${secret}\nrequest ended\n`) }
  expect(await captureDebugLog(path, chunks(), { ANTHROPIC_API_KEY: secret })).toMatchObject({
    opened: true, complete: true, failed: false, drained: true, dropped_lines: 0, dropped_bytes: 0,
  })
  expect(readFileSync(path, 'utf8')).toBe('request started\nkey [redacted]\nrequest ended\n')
  expect(debugEvidenceIncomplete(root)).toBe(false)
  assertNoLeak([readFileSync(path, 'utf8'), readFileSync(path + '.status.json', 'utf8')])
})

test.each([false, true])('b.61y native wrapper preserves PID/arguments and drains when collector startup fails=%s', startupFailure => {
  const root = mkdtempSync(join(tmpdir(), 'real-debug-wrapper-')); roots.push(root)
  for (const dir of ['bin', 'home', 'settings', 'evidence', 'fixtures']) mkdirSync(join(root, dir))
  const native = join(root, 'native')
  const config = writeAgentDirectorConfig(join(root, 'settings'), { extra: { launch: { claude_path: native } } })
  writeFileSync(native, '#!/bin/bash\nprintf "%s\\n" "$$" "$@"\nfor ((i=0;i<300;i++)); do printf "%04095d\\n" 0 >&2; done\n', { mode: 0o700 })
  // Only the transport sink is inert here; the real stream redactor is tested above.
  writeFileSync(join(root, 'bin/bun'), startupFailure ? '#!/bin/bash\nexit 9\n' : '#!/bin/bash\n[[ "$1" == "$EXPECTED_HELPER" ]] || exit 9\ncat > "$2"\n', { mode: 0o700 })
  const source = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
  const start = source.indexOf('    if [[ -n "${REAL_AGENT_EVIDENCE_DIR:-}" ]]'), end = source.indexOf('    if [[ "${REAL_AGENT_AC20_DIAGNOSTICS:-}"', start)
  expect(start).toBeGreaterThan(-1); expect(end).toBeGreaterThan(start)
  const child = spawnSync('bash', ['-c', `set -euo pipefail\nsetup() {\n${source.slice(start, end)}\n}\nsetup\nexec "$SCENARIO_ROOT/bin/real-debug-native" --model test/model hello`], {
    env: hostSafeChildEnv(join(root, 'home'), { tools: ['bash', 'python3', 'chmod', 'cat'], pathDirs: [join(root, 'bin')], extras: {
      SCENARIO_ROOT: root, SCENARIO_AD_ROOT: dirname(config), SCENARIO_FIXTURES: join(root, 'fixtures'),
      REAL_AGENT_EVIDENCE_DIR: join(root, 'evidence'), REAL_CLAUDE: native,
      EXPECTED_HELPER: join(root, 'fixtures') + '/../../real-agent/real-debug-log.ts',
    } }), timeout: 3000, encoding: 'utf8',
  })
  expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
  expect(child.stdout).toBe(`${child.pid}\n--debug-to-stderr\n--model\ntest/model\nhello\n`)
  expect(child.stderr).toBe('')
  expect(readFileSync(config, 'utf8')).toContain(JSON.stringify(join(root, 'bin/real-debug-native')))
  const logs = [...new Bun.Glob('*.log').scanSync(join(root, 'evidence'))]
  expect(logs).toHaveLength(startupFailure ? 0 : 1)
  if (startupFailure) expect(debugEvidenceIncomplete(join(root, 'evidence'))).toBe(true)
  else expect(readFileSync(join(root, 'evidence', logs[0]!), 'utf8').length).toBe(300 * 4096)
})

test.each(['open', 'write'] as const)('b.61y collector %s failure drains inert native stderr without changing its PID or exit', async failure => {
  const root = mkdtempSync(join(tmpdir(), 'debug-failure-')); roots.push(root)
  const native = join(root, 'native'), logPath = join(root, 'debug.log'), statusPath = logPath + '.status.json'
  if (failure === 'open') writeFileSync(logPath, 'existing evidence must not be replaced\n')
  writeFileSync(native, '#!/bin/bash\nprintf "%s\\n" "$$"\nfor ((i=0;i<300;i++)); do printf "%04095d\\n" 0 >&2; done\nprintf "done\\n"\n', { mode: 0o700 })
  const child = spawn('bash', ['-c', 'exec "$1"', 'inert-native', native], {
    env: hostSafeChildEnv(root, { tools: ['bash'] }), timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = '', drained = 0
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal }))
  })
  async function* chunks() { for await (const chunk of child.stderr) { drained += chunk.length; yield chunk } }
  let result: unknown
  try {
    result = await (failure === 'open' ? captureDebugLog(logPath, chunks(), {})
      : keepDebugLog(chunks(), () => { throw new Error('inert write failure') }, {}, {
        onStatus: status => { writeFileSync(statusPath, JSON.stringify(status)) },
      })).catch(() => undefined)
    const exit = await exited
    expect(exit).toEqual({ code: 0, signal: null })
    expect(stdout).toBe(`${child.pid}\ndone\n`)
    expect(drained).toBe(300 * 4096)
    expect(result).toMatchObject({ opened: failure !== 'open', complete: false, failed: true, drained: true, drained_bytes: drained, dropped_lines: 300, dropped_bytes: drained })
    expect(JSON.parse(readFileSync(statusPath, 'utf8'))).toMatchObject({ complete: false, failed: true, drained: true })
    assertNoLeak(readFileSync(statusPath, 'utf8'))
  } finally {
    child.stderr.resume()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
})

test('b.61y a stalled async sink drops bounded overflow while fully draining input', async () => {
  const release = Promise.withResolvers<void>(), drained = Promise.withResolvers<void>()
  const statuses: DebugStatus[] = []
  async function* chunks() {
    for (let i = 0; i < 100; i++) yield new TextEncoder().encode('debug event\n')
  }
  const running = keepDebugLog(chunks(), () => release.promise, {}, { bufferBytes: 32, onStatus: status => { statuses.push(status); if (status.drained) drained.resolve() } })
  await drained.promise
  try {
    expect(statuses.some(s => s.drained && s.dropped_lines > 0 && !s.complete)).toBe(true)
  } finally { release.resolve() }
  expect(await running).toMatchObject({ failed: false, complete: false, drained: true, drained_bytes: 1200, dropped_lines: 98, dropped_bytes: 1176 })
})

test.each(['complete', 'missing status', 'missing log', 'missing collector', 'failed', 'overflow', 'not drained', 'pending write', 'malformed'] as const)(
  'b.61y evidence checker accepts only complete metadata: %s', mode => {
    const root = mkdtempSync(join(tmpdir(), 'debug-evidence-')); roots.push(root)
    const path = join(root, 'native.log'), status: DebugStatus = {
      opened: true, complete: true, failed: false, drained: true, drained_bytes: 100, dropped_lines: 0, dropped_bytes: 0,
    }
    if (mode !== 'missing log') writeFileSync(path, 'opaque debug evidence\n')
    if (mode === 'missing collector') writeFileSync(join(root, 'other.log.expected'), '')
    if (mode === 'failed') { status.failed = true; status.complete = false }
    if (mode === 'overflow') { status.dropped_lines = 1; status.dropped_bytes = 30; status.complete = false }
    if (mode === 'not drained') status.drained = false
    if (mode === 'pending write') status.complete = false
    if (mode !== 'missing status') writeFileSync(path + '.status.json', mode === 'malformed' ? '{' : JSON.stringify(status))
    expect(debugEvidenceIncomplete(root)).toBe(mode !== 'complete')
  },
)
