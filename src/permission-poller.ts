/**
 * permission-poller.ts — permission-state poller.
 *
 * Every tick, lists live spawns with the cscb service label
 * and reconciles CSCB's live Slack-prompt state against agent-director's
 * `permission_requests` plus undecided, still-open `unproven_requests`.
 * The pending map is keyed on a
 * composite of (instance_id, request_token) so concurrent open
 * requests on the same spawn do not collide. One logical request can have
 * several Slack copies after an unknown post response; a click's complete
 * channel/ts pair discovers that copy for shared verdict rendering.
 * A late post response merges into that entry without replacing its copies
 * or delivery/render state. Forget/teardown and reset invalidate pending
 * registrations, so old asynchronous work cannot recreate forgotten state.
 *
 * Rows are mapped to personas by their `persona` label. A
 * persona's prompts go to its destination through that persona's own Web
 * client (`clientFor`), never to a channel taken from the row: its channel, or
 * its DM with `dm.contact`, opened with `conversations.open` on that client
 * and cached by the destination resolver (`persona-destination.ts`, shared
 * with the per-persona notifier). Which destination that is comes from the
 * one destination rule (`personaDestinationOf`),
 * through the resolver, its DM refusal (`refusalOf`) and the destination
 * hold, with the applied persona read at each attempt. The common
 * `permission_prompts` destination applies in both strict and open modes;
 * the poller reads no destination setting or mode itself. A confirmed
 * destination change affects the next post. A `dm` refusal names the common
 * setting through the resolver (`destinationSettingFrom`). Each live entry records the
 * conversation the prompt was posted in (the `D…` ID for a DM) and the
 * posting persona, plus any context-discovered copies; closing updates and
 * clicks use those original places, whatever the
 * persona's destination, DMs switch or channel mode is now (an
 * update is not a post; a prompt posted before a switch
 * change stays where it is and stays answerable). Outage state is keyed by
 * the persona key.
 *
 * Behavior per tick:
 *   1. list({label:['service=cscb']}) (finished rows excluded by AD).
 *      A conflict-latched persona is read only when list reports
 *      check_permission, preserving the original discovery boundary.
 *   2. Skip explicitly foreign server labels without discovery, wedge or
 *      closing effects. For other rows, resolve the persona from its
 *      `persona` label; a row with
 *      no label, or one naming no applied persona, is logged and skipped.
 *      Get once on first sighting or a change to listed state/state_changed_at,
 *      every tick in check_permission or with a tracked open request (including
 *      one whose Slack post needs retrying). A missing list or get
 *      state_changed_at counts as changed (older AD binaries). Thus the cost is
 *      1 + C + P: one list, C qualifying row reads, and at most P closing reads.
 *      Unchanged idle rows add no get. Forget observations of unlisted rows.
 *      An absent permission_requests projection
 *      (undefined/null) skips the row. An absent unproven_requests projection
 *      still permits permission_requests discovery. Either logs non-conformance
 *      and protects existing prompts and wedge state from reconciliation.
 *   3. Visit every permission_requests entry, then eligible unproven requests,
 *      deduplicated by composite key before posting. Every distinct candidate
 *      counts as seen; an already tracked candidate is not posted again.
 *      A decision already confirmed delivered needs no new prompt. Else
 *      post a fresh Block Kit prompt to the persona's destination and
 *      register the live entry. The prompt shows the tool input cut to fit
 *      Slack's section-text limit (`SLACK_SECTION_TEXT_MAX`, the tool-name
 * header included), with a marker saying how much is shown. A
 *      persona whose client is unavailable, or whose `dm` destination is
 *      refused (DMs off or no contact), is logged once per open request and
 *      not tracked. A failed open or post is trailed and not tracked. A later
 *      tick retries these, including an unknown prompt post (A2), except
 *      that a persona held by a definite destination failure is
 *      not attempted until its retry is due, and
 *      a message Slack rejects is not posted again as it is (below).
 * 4. Newly-closed reconciliation: for each live entry whose
 *      composite key was NOT observed this tick (excluding non-conforming
 *      spawns), call `get-permission`, render the verdict-distinct
 *      updates through the posting persona's client against its known
 *      copies. Discovered-copy rendering failures retain the logical entry
 *      for retry, with at most one AD read per request, not per copy.
 *      Removed-persona discovered entries are dropped without a closure read.
 *      Legacy singleton closure keeps its best-effort drop behavior.
 *      `ErrPermissionRequestNotFound` renders generic deny under the same
 *      copy policy. Other transient errors leave the entry alive.
 * Unknown `decision_reason` → fail-closed generic deny.
 *
 * One failure stays with its row or request: a throw while handling
 * one open request (its prompt built, posted or trailed), one row outside its
 * requests (its persona, its `get` result, its stuck-prompt warning) or one
 * closed entry is caught there and logged once, and the tick goes on with the
 * other rows and requests, the wedge re-arm and the closed-request check. A
 * request's line is logged once per composite key until the request is no
 * longer observed (as the not-posted lines are); a closed entry's, kept in a
 * record of its own, once until the entry is dropped; a row's once while it
 * keeps failing. A row that threw counts as one not read this tick: its tracked
 * prompts are not swept as closed and its wedge state is kept. The hold
 * attempt a throw interrupts is still released. A throw past these catches
 * ends that tick only: the interval's last-resort catch logs it once until a
 * tick completes, so no tick leaves a rejection unhandled.
 *
 * Per-spawn request_id advancement is no longer a special path — the
 * composite key means a "new" token simply appears as an unseen entry and
 * the old token naturally falls out of the seen-set on the next tick.
 *
 * Destination failures: every new prompt and stuck-prompt
 * warning goes through the destination hold (`persona-destination-hold.ts`,
 * shared with the notifier), which answers whether the persona may be
 * attempted now. When a post fails at the destination (`missing_scope` on the
 * DM open, `not_in_channel`, …) the persona is held: no
 * Slack call is made for it, and no `post_attempted` row decision emitted,
 * until its retry is due on the backoff, and the prompt stays
 * untracked, so a later tick derives it again. The hold logs one
 * `persona-destination-failed` line per episode instead of a line per
 * attempt; every real attempt still emits its trail event. A failure of the
 * message itself (`MESSAGE_PAYLOAD_ERRORS`: `invalid_blocks`, `msg_too_long`,
 * …) does not hold the persona, and the message is never posted again:
 * the failure is logged and trailed once, and the request's next attempt posts
 * a short prompt instead, naming the tool and the error, with the same Allow
 * and Deny buttons. Once posted it is tracked like any prompt, so its closing
 * update and clicks work. When Slack rejects the short prompt's message too,
 * that is logged and trailed once and nothing more is posted for the request
 * until it is no longer observed. Closing updates and clicks are never gated
 * (an update is not a post).
 * Unknown writes do not start destination backoff: action prompts rederive
 * while AD still needs an answer, but one-shot wedge warnings are consumed
 * like server notices without a ts and are never reposted for uncertainty.
 *
 * A persona teardown: while the persona's teardown window is
 * open (the injected `teardownNotices`), its stuck-prompt warning is not
 * posted: it is handed to the notifier's `notify`, whose window writes it as
 * one log line and one `persona-teardown-notice` entry, and the warning's
 * latch is set, so it is written once and never dropped. Outside a window it
 * routes as above:
 *
 * [slack] permission-poller: stuck-prompt warning for "<name>" (key=<key>) (<id>) raised during its persona teardown — handed to the notifier, which writes it to the server log and startup-errors.log, not posted
 *
 * A persona that is not up (the injected `isPersonaUp`) keeps
 * its instance, but the poller leaves it alone: its rows get no `get`, no
 * prompt and no wedge-detector tick, and its tracked prompts and wedge state
 * are held as they are (not treated as closed, not re-armed) until it is up,
 * when the next tick reconciles them normally. The skip emits no trail event;
 * it is logged once when it starts and once when it ends:
 *
 *   [slack] permission-poller: persona "<name>" (key=<key>) is not up — skipping its rows and holding its tracked prompts until it is up
 *   [slack] permission-poller: persona "<name>" (key=<key>) is up again — polling its rows again
 *
 * SPDX-License-Identifier: MIT
 */

import type {
  GetResult as ADGetResult,
  ListRow,
} from 'agent-director'

import type { Persona } from './config.ts'
import {
  getPermission,
  isErrPermissionRequestNotFound,
} from './agent-director-client.ts'
import type {
  GetPermissionParams,
  GetPermissionResult,
} from './agent-director-client.ts'
import {
  AD_ERROR_CLASS_ENVIRONMENT,
  classifyAdError,
  describeAgentDirectorFailure,
  isAdErrorInstance,
} from './ad-error-class.ts'
import { ErrSpawnNotFound, ErrSystemInstallDisappeared } from './agent-director-errors.ts'
import { withOutageDetection } from './outage-state.ts'
import { encodePermissionActionId } from './permission-action-id.ts'
import {
  buildPermissionStatusMessage,
  permissionRequestSectionFromBlocks,
  PERMISSION_REQUEST_SECTION_PREFIX,
  PERMISSION_REQUEST_SECTION_UNAVAILABLE_LINE,
  SLACK_SECTION_TEXT_MAX,
  type PermissionRequestSnapshot,
  type PermissionStatus,
} from './permission-message.ts'
export { SLACK_SECTION_TEXT_MAX } from './permission-message.ts'
import {
  describeSlackCallFailure,
  describeThrownValue,
} from './persona-connection-errors.ts'
import {
  classifySlackError,
  createPersonaDestinations,
  describeDestinationFailure,
  describeDmDestinationRefusal,
  destinationSettingFrom,
  safeFailureCode,
  type DestinationPosted,
  type DestinationSlackClient,
  type DestinationStep,
  type PersonaDestinations,
  type PersonaDestinationsSource,
} from './persona-destination.ts'
import {
  createPersonaDestinationHold,
  isDestinationFailure,
  type HoldAttempt,
  type PersonaDestinationHold,
} from './persona-destination-hold.ts'
import { CSCB_SERVER_LABEL_KEY, PERSONA_LABEL_KEY, personaInstanceId, renderPersonaRef } from './persona-identity.ts'
import { formatPersonaNotice, notifySafely, type PersonaNotifier } from './persona-notifier.ts'
import { emitTrail as defaultEmitTrail } from './permission-trail.ts'
import type {
  ClosureVerdictTag,
  RowDecisionAction,
  TrailEventBase,
} from './permission-trail.ts'

// ---------------------------------------------------------------------------
// Wire-shape types (local — mirrors the `^0.6.0` wire)
// ---------------------------------------------------------------------------

/** Released client's required plural projection, including delivery facts. */
export type PermissionRequestRow = ADGetResult['permission_requests'][number]
/** AD emits this raw-transition timestamp; client 0.12.0 does not type it. */
type StateChangedAtWire = { state_changed_at?: string }
export type GetResultWithPermissionRequests = ADGetResult & StateChangedAtWire
type ListedPermissionRow = ListRow & StateChangedAtWire

// ---------------------------------------------------------------------------
// Live-permission state
// ---------------------------------------------------------------------------

/** State CSCB tracks for one logical request and its known Slack copies. */
export interface LivePermission extends PermissionRequestSnapshot {
  /** A complete click revealed a Slack copy; keep failed copy rendering for reconciliation. */
  reconcileCopies?: boolean
  /** Whether the fallback notice has already replaced this prompt. */
  relayFallbackShown?: boolean
  /** A recorded click verdict still awaiting the relay acknowledgement. */
  awaitingDelivery?: boolean
  instanceId: string
  /** Opaque per-request token. */
  requestToken: string
  /** Key of the persona whose client posted the prompt; closing updates go through it. */
  personaKey: string
  /** Conversation the prompt was posted in: the channel, or the `D…` DM conversation. */
  channelId: string
  messageTs: string
  /** Retained for logging only; never used for routing/keying/encoding. */
  requestId: number
  /** True once the click handler's final updates succeeded on every known copy. */
  handled: boolean
}

/** Why an open request's prompt was not posted: no client, or a refused `dm` destination. */
type UnpostedReason = 'client-unavailable' | 'destination-refused'

/**
 * What became of an open request's prompt after Slack rejected its message
 * (a payload error): `fallback`, the full prompt was rejected with
 * `code`, so its next attempt posts the short prompt; `skipped`, the short
 * prompt was rejected too, so nothing more is posted for the request.
 */
type PayloadRejection = { stage: 'fallback'; code: string } | { stage: 'skipped' }

/**
 * Deterministic composite key for the pending map. The null byte
 * separator is chosen because neither instance_id nor a UUIDv4
 * token can contain \x00.
 */
export function makeCompositeKey(instanceId: string, requestToken: string): string {
  return `${instanceId}\x00${requestToken}`
}

/** The Slack surface the poller uses on a persona's client: posts, updates and DM opens. */
export type PollerSlackClient = DestinationSlackClient

/**
 * Injection points for the poller. Production callers supply the real Bun
 * setInterval/clearInterval, getClient() and the per-persona client and
 * persona lookups; tests pass stubs.
 *
 * `destinations` is the destination resolver (per-persona DM cache) shared
 * with the notifier. The poller asks it whether a persona's `dm` destination
 * is refused (`refusalOf`, over the configuration in effect at that attempt)
 * and which setting names it (`settingOf`), and builds the
 * default destination hold over it when `destinationHold` is not given (the
 * poller posts through the hold, never through this directly); a
 * `destinationHold` that is given must be built over this same resolver.
 * When `destinations` is not given, `getPersonaConfig` is
 * (`PersonaDestinationsSource`): the default is a module-level instance over
 * it, reading the configuration in effect at each attempt,
 * reset by `_resetPollerState`.
 */
export type PollerDeps = PollerOwnDeps & PersonaDestinationsSource

/** The poller's injection points other than its destination resolver (`PollerDeps`). */
interface PollerOwnDeps {
  /** Identity derived once from this server's canonical state directory. */
  serverLabelValue: string
  /** Returns the agent-director Client singleton. */
  getClient: () => {
    list: (params: import('agent-director').ListParams) => Promise<import('agent-director').ListResult>
    get: (params: import('agent-director').GetParams) => Promise<import('agent-director').GetResult>
    /**
     * AD `get-permission` verb (shipped in `^0.6.0`). Optional on the
     * structural type so the runtime path compiles against the locked
     * `0.5.6` Client types (which have no such method) and so tests can
     * supply a stub.
     */
    getPermission?: (params: GetPermissionParams) => Promise<GetPermissionResult>
  }
  /**
   * The persona's Slack client, or undefined when it is not available (not
   * validated yet, dry run, unknown key).
   */
  clientFor: (key: string) => PollerSlackClient | undefined
  /**
   * The destination hold (per-persona episodes and retries) shared with the
   * notifier: a new prompt or stuck-prompt warning is attempted only when it
   * allows. Defaults to a module-level instance over `destinations` and the
   * real clock, reset by `_resetPollerState`; the poller alone never makes it
   * set a timer (it holds no notices).
   */
  destinationHold?: PersonaDestinationHold
  /**
   * The persona notifier: while the key's persona teardown
   * window is open (`teardownWindowState` answers `open`), the stuck-prompt
   * warning is handed to its `notify`, whose window writes it as a teardown
   * notice (one log line and one `persona-teardown-notice` entry), never
   * posted, held or dropped. Absent, or outside a window: the warning goes
   * through the destination hold (`destinationHold`).
   */
  teardownNotices?: Pick<PersonaNotifier, 'notify' | 'teardownWindowState'>
  /**
   * The applied persona with this key, or undefined. Read on every tick, so a
   * swapped persona set is seen at once.
   */
  getPersona: (key: string) => Persona | undefined
  /**
   * Whether the persona with this key is up; production passes
   * `createPersonaUpPredicate`. An applied persona that is not up is skipped.
   */
  isPersonaUp: (key: string) => boolean
  isPersonaEligible?: (key: string) => boolean
  /**
   * The server's conflict latch. Latched rows outside list's check_permission
   * state get no discovery read, preserving the pre-b.92q call pattern.
   * Absent when the caller has no latch (standalone drivers and unit fixtures).
   */
  isPersonaLatched?: (key: string) => boolean
  /** Poll interval in ms; from config.agent_director_poll_interval_ms. */
  intervalMs: number
  /** Hook to record runtime errors. Defaults to console.error. */
  log?: (...args: unknown[]) => void
  /** Hook factories so tests can stub timer scheduling. */
  setInterval?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>
  clearInterval?: (handle: ReturnType<typeof setInterval>) => void
  /**
   * Trail emitter hook. Defaults to `emitTrail` from
   * `permission-trail.ts`. Tests override with a capture stub to assert
   * emission shape without touching the on-disk JSONL.
   */
  emitTrail?: (
    partial: Omit<TrailEventBase, 'ts'> & { [extra: string]: unknown },
  ) => void
}

// ---------------------------------------------------------------------------
// Wedge-detector tuning (F4)
// ---------------------------------------------------------------------------

/**
 * Wall-clock a spawn must sit in check_permission with ZERO open
 * `permission_requests` rows before we declare it wedged (F4).
 *
 * Sizing rationale: the poll interval defaults to 1 s
 * (DEFAULT_AGENT_DIRECTOR_POLL_INTERVAL_MS) but is operator-configurable in
 * [200 ms, 1 h]. A raw tick count (the ticket's "K=30") would therefore mean
 * 6 s at a 200 ms interval or 30 min at a 1 min interval — not a stable
 * wall-clock. So we derive the tick threshold K from the interval to target a
 * FIXED wall-clock window, `WEDGE_TRIP_WALL_CLOCK_MS`.
 *
 * The window (90 s) is chosen to straddle the two regimes the investigation
 * measured:
 *   - The LEGITIMATE transient — the sub-second/few-second race where `decide`
 *     has closed the last open row and the next hook has not yet fired to
 *     advance state — is at most a few seconds, well under 90 s, so a healthy
 *     spawn never trips.
 *   - The real wedge takes MINUTES to develop (the incident's lost decision
 *     landed 680 s after the request), so 90 s still fires long before an
 *     operator would otherwise notice the bot is silently dead, while staying
 *     safely clear of the transient.
 * The ticket's K=30 (~30 s at the 1 s default) also clears the transient; 90 s
 * is chosen as a more conservative margin above it that still alarms within a
 * couple of minutes.
 */
export const WEDGE_TRIP_WALL_CLOCK_MS = 90_000

/**
 * Convert the poll interval into the consecutive-tick threshold K that
 * approximates `WEDGE_TRIP_WALL_CLOCK_MS`. Floored at 5 ticks so a
 * pathologically large interval can never make K so small the transient trips
 * it (K=1 would fire on a single tick that happens to catch the race).
 */
export function wedgeTripTicks(intervalMs: number): number {
  return Math.max(5, Math.ceil(WEDGE_TRIP_WALL_CLOCK_MS / intervalMs))
}

/**
 * Per-spawn detector state for the empty-open-rows wedge. A spawn appears here
 * only while it is observed in check_permission with an empty
 * `permission_requests` array. It is removed (counter AND fired flag reset)
 * the moment it leaves that condition — it exits check_permission, an open row
 * appears, or the spawn disappears — so a later genuine wedge alarms again.
 */
interface WedgeState {
  /** Key of the spawn's persona, so its state is held while the persona is not up. */
  personaKey: string
  /** Consecutive ticks observed empty-in-check_permission. */
  emptyTicks: number
  /** One-shot latch: true once the warning has posted or its outcome is unknown for
   * this episode, suppressing per-tick spam until the spawn recovers (dedupe shape:
   * in-memory first-occurrence, reset on recovery / daemon restart).
   * F3: a definite failure retries on a later tick instead of swallowing the
   * episode's one warning. */
  warningFired: boolean
  /**
   * F3 — throttle for warning-post RETRIES while the latch is unset (the
   * post keeps failing). Once the tick threshold is crossed we attempt a post;
   * on definite failure `warningFired` stays false so we retry, but attempting every
   * tick would hammer Slack (intervals go as low as 200 ms). This records the
   * `emptyTicks` value at the last attempt so we back off to at most one retry
   * per `WEDGE_WARN_RETRY_TICKS`-worth of ticks. The `ok:false` trail event is
   * still emitted on each ACTUAL attempt — we suppress attempts, not the
   * diagnostic record of the attempts we make.
   */
  lastWarnAttemptTicks: number
}

/**
 * F3 — minimum wall-clock (ms) between warning-post retries while the
 * latch is unset. Converted to a tick count against the live interval, same
 * pattern as {@link wedgeTripTicks}. 30 s keeps a Slack outage from producing
 * a per-tick storm of failing posts while still recovering promptly once Slack
 * returns.
 */
export const WEDGE_WARN_RETRY_WALL_CLOCK_MS = 30_000

/** Tick count between warning-post retries; floored at 1 so a huge interval
 * always retries on the very next empty tick. */
export function wedgeWarnRetryTicks(intervalMs: number): number {
  return Math.max(1, Math.ceil(WEDGE_WARN_RETRY_WALL_CLOCK_MS / intervalMs))
}

// ---------------------------------------------------------------------------
// Module-scoped live state
// ---------------------------------------------------------------------------

const livePermissions = new Map<string, LivePermission>()
/** Last successfully inspected snapshot (get preferred over list), with its persona owner. */
const listedObservations = new Map<string, {
  personaKey: string
  state: ListRow['state']
  state_changed_at: string | undefined
  /** A list-only timestamp cannot prove which transition get inspected. */
  hasGetTimestamp: boolean
  /** Keep retrying discovery even if the open request's Slack post failed. */
  hasOpenRequests: boolean
}>()
/**
 * Composite key → why an open request was not posted (the persona's client
 * unavailable, or its `dm` destination refused). Keeps the not-posted log line to one per
 * open request and reason; an entry is forgotten once the request is posted
 * or no longer observed.
 */
const unpostedPrompts = new Map<string, UnpostedReason>()
/**
 * Composite key → the payload rejection of an open request's prompt,
 * so a message Slack rejected is never posted again. Forgotten as
 * `unpostedPrompts` is: once the request is posted or no longer observed.
 */
const payloadRejections = new Map<string, PayloadRejection>()
/**
 * Composite keys of open requests whose prompt handling threw, so the
 * line is logged once per request. A post forgets the key, but a throw after
 * it (its trail event) records it again; a key is kept while its request is
 * observed or tracked, and forgotten once it is neither or at the persona's
 * teardown.
 */
const failedRequests = new Set<string>()
/**
 * Composite keys of open requests whose prompt Slack confirmed without a
 * timestamp: posted, so never posted again, but not answerable through
 * metadata that does not exist. Forgotten as `unpostedPrompts` is.
 */
const postedWithoutTs = new Set<string>()
/**
 * Composite keys of tracked entries whose closing threw, so the line is
 * logged once per entry. Apart from `failedRequests`, so a prompt failure's
 * key cannot silence a closing failure. A key is forgotten once its entry is
 * dropped (`dropPermission`, `forgetPersonaPrompts`).
 */
const failedClosings = new Set<string>()
/**
 * Instance IDs of listed rows whose handling threw outside their requests
 * so the line is logged once while the row keeps failing; an ID is
 * forgotten at the first tick that does not see its row throw.
 */
const failedRows = new Set<string>()
/** A tick threw past its catches: logged once until a tick runs to its end. */
let tickFailing = false
/** A list call failed: mirrors tickFailing, re-armed by the first successful list. */
let listFailing = false

/** A record keyed by composite key, as the forgetting passes see it. */
interface PerRequestRecord {
  keys(): Iterable<string>
  delete(compositeKey: string): boolean
}

/** The records kept per open request or tracked entry by composite key, other than the live entries. */
function perRequestRecords(): PerRequestRecord[] {
  return [unpostedPrompts, payloadRejections, failedRequests, failedClosings, postedWithoutTs]
}
/** instance_id → wedge-detector state (F4). */
const wedgeStates = new Map<string, WedgeState>()
/** Authoritative warning latch for delivery notice suppression. */
export function hasNativePromptWarning(key: string): boolean {
  return [...wedgeStates.values()].some(state => state.personaKey === key && state.warningFired)
}

/** Keys of the personas in a not-up skip episode, for its start and end lines. */
const notUpSkipping = new Set<string>()
/**
 * Instance IDs of listed rows with no `persona` label whose skip line has been
 * logged. The start sweep keeps a pre-persona row, so one can sit in
 * `check_permission` for good; its line is logged once while it stays listed,
 * not every tick. An ID a successful list no longer holds (the row left
 * `check_permission`, or it gained a label) is forgotten, so the row logs
 * again if it comes back.
 */
const noLabelLogged = new Set<string>()
let pollerHandle: ReturnType<typeof setInterval> | null = null
let tickInFlight = false
let skippedTicks = 0
let depsRef: PollerDeps | null = null
/** The destination resolver used when `PollerDeps.destinations` is not given. */
let defaultDestinations: PersonaDestinations | null = null
/** The destination hold used when `PollerDeps.destinationHold` is not given. */
let defaultDestinationHold: PersonaDestinationHold | null = null

// ---------------------------------------------------------------------------
// Module-state accessors (used by the click handler)
// ---------------------------------------------------------------------------

/** Return the live entry for a (instance_id, request_token) pair. */
export function getLivePermission(
  instanceId: string,
  requestToken: string,
): LivePermission | undefined {
  return livePermissions.get(makeCompositeKey(instanceId, requestToken))
}

export interface PermissionPromptCopy extends PermissionRequestSnapshot {
  channelId: string
  messageTs: string
  handled: boolean
  relayFallbackShown?: boolean
}
// Copies belong to the live entry, so dropping/resetting/forgetting that
// entry discards them without a separate lifecycle or per-copy AD query.
const promptCopies = new WeakMap<LivePermission, PermissionPromptCopy[]>()

// Forget/teardown and reset invalidate asynchronous registrations even when
// no live entry existed yet. Unique tokens prevent a later life reusing one.
const promptRegistrationGenerations = new Map<string, object>()

/** Capture the persona's current permission-state lifetime before an await. */
export function permissionPromptRegistrationGuard(personaKey: string): () => boolean {
  let generation = promptRegistrationGenerations.get(personaKey)
  if (!generation) {
    generation = {}
    promptRegistrationGenerations.set(personaKey, generation)
  }
  return () => promptRegistrationGenerations.get(personaKey) === generation
}

export function permissionPromptCopies(entry: LivePermission): PermissionPromptCopy[] {
  let copies = promptCopies.get(entry)
  if (!copies) {
    copies = [{ channelId: entry.channelId, messageTs: entry.messageTs, handled: entry.handled,
      relayFallbackShown: entry.relayFallbackShown, requestSection: entry.requestSection,
      requestSectionUnavailableLogged: entry.requestSectionUnavailableLogged }]
    promptCopies.set(entry, copies)
  }
  return copies
}

/** A trusted click or late confirmed post supplies another copy's exact place. */
export function rememberPermissionPromptCopy(instanceId: string, requestToken: string, personaKey: string,
  target: { channelId: string; messageTs: string } & PermissionRequestSnapshot): LivePermission {
  const key = makeCompositeKey(instanceId, requestToken)
  let entry = livePermissions.get(key)
  if (!entry) {
    // A click carries no numeric request id; that field is logging-only.
    entry = { instanceId, requestToken, personaKey, ...target, requestId: 0, handled: false }
    livePermissions.set(key, entry)
  }
  entry.reconcileCopies = true
  const copies = permissionPromptCopies(entry)
  const known = copies.find(copy => copy.channelId === target.channelId && copy.messageTs === target.messageTs)
  if (known) {
    // A click can fill a missing source, but never replace a posted snapshot.
    known.requestSection ??= target.requestSection
    if (target.requestSectionUnavailableLogged) known.requestSectionUnavailableLogged = true
    if (entry.channelId === target.channelId && entry.messageTs === target.messageTs) {
      entry.requestSection ??= known.requestSection
      if (known.requestSectionUnavailableLogged) entry.requestSectionUnavailableLogged = true
    }
  } else {
    copies.push({ ...target, handled: false })
    entry.handled = false
    entry.relayFallbackShown = false
  }
  return entry
}

/** Mark the entry and all its known copies handled together (legacy adapter). */
export function markHandled(instanceId: string, requestToken: string): boolean {
  const entry = livePermissions.get(makeCompositeKey(instanceId, requestToken))
  if (!entry) return false
  entry.handled = true
  for (const copy of permissionPromptCopies(entry)) copy.handled = true
  return true
}

/**
 * Drop the entry, and its closing-failure record — the tick is the
 * sole owner of clearing entries.
 */
export function dropPermission(instanceId: string, requestToken: string): void {
  const compositeKey = makeCompositeKey(instanceId, requestToken)
  livePermissions.delete(compositeKey)
  failedClosings.delete(compositeKey)
}

/**
 * Forget everything the poller keeps for persona `key` and its instance
 * (`cscb_<key>`, a teardown): its tracked prompts, their
 * not-posted, payload-rejection and failure records, its wedge and
 * stuck-prompt state and its not-up skip episode. Makes no Slack call and
 * renders no closing update: the posted prompts stay as they are, and a later
 * tick has nothing of the persona's to reconcile. No other persona's state changes; no trail event. Logs one line
 * when tracked prompts were dropped. Invalidates pending click/post
 * registration even when no prompt was tracked. Returns how many were.
 */
export function forgetPersonaPrompts(key: string): number {
  promptRegistrationGenerations.delete(key)
  const instanceId = personaInstanceId(key)
  const ownedBy = (personaKey: string, rowInstanceId: string) =>
    personaKey === key || rowInstanceId === instanceId
  let dropped = 0
  for (const [compositeKey, entry] of [...livePermissions]) {
    if (!ownedBy(entry.personaKey, entry.instanceId)) continue
    livePermissions.delete(compositeKey)
    dropped++
  }
  const instancePrefix = makeCompositeKey(instanceId, '')
  for (const record of perRequestRecords()) {
    for (const compositeKey of [...record.keys()]) {
      if (compositeKey.startsWith(instancePrefix)) record.delete(compositeKey)
    }
  }
  failedRows.delete(instanceId)
  for (const [rowInstanceId, observation] of listedObservations) {
    if (ownedBy(observation.personaKey, rowInstanceId)) listedObservations.delete(rowInstanceId)
  }
  for (const [instanceId, state] of [...wedgeStates]) {
    if (ownedBy(state.personaKey, instanceId)) wedgeStates.delete(instanceId)
  }
  notUpSkipping.delete(key)
  if (dropped > 0) {
    const line = `[slack] permission-poller: persona=${key}: dropped ${dropped} tracked prompt(s); their Slack messages stay as posted`
    if (depsRef) logViaDeps(depsRef, line)
    else console.error(line)
  }
  return dropped
}

/** Test-only: reset module-scoped state. */
export function _resetPollerState(): void {
  if (pollerHandle !== null) {
    if (depsRef?.clearInterval) depsRef.clearInterval(pollerHandle)
    else clearInterval(pollerHandle)
  }
  livePermissions.clear()
  promptRegistrationGenerations.clear()
  listedObservations.clear()
  unpostedPrompts.clear()
  payloadRejections.clear()
  failedRequests.clear()
  failedClosings.clear()
  postedWithoutTs.clear()
  failedRows.clear()
  tickFailing = false
  listFailing = false
  wedgeStates.clear()
  notUpSkipping.clear()
  noLabelLogged.clear()
  pollerHandle = null
  tickInFlight = false
  skippedTicks = 0
  depsRef = null
  defaultDestinations = null
  defaultDestinationHold?.cancelAll()
  defaultDestinationHold = null
}

// ---------------------------------------------------------------------------
// Block Kit builder
// ---------------------------------------------------------------------------

/** The longest tool name a prompt shows (its header and its `text`); a longer one is cut, ending `…`. */
export const PROMPT_TOOL_NAME_MAX = 200

/**
 * The most of a tool input's JSON a prompt shows: the summary of a tool other
 * than Bash, Edit, Write, apply_patch and write_stdin, or of one of those
 * without its usual field.
 */
export const PROMPT_JSON_SUMMARY_MAX = 500

/**
 * `text` cut to at most `max` UTF-16 code units, never splitting a surrogate
 * pair (a lone surrogate is not valid text for Slack). Pure.
 */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, Math.max(0, max))
  const last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

/** The tool name as a prompt shows it: at most `PROMPT_TOOL_NAME_MAX` characters. Pure. */
function promptToolName(toolName: string): string {
  const name = String(toolName)
  return name.length > PROMPT_TOOL_NAME_MAX ? `${cutText(name, PROMPT_TOOL_NAME_MAX - 1)}…` : name
}

/** The marker after a cut tool input: ` … (truncated, <shown> of <total> chars shown)`. Pure. */
function truncationMarker(shown: number, total: number): string {
  return ` … (truncated, ${shown} of ${total} chars shown)`
}

/**
 * A prompt's section text: the header (`🤖🛠️ *<tool>*`, the name cut
 * to `PROMPT_TOOL_NAME_MAX`), then `content` in backticks. When `content` is
 * longer than `max`, or the whole would pass `SLACK_SECTION_TEXT_MAX`, it is
 * cut so the whole, header, backticks and marker included, fits both, and the
 * marker (`truncationMarker`) follows the closing backtick. Pure.
 */
function promptSectionText(toolName: string, content: string, max: number): string {
  const head = `${PERMISSION_REQUEST_SECTION_PREFIX}${promptToolName(toolName)}*\n`
  const whole = `${head}\`${content}\``
  if (content.length <= max && whole.length <= SLACK_SECTION_TEXT_MAX) return whole
  // The marker at its widest (both counts as wide as the total), so the real one fits too.
  const room = SLACK_SECTION_TEXT_MAX - head.length - 2 - truncationMarker(content.length, content.length).length
  const shown = cutText(content, Math.min(max, room))
  return `${head}\`${shown}\`${truncationMarker(shown.length, content.length)}`
}

/**
 * Construct the Block Kit blocks for a permission prompt: a section naming
 * the tool with a summary of its input, then the Allow and Deny buttons. The
 * summary is Bash's or apply_patch's `command`, write_stdin's `chars`,
 * Edit's or Write's `file_path`, else the input's
 * JSON (at most `PROMPT_JSON_SUMMARY_MAX` characters of it). A summary too long
 * for Slack's section-text limit is cut with a marker saying how much is shown
 * (`promptSectionText`). The action_id encodes the opaque
 * request_token. Throws when `encodePermissionActionId` rejects the instance
 * ID or the token.
 */
export function buildPermissionBlocks(
  toolName: string,
  toolInput: Record<string, unknown>,
  instanceId: string,
  requestToken: string,
): unknown[] {
  const field = toolName === 'Bash' || toolName === 'apply_patch' ? 'command'
    : toolName === 'write_stdin' ? 'chars'
    : toolName === 'Edit' || toolName === 'Write' ? 'file_path'
    : undefined
  const value = field === undefined ? undefined : toolInput[field]
  const section = value !== undefined && value !== null
    ? promptSectionText(toolName, String(value), Number.POSITIVE_INFINITY)
    : promptSectionText(toolName, JSON.stringify(toolInput), PROMPT_JSON_SUMMARY_MAX)
  return permissionPromptBlocks(section, instanceId, requestToken)
}

/**
 * The short prompt posted instead of one whose message Slack rejected (a
 * payload error, `code`): the tool's header, then a line saying the
 * input is not shown and why, then the same Allow and Deny buttons. Throws as
 * `buildPermissionBlocks` does.
 */
export function buildFallbackPermissionBlocks(
  toolName: string,
  code: string,
  instanceId: string,
  requestToken: string,
): unknown[] {
  const section = `${PERMISSION_REQUEST_SECTION_PREFIX}${promptToolName(toolName)}*\n` +
    `_The tool input is not shown: Slack rejected the full prompt (${safeFailureCode(code)})._`
  return permissionPromptBlocks(section, instanceId, requestToken)
}

/** The prompt's blocks: the section with `sectionText`, then the Allow and Deny buttons. */
function permissionPromptBlocks(sectionText: string, instanceId: string, requestToken: string): unknown[] {
  return [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: sectionText },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Allow' },
          style: 'primary',
          action_id: encodePermissionActionId('allow', instanceId, requestToken),
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Deny' },
          style: 'danger',
          action_id: encodePermissionActionId('deny', instanceId, requestToken),
        },
      ],
    },
  ]
}

// ---------------------------------------------------------------------------
// Tick implementation
// ---------------------------------------------------------------------------

function logViaDeps(deps: PollerDeps, ...args: unknown[]): void {
  if (deps.log) deps.log(...args)
  else console.error(...args)
}

/**
 * Log a caught failure's line from a catch: through `logViaDeps`, else,
 * when the injected logger throws, to `console.error`. Never throws, so a
 * catch that logs cannot throw again.
 */
function logFailureSafely(deps: PollerDeps, line: string): void {
  try {
    logViaDeps(deps, line)
  } catch {
    try {
      console.error(line)
    } catch {
      // Nowhere left to write the line.
    }
  }
}

// the lines of a caught failure and of a payload
// rejection. `description` is `describeThrownValue` of the thrown value;
// `failureTail` is `describeDestinationFailure`'s ` (reason=<reason>): …`.

/** A throw while handling one open request: its prompt built, posted or trailed. Pure. */
export function buildPromptFailedLine(instanceId: string, requestToken: string, description: string): string {
  return `[slack] permission-poller: prompt for ${instanceId} (request_token=${requestToken}) failed — ` +
    `the tick goes on; a later tick tries it again unless it was posted: ${description}`
}

/** A throw while handling one listed row outside its requests. Pure. */
export function buildSpawnFailedLine(instanceId: string, description: string): string {
  return `[slack] permission-poller: spawn ${instanceId} failed — the tick goes on, ` +
    `its tracked prompts and stuck-prompt state kept as if not read this tick: ${description}`
}

/** A throw while closing one tracked entry. Pure. */
export function buildClosingFailedLine(instanceId: string, requestToken: string, description: string): string {
  return `[slack] permission-poller: closing prompt for ${instanceId} token=${requestToken} failed — ` +
    `kept for the next tick, the tick goes on: ${description}`
}

/** Slack rejected the full prompt's message (a payload error); the short prompt is posted instead. Pure. */
export function buildPromptRejectedLine(
  step: DestinationStep,
  instanceId: string,
  requestToken: string,
  failureTail: string,
): string {
  return `[slack] permission-poller: ${step} failed for ${instanceId} token=${requestToken} ` +
    `(the prompt's message was rejected; a short prompt naming the tool is posted instead)${failureTail}`
}

/** Slack rejected the short prompt's message too; nothing more is posted for the request. Pure. */
export function buildFallbackPromptRejectedLine(
  step: DestinationStep,
  instanceId: string,
  requestToken: string,
  failureTail: string,
): string {
  return `[slack] permission-poller: ${step} failed for ${instanceId} token=${requestToken} ` +
    `(the short prompt's message was rejected too; nothing more is posted for this request)${failureTail}`
}

/** A prompt Slack accepted without returning a ts: posted, never posted again, not answerable from Slack. Pure. */
export function buildPromptPostedWithoutTsLine(instanceId: string, requestToken: string): string {
  return `[slack] permission-poller: chat.postMessage returned no ts for ${instanceId} ` +
    `(request_token=${requestToken}) — posted but not answerable from Slack; not posted again`
}

/** The first failed list call in an episode. Pure. */
export function buildListFailedLine(description: string): string {
  return `[slack] permission-poller: list failed: ${description}`
}

/** The first successful list after a failure episode. */
export const LIST_RECOVERED_LINE = '[slack] permission-poller: list recovered'

/** A throw past the tick's catches, caught by the interval's last-resort catch. Pure. */
export function buildTickFailedLine(description: string): string {
  return `[slack] permission-poller: tick failed — the rest of it skipped: ${description}`
}

/**
 * The tail of a failed agent-director call's log line
 * (`describeAgentDirectorFailure`, declared in `src/ad-error-class.ts` beside
 * the classifier and re-exported here for this module's callers).
 */
export { describeAgentDirectorFailure }

/** The injected destination resolver, else the module-level default. */
function destinationsFor(deps: PollerDeps): PersonaDestinations {
  if (deps.destinations) return deps.destinations
  defaultDestinations ??= createPersonaDestinations({
    log: (line) => logViaDeps(deps, line),
    getPersonaConfig: deps.getPersonaConfig,
  })
  return defaultDestinations
}

/** The injected destination hold, else the module-level default over `destinationsFor(deps)`. */
function destinationHoldFor(deps: PollerDeps): PersonaDestinationHold {
  if (deps.destinationHold) return deps.destinationHold
  defaultDestinationHold ??= createPersonaDestinationHold({
    destinations: destinationsFor(deps),
    getPersona: (key) => deps.getPersona(key),
    clientFor: (key) => deps.clientFor(key),
    log: (line) => logViaDeps(deps, line),
  })
  return defaultDestinationHold
}

/**
 * row-decision emitter. Builds a `cscb.poller.row_decision` event
 * with the canonical envelope fields and the action identifier. `request_token`
 * is omitted (not empty) when absent .
 */
function emitRowDecision(
  deps: PollerDeps,
  action: RowDecisionAction,
  instanceId: string,
  requestToken: string | undefined,
): void {
  const emit = deps.emitTrail ?? defaultEmitTrail
  const event: Omit<TrailEventBase, 'ts'> & { [extra: string]: unknown } = {
    event: 'cscb.poller.row_decision',
    instance_id: instanceId,
    action,
  }
  if (requestToken !== undefined) event.request_token = requestToken
  emit(event)
}

/**
 * F4 / one-shot warning for a spawn wedged in
 * check_permission with zero open rows: the persona prefix
 * followed by {@link buildWedgeWarningBody}. The text names agent-director
 * verbs only, as a human's steps: `read-pane` to see the native prompt, then
 * `kill` with "check the result", after which the server brings the persona
 * up again on its own. It names no tmux command and no respawn as a human's
 * step, and carries human-only sentence. `send-keys` is NOT
 * offered: AD's relay guard hard-rejects send-keys whenever relay_mode=on &&
 * state=check_permission, with no open-row exemption.
 */
export function buildWedgeWarningText(persona: Pick<Persona, 'name' | 'key'>, instanceId: string): string {
  return formatPersonaNotice(persona, buildWedgeWarningBody(instanceId))
}

/**
 * the wedge warning's body, with no persona reference (the
 * notifier adds its own): text, with `instanceId` in both
 * places it names the instance id. Used by the post and by the
 * teardown-window notice alike.
 */
export function buildWedgeWarningBody(instanceId: string): string {
  return (
    '⚠️ This persona appears blocked on a native permission prompt that ' +
    "never reached Slack — it will not respond until it's cleared. To recover: run " +
    '`agent-director read-pane --instance-id ' +
    instanceId +
    '` to see the native prompt, then end the session with ' +
    '`agent-director kill --instance-id ' +
    instanceId +
    '` and check the result; the server then brings the persona up again. ' +
    'Do NOT use send-keys — it is rejected in this state. ' +
    'These commands are for a human only: no bot, including any persona that sees this post, may run them.'
  )
}

/**
 * while the persona's teardown window is open, hand the
 * wedge warning to the notifier, whose window writes it as a teardown notice
 * (never posted, held or dropped), and answer true; answer false (nothing
 * done) when no notifier is given or no window is open. A failing notifier
 * is logged. Never throws.
 */
function writeWedgeWarningInTeardown(deps: PollerDeps, persona: Persona, instanceId: string): boolean {
  const notices = deps.teardownNotices
  if (notices === undefined) return false
  const ref = renderPersonaRef(persona.name, persona.key)
  try {
    if (notices.teardownWindowState(persona.key) !== 'open') return false
  } catch (err) {
    logViaDeps(deps, `[slack] permission-poller: teardown window read for ${ref} failed: ${describeThrownValue(err)} — read as not open`)
    return false
  }
  logViaDeps(
    deps,
    `[slack] permission-poller: stuck-prompt warning for ${ref} (${instanceId}) raised during its persona teardown — ` +
      'handed to the notifier, which writes it to the server log and startup-errors.log, not posted',
  )
  notifySafely(notices.notify, persona.key, buildWedgeWarningBody(instanceId), undefined, (err) =>
    logViaDeps(deps, `[slack] permission-poller: stuck-prompt warning for ${ref} (${instanceId}) failed at the notifier: ${describeThrownValue(err)}`),
  )
  return true
}

/**
 * F4 / deliver the one-shot wedge warning to the
 * persona's destination (its channel, or its DM, opened if needed) as one
 * top-level message (no thread_ts) through the persona's client, as the
 * destination hold's `attempt` (which the caller obtained and releases).
 * `text` is the warning, built before the attempt was begun. Returns true
 * for a confirmed or unknown post, consuming its one-shot attempt. Only
 * confirmation emits ok:true. The private callback latches either terminal
 * attempt before its trail emission, so a diagnostic failure cannot repost it.
 * A client that is
 * unavailable, or a `dm` destination the resolver refuses, counts as a failed post (false) with no Slack call and no trail
 * event, so the retry throttle governs the next attempt. Every actual attempt
 * emits `cscb.poller.wedge_detected` with `channel` equal to the conversation
 * posted to; a failed DM open emits it with `ok: false` and no `channel`. A
 * destination failure is logged by the hold (once per episode); only a
 * failure of the message itself is logged here.
 */
async function postWedgeWarning(
  deps: PollerDeps,
  attempt: HoldAttempt,
  instanceId: string,
  persona: Persona,
  text: string,
  onPosted?: () => void,
): Promise<boolean> {
  const ref = renderPersonaRef(persona.name, persona.key)
  const web = deps.clientFor(persona.key)
  if (!web) {
    logViaDeps(
      deps,
      `[slack] permission-poller: no Slack client for ${ref} — stuck-prompt warning for ${instanceId} ` +
        'not posted; retrying on a later tick',
    )
    return false
  }
  const emit = deps.emitTrail ?? defaultEmitTrail
  if (!personaEligible(deps, persona.key)) return false
  const result = await attempt.post(persona, web, { text }, { surface: 'warning', onPosted: () => { if (personaEligible(deps, persona.key)) onPosted?.() } })
  if (!personaEligible(deps, persona.key)) return false
  if (result.outcome === 'refused' || result.outcome === 'cancelled') return false
  if (result.outcome === 'posted') {
    onPosted?.()
    emit({
      event: 'cscb.poller.wedge_detected',
      instance_id: instanceId,
      channel: result.channelId,
      text,
      ok: true,
      slack_ts: result.ts,
    })
    return true
  }
  if (result.outcome === 'unknown') {
    // A wedge warning is a one-shot server notice, not an A2 button prompt.
    // Latch the terminal attempt before diagnostics can throw; this does not
    // confirm a Slack post or invoke the destination's onPosted callback.
    onPosted?.()
    emit({ event: 'cscb.poller.wedge_detected', instance_id: instanceId, channel: result.channelId,
      text, ok: false, error: result.code })
    return true
  }
  // convention: failures land in BOTH server.log and the trail JSONL.
  // A destination failure reaches server.log as the hold's episode line.
  if (!isDestinationFailure(result)) {
    logViaDeps(
      deps,
      `[slack] permission-poller: wedge warning postMessage failed for ${ref} (${instanceId})` +
        describeDestinationFailure(result),
    )
  }
  const event: Omit<TrailEventBase, 'ts'> & { [extra: string]: unknown } = {
    event: 'cscb.poller.wedge_detected',
    instance_id: instanceId,
    text,
    ok: false,
    error: safeFailureCode(result.code),
  }
  if (result.channelId !== undefined) event.channel = result.channelId
  emit(event)
  return false
}

/**
 * F4 — advance the wedge detector for one spawn observed this tick in
 * check_permission with an EMPTY `permission_requests` array. Increments the
 * per-spawn consecutive-empty-tick counter; when it crosses the K threshold
 * (`wedgeTripTicks`) for the first time this episode, logs, and sends the
 * one-shot warning to the persona's destination. The `warningFired` latch
 * suppresses per-tick spam after a confirmed or unknown post. A definite
 * failure leaves it unset, permitting a later retry. Retries are throttled to
 * one per {@link wedgeWarnRetryTicks} so a Slack outage cannot storm the API
 * at a 200 ms interval. A retry is also attempted only when the destination
 * hold allows: while the persona is held nothing is attempted
 * or logged, and the throttle is left as it is. The detector is re-armed by
 * `reconcileWedgeStates` dropping the spawn's state the moment it leaves the
 * wedged condition.
 */
async function observeWedgeCandidate(
  deps: PollerDeps,
  instanceId: string,
  persona: Persona,
): Promise<void> {
  const k = wedgeTripTicks(deps.intervalMs)
  let state = wedgeStates.get(instanceId)
  if (!state) {
    state = { personaKey: persona.key, emptyTicks: 0, warningFired: false, lastWarnAttemptTicks: 0 }
    wedgeStates.set(instanceId, state)
  }
  state.emptyTicks++
  if (state.emptyTicks < k || state.warningFired) return

  // Threshold crossed with no terminal warning attempt. Throttle retries: only
  // (re)attempt if this is the first attempt (lastWarnAttemptTicks === 0) or
  // enough ticks have elapsed since the last failed attempt.
  const retryEvery = wedgeWarnRetryTicks(deps.intervalMs)
  if (
    state.lastWarnAttemptTicks !== 0 &&
    state.emptyTicks - state.lastWarnAttemptTicks < retryEvery
  ) {
    return
  }
  // inside the persona's teardown window the warning is a
  // teardown notice, written once and latched as delivered.
  if (writeWedgeWarningInTeardown(deps, persona, instanceId)) {
    state.warningFired = true
    return
  }
  const text = buildWedgeWarningText(persona, instanceId)
  const attempt = destinationHoldFor(deps).begin(persona.key)
  if (!attempt) return
  // The attempt always ends, even on a throw (a no-op after its post), so a
  // retrying persona is never left held with no timer.
  try {
    state.lastWarnAttemptTicks = state.emptyTicks
    logViaDeps(
      deps,
      `[slack] permission-poller: spawn ${instanceId} for ${renderPersonaRef(persona.name, persona.key)} wedged in check_permission with zero open rows for ${state.emptyTicks} ticks (~${Math.round((state.emptyTicks * deps.intervalMs) / 1000)}s) — sending one-shot warning`,
    )
    // A confirmed or unknown warning consumes its one-shot attempt. Definite
    // refusal leaves the latch clear so a later eligible tick can retry.
    const latch = () => { state.warningFired = true }
    const warned = await postWedgeWarning(deps, attempt, instanceId, persona, text, latch)
    if (warned) latch()
  } finally {
    attempt.release()
  }
}

/**
 * F4 — re-arm the detector for any tracked spawn POSITIVELY observed
 * non-wedged this tick. A spawn leaves the wedged condition when it exits
 * check_permission, an open row appears, or it disappears entirely; in every
 * such case its instance id is absent from `observedEmpty`, so we drop its
 * state (counter AND fired flag) and a later genuine wedge alarms afresh.
 *
 * F4 follow-up: a spawn merely SKIPPED this tick due to a transient `get`
 * error or a non-conforming response (`skippedThisTick`) is NOT a positive
 * observation — resetting on it would let a single flaky AD connection zero the
 * counter and defer detection indefinitely. Such spawns are exempted (mirrors
 * the closed-row sweep's `nonConformingInstanceIds` exemption): their state is
 * preserved so the empty-tick count accumulates across transient read gaps.
 * The state of a spawn whose persona is not up (`isHeld`) is
 * preserved the same way, listed this tick or not.
 */
function reconcileWedgeStates(
  observedEmpty: Set<string>,
  skippedThisTick: Set<string>,
  isHeld: (personaKey: string) => boolean,
): void {
  for (const [instanceId, state] of [...wedgeStates]) {
    if (observedEmpty.has(instanceId)) continue
    if (skippedThisTick.has(instanceId)) continue
    if (isHeld(state.personaKey)) continue
    wedgeStates.delete(instanceId)
  }
}

function personaEligible(deps: PollerDeps, key: string): boolean {
  try { return deps.isPersonaEligible?.(key) ?? true } catch { return false }
}

async function runTick(deps: PollerDeps): Promise<void> {
  if (tickInFlight) {
    skippedTicks++
    // Fire exactly once when the streak crosses 5 (4 → 5 transition). Further
    // skips within the same streak are silent; the next successfully-started
    // tick body resets skippedTicks to 0 and re-arms the warning for a future
    // streak. Mirrors src/health-check.ts:55-62 — see that block for the
    // budget-exhaustion rationale.
    if (skippedTicks === 5) {
      logViaDeps(deps, `[slack] permission-poller: skipped ${skippedTicks} consecutive ticks — tick budget exceeded`)
    }
    return
  }
  tickInFlight = true
  skippedTicks = 0
  try {
    const client = deps.getClient()
    let rows: ListedPermissionRow[]
    try {
      // One list, at most one get per changed/first-seen row, check_permission
      // row or row with a tracked prompt, and at most one
      // get-permission per tracked prompt in the closing sweep: 1 + C + P
      // AD calls per tick. Both discovery projections share that get and
      // deduplicate in memory, with no per-request AD read or retry.
      const r = await client.list({ label: ['service=cscb'] })
      rows = r.spawns
    } catch (err) {
      if (!listFailing) {
        listFailing = true
        logFailureSafely(deps, buildListFailedLine(describeThrownValue(err)))
      }
      return
    }
    if (listFailing) {
      listFailing = false
      logFailureSafely(deps, LIST_RECOVERED_LINE)
    }
    forgetUnlistedNoLabelRows(rows)
    const listedIds = new Set(rows.map(row => row.instance_id))
    for (const id of listedObservations.keys()) if (!listedIds.has(id)) listedObservations.delete(id)
    const trackedInstances = new Set([...livePermissions.values()].map(entry => entry.instanceId))

    const seenComposite = new Set<string>()
    const nonConformingInstanceIds = new Set<string>()
    // F4: spawns observed this tick in check_permission with an empty
    // (conforming) permission_requests array. Any tracked wedge state NOT in
    // this set at tick-end is re-armed (the spawn left the wedged condition)…
    const wedgeObservedEmpty = new Set<string>()
    // …UNLESS the spawn was merely SKIPPED this tick due to a transient `get`
    // error or a non-conforming (null/undefined) open-rows response. F4
    // follow-up: a single flaky AD connection must not zero the wedge counter
    // and defer detection indefinitely. This is the analogue of the closed-row
    // sweep exempting `nonConformingInstanceIds`: we only reset wedge state for
    // spawns POSITIVELY observed non-wedged (non-empty rows, or confirmed gone
    // via ErrSpawnNotFound), never for spawns we simply could not read this
    // tick. Spawns in this set keep their prior emptyTicks/warningFired.
    const wedgeSkippedThisTick = new Set<string>()
    // instance IDs of the rows that threw this tick (`failedRows`).
    const rowsFailedThisTick = new Set<string>()
    for (const row of rows) {
      // a throw while handling this row, outside its requests, is caught
      // below; the tick goes on with the next row.
      try {
        // A tracked prompt must not fall into closure reconciliation merely
        // because its row is now explicitly outside this server's scope.
        if (Object.hasOwn(row.labels, CSCB_SERVER_LABEL_KEY) && row.labels[CSCB_SERVER_LABEL_KEY] !== deps.serverLabelValue) {
          nonConformingInstanceIds.add(row.instance_id)
          wedgeSkippedThisTick.add(row.instance_id)
          continue
        }
        const resolved = resolveRowPersona(deps, row)
        if (resolved.kind === 'not_applied') {
          // The spawn's requests may still be open in agent-director: exempt its
          // live entries from the closing sweep and keep its wedge state, as for
          // any other spawn not read this tick.
          nonConformingInstanceIds.add(row.instance_id)
          wedgeSkippedThisTick.add(row.instance_id)
          continue
        }
        if (resolved.kind === 'no_label') continue
        let persona = resolved.persona
        // A confirmed reload's step 1 may swap the applied set during any await
        // below: re-read the persona before each wedge attempt and prompt post,
        // so a prompt goes to the destination applied now. A persona gone by
        // then is skipped exactly as a row naming no applied persona is.
        const reResolve = (): boolean => {
          const current = deps.getPersona(persona.key)
          if (current && personaEligible(deps, current.key) && deps.isPersonaUp(current.key)) {
            persona = current
            return true
          }
          logRowNotApplied(deps, row, persona.key)
          nonConformingInstanceIds.add(row.instance_id)
          wedgeSkippedThisTick.add(row.instance_id)
          return false
        }
        if (!personaEligible(deps, persona.key)) continue
        if (!deps.isPersonaUp(persona.key)) {
          // no get, no prompt, no wedge tick for a persona that is
          // not up; its requests stay open, so hold its live entries and wedge
          // state exactly as for a spawn that could not be read this tick.
          noteNotUpSkip(deps, persona)
          nonConformingInstanceIds.add(row.instance_id)
          wedgeSkippedThisTick.add(row.instance_id)
          continue
        }

        // The old state-filtered list never read a latched row outside
        // check_permission. Leave those reads to its latch re-check; retain
        // the original permission observer and tracked-request closing sweep.
        if (row.state !== 'check_permission' && deps.isPersonaLatched?.(persona.key)) continue

        const previous = listedObservations.get(row.instance_id)
        if (previous?.hasGetTimestamp && typeof row.state_changed_at === 'string' && row.state === previous.state &&
            row.state_changed_at === previous.state_changed_at && row.state !== 'check_permission' &&
            !previous.hasOpenRequests && !trackedInstances.has(row.instance_id)) continue

        let got: GetResultWithPermissionRequests
        // this `get` (like the `list` above) is not one of
        // sites, so none of the decisions of `src/row-read-rules.ts`
        // applies here: a liveness note on the row, `provenance_conflict`
        // included, and a `pending` row with no launch start latch
        // no one, and a retired key's row read live with its mark set clears
        // no retired-key entry; they change nothing.
        try {
          got = (await withOutageDetection(persona.key, undefined, 'get', () =>
            client.get({ instance_id: row.instance_id })
          )) as unknown as GetResultWithPermissionRequests
        } catch (err) {
          if (!reResolve()) continue
          // ErrSpawnNotFound is a POSITIVE observation the spawn is gone — it left
          // check_permission, so let reconcileWedgeStates re-arm it (do NOT
          // exempt). Every other error is a transient read failure: exempt the
          // spawn from re-arming so its counter survives the flaky tick.
          if (isAdErrorInstance(err, ErrSpawnNotFound)) continue
          wedgeSkippedThisTick.add(row.instance_id)
          if (isAdErrorInstance(err, ErrSystemInstallDisappeared) || classifyAdError(err).errorClass === AD_ERROR_CLASS_ENVIRONMENT) {
            // Outage flag raised; skip per-event log.
            continue
          }
          logViaDeps(deps, `[slack] permission-poller: get failed for ${row.instance_id}: ${describeAgentDirectorFailure(err)}`)
          continue
        }

        if (!reResolve()) continue
        if (got.permission_requests === null || got.permission_requests === undefined ||
            got.unproven_requests === null || got.unproven_requests === undefined) {
          logViaDeps(deps, `[slack] permission-poller: non-conforming open-rows response for ${row.instance_id} — skipping`)
          nonConformingInstanceIds.add(row.instance_id)
          // F4 follow-up: a non-conforming response is a read we could not
          // trust, not a positive non-wedged observation — exempt from re-arming.
          wedgeSkippedThisTick.add(row.instance_id)
          // A missing additive projection must not suppress the original
          // permission_requests source. Its unknown contents still protect
          // tracked prompts and wedge state from false reconciliation.
          emitRowDecision(deps, 'non_conforming_skipped', row.instance_id, undefined)
          if (!reResolve()) continue
          if (got.permission_requests === null || got.permission_requests === undefined) continue
        }

        // F4: an EMPTY (but conforming) array is a spawn sitting in
        // check_permission with zero open rows — the silent-wedge signature.
        // Feed it to the detector; a non-empty array means the spawn is NOT
        // wedged, so it is intentionally excluded from wedgeObservedEmpty and
        // will be re-armed by reconcileWedgeStates below.
        if (got.unproven_requests != null && got.state === 'check_permission' && got.permission_requests.length === 0) {
          if (!reResolve()) continue
          wedgeObservedEmpty.add(row.instance_id)
          await observeWedgeCandidate(deps, row.instance_id, persona)
          if (!reResolve()) continue
        }

        // A main Stop may leave a background subagent's request awaiting an
        // answer on waiting/working/ask_user. AD exposes it here in every
        // live state. Keep every original permission_requests entry (including
        // decided requests awaiting delivery), then add only unanswered,
        // still-open unproven requests. The original projection takes priority.
        const permissions = [
          ...got.permission_requests,
          ...(got.unproven_requests ?? []).filter((perm) =>
            perm.decision === null && perm.unproven_since === null && perm.proven_gone_at === null),
        ]
        if (!nonConformingInstanceIds.has(row.instance_id)) {
          // Stop can land between list and get. Remember the snapshot whose
          // requests we inspected, so the next list of it needs no second read.
          // Missing get fields fall back to list, but an unverified timestamp
          // must keep the row eligible next tick (older AD binaries).
          listedObservations.set(row.instance_id, {
            personaKey: persona.key,
            state: got.state ?? row.state,
            state_changed_at: got.state_changed_at ?? row.state_changed_at,
            hasGetTimestamp: typeof got.state_changed_at === 'string',
            hasOpenRequests: permissions.length > 0,
          })
        }
        if (!reResolve()) continue
        for (const perm of permissions) {
          if (!reResolve()) break
          const key = makeCompositeKey(row.instance_id, perm.request_token)
          if (seenComposite.has(key)) continue
          seenComposite.add(key)
          // a throw while handling this request is its own; the row's
          // other requests go on. The key is already observed, so the request
          // is not swept as closed.
          try {
            const tracked = livePermissions.get(key)
            if (tracked && perm.delivery === 'fallen_back' && !tracked.relayFallbackShown) {
              const rendered = await renderClosureUpdate(deps, tracked, 'relay_fallen_back')
              if (!isCurrentPermission(deps, tracked)) break
              tracked.relayFallbackShown = rendered
            }
            if (tracked) {
              emitRowDecision(deps, 'already_tracked', row.instance_id, perm.request_token)
              continue
            }
            if (!reResolve()) break
            await dispatchPermissionPrompt(deps, row, persona, perm, key)
          } catch (err) {
            logFailureOnce(
              deps,
              failedRequests,
              key,
              buildPromptFailedLine(row.instance_id, perm.request_token, describeThrownValue(err)),
            )
          }
        }
      } catch (err) {
        // the row counts as one not read this tick: its tracked prompts
        // are not swept as closed and its wedge state is kept.
        nonConformingInstanceIds.add(row.instance_id)
        wedgeSkippedThisTick.add(row.instance_id)
        rowsFailedThisTick.add(row.instance_id)
        if (!failedRows.has(row.instance_id)) {
          failedRows.add(row.instance_id)
          logFailureSafely(deps, buildSpawnFailedLine(row.instance_id, describeThrownValue(err)))
        }
      }
    }
    for (const id of [...failedRows]) {
      if (!rowsFailedThisTick.has(id)) failedRows.delete(id)
    }

    // F4: re-arm the wedge detector for spawns no longer wedged (left
    // check_permission, gained an open row, or disappeared), but NOT for spawns
    // merely skipped by a transient read error this tick.
    // a not-up persona's wedge state and tracked prompts are
    // held even when its spawn was not listed this tick.
    const isHeld = (personaKey: string) => isHeldForNotUpPersona(deps, personaKey)
    reconcileWedgeStates(wedgeObservedEmpty, wedgeSkippedThisTick, isHeld)
    forgetUnobservedUnposted(deps, seenComposite, wedgeSkippedThisTick)

    // newly-closed reconciliation. Collect first, then reconcile —
    // avoids mutating the map while iterating it.
    const closedEntries: LivePermission[] = []
    for (const [key, entry] of livePermissions) {
      if (!personaEligible(deps, entry.personaKey)) continue
      // Discovered copies require reconciliation only while their persona
      // remains applied. Never retain an unrenderable removed-persona orphan.
      // Legacy singleton rows keep their existing not-applied protection.
      if (entry.reconcileCopies && !deps.getPersona(entry.personaKey)) {
        dropPermission(entry.instanceId, entry.requestToken)
        continue
      }
      if (seenComposite.has(key) && !entry.awaitingDelivery) continue
      if (nonConformingInstanceIds.has(entry.instanceId)) continue
      if (isHeld(entry.personaKey)) continue
      closedEntries.push(entry)
    }
    endNotUpSkips(deps)

    for (const entry of closedEntries) {
      if (isHeld(entry.personaKey)) continue
      // a throw while closing this entry is its own: the entry is kept
      // (tried again next tick) and the other closed entries go on.
      try {
        if (!isCurrentPermission(deps, entry)) continue
        let info: GetPermissionResult
        try {
          info = await withOutageDetection(entry.personaKey, undefined, 'get-permission', () =>
            getPermission(client, { request_token: entry.requestToken })
          )
        } catch (err) {
          if (!isCurrentPermission(deps, entry)) continue
          if (isAdErrorInstance(err, ErrSystemInstallDisappeared) || classifyAdError(err).errorClass === AD_ERROR_CLASS_ENVIRONMENT) {
            // Outage flag raised; skip per-event log.
            continue
          }
          if (isErrPermissionRequestNotFound(err)) {
            logViaDeps(deps, `[slack] permission-poller: get-permission not-found for ${entry.instanceId} token=${entry.requestToken} — generic deny + drop`)
            emitRowDecision(deps, 'not_found_generic_deny', entry.instanceId, entry.requestToken)
            const rendered = await renderClosureUpdate(deps, entry, 'not_found')
            if (isCurrentPermission(deps, entry) && (rendered || !entry.reconcileCopies)) dropPermission(entry.instanceId, entry.requestToken)
            continue
          }
          logViaDeps(deps, `[slack] permission-poller: get-permission failed for ${entry.instanceId} token=${entry.requestToken}: ${describeAgentDirectorFailure(err)}`)
          // transient retry: leave entry alive; next tick will retry.
          emitRowDecision(deps, 'transient_retry', entry.instanceId, entry.requestToken)
          continue
        }

        if (isHeld(entry.personaKey)) continue
        if (!isCurrentPermission(deps, entry)) continue
        // A recorded verdict does not prove delivery. Keep polling until AD
        // confirms it or reports the request fell back to its pane.
        if (info.delivery === 'not_confirmed') continue
        if (info.delivery === 'fallen_back' && (info.pane_answer === 'none' || info.pane_answer === 'intent')) {
          if (!entry.relayFallbackShown) {
            const rendered = await renderClosureUpdate(deps, entry, 'relay_fallen_back')
            if (!isCurrentPermission(deps, entry)) continue
            entry.relayFallbackShown = rendered
          }
          continue
        }
        const verdict = classifyVerdict(info)
        if (verdict === 'unknown') {
          logViaDeps(deps, `[slack] permission-poller: unknown verdict for ${entry.instanceId} token=${entry.requestToken} decision=${info.decision} decision_reason=${String(info.decision_reason)} — fail-closed generic deny`)
        }
        emitRowDecision(deps, 'reconciled_closed', entry.instanceId, entry.requestToken)
        const rendered = await renderClosureUpdate(deps, entry, verdict)
        if (isCurrentPermission(deps, entry) && (rendered || !entry.reconcileCopies)) dropPermission(entry.instanceId, entry.requestToken)
      } catch (err) {
        if (!isCurrentPermission(deps, entry)) continue
        logFailureOnce(
          deps,
          failedClosings,
          makeCompositeKey(entry.instanceId, entry.requestToken),
          buildClosingFailedLine(entry.instanceId, entry.requestToken, describeThrownValue(err)),
        )
      }
    }
    // this tick ran to its end, so the next tick that throws is logged.
    tickFailing = false
  } finally {
    tickInFlight = false
  }
}

// ---------------------------------------------------------------------------
// Not-up personas
// ---------------------------------------------------------------------------

/** Open the persona's not-up skip episode, logging its start line once. */
function noteNotUpSkip(deps: PollerDeps, persona: Pick<Persona, 'name' | 'key'>): void {
  if (notUpSkipping.has(persona.key)) return
  notUpSkipping.add(persona.key)
  logViaDeps(
    deps,
    `[slack] permission-poller: persona ${renderPersonaRef(persona.name, persona.key)} is not up — ` +
      'skipping its rows and holding its tracked prompts until it is up',
  )
}

/**
 * Whether state kept for `personaKey` (a tracked prompt, a wedge state) is
 * held this tick: the persona is applied and not up. The skip episode is
 * opened when it is. A persona no longer applied is not held.
 */
function isHeldForNotUpPersona(deps: PollerDeps, personaKey: string): boolean {
  if (!personaEligible(deps, personaKey)) return true
  const persona = deps.getPersona(personaKey)
  if (!persona || deps.isPersonaUp(personaKey)) return false
  noteNotUpSkip(deps, persona)
  return true
}

/** Close the skip episode of every persona that is up again (or no longer applied), logging its end line once. */
function endNotUpSkips(deps: PollerDeps): void {
  for (const key of [...notUpSkipping]) {
    if (!personaEligible(deps, key)) continue
    const persona = deps.getPersona(key)
    if (persona && !deps.isPersonaUp(key)) continue
    notUpSkipping.delete(key)
    logViaDeps(
      deps,
      persona
        ? `[slack] permission-poller: persona ${renderPersonaRef(persona.name, persona.key)} is up again — polling its rows again`
        : `[slack] permission-poller: persona=${key} is no longer applied — no longer skipping its rows`,
    )
  }
}

/** Outcome of resolving a listed row's persona. */
type RowPersona =
  | { kind: 'persona'; persona: Persona }
  | { kind: 'no_label' }
  | { kind: 'not_applied' }

/**
 * Resolve a listed row's persona from its `persona` label. A row
 * with no `persona` label (`no_label`) is logged once while it stays listed
 * (`noLabelLogged`), and one naming no applied persona (`not_applied`)
 * is logged; the caller skips both. The `channel` label is never read.
 */
function resolveRowPersona(deps: PollerDeps, row: ListRow): RowPersona {
  const key = row.labels[PERSONA_LABEL_KEY]
  if (!key) {
    if (!noLabelLogged.has(row.instance_id)) {
      noLabelLogged.add(row.instance_id)
      logViaDeps(deps, `[slack] permission-poller: spawn ${row.instance_id} has no persona label — skipping`)
    }
    return { kind: 'no_label' }
  }
  const persona = deps.getPersona(key)
  if (!personaEligible(deps, key)) return { kind: 'not_applied' }
  if (!persona) {
    logRowNotApplied(deps, row, key)
    return { kind: 'not_applied' }
  }
  return { kind: 'persona', persona }
}

/**
 * Forget the logged no-label row of every ID this tick's list doesn't hold
 * with no `persona` label, so such a row logs again when it is next listed.
 */
function forgetUnlistedNoLabelRows(rows: ListRow[]): void {
  if (noLabelLogged.size === 0) return
  const listed = new Set(rows.filter((row) => !row.labels[PERSONA_LABEL_KEY]).map((row) => row.instance_id))
  for (const id of [...noLabelLogged]) {
    if (!listed.has(id)) noLabelLogged.delete(id)
  }
}

/** Log that a listed row names no applied persona; the caller skips it. */
function logRowNotApplied(deps: PollerDeps, row: ListRow, key: string): void {
  logViaDeps(deps, `[slack] permission-poller: spawn ${row.instance_id} names no applied persona (persona=${key}) — skipping`)
}

/**
 * Log once per open request and reason why its prompt was not posted. A
 * later tick with the same reason is silent; a changed reason logs again.
 */
function logUnpostedOnce(deps: PollerDeps, compositeKey: string, reason: UnpostedReason, line: string): void {
  if (unpostedPrompts.get(compositeKey) === reason) return
  unpostedPrompts.set(compositeKey, reason)
  logViaDeps(deps, line)
}

/**
 * Log a failure line once per composite key in `record`:
 * `failedRequests` for a prompt, `failedClosings` for a closing. While the key
 * stays in the record, a later throw of the same kind for it is silent. The
 * key is recorded before the line, and the line never throws.
 */
function logFailureOnce(deps: PollerDeps, record: Set<string>, compositeKey: string, line: string): void {
  if (record.has(compositeKey)) return
  record.add(compositeKey)
  logFailureSafely(deps, line)
}

/**
 * Forget the not-posted, payload-rejection and failure records of
 * every request no longer observed, except for spawns that could not be read
 * this tick (their requests may still be open). A record of a request still
 * tracked (its prompt's trail event threw, or its closing threw) is kept; a
 * closing-failure record is forgotten when its entry is dropped.
 */
function forgetUnobservedUnposted(deps: PollerDeps, seenComposite: Set<string>, skippedThisTick: Set<string>): void {
  for (const record of perRequestRecords()) {
    for (const compositeKey of [...record.keys()]) {
      if (seenComposite.has(compositeKey) || livePermissions.has(compositeKey)) continue
      const instanceId = compositeKey.slice(0, compositeKey.indexOf('\x00'))
      if (skippedThisTick.has(instanceId) || (instanceId.startsWith('cscb_') && !personaEligible(deps, instanceId.slice('cscb_'.length)))) continue
      record.delete(compositeKey)
    }
  }
}

/**
 * Route one untracked open request to the persona's destination. A `dm` destination the resolver would refuse (DMs off or no
 * contact; the loader rejects both) is logged once and not tracked, with no
 * Slack call. A persona whose client is unavailable is logged once and not
 * tracked, so a later tick retries it. A persona the destination hold is
 * holding (its retry not due, or in flight) gets no Slack call, no row
 * decision and no line; the prompt stays untracked for a later tick.
 * Otherwise the `post_attempted` row decision is emitted and the prompt is
 * posted through the persona's client to its destination: the channel, or
 * the DM (opened if needed). The prompt is the full one, or, once Slack has
 * rejected the full prompt's message (`payloadRejections`), the short
 * one; once Slack has rejected the short one's too, nothing is done for the
 * request, with no line. A throw (the builder rejecting the row, a throwing
 * trail emitter or logger) propagates to the tick's per-request catch, after
 * the attempt, when one was begun, is released.
 */
async function dispatchPermissionPrompt(
  deps: PollerDeps,
  row: ListRow,
  persona: Persona,
  permission: PermissionRequestRow,
  compositeKey: string,
): Promise<void> {
  // AD can still include a decided request in its original projection.
  // Unknown earlier posts may have no live entry, but confirmed delivery
  // is not permission to derive another copy. Pending delivery is unchanged.
  if (permission.decision !== null && permission.delivery === 'delivered') return
  const rejection = payloadRejections.get(compositeKey)
  if (rejection?.stage === 'skipped' || postedWithoutTs.has(compositeKey)) return
  if (!personaEligible(deps, persona.key)) return
  const ref = renderPersonaRef(persona.name, persona.key)
  const destinations = destinationsFor(deps)
  const refusal = destinations.refusalOf(persona)
  if (refusal) {
    // Names the destination setting in force, read in the same step as the
    // refusal.
    logUnpostedOnce(
      deps,
      compositeKey,
      'destination-refused',
      `[slack] permission-poller: ${ref} has ${destinationSettingFrom(destinations, persona)} set to "dm" but ` +
        `${describeDmDestinationRefusal(refusal)} — prompt for ${row.instance_id} ` +
        `(request_token=${permission.request_token}) not posted and no DM opened`,
    )
    return
  }
  const web = deps.clientFor(persona.key)
  if (!web) {
    logUnpostedOnce(
      deps,
      compositeKey,
      'client-unavailable',
      `[slack] permission-poller: no Slack client for ${ref} — prompt for ${row.instance_id} ` +
        `(request_token=${permission.request_token}) not posted; retrying on a later tick`,
    )
    return
  }
  unpostedPrompts.delete(compositeKey)
  // Built before the attempt is begun, so a row the builder rejects (it
  // throws) never takes an attempt.
  const prompt = rejection === undefined
    ? buildPromptMessage(row, permission)
    : buildFallbackPromptMessage(row, permission, rejection.code)
  const attempt = destinationHoldFor(deps).begin(persona.key)
  if (!attempt) return
  // The attempt always ends, even on a throw (a no-op after its post), so a
  // retrying persona is never left held with no timer.
  try {
    emitRowDecision(deps, 'post_attempted', row.instance_id, permission.request_token)
    if (prompt.toolInputUnparsed) {
      logViaDeps(deps, `[slack] permission-poller: tool_input not JSON-parseable for ${row.instance_id} — using raw string`)
    }
    await postPermissionPrompt(deps, attempt, web, row, persona, permission, prompt)
  } finally {
    attempt.release()
  }
}

/** A prompt's message, built before its attempt is begun. */
interface PromptMessage {
  text: string
  blocks: ReturnType<typeof buildPermissionBlocks>
  /** `tool_input` was not a JSON object string; the raw string was used (logged once the attempt is begun). */
  toolInputUnparsed: boolean
  /** The short prompt posted after Slack rejected the full prompt's message. */
  fallback: boolean
}

/** A prompt's top-level `text`: `🤖🛠️ permission request: <tool>`, the name cut to `PROMPT_TOOL_NAME_MAX`. */
function promptText(toolName: string): string {
  return `🤖🛠️ permission request: ${promptToolName(toolName)}`
}

/** A discovered request may need a notice rather than actionable buttons. */
function promptNoticeStatus(permission: PermissionRequestRow): 'relay_fallen_back' | 'verdict_recorded' | undefined {
  if (permission.delivery === 'fallen_back') return 'relay_fallen_back'
  if (permission.delivery === 'not_confirmed' && permission.decision !== null) return 'verdict_recorded'
  return undefined
}

/**
 * Build the request plus actions or delivery notice. Invalid action identity
 * throws; raw tool-input fallback is logged only if a post is attempted.
 */
function buildPromptMessage(row: ListRow, permission: PermissionRequestRow): PromptMessage {
  // tool_input is a raw JSON string per the typed contract; parse for the
  // Block Kit builder, fall back to the raw string + warning on parse fail.
  let toolInput: Record<string, unknown>
  let toolInputUnparsed = false
  try {
    const parsed = JSON.parse(permission.tool_input) as unknown
    toolInput = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { raw: permission.tool_input }
  } catch {
    toolInputUnparsed = true
    toolInput = { raw: permission.tool_input }
  }
  const blocks = buildPermissionBlocks(
    permission.tool_name,
    toolInput,
    row.instance_id,
    permission.request_token,
  )
  const status = promptNoticeStatus(permission)
  const message = status
    ? buildPermissionStatusMessage(permissionRequestSectionFromBlocks(blocks), status)
    : { text: promptText(permission.tool_name), blocks }
  return { ...message, toolInputUnparsed, fallback: false }
}

/**
 * Build the short prompt posted after Slack rejected the full prompt's
 * message with the payload error `code`: the same `text`, and the
 * blocks of `buildFallbackPermissionBlocks`. Throws as `buildPromptMessage`
 * does; logs nothing.
 */
function buildFallbackPromptMessage(row: ListRow, permission: PermissionRequestRow, code: string): PromptMessage {
  // Keep the short request even when delivery changed after rejection. Never
  // resend the rejected full payload or recreate buttons on a notice retry.
  const blocks = buildFallbackPermissionBlocks(
    permission.tool_name,
    code,
    row.instance_id,
    permission.request_token,
  )
  const status = promptNoticeStatus(permission)
  const message = status
    ? buildPermissionStatusMessage(permissionRequestSectionFromBlocks(blocks), status)
    : { text: promptText(permission.tool_name), blocks }
  return { ...message, toolInputUnparsed: false, fallback: true }
}

/**
 * Post the prompt (built by `buildPromptMessage`, or the short one by
 * `buildFallbackPromptMessage`) to the persona's destination as the
 * destination hold's `attempt` (which reports the outcome to the hold; the
 * caller releases it) and register the live entry with the conversation it
 * was posted in. Every attempt emits one `cscb.chat_post.attempted`; a failed
 * DM open emits it with `ok: false` and no `channel`. A destination failure
 * is logged by the hold, once per episode. A failure of the message itself (a
 * payload error) is recorded in `payloadRejections` and logged here:
 * the full prompt's moves the request to the short prompt, the short
 * prompt's ends its posting; so each is logged once per request. A refusal
 * (logged by the resolver) makes no Slack call and emits nothing. A posted
 * prompt is registered before its trail event is emitted, so a throwing
 * emitter cannot leave it untracked and posted again. A click's concurrent
 * registration is merged, preserving its copies and pending delivery state;
 * a response from a forgotten permission lifetime cannot register anything.
 */
async function postPermissionPrompt(
  deps: PollerDeps,
  attempt: HoldAttempt,
  web: PollerSlackClient,
  row: ListRow,
  persona: Persona,
  permission: PermissionRequestRow,
  prompt: PromptMessage,
): Promise<void> {
  const { text, blocks } = prompt
  const requestSection = permissionRequestSectionFromBlocks(blocks)
  const emit = deps.emitTrail ?? defaultEmitTrail
  const compositeKey = makeCompositeKey(row.instance_id, permission.request_token)
  // A configuration swap alone retains the legacy returned singleton;
  // actual forget/teardown or reset invalidates this registration.
  const registrationCurrent = permissionPromptRegistrationGuard(persona.key)
  const isCurrent = () => registrationCurrent() && personaEligible(deps, persona.key)
  let registered = false
  // Registered at the success response despite join bookkeeping faults and
  // before hold or trail bookkeeping, so a posted prompt stays answerable and is never posted again.
  const register = (posted: DestinationPosted) => {
    if (!isCurrent()) return
    registered = true
    if (posted.ts) {
      if (livePermissions.has(compositeKey)) {
        // A click may have registered the lost original while this post was
        // in flight. Preserve its copy/render/delivery state and add this ts.
        rememberPermissionPromptCopy(row.instance_id, permission.request_token, persona.key,
          { channelId: posted.channelId, messageTs: posted.ts, requestSection })
      } else livePermissions.set(compositeKey, {
        instanceId: row.instance_id,
        requestToken: permission.request_token,
        personaKey: persona.key,
        channelId: posted.channelId,
        messageTs: posted.ts,
        requestSection,
        requestId: permission.request_id,
        handled: false,
        relayFallbackShown: permission.delivery === 'fallen_back',
        awaitingDelivery: permission.delivery === 'not_confirmed' && permission.decision !== null,
      })
    } else {
      postedWithoutTs.add(compositeKey)
    }
    payloadRejections.delete(compositeKey)
    failedRequests.delete(compositeKey)
  }
  const result = await attempt.post(persona, web, { text, blocks }, { surface: 'prompt', onPosted: register })
  if (!isCurrent()) return
  if (result.outcome === 'refused' || result.outcome === 'cancelled') return
  if (result.outcome === 'failed' || result.outcome === 'unknown') {
    // Definite failures reach the hold's episode log or the payload log
    // below, plus the trail. Unknown attempts are trail-only and remain
    // eligible under A2, without claiming a destination failure or a ts.
    if (result.outcome === 'failed' && !isDestinationFailure(result)) {
      // a payload error fails the same way however often the message
      // is posted, so it is never posted again. Recorded before the line, so a
      // throwing logger cannot bring the message back next tick.
      const tail = describeDestinationFailure(result)
      if (prompt.fallback) {
        payloadRejections.set(compositeKey, { stage: 'skipped' })
        logViaDeps(
          deps,
          buildFallbackPromptRejectedLine(result.step, row.instance_id, permission.request_token, tail),
        )
      } else {
        payloadRejections.set(compositeKey, { stage: 'fallback', code: result.code })
        logViaDeps(deps, buildPromptRejectedLine(result.step, row.instance_id, permission.request_token, tail))
      }
    }
    const event: Omit<TrailEventBase, 'ts'> & { [extra: string]: unknown } = {
      event: 'cscb.chat_post.attempted',
      instance_id: row.instance_id,
      request_token: permission.request_token,
      text,
      blocks,
      ok: false,
      error: safeFailureCode(result.code),
    }
    if (result.channelId !== undefined) event.channel = result.channelId
    emit(event)
    return
  }
  const channelId = result.channelId
  const messageTs = result.ts
  // A resolver that did not run the callback still registers before the trail event.
  if (!registered) register(result)
  // emit on success (and on the no-ts edge case below) with the
  // Slack-returned ts. Full text + blocks pass through verbatim.
  emit({
    event: 'cscb.chat_post.attempted',
    instance_id: row.instance_id,
    request_token: permission.request_token,
    channel: channelId,
    text,
    blocks,
    ok: true,
    slack_ts: messageTs,
  })
  if (!messageTs) {
    logViaDeps(deps, buildPromptPostedWithoutTsLine(row.instance_id, permission.request_token))
  }
}

// ---------------------------------------------------------------------------
// Verdict classification + closure rendering
// ---------------------------------------------------------------------------

export { RELAY_FALLEN_BACK_TEXT } from './permission-notices.ts'

/** Discriminated verdict tag produced from a `get-permission` response. */
export type VerdictTag =
  | 'operator_allow'
  | 'operator_deny'
  | 'relay_fallen_back'
  | 'timeout'
  | 'find_missing'
  | 'unknown'
  | 'not_found'

/**
 * Map the AD `decision` + `decision_reason` pair to a verdict tag. The mapping
 * is intentionally strict: ANY combination outside the four canonical pairs
 * (including allow with non-null reason, or deny with an unrecognized reason)
 * collapses to `'unknown'` — the fail-closed generic deny path.
 */
export function classifyVerdict(info: GetPermissionResult): VerdictTag {
  if (info.delivery !== 'delivered' && !(info.delivery === 'fallen_back' && ['sent', 'outside', 'tool_ran'].includes(info.pane_answer))) return 'unknown'
  if (info.decision === 'allow' && (info.decision_reason === null || ['pane', 'pane_outside', 'tool_ran'].includes(info.decision_reason ?? ''))) return 'operator_allow'
  if (info.decision === 'deny') {
    if (['operator', 'pane', 'pane_outside'].includes(info.decision_reason ?? '')) return 'operator_deny'
    if (info.decision_reason === 'timeout') return 'timeout'
    if (info.decision_reason === 'find_missing') return 'find_missing'
  }
  return 'unknown'
}

/**
 * Map AD's classified verdict to the shared request-plus-status rendering.
 * Clicks and reconciliation use the same display builder, preserving each
 * copy's posted request with identical Allowed/Denied text. Unknown and
 * not-found outcomes keep their existing generic-deny rendering.
 */
function buildVerdictRendering(tag: VerdictTag, requestSection: PermissionRequestSnapshot['requestSection']): { text: string; blocks: unknown[] } {
  let status: PermissionStatus
  switch (tag) {
    case 'relay_fallen_back':
      status = 'relay_fallen_back'
      break
    case 'operator_allow':
      status = 'allowed'
      break
    case 'operator_deny':
      status = 'denied_by_operator'
      break
    case 'timeout':
      status = 'timed_out'
      break
    case 'find_missing':
      status = 'session_ended'
      break
    case 'unknown':
    case 'not_found':
      status = 'closed'
      break
  }
  return buildPermissionStatusMessage(requestSection, status)
}

/** A forgotten/replaced entry cannot render or drop a later life's state. */
function isCurrentPermission(deps: PollerDeps, entry: LivePermission): boolean {
  return personaEligible(deps, entry.personaKey) && livePermissions.get(makeCompositeKey(entry.instanceId, entry.requestToken)) === entry &&
    (!entry.reconcileCopies || deps.getPersona(entry.personaKey) !== undefined)
}

/**
 * Fan one AD verdict out to the request's known Slack copies, through its
 * original persona and conversations. No destination resolution, DM switch
 * read or open is needed. Failed discovered-copy rendering is retained for
 * a later tick; the legacy singleton path remains best effort. Successful
 * copies are not repeated while a sibling copy waits for its rendering.
 */
async function renderClosureUpdate(
  deps: PollerDeps,
  entry: LivePermission,
  tag: VerdictTag,
): Promise<boolean> {
  // One AD result fans out to every known Slack copy. Legacy single-message
  // closure remains best effort; discovered copies retain failed rendering.
  const copies = permissionPromptCopies(entry)
  let complete = true
  for (const copy of copies) {
    if (!isCurrentPermission(deps, entry)) return false
    if (tag === 'relay_fallen_back' && copy.relayFallbackShown) continue
    if (tag !== 'relay_fallen_back' && entry.reconcileCopies && copy.handled) continue
    const ok = await renderClosureCopy(deps, entry, copy, tag)
    if (!isCurrentPermission(deps, entry)) return false
    if (ok) {
      if (tag === 'relay_fallen_back') copy.relayFallbackShown = true
      else copy.handled = true
    }
    if (!ok) complete = false
  }
  if (tag !== 'relay_fallen_back') entry.handled = copies.every(copy => copy.handled)
  return complete
}

/** Render one copy without resolving the persona's current destination. */
async function renderClosureCopy(
  deps: PollerDeps,
  entry: LivePermission,
  copy: PermissionPromptCopy,
  tag: VerdictTag,
): Promise<boolean> {
  const web = deps.clientFor(entry.personaKey)
  if (!web) {
    const persona = deps.getPersona(entry.personaKey)
    const ref = persona ? renderPersonaRef(persona.name, persona.key) : `persona=${entry.personaKey}`
    logViaDeps(
      deps,
      `[slack] permission-poller: no Slack client for ${ref} — closure update for ` +
        `${entry.instanceId} token=${entry.requestToken} (verdict=${tag}) skipped`,
    )
    return false
  }
  if (!copy.requestSection && !copy.requestSectionUnavailableLogged) {
    copy.requestSectionUnavailableLogged = true
    logViaDeps(deps, PERMISSION_REQUEST_SECTION_UNAVAILABLE_LINE)
  }
  const { text, blocks } = buildVerdictRendering(tag, copy.requestSection)
  const emit = deps.emitTrail ?? defaultEmitTrail
  const envelope = {
    event: 'cscb.chat_update.attempted',
    instance_id: entry.instanceId,
    request_token: entry.requestToken,
    channel: copy.channelId,
    message_ts: copy.messageTs,
    text,
    blocks,
    verdict_tag: tag as ClosureVerdictTag,
    triggered_by: 'poller' as const,
  }
  try {
    await web.chat.update({
      channel: copy.channelId,
      ts: copy.messageTs,
      text,
      blocks: blocks as never,
    })
    emit({ ...envelope, ok: true })
    return true
  } catch (err) {
    // failures land in BOTH server.log and the trail JSONL.
    logViaDeps(
      deps,
      `[slack] permission-poller: closure chat.update failed for ${entry.instanceId} token=${entry.requestToken} ` +
        `(verdict=${tag})${describeSlackCallFailure(err)}`,
    )
    emit({ ...envelope, ok: false, error: classifySlackError(err) })
  }
  return false
}

// ---------------------------------------------------------------------------
// Public start / stop
// ---------------------------------------------------------------------------

/**
 * The interval's last-resort catch: a tick that threw past its
 * per-row, per-request and per-closed-entry catches (e.g. the `list` result
 * not iterable, or a throw in the wedge re-arm) is logged once until a tick
 * runs to its end. Never throws, so the tick's promise never rejects unhandled.
 */
function noteTickFailure(deps: PollerDeps, err: unknown): void {
  if (tickFailing) return
  tickFailing = true
  logFailureSafely(deps, buildTickFailedLine(describeThrownValue(err)))
}

/**
 * Start the poller. Safe to call once after Socket Mode is up; idempotent
 * (a second call is a no-op).
 */
export function startPermissionPoller(deps: PollerDeps): void {
  if (pollerHandle !== null) return
  listFailing = false
  depsRef = deps
  const setIntervalFn = deps.setInterval ?? setInterval
  pollerHandle = setIntervalFn(() => {
    // Fire-and-forget. runTick catches agent-director read failures, and a
    // throw while handling one row, one open request or one closed entry (a
    // row the prompt builder rejects: an instance ID without the `cscb_`
    // prefix, or an empty `request_token`; a throwing injected `emitTrail` or
    // `log`) is caught there, logged once and the tick goes on with the rest
    //. Anything that still escapes ends that tick only and is caught
    // here (`noteTickFailure`), so the promise never rejects unhandled. The
    // tick's `finally` still clears the in-flight flag, and any hold attempt
    // begun is released, so the next tick runs as usual.
    runTick(deps).catch((err: unknown) => noteTickFailure(deps, err))
  }, deps.intervalMs) as unknown as ReturnType<typeof setInterval>
}

/** Stop the poller. Safe to call multiple times. */
export function stopPermissionPoller(): void {
  listFailing = false
  if (pollerHandle === null) return
  const clearIntervalFn = depsRef?.clearInterval ?? clearInterval
  clearIntervalFn(pollerHandle)
  pollerHandle = null
}
