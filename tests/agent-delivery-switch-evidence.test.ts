import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { assertHistory, assertHeldItems, assertIdentity, assertReceived, assertSafeFallback, assertSwitched, assertUnlaunched, assertWaitingItem, selectRelease,
  readLaunchOutcomes, sendOutcome, writeEvidence, publishControl, diagnoseSwitch, type SwitchSnapshot, type SwitchItem, type SwitchLife } from './integration/fixtures/agent-delivery-switch.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { shellCommandArgv } from './test-helpers/source-audit.ts'
import ts from 'typescript'
import { agentDeliveryChangeClause } from '../src/reload-preview-clauses.ts'
import { shellQuoteSessionName } from '../src/conflict-latch.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, LEAK_SENTINEL } from './test-helpers/credentials.ts'

const fixture = join(import.meta.dir, 'integration/fixtures/agent-delivery-switch.ts')
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const iso = (ms: number) => new Date(ms).toISOString()
const life = (n: number): SwitchLife => ({ pid: 200 + n, startTicks: String(n * 100), tmux_session_id: `$${n}`,
  tmux_socket: '/scratch/tmux.sock', tmux_session_name: 'switch' })
function order(s: SwitchSnapshot): SwitchSnapshot {
  s.calls.sort((a, b) => a.at - b.at).forEach((c, i) => { c.pos = i + 1 })
  s.trail.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
  return s
}
const items: SwitchItem[] = [
  { name: 'baseline', channel: 'C74', ts: '1', route: 'covered' },
  { name: 'openbusy', channel: 'C74', ts: '2', route: 'covered', open: true },
  { name: 'pretyped', channel: 'C74', ts: '3', route: 'typed' },
  { name: 'posttyped', channel: 'C74', ts: '4', route: 'typed' },
  { name: 'opentyped', channel: 'C74', ts: '5', route: 'typed', open: true },
  { name: 'prebusy', channel: 'C74', ts: '6', route: 'covered' },
  { name: 'postbusy', channel: 'C74', ts: '7', route: 'covered' },
]
function history(): SwitchSnapshot {
  const s: SwitchSnapshot = { at: 10000, row: { instance_id: 'cscb_switch', labels: { service: 'cscb', persona: 'switch' },
    agent: 'claude', session_id: 'session', jsonl_path: '/scratch/home/session.jsonl', cwd: '/scratch/work', state: 'waiting',
    tmux_session_name: 'switch', tmux_socket: '/scratch/tmux.sock', busy_send: 'covered' },
    queue: [], hooks: [], results: [], transcript: [], calls: [], life: life(3), trail: [], launchOutcomes: [],
    launches: [[], ['--resume', 'session'], ['--resume', 'session']].map(argv => ({ instance_id: 'cscb_switch', cwd: '/scratch/work', argv })), items: structuredClone(items) }
  let pid = 1000
  const call = (at: number, args: string[], verb = 'send-keys') => {
    const c = { pos: 0, at, parent: 42, pid: pid++, verb, instance: s.row.instance_id, args }
    s.calls.push(c)
    if (verb === 'send-keys') s.trail.push({ event: 'ad.send_keys.called', source: 'ad_send_keys', instance_id: c.instance,
      caller_pid: c.pid, ts: iso(at), outcome: 'ok', row_state: 'waiting', allow_pending: false })
    return c
  }
  call(100, ['--delivery', 'busy_send', '--send-mode', 'steer_turn'], 'spawn')
  s.launchOutcomes.push({ at: 110, parent: 42, verb: 'spawn', outcome: 'ok' })
  for (const [at, delivery] of [[3100, 'typed'], [6100, 'busy_send']] as const) {
    const flags = ['--delivery', delivery, ...(delivery === 'busy_send' ? ['--send-mode', 'steer_turn'] : [])]
    call(at, flags, 'spawn'); call(at + 10, [], 'get'); call(at + 20, flags, 'resume')
    s.launchOutcomes.push({ at: at + 5, parent: 42, verb: 'spawn', outcome: 'ErrInstanceIdCollision' },
      { at: at + 30, parent: 42, verb: 'resume', outcome: 'ok' })
    s.trail.push({ event: 'ad.resume.moved_to_pending', source: 'ad_resume', instance_id: s.row.instance_id, session_id: 'session', ts: iso(at + 29) })
  }
  for (const [i, expected] of s.items.entries()) {
    const seq = i + 1, at = seq * 1000, text = `part ${expected.name}`, text_hash = hash(text)
    const common = { instance_id: s.row.instance_id, session_id: s.row.session_id, pid: life(seq < 3 ? 1 : seq < 6 ? 2 : 3).pid }
    const inputAt = expected.name === 'pretyped' || expected.name === 'prebusy' ? at + 200 : at + 1
    const switchedPair = ['pretyped', 'posttyped'].includes(expected.name)
    const submittedAt = expected.name === 'posttyped' ? 3020 : at
    s.queue.push({ kind: 'accepted', seq, channel: expected.channel, ts: expected.ts, received_at: submittedAt - 1 }, { kind: 'fixed', seq, parts: [text] })
    const intent = { kind: 'submitted', seq, part: 1, attempt: 1, at: submittedAt, ...common, caller_uuid: `caller-${seq}`, delivery_request_id: `request-${seq}` }
    if (expected.route === 'covered' || switchedPair) {
      s.queue.push(intent)
      call(switchedPair ? submittedAt + 1 : inputAt, ['--text', text, '--send-mode', 'steer_turn', '--confirmed-delivery=true', '--caller-uuid', intent.caller_uuid, '--delivery-request-id', intent.delivery_request_id])
      s.results.push({ ...intent, lookup: 'found', at: inputAt + 8, result: { caller_uuid: intent.caller_uuid, request_id: intent.delivery_request_id,
        ...common, class: 'delivered_confirmed', final: true, resend_safe: false, launch_token: `launch-${seq}` } })
    }
    if (switchedPair) {
      const observation = s.results.at(-1)!
      observation.result = { ...observation.result, class: 'not_started', final: true, reason: 'delivery_switched', resend_safe: true, retry_with: 'new_id' }
      s.queue.push({ kind: 'refused', seq, attempt: 1, at: inputAt - 10 })
    }
    if (expected.route === 'typed') {
      s.queue.push({ kind: 'sent', seq, part: 1, attempt: switchedPair ? 2 : 1, send_kind: 'text', at: inputAt - 0.25,
        session_id: s.row.session_id, transcript_path: s.row.jsonl_path })
      call(inputAt, ['--text', text, '--no-enter=true'])
      call(inputAt + 1, ['--key', 'Enter'])
    } else s.hooks.push({ command: 'covered-take-in', event: 'FileChanged', at: String((inputAt + 1) / 1000), text_hash, ...common })
    s.hooks.push({ command: 'submitted', event: 'UserPromptSubmit', at: String((inputAt + 2) / 1000), text_hash, ...common },
      { command: expected.open ? 'receipt-only' : 'receipt', event: expected.open ? 'none' : 'Stop', at: String((inputAt + 4) / 1000), text_hash, ...common })
    s.transcript.push({ type: 'user', sessionId: s.row.session_id, uuid: `uuid-${seq}`, timestamp: iso(inputAt + 3), message: { role: 'user', content: text } })
    s.queue.push({ kind: 'delivered', seq, part: 1, at: inputAt + 5, receipt: expected.route === 'typed'
      ? { path: s.row.jsonl_path, uuid: `uuid-${seq}` } : { path: 'agent-director:get-delivery', uuid: intent.delivery_request_id },
      ...(expected.route === 'covered' ? { ad: { session_id: s.row.session_id, launch_token: `launch-${seq}` } } : {}) })
  }
  return order(s)
}
function oneWakeHistory(): SwitchSnapshot {
  const s = history()
  for (const [name, at] of [['prebusy', 6181], ['postbusy', 6191]] as const) {
    const send = s.calls.find(c => c.args.includes(`part ${name}`))!
    sendOutcome(s, send).ts = iso(at); send.at = at
  }
  s.queue.find(r => r.kind === 'accepted' && r.seq === 7)!.received_at = 6189
  s.queue.find(r => r.kind === 'submitted' && r.seq === 7)!.at = 6190
  for (const h of s.hooks) {
    if (h.text_hash === hash('part prebusy') || h.text_hash === hash('part postbusy')) h.wake_id = 'shared-wake'
    if (h.text_hash === hash('part prebusy') && h.command === 'receipt') { h.command = 'receipt-only'; h.event = 'none' }
    if (h.text_hash !== hash('part postbusy')) continue
    h.at = String((({ 'covered-take-in': 6201.5, submitted: 6203, receipt: 6206 } as Record<string, number>)[h.command]!) / 1000)
  }
  s.transcript.find(t => t.message?.content === 'part postbusy')!.timestamp = iso(6204)
  s.queue.find(r => r.kind === 'delivered' && r.seq === 7)!.at = 6207
  return order(s)
}

test('b.vz1 accept: switch prebusy/postbusy share one wake and Stop', async () => {
  await assertHistory(oneWakeHistory())
})
test.each(['take-in', 'submitted', 'receipt', 'delivered'] as const)('b.vz1 switch rejects busy %s out of Pair order', async fault => {
  const s = oneWakeHistory()
  if (fault === 'delivered') {
    const head = s.queue.findIndex(r => r.kind === 'delivered' && r.seq === 6), tail = s.queue.findIndex(r => r.kind === 'delivered' && r.seq === 7)
    ;[s.queue[head], s.queue[tail]] = [s.queue[tail], s.queue[head]]
  } else {
    const command = fault === 'take-in' ? 'covered-take-in' : fault === 'receipt' ? 'receipt' : 'submitted'
    const h = s.hooks.find(h => h.text_hash === hash('part postbusy') && h.command === command)!
    h.at = String((fault === 'take-in' ? 6200.5 : fault === 'submitted' ? 6201.8 : 6203.5) / 1000)
  }
  await expectRejectionToThrow(assertHistory(s))
})
test('review TR1 switch rejects completion order alone after a valid baseline', async () => {
  const s = history()
  await assertHistory(s)
  const receipt = s.hooks.find(h => h.text_hash === hash('part prebusy') && h.command === 'receipt')!
  receipt.command = 'receipt-only'; receipt.event = 'none'
  s.hooks.push({ ...receipt, command: 'stop', event: 'Stop', at: '7.01' })
  await expectRejectionToThrow(assertHistory(s), 'busy Pair completion order')
})
test('b.vz1 switch Typed still rejects successor input before prior Stop', async () => {
  const s = history()
  s.hooks.find(h => h.text_hash === hash('part pretyped') && h.command === 'receipt')!.at = '4.01'
  await expectRejectionToThrow(assertHistory(s), 'successor overtook Stop')
})
function held(): SwitchSnapshot {
  const s = history()
  s.at = 3050; s.life = life(1); s.launches = s.launches.slice(0, 1)
  s.launchOutcomes = s.launchOutcomes.filter(o => o.at <= s.at)
  s.trail = s.trail.filter(t => Date.parse(t.ts) <= s.at)
  s.row.state = 'working'
  s.items = s.items.slice(0, 4)
  s.queue = s.queue.filter(r => r.seq < 3 || [3, 4].includes(r.seq) && ['accepted', 'fixed', 'submitted'].includes(r.kind))
  s.hooks = s.hooks.filter(h => ['part baseline', 'part openbusy'].map(hash).includes(h.text_hash))
  s.transcript = s.transcript.slice(0, 2)
  s.results = s.results.slice(0, 4)
  for (const [i, at] of [[2, 3008], [3, 3028]]) {
    s.results[i]!.at = at
    s.results[i]!.result = { ...s.results[i]!.result, class: 'held', final: false, resend_safe: false, launch_token: null }
  }
  s.calls = s.calls.filter(c => c.at <= s.at)
  return s
}
function switching(delivery: 'typed' | 'busy_send'): [SwitchSnapshot, SwitchSnapshot] {
  const a = held(), b = structuredClone(a), all = history()
  if (delivery === 'busy_send') a.row.busy_send = b.row.busy_send = 'not_covered'
  b.row.busy_send = delivery === 'typed' ? 'not_covered' : 'covered'
  b.at = 3150; b.life = life(2); b.launches.push(all.launches[1]!)
  b.calls.push(...all.calls.filter(c => c.at > a.at && c.at <= b.at))
  b.calls.find(c => c.verb === 'resume')!.args = ['--delivery', delivery, ...(delivery === 'busy_send' ? ['--send-mode', 'steer_turn'] : [])]
  b.calls.find(c => c.verb === 'spawn' && c.at > a.at)!.args = ['--delivery', delivery, ...(delivery === 'busy_send' ? ['--send-mode', 'steer_turn'] : [])]
  b.trail.push(...all.trail.filter(t => Date.parse(t.ts) > a.at && Date.parse(t.ts) <= b.at))
  b.launchOutcomes.push(...all.launchOutcomes.filter(o => o.at > a.at && o.at <= b.at))
  return [a, order(b)]
}
const firstSend = (s: SwitchSnapshot) => s.calls.find(c => c.verb === 'send-keys')!
function safeRetry(): SwitchSnapshot {
  const s = history(), intent = s.queue.find(f => f.kind === 'sent' && f.seq === 3)!
  const text = s.calls.find(c => c.args.includes('part pretyped') && c.args.includes('--no-enter=true'))!
  const retry = { ...text, pid: 8000, at: text.at - 5, args: [...text.args] }
  s.calls.push(retry)
  s.trail.push({ event: 'ad.send_keys.called', source: 'ad_send_keys', caller_pid: retry.pid, instance_id: retry.instance,
    ts: iso(retry.at + 1), outcome: 'ErrSpawnNotInteractive', row_state: 'pending', allow_pending: false })
  const index = s.queue.indexOf(intent)
  s.queue.splice(index, 0, { ...intent, at: retry.at - 1 }, { kind: 'refused', seq: 3, attempt: intent.attempt, at: retry.at + 2 })
  intent.attempt++
  return order(s)
}
function reverseIndependentReadTimes(s: SwitchSnapshot): void {
  const index = s.calls.findIndex(c => c.verb === 'get'), read = s.calls[index]!
  // The server and CLI sample before flock; the later sample may append first.
  // Retain that append order. Do not pass this control through order().
  s.calls.splice(index + 1, 0,
    { ...read, pid: 9100, at: read.at + 2 },
    { ...read, pid: 9101, parent: 84, verb: 'status', at: read.at + 1 })
  s.calls.forEach((c, i) => { c.pos = i + 1 })
  expect(s.calls[index + 1]!.at).toBeGreaterThan(s.calls[index + 2]!.at)
}
describe('Test 74 switch evidence', () => {
  test('valid mixed history retains receipts, safe original Held attempt and FIFO', async () => {
    const s = history()
    await assertHistory(s)
    assertWaitingItem(held(), 'pretyped', true)
    assertSafeFallback(held(), s, 'pretyped')
    assertUnlaunched(held(), held(), ['pretyped', 'posttyped'], true)
    assertHeldItems(held(), ['pretyped', 'posttyped'])
    assertSafeFallback(held(), s, 'posttyped')
  })
  test('independent reads can reverse sampled times without changing delivery or Launch proof', async () => {
    const s = history()
    reverseIndependentReadTimes(s)
    await assertHistory(s)
    for (const delivery of ['typed', 'busy_send'] as const) {
      const [before, after] = switching(delivery)
      reverseIndependentReadTimes(after)
      assertSwitched(before, after, delivery)
    }
  })
  test.each(['duplicate position', 'backward position', 'nonfinite time'] as const)('call provenance rejects %s', fault => {
    const s = history()
    if (fault === 'duplicate position') s.calls[1]!.pos = s.calls[0]!.pos
    if (fault === 'backward position') s.calls[1]!.pos = s.calls[0]!.pos - 1
    if (fault === 'nonfinite time') s.calls[1]!.at = NaN
    expect(() => assertIdentity(s)).toThrow('call provenance')
  })
  test('serialized input still rejects reversed sampled times within one outcome millisecond', async () => {
    const s = history(), text = s.calls.find(c => c.at === 3200)!, enter = s.calls.find(c => c.at === 3201)!
    const textResult = sendOutcome(s, text), enterResult = sendOutcome(s, enter)
    text.at = 3200.8; enter.at = 3200.2
    textResult.ts = enterResult.ts = iso(3200)
    await expectRejectionToThrow(assertHistory(s), 'send call order')
  })
  test('serialized Launches still reject reversed sampled times within one outcome millisecond', () => {
    const [before, after] = switching('typed')
    after.calls.find(c => c.at === 3100)!.at = 3120.8
    after.calls.find(c => c.verb === 'resume')!.at = 3120.2
    for (const outcome of after.launchOutcomes.slice(1)) outcome.at = 3120
    after.trail.find(t => t.event === 'ad.resume.moved_to_pending')!.ts = iso(3120)
    expect(() => assertSwitched(before, after, 'typed')).toThrow('launch call order')
  })
  test.each([
    ['foreign take-in instance', (s: SwitchSnapshot) => { s.hooks[0]!.instance_id = 'foreign' }],
    ['foreign transcript session', (s: SwitchSnapshot) => { s.transcript[0]!.sessionId = 'foreign' }],
    ['stale transcript timestamp', (s: SwitchSnapshot) => { s.transcript[0]!.timestamp = iso(0) }],
    ['foreign launch receipt', (s: SwitchSnapshot) => { s.results[0]!.result.launch_token = 'foreign' }],
    ['foreign confirmed pair', (s: SwitchSnapshot) => { s.results[0]!.result.request_id = 'foreign' }],
    ['missing Typed receipt', (s: SwitchSnapshot) => { s.transcript.splice(2, 1) }],
    ['send return without receipt', (s: SwitchSnapshot) => { s.hooks = s.hooks.filter(h => !(h.text_hash === hash('part pretyped') && h.command === 'receipt')) }],
    ['duplicate take-in', (s: SwitchSnapshot) => { s.hooks.push({ ...s.hooks[0]!, command: 'submitted' }) }],
    ['duplicate original send', (s: SwitchSnapshot) => { s.calls.push({ ...firstSend(s) }) }],
    ['false confirmed flag', (s: SwitchSnapshot) => { firstSend(s).args.splice(4, 1, '--confirmed-delivery', 'false') }],
    ['duplicate confirmed flag', (s: SwitchSnapshot) => { firstSend(s).args.push('--confirmed-delivery=false') }],
    ['covered call with hidden key', (s: SwitchSnapshot) => { firstSend(s).args.push('--key', 'Escape') }],
    ['typed call with hidden send mode', (s: SwitchSnapshot) => { s.calls.find(c => c.at === 3200)!.args.push('--send-mode', 'unexpected') }],
    ['Enter with a second key', (s: SwitchSnapshot) => { s.calls.find(c => c.at === 3201)!.args.push('--key', 'Escape') }],
    ['covered successor before its own intent', (s: SwitchSnapshot) => { for (const h of s.hooks) if (h.text_hash === hash('part postbusy')) h.at = '6.004' }],
    ['missing Enter', (s: SwitchSnapshot) => { s.calls = s.calls.filter(c => !(c.args[0] === '--key' && c.at < 4000)) }],
    ['extra accepted item', (s: SwitchSnapshot) => { s.queue.push({ kind: 'accepted', seq: 8, channel: 'C74', ts: 'extra' }) }],
  ] as const)('rejects %s', async (_name, mutate) => {
    const s = history(); mutate(s)
    await expectRejectionToThrow(assertHistory(s))
  })
  test.each(['reason', 'final', 'resend_safe', 'retry_with', 'refusal', 'order'] as const)('Held retirement requires %s', fault => {
    const s = history(), r = s.results[2]!.result
    if (fault === 'refusal') s.queue = s.queue.filter(r => r.kind !== 'refused')
    else if (fault === 'order') s.queue.find(r => r.kind === 'refused')!.at = 9999
    else r[fault] = fault === 'final' || fault === 'resend_safe' ? false : 'wrong'
    expect(() => assertSafeFallback(held(), s, 'pretyped')).toThrow()
  })
  test.each(['unknown', 'foreign', 'missing-refusal', 'early-typed', 'missing-final'] as const)('second Held Pair retirement rejects %s', async fault => {
    const before = held(), s = history()
    const intent = s.queue.find(r => r.kind === 'submitted' && r.seq === 4)!
    const observation = s.results.find(r => r.delivery_request_id === intent.delivery_request_id)!
    if (fault === 'unknown') { observation.lookup = 'unknown'; delete observation.result }
    if (fault === 'foreign') observation.result.request_id = 'foreign'
    if (fault === 'missing-final') observation.result.final = false
    if (fault === 'missing-refusal') s.queue = s.queue.filter(r => !(r.kind === 'refused' && r.seq === 4))
    if (fault === 'early-typed') s.queue.find(r => r.kind === 'refused' && r.seq === 4)!.at = 5000
    expect(() => assertSafeFallback(before, s, 'posttyped')).toThrow()
    await expectRejectionToThrow(assertHistory(s))
  })
  test.each(['missing', 'unknown', 'foreign', 'same Pair', 'swapped order'] as const)('several Held Pairs rejects %s', fault => {
    const s = held()
    if (fault === 'missing') s.results.pop()
    if (fault === 'unknown') s.results[3]!.lookup = 'unknown'
    if (fault === 'foreign') s.results[3]!.result.instance_id = 'foreign'
    if (fault === 'same Pair') {
      const a = s.queue.find(r => r.kind === 'submitted' && r.seq === 3)!, b = s.queue.find(r => r.kind === 'submitted' && r.seq === 4)!
      b.caller_uuid = a.caller_uuid; b.delivery_request_id = a.delivery_request_id
    }
    expect(() => assertHeldItems(s, fault === 'swapped order' ? ['posttyped', 'pretyped'] : ['pretyped', 'posttyped'])).toThrow()
  })
  test.each(['not-final-held', 'foreign-pair', 'worker-took-it'] as const)('waiting evidence rejects %s', fault => {
    const s = held()
    if (fault === 'not-final-held') s.results[2]!.result.final = true
    if (fault === 'foreign-pair') s.results[2]!.result.caller_uuid = 'foreign'
    if (fault === 'worker-took-it') s.hooks.push({ command: 'submitted', text_hash: hash('part pretyped') })
    expect(() => assertWaitingItem(s, 'pretyped', true)).toThrow()
  })
  test.each(['coverage', 'launch', 'call'] as const)('configuration cannot change %s before restart', fault => {
    const a = held(), b = held()
    if (fault === 'coverage') b.row.busy_send = 'not_covered'
    if (fault === 'launch') b.life = life(2)
    if (fault === 'call') b.calls.push({ ...b.calls[0]!, pos: 20, verb: 'resume' })
    expect(() => assertUnlaunched(a, b, ['pretyped'], true)).toThrow()
  })
  test.each(['typed', 'busy_send'] as const)('%s resume keeps the native conversation and changes Launch', delivery => {
    const [a, b] = switching(delivery)
    expect(a.row).not.toHaveProperty('launch_started_at')
    expect(b.row).not.toHaveProperty('launch_started_at')
    assertSwitched(a, b, delivery)
    b.row.session_id = 'replacement'
    expect(() => assertSwitched(a, b, delivery)).toThrow()
  })
  test.each(['worker', 'successful-spawn', 'successful-resume', 'missing-outcome', 'duplicate-outcome', 'foreign-parent',
    'stale-outcome', 'no-get', 'reuse-probe', 'no-trail', 'restored', 'old-process'] as const)('switch rejects %s', fault => {
    const [a, b] = switching('typed'), resume = b.calls.find(c => c.verb === 'resume')!
    if (fault === 'worker') b.launches.push({ ...b.launches.at(-1)! })
    if (fault.startsWith('successful-')) {
      const verb = fault === 'successful-spawn' ? 'spawn' : 'resume'
      b.calls.push({ ...resume, pid: 9999, at: 3140, verb })
      b.launchOutcomes.push({ at: 3142, parent: 42, verb, outcome: 'ok' })
      if (verb === 'resume') b.trail.push({ ...b.trail.at(-1)!, ts: iso(3141) })
    }
    if (fault === 'missing-outcome') b.launchOutcomes.pop()
    if (fault === 'duplicate-outcome') b.launchOutcomes.push({ ...b.launchOutcomes.at(-1)! })
    if (fault === 'foreign-parent') b.launchOutcomes.at(-1)!.parent = 999
    if (fault === 'stale-outcome') b.launchOutcomes.at(-1)!.at = 10
    if (fault === 'no-get') b.calls = b.calls.filter(c => c.verb !== 'get')
    if (fault === 'reuse-probe') b.calls.find(c => c.at === 3100)!.args.push('--reuse-finished')
    if (fault === 'no-trail') b.trail = b.trail.filter(t => t.event !== 'ad.resume.moved_to_pending')
    if (fault === 'restored') b.trail.push({ ...b.trail.at(-1)!, event: 'ad.resume.restored', ts: iso(3140) })
    if (fault === 'old-process') b.life = { ...a.life! }
    expect(() => assertSwitched(a, order(b), 'typed')).toThrow()
  })
  test('post-return log projection preserves collision and successful resume separately', () => {
    const ref = '"switch" (key=switch)', id = 'cscb_switch'
    const rows = readLaunchOutcomes([
      `[${iso(3105)}] [slack] spawnForPersona: ErrInstanceIdCollision for ${ref} — fetching current state`,
      `[${iso(3130)}] [slack] spawnForPersona: resumed ${ref}`,
      `[${iso(3140)}] [slack] spawnForPersona: resumed "other" (key=other)`,
    ].join('\n'), ref, id, 42)
    expect(rows).toEqual(switching('typed')[1].launchOutcomes.slice(1))
  })
  test.each([[500, 'Enter'], [1500, 'Escape'], [3150, 'Enter'], [3202.5, 'Enter']] as const)('rejects unpaired key at %s (%s)', async (at, key) => {
    const s = history(), c = { ...firstSend(s), pid: 9000, at, args: ['--key', key] }
    s.calls.push(c)
    s.trail.push({ event: 'ad.send_keys.called', source: 'ad_send_keys', caller_pid: c.pid, instance_id: c.instance,
      ts: iso(at), outcome: 'ok', row_state: 'waiting', allow_pending: false })
    await expectRejectionToThrow(assertHistory(order(s)))
  })
  test('proven pre-input refusal plus one successful transaction retains receipts', async () => {
    const s = safeRetry()
    await assertHistory(s)
    assertSafeFallback(held(), s, 'pretyped')
  })
  test('waiting inside the original call does not become a second transaction', async () => {
    const s = history(), c = s.calls.find(c => c.at === 3200)!
    sendOutcome(s, c).ts = iso(3201)
    await assertHistory(order(s))
  })
  test.each(['uncertain', 'arbitrary-error', 'actual-handover', 'wrong-state', 'allow-pending', 'missing-refusal', 'late-refusal', 'retype'] as const)(
    'retry rejects %s', async fault => {
      const s = safeRetry(), result = s.trail.find(t => t.caller_pid === 8000)!
      if (fault === 'uncertain') result.outcome = 'ErrSubmissionUnconfirmed'
      if (fault === 'arbitrary-error') result.outcome = 'ErrTmuxSendKeys'
      if (fault === 'actual-handover') result.outcome = 'ok'
      if (fault === 'wrong-state') result.row_state = 'working'
      if (fault === 'allow-pending') result.allow_pending = true
      if (fault === 'missing-refusal') s.queue = s.queue.filter(f => !(f.seq === 3 && f.kind === 'refused' && f.attempt === 2))
      if (fault === 'late-refusal') s.queue.find(f => f.seq === 3 && f.kind === 'refused' && f.attempt === 2)!.at = 3201
      if (fault === 'retype') s.queue.find(f => f.seq === 3 && f.kind === 'sent' && f.attempt === 3)!.send_kind = 'retype'
      await expectRejectionToThrow(assertHistory(s))
    })
  test.each(['missing', 'duplicate', 'foreign-pid', 'foreign-instance', 'too-early', 'too-late'] as const)('send outcome rejects %s', async fault => {
    const s = history(), c = firstSend(s), result = sendOutcome(s, c)
    if (fault === 'missing') s.trail.splice(s.trail.indexOf(result), 1)
    if (fault === 'duplicate') s.trail.push({ ...result })
    if (fault === 'foreign-pid') result.caller_pid++
    if (fault === 'foreign-instance') result.instance_id = 'foreign'
    if (fault === 'too-early') result.ts = iso(0)
    if (fault === 'too-late') result.ts = iso(9999)
    await expectRejectionToThrow(assertHistory(s))
  })
  test('finished row needs no live worker or pending-only timestamp', async () => {
    const s = history(); s.row.state = 'ended'; s.life = null
    assertIdentity(s)
    await assertHistory(s)
    s.row.state = 'waiting'
    expect(() => assertIdentity(s)).toThrow()
  })
  test('receipt-only proves receipt without claiming Stop', async () => {
    await assertReceived(history(), 'openbusy', false)
    await expectRejectionToThrow(assertReceived(history(), 'openbusy', true))
  })
  test('failure diagnostics keep known metadata and print no projected private string', () => {
    const known = diagnoseSwitch(history(), 'opentyped')
    expect(known.row).toEqual({ state: 'waiting', busy_send: 'covered', relay_mode: undefined, turn_starts: undefined, launch_token: false })
    expect(known.item.name).toBe('opentyped')
    expect(known.item.route).toBe('typed')
    expect(known.item.records.map((r: any) => r.kind)).toEqual(['accepted', 'fixed', 'sent', 'delivered'])
    expect(known.item.sends).toEqual([
      { text: true, no_enter: true, key: undefined, send_mode: undefined, confirmed_delivery: false, allow_pending: false, outcome: 'ok', row_state: 'waiting' }])
    expect(known.item.worker).toEqual([{ command: 'submitted', event: 'UserPromptSubmit' }, { command: 'receipt-only', event: 'none' }])
    // An injected reply reminder is visible by source and marker, never by its text or target seq.
    const reminded = history(), at = reminded.queue.length
    reminded.queue.push({ kind: 'accepted', seq: 98, source: 'interject', sender: 'reply-reminder', text: `remind ${LEAK_SENTINEL}`, reminder_for: 5 })
    const tail = diagnoseSwitch(reminded).queue_tail
    expect(tail[tail.length - 1]).toEqual({ kind: 'accepted', source: 'interject', reminder: true })
    // The fixture's Slack acceptances carry no source field; a present one passes the vocabulary.
    const slack = tail.filter((r: any) => r.kind === 'accepted').slice(0, -1)
    expect(slack.length).toBeGreaterThan(0)
    expect(slack.every((r: any) => r.source === undefined && r.reminder === false)).toBe(true)
    reminded.queue.push({ kind: 'accepted', seq: 97, source: 'slack', channel: 'C74', ts: '9' })
    expect(diagnoseSwitch(reminded).queue_tail.at(-1)).toEqual({ kind: 'accepted', source: 'slack', reminder: false })
    reminded.queue.pop()
    expect(tail.filter((r: any) => r.kind !== 'accepted').every((r: any) => Object.keys(r).join() === 'kind')).toBe(true)
    expect(JSON.stringify(tail)).not.toContain(LEAK_SENTINEL)
    expect(reminded.queue.length).toBe(at + 1)
    // Poison every projected string: short ids, paths, message fragments, hashes and fake credentials.
    const poison = [`cscb_${LEAK_SENTINEL}`, 'C0T74SWITCH', 'private.log', `/scratch/${LEAK_SENTINEL}/x`, fakeToken(BOT_TOKEN_PREFIX),
      `private note ${LEAK_SENTINEL}`, hash(LEAK_SENTINEL), `part ${LEAK_SENTINEL}`]
    const s = history(), p = (i: number) => poison[i % poison.length]!
    s.row = { ...s.row, state: p(0), busy_send: p(1), relay_mode: p(2), turn_starts: p(3), launch_token: p(4) }
    const item = s.queue.find(r => r.kind === 'accepted' && r.ts === '5')!
    s.queue.forEach((r, i) => { if (r.seq === item.seq && r.kind !== 'accepted' && r.kind !== 'fixed') Object.assign(r, { kind: p(i), reason: p(i + 1), attempt: p(i + 2) }) })
    s.queue.push({ kind: p(5), seq: 99, reason: p(6) })
    s.queue.push({ kind: 'accepted', seq: 100, source: p(1), sender: p(2), text: p(3), reminder_for: p(4) })
    s.hooks.forEach((h, i) => { h.command = h.text_hash === hash('part opentyped') ? h.command : p(i); h.event = p(i + 3) })
    s.calls.forEach((c, i) => { if (c.verb !== 'send-keys') c.verb = p(i); else if (c.args.includes('--key')) c.args = ['--key', p(i), '--send-mode', p(i + 1)] })
    s.trail.forEach((t, i) => { t.outcome = p(i); t.row_state = p(i + 4) })
    s.items.find(i => i.name === 'opentyped')!.route = p(7) as any
    const unpaired = structuredClone(s); unpaired.trail = []
    const outputs = [diagnoseSwitch(s, 'opentyped'), diagnoseSwitch(s, p(0)), diagnoseSwitch(s, 'absent'), diagnoseSwitch(unpaired, 'opentyped')]
    const serialized = JSON.stringify(outputs)
    for (const value of poison) expect(serialized).not.toContain(value)
    for (const fragment of [LEAK_SENTINEL, 'C0T74', 'private', '/scratch', 'xoxb', 'cscb_', 'part ']) expect(serialized).not.toContain(fragment)
    expect(outputs[0]!.row.state).toBe('other')
    expect(outputs[1]!.item).toEqual({ name: 'other', unavailable: 'evidence' })
    expect(outputs[3]!.last_sends.every((x: any) => x.outcome === 'unpaired')).toBe(true)
    expect(outputs[0]!.queue_tail.at(-1)).toEqual({ kind: 'accepted', source: 'other', reminder: true })
    assertNoLeak(serialized, 'Test 74 failure diagnostics')
  })
  test('the Test 74 wait prints diagnostics only after its unchanged timeout failure', () => {
    const script = readFileSync(join(import.meta.dir, 'integration/test-74-fmk-agent-delivery-switch.sh'), 'utf8')
    const wait = /t74_wait\(\) \{\n([\s\S]*?)\n\}/.exec(script)?.[1]
    expect(wait?.split('\n').map(l => l.trim())).toEqual([
      '_scenario_check_timeout 180 "Test 74 evidence not established: $*"',
      '_scenario_poll_until 180 t74_observe "$@" && return 0',
      't74_diagnose "$@"',
      'fail "Test 74 evidence not established: $* (not within 180s)"'])
    const diagnose = /t74_diagnose\(\) \{\n([\s\S]*?)\n\}/.exec(script)?.[1] ?? ''
    expect(diagnose).not.toMatch(/\bfail\b|\bexit\b|return 0/)
  })
  test('Test 74 opts out of reply reminders, so no injected item takes a turn it never releases', () => {
    const script = readFileSync(join(import.meta.dir, 'integration/test-74-fmk-agent-delivery-switch.sh'), 'utf8')
    // Top level, inherited by the one persona. The only later write is the Agent Delivery switch, which keeps it.
    const writes = script.split('\n').filter(line => line.includes('| write_config'))
    expect(writes).toHaveLength(2)
    expect(writes[0]).toContain("health_check_interval:0,stop_hook_bootstrap:false}' | write_config")
    expect(writes[1]).toContain("jq --arg delivery \"${after}\" '.personas[0].agent_delivery=$delivery'")
    expect(script.match(/stop_hook_bootstrap/g)).toHaveLength(1)
  })
  test('Typed waiting items are accepted but unsent, never a synthetic Held', () => {
    const s = held()
    s.row.busy_send = 'not_covered'
    s.queue = s.queue.filter(r => r.seq !== 3 || r.kind !== 'submitted')
    s.calls = s.calls.filter(c => c.at < 3000)
    assertWaitingItem(s, 'pretyped', false)
    s.queue.push({ kind: 'sent', seq: 3 })
    expect(() => assertWaitingItem(s, 'pretyped', false)).toThrow()
  })
  test.each(['pretyped', 'prebusy'])('release %s passes earlier receipt-only turns without changing evidence', async name => {
    const s = history(), text_hash = hash(`part ${name}`), index = s.items.findIndex(i => i.name === name)
    s.items = s.items.slice(0, index + 1)
    s.queue = s.queue.filter(r => r.seq <= index + 1)
    const receiptAt = s.hooks.find(h => h.text_hash === text_hash && h.command === 'receipt')!.at
    s.hooks = s.hooks.filter(h => Number(h.at) < Number(receiptAt))
    s.row.busy_send = name === 'pretyped' ? 'not_covered' : 'covered'
    s.life = life(name === 'pretyped' ? 2 : 3)
    const original = structuredClone(s.hooks), fresh = { row: { ...s.row }, hooks: s.hooks, life: { ...s.life } }
    expect((await selectRelease(s, fresh, name)).text_hash).toBe(text_hash)
    expect(s.hooks).toEqual(original)
    fresh.life.startTicks = '999'
    await expectRejectionToThrow(selectRelease(s, fresh, name), 'fresh control binding')
  })
  test('entry refuses on the host before package/client discovery', () => {
    const home = mkdtempSync(join(tmpdir(), 'switch-entry-'))
    try {
      const r = runInFakeHome({ home, scriptPath: fixture, tools: [], args: ['capture', 'switch', '/absent'], env: { CSCB_PKG_DIR: '/absent' } })
      expect(r.observedHomedir).toBe(home)
      expect(r.status).toBe(2)
      expect(r.stderr).toContain('requires CI image')
      expect(r.stderr).not.toContain('Cannot find')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})

describe('switch output descriptors (scratch only)', () => {
  test.each(['snapshot', 'control'] as const)('%s replaces/appends regular files and creates missing ones', kind => {
    const root = mkdtempSync(join(tmpdir(), 'switch-files-')), dir = join(root, 'evidence'), path = join(dir, 'output')
    mkdirSync(dir)
    try {
      if (kind === 'snapshot') {
        writeEvidence(root, path, 'long original')
        writeEvidence(root, path, 'new')
        expect(readFileSync(path, 'utf8')).toBe('new')
      } else {
        publishControl(root, path, 'receipt:one')
        publishControl(root, path, 'receipt:two')
        expect(readFileSync(path, 'utf8')).toBe('receipt:one\nreceipt:two\n')
        expect(() => publishControl(root, path, 'receipt:two')).toThrow()
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each(['snapshot', 'control'] as const)('%s rejects live and dangling symlinks without touching targets', kind => {
    const scratch = mkdtempSync(join(tmpdir(), 'switch-links-')), root = join(scratch, 'scenario'), dir = join(root, 'evidence')
    mkdirSync(dir, { recursive: true })
    try {
      for (const live of [false, true]) {
        const outside = join(scratch, live ? 'live-target' : 'missing-target'), path = join(dir, live ? 'live-link' : 'dangling-link')
        if (live) writeFileSync(outside, 'original')
        symlinkSync(outside, path)
        expect(() => kind === 'snapshot' ? writeEvidence(root, path, 'changed') : publishControl(root, path, 'receipt:changed')).toThrow()
        expect(existsSync(outside)).toBe(live)
        if (live) expect(readFileSync(outside, 'utf8')).toBe('original')
      }
    } finally { rmSync(scratch, { recursive: true, force: true }) }
  })
})

test('shared preview printer uses the production clause and shell quoting', async () => {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/fmk-texts.ts'), 'utf8')
  const tree = ts.createSourceFile('printer.ts', source, ts.ScriptTarget.Latest, true)
  let entry: ts.PropertyAssignment | undefined
  function visit(node: ts.Node): void {
    if (ts.isPropertyAssignment(node) && node.name.getText(tree) === 'agentDeliveryChangeClause') entry = node
    ts.forEachChild(node, visit)
  }
  visit(tree)
  expect(entry).toBeDefined()
  // Extract only this entry and its pure printer helpers. Never evaluate the
  // printer entrypoint, discovery, native clients or executable guard.
  const helpers = ['expectArguments', 'checkOneOf', 'packageExport', 'packageFunction', 'builtString']
  const body = tree.statements.filter(n => ts.isFunctionDeclaration(n) && helpers.includes(n.name?.text ?? ''))
    .map(n => n.getText(tree)).join('\n')
  const code = ts.transpile(`${body}\nreturn (${entry!.initializer.getText(tree)});`, { target: ts.ScriptTarget.ESNext })
  const captured: unknown[] = []
  const fail = (_code: unknown, message: string): never => { const error = new Error(message); captured.push(error); throw error }
  const printer = new Function('usageFail', 'fail', 'PRINTER_FAIL_EXIT', code)((message: string) => fail(2, message), fail, 1)
  const seen: string[] = []
  const context = { importPackageModule: async (path: string) => {
    seen.push(path)
    if (path === 'reload-preview-clauses.ts') return { agentDeliveryChangeClause }
    if (path === 'conflict-latch.ts') return { shellQuoteSessionName }
    throw new Error('unexpected package import')
  } }
  try {
    for (const [before, after] of [['busy_send', 'typed'], ['typed', 'busy_send']] as const) {
      const name = "O'Neil bot", actual = await printer.print([before, after, name], context)
      captured.push(actual)
      expect(actual).toBe(agentDeliveryChangeClause(before, after, shellQuoteSessionName(name)!))
    }
    expect(seen).toEqual(['conflict-latch.ts', 'reload-preview-clauses.ts', 'conflict-latch.ts', 'reload-preview-clauses.ts'])
    await expectRejectionToThrow(printer.print(['unknown', 'typed', 'bot'], context))
    await expectRejectionToThrow(printer.print(['typed', 'busy_send', 'unsafe\nname'], context))
  } finally {
    assertNoLeak(captured, 'switch preview printer outputs and errors')
  }
  const script = readFileSync(join(import.meta.dir, 'integration/test-74-fmk-agent-delivery-switch.sh'), 'utf8')
  expect(script).toContain('bun "${PRINTER}" agentDeliveryChangeClause')
  expect(readFileSync(fixture, 'utf8')).not.toContain("command === 'clause'")
})

describe('switch opt-in control cursor, inert shell only', () => {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
  const setup = source.slice(source.indexOf('DISPLAY_CONTROL='), source.indexOf('DISPLAY_TEXT=""'))
  const controls = source.slice(source.indexOf('display_controls() {'), source.indexOf('\nprint_manual_start()'))
  test.each(['1 0 1', '0 1 0'])('consumed controls survive coverage sequence %s', sequence => {
    const home = mkdtempSync(join(tmpdir(), 'switch-cursor-'))
    try {
      const shell = join(home, 'control.sh')
      // Extract only fixture control bookkeeping, never the stub entrypoint,
      // AD hooks, terminal input loop, server, CLI or native executable.
      writeFileSync(shell, `set -euo pipefail
STUB_DIR="$1"; SESSION_ID=own; MODE=displayed-states; MODE_DISPLAYED_STATES=displayed-states
stub_self_exit() { exit 31; }
display_record() { printf '%s\\n' "$1" >> "$STUB_DIR/events"; }
append_user_receipt() { printf '%s\\n' "$1" >> "$STUB_DIR/receipts"; }
display_payload() { :; }
fire_hooks() { :; }
STOP_HOOKS=(inert)
touch "$STUB_DIR/stub-claude-switch-cursor"
printf 'receipt-only\\nstop\\n' > "$STUB_DIR/stub-claude-hooks.own"
DISPLAY_TEXT=payload; DISPLAY_TEXT_HASH=hash
FIRST_LAUNCH=1
for COVERED in ${sequence}; do
  # The Bot's first Launch is fresh, as in Test 74; later ones resume its
  # Conversation. A covered resume without a cursor is a stub fault.
  if (( FIRST_LAUNCH )); then RESUME_SID=''; FIRST_LAUNCH=0; else RESUME_SID=own; fi
${setup}
  DISPLAY_STOP_DUE=0; DISPLAY_AGENT_ID=''; declare -A DISPLAY_HOOK_PIDS=()
${controls}
  display_controls
done
[[ $(< "$STUB_DIR/events") == $'receipt-only\\nstop' ]]
[[ $(< "$STUB_DIR/receipts") == payload ]]
[[ $(< "$STUB_DIR/stub-claude-hooks.own.cursor") == 2 ]]
`)
      const r = spawnSync('bash', [shell, home], { encoding: 'utf8', timeout: 3000, env: hostSafeChildEnv(home, { tools: ['bash', 'touch', 'mv'] }) })
      expect(r.status).toBe(0)
      expect(r.stderr).toBe('')
      expect(readFileSync(join(home, 'stub-claude-hooks.own'), 'utf8')).toBe('receipt-only\nstop\n')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
  test('the scenario uses the actual named restart and mandatory closing assertions', () => {
    const text = readFileSync(join(import.meta.dir, 'integration/test-74-fmk-agent-delivery-switch.sh'), 'utf8')
    expect(text).toContain('"${SCENARIO_CLI}" clean_restart "${KEY}"')
    for (const name of ['assert_no_server_tmux', 'assert_no_cscb_include_finished', 'assert_no_cscb_delete']) expect(shellCommandArgv(text, name)).toEqual([[name]])
    expect(text).not.toContain('lib/real-scenario.sh')
    expect(text).toContain('ad_cscb_calls "${ID}" 0 - with-pid')
    expect(text).toContain('"${SCENARIO_AD_ROOT}/ad-trail.jsonl"')
  })
})

// Execute the actual failure boundary with inert CLI/provenance functions.
test.each(['ok', 'failure', 'stderr-token', 'stdout-token'] as const)(
  'named restart publishes only leak-scanned failure streams: %s', mode => {
    const home = mkdtempSync(join(tmpdir(), 'switch-restart-diagnostic-'))
    try {
      const source = readFileSync(join(import.meta.dir, 'integration/test-74-fmk-agent-delivery-switch.sh'), 'utf8')
      const restart = source.match(/^t74_restart\(\) \{[\s\S]*?^\}/m)![0]
      const library = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
      const scan = library.match(/^count_token_like\(\) \{[\s\S]*?^\}/m)![0]
      const token = fakeToken(BOT_TOKEN_PREFIX, 'switch-restart-diagnostic')
      const out = mode === 'stdout-token' ? token : 'safe restart stdout'
      const err = mode === 'stderr-token' ? token : 'safe restart stderr'
      const shell = join(home, 'diagnostic.sh')
      writeFileSync(shell, `set -euo pipefail
SCENARIO_ROOT="$1"; SCENARIO_CLI=inert; KEY=own
cscb_run() { printf '%s\\n' "$OUTPUT"; printf '%s\\n' "$ERROR" >&2; return "$STATUS"; }
_scenario_cscb_after() { printf 'provenance\\n'; }
fail() { printf '%s\\n' "$1" >&2; exit 1; }
${scan}
${restart}
t74_restart
`)
      const result = spawnSync('bash', [shell, home], { encoding: 'utf8', timeout: 3000,
        env: hostSafeChildEnv(home, { tools: ['bash', 'cat', 'grep', 'wc'],
          extras: { OUTPUT: out, ERROR: err, STATUS: mode === 'ok' ? '0' : '1' } }) })
      expect(result.status).toBe(mode === 'ok' ? 0 : 1)
      if (mode === 'failure') {
        expect(result.stderr).toContain(err + '\n' + out)
        expect(result.stderr).toContain('actual named-Bot clean_restart failed')
      } else if (mode !== 'ok') {
        expect(result.stderr).toBe('clean_restart diagnostics contain token-like output; withheld\n')
        expect(result.stderr).not.toContain(out)
        expect(result.stderr).not.toContain(err)
      }
      expect(result.stdout).toBe(mode === 'ok' ? 'provenance\n' : '')
      assertNoLeak([result.stdout, result.stderr])
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
