import { diagnosticDriverFunction } from './test-helpers/codex-diagnostic-driver.ts'
/** D1 refusal and evidence controls only. Every rollout below is synthetic;
 * these controls perform no login access, model call or native launch. */
import { expectRejection, expectRejectionToThrow, expectResolution } from './test-helpers/promise-assertions.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { AD_SETTINGS_RELATIVE_PATH } from '../src/ad-settings.ts'
import { isAdErrorInstance } from '../src/ad-error-class.ts'
import { TAG_MAX_BYTES_MACOS } from '../src/tag-wrapper.ts'
import { ErrDialogMaybeOpen, ErrInvalidFlags, ErrSendKeysWhileRelayed, ErrRelayFallenBack, ErrSubmissionUnconfirmed } from 'agent-director'
import { constants, mkdtempSync, mkdirSync, rmSync, symlinkSync, realpathSync, readFileSync, writeFileSync, lstatSync, linkSync, chmodSync, renameSync, existsSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { expectCredentialSafeRefusal, syntheticGrants } from './test-helpers/codex-driver-grants.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { writeAgentDirectorConfig } from './test-helpers/ad-settings.ts'
import { cannedGetResult, cannedSpawnResult, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { codexContainment, codexArguments, configureScratchCodex, createScratchCodexLifecycle, scratchCodexContract, codexRetirementCheckpoint, readCodexCapture, under, verifyCodexInstall, CODEX_NATIVE, CODEX_AUTH_MOUNT, CODEX_NO_REPLY } from './real-agent/codex-guards.ts'
import { createCodexScan, loginSummary, type LoginRequest } from './real-agent/codex-guards.ts'
import { observeCodexLogin as observeBridgeLogin } from '../ci-live/lib/codex-login-bridge.ts'
import { CODEX_LOGIN_TARGET, CODEX_LOGIN_RECOVERY, createLoginControl, readCodexLogin, readObservedLogin, TMPFS_MAGIC } from '../ci-live/lib/codex-auth.ts'
import { CODEX_RELEASE, codexAuthEvidence, codexAuthRecords, trackCodexConsumers, hasCodexGateEvidence, shardScriptLogPath } from '../scripts/ci-run.ts'
import { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys } from '../src/codex-config-keys.ts'
import { completedCodexTurn, projectCodexRollout, safeCodexEvents, bindCodexConversation, projectCodexReceiptCapture, projectBoundedCodexReceiptCapture, CODEX_CAPTURE_MAX_BYTES } from './real-agent/codex-evidence.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, writtenFile } from './test-helpers/credentials.ts'
import { projectCrashProgress, publishCrashProgress, readCrashProgress, waitForCrashBoundary, type CrashProgress } from './real-agent/codex-crash-barrier.ts'
import { shimSends, readShimLog, transcriptFiles } from './integration/fixtures/transcript-receipts.ts'
import { projectFailureState, captureFailureEvidence, emitCodexFailureSnapshot } from './real-agent/ai-failure-diagnostics.ts'
import { redactRealObservation } from './integration/fixtures/real-observations.ts'

type BridgeRequest = NonNullable<Parameters<typeof observeBridgeLogin>[2]>

const pinnedTransport = { ErrDialogMaybeOpen, ErrInvalidFlags, ErrSendKeysWhileRelayed, ErrRelayFallenBack }
const session = 'synthetic-session', model = 'synthetic/model', text = 'synthetic exact input', sentAt = 1000
const hostProjection = encodeCodexHostConfigKeys([['model']])
const nativeConfig = '[tui]\nscreen_reader_detection_done = true\n'
const failureURL = new URL('./real-agent/codex-failure.ts', import.meta.url)
const failureModule: any = existsSync(failureURL) ? await import(failureURL.href) : {}
const snapshotURL = new URL('./real-agent/codex-failure-snapshot.ts', import.meta.url)
const failureSnapshot: any = existsSync(snapshotURL) ? await import(snapshotURL.href) : {}

const releaseLine = JSON.stringify(CODEX_RELEASE) + '\n'
const verifiedInstall = verifyCodexInstall(() => ({ success: true, exitCode: 0, stdout: Buffer.from(releaseLine) }))

function suiteScratch(prefix: string) {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  return () => {
    const root = mkdtempSync(join(tmpdir(), prefix))
    roots.push(root)
    return root
  }
}

describe('Test 41 and heavy Codex preparation (synthetic verifier only)', () => {
  const makeLogDir = suiteScratch('codex-verified-')
  const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
  // Exercise the guarded tail and real summary with no access to the entrypoint,
  // package, login or native processes. The caller supplies only the checker reply.
  const tail = source.match(/^  await authContract\('prepare'\)[\s\S]*?(?=^\})/m)![0]
  const summary = source.match(/^async function summary\([\s\S]*?^\}/m)![0]
  const run = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(`
    let verifiedInstall
    ${summary}
    return async () => {
      ${tail}
      await summary(0, true)
      return verifiedInstall
    }`)} }`)
  const selected = `/opt/codex/${CODEX_RELEASE.version}/codex`
  const token = fakeToken(BOT_TOKEN_PREFIX, 'verifier')
  function prepare(output: string | Error, exitCode = 0, success = exitCode === 0) {
    const log: string[] = [], calls: unknown[] = []
    const prepare = run({
      verifyCodexInstall, failure: failureModule, process: { env: { PRIVATE: token } },
      paths: { root: '/scratch', home: '/scratch/home', model }, codexHome: '/scratch/home/.codex',
      authContract: (step: string) => calls.push(step),
      configureScratchCodex: (...args: string[]) => calls.push(args),
      rollout: async () => {}, nativeTotals: () => ({ input: 1, output: 1 }),
      pendingOutput: log,
      Bun: { spawnSync: (argv: string[], options: unknown) => {
        calls.push({ argv, options })
        // A substituted binary would advertise the expected banner. An intact
        // install may change its banner. Neither executable should be queried.
        if (argv[0] === selected) return { success: true, exitCode: 0,
          stdout: Buffer.from(success ? 'changed banner\n' : `codex-cli ${CODEX_RELEASE.version}\n`) }
        if (output instanceof Error) throw output
        return { success, exitCode, stdout: Buffer.from(output), stderr: Buffer.from(token) }
      } },
    })
    return { result: prepare(), log, calls }
  }
  const check = { argv: ['/bin/bash', '/opt/cscb-ci/install-real-codex.sh', '--verify', selected],
    options: { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env: { PATH: '/usr/bin:/bin' } } }
  test('the selected install and its exact release reach the runner even with a changed banner', async () => {
    const h = prepare(releaseLine)
    const result = await expectResolution(h.result)
    assertNoLeak({ result, calls: h.calls, log: h.log })
    expect(result).toEqual({ selected, release: CODEX_RELEASE })
    expect(h.calls).toEqual(['prepare', check, 'prepare', ['/scratch', '/scratch/home', selected], 'final'])
    expect(h.log[0]).toBe(`recorded: codex-native ${JSON.stringify(CODEX_RELEASE)}`)
    const dir = makeLogDir(), script = 'test-41-fmk-real-codex.sh'
    writeFileSync(shardScriptLogPath(dir, script), h.log.join('\n') + '\n')
    assertNoLeak(writtenFile(dir))
    expect(hasCodexGateEvidence(dir, script, model)).toBe(false) // preparation alone grants no proof
  })
  test.each([
    ['missing verifier', new Error(token)], ['missing output', ''], ['malformed', token],
    ['correct banner alone', `codex-cli ${CODEX_RELEASE.version}\n`],
    ['substituted executable', releaseLine, 1], ['interrupted verifier', releaseLine, 0, false],
    ['nonzero exit', releaseLine, 1, true], ['no final LF', releaseLine.trimEnd()],
    ['duplicate', releaseLine.repeat(2)], ['trailing private data', releaseLine + token],
    ['extra field', JSON.stringify({ ...CODEX_RELEASE, detail: token }) + '\n'],
    ...Object.keys(CODEX_RELEASE).map(key => [`wrong ${key}`, JSON.stringify({ ...CODEX_RELEASE, [key]: token }) + '\n']),
  ] as [string, string | Error, number?, boolean?][])('refuses %s before configuration or evidence', async (_, output, code, success) => {
    const h = prepare(output, code, success)
    const error = await expectRejection(h.result)
    assertNoLeak({ error, log: h.log, calls: h.calls })
    expect(failureModule.createCodexFailureContext({}, () => false).map(error)).toEqual({
      errorClass: 'other', reason: 'native-codex-version-mismatch', detail: {},
    })
    expect(h.calls).toEqual(['prepare', check])
    expect(h.log).toEqual([])
  })
})

describe('round 3 Codex cleanup after a fatal scenario (synthetic; no native process)', () => {
  test.each(['ended', 'missing', 'sweep-failure', 'still-live'])('%s retirement verifies independently and retains the first scenario error', async outcome => {
    const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
    const extract = (name: string) => source.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?^\\}`, 'm'))![0]
    const failureStage = 'AI-AC15-part-1-native completion and answer oracle'
    let at = 0
    const calls: string[] = [], records: { label: string; value: any }[] = []
    const firstError = new Error('synthetic scenario rejection'), cleanupError = new Error('synthetic cleanup sweep failure')
    const client = makeStubClient({ killFn: () => { calls.push('kill'); return undefined },
      findMissingFn: () => { calls.push('sweep'); if (outcome === 'sweep-failure') throw cleanupError; return undefined },
      getFn: () => { calls.push('get'); return cannedGetResult({ instance_id: 'synthetic', state: outcome === 'still-live' ? 'waiting' : outcome as 'ended' | 'missing' }) },
    })
    const program = `
      const { client, codexRetirementCheckpoint, Date, Bun, record } = deps;
      let stage = '${failureStage}', aiCase = 'AI-AC15-part-1', fatalOracle;
      let lastRow = null, lastRollout = null, retainedFailure = false;
      const failureContext = failure.createCodexFailureContext(deps.transport, deps.isAdErrorInstance);
      ${['throwFatalOracle', 'latchFatalOracle', 'currentFailureSnapshot', 'poll', 'retired'].map(extract).join('\n')}
      return { latch: latchFatalOracle, stage: () => stage,
        cleanup: async () => { await client.kill({ instance_id: 'synthetic' }); return retired('synthetic') },
        scenario: () => poll('later scenario step', async () => true) };
    `
    const d = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      failure: failureModule, failureSnapshot, ...failureModule, ...failureSnapshot, transport: pinnedTransport, isAdErrorInstance,
      process: { argv: ['bun', 'driver', 'ai'] }, client, codexRetirementCheckpoint, Date: { now: () => at }, Bun: { sleep: async (ms: number) => { at += ms } },
      record: (label: string, value: any) => { assertNoLeak(value); records.push({ label, value }) },
    }) as { latch(error: Error): never; stage(): string; cleanup(): Promise<boolean>; scenario(): Promise<boolean> }
    expect(() => d.latch(firstError)).toThrow(firstError.message)
    if (outcome === 'sweep-failure') {
      expect(await expectRejection(d.cleanup())).toBe(cleanupError)
      expect(calls).toEqual(['kill', 'sweep']); expect(at).toBe(0); expect(records).toEqual([])
    } else if (outcome === 'still-live') {
      await expectRejectionToThrow(d.cleanup(), 'row retirement: observation incomplete within bound')
      expect(at).toBe(30000)
      expect(calls.filter(call => call === 'sweep')).toHaveLength(120)
      expect(calls.filter(call => call === 'get')).toHaveLength(120)
      expect(records).toEqual([{ label: 'bound', value: { step: 'row retirement', milliseconds: 30000 } }])
    } else {
      expect(await expectResolution(d.cleanup())).toBe(true)
      expect(calls).toEqual(['kill', 'sweep', 'get']); expect(at).toBe(0); expect(records).toEqual([])
    }
    expect(d.stage()).toBe(failureStage)
    const priorCalls = [...calls]
    expect(await expectRejection(d.scenario())).toBe(firstError)
    expect(d.stage()).toBe(failureStage); expect(calls).toEqual(priorCalls)
    assertNoLeak({ calls, records })
  })
})

describe('Codex driver late AD readiness (synthetic; no native process)', () => {
  function driver(observations: Record<string, unknown>[], rejection?: Error, ac = 11) {
    // Execute the actual poll, identity guard, launch and AI begin closure.
    // The guarded driver entrypoint is never imported or executed.
    const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
    const extract = (name: string) => {
      const declaration = source.match(new RegExp(`^async function ${name}[\\s\\S]*?^\\}`, 'm'))?.[0]
      if (!declaration) throw new Error(`missing driver declaration: ${name}`)
      return declaration
    }
    const begin = source.slice(source.indexOf('  const begin = async '), source.indexOf('  const audit = async '))
    expect(begin).toContain('const begin = async ')
    let at = 0, reads = 0
    const caps: (number | undefined)[] = []
    const records: { label: string; value: any; reads: number }[] = [], checkpoints: string[] = []
    const sends: Record<string, unknown>[] = []
    const client = makeStubClient({ getFn: ({ instance_id }) => {
      const observation = observations[Math.min(reads++, observations.length - 1)]!
      return cannedGetResult({ instance_id, agent: 'codex', labels: { tag_prompt: '1' }, relay_mode: 'on',
        cwd: '/synthetic/work', state: 'waiting', session_id: session, ...observation })
    }, sendKeysFn: params => { sends.push({ ...params }); if (rejection) throw rejection; return {} } })
    const program = `
      const { client, join, codexArguments, verifiedInstall, Date, Bun, record, authContract, buildEngine, ac, TAG_MAX_BYTES_MACOS } = deps;
      let instance, stage, lastKey, engines, aiCase, fatalOracle;
      let lastRow = null, lastRollout = null, retainedFailure = false;
      const failureContext = failure.createCodexFailureContext(deps.transport, deps.isAdErrorInstance);
      ${['throwFatalOracle', 'latchFatalOracle', 'currentFailureSnapshot'].map(name => source.match(new RegExp(`^function ${name}[\\s\\S]*?^\\}`, 'm'))![0]).join('\n')}
      const work = '/synthetic/work', codexHome = '/synthetic/home', key = 'synthetic';
      const sessions = new Set(), liveInstances = new Set(), paths = { model: 'synthetic/model' };
      const tagDescription = 'synthetic instructions', queue = { items: () => [{ accepted: { seq: 7 } }] };
      let activeLogin = false;
      const scratchLifecycle = { async activate() {}, beforeSpawn() {}, afterSpawn() {} };
      const writeFileSync = () => {}, stopEngine = async () => {};
      ${['poll', 'row', 'waiting', 'start', 'sendWaiting'].map(extract).join('\n')}
      ${begin}
      return { begin, sessions, sendWaiting };
    `
    const actual = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      failure: failureModule, failureSnapshot, ...failureModule, ...failureSnapshot, transport: pinnedTransport, isAdErrorInstance,
      client, join, codexArguments, verifiedInstall, ErrSubmissionUnconfirmed, ac, TAG_MAX_BYTES_MACOS, Date: { now: () => at }, Bun: { sleep: async (ms: number) => { at += ms } },
      record: (label: string, value: any) => records.push({ label, value, reads }),
      authContract: (checkpoint: string) => checkpoints.push(checkpoint), buildEngine: async (cap?: number) => { caps.push(cap) },
    }) as { begin(label: string, instructions: string): Promise<number>; sessions: Set<string>; sendWaiting(params: Record<string, unknown>): Promise<unknown> }
    return { ...actual, records, checkpoints, sends, caps, reads: () => reads, builds: () => caps.length, elapsed: () => at }
  }

  test.each([11, 15].flatMap(ac => [undefined, '', null].map(session => [ac, session] as const)))('AC%i pre-input waiting needs no session/path facts: %j', async (ac, session_id) => {
    const d = driver([{ session_id, jsonl_path: undefined }], undefined, ac)
    expect(await d.begin('case-one', 'synthetic instructions')).toBe(7)
    expect([...d.sessions]).toEqual([]); expect(d.reads()).toBe(1); expect(d.builds()).toBe(1)
    expect(d.checkpoints).toEqual(['postidle'])
    expect(d.caps).toEqual([ac === 15 ? TAG_MAX_BYTES_MACOS : undefined])
    expect(d.records.filter(r => r.label === 'launch').map(r => r.value)).toEqual([{
      label: 'case-one', instance: 'cscb_codex_case_one', agent: 'codex', version: CODEX_RELEASE.version,
      relay: 'on', tagPrompt: true, nativePath: CODEX_NATIVE, model,
    }])
    expect(d.sends).toEqual([])
    assertNoLeak(d.records)
  })
  test.each(['pending', 'working'])('does not admit %s as readiness', async state => {
    const d = driver([{ state }])
    await expectRejectionToThrow(d.begin('case-one', 'synthetic instructions'), 'AD waiting row: observation incomplete within bound')
    expect(d.builds()).toBe(0); expect(d.checkpoints).toEqual([])
    expect(d.records.some(r => r.label === 'launch')).toBe(false)
  })
  test('waits for the correct AD row, with no bootstrap input', async () => {
    const d = driver([{ state: 'pending', session_id: '' }, { session_id: '' }])
    expect(await d.begin('case-one', 'synthetic instructions')).toBe(7)
    expect(d.reads()).toBe(2); expect(d.elapsed()).toBe(250)
  })
  test('rejects a foreign row before declaring readiness', async () => {
    const d = driver([{ instance_id: 'foreign' }])
    await expectRejectionToThrow(d.begin('case-one', 'synthetic instructions'), 'wrong native row identity')
    expect(d.records).toEqual([]); expect(d.builds()).toBe(0)
  })
  test('rechecks AD before each ordinary text and Enter, without allow_pending', async () => {
    const d = driver([{ session_id: '' }])
    await d.begin('case-one', 'synthetic instructions')
    await d.sendWaiting({ text, no_enter: true }); await d.sendWaiting({ key: 'Enter' })
    expect(d.reads()).toBe(3)
    expect(d.sends).toEqual([{ instance_id: 'cscb_codex_case_one', text, no_enter: true }, { instance_id: 'cscb_codex_case_one', key: 'Enter' }])
    assertNoLeak(d.sends)
  })
  test('typed refusal stops the call without retry or an Enter', async () => {
    const rejection = new ErrDialogMaybeOpen('send-keys', 'ErrDialogMaybeOpen', 'synthetic refusal')
    const d = driver([{ session_id: '' }], rejection)
    await d.begin('case-one', 'synthetic instructions')
    expect(await expectRejection(d.sendWaiting({ text, no_enter: true }))).toBe(rejection)
    expect(d.sends).toHaveLength(1); expect(d.reads()).toBe(2)
  })
  test('post-input identities are stable and unique across cases', () => {
    const data = sample().data, history = new Map<string, typeof data>()
    const bind = (instance: string, path: string, value = data) => bindCodexConversation(history, value, instance, path)
    history.set(session, bind('case-one', '/contained/one'))
    expect(bind('case-one', '/contained/one').session).toBe(session)
    expect(() => bind('case-one', '/contained/two')).toThrow('identity changed')
    expect(() => bind('case-one', '/contained/one', { ...data, session: 'another' })).toThrow('identity changed')
    expect(() => bind('case-two', '/contained/two')).toThrow('reused across cases')
    expect(() => bind('case-two', '/contained/one', { ...data, session: 'another' })).toThrow('reused across cases')
    expect(bind('case-two', '/contained/two', { ...data, session: 'another' }).session).toBe('another')
  })
})

describe('D1 crash-worker checkpoints and durable-pair boundary (synthetic; no native process)', () => {
  const progress = (patch: Partial<CrashProgress> = {}): CrashProgress => ({ version: 1, pid: 321, instance: 'cscb_codex_gate',
    stage: 'startup', firstSeq: null, successorSeq: null, prepared: false, clientReady: false, queueReady: false,
    textStarted: false, textReturned: false, failed: false, errors: 0, error: 'none', ...patch })
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), 'codex-crash-control-')), checkpoint = join(root, 'progress.json'), marker = join(root, 'marker.json')
    let at = 0
    const child = { pid: 321, exitCode: null as number | null, signalCode: null as string | null }
    const diagnostics: any[] = [], order: string[] = []
    const records = [{ kind: 'accepted', seq: 13 }]
    const f = {
      root, checkpoint, marker, child, diagnostics, order, records, at: () => at,
      advance: (_at: number) => {},
      sleep: async (ms: number) => { at += ms; f.advance(at) },
      checkpointAt: (patch: Partial<CrashProgress> = {}) => publishCrashProgress(checkpoint, progress(patch)),
      boundary: () => {
        const p = progress({ stage: 'barrier-published', firstSeq: 14, textStarted: true, textReturned: true })
        publishCrashProgress(marker, p); publishCrashProgress(checkpoint, p)
        records.push({ kind: 'accepted', seq: 14 })
      },
      successor: () => {
        const p = readCrashProgress(checkpoint, child.pid, 'cscb_codex_gate').value!
        publishCrashProgress(checkpoint, { ...p, successorSeq: 15 }); records.push({ kind: 'accepted', seq: 15 })
      },
      run: async () => {
        try {
          return await waitForCrashBoundary({ child, checkpoint, marker, instance: 'cscb_codex_gate', journal: () => records,
            counts: () => ({ queue: records.length, text: 1, enter: 0 }),
            diagnostic: value => { assertNoLeak(value); diagnostics.push(value); order.push('diagnostic') },
            bound: () => order.push('bound'), now: () => at, sleep: ms => f.sleep(ms),
          })
        } finally { order.push('cleanup'); rmSync(root, { recursive: true, force: true }) }
      },
    }
    return f
  }
  test('delayed child startup, successful text return and delayed successor retain both exact durable IDs', async () => {
    const f = fixture()
    f.advance = at => {
      if (at === 250) f.checkpointAt({ stage: 'client-ready' })
      if (at === 500) {
        f.boundary()
        // Old penultimate acceptance chooses unrelated work before successor acceptance.
        expect(f.records.filter(r => r.kind === 'accepted').at(-2)?.seq).toBe(13)
      }
      if (at === 1000) f.successor()
    }
    expect(await f.run()).toEqual({ firstSeq: 14, successorSeq: 15 })
    expect(f.at()).toBe(1000)
    expect(f.diagnostics).toEqual([{ checkpointStatus: 'valid', markerStatus: 'valid',
      progress: progress({ stage: 'barrier-published', firstSeq: 14, successorSeq: 15, textStarted: true, textReturned: true }),
      exit: null, signal: null, counts: { queue: 3, text: 1, enter: 0 } }])
    expect(f.order).toEqual(['diagnostic', 'cleanup']); expect(existsSync(f.root)).toBe(false)
  })
  test('publication between protocol reads never pairs a stale checkpoint with a new marker', () => {
    const f = fixture(); f.checkpointAt()
    try {
      // Intercept only this child's filesystem read: publish after its old
      // checkpoint bytes have been captured, before the helper's next read.
      const script = `
        import { mock } from 'bun:test';
        import * as fs from 'node:fs';
        const actualRead = fs.readSync;
        let protocol, published = false, at = 0;
        const complete = ${JSON.stringify(progress({ stage: 'barrier-published', firstSeq: 14, successorSeq: 15, textStarted: true, textReturned: true }))};
        mock.module('node:fs', () => ({ ...fs, readSync(fd, bytes, ...args) {
          const n = actualRead(fd, bytes, ...args);
          if (!published && bytes.subarray(0, n).toString().includes('"stage":"startup"')) {
            published = true;
            protocol.publishCrashProgress(${JSON.stringify(f.checkpoint)}, complete);
            protocol.publishCrashProgress(${JSON.stringify(f.marker)}, complete);
          }
          return n;
        } }));
        protocol = await import(${JSON.stringify(join(import.meta.dir, 'real-agent/codex-crash-barrier.ts'))});
        const diagnostics = [];
        const result = await protocol.waitForCrashBoundary({
          child: ${JSON.stringify(f.child)}, checkpoint: ${JSON.stringify(f.checkpoint)}, marker: ${JSON.stringify(f.marker)},
          instance: 'cscb_codex_gate', journal: () => [{ kind: 'accepted', seq: 14 }, { kind: 'accepted', seq: 15 }],
          counts: () => ({ queue: 2, text: 1, enter: 0 }),
          diagnostic: value => diagnostics.push(value), bound: () => { throw new Error('unexpected deadline'); },
          now: () => at, sleep: async ms => { at += ms; },
        });
        console.log(JSON.stringify({ result, published, at, diagnostics }));
      `
      const child = spawnSync(process.execPath, ['--eval', script], {
        env: hostSafeChildEnv(f.root, { tools: [] }), encoding: 'utf8', timeout: 5000,
      })
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.stderr).toBe(''); expect(child.status).toBe(0)
      expect(JSON.parse(child.stdout)).toEqual({ result: { firstSeq: 14, successorSeq: 15 }, published: true, at: 250,
        diagnostics: [{ checkpointStatus: 'valid', markerStatus: 'valid',
          progress: progress({ stage: 'barrier-published', firstSeq: 14, successorSeq: 15, textStarted: true, textReturned: true }),
          exit: null, signal: null, counts: { queue: 2, text: 1, enter: 0 } }] })
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  })
  test.each([
    ['ordinary exit', 7, null], ['signal exit', null, 'SIGTERM'], ['unrecognized signal', null, 'foreign-signal'],
  ] as const)('%s preserves only projected status before cleanup', async (_name, exit, signal) => {
    const f = fixture(); f.checkpointAt({ stage: 'client-ready' })
    f.child.exitCode = exit; f.child.signalCode = signal
    await expectRejectionToThrow(f.run(), 'exited before text boundary')
    expect(f.diagnostics[0]).toMatchObject({ progress: { stage: 'client-ready' }, exit, signal: signal === 'foreign-signal' ? 'other' : signal })
    expect(f.order).toEqual(['diagnostic', 'cleanup'])
  })
  test.each(['live startup stall', 'transport rejection', 'missing marker', 'missing successor', 'late successor'])(
    '%s keeps the original 180-second failure and diagnostic-before-cleanup order', async kind => {
      const f = fixture(); f.checkpointAt({ stage: 'queue-ready' })
      if (kind === 'transport rejection') f.checkpointAt({ stage: 'text-call-start', firstSeq: 14, textStarted: true, errors: 4, error: 'ErrRelayFallenBack' })
      if (['missing marker', 'missing successor', 'late successor'].includes(kind)) f.boundary()
      if (kind === 'missing marker') unlinkSync(f.marker)
      if (kind === 'late successor') f.advance = at => { if (at >= 180000) f.successor() }
      await expectRejectionToThrow(f.run(), 'observation incomplete within bound')
      expect(f.at()).toBe(180000); expect(f.order).toEqual(['bound', 'diagnostic', 'cleanup'])
      expect(f.diagnostics).toHaveLength(1)
      if (kind === 'transport rejection') expect(f.diagnostics[0].progress).toMatchObject({ stage: 'text-call-start', errors: 4, error: 'ErrRelayFallenBack', textReturned: false })
      if (kind === 'missing marker') expect(f.diagnostics[0].markerStatus).toBe('missing')
    })
  test.each(['foreign PID', 'foreign instance', 'foreign sequence', 'malformed', 'unknown field', 'unreturned text', 'oversize', 'symlink'])(
    '%s cannot satisfy a boundary or leak malformed protocol contents', async kind => {
      const f = fixture(); f.boundary(); f.successor()
      const token = fakeToken(BOT_TOKEN_PREFIX)
      if (kind === 'foreign PID') publishCrashProgress(f.marker, progress({ pid: 999 }))
      if (kind === 'foreign instance') writeFileSync(f.marker, JSON.stringify({ ...progress(), instance: token }))
      if (kind === 'foreign sequence') publishCrashProgress(f.marker, progress({ firstSeq: 12, textStarted: true, textReturned: true }))
      if (kind === 'malformed') writeFileSync(f.marker, '{' + token)
      if (kind === 'unknown field') writeFileSync(f.marker, JSON.stringify({ ...progress(), secret: token }))
      if (kind === 'unreturned text') publishCrashProgress(f.marker, progress())
      if (kind === 'oversize') writeFileSync(f.marker, token.repeat(1000))
      if (kind === 'symlink') { unlinkSync(f.marker); symlinkSync(f.checkpoint, f.marker) }
      await expectCredentialSafeRefusal(f.run(), kind === 'foreign sequence' || kind === 'unreturned text'
        ? 'crash marker does not match successful text boundary' : 'invalid crash protocol')
      expect(f.order).toEqual(['diagnostic', 'cleanup']); assertNoLeak(f.diagnostics)
    })
  test('checkpoint publication leaves the target absent or complete during a partial temporary write', () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-atomic-control-')), file = join(root, 'marker.json')
    try {
      const source = readFileSync(join(import.meta.dir, 'real-agent/codex-crash-barrier.ts'), 'utf8')
      const declaration = source.match(/^export function publishCrashProgress[\s\S]*?^\}/m)![0].replace('export ', '')
      const observations: string[] = []
      const publish = new Function('projectCrashProgress', 'writeFileSync', 'renameSync', 'unlinkSync',
        new Bun.Transpiler({ loader: 'ts' }).transformSync(declaration + '\nreturn publishCrashProgress'))(
        projectCrashProgress, (temporary: string, body: string, options: any) => {
          writeFileSync(temporary, body.slice(0, 10), options)
          observations.push(existsSync(file) ? readFileSync(file, 'utf8') : 'missing')
          writeFileSync(temporary, body)
        }, renameSync, unlinkSync)
      publish(file, progress()); const first = readFileSync(file, 'utf8')
      publish(file, progress({ stage: 'client-ready' }))
      expect(observations).toEqual(['missing', first])
      expect(readCrashProgress(file, 321, 'cscb_codex_gate').value?.stage).toBe('client-ready')
      expect(lstatSync(file).mode & 0o777).toBe(0o600)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['success', 'transport rejection', 'arbitrary error'])('actual driver text callback records %s without streams or exception text', async kind => {
    const root = mkdtempSync(join(tmpdir(), 'codex-driver-checkpoint-'))
    try {
      const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
      const extract = (name: string) => source.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?^\\}`, 'm'))![0]
      const token = fakeToken(BOT_TOKEN_PREFIX), captured: any = { log: [] }
      const transport = pinnedTransport
      let resolve!: (value: unknown) => void, reject!: (error: unknown) => void
      const result = new Promise((yes, no) => { resolve = yes; reject = no })
      const program = [
        `let crashProgress = ${JSON.stringify(progress())};`,
        "let stage = 'prepare', crashBarrier = true, multipartSend, engines, preparation, queue, lifecycle, fatalOracle;",
        "const failureContext = failure.createCodexFailureContext(transport, deps.isAdErrorInstance);",
        "let lastRow = null, lastRollout = null, retainedFailure = false;",
        "const process = { argv: ['bun', 'driver', 'crash-worker'] };",
        'const key = "synthetic", userNames = new Map(), channelNames = new Map();',
        'const instance = "cscb_codex_gate", work = stateDir;',
        'const queueModule = { createDeliveryQueue: () => ({ start: async () => {} }) };',
        'const engineModule = { createDeliveryLifecycle: () => ({}), createDeliveryEngines: options => { captured.options = options; return {}; } };',
        'const intakeModule = { createDeliveryPreparation: () => ({ recover: async () => {} }) };',
        'const receivedItem = () => {}, engineEvent = () => {}, log = text => captured.log.push(text);',
        extract('throwFatalOracle'), extract('crashCheckpoint'), extract('crashError'), extract('engineRow'), extract('buildEngine'),
        'return { buildEngine, stage: () => stage };',
      ].join('\n')
      const driver = diagnosticDriverFunction('stateDir', 'crashProtocol', 'join', 'client', 'transport', 'randomBytes', 'captured', 'deps',
        `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)(
        root, { publishCrashProgress }, join, { sendKeys: () => result }, transport, () => ({ toString: () => 'synthetic' }), captured,
        { failure: failureModule, failureSnapshot, ...failureModule, ...failureSnapshot, transport: pinnedTransport, isAdErrorInstance })
      await driver.buildEngine()
      expect(readCrashProgress(join(root, 'crash-progress.json'), 321, 'cscb_codex_gate').value?.stage).toBe('queue-ready')
      const sending = (await captured.options.clientFor()).sendKeys({ no_enter: true, text: token })
      expect(readCrashProgress(join(root, 'crash-progress.json'), 321, 'cscb_codex_gate').value).toMatchObject({ stage: 'text-call-start', textReturned: false })
      expect(existsSync(join(root, 'crash-after-text.json'))).toBe(false)
      if (kind === 'success') {
        let settled = false
        void sending.then(() => { settled = true })
        resolve({})
        await Promise.resolve(); await Promise.resolve()
        expect(readCrashProgress(join(root, 'crash-after-text.json'), 321, 'cscb_codex_gate').value).toMatchObject({ stage: 'text-call-return', textReturned: true })
        expect(driver.stage()).toBe('crash-worker-barrier-published'); expect(settled).toBe(false)
      } else {
        const error = kind === 'transport rejection' ? new transport.ErrRelayFallenBack('send-keys', 'ErrRelayFallenBack', token) : new Error(token)
        reject(error)
        expect(await expectRejection(sending)).toBe(error)
        captured.options.onError('synthetic', error)
        expect(readCrashProgress(join(root, 'crash-progress.json'), 321, 'cscb_codex_gate').value).toMatchObject({
          stage: 'text-call-start', textReturned: false, errors: 1, error: kind === 'transport rejection' ? 'ErrRelayFallenBack' : 'other' })
        expect(existsSync(join(root, 'crash-after-text.json'))).toBe(false)
      }
      const files = [readFileSync(join(root, 'crash-progress.json'), 'utf8'),
        existsSync(join(root, 'crash-after-text.json')) ? readFileSync(join(root, 'crash-after-text.json'), 'utf8') : '']
      assertNoLeak({ files, log: captured.log }); expect(JSON.stringify(files)).not.toContain(token)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

})
const scenarioSource = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
function shellFunction(name: string) {
  const declaration = scenarioSource.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0]
  expect(declaration).toBeDefined()
  return declaration!
}

describe('D1 closing enforcement without a CSCB server (synthetic shell evidence)', () => {
  test.each(['integration/test-41-fmk-real-codex.sh', 'real-agent/codex-ai-scenario.sh'])('%s gives the harness the tmux shim path', file => {
    const root = mkdtempSync(join(tmpdir(), 'codex-driver-path-'))
    try {
      const source = readFileSync(join(import.meta.dir, file), 'utf8')
      const launch = source.slice(source.indexOf('SCENARIO_LOG_TAIL_LINES=0'), source.indexOf('assert_codex_d1_safety'))
      const script = join(root, 'entry.sh'), shim = join(root, 'tmux-shim')
      mkdirSync(shim)
      writeFileSync(script, ['set -euo pipefail', 'SCENARIO_TMUX_SHIM_BIN="$1"', 'AI_CRITERION=11', 'on_exit() { :; }', 'fail() { exit 1; }',
        // This shell function never loads the driver or starts Bun, AD or tmux.
        'bun() { [[ "$PATH" == "$SCENARIO_TMUX_SHIM_BIN":* ]] || return 9; echo synthetic-driver-sees-tmux-shim; }', launch].join('\n'))
      const child = spawnSync('bash', [script, shim], {
        env: hostSafeChildEnv(root, { tools: ['bash', 'dirname'] }), encoding: 'utf8', timeout: 5000,
      })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
      expect(child.status).toBe(0)
      expect(child.stdout).toBe('synthetic-driver-sees-tmux-shim\n')
      expect(child.stderr).toBe('')
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  const shellRoot = suiteScratch('codex-shell-login-')
  for (const file of ['integration/test-41-fmk-real-codex.sh', 'real-agent/codex-ai-scenario.sh', 'integration/test-78-fmk-real-codex-bot.sh']) {
    test.each(['absent', 'file', 'dangling', 'failure'])('shell closure of ' + file + ' with %s', kind => {
      const root = shellRoot(), source = readFileSync(join(import.meta.dir, file), 'utf8')
      const auth = join(root, '.codex', 'auth.json')
      mkdirSync(dirname(auth), { mode: 0o700 })
      if (kind === 'file') privateLogin(auth, 'unremoved')
      if (kind === 'dangling') symlinkSync(join(root, 'missing'), auth)
      const serving = file.includes('test-78')
      const body = serving
        ? source.match(/^bot_close_login\(\) \{[\s\S]*?^\}/m)![0] + '\nbot_close_login finish'
        : source.slice(source.indexOf('SCENARIO_LOG_TAIL_LINES=0'), source.indexOf('assert_codex_d1_safety'))
      const script = join(root, 'close.sh')
      writeFileSync(script, ['set -euo pipefail', 'SCENARIO_TMUX_SHIM_BIN=synthetic AI_CRITERION=11 bot_close_key=private',
        'on_exit() { [[ "$1" == codex_absent ]]; }', 'fail() { exit 1; }',
        'bot_assert() { read -r key; [[ "$key" == private ]] || exit 8; return "$rc"; }',
        'bun() { echo "real-agent-failure-evidence: retained"; return "$rc"; }',
        'rc=' + (kind === 'failure' ? 7 : 0), body, 'echo certified'].join('\n'))
      const child = spawnSync('bash', [script], {
        env: hostSafeChildEnv(root, { tools: ['bash', 'dirname'] }), encoding: 'utf8', timeout: 3000,
      })
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
      expect(child.error).toBeUndefined()
      expect(child.status).toBe(kind === 'absent' ? 0 : kind === 'failure' ? 7 : 1)
      expect(child.stdout).toBe(kind === 'absent' ? 'certified\n' : '')
    })
  }
  function closing(options: { name?: string; before?: string; after?: string; omit?: boolean; subshell?: boolean } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'codex-closing-')), scratch = join(root, 'scenario')
    mkdirSync(scratch)
    const ad = join(scratch, 'ad.log'), tmux = join(scratch, 'tmux.log'), record = join(scratch, 'record')
    writeFileSync(ad, [
      'call\t1.000000\t100\t90\t/usr/bin/bun /test-repo/tests/real-agent/codex-delivery.ts gate\tspawn --agent codex',
      'call\t2.000000\t101\t90\t/usr/bin/bun /test-repo/tests/real-agent/codex-delivery.ts gate\tsend-keys --instance-id synthetic --text OK',
    ].join('\n') + '\n')
    writeFileSync(tmux, 'call\t1.001000\t110\t100\t/scratch/agent-director.real spawn --agent codex\tnew-session\n')
    writeFileSync(record, '')
    // Only declarations are extracted. Never source scenario.sh on the host:
    // its real setup, installations, tmux and process discovery cannot run.
    const names = ['fail', '_scenario_add', '_scenario_to_us', '_scenario_split_line', '_scenario_eval_words', '_scenario_decode_words',
      '_scenario_ad_verb', '_scenario_finished_kill_words', '_scenario_shim_diagnostic', '_scenario_read_log', '_scenario_closing_ran', '_scenario_closing_passed',
      'assert_codex_d1_safety', '_scenario_closing_check', '_scenario_closing_recheck', '_scenario_cleanup']
    const selection = scenarioSource.slice(scenarioSource.indexOf('SCENARIO_CLOSING_ASSERTIONS=('), scenarioSource.indexOf("# agent-director's default stopping window"))
    const script = [
      'set -euo pipefail', `TEST_NAME=${options.name ?? 'test-41-fmk-real-codex'}`, names.map(shellFunction).join('\n'), selection,
      '_SCENARIO_CLOSED=()', '_SCENARIO_START_COUNT=0', 'SCENARIO_FMK=1',
      '_SCENARIO_STATE_DIRS=()', '_SCENARIO_SERVER_PIDS=()', '_SCENARIO_TRACKED_PIDS=()', '_SCENARIO_EXIT_HOOKS=()',
      'SCENARIO_ROOT="$1"', 'SCENARIO_AD_SHIM_LOG="$1/ad.log"', 'SCENARIO_TMUX_SHIM_LOG="$1/tmux.log"', 'SCENARIO_CSCB_RECORD="$1/record"',
      '_SCENARIO_REAL_AD_SHIM_LOG="$SCENARIO_AD_SHIM_LOG"', '_SCENARIO_REAL_TMUX_SHIM_LOG="$SCENARIO_TMUX_SHIM_LOG"', '_SCENARIO_REAL_CSCB_RECORD="$SCENARIO_CSCB_RECORD"',
      'require_ci_image() { :; }', 'require_scenario_home() { :; }', '_scenario_query_prep() { :; }',
      '_scenario_tmux_shim_reset() { :; }', '_scenario_cscb_after() { :; }', '_scenario_stop_recorded_servers() { :; }', '_scenario_stop_tmux() { :; }',
      'trap _scenario_cleanup EXIT', options.before ?? '',
      options.omit ? ':' : options.subshell ? '( assert_codex_d1_safety )' : 'assert_codex_d1_safety', options.after ?? '',
      'echo "PASS: $TEST_NAME"',
    ].join('\n')
    try {
      const child = spawnSync('bash', ['-c', script, 'synthetic-closure', scratch], {
        env: hostSafeChildEnv(root, { tools: ['bash', 'bun', 'grep', 'sed', 'rm'], extras: {
          SCENARIO_FIXTURES: join(import.meta.dir, 'integration/fixtures'),
        } }), encoding: 'utf8', timeout: 5000,
      })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
      return { status: child.status, stdout: child.stdout, stderr: child.stderr }
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
  test.each(['test-41-fmk-real-codex', ...[11, 12, 15, 20, 106].map(ac => `test-${100 + ac}-fmk-real-codex-ai-ac${ac}`)])('%s reaches a zero-status EXIT trap with positive D1 evidence', name => {
    const result = closing({ name })
    expect(result).toEqual({ status: 0, stdout: `PASS: ${name}\n`, stderr: '' })
  })
  test.each([
    ['empty AD log', ': > "$SCENARIO_AD_SHIM_LOG"'], ['empty tmux log', ': > "$SCENARIO_TMUX_SHIM_LOG"'],
    ['server started', '_SCENARIO_START_COUNT=1'], ['server process recorded', 'echo proc >> "$SCENARIO_CSCB_RECORD"'],
    ['missing spawn', 'sed -i /spawn/d "$SCENARIO_AD_SHIM_LOG"'], ['missing send', 'sed -i /send-keys/d "$SCENARIO_AD_SHIM_LOG"'],
    ['direct harness tmux', 'sed -i s,agent-director.real,bun, "$SCENARIO_TMUX_SHIM_LOG"'],
    ['foreign tmux parent PID', 'printf "call\\t1.001000\\t110\\t999\\t/scratch/agent-director.real spawn --agent codex\\tnew-session\\n" > "$SCENARIO_TMUX_SHIM_LOG"'],
    ['tmux before AD call', 'sed -i s/1.001000/0.001000/ "$SCENARIO_TMUX_SHIM_LOG"'],
    ['malformed log', 'echo invalid >> "$SCENARIO_AD_SHIM_LOG"'],
    ...['delete', 'kill-finished', 'kill --include-finished'].map(verb => [verb, `printf 'call\\t3.000000\\t102\\t90\\t/usr/bin/bun /test-repo/tests/real-agent/codex-delivery.ts gate\\t${verb}\\n' >> "$SCENARIO_AD_SHIM_LOG"`]),
  ])('%s blocks successful closure', (_label, before) => {
    const result = closing({ before })
    expect(result.status).toBe(1); expect(result.stdout).toBe(''); expect(result.stderr).toContain('FAIL:')
  })
  test.each(['omit', 'subshell'] as const)('%s cannot satisfy own-shell closure', kind => {
    const result = closing({ [kind]: true })
    expect(result.status).toBe(1); expect(result.stderr).toContain('without the closing assertions')
  })
  test('late unsafe calls fail the EXIT recheck even after the PASS line', () => {
    const result = closing({ after: ': > "$SCENARIO_AD_SHIM_LOG"' })
    expect(result.status).toBe(1); expect(result.stdout).toContain('PASS:'); expect(result.stderr).toContain('after the closing assertions')
  })
  test('normal and lookalike fmk scenarios still require all three server-backed assertions', () => {
    for (const name of ['test-32-fmk-real-order', 'test-999-fmk-real-codex', 'test-111-fmk-real-codex-ai-ac12']) {
      const result = closing({ name })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('assert_no_server_tmux, assert_no_cscb_include_finished, assert_no_cscb_delete')
    }
  })
})
const tmpfs = () => TMPFS_MAGIC
function privateLogin(path: string, generation: string) {
  const grant = syntheticGrants(generation)[generation]!
  writeFileSync(path, JSON.stringify(grant), { flag: 'wx', mode: 0o600 })
  return grant.tokens.access_token
}

async function withScratchLifecycle(run: (fixture: {
  root: string; home: string; stateDir: string; config: string; receipt: string
  checks: unknown[]; writeConfig(text: string): void; guard(projection?: string): ReturnType<typeof createScratchCodexLifecycle>
}) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'codex-lifecycle-')), home = join(root, '.codex'), stateDir = join(root, 'state'), checks: unknown[] = []
  try {
    mkdirSync(home, { mode: 0o700 }); mkdirSync(stateDir, { mode: 0o700 })
    privateLogin(join(home, 'auth.json'), 'config-only')
    await run({ root, home, stateDir, config: join(home, 'config.toml'), receipt: join(stateDir, 'codex-native-spawn.json'), checks,
      writeConfig: text => writeFileSync(join(home, 'config.toml'), text, { mode: 0o600 }),
      guard: (projection = hostProjection) => createScratchCodexLifecycle({ root, home, stateDir, hostProjection: projection,
        scan: createCodexScan(), request: async () => {}, _fsType: tmpfs,
        observeLogin: async () => readCodexLogin(join(home, 'auth.json')),
        checkConfigKeys: checkCodexScratchConfigKeys, onCheck: (checkpoint, check) => checks.push({ checkpoint, ...check }) }),
    })
    assertNoLeak(checks)
  } finally { rmSync(root, { recursive: true, force: true }) }
}
const native = (type: string, payload: any, at = sentAt + 1) => ({ type, payload, timestamp: new Date(at).toISOString() })
function rows() {
  return [native('session_meta', { id: session }, 0),
    native('event_msg', { type: 'task_started', turn_id: 'synthetic-turn' }),
    native('turn_context', { model, turn_id: 'synthetic-turn' }),
    native('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }),
    native('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }),
    native('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 12, output_tokens: 2, cached_input_tokens: 3 } } }),
    native('event_msg', { type: 'task_complete', turn_id: 'synthetic-turn' }, sentAt + 2)]
}
const bytes = (values: any[]) => Buffer.from(values.map(v => JSON.stringify(v) + '\n').join(''))
function sample(values = rows()) {
  const data = projectCodexRollout(bytes(values), session)
  return { data, window: { session, offset: data.records[0]!.end, sentAt, text, model } }
}
function result(values: any[]) { const { data, window } = sample(values); return completedCodexTurn(data, window) }

// One extracted capture harness for the schema controls and private-rename
// certification controls; neither imports the guarded native entrypoint.
function driverCapture(deps: Record<string, unknown>) {
  deps = { ...deps, queue: { ...(deps.queue as any), items: () => [] } }
  const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
  const extract = (name: string) => source.match(new RegExp(`^async function ${name}[\\s\\S]*?^\\}`, 'm'))![0]
  const program = `let lastRow = null, lastRollout = null;
    ${extract('row')}\n${extract('captureNativeRecords')}\nreturn captureNativeRecords();`
  return diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)(deps) as Promise<void>
}

describe('Native receipt projections (synthetic controls; not native provenance)', () => {
  const makeCaptureDir = suiteScratch('codex-capture-driver-')
  const project = (values: any[], input = [{ text, sentAt }]) => projectCodexReceiptCapture(bytes(values), session, input, sentAt + 100)
  function captured<T>(action: () => T): { output?: T; error?: unknown } {
    try { return { output: action() } } catch (error) { return { error } }
  }
  function refused(result: { output?: unknown; error?: unknown }, message = 'Codex receipt capture unavailable or invalid') {
    assertNoLeak(result)
    expect(result.output).toBeUndefined()
    expect(result.error).toBeInstanceOf(Error)
    expect((result.error as Error).message).toBe(message)
  }
  test('retains actual envelopes, string/array forms, block boundaries and optional identity presence', () => {
    const values = rows().slice(0, 1)
    values.push(native('response_item', { type: 'message', role: 'user', id: 'private-id', turn_id: 'private-turn',
      content: [{ type: 'input_text', text: text.slice(0, 5) }, { type: 'input_text', text: text.slice(5), id: null }] }))
    values.push(native('event_msg', { type: 'user_message', message: text, turn_id: 'private-turn' }))
    values.push(native('response_item', { type: 'message', role: 'user', content: text, session_id: session }))
    const out = project(values)
    expect(out.records.map(r => r.input)).toEqual([null, 0, 0, 0])
    expect(out.records[1]!.record).toEqual({ type: 'response_item', timestamp: values[1]!.timestamp,
      payload: { type: 'message', role: 'user', id: 'capture-id-1', turn_id: 'capture-id-2',
        content: [{ type: 'input_text', text: text.slice(0, 5) }, { type: 'input_text', text: text.slice(5), id: null }] } })
    expect(out.records[2]!.record.payload).toEqual({ type: 'user_message', message: text, turn_id: 'capture-id-2' })
    expect(out.records[3]!.record.payload.content).toBe(text)
    expect(out.records[3]!.record.payload.session_id).toBe('capture-session')
    expect(out.records[0]!.record).toEqual({ type: 'session_meta', timestamp: values[0]!.timestamp, payload: { id: 'capture-session' } })
    expect(out.windows).toEqual([{ input: 0, sentAt }])
    expect(out.records.at(-1)!.end).toBe(bytes(values).length)
    for (const secret of ['private-id', 'private-turn', session]) expect(JSON.stringify(out)).not.toContain(secret)
    assertNoLeak(out)
  })
  test('omits unrelated native text, config, account metadata and unknown keys before output', () => {
    const token = fakeToken(BOT_TOKEN_PREFIX), privateValue = 'private-unrelated-account-value'
    const values = rows()
    for (const row of values) Object.assign(row, { auth: token, cwd: privateValue, headers: { Authorization: token } })
    for (const row of values) Object.assign(row.payload, { config: token, privateValue })
    values[4]!.payload.content[0].text = token + privateValue
    values[3]!.payload.content[0].privateValue = privateValue
    values[3]!.payload.content[0].secret = token
    const out = project(values)
    expect(out.records).toHaveLength(2)
    expect(out.records[1]!.record.payload.content).toEqual([{ type: 'input_text', text }])
    expect(JSON.stringify(out)).not.toContain(privateValue)
    const root = mkdtempSync(join(tmpdir(), 'codex-projection-'))
    try {
      const file = join(root, 'projection.json')
      writeFileSync(file, JSON.stringify(out), { mode: 0o600 })
      assertNoLeak({ writtenFile: writtenFile(file), output: out })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['object-text', 'empty-array', 'null-content', 'private-content', 'private-message', 'same-text'])(
    'refuses ambiguous %s representations without retaining data or establishing take-in', kind => {
      const token = fakeToken(BOT_TOKEN_PREFIX, 'ambiguous-native-record')
      const content = kind === 'object-text' ? [{ type: 'input_text', text: { private: token } }]
        : kind === 'empty-array' ? [] : kind === 'null-content' ? null : kind === 'private-content' ? token
        : [{ type: 'input_text', text }]
      const ambiguous = native('event_msg', { type: 'user_message', content, message: kind === 'private-message' ? token : text })
      // Refuse even beside an independently valid take-in; silently skipping
      // an ambiguous matching record must not authorize a partial capture.
      for (const valid of [[], [rows()[3]]]) refused(captured(() => project([rows()[0], ...valid, ambiguous])))
    })
  test('malformed selected text blocks cannot be ignored beside a valid take-in', () => {
    const malformed = native('response_item', { type: 'message', role: 'user', content: [
      { type: 'input_text', text }, { type: 'input_text', text: { private: fakeToken(BOT_TOKEN_PREFIX) } },
    ] })
    refused(captured(() => project([rows()[0], rows()[3], malformed])))
  })
  test.each(['foreign-owner', 'missing-owner', 'duplicate-owner', 'stale', 'missing-text', 'foreign-session', 'invalid-time', 'unreviewed-block'])('refuses %s without raw diagnostics', kind => {
    const values = rows(), token = fakeToken(BOT_TOKEN_PREFIX)
    if (kind === 'foreign-owner') values[0]!.payload.id = token
    if (kind === 'missing-owner') values.shift()
    if (kind === 'duplicate-owner') values.push(values[0]!)
    if (kind === 'stale') values[3]!.timestamp = new Date(sentAt - 1).toISOString()
    if (kind === 'missing-text') values[3]!.payload.content[0].text = token
    if (kind === 'foreign-session') values[3]!.payload.session_id = token
    if (kind === 'invalid-time') values[3]!.timestamp = `${token} private time`
    if (kind === 'unreviewed-block') values[3]!.payload.content[0].type = token
    refused(captured(() => project(values)))
  })
  test.each(['partial', 'invalid-json', 'non-object'])('refuses %s as capture evidence', kind => {
    let data = bytes(rows())
    if (kind === 'partial') data = data.subarray(0, -1)
    if (kind === 'invalid-json') data = Buffer.from(`${fakeToken(BOT_TOKEN_PREFIX)}\n`)
    if (kind === 'non-object') data = Buffer.from('null\n')
    refused(captured(() => projectCodexReceiptCapture(data, session, [{ text, sentAt }], sentAt + 100)))
  })
  test('serialized-byte limit refuses below the record-count cap', () => {
    expect(CODEX_CAPTURE_MAX_BYTES).toBe(131072)
    const longText = 'synthetic'.padEnd(16384, 'a')
    const row = native('event_msg', { type: 'user_message', message: longText })
    const values = [rows()[0], ...Array.from({ length: 7 }, () => row)]
    const input = [{ text: longText, sentAt }]
    const out = project(values, input)
    const size = out.records.reduce((n, record) => n + Buffer.byteLength(JSON.stringify(record)) + 1, 0)
    expect(out.records).toHaveLength(8); expect(size).toBeLessThan(CODEX_CAPTURE_MAX_BYTES)
    values.push(row)
    expect(values.length).toBeLessThan(512)
    refused(captured(() => project(values, input)))
    assertNoLeak(out)
  })
  test('record-count limit refuses below the serialized-byte cap', () => {
    const row = { type: 'event_msg', timestamp: sentAt + 1, payload: { type: 'user_message', message: text } }
    const values = [rows()[0], ...Array.from({ length: 511 }, () => row)], out = project(values)
    const size = out.records.reduce((n, record) => n + Buffer.byteLength(JSON.stringify(record)) + 1, 0)
    expect(out.records).toHaveLength(512)
    expect(size + Buffer.byteLength(JSON.stringify(out.records.at(-1))) + 1).toBeLessThan(CODEX_CAPTURE_MAX_BYTES)
    refused(captured(() => project([...values, row])))
    assertNoLeak(out)
  })
  test('capture does not require production receipt or completed-turn acceptance', () => {
    const values = [rows()[0], native('event_msg', { type: 'user_message', message: text })]
    const output = project(values), oracle = captured(() => result(values))
    assertNoLeak({ output, oracle })
    expect(output.records[1]!.record.payload.message).toBe(text)
    expect(oracle.output).toBeUndefined(); expect(oracle.error).toBeInstanceOf(Error)
    expect((oracle.error as Error).message).toContain('no exact post-send user take-in')
  })
  test('bounded capture preserves the original projection bytes and block representation inside its window', () => {
    const values = [rows()[0], native('event_msg', { type: 'user_message', message: text, turn_id: 'private-turn' })]
    const data = bytes(values), offset = bytes(values.slice(0, 1)).length
    const out = projectBoundedCodexReceiptCapture(data, session, { text, sentAt, offset, until: sentAt + 5 }, sentAt + 10)
    expect(out.version).toBe(2)
    expect(out.records).toEqual(project(values).records)
    expect(out.records[1]!.record.payload).toEqual({ type: 'user_message', message: text, turn_id: 'capture-id-1' })
    expect(out.windows).toEqual([{ input: 0, sentAt, offset, until: sentAt + 5 }])
    expect(project(values).version).toBe(1)
    assertNoLeak(out)
  })
  test.each(['before-eof', 'after-window', 'split-eof', 'past-file', 'negative-eof', 'invalid-until', 'future-until'])(
    'bounded capture refuses %s without borrowing a matching envelope outside the dispatch', kind => {
      const data = bytes([rows()[0], native('event_msg', { type: 'user_message', message: text })])
      const offset = kind === 'before-eof' ? data.length : kind === 'split-eof' ? 1
        : kind === 'past-file' ? data.length + 1 : kind === 'negative-eof' ? -1 : 0
      const until = kind === 'after-window' ? sentAt : kind === 'invalid-until' ? sentAt - 1
        : kind === 'future-until' ? sentAt + 101 : sentAt + 5
      refused(captured(() => projectBoundedCodexReceiptCapture(data, session, { text, sentAt, offset, until }, sentAt + 100)),
        'Codex bounded receipt capture unavailable or invalid')
    })
  test('fractional-millisecond shim time is retained and still rejects pre-send take-in', () => {
    const preciseSend = sentAt + 0.125, values = rows()
    const out = project(values, [{ text, sentAt: preciseSend }])
    expect(out.windows).toEqual([{ input: 0, sentAt: preciseSend }])
    values[3]!.timestamp = new Date(sentAt).toISOString()
    refused(captured(() => project(values, [{ text, sentAt: preciseSend }])))
    assertNoLeak(out)
  })
  test('every sent synthetic input needs its own native take-in', () => {
    refused(captured(() => project(rows(), [{ text, sentAt }, { text: 'another exact input', sentAt }])))
    const values = rows(); values[3]!.payload.role = 'assistant'
    refused(captured(() => project(values)))
  })
  test.each(['valid', 'wrong-row', 'live-row', 'missing-session', 'missing-path', 'foreign-owner', 'wrong-case', 'no-send', 'unrelated-text', 'damaged'])('actual driver capture branch with %s data', async kind => {
    const root = realpathSync(makeCaptureDir()), codexHome = join(root, 'home/.codex')
    const path = join(codexHome, 'sessions', 'rollout.jsonl'), shimLog = join(root, 'shim.log')
    mkdirSync(join(codexHome, 'sessions'), { recursive: true })
    const records: unknown[] = [], token = fakeToken(BOT_TOKEN_PREFIX)
    const own = 'cscb_codex_gate', work = join(root, 'work')
    const value: any = { instance_id: own, agent: 'codex', labels: { tag_prompt: '1' }, relay_mode: 'on', cwd: work,
      state: 'ended', session_id: session, jsonl_path: path }
    if (kind === 'wrong-row') value.instance_id = token
    if (kind === 'live-row') value.state = 'waiting'
    if (kind === 'missing-session') value.session_id = ''
    if (kind === 'missing-path') value.jsonl_path = ''
    const values = [rows()[0], native('event_msg', { type: 'user_message', message: text, private: token })]
    if (kind === 'foreign-owner') values[0]!.payload.id = token
    if (kind === 'unrelated-text') values[1]!.payload.message = token
    const quote = (s: string) => s.replace(/[^A-Za-z0-9_/-]/g, '\\$&')
    writeFileSync(shimLog, kind === 'no-send' ? '' : ['call', sentAt / 1000, 20, 10, 'bun',
      `send-keys --instance-id ${kind === 'wrong-case' ? 'cscb_codex_foreign' : own} --text ${quote(text)} --no-enter`].join('\t') + '\n')
    writeFileSync(path, kind === 'damaged' ? token + '\n' : bytes(values))
    let error: unknown
    try {
      await driverCapture({
        queue: {}, instance: own, work, codexHome, shimLog, verifiedInstall,
        scratchLifecycle: { collect: async () => {} }, scan: { check: () => {} },
        failure: failureModule, failureSnapshot, failureContext: failureModule.createCodexFailureContext({}, () => false),
        client: makeStubClient({ getFn: () => cannedGetResult(value) }),
        journal: () => [{ kind: 'fixed', parts: [text] }], receipts: { shimSends, readShimLog }, readCodexCapture,
        evidence: { projectCodexReceiptCapture, bindCodexConversation }, nativeRollouts: new Map(),
        Date: { now: () => sentAt + 100 }, process: { argv: ['bun', 'driver', 'gate'], env: {} }, paths: { model },
        observation: { redactRealObservation }, record: (label: string, projection: unknown) => records.push({ label, projection }),
      })
    } catch (caught) { error = caught }
    if (kind === 'valid') {
      expect(error).toBeUndefined(); expect(records).toHaveLength(2)
      expect(records[0]).toMatchObject({ label: 'receipt-projection', projection: { instance: own, version: 1,
        native: CODEX_NATIVE, nativeVersion: CODEX_RELEASE.version, model,
        records: [{ input: null }, { input: 0, record: { type: 'event_msg', payload: { type: 'user_message', message: text } } }] } })
      expect(records[1]).toEqual({ label: 'delivery-metadata', projection: { version: 1, items: [] } })
    } else { expect(error).toBeInstanceOf(Error); expect(records).toEqual([]) }
    expect(error).not.toBeInstanceOf(ReferenceError)
    assertNoLeak({ records, error })
  })
  test('file boundary refuses symlinks, directories, foreign files and hardlinks', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-capture-file-'))), home = join(root, 'home')
    mkdirSync(join(home, 'sessions'), { recursive: true })
    const path = join(home, 'sessions', 'capture.jsonl'), external = join(root, 'external')
    try {
      writeFileSync(path, bytes(rows()), { mode: 0o600 }); writeFileSync(external, fakeToken(BOT_TOKEN_PREFIX))
      const output = readCodexCapture(home, path)
      expect(output).toEqual(bytes(rows())); assertNoLeak(output)
      const refuseFile = (file: string) => refused(captured(() => readCodexCapture(home, file)), 'Codex receipt capture file unavailable or invalid')
      refuseFile(external); refuseFile(join(home, 'sessions'))
      const link = join(home, 'sessions', 'link'); symlinkSync(external, link)
      refuseFile(link)
      linkSync(path, join(home, 'sessions', 'hardlink'))
      refuseFile(path)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['valid', 'oversize', 'opened-size', 'opened-device', 'opened-inode', 'after-size', 'after-device', 'after-inode', 'final-size', 'final-mtime'])(
    'bounded capture reader checks %s through deterministic filesystem observations', kind => {
      const source = readFileSync(join(import.meta.dir, 'real-agent/codex-guards.ts'), 'utf8')
      const declaration = source.match(/^export function readCodexCapture[\s\S]*?^\}/m)![0].replace(/^export /, '')
      const raw = Buffer.from(kind === 'valid' ? 'synthetic rollout bytes' : fakeToken(BOT_TOKEN_PREFIX, 'private-rollout'))
      const calls: string[] = []
      const base = { size: kind === 'oversize' ? 32 * 1024 * 1024 + 1 : raw.length, dev: 7, ino: 11, nlink: 1, uid: 1000,
        mtimeMs: 10, isFile: () => true, isSymbolicLink: () => false }
      let stats = 0, fstats = 0
      const stat = (phase: string) => ({ ...base,
        size: kind === `${phase}-size` ? base.size + 1 : base.size,
        dev: kind === `${phase}-device` ? base.dev + 1 : base.dev,
        ino: kind === `${phase}-inode` ? base.ino + 1 : base.ino,
        mtimeMs: kind === `${phase}-mtime` ? base.mtimeMs + 1 : base.mtimeMs,
      })
      const read = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(declaration)}; return readCodexCapture; }`)({
        join, under, constants, process: { getuid: () => 1000 }, realpathSync: (path: string) => path,
        lstatSync: () => { calls.push('lstat'); return stat(stats++ ? 'after' : 'before') },
        fstatSync: () => { calls.push('fstat'); return stat(fstats++ ? 'final' : 'opened') },
        openSync: () => { calls.push('open'); return 5 }, closeSync: () => calls.push('close'),
        readSync: (_fd: number, target: Buffer, offset: number, length: number, position: number) => {
          calls.push('read')
          if (kind === 'oversize') throw new Error('unexpected oversized read')
          return raw.copy(target, offset, position, position + length)
        },
      }) as typeof readCodexCapture
      const result = captured(() => read('/synthetic/home', '/synthetic/home/sessions/rollout.jsonl'))
      assertNoLeak({ result, calls })
      if (kind === 'valid') { expect(result.error).toBeUndefined(); expect(result.output).toEqual(raw) }
      else refused(result, 'Codex receipt capture file unavailable or invalid')
      if (kind === 'oversize') expect(calls).toEqual(['lstat'])
      else if (kind.startsWith('opened-')) expect(calls).toEqual(['lstat', 'open', 'fstat', 'close'])
      else expect(calls).toEqual(['lstat', 'open', 'fstat', 'read', 'lstat', 'fstat', 'close'])
    })
  test.each(['ai', 'gate', 'stop', 'kill', 'retire', 'capture', 'close', 'auth'])('actual dispatcher captures after oracle failure with %s cleanup', async leg => {
    const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
    const boundary = source.lastIndexOf('\ntry {\n  const [command, file]')
    expect(boundary).toBeGreaterThan(0)
    const order: string[] = [], records: { label: string; value: any }[] = [], errors: string[] = []
    const retained: unknown[] = [], privateError = new Error(fakeToken(BOT_TOKEN_PREFIX, 'native-capture-cleanup'))
    const step = (name: string) => { order.push(name); if (leg === name) throw privateError }
    const proc = { argv: ['bun', 'driver', leg === 'gate' ? 'gate' : 'ai', '13'], exitCode: 0 }
    const own = 'cscb_codex_gate'
    const client = makeStubClient({ getFn: () => cannedGetResult({ instance_id: own }),
      killFn: () => { step('kill'); return undefined } })
    const early = source.match(/^function reportEarlyFailure[\s\S]*?^\}/m)![0]
    const program = `let earlyFailureReported = false; ${early}\n${source.match(/^function reportReceiptExportFailure[\s\S]*?^\}/m)![0]}\nreturn (async () => { ${source.slice(boundary)} })();`
    await diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      process: proc, queue: {}, instance: own, liveInstances: new Set([own]), stage: 'synthetic-oracle', lastKey: null, fatalOracle: undefined,
      ai: async () => { step('scenario'); throw privateError }, gate: async () => { step('scenario'); throw privateError },
      retainCaughtFailure: (error: unknown) => retained.push(error),
      failureContext: { matchingLatch: () => undefined, map: () => ({ errorClass: 'other', reason: 'oracle-rejected', detail: {} }),
        adCall: async (verb: string, fn: () => unknown) => verb === 'close' ? step('close') : fn() },
      crashCheckpoint: () => {}, crashProgress: { stage: 'synthetic', errors: 0 },
      record: (label: string, value: any) => records.push({ label, value }), console: { error: (s: string) => errors.push(s), log: () => {} },
      client, poll: async (_name: string, fn: () => unknown) => fn(), projectFailureState: () => ({ state: 'working' }),
      join, paths: { root: '/synthetic' }, writeFileSync: () => {}, stopEngine: async () => step('stop'),
      retired: async () => step('retire'), captureNativeRecords: async () => step('capture'), borrowed: false,
      finishLogin: async (stopped: boolean) => { step('auth'); if (!stopped) throw privateError },
      scratchLifecycle: { reject: async () => {} }, publishOutput: async () => step('publish'),
    })
    expect(proc.exitCode).toBe(1); expect(retained[0]).toBe(privateError)
    expect(records[0]!.label).toBe('failure')
    const captureExpected = !['kill', 'retire'].includes(leg)
    expect(order).toEqual(['scenario', 'stop', 'kill', ...(leg === 'kill' ? [] : ['retire']),
      ...(captureExpected ? ['capture'] : []), 'close', 'auth', ...(captureExpected && leg !== 'auth' ? ['publish'] : [])])
    if (leg === 'auth' || !captureExpected) expect(records.map(r => r.label)).toEqual(['failure'])
    else expect(records.at(-1)).toEqual({ label: 'capture-cleanup', value: {
      engineStopped: leg !== 'stop', nativeRetired: captureExpected, transportClosed: leg !== 'close', authChecked: true,
    } })
    if (leg === 'capture') expect(errors).toContain('FAIL: codex-delivery: receipt capture unavailable or invalid')
    assertNoLeak({ records, errors })
  })
})

describe('D1 scratch and model refusal contract', () => {
  const env = { SCENARIO_ROOT: '/tmp/synthetic-codex', HOME: '/tmp/synthetic-codex/home', TMUX_TMPDIR: '/tmp/synthetic-codex/tmux', CODEX_TEST_MODEL: model }
  test('only contained paths and the explicitly selected model are returned', () => {
    const result = codexContainment(env, p => p)
    expect(result).toEqual({ root: env.SCENARIO_ROOT, home: env.HOME, tmux: env.TMUX_TMPDIR, model })
    assertNoLeak(result)
  })
  test.each([
    ['HOME', '/tmp/other'], ['HOME', '/tmp/synthetic-codex'], ['TMUX_TMPDIR', '/tmp/other'], ['TMUX_TMPDIR', undefined],
    ['TMUX', ''], ['TMUX', 'synthetic'], ['SCENARIO_ROOT', '/'], ['SCENARIO_ROOT', '/test-results/synthetic'],
    ['CODEX_TEST_MODEL', undefined], ['CODEX_TEST_MODEL', 'model" unsafe'],
  ])('%s refuses unsafe value %s before any process runs', (name, value) => {
    expect(() => codexContainment({ ...env, [name as string]: value }, p => p)).toThrow()
  })
  test.each(['HOME', 'TMUX_TMPDIR'])('%s symlink escape is refused after resolution', name => {
      const root = mkdtempSync(join(tmpdir(), 'codex-containment-'))
    try {
      const scratch = join(root, 'scratch'), home = join(scratch, 'home'), tmux = join(scratch, 'tmux'), outside = join(root, 'outside')
      mkdirSync(scratch); mkdirSync(outside)
      for (const [kind, path] of [['HOME', home], ['TMUX_TMPDIR', tmux]]) {
        if (kind === name) symlinkSync(outside, path!)
        else mkdirSync(path!)
      }
      expect(() => codexContainment({ SCENARIO_ROOT: '/tmp/virtual/scratch', HOME: '/tmp/virtual/scratch/home', TMUX_TMPDIR: '/tmp/virtual/scratch/tmux', CODEX_TEST_MODEL: model }, p => p === '/tmp' ? root : realpathSync(p.replace('/tmp/virtual', root)))).toThrow('escape')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test('D1 launch carries model, startup controls and policy with no startup prompt', () => {
    const args = codexArguments(model)
    expect(args).toEqual(['-c', `model="${model}"`, '-c', 'check_for_update_on_startup=false', '-c', 'cli_auth_credentials_store="file"', '-c', 'tui.show_tooltips=false', '--disable=mentions_v2', '-a', 'never', '-s', 'workspace-write'])
    expect(args.some(arg => arg.startsWith('--home') || arg.startsWith('--store-path'))).toBe(false)
    assertNoLeak(args)
  })
})

describe('D1 scratch preparation and disposable observation cleanup', () => {
  const makeConfigDir = suiteScratch('codex-config-')
  test.each(['ended', 'missing', 'still live', 'kill failure', 'sweep failure'] as const)('gate retires the observation before spawning: %s', async outcome => {
    const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
    const extract = (name: string) => source.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?^\\}`, 'm'))![0]
    // Execute the driver's actual transition and retirement functions, with
    // every native boundary injected. Never import its guarded entrypoint.
    const gate = extract('gate').split("  stage = 'gate-ac2'")[0] + '}\n'
    expect(gate).toContain("await start('gate')")
    const stop = source.match(/^async function stopEngine\(\).*$/m)![0]
    const events: string[] = [], records: unknown[] = [], live = new Set(['cscb_codex_delivery'])
    let releaseKill!: () => void, reachedKill!: () => void, releaseSweep!: () => void, reachedSweep!: () => void
    const killing = new Promise<void>(resolve => { releaseKill = resolve })
    const killReached = new Promise<void>(resolve => { reachedKill = resolve })
    const sweeping = new Promise<void>(resolve => { releaseSweep = resolve })
    const sweepReached = new Promise<void>(resolve => { reachedSweep = resolve })
    const failure = new Error('synthetic retirement failure')
    let state = 'waiting', sweeps = 0
    const client = {
      kill: async ({ instance_id }: { instance_id: string }) => {
        expect(instance_id).toBe('cscb_codex_delivery')
        events.push('kill'); reachedKill(); await killing
        if (outcome === 'kill failure') throw failure
      },
      findMissing: async () => {
        events.push('sweep'); sweeps++
        if (sweeps === 2) { reachedSweep(); await sweeping }
        if (outcome === 'sweep failure') throw failure
        if (sweeps >= 2 && (outcome === 'ended' || outcome === 'missing')) state = outcome
      },
      get: async ({ instance_id }: { instance_id: string }) => {
        expect(instance_id).toBe('cscb_codex_delivery'); events.push(`get:${state}`)
        return { instance_id, agent: 'codex', labels: { tag_prompt: '1' }, relay_mode: 'on', cwd: '/synthetic/work', state }
      },
    }
    const stopOwner = (name: string) => ({ stop: async () => { events.push(`stop:${name}`) } })
    const program = [
      "let instance = 'cscb_codex_delivery', stage = 'prepare', lastKey = null; const work = '/synthetic/work';",
      "let lastRow = null, lastRollout = null, retainedFailure = false;",
      "const failureContext = failure.createCodexFailureContext(deps.transport, deps.isAdErrorInstance);",
      "const observe = async completion => { events.push(`observe:${completion}`); };",
      "const start = async label => { events.push(`spawn:${label}`); };",
      "const buildEngine = async () => { events.push('build:gate'); };",
      'const rollout = async () => { events.push("retain:rollout"); };',
      'const record = (_label, value) => records.push(value);',
      'const poll = async (_label, check) => { for (let n = 0; n < 3; n++) { const value = await check(); if (value !== undefined) return value; } throw scenarioFailure; };',
      "let stopUncertain = false; const finishLogin = async stopped => { if (!stopped || stopUncertain) throw scenarioFailure; events.push('persist') };",
      'async function captureNativeRecords() {}', stop, extract('row'), extract('retired'), extract('retire'), gate, 'return gate;',
    ].join('\n')
    const run = diagnosticDriverFunction('client', 'codexRetirementCheckpoint', 'liveInstances', 'events', 'records', 'scenarioFailure', 'engines', 'preparation', 'lifecycle', 'queue', 'deps',
      `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)(
      client, codexRetirementCheckpoint, live, events, records, failure,
      stopOwner('engine'), stopOwner('preparation'), stopOwner('lifecycle'), stopOwner('queue'),
      { failure: failureModule, failureSnapshot, ...failureModule, ...failureSnapshot, transport: pinnedTransport, isAdErrorInstance })
    const result = run().then(() => null, (error: unknown) => error)
    await killReached
    expect(events).toEqual(['observe:false', 'stop:engine', 'stop:preparation', 'stop:lifecycle', 'stop:queue', 'kill'])
    expect(live.has('cscb_codex_delivery')).toBe(true)
    releaseKill()
    if (outcome !== 'kill failure' && outcome !== 'sweep failure') {
      await sweepReached
      expect(events.slice(-3)).toEqual(['sweep', 'get:waiting', 'sweep'])
      expect(events.some(event => event.startsWith('spawn:'))).toBe(false)
      expect(live.has('cscb_codex_delivery')).toBe(true)
      releaseSweep()
    }
    const error = await result
    if (outcome === 'ended' || outcome === 'missing') {
      expect(error).toBeNull()
      expect(events.slice(-6)).toEqual([`get:${outcome}`, 'retain:rollout', `get:${outcome}`, 'persist', 'spawn:gate', 'build:gate'])
      expect(live.size).toBe(0)
      expect(records).toEqual([{ label: 'delivery', instance: 'cscb_codex_delivery', method: 'kill-and-find-missing', state: outcome, retired: true }])
    } else {
      expect(error).toBe(failure)
      expect(events.some(event => event.startsWith('spawn:'))).toBe(false)
      expect(live.has('cscb_codex_delivery')).toBe(true)
      expect(records).toEqual([])
    }
    assertNoLeak({ events, records, error })
  })
  test.each(['absent', 'existing', 'escaped-parent', 'symlink', 'hardlink'])('%s AD config stays inside scratch', kind => {
    const root = makeConfigDir(), scratch = join(root, 'scratch'), home = join(scratch, 'home')
    const config = join(home, AD_SETTINGS_RELATIVE_PATH), parent = dirname(config)
    const seed = { extra: { other: { keep: true }, launch: { codex_path: 'old' } } }
    const target = writeAgentDirectorConfig(join(root, 'outside'), seed)
    const original = readFileSync(target)
    if (kind === 'existing') writeAgentDirectorConfig(home, seed)
    else mkdirSync(parent, { recursive: true })
    if (kind === 'escaped-parent') { rmSync(parent, { recursive: true }); symlinkSync(dirname(target), parent) }
    if (kind === 'symlink') symlinkSync(target, config)
    if (kind === 'hardlink') linkSync(target, config)
    if (['absent', 'existing'].includes(kind)) {
      configureScratchCodex(scratch, home, CODEX_NATIVE)
      assertNoLeak(writtenFile(config))
      const content = readFileSync(config, 'utf8')
      expect(content).toContain(`[launch]\ncodex_path = "${CODEX_NATIVE}"`)
      expect(content.match(/\[launch\]/g)).toHaveLength(1)
      if (kind === 'existing') expect(content).toContain('[other]\nkeep = true')
      else expect(lstatSync(config).mode & 0o777).toBe(0o600)
      expect(() => configureScratchCodex(scratch, home, target)).toThrow('invalid Codex selector')
      const wrapper = join(scratch, 'bin/codex-bot-native')
      configureScratchCodex(scratch, home, wrapper)
      assertNoLeak(writtenFile(config))
      expect(Bun.TOML.parse(readFileSync(config, 'utf8'))).toEqual({ ...Bun.TOML.parse(content), launch: { codex_path: wrapper } })
    } else expect(() => configureScratchCodex(scratch, home, CODEX_NATIVE)).toThrow()
    assertNoLeak(writtenFile(target))
    expect(readFileSync(target)).toEqual(original)
  })
  test.each(['valid', 'symlink', 'foreign-target', 'config', 'public-home'])('%s auth contract projects only independent metadata booleans', async kind => {
    const root = mkdtempSync(join(tmpdir(), 'codex-contract-')), home = join(root, '.codex')
    try {
      mkdirSync(home, { mode: 0o700 })
      const auth = join(home, 'auth.json')
      if (kind === 'symlink' || kind === 'foreign-target') symlinkSync(kind === 'symlink' ? CODEX_AUTH_MOUNT : join(root, 'foreign'), auth)
      else privateLogin(auth, kind)
      if (kind === 'config') writeFileSync(join(home, 'config.toml'), '')
      if (kind === 'public-home') chmodSync(home, 0o755)
      const project = () => scratchCodexContract(home, 'active', tmpfs)
      if (!['valid', 'config'].includes(kind)) {
        await expectCredentialSafeRefusal(project, CODEX_LOGIN_RECOVERY)
        return
      }
      const projection = project()
      expect(projection).toEqual({ authPhase: 'active', privateRegular: true, scratchConfigPresent: kind === 'config', privateHome: true })
      assertNoLeak(projection)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['waiting', 'working', 'pending', 'stopping', 'unverified', 'ended', 'missing'])('retirement sweep accepts only terminal state %s', async state => {
    const calls: string[] = []
    expect(await codexRetirementCheckpoint({ findMissing: async () => { calls.push('sweep') },
      state: async () => { calls.push('get'); return state },
    })).toBe(state === 'ended' || state === 'missing')
    expect(calls).toEqual(['sweep', 'get'])
  })

})

describe('private Codex login handoff through the actual driver and runner operations', () => {
  const scratch = suiteScratch('codex-handoff-')
  const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
  const declaration = (name: string) => source.match(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^\\}`, 'm'))![0]
  const initialObservation = source.match(/^  scan.collect\(await observeWithFailureSnapshot[^\n]+/m)![0]
  const lifecycleAssignment = source.match(/^  scratchLifecycle = createScratchCodexLifecycle\([\s\S]*?^  }\)/m)![0]
  const driver = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(`
    let stage, instance = 'cscb_codex_delivery', lastRow = null, lastRollout = null, lastKey, activeLogin = false, stopUncertain = false, completedLogins = 0, scratchLifecycle;
    const liveInstances = new Set(), tagDescription = 'synthetic', borrowed = false, queue = {};
    let fatalOracle, retainedFailure = false, earlyFailureReported = false;
    const waiting = () => authContract('postidle');
    const retired = async () => {}, row = () => ({ state: 'ended' }), rollout = async () => {}, poll = (_, callback) => callback();
    ${['start', 'retire', 'authContract', 'finishLogin', 'certifyRecords', 'publishOutput', 'record', 'entryExists', 'currentFailureSnapshot', 'retainCaughtFailure', 'reportEarlyFailure', 'requestWithFailureSnapshot', 'observeWithFailureSnapshot', 'startupFailure'].map(declaration).join('\n')}
    return { start, retire, authContract, finishLogin, publishOutput, record, current: () => instance,
      createLifecycle: () => { ${lifecycleAssignment}; return scratchLifecycle },
      early: reportEarlyFailure,
      initial: async () => { try { ${initialObservation} } catch (error) { try { startupFailure(error) } catch (signal) { if (signal !== deps.exitSignal) throw signal } } },
      startup: error => { try { startupFailure(error) } catch (signal) { if (signal !== deps.exitSignal) throw signal } },
      dispatch: async scenarioError => {
        const gate = async () => { throw scenarioError }, ai = gate;
        ${source.slice(source.lastIndexOf('\ntry {\n  const [command, file]'))}
      } };

  `)} }`)
  function fixture(fault = '', ac?: number) {
    const root = scratch(), home = join(root, 'private'), stateDir = join(root, 'state'), mount = join(root, 'mount')
    mkdirSync(home, { mode: 0o700 }); mkdirSync(stateDir, { mode: 0o700 })
    const grants = syntheticGrants('original', 'refreshed', 'intermediate', 'current', 'replacement')
    const original = privateLogin(mount, 'original'), auth = join(home, 'auth.json')
    const scan = createCodexScan(), events: string[] = [], timeline: string[] = [], output: string[] = [], stderr: unknown[][] = [], rawRecords: string[] = [], pendingOutput: string[] = []
    scan.collect(readCodexLogin(mount))
    const control = createLoginControl({ uid: process.getuid!(), initial: readCodexLogin(mount), host: () => readCodexLogin(mount), unlock() { events.push('unlock') } })
    const script = ac ? `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh` : 'test-41-fmk-real-codex.sh'
    const trial = ac ? 2 : 0
    const tracker = trackCodexConsumers({ ...control, model, source: mount, hostConfigKeys: hostProjection }, script, trial)
    const bridge = tracker.control.start({ mount, home: dir => ({ dir, close() {} }), _fsType: tmpfs },
      fault === 'interrupted' ? { sync() { throw new Error(original) } } : {})
    const request: BridgeRequest = async (base, op, path, stopped, stamp) => {
      expect(base === '/tmp' && (path === home || path === CODEX_LOGIN_TARGET)).toBe(true)
      events.push(op); timeline.push(op)
      const label = join(home, '.cscb-consumer')
      if (op === 'activate') {
        const st = lstatSync(label)
        expect(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && (st.mode & 0o7777) === 0o600).toBe(true)
        expect(readFileSync(label, 'ascii')).toBe(`${script}:${trial}:${d.current()}`)
        if (fault === 'missing-label') unlinkSync(label)
        if (fault === 'wrong-label-script') writeFileSync(label, `test-78-fmk-real-codex-bot.sh:${trial}:${d.current()}`)
        if (fault === 'wrong-label-trial') writeFileSync(label, `${script}:${trial + 1}:${d.current()}`)
        if (fault === 'wrong-label-instance') writeFileSync(label, `${script}:${trial}:cscb_codex_gate`)
      }
      if (op === 'observe') {
        if (fault === 'before-ack') refresh()
        bridge.observe(path, stamp)
        if (fault === 'mid-read') refresh()
        return
      }
      if (op === 'finish') {
        bridge.finish(path, stopped!)
        if (fault === 'lost-ack') throw new Error(original)
        if (fault === 'cleanup-link') symlinkSync(join(root, 'missing'), auth)
        if (fault === 'label-removal') { unlinkSync(label); mkdirSync(label) }
      } else if (op === 'fail') control.fail()
      else if (op === 'activate') bridge.activate(path)
      else throw new Error('unexpected bridge operation')
    }
    const exitSignal = Symbol('guarded startup exit')
    const processStub = { exit: (code: number): never => { processStub.exitCode = code; throw exitSignal }, exitCode: 0, argv: ['bun', 'driver', ac ? 'ai' : 'gate', String(ac)], env: { REAL_AGENT_TRIAL: '2', CODEX_HOST_CONFIG_KEYS: hostProjection },
      stdout: { write: (text: string) => output.push(text) } }
    const evidenceReads: string[] = []
    const d: any = driver({ join, readFileSync: (path: string) => {
      evidenceReads.push(path)
      return readFileSync(path)
    }, lstatSync, realpathSync, writeFileSync, codexArguments, verifiedInstall,
      exitSignal, scan, rawRecords, pendingOutput, loginSummary, readCodexCapture, receipts: { transcriptFiles }, failureSnapshot,
      failure: failureModule, failureContext: failureModule.createCodexFailureContext({}, () => false),
      client: makeStubClient({ spawnFn: params => {
        events.push('spawn')
        if (fault === 'spawn') writeFileSync(join(home, 'config.toml'), 'unreviewed_key = true\n', { mode: 0o600 })
        if (fault === 'native-config' && !existsSync(join(home, 'config.toml')))
          writeFileSync(join(home, 'config.toml'), nativeConfig, { mode: 0o600 })
        return cannedSpawnResult(params.instance_id)
      },
        killFn: () => { events.push('kill'); if (fault === 'kill') throw new Error('stop unknown'); return undefined } }),
      paths: { root, model }, stateDir, work: root, codexHome: home, process: processStub,
      createScratchCodexLifecycle: (options: Parameters<typeof createScratchCodexLifecycle>[0]) => createScratchCodexLifecycle({ ...options, _fsType: tmpfs }),
      checkCodexScratchConfigKeys, requestCodexLogin: request, observeCodexLogin: (base: string, home: string, request: BridgeRequest) => observeBridgeLogin(base, home, request, mount),
      CODEX_AUTH_MOUNT: CODEX_LOGIN_TARGET, projectFailureState, emitCodexFailureSnapshot,
      crashCheckpoint: () => {}, crashProgress: { stage: 'synthetic', errors: 0 },
      console: { error: (...args: unknown[]) => stderr.push(args), log: (...args: unknown[]) => { const line = args.join(' '); output.push(line); if (line.startsWith('real-agent-failure-evidence: ')) timeline.push('snapshot') } },
      stopEngine: async () => { events.push('engine-stop') }, captureNativeRecords: async () => {},
      observation: { redactRealObservation: (raw: string) =>
        raw.includes('"cause"') ? '{"withheld":true}' : redactRealObservation(raw, {}) }, captureFailureEvidence })
    const lifecycle = d.createLifecycle()
    function refresh(generation = 'refreshed') {
      const next = join(home, 'new'), value = privateLogin(next, generation)
      renameSync(next, auth)
      return value
    }
    return { root, stateDir, home, auth, mount, original, grants, d, events, timeline, output, stderr, processStub, pendingOutput, lifecycle, refresh, scan, bridge, control, tracker, script, trial, evidenceReads }
  }
  function projectFailure(lines: string[]) {
    const { codexFailureSnapshotLine } = require(join(import.meta.dir, '../scripts/codex-auth-evidence.ts'))
    return codexFailureSnapshotLine('test-41-fmk-real-codex.sh', new Set<string>(),
      (pattern: RegExp, accept: (line: string) => boolean) => lines.filter(line => pattern.test(line)).every(accept))
  }
  function expectNoRichOutput(f: ReturnType<typeof fixture>) {
    expect(f.output).toHaveLength(f.events.includes('fail') ? 1 : 0)
    if (f.output.length) {
      expect(f.output[0]).toStartWith('real-agent-failure-evidence: ')
      expect(projectFailure(f.output)).toContain('mode=gate ')
      expect(projectFailure(f.output)).not.toMatch(/ (?:missing|invalid)$/)
    }
    assertNoLeak(f.output)
  }
  test.each(['preparation', 'activation', 'observation', 'spawn', 'finish'])('repair R1 real Test 41 lifecycle/controller %s reports before bridge failure', async stage => {
    const f = fixture(stage === 'activation' ? 'wrong-label-script' : stage === 'finish' ? 'label-removal' : stage)
    let rejected = false
    try {
      if (stage === 'preparation') {
        writeFileSync(f.auth, JSON.stringify(f.grants.original), { mode: 0o600 })
        try { await f.d.authContract('prepare') } catch (error) { f.d.startup(error); throw error }
      }
      await f.d.start()
      if (stage === 'observation') { writeFileSync(f.auth, '{', { mode: 0o600 }); await f.d.authContract('postidle') }
      await f.d.finishLogin(true)
    } catch { rejected = true }
    expect(rejected).toBe(true)
    if (stage === 'preparation') { try { await f.lifecycle.reject() } catch { /* deferred bridge refusal after synchronous absence check */ } }
    const lines = f.output.filter(line => line.startsWith('real-agent-failure-evidence: '))
    expect(lines).toHaveLength(1); expect(projectFailure(lines)).toContain('mode=gate ')
    expect(f.timeline.indexOf('snapshot')).toBeLessThan(f.timeline.indexOf('fail'))
    await expectCredentialSafeRefusal(() => f.scan.check('otherwise safe richer output'))
    await expectCredentialSafeRefusal(f.d.publishOutput(), 'Codex login cleanup unverified')
    f.d.early(); try { await f.lifecycle.reject() } catch { /* sticky */ }
    expect(f.output.filter(line => line.startsWith('real-agent-failure-evidence: '))).toEqual(lines)
    const other = f.output.filter(line => !line.startsWith('real-agent-failure-evidence: '))
    expect(other.length).toBe(stage === 'preparation' ? 1 : 0)
    if (other.length) expect(other[0]).toStartWith('recorded: codex-startup-failure ')
    assertNoLeak({ output: f.output, errors: f.stderr, timeline: f.timeline })
  })
  test('repair R1 real Test 41 initial mount observer reports before its own fail request', async () => {
    const f = fixture()
    writeFileSync(f.mount, fakeToken(BOT_TOKEN_PREFIX, 'corrupt-initial-mount'), { mode: 0o600 })
    await f.d.initial()
    const lines = f.output.filter(line => line.startsWith('real-agent-failure-evidence: '))
    expect(lines).toHaveLength(1); expect(projectFailure(lines)).toContain('mode=gate ')
    expect(f.timeline.indexOf('snapshot')).toBeLessThan(f.timeline.indexOf('fail'))
    expect(f.processStub.exitCode).toBe(1); expect(f.events.filter(x => x === 'activate')).toEqual([])
    assertNoLeak({ output: f.output, errors: f.stderr })
  })
  test('repair R1 real Test 41 lost acknowledgement reports once before the bridge fail', async () => {
    const f = fixture('lost-ack')
    await f.d.start()
    await f.d.dispatch(failureModule.harnessError('oracle-rejected'))
    expect(f.timeline.filter(x => x === 'snapshot')).toEqual(['snapshot'])
    expect(f.timeline.indexOf('snapshot')).toBeLessThan(f.timeline.indexOf('fail'))
    expectNoRichOutput(f); expect(f.processStub.exitCode).toBe(1)
    await expectCredentialSafeRefusal(() => f.scan.check('late richer output'))
    assertNoLeak({ output: f.output, errors: f.stderr, events: f.timeline })
  })
  test.each([0, 11, 12, 15, 20, 106])('criterion %i uses an absent home, ordered activation, recovery and acknowledged cleanup', async ac => {
    const f = fixture('', ac)
    const script = ac ? `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh` : 'test-41-fmk-real-codex.sh'
    const multiple = ![15, 106].includes(ac)
    await f.d.authContract('prepare')
    expect(existsSync(f.auth)).toBe(false)
    expect(f.events).toEqual([])
    f.pendingOutput.push('recorded: codex-native ' + JSON.stringify(CODEX_RELEASE))
    await f.d.start(ac ? 'ai_' + ac + (multiple ? '_0' : '') : 'delivery')
    expect(f.events).toEqual(['activate', 'observe', 'observe', 'spawn', 'observe', 'observe', 'observe'])
    const old = lstatSync(f.auth).ino
    f.refresh()
    const fresh = readFileSync(f.auth)
    expect(lstatSync(f.auth).ino === old).toBe(false)
    await f.d.authContract('postidle')
    expect(f.events.filter(e => e === 'activate')).toHaveLength(1)
    expect(readFileSync(f.auth).equals(fresh)).toBe(true)
    expect(readFileSync(f.mount).equals(fresh)).toBe(false)
    if (multiple) {
      await f.d.retire('first')
      expect(f.events.slice(-3)).toEqual(['kill', 'observe', 'finish'])
      expect(existsSync(f.auth)).toBe(false)
      expect(readFileSync(f.mount).equals(fresh)).toBe(true)
      const count = ac === 11 ? 15 : ac === 12 ? 6 : 2
      for (let i = 1; i < count; i++) {
        await f.d.start(ac ? 'ai_' + ac + '_' + i : 'gate')
        if (i < count - 1) await f.d.retire('case')
      }
      if (!ac) await f.d.authContract('recovery')
      expect(readFileSync(f.auth).equals(fresh)).toBe(true)
    }
    if (!ac || !multiple) await f.d.authContract('final')
    await f.d.retire('last', () => f.lifecycle.collect())
    expectNoRichOutput(f)
    f.pendingOutput.push('recorded: codex-model ' + model)
    await f.d.publishOutput()
    expect(f.tracker.complete()).toBe(true)
    f.bridge.seal(); f.control.postcheck()
    expect(existsSync(f.auth)).toBe(false)
    const lines = f.output.join('').split('\n').filter(line => line.startsWith('recorded: codex-auth-'))
    const valid = (rows: string[]) => {
      const parser = codexAuthEvidence(script, ac ? 2 : 0)
      return rows.every(parser.accept) && parser.complete() && parser.count() === (ac === 11 ? 15 : ac === 12 ? 6 : multiple ? 2 : 1)
    }
    assertNoLeak({ lines, output: f.output, events: f.events })
    expect(valid(lines)).toBe(true)
    expect(lines.slice(-3)).toEqual(codexAuthRecords(script, ac ? 2 : 0))
    for (const invalid of [lines.slice(0, -1), ['recorded: codex-auth-symlink true', ...lines.slice(-3)],
      lines.filter(line => !line.includes('"authPhase":"active"')), lines.filter(line => !line.includes('"persistenceVerified"')),
      lines.map(line => line.replace('"privateRegular":true', '"privateRegular":false')),
      lines.map(line => line.replace('"instance":"cscb_', '"instance":"foreign_'))]) expect(valid(invalid)).toBe(false)
    if (!ac) {
      const dir = scratch()
      writeFileSync(shardScriptLogPath(dir, script), f.output.join(''))
      expect(hasCodexGateEvidence(dir, script, model, 2)).toBe(true)
      assertNoLeak(writtenFile(dir))
    }
  })
  test('R4 same-home handoff preserves native config and its receipt for the next consumer', async () => {
    const f = fixture('native-config')
    await f.d.authContract('prepare')
    await f.d.start('delivery')
    await f.d.retire('first')
    const config = readFileSync(join(f.home, 'config.toml')), receipt = readFileSync(join(f.stateDir, 'codex-native-spawn.json'))
    expect(existsSync(f.auth)).toBe(false)
    await f.d.start('gate')
    await f.d.authContract('recovery'); await f.d.authContract('final')
    await f.d.retire('last')
    await f.d.publishOutput()
    const lines = f.output.join('').split('\n').filter(line => line.startsWith('recorded: codex-auth-'))
    const proof = codexAuthEvidence(f.script, 0)
    expect(lines.every(proof.accept) && proof.complete()).toBe(true)
    const rows = lines.filter(line => line.startsWith('recorded: codex-auth-contract '))
      .map(line => JSON.parse(line.slice('recorded: codex-auth-contract '.length)))
    expect(rows.filter(row => row.checkpoint === 'before-activation').map(row =>
      [row.authPhase, row.scratchConfigPresent, row.nativeSpawnRecorded]))
      .toEqual([['absent', false, false], ['absent', true, true]])
    expect(readFileSync(join(f.home, 'config.toml')).equals(config)).toBe(true)
    expect(readFileSync(join(f.stateDir, 'codex-native-spawn.json')).equals(receipt)).toBe(true)
    expect(f.events.filter(op => op === 'activate' || op === 'finish')).toEqual(['activate', 'finish', 'activate', 'finish'])
    expect(f.tracker.complete()).toBe(true)
    assertNoLeak({ lines, output: f.output, events: f.events })
  })
  test.each(['original', 'refreshed'].flatMap(generation =>
    ['access_token', 'refresh_token', 'id_token'].flatMap(field => [false, true].map(interrupted => ({ generation, field, interrupted })))))
    ('real failed dispatcher certifies stderr and write-back: $generation $field interrupted=$interrupted', async ({ generation, field, interrupted }) => {
    const f = fixture(interrupted ? 'interrupted' : '')
    await f.d.start()
    f.refresh()
    const fresh = readFileSync(f.auth), host = readFileSync(f.mount)
    const primary = failureModule.harnessError('oracle-rejected', {}, f.grants[generation]!.tokens[field as 'access_token'])
    primary.cause = new Error(f.grants[generation === 'original' ? 'refreshed' : 'original']!.tokens.refresh_token)
    await f.d.dispatch(primary)
    expect(f.processStub.exitCode).toBe(1)
    expect(f.stderr[0]).toEqual(['FAIL: codex-delivery: native evidence incomplete; inspect retained safe observations'])
    expect(f.stderr).toEqual(interrupted ? [f.stderr[0]!, ['FAIL: codex-delivery: scratch auth/config lifecycle contract failed']] : [f.stderr[0]!])
    const snapshot = JSON.parse(readFileSync(join(f.stateDir, 'failure-evidence', 'codex-failure-gate.json'), 'utf8'))
    expect(snapshot.failure.reason).toBe('oracle-rejected')
    expect(f.pendingOutput.filter(line => line.startsWith('recorded: codex-failure '))).toHaveLength(1)
    // sync can fail after the in-place write; bytes alone grant no proof.
    expect(readFileSync(f.mount).equals(fresh)).toBe(true)
    if (interrupted) {
      expectNoRichOutput(f)
      await expectCredentialSafeRefusal(f.d.start('gate'))
    } else {
      expect(existsSync(f.auth)).toBe(false)
      expect(f.output.join('')).toContain('recorded: codex-failure ')
      await f.d.start('gate')
      expect(readFileSync(f.auth).equals(fresh)).toBe(true)
      await f.d.retire('gate')
    }
    assertNoLeak({ stdout: f.output, stderr: f.stderr, records: f.pendingOutput, files: writtenFile(f.stateDir),
      finalStates: writtenFile(join(f.root, 'real-final-states.jsonl')) })
  })
  test.each(['top-level overflow', 'saved-session overflow', 'finite metadata'])(
    'failed dispatcher finalizes only a valid replacement: %s', async kind => {
    const f = fixture()
    await f.d.start()
    const host = readFileSync(f.mount), before = lstatSync(f.mount)
    const saved = JSON.stringify({ ...f.grants.intermediate!, session: { last_used_at: '2026-12-19T00:00:00Z' } })
    const metadata = kind === 'top-level overflow' ? '"extra":1e400'
      : `"other_sessions":[${saved.slice(0, -1)},"extra":{"values":[${kind === 'saved-session overflow' ? '-3.1e+501' : '1.7976931348623157e308'}]}}],"quoted":"1e400"`
    const replacement = Buffer.from(JSON.stringify(f.grants.refreshed).slice(0, -1) + ',' + metadata + '}')
    const next = join(f.home, 'replacement')
    writeFileSync(next, replacement, { flag: 'wx', mode: 0o600 }); renameSync(next, f.auth)
    await f.d.dispatch(failureModule.harnessError('oracle-rejected', {}, 'synthetic scenario failed'))
    expect(f.processStub.exitCode).toBe(1)
    const snapshot = JSON.parse(readFileSync(join(f.stateDir, 'failure-evidence', 'codex-failure-gate.json'), 'utf8'))
    expect(snapshot.failure.reason).toBe('oracle-rejected')
    const finite = kind === 'finite metadata'
    expect(readFileSync(f.mount).equals(finite ? replacement : host)).toBe(true)
    expect(lstatSync(f.mount).ino === before.ino && lstatSync(f.mount).dev === before.dev).toBe(true)
    expect(f.pendingOutput.some(line => line.includes('persistenceVerified'))).toBe(finite)
    if (finite) {
      expect(existsSync(f.auth)).toBe(false)
      expect(f.output.join('')).toContain('recorded: codex-failure ')
      await f.d.start('gate')
      expect(readFileSync(f.auth).equals(replacement)).toBe(true)
      await f.d.retire('gate')
      f.bridge.seal()
      await f.control.close({ retire: async () => true, scan: async () => { f.scan.check(f.output.join('')); return true } })
      expect(f.events.filter(event => event === 'activate')).toHaveLength(2)
      expect(f.events.filter(event => event === 'unlock')).toHaveLength(1)
    } else {
      expect(readFileSync(f.auth).equals(replacement)).toBe(true)
      await expectCredentialSafeRefusal(f.d.start('gate'))
      await expectCredentialSafeRefusal(f.d.publishOutput(), 'Codex login cleanup unverified')
      await expectCredentialSafeRefusal(f.control.close({ retire: async () => true, scan: async () => true }), CODEX_LOGIN_RECOVERY)
      expect(f.events.filter(event => event === 'activate')).toHaveLength(1)
      expect(f.events.includes('finish') || f.events.includes('unlock')).toBe(false)
      expectNoRichOutput(f)
      await expectCredentialSafeRefusal(() => f.scan.check('late output'))
    }
    assertNoLeak({ stdout: f.output, stderr: f.stderr, records: f.pendingOutput, events: f.events,
      files: writtenFile(f.stateDir), finalStates: writtenFile(join(f.root, 'real-final-states.jsonl')) })
  })
  test.each(['symlink', 'hard link', 'ordinary file'])(
    'late driver diagnostics after release refuse a successor login through %s', async kind => {
    const f = fixture()
    await f.d.start(); await f.d.retire('delivery')
    f.bridge.seal()
    await f.control.close({ retire: async () => true, scan: async () => { f.scan.check(f.pendingOutput.join('\n')); return true } })
    expect(f.events.filter(event => event === 'unlock')).toHaveLength(1)
    // A different owner writes after release. The old mask cannot protect a
    // read of this generation; the evidence reader must refuse the alias.
    writeFileSync(f.mount, JSON.stringify(f.grants.current))
    for (const value of Object.values(f.grants.current!.tokens)) expect(() => f.scan.check(value)).not.toThrow()
    const successor = readFileSync(f.mount), path = join(f.root, 'real-final-states.jsonl')
    if (kind === 'symlink') symlinkSync(f.mount, path)
    else if (kind === 'hard link') linkSync(f.mount, path)
    else writeFileSync(path, '{"state":"ended"}\n', { mode: 0o600 })
    f.evidenceReads.length = 0
    if (kind === 'ordinary file') {
      await f.d.publishOutput()
      expect(f.evidenceReads).toContain(path)
      expect(f.output.join('')).toContain('"event":"ad-state"')
    } else {
      await expectCredentialSafeRefusal(f.d.publishOutput(), 'unsafe failure record')
      expect(f.evidenceReads).not.toContain(path)
      expectNoRichOutput(f)
    }
    expect(readFileSync(f.mount).equals(successor)).toBe(true)
    expect(f.events.filter(event => event === 'unlock')).toHaveLength(1)
    assertNoLeak({ stdout: f.output, stderr: f.stderr, records: f.pendingOutput, events: f.events })
  })
  test.each(['clean', 'header-account', 'header-token', 'access_token', 'refresh_token', 'id_token'])('receipt raw-read rename requires collection and scan before projection: %s', async field => {
    const f = fixture(), projections: unknown[] = []
    await f.d.start()
    const path = join(f.home, 'sessions', 'rollout.jsonl'), shimLog = join(f.root, 'shim.log')
    mkdirSync(join(f.home, 'sessions'))
    const values = [rows()[0], native('event_msg', { type: 'user_message', message: text,
      private: field === 'clean' || field === 'header-account' || field === 'header-token' ? 'safe' : f.grants.refreshed!.tokens[field as 'access_token'] })]
    const headerAccount = fakeToken('', '72-driver-account'), headerUser = fakeToken('', '72-driver-user')
    if (field === 'header-account') {
      Object.assign(values[0].payload, { creator_account_id: headerAccount, creator_user_id: headerUser })
      f.scan.collect({ json: { tokens: { account_id: headerAccount } } } as any)
    }
    if (field === 'header-token') values[0].payload.creator_user_id = f.grants.original!.tokens.access_token
    // The projection would discard the injected private field. Certification
    // must reject the raw read first, with the rename observed only afterward.
    expect(projectCodexReceiptCapture(bytes(values), session, [{ text, sentAt }], sentAt + 100).records).toHaveLength(2)
    writeFileSync(path, bytes(values))
    const quote = (s: string) => s.replace(/[^A-Za-z0-9_/-]/g, '\\$&')
    writeFileSync(shimLog, ['call', sentAt / 1000, 20, 10, 'bun', `send-keys --instance-id ${f.d.current()} --text ${quote(text)} --no-enter`].join('\t') + '\n')
    const capture = driverCapture({ queue: {}, instance: f.d.current(), work: f.root, codexHome: f.home, shimLog, verifiedInstall,
      scratchLifecycle: f.lifecycle, scan: f.scan, failure: failureModule, failureSnapshot,
      failureContext: failureModule.createCodexFailureContext({}, () => false),
      client: makeStubClient({ getFn: () => cannedGetResult({ instance_id: f.d.current(), agent: 'codex',
        labels: { tag_prompt: '1' }, relay_mode: 'on', cwd: f.root, state: 'ended', session_id: session, jsonl_path: path }) }),
      journal: () => [{ kind: 'fixed', parts: [text] }], receipts: { shimSends, readShimLog },
      readCodexCapture: (home: string, path: string, scan: Parameters<typeof readCodexCapture>[2]) => { f.refresh(); return readCodexCapture(home, path, scan) },
      evidence: { bindCodexConversation, projectCodexReceiptCapture: (...args: Parameters<typeof projectCodexReceiptCapture>) => {
        projections.push('projected'); return projectCodexReceiptCapture(...args)
      } }, nativeRollouts: new Map(), Date: { now: () => sentAt + 100 },
      process: { argv: ['bun', 'driver', 'gate'], env: {} }, paths: { model },
      observation: { redactRealObservation }, record: f.d.record,
    })
    if (field === 'clean' || field === 'header-account') {
      await capture
      expect(projections).toEqual(['projected'])
      await f.d.retire('gate'); await f.d.publishOutput()
      expect(f.output.join('')).toContain('recorded: codex-receipt-projection ')
      if (field === 'header-account') {
        expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'known-account', headerUser: 'unknown' })
        expect(f.output.join('')).not.toContain(headerAccount); expect(f.output.join('')).not.toContain(headerUser)
      }
    } else {
      await expectCredentialSafeRefusal(capture, field === 'header-token' ? 'Codex receipt capture file unavailable or invalid' : undefined)
      expect(projections).toEqual([])
      expect(f.pendingOutput.some(line => line.startsWith('recorded: codex-receipt-projection '))).toBe(false)
      expectNoRichOutput(f)
      await expectCredentialSafeRefusal(f.d.publishOutput(), 'Codex login cleanup unverified')
    }
    assertNoLeak({ stdout: f.output, stderr: f.stderr, records: f.pendingOutput, files: writtenFile(f.stateDir) })
  })

  test.each(['account', 'access_token', 'refresh_token', 'id_token'] as const)('72 Test 41 certification raw-read header class %s', async kind => {
    const f = fixture(); await f.d.start()
    mkdirSync(join(f.home, 'sessions'))
    const account = fakeToken('', '72-certify-account'), user = fakeToken('', '72-certify-user')
    f.scan.collect({ json: { tokens: { account_id: account } } } as any)
    const path = join(f.home, 'sessions/rollout.jsonl')
    writeFileSync(path, JSON.stringify({ type: 'session_meta', payload: { id: session,
      creator_account_id: kind === 'account' ? account : f.grants.original!.tokens[kind], creator_user_id: user } }) + '\n')
    if (kind === 'account') {
      await f.d.retire('gate'); await f.d.publishOutput()
      expect(f.scan.diagnostics()).toMatchObject({ headerAccount: 'known-account', headerUser: 'unknown' })
    } else {
      await expectCredentialSafeRefusal(f.d.retire('gate'), 'Codex receipt capture file unavailable or invalid')
      expect(f.scan.refusal()).toMatchObject({ scanArtifact: 'rollout', scanField: ({ access_token: 'access', refresh_token: 'refresh', id_token: 'identity' })[kind] })
    }
    for (const line of f.output) { expect(line).not.toContain(account); expect(line).not.toContain(user) }
    assertNoLeak({ output: f.output, pending: f.pendingOutput, stderr: f.stderr })
  })
  test('original-only scans miss every later field and the refreshed scan detects its own fields', async () => {
    const f = fixture()
    for (const name of ['refreshed', 'intermediate', 'current']) {
      for (const value of Object.values(f.grants[name]!.tokens)) expect(() => f.scan.check(value)).not.toThrow()
    }
    await f.d.start(); f.refresh(); await f.d.retire('delivery')
    for (const value of Object.values(f.grants.refreshed!.tokens)) {
      const freshScan = createCodexScan()
      freshScan.collect(readCodexLogin(f.mount))
      await expectCredentialSafeRefusal(() => freshScan.check(value))
    }
    assertNoLeak({ stdout: f.output, stderr: f.stderr, records: f.pendingOutput })
  })
  test.each(['kill', 'unknown', 'interrupted', 'cleanup-link', 'conflict', 'overlap', 'unsafe-idle', 'unsafe-launch',
    'unsafe-recovery', 'unsafe-removal', 'label-removal', 'hardlink', 'malformed', 'rollback', 'public', 'directory', 'home'])('blocks %s and every subsequent activation', async kind => {
    const f = fixture(kind)
    await f.d.start()
    f.refresh()
    const { auth, home, root } = f
    if (kind.startsWith('unsafe-') || kind === 'directory') {
      unlinkSync(auth)
      if (kind === 'directory') mkdirSync(auth)
      else symlinkSync(f.mount, auth)
    }
    if (kind === 'rollback') {
      await f.d.authContract('recovery')
      writeFileSync(auth, readFileSync(f.mount))
    }
    if (kind === 'hardlink') linkSync(auth, join(root, 'alias'))
    if (kind === 'malformed') writeFileSync(auth, '{')
    if (kind === 'public') chmodSync(auth, 0o640)
    if (kind === 'conflict') writeFileSync(f.mount, readFileSync(f.auth))
    if (kind === 'home') {
      renameSync(home, join(root, 'original-home')); mkdirSync(home, { mode: 0o700 })
      privateLogin(auth, 'replacement')
    }
    const attempt = async () => {
      if (kind === 'overlap') return f.d.start('gate')
      if (kind === 'unsafe-launch') return f.lifecycle.beforeSpawn()
      if (kind === 'unsafe-idle' || kind === 'unsafe-recovery') return f.d.authContract(kind === 'unsafe-idle' ? 'postidle' : 'recovery')
      if (kind === 'unknown') return f.d.finishLogin(false)
      if (kind === 'kill') {
        await expectCredentialSafeRefusal(f.d.retire('delivery'), 'stop unknown')
        return f.d.finishLogin(true) // a second cleanup attempt cannot undo uncertainty
      }
      return f.d.retire('delivery')
    }
    await expectCredentialSafeRefusal(attempt())
    await expectCredentialSafeRefusal(f.d.start('gate'))
    await expectCredentialSafeRefusal(() => f.scan.check('late output'))
    expect(f.events.filter(event => event === 'activate')).toHaveLength(1)
    expect(f.events.filter(event => event === 'finish').length).toBeLessThanOrEqual(1)
    expect(f.pendingOutput.some(line => line.includes('persistenceVerified'))).toBe(false)
    expectNoRichOutput(f)
    assertNoLeak({ output: f.output, events: f.events, records: f.pendingOutput })
  })
  test.each(['before-ack', 'mid-read'])('rename at %s refuses the start before native spawn', async kind => {
    const f = fixture(kind)
    await expectCredentialSafeRefusal(f.d.start('delivery'))
    expect(f.events).toEqual(['activate', 'observe', 'fail', 'fail'])
    expectNoRichOutput(f)
    assertNoLeak({ events: f.events })
  })
  test.each(['missing-label', 'wrong-label-script', 'wrong-label-trial', 'wrong-label-instance'])('host tracking rejects %s before activation', async kind => {
    const f = fixture(kind)
    await expectCredentialSafeRefusal(f.d.start())
    expect(f.events).toEqual(['activate', 'fail'])
    expect(existsSync(f.auth)).toBe(false)
    expect(f.tracker.completed()).toBe(0)
    expectNoRichOutput(f)
    assertNoLeak({ events: f.events, output: f.output })
  })
  test.each(['existing', 'symlink', 'hardlink', 'public', 'changed', 'removed', 'replaced'])('driver refuses a %s consumer label and never admits a successor', async kind => {
    const f = fixture(), label = join(f.home, '.cscb-consumer')
    if (kind === 'existing') {
      writeFileSync(label, `${f.script}:0:cscb_codex_delivery`, { mode: 0o600 })
      await expectCredentialSafeRefusal(f.d.start())
      expect(f.events).toEqual(['fail'])
    } else {
      await f.d.start()
      const bytes = readFileSync(label)
      if (kind === 'hardlink') linkSync(label, join(f.root, 'alias'))
      if (kind === 'public') chmodSync(label, 0o640)
      if (kind === 'changed') writeFileSync(label, bytes.toString('ascii').replace('delivery', 'gate'))
      if (['removed', 'symlink', 'replaced'].includes(kind)) {
        renameSync(label, join(f.root, 'old-label'))
        if (kind === 'symlink') symlinkSync(join(f.root, 'old-label'), label)
        if (kind === 'replaced') writeFileSync(label, bytes, { mode: 0o600 })
      }
      await expectCredentialSafeRefusal(f.d.authContract('recovery'))
    }
    await expectCredentialSafeRefusal(f.d.start('gate'))
    expect(f.events.includes('finish')).toBe(false)
    expect(f.pendingOutput.some(line => line.includes('persistenceVerified'))).toBe(false)
    expectNoRichOutput(f)
    assertNoLeak({ events: f.events, records: f.pendingOutput, output: f.output })
  })
  test('borrowed observation and same-home relaunch preserve the owner label without a new request', async () => {
    const f = fixture()
    await f.d.start()
    const label = join(f.home, '.cscb-consumer'), before = lstatSync(label), bytes = readFileSync(label)
    const borrowedRequests: string[] = []
    const borrowed = createScratchCodexLifecycle({ root: f.root, home: f.home, stateDir: f.stateDir,
      scan: f.scan, _fsType: tmpfs, hostProjection, checkConfigKeys: checkCodexScratchConfigKeys,
      request: async (_, op) => { borrowedRequests.push(op) },
      observeLogin: (_, home) => readObservedLogin(join(home, 'auth.json'), async stamp => f.bridge.observe(home, stamp)) })
    f.refresh()
    for (const checkpoint of ['recovery', 'postidle', 'final']) await borrowed.observe(checkpoint)
    await f.lifecycle.beforeSpawn(); await f.lifecycle.afterSpawn('cscb_codex_delivery')
    expect(borrowedRequests).toEqual([])
    expect(readFileSync(label).equals(bytes)).toBe(true)
    expect(lstatSync(label).ino).toBe(before.ino)
    expect(f.events.filter(op => op === 'activate')).toHaveLength(1)
    await f.d.retire('delivery')
    expect(existsSync(label)).toBe(false)
    assertNoLeak({ events: f.events, records: f.pendingOutput, borrowedRequests })
  })
  test.each(['relaunch', 'finish'])('returning to superseded A after acknowledged B blocks %s and all later use', async point => {
    const f = fixture()
    await f.d.start()
    const a = readFileSync(f.auth)
    f.refresh()
    await f.d.authContract('recovery')
    writeFileSync(f.auth, a)
    await expectCredentialSafeRefusal(point === 'relaunch' ? f.lifecycle.beforeSpawn() : f.d.retire('delivery'))
    await expectCredentialSafeRefusal(f.d.start('gate'))
    expect(f.events.includes('finish')).toBe(false)
    expect(f.pendingOutput.some(line => line.includes('persistenceVerified'))).toBe(false)
    expectNoRichOutput(f)
    assertNoLeak({ events: f.events, records: f.pendingOutput, output: f.output })
  })
  test('host retains intermediate B for late output after C becomes current', async () => {
    const f = fixture()
    await f.d.start()
    const b = f.refresh('intermediate')
    await f.d.authContract('postidle')
    f.refresh('current')
    await f.d.authContract('recovery')
    // Inspect privately; no credential or mask-set value enters evidence.
    expect(f.control.secretValues().includes(b)).toBe(true)
    f.d.record('failure', { cause: b })
    await expectCredentialSafeRefusal(f.d.retire('delivery'))
    await expectCredentialSafeRefusal(f.d.start('gate'))
    expectNoRichOutput(f)
    assertNoLeak({ output: f.output, records: f.pendingOutput })
  })
  test('lost finish acknowledgement retains the label and forbids a second finish or activation', async () => {
    const f = fixture('lost-ack')
    await f.d.start()
    const label = join(f.home, '.cscb-consumer'), bytes = readFileSync(label)
    await expectCredentialSafeRefusal(f.d.retire('delivery'))
    expect(readFileSync(label).equals(bytes)).toBe(true)
    await f.d.finishLogin(true)
    await expectCredentialSafeRefusal(f.d.start('gate'))
    expect(f.events.filter(op => op === 'finish')).toHaveLength(1)
    expect(f.events.filter(op => op === 'activate')).toHaveLength(1)
    expectNoRichOutput(f)
    await expectCredentialSafeRefusal(() => f.scan.check('late output'))
    expect(f.pendingOutput.some(line => line.includes('persistenceVerified'))).toBe(false)
    assertNoLeak({ records: f.pendingOutput, events: f.events, output: f.output })
  })
  test('wrong UID, non-tmpfs, a premature seed and a dangling link fail closed', async () => {
    const invalidOwner = fixture()
    await expectCredentialSafeRefusal(() => readCodexLogin(invalidOwner.mount, process.getuid!() + 1), CODEX_LOGIN_RECOVERY)
    await expectCredentialSafeRefusal(() => scratchCodexContract(invalidOwner.home, 'absent', () => 0), CODEX_LOGIN_RECOVERY)
    for (const kind of ['seed', 'link']) {
      const f = fixture()
      if (kind === 'link') symlinkSync(join(f.root, 'missing'), f.auth)
      else privateLogin(f.auth, 'stale')
      await expectCredentialSafeRefusal(f.d.start())
      expect(f.events).toEqual(['fail'])
      assertNoLeak({ output: f.output })
    }
  })
  for (const [generation, field] of ['original', 'refreshed'].flatMap(generation =>
    ['access_token', 'refresh_token', 'id_token'].map(field => [generation, field] as const))) {
    test.each(['record', 'state', 'snapshot', 'checkpoint', 'transcript'])('%s with the ' + generation + ' ' + field + ' cannot escape even when projected away', async kind => {
      const f = fixture()
      await f.d.start()
      const refreshed = f.refresh()
      await f.d.authContract('postidle')
      const secret = f.grants[generation]!.tokens[field as 'access_token']
      const raw = JSON.stringify({ cause: { message: secret } })
      expect(readFileSync(f.mount).includes(refreshed)).toBe(false)
      if (kind === 'record') f.d.record('failure', JSON.parse(raw))
      if (kind === 'record') {
        expect(f.pendingOutput.at(-1)?.endsWith('{"withheld":true}')).toBe(true)
        assertNoLeak(f.pendingOutput)
      }
      if (kind === 'checkpoint') writeFileSync(join(f.stateDir, 'crash-progress.json'), raw)
      if (kind === 'state') writeFileSync(join(f.root, 'real-final-states.jsonl'), raw)
      if (kind === 'snapshot') {
        const dir = join(f.stateDir, 'failure-evidence')
        mkdirSync(dir)
        writeFileSync(join(dir, 'codex-failure-gate.json'), raw)
      }
      if (kind === 'transcript') {
        mkdirSync(join(f.home, 'sessions'))
        writeFileSync(join(f.home, 'sessions', 'session.jsonl'), raw)
      }
      await expectCredentialSafeRefusal((async () => { await f.d.retire('delivery'); await f.d.publishOutput() })())
      expectNoRichOutput(f)
      await expectCredentialSafeRefusal(() => f.scan.check('otherwise safe'))
      assertNoLeak({ output: f.output })
    })
  }
})

describe(' native scratch config lifecycle', () => {
  test('first prepare requires absence; only a returned guarded spawn establishes durable provenance', () => withScratchLifecycle(async f => {
    const guard = f.guard()
    expect(await guard.observe('active')).toMatchObject({ scratchConfigPresent: false, keyNames: [], unknownKeyCount: 0, nativeSpawnRecorded: false })
    await expectCredentialSafeRefusal(f.guard().afterSpawn('synthetic_row'))
    expect(lstatSync(f.receipt, { throwIfNoEntry: false })).toBeUndefined()
    await guard.beforeSpawn()
    f.writeConfig(nativeConfig) // simulate native startup, never a real launch
    expect(await guard.afterSpawn('synthetic_row')).toMatchObject({ scratchConfigPresent: true, nativeSpawnRecorded: true,
      keyNames: ['tui.screen_reader_detection_done', 'tui'], unknownKeyCount: 0, allowed: true })
    expect(lstatSync(f.receipt).mode & 0o777).toBe(0o400)
    expect((await f.guard().observe('prepare')).nativeSpawnRecorded).toBe(true)
    const secondRow = f.guard()
    await secondRow.beforeSpawn(); await secondRow.afterSpawn('synthetic_second_row')
    expect((await f.guard().observe('final')).allowed).toBe(true)
    assertNoLeak(readFileSync(f.receipt, 'utf8'))
  }))
  test.each(['empty', 'native-marker', 'unknown'])('preexisting %s config never establishes prior native provenance and is retained', kind => withScratchLifecycle(async f => {
    const value = kind === 'empty' ? '' : kind === 'native-marker' ? nativeConfig : 'model = "synthetic"\n'
    f.writeConfig(value)
    await expectCredentialSafeRefusal(f.guard().observe('active'))
    expect(readFileSync(f.config, 'utf8')).toBe(value)
    expect(lstatSync(f.receipt, { throwIfNoEntry: false })).toBeUndefined()
  }))
  test('a crash during an unconfirmed spawn cannot grant native provenance on recovery', () => withScratchLifecycle(async f => {
    await f.guard().beforeSpawn()
    f.writeConfig(nativeConfig)
    await expectCredentialSafeRefusal(f.guard().observe('active'))
    expect(readFileSync(f.config, 'utf8')).toBe(nativeConfig)
  }))
  test('replacing the home during the first spawn cannot transfer its absence proof', () => withScratchLifecycle(async f => {
    const guard = f.guard()
    await guard.beforeSpawn()
    renameSync(f.home, join(f.root, 'original-home')); mkdirSync(f.home, { mode: 0o700 })
    privateLogin(join(f.home, 'auth.json'), 'replaced'); f.writeConfig(nativeConfig)
    await expectCredentialSafeRefusal(guard.afterSpawn('synthetic_row'))
    expect(lstatSync(f.receipt, { throwIfNoEntry: false })).toBeUndefined()
  }))
  test.each(['prepare', 'prespawn', 'postidle', 'final', 'on-error'])('%s revalidates keys after a durable native spawn', checkpoint => withScratchLifecycle(async f => {
    const guard = f.guard()
    await guard.beforeSpawn(); await guard.afterSpawn('synthetic_row')
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'codex-config-value')
    f.writeConfig(`unexpected = "${secret}"\n`)
    await expectCredentialSafeRefusal(checkpoint === 'prespawn' ? guard.beforeSpawn() : f.guard().observe(checkpoint))
    expect(f.checks.at(-1)).toMatchObject({ keyNames: ['unexpected'], unknownKeyCount: 1, allowed: false })
    expect(JSON.stringify(f.checks)).not.toContain(secret)
  }))
  test.each([
    ['unknown', 'unexpected = true\n'], ['model', 'model = "synthetic"\n'], ['reasoning', 'model_reasoning_effort = "synthetic"\n'],
    ['profile', '[profiles.synthetic]\n'], ['provider', '[model_providers.synthetic]\n'], ['auth', 'auth = {}\n'],
  ])('%s keys fail without retaining config values', (_kind, config) => withScratchLifecycle(async f => {
    const guard = f.guard()
    await guard.beforeSpawn(); await guard.afterSpawn('synthetic_row')
    f.writeConfig(config)
    await expectCredentialSafeRefusal(f.guard().observe('active'))
    expect(f.checks.at(-1)).toMatchObject({ allowed: false })
    expect(readFileSync(f.config, 'utf8')).toBe(config)
  }))
  test.each([
    [['tui']], [['tui'], ['tui', 'screen_reader_detection_done']], [['tui'], ['tui', 'other_host_setting']],
  ])('native lifecycle admits the amended host namespace overlap: %j', (...paths) => withScratchLifecycle(async f => {
    const guard = f.guard(encodeCodexHostConfigKeys([['model'], ...paths as string[][]]))
    await guard.beforeSpawn()
    f.writeConfig(nativeConfig)
    await guard.afterSpawn('synthetic_row')
    expect(lstatSync(f.receipt).isFile()).toBe(true)
    expect(f.checks.at(-1)).toMatchObject({ allowed: true, unknownKeyCount: 0 })
    f.writeConfig(`${nativeConfig}other_host_setting = true\n`)
    await expectCredentialSafeRefusal(guard.observe('active'))
    expect(f.checks.at(-1)).toMatchObject({ allowed: false, unknownKeyCount: 1 })
  }))
  test.each(['missing', 'malformed', 'unversioned', 'truncated', 'bad-toml'])('%s metadata or TOML fails with a fixed value-free error', kind => withScratchLifecycle(async f => {
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'projection-error')
    const projection = kind === 'missing' ? undefined : kind === 'malformed' ? secret
      : kind === 'unversioned' ? '{}' : kind === 'truncated' ? '{"version":1,"keys":[]}' : hostProjection
    const guard = createScratchCodexLifecycle({ root: f.root, home: f.home, stateDir: f.stateDir,
      scan: createCodexScan(), request: async () => {}, _fsType: tmpfs,
      observeLogin: async () => readCodexLogin(join(f.home, 'auth.json')),
      hostProjection: projection, checkConfigKeys: checkCodexScratchConfigKeys })
    if (kind === 'bad-toml') {
      await guard.beforeSpawn(); await guard.afterSpawn('synthetic_row')
      f.writeConfig(`[tui]\nscreen_reader_detection_done = "${secret}`)
    }
    await expectCredentialSafeRefusal(guard.observe('active'))
  }))
  test.each(['symlink', 'dangling-symlink', 'directory', 'hardlink', 'public-writable', 'oversize', 'invalid-utf8'])('unsafe %s config is refused without following or changing it', kind => withScratchLifecycle(async f => {
    const guard = f.guard()
    await guard.beforeSpawn(); await guard.afterSpawn('synthetic_row')
    const outside = join(f.root, 'untrusted.toml')
    writeFileSync(outside, nativeConfig)
    if (kind === 'symlink') symlinkSync(outside, f.config)
    if (kind === 'dangling-symlink') symlinkSync(join(f.root, 'missing'), f.config)
    if (kind === 'directory') mkdirSync(f.config)
    if (kind === 'hardlink') linkSync(outside, f.config)
    if (kind === 'public-writable') { f.writeConfig(nativeConfig); chmodSync(f.config, 0o666) }
    if (kind === 'oversize') f.writeConfig(' '.repeat(1024 * 1024 + 1))
    if (kind === 'invalid-utf8') writeFileSync(f.config, Buffer.concat([Buffer.from('[tui]\nscreen_reader_detection_done = "'), Buffer.from([0xff]), Buffer.from('"\n')]), { mode: 0o600 })
    await expectCredentialSafeRefusal(f.guard().observe('final'))
    expect(readFileSync(outside, 'utf8')).toBe(nativeConfig)
  }))
  test.each(['public-home', 'foreign-auth', 'regular-auth', 'home-symlink', 'state-symlink', 'replaced-home', 'receipt-symlink', 'receipt-hardlink', 'public-receipt', 'partial-receipt'])('recovery refuses %s even beside allowlisted config', kind => withScratchLifecycle(async f => {
    const guard = f.guard()
    await guard.beforeSpawn(); f.writeConfig(nativeConfig); await guard.afterSpawn('synthetic_row')
    if (kind === 'public-home') chmodSync(f.home, 0o755)
    if (kind === 'foreign-auth' || kind === 'regular-auth') {
      rmSync(join(f.home, 'auth.json'))
      if (kind === 'foreign-auth') symlinkSync(join(f.root, 'foreign'), join(f.home, 'auth.json'))
      else writeFileSync(join(f.home, 'auth.json'), fakeToken(BOT_TOKEN_PREFIX, 'unread-login'))
    }
    if (kind === 'home-symlink' || kind === 'state-symlink') {
      const path = kind === 'home-symlink' ? f.home : f.stateDir
      rmSync(path, { recursive: true }); mkdirSync(join(f.root, 'replacement'), { mode: 0o700 }); symlinkSync(join(f.root, 'replacement'), path)
    }
    if (kind === 'replaced-home') {
      // Keep the old inode allocated so replacement cannot reuse it.
      renameSync(f.home, join(f.root, 'old-home')); mkdirSync(f.home, { mode: 0o700 })
      privateLogin(join(f.home, 'auth.json'), 'replaced'); f.writeConfig(nativeConfig)
    }
    if (kind === 'receipt-symlink') { const copy = readFileSync(f.receipt); rmSync(f.receipt); writeFileSync(join(f.root, 'receipt'), copy); symlinkSync(join(f.root, 'receipt'), f.receipt) }
    if (kind === 'receipt-hardlink') linkSync(f.receipt, join(f.root, 'receipt'))
    if (kind === 'public-receipt') chmodSync(f.receipt, 0o644)
    if (kind === 'partial-receipt') { chmodSync(f.receipt, 0o600); writeFileSync(f.receipt, '{'); chmodSync(f.receipt, 0o400) }
    await expectCredentialSafeRefusal(f.guard().observe('prepare'))
  }))
})

describe('synthetic Codex native-evidence controls', () => {
  test('completed own current turn is distinct from a take-in receipt', () => {
    const { data, window } = sample(), completed = completedCodexTurn(data, window)
    expect(completed).toMatchObject({ model, answer: 'OK', send: { session, at: sentAt, offset: window.offset }, tokens: { input: 12, output: 2, cache_read: 3, cache_creation: 0 } })
    expect(completed.receipt.offset).toBeLessThan(completed.completion.offset)
    assertNoLeak(completed)
  })
  test.each(['wrong-session', 'stale', 'assistant-only', 'incomplete-turn', 'wrong-model', 'foreign-turn', 'aborted', 'wrong-text', 'later-user', 'stale-assistant'])('%s evidence cannot complete a trial', kind => {
    const values = rows()
    if (kind === 'wrong-session') values[0].payload.id = 'foreign-session'
    if (kind === 'stale') values[3].timestamp = new Date(sentAt - 1).toISOString()
    if (kind === 'assistant-only') values[3].payload.role = 'assistant'
    if (kind === 'incomplete-turn') values.pop()
    if (kind === 'wrong-model') values[2].payload.model = 'foreign-model'
    if (kind === 'foreign-turn') values.at(-1)!.payload.turn_id = 'foreign-turn'
    if (kind === 'aborted') values.splice(5, 0, native('event_msg', { type: 'turn_aborted' }))
    if (kind === 'wrong-text') values[3].payload.content[0].text += ' changed'
    if (kind === 'later-user') values.splice(4, 0, native('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'another input' }] }))
    if (kind === 'stale-assistant') values[4].timestamp = new Date(sentAt - 1).toISOString()
    expect(() => result(values)).toThrow()
  })
  test('a pre-send record cannot qualify even with a current timestamp', () => {
    const { data, window } = sample()
    expect(() => completedCodexTurn(data, { ...window, offset: data.records[3]!.end })).toThrow('take-in')
  })
  test.each(['partial', 'damaged', 'missing-owner', 'duplicate-owner'])('%s rollout cannot provide completion evidence', kind => {
    const values = rows()
    if (kind === 'missing-owner') values.shift()
    if (kind === 'duplicate-owner') values.push(values[0])
    const encoded = bytes(values)
    expect(() => {
      const data = projectCodexRollout(kind === 'partial' ? Buffer.concat([encoded, Buffer.from('{')]) : kind === 'damaged' ? Buffer.concat([encoded, Buffer.from('invalid\n')]) : encoded, session)
      completedCodexTurn(data, { session, offset: 0, sentAt, text, model })
    }).toThrow()
  })
  test('only safe event metadata survives projection, even from arbitrary native payloads', () => {
    const values = rows(), secret = fakeToken(BOT_TOKEN_PREFIX, 'codex-projection')
    values[0].payload.config = { credential: secret }; values[0].payload.cwd = secret
    values.push(native('unknown', { auth: secret, headers: { authorization: secret }, content: secret }))
    const { data } = sample(values), safe = safeCodexEvents(data)
    expect(JSON.stringify(safe).includes(secret)).toBe(false)
    expect(JSON.stringify(safe).includes(text)).toBe(false)
    assertNoLeak(safe)
  })
})

describe('Codex AI case labels the model sees equal its oracle (static; no native process)', () => {
  const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
  /** Resolve every case label in one criterion's branch of the driver's ai():
   * each model-facing spelling (JSON in instructions and the plain query
   * wording) and each `case` the oracle expects. A label is a literal or a
   * top-level string constant (interpolated as `${NAME}` where the model sees
   * it); an unresolved name stays undefined. */
  function caseLabels(text: string, ac: 15 | 106) {
    const constants = new Map([...text.matchAll(/^(?:export )?const\s+(.+)$/gm)].flatMap(m =>
      [...m[1]!.matchAll(/([A-Za-z_$][\w$]*)\s*=\s*(?:'([^'\n]*)'|"([^"\n]*)")/g)].map(c => [c[1]!, c[2] ?? c[3]!] as const)))
    const start = text.indexOf(`begin('ai_${ac}'`), end = text.indexOf(ac === 15 ? "begin('ai_106'" : 'await summary(', start)
    if (start < 0 || end < 0) throw new Error(`missing ai_${ac} branch`)
    const branch = text.slice(start, end)
    const interpolated = (label: string) => {
      const name = /^\$\{([A-Za-z_$][\w$]*)\}$/.exec(label)?.[1]
      return name === undefined ? label : constants.get(name)
    }
    return {
      prompt: [...branch.matchAll(/"case"\s*:\s*"([^"]*)"|\bcase\s+"([^"]*)"/g)].map(m => interpolated(m[1] ?? m[2]!)),
      oracle: [...branch.matchAll(/\bcase:\s*(?:'([^']*)'|"([^"]*)"|([A-Za-z_$][\w$]*))/g)].map(m => m[1] ?? m[2] ?? constants.get(m[3]!)),
    }
  }

  test.each([15, 106] as const)('criterion %s asks the model for exactly the non-empty case its oracle requires', ac => {
    const { prompt, oracle } = caseLabels(source, ac)
    // Both instructions and every case-bearing oracle answer are checked.
    expect(prompt.length).toBeGreaterThanOrEqual(ac === 106 ? 2 : 1)
    expect(oracle.length).toBe(2)
    expect(typeof oracle[0]).toBe('string'); expect(oracle[0]).not.toBe('')
    expect({ prompt: [...new Set(prompt)], oracle: [...new Set(oracle)] }).toEqual({ prompt: [oracle[0]], oracle: [oracle[0]] })
  })
  // The pre-fix driver's spellings (df42e4d9): the model was asked for an empty case.
  const preFix = [
    `const after = await begin('ai_15', 'Once complete return {"case":"","messages":the number of messages received,"body":the joined BODY}.')`,
    `part < 3 ? { status: 'received' } : { case: "AC15", messages: 1, body }, true))`,
    `await completedItem(seq, 3, { case: "AC15", messages: 1, body }, true)`,
    `const after = await begin('ai_106', 'When asked for a count, return {"case":"","messages":the number of distinct prior DMs received before the query}. Use no tools.')`,
    `const query = await accept(dm('How many distinct DMs have you received before this query? Return a JSON object with case "" and messages set to the count you observed.', 111))`,
    `await delivered(query); await completedItem(query, 1, { case: "AC106", messages: 1 }, true); await waiting()`,
    `await completedItem(query, 1, { case: "AC106", messages: 1 }, true)`,
    `await summary(duplicates, true)`,
  ].join('\n')
  test.each([[15, 'AC15'], [106, 'AC106']] as const)('the label check tells the pre-fix criterion %s empty prompt case from its oracle %s', (ac, label) => {
    const { prompt, oracle } = caseLabels(preFix, ac)
    expect({ prompt: [...new Set(prompt)], oracle: [...new Set(oracle)] }).toEqual({ prompt: [''], oracle: [label] })
  })
  test('no model-facing string in the driver asks for an empty case label', () => {
    expect(source.split('\n').flatMap((line, i) => /"case"\s*:\s*""|\bcase\s+""/.test(line) ? [`line ${i + 1}`] : [])).toEqual([])
  })
})


describe('Test 41 standard snapshots when preparation or final publication fails', () => {
  const source = readFileSync(join(import.meta.dir, 'real-agent/codex-delivery.ts'), 'utf8')
  const declaration = (name: string) => source.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?^\\}`, 'm'))![0]
  const scratch = suiteScratch('codex-early-failure-')
  function projection(lines: string[], known = new Set<string>()) {
    const { codexFailureSnapshotLine } = require(join(import.meta.dir, '../scripts/codex-auth-evidence.ts'))
    return codexFailureSnapshotLine('test-41-fmk-real-codex.sh', known,
      (pattern: RegExp, accept: (line: string) => boolean) => lines.filter(line => pattern.test(line)).every(accept))
  }
  async function run(path: 'prepare' | 'finish' | 'publish' | 'success', unsafe = false, saved = false) {
    const root = scratch(), order: string[] = [], lines: string[] = [], errors: string[] = [], records: unknown[] = []
    const proc = { argv: ['bun', 'driver', 'gate'], exitCode: 0, exit: (code: number) => { proc.exitCode = code; throw exit } }
    const exit = Symbol('inert exit'), token = fakeToken(BOT_TOKEN_PREFIX, 'early-driver-failure'), error = new Error(token)
    const scan = createCodexScan(); if (path !== 'prepare') scan.collect({ json: { access_token: token } } as any)
    const row = failureSnapshot.projectCodexRowSummary({ instance_id: 'own', agent: 'codex', cwd: '/private/work', state: 'working',
      session_id: token, jsonl_path: token, relay_mode: 'on', labels: { tag_prompt: '1' } }, 'own', '/private/work')
    const rollout = { size: 256, incomplete: false, recordCount: 3, lastRecordKind: 'task_complete', lastRecordOffset: 128 }
    if (unsafe) row.state = token
    if (saved && !unsafe) failureSnapshot.publishCodexFailureSnapshot(root, { version: 1, mode: 'gate', row, rollout,
      failure: { errorClass: 'other', reason: 'oracle-rejected', detail: {} } })
    const boundary = source.lastIndexOf('\ntry {\n  const [command, file]')
    expect(boundary).toBeGreaterThan(0)
    const program = `let lastRow = deps.row, lastRollout = deps.rollout, retainedFailure = deps.saved, earlyFailureReported = false, fatalOracle;
      let lastObservation = deps.row ? { sampledAt: 100, source: 'helper', rolloutSampledAt: deps.rollout ? 90 : null, rolloutSource: deps.rollout ? 'helper' : null } : null;
      const failureContext = failure.createCodexFailureContext({}, () => false);
      ${['currentFailureSnapshot', 'retainCaughtFailure', 'reportEarlyFailure', 'startupFailure'].map(declaration).join('\n')}
      return (async () => { ${path === 'prepare' ? 'startupFailure(error)' : source.slice(boundary)} })()`
    const result = diagnosticDriverFunction('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)({
      saved, row: path === 'prepare' && !unsafe ? null : row, rollout: path === 'prepare' ? null : rollout,
      failure: failureModule, failureSnapshot, join, stateDir: root, scan, emitCodexFailureSnapshot,
      process: proc, console: { log: (line: string) => { lines.push(line); if (line.startsWith('real-agent-failure-evidence:')) order.push('snapshot') }, error: (line: string) => errors.push(line) },
      error, borrowed: false, scratchLifecycle: path === 'prepare' ? undefined : { reject: async () => { order.push('reject') } },
      queue: {}, instance: 'own', liveInstances: new Set(), stage: 'synthetic', lastKey: null,
      crashCheckpoint: () => {}, crashProgress: { stage: 'startup', errors: 0 }, gate: async () => {},
      paths: { root }, writeFileSync, stopEngine: async () => {},
      record: (_label: string, value: unknown) => records.push(value), client: { close: async () => {} },
      finishLogin: async () => { order.push('finish'); if (path === 'finish') throw error },
      publishOutput: async () => { order.push('publish'); if (path === 'publish') throw error },
    })
    try { await result } catch (e) { if (e !== exit) throw e }
    assertNoLeak({ lines, errors, records, files: writtenFile(root) })
    return { lines, order, proc }
  }
  test.each(['prepare', 'finish', 'publish'] as const)('%s failure is accepted by ap before rejection/exit', async path => {
    const r = await run(path)
    expect(r.proc.exitCode).toBe(1)
    expect(r.lines.filter(line => line.startsWith('real-agent-failure-evidence:'))).toHaveLength(1)
    expect(projection(r.lines)).toBe('codex-failure-snapshot: test-41 mode=gate reason=unclassified-harness-error errorClass=other'
      + (path === 'prepare' ? '' : ' state=working lastRecordKind=task_complete recordCount=3')
      + ' leg=none botReason=none origin=none captureCount=none')
    expect(r.order).toEqual(path === 'prepare' ? ['snapshot'] : path === 'finish' ? ['finish', 'snapshot', 'reject'] : ['finish', 'publish', 'snapshot', 'reject'])
  })
  test('a failed handoff preserves the first saved scenario failure and its facts', async () => {
    const r = await run('finish', false, true)
    expect(projection(r.lines)).toBe('codex-failure-snapshot: test-41 mode=gate reason=oracle-rejected errorClass=other state=working lastRecordKind=task_complete recordCount=3 leg=none botReason=none origin=none captureCount=none outputCount=none expectedOutputCount=none outputBreakdown=none retentionFailureClass=none scanRefusal=none scanArtifact=none scanField=none scanLength=none scanLine=none scanProbe=none headerAccount=none headerUser=none scanMatchCount=none scanMatchSet=none')
  })
  test('a successful final publication does not add a duplicate snapshot', async () => {
    const r = await run('success')
    expect(r.lines).toEqual([]); expect(r.order).toEqual(['finish', 'publish']); expect(r.proc.exitCode).toBe(0)
  })
  test.each(['prepare', 'finish', 'publish'] as const)('%s with secret-bearing closed facts emits no event', async path => {
    const r = await run(path, true)
    expect(r.proc.exitCode).toBe(1); expect(r.lines.filter(line => line.startsWith('real-agent-failure-evidence:'))).toEqual([])
    expect(projection(r.lines)).toBe('codex-failure-snapshot: test-41 missing')
  })
})
