/** Synthetic failure diagnostics/transport only; no Docker, AD or native agent. */
import { afterEach, describe, expect, test } from 'bun:test'
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { appendFileSync, renameSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { BOT_EVIDENCE_FAILURE_REASONS, BOT_LEGS, botEvidenceFailureReason, recordBotAssertion } from './integration/fixtures/codex-bot-records.ts'
import { BOT_FAILURE_DIRECTORY, BOT_FAILURE_FILE_BYTES, BOT_FAILURE_TOTAL_BYTES, BOT_FAILURE_MAX_FILES, BOT_FAILURE_SUMMARY_ROWS, botJournalSummary, botJournalObservations, captureBotFailureEvidence } from './real-agent/bot-failure-evidence.ts'
import { redactSlackLogText } from '../src/slack-log-redaction.ts'
import { collectCollab, readCollabEvidence, remoteDirectory } from '../scripts/sched-lanes/collab1.ts'
import { commitModules, makePlan } from '../scripts/sched-lanes/plan.ts'
import { assertExportableEvidence, readManifest } from '../scripts/sched-lanes/collab1-remote.ts'
import { treeDigest } from '../scripts/sched-lanes/context.ts'
import { checkResultsOwnership, firstFailLine, readIntegrityEvidence, type IntegrityInputs } from '../scripts/ci-run.ts'
import * as proof from './integration/fixtures/codex-bot-records.ts'
import { receiptJournal } from './integration/fixtures/transcript-receipts.ts'
import { CODEX_HOST, CODEX_MODEL } from '../scripts/sched-lanes/settings.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, LEAK_SENTINEL, writtenFile } from './test-helpers/credentials.ts'
import { CODEX_LOGIN_TARGET, createLoginControl, readObservedLogin, TMPFS_MAGIC, readCodexLogin } from '../ci-live/lib/codex-auth.ts'
import { observeCodexLogin as observeBridgeLogin } from '../ci-live/lib/codex-login-bridge.ts'
import { createCodexScan, createScratchCodexLifecycle, under } from './real-agent/codex-guards.ts'
import { exportBotEvidence } from './real-agent/bot-failure-evidence.ts'
import { expectCredentialSafeRefusal, syntheticGrants } from './test-helpers/codex-driver-grants.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys } from '../src/codex-config-keys.ts'
import { trackCodexConsumers } from '../scripts/ci-run.ts'
import { emitCodexFailureSnapshot, emitCodexScanProbe } from './real-agent/ai-failure-diagnostics.ts'
import { runJsonlPersistenceSafeguard, runPersonaStorageCheck } from '../src/jsonl-persistence-check.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
import { makeNotifierHarness } from './test-helpers/persona-notifier.ts'
import { makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { recordStartupError } from '../src/startup-errors.ts'
import { buildMessagesWaitingNotice } from '../src/delivery-notices.ts'
import * as failureSnapshot from './real-agent/codex-failure-snapshot.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'

type BridgeRequest = NonNullable<Parameters<typeof observeBridgeLogin>[2]>

const roots: string[] = []
const scratch = () => { const path = mkdtempSync(join(tmpdir(), 'cscb-bot-failure-')); roots.push(path); return path }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
// Digest and transfer preflights resolve the selected login even for synthetic snapshots.
function withPrivateLoginHome<T extends unknown[]>(body: (...args: T) => Promise<void>) {
  return async (...args: T) => {
    const prior = process.env.CODEX_HOME
    process.env.CODEX_HOME = scratch()
    try { await body(...args) } finally {
      if (prior === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = prior
    }
  }
}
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
    reasons.add('credential-probe-match'); reasons.add('credential-probe-unavailable') // Owner probe outcomes, never raw errors.
    reasons.add('file-transfer-evidence-invalid'); reasons.add('upload-evidence-invalid')
    expect<string[]>([...BOT_EVIDENCE_FAILURE_REASONS]).toEqual([...reasons].sort())
    expect(new Set(BOT_EVIDENCE_FAILURE_REASONS).size).toBe(BOT_EVIDENCE_FAILURE_REASONS.length)
  })
  test('unknown, decorated and hostile errors expose no path, body, token or property', () => {
    const text = `PRIVATE-SLACK-${LEAK_SENTINEL}`, path = `/private/${LEAK_SENTINEL}/native.jsonl`, token = fakeToken(BOT_TOKEN_PREFIX)
    const hostile = new Error()
    Object.defineProperty(hostile, 'message', { get() { throw new Error(text) } })
    const inputs = [new Error(text), new Error(path), new Error(token), new Error('unreviewed-fixed-reason'),
      ...['native-not-idle', 'mcp-recovery-log-invalid', 'ad-readiness-executable-unavailable'].flatMap(reason => [new Error(reason + '\n' + text), new Error(path + reason), new Error(reason + '-suffix')]),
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
  mkdirSync(join(stateDir, 'queue'))
  writeFileSync(join(stateDir, 'queue/codex78.jsonl'), '')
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
  writeFileSync(join(bot, 'journal-switch-codex.json'), JSON.stringify(botJournalObservations(readFileSync(reasons, 'utf8'), undefined, [])))
  const calls: string[] = []
  return { root, stateDir, bot, runDir, shard, output, shimLog, calls, rollout, slack, reasons,
    options: { root, home, directory: join(output, 'switch-codex'), stateDir, shimLog, redact: redactSlackLogText,
      row: async (id: string) => { calls.push(id); return JSON.stringify({ instance_id: id, state: 'waiting', agent: 'codex', session_id: 'own-session', jsonl_path: rollout }) } } }
}
test('selector JSONL and saved marks project launch identity without escaped URLs or raw arguments', async () => {
  const f = setup(), fields = { at: 1000, instance: 'cscb_codex78', resume: false, session: null }
  const rows = [fields, { ...fields, at: 2000, resume: true, session: 'own-session' }]
  const launches = rows.map(row => ({ ...row, run: LEAK_SENTINEL, install: { selected: LEAK_SENTINEL },
    argv: ['--config=url="https://private.invalid/path"', 'private-argument'] }))
  writeFileSync(join(f.bot, 'launches.jsonl'), jsonLines(launches))
  writeFileSync(join(f.bot, 'before-clean.json'), JSON.stringify({ launches }))
  const result = await captureBotFailureEvidence(f.options, {})
  const kept = tree(f.options.directory)
  assertNoLeak({ kept, result, calls: f.calls, files: writtenFile(f.options.directory) })
  expect(result.incomplete).toBe(false)
  expect(kept['codex-bot/launches.jsonl'].trimEnd().split('\n').map(line => JSON.parse(line))).toEqual(rows)
  expect(JSON.parse(kept['codex-bot/before-clean.json']).launches).toEqual(rows)
})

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

async function observerOutcome(f: ReturnType<typeof setup>, options: {
  journal?: any[]; poll?: string; reason?: string; saveFails?: 'before' | 'during'; command?: string
}) {
  const output: string[] = [], processControl = { env: { BOT_DIAGNOSTIC_LEG: 'switch-codex', BOT_DIAGNOSTIC_POLL: options.poll }, exitCode: 0 }
  const source = readFileSync(join(fixtures, 'codex-bot-assertions.ts'), 'utf8')
  const catchBody = source.match(/^  } catch \(error\) \{([\s\S]*?)^  }\n}/m)![1]
    .replace("await import('../../real-agent/bot-failure-evidence.ts')", 'helpers')
  const success = source.slice(source.lastIndexOf('    proof.recordBotAssertion', source.indexOf('\n  } catch (error) {')), source.indexOf('\n  } catch (error) {'))
  const run = new Function('return ' + ts.transpile(`(async function(proof, observedJournal, save, paths, command, error, process, console, helpers, dir, read, json, join, lstatSync) {
${options.reason === undefined ? success : catchBody}
})`, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext }))()
  await run(proof, options.journal, (name: string, value: unknown) => {
    if (options.saveFails === 'before') throw new Error(LEAK_SENTINEL)
    if (options.saveFails === 'during') { writeFileSync(join(f.bot, name), '{'); throw new Error(LEAK_SENTINEL) }
    writeFileSync(join(f.bot, name), JSON.stringify(value))
  }, { root: f.root }, options.command ?? 'reply', new Error(options.reason), processControl,
  { error: (line: string) => output.push(line) }, { botJournalObservations }, f.bot, readFileSync,
  (file: string) => JSON.parse(readFileSync(file, 'utf8')), join, lstatSync)
  assertNoLeak({ output, processControl })
  return { output, processControl }
}

function routingObservation(f: ReturnType<typeof setup>) {
  const source = ts.createSourceFile('observer.ts', readFileSync(join(fixtures, 'codex-bot-assertions.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
  const declarations = new Map<string, string>()
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ['ownJournal', 'rememberPopulation', 'checkRouting'].includes(node.name.getText(source)))
      declarations.set(node.name.getText(source), 'const ' + node.getText(source))
    ts.forEachChild(node, visit)
  }
  visit(source)
  expect(declarations.size).toBe(3)
  const run = new Function('return ' + ts.transpile(`(function(receipts, state, key, proof, slack, json, dir, join) {
let observedJournal
const privateOutputs = () => json()
${declarations.get('ownJournal')}
${declarations.get('rememberPopulation')}
${declarations.get('checkRouting')}
try { checkRouting() } catch (error) { return { error, journal: observedJournal } }
})`, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext }))()
  return run({ receiptJournal }, f.stateDir, 'codex78', { verifyRouting() { throw new Error('unexpected-output-count') } }, () => [], () => [], f.bot, join)
}

describe('private bounded failure snapshots', () => {
  test('a one-shot first delivery failure keeps the exact switch journal after later poll success', async () => {
    const f = setup(), reason = 'first-delivery-receipt-invalid'
    const journal = [{ kind: 'sent', seq: 7, part: 1, send_kind: 'text', transcript_path: LEAK_SENTINEL }]
    const failure = await observerOutcome(f, { command: 'check', journal, reason })
    expect(failure.processControl.exitCode).toBe(1)
    expect(failure.output).toEqual([`FAIL: codex-bot ${reason}`])
    await observerOutcome(f, { poll: '9-1', reason: 'ad-not-ready', journal: [] })
    await observerOutcome(f, { poll: '9-1' })
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['reasons.json']).reason).toBe(reason)
    expect(JSON.parse(kept['journal-summary.json'])).toEqual([{ kind: 'sent', seq: 7, part: 1, send_kind: 'text' }])
    assertNoLeak({ result, kept, calls: f.calls, files: writtenFile(f.options.directory) })
  })
  test.each([
    { name: 'current executable', value: 'executable_unavailable', expected: 'executable_unavailable' },
    { name: 'current goal', value: 'resume_goal', expected: 'resume_goal' },
    { name: 'legacy version', value: 'version_unqualified', expected: 'version_unqualified' },
    { name: 'absent', value: undefined, expected: undefined },
    ...[
      ['null', null], ['empty', ''], ['number', 1], ['boolean', false],
      ['benign unknown', 'private-readiness-context: diagnostic-excerpt'],
      ['credential', fakeToken(BOT_TOKEN_PREFIX)],
      ['leading space', ' executable_unavailable'], ['trailing space', 'resume_goal '],
      ['case mismatch', 'VERSION_UNQUALIFIED'], ['decorated executable', 'executable_unavailable: diagnostic-excerpt'],
      ['array', ['resume_goal']],
      ['object', { reason: 'executable_unavailable', description: 'diagnostic-excerpt', token: fakeToken(BOT_TOKEN_PREFIX) }],
    ].map(([name, value]) => ({ name, value, expected: 'unknown' })),
  ])('actual capture readiness projection: $name', async ({ value, expected }) => {
    const f = setup()
    const reads: string[] = []
    const fields = value === undefined ? {} : { readiness_unavailable: value }
    // Poisoned source JSON is private input. Check the actual saved tree below.
    writeFileSync(join(f.bot, 'initial-row.json'), JSON.stringify({ instance_id: 'cscb_codex78', ...fields }))
    const result = await captureBotFailureEvidence({ ...f.options, row: async id => {
      reads.push(id)
      return JSON.stringify({ instance_id: id, agent: 'codex', state: 'pending', session_id: 'own-session', jsonl_path: f.rollout,
        ...fields, nested: [{ ...fields }],
      })
    } }, {})
    const kept = tree(f.options.directory)
    for (const name of ['codex-bot/initial-row.json', 'ad-cscb_codex78.json', 'ad-cscb_peer78.json']) {
      const row = JSON.parse(kept[name])
      expect(row.instance_id).toBe(name.includes('peer') ? 'cscb_peer78' : 'cscb_codex78')
      expect(Object.hasOwn(row, 'readiness_unavailable')).toBe(value !== undefined)
      expect(row.readiness_unavailable).toBe(expected)
      if (row.nested) expect(row.nested).toEqual([expected === undefined ? {} : { readiness_unavailable: expected }])
    }
    expect(result.incomplete).toBe(false)
    expect(reads).toEqual(['cscb_codex78', 'cscb_peer78'])
    assertNoLeak({ result, kept })
    for (const text of Object.values(kept)) {
      expect(text).not.toContain('private-readiness-context')
      expect(text).not.toContain('diagnostic-excerpt')
      if (typeof value === 'string' && expected === 'unknown' && value) expect(text).not.toContain(value)
    }
  })
  test('switch evidence retains only known compact and reminder enums, and launch identities without argv', async () => {
    const f = setup()
    const journal = [
      { kind: 'accepted', seq: 45, compact: 'key', state: LEAK_SENTINEL },
      { kind: 'reply-reminder', seq: 45, state: 'observed', session_id: LEAK_SENTINEL },
      { kind: 'reply-reminder', seq: 45, state: 'cancelled', compact: LEAK_SENTINEL },
      { kind: 'accepted', seq: 45, compact: 'allocation' },
    ]
    writeFileSync(join(f.bot, 'journal-switch-codex.json'), JSON.stringify(botJournalObservations(readFileSync(f.reasons, 'utf8'), undefined, journal)))
    const privateArg = 'private-argument'
    const line = (pid: number, command: string) => `call\t1797570960.980319\t${pid}\t99\tbun\t--store-path store ${command}\n`
    writeFileSync(f.shimLog, line(81, `spawn --agent claude --instance-id cscb_codex78 --reuse-finished --extra-env $'PRIVATE=${privateArg}\\n' -- --agent other`)
      + line(82, 'resume --instance-id=cscb_peer78') + line(83, 'get --instance-id cscb_codex78'))
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(false)
    expect(JSON.parse(kept['journal-summary.json'])).toEqual([
      { kind: 'accepted', seq: 45, compact: 'key' }, { kind: 'reply-reminder', seq: 45, state: 'observed' },
      { kind: 'reply-reminder', seq: 45, state: 'cancelled' }, { kind: 'accepted', seq: 45, compact: 'allocation' },
    ])
    expect(JSON.parse(kept['launch-summary.json'])).toEqual([
      { atUs: 1797570960980319, pid: 81, parent: 99, verb: 'spawn', agent: 'claude', instance: 'cscb_codex78', reuse: true },
      { atUs: 1797570960980319, pid: 82, parent: 99, verb: 'resume', instance: 'cscb_peer78', reuse: false },
    ])
    expect(kept['launch-summary.json']).not.toContain(privateArg)
    const invalid = botJournalSummary([{ kind: 'accepted', compact: LEAK_SENTINEL }, { kind: 'reply-reminder', state: LEAK_SENTINEL }])
    expect(invalid).toEqual({ rows: [{ kind: 'accepted' }, { kind: 'reply-reminder' }], incomplete: true })
    assertNoLeak({ kept, result, invalid })
  })
  test.each(['--instance-id unknown --agent claude', '--instance-id cscb_codex78 --agent foreign',
    '--instance-id cscb_codex78 --agent claude --agent codex', "--instance-id cscb_codex78 --agent claude $'unterminated"])(
    'malformed launch is unavailable without a partial projection, %s', async args => {
      const f = setup()
      writeFileSync(f.shimLog, `call\t1.000000\t2\t3\tbun\tspawn ${args}\n`)
      const result = await captureBotFailureEvidence(f.options, {})
      const kept = tree(f.options.directory)
      expect(result.incomplete).toBe(true)
      expect(JSON.parse(kept['launch-summary.json'])).toEqual({ unavailable: true })
      assertNoLeak({ result, kept })
    })
  test.each(['routing', 'shell'])('resolved poll cannot supply a later %s failure snapshot', async mode => {
    const f = setup(), snapshot = join(f.bot, 'journal-switch-codex.json')
    writeFileSync(f.reasons, '')
    writeFileSync(snapshot, '{"observations":[]}')
    const old = [{ kind: 'sent', seq: 1, attempt: 1, part: 1, send_kind: 'text', text: LEAK_SENTINEL }]
    await observerOutcome(f, { poll: '1-1', journal: old, reason: 'duplicate-or-uncertain-send' })
    const recovered = await observerOutcome(f, { poll: '1-1' })
    expect(recovered.processControl.exitCode).toBe(0)
    const current = [{ kind: 'sent', seq: 2, attempt: 3, part: 1, send_kind: 'enter', text: LEAK_SENTINEL }]
    writeFileSync(join(f.stateDir, 'queue/codex78.jsonl'), jsonLines(current))
    if (mode === 'routing') {
      writeFileSync(join(f.stateDir, 'queue/peer78.jsonl'), '')
      const observation = routingObservation(f)
      expect(observation.error.message).toBe('unexpected-output-count')
      expect(observation.journal).toEqual(current)
      const failed = await observerOutcome(f, { command: 'routing', journal: observation.journal, reason: observation.error.message })
      expect(failed.processControl.exitCode).toBe(1)
      // Collection must retain the failed routing observation, not this later queue.
      writeFileSync(join(f.stateDir, 'queue/codex78.jsonl'), jsonLines(old))
    }
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['journal-summary.json'])).toEqual(botJournalSummary(current).rows)
    expect(result.incomplete).toBe(false)
    expect(JSON.parse(kept['reasons.json']).reason).toBe(mode === 'routing' ? 'unexpected-output-count' : proof.BOT_UNKNOWN_REASON)
    expect(kept['codex-bot/journal-switch-codex.json']).toBeUndefined()
    assertNoLeak({ result, kept })
  })
  test.each(['before', 'during'] as const)('failed replacement save %s writing cannot reuse an earlier failure snapshot', async saveFails => {
    const f = setup()
    const old = [{ kind: 'sent', seq: 1, attempt: 1, part: 1 }]
    await observerOutcome(f, { poll: '1-1', journal: old, reason: 'duplicate-or-uncertain-send' })
    const failed = await observerOutcome(f, { journal: [{ kind: 'sent', seq: 2, attempt: 2 }], reason: 'unexpected-output-count', saveFails })
    expect(failed.processControl.exitCode).toBe(1)
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['reasons.json']).reason).toBe('unexpected-output-count')
    expect(JSON.parse(kept['journal-summary.json'])).toEqual({ unavailable: true })
    assertNoLeak(kept)
  })
  test('resolving one poll keeps another sticky failure and its own observed journal', async () => {
    const f = setup()
    const sticky = [{ kind: 'sent', seq: 7, part: 1, attempt: 4 }]
    await observerOutcome(f, { journal: sticky, reason: 'stale-tool-prompt:reply' })
    await observerOutcome(f, { poll: '2-1', journal: [{ kind: 'sent', seq: 8 }], reason: 'ad-not-ready' })
    await observerOutcome(f, { poll: '2-1' })
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['reasons.json']).reason).toBe('stale-tool-prompt:reply')
    expect(JSON.parse(kept['journal-summary.json'])).toEqual(sticky)
    assertNoLeak(kept)
  })
  test.each([false, true])('private observation bounds keep the selected sticky failure and newest snapshot (large rows=%s)', large => {
    const rows = Array.from({ length: large ? BOT_FAILURE_SUMMARY_ROWS : 1 }, (_, i) => ({ kind: 'sent', seq: i, part: 1, attempt: 1, send_kind: 'text' }))
    const reasons = 'stale-tool-prompt:reply\n' + Array.from({ length: BOT_FAILURE_SUMMARY_ROWS }, (_, i) => `${i + 1}-1\tad-not-ready\n`).join('')
    const previous = { observations: Array.from({ length: BOT_FAILURE_SUMMARY_ROWS }, (_, i) => ({ line: i + 1, rows, incomplete: false })) }
    const result = botJournalObservations(reasons, previous, rows)
    expect(result.observations.length).toBeLessThanOrEqual(BOT_FAILURE_SUMMARY_ROWS)
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(BOT_FAILURE_FILE_BYTES)
    expect(result.observations[0]!.line).toBe(1)
    expect(result.observations.at(-1)!.line).toBe(BOT_FAILURE_SUMMARY_ROWS + 1)
    assertNoLeak(result)
  })
  test('a genuinely absent snapshot with no unresolved assertion permits the live own-queue fallback', async () => {
    const f = setup()
    rmSync(join(f.bot, 'journal-switch-codex.json'))
    writeFileSync(f.reasons, '1-1\tad-not-ready\n1-1\tok\n')
    const rows = [{ kind: 'sent', seq: 3, part: 1, attempt: 2 }]
    writeFileSync(join(f.stateDir, 'queue/codex78.jsonl'), jsonLines(rows))
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['journal-summary.json'])).toEqual(rows)
    expect(result.incomplete).toBe(false)
    assertNoLeak({ result, kept })
  })
  test.each([false, true])('the actual observer catch retains the failed journal without replacing its verdict (save fails=%s)', async saveFails => {
    const f = setup()
    const rows = [{ kind: 'sent', seq: 1, part: 1, send_kind: 'text', attempt: 1, text: LEAK_SENTINEL },
      { kind: 'sent', seq: 1, part: 1, send_kind: 'enter', attempt: 2, path: LEAK_SENTINEL }]
    const { output, processControl } = await observerOutcome(f, { journal: rows, poll: '1-1', reason: 'duplicate-or-uncertain-send', saveFails: saveFails ? 'before' : undefined })
    expect(processControl.exitCode).toBe(1)
    expect(output).toEqual(['recorded: codex-bot poll duplicate-or-uncertain-send'])
    expect(readFileSync(f.reasons, 'utf8')).toContain('duplicate-or-uncertain-send')
    if (!saveFails) expect(JSON.parse(readFileSync(join(f.bot, 'journal-switch-codex.json'), 'utf8')).observations.at(-1)).toEqual({ line: 4, ...botJournalSummary(rows) })
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['journal-summary.json'])).toEqual(saveFails ? { unavailable: true } : botJournalSummary(rows).rows)
    expect(kept['codex-bot/journal-switch-codex.json']).toBeUndefined()
    assertNoLeak({ output, processControl, kept })
  })
  test('the failing observation retains ordered duplicate intents and only closed journal fields', async () => {
    const f = setup(), duplicate = { kind: 'sent', seq: 1, part: 1, send_kind: 'enter', attempt: 2 }
    const journal = [
      { kind: 'accepted', seq: 1, text: LEAK_SENTINEL, files: [LEAK_SENTINEL] },
      { kind: 'sent', seq: 1, part: 1, send_kind: 'text', attempt: 1, transcript_path: LEAK_SENTINEL },
      { ...duplicate, session_id: LEAK_SENTINEL }, { ...duplicate, instance_id: 'cscb_codex78' },
      { kind: 'delivered', seq: 1, part: 1, receipt: { path: LEAK_SENTINEL } },
      { ...duplicate, instance_id: 'cscb_peer78' },
      { kind: LEAK_SENTINEL, seq: -1, part: 0, attempt: 1.5, send_kind: LEAK_SENTINEL, [LEAK_SENTINEL]: LEAK_SENTINEL },
      { kind: 'sent', seq: Number.MAX_SAFE_INTEGER + 1, part: '1', attempt: null },
    ]
    const observed = botJournalSummary(journal)
    expect(observed.incomplete).toBe(true)
    writeFileSync(join(f.bot, 'journal-switch-codex.json'), JSON.stringify(botJournalObservations(readFileSync(f.reasons, 'utf8'), undefined, journal)))
    // Later queue compaction and the sibling's file cannot replace the failure.
    writeFileSync(join(f.stateDir, 'queue/codex78.jsonl'), jsonLines([{ kind: 'accepted', seq: 99 }]))
    writeFileSync(join(f.stateDir, 'queue/peer78.jsonl'), LEAK_SENTINEL)
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory), summary = JSON.parse(kept['journal-summary.json'])
    expect(summary).toEqual([{ kind: 'accepted', seq: 1 },
      { kind: 'sent', seq: 1, part: 1, send_kind: 'text', attempt: 1 }, duplicate, duplicate,
      { kind: 'delivered', seq: 1, part: 1 }, { kind: 'unknown' }, { kind: 'sent' }])
    expect(result.incomplete).toBe(true)
    expect(Buffer.byteLength(kept['journal-summary.json'])).toBeLessThanOrEqual(BOT_FAILURE_FILE_BYTES)
    assertNoLeak({ result, kept, observed })
  })
  test('a journal tail is bounded without sorting or deduplicating physical records', async () => {
    const f = setup(), rows = Array.from({ length: BOT_FAILURE_SUMMARY_ROWS + 2 }, (_, i) => ({ kind: 'sent', seq: i % 2,
      attempt: i + 1, part: 1, send_kind: 'retype', text: LEAK_SENTINEL }))
    rmSync(join(f.bot, 'journal-switch-codex.json'))
    writeFileSync(f.reasons, '')
    writeFileSync(join(f.stateDir, 'queue/codex78.jsonl'), jsonLines(rows))
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory), projected = JSON.parse(kept['journal-summary.json'])
    expect(projected).toHaveLength(BOT_FAILURE_SUMMARY_ROWS)
    expect(projected.map((r: any) => r.attempt)).toEqual(rows.slice(2).map(r => r.attempt))
    expect(projected.map((r: any) => r.seq)).toEqual(rows.slice(2).map(r => r.seq))
    expect(result.incomplete).toBe(true)
    expect(Buffer.byteLength(kept['journal-summary.json'])).toBeLessThanOrEqual(BOT_FAILURE_FILE_BYTES)
    assertNoLeak({ result, kept })
  })
  test.each(['malformed', 'oversized', 'linked', 'alias', 'missing', 'partial', 'bad-saved',
    'null', 'false', 'zero', 'empty-string', 'array', 'dangling-saved'])('journal %s evidence is unavailable rather than raw or borrowed', async mode => {
    const f = setup(), path = join(f.stateDir, 'queue/codex78.jsonl')
    const saved = join(f.bot, 'journal-switch-codex.json')
    rmSync(saved)
    writeFileSync(f.reasons, '')
    writeFileSync(path, mode === 'oversized' ? 'x'.repeat(BOT_FAILURE_FILE_BYTES + 1) : mode === 'malformed' ? LEAK_SENTINEL
      : jsonLines([{ kind: 'sent', seq: 1, part: 1, attempt: 1, send_kind: 'text', text: LEAK_SENTINEL }]))
    if (mode === 'linked') linkSync(path, join(f.root, 'journal-link'))
    if (mode === 'alias') { rmSync(path); symlinkSync(f.slack, path) }
    if (mode === 'missing') rmSync(path)
    if (mode === 'partial') writeFileSync(path, '{"text":"' + LEAK_SENTINEL)
    if (mode === 'bad-saved') writeFileSync(saved, '{"observations":null}')
    if (mode === 'null') writeFileSync(saved, 'null')
    if (mode === 'false') writeFileSync(saved, 'false')
    if (mode === 'zero') writeFileSync(saved, '0')
    if (mode === 'empty-string') writeFileSync(saved, '""')
    if (mode === 'array') writeFileSync(saved, '[]')
    if (mode === 'dangling-saved') symlinkSync(join(f.root, 'absent-snapshot'), saved)
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(JSON.parse(kept['journal-summary.json'])).toEqual({ unavailable: true })
    expect(result.incomplete).toBe(true)
    assertNoLeak({ result, kept })
  })
  test('initial and current AD exports redact decoded strings before JSON serialization', async () => {
    const f = setup(), url = 'https://example.invalid/' + LEAK_SENTINEL
    const details = { notes: [url + '"quoted"\\tail', 'line\n"quoted"\\tail'], nested: { endpoint: url + '\\"' },
      password: fakeToken(''), [fakeToken(BOT_TOKEN_PREFIX)]: url }
    writeFileSync(join(f.bot, 'initial-row.json'), JSON.stringify({ instance_id: 'cscb_codex78', ...details }))
    const result = await captureBotFailureEvidence({ ...f.options, row: async id => JSON.stringify({
      instance_id: id, agent: 'codex', session_id: 'own-session', jsonl_path: f.rollout, ...details,
    }) }, { TEST_AUTH_SCHEME: 'https' })
    const kept = tree(f.options.directory)
    for (const name of ['codex-bot/initial-row.json', 'ad-cscb_codex78.json', 'ad-cscb_peer78.json']) {
      const parsed = JSON.parse(kept[name])
      expect(parsed.instance_id).toBe(name.includes('peer') ? 'cscb_peer78' : 'cscb_codex78')
      // The debug masker covers the whole URL even when a secret matches its scheme.
      expect(parsed.notes).toEqual(['[redacted URL]"quoted"\\tail', details.notes[1]])
      expect(parsed.nested.endpoint).toBe('[redacted URL]"')
      expect(parsed.password).toBe('[credential field withheld]')
    }
    expect(result.incomplete).toBe(false)
    assertNoLeak({ result, kept })
  })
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
${declaration('bot_assert')}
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
  test('previous evidence and aliased output parents cannot be overwritten', withPrivateLoginHome(async () => {
    const f = setup()
    const result = await captureBotFailureEvidence(f.options, {})
    const digest = treeDigest(f.output)
    await expectCredentialSafeRefusal(captureBotFailureEvidence(f.options, {}), { code: 'EEXIST' })
    expect(treeDigest(f.output)).toBe(digest)
    symlinkSync(f.output, join(f.root, 'alias'))
    await expectCredentialSafeRefusal(captureBotFailureEvidence({ ...f.options, directory: join(f.root, 'alias/next') }, {}), 'unsafe-evidence-destination')
    expect(existsSync(join(f.output, 'next'))).toBe(false)
    assertNoLeak({ result, files: writtenFile(f.output) })
  }))
  test('runner admits this directory only for Test 78 and rejects nested links', async () => {
    const f = setup()
    const result = await captureBotFailureEvidence(f.options, {})
    assertNoLeak({ result, files: writtenFile(f.output) })
    expect(ownership(f)).toEqual([])
    expect(ownership(f, 'test-41-fmk-real-codex.sh').length).toBeGreaterThan(0)
    symlinkSync(f.shimLog, join(f.options.directory, 'unsafe'))
    expect(ownership(f).length).toBeGreaterThan(0)
    await expectCredentialSafeRefusal(() => assertExportableEvidence(f.output), 'credential path refused in evidence')
  })
})

test.each([...proof.botStarts()])('a failed $leg reports a missing $kind check once without changing its headline', start => {
  const body = readFileSync(join(fixtures, 'codex-bot-assertions.ts'), 'utf8')
    .split("} else if (command === 'leg') {")[1].split("} else if (command === 'final')")[0]
  const leg = new Function('args', 'proof', 'read', 'join', 'dir', 'paths', 'appendFileSync', 'console',
    new Bun.Transpiler({ loader: 'ts' }).transformSync(body))
  const header = 'recorded: codex-bot first-delivery '
  for (const passed of [false, true]) {
    const output: string[] = [], writes: string[] = [], reason = 'first-delivery-dispatch-invalid'
    const previous = passed ? header + JSON.stringify({ ...start, verdict: 'PASS' }) : LEAK_SENTINEL
    leg([start.leg, '47'], proof, (path: string) => Buffer.from(path.endsWith('bot-output.log') ? previous : reason + '\n'),
      join, '.', { root: '.' }, (_: string, text: string) => writes.push(text), { log: (s: string) => output.push(s), error: (s: string) => output.push(s) })
    assertNoLeak({ writes, output })
    expect(output).toEqual([...(passed ? [] : [header + JSON.stringify({ ...start, verdict: 'FAIL' })]),
      `FAIL: codex-bot ${start.leg} ${reason}`, `recorded: codex-bot ${start.leg} FAIL`])
    expect(writes.map(line => JSON.parse(line))).toEqual([{ leg: start.leg, verdict: 'FAIL' }])
  }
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
bot_assert() { case "$1" in helper-mark|helper-check) return 0 ;; esac; if [[ "$3" != 0 ]]; then echo "\${lines[0]}" >&2; lines=("\${lines[@]:1}"); fi; }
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

test('41 actual strict delivery registers startup warnings before its first of six inputs', () => {
  const root = scratch(), trace = join(root, 'startup-trace')
  const child = spawnSync('bash', ['-c', `set -euo pipefail
${declaration('bot_delivery')}
BOT_DIR="$1"; BOT_CHANNEL=C0CODEX78; BOT_DM=D0CODEX78; SCENARIO_FIXTURES=fixture
registered=0; counter=0
bun() { printf 'ordinary-reaction'; }
bot_assert() { if [[ "$1" == startup-warnings ]]; then registered=1; printf 'registered\n' >> "$TRACE"; fi; return 0; }
bot_wait() { :; }
bot_peer() { :; }
bot_push() { [[ "$registered" == 1 ]]; counter=$((counter + 1)); BOT_TS="1.$counter"; printf 'input\n' >> "$TRACE"; }
bot_delivery strict
`, 'strict-startup', root], { env: hostSafeChildEnv(root, { tools: ['bash', 'date'], extras: { TRACE: trace } }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0); expect(child.stderr).toBe('')
  expect(readFileSync(trace, 'utf8')).toBe('registered\n' + 'input\n'.repeat(6))
})

test.each(['pass-clean', 'pass-match', 'fail-clean', 'fail-match', 'non-strict'])(
  '41 shell strict verdict/probe forwarding is fail closed: %s', kind => {
    const root = scratch(), trace = join(root, 'trace')
    const script = `set -euo pipefail
${declaration('bot_leg')}
bot_assert() {
  printf '%s %s %s\n' "$1" "\${2:-}" "\${3:-}" >> "$TRACE"
  if [[ "$1" == scan-probe && "$CASE" == *match ]]; then return 1; fi
  if [[ "$1" == leg ]]; then [[ "$3" == 0 ]]; fi
}
bot_drain_failure() { printf 'drain\n' >> "$TRACE"; }
bot_retain_evidence() { printf 'retain\n' >> "$TRACE"; }
body() { printf 'verdict\n' >> "$TRACE"; [[ "$CASE" != fail-* ]]; }
bot_leg "$LEG" body
`
    const child = spawnSync('bash', ['-c', script], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'],
      extras: { CASE: kind, TRACE: trace, LEG: kind === 'non-strict' ? 'n3' : 'delivery-strict' } }), encoding: 'utf8', timeout: 3000 })
    const rows = readFileSync(trace, 'utf8').split('\n').filter(Boolean), failed = kind.startsWith('fail') || kind.endsWith('match')
    expect(child.status).toBe(failed ? 1 : 0)
    expect(rows[0]).toBe(`helper-mark ${kind === 'non-strict' ? 'n3' : 'delivery-strict'} `)
    expect(rows[1]).toBe('verdict')
    expect(rows.filter(row => row.startsWith('helper-check '))).toHaveLength(kind.startsWith('fail') ? 0 : 1)
    const probe = rows.filter(row => row.startsWith('scan-probe '))
    expect(probe).toHaveLength(kind === 'non-strict' ? 0 : 1)
    if (probe.length) {
      const [, start, end] = probe[0].split(' ')
      expect(Number(end)).toBeGreaterThanOrEqual(Number(start))
      expect(rows[kind.startsWith('fail') ? 2 : 3]).toBe(probe[0])
    }
    expect(rows.filter(row => row === 'drain')).toHaveLength(failed ? 1 : 0)
    expect(rows.filter(row => row === 'retain')).toHaveLength(failed ? 1 : 0)
    expect(rows.at(-1)).toBe(`leg ${kind === 'non-strict' ? 'n3' : 'delivery-strict'} ${failed ? 1 : 0}`)
    expect(child.stderr).toBe('')
  })

test('the assertion process sees only its own leg, including in nested subshells', () => {
  const root = scratch()
  const child = spawnSync('bash', ['-c', `set -euo pipefail
BOT_ASSERT=observer
SCENARIO_ROOT="$1"
cscb_ad_calls_between() { :; }
${declaration('bot_assert')}
${declaration('bot_leg')}
bot_drain_failure() { :; }
bun() { echo "$BOT_DIAGNOSTIC_LEG $2"; }
bot_retain_evidence() { :; }
failed() { ( bot_assert reply ); return 7; }
bot_leg delivery-strict failed
bot_leg n3 failed
bot_assert final
`, 'assertion-legs', root], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed', 'mktemp'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0)
  expect(child.stdout).toBe('delivery-strict helper-mark\ndelivery-strict reply\ndelivery-strict scan-probe\ndelivery-strict capture\nexit leg\nn3 helper-mark\nn3 reply\nexit leg\nexit final\n')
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

test.each([
  ['exercise', 23, 0, 1], ['routing', 31, 0, 1], ['restore', 37, 0, 1],
  ['cleanup', 31, 58, 1], ['success', 0, 0, 0],
] as const)('tools %s keeps its verdict through reviewed routing restoration and the next leg', (mode, toolsExit, nextExit, finalExit) => {
  const root = scratch(), state = join(root, 'state'), bot = join(root, 'bot')
  mkdirSync(state); mkdirSync(bot)
  const initial = { personas: [{ name: 'codex78', channels: [{ id: 'C0CODEX78', delivery: 'all' }] }] }
  writeFileSync(join(state, 'config.json'), JSON.stringify(initial))
  writeFileSync(join(state, 'config.json.last-applied'), JSON.stringify(initial))
  const child = spawnSync('bash', ['-c', `set -euo pipefail
${declaration('bot_tools_body')}
${declaration('bot_tools')}
${declaration('bot_apply')}
${declaration('bot_leg')}
SLACK_STATE_DIR="$1/state" BOT_DIR="$1/bot" BOT_CHANNEL=C0CODEX78 mode="$2" failed=0
choice() { jq -r '.personas[0].channels[0].delivery' "$SLACK_STATE_DIR/config.json.last-applied"; }
bot_tool_turn() {
    if [[ "$1" == exercise ]]; then
        jq '.personas[0].channels[0].delivery="mentions"' "$SLACK_STATE_DIR/config.json" > "$SLACK_STATE_DIR/config.json.last-applied"
        if [[ "$mode" == exercise ]]; then return 23; fi
    else
        if [[ "$mode" == restore ]]; then return 37; fi
        cp "$SLACK_STATE_DIR/config.json" "$SLACK_STATE_DIR/config.json.last-applied"
    fi
}
bot_push() { :; }
sleep() { :; }
bot_turn() { [[ "$(choice)" == all ]]; }
bot_assert() {
    case "$1" in
        routing) if [[ "$mode" == routing || "$mode" == cleanup ]]; then [[ "$(choice)" == all ]] || return 31; fi ;;
        leg) echo "$2 $3"; if (( $3 != 0 )); then failed=1; fi ;;
        final) (( failed == 0 )) ;;
    esac
}
wait_for_file() {
    echo reviewed-restore
    if [[ "$mode" == cleanup ]]; then return 59; fi
    cp "$SLACK_STATE_DIR/config.json" "$1"
}
configuration_record_matches() { cmp "$1" "$2"; }
wait_until() {
    shift 2
    cp "$SLACK_STATE_DIR/config.json.apply" "$SLACK_STATE_DIR/config.json.last-applied"
    "$@"
}
bot_drain_failure() { :; }
bot_retain_evidence() { :; }
next() { [[ "$(choice)" == all ]] || return 58; }
bot_leg tools bot_tools
bot_leg next next
bot_assert final
`, 'routing', root, mode], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed', 'jq', 'mv', 'cp', 'cmp'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.error).toBeUndefined()
  expect(child.status).toBe(finalExit)
  expect(child.stdout).toBe(`${mode === 'success' ? '' : 'reviewed-restore\n'}tools ${toolsExit}\nnext ${nextExit}\n`)
  expect(child.stderr).toBe(mode === 'cleanup' ? 'recorded: codex-bot routing restoration failed\n' : '')
  expect(JSON.parse(readFileSync(join(state, 'config.json.last-applied'), 'utf8')).personas[0].channels[0].delivery)
    .toBe(mode === 'cleanup' ? 'mentions' : 'all')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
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
  expect(child.stdout).toBe('helper-mark files\nhelper-check files\nleg files 0\nhelper-mark n3\nhelper-check n3\nsnapshot n3 1000000 61001000 slow-only\nleg n3 0\n')
  assertNoLeak([child.stderr, child.stdout])
})

test('leg failures retain before recording the failed leg; retention failure cannot mask it', () => {
  const root = scratch()
  const child = spawnSync('bash', ['-c', `set -euo pipefail
${declaration('bot_leg')}
bot_drain_failure() { :; }
${declaration('bot_failure_exit')}
bot_retain_evidence() {
    if [[ "$1" == exit ]]; then printf 'exit after %s\\n' "$BOT_ABORT_AFTER_LEG"; return; fi
    if [[ "\${4:-}" == slow-only ]]; then echo "check-tail $1"; return; fi
    printf 'snapshot %s\\n' "$1"; return 1
}
bot_assert() { case "$1" in helper-mark|helper-check) return 0 ;; esac; if [[ "$1" == failure-snapshot ]]; then echo "failure $2"; return; fi; if [[ "$1" == capture ]]; then echo "capture $2"; return 41; fi; printf '%s %s\\n' "$2" "$3"; }
failed() { return 7; }
passed() { :; }
bot_leg switch-codex failed
bot_leg n3 passed
bot_failure_exit
`], { env: hostSafeChildEnv(root, { tools: ['bash', 'sed'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0)
  expect(child.stdout).toBe('capture reuse\nsnapshot switch-codex\nswitch-codex 7\ncheck-tail n3\nn3 0\nfailure switch-codex\nexit after switch-codex\n')
  expect(child.stderr).toBe('recorded: codex-bot receipt capture unavailable\nrecorded: codex-bot failure evidence unavailable\n')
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
  const child = spawnSync('bash', ['-c', [declaration('bot_failure_exit'),
    'bot_assert() { :; }',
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
    'set -euo pipefail', cleanup, declaration('bot_failure_exit'), 'bot_assert() { :; }',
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

describe('Test 78 pre-projection and archive certification', () => {
  function generations() {
    const f = setup(), mount = join(f.root, 'mount'), auth = join(f.options.home, '.codex', 'auth.json')
    const grants = syntheticGrants('original', 'refreshed'), scan = createCodexScan()
    for (const [path, name] of [[mount, 'original'], [auth, 'refreshed']] as const) {
      writeFileSync(path, JSON.stringify(grants[name]), { flag: 'wx', mode: 0o600 })
      scan.collect(readCodexLogin(path))
    }
    const files = new Map<string, string>(), pending = new Map([[f.options.directory, files]])
    const options = { ...f.options, scan: scan.check, stage: (name: string, text: string) => files.set(name, text) }
    return { f, grants, scan, files, pending, options }
  }
  test('staged evidence is invisible until every file is certified', async () => {
    const { f, grants, scan, pending, options } = generations()
    const originalOnly = createCodexScan()
    originalOnly.collect(readCodexLogin(join(f.root, 'mount')))
    for (const value of Object.values(grants.refreshed!.tokens)) expect(() => originalOnly.check(value)).not.toThrow()
    const result = await captureBotFailureEvidence(options, {})
    expect(existsSync(options.directory)).toBe(false)
    exportBotEvidence(pending, scan.check)
    expect(tree(options.directory)['server.log']).toBe('server waiting\n')
    assertNoLeak({ result, files: writtenFile(f.output) })
  })
  for (const [generation, field] of ['original', 'refreshed'].flatMap(generation =>
    ['access_token', 'refresh_token', 'id_token'].map(field => [generation, field] as const))) {
    test.each(['row', 'transcript', 'stdout', 'private-log', 'archive', 'archive-name'])('%s fails before export for ' + generation + ' ' + field, async kind => {
      const h = generations(), secret = h.grants[generation]!.tokens[field as "access_token" | "refresh_token" | "id_token"]
      const { f, scan, options, files, pending } = h
      if (kind === 'row') options.row = async id => JSON.stringify({ instance_id: id, cause: { access_token: secret } })
      if (kind === 'transcript') writeFileSync(f.rollout, jsonLines([sessionHeader, { type: 'private', message: secret }]))
      if (kind === 'stdout') writeFileSync(join(f.bot, 'launch.out'), secret + '\n')
      if (kind === 'private-log') writeFileSync(join(f.stateDir, 'server.log'), secret + '\n')
      await expectCredentialSafeRefusal(async () => {
        assertNoLeak(await captureBotFailureEvidence(options, {}))
        if (kind === 'archive') files.set('late.log', secret)
        if (kind === 'archive-name') files.set(secret, 'safe')
        exportBotEvidence(pending, scan.check)
      })
      expect(existsSync(options.directory)).toBe(false)
      await expectCredentialSafeRefusal(() => scan.check('later output'))
      assertNoLeak(writtenFile(f.output))
    })
  }
})

const patternGuard = 'if (evidenceFlagged(evidence, detected)) throw new Error(LOGIN_REFUSAL)'

function requireExportValidationBeforeHash(text: string) {
  const source = ts.createSourceFile('collab1-remote.ts', text, ts.ScriptTarget.Latest, true)
  const main = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'remoteMain')
  const statements = main?.body?.statements.find(ts.isTryStatement)?.tryBlock.statements ?? []
  const call = (node: ts.Expression, name: string) => ts.isCallExpression(node)
    && ts.isIdentifier(node.expression) && node.expression.text === name
    && node.arguments.length === (name === 'treeDigest' ? 2 : 1)
    && ts.isIdentifier(node.arguments[0]!) && node.arguments[0]!.text === 'evidence'
    && (name !== 'treeDigest' || ts.isStringLiteral(node.arguments[1]!) && node.arguments[1]!.text === 'scanned-evidence')
  const scan = statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [])
    .find(d => d.name.getText(source) === 'scan')?.initializer
  if (!scan || !ts.isArrowFunction(scan) || !ts.isBlock(scan.body)) throw new Error('missing scanner')
  const tokens = (code: string) => {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, code)
    const result: string[] = []
    while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) result.push(scanner.getTokenText())
    return result
  }
  expect(tokens(scan.body.getText(source))).toEqual(tokens(`{
    assertExportableEvidence(dir, secrets)
    if (!secrets.size || ci.secretScan(dir, secrets, null, ci.createRunnerLog(join(root, 'export-scan.log'))).length) throw new Error(LOGIN_REFUSAL)
  }`))
  const validation = statements.findIndex(node => ts.isExpressionStatement(node) && call(node.expression, 'scan'))
  const expectedGuard = tokens(patternGuard).join(' ')
  const pattern = statements.findIndex(node => ts.isIfStatement(node)
    && tokens(node.getText(source)).join(' ') === expectedGuard)
  const hash = statements.findIndex(node => {
    if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression)) return false
    const { left, right, operatorToken } = node.expression
    return operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left)
      && ts.isIdentifier(left.expression) && left.expression.text === 'manifest' && left.name.text === 'exportHash'
      && call(right, 'treeDigest')
  })
  expect(validation).toBeGreaterThanOrEqual(0)
  expect(pattern).toBeGreaterThan(validation)
  expect(hash).toBeGreaterThan(pattern)
}

describe('remoteMain export validation wiring', () => {
  const source = readFileSync(join(import.meta.dir, '../scripts/sched-lanes/collab1-remote.ts'), 'utf8')
  const validation = '    scan(evidence)', hash = "    manifest.exportHash = treeDigest(evidence, 'scanned-evidence')"
  // Mutate only the sender's guard, leaving the earlier resume check intact.
  const checks = /    scan\(evidence\)\s*if\s*\(\s*evidenceFlagged\b[^{};]*?LOGIN_REFUSAL\s*\)/
  test('the retained-value scan and full pattern check precede the hash assignment in order', () => {
    requireExportValidationBeforeHash(source)
  })
  test.each([
    ['missing call', source.replace(validation, '')],
    ['comment-only call', source.replace(validation, '    // scan(evidence)')],
    ['string-only call', source.replace(validation, '    "scan(evidence)"')],
    ['call after hash', source.replace(validation, '').replace(hash, `${hash}\n${validation}`)],
    ['missing pattern check', source.replace(checks, validation)],
    ['pattern check before retained values', source.replace(checks, `    ${patternGuard}\n${validation}`)],
    ['pattern check after hash', source.replace(checks, validation).replace(hash, `${hash}\n    ${patternGuard}`)],
    ['ignored pattern result', source.replace(checks, `${validation}\n    evidenceFlagged(evidence, detected)`)],
    ['missing hash', source.replace(hash, '')],
    ['unqualified evidence hash', source.replace(hash, '    manifest.exportHash = treeDigest(evidence)')],
    ['unscanned generations', source.replace(/ci\.secretScan\(\s*dir\s*,\s*secrets/, 'ci.secretScan(dir, new Set()')],
    ['unvalidated paths', source.replace(/assertExportableEvidence\(\s*dir\s*,\s*secrets\s*\)/, '')],
  ])('rejects an in-memory source copy with %s', (_name, changed) => {
    expect(changed).not.toBe(source)
    expect(() => requireExportValidationBeforeHash(changed)).toThrow()
  })
})

const botScript = 'test-78-fmk-real-codex-bot.sh'
const scriptLog = botScript + '.log'
const failLine = 'FAIL: codex-bot ad-not-ready'
const fullLog = 'native identity\n' + (failLine + '\n').repeat(3000) + 'recorded: codex-bot n3 FAIL\n'
// Opaque values distinguish the retained-generation check from token-shape detection.
const retainedLabels = { initial: 'access-initialz', rotated: 'access-rotatedz' }
const splitLabel = 'refresh-rotatedz/second'
type FailureScenario = 'FAIL' | 'missing signal' | 'bare exit 1' | 'mismatched selective FAIL report'

// As in the scheduler's isolated remote harness, only the synthetic host,
// runner modules and local command adapters stand in for the remote VM.
function produceSnapshot(lane: string, outcome: 'PASS' | FailureScenario) {
  const root = scratch(), home = scratch(), bin = join(root, 'bin'), scripts = join(import.meta.dir, '../scripts')
  const commit = 'a'.repeat(40), manifest = join(root, 'manifest.json'), evidence = join(root, 'evidence')
  mkdirSync(bin)
  mkdirSync(join(home, '.codex'), { mode: 0o700 })
  writeFileSync(join(home, '.codex/config.toml'), `model = "${CODEX_MODEL}"\n`, { mode: 0o600 })
  for (const dir of ['tree', 'kit/base']) {
    mkdirSync(join(root, dir, 'docker'), { recursive: true })
    writeFileSync(join(root, dir, 'docker/install-real-codex.sh'), '# inert fixture\n')
  }
  writeFileSync(join(root, 'tree/docker/Dockerfile.test'), 'FROM fixture-base\n')
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\n[ "$1" = build ]\n', { mode: 0o700 })
  const failed = outcome !== 'PASS'
  const selection = 'test-1 test-41 test-78'
  const verdict = `SELECTIVE (${selection}): ${failed ? failLine : 'PASS'}`
  const reportFailure = outcome === 'mismatched selective FAIL report' ? 'FAIL: codex-bot switch-queued-input-lost' : failLine
  mkdirSync(join(root, 'tree/scripts'))
  writeFileSync(join(root, 'tree/scripts/ci-verdict.ts'), 'export * from ' + JSON.stringify(join(scripts, 'ci-verdict.ts')))
  writeFileSync(join(lane, 'verdict.txt'), verdict + '\n', { mode: 0o600 })
  // The report may consume the original lane. It must already have been copied.
  writeFileSync(join(bin, 'bun'), `#!/bin/sh
    [ "$1" = install ] && exit 0
    [ "$1" = scripts/ci-verdict.ts ] && [ "$2" = report ] && [ -f ../evidence/lane/results.json ] || exit 64
    ${outcome === 'bare exit 1' ? 'exit 1' : ''}
    printf '%s\\n' 'SELECTIVE (not a gate result): ${failed ? reportFailure : 'PASS: ' + selection}'
    exit ${failed ? 1 : 3}
  `, { mode: 0o700 })
  const mount = { source: join(home, '.codex/auth.json'), target: '/run/codex-login/auth.json', readOnly: false }
  const argv = ['docker', 'run', '--detach', '--name', 'shard-1', '--mount', `type=bind,source=${mount.source},target=${mount.target}`,
    '--env', 'CODEX_TEST_MODEL', '--env', 'CODEX_HOST_CONFIG_KEYS', 'sha256:' + 'b'.repeat(64), 'runner.sh']
  writeFileSync(join(lane, 'runner.log'), 'docker run: ' + JSON.stringify(argv) + '\n', { mode: 0o600 })
  writeFileSync(join(lane, 'results.json'), JSON.stringify({
    verdict,
    scripts: [{ script: botScript, shard: 1, result: failed ? 'fail' : 'pass', seconds: 1, failLine: failed ? failLine : null }],
    shards: [{ shard: 1, endedNormally: true, inspection: { mounts: [mount] } }],
    failures: failed ? [{ line: failLine, shard: 1 }] : [], cleanupFailures: [], codexModel: CODEX_MODEL,
  }, null, 2), { mode: 0o600 })
  const child = runInFakeHome({ home, cwd: root, tools: [], pathDirs: [bin], timeoutMs: 3000,
    modulePath: join(scripts, 'sched-lanes/plan.ts'),
    input: { root, lane, scripts, commit, host: CODEX_HOST, model: CODEX_MODEL, outcome,
      generations: [[retainedLabels.initial], [retainedLabels.rotated, splitLabel]] },
    call: `
      const { mock } = await import('bun:test')
      const os = await import('node:os'), fs = await import('node:fs')
      const { root, lane, scripts, commit, host, model } = input
      const { assertNoLeak, fakeToken } = await import(scripts + '/../tests/test-helpers/credentials.ts')
      const codex = await import(scripts + '/codex-login.ts')
      const ci = { ...await import(scripts + '/ci-run.ts'), validateRun: () => ({ ok: true }),
        baseImageNameOf: () => ({ ok: true, name: 'fixture-base' }), createRealRunnerDeps: () => ({}),
        main(_, deps) {
          for (const labels of input.generations) deps.retainCodexSecrets(labels.map(label => fakeToken('', label)))
          if (input.outcome !== 'PASS' && input.outcome !== 'missing signal') deps.onCodexTestFailure?.()
          return 0
        },
        runDirPath: () => lane, parseResults: text => ({ ok: true, value: JSON.parse(text) }) }
      let heavyRuns = 0
      const matrix = { assertCodexJobLog() {}, runMatrix({ output }) {
        heavyRuns++
        if (input.outcome !== 'PASS') throw new Error('heavy job after Test 78 failure')
        fs.mkdirSync(output)
        return true
      } }
      mock.module('node:os', () => ({ ...os, hostname: () => host }))
      mock.module(scripts + '/sched-lanes/plan.ts', () => ({ ...mod, commitModules: async () => ({ ci, codex, matrix }) }))
      const entry = scripts + '/sched-lanes/collab1-remote.ts'
      process.argv = [process.execPath, entry, root, commit, model, 'scripts/ci-run.ts', '20261206t000000z-slcodex1']
      process.umask(0o022)
      const { remoteMain } = await import(entry)
      try { await remoteMain(root, commit, model) } catch (error) {
        assertNoLeak(error)
        throw error
      }
      if (heavyRuns !== (input.outcome === 'PASS' ? 1 : 0)) throw new Error('unexpected heavy job count')
    ` })
  assertNoLeak(child)
  expect(child.observedHomedir).toBe(home)
  expect(child.status).toBe(0)
  expect(child.payloadStdout).toBe('')
  expect(child.stderr).toBe('')
  expect(lstatSync(manifest, { throwIfNoEntry: false })?.isFile()).toBe(true)
  expect(lstatSync(evidence, { throwIfNoEntry: false })?.isDirectory()).toBe(true)
  const scanLog = join(root, 'export-scan.log')
  assertNoLeak({ evidence: writtenFile(evidence), manifest: writtenFile(manifest),
    logs: writtenFile(join(root, 'logs')), scan: existsSync(scanLog) ? writtenFile(scanLog) : undefined })
  expect(lstatSync(evidence).mode & 0o7777).toBe(0o700)
  expect(lstatSync(manifest).mode & 0o7777).toBe(0o600)
  expect(existsSync(manifest + '.tmp')).toBe(false)
  const status = readManifest(root)
  assertNoLeak(status)
  return { manifest: status, evidence, remote: remoteDirectory(commit, '1234567890abcdef') }
}

async function snapshotFixture() {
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
  await expectCredentialSafeRefusal(() => assertExportableEvidence(f.bot), 'credential path refused in evidence')
  const captured = await captureBotFailureEvidence(f.options, {})
  assertNoLeak({ captured, files: writtenFile(f.output) })
  writeFileSync(join(f.shard, scriptLog), fullLog, { mode: 0o600 })
  return f
}

type Snapshot = ReturnType<typeof produceSnapshot>

async function checkLegacyFailure(root: string, { manifest, remote }: Snapshot) {
  const failed = join(root, 'failed'), stale = join(root, 'stale')
  const failure = { ...manifest, outcome: 'FAIL', reportExit: 1, reason: 'Codex runner or report failed' }
  const calls: string[][] = []
  const refused = await collectCollab({ async call(argv) {
    calls.push(argv)
    return { code: 0, text: JSON.stringify({ ...failure, exportHash: null }) }
  } }, remote, failed)
  assertNoLeak({ refused, calls, files: writtenFile(failed) })
  expect(refused).toMatchObject({ outcome: 'FAIL', exportHash: null, reason: 'collab1 setup, runner or evidence failed; inspect locally' })
  expect(existsSync(join(failed, 'collab1/evidence'))).toBe(false)
  expect(calls.some(call => call[0] === 'scp')).toBe(false)
  await expectCredentialSafeRefusal(collectCollab({ async call(argv) {
    calls.push(argv)
    return { code: 0, text: JSON.stringify(failure) }
  } }, remote, stale), 'collab1 export hash missing')
  expect(existsSync(stale)).toBe(false)
  expect(calls.some(call => call[0] === 'scp')).toBe(false)
  assertNoLeak(calls)
}

function receiver({ evidence: remoteEvidence, manifest, remote }: Snapshot, output: string) {
  const calls: string[][] = []
  const transfer = { async call(argv: string[]) {
    calls.push(argv)
    if (argv[0] === 'scp') {
      expect(argv.slice(0, 4)).toEqual(['scp', '-r', '-p', `${CODEX_HOST}:${remote}/evidence`])
      cpSync(remoteEvidence, argv[4], { recursive: true })
      return { code: 0, text: '' }
    }
    return { code: 0, text: JSON.stringify(manifest) }
  } }
  const collect = async () => {
    const result = await collectCollab(transfer, remote, output)
    assertNoLeak({ result, calls, files: writtenFile(output) })
    expect(result).toEqual(manifest)
  }
  return { collect, calls, destination: join(output, 'collab1/evidence') }
}

const certifiedFailure = { outcome: 'FAIL', reason: 'Codex lane test failed', laneExit: 0, reportExit: 1, heavyExit: null }

test.each(['PASS', 'FAIL'] as const)('collab1 transfers the complete certified Test 78 snapshot once on %s', withPrivateLoginHome(async (outcome: 'PASS' | 'FAIL') => {
  const f = await snapshotFixture()
  const snapshot = produceSnapshot(f.runDir, outcome)
  const { manifest, evidence: remoteEvidence } = snapshot
  if (outcome === 'PASS') {
    expect(manifest).toMatchObject({ outcome: 'PASS', laneExit: 0, reportExit: 3, heavyExit: 0 })
    await checkLegacyFailure(f.root, snapshot)
  } else {
    expect(manifest).toMatchObject(certifiedFailure)
    expect(readdirSync(remoteEvidence).sort()).toEqual(['lane', 'logs'])
  }
  expect(lstatSync(join(remoteEvidence, 'lane'), { throwIfNoEntry: false })?.isDirectory()).toBe(true)
  expect(treeDigest(join(remoteEvidence, 'lane'))).toBe(treeDigest(f.runDir))
  expect(manifest.exportHash).toBe(treeDigest(remoteEvidence))
  expect(readFileSync(join(remoteEvidence, 'lane/shard-1', scriptLog), 'utf8')).toBe(fullLog)
  assertExportableEvidence(remoteEvidence)
  const output = join(f.root, 'collected')
  const { collect, calls, destination } = receiver(snapshot, output)
  await collect()
  expect(calls.filter(call => call[0] === 'scp')).toHaveLength(1)
  await collect()
  expect(calls.filter(call => call[0] === 'scp')).toHaveLength(1)
  expect(lstatSync(destination).mode & 0o7777).toBe(0o700)
  expect(lstatSync(join(destination, 'lane/shard-1', scriptLog)).mode & 0o7777).toBe(0o600)
  expect(manifest.exportHash).toBe(treeDigest(destination))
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
  expect(Object.keys(retained).length).toBeLessThanOrEqual(BOT_FAILURE_MAX_FILES)
  const sizes = Object.values(retained).map(text => Buffer.byteLength(text))
  expect(Math.max(...sizes)).toBeLessThanOrEqual(BOT_FAILURE_FILE_BYTES)
  expect(sizes.reduce((total, size) => total + size, 0)).toBeLessThanOrEqual(BOT_FAILURE_TOTAL_BYTES)
  if (outcome === 'FAIL') {
    const repo = join(import.meta.dir, '..'), modules = await commitModules(repo)
    const plan = makePlan(repo, modules, { commit: manifest.commit, latest: '2.1.999', parts: ['codex'],
      model: 'fixture/model', aiModel: 'fixture/ai', baseUrl: 'https://example.invalid' })
    const merged = await readCollabEvidence(output, plan, modules, repo)
    assertNoLeak({ merged, files: writtenFile(output) })
    expect(merged.manifest).toEqual(manifest)
    expect(merged.problems).toEqual(['collab1 runner/report failed or not run'])
    expect(merged.native).toBeUndefined()
    expect(merged.results).toEqual([])
    expect(manifest.exportHash).toBe(treeDigest(destination))
  }
}))

async function expectWithheld(f: ReturnType<typeof setup>, outcome: FailureScenario) {
  const snapshot = produceSnapshot(f.runDir, outcome)
  const { collect, calls, destination } = receiver(snapshot, join(f.root, 'collected'))
  await collect()
  expect(calls.filter(call => call[0] === 'scp')).toHaveLength(0)
  expect(existsSync(destination)).toBe(false)
  const reported = outcome === 'bare exit 1' || outcome === 'mismatched selective FAIL report'
  expect(snapshot.manifest).toMatchObject({ outcome: 'FAIL', exportHash: null, laneExit: 0, reportExit: reported ? 1 : null, heavyExit: null,
    reason: 'Codex evidence withheld. Check the runner and run codex login --device-auth on the host if refresh is uncertain.' })
  expect(readdirSync(snapshot.evidence)).toEqual(reported ? ['lane'] : [])
}

const withholdingCases = ['missing signal', 'contaminated snapshot', 'bare exit 1', 'mismatched selective FAIL report'] as const
test.each([...withholdingCases])('collab1 withholds failed Test 78 evidence for %s',
  withPrivateLoginHome(async (kind: typeof withholdingCases[number]) => {
    const f = await snapshotFixture()
    // A blanket refusal of failed lanes must not satisfy any safety check.
    const clean = produceSnapshot(f.runDir, 'FAIL')
    if (kind === 'contaminated snapshot') writeFileSync(join(f.options.directory, 'server.log'), fakeToken('', retainedLabels.rotated))
    await expectWithheld(f, kind === 'contaminated snapshot' ? 'FAIL' : kind)
    expect(clean.manifest).toMatchObject(certifiedFailure)
    expect(clean.manifest.exportHash).toBe(treeDigest(clean.evidence))
  }))

function encodeValue(value: string, unicode = false) {
  return [...value].map(c => {
    const hex = c.charCodeAt(0).toString(16)
    return unicode ? '\\u' + hex.padStart(4, '0') : '%' + hex
  }).join('')
}

test.each(['one encoded name', 'literal components', 'separately encoded components'])(
  'collab1 refuses a rotated value spanning a slash in %s', withPrivateLoginHome(async (kind: string) => {
    const f = await snapshotFixture()
    const value = fakeToken('', splitLabel)
    const names = kind === 'one encoded name' ? [encodeValue(value)]
      : value.split('/').map(part => kind === 'literal components' ? part : encodeValue(part))
    expect(names.length).toBe(kind === 'one encoded name' ? 1 : 2)
    if (names.length === 2) mkdirSync(join(f.options.directory, names[0]!), { mode: 0o700 })
    writeFileSync(join(f.options.directory, ...names), 'ordinary', { mode: 0o600 })
    await expectWithheld(f, 'FAIL')
  }))

for (const [generation, label] of Object.entries(retainedLabels)) {
  test.each(['filename', 'log', 'JSON-escaped log'])('collab1 refuses the encoded ' + generation + ' value in a %s',
    withPrivateLoginHome(async (kind: string) => {
      const f = await snapshotFixture()
      const encoded = encodeValue(fakeToken('', label), kind === 'JSON-escaped log')
      if (kind === 'filename') writeFileSync(join(f.options.directory, encoded), 'ordinary')
      else writeFileSync(join(f.shard, scriptLog), fullLog + encoded + '\n')
      await expectWithheld(f, 'FAIL')
    }))
}


/** Execute producer closures, never the guarded native entrypoint. */
describe('Test 78 standard failure event before a failed login handoff', () => {
  const source = readFileSync(join(fixtures, 'codex-bot-assertions.ts'), 'utf8')
  const sf = ts.createSourceFile('bot.ts', source, ts.ScriptTarget.Latest, true)
  const declaration = (name: string) => sf.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name)!.getText(sf)
  const variable = (name: string) => {
    let value = ''
    const visit = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && n.name.getText(sf) === name) value = `const ${n.getText(sf)}`
      ts.forEachChild(n, visit)
    }
    visit(sf); expect(value).not.toBe(''); return value
  }
  const evaluate = (text: string, deps: Record<string, unknown>) => new Function('deps',
    `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(text)} }`)(deps)
  function project(lines: string[], known = new Set<string>()) {
    // This is ap's ordinary post-merge path; there is no fixture validator.
    const { codexFailureSnapshotLine } = require(join(import.meta.dir, '../scripts/codex-auth-evidence.ts'))
    return codexFailureSnapshotLine('test-78-fmk-real-codex-bot.sh', known,
      (pattern: RegExp, accept: (line: string) => boolean) => lines.filter(line => pattern.test(line)).every(accept))
  }
  const row = failureSnapshot.projectCodexRowSummary({ state: 'working', instance_id: 'own', agent: 'codex',
    cwd: '/private/work', relay_mode: 'on', labels: { tag_prompt: '1' }, session_id: LEAK_SENTINEL, jsonl_path: LEAK_SENTINEL }, 'own', '/private/work')
  function producer(facts: any = { row: null, rollout: null }, fail = '', reasons?: string | (() => string), scanner?: ReturnType<typeof createCodexScan>) {
    const lines: string[] = [], order: string[] = []
    const token = fakeToken(BOT_TOKEN_PREFIX, 'closed-bot-snapshot'), scan = scanner ?? createCodexScan()
    scan.collect({ json: { access_token: token } } as any)
    const report = evaluate(`let failureReported = false; ${declaration('botFailureMode')}; ${variable('reportFailure')}; return reportFailure`, {
      snapshot: failureSnapshot, captureProof: proof, paths: { root: '/private' }, join,
      read: () => { if (reasons !== undefined) return Buffer.from(typeof reasons === 'function' ? reasons() : reasons); throw Object.assign(new Error(), { code: 'ENOENT' }) }, facts: typeof facts === 'function' ? facts : () => facts, diagnostics: { emitCodexFailureSnapshot, emitCodexScanProbe }, scan,
      console: { log: (line: string) => { lines.push(line); order.push('snapshot') } },
    })
    const error = new Error(token)
    const step = (name: string) => { order.push(name); if (fail === name || (fail === 'delivery-strict' && name === 'ready')) throw error }
    const owner = evaluate(`${declaration('createBotOwner')}; return createBotOwner`, {})({
      absent: () => step('absent'), activate: async () => step('activate'), beforeSpawn: async () => step('before-spawn'),
      afterSpawn: async () => step('after-spawn'), observe: async (op: string) => step(op),
      finish: async () => step('finish'),
    }, 'own', 'authority', () => step('publish'), async () => {}, report)
    return { lines, order, report, owner, error, scan, check: () => assertNoLeak({ lines, order }) }
  }
  test.each(['inactive', 'closed', 'authority', 'stopped-selector', 'lifecycle', 'lifecycle-rpc', 'other', 'unknown-op'])(
    'd1 r2 owner failure line names the actual %s site and closed operation', async fault => {
      const p = producer(), token = fakeToken('', 'owner-operation')
      const request = evaluate(`${variable('requestWithFailureSnapshot')}; return requestWithFailureSnapshot`, {
        requestCodexLogin: async () => {}, reportFailure: p.report, snapshot: failureSnapshot,
      })
      const lifecycle = { absent() {}, async activate() {}, async beforeSpawn() {}, async afterSpawn() {}, async finish() {},
        async observe() {
          if (fault === 'lifecycle-rpc') await request('/tmp', 'fail', '/private')
          if (['lifecycle', 'lifecycle-rpc', 'unknown-op'].includes(fault)) throw new Error(token)
        } }
      const owner = evaluate(`${declaration('createBotOwner')}; return createBotOwner`, {})(
        lifecycle, 'own', 'authority', () => {}, async () => {}, p.report, request.origin)
      await owner('prepare', [])
      let op = 'helper-mark', args: string[] = ['start']
      if (fault !== 'inactive') {
        await owner('watch-launch', [])
        if (fault !== 'other') await owner('launched', [])
        if (fault === 'closed') { await owner('finish', ['authority']); op = 'ready'; args = [] }
        if (fault === 'authority' || fault === 'other') { op = 'finish'; args = fault === 'authority' ? [token] : ['authority'] }
        if (fault === 'stopped-selector') { await owner('server-stopped', ['authority']); op = 'selector'; args = [] }
        if (['lifecycle', 'lifecycle-rpc', 'unknown-op'].includes(fault)) { op = fault === 'unknown-op' ? token : 'ready'; args = [] }
      }
      let rejected = false
      try { await owner(op, args) } catch (error) {
        rejected = true
        if (!['lifecycle', 'lifecycle-rpc', 'unknown-op'].includes(fault)) expect((error as Error).message).toBe('private-evidence-required')
      }
      expect(rejected).toBe(true)
      await request('/tmp', 'fail', '/private')
      const site = fault === 'lifecycle-rpc' || fault === 'unknown-op' ? 'lifecycle' : fault
      const expectedOp = fault === 'unknown-op' ? 'unknown' : op
      expect(project(p.lines)).toContain(`origin=owner-handler-${site}`)
      expect(project(p.lines)).toContain(`ownerOp=${expectedOp}`)
      expect(p.lines.some(line => JSON.parse(line.slice('real-agent-failure-evidence: '.length)).snapshot?.ownerOp === expectedOp)).toBe(true)
      p.check(); assertNoLeak({ output: project(p.lines), lines: p.lines })
    })
  test.each([
    ['start', 'start'], ['delivery-strict', 'deliver'], ['instructions-own', 'recover'],
    ['restart-clean', 'recover'], ['mcp-recovery', 'recover'], ['switch-codex', 'recover'], ['routing', 'observe'], ['n3', 'gate'],
  ])('the %s failure reaches ap as %s, once before abort', async (phase, mode) => {
    const p = producer({ phase, row, rollout: { size: 128, incomplete: false, recordCount: 2, lastRecordKind: 'message', lastRecordOffset: 64 } })
    await p.owner('prepare', []); await p.owner('watch-launch', []); await p.owner('launched', [])
    await p.owner('failure-snapshot', [phase]); await p.owner('failure-snapshot', ['gate'])
    await p.owner('abort', ['authority'])
    expect(p.lines).toHaveLength(1)
    expect(p.order.slice(-3)).toEqual(['snapshot', 'finish', 'publish'])
    expect(project(p.lines)).toBe(`codex-failure-snapshot: test-78 mode=${mode} reason=unclassified-harness-error errorClass=other state=working lastRecordKind=message recordCount=2 leg=none botReason=none origin=none captureCount=none ownerOp=none outputCount=none expectedOutputCount=none outputBreakdown=none retentionFailureClass=none scanRefusal=none scanArtifact=none scanField=none scanLength=none scanLine=none scanProbe=none headerAccount=absent headerUser=absent scanMatchCount=0 scanMatchSet=none`)
    const event = JSON.parse(p.lines[0]!.slice('real-agent-failure-evidence: '.length))
    expect(Object.keys(event).sort()).toEqual(['agent', 'event', 'scenario', 'snapshot', 'trial'])
    expect(event.snapshot.row).toEqual(row); expect(p.lines[0]).not.toContain('/private')
    p.check()
  })
  test.each(['unknown-leg', 'token-leg', 'unknown-reason', 'token-reason'])('the actual producer refuses %s without a replacement label', async kind => {
    const token = fakeToken(BOT_TOKEN_PREFIX, 'first-bot-failure')
    const leg = kind === 'unknown-leg' ? 'unreviewed-leg' : kind === 'token-leg' ? token : 'delivery-strict'
    const reason = kind === 'unknown-reason' ? 'unreviewed-reason' : kind === 'token-reason' ? token : 'reaction-binding-invalid'
    const p = producer(undefined, '', reason + '\n')
    await p.owner('failure-snapshot', [leg, 'leg'])
    await p.owner('failure-snapshot', ['tools', 'leg'])
    expect(p.lines).toEqual([]); expect(project(p.lines)).toBe('codex-failure-snapshot: test-78 missing'); p.check()
  })
  test.each(['current', 'exit', 'absent', 'unsafe'])('the real pre-check cache uses the %s shell frame, never a cleanup phase or argv', kind => {
    const cached: any = { row: null, rollout: null }
    const env = { BOT_FAILURE_PHASE: 'delivery-strict', ...(kind === 'absent' ? {} : {
      BOT_DIAGNOSTIC_LEG: kind === 'current' ? 'delivery-strict' : kind === 'exit' ? 'exit' : fakeToken(BOT_TOKEN_PREFIX, 'cached-leg'),
    }) }
    const cache = source.match(/^  if \(command !== 'serve-login'\) rememberFacts\([^\n]+/m)![0]
    evaluate(cache, { command: 'reply', rememberFacts: (patch: object) => Object.assign(cached, patch), process: { env, argv: ['tools'] } })
    const p = producer(cached, '', 'reaction-binding-invalid\n')
    p.report('lifecycle', 'bridge-fail', 'lifecycle-reject')
    if (kind === 'unsafe') { expect(p.lines).toEqual([]); expect(project(p.lines)).toEndWith('missing') }
    else expect(project(p.lines)).toContain(kind === 'current' ? 'leg=delivery-strict botReason=reaction-binding-invalid' : 'leg=none botReason=none')
    p.check()
  })
  test.each([
    { name: 'resolved poll before real failure', expected: 'reaction-binding-invalid', entries: [
      { poll: '101-1', reason: 'native-not-idle' }, { poll: '101-1', reason: null }, { poll: undefined, reason: 'reaction-binding-invalid' },
    ] },
    { name: 'one poll clears without clearing another', expected: 'reaction-binding-invalid', entries: [
      { poll: '101-1', reason: 'reaction-binding-invalid' }, { poll: '202-1', reason: 'native-not-idle' }, { poll: '202-1', reason: null },
    ] },
    { name: 'older poll resolves after another fails', expected: 'reaction-binding-invalid', entries: [
      { poll: '101-1', reason: 'native-not-idle' }, { poll: '202-1', reason: 'reaction-binding-invalid' }, { poll: '101-1', reason: null },
    ] },
    { name: 'sticky one-shot keeps shared resolver priority', expected: 'stale-tool-prompt:reply', entries: [
      { poll: undefined, reason: 'stale-tool-prompt:reply' }, { poll: '101-1', reason: 'native-not-idle' },
      { poll: '101-1', reason: null }, { poll: undefined, reason: 'reaction-binding-invalid' },
    ] },
  ])('repair ry1 journal resolution: $name survives a later cleanup cascade', async ({ entries, expected }) => {
    const root = scratch(), file = join(root, 'bot-reasons-delivery-strict.log')
    for (const entry of entries) recordBotAssertion(root, 'delivery-strict', entry.reason, entry.poll)
    const p = producer({ phase: 'delivery-strict', row: null, rollout: null }, '', () => readFileSync(file, 'utf8'))
    await p.owner('failure-snapshot', ['delivery-strict', 'leg'])
    expect(project(p.lines)).toContain(`leg=delivery-strict botReason=${expected} origin=none`)
    recordBotAssertion(root, 'delivery-strict', 'completion-chain-invalid')
    recordBotAssertion(root, 'tools', 'usage-missing')
    await p.owner('failure-snapshot', ['tools', 'leg'])
    p.report('finish', 'bridge-fail', 'owner-handler-publication')
    expect(p.lines).toHaveLength(2)
    expect(p.lines.map(line => JSON.parse(line.slice('real-agent-failure-evidence: '.length)).snapshot.botReason)).toEqual([expected, expected])
    expect(project(p.lines)).toContain(`leg=delivery-strict botReason=${expected} origin=owner-handler-publication`)
    expect(project(p.lines)).not.toContain('101-1'); expect(project(p.lines)).not.toContain('202-1')
    p.check()
  })
  test.each(['unknown', 'token'])('repair ry1 refuses a resolved raw %s reason before shared normalization', async kind => {
    const root = scratch(), file = join(root, 'bot-reasons-delivery-strict.log')
    const value = kind === 'unknown' ? 'unreviewed-reason' : fakeToken(BOT_TOKEN_PREFIX, 'resolved-raw-reason')
    // The real recorder never emits an unknown value; plant malformed input at the private read boundary.
    writeFileSync(file, `101-1\t${value}\n101-1\tok\nreaction-binding-invalid\n`, { mode: 0o600 })
    const p = producer(undefined, '', () => readFileSync(file, 'utf8'))
    await p.owner('failure-snapshot', ['delivery-strict', 'leg'])
    p.report('finish', 'bridge-fail', 'owner-handler-publication')
    expect(p.lines).toEqual([]); expect(project(p.lines)).toEndWith('missing'); p.check()
  })
  test('abort without a prior snapshot reports the saved scenario phase before finish', async () => {
    const p = producer({ phase: 'delivery-strict', row, rollout: null })
    await p.owner('prepare', []); await p.owner('watch-launch', []); await p.owner('launched', [])
    await p.owner('abort', ['authority'])
    expect(p.order.slice(-3)).toEqual(['snapshot', 'finish', 'publish'])
    expect(p.lines).toHaveLength(1); expect(project(p.lines)).toContain('mode=deliver '); p.check()
  })
  test.each(['absent', 'activate', 'before-spawn', 'after-spawn', 'finish', 'publish', 'delivery-strict'])('owner %s rejection emits before its caller can reject login', async fail => {
    const p = producer(undefined, fail)
    let error: unknown
    try {
      await p.owner('prepare', []); await p.owner('watch-launch', []); await p.owner('launched', [])
      if (fail === 'delivery-strict') await p.owner('ready', ['delivery-strict'])
      else await p.owner('finish', ['authority'])
    } catch (e) { error = e; p.order.push('reject') }
    expect(error).toBe(p.error); expect(p.lines).toHaveLength(1)
    const mode = ['finish', 'publish'].includes(fail) ? 'gate' : fail === 'delivery-strict' ? 'deliver' : 'start'
    expect(project(p.lines)).toContain(`mode=${mode} `)
    expect(p.order.slice(-2)).toEqual(['snapshot', 'reject']); p.check()
  })
  test.each(['mount', 'preparation', 'activation', 'observation', 'spawn', 'finish', 'lost-ack'])('repair R1 real Test 78 lifecycle/controller %s reports before bridge failure and keeps richer output refused', async stage => {
    const root = scratch(), home = join(root, 'private'), dir = join(root, 'state'), mount = join(root, 'mount'), auth = join(home, 'auth.json')
    mkdirSync(home, { mode: 0o700 }); mkdirSync(dir, { mode: 0o700 })
    const grants = syntheticGrants('original'), projection = encodeCodexHostConfigKeys([['model']])
    writeFileSync(mount, JSON.stringify(grants.original), { mode: 0o600 })
    const p = producer({ phase: stage === 'observation' ? 'delivery-strict' : ['finish', 'lost-ack'].includes(stage) ? 'n3' : 'start', row: null, rollout: null })
    const scan = p.scan; scan.collect(readCodexLogin(mount))
    const control = createLoginControl({ uid: process.getuid!(), initial: readCodexLogin(mount), host: () => readCodexLogin(mount), unlock() {} })
    const tracker = trackCodexConsumers({ ...control, model: 'gpt-6.1-sol', source: mount, hostConfigKeys: projection }, 'test-78-fmk-real-codex-bot.sh', 0)
    const bridge = tracker.control.start({ mount, home: dir => ({ dir, close() {} }), _fsType: () => TMPFS_MAGIC })
    const requestCodexLogin: BridgeRequest = async (_base, op, path, stopped, stamp) => {
      p.order.push(op)
      if (op === 'activate' && stage === 'activation') writeFileSync(join(home, '.cscb-consumer'), 'wrong-consumer', { mode: 0o600 })
      if (op === 'fail') control.fail()
      else if (op === 'observe') bridge.observe(path, stamp)
      else if (op === 'finish') {
        bridge.finish(path, stopped!)
        if (stage === 'lost-ack') throw new Error(fakeToken(BOT_TOKEN_PREFIX, 'lost-ack'))
      } else if (op === 'activate') bridge.activate(path)
      else throw new Error('unexpected bridge operation')
    }
    const requestWithFailureSnapshot = evaluate(`${variable('requestWithFailureSnapshot')}; return requestWithFailureSnapshot`, { requestCodexLogin, reportFailure: p.report, snapshot: failureSnapshot })
    const observeWithFailureSnapshot = evaluate(`${variable('observeWithFailureSnapshot')}; return observeWithFailureSnapshot`, { observeCodexLogin: (base: string, path: string, request: BridgeRequest) => observeBridgeLogin(base, path, request, mount), requestWithFailureSnapshot })
    if (stage === 'mount') {
      writeFileSync(mount, fakeToken(BOT_TOKEN_PREFIX, 'corrupt-mount'), { mode: 0o600 })
      const initial = source.match(/^    try \{ scan.collect\(await observeWithFailureSnapshot[\s\S]*?^    \}/m)![0]
      const proc = { exitCode: 0 }, errors: string[] = []
      await evaluate(`return (async () => { ${initial} })()`, {
        scan, observeWithFailureSnapshot, guard: { CODEX_AUTH_MOUNT: CODEX_LOGIN_TARGET }, reportFailure: p.report,
        captureProof: proof, process: proc, console: { error: (line: string) => errors.push(line) },
      })
      expect(proc.exitCode).toBe(1); expect(p.lines).toHaveLength(1); expect(project(p.lines)).toContain('mode=start ')
      expect(p.order.indexOf('snapshot')).toBeLessThan(p.order.indexOf('fail'))
      expect(() => scan.check('late richer output')).toThrow('scratch Codex auth/config lifecycle contract failed')
      expect(errors).toEqual(['FAIL: codex-bot login-mount-required']); assertNoLeak(errors); p.check(); return
    }
    const lifecycle = evaluate(`${variable('lifecycle')}; return lifecycle`, {
      paths: { root }, home, dir, scan, requestWithFailureSnapshot, instance: 'cscb_codex78',
      observeWithFailureSnapshot,
      guard: { createScratchCodexLifecycle: (options: Parameters<typeof createScratchCodexLifecycle>[0]) => createScratchCodexLifecycle({ ...options, _fsType: () => TMPFS_MAGIC }) },
      process: { env: { CODEX_HOST_CONFIG_KEYS: projection } }, checkCodexScratchConfigKeys, checks: [],
    }) as ReturnType<typeof createScratchCodexLifecycle>
    let rich = 0
    const owner = evaluate(`${declaration('createBotOwner')}; return createBotOwner`, {})(lifecycle, 'cscb_codex78', 'authority', () => { rich++ }, async () => {}, p.report)
    if (stage === 'preparation') rmSync(home, { recursive: true })
    let rejected = false
    try {
      await owner('prepare', []); await owner('watch-launch', [])
      if (stage === 'observation') { writeFileSync(auth, '{', { mode: 0o600 }); await owner('ready', ['delivery-strict']) }
      if (stage === 'spawn') writeFileSync(join(home, 'config.toml'), 'unreviewed_key = true\n', { mode: 0o600 })
      await owner('launched', [])
      if (stage === 'lost-ack') { await owner('server-stopped', ['authority']); await owner('terminal', []) }
      await owner('finish', ['authority'])
    } catch { rejected = true }
    expect(rejected).toBe(true)
    // absent() rejects synchronously; its owner catch must precede reject().
    try { await lifecycle.reject() } catch { /* sticky real lifecycle refusal */ }
    expect(p.lines).toHaveLength(stage === 'preparation' ? 2 : 1)
    const mode = stage === 'observation' ? 'deliver' : ['finish', 'lost-ack'].includes(stage) ? 'gate' : 'start'
    expect(project(p.lines)).toContain(`mode=${mode} `)
    expect(p.order.indexOf('snapshot')).toBeLessThan(p.order.indexOf('fail'))
    expect(p.order.filter(x => x === 'fail')).toHaveLength(stage === 'observation' ? 2 : 1); expect(rich).toBe(0)
    expect(() => scan.check('otherwise safe richer output')).toThrow('scratch Codex auth/config lifecycle contract failed')
    try { await owner('finish', ['authority']) } catch { /* must not publish after rejection */ }
    expect(rich).toBe(0); expect(p.lines).toHaveLength(stage === 'preparation' ? 2 : 1); p.check()
  })
  test.each(['failure-snapshot', 'leg'])('the contained %s dispatch reaches the owner when local fixture checks would fail', async command => {
    const p = producer(), request = source.slice(source.indexOf('  const command = process.argv[2]'), source.indexOf('  if (!state ||'))
      .replace("await import('../../real-agent/bot-failure-evidence.ts')", 'transport')
    await evaluate(`return (async () => { ${request} })()`, {
      paths: { root: '/private', home: '/private/home' }, join,
      process: { argv: ['bun', 'bot', command, command === 'leg' ? 'tools' : 'delivery-strict', '1'], env: { BOT_FAILURE_PHASE: 'delivery-strict' } },
      transport: { botLoginRequest: async (_root: string, op: string, args: string[]) => p.owner(op, args) },
    })
    expect(project(p.lines)).toContain('mode=deliver '); expect(p.lines).toHaveLength(1); p.check()
  })
  test('the actual AD and rollout readers cache only closed facts for the owner', async () => {
    const { CODEX_PROFILE } = await import('../src/agent-profiles.ts')
    const facts: any = { row: null, rollout: null }, raw = { state: 'working', instance_id: 'own', agent: 'codex', cwd: '/private/work',
      labels: { tag_prompt: '1' }, relay_mode: 'on', session_id: 'own-session', jsonl_path: LEAK_SENTINEL, notes: LEAK_SENTINEL }
    const known = (patch: object) => Object.assign(facts, patch)
    const readRow = evaluate(`${variable('row')}; return row`, { observeAd: async () => raw, instance: 'own', work: '/private/work',
      rememberFacts: known, snapshot: failureSnapshot, proof })
    await readRow()
    const bytes = Buffer.from(jsonLines([sessionHeader, response({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: LEAK_SENTINEL }] })]))
    const readNative = evaluate(`${variable('readNative')}; return readNative`, {
      proof, parse: CODEX_PROFILE.deliveryTranscript.parseRecord, rememberFacts: known, snapshot: failureSnapshot,
    })
    readNative({ bytes, session: 'own-session', path: '/private/rollout' })
    expect(facts.row).toEqual(row)
    expect(facts.rollout).toEqual({ size: bytes.length, incomplete: false, recordCount: 2, lastRecordKind: 'message', lastRecordOffset: Buffer.byteLength(jsonLines([sessionHeader])) })
    const p = producer(facts); p.report('deliver')
    expect(project(p.lines)).toContain('state=working lastRecordKind=message recordCount=2')
    assertNoLeak(facts); p.check()
  })
  test('a successful finish publishes the existing evidence with no failure event', async () => {
    const p = producer()
    await p.owner('prepare', []); await p.owner('watch-launch', []); await p.owner('launched', []); await p.owner('finish', ['authority'])
    expect(p.lines).toEqual([]); expect(p.order.slice(-2)).toEqual(['finish', 'publish']); p.check()
  })
  test.each(['malformed-request', 'listen-error', 'ready-write', 'timeout', 'error', 'oversize'])('repair R2/R3 socket %s reports first and settles every owned resource once', async kind => {
    const p = producer(), events: Record<string, (...args: any[]) => void> = {}
    const owned: { callbacks: typeof events; timeout(): void; destroyed: boolean }[] = []
    let connect!: (socket: any) => void, ready!: () => void, closes = 0, rejections = 0, acknowledgements = 0
    const server = { close() { closes++; p.order.push('close') }, on(name: string, cb: any) { events[name] = cb }, listen(_path: string, cb: any) { ready = cb } }
    const proc = { exitCode: 0 }
    evaluate(`${declaration('serveBotLogin')}; serveBotLogin('/private', async () => {}, refuse, report)`, {
      createServer: (_opts: any, cb: any) => { connect = cb; return server }, join,
      refuse: async () => { rejections++; p.order.push('reject'); throw new Error() },
      writeFileSync: () => { throw new Error(LEAK_SENTINEL) }, process: proc, console: { log() {} }, order: p.order, report: p.report,
    })
    for (let i = 0; i < 2; i++) {
      const peer = { callbacks: {} as typeof events, timeout: () => {}, destroyed: false }
      connect({ setTimeout(_ms: number, cb: () => void) { peer.timeout = cb }, destroy() { peer.destroyed = true; p.order.push('destroy') },
        on(name: string, cb: any) { peer.callbacks[name] = cb }, end() { acknowledgements++ } })
      owned.push(peer)
    }
    const first = owned[0]!
    if (kind === 'listen-error') events.error!(new Error(fakeToken(BOT_TOKEN_PREFIX)))
    else if (kind === 'ready-write') ready()
    else if (kind === 'timeout') first.timeout()
    else if (kind === 'error') first.callbacks.error!(new Error(fakeToken(BOT_TOKEN_PREFIX)))
    else if (kind === 'oversize') first.callbacks.data!(Buffer.from('x'.repeat(4097)))
    else { first.callbacks.data!(Buffer.from(LEAK_SENTINEL)); first.callbacks.end!() }
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(p.lines).toHaveLength(1); expect(project(p.lines)).toContain('mode=')
    // Cross-path cascades must not replace the first mode, reject twice or ack.
    first.timeout(); first.callbacks.error!(new Error()); first.callbacks.data!(Buffer.from('x'.repeat(4097))); first.callbacks.end!(); events.error!(new Error())
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(proc.exitCode).toBe(1); expect(closes).toBe(1); expect(rejections).toBe(1); expect(acknowledgements).toBe(0)
    expect(owned.every(peer => peer.destroyed)).toBe(true)
    expect(p.order).toEqual(['snapshot', 'close', 'reject', 'destroy', 'destroy'])
    expect(p.lines).toHaveLength(1)
    expect(project(p.lines)).toContain(`mode=${['listen-error', 'ready-write'].includes(kind) ? 'start' : 'observe'} `); p.check()
  })
  test('repair R3 ready-write failure closes a real listener so it cannot keep the owner alive', async () => {
    const p = producer(), proc = { exitCode: 0 }, root = scratch()
    let server!: ReturnType<typeof createNetServer>, deadline: ReturnType<typeof setTimeout> | undefined
    const closed = new Promise<boolean>(resolve => {
      evaluate(`${declaration('serveBotLogin')}; serveBotLogin(root, async () => {}, async () => { order.push('reject'); throw new Error() }, report)`, {
        createServer: (...args: Parameters<typeof createNetServer>) => { server = createNetServer(...args); server.once('close', () => resolve(true)); return server },
        root, join, writeFileSync: () => { throw new Error(LEAK_SENTINEL) }, process: proc, console: { log() {} }, order: p.order, report: p.report,
      })
    })
    try {
      const settled = await Promise.race([closed, new Promise<boolean>(resolve => { deadline = setTimeout(() => resolve(false), 1000) })])
      expect(settled).toBe(true); expect(server.listening).toBe(false); expect(server.address()).toBeNull()
      expect(proc.exitCode).toBe(1); expect(project(p.lines)).toContain('mode=start '); expect(p.order).toEqual(['snapshot', 'reject']); p.check()
    } finally { clearTimeout(deadline); server.close() }
  })
  test.each(['missing', 'corrupt', 'symlink', 'dangling', 'hardlink', 'directory', 'unreadable', 'read-disappeared'])('repair R4 actual facts accessor distinguishes %s from initial absence', kind => {
    const root = scratch(), factsFile = join(root, 'facts.json'), clean = JSON.stringify({ row: null, rollout: null })
    if (kind !== 'missing') {
      if (kind === 'directory') mkdirSync(factsFile, { mode: 0o700 })
      else if (kind === 'dangling') symlinkSync(join(root, 'absent'), factsFile)
      else if (kind === 'symlink') {
        const outside = join(scratch(), 'target'); writeFileSync(outside, clean, { mode: 0o600 }); symlinkSync(outside, factsFile)
      } else {
        writeFileSync(factsFile, kind === 'corrupt' ? fakeToken(BOT_TOKEN_PREFIX, 'corrupt-facts') : clean, { mode: 0o600 })
        if (kind === 'hardlink') linkSync(factsFile, join(root, 'alias'))
      }
    }
    const facts = evaluate(`${variable('read')}; ${variable('json')}; ${variable('facts')}; return facts`, {
      factsFile, paths: { root }, guard: { under }, lstatSync, realpathSync,
      readFileSync: (path: string) => {
        if (['unreadable', 'read-disappeared'].includes(kind)) throw Object.assign(new Error(LEAK_SENTINEL), { code: kind === 'unreadable' ? 'EACCES' : 'ENOENT' })
        return readFileSync(path)
      },
    })
    const p = producer(facts); p.report('start')
    if (kind === 'missing') {
      expect(p.lines).toHaveLength(1); expect(project(p.lines)).toContain('mode=start ')
    } else {
      expect(p.lines).toEqual([])
      rmSync(factsFile, { recursive: true, force: true }); writeFileSync(factsFile, clean, { mode: 0o600 })
      p.report('gate')
      expect(p.lines).toEqual([]); expect(project(p.lines)).toBe('codex-failure-snapshot: test-78 missing')
    }
    p.check()
  })
  test('the guarded owner startup catch publishes a closed start event', async () => {
    const lines: string[] = [], stderr: string[] = [], proc = { argv: ['bun', 'bot', 'serve-login'], exitCode: 0 }
    const body = source.match(/if \(import.meta.main\) \(process.argv\[2\] === 'selector-helper' \? selectGoalHelper\(\) : main\(\)\).catch\(async error => \{([\s\S]*)\}\)\s*$/)![1]!
      .replace("await import('./codex-bot-records.ts')", 'proof')
      .replace("await import('../../real-agent/ai-failure-diagnostics.ts')", 'diagnostics')
    await evaluate(`return (async () => { ${body} })()`, {
      proof, diagnostics: { emitCodexFailureSnapshot: (scope: string, value: unknown) => emitCodexFailureSnapshot(scope, value, line => lines.push(line)) },
      error: new Error(fakeToken(BOT_TOKEN_PREFIX, 'bot-startup')), existsSync: () => true, process: proc,
      console: { error: (line: string) => stderr.push(line) },
    })
    expect(proc.exitCode).toBe(1); expect(project(lines)).toContain('mode=start ')
    expect(JSON.parse(lines[0]!.slice('real-agent-failure-evidence: '.length)).snapshot).toMatchObject({ row: null, rollout: null })
    assertNoLeak({ lines, stderr })
  })
  test.each(['row', 'rollout', 'extra'])('secret-bearing %s facts produce no event, even on repeated abort', async field => {
    const token = fakeToken(BOT_TOKEN_PREFIX, 'bot-facts'), facts: any = { row, rollout: null }
    if (field === 'row') facts.row = { ...row, state: token }
    if (field === 'rollout') facts.rollout = { size: 1, incomplete: false, recordCount: 1, lastRecordKind: token, lastRecordOffset: 0 }
    if (field === 'extra') facts.row = { ...row, extra: token }
    const p = producer(facts)
    p.report('deliver'); p.report('gate')
    expect(p.lines).toEqual([]); expect(project(p.lines)).toBe('codex-failure-snapshot: test-78 missing'); p.check()
  })
  test('the in-container credential detector refuses a known credential even in a valid closed field', () => {
    const prior = process.env.CSCB_SNAPSHOT_TEST_SECRET
    process.env.CSCB_SNAPSHOT_TEST_SECRET = 'working'
    try { const p = producer({ row, rollout: null }); p.report('deliver'); expect(p.lines).toEqual([]); p.check() }
    finally { if (prior === undefined) delete process.env.CSCB_SNAPSHOT_TEST_SECRET; else process.env.CSCB_SNAPSHOT_TEST_SECRET = prior }
  })
  test.each(['start', 'delivery-strict', 'restart-clean', 'n3'])('the real shell failure hook dispatches %s before retention and abort', phase => {
    const child = spawnSync('bash', ['-c', `set -euo pipefail
${shell.match(/^bot_failure_exit\(\) \{[\s\S]*?^\}/m)![0]}
BOT_FAILURE_PHASE="$1"
bot_assert() { printf '%s %s\\n' "$1" "$2"; }
bot_retain_evidence() { echo retain; return 7; }
bot_failure_exit || :
echo abort
`, 'snapshot-hook', phase], { env: hostSafeChildEnv(scratch(), { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
    expect(child.status).toBe(0); expect(child.stderr).toBe('')
    expect(child.stdout).toBe(`failure-snapshot ${phase}\nretain\nabort\n`.replaceAll('\\n', '\n'))
    const p = producer(); p.report(child.stdout.split('\n')[0]!.split(' ')[1]); expect(project(p.lines)).toMatch(/ mode=(start|deliver|recover|gate) /)
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr }); p.check()
  })

  test.each(['notice', 'failed', 'model', 'peer', 'other', 'bad-marker', 'near-marker', 'recording-off', 'file-marker'])('ax actual Slack stub records %s origin before producer/owner/host projection', async kind => {
    const { startSlackStub } = require('./integration/fixtures/slack-stub-server.ts') as typeof import('./integration/fixtures/slack-stub-server.ts')
    const root = scratch(), record = join(root, 'record.jsonl'), body = 'AX_PRIVATE_BODY_NOT_EXPORTED'
    const token = fakeToken(BOT_TOKEN_PREFIX, kind === 'peer' ? 'peer78' : kind === 'other' ? 'other78' : 'codex78')
    const { SERVER_POST_EVENT_TYPE } = require('../src/server-post.ts')
    const marker = kind === 'bad-marker' ? fakeToken(BOT_TOKEN_PREFIX, 'marker') : kind === 'near-marker' ? SERVER_POST_EVENT_TYPE.toUpperCase() : SERVER_POST_EVENT_TYPE
    const label = kind === 'peer' ? 'peer78' : kind === 'other' ? 'other78' : 'codex78'
    const stub = startSlackStub({ recordPath: record, control: { file_evidence: kind !== 'recording-off', tokens: [{ suffix: label, label,
      user_id: 'U0AX', bot_id: 'B0AX', auth: kind === 'failed' ? 'invalid_auth' : 'ok', connections: 'ok' }] } })
    try {
      const payload = new URLSearchParams({ channel: kind === 'peer' ? 'C0PEER78' : 'C0CODEX78', text: body })
      if (['notice', 'bad-marker', 'near-marker', 'file-marker'].includes(kind)) payload.set('metadata', JSON.stringify({ event_type: marker, event_payload: kind === 'notice' ? {} : { kind: 'messages-waiting' } }))
      if (kind === 'file-marker') { payload.set('channel_id', 'C0CODEX78'); payload.set('files', JSON.stringify([{ id: 'FAXFILE' }])) }
      const response = await fetch(stub.apiUrl + (kind === 'file-marker' ? 'files.completeUploadExternal' : 'chat.postMessage'), { method: 'POST', headers: {
        authorization: 'Bearer ' + token, 'content-type': 'application/x-www-form-urlencoded' }, body: payload })
      await response.arrayBuffer()
    } finally { await stub.stop() }
    const rows = readFileSync(record, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.event === 'api')
    expect(rows).toHaveLength(1)
    if (kind === 'recording-off') expect(Object.hasOwn(rows[0], 'server_post')).toBe(false)
    else expect(rows[0].server_post).toBe(kind === 'notice')
    expect(Object.hasOwn(rows[0], 'metadata')).toBe(false)
    expect(Object.hasOwn(rows[0], 'notice_kind')).toBe(false)
    const f = axPopulation('deficit'); f.records.push({ ...f.records[0], ...f.expected[5], method: 'chat.postMessage',
      thread_ts: f.expected[5].thread, text: f.expected[5].text, channel: f.expected[5].channel })
    // Synthetic valid prefix plus the actual new stub record. The clock window
    // is fixed after that record is complete, without using its body as proof.
    for (const expected of f.expected) { expected.since = 0; expected.until = Date.now() + 1 }
    f.records.push(rows[0])
    const cache: any = { phase: 'delivery-strict', leg: 'delivery-strict', row: null, rollout: null }
    expect(() => axRouting(cache, f.records, f.expected)()).toThrow('unexpected-output-count')
    const p = producer(cache, '', 'unexpected-output-count\n')
    await p.owner('failure-snapshot', ['delivery-strict', 'leg'])
    const line = project(p.lines), poster = kind === 'notice' ? 'server' : kind === 'peer' ? 'peer' : ['other', 'recording-off'].includes(kind) ? 'other' : 'codex-bot'
    expect(line).toContain(`${kind === 'file-marker' ? 'completeUploadExternal' : 'postMessage'}:${kind === 'failed' ? 'failed' : 'ok'}:${poster}:${kind === 'notice' ? 'unrecorded' : 'none'}:${kind === 'peer' ? 'other' : 'expected-channel'}`)
    expect(line).not.toContain(body); expect(line).not.toContain('messages-waiting'); expect(line).not.toContain(marker)
    p.check(); console.log('AX2-STUB ' + kind + ' ' + line)
  })
  async function startupFixture(home = '/tmp/41-synthetic/home') {
    const root = scratch(), since = Date.now() - 1
    const config = makeMultiPersonaConfig([
      { name: 'codex78', agent: 'codex', codex_home: home + '/.codex', permission_prompts: 'C0CODEX78' },
      { name: 'peer78', agent: 'claude', claude_config_dir: home + '/.claude', permission_prompts: 'C0PEER78' },
    ], root)
    const personas = config.personas, records: any[] = [], pending: Promise<unknown>[] = []
    const harness = makeNotifierHarness(config)
    const builder = (persona: any) => {
      let body: string | undefined
      runPersonaStorageCheck(persona, (_key, text) => { body = text }, { home,
        readMountinfo: () => `42 23 0:42 / ${home} rw - tmpfs fixture rw\n`, recordStartupError() {} })
      expect(typeof body).toBe('string')
      return formatPersonaNotice(persona, body!)
    }
    for (const persona of personas) runPersonaStorageCheck(persona, (key, text, options) => {
      const sent = Promise.resolve(harness.notifier.notify(key, text, options)); pending.push(sent); return sent
    }, { home, readMountinfo: () => `42 23 0:42 / ${home} rw - tmpfs fixture rw\n`,
      recordStartupError: (cls, message) => recordStartupError(cls, message, undefined, { logDir: root, omitStderr: true }) })
    try {
      await Promise.all(pending)
      for (const persona of personas) for (const post of harness.posts(persona.key)) {
        expect(post.metadata).toEqual({ event_type: 'cscb_server_post', event_payload: {} })
        records.push({ event: 'api', method: 'chat.postMessage', label: persona.key, channel: post.channel, text: post.text,
          server_post: true, answer: 'ok', ts: new Date().toISOString() })
      }
      assertNoLeak({ posts: harness.allPosts(), logs: harness.logs })
    } finally { harness.hold.cancelAll(); harness.cleanup() }
    const window = { since, until: Date.now() + 1 }, log = readFileSync(join(root, 'startup-errors.log'), 'utf8')
    const candidates = personas.map(p => ({ label: p.key, channel: p.permission_prompts,
      root: (p.codex_home ?? p.claude_config_dir)!, text: builder(p) }))
    const replies = axPopulation('deficit'); replies.records.push({ ...replies.records[0],
      channel: replies.expected[5].channel, thread_ts: replies.expected[5].thread, text: replies.expected[5].text })
    return { records, log, window, candidates, builder, personas, replies }
  }
  function startupCli(home: string) {
    let branch: ts.Statement | undefined
    const visit = (node: ts.Node) => {
      if (ts.isIfStatement(node) && node.expression.getText(sf) === "command === 'startup-warnings'") branch = node.thenStatement
      ts.forEachChild(node, visit)
    }
    visit(sf)
    const files = new Map<string, any>(), outputs: any[] = []
    let log = '', records: any[] = [], at = 0, config: any
    const run = (args: string[]) => evaluate(`${variable('startupPersona')}; ${variable('warningBody')}; ${variable('privateOutputs')}; return async () => ${branch!.getText(sf)}`, {
      proof, runPersonaStorageCheck, formatPersonaNotice, Buffer, args, Date: { now: () => at },
      json: (path: string) => path.endsWith('inputs.json') ? [] : path.endsWith('outputs.json') ? outputs
        : path.endsWith('config.json') ? config : files.get(path.split('/').at(-1)!),
      paths: { root: home + '/..', home }, dir: home + '/../codex-bot', state: home + '/../state', key: 'codex78', join,
      read: (path: string) => Buffer.from(path.endsWith('startup-errors.log') ? log : jsonLines(records)),
      existsSync: (path: string) => files.has(path.split('/').at(-1)!), expectOutput: (output: any) => outputs.push(output),
      slack: () => records, rememberPopulation() {},
      writeFileSync: (path: string, text: string) => files.set(path.split('/').at(-1)!, JSON.parse(text)),
      save: (name: string, value: unknown) => files.set(name, value),
    })()
    return { files, outputs, run, set(value: { log: string; records: any[]; at: number; config: any }) { ({ log, records, at, config } = value) } }
  }
  test.each(['ordinary', 'changed-config'])('41 actual startup CLI uses product-built bodies and fixed destinations (%s)', async kind => {
    const f = await startupFixture(), cli = startupCli('/tmp/41-synthetic/home')
    if (kind === 'changed-config') f.personas[0].permission_prompts = 'C0WRONG'
    const config = { personas: f.personas }
    cli.set({ log: '', records: [], at: f.window.since, config }); await cli.run(['mark'])
    cli.set({ log: f.log, records: f.records, at: f.window.until, config }); await cli.run(['register']); await cli.run(['initial'])
    expect(cli.outputs.map(o => [o.label, o.channel, o.startupFact, o.startupAgent])).toEqual([
      ['codex78', 'C0CODEX78', true, 'codex'], ['peer78', 'C0PEER78', true, 'codex']])
    expect(cli.outputs.every(o => !Object.hasOwn(o, 'text') && !Object.hasOwn(o, 'root'))).toBe(true)
    expect(cli.files.get('startup-windows.json')).toEqual([{ ...f.window, agent: 'codex' }])
  })
  async function multiStartupFixture(count: number, home = '/synthetic/su/home') {
    const records: any[] = [], windows: proof.BotStartupWindow[] = [], outputs: proof.ExpectedSlackOutput[] = []
    let log = ''
    const boots: { mark: proof.BotStartupMark; until: number; log: Buffer; slack: Buffer; candidates: any[]; agent: 'codex' | 'claude' }[] = []
    const body = (label: string, agent: 'codex' | 'claude' = 'codex') => {
      const persona: any = { name: label, key: label, agent: label === 'codex78' ? agent : 'claude',
        ...(label === 'codex78' && agent === 'codex' ? { codex_home: home + '/.codex' } : { claude_config_dir: home + '/.claude' }) }
      let text = ''
      runPersonaStorageCheck(persona, (_key, value) => { text = value }, { home,
        readMountinfo: () => `42 23 0:42 / ${home} rw - tmpfs fixture rw\n`, recordStartupError() {} })
      return formatPersonaNotice(persona, text)
    }
    for (let i = 0; i < count; i++) {
      const since = (i + 1) * 1000
      const agent: 'codex' | 'claude' = i === 7 || i === 8 ? 'claude' : 'codex'
      const mark: proof.BotStartupMark = { since, agent, log: proof.transitionMark(Buffer.from(log)), slack: proof.transitionMark(Buffer.from(jsonLines(records))) }
      const config = makeMultiPersonaConfig([
        { name: 'codex78', ...(agent === 'codex' ? { agent: 'codex' as const, codex_home: home + '/.codex' } : { agent: 'claude' as const, claude_config_dir: home + '/.claude' }), permission_prompts: 'C0CODEX78' },
        { name: 'peer78', agent: 'claude', claude_config_dir: home + '/.claude', permission_prompts: 'C0PEER78' },
      ], scratch())
      const harness = makeNotifierHarness(config), pending: Promise<void>[] = []
      try {
        await runJsonlPersistenceSafeguard(config, (key, text, options) => {
          const sent = harness.notifier.notify(key, text, options); pending.push(sent); return sent
        }, { home, readMountinfo: () => `42 23 0:42 / ${home} rw - tmpfs fixture rw\n`,
          configDirFs: { realpath: path => path, lstat: () => ({ isSymbolicLink: () => false }) },
          getRow: async (_key, instance) => ({ instance_id: instance, cwd: '/synthetic/other', agent: 'codex', labels: { tag_prompt: '1' } }) as any,
          recordStartupError: (kind, text) => { log += `[${new Date(since + 1).toISOString()}] [${kind}] ${text}\n` },
        })
        await Promise.all(pending)
        for (const persona of config.personas) for (const post of harness.posts(persona.key)) records.push({
          event: 'api', method: 'chat.postMessage', label: persona.key, channel: post.channel, text: post.text,
          server_post: post.metadata?.event_type === 'cscb_server_post', answer: 'ok', ts: new Date(since + 2).toISOString(),
        })
      } finally { harness.hold.cancelAll(); harness.cleanup() }
      const candidates = config.personas.map(persona => ({ label: persona.key, channel: persona.permission_prompts!,
        root: (persona.codex_home ?? persona.claude_config_dir)!, text: body(persona.key, agent) }))
      const boot = { mark, until: since + 10, log: Buffer.from(log), slack: Buffer.from(jsonLines(records)), candidates, agent }
      const registered = proof.registerStartupWarnings(mark, boot.until, boot.log, boot.slack, windows, candidates)
      windows.push(registered.window); outputs.push(...registered.outputs); boots.push(boot)
    }
    return { home, records, log, windows, outputs, boots, body }
  }
  test.each([1, 2, 5, 11])('su real safeguard notifier and population cover %i independent starts', async count => {
    const f = await multiStartupFixture(count)
    expect(f.records).toHaveLength(count * 2); expect(f.outputs).toHaveLength(count * 2)
    expect(f.windows).toHaveLength(count)
    proof.verifyOutputPopulation(f.records, proof.privateSlackOutputs(f.outputs, f.body))
    if (count === 11) {
      expect(f.log.split('\n').filter(Boolean)).toHaveLength(20)
      expect(f.windows.map(window => window.agent)).toEqual(['codex', 'codex', 'codex', 'codex', 'codex', 'codex', 'codex', 'claude', 'claude', 'codex', 'codex'])
      expect(f.body('codex78', 'claude')).not.toBe(f.body('codex78', 'codex'))
    }
    const closed = JSON.stringify({ outputs: f.outputs, windows: f.windows })
    expect(closed).not.toContain(f.home)
    for (const output of f.records) expect(closed).not.toContain(output.text)
    assertNoLeak(closed)
  })
  test('su actual CLI waits for the exact pair and keeps historical folder selection through both switches', async () => {
    const f = await multiStartupFixture(11), cli = startupCli(f.home)
    let log = '', records: any[] = []
    for (const [i, boot] of f.boots.entries()) {
      const config = { personas: boot.candidates.map(candidate => ({ name: candidate.label,
        agent: candidate.label === 'codex78' ? boot.agent : 'claude',
        ...(candidate.label === 'codex78' && boot.agent === 'codex' ? { codex_home: candidate.root } : { claude_config_dir: candidate.root }) })) }
      cli.set({ log, records, at: boot.mark.since, config }); await cli.run(['mark'])
      expect(cli.files.get('bot-startup-mark.json')).toEqual(boot.mark)
      log = boot.log.toString(); records = JSON.parse('[' + boot.slack.toString().trim().split('\n').join(',') + ']')
      cli.set({ log, records: records.slice(0, -1), at: boot.until, config })
      await expectRejectionToThrow(cli.run(['register']), 'output-destination-or-count-invalid')
      expect(cli.outputs).toHaveLength(i * 2)
      // A queued switch reply can arrive before its later turn oracle registers
      // it. Per-start registration must not audit this whole population early.
      if (i === f.boots.length - 1) records.push({ event: 'api', method: 'chat.postMessage', label: 'codex78', channel: 'C0CODEX78',
        thread_ts: 'pending-turn', text: 'queued-reply', answer: 'ok', server_post: false, ts: new Date(boot.until - 1).toISOString() })
      cli.set({ log, records, at: boot.until, config }); await cli.run(['register'])
      if (i === 0) await cli.run(['initial'])
      await expectRejectionToThrow(cli.run(['register']), 'routing-expectations-missing')
    }
    expect(cli.outputs).toEqual(f.outputs)
    expect(() => proof.verifyOutputPopulation(records, proof.privateSlackOutputs(cli.outputs, f.body))).toThrow('unexpected-output-count')
    proof.verifyOutputPopulation(records, [...proof.privateSlackOutputs(cli.outputs, f.body), {
      method: 'chat.postMessage', label: 'codex78', channel: 'C0CODEX78', thread: 'pending-turn', text: 'queued-reply',
      since: f.windows.at(-1)!.since, until: f.windows.at(-1)!.until,
    }])
    const closed = JSON.stringify([...cli.files, cli.outputs])
    expect(closed).not.toContain(f.home)
    for (const post of records) expect(closed).not.toContain(post.text)
    assertNoLeak(closed)
  })
  test('su a11 five-start population reproduces 49/41 before per-start registration', async () => {
    const f = await multiStartupFixture(5), replies = Array.from({ length: 39 }, (_, i) => ({ method: 'chat.postMessage' as const,
      label: 'codex78', channel: 'C0CODEX78', thread: 'synthetic-' + i, text: 'synthetic-answer-' + i, since: 0, until: 6000 }))
    const records = [...f.records, ...replies.map(output => ({ event: 'api', ...output, answer: 'ok', thread_ts: output.thread, ts: new Date(5500).toISOString(), server_post: false }))]
    let observed: any
    expect(() => proof.verifyOutputPopulation(records, proof.privateSlackOutputs([...f.outputs.slice(0, 2), ...replies], f.body), value => { observed = value })).toThrow('unexpected-output-count')
    expect([observed.outputCount, observed.expectedOutputCount, observed.outputBreakdown.matched]).toEqual([49, 41, 41])
    expect(observed.outputBreakdown.unmatched).toHaveLength(8)
    proof.verifyOutputPopulation(records, proof.privateSlackOutputs([...f.outputs, ...replies], f.body))
  })
  test.each(['missing-registration', 'duplicate', 'stale-fact', 'reused-first-fact', 'wrong-root', 'wrong-body', 'wrong-destination',
    'failed-post', 'overlap', 'whole-run', 'extra-server', 'extra-model', 'claude-body', 'changed-prefix'])(
    'su per-start population refuses %s', async kind => {
      const f = await multiStartupFixture(kind === 'claude-body' ? 11 : 2), boot = structuredClone(f.boots.at(-1)!)
      let outputs = f.outputs, records = structuredClone(f.records), log = Buffer.from(boot.log), slack = Buffer.from(boot.slack)
      const previous = f.windows.slice(0, -1), candidates = boot.candidates
      if (kind === 'missing-registration') outputs = outputs.slice(0, -2)
      if (kind === 'duplicate') { records.push({ ...records.at(-1) }); slack = Buffer.from(jsonLines(records)) }
      if (kind === 'stale-fact') log = Buffer.from(log.toString().replaceAll(new Date(boot.mark.since + 1).toISOString(), new Date(boot.mark.since - 1).toISOString()))
      if (kind === 'reused-first-fact') log = Buffer.from(f.boots[0]!.log)
      if (kind === 'wrong-root') log = Buffer.from(log.toString().replaceAll(candidates[0].root, '/synthetic/wrong'))
      if (kind === 'wrong-body') { records.at(-1)!.text += ' '; slack = Buffer.from(jsonLines(records)) }
      if (kind === 'wrong-destination') { records.at(-1)!.channel = 'C0WRONG'; slack = Buffer.from(jsonLines(records)) }
      if (kind === 'failed-post') { records.at(-1)!.answer = 'failed'; slack = Buffer.from(jsonLines(records)) }
      if (kind === 'overlap') boot.mark.since = previous[0]!.until
      if (kind === 'whole-run') { boot.mark.since = f.windows[0]!.since; boot.mark.log = proof.transitionMark(Buffer.alloc(0)); boot.mark.slack = proof.transitionMark(Buffer.alloc(0)) }
      if (kind === 'extra-server' || kind === 'extra-model') records.push({ ...records.at(-1), text: 'unrelated-extra', server_post: kind === 'extra-server' })
      if (kind === 'claude-body') outputs = outputs.map(output => ({ ...output, startupAgent: 'codex' }))
      if (kind === 'changed-prefix') log = Buffer.from('x' + log.toString().slice(1))
      if (['missing-registration', 'extra-server', 'extra-model', 'claude-body'].includes(kind)) {
        expect(() => proof.verifyOutputPopulation(records, proof.privateSlackOutputs(outputs, f.body))).toThrow()
      } else expect(() => proof.registerStartupWarnings(boot.mark, boot.until, log, slack, previous, candidates)).toThrow()
      assertNoLeak({ outputs, windows: f.windows })
    })
  test('41 actual probe CLI forwards only the canonical private paths and strict window', async () => {
    let branch: ts.IfStatement | undefined
    const visit = (node: ts.Node) => {
      if (ts.isIfStatement(node) && node.expression.getText(sf) === "command === 'scan-probe'") branch = node
      ts.forEachChild(node, visit)
    }
    visit(sf); expect(branch).toBeDefined()
    const calls: unknown[] = [], paths = { root: '/private/root', home: '/private/root/home' }
    await evaluate(branch!.getText(sf), { command: 'scan-probe', args: ['1000000', '2000000'], paths, state: '/private/root/state', join,
      process: { env: {} }, bot: { async botLoginRequest(...args: unknown[]) { calls.push(args) } } })
    expect(calls).toEqual([[paths.root, 'scan-probe', ['', '/test-results/test-78-fmk-real-codex-bot.sh.evidence/delivery-strict',
      '/private/root/state', '/private/root/home/.config/agent-director/bin/agent-director-shim.log', '1000000', '2000000']]])
  })
  test('41 R1 capture and export contain neither the product warning body nor either Agent Folder root', async () => {
    const f = setup(), startup = await multiStartupFixture(11, f.options.home), staged = new Map<string, string>()
    const candidates = startup.boots.flatMap(boot => boot.candidates)
    const registrations = startup.outputs
    writeFileSync(join(f.bot, 'outputs.json'), JSON.stringify(registrations))
    writeFileSync(f.slack, jsonLines(startup.records))
    writeFileSync(join(f.bot, 'startup-windows.json'), JSON.stringify(startup.windows))
    const expected = proof.privateSlackOutputs(registrations, startup.body)
    proof.verifyOutputPopulation(startup.records, expected)
    const scan = createCodexScan(); scan.collect({ json: { access_token: 'absent synthetic credential' } } as any)
    const raw: string[] = []
    await captureBotFailureEvidence({ ...f.options, scan: (value, role) => { raw.push(value.toString()); scan.check(value, role) },
      stage: (name, text) => staged.set(name, text) }, {})
    const pending = new Map([[f.options.directory, staged]])
    exportBotEvidence(pending, scan.check)
    const exportedTree = tree(f.options.directory), exported = JSON.stringify(exportedTree)
    const strings = (value: unknown): string[] => typeof value === 'string' ? [value]
      : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object'
        ? Object.entries(value).flatMap(([key, item]) => [key, ...strings(item)]) : []
    const decoded = (text: string) => { try { return [text, ...strings(JSON.parse(text))] } catch { return [text] } }
    const texts = [...Object.values(exportedTree).flatMap(decoded), ...[...staged.values()].flatMap(decoded), ...strings(registrations)]
    for (const candidate of candidates) for (const text of texts) {
      expect(text).not.toContain(candidate.root); expect(text).not.toContain(candidate.text)
    }
    // The original raw AD path contained the root and was scanned before projection.
    expect(raw.some(text => text.includes(candidates[0].root))).toBe(true)
    for (const known of [candidates[0].root, candidates[0].text]) {
      const refused = createCodexScan(); refused.collect({ json: { access_token: known } } as any)
      let rejection: unknown
      try { await captureBotFailureEvidence({ ...f.options, scan: refused.check, stage() {} }, {}) } catch (error) { rejection = error }
      expect(rejection).toBeInstanceOf(Error)
      expect(refused.refusal()!.scanRefusal).toStartWith('known-')
    }
    assertNoLeak({ registrations, staged: [...staged], exported })
  })
  test('41 real tmpfs storage check, notifier and oracle admit exactly two startup warnings and six replies', async () => {
    const f = await startupFixture(), expected = proof.privateSlackOutputs(proof.startupStorageOutputs(f.log, f.candidates, f.window), label => f.candidates.find(c => c.label === label)!.text)
    expect(expected.map(e => e.startupFact)).toEqual([true, true])
    expect(f.records.map(r => [r.label, r.channel])).toEqual([['codex78', 'C0CODEX78'], ['peer78', 'C0PEER78']])
    proof.verifyOutputPopulation([...f.records, ...f.replies.records], [...expected, ...f.replies.expected])
    // Inclusive closed fact/window edges are real observations too.
    for (const at of [expected[0].since, expected[0].until]) {
      const records = structuredClone(f.records); records[0].ts = new Date(at).toISOString()
      proof.verifyOutputPopulation(records, expected)
    }
    assertNoLeak(expected.map(e => ({ method: e.method, label: e.label })))
  })
  test.each(['missing', 'third-notice', 'duplicate', 'label', 'destination', 'failed', 'late', 'early', 'no-fact',
    'wrong-class', 'wrong-root', 'fact-early', 'fact-late', 'duplicate-fact', 'marker', 'model-marker', 'thread', 'substitute', 'byte-changed', 'other-root'])(
    '41 startup registration rejects %s with a closed unmatched population', async kind => {
      const f = await startupFixture(), records = structuredClone(f.records)
      let log = f.log
      if (kind === 'missing') records.shift()
      if (kind === 'third-notice') records.push({ ...records[0], text: buildMessagesWaitingNotice('codex78', 1, 1000, 'down') })
      if (kind === 'duplicate') records.push({ ...records[0] })
      if (kind === 'label') records[0].label = 'peer78'
      if (kind === 'destination') records[0].channel = 'C0PEER78'
      if (kind === 'failed') records[0].answer = 'failed'
      if (kind === 'late') records[0].ts = new Date(f.window.until + 1).toISOString()
      if (kind === 'early') records[0].ts = new Date(f.window.since - 1).toISOString()
      if (kind === 'no-fact') log = ''
      if (kind === 'wrong-class') log = log.replaceAll('[jsonl-non-persistent]', '[jsonl-persistence-check-warning]')
      if (kind === 'fact-early' || kind === 'fact-late') log = log.replace(/^\[[^\]]+\]/, '[' + new Date(kind === 'fact-early' ? f.window.since - 1 : f.window.until + 1).toISOString() + ']')
      if (kind === 'wrong-root') log = log.replace(f.candidates[0].root, '/tmp/unrelated-root')
      if (kind === 'duplicate-fact') log += log.split('\n')[0] + '\n'
      if (kind === 'marker') delete records[0].server_post
      if (kind === 'model-marker') records[0].server_post = false
      if (kind === 'thread') records[0].thread_ts = '1.000001'
      if (kind === 'substitute') records[0].text = buildMessagesWaitingNotice('codex78', 1, 1000, 'down')
      if (kind === 'byte-changed') records[0].text += ' '
      if (kind === 'other-root') records[0].text = f.builder({ ...f.personas[0], codex_home: f.candidates[1].root })
      const expected = [...proof.privateSlackOutputs(proof.startupStorageOutputs(log, f.candidates, f.window), label => f.candidates.find(c => c.label === label)!.text), ...f.replies.expected]
      let population: any, reason = ''
      expect(() => proof.verifyOutputPopulation([...records, ...f.replies.records], expected, (p, r) => { population = p; reason = r })).toThrow()
      expect(reason).toBe(['missing', 'third-notice', 'duplicate'].includes(kind) ? 'unexpected-output-count' : 'output-destination-or-count-invalid')
    const p = producer({ phase: 'delivery-strict', leg: 'delivery-strict', row: null, rollout: null,
        population, populationReason: reason, populationLeg: 'delivery-strict' }, '', reason + '\n')
      p.report('delivery-strict', 'failure', null, null, true)
      const line = project(p.lines)
      expect(line).toContain('expectedOutputCount=8')
      expect(line).not.toBe('codex-failure-snapshot: test-78 invalid')
      expect(population.outputBreakdown.unmatched.every((post: any) => Object.keys(post).length === 5)).toBe(true)
      if (kind !== 'missing') expect(population.outputBreakdown.unmatched.length).toBeGreaterThan(0)
      for (const candidate of f.candidates) expect(line).not.toContain(candidate.root)
      expect(line).not.toContain('Messages waiting')
      p.check()
    })
  function axRetainer(root: string, kind: string, onFailure: (value: string) => void,
      fallback?: 'sink' | 'redactor' | 'scan', scanner?: ReturnType<typeof createCodexScan>) {
    const evidence = require('./real-agent/bot-failure-evidence.ts') as typeof import('./real-agent/bot-failure-evidence.ts')
    const diagnostics = require('./real-agent/ai-failure-diagnostics.ts') as typeof import('./real-agent/ai-failure-diagnostics.ts')
    const original = readFileSync(new URL('./real-agent/bot-failure-evidence.ts', import.meta.url), 'utf8')
    const tree = ts.createSourceFile('retention.ts', original, ts.ScriptTarget.Latest, true)
    // Execute every real stage/capture check. Only module and filesystem/process
    // boundaries are adapted; no preflight, projection or catch is replaced.
    const body = tree.statements.filter(node => !ts.isImportDeclaration(node) && !ts.isIfStatement(node))
      .map(node => node.getText(tree).replace(/^export /, '')).join('\n')
      .replace("() => import('./codex-guards.ts')", '() => loadGuard()')
      .replace("() => import(join(pkg, 'src/slack-log-redaction.ts'))", '() => loadRedactor()')
    const pkg = '/test-repo/node_modules/claude-slack-channel-bots'
    const home = join(root, 'home'), stateDir = join(root, 'state'), shimLog = join(root, 'shim.log')
    for (const name of ['home', 'state', 'artifacts', 'codex-bot', 'real-slack-stub']) mkdirSync(join(root, name), { recursive: true, mode: 0o700 })
    writeFileSync(shimLog, 'ordinary shim\n', { mode: 0o600 })
    writeFileSync(join(stateDir, 'server.log'), 'ordinary server\n', { mode: 0o600 })
    writeFileSync(join(root, 'bot-reasons-delivery-strict.log'), 'reaction-binding-invalid\n', { mode: 0o600 })
    writeFileSync(join(root, 'real-slack-stub/record.jsonl'), '', { mode: 0o600 })
    if (kind === 'capture-parent-alias') symlinkSync(join(root, 'artifacts'), join(root, 'alias'))
    const paths = { root: kind === 'capture-root' ? join(root, 'gone') : root, home }
    const args = ['', join('/test-results', evidence.BOT_FAILURE_DIRECTORY, 'delivery-strict'),
      kind === 'capture-root' ? join(paths.root, 'state') : stateDir, kind === 'capture-root' ? join(paths.root, 'shim.log') : shimLog,
      '1000000', '2000000']
    if (kind === 'stage-arguments') args.splice(0)
    if (kind === 'stage-destination') args[1] = join(root, 'wrong')
    if (kind === 'stage-window') args[5] = '1'
    if (kind === 'stage-input-containment') args[2] = '/outside-state'
    const scan = scanner ?? createCodexScan(), token = fakeToken('', 'ax-native-stage')
    scan.collect({ json: { access_token: token } } as any)
    if (kind === 'credential-scan' || fallback === 'scan') writeFileSync(shimLog, token + '\n', { mode: 0o600 })
    const staged = new Map<string, string>(), scans: (string | Buffer)[] = []
    const fake = new Error(fakeToken(BOT_TOKEN_PREFIX, 'ax-private-boundary-error'))
    const detectorError = new diagnostics.DetectorFault(fakeToken(BOT_TOKEN_PREFIX, 'ax-private-detector-error'))
    const events: string[] = [], rows = new Map<string, string>(), denied = new Set<string>(), rowFailures = new Set<string>(), results: any[] = [], rolloutReads = { count: 0, failAfter: Infinity }
    let scanError: unknown, detectorInput: string | undefined
    const stage = evaluate(`${body}; return stageBotEvidence`, {
      ...require('node:fs'), ...require('node:path'), ...proof,
      ...require('./integration/fixtures/transcript-receipts.ts'),
      ...require('./real-agent/codex-evidence.ts'),
      ...require('./real-agent/real-debug-log.ts'), ...diagnostics,
      readCodexCapture: (...args: any[]) => {
        if (++rolloutReads.count > rolloutReads.failAfter) throw fake
        return require('./real-agent/codex-guards.ts').readCodexCapture(...args)
      },
      process: { env: { CSCB_PKG_DIR: pkg } },
      loadGuard: async () => { if (kind === 'stage-import') throw fake; return { under } },
      loadRedactor: async () => {
        if (kind === 'redactor-load') throw fake
        return { redactSlackLogText: (text: string) => {
          if (kind === 'redactor-execution' || fallback === 'redactor' && detectorInput !== undefined) {
            events.push('redactor'); throw fake
          }
          return kind === 'unknown' ? undefined : redactSlackLogText(text)
        } }
      },
      scrubDiagnosticText: (text: string, env: NodeJS.ProcessEnv) => {
        if (kind === 'credential-detector' || fallback && detectorInput === undefined) {
          detectorInput = text; events.push('detector'); throw detectorError
        }
        return diagnostics.scrubDiagnosticText(text, env)
      },
      realpathSync: (path: string) => {
        if (path === pkg) { if (kind === 'package-resolution') throw fake; return kind === 'package-containment' ? '/outside-package' : pkg }
        if (path.endsWith('/agent-director.real')) {
          if (kind === 'ad-binary-resolution') throw fake
          return kind === 'ad-binary-containment' ? '/outside-binary' : path
        }
        return realpathSync(path)
      },
      openSync: (path: string, ...args: any[]) => {
        if (denied.has(path)) throw Object.assign(new Error('synthetic unreadable'), { code: 'EACCES' })
        return (require('node:fs').openSync as any)(path, ...args)
      },
      readdirSync: (path: string) => {
        if (denied.has(path)) throw Object.assign(new Error('synthetic unreadable'), { code: 'EACCES' })
        return readdirSync(path)
      },
      resolve: (path: string) => path.startsWith('/test-results/')
        ? join(root, kind === 'capture-parent' ? 'missing-parent' : kind === 'capture-parent-alias' ? 'alias' : 'artifacts', 'delivery-strict') : require('node:path').resolve(path),
      Bun: { spawn: (argv: string[]) => ({ stdout: new Blob([rows.get(argv.at(-1)!) ?? '{}\n']).stream(), exited: Promise.resolve(rowFailures.has(argv.at(-1)!) ? 1 : 0), kill() {} }) },
    })
    return { paths, args, staged, scans, events, fake, detectorError, scan, token, rows, stateDir, shimLog, denied, rowFailures, results, rolloutReads,
      get scanError() { return scanError }, get detectorInput() { return detectorInput },
      stage: (values: string[], stopped: () => void, report: (kind: any) => void, probe = false) => stage(paths, values,
      Object.assign((value: string | Buffer, role: any) => {
        scans.push(value)
        try { scan.check(value, role) } catch (error) { if (scanError === undefined) events.push('scan'); scanError = error; throw error }
      }, scan.check),
      (name: string, text: string) => {
        if (kind === 'stage-sink' || fallback === 'sink' && detectorInput !== undefined) { events.push('sink'); throw fake }
        staged.set(name, text)
      }, stopped, report, probe).then((result: any) => { results.push(result); return result }),
      run: () => stage(paths, args, scan.check, (name: string, text: string) => staged.set(name, text), () => {}, onFailure) }
  }
  const fieldCases: [Record<string, unknown>, string][] = [
    [{ access_token: '' }, 'access'], [{ refresh_token: '' }, 'refresh'], [{ id_token: '' }, 'identity'],
    [{ account_id: '' }, 'account'], [{ api_key: '' }, 'api'], [{ OPENAI_API_KEY: '' }, 'api'],
    [{ login_owner_id: '' }, 'login-owner'], [{ token_type: '' }, 'token-type'],
    [{ oauth_provenance: { issuer: '' } }, 'oauth-issuer'], [{ oauth_provenance: { client_id: '' } }, 'oauth-client-id'],
    [{ unclassified_secret: '' }, 'other-sensitive'], [{ unknown_container: [''] }, 'other-sensitive'], [{ constructor: '' }, 'other-sensitive'],
  ]
  function filled(value: unknown, text: string): any {
    return value === '' ? text : Array.isArray(value) ? value.map(v => filled(v, text)) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, filled(v, text)])) : value
  }
  function scannerToHost(scan: ReturnType<typeof createCodexScan>, input: string | Buffer, expected: any) {
    expect(() => scan.check(input, 'stub-record')).toThrow('scratch Codex auth/config lifecycle contract failed')
    expect(scan.refusal()).toEqual(expected)
    const p = producer({ phase: 'delivery-strict', leg: 'delivery-strict', row: null, rollout: null }, '', '', scan)
    p.report.probeFailure('credential-probe-match')
    expect(() => scan.check('later fallback', 'other')).toThrow()
    p.report.retentionFailure('credential-scan'); p.report('lifecycle', 'bridge-fail', 'owner-handler-retention')
    expect(scan.refusal()).toEqual(expected)
    const line = project(p.lines)
    expect(line).not.toBe('codex-failure-snapshot: test-78 invalid')
    for (const [key, value] of Object.entries(expected)) expect(line).toContain(`${key}=${value ?? 'none'}`)
    p.check()
    return { p, line }
  }
  test.each(fieldCases)('41 owner classifies login key %j as %s without publishing its value', (fields, scanField) => {
    const value = fakeToken('', '41-private-field-value'), scan = createCodexScan()
    scan.collect({ json: { tokens: filled(fields, value) } } as any)
    const { line } = scannerToHost(scan, Buffer.from('neighbour-before\n' + value + '\nneighbour-after'), {
      scanRefusal: 'known-literal', scanArtifact: 'stub-record', scanField, scanLength: '32-63', scanLine: 2,
    })
    for (const secret of [value, 'neighbour-before', 'neighbour-after']) expect(line).not.toContain(secret)
  })
  test.each([['literal', 'known-literal'], ['json', 'known-json-escaped'], ['uri', 'known-uri-encoded']] as const)(
    '41 real owner scan emits the %s subtype through the real host', (form, scanRefusal) => {
      const value = 'q"\\\nfixture', scan = createCodexScan()
      scan.collect({ json: { access_token: value } } as any)
      const encoded = form === 'literal' ? value : form === 'json' ? JSON.stringify(value).slice(1, -1) : encodeURIComponent(value)
      const n = Buffer.byteLength(encoded), { line } = scannerToHost(scan, 'before\n' + encoded + '\nafter', {
        scanRefusal, scanArtifact: 'stub-record', scanField: 'access', scanLength: n < 16 ? '8-15' : '16-31', scanLine: 2,
      })
      for (const secret of [value, encoded, 'fixture', 'before', 'after']) expect(line).not.toContain(secret)
    })
  test.each([[1, '1-3'], [3, '1-3'], [4, '4-7'], [7, '4-7'], [8, '8-15'], [15, '8-15'],
    [16, '16-31'], [31, '16-31'], [32, '32-63'], [63, '32-63'], [64, '64+'], [80, '64+']] as const)(
    '41 owner exposes only the %i-byte length bucket %s', (n, scanLength) => {
      const value = 'Z'.repeat(n), scan = createCodexScan(); scan.collect({ json: { access_token: value } } as any)
      const { line } = scannerToHost(scan, value, { scanRefusal: 'known-literal', scanArtifact: 'stub-record',
        scanField: 'access', scanLength, scanLine: 1 })
      expect(line).not.toContain(value)
    })
  test('41 line bounds, UTF-8 byte lengths, duplicate spellings and generation retention remain exact', () => {
    const { BOT_SCAN_LINE_MAX } = require('./real-agent/codex-bot-catalogue.ts')
    for (const [newlines, scanLine] of [[BOT_SCAN_LINE_MAX - 1, BOT_SCAN_LINE_MAX], [BOT_SCAN_LINE_MAX, null]]) {
      const scan = createCodexScan(), value = 'µµ'
      scan.collect({ json: { tokens: { refresh_token: value, access_token: value } } } as any)
      scan.collect({ json: { access_token: 'new generation' } } as any)
      const { line } = scannerToHost(scan, Buffer.from('\n'.repeat(newlines!) + value), { scanRefusal: 'known-literal',
        scanArtifact: 'stub-record', scanField: 'refresh', scanLength: '4-7', scanLine })
      expect(line).not.toContain(value)
    }
  })
  test.each(['invalidated', 'unseeded'] as const)('41 owner publishes %s without a field, value length or line', kind => {
    const scan = createCodexScan()
    if (kind === 'invalidated') { scan.collect({ json: { access_token: 'synthetic-only' } } as any); scan.invalidate() }
    scannerToHost(scan, 'ordinary', { scanRefusal: kind, scanArtifact: 'stub-record', scanField: null, scanLength: null, scanLine: null })
  })
  test('41 collection errors latch before fallback and preserve the original partial Set collection', () => {
    const scan = createCodexScan(), json = { access_token: 'synthetic-before', refresh_token: '\ud800' }
    expect(() => scan.collect({ json } as any)).toThrow('scratch Codex auth/config lifecycle contract failed')
    expect(scan.refusal()).toEqual({ scanRefusal: 'invalidated', scanArtifact: 'other', scanField: null, scanLength: null, scanLine: null })
    expect(() => scan.check('synthetic-before', 'stub-record')).toThrow()
    expect(scan.refusal()!.scanRefusal).toBe('invalidated')
    const empty = createCodexScan()
    expect(() => empty.collect({ json: { unrelated: 'ordinary' } } as any)).toThrow()
    expect(empty.refusal()!.scanRefusal).toBe('unseeded')
  })

  function header72() {
    const root = scratch(), home = join(root, 'native'), path = join(home, 'sessions/rollout.jsonl')
    mkdirSync(join(home, 'sessions'), { recursive: true, mode: 0o700 })
    const account = fakeToken('', '72-account') + ':account', user = fakeToken('', '72-user')
    const login = { tokens: { id_token: fakeToken('', '72-identity'), access_token: fakeToken('', '72-access'),
      refresh_token: fakeToken('', '72-refresh'), oauth_provenance: { issuer: fakeToken('', '72-issuer'), client_id: fakeToken('', '72-client') },
      login_owner_id: fakeToken('', '72-owner'), account_id: account }, api_key: fakeToken('', '72-api') }
    const scan = createCodexScan(); scan.collect({ json: login } as any)
    const header = (extra: any = {}) => ({ timestamp: 1000, type: 'session_meta', payload: { id: 'probe-session', creator_account_id: account, creator_user_id: user, ...extra } })
    const read = (text: string, checked = true) => {
      writeFileSync(path, text)
      return require('./real-agent/codex-guards.ts').readCodexCapture(home, path, checked ? scan.check : undefined) as Buffer
    }
    return { root, home, path, account, user, login, scan, header, read }
  }
  test('72 mask preserves every other byte, receipt EOFs, rollout offsets, projections and projection digests', () => {
    const f = header72(), evidence = require('./real-agent/codex-evidence.ts')
    const raw = Buffer.from(jsonLines([{ note: 'λ-prefix', ...f.header({ cwd: 'ordinary-λ-directory' }) },
      { timestamp: 2000, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '72 exact receipt' }] } }]))
    const masked = f.read(raw.toString())
    expect(masked.length).toBe(raw.length)
    const spans = [f.account, f.user].map(value => [raw.indexOf(value), Buffer.byteLength(value)])
    for (let i = 0; i < raw.length; i++) expect(masked[i]).toBe(spans.some(([start, n]) => i >= start && i < start + n) ? 0x7e : raw[i])
    expect(readFileSync(f.path)).toEqual(raw)
    expect(() => f.scan.check(masked, 'rollout')).not.toThrow()
    expect(f.scan.diagnostics()).toEqual({ headerAccount: 'known-account', headerUser: 'unknown', scanMatchCount: 0, scanMatchSet: [] })
    const summaries: any[][] = [[], []]
    expect(evidence.projectCodexRollout(masked, 'probe-session', (v: any) => summaries[0].push(v)))
      .toEqual(evidence.projectCodexRollout(raw, 'probe-session', (v: any) => summaries[1].push(v)))
    expect(summaries[0]).toEqual(summaries[1])
    const projected = [raw, masked].map(bytes => evidence.projectCodexReceiptCapture(bytes, 'probe-session', [{ text: '72 exact receipt', sentAt: 1500 }], 3000))
    expect(projected[0]).toEqual(projected[1])
    const hash = (v: unknown) => new Bun.CryptoHasher('sha256').update(JSON.stringify(v)).digest('hex')
    expect(hash(projected[0])).toBe(hash(projected[1]))
    expect(projected[0].records[1].offset).toBe(raw.indexOf(10) + 1)
    assertNoLeak(projected)
  })
  test.each(['second-line', 'second-header', 'no-scan'] as const)('72 masks every header at the guarded read (%s)', kind => {
    const f = header72(), header = JSON.stringify(f.header())
    const text = kind === 'second-line' ? '{}\n' + header + '\n' : kind === 'second-header' ? header + '\n' + header + '\n' : header + '\n'
    const masked = f.read(text, kind !== 'no-scan').toString()
    expect(masked).not.toContain(f.account); expect(masked).not.toContain(f.user)
    expect(Buffer.byteLength(masked)).toBe(Buffer.byteLength(text))
    if (kind !== 'no-scan') expect(() => f.scan.check(masked, 'rollout')).not.toThrow()
  })
  test.each(['cwd', 'instructions', 'git', 'other-header', 'response_item', 'event_msg'] as const)(
    '72 creator masking does not hide the account in %s', async kind => {
      const f = header72()
      const lines = kind === 'cwd' || kind === 'instructions' || kind === 'git' ? [f.header({ [kind]: f.account })]
        : [f.header(), kind === 'other-header' ? { type: 'session_meta', payload: { id: 'probe-session', other: f.account } }
          : { type: kind, payload: { type: 'message', text: f.account } }]
      const bytes = f.read(jsonLines(lines)); await expectCredentialSafeRefusal(() => f.scan.check(bytes, 'rollout'))
      expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: 'account' })
    })
  test.each(['escaped', 'backslash', 'quote', 'non-ascii', 'non-string', 'duplicate', 'duplicate-escaped-key', 'spaces', 'partial', 'malformed', 'non-header', 'uri', 'filler-collision'] as const)(
    '72 leaves unsafe %s bytes unmasked and fails closed', async kind => {
      const f = header72(); let text = JSON.stringify(f.header()) + '\n'
      if (kind === 'escaped') text = text.replace(f.account, () => f.account.slice(0, 1) + '\\u' + f.account.charCodeAt(1).toString(16).padStart(4, '0') + f.account.slice(2))
      if (kind === 'uri') text = text.replace(f.account, encodeURIComponent(f.account))
      if (kind === 'backslash' || kind === 'quote' || kind === 'non-ascii') {
        const value = f.account + (kind === 'backslash' ? '\\tail' : kind === 'quote' ? '"tail' : 'λ')
        f.scan.collect({ json: { tokens: { account_id: value } } } as any); text = JSON.stringify(f.header({ creator_account_id: value })) + '\n'
      }
      if (kind === 'non-string') text = text.replace('"' + f.account + '"', JSON.stringify({ value: f.account }))
      if (kind === 'duplicate') text = text.replace('"creator_account_id":', '"creator_account_id":"ordinary","creator_account_id":')
      if (kind === 'duplicate-escaped-key') text = text.replace('"creator_account_id":', '"creator_account_\\u0069d":"ordinary","creator_account_id":')
      if (kind === 'spaces') text = text.replace('"creator_account_id":', '"creator_account_id" : ')
      if (kind === 'partial') text = text.slice(0, -1)
      if (kind === 'malformed') text = text.slice(0, -2) + ',}\n'
      if (kind === 'non-header') text = text.replace('session_meta', 'response_item')
      if (kind === 'filler-collision') f.scan.collect({ json: { tokens: { refresh_token: 'synthetic~filler' } } } as any)
      if (kind === 'non-header') {
        const bytes = f.read(text); expect(bytes).toEqual(Buffer.from(text))
        await expectCredentialSafeRefusal(() => f.scan.check(bytes, 'rollout'))
      } else await expectCredentialSafeRefusal(() => f.read(text), 'Codex receipt capture file unavailable or invalid')
      if (kind === 'escaped') {
        expect(text.includes(f.account)).toBe(false)
        expect(f.scan.refusal()).toBeNull()
        expect(f.scan.diagnostics().headerAccount).toBe('unmaskable')
      } else expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: 'account' })
      expect(readFileSync(f.path).toString()).toBe(text)
    })
  test.each(['creator_account_id', 'creator_user_id'] as const)('72 refuses each token/metadata class in %s before masking', async key => {
    for (const field of ['id_token', 'access_token', 'refresh_token', 'login_owner_id', 'api_key'] as const) {
      const f = header72(), value = field === 'api_key' ? f.login.api_key : f.login.tokens[field]
      await expectCredentialSafeRefusal(() => f.read(JSON.stringify(f.header({ [key]: value })) + '\n'), 'Codex receipt capture file unavailable or invalid')
      expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: ({ id_token: 'identity', access_token: 'access', refresh_token: 'refresh', login_owner_id: 'login-owner', api_key: 'api' })[field] })
      await expectCredentialSafeRefusal(() => f.scan.check('ordinary'))
    }
  })
  test.each([undefined, null])('72 absent/null creator fields preserve bytes and publish absent (%s)', value => {
    const f = header72(), text = JSON.stringify(f.header({ creator_account_id: value, creator_user_id: value })) + '\n'
    expect(f.read(text)).toEqual(Buffer.from(text)); expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'absent', headerUser: 'absent' })
  })
  test('72 real probe, retention and export mask both creator fields and publish passing header facts', async () => {
    const seed = header72()
    const f = await probeFixture('clean', false, '', async (_f, path, scan) => {
      scan.collect({ json: seed.login } as any); writeFileSync(path, JSON.stringify(seed.header()) + '\n')
      const notices = await startupFixture()
      writeFileSync(join(_f.paths.root, 'codex-bot/outputs.json'), JSON.stringify(proof.startupStorageOutputs(notices.log, notices.candidates, notices.window)))
    })
    expect(f.rejected).toBeUndefined()
    expect(f.line).toBe('codex-failure-snapshot: test-78 scanProbe=clean headerAccount=known-account headerUser=unknown scanMatchCount=0 scanMatchSet=none')
    await f.run()
    const out = join(f.paths.root, 'artifacts/export')
    exportBotEvidence(new Map([[out, f.staged]]), f.scan.check)
    for (const text of [...f.staged.values(), ...[...f.staged.keys()].map(name => readFileSync(join(out, name), 'utf8'))]) {
      expect(String(text)).not.toContain(seed.account); expect(String(text)).not.toContain(seed.user)
    }
    expect(f.staged.has('codex-bot/outputs.json')).toBe(true)
    assertNoLeak([...f.staged.values()])
  })
  test.each(['server-log', 'shim-log', 'send-exit-log', 'bot-tree'] as const)('72 masked account still refuses in %s', async role => {
    const seed = header72()
    const f = await probeFixture('clean', false, '', (f, path, scan) => {
      scan.collect({ json: seed.login } as any); writeFileSync(path, JSON.stringify(seed.header()) + '\n')
      const file = role === 'server-log' ? join(f.stateDir, 'server.log') : role === 'shim-log' ? f.shimLog
        : role === 'send-exit-log' ? f.shimLog + '.send-exits' : join(f.paths.root, 'codex-bot/private.log')
      appendFileSync(file, seed.account + '\n')
    })
    expect(f.rejected).toBeInstanceOf(Error); expect(f.line).toContain(`scanArtifact=${role} scanField=account`)
    expect(f.line).toContain('botReason=credential-probe-match'); expect(f.staged.size).toBe(0)
  })
  test('72 probe reports both early and late raw matches, keeps first refusal and stages nothing', async () => {
    const f = await probeFixture('clean', false, '', (f, _path, scan) => {
      const first = fakeToken('', '72-first'), last = fakeToken('', '72-last')
      scan.collect({ json: { tokens: { access_token: first, refresh_token: last } } } as any)
      appendFileSync(join(f.paths.root, 'real-slack-stub/record.jsonl'), first + '\n')
      appendFileSync(join(f.paths.root, 'codex-bot/zz-last.log'), last + '\n')
    })
    expect(f.rejected).toBeInstanceOf(Error)
    expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'stub-record', scanField: 'access' })
    expect(f.scan.diagnostics().scanMatchCount).toBe(2)
    expect(f.scan.diagnostics().scanMatchSet).toEqual([['stub-record', 'access', 'known-literal', '16-31'], ['bot-tree', 'refresh', 'known-literal', '16-31']])
    expect(f.line).toContain('scanMatchCount=2 scanMatchSet=stub-record:access:known-literal:16-31,bot-tree:refresh:known-literal:16-31')
    await expectCredentialSafeRefusal(() => f.scan.check('ordinary')); expect(f.staged.size).toBe(0)
  })

  test.each(['escaped-account', 'escaped-user', 'non-string-user', 'duplicate-user', 'partial-user', 'malformed-user'] as const)(
    '72 unmaskable read returns no buffer, refuses the real probe and exports no value (%s)', async kind => {
      const seed = header72()
      const f = await probeFixture('clean', false, '', (_f, path, scan) => {
        scan.collect({ json: seed.login } as any)
        let text = JSON.stringify(seed.header({ creator_account_id: kind === 'escaped-account' ? seed.account : null })) + '\n'
        const value = kind === 'escaped-account' ? seed.account : seed.user
        if (kind.startsWith('escaped-')) text = text.replace(value, () => value.slice(0, 1) + '\\u' + value.charCodeAt(1).toString(16).padStart(4, '0') + value.slice(2))
        if (kind === 'non-string-user') text = text.replace('"' + seed.user + '"', JSON.stringify([seed.user]))
        if (kind === 'duplicate-user') text = text.replace('"creator_user_id":"' + seed.user + '"', '"creator_user_id":"' + seed.user + '","creator_user_id":null')
        if (kind === 'partial-user') text = text.slice(0, -3)
        if (kind === 'malformed-user') text = text.slice(0, -2) + ',}\n'
        writeFileSync(path, text)
      })
      expect(f.rejected).toBeInstanceOf(Error); expect(f.scan.refusal()).toBeNull()
      expect(f.line).toContain('botReason=credential-probe-unavailable')
      expect(f.line).toContain(kind === 'escaped-account' ? 'headerAccount=unmaskable' : 'headerUser=unmaskable')
      expect(f.line).toContain('scanMatchCount=0 scanMatchSet=none')
      expect(f.p.lines.some(line => line.includes('"scanProbe":"clean"'))).toBe(false)
      expect(f.staged.size).toBe(0); expect(readdirSync(join(f.paths.root, 'artifacts'))).toEqual([])
      for (const line of f.p.lines) { expect(line).not.toContain(seed.account); expect(line).not.toContain(seed.user) }
    })
  test('72 unmaskable later header scans original earlier bytes before changing any span', async () => {
    const f = header72(), text = JSON.stringify(f.header()) + '\n' + JSON.stringify(f.header({ creator_account_id: null, creator_user_id: [f.user] })) + '\n'
    await expectCredentialSafeRefusal(() => f.read(text), 'Codex receipt capture file unavailable or invalid')
    expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: 'account', scanRefusal: 'known-literal' })
    expect(f.scan.diagnostics().headerUser).toBe('unmaskable')
    expect(readFileSync(f.path).toString()).toBe(text)
  })
  test.each(['ordinary partial', 'ordinary malformed', 'ordinary non-header'])(
    '72 retains the existing raw treatment for %s without creator keys', kind => {
      const f = header72(), tail = kind === 'ordinary partial' ? '{"type":"event_msg"' : kind === 'ordinary malformed' ? '{broken}\n' : '{"type":"event_msg","payload":{}}\n'
      const text = JSON.stringify(f.header()) + '\n' + tail
      const masked = f.read(text).toString()
      expect(masked.endsWith(tail)).toBe(true); expect(Buffer.byteLength(masked)).toBe(Buffer.byteLength(text))
      expect(() => f.scan.check(masked, 'rollout')).not.toThrow()
      expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'known-account', headerUser: 'unknown' })
    })

  test.each(['matches', 'unmaskable-user'])('72 failure retention preflight is fatal before any staging (%s)', async kind => {
    const f = await probeFixture('clean', false, '', (f, path, scan) => {
      if (kind === 'matches') {
        const first = fakeToken('', '72-failure-first'), last = fakeToken('', '72-failure-last')
        scan.collect({ json: { tokens: { access_token: first, refresh_token: last } } } as any)
        appendFileSync(join(f.paths.root, 'real-slack-stub/record.jsonl'), first + '\n')
        appendFileSync(join(f.paths.root, 'codex-bot/zz-last.log'), last + '\n')
      } else writeFileSync(path, JSON.stringify({ type: 'session_meta', payload: { id: 'probe-session', creator_user_id: ['unknown-user'] } }) + '\n')
    }, true)
    expect(f.rejected).toBeInstanceOf(Error); expect(f.staged.size).toBe(0)
    if (kind === 'matches') {
      expect(f.line).toContain('scanMatchCount=2 scanMatchSet=stub-record:access:known-literal:32-63,bot-tree:refresh:known-literal:32-63')
      expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'stub-record', scanField: 'access' })
    } else {
      expect(f.scan.refusal()).toBeNull(); expect(f.line).toContain('headerUser=unmaskable')
    }
    expect(f.p.lines.some(line => line.includes('"scanProbe":"clean"'))).toBe(false)
  })
  test('72 diagnostic continuation preserves an already-invalidated first refusal', async () => {
    const scan = createCodexScan(), value = fakeToken('', '72-invalidated')
    scan.collect({ json: { tokens: { access_token: value } } } as any); scan.invalidate()
    scan.check.inspect!(value, 'server-log')
    expect(scan.refusal()).toEqual({ scanRefusal: 'invalidated', scanArtifact: 'server-log', scanField: null, scanLength: null, scanLine: null })
    expect(scan.diagnostics().scanMatchSet).toEqual([['server-log', 'access', 'known-literal', '32-63']])
    await expectCredentialSafeRefusal(() => scan.check('ordinary'))
  })

  test.each(['creator_account_id', 'creator_user_id'] as const)('72 a known token embedded in another %s value cannot be masked away', async key => {
    const f = header72(), value = 'prefix-' + f.login.tokens.access_token + '-suffix'
    await expectCredentialSafeRefusal(() => f.read(JSON.stringify(f.header({ creator_account_id: null, [key]: value })) + '\n'), 'Codex receipt capture file unavailable or invalid')
    expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: 'access' })
    await expectCredentialSafeRefusal(() => f.scan.check('ordinary'))
  })
  test('72 an account-class collision cannot hide the same value in a non-account class', async () => {
    const f = header72(); f.scan.collect({ json: { tokens: { access_token: f.account } } } as any)
    await expectCredentialSafeRefusal(() => f.read(JSON.stringify(f.header()) + '\n'), 'Codex receipt capture file unavailable or invalid')
    expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: 'access' })
  })

  test.each(['escaped', 'non-string'])('72 unmaskable unknown user returns no buffer even without a known match (%s)', async kind => {
    const f = header72(), row = f.header({ creator_account_id: null, creator_user_id: kind === 'non-string' ? [f.user] : f.user })
    let text = JSON.stringify(row) + '\n'
    if (kind === 'escaped') text = text.replace(f.user, () => f.user.slice(0, 1) + String.fromCharCode(92) + 'u' + f.user.charCodeAt(1).toString(16).padStart(4, '0') + f.user.slice(2))
    await expectCredentialSafeRefusal(() => f.read(text), 'Codex receipt capture file unavailable or invalid')
    expect(f.scan.refusal()).toBeNull(); expect(f.scan.diagnostics().headerUser).toBe('unmaskable')
    expect(readFileSync(f.path).toString()).toBe(text)
  })
  test.each(['switchTakes', 'observe', 'usage'] as const)('72 actual integration %s path receives only masked creator values', async kind => {
    const f = header72(), text = '72 integration receipt'
    const rows = [f.header(), { timestamp: 2000, type: 'response_item', payload: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text }] } }, { timestamp: 3000, type: 'event_msg', payload: { type: 'token_count',
      info: { total_token_usage: { input_tokens: 1, output_tokens: 2, cached_input_tokens: 0 } } } }]
    const raw = jsonLines(rows); writeFileSync(f.path, raw)
    const binding = { instance: 'cscb_codex78', session: 'probe-session', path: f.path }
    const facts: any[] = [], seen: string[] = [], output: string[] = []
    const realNative = evaluate(`${variable('readNative')}; return readNative`, { proof, snapshot: failureSnapshot,
      parse: require('../src/agent-profiles.ts').CODEX_PROFILE.deliveryTranscript.parseRecord, rememberFacts: (value: any) => facts.push(value) })
    const readNative = (value: any) => {
      seen.push(value.bytes.toString()); expect(value.bytes.includes(f.account)).toBe(false); expect(value.bytes.includes(f.user)).toBe(false)
      return realNative(value)
    }
    const realGuard = require('./real-agent/codex-guards.ts')
    const deps = { guard: { ...realGuard, readCodexCapture: (...args: any[]) => { const value = realGuard.readCodexCapture(...args); if (kind === 'observe') seen.push(value.toString()); return value } }, home: f.home, dir: f.root, paths: { root: f.root, model: 'synthetic' },
      json: () => [binding], join, proof, readNative, console: { log: (line: string) => output.push(line) } }
    if (kind === 'switchTakes') {
      const run = evaluate(`${variable('switchTakes')}; return switchTakes`, deps)
      expect(run([])).toMatchObject([{ text, offset: Buffer.byteLength(JSON.stringify(rows[0])) + 1 }])
    } else if (kind === 'observe') {
      const run = evaluate(`${variable('observe')}; return observe`, { ...deps, row: async () => ({ agent: 'codex' }), remember() {},
        ownJournal: () => [], deliveredSends: () => [], existsSync: () => false, command: 'final', instance: binding.instance,
        parse: require('../src/agent-profiles.ts').CODEX_PROFILE.deliveryTranscript.parseRecord })
      await expectCredentialSafeRefusal(run(), 'accepted-history-invalid')
      // The real oracle rejects the intentionally empty journal only after the
      // actual observation has read its guarded, masked binding.
    } else {
      let branch: ts.Statement | undefined
      const visit = (node: ts.Node) => { if (ts.isIfStatement(node) && node.expression.getText(sf) === "command === 'usage'") branch = node.thenStatement; ts.forEachChild(node, visit) }
      visit(sf); expect(branch).toBeDefined()
      evaluate(branch!.getText(sf), deps)
      expect(output).toEqual(['tokens: {"input":1,"output":2,"cache_read":0,"cache_creation":0}'])
    }
    expect(seen).toHaveLength(1)
    for (const value of [...seen, ...output]) { expect(value).not.toContain(f.account); expect(value).not.toContain(f.user) }
    expect(readFileSync(f.path).toString()).toBe(raw)
    assertNoLeak({ facts, output })
  })

  test('72 a BOM cannot shift a creator mask onto other bytes', async () => {
    const f = header72(), text = String.fromCharCode(0xfeff) + JSON.stringify(f.header()) + '\n'
    await expectCredentialSafeRefusal(() => f.read(text), 'Codex receipt capture file unavailable or invalid')
    expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: 'account' })
    expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'unmaskable', headerUser: 'unmaskable' })
    expect(readFileSync(f.path).toString()).toBe(text)
  })

  const structural72R1 = ['payload-empty', 'payload-null', 'escaped-duplicate-payload', 'escaped-first-payload',
    'type-last-other', 'type-last-header', 'escaped-duplicate-type', 'escaped-type', 'escaped-payload',
    'escaped-creator-null', 'duplicate-creator-null', 'missing-type'] as const
  function ambiguous72R1(kind: typeof structural72R1[number], creator: string) {
    const key = (value: string) => JSON.stringify(value), slash = String.fromCharCode(92)
    const first = '{"creator_user_id":' + JSON.stringify(creator) + '}', escapedType = '"' + slash + 'u0074ype"',
      escapedPayload = '"pay' + slash + 'u006coad"', escapedCreator = '"creator_user_' + slash + 'u0069d"'
    if (kind === 'payload-empty') return '{"type":"session_meta","payload":' + first + ',"payload":{}}\n'
    if (kind === 'payload-null') return '{"type":"session_meta","payload":' + first + ',"payload":null}\n'
    if (kind === 'escaped-duplicate-payload') return '{"type":"session_meta","payload":' + first + ',' + escapedPayload + ':{}}\n'
    if (kind === 'escaped-first-payload') return '{"type":"session_meta",' + escapedPayload + ':' + first + ',"payload":{}}\n'
    if (kind === 'type-last-other') return '{"type":"session_meta","type":"response_item","payload":' + first + '}\n'
    if (kind === 'type-last-header') return '{"type":"response_item","type":"session_meta","payload":' + first + '}\n'
    if (kind === 'escaped-duplicate-type') return '{"type":"session_meta",' + escapedType + ':"response_item","payload":' + first + '}\n'
    if (kind === 'escaped-type') return '{' + escapedType + ':"session_meta","payload":' + first + '}\n'
    if (kind === 'escaped-payload') return '{"type":"session_meta",' + escapedPayload + ':' + first + '}\n'
    if (kind === 'escaped-creator-null') return '{"type":"session_meta","payload":{' + escapedCreator + ':null}}\n'
    if (kind === 'duplicate-creator-null') return '{"type":"session_meta","payload":{"creator_user_id":' + key(creator) + ',"creator_user_id":null}}\n'
    return '{"payload":' + first + '}\n'
  }
  test.each([...structural72R1])('72 R1 ambiguous %s never returns a creator, with or without a scanner', async kind => {
    for (const checked of [false, true]) {
      const f = header72(), text = ambiguous72R1(kind, f.user)
      await expectCredentialSafeRefusal(() => f.read(text, checked), 'Codex receipt capture file unavailable or invalid')
      expect(readFileSync(f.path).toString()).toBe(text)
      expect(f.scan.refusal()).toBeNull()
      if (checked) expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'unmaskable', headerUser: 'unmaskable', scanMatchCount: 0, scanMatchSet: [] })
    }
  })
  test.each(['payload-empty', 'payload-null'] as const)('72 R1 original exact match wins before refusing ambiguous %s', async kind => {
    const f = header72(), text = ambiguous72R1(kind, f.account)
    await expectCredentialSafeRefusal(() => f.read(text), 'Codex receipt capture file unavailable or invalid')
    expect(f.scan.refusal()).toMatchObject({ scanRefusal: 'known-literal', scanArtifact: 'rollout', scanField: 'account' })
    expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'unmaskable', headerUser: 'unmaskable' })
    expect(readFileSync(f.path).toString()).toBe(text)
  })
  test('72 R1 discarded unknown creator is unavailable through the real owner and host, with zero staging', async () => {
    const seed = header72()
    const f = await probeFixture('clean', false, '', (_f, path) => writeFileSync(path, ambiguous72R1('payload-empty', seed.user)))
    expect(f.rejected).toBeInstanceOf(Error); expect(f.scan.refusal()).toBeNull()
    expect(f.line).toContain('botReason=credential-probe-unavailable')
    expect(f.line).toContain('headerAccount=unmaskable headerUser=unmaskable scanMatchCount=0 scanMatchSet=none')
    expect(f.p.lines.some(line => line.includes('"scanProbe":"clean"'))).toBe(false)
    expect(f.staged.size).toBe(0); expect(readdirSync(join(f.paths.root, 'artifacts'))).toEqual([])
    for (const line of f.p.lines) expect(line).not.toContain(seed.user)
  })
  test('72 R1 a seventeenth header match publishes through the real scanner, reader, owner, emitter and host', async () => {
    const access = fakeToken('', '72-r1-access').padEnd(48, 'x'), account = fakeToken('', '72-r1-account').padEnd(48, 'y')
    const roles = ['reasons', 'stub-record', 'queue-journal', 'bindings', 'server-log', 'shim-log', 'send-exit-log', 'bot-tree'] as const
    let first: ReturnType<ReturnType<typeof createCodexScan>['refusal']> = null
    let prefix: ReturnType<ReturnType<typeof createCodexScan>['diagnostics']>['scanMatchSet'] = []
    const f = await probeFixture('clean', false, '', (_f, path, scan) => {
      scan.collect({ json: { tokens: { access_token: access, account_id: account } } } as any)
      for (const role of roles) scan.check.inspect!(access + '\n' + account, role)
      expect(scan.diagnostics().scanMatchCount).toBe(16)
      prefix = scan.diagnostics().scanMatchSet; first = scan.refusal()
      expect(first).toEqual({ scanRefusal: 'known-literal', scanArtifact: 'reasons', scanField: 'access', scanLength: '32-63', scanLine: 1 })
      expect(prefix.map(tuple => tuple[0])).toEqual(roles.flatMap(role => [role, role]))
      writeFileSync(path, JSON.stringify({ type: 'session_meta', payload: { id: 'probe-session', creator_user_id: access } }) + '\n')
    })
    expect(f.rejected).toBeInstanceOf(Error); expect(f.rolloutReads.count).toBeGreaterThan(0)
    expect(f.scan.refusal()).toEqual(first)
    expect(f.scan.diagnostics()).toEqual({ headerAccount: 'absent', headerUser: 'known-access', scanMatchCount: 17, scanMatchSet: prefix })
    expect(f.line).toContain('botReason=credential-probe-match')
    expect(f.line).toContain('scanArtifact=reasons scanField=access scanLength=32-63 scanLine=1')
    expect(f.line).toContain('headerAccount=absent headerUser=known-access scanMatchCount=17 scanMatchSet=')
    expect(f.p.lines).toHaveLength(2)
    for (const line of f.p.lines) {
      const event = JSON.parse(line.slice('real-agent-failure-evidence: '.length))
      expect(event.snapshot.scanMatchCount).toBe(17); expect(event.snapshot.scanMatchSet).toEqual(prefix)
      expect(line).not.toContain(access); expect(line).not.toContain(account)
    }
    expect(f.p.lines.some(line => line.includes('"scanProbe":"clean"'))).toBe(false)
    expect(f.staged.size).toBe(0); expect(readdirSync(join(f.paths.root, 'artifacts'))).toEqual([])
  })

  test('72 R1 established non-header payload ambiguity stays under the original exact scan', async () => {
    const f = header72(), text = '{"type":"response_item","payload":{"creator_user_id":' + JSON.stringify(f.account) + '},"payload":{}}\n'
    const bytes = f.read(text)
    expect(bytes).toEqual(Buffer.from(text)); await expectCredentialSafeRefusal(() => f.scan.check(bytes, 'rollout'))
    expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: 'account' })
    expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'absent', headerUser: 'absent' })
  })

  test.each(['extra-type', 'extra-payload', 'extra-array-type', 'different-nested-creator', 'codex-shaped'] as const)(
    '72 R2 nested metadata masks exactly and scans clean, with or without a scanner (%s)', kind => {
      for (const checked of [false, true]) {
        const f = header72()
        const extra = kind === 'extra-type' ? { type: 'ordinary-metadata' }
          : kind === 'extra-payload' ? { payload: { note: 'ordinary-metadata' } }
          : kind === 'extra-array-type' ? [{ type: 'ordinary-metadata' }]
          : kind === 'different-nested-creator' ? { creator_user_id: 'different-ordinary' }
          : { type: 'ordinary-metadata', note: 'braces {} and "quoted" text' }
        const row = { timestamp: '2026-12-21T00:00:00.000Z', type: 'session_meta', payload: {
          id: 'probe-session', creator_account_id: f.account, creator_user_id: f.user,
          ...(kind === 'codex-shaped' ? { cwd: '/workspace/fixture', cli_version: '0.179.0', source: 'cli', model_provider: 'openai',
            git: { sha: '0'.repeat(40), branch: 'fixture', origin_url: 'https://example.invalid/fixture' },
            base_instructions: { text: 'Ordinary synthetic instructions.', metadata: { type: 'ordinary' } } } : {}), extra } }
        const raw = Buffer.from(JSON.stringify(row) + '\n'), expected = Buffer.from(raw)
        for (const value of [f.account, f.user]) {
          const from = raw.indexOf(value); expect(from).toBeGreaterThan(0)
          expected.fill(0x7e, from, from + Buffer.byteLength(value))
        }
        const masked = f.read(raw.toString(), checked)
        expect(masked).toEqual(expected); expect(masked.length).toBe(raw.length)
        expect(readFileSync(f.path)).toEqual(raw)
        expect(masked.includes(f.account)).toBe(false); expect(masked.includes(f.user)).toBe(false)
        expect(() => f.scan.check(masked, 'rollout')).not.toThrow()
        if (checked) expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'known-account', headerUser: 'unknown', scanMatchCount: 0 })
        assertNoLeak(masked)
      }
    })
  test.each(['creator_account_id', 'creator_user_id'] as const)('72 R2 an exact repeated %s key/value sequence remains ambiguous', async key => {
    for (const checked of [false, true]) {
      const f = header72(), value = key === 'creator_account_id' ? f.account : f.user
      const text = JSON.stringify(f.header({ extra: { [key]: value } })) + '\n'
      await expectCredentialSafeRefusal(() => f.read(text, checked), 'Codex receipt capture file unavailable or invalid')
      expect(readFileSync(f.path).toString()).toBe(text)
    }
  })
  async function probeFixture(role: string, prior = false, fault = '', configure?: (f: any, path: string, scan: ReturnType<typeof createCodexScan>) => void | Promise<void>, failureProbe = false) {
    const root = scratch(), scan = createCodexScan()
    const token = role === 'artifact-name' ? 'reasons.json' : role === 'other' ? 'outcome' : fakeToken('', '41-probe-private')
    scan.collect({ json: { tokens: { access_token: token } } } as any)
    const f = axRetainer(root, role === 'unavailable' ? 'ad-binary-resolution' : 'ordinary', () => {}, undefined, scan)
    mkdirSync(join(f.paths.home, '.codex/sessions'), { recursive: true, mode: 0o700 })
    mkdirSync(join(f.stateDir, 'queue'), { mode: 0o700 })
    const path = join(f.paths.home, '.codex/sessions/rollout.jsonl'), session = 'probe-session'
    const bytes = jsonLines([{ type: 'session_meta', payload: { id: session } },
      ...(role === 'other' ? [call('probe-call', 'exec')] : [])])
    writeFileSync(path, bytes)
    writeFileSync(join(root, 'codex-bot/bindings.json'), JSON.stringify([{ instance: 'cscb_codex78', session, path }]))
    writeFileSync(join(root, 'bot-reasons-delivery-strict.log'), '')
    writeFileSync(join(f.stateDir, 'queue/codex78.jsonl'), '')
    writeFileSync(f.shimLog + '.send-exits', '')
    writeFileSync(join(root, 'codex-bot/launches.jsonl'), '')
    f.rows.set('cscb_codex78', JSON.stringify({ instance_id: 'cscb_codex78', agent: 'codex', session_id: session, jsonl_path: path }))
    f.rows.set('cscb_peer78', JSON.stringify({ instance_id: 'cscb_peer78', agent: 'claude' }))
    const plant = (path: string) => appendFileSync(path, '\n' + token + '\n')
    if (role === 'reasons') plant(join(root, 'bot-reasons-delivery-strict.log'))
    if (role === 'stub-record') plant(join(root, 'real-slack-stub/record.jsonl'))
    if (role === 'queue-journal') plant(join(f.stateDir, 'queue/codex78.jsonl'))
    if (role === 'bindings') plant(join(root, 'codex-bot/bindings.json'))
    if (role === 'server-log') plant(join(f.stateDir, 'server.log'))
    if (role === 'shim-log') plant(f.shimLog)
    if (role === 'send-exit-log') plant(f.shimLog + '.send-exits')
    if (role === 'bot-tree') plant(join(root, 'codex-bot/private.log'))
    if (role === 'launch-args') plant(join(root, 'codex-bot/launches.jsonl'))
    if (role === 'rollout') plant(path)
    if (role === 'ad-get') f.rows.set('cscb_codex78', JSON.stringify({ instance_id: 'cscb_codex78', private: token }))
    const rawPaths: Record<string, string> = {
      reasons: join(root, 'bot-reasons-delivery-strict.log'), 'stub-record': join(root, 'real-slack-stub/record.jsonl'),
      'queue-journal': join(f.stateDir, 'queue/codex78.jsonl'), bindings: join(root, 'codex-bot/bindings.json'),
      'server-log': join(f.stateDir, 'server.log'), 'shim-log': f.shimLog, 'send-exit-log': f.shimLog + '.send-exits',
      'launch-args': join(root, 'codex-bot/launches.jsonl'), rollout: path,
    }
    if (fault.startsWith('missing:')) unlinkSync(rawPaths[fault.slice(8)]!)
    if (fault.startsWith('unreadable:')) f.denied.add(rawPaths[fault.slice(11)]!)
    if (fault.startsWith('unsafe:')) {
      const file = rawPaths[fault.slice(7)]!; unlinkSync(file); symlinkSync(join(root, 'ordinary-target'), file)
      writeFileSync(join(root, 'ordinary-target'), 'ordinary')
    }
    if (fault.startsWith('ad:')) f.rowFailures.add(fault.slice(3))
    if (fault === 'rollout-second-read') f.rolloutReads.failAfter = 1
    if (fault === 'bot-tree') f.denied.add(join(root, 'codex-bot'))
    if (fault === 'all-unavailable') {
      for (const file of Object.values(rawPaths)) unlinkSync(file)
      rmSync(join(root, 'codex-bot'), { recursive: true })
      for (const id of ['cscb_codex78', 'cscb_peer78']) f.rowFailures.add(id)
    }
    if (fault === 'bounded-projection') writeFileSync(rawPaths['server-log'], 'ordinary\n'.repeat(Math.ceil(BOT_FAILURE_FILE_BYTES / 9) + 1))
    if (fault === 'additional-present-unreadable') {
      const file = join(root, 'codex-bot/zz-extra.log'); writeFileSync(file, 'ordinary'); f.denied.add(file)
    }
    if (fault === 'optional-present-unreadable') {
      const file = join(root, 'codex-bot/journal-delivery-strict.json'); writeFileSync(file, '{}'); f.denied.add(file)
    }
    await configure?.(f, path, scan)
    const p = producer({ phase: 'delivery-strict', leg: 'delivery-strict', row: null, rollout: null }, '',
      prior ? 'reaction-binding-invalid\n' : '', scan)
    if (prior) p.report('delivery-strict', 'failure', null, null, true)
    let origin: any = null
    const owner = evaluate(`${declaration('createBotOwner')}; ${variable('owner')}; return owner`, {
      lifecycle: { absent() {}, async activate() {}, async beforeSpawn() {}, async afterSpawn() {}, async observe() {}, async finish() {} },
      instance: 'own', authority: () => 'authority', publish() { throw new Error('probe published') }, paths: f.paths, scan,
      bot: { stageBotEvidence: (_paths: any, args: string[], checked: any, _sink: any, stopped: () => void, report: any, probe: boolean) => {
        expect(checked).toBe(scan.check); return f.stage(args, stopped, report, probe)
      } },
      diagnostics: { emitCodexScanProbe: (scope: string, value: unknown) => emitCodexScanProbe(scope, value, line => p.lines.push(line)) },
      checks: [], pending: { set() { throw new Error('probe staged') } }, reportFailure: p.report,
      requestWithFailureSnapshot: { origin: (value: any) => { origin = value } }, Map: failureProbe ? Map : class { constructor() { throw new Error('probe allocated staging Map') } },
    })
    await owner('prepare', []); await owner('watch-launch', []); await owner('launched', [])
    let rejected: unknown
    try { await owner(failureProbe ? 'retain' : 'scan-probe', f.args) } catch (error) { rejected = error }
    if (rejected) p.report('lifecycle', 'bridge-fail', origin)
    expect(f.staged.size).toBe(0)
    expect(readdirSync(join(root, 'artifacts'))).toEqual([])
    const line = project(p.lines)
    expect(line).not.toContain(token); expect(line).not.toContain(root); p.check()
    assertNoLeak({ rejected, diagnostics: p.lines, host: line })
    return { ...f, p, line, rejected, path }
  }
  test('41 a passing strict verdict produces a clean probe without staging, publishing or inventing failure', async () => {
    const f = await probeFixture('clean')
    expect(f.rejected).toBeUndefined()
    expect(f.line).toBe('codex-failure-snapshot: test-78 scanProbe=clean headerAccount=absent headerUser=absent scanMatchCount=0 scanMatchSet=none')
    expect(f.p.lines).toHaveLength(1)
    expect(JSON.parse(f.p.lines[0].slice('real-agent-failure-evidence: '.length)).event).toBe('codex-scan-probe')
    console.log('FIXTURE-41-CLEAN ' + f.line)
  })
  test('41 probe infrastructure refusal also fails a passing verdict closed', async () => {
    const f = await probeFixture('unavailable')
    expect(f.rejected).toBeInstanceOf(Error)
    expect(f.scan.refusal()).toBeNull()
    expect(f.line).toContain('leg=delivery-strict botReason=credential-probe-unavailable')
    expect(f.line).toContain('retentionFailureClass=ad-binary-resolution')
    expect(f.line).toContain('scanRefusal=none')
  })
  test.each([
    ...['reasons', 'stub-record', 'queue-journal', 'bindings', 'server-log', 'shim-log', 'send-exit-log', 'launch-args', 'rollout'].map(role => 'missing:' + role),
    'unreadable:server-log', 'unreadable:bindings', 'unsafe:server-log', 'unsafe:rollout', 'ad:cscb_codex78', 'ad:cscb_peer78',
    'bot-tree', 'all-unavailable', 'optional-present-unreadable', 'additional-present-unreadable', 'rollout-second-read',
  ])('41 R1 unavailable raw input fails the passing verdict through owner/emitter/host: %s', async fault => {
    const f = await probeFixture('clean', false, fault)
    expect(f.rejected).toBeInstanceOf(Error)
    expect(f.scan.refusal()).toBeNull()
    expect(f.line).toContain('leg=delivery-strict botReason=credential-probe-unavailable')
    expect(f.line).not.toBe('codex-failure-snapshot: test-78 invalid')
    expect(f.p.lines.every(line => !line.includes('codex-scan-probe'))).toBe(true)
  })
  test('41 R1 required and optional probe input vocabularies are closed', () => {
    const evidence = require('./real-agent/bot-failure-evidence.ts')
    expect(evidence.BOT_PROBE_REQUIRED_INPUTS).toEqual(['reasons', 'stub-record', 'queue-journal', 'bindings', 'server-log', 'shim-log',
      'send-exit-log', 'launch-args', 'bot-tree', 'ad-codex', 'ad-peer', 'rollout'])
    expect(evidence.BOT_PROBE_OPTIONAL_INPUTS).toEqual(['journal-observation', 'additional-bot-files', 'rollout-tail'])
  })
  test('41 R1 projection truncation is independent of successful raw coverage and optional absence', async () => {
    const f = await probeFixture('clean', false, 'bounded-projection')
    expect(f.rejected).toBeUndefined()
    expect(f.results).toHaveLength(1)
    expect(f.results[0]).toMatchObject({ incomplete: true, scanComplete: true })
    expect(f.line).toBe('codex-failure-snapshot: test-78 scanProbe=clean headerAccount=absent headerUser=absent scanMatchCount=0 scanMatchSet=none')
  })
  test('41 scan-only capture needs no output parent and creates no staged directory', async () => {
    const f = setup(), scan = createCodexScan()
    scan.collect({ json: { access_token: 'private synthetic scan-only value' } } as any)
    const directory = join(f.root, 'absent-parent', 'delivery-strict')
    for (const stage of [undefined, () => { throw new Error('scan-only invoked sink') }]) {
      await captureBotFailureEvidence({ ...f.options, directory, scan: scan.check, scanOnly: true, stage }, {})
      expect(existsSync(join(f.root, 'absent-parent'))).toBe(false)
    }
    expect(scan.refusal()).toBeNull()
  })
  test.each([...require('./real-agent/codex-bot-catalogue.ts').BOT_SCAN_ARTIFACTS] as string[])(
    '41 passing strict verdict cannot hide a raw %s match through stage, owner, emitter and host', async role => {
      const f = await probeFixture(role)
      expect(f.rejected).toBeInstanceOf(Error)
      expect((f.rejected as Error).message).toBe('credential-probe-match')
      expect(f.scan.refusal()).toMatchObject({ scanRefusal: 'known-literal', scanArtifact: role, scanField: 'access' })
      expect(f.line).toContain('leg=delivery-strict botReason=credential-probe-match')
      expect(f.line).toContain('retentionFailureClass=credential-scan')
      expect(f.line).toContain('scanRefusal=known-literal scanArtifact=' + role)
      expect(f.line).toEndWith(`scanProbe=none headerAccount=absent headerUser=absent scanMatchCount=1 scanMatchSet=${role}:access:known-literal:${role === 'artifact-name' ? '8-15' : role === 'other' ? '4-7' : '32-63'}`)
      console.log('FIXTURE-41-PROBE ' + role + ' ' + f.line)
    })
  test('41 scan facts latch after the original assertion failure and survive a different fallback and later boundary', async () => {
    const f = await probeFixture('rollout', true), first = f.scan.refusal()
    expect(f.rejected).toBeInstanceOf(Error)
    expect(f.line).toContain('botReason=reaction-binding-invalid')
    expect(f.line).toContain('scanArtifact=rollout')
    expect(() => f.scan.check('ordinary fallback', 'other')).toThrow()
    f.scan.invalidate(); expect(() => f.scan.check('ordinary later', 'reasons')).toThrow()
    expect(f.scan.refusal()).toEqual(first)
    const exposed = f.scan.refusal()!; expect(() => { exposed.scanArtifact = 'other' }).not.toThrow()
    expect(f.scan.refusal()).toEqual(first)
    expect(f.p.lines).toHaveLength(2)
    const frames = f.p.lines.map(line => JSON.parse(line.slice('real-agent-failure-evidence: '.length)).snapshot)
    expect(frames[0].scanRefusal).toBeNull(); expect(frames[1]).toMatchObject(first!)
  })
  test.each([...require('./real-agent/codex-bot-catalogue.ts').BOT_RETENTION_FAILURE_CLASSES] as string[])(
    'ax actual native stage and owner preserve %s without exposing a cause', async kind => {
      const root = scratch(), f = axRetainer(root, kind, () => {})
      const p = producer({ leg: 'delivery-strict', phase: 'delivery-strict', row: null, rollout: null }, '', 'reaction-binding-invalid\n')
      let origin: any = null
      const MapForOwner = kind === 'owner-bookkeeping' ? class { constructor() { throw new Error(LEAK_SENTINEL) } } : Map
      const owner = evaluate(`${declaration('createBotOwner')}; ${variable('owner')}; return owner`, {
        lifecycle: { absent() {}, async activate() {}, async beforeSpawn() {}, async afterSpawn() {}, async observe() {}, async finish() {} },
        instance: 'own', authority: () => 'authority', publish() {}, paths: f.paths, scan: { check() {} },
        bot: { stageBotEvidence: (_paths: any, args: string[], _scan: any, _sink: any, stopped: () => void, report: (kind: any) => void) => f.stage(args, stopped, report) },
        checks: [], pending: new Map(), reportFailure: p.report, requestWithFailureSnapshot: { origin: (value: any) => { origin = value } }, Map: MapForOwner,
      })
      await owner('prepare', []); await owner('watch-launch', []); await owner('launched', [])
      let rejected = false
      try { await owner('retain', f.args) } catch { rejected = true }
      expect(rejected).toBe(true); expect(origin).toBe('owner-handler-retention')
      p.report('lifecycle', 'bridge-fail', origin)
      const line = project(p.lines)
      expect(line).toEndWith('retentionFailureClass=' + kind + ' scanRefusal=none scanArtifact=none scanField=none scanLength=none scanLine=none scanProbe=none headerAccount=absent headerUser=absent scanMatchCount=0 scanMatchSet=none')
      expect(line).toContain('botReason=reaction-binding-invalid')
      if (kind === 'credential-scan') expect(f.scans.length).toBeGreaterThan(1)
      for (const privatePart of [root, 'private-boundary-error', 'ordinary server']) expect(line).not.toContain(privatePart)
      p.check(); console.log('AX2-RET ' + kind + ' ' + line)
    })
  test.each(['sink', 'redactor', 'scan'] as const)('ax sticky detector survives a later %s failure through stage, owner and host', async fallback => {
    const f = axRetainer(scratch(), 'combined-safety', () => {}, fallback)
    const p = producer({ leg: 'delivery-strict', phase: 'delivery-strict', row: null, rollout: null }, '', 'reaction-binding-invalid\n')
    let origin: any = null
    const owner = evaluate(`${declaration('createBotOwner')}; ${variable('owner')}; return owner`, {
      lifecycle: { absent() {}, async activate() {}, async beforeSpawn() {}, async afterSpawn() {}, async observe() {}, async finish() {} },
      instance: 'own', authority: () => 'authority', publish() {}, paths: f.paths, scan: { check() {} },
      bot: { stageBotEvidence: (_paths: any, args: string[], _scan: any, _sink: any, stopped: () => void, report: (kind: any) => void) => f.stage(args, stopped, report) },
      checks: [], pending: new Map(), reportFailure: p.report, requestWithFailureSnapshot: { origin: (value: any) => { origin = value } }, Map,
    })
    await owner('prepare', []); await owner('watch-launch', []); await owner('launched', [])
    let rejected: unknown
    try { await owner('retain', f.args) } catch (error) { rejected = error }
    expect(f.detectorInput).toBe('reason') // Decoded reasons.json key, before its fallback is staged.
    expect(f.events[0]).toBe('detector')
    expect(f.events).toContain(fallback)
    expect(rejected).toBe(fallback === 'scan' ? f.scanError : f.fake)
    expect(rejected).toBeInstanceOf(Error)
    expect(rejected).not.toBe(f.detectorError)
    expect(origin).toBe('owner-handler-retention')
    p.report('lifecycle', 'bridge-fail', origin)
    const line = project(p.lines)
    expect(line).toEndWith('retentionFailureClass=' + (fallback === 'scan' ? 'credential-scan' : 'credential-detector') + ' scanRefusal=none scanArtifact=none scanField=none scanLength=none scanLine=none scanProbe=none headerAccount=absent headerUser=absent scanMatchCount=0 scanMatchSet=none')
    expect(line).toContain('botReason=reaction-binding-invalid')
    expect(line).not.toContain('ax-private-'); p.check()
    console.log('AX3-STICKY ' + fallback + ' ' + line)
  })
  test.each([['credential-scan', 'credential-detector'], ['credential-detector', 'credential-scan']] as const)(
    'ax sticky detector and scan precedence is independent of observation order (%s then %s)', (first, second) => {
      const { createBotRetentionTrace } = require('./real-agent/bot-failure-evidence.ts')
      const observed: string[] = [], trace = createBotRetentionTrace((kind: string) => observed.push(kind))
      const firstError = new Error('ordinary-first'), secondError = new Error('ordinary-second'), laterError = new Error('ordinary-later')
      trace.note(firstError, first); trace.note(secondError, second)
      try { trace.at('stage-sink', () => { throw laterError }) } catch (error) { expect(error).toBe(laterError) }
      expect(trace.failure(laterError)).toBe('credential-scan')
      expect(observed).toEqual(['credential-scan'])
    })
  test('ax typed scan cause outranks a different fallback exception without matching its text', () => {
    const { createBotRetentionTrace } = require('./real-agent/bot-failure-evidence.ts')
    const kinds: string[] = [], trace = createBotRetentionTrace((kind: string) => kinds.push(kind))
    const scanError = new Error('redactor-execution'), fallbackError = new Error('credential-detector')
    try { trace.at('credential-scan', () => { throw scanError }) } catch { /* Real scan call boundary. */ }
    try { trace.at('redactor-execution', () => { throw fallbackError }) } catch { /* Different fallback error. */ }
    expect(trace.failure(fallbackError)).toBe('credential-scan')
    expect(kinds).toEqual(['credential-scan'])
    const untyped = createBotRetentionTrace()
    expect(untyped.failure(new Error('credential-scan'))).toBe('unknown')
  })
  function axPopulation(kind: string) {
    const expected = Array.from({ length: 6 }, (_, n) => ({ method: 'chat.postMessage' as const, label: 'codex78', channel: n < 3 ? 'C0CODEX78' : 'D0CODEX78',
      thread: '1.' + String(n + 1).padStart(6, '0'), text: 'ax expected ' + n, since: 900, until: 1100 }))
    const records: any[] = expected.map(e => ({ event: 'api', method: e.method, label: e.label, channel: e.channel, thread_ts: e.thread,
      text: e.text, answer: 'ok', server_post: false, ts: new Date(1000).toISOString() }))
    if (kind === 'deficit') records.pop()
    else if (kind === 'over-limit') {
      const { BOT_OUTPUT_COUNT_MAX } = require('./real-agent/codex-bot-catalogue.ts')
      while (records.length <= BOT_OUTPUT_COUNT_MAX) records.push({ ...records[0], text: 'unregistered output' })
    } else records.push({ ...records[0], text: kind === 'notice' ? 'unregistered server notice' : 'additional model response',
      answer: kind === 'failed' ? 'failed' : 'ok', server_post: kind === 'notice',
      ...(kind === 'file' ? { method: 'files.completeUploadExternal' } : {}),
      ...(kind === 'peer' ? { label: 'peer78', thread_ts: null, channel: 'C0PEER78' } : {}),
      ...(kind === 'other-poster' ? { label: 'other78', thread_ts: null } : {}),
      ...(kind === 'missing-marker' ? { server_post: undefined, thread_ts: null } : {}),
      ...(kind === 'dm' ? { channel: 'D0CODEX78', thread_ts: null } : {}) })
    return { expected, records }
  }
  function axRouting(cache: any, records: any[], outputs: any[], leg = 'delivery-strict') {
    const inputs = outputs.map(e => ({ key: 'codex78', channel: e.channel, ts: e.thread, accepted: true }))
    const journals = inputs.map(e => ({ kind: 'accepted', source: 'slack', channel: e.channel, ts: e.ts }))
    return evaluate(`${variable('rememberPopulation')}; ${variable('checkRouting')}; return checkRouting`, {
      proof, privateOutputs: () => outputs, key: 'codex78', dir: '/private/codex-bot', state: '/private/state', join,
      ownJournal: () => journals, receipts: { receiptJournal: () => [] }, slack: () => records,
      json: (path: string) => path.endsWith('inputs.json') ? inputs : outputs,
      facts: () => cache, rememberFacts: (patch: object) => Object.assign(cache, patch), process: { env: { BOT_DIAGNOSTIC_LEG: leg } },
    })
  }
  test.each(['notice', 'failed', 'model', 'peer', 'other-poster', 'missing-marker', 'dm', 'file', 'deficit', 'over-limit'])('ax actual routing/owner/host retain %s population before drain', async kind => {
    const f = axPopulation(kind), cache: any = { phase: 'delivery-strict', leg: 'delivery-strict', row: null, rollout: null }
    const route = axRouting(cache, f.records, f.expected)
    expect(() => route()).toThrow('unexpected-output-count')
    const firstPopulation = structuredClone(cache.population)
    const { BOT_OUTPUT_COUNT_MAX, BOT_OUTPUT_OVER_LIMIT, BOT_UNMATCHED_OUTPUT_MAX } = require('./real-agent/codex-bot-catalogue.ts')
    const actualCount = kind === 'deficit' ? 5 : kind === 'over-limit' ? BOT_OUTPUT_OVER_LIMIT : 7
    const expectedPost = { method: kind === 'file' ? 'completeUploadExternal' : 'postMessage',
      result: kind === 'failed' ? 'failed' : 'ok',
      poster: kind === 'notice' ? 'server' : kind === 'peer' ? 'peer' : ['other-poster', 'missing-marker'].includes(kind) ? 'other' : 'codex-bot',
      noticeKind: kind === 'notice' ? 'unrecorded' : null,
      destination: kind === 'peer' ? 'other' : kind === 'dm' ? 'expected-dm' : 'expected-channel' }
    expect(firstPopulation).toEqual({ outputCount: actualCount, expectedOutputCount: 6, outputBreakdown: {
      matched: kind === 'deficit' ? 5 : 6,
      unmatched: kind === 'deficit' ? [] : kind === 'over-limit' ? Array.from({ length: BOT_UNMATCHED_OUTPUT_MAX }, () => expectedPost) : [expectedPost],
      omitted: kind === 'over-limit' ? BOT_OUTPUT_COUNT_MAX + 1 - 6 - BOT_UNMATCHED_OUTPUT_MAX : 0,
    } })
    const p = producer(() => cache, '', 'unexpected-output-count\n')
    await p.owner('prepare', []); await p.owner('watch-launch', []); await p.owner('launched', [])
    await p.owner('failure-snapshot', ['delivery-strict', 'leg'])
    f.records.push({ ...f.records[0], text: 'cleanup traffic' }); f.expected.pop()
    expect(() => route()).toThrow('unexpected-output-count')
    expect(cache.population).toEqual(firstPopulation)
    cache.phase = 'tools'; cache.leg = 'tools'
    p.report.retentionFailure('stage-window'); p.report.retentionFailure('unknown')
    p.report('finish', 'bridge-fail', 'owner-handler-retention')
    const line = project(p.lines), value = JSON.parse(p.lines[0].slice('real-agent-failure-evidence: '.length)).snapshot
    expect(value).toMatchObject({ version: 6, ...firstPopulation, leg: 'delivery-strict' })
    expect(line).toContain('retentionFailureClass=stage-window')
    expect(line).toContain('expectedOutputCount=6')
    expect(line).toContain('matchedOutput=' + firstPopulation.outputBreakdown.matched)
    expect(line).toContain('omittedOutput=' + firstPopulation.outputBreakdown.omitted)
    if (kind === 'deficit') expect(line).toContain('outputCount=5')
    else if (kind === 'over-limit') expect(line).toContain('outputCount=over-limit')
    else expect(line).toContain('outputCount=7')
    if (kind !== 'deficit') expect(line).toContain(`${expectedPost.method}:${expectedPost.result}:${expectedPost.poster}:${expectedPost.noticeKind ?? 'none'}:${expectedPost.destination}`)
    for (const marker of ['unregistered server notice', 'additional model response', 'cleanup traffic', 'ax expected']) expect(line).not.toContain(marker)
    p.check(); console.log('AX2-POP ' + kind + ' ' + line)
  })
  test('ax the first population frame survives cleanup before its first publication', () => {
    const f = axPopulation('notice'), cache: any = { row: null, rollout: null, phase: 'delivery-strict', leg: 'delivery-strict' }
    expect(() => axRouting(cache, f.records, f.expected)()).toThrow('unexpected-output-count')
    cache.phase = 'gate'; cache.leg = 'exit'
    const p = producer(cache, '', 'reaction-binding-invalid\n')
    p.report('abort')
    expect(project(p.lines)).toContain('leg=delivery-strict botReason=unexpected-output-count')
    expect(project(p.lines)).toContain('mode=deliver ')
    expect(project(p.lines)).toContain('outputCount=7 expectedOutputCount=6')
    p.check()
  })
  test('ax notice, model and peer records stay distinct without body inference', () => {
    const observed = ['notice', 'model', 'peer'].map(kind => {
      const f = axPopulation(kind), cache: any = {}
      expect(() => axRouting(cache, f.records, f.expected)()).toThrow('unexpected-output-count')
      return cache.population.outputBreakdown.unmatched[0]
    })
    expect(observed.map(row => row.poster)).toEqual(['server', 'codex-bot', 'peer'])
    expect(observed.map(row => row.noticeKind)).toEqual(['unrecorded', null, null])
    expect(observed.map(row => row.destination)).toEqual(['expected-channel', 'expected-channel', 'other'])
  })
  test('ax a population failure outside a leg keeps counts without inventing a failed leg', () => {
    const f = axPopulation('notice'), cache: any = { row: null, rollout: null, leg: 'exit', phase: 'gate' }
    expect(() => axRouting(cache, f.records, f.expected, 'exit')()).toThrow('unexpected-output-count')
    const p = producer(cache); p.report('abort')
    expect(project(p.lines)).toContain('mode=observe ')
    expect(project(p.lines)).toContain('leg=none botReason=none')
    expect(project(p.lines)).toContain('outputCount=7 expectedOutputCount=6')
    p.check()
  })
  test('ax unrelated failures have null counts and corrupt population counts cannot be normalized', () => {
    const f = axPopulation('notice'), cache: any = { leg: 'delivery-strict', phase: 'delivery-strict', row: null, rollout: null }
    expect(() => axRouting(cache, f.records, f.expected)()).toThrow('unexpected-output-count')
    const unrelated = producer({ phase: 'delivery-strict', leg: 'delivery-strict', row: null, rollout: null }, '', 'reaction-binding-invalid\n'); unrelated.report('deliver')
    expect(project(unrelated.lines)).toContain('outputCount=none expectedOutputCount=none outputBreakdown=none')
    cache.population.outputCount = fakeToken(BOT_TOKEN_PREFIX, 'ax-private-count')
    const corrupt = producer(cache, '', 'unexpected-output-count\n'); corrupt.report('deliver')
    expect(corrupt.lines).toEqual([]); corrupt.check(); unrelated.check()
  })
  test('ax diagnostic callback failure preserves both original population verdicts', () => {
    const f = axPopulation('notice')
    expect(() => proof.verifyOutputPopulation(f.records, f.expected, () => { throw new Error(LEAK_SENTINEL) })).toThrow('unexpected-output-count')
    f.records.pop()
    let called = false
    proof.verifyOutputPopulation(f.records, f.expected, () => { called = true; throw new Error() })
    expect(called).toBe(false)
  })

})


describe('a5 six causes have distinct host-validated diagnostics', () => {
const repo = join(import.meta.dir, '..')
const proof = require(join(repo, 'tests/integration/fixtures/codex-bot-records.ts'))
const guards = require(join(repo, 'tests/real-agent/codex-guards.ts'))
const evidence = require(join(repo, 'tests/real-agent/bot-failure-evidence.ts'))
const auth = require(join(repo, 'ci-live/lib/codex-auth.ts'))
const { observeCodexLogin } = require(join(repo, 'ci-live/lib/codex-login-bridge.ts'))
const { trackCodexConsumers, CODEX_RELEASE } = require(join(repo, 'scripts/ci-run.ts'))
const { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys } = require(join(repo, 'src/codex-config-keys.ts'))
const { CODEX_PROFILE } = require(join(repo, 'src/agent-profiles.ts'))
const { emitCodexFailureSnapshot } = require(join(repo, 'tests/real-agent/ai-failure-diagnostics.ts'))
const snapshot = require(join(repo, 'tests/real-agent/codex-failure-snapshot.ts'))
const { codexFailureSnapshotLine } = require(join(repo, 'scripts/codex-auth-evidence.ts'))
const { syntheticGrants } = require(join(repo, 'tests/test-helpers/codex-driver-grants.ts'))
const { assertNoLeak, writtenFile } = require(join(repo, 'tests/test-helpers/credentials.ts'))
const { redactSlackLogText } = require(join(repo, 'src/slack-log-redaction.ts'))
const source = readFileSync(join(repo, 'tests/integration/fixtures/codex-bot-assertions.ts'), 'utf8')
const bridgeSource = readFileSync(join(repo, 'ci-live/lib/codex-login-bridge.ts'), 'utf8')
const retentionSource = readFileSync(join(repo, 'tests/real-agent/bot-failure-evidence.ts'), 'utf8')
const sf = ts.createSourceFile('owner.ts', source, ts.ScriptTarget.Latest, true)
function variable(name: string) {
  let result = ''
  function visit(node: any) { if (ts.isVariableDeclaration(node) && node.name.getText(sf) === name) result = 'const ' + node.getText(sf); ts.forEachChild(node, visit) }
  visit(sf); if (!result) throw new Error('missing extracted declaration'); return result
}
const declaration = (text: string, name: string) => {
  const tree = ts.createSourceFile('source.ts', text, ts.ScriptTarget.Latest, true)
  const found = tree.statements.find((node: any) => ts.isFunctionDeclaration(node) && node.name?.text === name)
  if (!found) throw new Error('missing source function: ' + name)
  return found.getText(tree).replace(/^export /, '')
}
const evaluate = (text: string, deps: any) => new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(text)} }`)(deps)
const instance = 'cscb_codex78', session = 'synthetic-session', model = 'gpt-6.1-sol'
const jsonl = (rows: any[]) => Buffer.from(rows.map(row => JSON.stringify(row) + '\n').join(''))
const callText = '<channel>synthetic exact diagnosis input</channel>'
function records() {
  const args = { chat_id: 'C0CODEX78', thread_ts: '1.000001', text: 'answer' }
  const rows: any[] = [
    { type: 'session_meta', timestamp: 0, payload: { id: session } },
    { type: 'event_msg', timestamp: 211, payload: { type: 'task_started', turn_id: 'turn-1' } },
    { type: 'turn_context', timestamp: 212, payload: { turn_id: 'turn-1', model } },
    { type: 'response_item', timestamp: 213, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: callText }] } },
    { type: 'response_item', timestamp: 220, payload: { type: 'function_call', namespace: 'mcp__slack_channel_router', name: 'reply', call_id: 'call-1', arguments: JSON.stringify(args) } },
    { type: 'event_msg', timestamp: 229, payload: { type: 'item_completed', thread_id: session, turn_id: 'turn-1', started_at_ms: 220, completed_at_ms: 229,
      item: { type: 'McpToolCall', id: 'call-1', server: 'slack-channel-router', tool: 'reply', arguments: args, status: 'completed',
        result: { content: [{ type: 'text', text: 'sent' }], isError: false }, duration: { secs: 0, nanos: 1000000 } } } },
    { type: 'response_item', timestamp: 230, payload: { type: 'function_call_output', call_id: 'call-1', output: [{ type: 'input_text', text: 'sent' }] } },
    { type: 'response_item', timestamp: 240, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] } },
    ...Array.from({ length: 99 }, (_, i) => ({ type: 'event_msg', timestamp: 241 + i, payload: { type: 'world_state', turn_id: 'turn-1' } })),
    { type: 'event_msg', timestamp: 340, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 0 } } } },
    { type: 'event_msg', timestamp: 350, payload: { type: 'task_complete', turn_id: 'turn-1' } },
  ]
  return rows
}

for (const fault of ['ordinary-verdict', 'partial-checkpoint', 'terminal-missing', 'retention-io', 'bad-config', 'publication-secret', 'observer', 'publication-io', 'owner-other', 'bad-config-early', 'publication-after-capture-zero', 'publication-after-capture-one']) {
  test('diagnosis actual owner/lifecycle: ' + fault, async () => {
    const root = scratch()
    try {
      const home = join(root, 'home'), dir = join(root, 'codex-bot'), mount = join(root, 'synthetic-mount'), stateDir = join(root, 'state')
      const publicRoot = join(root, 'public'), artifactRoot = join(publicRoot, evidence.BOT_FAILURE_DIRECTORY)
      for (const p of [home, dir, stateDir, publicRoot, artifactRoot, join(home, 'sessions'), join(root, 'work/codex78')]) mkdirSync(p, { recursive: true, mode: 0o700 })
      const grants = syntheticGrants('original', 'refreshed')
      writeFileSync(mount, JSON.stringify(grants.original), { mode: 0o600 })
      const scan = guards.createCodexScan(); scan.collect(auth.readCodexLogin(mount))
      const timeline: string[] = [], sites: string[] = [], output: string[] = [], checks: string[] = []
      const control = auth.createLoginControl({ uid: process.getuid!(), initial: auth.readCodexLogin(mount), host: () => auth.readCodexLogin(mount), unlock() { timeline.push('lease-release') } })
      const projection = encodeCodexHostConfigKeys([['model']])
      const tracker = trackCodexConsumers({ ...control, model, source: mount, hostConfigKeys: projection }, 'test-78-fmk-real-codex-bot.sh', 0)
      const bridge = tracker.control.start({ mount, home: (path: string) => ({ dir: path, close() {} }), _fsType: () => auth.TMPFS_MAGIC })
      let aborted = false
      class Wire extends EventEmitter {
        destroyed = false; response = ''; closed = false
        setEncoding() { return this }; setTimeout() { return this }
        write(value: string) { this.response += value; return true }
        end(value: string) { this.response += value; this.closed = true; return this }
        destroy() { this.destroyed = true; return this }
      }
      const handleClient = evaluate(`${declaration(bridgeSource, 'handleClient')}; return handleClient`, {
        TIMEOUT_MS: 30000, randomUUID, refusal: () => new Error(auth.CODEX_LOGIN_RECOVERY),
        validHome: (path: string) => path.startsWith('/') && !/[\x00-\x1f\x7f]/.test(path),
      })
      const requestCodexLogin = evaluate(`${declaration(bridgeSource, 'createLoginRequester')}; return createLoginRequester()`, {
        validRoot: (path: string) => path === '/tmp', validHome: (path: string) => path.startsWith('/'), CONTROL: 'inert', SOCKET: 'inert', join,
        refusal: () => new Error(auth.CODEX_LOGIN_RECOVERY), observeCodexLogin,
        createConnection: () => {
          const socket = new Wire()
          handleClient(socket, bridge, '/tmp', () => !aborted, () => timeline.push('sealed'), (site: string) => {
            sites.push(site); aborted = true; try { control.fail() } catch { /* actual sticky controller failure */ }
          })
          return socket
        },
        exchange: async (socket: Wire, message: string, activate = false) => {
          timeline.push('bridge:' + message.split('\n')[0])
          socket.response = ''
          socket.emit('data', message + (activate ? '\n' : ''))
          if (!activate) socket.emit('end')
          if (socket.destroyed || (!activate && socket.response !== 'ok')) throw new Error(auth.CODEX_LOGIN_RECOVERY)
          return socket.response.trim()
        },
      })
      const paths = { root, home, model }, work = join(root, 'work/codex78'), rolloutPath = join(home, 'sessions/rollout.jsonl')
      const rows = records(), bytes = jsonl(rows)
      expect(rows).toHaveLength(109); writeFileSync(rolloutPath, bytes, { mode: 0o600 })
      const binding = { instance, session, path: rolloutPath, bytes }
      const journal = [ { kind: 'accepted', seq: 1, source: 'slack', received_at: 190, channel: 'C0CODEX78', ts: '1.000001' },
        { kind: 'fixed', seq: 1, parts: [callText] },
        { kind: 'sent', seq: 1, part: 1, send_kind: 'text', at: 200, session_id: session, transcript_path: rolloutPath, transcript_size: 0 },
        { kind: 'delivered', seq: 1, part: 1, at: 214, receipt: { path: rolloutPath, offset: jsonl(rows.slice(0, 3)).length } } ]
      const f = proof.verifyBotReceipts({ instance, journal, bindings: [binding], parse: CODEX_PROFILE.deliveryTranscript.parseRecord,
        model, sends: [{ instanceId: instance, text: callText, at: 201 }] })
      expect(f.completions).toHaveLength(1)
      let verdictReason = ''
      try { proof.verifyReactions([], { label: 'codex78', channel: 'C0CODEX78', ts: '1.000001', queued: 'queued', delivered: 'delivered' }) }
      catch (error) { verdictReason = proof.botEvidenceFailureReason(error) }
      expect(verdictReason).toBe('reaction-binding-invalid')
      const row: any = { instance_id: instance, agent: 'codex', cwd: work, state: 'waiting', labels: { tag_prompt: '1' }, relay_mode: 'on', session_id: session, jsonl_path: rolloutPath }
      const known: any = { phase: 'delivery-strict', leg: 'delivery-strict', row: snapshot.projectCodexRowSummary(row, instance, work), rollout: null }
      const readNative = evaluate(`${variable('readNative')}; return readNative`, { proof, parse: CODEX_PROFILE.deliveryTranscript.parseRecord, snapshot, rememberFacts: (patch: any) => Object.assign(known, patch) })
      readNative(binding)
      const reportFailure = evaluate(`let failureReported = false; ${declaration(source, 'botFailureMode')}; ${variable('reportFailure')}; return reportFailure`, {
        facts: () => known, snapshot, captureProof: proof, read: readFileSync, join, paths, diagnostics: { emitCodexFailureSnapshot, emitCodexScanProbe }, scan, console: { log: (line: string) => output.push(line) },
      })
      const requestWithFailureSnapshot = evaluate(`${variable('requestWithFailureSnapshot')}; return requestWithFailureSnapshot`, { requestCodexLogin, reportFailure, snapshot })
      const observeWithFailureSnapshot = evaluate(`${variable('observeWithFailureSnapshot')}; return observeWithFailureSnapshot`, { observeCodexLogin, requestWithFailureSnapshot })
      const lifecycle = guards.createScratchCodexLifecycle({ root, home, stateDir: dir, scan, request: requestWithFailureSnapshot,
        observeLogin: observeWithFailureSnapshot, _fsType: () => auth.TMPFS_MAGIC, hostProjection: projection, checkConfigKeys: checkCodexScratchConfigKeys,
        receiptInstance: instance, consumer: () => 'test-78-fmk-real-codex-bot.sh:0:' + instance,
        onCheck: (checkpoint: string, value: object) => checks.push('recorded: codex-auth-contract ' + JSON.stringify({ checkpoint, instance, ...value })) })
      writeFileSync(join(dir, 'bindings.json'), JSON.stringify([{ instance, session, path: rolloutPath }]), { mode: 0o600 })
      writeFileSync(join(root, 'bot-output.log'), 'FAIL: synthetic ordinary test verdict\n', { mode: 0o600 })
      const checkpoint: any = { kind: 'spawn', leg: 'delivery-strict', run: 'a'.repeat(24), version: CODEX_RELEASE.version, instance, session, path: rolloutPath,
        selectedAt: 100, calledAt: 100, returnedAt: 150, firstSeq: 1, textAt: 200, enterAt: 201, observedAt: 1000,
        input: { text: callText, sentAt: 201, offset: 0, until: ['partial-checkpoint', 'publication-after-capture-zero'].includes(fault) ? 200 : 1000 } }
      writeFileSync(join(root, 'bot-capture-spawn.json'), JSON.stringify(checkpoint), { mode: 0o600 })
      const pending = new Map<string, Map<string, string>>()
      const remap = (path: string) => path.replace('/test-results/', publicRoot + '/')
      const publish = evaluate(`${variable('publish')}; return publish`, {
        json: (path: string) => JSON.parse(readFileSync(path, 'utf8')), join, dir, paths, home, scan, checks, pending,
        reportFailure, requestWithFailureSnapshot, guard: { ...guards, readCodexCapture: guards.readCodexCapture }, captureProof: proof, read: readFileSync,
        mkdirSync: (path: string, opts: any) => {
          if (fault.startsWith('publication-after-capture-')) throw Object.assign(new Error('synthetic publication I/O refusal'), { code: 'EIO' })
          return mkdirSync(remap(path), opts)
        },
        bot: { exportBotEvidence: (entries: Map<string, Map<string,string>>, check: any) => evidence.exportBotEvidence(new Map([...entries].map(([path, files]) => [remap(path), files])), check) },
        process: { stdout: { write: (text: string) => { timeline.push('publish'); output.push(text) } } },
      })
      const retentionTree = ts.createSourceFile('retention.ts', retentionSource, ts.ScriptTarget.Latest, true)
      let rowBlock = ''
      const findRow = (node: any) => { if (ts.isVariableDeclaration(node) && node.name.getText(retentionTree) === 'row') rowBlock = 'const ' + node.getText(retentionTree); ts.forEachChild(node, findRow) }
      findRow(retentionTree); expect(rowBlock).not.toBe('')
      const owner = evaluate(`${declaration(source, 'createBotOwner')}; return createBotOwner`, {})(lifecycle, instance, 'authority', publish, async (args: string[], stopped: () => void) => {
        if (fault === 'retention-io') throw new Error('synthetic optional diagnostic I/O refusal')
        const rowRead = evaluate(`${rowBlock}; return row`, { binary: '/synthetic/ad', paths, join, name: 'exit', onStopped: () => { timeline.push('terminal:ended'); stopped() }, scan: scan.check,
          BOT_FAILURE_FILE_BYTES: evidence.BOT_FAILURE_FILE_BYTES, checkedScan: scan.check,
          Bun: { spawn: () => ({ stdout: new Blob([JSON.stringify({ ...row, state: fault === 'terminal-missing' ? 'missing' : 'ended' }) + '\n']).stream(), exited: Promise.resolve(0), kill() {} }) },
        })
        const files = new Map<string,string>()
        await evidence.captureBotFailureEvidence({ root, home: root, directory: join(artifactRoot, 'exit'), stateDir, shimLog: join(root, 'shim.log'),
          row: rowRead, redact: redactSlackLogText, scan: scan.check, stage: (name: string, text: string) => files.set(name, text) }, {})
        pending.set('/test-results/' + evidence.BOT_FAILURE_DIRECTORY + '/exit', files)
      }, reportFailure, requestWithFailureSnapshot.origin)
      let connect!: (socket: any) => void, serverClosed = false
      const proc = { exitCode: 0 }
      const serve = evaluate(`${declaration(source, 'serveBotLogin')}; return serveBotLogin`, {
        createServer: (_opts: any, cb: any) => { connect = cb; return { close() { serverClosed = true }, on() {}, listen(_path: string, cb: () => void) { cb() } } },
        join, writeFileSync, process: proc, console: { log: (line: string) => output.push(line) },
      })
      serve(root, owner, lifecycle.reject, reportFailure, () => requestWithFailureSnapshot.origin('owner-handler-other'))
      const rpc = async (op: string, args: string[] = []) => {
        timeline.push('owner:' + op)
        return await new Promise<string|undefined>(resolve => {
          const handlers = new Map<string, (...args: any[]) => void>()
          connect({ setTimeout() {}, on(name: string, fn: any) { handlers.set(name, fn) }, end(text: string) { resolve(text) }, destroy() { resolve(undefined) } })
          handlers.get('data')!(JSON.stringify([op, ...args])); handlers.get('end')!()
        })
      }
      expect(await rpc('prepare')).toBe('ok'); expect(await rpc('watch-launch')).toBe('ok'); expect(await rpc('launched')).toBe('ok')
      writeFileSync(join(home, 'replacement'), JSON.stringify(grants.refreshed), { mode: 0o600 }); renameSync(join(home, 'replacement'), join(home, 'auth.json'))
      if (fault === 'observer') unlinkSync(join(home, 'auth.json'))
      if (['bad-config', 'bad-config-early'].includes(fault)) writeFileSync(join(home, 'config.toml'), 'unreviewed_key = true\n', { mode: 0o600 })
      if (fault !== 'bad-config-early') {
        proof.recordBotAssertion(root, 'delivery-strict', 'native-not-idle', '101-1')
        proof.recordBotAssertion(root, 'delivery-strict', null, '101-1')
        proof.recordBotAssertion(root, 'delivery-strict', verdictReason)
      }
      if (fault !== 'bad-config-early') {
        await rpc('failure-snapshot', ['delivery-strict', 'leg'])
        proof.recordBotAssertion(root, 'delivery-strict', 'completion-chain-invalid')
        await rpc('failure-snapshot', ['tools', 'leg'])
      }
      const legCode = source.slice(source.indexOf("    } else if (command === 'leg') {") + "    } else if (command === 'leg') {".length, source.indexOf("    } else if (command === 'final') {"))
      expect(await rpc('leg', ['delivery-strict'])).toBe(['bad-config', 'bad-config-early', 'observer'].includes(fault) ? undefined : 'ok')
      if (!serverClosed) {
        for (const leg of proof.BOT_LEGS) evaluate(legCode, { proof, args: [leg, leg === 'delivery-strict' ? '1' : '0'],
          read: readFileSync, join, dir, paths, appendFileSync, console: { error() {}, log() {} } })
        let finalReason = ''
        try { proof.verifyLegs(readFileSync(join(dir, 'legs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))) }
        catch (error) { finalReason = proof.botEvidenceFailureReason(error) }
        expect(finalReason).toBe('required-leg-failed')
        expect(await rpc('server-stopped', ['authority'])).toBe('ok')
        await rpc('retain', ['', '/test-results/' + evidence.BOT_FAILURE_DIRECTORY + '/exit'])
        if (!serverClosed) {
          if (fault === 'owner-other') await rpc('selector')
          if (fault === 'publication-io') writeFileSync(join(dir, 'bindings.json'), '{', { mode: 0o600 })
          if (fault === 'publication-secret') writeFileSync(join(root, 'bot-output.log'), grants.refreshed.tokens.access_token, { mode: 0o600 })
          if (!serverClosed) await rpc('abort', ['authority'])
        }
      }
      let certified = false
      try { control.collect(); await requestCodexLogin('/tmp', 'seal', '/tmp'); control.postcheck(); await control.close({ retire: async () => { timeline.push('retired'); return true }, scan: async () => { scan.check(output.join('\n')); return true } }); certified = true }
      catch { timeline.push('seal-collect/withhold') }
      const receiptFile = join(artifactRoot, 'receipt-capture/receipts.json')
      const saved = existsSync(receiptFile) ? JSON.parse(readFileSync(receiptFile, 'utf8')) : null
      const line = codexFailureSnapshotLine('test-78-fmk-real-codex-bot.sh', new Set(), (pattern: RegExp, accept: (line: string) => boolean) => output.flatMap(s => s.split('\n')).filter(s => pattern.test(s)).every(accept))
      const result = { fault, records: rows.length, ordinaryVerdict: verdictReason, F_basic_receipt_passed: f.parts === 1,
        snapshot: line, requests: timeline, sites, certified, receiptsPreserved: !!saved, nativeVerdict: saved?.nativeVerdict ?? null,
        captures: saved?.captures?.length ?? 0, coverage: saved?.coverage ?? null, refreshPersisted: readFileSync(mount).equals(Buffer.from(JSON.stringify(grants.refreshed))) }
      assertNoLeak({ result, output, exported: writtenFile(publicRoot) })
      const origin = ({ 'terminal-missing': 'finish-refused', 'retention-io': 'owner-handler-retention',
        'bad-config': 'owner-handler-lifecycle', 'bad-config-early': 'owner-handler-lifecycle', 'publication-secret': 'publication-scan', 'observer': 'observer',
        'publication-io': 'owner-handler-publication', 'owner-other': 'owner-handler-stopped-selector',
        'publication-after-capture-zero': 'owner-handler-publication', 'publication-after-capture-one': 'owner-handler-publication' } as Record<string, string>)[fault] ?? 'none'
      const count = ['ordinary-verdict', 'publication-after-capture-one'].includes(fault) ? '1' : ['partial-checkpoint', 'publication-after-capture-zero'].includes(fault) ? '0' : 'none'
      expect(line).toBe('codex-failure-snapshot: test-78 mode=deliver reason=unclassified-harness-error errorClass=other' +
        ' state=waiting lastRecordKind=task_complete recordCount=109 leg=delivery-strict' +
        ` botReason=${fault === 'bad-config-early' ? 'evidence-unavailable-or-rejected' : 'reaction-binding-invalid'}` +
        ` origin=${origin} captureCount=${count} ownerOp=${origin.startsWith('owner-handler-') ? fault === 'owner-other' ? 'selector' : fault === 'retention-io' ? 'retain' : fault.startsWith('bad-config') ? 'leg' : 'abort' : 'none'} outputCount=none expectedOutputCount=none outputBreakdown=none retentionFailureClass=${origin === 'owner-handler-retention' ? 'unknown' : 'none'}` +
        (fault === 'publication-secret' ? ' scanRefusal=known-literal scanArtifact=other scanField=access scanLength=32-63 scanLine=1'
          : ' scanRefusal=none scanArtifact=none scanField=none scanLength=none scanLine=none') + ' scanProbe=none headerAccount=absent headerUser=absent ' + (fault === 'publication-secret' ? 'scanMatchCount=1 scanMatchSet=other:access:known-literal:32-63' : 'scanMatchCount=0 scanMatchSet=none'))
      if (fault.startsWith('publication-after-capture-')) {
        const events = output.filter(line => line.startsWith('real-agent-failure-evidence: '))
          .map(line => JSON.parse(line.slice('real-agent-failure-evidence: '.length)).snapshot)
        expect(events.map(event => event.boundary)).toEqual(['failure', 'capture', 'bridge-fail'])
        expect(events[1].captureCount).toBe(Number(count)); expect(events[2].captureCount).toBeNull()
        expect(result.refreshPersisted).toBe(true)
      }
      console.log('A6-CONTROL ' + fault + ' ' + line)
      if (['ordinary-verdict', 'partial-checkpoint'].includes(fault)) {
        expect(certified).toBe(true); expect(saved.nativeVerdict).toBe('FAIL'); expect(sites).toEqual([])
        expect(result.refreshPersisted).toBe(true); expect(saved.captures.length).toBe(fault === 'ordinary-verdict' ? 1 : 0)
      } else { expect(certified).toBe(false); expect(saved).toBeNull(); expect(sites[0]).toBe('bridge-client-fail') }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
}

})

// d1 journal projection is exercised through the actual retention boundary.
test('d1 retains only the closed helper journal, without planted fields or values', async () => {
  const f = setup(), name = join(f.root, proof.BOT_GOAL_HELPER_FILE)
  const rows = [{ outcome:'helper-accepted', at:1000, instance:'cscb_codex78' }]
  writeFileSync(name, jsonLines(rows))
  await captureBotFailureEvidence(f.options, {})
  expect(JSON.parse(tree(f.options.directory)['goal-helper.json'])).toEqual(rows)
  assertNoLeak({ files:writtenFile(f.options.directory) })
  rmSync(f.options.directory,{recursive:true})
  writeFileSync(name,jsonLines([{...rows[0],args:[fakeToken('', 'd1-private-argument')],env:fakeToken('', 'd1-private-env'),path:'/private/'+LEAK_SENTINEL}]))
  const result=await captureBotFailureEvidence(f.options,{})
  expect(result.incomplete).toBe(true)
  expect(JSON.parse(tree(f.options.directory)['goal-helper.json'])).toEqual({unavailable:true})
  assertNoLeak({ files:writtenFile(f.options.directory),result })
})
