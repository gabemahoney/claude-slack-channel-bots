/**
 * persona-diagnostics.ts — Persona diagnostic class labels and the
 * broken-persona log line (with to).
 *
 * Every persona diagnostic line carries exactly one class label. This module
 * owns the closed set of labels and the one formatter that turns a structured
 * diagnostic into a single `[slack]` server-log line: the class, `personas[i]`,
 * the persona rendered by `renderPersonaRef` (JSON-quoted name, key beside
 * it), the JSON-quoted path when there is one, and the cause.
 *
 * The cause is supplied by the caller. It must be a single line and must
 * describe a bad token only by its key and the rule it breaks (for example
 * "bot_token must start with xoxb-"), never by its value. The formatter takes
 * no file contents and renders nothing but the fields below.
 *
 * Pure module: no module-scope side effects, no file-system,
 * environment, network or console access. Building a line never emits it;
 * emitting is the caller's job, through an injected `PersonaDiagnosticLogger`.
 * These lines never go to `startup-errors.log`, and no log file is added.
 *
 * The labels cover credentials refused, Slack unreachable, connection lost
 * and restored, the unclaimed channel and the DM drop, the per-persona start
 * line, the destination failure, the failed credentials change, the
 * unresolvable claude_config_dir, the channel a persona hears in open
 * mode, and the channel delivery its agent stores. The channel causes are built here once:
 * `openChannelCause`, `channelDeliverySetCause`, `unclaimedChannelCause`
 * for strict mode, and `fungibleUnclaimedChannelCause` with its exported
 * reason texts for open mode. None carries message text, a user ID or a
 * token.
 *
 * SPDX-License-Identifier: MIT
 */

import type { DeliveryMode } from './config.ts'
import type { FungibleChannelType, FungibleRefusal } from './delivery-decision.ts'
import type { AcceptedRecord } from './delivery-queue.ts'
import { redactSlackLogText } from './slack-log-redaction.ts'
import { renderPersonaRef } from './persona-identity.ts'

// ---------------------------------------------------------------------------
// Class labels
// ---------------------------------------------------------------------------

/** The credentials file does not exist. */
export const PERSONA_CREDENTIALS_MISSING = 'persona-credentials-missing'

/** The credentials file exists but cannot be read. */
export const PERSONA_CREDENTIALS_UNREADABLE = 'persona-credentials-unreadable'

/** The credentials file was read but is not valid, or is another applied persona's file. */
export const PERSONA_CREDENTIALS_INVALID = 'persona-credentials-invalid'

/**
 * Slack refused a token: a Web API platform error (`ok: false`) other than the
 * transient ones, from `auth.test` (bot token) or the Socket Mode open (app
 * token). The persona is credentials-broken.
 */
export const PERSONA_CREDENTIALS_REFUSED = 'persona-credentials-refused'

/** A configured Bot with no supported Agent declaration. */
export const PERSONA_AGENT_REFUSED = 'persona-agent-refused'

export function personaAgentRefusedLogLine(message: string): string {
  return `[slack] ${PERSONA_AGENT_REFUSED}: ${message}`
}

/**
 * Slack could not be reached while validating a token; retried with backoff
 * Logged when the cause starts and when it clears.
 */
export const PERSONA_SLACK_UNREACHABLE = 'persona-slack-unreachable'

/**
 * A persona's Socket Mode connection that was up closed without the server
 * closing it; the server reopens it. Logged once per outage,
 * when the connection drops, not on each reopen attempt.
 */
export const PERSONA_CONNECTION_LOST = 'persona-connection-lost'

/** A lost persona connection is open again. Logged once, when the reopen succeeds. */
export const PERSONA_CONNECTION_RESTORED = 'persona-connection-restored'

/** The working directory does not exist. */
export const PERSONA_DIRECTORY_MISSING = 'persona-directory-missing'

/** The working directory is not a usable directory, or is another applied persona's. */
export const PERSONA_DIRECTORY_UNUSABLE = 'persona-directory-unusable'

/**
 * A channel message was not delivered because no persona serves its channel
 * Strict mode: a message in a
 * channel that no applied persona lists, logged by each receiving persona,
 * and not logged when another applied persona lists the channel
 * (`unclaimedChannelCause`). Open mode: a `message` event refused on the
 * open path, with the reason (`fungibleUnclaimedChannelCause`). The cause
 * names the channel.
 */
export const UNCLAIMED_CHANNEL = 'unclaimed-channel'

/**
 * A direct message reached a persona whose DMs switch (`dm.enabled`) is off,
 * and was dropped. The cause names the conversation, the ts and
 * `dm.enabled`, never the message text.
 */
export const PERSONA_DM_DROPPED = 'persona-dm-dropped'

/**
 * A persona's bring-up is starting: one line per applied
 * persona at start, naming the persona and its key, before any line about
 * the persona's bring-up outcome.
 */
export const PERSONA_START = 'persona-start'

/**
 * A post to a persona's destination (its `permission_prompts` channel, or its
 * DM with `dm.contact`) failed: the open (`conversations.open`) or the post
 * (`chat.postMessage`) was refused or did not go through. The
 * persona's prompts and notices are held and retried with backoff. Logged
 * once when the episode starts, naming the destination, the failed step and
 * the Slack error code (and `im:write` for `missing_scope` on the open), and
 * once when it clears.
 */
export const PERSONA_DESTINATION_FAILED = 'persona-destination-failed'

/**
 * A confirmed change to a persona's credentials file cannot be used (
 * credentials row): the new file is missing, unreadable,
 * locally invalid or another applied persona's credentials file, or Slack
 * refused a token in it. The old connection (or the held content of a
 * persona that is retrying) stays in use and the change stays pending
 * Built with `formatCredentialsChangeFailed`.
 */
export const PERSONA_CREDENTIALS_CHANGE_FAILED = 'persona-credentials-change-failed'

/**
 * A persona's effective `claude_config_dir` cannot be resolved to a real path
 * a symlink on its path points to nothing, or resolving it failed
 * (an unmounted drive, a dropped network mount). The persona is not up
 * (retrying), has no Slack connection and is not launched; its
 * agent-director row is kept, and it connects and launches once the
 * directory resolves. Logged once when the cause starts and once when it
 * clears (`cleared: …`).
 */
export const PERSONA_CONFIG_DIR_UNRESOLVABLE = 'persona-config-dir-unresolvable'

/**
 * A persona heard a channel in open mode: the
 * first event in the persona's life that took its open path for that
 * channel, delivered or not. Logged once per persona life and channel, to
 * `server.log` only. The cause (`openChannelCause`) names the channel ID,
 * `public` or `private`, and the persona's saved channel delivery
 * (`off`, `mentions`, `all` or `thread_hybrid`); the line has no path.
 */
export const PERSONA_OPEN_CHANNEL = 'persona-open-channel'

/**
 * A persona's agent stored a channel delivery with `set_channel_delivery`
 * : one line per new durable application, after
 * the store's write succeeded, to `server.log` only; nothing is posted to
 * Slack. The cause (`channelDeliverySetCause`) names the channel ID, the
 * stored choice before the call (`none` when there was none) and after it,
 * and the persona's saved channel delivery (`off`, `mentions`, `all` or
 * `thread_hybrid`); the line has no path.
 */
export const PERSONA_CHANNEL_DELIVERY_SET = 'persona-channel-delivery-set'

export const PERSONA_THREAD_STAMP_UNDECIDED = 'persona-thread-stamp-undecided'
export function threadStampUndecidedCause(channel: string): string {
  return `channel=${safe(channel)}: thread-dependent replies remain unacknowledged until the shared-state restoration is reviewed and applied; finite Slack retries do not guarantee recovery of never-accepted events. Check the app's event subscriptions and resend missing replies after recovery.`
}

export const MESSAGE_NOT_SAVED = 'message-not-saved'
export const MESSAGE_RECEIVED = 'message-received'
export const MESSAGE_DELIVERED = 'message-delivered'
export const MESSAGE_ABANDONED = 'message-abandoned'
export const MESSAGE_RETYPED = 'message-retyped'
export const MESSAGE_NOT_TAKEN_IN = 'message-not-taken-in'
export const MESSAGE_PARTIAL_RECEIPT = 'message-partial-receipt'
export const DELIVERY_STUCK = 'delivery-stuck'
export const MESSAGES_WAITING = 'messages-waiting'
export const QUEUE_RECORD_UNREADABLE = 'queue-record-unreadable'
export const QUEUE_UNWRITABLE = 'queue-unwritable'
export const QUEUE_KEPT = 'queue-kept'
export const SYSTEM_PROMPT_UNWRITABLE = 'system-prompt-unwritable'
export const DELIVERY_DIAGNOSTIC_CLASSES = [MESSAGE_NOT_SAVED, MESSAGE_RECEIVED, MESSAGE_DELIVERED, MESSAGE_ABANDONED, MESSAGE_RETYPED, MESSAGE_NOT_TAKEN_IN, MESSAGE_PARTIAL_RECEIPT, DELIVERY_STUCK, QUEUE_RECORD_UNREADABLE, QUEUE_UNWRITABLE, QUEUE_KEPT, SYSTEM_PROMPT_UNWRITABLE] as const
export type DeliveryDiagnosticClass = typeof DELIVERY_DIAGNOSTIC_CLASSES[number]
export const THREAD_MEMORY_NOT_SAVED = 'thread-memory-not-saved'
export const THREAD_MEMORY_UNREADABLE = 'thread-memory-unreadable'
export const THREAD_MEMORY_JOINS_LOST = 'thread-memory-joins-lost'
export const THREAD_MEMORY_CHANGED_WHILE_STOPPED = 'thread-memory-changed-while-stopped'
export const THREAD_MEMORY_RECOVERED = 'thread-memory-recovered'
export const THREAD_MEMORY_QUARANTINED = 'thread-memory-quarantined'
export const THREAD_MEMORY_COMPACTION_FAILED = 'thread-memory-compaction-failed'
export const THREAD_MEMORY_COMPACTION_RECOVERED = 'thread-memory-compaction-recovered'
export const THREAD_MEMORY_REMOVAL_FAILED = 'thread-memory-removal-failed'
export const THREAD_MEMORY_SEAL_UNREADABLE = 'thread-memory-seal-unreadable'
export const THREAD_MEMORY_SEAL_NOT_SAVED = 'thread-memory-seal-not-saved'
export const THREAD_MEMORY_SEAL_SAVED = 'thread-memory-seal-saved'
export const THREAD_MEMORY_HOLDS_NOT_RESOLVED = 'thread-memory-holds-not-resolved'
export const THREAD_MEMORY_HOLDS_RESOLVED = 'thread-memory-holds-resolved'
export const THREAD_MEMORY_DIAGNOSTIC_CLASSES = [
  THREAD_MEMORY_NOT_SAVED, THREAD_MEMORY_UNREADABLE, THREAD_MEMORY_JOINS_LOST,
  THREAD_MEMORY_CHANGED_WHILE_STOPPED, THREAD_MEMORY_RECOVERED, THREAD_MEMORY_QUARANTINED,
  THREAD_MEMORY_COMPACTION_FAILED, THREAD_MEMORY_REMOVAL_FAILED, THREAD_MEMORY_SEAL_UNREADABLE,
  THREAD_MEMORY_SEAL_NOT_SAVED, THREAD_MEMORY_HOLDS_NOT_RESOLVED,
  THREAD_MEMORY_COMPACTION_RECOVERED, THREAD_MEMORY_SEAL_SAVED, THREAD_MEMORY_HOLDS_RESOLVED,
] as const
export type ThreadMemoryDiagnosticClass = typeof THREAD_MEMORY_DIAGNOSTIC_CLASSES[number]
export const SHARED_STATE_UNRESOLVED = 'shared-state-unresolved'
export const MEMBERSHIP_EVIDENCE_UNRESOLVED = 'membership-evidence-unresolved'
export const SHARED_STATE_RECOVERED = 'shared-state-recovered'
export const SHARED_STATE_DIAGNOSTIC_CLASSES = [SHARED_STATE_UNRESOLVED, MEMBERSHIP_EVIDENCE_UNRESOLVED, SHARED_STATE_RECOVERED] as const
export type SharedStateDiagnosticClass = typeof SHARED_STATE_DIAGNOSTIC_CLASSES[number]
export type SharedStateCause = 'unsynced' | 'evidence-changed' | 'restoration-staged' | 'retirement-unresolved' | 'not-saved'
export type SharedStateClosing = 'state' | 'evidence' | 'repair'
export type MembershipHistoryEvidence = 'absence-order' | 'event-history'
export type MembershipReportProblem = 'deadline' | 'access' | 'authentication' | 'installation-unverified' | 'malformed-page' |
  'current-membership-missing' | 'eligibility-missing' | 'event-order-conflict'
export interface SharedStateReportScope {
  channels: readonly string[]
  all?: boolean
  dm?: boolean
  /** Membership-only reporting: usable means decided (including ineligible),
   * not unrestricted intake. Staged Channel Stamps still hold dependent replies. */
  repairPending?: { usable: readonly string[]; held: readonly string[] }
}
export interface MembershipReportEvidence {
  history?: readonly { channel: string; evidence: MembershipHistoryEvidence }[]
  problem?: MembershipReportProblem
  slackError?: string
  nextAttemptAt?: number
}
export const SHARED_STATE_SLACK_RETRY_WARNING = 'Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.'
export const SHARED_STATE_STAGED_SLACK_RETRY_WARNING = 'Only messages whose intake is held remain unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.'
/** Keep the configured path separate from identifiers and untrusted failures,
 * so token-shaped directories remain complete and safely quoted. */
export function buildSharedStateDiagnostic(kind: SharedStateDiagnosticClass, persona: string, identity: string, detail = '', configuredPath?: string): string {
  const path = configuredPath === undefined ? '' : ` path=${JSON.stringify(configuredPath).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}`
  return `[slack] ${kind}: persona=${safe(persona)} ${safe(identity)}${path}${detail ? ` ${safe(detail)}` : ''}`.replace(/[\u2028\u2029]/g, ' ').trimEnd()
}
const sharedScopeIdentity = (scope: SharedStateReportScope, inventory = false): string =>
  `${inventory ? 'scope=inventory known_channels=' : `${scope.all ? 'scope=all ' : ''}channels=`}${JSON.stringify(scope.channels)}${scope.dm ? ' dm=true' : ''}` +
  (scope.repairPending ? ` repair_pending=true membership_decided=${JSON.stringify(scope.repairPending.usable)} membership_held=${JSON.stringify(scope.repairPending.held)}` : '')
export function buildSharedStateUnresolvedLine(key: string, scope: SharedStateReportScope, cause: SharedStateCause, path: string, failure = ''): string {
  const inventory = cause === 'not-saved' && scope.all === true
  const next: Record<SharedStateCause, string> = {
    unsynced: 'finish the write at configuration checks; check disk/filesystem; if evidence changes, existing recovery can still finish when exact pending bytes return and sync succeeds; if recovery cannot finish, use reviewed restoration or explicit replacement and restart',
    'evidence-changed': 'preserve evidence; existing recovery can still finish without restarting when exact pending bytes return and sync succeeds; if recovery cannot finish, use reviewed restoration or explicit replacement and restart; unrestorable choices must be set again',
    'restoration-staged': 'restart to review and confirm staged restoration; channel lists describe membership readiness only; thread-dependent replies in thread_hybrid channels stay held and unacknowledged while Channel Stamps are undecided; otherwise eligible @mentions, Broadcasts and other intake independent of Channel Stamps continue',
    'retirement-unresolved': 'retirement recovery retries at configuration checks; check the state directory disk',
    'not-saved': (inventory ? 'complete membership inventory not saved; verified usable channels keep working; only intake depending on missing membership evidence stays held and unacknowledged; recovery requires a complete membership inventory; ' : '') +
      'membership reconciliation retries in the background; check the state directory disk',
  }
  return buildSharedStateDiagnostic(SHARED_STATE_UNRESOLVED, key, `cause=${cause} ${sharedScopeIdentity(scope, inventory)}`,
    `${failure ? `${failure}; ` : ''}${next[cause]}. ${cause === 'restoration-staged' ? SHARED_STATE_STAGED_SLACK_RETRY_WARNING : SHARED_STATE_SLACK_RETRY_WARNING}`, path)
}
export function buildMembershipEvidenceUnresolvedLine(key: string, scope: SharedStateReportScope, evidence: MembershipReportEvidence, path: string, failure = ''): string {
  const history = evidence.history?.map(item => `${item.channel}:${item.evidence}`).join(',') ?? ''
  return buildSharedStateDiagnostic(MEMBERSHIP_EVIDENCE_UNRESOLVED, key,
    `cause=${history ? 'history' : 'scan-ended'} ${sharedScopeIdentity(scope)}`,
    (history ? `missing_evidence=[${history}] ` : '') + (evidence.problem ? `problem=${evidence.problem} ` : '') +
      (evidence.slackError ? `slack_error=${evidence.slackError} ` : '') +
      (evidence.nextAttemptAt === undefined ? '' : `next_attempt_at=${evidence.nextAttemptAt} `) +
    `${failure ? `${failure}; ` : ''}` + (history ? 'history needs explicit absence replacement or reviewed restoration; retries and time cannot settle it. ' :
      'background scans retry; restore the named access, authorization, installation or membership evidence; retries and time do not establish missing facts. ') + SHARED_STATE_SLACK_RETRY_WARNING, path)
}
export function buildSharedStateRecoveredLine(key: string, scope: SharedStateReportScope, closing: SharedStateClosing, path: string, failure = ''): string {
  return buildSharedStateDiagnostic(SHARED_STATE_RECOVERED, key, `cause=${closing} closed=${closing} ${sharedScopeIdentity(scope)}`,
    `${failure ? `${failure}; ` : ''}state and current membership trustworthy; held messages are decided now. Slack retries are finite; messages Slack stopped retrying are not recovered.`, path)
}
const safe = (text: string): string => redactSlackLogText(text).replace(/[\r\n]/g, ' ')
/**
 * Explicit metadata allowlist: redaction alone is not message-body exclusion.
 * A Reaction Item names its conversation, its event ts and its reactor, like a
 * Slack message; it has no injected sender.
 */
export function deliveryIdentity(a: Pick<AcceptedRecord, 'source' | 'channel' | 'sender' | 'ts' | 'user' | 'bot_id' | 'via'>): string {
  return `source=${a.source} ${a.source === 'slack' || a.source === 'reaction' ? `chat_id=${JSON.stringify(safe(a.channel ?? ''))}` : `sender=${JSON.stringify(safe(a.sender ?? ''))}`} ts=${JSON.stringify(safe(a.ts))} sender_id=${JSON.stringify(safe(a.user ?? a.bot_id ?? a.sender ?? 'unknown'))}` +
    (a.source === 'slack' && a.via === 'thread' ? ' via=thread' : '')
}
export function buildDeliveryDiagnostic(kind: DeliveryDiagnosticClass, persona: string, identity: string, detail = ''): string {
  return `[slack] ${kind}: persona=${safe(persona)} ${safe(identity)}${detail ? ` ${safe(detail)}` : ''}`.trimEnd()
}
export function buildMessageAbandonedLine(persona: string, accepted: AcceptedRecord, at: number): string {
  // The configured reference is preserved; identity fields remain untrusted.
  return `[slack] ${MESSAGE_ABANDONED}: persona=${persona.replace(/[\r\n]/g, ' ')} ${safe(deliveryIdentity(accepted))} at=${at}`
}
/** Configured paths have their own field: quote them without treating a
 * token-shaped directory as a credential. All untrusted text stays redacted. */
export function buildThreadMemoryDiagnostic(kind: ThreadMemoryDiagnosticClass, persona: string, identity: string, detail = '', configuredPath?: string): string {
  const path = configuredPath === undefined ? '' : ` path=${JSON.stringify(configuredPath).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}`
  return `[slack] ${kind}: persona=${safe(persona)}${identity ? ` ${safe(identity)}` : ''}${path}${detail ? ` ${safe(detail)}` : ''}`.trimEnd()
}
/** Shared by live intake and released Memory Holds. The caller supplies
 * describeSlackCallFailure's safe tail, never the thrown value itself. */
export function buildPostAcceptPreparationFailedLine(failure: string): string {
  return `[slack] persona-routing: post-accept preparation failed${safe(failure).replace(/[\u2028\u2029]/g, ' ')}`
}
export function buildQueuedMessageRetryLine(key: string): string {
  return `[slack] Queued message: persona=${safe(key)} has its tmux-unavailable outage raised with no retry timer — no restart scheduled; arming one`
}
export function queueErrorCode(error: unknown): string {
  try { const code = (error as { code?: unknown })?.code; return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'unknown' } catch { return 'unknown' }
}

/** Every persona diagnostic class label, in a fixed order. */
export const PERSONA_DIAGNOSTIC_CLASSES = [
  PERSONA_THREAD_STAMP_UNDECIDED,
  ...DELIVERY_DIAGNOSTIC_CLASSES,
  ...THREAD_MEMORY_DIAGNOSTIC_CLASSES,
  ...SHARED_STATE_DIAGNOSTIC_CLASSES,
  PERSONA_START,
  PERSONA_CREDENTIALS_MISSING,
  PERSONA_CREDENTIALS_UNREADABLE,
  PERSONA_CREDENTIALS_INVALID,
  PERSONA_CREDENTIALS_REFUSED,
  PERSONA_AGENT_REFUSED,
  PERSONA_SLACK_UNREACHABLE,
  PERSONA_CONNECTION_LOST,
  PERSONA_CONNECTION_RESTORED,
  PERSONA_DIRECTORY_MISSING,
  PERSONA_DIRECTORY_UNUSABLE,
  UNCLAIMED_CHANNEL,
  PERSONA_DM_DROPPED,
  PERSONA_DESTINATION_FAILED,
  PERSONA_CREDENTIALS_CHANGE_FAILED,
  PERSONA_CONFIG_DIR_UNRESOLVABLE,
  PERSONA_OPEN_CHANNEL,
  PERSONA_CHANNEL_DELIVERY_SET,
] as const

/** A persona diagnostic class label (closed set). */
export type PersonaDiagnosticClass = (typeof PERSONA_DIAGNOSTIC_CLASSES)[number]

// ---------------------------------------------------------------------------
// Diagnostic shape and formatter
// ---------------------------------------------------------------------------

/** Prefix shared by every server-log line. */
const SERVER_LOG_PREFIX = '[slack]'

/** A structured persona diagnostic, before formatting. */
export interface PersonaDiagnostic {
  class: PersonaDiagnosticClass
  /** Persona name as configured; rendered JSON-quoted. */
  name: string
  /** Persona key. */
  key: string
  /** Position of the persona's entry in the config file's `personas` array. */
  index: number
  /** The file or directory the diagnostic is about, when there is one. */
  path?: string
  /** Single-line cause. Names a bad token's key and rule, never its value. */
  cause: string
}

/** Receives a formatted diagnostic line, e.g. `console.error`. */
export type PersonaDiagnosticLogger = (line: string) => void

/**
 * Format a persona diagnostic as one server-log line:
 *
 *   `[slack] <class>: personas[<i>] "<name>" (key=<key>) path="<path>": <cause>`
 *
 * `path="…"` is omitted when no path is given. The name and path are
 * JSON-quoted, so quotes, spaces, non-ASCII and control characters in them
 * stay on one line. The cause is written unquoted, with each control
 * character and U+2028/U+2029 replaced by its escape (`escapeCause`), so a
 * cause can never split the line or forge another. Pure: returns the line,
 * emits nothing.
 */
export function formatPersonaDiagnostic(diagnostic: PersonaDiagnostic): string {
  const ref = renderPersonaRef(diagnostic.name, diagnostic.key)
  const path = diagnostic.path === undefined ? '' : ` path=${JSON.stringify(diagnostic.path)}`
  return `${SERVER_LOG_PREFIX} ${diagnostic.class}: personas[${diagnostic.index}] ${ref}${path}: ${escapeCause(diagnostic.cause)}`
}

/**
 * What a persona keeps when a confirmed credentials change cannot be used:
 * its current connection (a persona that is up), the credentials content it
 * holds and retries with (a persona that is retrying), or its
 * credentials-broken state (a persona whose current connection Slack refused
 * while the change was being tried).
 */
export type CredentialsChangeKept = 'connection' | 'content' | 'broken'

/** A confirmed credentials change that cannot be used: the persona, its credentials path, the cause and what it keeps. */
export interface CredentialsChangeFailure {
  name: string
  key: string
  index: number
  /** The persona's credentials file. */
  path: string
  /**
   * Why the new file cannot be used, as the check that failed words it: the
   * credentials check's cause (missing, unreadable, invalid, or the real-path
   * collision naming the other persona) or the Slack classifier's refused
   * cause (which token, which check, the Slack error code). Never a token
   * value, file contents or a digest.
   */
  cause: string
  kept: CredentialsChangeKept
}

/** How each kind of kept state reads in a `persona-credentials-change-failed` line. */
const CREDENTIALS_CHANGE_KEPT_TEXT: Readonly<Record<CredentialsChangeKept, string>> = {
  connection: 'the current connection stays in use',
  content: 'it keeps retrying with its current credentials',
  broken: 'it stays broken by its credentials',
}

/**
 * Format the `persona-credentials-change-failed` line
 * through `formatPersonaDiagnostic`:
 *
 *   `[slack] persona-credentials-change-failed: personas[<i>] "<name>" (key=<key>) path="<path>": the confirmed credentials change cannot be used: <cause>; <kept>, and the change stays pending`
 *
 * `<kept>` is `the current connection stays in use`, `it keeps retrying
 * with its current credentials` or `it stays broken by its credentials`.
 * Pure: returns the line, emits nothing.
 */
export function formatCredentialsChangeFailed(failure: CredentialsChangeFailure): string {
  const { name, key, index, path, cause, kept } = failure
  return formatPersonaDiagnostic({
    class: PERSONA_CREDENTIALS_CHANGE_FAILED,
    name,
    key,
    index,
    path,
    cause:
      `the confirmed credentials change cannot be used: ${cause}; ` +
      `${CREDENTIALS_CHANGE_KEPT_TEXT[kept]}, and the change stays pending`,
  })
}

// ---------------------------------------------------------------------------
// Channel causes
// ---------------------------------------------------------------------------

/**
 * The `persona-open-channel` cause, formatted through
 * `formatPersonaDiagnostic` with no path:
 *
 *   `hears <public|private> channel <channel> in open mode, at channel delivery <off|mentions|all|thread_hybrid>`
 *
 * `delivery` is the persona's channel delivery. Pure.
 */
export function openChannelCause(
  channel: string,
  channelType: FungibleChannelType,
  delivery: DeliveryMode,
): string {
  return `hears ${channelType} channel ${channel} in open mode, at channel delivery ${delivery}`
}

/** How a `persona-channel-delivery-set` line names the absence of a stored choice before the call. */
export const NO_STORED_CHOICE = 'none'

/**
 * The `persona-channel-delivery-set` cause, formatted through
 * `formatPersonaDiagnostic` with no path:
 *
 *   `delivery choice for channel <channel> set from <none|off|mentions|all|thread_hybrid> to <off|mentions|all|thread_hybrid>, at channel delivery <off|mentions|all|thread_hybrid>`
 *
 * `before` is the stored choice before the call, undefined when there was
 * none (written `none`); `after` is the choice the call stored; `delivery`
 * is the persona's channel delivery there. Pure.
 */
export function channelDeliverySetCause(
  channel: string,
  before: DeliveryMode | undefined,
  after: DeliveryMode,
  delivery: DeliveryMode,
): string {
  return (
    `delivery choice for channel ${channel} set from ${before ?? NO_STORED_CHOICE} to ${after}, ` +
    `at channel delivery ${delivery}`
  )
}

/**
 * The strict-mode `unclaimed-channel` cause, formatted through `formatPersonaDiagnostic` with no path:
 *
 *   `message in channel <channel> not delivered: no applied persona lists this channel`
 *
 * Pure.
 */
export function unclaimedChannelCause(channel: string): string {
  return `message in channel ${channel} not delivered: no applied persona lists this channel`
}

/** Open-mode `unclaimed-channel` reason: the envelope flag is `true`. */
export const UNCLAIMED_REASON_EXTERNALLY_SHARED = 'the channel is externally shared'

/** Open-mode `unclaimed-channel` reason: the envelope carries no `is_ext_shared_channel`. */
export const UNCLAIMED_REASON_FLAG_MISSING = 'the event envelope carries no is_ext_shared_channel flag'

/** Open-mode `unclaimed-channel` reason: the envelope's `is_ext_shared_channel` is not a boolean. */
export const UNCLAIMED_REASON_FLAG_NOT_BOOLEAN = "the event envelope's is_ext_shared_channel flag is not a boolean"

/** Open-mode `unclaimed-channel` reason: the channel ID does not match `CHANNEL_ID_RE`. */
export const UNCLAIMED_REASON_CHANNEL_ID_MALFORMED = 'the channel ID is malformed'

/** Open-mode `unclaimed-channel` reason: `channel_type` is not `channel` or `group`. */
export const UNCLAIMED_REASON_NOT_A_CHANNEL = 'the conversation is not a public or private channel'

/** Each open-path refusal's reason text: a closed mapping, one text per refusal. */
export const FUNGIBLE_REFUSAL_TEXTS: Readonly<Record<FungibleRefusal, string>> = {
  'not-a-channel': UNCLAIMED_REASON_NOT_A_CHANNEL,
  'channel-id-malformed': UNCLAIMED_REASON_CHANNEL_ID_MALFORMED,
  'flag-missing': UNCLAIMED_REASON_FLAG_MISSING,
  'flag-not-boolean': UNCLAIMED_REASON_FLAG_NOT_BOOLEAN,
  'externally-shared': UNCLAIMED_REASON_EXTERNALLY_SHARED,
}

/**
 * The open-mode `unclaimed-channel` cause, formatted
 * through `formatPersonaDiagnostic` with no path:
 *
 *   `message in channel <channel> not delivered in open mode: <reason>; to serve this channel, use strict mode with the channel listed`
 *
 * `<reason>` is the refusal's text from `FUNGIBLE_REFUSAL_TEXTS`. Pure.
 */
export function fungibleUnclaimedChannelCause(channel: string, refusal: FungibleRefusal): string {
  return (
    `message in channel ${channel} not delivered in open mode: ${FUNGIBLE_REFUSAL_TEXTS[refusal]}; ` +
    'to serve this channel, use strict mode with the channel listed'
  )
}

/** Control characters (C0, DEL, C1) and the Unicode line/paragraph separators. */
const CAUSE_UNSAFE_CHAR_RE = /[\p{Cc}\u2028\u2029]/gu

/** Short JSON escapes for the common C0 controls; everything else uses `\uXXXX`. */
const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '\b': '\\b',
  '\t': '\\t',
  '\n': '\\n',
  '\f': '\\f',
  '\r': '\\r',
}

/**
 * Replace each control character and U+2028/U+2029 in a cause with its JSON
 * escape (`\n`, `\u001b`, `\u2028`, …). Printable text, including non-ASCII,
 * is left unchanged. Explicit rather than `JSON.stringify`, which leaves DEL,
 * C1 controls and U+2028/U+2029 unescaped. Also keeps a reload line (the
 * pending-change preview in `reload.ts`) on one line.
 */
export function escapeCause(cause: string): string {
  return cause.replace(
    CAUSE_UNSAFE_CHAR_RE,
    ch => SHORT_ESCAPES[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

// ---------------------------------------------------------------------------
// Check failures
// ---------------------------------------------------------------------------

/** A failed persona check: the diagnostic's class, path and cause, plus its formatted line. */
export interface PersonaCheckFailure<C extends PersonaDiagnosticClass = PersonaDiagnosticClass> {
  ok: false
  class: C
  path?: string
  cause: string
  /** The formatted diagnostic line (`formatPersonaDiagnostic`). */
  line: string
}

/**
 * Build a check failure from a diagnostic, formatting its line. When `log` is
 * given the line is emitted through it exactly once; otherwise nothing is
 * emitted and the line is only returned.
 */
export function personaCheckFailure<C extends PersonaDiagnosticClass>(
  diagnostic: PersonaDiagnostic & { class: C },
  log?: PersonaDiagnosticLogger,
): PersonaCheckFailure<C> {
  const line = formatPersonaDiagnostic(diagnostic)
  log?.(line)
  const failure: PersonaCheckFailure<C> = { ok: false, class: diagnostic.class, cause: diagnostic.cause, line }
  if (diagnostic.path !== undefined) failure.path = diagnostic.path
  return failure
}
