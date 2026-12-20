import { personaInputOf } from './persona-config.ts'
/** real intake/queue/engine/reporting/reply/react, in-process Slack and AD. */
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { _resetAckTracker, createQueuedAckCallback, createDeliveryAckCallback, consumeAck } from '../../src/ack-tracker.ts'
import { DEFAULT_ACK_REACTION, DEFAULT_QUEUED_ACK_REACTION, DEFAULT_REPLY_CHUNK_LIMIT, DEFAULT_REPLY_CHUNK_MODE, type PersonaReaction, type ReplySettings } from '../../src/config.ts'
import { _resetReactionsInForce, reactionsInForceOf } from '../../src/persona-reactions.ts'
import { createDeliveryReporting, createQueuedRestorationListener, type DeliveryReportingDeps } from '../../src/delivery-notices.ts'
import { createOriginalConversationPoster } from '../../src/notice-correction.ts'
import { createDeliveryPreparation } from '../../src/delivery-intake.ts'
import type { QueueItem } from '../../src/delivery-queue.ts'
import { createPersonaEventRouter } from '../../src/persona-event-router.ts'
import { createPersonaRouting } from '../../src/persona-routing.ts'
import { createSessionServer, registerSession, unregisterSession, type SessionEntry } from '../../src/registry.ts'
import { assertNoLeak, LEAK_SENTINEL } from './credentials.ts'
import { makeEngineHarness } from './delivery-engine.ts'
import { makeDeliveryNoticeHarness } from './delivery-notices.ts'
import { makeSharedAuthority } from './shared-channels.ts'
import { observedMembership } from './persona-routing-harness.ts'
import { createChannelDeliveryStore } from '../../src/channel-delivery.ts'
import { asWebClient, makeChannelMessage, makeDeferredWebApiCall, type DeferredWebApiCall, type StubWebClient } from './slack-stub.ts'

type AckCallback = (key: string, item: QueueItem, finalReceipt?: boolean) => Promise<void>
/** One stage call reporting made, in call order: its persona, item and, for queued, whether the final receipt reported it. */
export interface StageReport { stage: 'queued' | 'delivered'; key: string; seq: number; finalReceipt?: boolean }
/**
 * `onReplyCall`: bound into the session servers' tool deps, as the server binds the reply-reminder monitor's.
 * The Reactions In Force module is reset at construction, restart and cleanup, as a server start begins with no record.
 */
export async function makeQueuedAckHarness(options: { onReplyCall?: (key: string) => void | Promise<void> } = {}) {
  _resetReactionsInForce()
  let reporting: ReturnType<typeof createDeliveryReporting> | undefined
  const e = await makeEngineHarness({ keys: ['alpha', 'beta'], onEvent: event => reporting?.engineEvent(event) })
  const n = await makeDeliveryNoticeHarness({ queue: e.queue, leakMarker: LEAK_SENTINEL })
  const settings = { queued_ack_reaction: DEFAULT_QUEUED_ACK_REACTION, ack_reaction: DEFAULT_ACK_REACTION, reply_chunk_limit: DEFAULT_REPLY_CHUNK_LIMIT, reply_chunk_mode: DEFAULT_REPLY_CHUNK_MODE }
  Object.assign(n.config, settings)
  const authority = makeSharedAuthority(e.root, { ...n.config,
    personas: n.config.personas.map(personaInputOf),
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
      const result = await add(args)
      applyReaction(persona.key, 'add', args)
      return result
    }
    web.reactions.remove = async args => {
      order.push(`remove:${persona.key}:${args.name}`)
      const result = await remove(args)
      applyReaction(persona.key, 'remove', args)
      return result
    }
  }
  const clientOverrides = new Map<string, StubWebClient>()
  const clientFor = (key: string) => clientOverrides.get(key) ?? n.h.stub(key).web
  const unavailableClients = new Set<string>()
  const ackClientFor = (key: string) => unavailableClients.has(key) ? undefined : clientFor(key)
  // Each persona's own applied reactions (`h.setReactions`); a persona with
  // none of its own inherits `settings`' pair, read at call time.
  const own = new Map<string, { queued_ack_reaction?: PersonaReaction; ack_reaction?: PersonaReaction }>()
  const applied = (key: string) => n.config.personas.some(p => p.key === key) ? {
    queued_ack_reaction: own.get(key)?.queued_ack_reaction ?? settings.queued_ack_reaction,
    ack_reaction: own.get(key)?.ack_reaction ?? settings.ack_reaction,
  } : undefined
  // The shared per-persona lookup, as server.ts's reactionsInForceFor binds it
  // to intake, both stages and the tools: a recorded Launch first, else the
  // persona's applied reactions.
  const reactionsInForce = (key: string) => reactionsInForceOf(key, applied(key))
  const queued = createQueuedAckCallback({ reactionsInForce, clientFor: ackClientFor, queue: e.queue })
  const delivered = createDeliveryAckCallback({ reactionsInForce, clientFor: ackClientFor, queue: e.queue })
  const reports: StageReport[] = []
  function watch(stage: StageReport['stage'], callback: AckCallback): AckCallback {
    return (key, item, finalReceipt) => {
      reports.push({ stage, key, seq: item.accepted.seq, ...(stage === 'queued' ? { finalReceipt: finalReceipt === true } : {}) })
      const work = callback(key, item, finalReceipt)
      pending.add(work)
      void work.finally(() => pending.delete(work)).catch(() => {})
      return work
    }
  }
  const deps: DeliveryReportingDeps = {
    queue: e.queue, episodes: n.rig.episodes,
    persona: key => n.config.personas.find(p => p.key === key), state: () => ({ up: true }),
    log: line => n.logs.push(line), notify: (key, text) => n.h.notifier.notify(key, text),
    postOriginalNotice: createOriginalConversationPoster({ clientFor: key => asWebClient(clientFor(key)) }),
    queued: watch('queued', queued), delivered: watch('delivered', delivered), now: e.clock.now,
  }
  reporting = createDeliveryReporting(deps)
  // server.ts's production up-restoration listener, over this harness's current reporting.
  const restoreQueued = createQueuedRestorationListener(() => reporting)
  const routing = createPersonaRouting({
    getChannelDelivery: () => choices, membership,
    getPersonaConfig: () => n.config, reactionsInForce, getBotIdentity: () => ({ botUserId: 'U0BOT001', botId: 'B0BOT001' }),
    queue: e.queue, prepare: e.preparation.prepare, onReceived: (key, item) => reporting!.received(key, item),
    archive: () => {}, log: line => n.logs.push(line), now: e.clock.now,
  })
  const handler = createPersonaEventRouter({ routing, clientFor: key => asWebClient(clientFor(key)),
    getPersona: key => n.config.personas.find(p => p.key === key), log: line => n.logs.push(line),
  })
  const event = { ...makeChannelMessage({ text: 'queued body' }), channel: 'C0ALPHA01', ts: '1700000000.000001' }
  const h = {
    e, n, settings, reactionsInForce, routing, event, order, reports, snapshots, failures, clientOverrides, unavailableClients, applyReaction,
    get reporting() { return reporting! },
    get envelopeAcks() { return envelopeAcks },
    /** Give `key` its own applied Queued and/or Delivered Reaction (a name, or false for Off), read at each later call. */
    setReactions(key: string, choice: { queued?: PersonaReaction; delivered?: PersonaReaction }) {
      own.set(key, { ...own.get(key), ...(choice.queued !== undefined ? { queued_ack_reaction: choice.queued } : {}),
        ...(choice.delivered !== undefined ? { ack_reaction: choice.delivered } : {}) })
    },
    stub: (key = 'alpha') => n.h.stub(key),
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
    async deliver(key = 'alpha') {
      e.p(key).row.state = 'waiting'
      await e.tick(key)
      await e.until(() => e.queue.openCount(key) === 0)
      await e.clock.flush()
    },
    /** `beforeReopen` runs on the state directory once the old queue has stopped, before the new one opens it. */
    async restartServer(recoverFirst = true, beforeReopen?: (stateDir: string) => void) {
      await Promise.allSettled([...pending])
      _resetAckTracker(); _resetReactionsInForce()
      reporting = createDeliveryReporting(deps)
      // Reopen the actual journal and rebuild the engine; Slack state survives.
      await e.restartServer(beforeReopen)
      if (recoverFirst) await h.recover()
      await e.clock.flush()
    },
    /** Persona `key`'s connection reports up: server.ts's restoration listener runs. */
    async up(key = 'alpha') {
      restoreQueued(key, { state: 'up', identity: { botUserId: 'U0BOT001', botId: 'B0BOT001' } })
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
      await Promise.all([...clients.values()].map(client => client.close()))
      await Promise.all(servers.map(server => server.close()))
      for (const persona of n.config.personas) unregisterSession(persona.key)
      await e.cleanup()
      assertNoLeak({ logs: n.logs, posts: n.h.allPosts() })
      await n.cleanup()
      _resetReactionsInForce()
    },
  }
  async function callTool(name: string, args: Record<string, unknown>, key: string) {
    let client = clients.get(key)
    if (!client) {
      const server = createSessionServer(entries.get(key)!, {
        getChannelDelivery: () => choices,
        // Chunk-only, as server.ts's getReplySettings: the tools read reactions only through reactionsInForce.
        assertSendable: () => {}, getReplySettings: (): ReplySettings => ({ reply_chunk_limit: settings.reply_chunk_limit, reply_chunk_mode: settings.reply_chunk_mode }),
        getPersona: personaKey => n.config.personas.find(p => p.key === personaKey), reactionsInForce,
        clientFor: personaKey => asWebClient(clientFor(personaKey)),
        resolveUserName: async (_key, user) => user, inboxDir: e.root,
        consumeAck, serverPort: 0, log: line => n.logs.push(line), onReplyCall: options.onReplyCall,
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
