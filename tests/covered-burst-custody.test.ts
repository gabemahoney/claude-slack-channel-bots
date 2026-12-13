import { afterEach, describe, expect, test } from 'bun:test'
import type { SubmittedRecord } from '../src/delivery-queue.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { makeCoveredAdSim, type CoveredAdSim, type CoveredPair } from './test-helpers/covered-ad-sim.ts'
import { cannedDeliveryLookup, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { heldSlackInput, memoryHold, seedQueue, readQueue } from './test-helpers/delivery-queue.ts'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import type { BusyDeliveryLookup } from '../src/ad-busy-send-types.ts'
import { buildCoveredOrderBreakNotice } from '../src/covered-delivery.ts'
import { makeNotifierHarness, type NotifierHarness } from './test-helpers/persona-notifier.ts'
import { makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
import { renderPersonaRef } from '../src/persona-identity.ts'
import { assertNoLeak, sentinelInMessage } from './test-helpers/credentials.ts'

const rigs: EngineHarness[] = []
const notifiers: NotifierHarness[] = []
afterEach(async () => { await Promise.all(rigs.splice(0).map(h => h.cleanup())); for (const n of notifiers.splice(0)) n.cleanup() })
type Timing = 'next_step' | 'after_turn'
// Importing the complete server would start unrelated services. Execute its
// actual callback expression only, with real builder/notifier dependencies.
function serverOrderBreak(n: NotifierHarness, posted: unknown[]) {
  const source = ts.createSourceFile('server.ts', readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const callbacks: ts.Expression[] = []
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'onCoveredOrderBreak') callbacks.push(node.initializer)
    ts.forEachChild(node, visit)
  }
  visit(source); expect(callbacks).toHaveLength(1)
  const code = ts.transpile(`const callback = ${callbacks[0]!.getText(source)}`, { target: ts.ScriptTarget.ESNext })
  return new Function('personaNotifier', 'getAppliedPersona', 'buildCoveredOrderBreakNotice', 'deliveryReporting', `${code}; return callback`)(
    n.notifier, (key: string) => n.personas.find(p => p.key === key), buildCoveredOrderBreakNotice,
    { noticePosted: (...args: unknown[]) => posted.push(args) },
  ) as (key: string, movedTs: string, seq?: number) => void
}
async function rig(timing: Timing, typed = false, publish = false) {
  let h!: EngineHarness
  const notices: string[] = [], orderBreaks: string[] = [], info: string[] = [], typedTexts: string[] = []
  const posted: unknown[] = []
  let notify: ReturnType<typeof serverOrderBreak> | undefined, notifier: NotifierHarness | undefined
  const hooks: { lookup?(pair: CoveredPair, answer: BusyDeliveryLookup | Error): Promise<BusyDeliveryLookup | Error | undefined> } = {}
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  const client = makeStubClient({
    getFn(params) { ad.calls.push({ verb: 'get', at: h.clock.now(), params: structuredClone(params) }); return h.p().row },
    async getDeliveryFn(pair) { const answer = await ad.getDeliveryFn(pair); return await hooks.lookup?.(pair, answer) ?? answer },
    async sendKeysFn(params) {
      if (!typed || params.confirmed_delivery) return ad.sendKeysFn(params)
      if (params.no_enter) {
        typedTexts.push(params.text ?? '')
        // Each old Pair must be retired durably before its part is typed.
        const item = h.queue.items('alpha').find(i => i.fixed?.parts.includes(params.text ?? ''))!
        const attempts = item.records.filter(r => r.kind === 'submitted')
        expect(attempts.every(s => item.records.some(r => r.kind === 'refused' && r.attempt === s.attempt))).toBe(true)
      }
      return h.client().sendKeys(params)
    },
  })
  h = await makeEngineHarness({ busySendTiming: () => timing, clientFor: async () => client,
    onInfo: (_key, message) => info.push(message), onCoveredBlocked: (_key, message) => notices.push(message),
    onCoveredOrderBreak: (key, ts, seq) => { orderBreaks.push(ts); notify?.(key, ts, seq) } })
  rigs.push(h); h.p().row.busy_send = 'covered'; h.p().row.state = 'working'
  if (publish) {
    const config = makeMultiPersonaConfig([{ name: 'alpha', channels: [{ id: 'C0NOTICE1', delivery: 'all' }], permission_prompts: 'C0NOTICE1' }, { name: 'beta' }], h.root)
    notifier = makeNotifierHarness(config, { clock: h.clock }); notifiers.push(notifier)
    notify = serverOrderBreak(notifier, posted)
  }
  return { h, ad, notices, orderBreaks, info, typedTexts, hooks, notifier, posted }
}
function assertOrderBreakPosts(n: NotifierHarness, movedTs: string, count: number) {
  const persona = n.personas.find(p => p.key === 'alpha')!
  const posts = n.posts('alpha')
  expect(posts).toHaveLength(count)
  expect(n.posts('beta')).toEqual([])
  for (const post of posts) {
    expect(post.channel).toBe('C0NOTICE1')
    expect(post.text).toBe(formatPersonaNotice(persona, buildCoveredOrderBreakNotice(persona, movedTs)))
    expect(post.text).toContain(movedTs)
    expect(post.text).toContain(renderPersonaRef(persona.name, persona.key))
    expect(post.text).toMatch(/may arrive after a later message/i)
    expect(post.text).not.toMatch(/PRIVATE|\/private\/|abandon[-_ ]?message|clear[-_ ]?latch/i)
  }
  assertNoLeak(n.allPosts())
}
const intents = (h: EngineHarness) => h.records().filter((r): r is SubmittedRecord => r.kind === 'submitted')
const deliveries = (h: EngineHarness) => h.records().filter(r => r.kind === 'delivered')
const lookupIds = (ad: CoveredAdSim) => ad.calls.filter(c => c.verb === 'get-delivery').map(c => (c.params as CoveredPair).delivery_request_id)
// Seed only durable pre-crash facts plus AD's separate inbox. No new production
// API or projected/sorted Pair-order view is used by the assertions.
async function seed(h: EngineHarness, ad: CoveredAdSim, timing: Timing, order: number[]) {
  for (const seq of order) {
    const item = h.queue.item('alpha', seq)!, id = `cscb/alpha/recovered-${seq}/1`
    const s: SubmittedRecord = { v: 1, kind: 'submitted', seq, attempt: item.nextAttempt, part: 1, at: 1000,
      caller_uuid: h.queue.callerUuid!(), delivery_request_id: id, instance_id: h.p().row.instance_id, session_id: h.p().row.session_id }
    await h.queue.append('alpha', s)
    await ad.sendKeysFn({ instance_id: s.instance_id, caller_uuid: s.caller_uuid, delivery_request_id: id,
      text: item.fixed!.parts[0], send_mode: timing === 'next_step' ? 'steer_turn' : 'wait_turn', confirmed_delivery: true })
  }
  ad.calls.length = 0
}

describe.each(['next_step', 'after_turn'] as const)('SR-15 custody (%s)', timing => {
  test.each([false, true])('recovery looks up and records B,C,A in physical Pair order before new work; compact=%s', async compact => {
    const { h, ad } = await rig(timing)
    for (const text of ['A', 'B', 'C', 'new D']) await h.accept(text)
    await seed(h, ad, timing, [2, 3, 1])
    if (compact) await h.queue.compact('alpha')
    ad.turnEnd()
    await h.restartServer(); await h.tick()
    expect(lookupIds(ad)).toEqual([2, 3, 1].map(n => `cscb/alpha/recovered-${n}/1`))
    expect(deliveries(h).map(r => r.seq)).toEqual([2, 3, 1])
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([2, 3, 1])
    expect(deliveries(h).map(r => r.kind === 'delivered' && r.ad?.launch_token)).toEqual(['sim-launch-1', 'sim-launch-2', 'sim-launch-3'])
    const firstNew = ad.calls.findIndex(c => c.verb === 'send-keys')
    expect(firstNew).toBeGreaterThan(ad.calls.findIndex(c => c.verb === 'get-delivery' && (c.params as CoveredPair).delivery_request_id.includes('recovered-1')))
    expect(ad.admissions.map(m => m.body)).toEqual(['B', 'C', 'A', 'new D'])
    const afterRecovery = lookupIds(ad).length
    await h.advance(3000)
    expect(lookupIds(ad).slice(afterRecovery)).toEqual(Array(3).fill(ad.admissions[3]!.pair.delivery_request_id))
  })

  test('a live released Memory Hold joins behind B,C and completes B,C,A after restart', async () => {
    const { h, ad } = await rig(timing)
    const input = heldSlackInput(memoryHold(h.clock.now()), { text: 'A' })
    await h.queue.acceptDecided('alpha', input.key, () => ({ store: input }), undefined)
    await h.accept('B'); await h.accept('C'); await h.tick()
    expect(ad.admissions.map(m => m.body)).toEqual(['B', 'C'])
    await h.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'released', at: h.clock.now() }])
    await h.queue.append('alpha', { v: 1, kind: 'fixed', seq: 1, parts: ['A'] })
    h.engine.wake('alpha'); await h.tick()
    expect(ad.admissions.map(m => m.body)).toEqual(['B', 'C', 'A'])
    ad.turnEnd(); await h.queue.compact('alpha'); await h.restartServer(); await h.tick()
    expect(deliveries(h).map(r => r.seq)).toEqual([2, 3, 1])
    expect(ad.admissions).toHaveLength(3)
  })

  test('a later Final observed during recovery waits, and is looked up again instead of cached', async () => {
    const { h, ad } = await rig(timing)
    await h.accept('first'); await h.accept('later'); await seed(h, ad, timing, [1, 2])
    const [first, later] = ad.admissions
    ad.setResult(later!.pair, { class: 'delivered_confirmed', final: true, reason: 'exact_intake', wait: null, launch_token: 'later-own-launch' })
    await h.tick()
    expect(lookupIds(ad)).toContain(later!.pair.delivery_request_id)
    expect(deliveries(h)).toEqual([])
    ad.lookup(later!.pair, cannedDeliveryLookup(null, 'retention_expired'))
    ad.setResult(first!.pair, { class: 'delivered_confirmed', final: true, reason: 'exact_intake', wait: null, launch_token: 'first-own-launch' })
    const before = lookupIds(ad).length
    await h.advance(1000)
    expect(lookupIds(ad).slice(before)).toContain(later!.pair.delivery_request_id)
    expect(deliveries(h).map(r => r.seq)).toEqual([1])
    ad.lookup(later!.pair); await h.advance(60000)
    expect(deliveries(h).map(r => r.seq)).toEqual([1, 2])
  })

  test('a blocked Pair remains a submission barrier while later Pairs are looked up and completed', async () => {
    const { h, ad } = await rig(timing)
    await h.accept('blocked'); await h.accept('later'); await h.accept('unsent'); await seed(h, ad, timing, [1, 2])
    ad.setResult(ad.admissions[0]!.pair, { class: 'not_started', final: true, reason: 'unsafe_stop', resend_safe: false, retry_with: 'none', wait: null })
    ad.setResult(ad.admissions[1]!.pair, { class: 'delivered_confirmed', final: true, reason: 'exact_intake', launch_token: 'later-own-launch', wait: null })
    await h.tick()
    expect(h.records().filter(r => r.kind === 'submission-blocked').map(r => r.seq)).toEqual([1])
    expect(deliveries(h).map(r => r.seq)).toEqual([2])
    expect(lookupIds(ad)).toEqual(ad.admissions.map(m => m.pair.delivery_request_id))
    expect(ad.admissions).toHaveLength(2)
  })

  test.each(['replacement', 'unread switch round trip'] as const)('safe not_started audit retires every Pair then resends queue order after 60 seconds: %s', async change => {
    const { h, ad } = await rig(timing)
    for (const text of ['A', 'B', 'C']) await h.accept(text)
    await seed(h, ad, timing, [2, 3, 1]); await h.tick()
    const old = ad.admissions.map(m => m.pair.delivery_request_id)
    const beforeAudit = lookupIds(ad).length
    ad.endConversation(change === 'replacement' ? 'conversation_replaced' : 'delivery_switched')
    if (change === 'replacement') h.p().row.session_id = 'new-conversation'
    await h.advance(1000)
    expect(h.records().filter(r => r.kind === 'refused').map(r => r.seq)).toEqual([2, 3, 1])
    expect(lookupIds(ad).slice(beforeAudit)).toEqual(old)
    expect(ad.admissions).toHaveLength(3)
    await h.advance(59000)
    expect(ad.admissions).toHaveLength(3)
    expect(lookupIds(ad).slice(beforeAudit)).toEqual(old)
    await h.advance(1000)
    expect(ad.admissions.slice(3).map(m => m.body)).toEqual(['A', 'B', 'C'])
    expect(ad.admissions.slice(3).every(m => !old.includes(m.pair.delivery_request_id))).toBe(true)
    expect(intents(h).slice(3).map(s => s.seq)).toEqual([1, 2, 3])
    const afterAudit = lookupIds(ad).length
    await h.advance(3000)
    expect(lookupIds(ad).slice(afterAudit)).toEqual(Array(3).fill(ad.admissions[3]!.pair.delivery_request_id))
  })

  test.each(['replacement', 'unread switch round trip'] as const)('Q3: one notice for a moved Pair with several accepted successors: %s', async change => {
    const { h, ad, orderBreaks, notifier, posted } = await rig(timing, false, true)
    const moved = sentinelInMessage('PRIVATE moved /private/order-break/body')
    for (const text of [moved, 'later B', 'later C']) await h.accept(text)
    await seed(h, ad, timing, [1, 2, 3]); await h.tick()
    ad.notStarted(ad.admissions[0]!.pair, change === 'replacement' ? 'conversation_replaced' : 'delivery_switched')
    if (change === 'replacement') h.p().row.session_id = 'new-conversation'
    await h.advance(1000)
    expect(orderBreaks).toEqual([h.queue.item('alpha', 1)!.accepted.ts])
    assertOrderBreakPosts(notifier!, h.queue.item('alpha', 1)!.accepted.ts, 1)
    expect(posted).toEqual([['alpha', 1, 'order-break']])
    expect(h.errors.some(error => String(error).includes(ad.admissions[0]!.pair.delivery_request_id) && String(error).includes(ad.admissions[1]!.pair.delivery_request_id))).toBe(true)
    await h.advance(59000)
    expect(ad.admissions).toHaveLength(3)
    await h.advance(1000)
    expect(ad.admissions.map(m => m.body)).toEqual([moved, 'later B', 'later C', moved])
    expect(orderBreaks).toEqual([h.queue.item('alpha', 1)!.accepted.ts])
    assertOrderBreakPosts(notifier!, h.queue.item('alpha', 1)!.accepted.ts, 1)
  })

  test('B2: restart after durable refusal reconstructs an unfinished later-Pair audit before any resend', async () => {
    const { h, ad, hooks, notifier, posted } = await rig(timing, false, true)
    const moved = sentinelInMessage('PRIVATE interrupted /private/audit/body')
    for (const body of [moved, 'accepted B', 'accepted C']) await h.accept(body)
    await seed(h, ad, timing, [1, 2, 3]); await h.tick()
    const [a, b, c] = ad.admissions
    ad.notStarted(a!.pair)
    let release!: (answer: BusyDeliveryLookup) => void, entered = false
    const deferred = new Promise<BusyDeliveryLookup>(resolve => { release = resolve })
    hooks.lookup = async pair => {
      if (pair.delivery_request_id === c!.pair.delivery_request_id) { entered = true; return deferred }
      return undefined
    }
    const before = lookupIds(ad).length
    await h.clock.advance(1000)
    try {
      expect(entered).toBe(true)
      expect(h.records().filter(r => r.kind === 'refused').map(r => r.seq)).toEqual([1])
      expect(lookupIds(ad).slice(before)).toEqual([a!, b!, c!].map(m => m.pair.delivery_request_id))
      assertOrderBreakPosts(notifier!, h.queue.item('alpha', 1)!.accepted.ts, 1)
    } finally {
      // stop() cancels the caller before resolving the old network operation.
      const restarting = h.restartServer()
      release(cannedDeliveryLookup(ad.result(c!.pair)!))
      await restarting
      hooks.lookup = undefined
    }
    expect(ad.admissions).toHaveLength(3)
    const recoveredAt = ad.calls.length
    await h.tick()
    const recovered = ad.calls.slice(recoveredAt)
    expect(recovered.filter(call => call.verb === 'get-delivery').map(call => (call.params as CoveredPair).delivery_request_id)).toEqual([b!, c!].map(m => m.pair.delivery_request_id))
    const firstSend = recovered.findIndex(call => call.verb === 'send-keys')
    expect(firstSend).toBeGreaterThan(recovered.findIndex(call => call.verb === 'get-delivery' && (call.params as CoveredPair).delivery_request_id === c!.pair.delivery_request_id))
    // SR-15.8 resets part retry/resend deadlines on process restart. There is
    // no inherited 60-second timer, but the reconstructed audit is mandatory.
    expect(ad.admissions.map(m => m.body)).toEqual([moved, 'accepted B', 'accepted C', moved])
    expect(ad.admissions[3]!.pair.delivery_request_id).not.toBe(a!.pair.delivery_request_id)
    assertOrderBreakPosts(notifier!, h.queue.item('alpha', 1)!.accepted.ts, 2)
    expect(posted).toEqual([['alpha', 1, 'order-break'], ['alpha', 1, 'order-break']])
    const errors = h.errors.filter(error => String(error).includes('covered-delivery-order-break'))
    expect(errors).toHaveLength(2)
    expect(errors.every(error => String(error).includes(a!.pair.delivery_request_id) && String(error).includes(b!.pair.delivery_request_id))).toBe(true)
    const after = lookupIds(ad).length
    await h.advance(3000)
    expect(lookupIds(ad).slice(after)).toEqual(Array(3).fill(b!.pair.delivery_request_id))
    assertOrderBreakPosts(notifier!, h.queue.item('alpha', 1)!.accepted.ts, 2)
  })

  test('Q4: an already completed later Pair is Order Break evidence', async () => {
    const { h, ad, orderBreaks } = await rig(timing)
    await h.accept('moved'); await h.accept('already completed'); await seed(h, ad, timing, [1, 2])
    const earlier = ad.admissions[0]!, later = ad.admissions[1]!
    await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq: 1, attempt: 1, at: h.clock.now(), reason: 'lookup-unknown: operator' })
    await h.queue.append('alpha', { v: 1, kind: 'delivered', seq: 2, part: 1, at: h.clock.now(),
      receipt: { path: 'agent-director:get-delivery', uuid: later.pair.delivery_request_id }, ad: { launch_token: 'later-launch', session_id: h.p().row.session_id, evidence_kind: 'exact_intake' } })
    ad.notStarted(earlier.pair); await h.tick()
    expect(orderBreaks).toEqual([h.queue.item('alpha', 1)!.accepted.ts])
    await h.advance(60000)
    expect(ad.admissions.map(m => m.body)).toEqual(['moved', 'already completed', 'moved'])
  })

  test('Busy Send to Typed reconciles several Pairs before typing them one at a time', async () => {
    const { h, ad, typedTexts } = await rig(timing, true)
    for (const text of ['delivered part', 'type B', 'type C']) await h.accept(text)
    await seed(h, ad, timing, [1, 2, 3])
    ad.setResult(ad.admissions[0]!.pair, { class: 'delivered_confirmed', final: true, reason: 'exact_intake', launch_token: 'own-launch', wait: null })
    ad.notStarted(ad.admissions[1]!.pair, 'delivery_switched'); ad.notStarted(ad.admissions[2]!.pair, 'delivery_switched')
    h.p().row.busy_send = 'not_covered'; h.p().row.state = 'waiting'
    await h.tick(); await h.until(() => h.queue.openCount('alpha') === 0)
    expect(typedTexts).toEqual(['type B', 'type C'])
    expect(h.order.filter(s => s.startsWith('append:delivered:') || s === 'keys:alpha')).toEqual([
      'append:delivered:1', 'keys:alpha', 'keys:alpha', 'append:delivered:2', 'keys:alpha', 'keys:alpha', 'append:delivered:3',
    ])
    expect(ad.admissions).toHaveLength(3)
  })

  test('unknown covered custody on an uncovered row is lookup-only and holds every typed successor', async () => {
    const { h, ad, typedTexts } = await rig(timing, true)
    await h.accept('unknown'); await h.accept('behind'); await seed(h, ad, timing, [1])
    ad.lookup(ad.admissions[0]!.pair, cannedDeliveryLookup(null, 'unknown'))
    h.p().row.busy_send = 'not_covered'; h.p().row.state = 'waiting'
    await h.tick(); await h.advance(120000)
    expect(typedTexts).toEqual([])
    expect(ad.calls.filter(c => c.verb === 'send-keys')).toEqual([])
    expect(deliveries(h)).toEqual([])
  })

  test('an observed Busy Send to Typed to Busy Send round trip revalidates the same Conversation before fresh submissions', async () => {
    const { h, ad, typedTexts } = await rig(timing, true)
    await h.accept('old A'); await h.accept('old B'); await seed(h, ad, timing, [1, 2]); await h.tick()
    const session = h.p().row.session_id
    const old = ad.admissions.map(m => m.pair)
    // AD safely ends Held input; CSCB observes the uncovered row while working,
    // so no Typed dispatch is currently eligible.
    ad.endConversation('delivery_switched')
    for (const pair of old) ad.lookup(pair, cannedDeliveryLookup(null, 'retention_expired'))
    h.p().row.busy_send = 'not_covered'; await h.advance(1000)
    expect(typedTexts).toEqual([])
    h.p().row.busy_send = 'covered'
    for (const pair of old) ad.lookup(pair)
    const after = ad.calls.length
    await h.accept('new C'); await h.advance(1000)
    expect(h.p().row.session_id).toBe(session)
    expect(ad.calls.slice(after).filter(c => c.verb === 'get-delivery').slice(0, 2).map(c => (c.params as CoveredPair).delivery_request_id)).toEqual(old.map(p => p.delivery_request_id))
    expect(ad.admissions).toHaveLength(2)
    await h.advance(60000)
    expect(ad.admissions.map(m => m.body)).toEqual(['old A', 'old B', 'old A', 'old B', 'new C'])
    expect(typedTexts).toEqual([])
  })
})

// SR-14.1 / SR-15.2(a): the durable Operator block is deliberately caused by
// SR-15.7, not by treating any ordinary unknown lookup as an automatic block.
describe.each(['next_step', 'after_turn'] as const)('SR-14.1 blocked Uncertain Pair (%s)', timing => {
  test.each(['Proven', 'refused', 'abandoned'] as const)('released Memory Hold waits across restart until B is %s', async resolution => {
    const { h, ad, notices, hooks } = await rig(timing)
    const held = heldSlackInput(memoryHold(h.clock.now()), { text: 'A released later' })
    await h.queue.acceptDecided('alpha', held.key, () => ({ store: held }), undefined)
    await h.accept('B'); await h.accept('C'); await h.tick()
    expect(ad.admissions.map(m => m.body)).toEqual(['B', 'C'])
    const [b, c] = ad.admissions
    // Retain observed journal facts across legitimate closed-item compaction.
    const history: ReturnType<EngineHarness['records']> = []
    const records = () => {
      for (const record of h.records()) if (!history.some(old => JSON.stringify(old) === JSON.stringify(record))) history.push(record)
      return history
    }
    const completed = () => records().filter(r => r.kind === 'delivered')
    const pairSeqs = () => records().filter(r => r.kind === 'submitted').map(r => r.seq)
    const block = () => h.records().find(r => r.kind === 'submission-blocked' && r.seq === 2)
    const cLookups = () => lookupIds(ad).filter(id => id === c!.pair.delivery_request_id).length
    // C's Final is already available, but the first recovery read cannot
    // append it until B has a durable completion resolution. SR-15.6 counts
    // B's submission-blocked as that resolution, independently of admission.
    if (resolution === 'refused') {
      ad.notStarted(b!.pair)
      ad.setResult(c!.pair, { class: 'delivered_confirmed', final: true, reason: 'exact_intake',
        launch_token: 'C-own-final', evidence_kind: 'simulated_intake', wait: null })
    } else ad.turnEnd()
    let earlyFinal = false
    hooks.lookup = async (pair, answer) => {
      if (pair.delivery_request_id === c!.pair.delivery_request_id && !block()) {
        expect(answer).toMatchObject({ lookup: 'found', result: { final: true } })
        earlyFinal = true
      }
      return answer
    }
    ad.lookup(b!.pair, cannedDeliveryLookup(null, 'unknown'))
    await h.restartServer(); await h.tick()
    expect(earlyFinal).toBe(true)
    expect(completed()).toEqual([])
    expect(block()).toMatchObject({ reason: 'lookup-unknown: later Pair accepted; automatic resend forbidden' })
    expect(notices.length).toBeGreaterThan(0)
    expect(cLookups()).toBeGreaterThan(0)
    const firstCReads = cLookups()
    expect(ad.calls.filter(call => call.verb === 'send-keys')).toHaveLength(2)
    await h.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'released', at: h.clock.now() }])
    await h.queue.append('alpha', { v: 1, kind: 'fixed', seq: 1, parts: ['A released later'] })
    h.engine.wake('alpha'); await h.advance(2000)
    expect(pairSeqs()).toEqual([2, 3])
    expect(cLookups()).toBeGreaterThan(firstCReads) // Final was fetched again, not cached.
    expect(completed().map(r => r.seq)).toEqual([3])
    expect(h.records().findIndex(r => r.kind === 'delivered' && r.seq === 3)).toBeGreaterThan(
      h.records().findIndex(r => r.kind === 'submission-blocked' && r.seq === 2))
    await h.restartServer(); await h.tick(); await h.advance(2000)
    expect(pairSeqs()).toEqual([2, 3])
    expect(ad.calls.filter(call => call.verb === 'send-keys')).toHaveLength(2)
    expect(completed().map(r => r.seq)).toEqual([3]) // B is still Uncertain: C's completion grants no A send.

    // Consume the independently retained AD Final or a durable abandonment
    // outcome. The latter tests replay/barrier release, not the CLI's head-only
    // target selection (A is now that command's head).
    ad.lookup(b!.pair)
    if (resolution === 'abandoned') await h.restartServer(root => seedQueue(root, [
      ...readQueue(root), { v: 1, kind: 'abandoned', seq: 2, at: h.clock.now() },
    ]))
    h.engine.wake('alpha')
    await h.until(() => ad.admissions.some(m => m.body === 'A released later'))
    expect(pairSeqs().slice(0, 3)).toEqual([2, 3, 1])
    if (resolution === 'Proven') expect(completed().map(r => r.seq)).toEqual([3, 2])
    if (resolution === 'refused') expect(h.records().some(r => r.kind === 'refused' && r.seq === 2)).toBe(true)
    if (resolution === 'abandoned') expect(records().some(r => r.kind === 'abandoned' && r.seq === 2)).toBe(true)
    ad.turnEnd(); await h.advance(2000)
    const expected = resolution === 'Proven' ? [3, 2, 1] : [3, 1]
    expect(completed().map(r => r.seq)).toEqual(expected)
    const journal = records(), bResolved = journal.findIndex(r => r.seq === 2 &&
      r.kind === (resolution === 'Proven' ? 'delivered' : resolution === 'refused' ? 'refused' : 'abandoned'))
    expect(bResolved).toBeGreaterThanOrEqual(0)
    expect(journal.findIndex(r => r.kind === 'submitted' && r.seq === 1)).toBeGreaterThan(bResolved)
    // Completion resolution remains Pair ordered: B's durable block, then
    // C's Final. A follows both, even if B's own later Final arrives after C.
    for (const done of completed()) expect(ad.admissions.some(m => m.pair.delivery_request_id === done.receipt.uuid)).toBe(true)
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual(expected)
  })
})
