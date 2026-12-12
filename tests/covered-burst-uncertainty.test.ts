/** b.zww CR2: failed observations/durability revoke send-ahead authority;
 * Operator-held unknown custody does not strand a later own Final. */
import { afterEach, describe, expect, test } from 'bun:test'
import { DELIVERY_ROW_POLL_MS } from '../src/delivery-engine.ts'
import { COVERED_DELIVERY_POLL_MS, COVERED_DELIVERY_RETRY_MS, COVERED_UNKNOWN_REPEAT_LIMIT } from '../src/covered-delivery.ts'
import type { SubmittedRecord } from '../src/delivery-queue.ts'
import { cannedDeliveryLookup, errCallTimeout, errInternal, errInvalidFlags, errTmuxUnresponsive } from './test-helpers/agent-director-stub.ts'
import { makeCoveredAdSim, type CoveredPair } from './test-helpers/covered-ad-sim.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { heldSlackInput, memoryHold } from './test-helpers/delivery-queue.ts'
import { failFileSyncs } from './test-helpers/durable-io.ts'

type Timing = 'next_step' | 'after_turn'
const harnesses: EngineHarness[] = []
afterEach(async () => { for (const h of harnesses.splice(0).reverse()) await h.cleanup() })
async function rig(timing: Timing, options: Parameters<typeof makeEngineHarness>[0] = {}) {
  let h!: EngineHarness
  const notices: string[] = []
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  h = await makeEngineHarness({ ...options, clientFor: async () => ad.client, busySendTiming: () => timing,
    onCoveredBlocked: (_key, message) => notices.push(message) })
  harnesses.push(h)
  h.p().row.busy_send = 'covered'; h.p().row.state = 'working'
  return { h, ad, notices }
}
const submitted = (h: EngineHarness) => h.records().filter((r): r is SubmittedRecord => r.kind === 'submitted')
const delivered = (h: EngineHarness) => h.records().filter(r => r.kind === 'delivered')
const itemEvents = (h: EngineHarness) => h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)

describe.each(['next_step', 'after_turn'] as const)('CR2 covered uncertainty (%s)', timing => {
  test.each(['tmux', 'timeout', 'internal', 'transport', 'no-result'] as const)(
    'uncertain %s send keeps the one-send unknown window until the Pair poll deadline', async fault => {
      const { h, ad } = await rig(timing, fault === 'no-result' ? {
        call: async (_key, verb, client, run) => {
          const answer = await run(client)
          return verb === 'send-keys' ? {} as typeof answer : answer
        },
      } : {})
      if (fault !== 'no-result') ad.onNextSend(() => fault === 'tmux'
        ? errTmuxUnresponsive('send-keys', 'the keys may have been delivered; retry later')
        : fault === 'timeout' ? errCallTimeout('send-keys')
        : fault === 'internal' ? errInternal() : new Error('lost transport reply'))
      await h.accept('uncertain first'); await h.accept('unsent successor'); await h.tick()
      const intent = submitted(h)[0]!
      const pair = { caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }
      ad.lookup(pair, cannedDeliveryLookup(null, 'unknown'))
      const sentAt = ad.calls.find(c => c.verb === 'send-keys')!.at
      await h.advance(COVERED_DELIVERY_POLL_MS - 1)
      expect(ad.calls.filter(c => c.verb === 'get-delivery')).toEqual([])
      expect(ad.log.sendKeysCalls).toHaveLength(1)
      expect(submitted(h).map(r => r.seq)).toEqual([1])
      expect(delivered(h)).toEqual([])
      await h.advance(DELIVERY_ROW_POLL_MS)
      const lookup = ad.calls.find(c => c.verb === 'get-delivery')!
      expect(lookup.at - sentAt).toBeGreaterThanOrEqual(COVERED_DELIVERY_POLL_MS)
      expect(lookup.params).toEqual(pair)
      const sends = ad.calls.filter(c => c.verb === 'send-keys' &&
        (c.params as { delivery_request_id?: string }).delivery_request_id === intent.delivery_request_id)
      expect(sends).toHaveLength(2)
      expect(sends[1]!.at).toBeGreaterThanOrEqual(lookup.at)
      expect(ad.log.sendKeysCalls[1]!.delivery_request_id).toBe(intent.delivery_request_id)
    })

  test('completion of an older Pair cannot flush a newer Uncertain Pair before its own poll deadline', async () => {
    const { h, ad } = await rig(timing)
    await h.accept('older Held'); await h.tick()
    await h.clock.advance(COVERED_DELIVERY_POLL_MS / 2)
    ad.loseNextReply()
    await h.accept('newer uncertain'); await h.accept('behind uncertainty')
    h.engine.wake('alpha'); await h.tick()
    const pair = ad.admissions[1]!.pair
    const sentAt = ad.calls.find(c => c.verb === 'send-keys' &&
      (c.params as { delivery_request_id?: string }).delivery_request_id === pair.delivery_request_id)!.at
    ad.turnEnd()
    await h.advance(COVERED_DELIVERY_POLL_MS - 1)
    expect(delivered(h).map(r => r.seq)).toEqual([1])
    expect(ad.calls.filter(c => c.verb === 'get-delivery' &&
      (c.params as { delivery_request_id?: string }).delivery_request_id === pair.delivery_request_id)).toEqual([])
    expect(submitted(h).map(r => r.seq)).toEqual([1, 2])
    await h.advance(DELIVERY_ROW_POLL_MS)
    const lookup = ad.calls.find(c => c.verb === 'get-delivery' &&
      (c.params as { delivery_request_id?: string }).delivery_request_id === pair.delivery_request_id)!
    expect(lookup.at - sentAt).toBeGreaterThanOrEqual(COVERED_DELIVERY_POLL_MS)
    expect(delivered(h).map(r => r.seq)).toEqual([1, 2])
  })

  test('a failed recovery lookup observes its Pair poll deadline on fast wakes', async () => {
    const { h, ad } = await rig(timing)
    ad.loseNextReply()
    await h.accept('lost reply'); await h.tick()
    const intent = submitted(h)[0]!, pair = { caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }
    ad.lookup(pair, errCallTimeout('get-delivery'))
    await h.advance(COVERED_DELIVERY_POLL_MS)
    const lookups = () => ad.calls.filter(c => c.verb === 'get-delivery')
    expect(lookups()).toHaveLength(1)
    const failedAt = lookups()[0]!.at
    await h.accept('must wait'); h.engine.wake('alpha'); await h.tick()
    await h.advance(COVERED_DELIVERY_POLL_MS - 1)
    expect(lookups()).toHaveLength(1)
    expect(submitted(h).map(r => r.seq)).toEqual([1])
    ad.lookup(pair)
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(lookups()[1]!.at - failedAt).toBeGreaterThanOrEqual(COVERED_DELIVERY_POLL_MS)
  })

  test.each(['submitted', 'delivered'].flatMap(kind => [false, true].map(rollback => ({ kind, rollback }))))(
    'MI single-item covered $kind fsync recovery (rollback failure=$rollback) completes once without another intake', async ({ kind, rollback }) => {
      let armed = false, failedSyncs = 0
      const { h, ad } = await rig(timing, { queueFs: failFileSyncs(() => {
        if (!armed || !rollback && failedSyncs > 0) return false
        failedSyncs++; return true
      }, 'injected single-item covered fsync failure') })
      await h.accept('the only item')
      // Publish the independent caller identity before arming: the failure
      // must belong to the submitted/delivered journal record, not its UUID.
      h.queue.callerUuid!()
      if (kind === 'submitted') armed = true
      await h.tick()
      if (kind === 'delivered') {
        expect(ad.admissions).toHaveLength(1)
        ad.turnEnd(); armed = true
        await h.clock.advance(DELIVERY_ROW_POLL_MS)
      }
      expect(failedSyncs).toBe(rollback ? 2 : 1)
      expect(h.errors.length).toBeGreaterThan(0)
      expect(h.queue.isWritable!('alpha')).toBe(false)
      expect(submitted(h)).toHaveLength(kind === 'submitted' ? 0 : 1)
      expect(ad.log.sendKeysCalls).toHaveLength(kind === 'submitted' ? 0 : 1)
      expect(delivered(h)).toEqual([])
      expect(itemEvents(h)).toEqual([])
      armed = false
      // No second input, manual append, queue repair call or engine restart:
      // covered polling must repair its own failed rollback and continue.
      await h.advance(COVERED_DELIVERY_RETRY_MS * 2)
      if (kind === 'submitted') {
        expect(ad.admissions).toHaveLength(1)
        ad.turnEnd(); await h.advance(DELIVERY_ROW_POLL_MS)
      }
      expect(h.queue.openCount('alpha')).toBe(0)
      expect(h.queue.isWritable!('alpha')).toBe(true)
      expect(submitted(h)).toHaveLength(1)
      expect(ad.admissions).toHaveLength(1)
      expect(ad.log.sendKeysCalls).toHaveLength(1)
      expect(delivered(h)).toHaveLength(1)
      expect(delivered(h)[0]!.receipt.uuid).toBe(ad.admissions[0]!.pair.delivery_request_id)
      expect(delivered(h)[0]!.ad?.launch_token).toBe(ad.admissions[0]!.result.launch_token)
      expect(itemEvents(h)).toEqual([1])
      await h.advance(COVERED_DELIVERY_RETRY_MS * 2)
      expect(ad.log.sendKeysCalls).toHaveLength(1)
      expect(delivered(h)).toHaveLength(1)
      expect(itemEvents(h)).toEqual([1])
    })

  test.each(['timeout', 'store', 'transport'] as const)('F1: a thrown %s lookup revokes prior proof before a fast intake wake', async fault => {
    const { h, ad } = await rig(timing)
    await h.accept('earlier A'); await h.tick()
    const pair = ad.admissions[0]!.pair
    const error = fault === 'timeout' ? errCallTimeout('get-delivery') : fault === 'store' ? errInternal() : new Error('injected transport unavailable')
    ad.lookup(pair, error)
    const mark = ad.calls.length
    await h.clock.advance(DELIVERY_ROW_POLL_MS)
    expect(ad.calls.slice(mark).filter(c => c.verb === 'get-delivery').map(c => c.params)).toEqual([pair])
    expect(h.errors.length).toBeGreaterThan(0)
    const failedAt = h.clock.now()
    await h.accept('later B'); h.engine.wake('alpha'); await h.tick()
    // No clock advance to the next poll: the stale-Proven bug sends B now.
    expect(h.clock.now()).toBe(failedAt)
    expect(ad.admissions.map(m => m.body)).toEqual(['earlier A'])
    expect(submitted(h).map(r => r.seq)).toEqual([1])
    expect(ad.log.sendKeysCalls).toHaveLength(1)
    ad.lookup(pair)
    const recoveredAt = ad.calls.length
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(ad.calls.slice(recoveredAt).some(c => c.verb === 'get-delivery')).toBe(true)
    expect(ad.admissions.map(m => m.body)).toEqual(['earlier A', 'later B'])
    expect(ad.log.sendKeysCalls).toHaveLength(2)
  })

  test('F1: InvalidFlags lookup revokes proof even after its durable Operator block, before a released earlier hold', async () => {
    const { h, ad } = await rig(timing)
    const input = heldSlackInput(memoryHold(h.clock.now()), { text: 'released B' })
    await h.queue.acceptDecided('alpha', input.key, () => ({ store: input }), undefined)
    await h.accept('earlier A'); await h.tick()
    const pair = ad.admissions[0]!.pair
    ad.lookup(pair, errInvalidFlags('get-delivery'))
    await h.clock.advance(DELIVERY_ROW_POLL_MS)
    expect(h.records().filter(r => r.kind === 'submission-blocked').map(r => r.seq)).toEqual([2])
    const failedAt = h.clock.now()
    await h.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'released', at: failedAt }])
    await h.queue.append('alpha', { v: 1, kind: 'fixed', seq: 1, parts: ['released B'] })
    h.engine.wake('alpha'); await h.tick()
    expect(h.clock.now()).toBe(failedAt)
    // The unresolved Pair is a persona-wide uncertainty barrier even though
    // the newly eligible Frontier is ahead of its blocked item in queue order.
    expect(ad.admissions.map(m => m.body)).toEqual(['earlier A'])
    expect(submitted(h).map(r => r.seq)).toEqual([2])
    expect(ad.log.sendKeysCalls).toHaveLength(1)
    expect(delivered(h)).toEqual([])
  })

  const failures = [
    ['append', 'intake'], ['fsync', 'intake'], ['rollback fsync', 'intake'],
    ['fsync', 'engine repair'], ['rollback fsync', 'engine repair'],
  ] as const
  describe.each(['safe not_started', 'unsafe Final'] as const)('F2: %s durability', terminal => {
    test.each(failures)('%s failure remains a barrier after storage recovers through %s', async (failure, recovery) => {
      let armed = false, failedSyncs = 0
      const { h, ad } = await rig(timing, { queueFs: failFileSyncs(() => {
        if (!armed || failure === 'append' || failure === 'fsync' && failedSyncs > 0) return false
        failedSyncs++; return true
      }, 'injected terminal-record fsync failure') })
      await h.accept('earlier A'); await h.accept('already Held C'); await h.tick()
      const [a, c] = ad.admissions
      expect(ad.admissions.map(m => m.body)).toEqual(['earlier A', 'already Held C'])
      if (recovery === 'engine repair') await h.accept('later B')
      if (terminal === 'safe not_started') ad.endConversation()
      else ad.setResult(a!.pair, { class: 'not_started', final: true, reason: 'unsafe_terminal', resend_safe: false, retry_with: 'none', wait: null })
      const kind = terminal === 'safe not_started' ? 'refused' : 'submission-blocked'
      if (failure === 'append') h.failAppend(kind)
      const before = ad.calls.length
      armed = true
      await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(ad.calls.slice(before).filter(call => call.verb === 'get-delivery').map(call => call.params)).toEqual([a!.pair])
      expect(h.records().filter(r => r.kind === kind)).toEqual([])
      expect(h.queue.item('alpha', 1)!.records.some(r => r.kind === kind)).toBe(false)
      expect(h.errors.length).toBeGreaterThan(0)
      expect(failedSyncs).toBe(failure === 'append' ? 0 : failure === 'fsync' ? 1 : 2)
      if (failure !== 'append') expect(h.queue.isWritable!('alpha')).toBe(false)
      const recoveredAt = h.clock.now()
      armed = false
      if (recovery === 'intake') await h.accept('later B')
      h.engine.wake('alpha'); await h.tick()
      expect(h.clock.now()).toBe(recoveredAt)
      // Byte rollback repair alone cannot publish the failed adapter transition.
      expect(ad.admissions.map(m => m.body)).toEqual(['earlier A', 'already Held C'])
      expect(submitted(h).map(r => r.seq)).toEqual([1, 2])
      await h.until(() => h.records().some(r => r.kind === kind && r.seq === 1))
      expect(h.queue.isWritable!('alpha')).toBe(true)
      if (terminal === 'unsafe Final') {
        ad.turnEnd(); await h.advance(COVERED_DELIVERY_RETRY_MS * 2)
        expect(h.records().filter(r => r.kind === 'submission-blocked').map(r => r.seq)).toEqual([1])
        expect(delivered(h).map(r => r.seq)).toEqual([2])
        expect(itemEvents(h)).toEqual([2])
        expect(ad.admissions.map(m => m.body)).toEqual(['earlier A', 'already Held C'])
        expect(ad.log.sendKeysCalls).toHaveLength(2)
        return
      }
      await h.until(() => h.records().filter(r => r.kind === 'refused').length === 2)
      const refusalAt = Math.min(...h.records().flatMap(r => r.kind === 'refused' ? [r.at] : []))
      const laterLookup = ad.calls.findIndex((call, i) => i >= before && call.verb === 'get-delivery'
        && (call.params as CoveredPair).delivery_request_id === c!.pair.delivery_request_id)
      expect(laterLookup).toBeGreaterThanOrEqual(before)
      await h.clock.advanceTo(refusalAt + COVERED_DELIVERY_RETRY_MS - 1)
      expect(ad.admissions).toHaveLength(2)
      await h.until(() => ad.admissions.length === 5)
      expect(ad.admissions.map(m => m.body)).toEqual(['earlier A', 'already Held C', 'earlier A', 'already Held C', 'later B'])
      expect(ad.calls.findIndex(call => call.verb === 'send-keys' && (call.params as { delivery_request_id?: string }).delivery_request_id === ad.admissions[2]!.pair.delivery_request_id)).toBeGreaterThan(laterLookup)
      expect(new Set(ad.admissions.map(m => m.pair.delivery_request_id)).size).toBe(5)
      for (const [seq, message] of [[1, ad.admissions[2]!], [2, ad.admissions[3]!]] as const) {
        const refusedAt = h.records().flatMap(r => r.kind === 'refused' && r.seq === seq ? [r.at] : [])[0]!
        const send = ad.calls.find(call => call.verb === 'send-keys' && (call.params as { delivery_request_id?: string }).delivery_request_id === message.pair.delivery_request_id)!
        expect(send.at).toBeGreaterThanOrEqual(refusedAt + COVERED_DELIVERY_RETRY_MS)
      }
      ad.turnEnd(); await h.advance(DELIVERY_ROW_POLL_MS)
      expect(delivered(h).map(r => r.seq)).toEqual([1, 2, 3])
      expect(delivered(h).map(r => r.receipt.uuid)).toEqual(ad.admissions.slice(2).map(m => m.pair.delivery_request_id))
      expect(itemEvents(h)).toEqual([1, 2, 3])
      expect(h.queue.openCount('alpha')).toBe(0)
    })
  })

  test('F3: an exhausted unknown Pair keeps custody while a later Final completes durably with its event', async () => {
    const { h, ad, notices } = await rig(timing)
    for (const text of ['earlier A', 'later B']) await h.accept(text)
    for (const seq of [1, 2]) {
      const item = h.queue.item('alpha', seq)!
      const intent: SubmittedRecord = { v: 1, kind: 'submitted', seq, part: 1, attempt: item.nextAttempt, at: h.clock.now(),
        caller_uuid: h.queue.callerUuid!(), delivery_request_id: `cscb/alpha/uncertainty-${seq}/1`,
        instance_id: h.p().row.instance_id, session_id: h.p().row.session_id }
      await h.queue.append('alpha', intent)
      await ad.sendKeysFn({ instance_id: intent.instance_id, text: item.fixed!.parts[0], send_mode: timing === 'next_step' ? 'steer_turn' : 'wait_turn',
        confirmed_delivery: true, caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id })
    }
    const [a, b] = ad.admissions
    for (const m of [a!, b!]) ad.lookup(m.pair, cannedDeliveryLookup(null, 'unknown'))
    for (let i = 0; i < COVERED_UNKNOWN_REPEAT_LIMIT; i++) ad.onNextRepeat(() => errCallTimeout('send-keys'))
    const originalSends = ad.log.sendKeysCalls.length
    await h.tick(); await h.advance(140000)
    const repeats = ad.log.sendKeysCalls.slice(originalSends)
    expect(repeats).toHaveLength(COVERED_UNKNOWN_REPEAT_LIMIT)
    expect(repeats.every(p => p.delivery_request_id === a!.pair.delivery_request_id && p.caller_uuid === a!.pair.caller_uuid)).toBe(true)
    expect(notices.filter(message => message.includes('repeat limit'))).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'submission-blocked')).toEqual([])
    expect(delivered(h)).toEqual([])
    ad.turnEnd(); ad.lookup(b!.pair)
    const before = ad.calls.length
    h.p().row.session_id = 'observed-replacement'
    await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(ad.calls.slice(before).some(call => call.verb === 'get-delivery'
      && (call.params as CoveredPair).delivery_request_id === b!.pair.delivery_request_id)).toBe(true)
    await h.advance(COVERED_DELIVERY_RETRY_MS * 2)
    expect(delivered(h).map(r => r.seq)).toEqual([2])
    expect(delivered(h)[0]!.receipt.uuid).toBe(b!.pair.delivery_request_id)
    expect(delivered(h)[0]!.ad?.launch_token).toBe(b!.result.launch_token)
    expect(itemEvents(h)).toEqual([2])
    await h.accept('behind uncertain custody'); h.engine.wake('alpha'); await h.tick()
    expect(submitted(h).map(r => r.seq)).toEqual([1, 2])
    expect(ad.admissions).toHaveLength(2)
    expect(ad.log.sendKeysCalls.slice(originalSends)).toHaveLength(COVERED_UNKNOWN_REPEAT_LIMIT)
    expect(h.queue.openCount('alpha')).toBe(2)
  })

  test('F3 control: repeat-limit-only hold resets its repeat counter on process restart', async () => {
    const { h, ad, notices } = await rig(timing)
    ad.loseNextReply()
    await h.accept('unknown after lost reply'); await h.accept('still behind'); await h.tick()
    const pair = ad.admissions[0]!.pair
    ad.lookup(pair, cannedDeliveryLookup(null, 'unknown'))
    for (let i = 0; i < COVERED_UNKNOWN_REPEAT_LIMIT + 1; i++) ad.onNextRepeat(() => errCallTimeout('send-keys'))
    const originalSends = ad.log.sendKeysCalls.length
    await h.advance(140000)
    expect(ad.log.sendKeysCalls.slice(originalSends)).toHaveLength(COVERED_UNKNOWN_REPEAT_LIMIT)
    expect(notices.filter(message => message.includes('repeat limit'))).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'submission-blocked')).toEqual([])
    await h.restartServer(); await h.tick()
    await h.until(() => ad.log.sendKeysCalls.length > originalSends + COVERED_UNKNOWN_REPEAT_LIMIT)
    expect(ad.log.sendKeysCalls.slice(originalSends)).toHaveLength(COVERED_UNKNOWN_REPEAT_LIMIT + 1)
    expect(ad.log.sendKeysCalls.at(-1)!.delivery_request_id).toBe(pair.delivery_request_id)
    expect(ad.admissions).toHaveLength(1)
    expect(submitted(h)).toHaveLength(1)
    expect(delivered(h)).toEqual([])
  })
})
