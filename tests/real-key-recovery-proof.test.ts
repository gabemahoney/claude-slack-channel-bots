import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertCoveredUnknownRecovery, assertFirstLaunchWaiting, assertResetKeyRecovery, assertSameConversationReplyPermission, assertSwallowedEnterRecovery, assertUnknownKeyRecovery } from './integration/fixtures/real-case-assertions.ts'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { makePersona, makePersonaConfig, makePersonaConfigInput } from './test-helpers/persona-config.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken } from './test-helpers/credentials.ts'
import { buildTemplateParams, REPLY_TOOL_ALLOW_RULE } from '../src/agent-director-template.ts'
import { REPLY_TOOL_PREALLOWED_LABEL } from '../src/reply-reminder.ts'
import { ENTER_DELAY_MS } from '../src/delivery-engine.ts'
import { runFixture } from './test-helpers/test33-receipt-boundary.ts'

const instance = 'cscb_control'
const fault = { at: 2000, pid: '2000', words: ['send-keys', 'key=Enter', 'swallow'] }
const key = (at: number, kind: 'enter' | 'text', id = instance) => ({
  at, pid: String(at), words: ['send-keys', '--instance-id', id, ...(kind === 'enter' ? ['--key', 'Enter'] : ['--text', 'message', '--no-enter'])],
})
const text = { kind: 'sent', seq: 1, part: 1, send_kind: 'text', session_id: 'native-session', at: 1000 }
const enter = { ...text, send_kind: 'enter', at: 12000 }
const fixed = { kind: 'fixed', seq: 1, parts: ['message'] }
function proveEnter(journal: any[], calls: Parameters<typeof assertSwallowedEnterRecovery>[1], faults: Parameters<typeof assertSwallowedEnterRecovery>[2]) {
  return assertSwallowedEnterRecovery([fixed, ...journal], [key(1000, 'text'), key(2000, 'enter'), ...calls], faults, 1, instance)
}

// b.436 round 2: AD may report waiting before publishing the session ID.
// Exercise both the imported proof and the actual first-launch CLI branch;
// the existing fixture runner replaces only the image/process boundary.
describe('fresh launch late AD identity', () => {
  const start = 1000, firstSendAt = 1200, firstTextAt = 1201
  const waiting = (session_id = 'native-session', at = 1100, key = 'control') => ({ key, session_id, at })
  function fixture() {
    return {
      observations: [waiting('', start), waiting()],
      sends: [{ ...text, at: firstSendAt }],
      calls: [key(firstTextAt, 'text'), key(firstTextAt + 500, 'enter')],
    }
  }
  type Fixture = ReturnType<typeof fixture>
  function prove(f: Fixture) {
    return assertFirstLaunchWaiting(f.observations, f.sends, 'control', start, firstTextAt)
  }
  function repeated(f: Fixture, session = 'native-session') {
    f.sends.push({ ...text, send_kind: 'retype', at: 2200, session_id: session })
    f.calls.push(key(2201, 'text'), key(2701, 'enter'))
    return f
  }
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'first-launch-proof-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  async function cli(f: Fixture) {
    mkdirSync(join(home, 'queue'), { recursive: true })
    writeFileSync(join(home, 'config.json'), JSON.stringify(makePersonaConfigInput({ personas: [makePersona({ name: 'control', agent_delivery: 'typed' }, home)] }, home)))
    const journal = [{ kind: 'accepted', seq: 1, received_at: start, text: 'message' }, fixed, ...f.sends]
    writeFileSync(join(home, 'queue/control.jsonl'), journal.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(home, 'server.log'), f.observations.map(r => '[slack] delivery-launch-first-waiting: ' + JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(home, 'shim.log'), f.calls.map(c => ['call', c.at / 1000, c.pid, '1', 'bun', c.words.join(' ')].join('\t')).join('\n') + '\n')
    return runFixture('fixtures/real-case-assertions.ts', ['first-launch', home, 'control', join(home, 'shim.log'), join(home, 'projects'), String(start)])
  }

  test('skips an empty waiting observation before the matching session', () => {
    expect(prove(fixture())).toEqual(waiting())
  })
  test('skips an earlier unrelated session before the matching session', () => {
    const f = fixture(); f.observations[0]!.session_id = 'earlier-session'
    expect(prove(f)).toEqual(waiting())
  })
  test('binds each reoffer to its own prior nonempty waiting session', () => {
    const f = repeated(fixture(), 'next-session')
    f.observations.push(waiting('', 1900), waiting('next-session', 2000))
    expect(() => prove(f)).not.toThrow()
  })
  test.each([
    ['no valid observation', (f: Fixture) => { f.observations.splice(1) }],
    ['mismatched session', (f: Fixture) => { f.observations[1]!.session_id = 'foreign-session' }],
    ['foreign persona', (f: Fixture) => { f.observations[1]!.key = 'other' }],
    ['stale matching session', (f: Fixture) => { f.observations[1]!.at = start - 1 }],
    ['matching session only after the send', (f: Fixture) => { f.observations = [waiting('native-session', firstTextAt)] }],
    ['matching session only after the text', (f: Fixture) => { f.observations[1]!.at = firstTextAt + 1 }],
    ['no sends', (f: Fixture) => { f.sends = [] }],
    ['empty send identity', (f: Fixture) => { f.sends[0]!.session_id = '' }],
    ['reoffer without its session observation', (f: Fixture) => { repeated(f, 'next-session') }],
    ['reoffer observation only after its send', (f: Fixture) => { repeated(f, 'next-session'); f.observations.push(waiting('next-session', 2201)) }],
  ] as const)('rejects %s', (_, change) => {
    const f = fixture(); change(f)
    expect(() => prove(f)).toThrow()
  })

  test.each([false, true])('actual first-launch accepts empty-then-valid evidence with a full text reoffer=%s', async reoffer => {
    const f = fixture(); if (reoffer) repeated(f)
    const result = await cli(f)
    expect(result.code).toBe(0); expect(result.err).toEqual([])
    expect(result.out).toHaveLength(1)
    const timing = JSON.parse(result.out[0]!.slice('recorded: fresh-launch timing '.length))
    expect(timing).toEqual({ after_waiting_ms: firstTextAt - 1100, enter_ms: reoffer ? [500, 500] : [500],
      text_attempts: reoffer ? 2 : 1, duplicate_text_attempts: reoffer ? 1 : 0 })
  })
  test.each([
    ['no nonempty observation', (f: Fixture) => { f.observations.splice(1) }],
    ['mismatched session', (f: Fixture) => { f.observations[1]!.session_id = 'foreign-session' }],
    ['waiting after durable send', (f: Fixture) => { f.observations = [waiting('native-session', firstTextAt)] }],
  ] as const)('actual first-launch rejects %s', async (_, change) => {
    const f = fixture(); change(f)
    expect((await cli(f)).code).toBe(1)
  })
  test.each([
    ['first 499ms pause', (f: Fixture) => { f.calls[1]!.at-- }, 'text/Enter pause shorter than 0.5 seconds'],
    ['reoffer 499ms pause', (f: Fixture) => { repeated(f); f.calls[3]!.at-- }, 'text/Enter pause shorter than 0.5 seconds'],
    ['Enter-only key retry', (f: Fixture) => { f.calls.push(key(1800, 'enter')) }, 'fresh launch needed an Enter-only retry'],
    ['durable Enter-only recovery', (f: Fixture) => { f.sends.push({ ...text, send_kind: 'enter', at: 1800 }) }, 'fresh launch needed an Enter-only recovery'],
  ] as const)('actual first-launch retains %s rejection', async (_, change, reason) => {
    // A fully populated first observation isolates the existing safeguard;
    // its failure must not be masked by the late-identity defect.
    const f = fixture(); f.observations.shift(); change(f)
    const result = await cli(f)
    expect(result.code).toBe(1)
    expect(result.err).toEqual(['real-case-assertions: ' + reason])
  })

  function destinations() {
    return [{ channel: 'D0REPLY', text: 'E6-REPLY:1' }, { channel: 'C0REPLY', text: 'E6-REPLY:2' },
      { channel: 'C0REPLY', thread_ts: '3.000001', text: 'E6-REPLY:3' }]
  }
  async function posts(actual: any[]) {
    writeFileSync(join(home, 'posts.jsonl'), actual.map(r => JSON.stringify({ event: 'api', method: 'chat.postMessage', ...r })).join('\n') + '\n')
    writeFileSync(join(home, 'expected.json'), JSON.stringify(destinations()))
    return runFixture('fixtures/real-case-assertions.ts', ['posts', home, 'control', join(home, 'shim.log'), join(home, 'projects'),
      join(home, 'posts.jsonl'), join(home, 'expected.json')])
  }
  test('actual posts check accepts the exact DM, mention and thread destinations', async () => {
    expect(await posts(destinations())).toEqual({ code: 0, out: [], err: [] })
  })
  test.each(['DM', 'mention', 'thread channel', 'thread timestamp', 'unwanted thread on mention', 'extra wrong-target reply', 'missing reply'])(
    'actual posts check rejects %s drift', async mode => {
      const actual: any[] = destinations()
      if (mode === 'DM') actual[0].channel = 'D0FOREIGN'
      if (mode === 'mention') actual[1].channel = 'C0FOREIGN'
      if (mode === 'thread channel') actual[2].channel = 'C0FOREIGN'
      if (mode === 'thread timestamp') actual[2].thread_ts = '3.000002'
      if (mode === 'unwanted thread on mention') actual[1].thread_ts = '3.000001'
      if (mode === 'extra wrong-target reply') actual.push({ ...actual[0], channel: 'D0FOREIGN' })
      if (mode === 'missing reply') actual.pop()
      expect((await posts(actual)).code).toBe(1)
    })
})

describe('busy_send first-launch CLI', () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'first-launch-busy-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  type BusyOptions = { wrongIdentity?: 'caller_uuid' | 'delivery_request_id'; refusal?: 'before-send' | 'ad';
    missingCompletion?: boolean; orphan?: boolean; noCall?: boolean; repeat?: boolean; wrongRefusal?: 'seq' | 'attempt' | 'part' }
  async function cli(options: BusyOptions = {}) {
    const retry = options.refusal || options.orphan
    const intent = { kind: 'submitted', seq: 1, part: 1, attempt: retry ? 2 : 1, at: 1200,
      caller_uuid: 'fixture-caller', delivery_request_id: 'fixture-request', instance_id: instance, session_id: 'native-session' }
    const prior = { ...intent, attempt: 1, at: 1100, delivery_request_id: 'fixture-prior-request' }
    const pair = { ...intent, ...(options.wrongIdentity ? { [options.wrongIdentity]: 'foreign-identity' } : {}) }
    const rows: any[] = [{ kind: 'accepted', seq: 1, received_at: 1000, text: 'message' }, fixed]
    if (retry) rows.push(prior)
    if (options.refusal) rows.push({ kind: 'refused', seq: 1, attempt: 1, at: 1150,
      ...(options.wrongRefusal ? { [options.wrongRefusal]: 99 } : {}) })
    rows.push(intent)
    if (!options.missingCompletion) rows.push({ kind: 'delivered', seq: 1, part: 1, at: 1300,
      receipt: { path: 'agent-director:get-delivery', uuid: intent.delivery_request_id } })
    const send = (at: number, pair: typeof intent) => `call\t${at / 1000}\t123\t1\tbun\tsend-keys --instance-id ${instance} --text message --send-mode steer_turn --confirmed-delivery=true --caller-uuid ${pair.caller_uuid} --delivery-request-id ${pair.delivery_request_id}\n`
    const calls = (options.refusal === 'ad' ? send(1101, prior) : '')
      + (options.noCall ? '' : send(1201, pair)) + (options.repeat ? send(1250, pair) : '')
    mkdirSync(join(home, 'queue'))
    writeFileSync(join(home, 'queue/control.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(home, 'config.json'), JSON.stringify(makePersonaConfigInput({ personas: [makePersona({ name: 'control', agent_delivery: 'busy_send' }, home)] }, home)))
    writeFileSync(join(home, 'shim.log'), calls)
    return runFixture('fixtures/real-case-assertions.ts', ['first-launch', home, 'control', join(home, 'shim.log'), home, '1000'])
  }
  test.each([{}, { refusal: 'before-send' }, { refusal: 'ad' }, { repeat: true }] as const)(
    'accepts a completing bound send with refused-attempt or same-pair history: %j', async options => {
      const result = await cli(options)
      expect(result.code).toBe(0); expect(result.err).toEqual([]); expect(result.out).toHaveLength(1)
    })
  test.each(['caller_uuid', 'delivery_request_id'] as const)('rejects a foreign %s', async field => {
    const result = await cli({ wrongIdentity: field })
    expect(result.code).toBe(1)
    expect(result.err).toEqual(['real-case-assertions: fresh launch has no identity-bound Busy Send call'])
  })
  test.each([
    [{ missingCompletion: true }, 'fresh launch has no matching Busy Send completion'],
    [{ noCall: true }, 'fresh launch has no identity-bound Busy Send call'],
    [{ orphan: true }, 'fresh launch has an unrefused orphan Busy Send intent'],
    ...(['seq', 'attempt', 'part'] as const).map(wrongRefusal => [
      { refusal: 'before-send', wrongRefusal }, 'fresh launch has an unrefused orphan Busy Send intent',
    ] as const),
  ] as const)('rejects incomplete or unretired evidence: %j', async (options, reason) => {
    const result = await cli(options)
    expect(result.code).toBe(1); expect(result.err).toEqual(['real-case-assertions: ' + reason])
  })
})

describe('same-conversation reply permission proof', () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'reply-permission-proof-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })

  function rows(freshSystemPrompt = true) {
    const params = buildTemplateParams(makePersonaConfig({ system_prompt_mode: 'none', fresh_system_prompt: freshSystemPrompt }, home))
    assertNoLeak({ params })
    const before = cannedGetResult({ instance_id: instance, session_id: 'native-session', agent_args: params.agent_args })
    before.labels = { ...before.labels, ...Object.fromEntries([REPLY_TOOL_PREALLOWED_LABEL.split('=')]) }
    // Canned saved rows test the oracle; they do not simulate AD's resume policy.
    return { before, after: structuredClone(before) }
  }
  function prove(f: ReturnType<typeof rows>) {
    return assertSameConversationReplyPermission(f.before, f.after, instance, REPLY_TOOL_ALLOW_RULE)
  }
  function expectProofRejection(f: ReturnType<typeof rows>, message: string) {
    let failure: unknown
    try { prove(f) } catch (error) { failure = error }
    // Check the whole error, including its stack/cause/properties, before an assertion can print it.
    assertNoLeak({ error: failure })
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain(message)
  }

  test.each([true, false])('accepts the actual template argument pair in the same saved conversation (snapshot=%s)', snapshot => {
    const f = rows(snapshot)
    expect(f.after.agent_args).toContain(REPLY_TOOL_ALLOW_RULE)
    expect(() => prove(f)).not.toThrow()
  })

  test.each([
    ['before', undefined], ['after', undefined],
    ['before', ''], ['after', ''],
    ['before', 'another-session'], ['after', 'another-session'],
  ] as const)('rejects %s session %s despite a valid saved pair', (side, session) => {
    const f = rows()
    Object.assign(f[side], { session_id: session })
    expectProofRejection(f, 'same native session')
  })

  test('rejects matching blank session identifiers', () => {
    const f = rows()
    f.before.session_id = f.after.session_id = ' \t'
    expectProofRejection(f, 'same native session')
  })

  test.each(['before', 'after'] as const)('rejects a different %s instance despite matching session and pair', side => {
    const f = rows()
    f[side].instance_id = 'cscb_other'
    expectProofRejection(f, 'wrong AD instance')
  })

  test('a retained preallowed label and pre-resume pair cannot replace missing resumed arguments', () => {
    const f = rows()
    expect(f.after.labels).toEqual(f.before.labels)
    expect(f.before.agent_args).toContain(REPLY_TOOL_ALLOW_RULE)
    f.after.agent_args = []
    expectProofRejection(f, 'exact reply permission pair')
  })

  test.each([
    ['rule without flag', [REPLY_TOOL_ALLOW_RULE]],
    ['flag without rule', ['--allowedTools']],
    ['wrong rule', ['--allowedTools', 'Bash(*)']],
    ['nonadjacent rule', ['--allowedTools', '--system-prompt-snapshot', REPLY_TOOL_ALLOW_RULE]],
    ['widened tool list', ['--allowedTools', `${REPLY_TOOL_ALLOW_RULE},Bash(*)`]],
    ['wildcard rule', ['--allowedTools', `${REPLY_TOOL_ALLOW_RULE}*`]],
    ['duplicate exact flags', ['--allowedTools', REPLY_TOOL_ALLOW_RULE, '--allowedTools', REPLY_TOOL_ALLOW_RULE]],
    ['duplicate flags with a later exact pair', ['--allowedTools', 'Bash(*)', '--allowedTools', REPLY_TOOL_ALLOW_RULE]],
    ['missing args', undefined],
    ['null args', null],
    ['string args', `--allowedTools ${REPLY_TOOL_ALLOW_RULE}`],
    ['array-like args', { 0: '--allowedTools', 1: REPLY_TOOL_ALLOW_RULE, length: 2 }],
    ['non-string rule', ['--allowedTools', { rule: REPLY_TOOL_ALLOW_RULE }]],
  ] as const)('rejects %s', (_, args) => {
    const f = rows()
    // Deliberately malformed JSON evidence crosses the typed AD row boundary.
    Object.assign(f.after, { agent_args: args })
    expectProofRejection(f, 'exact reply permission pair')
  })

  test.each([
    ['before', 'instance_id', 'wrong AD instance'],
    ['after', 'instance_id', 'wrong AD instance'],
    ['before', 'session_id', 'same native session'],
    ['after', 'session_id', 'same native session'],
    ['after', 'agent_args', 'exact reply permission pair'],
  ] as const)('rejects a token-bearing %s %s without echoing the saved evidence', (side, field, message) => {
    const f = rows()
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'reply-permission-evidence')
    Object.assign(f[side], { [field]: field === 'agent_args' ? ['--allowedTools', secret] : secret })
    expectProofRejection(f, message)
  })
})

describe('real key recovery proof', () => {
  test.each([
    ['own waiting', 'control', 'native-session', 1000, true],
    ['foreign persona waiting', 'other', 'native-session', 1000, false],
    ['foreign session waiting', 'control', 'other-session', 1000, false],
    ['late waiting', 'control', 'native-session', 1001, false],
    ['stale waiting', 'control', 'native-session', 999, false],
    ['missing session', 'control', '', 1000, false],
  ] as const)('first launch binds %s to the own persona and durable session', (_, key, session_id, at, allowed) => {
    const proof = () => assertFirstLaunchWaiting([{ key, session_id, at }], [text], 'control', 1000, 1000)
    if (allowed) expect(proof().session_id).toBe(text.session_id)
    else expect(proof).toThrow()
  })

  function resetFixture() {
    const sent = (at: number, send_kind: string) => ({
      kind: 'sent', seq: 4, part: 1, session_id: 'native-session', send_kind, at,
    })
    return {
      journal: [sent(0, 'text'), sent(20500, 'retype'), sent(81000, 'retype'),
        sent(101000, 'enter'), sent(111000, 'retype'), sent(141500, 'enter'), sent(171500, 'retype')],
      calls: [key(101000, 'enter'), key(111000, 'text'), key(111500, 'enter'), key(141500, 'enter'), key(171500, 'text')]
        .map((call, n) => ({ ...call, pid: String(n + 1) })),
      faults: [{ at: 111000, pid: '2', words: ['send-keys', 'no_enter', 'swallow'] }],
      waiting: [{ key: 'control', session_id: 'native-session', at: 100000 }],
    }
  }
  function proveReset(f: ReturnType<typeof resetFixture>) {
    return assertResetKeyRecovery(f.journal, f.calls, f.faults, f.waiting, 4, instance)
  }

  test('restart proves the reset 10s wait and both 30s recovery stages even with a 60.5s text gap', () => {
    const f = resetFixture()
    expect(f.journal.at(-1)!.at - f.journal[4]!.at).toBe(60500)
    expect(proveReset(f)).toMatchObject({ session: 'native-session', stages: [10000, 30000, 30000] })
  })

  // Seq 6 from job j20261125220539-f3c8f7, including the refused attempt
  // before the successful not-now retry. Times retain the recorded spacing.
  function refusedResetFixture() {
    const sent = (attempt: number, at: number, send_kind: string) => ({
      kind: 'sent', seq: 6, part: 1, attempt, session_id: 'native-session', send_kind, at,
    })
    const journal: any[] = [sent(1, 351155, 'text'), sent(2, 361742, 'enter'),
      sent(3, 371810, 'retype'), sent(4, 402396, 'enter'), sent(5, 432466, 'retype'),
      sent(6, 434635, 'enter'), sent(7, 444711, 'retype'), sent(8, 475322, 'enter'),
      sent(9, 505396, 'retype'), { kind: 'refused', seq: 6, attempt: 9, at: 505441 },
      sent(10, 510456, 'retype'), { kind: 'delivered', seq: 6, part: 1, at: 512107 }]
    const calls = [key(434650, 'enter'), key(444730, 'text'), key(445250, 'enter'),
      key(475340, 'enter'), key(505415, 'text'), key(510475, 'text'), key(511040, 'enter')]
      .map((call, n) => ({ ...call, pid: String(n + 1) }))
    return { journal, calls,
      faults: [{ at: 444736, pid: '2', words: ['send-keys', 'no_enter', 'swallow'] }],
      waiting: [{ key: 'control', session_id: 'native-session', at: 434614 }] }
  }
  function proveRefusedReset(f: ReturnType<typeof refusedResetFixture>) {
    return assertResetKeyRecovery(f.journal, f.calls, f.faults, f.waiting, 6, instance)
  }
  test('reset proof accepts a refused retype followed by its typed retry', () => {
    const proof = proveRefusedReset(refusedResetFixture())
    expect(proof).toMatchObject({ session: 'native-session', stages: [10061, 30072, 35116],
      sends: [{ kind: 'enter', at: 434635 }, { kind: 'retype', at: 444711 },
        { kind: 'enter', at: 475322 }, { kind: 'retype', at: 510456 }] })
  })
  test.each([
    ['missing stage', (f: ReturnType<typeof refusedResetFixture>) => { f.journal.splice(7, 1) }],
    ['wrong kind', (f: ReturnType<typeof refusedResetFixture>) => { f.journal[7].send_kind = 'retype' }],
    ['extra non-refused send', (f: ReturnType<typeof refusedResetFixture>) => { f.journal.splice(9, 1) }],
    ['refusal for another attempt', (f: ReturnType<typeof refusedResetFixture>) => { f.journal[9].attempt = 99 }],
    ['refusal for another seq', (f: ReturnType<typeof refusedResetFixture>) => { f.journal[9].seq = 99 }],
    ['refusal for another part', (f: ReturnType<typeof refusedResetFixture>) => { f.journal[9].part = 2 }],
  ] as const)('reset refused-send control rejects %s', (_, mutate) => {
    const f = refusedResetFixture(); mutate(f)
    expect(() => proveRefusedReset(f)).toThrow('reset requires the durable Enter/text/Enter/text recovery sequence')
  })

  test('reset proof rejects using the refused shim text as the final recovery stage', () => {
    const f = refusedResetFixture()
    f.journal.splice(10, 1); f.calls.splice(5, 2)
    expect(() => proveRefusedReset(f)).toThrow('reset requires the durable Enter/text/Enter/text recovery sequence')
  })

  test('reset proof rejects a refused-only second retype without a typed retry', () => {
    const f = refusedResetFixture()
    f.journal.splice(10, 1); f.calls.splice(4, 3)
    expect(() => proveRefusedReset(f)).toThrow('reset requires the durable Enter/text/Enter/text recovery sequence')
  })

  test('reset oracle accepts the production executor recovery sequence after an interrupted growing episode', async () => {
    const h = await makeEngineHarness({ keys: ['control'] })
    try {
      const item = await h.accept('message', 'control')
      const p = h.p('control'); p.autoReceipt = false
      await h.tick('control')
      await h.until(() => h.textCalls('control').length === 3)
      // A native launch loses the swallowed draft but retains its journal.
      h.lifecycle.observeRow('control', { state: 'pending' }); p.box = ''
      let swallowed = false
      p.keyHook = params => {
        if (params.no_enter && !swallowed) { swallowed = true; p.box = ''; p.autoReceipt = false }
        else if (params.key === 'Enter' && swallowed) p.box = ''
        return undefined
      }
      await h.until(() => h.textCalls('control').length === 5)
      const calls = h.keyCalls('control').map((call, n) => ({ ...key(call.at, call.params.no_enter ? 'text' : 'enter'), pid: String(n) }))
      const first = calls.filter(call => call.words.includes('--no-enter'))[3]!
      const waiting = h.events.flatMap(event => event.type === 'launch-first-waiting'
        ? [{ key: event.key, session_id: event.sessionId, at: event.at }] : [])
      const proof = assertResetKeyRecovery(h.records('control'), calls,
        [{ at: first.at, pid: first.pid, words: ['send-keys', 'no_enter', 'swallow'] }], waiting, item.accepted.seq, instance)
      expect(proof.stages).toEqual([10000, 30000, 30000])
      const newerText = h.textCalls('control').slice(3)
      expect(newerText[1]!.at - newerText[0]!.at).toBe(60000 + ENTER_DELAY_MS)
    } finally { await h.cleanup() }
  })

  test.each([
    ['missing initial recovery', (f: ReturnType<typeof resetFixture>) => { f.journal.splice(3, 1) }],
    ['missing second recovery', (f: ReturnType<typeof resetFixture>) => { f.journal.splice(5, 1) }],
    ['wrong part', (f: ReturnType<typeof resetFixture>) => { f.journal[5]!.part = 2 }],
    ['wrong native session', (f: ReturnType<typeof resetFixture>) => { f.journal[5]!.session_id = 'other' }],
    ['no growing old episode', (f: ReturnType<typeof resetFixture>) => { f.journal.splice(0, 2) }],
    ['no observed launch', (f: ReturnType<typeof resetFixture>) => { f.waiting.length = 0 }],
    ['wrong observed persona', (f: ReturnType<typeof resetFixture>) => { f.waiting[0]!.key = 'other' }],
    ['wrong observed session', (f: ReturnType<typeof resetFixture>) => { f.waiting[0]!.session_id = 'other' }],
    ['no swallowed text fault', (f: ReturnType<typeof resetFixture>) => { f.faults.length = 0 }],
    ['wrong fault stage', (f: ReturnType<typeof resetFixture>) => { f.faults[0]!.words[1] = 'key=Enter' }],
    ['fault on another attempt', (f: ReturnType<typeof resetFixture>) => { f.faults[0]!.at = 81000 }],
    ['fault from another process', (f: ReturnType<typeof resetFixture>) => { f.faults[0]!.pid = 'other' }],
    ['fault without process identity', (f: ReturnType<typeof resetFixture>) => { f.faults[0]!.pid = '' }],
    ['no actual recovery Enter', (f: ReturnType<typeof resetFixture>) => { f.calls.splice(3, 1) }],
    ['no actual delayed Enter', (f: ReturnType<typeof resetFixture>) => { f.calls.splice(2, 1) }],
    ['wrong actual persona', (f: ReturnType<typeof resetFixture>) => { f.calls[3] = { ...key(141500, 'enter', 'other'), pid: '4' } }],
    ['native pane read', (f: ReturnType<typeof resetFixture>) => { f.calls.push({ at: 120000, words: ['read-pane'], pid: 'other' }) }],
  ] as const)('reset proof rejects %s', (_, mutate) => {
    const f = resetFixture(); mutate(f)
    expect(() => proveReset(f)).toThrow()
  })

  // The final retype's key must precede its own delivery and any later item's
  // first send; a later text call, such as a reply reminder's, cannot stand in.
  const delivered = { kind: 'delivered', seq: 4, part: 1, at: 172000, receipt: { path: 'transcript.jsonl' } }
  const laterSent = { kind: 'sent', seq: 5, part: 1, session_id: 'native-session', send_kind: 'text', at: 172000 }
  test.each([
    ['its own delivery', [delivered], 173000],
    ['a later item\'s first send', [laterSent], 172000],
  ] as const)('reset proof rejects a final retype key only after %s', (_, records, at) => {
    const f = resetFixture()
    const journal: any[] = [...f.journal, ...records]
    f.calls.splice(4, 1, { ...key(at, 'text'), pid: '6' })
    expect(() => assertResetKeyRecovery(journal, f.calls, f.faults, f.waiting, 4, instance))
      .toThrow('reset stages lack actual persona key calls')
  })

  test('reset proof accepts the final retype key before its delivery despite a later text call', () => {
    const f = resetFixture()
    f.calls.push({ ...key(173000, 'text'), pid: '6' })
    const proof = assertResetKeyRecovery([...f.journal, delivered], f.calls, f.faults, f.waiting, 4, instance)
    expect(proof).toMatchObject({ session: 'native-session', stages: [10000, 30000, 30000] })
  })

  test.each([0, 1, 2])('reset proof rejects retaining the next backoff slot at stage %s', stage => {
    const f = resetFixture()
    const boundary = [111000, 141500, 171500][stage]!, extra = stage === 0 ? 20000 : 30000
    for (const record of f.journal) if (record.at >= boundary) record.at += extra
    for (const call of f.calls) if (call.at >= boundary) call.at += extra
    for (const fault of f.faults) if (fault.at >= boundary) fault.at += extra
    expect(() => proveReset(f)).toThrow('backoff stage')
  })

  test.each([0, 1, 2])('reset proof rejects an early key at stage %s', stage => {
    const f = resetFixture()
    const boundary = [111000, 141500, 171500][stage]!
    for (const record of f.journal) if (record.at >= boundary) record.at--
    for (const call of f.calls) if (call.at >= boundary) call.at--
    for (const fault of f.faults) if (fault.at >= boundary) fault.at--
    expect(() => proveReset(f)).toThrow('backoff stage')
  })

  test.each(['enter', 'text'] as const)('unknown outcome permits %s recovery at the backoff boundary', kind => {
    expect(() => assertUnknownKeyRecovery([key(12000, kind)], fault, instance)).not.toThrow()
    expect(() => assertUnknownKeyRecovery([key(11999, kind), key(13000, kind)], fault, instance)).toThrow('existing backoff')
  })

  test.each([
    ['no recovery', []],
    ['another persona', [key(12000, 'enter', 'cscb_other')]],
    ['native pane read', [{ at: 3000, words: ['read-pane'] }, key(12000, 'enter')]],
  ])('unknown recovery rejects %s', (_, calls) => {
    expect(() => assertUnknownKeyRecovery(calls, fault, instance)).toThrow()
  })

  test('swallowed Enter permits a durable Enter-only recovery without a second text', () => {
    expect(() => proveEnter([text, enter], [key(12000, 'enter')], [fault])).not.toThrow()
  })

  test.each([
    ['no durable Enter', [text], [key(12000, 'enter')], [fault]],
    ['no actual Enter', [text, enter], [key(12000, 'text')], [fault]],
    ['another persona', [text, enter], [key(12000, 'enter', 'cscb_other')], [fault]],
    ['early recovery', [text, { ...enter, at: 11999 }], [key(11999, 'enter'), key(13000, 'enter')], [fault]],
    ['early retype before later Enter', [text, enter], [key(11999, 'text'), key(13000, 'enter')], [fault]],
    ['another part', [text, { ...enter, part: 2 }], [key(12000, 'enter')], [fault]],
    ['another launch', [text, { ...enter, session_id: 'other' }], [key(12000, 'enter')], [fault]],
    ['no injected fault', [text, enter], [key(12000, 'enter')], []],
  ])('swallowed Enter proof rejects %s', (_, journal, calls, faults) => {
    expect(() => proveEnter(journal, calls, faults)).toThrow('durable Enter-only recovery')
  })

  test.each([
    ['fault on a reminder', (calls: any[], faults: any[]) => { calls[0].words[calls[0].words.indexOf('--text') + 1] = 'reply reminder' }],
    ['fault on another persona', (calls: any[], faults: any[]) => { calls[1] = key(2000, 'enter', 'cscb_other') }],
    ['fault on another PID', (calls: any[], faults: any[]) => { faults[0].pid = 'other' }],
    ['fault without PID', (calls: any[], faults: any[]) => { delete faults[0].pid }],
    ['no durable fixed part', (calls: any[], faults: any[], journal: any[]) => { journal.shift() }],
  ])('swallowed Enter proof rejects %s despite a later durable recovery', (_, mutate) => {
    const calls = [key(1000, 'text'), key(2000, 'enter'), key(12000, 'enter')]
    const faults = [{ ...fault }], journal = [fixed, text, enter]
    mutate(calls, faults, journal)
    expect(() => assertSwallowedEnterRecovery(journal, calls, faults, 1, instance)).toThrow('durable Enter-only recovery')
  })
})

// Recorded shape from 41cc62/00fd5e: the proving repeat returns Held, then
// the successor is submitted before both completions drain in Pair order.
describe('SR-15 covered unknown-recovery send-ahead evidence', () => {
  const request = 'cscb/keys/head/1', followRequest = 'cscb/keys/follow/1'
  function fixture() {
    const intent = { kind: 'submitted', seq: 12, part: 1, attempt: 1, at: 1000,
      instance_id: 'cscb_keys', session_id: 'native', caller_uuid: 'caller', delivery_request_id: request }
    const follow = { ...intent, seq: 13, at: 1200, delivery_request_id: followRequest }
    const receipt = (i: typeof intent, at: number) => ({ kind: 'delivered', seq: i.seq, part: 1, at,
      receipt: { path: 'agent-director:get-delivery', uuid: i.delivery_request_id }, ad: { session_id: 'native' } })
    const journal: any[] = [intent, { kind: 'fixed', seq: 12, parts: ['head bytes'] }, follow,
      { kind: 'fixed', seq: 13, parts: ['follow bytes'] }, receipt(intent, 2000), receipt(follow, 2014)]
    const words = ['send-keys', '--instance-id', 'cscb_keys', '--send-mode', 'steer_turn',
      '--text', 'head bytes', '--caller-uuid', 'caller', '--delivery-request-id', request]
    const calls = [{ at: 1001, pid: 'first', words },
      { at: 1012, pid: 'lookup', words: ['get-delivery', '--caller-uuid', 'caller', '--delivery-request-id', request] },
      { at: 1100, pid: 'repeat', words }]
    const faults = [{ at: 1006, pid: 'first', words: ['send-keys', 'send_mode=steer_turn', 'unknown-untyped', '1'] }]
    const resultAt = 1115
    const resultLine = (at = resultAt, id = request, persona = 'keys') => `[${new Date(at).toISOString()}] [slack] delivery persona=${persona}: covered-delivery-held: request=${id} class=held reason=readiness_unknown wait_reason=readiness_unknown`
    return { intent, follow, journal, calls, faults, logs: [resultLine()], resultLine }
  }
  function prove(f: ReturnType<typeof fixture>) {
    return assertCoveredUnknownRecovery(f.journal, f.calls, f.faults, 'cscb_keys', 12, [], 'keys',
      { postedBlockedNotice: () => 'blocked notice' }, 13, f.logs.join('\n'))
  }
  test('accepts a follow-up submitted after a proving repeat Result and before head delivery', () => {
    const f = fixture()
    expect(f.follow.at).toBeLessThan(f.journal.find(r => r.kind === 'delivered').at)
    expect(() => prove(f)).not.toThrow()
  })
  test.each(['before-repeat', 'before-result', 'missing-result', 'foreign-request', 'foreign-persona',
    'pre-repeat-result', 'ambiguous-stamp', 'missing-follow-receipt', 'wrong-follow-receipt',
    'duplicate-follow-receipt', 'follow-before-head', 'tied-completions-reversed'] as const)('rejects %s', mode => {
    const f = fixture()
    if (mode === 'before-repeat') f.follow.at = 1099
    if (mode === 'before-result') f.follow.at = 1114
    if (mode === 'missing-result') f.logs = []
    if (mode === 'foreign-request') f.logs = [f.resultLine(1115, 'foreign')]
    if (mode === 'foreign-persona') f.logs = [f.resultLine(1115, request, 'foreign')]
    if (mode === 'pre-repeat-result') f.logs = [f.resultLine(1099)]
    if (mode === 'ambiguous-stamp') f.follow.at = 1115 // Result lies in [1115,1116).
    if (mode === 'missing-follow-receipt') f.journal.pop()
    if (mode === 'wrong-follow-receipt') f.journal.at(-1).receipt.uuid = request
    if (mode === 'duplicate-follow-receipt') f.journal.push({ ...f.journal.at(-1) })
    if (mode === 'follow-before-head') f.journal.at(-1).at = 1999
    if (mode === 'tied-completions-reversed') {
      f.journal.at(-1).at = 2000
      const head = f.journal.splice(4, 1)[0]; f.journal.push(head)
    }
    expect(() => prove(f)).toThrow()
  })
})
