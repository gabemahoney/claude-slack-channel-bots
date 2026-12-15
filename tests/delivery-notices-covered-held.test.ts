/** b.5vn: real engine/reporting over AD custody facts, with virtual time only. */
import { afterEach, describe, expect, test } from 'bun:test'
import { DELIVERY_STUCK_AFTER_MS, DELIVERY_ROW_POLL_MS } from '../src/delivery-constants.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { makeDeliveryNoticeHarness, type DeliveryNoticeHarness } from './test-helpers/delivery-notices.ts'
import { cannedBusyResult, cannedDeliveryLookup, makeStubCallLog, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

const runs: { cleanup(): Promise<void> }[] = []
afterEach(async () => { for (const r of runs.splice(0)) await r.cleanup() })

async function heldRun(timing: 'next_step' | 'after_turn', wait = 'readiness_unknown', row: 'waiting' | 'working' = 'waiting') {
  let e!: EngineHarness, r: DeliveryNoticeHarness | undefined
  let result = cannedBusyResult({ class: 'held', final: false, reason: wait, wait: { reason: wait, since: '2026-12-09T14:55:46Z' } })
  const calls = makeStubCallLog()
  const client = makeStubClient({ ...calls, getFn: () => e.p().row,
    sendKeysFn: () => result, getDeliveryFn: () => cannedDeliveryLookup(result) })
  e = await makeEngineHarness({ clientFor: async () => client, busySendTiming: () => timing,
    onEvent: event => r?.reporting.engineEvent(event) })
  runs.push(e)
  r = await makeDeliveryNoticeHarness({ queue: e.queue, clock: e.clock }); runs.push(r)
  e.p().row.busy_send = 'covered'; e.p().row.state = row
  const body = 'private covered-held regression body'
  const item = await e.accept(body)
  await e.tick()
  return { e, r, calls, item,
    posts: () => r!.h.posts(r!.alpha).filter(post => post.text.includes('*Delivery stuck*')),
    logs: () => r!.logs.filter(line => line.includes('delivery-stuck')),
    async advance(ms: number) { await e.advance(ms); await r!.flush() },
    deliver() { result = cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'delivered', wait: null }) },
    holdAgain() { result = cannedBusyResult({ class: 'held', final: false, reason: wait, wait: { reason: wait, since: '2026-12-09T14:55:46Z' } }) },
    assertPrivate() {
      const captured = { logs: r!.logs, posts: [...r!.h.stubs.keys()].flatMap(key => r!.h.posts(key)) }
      assertNoLeak(captured)
      expect(JSON.stringify(captured)).not.toContain(body)
      expect(JSON.stringify(captured)).not.toContain('second private covered-held body')
    },
  }
}

describe.each(['next_step', 'after_turn'] as const)('b.5vn covered-held (%s)', timing => {
  test.each(['readiness_unknown', 'handover_in_progress', 'awaiting_proof', 'input_unresolved', 'earlier_message', 'route_unavailable'])('%s on an idle row alerts once without resending', async wait => {
    const h = await heldRun(timing, wait)
    await h.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(h.posts()).toEqual([])
    await h.advance(1 + DELIVERY_ROW_POLL_MS)
    expect(h.posts()).toHaveLength(1)
    await h.advance(DELIVERY_STUCK_AFTER_MS)
    expect(h.e.queue.openCount('alpha')).toBe(1)
    expect(h.e.p().row.state).toBe('waiting')
    expect(h.calls.getDeliveryCalls.length).toBeGreaterThan(1)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.sendKeysCalls[0]?.send_mode).toBe(timing === 'next_step' ? 'steer_turn' : 'wait_turn')
    expect(h.e.errors).toEqual([])
    expect({ notices: h.posts().length, logs: h.logs().length }).toEqual({ notices: 1, logs: 1 })
    expect(h.logs()[0]).toContain('reason=covered-held')
    expect(h.posts()[0]!.text).toContain(`agent-director holds the message (wait=${wait})`)
    expect(h.posts()[0]!.text).toContain('agent-director get --instance-id cscb_alpha')
    expect(h.r.h.posts(h.r.beta)).toEqual([])
    const waits = h.e.events.filter(event => event.type === 'waiting').filter(event => event.seq === h.item.accepted.seq)
    expect(waits.at(-1)).toMatchObject({ reason: 'covered-held', status: { row: 'waiting', adWait: wait, retypeCount: 0 } })
    expect(waits.at(-1)?.status?.ageMs).toBeGreaterThan(DELIVERY_STUCK_AFTER_MS)
    h.assertPrivate()
  })

  test('no early alert; one by the Stall deadline plus one reporting poll', async () => {
    const h = await heldRun(timing)
    await h.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(h.posts()).toEqual([]); expect(h.logs()).toEqual([])
    await h.advance(1 + DELIVERY_ROW_POLL_MS)
    expect(h.posts()).toHaveLength(1); expect(h.logs()).toHaveLength(1)
    expect(h.posts()[0]!.text).toContain(h.item.accepted.ts)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.e.errors).toEqual([])
  })

  test.each([
    ['turn_running', 'working'], ['compaction', 'working'], ['readiness_unknown', 'working'],
    ['dialog', 'waiting'], ['agent_starting', 'waiting'], ['launch_ended', 'waiting'],
  ] as const)('%s on a %s row reports once after a full Stall', async (wait, row) => {
    const h = await heldRun(timing, wait, row)
    await h.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(h.posts()).toEqual([]); expect(h.logs()).toEqual([])
    await h.advance(1 + DELIVERY_ROW_POLL_MS)
    expect(h.posts()).toHaveLength(1); expect(h.logs()).toHaveLength(1)
    await h.advance(DELIVERY_STUCK_AFTER_MS)
    expect(h.calls.getDeliveryCalls.length).toBeGreaterThan(1)
    expect(h.e.events.filter(event => event.type === 'waiting').at(-1)?.status?.ageMs).toBeGreaterThan(DELIVERY_STUCK_AFTER_MS)
    expect(h.e.queue.openCount('alpha')).toBe(1)
    expect(h.posts()).toHaveLength(1); expect(h.logs()).toHaveLength(1)
    expect(h.posts()[0]!.text).toContain(h.item.accepted.ts)
    expect(h.posts()[0]!.text).toContain(`covered-held; agent-director wait=${wait}`)
    expect(h.posts()[0]!.text).toContain('See the Delivery stuck entry in docs/troubleshooting.md.')
    expect(h.posts()[0]!.text).not.toContain('agent is idle')
    expect(h.r.h.posts(h.r.beta)).toEqual([])
    h.assertPrivate()
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.e.errors).toEqual([])
  })

  test('delivery ends the episode; a later new head can alert once', async () => {
    const h = await heldRun(timing)
    await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
    const beforeDelivery = { notices: h.posts().length, logs: h.logs().length }
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    h.deliver()
    await h.e.until(() => h.e.queue.openCount('alpha') === 0)
    await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(h.e.events.filter(event => event.type === 'item-delivered' && event.seq === h.item.accepted.seq)).toHaveLength(1)
    const afterDelivery = { notices: h.posts().length, logs: h.logs().length }
    expect(h.calls.sendKeysCalls).toHaveLength(1)

    // Reuse this engine/reporting owner; a separate harness would not prove re-arming.
    h.holdAgain()
    const next = await h.e.accept('second private covered-held body')
    await h.e.tick()
    await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(h.e.queue.items('alpha').find(item => !item.delivered)?.accepted.seq).toBe(next.accepted.seq)
    expect(h.calls.sendKeysCalls).toHaveLength(2) // One send for each head, never an alert-driven resend.
    expect(h.e.errors).toEqual([])
    h.assertPrivate()
    expect({ beforeDelivery, afterDelivery, newHead: { notices: h.posts().length, logs: h.logs().length } }).toEqual({
      beforeDelivery: { notices: 1, logs: 1 }, afterDelivery: { notices: 1, logs: 1 }, newHead: { notices: 2, logs: 2 },
    })
  })
})

test.each(['waiting', 'working'] as const)('b.5vn next_step keeps steer_turn for a %s row', async row => {
  const h = await heldRun('next_step', 'readiness_unknown', row)
  expect(h.calls.sendKeysCalls).toHaveLength(1)
  expect(h.calls.sendKeysCalls[0]?.send_mode).toBe('steer_turn')
  expect(h.e.errors).toEqual([])
})
