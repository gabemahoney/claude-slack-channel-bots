import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertCoveredLifecycle, assertCompletedResumeSeed, assertDeliveryLaunch, assertDeliveryResume, coveredReconnectPairs, assertReconnectProof, hasNewOpenSocket, socketTickets, stubSocketRecords } from './integration/fixtures/real-case-assertions.ts'
import { runFixture } from './test-helpers/test33-receipt-boundary.ts'
import { AGENT_DELIVERY_TEMPLATE_NAMES as names } from '../src/agent-director-client.ts'
import { CODEX_PROFILE } from '../src/agent-profiles.ts'
import { REPLY_TOOL_ALLOW_RULE } from '../src/agent-director-template.ts'
import { DEFAULT_STORE_PATH } from '../src/agent-director-startup.ts'
import { claudeWakePrefix, claudeWakeSuffix, shimCommand, type TranscriptEntry } from './integration/fixtures/transcript-receipts.ts'
import { CLAUDE_COVERED_FORM_A_FIXTURE_VERSION } from './fixtures/claude-covered-versions.ts'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import { assertNoLeak, fakeToken, writtenFile } from './test-helpers/credentials.ts'
import { captureScenarioEvidence } from './real-agent/real-debug-log.ts'

test.each(['covered', 'not_covered'])('resume seed accepts its exact %s take-in followed by completion', coverage => {
  const h = resumeSeedFixture(coverage)
  expect(() => h.prove()).not.toThrow()
})
function resumeSeedFixture(coverage = 'covered') {
  const seed = 'Return {"status":"ready"} and finish this setup turn.'
  const initial = cannedGetResult({ instance_id: 'cscb_seed', agent: 'claude', session_id: 'seed-session',
    busy_send: coverage as 'covered' | 'not_covered', state: 'waiting', jsonl_path: null as unknown as string })
  const current = cannedGetResult({ ...initial, jsonl_path: '/scratch/seed-session.jsonl' })
  const input = (text: string, offset = 1): TranscriptEntry => ({ path: current.jsonl_path, offset, at: offset, kind: 'user', value: {
    type: 'user', sessionId: initial.session_id, version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION,
    origin: { kind: 'task-notification', producer: 'session-task' },
    message: { role: 'user', content: claudeWakePrefix + '[agent-director: message 1 of 1]\n' + text + claudeWakeSuffix },
  } })
  const typed: TranscriptEntry = { path: current.jsonl_path, offset: 1, at: 1, kind: 'user', value: {
    type: 'user', sessionId: initial.session_id, message: { role: 'user', content: seed },
  } }
  const answer: TranscriptEntry = { path: current.jsonl_path, offset: 3, at: 3, kind: 'assistant', value: {
    type: 'assistant', sessionId: initial.session_id, message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ready' }] },
  } }
  const h = { entries: [coverage === 'covered' ? input(seed) : typed, answer], input, typed, answer,
    prove: () => assertCompletedResumeSeed(initial, current, h.entries, initial.instance_id, seed) }
  return h
}
test.each(['wrong seed', 'two take-ins', 'seed plus different take-in', 'completion before input', 'missing completion', 'Typed for covered'])(
  'covered resume seed rejects %s', fault => {
    const h = resumeSeedFixture()
    if (fault === 'wrong seed') h.entries[0] = h.input('a different setup prompt')
    if (fault === 'two take-ins') h.entries.splice(1, 0, h.input('Return {"status":"ready"} and finish this setup turn.', 2))
    if (fault === 'seed plus different take-in') h.entries.splice(1, 0, h.input('a different setup prompt', 2))
    if (fault === 'completion before input') h.answer.offset = 0
    if (fault === 'missing completion') h.entries.pop()
    if (fault === 'Typed for covered') h.entries[0] = h.typed
    expect(() => h.prove()).toThrow(fault.includes('completion') ? 'native setup turn incomplete' : 'native setup input missing or duplicated')
  })

// test-37's reconnect proofs. Case 4 (gate held) accepts the native client's
// own MCP re-init as well as a typed reconnect: b.88t decision 7, a proof
// change the user approved. Every condition fails closed. The native fixture is
// the r37a timeline (j20261121034227-697b5f server.log and transcript); the hold
// start (the consumed Enter-delay fault) is placed just before the 5 s hold that
// ended in item 3's delivery at 53.978.
const at = (clock: string) => Date.parse(`2026-11-21T03:${clock}Z`)
const KEY = 'mcp', ITEM = '<channel>gate held second</channel>', RECONNECT = '/mcp reconnect slack-channel-router'
const HOLD = at('44:48.950'), RELEASE = HOLD + 5000, TEXT = at('45:01.300')
type Call = { at: number; pid?: string; words: string[] }
// CSCB buildAdClientOptions -> SubprocessClient -> buildArgv: storePath is
// forwarded verbatim, and createIfMissing:true adds no flag (argv.ts:161-169).
// Import only the candidate's pure builder. Without its source, the exact
// output snapshots below include the same global prefix, never a fake client.
const candidateArgv = process.env.CSCB_TEST_AD_CLIENT_PACKAGE
  ? join(process.env.CSCB_TEST_AD_CLIENT_PACKAGE, 'src/internal/argv.ts') : undefined
const buildRealArgv: ((path: string, verb: string, params: object, globals: object) => string[]) | undefined = candidateArgv && existsSync(candidateArgv)
  ? (await import(candidateArgv)).buildArgv : undefined
const clientCall = (when: number, verb: string, params: object, snapshot: string[]): Call => ({ at: when,
  words: buildRealArgv ? buildRealArgv('/inert/never-executed-ad', verb, params, { storePath: DEFAULT_STORE_PATH, createIfMissing: true }).slice(1)
    : ['--store-path', DEFAULT_STORE_PATH, ...snapshot],
})
const call = (when: number, text: string): Call => ({ ...clientCall(when, 'send-keys', { instance_id: 'cscb_' + KEY, text, no_enter: true },
  ['send-keys', '--instance-id', 'cscb_' + KEY, '--text', text, '--no-enter']), pid: String(when) })
const line = (clock: string, body: string) => `[2026-11-21T03:${clock}Z] [slack] ${body}`
const connected = (clock: string, key = KEY) => line(clock, `Session connected: persona "${key}" (key=${key}) cwd="/tmp/t/work/${key}"`)
const cscbReconnect = (clock: string) => line(clock, `reconnecting MCP server "slack-channel-router": persona=${KEY}`)
const r37aLog = [
  line('44:47.393', `dispatch: persona="mcp" (key=mcp) source=slack chat_id="D0MCP" ts="1795232687.266663" sender_id="U0MCP" text="gate held first"`),
  line('44:48.004', 'test-only MCP drop: persona=mcp'),
  line('44:48.004', `Session disconnected: persona "mcp" (key=mcp) cwd="/tmp/t/work/mcp"`),
  line('44:48.005', 'Scheduling restart for persona=mcp in 60s (backoff)'),
  line('44:53.978', `message-delivered: persona="mcp" (key=mcp) source=slack chat_id="D0MCP" ts="1795232687.266663" sender_id="U0MCP" at=1795232693978 wait_ms=6674`),
  line('44:55.701', 'Session "0741bac2-ac7e-42ef-9fba-3c4d11d22c66" initialized'),
  connected('44:55.752'),
  line('45:01.251', `dispatch: persona="mcp" (key=mcp) source=slack chat_id="D0MCP" ts="1795232688.006546" sender_id="U0MCP" text="gate held second"`),
]
// Cases 1 and 2's typed reconnects, both before the hold.
const earlier = [call(at('44:31.000'), RECONNECT), call(at('44:33.000'), RECONNECT)]
const r37aCalls = () => [...earlier, call(TEXT, ITEM)]
// `null` is an ungated case (no hold start argument).
const prove = (calls: Call[], log: string[], hold: number | null = HOLD, after = RELEASE, key = KEY) =>
  assertReconnectProof(ITEM, calls, log, key, after, hold ?? undefined)
const reason = (f: () => unknown) => { try { f() } catch (e) { return (e as Error).message } return 'accepted' }

// Covered verb-output snapshots, also supported by the pinned 0.22.0-rc.3 client.
// The published package has no src/internal/argv.ts; use these snapshots unless
// a candidate source tree supplies the pure argv builder (never run the binary).
const INSTANCE = 'cscb_' + KEY
const coveredPause = clientCall(RELEASE + 1, 'pause', { instance_id: INSTANCE, only_if_waiting: true }, ['pause', '--instance-id', INSTANCE, '--only-if-waiting'])
const coveredResume = clientCall(RELEASE + 100, 'resume', { instance_id: INSTANCE }, ['resume', '--instance-id', INSTANCE])
const coveredSend = clientCall(TEXT, 'send-keys', { instance_id: INSTANCE, text: ITEM, delivery_request_id: 'request', send_mode: 'steer_turn', confirmed_delivery: true, caller_uuid: 'caller' },
  ['send-keys', '--instance-id', INSTANCE, '--text', ITEM, '--delivery-request-id', 'request', '--send-mode', 'steer_turn', '--confirmed-delivery=true', '--caller-uuid', 'caller'])
const coveredReuse = clientCall(RELEASE + 300, 'spawn', { cwd: '/tmp/t/work/mcp', agent: 'claude', instance_id: INSTANCE, reuse_finished: true },
  ['spawn', '--cwd', '/tmp/t/work/mcp', '--agent', 'claude', '--instance-id', INSTANCE, '--reuse-finished'])
const noTranscriptLog = [
  line('44:54.100', 'spawnForPersona: ErrJsonlNeverWritten message="spawn cscb_mcp has produced no transcript on disk" on resume for "mcp" (key=mcp) — a reuse spawn of the same id follows; nothing is deleted'),
  line('44:54.300', 'reuseSpawnForPersona: reuse-spawned "mcp" (key=mcp) instanceId=cscb_mcp — a fresh conversation on its own id; its Claude row retains its AD life and prior sessions'),
  connected('44:55.752'),
]
// j20261202223953-e8116c, test-37 case 1: these server-log stamps and
// no-transcript/reuse/connect sequence are from the native failure. The
// archived output contains no shim log, so call times are modeled within
// those recorded intervals; argv comes from the real builder above.
const nativeAt = (clock: string) => Date.parse('2026-12-02T22:41:' + clock + 'Z')
const nativeReuseCalls = [
  { ...coveredPause, at: nativeAt('04.100') }, { ...coveredResume, at: nativeAt('04.300') },
  { ...coveredReuse, at: nativeAt('04.340') }, { ...coveredSend, at: nativeAt('06.480') },
]
const nativeReuseLog = [
  '[2026-12-02T22:41:04.328Z] [slack] spawnForPersona: ErrJsonlNeverWritten message="spawn cscb_mcp session 242197a3-a6c9-4050-ac6a-d25de5582eb4 has produced no transcript on disk" on resume for "mcp" (key=mcp) — a reuse spawn of the same id follows; nothing is deleted',
  '[2026-12-02T22:41:04.369Z] [slack] reuseSpawnForPersona: reuse-spawned "mcp" (key=mcp) instanceId=cscb_mcp — a fresh conversation on its own id; its Claude row retains its AD life and prior sessions',
  '[2026-12-02T22:41:04.881Z] [slack] Session connected: persona "mcp" (key=mcp) cwd="/tmp/t/work/mcp"',
]

// Job j20261208130840-54f401 at 0dc1fbe5, Claude 2.1.280 case 4.
// Preserve the consumed fault's microsecond time, its 5 s release, the native
// connection stamp and item 4's send time/covered argv shape; no lifecycle calls occurred.
const jobHold = 1796738348367.535, jobRelease = jobHold + 5000, jobSent = 1796738356623.190
const jobConnect = 1796738356149
const jobLog = [
  '[2026-12-08T13:59:08.555Z] [slack] test-only MCP drop: persona=mcp',
  '[2026-12-08T13:59:08.558Z] [slack] Session disconnected: persona "mcp" (key=mcp) cwd="/tmp/t/work/mcp"',
  '[2026-12-08T13:59:08.558Z] [slack] Scheduling restart for persona=mcp in 60s (backoff)',
  '[2026-12-08T13:59:16.093Z] [slack] Session "f4b4218f-c918-4394-bb25-eafd00bbc4e1" initialized',
  '[2026-12-08T13:59:16.149Z] [slack] Session connected: persona "mcp" (key=mcp) cwd="/tmp/t/work/mcp"',
]
const jobSend = { ...coveredSend, at: jobSent }
const jobProve = (calls: Call[] = [jobSend], log = jobLog, hold: number | undefined = jobHold, release = jobRelease) =>
  assertReconnectProof(ITEM, calls, log, KEY, release, hold)

describe('covered gate-held native reconnect proof (case 4)', () => {
  test('job-1 covered native re-init after release precedes the steer_turn send', () => {
    expect(jobProve()).toEqual({ path: 'native', at: jobConnect, sent: jobSent })
  })
  test('ungated covered delivery still requires a conditional pair', () => {
    expect(reason(() => assertReconnectProof(ITEM, [jobSend], jobLog, KEY, jobRelease)))
      .toBe('covered delivery lacks conditional pause then resume')
  })
  test.each([['pause', coveredPause], ['resume', coveredResume], ['spawn', coveredReuse]] as const)('rejects own %s before the send, including unusable times', (_verb, lifecycle) => {
    for (const when of [jobHold, jobRelease, jobConnect, NaN]) {
      expect(reason(() => jobProve([{ ...lifecycle, at: when }, jobSend])), String(when)).not.toBe('accepted')
    }
    // The lower boundary is inclusive, the upper exclusive; another instance
    // cannot supply evidence about this persona's recovery.
    for (const when of [jobHold - 1, jobSent]) {
      expect(jobProve([{ ...lifecycle, at: when }, jobSend]).path).toBe('native')
    }
    const foreign = { ...lifecycle, at: jobRelease, words: lifecycle.words.map(w => w === INSTANCE ? 'cscb_foreign' : w) }
    expect(jobProve([foreign, jobSend]).path).toBe('native')
  })
  test('a lone conditional pause is a partial CSCB reconnect, even after release', () => {
    expect(reason(() => jobProve([{ ...coveredPause, at: jobRelease + 1 }, jobSend])))
      .toBe('native recovery window holds a partial CSCB reconnect')
  })
  test.each(['foreign instance', 'missing caller', 'missing request', 'unconfirmed'] as const)('rejects native recovery with %s covered identity', fault => {
    const send = { ...jobSend, words: [...jobSend.words] }
    if (fault === 'foreign instance') send.words[send.words.indexOf('--instance-id') + 1] = 'cscb_foreign'
    if (fault === 'missing caller') send.words.splice(send.words.indexOf('--caller-uuid'), 2)
    if (fault === 'missing request') send.words.splice(send.words.indexOf('--delivery-request-id'), 2)
    if (fault === 'unconfirmed') send.words[send.words.indexOf('--confirmed-delivery=true')] = '--confirmed-delivery=false'
    expect(reason(() => jobProve([send]))).toBe(fault === 'unconfirmed'
      ? 'covered send is not confirmed-delivery=true' : 'covered send identity missing or foreign')
  })
  test('rejects typed reconnect during the hold or native recovery window, including NaN', () => {
    for (const when of [jobHold, jobHold + 1, jobRelease, jobConnect, NaN]) {
      expect(reason(() => jobProve([call(when, RECONNECT), jobSend]))).not.toBe('accepted')
    }
  })
  test('rejects a CSCB reconnect log whose whole millisecond cannot be excluded from the window', () => {
    const reconnect = (when: number) => `[${new Date(when).toISOString()}] [slack] reconnecting MCP server "slack-channel-router": persona=mcp`
    for (const extra of [reconnect(Math.floor(jobHold)), reconnect(jobRelease), reconnect(jobSent),
      '[slack] reconnecting MCP server "slack-channel-router": persona=mcp']) {
      expect(reason(() => jobProve([jobSend], [...jobLog, extra])))
        .toBe('native recovery window holds a CSCB MCP reconnect that was not typed')
    }
    expect(jobProve([jobSend], [...jobLog, reconnect(jobHold - 1), reconnect(jobSent + 1)]).path).toBe('native')
  })
  test.each(['foreign key', 'before release', 'release millisecond', 'send millisecond', 'after send', 'unstamped', 'missing'] as const)('rejects %s native connection evidence', fault => {
    const connect = jobLog.at(-1)!
    const invalid = fault === 'foreign key' ? connect.replace('(key=mcp)', '(key=other)')
      : fault === 'unstamped' ? connect.slice(connect.indexOf('[slack]'))
      : fault === 'missing' ? ''
      : connect.replace('2026-12-08T13:59:16.149Z', new Date(fault === 'before release' ? jobRelease - 1
        : fault === 'release millisecond' ? jobRelease : fault === 'send millisecond' ? jobSent : jobSent + 1).toISOString())
    expect(reason(() => jobProve([jobSend], [...jobLog.slice(0, -1), invalid])))
      .toBe('gate-held delivery has neither a typed reconnect nor a native MCP session reconnect after the hold')
  })
  test('accepts only whole connect milliseconds within the fractional release/send bounds', () => {
    for (const when of [Math.ceil(jobRelease), Math.floor(jobSent) - 1]) {
      const logs = [...jobLog.slice(0, -1), jobLog.at(-1)!.replace('2026-12-08T13:59:16.149Z', new Date(when).toISOString())]
      expect(jobProve([jobSend], logs)).toEqual({ path: 'native', at: when, sent: jobSent })
    }
  })
})

describe('b.6hj covered reconnect proof', () => {
  const pause = coveredPause, resume = coveredResume, send = coveredSend
  test.each(['--store-path', '--home', '--tmux-command', '--create-if-missing'])('reads %s in both global spellings before the verb', flag => {
    for (const prefix of [[flag, 'value'], [flag + '=value'], ['--home=h', flag, 'value', '--create-if-missing=false']]) {
      const prefixed = [pause, resume, send].map(c => ({ ...c, words: [...prefix, ...c.words.slice(2)] }))
      expect(shimCommand(prefixed[0]!.words).verb).toBe('pause')
      expect(prove(prefixed, r37aLog).path).toBe('covered')
    }
    // A value that looks like a verb flag is still only a global value.
    const prefixed = [pause, resume, send].map(c => ({ ...c, words: [flag, '--only-if-waiting', ...c.words.slice(2)] }))
    expect(prove(prefixed, r37aLog).path).toBe('covered')
  })
  test('uses the real candidate argv and accepts its covered send in an ungated case', () => {
    for (const c of [pause, resume, coveredReuse, send]) expect(c.words.slice(0, 2)).toEqual(['--store-path', DEFAULT_STORE_PATH])
    expect(send.words).toContain('--confirmed-delivery=true')
    expect(pause.words).toContain('--only-if-waiting')
    expect(prove([pause, resume, send], r37aLog, null).path).toBe('covered')
  })
  test('also accepts the bare confirmed flag used by the synthetic custody transport', () => {
    const bare = { ...send, words: send.words.map(w => w === '--confirmed-delivery=true' ? '--confirmed-delivery' : w) }
    expect(prove([pause, resume, bare], r37aLog).path).toBe('covered')
  })
  test.each(['false', '1', 'TRUE', '', 'future'] as const)('rejects confirmed-delivery=%s without falling through to native recovery', value => {
    const invalid = { ...send, words: send.words.map(w => w === '--confirmed-delivery=true' ? '--confirmed-delivery=' + value : w) }
    expect(reason(() => prove([pause, resume, invalid], r37aLog))).not.toBe('accepted')
  })
  test.each(['ErrJsonlNeverWritten', 'ErrJsonlMissing', 'ErrNoSessionId'])('accepts conditional pause, %s resume, same-id reuse and a fresh connection', refusal => {
    const logs = noTranscriptLog.map(l => l.replace('ErrJsonlNeverWritten', refusal))
    expect(prove([pause, resume, coveredReuse, send], logs, null).path).toBe('covered')
  })
  test('accepts native test-37 never-written recovery chronology with the actual client wire spelling', () => {
    expect(prove(nativeReuseCalls, nativeReuseLog, null, nativeAt('03.900'))).toEqual({ path: 'covered', at: nativeAt('04.100'), sent: nativeAt('06.480') })
  })
  test.each(['plain-reuse', 'false-reuse', 'foreign-reuse', 'late-reuse', 'connect-before-reuse', 'no-refusal', 'foreign-refusal', 'unknown-refusal', 'no-reuse-log', 'foreign-reuse-log', 'foreign-connect', 'unconditional-extra-pause', 'pause-in-hold', 'resume-in-hold', 'spawn-in-hold', 'no-reuse', 'two-reuses'] as const)('rejects no-transcript %s evidence', fault => {
    const reuse = { ...coveredReuse, words: [...coveredReuse.words] }
    let logs = [...noTranscriptLog], calls = [pause, resume, reuse, send]
    if (fault === 'plain-reuse') reuse.words.pop()
    if (fault === 'false-reuse') reuse.words[reuse.words.indexOf('--reuse-finished')] = '--reuse-finished=false'
    if (fault === 'foreign-reuse') reuse.words[reuse.words.indexOf('--instance-id') + 1] = 'cscb_foreign'
    if (fault === 'late-reuse') reuse.at = TEXT + 1
    if (fault === 'connect-before-reuse') reuse.at = at('44:56.000')
    if (fault === 'no-refusal') logs.shift()
    if (fault === 'foreign-refusal') logs[0] = logs[0]!.replace('(key=mcp)', '(key=foreign)')
    if (fault === 'unknown-refusal') logs[0] = logs[0]!.replace('ErrJsonlNeverWritten', 'ErrCallTimeout')
    if (fault === 'no-reuse-log') logs.splice(1, 1)
    if (fault === 'foreign-reuse-log') logs[1] = logs[1]!.replace('instanceId=cscb_mcp', 'instanceId=cscb_foreign')
    if (fault === 'foreign-connect') logs[2] = logs[2]!.replace('(key=mcp)', '(key=foreign)')
    if (fault === 'unconditional-extra-pause') calls = [pause, { ...pause, at: pause.at + 1, words: pause.words.slice(0, -1) }, resume, reuse, send]
    if (fault === 'resume-in-hold') calls = [pause, { ...resume, at: HOLD + 1 }, reuse, send]
    if (fault === 'pause-in-hold') calls = [{ ...pause, at: HOLD + 1 }, pause, resume, reuse, send]
    if (fault === 'spawn-in-hold') calls = [{ ...reuse, at: HOLD + 1 }, pause, resume, reuse, send]
    if (fault === 'no-reuse') calls = [pause, resume, send]
    if (fault === 'two-reuses') calls = [pause, resume, reuse, { ...reuse, at: reuse.at + 1 }, send]
    expect(reason(() => prove(calls, logs))).not.toBe('accepted')
  })
  test('counts completed conditional pairs, never refused pauses or foreign resumes', () => {
    expect(coveredReconnectPairs([pause, { ...pause, at: pause.at + 1 }, resume], 'cscb_' + KEY)).toHaveLength(1)
    expect(coveredReconnectPairs([pause, { ...resume, words: resume.words.map(w => w === INSTANCE ? 'other' : w) }], 'cscb_' + KEY)).toEqual([])
    expect(coveredReconnectPairs([{ ...pause, words: pause.words.slice(0, -1) }, resume], 'cscb_' + KEY)).toEqual([])
    expect(coveredReconnectPairs([pause, resume], 'cscb_' + KEY, resume.at + 1)).toEqual([])
  })
  test('requires conditional pause, ordered resume and fresh connected evidence before the covered send', () => {
    expect(prove([pause, resume, send], r37aLog).path).toBe('covered')
  })
  test.each(['plain', 'reversed', 'foreign', 'late', 'no-connect', 'in-hold'] as const)('rejects %s evidence', fault => {
    const p = { ...pause, words: [...pause.words] }, r = { ...resume, words: [...resume.words] }
    if (fault === 'plain') p.words.pop()
    if (fault === 'reversed') r.at = p.at - 1
    if (fault === 'foreign') p.words[p.words.indexOf('--instance-id') + 1] += 'other'
    if (fault === 'late') r.at = TEXT + 1
    if (fault === 'in-hold') p.at = HOLD + 1
    expect(reason(() => prove([p, r, send], fault === 'no-connect' ? [] : r37aLog))).not.toBe('accepted')
  })
})

describe('gate-held reconnect proof (case 4)', () => {
  test('typed reconnect after the release passes as before and records the typed path', () => {
    const calls = [...earlier, call(RELEASE + 1000, RECONNECT), call(TEXT, ITEM)]
    expect(prove(calls, r37aLog)).toEqual({ path: 'typed', at: RELEASE + 1000, sent: TEXT })
  })
  test('r37a: native re-init after the release, no typed or CSCB reconnect, passes as the native path', () => {
    expect(prove(r37aCalls(), r37aLog)).toEqual({ path: 'native', at: at('44:55.752'), sent: TEXT })
  })
  test('a reconnect typed inside the hold fails on both paths, even with a later typed one', () => {
    const inside = call(HOLD + 2000, RECONNECT)
    expect(reason(() => prove([...r37aCalls(), inside], r37aLog))).toBe('MCP reconnect typed inside the gate hold')
    expect(reason(() => prove([...earlier, inside, call(RELEASE + 1000, RECONNECT), call(TEXT, ITEM)], r37aLog)))
      .toBe('MCP reconnect typed inside the gate hold')
    expect(reason(() => prove([...r37aCalls(), call(HOLD, RECONNECT)], r37aLog))).toBe('MCP reconnect typed inside the gate hold')
  })
  test('a typed reconnect with no usable time counts as inside the hold', () => {
    expect(reason(() => prove([...r37aCalls(), call(NaN, RECONNECT)], r37aLog))).toBe('MCP reconnect typed inside the gate hold')
  })
  test('a CSCB reconnect line in the window rejects the native path, stamped or not', () => {
    const rejected = 'native recovery window holds a CSCB MCP reconnect that was not typed'
    for (const extra of [cscbReconnect('44:49.500'), cscbReconnect('44:55.000'), cscbReconnect('45:01.000'),
      `[slack] reconnecting MCP server "slack-channel-router": persona=${KEY}`]) {
      expect(reason(() => prove(r37aCalls(), [...r37aLog, extra]))).toBe(rejected)
    }
    // Outside [hold start, text call) it is not this window's.
    expect(prove(r37aCalls(), [...r37aLog, cscbReconnect('44:33.000'), cscbReconnect('45:02.000')]).path).toBe('native')
  })
  test('the native connect must be stamped, for this key, after the release and before the text call', () => {
    const none = 'gate-held delivery has neither a typed reconnect nor a native MCP session reconnect after the hold'
    const without = r37aLog.filter(l => !l.includes('Session connected'))
    expect(reason(() => prove(r37aCalls(), without))).toBe(none)
    expect(reason(() => prove(r37aCalls(), [...without, connected('44:53.000')]))).toBe(none) // inside the hold
    expect(reason(() => prove(r37aCalls(), [...without, connected('45:01.300')]))).toBe(none) // not before the text
    expect(reason(() => prove(r37aCalls(), [...without, connected('45:05.000')]))).toBe(none)
    expect(reason(() => prove(r37aCalls(), [...without, connected('44:55.752', 'mcp2')]))).toBe(none)
    expect(reason(() => prove(r37aCalls(), [...without, `[slack] Session connected: persona "mcp" (key=mcp) cwd="/tmp/t"`]))).toBe(none)
    expect(reason(() => prove(r37aCalls(), [...without, line('44:55.752', 'Session "x" initialized')]))).toBe(none)
  })
  // server.log stamps are floored milliseconds (Date.now()); shim times keep
  // microseconds. An event stamped .300 happened somewhere in [.300, .301).
  test('fractional shim times: a connect counts only if its whole stamp millisecond is in [release, text call)', () => {
    const none = 'gate-held delivery has neither a typed reconnect nor a native MCP session reconnect after the hold'
    const without = r37aLog.filter(l => !l.includes('Session connected'))
    const text = TEXT + 0.25, calls = [...earlier, call(text, ITEM)]
    // Stamped in the text call's own millisecond: it may be .300.75, after the text.
    expect(reason(() => prove(calls, [...without, connected('45:01.300')]))).toBe(none)
    expect(prove(calls, [...without, connected('45:01.299')])).toEqual({ path: 'native', at: at('45:01.299'), sent: text })
    // Release at .950.5: a connect stamped .950 may precede it, one stamped .951 cannot.
    const release = at('44:53.950') + 0.5
    expect(reason(() => prove(r37aCalls(), [...without, connected('44:53.950')], HOLD, release))).toBe(none)
    expect(prove(r37aCalls(), [...without, connected('44:53.951')], HOLD, release).path).toBe('native')
  })
  test('fractional shim times: a CSCB reconnect whose stamp millisecond overlaps [hold start, text call) rejects', () => {
    const rejected = 'native recovery window holds a CSCB MCP reconnect that was not typed'
    const hold = HOLD + 0.25 // 44:48.950.25; a line stamped .950 may be .950.75, inside the hold
    expect(reason(() => prove(r37aCalls(), [...r37aLog, cscbReconnect('44:48.950')], hold))).toBe(rejected)
    expect(prove(r37aCalls(), [...r37aLog, cscbReconnect('44:48.949')], hold).path).toBe('native')
    const text = TEXT + 0.25, calls = [...earlier, call(text, ITEM)] // .300 may be .300.1, before the text
    expect(reason(() => prove(calls, [...r37aLog, cscbReconnect('45:01.300')]))).toBe(rejected)
    expect(prove(calls, [...r37aLog, cscbReconnect('45:01.301')]).path).toBe('native')
  })
  test('a stamp without the logger millisecond form is unusable: no connect, and a reconnect line rejects', () => {
    const without = r37aLog.filter(l => !l.includes('Session connected'))
    for (const stamp of ['2026-11-21T03:44:55Z', '2026-11-21T03:44:55.75Z', '2026-11-21T03:44:55.7520Z']) {
      expect(reason(() => prove(r37aCalls(), [...without, `[${stamp}] [slack] Session connected: persona "mcp" (key=mcp) cwd="/tmp/t"`])))
        .toBe('gate-held delivery has neither a typed reconnect nor a native MCP session reconnect after the hold')
      expect(reason(() => prove(r37aCalls(), [...r37aLog, `[${stamp}] [slack] reconnecting MCP server "slack-channel-router": persona=mcp`])))
        .toBe('native recovery window holds a CSCB MCP reconnect that was not typed')
    }
  })
  test('a typed reconnect only after the text call does not count', () => {
    expect(reason(() => prove([...r37aCalls(), call(TEXT + 1, RECONNECT)], r37aLog.filter(l => !l.includes('Session connected')))))
      .toBe('gate-held delivery has neither a typed reconnect nor a native MCP session reconnect after the hold')
  })
  test('an invalid hold interval, mark, key or missing delivery fails closed', () => {
    expect(reason(() => prove(r37aCalls(), r37aLog, NaN))).toBe('invalid gate hold interval')
    expect(reason(() => prove(r37aCalls(), r37aLog, RELEASE))).toBe('invalid gate hold interval')
    expect(reason(() => prove(r37aCalls(), r37aLog, -1))).toBe('invalid gate hold interval')
    expect(reason(() => prove(r37aCalls(), r37aLog, HOLD, NaN))).toBe('invalid reconnect mark')
    expect(reason(() => prove(r37aCalls(), r37aLog, HOLD, RELEASE, 'MCP'))).toBe('invalid reconnect key')
    expect(reason(() => prove(earlier, r37aLog))).toBe('delivery was not typed')
    expect(reason(() => prove([...earlier, call(NaN, ITEM)], r37aLog))).toBe('delivery was not typed')
    expect(reason(() => assertReconnectProof(undefined as unknown as string, r37aCalls(), r37aLog, KEY, RELEASE, HOLD))).toBe('reconnect target not fixed')
  })
})

describe('ungated reconnect proofs (cases 1, 2 and 5) still require a typed reconnect', () => {
  test('typed reconnect after the mark passes', () => {
    expect(prove([call(RELEASE + 10, RECONNECT), call(TEXT, ITEM)], r37aLog, null).path).toBe('typed')
    // Ungated, a reconnect before the mark is simply not counted (no hold check).
    expect(prove([call(RELEASE - 1, RECONNECT), call(RELEASE + 10, RECONNECT), call(TEXT, ITEM)], r37aLog, null).path).toBe('typed')
  })
  test('a native re-init alone fails, as do typed reconnects outside [mark, text call)', () => {
    const old = 'delivery preceded its reconnect or reconnect violated the hold interval'
    expect(reason(() => prove(r37aCalls(), r37aLog, null))).toBe(old)
    expect(reason(() => prove([call(RELEASE - 1, RECONNECT), call(TEXT, ITEM), call(TEXT + 1, RECONNECT)], r37aLog, null))).toBe(old)
  })
})

// test-37's restart wait (b.88t review 8, F2): the baseline is every ticket the
// stub opened for the label, taken after the stop; it passes only for a socket
// opened since that is not closed, the one the stub's push() reaches.
describe('restart socket wait', () => {
  const LABEL = 'mcp'
  const open = (ticket: unknown, label = LABEL) => ({ event: 'ws-open', label, ticket })
  const close = (ticket: unknown, label = LABEL) => ({ event: 'ws-close', label, ticket })
  const records = (...rows: object[]) => rows.map(r => JSON.stringify(r) + '\n').join('')
  const old = [open('stubticket1'), open('stubticket2'), close('stubticket1')]
  test('passes for a socket opened since the stop and still open; reports the baseline tickets', () => {
    const rows = stubSocketRecords(records(...old, close('stubticket2'), open('stubticket3')))
    expect(socketTickets(stubSocketRecords(records(...old, close('stubticket2'))), LABEL)).toEqual(['stubticket1', 'stubticket2'])
    expect(hasNewOpenSocket(rows, LABEL, ['stubticket1', 'stubticket2'])).toBe(true)
    // An old socket whose close is not yet recorded does not block it: push() picks the newest.
    expect(hasNewOpenSocket(stubSocketRecords(records(...old, open('stubticket3'))), LABEL, ['stubticket1', 'stubticket2'])).toBe(true)
  })
  test('fails with no new socket, an already-closed new socket, or only another label\'s', () => {
    const before = ['stubticket1', 'stubticket2']
    // The round-8 counterexample: two opens and two closes, none left open.
    expect(hasNewOpenSocket(stubSocketRecords(records(...old, close('stubticket2'))), LABEL, before)).toBe(false)
    expect(hasNewOpenSocket(stubSocketRecords(records(...old, close('stubticket2'), open('stubticket3'), close('stubticket3'))), LABEL, before)).toBe(false)
    expect(hasNewOpenSocket(stubSocketRecords(records(...old, open('stubticket3', 'other'))), LABEL, before)).toBe(false)
    expect(hasNewOpenSocket(stubSocketRecords(records(...old, open(null), open(7))), LABEL, before)).toBe(false)
    // An old socket still open is not new.
    expect(hasNewOpenSocket(stubSocketRecords(records(...old)), LABEL, before)).toBe(false)
  })
  test('a partial last line waits for the next read; a malformed record, ticketless open or bad baseline fails', () => {
    const partial = records(...old, close('stubticket2')) + JSON.stringify(open('stubticket3')).slice(0, 20)
    expect(hasNewOpenSocket(stubSocketRecords(partial), LABEL, ['stubticket1', 'stubticket2'])).toBe(false)
    expect(reason(() => stubSocketRecords('{"event":\n'))).toBe('malformed stub record')
    expect(reason(() => stubSocketRecords('[1]\n'))).toBe('malformed stub record')
    expect(reason(() => socketTickets(stubSocketRecords(records(open(null))), LABEL))).toBe('stub socket record without a ticket')
    expect(reason(() => hasNewOpenSocket([], LABEL, [7 as unknown as string]))).toBe('invalid socket baseline')
  })
})

describe('reconnect-proof and reconnects CLI', () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'reconnect-proof-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  function write(calls: Call[], log: string[]) {
    mkdirSync(join(home, 'queue'), { recursive: true })
    const journal = [
      { v: 1, kind: 'accepted', seq: 1, source: 'slack', text: 'gate held second', ts: '1795232688.006546', channel: 'D0MCP', user: 'U0MCP', received_at: at('44:48.046') },
      { v: 1, kind: 'fixed', seq: 1, parts: [ITEM] },
    ]
    writeFileSync(join(home, 'queue', `${KEY}.jsonl`), journal.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(home, 'server.log'), log.join('\n') + '\n')
    const quote = (w: string) => w.replace(/[\\ <>]/g, m => '\\' + m)
    writeFileSync(join(home, 'shim.log'), calls.map(c => ['call', c.at / 1000, c.pid, '1', 'bun', c.words.map(quote).join(' ')].join('\t')).join('\n') + '\n')
  }
  const cli = (...args: string[]) => runFixture('fixtures/real-case-assertions.ts', [args[0]!, home, KEY, join(home, 'shim.log'), join(home, 'projects'), ...args.slice(1)])
  test('a failed proof dumps only this instance since its mark, without bodies or environment values', async () => {
    const send = { ...coveredSend, words: [...coveredSend.words, '--env', 'PRIVATE=hidden-environment-value', '--agent-args', 'hidden-agent-token'] }
    write([{ ...coveredPause, at: RELEASE - 1 }, send,
      { ...send, words: send.words.map(w => w === INSTANCE ? 'cscb_foreign' : w) }], [])
    const failed = await cli('reconnect-proof', '1', String(RELEASE))
    expect(failed.code).toBe(1)
    expect(failed.err).toEqual(['real-case-assertions: covered delivery lacks conditional pause then resume'])
    const dump = failed.out.find(l => l.startsWith('recorded: reconnect-proof AD calls '))!
    const calls = JSON.parse(dump.slice('recorded: reconnect-proof AD calls '.length))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ at: TEXT, verb: 'send-keys' })
    expect(calls[0].words).toContain('--store-path'); expect(calls[0].words).toContain('--text')
    expect(dump).not.toContain(ITEM); expect(dump).not.toContain('hidden-environment-value'); expect(dump).not.toContain('hidden-agent-token')
    expect(dump).toContain('[redacted]')
    // Case 1/4 use command substitution: a stdout dump would otherwise be
    // swallowed when set -e exits the failed assignment. Run the exact shell
    // wrapper with the real proof's output and status behind an inert bun.
    const script = readFileSync(join(import.meta.dir, 'integration/test-37-fmk-real-mcp.sh'), 'utf8')
    const wrapper = script.slice(script.indexOf('case_assert()'), script.indexOf('\n# start_server'))
    const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
    const program = ['set -euo pipefail', 'CASE_ASSERT=inert', 'SLACK_STATE_DIR=inert', 'REAL_KEY=mcp', 'SCENARIO_AD_SHIM_LOG=inert', wrapper,
      `bun() { printf '%s\\n' ${quote(failed.out.join('\n'))}; printf '%s\\n' ${quote(failed.err.join('\n'))} >&2; return 1; }`,
      'captured="$(case_assert reconnect-proof 1 0)"', 'echo should-not-reach'].join('\n')
    const shell = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', program], {
      env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: 2000,
    })
    expect(shell.status).toBe(1)
    expect(shell.stderr).toContain(failed.err[0]!)
    expect(shell.stderr).toContain(dump)
    expect(shell.stdout).not.toContain('should-not-reach')
  })
  test('records covered recovery for the native never-written timeline and counts its conditional pair', async () => {
    write(nativeReuseCalls, nativeReuseLog)
    const covered = await cli('reconnect-proof', '1', String(nativeAt('03.900')))
    expect(covered.code).toBe(0)
    expect(covered.out.join('\n')).toContain('recorded: covered MCP reconnect precedes item 1 after hold ')
    const pairs = [0, 10_000, 20_000, 30_000].flatMap(offset => nativeReuseCalls.map(c => ({ ...c, at: c.at + offset })))
    write(pairs, nativeReuseLog)
    expect((await cli('reconnects', '4', 'covered')).code).toBe(0)
    expect((await cli('reconnects', '4')).code).not.toBe(0)
  })
  test('case 4 records the native path; ungated use of the same evidence fails', async () => {
    write(r37aCalls(), r37aLog)
    const native = await cli('reconnect-proof', '1', String(RELEASE), String(HOLD))
    expect(native.out.join('\n')).toContain('recorded: native MCP session reconnect precedes item 1 after hold ')
    expect(native.code).toBe(0)
    const ungated = await cli('reconnect-proof', '1', String(RELEASE))
    expect(ungated.err).toEqual(['real-case-assertions: delivery preceded its reconnect or reconnect violated the hold interval'])
  })
  test('covered case 4 records native recovery and selects three completed conditional pairs', async () => {
    const pairs = [30_000, 20_000, 10_000].flatMap(offset => [
      { ...coveredPause, at: jobHold - offset }, { ...coveredResume, at: jobHold - offset + 100 },
    ])
    write([...pairs, jobSend], jobLog)
    const native = await cli('reconnect-proof', '1', String(jobRelease), String(jobHold))
    expect(native.code, native.err.join('\n')).toBe(0)
    expect(native.out).toEqual(['recorded: native MCP session reconnect precedes item 1 after hold ' + jobRelease
      + ', none typed inside the hold from ' + jobHold + '; no CSCB reconnect in the window'])
    // Run only test-37's variant-selection lines, with the proof CLI's actual
    // output. No integration helper, model or scenario entrypoint runs.
    const script = readFileSync(join(import.meta.dir, 'integration/test-37-fmk-real-mcp.sh'), 'utf8')
    const selection = script.slice(script.indexOf('RECONNECT_VARIANTS=4\n'), script.indexOf('# Empty queue'))
    const selected = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c',
      'CASE4="$1"\n' + selection + '\nprintf "%s" "$RECONNECT_VARIANTS"', 'inert', native.out.join('\n')], {
      env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: 2000,
    })
    expect(selected.status).toBe(0)
    expect(selected.stdout).toBe('3')
    expect((await cli('reconnects', selected.stdout, 'covered')).code).toBe(0)
    expect((await cli('reconnects', '4', 'covered')).err)
      .toEqual(['real-case-assertions: not all covered MCP reconnect variants completed'])
    write([...pairs.slice(0, -2), jobSend], jobLog)
    expect((await cli('reconnects', '3', 'covered')).code).toBe(1)
  })
  test('case 4 records the typed path and rejects a reconnect typed inside the hold', async () => {
    write([...earlier, call(RELEASE + 1000, RECONNECT), call(TEXT, ITEM)], r37aLog)
    const typed = await cli('reconnect-proof', '1', String(RELEASE), String(HOLD))
    expect(typed.out.join('\n')).toContain('recorded: MCP reconnect precedes item 1 after hold ' + RELEASE + ', none typed inside the hold from ' + HOLD)
    write([...earlier, call(HOLD + 10, RECONNECT), call(RELEASE + 1000, RECONNECT), call(TEXT, ITEM)], r37aLog)
    expect((await cli('reconnect-proof', '1', String(RELEASE), String(HOLD))).err).toEqual(['real-case-assertions: MCP reconnect typed inside the gate hold'])
    expect((await cli('reconnect-proof', '1', String(RELEASE), 'not-a-time')).err).toEqual(['real-case-assertions: invalid gate hold interval'])
  })
  test('reconnects requires 4 typed variants by default, 3 only when asked, and no other count', async () => {
    write(r37aCalls(), r37aLog) // 2 typed reconnects
    expect((await cli('reconnects')).err).toEqual(['real-case-assertions: not all MCP reconnect variants typed'])
    expect((await cli('reconnects', '3')).err).toEqual(['real-case-assertions: not all MCP reconnect variants typed'])
    for (const count of ['2', '5', 'x']) expect((await cli('reconnects', count)).err).toEqual(['real-case-assertions: invalid reconnect variant count'])
    write([...earlier, call(at('44:40.000'), RECONNECT), call(TEXT, ITEM)], r37aLog) // 3 typed
    expect((await cli('reconnects', '3')).code).toBe(0)
    expect((await cli('reconnects')).err).toEqual(['real-case-assertions: not all MCP reconnect variants typed'])
    write([...earlier, call(at('44:40.000'), RECONNECT), call(at('44:41.000'), RECONNECT), call(TEXT, ITEM)], r37aLog)
    expect((await cli('reconnects')).code).toBe(0)
  })
  test('socket-tickets and socket-reopened read the stub record file', async () => {
    const record = join(home, 'record.jsonl'), row = (r: object) => JSON.stringify(r) + '\n'
    writeFileSync(record, row({ seq: 1, event: 'ws-open', label: 'mcp', ticket: 'stubticket1' }) + row({ seq: 2, event: 'ws-close', label: 'mcp', ticket: 'stubticket1' }))
    const tickets = await cli('socket-tickets', record, 'mcp')
    expect(tickets.out).toEqual(['["stubticket1"]'])
    expect((await cli('socket-reopened', record, 'mcp', '["stubticket1"]')).err).toEqual(['real-case-assertions: restarted server has no new open Slack socket'])
    writeFileSync(record, row({ seq: 3, event: 'ws-open', label: 'mcp', ticket: 'stubticket2' }), { flag: 'a' })
    expect((await cli('socket-reopened', record, 'mcp', '["stubticket1"]')).code).toBe(0)
    expect((await cli('socket-reopened', record, 'mcp', '["stubticket1","stubticket2"]')).code).not.toBe(0)
    expect((await cli('socket-reopened', record, 'mcp', 'nope')).err).toEqual(['real-case-assertions: invalid socket baseline'])
    expect((await cli('socket-reopened', record, '', '[]')).err).toEqual(['real-case-assertions: socket query needs a record file and a label'])
  })
})

// Production lifecycle observers plus the extracted boot/phase shell helpers.
// Inert evidence only: no image guard bypass, native AD, worker or model call.
describe('Agent Delivery lifecycle and scenario controls', () => {
  const row = (delivery: string) => ({ instance_id: 'own', agent: 'claude', state: 'waiting', session_id: 'native-session',
    jsonl_path: '/scratch/native-session.jsonl', busy_send: delivery === 'typed' ? 'not_covered' : 'covered' })
  const call = (verb: string, delivery: string, at = 20) => ({ at, words: [verb, '--instance-id', 'own', '--delivery', delivery,
    ...(delivery === 'busy_send' ? ['--send-mode', 'steer_turn'] : []),
    ...(verb === 'spawn' ? ['--template', names[delivery as keyof typeof names]] : [])] })
  test.each(['typed', 'busy_send'])('actual %s Launch and same-conversation resume; missing/foreign/stale/fresh controls fail', delivery => {
    const current = row(delivery), fresh = call('spawn', delivery), resume = call('resume', delivery)
    expect(assertDeliveryLaunch(current, [fresh], 'own', delivery, names, 'next_step')).toBe(fresh)
    const before = { ...current, fixture_observed_at_ms: 10 }
    expect(assertDeliveryResume(before, current, [resume], 'own', delivery, names, '', 'server-start', 'next_step')).toBe(resume)
    for (const mutate of [
      (r: any, c: any[]) => { r.busy_send = 'unknown' },
      (r: any, c: any[]) => { r.instance_id = 'foreign' },
      (r: any, c: any[]) => { r.session_id = '' },
      (r: any, c: any[]) => { c[0].words.splice(3, 2) },
      (r: any, c: any[]) => { c[0].words[c[0].words.indexOf('--template') + 1] = 'wrong' },
    ]) {
      const r = structuredClone(current), c = [structuredClone(fresh)]; mutate(r,c)
      expect(() => assertDeliveryLaunch(r,c,'own',delivery,names,'next_step')).toThrow()
    }
    expect(() => assertDeliveryResume(before, { ...current, session_id: 'replacement' }, [resume], 'own', delivery, names, '', 'server-start', 'next_step')).toThrow()
    expect(() => assertDeliveryResume(before, current, [fresh], 'own', delivery, names, '', 'server-start', 'next_step')).toThrow('fresh fallback')
    expect(() => assertDeliveryResume(before, current, [{ ...resume, at: 5 }], 'own', delivery, names, '', 'server-start', 'next_step')).toThrow()
    expect(() => assertDeliveryResume(before, current, [resume, { ...resume, at: 21 }], 'own', delivery, names, '', 'server-start', 'next_step')).toThrow('extra Launches')
    expect(() => assertDeliveryResume({ ...before, jsonl_path: null }, { ...current, jsonl_path: null }, [resume], 'own', delivery, names, '', 'server-start', 'next_step')).toThrow('native conversation')
  })

  const collisionRoute = () => {
    const base=Date.parse('2026-12-07T18:00:00.000Z'), instance='cscb_busy'
    const current={...row('busy_send'),instance_id:instance}
    const own=(verb:string,at:number)=>({...call(verb,'busy_send',at),words:call(verb,'busy_send',at).words.map(w=>w==='own'?instance:w)})
    const fresh=own('spawn',base+1),probe=own('spawn',base+20.25),resume=own('resume',base+24.75)
    const get={at:base+22,words:['get','--instance-id',instance]}
    const line=(at=base+21,key='busy')=>`[${new Date(at).toISOString()}] [slack] spawnForPersona: ErrInstanceIdCollision for "Busy Bot" (key=${key}) — fetching current state\n`
    return {base,instance,current,before:{...current,fixture_observed_at_ms:base+10},fresh,probe,resume,get,
      calls:[fresh,probe,get,resume],line,log:line()}
  }
  test.each(['next_step', 'after_turn'] as const)('lifecycle CLI checks fresh %s and the opposite recovery timing, including both Launches', async timing => {
    const root = mkdtempSync(join(tmpdir(), 'delivery-timing-cli-')), h = collisionRoute()
    const before = join(root, 'before.json'), after = join(root, 'after.json'), shim = join(root, 'shim.log')
    const next = timing === 'next_step' ? 'after_turn' : 'next_step'
    const setMode = (call: { words: string[] }, expected: string) => {
      call.words[call.words.indexOf('--send-mode') + 1] = expected === 'after_turn' ? 'wait_turn' : 'steer_turn'
    }
    const writeCalls = () => writeFileSync(shim, h.calls.map((c, i) =>
      `call\t${(c.at / 1000).toFixed(6)}\t${i + 1}\t1\tbun\t${c.words.join(' ')}`).join('\n') + '\n')
    const run = (phase: 'launch' | 'resume', expected: string[]) => runFixture('fixtures/real-case-assertions.ts', [
      'delivery-' + phase, root, 'busy', shim, root, before,
      ...(phase === 'resume' ? [after, 'busy_send', 'server-start'] : ['busy_send']), ...expected,
    ])
    const reject = async (phase: 'launch' | 'resume', expected: string[], reason: string) => {
      const result = await run(phase, expected)
      expect(result.code).toBe(1)
      expect(result.err.join('\n')).toContain(reason)
    }
    try {
      h.current.jsonl_path = join(root, 'native-session.jsonl'); h.before.jsonl_path = h.current.jsonl_path
      writeFileSync(h.current.jsonl_path, '')
      writeFileSync(before, JSON.stringify(h.before)); writeFileSync(after, JSON.stringify(h.current))
      writeFileSync(join(root, 'server.log'), h.log)
      setMode(h.fresh, timing)
      // The first assertion sees only the fresh Launch; recovery switches the
      // expectation independently, as test-101 does after confirming config.
      h.calls = [h.fresh]; writeCalls()
      expect(await run('launch', [timing])).toMatchObject({ code: 0, err: [] })
      await reject('launch', [next], 'Launch timing is absent, stale or wrong')
      setMode(h.probe, next); setMode(h.resume, next)
      h.calls = [h.fresh, h.probe, h.get, h.resume]; writeCalls()
      expect(await run('resume', [next])).toMatchObject({ code: 0, err: [] })
      await reject('resume', [timing], 'Launch timing is absent, stale or wrong')
      for (const call of [h.probe, h.resume]) {
        setMode(call, timing); writeCalls()
        await reject('resume', [next], 'Launch timing is absent, stale or wrong')
        setMode(call, next)
      }
      writeCalls()
      for (const phase of ['launch', 'resume'] as const) for (const expected of [[], ['invalid']]) {
        await reject(phase, expected, 'expected Busy Send timing must be next_step or after_turn')
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test('AU1-2 normal startup collision probe followed by one same-conversation resume passes',()=>{
    const h=collisionRoute()
    expect(assertDeliveryResume(h.before,h.current,h.calls,h.instance,'busy_send',names,h.log,'server-start','next_step')).toBe(h.resume)
  })
  test.each([
    'no collision evidence','foreign collision key','prefix-sharing collision key','collision before probe','collision after resume',
    'collision overlaps probe millisecond','collision overlaps resume millisecond','invalid collision timestamp',
    'reuse flag','reuse equals flag','reuse false flag','wrong probe template','wrong probe delivery','two plain spawns',
    'spawn after resume','two resumes','changed session','changed path','stale boundary',
  ])('AU1-2 rejects %s',mode=>{
    const h=collisionRoute()
    if(mode==='no collision evidence') h.log=''
    if(mode==='foreign collision key') h.log=h.line(undefined,'other')
    if(mode==='prefix-sharing collision key') h.log=h.line(undefined,'busy_other')
    if(mode==='collision before probe') h.log=h.line(h.base+19)
    if(mode==='collision after resume') h.log=h.line(h.base+25)
    if(mode==='collision overlaps probe millisecond') h.log=h.line(h.base+20)
    if(mode==='collision overlaps resume millisecond') h.log=h.line(h.base+24)
    if(mode==='invalid collision timestamp') h.log=h.log.replace('2026-12-07T18:00:00.021Z','not-an-iso-time')
    if(mode==='reuse flag') h.probe.words.push('--reuse-finished')
    if(mode==='reuse equals flag') h.probe.words.push('--reuse-finished=true')
    if(mode==='reuse false flag') h.probe.words.push('--reuse-finished=false')
    if(mode==='wrong probe template') h.probe.words[h.probe.words.indexOf('--template')+1]='foreign-template'
    if(mode==='wrong probe delivery') h.probe.words[h.probe.words.indexOf('--delivery')+1]='typed'
    if(mode==='two plain spawns') h.calls.splice(2,0,{...h.probe,at:h.base+20.5})
    if(mode==='spawn after resume') {h.probe.at=h.base+26;h.calls=[h.fresh,h.get,h.resume,h.probe]}
    if(mode==='two resumes') h.calls.push({...h.resume,at:h.base+26})
    if(mode==='changed session') h.current.session_id='new-session'
    if(mode==='changed path') h.current.jsonl_path='/scratch/foreign.jsonl'
    if(mode==='stale boundary') h.before.fixture_observed_at_ms=h.base
    expect(()=>assertDeliveryResume(h.before,h.current,h.calls,h.instance,'busy_send',names,h.log,'server-start','next_step')).toThrow()
  })
  test('AU1-2 delivery-resume CLI passes its own server log into the collision proof',async()=>{
    const root=mkdtempSync(join(tmpdir(),'resume-collision-cli-')),h=collisionRoute()
    const before=join(root,'before.json'),after=join(root,'after.json'),shim=join(root,'shim.log'),log=join(root,'server.log')
    h.current.jsonl_path=join(root,'native-session.jsonl');h.before.jsonl_path=h.current.jsonl_path
    writeFileSync(h.current.jsonl_path,'')
    writeFileSync(before,JSON.stringify(h.before));writeFileSync(after,JSON.stringify(h.current))
    writeFileSync(shim,h.calls.map((c,i)=>`call\t${(c.at/1000).toFixed(6)}\t${i+1}\t1\tbun\t${c.words.join(' ')}`).join('\n')+'\n')
    const run=()=>runFixture('fixtures/real-case-assertions.ts',['delivery-resume',root,'busy',shim,root,before,after,'busy_send','server-start','next_step'])
    try {
      writeFileSync(log,h.log)
      expect(await run()).toMatchObject({code:0,err:[]})
      writeFileSync(log,h.line(undefined,'foreign'))
      const rejected=await run()
      expect(rejected.code).toBe(1);expect(rejected.err.join('\n')).toContain('spawn probe lacks bound collision evidence')
    } finally {rmSync(root,{recursive:true,force:true})}
  })

  const forcedRoute = (delivery='typed') => {
    const base=Date.parse('2026-12-07T18:00:00.000Z'),instance='cscb_seed'
    const current:any={...row(delivery),instance_id:instance,fixture_observed_at_ms:base+40.5}
    const own=(verb:string,at:number)=>({...call(verb,delivery,at),words:call(verb,delivery,at).words.map(w=>w==='own'?instance:w)})
    const fresh=own('spawn',base+1),resume=own('resume',base+20.25),probe=own('spawn',base+24.75)
    const get={at:base+28,words:['get','--instance-id',instance]}
    const reconnect={at:base+30,words:['send-keys','--instance-id',instance,'--text','/mcp reconnect slack-channel-router','--no-enter']}
    const enter={at:base+31,words:['send-keys','--instance-id',instance,'--key','Enter']}
    const line=(at=base+26,key='seed')=>`[${new Date(at).toISOString()}] [slack] spawnForPersona: ErrInstanceIdCollision for "Seed Bot" (key=${key}) — fetching current state\n`
    return {base,instance,current,before:{...current,fixture_observed_at_ms:base+10},fresh,resume,probe,get,reconnect,enter,
      calls:[fresh,resume,probe,get,reconnect,enter],line,log:line()}
  }
  test.each(['typed','busy_send'])('AU2-1 explicit forced-before-start %s route returns the actual resume',delivery=>{
    const h=forcedRoute(delivery)
    expect(assertDeliveryResume(h.before,h.current,h.calls,h.instance,delivery,names,h.log,'forced-before-start','next_step')).toBe(h.resume)
  })
  test('forced busy_send resume followed by the real covered reconnect still rejects extra Launches', () => {
    const h = forcedRoute('busy_send')
    const pause = { at: h.base + 30, words: ['pause', '--instance-id', h.instance, '--only-if-waiting'] }
    const reconnect = { at: h.base + 31, words: ['resume', '--instance-id', h.instance, '--delivery', 'busy_send'] }
    expect(() => assertDeliveryResume(h.before, h.current, [h.fresh, h.resume, h.probe, pause, reconnect],
      h.instance, 'busy_send', names, h.log, 'forced-before-start', 'next_step')).toThrow('resume proof has extra Launches')
  })
  test('busy_send server-start proves one resume after its bound collision probe', () => {
    const h = forcedRoute('busy_send')
    const resume = { ...h.resume, at: h.base + 30 }
    expect(assertDeliveryResume(h.before, h.current, [h.fresh, h.probe, resume], h.instance,
      'busy_send', names, h.log, 'server-start', 'next_step')).toBe(resume)
  })
  test.each(['absent collision','foreign collision','collision before probe','collision after observation','collision overlaps probe','collision overlaps observation',
    'missing final bound','nonfinite final bound','reuse flag','equals reuse flag','wrong template','wrong delivery','two probes','two resumes',
    'probe before resume','spawn without resume','changed session','changed path','stale boundary','server-start with trailing probe'])(
    'AU2-1 forced route rejects %s',mode=>{
      const h=forcedRoute()
      if(mode==='absent collision') h.log=''
      if(mode==='foreign collision') h.log=h.line(undefined,'foreign')
      if(mode==='collision before probe') h.log=h.line(h.base+23)
      if(mode==='collision after observation') h.log=h.line(h.base+42)
      if(mode==='collision overlaps probe') h.log=h.line(h.base+24)
      if(mode==='collision overlaps observation') h.log=h.line(h.base+40)
      if(mode==='missing final bound') delete h.current.fixture_observed_at_ms
      if(mode==='nonfinite final bound') h.current.fixture_observed_at_ms=NaN
      if(mode==='reuse flag') h.probe.words.push('--reuse-finished')
      if(mode==='equals reuse flag') h.probe.words.push('--reuse-finished=false')
      if(mode==='wrong template') h.probe.words[h.probe.words.indexOf('--template')+1]='foreign-template'
      if(mode==='wrong delivery') h.probe.words[h.probe.words.indexOf('--delivery')+1]='busy_send'
      if(mode==='two probes') h.calls.push({...h.probe,at:h.base+36})
      if(mode==='two resumes') h.calls.push({...h.resume,at:h.base+36})
      if(mode==='probe before resume') {h.probe.at=h.base+15;h.log=h.line(h.base+16);h.calls=[h.fresh,h.probe,h.resume,h.get,h.reconnect,h.enter]}
      if(mode==='spawn without resume') h.calls=h.calls.filter(c=>c!==h.resume)
      if(mode==='changed session') h.current.session_id='foreign-session'
      if(mode==='changed path') h.current.jsonl_path='/scratch/foreign.jsonl'
      if(mode==='stale boundary') h.before.fixture_observed_at_ms=h.base
      const prove=()=>assertDeliveryResume(h.before,h.current,h.calls,h.instance,'typed',names,h.log,
        mode==='server-start with trailing probe'?'server-start':'forced-before-start')
      if(mode==='spawn without resume') expect(prove).toThrow('fresh fallback cannot prove a resume')
      else expect(prove).toThrow()
    })
  test('AU2-1 forced keyword rejects test-101 probe-before-resume ordering',()=>{
    const h=collisionRoute(),after={...h.current,fixture_observed_at_ms:h.base+30}
    expect(()=>assertDeliveryResume(h.before,after,h.calls,h.instance,'busy_send',names,h.log,'forced-before-start','next_step')).toThrow()
  })
  test('AU2-1 CLI route is declared explicitly rather than inferred from Typed delivery',async()=>{
    const root=mkdtempSync(join(tmpdir(),'forced-route-cli-')),h=forcedRoute()
    const before=join(root,'before.json'),after=join(root,'after.json'),shim=join(root,'shim.log')
    h.current.jsonl_path=join(root,'native-session.jsonl');h.before.jsonl_path=h.current.jsonl_path
    writeFileSync(h.current.jsonl_path,'');writeFileSync(before,JSON.stringify(h.before));writeFileSync(after,JSON.stringify(h.current))
    writeFileSync(join(root,'server.log'),h.log)
    writeFileSync(shim,h.calls.map((c,i)=>`call\t${(c.at/1000).toFixed(6)}\t${i+1}\t1\tbun\t${c.words.map(w=>w.replaceAll(' ','\\ ')).join(' ')}`).join('\n')+'\n')
    const run=(route:string[])=>runFixture('fixtures/real-case-assertions.ts',['delivery-resume',root,'seed',shim,root,before,after,'typed',...route])
    try {
      expect(await run(['forced-before-start'])).toMatchObject({code:0,err:[]})
      expect((await run([])).code).toBe(1)
    } finally {rmSync(root,{recursive:true,force:true})}
  })

  const realScenario = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
  test.each(['next_step', 'after_turn'])('test-101 forwards fresh %s and confirmed recovery timing to each lifecycle check', timing => {
    const root = mkdtempSync(join(tmpdir(), 'test101-timing-'))
    const script = readFileSync(join(import.meta.dir, 'real-agent/test-101-fmk-real-busy.sh'), 'utf8')
    const lines = script.match(/^(?:TIMING=|NEXT_TIMING=|case_check delivery-(?:launch|resume)\b).*$/gm) ?? []
    expect(lines).toHaveLength(6)
    try {
      const result = spawnSync('bash', ['-c', [
        'set -euo pipefail', 'SCENARIO_ROOT="$HOME"',
        'case_check() { printf "%s\\t%s\\n" "$1" "${!#}"; }', ...lines,
      ].join('\n'), 'test101-timing', timing], { encoding: 'utf8', timeout: 2000,
        env: hostSafeChildEnv(root, { tools: ['bash'] }) })
      const next = timing === 'next_step' ? 'after_turn' : 'next_step'
      expect(result.status).toBe(0); expect(result.stderr).toBe('')
      expect(result.stdout).toBe(`delivery-launch\t${timing}\ndelivery-resume\t${next}\ndelivery-resume\t${next}\n`)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  const resumeSteps = ['seed_sent', 'seed_completed', 'idle', 'stop_server_done']
  const forcedSteps = ['seed_stopped', 'driver_start', 'driver_done', 'idle_after_resume']
  const finalSteps = ['start_server_done', 'launch_observed', 'assertions_done']
  const steps = (output: string) => output.split('\n').filter(line => line.startsWith('recorded: resume step='))
    .map(line => /^recorded: resume step=(\w+) at_ms=\d+$/.exec(line)?.[1])
  const resumeHelpers = ['_real_resume_step', '_real_resume_driver', 'real_prove_resume'].map(name =>
    realScenario.match(new RegExp('^' + name + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'))![0]).join('\n')
  const boundedDriverStub = `
_scenario_register_state_dir() { :; }
_scenario_cscb_after() { :; }
_scenario_cscb_bounded() {
  _SCENARIO_BOUNDED_RC=0; _SCENARIO_BOUNDED_TIMED_OUT=false
  driver_stub "\${@:4}" >"$2" 2>&1 || _SCENARIO_BOUNDED_RC=$?
}`
  test.each([undefined, 'forced-before-start', 'server-start', 'invalid-route'])(
    'resume helper declares route %s and calls only the selected resume owner', route => {
      const root = mkdtempSync(join(tmpdir(), 'resume-owner-'))
      try {
        writeFileSync(join(root, 'server.log'), '')
        const program = `set -euo pipefail
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf 'FAIL: %s\\n' "$*" >&2; exit 1; }
real_instance() { printf 'cscb_%s' "$1"; }
real_ad() { printf '{}\\n'; }
real_ad_input() { :; }
wait_until() { :; }
real_wait_idle() { printf 'idle\\n' >> "$HOME/calls"; }
stop_server() { printf 'stop:%s\\n' "$*" >> "$HOME/calls"; }
_real_wait_seed_stopped() { printf 'wait:%s\\n' "$1" >> "$HOME/calls"; }
REAL_LAUNCH_WAIT_S=3
_scenario_now_ms() { printf 123; }
driver_stub() { printf 'forced\\n' >> "$HOME/calls"; printf 'DRIVER: FORCED resume called=true action=resumed control\\n'; }
start_server() { printf 'start:%s\\n' "$*" >> "$HOME/calls"; }
real_wait_launch() { printf 'connection:%s\\n' "$*" >> "$HOME/calls"; }
jq() { printf '{}\\n'; }
bun() { if [[ "$2" == delivery-resume ]]; then printf 'route:%s timing:%s\\n' "${'${10}'}" "${'${11}'}" >> "$HOME/calls"; fi; }
${boundedDriverStub}
${resumeHelpers}
real_prove_resume seed ${route === 'server-start' ? 'busy_send' : 'typed'} ${route ?? ''} ${route === 'server-start' ? 'after_turn' : ''}
`
        const result = spawnSync('/bin/bash', ['-c', program], { encoding: 'utf8', timeout: 5000,
          env: hostSafeChildEnv(root, { tools: ['wc', 'grep', 'mkdir', 'rm'], extras: { SCENARIO_ROOT: root, SCENARIO_FIXTURES: root,
            SLACK_STATE_DIR: root, SCENARIO_AD_SHIM_LOG: join(root, 'shim'), REAL_NAME: 'seed', REAL_CHANNEL: 'seed', REAL_WORK: root } }) })
        expect(result.error).toBeUndefined()
        if (route === 'invalid-route') {
          expect(result.status).toBe(1); expect(result.stderr).toBe('FAIL: invalid resume proof route\n')
          expect(existsSync(join(root, 'calls'))).toBe(false)
        } else {
          expect(result.status).toBe(0); expect(result.stderr).toBe('')
          expect(steps(result.stdout)).toEqual([...resumeSteps, ...(route === 'server-start' ? [] : forcedSteps), ...finalSteps])
          expect(readFileSync(join(root, 'calls'), 'utf8')).toBe('idle\nstop:--stop-bots\n'
            + (route === 'server-start' ? '' : 'wait:cscb_seed\nforced\nidle\n')
            + 'start:--live\nconnection:seed  0\nroute:' + (route ?? 'forced-before-start') + ' timing:' + (route === 'server-start' ? 'after_turn' : '') + '\n')
        }
      } finally { rmSync(root, { recursive: true, force: true }) }
    })
  // Normally under 100 ms here. Allow 5 s for CLI exit, 4 s each for EOF,
  // accept and probe, and 5 s for the later call. Even a child started at
  // the CLI deadline hits its 25 s backstop with 6 s left for reaping.
  const resumeShimControlMs = 36_000
  test('forced resume shim returns both streams at CLI exit while a detached descendant lives', () => {
    const home = mkdtempSync(join(tmpdir(), 'resume-shim-'))
    try {
      const capture = join(home, 'agent-director-shim.log.forced-resume')
      mkdirSync(capture, { mode: 0o700 })
      writeFileSync(join(home, 'agent-director'), readFileSync(join(import.meta.dir, 'integration/fixtures/agent-director-shim.sh')), { mode: 0o700 })
      // Inherit any extra pipe writers the shim passed to AD. Hold them
      // until the caller closes its socket (including on caller death).
      writeFileSync(join(home, 'agent-director.real'), `#!/usr/bin/python3 -I
import os, signal, socket, subprocess, sys
if sys.argv[-1] == "hold":
    signal.alarm(25)
    with socket.socket(socket.AF_UNIX) as gate:
        gate.connect("release.sock")
        if gate.recv(1) == b"?":
            gate.sendall(b"D" if os.getsid(0) == os.getpid() else b"N")
            gate.recv(1)
    sys.exit(0)
if sys.argv[-1] == "later":
    print("later")
    sys.exit(0)
subprocess.Popen([__file__, "hold"], start_new_session=True, close_fds=False,
                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('{"instance_id":"seed"}')
print("diagnostic", file=sys.stderr, end="")
sys.exit(17)
`, { mode: 0o700 })
      // A private subreaper owns the detached child, the shim observer and
      // any leaked helpers. Only a reply to the post-EOF probe proves the
      // child is still alive. Report observations after unconditional cleanup.
      const caller = `
import ctypes, json, os, socket, subprocess
assert ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) == 0  # PR_SET_CHILD_SUBREAPER
listener = socket.socket(socket.AF_UNIX)
listener.bind("release.sock")
listener.listen(1)
listener.settimeout(4)
gate = status = out = err = later = None
eof = False
probe = b""
command = ["./agent-director", "--store-path", "fake", "resume", "--instance-id"]
cli = subprocess.Popen(command + ["seed"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
try:
    try:
        status = cli.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    if status is not None:
        try:
            out, err = cli.communicate(timeout=4)
            eof = True
        except subprocess.TimeoutExpired:
            pass
        try:
            gate, _ = listener.accept()
            gate.settimeout(4)
            gate.sendall(b"?")
            probe = gate.recv(1)
        except OSError:
            pass
    if eof and probe == b"D":
        result = subprocess.run(command + ["later"], capture_output=True, text=True, timeout=5)
        later = [result.returncode, result.stdout, result.stderr]
finally:
    if gate is not None:
        gate.close()
    listener.close()
    if cli.poll() is None:
        cli.kill()
    cli.wait()
    try:
        while True:
            os.wait()
    except ChildProcessError:
        pass
print(json.dumps(dict(status=status, eof=eof, alive=bool(probe), detached=probe == b"D",
                      out=out, err=err, later=later)))
`
      const result = spawnSync('/usr/bin/python3', ['-I', '-c', caller], {
        cwd: home, encoding: 'utf8', timeout: resumeShimControlMs, killSignal: 'SIGKILL', env: hostSafeChildEnv(home, { tools: [] }),
      })
      expect(result.error).toBeUndefined()
      expect(result.status, result.stderr).toBe(0)
      const observed = JSON.parse(result.stdout)
      expect(observed.status, 'CLI did not exit within 5 s').not.toBeNull()
      expect(observed.eof, `CLI exited but caller did not reach stdout and stderr EOF within 4 s (descendant alive=${observed.alive})`).toBe(true)
      expect(observed.alive, 'descendant did not answer the liveness probe').toBe(true)
      expect(observed.detached, 'descendant did not start its own session').toBe(true)
      expect(observed.status).toBe(17)
      const streams = { stdout: '{"instance_id":"seed"}\n', stderr: 'diagnostic' }
      expect([observed.out, observed.err]).toEqual([streams.stdout, streams.stderr])
      expect(observed.later).toEqual([0, 'later\n', ''])
      for (const [name, bytes] of Object.entries(streams)) {
        const path = join(capture, 'reply', name)
        expect(readFileSync(path, 'utf8')).toBe(bytes)
        expect(statSync(path).mode & 0o777).toBe(0o600)
      }
    } finally { rmSync(home, { recursive: true, force: true }) }
  }, resumeShimControlMs + 5_000)
  // The actual watchdog has a 5 s TERM grace after our 1 s deadline. Bound
  // the shell separately and allow Bun another 3 s to drain and clean up.
  const driverControlMs = 12_000
  test.each(['hang', 'exit', 'exit124'] as const)('forced resume driver diagnostic on %s', mode => {
    const root = mkdtempSync(join(tmpdir(), 'resume-watchdog-'))
    try {
      const shared = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
      const watchdog = ['_scenario_cscb_bounded', '_scenario_poll_until', '_scenario_now_ms', 'pid_alive', '_scenario_pid_gone']
        .map(name => shared.match(new RegExp('^' + name + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'))![0]).join('\n')
      const secret = fakeToken('', 'driver')
      const launch = '[slack] forced-launch: forced resume of "seed" (key=seed) — no row state decides it (a test seam for tests/integration/fixtures/fmk-driver.ts)'
      for (const dir of ['bin', 'capture', 'integration/fixtures', 'real-agent', 'proc/91']) mkdirSync(join(root, dir), { recursive: true })
      writeFileSync(join(root, 'proc/stat'), 'btime 1700000000\n')
      writeFileSync(join(root, 'proc/91/stat'), `91 (tee) S 42 40 ${'0 '.repeat(16)}10000 0\n`)
      writeFileSync(join(root, 'proc/91/cmdline'), fakeToken('', 'args'))
      writeFileSync(join(root, 'bin/agent-director.real'), `#!/bin/bash
printf '%s\\n' "$*" >> "$HOME/ad-calls"
if [[ "$MODE" == exit124 ]]; then exec sleep 20; fi
printf '%s\\n' '{"instance_id":"cscb_seed","state":"pending","extra_env":{"A":"${fakeToken('', 'env')}"},"agent_args":["${fakeToken('', 'args')}"]}'
`, { mode: 0o700 })
      // Exercise the image collector against a synthetic process table only.
      writeFileSync(join(root, 'real-agent/real-debug-log.ts'), `
import { resumeDiagnostics } from ${JSON.stringify(join(import.meta.dir, 'real-agent/real-debug-log.ts'))}
if (process.argv[2] !== 'resume') process.exit(2)
console.log(resumeDiagnostics(process.argv[3], Number(process.argv[4]), process.env, process.env.HOME + '/proc', 1_700_000_123_450))
`)
      const program = `set -euo pipefail
SCENARIO_FMK=1; SCENARIO_POLL_S=0.05; _SCENARIO_CLK_TCK=100
REAL_LAUNCH_WAIT_S=1; REAL_NAME=seed; REAL_CHANNEL=seed; REAL_WORK="$HOME"
SCENARIO_AD_ROOT="$HOME"; SCENARIO_FIXTURES="$HOME/integration/fixtures"; SLACK_STATE_DIR="$HOME/state"
require_scenario_home() { :; }
fail() { printf 'FAIL: %s\\n' "$*" >&2; exit 1; }
_scenario_register_state_dir() { :; }
_scenario_cscb_after() { :; }
_scenario_cscb_exec() {
  [[ "$1" == run && "$*" == *" DRIVER_AGENT_DELIVERY=typed "*" bun $SCENARIO_FIXTURES/fmk-driver.ts resume" ]] || exit 9
  printf 'driver\\n' >> "$HOME/calls"
  printf 'DRIVER_FAIL: fixture %s\\n' "$TEST_SECRET"
  printf '%s\\n' '${launch}' >&2
  printf 'TypeError: resume failed for %s\\n    at resume()\\xc2\\x9b2K\\rtokens: injected' "$TEST_SECRET" >&2
  if [[ "$MODE" == exit124 ]]; then exit 124; fi
  printf '\\n' >&2
  mkdir "$HOME/capture/reply"
  printf '{"instance_id":"cscb_seed","pre_trust":"ok"}\\n' > "$HOME/capture/reply/stdout"
  printf '{"err_name":"ErrTmuxUnresponsive","err_description":"%s"}\\n' "$TEST_SECRET" > "$HOME/capture/reply/stderr"
  printf 'DRIVER_FAIL: %040000d\\n' 0
  if [[ "$MODE" == exit ]]; then exit 7; fi
  trap '' TERM
  exec sleep 20
}
kill() {
  if [[ "$1" != -0 ]]; then printf '%s\\n' "$1" >> "$HOME/calls"; fi
  builtin kill "$@"
}
${watchdog}
${resumeHelpers}
_real_resume_driver cscb_seed "$HOME/capture" typed
printf 'unexpected success\\n'
`
      const result = spawnSync('/bin/bash', ['-c', program], {
        encoding: 'utf8', timeout: driverControlMs, killSignal: 'SIGKILL',
        env: hostSafeChildEnv(root, { tools: ['bun', 'mkdir', 'sleep', 'date', 'sed', 'timeout'], extras: { MODE: mode, TEST_SECRET: secret } }),
      })
      expect(result.error).toBeUndefined()
      assertNoLeak([result.stdout, result.stderr])
      expect(result.status).toBe(1)
      expect(steps(result.stdout)).toEqual(['driver_start', 'driver_done'])
      expect(readFileSync(join(root, 'calls'), 'utf8')).toBe(mode === 'hang' ? 'driver\n-TERM\n-KILL\n' : 'driver\n')
      expect(readFileSync(join(root, 'ad-calls'), 'utf8')).toBe('get --instance-id cscb_seed\n')
      const error = result.stderr, rc = mode === 'exit' ? 7 : 124
      expect(error).toMatch(new RegExp(`recorded: forced resume driver rc=${rc} elapsed_ms=([0-9]+) timed_out=${mode === 'hang'}`))
      // The production seam logs before awaiting resume. Keep that evidence
      // and arbitrary runtime errors even without a final newline (exit124).
      expect(error).toContain([
        'recorded: resume resume-driver.out DRIVER_FAIL: fixture [redacted]',
        'recorded: resume resume-driver.out ' + launch,
        'recorded: resume resume-driver.out TypeError: resume failed for [redacted]',
        'recorded: resume resume-driver.out     at resume()?2K?tokens: injected',
      ].join('\n') + '\n')
      expect(error).toContain('pid ppid pgid stat etimes comm\n91 42 40 S 23 tee\n')
      if (mode === 'exit124') {
        // An independent timeout in the diagnostic read cannot change the
        // meaning of a driver's own exit 124 or suppress the failure block.
        expect(error).toContain('recorded: resume AD get failed rc=124')
        for (const file of ['stdout', 'stderr']) expect(error).toContain('reply/' + file + ' [absent]')
      } else {
        expect(error).toContain('get.json {"instance_id":"cscb_seed","state":"pending"}')
        expect(error).toContain('reply/stdout {"instance_id":"cscb_seed","pre_trust":"ok"}')
        expect(error).toContain('reply/stderr {"err_name":"ErrTmuxUnresponsive","err_description":"[redacted]"}')
        expect(error).toContain('resume-driver.out [truncated]')
        expect(error.length).toBeLessThan(2048)
      }
      expect(error.trimEnd().split('\n').at(-1)).toBe(mode === 'hang'
        ? 'FAIL: forced resume driver did not finish within 1s' : 'FAIL: forced resume driver failed rc=' + rc)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }, driverControlMs + 3000)
  const assertionsSource = readFileSync(join(import.meta.dir, 'integration/fixtures/real-case-assertions.ts'), 'utf8')
  const launchBranch = assertionsSource.indexOf("} else if(command==='delivery-launch'")
  const answerBranch = assertionsSource.indexOf("} else if(command==='covered-answer')", launchBranch)
  expect(launchBranch).toBeGreaterThan(0); expect(answerBranch).toBeGreaterThan(launchBranch)
  const lifecycleBranches = assertionsSource.slice(launchBranch, answerBranch).replace(/^} else /, '') + '}'
  // The seed send goes through main's guarded real_ad_input (b.dpv); run the real helper.
  const seedHelpers = ['real_ad_input', '_real_resume_seed_completed'].map(name => {
    const matches = [...realScenario.matchAll(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'gm'))]
    expect(matches).toHaveLength(1)
    return matches[0]![0]
  }).concat(resumeHelpers, boundedDriverStub).join('\n')
  const stoppedHelper = realScenario.match(/^_real_wait_seed_stopped\(\) \{[\s\S]*?^\}/m)![0]
  const refusal = {
    'never-gone': 'timed out', 'late-gone': 'timed out', 'not-ended': 'timed out',
    'wrong-session': 'lost the seeded conversation', 'wrong-path': 'lost the seeded conversation',
    'wrong-instance': 'lost the seeded conversation', 'get-error': 'could not read the stopped seed',
    'probe-error': 'could not verify old session absence', 'ambiguous': 'could not verify old session absence',
    'driver-refused': 'production forced resume failed', 'fresh-fallback': 'fresh fallback cannot prove a resume',
    'extra-resume': 'resume proof has extra Launches',
  }
  test.each([
    ...['complete', 'missing-seed', 'missing-completion'].flatMap(mode => ['typed', 'busy_send'].map(delivery => [mode, delivery])),
    ...Object.keys(refusal).map(mode => [mode, 'typed']),
  ])('forced resume from an initially null transcript: %s (%s)', (mode,delivery) => {
    const root = mkdtempSync(join(process.env.HOME!, 'resume-seed-control-'))
    const initial = { ...row(delivery!), instance_id: 'cscb_seed', jsonl_path: null }
    const current = { ...initial, jsonl_path: join(root, 'native.jsonl') }
    mkdirSync(join(root,'state'));writeFileSync(join(root,'state/server.log'),'')
    const seed = 'Return {"status":"ready"} and finish this setup turn.'
    const user = { path: current.jsonl_path, offset: 1, at: 1, kind: 'user', value: { type: 'user', sessionId: initial.session_id,
      ...(delivery === 'busy_send' ? { origin: { kind: 'task-notification', producer: 'session-task' }, version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION } : {}),
      message: { role: 'user', content: delivery === 'busy_send' ? claudeWakePrefix + '[agent-director: message 1 of 1]\n' + seed + claudeWakeSuffix : seed } } }
    const answer = { path: current.jsonl_path, offset: 2, at: 2, kind: 'assistant', value: { type: 'assistant', sessionId: initial.session_id,
      message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ready' }] } } }
    const entries = mode === 'missing-seed' ? [answer] : mode === 'missing-completion' ? [user] : [user, answer]
    writeFileSync(join(root, 'initial.json'), JSON.stringify(initial)); writeFileSync(join(root, 'current.json'), JSON.stringify(current))
    writeFileSync(join(root, 'entries.json'), JSON.stringify(entries))
    const bin = join(root, 'bin'), shimLog = join(bin, 'agent-director-shim.log')
    mkdirSync(bin)
    const secret = fakeToken('', 'resume'), description = 'private stopping detail ' + secret
    const errorEnvelope = { err_name: 'ErrTmuxUnresponsive', err_description: description, err_details: { retry: false } }
    const driverLine = `DRIVER: FORCED resume called=true action=retrying counted=false latched=false error=${errorEnvelope.err_name} class=UNAVAILABLE description=${JSON.stringify(description)}`
    writeFileSync(join(root, 'refusal'), JSON.stringify(errorEnvelope) + '\n')
    writeFileSync(join(root, 'outcome'), driverLine + '\n')
    writeFileSync(join(bin, 'agent-director'), readFileSync(join(import.meta.dir, 'integration/fixtures/agent-director-shim.sh')), { mode: 0o700 })
    // Both the bounded direct reads and the shim's one resume reach only this
    // inert executable. The first row is still live, then two panes linger.
    writeFileSync(join(bin, 'agent-director.real'), `#!/bin/bash
[[ -f "$HOME/stopped" ]] || exit 7
printf '%s\\n' "$*" >> "$HOME/checks"
case "$*" in
  'get --instance-id cscb_seed')
    if [[ ! -e "$HOME/checked" || "$MODE" == not-ended ]]; then
      : > "$HOME/checked"; cat "$HOME/current.json"; exit
    fi
    case "$MODE" in
      get-error) exit 1 ;;
      wrong-session) jq '.state="ended" | .session_id="other"' "$HOME/current.json" ;;
      wrong-path) jq '.state="ended" | .jsonl_path="other"' "$HOME/current.json" ;;
      wrong-instance) jq '.state="ended" | .instance_id="other"' "$HOME/current.json" ;;
      *) jq '.state="ended"' "$HOME/current.json" ;;
    esac ;;
  'read-pane --instance-id cscb_seed --n-lines 1')
    gone='{"err_name":"ErrTmuxCaptureFailed","err_description":"session absent"}'
    case "$MODE" in
      probe-error) printf '%s\\n' '{"err_name":"ErrTmuxUnresponsive","err_description":"ErrTmuxCaptureFailed"}' >&2; exit 1 ;;
      ambiguous) printf '%s\\n' "$gone" "$gone" >&2; exit 1 ;;
      late-gone) : > "$HOME/expired"; printf '%s\\n' "$gone" >&2; exit 1 ;;
    esac
    if [[ ! -e "$HOME/first" ]]; then : > "$HOME/first"
    elif [[ ! -e "$HOME/second" ]]; then : > "$HOME/second"
    elif [[ "$MODE" != never-gone ]]; then printf '%s\\n' "$gone" >&2; exit 1; fi
    printf 'opaque-pane-must-be-discarded\\n' ;;
  '--store-path fake resume --instance-id cscb_seed --delivery '*)
    if [[ "$MODE" == driver-refused ]]; then cat "$HOME/refusal" >&2; exit 1; fi
    printf '{"instance_id":"cscb_seed"}\\n' ;;
  *) exit 7 ;;
esac
`, { mode: 0o700 })
    // Run the actual setup/poll helpers with inert AD and production observers.
    // A transcript and a refreshed row become available only on the one seed send.
    writeFileSync(join(root, 'observe.ts'), `
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { assertDeliveryLaunch, assertDeliveryResume, assertCompletedResumeSeed } from ${JSON.stringify(join(import.meta.dir, 'integration/fixtures/real-case-assertions.ts'))}
import { AGENT_DELIVERY_TEMPLATE_NAMES as names } from ${JSON.stringify(join(import.meta.dir, '../src/agent-director-client.ts'))}
import { shimCommand } from ${JSON.stringify(join(import.meta.dir, 'integration/fixtures/transcript-receipts.ts'))}
const [command,state,key,,, arg='', arg2='', arg3='', arg4='', arg5=''] = process.argv.slice(3)
function check(value:unknown, reason:string): asserts value { if(!value) throw Error(reason) }
const delivery=${JSON.stringify(delivery)},callPath=${JSON.stringify(join(root,'lifecycle-calls.json'))}
const ownCall=(verb:string,at:number)=>({at,words:[verb,'--instance-id','cscb_'+key,'--delivery',delivery,...(delivery==='busy_send'?['--send-mode','steer_turn']:[]),...(verb==='spawn'?['--template',names[delivery as keyof typeof names]]:[])]})
const calls=()=>command==='delivery-launch'?[ownCall('spawn',500)]:JSON.parse(readFileSync(callPath,'utf8'))
if(command==='record-resume') {
  const launches = process.env.MODE === 'fresh-fallback' ? [ownCall('spawn',1100)] : [ownCall('resume',1100)]
  if (process.env.MODE === 'extra-resume') launches.push(ownCall('resume',1150))
  writeFileSync(callPath,JSON.stringify(launches))
  console.log('DRIVER: FORCED resume called=true action=resumed control')
} else if(command==='record-start') {
  const rows=calls();rows.push(ownCall('spawn',1200),{at:1400,words:['get','--instance-id','cscb_'+key]})
  if(delivery==='typed') rows.push({at:1500,words:['send-keys','--instance-id','cscb_'+key,'--text','/mcp reconnect slack-channel-router','--no-enter']},
    {at:1600,words:['send-keys','--instance-id','cscb_'+key,'--key','Enter']})
  writeFileSync(callPath,JSON.stringify(rows))
  appendFileSync(join(state!,'server.log'),'[1970-01-01T00:00:01.300Z] [slack] spawnForPersona: ErrInstanceIdCollision for "seed" (key=seed) — fetching current state'+'\\n')
} else {

const entries = async () => JSON.parse(readFileSync(${JSON.stringify(join(root, 'entries.json'))},'utf8'))
// Only the exact observer branches are extracted. Their AD/transcript inputs
// are inert records; the guarded integration entrypoint is never executed.
${lifecycleBranches}
}
`)
    const code = `set -euo pipefail
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf '%s\\n' "$*" >&2; exit 1; }
real_instance() { printf 'cscb_%s' "$1"; }
clock=0; SCENARIO_POLL_S=inert
_scenario_now_ms() { if [[ -e "$HOME/expired" ]]; then printf 30000; else printf '%s' "$clock"; fi; }
sleep() { clock=$((clock + 6000)); }
real_ad() {
  case "$1" in
    get) if [[ -f "$SCENARIO_ROOT/sent" ]]; then cat "$SCENARIO_ROOT/current.json"; else cat "$SCENARIO_ROOT/initial.json"; fi ;;
    send-keys) [[ "$*" == *'--text Return {"status":"ready"} and finish this setup turn.' ]] || exit 2
      printf 'seed\\n' >> "$SCENARIO_ROOT/sent"
      printf '%s\\n' '{}' > "$SCENARIO_ROOT/native.jsonl" ;;
    *) exit 2 ;;
  esac
}
bun() { command bun "$SCENARIO_ROOT/observe.ts" "$@"; }
wait_until() { shift 2; "$@" || "$@"; }
real_wait_idle() { :; }
stop_server() { [[ -s "$SCENARIO_ROOT/resume-before.json" ]]; printf 'stopped\\n' > "$SCENARIO_ROOT/stopped"; }
REAL_LAUNCH_WAIT_S=3
driver_stub() {
  [[ "$*" == *" DRIVER_AGENT_DELIVERY=${delivery} "* && "\${!#}" == resume ]] || exit 7
  local rc=0
  "$HOME/bin/agent-director" --store-path fake resume --instance-id cscb_seed --delivery ${delivery} >"$HOME/client.out" 2>"$HOME/client.err" || rc=$?
  if (( rc == 1 )); then cat "$HOME/outcome"; return; fi
  (( rc == 0 )) || exit 7
  bun observer record-resume "$SLACK_STATE_DIR" seed shim root
}
start_server() { printf 'started\\n' > "$SCENARIO_ROOT/started"; bun observer record-start "$SLACK_STATE_DIR" seed shim root; }
real_wait_launch() { :; }
# Deterministic observation clock; retain the real jq row transformation.
jq() {
  if [[ "$1" == '. + {fixture_observed_at_ms:(now*1000)}' ]]; then
    if [[ -f "$SCENARIO_ROOT/started" ]]; then command jq '. + {fixture_observed_at_ms:2000}' "$2"
    else command jq '. + {fixture_observed_at_ms:1000}' "$2"; fi
  else command jq "$@"; fi
}
${seedHelpers}
${stoppedHelper}
real_prove_resume seed ${delivery} forced-before-start next_step
`
    try {
      const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 4000,
        env: hostSafeChildEnv(root, { tools: ['bash', 'bun', 'cat', 'jq', 'grep', 'wc', 'mktemp', 'rm', 'mkdir', 'timeout'], extras: { SCENARIO_ROOT: root, SCENARIO_FIXTURES: root,
          TMPDIR: root, MODE: mode!, SCENARIO_AD_ROOT: root, SLACK_STATE_DIR: join(root,'state'), SCENARIO_AD_SHIM_LOG: shimLog,
          CSCB_PKG_DIR: join(import.meta.dir, '..'), REAL_NAME: 'seed', REAL_CHANNEL: 'seed', REAL_WORK: root } }) })
      expect(result.error).toBeUndefined()
      assertNoLeak([result.stdout, result.stderr])
      expect(result.stdout + result.stderr).not.toContain('opaque-pane-must-be-discarded')
      expect(existsSync(join(root, 'sent')), result.stderr).toBe(true)
      expect(readFileSync(join(root, 'sent'), 'utf8')).toBe('seed\n')
      expect(existsSync(current.jsonl_path)).toBe(true)
      expect(JSON.parse(readFileSync(join(root, 'resume-identity.json'),'utf8')).jsonl_path).toBeNull()
      expect({status:result.status,stderr:mode==='complete'?result.stderr:''}).toEqual({status:mode==='complete'?0:1,stderr:''})
      const seeded = mode !== 'missing-seed' && mode !== 'missing-completion'
      expect(existsSync(join(root, 'stopped'))).toBe(seeded)
      expect(existsSync(join(root, 'resume-before.json'))).toBe(seeded)
      const launched = ['complete', 'fresh-fallback', 'extra-resume', 'driver-refused'].includes(mode!)
      if (seeded) {
        const checks = readFileSync(join(root, 'checks'), 'utf8').trim().split('\n')
        const get = 'get --instance-id cscb_seed', probe = 'read-pane --instance-id cscb_seed --n-lines 1'
        if (launched) expect(checks).toEqual([get, get, probe, get, probe, get, probe,
          '--store-path fake resume --instance-id cscb_seed --delivery ' + delivery])
        else {
          expect(checks.every(c => c === get || c === probe)).toBe(true)
          expect(existsSync(join(root, 'started'))).toBe(false)
          if (mode === 'not-ended') expect(checks).toEqual(Array(5).fill(get))
          else if (mode === 'never-gone') expect(checks).toEqual([get, get, probe, get, probe, get, probe, get, probe])
          else expect(checks).toEqual(['probe-error', 'ambiguous', 'late-gone'].includes(mode!) ? [get, get, probe] : [get, get])
        }
      }
      if (mode === 'complete') {
        expect(result.stderr).toBe('')
        expect(result.stdout).not.toContain('recorded: forced resume driver')
        expect(steps(result.stdout)).toEqual([...resumeSteps, ...forcedSteps, ...finalSteps])
        const before = JSON.parse(readFileSync(join(root, 'resume-before.json'), 'utf8'))
        expect(before.jsonl_path).toBe(current.jsonl_path); expect(before.session_id).toBe(initial.session_id)
        expect(before.fixture_observed_at_ms).toBeGreaterThan(0)
        const after=JSON.parse(readFileSync(join(root,'resume-after.json'),'utf8'))
        expect(after.fixture_observed_at_ms).toBe(2000)
        expect(after.session_id).toBe(initial.session_id); expect(after.jsonl_path).toBe(current.jsonl_path)
        expect(readFileSync(join(root, 'client.out'), 'utf8')).toBe('{"instance_id":"cscb_seed"}\n')
        expect(readFileSync(join(root, 'client.err'), 'utf8')).toBe('')
        expect(JSON.parse(readFileSync(join(root,'lifecycle-calls.json'),'utf8')).map((c:any)=>c.words[0]))
          .toEqual(delivery==='typed'?['resume','spawn','get','send-keys','send-keys']:['resume','spawn','get'])
        expect(() => assertCompletedResumeSeed(initial, { ...current, session_id: 'foreign' }, entries, 'cscb_seed', seed)).toThrow()
      } else if (!seeded) expect(result.stderr).toContain(mode === 'missing-seed' ? 'setup input missing' : 'setup turn incomplete')
      else expect(result.stderr).toContain(refusal[mode as keyof typeof refusal])
      if (mode === 'driver-refused') {
        expect(existsSync(join(root, 'started'))).toBe(false)
        expect(readFileSync(join(root, 'client.out'), 'utf8')).toBe('')
        expect(readFileSync(join(root, 'client.err'), 'utf8') === JSON.stringify(errorEnvelope) + '\n').toBe(true)
        const directory = join(root, 'evidence')
        captureScenarioEvidence({ directory, shimLog, stateDirs: [join(root, 'state')] }, { TEST_SECRET: secret })
        assertNoLeak(writtenFile(directory))
        for (const file of ['resume-driver.out', 'resume-ad.stderr', 'resume-ad.stdout']) {
          expect(statSync(join(directory, file)).mode & 0o777).toBe(0o600)
        }
        expect(readFileSync(join(directory, 'resume-driver.out'), 'utf8')).toBe(driverLine.replace(secret, '[redacted]') + '\n')
        expect(readFileSync(join(directory, 'resume-ad.stderr'), 'utf8')).toBe(JSON.stringify(errorEnvelope).replace(secret, '[redacted]') + '\n')
        expect(readFileSync(join(directory, 'resume-ad.stdout'), 'utf8')).toBe('')
        expect(readFileSync(join(directory, 'agent-director-shim.log'), 'utf8')).not.toContain('private stopping detail')
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['old-only','other-key-only','same-key-immediate','same-key-after-poll','other-then-own'])(
    'AU2-2 forced resume gates the first workload on the post-stop connection: %s',mode=>{
      const root=mkdtempSync(join(tmpdir(),'forced-connection-cursor-'))
      mkdirSync(join(root,'state'))
      writeFileSync(join(root,'state/server.log'),'[1970-01-01T00:00:00.000Z] [slack] Session connected: persona "seed" (key=seed)\n')
      const pollingSource=readFileSync(join(import.meta.dir,'integration/lib/scenario.sh'),'utf8')
      const polling=['_scenario_poll_until','_scenario_check_timeout','wait_until'].map(name=>{
        const found=pollingSource.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`,'m'))
        expect(found).not.toBeNull();return found![0]
      }).join('\n')
      const connected=realScenario.match(/^_real_connected\(\) \{[\s\S]*?^\}/m)![0].replace('_real_connected()','_cursor_connected()')
      const waitLaunch=realScenario.match(/^real_wait_launch\(\) \{[\s\S]*?^\}/m)![0]
      const program=`set -euo pipefail
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf 'FAIL: %s\\n' "$*" >&2; exit 1; }
real_instance() { printf 'cscb_%s' "$1"; }
real_ad() { if [[ "$1" == status ]]; then printf '%s\\n' '{"state":"waiting"}'; else printf '%s\\n' '{"instance_id":"cscb_seed","agent":"claude","state":"waiting","session_id":"same-session","jsonl_path":"native.jsonl","busy_send":"not_covered"}'; fi; }
bun() { :; }
real_wait_idle() { :; }
stop_server() { :; }
driver_stub() { printf 'DRIVER: FORCED resume called=true action=resumed cursor-control\\n'; }
ready=0; polls=0; clock=0; observations=0
REAL_LAUNCH_WAIT_S=3; SCENARIO_POLL_S=inert
_scenario_now_ms() { printf '%s' "$clock"; }
connected_line() {
  printf '[1970-01-01T00:00:01.000Z] [slack] Session connected: persona "name" (key=%s)\\n' "$1" >> "$SLACK_STATE_DIR/server.log"
  printf 'CONNECTED:%s\\n' "$1"
  if [[ "$1" == seed ]]; then ready=1; fi
}
start_server() {
  case ${mode} in same-key-immediate) connected_line seed ;; other-key-only) connected_line foreign ;; esac
}
# Virtual polling only: execute the existing loop without any wall-clock sleep.
sleep() {
  polls=$((polls+1)); clock=$((clock+1000)); printf 'POLL:%s\\n' "$polls"
  case ${mode} in
    same-key-after-poll) if [[ "$polls" -eq 1 ]]; then connected_line seed; fi ;;
    other-then-own) if [[ "$polls" -eq 1 ]]; then connected_line foreign; elif [[ "$polls" -eq 2 ]]; then connected_line seed; fi ;;
  esac
}
${polling}
${connected}
_real_connected() { observations=$((observations+1)); printf 'OBSERVE:%s\\n' "$observations"; _cursor_connected "$@"; }
${waitLaunch}
${seedHelpers}
_real_wait_seed_stopped() { :; }
real_dm() { printf 'WORKLOAD\\n'; [[ "$ready" -eq 1 ]] || fail 'premature first workload push'; }
real_prove_resume seed typed
real_dm seed first-workload
`
      try {
        const r=Bun.spawnSync(['bash','-c',program],{env:hostSafeChildEnv(root,{tools:['bash','jq','grep','tail','wc','cat','mktemp','rm','mkdir'],extras:{
          SCENARIO_ROOT:root,SLACK_STATE_DIR:join(root,'state'),SCENARIO_FIXTURES:root,SCENARIO_AD_SHIM_LOG:join(root,'shim'),REAL_NAME:'seed',REAL_CHANNEL:'seed',REAL_WORK:root}}),stdout:'pipe',stderr:'pipe'})
        const out=r.stdout.toString(),err=r.stderr.toString(),completes=!['old-only','other-key-only'].includes(mode!)
        expect(r.exitCode).toBe(completes?0:1)
        if(completes) {
          expect(err).toBe('');expect(out.indexOf('WORKLOAD')).toBeGreaterThan(out.indexOf('CONNECTED:seed'))
          if(mode==='same-key-after-poll'||mode==='other-then-own') expect(out.indexOf('CONNECTED:seed')).toBeGreaterThan(out.indexOf('POLL:1'))
          if(mode==='other-then-own') expect(out.indexOf('CONNECTED:seed')).toBeGreaterThan(out.indexOf('CONNECTED:foreign'))
        } else {
          expect(err).toContain('real persona seed never launched/connected')
          expect(out).not.toContain('WORKLOAD');expect(out).toContain('POLL:1')
        }
      } finally {rmSync(root,{recursive:true,force:true})}
    })

  const source = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const templateDeclarations = ['_scenario_to_us', '_scenario_record_load', '_scenario_role_at', '_scenario_split_line',
    '_scenario_eval_words', '_scenario_decode_words', '_scenario_ad_verb', '_scenario_ad_id', '_scenario_in_window',
    '_scenario_read_log', '_scenario_cscb_ad_rows', '_scenario_us_text', '_scenario_template_life', '_scenario_template_window',
    '_scenario_log_mark', 'ad_shim_mark', 'matcher', '_scenario_scan', 'count_log', '_scenario_record_append',
    '_scenario_reload_mark', 'confirm_reload_with_marks', 'assert_paired_boot_templates']
    .map(name => source.match(new RegExp('^' + name + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'))![0]).join('\n')
  const templateSetup = `set -euo pipefail
require_scenario_home() { :; }
fail() { echo "$*" >&2; exit 1; }
_scenario_shim_diagnostic() { echo "$*" >&2; }
bun() { case "\${!#}" in typed) printf '%s' '${names.typed}';; busy_send) printf '%s' '${names.busy_send}';; codex) printf '%s' '${CODEX_PROFILE.templateName}';; REPLY_TOOL_ALLOW_RULE) printf '%s' '${REPLY_TOOL_ALLOW_RULE}';; *) return 2;; esac; }
_scenario_query_prep() { _scenario_record_load "$SCENARIO_CSCB_RECORD"; }
SCENARIO_FMK=1; SCENARIO_FIXTURES=/inert; SCENARIO_SEP=$'\\034'
SCENARIO_AD_SHIM_LOG="$HOME/ad.log"; SCENARIO_CSCB_RECORD="$HOME/process.log"
_SCENARIO_REAL_CSCB_RECORD="$SCENARIO_CSCB_RECORD"
SLACK_STATE_DIR="$HOME/state"
${templateDeclarations}
`
  const boot = (name: string, delivery: string, pos: number, pid = 1, at = `${pos}.000000`) =>
    `call\t${at}\t${100 + pos}\t${pid}\tbun server.js\tmake-template --name ${name} --agent ${name === CODEX_PROFILE.templateName ? 'codex' : 'claude'} --relay-mode on --overwrite` +
    (name === CODEX_PROFILE.templateName ? ' --label service=cscb' : ` --delivery ${delivery} --label service=cscb --allow ${REPLY_TOOL_ALLOW_RULE} --deny AskUserQuestion`) + '\n'
  const triple = (pos = 1, pid = 1) => boot(names.busy_send, 'busy_send', pos, pid)
    + boot(names.typed, 'typed', pos + 1, pid) + boot(CODEX_PROFILE.templateName, '', pos + 2, pid)
  const pair = triple() // Retained by the locked-cut controls below; now all three boot installs.
  const activity = (pos: number, pid = 1, at = `${pos}.000000`, verb = 'get --instance-id cscb_peer') =>
    `call\t${at}\t${100 + pos}\t${pid}\tbun server.js\t${verb}\n`
  const refresh = boot(names.typed, 'typed', 4) + boot(names.busy_send, 'busy_send', 5)
  const secondRefresh = boot(names.typed, 'typed', 6) + boot(names.busy_send, 'busy_send', 7)
  const sameMs = activity(4, 1, '4.000200') + activity(5, 1, '4.000800')
  const nextSameMs = activity(6, 1, '5.000200') + activity(7, 1, '5.000800')
  test.each([
    ['three exact boot variants', pair, 'none', 0],
    ['two boots', pair + triple(4, 2), 'two-servers', 0],
    ['applied reload installs nothing', pair, 'applied', 0],
    ['two applied reloads install nothing', pair + activity(4) + activity(5), 'two', 0],
    ['valid same millisecond proved by marks', pair + sameMs, 'applied', 0],
    ['confirmation before boot completed', pair, 'before-last', 1],
    ['completion overlaps next window within 1ms', pair + sameMs + nextSameMs, 'after-next', 1],
    ['timestamp-only evidence cannot authorize refresh', pair + refresh, 'timestamp-only', 1],
    ['two nonoverlapping lives share a PID', pair + triple(4), 'two-lives', 0],
    ['each reused PID life has its own zero-refresh reload', pair + activity(4) + triple(5) + activity(8), 'two-lives-reloads', 0],
    ['one life reload cannot authorize another', pair + triple(4) + activity(7), 'foreign-life', 1],
    ['none', '', 'none', 1], ['missing', boot(names.busy_send, 'busy_send', 1), 'none', 1],
    ['missing typed', boot(names.busy_send, 'busy_send', 1) + boot(CODEX_PROFILE.templateName, '', 3), 'none', 1],
    ['missing Codex', boot(names.busy_send, 'busy_send', 1) + boot(names.typed, 'typed', 2), 'none', 1],
    ['duplicate', boot(names.busy_send, 'busy_send', 1) + boot(names.busy_send, 'busy_send', 2) + boot(CODEX_PROFILE.templateName, '', 3), 'none', 1],
    ['wrong choice', boot(names.typed, 'busy_send', 1) + boot(names.typed, 'typed', 2) + boot(CODEX_PROFILE.templateName, '', 3), 'none', 1],
    ['unknown name', boot('unknown', 'busy_send', 1) + boot(names.typed, 'typed', 2) + boot(CODEX_PROFILE.templateName, '', 3), 'none', 1],
    ['reversed boot', boot(names.typed, 'typed', 1) + boot(names.busy_send, 'busy_send', 2) + boot(CODEX_PROFILE.templateName, '', 3), 'none', 1],
    ['odd refresh', pair + boot(names.typed, 'typed', 4), 'applied', 1],
    ['missing refresh delivery', pair + boot(names.typed, 'typed', 4) + boot(names.typed, 'typed', 5), 'applied', 1],
    ['extra single', pair + refresh + boot(names.typed, 'typed', 6), 'applied', 1],
    ['reversed refresh', pair + boot(names.busy_send, 'busy_send', 4) + boot(names.typed, 'typed', 5), 'applied', 1],
    ['no applied reload', pair + refresh, 'none', 1],
    ['foreign server reload', pair + activity(4, 2, '4.000000', 'version'), 'foreign', 1],
    ['unapplied reload cannot authorize refresh', pair + refresh, 'noop', 1],
    ['stale reload', pair + activity(4), 'stale', 1],
    ['wrong server lifetime', pair, 'wrong-start', 1],
    ['ended server', pair + activity(4), 'ended', 1],
    ['one reload cannot credit two refreshes', pair + refresh + secondRefresh, 'single-window', 1],
    ['boot cannot straddle two windows', pair + activity(4), 'split', 1],
    ['overlapping windows are ambiguous', pair + sameMs, 'overlap', 1],
    ['foreign shim file', pair + activity(4), 'foreign-log', 1],
    ['foreign state binding', pair + activity(4), 'foreign-state', 1],
    ['cut exceeds complete log', pair + activity(4), 'past-end', 1],
    ['ambiguous server lifetime', pair, 'ambiguous-life', 1],
    ['version-refused peer needs no templates', pair + activity(4, 2, '4.000000', 'version'), 'two-servers', 0],
    ['active peer cannot omit templates', pair + activity(4, 2), 'two-servers', 1],
    ['unobserved peer is not a version refusal', pair, 'two-servers', 1],
    ...['--agent-args model', '--allow Read', '--send-mode steer_turn', '--confirmed-delivery=true', '--confirm-from-transcripts=true', '--delivery typed']
      .map(flag => [`Codex forbids ${flag}`, pair.trimEnd() + ' ' + flag + '\n', 'none', 1] as const),
    ...['--agent-args prompt', '--allow Read', '--send-mode steer_turn', '--confirmed-delivery=true', '--confirm-from-transcripts=true']
      .map(flag => [`Claude forbids ${flag}`, pair.replace('\n', ' ' + flag + '\n'), 'none', 1] as const),
    ...[['busy_send', 'typed'], ['on --overwrite', 'off --overwrite'], ['service=cscb', 'service=foreign'],
      [REPLY_TOOL_ALLOW_RULE, 'Read'], ['AskUserQuestion', 'Other'], ['--agent claude', '--agent codex']]
      .map(([before, after]) => [`wrong ${before}`, pair.replace(before!, after!), 'none', 1] as const),
  ] as const)('three-template boot helper: %s', (_label, rows, evidence, status) => {
    const root = mkdtempSync(join(process.env.HOME!, 'template-boots-'))
    const state = join(root, 'state'), foreign = join(root, 'foreign'), log = join(root, 'ad.log')
    mkdirSync(state); mkdirSync(foreign)
    const window = (before: number, after: number, st = 100, pid = 1, dir = state, file = log) =>
      `reload\t${pid}\t${st}\t${before}\t${after}\t${dir}\t${file}\n`
    const twoLives = ['two-lives', 'two-lives-reloads', 'foreign-life'].includes(evidence)
    const cut = evidence === 'two-lives-reloads' ? 4 : 3
    let record = `proc\tserver\t1\t100\t0.500000\nstate\t1\t${evidence === 'wrong-start' ? 999 : 100}\t${state}\n`
      + (['two-servers', 'foreign'].includes(evidence) ? `proc\tserver\t2\t200\t0.500000\nstate\t2\t200\t${foreign}\n` : '')
      + (evidence === 'ended' ? 'gone\t1\t100\t2.500000\n' : '')
      + (twoLives ? `gone\t1\t100\t${cut}.500000\nproc\tserver\t1\t300\t${cut}.750000\nstate\t1\t300\t${state}\n` : '')
    if (['applied', 'wrong-start'].includes(evidence)) record += window(3, rows.trim().split('\n').length)
    if (evidence === 'two') record += window(3, 4) + window(4, 5)
    if (evidence === 'before-last') record += window(2, 3)
    if (evidence === 'after-next') record += window(3, 6) + window(5, 7)
    if (evidence === 'single-window') record += window(3, 7)
    if (evidence === 'split') record += window(2, 3) + window(3, 4)
    if (evidence === 'overlap') record += window(3, 5) + window(3, 5)
    if (evidence === 'stale') record += window(0, 2)
    if (evidence === 'foreign') record += window(3, 4, 200, 2, foreign)
    if (evidence === 'foreign-life') record += window(6, 7, 999)
    if (evidence === 'two-lives-reloads') record += window(3, 4) + window(7, 8, 300)
    if (evidence === 'foreign-log') record += window(3, 4, 100, 1, state, log + '.foreign')
    if (evidence === 'foreign-state') record += window(3, 4, 100, 1, foreign)
    if (evidence === 'past-end') record += window(3, 5)
    if (evidence === 'ambiguous-life') record += `proc\tserver\t1\t200\t0.600000\nstate\t1\t200\t${state}\n`
    writeFileSync(join(root, 'process.log'), record)
    writeFileSync(log, rows)
    // Rounded timestamps do not establish physical order or permit template refresh.
    writeFileSync(join(state, 'server.log'), `[1970-01-01T00:00:04.000Z] [slack] ${evidence === 'noop' ? 'reload-noop' : 'reload-applied'}: ${JSON.stringify(join(state, 'config.json.last-applied'))}\n`)
    try {
      const result = spawnSync('bash', ['-c', templateSetup + '\nassert_paired_boot_templates'], { encoding: 'utf8', timeout: 5000,
        env: hostSafeChildEnv(root, { tools: ['bash', 'wc', 'tr', 'flock', 'python3'] }) })
      expect(result.error).toBeUndefined(); expect(result.status).toBe(status)
      if (status === 0) expect(result.stderr).toBe('')
      else expect(result.stderr).toMatch(/(Template|positive control)/)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  test.each(['same-ms', 'before-last', 'after-next', 'stale', 'noop', 'failed-observer', 'changed-life', 'partial-before', 'partial-after'] as const)(
    'actual confirmation marks and observer: %s', mode => {
      const root = mkdtempSync(join(process.env.HOME!, 'reload-marks-')), state = join(root, 'state'), log = join(root, 'ad.log')
      mkdirSync(state)
      writeFileSync(log, pair + (mode === 'partial-before' ? 'partial row' : ''))
      writeFileSync(join(root, 'process.log'), `proc\tserver\t1\t100\t0.500000\nstate\t1\t100\t${state}\n`)
      const applied = `[1970-01-01T00:00:${mode === 'after-next' ? '05' : '04'}.000Z] [slack] reload-applied: ${JSON.stringify(join(state, 'config.json.last-applied'))}\n`
      writeFileSync(join(state, 'server.log'), mode === 'stale' ? applied : '')
      writeFileSync(join(state, 'config.json.pending'), 'pending')
      const first = sameMs.slice(0, sameMs.indexOf('\n') + 1), last = mode === 'before-last'
        ? boot(names.typed, 'typed', 5, 1, '4.000800') : sameMs.slice(sameMs.indexOf('\n') + 1)
      const nextFirst = boot(names.typed, 'typed', 6, 1, '5.000200'), nextLast = nextSameMs.slice(nextSameMs.indexOf('\n') + 1)
      const result = spawnSync('bash', ['-c', templateSetup + `
FIXTURE_START=100
server_pid() { printf '1'; }
_scenario_proc_starttime() { printf '%s' "$FIXTURE_START"; }
observer() {
    [[ -f "$SLACK_STATE_DIR/config.json.apply" && ! -e "$SLACK_STATE_DIR/config.json.pending" ]]
    [[ "$MODE" != failed-observer ]] || return 17
    printf '%s' "$FIRST" >> "$SCENARIO_AD_SHIM_LOG"
    if [[ "$MODE" != before-last ]]; then printf '%s' "$LAST" >> "$SCENARIO_AD_SHIM_LOG"; fi
    if [[ "$MODE" == after-next ]]; then printf '%s' "$NEXT_FIRST" >> "$SCENARIO_AD_SHIM_LOG"; fi
    case "$MODE" in
        stale) : ;;
        noop) printf '%s' "$NOOP" >> "$SLACK_STATE_DIR/server.log" ;;
        *) printf '%s' "$APPLIED" >> "$SLACK_STATE_DIR/server.log" ;;
    esac
    if [[ "$MODE" == changed-life ]]; then FIXTURE_START=300; fi
    if [[ "$MODE" == partial-after ]]; then printf partial >> "$SCENARIO_AD_SHIM_LOG"; fi
    return 0
}
confirm_reload_with_marks unit "$SLACK_STATE_DIR/config.json" observer
if [[ "$MODE" == before-last ]]; then printf '%s' "$LAST" >> "$SCENARIO_AD_SHIM_LOG"; fi
if [[ "$MODE" == after-next ]]; then printf '%s' "$NEXT_LAST" >> "$SCENARIO_AD_SHIM_LOG"; fi
assert_paired_boot_templates
`], { encoding: 'utf8', timeout: 5000,
        env: hostSafeChildEnv(root, { tools: ['bash', 'mv', 'awk', 'wc', 'tr', 'flock', 'python3'], extras: { MODE: mode,
          FIRST: first, LAST: last, NEXT_FIRST: nextFirst, NEXT_LAST: nextLast, APPLIED: applied, NOOP: applied.replace('reload-applied', 'reload-noop') } }) })
      try {
        expect(result.error).toBeUndefined(); expect(result.status).toBe(mode === 'same-ms' ? 0 : 1)
        const record = readFileSync(join(root, 'process.log'), 'utf8')
        if (mode === 'same-ms') {
          expect(result.stderr).toBe('')
          expect(record).toContain(`reload\t1\t100\t3\t5\t${state}\t${log}\n`)
        } else {
          expect(result.stderr).toMatch(/(Template|completion|lifetime|observer|locked .*cut)/)
          if (['stale', 'noop', 'failed-observer', 'changed-life', 'partial-before', 'partial-after'].includes(mode)) expect(record).not.toContain('reload\t')
          if (mode === 'partial-before') {
            expect(existsSync(join(state, 'config.json.pending'))).toBe(true)
            expect(existsSync(join(state, 'config.json.apply'))).toBe(false)
          }
          if (mode === 'partial-after') expect(existsSync(join(state, 'config.json.apply'))).toBe(true)
        }
      } finally { rmSync(root, { recursive: true, force: true }) }
    })

  test('confirmation cut reader pins isolated Python startup', () => {
    const reader = source.match(/^_scenario_reload_mark\(\) \{[\s\S]*?^\}/m)![0]
    expect(reader).toMatch(/^\s*python3 -I -c 'import sys$/m)
  })

  test.skipIf(!mkfifoAvailable()).each(['partial-finished', 'partial-abandoned', 'complete-rows'] as const)(
    'locked confirmation cut waits for concurrent writer: %s (skipped where mkfifo is unavailable)', mode => {
      const root = mkdtempSync(join(process.env.HOME!, 'reload-cut-lock-')), log = join(root, 'ad.log')
      try {
        makeFifo(join(root, 'ready'))
        makeFifo(join(root, 'release'))
        writeFileSync(log, pair)
        const third = refresh.slice(0, refresh.indexOf('\n') + 1), fourth = refresh.slice(refresh.indexOf('\n') + 1)
        const split = Math.floor(third.length / 2)
        const prefix = mode === 'complete-rows' ? third : third.slice(0, split)
        const suffix = mode === 'complete-rows' ? fourth : mode === 'partial-finished' ? third.slice(split) : ''
        const result = spawnSync('bash', ['-c', templateSetup + `
exec 7<> "$HOME/ready"
exec 8<> "$HOME/release"
writer=''; marker=''
cleanup_writers() {
    if [[ -n "$writer" ]]; then kill "$writer" 2>/dev/null || true; wait "$writer" 2>/dev/null || true; fi
    if [[ -n "$marker" ]]; then kill "$marker" 2>/dev/null || true; wait "$marker" 2>/dev/null || true; fi
}
trap cleanup_writers EXIT
(
    exec 9>> "$SCENARIO_AD_SHIM_LOG"
    flock -x 9
    printf '%s' "$PREFIX" >&9
    printf 'writer-ready\\n' >&7
    IFS= read -r -t 1 signal <&8
    [[ "$signal" == release ]]
    printf '%s' "$SUFFIX" >&9
) &
writer=$!
IFS= read -r -t 1 signal <&7
[[ "$signal" == writer-ready ]]
(
    # Prove the mark requests the SAME inode's shared lock while its writer
    # still holds the exclusive lock. This probe is a handshake, not a delay.
    flock() {
        [[ "$*" == '-s 9' && "$SCENARIO_AD_SHIM_LOG" -ef /dev/fd/9 ]] || exit 70
        if command flock -n "$@"; then exit 71; fi
        printf 'mark-contended\\n' >&7
        command flock "$@"
    }
    rc=0
    _scenario_reload_mark > "$HOME/cut" || rc=$?
    printf '%s\\n' "$rc" > "$HOME/status"
) &
marker=$!
IFS= read -r -t 1 signal <&7
[[ "$signal" == mark-contended ]]
[[ ! -e "$HOME/status" && ! -s "$HOME/cut" ]]
printf 'blocked-on-writer\\n'
printf 'release\\n' >&8
wait "$writer"; writer=''
wait "$marker"; marker=''
printf 'status:%s count:%s\\n' "$(cat "$HOME/status")" "$(cat "$HOME/cut")"
`], { encoding: 'utf8', timeout: 4000,
          env: hostSafeChildEnv(root, { tools: ['bash', 'flock', 'python3', 'cat'], extras: { PREFIX: prefix, SUFFIX: suffix } }) })
        expect(result.error).toBeUndefined(); expect(result.stderr).toBe(''); expect(result.status).toBe(0)
        expect(result.stdout).toBe('blocked-on-writer\n' + (mode === 'partial-abandoned' ? 'status:1 count:\n'
          : `status:0 count:${mode === 'complete-rows' ? 5 : 4}\n`))
        expect(readFileSync(log, 'utf8')).toBe(pair + prefix + suffix)
      } finally { rmSync(root, { recursive: true, force: true }) }
    })

  test('all test-26 confirmations use the shared marked helper and preserve their waits', () => {
    const script = readFileSync(join(import.meta.dir, 'integration/test-26-fmk-timing-settings.sh'), 'utf8')
    expect(script.match(/^\s*confirm_reload_with_marks /gm)).toHaveLength(2)
    expect(script).not.toMatch(/^\s*mv .*\.pending.*\.apply/gm)
    expect(script).toContain('confirm_reload_with_marks change "${CONFIG}" \\\n        wait_for_log "${APPLIED_CLASS}" "${RELOAD_WAIT_S}" "change: the reload adding R was not applied"')
    expect(script).toContain('confirm_reload_with_marks "${label}" "${CONFIG}" \\\n        wait_for_count "${APPLIED_CLASS}" "$(( n_applied + 1 ))" "${RELOAD_WAIT_S}" "${label}: the reload adding ${name} was not applied"')
  })

  const ai = readFileSync(join(import.meta.dir, 'real-agent/ai-scenario.sh'), 'utf8')
  const phases = ai.slice(ai.lastIndexOf('\nif [[ "${AI_CRITERION}" == 12 || "${AI_CRITERION}" == 20 ]]; then\n'))
  test.each([12,20].flatMap(ac => [1,2,3].map(trial => [ac,trial])))('maintained AC%s trial %s always executes both phases with one prior state', (ac,trial) => {
    const root = mkdtempSync(join(process.env.HOME!,'phase-control-')); mkdirSync(join(root,'state'))
    const code = `set -euo pipefail
  REAL_PRIOR_STATES=()
  REAL_PERSONAS="$SCENARIO_ROOT/personas"; REAL_TOKENS="$SCENARIO_ROOT/tokens"
  ai_run_criterion() {
    printf 'phase:%s:trial:%s:state:%s\\n' "$AI_DELIVERY_PHASE" "$REAL_AGENT_TRIAL" "$SLACK_STATE_DIR"
    EXPECTED="$SCENARIO_ROOT/ai-expected"; REAL_SLACK_STUB_PID=123
    mkdir -p "$EXPECTED" "$SCENARIO_ROOT/real-slack-stub"
  }
  stop_server() { [[ "$*" == --stop-bots ]]; }
  stop_tracked_pid() { [[ "$1" == 123 && "$2" == 10 ]]; }
  ${phases}
  printf 'prior:%s:%s\\n' "\${#REAL_PRIOR_STATES[@]}" "\${REAL_PRIOR_STATES[0]}"
  `
    try {
      const result = spawnSync('bash',['-c',code], {encoding:'utf8',timeout:5000,
        env:hostSafeChildEnv(root,{tools:['bash','mkdir','mv'],extras:{SCENARIO_ROOT:root,SLACK_STATE_DIR:join(root,'state'),AI_CRITERION:String(ac),REAL_AGENT_TRIAL:String(trial)}})})
      expect(result.error).toBeUndefined(); expect(result.stderr).toBe(''); expect(result.status).toBe(0)
      expect(result.stdout).toBe(`phase:fresh:trial:${trial}:state:${root}/state\nphase:resumed:trial:${trial}:state:${root}/resumed-state\nprior:1:${root}/state\n`)
    } finally { rmSync(root,{recursive:true,force:true}) }
  })
})


describe('covered lifecycle integration observer (SR-14.2)', () => {
  const identity = (pid: number, token: string) => ({ instance_id: 'own', session_id: 'native-session',
    tmux_session_name: 'native', pid, pane_pid: pid, pane_id: '%7', proc_starttime: 100, pane_starttime: 100, launch_token: token })
  const before = () => ({ ...cannedGetResult({ instance_id: 'own', agent: 'claude', state: 'waiting', busy_send: 'covered', session_id: 'native-session',
    jsonl_path: '/fixture/native-session.jsonl', tmux_session_name: 'native', process_liveness: 'alive' }),
    fixture_process_identity: identity(101, '1111111111111111'), fixture_observed_at_ms: 10, fixture_worker_launch_count: 1 })
  const after = () => ({ ...before(), fixture_process_identity: identity(202, '2222222222222222'), fixture_server_pid: '42' })
  const call = (verb: string, at: number) => ({ at, ppid: '42', words: [verb, '--instance-id', 'own',
    ...(verb === 'pause' ? ['--only-if-waiting=true'] : ['--delivery', 'busy_send']),
    ...(verb === 'spawn' ? ['--template', names.busy_send] : [])] })
  const workers = () => [{ instance_id: 'own', argv: [] }, { instance_id: 'own', argv: ['--resume', 'native-session'] }]
  test('real get projection has no pid: old predicate fails, verified fixture identity passes', () => {
    const b = before(), a = after()
    expect(b).not.toHaveProperty('pid'); expect(a).not.toHaveProperty('pid')
    expect(Number.isInteger((b as any).pid) && (b as any).pid !== (a as any).pid).toBe(false)
    expect(assertCoveredLifecycle(b, a, [call('pause', 20), call('resume', 30)], workers(), 'own', names).workers).toBe(1)
  })
  test.each(['absent', 'foreign', 'start', 'pane', 'token', 'same-token'])('fixture process identity rejects %s', mutation => {
    const b = before(), a: any = after()
    if (mutation === 'absent') delete a.fixture_process_identity
    if (mutation === 'foreign') a.fixture_process_identity.instance_id = 'foreign'
    if (mutation === 'start') a.fixture_process_identity.pane_starttime++
    if (mutation === 'pane') a.fixture_process_identity.pane_pid++
    if (mutation === 'token') a.fixture_process_identity.launch_token = ''
    if (mutation === 'same-token') a.fixture_process_identity.launch_token = b.fixture_process_identity.launch_token
    expect(() => assertCoveredLifecycle(b, a, [call('pause', 20), call('resume', 30)], workers(), 'own', names)).toThrow()
  })
  test.each(['covered', 'typed', 'no-enter', 'raw-key', 'no-confirm', 'no-request', 'no-opt-in'])('FIFO drain during covered restoration: %s', mode => {
    const b: any = before(), a = after()
    b.fixture_fifo_drain = mode !== 'no-opt-in'
    const send = { at: 40, ppid: '42', words: ['send-keys', '--instance-id', 'own', '--send-mode',
      mode === 'typed' ? 'typed' : 'steer_turn', '--confirmed-delivery', '--caller-uuid', 'caller', '--delivery-request-id', 'request'] }
    if (mode === 'no-enter') send.words.push('--no-enter')
    if (mode === 'raw-key') send.words.push('--key', 'Enter')
    if (mode === 'no-confirm') send.words = send.words.filter(w => w !== '--confirmed-delivery')
    if (mode === 'no-request') send.words.splice(send.words.indexOf('--delivery-request-id'), 2)
    const run = () => assertCoveredLifecycle(b, a, [call('pause', 20), call('resume', 30), send], workers(), 'own', names)
    if (mode === 'covered') expect(run().workers).toBe(1)
    else expect(run).toThrow()
  })
  test.each([false, true])('covered=%s: native pause/resume proof, with real wedge retry boundary where selected', wedge => {
    const b: any = before(), calls = [call('pause', 20), call('resume', 30)]
    if (wedge) {
      b.fixture_wedged = true; b.fixture_unwedged_at_ms = 35
      calls.unshift(call('spawn', 15)); calls.push(call('spawn', 40), call('resume', 50))
      b.fixture_wedge_evidence = { instance_id: 'own', failed_resume_at: 32, recovery_at: 38, collision_times: [16, 41] }
    }
    expect(assertCoveredLifecycle(b, after(), calls, workers(), 'own', names)).toMatchObject({ workers: 1, busy_send: 'covered', session_id: b.session_id })
  })
  test.each(['valid', 'extra-probe', 'missing-probe', 'early-retry', 'late-first', 'extra-pause', 'reuse', 'missing-failure', 'foreign-failure', 'missing-collision', 'late-recovery'])(
    'wedge sequence binds both collision-only attempts and the exact recovery boundary: %s', mode => {
      const b: any = before(), calls = [call('spawn', 15), call('pause', 20), call('resume', 30), call('spawn', 40), call('resume', 50)]
      b.fixture_wedged = true; b.fixture_unwedged_at_ms = 35
      b.fixture_wedge_evidence = { instance_id: 'own', failed_resume_at: 32, recovery_at: 38, collision_times: [16, 41] }
      if (mode === 'extra-probe') calls.push(call('spawn', 55))
      if (mode === 'missing-probe') calls.splice(3, 1)
      if (mode === 'early-retry') calls[3]!.at = 34
      if (mode === 'late-first') calls[2]!.at = 36
      if (mode === 'extra-pause') calls.splice(4, 0, call('pause', 45))
      if (mode === 'reuse') calls[3]!.words.push('--reuse-finished=true')
      if (mode === 'missing-failure') delete b.fixture_wedge_evidence
      if (mode === 'foreign-failure') b.fixture_wedge_evidence.instance_id = 'foreign'
      if (mode === 'missing-collision') b.fixture_wedge_evidence.collision_times.pop()
      if (mode === 'late-recovery') b.fixture_wedge_evidence.recovery_at = 41
      const run = () => assertCoveredLifecycle(b, after(), calls, workers(), 'own', names)
      if (mode === 'valid') expect(run().workers).toBe(1)
      else expect(run).toThrow()
    })
  test.each(['coverage', 'identity', 'session', 'path', 'pid', 'caller', 'pause', 'conditional', 'delivery', 'keys', 'destructive', 'order', 'workers', 'native-resume', 'unwedge'])(
    'rejects missing/foreign covered evidence: %s', mutation => {
      const b: any = before(), a: any = after(), calls = [call('pause', 20), call('resume', 30)], w = workers()
      if (mutation === 'coverage') a.busy_send = 'not_covered'
      if (mutation === 'identity') a.instance_id = 'foreign'
      if (mutation === 'session') a.session_id = 'foreign'
      if (mutation === 'path') a.jsonl_path = '/foreign.jsonl'
      if (mutation === 'pid') a.fixture_process_identity.pid = a.fixture_process_identity.pane_pid = b.fixture_process_identity.pid
      if (mutation === 'caller') calls[1]!.ppid = 'foreign'
      if (mutation === 'pause') calls.shift()
      if (mutation === 'conditional') calls[0]!.words.pop()
      if (mutation === 'delivery') calls[1]!.words.pop()
      if (mutation === 'keys') calls.push(call('send-keys', 25))
      if (mutation === 'destructive') calls.push(call('delete', 25))
      if (mutation === 'order') calls[0]!.at = 35
      if (mutation === 'workers') w.push(w[1]!)
      if (mutation === 'native-resume') w[1]!.argv = ['--resume', 'foreign']
      if (mutation === 'unwedge') { b.fixture_wedged = true; b.fixture_unwedged_at_ms = 40 }
      expect(() => assertCoveredLifecycle(b, a, calls, w, 'own', names)).toThrow()
    })
})
