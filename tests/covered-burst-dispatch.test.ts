/** SR-15 live submission: AD accepts each Pair now and owns later batching.
 * Assertions use the real executor, journal, event stream and captured calls. */
import { afterEach, describe, expect, test } from 'bun:test'
import { DELIVERY_ROW_POLL_MS, NOT_NOW_RETRY_MS } from '../src/delivery-engine.ts'
import { COVERED_DELIVERY_RETRY_MS } from '../src/covered-delivery.ts'
import { createDeliveryAckCallback, forgetPersonaAcks } from '../src/ack-tracker.ts'
import { DEFAULT_ACK_REACTION, DEFAULT_QUEUED_ACK_REACTION } from '../src/config.ts'
import type { SubmittedRecord } from '../src/delivery-queue.ts'
import { cannedDeliveryLookup, errCallTimeout } from './test-helpers/agent-director-stub.ts'
import { makeCoveredAdSim } from './test-helpers/covered-ad-sim.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { heldSlackInput, injectedInput, memoryHold, postHold, slackInput } from './test-helpers/delivery-queue.ts'
import { makeStubSlack } from './test-helpers/slack-stub.ts'

const harnesses: EngineHarness[] = []
afterEach(async () => { for (const h of harnesses.splice(0).reverse()) await h.cleanup(); forgetPersonaAcks('alpha') })
type Timing = 'next_step' | 'after_turn'
async function rig(timing: Timing, options: Parameters<typeof makeEngineHarness>[0] = {}) {
  let h!: EngineHarness
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  h = await makeEngineHarness({ clientFor: async () => ad.client, busySendTiming: () => timing, ...options })
  harnesses.push(h)
  h.p().row.busy_send = 'covered'; h.p().row.state = 'working'
  return { h, ad, release: () => timing === 'next_step' ? ad.boundary() : ad.turnEnd() }
}
const submissions = (h: EngineHarness) => h.records().filter((r): r is SubmittedRecord => r.kind === 'submitted')
async function storeHold(h: EngineHarness, kind: 'memory' | 'post') {
  const input = heldSlackInput((kind === 'memory' ? memoryHold : postHold)(h.clock.now()))
  const accepted = await h.queue.acceptDecided('alpha', input.key, () => ({ store: input }), { channel: input.channel!, root: input.hold!.thread_ts })
  if (accepted.status !== 'accepted') throw new Error('hold store failed')
  return accepted.item!
}

describe.each(['next_step', 'after_turn'] as const)('covered burst %s', timing => {
  test('five queued items are all Held before one boundary, then durably complete together in order', async () => {
    const { h, ad, release } = await rig(timing)
    const texts = ['one', 'two', 'three', 'four', 'five']
    for (const text of texts) await h.accept(text)
    await h.tick()
    expect(ad.admissions.map(m => m.body)).toEqual(texts)
    expect(ad.held()).toHaveLength(texts.length)
    expect(submissions(h).map(r => r.seq)).toEqual([1, 2, 3, 4, 5])
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    expect(ad.log.sendKeysCalls.every(p => p.confirmed_delivery && p.send_mode === (timing === 'next_step' ? 'steer_turn' : 'wait_turn') && !p.no_enter && !p.key)).toBe(true)
    expect(release().map(m => m.body)).toEqual(texts)
    await h.advance(DELIVERY_ROW_POLL_MS)
    const completions = h.records().filter(r => r.kind === 'delivered')
    expect(completions.map(r => r.seq)).toEqual([1, 2, 3, 4, 5])
    expect(completions.map(r => r.receipt.uuid)).toEqual(ad.admissions.map(m => m.pair.delivery_request_id))
    expect(completions.map(r => r.ad?.launch_token)).toEqual(ad.admissions.map(m => m.result.launch_token))
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2, 3, 4, 5])
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(ad.log.sendKeysCalls).toHaveLength(texts.length)
    expect(new Set(completions.map(r => r.at)).size).toBe(1)
    const calls = [...ad.calls]
    h.engine.wake('alpha'); await h.advance(DELIVERY_ROW_POLL_MS * 3)
    expect(ad.calls).toEqual(calls)
    expect(h.errors).toEqual([])
  })

  test('multipart and successor are all submitted before completion; whole-item events follow every own durable part', async () => {
    const durableAtEvent: { type: string; seq: number; parts: number[] }[] = []
    const slack = makeStubSlack(), reactions: Promise<void>[] = [], durableAtReaction: number[][] = []
    let acknowledge!: ReturnType<typeof createDeliveryAckCallback>
    let h!: EngineHarness
    const setup = await rig(timing, { onEvent(event) {
      if (event.type === 'delivered' || event.type === 'item-delivered') durableAtEvent.push({ type: event.type, seq: event.seq,
        parts: h.records().flatMap(r => r.kind === 'delivered' && r.seq === event.seq ? [r.part] : []) })
      if (event.type === 'item-delivered') reactions.push(acknowledge(event.key, h.queue.item(event.key, event.seq)!))
    } })
    h = setup.h
    const { ad, release } = setup
    const addReaction = slack.web.reactions.add.bind(slack.web.reactions)
    slack.web.reactions.add = async params => {
      durableAtReaction.push(h.records().flatMap(r => r.kind === 'delivered' && r.seq === 1 ? [r.part] : []))
      return addReaction(params)
    }
    acknowledge = createDeliveryAckCallback({ reactionsInForce: () => ({ queued_ack_reaction: DEFAULT_QUEUED_ACK_REACTION, ack_reaction: DEFAULT_ACK_REACTION }), clientFor: () => slack.web, queue: h.queue })
    const multipart = await h.queue.accept('alpha', slackInput({ text: 'multipart' }))
    if (multipart.status !== 'accepted') throw new Error('multipart Slack acceptance failed')
    await h.queue.append('alpha', { v: 1, kind: 'fixed', seq: multipart.seq, parts: ['part one', 'part two', 'part three'] })
    await h.accept('successor')
    await h.tick()
    expect(ad.admissions.map(m => m.body)).toEqual(['part one', 'part two', 'part three', 'successor'])
    expect(submissions(h).map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2], [1, 3], [2, 1]])
    expect(durableAtEvent).toEqual([])
    expect(slack.calls.reactionsAdd).toEqual([])
    release(); await h.advance(DELIVERY_ROW_POLL_MS)
    await Promise.all(reactions)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2], [1, 3], [2, 1]])
    expect(durableAtEvent).toEqual([
      { type: 'delivered', seq: 1, parts: [1] }, { type: 'delivered', seq: 1, parts: [1, 2] },
      { type: 'delivered', seq: 1, parts: [1, 2, 3] }, { type: 'item-delivered', seq: 1, parts: [1, 2, 3] },
      { type: 'delivered', seq: 2, parts: [1] }, { type: 'item-delivered', seq: 2, parts: [1] },
    ])
    await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(h.events.filter(e => e.type === 'item-delivered')).toHaveLength(2)
    expect(slack.calls.reactionsAdd).toEqual([{ channel: multipart.item!.accepted.channel!, timestamp: multipart.item!.accepted.ts, name: DEFAULT_ACK_REACTION }])
    expect(durableAtReaction).toEqual([[1, 2, 3]])
    expect(ad.log.sendKeysCalls).toHaveLength(4)
    expect(h.errors).toEqual([])
  })

  test('steady Held polling targets only the oldest unresolved Pair at one-second spacing', async () => {
    const { h, ad } = await rig(timing)
    for (const text of ['oldest', 'middle', 'last']) await h.accept(text)
    await h.tick()
    expect(ad.admissions).toHaveLength(3)
    const offset = ad.calls.length
    await h.advance(DELIVERY_ROW_POLL_MS * 3)
    const polls = ad.calls.slice(offset).filter(c => c.verb === 'get-delivery')
    expect(polls).toHaveLength(3)
    expect(polls.map(c => c.params)).toEqual(Array(3).fill(ad.admissions[0]!.pair))
    expect(polls.map(c => c.at)).toEqual([1, 2, 3].map(n => n * DELIVERY_ROW_POLL_MS))
    expect(ad.log.sendKeysCalls).toHaveLength(3)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
  })

  test.each(['lost reply', 'unknown lookup', 'retention_expired'] as const)('%s stops all following parts until the Pair is Proven', async fault => {
    const { h, ad } = await rig(timing)
    ad.loseNextReply()
    await h.accept('uncertain', 'alpha', ['uncertain', 'second part'])
    await h.accept('successor')
    await h.tick()
    expect(ad.admissions.map(m => m.body)).toEqual(['uncertain'])
    const pair = ad.admissions[0]!.pair
    if (fault !== 'lost reply') ad.lookup(pair, cannedDeliveryLookup(null, fault === 'unknown lookup' ? 'unknown' : 'retention_expired'))
    // An unknown lookup followed by a failed repeat still has no admission
    // proof; neither the next part nor the next item may pass it.
    if (fault !== 'lost reply') ad.onNextRepeat(() => errCallTimeout('send-keys'))
    await h.advance(DELIVERY_ROW_POLL_MS)
    if (fault !== 'lost reply') {
      expect(ad.admissions.map(m => m.body)).toEqual(['uncertain'])
      expect(submissions(h)).toHaveLength(1)
      ad.lookup(pair)
      await h.advance(COVERED_DELIVERY_RETRY_MS)
    }
    await h.until(() => ad.admissions.length === 3)
    expect(ad.admissions.map(m => m.body)).toEqual(['uncertain', 'second part', 'successor'])
    expect(ad.log.sendKeysCalls.every(p => p.confirmed_delivery && !p.no_enter && !p.key)).toBe(true)
    expect(submissions(h)).toHaveLength(3)
  })

  test.each(['held_count', 'held_bytes'] as const)('%s backoff stays with the part across distinct refused IDs, then resumes the Frontier', async reason => {
    const { h, ad } = await rig(timing)
    for (let n = 0; n < NOT_NOW_RETRY_MS.length; n++) ad.refuseNext(reason)
    await h.accept('backoff part'); await h.accept('behind backoff')
    await h.tick()
    let attempts = 1
    for (const delay of NOT_NOW_RETRY_MS) {
      expect(ad.log.sendKeysCalls).toHaveLength(attempts)
      expect(ad.admissions).toEqual([])
      expect(submissions(h)).toHaveLength(attempts)
      await h.advance(delay - 1)
      expect(ad.log.sendKeysCalls).toHaveLength(attempts)
      await h.advance(1)
      attempts++
    }
    expect(ad.log.sendKeysCalls.map(p => p.text)).toEqual([...NOT_NOW_RETRY_MS.map(() => 'backoff part'), 'backoff part', 'behind backoff'])
    const firstPart = ad.log.sendKeysCalls.filter(p => p.text === 'backoff part')
    expect(new Set(firstPart.map(p => p.delivery_request_id)).size).toBe(NOT_NOW_RETRY_MS.length + 1)
    expect(ad.calls.filter(c => c.verb === 'send-keys' && (c.params as { text: string }).text === 'backoff part').map(c => c.at))
      .toEqual([0, ...NOT_NOW_RETRY_MS.map((_, i) => NOT_NOW_RETRY_MS.slice(0, i + 1).reduce((a, b) => a + b, 0))])
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(NOT_NOW_RETRY_MS.length)
    expect(ad.admissions.map(m => m.body)).toEqual(['backoff part', 'behind backoff'])
    expect(h.errors).toEqual([])
  })

  test.each(['agent_command', 'text_bytes', 'prompt_size', 'text_kind', 'id_conflict', 'steer_unsupported', 'future_reason'])(
    'unsafe %s refusal blocks its item and every later part', async reason => {
      const notices: string[] = []
      const { h, ad } = await rig(timing, { onCoveredBlocked: (_key, message) => { notices.push(message) } })
      ad.refuseNext(reason, false)
      await h.accept('blocked', 'alpha', ['blocked', 'blocked part two']); await h.accept('tail')
      await h.tick(); await h.advance(COVERED_DELIVERY_RETRY_MS * 2)
      expect(ad.log.sendKeysCalls).toHaveLength(1)
      expect(ad.admissions).toEqual([])
      expect(h.records().filter(r => r.kind === 'submission-blocked')).toHaveLength(1)
      expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
      expect(notices).toHaveLength(1)
      expect(h.queue.openCount('alpha')).toBe(2)
    })

  test.each(['post', 'unfixed', 'legacy-sent', 'operator-block'] as const)('%s stops at its queue position while an earlier Proven Pair remains Held', async blocker => {
    const { h, ad, release } = await rig(timing)
    await h.accept('before barrier')
    await h.tick()
    const accepted = blocker === 'unfixed' ? await h.queue.accept('alpha', injectedInput({ text: 'barrier' })) : undefined
    if (accepted?.status === 'failed') throw new Error('unfixed acceptance failed')
    const item = blocker === 'post' ? await storeHold(h, 'post') : accepted?.item ?? await h.accept('barrier')
    if (blocker === 'legacy-sent') await h.queue.append('alpha', { v: 1, kind: 'sent', seq: item.accepted.seq, part: 1,
      attempt: 1, at: h.clock.now(), send_kind: 'text', session_id: h.p().row.session_id, transcript_path: h.p().path, transcript_size: 0 })
    if (blocker === 'operator-block') await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq: item.accepted.seq,
      attempt: 1, at: h.clock.now(), reason: 'operator-review' })
    await h.accept('after barrier')
    await h.tick(); release(); await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(ad.admissions.map(m => m.body)).toEqual(['before barrier'])
    expect(ad.log.sendKeysCalls).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1])
    if (blocker === 'post' || blocker === 'unfixed') {
      if (blocker === 'post') await h.queue.resolveHolds('alpha', [{ seq: item.accepted.seq, outcome: 'released', at: h.clock.now() }])
      await h.queue.append('alpha', { v: 1, kind: 'fixed', seq: item.accepted.seq, parts: ['barrier'] })
      h.engine.wake('alpha'); await h.tick()
      expect(ad.admissions.map(m => m.body)).toEqual(['before barrier', 'barrier', 'after barrier'])
    }
  })

  test.each(['down', 'latched', 'held', 'input-held', 'disconnected', 'marker', 'relay', 'ended', 'missing', 'pending', 'lease'] as const)(
    '%s persona gate stops the remainder and clearing it resumes submission', async gate => {
      const { h, ad } = await rig(timing)
      await h.accept('already accepted'); await h.tick()
      let releaseLease: (() => void) | undefined
      if (gate === 'down') h.p().up = false
      if (gate === 'latched') h.p().latched = true
      if (gate === 'held') h.p().held = true
      if (gate === 'input-held') h.lifecycle.holdInput('alpha')
      if (gate === 'disconnected') h.p().connected = false
      if (gate === 'marker') h.p().row.labels = {}
      if (gate === 'relay') h.p().row.relay_mode = 'off'
      if (gate === 'ended' || gate === 'missing' || gate === 'pending') h.p().row.state = gate
      if (gate === 'lease') releaseLease = h.lifecycle.acquire('alpha', 'reconnect')
      await h.accept('gated part', 'alpha', ['gated part', 'gated part two']); await h.accept('gated tail')
      await h.tick(); await h.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(ad.admissions.map(m => m.body)).toEqual(['already accepted'])
      expect(ad.log.sendKeysCalls).toHaveLength(1)
      releaseLease?.()
      h.p().up = true; h.p().latched = false; h.p().held = false; h.p().connected = true
      h.lifecycle.releaseInput('alpha')
      h.p().row.state = 'working'; h.p().row.relay_mode = 'on'; h.p().row.labels = { tag_prompt: '1' }
      h.engine.wake('alpha'); await h.until(() => ad.admissions.length === 4)
      expect(ad.admissions.map(m => m.body)).toEqual(['already accepted', 'gated part', 'gated part two', 'gated tail'])
    })

  test('fresh non-covered read after a Proven send stops its successor without raw replay', async () => {
    const { h, ad } = await rig(timing)
    ad.onNextSend(() => { h.p().row.busy_send = 'not_covered'; return undefined })
    await h.accept('first'); await h.accept('second'); await h.accept('third')
    await h.tick(); await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(ad.admissions.map(m => m.body)).toEqual(['first'])
    expect(ad.log.sendKeysCalls).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'sent')).toEqual([])
    h.p().row.busy_send = 'covered'; h.engine.wake('alpha')
    await h.until(() => ad.admissions.length === 3)
    expect(ad.admissions.map(m => m.body)).toEqual(['first', 'second', 'third'])
  })

  test('oversized prompt burst spans boundaries whole and in order without extra sends', async () => {
    const { h, ad, release } = await rig(timing)
    const bodies = ['A', 'B', 'C'].map(prefix => prefix.repeat(3900))
    for (const text of bodies) await h.accept(text)
    await h.tick()
    expect(ad.admissions.map(m => m.body)).toEqual(bodies)
    expect(release().map(m => m.body)).toEqual(bodies.slice(0, 2))
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2])
    expect(ad.held().map(m => m.body)).toEqual(bodies.slice(2))
    expect(release().map(m => m.body)).toEqual(bodies.slice(2))
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(ad.batches.flat().map(m => m.body)).toEqual(bodies)
    expect(ad.log.sendKeysCalls).toHaveLength(3)
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2, 3])
  })
})

test.each(['wait first', 'steer prefix'] as const)('mixed retained timing at a Launch: %s never overtakes a Wait Pair', async scenario => {
  let timing: Timing = scenario === 'wait first' ? 'after_turn' : 'next_step'
  const { h, ad } = await rig(timing, { busySendTiming: () => timing })
  await h.accept('retained'); await h.tick()
  timing = scenario === 'wait first' ? 'next_step' : 'after_turn'
  h.p().row.state = 'pending'
  await h.restartServer()
  h.p().row.state = 'working'; await h.tick()
  await h.accept('after launch'); await h.tick()
  if (scenario === 'steer prefix') {
    timing = 'next_step'
    h.p().row.state = 'pending'; await h.restartServer()
    h.p().row.state = 'working'; await h.tick()
  }
  await h.accept('tail'); await h.tick()
  expect(ad.admissions.map(m => m.options.send_mode)).toEqual(scenario === 'wait first'
    ? ['wait_turn', 'steer_turn', 'steer_turn'] : ['steer_turn', 'wait_turn', 'steer_turn'])
  expect(ad.boundary().map(m => m.body)).toEqual(scenario === 'wait first' ? [] : ['retained'])
  await h.advance(DELIVERY_ROW_POLL_MS)
  expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual(scenario === 'wait first' ? [] : [1])
  expect(ad.turnEnd().map(m => m.body)).toEqual(scenario === 'wait first' ? ['retained', 'after launch', 'tail'] : ['after launch', 'tail'])
  await h.advance(DELIVERY_ROW_POLL_MS)
  expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2, 3])
  expect(ad.log.sendKeysCalls).toHaveLength(3)
  expect(h.errors).toEqual([])
})
