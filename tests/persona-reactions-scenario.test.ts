/**
 * Test 70's reply builder and Test 77's pure predicates (tests/integration/test-77-fmk-persona-reactions.sh),
 * each run as its actual declaration under bash and jq over synthetic Slack stub
 * records and queue snapshots: the true case, and a false case for each broken
 * property. Only those declarations execute: no integration script, AD, tmux,
 * server, Slack stub, worker or model runs.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { SESSION_TOOL_DEFINITIONS } from '../src/registry.ts'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const SCRIPT_PATH = join(import.meta.dir, 'integration/test-77-fmk-persona-reactions.sh')
const SCRIPT = readFileSync(SCRIPT_PATH, 'utf8')

/** The script's own top-level declaration of `name`, verbatim. */
function declaration(name: string, script = SCRIPT): string {
  const found = script.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm'))
  if (!found) throw Error(`missing declaration ${name}`)
  return found[0]
}

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cscb-t77-predicates-')) })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

/** JSONL of `records` in a new file under the test's own directory. */
let files = 0
function jsonl(records: readonly unknown[]): string {
  const path = join(home, `records-${++files}.jsonl`)
  writeFileSync(path, records.map(record => JSON.stringify(record) + '\n').join(''))
  return path
}

/** Run the declaration `name` with `args` under bash, with only jq on PATH. */
function run(name: string, args: readonly string[]) {
  return spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `${declaration(name)}\n${name} "$@"`, name, ...args], {
    encoding: 'utf8', timeout: 5000,
    env: hostSafeChildEnv(home, { tools: ['jq'] }),
  })
}

/** A predicate's verdict. jq -e's false result is exactly status 1, with no
 * stderr; a compile or input error is never a valid negative. */
function holds(name: string, args: readonly string[]): boolean {
  const result = run(name, args)
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  expect(result.stderr).toBe('')
  expect(result.status === 0 || result.status === 1).toBe(true)
  return result.status === 0
}

// --- Synthetic stub API records ---------------------------------------------

const ALPHA = { label: 't77alpha', hash: 'aaaaaaaaaaaa' }
const BRAVO = { label: 't77bravo', hash: 'bbbbbbbbbbbb' }
const QUEUED = 'beehive'
const DELIVERED = 'spinthinking'
const WANT = { forbidden: ALPHA.label, client: BRAVO.label, hash: BRAVO.hash, queued: QUEUED, delivered: DELIVERED }
const SHARED = 'C0T77SHARED'
const BRAVO_DM = 'D0T77BRAVO'
const ALPHA_DM = 'D0T77ALPHA'
const TS = '1765800000.000101'

test.each([SHARED, BRAVO_DM])('Test 70 sends a valid top-level reply to %s', channel => {
  const source = readFileSync(join(import.meta.dir, 'integration/test-70-persona-reactions.sh'), 'utf8')
  const reply = SESSION_TOOL_DEFINITIONS.find(tool => tool.name === 'reply')!
  const child = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `set -euo pipefail
${declaration('reply', source)}
TEST_NAME=test-70; REPLY_TOOL=reply; POST_METHOD=chat.postMessage; RECORD_WAIT_S=1; ANSWER_OK=ok
exec 3>&1
stub_session_call() {
    [[ "$2" == reply ]] || exit 1
    echo "$3" >&3
    echo '{"isError":false}'
}
wait_until() { :; }
reply step unused bravo "$1" "$2"
`, 'reply', channel, TS], { env: hostSafeChildEnv(home, { tools: ['jq'] }), encoding: 'utf8', timeout: 5000 })
  expect(child.error).toBeUndefined()
  expect(child.signal).toBeNull()
  expect(child.stderr).toBe('')
  expect(child.status).toBe(0)
  const args = JSON.parse(child.stdout)
  const validate = new AjvJsonSchemaValidator().getValidator(reply.inputSchema)
  expect(validate(args).valid).toBe(true)
  expect(args).toEqual({ chat_id: channel, text: `test-70 reply to ${TS}`, message_id: TS, reply_in: 'channel' })
  expect(Object.hasOwn(args, 'thread_ts')).toBe(false)
})

interface Call {
  seq: number; method: 'reactions.add' | 'reactions.remove'; name: string
  label?: string; hash?: string; kind?: string; channel?: string; ts?: string; answer?: string; tokenLike?: boolean
}
/** One stub `api` record of a reaction call, bravo's own bot token on the shared message unless given. */
function call(c: Call) {
  return {
    seq: c.seq, ts: '2026-12-15T00:00:00.000Z', event: 'api', method: c.method, label: c.label ?? BRAVO.label,
    token_kind: c.kind ?? 'bot', token_hash: c.hash ?? BRAVO.hash, channel: c.channel ?? SHARED, name: c.name,
    timestamp: c.ts ?? TS, args_token_like: c.tokenLike ?? false, answer: c.answer ?? 'ok', status: 200,
  }
}
const add = (seq: number, name: string, more: Partial<Call> = {}) => call({ seq, method: 'reactions.add', name, ...more })
const remove = (seq: number, name: string, more: Partial<Call> = {}) => call({ seq, method: 'reactions.remove', name, ...more })
/** A successful top-level post, which no reaction predicate counts. */
const post = (seq: number, label = BRAVO.label, channel = SHARED) => ({
  seq, ts: '2026-12-15T00:00:01.000Z', event: 'api', method: 'chat.postMessage', label, token_kind: 'bot',
  token_hash: label === BRAVO.label ? BRAVO.hash : ALPHA.hash, channel, text: 'reply', args_token_like: false,
  answer: 'ok', status: 200, response_ts: `1765800001.${String(seq).padStart(6, '0')}`,
})
/** Unrelated traffic of both clients: inventory reads and the stub's WebSocket records. */
const noise = (seq: number) => [
  { seq, event: 'api', method: 'users.conversations', label: ALPHA.label, token_kind: 'bot', token_hash: ALPHA.hash, cursor: '', args_token_like: false, answer: 'ok', status: 200 },
  { seq: seq + 1, event: 'ws-message', label: BRAVO.label, envelope_id: 'e1' },
]
/** bravo's whole lifecycle on one message from seq base + 1: queued add, queued
 * remove, delivered add, its reply post at base + 4, delivered remove. */
function lifecycle(base: number, channel = SHARED, ts = TS) {
  return [
    add(base + 1, QUEUED, { channel, ts }), remove(base + 2, QUEUED, { channel, ts }),
    add(base + 3, DELIVERED, { channel, ts }), post(base + 4, BRAVO.label, channel),
    remove(base + 5, DELIVERED, { channel, ts }),
  ]
}

const stage = (records: readonly unknown[], count: number, reply = 0, want: object = WANT) =>
  holds('t77_target_calls', [jsonl(records), JSON.stringify(want), SHARED, TS, String(count), String(reply)])

describe('t77_target_calls: bravo\'s calls on its current message are exactly the stage prefix', () => {
  test('each stage holds exactly its own prefix, the reply post between the delivered add and remove', () => {
    const all = lifecycle(10)
    expect(stage([...noise(1), all[0]], 1)).toBe(true)
    expect(stage([...noise(1), ...all.slice(0, 3)], 3)).toBe(true)
    expect(stage([...noise(1), ...all], 4, 14)).toBe(true)
  })

  test('seq decides the order, not the record file order', () => {
    const [queuedAdd, queuedRemove, deliveredAdd] = lifecycle(10)
    expect(stage([deliveredAdd, queuedAdd, queuedRemove], 3)).toBe(true)
  })

  test('a stage observed before or after its count fails', () => {
    const all = lifecycle(10)
    expect(stage([], 1)).toBe(false)
    expect(stage([all[0]], 3)).toBe(false)
    expect(stage(all.slice(0, 3), 1)).toBe(false)
    expect(stage(all, 3)).toBe(false)
    expect(stage(all, 0)).toBe(false)
    expect(stage(all, 5, 14)).toBe(false)
  })

  const broken: [string, unknown[], number, number][] = [
    ["alpha's client reacts on another message", [add(11, QUEUED), add(12, QUEUED, { label: ALPHA.label, hash: ALPHA.hash, channel: ALPHA_DM })], 1, 0],
    ["alpha's client reacts on the same message", [add(11, QUEUED), add(12, DELIVERED, { label: ALPHA.label, hash: ALPHA.hash })], 1, 0],
    ["bravo's label with alpha's token", [add(11, QUEUED, { hash: ALPHA.hash })], 1, 0],
    ["a call from an unlabelled client", [add(11, QUEUED), add(12, QUEUED, { label: 'unlabelled-cccccccccccc', hash: 'cccccccccccc', channel: BRAVO_DM })], 1, 0],
    ['the app token', [add(11, QUEUED, { kind: 'app' })], 1, 0],
    ['a refused answer', [add(11, QUEUED, { answer: 'already_reacted' })], 1, 0],
    ['token-like arguments', [add(11, QUEUED, { tokenLike: true })], 1, 0],
    ['another emoji for the queued stage', [add(11, 'eyes')], 1, 0],
    ['the delivered emoji at the queued stage', [add(11, DELIVERED)], 1, 0],
    ['a second queued add', [add(11, QUEUED), add(12, QUEUED)], 1, 0],
    ['the delivered add before the queued remove', [add(11, QUEUED), add(12, DELIVERED), remove(13, QUEUED)], 3, 0],
    ['the delivered add with no queued remove', [add(11, QUEUED), add(12, DELIVERED)], 3, 0],
    ['the delivered remove before the reply post', lifecycle(10), 4, 16],
    ['the reply post before the delivered add', lifecycle(10), 4, 12],
    ['a second delivered remove', [...lifecycle(10), remove(16, DELIVERED)], 4, 14],
  ]
  test.each(broken)('fails for %s', (_label, records, count, reply) => {
    expect(stage(records, count, reply)).toBe(false)
  })
})

// --- The whole scenario's verdict --------------------------------------------

const TARGETS = [
  { channel: SHARED, ts: '1765800000.000101', reply_seq: 14 },
  { channel: BRAVO_DM, ts: '1765800000.000202', reply_seq: 24 },
  { channel: SHARED, ts: '1765800000.000303', reply_seq: 34 },
]
const SCENARIO = [
  ...noise(1), post(5, ALPHA.label), ...lifecycle(10, TARGETS[0].channel, TARGETS[0].ts),
  post(19, ALPHA.label, ALPHA_DM), ...lifecycle(20, TARGETS[1].channel, TARGETS[1].ts),
  ...lifecycle(30, TARGETS[2].channel, TARGETS[2].ts),
]
const verdict = (records: readonly unknown[], targets: readonly object[] = TARGETS, want: object = WANT) =>
  holds('t77_reaction_verdict', [jsonl(records), JSON.stringify({ ...want, targets })])

describe('t77_reaction_verdict: exactly bravo\'s four calls on each of its messages, none by anyone else', () => {
  test('holds for three messages with each first correlated reply between the delivered add and remove', () => {
    expect(verdict(SCENARIO)).toBe(true)
  })

  const broken: [string, unknown[], readonly object[]][] = [
    ['an alpha queued add', [...SCENARIO, add(40, QUEUED, { label: ALPHA.label, hash: ALPHA.hash, channel: ALPHA_DM })], TARGETS],
    ['an alpha delivered remove', [...SCENARIO, remove(40, DELIVERED, { label: ALPHA.label, hash: ALPHA.hash, ts: TARGETS[0].ts })], TARGETS],
    ['a bravo call on a foreign message', [...SCENARIO, add(40, QUEUED, { channel: 'C0T77OTHER', ts: '1765800000.000404' })], TARGETS],
    ['a missing cleanup', SCENARIO.filter(r => r.seq !== 35), TARGETS],
    ['a missing queued remove', SCENARIO.filter(r => r.seq !== 22), TARGETS],
    ['a repeated delivered remove', [...SCENARIO, remove(40, DELIVERED, { ts: TARGETS[2].ts })], TARGETS],
    ['a reply post after the cleanup', SCENARIO, [TARGETS[0], { ...TARGETS[1], reply_seq: 26 }, TARGETS[2]]],
    ['one message listed twice', SCENARIO, [TARGETS[0], TARGETS[0], TARGETS[1], TARGETS[2]]],
    ['an unobserved listed message', SCENARIO, [...TARGETS, { channel: ALPHA_DM, ts: '1765800000.000505', reply_seq: 50 }]],
    ['no listed message', [], []],
  ]
  test.each(broken)('fails for %s', (_label, records, targets) => {
    expect(verdict(records, targets)).toBe(false)
  })

  test("fails when the expected client's hash is not the one the calls carried", () => {
    expect(verdict(SCENARIO, TARGETS, { ...WANT, hash: 'cccccccccccc' })).toBe(false)
  })
})

describe('t77_client_calls: a client\'s reaction calls by label or token hash', () => {
  const count = (records: readonly unknown[], client: { label: string; hash: string }) => {
    const result = run('t77_client_calls', [jsonl(records), client.label, client.hash])
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    return result.stdout.trim()
  }
  test("counts none of bravo's or anyone's posts and reads, and each alpha call by label or hash", () => {
    expect(count(SCENARIO, ALPHA)).toBe('0')
    expect(count(SCENARIO, BRAVO)).toBe('12')
    expect(count([...SCENARIO, add(40, QUEUED, { label: ALPHA.label, hash: ALPHA.hash }),
      remove(41, QUEUED, { hash: ALPHA.hash }), remove(42, QUEUED, { label: ALPHA.label })], ALPHA)).toBe('3')
  })
})

// --- Queue snapshots ----------------------------------------------------------------

const HUMAN = 'U0T77HUMAN'
const BODY = 'test-77-fmk-persona-reactions strict-shared message'
function accepted(seq: number, more: Record<string, unknown> = {}) {
  return {
    v: 1, kind: 'accepted', seq, source: 'slack', key: { chat_id: SHARED, ts: TS }, channel: SHARED, ts: TS,
    channel_type: 'channel', user: HUMAN, text: BODY, via: 'receive_all_shared', received_at: 1765800000123, ...more,
  }
}
const OFF = { queued_ack_reaction_off: true }
const NAMED = { queued_ack_reaction: QUEUED }
const acceptanceWant = (reaction: object, more: Record<string, unknown> = {}) => ({
  channel: SHARED, ts: TS, user: HUMAN, text: BODY, channel_type: 'channel', via: 'receive_all_shared', reaction, ...more,
})
const acceptance = (records: readonly unknown[], want: object) => holds('t77_accepted', [jsonl(records), JSON.stringify(want)])

describe('t77_accepted: one full acceptance with the receiving persona\'s own stored reaction field', () => {
  test("holds for alpha's Off flag and bravo's stored queued name", () => {
    expect(acceptance([accepted(1, OFF)], acceptanceWant(OFF))).toBe(true)
    expect(acceptance([accepted(4, NAMED), accepted(5, { ...NAMED, ts: '1765800000.000999', key: { chat_id: SHARED, ts: '1765800000.000999' } })], acceptanceWant(NAMED))).toBe(true)
    const dm = { channel: BRAVO_DM, ts: TS, key: { chat_id: BRAVO_DM, ts: TS }, channel_type: 'im', via: 'dm' }
    expect(acceptance([accepted(2, { ...NAMED, ...dm })], acceptanceWant(NAMED, { channel: BRAVO_DM, channel_type: 'im', via: 'dm' }))).toBe(true)
  })

  const broken: [string, unknown[], object][] = [
    ['no acceptance', [], acceptanceWant(OFF)],
    ['a repeated acceptance', [accepted(1, OFF), accepted(2, OFF)], acceptanceWant(OFF)],
    ["alpha's record holding the queued name", [accepted(1, NAMED)], acceptanceWant(OFF)],
    ["bravo's record holding the Off flag", [accepted(1, OFF)], acceptanceWant(NAMED)],
    ['both reaction fields', [accepted(1, { ...NAMED, ...OFF })], acceptanceWant(NAMED)],
    ['neither reaction field', [accepted(1)], acceptanceWant(NAMED)],
    ['another queued name', [accepted(1, { queued_ack_reaction: 'eyes' })], acceptanceWant(NAMED)],
    ['another route', [accepted(1, { ...NAMED, via: 'receive_all' })], acceptanceWant(NAMED)],
    ['another author', [accepted(1, { ...NAMED, user: 'U0T77OTHER' })], acceptanceWant(NAMED)],
    ['another body', [accepted(1, { ...NAMED, text: 'other' })], acceptanceWant(NAMED)],
    ['another conversation type', [accepted(1, { ...NAMED, channel_type: 'group' })], acceptanceWant(NAMED)],
    ['an edit key', [accepted(1, { ...NAMED, key: { chat_id: SHARED, ts: TS, edited_ts: '1765800009.000001' } })], acceptanceWant(NAMED)],
    ['a thread reply', [accepted(1, { ...NAMED, thread_ts: '1765799999.000001' })], acceptanceWant(NAMED)],
    ['a held acceptance', [accepted(1, { ...NAMED, hold: { on: 'memory' } })], acceptanceWant(NAMED)],
    ['a compaction key marker only', [accepted(1, { ...NAMED, compact: 'key' })], acceptanceWant(NAMED)],
  ]
  test.each(broken)('fails for %s', (_label, records, want) => {
    expect(acceptance(records, want)).toBe(false)
  })
})

const INSTANCE = 'cscb_t77_bravo'
const SESSION = 'session-bravo'
const REQUEST = 'cscb/t77_bravo/1/1'
function submitted(attempt: number, more: Record<string, unknown> = {}) {
  return { v: 1, kind: 'submitted', seq: 1, attempt, part: 1, at: 2, caller_uuid: 'caller', delivery_request_id: REQUEST,
    instance_id: INSTANCE, session_id: SESSION, ...more }
}
function delivered(more: Record<string, unknown> = {}) {
  return { v: 1, kind: 'delivered', seq: 1, part: 1, at: 3, receipt: { path: 'agent-director:get-delivery', uuid: REQUEST },
    ad: { launch_token: 'launch', session_id: SESSION, evidence_kind: null }, ...more }
}
const RECEIPT_WANT = { seq: 1, instance_id: INSTANCE, session_id: SESSION }
const receipt = (records: readonly unknown[], want: object = RECEIPT_WANT) =>
  holds('t77_final_receipt', [jsonl(records), JSON.stringify(want)])

describe('t77_final_receipt: one covered final receipt bound to the persona\'s own unrefused submission', () => {
  test('holds for the delivered record of its own submission, and for a retry after a refused attempt', () => {
    expect(receipt([accepted(1, NAMED), submitted(1), delivered()])).toBe(true)
    expect(receipt([accepted(1, NAMED), submitted(1, { delivery_request_id: 'cscb/t77_bravo/1/1/old' }),
      { v: 1, kind: 'refused', seq: 1, attempt: 1, at: 2 }, submitted(2), delivered()])).toBe(true)
  })

  const broken: [string, unknown[]][] = [
    ['no delivered record', [accepted(1, NAMED), submitted(1)]],
    ['a receipt for another request', [accepted(1, NAMED), submitted(1), delivered({ receipt: { path: 'agent-director:get-delivery', uuid: 'cscb/t77_bravo/9/1' } })]],
    ["another persona's instance", [accepted(1, NAMED), submitted(1, { instance_id: 'cscb_t77_alpha' }), delivered()]],
    ['another conversation at submission', [accepted(1, NAMED), submitted(1, { session_id: 'session-other' }), delivered()]],
    ["AD's receipt from another conversation", [accepted(1, NAMED), submitted(1), delivered({ ad: { launch_token: 'launch', session_id: 'session-other', evidence_kind: null } })]],
    ['a refused submission', [accepted(1, NAMED), submitted(1), { v: 1, kind: 'refused', seq: 1, attempt: 1, at: 2 }, delivered()]],
    ['a transcript receipt with no AD evidence', [accepted(1, NAMED), submitted(1), { v: 1, kind: 'delivered', seq: 1, part: 1, at: 3, receipt: { path: '/t.jsonl', uuid: REQUEST, offset: 9 } }]],
    ['two delivered records', [accepted(1, NAMED), submitted(1), delivered(), delivered()]],
    ['a later part only', [accepted(1, NAMED), submitted(1, { part: 2 }), delivered({ part: 2 })]],
    ['another seq', [accepted(2, NAMED), submitted(1, { seq: 2 }), delivered({ seq: 2 })]],
  ]
  test.each(broken)('fails for %s', (_label, records) => {
    expect(receipt(records)).toBe(false)
  })
})

const same = (a: readonly unknown[], b: readonly unknown[], ts = TS) =>
  holds('t77_same_acceptance', [jsonl(a), jsonl(b), SHARED, ts])

describe('t77_same_acceptance: both personas accepted one logical shared message', () => {
  test('holds when only seq, reception time and each persona\'s reaction field differ', () => {
    expect(same([accepted(3, OFF)], [accepted(7, { ...NAMED, received_at: 1765800000999 })])).toBe(true)
  })

  const broken: [string, unknown[], unknown[], string][] = [
    ['a different body', [accepted(1, OFF)], [accepted(1, { ...NAMED, text: 'other' })], TS],
    ['a different author', [accepted(1, OFF)], [accepted(1, { ...NAMED, user: 'U0T77OTHER' })], TS],
    ['a different route', [accepted(1, OFF)], [accepted(1, { ...NAMED, via: 'receive_all' })], TS],
    ['a different key', [accepted(1, OFF)], [accepted(1, { ...NAMED, key: { chat_id: SHARED, ts: TS, edited_ts: '1765800009.000001' } })], TS],
    ['no acceptance at bravo', [accepted(1, OFF)], [], TS],
    ['no acceptance at either', [], [], TS],
    ['two acceptances at alpha', [accepted(1, OFF), accepted(2, OFF)], [accepted(1, NAMED), accepted(2, NAMED)], TS],
    ['another message', [accepted(1, OFF)], [accepted(1, NAMED)], '1765800000.000999'],
  ]
  test.each(broken)('fails for %s', (_label, a, b, ts) => {
    expect(same(a, b, ts)).toBe(false)
  })
})

// --- Scenario shape -------------------------------------------------------------------

describe('Test 77 keeps its guards, private evidence and closing assertions', () => {
  const at = (text: string) => {
    const index = SCRIPT.indexOf(text)
    expect(index).toBeGreaterThanOrEqual(0)
    return index
  }
  test('the image, HOME and state guards run right after the source line, before any write', () => {
    const source = at('source "$(dirname "$0")/lib/scenario.sh"')
    const guards = ['require_ci_image "${TEST_NAME}"', 'require_scenario_home "${TEST_NAME}"', 'require_scenario_state "${TEST_NAME}"'].map(at)
    expect(source).toBeLessThan(guards[0]!)
    expect(guards[0]).toBeLessThan(guards[1]!)
    expect(guards[1]).toBeLessThan(guards[2]!)
    expect(guards[2]).toBeLessThan(at('mkdir -p "${EVIDENCE}"'))
  })
  test('the leak scan is registered on exit, with the server.log tail off, before the stub or server starts', () => {
    const hook = at('on_exit t77_leaks')
    expect(at('SCENARIO_LOG_TAIL_LINES=0')).toBeLessThan(hook)
    expect(hook).toBeLessThan(at('bun "${SCENARIO_FIXTURES}/slack-stub-server.ts"'))
    expect(hook).toBeLessThan(at('start_server --live'))
  })
  test('the script ends with the final verdict after stop, the leak scan, the three closing assertions and PASS', () => {
    const tail = SCRIPT.trimEnd().split('\n').slice(-5)
    expect(tail).toEqual(['t77_leaks', 'assert_no_server_tmux', 'assert_no_cscb_include_finished', 'assert_no_cscb_delete', 'echo "PASS: ${TEST_NAME}"'])
    const stop = at('stop_server --stop-bots')
    expect(stop).toBeLessThan(at('slack_stub_records api > "${EVIDENCE}/api-final.jsonl"'))
    expect(at('t77_reaction_verdict "${EVIDENCE}/api-final.jsonl"')).toBeLessThan(at('stop_tracked_pid "${SLACK_STUB_PID}"'))
  })
})
