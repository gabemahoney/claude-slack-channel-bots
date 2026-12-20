/**
 * persona-destination-hold.ts — Hold and retry a persona's permission prompts
 * and server notices while its destination fails.
 *
 * A post to a persona's destination (`persona-destination.ts`) can fail: the
 * app was not re-installed with `im:write`, so `conversations.open` answers
 * `missing_scope`; the bot is not in the channel (`not_in_channel`), a
 * destination channel the app was never invited to included, in either
 * mode; Slack cannot be reached. Such a failure is a destination failure
 * and opens an episode for the persona/audience. While the episode is open
 * that audience is held: nothing is attempted for it before its next retry is due,
 * on its own schedule (5 s doubling to 300 s, no give-up, never
 * shorter than a `retryAfter` the error carries). Nothing is lost and nothing
 * is spammed.
 *
 * Which failures hold the persona:
 * - every failure of the open (`conversations.open`, including an open that
 *   returns no conversation ID), and every failure of the post
 *   (`chat.postMessage`) except a payload error specific to one message
 *   (`MESSAGE_PAYLOAD_ERRORS`: `invalid_blocks`, `msg_too_long`, …). So
 *   `missing_scope`, `not_in_channel`, `channel_not_found`, `is_archived`,
 *   any other definite conversation or permission error are held and retried.
 *   A post with unknown outcome is consumed like a notice posted without a
 *   ts, never queued or replayed; it neither opens nor clears an episode.
 *   Re-derived permission prompts deliberately try again on a later tick
 *   (A2); they do not use the notice FIFO. A timed-out open remains retryable
 *   because no message has yet been sent.
 * - A payload error is not a destination failure (`isDestinationFailure`): it
 *   neither opens nor extends an episode and never holds the persona's other
 *   prompts and notices. The item follows its per-item handling: a prompt is
 *   logged once by the poller and never posted again as it was (its next
 * attempt posts a short prompt in its place); a notice is handed to
 *   its failure callback and dropped (it would fail the same way again).
 * - A refusal (a `dm` destination with DMs off or no contact, which the loader
 *   rejects) makes no Slack call and is not a failure; the resolver logs it.
 *
 * Two ways in:
 * - Re-derived items (the poller's prompts and its stuck-prompt warning) ask
 *   `begin(key)` for an attempt. It answers "not now" (undefined) while the
 *   persona is held and its retry is not due, or while a retry for it is in
 *   flight (the in-flight guard: at most one retry at a time, and an attempt
 *   can take about 30 min, see below). Otherwise the attempt posts through
 *   the resolver and reports its own outcome. Nothing is queued: the poller
 *   derives the prompt again on a later tick.
 * - Notices are handed over with `deliver`. A persona that is not held (no
 *   episode open, no notice waiting) has the notice attempted at once, with
 *   the channel post issued before `deliver` first yields unless its
 *   own-post intent needs to settle first. Otherwise the notice
 *   joins the persona's FIFO of held notices, behind the earlier ones, and
 *   nothing is attempted. When the persona's retry is due its own timer
 *   attempts the held notices in order, one at a time: the first failure
 *   stops it and reschedules; once one is posted the rest follow. A success
 *   reported by a re-derived item also ends the episode, and the held notices
 *   are then attempted at once, in order, with no wait for a timer.
 *
 * Ordinary prompts/notices share one retry entry per persona. The
 * Handover held onset/clear copies and unclean-stop Thread Memory notices
 * use a separate box-admin entry, resolved from box_admin_channel through
 * the same resolver. Both entries share the unchanged aggregate
 * MAX_HELD_NOTICES_PER_PERSONA cap; the oldest notice
 * not being attempted in either entry is evicted. Each retains its own retry
 * schedule, so a failed box-admin copy cannot block ordinary notices.
 *
 * Every attempt resolves the persona, its client and its audience's destination at that
 * moment (`getPersona`, `clientFor`, the resolver), never from a value
 * captured when the notice was held or the episode opened, so a destination
 * or contact changed while a notice waits is honoured. Every destination this
 * module names or compares comes from the shared resolver: normally
 * `personaDestinationOf`, or the narrow box-admin exception above, over the
 * configuration in effect, asked of the resolver (`destinations.destinationOf`)
 * for the persona of that attempt in the same step as its post, together with the setting in force that names it
 * (`destinationSettingFrom`). So after a confirmed switch
 * change, which runs no lifecycle operation, held notices are retried at the
 * destination of the mode in force, as after an in-place change of the
 * destination setting; nothing here reads a destination
 * setting or the switch itself. A retry that comes due while the persona
 * has no client (it is not up) keeps it held and waits again, with no line;
 * one whose persona or client lookup throws waits again the same way, with
 * one line per run of such throws (never a restart at once). A persona no
 * longer applied when its retry comes due has its held notices dropped with
 * one line.
 *
 * Episodes:
 * - An episode opens at the first destination failure when none is open, with
 *   one `persona-destination-failed` line (`formatPersonaDiagnostic`, its
 *   cause `destinationFailedCause`) naming the persona (JSON-quoted name, key
 *   beside it, `personas[i]`), the destination (`destination=` the channel
 *   ID, or `dm`), the failed step and the
 *   Slack error code; for `missing_scope` on the open it names the `im:write`
 *   scope and says the app must be re-installed to gain it.
 * - A failed retry advances the schedule and logs nothing, unless it failed at
 *   a destination no line of the open episode has named yet: then it logs one
 *   fresh opening line for that destination, once per distinct destination
 *   per episode. An episode tracks the destinations it has named by setting
 *   and value together, so this covers an in-place change of the destination
 *   setting and a confirmed switch change alike, the latter even when both
 * modes' settings hold the same value.
 * - A failure from an attempt that started before the last episode change
 *   (an episode opened or closed since; e.g. the notifier's concurrent flush,
 *   all waiting on one DM open, or a slow post that fails after a retry has
 *   ended the episode) is stale: it logs nothing, opens no episode and does
 *   not advance the schedule. Its notice is re-queued in submission order
 *   (under the one episode line, or attempted again at once when no episode
 *   is open, so a genuine failure then opens one). A success from an attempt
 *   that started before the open episode opened changes nothing either: it is
 *   older evidence than the failure that opened the episode.
 * - The first successful retry ends the episode with one cleared line (the
 *   same class label, the cause `destinationClearedCause`, starting
 *   `cleared:` as the other persona lines' clears do, naming the destination
 *   that post went to with the setting in force at that post) and resets the
 *   schedule; a later failure opens a new episode and logs again.
 * - Nothing is logged per attempt. The code is copied only when it is a short
 *   identifier (`safeFailureCode`); nothing else from the thrown value reaches
 *   a line, so no token value can.
 *
 * Held notices are capped at `MAX_HELD_NOTICES_PER_PERSONA` per persona: past
 * it the oldest held notice (not one being attempted) is dropped with one
 * line and never posted. Prompts are never queued here, so the cap never
 * drops a prompt.
 *
 * Timers: each audience's timer exists only while it has held notices and is
 * waiting for its retry; re-derived items compare the clock with the due
 * time, so a hold used only by the poller never creates a timer. Every timer
 * callback catches its own errors. `cancel(key)` drops the persona's held
 * notices, clears its timer and closes its episode (the persona's teardown); an
 * attempt in flight then changes nothing. `cancelAll()` cancels every persona
 * (shutdown). Neither posts what it drops; each logs one line per persona
 * that had notices held (`hold cancelled` / `shutting down`), none otherwise.
 *
 * A re-derived attempt must end: `post` settles it even when the resolver
 * throws, and a caller that throws before posting must `release` it (a
 * `finally`), or the persona would stay held with no timer.
 *
 * The long-lived client stops coded transport/HTTP retries for writes, so
 * uncertain posts reach this hold after their first failed attempt. It still
 * waits/retries valid 429 responses under the SDK budget. Scoped read-only
 * calls retain their default retry policy. Definite platform errors reach
 * the hold directly. Unknown notices must never enter destination backoff.
 *
 * Per persona/audience: each entry has its own schedule, FIFO,
 * timer and in-flight guard, with the shared per-persona cap; nothing spans
 * two personas, so one persona's
 * episode never delays, holds or logs for another.
 *
 * Pure module: no module-scope state, no I/O of its own and
 * nothing runs at import; building a hold starts no timer. The resolver, the
 * persona and client lookups, the clock and the logger are injected.
 *
 * SPDX-License-Identifier: MIT
 */

import type { Persona } from './config.ts'
import { describeThrownValue } from './persona-connection-errors.ts'
import { SYSTEM_PERSONA_CONNECTION_CLOCK, type PersonaConnectionClock } from './persona-connections.ts'
import {
  DM_OPEN_SCOPE,
  MISSING_SCOPE_ERROR,
  destinationSettingFrom,
  safeFailureCode,
  type DestinationAudience,
  type DestinationFailure,
  type DestinationMessage,
  type DestinationPostOptions,
  type DestinationPostResult,
  type DestinationSetting,
  type DestinationSlackClient,
  type DestinationStep,
  type PersonaDestinations,
} from './persona-destination.ts'
import { PERSONA_DESTINATION_FAILED, formatPersonaDiagnostic } from './persona-diagnostics.ts'
import { renderPersonaRef } from './persona-identity.ts'
import { PERSONA_RETRY_BASE_S, createPersonaRetrySchedule, type PersonaRetrySchedule } from './persona-retry-schedule.ts'
import { slackRetryAfterSeconds } from './persona-slack-validation.ts'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Most notices held for one persona: by the notifier while the
 * persona's client is not validated, and by the destination hold while its
 * destination fails. Past it the oldest held notice is dropped with a log
 * line, so a queue keeps the most recent notices and a persona that is broken,
 * retrying or refused for a long time holds a bounded amount.
 */
export const MAX_HELD_NOTICES_PER_PERSONA = 20

/**
 * `chat.postMessage` errors about the message itself, not the destination:
 * the same message fails the same way wherever and whenever it is posted.
 * They never open or extend an episode.
 */
export const MESSAGE_PAYLOAD_ERRORS: ReadonlySet<string> = new Set([
  'invalid_blocks',
  'invalid_blocks_format',
  'msg_too_long',
  'msg_blocks_too_long',
  'no_text',
  'too_many_attachments',
  'invalid_attachments',
  'attachment_payload_limit_exceeded',
  'invalid_metadata_format',
  'invalid_metadata_schema',
  'metadata_too_large',
])

/** Every notice the hold posts is a notice-surface own post. */
const NOTICE_POST: DestinationPostOptions = { surface: 'notice' }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What a notice's failure callback learns about one failed attempt. */
export interface HoldNoticeFailureInfo {
  /** True at the notice's first failed attempt only. */
  first: boolean
  /**
   * True when the notice stays held for a retry (a destination failure);
   * false when it is dropped (a failure specific to it, `MESSAGE_PAYLOAD_ERRORS`).
   */
  held: boolean
}

/** A notice handed to the hold. */
export interface HoldNotice {
  /** The message to post: the notice text as posted. */
  message: DestinationMessage
  /** One line naming the notice (its first line), for the dropped-notice lines. */
  summary: string
  /** Called after each failed attempt of this notice. Its throw is logged, never propagated. */
  onAttemptFailed?(failure: DestinationFailure, info: HoldNoticeFailureInfo): void
}

/**
 * One gated attempt for a re-derived item. Use it once: `post`, or `release`
 * when nothing is posted after all. Callers release in a `finally`: a release
 * after `post` (or a second release) is a no-op, and an attempt never ended
 * leaves a retrying persona held for good.
 */
export interface HoldAttempt {
  /**
   * Post through the resolver and report the outcome to the hold; resolves
   * with the resolver's result. `options` reach the resolver, so a success is
   * registered before the hold's own bookkeeping, whose faults never hide it.
   * Never rejects while the resolver keeps its never-rejects contract; the
   * attempt ends even if it does not.
   */
  post(persona: Persona, client: DestinationSlackClient, message: DestinationMessage, options?: DestinationPostOptions): Promise<DestinationPostResult>
  /** Give the attempt back without posting (no client after all). */
  release(): void
}

/** A read-only view of one persona's hold, for tests and diagnostics. */
export interface PersonaDestinationHoldView {
  /** True while an episode is open. */
  held: boolean
  /** Notices waiting in the persona's FIFO. */
  heldNotices: number
  /** When the next retry is due (clock milliseconds) while an episode is open, else undefined. */
  nextDueAt: number | undefined
}

/** Dependencies injected into `createPersonaDestinationHold`. */
export interface PersonaDestinationHoldDeps {
  /** The destination resolver every attempt posts through (the one shared instance in production). */
  destinations: PersonaDestinations
  /** The applied persona with this key, or undefined; read at each held-notice retry. */
  getPersona(key: string): Persona | undefined
  /** The persona's client, or undefined while it is not up; read at each held-notice retry. */
  clientFor(key: string): DestinationSlackClient | undefined
  /** Clock and timers; defaults to the real ones. */
  clock?: PersonaConnectionClock
  /** Writes one `[slack]` server-log line. */
  log(line: string): void
}

/** A destination hold: per-persona episodes, retries and held notices. */
export interface PersonaDestinationHold {
  /**
   * Ask to attempt a re-derived item for the persona now: an attempt, or
   * undefined while the persona is held and its retry is not due or a retry
   * for it is in flight.
   */
  begin(key: string): HoldAttempt | undefined
  /**
   * Hand over one notice for the persona, whose client the caller has just
   * read. Attempted at once when the persona is not held (a channel post
   * waits only for its own-post intent); held otherwise. Resolves once the immediate
   * attempt settles, or at once when the notice is held. Never rejects.
   */
  deliver(persona: Persona, client: DestinationSlackClient, notice: HoldNotice): Promise<void>
  /**
   * Drop the persona's held notices, clear its timer and close its episode.
   * Logs one `hold cancelled` line when notices were held, none otherwise.
   * Idempotent.
   */
  cancel(key: string): void
  /** Cancel every persona (shutdown): one `shutting down` line per persona that had notices held. */
  cancelAll(): void
  /** Aggregate persona view across audiences; nextDueAt is the earliest retry. */
  view(key: string): PersonaDestinationHoldView
}

/**
 * A destination as a `persona-destination-failed` line names it: the setting in force and its value, both read for the attempt in
 * the same step as its post.
 */
export interface NamedDestination {
  /** The setting that names the destination in the mode in force (`destinationSettingOf`). */
  setting: DestinationSetting
  /** The destination (`personaDestinationOf`): a channel ID, or `dm`. */
  destination: string
}

/** The failed step and the Slack error code a `persona-destination-failed` line names. */
export interface DestinationFailedAt {
  step: DestinationStep
  /** The Slack error code; written only when it is a short identifier (`safeFailureCode`). */
  code: string
}

/** A timer handle, boxed so any value the clock returns (even `undefined`) is a handle. */
interface TimerBox {
  handle: unknown
}

/**
 * An open episode: what its lines name, copied from the failure that opened
 * it, or from the latest one at a destination not yet named in the episode.
 */
interface OpenEpisode {
  name: string
  index: number
  /** The destination, with the setting in force, that the episode's latest opening line named. */
  at: NamedDestination
  step: DestinationStep
  code: string
  /**
   * Every destination an opening line of this episode has named, by setting
   * and value together (`namedKey`), so a switch change that keeps the value
   * counts as a destination not yet named too.
   */
  named: Set<string>
}

/** A notice in a persona's FIFO. */
interface QueuedNotice {
  /** Submission order across the hold, so re-queued notices keep it. */
  seq: number
  notice: HoldNotice
  /** Set once the notice has failed an attempt (its callback's `first`). */
  failed: boolean
  unwatch?: () => void
}

/** One persona/audience retry entry. Ordinary prompts/notices share the default
 * entry; box-admin copies cannot block it. Neither entry spans personas. */
interface HoldEntry {
  readonly key: string
  readonly id: string
  readonly schedule: PersonaRetrySchedule
  episode: OpenEpisode | undefined
  /**
   * Bumped whenever an episode opens or closes, so an attempt knows whether
   * it started in the episode that is open when it settles.
   */
  generation: number
  /** When the next retry is due, while an episode is open. */
  dueAt: number
  /** The wait last taken from the schedule, reused when a retry finds no client. */
  delayMs: number
  /** A retry (an attempt made while held) or a held-notice attempt is in flight. */
  inFlight: boolean
  /** The notice being attempted by the drain, which the cap never drops. */
  attempting: QueuedNotice | undefined
  /** The held notices are being attempted in order. */
  draining: boolean
  readonly notices: QueuedNotice[]
  timer: TimerBox | undefined
  /** The persona's name as last handed over with a notice, for the cancel lines. */
  name: string | undefined
  /** A held-notice retry found the persona or client lookup throwing; cleared by a lookup that returns. */
  lookupFailing: boolean
}

/** How a settled attempt counts. */
type SettledAs = 'posted' | 'unknown' | 'refused' | 'payload' | 'destination'

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Whether a failed open or post is a destination failure (held and retried):
 * every open failure, and every post failure except a payload error specific
 * to the message (`MESSAGE_PAYLOAD_ERRORS`). Pure.
 */
export function isDestinationFailure(failure: Pick<DestinationFailure, 'step' | 'code'>): boolean {
  return failure.step !== 'chat.postMessage' || !MESSAGE_PAYLOAD_ERRORS.has(failure.code)
}

/** How a result counts, without the episode bookkeeping. Pure. */
function settledAs(result: DestinationPostResult): SettledAs {
  if (result.outcome === 'unknown') return 'unknown'
  if (result.outcome === 'posted') return 'posted'
  if (result.outcome === 'refused' || result.outcome === 'cancelled') return 'refused'
  return isDestinationFailure(result) ? 'destination' : 'payload'
}

/**
 * The `destination=` field of a `persona-destination-failed` line:
 * `destination=<value>`. Pure.
 */
function destinationField(at: NamedDestination): string {
  return `destination=${at.destination}`
}

/**
 * The cause of a `persona-destination-failed` opening line: the failed step,
 * `destination=<value>` and the Slack error code, then that the persona's
 * prompts and notices are held. For `missing_scope` on the open it names the
 * `im:write` scope and says the app must be re-installed to gain it. A code
 * that is not a short identifier is written `unknown_error`
 * (`safeFailureCode`). Pure.
 */
export function destinationFailedCause(at: NamedDestination, failure: DestinationFailedAt): string {
  const code = safeFailureCode(failure.code)
  const scope = failure.step === 'conversations.open' && code === MISSING_SCOPE_ERROR
    ? ` — the Slack app lacks the ${DM_OPEN_SCOPE} scope: re-install the app with ${DM_OPEN_SCOPE} to grant it`
    : ''
  return `${failure.step} failed for ${destinationField(at)} with error ${code}${scope}; ` +
    (at.setting === 'box_admin_channel' ? 'holding its box-admin notices and retrying with backoff' : 'holding its permission prompts and notices and retrying with backoff')
}

/**
 * The cause of a `persona-destination-failed` cleared line: `cleared:`, the destination that accepted the
 * post with the setting in force at that post (as `destinationFailedCause`
 * writes it), and the step and code of the failure the episode last named
 * (`was`). Pure.
 */
export function destinationClearedCause(at: NamedDestination, was: DestinationFailedAt): string {
  return `cleared: ${destinationField(at)} accepts posts again ` +
    `(was ${was.step} error ${safeFailureCode(was.code)}); delivering what was held`
}

/**
 * The line when settling an attempt throws; the attempt keeps its result's
 * classification. `description` is `describeThrownValue` of the thrown value. Pure.
 */
export function buildHoldSettleFailedLine(key: string, description: string): string {
  return `[slack] persona-destination-hold: settling an attempt failed for persona=${key}: ${description}`
}

/** The key under which an episode tracks a named destination: its setting and value together. Pure. */
function namedKey(at: NamedDestination): string {
  return `${at.setting}\u0000${at.destination}`
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/** Build a destination hold with no persona held and no timer. */
export function createPersonaDestinationHold(deps: PersonaDestinationHoldDeps): PersonaDestinationHold {
  const clock = deps.clock ?? SYSTEM_PERSONA_CONNECTION_CLOCK
  const entries = new Map<string, HoldEntry>()
  let nextSeq = 0

  function entryFor(key: string, audience?: DestinationAudience): HoldEntry {
    const id = audience === 'box-admin' ? `${key}\u0000box-admin` : key
    let entry = entries.get(id)
    if (!entry) {
      entry = {
        key, id,
        schedule: createPersonaRetrySchedule(),
        episode: undefined,
        generation: 0,
        dueAt: 0,
        delayMs: PERSONA_RETRY_BASE_S * 1000,
        inFlight: false,
        attempting: undefined,
        draining: false,
        notices: [],
        timer: undefined,
        name: undefined,
        lookupFailing: false,
      }
      entries.set(id, entry)
    }
    return entry
  }

  /** False once the entry was cancelled (and possibly replaced): its late outcomes change nothing. */
  function isCurrent(entry: HoldEntry): boolean {
    return entries.get(entry.id) === entry
  }

  function isHeld(entry: HoldEntry): boolean {
    return entry.episode !== undefined && (entry.inFlight || clock.now() < entry.dueAt)
  }

  /**
   * The destination an attempt posts to, with the setting that names it: the
   * one destination rule over the configuration in effect
   * (`destinations.destinationOf`) and the setting in force
   * (`destinationSettingFrom`), read in the same synchronous
   * step as the resolver's `post` that follows, so they name the destination
   * that post resolves, in the mode in force at that moment.
   */
  function attemptDestination(persona: Persona, message: DestinationMessage): NamedDestination {
    return {
      setting: destinationSettingFrom(deps.destinations, persona, message.audience),
      destination: deps.destinations.destinationOf(persona, message.audience),
    }
  }

  // -------------------------------------------------------------------------
  // Episodes
  // -------------------------------------------------------------------------

  /**
   * Account one settled attempt that started at generation `started` and
   * posted to `at` (`attemptDestination`): open, advance or close the
   * episode. Returns how the attempt counts.
   */
  function settle(
    entry: HoldEntry,
    started: number,
    persona: Persona,
    at: NamedDestination,
    result: DestinationPostResult,
  ): SettledAs {
    const current = entry.episode !== undefined && started === entry.generation
    // Consume uncertainty without asserting recovery or starting another
    // attempt. An existing episode still governs the persona's other work.
    if (result.outcome === 'unknown') return 'unknown'
    if (result.outcome === 'posted') {
      if (current) closeEpisode(entry, at)
      return 'posted'
    }
    if (result.outcome === 'refused' || result.outcome === 'cancelled' || !isDestinationFailure(result)) return settledAs(result)
    // Stale: the episode opened or closed since this attempt started, so the
    // failure is older evidence than that change. Log nothing, schedule
    // nothing; the caller re-queues a notice and `ensureProgress` retries it.
    if (started !== entry.generation) return 'destination'
    if (entry.episode === undefined) openEpisode(entry, persona, at, result)
    else {
      // The destination in force changed while the episode is open: an
      // in-place change of the destination setting, or a confirmed switch
      // change that put the other mode's setting in force. Name the setting and value now in force once, in a
      // fresh opening line.
      scheduleRetry(entry, result)
      if (!entry.episode.named.has(namedKey(at))) nameDestination(entry, entry.episode, persona, at, result)
    }
    return 'destination'
  }

  /**
   * `settle`, whose logging faults cannot change how a result counts: a
   * confirmed post stays posted, and the episode state is updated before any
   * line is written.
   */
  function settleSafely(
    entry: HoldEntry,
    started: number,
    persona: Persona,
    at: NamedDestination,
    result: DestinationPostResult,
  ): SettledAs {
    try {
      return settle(entry, started, persona, at, result)
    } catch (err) {
      try {
        deps.log(buildHoldSettleFailedLine(entry.key, describeThrownValue(err)))
      } catch { /* the outcome below stands */ }
      return settledAs(result)
    }
  }

  function openEpisode(entry: HoldEntry, persona: Persona, at: NamedDestination, failure: DestinationFailure): void {
    const episode: OpenEpisode = {
      name: persona.name,
      index: persona.index,
      at,
      step: failure.step,
      code: safeFailureCode(failure.code),
      named: new Set([namedKey(at)]),
    }
    entry.episode = episode
    entry.generation += 1
    scheduleRetry(entry, failure)
    logOpening(entry, episode)
  }

  /** Copy a failure at a destination not yet named in the open episode into it and log its opening line. */
  function nameDestination(
    entry: HoldEntry,
    episode: OpenEpisode,
    persona: Persona,
    at: NamedDestination,
    failure: DestinationFailure,
  ): void {
    episode.name = persona.name
    episode.index = persona.index
    episode.at = at
    episode.step = failure.step
    episode.code = safeFailureCode(failure.code)
    episode.named.add(namedKey(at))
    logOpening(entry, episode)
  }

  function logOpening(entry: HoldEntry, episode: OpenEpisode): void {
    deps.log(formatPersonaDiagnostic({
      class: PERSONA_DESTINATION_FAILED,
      name: episode.name,
      key: entry.key,
      index: episode.index,
      cause: destinationFailedCause(episode.at, episode),
    }))
  }

  /** Take the next wait from the persona's schedule; the retry is due after it. */
  function scheduleRetry(entry: HoldEntry, failure: DestinationFailure): void {
    entry.delayMs = entry.schedule.nextDelayMs(slackRetryAfterSeconds(failure.error))
    entry.dueAt = clock.now() + entry.delayMs
    clearTimer(entry)
  }

  /**
   * Close the open episode; its cleared line names `at`, the destination the
   * post that ended it went to, with the setting in force at that post.
   */
  function closeEpisode(entry: HoldEntry, at: NamedDestination): void {
    const episode = entry.episode
    if (episode === undefined) return
    entry.episode = undefined
    entry.generation += 1
    entry.schedule.reset()
    entry.delayMs = PERSONA_RETRY_BASE_S * 1000
    clearTimer(entry)
    deps.log(formatPersonaDiagnostic({
      class: PERSONA_DESTINATION_FAILED,
      name: episode.name,
      key: entry.key,
      index: episode.index,
      cause: destinationClearedCause(at, episode),
    }))
  }

  // -------------------------------------------------------------------------
  // Held notices
  // -------------------------------------------------------------------------

  /** Insert in submission order; past the cap, drop (log, never post) the oldest one not being attempted. */
  function enqueue(entry: HoldEntry, queued: QueuedNotice, persona: Pick<Persona, 'name' | 'key'>): void {
    const signal = queued.notice.message.tracking?.signal
    if (signal?.aborted) return
    entry.name = persona.name
    let at = entry.notices.length
    while (at > 0 && entry.notices[at - 1]!.seq > queued.seq) at -= 1
    entry.notices.splice(at, 0, queued)
    if (signal) {
      const cancel = () => {
        removeQueued(entry, queued)
        if (entry.notices.length === 0) clearTimer(entry)
        else ensureProgress(entry)
      }
      signal.addEventListener('abort', cancel, { once: true })
      queued.unwatch = () => signal.removeEventListener('abort', cancel)
    }
    enforcePersonaCap(entry.key, persona)
  }

  function enforcePersonaCap(key: string, persona: Pick<Persona, 'name' | 'key'>): void {
    let count = 0, oldest: { entry: HoldEntry; notice: QueuedNotice } | undefined
    for (const entry of entries.values()) if (entry.key === key) {
      count += entry.notices.length
      const notice = entry.notices.find(queued => queued !== entry.attempting)
      if (notice && (!oldest || notice.seq < oldest.notice.seq)) oldest = { entry, notice }
    }
    if (count <= MAX_HELD_NOTICES_PER_PERSONA || !oldest) return
    removeQueued(oldest.entry, oldest.notice)
    if (oldest.entry.notices.length === 0) clearTimer(oldest.entry)
    deps.log(
      `[slack] persona-destination-hold: more than ${MAX_HELD_NOTICES_PER_PERSONA} notices held for ` +
        `${renderPersonaRef(persona.name, persona.key)} while its destination fails — oldest held notice dropped, ` +
        `not posted: ${oldest.notice.notice.summary}`,
    )
  }

  function removeQueued(entry: HoldEntry, queued: QueuedNotice): void {
    const at = entry.notices.indexOf(queued)
    if (at !== -1) entry.notices.splice(at, 1)
    queued.unwatch?.()
    queued.unwatch = undefined
  }

  /** Run the notice's failure callback, never letting it throw. */
  function noticeFailed(entry: HoldEntry, queued: QueuedNotice, failure: DestinationFailure, held: boolean): void {
    const first = !queued.failed
    queued.failed = true
    try {
      queued.notice.onAttemptFailed?.(failure, { first, held })
    } catch (err) {
      deps.log(`[slack] persona-destination-hold: notice failure callback threw for persona=${entry.key}: ${describeThrownValue(err)}`)
    }
  }

  /**
   * Make sure held notices are on their way: attempted now when no episode
   * holds them, else a timer for the due time. Nothing while the drain runs,
   * a timer is set or a retry is in flight (its outcome calls this again).
   */
  function ensureProgress(entry: HoldEntry): void {
    if (!isCurrent(entry) || entry.notices.length === 0 || entry.draining || entry.timer !== undefined) return
    if (entry.episode === undefined) {
      runDrain(entry)
      return
    }
    if (entry.inFlight) return
    startTimer(entry, Math.max(0, entry.dueAt - clock.now()))
  }

  function startTimer(entry: HoldEntry, delayMs: number): void {
    clearTimer(entry)
    const timer: TimerBox = { handle: undefined }
    entry.timer = timer
    timer.handle = clock.setTimeout(() => {
      if (entry.timer !== timer) return
      entry.timer = undefined
      runDrain(entry)
    }, delayMs)
  }

  function clearTimer(entry: HoldEntry): void {
    const timer = entry.timer
    if (timer === undefined) return
    entry.timer = undefined
    clock.clearTimeout(timer.handle)
  }

  /** Start the drain, catching anything it throws. */
  function runDrain(entry: HoldEntry): void {
    try {
      drain(entry).catch((err) => {
        deps.log(`[slack] persona-destination-hold: retry of held notices failed for persona=${entry.key}: ${describeThrownValue(err)}`)
      })
    } catch (err) {
      deps.log(`[slack] persona-destination-hold: retry of held notices failed for persona=${entry.key}: ${describeThrownValue(err)}`)
    }
  }

  /**
   * Attempt the held notices in order, one at a time, until the FIFO is empty
   * or a destination failure (which opens or advances the episode) stops it.
   * A payload error or a refusal drops that notice and goes on.
   */
  async function drain(entry: HoldEntry): Promise<void> {
    if (entry.draining || !isCurrent(entry)) return
    entry.draining = true
    try {
      while (entry.notices.length > 0 && isCurrent(entry)) {
        if (isHeld(entry)) return
        let persona: Persona | undefined
        let client: DestinationSlackClient | undefined
        try {
          persona = deps.getPersona(entry.key)
          client = persona ? deps.clientFor(entry.key) : undefined
        } catch (err) {
          // A throwing lookup waits like a missing client (never a restart at
          // once, which could spin), with one line per run of failures.
          waitAgain(entry)
          if (!entry.lookupFailing) {
            entry.lookupFailing = true
            deps.log(
              `[slack] persona-destination-hold: persona or client lookup threw for persona=${entry.key}: ` +
                `${describeThrownValue(err)} — held notices wait and retry with backoff`,
            )
          }
          return
        }
        entry.lookupFailing = false
        if (!persona) {
          dropForUnappliedPersona(entry)
          return
        }
        if (!client) {
          // Not up: stay held and wait again, with no line.
          waitAgain(entry)
          return
        }
        const queued = entry.notices[0]!
        const started = entry.generation
        entry.inFlight = true
        entry.attempting = queued
        let at: NamedDestination
        let result: DestinationPostResult
        try {
          at = attemptDestination(persona, queued.notice.message)
          result = await deps.destinations.post(persona, client, queued.notice.message, NOTICE_POST)
        } finally {
          entry.inFlight = false
          entry.attempting = undefined
        }
        // A posted notice leaves the FIFO before any bookkeeping, so nothing can repost it.
        if (result.outcome === 'posted' || result.outcome === 'unknown') removeQueued(entry, queued)
        if (!isCurrent(entry)) return
        if (queued.notice.message.tracking?.signal.aborted) { removeQueued(entry, queued); continue }
        const settled = settleSafely(entry, started, persona, at, result)
        if (settled === 'destination') {
          noticeFailed(entry, queued, result as DestinationFailure, true)
          return
        }
        removeQueued(entry, queued)
        if (settled === 'payload') noticeFailed(entry, queued, result as DestinationFailure, false)
      }
    } finally {
      entry.draining = false
      ensureProgress(entry)
    }
  }

  /** Wait the last wait again (held while an episode is open), then retry the held notices. */
  function waitAgain(entry: HoldEntry): void {
    if (entry.episode !== undefined) entry.dueAt = clock.now() + entry.delayMs
    startTimer(entry, entry.delayMs)
  }

  function dropForUnappliedPersona(entry: HoldEntry): void {
    // Remove both audiences before logging; no second retry can report or post.
    const count = removePersona(entry.key)?.dropped ?? 0
    deps.log(
      `[slack] persona-destination-hold: persona=${entry.key} is no longer applied — ` +
        `${count} held notice(s) dropped, not posted`,
    )
  }

  // -------------------------------------------------------------------------
  // Ways in
  // -------------------------------------------------------------------------

  function begin(key: string): HoldAttempt | undefined {
    const entry = entryFor(key)
    if (isHeld(entry)) return undefined
    const started = entry.generation
    const retry = entry.episode !== undefined
    if (retry) entry.inFlight = true
    let used = false
    const finish = (): boolean => {
      if (used) return false
      used = true
      if (retry) entry.inFlight = false
      return true
    }
    return {
      async post(persona, client, message, options) {
        let at: NamedDestination | undefined
        let result: DestinationPostResult | undefined
        try {
          at = attemptDestination(persona, message)
          result = await deps.destinations.post(persona, client, message, options)
          return result
        } finally {
          // Settled even when the resolver throws, so the in-flight guard never leaks;
          // a settling fault never replaces the resolver's result.
          if (finish() && isCurrent(entry)) {
            try {
              if (at !== undefined && result !== undefined) settleSafely(entry, started, persona, at, result)
            } finally {
              try { ensureProgress(entry) } catch { /* held notices retry on their timer */ }
            }
          }
        }
      },
      release() {
        if (finish()) ensureProgress(entry)
      },
    }
  }

  async function deliver(persona: Persona, client: DestinationSlackClient, notice: HoldNotice): Promise<void> {
    if (notice.message.tracking?.signal.aborted) return
    const entry = entryFor(persona.key, notice.message.audience)
    nextSeq += 1
    const queued: QueuedNotice = { seq: nextSeq, notice, failed: false }
    if (entry.episode !== undefined || entry.notices.length > 0 || entry.draining) {
      enqueue(entry, queued, persona)
      ensureProgress(entry)
      return
    }
    const started = entry.generation
    const at = attemptDestination(persona, notice.message)
    // A channel post is issued now unless the resolver must wait for its own-post intent.
    const result = await deps.destinations.post(persona, client, notice.message, NOTICE_POST)
    if (!isCurrent(entry) || notice.message.tracking?.signal.aborted) return
    const settled = settleSafely(entry, started, persona, at, result)
    if (settled === 'destination') {
      noticeFailed(entry, queued, result as DestinationFailure, true)
      if (!isCurrent(entry)) return
      enqueue(entry, queued, persona)
      ensureProgress(entry)
    } else if (settled === 'payload') {
      noticeFailed(entry, queued, result as DestinationFailure, false)
    }
  }

  /**
   * Forget the persona's entry: drop its held notices, clear its timer, close
   * its episode, with no line. Returns what was dropped, or undefined when
   * nothing was held.
   */
  function remove(key: string): { name: string | undefined, dropped: number } | undefined {
    const entry = entries.get(key)
    if (!entry) return undefined
    entries.delete(key)
    clearTimer(entry)
    const dropped = entry.notices.length
    for (const queued of entry.notices) queued.unwatch?.()
    entry.notices.length = 0
    entry.episode = undefined
    return dropped > 0 ? { name: entry.name, dropped } : undefined
  }

  /** One token-safe line for held notices dropped by a cancel, never posted. */
  function logDropped(why: string, key: string, name: string | undefined, dropped: number): void {
    const ref = name !== undefined ? renderPersonaRef(name, key) : `persona=${key}`
    deps.log(`[slack] persona-destination-hold: ${why} — ${dropped} held notice(s) for ${ref} dropped, not posted`)
  }

  function removePersona(key: string): { name: string | undefined; dropped: number } | undefined {
    let dropped = 0, name: string | undefined
    for (const entry of [...entries.values()]) if (entry.key === key) {
      const gone = remove(entry.id)
      if (gone) { dropped += gone.dropped; name ??= gone.name }
    }
    return dropped ? { name, dropped } : undefined
  }

  function cancel(key: string): void {
    const gone = removePersona(key)
    if (gone) logDropped('hold cancelled', key, gone.name, gone.dropped)
  }

  function cancelAll(): void {
    for (const key of new Set([...entries.values()].map(entry => entry.key))) {
      const gone = removePersona(key)
      if (gone) logDropped('shutting down', key, gone.name, gone.dropped)
    }
  }

  function view(key: string): PersonaDestinationHoldView {
    let held = false, heldNotices = 0, nextDueAt: number | undefined
    for (const entry of entries.values()) if (entry.key === key) {
      heldNotices += entry.notices.length
      if (entry.episode) {
        held = true
        nextDueAt = Math.min(nextDueAt ?? entry.dueAt, entry.dueAt)
      }
    }
    return { held, heldNotices, nextDueAt }
  }

  return { begin, deliver, cancel, cancelAll, view }
}
