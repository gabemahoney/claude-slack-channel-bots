import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { captureDebugLog, captureScenarioEvidence, debugEvidenceIncomplete, debugLogRedactor, keepDebugLog, resumeDiagnostics, type DebugStatus } from './real-agent/real-debug-log.ts'
import { assertNoLeak, fakeToken, writtenFile } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { writeAgentDirectorConfig } from './test-helpers/ad-settings.ts'
import { expectOverlapMasked, MASKING_OVERLAPS, maskingOverlap } from './test-helpers/debug-redaction-overlap.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

test('resume process ages use boot time and start ticks even with shorter container uptime', () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-ages-')); roots.push(root)
  const proc = join(root, 'proc')
  mkdirSync(join(proc, '91'), { recursive: true })
  writeFileSync(join(proc, 'stat'), 'cpu 10 20 30\nbtime 1700000000\nprocesses 42\n')
  writeFileSync(join(proc, 'uptime'), '3.45 0.01\n')
  // At 250 Hz the process started 100.5 s after boot. At 123.25 s
  // its age is 22 whole seconds, even though uptime reports only 3.45 s.
  writeFileSync(join(proc, '91/stat'), `91 (tmux: server) S 42 40 ${'0 '.repeat(16)}25125 0\n`)
  const diagnostic = () => resumeDiagnostics(root, 250, {}, proc, 1_700_000_123_250)
  expect(diagnostic()).toContain('pid ppid pgid stat etimes comm\n91 42 40 S 22 tmux: server')
  writeFileSync(join(proc, 'stat'), 'cpu 10 20 30\n')
  expect(diagnostic()).toContain('recorded: resume processes [unavailable]')
})

test.each([...MASKING_OVERLAPS])('CR1 shared masker preserves credential recognition across environment overlap: %s', kind => {
  const fixture = maskingOverlap(kind), redact = debugLogRedactor(fixture.env)
  const output = fixture.text.split('\n').map(redact).join('\n')
  expectOverlapMasked(output)
})

test.each([...MASKING_OVERLAPS])('CR1 streamed debug sink masks environment overlap before emitting: %s', async kind => {
  const fixture = maskingOverlap(kind), kept: string[] = []
  const bytes = new TextEncoder().encode(fixture.text)
  async function* chunks() { for (let i = 0; i < bytes.length; i += 7) yield bytes.subarray(i, i + 7) }
  const status = await keepDebugLog(chunks(), line => { kept.push(line) }, fixture.env)
  expect(status).toMatchObject({ complete: true, failed: false, dropped_lines: 0 })
  expectOverlapMasked(kept.join(''))
})

test.each([...MASKING_OVERLAPS])('CR1 scenario evidence masks environment overlap before retaining files: %s', kind => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-evidence-overlap-')); roots.push(root)
  const state = join(root, 'state'), directory = join(root, 'evidence'), shimLog = join(root, 'agent-director-shim.log')
  mkdirSync(state); mkdirSync(directory)
  const fixture = maskingOverlap(kind)
  writeFileSync(join(state, 'server.log'), fixture.text)
  writeFileSync(shimLog, fixture.text)
  captureScenarioEvidence({ directory, stateDirs: [state], shimLog }, fixture.env)
  for (const path of [join(directory, 'state/server.log'), join(directory, 'agent-director-shim.log')]) {
    expectOverlapMasked(readFileSync(path, 'utf8'))
  }
  assertNoLeak(writtenFile(directory))
})

test.each(['absent optional files', 'symlink source', 'directory source', 'existing destination file', 'destination directory'] as const)(
  'b.yqh scenario collector handles %s without losing other evidence', mode => {
    const root = mkdtempSync(join(tmpdir(), 'scenario-evidence-failure-')); roots.push(root)
    const stateDir = join(root, 'state'), directory = join(root, 'evidence')
    const source = join(stateDir, 'server.log'), destination = join(directory, 'state/server.log')
    const shimLog = join(root, 'agent-director-shim.log')
    const secret = fakeToken('', 'scenario-source'), refusedSecret = fakeToken('', 'refused-source')
    mkdirSync(stateDir); mkdirSync(directory)
    const prior = join(directory, 'claude-debug-kept.log')
    writeFileSync(prior, 'existing native evidence\n')
    if (mode === 'symlink source') {
      const target = join(root, 'private.log')
      writeFileSync(target, `must stay private ${refusedSecret}\n`)
      symlinkSync(target, source)
    } else if (mode === 'directory source') {
      mkdirSync(source)
      writeFileSync(join(source, 'private.log'), `must stay private ${refusedSecret}\n`)
    } else if (mode !== 'absent optional files') {
      writeFileSync(source, `new server evidence ${secret}\n`)
      mkdirSync(dirname(destination), { recursive: true })
      if (mode === 'destination directory') {
        mkdirSync(destination)
        writeFileSync(join(destination, 'kept.log'), 'existing destination evidence\n')
      } else writeFileSync(destination, 'existing destination evidence\n')
    }
    // The shim is selected after the server: errors must not stop collection.
    if (mode !== 'absent optional files') writeFileSync(shimLog, `valid shim ${secret}\n`)
    let error: unknown
    try {
      captureScenarioEvidence({ directory, stateDirs: [stateDir, join(root, 'missing-state')], shimLog }, { TEST_SECRET: secret })
    } catch (caught) { error = caught }
    assertNoLeak({ error, retained: writtenFile(directory) })
    expect(readFileSync(prior, 'utf8')).toBe('existing native evidence\n')
    if (mode === 'absent optional files') {
      expect(error).toBeUndefined()
      expect(existsSync(join(directory, 'state'))).toBe(false)
      expect(existsSync(join(directory, 'agent-director-shim.log'))).toBe(false)
    } else {
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('Scenario evidence incomplete')
      expect(readFileSync(join(directory, 'agent-director-shim.log'), 'utf8')).toBe('valid shim [redacted]\n')
      if (mode === 'existing destination file' || mode === 'destination directory') {
        const kept = mode === 'destination directory' ? join(destination, 'kept.log') : destination
        expect(readFileSync(kept, 'utf8')).toBe('existing destination evidence\n')
      } else expect(existsSync(destination)).toBe(false)
    }
  },
)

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

test.each([
  { exit: 0, collector: 0, evidence: true },
  { exit: 7, collector: 0, evidence: true },
  { exit: 7, collector: 9, evidence: true },
  { exit: 7, collector: 0, evidence: false },
])('b.yqh scenario exit evidence respects failure/context and preserves status: %j', scenario => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-evidence-exit-')); roots.push(root)
  const source = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
  const start = source.indexOf('_real_debug_evidence_on_exit() {')
  const end = source.indexOf('_real_capture_before_start() {', start)
  expect(start).toBeGreaterThan(-1); expect(end).toBeGreaterThan(start)
  const child = spawnSync('bash', ['-c', `set -euo pipefail
on_exit() { registered="$1"; }
${source.slice(start, end)}
bun() {
  printf 'call:'
  printf '<%s>' "$@"
  printf '\\n'
  [[ "$2" != scenario ]] || return "$COLLECTOR_STATUS"
}
_SCENARIO_STATE_DIRS=("$HOME/strict state" "$HOME/open state")
"$registered" "$SCENARIO_STATUS"
exit "$SCENARIO_STATUS"`], {
    env: hostSafeChildEnv(root, { tools: ['bash'], extras: {
      REAL_AGENT_EVIDENCE_DIR: scenario.evidence ? join(root, 'evidence') : '',
      SCENARIO_FIXTURES: '/fixtures', SCENARIO_AD_SHIM_LOG: join(root, 'shim.log'),
      SCENARIO_STATUS: String(scenario.exit), COLLECTOR_STATUS: String(scenario.collector),
    } }), timeout: 2000, encoding: 'utf8',
  })
  expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(scenario.exit)
  const calls = child.stdout.split('\n').filter(line => line.startsWith('call:'))
  const helper = '/fixtures/../../real-agent/real-debug-log.ts'
  expect(calls).toEqual(!scenario.evidence ? [] : [
    ...(scenario.exit ? [`call:<${helper}><scenario><${root}/evidence><${root}/shim.log><${root}/strict state><${root}/open state>`] : []),
    `call:<${helper}><check><${root}/evidence>`,
  ])
  expect(child.stdout.includes('recorded: evidence incomplete (scenario logs)')).toBe(scenario.evidence && scenario.exit !== 0 && scenario.collector !== 0)
  expect(child.stderr).toBe('')
  assertNoLeak([child.stdout, child.stderr])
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

test('b.yqh retained scenario logs and journal directories need no Claude-debug metadata', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-debug-status-')); roots.push(root)
  mkdirSync(join(root, 'strict-state/queue'), { recursive: true })
  mkdirSync(join(root, 'strict-state/receipt-history'))
  writeFileSync(join(root, 'strict-state/server.log'), 'scenario server\n')
  writeFileSync(join(root, 'agent-director-shim.log'), 'scenario shim\n')
  writeFileSync(join(root, 'strict-state/queue/alpha.jsonl'), '{}\n')
  expect(debugEvidenceIncomplete(root)).toBe(true) // Scenario logs cannot replace native metadata.
  async function* chunks() { yield new TextEncoder().encode('native debug\n') }
  await captureDebugLog(join(root, 'claude-debug-1.log'), chunks(), {})
  expect(debugEvidenceIncomplete(root)).toBe(false)
  mkdirSync(join(root, 'empty-invocation'))
  expect(debugEvidenceIncomplete(root)).toBe(true)
  rmSync(join(root, 'empty-invocation'), { recursive: true })
  writeFileSync(join(root, 'claude-debug-2.log.expected'), '')
  expect(debugEvidenceIncomplete(root)).toBe(true)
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
