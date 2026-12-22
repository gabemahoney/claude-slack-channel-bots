/** real intake/queue/engine/reporting/reply/react, in-process Slack and AD. Each
 * persona's reactions come from its Reactions In Force, as `src/server.ts`
 * wires them: recorded at (re)start from the applied configuration and
 * replaced by `launch`; `apply` changes only the applied value. */
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { GetResult } from 'agent-director'
import { _resetAckTracker, createQueuedAckCallback, createDeliveryAckCallback, consumeAck } from '../../src/ack-tracker.ts'
import { DEFAULT_REPLY_CHUNK_LIMIT, DEFAULT_REPLY_CHUNK_MODE, type ReplySettings } from '../../src/config.ts'
import { createDeliveryReporting, createQueuedRestorationListener, type DeliveryReportingDeps } from '../../src/delivery-notices.ts'
import { createOriginalConversationPoster } from '../../src/notice-correction.ts'
import { createDeliveryPreparation } from '../../src/delivery-intake.ts'
import type { QueueItem, ReplyReminderQueue } from '../../src/delivery-queue.ts'
import { createPersonaEventRouter } from '../../src/persona-event-router.ts'
import { createPersonaRouting } from '../../src/persona-routing.ts'
import { _resetReactionsInForce, reactionsInForceOf, recordReactionsInForce, type ReactionsInForce } from '../../src/persona-reactions.ts'
import { createSessionServer, registerSession, unregisterSession, type SessionEntry } from '../../src/registry.ts'
import { createReplyReminders } from '../../src/reply-reminder.ts'
import { assertNoLeak, LEAK_SENTINEL } from './credentials.ts'
import { makeEngineHarness } from './delivery-engine.ts'
import { makeDeliveryNoticeHarness } from './delivery-notices.ts'
import { makeSharedAuthority } from './shared-channels.ts'
import { observedMembership } from './persona-routing-harness.ts'
import { createChannelDeliveryStore } from '../../src/channel-delivery.ts'
import { asWebClient, makeChannelMessage, makeDeferredWebApiCall, type DeferredWebApiCall, type StubWebClient } from './slack-stub.ts'

type AckCallback = (key: string, item: QueueItem, finalReceipt?: boolean) => Promise<void>
export type Reactions = Partial<ReactionsInForce>
export interface QueuedAckOptions {
  onReplyCall?: (key: string) => void | Promise<void>
  /** Applied (configured) reactions per persona key, in force from the harness's server start. */
  applied?: Record<string, Reactions>
  /** Turn on DMs for both personas. */
  dm?: boolean
  /** Wire the reply tool's reply call into the reply reminders, as the server does. */
  reminders?: boolean
}
export async function makeQueuedAckHarness(options: QueuedAckOptions = {}) {
  let reporting: ReturnType<typeof createDeliveryReporting> | undefined
  const e = await makeEngineHarness({ keys: ['alpha', 'beta'], onEvent: event => reporting?.engineEvent(event) })
  const n = await makeDeliveryNoticeHarness({ queue: e.queue, leakMarker: LEAK_SENTINEL })
  const settings: ReplySettings = { reply_chunk_limit: DEFAULT_REPLY_CHUNK_LIMIT, reply_chunk_mode: DEFAULT_REPLY_CHUNK_MODE }
  const applied = (key: string) => n.config.personas.find(p => p.key === key)
  for (const persona of n.config.personas) {
    Object.assign(persona, options.applied?.[persona.key] ?? {})
    if (options.dm) persona.dm = { enabled: true }
  }
  // Server start: every applied persona's record from the start configuration.
  function startReactions() {
    _resetReactionsInForce()
    for (const persona of n.config.personas) recordReactionsInForce(persona)
  }
  startReactions()
  const inForce = (key: string) => reactionsInForceOf(key, applied(key))
  const authority = makeSharedAuthority(e.root, { ...n.config,
    personas: n.config.personas.map(({ key, index, own_settings, agentStatus, refusal, ...persona }) => persona),
  })
  const choices = createChannelDeliveryStore(authority)
  // Independent positive observations for the acknowledgement fixture. The
  // production membership collection and its holds have their own composition.
  const membership = observedMembership({ alpha: ['C0ALPHA01', 'C0BETA001'], beta: ['C0ALPHA01', 'C0BETA001'] })
  const entries = new Map<string, SessionEntry>(), clients = new Map<string, McpClient>()
  const servers: ReturnType<typeof createSessionServer>[] = []
  const held: DeferredWebApiCall[] = []
  const pending = new Set<Promise<void>>()
  const visible = new Map<string, Set<string>>()
  const snapshots: { key: string; channel: string; ts: string; names: string[] }[] = []
  const order: string[] = [], failures = new Set<string>()
  /** Every `reactions.*` call per persona token, attempted or not, in call order. */
  const trail: { key: string; method: 'add' | 'remove'; name: string; channel: string; ts: string }[] = []
  let envelopeAcks = 0
  const originalAccept = e.queue.accept
  e.queue.accept = async (key, input) => {
    if (failures.has(key)) return { status: 'failed', error: Object.assign(new Error('disk full'), { code: 'ENOSPC' }) }
    const result = await originalAccept(key, input)
    order.push(`store:${key}:${result.status}`)
    return result
  }
  const reactionKey = (key: string, channel: string, ts: string) => JSON.stringify([key, channel, ts])
  // Model a Slack-side mutation independently of whether its response arrives.
  function applyReaction(key: string, method: 'add' | 'remove', args: { name: string; channel?: string; timestamp?: string }) {
    if (!args.channel || !args.timestamp) throw new Error('expected a message reaction')
    const id = reactionKey(key, args.channel, args.timestamp)
    const names = visible.get(id) ?? new Set<string>()
    if (method === 'add') names.add(args.name)
    else names.delete(args.name)
    visible.set(id, names)
    snapshots.push({ key, channel: args.channel, ts: args.timestamp, names: [...names] })
  }
  function trailCall(key: string, method: 'add' | 'remove', args: { name: string; channel?: string; timestamp?: string }) {
    trail.push({ key, method, name: args.name, channel: String(args.channel), ts: String(args.timestamp) })
  }
  for (const persona of n.config.personas) {
    e.p(persona.key).row.state = 'working'
    const transport = { close: async () => {} } as SessionEntry['transport']
    const entry = registerSession(persona.working_directory, persona.key, transport, {} as SessionEntry['server'])
    entry.personaIncarnation = authority.incarnation(persona.key)
    entries.set(persona.key, entry)
    const web = n.h.stub(persona.key).web
    const add = web.reactions.add, remove = web.reactions.remove
    web.reactions.add = async args => {
      order.push(`add:${persona.key}:${args.name}`)
      trailCall(persona.key, 'add', args)
      const result = await add(args)
      applyReaction(persona.key, 'add', args)
      return result
    }
    web.reactions.remove = async args => {
      order.push(`remove:${persona.key}:${args.name}`)
      trailCall(persona.key, 'remove', args)
      const result = await remove(args)
      applyReaction(persona.key, 'remove', args)
      return result
    }
  }
  const clientOverrides = new Map<string, StubWebClient>()
  const clientFor = (key: string) => clientOverrides.get(key) ?? n.h.stub(key).web
  const unavailableClients = new Set<string>()
  const ackClientFor = (key: string) => unavailableClients.has(key) ? undefined : clientFor(key)
  const reports: Array<{ stage: 'queued' | 'delivered'; key: string; seq: number; finalReceipt?: boolean }> = []
  const queued = createQueuedAckCallback({ reactionsInForce: inForce, clientFor: ackClientFor, queue: e.queue })
  const delivered = createDeliveryAckCallback({ reactionsInForce: inForce, clientFor: ackClientFor, queue: e.queue })
  function watch(callback: AckCallback): AckCallback {
    return (key, item, finalReceipt) => {
      const stage = callback === queued ? 'queued' : 'delivered'
      reports.push({ stage, key, seq: item.accepted.seq, ...(stage === 'queued' ? { finalReceipt: finalReceipt === true } : {}) })
      const work = callback(key, item, finalReceipt)
      pending.add(work)
      void work.finally(() => pending.delete(work)).catch(() => {})
      return work
    }
  }
  const queuedStage = watch(queued)
  const deps: DeliveryReportingDeps = {
    queue: e.queue, episodes: n.rig.episodes,
    persona: key => applied(key), state: () => ({ up: true }),
    log: line => n.logs.push(line), notify: (key, text) => n.h.notifier.notify(key, text),
    postOriginalNotice: createOriginalConversationPoster({ clientFor: key => asWebClient(clientFor(key)) }),
    queued: queuedStage, delivered: watch(delivered), now: e.clock.now,
  }
  reporting = createDeliveryReporting(deps)
  const restoreQueued = createQueuedRestorationListener(() => reporting)
  const routing = createPersonaRouting({
    reactionsInForce: inForce,
    getChannelDelivery: () => choices, membership,
    getPersonaConfig: () => n.config, getBotIdentity: () => ({ botUserId: 'U0BOT001', botId: 'B0BOT001' }),
    queue: e.queue, prepare: e.preparation.prepare, onReceived: (key, item) => reporting!.received(key, item),
    archive: () => {}, log: line => n.logs.push(line), now: e.clock.now,
  })
  const handler = createPersonaEventRouter({ routing, clientFor: key => asWebClient(clientFor(key)),
    getPersona: key => applied(key), log: line => n.logs.push(line),
  })
  const reminded: { key: string; item: QueueItem }[] = []
  /** Persona `key`'s AD row in `state`, from a launch that preallows the reply tool. */
  function preallowedRow(key: string, state: GetResult['state']): GetResult {
    const row = e.p(key).row
    return { ...row, state, labels: { ...row.labels, reply_tool_preallowed: '1' } }
  }
  const reminders = createReplyReminders({
    queue: e.queue as ReplyReminderQueue, clock: e.clock,
    getRow: async key => preallowedRow(key, e.p(key).row.state), ready: () => true,
    enabled: key => applied(key)?.stop_hook_bootstrap !== false,
    prepare: async (key, item) => { reminded.push({ key, item }); await e.preparation.prepare(key, item) },
    onError: (_key, error) => { e.errors.push(error) },
  })
  const event = { ...makeChannelMessage({ text: 'queued body' }), channel: 'C0ALPHA01', ts: '1700000000.000001' }
  const h = {
    e, n, settings, routing, event, order, trail, snapshots, failures, clientOverrides, unavailableClients, applyReaction, reminded,
    get reporting() { return reporting! },
    get envelopeAcks() { return envelopeAcks },
    /** The real queued-stage callback reporting calls, for a stage that runs late. */
    queuedStage, reports,
    async up(key: string) {
      restoreQueued(key, { state: 'up', identity: { botUserId: 'U0BOT001', botId: 'B0BOT001' } })
      await e.clock.flush()
    },
    stub: (key = 'alpha') => n.h.stub(key),
    /** Persona `key`'s Reactions In Force now. */
    inForce: (key = 'alpha') => inForce(key)!,
    /** A confirmed apply: changes the applied value only; no record changes. */
    apply(key: string, reactions: Reactions) { Object.assign(applied(key)!, reactions) },
    /** A Launch Call with the applied persona (after `reactions`): replaces its record. */
    launch(key: string, reactions: Reactions = {}) {
      Object.assign(applied(key)!, reactions)
      recordReactionsInForce(applied(key)!)
    },
    visible(key = 'alpha', ts = event.ts as string, channel = event.channel as string) {
      return [...(visible.get(reactionKey(key, channel, ts)) ?? [])]
    },
    item(key = 'alpha', ts = event.ts as string) { return e.queue.items(key).find(item => item.accepted.ts === ts)! },
    hold(method: 'reactionsAdd' | 'reactionsRemove' | 'post', key = 'alpha') {
      const call = makeDeferredWebApiCall(); held.push(call)
      n.h.stub(key).script[method].push(call.outcome)
      return call
    },
    async receive(key = 'alpha', overrides: Record<string, unknown> = {}) {
      await handler(key, 'message', { event: { ...event, ...overrides }, ack: async () => { envelopeAcks++; order.push('envelope-ack') } })
      await e.clock.flush()
    },
    /** One message fanned out to several personas in one intake. */
    async receiveAll(keys: string[], overrides: Record<string, unknown> = {}) {
      await routing.receive({ ...event, ...overrides }, async () => { envelopeAcks++; order.push('envelope-ack') }, keys)
      await e.clock.flush()
    },
    async deliver(key = 'alpha') {
      e.p(key).row.state = 'waiting'
      await e.tick(key)
      await e.until(() => e.queue.openCount(key) === 0)
      await e.clock.flush()
    },
    /** The reply reminders see persona `key`'s AD row in `state`, from a reply-preallowing launch. */
    async observeRow(key: string, state: GetResult['state']) {
      await reminders.observe(key, preallowedRow(key, state))
      await e.clock.flush()
    },
    replyReminderItems: (key = 'alpha') => (e.queue as ReplyReminderQueue).replyReminderItems(key),
    async restartServer(recoverFirst = true, beforeReopen?: (stateDir: string) => void) {
      await Promise.allSettled([...pending])
      _resetAckTracker()
      startReactions()
      reporting = createDeliveryReporting(deps)
      // Reopen the actual journal and rebuild the engine; Slack state survives.
      await e.restartServer(beforeReopen)
      if (recoverFirst) await h.recover()
      await e.clock.flush()
    },
    async recover() {
      const preparation = createDeliveryPreparation({ queue: e.queue, clock: e.clock, clientFor: key => asWebClient(clientFor(key)),
        resolveUserName: async (_key, user) => user, onReceived: (key, item) => reporting!.received(key, item),
        wake: key => e.engine.wake(key),
      })
      try { await preparation.recover() } finally { await preparation.stop() }
      await e.clock.flush()
    },
    reply(args: Record<string, unknown> = {}, key = 'alpha') {
      return callTool('reply', { reply_in: 'channel', chat_id: event.channel, message_id: event.ts, text: 'answer', ...args }, key)
    },
    react(args: Record<string, unknown> = {}, key = 'alpha') {
      return callTool('react', { chat_id: event.channel, message_id: event.ts, emoji: 'thumbsup', ...args }, key)
    },
    async cleanup() {
      for (const call of held) if (!call.settled) call.settle()
      await e.clock.flush()
      await Promise.allSettled([...pending])
      await reminders.stop()
      await Promise.all([...clients.values()].map(client => client.close()))
      await Promise.all(servers.map(server => server.close()))
      for (const persona of n.config.personas) unregisterSession(persona.key)
      await e.cleanup()
      _resetReactionsInForce()
      assertNoLeak({ logs: n.logs, posts: n.h.allPosts() })
      await n.cleanup()
    },
  }
  async function callTool(name: string, args: Record<string, unknown>, key: string) {
    let client = clients.get(key)
    if (!client) {
      const server = createSessionServer(entries.get(key)!, {
        getChannelDelivery: () => choices,
        assertSendable: () => {}, getReplySettings: () => settings, reactionsInForce: inForce,
        getPersona: personaKey => n.config.personas.find(p => p.key === personaKey),
        clientFor: personaKey => asWebClient(clientFor(personaKey)),
        resolveUserName: async (_key, user) => user, inboxDir: e.root,
        consumeAck, serverPort: 0, log: line => n.logs.push(line), onReplyCall: async personaKey => {
          if (options.reminders) await reminders.noteReplyCall(personaKey)
          await options.onReplyCall?.(personaKey)
        },
      })
      servers.push(server)
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
      await server.connect(serverTransport)
      client = new McpClient({ name: 'queued-ack-test', version: '1.0.0' }, { capabilities: {} })
      clients.set(key, client)
      await client.connect(clientTransport)
    }
    const result = await client.callTool({ name, arguments: args })
    await e.clock.flush()
    assertNoLeak(result)
    return result
  }
  return h
}
export type QueuedAckHarness = Awaited<ReturnType<typeof makeQueuedAckHarness>>
