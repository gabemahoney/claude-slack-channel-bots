/**
 * ad-error-class.ts — The one classifier of agent-director errors, and the `ErrInvalidFlags` step beside it.
 *
 * {@link classifyAdError} maps any value thrown by an agent-director call to
 * exactly one class:
 *
 *   GONE            ErrTmuxSendKeys, ErrTmuxCaptureFailed
 *   UNAVAILABLE     ErrTmuxUnresponsive, ErrTmuxKillFailed, ErrCallTimeout;
 *                   an ErrUnknownErrorName whose `unknownName` is none of
 *                   ErrInternal, ErrConfigMalformed, ErrSchemaMismatch,
 *                   ErrSchemaMigrationRequired and ErrStoreOpen (a Phase 1
 *                   name included); an AgentDirectorError whose `errName` is
 *                   UnknownError (CSCB's own wrapper); any value that is not
 *                   an AgentDirectorError
 *   CONFLICT        ErrTmuxSessionConflict
 *   UNUSABLE_NAME   an ErrInternal outside the resume preparation cases
 *                   whose description carries "the recorded
 *                   tmux session name" (`UNUSABLE_RECORDED_NAME_PHRASE`)
 *   CONFIG          ErrConfigMalformed
 *   ENVIRONMENT     ErrTmuxNotAvailable
 *   LAUNCH_FAILURE  ErrTmuxSessionCreate, ErrDeliveryMissing,
 *                   ErrDeliveryUnsupported
 *   STATE           ErrSpawnNotFound, ErrInstanceIdCollision,
 *                   ErrSpawnNotResumable, ErrSpawnNotInteractive,
 *                   ErrSpawnNotPausable, ErrNoSessionId, ErrJsonlMissing,
 *                   ErrJsonlNeverWritten, ErrSubmissionUnconfirmed,
 *                   ErrSessionInUse, validated legacy session refusals
 *                   validated ErrCantSend and native ErrInternal resume preparation refusals,
 *                   ErrInvalidFlags (its meaning is set
 *                   per call site)
 *   DIRECTORY       ErrCwdNotFound, ErrCwdNotADirectory
 *   UNCLASSIFIED    every other ErrInternal; ErrSchemaMismatch,
 *                   ErrSchemaMigrationRequired and ErrStoreOpen (a store
 *                   agent-director cannot open, A-32);
 *                   ErrSystemInstallDisappeared and every other
 *                   agent-director error, a base AgentDirectorError whose
 *                   `errName` merely equals one of the class names above
 *                   included
 *
 * Recognition is by class: every row names an error class the client
 * declares, and a value is of that row when it is an instance of the class
 * (`instanceof`, through {@link isAdErrorInstance}), never by its `errName`
 * or `name`. The classes are the client's own, re-exported by
 * `src/agent-director-errors.ts`, including the native 0.12 internal,
 * configuration and store errors. An explicit `ErrUnknownErrorName` keeps
 * forward-compatible handling of the five legacy names through its
 * `unknownName` and envelope description. Validated ErrCantSend and
 * ErrSessionInUse envelopes retain refusal handling; any other unknown name is
 * UNAVAILABLE. Base errors merely named like those classes are UNCLASSIFIED.
 * CSCB's own `UnknownError` wrapper is recognised by its `errName`.
 *
 * {@link resumePreparationCauseOf} recognises the two manual resume holds
 * before any description check. Only the fixed cause reaches diagnostics.
 *
 * {@link classifyResumeFromError} separately decides the diagnostic and
 * whether to fall back to ordinary resume. Even ErrResumeFromMismatch
 * needs the structured Source marker. No recovery class changes.
 *
 * An UNCLASSIFIED, UNUSABLE_NAME or CONFIG classification carries the
 * reported name (`unknownName` for an `ErrUnknownErrorName`, else `errName`)
 * only when `isSafeIdentifier` accepts it, and the message (the envelope's
 * `err_description` for an `ErrUnknownErrorName`, else `errDescription`)
 * rendered by `renderLogMessageText`: through `redactSlackLogText`, on one
 * line, capped at `MAX_LOGGED_MESSAGE_LENGTH`. An unsafe name is absent,
 * never reported raw; no placeholder stands in for it.
 * {@link describeAdErrorClassification} renders a classification for a log
 * line from those fields only.
 *
 * {@link conflictDescriptionOf} answers the description of a value that
 * classifies as CONFLICT (an `ErrTmuxSessionConflict` instance's
 * `errDescription`), and nothing for any other value; the conflict latch (`src/conflict-latch.ts`
 *) reads its quoted session and its case from it. A CONFLICT
 * classification itself carries no description, so
 * `describeAdErrorClassification` never logs the raw text. Never throws.
 *
 * {@link killFailedDescriptionOf} answers the description of an
 * `ErrTmuxKillFailed` instance, and nothing for any other value (an
 * `ErrUnknownErrorName` carrying that name included); the kill outcome
 * (`src/checked-kill.ts`) carries it raw, and every
 * log line renders it redacted. An UNAVAILABLE classification carries no
 * description either. Never throws.
 *
 * The classifier is pure: no I/O, clock, module state or agent-director call,
 * and it never throws (a throwing property read counts as an absent field).
 *
 * {@link isAdErrorInstance} answers whether a value is an instance of one
 * given agent-director error class, for a site that must tell one class from
 * another (a STATE class's meaning is set per site); {@link isInvalidFlagsError}
 * is its use for `ErrInvalidFlags`. Never throws.
 *
 * {@link isDifferentTmuxServerError} answers whether a value is the
 * re-bound-socket form of ENVIRONMENT: ENVIRONMENT by the
 * classifier, its description carrying `DIFFERENT_TMUX_SERVER_PHRASE`
 * (`src/ad-description-phrases.ts`). Never throws.
 *
 * {@link isLaunchTimeoutError} answers whether a value ends a declared launch
 * call as a launch timeout: an `ErrCallTimeout` instance, or
 * an `ErrTmuxUnresponsive` instance whose description carries
 * `LAUNCH_TIMEOUT_PHRASE` (class plus phrase);
 * {@link launchTimeoutFormOf} names the form. Both forms keep their
 * UNAVAILABLE class. Never throws.
 *
 * {@link classifyWithInvalidFlagsRecheck} is the step for a site that gives
 * `ErrInvalidFlags` no meaning (any site but a plain or reuse
 * spawn): an `ErrInvalidFlags` gets exactly one immediate version re-check
 * through `triggerAdVersionRecheck` (`src/ad-version-gate.ts`;
 * injectable) and answers UNCLASSIFIED with the re-check's answer; any other
 * value answers its pure class with no re-check. A stop the re-check decides
 * ends the process as the re-check defines. Its callers: the resume path of
 * `resumeOrFreshSpawn` (`src/session-manager.ts`), the kill sites
 * (`recheckKillOnInvalidFlags`, `src/session-manager.ts`) and the `decide`
 * branch of the click handler (`src/permission-click-handler.ts`).
 *
 * {@link unclassifiedClassificationOf} is the UNCLASSIFIED classification,
 * reported name and rendered message included, of a value a site takes as
 * UNCLASSIFIED although the classifier gives it another class (
 * a class a kill has no row for). Pure; never throws.
 *
 * {@link describeAgentDirectorFailure} renders a failed call for a log line by
 * the same name rule, except for the fixed delivery and resume diagnostics.
 *
 * Verbs (glossary). Every agent-director call made
 * through the outage wrappers (`src/outage-state.ts`) declares its verb
 * (`AdCall`): one of `AD_VERBS`, and for `kill` whether the site kills a row
 * it read live (`AdKillCall`). The tmux-touching verbs are
 * `TMUX_TOUCHING_VERBS` (`spawn`, plain or reuse, `resume`, `read-pane`,
 * `send-keys`, `pause`, and `kill` of a live row); {@link isTmuxTouchingCall}
 * answers for a declared call, a `kill` counting only when declared as a kill
 * of a row read live. The launch verbs (`spawn`, plain or reuse, and
 * `resume`) are `AD_LAUNCH_VERBS` ({@link isLaunchCall}). The read verbs
 * (`status`, `get`, `list`) are `AD_READ_VERBS`. `find-missing`, `delete`, `get-permission` and `decide`
 * are neither.
 *
 * SPDX-License-Identifier: MIT
 */

import {
  DIFFERENT_TMUX_SERVER_PHRASE,
  LAUNCH_TIMEOUT_PHRASE,
  UNUSABLE_RECORDED_NAME_PHRASE,
} from './ad-description-phrases.ts'
import {
  RECHECK_OUTCOME_COULD_NOT_RUN,
  triggerAdVersionRecheck,
  type AdVersionRecheckTriggerAnswer,
} from './ad-version-gate.ts'
import {
  AgentDirectorError,
  ErrCallerCwdUnreachable, ErrCwdMissing, ErrCwdNotAPath,
  ErrSpawnDeniedFlag, ErrReservedEnvKey,
  ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch, ErrPermissionsUnsupported,
  ErrExperimentalAgentDisabled, ErrAgentCapabilityUnsupported, ErrModelMissing, ErrHostCredentialMissing,
  ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong,
  ErrRelayModeInvalid, ErrTemplateNotFound, ErrTemplateMalformed, ErrTemplateNameUnsafe, ErrTemplateAgentMissing,
  ErrRowChanged, ErrTemplateUnreadable,
  ErrClientClosed, ErrBunVersionTooOld,
  ErrSystemInstallNotFound, ErrSystemInstallTooOld, ErrSystemInstallUnreachable, ErrSystemInstallDisappeared,
  ErrOldLayout, ErrUnknownVerb,
  type CantSendDetails,
  type NotPausableCause,
  ERR_INTERNAL_NAME,
  ERR_TMUX_UNRESPONSIVE_NAME,
  ErrInternal,
  ErrConfigMalformed,
  ErrSchemaMismatch,
  ErrSchemaMigrationRequired,
  ErrStoreOpen,
  ErrCallTimeout,
  ErrConsumerSignal,
  ErrCantSend,
  ErrCwdNotADirectory,
  ErrCwdNotFound,
  ErrDeliveryMissing,
  ErrDeliveryUnsupported,
  ErrInstanceIdCollision,
  ErrInvalidFlags,
  ErrJsonlMissing,
  ErrJsonlNeverWritten,
  ErrNoSessionId,
  ErrSpawnNotFound,
  ErrSpawnNotInteractive,
  ErrSpawnNotPausable,
  ErrSpawnNotResumable,
  ErrSessionInUse,
  ErrTmuxCaptureFailed,
  ErrTmuxKillFailed,
  ErrTmuxNotAvailable,
  ErrTmuxSendKeys,
  ErrTmuxSessionConflict,
  ErrTmuxSessionCreate,
  ErrTmuxUnresponsive,
  ErrUnknownErrorName,
  ErrSubmissionUnconfirmed,
  ErrRelayFallenBack,
  ErrSendKeysWhileRelayed,
  STORE_OPEN_ERR_NAMES,
} from './agent-director-errors.ts'
import {
  describeLogMessage,
  describeThrownValue,
  isSafeIdentifier,
  renderLogMessageText,
} from './persona-connection-errors.ts'

// ---------------------------------------------------------------------------
// Verbs (glossary)
// ---------------------------------------------------------------------------

/** Every agent-director verb a wrapped call declares, as agent-director names it. */
export const AD_VERBS = [
  'spawn',
  'resume',
  'read-pane',
  'send-keys',
  'get-delivery',
  'pause',
  'kill',
  'status',
  'get',
  'list',
  'find-missing',
  'delete',
  'get-permission',
  'decide',
] as const

/** One agent-director verb. */
export type AdVerb = (typeof AD_VERBS)[number]

/** The `kill` verb. */
export const AD_VERB_KILL = 'kill'

/**
 * The tmux-touching verbs (the glossary): `spawn` (plain or reuse),
 * `resume`, `read-pane`, `send-keys`, `pause`, and `kill` of a live row. A
 * `kill` call counts only when declared as a kill of a row read live
 * ({@link isTmuxTouchingCall}).
 */
export const TMUX_TOUCHING_VERBS: ReadonlySet<string> = new Set<AdVerb>([
  'spawn',
  'resume',
  'read-pane',
  'send-keys',
  'pause',
  AD_VERB_KILL,
])

/**
 * The launch verbs: `spawn` (plain or reuse) and
 * `resume`. A successful launch call leaves its row `pending`
 * ({@link isLaunchCall}).
 */
export const AD_LAUNCH_VERBS: ReadonlySet<string> = new Set<AdVerb>(['spawn', 'resume'])

/** True when the declared call is a launch (`AD_LAUNCH_VERBS`). Never throws. */
export function isLaunchCall(call: AdCall): boolean {
  const verb = adCallVerb(call)
  return verb !== undefined && AD_LAUNCH_VERBS.has(verb)
}

/** The read verbs: `status`, `get` and `list`. */
export const AD_READ_VERBS: ReadonlySet<string> = new Set<AdVerb>(['status', 'get', 'list'])

/**
 * A `kill` call as its site declares it: `rowReadLive` is true only when the
 * site kills a row it read in a live state (a live-row sequence's kill of the
 * row it read live); a kill after a `dead` reading, or a teardown's kill of a
 * row it did not read, declares false.
 */
export interface AdKillCall {
  readonly verb: typeof AD_VERB_KILL
  readonly rowReadLive: boolean
}

/** A wrapped call's declared verb: the verb itself, or a {@link AdKillCall} for `kill`. */
export type AdCall = Exclude<AdVerb, typeof AD_VERB_KILL> | AdKillCall

/** A kill of a row the site read live. */
export const AD_CALL_KILL_ROW_READ_LIVE: AdKillCall = Object.freeze({ verb: AD_VERB_KILL, rowReadLive: true })

/** A kill of a row the site did not read live. */
export const AD_CALL_KILL_ROW_NOT_READ_LIVE: AdKillCall = Object.freeze({ verb: AD_VERB_KILL, rowReadLive: false })

/** The kill declaration for a site that knows whether it read the row live. */
export function adKillCall(rowReadLive: boolean): AdKillCall {
  return rowReadLive ? AD_CALL_KILL_ROW_READ_LIVE : AD_CALL_KILL_ROW_NOT_READ_LIVE
}

/**
 * The verb of a declared call, as agent-director names it, or `undefined`
 * when `call` is not a declared call. Never throws.
 */
export function adCallVerb(call: AdCall): AdVerb | undefined {
  try {
    const verb: unknown = typeof call === 'string' ? call : call.verb
    return typeof verb === 'string' && (AD_VERBS as readonly string[]).includes(verb) ? (verb as AdVerb) : undefined
  } catch {
    return undefined
  }
}

/**
 * True when the declared call is tmux-touching (the glossary): its verb
 * is in `TMUX_TOUCHING_VERBS`, and a `kill` only when declared as a kill of a
 * row read live (`rowReadLive` exactly true). Never throws.
 */
export function isTmuxTouchingCall(call: AdCall): boolean {
  try {
    const verb = adCallVerb(call)
    if (verb === undefined || !TMUX_TOUCHING_VERBS.has(verb)) return false
    if (verb !== AD_VERB_KILL) return true
    return typeof call === 'object' && call !== null && call.rowReadLive === true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Class labels
// ---------------------------------------------------------------------------

/** GONE: the tmux session is gone. */
export const AD_ERROR_CLASS_GONE = 'GONE'
/** UNAVAILABLE: agent-director or tmux could not answer; nothing destructive follows. */
export const AD_ERROR_CLASS_UNAVAILABLE = 'UNAVAILABLE'
/** CONFLICT: a tmux session conflict. */
export const AD_ERROR_CLASS_CONFLICT = 'CONFLICT'
/** UNUSABLE NAME: the row's recorded tmux session name cannot be used. */
export const AD_ERROR_CLASS_UNUSABLE_NAME = 'UNUSABLE_NAME'
/** CONFIG: agent-director's config file is malformed. */
export const AD_ERROR_CLASS_CONFIG = 'CONFIG'
/** ENVIRONMENT: tmux is not available. */
export const AD_ERROR_CLASS_ENVIRONMENT = 'ENVIRONMENT'
/** LAUNCH FAILURE: tmux could not create the session. */
export const AD_ERROR_CLASS_LAUNCH_FAILURE = 'LAUNCH_FAILURE'
/** STATE: a verb-specific outcome, including a structured resume refusal. */
export const AD_ERROR_CLASS_STATE = 'STATE'
/** DIRECTORY: the persona's working directory is missing or not a directory. */
export const AD_ERROR_CLASS_DIRECTORY = 'DIRECTORY'
/** UNCLASSIFIED: an agent-director error CSCB gives no handling. */
export const AD_ERROR_CLASS_UNCLASSIFIED = 'UNCLASSIFIED'

/** Every class label, in the order of the contract table. */
export const AD_ERROR_CLASSES = [
  AD_ERROR_CLASS_GONE,
  AD_ERROR_CLASS_UNAVAILABLE,
  AD_ERROR_CLASS_CONFLICT,
  AD_ERROR_CLASS_UNUSABLE_NAME,
  AD_ERROR_CLASS_CONFIG,
  AD_ERROR_CLASS_ENVIRONMENT,
  AD_ERROR_CLASS_LAUNCH_FAILURE,
  AD_ERROR_CLASS_STATE,
  AD_ERROR_CLASS_DIRECTORY,
  AD_ERROR_CLASS_UNCLASSIFIED,
] as const

/** One class label. */
export type AdErrorClass = (typeof AD_ERROR_CLASSES)[number]

/** Slack-safe delivery diagnosis. Never reflect an error's mutable name or message. */
export type DeliveryStallErrorClass = AdErrorClass | 'TypeError' | 'RangeError' | 'Error' | 'unknown-error'
export function deliveryStallErrorClassOf(error: unknown): DeliveryStallErrorClass {
  if (isAgentDirectorError(error)) return classifyAdError(error).errorClass
  try {
    if (error instanceof TypeError) return 'TypeError'
    if (error instanceof RangeError) return 'RangeError'
    if (error instanceof Error) return 'Error'
  } catch { /* hostile thrown values have no diagnostic authority */ }
  return 'unknown-error'
}

// ---------------------------------------------------------------------------
// Classes and names
// ---------------------------------------------------------------------------

/**
 * Any agent-director error class (the client's own, re-exported by
 * `src/agent-director-errors.ts`, or CSCB's own subclass), whatever its
 * constructor's parameters: what {@link isAdErrorInstance} tests against.
 */
export type AdErrorConstructor = abstract new (...args: never[]) => AgentDirectorError

/** The agent-director error classes the table classes GONE; the one source of them. */
export const AD_GONE_ERROR_CLASSES: readonly AdErrorConstructor[] = [ErrTmuxSendKeys, ErrTmuxCaptureFailed]

/** The names of the GONE classes, in the order of {@link AD_GONE_ERROR_CLASSES}: labels only, never a test. */
export const AD_GONE_ERR_NAMES = ['ErrTmuxSendKeys', 'ErrTmuxCaptureFailed'] as const

/** One GONE class's name. */
export type AdGoneErrName = (typeof AD_GONE_ERR_NAMES)[number]

/**
 * The name of the GONE class `value` is an instance of (one of
 * {@link AD_GONE_ERR_NAMES}, for a log label), decided by class;
 * `undefined` for any other value. Never throws.
 */
export function goneErrNameOf(value: unknown): AdGoneErrName | undefined {
  const index = AD_GONE_ERROR_CLASSES.findIndex((errorClass) => isAdErrorInstance(value, errorClass))
  return index === -1 ? undefined : AD_GONE_ERR_NAMES[index]
}

/** Legacy unknown-name envelope label for a malformed agent-director config. */
const ERR_CONFIG_MALFORMED_NAME = 'ErrConfigMalformed'

/** `unknownName`s of a store agent-director cannot open (A-32; Q-15): UNCLASSIFIED. */
const STORE_OPEN_NAMES: ReadonlySet<unknown> = new Set<unknown>(STORE_OPEN_ERR_NAMES)

/** `errName` of CSCB's own wrapper around a thrown value that was not an agent-director error. */
export const CSCB_UNKNOWN_ERROR_NAME = 'UnknownError'

/** `errName` of the client's own per-call timeout (any verb): a label only; the error is recognised by class. */
const ERR_CALL_TIMEOUT_NAME = 'ErrCallTimeout'

/** `errName` of the error agent-director returns for flags this binary does not accept: a type mark only (`InvalidFlagsError`). */
const ERR_INVALID_FLAGS_NAME = 'ErrInvalidFlags'

/**
 * The class of each agent-director error class the table names directly,
 * tested by `instanceof` in this order. {@link classifyAdError} decides an
 * `ErrUnknownErrorName` before this table, and an instance of a class here by
 * this table, whatever its `errName`. Native internal, configuration and store
 * classes have reported descriptions in the branches below. Every other
 * agent-director error is UNCLASSIFIED, except CSCB's `UnknownError` wrapper.
 */
const CLASS_BY_ERROR_CLASS: ReadonlyArray<readonly [AdErrorConstructor, AdErrorClass]> = [
  ...AD_GONE_ERROR_CLASSES.map((errorClass) => [errorClass, AD_ERROR_CLASS_GONE] as const),
  [ErrTmuxUnresponsive, AD_ERROR_CLASS_UNAVAILABLE],
  [ErrTmuxKillFailed, AD_ERROR_CLASS_UNAVAILABLE],
  [ErrCallTimeout, AD_ERROR_CLASS_UNAVAILABLE],
  [ErrTmuxSessionConflict, AD_ERROR_CLASS_CONFLICT],
  [ErrTmuxNotAvailable, AD_ERROR_CLASS_ENVIRONMENT],
  [ErrTmuxSessionCreate, AD_ERROR_CLASS_LAUNCH_FAILURE],
  [ErrDeliveryMissing, AD_ERROR_CLASS_LAUNCH_FAILURE],
  [ErrDeliveryUnsupported, AD_ERROR_CLASS_LAUNCH_FAILURE],
  [ErrSpawnNotFound, AD_ERROR_CLASS_STATE],
  [ErrInstanceIdCollision, AD_ERROR_CLASS_STATE],
  [ErrSpawnNotResumable, AD_ERROR_CLASS_STATE],
  [ErrSessionInUse, AD_ERROR_CLASS_STATE],
  [ErrSpawnNotInteractive, AD_ERROR_CLASS_STATE],
  [ErrSpawnNotPausable, AD_ERROR_CLASS_STATE],
  [ErrNoSessionId, AD_ERROR_CLASS_STATE],
  [ErrJsonlMissing, AD_ERROR_CLASS_STATE],
  [ErrJsonlNeverWritten, AD_ERROR_CLASS_STATE],
  [ErrInvalidFlags, AD_ERROR_CLASS_STATE],
  [ErrCwdNotFound, AD_ERROR_CLASS_DIRECTORY],
  [ErrCwdNotADirectory, AD_ERROR_CLASS_DIRECTORY],
]

/**
 * Native spawn/client preflight contracts that prove no agent was launched.
 * This is publication evidence only: operational classifications stay unchanged.
 * Internal/marshal/trail errors and unknown envelopes do not supply that proof.
 */
const SPAWN_PREFLIGHT_REFUSALS: readonly AdErrorConstructor[] = [
  ErrSpawnDeniedFlag, ErrReservedEnvKey, ErrCwdMissing, ErrCwdNotAPath,
  ErrRelayModeInvalid, ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch,
  ErrPermissionsUnsupported, ErrExperimentalAgentDisabled, ErrAgentCapabilityUnsupported,
  ErrModelMissing, ErrHostCredentialMissing,
  ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong,
  ErrTemplateNotFound, ErrTemplateMalformed, ErrTemplateNameUnsafe, ErrTemplateAgentMissing,
  ErrClientClosed, ErrBunVersionTooOld, ErrCallerCwdUnreachable,
  ErrSystemInstallNotFound, ErrSystemInstallTooOld, ErrSystemInstallUnreachable, ErrSystemInstallDisappeared,
  ErrStoreOpen, ErrSchemaMismatch, ErrSchemaMigrationRequired, ErrOldLayout, ErrUnknownVerb,
]

export function isSpawnPreflightRefusal(value: unknown): boolean {
  return SPAWN_PREFLIGHT_REFUSALS.some(error => isAdErrorInstance(value, error))
}

// ---------------------------------------------------------------------------
// Classifier
// ---------------------------------------------------------------------------

/** The only launch preparation facts CSCB consumes from a native resume error. */
export const RESUME_CAUSE_LAUNCH_ADAPTER_UNAVAILABLE = 'launch_adapter_unavailable'
export const RESUME_CAUSE_GOAL_HELPER_CLEANUP_UNVERIFIED = 'goal_helper_cleanup_unverified'
export type ResumePreparationCause =
  | typeof RESUME_CAUSE_LAUNCH_ADAPTER_UNAVAILABLE
  | typeof RESUME_CAUSE_GOAL_HELPER_CLEANUP_UNVERIFIED

/** Other verbs retain their own ErrInternal policy. Never consult names or descriptions. */
export function resumePreparationCauseOf(value: unknown): ResumePreparationCause | undefined {
  if (!isAdErrorInstance(value, ErrInternal) || readProp(value, 'verb') !== 'resume') return undefined
  try {
    const details = readProp(value, 'errDetails')
    if (details === null || typeof details !== 'object' || Array.isArray(details)) return undefined
    const cause = readProp(details, 'cause')
    if (cause === RESUME_CAUSE_LAUNCH_ADAPTER_UNAVAILABLE || cause === RESUME_CAUSE_GOAL_HELPER_CLEANUP_UNVERIFIED) return cause
  } catch { /* A revoked proxy can throw even on the array check. */ }
  return undefined
}

/** Validated facts from native and legacy session-in-use resume refusals. */
export interface SessionInUseDetails {
  readonly session_id: string
  readonly holder_instance_id: string
  /** Validated raw live state; displayed and terminal states are refused. */
  readonly holder_state: string
}

/**
 * Decode the native session refusal or an exact legacy envelope on resume. Native classes
 * retain their meaning even if renamed; descriptions and holder identifiers
 * confer no authority to act on another row. Pure and never throws.
 */
export function sessionInUseDetailsOf(value: unknown): SessionInUseDetails | undefined {
  try {
    if (!isAgentDirectorError(value)) return undefined
    let details: unknown
    if (isAdErrorInstance(value, ErrSessionInUse)) {
      if (readProp(value, 'verb') !== 'resume') return undefined
      details = readProp(value, 'errDetails')
    } else if (Object.getPrototypeOf(value) === AgentDirectorError.prototype) {
      if (readProp(value, 'verb') !== 'resume' || readProp(value, 'errName') !== 'ErrSessionInUse') return undefined
      details = readProp(value, 'errDetails')
    } else if (isAdErrorInstance(value, ErrUnknownErrorName)) {
      const envelope = readProp(value, 'envelope')
      if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) return undefined
      if (readProp(value, 'unknownName') !== 'ErrSessionInUse' || readProp(envelope, 'err_name') !== 'ErrSessionInUse') return undefined
      details = readProp(envelope, 'err_details')
    } else return undefined
    if (typeof details !== 'object' || details === null || Array.isArray(details)) return undefined
    const session_id = readProp(details, 'session_id')
    const holder_instance_id = readProp(details, 'holder_instance_id')
    const holder_state = readProp(details, 'holder_state')
    if (typeof session_id !== 'string' || session_id.length === 0 ||
        typeof holder_instance_id !== 'string' || holder_instance_id.length === 0) return undefined
    switch (holder_state) {
      case 'pending': case 'waiting': case 'working': case 'ask_user': case 'check_permission':
        return { session_id, holder_instance_id, holder_state }
      default: return undefined
    }
  } catch { return undefined }
}

/** What {@link classifyAdError} answers for one thrown value. */
export interface AdErrorClassification {
  /** The value's class. */
  readonly errorClass: AdErrorClass
  /**
   * UNCLASSIFIED, UNUSABLE_NAME and CONFIG only: the reported name
   * (`unknownName` of an `ErrUnknownErrorName`, else `errName`), present only
   * when `isSafeIdentifier` accepts it.
   */
  readonly reportedName?: string
  /**
   * UNCLASSIFIED, UNUSABLE_NAME and CONFIG only: the message (the envelope's
   * `err_description` of an `ErrUnknownErrorName`, else `errDescription`)
   * rendered by `renderLogMessageText`, present only when that is not empty.
   */
  readonly message?: string
}

/**
 * The class of any value thrown by an agent-director call;
 * see the module comment. Pure; never throws.
 */
export function classifyAdError(value: unknown): AdErrorClassification {
  try {
    if (!isAgentDirectorError(value)) return { errorClass: AD_ERROR_CLASS_UNAVAILABLE }
    if (isAdErrorInstance(value, ErrSubmissionUnconfirmed)) return { errorClass: AD_ERROR_CLASS_STATE }
    if (cantSendDetailsOf(value)) return { errorClass: AD_ERROR_CLASS_STATE }
    if (sessionInUseDetailsOf(value)) return { errorClass: AD_ERROR_CLASS_STATE }
    if (resumePreparationCauseOf(value) !== undefined) return { errorClass: AD_ERROR_CLASS_STATE }
    if (isAdErrorInstance(value, ErrUnknownErrorName)) {
      return classifyUnknownName(readProp(value, 'unknownName'), readProp(readProp(value, 'envelope'), 'err_description'))
    }
    for (const [errorClass, adErrorClass] of CLASS_BY_ERROR_CLASS) {
      if (isAdErrorInstance(value, errorClass)) return { errorClass: adErrorClass }
    }
    const errName = readProp(value, 'errName')
    if (isAdErrorInstance(value, ErrInternal)) {
      const description = readProp(value, 'errDescription')
      return reported(
        typeof description === 'string' && description.includes(UNUSABLE_RECORDED_NAME_PHRASE)
          ? AD_ERROR_CLASS_UNUSABLE_NAME : AD_ERROR_CLASS_UNCLASSIFIED,
        errName, description,
      )
    }
    if (isAdErrorInstance(value, ErrConfigMalformed)) {
      return reported(AD_ERROR_CLASS_CONFIG, errName, readProp(value, 'errDescription'))
    }
    if ([ErrSchemaMismatch, ErrSchemaMigrationRequired, ErrStoreOpen, ErrRowChanged, ErrTemplateUnreadable].some((errorClass) => isAdErrorInstance(value, errorClass))) {
      return reported(AD_ERROR_CLASS_UNCLASSIFIED, errName, readProp(value, 'errDescription'))
    }
    if (errName === CSCB_UNKNOWN_ERROR_NAME) return { errorClass: AD_ERROR_CLASS_UNAVAILABLE }
    return reported(AD_ERROR_CLASS_UNCLASSIFIED, errName, readProp(value, 'errDescription'))
  } catch {
    return { errorClass: AD_ERROR_CLASS_UNAVAILABLE }
  }
}

/** Only for errors from an invoked Resume From. No local scheduling signal belongs here. */
export function classifyResumeFromError(value: unknown): 'adoption-refusal' | 'failed' | 'unknown' {
  if (!isAgentDirectorError(value)) return 'unknown' // Includes subprocess crashes and unreadable replies.
  try {
    const legacy = isAdErrorInstance(value, ErrUnknownErrorName)
    const envelope = legacy ? readProp(value, 'envelope') : undefined
    const details = legacy ? readProp(envelope, 'err_details') : readProp(value, 'errDetails')
    if (typeof details === 'object' && details !== null && !Array.isArray(details) && Object.hasOwn(details, 'resume_from')) {
      const source = readProp(details, 'resume_from')
      if (typeof source === 'string' && source.length > 0) return 'adoption-refusal'
    }
    if (isAdErrorInstance(value, ErrTmuxUnresponsive) || isAdErrorInstance(value, ErrCallTimeout) ||
        isAdErrorInstance(value, ErrConsumerSignal)) return 'unknown'
    const internal = isAdErrorInstance(value, ErrInternal) || (legacy && readProp(value, 'unknownName') === ERR_INTERNAL_NAME)
    if (internal && details == null && classifyAdError(value).errorClass !== AD_ERROR_CLASS_UNUSABLE_NAME) return 'unknown'
    if (Object.getPrototypeOf(value) === AgentDirectorError.prototype &&
        readProp(value, 'errName') === CSCB_UNKNOWN_ERROR_NAME) return 'unknown'
    return 'failed'
  } catch {
    return 'unknown'
  }
}

/** Delivery-only diagnoses; global error classes and retry arming stay unchanged. */
export type DeliveryPermissionHold = 'relay-fallen-back' | 'relay-held'

/** Native no-input permission refusals. Descriptions and details grant no authority. */
export function deliveryPermissionHoldOf(error: unknown): DeliveryPermissionHold | undefined {
  if (isAdErrorInstance(error, ErrRelayFallenBack)) return 'relay-fallen-back'
  if (isAdErrorInstance(error, ErrSendKeysWhileRelayed)) return 'relay-held'
  return undefined
}

export type AdInputStep = 'text' | 'enter' | 'pause'
export type SubmissionUnknownIssue = 'missing-details' | 'malformed-details' | 'unknown-outcome' | 'contradictory-details'
export type SubmissionUnconfirmedFacts =
  | { readonly kind: 'not_started'; readonly step: AdInputStep; readonly keysSent: false; readonly next: 'read-before-retry' }
  | { readonly kind: 'partial_input_unconfirmed' | 'submission_unconfirmed' | 'legacy_unconfirmed'; readonly step: AdInputStep; readonly keysSent: true; readonly next: 'hold-and-read' }
  | { readonly kind: 'gateway_refused'; readonly step: AdInputStep; readonly keysSent: true; readonly gatewayReason: 'capacity' | 'other'; readonly next: 'explicit-resubmit' }
  | { readonly kind: 'unknown'; readonly step: AdInputStep; readonly keysSent: 'unknown'; readonly issue: SubmissionUnknownIssue; readonly next: 'hold-and-read' }

/** Decode attempted-input facts, never error descriptions or agent screen text. */
export function submissionUnconfirmedFactsOf(error: unknown, step: AdInputStep): SubmissionUnconfirmedFacts | undefined {
  if (!isAdErrorInstance(error, ErrSubmissionUnconfirmed)) return undefined
  const unknown = (issue: SubmissionUnknownIssue): SubmissionUnconfirmedFacts => ({ kind: 'unknown', step, keysSent: 'unknown', issue, next: 'hold-and-read' })
  try {
    const d = (error as ErrSubmissionUnconfirmed).errDetails
    if (d === undefined || d === null) return unknown('missing-details')
    if (typeof d !== 'object' || Array.isArray(d)) return unknown('malformed-details')
    const keys = d.keys_sent, confirmed = d.submission_confirmed, enter = d.enter_may_have_been_sent, outcome = d.outcome
    if (outcome !== undefined && typeof outcome !== 'string') return unknown('malformed-details')
    if (d.row_state !== undefined && typeof d.row_state !== 'string') return unknown('malformed-details')
    for (const v of [keys, confirmed, enter]) if (v !== undefined && typeof v !== 'boolean') return unknown('malformed-details')
    if (outcome === undefined && keys === true && confirmed === false && typeof d.row_state === 'string') return { kind: 'legacy_unconfirmed', step, keysSent: true, next: 'hold-and-read' }
    if (outcome === undefined || keys === undefined || confirmed === undefined) return unknown('missing-details')
    if (!['not_started', 'partial_input_unconfirmed', 'submission_unconfirmed', 'gateway_refused'].includes(outcome as string)) return unknown('unknown-outcome')
    if (confirmed !== false) return unknown('contradictory-details')
    if (outcome === 'not_started') return keys === false && enter !== true
      ? { kind: 'not_started', step, keysSent: false, next: 'read-before-retry' } : unknown('contradictory-details')
    if (keys !== true || (outcome === 'partial_input_unconfirmed' ? enter !== false : enter === false)) return unknown('contradictory-details')
    if (outcome === 'gateway_refused') {
      if (enter !== true || typeof d.reason !== 'string' || d.reason.length > 256) return unknown('malformed-details')
      return { kind: 'gateway_refused', step, keysSent: true, gatewayReason: d.reason === 'capacity' ? 'capacity' : 'other', next: 'explicit-resubmit' }
    }
    return { kind: outcome as 'partial_input_unconfirmed' | 'submission_unconfirmed', step, keysSent: true, next: 'hold-and-read' }
  } catch { return unknown('malformed-details') }
}

/** Accept the installed client's native class or an explicit legacy unknown-name
 * envelope. Neither named base errors nor malformed policy facts grant retry.
 */
export function cantSendDetailsOf(value: unknown): CantSendDetails | undefined {
  try {
    const legacy = isAdErrorInstance(value, ErrUnknownErrorName) && readProp(value, 'unknownName') === 'ErrCantSend'
    const native = isAdErrorInstance(value, ErrCantSend)
    if (!legacy && !native) return undefined
    const details = legacy ? readProp(readProp(value, 'envelope'), 'err_details') : readProp(value, 'errDetails')
    const reason = readProp(details, 'reason'), retry = readProp(details, 'retry_with')
    if (!details || typeof details !== 'object' || Array.isArray(details) || readProp(details, 'class') !== 'cant_send' ||
      typeof reason !== 'string' || reason.length === 0 || typeof readProp(details, 'resend_safe') !== 'boolean' ||
      typeof retry !== 'string' || retry.length === 0) return undefined
    return details as CantSendDetails
  } catch { return undefined }
}

/** SR-6.5 causes are structured facts, never parsed from descriptions. */
export function notPausableCauseOf(value: unknown): NotPausableCause | undefined {
  if (!isAdErrorInstance(value, ErrSpawnNotPausable)) return undefined
  const cause = readProp(readProp(value, 'errDetails'), 'cause')
  return typeof cause === 'string' && ['not_waiting', 'turn_pending', 'pause_in_progress', 'pause_uncertain', 'exit_uncertain', 'agent_not_covered'].includes(cause) ? cause as NotPausableCause : undefined
}

/**
 * The description of a value that {@link classifyAdError} classifies as
 * CONFLICT, an `ErrTmuxSessionConflict` instance: its `errDescription`, raw as
 * agent-director wrote it, when it is a string. `undefined` for a value of any
 * other class (an `ErrUnknownErrorName` included, whatever its `unknownName`:
 * classes it by that name, never as CONFLICT; a base
 * `AgentDirectorError` merely named `ErrTmuxSessionConflict` included), for a
 * value that is not an agent-director error, and when the read throws or
 * finds no string. The caller redacts it before it reaches a log line, a
 * stored record or a notice. Pure; never throws.
 */
export function conflictDescriptionOf(value: unknown): string | undefined {
  try {
    if (!isAdErrorInstance(value, ErrTmuxSessionConflict)) return undefined
    const description = readProp(value, 'errDescription')
    return typeof description === 'string' ? description : undefined
  } catch {
    return undefined
  }
}

/**
 * The description of an `ErrTmuxKillFailed` instance: its `errDescription`,
 * raw as agent-director wrote it, when it is a string. `undefined` for a value
 * of any other class (an `ErrUnknownErrorName` included, whatever its
 * `unknownName`: classes it UNAVAILABLE, never a kill failure; a base
 * `AgentDirectorError` merely named `ErrTmuxKillFailed` included), for a value
 * that is not an agent-director error, and when a read throws or finds no
 * string. The kill outcome (`src/checked-kill.ts`) carries it; the caller
 * redacts it before it reaches a log line, a stored record or a notice. A
 * classification never carries it, so `describeAdErrorClassification` never
 * logs the raw text. Pure; never throws.
 */
export function killFailedDescriptionOf(value: unknown): string | undefined {
  try {
    if (!isAdErrorInstance(value, ErrTmuxKillFailed)) return undefined
    const description = readProp(value, 'errDescription')
    return typeof description === 'string' ? description : undefined
  } catch {
    return undefined
  }
}

/**
 * An `ErrInvalidFlags` instance. The `errName` member is a type-level mark
 * only, so the type is not every `AgentDirectorError` (the client's
 * `ErrInvalidFlags` declares no member of its own); {@link isInvalidFlagsError}
 * decides by class.
 */
export type InvalidFlagsError = ErrInvalidFlags & { readonly errName: typeof ERR_INVALID_FLAGS_NAME }

/**
 * True when `value` is an instance of the client's `ErrInvalidFlags`. Never
 * throws.
 */
export function isInvalidFlagsError(value: unknown): value is InvalidFlagsError {
  return isAdErrorInstance(value, ErrInvalidFlags)
}

/**
 * True when `value` is an instance of the agent-director error class
 * `errorClass`: one of the client's classes, imported from
 * `src/agent-director-errors.ts`, or CSCB's own subclass. The one way a site
 * tells one agent-director error class from another (a STATE class's meaning
 * is set per site). A base
 * `AgentDirectorError` whose `errName` merely equals a class's name is not an
 * instance of that class. Never throws: a value that is not an object, or an
 * `instanceof` that throws, answers false.
 */
export function isAdErrorInstance<T extends AdErrorConstructor>(value: unknown, errorClass: T): value is InstanceType<T> {
  try {
    return value instanceof errorClass
  } catch {
    return false
  }
}

/** A launch timeout's form: the client's own `ErrCallTimeout` for the launch call. */
export const LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT = ERR_CALL_TIMEOUT_NAME
/** A launch timeout's form: agent-director's `ErrTmuxUnresponsive` carrying `LAUNCH_TIMEOUT_PHRASE`. */
export const LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE = ERR_TMUX_UNRESPONSIVE_NAME

/** The two forms of a launch timeout. */
export type LaunchTimeoutForm = typeof LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT | typeof LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE

/**
 * The form in which `value` ends the declared launch call `call` as a launch
 * timeout, or `undefined` when it does not: `call` is a
 * launch call ({@link isLaunchCall}: `spawn`, plain or reuse, or `resume`),
 * and either the client threw an `ErrCallTimeout` instance for it
 * ({@link LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT}), or agent-director answered an
 * `ErrTmuxUnresponsive` instance whose `errDescription` contains
 * `LAUNCH_TIMEOUT_PHRASE` ("the session may have been created";
 * `src/ad-description-phrases.ts`;
 * {@link LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE}): class plus phrase
 * ({@link isAdErrorInstance}). An `ErrUnknownErrorName`, whatever its
 * `unknownName`, is neither form. The value's class is unchanged: both forms
 * stay UNAVAILABLE. Pure; never throws.
 */
export function launchTimeoutFormOf(value: unknown, call: AdCall): LaunchTimeoutForm | undefined {
  try {
    if (!isLaunchCall(call)) return undefined
    if (isAdErrorInstance(value, ErrCallTimeout)) return LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT
    if (!isAdErrorInstance(value, ErrTmuxUnresponsive)) return undefined
    const description = readProp(value, 'errDescription')
    return typeof description === 'string' && description.includes(LAUNCH_TIMEOUT_PHRASE)
      ? LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE
      : undefined
  } catch {
    return undefined
  }
}

/**
 * True when `value` ends the declared launch call `call` as a launch timeout
 * in either form ({@link launchTimeoutFormOf}). Pure; never
 * throws.
 */
export function isLaunchTimeoutError(value: unknown, call: AdCall): boolean {
  return launchTimeoutFormOf(value, call) !== undefined
}

/**
 * True when `value` is the re-bound-socket form of ENVIRONMENT: it classifies as ENVIRONMENT by {@link classifyAdError}
 * and its `errDescription` contains `DIFFERENT_TMUX_SERVER_PHRASE`.
 * Recognition is by class and phrase only. A missing or non-string description
 * answers false. Pure; never throws.
 */
export function isDifferentTmuxServerError(value: unknown): boolean {
  try {
    if (classifyAdError(value).errorClass !== AD_ERROR_CLASS_ENVIRONMENT) return false
    const description = readProp(value, 'errDescription')
    return typeof description === 'string' && description.includes(DIFFERENT_TMUX_SERVER_PHRASE)
  } catch {
    return false
  }
}

/**
 * One line for a log: `class=<class>[ name=<reported name>][ message="<message>"]`,
 * from the classification's own fields only (the message JSON-quoted, as
 * `describeLogMessage` quotes it). Never throws.
 */
export function describeAdErrorClassification(classification: AdErrorClassification): string {
  const parts = [`class=${classification.errorClass}`]
  if (classification.reportedName !== undefined) parts.push(`name=${classification.reportedName}`)
  if (classification.message !== undefined) parts.push(`message=${JSON.stringify(classification.message)}`)
  return parts.join(' ')
}

/**
 * Token-safe description of a failed agent-director call. Delivery launch
 * failures and resume preparation refusals have fixed diagnostics. Otherwise a
 * typed agent-director error's `errName` when it is a short identifier, then
 * its `errDescription` as `message="…"` (`describeLogMessage`: through
 * `redactSlackLogText`, on one line, capped at `MAX_LOGGED_MESSAGE_LENGTH`
 * characters) when it has one; else `describeThrownValue(err)`, which renders
 * the message the same way. Never the raw `errName` or error object. Never
 * throws.
 */
export function describeAgentDirectorFailure(err: unknown): string {
  const deliveryFailure = deliveryLaunchFailureNameOf(err)
  if (deliveryFailure !== undefined) return deliveryFailure
  const cause = resumePreparationCauseOf(err)
  if (cause !== undefined) return `${ERR_INTERNAL_NAME} cause=${cause}`
  try {
    if (isAgentDirectorError(err) && isSafeIdentifier(err.errName)) {
      const message = describeLogMessage(err.errDescription)
      return message === '' ? err.errName : `${err.errName} ${message}`
    }
  } catch {
    /* a throwing property read falls back to the generic describer */
  }
  return describeThrownValue(err)
}

/**
 * Native Agent Delivery launch failures carry no value into diagnostics.
 * Return the class's fixed name without reading its name, description or details.
 * A base error or unknown-name envelope grants no native-class recognition.
 */
export function deliveryLaunchFailureNameOf(err: unknown): string | undefined {
  if (isAdErrorInstance(err, ErrDeliveryMissing)) return 'ErrDeliveryMissing'
  if (isAdErrorInstance(err, ErrDeliveryUnsupported)) return 'ErrDeliveryUnsupported'
  return undefined
}

/**
 * Token-safe description of a failed agent-director call that names what
 * agent-director reported: for a value {@link classifyAdError}
 * gives a reported name or message (an UNCLASSIFIED, UNUSABLE NAME or CONFIG
 * error), `<reported name>[ message="<message>"]` in
 * {@link describeAgentDirectorFailure}'s form, so an `ErrUnknownErrorName`
 * shows its `unknownName` and the envelope's `err_description` rather than
 * the client's own text; for any other value,
 * {@link describeAgentDirectorFailure}'s description. Never throws.
 */
export function describeReportedAdFailure(err: unknown): string {
  const { reportedName, message } = classifyAdError(err)
  if (reportedName === undefined && message === undefined) return describeAgentDirectorFailure(err)
  const parts: string[] = []
  if (reportedName !== undefined) parts.push(reportedName)
  if (message !== undefined) parts.push(`message=${JSON.stringify(message)}`)
  return parts.join(' ')
}

/**
 * A server-log description of a failed agent-director call that names the
 * reported name whenever the classifier gives one:
 * {@link describeReportedAdFailure}'s description for a value with a
 * reported name (an `ErrUnknownErrorName` shows its `unknownName` and the
 * envelope's `err_description`, never the client's placeholder); otherwise
 * {@link describeAgentDirectorFailure}'s, which keeps the value's type for an
 * error whose name is not a safe identifier. Never throws.
 */
export function describeAdFailureForLog(err: unknown): string {
  try {
    if (classifyAdError(err).reportedName !== undefined) return describeReportedAdFailure(err)
  } catch {
    /* the classifier never throws; fall back to the generic describer all the same */
  }
  return describeAgentDirectorFailure(err)
}

/**
 * The UNCLASSIFIED classification of `value`, for a site that takes a value
 * of another class as UNCLASSIFIED because it gives that class no meaning
 * (at a kill, a STATE name other than
 * `ErrSpawnNotFound`, LAUNCH FAILURE or DIRECTORY): class UNCLASSIFIED, with
 * the reported name (`errName`, or `unknownName` of an `ErrUnknownErrorName`)
 * when it is a safe identifier and the rendered message (`errDescription`,
 * or the envelope's `err_description` of an `ErrUnknownErrorName`) when it
 * is not empty. A resume preparation refusal retains only its fixed name and
 * cause. For a value that is not an agent-director error, class
 * UNCLASSIFIED alone. Pure; never throws.
 */
export function unclassifiedClassificationOf(value: unknown): AdErrorClassification {
  try {
    if (!isAgentDirectorError(value)) return { errorClass: AD_ERROR_CLASS_UNCLASSIFIED }
    const cause = resumePreparationCauseOf(value)
    if (cause !== undefined) return { errorClass: AD_ERROR_CLASS_UNCLASSIFIED, reportedName: ERR_INTERNAL_NAME, message: cause }
    if (isAdErrorInstance(value, ErrUnknownErrorName)) {
      return reported(
        AD_ERROR_CLASS_UNCLASSIFIED,
        readProp(value, 'unknownName'),
        readProp(readProp(value, 'envelope'), 'err_description'),
      )
    }
    return reported(AD_ERROR_CLASS_UNCLASSIFIED, readProp(value, 'errName'), readProp(value, 'errDescription'))
  } catch {
    return { errorClass: AD_ERROR_CLASS_UNCLASSIFIED }
  }
}

/** The class of an `ErrUnknownErrorName` (legacy envelope compatibility) by `unknownName` and description. */
function classifyUnknownName(unknownName: unknown, description: unknown): AdErrorClassification {
  if (unknownName === ERR_INTERNAL_NAME) {
    const unusable = typeof description === 'string' && description.includes(UNUSABLE_RECORDED_NAME_PHRASE)
    return reported(unusable ? AD_ERROR_CLASS_UNUSABLE_NAME : AD_ERROR_CLASS_UNCLASSIFIED, unknownName, description)
  }
  if (unknownName === ERR_CONFIG_MALFORMED_NAME) return reported(AD_ERROR_CLASS_CONFIG, unknownName, description)
  if (STORE_OPEN_NAMES.has(unknownName)) return reported(AD_ERROR_CLASS_UNCLASSIFIED, unknownName, description)
  return { errorClass: AD_ERROR_CLASS_UNAVAILABLE }
}

/** A classification carrying the reported name (when safe) and the rendered message (when not empty). */
function reported(errorClass: AdErrorClass, name: unknown, description: unknown): AdErrorClassification {
  const message = renderLogMessageText(description)
  return {
    errorClass,
    ...(isSafeIdentifier(name) ? { reportedName: name } : {}),
    ...(message !== '' ? { message } : {}),
  }
}

/** True when `value` is an instance of the client's base error class. Never throws. */
function isAgentDirectorError(value: unknown): value is AgentDirectorError {
  try {
    return value instanceof AgentDirectorError
  } catch {
    return false
  }
}

/** `obj[prop]`, or `undefined` when `obj` is not an object or the read throws. */
function readProp(obj: unknown, prop: string): unknown {
  if ((typeof obj !== 'object' && typeof obj !== 'function') || obj === null) return undefined
  try {
    return (obj as Record<string, unknown>)[prop]
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// The ErrInvalidFlags step
// ---------------------------------------------------------------------------

/** An immediate version re-check: `triggerAdVersionRecheck`'s shape. */
export type AdVersionRecheckTrigger = () => Promise<AdVersionRecheckTriggerAnswer>

/** The could-not-run description of a re-check whose trigger threw or rejected (token-free, fixed text). */
export const TRIGGER_FAILED_DESCRIPTION = 'the version re-check trigger failed'

/** What {@link classifyWithInvalidFlagsRecheck} answers. */
export interface AdErrorStepAnswer {
  /** UNCLASSIFIED for an `ErrInvalidFlags`; otherwise {@link classifyAdError}'s answer. */
  readonly classification: AdErrorClassification
  /**
   * The re-check's answer (pass, stop, could not run, not running); present
   * only for an `ErrInvalidFlags`. A trigger that throws or rejects counts as
   * could not run.
   */
  readonly recheck?: AdVersionRecheckTriggerAnswer
}

/** What {@link classifyWithInvalidFlagsRecheck} answers for an `ErrInvalidFlags`: the re-check's answer is always present. */
export interface AdInvalidFlagsStepAnswer extends AdErrorStepAnswer {
  readonly recheck: AdVersionRecheckTriggerAnswer
}

/**
 * The `ErrInvalidFlags` step for a site that gives `ErrInvalidFlags` no
 * meaning: for an `ErrInvalidFlags`, await exactly
 * one immediate version re-check through `trigger` (default: the installed
 * re-check's `triggerAdVersionRecheck`) and answer UNCLASSIFIED with the
 * re-check's answer, whatever it is; for any other value, answer its pure
 * class with no re-check. Never throws or rejects.
 */
export async function classifyWithInvalidFlagsRecheck(
  value: InvalidFlagsError,
  trigger?: AdVersionRecheckTrigger,
): Promise<AdInvalidFlagsStepAnswer>
export async function classifyWithInvalidFlagsRecheck(
  value: unknown,
  trigger?: AdVersionRecheckTrigger,
): Promise<AdErrorStepAnswer>
export async function classifyWithInvalidFlagsRecheck(
  value: unknown,
  trigger: AdVersionRecheckTrigger = triggerAdVersionRecheck,
): Promise<AdErrorStepAnswer> {
  if (!isInvalidFlagsError(value)) return { classification: classifyAdError(value) }
  let recheck: AdVersionRecheckTriggerAnswer
  try {
    recheck = await trigger()
  } catch {
    recheck = { kind: RECHECK_OUTCOME_COULD_NOT_RUN, description: TRIGGER_FAILED_DESCRIPTION }
  }
  // UNCLASSIFIED carries the reported name (`errName`) and the rendered `errDescription`.
  return {
    classification: reported(AD_ERROR_CLASS_UNCLASSIFIED, readProp(value, 'errName'), readProp(value, 'errDescription')),
    recheck,
  }
}
