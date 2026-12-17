/** durable final receipts trigger reactions through the owning app. */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { _resetAckTracker, addDeliveryAck, consumeAck, createQueuedAckCallback, createDeliveryAckCallback, forgetPersonaAcks } from '../src/ack-tracker.ts'
import type { AcceptedInput, ReplyReminderQueue } from '../src/delivery-queue.ts'
import { buildDeliveryDiagnostic, buildDeliveryDispatchLine, createDeliveryReporting, deliveryIdentity, MESSAGE_DELIVERED, MESSAGE_RECEIVED } from '../src/delivery-notices.ts'
import { createOriginalConversationPoster } from '../src/notice-correction.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { makeDeliveryNoticeHarness, type DeliveryNoticeHarness } from './test-helpers/delivery-notices.ts'
import { reactionInput, deliveredRecord, heldSlackInput, memoryHold, queuePath, sentRecord, slackInput } from './test-helpers/delivery-queue.ts'
import { makeQueuedAckHarness, type QueuedAckHarness, type QueuedAckOptions, type Reactions } from './test-helpers/queued-ack.ts'
import { asWebClient, makeStubSlack, type DeferredWebApiCall } from './test-helpers/slack-stub.ts'
import type { GetResult } from 'agent-director'
import { createReplyReminders, REPLY_TOOL_PREALLOWED_LABEL, type ReplyReminders, REPLY_REMINDER_TEXT } from '../src/reply-reminder.ts'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { DEFAULT_ACK_REACTION, DEFAULT_QUEUED_ACK_REACTION } from '../src/config.ts'
/** The Queued and Delivered Reactions a persona that sets neither inherits (the harness's top level). */
const Q = DEFAULT_QUEUED_ACK_REACTION, A = DEFAULT_ACK_REACTION
const engines: EngineHarness[] = [], notices: DeliveryNoticeHarness[] = []
const queuedHarnesses: QueuedAckHarness[] = [], reminderMonitors: ReplyReminders[] = []
beforeEach(_resetAckTracker)
afterEach(async () => { for (const m of reminderMonitors.splice(0)) await m.stop(); for (const h of queuedHarnesses.splice(0)) await h.cleanup(); for (const n of notices.splice(0)) { assertNoLeak({ logs: n.logs, posts: n.h.allPosts() }); await n.cleanup() }; for (const e of engines.splice(0)) await e.cleanup(); _resetAckTracker() })

async function setup() {
  let reporting: ReturnType<typeof createDeliveryReporting> | undefined
  const e = await makeEngineHarness({ onEvent: event => reporting?.engineEvent(event) }); engines.push(e)
  const n = await makeDeliveryNoticeHarness({ queue: e.queue }); notices.push(n)
  reporting = createDeliveryReporting({ queue: e.queue, episodes: n.rig.episodes, persona: key => n.config.personas.find(p => p.key === key), state: () => ({ up: true }),
    postOriginalNotice: createOriginalConversationPoster({ clientFor: key => asWebClient(n.h.stub(key).web) }),
    log: line => n.logs.push(line), notify: (key, text) => n.h.notifier.notify(key, text),
    delivered: createDeliveryAckCallback({ reactionsInForce: () => ({ queued_ack_reaction: Q, ack_reaction: 'white_check_mark' }), clientFor: key => n.h.stub(key).web }),
  })
  return { e, n, reporting }
}
test.each([false, 'reply', 'react with the ack emoji'] as const)('multipart receipt adds only after the final durable part; early successful answer=%p', async early => {
  const { e, n, reporting } = await setup()
  const result = await e.queue.accept('alpha', slackInput({ text: 'ordinary private body' }))
  if (result.status === 'failed') throw new Error('store failed')
  await e.queue.append('alpha', { v: 1, kind: 'fixed', seq: result.seq, parts: ['one', 'two'] })
  if (early === 'reply') expect(consumeAck('alpha', 'C0TEST001', result.item!.accepted.ts)).toBe(false)
  if (early === 'react with the ack emoji') await consumeAck('alpha', 'C0TEST001', result.item!.accepted.ts, async () => { throw new Error('legacy removal') }, 'white_check_mark')
  expect(n.h.stub('alpha').calls.reactionsAdd).toEqual([])
  await e.tick(); await e.until(() => e.events.some(event => event.type === 'delivered'))
  expect(n.h.stub('alpha').calls.reactionsAdd).toEqual([])
  expect(n.logs.filter(line => line.includes(MESSAGE_DELIVERED))).toEqual([])
  await e.until(() => e.queue.openCount('alpha') === 0); await n.flush()
  reporting.engineEvent(e.events.find(event => event.type === 'item-delivered')!)
  await n.flush()
  expect(n.logs.filter(line => line.includes(MESSAGE_DELIVERED))).toEqual([buildDeliveryDiagnostic(MESSAGE_DELIVERED, n.ref(), deliveryIdentity(result.item!.accepted), `at=${e.events.find(event => event.type === 'item-delivered')!.at} wait_ms=${e.events.find(event => event.type === 'item-delivered')!.waitMs}`)])
  expect(n.h.stub('alpha').calls.reactionsAdd).toEqual(early ? [] : [{ channel: 'C0TEST001', timestamp: result.item!.accepted.ts, name: 'white_check_mark' }])
  expect(n.h.stub('beta').calls.reactionsAdd).toEqual([])
  expect(n.h.stub('beta').calls.reactionsRemove).toEqual([])
  expect(n.logs.filter(line => line.startsWith('[slack] dispatch:'))).toEqual([buildDeliveryDispatchLine(n.ref(), result.item!.accepted)])
  expect(n.logs.join('')).not.toContain('hasGetStream')
  expect(JSON.stringify(n.logs.filter(line => !line.startsWith('[slack] dispatch:')))).not.toContain('ordinary private body')
})

test.each(['configured', 'disabled', 'no-client', 'injected', 'incomplete'] as const)('production delivery callback: %s', async kind => {
  const { e, n } = await setup()
  const result = await e.queue.accept('beta', slackInput({ channel: 'C0OTHER01', ts: '1700000099.000003', key: { chat_id: 'C0OTHER01', ts: '1700000099.000003' } }))
  if (result.status === 'failed' || !result.item) throw new Error('store failed')
  const item = { ...result.item, delivered: kind !== 'incomplete', accepted: { ...result.item.accepted, ...(kind === 'injected' ? { source: 'cron' as const, channel: undefined, sender: 'scheduled' } : {}) } }
  let reaction: string | undefined = 'hourglass'
  const clientKeys: string[] = []
  const delivered = createDeliveryAckCallback({ reactionsInForce: () => reaction ? { queued_ack_reaction: Q, ack_reaction: reaction } : undefined, clientFor: key => { clientKeys.push(key); return kind === 'no-client' ? undefined : n.h.stub(key).web } })
  // Settings are consulted on delivery, including a change after construction.
  reaction = kind === 'disabled' ? undefined : 'white_check_mark'
  await delivered('beta', item)
  const args = { channel: 'C0OTHER01', timestamp: '1700000099.000003', name: 'white_check_mark' }
  expect(n.h.stub('beta').calls.reactionsAdd).toEqual(kind === 'configured' ? [args] : [])
  expect(n.h.stub('alpha').calls.reactionsAdd).toEqual([])
  expect(n.h.stub('alpha').calls.reactionsRemove).toEqual([])
  expect(n.h.stub('beta').calls.reactionsRemove).toEqual([])
  expect(clientKeys).toEqual(kind === 'configured' || kind === 'no-client' ? ['beta'] : [])
  expect(consumeAck('beta', args.channel, args.timestamp)).toBe(kind === 'configured')
})

test('injected prompts complete without a Slack reaction', async () => {
  const { e, n } = await setup()
  await e.accept('injected')
  await e.tick(); await e.until(() => e.queue.openCount('alpha') === 0); await n.flush()
  expect(n.h.stub('alpha').calls.reactionsAdd).toEqual([])
  expect(n.h.stub('beta').calls.reactionsAdd).toEqual([])
})

test.each(['reply', 'teardown'] as const)('%s racing an add removes it after Slack settles, and duplicate adds share one call', async race => {
  let resolve!: () => void
  const hold = new Promise<void>(done => { resolve = done })
  const calls: string[] = []
  const args = { channel: 'C0TEST001', timestamp: '1', name: 'white_check_mark' }
  const item = { accepted: { ...slackInput({ ts: '1' }), v: 1 as const, kind: 'accepted' as const, seq: 1, received_at: 0, ts: '1' }, records: [], delivered: true, unknownSend: false, retypeCount: 0, nextAttempt: 1 }
  const delivered = createDeliveryAckCallback({ reactionsInForce: () => args.name ? { queued_ack_reaction: Q, ack_reaction: args.name } : undefined, clientFor: key => {
    expect(key).toBe('alpha')
    return { reactions: {
      add: async got => { expect(got).toEqual(args); calls.push('add'); await hold },
      remove: async got => { expect(got).toEqual(args); calls.push('remove') },
    } }
  } })
  const add = () => delivered('alpha', item)
  const first = add(), second = add()
  await Promise.resolve()
  expect(calls).toEqual(['add'])
  if (race === 'reply') expect(consumeAck('alpha', 'C0TEST001', '1')).toBe(true)
  else forgetPersonaAcks('alpha')
  resolve(); await Promise.all([first, second])
  expect(calls).toEqual(['add', 'remove'])
  if (race === 'reply') { await add(); expect(calls).toEqual(['add', 'remove']) }
})
test('reaction rejection is non-critical and does not retain a phantom ack', async () => {
  await addDeliveryAck('alpha', 'C0TEST001', '1', async () => { throw new Error('Slack refused') }, async () => {})
  expect(consumeAck('alpha', 'C0TEST001', '1')).toBe(false)
})

test('Slack reaction failure cannot block the delivered item or its FIFO successor', async () => {
  const { e, n } = await setup()
  n.h.stub('alpha').web.reactions.add = async () => { throw new Error('Slack refused') }
  const accepted = await e.queue.accept('alpha', slackInput())
  if (accepted.status === 'failed') throw new Error('store failed')
  await e.queue.append('alpha', { v: 1, kind: 'fixed', seq: accepted.seq, parts: ['first'] })
  await e.accept('successor')
  await e.tick(); await e.until(() => e.queue.openCount('alpha') === 0); await n.flush()
  expect(e.events.filter(event => event.type === 'item-delivered').map(event => event.seq)).toEqual([1, 2])
  expect(e.textCalls().map(call => call.params.text)).toEqual(['first', 'successor'])
  expect(consumeAck('alpha', 'C0TEST001', accepted.item!.accepted.ts)).toBe(false)
  expect(n.h.stub('beta').calls.reactionsAdd).toEqual([])
})

async function queuedSetup(options: QueuedAckOptions = {}) {
  const h = await makeQueuedAckHarness(options); queuedHarnesses.push(h)
  return h
}
/** `answer`: a bot's own reaction, which may sit beside one ack stage. */
function expectOnlyOneStage(h: QueuedAckHarness, answer?: string) {
  expect(h.snapshots.filter(snapshot => snapshot.names.filter(name => name !== answer).length > 1)).toEqual([])
}
async function flushUntil(h: QueuedAckHarness, condition: () => boolean) {
  // Bound the fixture's promise turns, without advancing time or releasing held work.
  for (let turn = 0; turn < 20 && !condition(); turn++) await h.e.clock.flush()
  expect(condition()).toBe(true)
}

test('durable acceptance adds queued while AD working, after envelope ack and before any keys', async () => {
  const h = await queuedSetup()
  let adoptions = 0
  const remember = h.e.queue.rememberQueuedReaction
  h.e.queue.rememberQueuedReaction = (...args) => { adoptions++; return remember(...args) }
  await h.receive()
  expect(h.item().accepted.queued_ack_reaction).toBe(Q)
  expect(adoptions).toBe(0)
  expect(h.e.records().filter(record => record.kind === 'accepted')).toHaveLength(1)
  expect(h.envelopeAcks).toBe(1)
  expect(h.visible()).toEqual([Q])
  expect(h.stub().calls.reactionsAdd).toEqual([{ channel: h.event.channel, timestamp: h.event.ts, name: Q }])
  expect(h.order.indexOf('store:alpha:accepted')).toBeLessThan(h.order.indexOf('envelope-ack'))
  expect(h.order.indexOf('envelope-ack')).toBeLessThan(h.order.indexOf(`add:alpha:${Q}`))
  await h.e.advance(60_000)
  expect(h.e.queue.openCount('alpha')).toBe(1)
  expect(h.e.keyCalls()).toEqual([])
  expect(h.visible()).toEqual([Q])
  expect(h.stub('beta').calls.reactionsAdd).toEqual([])
})

test('successful send/receipt without durable delivered append keeps queued; final durable receipt replaces it', async () => {
  const h = await queuedSetup()
  await h.receive()
  h.e.failAppend('delivered')
  h.e.p().row.state = 'waiting'
  await h.e.tick()
  await h.e.until(() => h.e.errors.length > 0)
  expect(h.e.keyCalls().length).toBeGreaterThanOrEqual(2)
  expect(h.e.records().filter(record => record.kind === 'delivered')).toEqual([])
  expect(h.visible()).toEqual([Q])
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q])
  await h.deliver()
  expect(h.e.records().filter(record => record.kind === 'delivered')).toHaveLength(1)
  expect(h.visible()).toEqual([A])
  expect(h.order.filter(step => /^(add|remove):/.test(step))).toEqual([
    `add:alpha:${Q}`, `remove:alpha:${Q}`, `add:alpha:${A}`,
  ])
  expectOnlyOneStage(h)
})

test('failed acceptance has no visible or envelope acknowledgement; the successful retry does', async () => {
  const h = await queuedSetup()
  h.failures.add('alpha')
  await h.receive()
  expect(h.envelopeAcks).toBe(0)
  expect(h.e.queue.openCount('alpha')).toBe(0)
  expect(h.stub().calls.reactionsAdd).toEqual([])
  h.failures.delete('alpha')
  await h.receive()
  expect(h.envelopeAcks).toBe(1)
  expect(h.e.records().filter(record => record.kind === 'accepted')).toHaveLength(1)
  expect(h.visible()).toEqual([Q])
})

test('partial fanout acknowledges the retained target even while a sibling store suppresses aggregate ack', async () => {
  const h = await queuedSetup()
  h.failures.add('beta')
  let aggregateAcks = 0
  await h.routing.receive(h.event, async () => { aggregateAcks++ }, ['alpha', 'beta'])
  await h.e.clock.flush()
  expect(aggregateAcks).toBe(0)
  expect(h.e.queue.openCount('alpha')).toBe(1)
  expect(h.e.queue.openCount('beta')).toBe(0)
  expect(h.visible()).toEqual([Q])
  expect(h.stub('beta').calls.reactionsAdd).toEqual([])
  h.failures.delete('beta')
  await h.routing.receive(h.event, async () => { aggregateAcks++ }, ['alpha', 'beta'])
  await h.e.clock.flush()
  expect(aggregateAcks).toBe(1)
  for (const key of ['alpha', 'beta']) {
    expect(h.e.records(key).filter(record => record.kind === 'accepted')).toHaveLength(1)
    expect(h.stub(key).calls.reactionsAdd.map(call => call.name)).toEqual([Q])
    expect(h.item(key).fixed).toBeDefined()
  }
})

test('concurrent duplicate envelopes and received/delivered notifications never repeat a stage', async () => {
  const h = await queuedSetup()
  await Promise.all([h.receive(), h.receive(), h.receive()])
  h.reporting.received('alpha', h.item()); h.reporting.received('alpha', h.item())
  await h.e.clock.flush()
  expect(h.e.records().filter(record => record.kind === 'accepted')).toHaveLength(1)
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q])
  const staleAccepted = { ...h.item() }
  await h.deliver()
  const delivered = h.e.events.find(event => event.type === 'item-delivered')!
  h.reporting.engineEvent(delivered); h.reporting.engineEvent(delivered)
  await h.receive()
  await createQueuedAckCallback({ reactionsInForce: h.inForce, clientFor: key => h.stub(key).web })('alpha', staleAccepted)
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q, A])
  expectOnlyOneStage(h)
})

test.each(['queued', 'delivered'] as const)('first successful correlated reply clears %s and later delivery/redelivery cannot resurrect it', async stage => {
  const h = await queuedSetup()
  await h.receive()
  if (stage === 'delivered') await h.deliver()
  const name = stage === 'queued' ? Q : A
  expect(h.visible()).toEqual([name])
  expect((await h.reply()).isError).toBeUndefined()
  expect(h.visible()).toEqual([])
  expect(h.stub().calls.reactionsRemove.at(-1)).toEqual({ channel: h.event.channel, timestamp: h.event.ts, name })
  const count = h.stub().calls.reactionsRemove.length
  expect((await h.reply()).isError).toBeUndefined()
  expect(h.stub().calls.reactionsRemove).toHaveLength(count)
  await h.deliver(); await h.receive()
  h.reporting.received('alpha', h.item())
  h.reporting.engineEvent(h.e.events.find(event => event.type === 'item-delivered')!)
  await h.e.clock.flush()
  expect(h.visible()).toEqual([])
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual(stage === 'queued'
    ? [Q] : [Q, A])
  expectOnlyOneStage(h)
})

test('a failed reply preserves queued, and wrong message/persona correlation cannot clear another acknowledgement', async () => {
  const h = await queuedSetup()
  await h.receive(); await h.receive('beta')
  h.stub().script.post.push({ kind: 'platform', error: 'not_in_channel' })
  expect((await h.reply()).isError).toBe(true)
  expect(h.visible()).toEqual([Q])
  await h.reply({ message_id: '1700000000.999999' })
  expect(h.visible()).toEqual([Q])
  await h.reply({}, 'beta')
  expect(h.visible('beta')).toEqual([])
  expect(h.visible()).toEqual([Q])
  await h.reply()
  expect(h.visible()).toEqual([])
})

test.each(['queued', 'delivered'] as const)('a correlated react clears %s and later delivery/redelivery cannot resurrect it', async stage => {
  const h = await queuedSetup()
  await h.receive()
  if (stage === 'delivered') await h.deliver()
  const name = stage === 'queued' ? Q : A
  expect((await h.react()).isError).toBeUndefined()
  expect(h.visible()).toEqual(['thumbsup'])
  expect(h.stub().calls.reactionsRemove.at(-1)).toEqual({ channel: h.event.channel, timestamp: h.event.ts, name })
  await h.deliver(); await h.receive()
  h.reporting.received('alpha', h.item())
  h.reporting.engineEvent(h.e.events.find(event => event.type === 'item-delivered')!)
  await h.e.clock.flush()
  expect(h.visible()).toEqual(['thumbsup'])
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual(stage === 'queued'
    ? [Q, 'thumbsup'] : [Q, A, 'thumbsup'])
})

test("a failed react or another persona's react leaves the acknowledgement", async () => {
  const h = await queuedSetup()
  await h.receive(); await h.receive('beta')
  h.stub().script.reactionsAdd.push({ kind: 'platform', error: 'invalid_name' })
  expect((await h.react()).isError).toBe(true)
  await h.react({}, 'beta')
  expect(h.visible()).toEqual([Q])
  expect(h.visible('beta')).toEqual(['thumbsup'])
  await h.deliver()
  expect(h.visible()).toEqual([A])
})

/**
 * The queued-ack harness with alpha's applied reaction_notices set, and one real reply-reminder monitor over its queue and
 * clock, bound to the tools' onReplyCall as the server binds it; `order` marks the call and its durable record around it.
 */
async function reminderSetup(reactionNotices: boolean) {
  let monitor: ReplyReminders | undefined
  const h = await makeQueuedAckHarness({ onReplyCall: async key => { h.order.push(`reply-call:${key}`); await monitor!.noteReplyCall(key); h.order.push(`reply-call-recorded:${key}`) } })
  queuedHarnesses.push(h)
  const alpha = h.n.config.personas.find(p => p.key === 'alpha')!
  alpha.reaction_notices = reactionNotices
  const prepared: number[] = [], errors: unknown[] = []
  // The harness's own queue is a real one, so it has the reminder operations.
  const realQueue = h.e.realQueue as ReplyReminderQueue
  monitor = createReplyReminders({ queue: realQueue, clock: h.e.clock, getRow: async () => undefined, ready: () => true, enabled: () => true,
    prepare: async (key, item) => { prepared.push(item.accepted.seq); await h.e.preparation.prepare(key, item) }, onError: (_key, error) => { errors.push(error) } })
  reminderMonitors.push(monitor)
  const labels = Object.fromEntries([REPLY_TOOL_PREALLOWED_LABEL.split('=')])
  const row = (state: GetResult['state']): GetResult => { const result = cannedGetResult({ state, session_id: 'alpha-session' }, alpha, h.e.root); return { ...result, labels: { ...result.labels, ...labels } } }
  const nudges = () => h.e.queue.items('alpha').filter(item => item.accepted.reminder_for !== undefined)
  const reminderStates = (seq: number) => h.e.records().flatMap(record => record.kind === 'reply-reminder' && record.seq === seq ? [record.state] : [])
  return { h, monitor, prepared, errors, row, nudges, reminderStates }
}

// SR-8.3, SR-9.3: reaction_notices is read only by reaction intake; the react tool's reminder and acknowledgement paths ignore it.
const REACT_WITH_NOTICES_OFF: Array<{ case: string; react?: 'ok' | 'invalid_name' }> = [
  { case: 'a successful react', react: 'ok' },
  { case: 'a failed react', react: 'invalid_name' },
  { case: 'no react (the control)' },
]
test.each(REACT_WITH_NOTICES_OFF)('with reaction notices off, $case on a receipt-delivered message: the call is recorded before Slack and suppresses the reminder; only success clears the ack', async ({ react }) => {
  const { h, monitor, prepared, errors, row, nudges, reminderStates } = await reminderSetup(false)
  await h.receive(); await h.deliver()
  const seq = h.item().accepted.seq
  expect(h.e.records().filter(record => record.kind === 'delivered').map(record => record.seq)).toEqual([seq])
  expect(h.visible()).toEqual([A])
  expect((h.e.realQueue as ReplyReminderQueue).replyReminderItems('alpha').map(record => record.seq)).toEqual([seq])
  await monitor.observe('alpha', row('working'))
  if (react) {
    const held = h.hold('reactionsAdd')
    const call = h.react()
    await flushUntil(h, () => h.order.includes('add:alpha:thumbsup'))
    // Recorded durably before the handler reaches Slack, and still while Slack's answer is pending.
    expect(h.order.filter(step => step.startsWith('reply-call') || step === 'add:alpha:thumbsup')).toEqual(['reply-call:alpha', 'reply-call-recorded:alpha', 'add:alpha:thumbsup'])
    expect(held.settled).toBe(false)
    expect(reminderStates(seq).at(-1)).toBe('replied')
    held.settle(react === 'ok' ? undefined : { kind: 'platform', error: react })
    expect((await call).isError).toBe(react === 'ok' ? undefined : true)
  }
  await monitor.observe('alpha', row('waiting'))
  expect(errors).toEqual([])
  if (react) {
    expect(nudges()).toEqual([]); expect(prepared).toEqual([])
    expect(reminderStates(seq).at(-1)).toBe('replied')
  } else {
    expect(nudges().map(item => [item.accepted.reminder_for, item.accepted.sender, item.fixed !== undefined])).toEqual([[seq, 'reply-reminder', true]])
    expect(prepared).toEqual([nudges()[0]!.accepted.seq])
    expect(reminderStates(seq).at(-1)).toBe('nudged')
  }
  const shown = react === 'ok' ? ['thumbsup'] : [A]
  expect(h.visible()).toEqual(shown)
  expect(h.stub().calls.reactionsRemove.map(call => call.name)).toEqual(react === 'ok' ? [Q, A] : [Q])
  // Later stages: a redelivered event and repeated reporting change nothing visible.
  await h.deliver(); await h.receive()
  h.reporting.received('alpha', h.item())
  h.reporting.engineEvent(h.e.events.find(event => event.type === 'item-delivered')!)
  await h.e.clock.flush()
  expect(h.visible()).toEqual(shown)
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q, A, ...(react ? ['thumbsup'] : [])])
  expect(h.stub('beta').calls.reactionsAdd).toEqual([]); expect(h.stub('beta').calls.reactionsRemove).toEqual([])
  // The router's raw-event and dispatch lines carry the body by design; no other line does.
  expect(JSON.stringify(h.n.logs.filter(line => !line.startsWith('[slack] dispatch:') && !line.startsWith('[slack] RAW ')))).not.toContain('queued body')
  assertNoLeak({ errors, journal: writtenFile(queuePath(h.e.root)) })
  // Only a successful react consumed the tracked acknowledgement.
  expect(consumeAck('alpha', h.event.channel as string, h.event.ts as string)).toBe(react !== 'ok')
})

test.each((['queued', 'delivered'] as const).flatMap(stage => [true, false].map(notices => ({ stage, notices }))))("a react with the $stage ack's own emoji keeps the bot's reaction and suppresses later stages (reaction notices $notices)", async ({ stage, notices }) => {
  const h = await queuedSetup()
  h.n.config.personas.find(p => p.key === 'alpha')!.reaction_notices = notices
  await h.receive()
  if (stage === 'delivered') await h.deliver()
  const name = stage === 'queued' ? Q : A
  const removed = h.stub().calls.reactionsRemove.length
  h.stub().script.reactionsAdd.push({ kind: 'platform', error: 'already_reacted' })
  expect((await h.react({ emoji: name })).isError).toBeUndefined()
  await h.deliver()
  expect(h.visible()).toEqual([name])
  expect(h.stub().calls.reactionsRemove).toHaveLength(removed)
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual(stage === 'queued'
    ? [name, name] : [Q, name, name])
})

test.each(['queued-add', 'queued-remove', 'delivered-add'].flatMap(point => ['reply', 'teardown', 'react', 'react-own'].map(race => ({ point, race }))))(
  '$race during $point leaves no ack reaction when held Slack work settles', async ({ point, race }) => {
    const h = await queuedSetup()
    // The stage being established when the held call settles.
    const own = point === 'queued-add' ? Q : A
    const held = point === 'queued-add' ? h.hold('reactionsAdd') : undefined
    await h.receive()
    expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q])
    const transition = held ?? h.hold(point === 'queued-remove' ? 'reactionsRemove' : 'reactionsAdd')
    await h.deliver()
    if (point !== 'delivered-add') expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q])
    else expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q, A])
    // A reply may await serialized cleanup. Start it, let the successful post
    // run, then release the held reaction; do not force reply completion early.
    const reply = race === 'reply' ? h.reply() : race === 'react' ? h.react() : race === 'react-own' ? h.react({ emoji: own }) : undefined
    if (race === 'teardown') forgetPersonaAcks('alpha')
    await h.e.clock.flush()
    if (race === 'reply') expect(h.stub().calls.postMessage).toHaveLength(1)
    transition.settle()
    expect((await reply)?.isError).toBeUndefined()
    await h.e.clock.flush()
    expect(h.visible()).toEqual(race === 'react' ? ['thumbsup'] : race === 'react-own' ? [own] : [])
    expectOnlyOneStage(h, race === 'react-own' ? own : 'thumbsup')
  },
)

test("an early react with the queued ack's emoji, then a reply, keeps the bot's reaction when the queued callback runs late", async () => {
  const h = await queuedSetup()
  const name = Q
  expect((await h.react({ emoji: name })).isError).toBeUndefined()
  expect((await h.reply()).isError).toBeUndefined()
  await h.receive()
  expect(h.visible()).toEqual([name])
  expect(h.stub().calls.reactionsRemove).toEqual([])
})

test("a react with the held queued ack's emoji after a reply keeps the bot's reaction when the add settles", async () => {
  const h = await queuedSetup(), held = h.hold('reactionsAdd')
  const name = Q
  await h.receive()
  expect((await h.reply()).isError).toBeUndefined()
  expect((await h.react({ emoji: name })).isError).toBeUndefined()
  held.settle(); await h.e.clock.flush()
  expect(h.visible()).toEqual([name])
  expect(h.stub().calls.reactionsRemove).toEqual([])
})

test('failed queued removal never adds a second visible stage, blocks no delivery, and reply can still clear queued', async () => {
  const h = await queuedSetup()
  await h.receive()
  h.stub().script.reactionsRemove.push({ kind: 'platform', error: 'not_in_channel' })
  await h.deliver()
  expect(h.e.queue.openCount('alpha')).toBe(0)
  expect(h.visible()).toEqual([Q])
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q])
  expect((await h.reply()).isError).toBeUndefined()
  expect(h.visible()).toEqual([])
  expectOnlyOneStage(h)
})

test.each(['queued', 'delivered'] as const)('Slack %s add rejection cannot block the FIFO or another persona', async stage => {
  const h = await queuedSetup()
  if (stage === 'queued') h.stub().script.reactionsAdd.push({ kind: 'platform', error: 'invalid_name' })
  await h.receive()
  await h.receive('alpha', { ts: '1700000000.000002', text: 'successor' })
  await h.receive('beta')
  if (stage === 'delivered') h.stub().script.reactionsAdd.push({ kind: 'platform', error: 'invalid_name' })
  await h.deliver(); await h.deliver('beta')
  expect(h.e.events.flatMap(event => event.type === 'item-delivered' && event.key === 'alpha' ? [event.seq] : [])).toEqual([1, 2])
  expect(h.e.queue.openCount('beta')).toBe(0)
  expect(h.visible('beta')).toEqual([A])
  expect(h.stub().calls.reactionsAdd.some(call => call.name === Q)).toBe(true)
  expectOnlyOneStage(h)
})

test('stalled queued Slack add does not block envelope ack, FIFO delivery or a sibling persona', async () => {
  const h = await queuedSetup(), held = h.hold('reactionsAdd')
  await h.receive()
  expect(h.envelopeAcks).toBe(1)
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q])
  await h.receive('alpha', { ts: '1700000000.000002', text: 'successor' })
  await h.receive('beta')
  await h.deliver(); await h.deliver('beta')
  expect(h.e.queue.openCount('alpha')).toBe(0)
  expect(h.e.queue.openCount('beta')).toBe(0)
  expect(h.visible('beta')).toEqual([A])
  held.settle(); await h.e.clock.flush()
  expect(h.visible()).toEqual([A])
  expectOnlyOneStage(h)
})

test('identical stage emojis keep one reaction through delivery and remove it on reply', async () => {
  const h = await queuedSetup()
  h.launch('alpha', { queued_ack_reaction: 'same_stage', ack_reaction: 'same_stage' })
  await h.receive(); await h.deliver()
  expect(h.item().accepted.queued_ack_reaction).toBe('same_stage')
  expect(h.visible()).toEqual(['same_stage'])
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual(['same_stage'])
  expect(h.stub().calls.reactionsRemove).toEqual([])
  await h.reply()
  expect(h.visible()).toEqual([])
  expect(h.stub().calls.reactionsRemove.map(call => call.name)).toEqual(['same_stage'])
  expectOnlyOneStage(h)
})

test.each(['queued', 'delivered'] as const)('reply removes captured %s emoji on its original client after settings/client change', async stage => {
  const h = await queuedSetup()
  await h.receive()
  if (stage === 'delivered') await h.deliver()
  const name = stage === 'queued' ? Q : A
  const removedBefore = h.stub().calls.reactionsRemove.length
  h.launch('alpha', { queued_ack_reaction: 'next_queue', ack_reaction: 'next_delivery' })
  const replacement = makeStubSlack()
  h.clientOverrides.set('alpha', replacement.web)
  expect((await h.reply()).isError).toBeUndefined()
  expect(replacement.calls.postMessage).toHaveLength(1)
  expect(replacement.calls.reactionsRemove).toEqual([])
  expect(h.stub().calls.reactionsRemove.slice(removedBefore)).toEqual([{ channel: h.event.channel, timestamp: h.event.ts, name }])
  expect(h.visible()).toEqual([])
  if (stage === 'queued') await h.deliver()
  expect(replacement.calls.reactionsAdd).toEqual([])
  expect(h.stub('beta').calls.reactionsRemove).toEqual([])
})

test('delivery removes the captured queued emoji before adding the currently configured delivered emoji', async () => {
  const h = await queuedSetup()
  await h.receive()
  const queuedName = Q
  h.launch('alpha', { queued_ack_reaction: 'next_queue', ack_reaction: 'next_delivery' })
  await h.deliver()
  expect(h.order.filter(step => /^(add|remove):/.test(step))).toEqual([
    `add:alpha:${queuedName}`, `remove:alpha:${queuedName}`, 'add:alpha:next_delivery',
  ])
  expect(h.visible()).toEqual(['next_delivery'])
  expectOnlyOneStage(h)
})

test('teardown and reacceptance serialize old cleanup before the new life reaction', async () => {
  const h = await queuedSetup(), held = h.hold('reactionsAdd')
  await h.receive()
  forgetPersonaAcks('alpha')
  const newLife = createQueuedAckCallback({ reactionsInForce: h.inForce, clientFor: key => h.stub(key).web })('alpha', h.item())
  await h.e.clock.flush()
  expect(h.stub().calls.reactionsAdd).toHaveLength(1)
  held.settle(); await newLife
  expect(h.order.filter(step => /^(add|remove):/.test(step))).toEqual([
    `add:alpha:${Q}`, `remove:alpha:${Q}`, `add:alpha:${Q}`,
  ])
  expect(h.visible()).toEqual([Q])
  await h.reply()
  expect(h.visible()).toEqual([])
  expectOnlyOneStage(h)
})

test.each([
  { outcome: { kind: 'network' as const }, applied: true },
  { outcome: { kind: 'http' as const, status: 503 }, applied: false },
])('ambiguous add $outcome.kind (applied=$applied) requires removal before replacement, even after removal failure', async ({ outcome, applied }) => {
  const h = await queuedSetup(), held = h.hold('reactionsAdd')
  await h.receive()
  const args = { channel: h.event.channel, timestamp: h.event.ts, name: Q }
  // The same lost response can mean Slack changed state or did nothing.
  if (applied) h.applyReaction('alpha', 'add', args)
  held.settle(outcome); await h.e.clock.flush()
  h.stub().script.reactionsRemove.push({ kind: 'platform', error: 'not_in_channel' })
  await h.deliver()
  expect(h.stub().calls.reactionsRemove).toEqual([args])
  expect(h.stub().calls.reactionsAdd).toEqual([args])
  expect(h.visible()).toEqual(applied ? [args.name] : [])
  expect(h.e.queue.openCount('alpha')).toBe(0)
  expect((await h.reply()).isError).toBeUndefined()
  expect(h.stub().calls.reactionsRemove).toEqual([args, args])
  expect(h.visible()).toEqual([])
  expectOnlyOneStage(h)
})

test('already_reacted retains cleanup ownership; no_reaction allows the next stage', async () => {
  const h = await queuedSetup()
  const args = { channel: h.event.channel, timestamp: h.event.ts, name: Q }
  h.applyReaction('alpha', 'add', args)
  h.stub().script.reactionsAdd.push({ kind: 'platform', error: 'already_reacted' })
  await h.receive()
  expect(h.visible()).toEqual([args.name])
  // Slack lost the reaction externally before CSCB attempted replacement.
  h.applyReaction('alpha', 'remove', args)
  h.stub().script.reactionsRemove.push({ kind: 'platform', error: 'no_reaction' })
  await h.deliver()
  expect(h.stub().calls.reactionsRemove).toEqual([args])
  expect(h.visible()).toEqual([A])
  await h.reply()
  expect(h.visible()).toEqual([])
  expectOnlyOneStage(h)
})

test('multipart work stays queued until the last durable receipt', async () => {
  const h = await queuedSetup()
  const result = await h.e.queue.accept('alpha', slackInput({ channel: h.event.channel, ts: h.event.ts, key: { chat_id: h.event.channel, ts: h.event.ts } }))
  if (result.status === 'failed' || !result.item) throw new Error('store failed')
  await h.e.queue.append('alpha', { v: 1, kind: 'fixed', seq: result.seq, parts: ['first part', 'second part'] })
  h.reporting.received('alpha', result.item)
  await h.e.clock.flush()
  h.e.p().row.state = 'waiting'
  await h.e.tick(); await h.e.until(() => h.e.events.some(event => event.type === 'delivered'))
  expect(h.visible()).toEqual([Q])
  expect(h.stub().calls.reactionsRemove).toEqual([])
  await h.e.until(() => h.e.queue.openCount('alpha') === 0); await h.e.clock.flush()
  expect(h.visible()).toEqual([A])
  expect(h.e.records().filter(record => record.kind === 'delivered')).toHaveLength(2)
  expectOnlyOneStage(h)
})

test.each([false, true])('restart: retained sent work removes its actual queued emoji before recovered delivery (changed setting=%p)', async changed => {
  const h = await queuedSetup()
  await h.receive()
  h.e.failAppend('delivered')
  h.e.p().row.state = 'waiting'
  await h.e.tick(); await h.e.until(() => h.e.errors.length > 0)
  expect(h.e.records().some(record => record.kind === 'sent')).toBe(true)
  expect(h.e.records().some(record => record.kind === 'delivered')).toBe(false)
  expect(h.visible()).toEqual([Q])
  const accepted = structuredClone(h.item().accepted)
  const queuedName = Q
  if (changed) h.apply('alpha', { queued_ack_reaction: 'next_queue' })
  // Production wakes retained sent items before its final preparation.recover().
  await h.restartServer(false)
  expect(h.item().accepted).toMatchObject(JSON.parse(JSON.stringify(accepted)))
  await h.deliver()
  expect(h.e.queue.openCount('alpha')).toBe(0)
  const afterDelivery = h.visible()
  await h.reply()
  expect({ afterDelivery, afterReply: h.visible() }).toEqual({ afterDelivery: [A], afterReply: [] })
  expect(h.stub().calls.reactionsRemove).toContainEqual({ channel: h.event.channel, timestamp: h.event.ts, name: queuedName })
  expectOnlyOneStage(h)
})

test.each([false, true])('restart: startup recovery preserves one stage with a changed queued setting=%p', async changed => {
  const h = await queuedSetup()
  await h.receive()
  const accepted = structuredClone(h.item().accepted)
  if (changed) h.apply('alpha', { queued_ack_reaction: 'next_queue' })
  await h.restartServer()
  expect(h.item().accepted).toMatchObject(JSON.parse(JSON.stringify(accepted)))
  expect(h.e.keyCalls()).toEqual([])
  expectOnlyOneStage(h)
  await h.deliver()
  expect(h.visible()).toEqual([A])
  expectOnlyOneStage(h)
})

// The inherited early-reply marker is memory-only across server restarts.
// The restart cases above enforce the new one-stage contract without assuming
// durable reply-history storage (Main accepted that exception explicitly).

test('blocker: stalled queued add cannot hold remaining reply chunks, uploads or the tool result', async () => {
  const h = await queuedSetup(), held = h.hold('reactionsAdd')
  await h.receive()
  h.settings.reply_chunk_limit = 6
  h.settings.reply_chunk_mode = 'length'
  const file = join(h.e.root, 'reply.txt'); writeFileSync(file, 'attachment')
  let settled = false
  const reply = h.reply({ text: 'abcdefghijkl', files: [file] }).then(result => { settled = true; return result })
  try {
    await flushUntil(h, () => settled)
    expect(held.settled).toBe(false)
    expect(h.stub().calls.postMessage.map(call => 'text' in call ? call.text : undefined)).toEqual(['abcdef', 'ghijkl'])
    expect(h.stub().calls.filesUploadV2).toHaveLength(1)
    expect((await reply).isError).toBeUndefined()
  } finally {
    // Release even on failure, but only after checking completion while held.
    held.settle()
    await reply
  }
  await h.e.clock.flush()
  expect(h.visible()).toEqual([])
  expectOnlyOneStage(h)
})

test('blocker: reporting forget plus tracker forget restores queued feedback on same-key recovery', async () => {
  const h = await queuedSetup()
  await h.receive()
  const accepted = structuredClone(h.item().accepted)
  const receivedLogs = h.n.logs.filter(line => line.includes(MESSAGE_RECEIVED)).length
  h.reporting.forget('alpha'); forgetPersonaAcks('alpha')
  await h.e.clock.flush()
  expect(h.visible()).toEqual([])
  await h.recover()
  expect(h.item().accepted).toEqual(accepted)
  expect(h.e.keyCalls()).toEqual([])
  expect(h.n.logs.filter(line => line.includes(MESSAGE_RECEIVED))).toHaveLength(receivedLogs)
  expect(h.visible()).toEqual([Q])
  await h.recover()
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual([Q, Q])
  expectOnlyOneStage(h)
})

test('blocker: unavailable queued client is retried by recovery without duplicate received logs', async () => {
  const h = await queuedSetup()
  h.unavailableClients.add('alpha')
  await h.receive()
  expect(h.e.queue.openCount('alpha')).toBe(1)
  expect(h.stub().calls.reactionsAdd).toEqual([])
  const receivedLogs = h.n.logs.filter(line => line.includes(MESSAGE_RECEIVED)).length
  expect(receivedLogs).toBe(1)
  h.unavailableClients.delete('alpha')
  await h.recover()
  expect(h.n.logs.filter(line => line.includes(MESSAGE_RECEIVED))).toHaveLength(receivedLogs)
  expect(h.visible()).toEqual([Q])
  await h.recover()
  expect(h.stub().calls.reactionsAdd).toHaveLength(1)
  expect(h.e.keyCalls()).toEqual([])
})

test.each(['reply', 'teardown'] as const)('metadata: %s during legacy adoption cancels the old owner before any Slack add', async race => {
  const h = await queuedSetup(), gate = Promise.withResolvers<void>()
  const remember = h.e.queue.rememberQueuedReaction
  let entered = false
  h.e.queue.rememberQueuedReaction = async (...args) => {
    entered = true
    await gate.promise
    return remember(...args)
  }
  const accepted = await h.e.queue.accept('alpha', slackInput({ channel: h.event.channel, ts: h.event.ts, key: { chat_id: h.event.channel, ts: h.event.ts } }))
  if (accepted.status === 'failed' || !accepted.item) throw new Error('legacy store failed')
  const queued = createQueuedAckCallback({ queue: h.e.queue, reactionsInForce: h.inForce, clientFor: key => h.stub(key).web })
  const originalName = Q
  const oldLife = queued('alpha', accepted.item)
  let newLife: Promise<void> | undefined
  try {
    await flushUntil(h, () => entered)
    expect(h.item().accepted.queued_ack_reaction).toBeUndefined()
    expect(h.stub().calls.reactionsAdd).toEqual([])
    if (race === 'reply') {
      let settled = false
      const reply = h.reply().then(result => { settled = true; return result })
      await flushUntil(h, () => settled)
      expect((await reply).isError).toBeUndefined()
      expect(h.stub().calls.postMessage).toHaveLength(1)
    } else {
      forgetPersonaAcks('alpha')
      h.launch('alpha', { queued_ack_reaction: 'next_life_queue' })
      newLife = queued('alpha', h.item())
      await h.e.clock.flush()
    }
    expect(h.item().accepted.queued_ack_reaction).toBeUndefined()
    expect(h.stub().calls.reactionsAdd).toEqual([])
    expect(h.stub().calls.reactionsRemove).toEqual([])
  } finally {
    gate.resolve()
    await Promise.all([oldLife, newLife])
  }
  expect(h.item().accepted.queued_ack_reaction).toBe(originalName)
  expect(h.visible()).toEqual(race === 'reply' ? [] : [originalName])
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual(race === 'reply' ? [] : [originalName])
  // Old-life cleanup cannot remove the replacement owner's stage.
  expect(h.stub().calls.reactionsRemove).toEqual([])
  if (race === 'teardown') expect((await h.reply()).isError).toBeUndefined()
  await h.recover(); await h.deliver()
  expect(h.visible()).toEqual([])
  expect(h.stub().calls.reactionsAdd.map(call => call.name)).toEqual(race === 'reply' ? [] : [originalName])
  expectOnlyOneStage(h)
})

async function acceptOn(e: EngineHarness, input: AcceptedInput): Promise<number> {
  const result = await e.queue.accept('alpha', input)
  if (result.status !== 'accepted') throw new Error('fixture acceptance failed')
  return result.seq
}
async function deliverDurably(e: EngineHarness, seq: number): Promise<void> {
  await e.queue.append('alpha', { v: 1, kind: 'fixed', seq, parts: ['body'] })
  await e.queue.append('alpha', sentRecord(seq))
  await e.queue.append('alpha', deliveredRecord(seq))
}

test('both production callbacks skip a Reaction Item at its queued and final durable stages; a Slack control on the same client acknowledges', async () => {
  const { e, n } = await setup()
  const clientKeys: string[] = [], adoptions: number[] = []
  const deps = {
    queue: { rememberQueuedReaction: (key: string, seq: number, name: string) => { adoptions.push(seq); return e.queue.rememberQueuedReaction(key, seq, name) } },
    clientFor: (key: string) => { clientKeys.push(key); return n.h.stub(key).web },
  }
  const queued = createQueuedAckCallback({ ...deps, reactionsInForce: () => ({ queued_ack_reaction: 'hourglass', ack_reaction: A }) })
  const delivered = createDeliveryAckCallback({ ...deps, reactionsInForce: () => ({ queued_ack_reaction: Q, ack_reaction: 'white_check_mark' }) })
  // Reporting may call either stage with the current durable item.
  const bothStages = async (seq: number) => { await queued('alpha', e.queue.item('alpha', seq)!); await delivered('alpha', e.queue.item('alpha', seq)!) }
  const untouched = (key: string) => ({ added: n.h.stub(key).calls.reactionsAdd, removed: n.h.stub(key).calls.reactionsRemove })
  const reaction = await acceptOn(e, reactionInput())
  await bothStages(reaction)
  await deliverDurably(e, reaction)
  expect(e.queue.item('alpha', reaction)!.delivered).toBe(true)
  await bothStages(reaction)
  expect({ clientKeys, adoptions }).toEqual({ clientKeys: [], adoptions: [] })
  for (const key of ['alpha', 'beta']) expect(untouched(key)).toEqual({ added: [], removed: [] })
  expect(e.queue.item('alpha', reaction)!.accepted.queued_ack_reaction).toBeUndefined()
  expect(consumeAck('alpha', 'C0TEST001', '1700000000.000002')).toBe(false)

  // The same settings and own client acknowledge the reacted-to Slack message.
  const target = { channel: 'C0TEST001', timestamp: '1700000000.000001' }
  const slack = await acceptOn(e, slackInput())
  await bothStages(slack)
  expect(untouched('alpha')).toEqual({ added: [{ ...target, name: 'hourglass' }], removed: [] })
  await deliverDurably(e, slack)
  await bothStages(slack)
  expect(untouched('alpha')).toEqual({ added: [{ ...target, name: 'hourglass' }, { ...target, name: 'white_check_mark' }], removed: [{ ...target, name: 'hourglass' }] })
  expect({ clientKeys, adoptions }).toEqual({ clientKeys: ['alpha', 'alpha'], adoptions: [slack] })
  expect(untouched('beta')).toEqual({ added: [], removed: [] })
  expect(consumeAck('alpha', target.channel, target.timestamp)).toBe(true)
})

test('rememberQueuedReaction gives a Reaction Item no queued-ack metadata and leaves its journal unchanged', async () => {
  const { e } = await setup()
  const reaction = await acceptOn(e, reactionInput())
  const slack = await acceptOn(e, slackInput())
  const journal = readFileSync(queuePath(e.root), 'utf8'), item = e.queue.item('alpha', reaction)
  const record = e.records().find(r => r.kind === 'accepted' && r.seq === reaction)
  expect(await e.queue.rememberQueuedReaction('alpha', reaction, 'hourglass')).toBeUndefined()
  expect(readFileSync(queuePath(e.root), 'utf8')).toBe(journal)
  expect(e.queue.item('alpha', reaction)).toEqual(item!)
  expect(item!.accepted.queued_ack_reaction).toBeUndefined()
  // The Slack control's rewrite still leaves the reaction record as it was.
  expect(await e.queue.rememberQueuedReaction('alpha', slack, 'hourglass')).toBe('hourglass')
  expect(e.queue.item('alpha', slack)!.accepted.queued_ack_reaction).toBe('hourglass')
  expect(e.records().find(r => r.kind === 'accepted' && r.seq === reaction)).toEqual(record!)
  expect(e.queue.item('alpha', reaction)).toEqual(item!)
})

// Per-persona Reactions In Force through intake, both stages and the reply.

const DM_TS = '1700000000.000002'
const DM_OF: Record<string, string> = { alpha: 'D0ALPHA01', beta: 'D0BETA001' }
/** Persona `key`'s `reactions.*` calls on one message, in call order, as `add:<name>` / `remove:<name>`. */
function trail(h: QueuedAckHarness, key = 'alpha', channel = h.event.channel as string, ts = h.event.ts as string) {
  return h.trail.filter(call => call.key === key && call.channel === channel && call.ts === ts).map(call => `${call.method}:${call.name}`)
}
const stagesOf = (queued: string, delivered: string) => [`add:${queued}`, `remove:${queued}`, `add:${delivered}`, `remove:${delivered}`]
function diagnostics(h: QueuedAckHarness, key: string, kind: typeof MESSAGE_RECEIVED | typeof MESSAGE_DELIVERED) {
  return h.n.logs.filter(line => line.includes(kind) && line.includes(h.n.ref(key)))
}
async function legacyRecord(h: QueuedAckHarness, overrides: Parameters<typeof slackInput>[0] = {}) {
  const result = await h.e.queue.accept('alpha', slackInput({ channel: h.event.channel as string, ts: h.event.ts as string, key: { chat_id: h.event.channel as string, ts: h.event.ts as string }, ...overrides }))
  if (result.status === 'failed' || !result.item) throw new Error('legacy store failed')
  await h.e.queue.append('alpha', { v: 1, kind: 'fixed', seq: result.seq, parts: ['legacy body'] })
  return result.item
}

test.each([
  { alpha: 'both reactions Off', applied: { queued_ack_reaction: false, ack_reaction: false } as const, expected: [] as string[] },
  { alpha: 'its own reactions', applied: { queued_ack_reaction: 'eyes', ack_reaction: 'white_check_mark' }, expected: stagesOf('eyes', 'white_check_mark') },
])('one message to two personas, alpha with $alpha and beta inheriting the top level: each persona token sees only its own reactions, in a channel and a DM', async ({ applied, expected }) => {
  const h = await queuedSetup({ dm: true, applied: { alpha: applied } })
  await h.receiveAll(['alpha', 'beta'])
  for (const key of ['alpha', 'beta']) await h.receive(key, { channel: DM_OF[key], channel_type: 'im', ts: DM_TS })
  for (const key of ['alpha', 'beta']) await h.deliver(key)
  for (const key of ['alpha', 'beta']) {
    expect((await h.reply({}, key)).isError).toBeUndefined()
    expect((await h.reply({ chat_id: DM_OF[key], message_id: DM_TS }, key)).isError).toBeUndefined()
  }
  for (const [key, stages] of [['alpha', expected], ['beta', stagesOf(Q, A)]] as const) {
    expect({ key, channel: trail(h, key), dm: trail(h, key, DM_OF[key], DM_TS) }).toEqual({ key, channel: stages, dm: stages })
    expect(h.trail.filter(call => call.key === key)).toHaveLength(stages.length * 2)
    expect(h.e.records(key).filter(record => record.kind === 'delivered')).toHaveLength(2)
    expect(h.e.queue.openCount(key)).toBe(0)
    expect(diagnostics(h, key, MESSAGE_RECEIVED)).toHaveLength(2)
    expect(diagnostics(h, key, MESSAGE_DELIVERED)).toHaveLength(2)
    expect(h.stub(key).calls.postMessage).toHaveLength(2)
  }
  expect([h.visible('alpha'), h.visible('beta'), h.visible('alpha', DM_TS, DM_OF.alpha), h.visible('beta', DM_TS, DM_OF.beta)]).toEqual([[], [], [], []])
  expectOnlyOneStage(h)
})

test('only ack_reaction Off: the Queued Reaction stays through delivery with no Slack call, and the first reply removes it', async () => {
  const h = await queuedSetup({ applied: { alpha: { ack_reaction: false } } })
  await h.receive()
  expect(trail(h)).toEqual([`add:${Q}`])
  await h.deliver()
  expect(h.e.records().filter(record => record.kind === 'delivered')).toHaveLength(1)
  expect(trail(h)).toEqual([`add:${Q}`])
  expect(h.visible()).toEqual([Q])
  expect((await h.reply()).isError).toBeUndefined()
  expect(trail(h)).toEqual([`add:${Q}`, `remove:${Q}`])
  expect(h.visible()).toEqual([])
  await h.reply()
  expect(trail(h)).toEqual([`add:${Q}`, `remove:${Q}`])
})

test('only ack_reaction Off across a restart: delivery takes ownership of the recorded Queued Reaction, which the first reply removes', async () => {
  const h = await queuedSetup({ applied: { alpha: { ack_reaction: false } } })
  await h.receive()
  h.e.failAppend('delivered')
  h.e.p().row.state = 'waiting'
  await h.e.tick(); await h.e.until(() => h.e.errors.length > 0)
  // Production wakes retained sent items before its final preparation.recover().
  await h.restartServer(false)
  // Replay has no in-memory acknowledgement. The final receipt restores the queued stage.
  await h.deliver()
  expect(h.e.queue.openCount('alpha')).toBe(0)
  expect(trail(h)).toEqual([`add:${Q}`, `add:${Q}`])
  expect(h.visible()).toEqual([Q])
  expect((await h.reply()).isError).toBeUndefined()
  expect(trail(h)).toEqual([`add:${Q}`, `add:${Q}`, `remove:${Q}`])
  expect(h.visible()).toEqual([])
})

test('only ack_reaction Off: a reply after a restart but before delivery has the delivery remove the recorded Queued Reaction', async () => {
  const h = await queuedSetup({ applied: { alpha: { ack_reaction: false } } })
  await h.receive()
  h.e.failAppend('delivered')
  h.e.p().row.state = 'waiting'
  await h.e.tick(); await h.e.until(() => h.e.errors.length > 0)
  await h.restartServer(false)
  expect((await h.reply()).isError).toBeUndefined()
  expect(trail(h)).toEqual([`add:${Q}`])
  await h.deliver()
  expect(trail(h)).toEqual([`add:${Q}`, `remove:${Q}`])
  expect(h.visible()).toEqual([])
})

test('only queued_ack_reaction Off: no queued add; the Delivered Reaction at delivery, removed by the first reply', async () => {
  const h = await queuedSetup({ applied: { alpha: { queued_ack_reaction: false } } })
  await h.receive()
  expect(trail(h)).toEqual([])
  await h.deliver()
  expect(trail(h)).toEqual([`add:${A}`])
  expect((await h.reply()).isError).toBeUndefined()
  expect(trail(h)).toEqual([`add:${A}`, `remove:${A}`])
  expect(h.visible()).toEqual([])
})

test.each(['first runs', 'is retried'] as const)('Delivered Reaction Off: a queued stage that %s after the final receipt adds the recorded Queued Reaction until the first reply; one after the reply adds nothing', async run => {
  const h = await queuedSetup({ applied: { alpha: { ack_reaction: false } } })
  if (run === 'first runs') h.unavailableClients.add('alpha')
  else h.stub().script.reactionsAdd.push({ kind: 'platform', error: 'invalid_name' })
  await h.receive()
  const before = run === 'first runs' ? [] : [`add:${Q}`]
  expect(trail(h)).toEqual(before)
  expect(h.visible()).toEqual([])
  await h.deliver()
  h.unavailableClients.delete('alpha')
  expect(h.item().delivered).toBe(true)
  // A failed add retries at the receipt. A missing client still waits for restoration.
  expect(trail(h)).toEqual(run === 'first runs' ? [] : [...before, `add:${Q}`])
  await h.queuedStage('alpha', h.item())
  expect(trail(h)).toEqual([...before, `add:${Q}`])
  expect(h.visible()).toEqual([Q])
  expect((await h.reply()).isError).toBeUndefined()
  expect(trail(h)).toEqual([...before, `add:${Q}`, `remove:${Q}`])
  expect(h.visible()).toEqual([])
  await h.queuedStage('alpha', h.item())
  expect(trail(h)).toEqual([...before, `add:${Q}`, `remove:${Q}`])
})

test.each(['added', 'being added'] as const)('a Delivered Reaction %s blocks a late queued stage, from a current or a stale item', async state => {
  const h = await queuedSetup()
  h.stub().script.reactionsAdd.push({ kind: 'platform', error: 'invalid_name' })
  await h.receive()
  const stale = structuredClone(h.item())
  const held = state === 'being added' ? h.hold('reactionsAdd') : undefined
  await h.deliver()
  const atDelivery = trail(h)
  expect(atDelivery.at(-1)).toBe(`add:${A}`)
  // A queued call for a message whose Delivered Reaction is being added waits on that add.
  const late = Promise.all([h.queuedStage('alpha', h.item()), h.queuedStage('alpha', stale)])
  await h.e.clock.flush()
  held?.settle()
  await late; await h.e.clock.flush()
  expect(trail(h)).toEqual(atDelivery)
  expect(trail(h).filter(call => call === `add:${Q}`)).toHaveLength(1)
  expect(h.visible()).toEqual([A])
  await h.reply()
  expect(trail(h)).toEqual([...atDelivery, `remove:${A}`])
})

test('after teardown a late queued stage for a delivered message adds nothing', async () => {
  const h = await queuedSetup()
  await h.receive(); await h.deliver()
  forgetPersonaAcks('alpha'); await h.e.clock.flush()
  const atTeardown = trail(h)
  expect(atTeardown.at(-1)).toBe(`remove:${A}`)
  await h.queuedStage('alpha', h.item())
  expect(trail(h)).toEqual(atTeardown)
  expect(h.visible()).toEqual([])
})

test('an Off record gets no Queued Reaction at intake, on reconcile, on recovery or after a restart, even with an emoji in force again', async () => {
  const h = await queuedSetup({ applied: { alpha: { queued_ack_reaction: false } } })
  await h.receive()
  expect(trail(h)).toEqual([])
  h.launch('alpha', { queued_ack_reaction: 'eyes' })
  h.reporting.reconcileQueued('alpha'); await h.e.clock.flush()
  await h.recover()
  expect(trail(h)).toEqual([])
  // Without the queue's adoption guard the stage alone must still skip it.
  await createQueuedAckCallback({ reactionsInForce: () => ({ queued_ack_reaction: 'eyes', ack_reaction: A }), clientFor: key => h.stub(key).web })('alpha', h.item())
  expect(trail(h)).toEqual([])
  h.apply('alpha', { queued_ack_reaction: 'eyes' })
  await h.restartServer()
  expect(h.inForce().queued_ack_reaction).toBe('eyes')
  expect(trail(h)).toEqual([])
  await h.deliver()
  expect(trail(h)).toEqual([`add:${A}`])
  await h.reply()
  expect(trail(h)).toEqual([`add:${A}`, `remove:${A}`])
})

test('a record with both the Off field and a name gets that name, which delivery swaps and the reply removes', async () => {
  const h = await queuedSetup({ applied: { alpha: { queued_ack_reaction: false } } })
  const item = await legacyRecord(h, { queued_ack_reaction: 'eyes', queued_ack_reaction_off: true })
  h.reporting.received('alpha', item); await h.e.clock.flush()
  expect(trail(h)).toEqual([`add:eyes`])
  await h.deliver()
  await h.reply()
  expect(trail(h)).toEqual(stagesOf('eyes', A))
  expect(h.visible()).toEqual([])
})

test.each([
  { inForce: 'eyes' as const, queued: ['add:eyes'] as string[] },
  { inForce: false as const, queued: [] as string[] },
])('an unannotated older record adopts the persona\'s current Queued Reaction In Force ($inForce); delivery swaps exactly what it added', async ({ inForce, queued }) => {
  const h = await queuedSetup({ applied: { alpha: { queued_ack_reaction: inForce } } })
  let adoptions = 0
  const remember = h.e.queue.rememberQueuedReaction
  h.e.queue.rememberQueuedReaction = (...args) => { adoptions++; return remember(...args) }
  const item = await legacyRecord(h)
  h.reporting.received('alpha', item); await h.e.clock.flush()
  expect(trail(h)).toEqual(queued)
  expect(adoptions).toBe(inForce ? 1 : 0)
  await h.deliver()
  expect(trail(h)).toEqual(inForce ? ['add:eyes', 'remove:eyes', `add:${A}`] : [`add:${A}`])
  await h.reply()
  expect(trail(h).at(-1)).toBe(`remove:${A}`)
  expect(h.visible()).toEqual([])
})

test.each([
  { change: 'relaunch', next: 'next_delivery' as const, stages: stagesOf(Q, 'next_delivery') },
  { change: 'relaunch', next: false as const, stages: [`add:${Q}`, `remove:${Q}`] as string[] },
  { change: 'confirmed apply', next: 'next_delivery' as const, stages: stagesOf(Q, A) },
])('a message queued under one Delivered Reaction, then a $change with $next: delivery uses the record in force', async ({ change, next, stages }) => {
  const h = await queuedSetup()
  await h.receive()
  if (change === 'relaunch') h.launch('alpha', { ack_reaction: next })
  else h.apply('alpha', { ack_reaction: next })
  await h.deliver()
  expect(trail(h)).toEqual(stages.slice(0, -1))
  expect(h.visible()).toEqual([stages.at(-1)!.slice('remove:'.length)])
  expect((await h.reply()).isError).toBeUndefined()
  expect(trail(h)).toEqual(stages)
  expect(h.visible()).toEqual([])
})

/** One run of a Slack message and a DM to alpha across a restart, delivered, optionally replied to, then observed by the reply reminders. */
async function bothOffRun(applied: Reactions, replied: boolean) {
  const h = await makeQueuedAckHarness({ dm: true, reminders: true, applied: { alpha: applied } })
  try {
    await h.receive()
    await h.receive('alpha', { channel: DM_OF.alpha, channel_type: 'im', ts: DM_TS })
    await h.restartServer()
    await h.deliver()
    const seqs = [h.item().accepted.seq, h.item('alpha', DM_TS).accepted.seq]
    const observedAtDelivery = h.replyReminderItems().map(record => [record.seq, record.state])
    const replies = replied ? [await h.reply(), await h.reply({ chat_id: DM_OF.alpha, message_id: DM_TS })] : []
    await h.observeRow('alpha', 'working'); await h.observeRow('alpha', 'waiting')
    const reminders = h.reminded.map(({ key, item }) => [key, item.accepted.reminder_for, item.accepted.text])
    await h.deliver()
    return {
      seqs, trail: h.trail.filter(call => call.key === 'alpha').map(call => `${call.method}:${call.name}`),
      facts: {
        observedAtDelivery, reminders, replies: replies.map(result => result.isError),
        delivered: h.e.events.flatMap(event => event.type === 'item-delivered' && event.key === 'alpha' ? [event.seq] : []),
        typed: h.e.textCalls().map(call => call.params.text), posts: h.stub().calls.postMessage.length,
        // The raw-event archive line carries a wall-clock event_ts.
        logs: h.n.logs.filter(line => !line.startsWith('[slack] RAW ')),
      },
    }
  } finally {
    await h.cleanup()
    _resetAckTracker()
  }
}
test.each([false, true])('both reactions Off: delivery, both diagnostics, restart recovery, the reply and the reply reminder are exactly as with reactions on (replied=%p)', async replied => {
  const on = await bothOffRun({}, replied)
  const off = await bothOffRun({ queued_ack_reaction: false, ack_reaction: false }, replied)
  expect(off.trail).toEqual([])
  expect(on.trail).toContain(`add:${A}`)
  expect(off.facts).toEqual(on.facts)
  const [message, dm] = on.seqs
  expect(on.facts.observedAtDelivery).toEqual([[message, 'observed'], [dm, 'observed']])
  expect(on.facts.reminders).toEqual(replied ? [] : [['alpha', message, REPLY_REMINDER_TEXT], ['alpha', dm, REPLY_REMINDER_TEXT]])
  expect(on.facts.typed.filter(text => text?.includes(REPLY_REMINDER_TEXT))).toHaveLength(replied ? 0 : 2)
  expect(on.facts.replies).toEqual(replied ? [undefined, undefined] : [])
  expect(on.facts.posts).toBe(replied ? 2 : 0)
  // Received: each message at intake and again at the restart's replay; delivered: each once; plus each reminder once when unreplied.
  const reminderLines = replied ? 0 : 2
  expect(on.facts.logs.filter(line => line.includes(MESSAGE_RECEIVED))).toHaveLength(4 + reminderLines)
  expect(on.facts.logs.filter(line => line.includes(MESSAGE_DELIVERED))).toHaveLength(2 + reminderLines)
})

/** The harness event's channel and ts, with `name`: the original target of every ack reaction call. */
const target = (h: QueuedAckHarness, name: string) => ({ channel: h.event.channel as string, timestamp: h.event.ts as string, name })
/** `key`'s message-received lines. */
const receivedLines = (h: QueuedAckHarness, key = 'alpha') => h.n.logs.filter(line => line.includes(MESSAGE_RECEIVED) && line.includes(h.n.ref(key)))
/** The stage calls reporting made for `key`'s item `seq`, in order. */
const reportsFor = (h: QueuedAckHarness, seq: number, key = 'alpha'): Array<Record<string, unknown>> =>
  h.reports.filter(report => report.key === key && report.seq === seq).map(({ stage, finalReceipt }) => finalReceipt === undefined ? { stage } : { stage, finalReceipt })
/** A queued stage report at acceptance, recovery or reconcile; the final receipt's queued report, then its delivered stage. */
const QUEUED = { stage: 'queued', finalReceipt: false }, RECEIPT = [{ stage: 'queued', finalReceipt: true }, { stage: 'delivered' }]

// SR-3.2–SR-3.5: each persona's own Reactions In Force for one message fanned out to both, on each persona's own client.
test("one message fanned out to two personas gets each persona's own stages on its own client; each reply clears only its own", async () => {
  const h = await queuedSetup()
  h.launch('alpha', { queued_ack_reaction: 'alpha_queue', ack_reaction: 'alpha_done' })
  h.launch('beta', { queued_ack_reaction: false, ack_reaction: 'beta_done' })
  await h.routing.receive(h.event, async () => {}, ['alpha', 'beta']); await h.e.clock.flush()
  expect(h.item('alpha').accepted.queued_ack_reaction).toBe('alpha_queue')
  expect(h.item('beta').accepted).toMatchObject({ queued_ack_reaction_off: true })
  expect(h.item('beta').accepted.queued_ack_reaction).toBeUndefined()
  expect([h.visible('alpha'), h.visible('beta')]).toEqual([['alpha_queue'], []])
  await h.deliver('alpha'); await h.deliver('beta')
  expect([h.visible('alpha'), h.visible('beta')]).toEqual([['alpha_done'], ['beta_done']])
  expect((await h.reply({}, 'beta')).isError).toBeUndefined()
  expect([h.visible('alpha'), h.visible('beta')]).toEqual([['alpha_done'], []])
  expect((await h.reply()).isError).toBeUndefined()
  expect(h.visible('alpha')).toEqual([])
  expect(h.order.filter(step => /^(add|remove):/.test(step))).toEqual([
    'add:alpha:alpha_queue', 'remove:alpha:alpha_queue', 'add:alpha:alpha_done', 'add:beta:beta_done', 'remove:beta:beta_done', 'remove:alpha:alpha_done'])
  expect([h.stub().calls.reactionsAdd, h.stub().calls.reactionsRemove]).toEqual([[target(h, 'alpha_queue'), target(h, 'alpha_done')], [target(h, 'alpha_queue'), target(h, 'alpha_done')]])
  expect([h.stub('beta').calls.reactionsAdd, h.stub('beta').calls.reactionsRemove]).toEqual([[target(h, 'beta_done')], [target(h, 'beta_done')]])
  expectOnlyOneStage(h)
})

// SR-3.4–SR-3.6: with the Delivered Reaction Off, the final receipt makes no Slack call and needs no client. The Queued Reaction
// stays until the first successful correlated answer removes it on its original client, or keeps it as a react's own emoji.
const DELIVERED_OFF_ANSWERS = [
  { answer: 'a text reply', clientAtReceipt: true },
  { answer: 'a file-only reply', clientAtReceipt: false },
  { answer: 'a react with another emoji', clientAtReceipt: true },
  { answer: "a react with the Queued Reaction's own emoji", clientAtReceipt: false },
]
test.each(DELIVERED_OFF_ANSWERS)('with the Delivered Reaction Off, $answer is what clears the Queued Reaction (a client at the receipt: $clientAtReceipt)', async ({ answer, clientAtReceipt }) => {
  const h = await queuedSetup(), name = Q
  h.launch('alpha', { ack_reaction: false })
  await h.receive()
  const seq = h.item().accepted.seq
  if (!clientAtReceipt) h.unavailableClients.add('alpha')
  await h.deliver()
  expect(h.e.records().filter(record => record.kind === 'delivered').map(record => record.seq)).toEqual([seq])
  expect(reportsFor(h, seq)).toEqual([QUEUED, ...RECEIPT])
  expect([h.stub().calls.reactionsAdd, h.stub().calls.reactionsRemove, h.visible()]).toEqual([[target(h, name)], [], [name]])
  // A later change to alpha's reactions: cleanup keeps the name captured at the add.
  h.launch('alpha', { queued_ack_reaction: 'next_queue', ack_reaction: 'next_delivery' })
  const react = answer.startsWith('a react'), kept = answer === "a react with the Queued Reaction's own emoji"
  if (kept) h.stub().script.reactionsAdd.push({ kind: 'platform', error: 'already_reacted' })
  const file = join(h.e.root, 'reply.txt'); writeFileSync(file, 'attachment')
  const result = !react ? await h.reply(answer === 'a file-only reply' ? { text: '', files: [file] } : {}) : await h.react(kept ? { emoji: name } : {})
  expect(result.isError).toBeUndefined()
  await h.e.clock.flush()
  const shown = react ? [kept ? name : 'thumbsup'] : []
  expect(h.visible()).toEqual(shown)
  expect(h.stub().calls.reactionsRemove).toEqual(kept ? [] : [target(h, name)])
  if (answer === 'a file-only reply') expect([h.stub().calls.postMessage, h.stub().calls.filesUploadV2.length]).toEqual([[], 1])
  // A connection up, a repeated final report and Slack's redelivery add nothing back.
  h.unavailableClients.delete('alpha'); await h.up('alpha')
  h.reporting.engineEvent(h.e.events.find(event => event.type === 'item-delivered')!); await h.receive()
  expect(h.visible()).toEqual(shown)
  expect(h.stub().calls.reactionsAdd).toEqual([target(h, name), ...(react ? [target(h, kept ? name : 'thumbsup')] : [])])
  expect(receivedLines(h)).toHaveLength(1)
  expect(h.stub('beta').callLog).toEqual([])
  expectOnlyOneStage(h, shown[0])
})

// SR-3.8: with the Delivered Reaction Off, an item closed only by delivery still gets the Queued Reaction stored at its acceptance:
// first reported with its final receipt, or retried by the production connection-up listener after a failed or client-less add.
// Reporting only forwards (no AD call, journal write or timer), and the sibling persona's work goes on while the late add waits.
const LATE_QUEUED = [
  { path: 'first reported with its final receipt after a restart', answer: 'reply' },
  { path: 'client-less at acceptance and at its receipt, then added at connection up', answer: 'reply' },
  { path: 'refused at acceptance and at its receipt, then added at connection up', answer: 'react' },
]
test.each(LATE_QUEUED)('Delivered Off: an item $path shows its original Queued Reaction until its first $answer', async ({ path, answer }) => {
  const h = await queuedSetup(), name = Q
  const restart = path.startsWith('first'), refused = { kind: 'platform', error: 'internal_error' } as const
  h.launch('alpha', { ack_reaction: false })
  if (path.startsWith('client-less')) h.unavailableClients.add('alpha')
  if (path.startsWith('refused')) h.stub().script.reactionsAdd.push(refused, refused)
  await h.receive()
  const seq = h.item().accepted.seq
  // Changed after acceptance: the late add still uses the stored name.
  h.launch('alpha', { queued_ack_reaction: 'next_queue' })
  let held: DeferredWebApiCall
  if (restart) {
    // Sent but not durably delivered; the restarted server delivers it before any recovery report.
    h.e.failAppend('delivered'); h.e.p().row.state = 'waiting'
    await h.e.tick(); await h.e.until(() => h.e.errors.length > 0)
    held = h.hold('reactionsAdd')
    await h.restartServer(false); await h.deliver()
  } else {
    await h.deliver()
    h.unavailableClients.delete('alpha')
    // No timer retries the add, however long the item stays delivered.
    await h.e.advance(60_000)
    expect(h.stub().calls.reactionsAdd).toEqual(path.startsWith('refused') ? [target(h, name), target(h, name)] : [])
    held = h.hold('reactionsAdd')
    const before = { ad: h.e.calls.length, journal: readFileSync(queuePath(h.e.root)), timers: h.e.clock.pendingCount() }
    await h.up('alpha')
    expect({ ad: h.e.calls.length, journal: readFileSync(queuePath(h.e.root)), timers: h.e.clock.pendingCount() }).toEqual(before)
  }
  const journal = readFileSync(queuePath(h.e.root))
  // Reported at acceptance, then with the final receipt before its delivered stage, then (after a failed add) at the up.
  expect(reportsFor(h, seq)).toEqual(restart ? [QUEUED, ...RECEIPT] : [QUEUED, ...RECEIPT, QUEUED])
  await flushUntil(h, () => h.stub().calls.reactionsAdd.length === (restart ? 2 : path.startsWith('refused') ? 3 : 1))
  expect(h.stub().calls.reactionsAdd.at(-1)).toEqual(target(h, name))
  // While alpha's late add waits on Slack, beta's intake and delivery go on, on beta's own client.
  expect(held.settled).toBe(false)
  expect(h.stub('beta').callLog).toEqual([])
  await h.receive('beta'); await h.deliver('beta')
  expect([h.stub('beta').calls.reactionsAdd, h.visible('beta')]).toEqual([[target(h, Q), target(h, A)], [A]])
  // Slack still shows the previous life's add after the restart.
  held.settle(restart ? { kind: 'platform', error: 'already_reacted' } : undefined); await h.e.clock.flush()
  expect(h.visible()).toEqual([name])
  expect((answer === 'reply' ? await h.reply() : await h.react()).isError).toBeUndefined(); await h.e.clock.flush()
  expect(h.visible()).toEqual(answer === 'react' ? ['thumbsup'] : [])
  expect(h.stub().calls.reactionsRemove).toEqual([target(h, name)])
  expect(h.stub().calls.reactionsAdd.filter(add => add.name !== name)).toEqual(answer === 'react' ? [target(h, 'thumbsup')] : [])
  // One received line per server life, none from the late paths; alpha's journal is untouched by them.
  expect(receivedLines(h)).toHaveLength(restart ? 2 : 1)
  expect(readFileSync(queuePath(h.e.root))).toEqual(journal)
  expectOnlyOneStage(h, 'thumbsup')
})

// SR-3.8 controls. alpha's add at acceptance finds no client, so only a late add could show its Queued Reaction: none follows an
// answer, closure other than by delivery alone, or a named Delivered Reaction added or being added, even after a change to Off.
const LATE_QUEUED_CONTROLS = [
  'a reply answered the message before its receipt', 'a react claimed the message before its receipt', 'the item was abandoned',
  'the item is still held', "the item's hold was withdrawn",
  'its named Delivered Reaction was added, then the Delivered Reaction turned Off', 'its named Delivered Reaction is still being added',
]
test.each(LATE_QUEUED_CONTROLS)('no late Queued Reaction at connection up when %s', async control => {
  const h = await queuedSetup(), name = Q, ack = A
  const named = control.startsWith('its named'), heldItem = control.includes('held') || control.includes('hold')
  if (!named) h.launch('alpha', { ack_reaction: false })
  h.unavailableClients.add('alpha')
  let seq: number, adding: DeferredWebApiCall | undefined
  if (heldItem) {
    const channel = h.event.channel as string, ts = h.event.ts as string
    const input = heldSlackInput(memoryHold(h.e.clock.now()), { channel, ts, key: { chat_id: channel, ts }, queued_ack_reaction: name })
    const stored = await h.e.queue.acceptDecided('alpha', input.key!, () => ({ store: input }), { channel, root: input.hold!.thread_ts })
    if (stored.status !== 'accepted' || !stored.item) throw new Error('held store failed')
    seq = stored.item.accepted.seq
    h.reporting.holdStored('alpha')
    if (control === "the item's hold was withdrawn") await h.e.queue.resolveHolds('alpha', [{ seq, outcome: 'withdrawn', at: h.e.clock.now() }])
  } else {
    await h.receive(); seq = h.item().accepted.seq
    if (control.startsWith('a reply')) expect((await h.reply()).isError).toBeUndefined()
    if (control.startsWith('a react')) expect((await h.react()).isError).toBeUndefined()
    if (control === 'the item was abandoned') { expect(await h.e.engine.abandonHead('alpha', seq)).toBe('abandoned'); await h.e.clock.flush() }
    else {
      if (named) h.unavailableClients.delete('alpha')
      if (control.endsWith('still being added')) adding = h.hold('reactionsAdd')
      await h.deliver()
      expect(h.e.records().filter(record => record.kind === 'delivered').map(record => record.seq)).toEqual([seq])
      if (control.endsWith('turned Off')) h.launch('alpha', { ack_reaction: false })
    }
  }
  h.unavailableClients.delete('alpha')
  const ad = h.e.calls.length
  await h.up('alpha')
  expect(h.e.calls).toHaveLength(ad)
  if (adding) { expect(adding.settled).toBe(false); adding.settle(); await h.e.clock.flush() }
  // Reporting forwards only items closed by delivery alone; the tracker declines the answered and named ones.
  expect(reportsFor(h, seq)).toEqual(heldItem ? [] : control === 'the item was abandoned' ? [QUEUED] : [QUEUED, ...RECEIPT, QUEUED])
  expect(h.stub().calls.reactionsAdd.filter(add => add.name === name)).toEqual([])
  expect(h.stub().calls.reactionsAdd).toEqual(named ? [target(h, ack)] : control.startsWith('a react') ? [target(h, 'thumbsup')] : [])
  expect(h.visible()).toEqual(named ? [ack] : control.startsWith('a react') ? ['thumbsup'] : [])
  expect(receivedLines(h)).toHaveLength(heldItem ? 0 : 1)
  expect(h.stub('beta').callLog).toEqual([])
})

// SR-3.7: with both reactions Off, delivery and its logs, the reply reminder (driven by AD-stub row observations, never by a
// reaction), reply-call recording and chunking (by the chunk-only ReplySettings) and an abandoned message's notice are unchanged.
test('with both reactions Off, a message is delivered and logged, its reminder nudges, a reply call is recorded and chunked, and an abandoned message gets its notice, with no reaction call', async () => {
  const { h, monitor, prepared, errors, row, nudges, reminderStates } = await reminderSetup(true)
  h.launch('alpha', { queued_ack_reaction: false, ack_reaction: false })
  await h.receive(); await h.deliver()
  const item = h.item(), seq = item.accepted.seq, identity = deliveryIdentity(item.accepted)
  expect(item.accepted).toMatchObject({ queued_ack_reaction_off: true })
  expect(h.e.records().filter(record => record.kind === 'delivered').map(record => record.seq)).toEqual([seq])
  const delivered = h.e.events.find(event => event.type === 'item-delivered')!
  expect(h.n.logs.filter(line => line.includes(MESSAGE_RECEIVED) || line.includes(MESSAGE_DELIVERED))).toEqual([
    buildDeliveryDiagnostic(MESSAGE_RECEIVED, h.n.ref(), identity), buildDeliveryDiagnostic(MESSAGE_DELIVERED, h.n.ref(), identity, `at=${delivered.at} wait_ms=${delivered.waitMs}`)])
  expect((h.e.realQueue as ReplyReminderQueue).replyReminderItems('alpha').map(record => record.seq)).toEqual([seq])
  await monitor.observe('alpha', row('working')); await monitor.observe('alpha', row('waiting'))
  expect(errors).toEqual([])
  expect(nudges().map(nudge => [nudge.accepted.reminder_for, nudge.accepted.sender, nudge.fixed !== undefined])).toEqual([[seq, 'reply-reminder', true]])
  expect(prepared).toEqual([nudges()[0]!.accepted.seq])
  expect(reminderStates(seq).at(-1)).toBe('nudged')
  h.settings.reply_chunk_limit = 6
  h.settings.reply_chunk_mode = 'length'
  expect((await h.reply({ text: 'abcdefghijkl' })).isError).toBeUndefined()
  expect(h.order.filter(step => step.startsWith('reply-call'))).toEqual(['reply-call:alpha', 'reply-call-recorded:alpha'])
  expect(h.stub().calls.postMessage.map(call => 'text' in call ? call.text : undefined)).toEqual(['abcdef', 'ghijkl'])
  // The nudge reaches the agent; a later message abandoned by the operator, while the agent works, still gets its notice where it was sent.
  await h.deliver()
  h.e.p().row.state = 'working'
  await h.receive('alpha', { ts: '1700000000.000002', text: 'later message' })
  expect(await h.e.engine.abandonHead('alpha', h.item('alpha', '1700000000.000002').accepted.seq)).toBe('abandoned'); await h.e.clock.flush()
  expect(h.n.h.posts('alpha').filter(post => post.text?.includes('*Message not delivered*')).map(post => post.channel)).toEqual([h.event.channel])
  expect(h.n.logs.filter(line => line.startsWith('[slack] message-abandoned:'))).toHaveLength(1)
  for (const key of ['alpha', 'beta']) expect(h.stub(key).callLog.filter(call => call.method.startsWith('reactions.'))).toEqual([])
  expect(h.snapshots).toEqual([])
  assertNoLeak({ errors, journal: writtenFile(queuePath(h.e.root)) })
})
