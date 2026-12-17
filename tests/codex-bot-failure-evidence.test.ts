/** Synthetic failure diagnostics/transport only; no Docker, AD or native agent. */
import { afterEach, describe, expect, test } from 'bun:test'
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { BOT_EVIDENCE_FAILURE_REASONS, BOT_LEGS, botEvidenceFailureReason, recordBotAssertion } from './integration/fixtures/codex-bot-records.ts'
import { BOT_FAILURE_DIRECTORY, BOT_FAILURE_FILE_BYTES, BOT_FAILURE_TOTAL_BYTES, BOT_FAILURE_MAX_FILES, BOT_FAILURE_SUMMARY_ROWS, captureBotFailureEvidence } from './real-agent/bot-failure-evidence.ts'
import { redactSlackLogText } from '../src/slack-log-redaction.ts'
import { collectCollab, remoteDirectory } from '../scripts/sched-lanes/collab1.ts'
import { assertExportableEvidence } from '../scripts/sched-lanes/collab1-remote.ts'
import { treeDigest } from '../scripts/sched-lanes/context.ts'
import { checkResultsOwnership, firstFailLine, readIntegrityEvidence, type IntegrityInputs } from '../scripts/ci-run.ts'
import * as proof from './integration/fixtures/codex-bot-records.ts'
import { CODEX_HOST, CODEX_MODEL } from '../scripts/sched-lanes/settings.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, LEAK_SENTINEL } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'

const roots: string[] = []
const scratch = () => { const path = mkdtempSync(join(tmpdir(), 'cscb-bot-failure-')); roots.push(path); return path }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const fixtures = join(import.meta.dir, 'integration/fixtures')
const shell = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
const declaration = (name: string) => shell.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]

describe('closed Test 78 assertion reasons', () => {
  test.each([...BOT_EVIDENCE_FAILURE_REASONS])('%s is emitted as a fixed literal', reason => {
    const error = new Error(reason, { cause: { text: LEAK_SENTINEL } })
    error.stack = `/private/${LEAK_SENTINEL}/transcript`
    const line = `FAIL: codex-bot ${botEvidenceFailureReason(error)}`
    expect(line).toBe(`FAIL: codex-bot ${reason}`)
    assertNoLeak(line)
  })
  test('the reviewed list exactly covers assertion/helper literals', () => {
    const reasons = new Set<string>()
    for (const name of ['codex-bot-records.ts', 'codex-bot-assertions.ts']) {
      const source = ts.createSourceFile(name, readFileSync(join(fixtures, name), 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && /(?:^|\.)requireEvidence$/.test(node.expression.getText(source))) {
          const reason = node.arguments[1]
          expect(reason && ts.isStringLiteral(reason)).toBe(true)
          if (reason && ts.isStringLiteral(reason)) reasons.add(reason.text)
        }
        if (ts.isNewExpression(node) && node.expression.getText(source) === 'Error') {
          const reason = node.arguments?.[0]
          if (reason && ts.isStringLiteral(reason)) reasons.add(reason.text)
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    // These two import-safe file proofs are called by the observer; the file
    // host CLI's setup failures have their own closed transport diagnostic.
    reasons.add('aborted-after-failed-leg') // failure hook fallback, checked against the captured exit snapshot below
    reasons.add('evidence-unavailable-or-rejected') // shared fallback for unknown and non-assertion failures
    for (const name of ['download_attachment', 'edit_message', 'fetch_messages', 'react', 'reply', 'set_channel_delivery'])
      for (const prefix of ['unexpected-tool-prompt:', 'stale-tool-prompt:']) reasons.add(prefix + name)
    reasons.add('stale-tool-prompt:unknown')
    reasons.add('file-transfer-evidence-invalid'); reasons.add('upload-evidence-invalid')
    expect<string[]>([...BOT_EVIDENCE_FAILURE_REASONS]).toEqual([...reasons].sort())
    expect(new Set(BOT_EVIDENCE_FAILURE_REASONS).size).toBe(BOT_EVIDENCE_FAILURE_REASONS.length)
  })
  test('unknown, decorated and hostile errors expose no path, body, token or property', () => {
    const text = `PRIVATE-SLACK-${LEAK_SENTINEL}`, path = `/private/${LEAK_SENTINEL}/native.jsonl`, token = fakeToken(BOT_TOKEN_PREFIX)
    const hostile = new Error()
    Object.defineProperty(hostile, 'message', { get() { throw new Error(text) } })
    const inputs = [new Error(text), new Error(path), new Error(token), new Error('unreviewed-fixed-reason'),
      ...['native-not-idle', 'mcp-recovery-log-invalid'].flatMap(reason => [new Error(reason + '\n' + text), new Error(path + reason), new Error(reason + '-suffix')]),
      { message: 'native-not-idle', text }, 'native-not-idle', null, hostile]
    const output = inputs.map(botEvidenceFailureReason)
    expect(output.every(value => value === 'evidence-unavailable-or-rejected')).toBe(true)
    assertNoLeak(output)
  })
  test('the actual inner and outer CLI failure sinks use only the closed mapper', () => {
    const source = readFileSync(join(fixtures, 'codex-bot-assertions.ts'), 'utf8')
    expect(source).toContain('const reason = proof.botEvidenceFailureReason(error)')
    expect(source).toContain('FAIL: codex-bot ${reason}')
    expect(source).toContain('FAIL: codex-bot ${botEvidenceFailureReason(error)}')
    expect(source).not.toContain('${error.message}')
    expect(source.match(/proof\.recordBotAssertion\(.*process\.env\.BOT_DIAGNOSTIC_POLL\)/g)).toHaveLength(2)
  })
})

const jsonLines = (rows: unknown[]) => rows.map(row => JSON.stringify(row) + '\n').join('')
const sessionHeader = { type: 'session_meta', payload: { id: 'own-session' } }
const response = (payload: object) => ({ type: 'response_item', payload })
const call = (id: string, name: string) => response({ type: 'function_call', name, call_id: id, arguments: LEAK_SENTINEL })
const toolOutput = (id: string, value: unknown) => response({ type: 'function_call_output', call_id: id, output: JSON.stringify(value) })

function setup() {
  const root = scratch(), stateDir = join(root, 'state-main'), bot = join(root, 'codex-bot')
  const runDir = join(root, 'lane'), shard = join(runDir, 'shard-1'), output = join(shard, BOT_FAILURE_DIRECTORY)
  for (const dir of [stateDir, bot, output]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const shimLog = join(root, 'agent-director-shim.log')
  writeFileSync(join(stateDir, 'server.log'), 'server waiting\n')
  writeFileSync(shimLog, 'get cscb_codex78\n')
  writeFileSync(join(bot, 'bindings.json'), JSON.stringify([{ instance: 'cscb_codex78', session: 'old', path: '/private/sessions/old.jsonl' }]))
  const home = join(root, 'home'), sessions = join(home, '.codex/sessions'), stub = join(root, 'real-slack-stub')
  mkdirSync(sessions, { recursive: true })
  mkdirSync(stub)
  const rollout = join(sessions, 'rollout.jsonl'), slack = join(stub, 'record.jsonl'), reasons = join(root, 'bot-reasons-switch-codex.log')
  writeFileSync(rollout, jsonLines([sessionHeader, call('private', 'mcp__slack-channel-router__reply'),
    toolOutput('private', { content: [{ text: LEAK_SENTINEL }] })]))
  writeFileSync(slack, jsonLines([{ event: 'api', method: 'chat.postMessage', answer: 'ok', channel: 'C0CODEX78',
    thread_ts: '1700000000.000001', text: LEAK_SENTINEL }]))
  writeFileSync(reasons, 'ad-not-ready\nagent-switch-not-fresh\nswitch-queued-input-lost\n')
  const calls: string[] = []
  return { root, stateDir, bot, runDir, shard, output, shimLog, calls, rollout, slack, reasons,
    options: { root, home, directory: join(output, 'switch-codex'), stateDir, shimLog, redact: redactSlackLogText,
      row: async (id: string) => { calls.push(id); return JSON.stringify({ instance_id: id, state: 'waiting', agent: 'codex', session_id: 'own-session', jsonl_path: rollout }) } } }
}
function tree(root: string): Record<string, string> {
  const output: Record<string, string> = {}
  const walk = (dir: string) => {
    expect(lstatSync(dir).mode & 0o777).toBe(0o700)
    for (const name of readdirSync(dir)) {
      const path = join(dir, name), stat = lstatSync(path)
      expect(stat.isSymbolicLink()).toBe(false)
      if (stat.isDirectory()) walk(path)
      else { expect(stat.mode & 0o777).toBe(0o600); output[relative(root, path)] = readFileSync(path, 'utf8') }
    }
  }
  walk(root); return output
}
const ownership = (f: ReturnType<typeof setup>, script = 'test-78-fmk-real-codex-bot.sh') => {
  const input: IntegrityInputs = { runDir: f.runDir, expectedScripts: [script], assignment: [{ shard: 1, assigned: [script], expectedSeconds: 1, limitMinutes: 1 }],
    shards: [], pinnedImageId: null, packageSha256: null, tarballPath: null, faults: [], firingRecords: [],
    runState: { shardsScheduled: true, imageBuildFailed: false, stopTime: null } }
  return checkResultsOwnership(input, readIntegrityEvidence(f.runDir, [1]))
}

describe('private bounded failure snapshots', () => {
  test('retention CLI refuses the host before output, AD or source access', () => {
    const root = scratch(), output = join(root, 'must-not-exist')
    const child = runInFakeHome({ home: root, scriptPath: join(import.meta.dir, 'real-agent/bot-failure-evidence.ts'),
      args: [output, join(root, 'state'), join(root, 'shim')], tools: [], timeoutMs: 5000 })
    expect(child.status).toBe(1)
    expect(child.payloadStdout).toBe('')
    expect(child.stderr).toBe('recorded: codex-bot failure evidence unavailable\n')
    expect(existsSync(output)).toBe(false)
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
  })
  test('mixed files leg retains the failed upload reason after a successful download', async () => {
    const f = setup(), directory = join(f.output, 'files')
    // Run the real aggregation and leg labelling. Only the assertion outcomes
    // are synthetic. Each child writes through the same private journal.
    const observer = join(f.root, 'observer.ts')
    writeFileSync(observer, `import { recordBotAssertion } from ${JSON.stringify(join(fixtures, 'codex-bot-records.ts'))}
const failed = process.argv[2] === 'upload'
recordBotAssertion(import.meta.dir, process.env.BOT_DIAGNOSTIC_LEG, failed ? 'upload-evidence-invalid' : null, process.env.BOT_DIAGNOSTIC_POLL)
process.exitCode = failed ? 1 : 0
`)
    const child = spawnSync('bash', ['-c', `set -euo pipefail
BOT_ASSERT="$1" BOT_CURRENT_LEG=files
${shell.match(/^bot_assert\(\) .*$/m)![0]}
${declaration('bot_files')}
bot_upload() { bot_assert upload; }
bot_download() { bot_assert files; }
bot_files
`, 'mixed', observer], { env: hostSafeChildEnv(f.root, { tools: ['bash', 'bun'] }), encoding: 'utf8', timeout: 5000 })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.status).toBe(1)
    expect(child.stderr).toBe('')
    expect(child.stdout).toBe('recorded: codex-bot files upload_exit=1 download_exit=0\n')
    await captureBotFailureEvidence({ ...f.options, directory }, {})
    const kept = tree(directory)
    assertNoLeak(kept)
    expect(JSON.parse(kept['reasons.json'])).toEqual({ reason: 'upload-evidence-invalid', recent: ['upload-evidence-invalid'] })
  })
  test.each(['switch-claude', 'switch-codex'])('%s records a refused pause before returning the original failure', async leg => {
    const f = setup(), directory = join(f.output, leg)
    const observer = readFileSync(join(fixtures, 'codex-bot-assertions.ts'), 'utf8')
    const reason = observer.match(/command === 'switch-pause-refused'\) \{\s+throw new Error\('([^']+)'\)/)?.[1]
    expect(reason).toBe('switch-pause-refused')
    for (const status of [0, 23]) {
      const child = spawnSync('bash', ['-c', `set -euo pipefail
${declaration('bot_pause_for_switch')}
BOT_DIR="$HOME" BOT_ID=cscb_codex78
bot_ad() { [[ "$*" == 'pause --instance-id cscb_codex78' ]] || exit 4; return ${status}; }
bot_assert() { echo "$1"; return 1; }
bot_wait() { echo "$*"; }
bot_pause_for_switch before.json
`], { env: hostSafeChildEnv(f.root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
      expect(child.status).toBe(status)
      expect(child.stdout.trim()).toBe(status ? reason! : 'switch-stopped before.json')
      if (status) recordBotAssertion(f.root, leg, child.stdout.trim())
    }
    await captureBotFailureEvidence({ ...f.options, directory }, {})
    expect(JSON.parse(tree(directory)['reasons.json']).reason).toBe('switch-pause-refused')
  })
  test.each([
    ['failed leg', 'n3', null, 'aborted-after-failed-leg'],
    ['unclassified exit', 'tools', 'evidence-unavailable-or-rejected', 'aborted-after-failed-leg'],
    ['specific exit', 'n3', 'unexpected-output-count', 'unexpected-output-count'],
    ['foreign leg', LEAK_SENTINEL, null, 'evidence-unavailable-or-rejected'],
    ['no leg', '', null, 'evidence-unavailable-or-rejected'],
  ] as const)('exit retains only a validated fallback for %s', async (_case, leg, reason, expected) => {
    const f = setup(), directory = join(f.output, 'exit')
    recordBotAssertion(f.root, 'exit', reason)
    await captureBotFailureEvidence({ ...f.options, directory }, { BOT_ABORT_AFTER_LEG: leg })
    const kept = tree(directory)
    assertNoLeak(kept)
    const summary = JSON.parse(kept['reasons.json'])
    expect(summary.reason).toBe(expected)
    expect(summary.failedLeg).toBe(expected === 'aborted-after-failed-leg' ? leg : undefined)
  })
  test('a shell failure after a one-shot success has a complete journal but no assertion failure', async () => {
    const f = setup(), directory = join(f.output, 'files')
    recordBotAssertion(f.root, 'files', null)
    const result = await captureBotFailureEvidence({ ...f.options, directory }, {})
    const kept = tree(directory)
    assertNoLeak(kept)
    expect(result.incomplete).toBe(false)
    expect(JSON.parse(kept['reasons.json'])).toEqual({ reason: 'evidence-unavailable-or-rejected', recent: [] })
  })
  test.each([false, true])('over 60 s retains only bounded event kinds and timings across Conversations (slowOnly=%s)', async slowOnly => {
    const f = setup(), old = join(f.rollout, '../old.jsonl')
    const event = (timestamp: number, type: string, turn_id = 'turn-private') => ({
      timestamp, type: 'event_msg', payload: { type, turn_id, text: LEAK_SENTINEL, token: fakeToken(BOT_TOKEN_PREFIX) },
    })
    writeFileSync(join(f.bot, 'bindings.json'), JSON.stringify([
      { instance: 'cscb_codex78', session: 'old', path: old },
      { instance: 'cscb_codex78', session: 'own-session', path: f.rollout },
    ]))
    writeFileSync(old, jsonLines([{ type: 'session_meta', payload: { id: 'old' } },
      event(0, 'task_started'), event(70_000, 'task_complete'), // previous leg
      event(81_000, 'task_started'), event(141_000, 'task_complete'), // exactly 60 s
      event(142_000, 'task_started'), ...Array.from({ length: 24 }, (_, i) => event(142_001 + i, 'item_completed')),
      event(145_000, 'token_count'), event(201_999, 'stream_error'), event(202_000, 'irrelevant-private-kind'),
      event(202_001, 'task_complete')]))
    writeFileSync(f.rollout, jsonLines([sessionHeader,
      event(208_000, 'task_started'), event(209_000, 'task_complete', 'foreign'),
      call('private', 'shell'), event(210_000, 'token_count')]) + '{"partial":"' + LEAK_SENTINEL)
    const result = await captureBotFailureEvidence({ ...f.options, leg: { from: 80_000, until: 283_000, slowOnly } }, {})
    expect(result.incomplete).toBe(true)
    const kept = tree(f.options.directory), tail = JSON.parse(kept['codex-rollout-tail.json'])
    expect(tail).toHaveLength(2)
    expect(tail[0]).toEqual({ startedAt: 142_000, elapsedMs: 60_001, status: 'complete', events: [
      ...Array.from({ length: 12 }, (_, i) => ({ kind: 'item_completed', afterMs: 13 + i })),
      { kind: 'token_count', afterMs: 3000 }, { kind: 'stream_error', afterMs: 59_999 },
      { kind: 'unknown', afterMs: 60_000 }, { kind: 'task_complete', afterMs: 60_001 },
    ] })
    expect(tail[1]).toEqual({ startedAt: 208_000, elapsedMs: 75_000, status: 'open', events: [
      { kind: 'task_started', afterMs: 0 }, { kind: 'token_count', afterMs: 2000 },
    ] })
    if (slowOnly) {
      expect(Object.keys(kept)).toEqual(['codex-rollout-tail.json'])
      expect(f.calls).toEqual([])
    } else expect(kept['reasons.json']).toBeDefined()
    expect(kept['codex-rollout-tail.json']).not.toContain('private')
    expect(ownership(f)).toEqual([])
    assertExportableEvidence(f.output)
    assertNoLeak(kept)
  })
  test.each(['exact', 'many-short', 'unbound', 'peer', 'linked', 'wrong-session'])('passing leg omits %s tail without creating a snapshot', async mode => {
    const f = setup(), row = { instance: 'cscb_codex78', session: 'own-session', path: f.rollout }
    if (mode === 'peer') row.instance = 'cscb_peer78'
    if (mode === 'wrong-session') row.session = 'another'
    if (mode === 'linked') linkSync(f.rollout, join(f.root, 'alias'))
    writeFileSync(join(f.bot, 'bindings.json'), JSON.stringify(mode === 'unbound' ? [] : [row]))
    const event = (timestamp: number, type: string) => ({ timestamp, type: 'event_msg', payload: { type, turn_id: 'turn' } })
    writeFileSync(f.rollout, jsonLines([sessionHeader, event(1, 'task_started'),
      event(mode === 'exact' ? 60_001 : mode === 'many-short' ? 50_001 : 62_001, 'task_complete'),
      event(70_000, 'task_started'), event(110_000, 'turn_aborted')]))
    const result = await captureBotFailureEvidence({ ...f.options, leg: { from: 0, until: 150_000, slowOnly: true } }, {})
    expect(result.files).toBe(0)
    expect(existsSync(f.options.directory)).toBe(false)
    expect(f.calls).toEqual([])
  })
  test('an open stall in the current AD row survives a leg boundary and missing saved binding', async () => {
    const f = setup()
    writeFileSync(f.rollout, jsonLines([sessionHeader,
      { timestamp: 1, type: 'event_msg', payload: { type: 'task_started', turn_id: 'opaque' } }]))
    await captureBotFailureEvidence({ ...f.options, leg: { from: 20_000, until: 61_002, slowOnly: false } }, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['codex-rollout-tail.json'])).toEqual([{ status: 'open', startedAt: 1,
      elapsedMs: 61_001, events: [{ kind: 'task_started', afterMs: 0 }] }])
    assertNoLeak(kept)
  })
  test('stale prompt reasons retain repetitions across successful retries and reject injected names', async () => {
    const f = setup(), reason = 'stale-tool-prompt:react'
    for (const name of [reason, reason, 'stale-tool-prompt:' + LEAK_SENTINEL, 'stale-tool-prompt:reply'])
      recordBotAssertion(f.root, 'switch-codex', name)
    recordBotAssertion(f.root, 'switch-codex', 'ad-not-ready', '2-1')
    recordBotAssertion(f.root, 'switch-codex', null, '2-1')
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory), result = JSON.parse(kept['reasons.json'])
    expect(result.reason).toBe(reason)
    expect(result.stale).toEqual([reason, reason, 'stale-tool-prompt:reply'])
    assertNoLeak(kept)
  })
  test('an unexpected file prompt survives later timeouts and the send status log stays private', async () => {
    const f = setup(), directory = join(f.output, 'files')
    const exits = 'send-v1\t1.000000\t20\t10\t1\n'
    writeFileSync(f.shimLog + '.send-exits', exits)
    recordBotAssertion(f.root, 'files', 'unexpected-tool-prompt:fetch_messages')
    recordBotAssertion(f.root, 'files', 'ad-not-ready', '12-1')
    recordBotAssertion(f.root, 'files', 'native-completion-invalid')
    await captureBotFailureEvidence({ ...f.options, directory }, {})
    const kept = tree(directory)
    expect(JSON.parse(kept['reasons.json']).reason).toBe('unexpected-tool-prompt:fetch_messages')
    expect(kept['agent-director-shim.log.send-exits']).toBe(exits)
    assertNoLeak(kept)
  })
  test('a recovered poll reveals an earlier failure even after other checks succeed', async () => {
    const f = setup(), directory = join(f.output, 'files')
    recordBotAssertion(f.root, 'files', 'ad-not-ready', '11-1')
    recordBotAssertion(f.root, 'files', 'ad-not-waiting', '12-1')
    recordBotAssertion(f.root, 'files', null, '12-1')
    recordBotAssertion(f.root, 'files', null, '11-2')
    recordBotAssertion(f.root, 'files', null)
    await captureBotFailureEvidence({ ...f.options, directory }, {})
    const kept = tree(directory)
    assertNoLeak(kept)
    expect(JSON.parse(kept['reasons.json'])).toEqual({ reason: 'ad-not-ready', recent: ['ad-not-ready', 'ad-not-waiting'] })
  })
  test('recovered polls, hostile failures and sibling legs cannot supply the active reason', async () => {
    const f = setup()
    recordBotAssertion(f.root, 'n3', 'durable-session-mismatch', '21-1')
    recordBotAssertion(f.root, 'n3', null, '21-1')
    recordBotAssertion(f.root, 'files', LEAK_SENTINEL, '21-1\n' + LEAK_SENTINEL)
    recordBotAssertion(f.root, '../escape', 'ad-not-ready')
    expect(lstatSync(join(f.root, 'bot-reasons-n3.log')).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(f.root, 'bot-reasons-files.log'), 'utf8')).toBe('evidence-unavailable-or-rejected\n')
    const directory = join(f.output, 'n3')
    await captureBotFailureEvidence({ ...f.options, directory }, {})
    const kept = tree(directory)
    expect(JSON.parse(kept['reasons.json'])).toEqual({ reason: 'evidence-unavailable-or-rejected', recent: ['durable-session-mismatch'] })
    assertNoLeak(kept)
  })
  test('only the failed leg contributes its last five distinct reviewed reasons', async () => {
    const f = setup()
    writeFileSync(join(f.root, 'bot-reasons-n3.log'), 'native-not-idle\n')
    writeFileSync(f.reasons, ['ad-not-ready', 'ad-not-waiting', 'agent-switch-not-fresh', 'completion-chain-invalid',
      'completion-input-missing', 'ad-not-waiting', LEAK_SENTINEL, 'switch-queued-input-lost', 'switch-queued-input-lost',
      'partial-' + LEAK_SENTINEL].join('\n'))
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    assertNoLeak(kept)
    expect(JSON.parse(kept['reasons.json'])).toEqual({ reason: 'switch-queued-input-lost',
      recent: ['completion-chain-invalid', 'completion-input-missing', 'ad-not-waiting', 'evidence-unavailable-or-rejected', 'switch-queued-input-lost'] })
    const next = join(f.output, 'files')
    await captureBotFailureEvidence({ ...f.options, directory: next }, {})
    expect(JSON.parse(tree(next)['reasons.json'])).toEqual({ reason: 'evidence-unavailable-or-rejected', recent: [] })
  })
  test('only complete stub API rows contribute destinations, result and byte count', async () => {
    const f = setup()
    writeFileSync(f.slack, jsonLines([
      { event: 'push', method: 'chat.postMessage', text: LEAK_SENTINEL },
      { event: 'api', method: 'chat.update', channel: 'D0CODEX78', answer: 'invalid_auth', text: '🔒', blocks: [LEAK_SENTINEL] },
      { event: 'api', method: LEAK_SENTINEL, channel: LEAK_SENTINEL, thread_ts: LEAK_SENTINEL, answer: LEAK_SENTINEL },
    ]) + '{"event":"api","text":"' + LEAK_SENTINEL)
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    assertNoLeak({ result, kept })
    expect(result.incomplete).toBe(true)
    expect(JSON.parse(kept['slack-api.json'])).toEqual([
      { method: 'chat.update', channel: 'D0CODEX78', thread_ts: null, result: 'error', textBytes: 4 },
      { method: 'unknown', channel: null, thread_ts: null, result: 'error', textBytes: null },
    ])
  })
  test('a byte cap inside multibyte Slack text preserves the next complete API row', async () => {
    const f = setup(), last = readFileSync(f.slack, 'utf8')
    const suffix = '"}\n' + last
    writeFileSync(f.slack, '{"text":"🔒' + 'x'.repeat(BOT_FAILURE_FILE_BYTES - Buffer.byteLength(suffix) - 1) + suffix)
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(true)
    expect(JSON.parse(kept['slack-api.json'])).toHaveLength(1)
    assertNoLeak({ result, kept })
  })
  test('native outcomes and decisions join by call ID without exporting IDs, arguments, results or prose', async () => {
    const f = setup()
    writeFileSync(f.rollout, jsonLines([sessionHeader,
      response({ type: 'message', role: 'assistant', content: [{ text: LEAK_SENTINEL }] }),
      call(LEAK_SENTINEL, 'mcp__slack-channel-router__reply'), call('b', 'exec_command'),
      { type: 'event_msg', payload: { type: 'approval_decision', call_id: 'b', decision: 'deny', reason: LEAK_SENTINEL } },
      response({ type: 'function_call_output', call_id: 'b', output: 'rejected by user ' + LEAK_SENTINEL }),
      toolOutput(LEAK_SENTINEL, { isError: true, content: [{ text: LEAK_SENTINEL }] }),
      response({ type: 'function_call', name: 'exec_command', approval: 'approved', call_id: 'c', arguments: LEAK_SENTINEL }),
      { type: 'event_msg', payload: { type: 'exec_command_end', call_id: 'c', exit_code: 0, stdout: LEAK_SENTINEL } },
      call('d', 'mcp__' + LEAK_SENTINEL + '__reply'), toolOutput('d', { private: LEAK_SENTINEL }), call('e', LEAK_SENTINEL),
    ]))
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    assertNoLeak(kept)
    expect(JSON.parse(kept['codex-tools.json'])).toEqual([
      { tool: 'mcp__slack-channel-router__reply', approval: 'unknown', outcome: 'error' },
      { tool: 'exec_command', approval: 'deny', outcome: 'error' },
      { tool: 'exec_command', approval: 'allow', outcome: 'ok' },
      { tool: 'unknown', approval: 'unknown', outcome: 'unknown' },
      { tool: 'unknown', approval: 'unknown', outcome: 'missing' },
    ])
  })
  test('MCP lifecycle events join native calls once and withhold untrusted server names and errors', async () => {
    const f = setup()
    const event = (type: string, id: string, server: string, result?: object) => ({ type: 'event_msg',
      payload: { type, call_id: id, invocation: { server, tool: 'reply', arguments: LEAK_SENTINEL }, result } })
    writeFileSync(f.rollout, jsonLines([sessionHeader,
      event('mcp_tool_call_begin', 'a', 'slack-channel-router'), call('a', 'mcp__slack-channel-router__reply'),
      event('mcp_tool_call_end', 'a', 'slack-channel-router', { Ok: { content: [{ text: LEAK_SENTINEL }] } }),
      event('mcp_tool_call_end', 'b', LEAK_SENTINEL, { Err: LEAK_SENTINEL }),
    ]))
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    assertNoLeak(kept)
    expect(JSON.parse(kept['codex-tools.json'])).toEqual([
      { tool: 'mcp__slack-channel-router__reply', approval: 'unknown', outcome: 'ok' },
      { tool: 'unknown', approval: 'unknown', outcome: 'error' },
    ])
  })
  test('Code Mode and namespaced MCP calls keep only reviewed names and structured outcomes', async () => {
    // openai/codex 6ff1e1ca codex-rs/core/tests/suite/rmcp_client.rs:1142-1150,
    // codex-mcp/src/mcp/mod.rs:600-616, protocol/src/items.rs:454-506 and core/src/mcp_tool_call.rs:1060-1104.
    const f = setup()
    const completed = (id: string, status: string) => ({ type: 'event_msg', payload: { type: 'item_completed',
      item: { type: 'McpToolCall', id, server: 'slack-channel-router', tool: 'reply', status,
        arguments: { text: LEAK_SENTINEL }, result: { content: [{ type: 'text', text: LEAK_SENTINEL }] } } } })
    writeFileSync(f.rollout, jsonLines([sessionHeader,
      response({ type: 'custom_tool_call', name: 'exec', call_id: 'outer', input: LEAK_SENTINEL }),
      completed('nested', 'failed'), response({ type: 'custom_tool_call_output', call_id: 'outer', output: LEAK_SENTINEL }),
      response({ type: 'function_call', namespace: 'mcp__slack_channel_router', name: 'reply', call_id: 'direct' }),
      completed('direct', 'completed'),
    ]))
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    assertNoLeak(kept)
    expect(JSON.parse(kept['codex-tools.json'])).toEqual([
      { tool: 'exec', approval: 'unknown', outcome: 'unknown' },
      { tool: 'mcp__slack-channel-router__reply', approval: 'unknown', outcome: 'error' },
      { tool: 'mcp__slack-channel-router__reply', approval: 'unknown', outcome: 'ok' },
    ])
  })
  test('a stub switch uses only the previously bound Codex session and distinguishes no calls from missing data', async () => {
    const f = setup()
    writeFileSync(join(f.bot, 'bindings.json'), JSON.stringify([{ instance: 'cscb_codex78', session: 'own-session', path: f.rollout }]))
    writeFileSync(f.rollout, jsonLines([sessionHeader]))
    await captureBotFailureEvidence({ ...f.options, row: async id => JSON.stringify({ instance_id: id, agent: 'claude' }) }, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['codex-tools.json'])).toEqual([])
    assertNoLeak(kept)
  })
  test.each(['wrong-session', 'hard-link', 'alias', 'foreign-path'])('unsafe rollout %s and linked Slack records fail closed', async mode => {
    const f = setup()
    const alt = join(f.root, 'foreign.jsonl')
    writeFileSync(alt, jsonLines([sessionHeader, call('x', 'reply')]))
    if (mode === 'wrong-session') writeFileSync(f.rollout, jsonLines([{ type: 'session_meta', payload: { id: LEAK_SENTINEL } }]))
    if (mode === 'hard-link') linkSync(f.rollout, join(f.root, 'alias'))
    if (mode === 'alias') { rmSync(f.rollout); symlinkSync(alt, f.rollout) }
    linkSync(f.slack, join(f.root, 'linked-stub'))
    const result = await captureBotFailureEvidence({ ...f.options, row: async id => JSON.stringify({
      instance_id: id, agent: 'codex', session_id: 'own-session', jsonl_path: mode === 'foreign-path' ? alt : f.rollout,
    }) }, {})
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(true)
    for (const file of ['slack-api.json', 'codex-tools.json']) expect(JSON.parse(kept[file])).toEqual({ unavailable: true })
    assertNoLeak({ result, kept })
  })
  test('both projections retain bounded recent rows', async () => {
    const f = setup()
    expect(BOT_FAILURE_SUMMARY_ROWS).toBe(512)
    const indexes = Array.from({ length: BOT_FAILURE_SUMMARY_ROWS + 1 }, (_, i) => i)
    writeFileSync(f.slack, jsonLines(indexes.map(i => ({ event: 'api', method: 'chat.postMessage', text: 'a'.repeat(i), answer: 'ok' }))))
    writeFileSync(f.rollout, jsonLines([sessionHeader, ...indexes.map(i => call(String(i), i ? 'reply' : 'edit_message'))]))
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(true)
    const slack = JSON.parse(kept['slack-api.json']), tools = JSON.parse(kept['codex-tools.json'])
    expect(slack).toHaveLength(BOT_FAILURE_SUMMARY_ROWS)
    expect(slack[0].textBytes).toBe(1)
    expect(tools).toHaveLength(BOT_FAILURE_SUMMARY_ROWS)
    expect(tools[0].tool).toBe('reply')
    assertNoLeak({ result, kept })
  })
  test('both AD rows, Bot bindings, logs and credential-masked copies survive', async () => {
    const f = setup(), token = fakeToken(BOT_TOKEN_PREFIX), opaque = fakeToken(''), key = 'PRIVATE-KEY-BYTES'
    writeFileSync(join(f.stateDir, 'server.log'), `before\n${token}\nafter\n`)
    writeFileSync(f.shimLog, `call ${opaque}\nAuthorization: Bearer ${opaque}\n`)
    writeFileSync(join(f.bot, 'codex78.credentials.json'), JSON.stringify({ bot_token: opaque }))
    mkdirSync(join(f.bot, 'files'))
    writeFileSync(join(f.bot, 'files/ca.key'), key)
    writeFileSync(join(f.bot, 'files/server.pem'), key)
    writeFileSync(join(f.bot, 'auth.json'), key)
    const result = await captureBotFailureEvidence({ ...f.options, row: async id => JSON.stringify({
      instance_id: id, state: 'working', agent: 'codex', session_id: 'own-session', jsonl_path: f.rollout, request_token: opaque, text: token,
    }) }, { PRIVATE_SECRET: opaque })
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(false)
    expect(kept['codex-bot/auth.json']).toBeUndefined()
    expect(kept['codex-bot/bindings.json']).toBe(readFileSync(join(f.bot, 'bindings.json'), 'utf8'))
    expect(kept['server.log']).toContain('before\n'); expect(kept['server.log']).toContain('after\n')
    expect(kept['agent-director-shim.log']).toContain('call ')
    for (const id of ['cscb_codex78', 'cscb_peer78']) expect(JSON.parse(kept[`ad-${id}.json`])).toMatchObject({ instance_id: id, state: 'working', session_id: 'own-session' })
    expect(JSON.stringify(kept)).not.toContain(key)
    expect(ownership(f)).toEqual([])
    assertNoLeak({ result, kept })
  })
  test('file and snapshot bounds preserve row/log priority and withhold oversized records', async () => {
    const f = setup()
    for (let n = 0; n < 12; n++) writeFileSync(join(f.bot, `bulk-${n}.txt`), 'x'.repeat(BOT_FAILURE_FILE_BYTES - 16))
    writeFileSync(join(f.bot, 'a-oversize.json'), 'x'.repeat(BOT_FAILURE_FILE_BYTES + 1))
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(true)
    expect(Object.values(kept).every(text => Buffer.byteLength(text) <= BOT_FAILURE_FILE_BYTES)).toBe(true)
    expect(Object.values(kept).reduce((n, text) => n + Buffer.byteLength(text), 0)).toBeLessThanOrEqual(BOT_FAILURE_TOTAL_BYTES)
    expect(Object.keys(kept).length).toBeLessThanOrEqual(BOT_FAILURE_MAX_FILES)
    expect(kept['codex-bot/a-oversize.json']).toBe('[evidence unavailable or over limit]\n')
    expect(kept['server.log']).toBe('server waiting\n'); expect(kept['agent-director-shim.log']).toBe('get cscb_codex78\n')
    expect(f.calls).toEqual(['cscb_codex78', 'cscb_peer78'])
    assertNoLeak({ result, kept })
  })
  test('many small entries cannot evade the snapshot file count', async () => {
    const f = setup()
    for (let n = 0; n < BOT_FAILURE_MAX_FILES + 20; n++) writeFileSync(join(f.bot, `small-${n}.txt`), 'small')
    const result = await captureBotFailureEvidence(f.options, {})
    expect(result.incomplete).toBe(true)
    expect(Object.keys(tree(f.options.directory)).length).toBeLessThanOrEqual(BOT_FAILURE_MAX_FILES)
    assertNoLeak(result)
  })
  test('truncated log boundaries never retain a credential fragment or incomplete append', async () => {
    const f = setup(), token = fakeToken(BOT_TOKEN_PREFIX)
    writeFileSync(join(f.stateDir, 'server.log'), token + 'z'.repeat(BOT_FAILURE_FILE_BYTES - 16) + '\nvalid-tail\npartial-secret')
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(kept['server.log']).toBe('valid-tail\n')
    assertNoLeak(kept)
  })
  test('links, hardlinks, credential-shaped names and missing/foreign rows fail closed', async () => {
    const f = setup(), foreign = join(f.root, 'foreign'), token = fakeToken(BOT_TOKEN_PREFIX)
    writeFileSync(foreign, token)
    symlinkSync(foreign, join(f.bot, 'link.json')); linkSync(foreign, join(f.bot, 'hardlink.json'))
    writeFileSync(join(f.bot, token), token)
    const result = await captureBotFailureEvidence({ ...f.options, shimLog: join(f.root, 'missing'), row: async id => {
      if (id === 'cscb_codex78') throw new Error(token)
      return JSON.stringify({ instance_id: 'foreign', text: token })
    } }, {})
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(true)
    expect(kept['codex-bot/link.json']).toBeUndefined()
    expect(kept['codex-bot/hardlink.json']).toBe('[evidence unavailable or over limit]\n')
    for (const id of ['cscb_codex78', 'cscb_peer78']) expect(JSON.parse(kept[`ad-${id}.json`])).toEqual({ unavailable: true })
    assertNoLeak({ result, kept })
  })
  test('previous evidence and aliased output parents cannot be overwritten', async () => {
    const f = setup()
    await captureBotFailureEvidence(f.options, {})
    const digest = treeDigest(f.output)
    await expect(captureBotFailureEvidence(f.options, {})).rejects.toThrow()
    expect(treeDigest(f.output)).toBe(digest)
    symlinkSync(f.output, join(f.root, 'alias'))
    await expect(captureBotFailureEvidence({ ...f.options, directory: join(f.root, 'alias/next') }, {})).rejects.toThrow()
    expect(existsSync(join(f.output, 'next'))).toBe(false)
    assertNoLeak(tree(f.options.directory))
  })
  test('runner admits this directory only for Test 78 and rejects nested links', async () => {
    const f = setup()
    await captureBotFailureEvidence(f.options, {})
    expect(ownership(f)).toEqual([])
    expect(ownership(f, 'test-41-fmk-real-codex.sh').length).toBeGreaterThan(0)
    symlinkSync(f.shimLog, join(f.options.directory, 'unsafe'))
    expect(ownership(f).length).toBeGreaterThan(0)
    expect(() => assertExportableEvidence(f.output)).toThrow('credential path refused in evidence')
  })
})

test('CI headline is the first failed leg and its unresolved reason, never a transient poll or later cascade', () => {
  const root = scratch()
  const observer = readFileSync(join(fixtures, 'codex-bot-assertions.ts'), 'utf8')
  const body = observer.split("} else if (command === 'leg') {")[1].split("} else if (command === 'final')")[0]
  const leg = new Function('args', 'proof', 'read', 'join', 'dir', 'paths', 'appendFileSync', 'console',
    new Bun.Transpiler({ loader: 'ts' }).transformSync(body))
  const headlines: string[] = []
  for (const [name, rc, reasons] of [
    ['tools', '0', '1-1\tnative-binding-invalid\n1-1\tok\n'],
    ['files', '1', '2-1\tad-not-ready\n2-1\tok\n2-2\tnative-completion-invalid\n'],
    ['n3', '1', '3-1\tattributed-send-invalid\n'],
  ]) leg([name, rc], proof, (path: string) => {
    expect(path).toBe(join(root, 'bot-reasons-' + name + '.log'))
    return Buffer.from(reasons)
  }, join, root, { root }, () => {}, { log() {}, error: (s: string) => headlines.push(s) })
  const child = spawnSync('bash', ['-c', `set -euo pipefail
${declaration('bot_leg')}
bot_drain_failure() { :; }
bot_retain_evidence() { :; }
bot_assert() { if [[ "$3" != 0 ]]; then echo "\${lines[0]}" >&2; lines=("\${lines[@]:1}"); fi; }
lines=("$@")
SCENARIO_FIXTURES="$HOME" BOT_DIR="$HOME"
bun() { echo "FAIL: codex-bot-file-host contained-transport-unavailable" >&2; return 1; }
${shell.slice(shell.indexOf('    if bun "${SCENARIO_FIXTURES}/codex-bot-file-host.ts" prepare'), shell.indexOf('    local peer_work'))}
transient() { echo "FAIL: codex-bot native-binding-invalid" >&2; }
failed() { echo "FAIL: timed out waiting for reply" >&2; return 1; }
bot_leg tools transient
bot_leg files failed
bot_leg n3 failed
`, 'headline', ...headlines], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000 })
  expect(firstFailLine(child.stderr)).toBe('FAIL: codex-bot files native-completion-invalid')
  expect(child.status).toBe(0)
  expect(child.stderr).toContain('recorded: codex-bot-file-host contained-transport-unavailable')
  expect(child.stderr).toContain('native-binding-invalid')
  expect(child.stderr).toContain('FAIL: codex-bot n3 attributed-send-invalid')
  assertNoLeak(child.stderr)
})

test('the assertion process sees only its own leg, including in nested subshells', () => {
  const root = scratch()
  const child = spawnSync('bash', ['-c', `set -euo pipefail
BOT_ASSERT=observer
${shell.match(/^bot_assert\(\) .*$/m)![0]}
${declaration('bot_leg')}
bot_drain_failure() { :; }
bun() { echo "$BOT_DIAGNOSTIC_LEG $2"; }
bot_retain_evidence() { :; }
failed() { ( bot_assert reply ); return 7; }
bot_leg delivery-strict failed
bot_leg n3 failed
bot_assert final
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0)
  expect(child.stdout).toBe('delivery-strict reply\nexit leg\nn3 reply\nexit leg\nexit final\n')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
  expect(child.stderr).toBe('')
})

test('retries share an ID only within one wait, including sibling file checks', () => {
  const root = scratch()
  const child = spawnSync('bash', ['-c', `set -euo pipefail
BOT_ASSERT=observer
${shell.slice(shell.indexOf('BOT_POLL_SEQUENCE=0'), shell.indexOf('bot_ad()'))}
wait_until() { shift 2; "$@" || "$@"; }
bun() {
    if [[ "$2" == once ]]; then [[ -z "$BOT_DIAGNOSTIC_POLL" ]]; return; fi
    [[ "$BOT_DIAGNOSTIC_POLL" =~ ^[1-9][0-9]*-[1-9][0-9]*$ ]] || exit 2
    if [[ -z "$attempt" ]]; then attempt="$BOT_DIAGNOSTIC_POLL"; return 1; fi
    [[ "$attempt" == "$BOT_DIAGNOSTIC_POLL" ]] || exit 3
    attempt=
    printf '%s\\n' "$BOT_DIAGNOSTIC_POLL" >> "$journal"
}
journal="$1" attempt=
( bot_wait ready; bot_wait ready; bot_assert once )
( bot_wait ready )
`, 'polls', join(root, 'polls')], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
  assertNoLeak([child.stdout, child.stderr])
  expect(child.status).toBe(0)
  expect(new Set(readFileSync(join(root, 'polls'), 'utf8').trim().split('\n')).size).toBe(3)
})

test('configuration checks preserve the append-mode script log across legs', () => {
  const root = scratch(), log = join(root, 'script.log')
  const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const check = scenario.match(/^configuration_record_matches\(\) \{[\s\S]*?^\}/m)![0]
  // Exercise the real printer sink with the successful check's empty value.
  const printer = readFileSync(join(fixtures, 'fmk-texts.ts'), 'utf8')
  const sink = printer.match(/^  await Bun\.write\(Bun.stdout, value\)$/m)![0]
  writeFileSync(join(root, 'fmk-texts.ts'), `const value = '';\n${sink}\n`)
  const child = spawnSync('bash', ['-c', `set -euo pipefail
SCENARIO_FIXTURES="$HOME" SLACK_STATE_DIR="$HOME" BOT_DIR="$HOME"
${declaration('bot_apply')}
${declaration('bot_no_reminder')}
${check}
require_ci_image() { :; }
jq() { :; }
mv() { :; }
wait_for_file() { :; }
wait_until() { shift 2; "$@"; }
bot_wait() { exit 0; }
{
  echo delivery-strict
  bot_apply .
  echo reminder
  bot_no_reminder
} >> "$HOME/script.log" 2>&1
`], { env: hostSafeChildEnv(root), encoding: 'utf8', timeout: 5000 })
  expect(child.status).toBe(0)
  expect(readFileSync(log, 'utf8')).toBe('delivery-strict\nreminder\n')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

test('a passing leg longer than a minute requests a tail only and keeps its verdict', () => {
  const root = scratch()
  const leg = declaration('bot_leg').replace('started="${EPOCHREALTIME/./}"', 'started=1000000')
    .replace('ended="${EPOCHREALTIME/./}"', 'ended="$finish"')
  const child = spawnSync('bash', ['-c', `set -euo pipefail
${leg}
bot_retain_evidence() { echo "snapshot $*"; }
bot_assert() { echo "$*"; }
finish=61000000
bot_leg files true
finish=61001000
bot_leg n3 true
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0)
  expect(child.stdout).toBe('leg files 0\nsnapshot n3 1000000 61001000 slow-only\nleg n3 0\n')
  assertNoLeak([child.stderr, child.stdout])
})

test('leg failures retain before recording the failed leg; retention failure cannot mask it', () => {
  const root = scratch()
  const child = spawnSync('bash', ['-c', `set -euo pipefail
${declaration('bot_leg')}
bot_drain_failure() { :; }
${shell.match(/^bot_failure_exit\(\) .*$/m)![0]}
bot_retain_evidence() {
    if [[ "$1" == exit ]]; then printf 'exit after %s\\n' "$BOT_ABORT_AFTER_LEG"; return; fi
    if [[ "\${4:-}" == slow-only ]]; then echo "check-tail $1"; return; fi
    printf 'snapshot %s\\n' "$1"; return 1
}
bot_assert() { printf '%s %s\\n' "$2" "$3"; }
failed() { return 7; }
passed() { :; }
bot_leg switch-codex failed
bot_leg n3 passed
bot_failure_exit
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0)
  expect(child.stdout).toBe('snapshot switch-codex\nswitch-codex 7\ncheck-tail n3\nn3 0\nexit after switch-codex\n')
  expect(child.stderr).toBe('recorded: codex-bot failure evidence unavailable\n')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

test('all fixed legs and final failure use the lane mount with no success-exit snapshot', () => {
  const root = scratch(), retain = declaration('bot_retain_evidence')
  expect(retain).toContain('output=/test-results/' + BOT_FAILURE_DIRECTORY)
  expect(retain).toContain('"${output}/${name}" "${SLACK_STATE_DIR}" "${SCENARIO_AD_SHIM_LOG}"')
  const pattern = retain.match(/case "\$\{name\}" in\n\s+([^\n]+)\) ;;/)![1].split('|')
  expect(pattern.sort()).toEqual([...BOT_LEGS, 'exit'].sort())
  expect(shell).toContain('on_failure bot_failure_exit')
  const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const failureHooks = scenario.indexOf('for hook in ${_SCENARIO_FAILURE_HOOKS')
  expect(scenario.slice(failureHooks - 50, failureHooks)).toContain('if [[ "${rc}" -ne 0 ]]')
  expect(failureHooks).toBeLessThan(scenario.indexOf('rm -rf "${SCENARIO_ROOT}"'))
  const child = spawnSync('bash', ['-c', [shell.match(/^bot_failure_exit\(\) .*$/m)![0],
    'bot_retain_evidence() { printf "%s\\n" "$1"; }', 'bot_failure_exit 1'].join('\n')], {
    env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000,
  })
  expect(child.status).toBe(0); expect(child.stdout).toBe('exit\n')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

test('the real retention shell forwards the fixed paths and keeps prior snapshots', () => {
  const root = scratch(), output = join(root, BOT_FAILURE_DIRECTORY)
  const retain = declaration('bot_retain_evidence').replace('/test-results/' + BOT_FAILURE_DIRECTORY, output)
  const child = spawnSync('bash', ['-c', [
    'set -euo pipefail', retain,
    'SCENARIO_FIXTURES="$HOME/fixtures" SLACK_STATE_DIR="$HOME/state" SCENARIO_AD_SHIM_LOG="$HOME/shim"',
    'bun() { printf "%s\\n" "$@"; mkdir -m 700 "$2"; }',
    'bot_retain_evidence switch-codex', 'bot_retain_evidence switch-codex', 'bot_retain_evidence exit',
    'bot_retain_evidence files 1000000 61001000 slow-only',
    'if bot_retain_evidence unknown; then exit 9; fi',
  ].join('\n')], { env: hostSafeChildEnv(root, { tools: ['bash', 'mkdir'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0)
  const forwarded = child.stdout.trim().split('\n')
  expect(forwarded).toEqual([...['switch-codex', 'exit', 'files'].flatMap(leg => [`${root}/fixtures/../../real-agent/bot-failure-evidence.ts`,
    join(output, leg), join(root, 'state'), join(root, 'shim')]), '1000000', '61001000', 'slow-only'])
  expect(lstatSync(output).mode & 0o777).toBe(0o700)
  for (const leg of ['switch-codex', 'exit']) expect(lstatSync(join(output, leg)).mode & 0o777).toBe(0o700)
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

test.each(['pass', 'script-failure', 'exit-hook-failure'])('actual scenario EXIT retains only failures before scratch deletion: %s', mode => {
  const root = scratch(), scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const cleanup = scenario.match(/^_scenario_cleanup\(\) \{[\s\S]*?^\}/m)![0]
  const child = spawnSync('bash', ['-c', [
    'set -euo pipefail', cleanup, shell.match(/^bot_failure_exit\(\) .*$/m)![0],
    'SCENARIO_FMK=0 SCENARIO_ROOT="" TEST_NAME=test-78-fmk-real-codex-bot',
    '_SCENARIO_BEFORE_CLEANUP_HOOKS=() _SCENARIO_STATE_DIRS=() _SCENARIO_SERVER_PIDS=() _SCENARIO_TRACKED_PIDS=()',
    '_SCENARIO_FAILURE_HOOKS=(bot_failure_exit)',
    mode === 'exit-hook-failure' ? '_SCENARIO_EXIT_HOOKS=(late_failure)' : '_SCENARIO_EXIT_HOOKS=()',
    'late_failure() { return 1; }', 'bot_retain_evidence() { printf "retained %s\\n" "$1"; }',
    'trap _scenario_cleanup EXIT', mode === 'script-failure' ? 'exit 7' : 'exit 0',
  ].join('\n')], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(mode === 'pass' ? 0 : mode === 'script-failure' ? 7 : 1)
  expect(child.stdout).toBe(mode === 'pass' ? '' : 'retained exit\n')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

function requireExportValidationBeforeHash(text: string) {
  const source = ts.createSourceFile('collab1-remote.ts', text, ts.ScriptTarget.Latest, true)
  const main = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'remoteMain')
  const statements = main?.body?.statements.find(ts.isTryStatement)?.tryBlock.statements ?? []
  const call = (node: ts.Expression, name: string) => ts.isCallExpression(node)
    && ts.isIdentifier(node.expression) && node.expression.text === name
    && node.arguments.length === 1 && ts.isIdentifier(node.arguments[0]!) && node.arguments[0]!.text === 'evidence'
  const validation = statements.findIndex(node => ts.isExpressionStatement(node) && call(node.expression, 'assertExportableEvidence'))
  const hash = statements.findIndex(node => {
    if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression)) return false
    const { left, right, operatorToken } = node.expression
    return operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left)
      && ts.isIdentifier(left.expression) && left.expression.text === 'manifest' && left.name.text === 'exportHash'
      && call(right, 'treeDigest')
  })
  expect(validation).toBeGreaterThanOrEqual(0)
  expect(hash).toBeGreaterThanOrEqual(0)
  expect(validation).toBeLessThan(hash)
}

describe('remoteMain export validation wiring', () => {
  const source = readFileSync(join(import.meta.dir, '../scripts/sched-lanes/collab1-remote.ts'), 'utf8')
  const validation = '    assertExportableEvidence(evidence)', hash = '    manifest.exportHash = treeDigest(evidence)'
  test('the current executable validator call precedes the hash assignment', () => {
    requireExportValidationBeforeHash(source)
  })
  test.each([
    ['missing call', source.replace(validation, '')],
    ['comment-only call', source.replace(validation, '    // assertExportableEvidence(evidence)')],
    ['string-only call', source.replace(validation, '    "assertExportableEvidence(evidence)"')],
    ['call after hash', source.replace(validation, '').replace(hash, `${hash}\n${validation}`)],
    ['missing hash', source.replace(hash, '')],
  ])('rejects an in-memory source copy with %s', (_name, changed) => {
    expect(changed).not.toBe(source)
    expect(() => requireExportValidationBeforeHash(changed)).toThrow()
  })
})

test('collab1 failed-run manifest hashes and transfers all retained snapshot files', async () => {
  const f = setup()
  const token = fakeToken(BOT_TOKEN_PREFIX)
  // Exercise the actual remote export boundary on credential-bearing input,
  // including nested forbidden names, before granting any export hash.
  writeFileSync(join(f.bot, 'auth.json'), token)
  mkdirSync(join(f.bot, '.codex')); writeFileSync(join(f.bot, '.codex/auth.json'), token)
  mkdirSync(join(f.bot, 'nested'))
  writeFileSync(join(f.bot, 'nested/auth.json'), token)
  mkdirSync(join(f.bot, 'nested/.codex')); writeFileSync(join(f.bot, 'nested/.codex/auth.json'), token)
  mkdirSync(join(f.bot, 'nested/deeper'))
  mkdirSync(join(f.bot, 'nested/deeper/auth.json'))
  writeFileSync(join(f.bot, 'nested/deeper/auth.json/credential.txt'), token)
  expect(() => assertExportableEvidence(f.bot)).toThrow('credential path refused in evidence')
  await captureBotFailureEvidence(f.options, {})
  const scriptLog = 'test-78-fmk-real-codex-bot.sh.log'
  const fullLog = 'native identity\n' + 'FAIL: codex-bot ad-not-ready\n'.repeat(3000) + 'recorded: codex-bot n3 FAIL\n'
  writeFileSync(join(f.shard, scriptLog), fullLog)
  const remoteEvidence = join(f.root, 'remote-evidence'), output = join(f.root, 'collected')
  mkdirSync(remoteEvidence)
  cpSync(f.runDir, join(remoteEvidence, 'lane'), { recursive: true })
  assertExportableEvidence(remoteEvidence)
  const remote = remoteDirectory('a'.repeat(40), '1234567890abcdef')
  const manifest = { version: 1, commit: 'a'.repeat(40), hostname: CODEX_HOST, model: CODEX_MODEL,
    startedAt: '2026-12-16T00:00:00Z', endedAt: '2026-12-16T00:01:00Z', laneExit: 0, reportExit: 1,
    heavyExit: 0, outcome: 'FAIL', reason: 'Codex runner or report failed', exportHash: treeDigest(remoteEvidence) }
  const calls: string[][] = []
  const result = await collectCollab({ async call(argv) {
    calls.push(argv)
    if (argv[0] === 'scp') {
      expect(argv.slice(0, 4)).toEqual(['scp', '-r', '-p', `${CODEX_HOST}:${remote}/evidence`])
      cpSync(remoteEvidence, argv[4], { recursive: true })
      return { code: 0, text: '' }
    }
    return { code: 0, text: JSON.stringify(manifest) }
  } }, remote, output)
  expect(result.outcome).toBe('FAIL')
  expect(calls.filter(call => call[0] === 'scp')).toHaveLength(1)
  const destination = join(output, 'collab1/evidence')
  expect(treeDigest(destination)).toBe(manifest.exportHash)
  expect(readFileSync(join(destination, 'lane/shard-1', scriptLog), 'utf8')).toBe(fullLog)
  const kept = join(destination, 'lane/shard-1', BOT_FAILURE_DIRECTORY, 'switch-codex')
  const retained = tree(kept)
  expect(retained).toEqual(tree(f.options.directory))
  expect(retained['codex-bot/bindings.json']).toBeDefined()
  expect(JSON.parse(retained['reasons.json'])).toEqual({ reason: 'switch-queued-input-lost',
    recent: ['ad-not-ready', 'agent-switch-not-fresh', 'switch-queued-input-lost'] })
  expect(JSON.parse(retained['slack-api.json'])).toEqual([{ method: 'chat.postMessage', channel: 'C0CODEX78',
    thread_ts: '1700000000.000001', result: 'ok', textBytes: Buffer.byteLength(LEAK_SENTINEL) }])
  expect(JSON.parse(retained['codex-tools.json'])).toEqual([{ tool: 'mcp__slack-channel-router__reply', approval: 'unknown', outcome: 'ok' }])
  expect(retained['server.log']).toBe('server waiting\n')
  expect(retained['agent-director-shim.log']).toBe('get cscb_codex78\n')
  for (const id of ['cscb_codex78', 'cscb_peer78']) expect(JSON.parse(retained[`ad-${id}.json`]).instance_id).toBe(id)
  expect(Object.keys(retained).some(path => path.split('/').some(name => name === 'auth.json' || name === '.codex'))).toBe(false)
  const remoteSource = readFileSync(join(import.meta.dir, '../scripts/sched-lanes/collab1-remote.ts'), 'utf8')
  expect(remoteSource).toContain("cpSync(laneDir, join(evidence, 'lane'), { recursive: true })")
  requireExportValidationBeforeHash(remoteSource)
  assertNoLeak({ result, calls, files: retained })
})
