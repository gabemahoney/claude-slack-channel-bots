#!/usr/bin/env bun
/**
 * cli.ts — Command-line entry point for the Slack Channel Router.
 *
 * Subcommands:
 *   start          — Check that the configuration file exists, launch the
 *                    server in the background, and report an early startup
 *                    failure of the daemon.
 *   stop           — Send SIGTERM to a running server via its PID file.
 *                    `--stop-bots` first runs the precheck, then stops the
 *                    server and exits every configured persona's instance.
 *   clean_restart  — `clean_restart --server`: run the precheck, then stop
 *                    the server, exit every configured persona's instance
 *                    and start the server; after a failed teardown, start it
 *                    only once agent-director answers.
 *                    `clean_restart <bot> [<bot>…]`: run the precheck over
 *                    the named personas, then exit only their instances,
 *                    leaving the running server to relaunch them, and report
 *                    each relaunch. A single bot may take `--from-agent <agent id>`
 *                    or `--from-agent=<agent id>` to request a handoff. Its
 *                    own ID is an ordinary restart.
 *                    With no argument it prints its usage line
 *                    (`CLEAN_RESTART_USAGE`) and exits 2. It does not detect
 *                    where it runs: `--server` run from a bot, or a list
 *                    naming the calling bot, takes that bot down too.
 *   credentials    — `credentials <persona>`: write that persona's
 *                    credentials file from the operator's terminal, by
 *                    running the packaged `scripts/write-credentials.sh`
 * (part).
 *   clear-latch    — `clear-latch <persona>`: clear that persona's latch on
 *                    the running server, through one `POST /clear-latch` to
 * `127.0.0.1` at the port in `server.port`. For the operator only: nothing offers it to a
 * bot.
 *
 * `clear-latch` checks the PID file as `stop` does (`readServerPid`): an
 * absent, unreadable or stale PID file is "no server is running". It uses
 * `server.port` only when the PID it records is the running server's, and
 * never the configuration file or the last-applied record. It waits for the
 * answer at most CLEAR_LATCH_WAIT_MS on the injected clock: a wait that runs
 * out is the "did not confirm" line, since the clear may still run in the
 * persona's turn. It makes no agent-director call, loads no configuration,
 * writes and removes no file and never repeats its argument. Each outcome
 * prints one line to stderr (`CLEAR_LATCH_USAGE` and the `clearLatchCli*Line`
 * builders) and exits 2 (usage), 1 or 0.
 *
 * `start`, `stop` and `clean_restart` take their settings and persona set from
 * the configuration the server runs: the last-applied record
 * beside the configuration file (`resolveCliConfigPath`) when it exists,
 * otherwise the configuration file (`readAppliedPersonaConfig`).
 * `stop --stop-bots` and `clean_restart` read it before they initialize the
 * agent-director client (`initClient`, production `initProductionClient`),
 * which is built with its `agent_director_call_timeout_ms`, or the default
 * when `stop --stop-bots` cannot read it; `clean_restart`
 * stops on an unreadable configuration before building any client.
 *
 * Before either stops anything, `stop --stop-bots` and `clean_restart` run
 * the precheck: the client's initialization, then per persona
 * of that configuration (for `clean_restart <bot>…`, per named persona)
 * one `get` of its row and, for a live row, one
 * one-line `read-pane`, decided by `precheckVerdictOf` (`src/cli-teardown.ts`).
 * A handoff keeps that get's row for its checks and session comparison.
 * A failed precheck stops neither the server nor any persona: the command
 * prints its lines, ending `<command>: nothing was stopped`, and exits 1.
 * The precheck latches nothing and writes no file. After a passed precheck
 * the server is stopped, then every persona torn down; `clean_restart --server`
 * then starts the server, or, after a failed teardown, checks that
 * agent-director answers first (below). `clean_restart <bot>…` never stops
 * the server: every selected key must be acknowledged before teardown.
 * A handoff also needs the source ID echoed and a new request ID. This
 * authorizes teardown. The CLI checks completion after the relaunch wait.
 * `stop --stop-bots` with an unreadable
 * configuration has no per-persona step: it stops the server and skips the
 * teardown.
 *
 * A poll read after a persona's pause that shows its next life stops it:
 * its old life counts as stopped, and the next life is never killed. For
 * `clean_restart <bot>…`, whose server keeps running, that is any live read
 * after a successful pause (AD completed it; the finished row may read
 * `ended` or `missing`), and a successful pause is never followed by the kill; for the
 * other commands, a launch start (`parseLaunchStart`) other than the one read
 * before the pause. A `status` read between the kill's tries that shows such
 * a launch start ends the tries with no further kill, and the persona counts
 * as stopped.
 *
 * Personas are torn down in parallel, and once every persona has settled
 * each persona's report is written in configuration order (
 * `personaTeardownReportOf`, `src/cli-teardown.ts`): a persona that
 * could not be stopped gets its failure line, followed by the kill-failure
 * alert's ordinary version where its outcome's alert decision says so; a
 * persona stopped after a survivor-naming kill failure gets the alert's
 * survivor version instead and counts as stopped. Each line is printed
 * (stderr; for `clean_restart` through its fatal path, so it reaches the
 * terminal once and `clean_restart.log` once), appended to `server.log` in
 * the state directory (`appendServerLogLine`), and recorded in
 * `startup-errors.log` with no copy on the terminal
 * (`recordStartupErrorEntry`): `persona-kill-failed`, `cli-teardown-failed`
 * or `persona-kill-survivor`. Both writes are best effort and change no exit
 * status. When any persona failed, the command ends with the last line
 * (`teardownNotStoppedLine`), printed only, and exits 1. Nothing is posted
 * to Slack and nothing latches.
 *
 * After the teardown:
 *   - `stop --stop-bots` never starts the server: with a failed persona it
 *     exits 1 and the server stays stopped; otherwise it exits with the
 *     server stop's code;
 *   - `clean_restart --server` with every persona stopped (a persona stopped with the
 *     survivor version included) starts the server, with no answer check,
 *     and exits as `start` does;
 *   - `clean_restart --server` with a failed persona checks that agent-director
 *     answers: one `list` of `service=cscb` rows (`directorList`) succeeds
 *     within PRECHECK_TRIES calls PRECHECK_TRY_SPACING_MS apart on the
 *     injected clock, any error a failed try (`callWithCliTries`, the CLI's
 *     one source of those tries). If it answers, the server is started, a
 *     failed start printing its start-failed line; if not, the server is not
 * started and the not-restarted alert
 *     (`cleanRestartNotRestartedAlert`) is printed, appended to `server.log`
 *     and recorded as one `clean-restart-not-restarted` entry. The last line
 *     follows that outcome, and the exit is 1 either way. Rows are never
 *     deleted;
 *   - `clean_restart <bot>…` spawns no `start`: for each persona it stopped
 *     it reads the row (`status`) until agent-director reads its next life
 *     (for a killed bot, only after a finished or absent read, or with a new
 *     launch start), within `cleanRestartRelaunchWaitMs` of the applied
 *     `session_restart_delay` on the injected clock. An ordinary restart
 *     reports each stopped persona in configuration order. An acknowledged
 *     handoff instead gets the Original row once after the wait, then looks
 *     for the request in clean_restart.log and, only if unmatched, .1.
 *     It reports completion or lack of it even after a failed teardown.
 *     The failure summary still comes last. Exit 0 requires no refusal or
 *     failure, every bot seen live in time and any handoff completed.
 *     Teardown never kills a bot's next life. The command has no
 *     answer check and no not-restarted alert. Before building the client
 *     it exits 1 with nothing stopped when an argument names no persona,
 *     no server is running, or `session_restart_delay` is 0.
 *
 * `clean_restart`'s initialization runs the whole startup gate, CSCB's
 * Phase 1 floor included, and any failure of it stops nothing. `stop --stop-bots`'s initialization leaves the floor out, so the
 * command makes no version check of its own, and has three outcomes:
 *   - it passes on any binary the client accepts, one below CSCB's floor
 *     included, and the precheck and teardown run through that client;
 *   - the client refuses the binary as too old (the gate's refusal kind,
 *     never its label or message): no agent-director call can be made, so
 *     the server alone is stopped, with no precheck and no teardown; the
 *     command prints the initialization-failed line carrying the gate's
 *     too-old message, then `onlyServerStoppedLine`, and exits 1 whatever
 *     the server's stop returned, with the configuration read or not;
 *   - any other failure is a precheck failure: nothing is stopped, the
 *     initialization-failed line and `<command>: nothing was stopped` are
 *     printed, and the exit is 1.
 *
 * `credentials` reads the configuration file as it stands
 * (`loadPersonaConfig`), where a persona being added is declared before any
 * confirmation. The CLI never writes any reload file, and this process reads
 * no Slack token and no credentials file: the server reads
 * each persona's credentials file, and the credentials script, run as a child
 * on the operator's terminal, reads the tokens at its own no-echo prompts.
 *
 * SPDX-License-Identifier: MIT
 */

import { homedir } from 'node:os'
import { join, resolve } from 'path'
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync, unlinkSync } from 'fs'
import { spawn, spawnSync } from 'child_process'
import { childEnv, scrubProcessEnv } from './child-env.ts'
import { callWithAdTries } from './ad-call-tries.ts'
import { agentProfileFor } from './agent-profiles.ts'
import { dialNamedRestart, dialNamedRelaunch, NAMED_RESTART_WAIT_MS, NAMED_RESTART_CODEX_FALLBACK_LINE,
  namedRestartAcknowledged, namedRestartNotAcknowledgedLine, namedRelaunchNotAcknowledgedLine, parseHandoffAnswer } from './clean-restart-intent.ts'
import { HANDOFF_OUTCOME_LOG_FILE_NAME, parseHandoffOutcomeLine, type HandoffOutcome } from './handoff-outcome.ts'
import { isProcessRunning } from './pid.ts'
import { ABANDON_MESSAGE_COMMAND, ABANDON_MESSAGE_USAGE, ABANDON_MESSAGE_USAGE_ENTRY, ABANDON_MESSAGE_WAIT_MS,
  dialAbandonMessage, isAbandonTimestamp, abandonMessageNoServerLine, abandonMessageNotAnsweredLine,
  abandonMessageNotConfirmedLine, abandonMessageReport, abandonMessageFailedLine } from './abandon-message.ts'
import {
  CLEAR_LATCH_COMMAND,
  dialClearLatch,
  parseClearLatchAnswer,
  readServerPortRecord,
  removeServerPortRecord,
  serverPortFilePath,
  type ClearLatchDialAnswer,
} from './clear-latch.ts'
import {
  agentDirectorCallTimeoutMsOf,
  loadPersonaConfig,
  resolveServerStateDir,
  isSupportedPersona,
  isRefusedPersona,
  type ConfiguredPersona,
  type Persona,
  type PersonaConfig,
} from './config.ts'
import { resolveCliConfigPath, resolveCliStateDir } from './state-dir-migration.ts'
import { readAppliedPersonaConfig, reloadFilePaths } from './reload.ts'
import { appendLogLine, initLogging, type AppendLogLineResult } from './logging.ts'
import { recordStartupError } from './startup-errors.ts'
import { ErrSpawnNotFound } from './agent-director-errors.ts'
import { AD_ERROR_CLASS_UNAVAILABLE, isAdErrorInstance } from './ad-error-class.ts'
import { checkedKill, KILL_OUTCOME_ROW_FINISHED, KILL_OUTCOME_ROW_GONE, type PlainKillParams } from './checked-kill.ts'
import {
  KILL_RETRY_END_STOPPED,
  killRetrySeedOfState,
  runKillRetry,
  type KillRetryRead,
} from './kill-retry.ts'
import { describeThrownValue } from './persona-connection-errors.ts'
import { getClient } from './agent-director-client.ts'
import { meetsAdFeatureVersion } from './ad-version-gate.ts'
import { COVERED_RECONNECT_MIN_VERSION, RESUME_FROM_MIN_VERSION, isCoveredRow } from './covered-delivery.ts'
import { compareRowToPersona, findCollisionResumeBlocker, findResumePointBlocker } from './resume-blockers.ts'
import type { Client, GetResult, ListRow } from 'agent-director'
import { SERVICE_LABEL, personaInstanceId, personaKey, renderPersonaRef, resolvePersonaTarget } from './persona-identity.ts'
import { REFUSAL_KIND_CLIENT_TOO_OLD, runStartupGate } from './agent-director-startup.ts'
import type { StartupGateDeps, StartupGateOptions, StartupGateRefusalKind } from './agent-director-startup.ts'
import { PROBE_PANE_READ_LINES } from './pane-read.ts'
import { parseLaunchStart } from './pending-row.ts'
import {
  CLEAN_RESTART_FROM_AGENT_FLAG,
  CLEAN_RESTART_NAMED_BOTS_LINE,
  CLEAN_RESTART_NOT_RESTARTED_LABEL,
  CLEAN_RESTART_SERVER_FLAG,
  CLI_COMMAND_CLEAN_RESTART,
  CLI_COMMAND_STOP_BOTS,
  HANDOFF_NOT_SUPPORTED_LINE,
  PRECHECK_CALL_GET,
  PRECHECK_CALL_READ_PANE,
  PRECHECK_TRIES,
  PRECHECK_TRY_SPACING_MS,
  PRECHECK_VERDICT_PASS,
  PRECHECK_VERDICT_RETRY,
  PRECHECK_VERDICT_SKIP,
  PAUSE_VERDICT_DONE,
  PAUSE_VERDICT_UNDERWAY,
  PAUSE_VERDICT_FAIL,
  PAUSE_VERDICT_RETRY,
  STATE_READ_VERDICT_ABSENT,
  STATE_READ_VERDICT_FAIL,
  STATE_READ_VERDICT_FINISHED,
  STATE_READ_VERDICT_LIVE,
  STATE_READ_VERDICT_BUSY,
  TEARDOWN_OUTCOME_FAILED,
  TEARDOWN_OUTCOME_STOPPED,
  TEARDOWN_POLL_FIRST_WAIT_MS,
  TEARDOWN_POLL_MAX_WAIT_MS,
  TEARDOWN_STEP_PAUSE,
  TEARDOWN_STEP_POLL,
  TEARDOWN_STEP_STATE_READ,
  TEARDOWN_STOPPED_ALREADY_FINISHED,
  TEARDOWN_STOPPED_EXITED,
  TEARDOWN_STOPPED_KILLED,
  TEARDOWN_STOPPED_NEXT_LIFE,
  TEARDOWN_STOPPED_NO_ROW,
  TEARDOWN_KILL_OPTIONS,
  TEARDOWN_KILL_RETRY_OPTIONS,
  agentDirectorInitFailedLine,
  answerCheckFailedTryLine,
  cleanRestartNoServerLine,
  cleanRestartNotRestartedAlert,
  cleanRestartRelaunchLineOf,
  cleanRestartRelaunchWaitMs,
  cleanRestartRestartDisabledLine,
  cleanRestartStartFailedLine,
  cleanRestartStartingAfterFailedTeardownLine,
  cleanRestartUnknownBotLine,
  exitTimeoutMsOf,
  handoffRefusalLine,
  handoffRequestLine,
  handoffResultOf,
  handoffServerRefusalLine,
  handoffUncertainLine,
  onlyServerStoppedLine,
  pauseVerdictAfterLastTry,
  personaTeardownReportOf,
  pauseVerdictOf,
  precheckFailureLine,
  precheckNothingStoppedLine,
  precheckVerdictOf,
  stateReadVerdictOf,
  teardownErrorReportOf,
  teardownFailed,
  teardownKillOutcomeOf,
  teardownKillReadOf,
  teardownNextLifeAfterPauseLine,
  teardownNextLifeBetweenKillTriesLine,
  teardownNextLifeLaunchStartLine,
  teardownUnfencedPauseLine,
  teardownNotStoppedLine,
  teardownRejectedOutcomeOf,
  teardownStopped,
  type CleanRestartFailedPersona,
  type CliTeardownCommand,
  type CliTeardownPersona,
  type CliTeardownStartupErrorEntry,
  type HandoffRefusal,
  type PauseAnswer,
  type PauseVerdict,
  type PersonaTeardownOutcome,
  type PrecheckAnswer,
  type PrecheckFailure,
  type PrecheckRow,
  type PrecheckVerdict,
  type StateReadAnswer,
  type TeardownStateRow,
  type TeardownStoppedOutcome,
} from './cli-teardown.ts'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * How long `start` waits for the daemon it spawned to get past startup
 * long enough for the agent-director startup gate,
 * the configuration load and the template install that precede the PID file.
 */
export const DAEMON_STARTUP_WAIT_MS = 30_000

/** How often `start` checks the daemon while it waits. */
export const DAEMON_STARTUP_POLL_MS = 100

/** How often `stop` checks whether the server has exited, after SIGTERM and after SIGKILL. */
export const STOP_POLL_MS = 100

/** How long `stop` waits for the server to die after SIGKILL. */
export const STOP_KILL_WAIT_MS = 2000

/** Most `server.log` lines `start` repeats when the daemon exits during startup. */
export const DAEMON_FAILURE_LOG_LINES = 20

/**
 * The packaged credentials script `credentials` runs: shipped
 * in the npm package (package.json `files`) beside `src/`.
 */
export const CREDENTIALS_SCRIPT_PATH = resolve(import.meta.dir, '..', 'scripts', 'write-credentials.sh')

/** `credentials`' usage line, printed with exit 2 when it is not given exactly one persona. */
export const CREDENTIALS_USAGE = 'Usage: claude-slack-channel-bots credentials <persona name or key>'

/**
 * Invalid forms print this line to stderr and exit 2 before even the log
 * redirect. Only a single bot can take the handoff option.
 */
export const CLEAN_RESTART_USAGE =
  `Usage: claude-slack-channel-bots clean_restart ${CLEAN_RESTART_SERVER_FLAG}, ` +
  'claude-slack-channel-bots clean_restart <bot name or key> [<bot name or key>…], or ' +
  `claude-slack-channel-bots clean_restart <bot name or key> ${CLEAN_RESTART_FROM_AGENT_FLAG} <agent id>`

// ---------------------------------------------------------------------------
// The usage text
// ---------------------------------------------------------------------------

/** `clear-latch`'s entry in the usage text. */
export const CLEAR_LATCH_USAGE_ENTRY =
  `  ${CLEAR_LATCH_COMMAND}    <persona name or key>: clear a persona's latch ` +
  '(a session conflict, an unusable recorded name or a launch with no recorded start) on the running server'

/**
 * The usage text, one line per entry: printed to stderr, line by line, when
 * the entry point gets no subcommand or one it does not accept, before it
 * exits 1. It lists every subcommand the entry point accepts, `stop`'s one
 * flag, `clean_restart`'s forms and the warning that a restart can take the
 * calling bot down, and nothing else (no reload gesture is advertised).
 */
export const CLI_USAGE_LINES: readonly string[] = Object.freeze([
  `Usage: cli.ts <start|stop|clean_restart|credentials|${CLEAR_LATCH_COMMAND}|${ABANDON_MESSAGE_COMMAND}> [flags]`,
  '',
  '  start          Validate prerequisites and start the server in the background',
  '  stop           Send SIGTERM to a running server',
  '  clean_restart  <bot name or key> [<bot name or key>…]: restart only the named bots; the running server relaunches them',
  "  credentials    <persona name or key>: write that persona's credentials file from this terminal",
  CLEAR_LATCH_USAGE_ENTRY,
  ABANDON_MESSAGE_USAGE_ENTRY,
  '',
  'stop flags:',
  '  --stop-bots    Gracefully exit all managed bots before stopping the server',
  '',
  'clean_restart flags:',
  `  ${CLEAN_RESTART_SERVER_FLAG}       Instead of naming bots: exit all managed sessions, then stop and start the server`,
  `  ${CLEAN_RESTART_FROM_AGENT_FLAG} <agent id>  After exactly one bot name or key: request that agent's conversation on relaunch`,
  `  ${CLEAN_RESTART_FROM_AGENT_FLAG}=<agent id>  The same, for any ID, including one equal to a clean_restart flag`,
  '',
  `Warning: clean_restart ${CLEAN_RESTART_SERVER_FLAG} run from a bot, or clean_restart naming the calling bot, takes that bot down too`,
])

// ---------------------------------------------------------------------------
// clear-latch's lines and wait
// ---------------------------------------------------------------------------

/** `clear-latch`'s usage line, printed with exit 2 when it is not given exactly one non-empty argument. */
export const CLEAR_LATCH_USAGE = `Usage: claude-slack-channel-bots ${CLEAR_LATCH_COMMAND} <persona name or key>`

/**
 * How long `clear-latch` waits for the server's answer, on the CLI's injected
 * clock (`CliDeps.now`, `CliDeps.sleep`). A wait that runs out is the "did
 * not confirm" line, whose "30 s" is this value: the route answers once the
 * clear has run in the persona's lifecycle serializer turn, so a busy turn
 * can outlast the wait, and the clear it received still runs.
 */
export const CLEAR_LATCH_WAIT_MS = 30_000

/** No server is running: the PID file is absent, unreadable or stale, as `stop` reads it. Pure. */
export function clearLatchCliNoServerLine(): string {
  return `${CLEAR_LATCH_COMMAND}: no server is running`
}

/**
 * The server cannot be reached; `cause` is a `server.port` read's cause
 * (`SERVER_PORT_CAUSE_*`), a failed connection described by
 * `describeThrownValue`, or an unexpected answer's status
 * (`clearLatchStatusCause`). Pure.
 */
export function clearLatchCliNotAnsweredLine(cause: string): string {
  return `${CLEAR_LATCH_COMMAND}: the server did not answer: ${cause}`
}

/** The cause of an answer other than 200 or 404, or of a malformed 200: the status, never the body. Pure. */
export function clearLatchStatusCause(status: number): string {
  return `HTTP ${status}`
}

/** No answer within CLEAR_LATCH_WAIT_MS: the clear may still run. Pure. */
export function clearLatchCliNotConfirmedLine(): string {
  return (
    `${CLEAR_LATCH_COMMAND}: the server did not confirm within ${CLEAR_LATCH_WAIT_MS / 1000} s; ` +
    "the clear is queued and may still run. Check this persona's latch in the server log before trying again."
  )
}

/** No applied persona has the name or key; the argument is never repeated. Pure. */
export function clearLatchCliNoPersonaLine(): string {
  return `${CLEAR_LATCH_COMMAND}: no persona in the running configuration has that name or key`
}

/** The persona named `name` in the server's answer was latched and is cleared; its key is `personaKey(name)`. Pure. */
export function clearLatchCliClearedLine(name: string): string {
  return `${CLEAR_LATCH_COMMAND}: cleared the latch of persona ${renderPersonaRef(name, personaKey(name))}`
}

/** The persona named `name` in the server's answer was not latched; its key is `personaKey(name)`. Pure. */
export function clearLatchCliNotLatchedLine(name: string): string {
  return `${CLEAR_LATCH_COMMAND}: persona ${renderPersonaRef(name, personaKey(name))} was not latched; nothing changed`
}

// ---------------------------------------------------------------------------
// Daemon child
// ---------------------------------------------------------------------------

/** Options `start` spawns the daemon with (detached, no inherited stdio). */
export interface DaemonSpawnOptions {
  detached: true
  stdio: ['ignore', number, number]
  env: NodeJS.ProcessEnv
}

/** The part of a spawned daemon child that `start` uses. */
export interface DaemonChild {
  /** Undefined when the spawn failed (an `error` event follows). */
  readonly pid?: number
  unref(): void
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  once(event: 'error', listener: (err: Error) => void): unknown
}

// ---------------------------------------------------------------------------
// Injectable dependency interface
// ---------------------------------------------------------------------------

/**
 * The startup gate's options a caller of `initClient` may set: every `StartupGateOptions` field but the call timeout, which
 * `initClient` takes as its own argument.
 */
export type InitClientGateOptions = Omit<StartupGateOptions, 'callTimeoutMs'>

/**
 * Production projects the handoff fields from the same get as the precheck.
 * Ordinary stops and their lightweight adapters need only PrecheckRow.
 */
export type CliGetRow = PrecheckRow & Readonly<Partial<Pick<GetResult, 'agent' | 'cwd' | 'labels' | 'session_id'>>>

export interface CliDeps {
  /** Run a command and return its exit code (or null if spawn failed). */
  spawnSync: (cmd: string, args: string[], env: NodeJS.ProcessEnv) => { status: number | null }
  /** Spawn the detached server daemon (`start`'s parent path). */
  spawnDaemon: (cmd: string, args: string[], opts: DaemonSpawnOptions) => DaemonChild
  /** Open a file for appending (creating it) and return its descriptor: the daemon's `server.log`. */
  openLogAppend: (path: string) => number
  /** Close a descriptor `openLogAppend` returned. */
  closeFd: (fd: number) => void
  /**
   * Redirect console.error / console.log to a log file (`initLogging` in
   * production): the daemon child's `server.log`, clean_restart's
   * `clean_restart.log`. May throw; both callers treat a failure as non-fatal.
   */
  initLogging: (path: string) => void
  /**
   * File-only append for the final handoff lines. Without a writer, or on
   * a failed append, the CLI still reports to the terminal.
   */
  appendCleanRestartLine?: typeof appendLogLine
  /** Check whether a file path exists. */
  existsSync: (path: string) => boolean
  /** Read a file as UTF-8 text. */
  readFileSync: (path: string) => string
  /** Size of a file in bytes; 0 when it cannot be read. */
  fileSize: (path: string) => number
  /** A file's bytes from `offset` to the end, as UTF-8 text; '' when it cannot be read. */
  readFileFrom: (path: string, offset: number) => string
  /** Millisecond clock for startup, exit polls, teardown, relaunch and operator request deadlines. */
  now: () => number
  /** Wait on that clock, including tries for precheck, Source and final Original gets, pause, kill and answer check. */
  sleep: (ms: number) => Promise<void>
  /** Remove a file. */
  unlinkSync: (path: string) => void
  /** Check whether a PID corresponds to a running process. */
  isProcessRunning: (pid: number) => boolean
  /** Kill a process with the given signal. */
  kill: (pid: number, signal: string | number) => void
  /** The server's state directory (`resolveCliStateDir` in production). */
  resolveStateDir: () => string
  /** The configuration file the server loads (`resolveCliConfigPath` in production). */
  resolveConfigPath: () => string
  /** Launch the server. Resolves when server startup completes (or throws). */
  startServer: () => Promise<void>
  /** Exit the process. */
  exit: (code: number) => never
  /**
   * The configuration the server runs, for the configuration file at `path`
   * (`readAppliedPersonaConfig` in production): the last-applied
   * record beside it when one exists, otherwise the file itself. Throws the
   * start's wording on failure: a record that cannot be read or validated is
   * named with the deletion hint (never falling back to the file), and a
   * file error carries the loader's message, including its conversion error
   * for a pre-persona file. Never writes any reload file.
   */
  loadConfig: (path: string) => PersonaConfig
  /**
   * The configuration file at `path` as it stands, never the last-applied
   * record (`loadPersonaConfig` in production): `credentials` finds its
   * persona there, so a persona declared but not yet confirmed is found.
   * Throws the loader's error, which names the file and never echoes a
   * credential value. Reads no credentials file.
   */
  loadConfigFile: (path: string) => PersonaConfig
  /**
   * Run the packaged credentials script (`CREDENTIALS_SCRIPT_PATH`) with bash
   * for `credentialsFile`, on this process's terminal (stdio inherited), and
   * return its exit status: the script reads the tokens at its own no-echo
   * prompts, so they never pass through this process or any command line.
   * Returns 1 when the script is missing or bash cannot be run, after
   * printing why.
   */
  runCredentialsScript: (credentialsFile: string, env: NodeJS.ProcessEnv) => number
  /**
   * initialize the agent-director Client singleton before the precheck
   * and any per-persona teardown work (step 1). clean_restart /
   * `stop --stop-bots` run in a short-lived CLI process that never runs the
   * server startup gate, so getClient would throw (the root cause).
   * Production wires this to {@link initProductionClient}, the non-exiting
   * runStartupGate variant; on failure the caller exits loudly
   * (AD-unreachable is never a silent skip): clean_restart stops nothing,
   * and `stop --stop-bots` stops nothing unless the client refused the binary
   * as too old. Optional so tests that install a stub
   * singleton via setClientForTests can omit it — when absent, callers skip
   * init and use the already-installed stub.
   *
   * `callTimeoutMs` is the client's call timeout: the
   * configuration's `agent_director_call_timeout_ms` (its default when the
   * configuration omits it), or the default when `stop --stop-bots` could not
   * read the configuration. Both commands read the configuration before this.
   *
   * `gateOptions` are the startup gate's behaviour options.
   * Only `stop --stop-bots` passes any: the option that leaves CSCB's Phase 1
   * floor out, so it makes no version check of its own and any binary the
   * client accepts passes. Absent, the whole gate runs, as for clean_restart.
   */
  initClient?: (callTimeoutMs: number, gateOptions?: InitClientGateOptions) => Promise<void>
  /** Cached feature version only. An absent test adapter cannot admit a handoff. */
  directorClient?: () => Pick<Client, 'binaryVersion'>
  /**
   * One `get` of a persona or handoff source by instance ID. Keep cwd, labels
   * and session_id alongside state, coverage, liveness note and launch start
   * for the saved precheck and Source observations and the final Original
   * get after the relaunch wait. Returns null only for an absent row (ErrSpawnNotFound,
   * by class); every other error propagates for the caller to classify.
   * Latches, records and logs nothing.
   */
  directorGet: (instanceId: string) => Promise<CliGetRow | null>
  /**
   * The precheck's one-line read of a persona's live row: one `read-pane` of its instance ID (`cscb_<key>`) asking for
   * `nLines` trailing lines, answering the pane. Every error propagates,
   * ErrSpawnNotFound included, for the precheck to classify. Latches,
   * records and logs nothing.
   */
  directorReadPane: (instanceId: string, nLines: number) => Promise<void>
  /**
   * Query the agent-director state of a persona's instance, addressed by its
   * instance ID (`cscb_<key>`), answering its state and, on a `pending` row,
   * its launch start. Returns null only when the row is absent
   * (ErrSpawnNotFound, by class); every other error propagates for the
   * teardown to classify.
   */
  directorStatus: (instanceId: string) => Promise<TeardownStateRow | null>
  /**
   * Shut down a persona's instance (`cscb_<key>`) via client.pause,
   * conditionally by default; false requests a plain pause.
   * Every error propagates, ErrSpawnNotFound included, for the teardown to
   * classify.
   */
  directorPause: (instanceId: string, onlyIfWaiting?: boolean) => Promise<void>
  /**
   * One plain `kill` of a persona's instance (`cscb_<key>`) via client.kill,
   * with the instance ID alone: never `include_finished`. Answers the client's kill result as given, `kill_sent` true,
   * false or absent, and rejects with every error unchanged, ErrSpawnNotFound
   * included: the teardown's checked kill (`checkedKill`,
   * `src/checked-kill.ts`) is the one place that decides what the result or
   * the error means, a result with no `kill_sent` (a binary older than
   * Phase 1, reached only by `stop --stop-bots`) being a plain success
   *
   */
  directorKill: (instanceId: string) => Promise<unknown>
  /**
   * `clean_restart`'s answer check after a failed teardown:
   * one `list` filtered by the service label alone (`SERVICE_LABEL`,
   * `service=cscb`), answering the rows as given, finished rows included.
   * Every error propagates unchanged; the caller counts any of them as a
   * failed try. Latches, records and writes nothing.
   */
  directorList: () => Promise<readonly ListRow[]>
  /**
   * Append one line to `server.log` in the state directory, in the server
   * log's `[<ISO time>] <text>` form at `at` (ms since the epoch, from
   * `now`), through the shared rotation (`appendLogLine`, `src/logging.ts`,
   * in production on `resolveCliStateDir()`'s `server.log`). The CLI
   * writes it while the server is stopped. Answers whether
   * the line was written; best effort: a failure (answered or thrown) is
   * reported in one line and changes no exit status. Writes nothing else.
   */
  appendServerLogLine: (line: string, at: number) => AppendLogLineResult
  /**
   * Record one `startup-errors.log` entry of `classLabel` with `message` in
   * the state directory, with no copy on fd 2, since the CLI prints each
   * line itself (`recordStartupError` with `logDir` the resolved state
   * directory and `omitStderr`, in production).
   * Best effort: a throw is reported in one line and changes no exit status.
   * Writes nothing else: no reload file, no retired-key record.
   */
  recordStartupErrorEntry: (classLabel: string, message: string) => void
  /**
   * `clear-latch`'s one request: `POST /clear-latch` of
   * `{ "persona": <persona> }` to `127.0.0.1` at `port` (`dialClearLatch`,
   * `src/clear-latch.ts`, in production), answering the status and the body
   * text, or rejecting when the connection or the body read fails. It sets
   * no timeout of its own: the handler bounds the wait at CLEAR_LATCH_WAIT_MS
   * on `now` and `sleep`. Logs nothing.
   */
  dialClearLatch: (port: number, persona: string) => Promise<ClearLatchDialAnswer>
  /** One loopback notification per key. Only a checked handoff adds from_agent. */
  dialNamedRestart: (port: number, key: string, fromAgent?: string) => Promise<ClearLatchDialAnswer>
  dialNamedRelaunch: (port: number, key: string) => Promise<ClearLatchDialAnswer>
  dialAbandonMessage: (port: number, persona: string, ts: string) => Promise<ClearLatchDialAnswer>
}

// ---------------------------------------------------------------------------
// The PID file, read as `stop` reads it
// ---------------------------------------------------------------------------

/** The PID file does not exist. */
export const SERVER_PID_ABSENT = 'absent'
/** The PID file could not be read, or does not start with a number. */
export const SERVER_PID_UNREADABLE = 'unreadable'
/** The PID file names a process that is not running. */
export const SERVER_PID_STALE = 'stale'
/** The PID file names a running process: the server. */
export const SERVER_PID_RUNNING = 'running'

/**
 * What the PID file says about the server. An unreadable file's `error` is
 * what the read threw, or the invalid-PID error for text that is not a number.
 */
export type ServerPidRead =
  | { readonly kind: typeof SERVER_PID_ABSENT }
  | { readonly kind: typeof SERVER_PID_UNREADABLE; readonly error: unknown }
  | { readonly kind: typeof SERVER_PID_STALE; readonly pid: number }
  | { readonly kind: typeof SERVER_PID_RUNNING; readonly pid: number }

/** The calls the PID file's read makes, in `CliDeps`'s shape. */
export type ServerPidReadDeps = Pick<CliDeps, 'existsSync' | 'readFileSync' | 'isProcessRunning'>

/**
 * Read the PID file at `pidFile`: absent; unreadable (a failed read, or text
 * whose start is not a number); stale (its process is not running); or
 * running, with the PID. The one reading `stop` and `clear-latch` share
 * it only reads, and each caller decides what to print and
 * what to remove. A throw from `existsSync` or `isProcessRunning` propagates.
 */
export function readServerPid(pidFile: string, deps: ServerPidReadDeps): ServerPidRead {
  if (!deps.existsSync(pidFile)) return { kind: SERVER_PID_ABSENT }
  let pid: number
  try {
    const raw = deps.readFileSync(pidFile).trim()
    pid = parseInt(raw, 10)
    if (isNaN(pid)) throw new Error(`invalid PID: ${raw}`)
  } catch (error) {
    return { kind: SERVER_PID_UNREADABLE, error }
  }
  return deps.isProcessRunning(pid) ? { kind: SERVER_PID_RUNNING, pid } : { kind: SERVER_PID_STALE, pid }
}

// ---------------------------------------------------------------------------
// CSCB-authored failures
// ---------------------------------------------------------------------------

/**
 * The agent-director startup gate's failure, as the production `initClient`
 * throws it. Its message is the gate's own class label and message
 * (`runStartupGate`), which CSCB builds and which name versions, paths and the
 * fix, never a token, so a failure line prints it rather than only describing
 * the error: it is the operator's diagnosis. `refusalKind` is the gate
 * outcome's refusal kind (`client-too-old`, `below-phase1-floor`, `other`),
 * so a caller branches on which check refused, never on the class label or
 * the message text.
 */
export class StartupGateFailedError extends Error {
  constructor(
    readonly classLabel: string,
    detail: string,
    readonly refusalKind: StartupGateRefusalKind,
  ) {
    super(`agent-director startup gate failed (${classLabel}): ${detail}`)
    this.name = 'StartupGateFailedError'
  }
}

/**
 * The tail of a CLI failure line: the message of a failure CSCB authored
 * ({@link StartupGateFailedError}), else `describeThrownValue` of the thrown
 * value (its message only through `redactSlackLogText`).
 */
function describeCliFailure(err: unknown): string {
  if (err instanceof StartupGateFailedError) return err.message
  return describeThrownValue(err)
}

/**
 * True when `err` is the startup gate's failure for the client's own too-old
 * refusal: decided by its refusal kind alone, never by its
 * class label or its message.
 */
function isClientTooOldRefusal(err: unknown): boolean {
  return err instanceof StartupGateFailedError && err.refusalKind === REFUSAL_KIND_CLIENT_TOO_OLD
}

// ---------------------------------------------------------------------------
// Tries on the CLI's injected clock
// ---------------------------------------------------------------------------

/**
 * One agent-director call of the CLI, made again while its answer asks for
 * another try: at most PRECHECK_TRIES calls, normally PRECHECK_TRY_SPACING_MS apart,
 * each wait through `sleep` (the CLI's injected clock, `CliDeps.sleep`
 * ), and no wait after the last call. Answers the last answer;
 * the caller decides what an answer that still asks for another try means.
 * The one source of the CLI's "3 calls 2 s apart" tries: the precheck's
 * `get` and `read-pane` retry UNAVAILABLE or ErrStoreBusy; the teardown's own
 * initial get retries only ErrStoreBusy; each handoff `get` (Source and final
 * Original) retries only UNAVAILABLE. The teardown's `pause` also retries
 * definite conditional refusals; `clean_restart`'s answer
 * check retries its `list` on any error. `waitBeforeRetry` allows an immediate
 * next call after a definite no-action refusal. Never throws unless
 * `call` or `sleep` does.
 */
export async function callWithCliTries<A>(
  call: () => Promise<A>,
  retry: (answer: A) => boolean,
  sleep: (ms: number) => Promise<void>,
  waitBeforeRetry: (answer: A) => boolean = () => true,
): Promise<A> {
  return callWithAdTries(call, retry, sleep, waitBeforeRetry)
}

// ---------------------------------------------------------------------------
// Log reads for the daemon startup report (production deps)
// ---------------------------------------------------------------------------

function fileSize(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

function readFileFrom(path: string, offset: number): string {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return ''
  }
  try {
    const start = Math.max(0, offset)
    const length = Math.max(0, fstatSync(fd).size - start)
    const buf = Buffer.alloc(length)
    const read = readSync(fd, buf, 0, length, start)
    return buf.subarray(0, read).toString('utf-8')
  } catch {
    return ''
  } finally {
    closeSync(fd)
  }
}

// ---------------------------------------------------------------------------
// Session-leader detection
// ---------------------------------------------------------------------------

/**
 * True if this process is a session leader (its own session id equals its pid).
 * A daemon spawned with detached:true is a session leader; a process that merely
 * inherited a leaked _CLI_DAEMON_CHILD marker from its launcher is not.
 *
 * Bun lacks process.getsid, so read the session id (field 6) from
 * /proc/self/stat on Linux. The comm field (2) may contain spaces/parens, so
 * split on the LAST ") " to safely reach the space-delimited numeric fields.
 * If the platform has no /proc (non-Linux) the detection is unavailable; fail
 * open (treat as leader) so the marker is trusted as before on those platforms.
 */
function isSessionLeader(): boolean {
  try {
    const stat = readFileSync('/proc/self/stat', 'utf8')
    const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')
    // After comm: [0]=state [1]=ppid [2]=pgrp [3]=session
    const session = parseInt(fields[3] ?? '', 10)
    return Number.isNaN(session) ? true : session === process.pid
  } catch {
    return true
  }
}

// ---------------------------------------------------------------------------
// Factory — createCli
// ---------------------------------------------------------------------------

export interface CliHandlers {
  start: () => Promise<void>
  stop: (opts?: { stopBots?: boolean }) => Promise<void>
  /** Server, named bots or one named bot with `--from-agent`. */
  clean_restart: (args: readonly string[]) => Promise<void>
  /** `credentials <persona>`, given the arguments after the subcommand. */
  credentials: (args: readonly string[]) => Promise<void>
  /** `clear-latch <persona>`, given the arguments after the subcommand. */
  clearLatch: (args: readonly string[]) => Promise<void>
  abandonMessage: (args: readonly string[]) => Promise<void>
}

/** How `clear-latch`'s request ended: an answer, a failed dial, or no answer within CLEAR_LATCH_WAIT_MS. */
type ClearLatchOutcome =
  | { readonly kind: 'answered'; readonly answer: ClearLatchDialAnswer }
  | { readonly kind: 'failed'; readonly error: unknown }
  | { readonly kind: 'timed-out' }

/**
 * `clear-latch`'s line and exit code for its request's outcome: a well-formed 200 is the cleared or the not-latched
 * line, exit 0; a 404 the no-persona line; a failed dial the not-answered
 * line with its description; any other status, and a malformed 200, the
 * not-answered line naming the status only; no answer in time the "did not
 * confirm" line; each of these exit 1. Pure.
 */
function clearLatchReportOf(outcome: ClearLatchOutcome): { readonly line: string; readonly exitCode: number } {
  if (outcome.kind === 'timed-out') return { line: clearLatchCliNotConfirmedLine(), exitCode: 1 }
  if (outcome.kind === 'failed') return { line: clearLatchCliNotAnsweredLine(describeThrownValue(outcome.error)), exitCode: 1 }
  const { status, body } = outcome.answer
  if (status === 404) return { line: clearLatchCliNoPersonaLine(), exitCode: 1 }
  const answer = status === 200 ? parseClearLatchAnswer(body) : null
  if (answer === null) return { line: clearLatchCliNotAnsweredLine(clearLatchStatusCause(status)), exitCode: 1 }
  return {
    line: answer.cleared ? clearLatchCliClearedLine(answer.persona) : clearLatchCliNotLatchedLine(answer.persona),
    exitCode: 0,
  }
}

/** `clean_restart`'s form: the server and every bot, or the bots its arguments name. */
type CleanRestartForm =
  | { readonly kind: 'server' }
  | { readonly kind: 'bots'; readonly targets: readonly string[]; readonly fromAgent?: string }

/** `--from-agent=<agent id>`: everything after the first `=` is the ID, so any ID can be given. */
const CLEAN_RESTART_FROM_AGENT_PREFIX = `${CLEAN_RESTART_FROM_AGENT_FLAG}=`

/**
 * A separate value is literal, a leading `-` included, unless it is a
 * `clean_restart` switch: that stays a missing value, a repeated option or
 * `--server` alongside a bot. Pure.
 */
function isCleanRestartSwitch(arg: string): boolean {
  return arg === CLEAN_RESTART_SERVER_FLAG || arg === CLEAN_RESTART_FROM_AGENT_FLAG || arg.startsWith(CLEAN_RESTART_FROM_AGENT_PREFIX)
}

/**
 * Count arguments before resolving names or dropping duplicates. A handoff
 * takes exactly one bot followed by the option and its value, as two
 * arguments or one `--from-agent=<agent id>`. Pure.
 */
function cleanRestartFormOf(args: readonly string[]): CleanRestartForm | undefined {
  if (args.length === 1 && args[0] === CLEAN_RESTART_SERVER_FLAG) return { kind: 'server' }
  const [target, option, value] = args
  let fromAgent: string | undefined
  if (args.length === 3 && option === CLEAN_RESTART_FROM_AGENT_FLAG && value !== undefined && !isCleanRestartSwitch(value)) fromAgent = value
  if (args.length === 2 && option?.startsWith(CLEAN_RESTART_FROM_AGENT_PREFIX)) fromAgent = option.slice(CLEAN_RESTART_FROM_AGENT_PREFIX.length)
  if (fromAgent !== undefined) {
    if (!target || target.startsWith('-') || !fromAgent) return undefined
    return { kind: 'bots', targets: [target], fromAgent }
  }
  if (args.length === 0 || args.some((arg) => arg === '' || arg.startsWith('-'))) return undefined
  return { kind: 'bots', targets: args }
}

/** The launch start a `status` answer reads (`parseLaunchStart`); undefined for no row, a failed read or no valid start. */
function launchStartOfAnswer(answer: StateReadAnswer): number | undefined {
  return 'row' in answer && answer.row !== null ? parseLaunchStart(answer.row.launch_started_at) : undefined
}

/**
 * True when a read after the pause shows the persona's next life: it reads a
 * launch start, other than the one read before the pause. A read with none
 * proves nothing, since agent-director gives a launch start only on a
 * `pending` row. Pure.
 */
function isNextLifeLaunchStart(before: number | undefined, after: number | undefined): boolean {
  return after !== undefined && after !== before
}

/** One persona's teardown: its outcome, and the launch start its state read showed before the pause (undefined for none). */
interface PersonaTeardown {
  readonly outcome: PersonaTeardownOutcome
  readonly launchStartBefore: number | undefined
}

/** A persona the precheck could not reach, with its failure. */
interface PrecheckPersonaFailure {
  readonly persona: CliTeardownPersona
  readonly failure: PrecheckFailure
}

/** A passed precheck or handoff read preserves null for an absent instance. */
type CliRowRead = { row: CliGetRow | null } | { failure: PrecheckFailure }

/** Save both pre-POST sessions for handoffResultOf. Teardown reads never replace them. */
interface CheckedHandoff {
  readonly fromAgent: string
  readonly originalSessionId: CliGetRow['session_id']
  readonly sourceSessionId: CliGetRow['session_id']
}

/** The validated echo authorizes teardown and identifies the later log lookup for this request alone. */
type NamedRestartApproval =
  | { ok: false; line: string }
  | { ok: true; port: number; handoff?: CheckedHandoff & { readonly requestId: string; readonly logPath: string } }

/**
 * Build CLI handlers bound to injectable dependencies.
 * Call with real deps from top-level code; call with stubs in tests.
 */
export function createCli(deps: CliDeps): CliHandlers {
  /**
   * per-persona graceful bot teardown — Event 12's pause/poll/kill
   * sequence, extracted so both clean_restart and `stop --stop-bots` reuse the
   * exact same tested logic instead of duplicating it.
   *
   * Runs once per persona of the configuration the server runs (
   * the last-applied record, or the configuration file without one), addressing
   * each persona's instance as `cscb_<key>`; see `teardownPersona`. A config
   * with no personas tears down nothing. Answers the per-persona outcomes in
   * configuration order once every persona's teardown has settled; it never
   * throws. The caller reports them (`reportTeardown`).
   */
  async function teardownBots(
    personas: readonly CliTeardownPersona[],
    exit_timeout: number,
  ): Promise<readonly PersonaTeardownOutcome[]> {
    return (await teardownEach(personas, exit_timeout, false)).map((teardown) => teardown.outcome)
  }

  /**
   * `teardownBots`' teardown, answering each persona's launch start read
   * before its pause beside its outcome. `serverRelaunches` is
   * `clean_restart <bot>…`'s: the server keeps running and relaunches each
   * bot, so a poll read live after a successful pause is the bot's next
   * life (see `teardownPersona`).
   */
  async function teardownEach(
    personas: readonly CliTeardownPersona[],
    exit_timeout: number,
    serverRelaunches: boolean,
  ): Promise<readonly PersonaTeardown[]> {
    // Personas are torn down in parallel; each answers its outcome and never
    // throws for an agent-director answer. Every persona settles before any
    // is reported: a teardown that rejects all the same is a failed outcome
    // (a teardown is never a silent no-op), so no persona is left
    // un-awaited and none is reported stopped without proof.
    const settled = await Promise.allSettled(personas.map((persona) => teardownPersona(persona, exit_timeout, serverRelaunches)))
    return settled.map((result) =>
      result.status === 'fulfilled'
        ? result.value
        : { outcome: teardownRejectedOutcomeOf(result.reason), launchStartBefore: undefined },
    )
  }

  /**
   * Report every persona's teardown outcome under `command`, in configuration order, from each persona's report
   * (`personaTeardownReportOf`, `src/cli-teardown.ts`): its lines through
   * `print`, its `server.log` lines through `deps.appendServerLogLine` (timed
   * by `deps.now`), and its `startup-errors.log` entry through
   * `deps.recordStartupErrorEntry`. Answers the number of personas that
   * could not be stopped; a persona stopped with the kill-failure alert's
   * survivor version counts as stopped. When that number is above 0, the
   * caller ends with the last line (`teardownNotStoppedLine`), printed last
   * and only printed.
   *
   * The writes are best effort: a failed `server.log` or startup-errors write
   * is reported in one line (`console.error`) and stops neither the other
   * destination nor the print. Nothing is posted to Slack and nothing
   * latches.
   */
  function reportTeardown(
    command: CliTeardownCommand,
    personas: readonly CliTeardownPersona[],
    outcomes: readonly PersonaTeardownOutcome[],
    print: (line: string) => void,
  ): number {
    let failed = 0
    outcomes.forEach((outcome, i) => {
      const report = personaTeardownReportOf(command, personas[i], outcome)
      for (const line of report.printed) print(line)
      for (const line of report.logged) appendServerLog(command, line)
      if (report.entry !== undefined) recordEntry(command, report.entry)
      if (report.failed) failed++
    })
    return failed
  }

  /** One best-effort `server.log` line: a failure is reported in one line. */
  function appendServerLog(command: CliTeardownCommand, line: string): void {
    let failure: { readonly error: unknown } | undefined
    try {
      const result = deps.appendServerLogLine(line, deps.now())
      if (!result.written) failure = { error: result.error }
    } catch (error) {
      failure = { error }
    }
    if (failure !== undefined) {
      console.error(`[slack] ${command}: could not append a line to server.log: ${describeThrownValue(failure.error)}`)
    }
  }

  /** One best-effort `startup-errors.log` entry: a failure is reported in one line. */
  function recordEntry(command: CliTeardownCommand, entry: CliTeardownStartupErrorEntry): void {
    try {
      deps.recordStartupErrorEntry(entry.classLabel, entry.message)
    } catch (error) {
      console.error(
        `[slack] ${command}: could not record a ${entry.classLabel} entry in startup-errors.log: ${describeThrownValue(error)}`,
      )
    }
  }

  /**
   * One persona's teardown, answering its outcome
   * (`PersonaTeardownOutcome`, `src/cli-teardown.ts`) and the launch start
   * its state read showed; it never throws for an agent-director answer:
   *
   *   1. `get` of `cscb_<key>` (`stateReadVerdictOf`), retrying ErrStoreBusy
   *      within PRECHECK_TRIES calls: no row or a finished row is stopped;
   *      any other error, or exhausted busy tries, fails the persona;
   *   2. conditional `pause` for a covered, non-pending row, plain otherwise
   *      (AD completes shutdown; the row may read `ended` or `missing`), decided by
   *      `pauseVerdictOf`: UNAVAILABLE and definite conditional refusals share
   *      PRECHECK_TRIES slots, normally PRECHECK_TRY_SPACING_MS apart.
   *      A repeated waiting/turn refusal uses plain pause in the last slot;
   *      uncovered switches to plain without waiting. An escalation goes to
   *      the kill; a fail-at-once verdict
   *      fails the persona with no kill;
   *   3. after a successful or underway pause, `status` reads with a doubling wait until
   *      the row is `ended`, `missing` or absent, or `exit_timeout` passes;
   *      the last wait is cut short at `exit_timeout`; ErrStoreBusy supplies
   *      no answer and keeps that schedule/window; every other read error fails
   *      the persona (`stateReadVerdictOf`). A read that shows the persona's next
   *      life stops it, with no kill: with `serverRelaunches`, any live read after a completed pause
   *      (AD completed the pause, whether the row reads `ended` or `missing`); otherwise a
   *      launch start other than the one step 1 read. An underway pause
   *      requires both launch starts to be known before claiming replacement;
   *   4. at `exit_timeout`, or after an escalated pause, the kill's bounded
   *      retry by class (`teardownKill`); with `serverRelaunches`, a
   *      successful pause is never followed by the kill: with `exit_timeout`
   *      0 there is no poll read, and the persona counts as exited.
   *
   * Every wait is on the CLI's injected clock (`deps.now`, `deps.sleep`), and
   * the whole teardown, with every call taking the call timeout, ends within
   * `teardownBoundMs(exit_timeout, callTimeoutMs)` (`src/cli-teardown.ts`
   * ): no other wait, no sleep past `exit_timeout` and no call
   * beyond the state read's tries, the pause's tries, the poll and the kill's tries
   * with their reads. A kill does not guarantee an `ended` row; the next
   * server's start recovers such a row. Log lines name the persona as its
   * JSON-quoted name with its key.
   */
  async function teardownPersona(persona: CliTeardownPersona, exit_timeout: number, serverRelaunches: boolean): Promise<PersonaTeardown> {
    const initialAnswer = await callWithCliTries(
      async (): Promise<StateReadAnswer> => {
        try {
          return { row: await deps.directorGet(personaInstanceId(persona.key)) }
        } catch (error) {
          return { error }
        }
      },
      answer => stateReadVerdictOf(answer).kind === STATE_READ_VERDICT_BUSY,
      deps.sleep,
    )
    const launchStartBefore = launchStartOfAnswer(initialAnswer)
    return {
      outcome: await teardownPersonaFrom(persona, exit_timeout, serverRelaunches, initialAnswer, launchStartBefore),
      launchStartBefore,
    }
  }

  /** `teardownPersona` after its state read, which answered `initialAnswer` with `launchStartBefore`. */
  async function teardownPersonaFrom(
    persona: CliTeardownPersona,
    exit_timeout: number,
    serverRelaunches: boolean,
    initialAnswer: StateReadAnswer,
    launchStartBefore: number | undefined,
  ): Promise<PersonaTeardownOutcome> {
    const id = personaInstanceId(persona.key)
    const ref = renderPersonaRef(persona.name, persona.key)

    // State read. "No spawn row" is reported only for a row that is
    // genuinely absent (ErrSpawnNotFound, by class); an exhausted busy get
    // or any other error (agent-director unreachable, no client installed) fails.
    const initial = stateReadVerdictOf(initialAnswer)
    if (initial.kind === STATE_READ_VERDICT_ABSENT) {
      console.error(`[slack] teardownBots: no spawn row for persona ${ref} — skipping`)
      return teardownStopped(TEARDOWN_STOPPED_NO_ROW)
    }
    if (initial.kind === STATE_READ_VERDICT_FAIL || initial.kind === STATE_READ_VERDICT_BUSY) return teardownFailed(TEARDOWN_STEP_STATE_READ, initial)
    if (initial.kind !== STATE_READ_VERDICT_LIVE) {
      console.error(`[slack] teardownBots: persona ${ref} already terminal (state=${initial.state}) — skipping`)
      return teardownStopped(TEARDOWN_STOPPED_ALREADY_FINISHED)
    }

    // Pause, by class. `pause` waits up to the host's
    // `[pause] timeout_seconds` for the row to end; the client's call timeout
    // (CSCB's `agent_director_call_timeout_ms`, given to initClient) is sized
    // above that wait, so a slow `/exit` ends in
    // agent-director's ErrPauseTimeout, which escalates, rather than in
    // ErrCallTimeout.
    // No latch check holds the kill back: a human-initiated teardown makes
    // its ordinary checked kill of a row the server would hold, a `pending`
    // row with or without a launch start included, which goes pause,
    // ErrSpawnNotPausable, then the kill.
    const covered = 'row' in initialAnswer && initialAnswer.row !== null && isCoveredRow(initialAnswer.row as GetResult)
    const pause = await pauseTries(persona, covered && initial.state !== 'pending')
    if (pause.kind === PAUSE_VERDICT_FAIL) return teardownFailed(TEARDOWN_STEP_PAUSE, pause)
    if (pause.kind !== PAUSE_VERDICT_DONE && pause.kind !== PAUSE_VERDICT_UNDERWAY) {
      console.error(`[slack] teardownBots: pause failed for persona ${ref} — escalating to kill: ${pause.description}`)
      return teardownKill(persona, initial.state, launchStartBefore)
    }

    // Poll for `ended` or `missing`. Each read goes through the same verdict
    // as the state read; it latches nothing, reads and writes no record and
    // never clears a retired-key entry (an site; the
    // CLI never writes retired-keys.json and installs no store).
    // A read showing the persona's next life stops it: the old life ended,
    // and the next one must never be killed.
    const startTime = deps.now()
    const deadline = startTime + exitTimeoutMsOf(exit_timeout)
    let wait = TEARDOWN_POLL_FIRST_WAIT_MS
    let lastState = initial.state
    while (deps.now() < deadline) {
      await deps.sleep(Math.min(wait, deadline - deps.now()))
      wait = Math.min(wait * 2, TEARDOWN_POLL_MAX_WAIT_MS)
      const polledAnswer = await teardownStatusAnswer(id)
      const polled = stateReadVerdictOf(polledAnswer)
      if (polled.kind === STATE_READ_VERDICT_BUSY) continue
      if (polled.kind === STATE_READ_VERDICT_FAIL) return teardownFailed(TEARDOWN_STEP_POLL, polled)
      if (polled.kind !== STATE_READ_VERDICT_LIVE) {
        console.error(`[slack] teardownBots: persona ${ref} exited cleanly in ${deps.now() - startTime}ms`)
        return teardownStopped(TEARDOWN_STOPPED_EXITED)
      }
      if (serverRelaunches && pause.kind === PAUSE_VERDICT_DONE) {
        console.error(teardownNextLifeAfterPauseLine(persona, deps.now() - startTime))
        return teardownStopped(TEARDOWN_STOPPED_NEXT_LIFE)
      }
      // An underway pause has not established exit. Without an initial
      // launch identity, a later live reading cannot establish replacement.
      if ((pause.kind === PAUSE_VERDICT_DONE || launchStartBefore !== undefined) && isNextLifeLaunchStart(launchStartBefore, launchStartOfAnswer(polledAnswer))) {
        console.error(teardownNextLifeLaunchStartLine(persona, deps.now() - startTime))
        return teardownStopped(TEARDOWN_STOPPED_NEXT_LIFE)
      }
      lastState = polled.state
    }

    // Only a completed pause established exit. For an underway claim,
    // reaching the bound (zero included) retains explicit teardown's kill
    // policy instead of inventing a stopped/relaunched result.
    if (serverRelaunches && pause.kind === PAUSE_VERDICT_DONE) {
      console.error(`[slack] teardownBots: persona ${ref} exited cleanly in ${deps.now() - startTime}ms`)
      return teardownStopped(TEARDOWN_STOPPED_EXITED)
    }

    // exit_timeout passed: the kill.
    const elapsed = deps.now() - startTime
    const killed = await teardownKill(persona, lastState, launchStartBefore)
    if (killed.kind === TEARDOWN_OUTCOME_FAILED) {
      console.error(`[slack] teardownBots: kill failed for persona ${ref}: ${killed.description}`)
    } else if (killed.reason === TEARDOWN_STOPPED_KILLED) {
      console.error(`[slack] teardownBots: persona ${ref} force-killed after ${elapsed}ms`)
    }
    return killed
  }

  /** One of the teardown's own `status` reads of `id`, as answered; its verdict is `stateReadVerdictOf`'s. */
  async function teardownStatusAnswer(id: string): Promise<StateReadAnswer> {
    try {
      return { row: await deps.directorStatus(id) }
    } catch (error) {
      return { error }
    }
  }

  /**
   * `clean_restart <bot>…`'s wait for the running server to relaunch each of
   * `stopped`, which the teardown stopped: answers, per persona in the
   * order given, whether agent-director read its next life within `waitMs`
   * on the injected clock (a failed read is no sighting):
   *   - stopped by the kill: the kill leaves the row in the old life's last
   *     live state, so only a live read after a read of `ended`, `missing` or
   *     no row (a kill that stood `row-finished` or `row-gone`, a read
   *     between its tries that ended them included), or a live read with a
   *     launch start other than the one read before the pause;
   *   - otherwise (it exited, its next life was read, it had no row or a
   *     finished one): any live read.
   * Personas are waited for in parallel, under one deadline. The first read
   * comes at once, then one after each wait, doubling from
   * TEARDOWN_POLL_FIRST_WAIT_MS up to TEARDOWN_POLL_MAX_WAIT_MS, the last cut
   * short at the deadline. Each persona first requests the server's restart
   * primitive once, within this same deadline, using the existing operator
   * request bound. No pause, kill, latch or AD write. Never throws for an
   * agent-director answer.
   */
  async function awaitRelaunch(
    stopped: readonly { readonly persona: CliTeardownPersona; readonly outcome: TeardownStoppedOutcome; readonly launchStartBefore: number | undefined }[],
    waitMs: number,
    port: number,
    print: (line: string) => void,
  ): Promise<boolean[]> {
    const deadline = deps.now() + waitMs
    return Promise.all(
      stopped.map(async ({ persona, outcome, launchStartBefore }) => {
        const request = await operatorRequest(
          () => deps.dialNamedRelaunch(port, persona.key),
          Math.min(NAMED_RESTART_WAIT_MS, Math.max(0, deadline - deps.now())),
        )
        if (request.kind !== 'answered' || !namedRestartAcknowledged(request.answer, persona.key)) {
          print(namedRelaunchNotAcknowledgedLine(persona))
        }
        return awaitPersonaRelaunch(personaInstanceId(persona.key), outcome, launchStartBefore, deadline)
      }),
    )
  }

  /** One persona's relaunch wait (see `awaitRelaunch`). */
  async function awaitPersonaRelaunch(
    id: string,
    outcome: TeardownStoppedOutcome,
    launchStartBefore: number | undefined,
    deadline: number,
  ): Promise<boolean> {
    const killKind = outcome.kill?.outcome.kind
    let finishedRead =
      outcome.reason !== TEARDOWN_STOPPED_KILLED || killKind === KILL_OUTCOME_ROW_FINISHED || killKind === KILL_OUTCOME_ROW_GONE
    let wait = TEARDOWN_POLL_FIRST_WAIT_MS
    for (;;) {
      const answer = await teardownStatusAnswer(id)
      const verdict = stateReadVerdictOf(answer)
      if (verdict.kind === STATE_READ_VERDICT_LIVE) {
        if (finishedRead || isNextLifeLaunchStart(launchStartBefore, launchStartOfAnswer(answer))) return true
      } else if (verdict.kind === STATE_READ_VERDICT_ABSENT || verdict.kind === STATE_READ_VERDICT_FINISHED) {
        finishedRead = true
      }
      if (deps.now() >= deadline) return false
      await deps.sleep(Math.min(wait, deadline - deps.now()))
      wait = Math.min(wait * 2, TEARDOWN_POLL_MAX_WAIT_MS)
    }
  }

  /**
   * Conditional pause first only for a covered, non-pending row. Definite
   * waiting/turn refusals share the three slots with UNAVAILABLE retries; after a refusal in the penultimate slot,
   * the last slot is plain pause. Uncovered switches to plain immediately.
   * All waits use callWithCliTries and the injected clock, with no status
   * read between calls. A standing retry escalates after the last slot.
   */
  async function pauseTries(persona: CliTeardownPersona, onlyIfWaiting: boolean): Promise<PauseVerdict> {
    const id = personaInstanceId(persona.key)
    let calls = 0, warnOnPlain = false, warned = false
    const call = async (): Promise<PauseAnswer> => {
      calls++
      if (warnOnPlain && !warned) {
        warned = true
        console.error(teardownUnfencedPauseLine(persona))
      }
      try {
        await deps.directorPause(id, onlyIfWaiting)
        return { paused: true }
      } catch (error) {
        return { error }
      }
    }
    const verdict = await callWithCliTries(
      async () => pauseVerdictOf(await call()),
      (v) => {
        if (v.kind !== PAUSE_VERDICT_RETRY) return false
        if (v.conditionalRefusal && (v.conditionalRefusal === 'agent_not_covered' || calls === PRECHECK_TRIES - 1)) {
          warnOnPlain = onlyIfWaiting && v.conditionalRefusal !== 'agent_not_covered'
          onlyIfWaiting = false
        }
        return true
      },
      deps.sleep,
      (v) => v.kind !== PAUSE_VERDICT_RETRY || v.conditionalRefusal !== 'agent_not_covered',
    )
    return pauseVerdictAfterLastTry(verdict)
  }

  /**
   * The teardown's kill of `persona`'s `cscb_<key>`, after an escalated pause or
   * at `exit_timeout`, whose path last read the row in `lastState`, and
   * whose state read before the pause showed `launchStartBefore`: one bounded retry (`runKillRetry`,
   * `src/kill-retry.ts`), mapped to the persona's outcome by
   * `teardownKillOutcomeOf` (`src/cli-teardown.ts`).
   *
   *   - each try is one checked kill (`checkedKill`, `src/checked-kill.ts`)
   *     over `deps.directorKill`: a plain kill, never `include_finished`
   * , under `TEARDOWN_KILL_OPTIONS`: a GONE answer is a
   *     non-success, which the retry never tries again and logs as the
   * failure it is for the persona;
   *   - an UNAVAILABLE try is tried again, up to KILL_RETRY_TRIES kills
   *     KILL_RETRY_SPACING_MS apart on the CLI's injected clock
   *     (`deps.sleep`), with one `status` read (`deps.directorStatus`,
   *     `teardownKillReadOf`) before each further try;
   *   - a CONFIG answer at that read ends the tries (`read-config`) with no
   *     further kill, whatever state was last read, under
   *     `TEARDOWN_KILL_RETRY_OPTIONS`; the result keeps the read's error,
   *     which fails the persona with class CONFIG;
   *   - an UNUSABLE NAME answer at that read, or a `pending` row with no
   *     launch start, lets the try go ahead: nothing latches in the CLI, which
   * imports no latch and writes no retired-key record;
   *   - a read showing a launch start other than `launchStartBefore` is the
   *     persona's next life: the retry's keep-going check then ends the
   *     tries with no further kill, and the persona is stopped
   *     (`TEARDOWN_STOPPED_NEXT_LIFE`), with no kill-failure alert;
   *   - each try, read and end line goes through `console.error` with the
   *     teardown's prefix: stderr for `stop --stop-bots`, `clean_restart.log`
   *     for `clean_restart`, which has redirected it.
   * Raises no outage, arms no retry timer and starts no condition: the CLI
   * has none. Never throws for an agent-director answer.
   */
  async function teardownKill(
    persona: CliTeardownPersona,
    lastState: string,
    launchStartBefore: number | undefined,
  ): Promise<PersonaTeardownOutcome> {
    const id = personaInstanceId(persona.key)
    const kill = (params: PlainKillParams): Promise<unknown> => deps.directorKill(params.instance_id)
    let nextLifeRead = false
    const result = await runKillRetry({
      ...TEARDOWN_KILL_RETRY_OPTIONS,
      instanceId: id,
      kill: () => checkedKill(id, kill, TEARDOWN_KILL_OPTIONS),
      read: async (): Promise<KillRetryRead> => {
        const answer = await teardownStatusAnswer(id)
        if (isNextLifeLaunchStart(launchStartBefore, launchStartOfAnswer(answer))) nextLifeRead = true
        return teardownKillReadOf(answer)
      },
      keepGoing: () => !nextLifeRead,
      wait: deps.sleep,
      lastRead: killRetrySeedOfState(lastState),
      log: (line) => console.error(line),
      logPrefix: `[slack] teardownBots: persona ${renderPersonaRef(persona.name, persona.key)}`,
    })
    if (nextLifeRead && result.end === KILL_RETRY_END_STOPPED) {
      console.error(teardownNextLifeBetweenKillTriesLine(persona))
      return teardownStopped(TEARDOWN_STOPPED_NEXT_LIFE)
    }
    return teardownKillOutcomeOf(result)
  }

  /**
   * The precheck over `personas` (steps 2 to 5), run after the
   * client's initialization and before anything is stopped. Answers the
   * failures in configuration order and keeps each passed persona's original
   * get answer by key. No failures is a pass (an empty persona set included).
   * Personas are checked in parallel. Makes only `get` and `read-pane` calls,
   * latches nothing, writes nothing and prints nothing.
   */
  async function runPrecheck(personas: readonly CliTeardownPersona[]) {
    const results = await Promise.all(personas.map((persona) => precheckPersona(persona)))
    const failures: PrecheckPersonaFailure[] = []
    const rows = new Map<string, CliGetRow | null>()
    results.forEach((result, i) => {
      const persona = personas[i]
      if ('failure' in result) failures.push({ persona, failure: result.failure })
      else rows.set(persona.key, result.row)
    })
    return { failures, rows }
  }

  /**
   * One persona's precheck: one `get` of `cscb_<key>`; for a live row, one
   * `read-pane` of the one-line count (`PROBE_PANE_READ_LINES`). The probe
   * decides only whether to pass. It never replaces the get observation.
   */
  async function precheckPersona(persona: CliTeardownPersona): Promise<CliRowRead> {
    const id = personaInstanceId(persona.key)
    let row: CliGetRow | null = null
    const got = await precheckTries(async (): Promise<PrecheckAnswer> => {
      try {
        row = await deps.directorGet(id)
        return { call: PRECHECK_CALL_GET, row }
      } catch (error) {
        return { call: PRECHECK_CALL_GET, error }
      }
    })
    if (got.kind === PRECHECK_VERDICT_SKIP) return { row }
    if (got.kind !== PRECHECK_VERDICT_PASS) return { failure: got }
    const read = await precheckTries(async (): Promise<PrecheckAnswer> => {
      try {
        await deps.directorReadPane(id, PROBE_PANE_READ_LINES)
        return { call: PRECHECK_CALL_READ_PANE }
      } catch (error) {
        return { call: PRECHECK_CALL_READ_PANE, error }
      }
    })
    if (read.kind === PRECHECK_VERDICT_SKIP || read.kind === PRECHECK_VERDICT_PASS) return { row }
    return { failure: read }
  }

  /**
   * One precheck call and its verdict, the call made again while it answers
   * UNAVAILABLE or ErrStoreBusy (`callWithCliTries`): at most PRECHECK_TRIES calls,
   * PRECHECK_TRY_SPACING_MS apart on the injected clock (
   * step 3). A retry verdict that stands after the last try is the
   * persona's failure.
   */
  async function precheckTries(call: () => Promise<PrecheckAnswer>): Promise<PrecheckVerdict> {
    return callWithCliTries(
      async () => precheckVerdictOf(await call()),
      (v) => v.kind === PRECHECK_VERDICT_RETRY,
      deps.sleep,
    )
  }

  /**
   * `clean_restart`'s answer check after a failed teardown:
   * true when one `list` of `service=cscb` rows (`deps.directorList`)
   * succeeds within PRECHECK_TRIES calls, PRECHECK_TRY_SPACING_MS apart on
   * the injected clock (`callWithCliTries`). Any error is a failed try,
   * CONFIG included, and is written in one line with its class and redacted
   * description (`answerCheckFailedTryLine`) through `console.error`, which
   * `clean_restart` has redirected, so the line reaches only
   * `clean_restart.log`. Latches, records and writes nothing else; never
   * throws for an agent-director answer.
   */
  async function agentDirectorAnswers(): Promise<boolean> {
    let tries = 0
    return callWithCliTries(
      async (): Promise<boolean> => {
        tries++
        try {
          await deps.directorList()
          return true
        } catch (error) {
          const { errorClass, description } = teardownErrorReportOf(error)
          console.error(answerCheckFailedTryLine(tries, { errorClass, description }))
          return false
        }
      },
      (answered) => !answered,
      deps.sleep,
    )
  }

  /**
   * Print a failed precheck through `print`: one line per
   * persona it could not reach, then `<command>: nothing was stopped`. The
   * caller exits 1.
   */
  function printPrecheckFailure(
    command: CliTeardownCommand,
    failures: readonly PrecheckPersonaFailure[],
    print: (line: string) => void,
  ): void {
    for (const { persona, failure } of failures) print(precheckFailureLine(command, persona, failure))
    print(precheckNothingStoppedLine(command))
  }

  async function start(): Promise<void> {
    // tmux is no longer a CSCB-direct prerequisite — agent-director owns the
    // tmux integration. CSCB still requires it transitively but the
    // startup gate is the single source of truth for runtime checks.
    //
    // No token check: the server reads each persona's tokens
    // from its credentials file, never from the environment.

    // the configuration file the server loads, or its
    // last-applied record, must exist. Their contents are not checked here:
    // the server validates them at start, and `start` reports that failure
    // from the daemon's log (see `awaitDaemonStartup`).
    const stateDir = deps.resolveStateDir()
    const configPath = deps.resolveConfigPath()
    const recordPath = reloadFilePaths(configPath).lastApplied
    if (!deps.existsSync(configPath) && !deps.existsSync(recordPath)) {
      console.error(
        `missing prerequisite: config.json not found at ${configPath}, and no config.json.last-applied at ${recordPath}`,
      )
      deps.exit(1)
    }

    // All checks passed — daemonize: the parent spawns the daemon and waits for
    // its startup outcome, the child continues as the server.
    // In Bun, we detect the child vs parent by an env marker.
    //
    // the marker alone is untrustworthy. If _CLI_DAEMON_CHILD leaks into
    // the launching environment (e.g. from an operator wrapper like start-all.sh
    // / cscb-up), the parent daemonize branch is skipped and the server runs
    // in-place as a direct child of the launching shell — inheriting its
    // session/PGID and dying when that group is killed. A real daemon child
    // (spawned with detached:true) is always a session leader, so require the
    // marker AND session-leadership to trust it. A set-but-not-leader marker is
    // a leak: clear it and fall through to the parent path to re-detach.
    if (process.env['_CLI_DAEMON_CHILD'] && !isSessionLeader()) {
      delete process.env['_CLI_DAEMON_CHILD']
    }
    if (!process.env['_CLI_DAEMON_CHILD']) {
      // Parent: spawn a detached background child, then report its startup.
      const logPath = join(stateDir, 'server.log')
      const logOffset = deps.fileSize(logPath)
      const logFd = deps.openLogAppend(logPath)
      const daemonEnv = childEnv(process.env, { daemonChild: true })
      let child: DaemonChild
      try {
        child = deps.spawnDaemon(process.execPath, [import.meta.filename, 'start'], {
          detached: true,
          stdio: ['ignore', logFd, logFd],
          env: daemonEnv,
        })
      } finally {
        // The daemon holds its own copy of the descriptor; the parent's is not
        // needed while it waits (up to DAEMON_STARTUP_WAIT_MS).
        deps.closeFd(logFd)
      }
      child.unref()
      // The daemon writes its PID where the server's state directory is once
      // the start has moved the old one: `resolveServerStateDir()`, not
      // the directory this process chose before the move (`stateDir`, the old
      // one in the window between an upgrade and the first start). Both are polled.
      const pidFiles = [...new Set([join(stateDir, 'server.pid'), join(resolveServerStateDir(), 'server.pid')])]
      await awaitDaemonStartup(child, pidFiles, logPath, logOffset)
      return
    }

    // The marker has served its purpose; agent-director must never inherit it.
    delete process.env['_CLI_DAEMON_CHILD']

    // Child (daemon): redirect stderr/stdout to server.log
    try { deps.initLogging(join(stateDir, 'server.log')) } catch { /* best-effort: log redirect failure is non-fatal */ }

    // Child (daemon): start the server
    await deps.startServer()
  }

  /**
   * `start`'s parent path after the spawn: wait up to
   * DAEMON_STARTUP_WAIT_MS for the daemon to exit or to write its own PID to
   * the PID file, which the server does once it is listening, after the
   * configuration load. Then exit:
   *
   * - the daemon wrote its PID: 0, with the "Server starting in background"
   *   line;
   * - the daemon exited (or could not be spawned): 1, repeating the lines
   *   this run appended to `server.log`, which carry the server's own fatal
   *   reason (the loader's conversion error verbatim for a pre-persona file). Server
   * log lines never carry a token;
   * - the wait expired: 0, saying the server is still starting and where its
   *   log is. The daemon is never signalled.
   */
  async function awaitDaemonStartup(
    child: DaemonChild,
    pidFiles: readonly string[],
    logPath: string,
    logOffset: number,
  ): Promise<void> {
    // Set by the child's events; the first one wins.
    const outcome: { failure: string | null } = { failure: null }
    child.once('exit', (code, signal) => {
      outcome.failure ??= signal !== null ? `killed by ${signal}` : `exit code ${code}`
    })
    child.once('error', (err) => {
      outcome.failure ??= `could not be launched: ${err.message}`
    })

    const deadline = deps.now() + DAEMON_STARTUP_WAIT_MS
    for (;;) {
      if (outcome.failure !== null) {
        reportDaemonFailure(outcome.failure, logPath, logOffset)
        deps.exit(1)
      }
      if (pidFiles.some((pidFile) => daemonWrotePid(pidFile, child.pid))) {
        console.error(`[slack] Server starting in background (PID ${child.pid})`)
        deps.exit(0)
      }
      if (deps.now() >= deadline) {
        console.error(
          `[slack] Server is still starting in the background (PID ${child.pid}) after ` +
            `${DAEMON_STARTUP_WAIT_MS / 1000}s — its log is ${logPath}`,
        )
        deps.exit(0)
      }
      await deps.sleep(DAEMON_STARTUP_POLL_MS)
    }
  }

  /** True when the PID file names `pid`: the daemon got past startup. */
  function daemonWrotePid(pidFile: string, pid: number | undefined): boolean {
    if (pid === undefined || !deps.existsSync(pidFile)) return false
    try {
      return parseInt(deps.readFileSync(pidFile).trim(), 10) === pid
    } catch {
      return false
    }
  }

  /**
   * Write the daemon's startup failure to stderr: the last
   * DAEMON_FAILURE_LOG_LINES non-empty lines appended to `server.log` since
   * `logOffset`. A log now shorter than the offset was rotated, so it is read
   * from its start.
   */
  function reportDaemonFailure(failure: string, logPath: string, logOffset: number): void {
    const from = deps.fileSize(logPath) < logOffset ? 0 : logOffset
    const lines = deps.readFileFrom(logPath, from)
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line !== '')
      .slice(-DAEMON_FAILURE_LOG_LINES)
    if (lines.length === 0) {
      console.error(`[slack] Server failed to start (${failure}); it wrote nothing to ${logPath}`)
      return
    }
    console.error(`[slack] Server failed to start (${failure}). From ${logPath}:`)
    for (const line of lines) console.error(line)
  }

  async function stop(opts?: { stopBots?: boolean }): Promise<void> {
    // `stop --stop-bots` gracefully exits the managed bots (reusing
    // clean_restart's tested pause/poll/kill teardown) AND stops the server,
    // WITHOUT the restart phase. Plain `stop` leaves the bots running (they
    // are meant to survive server restarts).
    //
    // Order: the configuration, the client's initialization
    // and the precheck come first, so a failed one stops nothing (the
    // client's too-old refusal alone stops the server). Then the
    // server stops, then teardownBots runs — clean_restart's order too. If
    // teardown ran while the daemon were still alive, a bot's graceful `/exit`
    // would close its MCP session and the live server's onsessionclosed
    // handler (src/server.ts) would scheduleRestart the persona, respawning it
    // before SIGTERM lands. directorPause is an agent-director client
    // subprocess that needs no live CSCB daemon (SessionEnd hooks are wired by
    // agent-director into the spawned claude process and call the AD binary),
    // so teardown works fine after the server is down.
    const config = opts?.stopBots ? await precheckStopBots() : null

    // Stop the server daemon. Returns the intended exit code so teardown can
    // run before we actually exit.
    const stopServerCode = await stopServer()

    // Gracefully exit managed bots (only for --stop-bots with a readable
    // configuration). a teardown failure (AD unreachable) is a LOUD
    // failure — exit non-zero rather than swallowing it and reporting a clean
    // stop. Each persona's report is printed to stderr, appended to
    // server.log and recorded in startup-errors.log once every persona has
    // settled; any persona that could not be stopped
    // exits 1. A persona stopped with the kill-failure
    // alert's survivor version counts as stopped: the survivor text changes
    // no exit status.
    //
    // `stop --stop-bots` never starts the server. It has no
    // answer check and no `start` spawn: after a failed teardown the server
    // stays stopped, unlike clean_restart.
    if (config !== null) {
      console.error('[slack] stop --stop-bots: gracefully exiting managed bots')
      const outcomes = await teardownBots(config.personas, config.exit_timeout)
      const failed = reportTeardown(CLI_COMMAND_STOP_BOTS, config.personas, outcomes, (line) => console.error(line))
      if (failed > 0) {
        console.error(teardownNotStoppedLine(CLI_COMMAND_STOP_BOTS, failed))
        deps.exit(1)
      }
    }

    deps.exit(stopServerCode)
  }

  /**
   * `stop --stop-bots`' steps before anything is stopped:
   * load the configuration the server runs, initialize the client with its
   * call timeout, and run the precheck over its personas. Answers the
   * configuration to tear down, or null when it cannot be read: then there is
   * no per-persona step, the client takes the default call timeout, and the
   * teardown is skipped after the server stop. The initialization leaves
   * CSCB's Phase 1 floor out. When the client refuses the
   * binary as too old, the server alone is stopped and the command exits 1
   * after the "only the server was stopped" line, whether or
   * not the configuration was read. Any other failed initialization, and a
   * failed precheck, print their lines, ending with the "nothing was
   * stopped" line, and exit 1 with nothing stopped.
   */
  async function precheckStopBots(): Promise<PersonaConfig | null> {
    // Config load is best-effort: a config problem (a pre-persona file
    // included) logs and skips the precheck and the teardown without failing
    // the stop (behavior). It comes before the client's initialization,
    // which takes its call timeout from it, or the default when it cannot be
    // read.
    let config: PersonaConfig | null = null
    try {
      config = deps.loadConfig(deps.resolveConfigPath())
    } catch (err) {
      console.error('[slack] stop --stop-bots: could not load config — skipping bot teardown:', err)
    }

    // initialize the AD Client singleton before the precheck. Like
    // clean_restart, `stop --stop-bots` runs in a short-lived CLI process that
    // never runs the server startup gate; without init getClient() throws and
    // the precheck and teardown could reach no row (the root cause).
    // The gate leaves CSCB's Phase 1 floor out here and only here: `stop --stop-bots` makes no version check of its own,
    // so a binary the client accepts runs the precheck and teardown.
    // With client 0.12.0 this includes its 0.0.0-dev sentinel, but old
    // released binaries still get the client's too-old refusal.
    if (deps.initClient) {
      try {
        await deps.initClient(agentDirectorCallTimeoutMsOf(config), { skipPhase1Floor: true })
      } catch (err) {
        console.error(agentDirectorInitFailedLine(CLI_COMMAND_STOP_BOTS, describeCliFailure(err)))
        if (isClientTooOldRefusal(err)) {
          // no agent-director call can be made, so the server
          // alone is stopped, with no precheck and no teardown; every worker
          // and row is left as it is. The line above carries the gate's
          // too-old message (both versions). Exit 1 whatever the stop returned.
          await stopServer()
          console.error(onlyServerStoppedLine())
          deps.exit(1)
        }
        console.error(precheckNothingStoppedLine(CLI_COMMAND_STOP_BOTS))
        deps.exit(1)
      }
    }

    if (config !== null) {
      const { failures } = await runPrecheck(config.personas)
      if (failures.length > 0) {
        printPrecheckFailure(CLI_COMMAND_STOP_BOTS, failures, (line) => console.error(line))
        deps.exit(1)
      }
    }
    return config
  }

  // Stop the server daemon. Returns the intended process exit code instead of
  // calling deps.exit() directly, so callers can run additional teardown work
  // (e.g. --stop-bots) before exiting.
  async function stopServer(): Promise<number> {
    const stateDir = deps.resolveStateDir()
    const pidFile = join(stateDir, 'server.pid')
    // the listener's record goes with the PID file on each
    // path that removes it, so a server ended by SIGKILL leaves none.
    const serverPortFile = serverPortFilePath(stateDir)

    // The PID file's reading `clear-latch` shares.
    const server = readServerPid(pidFile, deps)
    if (server.kind === SERVER_PID_ABSENT) {
      console.error('server is not running')
      return 0
    }
    if (server.kind === SERVER_PID_UNREADABLE) {
      const err = server.error
      console.error(`[slack] Could not read PID file: ${err}`)
      return 1
    }
    if (server.kind === SERVER_PID_STALE) {
      try {
        deps.unlinkSync(pidFile)
      } catch { /* ignore */ }
      removeServerPortRecord(serverPortFile, deps)
      console.error('server is not running (removed stale PID file)')
      return 0
    }
    const pid = server.pid

    // Load stop_timeout from the record or config (fall back to 30s if
    // unavailable, a pre-persona file included). A read failure is reported in
    // one line with the loader's message (which names the file and, for a bad
    // record, carries the deletion hint, never file content), and the stop
    // proceeds with the default.
    let stopTimeoutMs = 30_000
    try {
      const config = deps.loadConfig(deps.resolveConfigPath())
      if (typeof config.stop_timeout === 'number') {
        stopTimeoutMs = config.stop_timeout * 1000
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[slack] stop: could not load the applied configuration — using the default 30s stop_timeout: ${msg}`)
    }

    // Live process — send SIGTERM and poll until exit or stop_timeout
    deps.kill(pid, 'SIGTERM')

    const deadline = deps.now() + stopTimeoutMs
    while (deps.now() < deadline) {
      await deps.sleep(STOP_POLL_MS)
      if (!deps.isProcessRunning(pid)) {
        try { deps.unlinkSync(pidFile) } catch { /* ignore */ }
        removeServerPortRecord(serverPortFile, deps)
        console.error('[slack] Server stopped.')
        return 0
      }
    }

    // SIGTERM timed out — escalate to SIGKILL
    console.error(`[slack] Warning: server did not stop within ${stopTimeoutMs / 1000}s after SIGTERM — sending SIGKILL.`)
    deps.kill(pid, 'SIGKILL')

    // Poll briefly (~2s) to confirm death after SIGKILL
    const killDeadline = deps.now() + STOP_KILL_WAIT_MS
    while (deps.now() < killDeadline) {
      await deps.sleep(STOP_POLL_MS)
      if (!deps.isProcessRunning(pid)) {
        try { deps.unlinkSync(pidFile) } catch { /* ignore */ }
        removeServerPortRecord(serverPortFile, deps)
        console.error('[slack] Server killed.')
        return 0
      }
    }

    console.error('[slack] Warning: server did not die after SIGKILL.')
    return 1
  }

  /**
   * `clean_restart --server`, named bots, or one bot with `--from-agent`, given the arguments
   * after the subcommand. Any other arguments (`cleanRestartFormOf`) print
   * `CLEAN_RESTART_USAGE` to stderr and exit 2, with nothing loaded, built
   * or stopped.
   *
   * `--server`, in this order: load the
   * configuration the server runs, initialize the client, run the precheck
   * (a failure stops nothing), spawn `stop`, tear down every persona and
   * report it, then:
   *   - every persona stopped: spawn `start`;
   *   - a persona failed: the answer check (`agentDirectorAnswers`), then
   *     spawn `start` if agent-director answers, or the not-restarted alert,
   *     with no `start`, if it does not; then the last line and exit 1.
   *
   * `<bot>…`, in this order: load the configuration the server runs and
   * resolve each argument by name or key (`resolvePersonaTarget`; an
   * argument naming no persona exits 1 with `cleanRestartUnknownBotLine`,
   * duplicates count once); require a running server (`readServerPid`) and
   * a non-zero `session_restart_delay`, since the server's relaunch is the
   * restart; initialize the client and run the precheck over the named
   * personas only; check a distinct handoff against that same observation,
   * then `restartNamedBots`. The server is never stopped.
   *
   * Nothing is stopped before the precheck has passed.
   */
  async function clean_restart(args: readonly string[]): Promise<void> {
    const form = cleanRestartFormOf(args)
    if (form === undefined) {
      console.error(CLEAN_RESTART_USAGE)
      return deps.exit(2)
    }

    // Everything below goes to clean_restart.log. A fatal line is also written
    // to the stderr in place before the redirect, so a failed clean_restart
    // says why on the terminal instead of a bare exit 1. These lines name
    // paths, persona refs and loader/agent-director errors, never a token.
    const terminalError = console.error
    try { deps.initLogging(join(deps.resolveStateDir(), HANDOFF_OUTCOME_LOG_FILE_NAME)) } catch { /* best-effort */ }
    const fatal = (...args: unknown[]): void => {
      console.error(...args)
      if (console.error !== terminalError) terminalError(...args)
    }
    // The `start` spawn: one `start` of this CLI, whose own daemon startup
    // report decides its status. A non-zero status prints the start-failed
    // line through the fatal path. Answers the status; the caller exits.
    const spawnStart = (): number | null => {
      console.error('[slack] clean_restart: starting server')
      const startResult = deps.spawnSync(process.execPath, [process.argv[1], 'start'], childEnv(process.env))
      if (startResult.status !== 0) {
        fatal(cleanRestartStartFailedLine(startResult.status))
      }
      return startResult.status
    }

    // Phase 1: Load config (the persona set to check and tear down). An
    // unreadable configuration is fatal before anything is stopped.
    let config: PersonaConfig
    try {
      config = deps.loadConfig(deps.resolveConfigPath())
    } catch (err) {
      fatal('[slack] clean_restart: failed to load config:', err)
      deps.exit(1)
    }
    const { exit_timeout } = config!
    const selected = form.kind === 'server' ? config!.personas : namedBotsOrExit(config!, form.targets, fatal)
    const refused = form.kind === 'bots' ? selected.filter(isRefusedPersona) : []
    const personas = selected.filter(isSupportedPersona)
    if (form.kind === 'bots' && personas.length === 0) return deps.exit(1)

    // Phase 2: initialize the AD Client singleton before the precheck.
    // This CLI process does NOT run the server startup gate, so without
    // explicit init getClient throws (the root cause). We use the
    // non-exiting runStartupGate variant so a gate failure surfaces here as a
    // distinct loud non-zero exit, with nothing stopped (step 1).
    // The client takes the loaded configuration's call timeout
    // and the whole gate runs, CSCB's Phase 1 floor included:
    // every gate refusal, the floor's included, stops nothing.
    if (personas.length > 0 && deps.initClient) {
      try {
        await deps.initClient(agentDirectorCallTimeoutMsOf(config!))
      } catch (err) {
        fatal(agentDirectorInitFailedLine(CLI_COMMAND_CLEAN_RESTART, describeCliFailure(err)))
        fatal(precheckNothingStoppedLine(CLI_COMMAND_CLEAN_RESTART))
        deps.exit(1)
      }
    }

    // Phase 3: the precheck, before anything is stopped. A
    // failed precheck stops neither the server nor any persona; its lines go
    // to the terminal and clean_restart.log only.
    const { failures, rows } = await runPrecheck(personas)
    if (failures.length > 0) {
      printPrecheckFailure(CLI_COMMAND_CLEAN_RESTART, failures, (line) => fatal(line))
      deps.exit(1)
    }

    if (form.kind === 'bots') {
      // A supplied own ID takes the ordinary path, even on older clients.
      // The option's form and namedBotsOrExit guarantee one supported target.
      const handoff = form.fromAgent !== undefined && form.fromAgent !== personaInstanceId(personas[0].key)
        ? await checkHandoffOrExit(config!, personas[0], form.fromAgent, rows.get(personas[0].key) ?? null, fatal)
        : undefined
      return restartNamedBots(
        personas, exit_timeout, cleanRestartRelaunchWaitMs(config!.session_restart_delay),
        fatal, terminalError, refused.length > 0, handoff,
      )
    }

    // Phase 4: Stop the server daemon
    console.error('[slack] clean_restart: stopping server')
    const stopResult = deps.spawnSync(process.execPath, [process.argv[1], 'stop'], childEnv(process.env))
    if (stopResult.status !== 0) {
      console.error(`[slack] clean_restart: stop returned non-zero exit code: ${stopResult.status}`)
    }

    // Phase 5: Event 12 — per-persona pause/poll/kill teardown via
    // agent-director (shared with `stop --stop-bots`), addressing `cscb_<key>`.
    // Each persona's report goes through the fatal path (the terminal once
    // and clean_restart.log), server.log and startup-errors.log once every
    // persona has settled, the survivor text
    // included on a teardown that succeeded. A persona stopped with the
    // survivor version counts as stopped: it takes no failure path.
    const outcomes = await teardownBots(personas, exit_timeout)
    const failed = reportTeardown(CLI_COMMAND_CLEAN_RESTART, personas, outcomes, (line) => fatal(line))

    // Phase 6: Start the server. After a teardown that stopped every persona,
    // start as ever, with no answer check.
    if (failed === 0) {
      const status = spawnStart()
      if (status !== 0) deps.exit(status ?? 1)
      console.error('[slack] clean_restart: done')
      return
    }

    // a failed teardown restarts the server, so no failure
    // ends with every persona down, once agent-director answers (one `list`
    // of service=cscb rows within PRECHECK_TRIES tries, PRECHECK_TRY_SPACING_MS
    // apart on the injected clock). The started server applies its ordinary
    // start rules: a configured persona's own running row is kept, and a
    // session conflict at its launch latches. A start that then fails prints its
    // start-failed line and records no not-restarted entry. Either way the
    // last line follows the restart's outcome and the exit is 1. Rows are
    // never deleted.
    if (await agentDirectorAnswers()) {
      console.error(cleanRestartStartingAfterFailedTeardownLine())
      spawnStart()
      fatal(teardownNotStoppedLine(CLI_COMMAND_CLEAN_RESTART, failed))
      deps.exit(1)
    }

    // agent-director did not answer, so the server is not started on
    // top of bots CSCB could not reach. One alert names every failed persona
    // with its session and class: printed through the fatal path, appended
    // as one server.log line and recorded as one clean-restart-not-restarted
    // entry, the same text on all three routes; both writes are best effort
    //. Nothing goes to Slack and nothing latches.
    const failedPersonas: CleanRestartFailedPersona[] = outcomes.flatMap((outcome, i) =>
      outcome.kind === TEARDOWN_OUTCOME_FAILED ? [{ persona: personas[i], errorClass: outcome.errorClass }] : [],
    )
    const alert = cleanRestartNotRestartedAlert(failedPersonas)
    fatal(alert)
    appendServerLog(CLI_COMMAND_CLEAN_RESTART, alert)
    recordEntry(CLI_COMMAND_CLEAN_RESTART, { classLabel: CLEAN_RESTART_NOT_RESTARTED_LABEL, message: alert })
    fatal(teardownNotStoppedLine(CLI_COMMAND_CLEAN_RESTART, failed))
    deps.exit(1)
  }

  /**
   * `clean_restart <bot>…`'s checks before the client is built: the personas
   * of `config` that `targets` name (`resolvePersonaTarget`), each once, in
   * configuration order. Exits 1 through `fatal`, with nothing stopped, when
   * an argument names no persona (`cleanRestartUnknownBotLine`, which never
   * repeats it), when no server is running (`readServerPid`, as `stop` and
   * `clear-latch` read it: `cleanRestartNoServerLine`), or when the applied
   * `session_restart_delay` is 0 (`cleanRestartRestartDisabledLine`): in
   * either of the last two, nothing would relaunch the bots.
   */
  function namedBotsOrExit(config: PersonaConfig, targets: readonly string[], fatal: (line: string) => void): ConfiguredPersona[] {
    const named = new Set<string>()
    for (const [i, target] of targets.entries()) {
      const persona = resolvePersonaTarget(config, target)
      if (persona === undefined) {
        fatal(cleanRestartUnknownBotLine(i + 1, config.personas))
        return deps.exit(1)
      }
      named.add(persona.key)
    }
    const selected = config.personas.filter(persona => named.has(persona.key))
    for (const persona of selected) if (isRefusedPersona(persona)) fatal(persona.refusal.message)
    if (!selected.some(isSupportedPersona)) return deps.exit(1)
    if (readServerPid(join(deps.resolveStateDir(), 'server.pid'), deps).kind !== SERVER_PID_RUNNING) {
      fatal(cleanRestartNoServerLine())
      return deps.exit(1)
    }
    if (config.session_restart_delay === 0) {
      fatal(cleanRestartRestartDisabledLine())
      return deps.exit(1)
    }
    return selected
  }

  /**
   * One logical get per observation, bounded by handoffGetBoundMs. Keep
   * the actual class. A missing row or failure refuses a Source check but
   * only prevents completion on the final Original read.
   */
  async function readHandoffRow(id: string): Promise<CliRowRead> {
    return callWithCliTries(
      async (): Promise<CliRowRead> => {
        try {
          return { row: await deps.directorGet(id) }
        } catch (error) {
          if (isAdErrorInstance(error, ErrSpawnNotFound)) return { row: null }
          return { failure: teardownErrorReportOf(error) }
        }
      },
      (answer) => 'failure' in answer && answer.failure.errorClass === AD_ERROR_CLASS_UNAVAILABLE,
      deps.sleep,
    )
  }

  /**
   * After the ordinary precheck, check the cached version, every configured
   * identity (even a refused one), the source, then the saved original row.
   * Only the source get calls AD. AD judges source eligibility at relaunch.
   */
  async function checkHandoffOrExit(
    config: PersonaConfig,
    persona: Persona,
    fromAgent: string,
    original: CliGetRow | null,
    fatal: (line: string) => void,
  ): Promise<CheckedHandoff> {
    function refuse(cause: HandoffRefusal): never {
      fatal(handoffRefusalLine(persona, cause))
      return deps.exit(1)
    }
    if (!agentProfileFor(persona.agent).supportsHandoffRestart) return refuse({ kind: 'unsupported-agent' })
    if (!meetsAdFeatureVersion(deps.directorClient?.().binaryVersion, RESUME_FROM_MIN_VERSION)) {
      return refuse({ kind: 'feature', minimum: RESUME_FROM_MIN_VERSION })
    }
    const other = config.personas.find(p => personaInstanceId(p.key) === fromAgent)
    if (other) return refuse({ kind: 'configured-persona', persona: other })

    const source = await readHandoffRow(fromAgent)
    if ('failure' in source) return refuse({ kind: 'source-read', failure: source.failure })
    if (!source.row) return refuse({ kind: 'source-absent' })
    const [serviceKey, serviceValue] = SERVICE_LABEL.split('=')
    if (source.row.labels?.[serviceKey] === serviceValue) return refuse({ kind: 'source-managed' })
    if (!original) return refuse({ kind: 'original-absent' })

    // Server-held retirement, ambiguity and fallback facts are unavailable here.
    const comparison = compareRowToPersona({ ...original, agent: original.agent }, persona, homedir(), undefined, undefined, config)
    const blocker = findCollisionResumeBlocker({ comparison }) ?? findResumePointBlocker({
      comparison, row: { session_id: original.session_id ?? '' }, resumeEnabled: config.resume_enabled !== false,
    })
    if (blocker) return refuse(blocker)
    return { fromAgent, originalSessionId: original.session_id, sourceSessionId: source.row.session_id }
  }

  /** All keys must acknowledge before any stop. Keep the handoff ID and the listener's state directory for correlation. */
  async function requestNamedRestart(
    personas: readonly CliTeardownPersona[],
    handoff?: CheckedHandoff,
  ): Promise<NamedRestartApproval> {
    const stateDir = deps.resolveStateDir()
    const server = readServerPid(join(stateDir, 'server.pid'), deps)
    const record = server.kind === SERVER_PID_RUNNING ? readServerPortRecord(serverPortFilePath(stateDir), server.pid, deps) : undefined
    // No request is sent without a running server's port record, so nothing can have been saved.
    const unacknowledged = { ok: false, line: namedRestartNotAcknowledgedLine() } as const
    if (!record?.ok) return unacknowledged
    const { port } = record.record
    if (handoff) {
      const persona = personas[0]
      const outcome = await operatorRequest(() => {
        console.error(handoffRequestLine(persona, handoff.fromAgent))
        return deps.dialNamedRestart(port, persona.key, handoff.fromAgent)
      }, NAMED_RESTART_WAIT_MS)
      // A lost, late or failed reply may follow the server's save.
      const answer = outcome.kind === 'answered'
        ? parseHandoffAnswer(outcome.answer, persona.key, handoff.fromAgent)
        : { kind: 'uncertain' } as const
      switch (answer.kind) {
        case 'refused': return { ok: false, line: handoffServerRefusalLine(persona, answer.reason) }
        case 'legacy': return { ok: false, line: HANDOFF_NOT_SUPPORTED_LINE }
        case 'uncertain': return { ok: false, line: handoffUncertainLine(persona) }
      }
      const logPath = join(stateDir, HANDOFF_OUTCOME_LOG_FILE_NAME)
      return { ok: true, port, handoff: { ...handoff, requestId: answer.requestId, logPath } }
    }
    for (const persona of personas) {
      const outcome = await operatorRequest(() => deps.dialNamedRestart(port, persona.key), NAMED_RESTART_WAIT_MS)
      if (outcome.kind !== 'answered' || !namedRestartAcknowledged(outcome.answer, persona.key)) return unacknowledged
    }
    return { ok: true, port }
  }

  /** One lookup after the final get. A matching current line always wins, even over a different rotated kind. */
  function readHandoffOutcome(logPath: string, requestId: string): HandoffOutcome | undefined {
    for (const path of [logPath, `${logPath}.1`]) {
      let text: string
      try { text = deps.readFileSync(path) } catch { continue }
      const records = text.split(/\r?\n/)
      records.pop() // Empty after a final newline, otherwise an unfinished write.
      for (const line of records) {
        const outcome = parseHandoffOutcomeLine(line, requestId)
        if (outcome) return outcome
      }
    }
  }

  /**
   * `clean_restart <bot>…` after its passed precheck: the teardown of
   * `personas` alone, with the server left running, so a bot's graceful
   * `/exit` closes its MCP session; after teardown the CLI requests the
   * server's existing restart primitive. No `stop` or `start`
   * spawn, no answer check and no not-restarted alert. In this order:
   *   1. tear down `personas`, a poll read live after a successful pause
   *      being the bot's next life (`teardownEach`), and report it as
   *      `--server` does (`reportTeardown`);
   *   2. wait up to `waitMs` (`cleanRestartRelaunchWaitMs`) for the relaunch
   *      of every persona the teardown stopped (`awaitRelaunch`).
   *   3. print ordinary relaunch lines in configuration order or, for an
   *      acknowledged handoff, observe the Original row then the server log
   *      and print one result even if the wait had no stopped bot.
   *   4. print `teardownNotStoppedLine` last on teardown failure. Exit 1
   *      on refusal, failure, missed relaunch or incomplete handoff.
   * Mirror reports to the terminal. Progress normally reaches only
   * `clean_restart.log`. A list naming the calling bot ends this process
   * with that bot's session; Codex then depends on the health-check fallback.
   */
  async function restartNamedBots(
    personas: readonly Persona[],
    exit_timeout: number,
    waitMs: number,
    fatal: (line: string) => void,
    terminalError: (line: string) => void,
    hadRefusedTargets: boolean,
    handoff?: CheckedHandoff,
  ): Promise<void> {
    console.error(CLEAN_RESTART_NAMED_BOTS_LINE)
    if (personas.some(persona => agentProfileFor(persona.agent).recoversOwnMcpSession)) fatal(NAMED_RESTART_CODEX_FALLBACK_LINE)
    const approval = await requestNamedRestart(personas, handoff)
    if (!approval.ok) {
      fatal(approval.line)
      return deps.exit(1)
    }
    const teardowns = await teardownEach(personas, exit_timeout, true)
    const outcomes = teardowns.map((teardown) => teardown.outcome)
    const failed = reportTeardown(CLI_COMMAND_CLEAN_RESTART, personas, outcomes, fatal)

    const stopped = personas.flatMap((persona, i) => {
      const { outcome, launchStartBefore } = teardowns[i]
      return outcome.kind === TEARDOWN_OUTCOME_STOPPED ? [{ persona, outcome, launchStartBefore }] : []
    })
    const relaunched = await awaitRelaunch(stopped, waitMs, approval.port, fatal)
    // The redirect can echo a failed write to stderr. Own the terminal
    // write here and use a file-only append for the result and everything
    // after it, since rotation can leave the redirect on the old file.
    const finish = (line: string, kind: 'report' | 'progress' = 'report'): void => {
      if (!approval.handoff) return kind === 'progress' ? console.error(line) : fatal(line)
      if (console.error !== terminalError) {
        try {
          const result = deps.appendCleanRestartLine?.(approval.handoff.logPath, line, deps.now())
          if (kind === 'progress' && result?.written) return
        } catch { /* still print the line */ }
      }
      terminalError(line)
    }
    let incomplete = false
    if (approval.handoff) {
      const { originalSessionId, sourceSessionId, logPath, requestId } = approval.handoff
      const persona = personas[0]
      const final = await readHandoffRow(personaInstanceId(persona.key))
      const outcome = readHandoffOutcome(logPath, requestId)
      const result = handoffResultOf(persona, {
        originalSessionId, sourceSessionId, seenLive: relaunched[0] ?? false, final, outcome,
      })
      finish(result.line)
      incomplete = !result.completed
    } else {
      stopped.forEach(({ persona, outcome }, i) => fatal(cleanRestartRelaunchLineOf(persona, outcome.reason, relaunched[i], waitMs)))
    }

    if (failed > 0) {
      finish(teardownNotStoppedLine(CLI_COMMAND_CLEAN_RESTART, failed))
      return deps.exit(1)
    }
    if (hadRefusedTargets || relaunched.includes(false) || incomplete) return deps.exit(1)
    finish('[slack] clean_restart: done', 'progress')
  }

  /**
   * `credentials <persona>` (part): find the persona by
   * name or key (`resolvePersonaTarget`) in the configuration file as it
   * stands, then run the packaged credentials script for its
   * `credentials_file` on this terminal and exit with the script's status.
   * The script asks for the tokens without echo, validates them with Slack
   * and writes the file with mode 0600 (see `scripts/write-credentials.sh`).
   *
   * Exits 2 with the usage line unless given exactly one non-empty argument,
   * and 1 when the configuration file cannot be loaded (the loader's error,
   * which names the file) or no persona has that name or key (the line lists
   * the declared personas and never repeats the argument, in case a token was
   * typed there). Needs no running server and no agent-director.
   */
  async function credentials(args: readonly string[]): Promise<void> {
    if (args.length !== 1 || args[0] === '') {
      console.error(CREDENTIALS_USAGE)
      return deps.exit(2)
    }
    const configPath = deps.resolveConfigPath()
    let config: PersonaConfig
    try {
      config = deps.loadConfigFile(configPath)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`credentials: cannot read the personas in ${configPath}: ${msg}`)
      return deps.exit(1)
    }
    const persona = resolvePersonaTarget(config, args[0])
    if (persona === undefined) {
      const declared = config.personas.map((p) => renderPersonaRef(p.name, p.key)).join(', ')
      console.error(
        `credentials: no persona in ${configPath} has that name or key; declare it there first ` +
          `(declared: ${declared === '' ? 'none' : declared})`,
      )
      return deps.exit(1)
    }
    console.error(`Credentials file of persona ${renderPersonaRef(persona.name, persona.key)}: ${persona.credentials_file}`)
    return deps.exit(deps.runCredentialsScript(persona.credentials_file, childEnv(process.env)))
  }

  /**
   * `clear-latch <persona>`, in this order: the
   * argument check (exactly one non-empty argument, else the usage line and
   * exit 2); the PID file, read as `stop` reads it (`readServerPid`), where
   * anything but a running server is "no server is running"; `server.port`,
   * used only when it records that server's PID (`readServerPortRecord`), an
   * unusable record being "cannot be reached" with its cause and no request;
   * then one request to `127.0.0.1` at the record's port
   * (`clearLatchRequest`), whose outcome gives the line and the exit code
   * (`clearLatchReportOf`). Every line goes to stderr and none repeats the
   * argument. Ends through `deps.exit`, so neither the losing wait nor an
   * unanswered request keeps the process alive. Never reads the
   * configuration file or the last-applied record, builds no agent-director
   * client, and writes and removes no file.
   */
  async function clearLatch(args: readonly string[]): Promise<void> {
    if (args.length !== 1 || args[0] === '') {
      console.error(CLEAR_LATCH_USAGE)
      return deps.exit(2)
    }
    const stateDir = deps.resolveStateDir()
    const server = readServerPid(join(stateDir, 'server.pid'), deps)
    if (server.kind !== SERVER_PID_RUNNING) {
      console.error(clearLatchCliNoServerLine())
      return deps.exit(1)
    }
    const record = readServerPortRecord(serverPortFilePath(stateDir), server.pid, deps)
    if (!record.ok) {
      console.error(clearLatchCliNotAnsweredLine(record.cause))
      return deps.exit(1)
    }
    const { line, exitCode } = clearLatchReportOf(await operatorRequest(() => deps.dialClearLatch(record.record.port, args[0]!), CLEAR_LATCH_WAIT_MS))
    console.error(line)
    return deps.exit(exitCode)
  }

  /**
   * `clear-latch`'s one request of `target` to `port` (`deps.dialClearLatch`)
   * raced against CLEAR_LATCH_WAIT_MS on the injected clock: the wait sleeps
   * (`deps.sleep`) until `deps.now` reaches its deadline, and stops once the
   * request has settled. Answers the request's answer or failure, or
   * `timed-out` when the deadline comes first; the request is not cancelled,
   * and the route still runs a clear it has received. Never rejects for the
   * request; a throw from `now` or `sleep` propagates.
   */
  async function operatorRequest(dial: () => Promise<ClearLatchDialAnswer>, waitMs: number): Promise<ClearLatchOutcome> {
    let settled = false
    const dialed = (async (): Promise<ClearLatchOutcome> => {
      try {
        return { kind: 'answered', answer: await dial() }
      } catch (error) {
        return { kind: 'failed', error }
      }
    })()
    const waited = (async (): Promise<ClearLatchOutcome> => {
      const deadline = deps.now() + waitMs
      for (let left = waitMs; left > 0 && !settled; left = deadline - deps.now()) {
        await deps.sleep(left)
      }
      return { kind: 'timed-out' }
    })()
    // A wait that fails after the request has won is not this command's failure.
    waited.catch(() => {})
    try {
      return await Promise.race([dialed, waited])
    } finally {
      settled = true
    }
  }

  async function abandonMessage(args: readonly string[]): Promise<void> {
    if (args.length !== 2 || !args[0] || !isAbandonTimestamp(args[1])) {
      console.error(ABANDON_MESSAGE_USAGE)
      return deps.exit(2)
    }
    const stateDir = deps.resolveStateDir(), server = readServerPid(join(stateDir, 'server.pid'), deps)
    if (server.kind !== SERVER_PID_RUNNING) { console.error(abandonMessageNoServerLine()); return deps.exit(1) }
    const record = readServerPortRecord(serverPortFilePath(stateDir), server.pid, deps)
    if (!record.ok) { console.error(abandonMessageNotAnsweredLine(record.cause)); return deps.exit(1) }
    const outcome = await operatorRequest(() => deps.dialAbandonMessage(record.record.port, args[0]!, args[1]!), ABANDON_MESSAGE_WAIT_MS)
    const report = outcome.kind === 'answered' ? abandonMessageReport(outcome.answer)
      : { line: outcome.kind === 'timed-out' ? abandonMessageNotConfirmedLine() : abandonMessageNotAnsweredLine(describeThrownValue(outcome.error)), exitCode: 1 }
    console.error(report.line)
    return deps.exit(report.exitCode)
  }

  return { start, stop, clean_restart, credentials, clearLatch, abandonMessage }
}

// ---------------------------------------------------------------------------
// Production credentials script runner
// ---------------------------------------------------------------------------

/**
 * The production `runCredentialsScript`: `bash <CREDENTIALS_SCRIPT_PATH>
 * <credentialsFile>` with stdio inherited and an explicitly filtered environment.
 * While it runs, this process ignores SIGINT and SIGQUIT, as a shell does for
 * a foreground job: Ctrl-C reaches the script, which removes its temporary
 * file and exits, and this process then exits with its status instead of
 * returning the prompt first. A script killed by a signal counts as 1.
 */
function runCredentialsScript(credentialsFile: string, env: NodeJS.ProcessEnv): number {
  if (!existsSync(CREDENTIALS_SCRIPT_PATH)) {
    console.error(
      `credentials: the credentials script ${CREDENTIALS_SCRIPT_PATH} is missing; reinstall claude-slack-channel-bots`,
    )
    return 1
  }
  const ignore = (): void => {}
  process.on('SIGINT', ignore)
  process.on('SIGQUIT', ignore)
  try {
    const result = spawnSync('bash', [CREDENTIALS_SCRIPT_PATH, credentialsFile], { stdio: 'inherit', env })
    if (result.error !== undefined) {
      console.error(`credentials: could not run bash: ${describeThrownValue(result.error)}`)
      return 1
    }
    return result.status ?? 1
  } finally {
    process.off('SIGINT', ignore)
    process.off('SIGQUIT', ignore)
  }
}

// ---------------------------------------------------------------------------
// Production agent-director operations for the precheck and the persona teardown
// ---------------------------------------------------------------------------

/**
 * The agent-director operations the precheck, `teardownBots` and
 * `clean_restart`'s answer check use (the `director*` CliDeps).
 */
export type DirectorOps = Pick<
  CliDeps,
  'directorGet' | 'directorReadPane' | 'directorStatus' | 'directorPause' | 'directorKill' | 'directorList'
>

/** The part of the agent-director Client that `createDirectorOps` calls. */
export type DirectorClient = Pick<Client, 'binaryVersion' | 'get' | 'readPane' | 'status' | 'pause' | 'kill' | 'list'>

/**
 * Build the production `directorGet` / `directorReadPane` /
 * `directorStatus` / `directorPause` / `directorKill` / `directorList` deps over `getClient`
 * (the agent-director singleton accessor in production). `getClient` is
 * called on every operation, so the Client installed by `initClient` is
 * picked up and an uninstalled one throws at the call.
 *
 * Each `id` is a persona's instance ID, `cscb_<key>`, except for a handoff's
 * source get. Keep only the fields the CLI consumes, never saved environment.
 * `directorGet` and `directorStatus` return null for ErrSpawnNotFound alone,
 * recognised by class (`isAdErrorInstance`), and pass every other error (AD
 * unreachable, no Client installed, a call timeout, …) through, so the
 * precheck, teardown or final handoff observation classifies and reports it.
 * `directorReadPane`, `directorPause` and `directorKill` pass every error
 * through, ErrSpawnNotFound included. `directorKill` answers the kill result
 * as given, for the teardown's checked kill.
 * `directorList` makes one `list` filtered by `SERVICE_LABEL` alone and
 * answers its rows, passing every error through, for `clean_restart`'s
 * answer check.
 *
 * `directorGet` and `directorStatus` apply
 * no row-read rule and the CLI installs no latch and no retired-key store, so
 * no read the CLI makes latches a persona or clears a retired-key entry.
 */
export function createDirectorOps(getClient: () => DirectorClient): DirectorOps {
  return {
    directorGet: async (id) => {
      try {
        const r: GetResult = await getClient().get({ instance_id: id })
        return {
          state: r.state, busy_send: r.busy_send, liveness_note: r.liveness_note, launch_started_at: r.launch_started_at,
          agent: r.agent, cwd: r.cwd, labels: r.labels, session_id: r.session_id,
        }
      } catch (err) {
        if (isAdErrorInstance(err, ErrSpawnNotFound)) return null
        throw err
      }
    },
    directorReadPane: async (id, nLines) => {
      await getClient().readPane({ instance_id: id, n_lines: nLines })
    },
    directorStatus: async (id) => {
      try {
        const r = await getClient().status({ instance_id: id })
        return { state: r.state, launch_started_at: r.launch_started_at }
      } catch (err) {
        if (isAdErrorInstance(err, ErrSpawnNotFound)) return null
        throw err
      }
    },
    directorPause: async (id, onlyIfWaiting = true) => {
      const client = getClient()
      // stop-bots admits older binaries. Unknown versions also fail the existing
      // feature guard: retain their plain pause without probing or flag retries.
      const conditional = meetsAdFeatureVersion(client.binaryVersion, COVERED_RECONNECT_MIN_VERSION)
      await client.pause({ instance_id: id, ...(conditional && onlyIfWaiting ? { only_if_waiting: true } : {}) })
    },
    // The kill's parameters are the instance ID alone, never
    // `include_finished`. The result is answered as
    // given and every error passes through, ErrSpawnNotFound included: the
    // teardown's checked kill reads both, and a result with no `kill_sent`
    // field is a plain success there. This defensive
    // result handling does not bypass the client's 0.12.0 binary minimum.
    directorKill: async (id) => {
      return getClient().kill({ instance_id: id })
    },
    // The service label is the only filter: no state filter, no other label
    //. Every error passes through; the answer check counts
    // each as a failed try.
    directorList: async () => {
      const r = await getClient().list({ label: [SERVICE_LABEL] })
      return r.spawns
    },
  }
}

// ---------------------------------------------------------------------------
// Production agent-director client initialization
// ---------------------------------------------------------------------------

/**
 * The production `initClient`: installs the agent-director Client
 * singleton through the non-exiting startup gate, `runStartupGate`, which
 * performs Client.create() + setClient() and returns a typed outcome. The
 * client is built with `callTimeoutMs` as its call timeout.
 * The caller's `gateOptions` go to the gate as they are:
 * without any it runs the whole gate, CSCB's Phase 1 floor included, as for
 * clean_restart; `stop --stop-bots` passes the option that leaves the floor
 * out, and the client's own too-old refusal still fails the gate. On
 * failure it throws {@link StartupGateFailedError} with the outcome's class
 * label, message and refusal kind, so the caller (clean_restart /
 * `stop --stop-bots`) exits loudly rather than silently skipping teardown.
 * `gateDeps` overrides the gate's seams (tests); production passes none.
 */
export async function initProductionClient(
  callTimeoutMs: number,
  gateOptions?: InitClientGateOptions,
  gateDeps?: Partial<StartupGateDeps>,
): Promise<void> {
  const outcome = await runStartupGate(gateDeps, { ...gateOptions, callTimeoutMs })
  if (!outcome.ok) {
    throw new StartupGateFailedError(outcome.classLabel, outcome.message, outcome.refusalKind)
  }
}

// ---------------------------------------------------------------------------
// Top-level entry point
// ---------------------------------------------------------------------------

if (import.meta.main) {
  scrubProcessEnv(process.env, { keepDaemonMarker: true })
  const subcommand = process.argv[2]
  // Only start needs to inspect the marker; other commands may call agent-director.
  if (subcommand !== 'start') delete process.env['_CLI_DAEMON_CHILD']

  if (
    subcommand !== 'start' &&
    subcommand !== 'stop' &&
    subcommand !== 'clean_restart' &&
    subcommand !== 'credentials' &&
    subcommand !== CLEAR_LATCH_COMMAND &&
    subcommand !== ABANDON_MESSAGE_COMMAND
  ) {
    for (const line of CLI_USAGE_LINES) console.error(line)
    process.exit(1)
  }

  const directorOps = createDirectorOps(getClient)

  const realDeps: CliDeps = {
    spawnSync: (cmd, args, env) => spawnSync(cmd, args, { stdio: 'ignore', env }),
    spawnDaemon: (cmd, args, opts) => spawn(cmd, args, opts),
    openLogAppend: (path) => openSync(path, 'a'),
    closeFd: (fd) => closeSync(fd),
    initLogging,
    appendCleanRestartLine: appendLogLine,
    existsSync,
    readFileSync: (path) => readFileSync(path, 'utf-8'),
    fileSize,
    readFileFrom,
    now: () => Date.now(),
    sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
    unlinkSync,
    isProcessRunning,
    kill: (pid, signal) => process.kill(pid, signal as NodeJS.Signals),
    // the new default state directory, except between an upgrade and
    // the server's first start on it, while the configuration (and perhaps
    // a running old server's PID file) is still in the old one: then that
    // directory, so `start` finds the config, `stop`/`clean_restart`
    // reach the old server, and nothing acts on an empty new folder. The
    // server's start does the move (state-dir-migration.ts).
    resolveStateDir: () => resolveCliStateDir(),
    resolveConfigPath: () => resolveCliConfigPath(),
    startServer: async () => { const { main } = await import('./server.ts'); return main() },
    exit: (code) => process.exit(code),
    loadConfig: (path) => readAppliedPersonaConfig(path),
    loadConfigFile: (path) => loadPersonaConfig(path),
    runCredentialsScript,
    // install the AD Client singleton via the non-exiting startup gate
    // before the precheck and teardown, with the configuration's call timeout
    // and the caller's gate options.
    initClient: (callTimeoutMs, gateOptions) => initProductionClient(callTimeoutMs, gateOptions),
    directorClient: getClient,
    directorGet: directorOps.directorGet,
    directorReadPane: directorOps.directorReadPane,
    directorStatus: directorOps.directorStatus,
    directorPause: directorOps.directorPause,
    directorKill: directorOps.directorKill,
    directorList: directorOps.directorList,
    // the teardown's server.log lines and startup-errors.log
    // entries, in the state directory the server uses, the entries with no
    // copy on fd 2.
    appendServerLogLine: (line, at) => appendLogLine(join(resolveCliStateDir(), 'server.log'), line, at),
    recordStartupErrorEntry: (classLabel, message) =>
      recordStartupError(classLabel, message, undefined, { logDir: resolveCliStateDir(), omitStderr: true }),
    // clear-latch's one request to 127.0.0.1, with no timeout of its own.
    dialClearLatch: (port, persona) => dialClearLatch(port, persona),
    dialNamedRestart: (port, key, fromAgent) => dialNamedRestart(port, key, undefined, fromAgent),
    dialNamedRelaunch: (port, key) => dialNamedRelaunch(port, key),
    dialAbandonMessage: (port, persona, ts) => dialAbandonMessage(port, persona, ts),
  }

  const cli = createCli(realDeps)

  if (subcommand === 'start') {
    cli.start().catch((err) => {
      console.error('[slack] Fatal:', err)
      process.exit(1)
    })
  } else if (subcommand === 'stop') {
    const stopBots = process.argv.slice(3).includes('--stop-bots')
    cli.stop({ stopBots }).catch((err) => {
      console.error('[slack] Fatal:', err)
      process.exit(1)
    })
  } else if (subcommand === 'credentials') {
    cli.credentials(process.argv.slice(3)).catch((err) => {
      console.error('[slack] Fatal:', err)
      process.exit(1)
    })
  } else if (subcommand === ABANDON_MESSAGE_COMMAND) {
    cli.abandonMessage(process.argv.slice(3)).catch((err) => {
      console.error(abandonMessageFailedLine(describeThrownValue(err)))
      process.exit(1)
    })
  } else if (subcommand === CLEAR_LATCH_COMMAND) {
    cli.clearLatch(process.argv.slice(3)).catch((err) => {
      console.error('[slack] Fatal:', err)
      process.exit(1)
    })
  } else {
    cli.clean_restart(process.argv.slice(3)).catch((err) => {
      console.error('[slack] Fatal:', err)
      process.exit(1)
    })
  }
}
