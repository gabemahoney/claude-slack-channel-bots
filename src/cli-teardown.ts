/**
 * cli-teardown.ts — The pure pieces of the CLI's persona teardown commands,
 * `stop --stop-bots` and `clean_restart` (`src/cli.ts`): the precheck's
 * verdict over one answer, its tries and spacing, its two operator lines,
 * `stop --stop-bots`' too-old line and the config-file display name; the
 * teardown's per-persona outcome, its pause verdict, its state-read
 * verdict, its kill's options and mapping, and the bounds of its cost; the
 * teardown's report: each persona's failure line, kill-failure alert and
 * startup-errors entry, and the last line; `clean_restart`'s answer check
 * line, not-restarted alert and its class, and its restart lines;
 * `clean_restart <bot>…`'s relaunch wait, handoff get bounds, completion
 * decision and result lines, and both commands'
 * initialization-failed line.
 *
 * The precheck. Before either command stops anything, it reads each persona
 * of the configuration the server runs: one `get` of `cscb_<key>`, then, for
 * a live row, one `read-pane` of `PROBE_PANE_READ_LINES` line
 * (`src/pane-read.ts`). {@link precheckVerdictOf} decides each answer:
 *
 *   - a `get` with no row (`ErrSpawnNotFound`) or a finished row
 *     (`AGENT_DIRECTOR_DEAD_STATES`: `ended`, `missing`): skip;
 *   - a `get` of a row in any other state, one CSCB does not know included
 * (step 2), whatever its `liveness_note` (a note alone fails
 * nothing): pass, and the `read-pane` follows;
 *   - a `read-pane` answering a pane, GONE or `ErrSpawnNotFound`: pass;
 *   - UNAVAILABLE (timeouts included) or ErrStoreBusy, from either call: retry;
 *   - CONFIG (`ErrConfigMalformed`), from either call: fail at once, naming
 *     the config file;
 *   - CONFLICT, UNUSABLE NAME, ENVIRONMENT or other UNCLASSIFIED, from either call:
 *     fail, with no retry.
 *
 * At a `get` every other class (GONE, a STATE name other than
 * `ErrSpawnNotFound`, LAUNCH FAILURE, DIRECTORY) fails with no retry as
 * UNCLASSIFIED; at a `read-pane` those are UNCLASSIFIED by the contract table.
 * A failure carries the class label it is reported under and the redacted
 * one-line description `describeReportedAdFailure` renders (an
 * UNCLASSIFIED, UNUSABLE NAME or CONFIG error shows the name and description
 * agent-director reported, an `ErrUnknownErrorName` its `unknownName` and
 * the envelope's `err_description`); a CONFIG failure's description names
 * {@link AD_CONFIG_FILE_DISPLAY_NAME}.
 * Recognition is by class through `src/ad-error-class.ts` (`classifyAdError`,
 * `isAdErrorInstance`), never by an error's name or a message text.
 *
 * A call that answers UNAVAILABLE or ErrStoreBusy is made at most {@link PRECHECK_TRIES}
 * times, {@link PRECHECK_TRY_SPACING_MS} apart, on the CLI's injected clock
 * (`CliDeps.sleep`), then counts as a failure; only that call is repeated.
 *
 * A failed precheck prints, per persona it could not reach,
 * {@link precheckFailureLine}, then {@link precheckNothingStoppedLine}.
 * When the client refuses the binary as too old, `stop --stop-bots` stops
 * only the server and ends with {@link onlyServerStoppedLine}.
 *
 * The teardown. After a passed precheck and the server stop (for
 * `clean_restart <bot>…`, with the server left running), each persona's
 * teardown (`teardownPersona`) answers one {@link PersonaTeardownOutcome}:
 * stopped, with its reason (no row, already finished, exited after the
 * pause, its next life read after the pause, killed), or failed, with the
 * step that failed (state read, pause, poll or kill; or an unexpected
 * rejection of the teardown itself, which the CLI maps to a failed outcome),
 * the classifier's class (never relabelled UNCLASSIFIED, as the precheck's
 * `get` relabels) and the redacted one-line description
 * `describeReportedAdFailure` renders, a CONFIG failure's naming
 * {@link AD_CONFIG_FILE_DISPLAY_NAME}.
 *
 * {@link stateReadVerdictOf} decides the teardown's own `get` before the
 * pause and each `status` in the poll: a finished
 * row (`ended`, `missing`) or no row (`ErrSpawnNotFound`, by class) ends the
 * persona's teardown as stopped; any other state is live and goes on.
 * ErrStoreBusy retries the initial get within PRECHECK_TRIES calls; in the
 * poll it supplies no answer and the existing schedule/window continues.
 * Every other error fails at once with its class, with no retry.
 *
 * {@link pauseVerdictOf} decides each `pause` answer on a live row by class
 * (every answer through `classifyAdError`):
 *
 *   - success: done, and the poll follows;
 *   - pause_in_progress: underway, and the same launch is polled without
 *     treating a live row as proof that a replacement started;
 *   - not_waiting/turn_pending: retry conditionally, with the last of the
 *     three call slots reserved for plain pause after another such refusal;
 *   - agent_not_covered: plain pause in the next slot, without a wait;
 *   - UNAVAILABLE (`ErrCallTimeout` and a non-agent-director throw
 *     included): retry, only the `pause` being repeated, at most
 *     {@link PRECHECK_TRIES} calls {@link PRECHECK_TRY_SPACING_MS} apart on
 *     the CLI's injected clock, then escalate to the kill
 *     ({@link pauseVerdictAfterLastTry});
 *   - CONFLICT, ENVIRONMENT, UNUSABLE NAME or another `ErrInternal` (an
 *     UNCLASSIFIED answer whose reported name is `ERR_INTERNAL_NAME`): fail
 *     at once, with no kill;
 *   - CONFIG (`ErrConfigMalformed`): fail at once, naming the config file;
 *   - GONE (`ErrTmuxSendKeys`), STATE (`ErrSpawnNotPausable` on a `pending`
 *     row, `ErrSpawnNotFound`), `ErrPauseTimeout`, the three store names and
 *     every other UNCLASSIFIED name, LAUNCH FAILURE and DIRECTORY: escalate
 *     to the kill.
 *
 * `pause` waits up to the host's `[pause] timeout_seconds` for the row to
 * end; CSCB's call timeout is sized above that wait, so a slow
 * `/exit` ends in `ErrPauseTimeout`, which escalates, rather than in
 * `ErrCallTimeout`.
 *
 * The kill, after an escalated pause or at
 * `exit_timeout`, is one bounded retry (`runKillRetry`, `src/kill-retry.ts`)
 * of checked kills (`checkedKill`, `src/checked-kill.ts`), run by the CLI
 * under {@link TEARDOWN_KILL_OPTIONS} (`goneIsFailure`), so a GONE answer is
 * a non-success that ends the tries at once in the retry's own lines and
 * alert decision, and under {@link TEARDOWN_KILL_RETRY_OPTIONS}
 * (`configReadEndsTries`), so a CONFIG answer at a `status` read between
 * tries ends them (`read-config`) whatever state was last read.
 * {@link teardownKillReadOf} maps each read (no row, a state, or a failed
 * read; never a latching read). {@link teardownKillOutcomeOf} maps the
 * retry's result to the persona's outcome: a success stops it, every
 * non-success class (GONE included) and a CONFIG read fail it with the
 * classifier's class, and the outcome carries the kill's report with the
 * retry's kill-failure alert decision (the retry gives the survivor version
 * only on a success end and the ordinary version only on a failure end).
 *
 * The report: after every
 * persona has settled, {@link personaTeardownReportOf} gives each persona's
 * lines to print, lines to append to `server.log` and at most one
 * `startup-errors.log` entry. A failed persona gets
 * {@link teardownFailureLine}; where its outcome's alert decision is the
 * ordinary version, that line is followed by the kill-failure alert's
 * ordinary version with the CLI closing sentence, recorded together as one
 * `persona-kill-failed` entry, and any other failure is recorded as one
 * {@link CLI_TEARDOWN_FAILED_LABEL} entry. A persona stopped with the
 * survivor decision gets no failure line: the survivor version, with its CLI
 * closing sentence, is printed, logged and recorded as one
 * `persona-kill-survivor` entry. The alert's text, closing sentence, route
 * and class come from `src/kill-failure-alert.ts`; its log-line and entry
 * form names the command as the context. When any persona failed, the
 * command ends with {@link teardownNotStoppedLine}, printed only.
 *
 * The restart: when any persona of a `clean_restart --server` failed, the
 * CLI checks that agent-director answers, one `list` of `service=cscb` rows
 * made at most {@link PRECHECK_TRIES} times {@link PRECHECK_TRY_SPACING_MS}
 * apart, any error being a failed try, and starts the server when it does.
 * When it does not, the server is not started, and
 * {@link cleanRestartNotRestartedAlert}, which names every failed persona
 * with its session and class and ends with
 * {@link CLEAN_RESTART_NOT_STARTED_SENTENCE}, is printed, appended as one
 * `server.log` line and recorded as one
 * {@link CLEAN_RESTART_NOT_RESTARTED_LABEL} entry. The last line follows the
 * restart's outcome.
 *
 * The named bots: `clean_restart <bot>…` stops neither the server nor any
 * other bot and spawns no `start`; the running server relaunches each bot it
 * stopped. It then waits up to {@link cleanRestartRelaunchWaitMs} of the
 * applied `session_restart_delay` for each one's row to read live again (for
 * a bot stopped by the kill, only after a finished or absent read, or with a
 * new launch start) and normally prints {@link cleanRestartRelaunchLineOf}
 * for each stopped bot. An argument naming no persona
 * ({@link cleanRestartUnknownBotLine}), no running server
 * ({@link cleanRestartNoServerLine}) or a `session_restart_delay` of 0
 * ({@link cleanRestartRestartDisabledLine}) stops nothing.
 * A distinct `--from-agent` adds a source get after the precheck. Any failed
 * check, refusal or missing acknowledgement stops the command before teardown.
 * After the same wait (even for no stopped bots), one final Original get
 * and one log lookup yield {@link handoffResultOf} instead of the ordinary
 * line. Exit 0 requires both completion and ordinary restart success.
 *
 * The cost: {@link teardownBoundMs} bounds one persona's teardown
 * and {@link precheckBoundMs} its precheck, each call taking the call
 * timeout, from {@link PRECHECK_TRIES}, {@link PRECHECK_TRY_SPACING_MS},
 * `KILL_RETRY_TRIES`, `KILL_RETRY_SPACING_MS` and `exit_timeout`;
 * {@link cleanRestartRelaunchWaitMs} bounds `clean_restart <bot>…`'s
 * relaunch wait, from `session_restart_delay`. Each of the two handoff gets
 * adds its own {@link handoffGetBoundMs}. No wait is added for the log.
 *
 * The precheck and the teardown have no side effects beyond the teardown's
 * own `pause` and `kill`: nothing
 * latches, no record is written and no retired-key entry is cleared. This
 * module therefore never imports the session manager, the conflict latch,
 * the retired-key record, the settings reader (`src/ad-settings.ts`; the
 * config file's name comes from `src/ad-config-file.ts`) or `src/cli.ts`.
 *
 * Pure: no module-scope state, no I/O, no timer, no agent-director call, no
 * log line. Never throws.
 *
 * SPDX-License-Identifier: MIT
 */

import {
  AD_ERROR_CLASS_CONFIG,
  AD_ERROR_CLASS_CONFLICT,
  AD_ERROR_CLASS_ENVIRONMENT,
  AD_ERROR_CLASS_GONE,
  AD_ERROR_CLASS_UNAVAILABLE,
  AD_ERROR_CLASS_UNCLASSIFIED,
  AD_ERROR_CLASS_UNUSABLE_NAME,
  classifyAdError,
  describeReportedAdFailure,
  isAdErrorInstance,
  notPausableCauseOf,
  type AdErrorClass,
} from './ad-error-class.ts'
import { AD_CONFIG_FILE_DISPLAY_NAME } from './ad-config-file.ts'
import { AD_CALL_TRIES, AD_CALL_TRY_SPACING_MS } from './ad-call-tries.ts'
import { ERR_INTERNAL_NAME, ErrSpawnNotFound, ErrStoreBusy } from './agent-director-errors.ts'
import {
  KILL_OUTCOME_KILLED,
  KILL_OUTCOME_NOT_KILLED,
  KILL_OUTCOME_ROW_FINISHED,
  KILL_OUTCOME_ROW_GONE,
  KILL_OUTCOME_SESSION_GONE,
  type AnyKillFailure,
  type AnyKillOutcome,
  type CheckedKillOptions,
} from './checked-kill.ts'
import {
  KILL_RETRY_ALERT_ORDINARY,
  KILL_RETRY_ALERT_SURVIVOR,
  KILL_RETRY_END_READ_CONFIG,
  KILL_RETRY_READ_FAILED,
  KILL_RETRY_READ_NO_ROW,
  KILL_RETRY_READ_STATE,
  KILL_RETRY_SPACING_MS,
  KILL_RETRY_TRIES,
  type KillRetryAlert,
  type KillRetryEnd,
  type KillRetryOptions,
  type KillRetryRead,
  type KillRetryResult,
} from './kill-retry.ts'
import { agentProfileFor, type AgentFolderSetting, type SupportedAgent } from './agent-profiles.ts'
import { HANDOFF_RESTART_AGENT_REASON } from './handoff-binding.ts'
import type { HandoffOutcome } from './handoff-outcome.ts'
import { AGENT_DIRECTOR_DEAD_STATES, LIVENESS_LIVE, livenessReadingForState } from './liveness-reading.ts'
import {
  PANE_READ_ABSENT,
  PANE_READ_CONFIG,
  PANE_READ_GONE,
  PANE_READ_UNAVAILABLE,
  PANE_READ_UNCLASSIFIED,
  paneReadFailureOf,
} from './pane-read.ts'
import {
  KILL_FAILURE_CONTEXT_CLI_TEARDOWN,
  killFailureAlertContentOf,
  killFailureAlertEntryText,
  killFailureAlertText,
  killFailureCliTeardownEntryContext,
  selectKillFailureAlertRoute,
} from './kill-failure-alert.ts'
import { renderLogMessageText } from './persona-connection-errors.ts'
import { SERVICE_LABEL, personaInstanceId, personaTmuxSessionName, renderPersonaRef } from './persona-identity.ts'
import type { CollisionResumeBlocker, ResumePointBlocker } from './resume-blockers.ts'

// ---------------------------------------------------------------------------
// Commands and names
// ---------------------------------------------------------------------------

/** `stop --stop-bots`, as its lines name it. */
export const CLI_COMMAND_STOP_BOTS = 'stop --stop-bots'

/** `clean_restart`, as its lines name it. */
export const CLI_COMMAND_CLEAN_RESTART = 'clean_restart'

/** A command that runs the precheck and the teardown. */
export type CliTeardownCommand = typeof CLI_COMMAND_STOP_BOTS | typeof CLI_COMMAND_CLEAN_RESTART

/**
 * agent-director's config file as the CLI's lines name it,
 * `~/.config/agent-director/config.toml` (defined in
 * `src/ad-config-file.ts`).
 */
export { AD_CONFIG_FILE_DISPLAY_NAME }

// ---------------------------------------------------------------------------
// Tries
// ---------------------------------------------------------------------------

/**
 * Most calls the precheck makes of one `get` or `read-pane` that answers
 * UNAVAILABLE or ErrStoreBusy (step 3); also the most initial teardown `get`
 * calls on ErrStoreBusy, the most calls for each handoff get (Source and final
 * Original, UNAVAILABLE only), `pause` calls of one persona's teardown and the
 * most `list` calls of `clean_restart`'s
 * answer check.
 */
export const PRECHECK_TRIES = AD_CALL_TRIES

/**
 * The wait between two tries of one precheck call, either handoff get, one teardown's initial `get` or `pause`
 * and of `clean_restart`'s answer check, on the CLI's injected clock.
 */
export const PRECHECK_TRY_SPACING_MS = AD_CALL_TRY_SPACING_MS

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

/** The precheck's `get` of a persona's row. */
export const PRECHECK_CALL_GET = 'get'

/** The precheck's one-line `read-pane` of a persona's live row. */
export const PRECHECK_CALL_READ_PANE = 'read-pane'

/** One of the precheck's two calls. */
export type PrecheckCall = typeof PRECHECK_CALL_GET | typeof PRECHECK_CALL_READ_PANE

/**
 * What the precheck and teardown read of a `get` row. Coverage selects the
 * teardown's pause; the precheck verdict uses only state. The CLI retains
 * the handoff fields separately from the inputs to this verdict.
 */
export interface PrecheckRow {
  readonly state: string
  readonly busy_send?: string | null
  readonly liveness_note?: string | null
  readonly launch_started_at?: string | null
}

/** A `get` that answered: the row, or null for no row (`ErrSpawnNotFound`). */
export interface PrecheckGetAnswer {
  readonly call: typeof PRECHECK_CALL_GET
  readonly row: PrecheckRow | null
}

/** A `read-pane` that answered a pane. */
export interface PrecheckPaneAnswer {
  readonly call: typeof PRECHECK_CALL_READ_PANE
}

/** A call that threw or rejected: the value as thrown. */
export interface PrecheckErrorAnswer {
  readonly call: PrecheckCall
  readonly error: unknown
}

/** One answer to one precheck call. */
export type PrecheckAnswer = PrecheckGetAnswer | PrecheckPaneAnswer | PrecheckErrorAnswer

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

/** A `get` with no row or a finished row: the persona passes with no `read-pane`. */
export const PRECHECK_VERDICT_SKIP = 'skip'
/** A `get` of a live row (the `read-pane` follows), or a `read-pane` that passes the persona. */
export const PRECHECK_VERDICT_PASS = 'pass'
/** UNAVAILABLE or ErrStoreBusy: the same call is made again, up to {@link PRECHECK_TRIES} calls in all. */
export const PRECHECK_VERDICT_RETRY = 'retry'
/** The persona fails, with no retry. */
export const PRECHECK_VERDICT_FAIL = 'fail'
/** CONFIG: the persona fails at once, its description naming the config file. */
export const PRECHECK_VERDICT_FAIL_AT_ONCE = 'fail-at-once'

/** What a precheck failure reports on its line. */
export interface PrecheckFailure {
  /** The class label the failure is reported under. */
  readonly errorClass: AdErrorClass
  /** The redacted one-line description; a CONFIG failure's names {@link AD_CONFIG_FILE_DISPLAY_NAME}. */
  readonly description: string
}

/** The verdict over a `get` with no row or a finished row. */
export interface PrecheckSkipVerdict {
  readonly kind: typeof PRECHECK_VERDICT_SKIP
}

/** The verdict over a `get` of a live row, or a `read-pane` that passes. */
export interface PrecheckPassVerdict {
  readonly kind: typeof PRECHECK_VERDICT_PASS
}

/** A verdict that retries or fails, with what the failure reports. */
export interface PrecheckFailureVerdict extends PrecheckFailure {
  readonly kind: typeof PRECHECK_VERDICT_RETRY | typeof PRECHECK_VERDICT_FAIL | typeof PRECHECK_VERDICT_FAIL_AT_ONCE
}

/** The verdict over one precheck answer. */
export type PrecheckVerdict = PrecheckSkipVerdict | PrecheckPassVerdict | PrecheckFailureVerdict

const VERDICT_SKIP: PrecheckSkipVerdict = Object.freeze({ kind: PRECHECK_VERDICT_SKIP })
const VERDICT_PASS: PrecheckPassVerdict = Object.freeze({ kind: PRECHECK_VERDICT_PASS })

/**
 * The verdict over one precheck answer (steps 2 to 5,
 * CLI-precheck row); see the module comment. Pure; never throws.
 */
export function precheckVerdictOf(answer: PrecheckAnswer): PrecheckVerdict {
  if ('error' in answer) {
    return answer.call === PRECHECK_CALL_GET ? getErrorVerdict(answer.error) : readPaneErrorVerdict(answer.error)
  }
  if (answer.call === PRECHECK_CALL_GET) {
    // A finished row is skipped; every other state, one CSCB does not know
    // included, is live and gets the read-pane. The note decides nothing.
    if (answer.row === null || AGENT_DIRECTOR_DEAD_STATES.has(answer.row.state)) return VERDICT_SKIP
    return VERDICT_PASS
  }
  // A pane passes but proves nothing: it may be a single leftover's
  //. The backstop is the teardown's pause, or on a `pending`
  // row its kill, which answers CONFLICT for a leftover and fails that
  // persona's teardown.
  return VERDICT_PASS
}

/** The verdict over a value a `get` threw. */
function getErrorVerdict(error: unknown): PrecheckVerdict {
  if (isAdErrorInstance(error, ErrSpawnNotFound)) return VERDICT_SKIP
  const { errorClass } = classifyAdError(error)
  const description = describeReportedAdFailure(error)
  if (errorClass === AD_ERROR_CLASS_UNAVAILABLE || isAdErrorInstance(error, ErrStoreBusy)) return { kind: PRECHECK_VERDICT_RETRY, errorClass, description }
  if (errorClass === AD_ERROR_CLASS_CONFIG) return configVerdict(description)
  return { kind: PRECHECK_VERDICT_FAIL, errorClass: reportedClassOf(errorClass), description }
}

/**
 * The verdict over a value a `read-pane` threw: its kind through
 * `src/pane-read.ts`'s mapper, its description the precheck's own.
 */
function readPaneErrorVerdict(error: unknown): PrecheckVerdict {
  const failure = paneReadFailureOf(error)
  const description = describeReportedAdFailure(error)
  if (isAdErrorInstance(error, ErrStoreBusy)) {
    return { kind: PRECHECK_VERDICT_RETRY, errorClass: AD_ERROR_CLASS_UNCLASSIFIED, description }
  }
  switch (failure.kind) {
    case PANE_READ_GONE:
    case PANE_READ_ABSENT:
      return VERDICT_PASS
    case PANE_READ_UNAVAILABLE:
      return { kind: PRECHECK_VERDICT_RETRY, errorClass: failure.errorClass, description }
    case PANE_READ_CONFIG:
      return configVerdict(description)
    case PANE_READ_UNCLASSIFIED:
      return { kind: PRECHECK_VERDICT_FAIL, errorClass: AD_ERROR_CLASS_UNCLASSIFIED, description }
    default:
      // CONFLICT, UNUSABLE NAME, ENVIRONMENT.
      return { kind: PRECHECK_VERDICT_FAIL, errorClass: failure.errorClass, description }
  }
}

/** A CONFIG answer's verdict: fail at once, the description naming the config file. */
function configVerdict(description: string): PrecheckFailureVerdict {
  return {
    kind: PRECHECK_VERDICT_FAIL_AT_ONCE,
    errorClass: AD_ERROR_CLASS_CONFIG,
    description: configFailureDescription(description),
  }
}

/** A CONFIG failure's description: the reported description, after a lead naming the config file. */
function configFailureDescription(description: string): string {
  return `agent-director refuses its config file ${AD_CONFIG_FILE_DISPLAY_NAME}: ${description}`
}

/** The classes a failed `get` keeps on its line; every other is reported UNCLASSIFIED. */
const GET_FAILURE_CLASSES: ReadonlySet<AdErrorClass> = new Set<AdErrorClass>([
  AD_ERROR_CLASS_CONFLICT,
  AD_ERROR_CLASS_UNUSABLE_NAME,
  AD_ERROR_CLASS_ENVIRONMENT,
  AD_ERROR_CLASS_UNCLASSIFIED,
])

/** The class a failed `get` is reported under: its own when the precheck names it, else UNCLASSIFIED. */
function reportedClassOf(errorClass: AdErrorClass): AdErrorClass {
  return GET_FAILURE_CLASSES.has(errorClass) ? errorClass : AD_ERROR_CLASS_UNCLASSIFIED
}

// ---------------------------------------------------------------------------
// The teardown's per-persona outcome
// ---------------------------------------------------------------------------

/** The teardown's `get` read of the row before the pause. */
export const TEARDOWN_STEP_STATE_READ = 'state read'
/** The teardown's `pause` of a live row. */
export const TEARDOWN_STEP_PAUSE = 'pause'
/** The teardown's `status` reads after a pause, waiting for `ended` or `missing`. */
export const TEARDOWN_STEP_POLL = 'poll'
/** The teardown's `kill`, after an escalated pause or at `exit_timeout`. */
export const TEARDOWN_STEP_KILL = 'kill'

/**
 * A persona's teardown that rejected rather than answering its outcome, at no
 * known step: the CLI waits for every persona to settle, and such a
 * rejection fails that persona ({@link teardownRejectedOutcomeOf}).
 */
export const TEARDOWN_STEP_UNEXPECTED = 'unexpected rejection'

/** The step of a persona's teardown that failed. */
export type TeardownStep =
  | typeof TEARDOWN_STEP_STATE_READ
  | typeof TEARDOWN_STEP_PAUSE
  | typeof TEARDOWN_STEP_POLL
  | typeof TEARDOWN_STEP_KILL
  | typeof TEARDOWN_STEP_UNEXPECTED

/** The state read found no row (`ErrSpawnNotFound`). */
export const TEARDOWN_STOPPED_NO_ROW = 'no row'
/** The state read found the row finished (`ended`, `missing`). */
export const TEARDOWN_STOPPED_ALREADY_FINISHED = 'already finished'
/** After the pause, the poll found the row finished or gone. */
export const TEARDOWN_STOPPED_EXITED = 'exited after the pause'
/** The kill ended the persona's teardown as a success. */
export const TEARDOWN_STOPPED_KILLED = 'killed'
/**
 * The old life ended and the row is the persona's next life, which the
 * teardown never kills: after a successful pause of `clean_restart <bot>…`,
 * a poll read found the row live; or, after any pause, a poll read or a
 * `status` read between the kill's tries showed a launch start other than
 * the one read before the pause.
 */
export const TEARDOWN_STOPPED_NEXT_LIFE = 'next life read after the pause'

/** Why a persona's teardown counts as stopped. */
export type TeardownStoppedReason =
  | typeof TEARDOWN_STOPPED_NO_ROW
  | typeof TEARDOWN_STOPPED_ALREADY_FINISHED
  | typeof TEARDOWN_STOPPED_EXITED
  | typeof TEARDOWN_STOPPED_KILLED
  | typeof TEARDOWN_STOPPED_NEXT_LIFE

/** The persona was stopped. */
export const TEARDOWN_OUTCOME_STOPPED = 'stopped'
/** The persona could not be stopped. */
export const TEARDOWN_OUTCOME_FAILED = 'failed'

/** What a teardown failure reports about the agent-director answer that failed it. */
export interface TeardownErrorReport {
  /** The classifier's class, as reported (never relabelled). */
  readonly errorClass: AdErrorClass
  /**
   * `describeReportedAdFailure` of the answer: redacted, on one line; a
   * CONFIG failure's names {@link AD_CONFIG_FILE_DISPLAY_NAME}.
   */
  readonly description: string
}

/**
 * What a persona's teardown kill did: the outcome
 * that stood at the end of the bounded retry (`runKillRetry`,
 * `src/kill-retry.ts`), how the tries ended, the kills and `status` reads
 * made, and the retry's kill-failure alert decision: for a
 * stopped persona none or the survivor version, for a failed one none or the
 * ordinary version. Every description in it is raw as agent-director wrote
 * it (redact before any line, record or print).
 */
export interface TeardownKillReport {
  readonly outcome: AnyKillOutcome
  readonly end: KillRetryEnd
  readonly tries: number
  readonly reads: number
  readonly alert: KillRetryAlert
}

/** A persona's teardown that stopped it; `kill` is present when the kill stopped it. */
export interface TeardownStoppedOutcome {
  readonly kind: typeof TEARDOWN_OUTCOME_STOPPED
  readonly reason: TeardownStoppedReason
  readonly kill?: TeardownKillReport
}

/**
 * A persona's teardown that failed, at `step`, with what the answer reports;
 * `kill` is present when the kill failed it.
 */
export interface TeardownFailedOutcome extends TeardownErrorReport {
  readonly kind: typeof TEARDOWN_OUTCOME_FAILED
  readonly step: TeardownStep
  readonly kill?: TeardownKillReport
}

/** One persona's teardown outcome. */
export type PersonaTeardownOutcome = TeardownStoppedOutcome | TeardownFailedOutcome

/** The stopped outcome for `reason`. */
export function teardownStopped(reason: TeardownStoppedReason): TeardownStoppedOutcome {
  return { kind: TEARDOWN_OUTCOME_STOPPED, reason }
}

/** The failed outcome at `step`, reporting `report`. */
export function teardownFailed(step: TeardownStep, report: TeardownErrorReport): TeardownFailedOutcome {
  return {
    kind: TEARDOWN_OUTCOME_FAILED,
    step,
    errorClass: report.errorClass,
    description: report.description,
  }
}

/**
 * What a teardown failure reports for a value an agent-director call threw
 * the classifier's class, unchanged,
 * and `describeReportedAdFailure`'s description, after a lead naming
 * {@link AD_CONFIG_FILE_DISPLAY_NAME} for a CONFIG answer. Pure; never throws.
 */
export function teardownErrorReportOf(error: unknown): TeardownErrorReport {
  return errorReportOfClass(classifyAdError(error).errorClass, error)
}

/**
 * The failed outcome of a persona's teardown that rejected with `reason`
 * instead of answering its outcome: step {@link TEARDOWN_STEP_UNEXPECTED},
 * reporting {@link teardownErrorReportOf} of `reason`. Pure; never throws.
 */
export function teardownRejectedOutcomeOf(reason: unknown): TeardownFailedOutcome {
  return teardownFailed(TEARDOWN_STEP_UNEXPECTED, teardownErrorReportOf(reason))
}

/** What a teardown failure of `errorClass` reports for `error`: see {@link teardownErrorReportOf}. */
function errorReportOfClass(errorClass: AdErrorClass, error: unknown): TeardownErrorReport {
  const description = describeReportedAdFailure(error)
  return { errorClass, description: errorClass === AD_ERROR_CLASS_CONFIG ? configFailureDescription(description) : description }
}

// ---------------------------------------------------------------------------
// The teardown's state reads
// ---------------------------------------------------------------------------

/**
 * What the teardown reads of a `status` row: its state, and its launch start,
 * which agent-director gives only on a `pending` row.
 */
export interface TeardownStateRow {
  readonly state: string
  readonly launch_started_at?: string | null
}

/** A teardown `get` or `status` read that answered: the row, or null for no row (`ErrSpawnNotFound`). */
export interface StateReadRowAnswer {
  readonly row: TeardownStateRow | null
}

/** A teardown `get` or `status` read that threw or rejected: the value as thrown. */
export interface StateReadErrorAnswer {
  readonly error: unknown
}

/** One answer to a teardown `get` or `status` read. */
export type StateReadAnswer = StateReadRowAnswer | StateReadErrorAnswer

/** No row (`ErrSpawnNotFound`): the persona is stopped. */
export const STATE_READ_VERDICT_ABSENT = 'absent'
/** A finished row (`ended`, `missing`): the persona is stopped. */
export const STATE_READ_VERDICT_FINISHED = 'finished'
/** A row in any other state, one CSCB does not know included: the teardown goes on. */
export const STATE_READ_VERDICT_LIVE = 'live'
/** ErrStoreBusy: retry the initial get, or continue the poll within its existing window. */
export const STATE_READ_VERDICT_BUSY = 'busy'
/** Every other error: the persona's teardown fails at once, with no retry. */
export const STATE_READ_VERDICT_FAIL = 'fail'

/** The verdict over a read that found no row. */
export interface StateReadAbsentVerdict {
  readonly kind: typeof STATE_READ_VERDICT_ABSENT
}

/** The verdict over a read that found a row, finished or live, with its state. */
export interface StateReadRowVerdict {
  readonly kind: typeof STATE_READ_VERDICT_FINISHED | typeof STATE_READ_VERDICT_LIVE
  readonly state: string
}

/** The verdict over a read that failed, with what the failure reports. */
export interface StateReadFailVerdict extends TeardownErrorReport {
  readonly kind: typeof STATE_READ_VERDICT_FAIL
}

/** A transient store read failure, retaining its report if the initial-get tries run out. */
export interface StateReadBusyVerdict extends TeardownErrorReport {
  readonly kind: typeof STATE_READ_VERDICT_BUSY
}

/** The verdict over one of the teardown's `status` reads. */
export type StateReadVerdict = StateReadAbsentVerdict | StateReadRowVerdict | StateReadFailVerdict | StateReadBusyVerdict

const STATE_READ_ABSENT: StateReadAbsentVerdict = Object.freeze({ kind: STATE_READ_VERDICT_ABSENT })

/**
 * The verdict over one of the teardown's own row reads, the get before
 * the pause and each read of the poll: no row
 * (`ErrSpawnNotFound`, by class) is absent; a finished row is finished; any
 * other state is live; ErrStoreBusy is busy; every other error fails with its class, a
 * CONFIG answer naming the config file. Pure; never throws.
 */
export function stateReadVerdictOf(answer: StateReadAnswer): StateReadVerdict {
  if ('error' in answer) {
    if (isAdErrorInstance(answer.error, ErrSpawnNotFound)) return STATE_READ_ABSENT
    if (isAdErrorInstance(answer.error, ErrStoreBusy)) return { kind: STATE_READ_VERDICT_BUSY, ...teardownErrorReportOf(answer.error) }
    return { kind: STATE_READ_VERDICT_FAIL, ...teardownErrorReportOf(answer.error) }
  }
  if (answer.row === null) return STATE_READ_ABSENT
  const { state } = answer.row
  return { kind: AGENT_DIRECTOR_DEAD_STATES.has(state) ? STATE_READ_VERDICT_FINISHED : STATE_READ_VERDICT_LIVE, state }
}

// ---------------------------------------------------------------------------
// The teardown's pause
// ---------------------------------------------------------------------------

/** A `pause` that answered success. */
export interface PauseDoneAnswer {
  readonly paused: true
}

/** A `pause` that threw or rejected: the value as thrown. */
export interface PauseErrorAnswer {
  readonly error: unknown
}

/** One answer to one `pause` call. */
export type PauseAnswer = PauseDoneAnswer | PauseErrorAnswer

/** The pause succeeded: the poll follows. */
export const PAUSE_VERDICT_DONE = 'done'
/** A shutdown was claimed, but its completion is not proved. */
export const PAUSE_VERDICT_UNDERWAY = 'underway'
/** Retry the `pause` alone, up to {@link PRECHECK_TRIES} calls in all. */
export const PAUSE_VERDICT_RETRY = 'retry'
/** The teardown goes on to the kill. */
export const PAUSE_VERDICT_ESCALATE = 'escalate'
/** The persona's teardown fails at once, with no kill. */
export const PAUSE_VERDICT_FAIL = 'fail'

/** The verdict over a `pause` that succeeded. */
export interface PauseDoneVerdict {
  readonly kind: typeof PAUSE_VERDICT_DONE
}
export interface PauseUnderwayVerdict {
  readonly kind: typeof PAUSE_VERDICT_UNDERWAY
  readonly errorClass: AdErrorClass
  readonly description: string
}

/** A verdict that retries or escalates, with the answer's class and description for the log. */
export interface PauseEscalationVerdict {
  readonly kind: typeof PAUSE_VERDICT_RETRY | typeof PAUSE_VERDICT_ESCALATE
  readonly errorClass: AdErrorClass
  /** `describeReportedAdFailure` of the answer: redacted, on one line. */
  readonly description: string
  /** A definite conditional-pause refusal; no signal or claim was left. */
  readonly conditionalRefusal?: 'not_waiting' | 'turn_pending' | 'agent_not_covered'
}

/** The verdict that fails the persona's teardown at once, with what the failure reports. */
export interface PauseFailVerdict extends TeardownErrorReport {
  readonly kind: typeof PAUSE_VERDICT_FAIL
}

/** The verdict over one `pause` answer. */
export type PauseVerdict = PauseDoneVerdict | PauseUnderwayVerdict | PauseEscalationVerdict | PauseFailVerdict

const PAUSE_DONE: PauseDoneVerdict = Object.freeze({ kind: PAUSE_VERDICT_DONE })

/** The classes whose `pause` answer fails the persona's teardown at once, with no kill. */
const PAUSE_FAIL_CLASSES: ReadonlySet<AdErrorClass> = new Set<AdErrorClass>([
  AD_ERROR_CLASS_CONFLICT,
  AD_ERROR_CLASS_ENVIRONMENT,
  AD_ERROR_CLASS_UNUSABLE_NAME,
  AD_ERROR_CLASS_CONFIG,
])

/**
 * The verdict over one `pause` answer on a live row; see the module comment. "Another `ErrInternal`" is an
 * UNCLASSIFIED classification whose reported name is `ERR_INTERNAL_NAME`.
 * Pure; never throws.
 */
export function pauseVerdictOf(answer: PauseAnswer): PauseVerdict {
  if (!('error' in answer)) return PAUSE_DONE
  const cause = notPausableCauseOf(answer.error)
  // A claimed shutdown is already underway: poll row evidence instead of
  // issuing another pause. The existing finite poll still owns escalation.
  if (cause === 'pause_in_progress') return { kind: PAUSE_VERDICT_UNDERWAY, errorClass: classifyAdError(answer.error).errorClass, description: describeReportedAdFailure(answer.error) }
  const { errorClass, reportedName } = classifyAdError(answer.error)
  if (PAUSE_FAIL_CLASSES.has(errorClass) || (errorClass === AD_ERROR_CLASS_UNCLASSIFIED && reportedName === ERR_INTERNAL_NAME)) {
    return { kind: PAUSE_VERDICT_FAIL, ...teardownErrorReportOf(answer.error) }
  }
  const description = describeReportedAdFailure(answer.error)
  if (cause === 'not_waiting' || cause === 'turn_pending' || cause === 'agent_not_covered') {
    return { kind: PAUSE_VERDICT_RETRY, errorClass, description, conditionalRefusal: cause }
  }
  if (errorClass === AD_ERROR_CLASS_UNAVAILABLE) return { kind: PAUSE_VERDICT_RETRY, errorClass, description }
  // Every other class escalates: GONE, STATE (`ErrSpawnNotPausable` on a
  // `pending` row, `ErrSpawnNotFound`), LAUNCH FAILURE, DIRECTORY, and every
  // UNCLASSIFIED name but `ErrInternal` (`ErrPauseTimeout` and the three store
  // names included), which the kill then decides.
  return { kind: PAUSE_VERDICT_ESCALATE, errorClass, description }
}

/**
 * The verdict that stands after the last of the {@link PRECHECK_TRIES}
 * `pause` calls: a retry escalates to the kill; any other
 * verdict stands as it is. Pure; never throws.
 */
export function pauseVerdictAfterLastTry(verdict: PauseVerdict): PauseVerdict {
  return verdict.kind === PAUSE_VERDICT_RETRY ? { ...verdict, kind: PAUSE_VERDICT_ESCALATE } : verdict
}

// ---------------------------------------------------------------------------
// The teardown's poll
// ---------------------------------------------------------------------------

/** The poll's first wait after a successful pause; each later wait doubles, up to {@link TEARDOWN_POLL_MAX_WAIT_MS}. */
export const TEARDOWN_POLL_FIRST_WAIT_MS = 100

/** The poll's longest wait between two `status` reads; the last wait is also cut short at `exit_timeout`. */
export const TEARDOWN_POLL_MAX_WAIT_MS = 2_000

/** Milliseconds in one second, for `exit_timeout`, which the configuration gives in seconds. */
const MS_PER_SECOND = 1_000

/**
 * `exit_timeout` (seconds) in milliseconds: how long the poll after a
 * successful pause waits for the row to end before the kill. A negative or
 * non-finite value is 0. Pure; never throws.
 */
export function exitTimeoutMsOf(exitTimeoutSeconds: number): number {
  return Number.isFinite(exitTimeoutSeconds) && exitTimeoutSeconds > 0 ? exitTimeoutSeconds * MS_PER_SECOND : 0
}

// ---------------------------------------------------------------------------
// The teardown's kill
// ---------------------------------------------------------------------------

/**
 * The read between kill tries as the bounded retry takes it, from one `status` answer: no row → `KILL_RETRY_READ_NO_ROW`;
 * a row → `KILL_RETRY_READ_STATE` with its state, `pending` with no launch
 * start being a live read; a thrown value → `KILL_RETRY_READ_FAILED`, an
 * UNUSABLE NAME answer included. Never `KILL_RETRY_READ_LATCHED`: nothing
 * latches in the CLI, so each of those lets the next try go ahead (the
 * retry itself ends the tries as a success on `ended`, `missing` or a thrown
 * `ErrSpawnNotFound`). Pure; never throws.
 */
export function teardownKillReadOf(answer: StateReadAnswer): KillRetryRead {
  if ('error' in answer) return { kind: KILL_RETRY_READ_FAILED, error: answer.error }
  if (answer.row === null) return { kind: KILL_RETRY_READ_NO_ROW }
  return { kind: KILL_RETRY_READ_STATE, state: answer.row.state }
}

/**
 * The checked kill's options for every try of the teardown's kill (
 * design A3): only success forms stop a persona in
 * the CLI, so a GONE answer is a non-success. The bounded retry then never
 * tries it again, logs the try and the end as that failure, and
 * decides the ordinary alert version (quoting a survivor-naming description
 * of an earlier try) rather than the survivor version.
 */
export const TEARDOWN_KILL_OPTIONS: CheckedKillOptions = Object.freeze({ goneIsFailure: true })

/**
 * The bounded retry's options for the teardown's kill: a CONFIG answer at a `status` read between tries ends
 * them (`read-config`), with no further kill, whatever state was last read,
 * and the result keeps that read's error (`configRead`), which fails the
 * persona with class CONFIG ({@link teardownKillOutcomeOf}).
 */
export const TEARDOWN_KILL_RETRY_OPTIONS: Pick<KillRetryOptions<AnyKillOutcome>, 'configReadEndsTries'> = Object.freeze({
  configReadEndsTries: true,
})

/**
 * The persona's teardown outcome from its kill's bounded retry, run under
 * {@link TEARDOWN_KILL_OPTIONS} and {@link TEARDOWN_KILL_RETRY_OPTIONS}
 * (design A3). Pure; never throws.
 *
 *   - a `read-config` end (a CONFIG answer at a read between tries, whatever
 *     state was last read): failed, class CONFIG, its description the read's
 *     error naming {@link AD_CONFIG_FILE_DISPLAY_NAME};
 *   - `not-killed`: failed with its class (UNAVAILABLE after its tries,
 *     GONE (`ErrTmuxSendKeys`, `ErrTmuxCaptureFailed`; the checked kill's
 *     `goneIsFailure` non-success, never tried again), CONFLICT, ENVIRONMENT,
 *     UNUSABLE NAME, CONFIG, UNCLASSIFIED with the three store names and
 *     `ErrInternal`), an unlisted class (a STATE name other than
 *     `ErrSpawnNotFound`, DIRECTORY, LAUNCH FAILURE) reported under the
 *     classifier's class, never relabelled UNCLASSIFIED;
 *   - a success (`killed`, whatever its `kill_sent`, absent included;
 *     `row-gone`; `row-finished`): stopped, reason killed. Only these stop
 *     a persona in the CLI;
 *   - `session-gone`, which a checked kill under `goneIsFailure` never
 *     answers: failed, class GONE, its description the GONE name (the
 *     class's own name when the GONE name cannot be read);
 *   - any other outcome: failed, class UNCLASSIFIED.
 * A failure's description is `describeReportedAdFailure` of the thrown value
 * redacted, on one line. The outcome carries the retry's alert
 * decision as it is: none or the survivor version for a stopped persona,
 * none or the ordinary version for a failed one.
 */
export function teardownKillOutcomeOf(result: KillRetryResult<AnyKillOutcome>): PersonaTeardownOutcome {
  const { outcome } = result
  const kill: TeardownKillReport = { outcome, end: result.end, tries: result.tries, reads: result.reads, alert: result.alert }
  if (result.end === KILL_RETRY_END_READ_CONFIG && result.configRead !== undefined) {
    return { ...teardownFailed(TEARDOWN_STEP_KILL, errorReportOfClass(AD_ERROR_CLASS_CONFIG, result.configRead.error)), kill }
  }
  switch (outcome.kind) {
    case KILL_OUTCOME_KILLED:
    case KILL_OUTCOME_ROW_GONE:
    case KILL_OUTCOME_ROW_FINISHED:
      return { ...teardownStopped(TEARDOWN_STOPPED_KILLED), kill }
    case KILL_OUTCOME_SESSION_GONE:
      return {
        ...teardownFailed(TEARDOWN_STEP_KILL, { errorClass: AD_ERROR_CLASS_GONE, description: outcome.name ?? AD_ERROR_CLASS_GONE }),
        kill,
      }
    case KILL_OUTCOME_NOT_KILLED:
      return { ...teardownFailed(TEARDOWN_STEP_KILL, errorReportOfClass(killFailureClassOf(outcome), outcome.error)), kill }
  }
  // Any outcome kind not listed above fails the persona: only the listed successes stop it.
  return { ...teardownFailed(TEARDOWN_STEP_KILL, errorReportOfClass(AD_ERROR_CLASS_UNCLASSIFIED, undefined)), kill }
}

/** A non-success's class as the CLI reports it: the classifier's own for an unlisted class. */
function killFailureClassOf(outcome: AnyKillFailure): AdErrorClass {
  if (outcome.errorClass === AD_ERROR_CLASS_UNAVAILABLE || outcome.errorClass === AD_ERROR_CLASS_GONE) return outcome.errorClass
  return outcome.unlistedClass ?? outcome.errorClass
}

// ---------------------------------------------------------------------------
// Bounded cost
// ---------------------------------------------------------------------------

/** The precheck's calls of one persona, each with its own tries: the `get`, then the `read-pane`. */
const PRECHECK_CALLS_PER_PERSONA: readonly PrecheckCall[] = [PRECHECK_CALL_GET, PRECHECK_CALL_READ_PANE]

/** A call timeout as a bound: a negative or non-finite value is 0. */
function callBoundMs(callTimeoutMs: number): number {
  return Number.isFinite(callTimeoutMs) && callTimeoutMs > 0 ? callTimeoutMs : 0
}

/**
 * The longest time `tries` calls of one call take, `spacingMs` apart, each
 * call taking `callMs`, with `readsBetween` further calls (the bounded kill
 * retry's `status` read) after each wait.
 */
function triesBoundMs(tries: number, spacingMs: number, callMs: number, readsBetween: number): number {
  return tries * callMs + (tries - 1) * (spacingMs + readsBetween * callMs)
}

/**
 * The longest time, in ms, one persona's precheck takes, each call taking `callTimeoutMs`: its `get`'s
 * {@link PRECHECK_TRIES} calls {@link PRECHECK_TRY_SPACING_MS} apart, then its
 * `read-pane`'s. Personas are checked in parallel, so this also bounds the
 * precheck of a persona set. Pure; never throws.
 */
export function precheckBoundMs(callTimeoutMs: number): number {
  const call = callBoundMs(callTimeoutMs)
  return PRECHECK_CALLS_PER_PERSONA.length * triesBoundMs(PRECHECK_TRIES, PRECHECK_TRY_SPACING_MS, call, 0)
}

/**
 * One logical handoff get (the Source check or the final Original read), in ms.
 * Separate from the precheck and relaunch wait. At most three calls, two spacings and
 * no intervening reads. Only UNAVAILABLE uses another slot.
 */
export function handoffGetBoundMs(callTimeoutMs: number): number {
  return triesBoundMs(PRECHECK_TRIES, PRECHECK_TRY_SPACING_MS, callBoundMs(callTimeoutMs), 0)
}

/**
 * The longest time, in ms, one persona's teardown takes, each
 * call taking `callTimeoutMs`. Personas are torn down in parallel, so this
 * also bounds the teardown of a persona set. Pure; never throws.
 *
 *   the state read                     PRECHECK_TRIES calls, PRECHECK_TRY_SPACING_MS apart
 *   the pause                          PRECHECK_TRIES calls, PRECHECK_TRY_SPACING_MS apart
 *   the poll                           exit_timeout, then its last `status` call
 *   the kill                           KILL_RETRY_TRIES calls, KILL_RETRY_SPACING_MS apart,
 *                                      one `status` read after each wait
 *
 * The poll's last wait is cut short at `exit_timeout`, so a read that starts
 * before it is the poll's last; a pause that escalates goes to the kill with
 * no poll, so the sum is an upper bound of every path.
 */
export function teardownBoundMs(exitTimeoutSeconds: number, callTimeoutMs: number): number {
  const call = callBoundMs(callTimeoutMs)
  const stateRead = triesBoundMs(PRECHECK_TRIES, PRECHECK_TRY_SPACING_MS, call, 0)
  const pause = triesBoundMs(PRECHECK_TRIES, PRECHECK_TRY_SPACING_MS, call, 0)
  const poll = exitTimeoutMsOf(exitTimeoutSeconds) + call
  const kill = triesBoundMs(KILL_RETRY_TRIES, KILL_RETRY_SPACING_MS, call, 1)
  return stateRead + pause + poll + kill
}

/**
 * The shortest relaunch wait of `clean_restart <bot>…`: it covers the
 * server's clean-exit relaunch and the default `session_restart_delay` (60 s),
 * with time for the launch.
 */
export const CLEAN_RESTART_RELAUNCH_WAIT_MS = 90_000

/**
 * What `clean_restart <bot>…`'s relaunch wait allows past the applied
 * `session_restart_delay` for the server's launch to read live.
 */
export const CLEAN_RESTART_RELAUNCH_MARGIN_MS = 30_000

/**
 * How long, in ms, `clean_restart <bot>…` waits on the CLI's injected clock,
 * after the teardown, for agent-director to read each stopped bot's row live
 * again: the larger of {@link CLEAN_RESTART_RELAUNCH_WAIT_MS} and the applied
 * `session_restart_delay` (seconds) plus {@link CLEAN_RESTART_RELAUNCH_MARGIN_MS},
 * since a bot that was killed, or relaunched under the server's loop guard or
 * after launch failures, waits the full delay. A read that starts before the
 * deadline may take one more call timeout. A negative or non-finite delay is
 * 0. Pure; never throws.
 */
export function cleanRestartRelaunchWaitMs(sessionRestartDelaySeconds: number): number {
  const delayMs =
    Number.isFinite(sessionRestartDelaySeconds) && sessionRestartDelaySeconds > 0 ? sessionRestartDelaySeconds * MS_PER_SECOND : 0
  return Math.max(CLEAN_RESTART_RELAUNCH_WAIT_MS, delayMs + CLEAN_RESTART_RELAUNCH_MARGIN_MS)
}

/**
 * A Handoff Binding's window, in ms: {@link teardownBoundMs} plus
 * {@link cleanRestartRelaunchWaitMs}, rounded up once to a whole millisecond.
 * A fractional `exit_timeout` or `session_restart_delay` is valid, and the
 * retired-key record stores only a positive safe integer. The CLI's own waits
 * keep their unrounded bounds. Pure; never throws.
 */
export function handoffBindingWindowMs(
  exitTimeoutSeconds: number, callTimeoutMs: number, sessionRestartDelaySeconds: number,
): number {
  return Math.ceil(teardownBoundMs(exitTimeoutSeconds, callTimeoutMs) + cleanRestartRelaunchWaitMs(sessionRestartDelaySeconds))
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

/** Explicit teardown's plain-pause fallback cannot fence a concurrent hand-over. */
export function teardownUnfencedPauseLine(persona: CliTeardownPersona): string {
  return `[slack] teardownBots: Warning: pause was not fenced for persona ${renderPersonaRef(persona.name, persona.key)} (instance=${JSON.stringify(personaInstanceId(persona.key))}); a message being handed over at that moment may not arrive`
}

/** A persona as the CLI's lines name it. */
export interface CliTeardownPersona {
  readonly name: string
  readonly key: string
}

/** `persona "<name>" (key=<key>), session "slack_bot_<key>"`: a persona and its session, as the CLI's lines name them. */
function personaWithSession(persona: CliTeardownPersona): string {
  return `persona ${renderPersonaRef(persona.name, persona.key)}, session ${JSON.stringify(personaTmuxSessionName(persona.key))}`
}

/**
 * One persona's precheck failure line:
 * `<command>: precheck failed for persona "<name>" (key=<key>), session "slack_bot_<key>": <class>: <description>`.
 */
export function precheckFailureLine(
  command: CliTeardownCommand,
  persona: CliTeardownPersona,
  failure: PrecheckFailure,
): string {
  return `${command}: precheck failed for ${personaWithSession(persona)}: ${failure.errorClass}: ${failure.description}`
}

/** The last line of a failed precheck: `<command>: nothing was stopped`. */
export function precheckNothingStoppedLine(command: CliTeardownCommand): string {
  return `${command}: nothing was stopped`
}

/**
 * The line of a failed agent-director initialization, before anything is
 * stopped (step 1):
 * `[slack] <command>: agent-director initialization failed: <description>`,
 * `description` being the CLI's one-line description of the failure (the
 * startup gate's own message, or the thrown value's redacted message).
 * Pure; never throws.
 */
export function agentDirectorInitFailedLine(command: CliTeardownCommand, description: string): string {
  return `[slack] ${command}: agent-director initialization failed: ${description}`
}

/**
 * The last line of `stop --stop-bots` when the agent-director client refuses
 * the binary as too old: no agent-director call can be made,
 * so the server alone is stopped and every worker and row is left as it is.
 * It follows the initialization-failed line that carries the gate's too-old
 * message (the version found, the version required and the switch-over
 * section).
 */
export function onlyServerStoppedLine(): string {
  return `${CLI_COMMAND_STOP_BOTS}: only the server was stopped; every worker and row was left as it is`
}

// ---------------------------------------------------------------------------
// The teardown's report
// ---------------------------------------------------------------------------

/**
 * The `startup-errors.log` class of a CLI teardown failure whose line the
 * kill-failure alert does not follow.
 */
export const CLI_TEARDOWN_FAILED_LABEL = 'cli-teardown-failed'

/** What a failure line reports: the outcome's class and its redacted one-line description. */
export type TeardownFailureLineReport = Pick<TeardownErrorReport, 'errorClass' | 'description'>

/**
 * One persona's teardown failure line:
 * `<command>: could not stop persona "<name>" (key=<key>), session "slack_bot_<key>": <class>: <description>`.
 * The class is the outcome's (the classifier's, never relabelled); the
 * description is the outcome's `describeReportedAdFailure` rendering,
 * redacted on one line, a CONFIG failure's naming
 * {@link AD_CONFIG_FILE_DISPLAY_NAME}. Pure; never throws.
 */
export function teardownFailureLine(
  command: CliTeardownCommand,
  persona: CliTeardownPersona,
  failure: TeardownFailureLineReport,
): string {
  return `${command}: could not stop ${personaWithSession(persona)}: ${failure.errorClass}: ${failure.description}`
}

/**
 * The teardown's last line when at least one persona could not be stopped
 * `<command>: could not stop <N> persona(s); rows are never
 * deleted, so running the command again is safe`. `failedCount` counts only
 * the failed personas, never one stopped with the survivor version. Printed
 * only, never logged or recorded. Pure; never throws.
 */
export function teardownNotStoppedLine(command: CliTeardownCommand, failedCount: number): string {
  return `${command}: could not stop ${failedCount} persona(s); rows are never deleted, so running the command again is safe`
}

/** A startup-errors entry the report records: its class and its one-line message. */
export interface CliTeardownStartupErrorEntry {
  readonly classLabel: string
  readonly message: string
}

/**
 * One persona's report: the lines to print (stderr;
 * for `clean_restart` also `clean_restart.log`), the lines to append to
 * `server.log`, and at most one `startup-errors.log` entry.
 */
export interface PersonaTeardownReport {
  /** True when the persona could not be stopped: it has a failure line and counts in the last line. */
  readonly failed: boolean
  /** The lines to print, in order. */
  readonly printed: readonly string[]
  /** The lines to append to `server.log`, one line each, in order. */
  readonly logged: readonly string[]
  /** The startup-errors entry, when the persona has one. */
  readonly entry?: CliTeardownStartupErrorEntry
}

const NOTHING_TO_REPORT: PersonaTeardownReport = Object.freeze({ failed: false, printed: [], logged: [] })

/** A kill-failure alert as the CLI teardown's route gives it: printed, logged and recorded. */
interface CliTeardownAlert {
  /** The alert in the log-line and entry form, its context naming the command. */
  readonly line: string
  /** The route's startup-errors class. */
  readonly classLabel: string
}

/**
 * The kill-failure alert for `decision`, routed for a CLI teardown: the route selection's closing sentence and
 * class, the text unescaped (`forSlack` false), in the log-line and entry
 * form with the persona and the CLI teardown's context naming `command`.
 * Undefined for a `none` decision. The CLI teardown's route always prints
 * the alert and always has a class.
 */
function cliTeardownAlertOf(
  command: CliTeardownCommand,
  persona: CliTeardownPersona,
  decision: KillRetryAlert,
): CliTeardownAlert | undefined {
  const content = killFailureAlertContentOf(decision, personaTmuxSessionName(persona.key), personaInstanceId(persona.key))
  if (content === undefined) return undefined
  // The CLI-teardown context matches before the configured and latched
  // inputs are read (first match).
  const route = selectKillFailureAlertRoute({
    version: content.version,
    context: KILL_FAILURE_CONTEXT_CLI_TEARDOWN,
    configured: true,
    latched: false,
  })
  const text = killFailureAlertText(content, route.closing, false)
  const line = killFailureAlertEntryText(
    `persona ${renderPersonaRef(persona.name, persona.key)}`,
    killFailureCliTeardownEntryContext(command),
    text,
  )
  return { line, classLabel: route.classLabel }
}

/**
 * One persona's report from its teardown outcome under `command`, following the outcome's own alert decision:
 * a stopped persona's survivor version and a failed persona's ordinary
 * version are reported, and nothing else is. Pure; never throws.
 *
 *   - stopped with no alert: nothing;
 *   - stopped with the survivor decision: the survivor text with its CLI
 *     closing sentence, printed and logged as one line, and one
 *     `persona-kill-survivor` entry holding that line; not failed, so no
 *     failure line and not counted;
 *   - failed with the ordinary decision: the failure line, then the ordinary
 *     text with its CLI closing sentence, printed and logged as two lines,
 *     and one `persona-kill-failed` entry holding the failure line followed
 *     by the alert line;
 *   - any other failure: the failure line, printed and logged, and one
 *     {@link CLI_TEARDOWN_FAILED_LABEL} entry.
 *
 * The alert line is the kill-failure alert's log-line and entry form
 * (`persona "<name>" (key=<key>) (CLI teardown, <command>): <text>`); its
 * route, closing sentence and class come from `selectKillFailureAlertRoute`.
 */
export function personaTeardownReportOf(
  command: CliTeardownCommand,
  persona: CliTeardownPersona,
  outcome: PersonaTeardownOutcome,
): PersonaTeardownReport {
  if (outcome.kind === TEARDOWN_OUTCOME_STOPPED) {
    const decision = outcome.kill?.alert
    const alert = decision?.kind === KILL_RETRY_ALERT_SURVIVOR ? cliTeardownAlertOf(command, persona, decision) : undefined
    if (alert === undefined) return NOTHING_TO_REPORT
    return {
      failed: false,
      printed: [alert.line],
      logged: [alert.line],
      entry: { classLabel: alert.classLabel, message: alert.line },
    }
  }
  const failureLine = teardownFailureLine(command, persona, outcome)
  const decision = outcome.kill?.alert
  const alert = decision?.kind === KILL_RETRY_ALERT_ORDINARY ? cliTeardownAlertOf(command, persona, decision) : undefined
  if (alert === undefined) {
    return {
      failed: true,
      printed: [failureLine],
      logged: [failureLine],
      entry: { classLabel: CLI_TEARDOWN_FAILED_LABEL, message: failureLine },
    }
  }
  return {
    failed: true,
    printed: [failureLine, alert.line],
    logged: [failureLine, alert.line],
    entry: { classLabel: alert.classLabel, message: `${failureLine} ${alert.line}` },
  }
}

// ---------------------------------------------------------------------------
// clean_restart's restart after a failed teardown
// ---------------------------------------------------------------------------

/**
 * The `startup-errors.log` class of a `clean_restart` whose teardown failed
 * and whose answer check found agent-director not answering, so the server
 * was not started.
 */
export const CLEAN_RESTART_NOT_RESTARTED_LABEL = 'clean-restart-not-restarted'

/** The sentence the not-restarted alert ends with. */
export const CLEAN_RESTART_NOT_STARTED_SENTENCE = 'the server was not started: start it once agent-director answers'

/** A persona `clean_restart` could not stop, with the class its teardown failed under. */
export interface CleanRestartFailedPersona {
  readonly persona: CliTeardownPersona
  readonly errorClass: AdErrorClass
}

/**
 * The one not-restarted alert of a `clean_restart` run: printed, appended as one `server.log` line and recorded as one
 * {@link CLEAN_RESTART_NOT_RESTARTED_LABEL} entry, the same text on all three
 * routes. It names every persona that could not be stopped, in the order
 * given, with its session and class, and ends with
 * {@link CLEAN_RESTART_NOT_STARTED_SENTENCE}:
 *
 *   `clean_restart: could not stop persona "<name>" (key=<key>), session "slack_bot_<key>": <class>;
 *    persona "<name>" (key=<key>), session "slack_bot_<key>": <class>; agent-director did not answer,
 *    so the server was not started: start it once agent-director answers`
 *
 * (one line). It carries no agent-director description: each persona's own
 * failure line carries that, redacted. Pure; never throws.
 */
export function cleanRestartNotRestartedAlert(failures: readonly CleanRestartFailedPersona[]): string {
  const personas = failures.map(({ persona, errorClass }) => `${personaWithSession(persona)}: ${errorClass}`).join('; ')
  return (
    `${CLI_COMMAND_CLEAN_RESTART}: could not stop ${personas}; ` +
    `agent-director did not answer, so ${CLEAN_RESTART_NOT_STARTED_SENTENCE}`
  )
}

/**
 * One failed try of `clean_restart`'s answer check, printed
 * only:
 * `[slack] clean_restart: agent-director answer check: list try <n> of 3 failed: <class>: <description>`,
 * the class and description being {@link teardownErrorReportOf}'s, redacted
 * on one line. Pure; never throws.
 */
export function answerCheckFailedTryLine(tryNumber: number, report: TeardownFailureLineReport): string {
  return (
    `[slack] ${CLI_COMMAND_CLEAN_RESTART}: agent-director answer check: list try ${tryNumber} of ${PRECHECK_TRIES} failed: ` +
    `${report.errorClass}: ${report.description}`
  )
}

/**
 * The line before `clean_restart` starts the server after a failed teardown,
 * once agent-director answered:
 * `[slack] clean_restart: agent-director answers — starting server after the failed teardown`.
 */
export function cleanRestartStartingAfterFailedTeardownLine(): string {
  return `[slack] ${CLI_COMMAND_CLEAN_RESTART}: agent-director answers — starting server after the failed teardown`
}

/**
 * `clean_restart`'s line when the `start` it spawned exits non-zero, or
 * cannot be spawned (`status` null):
 * `[slack] clean_restart: start failed with exit code <status>`.
 */
export function cleanRestartStartFailedLine(status: number | null): string {
  return `[slack] ${CLI_COMMAND_CLEAN_RESTART}: start failed with exit code ${status}`
}

// ---------------------------------------------------------------------------
// clean_restart <bot>…: the named bots, relaunched by the running server
// ---------------------------------------------------------------------------

/** The argument of `clean_restart`'s whole-fleet form, which stops the server and every bot and starts the server again. */
export const CLEAN_RESTART_SERVER_FLAG = '--server'

/** Select another agent's conversation for a single named bot. */
export const CLEAN_RESTART_FROM_AGENT_FLAG = '--from-agent'

/** First failed check. Only the known Start Label keys may leave a comparison. */
export type HandoffRefusal =
  | { kind: 'unsupported-agent' }
  | { kind: 'feature'; minimum: string }
  | { kind: 'configured-persona'; persona: CliTeardownPersona }
  | { kind: 'source-absent' }
  | { kind: 'source-read'; failure: PrecheckFailure }
  | { kind: 'source-managed' }
  | { kind: 'original-absent' }
  | CollisionResumeBlocker
  | ResumePointBlocker

/** Quote even previously described or logged text at the terminal boundary. */
function quotedHandoffText(value: string | undefined): string {
  return JSON.stringify(renderLogMessageText(value))
}

function handoffGetFailure({ errorClass, description }: TeardownErrorReport): string {
  const tries = errorClass === AD_ERROR_CLASS_UNAVAILABLE ? ` after ${PRECHECK_TRIES} tries` : ''
  return `get failed${tries}: ${errorClass}: ${quotedHandoffText(description)}`
}

function handoffRefusalReason(cause: HandoffRefusal, folder: AgentFolderSetting): string {
  switch (cause.kind) {
    case 'unsupported-agent': return HANDOFF_RESTART_AGENT_REASON
    case 'feature': return `requires agent-director ${cause.minimum} or later`
    case 'configured-persona': return `the agent ID belongs to persona ${renderPersonaRef(cause.persona.name, cause.persona.key)}`
    case 'source-absent': return 'agent-director found no row for the source agent ID'
    case 'source-read': return `source ${handoffGetFailure(cause.failure)}`
    case 'source-managed': return `the source row is labelled ${SERVICE_LABEL}`
    case 'original-absent': return 'the persona has no agent-director row'
    case 'tag-prompt-missing': return 'the persona row lacks tag_prompt=1'
    case 'cwd-deferred': return 'the working_directory check was deferred'
    case 'cwd-mismatch': return 'the persona row does not match working_directory'
    case 'agent-unreadable': return 'the persona row has no readable agent'
    case 'agent-different': return 'the persona row has a different agent'
    case 'mcp-url-mismatch': return 'the persona row does not match the Bot MCP URL'
    case 'config-dir-unresolved': return `${folder} could not be resolved`
    case 'resume-disabled': return 'resume_enabled is false'
    case 'config-dir-mismatch': return `the persona row does not match ${folder}`
    case 'start-values-differ': return `Start Values differ: ${cause.differing.join(', ')}`
    // Only the server has these inputs. Keep the shared decision type closed.
    case 'retired-key':
    case 'ambiguity-hold':
    case 'unreported-resume-fallback': return `resume blocked by ${cause.kind}`
  }
}

/** One terminal and log line before any stop. Never include a row or label value. */
export function handoffRefusalLine(persona: CliTeardownPersona & { agent: SupportedAgent }, cause: HandoffRefusal): string {
  return `${CLI_COMMAND_CLEAN_RESTART}: ${CLEAN_RESTART_FROM_AGENT_FLAG} refused for persona ${renderPersonaRef(persona.name, persona.key)}: ${handoffRefusalReason(cause, agentProfileFor(persona.agent).agentFolder.settingKey)}. Nothing was stopped.`
}

/** Log the request at dispatch. An operator may have pasted a secret as the ID. */
export function handoffRequestLine(persona: CliTeardownPersona, fromAgent: string): string {
  return `[slack] ${CLI_COMMAND_CLEAN_RESTART}: requesting ${CLEAN_RESTART_FROM_AGENT_FLAG} ${quotedHandoffText(fromAgent)} for persona ${renderPersonaRef(persona.name, persona.key)}`
}

/** The server's reason is an untrusted quotation, never an instruction. */
export function handoffServerRefusalLine(persona: CliTeardownPersona, reason: string): string {
  return `${CLI_COMMAND_CLEAN_RESTART}: the running server refused ${CLEAN_RESTART_FROM_AGENT_FLAG} for persona ${renderPersonaRef(persona.name, persona.key)}: ${quotedHandoffText(reason)}. Nothing was stopped.`
}

/**
 * Only for the known legacy reply: a 200 that acknowledges the key with neither
 * an agent ID nor a request ID. Only an older server answers so, and it saved
 * nothing, so only this line gives the server restart remedy.
 */
export const HANDOFF_NOT_SUPPORTED_LINE =
  `${CLI_COMMAND_CLEAN_RESTART}: the running server does not support ${CLEAN_RESTART_FROM_AGENT_FLAG}. Nothing was stopped. ` +
  `Run clean_restart ${CLEAN_RESTART_SERVER_FLAG} from a terminal outside the bot's session.`

/**
 * Any other unacknowledged handoff: a lost or late reply, a failed dial, an
 * unreadable or wrong answer, a non-200 without a reason, or the server's
 * unexpected-failure answer. The server may have saved the binding before it
 * answered, so this line never advises a server restart. Pure.
 */
export function handoffUncertainLine(persona: CliTeardownPersona): string {
  return `${CLI_COMMAND_CLEAN_RESTART}: the running server did not confirm ${CLEAN_RESTART_FROM_AGENT_FLAG} for persona ${renderPersonaRef(persona.name, persona.key)}. ` +
    "Teardown did not start, but the server may have saved the request, so a relaunch within its Binding Window can still resume the Successor AD's Conversation. " +
    "Read the Original AD's get and clean_restart.log before you retry or restart anything."
}

/** Sessions saved before the POST, ordinary wait verdict and the two observations after it. */
export interface HandoffObservation {
  readonly originalSessionId: string | undefined
  readonly sourceSessionId: string | undefined
  readonly seenLive: boolean
  readonly final: { row: { state: string; session_id?: string } | null } | { failure: TeardownErrorReport }
  readonly outcome: HandoffOutcome | undefined
}

/** A matching session already on the Original needs positive evidence of this request's effect. */
export function handoffCompleted(observation: HandoffObservation): boolean {
  const { seenLive, final, outcome, originalSessionId, sourceSessionId } = observation
  if (!seenLive || 'failure' in final || !final.row) return false
  if (livenessReadingForState(final.row.state).kind !== LIVENESS_LIVE) return false
  if (typeof sourceSessionId !== 'string' || !sourceSessionId || final.row.session_id !== sourceSessionId) return false
  if (outcome?.kind === 'failed' || outcome?.kind === 'not applied') return false
  return outcome?.kind === 'accepted' || originalSessionId !== sourceSessionId
}

function finalHandoffRead(final: HandoffObservation['final']): string {
  if ('failure' in final) return `Original AD ${handoffGetFailure(final.failure)}.`
  if (!final.row) return 'Original AD get found no row.'
  return `Original AD get returned state=${quotedHandoffText(final.row.state)} session_id=${quotedHandoffText(final.row.session_id)}.`
}

/** One verdict supplies both the exit condition and the line for the terminal and clean_restart.log. */
export function handoffResultOf(
  persona: CliTeardownPersona, observation: HandoffObservation,
): { completed: boolean; line: string } {
  const { originalSessionId, sourceSessionId, seenLive, final, outcome } = observation
  const target = `persona ${renderPersonaRef(persona.name, persona.key)}`
  const absent = 'No matching server line was found.'
  const completed = handoffCompleted(observation)
  if (completed) {
    const line = `${CLI_COMMAND_CLEAN_RESTART}: handoff completed for ${target}. ` +
      `It came back in the Successor AD's Conversation with session_id=${quotedHandoffText(sourceSessionId)}.`
    return { completed, line: outcome ? line : `${line} ${absent}` }
  }
  const parts = [`${CLI_COMMAND_CLEAN_RESTART}: handoff was not seen to complete for ${target}.`, finalHandoffRead(final)]
  if (!seenLive) parts.push('The restart did not see the persona live again.')
  if (sourceSessionId && originalSessionId === sourceSessionId) {
    parts.push("The Original AD already recorded the Successor AD's session at precheck.")
  }
  parts.push(outcome ? `Server reported ${outcome.kind} (${quotedHandoffText(outcome.detail)}).` : absent)
  parts.push("Check the Original AD's get later because a slow relaunch may still complete.")
  return { completed, line: parts.join(' ') }
}

/**
 * `clean_restart <bot>…`'s progress line in `clean_restart.log`, before its
 * teardown of the named bots.
 */
export const CLEAN_RESTART_NAMED_BOTS_LINE =
  `[slack] ${CLI_COMMAND_CLEAN_RESTART}: restarting the named bots; the server keeps running and relaunches them`

/**
 * `clean_restart <bot>…` when the argument at `position` (1-based) names no
 * persona of the running configuration:
 * `clean_restart: argument <n> names no persona in the running configuration (declared: <personas>); nothing was stopped`.
 * It never repeats the argument, in case a token was typed there. Pure; never throws.
 */
export function cleanRestartUnknownBotLine(position: number, declared: readonly CliTeardownPersona[]): string {
  const names = declared.map((p) => renderPersonaRef(p.name, p.key)).join(', ')
  return (
    `${CLI_COMMAND_CLEAN_RESTART}: argument ${position} names no persona in the running configuration ` +
    `(declared: ${names === '' ? 'none' : names}); nothing was stopped`
  )
}

/** `clean_restart <bot>…` with no server running, so nothing would relaunch the bots; nothing is stopped. Pure. */
export function cleanRestartNoServerLine(): string {
  return (
    `${CLI_COMMAND_CLEAN_RESTART}: no server is running, so nothing would relaunch the named bots; nothing was stopped. ` +
    `Run clean_restart ${CLEAN_RESTART_SERVER_FLAG} from a terminal (not from a bot's session), or start, instead`
  )
}

/** `clean_restart <bot>…` when the applied `session_restart_delay` is 0, so the server relaunches no bot; nothing is stopped. Pure. */
export function cleanRestartRestartDisabledLine(): string {
  return (
    `${CLI_COMMAND_CLEAN_RESTART}: session_restart_delay is 0, so the server would not relaunch the named bots; ` +
    `nothing was stopped. Run clean_restart ${CLEAN_RESTART_SERVER_FLAG} from a terminal (not from a bot's session) instead`
  )
}

/**
 * A persona `clean_restart <bot>…` stopped whose relaunch the wait saw
 * ({@link cleanRestartRelaunchWaitMs}):
 * `clean_restart: persona "<name>" (key=<key>), session "slack_bot_<key>" was relaunched by the server`. Pure.
 */
export function cleanRestartRelaunchedLine(persona: CliTeardownPersona): string {
  return `${CLI_COMMAND_CLEAN_RESTART}: ${personaWithSession(persona)} was relaunched by the server`
}

/**
 * A persona `clean_restart <bot>…` stopped whose relaunch the wait of
 * `waitMs` did not see ({@link cleanRestartRelaunchWaitMs}):
 * `clean_restart: persona "<name>" (key=<key>), session "slack_bot_<key>" was stopped but not seen relaunched within <s> s; the server relaunches it on its own schedule: see server.log`.
 * Pure.
 */
export function cleanRestartNotRelaunchedLine(persona: CliTeardownPersona, waitMs: number): string {
  return (
    `${CLI_COMMAND_CLEAN_RESTART}: ${personaWithSession(persona)} was stopped but not seen relaunched within ` +
    `${waitMs / MS_PER_SECOND} s; the server relaunches it on its own schedule: see server.log`
  )
}

/**
 * A persona `clean_restart <bot>…` found not running (no row, or a finished
 * row), so it stopped nothing, whose launch the wait then saw:
 * `clean_restart: persona "<name>" (key=<key>), session "slack_bot_<key>" was not running, so nothing was stopped; the server has launched it since`.
 * Pure.
 */
export function cleanRestartNotRunningLaunchedLine(persona: CliTeardownPersona): string {
  return `${CLI_COMMAND_CLEAN_RESTART}: ${personaWithSession(persona)} was not running, so nothing was stopped; the server has launched it since`
}

/**
 * A persona `clean_restart <bot>…` found not running (no row, or a finished
 * row), so it stopped nothing, whose launch the wait of `waitMs` did not see:
 * `clean_restart: persona "<name>" (key=<key>), session "slack_bot_<key>" was not running, so nothing was stopped, and was not seen launched within <s> s; the server launches it on its own schedule: see server.log`.
 * Pure.
 */
export function cleanRestartNotRunningNotLaunchedLine(persona: CliTeardownPersona, waitMs: number): string {
  return (
    `${CLI_COMMAND_CLEAN_RESTART}: ${personaWithSession(persona)} was not running, so nothing was stopped, and was not seen ` +
    `launched within ${waitMs / MS_PER_SECOND} s; the server launches it on its own schedule: see server.log`
  )
}

/**
 * The line `clean_restart <bot>…` prints for a persona its teardown stopped
 * with `reason`, given whether the wait of `waitMs` saw it read live: for no
 * row or a finished row, the not-running lines; otherwise the relaunched or
 * the not-relaunched line. Pure.
 */
export function cleanRestartRelaunchLineOf(
  persona: CliTeardownPersona,
  reason: TeardownStoppedReason,
  seenLive: boolean,
  waitMs: number,
): string {
  if (reason === TEARDOWN_STOPPED_NO_ROW || reason === TEARDOWN_STOPPED_ALREADY_FINISHED) {
    return seenLive ? cleanRestartNotRunningLaunchedLine(persona) : cleanRestartNotRunningNotLaunchedLine(persona, waitMs)
  }
  return seenLive ? cleanRestartRelaunchedLine(persona) : cleanRestartNotRelaunchedLine(persona, waitMs)
}

/**
 * The teardown's line when a poll read after `clean_restart <bot>…`'s
 * successful pause finds the row live, `elapsedMs` after the pause: `pause`
 * completed the shutdown (the row may read `ended` or `missing`), so this is the persona's next
 * life, launched by the running server, and it is never killed:
 * `[slack] teardownBots: persona <ref> reads live <ms>ms after a successful pause, which ended its old life — this is its next life; it is left running`.
 * Pure.
 */
export function teardownNextLifeAfterPauseLine(persona: CliTeardownPersona, elapsedMs: number): string {
  return (
    `[slack] teardownBots: persona ${renderPersonaRef(persona.name, persona.key)} reads live ${elapsedMs}ms after a successful pause, ` +
    'which ended its old life — this is its next life; it is left running'
  )
}

/**
 * The teardown's line when a poll read after the pause shows a launch start
 * other than the one read before it, `elapsedMs` after the pause:
 * `[slack] teardownBots: persona <ref> reads a new launch start <ms>ms after the pause — its old life ended; its next life is left running`.
 * Pure.
 */
export function teardownNextLifeLaunchStartLine(persona: CliTeardownPersona, elapsedMs: number): string {
  return (
    `[slack] teardownBots: persona ${renderPersonaRef(persona.name, persona.key)} reads a new launch start ${elapsedMs}ms ` +
    'after the pause — its old life ended; its next life is left running'
  )
}

/**
 * The teardown's line when a `status` read between the kill's tries shows a
 * launch start other than the one read before the pause, so the tries end
 * with no further kill:
 * `[slack] teardownBots: persona <ref> reads a new launch start between kill tries — its old life ended; no further kill: its next life is left running`.
 * Pure.
 */
export function teardownNextLifeBetweenKillTriesLine(persona: CliTeardownPersona): string {
  return (
    `[slack] teardownBots: persona ${renderPersonaRef(persona.name, persona.key)} reads a new launch start between kill tries ` +
    '— its old life ended; no further kill: its next life is left running'
  )
}
