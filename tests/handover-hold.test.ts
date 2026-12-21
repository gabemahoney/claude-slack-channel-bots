/** b.j75: reporting over the real queue, shared episodes, notifier and virtual clock. */
import { afterEach, describe, expect, test } from 'bun:test'
import { buildHandoverHoldNotice, buildHandoverHoldClearedNotice, HANDOVER_HOLD_ALERT_AFTER_MS } from '../src/delivery-notices.ts'
import { CONFLICT_NOTICE_HUMAN_ONLY_LINE } from '../src/conflict-latch.ts'
import { COVERED_DELIVERY_RETRY_MS } from '../src/covered-delivery.ts'
import { DELIVERY_ROW_POLL_MS, DELIVERY_STUCK_AFTER_MS } from '../src/delivery-constants.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
import { personaKey } from '../src/persona-identity.ts'
import type { CoveredDeliveryStatus } from '../src/delivery-engine.ts'
import { makeDeliveryNoticeHarness, type DeliveryNoticeHarness } from './test-helpers/delivery-notices.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { cannedBusyResult, cannedDeliveryLookup, errCallTimeout, makeStubCallLog, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { openedDm } from './test-helpers/slack-stub.ts'
import { makeCoveredAdSim } from './test-helpers/covered-ad-sim.ts'
import { heldSlackInput, memoryHold } from './test-helpers/delivery-queue.ts'
import { assertNoLeak, LEAK_SENTINEL, sentinelInMessage } from './test-helpers/credentials.ts'

const runs: { cleanup(): Promise<void> }[] = []
afterEach(async () => { for (const run of runs.splice(0).reverse()) await run.cleanup() })
const qualifying: CoveredDeliveryStatus = { covered: true, handoverInProgress: true, awaitingTurnStart: 1 }
const BODY = sentinelInMessage('private held message')
async function run(options: Parameters<typeof makeDeliveryNoticeHarness>[0] = {}) {
  const h = await makeDeliveryNoticeHarness(options); runs.push(h)
  const item = await h.accept({ text: BODY })
  const observe = (patch: Partial<CoveredDeliveryStatus> = {}) => {
    const status = { ...qualifying, ...patch }
    h.reporting.engineEvent({ type: 'covered-status', key: h.alpha, status })
    h.waiting(item, 'covered-held', { adWait: status.handoverInProgress ? 'handover_in_progress' : 'turn_running' })
  }
  const notices = () => h.h.posts(h.alpha).filter(p => p.text.includes('*Handover'))
  return { h, item, observe, notices, async advance(ms: number) { await h.h.clock.advance(ms); await h.flush() } }
}

test('one literal text and threshold pin; command uses the safe persona key', () => {
  expect(HANDOVER_HOLD_ALERT_AFTER_MS).toBe(900_000)
  expect(buildHandoverHoldNotice('alpha', HANDOVER_HOLD_ALERT_AFTER_MS + 1, 3)).toBe(
    ':warning: *Handover held* — "alpha" (key=alpha) has been held by agent-director for 15m; 3 message(s) are held. ' +
    "End this persona's Launch with `claude-slack-channel-bots clean_restart alpha`, or use agent-director pause then resume for this persona. " + CONFLICT_NOTICE_HUMAN_ONLY_LINE)
  expect(buildHandoverHoldClearedNotice('alpha')).toBe(':white_check_mark: *Handover hold cleared* — alpha is no longer held for handover.')
  const name = "Ops $(touch file) `command` ' & <name>"
  const text = buildHandoverHoldNotice(name, HANDOVER_HOLD_ALERT_AFTER_MS + 1, 3)
  expect(text).toContain('`claude-slack-channel-bots clean_restart ' + personaKey(name) + '`')
  expect(text).toContain('&amp; &lt;name&gt;')
  assertNoLeak(text)
})

describe('long handover episode', () => {
  test('Messages waiting grace does not delay handover alerts or their clear', async () => {
    const r = await run({ messagesWaitingGracePeriod: 3600 })
    r.observe(); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS + 1); r.observe(); await r.h.flush()
    expect(r.notices()).toHaveLength(1)
    r.observe({ handoverInProgress: false }); await r.h.flush()
    expect(r.notices()).toHaveLength(2)
  })
  test.each([undefined, 'C0ADMIN01', 'C0ALPHA01'])('one onset and clear at destinations with box-admin=%s, then a new episode', async admin => {
    const r = await run(), { h } = r
    h.config.box_admin_channel = admin
    await h.accept({ text: BODY, ts: '1700000001.000002', key: { chat_id: 'C0TEST001', ts: '1700000001.000002' } })
    r.observe()
    await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS - 1); r.observe(); await h.flush()
    expect(r.notices()).toEqual([])
    await r.advance(1); r.observe(); await h.flush()
    expect(r.notices()).toEqual([]) // strictly more than the threshold
    await r.advance(1); r.observe(); await h.flush()
    const channels = admin === 'C0ADMIN01' ? ['C0ALPHA01', admin] : ['C0ALPHA01']
    expect(r.notices().map(p => p.channel)).toEqual(channels)
    const alert = formatPersonaNotice(h.config.personas[0]!, buildHandoverHoldNotice('alpha', HANDOVER_HOLD_ALERT_AFTER_MS + 1, 2))
    expect(r.notices().map(p => p.text)).toEqual(channels.map(() => alert))
    await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS * 2); r.observe(); await h.flush()
    expect(r.notices()).toHaveLength(channels.length)
    r.observe({ awaitingTurnStart: 0 }); await h.flush()
    const clear = formatPersonaNotice(h.config.personas[0]!, buildHandoverHoldClearedNotice('alpha'))
    expect(r.notices().map(p => [p.channel, p.text])).toEqual([...channels.map(c => [c, alert]), ...channels.map(c => [c, clear])])
    r.observe({ awaitingTurnStart: 0 }); await h.flush()
    expect(r.notices()).toHaveLength(channels.length * 2)
    r.observe(); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS + 1); r.observe(); await h.flush()
    expect(r.notices()).toHaveLength(channels.length * 3)
    expect(h.h.posts(h.beta)).toEqual([])
    expect(JSON.stringify(r.notices())).not.toContain(BODY)
    assertNoLeak({ posts: r.notices(), logs: h.logs })
  })

  test('the ordinary persona destination may be a DM; both copies use its own client', async () => {
    const r = await run({ personas: [
      { name: 'alpha', channels: [], permission_prompts: 'dm', dm: { enabled: true, contact: 'U0ALPHA01' } },
      { name: 'beta' },
    ] })
    r.h.config.box_admin_channel = 'C0ADMIN01'
    r.h.h.stub(r.h.alpha).script.open.push(openedDm('D0ALPHA01'))
    r.observe(); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS + 1); r.observe(); await r.h.flush()
    // The DM is already cached by Delivery stuck, which shares this resolver.
    expect(r.notices().map(p => p.channel).sort()).toEqual(['C0ADMIN01', 'D0ALPHA01'])
    r.observe({ handoverInProgress: false }); await r.h.flush()
    expect(r.notices().map(p => p.channel).sort()).toEqual(['C0ADMIN01', 'C0ADMIN01', 'D0ALPHA01', 'D0ALPHA01'])
    expect(r.h.h.posts(r.h.beta)).toEqual([])
    assertNoLeak(r.h.h.allPosts())
  })

  test.each([
    { handoverInProgress: false }, { awaitingTurnStart: 0 },
    { awaitingTurnStart: undefined }, { covered: false },
  ])('does not alert for %j', async patch => {
    const r = await run()
    r.observe(patch); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS * 2); r.observe(patch); await r.h.flush()
    expect(r.notices()).toEqual([])
  })

  test('a short hold clears silently and a later hold gets a full new threshold', async () => {
    const r = await run()
    r.observe(); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS - 1)
    r.observe({ handoverInProgress: false }); await r.h.flush()
    expect(r.notices()).toEqual([])
    r.observe(); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS - 1); r.observe(); await r.h.flush()
    expect(r.notices()).toEqual([])
    await r.advance(2); r.observe(); await r.h.flush()
    expect(r.notices()).toHaveLength(1)
  })

  test.each([
    { handoverInProgress: undefined }, { awaitingTurnStart: undefined }, { covered: undefined },
  ].flatMap(patch => [false, true].map(afterOnset => ({ patch, afterOnset }))))('unknown $patch preserves the interval/marks after onset=$afterOnset', async ({ patch, afterOnset }) => {
    const r = await run()
    r.observe(); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS + (afterOnset ? 1 : -1))
    if (afterOnset) { r.observe(); await r.h.flush() }
    const original = r.h.rig.episodes.view(r.h.alpha, 'handover-hold')!
    r.observe(patch); await r.advance(2); r.observe(patch); await r.h.flush()
    expect(r.h.rig.episodes.view(r.h.alpha, 'handover-hold')).toEqual(original)
    expect(r.notices()).toHaveLength(afterOnset ? 1 : 0)
    r.observe(); await r.h.flush()
    expect(r.notices()).toHaveLength(1)
    expect(r.h.rig.episodes.view(r.h.alpha, 'handover-hold')?.startedAt).toBe(original.startedAt)
    assertNoLeak({ posts: r.h.h.allPosts(), logs: [...r.h.logs, ...r.h.h.logs] })
  })

  test('queue draining clears once, and forget/stop silently remove the episode', async () => {
    const r = await run()
    r.observe(); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS + 1); r.observe(); await r.h.flush()
    await r.h.complete(r.item); await r.h.flush()
    expect(r.notices()).toHaveLength(2)
    r.observe(); r.h.reporting.forget(r.h.alpha)
    await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS * 2); r.observe(); await r.h.flush()
    expect(r.notices()).toHaveLength(2)
    r.h.reporting.stop()
    expect(r.h.h.clock.pendingCount()).toBe(0)
  })

  test('the box-admin failure retries independently, reads current settings, and cancels at teardown', async () => {
    const r = await run({ leakMarker: LEAK_SENTINEL }), { h } = r
    h.config.box_admin_channel = 'C0ADMIN01'
    // Persona onset succeeds; only its additional copy is refused.
    r.observe(); await r.advance(HANDOVER_HOLD_ALERT_AFTER_MS + 1)
    h.h.stub(h.alpha).script.post.push({ kind: 'ok' }, { kind: 'platform', error: 'not_in_channel' })
    r.observe(); await h.flush()
    expect(r.notices().map(p => p.channel)).toEqual(['C0ALPHA01', 'C0ADMIN01'])
    await h.h.notifier.notify(h.alpha, 'ordinary notice')
    expect(h.h.posts(h.alpha).at(-1)!.text).toContain('ordinary notice')
    h.config.box_admin_channel = 'C0ADMIN02'
    await h.h.clock.runNext(); await h.flush()
    expect(r.notices().map(p => p.channel)).toEqual(['C0ALPHA01', 'C0ADMIN01', 'C0ADMIN02'])
    h.h.stub(h.alpha).script.post.push({ kind: 'platform', error: 'not_in_channel' })
    await h.h.notifier.notify(h.alpha, buildHandoverHoldNotice('alpha', HANDOVER_HOLD_ALERT_AFTER_MS + 1, 1), { boxAdmin: true })
    h.h.hold.cancel(h.alpha)
    expect(h.h.clock.pendingCount()).toBe(0)
    assertNoLeak({ logs: h.h.logs, posts: h.h.allPosts() })
  })
})

test.each(['next_step', 'after_turn'] as const)('real engine projects AD hold facts for %s; Delivery stuck stays separate', async timing => {
  let e!: EngineHarness, h!: DeliveryNoticeHarness
  let result = cannedBusyResult({ class: 'held', final: false, reason: 'handover_in_progress', wait: { reason: 'handover_in_progress', since: '2026-12-09T14:55:46Z' } })
  const calls = makeStubCallLog()
  const client = makeStubClient({ ...calls, getFn: () => e.p().row, sendKeysFn: () => result, getDeliveryFn: () => cannedDeliveryLookup(result) })
  e = await makeEngineHarness({ clientFor: async () => client, busySendTiming: () => timing, onEvent: event => h?.reporting.engineEvent(event) })
  h = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock })
  // Clean reporting before the engine/queue owner.
  runs.push(e, h)
  e.p().row.busy_send = 'covered'
  e.p().row.delivery = { ...e.p().row.delivery!, awaiting_turn_start: 1 }
  await e.accept(BODY); await e.tick()
  expect(e.events.filter(event => event.type === 'covered-status').at(-1)).toMatchObject({ status: qualifying })
  await e.advance(DELIVERY_STUCK_AFTER_MS + DELIVERY_ROW_POLL_MS); await h.flush()
  expect(h.h.posts(h.alpha).filter(p => p.text.includes('*Delivery stuck*'))).toHaveLength(1)
  expect(h.h.posts(h.alpha).filter(p => p.text.includes('*Handover'))).toEqual([])
  await e.advance(HANDOVER_HOLD_ALERT_AFTER_MS); await h.flush()
  expect(h.h.posts(h.alpha).filter(p => p.text.includes('*Handover held*'))).toHaveLength(1)
  expect(h.h.posts(h.alpha).filter(p => p.text.includes('*Delivery stuck*'))).toHaveLength(1)
  expect(calls.sendKeysCalls).toHaveLength(1)
  expect(e.errors).toEqual([])
  result = cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'delivered', wait: null })
  await e.until(() => e.queue.openCount('alpha') === 0); await h.flush()
  expect(h.h.posts(h.alpha).filter(p => p.text.includes('*Handover hold cleared*'))).toHaveLength(1)
  assertNoLeak({ posts: h.h.allPosts(), logs: h.logs })
})

/** A real released Memory Hold changes queue order without changing AD Pair
 * order. Blocked Heads likewise do not own a later Pair's handover wait. */
describe.each(['next_step', 'after_turn'] as const)('persona hold independent of the Stall Head (%s)', timing => {
  test.each(['blocked Head', 'all Pairs blocked', 'released earlier Memory Hold'].flatMap(head => [false, true].map(afterOnset => ({ head, afterOnset }))))(
    '$head changes after onset=$afterOnset', async ({ head, afterOnset }) => {
      let e!: EngineHarness, h!: DeliveryNoticeHarness
      const ad = makeCoveredAdSim({ row: () => e.p().row, now: () => e.clock.now() })
      e = await makeEngineHarness({ clientFor: async () => ad.client, busySendTiming: () => timing,
        onEvent: event => h?.reporting.engineEvent(event) })
      h = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock })
      runs.push(e, h)
      e.p().row.busy_send = 'covered'
      e.p().row.delivery = { ...e.p().row.delivery!, awaiting_turn_start: 1 }
      const earlier = 'private earlier held body', later = 'private AD held body'
      if (head !== 'released earlier Memory Hold') await e.accept(earlier)
      else {
        const input = heldSlackInput(memoryHold(e.clock.now()), { text: earlier })
        const saved = await e.queue.acceptDecided('alpha', input.key, () => ({ store: input }), undefined)
        if (saved.status !== 'accepted') throw new Error('hold fixture was not saved')
      }
      await e.accept(later)
      for (let n = 0; n < 2; n++) ad.onNextReply(message => ad.setResult(message.pair, {
        wait: { reason: head === 'released earlier Memory Hold' && message.body === earlier ? 'earlier_message' : 'handover_in_progress', since: '' },
      }))
      const alerts = () => h.h.posts(h.alpha).filter(p => p.text.includes('*Handover held*'))
      const clears = () => h.h.posts(h.alpha).filter(p => p.text.includes('*Handover hold cleared*'))
      // After this initial tick, only production timers on the shared fake
      // clock drive delivery/reporting: no e.advance()'s manual tick helper.
      await e.tick()
      expect(ad.admissions.map(message => message.body)).toEqual(head !== 'released earlier Memory Hold' ? [earlier, later] : [later])
      if (afterOnset) {
        await e.clock.advance(HANDOVER_HOLD_ALERT_AFTER_MS + 2 * DELIVERY_ROW_POLL_MS); await h.flush()
        expect(alerts()).toHaveLength(1)
      }
      if (head !== 'released earlier Memory Hold') {
        for (const seq of head === 'all Pairs blocked' ? [1, 2] : [1]) await e.queue.append('alpha', {
          v: 1, kind: 'submission-blocked', seq, attempt: 1, at: e.clock.now(), reason: 'cant_send:text_bytes',
        })
      }
      else {
        await e.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'released', at: e.clock.now() }])
        await e.queue.append('alpha', { v: 1, kind: 'fixed', seq: 1, parts: [earlier] })
      }
      await e.clock.advance(3 * DELIVERY_ROW_POLL_MS); await h.flush()
      expect(e.engine.status('alpha')?.adWait).toBe(head === 'all Pairs blocked' ? undefined : 'handover_in_progress')
      const headEvent = e.events.filter(event => event.type === 'poll' || event.type === 'waiting').at(-1)!
      expect(headEvent.seq).toBe(1)
      expect(headEvent.status?.adWait).toBe(head !== 'released earlier Memory Hold' ? undefined : 'earlier_message')
      expect(clears()).toEqual([])
      expect(alerts()).toHaveLength(afterOnset ? 1 : 0)
      await e.clock.advance(HANDOVER_HOLD_ALERT_AFTER_MS + 2 * DELIVERY_ROW_POLL_MS); await h.flush()
      expect(alerts()).toHaveLength(1)
      expect(clears()).toEqual([])
      expect(ad.admissions.map(message => message.body)).toEqual(head !== 'released earlier Memory Hold' ? [earlier, later] : [later, earlier])
      e.p().row.delivery!.awaiting_turn_start = 0
      await e.clock.advance(3 * DELIVERY_ROW_POLL_MS); await h.flush()
      expect(clears()).toHaveLength(1)
      expect(e.errors).toEqual([])
      expect(h.h.posts(h.beta)).toEqual([])
      const captured = { posts: h.h.allPosts(), logs: [...h.logs, ...h.h.logs] }
      expect(JSON.stringify(captured)).not.toContain(earlier)
      expect(JSON.stringify(captured)).not.toContain(later)
      assertNoLeak(captured)
    })
})


describe.each(['next_step', 'after_turn'] as const)('lookup uncertainty preserves the handover episode (%s)', timing => {
  test.each(['error', 'unknown', 'retention_expired', 'missing-result'].flatMap(observation => [false, true].map(afterOnset => ({ observation, afterOnset }))))(
    '$observation then same Held result, after onset=$afterOnset', async ({ observation, afterOnset }) => {
    let e!: EngineHarness, h!: DeliveryNoticeHarness, failing = false, failures = 0
    const ad = makeCoveredAdSim({ row: () => e.p().row, now: () => e.clock.now() })
    const client = makeStubClient({ getFn: () => e.p().row,
      sendKeysFn: params => failing ? errCallTimeout('send-keys') : ad.sendKeysFn(params),
      getDeliveryFn: pair => {
        if (!failing) return ad.getDeliveryFn(pair)
        failures++
        return observation === 'error' ? errCallTimeout('get-delivery')
          : cannedDeliveryLookup(null, observation === 'missing-result' ? 'found' : observation as 'unknown' | 'retention_expired')
      },
    })
    e = await makeEngineHarness({ clientFor: async () => client, busySendTiming: () => timing,
      onEvent: event => h?.reporting.engineEvent(event) })
    h = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock })
    runs.push(e, h)
    e.p().row.busy_send = 'covered'
    e.p().row.delivery = { ...e.p().row.delivery!, awaiting_turn_start: 1 }
    ad.onNextReply(message => ad.setResult(message.pair, { wait: { reason: 'handover_in_progress', since: '' } }))
    await e.accept(BODY); await e.tick()
    const alerts = () => h.h.posts(h.alpha).filter(post => post.text.includes('*Handover held*'))
    const clears = () => h.h.posts(h.alpha).filter(post => post.text.includes('*Handover hold cleared*'))
    // Production timers alone after the initial tick; no e.advance().
    await e.clock.advance(HANDOVER_HOLD_ALERT_AFTER_MS + (afterOnset ? 2 : -3) * DELIVERY_ROW_POLL_MS)
    await h.flush()
    expect(alerts()).toHaveLength(afterOnset ? 1 : 0)
    const original = h.rig.episodes.view(h.alpha, 'handover-hold')!
    failing = true
    await e.accept('private unsent successor')
    await e.clock.advance(4 * DELIVERY_ROW_POLL_MS); await h.flush()
    expect(failures).toBeGreaterThan(0)
    if (observation === 'error') expect(e.errors.length).toBeGreaterThan(0)
    expect(e.events.filter(event => event.type === 'covered-status').at(-1)?.status.handoverInProgress).toBeUndefined()
    expect(e.engine.status('alpha')?.adWait).toBeUndefined()
    // Losing delivery proof must still prevent a new successor submission.
    expect(ad.admissions).toHaveLength(1)
    expect(clears()).toEqual([])
    expect(h.rig.episodes.view(h.alpha, 'handover-hold')).toEqual(original)
    failing = false
    // The same Held result returns; the original interval and marks survive.
    await e.clock.advance((observation === 'error' ? 0 : COVERED_DELIVERY_RETRY_MS) + 3 * DELIVERY_ROW_POLL_MS); await h.flush()
    expect(alerts()).toHaveLength(1)
    expect(clears()).toEqual([])
    expect(h.rig.episodes.view(h.alpha, 'handover-hold')?.startedAt).toBe(original.startedAt)
    await e.clock.advance(HANDOVER_HOLD_ALERT_AFTER_MS + 2 * DELIVERY_ROW_POLL_MS); await h.flush()
    expect(alerts()).toHaveLength(1)
    expect(clears()).toEqual([])
    if (afterOnset) {
      // A real nonqualifying Result clears with a still-positive row count.
      ad.setResult(ad.admissions[0]!.pair, { wait: { reason: 'turn_running', since: '' } })
      expect(e.p().row.delivery!.awaiting_turn_start).toBe(1)
    } else {
      // Real nonqualifying row evidence clears even with an unknown lookup.
      failing = true; e.p().row.delivery!.awaiting_turn_start = 0
    }
    await e.clock.advance(3 * DELIVERY_ROW_POLL_MS); await h.flush()
    expect(clears()).toHaveLength(1)
    const captured = { posts: h.h.allPosts(), logs: [...h.logs, ...h.h.logs] }
    expect(JSON.stringify(captured)).not.toContain(BODY)
    expect(JSON.stringify(captured)).not.toContain('private unsent successor')
    assertNoLeak(captured)
  })
})
