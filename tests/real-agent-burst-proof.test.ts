/** Pure native-record oracles; no agent, client, Docker or model runs here. */
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { strict as assert } from 'node:assert'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { CLAUDE_COVERED_FORM_A_FIXTURE_VERSION } from './fixtures/claude-covered-versions.ts'
import { assertHeldBurst, assertBurstFinal, burstParts, type HeldBurst } from './real-agent/burst-proof.ts'
import { assertTypedQueue, assertTypedSwitch, assertCoveredReturn, assertLegacySwitch, assertNoCompletedResend, type SwitchSnapshot } from './real-agent/burst-switch-proof.ts'
import { CUSTODY_TOOL, seedBindingProof } from './real-agent/covered-custody-proof.ts'
import { auditReceipts, claudeWakePrefix, claudeWakeSuffix, type TranscriptEntry, profileReceiptAdapters } from './integration/fixtures/transcript-receipts.ts'
import { receiptTextMatches } from '../src/delivery-receipt.ts'
import { CLAUDE_PROFILE } from '../src/agent-profiles.ts'
const receiptAdapters = profileReceiptAdapters(CLAUDE_PROFILE.deliveryTranscript, receiptTextMatches)
import { gatePaths, releaseGate } from './real-agent/custody-gate.ts'
import { combineBurstReports } from './real-agent/burst-reports.ts'
import { nativeInputAdmission } from './real-agent/native-input-proof.ts'
import { cannedGetResult, makeStubClient } from './test-helpers/agent-director-stub.ts'
import * as receiptEvidence from './integration/fixtures/transcript-receipts.ts'
import { makePersona, makePersonaConfigInput } from './test-helpers/persona-config.ts'
import { resolvePersonaConfig } from '../src/config.ts'
import { buildChangePlan, renderPreview } from '../src/reload-plan.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

const driverSource = readFileSync(join(import.meta.dir, 'real-agent/burst-driver.ts'), 'utf8')
// Execute the driver's real row closure with an inert get. Importing the
// image-only entry would run its containment guard and load a live client.
function driverRow() {
  const rowStart = driverSource.indexOf('    const row = async () => {')
  const rowEnd = driverSource.indexOf('    const entries =', rowStart)
  expect(rowStart).toBeGreaterThan(0); expect(rowEnd).toBeGreaterThan(rowStart)
  return new Function('client', 'instance', 'work', 'phase', 'process', 'realpathSync', 'resolve', 'join', 'sep', 'assert',
    new Bun.Transpiler({ loader: 'ts' }).transformSync("function observe() {\nlet step = 'guards'\n" + driverSource.slice(rowStart, rowEnd)
      + '\nreturn row()\n}') + '\nreturn observe()')
}
function burstRow(home: string, path: unknown, coverage: 'covered' | 'not_covered' = 'covered') {
  const candidate = cannedGetResult({ instance_id: 'cscb_burst', agent: 'claude', cwd: home, state: 'waiting',
    session_id: 'session', busy_send: coverage, jsonl_path: path as string })
  if (path === undefined) delete (candidate as Partial<typeof candidate>).jsonl_path
  return candidate
}
const admissionPhases = ['ready', 'seed', 'typed-seed', 'legacy-before']
test.each(admissionPhases.flatMap(phase => [null, undefined, ''].map(path => [phase, path] as const)))(
  'burst %s admits an own waiting row with transcript %j', async (phase, path) => {
    const home = mkdtempSync(join(tmpdir(), 'burst-row-'))
    try {
      const candidate = burstRow(home, path, phase === 'legacy-before' ? 'not_covered' : 'covered')
      if (path === undefined) expect(Object.hasOwn(candidate, 'jsonl_path')).toBe(false)
      const result = await driverRow()(makeStubClient({ getQueue: [{ kind: 'resolve', value: candidate }] }), candidate.instance_id, home, phase,
        { env: { HOME: home } }, realpathSync, resolve, join, sep, assert)
      expect(result.row).toBe(candidate)
      expect(() => nativeInputAdmission(result.row, { instance: candidate.instance_id, cwd: home, covered: phase !== 'legacy-before' })).not.toThrow()
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
test.each([...admissionPhases, 'before', 'held', 'head', 'final', 'typed', 'typed-head', 'queued-return', 'return', 'legacy-final'])(
  'burst %s keeps present transcript containment/existence checks', async phase => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'burst-row-path-')))
    try {
      const projects = join(home, '.claude/projects')
      mkdirSync(projects, { recursive: true })
      const inside = join(projects, 'session.jsonl'), outside = join(home, 'outside.jsonl')
      writeFileSync(inside, ''); writeFileSync(outside, '')
      const observe = driverRow()
      const read = (path: unknown) => observe(makeStubClient({ getQueue: [{ kind: 'resolve', value: burstRow(home, path, phase === 'legacy-before' ? 'not_covered' : 'covered') }] }),
        'cscb_burst', home, phase, { env: { HOME: home } }, realpathSync, resolve, join, sep, assert)
      expect((await read(inside)).row.jsonl_path).toBe(inside)
      for (const path of [outside, join(projects, 'missing.jsonl'), 17]) await expectRejectionToThrow(read(path))
      if (!admissionPhases.includes(phase)) {
        for (const path of [null, undefined, '']) await expectRejectionToThrow(read(path), 'foreign burst transcript')
      }
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
test('burst legacy-before still requires a nonempty session identity', async () => {
  const home = mkdtempSync(join(tmpdir(), 'burst-row-session-'))
  try {
    const candidate = { ...burstRow(home, null, 'not_covered'), session_id: '' }
    await expectRejectionToThrow(driverRow()(makeStubClient({ getResult: candidate }), candidate.instance_id, home, 'legacy-before',
      { env: { HOME: home } }, realpathSync, resolve, join, sep, assert), 'foreign burst transcript')
  } finally { rmSync(home, { recursive: true, force: true }) }
})
function driverFailure(failure: unknown, step = 'guards') {
  const start = driverSource.lastIndexOf('\n} catch')
  expect(start).toBeGreaterThan(0)
  const diagnostic = new Function('failure', 'step', 'console', 'process',
    new Bun.Transpiler({ loader: 'ts' }).transformSync('function report() { try { throw failure }'
      + driverSource.slice(start + 2) + '\n}') + '\nreturn report()')
  const lines: unknown[][] = [], status = { exitCode: 0 }
  diagnostic(failure, step, { error: (...args: unknown[]) => lines.push(args) }, status)
  expect(status.exitCode).toBe(1)
  return lines
}
test.each(['fixed', 'native-error', 'native-assertion'])('burst failure output retains only fixed assertion text: %s', mode => {
  const native = 'private native/transcript/Slack contents'
  const failure = mode === 'fixed' ? new assert.AssertionError({ message: 'foreign burst transcript', actual: native, expected: 'safe' })
    : mode === 'native-error' ? new Error(native) : new assert.AssertionError({ message: native })
  expect(driverFailure(failure)).toEqual([[mode === 'fixed' ? 'FAIL: burst-driver: foreign burst transcript'
    : 'FAIL: burst-driver: burst evidence pending or invalid (see private burst snapshots) [step=guards name='
      + (mode === 'native-error' ? 'Error code=none' : 'AssertionError code=ERR_ASSERTION') + ']']])
})
function driverClientCode(tail = '') {
  const readStart = driverSource.indexOf('  const read ='), readEnd = driverSource.indexOf("  if (phase === 'setup') {", readStart)
  const journalDeclaration = driverSource.indexOf('  const journal =')
  const eagerStart = driverSource.indexOf("  step = 'journal'\n", readEnd)
  const journalStart = eagerStart >= 0 && eagerStart < journalDeclaration ? eagerStart : journalDeclaration
  const journalEnd = driverSource.indexOf("  step = 'client:imports'", journalStart)
  const clientDeclaration = driverSource.indexOf('  const client = await Client.create')
  const tryStart = driverSource.indexOf('  try {', clientDeclaration)
  const failureDeclaration = driverSource.indexOf('  let bodyFailed', clientDeclaration)
  const bodyStart = failureDeclaration >= 0 && failureDeclaration < tryStart ? failureDeclaration : tryStart
  const catchStart = driverSource.lastIndexOf('\n} catch')
  expect(readStart).toBeGreaterThan(0); expect(readEnd).toBeGreaterThan(readStart)
  expect(journalStart).toBeGreaterThan(readEnd); expect(journalEnd).toBeGreaterThan(journalStart)
  expect(bodyStart).toBeGreaterThan(journalEnd); expect(catchStart).toBeGreaterThan(bodyStart)
  const code = "async function run() { let step = 'guards'; try {\n" + driverSource.slice(readStart, readEnd)
    + driverSource.slice(journalStart, journalEnd) + driverSource.slice(bodyStart, catchStart) + tail
    + '}' + driverSource.slice(catchStart + 2) + '\n}'
  return new Bun.Transpiler({ loader: 'ts' }).transformSync(code) + '\nreturn run()'
}
test.each([
  ['default Error', undefined, undefined, 'Error', 'none'],
  ['filesystem code', undefined, 'ENOENT', 'Error', 'ENOENT'],
  ['unsafe space', 'unsafe name', 'unsafe code', 'other', 'other'],
  ['unsafe slash', 'unsafe/name', 'unsafe/code', 'other', 'other'],
  ['unsafe quote', 'unsafe"name', 'unsafe"code', 'other', 'other'],
  ['too long', 'A'.repeat(65), 'B'.repeat(65), 'other', 'other'],
  ['marker fields', 'private marker', 'private marker', 'other', 'other'],
  ['absent fields', null, undefined, 'none', 'none'],
] as const)('burst fallback classifier omits message/stack: %s', (_, name, code, expectedName, expectedCode) => {
  const marker = 'private marker'
  const failure = Object.assign(new Error(marker), { stack: marker, ...(name === undefined ? {} : { name }),
    ...(code === undefined ? {} : { code }) })
  if (name === null) delete (failure as Partial<Error>).name
  // Shadow the inherited Error name as well for a truly absent field.
  if (name === null) Object.defineProperty(failure, 'name', { value: undefined })
  const lines = driverFailure(failure)
  expect(lines).toEqual([['FAIL: burst-driver: burst evidence pending or invalid (see private burst snapshots) '
    + '[step=guards name=' + expectedName + ' code=' + expectedCode + ']']])
  expect(JSON.stringify(lines)).not.toContain(marker)
})
test('burst fallback records the actual throwing step setup:mcp-json', async () => {
  const home = mkdtempSync(join(tmpdir(), 'burst-step-'))
  try {
    const catchStart = driverSource.lastIndexOf('\n} catch')
    const start = driverSource.indexOf("  if (phase === 'setup') {")
    const end = driverSource.indexOf("  const setup = read('setup')", start)
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start); expect(catchStart).toBeGreaterThan(end)
    const failure = Object.assign(new Error('private step marker'), { code: 'ENOENT' })
    const lines: unknown[][] = [], processState = { execPath: process.execPath, env: {}, exitCode: 0, exit() { throw Error('unexpected exit') } }
    const code = "async function run() { let step = 'guards'; try {\n" + driverSource.slice(start, end)
      .replaceAll('import.meta.dir', JSON.stringify(join(import.meta.dir, 'real-agent')))
      + '}' + driverSource.slice(catchStart + 2) + '\n}'
    const run = new Function('client', 'instance', 'work', 'phase', 'key', 'arg', 'timing', 'custody', 'randomUUID', 'save',
      'writeFileSync', 'join', 'realpathSync', 'resolve', 'sep', 'assert', 'process', 'console', 'failure', 'root', 'directory', 'pkg',
      new Bun.Transpiler({ loader: 'ts' }).transformSync(code) + '\nreturn run()')
    await run(makeStubClient(), 'cscb_burst', home, 'setup',
      'burst', 'legacy', 'next_step', { CUSTODY_TOOL }, () => 'nonce', () => {}, () => { throw failure },
      join, realpathSync, resolve, sep, assert, processState, { error: (...args: unknown[]) => lines.push(args) }, failure, home, home, home)
    expect(processState.exitCode).toBe(1)
    expect(lines).toEqual([['FAIL: burst-driver: burst evidence pending or invalid (see private burst snapshots) [step='
      + 'setup:mcp-json name=Error code=ENOENT]']])
  } finally { rmSync(home, { recursive: true, force: true }) }
})
test.each([
  ['get', 'ready', 'row:get', 'EGET'],
  ['get-and-close', 'ready', 'row:get', 'EGET'],
  ['close', 'ready', 'client:close', 'ECLOSE'],
  ['read-after-save', 'return', 'read', 'EREAD'],
  ['proof-after-save', 'final', 'proof:burst-final', 'EPROOF'],
] as const)('burst client body/cleanup preserves the actual failure: %s', async (fault, phase, expectedStep, expectedCode) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'burst-client-failure-')))
  try {
    const native = join(home, '.claude/projects/session.jsonl')
    mkdirSync(join(home, '.claude/projects'), { recursive: true }); writeFileSync(native, '')
    const row = burstRow(home, native), messages = [1, 2, 3, 4].map(seq => ({ text: 'input ' + seq, ts: String(seq) }))
    const journal = messages.flatMap((message, index) => [{ kind: 'accepted', seq: index + 1, text: message.text,
      key: { chat_id: 'D0BURST', ts: message.ts } }, { kind: 'submitted', seq: index + 1 }])
    mkdirSync(join(home, 'queue')); writeFileSync(join(home, 'queue/burst.jsonl'), journal.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(home, 'held.json'), JSON.stringify({ seqs: [1, 2, 3], journal }))
    writeFileSync(join(home, 'server.json'), JSON.stringify({ pid: '1' }))
    const marker = 'private body and cleanup marker'
    const error = (code: string) => Object.assign(new Error(marker), { code, stack: marker })
    const client = makeStubClient({ getResult: row, ...(['get', 'get-and-close'].includes(fault) ? { getError: error('EGET') } : {}) })
    let closeCalls = 0
    client.close = () => { closeCalls++; if (['close', 'get-and-close'].includes(fault)) throw error('ECLOSE') }
    const lines: unknown[][] = [], status = { env: { HOME: home, SLACK_STATE_DIR: home }, exitCode: 0 }
    const run = new Function('client', 'receipts', 'proof', 'switches', 'setup', 'directory', 'instance', 'work', 'phase', 'pkg',
      'key', 'nativeInputAdmission', 'gatePaths', 'readFileSync', 'writeFileSync', 'existsSync', 'statSync', 'join', 'resolve', 'realpathSync',
      'sep', 'assert', 'process', 'console', 'redact', driverClientCode())
    await run(client, { packedReceiptAdapters: async () => receiptAdapters, captureReceiptJournal: () => journal, receiptJournal: () => journal,
      readTranscripts: () => [], readShimLog: () => '' }, { assertBurstFinal() { throw error('EPROOF') } }, {},
      { messages, channel: 'D0BURST', timing: 'next_step' }, home, row.instance_id, home, phase, home, 'burst', nativeInputAdmission,
      gatePaths, (path: string, encoding: 'utf8') => {
        if (path === join(home, 'queued-return.json')) throw error('EREAD')
        return readFileSync(path, encoding)
      }, writeFileSync, existsSync, statSync, join, resolve, realpathSync, sep, assert, status,
      { error: (...args: unknown[]) => lines.push(args), log() {} }, (text: string) => text)
    expect(closeCalls).toBe(1)
    expect(status.exitCode).toBe(1)
    expect(lines).toEqual([['FAIL: burst-driver: burst evidence pending or invalid (see private burst snapshots) [step='
      + expectedStep + ' name=Error code=' + expectedCode + ']']])
    expect(JSON.stringify(lines)).not.toContain(marker)
    if (fault === 'read-after-save') expect(existsSync(join(home, 'latest-return.json'))).toBe(true)
    if (fault === 'proof-after-save') expect(existsSync(join(home, 'latest-final.json'))).toBe(true)
    if (fault === 'close') expect(existsSync(join(home, 'ready.json'))).toBe(true)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
test.each(['absent', 'empty-history', 'vanished', 'vanished-empty', 'vanished-recordless', 'present', 'corrupt', 'unreadable',
  'foreign-ENOENT', 'history-EACCES', 'marker-read-EACCES', 'marker-write-EACCES', 'marker-read-foreign-ENOENT'])(
  'burst ready journal preserves first-message and error boundaries: %s', async mode => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'burst-first-queue-')))
    try {
      const queue = join(home, 'queue/burst.jsonl'), history = join(home, 'receipt-history/burst.jsonl')
      const marker = join(home, 'queue-seen')
      const records = [{ kind: 'accepted', seq: 1, source: 'slack', text: 'input', received_at: 1 }]
      mkdirSync(join(home, 'queue')); mkdirSync(join(home, 'receipt-history'))
      if (['present', 'vanished', 'unreadable', 'foreign-ENOENT', 'marker-write-EACCES'].includes(mode)) {
        writeFileSync(queue, records.map(r => JSON.stringify(r)).join('\n') + '\n')
      }
      if (mode === 'vanished-empty') writeFileSync(queue, '')
      if (mode === 'vanished-recordless') writeFileSync(queue, '\n\n')
      if (mode === 'empty-history') writeFileSync(history, '')
      if (mode === 'corrupt') writeFileSync(queue, '{invalid json\n')
      const fail = (code: string, path: string) => Object.assign(new Error('private queue error'), { code, path })
      const run = new Function('client', 'receipts', 'setup', 'directory', 'instance', 'work', 'phase', 'pkg', 'key',
        'nativeInputAdmission', 'readFileSync', 'writeFileSync', 'existsSync', 'statSync', 'join', 'resolve', 'realpathSync',
        'sep', 'assert', 'process', 'console', 'redact', 'observed', driverClientCode('\nobserved.journal = journal()\n'))
      const invoke = async () => {
        const lines: unknown[][] = [], status = { env: { HOME: home, SLACK_STATE_DIR: home }, exitCode: 0 }, observed: { journal?: unknown } = {}
        await run(makeStubClient({ getResult: burstRow(home, null) }), { ...receiptEvidence,
          packedReceiptAdapters: async () => receiptAdapters,
          captureReceiptJournal: (state: string, key: string) => {
            if (mode === 'unreadable') throw fail('EACCES', queue)
            if (mode === 'foreign-ENOENT') throw fail('ENOENT', join(home, 'foreign.jsonl'))
            return receiptEvidence.captureReceiptJournal(state, key)
          } }, {}, home, 'cscb_burst', home, 'ready', home, 'burst', nativeInputAdmission,
          (path: string, encoding: 'utf8') => {
            if (path === marker && mode === 'marker-read-EACCES') throw fail('EACCES', path)
            if (path === marker && mode === 'marker-read-foreign-ENOENT') throw fail('ENOENT', join(home, 'foreign-marker'))
            return readFileSync(path, encoding)
          }, (path: string, text: string, options: Parameters<typeof writeFileSync>[2]) => {
            if (path === marker && mode === 'marker-write-EACCES') throw fail('EACCES', path)
            return writeFileSync(path, text, options)
          }, existsSync, (path: string) => { if (mode === 'history-EACCES' && path === history) throw fail('EACCES', path); return statSync(path) },
          join, resolve, realpathSync, sep, assert, status, { error: (...args: unknown[]) => lines.push(args) }, (text: string) => text, observed)
        return { lines, status, observed }
      }
      if (['vanished', 'vanished-empty', 'vanished-recordless'].includes(mode)) {
        expect((await invoke()).status.exitCode).toBe(0)
        if (mode === 'vanished') {
          expect(statSync(history).size).toBeGreaterThan(0)
          // Preserve independent coverage of the older durable history witness.
          if (existsSync(marker)) unlinkSync(marker)
        } else expect(existsSync(history)).toBe(false)
        unlinkSync(queue)
      }
      const result = await invoke()
      if (['absent', 'empty-history', 'present'].includes(mode)) {
        expect(result.status.exitCode).toBe(0); expect(result.lines).toEqual([])
        expect(existsSync(join(home, 'ready.json'))).toBe(true)
        expect(result.observed.journal).toEqual(mode === 'present' ? records : [])
        if (mode !== 'present') expect(existsSync(marker)).toBe(false)
      } else {
        const name = mode === 'corrupt' ? 'SyntaxError' : 'Error'
        const code = mode === 'corrupt' ? 'none' : ['unreadable', 'history-EACCES', 'marker-read-EACCES', 'marker-write-EACCES'].includes(mode) ? 'EACCES' : 'ENOENT'
        expect(result.status.exitCode).toBe(1)
        expect(result.lines).toEqual([['FAIL: burst-driver: burst evidence pending or invalid (see private burst snapshots) [step=journal name='
          + name + ' code=' + code + ']']])
      }
      if (['vanished-empty', 'vanished-recordless'].includes(mode)) {
        expect(statSync(marker).mode & 0o777).toBe(0o600)
        expect(readFileSync(marker, 'utf8')).toBe('')
      }
      expect(JSON.stringify(result.lines)).not.toContain('private queue error')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
test.each(['legacy', 'switch', 'burst'].flatMap(mode => ['next_step', 'after_turn'].map(timing => [mode, timing] as const)))(
  'burst shell configs resolve for %s timing=%s through prepare and both switches', (mode, timing) => {
    const home = mkdtempSync(join(tmpdir(), 'burst-config-'))
    try {
      const persona = makePersona({ name: 'burst', agent_delivery: mode === 'legacy' ? 'typed' : 'busy_send' }, home)
      const base = makePersonaConfigInput({ personas: [persona] }, home)
      writeFileSync(join(home, 'base.json'), JSON.stringify(base))
      const prepared = structuredClone(base)
      if (mode !== 'legacy') prepared.personas[0]!.busy_send_timing = timing as 'next_step' | 'after_turn'
      const typed = structuredClone(base); typed.personas[0]!.agent_delivery = 'typed'; delete typed.personas[0]!.busy_send_timing
      const covered = structuredClone(base); covered.personas[0]!.agent_delivery = 'busy_send'; covered.personas[0]!.busy_send_timing = timing as 'next_step' | 'after_turn'
      const parse = (value: unknown) => resolvePersonaConfig(value, home, home)
      for (const [target, before, after] of [['typed', prepared, typed], ['busy_send', mode === 'legacy' ? prepared : typed, covered]] as const) {
        const preview = renderPreview(buildChangePlan(parse(before), { kind: 'valid', config: parse(after) }, { realPath: p => p, dryRun: true }))
        // Legacy has no Typed transition; every actual switch changes Agent Delivery.
        if (!(mode === 'legacy' && target === 'typed')) expect(preview).toContain('agent_delivery changed from')
        if (timing === 'after_turn' && !(mode === 'legacy' && target === 'typed')) expect(preview).toContain('busy_send_timing changed:')
        writeFileSync(join(home, 'preview-' + target), preview)
        assertNoLeak(preview)
      }
      const source = readFileSync(join(import.meta.dir, 'real-agent/burst-scenario.sh'), 'utf8')
      const functions = ['burst_prepare', 'burst_confirm'].map(name => {
        const found = source.match(new RegExp('^' + name + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'))
        expect(found).not.toBeNull(); return found![0]
      }).join('\n')
      const program = `set -euo pipefail
${functions}
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf 'FAIL: %s\\n' "$*" >&2; exit 1; }
real_prepare() { :; }
custody_disable_auto_background() { :; }
real_persona() { jq --arg delivery "$4" '.personas[0].agent_delivery=$delivery | .personas[0]' "$HOME/base.json" > "$REAL_PERSONAS"; }
real_write_config() { jq --argjson extra "$1" --slurpfile persona "$REAL_PERSONAS" '. + $extra | .personas=$persona' "$HOME/base.json" > "$SLACK_STATE_DIR/config.json"; }
burst_ctl() { :; }
real_start_stub() { :; }
start_server() { SERVER_PID=123; }
real_wait_launch() { :; }
write_config() { cat > "$HOME/candidate.json"; cp "$HOME/preview-$(jq -r '.personas[0].agent_delivery' "$HOME/candidate.json")" "$SLACK_STATE_DIR/config.json.pending"; }
wait_until() {
  if [[ "$2" == 'switch confirmation did not apply' ]]; then mv "$HOME/candidate.json" "$SLACK_STATE_DIR/config.json"; rm "$SLACK_STATE_DIR/config.json.apply"; fi
  shift 2; "$@"
}
configuration_record_matches() { :; }
burst_prepare ${mode} ${timing}
cp "$SLACK_STATE_DIR/config.json" "$HOME/prepared.json"
if [[ '${mode}' != legacy ]]; then burst_confirm typed; cp "$SLACK_STATE_DIR/config.json" "$HOME/typed.json"; fi
burst_confirm busy_send
cp "$SLACK_STATE_DIR/config.json" "$HOME/covered.json"
`
      const result = spawnSync('/bin/bash', ['-c', program], { encoding: 'utf8', timeout: 5000,
        env: hostSafeChildEnv(home, { tools: ['jq', 'mv', 'cp', 'cat', 'grep', 'rm'], extras: { SCENARIO_ROOT: home,
          SLACK_STATE_DIR: home, SCENARIO_AD_SHIM_LOG: join(home, 'shim.log'), REAL_PERSONAS: join(home, 'persona.json'), REAL_KEY: 'burst' } }) })
      expect(result.error).toBeUndefined(); expect(result.status).toBe(0); expect(result.stderr).toBe('')
      for (const name of mode === 'legacy' ? ['prepared', 'covered'] : ['prepared', 'typed', 'covered']) {
        const config = JSON.parse(readFileSync(join(home, name + '.json'), 'utf8'))
        const expected = name === 'covered' ? covered : name === 'typed' ? typed : prepared
        expect(config.personas).toEqual(expected.personas)
        expect(() => parse(config)).not.toThrow()
        assertNoLeak(config)
      }
      assertNoLeak({ out: result.stdout, err: result.stderr })
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
test('burst diagnostic step assignments are fixed literals', () => {
  const file = ts.createSourceFile('burst-driver.ts', driverSource, ts.ScriptTarget.Latest, true)
  const labels: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'step') expect(node.initializer && ts.isStringLiteral(node.initializer)).toBe(true)
    if (ts.isBinaryExpression(node) && node.left.getText(file) === 'step') {
      expect(node.operatorToken.kind).toBe(ts.SyntaxKind.EqualsToken)
      expect(ts.isStringLiteral(node.right)).toBe(true)
      labels.push((node.right as ts.StringLiteral).text)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  expect(labels).toContain('row:get'); expect(labels).toContain('setup:mcp-json')
})
test('burst proof calls have an immediate caller label after helpers', () => {
  const file = ts.createSourceFile('burst-driver.ts', driverSource, ts.ScriptTarget.Latest, true)
  let proofs = 0
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ['proof', 'switches', 'custody'].includes(node.expression.expression.getText(file))) {
      let statement: ts.Node = node
      while (statement.parent && !ts.isBlock(statement.parent)) statement = statement.parent
      expect(ts.isBlock(statement.parent)).toBe(true)
      const siblings = (statement.parent as ts.Block).statements
      const previous = siblings[siblings.indexOf(statement as ts.Statement) - 1]
      expect(previous && ts.isExpressionStatement(previous)).toBe(true)
      const assignment = (previous as ts.ExpressionStatement).expression
      expect(ts.isBinaryExpression(assignment)).toBe(true)
      const expression = assignment as ts.BinaryExpression
      expect(expression.left.getText(file)).toBe('step')
      expect(ts.isStringLiteral(expression.right) && expression.right.text.startsWith('proof:')).toBe(true)
      proofs++
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  expect(proofs).toBeGreaterThan(0)
})
test.each([
  ['covered-custody-proof', 'seed lacks exact issued launch/session binding'],
  ['burst-proof', 'burst needs at least three distinct items'],
  ['burst-switch-proof', 'switch did not preserve the Conversation'],
  ['custody-gate', 'native gate release lacks its pending call'],
  ['transcript-receipts', 'Accepted item count differs'],
] as const)('burst catch preserves actual %s failure', (module, reason) => {
  const home = mkdtempSync(join(tmpdir(), 'burst-helper-failure-'))
  try {
    const before = burstRow(home, join(home, 'session.jsonl'))
    let failure: unknown
    try {
      if (module === 'covered-custody-proof') seedBindingProof({}, { caller_uuid: 'caller', delivery_request_id: 'request' }, before)
      if (module === 'burst-proof') burstParts([], [])
      if (module === 'burst-switch-proof') assertNoCompletedResend({ row: before } as SwitchSnapshot,
        { row: cannedGetResult({ ...before, session_id: 'foreign' }) } as SwitchSnapshot, [])
      if (module === 'custody-gate') {
        writeFileSync(gatePaths(home, 'seed').entered, JSON.stringify({ gate: 'seed', nonce: 'foreign', at: 1 }))
        releaseGate(home, 'seed', 'expected', 2)
      }
      if (module === 'transcript-receipts') {
        mkdirSync(join(home, 'queue')); writeFileSync(join(home, 'queue/burst.jsonl'), '')
        auditReceipts({ stateDir: home, key: 'burst', shimLog: join(home, 'shim.log'), transcripts: [] }, [], receiptAdapters)
      }
    } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe(reason)
    expect(driverFailure(failure)).toEqual([['FAIL: burst-driver: ' + reason]])
  } finally { rmSync(home, { recursive: true, force: true }) }
})
// Assertion-bearing functions in the driver/helper graph. The packed config,
// receipt adapters, client and filesystem remain external-error boundaries.
function burstLiteralMessages() {
  const sources: Record<string, string[] | null> = {
    'real-agent/burst-driver.ts': null,
    'real-agent/covered-custody-proof.ts': ['ownNativeEntries', 'pendingToolProof', 'seedBindingProof'],
    'real-agent/burst-proof.ts': null,
    'real-agent/burst-switch-proof.ts': null,
    'real-agent/custody-gate.ts': ['gatePaths', 'read', 'create', 'releaseGate'],
    'real-agent/native-input-proof.ts': ['check', 'identity', 'nativeInputContinuity', 'nativeInputAdmission'],
    'integration/fixtures/real-case-assertions.ts': ['callArgument', 'trueCallFlag'],
    'integration/fixtures/transcript-receipts.ts': ['packedReceiptAdapters', 'jsonLines', 'workloadItems', 'queuePath',
      'captureReceiptJournal', 'receiptJournal', 'readTranscripts', 'transcriptTokens', 'shimWords', 'completeShimLog',
      'readShimLog', 'argument', 'shimCommand', 'shimSends', 'personaTranscripts', 'diagnosticTime', 'receiptParts',
      'coveredPart', 'coveredBatchTexts', 'coveredTexts', 'receiptTakes', 'textMatches', 'durableCoveredReceipt',
      'coveredReceiptBindingFailure', 'coveredAuditError', 'refusedTextSends', 'auditReceipts'],
  }
  const literals = new Set<string>()
  let shimCalls = 0
  for (const [path, names] of Object.entries(sources)) {
    const file = ts.createSourceFile(path, readFileSync(join(import.meta.dir, path), 'utf8'), ts.ScriptTarget.Latest, true)
    // Resolve local bindings only; do not load imports or execute the helper.
    const options: ts.CompilerOptions = { noResolve: true, noLib: true, types: [] }
    const host = ts.createCompilerHost(options)
    host.getSourceFile = name => name === path ? file : undefined
    const checker = ts.createProgram([path], options, host).getTypeChecker()
    const roots = names === null ? [file] : file.statements.flatMap(statement => {
      if (ts.isFunctionDeclaration(statement) && statement.name && names.includes(statement.name.text)) return [statement as ts.Node]
      return ts.isVariableStatement(statement) ? statement.declarationList.declarations
        .filter(d => ts.isIdentifier(d.name) && names.includes(d.name.text)) : []
    })
    if (names) expect(roots).toHaveLength(names.length)
    let absentParameter: ts.ParameterDeclaration | undefined
    let absentBinding: ts.Symbol | undefined
    const visit = (node: ts.Node, attemptsOnly = false) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'shimSends') {
        const sendExits = node.parameters[1]!
        expect(sendExits.name.getText(file)).toBe('sendExits')
        expect(sendExits.initializer).toBeUndefined()
        expect(sendExits.dotDotDotToken).toBeUndefined()
        absentParameter = sendExits
        absentBinding = checker.getSymbolAtLocation(sendExits.name)
        expect(absentBinding).toBeDefined()
        // Check the entire helper before pruning, including nested functions
        // and branches. A shadowing declaration invalidates this bounded proof.
        const checkBinding = (candidate: ts.Node) => {
          if (ts.isIdentifier(candidate) && candidate.text === 'sendExits') {
            expect(checker.getSymbolAtLocation(candidate)).toBe(absentBinding)
          }
          ts.forEachChild(candidate, checkBinding)
        }
        checkBinding(node)
        attemptsOnly = true
      }
      // auditReceipts uses attempted calls, without Test 78's opt-in exit log.
      // Verify every shimSends reference in this graph is a one-argument call
      // before excluding only branches guarded by that absent argument.
      if (path === 'real-agent/burst-driver.ts' && ts.isIdentifier(node) && node.text === 'receipts') {
        // The driver's receipt namespace supports dot access only. Bracket
        // access, destructuring and aliases require a new reachability review.
        expect(ts.isVariableDeclaration(node.parent) && node.parent.name === node
          || ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node).toBe(true)
      }
      if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
        expect(node.argumentExpression.text).not.toBe('shimSends')
      }
      if (ts.isIdentifier(node) && node.text === 'shimSends'
        && !(ts.isFunctionDeclaration(node.parent) && node.parent.name === node)) {
        const callee = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node
        expect(ts.isCallExpression(callee.parent) && callee.parent.expression === callee).toBe(true)
        expect((callee.parent as ts.CallExpression).arguments).toHaveLength(1)
        expect((callee.parent as ts.CallExpression).arguments.some(ts.isSpreadElement)).toBe(false)
        shimCalls++
      }
      if (attemptsOnly && ts.isIfStatement(node) && ts.isBinaryExpression(node.expression)
        && node.expression.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
        && ts.isIdentifier(node.expression.left) && checker.getSymbolAtLocation(node.expression.left) === absentBinding
        && ts.isIdentifier(node.expression.right) && node.expression.right.text === 'undefined') {
        expect(checker.getSymbolAtLocation(node.expression.right)?.declarations ?? []).toHaveLength(0)
        if (node.elseStatement) visit(node.elseStatement, attemptsOnly)
        return
      }
      if (attemptsOnly && ts.isIdentifier(node) && node.text === 'sendExits') {
        // A new unguarded read or write invalidates the absent-argument proof.
        expect(node === absentParameter?.name).toBe(true)
      }
      let reason: ts.Expression | undefined
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Error') reason = node.arguments?.[0]
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        if (['assert', 'check', 'burstCheck', 'one'].includes(node.expression.text)) reason = node.arguments[1]
        if (node.expression.text === 'fail') reason = node.arguments[0]
      }
      if (reason && ts.isStringLiteral(reason)) literals.add(reason.text)
      ts.forEachChild(node, child => visit(child, attemptsOnly))
    }
    roots.forEach(root => visit(root))
  }
  expect(shimCalls).toBeGreaterThan(0)
  return literals
}
test('burst allowlist contains exactly the reachable fixed assertion literals', () => {
  const file = ts.createSourceFile('burst-driver.ts', driverSource, ts.ScriptTarget.Latest, true)
  let elements: ts.NodeArray<ts.Expression> | undefined
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'fixedMessages') {
      const initializer = node.initializer
      expect(initializer && ts.isNewExpression(initializer)).toBe(true)
      const array = (initializer as ts.NewExpression).arguments?.[0]
      expect(array && ts.isArrayLiteralExpression(array)).toBe(true)
      elements = (array as ts.ArrayLiteralExpression).elements
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  expect(elements).toBeDefined()
  expect(elements!.every(ts.isStringLiteral)).toBe(true)
  const allowed = elements!.map(element => (element as ts.StringLiteral).text)
  expect(allowed).toHaveLength(new Set(allowed).size)
  expect(allowed.sort()).toEqual([...burstLiteralMessages()].sort())
})
test('burst matrix reason vocabulary equals every deliveryFailureEvidence reason', () => {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/transcript-receipts.ts'), 'utf8')
  const file = ts.createSourceFile('transcript-receipts.ts', source, ts.ScriptTarget.Latest, true)
  const owner = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'deliveryFailureEvidence')!
  expect(owner).toBeDefined()
  const reasons = new Set<string>()
  const collect = (value: ts.Expression) => {
    if (ts.isStringLiteral(value)) reasons.add(value.text)
    else if (ts.isConditionalExpression(value)) { collect(value.whenTrue); collect(value.whenFalse) }
    else throw new Error('reason must use fixed literals')
  }
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'reason') collect(node.initializer!)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isIdentifier(node.left) && node.left.text === 'reason') collect(node.right)
    ts.forEachChild(node, visit)
  }
  visit(owner)
  const shell = readFileSync(join(import.meta.dir, 'real-agent/burst-scenario.sh'), 'utf8')
  const declared = shell.match(/local -r reasons='([^']+)'/)?.[1].split('|')
  expect(declared).toBeDefined()
  expect(declared!.sort()).toEqual([...reasons].sort())
})
const matrixOutputCases = {
  valid: { bytes: Buffer.from('\0recorded: delivery diagnostic {"reason":"successor-send-order","native":"private-canary"}\n'),
    visible: 'recorded: delivery diagnostic {"reason":"successor-send-order"}\n' },
  'unknown-reason': { bytes: Buffer.from('recorded: delivery diagnostic {"reason":"private-canary"}\n'), visible: '' },
  embedded: { bytes: Buffer.from('private-canary unrelated: recorded: delivery diagnostic {"reason":"successor-send-order"}\n'), visible: '' },
  'binary-fail': { bytes: Buffer.from('FAIL: fixed\0private-canary\n'), visible: 'withheld' },
  'control-fail': { bytes: Buffer.from('FAIL: fixed\x1bprivate-canary\n'), visible: 'withheld' },
  'invalid-utf8-fail': { bytes: Buffer.concat([Buffer.from('FAIL: fixed'), Buffer.from([255]), Buffer.from('private-canary\n')]), visible: 'withheld' },
  'printable-fail': { bytes: Buffer.from('FAIL: printable café ✓\n'), visible: 'FAIL: printable café ✓\n' },
} as const
test.each(['burst', 'switch'].flatMap(mode => ['kept', 'discarded'].flatMap(evidence => [
  ...['leg-failure', 'success', 'aggregate-failure'].map(outcome => [mode, evidence, outcome, 'valid'] as const),
  ...Object.keys(matrixOutputCases).filter(name => name !== 'valid').map(name => [mode, evidence, 'leg-failure', name] as const),
])))(
  'burst matrix %s evidence=%s outcome=%s output=%s retains logs, echoes failures and aggregates', (mode, evidenceMode, outcome, outputCase) => {
  const keepEvidence = evidenceMode === 'kept', output = matrixOutputCases[outputCase as keyof typeof matrixOutputCases]
  const root = mkdtempSync(join(tmpdir(), 'burst-matrix-log-'))
  try {
    const source = readFileSync(join(import.meta.dir, 'real-agent/burst-scenario.sh'), 'utf8')
    const matrix = source.match(/^burst_matrix\(\) \{[\s\S]*?^\}/m)![0]
    const logs = join(root, 'logs'), evidence = join(root, 'evidence'), entry = join(root, 'matrix.sh')
    mkdirSync(logs)
    writeFileSync(join(root, 'payload'), output.bytes)
    writeFileSync(entry, `set -euo pipefail
if [[ "$#" -gt 0 ]]; then
  printf 'private leg detail: %s\\n' "$1"
  if [[ "$OUTCOME" == leg-failure && ( "$1" == *fresh || "$1" == legacy ) ]]; then
    cat "$HOME/payload"
    printf 'FAIL: planted %s\\n' "$1"; exit 1
  fi
  printf 'recorded: successful leg %s\\n' "$1"
  exit 0
fi
burst_require_image() { :; }
mktemp() { printf '%s\\n' "$LOGS"; }
bun() { printf '%s\\n' "$@" > "$HOME/aggregate-argv"; if [[ "$OUTCOME" == aggregate-failure ]]; then return 7; fi; }
${matrix}
burst_matrix ${mode}
`)
    const result = spawnSync('/bin/bash', [entry], { encoding: 'utf8', timeout: 5000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'mkdir', 'cp', 'grep', 'rm', 'cat', 'sed'], extras: {
        LOGS: logs, ...(keepEvidence ? { REAL_AGENT_EVIDENCE_DIR: evidence } : {}),
        OUTCOME: outcome, BURST_SUPPORT_DIR: root, TEST_NAME: 'matrix-control',
      } }) })
    expect(result.error).toBeUndefined(); expect(result.status).toBe(outcome === 'success' ? 0 : 1); expect(result.stderr).toBe('')
    const legs = mode === 'burst' ? ['next_step-fresh', 'next_step-resume', 'after_turn-fresh', 'after_turn-resume'] : ['multi-held', 'legacy']
    const failures = outcome === 'leg-failure' ? legs.filter(leg => leg.endsWith('fresh') || leg === 'legacy') : []
    expect(result.stdout).toBe(failures.map(leg => (output.visible === 'withheld'
      ? `FAIL: ${leg}: failure line withheld (non-text bytes)\n` : output.visible) + 'FAIL: planted ' + leg + '\n').join('')
      + (outcome === 'success' ? 'PASS: matrix-control\n' : ''))
    expect(result.stdout).not.toContain('private-canary')
    expect(result.stdout).not.toContain('\0')
    expect(readFileSync(join(root, 'aggregate-argv'), 'utf8')).toBe(
      [join(root, 'burst-reports.ts'), mode, ...legs.map(leg => join(logs, leg))].join('\n') + '\n')
    expect(existsSync(logs)).toBe(false)
    expect(existsSync(evidence)).toBe(keepEvidence)
    if (keepEvidence) for (const leg of legs) expect(readFileSync(join(evidence, leg, 'leg.log'))).toEqual(Buffer.concat([
      Buffer.from('private leg detail: ' + leg + '\n'),
      ...(failures.includes(leg) ? [output.bytes, Buffer.from('FAIL: planted ' + leg + '\n')]
        : [Buffer.from('recorded: successful leg ' + leg + '\n')]),
    ]))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

const nonce = '1bc432a0-4e81-4e00-a691-7fd1de155111'
const row = { instance_id: 'cscb_burst', agent: 'claude', session_id: 'session', jsonl_path: '/scratch/session.jsonl',
  cwd: '/scratch/work', busy_send: 'covered', state: 'working' }
const text = (n: number) => `<channel message_id="${n}">burst ${n}</channel>`
const block = (name: string, gate: string, id: string) => ({ type: 'tool_use', name, id, input: { gate, nonce } })
function native(offset: number, at: number, value: any): TranscriptEntry {
  return { path: row.jsonl_path, offset, at, kind: 'other', value: { sessionId: row.session_id, uuid: 'native-' + offset, ...value } }
}
const assistant = (offset: number, at: number, content: any[], stop_reason = 'tool_use') => native(offset, at,
  { type: 'assistant', message: { role: 'assistant', content, stop_reason, id: 'message-' + offset } })
const result = (offset: number, at: number, id: string) => native(offset, at, { type: 'user', message: { role: 'user',
  content: [{ type: 'tool_result', tool_use_id: id, content: 'The requested gate was released. Acknowledge and end your turn.' }] } })
function batch(timing: 'next_step' | 'after_turn', texts = [text(1), text(2), text(3)], offset = timing === 'next_step' ? 30 : 90) {
  const body = texts.map((t, i) => `[agent-director: message ${i + 1} of ${texts.length}]\n${t}`).join('\n\n')
  return native(offset, timing === 'next_step' ? 110 : 230, timing === 'next_step'
    ? { type: 'attachment', attachment: { type: 'hook_additional_context', content: [body], hookEvent: 'PostToolBatch', hookName: 'PostToolBatch' } }
    : { type: 'user', origin: { kind: 'task-notification', producer: 'session-task' }, version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION,
      message: { role: 'user', content: claudeWakePrefix + body + claudeWakeSuffix } })
}
function fixture(timing: 'next_step' | 'after_turn' = 'next_step') {
  const journal: any[] = []
  for (const seq of [1, 2, 3]) journal.push(
    { kind: 'accepted', seq, source: 'slack', text: 'input ' + seq, received_at: 29 + seq },
    { kind: 'fixed', seq, parts: [text(seq)] },
    { kind: 'submitted', seq, part: 1, attempt: 1, at: 39 + seq, instance_id: row.instance_id,
      session_id: row.session_id, caller_uuid: 'caller', delivery_request_id: 'pair-' + seq })
  const lookups = [1, 2, 3].map(seq => ({ at: 49 + seq, value: { lookup: 'found', result: {
    class: 'held', final: false, instance_id: row.instance_id, caller_uuid: 'caller', request_id: 'pair-' + seq, launch_token: null,
  } } }))
  const seed = assistant(10, 10, [block(CUSTODY_TOOL, 'seed', 'tool-seed')])
  const held: HeldBurst = { instance: row.instance_id, launch: 'same-launch', seqs: [1, 2, 3], journal,
    lookups, barrier: { gate: 'seed', nonce, before: { row: { ...row }, at: 20 }, after: { row: { ...row }, at: 60 },
      lookupAt: 50, entered: { gate: 'seed', nonce, at: 15 }, released: false, ended: false, entries: [seed] } }
  const finalJournal = structuredClone(journal)
  for (const seq of [1, 2, 3]) finalJournal.push({ kind: 'delivered', seq, part: 1, at: 240 + seq,
    receipt: { path: 'agent-director:get-delivery', uuid: 'pair-' + seq },
    ad: { launch_token: 'same-launch', session_id: row.session_id, evidence_kind: 'transcript' } })
  const finalLookups = lookups.map(l => ({ ...l, value: { lookup: 'found', result: { ...l.value.result,
    final: true, class: 'delivered_confirmed', session_id: row.session_id, launch_token: 'same-launch', evidence_kind: 'transcript' } } }))
  const entries = [assistant(1, 1, [{ type: 'tool_use', name: 'Bash', id: 'tool-start', input: { command: 'printf burst-start' } }]),
    seed, result(20, 100, 'tool-seed'), assistant(40, 120, [block(CUSTODY_TOOL, 'head', 'tool-head')]),
    result(50, 180, 'tool-head'), assistant(60, 200, [{ type: 'text', text: 'OK' }], 'end_turn'), batch(timing)]
    .sort((a, b) => a.offset - b.offset)
  const final = { row: { ...row }, journal: finalJournal, entries, lookups: finalLookups }
  return { held, final }
}
const cleanAudit = () => ({ duplicates: 0 })
function inertEntry(script: string, args: string[], imagePresent = false) {
  const root = mkdtempSync(join(tmpdir(), 'burst-entry-guard-'))
  try {
    const bin = join(root, 'bin'), entry = join(root, script), marker = join(root, 'image-marker')
    const evidence = join(root, 'evidence'), probe = join(root, 'processes')
    mkdirSync(bin)
    if (imagePresent) writeFileSync(marker, '')
    // Redirect only the image observation in a scratch copy. Even inside the
    // CI image this proves refusal with the marker absent. Every other byte
    // of the actual entry is retained; its support file and PATH are inert.
    writeFileSync(entry, readFileSync(join(import.meta.dir, 'real-agent', script), 'utf8')
      .replaceAll('/etc/cscb-ci-image', marker))
    writeFileSync(join(root, 'burst-scenario.sh'), 'printf "support-sourced\\n" >> "$PROBE_LOG"\nexit 91\n')
    writeFileSync(join(bin, 'dirname'), '#!/bin/bash\nprintf "%s\\n" "$0" >> "$PROBE_LOG"\nprintf "%s\\n" "$ENTRY_SUPPORT_DIR"\n', { mode: 0o700 })
    for (const tool of ['mktemp', 'mkdir', 'bash', 'bun', 'node', 'claude', 'codex', 'rm']) {
      writeFileSync(join(bin, tool), '#!/bin/bash\nprintf "%s\\n" "$0" >> "$PROBE_LOG"\nexit 91\n', { mode: 0o700 })
    }
    const child = spawnSync('/bin/bash', [entry, ...args], {
      env: hostSafeChildEnv(root, { tools: [], pathDirs: [bin], extras: {
        REAL_AGENT_EVIDENCE_DIR: evidence, PROBE_LOG: probe, ENTRY_SUPPORT_DIR: root, TMPDIR: root,
      } }), encoding: 'utf8', timeout: 5000,
    })
    return { child, evidenceCreated: existsSync(evidence), started: existsSync(probe) ? readFileSync(probe, 'utf8') : '' }
  } finally { rmSync(root, { recursive: true, force: true }) }
}
test.each([
  ['test-109-fmk-real-burst.sh', []],
  ['test-109-fmk-real-burst.sh', ['next_step-fresh']],
  ['test-110-fmk-real-delivery-switch.sh', []],
  ['test-110-fmk-real-delivery-switch.sh', ['multi-held']],
  ['test-110-fmk-real-delivery-switch.sh', ['legacy']],
] as const)('entry %s args=%j refuses before sourcing, evidence writes or report/native processes', (script, args) => {
  const result = inertEntry(script, [...args])
  expect(result.child.error).toBeUndefined(); expect(result.child.status).toBe(2)
  expect(result.child.stdout).toBe('')
  expect(result.child.stderr).toBe('FAIL: ' + script.slice(0, -3) + ' requires the CI image\n')
  expect(result.evidenceCreated).toBe(false); expect(result.started).toBe('')
})
test('entry refusal probe detects work when its scratch marker is present', () => {
  const result = inertEntry('test-109-fmk-real-burst.sh', [], true)
  expect(result.child.error).toBeUndefined()
  expect(result.child.status).not.toBe(2)
  expect(result.started).toContain('/bin/dirname')
  expect(result.started).toContain('support-sourced')
  expect(result.evidenceCreated).toBe(false)
})
test.each(['burst_ctl', 'burst_push', 'burst_prepare', 'burst_seed', 'burst_confirm', 'burst_restart'])(
  '%s refuses before mutation when either image or scenario HOME guard fails', entry => {
    const root = mkdtempSync(join(tmpdir(), 'burst-helper-guard-'))
    try {
      const source = readFileSync(join(import.meta.dir, 'real-agent/burst-scenario.sh'), 'utf8')
      const functions = source.slice(source.indexOf('burst_matrix()'))
      const guards = `
require_ci_image() { printf 'image:%s\\n' "$1"; if [[ "$GUARD_FAILURE" == image ]]; then exit 71; fi; }
require_scenario_home() { printf 'home:%s\\n' "$1"; exit 72; }
`
      for (const failure of ['image', 'home']) {
        const child = spawnSync('/bin/bash', ['-c', 'set -euo pipefail\n' + guards + functions + '\n' + entry + ' value next_step'], {
          env: hostSafeChildEnv(root, { tools: [], extras: {
            GUARD_FAILURE: failure, SCENARIO_ROOT: root, SLACK_STATE_DIR: join(root, 'state'),
          } }), encoding: 'utf8', timeout: 5000,
        })
        expect(child.error).toBeUndefined(); expect(child.status).toBe(failure === 'image' ? 71 : 72)
        expect(child.stdout).toBe('image:' + entry + '\n' + (failure === 'home' ? 'home:' + entry + '\n' : ''))
        expect(child.stderr).toBe('')
        expect(existsSync(join(root, 'burst-config.json'))).toBe(false)
        expect(existsSync(join(root, 'burst-restart.out'))).toBe(false)
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
test.skipIf(existsSync('/etc/cscb-ci-image'))('image-only burst driver refuses on the host before loading package/config', () => {
  const home = mkdtempSync(join(tmpdir(), 'burst-guard-'))
  try {
    const child = runInFakeHome({ scriptPath: join(import.meta.dir, 'real-agent/burst-driver.ts'), args: ['setup', 'unused'],
      home, tools: [], timeoutMs: 5000,
    })
    expect(child.observedHomedir).toBe(home); expect(child.status).toBe(2)
    expect(child.payloadStdout).toBe('')
    expect(child.stderr).toBe('FAIL: burst-driver requires the CI image\n')
  } finally { rmSync(home, { recursive: true, force: true }) }
})
test.each(['next_step', 'after_turn'] as const)('three Held parts arrive in one exact native %s batch', timing => {
  const f = fixture(timing)
  expect(assertHeldBurst(f.held)).toHaveLength(3)
  let audits = 0
  expect(assertBurstFinal(f.held, f.final, timing, () => { audits++; return cleanAudit() })).toMatchObject({ parts: 3, timing })
  expect(audits).toBe(1)
})
test.each([
  ['start-echo', 'after_turn', 'tool-start'],
  ['head-result-echo', 'next_step', 'tool-head'],
  ['real-duplicate', 'after_turn', 'tool-start'],
] as const)('burst conversation-record tool blocks: %s', (mode, timing, id) => {
  const f = fixture(timing)
  expect(assertBurstFinal(f.held, f.final, timing, cleanAudit)).toMatchObject({ parts: 3, timing })
  const original = f.final.entries.find(e => e.value.message?.content?.some?.((b: any) =>
    mode === 'head-result-echo' ? b.type === 'tool_result' && b.tool_use_id === id : b.type === 'tool_use' && b.id === id))!
  const shape = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/native-attachment-membership/claude-304-api-request-blob.json'), 'utf8')).record
  const value = mode === 'real-duplicate' ? structuredClone(original.value)
    : { ...shape, sessionId: original.value.sessionId, message: { ...shape.message,
      role: original.value.message.role, content: structuredClone(original.value.message.content) } }
  if (mode === 'head-result-echo') expect(value.message.role).toBe('user')
  f.final.entries.push({ ...original, offset: original.offset + 1, at: original.at + 1, value })
  f.final.entries.sort((a, b) => a.offset - b.offset)
  if (mode === 'real-duplicate') {
    expect(() => assertBurstFinal(f.held, f.final, timing, cleanAudit)).toThrow('missing initial foreground tool step')
  } else expect(assertBurstFinal(f.held, f.final, timing, cleanAudit)).toMatchObject({ parts: 3, timing })
})
test.each([
  ['one missing Held', (f: ReturnType<typeof fixture>) => { f.held.lookups.pop() }],
  ['one not found', (f: ReturnType<typeof fixture>) => { f.held.lookups[1]!.value.lookup = 'unknown' }],
  ['one already final', (f: ReturnType<typeof fixture>) => { f.held.lookups[2]!.value.result.final = true }],
  ['one merely queued', (f: ReturnType<typeof fixture>) => { f.held.lookups[1]!.value.result.class = 'queued' }],
  ['late Held', (f: ReturnType<typeof fixture>) => { f.held.lookups[2]!.at = 61 }],
  ['release before checkpoint', (f: ReturnType<typeof fixture>) => { f.held.barrier.released = true }],
  ['tool ended', (f: ReturnType<typeof fixture>) => { f.held.barrier.ended = true }],
  ['not authoritative working', (f: ReturnType<typeof fixture>) => { f.held.barrier.after.row.state = 'waiting' }],
  ['foreign Held', (f: ReturnType<typeof fixture>) => { f.held.lookups[1]!.value.result.request_id = 'other' }],
  ['oversized wrapped burst', (f: ReturnType<typeof fixture>) => { f.held.journal.find(r => r.kind === 'fixed').parts = ['x'.repeat(9600)] }],
  ['swapped Pair order', (f: ReturnType<typeof fixture>) => {
    const rows = f.held.journal, a = rows.findIndex(r => r.kind === 'submitted'), b = rows.findIndex(r => r.kind === 'submitted' && r.seq === 2)
    ;[rows[a], rows[b]] = [rows[b], rows[a]]
  }],
] as const)('Held checkpoint rejects %s', (_name, mutate) => {
  const f = fixture(); mutate(f)
  expect(() => assertHeldBurst(f.held)).toThrow()
})
test.each([
  ['split across two hand-overs with equal launch tokens', (f: ReturnType<typeof fixture>) => {
    f.final.entries = f.final.entries.filter(e => e.value.type !== 'attachment')
    f.final.entries.push(batch('next_step', [text(1)], 30), batch('next_step', [text(2), text(3)], 35))
  }],
  ['swapped order', (f: ReturnType<typeof fixture>) => {
    f.final.entries = f.final.entries.filter(e => e.value.type !== 'attachment')
    f.final.entries.push(batch('next_step', [text(2), text(1), text(3)]))
  }],
  ['foreign receipt', (f: ReturnType<typeof fixture>) => { f.final.entries.find(e => e.value.type === 'attachment')!.value.sessionId = 'foreign' }],
  ['foreign batch slot', (f: ReturnType<typeof fixture>) => {
    f.final.entries = f.final.entries.filter(e => e.value.type !== 'attachment')
    f.final.entries.push(batch('next_step', [text(1), text(2), text(3), 'foreign']))
  }],
  ['extra take-in', (f: ReturnType<typeof fixture>) => { f.final.entries.push(batch('next_step', [text(1)], 80)) }],
  ['missing take-in', (f: ReturnType<typeof fixture>) => { f.final.entries = f.final.entries.filter(e => e.value.type !== 'attachment') }],
  ['receipt before tool result', (f: ReturnType<typeof fixture>) => { f.final.entries.find(e => e.value.type === 'attachment')!.offset = 15 }],
  ['receipt after next tool', (f: ReturnType<typeof fixture>) => { f.final.entries.find(e => e.value.type === 'attachment')!.offset = 45 }],
  ['changed Conversation', (f: ReturnType<typeof fixture>) => { f.final.row.session_id = 'new-session' }],
  ['wrong completing Result', (f: ReturnType<typeof fixture>) => { f.final.lookups[1]!.value.result.request_id = 'other' }],
  ['foreign durable binding', (f: ReturnType<typeof fixture>) => { f.final.journal.find(r => r.kind === 'delivered').ad.launch_token = 'other' }],
  ['matching foreign launch in Result and queue', (f: ReturnType<typeof fixture>) => {
    f.final.lookups[0]!.value.result.launch_token = 'foreign-launch'
    f.final.journal.find(r => r.kind === 'delivered').ad.launch_token = 'foreign-launch'
  }],
  ['missing initial tool step', (f: ReturnType<typeof fixture>) => { f.final.entries = f.final.entries.filter(e => e.offset !== 1) }],
  ['extra boundary before intake', (f: ReturnType<typeof fixture>) => {
    f.final.entries.push(assistant(25, 105, [{ type: 'tool_use', name: 'Bash', id: 'extra', input: { command: 'true' } }]))
  }],
  ['intake timestamp before release checkpoint', (f: ReturnType<typeof fixture>) => {
    f.final.entries.find(e => e.value.type === 'attachment')!.at = 45
  }],
  ['missing durable completion', (f: ReturnType<typeof fixture>) => { f.final.journal.pop() }],
  ['swapped durable completions', (f: ReturnType<typeof fixture>) => { f.final.journal.push(f.final.journal.splice(9, 1)[0]) }],
] as const)('final burst rejects %s', (_name, mutate) => {
  const f = fixture(); mutate(f)
  expect(() => assertBurstFinal(f.held, f.final, 'next_step', cleanAudit)).toThrow()
})
test('turn-end wake cannot certify next_step; same-turn batch cannot certify after_turn', () => {
  const wait = fixture('after_turn'), steer = fixture()
  expect(() => assertBurstFinal(wait.held, wait.final, 'next_step', cleanAudit)).toThrow()
  expect(() => assertBurstFinal(steer.held, steer.final, 'after_turn', cleanAudit)).toThrow()
  wait.final.entries = wait.final.entries.filter(e => e.value.message?.stop_reason !== 'end_turn')
  expect(() => assertBurstFinal(wait.held, wait.final, 'after_turn', cleanAudit)).toThrow()
})
test('shared full-queue audit is required even when the local hand-over proof passes', () => {
  const f = fixture()
  expect(() => assertBurstFinal(f.held, f.final, 'next_step', () => { throw new Error('shared audit missing receipt') })).toThrow('shared audit')
  expect(() => assertBurstFinal(f.held, f.final, 'next_step', () => ({ duplicates: 1 }))).toThrow('extra take-in')
})

function typedFixture() {
  const { held } = fixture(), journal = structuredClone(held.journal)
  const entries: TranscriptEntry[] = [], calls: SwitchSnapshot['calls'] = []
  const lookups = held.lookups.map(l => ({ ...l, value: { lookup: 'found', result: {
    ...l.value.result, final: true, class: 'not_started', reason: 'delivery_switched', resend_safe: true, retry_with: 'new_id',
  } } }))
  for (const seq of held.seqs) {
    journal.push({ kind: 'refused', seq, attempt: 1, at: 80 },
      { kind: 'sent', seq, part: 1, attempt: 2, send_kind: 'text', at: 90 + 20 * seq, session_id: row.session_id },
      { kind: 'delivered', seq, part: 1, at: 100 + 20 * seq, receipt: { path: row.jsonl_path, uuid: 'typed-' + seq } })
    entries.push({ ...native(100 * seq, 95 + 20 * seq, { type: 'user', uuid: 'typed-' + seq,
      message: { role: 'user', content: text(seq) } }), kind: 'take-in', text: text(seq), uuid: 'typed-' + seq })
    calls.push({ at: 39 + seq, words: ['send-keys', '--instance-id', row.instance_id, '--text', text(seq), '--caller-uuid', 'caller', '--delivery-request-id', 'pair-' + seq] },
      { at: 90 + 20 * seq, words: ['send-keys', '--instance-id', row.instance_id, '--text', text(seq), '--no-enter'] },
      { at: 91 + 20 * seq, words: ['send-keys', '--instance-id', row.instance_id, '--key', 'Enter'] })
  }
  const snapshot: SwitchSnapshot = { row: { ...row, busy_send: 'not_covered' }, journal, entries, calls, lookups }
  return { held, snapshot }
}
test('three real Held Finals are refused then typed exactly once in FIFO in the same Conversation', () => {
  const f = typedFixture()
  expect(assertTypedSwitch(f.held, f.snapshot, cleanAudit)).toEqual({ refused: 3, typed: 3 })
})
function queuedTypedFixture() {
  const { held } = fixture(), barrier = structuredClone(held.barrier)
  barrier.gate = 'head'; barrier.entered.gate = 'head'
  barrier.before.row.busy_send = 'not_covered'; barrier.after.row.busy_send = 'not_covered'
  barrier.entries = [assistant(10, 10, [block(CUSTODY_TOOL, 'head', 'tool-head')])]
  return { before: { ...row, busy_send: 'not_covered' }, barrier,
    journal: [{ kind: 'accepted', seq: 4, received_at: 30 }, { kind: 'fixed', seq: 4, parts: ['waiting'] }] as any[] }
}
test('Typed to Busy Send keeps a waiting message in the same Conversation', () => {
  const f = queuedTypedFixture()
  expect(() => assertTypedQueue(f.before, f.journal, 4, f.barrier)).not.toThrow()
  f.barrier.entries = [] // native MCP entry can precede the transcript flush
  expect(() => assertTypedQueue(f.before, f.journal, 4, f.barrier)).not.toThrow()
})
test.each(['sent', 'submitted', 'delivered', 'submission-blocked', 'refused', 'abandoned'])(
  'waiting Typed return rejects %s before the switching Launch', kind => {
    const f = queuedTypedFixture(); f.journal.push({ kind, seq: 4 })
    expect(() => assertTypedQueue(f.before, f.journal, 4, f.barrier)).toThrow()
  })
test('waiting Typed return rejects changed Conversation, completed gate and non-working coverage', () => {
  const f = queuedTypedFixture()
  f.barrier.after.row.session_id = 'foreign'
  expect(() => assertTypedQueue(f.before, f.journal, 4, f.barrier)).toThrow()
  const g = queuedTypedFixture(); g.barrier.ended = true
  expect(() => assertTypedQueue(g.before, g.journal, 4, g.barrier)).toThrow()
  const h = queuedTypedFixture(); h.barrier.after.row.state = 'waiting'
  expect(() => assertTypedQueue(h.before, h.journal, 4, h.barrier)).toThrow()
})
test.each([
  ['not every Pair ended', (f: ReturnType<typeof typedFixture>) => { f.snapshot.lookups.pop() }],
  ['unsafe Final', (f: ReturnType<typeof typedFixture>) => { f.snapshot.lookups[1]!.value.result.resend_safe = false }],
  ['not a switch Final', (f: ReturnType<typeof typedFixture>) => { f.snapshot.lookups[1]!.value.result.reason = 'conversation_replaced' }],
  ['missing refusal', (f: ReturnType<typeof typedFixture>) => { f.snapshot.journal = f.snapshot.journal.filter(r => r.kind !== 'refused' || r.seq !== 2) }],
  ['typed before own refusal', (f: ReturnType<typeof typedFixture>) => { f.snapshot.journal.find(r => r.kind === 'refused').at = 999 }],
  ['typed twice', (f: ReturnType<typeof typedFixture>) => { f.snapshot.calls.push(f.snapshot.calls[1]!) }],
  ['duplicate Enter', (f: ReturnType<typeof typedFixture>) => { f.snapshot.calls.push(f.snapshot.calls[2]!) }],
  ['missing Enter', (f: ReturnType<typeof typedFixture>) => { f.snapshot.calls.splice(2, 1) }],
  ['duplicate take-in', (f: ReturnType<typeof typedFixture>) => { f.snapshot.entries.push(f.snapshot.entries[1]!) }],
  ['reordered take-in', (f: ReturnType<typeof typedFixture>) => { f.snapshot.entries.reverse() }],
  ['replaced Conversation', (f: ReturnType<typeof typedFixture>) => { f.snapshot.row.session_id = 'other' }],
  ['old Pair dispatched again', (f: ReturnType<typeof typedFixture>) => { f.snapshot.calls.push(f.snapshot.calls[0]!) }],
  ['foreign receipt', (f: ReturnType<typeof typedFixture>) => { f.snapshot.entries[1]!.path = '/foreign/session.jsonl' }],
] as const)('multi-Held switch rejects %s', (_name, mutate) => {
  const f = typedFixture(); mutate(f)
  expect(() => assertTypedSwitch(f.held, f.snapshot, cleanAudit)).toThrow()
})

function legacyFixture() {
  const f = fixture()
  const beforeJournal = f.held.journal.filter(r => r.kind !== 'submitted')
  const sent = { kind: 'sent', seq: 1, attempt: 1, part: 1, send_kind: 'text', at: 40, session_id: 'previous-session' }
  beforeJournal.push(sent)
  const snapshot: SwitchSnapshot = { ...f.final, calls: [1, 2, 3].map(seq => ({ at: 39 + seq,
    words: ['send-keys', '--instance-id', row.instance_id, '--text', text(seq), '--delivery-request-id', 'pair-' + seq] })) }
  snapshot.journal.push(sent)
  return { before: { row: { ...row, session_id: 'previous-session', busy_send: 'not_covered' }, journal: beforeJournal, seqs: [1, 2, 3] }, snapshot }
}
test('previous-session legacy sent head submits covered and every successor follows', () => {
  const f = legacyFixture()
  expect(() => assertLegacySwitch(f.before, f.snapshot, cleanAudit)).not.toThrow()
})
test.each([
  ['same-session legacy head', (f: ReturnType<typeof legacyFixture>) => { f.before.row.session_id = row.session_id; f.before.journal.at(-1)!.session_id = row.session_id }],
  ['already-receipted head', (f: ReturnType<typeof legacyFixture>) => { f.before.journal.push({ kind: 'delivered', seq: 1 }) }],
  ['successor passed pending head', (f: ReturnType<typeof legacyFixture>) => { f.before.journal.push({ kind: 'sent', seq: 2 }) }],
  ['head never submitted covered', (f: ReturnType<typeof legacyFixture>) => { f.snapshot.journal = f.snapshot.journal.filter(r => r.kind !== 'submitted' || r.seq !== 1) }],
  ['later part typed', (f: ReturnType<typeof legacyFixture>) => { f.snapshot.journal.push({ kind: 'sent', seq: 2 }) }],
  ['reordered covered handover', (f: ReturnType<typeof legacyFixture>) => {
    f.snapshot.entries = f.snapshot.entries.filter(e => e.value.type !== 'attachment')
    f.snapshot.entries.push(batch('next_step', [text(2), text(1), text(3)]))
  }],
] as const)('legacy switch rejects %s', (_name, mutate) => {
  const f = legacyFixture(); mutate(f)
  expect(() => assertLegacySwitch(f.before, f.snapshot, cleanAudit)).toThrow()
})
test('switch back requires actual coverage, same Conversation, own Final and shared exact audit', () => {
  const f = legacyFixture(), s = f.snapshot
  s.journal = s.journal.filter(r => r.seq === 1)
  s.lookups = s.lookups.slice(0, 1)
  s.entries = [batch('next_step', [text(1)])]
  expect(() => assertCoveredReturn(row, s, 1, cleanAudit)).not.toThrow()
  expect(() => assertCoveredReturn(row, s, 1, () => ({ duplicates: 1 }))).toThrow()
  s.row = { ...row, busy_send: 'not_covered' }
  expect(() => assertCoveredReturn(row, s, 1, cleanAudit)).toThrow()
})
test('switch back forbids even a same-Pair repeat call for already completed parts', () => {
  const { snapshot: before } = typedFixture(), after = structuredClone(before)
  after.row.busy_send = 'covered'
  expect(() => assertNoCompletedResend(before, after, [1, 2, 3])).not.toThrow()
  after.calls.push({ ...after.calls[0]!, at: 999 })
  expect(() => assertNoCompletedResend(before, after, [1, 2, 3])).toThrow('resent')
  after.calls.pop(); after.journal.push({ kind: 'sent', seq: 1, at: 999 })
  expect(() => assertNoCompletedResend(before, after, [1, 2, 3])).toThrow('reopened')
})
const usage = 'duplicates: 0\ntokens: {"input":2,"output":3,"cache_read":0,"cache_creation":1}\n'
test('all four burst legs and both switch legs contribute once to matrix accounting', () => {
  expect(combineBurstReports('burst', [usage, usage, usage, usage])).toMatchObject({ duplicates: 0, tokens: { input: 8, output: 12 } })
  expect(combineBurstReports('switch', [usage, usage])).toMatchObject({ duplicates: 0, tokens: { input: 4, output: 6 } })
  for (const logs of [[usage], [usage, ''], [usage, usage, usage], [usage + usage, usage]]) {
    expect(() => combineBurstReports('burst', logs)).toThrow()
    expect(() => combineBurstReports('switch', logs)).toThrow()
  }
})
function dryLeg(script: string, leg: string) {
  const root = mkdtempSync(join(tmpdir(), 'burst-dry-'))
  try {
    // Execute the real entry body; replace only its sourced I/O boundary with
    // inert shell functions. No image, HOME, AD, native or model launch runs.
    const marker = join(root, 'ci-image')
    writeFileSync(marker, '')
    const source = readFileSync(join(import.meta.dir, 'real-agent', script), 'utf8')
      .replaceAll('/etc/cscb-ci-image', marker).replace(/^source .*$/gm, ':')
    const stubs = `
burst_prepare() { printf 'prepare %s %s\\n' "$1" "$2"; REAL_KEY=key; SERVER_PID=123; SCENARIO_AD_SHIM_LOG="$DRY_ROOT/ad.log"; }
burst_matrix() { return 8; }
burst_ctl() { printf 'ctl %s\\n' "$*"; }
burst_seed() { printf 'seed\\n'; }
burst_push() { printf 'push %s\\n' "$1"; }
burst_confirm() { printf 'confirm %s\\n' "$1"; }
burst_restart() { printf 'restart\\n'; }
real_prove_resume() { printf 'resume %s\\n' "$*"; }
real_wait_delivery() { printf 'delivery %s\\n' "$*"; }
real_wait_idle() { :; }
real_wait_launch() { :; }
real_finish() { :; }
real_fault() { printf 'fault %s\\n' "$*"; }
start_server() { printf 'start\\n'; }
stop_server() { printf 'stop %s\\n' "$*"; }
wait_until() { shift 2; "$@"; }
fail() { exit 9; }
`
    return spawnSync('bash', ['-c', stubs + source, 'burst-dry', leg], {
      env: hostSafeChildEnv(root, { tools: ['bash'], extras: { DRY_ROOT: root } }), encoding: 'utf8', timeout: 5000,
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
}
test.each(['next_step-fresh', 'next_step-resume', 'after_turn-fresh', 'after_turn-resume'])(
  'burst shell dry run retains three Held admissions before gate release: %s', leg => {
    const run = dryLeg('test-109-fmk-real-burst.sh', leg)
    expect(run.error).toBeUndefined(); expect(run.status).toBe(0); expect(run.stderr).toBe('')
    const lines = run.stdout.split('\n')
    expect(lines.filter(l => l.startsWith('push '))).toEqual(['push 1', 'push 2', 'push 3'])
    expect(lines.indexOf('push 3')).toBeLessThan(lines.indexOf('ctl held'))
    expect(lines.indexOf('ctl held')).toBeLessThan(lines.indexOf('ctl release seed'))
    expect(lines.indexOf('ctl head')).toBeLessThan(lines.indexOf('ctl release head'))
    expect(lines.indexOf('ctl release head')).toBeLessThan(lines.indexOf('ctl final'))
    expect(lines.filter(l => l.startsWith('resume '))).toEqual(leg.endsWith('resume')
      ? [`resume key busy_send server-start ${leg.split('-')[0]}`] : [])
  })
test('switch shell dry run retains both switches and the legacy in-flight precondition', () => {
  const multi = dryLeg('test-110-fmk-real-delivery-switch.sh', 'multi-held')
  expect(multi.status).toBe(0); expect(multi.stderr).toBe('')
  expect(multi.stdout).toContain('ctl held\nconfirm typed\nctl held\nrestart\ndelivery key 3\nctl typed')
  expect(multi.stdout).toContain('ctl typed-seed\nctl typed-head\npush 4\nctl queued-return\nconfirm busy_send\nctl queued-return\nrestart\ndelivery key 4\nctl return')
  const legacy = dryLeg('test-110-fmk-real-delivery-switch.sh', 'legacy')
  expect(legacy.status).toBe(0); expect(legacy.stderr).toBe('')
  expect(legacy.stdout).toContain('fault send-keys no_enter swallow 99999')
  expect(legacy.stdout).toContain('ctl legacy-before\nconfirm busy_send\nstop --stop-bots\nstart')
  expect(legacy.stdout).toContain('ctl legacy-final')
})
