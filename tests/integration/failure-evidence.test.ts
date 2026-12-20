/** Host-safe EXIT-trap controls; no scenario setup, server, Docker, tmux or AD. */
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, LEAK_SENTINEL, sentinelTicketUrl, writeCredentialsFile } from '../test-helpers/credentials.ts'
import { makeFifo, mkfifoAvailable } from '../test-helpers/fifo.ts'
import { hostSafeChildEnv } from '../test-helpers/host-safe-env.ts'
import { expectOverlapMasked, MASKING_OVERLAPS, maskingOverlap } from '../test-helpers/debug-redaction-overlap.ts'
import { collectFailureEvidence } from './fixtures/failure-evidence.ts'

const repo = join(import.meta.dir, '../..')
const scenarioSource = readFileSync(join(import.meta.dir, 'lib/scenario.sh'), 'utf8')
// Use the actual inert initializer, never a fixture fallback that hides a
// deleted default. No other scenario.sh top-level setup is executed on the host.
const logTailDefault = scenarioSource.match(/^SCENARIO_LOG_TAIL_LINES=(?:[0-9]+|"[0-9]+"|'[0-9]+')$/m)?.[0] ?? ''
// Declarations only: never source scenario.sh, whose top level starts processes.
// Include the declarations' dependencies without pinning a collector helper name.
const inert = new Set(['require_ci_image', '_scenario_stop_dir', '_scenario_tmux_shim_reset',
  '_scenario_cscb_after', '_scenario_stop_recorded_servers', '_scenario_stop_tmux',
  '_scenario_closing_check', '_scenario_pid_ours', '_scenario_poll_until', '_scenario_pid_gone'])
const functions = new Map([...scenarioSource.matchAll(/^([A-Za-z_]\w*)\(\) \{[\s\S]*?^\}/gm)].map(m => [m[1]!, m[0]]))
const selected = new Map<string, string>()
function select(name: string) {
  if (selected.has(name) || inert.has(name)) return
  const body = functions.get(name)!
  selected.set(name, body)
  for (const other of functions.keys()) if (new RegExp(`\\b${other}\\b`).test(body)) select(other)
}
select('_scenario_cleanup')
const declarations = [...selected.values()].join('\n')
// Sole pins for the Bug's selected contract; the collector does not exist yet.
const MiB = 1024 * 1024
const LOG_BYTES = 4 * MiB, SCRIPT_BYTES = 16 * MiB, LINE_BYTES = 64 * 1024
const CHILD_TIMEOUT_MS = 4000
const TEST_TIMEOUT_MS = CHILD_TIMEOUT_MS + 2000 // FIFO hang backstop must end before Bun's test timeout.
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`
const truncated = /\btruncat(?:ed|ion)\b/i
const skipped = /\b(?:skip(?:ped)?|unavailable|withheld|incomplete)\b/i

interface Fixture {
  root: string
  scenario: string
  state: (name: string) => string
  log: (state: string, text: string, file?: string) => void
  shim: string
  adRoot: string
}

function cleanupRun(setup: (f: Fixture) => void, options: { rc?: number, shell?: string, shim?: boolean, observeCollector?: boolean } = {}) {
  const root = mkdtempSync(join(process.env.HOME!, 'failure-evidence-'))
  const scenario = join(root, 'scenario'), home = join(scenario, 'home')
  const states: string[] = [], shim = join(scenario, 'agent-director-shim.log'), adRoot = join(scenario, 'ad-root')
  const collectorRecord = join(root, 'collector-calls')
  mkdirSync(home, { recursive: true })
  mkdirSync(adRoot)
  const fixture: Fixture = {
    root, scenario, shim, adRoot,
    state(name) {
      const state = join(scenario, name)
      mkdirSync(state, { recursive: true }); states.push(state)
      return state
    },
    log(state, text, file = 'server.log') { writeFileSync(join(state, file), text) },
  }
  try {
    setup(fixture)
    const script = join(root, 'cleanup.sh')
    writeFileSync(script, `set -euo pipefail
${declarations}
require_ci_image() { :; }
_scenario_stop_dir() { :; }
SCENARIO_ROOT=${quote(scenario)}
SCENARIO_HOME=${quote(home)}
SCENARIO_AD_ROOT=${quote(adRoot)}
SCENARIO_FMK=0
SCENARIO_REPO=${quote(repo)}
SCENARIO_FIXTURES=${quote(join(import.meta.dir, 'fixtures'))}
CSCB_PKG_DIR=${quote(repo)}
TEST_NAME=offline-failure-evidence
${logTailDefault}
SCENARIO_AD_SHIM_LOG=${quote(options.shim === false ? '' : shim)}
_SCENARIO_REAL_AD_SHIM_LOG="$SCENARIO_AD_SHIM_LOG"
_SCENARIO_STATE_DIRS=(${states.map(quote).join(' ')})
_SCENARIO_SERVER_PIDS=(); _SCENARIO_TRACKED_PIDS=()
_SCENARIO_BEFORE_CLEANUP_HOOKS=(); _SCENARIO_EXIT_HOOKS=(); _SCENARIO_FAILURE_HOOKS=()
${options.observeCollector ? `bun() { printf 'invoked\\n' >> ${quote(collectorRecord)}; command bun "$@"; }` : ''}
${options.shell ?? ''}
trap _scenario_cleanup EXIT
exit ${options.rc ?? 23}
`)
    const result = spawnSync('bash', [script], {
      env: hostSafeChildEnv(home, { tools: ['bash', 'bun', 'rm', 'tail', 'sed', 'realpath', 'timeout'], extras: {
        SLACK_STATE_DIR: states.at(-1) ?? join(scenario, 'state'), TMPDIR: root,
      } }),
      encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: SCRIPT_BYTES + 4 * MiB,
    })
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.status).toBe(options.rc ?? 23)
    expect(existsSync(scenario)).toBe(false)
    expect(result.stdout).toBe('')
    const collectorCalls = existsSync(collectorRecord) ? readFileSync(collectorRecord, 'utf8').trim().split('\n').length : 0
    return { stdout: result.stdout, stderr: result.stderr, collectorCalls }
  } finally { rmSync(root, { recursive: true, force: true }) }
}

function evidenceRows(text: string, marker: string) {
  return text.split('\n').filter(line => line.includes(marker))
}
function rows(marker: string, bytes: number) {
  const row = `${marker}:${'a'.repeat(1024 - marker.length - 2)}\n`
  return row.repeat(Math.ceil(bytes / Buffer.byteLength(row)))
}
function payloadBytes(lines: string[]) {
  return lines.reduce((n, line) => n + Buffer.byteLength(line.replace(/^\s+\| /, '') + '\n'), 0)
}

test.each([...MASKING_OVERLAPS])('CR1 actual failure collector masks environment overlap before exporting: %s', kind => {
  const root = mkdtempSync(join(process.env.HOME!, 'failure-evidence-overlap-'))
  try {
    const state = join(root, 'state'), shimLog = join(root, 'agent-director-shim.log')
    mkdirSync(state)
    const fixture = maskingOverlap(kind), kept: string[] = []
    writeFileSync(join(state, 'server.log'), fixture.text)
    writeFileSync(shimLog, fixture.text)
    collectFailureEvidence({ root, stateDirs: [state], currentState: state, shimLog }, fixture.env, text => { kept.push(text) })
    const output = kept.join('')
    // Both selected sources must actually have reached the masking/export path.
    expect(evidenceRows(output, 'safe-event elapsed=42')).toHaveLength(2)
    expectOverlapMasked(output)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('default failure collection retains a cause over 1 MiB before the tail and the original AD pause/resume log', () => {
  const cause = 'ROOT_CAUSE_covered_pause_left_ended', pause = 'AD_CHRONOLOGY_pause_then_resume'
  const result = cleanupRun(f => {
    f.log(f.state('state denied'), `${cause}\n${rows('later-event', 2 * MiB)}`)
    writeFileSync(f.shim, `${pause}: pause --only-if-waiting; resume\n`)
  })
  expect({ cause: result.stderr.includes(cause), shim: result.stderr.includes(pause) }).toEqual({ cause: true, shim: true })
  expect(/^--- failure evidence begin:/m.test(result.stderr)).toBe(true)
  assertNoLeak(result)
}, TEST_TIMEOUT_MS)

test('DR1 an explicit zero log opt-out skips the collector entirely on failure', () => {
  const result = cleanupRun(f => {
    f.log(f.state('state'), 'PRIVATE_CHECKED_SERVER_LOG\n')
    writeFileSync(f.shim, 'PRIVATE_CHECKED_SHIM_LOG\n')
  }, { shell: 'SCENARIO_LOG_TAIL_LINES=0', observeCollector: true })
  // The fixture also requires original rc=23 and deleted scenario root. The
  // record survives outside that root, so silence cannot hide a collector run.
  expect({ silent: result.stderr === '', collectorCalls: result.collectorCalls }).toEqual({ silent: true, collectorCalls: 0 })
}, TEST_TIMEOUT_MS)

test('DR1 scenario.sh initializes the public log-tail default to 40 for a strict-shell caller', () => {
  const root = mkdtempSync(join(process.env.HOME!, 'log-tail-default-'))
  try {
    const result = spawnSync('bash', ['-c', `set -euo pipefail\n${logTailDefault}\nprintf '%s\\n' "\${SCENARIO_LOG_TAIL_LINES}"`], {
      env: hostSafeChildEnv(root, { tools: ['bash'] }),
      encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
    })
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect({ status: result.status, value: result.stdout, unbound: result.stderr.includes('SCENARIO_LOG_TAIL_LINES: unbound variable') })
      .toEqual({ status: 0, value: '40\n', unbound: false })
  } finally { rmSync(root, { recursive: true, force: true }) }
}, TEST_TIMEOUT_MS)

test('TR3 collector invocation failure withholds raw stderr and preserves failure status and cleanup', () => {
  const rawMarker = 'RAW_COLLECTOR_STARTUP_ERROR'
  const diagnostic = `${rawMarker} ${fakeToken(BOT_TOKEN_PREFIX, 'collector-startup')}`
  const result = cleanupRun(f => {
    f.log(f.state('state'), 'SERVER_LOG_BEFORE_COLLECTOR_FAILURE\n')
    writeFileSync(f.shim, 'SHIM_LOG_BEFORE_COLLECTOR_FAILURE\n')
  }, { shell: `bun() { printf '%s\\n' ${quote(diagnostic)} >&2; return 71; }` })
  // The real trap invokes this inert shell function, so no Bun child starts.
  // cleanupRun also asserts original rc=23, deleted root and no stdout.
  assertNoLeak(result)
  expect(result.stderr.includes(rawMarker)).toBe(false)
  expect(result.stderr).toBe('  | [failure evidence incomplete: collector unavailable]\n')
}, TEST_TIMEOUT_MS)

test('a passing script emits no failure log dump', () => {
  const result = cleanupRun(f => {
    f.log(f.state('state'), 'SUCCESS_SERVER_LOG\n')
    writeFileSync(f.shim, 'SUCCESS_SHIM_LOG\n')
  }, { rc: 0 })
  expect(result.stderr).toBe('')
}, TEST_TIMEOUT_MS)

test('shared mode without a shim retains every registered state including exit-hook output', () => {
  const result = cleanupRun(f => {
    f.log(f.state('first state'), 'FIRST_REGISTERED_STATE\n')
    f.log(f.state('second state'), 'SECOND_REGISTERED_STATE\n')
  }, { shim: false, shell: `late_log() { printf 'LATE_EXIT_HOOK_EVENT\\n' >> "\${_SCENARIO_STATE_DIRS[1]}/server.log"; }
_SCENARIO_EXIT_HOOKS=(late_log)` })
  expect(result.stderr.includes('FIRST_REGISTERED_STATE')).toBe(true)
  expect(result.stderr.includes('SECOND_REGISTERED_STATE')).toBe(true)
  expect(result.stderr.includes('LATE_EXIT_HOOK_EVENT')).toBe(true)
}, TEST_TIMEOUT_MS)

test('each state shares its recent 4 MiB allowance across current and rotated server logs', () => {
  const result = cleanupRun(f => {
    for (const name of ['state-one', 'state-two']) {
      const state = f.state(name)
      f.log(state, rows(`${name}-current`, 3 * MiB))
      f.log(state, rows(`${name}-rotation`, 3 * MiB), 'server.log.1')
      f.log(state, 'OLDEST_ROTATION_MUST_BE_OMITTED\n', 'server.log.2')
    }
  }, { shim: false })
  for (const state of ['state-one', 'state-two']) {
    const current = evidenceRows(result.stderr, `${state}-current:`)
    const rotation = evidenceRows(result.stderr, `${state}-rotation:`)
    expect(payloadBytes(current)).toBe(3 * MiB)
    expect(payloadBytes(rotation)).toBeGreaterThan(0)
    expect(payloadBytes([...current, ...rotation])).toBeLessThanOrEqual(LOG_BYTES)
  }
  expect(result.stderr.includes('OLDEST_ROTATION_MUST_BE_OMITTED')).toBe(false)
  expect(truncated.test(result.stderr)).toBe(true)
}, TEST_TIMEOUT_MS)

test('the AD shim has its own recent 4 MiB allowance and an explicit truncation marker', () => {
  const result = cleanupRun(f => {
    writeFileSync(f.shim, `OLD_SHIM_PREFIX\n${rows('shim-recent', LOG_BYTES + MiB)}LATEST_SHIM_EVENT\n`)
  })
  const kept = payloadBytes(evidenceRows(result.stderr, 'shim-recent:'))
  expect(kept).toBeGreaterThan(3 * MiB)
  expect(kept).toBeLessThanOrEqual(LOG_BYTES)
  expect(result.stderr.includes('LATEST_SHIM_EVENT')).toBe(true)
  expect(result.stderr.includes('OLD_SHIM_PREFIX')).toBe(false)
  expect(truncated.test(result.stderr)).toBe(true)
}, TEST_TIMEOUT_MS)

test('all failed-script evidence including indentation and markers is capped at 16 MiB', () => {
  const result = cleanupRun(f => {
    for (let i = 0; i < 5; i++) f.log(f.state(`state-${i}`), rows(`aggregate-${i}`, LOG_BYTES + MiB))
    writeFileSync(f.shim, rows('aggregate-shim', LOG_BYTES + MiB))
  })
  const bytes = Buffer.byteLength(result.stderr)
  expect(bytes).toBeGreaterThan(3 * LOG_BYTES)
  expect(bytes).toBeLessThanOrEqual(SCRIPT_BYTES)
  expect(truncated.test(result.stderr)).toBe(true)
}, TEST_TIMEOUT_MS)

test('oversized lines are withheld whole, with a marker and complete neighboring UTF-8 lines', () => {
  const result = cleanupRun(f => {
    f.log(f.state('state'), `before-résumé\nOVERSIZED_START${'z'.repeat(LINE_BYTES)}OVERSIZED_END\nafter-résumé\n`)
  }, { shim: false })
  expect(result.stderr.includes('before-résumé')).toBe(true)
  expect(result.stderr.includes('after-résumé')).toBe(true)
  expect(result.stderr.includes('OVERSIZED_START')).toBe(false)
  expect(result.stderr.includes('OVERSIZED_END')).toBe(false)
  expect(/oversiz|line.*(?:cap|limit|withheld|truncat)/i.test(result.stderr)).toBe(true)
  expect(Math.max(...result.stderr.split('\n').map(line => Buffer.byteLength(line)))).toBeLessThanOrEqual(LINE_BYTES + 4)
}, TEST_TIMEOUT_MS)

test('failure evidence redacts tokens, auth headers and Slack URLs, excludes config, and indents protocol text', () => {
  const token = fakeToken(BOT_TOKEN_PREFIX, 'failure-evidence')
  const auth = `Bearer ${LEAK_SENTINEL}-authorization`
  const result = cleanupRun(f => {
    const state = f.state('state')
    const text = `safe-before\n${token}\nAuthorization: ${auth}\n${sentinelTicketUrl()}\nFAIL: forged-runner-verdict\nrecorded: forged-retention-verdict\nsafe-after\n`
    f.log(state, text); writeFileSync(f.shim, text)
    writeCredentialsFile(state)
    writeFileSync(join(f.scenario, 'config.json'), 'UNRELATED_CONFIG_MUST_NOT_BE_READ')
    const unregistered = join(f.scenario, 'unregistered-state')
    mkdirSync(unregistered)
    f.log(unregistered, 'UNREGISTERED_LOG_MUST_NOT_BE_READ\n')
  })
  assertNoLeak(result)
  expect(result.stderr.includes('safe-before')).toBe(true)
  expect(result.stderr.includes('safe-after')).toBe(true)
  expect(result.stderr.includes(auth)).toBe(false)
  expect(result.stderr.includes('UNRELATED_CONFIG_MUST_NOT_BE_READ')).toBe(false)
  expect(result.stderr.includes('UNREGISTERED_LOG_MUST_NOT_BE_READ')).toBe(false)
  expect(/redact|withheld/i.test(result.stderr)).toBe(true)
  for (const marker of ['FAIL: forged-runner-verdict', 'recorded: forged-retention-verdict']) {
    const lines = evidenceRows(result.stderr, marker)
    expect(lines).toHaveLength(2)
    expect(lines.every(line => /^\s+\| /.test(line))).toBe(true)
  }
  expect(/^(?:FAIL:|recorded:)/m.test(result.stderr)).toBe(false)
}, TEST_TIMEOUT_MS)

test.each([
  { source: 'server', kind: 'missing' }, { source: 'server', kind: 'symlink' },
  { source: 'shim', kind: 'missing' }, { source: 'shim', kind: 'symlink' },
] as const)('an unsafe or missing log is skipped with a fixed marker: %j', ({ source, kind }) => {
  const result = cleanupRun(f => {
    const unsafe = source === 'shim' ? f.shim : join(f.state('unsafe-state'), 'server.log')
    if (kind === 'symlink') {
      const target = join(f.root, 'private.log')
      writeFileSync(target, fakeToken(BOT_TOKEN_PREFIX, 'symlink-target'))
      symlinkSync(target, unsafe)
    }
    f.log(f.state('safe-state'), 'SAFE_OTHER_STATE\n')
  }, { shim: source === 'shim' })
  assertNoLeak(result)
  expect(result.stderr.includes('SAFE_OTHER_STATE')).toBe(true)
  expect(skipped.test(result.stderr)).toBe(true)
  expect(/ENOENT|ELOOP|Error:|stack trace/.test(result.stderr)).toBe(false)
}, TEST_TIMEOUT_MS)

test.skipIf(!mkfifoAvailable()).each(['server', 'shim'] as const)('a FIFO %s log with no writer is skipped without blocking (requires mkfifo)', source => {
  const result = cleanupRun(f => {
    makeFifo(source === 'shim' ? f.shim : join(f.state('fifo-state'), 'server.log'))
    f.log(f.state('safe-state'), 'SAFE_AFTER_FIFO\n')
  }, { shim: source === 'shim' })
  expect(result.stderr.includes('SAFE_AFTER_FIFO')).toBe(true)
  expect(skipped.test(result.stderr)).toBe(true)
}, TEST_TIMEOUT_MS)

const recoveryLabels = { trail: 'agent-director trail', ends: 'agent-director shim ends' } as const
function recoveryPath(f: Fixture, source: keyof typeof recoveryLabels) {
  return source === 'trail' ? join(f.adRoot, 'ad-trail.jsonl') : `${f.shim}.ends`
}
function evidenceBlock(output: string, label: string) {
  const begin = `--- failure evidence begin: ${label} ---\n`, end = `--- failure evidence end: ${label} ---\n`
  expect(output.split(begin)).toHaveLength(2)
  expect(output.split(end)).toHaveLength(2)
  const start = output.indexOf(begin) + begin.length, finish = output.indexOf(end)
  expect(finish).toBeGreaterThanOrEqual(start)
  return output.slice(start, finish)
}

test.each(['trail', 'ends'] as const)('b.3mw failure cleanup retains framed, redacted %s evidence from its original source', source => {
  const token = fakeToken(BOT_TOKEN_PREFIX, `recovery-${source}`)
  const result = cleanupRun(f => {
    f.log(f.state('state'), 'SERVER_CURRENT\n')
    writeFileSync(f.shim, 'ORIGINAL_SHIM\n')
    writeFileSync(recoveryPath(f, source), `RECOVERY_SAFE_${source}\n${token}\nAuthorization: Bearer ${LEAK_SENTINEL}-recovery\n${sentinelTicketUrl()}\nFAIL: forged-recovery-verdict\nrecorded: forged-recovery-retention\n`)
    // A reader override must not redirect .ends collection to another log.
    writeFileSync(join(f.scenario, 'override-shim.log.ends'), 'WRONG_ENDS_SOURCE\n')
  }, { shell: 'SCENARIO_AD_SHIM_LOG="$SCENARIO_ROOT/override-shim.log"' })
  const block = evidenceBlock(result.stderr, recoveryLabels[source])
  expect(block).toContain(`  | RECOVERY_SAFE_${source}\n`)
  expect(block).toContain('  | FAIL: forged-recovery-verdict\n')
  expect(block).toContain('  | recorded: forged-recovery-retention\n')
  expect(block).toMatch(/redact/i)
  expect(result.stderr).not.toContain('WRONG_ENDS_SOURCE')
  expect(result.stderr).not.toMatch(/^(?:FAIL:|recorded:)/m)
  assertNoLeak(result)
}, TEST_TIMEOUT_MS)

test.each((['trail', 'ends'] as const).flatMap(source => (['missing', 'symlink'] as const).map(kind => ({ source, kind }))))(
  'b.3mw failure cleanup refuses a $kind $source with the fixed source diagnostic', ({ source, kind }) => {
    const result = cleanupRun(f => {
      f.log(f.state('state'), 'SAFE_REGISTERED_STATE\n')
      if (kind === 'symlink') {
        const target = join(f.root, 'private-recovery.log')
        writeFileSync(target, fakeToken(BOT_TOKEN_PREFIX, 'private-recovery'))
        symlinkSync(target, recoveryPath(f, source))
      }
    })
    expect(evidenceBlock(result.stderr, recoveryLabels[source])).toBe('  | [failure evidence source skipped: unavailable or unsafe]\n')
    expect(result.stderr).toContain('SAFE_REGISTERED_STATE')
    expect(result.stderr).not.toMatch(/ENOENT|ELOOP|Error:|stack trace/)
    assertNoLeak(result)
  }, TEST_TIMEOUT_MS)

test.skipIf(!mkfifoAvailable()).each(['trail', 'ends'] as const)('b.3mw failure cleanup refuses a FIFO %s without a writer', source => {
  const result = cleanupRun(f => {
    f.log(f.state('state'), 'SAFE_AFTER_RECOVERY_FIFO\n')
    makeFifo(recoveryPath(f, source))
  })
  expect(evidenceBlock(result.stderr, recoveryLabels[source])).toBe('  | [failure evidence source skipped: unavailable or unsafe]\n')
  expect(result.stderr).toContain('SAFE_AFTER_RECOVERY_FIFO')
}, TEST_TIMEOUT_MS)

test.each(['trail', 'ends'] as const)('b.3mw %s evidence keeps the recent 4 MiB and withholds oversized and incomplete lines', source => {
  const result = cleanupRun(f => {
    writeFileSync(recoveryPath(f, source), `OLDEST_RECOVERY_MUST_BE_OMITTED\n${rows(`recovery-${source}`, LOG_BYTES + MiB)}OVERSIZED_RECOVERY${'z'.repeat(LINE_BYTES)}\nRECENT_RECOVERY_résumé\nincomplete-recovery-tail`)
  })
  const block = evidenceBlock(result.stderr, recoveryLabels[source])
  expect(payloadBytes(evidenceRows(block, `recovery-${source}:`))).toBeGreaterThan(3 * MiB)
  expect(payloadBytes(evidenceRows(block, `recovery-${source}:`))).toBeLessThanOrEqual(LOG_BYTES)
  expect(block).toContain('  | RECENT_RECOVERY_résumé\n')
  expect(block).not.toContain('OLDEST_RECOVERY_MUST_BE_OMITTED')
  expect(block).not.toContain('OVERSIZED_RECOVERY')
  expect(block).not.toContain('incomplete-recovery-tail')
  expect(block).toContain('[failure evidence oversized line withheld]')
  expect(block).toContain('[failure evidence incomplete trailing line withheld]')
  expect(truncated.test(block)).toBe(true)
}, TEST_TIMEOUT_MS)

test('b.3mw recovery evidence shares the aggregate cap and precedes older states', () => {
  const result = cleanupRun(f => {
    for (let i = 0; i < 5; i++) f.log(f.state(`recovery-state-${i}`), rows(`recovery-state-${i}`, LOG_BYTES + MiB))
    writeFileSync(f.shim, rows('recovery-original-shim', LOG_BYTES + MiB))
    writeFileSync(recoveryPath(f, 'trail'), rows('recovery-trail', LOG_BYTES + MiB))
    writeFileSync(recoveryPath(f, 'ends'), rows('recovery-ends', LOG_BYTES + MiB))
  })
  const current = result.stderr.indexOf('--- failure evidence begin: server state=5 generation=0 ---')
  const shim = result.stderr.indexOf('--- failure evidence begin: agent-director shim ---')
  const trail = result.stderr.indexOf(`--- failure evidence begin: ${recoveryLabels.trail} ---`)
  const ends = result.stderr.indexOf(`--- failure evidence begin: ${recoveryLabels.ends} ---`)
  expect(current).toBeGreaterThanOrEqual(0)
  expect(shim).toBeGreaterThan(current)
  expect(trail).toBeGreaterThan(shim)
  expect(ends).toBeGreaterThan(trail)
  expect(result.stderr).toContain('  | recovery-trail:')
  expect(result.stderr).toContain('  | recovery-ends:')
  expect(Buffer.byteLength(result.stderr)).toBeLessThanOrEqual(SCRIPT_BYTES)
  expect(truncated.test(result.stderr)).toBe(true)
}, TEST_TIMEOUT_MS)

test.each([{ rc: 0, shell: '' }, { rc: 23, shell: 'SCENARIO_LOG_TAIL_LINES=0' }])(
  'b.3mw recovery sources remain silent for rc=$rc shell=$shell', options => {
    const result = cleanupRun(f => {
      f.log(f.state('state'), 'PRIVATE_RECOVERY_SERVER\n')
      writeFileSync(f.shim, 'PRIVATE_RECOVERY_SHIM\n')
      for (const source of ['trail', 'ends'] as const) writeFileSync(recoveryPath(f, source), 'PRIVATE_RECOVERY_EVIDENCE\n')
    }, { ...options, observeCollector: true })
    expect(result.stderr).toBe('')
    expect(result.collectorCalls).toBe(0)
  }, TEST_TIMEOUT_MS)
