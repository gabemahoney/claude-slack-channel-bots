import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coveredReconnectPairs, assertReconnectProof, hasNewOpenSocket, socketTickets, stubSocketRecords } from './integration/fixtures/real-case-assertions.ts'
import { runFixture } from './test-helpers/test33-receipt-boundary.ts'
import { DEFAULT_STORE_PATH } from '../src/agent-director-startup.ts'
import { shimCommand } from './integration/fixtures/transcript-receipts.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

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

// Exact 0.19.0 verb-output snapshots (src/internal/argv.ts:377-399,
// :477-479, :552-556 and :255-268); pinned 0.18.8 lacks covered-send flags.
const INSTANCE = 'cscb_' + KEY
const coveredPause = clientCall(RELEASE + 1, 'pause', { instance_id: INSTANCE, only_if_waiting: true }, ['pause', '--instance-id', INSTANCE, '--only-if-waiting'])
const coveredResume = clientCall(RELEASE + 100, 'resume', { instance_id: INSTANCE }, ['resume', '--instance-id', INSTANCE])
const coveredSend = clientCall(TEXT, 'send-keys', { instance_id: INSTANCE, text: ITEM, delivery_request_id: 'request', send_mode: 'wait_turn', confirmed_delivery: true, caller_uuid: 'caller' },
  ['send-keys', '--instance-id', INSTANCE, '--text', ITEM, '--delivery-request-id', 'request', '--send-mode', 'wait_turn', '--confirmed-delivery=true', '--caller-uuid', 'caller'])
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
