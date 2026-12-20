/**
 * persona-destination.ts — Where a persona's permission prompts and server
 * notices go, and the post there.
 *
 * A persona's required `permission_prompts` selects one common destination
 * in strict and open modes, read through `personaDestinationOf` at each
 * attempt. Handover held and its clear additionally select the optional
 * server-wide box_admin_channel; the unclean-stop Thread Memory notice uses
 * only that audience, through the same resolver/client.
 * That audience has an independent destination-hold retry entry; the aggregate
 * per-persona notice cap is unchanged. A channel destination stays that channel even after verified
 * removal from the shared list. A `dm` destination uses the persona's own
 * client and configured `dm.contact`, obtained with
 * `conversations.open` on the persona's own client (Slack returns the existing
 * conversation, or creates one when none exists, so a DM-only persona's first
 * post needs no prior DM and no history or conversation-list lookup). Posts
 * always name the returned `D…` conversation ID, never the contact's user ID:
 * `chat.postMessage` to a user ID would open a DM implicitly.
 *
 * The resolved DM conversation is cached per persona, tied to the contact it
 * was opened for:
 * - a later post for the same persona and contact makes no second open;
 * - concurrent posts share the one in-flight open (the pending promise is the
 *   cache value), so a flush of several held notices makes one open;
 * - each pending-open consumer can cancel its wait without stopping another;
 *   waits share a bounded deadline, and the last departing consumer drops an
 *   unfinished open so its late answer cannot supply a later attempt;
 * - a changed contact never reuses the old conversation: the next post opens
 *   again for the current contact;
 * - a failed open is never cached, so the next attempt opens again;
 * - a post to the cached conversation failing with `channel_not_found` drops
 *   the entry it used (not a newer one opened meanwhile), so the next attempt
 *   opens again;
 * - `forget(key)` drops the persona's entry (a reload, teardown).
 * The cache holds one entry per persona key: no entry, lock or timer spans two
 * personas, so one persona's failed open never affects
 * another's destination.
 *
 * Defensive refusal: the loader guarantees a `dm` destination
 * has `dm.enabled` on and `dm.contact` set. Should
 * either be missing anyway, nothing is opened or posted: the refusal is logged
 * and returned. Its line names the destination setting in force
 * (`destinationSettingOf`): the common `permission_prompts`. It does
 * not go through the MCP tool-scope check (`checkPersonaTarget`).
 *
 * Every line elsewhere that names a destination setting (such as the
 * permission poller's refusal) takes it from the resolver (`settingOf`, read through
 * `destinationSettingFrom`) in the same step as the destination it names, so
 * it names the setting that destination came from.
 *
 * A failed open or definite post refusal is returned, never thrown, with
 * its step and the existing `classifySlackError` code; log/trail callers
 * apply `safeFailureCode` as before. The shared write classifier decides
 * only whether a rejected post is definite or unknown. Transport/HTTP
 * uncertainty returns `unknown`, not a confirmed failure: server notices
 * consume it once, while permission prompts deliberately rederive it (A2).
 * Notice tracking retains the original place with no ts, without calling
 * the options' confirmed-post callback. The thrown value is returned only
 * for the caller's token-safe describer; it is never logged here.
 *
 * Dry run never reaches this module: the notifier's dry-run
 * branch returns first and the permission poller does not run.
 *
 * Pure module: no module-scope state or import-time I/O or timers. The cache
 * and bounded waits live in the instance the factory returns; the Slack
 * client, clock and logger are injected.
 *
 * SPDX-License-Identifier: MIT
 */

import type { WebClient } from '@slack/web-api'
import { DM_DESTINATION, type Persona, type ServerSettings } from './config.ts'
import { renderPersonaRef } from './persona-identity.ts'
import { describeSlackCallFailure, describeThrownValue, isSafeIdentifier } from './persona-connection-errors.ts'
import { classifySlackWriteFailure, ownPostAnswerOfError, ownPostAnswerOfPost, type OwnPostObserver, type OwnPostStart, type OwnPostSurface } from './own-post.ts'
import { SYSTEM_PERSONA_CONNECTION_CLOCK, type PersonaConnectionClock } from './persona-connections.ts'
import { SERVER_POST_EVENT_TYPE } from './server-post.ts'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The bot scope `conversations.open` needs to open a DM with a user. */
export const DM_OPEN_SCOPE = 'im:write'

/** Slack's platform error for a call the app's scopes do not cover. */
export const MISSING_SCOPE_ERROR = 'missing_scope'

/** Slack's platform error for a conversation that does not exist (or the app cannot see). */
const CHANNEL_NOT_FOUND_ERROR = 'channel_not_found'

/** Failure code of a `conversations.open` that succeeded but returned no conversation ID. */
export const NO_CONVERSATION_ID_CODE = 'no_conversation_id'

/** Maximum wait for a shared DM open; expiry is a retryable destination failure. */
export const DM_OPEN_TIMEOUT_MS = 10_000

/** The own-post answer of a post its caller cancelled after its intent, before any Slack call. */
export const OWN_POST_CANCELLED = 'post_cancelled'

/** The common setting that names a persona's destination in both modes. */
export const DECLARATIVE_DESTINATION_SETTING = 'permission_prompts'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The Slack surface a destination post uses on a persona's client. */
export type DestinationSlackClient = Pick<WebClient, 'chat' | 'conversations'>

/**
 * Where a persona's permission prompts and server notices go:
 * a channel, with its ID, or `dm`.
 */
type PersonaDestination =
  | { kind: 'channel'; channelId: string }
  | { kind: 'dm' }

/** Why a `dm` destination is refused without a Slack call. */
export type DmDestinationRefusal = 'dm_disabled' | 'no_dm_contact'

/**
 * The common setting that names a persona's destination
 * (`destinationSettingOf`).
 */
export type DestinationSetting = typeof DECLARATIVE_DESTINATION_SETTING | 'box_admin_channel'
export type DestinationAudience = 'box-admin'

/** The Slack call that failed. */
export type DestinationStep = 'conversations.open' | 'chat.postMessage'

/** A failed open or post. */
export interface DestinationFailure {
  outcome: 'failed'
  step: DestinationStep
  /**
   * The Slack platform error (e.g. `missing_scope`, `not_in_channel`,
   * `channel_not_found`), else `network_error`, `aborted` or `unknown_error`
   * (`classifySlackError`); `no_conversation_id` for an open that returned no
   * conversation ID, or `timeout` when its bounded wait expired.
   */
  code: string
  /** The conversation posted to; absent when the open failed. */
  channelId?: string
  /**
   * The thrown value, for a token-safe description only (never log it
   * directly); absent for `no_conversation_id`.
   */
  error?: unknown
}

/** A `dm` destination refused without a Slack call (logged by this module). */
export interface DestinationRefused {
  outcome: 'refused'
  reason: DmDestinationRefusal
}

/** The outcome of a `conversations.open`: the DM conversation, or the failure. */
type DmOpenResult = { outcome: 'opened'; channelId: string } | DestinationFailure

/** A post Slack confirmed: the conversation posted to and the returned timestamp. */
export interface DestinationPosted {
  outcome: 'posted'
  channelId: string
  ts: string | undefined
}

/** The call ended without proving whether Slack created the message. */
export interface DestinationUnknown {
  outcome: 'unknown'
  step: 'chat.postMessage'
  code: 'outcome_unknown'
  channelId: string
  error?: unknown
}

/** The outcome of one post to a persona's destination. */
export type DestinationPostResult =
  | DestinationPosted
  | { outcome: 'cancelled' }
  | DestinationRefused
  | DestinationFailure
  | DestinationUnknown

/**
 * What one post is, for its confirmed success. A post with no `surface` is
 * never observed as an own post.
 */
export interface DestinationPostOptions {
  surface?: OwnPostSurface
  /**
   * Called synchronously at the success response, after settling the own-post
   * operation and before any await. Join bookkeeping faults cannot prevent
   * the caller from registering the success. Its throw is ignored.
   */
  onPosted?(posted: DestinationPosted): void
}

/** Original post place/client, retained even for terminal notice uncertainty without a ts. */
export interface DestinationPostedMessage {
  client: DestinationSlackClient
  channelId: string
  ts: string | undefined
  /**
   * The observer that saw this post, bound to its persona and surface, so a
   * follow-up post in the same place is an own-post operation too (SR-3.2.1).
   * Absent for a post no observer saw.
   */
  ownPost?: { key: string; surface: OwnPostSurface; observer: OwnPostObserver }
}

export interface DestinationMessageTracking {
  signal: AbortSignal
  canPost(): boolean
  /** Terminal notice tracking, including an unknown attempt with ts undefined;
   * unlike DestinationPostOptions.onPosted, this is not proof of success. */
  onPosted(post: DestinationPostedMessage): void
  onPostFailed?(): void
}

/** The message to post: a top-level message, with no username or icon override. */
export interface DestinationMessage {
  text: string
  /** The server-wide audience for additional Handover copies and exclusive unclean-stop Thread Memory notices. */
  audience?: DestinationAudience
  blocks?: unknown[]
  tracking?: DestinationMessageTracking
}

/**
 * Configuration shape retained by the resolver's injection interface.
 * The common destination rule reads only the persona's `permission_prompts`;
 * it does not depend on this mode or on configuration availability.
 */
export type DestinationConfig = Pick<ServerSettings, 'channel_mode' | 'box_admin_channel'> | null | undefined

/** Dependencies injected into `createPersonaDestinations`. */
export interface PersonaDestinationsDeps {
  /** Bounds pending DM opens. Defaults to the system clock. */
  clock?: PersonaConnectionClock
  /** Writes one log line. */
  log(line: string): void
  /**
   * The configuration in effect, read at each attempt, never
   * a copy taken earlier: the destination rule takes the switch from it.
   * Production passes the server's applied configuration.
   */
  getPersonaConfig(): DestinationConfig
  /** Observes each surfaced post's intent and answer; absent, nothing is observed. */
  ownPosts?: OwnPostObserver
}

/**
 * Where a consumer that builds a destination resolver of its own when none is
 * given gets one: the given resolver, or the configuration in effect that its
 * own resolver reads. A consumer never builds a resolver
 * without the configuration in effect.
 */
export type PersonaDestinationsSource =
  | { destinations: PersonaDestinations; getPersonaConfig?: () => DestinationConfig }
  | { destinations?: undefined; getPersonaConfig: () => DestinationConfig }

/** A destination resolver instance, holding the per-persona DM cache. */
export interface PersonaDestinations {
  /**
   * Post one message to the persona's destination with `client`: the
   * configured channel, or the DM with `dm.contact` (opened on `client` unless
   * cached). The destination is resolved, by the one destination rule over
   * the configuration in effect, synchronously at the call. For a channel
   * destination the post is issued synchronously unless its own-post intent
   * needs to settle first. The operation ends and `onPosted` runs before a
   * success is returned; neither join bookkeeping nor the callback can turn
   * it into a failure. A tracked message cancelled before its Slack call
   * returns `cancelled`, ending its operation unposted. Never rejects.
   */
  post(persona: Persona, client: DestinationSlackClient, message: DestinationMessage, options?: DestinationPostOptions): Promise<DestinationPostResult>
  /**
   * The persona's destination now (`personaDestinationOf`): what a `post` called at the same
   * moment posts to.
   */
  destinationOf(persona: PersonaDestinationFields, audience?: DestinationAudience): string
  /**
   * Why the persona's `dm` destination would be refused now
   * (`dmDestinationRefusal` over the configuration in effect at this call),
   * or undefined.
   */
  refusalOf(persona: PersonaDestinationFields & Pick<Persona, 'dm'>): DmDestinationRefusal | undefined
  /**
   * The setting that names the persona's destination now
   * (`destinationSettingOf`): the one a line naming the destination `destinationOf`
   * gives at the same moment names. Read through `destinationSettingFrom`.
   */
  settingOf(persona: PersonaDestinationFields, audience?: DestinationAudience): DestinationSetting
  /** Drop the persona's cached DM conversation (and any in-flight open's claim to the cache). */
  forget(personaKey: string): void
}

/** One persona's cached DM: the contact it was opened for and the (possibly pending) open. */
interface DmCacheEntry {
  contact: string
  pending: Promise<DmOpenResult>
  deadline: number
  waiters: number
  opened: boolean
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** The resolved fields the one destination rule reads. */
export type PersonaDestinationFields = Pick<Persona, 'permission_prompts'>

/** The required common permission destination in strict and open modes. */
export function personaDestinationOf(persona: PersonaDestinationFields): string {
  return persona.permission_prompts
}

/** The single permission-destination setting in both modes. */
export function destinationSettingOf(): DestinationSetting {
  return DECLARATIVE_DESTINATION_SETTING
}

/**
 * The setting in force for `persona`, asked of a resolver
 * (`PersonaDestinations.settingOf`). Every line outside this
 * module that names a destination setting reads it here.
 */
export function destinationSettingFrom(
  destinations: Pick<PersonaDestinations, 'settingOf'>,
  persona: PersonaDestinationFields,
  audience?: DestinationAudience,
): DestinationSetting {
  return destinations.settingOf(persona, audience)
}

/**
 * Resolve a persona's destination through the one destination rule
 * (`personaDestinationOf`): `dm` for the DM destination, else
 * the channel it names. Pure.
 */
function resolvePersonaDestination(persona: PersonaDestinationFields): PersonaDestination {
  const destination = personaDestinationOf(persona)
  if (destination === DM_DESTINATION) return { kind: 'dm' }
  return { kind: 'channel', channelId: destination }
}

/**
 * Why the persona's `dm` destination must not be opened (DMs off, or no
 * contact), or undefined when it may be, or when the destination is a
 * channel. The destination comes from the one destination rule
 * (`personaDestinationOf`). Pure.
 */
export function dmDestinationRefusal(
  config: DestinationConfig,
  persona: PersonaDestinationFields & Pick<Persona, 'dm'>,
): DmDestinationRefusal | undefined {
  if (personaDestinationOf(persona) !== DM_DESTINATION) return undefined
  if (!persona.dm.enabled) return 'dm_disabled'
  if (!persona.dm.contact) return 'no_dm_contact'
  return undefined
}

/** The setting a refusal names, for log lines: `dm.enabled is not true` or `dm.contact is not set`. */
export function describeDmDestinationRefusal(reason: DmDestinationRefusal): string {
  return reason === 'dm_disabled' ? 'dm.enabled is not true' : 'dm.contact is not set'
}

/**
 * Map an unknown Slack error to a stable error-class string (, the
 * trail's `error` field). Slack platform errors expose `data.error` (e.g.
 * `channel_not_found`); other errors collapse to short class labels.
 */
export function classifySlackError(err: unknown): string {
  if (err !== null && typeof err === 'object') {
    const data = (err as { data?: unknown }).data
    if (data !== null && typeof data === 'object') {
      const e = (data as { error?: unknown }).error
      if (typeof e === 'string' && e.length > 0) return e
    }
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') return 'aborted'
    return 'network_error'
  }
  return 'unknown_error'
}

/**
 * The token-safe tail of a failed-destination log line: for a thrown value,
 * `describeSlackCallFailure` (` (reason=<reason>): <description>`); for an
 * open that returned no conversation ID, ` (reason=no_conversation_id)`.
 */
export function describeDestinationFailure(failure: DestinationFailure): string {
  return failure.error !== undefined ? describeSlackCallFailure(failure.error) : ` (reason=${failure.code})`
}

/**
 * A token-safe cause for a failed destination post, for a record naming what
 * failed. A failed post is `describeThrownValue` of the rejection. A failed
 * open is `conversations.open code=<code>` (`unknown_error` when the code is
 * not a short identifier), then `: <describeThrownValue>` when the open threw
 * (not for `no_conversation_id`).
 */
export function describeDestinationFailureCause(failure: DestinationFailure): string {
  if (failure.step === 'chat.postMessage') return describeThrownValue(failure.error)
  const head = `conversations.open code=${safeFailureCode(failure.code)}`
  return 'error' in failure ? `${head}: ${describeThrownValue(failure.error)}` : head
}

/**
 * A failure's code when it is a short identifier (`isSafeIdentifier`), else
 * `unknown_error`: the form a log line or a trail event may carry. Pure.
 */
export function safeFailureCode(code: string): string {
  return isSafeIdentifier(code) ? code : 'unknown_error'
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/** Build a destination resolver with an empty per-persona DM cache. */
export function createPersonaDestinations(deps: PersonaDestinationsDeps): PersonaDestinations {
  const clock = deps.clock ?? SYSTEM_PERSONA_CONNECTION_CLOCK
  const dmCache = new Map<string, DmCacheEntry>()

  function destinationOf(persona: PersonaDestinationFields, audience?: DestinationAudience): string {
    if (audience === 'box-admin') return deps.getPersonaConfig()?.box_admin_channel ?? 'unset'
    return personaDestinationOf(persona)
  }

  function refusalOf(persona: PersonaDestinationFields & Pick<Persona, 'dm'>): DmDestinationRefusal | undefined {
    return dmDestinationRefusal(deps.getPersonaConfig(), persona)
  }

  function settingOf(persona: PersonaDestinationFields, audience?: DestinationAudience): DestinationSetting {
    if (audience === 'box-admin') return 'box_admin_channel'
    return destinationSettingOf()
  }

  /**
   * The persona's cache entry for its DM with its current contact, opening it
   * on `client` unless cached; or the logged refusal, naming the destination
   * setting in force under `config`. Never throws.
   */
  function dmEntry(
    config: DestinationConfig,
    persona: Persona,
    client: DestinationSlackClient,
  ): DmCacheEntry | DestinationRefused {
    const refusal = dmDestinationRefusal(config, persona)
    if (refusal) {
      deps.log(
        `[slack] persona-destination: ${renderPersonaRef(persona.name, persona.key)} has ` +
          `${destinationSettingOf()} set to "${DM_DESTINATION}" but ${describeDmDestinationRefusal(refusal)} — ` +
          'no DM opened and nothing posted',
      )
      return { outcome: 'refused', reason: refusal }
    }
    const contact = persona.dm.contact!
    const cached = dmCache.get(persona.key)
    if (cached && cached.contact === contact) return cached
    const entry: DmCacheEntry = {
      contact, deadline: clock.now() + DM_OPEN_TIMEOUT_MS,
      pending: openDm(client, contact), waiters: 0, opened: false,
    }
    dmCache.set(persona.key, entry)
    // A failed open is never cached; a forget or a newer open meanwhile keeps its own entry.
    void entry.pending.then((result) => {
      if (result.outcome !== 'opened' && dmCache.get(persona.key) === entry) dmCache.delete(persona.key)
    })
    return entry
  }

  /** Release only this consumer; an abandoned open has no claim on a newer cache entry. */
  function waitForDm(key: string, entry: DmCacheEntry, signal?: AbortSignal): Promise<DmOpenResult | { outcome: 'cancelled' }> {
    if (entry.opened) return entry.pending
    entry.waiters += 1
    return new Promise(resolve => {
      let settled = false
      let timer: ReturnType<PersonaConnectionClock['setTimeout']>
      const finish = (result: DmOpenResult | { outcome: 'cancelled' }) => {
        if (settled) return
        settled = true
        clock.clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (result.outcome === 'opened') entry.opened = true
        entry.waiters -= 1
        if (entry.waiters === 0 && !entry.opened && dmCache.get(key) === entry) dmCache.delete(key)
        resolve(result)
      }
      const cancel = () => finish({ outcome: 'cancelled' })
      timer = clock.setTimeout(() => finish({ outcome: 'failed', step: 'conversations.open', code: 'timeout' }),
        Math.max(0, entry.deadline - clock.now()))
      signal?.addEventListener('abort', cancel, { once: true })
      // openDm catches Slack rejections. A late result cannot re-acquire the
      // cache, post a cancelled message or settle this consumer a second time.
      void entry.pending.then(finish)
      if (signal?.aborted) cancel()
    })
  }

  // The channel path posts synchronously unless an intent append must settle;
  // a post with no intent wait can overtake one that is waiting.
  async function post(
    persona: Persona,
    client: DestinationSlackClient,
    message: DestinationMessage,
    options?: DestinationPostOptions,
  ): Promise<DestinationPostResult> {
    const cancelled = () => message.tracking?.signal.aborted || message.tracking?.canPost() === false
    if (message.tracking?.signal.aborted) return { outcome: 'cancelled' }
    // One read of the configuration in effect for the whole attempt.
    const config = deps.getPersonaConfig()
    // An unset or identical additional channel consumes this copy without
    // posting twice. Held copies resolve the current applied setting again.
    const admin = message.audience === 'box-admin' ? config?.box_admin_channel : undefined
    if (message.audience === 'box-admin' && (!admin || admin === personaDestinationOf(persona))) return { outcome: 'cancelled' }
    const destination: PersonaDestination = admin ? { kind: 'channel', channelId: admin } : resolvePersonaDestination(persona)
    let channelId: string
    // The cache entry the post used, so a stale-conversation failure drops
    // that entry only, never a newer one.
    let used: DmCacheEntry | undefined
    if (destination.kind === 'channel') {
      channelId = destination.channelId
    } else {
      const entry = dmEntry(config, persona, client)
      if ('outcome' in entry) return entry
      used = entry
      const opened = await waitForDm(persona.key, entry, message.tracking?.signal)
      if (message.tracking?.signal.aborted) return { outcome: 'cancelled' }
      if (opened.outcome !== 'opened') return opened
      channelId = opened.channelId
    }
    const args: {
      channel: string
      text: string
      blocks?: never
      metadata: { event_type: typeof SERVER_POST_EVENT_TYPE; event_payload: Record<string, never> }
    } = { channel: channelId, text: message.text, metadata: { event_type: SERVER_POST_EVENT_TYPE, event_payload: {} } }
    if (message.blocks !== undefined) args.blocks = message.blocks as never
    let op: OwnPostStart | undefined
    if (options?.surface !== undefined) {
      try {
        op = deps.ownPosts?.start(persona.key, options.surface, { channel: channelId }, { kind: 'text', text: message.text })
        if (op?.ready) await op.ready
      } catch { /* join bookkeeping cannot turn a post into a failure */ }
    }
    // No await between this exact-message/lifecycle check and the Slack call:
    // a save while the post waited for its intent drops it unposted.
    if (cancelled()) {
      if (options?.surface !== undefined) {
        try {
          deps.ownPosts?.end(op?.operation, { kind: 'failed', code: OWN_POST_CANCELLED })
        } catch { /* join bookkeeping cannot turn a post into a failure */ }
      }
      return { outcome: 'cancelled' }
    }
    let response: unknown
    try {
      response = await client.chat.postMessage(args)
    } catch (err) {
      if (options?.surface !== undefined) {
        try {
          deps.ownPosts?.end(op?.operation, ownPostAnswerOfError(err))
        } catch { /* join bookkeeping cannot turn a post into a failure */ }
      }
      const failure = classifySlackWriteFailure(err)
      if (failure.kind === 'unknown') {
        // Retain the original place like a terminal notice without a ts.
        // onPosted in options is different: it confirms a prompt, and must
        // not run for an unknown attempt (A2 may derive that prompt again).
        const ownPost = options?.surface !== undefined && deps.ownPosts
          ? { key: persona.key, surface: options.surface, observer: deps.ownPosts } : undefined
        try { message.tracking?.onPosted({ client, channelId, ts: undefined, ...(ownPost ? { ownPost } : {}) }) } catch { /* tracking cannot change uncertainty */ }
        return { outcome: 'unknown', step: 'chat.postMessage', code: 'outcome_unknown', channelId, error: err }
      }
      const code = classifySlackError(err)
      if (used && code === CHANNEL_NOT_FOUND_ERROR && dmCache.get(persona.key) === used) dmCache.delete(persona.key)
      try { message.tracking?.onPostFailed?.() } catch { /* reporting cannot change the Slack outcome */ }
      return { outcome: 'failed', step: 'chat.postMessage', code, channelId, error: err }
    }
    if (options?.surface !== undefined) {
      try {
        deps.ownPosts?.end(op?.operation, ownPostAnswerOfPost(channelId, response))
      } catch { /* join bookkeeping cannot turn a post into a failure */ }
    }
    const ts = (response as { ts?: unknown } | undefined)?.ts
    const posted: DestinationPosted = { outcome: 'posted', channelId, ts: typeof ts === 'string' && ts !== '' ? ts : undefined }
    const ownPost = options?.surface !== undefined && deps.ownPosts ? { key: persona.key, surface: options.surface, observer: deps.ownPosts } : undefined
    try { message.tracking?.onPosted({ client, channelId, ts: posted.ts, ...(ownPost ? { ownPost } : {}) }) } catch { /* reporting cannot change a successful post */ }
    try { options?.onPosted?.({ ...posted }) } catch { /* nor can the caller's success bookkeeping */ }
    return posted
  }

  function forget(personaKey: string): void {
    dmCache.delete(personaKey)
  }

  return { post, destinationOf, refusalOf, settingOf, forget }
}

/** `conversations.open` with one user on the persona's client. Never rejects. */
async function openDm(client: DestinationSlackClient, contact: string): Promise<DmOpenResult> {
  try {
    const response = await client.conversations.open({ users: contact })
    const id = response.channel?.id
    if (typeof id === 'string' && id !== '') return { outcome: 'opened', channelId: id }
    return { outcome: 'failed', step: 'conversations.open', code: NO_CONVERSATION_ID_CODE }
  } catch (err) {
    return { outcome: 'failed', step: 'conversations.open', code: classifySlackError(err), error: err }
  }
}
