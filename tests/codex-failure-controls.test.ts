import { diagnosticDriverFunction } from './test-helpers/codex-diagnostic-driver.ts'
/** b.tkq: offline controls execute the real assertion sites and scenario catch.
 * No image entrypoint, native agent, AD binary, credentials or network. */
import { describe, expect, test } from 'bun:test'
import ts from 'typescript'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AgentDirectorError, ErrClientClosed, ErrBunVersionTooOld, ErrConsumerSignal,
  ErrCallTimeout, ErrUnknownErrorName, ErrSystemInstallNotFound, ErrSystemInstallTooOld,
  ErrSystemInstallUnreachable, ErrCallerCwdUnreachable, ErrSystemInstallDisappeared, ErrCwdMissing,
  ErrCwdNotAPath, ErrCwdNotFound, ErrCwdNotADirectory, ErrRelayModeInvalid,
  ErrSpawnDeniedFlag, ErrReservedEnvKey, ErrExperimentalAgentDisabled, ErrAgentCapabilityUnsupported,
  ErrModelMissing, ErrAgentSettingRefused, ErrHostCredentialMissing, ErrPermissionRulesRefused, ErrLaunchGuardRefused,
  ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch, ErrPermissionsUnsupported,
  ErrInstanceIdCollision, ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong,
  ErrSpawnNotFound, ErrTmuxNotAvailable, ErrTmuxSessionCreate, ErrTmuxSendKeys,
  ErrTmuxCaptureFailed, ErrTmuxUnresponsive, ErrTmuxSessionConflict, ErrTmuxKillFailed,
  ErrSpawnNotInteractive, ErrSubmissionUnconfirmed, ErrSendKeysWhileRelayed, ErrCantSend,
  ErrDeliveryUnsupported, ErrDeliveryMissing, ErrSendAcceptedForceFailed, ErrSpawnNotPausable,
  ErrPauseTimeout, ErrListInvalidLabel, ErrTemplateNameUnsafe, ErrTemplateNotFound,
  ErrTemplateMalformed, ErrTemplateExists, ErrTemplateAgentMissing, ErrProbeUnsupported,
  ErrSpawnNotResumable, ErrResumeFromMismatch, ErrSessionInUse, ErrNoSessionId, ErrJsonlMissing, ErrJsonlNeverWritten,
  ErrRelayModeOff, ErrRelayFallenBack, ErrPaneChanged, ErrPaneAnswerInProgress,
  ErrClaimTooSoon, ErrDialogMaybeOpen, ErrCodexTurnErrored, ErrInvalidDecision,
  ErrNoOpenPermissionRequest, ErrAlreadyDecided, ErrPermissionRequestNotFound, ErrAmbiguousRequest,
  ErrStoreBusy, ErrMissingRequestToken, ErrInvalidFlags, ErrInvalidNotes, ErrTooManyIds,
  ErrConfigMalformed, ErrStoreOpen, ErrSchemaMismatch, ErrSchemaMigrationRequired,
  ErrOldLayout, ErrUnknownVerb, ErrJSONMarshal, ErrTrailWrite,
  ErrInternal, ErrRowChanged, ErrTemplateUnreadable,
} from 'agent-director'
import * as evidence from './real-agent/codex-evidence.ts'
import * as oracle from './real-agent/codex-ai.ts'
import { buildTagParts, TAG_MAX_BYTES_MACOS } from '../src/tag-wrapper.ts'
import * as gate from './real-agent/codex-gate.ts'
import * as crashProtocol from './real-agent/codex-crash-barrier.ts'
import { under, codexRetirementCheckpoint } from './real-agent/codex-guards.ts'
import * as observation from './integration/fixtures/real-observations.ts'
import { isAdErrorInstance } from '../src/ad-error-class.ts'
import { assertNoLeak, LEAK_SENTINEL, writtenFile } from './test-helpers/credentials.ts'

const transport = {
  AgentDirectorError, ErrClientClosed, ErrBunVersionTooOld, ErrConsumerSignal,
  ErrCallTimeout, ErrUnknownErrorName, ErrSystemInstallNotFound, ErrSystemInstallTooOld,
  ErrSystemInstallUnreachable, ErrCallerCwdUnreachable, ErrSystemInstallDisappeared, ErrCwdMissing,
  ErrCwdNotAPath, ErrCwdNotFound, ErrCwdNotADirectory, ErrRelayModeInvalid,
  ErrSpawnDeniedFlag, ErrReservedEnvKey, ErrExperimentalAgentDisabled, ErrAgentCapabilityUnsupported,
  ErrModelMissing, ErrAgentSettingRefused, ErrHostCredentialMissing, ErrPermissionRulesRefused, ErrLaunchGuardRefused,
  ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch, ErrPermissionsUnsupported,
  ErrInstanceIdCollision, ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong,
  ErrSpawnNotFound, ErrTmuxNotAvailable, ErrTmuxSessionCreate, ErrTmuxSendKeys,
  ErrTmuxCaptureFailed, ErrTmuxUnresponsive, ErrTmuxSessionConflict, ErrTmuxKillFailed,
  ErrSpawnNotInteractive, ErrSubmissionUnconfirmed, ErrSendKeysWhileRelayed, ErrCantSend,
  ErrDeliveryUnsupported, ErrDeliveryMissing, ErrSendAcceptedForceFailed, ErrSpawnNotPausable,
  ErrPauseTimeout, ErrListInvalidLabel, ErrTemplateNameUnsafe, ErrTemplateNotFound,
  ErrTemplateMalformed, ErrTemplateExists, ErrTemplateAgentMissing, ErrProbeUnsupported,
  ErrSpawnNotResumable, ErrResumeFromMismatch, ErrSessionInUse, ErrNoSessionId, ErrJsonlMissing, ErrJsonlNeverWritten,
  ErrRelayModeOff, ErrRelayFallenBack, ErrPaneChanged, ErrPaneAnswerInProgress,
  ErrClaimTooSoon, ErrDialogMaybeOpen, ErrCodexTurnErrored, ErrInvalidDecision,
  ErrNoOpenPermissionRequest, ErrAlreadyDecided, ErrPermissionRequestNotFound, ErrAmbiguousRequest,
  ErrStoreBusy, ErrMissingRequestToken, ErrInvalidFlags, ErrInvalidNotes, ErrTooManyIds,
  ErrConfigMalformed, ErrStoreOpen, ErrSchemaMismatch, ErrSchemaMigrationRequired,
  ErrOldLayout, ErrUnknownVerb, ErrJSONMarshal, ErrTrailWrite,
  ErrInternal, ErrRowChanged, ErrTemplateUnreadable,
}

const source = fs.readFileSync(new URL('./real-agent/codex-delivery.ts', import.meta.url), 'utf8')
const tree = ts.createSourceFile('codex-delivery.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
const functions = tree.statements.filter(ts.isFunctionDeclaration)
const scenario = tree.statements.filter(ts.isTryStatement).at(-1)!
const catchBody = scenario.catchClause!.block.statements.map(n => n.getText(tree)).join('\n')
const session = `private-session-${LEAK_SENTINEL}`, wrongValue = `private-row-${LEAK_SENTINEL}`
const text = '<channel user_id="U0REAL">ordinary body</channel>', model = 'synthetic-model'
const transpiler = new Bun.Transpiler({ loader: 'ts' })
// The facade's real named re-exports define the diagnostic boundary. Keep the
// client's larger constructor inventory below to exercise excluded classes too.
const facadeSource = fs.readFileSync(new URL('../src/agent-director-errors.ts', import.meta.url), 'utf8')
const facadeTree = ts.createSourceFile('agent-director-errors.ts', facadeSource, ts.ScriptTarget.Latest, true)
const facadeNames = new Set(facadeTree.statements.filter(ts.isExportDeclaration).flatMap(statement =>
  statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === 'agent-director'
    && statement.exportClause && ts.isNamedExports(statement.exportClause)
    ? statement.exportClause.elements.map(element => element.name.text) : []))
const diagnosticConstructors = Object.fromEntries([...facadeNames].map(name => [name, (transport as any)[name]]))
// Helpers do not exist on the unfixed tree. Keep baseline-executable controls
// independent of their import; the separate helper controls below require it.
const helperURL = new URL('./real-agent/codex-failure.ts', import.meta.url)
const failure: any = fs.existsSync(helperURL) ? await import(helperURL.href) : {}
const snapshotURL = new URL('./real-agent/codex-failure-snapshot.ts', import.meta.url)
const failureSnapshot: any = fs.existsSync(snapshotURL) ? await import(snapshotURL.href) : {}

function declaration(name: string) {
  const node = functions.find(f => f.name?.text === name)
  if (!node) throw new Error(`missing real driver function: ${name}`)
  return node.getText(tree).replaceAll("await import('./codex-ai.ts')", 'deps.oracle')
}
/** Extract the actual guarding statement, preserving the predicate and throw.
 * English messages locate syntax only; they never classify an error. */
function assertion(message: string) {
  let result: ts.Node | undefined
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) && n.text === message) {
      let p: ts.Node = n
      while (p.parent && !ts.isThrowStatement(p)) p = p.parent
      if (!ts.isThrowStatement(p)) return
      result = ts.isIfStatement(p.parent) && p.parent.thenStatement === p ? p.parent : p
    }
    ts.forEachChild(n, visit)
  }
  visit(tree)
  if (!result) throw new Error(`missing real assertion: ${message}`)
  return result.getText(tree)
}
function safeOutput(value: unknown) {
  assertNoLeak(value)
  const encoded = JSON.stringify(value)
  for (const privateText of [session, wrongValue, 'private-path-without-token', 'private-session-without-token', 'private-row-without-token']) {
    expect(encoded).not.toContain(privateText)
  }
}
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'codex-failure-')))
  const codexHome = join(root, 'home/.codex'), work = join(root, 'work')
  fs.mkdirSync(join(codexHome, 'sessions'), { recursive: true }); fs.mkdirSync(work)
  const path = join(codexHome, 'sessions', `private-path-without-token-${LEAK_SENTINEL}.jsonl`)
  const row: any = { instance_id: 'cscb_synthetic', agent: 'codex', labels: { tag_prompt: '1' }, relay_mode: 'on', cwd: work,
    jsonl_path: path, session_id: session, state: 'working' }
  const native = (type: string, payload: unknown, at = 1001) => ({ type, payload, timestamp: new Date(at).toISOString() })
  const rows = [native('session_meta', { id: session }, 0), native('event_msg', { type: 'task_started', turn_id: 'own-turn' }),
    native('turn_context', { model, turn_id: 'own-turn' }),
    native('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }),
    native('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ status: 'received' }) }] }, 1002),
    native('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 5, output_tokens: 2, cached_input_tokens: 0 } } }, 1003),
    native('event_msg', { type: 'task_complete', turn_id: 'own-turn' }, 1004)]
  const bytes = () => Buffer.from(rows.map(r => JSON.stringify(r) + '\n').join(''))
  fs.writeFileSync(path, bytes())
  return { root, codexHome, work, path, row, rows, bytes, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}
type Fixture = ReturnType<typeof fixture>
type RecordValue = { label: string; value: any }
async function capture(f: Fixture, action: string, options: { functions?: string[]; deps?: Record<string, any>; setup?: string; advanceSleep?: (ms: number) => number; onLog?: (line: string) => void } = {}) {
  let clock = 1100, reads = 0
  const stdout: string[] = [], stderr: string[] = [], records: RecordValue[] = [], redacted: string[] = []
  const client = { get: async () => { reads++; return structuredClone(f.row) }, sendKeys: async () => ({}), kill: async () => ({}),
    findMissing: async () => ({}), spawn: async () => ({}), close: async () => {} }
  const item = { fixed: { parts: [text] }, records: [{ kind: 'sent', part: 1, session_id: session, transcript_size: 0, at: 1000 }] }
  const deps: any = { ...fs, join, under, transport, evidence, oracle, crashProtocol, observation, failure, failureSnapshot,
    ...failure, ...failureSnapshot, codexRetirementCheckpoint, isAdErrorInstance, diagnosticConstructors,
    paths: { root: f.root, model }, stateDir: f.root, codexHome: f.codexHome, work: f.work,
    client, nativeRollouts: new Map(), liveInstances: new Set(),
    queue: { item: () => item }, receivedItem: () => {}, preparation: { prepare: async () => {} },
    process: { argv: ['bun', 'driver', 'ai'], env: {}, exitCode: 0 },
    console: { log: (s: string) => { stdout.push(s); const match = /^recorded: codex-(\S+) (.*)$/.exec(s); if (match) records.push({ label: match[1]!, value: JSON.parse(match[2]!) }); options.onLog?.(s) }, error: (s: string) => stderr.push(s) },
    Date: { now: () => clock }, Bun: { sleep: async (ms: number) => { clock += options.advanceSleep ? options.advanceSleep(ms) : ms } },
    ...options.deps }
  deps.rawRecords = []
  deps.pendingOutput = { push: deps.console.log }
  deps.stopUncertain = false
  deps.finishLogin = async () => {}
  // Record uses the production redactor, with an explicit empty environment;
  // private noncredential values must be excluded by projection, not masking.
  deps.observation = { redactRealObservation: (s: string, env: Record<string, string>) => {
    redacted.push(s); return observation.redactRealObservation(s, env)
  } }
  const names = new Set(['record', 'crashError', 'crashCheckpoint', 'throwFatalOracle', 'latchFatalOracle', 'currentFailureSnapshot', 'retainCaughtFailure', ...(options.functions ?? [])])
  const program = `let stage = 'synthetic-check', aiCase, fatalOracle, lastKey = null, instance = 'cscb_synthetic';
    let crashProgress = { stage: 'startup', errors: 0 };
    let lastRow = null, lastRollout = null, retainedFailure = false;
    const failureContext = failure.createCodexFailureContext(diagnosticConstructors, deps.isAdErrorInstance);
    const key = 'synthetic', AC15_CASE = 'AC15', AC106_CASE = 'AC106';
    ${[...names].map(declaration).join('\n')}
    ${options.setup ?? ''}
    let caught;
    try { ${action} } catch (error) { caught = error; ${catchBody} }
    return { caught, stage, fatalOracle, exit: process.exitCode };`
  const result: { caught: any; stage: string; exit: number; fatalOracle: any } = await diagnosticDriverFunction('deps', `with (deps) { return ${transpiler.transformSync(`(async () => { ${program} })()`)} }`)(deps)
  expect(result.caught).not.toBeInstanceOf(ReferenceError)
  const output = { stdout, stderr, records }
  safeOutput(output)
  expect(JSON.stringify(output)).not.toContain(f.path)
  expect(redacted).toHaveLength(stdout.filter(s => s.startsWith('recorded:')).length)
  return { ...result, ...output, mode: deps.process.argv[2], reads, elapsed: clock - 1100 }
}
function mapped(result: Awaited<ReturnType<typeof capture>>, reason: string, detail: unknown = {}, errorClass = 'other') {
  expect(result.caught).toBeDefined()
  expect(result.exit).toBe(1)
  expect(result.records.filter(r => r.label === 'failure')).toEqual([{ label: 'failure', value: {
    stage: result.stage, key: null, errorClass, reason, detail,
  } }])
  const stop = result.mode === 'ai' ? failure.codexTrialStop(reason) : undefined
  expect(result.stderr).toEqual([...(stop ? [`recorded: codex-stop ${stop}`] : []), 'FAIL: codex-delivery: native evidence incomplete; inspect retained safe observations'])
}

describe('closed trial stop stages', () => {
  test.each([
    ['native-turn-invalid', 'turn-failed'], ['native-turn-failed', 'turn-failed'],
    ['observation-bound-exceeded', 'bound'], ['rollout-observation-bound-exceeded', 'bound'],
    ['crash-boundary-observation-bound-exceeded', 'bound'], ['read-back-differs', 'oracle'],
    ['oracle-rejected', 'oracle'], ['multipart-acknowledgement-mismatch', 'oracle'],
    ['queue-acceptance-missing', 'cscb'], ['production-wrapper-mismatch', 'cscb'],
    ['multipart-part-count-mismatch', 'cscb'], ['ad-get-failed', 'ad'],
    ['ad-row-identity-mismatch', 'ad'], ['scratch-lifecycle-unprepared', 'lifecycle'],
    ['unclassified-harness-error', undefined], [wrongValue, undefined],
  ])('%s maps only to %s', (reason, expected) => {
    expect(failure.codexTrialStop(reason)).toBe(expected)
  })

  test.each(['scenario', 'cleanup'] as const)('actual first failure remains latched through later cleanup (%s)', async phase => {
    const f = fixture()
    try {
      const r = await capture(f, `
        retainCaughtFailure(primary, phase === 'cleanup' ? 'cleanup: engine stop' : undefined);
        retainCaughtFailure(secondary, 'cleanup: auth contract');
        throw primary`, { deps: { phase, primary: failure.harnessError('native-turn-invalid'), secondary: new Error(wrongValue) } })
      expect(r.stderr.filter(line => line.startsWith('recorded: codex-stop'))).toEqual([
        `recorded: codex-stop ${phase === 'cleanup' ? 'cleanup' : 'turn-failed'}`,
      ])
      expect(r.exit).toBe(1)
    } finally { f.cleanup() }
  })
})

describe('actual poll, row and rollout throw sites', () => {
  describe('transient AD reads inside the existing poll bound (round 2)', () => {
    const retried = ['ErrStoreBusy', 'ErrCallTimeout', 'ErrTmuxUnresponsive']
    const waitingFunctions = ['poll', 'row', 'waiting']
    function retryRecord(r: Awaited<ReturnType<typeof capture>>, step: string, counts: Partial<Record<string, number>>) {
      const retries = { ErrStoreBusy: 0, ErrCallTimeout: 0, ErrTmuxUnresponsive: 0, ...counts }
      expect(r.records.filter(v => v.label === 'ad-retry')).toEqual([{ label: 'ad-retry', value: { step, retries } }])
      expect(r.stdout.filter(line => line.startsWith('recorded: codex-ad-retry '))).toEqual([
        `recorded: codex-ad-retry ${JSON.stringify({ step, retries })}`,
      ])
    }
    function noRetry(r: Awaited<ReturnType<typeof capture>>) {
      expect(r.records.filter(v => v.label === 'ad-retry' || v.label === 'bound')).toEqual([])
      expect(r.elapsed).toBe(0)
    }
    function snapshotFailure(f: Fixture, r: Awaited<ReturnType<typeof capture>>) {
      const path = join(f.root, 'failure-evidence/codex-failure-ai.json')
      assertNoLeak(writtenFile(path))
      const raw = fs.readFileSync(path, 'utf8')
      safeOutput(raw)
      expect(raw).not.toContain(f.path)
      const disk = failureSnapshot.readCodexFailureSnapshot(path)
      safeOutput(disk)
      expect(JSON.stringify(disk)).not.toContain(f.path)
      expect(disk.status).toBe('valid')
      const { errorClass, reason, detail } = r.records.find(v => v.label === 'failure')!.value
      expect(disk.value.failure).toEqual({ errorClass, reason, detail })
      return disk.value
    }
    describe('round 3 retire reads', () => {
      const sites = [
        ['retired rollout', 2],
        ['retired row state', 3],
      ] as const
      const cases = sites.flatMap(([step, first]) => retried.map(name => [step, first, name] as const))
      const retireFunctions = ['poll', 'row', 'rollout', 'retired', 'retire']
      const expectedRetired = { label: 'fixture', instance: 'cscb_synthetic', method: 'kill-and-find-missing', state: 'ended', retired: true }

      test.each(cases)('%s recovers after rejection at get %i: %s', async (step, first, name) => {
        const f = fixture(), error = adError(name)
        let gets = 0, kills = 0, finds = 0
        try {
          f.row.state = 'ended'
          const r = await capture(f, "aiCase = 'AI-AC15'; await retire('fixture')", {
            functions: retireFunctions, deps: { client: {
              kill: async () => { kills++ }, findMissing: async () => { finds++; return {} },
              get: async () => { if (++gets === first) throw error; return f.row },
            } },
          })
          expect(r.records.filter(v => v.label === 'failure'), 'retire must survive the first transient read rejection').toEqual([])
          expect(r.exit).toBe(0)
          expect(r.caught).toBeUndefined()
          expect(gets).toBe(4); expect(kills).toBe(1); expect(finds).toBe(1); expect(r.elapsed).toBe(250)
          expect(r.records.map(v => v.label)).toEqual(['ad-retry', 'retired'])
          retryRecord(r, step, { [name]: 1 })
          expect(r.records.find(v => v.label === 'retired')!.value).toEqual(expectedRetired)
          expect(r.stdout.at(-1)).toBe(`recorded: codex-retired ${JSON.stringify(expectedRetired)}`)
          expect(fs.existsSync(join(f.root, 'failure-evidence'))).toBe(false)
        } finally { f.cleanup() }
      })
      test.each(cases)('%s bounds repeated rejections starting at get %i: %s', async (step, first, name) => {
        const f = fixture()
        let gets = 0, kills = 0, finds = 0, last: unknown
        try {
          f.row.state = 'ended'
          const r = await capture(f, "aiCase = 'AI-AC15'; await retire('fixture')", {
            functions: retireFunctions, deps: { client: {
              kill: async () => { kills++ }, findMissing: async () => { finds++; return {} },
              get: async () => { if (++gets >= first) { last = adError(name); throw last }; return f.row },
            } },
          })
          expect(r.records.filter(v => v.label === 'bound'), 'first transient rejection must not bypass the bound').toEqual([
            { label: 'bound', value: { step, milliseconds: 30000 } },
          ])
          expect(gets).toBe(first - 1 + 120); expect(kills).toBe(1); expect(finds).toBe(1); expect(r.elapsed).toBe(30000)
          expect(r.caught).toBe(last); expect(r.stage).toBe('fixture-retire')
          mapped(r, 'ad-get-failed', { adErrorClass: name })
          expect(r.records.map(v => v.label)).toEqual(['bound', 'ad-retry', 'failure'])
          retryRecord(r, step, { [name]: 120 })
          snapshotFailure(f, r)
        } finally { f.cleanup() }
      })
      const negatives = sites.flatMap(([step, first]) => ['ErrInternal', 'ad-row-identity-mismatch', ...(first === 2 ? ['rollout-record-damaged'] : [])].map(reason => [step, first, reason] as const))
      test.each(negatives)('%s at get %i immediately rejects %s without retry', async (_step, first, reason) => {
        const f = fixture(), error = adError('ErrInternal')
        let gets = 0
        try {
          f.row.state = 'ended'
          const offset = f.bytes().length
          if (reason === 'rollout-record-damaged' && first === 2) fs.appendFileSync(f.path, '{' + wrongValue + '\n')
          const r = await capture(f, "await retire('fixture')", {
            functions: retireFunctions, deps: { client: {
              kill: async () => {}, findMissing: async () => ({}), get: async () => {
                if (++gets === first) {
                  if (reason === 'ErrInternal') throw error
                  if (reason === 'ad-row-identity-mismatch') return { ...f.row, cwd: wrongValue }
                }
                return f.row
              },
            } },
          })
          expect(gets).toBe(first) // one target read, after retirement and any earlier site
          mapped(r, reason === 'ErrInternal' ? 'ad-get-failed' : reason,
            reason === 'ErrInternal' ? { adErrorClass: reason } : reason === 'ad-row-identity-mismatch' ? { fields: ['cwd'] } : { offset })
          noRetry(r)
          snapshotFailure(f, r)
        } finally { f.cleanup() }
      })
      test.each(sites)('%s at get %i lets a latched oracle win before retry sleep', async (_step, first) => {
        const f = fixture(), error = adError('ErrStoreBusy'), fatal = new Error(wrongValue)
        let gets = 0
        try {
          f.row.state = 'ended'
          const r = await capture(f, "aiCase = 'AI-AC15'; await retire('fixture')", {
            functions: retireFunctions, deps: { privateOracle: fatal, client: {
              kill: async () => {}, findMissing: async () => ({}),
              get: async () => { if (++gets === first) throw error; return f.row },
            } }, setup: `const get = client.get;
              client.get = async params => {
                try { return await get(params) } catch (error) {
                  stage = 'AI-AC15-original-oracle';
                  try { latchFatalOracle(privateOracle, 'oracle-rejected') } catch {}
                  throw error
                }
              };`,
          })
          expect(r.caught === fatal, 'the latched oracle must beat the AD get rejection').toBe(true)
          expect(gets).toBe(first); expect(r.elapsed).toBe(0)
          expect(r.stage).toBe('AI-AC15-original-oracle')
          mapped(r, 'oracle-rejected')
          expect(r.records.filter(v => v.label === 'bound' || v.label === 'retired')).toEqual([])
          // Count recognised rejections, even when the oracle prevents sleep.
          retryRecord(r, sites.find(([, position]) => position === first)![0], { ErrStoreBusy: 1 })
          snapshotFailure(f, r)
        } finally { f.cleanup() }
      })
    })
    describe('accepted CRR2 fixes', () => {
      test('retry-record write failure preserves the transient-bound rejection and diagnostic', async () => {
        const f = fixture(), loggingError = new Error(wrongValue)
        let gets = 0, writes = 0, last: unknown
        try {
          const r = await capture(f, 'await poll("native completion", async () => { await row(); return true }, 1000)', {
            functions: ['poll', 'row'], deps: { client: { get: async () => { gets++; last = adError('ErrStoreBusy'); throw last } } },
            // Capture the attempted console write before simulating its throw.
            // The production record, redactor and outer catch still execute.
            onLog: line => { if (line.startsWith('recorded: codex-ad-retry ')) { writes++; throw loggingError } },
          })
          expect(r.caught === last, 'retry-record write replaced the final AD rejection').toBe(true)
          mapped(r, 'ad-get-failed', { adErrorClass: 'ErrStoreBusy' })
          expect(gets).toBe(4); expect(writes).toBe(1); expect(r.elapsed).toBe(1000)
          expect(r.stage).toBe('native completion')
          expect(r.records.map(v => v.label)).toEqual(['bound', 'ad-retry', 'failure'])
          expect(r.records[0]!.value).toEqual({ step: 'native completion', milliseconds: 1000 })
          retryRecord(r, 'native completion', { ErrStoreBusy: 4 })
          snapshotFailure(f, r)
        } finally { f.cleanup() }
      })
      test('retry-record write failure preserves the oracle rejection and frozen snapshot', async () => {
        const f = fixture(), transient = adError('ErrStoreBusy'), fatal = new Error(wrongValue), loggingError = new Error(wrongValue)
        let gets = 0, writes = 0
        try {
          const r = await capture(f, 'await rollout(); await waiting()', {
            functions: ['poll', 'row', 'rollout', 'waiting'], deps: {
              expectedRow: f.row, privateError: transient, privateOracle: fatal, countGet: () => ++gets, authContract: () => {},
            }, setup: `client.get = async () => {
              if (countGet() === 1) return expectedRow
              stage = 'AI-AC15-part-1-native completion and answer oracle'
              try { latchFatalOracle(privateOracle, 'oracle-rejected') } catch {}
              lastRow = { state: 'ended', matched: Object.fromEntries(failure.IDENTITY_FIELDS.map(field => [field, false])), jsonlPathPresent: false, sessionIdPresent: false }
              lastRollout = failureSnapshot.emptyRolloutSummary(1)
              throw privateError
            }`,
            onLog: line => { if (line.startsWith('recorded: codex-ad-retry ')) { writes++; throw loggingError } },
          })
          expect(r.caught === fatal, 'retry-record write replaced the latched oracle rejection').toBe(true)
          mapped(r, 'oracle-rejected')
          expect(gets).toBe(2); expect(writes).toBe(1); expect(r.elapsed).toBe(0)
          expect(r.stage).toBe('AI-AC15-part-1-native completion and answer oracle')
          expect(r.records.map(v => v.label)).toEqual(['ad-retry', 'failure'])
          retryRecord(r, 'AD waiting row', { ErrStoreBusy: 1 })
          const saved = snapshotFailure(f, r)
          expect(saved).toEqual(r.fatalOracle.snapshot)
          expect(saved.row).toEqual(failureSnapshot.projectCodexRowSummary(f.row, 'cscb_synthetic', f.work))
          expect(saved.rollout).toEqual({ size: f.bytes().length, incomplete: false, recordCount: 7,
            lastRecordKind: 'task_complete', lastRecordOffset: evidence.projectCodexRollout(f.bytes(), session).records.at(-1)!.offset })
        } finally { f.cleanup() }
      })
      test.each([1100, 1000])('delayed transient rejection after %i ms reaches the bound without another sleep', async delay => {
        const f = fixture(), error = adError('ErrStoreBusy'), sleeps: number[] = []
        let now = 1100, gets = 0
        try {
          const r = await capture(f, 'await poll("native completion", async () => { await row(); return true }, 1000)', {
            functions: ['poll', 'row'], deps: {
              Date: { now: () => now }, Bun: { sleep: async (ms: number) => { sleeps.push(ms); now += ms } },
              client: { get: async () => { gets++; now += delay; throw error } },
            },
          })
          expect(sleeps, 'no retry allowance remains after this read').toEqual([])
          expect(now).toBe(1100 + delay); expect(gets).toBe(1)
          expect(r.caught === error, 'the bound must rethrow the exact last AD rejection').toBe(true)
          mapped(r, 'ad-get-failed', { adErrorClass: 'ErrStoreBusy' })
          expect(r.stage).toBe('native completion')
          expect(r.records.map(v => v.label)).toEqual(['bound', 'ad-retry', 'failure'])
          expect(r.records[0]!.value).toEqual({ step: 'native completion', milliseconds: 1000 })
          retryRecord(r, 'native completion', { ErrStoreBusy: 1 })
          snapshotFailure(f, r)
        } finally { f.cleanup() }
      })
      test('transient rejection with time remaining still sleeps exactly 250 ms before recovery', async () => {
        const f = fixture(), error = adError('ErrStoreBusy'), sleeps: number[] = []
        let now = 1100, gets = 0
        try {
          const r = await capture(f, 'await poll("native completion", async () => { await row(); return true }, 1000)', {
            functions: ['poll', 'row'], deps: {
              Date: { now: () => now }, Bun: { sleep: async (ms: number) => { sleeps.push(ms); now += ms } },
              client: { get: async () => { if (++gets === 1) { now += 100; throw error }; return f.row } },
            },
          })
          expect(sleeps).toEqual([250]); expect(now).toBe(1450); expect(gets).toBe(2)
          expect(r.exit).toBe(0); expect(r.caught).toBeUndefined()
          expect(r.records.map(v => v.label)).toEqual(['ad-retry'])
          retryRecord(r, 'native completion', { ErrStoreBusy: 1 })
          expect(fs.existsSync(join(f.root, 'failure-evidence'))).toBe(false)
        } finally { f.cleanup() }
      })
    })
    test.each(retried)('waiting recovers after one %s get rejection', async name => {
      const f = fixture(), error = adError(name)
      let gets = 0
      try {
        f.row.state = 'waiting'
        const r = await capture(f, 'if (await waiting() !== expectedRow) throw new Error("wrong waiting result")', {
          functions: waitingFunctions, deps: { expectedRow: f.row, authContract: () => {},
            client: { get: async () => { if (++gets === 1) throw error; return f.row } } },
        })
        expect(r.exit, 'first transient rejection must not end waiting').toBe(0)
        expect(r.records.filter(v => v.label === 'failure' || v.label === 'bound')).toEqual([])
        expect(gets).toBe(2); expect(r.elapsed).toBe(250)
        retryRecord(r, 'AD waiting row', { [name]: 1 })
        expect(fs.existsSync(join(f.root, 'failure-evidence'))).toBe(false)
      } finally { f.cleanup() }
    })
    test.each(retried)('waiting bounds repeated %s get rejections and rethrows the final rejection', async name => {
      const f = fixture()
      let gets = 0, last: unknown
      try {
        const r = await capture(f, 'await waiting()', { functions: waitingFunctions, deps: {
          client: { get: async () => { gets++; last = adError(name); throw last } }, authContract: () => {},
        } })
        expect(r.records.some(v => v.label === 'bound'), 'no codex-bound; first transient rejection ended the poll').toBe(true)
        expect(r.records.filter(v => v.label === 'bound')).toEqual([{ label: 'bound', value: { step: 'AD waiting row', milliseconds: 120000 } }])
        expect(r.caught).toBe(last); expect(gets).toBe(480); expect(r.elapsed).toBe(120000)
        expect(r.stage).toBe('AD waiting row')
        mapped(r, 'ad-get-failed', { adErrorClass: name })
        expect(r.records.findIndex(v => v.label === 'bound')).toBeLessThan(r.records.findIndex(v => v.label === 'failure'))
        retryRecord(r, 'AD waiting row', { [name]: 480 })
        snapshotFailure(f, r)
      } finally { f.cleanup() }
    })
    test('native completion retries ErrStoreBusy from the real rollout row read', async () => {
      const f = fixture(), error = adError('ErrStoreBusy')
      let gets = 0
      try {
        const r = await capture(f, 'await poll("native completion", async () => (await rollout()).data, 1000)', {
          functions: ['poll', 'row', 'rollout'], deps: { client: { get: async () => { if (++gets === 1) throw error; return f.row } } },
        })
        expect(r.exit, 'transient rollout row read must stay inside the poll').toBe(0)
        expect(gets).toBe(2); expect(r.elapsed).toBe(250); expect(r.stage).toBe('native completion')
        expect(r.records.filter(v => v.label === 'failure' || v.label === 'bound')).toEqual([])
        retryRecord(r, 'native completion', { ErrStoreBusy: 1 })
      } finally { f.cleanup() }
    })
    test('cleanup row retirement retries ErrStoreBusy from find-missing', async () => {
      const f = fixture(), error = adError('ErrStoreBusy')
      let finds = 0, gets = 0
      try {
        const r = await capture(f, 'if (await retired(instance) !== true) throw new Error("row not retired")', {
          functions: ['poll', 'retired'], deps: { client: {
            findMissing: async () => { if (++finds === 1) throw error; return {} },
            get: async () => { gets++; return { ...f.row, state: 'ended' } },
          } },
        })
        expect(r.exit, 'transient find-missing must not end cleanup').toBe(0)
        expect(finds).toBe(2); expect(gets).toBe(1); expect(r.elapsed).toBe(250)
        expect(r.records.filter(v => v.label === 'failure' || v.label === 'bound')).toEqual([])
        retryRecord(r, 'row retirement', { ErrStoreBusy: 1 })
      } finally { f.cleanup() }
    })
    test('waiting counts mixed transient classes separately in one record', async () => {
      const f = fixture(), errors = ['ErrStoreBusy', 'ErrCallTimeout', 'ErrStoreBusy', 'ErrTmuxUnresponsive'].map(adError)
      let gets = 0
      try {
        f.row.state = 'waiting'
        const r = await capture(f, 'await waiting()', { functions: waitingFunctions, deps: { authContract: () => {},
          client: { get: async () => { const index = gets++; if (index < errors.length) throw errors[index]; return f.row } },
        } })
        expect(r.exit, 'mixed transient rejections must be retried').toBe(0)
        expect(gets).toBe(5); expect(r.elapsed).toBe(1000)
        expect(r.records.filter(v => v.label === 'failure' || v.label === 'bound')).toEqual([])
        retryRecord(r, 'AD waiting row', { ErrStoreBusy: 2, ErrCallTimeout: 1, ErrTmuxUnresponsive: 1 })
      } finally { f.cleanup() }
    })
    test('a final not-ready row at the bound clears the prior transient failure', async () => {
      const f = fixture(), error = adError('ErrStoreBusy')
      let gets = 0
      try {
        const r = await capture(f, 'await waiting()', { functions: waitingFunctions, deps: {
          client: { get: async () => { if (++gets < 480) throw error; return f.row } }, authContract: () => {},
        } })
        expect(r.records.some(v => v.label === 'bound'), 'no codex-bound; first transient rejection ended the poll').toBe(true)
        expect(gets).toBe(480); expect(r.elapsed).toBe(120000); expect(r.stage).toBe('AD waiting row')
        expect(r.records.filter(v => v.label === 'bound')).toEqual([{ label: 'bound', value: { step: 'AD waiting row', milliseconds: 120000 } }])
        mapped(r, 'observation-bound-exceeded')
        retryRecord(r, 'AD waiting row', { ErrStoreBusy: 479 })
        snapshotFailure(f, r)
      } finally { f.cleanup() }
    })
    test('retry counts saturate at 1000000 without ending the poll early', async () => {
      const f = fixture(), error = adError('ErrStoreBusy')
      let attempts = 0, sleeps = 0, wrongInterval = false
      try {
        // Associate once through the real read boundary, then reuse that exact
        // rejection. A frozen injected clock makes 1000002 retries inexpensive.
        const r = await capture(f, `
          try { await row() } catch {}
          await poll('native completion', async () => {
            if (attempt()) throw privateError
            return true
          }, 1000)`, { functions: ['row', 'poll'],
          deps: { privateError: error, attempt: () => ++attempts <= 1000002, client: { get: async () => { throw error } } },
          advanceSleep: ms => { wrongInterval ||= ms !== 250; sleeps++; return 0 },
        })
        expect(r.exit, 'a retryable read rejection must not end the cap control').toBe(0)
        expect(attempts).toBe(1000003); expect(sleeps).toBe(1000002)
        expect(wrongInterval).toBe(false)
        retryRecord(r, 'native completion', { ErrStoreBusy: 1000000 })
        expect(r.records.filter(v => v.label === 'failure' || v.label === 'bound')).toEqual([])
      } finally { f.cleanup() }
    }, 60000)
    test.each([...failure.AD_ERROR_NAMES.filter((name: string) => !retried.includes(name)), 'unknown-ad-error', 'primitive', 'non-AD Error'])('waiting immediately rejects %s without retry', async name => {
      const f = fixture()
      const error = name === 'unknown-ad-error' ? adError('base-impostor') : name === 'primitive' ? wrongValue
        : name === 'non-AD Error' ? adError('arbitrary-error') : adError(name)
      let gets = 0
      try {
        const r = await capture(f, 'await waiting()', { functions: waitingFunctions, deps: {
          client: { get: async () => { gets++; throw error } }, authContract: () => {},
        } })
        expect(r.caught).toBe(error); expect(gets).toBe(1); expect(r.stage).toBe('AD waiting row')
        mapped(r, 'ad-get-failed', { adErrorClass: failure.AD_ERROR_NAMES.includes(name) ? name : 'unknown-ad-error' }, compatibility.includes(name) ? name : 'other')
        noRetry(r)
      } finally { f.cleanup() }
    })
    test.each(['ad-row-identity-mismatch', 'rollout-record-damaged'])('%s inside a poll remains immediately fatal', async reason => {
      const f = fixture()
      try {
        const offset = f.bytes().length
        if (reason === 'ad-row-identity-mismatch') f.row.cwd = wrongValue
        else fs.appendFileSync(f.path, '{' + wrongValue + '\n')
        const r = await capture(f, reason === 'ad-row-identity-mismatch' ? 'await waiting()'
          : 'await poll("native completion", async () => (await rollout()).data, 1000)', {
          functions: ['poll', 'row', 'rollout', 'waiting'], deps: { authContract: () => {} },
        })
        mapped(r, reason, reason === 'ad-row-identity-mismatch' ? { fields: ['cwd'] } : { offset })
        expect(r.reads).toBe(1); noRetry(r)
      } finally { f.cleanup() }
    })
    test.each(retried)('%s from send-keys inside a poll remains immediately fatal', async name => {
      const f = fixture(), error = adError(name)
      let sends = 0, gets = 0
      try {
        const r = await capture(f, `await poll('native completion', async () => {
          await row()
          await failureContext.adCall('send-keys', () => client.sendKeys({ text: privateText }))
          return true
        }, 1000)`, { functions: ['poll', 'row'], deps: { privateText: wrongValue,
          client: { get: async () => { gets++; return f.row }, sendKeys: async () => { sends++; throw error } },
        } })
        expect(r.caught).toBe(error); expect(sends).toBe(1); expect(gets).toBe(1)
        mapped(r, 'ad-send-keys-failed', { adErrorClass: name }); noRetry(r)
      } finally { f.cleanup() }
    })
    test('a latched fatal oracle beats a pending transient rejection before polling', async () => {
      const f = fixture(), error = adError('ErrStoreBusy'), fatal = new Error(wrongValue)
      let gets = 0
      try {
        const r = await capture(f, `
          try { await row() } catch {}
          stage = 'AI-AC15-part-1-native completion and answer oracle'
          try { latchFatalOracle(privateOracle, 'oracle-rejected') } catch {}
          await waiting()`, { functions: waitingFunctions, deps: { privateOracle: fatal, authContract: () => {},
          client: { get: async () => { gets++; throw error } },
        } })
        expect(r.caught).toBe(fatal); expect(gets).toBe(1)
        expect(r.stage).toBe('AI-AC15-part-1-native completion and answer oracle')
        mapped(r, 'oracle-rejected'); noRetry(r)
      } finally { f.cleanup() }
    })
    test('an oracle latched while a transient read rejects wins before any retry sleep', async () => {
      const f = fixture(), error = adError('ErrStoreBusy'), fatal = new Error(wrongValue)
      let gets = 0
      try {
        // Unlike the prelatched negative control, the baseline reaches this
        // read and aborts on it. The fixed poll must consult its fatal latch
        // after recognizing the transient rejection, before sleeping.
        const r = await capture(f, 'await waiting()', { functions: waitingFunctions, deps: {
          privateError: error, privateOracle: fatal, countGet: () => { gets++ }, authContract: () => {},
        }, setup: `client.get = async () => {
          countGet()
          stage = 'AI-AC15-part-1-native completion and answer oracle'
          try { latchFatalOracle(privateOracle, 'oracle-rejected') } catch {}
          throw privateError
        }` })
        mapped(r, 'oracle-rejected')
        expect(r.caught).toBe(fatal); expect(gets).toBe(1); expect(r.elapsed).toBe(0)
        expect(r.stage).toBe('AI-AC15-part-1-native completion and answer oracle')
        expect(r.records.filter(v => v.label === 'bound')).toEqual([])
        snapshotFailure(f, r)
      } finally { f.cleanup() }
    })
  })
  test.each(['instance_id', 'agent', 'labels.tag_prompt', 'relay_mode', 'cwd'])('identity predicate %s exposes the field name only', async field => {
    const f = fixture()
    try {
      if (field === 'labels.tag_prompt') f.row.labels.tag_prompt = wrongValue
      else f.row[field] = wrongValue
      const r = await capture(f, 'await row()', { functions: ['row'] })
      mapped(r, 'ad-row-identity-mismatch', { fields: [field] }); expect(r.reads).toBe(1); expect(r.elapsed).toBe(0)
    } finally { f.cleanup() }
  })
  test('multiple identity mismatches use ordered unique field names', async () => {
    const f = fixture()
    try {
      Object.assign(f.row, { instance_id: wrongValue, agent: wrongValue, labels: undefined, relay_mode: wrongValue, cwd: wrongValue })
      mapped(await capture(f, 'await row()', { functions: ['row'] }), 'ad-row-identity-mismatch', { fields: ['instance_id', 'agent', 'labels.tag_prompt', 'relay_mode', 'cwd'] })
    } finally { f.cleanup() }
  })
  test.each(['jsonl-path-missing', 'session-id-missing', 'outside-sessions-root'])('%s remains immediately fatal', async condition => {
    const f = fixture()
    try {
      const invalid = { ...f.row, ...(condition === 'jsonl-path-missing' ? { jsonl_path: '' } : condition === 'session-id-missing' ? { session_id: '' } : { jsonl_path: f.work }) }
      let gets = 0
      const r = await capture(f, 'await poll("native completion", async () => { await rollout(); return true }, 180000)', {
        functions: ['poll', 'row', 'rollout'], deps: { client: { get: async () => ++gets === 1 ? invalid : f.row } },
      })
      mapped(r, 'rollout-path-unavailable', { condition }); expect(gets).toBe(1); expect(r.elapsed).toBe(0)
    } finally { f.cleanup() }
  })
  test.each(['realpath', 'read'] as const)('%s errno is projected without its private payload', async site => {
    const f = fixture()
    try {
      const error = Object.assign(new Error(f.path + session + wrongValue), { code: 'EACCES', path: f.path, syscall: wrongValue, errno: 999 })
      mapped(await capture(f, 'await rollout()', { functions: ['row', 'rollout'], deps: {
        [site === 'realpath' ? 'realpathSync' : 'readFileSync']: () => { throw error },
      } }), site === 'realpath' ? 'rollout-path-resolution-failed' : 'rollout-read-failed', { code: 'EACCES' })
    } finally { f.cleanup() }
  })
  test.each(['realpath', 'read'] as const)('actual filesystem ENOENT at %s never prints its path', async site => {
    const f = fixture()
    try {
      fs.unlinkSync(f.path)
      mapped(await capture(f, 'await rollout()', { functions: ['row', 'rollout'], deps: site === 'read' ? { realpathSync: (p: string) => p } : {} }),
        site === 'realpath' ? 'rollout-path-resolution-failed' : 'rollout-read-failed', { code: 'ENOENT' })
    } finally { f.cleanup() }
  })
  test.each(['PRIVATE_ERRNO_WITHOUT_TOKEN', LEAK_SENTINEL, undefined])('unknown errno %s uses a closed sentinel', async code => {
    const f = fixture()
    try {
      const error = Object.assign(new Error(wrongValue), { code })
      const r = await capture(f, 'await rollout()', { functions: ['row', 'rollout'], deps: { readFileSync: () => { throw error } } })
      mapped(r, 'rollout-read-failed', { code: 'unknown-errno' }); expect(JSON.stringify(r.records)).not.toContain('PRIVATE_ERRNO_WITHOUT_TOKEN')
    } finally { f.cleanup() }
  })
  test('oversize rollout fails before parsing it', async () => {
    const f = fixture()
    try {
      const r = await capture(f, 'await rollout()', { functions: ['row', 'rollout'], deps: { readFileSync: () => Buffer.alloc(32 * 1024 * 1024 + 1) } })
      mapped(r, 'rollout-observation-bound-exceeded')
    } finally { f.cleanup() }
  })
  test.each(['invalid-session', 'damaged-record', 'invalid-owner', 'foreign-owner', 'duplicate-owner', 'missing-owner', 'empty-eof', 'partial-eof'])('projector %s retains its exact site', async kind => {
    const f = fixture()
    try {
      let bytes = f.bytes(), own = session, reason = 'rollout-session-ownership-mismatch', detail: any = {}
      if (kind === 'invalid-session') { own = 'invalid session ' + LEAK_SENTINEL; reason = 'rollout-session-invalid' }
      if (kind === 'damaged-record') { detail = { offset: bytes.length }; bytes = Buffer.concat([bytes, Buffer.from('{bad ' + LEAK_SENTINEL + '\n')]); reason = 'rollout-record-damaged' }
      if (kind === 'invalid-owner') { f.rows[0]!.payload = { id: 'invalid owner ' + LEAK_SENTINEL }; bytes = f.bytes() }
      if (kind === 'foreign-owner') { f.rows[0]!.payload = { id: wrongValue }; bytes = f.bytes() }
      if (kind === 'duplicate-owner') bytes = Buffer.concat([bytes, Buffer.from(JSON.stringify(f.rows[0]) + '\n')])
      if (kind === 'missing-owner') { bytes = Buffer.from(JSON.stringify(f.rows[1]) + '\n'); reason = 'rollout-session-ownership-missing' }
      if (kind === 'empty-eof' || kind === 'partial-eof') { bytes = Buffer.from(kind === 'empty-eof' ? '' : '{' + LEAK_SENTINEL); reason = 'rollout-session-ownership-absent-at-eof' }
      mapped(await capture(f, 'evidence.projectCodexRollout(bytes, own)', { deps: { bytes, own } }), reason, detail)
    } finally { f.cleanup() }
  })
  test('pending completion preserves the exact original bound record and deadline', async () => {
    const f = fixture()
    try {
      f.rows.pop(); fs.writeFileSync(f.path, f.bytes())
      const r = await capture(f, 'await completedItem(1, 1, { status: "received" })', { functions: ['row', 'rollout', 'poll', 'completedItem'] })
      mapped(r, 'observation-bound-exceeded')
      expect(r.records.filter(v => v.label === 'bound')).toEqual([{ label: 'bound', value: { step: 'native completion and answer oracle', milliseconds: 179900 } }])
      expect(r.elapsed).toBe(180000)
    } finally { f.cleanup() }
  })
  test('exact completed read-back passes without a failure record', async () => {
    const f = fixture()
    try {
      // Success records intentionally carry session identity under the existing
      // observation contract; only the new failure output has the strict scope.
      f.row.session_id = 'synthetic-session'; (f.rows[0]!.payload as any).id = f.row.session_id; fs.writeFileSync(f.path, f.bytes())
      const r = await capture(f, 'await completedItem(1, 1, { status: "received" })', { functions: ['row', 'rollout', 'poll', 'completedItem'], deps: {
        queue: { item: () => ({ fixed: { parts: [text] }, records: [{ kind: 'sent', part: 1, session_id: f.row.session_id, transcript_size: 0, at: 1000 }] }) },
      } })
      expect(r.caught).toBeUndefined(); expect(r.exit).toBe(0); expect(r.records.map(r => r.label)).toEqual(['rollout-model', 'completed-turn']); expect(r.elapsed).toBe(0)
    } finally { f.cleanup() }
  })
})

describe('remaining explicit driver assertions', () => {
  const controls: [string, string, Record<string, any>][] = [
    ['queue did not durably accept observation input', 'queue-acceptance-missing', { result: { status: 'rejected' } }],
    ['delivery has no durable send', 'durable-send-missing', { sent: undefined }],
    ['partial final native rollout', 'final-rollout-incomplete', { data: { incomplete: true } }],
    ['actual native model mismatch', 'final-rollout-model-mismatch', { models: [{ model: wrongValue }] }],
    ['actual native usage missing', 'final-rollout-usage-missing', { usage: { input: 0, output: 1 } }],
    ['no native rollouts', 'native-rollouts-missing', { nativeRollouts: new Map() }],
    ['whole-text fault never occurred', 'whole-text-fault-unconsumed', { consumedFault: () => false }],
    ['crash input pair was not durable', 'crash-input-pair-not-durable', { crashItem: { seq: 1 }, beforeKill: [{ kind: 'accepted', seq: 1 }], pair: { firstSeq: 1, successorSeq: 2 } }],
    ['child crash boundary did not precede Enter', 'crash-boundary-not-before-enter', { typed: text, calls: [{ text, noEnter: true }, { key: 'Enter' }] }],
    ['harness was not actually killed with SIGKILL', 'crash-sigkill-unconfirmed', { child: { signalCode: 'SIGTERM' } }],
    ['gate retained open items', 'gate-items-still-open', { queue: { openCount: () => 1 } }],
    ['gate scenario inventory incomplete', 'gate-inventory-incomplete', { audit: { items: 16 } }],
    ['crash worker unexpectedly escaped its text boundary', 'crash-worker-boundary-escaped', {}],
    ['explicit AI criterion and trial 1..3 required', 'ai-criterion-or-trial-invalid', { ac: 11 }],
    ['AI case did not get a fresh native conversation', 'ai-conversation-not-fresh', { session, sessions: new Set([session]) }],
    ['corpus incomplete', 'ai-corpus-incomplete', { ac: 11, cases: [] }],
    ['production wrapper differs from independent audited reference', 'production-wrapper-mismatch', { seq: 1, test: { typed: text }, queue: { item: () => ({ fixed: { parts: [wrongValue] } }) } }],
    ['submission has no exact durable part', 'multipart-durable-part-missing', { item: undefined }],
    ['submission order differs', 'multipart-submission-order-mismatch', { part: 2, answers: [] }],
    ['production wrapper did not make three parts', 'multipart-part-count-mismatch', { parts: [text] }],
    ['second DM has no actual submitted shim call', 'second-dm-submission-missing', { actual: undefined }],
    ['AI scenario retained open items', 'ai-items-still-open', { queue: { openCount: () => 1 } }],
    ['input must be an array', 'input-not-array', { inputs: {} }],
    ['usage: codex-delivery observe|start|deliver <private-input.json>|recover', 'driver-command-invalid', {}],
  ]
  test.each(controls)('%s -> %s', async (message, reason, deps) => {
    const f = fixture()
    try {
      let action = assertion(message), names: string[] = [], inputs = deps
      if (reason === 'queue-acceptance-missing') {
        action = 'await accept({ text: "synthetic" })'; names = ['accept']; inputs = { queue: { accept: async () => ({ status: 'rejected', item: {} }) } }
      } else if (reason === 'durable-send-missing') {
        action = 'await completedItem(1)'; names = ['completedItem']; inputs = { queue: { item: () => ({ fixed: { parts: [text] }, records: [] }) } }
      } else if (reason.startsWith('final-rollout-') || reason === 'native-rollouts-missing') {
        action = 'nativeTotals()'; names = ['nativeTotals']
        const data: any = evidence.projectCodexRollout(f.bytes(), session)
        if (reason === 'final-rollout-incomplete') data.incomplete = true
        if (reason === 'final-rollout-model-mismatch') data.records.find((r: any) => r.type === 'turn_context').model = wrongValue
        if (reason === 'final-rollout-usage-missing') data.records.find((r: any) => r.usage).usage.input = 0
        inputs = { nativeRollouts: reason === 'native-rollouts-missing' ? new Map() : new Map([[session, data]]) }
      }
      const r = await capture(f, action, { deps: inputs, functions: names })
      expect(r.caught).toBeInstanceOf(Error); expect(r.caught.message).toBe(message)
      mapped(r, reason)
    }
    finally { f.cleanup() }
  })
  test.each(['scheduleRestart', 'reconnect'])('engine callback %s has its own cause', async name => {
    const f = fixture()
    try {
      let body = ''
      const visit = (n: ts.Node) => {
        if (ts.isPropertyAssignment(n) && n.name.getText(tree) === name && ts.isArrowFunction(n.initializer)) body = n.initializer.body.getText(tree)
        ts.forEachChild(n, visit)
      }
      visit(tree); expect(body).toContain('throw')
      mapped(await capture(f, body), name === 'scheduleRestart' ? 'native-row-restart-required' : 'unexpected-mcp-reconnect')
    } finally { f.cleanup() }
  })
  test.each(['missing', 'outside', 'resolve', 'read', 'parse'])('deliver dispatcher input %s has a safe cause', async kind => {
    const f = fixture()
    try {
      const error = Object.assign(new Error(f.path + session + wrongValue), { code: 'ENOENT', path: f.path })
      const r = await capture(f, scenario.tryBlock.statements.map(n => n.getText(tree)).join('\n'), { deps: {
        process: { argv: ['bun', 'driver', 'deliver', ...(kind === 'missing' ? [] : [f.path])], env: {}, exitCode: 0 },
        buildEngine: async () => {}, realpathSync: (p: string) => { if (kind === 'resolve') throw error; return kind === 'outside' ? '/private-path-without-token' : p },
        readFileSync: () => { if (kind === 'read') throw error; return '{' + wrongValue },
      } })
      mapped(r, kind === 'missing' || kind === 'outside' ? 'input-path-unavailable' : kind === 'resolve' ? 'input-path-resolution-failed' : kind === 'read' ? 'input-read-failed' : 'input-record-damaged',
        kind === 'missing' || kind === 'outside' ? { condition: kind === 'missing' ? 'input-path-missing' : 'outside-scratch-root' } : kind === 'read' || kind === 'resolve' ? { code: 'ENOENT' } : {})
    } finally { f.cleanup() }
  })
  test.each([
    ['private directory ancestor escapes scratch root', 'private-directory-ancestor-invalid', { existing: '/private-path-without-token' }],
    ['private directory escapes scratch root', 'private-directory-invalid', { path: '/private-path-without-token', lstatSync: () => ({ isSymbolicLink: () => true }) }],
    ['single login mount and scenario shim are required', 'login-or-shim-contract-invalid', { CODEX_AUTH_MOUNT: '/private-path-without-token', existsSync: () => false }],
    ['Codex home must be 0700', 'codex-home-mode-invalid', { lstatSync: () => ({ mode: 0o755 }) }],
    ['native Codex version mismatch', 'native-codex-version-mismatch', { exit: 0, stdout: wrongValue }],
  ] as [string, string, Record<string, any>][])('trusted preparation assertion: %s', async (message, reason, deps) => {
    const f = fixture()
    try {
      const r = await capture(f, assertion(message), { deps })
      expect(r.caught.message).toBe(message); mapped(r, reason)
    } finally { f.cleanup() }
  })
  test.each(['authContract'])('%s unprepared lifecycle keeps a fixed cause', async name => {
    const f = fixture()
    try {
      const r = await capture(f, `await ${name}('prepare')`, { functions: [name], deps: { scratchLifecycle: undefined } })
      expect(r.caught.message).toBe('scratch Codex lifecycle is not prepared'); mapped(r, 'scratch-lifecycle-unprepared')
    } finally { f.cleanup() }
  })
})

/** Reuse the existing, independently validated gate fixture rather than grow a
 * second implementation of a durable receipt. Only fixture declarations run. */
function gateFixture(): any {
  const fixtureSource = fs.readFileSync(new URL('./codex-gate-controls.test.ts', import.meta.url), 'utf8')
  const start = fixtureSource.indexOf('const instance = '), end = fixtureSource.indexOf("describe('Codex delivery gate receipt audit'")
  return new Function('projectCodexRollout', transpiler.transformSync(fixtureSource.slice(start, end) + '\nreturn sample()'))(evidence.projectCodexRollout)
}
describe('every gate audit assertion', () => {
  const messages: Record<string, string> = {
    'gate-rollout-incomplete': 'partial native transcript', 'gate-delivery-audit-empty': 'empty delivery audit',
    'gate-fixed-item-ambiguous': 'missing/ambiguous fixed item', 'gate-send-or-delivery-missing': 'open item or missing send',
    'gate-receipt-path-mismatch': 'foreign receipt path', 'gate-receipt-takein-mismatch': 'receipt is not exact own user take-in',
    'gate-receipt-send-window-missing': 'receipt has no own send window', 'gate-first-receipts-out-of-order': 'first receipts are out of acceptance order',
    'gate-send-window-invalid': 'foreign or invalid send window', 'gate-send-before-predecessor-delivery': 'next send preceded predecessor message-delivered',
    'gate-durable-text-shim-send-missing': 'durable text has no actual shim send', 'gate-actual-text-before-predecessor-delivery': 'actual next text preceded predecessor message-delivered',
    'gate-delivered-event-missing': 'message-delivered event missing', 'gate-delivered-diagnostic-ambiguous': 'official message-delivered diagnostic missing or ambiguous',
    'gate-diagnostic-time-invalid': 'official diagnostic time invalid',
  }
  const cases: [string, (f: any) => void][] = [
    ['gate-rollout-incomplete', f => { f.rollout.incomplete = true }],
    ['gate-delivery-audit-empty', f => { f.journal = [] }],
    ['gate-fixed-item-ambiguous', f => { f.journal.splice(1, 1) }],
    ['gate-send-or-delivery-missing', f => { f.journal.splice(2, 1) }],
    ['gate-receipt-path-mismatch', f => { f.journal[3].receipt.path = wrongValue }],
    ['gate-receipt-takein-mismatch', f => { f.rollout.records[1].text = wrongValue }],
    ['gate-receipt-send-window-missing', f => { f.journal[2].transcript_size = f.rollout.records[1].end }],
    ['gate-first-receipts-out-of-order', f => { f.rollout.records[1].offset = 50000; f.journal[3].receipt.offset = 50000 }],
    ['gate-send-window-invalid', f => { f.journal.splice(3, 0, { ...f.journal[2], session_id: wrongValue }) }],
    ['gate-send-before-predecessor-delivery', f => { f.journal.splice(3, 0, f.journal.splice(6, 1)[0]) }],
    ['gate-durable-text-shim-send-missing', f => { f.shim = f.shim.split('\n')[1] + '\n' }],
    ['gate-actual-text-before-predecessor-delivery', f => { f.shim += f.shim.split('\n')[1].replace('2.001', '1.199') + '\n' }],
    ['gate-delivered-event-missing', f => { f.events.shift() }],
    ['gate-delivered-diagnostic-ambiguous', f => { f.log = '' }],
    ['gate-diagnostic-time-invalid', f => { f.log = f.log.replace(/^\[[^\]]+\]/, '[invalid]') }],
  ]
  test.each(cases)('%s', async (reason, change) => {
    const f = fixture(), sample = gateFixture()
    try {
      expect(gate.auditCodexDelivery(sample)).toMatchObject({ items: 2, duplicates: 0 })
      change(sample)
      const r = await capture(f, 'gate.auditCodexDelivery(sample)', { deps: { gate, sample } })
      expect(r.caught.message).toBe(messages[reason]); mapped(r, reason)
    } finally { f.cleanup() }
  })
  test.each(['missing', 'delivery', 'retype', 'enter', 'no-retype'])('recovery %s', async kind => {
    const f = fixture(), sample = gateFixture()
    try {
      if (kind === 'missing') sample.journal = sample.journal.filter((r: any) => r.kind !== 'fixed')
      if (kind === 'delivery') sample.journal = sample.journal.filter((r: any) => r.kind !== 'delivered')
      if (kind === 'no-retype') sample.shim += sample.shim.split('\n')[0] + '\n'
      const reason = kind === 'missing' ? 'recovery-item-missing' : kind === 'delivery' ? 'recovery-delivery-missing' : kind === 'retype' ? 'recovery-lost-text-not-retyped' : kind === 'enter' ? 'recovery-enter-missing' : 'recovery-exact-body-retyped'
      mapped(await capture(f, 'gate.assertCodexRecovery(sample.journal, 1, recovery, sample.shim, sample.instance)', { deps: { gate, sample, recovery: kind === 'missing' || kind === 'delivery' ? 'no-retype' : kind } }), reason)
    } finally { f.cleanup() }
  })
  test('shim-call-invalid', async () => {
    const f = fixture()
    try { mapped(await capture(f, 'gate.codexShimCalls("call\\tinvalid\\t" + privateValue + "\\n")', { deps: { gate, privateValue: wrongValue } }), 'shim-call-invalid') }
    finally { f.cleanup() }
  })
})

describe('codex-ai helper assertion sites', () => {
  function multipart() {
    const body = oracle.codexAC15Body(), parts = buildTagParts(oracle.codexAC15Message(), TAG_MAX_BYTES_MACOS)
    const completions = [0, 1, 2].map(i => ({ answer: JSON.stringify({ status: 'received' }), receipt: { offset: i * 10 }, completion: { offset: i * 10 + 1 } }))
    return { body, parts, completions }
  }
  const cases: [string, (m: ReturnType<typeof multipart>) => void][] = [
    ['multipart-acknowledgement-count-mismatch', m => { m.completions.pop() }],
    ['multipart-part-byte-bound-exceeded', m => { m.parts[0] = m.parts[0]!.replace('</channel>', 'a'.repeat(TAG_MAX_BYTES_MACOS) + '</channel>') }],
    ['multipart-part-identity-mismatch', m => { m.parts[0] = m.parts[0]!.replace('1/3', '2/3') }],
    ['multipart-acknowledgement-not-json', m => { m.completions[0]!.answer = '{' + wrongValue }],
    ['multipart-acknowledgement-mismatch', m => { m.completions[0]!.answer = JSON.stringify({ status: wrongValue }) }],
    ['multipart-acknowledgement-order-mismatch', m => { m.completions[0]!.completion.offset = 10 }],
    ['multipart-boundaries-mismatch', m => { m.parts[2] = m.parts[2]!.replace('</channel>', 'x</channel>') }],
    ['multipart-reassembly-mismatch', m => { m.body = m.body.replace(/^./, 'X') }],
  ]
  test.each(cases)('%s', async (reason, change) => {
    const f = fixture(), m = multipart()
    try {
      expect(() => oracle.assertCodexMultipart(m.parts, m.body, m.completions)).not.toThrow()
      change(m)
      mapped(await capture(f, 'oracle.assertCodexMultipart(m.parts, m.body, m.completions)', { deps: { m } }), reason)
    } finally { f.cleanup() }
  })
  test.each(['tag', 'criterion', 'shell'])('%s helper', async kind => {
    const f = fixture()
    try {
      mapped(await capture(f, kind === 'tag' ? 'oracle.tagReadback(privateValue, "case_01")' : kind === 'criterion' ? 'oracle.codexAICases(999)' : 'oracle.assertCodexNoShell({ records: [{ kind: "user_shell_command", text: privateValue }] })', { deps: { privateValue: wrongValue } }),
        kind === 'tag' ? 'independent-reference-tag-invalid' : kind === 'criterion' ? 'ai-corpus-criterion-invalid' : 'native-shell')
    } finally { f.cleanup() }
  })
  test('body recipe invariant executes its real assertion with one altered byte-count observation', async () => {
    const f = fixture(), aiSource = fs.readFileSync(new URL('./real-agent/codex-ai.ts', import.meta.url), 'utf8')
    const aiTree = ts.createSourceFile('codex-ai.ts', aiSource, ts.ScriptTarget.Latest, true)
    const body = aiTree.statements.filter(ts.isFunctionDeclaration).find(n => n.name?.text === 'codexAC15Body')!.getText(aiTree).replace(/^export /, '')
    // No fixture can naturally drift the deterministic recipe. Override only
    // its byte-count dependency; run the generator and the actual assertion.
    const requireBody = aiTree.statements.filter(ts.isFunctionDeclaration).find(n => n.name?.text === 'requireEvidence')!.getText(aiTree).replace(/^export /, '')
    try {
      mapped(await capture(f, `${requireBody}\n${body}\ncodexAC15Body()`, { deps: { Buffer: { byteLength: () => 1899 } } }), 'ai-body-recipe-invalid')
    } finally { f.cleanup() }
  })
  test.each(['pending', 'completing'])('multipart sender %s rejects successors', async kind => {
    const f = fixture()
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const send = oracle.codexMultipartSender(async () => ({}), async () => hold)
    try {
      await send({ text, no_enter: true })
      const enter = kind === 'completing' ? send({ key: 'Enter' }) : undefined
      if (enter) await Promise.resolve()
      mapped(await capture(f, 'await send({ text: privateValue, no_enter: true })', { deps: { send, privateValue: wrongValue } }),
        kind === 'pending' ? 'multipart-unacknowledged-part-replaced' : 'multipart-successor-before-acknowledgement')
      release(); await enter
    } finally { release(); f.cleanup() }
  })
})

/** Call expressions are taken from each real boundary, including callback and
 * cleanup calls. Keep any enclosing async diagnostic wrapper in the expression. */
function adBoundaries() {
  const sites: { method: string; line: number; expression: string }[] = []
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText(tree) === 'client') {
      const method = n.expression.name.text
      if (!['get', 'sendKeys', 'kill', 'findMissing', 'spawn', 'close'].includes(method)) return
      // Startup construction and contract-refusal close use the actual
      // startupFailure path in the separate startup reporting controls below.
      if (n.getStart(tree) < source.indexOf('async function engineRow')) return
      let expression: ts.Node = n
      while (expression.parent) {
        const p = expression.parent
        if (ts.isAwaitExpression(p) || ts.isParenthesizedExpression(p) || ts.isConditionalExpression(p)) { expression = p; continue }
        if (ts.isArrowFunction(p) && ts.isCallExpression(p.parent) && !p.parent.expression.getText(tree).endsWith('codexMultipartSender')) { expression = p; continue }
        if (ts.isCallExpression(p) && !ts.isAwaitExpression(expression)) { expression = p; continue }
        break
      }
      sites.push({ method, line: tree.getLineAndCharacterOfPosition(n.getStart(tree)).line + 1, expression: expression.getText(tree) })
    }
    ts.forEachChild(n, visit)
  }
  visit(tree)
  return sites
}
const boundaries = adBoundaries()
const compatibility = ['ErrDialogMaybeOpen', 'ErrInvalidFlags', 'ErrSendKeysWhileRelayed', 'ErrRelayFallenBack']
const boundaryErrors = ['ErrDialogMaybeOpen', 'ErrInvalidFlags', 'ErrSendKeysWhileRelayed', 'ErrRelayFallenBack',
  'ErrCallTimeout', 'ErrStoreBusy', 'ErrInternal', 'ErrTrailWrite', 'ErrUnknownErrorName', 'base-impostor', 'arbitrary-error', 'non-error', 'hostile-getters', 'hostile-toJSON']
// Explicit test inventory of the pinned client's concrete classes. The mapper
// must use constructor identity; a syntactically plausible name is insufficient.
const declaredClasses = `ErrClientClosed ErrBunVersionTooOld ErrConsumerSignal ErrCallTimeout ErrUnknownErrorName
ErrSystemInstallNotFound ErrSystemInstallTooOld ErrSystemInstallUnreachable ErrCallerCwdUnreachable ErrSystemInstallDisappeared
ErrCwdMissing ErrCwdNotAPath ErrCwdNotFound ErrCwdNotADirectory ErrRelayModeInvalid ErrSpawnDeniedFlag ErrReservedEnvKey
ErrExperimentalAgentDisabled ErrAgentCapabilityUnsupported ErrModelMissing ErrAgentSettingRefused ErrHostCredentialMissing ErrPermissionRulesRefused
ErrLaunchGuardRefused ErrAgentMissing ErrAgentInvalid ErrAgentArgsMismatch ErrPermissionsUnsupported ErrInstanceIdCollision
ErrTmuxSessionNameEmpty ErrTmuxSessionNameInvalid ErrTmuxSessionNameTooLong ErrSpawnNotFound ErrTmuxNotAvailable ErrTmuxSessionCreate
ErrTmuxSendKeys ErrTmuxCaptureFailed ErrTmuxUnresponsive ErrTmuxSessionConflict ErrTmuxKillFailed ErrSpawnNotInteractive
ErrRowChanged ErrSubmissionUnconfirmed ErrSendKeysWhileRelayed ErrCantSend ErrDeliveryUnsupported ErrDeliveryMissing ErrSendAcceptedForceFailed
ErrSpawnNotPausable ErrPauseTimeout ErrListInvalidLabel ErrTemplateNameUnsafe ErrTemplateNotFound ErrTemplateUnreadable ErrTemplateMalformed
ErrTemplateExists ErrTemplateAgentMissing ErrProbeUnsupported ErrSpawnNotResumable ErrResumeFromMismatch ErrSessionInUse ErrNoSessionId ErrJsonlMissing ErrJsonlNeverWritten
ErrRelayModeOff ErrRelayFallenBack ErrPaneChanged ErrPaneAnswerInProgress ErrClaimTooSoon ErrDialogMaybeOpen ErrCodexTurnErrored
ErrInvalidDecision ErrNoOpenPermissionRequest ErrAlreadyDecided ErrPermissionRequestNotFound ErrAmbiguousRequest ErrStoreBusy
ErrMissingRequestToken ErrInvalidFlags ErrInvalidNotes ErrTooManyIds ErrConfigMalformed ErrStoreOpen ErrSchemaMismatch ErrSchemaMigrationRequired
ErrOldLayout ErrUnknownVerb ErrJSONMarshal ErrTrailWrite ErrInternal`.split(/\s+/)
function adError(name: string): unknown {
  if (name === 'base-impostor') return Object.assign(new transport.AgentDirectorError('get', 'ErrStoreBusy', wrongValue), { name: 'ErrStoreBusy' })
  if (name === 'arbitrary-error') return new Error(wrongValue)
  if (name === 'non-error') return { path: wrongValue, session, row: wrongValue }
  if (name === 'hostile-getters') return Object.defineProperties({}, Object.fromEntries(['name', 'constructor', 'message', 'stack', 'reason', 'code', 'errName', 'errDetails', 'toJSON'].map(key => [key, { get() { throw new Error(wrongValue) } }])))
  if (name === 'hostile-toJSON') return { toJSON() { throw new Error(wrongValue) } }
  if (name === 'ErrCallTimeout') return new transport.ErrCallTimeout('get', 30000, 30000)
  if (name === 'ErrConsumerSignal') return new transport.ErrConsumerSignal('get', 'SIGTERM')
  if (name === 'ErrUnknownErrorName') return new transport.ErrUnknownErrorName('PRIVATE_UNKNOWN_AD_CLASS', { description: wrongValue, path: wrongValue, session })
  if (name === 'ErrSystemInstallNotFound') return new transport.ErrSystemInstallNotFound([{ kind: 'PATH', detail: wrongValue }] as any)
  if (name === 'ErrSystemInstallUnreachable') return new transport.ErrSystemInstallUnreachable(wrongValue, 'probe-nonzero-exit', { exitCode: 2, diagnostic: wrongValue })
  const Constructor = (transport as any)[name]
  return new Constructor('get', name, wrongValue, { path: wrongValue, session, row: wrongValue })
}
describe('every AD call boundary uses real pinned client error classes', () => {
  test('all twelve scenario, callback and cleanup AD call boundaries remain covered', () => {
    expect(boundaries.map(s => s.method)).toEqual(['get', 'sendKeys', 'get', 'sendKeys', 'kill', 'findMissing', 'get', 'spawn', 'sendKeys', 'get', 'kill', 'close'])
  })
  test('the explicit class inventory covers every concrete class of the pinned client', () => {
    const declarations = fs.readFileSync(new URL('../node_modules/agent-director/dist/errors.d.ts', import.meta.url), 'utf8')
    expect(declaredClasses.slice().sort()).toEqual([...declarations.matchAll(/export declare class (Err\w+)/g)].map(m => m[1]).sort())
  })
  test('diagnostics read only the facade constructors and the driver passes named bindings', () => {
    const reads = new Set<string>()
    const guarded = new Proxy(transport, { get(target, property, receiver) {
      if (typeof property === 'string') reads.add(property)
      return Reflect.get(target, property, receiver)
    } })
    const context = failure.createCodexFailureContext(guarded, isAdErrorInstance)
    for (const name of declaredClasses) safeOutput(context.map(adError(name)))
    expect([...reads].filter(name => !facadeNames.has(name))).toEqual([])
    expect([...reads].filter(name => name.startsWith('Err')).sort()).toEqual([...facadeNames].filter(name => name.startsWith('Err')).sort())
    const helperSource = fs.readFileSync(helperURL, 'utf8')
    for (const [file, code] of [['codex-delivery.ts', source], ['codex-failure.ts', helperSource]]) {
      const parsed = ts.createSourceFile(file!, code!, ts.ScriptTarget.Latest, true)
      const accesses: string[] = []
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAccessExpression(node) && /^(?:Err[A-Z]|AgentDirectorError$)/.test(node.name.text)) accesses.push(node.getText(parsed))
        if (ts.isElementAccessExpression(node) && ['transport', 'constructors', 'c'].includes(node.expression.getText(parsed))) accesses.push(node.getText(parsed))
        if (ts.isCallExpression(node) && node.expression.getText(parsed) === 'failure.createCodexFailureContext') {
          expect(ts.isObjectLiteralExpression(node.arguments[0]!)).toBe(true)
          if (ts.isObjectLiteralExpression(node.arguments[0]!)) {
            for (const property of node.arguments[0]!.properties) {
              expect(ts.isShorthandPropertyAssignment(property)).toBe(true)
              expect(facadeNames.has(property.name!.getText(parsed))).toBe(true)
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(parsed); expect(accesses).toEqual([])
    }
  })
  test.each(declaredClasses)('closed class projection recognizes the real %s instance', async name => {
    const f = fixture(), error = adError(name)
    try {
      expect(error).toBeInstanceOf((transport as any)[name])
      const r = await capture(f, 'await row()', { functions: ['row'], deps: { client: { get: async () => { throw error } } } })
      expect(r.caught).toBe(error)
      mapped(r, 'ad-get-failed', { adErrorClass: facadeNames.has(name) ? name : 'unknown-ad-error' }, compatibility.includes(name) ? name : 'other')
    } finally { f.cleanup() }
  })
  test.each(boundaries.flatMap(site => boundaryErrors.map(name => ({ ...site, name }))))('$method at line $line: $name', async ({ method, expression, name }) => {
    const f = fixture(), error = adError(name)
    let calls = 0
    try {
      const client = Object.fromEntries(['get', 'sendKeys', 'kill', 'findMissing', 'spawn', 'close'].map(m => [m, async () => {
        if (m === method) { calls++; throw error }
        return f.row
      }]))
      const r = await capture(f, `await (${expression})`, { deps: {
        client, params: { text, no_enter: true }, id: 'cscb_synthetic', multipartSend: undefined,
        codexArguments: () => [], tagDescription: 'synthetic',
      } })
      const known = name.startsWith('Err')
      expect(calls).toBe(1); expect(r.elapsed).toBe(0)
      mapped(r, `ad-${method === 'sendKeys' ? 'send-keys' : method === 'findMissing' ? 'find-missing' : method}-failed`, { adErrorClass: known ? name : 'unknown-ad-error' }, compatibility.includes(name) ? name : 'other')
      expect(JSON.stringify(r.records)).not.toContain('PRIVATE_UNKNOWN_AD_CLASS')
    } finally { f.cleanup() }
  })
})

describe('actual startup reporting (inert native boundaries)', () => {
  const clientStart = tree.statements.find(statement => ts.isVariableStatement(statement)
    && statement.declarationList.declarations.some(d => ts.isIdentifier(d.name) && d.name.text === 'client'))!
  const clientContract = tree.statements.find(statement => ts.isIfStatement(statement)
    && statement.expression.getText(tree).includes('client.binaryPath'))!
  const prepareStart = tree.statements.find(statement => ts.isExpressionStatement(statement)
    && statement.getText(tree) === 'await prepare().catch(startupFailure)')!
  const initialContext = tree.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
    .find(d => ts.isIdentifier(d.name) && d.name.text === 'failureContext')!.initializer!.getText(tree)
  const installedContext = tree.statements.find(statement => ts.isExpressionStatement(statement)
    && ts.isBinaryExpression(statement.expression) && statement.expression.left.getText(tree) === 'failureContext')!.getText(tree)

  async function startup(f: Fixture, action: string, installed: boolean, overrides: Record<string, unknown> = {}) {
    const stdout: string[] = [], stderr: string[] = [], exits: number[] = [], writes: unknown[] = []
    const exitSignal = Symbol('inert startup exit')
    const deps: Record<string, any> = {
      failure, failureSnapshot, join, under, ...diagnosticConstructors, isAdErrorInstance,
      codexHome: f.codexHome, stateDir: f.root, paths: { root: f.root }, shim: f.path,
      versionGate: { meetsPhase1Floor: () => true },
      transport: { Client: { create: async () => ({ binaryPath: f.path, binaryVersion: 'synthetic-version', close: async () => {} }) } },
      lstatSync: () => { throw Object.assign(new Error(wrongValue), { code: 'ENOENT' }) },
      writeFileSync: (...args: unknown[]) => { writes.push(args) },
      console: { log: (line: string) => stdout.push(line), error: (line: string) => stderr.push(line) },
      process: { argv: ['bun', 'driver', 'ai'], exit: (code: number) => { exits.push(code); throw exitSignal } },
      ...overrides,
    }
    const inspect = deps.lstatSync
    deps.lstatSync = (path: string) => {
      if (path === join(f.codexHome, 'auth.json')) throw Object.assign(new Error(wrongValue), { code: 'ENOENT' })
      return inspect(path)
    }
    if (!installed) {
      for (const name of facadeNames) delete deps[name]
      delete deps.transport; delete deps.isAdErrorInstance; delete deps.versionGate
    }
    const program = `let failureContext = ${initialContext};
      ${installed ? installedContext : ''}
      let crashProgress = { stage: 'startup', errors: 0 }, scratchLifecycle, earlyFailureReported = false;
      ${['startupFailure', 'reportEarlyFailure', 'requestWithFailureSnapshot', 'observeWithFailureSnapshot', 'crashCheckpoint', 'entryExists', 'authContract'].map(declaration).join('\n')}
      try { ${action} } catch (error) { if (error !== deps.exitSignal) throw error }
    `
    await diagnosticDriverFunction('deps', `with (deps) { return ${transpiler.transformSync(`(async () => { ${program} })()`)} }`)({ ...deps, exitSignal })
    const output = { stdout, stderr }
    safeOutput(output)
    expect(JSON.stringify(output)).not.toContain(f.path)
    expect(writes).toEqual([])
    expect(fs.existsSync(join(f.root, 'failure-evidence'))).toBe(false)
    expect(fs.readdirSync(f.root).filter(name => /failure|snapshot/.test(name))).toEqual([])
    return { ...output, exits }
  }
  function refused(r: Awaited<ReturnType<typeof startup>>, reason: string, detail: unknown = {}) {
    const payload = { errorClass: 'other', reason, detail }
    expect(r.stdout).toEqual([`recorded: codex-startup-failure ${JSON.stringify(payload)}`])
    expect(r.stderr).toEqual([`recorded: codex-stop ${failure.codexTrialStop(reason, 'prepare')}`, 'FAIL: codex-delivery: guarded native preparation failed'])
    expect(r.exits).toEqual([1])
    safeOutput(payload)
  }
  const preparation: [string, string, Record<string, unknown>][] = [
    ['private directory ancestor escapes scratch root', 'private-directory-ancestor-invalid', { existing: '/private-path-without-token' }],
    ['private directory escapes scratch root', 'private-directory-invalid', { path: '/private-path-without-token', lstatSync: () => ({ isSymbolicLink: () => true }) }],
    ['single login mount and scenario shim are required', 'login-or-shim-contract-invalid', { CODEX_AUTH_MOUNT: '/private-path-without-token', existsSync: () => false }],
    ['Codex home must be 0700', 'codex-home-mode-invalid', { lstatSync: () => ({ mode: 0o755 }) }],
    ['native Codex version mismatch', 'native-codex-version-mismatch', { exit: 0, stdout: wrongValue }],
  ]
  for (const installed of [false, true]) {
    const phase = installed ? 'after facade context' : 'before packed bindings'
    test.each(preparation)(`startup preparation ${phase}: %s`, async (message, reason, overrides) => {
      const f = fixture()
      try {
        const action = `async function prepare() { ${assertion(message)} }\n${prepareStart.getText(tree)}`
        refused(await startup(f, action, installed, overrides), reason)
      } finally { f.cleanup() }
    })
    test.each(['authContract'])(`startup lifecycle ${phase}: %s`, async name => {
      const f = fixture()
      try {
        const action = `async function prepare() { await ${name}('prepare') }\n${prepareStart.getText(tree)}`
        refused(await startup(f, action, installed), 'scratch-lifecycle-unprepared')
      } finally { f.cleanup() }
    })
    test(`startup unknown dependency ${phase} has a safe fallback`, async () => {
      const f = fixture()
      try {
        const error = Object.assign(new Error(f.path + session + wrongValue), { path: f.path, session, value: wrongValue })
        refused(await startup(f, 'startupFailure(privateError)', installed, { privateError: error }), 'unclassified-harness-error')
      } finally { f.cleanup() }
    })
  }
  test.each(['known', 'unknown'])('startup client-create %s rejection retains its site', async kind => {
    const f = fixture()
    let creates = 0
    try {
      const error = kind === 'known' ? new ErrStoreBusy('client-create', 'ErrStoreBusy', f.path + session + wrongValue) : new Error(f.path + session + wrongValue)
      const r = await startup(f, clientStart.getText(tree), true, { transport: { Client: { create: async () => { creates++; throw error } } } })
      refused(r, 'ad-client-create-failed', { adErrorClass: kind === 'known' ? 'ErrStoreBusy' : 'unknown-ad-error' })
      expect(creates).toBe(1)
    } finally { f.cleanup() }
  })
  test.each(['path', 'version', 'close'])('startup contract refusal %s uses the actual close and reporter', async kind => {
    const f = fixture()
    let creates = 0, closes = 0
    try {
      const client = { binaryPath: kind === 'path' ? f.path + wrongValue : f.path, binaryVersion: session,
        close: async () => { closes++; if (kind === 'close') throw new ErrTrailWrite('close', 'ErrTrailWrite', f.path + session + wrongValue) } }
      const r = await startup(f, `${clientStart.getText(tree)}\n${clientContract.getText(tree)}`, true, {
        transport: { Client: { create: async () => { creates++; return client } } },
        versionGate: { meetsPhase1Floor: () => kind !== 'version' && kind !== 'close' },
      })
      refused(r, kind === 'close' ? 'ad-close-failed' : 'ad-client-contract-invalid', kind === 'close' ? { adErrorClass: 'ErrTrailWrite' } : {})
      expect(creates).toBe(1); expect(closes).toBe(1)
    } finally { f.cleanup() }
  })
  test('startup accepted client contract performs no refusal, close or snapshot', async () => {
    const f = fixture()
    let closes = 0
    try {
      const r = await startup(f, `${clientStart.getText(tree)}\n${clientContract.getText(tree)}`, true, {
        transport: { Client: { create: async () => ({ binaryPath: f.path, binaryVersion: 'synthetic-version', close: async () => { closes++ } }) } },
      })
      expect(r).toEqual({ stdout: [], stderr: [], exits: [] }); expect(closes).toBe(0)
    } finally { f.cleanup() }
  })
})

describe('actual catch unknown fallback', () => {
  test.each(['direct', 'AD get'])('unlatched undefined from %s reaches the real catch record and snapshot', async origin => {
    const f = fixture()
    try {
      const action = origin === 'direct' ? 'throw undefined' : 'await failureContext.adCall("get", async () => { throw undefined })'
      const r = await capture(f, action)
      const expected = { errorClass: 'other', reason: origin === 'direct' ? 'unclassified-harness-error' : 'ad-get-failed',
        detail: origin === 'direct' ? {} : { adErrorClass: 'unknown-ad-error' } }
      expect(r.caught).toBeUndefined(); expect(r.exit).toBe(1)
      expect(r.records).toEqual([{ label: 'failure', value: { stage: 'synthetic-check', key: null, ...expected } }])
      const disk = failureSnapshot.readCodexFailureSnapshot(join(f.root, 'failure-evidence/codex-failure-ai.json'))
      expect(disk).toEqual({ status: 'valid', value: { version: 1, mode: 'ai', failure: expected, row: null, rollout: null } })
      safeOutput(disk); safeOutput(r.records)
    } finally { f.cleanup() }
  })
  test('latched NaN retains its frozen oracle diagnostic and snapshot through the real catch', async () => {
    const f = fixture()
    try {
      const before = evidence.projectCodexRollout(f.bytes(), session)
      const r = await capture(f, `
        await rollout();
        stage = 'AI-AC15-part-1-native completion and answer oracle';
        try { latchFatalOracle(NaN, 'oracle-rejected') } catch {}
        lastRow = { state: 'ended', matched: Object.fromEntries(failure.IDENTITY_FIELDS.map(field => [field, false])), jsonlPathPresent: false, sessionIdPresent: false };
        lastRollout = failureSnapshot.emptyRolloutSummary(1);
        throw NaN;`, { functions: ['row', 'rollout'] })
      expect(Object.is(r.caught, NaN)).toBe(true)
      mapped(r, 'oracle-rejected')
      expect(r.stage).toBe('AI-AC15-part-1-native completion and answer oracle')
      const disk = failureSnapshot.readCodexFailureSnapshot(join(f.root, 'failure-evidence/codex-failure-ai.json'))
      expect(disk).toEqual({ status: 'valid', value: { version: 1, mode: 'ai',
        failure: { errorClass: 'other', reason: 'oracle-rejected', detail: {} },
        row: failureSnapshot.projectCodexRowSummary(f.row, 'cscb_synthetic', f.work),
        rollout: { size: f.bytes().length, incomplete: false, recordCount: 7, lastRecordKind: 'task_complete', lastRecordOffset: before.records.at(-1)!.offset },
      } })
      expect(disk.value).toEqual(r.fatalOracle.snapshot)
      safeOutput(disk); safeOutput(r.records)
    } finally { f.cleanup() }
  })
  test.each(['arbitrary-error', 'non-error', 'hostile-getters', 'hostile-toJSON', 'base-impostor'])('%s never serializes an unknown error object', async name => {
    const f = fixture()
    try { mapped(await capture(f, 'throw privateError', { deps: { privateError: adError(name) } }), 'unclassified-harness-error') }
    finally { f.cleanup() }
  })
  test.each(compatibility)('%s keeps its established errorClass', async name => {
    const f = fixture()
    try {
      const r = await capture(f, 'throw privateError', { deps: { privateError: adError(name) } })
      // An AD error without a call-site association has no invented verb.
      mapped(r, 'unclassified-harness-error', {}, name)
    } finally { f.cleanup() }
  })
})

describe('fatal oracle reason reaches the actual catch', () => {
  test.each(['exchange-failed-or-model-changed', 'unexpected-tool', 'positive-usage-missing', 'duplicate-takeins-differ'])('direct oracle %s retains its safe reason', async reason => {
    const f = fixture()
    try {
      if (reason === 'exchange-failed-or-model-changed') {
        f.rows.push({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'later-turn' }, timestamp: new Date(1010).toISOString() },
          { type: 'turn_context', payload: { model: wrongValue, turn_id: 'later-turn' }, timestamp: new Date(1011).toISOString() })
      }
      if (reason === 'unexpected-tool') f.rows.splice(5, 0, { type: 'response_item', payload: { type: 'function_call', name: 'synthetic-tool' }, timestamp: new Date(1003).toISOString() })
      if (reason === 'positive-usage-missing') f.rows.splice(5, 1)
      const data = evidence.projectCodexRollout(f.bytes(), session), window = { session, model, offset: 0, sentAt: 1000, text }
      const action = reason === 'duplicate-takeins-differ' ? 'oracle.assertCodexDuplicateTakeins(data, window, window)' : 'oracle.assertCodexAnswer(data, window, { status: "received" }, { noTools: true })'
      const r = await capture(f, action, { deps: { data, window } })
      expect(r.caught.reason).toBe(reason); mapped(r, reason)
    } finally { f.cleanup() }
  })
  test.each(['read-back-differs', 'answer-not-json', 'native-turn-invalid', 'native-turn-failed', 'model-mismatch'])('%s is preserved with one oracle record and no retry', async reason => {
    const f = fixture()
    try {
      if (reason === 'read-back-differs') (f.rows[4]!.payload as any).content[0].text = JSON.stringify({ status: wrongValue })
      if (reason === 'answer-not-json') (f.rows[4]!.payload as any).content[0].text = '{' + wrongValue
      if (reason === 'native-turn-invalid') f.rows.splice(4, 1)
      if (reason === 'native-turn-failed') (f.rows.at(-1)!.payload as any).type = 'turn_aborted'
      if (reason === 'model-mismatch') (f.rows[2]!.payload as any).model = wrongValue
      fs.writeFileSync(f.path, f.bytes())
      const r = await capture(f, 'await completedItem(1, 1, { status: "received" })', { functions: ['row', 'rollout', 'poll', 'completedItem'] })
      mapped(r, reason)
      expect(r.stderr[0]).toBe(`recorded: codex-stop ${reason === 'native-turn-invalid' || reason === 'native-turn-failed' ? 'turn-failed' : 'oracle'}`)
      const oracles = r.records.filter(r => r.label === 'oracle')
      expect(oracles).toHaveLength(1); expect(oracles[0]!.value.reason).toBe(reason)
      expect(r.stage).toBe('native completion and answer oracle'); expect(r.reads).toBe(1); expect(r.elapsed).toBe(0)
    } finally { f.cleanup() }
  })
  test('first oracle cause and stage survive later latch attempts; cleanup polls still run', async () => {
    const f = fixture(), first = Object.assign(new Error(wrongValue), { reason: 'native-turn-invalid', fields: ['completion'] })
    let gets = 0
    try {
      const r = await capture(f, `
        stage = 'AI-AC15-part-1-native completion and answer oracle';
        record('oracle', oracle.codexOracleFailure('AC15', first));
        try { latchFatalOracle(first) } catch {}
        stage = 'later-stage'; try { latchFatalOracle(second) } catch {}
        await poll('row retirement', async () => { await client.get({}); return true }, 30000, 'cleanup');
        await sendWaiting({ text: 'later send' });`, {
        functions: ['poll', 'sendWaiting'], deps: { first, second: new Error(wrongValue), waiting: async () => {}, client: { get: async () => { gets++ }, sendKeys: async () => { throw new Error('unexpected later send') } } },
      })
      mapped(r, 'native-turn-invalid'); expect(r.caught).toBe(first); expect(r.stage).toBe('AI-AC15-part-1-native completion and answer oracle')
      expect(r.stderr.filter(line => line.startsWith('recorded: codex-stop'))).toEqual(['recorded: codex-stop turn-failed'])
      expect(r.records.filter(r => r.label === 'oracle')).toHaveLength(1); expect(gets).toBe(1); expect(r.elapsed).toBe(0)
    } finally { f.cleanup() }
  })
  test('oracle-origin unknown failure uses oracle-rejected', async () => {
    const f = fixture()
    try {
      const r = await capture(f, 'await completedItem(1, 1, { status: "received" })', { functions: ['row', 'rollout', 'poll', 'completedItem'],
        deps: { oracle: { ...oracle, assertCodexAnswer: () => { throw new Error(wrongValue) } } } })
      mapped(r, 'oracle-rejected'); expect(r.records.filter(r => r.label === 'oracle').map(r => r.value.reason)).toEqual(['oracle-rejected'])
    } finally { f.cleanup() }
  })
})

describe('crash protocol assertion classes', () => {
  test.each(['schema', 'protocol', 'exit', 'marker', 'bound'])('%s reaches the actual failure catch', async kind => {
    const f = fixture()
    try {
      const file = join(f.root, 'checkpoint.json'), marker = join(f.root, 'marker.json')
      const value = { version: 1, pid: 321, instance: 'cscb_codex_gate', stage: 'text-call-start', firstSeq: 1, successorSeq: 2,
        prepared: true, clientReady: true, queueReady: true, textStarted: true, textReturned: false, failed: false, errors: 0, error: 'none' }
      if (kind === 'protocol') fs.writeFileSync(file, '{' + wrongValue)
      if (kind === 'marker') { crashProtocol.publishCrashProgress(file, value as any); crashProtocol.publishCrashProgress(marker, value as any) }
      const action = kind === 'schema' ? 'crashProtocol.projectCrashProgress(privateValue, 321, "cscb_codex_gate")' : `await crashProtocol.waitForCrashBoundary({
        child: { pid: 321, exitCode: ${kind === 'exit' ? '1' : 'null'}, signalCode: null }, checkpoint: file, marker, instance: 'cscb_codex_gate',
        journal: () => [], counts: () => ({ queue: 0, text: 0, enter: 0 }), diagnostic: value => record('crash-worker', value),
        bound: () => record('bound', { step: 'real child text barrier', milliseconds: 180000 }), now: Date.now, sleep: Bun.sleep,
      })`
      const r = await capture(f, action, { deps: { file, marker, privateValue: { value: wrongValue } } })
      mapped(r, kind === 'schema' ? 'crash-checkpoint-invalid' : kind === 'protocol' ? 'crash-protocol-invalid' : kind === 'exit' ? 'crash-worker-exited-before-boundary' : kind === 'marker' ? 'crash-marker-boundary-mismatch' : 'crash-boundary-observation-bound-exceeded')
    } finally { f.cleanup() }
  })
})

describe('new import-safe shared mapper contract (separate from baseline site controls)', () => {
  test('unknown safe-looking AD class names and arbitrary objects never widen the catalogue', async () => {
    const module = await import(helperURL.href)
    for (const error of [adError('hostile-getters'), adError('hostile-toJSON'), { reason: 'private-row-without-token', detail: { path: 'private-path-without-token' } }]) {
      const projected = module.mapCodexFailure(error)
      safeOutput(projected)
      expect(projected).toEqual({ errorClass: 'other', reason: 'unclassified-harness-error', detail: {} })
    }
  })
})

describe('transientRead context contract (round 2, separate from baseline site controls)', () => {
  const retried = ['ErrStoreBusy', 'ErrCallTimeout', 'ErrTmuxUnresponsive']
  async function context() {
    const module: any = await import(helperURL.href)
    expect(module.TRANSIENT_AD_READ_CLASSES, 'missing closed transient read export').toEqual(retried)
    const value = module.createCodexFailureContext(diagnosticConstructors, isAdErrorInstance)
    expect(typeof value.transientRead).toBe('function')
    return value
  }
  async function associate(value: any, verb: string, error: unknown) {
    let rejected = false
    try { await value.adCall(verb, async () => { throw error }) }
    catch (caught) { rejected = true; expect(caught).toBe(error) }
    expect(rejected).toBe(true)
    safeOutput(value.map(error))
  }
  test.each(['get', 'find-missing'].flatMap(verb => retried.map(name => ({ verb, name }))))('$verb recognizes only its exact associated $name rejection', async ({ verb, name }) => {
    const value = await context(), other = await context(), error = adError(name)
    expect(value.transientRead(error)).toBeUndefined()
    await associate(value, verb, error)
    const result = value.transientRead(error)
    safeOutput(result); expect(result).toBe(name)
    expect(value.transientRead(adError(name))).toBeUndefined()
    expect(other.transientRead(error)).toBeUndefined()
    expect(value.map(error)).toEqual({ errorClass: 'other', reason: `ad-${verb}-failed`, detail: { adErrorClass: name } })
  })
  test.each(['send-keys', 'kill', 'spawn', 'close', 'client-create'].flatMap(verb => retried.map(name => ({ verb, name }))))('$verb never makes $name retryable', async ({ verb, name }) => {
    const value = await context(), error = adError(name)
    await associate(value, verb, error)
    const result = value.transientRead(error)
    safeOutput({ result }); expect(result).toBeUndefined()
  })
  test('non-transient, unknown, primitive, harness and oracle rejections stay unrecognized', async () => {
    const value = await context()
    const oracleError = Object.assign(new Error(wrongValue), { reason: 'native-turn-invalid' })
    const errors = [...failure.AD_ERROR_NAMES.filter((name: string) => !retried.includes(name)).map(adError),
      adError('base-impostor'), adError('arbitrary-error'), wrongValue, undefined, NaN,
      failure.harnessError('ad-row-identity-mismatch', { fields: ['cwd'] }), oracleError,
      adError('hostile-getters'), adError('hostile-toJSON')]
    for (const error of errors) {
      await associate(value, 'get', error)
      const result = value.transientRead(error)
      safeOutput({ result }); expect(result).toBeUndefined()
    }
  })
  test('nested non-read association cannot be relabeled by an outer get call', async () => {
    const value = await context(), error = adError('ErrStoreBusy')
    try { await value.adCall('get', () => value.adCall('send-keys', async () => { throw error })) } catch (caught) { expect(caught).toBe(error) }
    safeOutput(value.map(error))
    expect(value.map(error)).toEqual({ errorClass: 'other', reason: 'ad-send-keys-failed', detail: { adErrorClass: 'ErrStoreBusy' } })
    expect(value.transientRead(error)).toBeUndefined()
  })
})
