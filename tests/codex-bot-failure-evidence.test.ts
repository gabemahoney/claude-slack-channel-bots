/** Synthetic failure diagnostics/transport only; no Docker, AD or native agent. */
import { afterEach, describe, expect, test } from 'bun:test'
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { readCodexLogin } from '../ci-live/lib/codex-auth.ts'
import { createCodexScan } from './real-agent/codex-guards.ts'
import { exportBotEvidence } from './real-agent/bot-failure-evidence.ts'
import { expectCredentialSafeRefusal, syntheticGrants } from './test-helpers/codex-driver-grants.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'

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
    if (ts.isVariableDeclaration(node) && ['ownJournal', 'checkRouting'].includes(node.name.getText(source)))
      declarations.set(node.name.getText(source), 'const ' + node.getText(source))
    ts.forEachChild(node, visit)
  }
  visit(source)
  expect(declarations.size).toBe(2)
  const run = new Function('return ' + ts.transpile(`(function(receipts, state, key, proof, slack, json, dir, join) {
let observedJournal
${declarations.get('ownJournal')}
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
${declaration('bot_assert')}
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
