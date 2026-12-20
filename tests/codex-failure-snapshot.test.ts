/** b.tkq: synthetic failure evidence only. Never runs the image entrypoint. */
import { expectResolution } from './test-helpers/promise-assertions.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { appendFileSync, chmodSync, chownSync, closeSync, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import * as fs from 'node:fs'
import * as evidence from './real-agent/codex-evidence.ts'
import { projectFailureState } from './real-agent/ai-failure-diagnostics.ts'
import { assertNoLeak, LEAK_SENTINEL, writtenFile } from './test-helpers/credentials.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import { ErrStoreBusy, ErrCallTimeout, ErrTmuxUnresponsive, ErrInternal } from '../src/agent-director-errors.ts'
import { isAdErrorInstance } from '../src/ad-error-class.ts'

const modes = ['ai', 'gate', 'observe', 'crash-worker', 'start', 'deliver', 'recover', 'unknown'] as const
const identityFields = ['instance_id', 'agent', 'labels.tag_prompt', 'relay_mode', 'cwd'] as const
type CleanupStep = 'stop' | 'kill' | 'close' | 'auth'
const roots: string[] = []
function scratch() { const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-snapshot-'))); roots.push(root); return root }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const privateSession = `session-${LEAK_SENTINEL}`, privateValue = `row-${LEAK_SENTINEL}`
function noPrivate(value: unknown, paths: string[] = []) {
  assertNoLeak(value)
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const marker of [privateSession, privateValue, ...paths]) expect(text).not.toContain(marker)
}
const matched = () => Object.fromEntries(identityFields.map(field => [field, true]))
const failure = (reason = 'unclassified-harness-error', detail: any = {}) => ({ errorClass: 'other', reason, detail })
function safeSnapshot(mode: string = 'ai'): any {
  return { version: 1, mode, failure: failure(), rollout: null, row: null }
}

/** Extract declarations and the entire real dispatcher/catch/finally. Scenario
 * bodies are injected, but row(), rollout(), start(), record() and cleanup are
 * real. AST extraction also retains new observation/reporting declarations.
 * The baseline runs without importing either proposed new helper module. */
async function driver(mode: string = 'ai', options: { bytes?: Buffer; row?: any; getError?: unknown; liveIds?: readonly string[]; get?: (attempt: number, row: any, instanceId: string) => any; writerFailure?: boolean; stopFailure?: boolean; stopError?: unknown; cleanupFailures?: readonly CleanupStep[] } = {}) {
  const root = scratch(), stateDir = join(root, 'codex-delivery-state'), codexHome = join(root, 'home/.codex'), work = join(root, `work-${LEAK_SENTINEL}`)
  mkdirSync(join(codexHome, 'sessions'), { recursive: true }); mkdirSync(stateDir); mkdirSync(work)
  const rolloutPath = join(codexHome, 'sessions', `rollout-${LEAK_SENTINEL}.jsonl`)
  const owner = JSON.stringify({ type: 'session_meta', payload: { id: privateSession } }) + '\n'
  const message = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `多字🙂-${LEAK_SENTINEL}` }] } }) + '\n'
  const prefix = Buffer.from(owner + message), bytes = options.bytes ?? Buffer.concat([prefix, Buffer.from('{broken\n')])
  writeFileSync(rolloutPath, bytes)
  const goodRow = { instance_id: 'cscb_codex_delivery', agent: 'codex', labels: { tag_prompt: '1' }, relay_mode: 'on', cwd: work,
    state: 'working', jsonl_path: rolloutPath, session_id: privateSession }
  let currentRow = options.row === undefined ? goodRow : options.row, currentError = options.getError, readError: unknown, resolutionError: unknown
  const source = readFileSync(new URL('./real-agent/codex-delivery.ts', import.meta.url), 'utf8')
  const tree = ts.createSourceFile('driver.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const statements = [...tree.statements]
  const dispatch = statements.find(s => ts.isTryStatement(s) && s.getText(tree).includes('process.argv.slice(2)'))
  if (!dispatch) throw new Error('real dispatcher/catch/finally not found')
  const overrides = new Set(['publishOutput', 'prepare', 'startupFailure', 'buildEngine', 'observe', 'gate', 'crashWorker', 'ai', 'accept', 'delivered', 'retired'])
  const functions = statements.filter(ts.isFunctionDeclaration).filter(s => !overrides.has(s.name?.text ?? ''))
    .map(s => s.getText(tree).replace(/^async function start\(/, 'async function realStart(')).join('\n')
  const globals = statements.filter(ts.isVariableStatement).filter(s => {
    const at = s.getStart(tree)
    return at >= source.indexOf('let instance =') && at < source.indexOf('const shim =')
      || s.declarationList.declarations.some(d => ts.isIdentifier(d.name) && ['crashProgress', 'scratchLifecycle'].includes(d.name.text))
  }).map(s => s.getText(tree)).join('\n')
  const out: string[] = [], errors: string[] = [], atCleanup: { step: string; text?: string }[] = [], cleanupCalls: string[] = []
  const cleanupSteps: CleanupStep[] = [], evidenceOrder: string[] = [], publications: string[] = [], snapshotsAtRecord: (string | undefined)[] = []
  const getTargets: string[] = [], killTargets: string[] = []
  const file = join(stateDir, 'failure-evidence', `codex-failure-${modes.includes(mode as any) ? mode : 'unknown'}.json`)
  if (options.writerFailure) writeFileSync(join(stateDir, 'failure-evidence'), `blocked-${LEAK_SENTINEL}`)
  let gets = 0, reads = 0, resolutions = 0, tick = 0
  const cleanup = (step: string) => {
    cleanupCalls.push(step)
    cleanupSteps.push(step as CleanupStep)
    atCleanup.push({ step, text: existsSync(file) ? readFileSync(file, 'utf8') : undefined })
    appendFileSync(rolloutPath, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n')
    currentRow = { ...goodRow, state: 'ended', cwd: privateValue }
  }
  const failCleanup = (step: CleanupStep) => {
    if (step === 'stop' && options.stopFailure) throw Object.hasOwn(options, 'stopError') ? options.stopError : new Error(privateValue)
    if (options.cleanupFailures?.includes(step)) throw new Error(privateValue)
  }
  const transport = { ErrDialogMaybeOpen: class extends Error {}, ErrInvalidFlags: class extends Error {},
    ErrSendKeysWhileRelayed: class extends Error {}, ErrRelayFallenBack: class extends Error {} }
  // Import-safe namespaces are optional only for executing the unfixed sites.
  const helpers: Record<string, any> = {}
  for (const [name, path] of [['failure', './real-agent/codex-failure.ts'], ['failureSnapshot', './real-agent/codex-failure-snapshot.ts']]) {
    const absolute = new URL(path!, import.meta.url).pathname
    if (existsSync(absolute)) helpers[name!] = await import(absolute)
  }
  if (helpers.failureSnapshot) {
    const actual = helpers.failureSnapshot
    helpers.failureSnapshot = { ...actual, publishCodexFailureSnapshot: (dir: string, value: unknown) => {
      actual.publishCodexFailureSnapshot(dir, value)
      publications.push(readFileSync(file, 'utf8')); evidenceOrder.push('snapshot')
    } }
  }
  const program = `
    const { root, stateDir, codexHome, work, client, evidence, transport, projectFailureState,
      readFileSync, realpathSync, writeFileSync, appendFileSync, join, recordConsole: console, process, Date, Bun,
      failure, failureSnapshot } = deps;
    const paths = { root, home: root + '/home', model: 'synthetic-model' }, key = 'codex_delivery';
    const under = (parent, child) => child.startsWith(parent + '/');
    const observation = { redactRealObservation: value => value };
    ${globals}
    failureContext = failure.createCodexFailureContext(deps.diagnosticConstructors, deps.isAdErrorInstance);
    ${functions}
    let engines = { stop: async () => { deps.cleanup('stop'); deps.failCleanup('stop') } };
    let preparation, lifecycle, queue;
    const crashProtocol = { publishCrashProgress: () => {} };
    const pendingOutput = { push: console.log, join: () => '' }, rawRecords = [], borrowed = false;
    let activeLogin = true, stopUncertain = false, completedLogins = 0;
    const publishOutput = async () => {}, scan = { check() {} }, receipts = { transcriptFiles: () => [] };
    const scratch = { async activate() {}, beforeSpawn() {}, afterSpawn() {}, async finish() { deps.finalAuth() }, async reject() {} };
    scratchLifecycle = scratch;
    const tagDescription = 'synthetic instructions', codexArguments = () => [];
    for (const id of deps.liveIds ?? [instance]) liveInstances.add(id);
    return { run: async operation => {
      const observe = operation, gate = operation, crashWorker = operation, ai = operation, start = operation,
        buildEngine = operation, accept = operation, delivered = operation, retired = async () => {};
      ${dispatch.getText(tree)}
    }, row, rollout, realStart, latchFatalOracle, throwFatalOracle,
      setGetError: deps.setGetError, setRow: deps.setRow, setReadError: deps.setReadError, setResolutionError: deps.setResolutionError,
      setStage: value => { stage = value },
      stage: () => stage,
      status: () => process.exitCode };
  `
  const proc = { argv: ['bun', 'synthetic-driver', mode], env: {}, pid: 123, exitCode: 0 }
  const actual = new Function('deps', new Bun.Transpiler({ loader: 'ts' }).transformSync(program))({
    root, stateDir, codexHome, work, evidence, transport, projectFailureState, liveIds: options.liveIds, ...helpers,
    diagnosticConstructors: { ...transport, ErrStoreBusy, ErrCallTimeout, ErrTmuxUnresponsive, ErrInternal }, isAdErrorInstance,
    readFileSync: (...args: any[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith(join(codexHome, 'sessions') + '/')) { reads++; if (readError) throw readError }
      return Reflect.apply(readFileSync, undefined, args)
    },
    realpathSync: (path: string) => { resolutions++; if (resolutionError) throw resolutionError; return realpathSync(path) },
    writeFileSync, appendFileSync, join, process: proc,
    Date: { now: () => tick }, Bun: { sleep: async (ms: number) => { tick += ms } },
    cleanup, failCleanup,
    finalAuth: () => { cleanupSteps.push('auth'); failCleanup('auth') },
    client: { get: async (params: { instance_id: string }) => {
      gets++; getTargets.push(params.instance_id)
      if (currentError) throw currentError
      return options.get ? options.get(gets, currentRow, params.instance_id) : currentRow
    },
      kill: async (params: { instance_id: string }) => { killTargets.push(params.instance_id); cleanup('kill'); failCleanup('kill') },
      close: async () => { cleanupCalls.push('close'); cleanupSteps.push('close'); failCleanup('close') }, spawn: async () => {} },
    setGetError: (error: unknown) => { currentError = error }, setRow: (row: any) => { currentRow = row }, setReadError: (error: unknown) => { readError = error },
    setResolutionError: (error: unknown) => { resolutionError = error },
    recordConsole: { log: (s: string) => {
      if (s.startsWith('recorded: codex-failure ')) {
        evidenceOrder.push('record'); snapshotsAtRecord.push(existsSync(file) ? readFileSync(file, 'utf8') : undefined)
      }
      out.push(s)
    }, error: (s: string) => errors.push(s) },
  }) as { run(operation: () => Promise<unknown>): Promise<void>; row(): Promise<any>; rollout(row?: any): Promise<any>;
    realStart(label: string): Promise<any>; latchFatalOracle(error: unknown): never; throwFatalOracle(): void;
    setGetError(error: unknown): void; setReadError(error: unknown): void; setResolutionError(error: unknown): void;
    setRow(row: any): void; setStage(stage: string): void; stage(): string; status(): number }
  return { ...actual, root, stateDir, file, rolloutPath, bytes, prefix, goodRow, out, errors, atCleanup, cleanupCalls,
    cleanupSteps, evidenceOrder, publications, snapshotsAtRecord, getTargets, killTargets,
    gets: () => gets, reads: () => reads, resolutions: () => resolutions, elapsed: () => tick,
    snapshot: () => JSON.parse(readFileSync(file, 'utf8')) }
}

describe('round 3 real final-state get retries', () => {
  const classes = ['ErrStoreBusy', 'ErrCallTimeout', 'ErrTmuxUnresponsive'] as const
  const constructors = { ErrStoreBusy, ErrCallTimeout, ErrTmuxUnresponsive, ErrInternal }
  function rejection(name: keyof typeof constructors, path: string) {
    const Constructor = constructors[name] as any
    const error = name === 'ErrCallTimeout' ? new Constructor('get', 30000, 30000)
      : new Constructor('get', name, privateValue, { path, session: privateSession, row: privateValue })
    return Object.assign(error, { path, session: privateSession, row: privateValue })
  }
  function output(d: Awaited<ReturnType<typeof driver>>) {
    const file = join(d.root, 'real-final-states.jsonl'), bytes = readFileSync(file, 'utf8')
    const records = d.out.filter(line => line.startsWith('recorded: codex-'))
      .map(line => { const match = /^recorded: codex-(\S+) (.*)$/.exec(line)!; return { label: match[1], value: JSON.parse(match[2]!) } })
    noPrivate({ out: d.out, errors: d.errors, bytes, publications: d.publications }, [d.rolloutPath, d.goodRow.cwd])
    assertNoLeak(writtenFile(file))
    return { states: bytes.trim().split('\n').map(line => JSON.parse(line)), records }
  }
  function retryRecord(records: ReturnType<typeof output>['records'], name: string, count: number) {
    expect(records.filter(r => r.label === 'ad-retry')).toEqual([{ label: 'ad-retry', value: {
      step: 'final AD state', retries: { ErrStoreBusy: 0, ErrCallTimeout: 0, ErrTmuxUnresponsive: 0, [name]: count },
    } }])
  }
  test('TRR3-1 final-state gets give each live instance its own bound and preserve the first failure', async () => {
    const a = 'cscb_codex_final_a', b = 'cscb_codex_final_b'
    const attempts = new Map<string, number>(), getTimes: number[] = []
    let firstSnapshot = '', firstRecord = ''
    let d: Awaited<ReturnType<typeof driver>>
    d = await driver('ai', { liveIds: [a, b], get: (attempt, row, id) => {
      getTimes.push(d.elapsed())
      if (attempt === 1) {
        firstSnapshot = readFileSync(d.file, 'utf8')
        firstRecord = d.out.find(line => line.startsWith('recorded: codex-failure '))!
      }
      const perInstance = (attempts.get(id) ?? 0) + 1
      attempts.set(id, perInstance)
      if (id === a || id === b && perInstance === 1) throw rejection('ErrStoreBusy', d.rolloutPath)
      return { ...row, instance_id: id, state: 'waiting' }
    } })
    await d.run(async () => {
      // Preserve nonempty scenario observations in the first oracle snapshot,
      // without adding a scenario get to the final-state target sequence.
      try { await d.rollout(d.goodRow) } catch { /* parser observed the valid prefix */ }
      d.setStage('AI-AC15-original-stage')
      d.latchFatalOracle(new Error(privateValue))
    })
    const { states, records } = output(d)
    expect(d.getTargets).toEqual([...Array(40).fill(a), b, b])
    expect([...attempts]).toEqual([[a, 40], [b, 2]])
    expect(getTimes).toEqual([...Array.from({ length: 40 }, (_, index) => index * 250), 10000, 10250])
    expect(d.gets()).toBe(42); expect(d.elapsed()).toBe(10250)
    expect(states).toEqual([{ instance: a, unavailable: true }, { instance: b, state: 'waiting' }])
    const retries = (count: number) => ({ step: 'final AD state', retries: { ErrStoreBusy: count, ErrCallTimeout: 0, ErrTmuxUnresponsive: 0 } })
    expect(records.filter(record => record.label === 'bound' || record.label === 'ad-retry')).toEqual([
      { label: 'bound', value: { step: 'final AD state', milliseconds: 10000 } },
      { label: 'ad-retry', value: retries(40) },
      { label: 'ad-retry', value: retries(1) },
    ])
    expect(d.stage()).toBe('AI-AC15-original-stage'); expect(d.status()).toBe(1)
    expect(d.cleanupSteps).toEqual(['stop', 'kill', 'kill', 'close', 'auth'])
    expect(d.cleanupCalls).toEqual(['stop', 'kill', 'kill', 'close'])
    expect(d.killTargets).toEqual([a, b])
    expect(d.errors).toEqual(['FAIL: codex-delivery: native evidence incomplete; inspect retained safe observations'])
    expect(records.filter(record => record.label === 'failure')).toEqual([{ label: 'failure', value: {
      stage: 'AI-AC15-original-stage', key: null, ...failure(),
    } }])
    expect(d.out.filter(line => line.startsWith('recorded: codex-failure '))).toEqual([firstRecord])
    expect(readFileSync(d.file, 'utf8')).toBe(firstSnapshot)
    expect(d.publications).toEqual([firstSnapshot]); expect(d.snapshotsAtRecord).toEqual([firstSnapshot])
    expect(d.evidenceOrder).toEqual(['snapshot', 'record'])
    expect(d.atCleanup.map(step => step.text)).toEqual([firstSnapshot, firstSnapshot, firstSnapshot])
    expect(d.snapshot().row.state).toBe('working')
    expect(d.snapshot().rollout).toMatchObject({ size: d.bytes.length, recordCount: 2, lastRecordKind: 'message' })
    noPrivate({ firstSnapshot, firstRecord, snapshot: d.snapshot(), atCleanup: d.atCleanup, getTargets: d.getTargets, killTargets: d.killTargets }, [d.rolloutPath, d.goodRow.cwd])
    assertNoLeak(writtenFile(d.file))
  })
  const cases = classes.flatMap(name => ['passing scenario', 'latched oracle'].map(scope => [name, scope] as const))
  test.each(cases)('%s recovers final state after one rejection: %s', async (name, scope) => {
    const oracle = scope === 'latched oracle'
    let d: Awaited<ReturnType<typeof driver>>
    d = await driver('ai', { get: (attempt, row) => {
      if (attempt === 1) throw rejection(name, d.rolloutPath)
      return row
    } })
    await d.run(async () => {
      d.setStage('AI-AC15-original-stage')
      if (oracle) d.latchFatalOracle(new Error(privateValue))
    })
    const { states, records } = output(d)
    expect(states, 'a transient final get must not make the row unavailable').toEqual([{ instance: d.goodRow.instance_id, state: 'working' }])
    expect(d.gets()).toBe(2); expect(d.elapsed()).toBe(250)
    retryRecord(records, name, 1)
    expect(records.filter(r => r.label === 'bound')).toEqual([])
    expect(d.status()).toBe(oracle ? 1 : 0); expect(d.stage()).toBe('AI-AC15-original-stage')
    expect(d.cleanupSteps).toEqual(['stop', 'kill', 'close', 'auth'])
    if (oracle) {
      const original = records.find(r => r.label === 'failure')!
      expect(records.filter(r => r.label === 'failure')).toEqual([original])
      expect(original.value).toEqual({ stage: 'AI-AC15-original-stage', key: null, ...failure() })
      expect(d.publications).toEqual([readFileSync(d.file, 'utf8')])
      expect(d.snapshotsAtRecord).toEqual(d.publications)
      expect(d.snapshot()).toEqual(safeSnapshot())
      noPrivate({ snapshot: d.snapshot(), atCleanup: d.atCleanup }, [d.rolloutPath, d.goodRow.cwd])
      assertNoLeak(writtenFile(d.file))
    } else {
      expect(records.filter(r => r.label === 'failure')).toEqual([])
      expect(d.errors).toEqual([]); expect(existsSync(d.file)).toBe(false)
    }
  })
  test.each(cases)('%s expires the final get bound without changing exit status: %s', async (name, scope) => {
    const oracle = scope === 'latched oracle'
    let d: Awaited<ReturnType<typeof driver>>
    d = await driver('ai', { get: () => { throw rejection(name, d.rolloutPath) } })
    await d.run(async () => {
      d.setStage('AI-AC15-original-stage')
      if (oracle) d.latchFatalOracle(new Error(privateValue))
    })
    const { states, records } = output(d)
    expect(states).toEqual([{ instance: d.goodRow.instance_id, unavailable: true }])
    expect(records.filter(r => r.label === 'bound'), 'one rejected get must not bypass the final-state bound').toEqual([
      { label: 'bound', value: { step: 'final AD state', milliseconds: 10000 } },
    ])
    expect(d.gets()).toBe(40); expect(d.elapsed()).toBe(10000)
    retryRecord(records, name, 40)
    expect(d.status()).toBe(oracle ? 1 : 0); expect(d.stage()).toBe('AI-AC15-original-stage')
    expect(d.cleanupSteps).toEqual(['stop', 'kill', 'close', 'auth'])
    if (oracle) {
      expect(records.filter(r => r.label === 'failure')).toEqual([{ label: 'failure', value: {
        stage: 'AI-AC15-original-stage', key: null, ...failure(),
      } }])
      expect(d.publications).toEqual([readFileSync(d.file, 'utf8')])
      expect(d.snapshotsAtRecord).toEqual(d.publications)
      expect(d.snapshot()).toEqual(safeSnapshot())
      noPrivate({ snapshot: d.snapshot(), atCleanup: d.atCleanup }, [d.rolloutPath, d.goodRow.cwd])
      assertNoLeak(writtenFile(d.file))
    } else {
      expect(records.filter(r => r.label === 'failure')).toEqual([])
      expect(d.errors).toEqual([]); expect(existsSync(d.file)).toBe(false)
    }
  })
  test.each(['ErrInternal', 'unknown Error', 'primitive'] as const)('%s makes final state unavailable after exactly one get', async kind => {
    const d = await driver('ai', { get: () => {
      if (kind === 'primitive') throw privateValue
      if (kind === 'unknown Error') throw Object.assign(new Error(privateValue), { session: privateSession })
      throw rejection(kind, privateValue)
    } })
    await d.run(async () => { d.setStage('original-stage') })
    const { states, records } = output(d)
    expect(states).toEqual([{ instance: d.goodRow.instance_id, unavailable: true }])
    expect(d.gets()).toBe(1); expect(d.elapsed()).toBe(0)
    expect(records.filter(r => ['failure', 'ad-retry', 'bound'].includes(r.label!))).toEqual([])
    expect(d.status()).toBe(0); expect(d.stage()).toBe('original-stage')
    expect(d.errors).toEqual([]); expect(existsSync(d.file)).toBe(false)
    expect(d.cleanupSteps).toEqual(['stop', 'kill', 'close', 'auth'])
  })
})

describe('real caught scenario failures freeze evidence before cleanup (baseline executable)', () => {
  test.each([...modes])('%s publishes the failing read before stop and kill, unchanged by cleanup', async mode => {
    const d = await driver(mode)
    await d.run(() => d.rollout())
    expect(d.status()).toBe(1)
    expect(d.atCleanup.map(s => s.step)).toEqual(['stop', 'kill'])
    expect(d.gets()).toBe(mode === 'unknown' ? 1 : 2) // scenario read plus existing final-state read only
    expect(d.reads()).toBe(mode === 'unknown' ? 0 : 1)
    // This is deliberately the first regression assertion: baseline executes
    // the real catch, then both cleanup hooks see no snapshot.
    expect(d.atCleanup.map(s => s.text !== undefined)).toEqual([true, true])
    const snapshot = d.snapshot()
    const expected = mode === 'unknown' ? safeSnapshot('unknown') : {
      version: 1, mode, failure: failure('rollout-record-damaged', { offset: d.prefix.length }),
      rollout: { size: d.bytes.length, incomplete: false, recordCount: 2, lastRecordKind: 'message',
        lastRecordOffset: Buffer.byteLength(d.prefix.subarray(0, d.prefix.indexOf(10) + 1)) },
      row: { state: 'working', matched: matched(), jsonlPathPresent: true, sessionIdPresent: true },
    }
    if (mode === 'unknown') expected.failure = failure('driver-command-invalid')
    expect(snapshot).toEqual(expected)
    expect(d.atCleanup.map(s => s.text)).toEqual([readFileSync(d.file, 'utf8'), readFileSync(d.file, 'utf8')])
    expect(readFileSync(d.rolloutPath).length).toBeGreaterThan(d.bytes.length)
    noPrivate({ snapshot, out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
    assertNoLeak(writtenFile(d.file))
  })

  test.each(['partial', 'empty', 'partial-owner', 'unread', 'invalid-session', 'get-failed', 'absent-row'] as const)(
    '%s preserves incomplete versus never parsed and unavailable row observations', async kind => {
      const bytes = kind === 'partial' ? Buffer.from(JSON.stringify({ type: 'session_meta', payload: { id: privateSession } }) + '\n{unfinished')
        : kind === 'partial-owner' ? Buffer.from('{unfinished') : Buffer.alloc(0)
      const d = await driver('ai', { bytes, row: kind === 'absent-row' ? null : undefined,
        getError: kind === 'get-failed' ? new Error(privateValue) : undefined })
      if (kind === 'invalid-session') d.setRow({ ...d.goodRow, session_id: 'invalid session' })
      await d.run(async () => {
        if (kind === 'unread') throw new Error(privateValue)
        await d.rollout()
        throw new Error(privateValue)
      })
      expect(d.status()).toBe(1)
      expect(existsSync(d.file)).toBe(true)
      const snap = d.snapshot()
      if (['unread', 'get-failed', 'absent-row'].includes(kind)) expect(snap.rollout).toBeNull()
      else expect(snap.rollout).toEqual({ size: bytes.length, incomplete: kind === 'invalid-session' ? null : kind !== 'empty',
        recordCount: kind === 'partial' ? 1 : 0, lastRecordKind: kind === 'partial' ? 'session_meta' : null,
        lastRecordOffset: kind === 'partial' ? 0 : null })
      if (['unread', 'get-failed', 'absent-row'].includes(kind)) expect(snap.row).toBeNull()
      else expect(snap.row).toEqual({ state: 'working', matched: matched(), jsonlPathPresent: true, sessionIdPresent: true })
      if (kind === 'empty' || kind === 'partial-owner') expect(snap.failure.reason).toBe('rollout-session-ownership-absent-at-eof')
      noPrivate({ snap, out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
    })

  test.each([...identityFields])('mismatched %s is projected before row identity throws', async field => {
    const d = await driver()
    const row: any = structuredClone(d.goodRow)
    if (field === 'labels.tag_prompt') row.labels.tag_prompt = privateValue
    else row[field] = privateValue
    d.setRow(row)
    await d.run(() => d.row())
    expect(existsSync(d.file)).toBe(true)
    const snap = d.snapshot()
    expect(snap.row).toEqual({ state: 'working', matched: { ...matched(), [field]: false }, jsonlPathPresent: true, sessionIdPresent: true })
    expect(snap.failure).toEqual(failure('ad-row-identity-mismatch', { fields: [field] }))
    expect(snap.rollout).toBeNull()
    noPrivate({ snap, out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  test('a failed get retains the previous successful same-context projection', async () => {
    const d = await driver()
    await d.run(async () => { await d.row(); d.setGetError(new Error(privateValue)); await d.row() })
    expect(existsSync(d.file)).toBe(true)
    expect(d.snapshot().row).toEqual({ state: 'working', matched: matched(), jsonlPathPresent: true, sessionIdPresent: true })
    expect(d.snapshot().failure).toEqual(failure('ad-get-failed', { adErrorClass: 'unknown-ad-error' }))
    noPrivate({ snap: d.snapshot(), out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  test('a new instance clears row and rollout observations before spawn', async () => {
    const d = await driver()
    await d.run(async () => {
      try { await d.rollout() } catch { /* obtained prefix observations */ }
      d.setGetError(new Error(privateValue))
      await d.realStart('fresh')
    })
    expect(existsSync(d.file)).toBe(true)
    expect(d.snapshot().rollout).toBeNull(); expect(d.snapshot().row).toBeNull()
    noPrivate({ snap: d.snapshot(), out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  test.each(['jsonl_path', 'session_id'] as const)('missing %s retains only the corresponding presence boolean', async field => {
    const d = await driver()
    d.setRow({ ...d.goodRow, [field]: '' })
    await d.run(() => d.rollout())
    expect(existsSync(d.file)).toBe(true)
    expect(d.snapshot().row).toEqual({ state: 'working', matched: matched(), jsonlPathPresent: field !== 'jsonl_path', sessionIdPresent: field !== 'session_id' })
    expect(d.snapshot().rollout).toBeNull()
    noPrivate({ snap: d.snapshot(), out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  test('a failed file read retains successful same-context bytes and prefix summary', async () => {
    const d = await driver()
    await d.run(async () => {
      try { await d.rollout() } catch { /* got bytes before parser failure */ }
      d.setReadError(Object.assign(new Error(privateValue), { code: 'EIO', path: d.rolloutPath }))
      await d.rollout()
    })
    expect(existsSync(d.file)).toBe(true)
    expect(d.snapshot().failure).toEqual(failure('rollout-read-failed', { code: 'EIO' }))
    expect(d.snapshot().rollout).toMatchObject({ size: d.bytes.length, recordCount: 2, lastRecordKind: 'message' })
    noPrivate({ snap: d.snapshot(), out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  const contextChanges = (['jsonl_path', 'session_id'] as const).flatMap(field =>
    (['resolution', 'read'] as const).flatMap(operation => (['default', 'supplied-row'] as const).map(read => [field, operation, read] as const)))
  test.each(contextChanges)('CR1-2 changed %s before %s failure via %s clears the previous successful rollout', async (field, operation, read) => {
    const bytes = Buffer.from(JSON.stringify({ type: 'session_meta', payload: { id: privateSession } }) + '\n')
    const d = await driver('ai', { bytes })
    const changed = { ...d.goodRow, [field]: field === 'jsonl_path' ? d.rolloutPath + '-next' : `next-${privateSession}` }
    // Both candidate paths exist, so exactly the planted filesystem operation
    // fails; no ownership/parser failure can stand in for the intended edge.
    if (field === 'jsonl_path') writeFileSync(changed.jsonl_path, bytes)
    await d.run(async () => {
      const first = await d.rollout()
      expect(first.data.records).toHaveLength(1)
      d.setRow(changed)
      const error = Object.assign(new Error(privateValue), { code: 'EIO', path: changed.jsonl_path, session: changed.session_id })
      if (operation === 'resolution') d.setResolutionError(error)
      else d.setReadError(error)
      await d.rollout(read === 'supplied-row' ? changed : undefined)
    })
    expect(d.status()).toBe(1)
    expect(d.gets()).toBe(read === 'default' ? 3 : 2) // first + optional second + existing final-state read
    expect(d.resolutions()).toBe(2)
    expect(d.reads()).toBe(operation === 'resolution' ? 1 : 2)
    expect(d.elapsed()).toBe(0)
    const snapshot = d.snapshot()
    expect(snapshot.rollout).toBeNull()
    expect(snapshot.row).toEqual({ state: 'working', matched: matched(), jsonlPathPresent: true, sessionIdPresent: true })
    expect(snapshot.failure).toEqual(failure(operation === 'resolution' ? 'rollout-path-resolution-failed' : 'rollout-read-failed', { code: 'EIO' }))
    expect(d.atCleanup.map(s => s.text)).toEqual([readFileSync(d.file, 'utf8'), readFileSync(d.file, 'utf8')])
    expect(d.cleanupCalls).toEqual(['stop', 'kill', 'close'])
    noPrivate({ snapshot, out: d.out, errors: d.errors }, [d.rolloutPath, changed.jsonl_path, changed.session_id, d.goodRow.cwd])
    assertNoLeak(writtenFile(d.file))
  })

  test('oversize bytes are measured before the bound throws and are never parsed for diagnostics', async () => {
    const bytes = Buffer.alloc(33554433, 32), d = await driver('observe', { bytes })
    await d.run(() => d.rollout())
    expect(existsSync(d.file)).toBe(true)
    expect(d.snapshot().failure).toEqual(failure('rollout-observation-bound-exceeded'))
    expect(d.snapshot().rollout).toEqual({ size: bytes.length, incomplete: null, recordCount: 0, lastRecordKind: null, lastRecordOffset: null })
    noPrivate({ snap: d.snapshot(), out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  test('unknown syntactically safe record kinds and row states never cross the summary boundary', async () => {
    const owner = JSON.stringify({ type: 'session_meta', payload: { id: privateSession } }) + '\n'
    const record = JSON.stringify({ type: 'event_msg', payload: { type: `PrivateKind${LEAK_SENTINEL}` } }) + '\n'
    const d = await driver('ai', { bytes: Buffer.from(owner + record + '{bad\n') })
    d.setRow({ ...d.goodRow, state: privateValue })
    await d.run(() => d.rollout())
    expect(existsSync(d.file)).toBe(true)
    expect(d.snapshot().row.state).toBe('unreadable')
    expect(d.snapshot().rollout.lastRecordKind).toBe('unknown')
    noPrivate({ snap: d.snapshot(), out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  test('cleanup-only stop failure records the last scenario observations before native kill', async () => {
    const d = await driver('ai', { stopFailure: true })
    await d.run(async () => { await d.row() })
    expect(d.status()).toBe(1)
    expect(d.atCleanup.map(s => s.step)).toEqual(['stop', 'kill'])
    expect(d.atCleanup.find(s => s.step === 'kill')?.text).toBeDefined()
    expect(d.snapshot().row.state).toBe('working')
    expect(d.snapshot().rollout).toBeNull()
    noPrivate({ snap: d.snapshot(), out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  test('CR1-1 cleanup-only undefined rejection retains the fallback record and snapshot and finishes cleanup', async () => {
    const d = await driver('ai', { stopFailure: true, stopError: undefined })
    expect(await expectResolution(d.run(async () => {}))).toBeUndefined()
    expect(d.status()).toBe(1)
    expect(d.cleanupCalls).toEqual(['stop', 'kill', 'close'])
    expect(d.gets()).toBe(1); expect(d.reads()).toBe(0); expect(d.elapsed()).toBe(0)
    const snapshot = d.snapshot()
    expect(snapshot).toEqual(safeSnapshot('ai'))
    expect(d.atCleanup.find(s => s.step === 'kill')?.text).toBe(readFileSync(d.file, 'utf8'))
    expect(d.errors).toEqual(['FAIL: codex-delivery: engine cleanup failed'])
    noPrivate({ snapshot, out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
    assertNoLeak(writtenFile(d.file))
    const records = d.out.filter(line => line.startsWith('recorded: codex-failure ')).map(line => JSON.parse(line.slice('recorded: codex-failure '.length)))
    expect(records).toEqual([{ stage: 'cleanup: engine stop', key: null, ...failure() }])
  })

  const cleanupCases = [
    ['stop', 'cleanup: engine stop', 'unclassified-harness-error', {}, 'FAIL: codex-delivery: engine cleanup failed'],
    ['kill', 'cleanup: native row kill', 'ad-kill-failed', { adErrorClass: 'unknown-ad-error' }, 'FAIL: codex-delivery: native row cleanup failed'],
    ['close', 'cleanup: transport close', 'ad-close-failed', { adErrorClass: 'unknown-ad-error' }, 'FAIL: codex-delivery: transport cleanup failed'],
    ['auth', 'cleanup: auth contract', 'unclassified-harness-error', {}, 'FAIL: codex-delivery: scratch auth/config lifecycle contract failed'],
  ] as const
  function checkSingleFailure(d: Awaited<ReturnType<typeof driver>>, diagnostic: ReturnType<typeof failure>, stage: string, expectedErrors: readonly string[]) {
    const snapshot = d.snapshot(), text = readFileSync(d.file, 'utf8')
    const records = d.out.filter(line => line.startsWith('recorded: codex-failure '))
      .map(line => JSON.parse(line.slice('recorded: codex-failure '.length)))
    expect(d.status()).toBe(1)
    expect(d.cleanupSteps).toEqual(['stop', 'kill', 'close', 'auth'])
    expect(d.errors).toEqual([...expectedErrors])
    expect(d.publications).toEqual([text])
    expect(d.evidenceOrder).toEqual(['snapshot', 'record'])
    expect(d.snapshotsAtRecord).toEqual([text])
    expect(snapshot.failure).toEqual(diagnostic)
    noPrivate({ records, snapshot, out: d.out, errors: d.errors, publications: d.publications, snapshotsAtRecord: d.snapshotsAtRecord }, [d.rolloutPath, d.goodRow.cwd])
    assertNoLeak(writtenFile(d.file))
    expect(records).toEqual([{ stage, key: null, ...diagnostic }])
  }
  test.each(cleanupCases)('CR1b cleanup-only %s publishes once before its %s record and finishes cleanup', async (step, stage, reason, detail, line) => {
    const d = await driver('ai', { cleanupFailures: [step] })
    expect(await expectResolution(d.run(async () => {}))).toBeUndefined()
    checkSingleFailure(d, failure(reason, detail), stage, [line])
    expect(d.snapshot()).toEqual({ ...safeSnapshot(), failure: failure(reason, detail) })
    expect(d.gets()).toBe(1); expect(d.reads()).toBe(0); expect(d.elapsed()).toBe(0)
  })

  test('CR1b scenario failure survives cleanup failure and retention stays local to its driver run', async () => {
    const d = await driver('ai', { cleanupFailures: ['stop'] })
    await d.run(() => d.rollout())
    const diagnostic = failure('rollout-record-damaged', { offset: d.prefix.length })
    checkSingleFailure(d, diagnostic, 'prepare', [
      'FAIL: codex-delivery: native evidence incomplete; inspect retained safe observations',
      'FAIL: codex-delivery: engine cleanup failed',
    ])
    expect(d.snapshot().rollout).toMatchObject({ size: d.bytes.length, incomplete: false, recordCount: 2, lastRecordKind: 'message' })
    expect(d.snapshot().row.state).toBe('working')
    expect(d.atCleanup.map(s => s.text)).toEqual([d.publications[0], d.publications[0]])
    // A prior scenario record suppresses only that run's cleanup record; a
    // separate driver must still publish its first cleanup-only failure.
    const fresh = await driver('ai', { cleanupFailures: ['stop'] })
    await fresh.run(async () => {})
    checkSingleFailure(fresh, failure(), 'cleanup: engine stop', ['FAIL: codex-delivery: engine cleanup failed'])
  })

  test('CR1b two cleanup failures retain only the first record and snapshot', async () => {
    const d = await driver('ai', { cleanupFailures: ['kill', 'close'] })
    await d.run(async () => {})
    checkSingleFailure(d, failure('ad-kill-failed', { adErrorClass: 'unknown-ad-error' }), 'cleanup: native row kill', [
      'FAIL: codex-delivery: native row cleanup failed',
      'FAIL: codex-delivery: transport cleanup failed',
    ])
    expect(d.snapshot()).toEqual({ ...safeSnapshot(), failure: failure('ad-kill-failed', { adErrorClass: 'unknown-ad-error' }) })
    expect(d.gets()).toBe(1); expect(d.reads()).toBe(0); expect(d.elapsed()).toBe(0)
  })

  test('the first latched oracle snapshot survives later reads, row changes and a second latch', async () => {
    const d = await driver()
    await d.run(async () => {
      try { await d.rollout() } catch { /* retain the real partial parse summary */ }
      d.setStage('AI-AC15-part-3')
      try { d.latchFatalOracle(new Error(privateValue)) } catch { /* engine handled callback rejection */ }
      d.setRow({ ...d.goodRow, state: 'ended' }); await d.row()
      writeFileSync(d.rolloutPath, '')
      try { await d.rollout() } catch { /* later read must not replace latch facts */ }
      d.setStage('later-part')
      try { d.latchFatalOracle(new Error('second private cause')) } catch { /* same first cause */ }
      d.throwFatalOracle()
    })
    expect(existsSync(d.file)).toBe(true)
    expect(d.snapshot().row.state).toBe('working')
    expect(d.snapshot().rollout).toMatchObject({ size: d.bytes.length, recordCount: 2, lastRecordKind: 'message' })
    expect(d.out.find(s => s.startsWith('recorded: codex-failure '))).toContain('AI-AC15-part-3')
    noPrivate({ snap: d.snapshot(), out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })

  test('snapshot writer failure emits one fixed line and preserves original failure, exit and cleanup', async () => {
    const d = await driver('ai', { writerFailure: true })
    await d.run(() => d.rollout())
    expect(d.status()).toBe(1)
    expect(d.atCleanup.map(s => s.step)).toEqual(['stop', 'kill'])
    expect([...d.out, ...d.errors].filter(s => s === 'recorded: codex failure snapshot unavailable')).toHaveLength(1)
    const line = d.out.find(s => s.startsWith('recorded: codex-failure '))!
    expect(JSON.parse(line.slice('recorded: codex-failure '.length))).toMatchObject({ ...failure('rollout-record-damaged', { offset: d.prefix.length }) })
    noPrivate({ out: d.out, errors: d.errors }, [d.rolloutPath, d.goodRow.cwd])
  })
})

/** Proposed helper I/O contract, analogous to codex-crash-barrier.ts. These
 * imports live inside a separate describe so missing baseline modules cannot
 * prevent executing the actual catch/finally regressions above. */
async function snapshotModule(): Promise<{
  projectCodexFailureSnapshot(value: unknown): any;
  publishCodexFailureSnapshot(stateDir: string, value: unknown): void;
  readCodexFailureSnapshot(file: string): { status: 'valid' | 'missing' | 'invalid'; value?: any };
}> { const path = resolve('tests/real-agent/codex-failure-snapshot.ts'); return import(path) }
function snapshotFile(stateDir: string, mode = 'ai') { return join(stateDir, 'failure-evidence', `codex-failure-${mode}.json`) }

/** Run the real import-safe helper with only its filesystem boundary replaced.
 * This avoids process-global mocks while exposing bounded-read/publication
 * ordering and changing-file controls that ordinary disk fixtures cannot. */
async function snapshotWithIo(overrides: Record<string, unknown>) {
  const filename = resolve('tests/real-agent/codex-failure-snapshot.ts')
  const source = readFileSync(filename, 'utf8')
  const dependencies: Record<string, unknown> = { 'node:fs': { ...fs, ...overrides },
    'node:path': await import('node:path'), 'node:crypto': await import('node:crypto'),
    './codex-failure.ts': await import(resolve('tests/real-agent/codex-failure.ts')) }
  const module = { exports: {} as Awaited<ReturnType<typeof snapshotModule>> }
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  new Function('require', 'module', 'exports', js)((name: string) => {
    if (!(name in dependencies)) throw new Error('unexpected snapshot dependency')
    return dependencies[name]
  }, module, module.exports)
  return module.exports
}

describe('strict snapshot schema and private bounded disk protocol', () => {
  test.each([...modes])('round trips the exact %s schema with null observations', async mode => {
    const m = await snapshotModule(), root = scratch(), value = safeSnapshot(mode)
    m.publishCodexFailureSnapshot(root, value)
    expect(m.readCodexFailureSnapshot(snapshotFile(root, mode))).toEqual({ status: 'valid', value })
    expect(m.projectCodexFailureSnapshot(value)).toEqual(value)
    assertNoLeak(writtenFile(snapshotFile(root, mode)))
  })

  test('projection makes a safe copy before serialization and never calls an inherited toJSON', async () => {
    const m = await snapshotModule(), root = scratch(), value = safeSnapshot()
    let calls = 0
    Object.setPrototypeOf(value, { toJSON() { calls++; throw new Error(privateValue) } })
    try { m.publishCodexFailureSnapshot(root, value) } catch { /* rejecting a foreign prototype is safe too */ }
    expect(calls).toBe(0)
    if (existsSync(snapshotFile(root))) {
      expect(m.readCodexFailureSnapshot(snapshotFile(root))).toEqual({ status: 'valid', value: safeSnapshot() })
      assertNoLeak(writtenFile(snapshotFile(root)))
    }
  })

  const invalid = [
    ['extra-root-key', (v: any) => { v.path = privateValue }], ['missing-key', (v: any) => { delete v.row }],
    ['version', (v: any) => { v.version = 2 }], ['mode', (v: any) => { v.mode = '../private' }],
    ['reason', (v: any) => { v.failure.reason = privateValue }], ['class', (v: any) => { v.failure.errorClass = 'invented-safe-class' }],
    ['failure-extra', (v: any) => { v.failure.cause = privateValue }], ['detail-extra', (v: any) => { v.failure.detail.raw = privateValue }],
    ['ad-class', (v: any) => { v.failure = failure('ad-get-failed', { adErrorClass: 'InventedSafeClass' }) }],
    ['errno', (v: any) => { v.failure = failure('rollout-read-failed', { code: 'PRIVATE_SAFE_WORD' }) }],
    ['negative-offset', (v: any) => { v.failure = failure('rollout-record-damaged', { offset: -1 }) }],
    ['unsafe-offset', (v: any) => { v.failure = failure('rollout-record-damaged', { offset: Number.MAX_SAFE_INTEGER }) }],
    ['kind', (v: any) => { v.rollout.lastRecordKind = 'invented-safe-kind' }],
    ['rollout-extra', (v: any) => { v.rollout.session = privateSession }], ['state', (v: any) => { v.row.state = privateValue }],
    ['matched-extra', (v: any) => { v.row.matched.extra = true }], ['matched-number', (v: any) => { v.row.matched.cwd = 1 }],
    ['row-extra', (v: any) => { v.row.cwd = privateValue }], ['presence-number', (v: any) => { v.row.sessionIdPresent = 1 }],
    ...['size', 'recordCount', 'lastRecordOffset'].flatMap(field => [-1, 1.5, NaN, Infinity, '1'].map(n =>
      [`${field}-${String(n)}`, (v: any) => { v.rollout[field] = n }] as const)),
    ['oversize-size', (v: any) => { v.rollout.size = 2147483648 }], ['oversize-count', (v: any) => { v.rollout.recordCount = 33554433 }],
    ['oversize-record-offset', (v: any) => { v.rollout.lastRecordOffset = 33554433 }],
    ['incomplete-string', (v: any) => { v.rollout.incomplete = 'false' }],
  ] as const
  test.each(invalid)('rejects hostile or invalid %s before publication', async (_name, mutate) => {
    const m = await snapshotModule(), root = scratch(), value = safeSnapshot()
    value.rollout = { size: 32, incomplete: false, recordCount: 1, lastRecordKind: 'session_meta', lastRecordOffset: 0 }
    value.row = { state: 'working', matched: matched(), jsonlPathPresent: true, sessionIdPresent: true }
    mutate(value)
    expect(() => m.projectCodexFailureSnapshot(value)).toThrow()
    expect(() => m.publishCodexFailureSnapshot(root, value)).toThrow()
    expect(existsSync(snapshotFile(root))).toBe(false)
    for (const name of existsSync(join(root, 'failure-evidence')) ? readdirSync(join(root, 'failure-evidence')) : []) {
      noPrivate(readFileSync(join(root, 'failure-evidence', name), 'utf8'))
    }
  })

  test('setgid stateDir publishes an inherited setgid 0700 folder and exact 0600 snapshot readable as valid', async () => {
    const m = await snapshotModule(), stateDir = scratch(), value = safeSnapshot(), folder = join(stateDir, 'failure-evidence'), file = snapshotFile(stateDir)
    chmodSync(stateDir, 0o2700)
    expect((lstatSync(stateDir).mode & 0o2000) !== 0, 'filesystem must preserve S_ISGID on the stateDir to exercise inheritance').toBe(true)
    m.publishCodexFailureSnapshot(stateDir, value)
    expect(lstatSync(folder).mode & 0o2000).toBe(0o2000)
    expect(lstatSync(folder).mode & 0o777).toBe(0o700)
    expect(lstatSync(file).mode & 0o7777).toBe(0o600)
    const result = m.readCodexFailureSnapshot(file)
    expect(result).toEqual({ status: 'valid', value })
    noPrivate(result, [stateDir, folder, file]); noPrivate(readFileSync(file, 'utf8'), [stateDir, folder, file])
    assertNoLeak(writtenFile(file))
  })

  test.each([['setgid', 0o2700], ['sticky', 0o1700], ['setuid', 0o4700]] as const)(
    'pre-existing %s folder with 0700 permission bits permits publication and reading without mode repair', async (_kind, mode) => {
      const m = await snapshotModule(), stateDir = scratch(), value = safeSnapshot(), folder = join(stateDir, 'failure-evidence'), file = snapshotFile(stateDir)
      mkdirSync(folder, { mode: 0o700 }); chmodSync(folder, mode)
      expect(lstatSync(folder).mode & 0o7777, 'filesystem must preserve the requested special directory bit').toBe(mode)
      m.publishCodexFailureSnapshot(stateDir, value)
      expect(lstatSync(folder).mode & 0o7777).toBe(mode)
      expect(lstatSync(file).mode & 0o7777).toBe(0o600)
      const result = m.readCodexFailureSnapshot(file)
      expect(result).toEqual({ status: 'valid', value })
      noPrivate(result, [stateDir, folder, file]); noPrivate(readFileSync(file, 'utf8'), [stateDir, folder, file])
      assertNoLeak(writtenFile(file))
    })

  test('publication uses 0700/0600 under permissive umask, replaces atomically and leaves no temporary files', async () => {
    const m = await snapshotModule(), root = scratch(), first = safeSnapshot(), next = { ...first, failure: failure('driver-command-invalid') }
    // Run umask manipulation in a bounded isolated child, never the unit process.
    const home = join(root, 'home'); mkdirSync(home)
    const result = runInFakeHome({ home, modulePath: resolve('tests/real-agent/codex-failure-snapshot.ts'),
      input: { root, first }, call: 'process.umask(0); mod.publishCodexFailureSnapshot(input.root, input.first)' })
    expect(result.observedHomedir).toBe(home); expect(result.status).toBe(0)
    const file = snapshotFile(root)
    expect(statSync(join(root, 'failure-evidence')).mode & 0o777).toBe(0o700)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const fd = openSync(file, 'r')
    try {
      const before = fstatSync(fd)
      m.publishCodexFailureSnapshot(root, next)
      expect(statSync(file).ino).not.toBe(before.ino)
      expect(JSON.parse(readFileSync(fd, 'utf8'))).toEqual(first)
      expect(m.readCodexFailureSnapshot(file)).toEqual({ status: 'valid', value: next })
    } finally { closeSync(fd) }
    expect(readdirSync(join(root, 'failure-evidence'))).toEqual(['codex-failure-ai.json'])
    assertNoLeak(writtenFile(file))
  })

  test('reader uses no-follow/nonblocking open and reads at most 4097 bytes, accepting the 4096-byte boundary', async () => {
    const root = scratch(), file = snapshotFile(root)
    mkdirSync(join(root, 'failure-evidence'), { mode: 0o700 })
    const value = safeSnapshot(), text = JSON.stringify(value)
    writeFileSync(file, text + ' '.repeat(4096 - Buffer.byteLength(text)), { mode: 0o600 })
    const opens: number[] = [], lengths: number[] = []
    const m = await snapshotWithIo({
      openSync: (path: string, flags: number) => { opens.push(flags); return fs.openSync(path, flags) },
      readSync: (fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
        lengths.push(length); return fs.readSync(fd, buffer, offset, length, position)
      }, readFileSync: () => { throw new Error('unbounded read is forbidden') },
    })
    expect(m.readCodexFailureSnapshot(file)).toEqual({ status: 'valid', value })
    expect(opens).toHaveLength(1)
    expect(opens[0]! & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW)
    expect(opens[0]! & fs.constants.O_NONBLOCK).toBe(fs.constants.O_NONBLOCK)
    expect(lengths.length).toBeGreaterThan(0)
    expect(lengths.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4097)
  })

  test('reader refuses a changed-size read even when the returned prefix is valid JSON', async () => {
    const root = scratch(), file = snapshotFile(root)
    mkdirSync(join(root, 'failure-evidence'), { mode: 0o700 })
    writeFileSync(file, JSON.stringify(safeSnapshot()) + '  ', { mode: 0o600 })
    const m = await snapshotWithIo({ readSync: (...args: Parameters<typeof fs.readSync>) => {
      const n = Reflect.apply(fs.readSync, undefined, args); return n > 0 ? n - 1 : n
    } })
    expect(m.readCodexFailureSnapshot(file)).toEqual({ status: 'invalid' })
  })

  test('temporary publication contains only projected bytes and is private before atomic rename', async () => {
    const root = scratch(), value = safeSnapshot(), writes: string[] = [], renames: string[][] = []
    const m = await snapshotWithIo({ renameSync: (from: string, to: string) => {
      writes.push(readFileSync(from, 'utf8')); renames.push([from, to])
      expect(statSync(from).mode & 0o777).toBe(0o600)
      expect(statSync(from).nlink).toBe(1)
      fs.renameSync(from, to)
    } })
    m.publishCodexFailureSnapshot(root, value)
    expect(renames).toHaveLength(1); expect(renames[0]![1]).toBe(snapshotFile(root))
    expect(renames[0]![0]).not.toBe(snapshotFile(root))
    expect(writes.map(s => JSON.parse(s))).toEqual([value]); noPrivate(writes)
    expect(readdirSync(join(root, 'failure-evidence'))).toEqual(['codex-failure-ai.json'])
    expect(() => m.publishCodexFailureSnapshot(root, { ...value, raw: privateValue })).toThrow()
    expect(renames).toHaveLength(1); noPrivate(writes)
  })

  test('failed atomic rename removes its private temporary file and preserves the previous published snapshot', async () => {
    const root = scratch(), m = await snapshotModule(), original = safeSnapshot()
    m.publishCodexFailureSnapshot(root, original)
    const captured: string[] = []
    const broken = await snapshotWithIo({ renameSync: (from: string) => {
      captured.push(readFileSync(from, 'utf8'))
      throw new Error(privateValue)
    } })
    expect(() => broken.publishCodexFailureSnapshot(root, { ...original, failure: failure('driver-command-invalid') })).toThrow()
    expect(m.readCodexFailureSnapshot(snapshotFile(root))).toEqual({ status: 'valid', value: original })
    expect(readdirSync(join(root, 'failure-evidence'))).toEqual(['codex-failure-ai.json'])
    noPrivate(captured); assertNoLeak(writtenFile(snapshotFile(root)))
  })

  test.each([['folder', 0o777], ['folder', 0o755], ['folder', 0o750], ['folder', 0o711], ['file', 0o777], ['file', 0o644]] as const)('TR1-2 pre-existing unsafe %s mode %i is refused without changing modes or bytes', async (target, mode) => {
    const m = await snapshotModule(), root = scratch(), value = safeSnapshot(), folder = join(root, 'failure-evidence'), file = snapshotFile(root)
    // Establish an accepted baseline fixture even when the scratch parent is setgid.
    mkdirSync(folder, { mode: 0o700 }); chmodSync(folder, 0o700)
    m.publishCodexFailureSnapshot(root, value)
    chmodSync(target === 'folder' ? folder : file, mode)
    const state = () => ({ folderMode: lstatSync(folder).mode & 0o7777, fileMode: lstatSync(file).mode & 0o7777, bytes: readFileSync(file) })
    const before = state()
    expect(() => m.publishCodexFailureSnapshot(root, { ...value, failure: failure('driver-command-invalid') })).toThrow()
    expect(m.readCodexFailureSnapshot(file)).toEqual({ status: 'invalid' })
    expect(state()).toEqual(before)
    assertNoLeak(writtenFile(file))
  })

  test.each(['folder-symlink', 'file-symlink', 'directory', 'hardlink'] as const)('reader and writer refuse %s without touching its target', async kind => {
    const m = await snapshotModule(), root = scratch(), outside = join(root, 'outside'), dir = join(root, 'failure-evidence'), file = snapshotFile(root)
    mkdirSync(outside, { mode: 0o700 })
    const target = join(outside, 'codex-failure-ai.json'); writeFileSync(target, JSON.stringify(safeSnapshot()), { mode: 0o600 })
    if (kind === 'folder-symlink') symlinkSync(outside, dir)
    else {
      mkdirSync(dir, { mode: 0o700 })
      if (kind === 'directory') mkdirSync(file)
      else if (kind === 'file-symlink') symlinkSync(target, file)
      else linkSync(target, file)
    }
    const before = readFileSync(target, 'utf8')
    expect(() => m.publishCodexFailureSnapshot(root, safeSnapshot())).toThrow()
    expect(m.readCodexFailureSnapshot(file).status).toBe('invalid')
    expect(readFileSync(target, 'utf8')).toBe(before)
  })

  test.skipIf(!mkfifoAvailable())('bounded reader refuses a FIFO without waiting for a writer (mkfifo required)', async () => {
    const root = scratch(), home = join(root, 'home'), dir = join(root, 'failure-evidence'); mkdirSync(home); mkdirSync(dir, { mode: 0o700 })
    makeFifo(snapshotFile(root))
    const r = runInFakeHome({ home, modulePath: resolve('tests/real-agent/codex-failure-snapshot.ts'), input: snapshotFile(root),
      call: 'console.log(JSON.stringify(mod.readCodexFailureSnapshot(input)))', timeoutMs: 3000 })
    expect(r.observedHomedir).toBe(home); expect(r.status).toBe(0)
    expect(JSON.parse(r.payloadStdout)).toEqual({ status: 'invalid' })
  })

  test.skipIf(process.getuid?.() !== 0)('wrong-owner file and directory are refused where chown is portable (root only)', async () => {
    const m = await snapshotModule(), root = scratch(), value = safeSnapshot()
    m.publishCodexFailureSnapshot(root, value)
    for (const target of [snapshotFile(root), join(root, 'failure-evidence')]) {
      chownSync(target, 65534, 65534)
      try {
        expect(m.readCodexFailureSnapshot(snapshotFile(root)).status).toBe('invalid')
        expect(() => m.publishCodexFailureSnapshot(root, value)).toThrow()
      } finally { chownSync(target, 0, 0) }
    }
  })

  test.each(['missing', 'malformed', 'extra-key', '4097-bytes', 'large-file', 'wrong-mode'] as const)(
    'bounded reader marks %s without projecting private data', async kind => {
      const m = await snapshotModule(), root = scratch(), dir = join(root, 'failure-evidence'), file = snapshotFile(root)
      mkdirSync(dir, { mode: 0o700 })
      if (kind !== 'missing') writeFileSync(file, kind === 'malformed' ? '{bad' : kind === '4097-bytes' ? ' '.repeat(4097)
        : kind === 'large-file' ? ' '.repeat(1024 * 1024) : JSON.stringify({ ...safeSnapshot(), ...(kind === 'extra-key' ? { raw: privateValue } : {}) }), { mode: 0o600 })
      if (kind === 'wrong-mode') chmodSync(file, 0o644)
      const result = m.readCodexFailureSnapshot(file)
      expect(result).toEqual({ status: kind === 'missing' ? 'missing' : 'invalid' })
      noPrivate(result)
    })
})
