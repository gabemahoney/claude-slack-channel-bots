import { afterEach, describe, expect, test } from 'bun:test'
import type { SubmittedRecord } from '../src/delivery-queue.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { makeCoveredAdSim, type CoveredAdSim, type CoveredPair } from './test-helpers/covered-ad-sim.ts'
import { cannedDeliveryLookup, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { heldSlackInput, memoryHold } from './test-helpers/delivery-queue.ts'

const rigs: EngineHarness[] = []
afterEach(async () => { await Promise.all(rigs.splice(0).map(h => h.cleanup())) })
type Timing = 'next_step' | 'after_turn'
async function rig(timing: Timing, typed = false) {
  let h!: EngineHarness
  const notices: string[] = [], orderBreaks: string[] = [], info: string[] = [], typedTexts: string[] = []
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  const client = typed ? makeStubClient({
    getFn: () => h.p().row, getDeliveryFn: ad.getDeliveryFn,
    async sendKeysFn(params) {
      if (params.confirmed_delivery) return ad.sendKeysFn(params)
      if (params.no_enter) {
        typedTexts.push(params.text ?? '')
        // Each old Pair must be retired durably before its part is typed.
        const item = h.queue.items('alpha').find(i => i.fixed?.parts.includes(params.text ?? ''))!
        const attempts = item.records.filter(r => r.kind === 'submitted')
        expect(attempts.every(s => item.records.some(r => r.kind === 'refused' && r.attempt === s.attempt))).toBe(true)
      }
      return h.client().sendKeys(params)
    },
  }) : ad.client
  h = await makeEngineHarness({ busySendTiming: () => timing, clientFor: async () => client,
    onInfo: (_key, message) => info.push(message), onCoveredBlocked: (_key, message) => notices.push(message),
    ...{ onCoveredOrderBreak: (_key: string, ts: string) => orderBreaks.push(ts) } })
  rigs.push(h); h.p().row.busy_send = 'covered'; h.p().row.state = 'working'
  return { h, ad, notices, orderBreaks, info, typedTexts }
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
    expect(lookupIds(ad).slice(0, 3)).toEqual([2, 3, 1].map(n => `cscb/alpha/recovered-${n}/1`))
    expect(deliveries(h).map(r => r.seq)).toEqual([2, 3, 1])
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([2, 3, 1])
    expect(deliveries(h).map(r => r.kind === 'delivered' && r.ad?.launch_token)).toEqual(['sim-launch-1', 'sim-launch-2', 'sim-launch-3'])
    const firstNew = ad.calls.findIndex(c => c.verb === 'send-keys')
    expect(firstNew).toBeGreaterThan(ad.calls.findIndex(c => c.verb === 'get-delivery' && (c.params as CoveredPair).delivery_request_id.includes('recovered-1')))
    expect(ad.admissions.map(m => m.body)).toEqual(['B', 'C', 'A', 'new D'])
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
    ad.endConversation(change === 'replacement' ? 'conversation_replaced' : 'delivery_switched')
    if (change === 'replacement') h.p().row.session_id = 'new-conversation'
    await h.advance(1000)
    expect(h.records().filter(r => r.kind === 'refused').map(r => r.seq)).toEqual([2, 3, 1])
    expect(ad.admissions).toHaveLength(3)
    await h.advance(59000)
    expect(ad.admissions).toHaveLength(3)
    await h.advance(1000)
    expect(ad.admissions.slice(3).map(m => m.body)).toEqual(['A', 'B', 'C'])
    expect(ad.admissions.slice(3).every(m => !old.includes(m.pair.delivery_request_id))).toBe(true)
    expect(intents(h).slice(3).map(s => s.seq)).toEqual([1, 2, 3])
  })

  test.each(['replacement', 'unread switch round trip'] as const)('Q3: one notice for a moved Pair with several accepted successors: %s', async change => {
    const { h, ad, orderBreaks } = await rig(timing)
    for (const text of ['moved', 'later B', 'later C']) await h.accept(text)
    await seed(h, ad, timing, [1, 2, 3]); await h.tick()
    ad.notStarted(ad.admissions[0]!.pair, change === 'replacement' ? 'conversation_replaced' : 'delivery_switched')
    if (change === 'replacement') h.p().row.session_id = 'new-conversation'
    await h.advance(1000)
    expect(orderBreaks).toEqual([h.queue.item('alpha', 1)!.accepted.ts])
    expect(h.errors.some(error => String(error).includes(ad.admissions[0]!.pair.delivery_request_id) && String(error).includes(ad.admissions[1]!.pair.delivery_request_id))).toBe(true)
    await h.advance(59000)
    expect(ad.admissions).toHaveLength(3)
    await h.advance(1000)
    expect(ad.admissions.map(m => m.body)).toEqual(['moved', 'later B', 'later C', 'moved'])
    expect(orderBreaks).toEqual([h.queue.item('alpha', 1)!.accepted.ts])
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
