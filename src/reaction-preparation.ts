/**
 * Reaction Item preparation: the three bounded lookups on the receiving
 * persona's own client and the fix-or-withdraw decision (SR-5.2 to SR-5.5).
 * Lookup 2's bounded message read is exported (`lookupReactionMessage`) so
 * the `react` hand-off reads a reacted message exactly as preparation does.
 *
 * The decision reads the channel mode stored with the item, never the mode in
 * effect now (guide exception E1). Only normalized facts leave the lookups:
 * no message body, blocks, files, raw response or raw error. Nothing is
 * cached, so every decision makes its own fresh reads, and a late or failed
 * lookup leaves nothing behind.
 *
 * Import-safe: no I/O at load, no module state. No queue writes, rendering,
 * wake or logging; the caller owns those.
 */
import type { WebClient } from '@slack/web-api'
import type { ChannelMode } from './config.ts'
import type { ReactionAcceptedRecord, ReactionFungibleCondition, ReactionWithdrawalReason } from './delivery-queue.ts'
import { slackPlatformReason } from './persona-connection-errors.ts'
import { isRecord } from './record.ts'
import { isServerPost } from './server-post.ts'

/** The channel mode in which a Reaction Item takes the open path's conditions. */
const FUNGIBLE_MODE: ChannelMode = 'open'

export type ReactionPreparationDecision =
  | { kind: 'fixed'; user: string; channel_name: string; thread_ts?: string; messageUnknown: boolean }
  | { kind: 'withdrawn'; reason: ReactionWithdrawalReason; failed_condition?: ReactionFungibleCondition }
  /** Eligibility ended; no policy decision was made and the item stays open. */
  | { kind: 'cancelled' }

export interface ReactionLookupCancelled { state: 'cancelled' }

/** The two Slack refusals of lookup 2 that can refuse a open-mode item. */
export type ReactionMessageRefusal = 'not_in_channel' | 'channel_not_found'

/** Lookup 2: the returned message whose ts is the reacted ts, a membership refusal, or unknown (failed, timed out, or no such message). */
export type ReactionMessageFacts =
  | { state: 'found'; serverPost: boolean; thread_ts?: string }
  | { state: 'refused'; code: ReactionMessageRefusal }
  | { state: 'unknown' }

export type ReactionConversationKind = 'public-channel' | 'private-channel' | 'group-dm' | 'other'

/** Lookup 3: a DM (no call), the conversation's kind and sharing, or unknown (failed, timed out or malformed). `channel_name` is always the name to type. */
export type ReactionConversationFacts =
  | { state: 'dm'; channel_name: 'dm' }
  | { state: 'known'; channel_name: string; kind: ReactionConversationKind; externallyShared: boolean }
  | { state: 'unknown'; channel_name: string }

export interface ReactionPreparationFacts {
  /** Lookup 1: the reactor's name. */
  user: string
  message: ReactionMessageFacts
  conversation: ReactionConversationFacts
}

export interface ReactionLookupClock {
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
}

/**
 * One bounded lookup 2 read: the exact-ts message's normalized facts (its
 * author's user ID when it has one), a membership refusal, no exact-ts
 * message (`missing`), a rejected or malformed read (`failed`), the bound
 * reached (`timeout`) or the caller's signal (`cancelled`).
 */
export type ReactionMessageRead =
  | { state: 'found'; author?: string; serverPost: boolean; thread_ts?: string }
  | { state: 'refused'; code: ReactionMessageRefusal }
  | { state: 'missing' }
  | { state: 'failed' }
  | { state: 'timeout' }
  | { state: 'cancelled' }

export interface ReactionMessageReadOptions {
  clock: ReactionLookupClock
  lookupTimeoutMs: number
  /** Aborting it settles the read as `cancelled` at once; a read not yet started is never made. */
  signal?: AbortSignal
  /** Checked immediately before the deferred Slack call. */
  current?: () => boolean
}

export interface ReactionLookupDeps {
  /** The receiving persona's own client; undefined makes lookups 2 and 3 fail at once. */
  clientFor(key: string): WebClient | undefined
  resolveUserName(key: string, user: string): Promise<string>
  clock: ReactionLookupClock
  /** Each lookup's own bound; callers default it to NAME_LOOKUP_TIMEOUT_MS. */
  lookupTimeoutMs: number
  /** False or throwing cancels preparation without an unknown-message decision. */
  current?: () => boolean
}

/**
 * The pure decision (SR-5.4, SR-5.5). The first applying reason of
 * `server-post`, `conversation-unknown`, `group-dm` and `open-refused`
 * wins. Otherwise the notice is fixed; an unknown message (L1) fixes it
 * without `thread_ts`, and a strict-mode item whose conversation lookup
 * failed is kept (L7).
 */
export function decideReactionPreparation(mode: ChannelMode, facts: ReactionPreparationFacts): ReactionPreparationDecision {
  const { message, conversation } = facts
  if (message.state === 'found' && message.serverPost) return { kind: 'withdrawn', reason: 'server-post' }
  if (mode === FUNGIBLE_MODE && conversation.state === 'unknown') return { kind: 'withdrawn', reason: 'conversation-unknown' }
  if (conversation.state === 'known' && conversation.kind === 'group-dm') return { kind: 'withdrawn', reason: 'group-dm' }
  if (mode === FUNGIBLE_MODE) {
    const failed: ReactionFungibleCondition | undefined =
      conversation.state === 'known' && conversation.kind === 'other' ? 'not-a-channel'
      : conversation.state === 'known' && conversation.externallyShared ? 'externally-shared'
      : message.state === 'refused' ? message.code
      : undefined
    if (failed) return { kind: 'withdrawn', reason: 'open-refused', failed_condition: failed }
  }
  if (message.state === 'found') {
    return message.thread_ts === undefined
      ? { kind: 'fixed', user: facts.user, channel_name: conversation.channel_name, messageUnknown: false }
      : { kind: 'fixed', user: facts.user, channel_name: conversation.channel_name, thread_ts: message.thread_ts, messageUnknown: false }
  }
  return { kind: 'fixed', user: facts.user, channel_name: conversation.channel_name, messageUnknown: true }
}

const NOT_STARTED: unique symbol = Symbol('not started')
function lookupAllowed(current?: () => boolean): boolean {
  try { return current?.() ?? true } catch { return false }
}

/**
 * `work`'s result, or `fallback` when it rejects, `timedOut` when it outlasts
 * the bound and `cancelled` when `signal` aborts first or eligibility ends
 * before the deferred call. The timer and abort listener are removed once
 * it settles, and a late result is ignored.
 */
function bounded<T>(
  bound: Pick<ReactionLookupDeps, 'clock' | 'lookupTimeoutMs' | 'current'>,
  work: () => Promise<T>,
  fallback: () => T,
  timedOut: () => T = fallback,
  signal?: AbortSignal,
  cancelled: () => T = fallback,
): Promise<T> {
  return new Promise<T>(resolve => {
    let done = false
    let timer: unknown
    const onAbort = (): void => finish(cancelled)
    const finish = (value: () => T) => {
      if (done) return
      done = true
      if (timer !== undefined) bound.clock.clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(value())
    }
    if (signal?.aborted || !lookupAllowed(bound.current)) return finish(cancelled)
    signal?.addEventListener('abort', onAbort)
    timer = bound.clock.setTimeout(() => finish(timedOut), bound.lookupTimeoutMs)
    Promise.resolve().then<T | typeof NOT_STARTED>(() => {
      if (done) return NOT_STARTED
      if (!lookupAllowed(bound.current)) { finish(cancelled); return NOT_STARTED }
      return work()
    }).then(value => { if (value !== NOT_STARTED) finish(() => value) }, () => finish(fallback))
  })
}

/**
 * Lookup 1 (SR-5.2): the reactor's name. A `bot-tool` item's is the persona
 * name stored with it at hand-off, with no lookup: neither the persona
 * configuration in effect nor Slack is read, so a later rename or removal
 * does not relabel it.
 */
export function resolveReactionReactorName(key: string, accepted: ReactionAcceptedRecord, deps: ReactionLookupDeps): Promise<string | ReactionLookupCancelled> {
  if (!lookupAllowed(deps.current)) return Promise.resolve({ state: 'cancelled' })
  // The queue admits a `bot-tool` record only with a non-empty persona name.
  if (accepted.origin === 'bot-tool') return Promise.resolve(accepted.reactor_persona_name!)
  const user = accepted.user
  if (user) return bounded<string | ReactionLookupCancelled>(deps, () => deps.resolveUserName(key, user).then(name => name || user), () => user,
    undefined, undefined, () => ({ state: 'cancelled' }))
  return Promise.resolve(accepted.bot_id || 'unknown')
}

/** Lookup 2 (SR-5.2): only the exact-ts message counts; its author and `thread_ts` come only from it. */
async function readReactedMessage(client: WebClient, channel: string, ts: string): Promise<ReactionMessageRead> {
  try {
    const response: unknown = await client.conversations.replies({ channel, ts, oldest: ts, latest: ts, inclusive: true, include_all_metadata: true })
    const messages = isRecord(response) ? response.messages : undefined
    if (!Array.isArray(messages)) return { state: 'failed' }
    const message = messages.find(m => isRecord(m) && m.ts === ts) as Record<string, unknown> | undefined
    if (!message) return { state: 'missing' }
    const author = typeof message.user === 'string' && message.user !== '' ? message.user : undefined
    const thread = typeof message.thread_ts === 'string' && message.thread_ts !== '' ? message.thread_ts : undefined
    return {
      state: 'found', serverPost: isServerPost(message),
      ...(author !== undefined ? { author } : {}), ...(thread !== undefined ? { thread_ts: thread } : {}),
    }
  } catch (error) {
    const code = slackPlatformReason(error)
    return code === 'not_in_channel' || code === 'channel_not_found' ? { state: 'refused', code } : { state: 'failed' }
  }
}

/**
 * Lookup 2 (SR-5.2) on `client`: one `conversations.replies` with the reacted
 * ts as `ts`, `oldest` and `latest`, inclusive, with all metadata, bounded
 * by `lookupTimeoutMs`. Nothing of the message but its normalized facts is
 * kept. Never rejects.
 */
export function lookupReactionMessage(client: WebClient, channel: string, messageTs: string, options: ReactionMessageReadOptions): Promise<ReactionMessageRead> {
  return bounded<ReactionMessageRead>(
    options,
    () => readReactedMessage(client, channel, messageTs),
    () => ({ state: 'failed' }),
    () => ({ state: 'timeout' }),
    options.signal,
    () => ({ state: 'cancelled' }),
  )
}

/** Cancellation bypasses the decision; it is never an unknown message. */
function messageFactsOf(read: ReactionMessageRead): ReactionMessageFacts | ReactionLookupCancelled {
  if (read.state === 'cancelled') return read
  if (read.state === 'refused') return { state: 'refused', code: read.code }
  if (read.state !== 'found') return { state: 'unknown' }
  return read.thread_ts === undefined
    ? { state: 'found', serverPost: read.serverPost }
    : { state: 'found', serverPost: read.serverPost, thread_ts: read.thread_ts }
}

/** Lookup 3 (SR-5.2): one `conversations.info`; never `is_member` or any membership read. */
async function readConversation(client: WebClient, channel: string): Promise<ReactionConversationFacts> {
  const response: unknown = await client.conversations.info({ channel })
  const c = isRecord(response) ? response.channel : undefined
  if (!isRecord(c)) return { state: 'unknown', channel_name: channel }
  const name = typeof c.name === 'string' ? c.name.replace(/^#/, '') : ''
  // A group DM can also report is_group/is_private, so it is checked first.
  const kind: ReactionConversationKind = c.is_mpim === true ? 'group-dm'
    : c.is_channel === true || c.is_group === true ? (c.is_private === true || c.is_group === true ? 'private-channel' : 'public-channel')
    : 'other'
  return { state: 'known', channel_name: name || channel, kind, externallyShared: c.is_ext_shared === true }
}

/** A throwing client lookup is a failed lookup, like a missing client. */
function clientOf(key: string, deps: ReactionLookupDeps): WebClient | undefined {
  try { return deps.clientFor(key) } catch { return undefined }
}

/**
 * The three lookups of SR-5.2, started together and each bounded by
 * `lookupTimeoutMs`, then the decision. Never rejects.
 */
export async function lookupReactionPreparation(key: string, accepted: ReactionAcceptedRecord, deps: ReactionLookupDeps): Promise<ReactionPreparationDecision> {
  if (!lookupAllowed(deps.current)) return { kind: 'cancelled' }
  const client = clientOf(key, deps)
  if (!lookupAllowed(deps.current)) return { kind: 'cancelled' }
  const channel = accepted.channel
  const unknownMessage = (): ReactionMessageFacts => ({ state: 'unknown' })
  const unknownConversation = (): ReactionConversationFacts => ({ state: 'unknown', channel_name: channel })
  const [user, message, conversation] = await Promise.all([
    resolveReactionReactorName(key, accepted, deps),
    client ? lookupReactionMessage(client, channel, accepted.message_ts, deps).then(messageFactsOf) : Promise.resolve(unknownMessage()),
    channel.startsWith('D') ? Promise.resolve<ReactionConversationFacts>({ state: 'dm', channel_name: 'dm' })
      : client ? bounded<ReactionConversationFacts | ReactionLookupCancelled>(deps, () => readConversation(client, channel), unknownConversation,
        undefined, undefined, () => ({ state: 'cancelled' }))
      : Promise.resolve(unknownConversation()),
  ])
  if (typeof user !== 'string' || message.state === 'cancelled' || conversation.state === 'cancelled' || !lookupAllowed(deps.current)) return { kind: 'cancelled' }
  return decideReactionPreparation(accepted.mode, { user, message, conversation })
}
