/**
 * ad-settings.ts — agent-director's timing settings, read the way
 * agent-director reads them.
 *
 * Scope: the settings file's path (defined in `src/ad-config-file.ts`),
 * table and key names, the defaults and minimums, the read with
 * agent-director's rule, the values in effect and
 * `[pause] timeout_seconds` and `[state] settle_ms`; the waits derived from the
 * values in effect (G, the alert threshold and B), their whole-minute
 * rendering for notices, and the never-early wait helper that arms a derived
 * wait on an injected clock; agent-director's verb ceilings
 * (agent-director contract), the need CSCB's call timeout must exceed, and the startup
 * check that warns when `agent_director_call_timeout_ms` does not exceed it
 * The need's 15 s margin is named here and nowhere else in
 * `src/`. The nine `[tmux]` defaults,
 * `[pause] timeout_seconds`'s 30 s and the three minimums are named here and
 * nowhere else: no other module in `src/` defines one, and no CSCB wait
 * holds one as a fixed value.
 *
 * agent-director offers no interface that reports its effective timing
 * values, so CSCB reads `~/.config/agent-director/config.toml` itself, under the
 * server process's absolute, nonempty `process.env.HOME` at read time.
 * The file is parsed only with `smol-toml`, integers as `BigInt`, so a TOML
 * integer is told apart from a float such as `60.0` or `6e1`; CSCB never
 * parses TOML by hand. Unbounded values are kept as the `bigint` read;
 * settle_ms is range-checked before its exact conversion to a number.
 *
 * agent-director's rule, applied to the whole read:
 * - a missing file gives every default; a missing key, or 0, gives that
 *   key's default;
 * - a read is refused when the file exists but cannot be read (a directory,
 *   a non-regular file, over the 64 KiB cap, a permission or I/O error, a
 *   path component that is not a directory) or parsed as TOML, when `tmux`
 *   is not a table, or when one of the nine keys holds a value that is not a
 *   TOML integer, holds a negative value, holds a value above
 *   {@link AD_SETTING_INTEGER_MAX}, or has an effective value below
 *   its minimum ({@link AD_SETTING_MINIMUMS}; the grace period's minimum
 *   comes from the read's effective `create_timeout_ms` and
 *   `pipe_close_wait_ms`, a refused value of either counting as its
 *   default);
 * - other keys and tables are ignored; a misspelt key leaves its default in
 *   force.
 * `[pause] timeout_seconds` is 30 s when the file or the key is missing; a
 * positive TOML integer up to {@link AD_SETTING_INTEGER_MAX} is used as given;
 * any other value (0 included), or a `pause` that is not a table, is "not
 * used" and never refuses the read.
 * `[state] settle_ms` is 0 when the file, table or key is missing, and a
 * whole integer from 0 to 60000 otherwise. An invalid value or non-table
 * `state` makes only settle_ms unknown, without refusing the other settings.
 *
 * An accepted read logs the nine `[tmux]` values in effect at the reader's
 * first accepted read and at each accepted read that changes them
 * ({@link buildAdSettingsValuesLine}); a change of
 * `[pause] timeout_seconds` alone logs nothing. A refused read changes no
 * value in effect: the reader keeps the values of
 * its last accepted read (tmux/pause defaults and unknown settle_ms at
 * startup) and writes one log line
 * per run of refused reads, at the first refused read after start or after
 * an accepted read ({@link buildAdSettingsRefusedReadLine}). The read raises
 * no outage, records no startup error and posts nothing: agent-director's
 * own `ErrConfigMalformed` answers decide that. No log line
 * or reason carries the parser's message, file text or a string value: a
 * parse failure is reported by position only, a read failure by its errno
 * code, a wrong-typed value by its kind.
 *
 * The file is read through `readPersonaConfigBytes` (`src/config.ts`), the
 * stat-first, size-capped reader, so a FIFO or a device at the path never
 * hangs a read.
 *
 * When: `main()` (`src/server.ts`) calls {@link installAdSettings} once,
 * after the startup gate passes and the start has resolved its
 * configuration, before the start pass. It does the startup read and
 * registers the re-read on the version re-check's tick hook
 * (`onAdVersionRecheckTick`, `src/ad-version-gate.ts`), so the file is read
 * again at each 120 s tick, whatever `health_check_interval` is, and never
 * after that re-check's dispose. The read arms no timer of its own; the only
 * timers this module arms are those of {@link armNeverEarlyWait}, on the
 * clock its caller passes.
 *
 * The derived waits, in milliseconds:
 * - G, the grace period, is `pending_grace_seconds`;
 * - the alert threshold is the longer of `stopping_window_seconds` and
 *   `starting_session_seconds`, plus {@link AD_ALERT_THRESHOLD_ADDEND_SECONDS};
 * - B, CSCB's launch bound, is the later of {@link DIALOG_READY_TIMEOUT_MS}
 *   (the dialog approver's 300 s cap) and G plus
 *   {@link AD_LAUNCH_BOUND_GRACE_ADDEND_SECONDS}.
 * At agent-director's defaults they are 60 s, 360 s and 300 s. Each is
 * computed exactly from the `bigint` values; a result is a millisecond
 * `number` only when it is at most `Number.MAX_SAFE_INTEGER`, and otherwise
 * {@link AD_WAIT_NEVER_ENDS} (`Infinity`), never a rounded-down number. So a
 * consumer compares the time elapsed with the wait (`elapsed >= wait`) at the
 * moment it checks, and a wait too long for a number never ends early. The
 * accessors ({@link adGraceMsInEffect}, {@link adAlertThresholdMsInEffect},
 * {@link adLaunchBoundMsInEffect}) read the values in effect each time they
 * are called; nothing keeps a copy from the start. A timer longer than
 * `MAX_TIMER_DELAY_MS` (`src/persona-retry-schedule.ts`) fires almost at
 * once, so a consumer that arms a derived wait uses
 * {@link armNeverEarlyWait}, which arms timers no longer than that and runs
 * its callback only once the clock has reached the deadline. Given an
 * accessor rather than a number, it reads the wait in effect again at every
 * timer fire, so a value raised while the wait is armed never ends it early.
 *
 * The ceilings and the need are computed exactly from the
 * `bigint` values in effect, in milliseconds ({@link adVerbCeilingsMs},
 * {@link adCallTimeoutNeed}): the need is the largest ceiling among the verbs
 * CSCB calls (every verb but `expire`; `pause` with its configured wait) plus
 * {@link AD_CALL_TIMEOUT_NEED_MARGIN_MS}, 54 s at the defaults. `main()`
 * (through `src/server.ts`'s start step) runs {@link checkAdCallTimeoutAtStartup}
 * once per start, right after {@link installAdSettings} and before the start
 * pass, never on the 120 s tick: it writes at most one warning line, when the
 * setting is at or below the need or `[pause] timeout_seconds` holds a value
 * that is not used, and never stops the start or changes a value.
 *
 * No side effects at import: nothing is read, armed or logged until
 * {@link installAdSettings}, a reader's `read()`,
 * {@link checkAdCallTimeoutAtStartup} or {@link armNeverEarlyWait} runs. The
 * module makes no agent-director call.
 * It imports neither the agent-director package nor the client,
 * outage-state, notifier or Slack modules.
 *
 * SPDX-License-Identifier: MIT
 */

import { isAbsolute, join } from 'node:path'

import { parse, TomlError } from 'smol-toml'

import { AD_CONFIG_FILE_DISPLAY_NAME, AD_SETTINGS_RELATIVE_PATH } from './ad-config-file.ts'
import { onAdVersionRecheckTick, PHASE1_RUNBOOK_DOC, PHASE1_RUNBOOK_SECTION_TITLE } from './ad-version-gate.ts'
import {
  FILE_TOO_LARGE_CODE,
  MAX_RELOAD_FILE_SIZE_TEXT,
  PersonaConfigReadError,
  readPersonaConfigBytes,
  type PersonaConfigFs,
  type ServerSettings,
} from './config.ts'
import type { PersonaConnectionClock } from './persona-connections.ts'
import { MAX_TIMER_DELAY_MS } from './persona-retry-schedule.ts'

// ---------------------------------------------------------------------------
// Names, defaults and minimums
// ---------------------------------------------------------------------------

/** The settings file's path relative to a home directory (`src/ad-config-file.ts`). */
export { AD_SETTINGS_RELATIVE_PATH }

/** The table that holds the nine timing keys. */
export const AD_TMUX_TABLE = 'tmux'

/** The table that holds `timeout_seconds`, `pause`'s configured wait. */
export const AD_PAUSE_TABLE = 'pause'

/** `pause`'s configured wait, in {@link AD_PAUSE_TABLE}. */
export const AD_PAUSE_TIMEOUT_KEY = 'timeout_seconds'

/** AD's documented upper bound, in docs/configuration.md#settle-time-state
 * (0.18.8 and 0.19.0): whole milliseconds from 0 to 60000, missing is 0.
 * Use this bound as the wait when the configured settle time is unknown.
 */
export const AD_STATE_SETTLE_MAX_MS = 60_000

/** The nine `[tmux]` keys, in the fixed order the rule checks them. */
export const AD_TMUX_KEYS = [
  'pending_grace_seconds',
  'stopping_window_seconds',
  'starting_session_seconds',
  'sweep_budget_seconds',
  'query_timeout_ms',
  'action_timeout_ms',
  'create_timeout_ms',
  'pipe_close_wait_ms',
  'kill_exit_wait_ms',
] as const

/** One of the nine `[tmux]` keys. */
export type AdTmuxKey = (typeof AD_TMUX_KEYS)[number]

/** A value for each of the nine `[tmux]` keys, as read (seconds or milliseconds, by the key's suffix). */
export type AdTmuxValues = Readonly<Record<AdTmuxKey, bigint>>

/** The defaults: the nine `[tmux]` keys and `[pause] timeout_seconds`, laid out as the file's tables. */
export interface AdSettingsDefaults {
  readonly tmux: AdTmuxValues
  readonly pause: { readonly timeout_seconds: bigint }
}

/** agent-director's defaults. */
export const DEFAULT_AD_SETTINGS: AdSettingsDefaults = Object.freeze({
  tmux: Object.freeze({
    pending_grace_seconds: 60n,
    stopping_window_seconds: 90n,
    starting_session_seconds: 300n,
    sweep_budget_seconds: 15n,
    query_timeout_ms: 1500n,
    action_timeout_ms: 2000n,
    create_timeout_ms: 5000n,
    pipe_close_wait_ms: 100n,
    // The 0.11.0 release's default: its release notes list the
    // key under the `[tmux]` settings, and its value is `DefaultKillExitWaitMs`
    // in agent-director's `internal/config/tmux.go` at tag `v0.11.0`, measured
    // (the slowest exit after a pane kill, 603 ms).
    kill_exit_wait_ms: 5000n,
  }),
  pause: Object.freeze({ timeout_seconds: 30n }),
})

/** The minimums: two fixed ones, and the grace period's floor and addend. */
export interface AdSettingMinimums {
  readonly starting_session_seconds: bigint
  readonly stopping_window_seconds: bigint
  /** `pending_grace_seconds`: the larger of `floor` and ⌈(create_timeout_ms + pipe_close_wait_ms) / 1000⌉ + `addend`. */
  readonly pending_grace_seconds: { readonly floor: bigint; readonly addend: bigint }
}

/** agent-director's minimums; the six other keys have none. */
export const AD_SETTING_MINIMUMS: AdSettingMinimums = Object.freeze({
  starting_session_seconds: 60n,
  stopping_window_seconds: 30n,
  pending_grace_seconds: Object.freeze({ floor: 30n, addend: 20n }),
})

/**
 * The largest integer agent-director can hold in a setting: 2^63 - 1, the
 * top of Go's `int64` (the nine `[tmux]` fields) and of Go's `int` on its
 * 64-bit builds (`[pause] timeout_seconds`). agent-director's TOML parser
 * refuses the whole file for a larger integer; `smol-toml` reads one as a
 * `BigInt`, so CSCB checks the bound itself: a `[tmux]` value above it
 * refuses the read, a `[pause] timeout_seconds` above it is not used.
 */
export const AD_SETTING_INTEGER_MAX = 2n ** 63n - 1n

const MS_PER_SECOND = 1000n

/** ⌈n / d⌉ for any integer `n` and a positive `d`, exactly. */
function ceilDiv(n: bigint, d: bigint): bigint {
  const q = n / d
  return n % d > 0n ? q + 1n : q
}

/**
 * The grace period's minimum, in seconds, from a `create_timeout_ms` and a
 * `pipe_close_wait_ms`: the larger of 30 and
 * ⌈(create_timeout_ms + pipe_close_wait_ms) / 1000⌉ + 20. Exact for any
 * integer (30 at the defaults; 61 with `create_timeout_ms` 40000).
 */
export function pendingGraceMinimumSeconds(createTimeoutMs: bigint, pipeCloseWaitMs: bigint): bigint {
  const { floor, addend } = AD_SETTING_MINIMUMS.pending_grace_seconds
  const fromTimers = ceilDiv(createTimeoutMs + pipeCloseWaitMs, MS_PER_SECOND) + addend
  return fromTimers > floor ? fromTimers : floor
}

// ---------------------------------------------------------------------------
// The values in effect
// ---------------------------------------------------------------------------

/**
 * `[pause] timeout_seconds` as read: used (a positive integer, or the 30 s
 * default when the file, the table or the key is missing), or not used.
 * `found` describes what was there without its text: an integer as given
 * (`0`, `-5`), an integer above {@link AD_SETTING_INTEGER_MAX} only as
 * `an integer too large for agent-director`, otherwise only the value's kind
 * (`a string`, `a float`, …), or, for a `pause` that is not a table, that
 * kind in place of the table.
 */
export type AdPauseTimeout =
  | { readonly kind: 'used'; readonly seconds: bigint }
  | { readonly kind: 'not-used'; readonly found: string }

/** The settings CSCB acts on: tmux timings, pause timeout and state settling. */
export interface AdSettingsInEffect {
  readonly tmux: AdTmuxValues
  readonly pauseTimeout: AdPauseTimeout
  /** `[state] settle_ms`, exactly in 0..60000; undefined means unknown. */
  readonly settleMs?: number
}

/** AD's defaults after an accepted missing-file read, including settling off. */
export const DEFAULT_AD_SETTINGS_IN_EFFECT: AdSettingsInEffect = Object.freeze({
  tmux: DEFAULT_AD_SETTINGS.tmux,
  pauseTimeout: Object.freeze({ kind: 'used', seconds: DEFAULT_AD_SETTINGS.pause.timeout_seconds }),
  settleMs: 0,
})

// A refused first read cannot establish that AD has settling disabled.
// Unlike the tmux defaults, a guessed zero could authorize a false latch.
const INITIAL_AD_SETTINGS_IN_EFFECT: AdSettingsInEffect = Object.freeze({
  ...DEFAULT_AD_SETTINGS_IN_EFFECT,
  settleMs: undefined,
})

/** One read's outcome: accepted with the values it gives, or refused with a token-free reason. */
export type AdSettingsReadOutcome =
  | { readonly kind: 'accepted'; readonly values: AdSettingsInEffect }
  | { readonly kind: 'refused'; readonly reason: string }

// ---------------------------------------------------------------------------
// The read and the rule
// ---------------------------------------------------------------------------

/** A parsed TOML table: an object that is neither an array nor a date. */
function isTomlTable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
}

/** A value's kind, never its text: `a string`, `a float`, `an array`, … */
function describeValueKind(value: unknown): string {
  if (typeof value === 'bigint') return 'an integer'
  if (typeof value === 'number') return 'a float'
  if (typeof value === 'string') return 'a string'
  if (typeof value === 'boolean') return 'a boolean'
  if (Array.isArray(value)) return 'an array'
  if (value instanceof Date) return 'a date or time'
  if (isTomlTable(value)) return 'a table'
  return 'a value of another kind'
}

/** A key's own value in a parsed table, or `undefined` when the table does not hold the key itself. */
function ownValue(table: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(table, key) ? table[key] : undefined
}

/** What a read failure of the file is, from its errno code only (never the error's message). */
function readFailureReason(code: string | undefined): string {
  if (code === FILE_TOO_LARGE_CODE) return `it is larger than the ${MAX_RELOAD_FILE_SIZE_TEXT} limit`
  return `it cannot be read${code !== undefined ? ` (${code})` : ''}`
}

/** A parse failure, by position only: never the parser's message or the file's text. */
function parseFailureReason(failure: TomlError | undefined): string {
  if (failure !== undefined && Number.isInteger(failure.line) && Number.isInteger(failure.column)) {
    return `it is not valid TOML (at line ${failure.line}, column ${failure.column})`
  }
  return 'it is not valid TOML'
}

/** One `[tmux]` key as read: its effective value, and the rule its value breaks, if any. */
interface TmuxKeyRead {
  readonly effective: bigint
  readonly given: 'missing' | 'zero' | 'set'
  readonly problem?: string
}

/** One key's value under the rule: missing or 0 gives the default; not an integer, negative or above {@link AD_SETTING_INTEGER_MAX} is a problem (its default counts as effective). */
function readTmuxKey(table: Record<string, unknown> | undefined, key: AdTmuxKey): TmuxKeyRead {
  const fallback = DEFAULT_AD_SETTINGS.tmux[key]
  const value = table === undefined ? undefined : ownValue(table, key)
  if (value === undefined) return { effective: fallback, given: 'missing' }
  if (typeof value !== 'bigint') {
    return { effective: fallback, given: 'set', problem: `[${AD_TMUX_TABLE}] ${key} is not an integer (it is ${describeValueKind(value)})` }
  }
  if (value < 0n) return { effective: fallback, given: 'set', problem: `[${AD_TMUX_TABLE}] ${key} is ${value}, a negative value` }
  if (value > AD_SETTING_INTEGER_MAX) {
    return { effective: fallback, given: 'set', problem: `[${AD_TMUX_TABLE}] ${key} is too large for agent-director` }
  }
  if (value === 0n) return { effective: fallback, given: 'zero' }
  return { effective: value, given: 'set' }
}

/** How a key's effective value came about, for a minimum's reason. */
function describeEffective(key: AdTmuxKey, read: TmuxKeyRead): string {
  if (read.given === 'missing') return `[${AD_TMUX_TABLE}] ${key} is missing, so its default ${read.effective} applies`
  if (read.given === 'zero') return `[${AD_TMUX_TABLE}] ${key} is 0, so its default ${read.effective} applies`
  return `[${AD_TMUX_TABLE}] ${key} is ${read.effective}`
}

/** The minimum rule for one key, over the read's effective values: the reason it breaks, if any. */
function minimumProblem(key: AdTmuxKey, reads: Readonly<Record<AdTmuxKey, TmuxKeyRead>>): string | undefined {
  const read = reads[key]
  if (key === 'starting_session_seconds' || key === 'stopping_window_seconds') {
    const minimum = AD_SETTING_MINIMUMS[key]
    return read.effective < minimum ? `${describeEffective(key, read)}, below its minimum of ${minimum}` : undefined
  }
  if (key === 'pending_grace_seconds') {
    const create = reads.create_timeout_ms.effective
    const pipe = reads.pipe_close_wait_ms.effective
    const minimum = pendingGraceMinimumSeconds(create, pipe)
    if (read.effective >= minimum) return undefined
    return `${describeEffective(key, read)}, below its minimum of ${minimum}, which create_timeout_ms ${create} and pipe_close_wait_ms ${pipe} set`
  }
  return undefined
}

/** `[pause] timeout_seconds` under its own rule; it never refuses the read. */
function readPauseTimeout(root: Record<string, unknown>): AdPauseTimeout {
  const table = ownValue(root, AD_PAUSE_TABLE)
  if (table === undefined) return DEFAULT_AD_SETTINGS_IN_EFFECT.pauseTimeout
  if (!isTomlTable(table)) return { kind: 'not-used', found: `${describeValueKind(table)} in place of the [${AD_PAUSE_TABLE}] table` }
  const value = ownValue(table, AD_PAUSE_TIMEOUT_KEY)
  if (value === undefined) return DEFAULT_AD_SETTINGS_IN_EFFECT.pauseTimeout
  if (typeof value === 'bigint') {
    if (value > AD_SETTING_INTEGER_MAX) return { kind: 'not-used', found: 'an integer too large for agent-director' }
    return value > 0n ? { kind: 'used', seconds: value } : { kind: 'not-used', found: `${value}` }
  }
  return { kind: 'not-used', found: describeValueKind(value) }
}

/** An invalid state setting leaves its wait unknown, without refusing tmux/pause. */
function readStateSettleMs(root: Record<string, unknown>): number | undefined {
  const table = ownValue(root, 'state')
  if (table === undefined) return 0
  if (!isTomlTable(table)) return undefined
  const value = ownValue(table, 'settle_ms')
  if (value === undefined) return 0
  if (typeof value !== 'bigint' || value < 0n || value > BigInt(AD_STATE_SETTLE_MAX_MS)) return undefined
  return Number(value)
}

/** agent-director's rule over a parsed file: the values it gives, or the first rule broken, in key order. */
function applyAdSettingsRule(root: Record<string, unknown>): AdSettingsReadOutcome {
  const tmux = ownValue(root, AD_TMUX_TABLE)
  if (tmux !== undefined && !isTomlTable(tmux)) {
    return { kind: 'refused', reason: `[${AD_TMUX_TABLE}] is not a table (it is ${describeValueKind(tmux)})` }
  }
  const reads = Object.fromEntries(AD_TMUX_KEYS.map((key) => [key, readTmuxKey(tmux, key)])) as Record<AdTmuxKey, TmuxKeyRead>
  for (const key of AD_TMUX_KEYS) {
    const problem = reads[key].problem ?? minimumProblem(key, reads)
    if (problem !== undefined) return { kind: 'refused', reason: problem }
  }
  const values = Object.freeze(Object.fromEntries(AD_TMUX_KEYS.map((key) => [key, reads[key].effective]))) as AdTmuxValues
  return { kind: 'accepted', values: Object.freeze({ tmux: values, pauseTimeout: readPauseTimeout(root), settleMs: readStateSettleMs(root) }) }
}

/** Decodes the file's bytes as strict UTF-8: a byte sequence that is not UTF-8 is refused, never replaced. */
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

/** One read of the file at `path`, under the rule. Never throws. */
function readAdSettingsFile(path: string, fs: Partial<PersonaConfigFs> | undefined): AdSettingsReadOutcome {
  let bytes: Buffer
  try {
    bytes = readPersonaConfigBytes(path, fs, { uncapped: false })
  } catch (err) {
    const code = err instanceof PersonaConfigReadError ? err.code : undefined
    if (code === 'ENOENT') return { kind: 'accepted', values: DEFAULT_AD_SETTINGS_IN_EFFECT }
    return { kind: 'refused', reason: readFailureReason(code) }
  }
  let text: string
  try {
    text = UTF8_DECODER.decode(bytes)
  } catch {
    return { kind: 'refused', reason: 'it is not valid UTF-8' }
  }
  let root: Record<string, unknown>
  try {
    root = parse(text, { integersAsBigInt: true, useLegacyDate: true })
  } catch (err) {
    return { kind: 'refused', reason: parseFailureReason(err instanceof TomlError ? err : undefined) }
  }
  return applyAdSettingsRule(root)
}

// ---------------------------------------------------------------------------
// The reader: the values in effect and the refused-read run
// ---------------------------------------------------------------------------

/** The prefix of every line this module logs. */
export const AD_SETTINGS_LOG_PREFIX = '[slack] agent-director settings:'

/** A `[tmux]` key's unit, from its name's suffix: `s` for a `_seconds` key, `ms` for a `_ms` key. */
export function adTmuxKeyUnit(key: AdTmuxKey): 's' | 'ms' {
  return key.endsWith('_seconds') ? 's' : 'ms'
}

/**
 * The values line: the nine `[tmux]` values in
 * effect, written at the reader's first accepted read and at each later
 * accepted read whose nine values differ from those in effect:
 *
 * [slack] agent-director settings: the [tmux] values in effect from "<path>": pending_grace_seconds 60 s, stopping_window_seconds 90 s, starting_session_seconds 300 s, sweep_budget_seconds 15 s, query_timeout_ms 1500 ms, action_timeout_ms 2000 ms, create_timeout_ms 5000 ms, pipe_close_wait_ms 100 ms, kill_exit_wait_ms 5000 ms
 *
 * The keys come in {@link AD_TMUX_KEYS}' order, each with its unit
 * ({@link adTmuxKeyUnit}). The line holds the path and the nine integers
 * only: no file text, no string value and no token. `[pause]
 * timeout_seconds` is not on it. Pure.
 */
export function buildAdSettingsValuesLine(path: string, values: AdTmuxValues): string {
  const listed = AD_TMUX_KEYS.map((key) => `${key} ${values[key]} ${adTmuxKeyUnit(key)}`).join(', ')
  return `${AD_SETTINGS_LOG_PREFIX} the [${AD_TMUX_TABLE}] values in effect from "${path}": ${listed}`
}

/** Whether two sets of the nine `[tmux]` values are equal, key by key. */
function sameTmuxValues(a: AdTmuxValues, b: AdTmuxValues): boolean {
  return AD_TMUX_KEYS.every((key) => a[key] === b[key])
}

/**
 * The one line of a run of refused reads, written at the
 * first refused read after start or after an accepted read:
 *
 * [slack] agent-director settings: the read of "<path>" was refused: <reason>; <kept> stay in effect until a read is accepted
 *
 * `<kept>` is `the defaults` when no read has been accepted since start, and
 * `the values of the last accepted read` otherwise. `<reason>` is the
 * reader's token-free reason.
 */
export function buildAdSettingsRefusedReadLine(path: string, reason: string, hadAcceptedRead: boolean): string {
  const kept = hadAcceptedRead ? 'the values of the last accepted read' : 'the defaults'
  return `${AD_SETTINGS_LOG_PREFIX} the read of "${path}" was refused: ${reason}; ${kept} stay in effect until a read is accepted`
}

/** The reader's dependencies. */
export interface AdSettingsReaderDeps {
  /** The home directory, read at each read. Production: {@link productionAdSettingsHome}. */
  home: () => string
  /** Overrides for the stat-first reader's file-system calls (`readPersonaConfigBytes`); unset ones use the real file system. */
  fs?: Partial<PersonaConfigFs>
  /** The server log. */
  log: (line: string) => void
}

/** A reader of agent-director's settings file, holding the values in effect. */
export interface AdSettingsReader {
  /**
   * Read the file once, apply the rule and answer the outcome. An accepted
   * read replaces the values in effect and ends a run of refused reads; it
   * writes the values line ({@link buildAdSettingsValuesLine}) when it is the
   * reader's first accepted read or its nine `[tmux]` values differ from
   * those in effect, and none otherwise (a change of `[pause]
   * timeout_seconds` alone writes none). A refused read changes nothing and
   * writes the run's line if it is the run's first. Never throws.
   */
  read(): AdSettingsReadOutcome
  /** Last accepted values; before one, tmux/pause defaults and unknown settle_ms. */
  valuesInEffect(): AdSettingsInEffect
}

/** The server's HOME at read time, as the client finds it: an absolute, nonempty `process.env.HOME`. */
export function productionAdSettingsHome(): string {
  const home = process.env.HOME
  if (!home || !isAbsolute(home)) throw new Error('agent-director requires an absolute HOME')
  return home
}

/** An uncached, silent read for one actual spawn; timing-reader state is unrelated. */
export function readAdDisableAskUser(
  deps: Partial<Pick<AdSettingsReaderDeps, 'home' | 'fs'>> = {},
): boolean {
  try {
    const home = (deps.home ?? productionAdSettingsHome)()
    if (!home || !isAbsolute(home)) return false
    const bytes = readPersonaConfigBytes(join(home, AD_SETTINGS_RELATIVE_PATH), deps.fs, { uncapped: false })
    const root = parse(UTF8_DECODER.decode(bytes), { integersAsBigInt: true, useLegacyDate: true })
    const defaults = ownValue(root, 'defaults')
    return isTomlTable(defaults) && ownValue(defaults, 'disable_ask_user') === true
  } catch {
    return false
  }
}

/** Build a reader over injected dependencies. Reads nothing until `read()`. */
export function createAdSettingsReader(deps: AdSettingsReaderDeps): AdSettingsReader {
  let inEffect: AdSettingsInEffect = INITIAL_AD_SETTINGS_IN_EFFECT
  let hadAcceptedRead = false
  let inRefusedRun = false

  /** One read; `path` is undefined only when the home directory could not be found. */
  function readOnce(): { path: string | undefined; outcome: AdSettingsReadOutcome } {
    let path: string
    try {
      const home = deps.home()
      if (!home || !isAbsolute(home)) throw new Error('agent-director requires an absolute HOME')
      path = join(home, AD_SETTINGS_RELATIVE_PATH)
    } catch {
      return { path: undefined, outcome: { kind: 'refused', reason: 'the home directory cannot be found' } }
    }
    try {
      return { path, outcome: readAdSettingsFile(path, deps.fs) }
    } catch {
      return { path, outcome: { kind: 'refused', reason: 'the read failed unexpectedly' } }
    }
  }

  return {
    read() {
      const { path, outcome } = readOnce()
      if (outcome.kind === 'accepted') {
        const valuesChanged = !hadAcceptedRead || !sameTmuxValues(inEffect.tmux, outcome.values.tmux)
        inEffect = outcome.values
        hadAcceptedRead = true
        inRefusedRun = false
        if (valuesChanged) {
          try {
            deps.log(buildAdSettingsValuesLine(path ?? AD_CONFIG_FILE_DISPLAY_NAME, outcome.values.tmux))
          } catch {
            /* non-critical: the log sink failing changes no value */
          }
        }
        return outcome
      }
      if (!inRefusedRun) {
        inRefusedRun = true
        try {
          deps.log(buildAdSettingsRefusedReadLine(path ?? AD_CONFIG_FILE_DISPLAY_NAME, outcome.reason, hadAcceptedRead))
        } catch {
          /* non-critical: the log sink failing changes no value */
        }
      }
      return outcome
    },
    valuesInEffect() {
      return inEffect
    },
  }
}

// ---------------------------------------------------------------------------
// The module-level install (server.ts)
// ---------------------------------------------------------------------------

/** The installed reader, if any. */
let installedReader: AdSettingsReader | undefined

/** The installed tick listener's unsubscribe, if any. */
let unsubscribeTick: (() => void) | undefined

/**
 * Build the server's reader (production dependencies, unless others are
 * given), run the startup read once, and register the re-read as a listener
 * on the version re-check's tick hook, so the file is read again only at its
 * 120 s ticks (never after its dispose). `main()` calls it once, after the
 * startup gate passes and the start has resolved its configuration, before
 * the start pass. Its outcome never stops the start. A second install is a
 * logged no-op returning the installed reader.
 */
export function installAdSettings(deps: Partial<AdSettingsReaderDeps> = {}): AdSettingsReader {
  const log = deps.log ?? ((line: string) => console.error(line))
  if (installedReader !== undefined) {
    log(`${AD_SETTINGS_LOG_PREFIX} already installed — ignoring the second install`)
    return installedReader
  }
  const reader = createAdSettingsReader({ home: deps.home ?? productionAdSettingsHome, fs: deps.fs, log })
  installedReader = reader
  reader.read()
  unsubscribeTick = onAdVersionRecheckTick(() => {
    reader.read()
  })
  return reader
}

/** Installed values; before installation, tmux/pause defaults and unknown settle_ms. */
export function adSettingsInEffect(): AdSettingsInEffect {
  return installedReader?.valuesInEffect() ?? INITIAL_AD_SETTINGS_IN_EFFECT
}

/** AD's configured settle time, or undefined when the last accepted read cannot establish it. */
export function adSettleMsInEffect(): number | undefined {
  return adSettingsInEffect().settleMs
}

/** Effective settle wait: the known setting, else AD's documented maximum.
 * See AD docs/configuration.md#settle-time-state (0.18.8 and 0.19.0).
 * Reads cached settings only; it neither reads the file nor arms a timer.
 */
export function adSettleWaitMsInEffect(): number {
  return adSettleMsInEffect() ?? AD_STATE_SETTLE_MAX_MS
}

/** @internal Test-only: remove the tick listener and forget the installed reader. */
export function resetAdSettingsForTests(): void {
  unsubscribeTick?.()
  unsubscribeTick = undefined
  installedReader = undefined
  launchBoundFloorMs = DIALOG_READY_TIMEOUT_MS
}

// ---------------------------------------------------------------------------
// The derived waits: G, the alert threshold and B
// ---------------------------------------------------------------------------

/**
 * The dialog approver's cap: how long a fresh spawn may take to leave
 * `pending` while `src/session-manager.ts` auto-dismisses pre-session
 * dialogs (300 000 ms). B's floor: B is never shorter than this.
 */
export const DIALOG_READY_TIMEOUT_MS = 5 * 60_000

/** The alert threshold's addend, in seconds, over the longer of `stopping_window_seconds` and `starting_session_seconds`. */
export const AD_ALERT_THRESHOLD_ADDEND_SECONDS = 60n

/** B's addend, in seconds, over G: B is the later of `DIALOG_READY_TIMEOUT_MS` and G plus this. */
export const AD_LAUNCH_BOUND_GRACE_ADDEND_SECONDS = 60n

/**
 * A derived wait that never ends: one whose exact length in milliseconds is
 * above `Number.MAX_SAFE_INTEGER`, so no millisecond `number` holds it
 * exactly. `elapsed >= AD_WAIT_NEVER_ENDS` is false for every elapsed time.
 */
export const AD_WAIT_NEVER_ENDS = Number.POSITIVE_INFINITY

const MS_PER_SECOND_NUMBER = 1000
const MS_PER_MINUTE = 60 * MS_PER_SECOND_NUMBER
const MAX_EXACT_MS = BigInt(Number.MAX_SAFE_INTEGER)

/** An exact millisecond count as a `number`, or {@link AD_WAIT_NEVER_ENDS} when a `number` cannot hold it exactly. */
function exactMs(ms: bigint): number {
  return ms <= MAX_EXACT_MS ? Number(ms) : AD_WAIT_NEVER_ENDS
}

/** G in milliseconds, exact, as a `bigint`. */
function graceMsExact(values: AdSettingsInEffect): bigint {
  return values.tmux.pending_grace_seconds * MS_PER_SECOND
}

/** G, the grace period, in milliseconds: `pending_grace_seconds` (60 000 at the defaults), or {@link AD_WAIT_NEVER_ENDS}. */
export function adGraceMs(values: AdSettingsInEffect): number {
  return exactMs(graceMsExact(values))
}

/**
 * The alert threshold in milliseconds: the longer of `stopping_window_seconds`
 * and `starting_session_seconds`, plus {@link AD_ALERT_THRESHOLD_ADDEND_SECONDS}
 * (360 000 at the defaults), or {@link AD_WAIT_NEVER_ENDS}.
 */
export function adAlertThresholdMs(values: AdSettingsInEffect): number {
  const { stopping_window_seconds: stopping, starting_session_seconds: starting } = values.tmux
  const longer = stopping > starting ? stopping : starting
  return exactMs((longer + AD_ALERT_THRESHOLD_ADDEND_SECONDS) * MS_PER_SECOND)
}

/**
 * B, CSCB's launch bound, in milliseconds: the later of
 * `DIALOG_READY_TIMEOUT_MS` and G plus {@link AD_LAUNCH_BOUND_GRACE_ADDEND_SECONDS}
 * (300 000 at the defaults; 360 000 with `pending_grace_seconds` 300), or
 * {@link AD_WAIT_NEVER_ENDS}. `floorMs` is B's floor ({@link DIALOG_READY_TIMEOUT_MS}
 * by default; the test-only override block's `dialog_ready_timeout_ms`,
 * through {@link adLaunchBoundMsInEffect}).
 */
export function adLaunchBoundMs(values: AdSettingsInEffect, floorMs: number = DIALOG_READY_TIMEOUT_MS): number {
  const floor = BigInt(floorMs)
  const fromGrace = graceMsExact(values) + AD_LAUNCH_BOUND_GRACE_ADDEND_SECONDS * MS_PER_SECOND
  return exactMs(fromGrace > floor ? fromGrace : floor)
}

/** G from the values in effect at the moment of the call ({@link adSettingsInEffect}). */
export function adGraceMsInEffect(): number {
  return adGraceMs(adSettingsInEffect())
}

/** The alert threshold from the values in effect at the moment of the call ({@link adSettingsInEffect}). */
export function adAlertThresholdMsInEffect(): number {
  return adAlertThresholdMs(adSettingsInEffect())
}

/**
 * B's floor in effect: {@link DIALOG_READY_TIMEOUT_MS} unless the test-only
 * timer override block (`src/test-timer-overrides.ts`) set another at
 * server start through {@link installLaunchBoundFloorMs}.
 */
let launchBoundFloorMs: number = DIALOG_READY_TIMEOUT_MS

/**
 * Set B's floor for the rest of the process (test-only): called once at
 * server start by `installTestTimerOverrides`, only when the override block
 * sets `dialog_ready_timeout_ms`. The exported {@link DIALOG_READY_TIMEOUT_MS}
 * stays the default and is never changed.
 */
export function installLaunchBoundFloorMs(floorMs: number): void {
  launchBoundFloorMs = floorMs
}

/** B from the values in effect at the moment of the call ({@link adSettingsInEffect}), over B's floor in effect. */
export function adLaunchBoundMsInEffect(): number {
  return adLaunchBoundMs(adSettingsInEffect(), launchBoundFloorMs)
}

/**
 * A duration in milliseconds as whole minutes, rounded down (360 000 gives 6,
 * 359 000 gives 5), for a notice that states a derived value; the notice text
 * owns the word "minutes". {@link AD_WAIT_NEVER_ENDS} gives `Infinity`.
 */
export function wholeMinutes(ms: number): number {
  return Math.floor(ms / MS_PER_MINUTE)
}

// ---------------------------------------------------------------------------
// The never-early wait helper
// ---------------------------------------------------------------------------

/** The clock and timers {@link armNeverEarlyWait} takes: the timer subset of the persona clock type. */
export type NeverEarlyWaitClock = Pick<PersonaConnectionClock, 'now' | 'setTimeout' | 'clearTimeout'>

/**
 * A derived wait's length in milliseconds: a fixed `number`, or a getter that
 * answers the length in effect each time it is called (for example
 * {@link adLaunchBoundMsInEffect}).
 */
export type NeverEarlyWaitLength = number | (() => number)

/**
 * Arm a derived wait of `waitMs` measured from `startMs` (both in the clock's
 * milliseconds), and run `callback` once when the time elapsed since `startMs`
 * has reached the wait in effect. Answers a cancel.
 *
 * `waitMs` is a fixed number or a getter. A getter is called once while
 * arming and again at every timer fire, so each check and each re-arm uses
 * the value in effect at that moment, never a copy from the arm:
 * - When a timer fires, the callback runs only if `clock.now() - startMs` is
 *   at least the wait in effect. The deadline is checked by that comparison,
 *   never by a sum that could round, so a timer that fires early (or a clock
 *   that moves back) never runs the callback before the deadline, and a wait
 *   raised while armed never ends at the old, shorter deadline.
 * - Otherwise the helper arms one timer for the smaller of the time left under
 *   the wait in effect and `MAX_TIMER_DELAY_MS`; while the wait in effect is
 *   {@link AD_WAIT_NEVER_ENDS}, it arms one timer of `MAX_TIMER_DELAY_MS`.
 * - The helper is not told when the getter's value changes. A wait lowered
 *   between fires is seen at the next fire: the callback runs then if the
 *   lowered deadline has passed, and otherwise the next timer ends at the
 *   lowered deadline. So a lowered wait ends no later than the next fire, at
 *   most `MAX_TIMER_DELAY_MS` after it was lowered, and the helper never polls
 *   more often than the waits in effect require.
 * - A getter that answers NaN at a fire (or throws there) is taken as
 *   {@link AD_WAIT_NEVER_ENDS} for that fire: nothing is thrown from the
 *   timer and nothing is logged, and the helper checks again at the next
 *   fire. The getter should answer a number every time; NaN is only caught
 *   at the arm (below).
 * - At most one timer is pending at a time, and none asks for more than
 *   `MAX_TIMER_DELAY_MS`: a runtime timer longer than that fires almost at
 *   once, so a longer wait runs as a chain of timers.
 * - The callback runs at most once, from a timer, never during this call,
 *   even when the deadline has already passed.
 * - A fixed wait of {@link AD_WAIT_NEVER_ENDS} arms no timer and never runs
 *   the callback, since it cannot change. A getter always keeps one timer
 *   pending until the callback runs or the wait is cancelled, even while it
 *   answers {@link AD_WAIT_NEVER_ENDS}, so a later lower value can end it.
 * - The cancel clears the pending timer and stops the wait; calling it again,
 *   or after the callback ran, does nothing. A getter that calls the cancel
 *   while it runs at a fire stops the wait the same way: the callback does
 *   not run and no timer is armed after it.
 *
 * Throws a `RangeError`, before arming anything, for a `startMs` that is not
 * finite, a fixed `waitMs` that is NaN or a getter whose first value (read
 * while arming) is NaN. A getter that throws while arming throws out of this
 * call, before anything is armed.
 */
export function armNeverEarlyWait(
  clock: NeverEarlyWaitClock,
  startMs: number,
  waitMs: NeverEarlyWaitLength,
  callback: () => void,
): () => void {
  if (!Number.isFinite(startMs)) throw new RangeError(`never-early wait: the start must be a finite time, got ${startMs}`)
  const initialWaitMs = typeof waitMs === 'function' ? waitMs() : waitMs
  if (Number.isNaN(initialWaitMs)) throw new RangeError('never-early wait: the wait must be a number of milliseconds, got NaN')

  let handle: unknown
  let armed = false
  let stopped = false

  /** The wait in effect at a fire; NaN or a throw from a getter reads as never-ends. */
  function waitInEffect(): number {
    if (typeof waitMs !== 'function') return waitMs
    let current: number
    try {
      current = waitMs()
    } catch {
      return AD_WAIT_NEVER_ENDS
    }
    return Number.isNaN(current) ? AD_WAIT_NEVER_ENDS : current
  }

  function arm(currentWaitMs: number): void {
    const left = currentWaitMs - (clock.now() - startMs)
    const delay = Math.min(Math.max(Math.ceil(left), 0), MAX_TIMER_DELAY_MS)
    armed = true
    handle = clock.setTimeout(onTimer, delay)
  }

  function onTimer(): void {
    armed = false
    handle = undefined
    if (stopped) return
    const currentWaitMs = waitInEffect()
    // The getter may have called the cancel while it ran.
    if (stopped) return
    if (clock.now() - startMs >= currentWaitMs) {
      stopped = true
      callback()
      return
    }
    arm(currentWaitMs)
  }

  if (typeof waitMs === 'function' || initialWaitMs !== AD_WAIT_NEVER_ENDS) arm(initialWaitMs)

  return () => {
    if (stopped) return
    stopped = true
    if (armed) {
      armed = false
      clock.clearTimeout(handle)
      handle = undefined
    }
  }
}

// ---------------------------------------------------------------------------
// The verb ceilings, the need and the startup call-timeout check
// ---------------------------------------------------------------------------

/**
 * The need's margin over the largest ceiling, in milliseconds: the store's
 * 10 s busy timeout and 5 s for starting the CLI, which the ceilings do not
 * count.
 */
export const AD_CALL_TIMEOUT_NEED_MARGIN_MS = 15_000n

/**
 * The verbs of agent-director's ceiling table (agent-director contract), in table
 * order, each marked with whether CSCB calls it. `spawn-with-reuse` and
 * `plain-spawn` share `resume`'s row (a plain spawn's ceiling includes its
 * pre-spawn scan); `find-missing` and `expire` share the sweep's row. CSCB
 * never calls `expire`, so it never sets the need. A tie between ceilings
 * names the earlier verb in this order, so the launch row's need is set by
 * `resume`; the warning line names that row by all three verbs
 * ({@link AD_LAUNCH_CEILING_VERBS}).
 */
export const AD_CEILING_VERBS = Object.freeze([
  Object.freeze({ verb: 'kill', cscbCalls: true }),
  Object.freeze({ verb: 'read-pane', cscbCalls: true }),
  Object.freeze({ verb: 'send-keys', cscbCalls: true }),
  Object.freeze({ verb: 'pause', cscbCalls: true }),
  Object.freeze({ verb: 'resume', cscbCalls: true }),
  Object.freeze({ verb: 'spawn-with-reuse', cscbCalls: true }),
  Object.freeze({ verb: 'plain-spawn', cscbCalls: true }),
  Object.freeze({ verb: 'find-missing', cscbCalls: true }),
  Object.freeze({ verb: 'expire', cscbCalls: false }),
] as const)

/** One verb of the ceiling table. */
export type AdCeilingVerb = (typeof AD_CEILING_VERBS)[number]['verb']

/** The verbs that share ADSRD launch row; the warning line names that row by all three. */
export const AD_LAUNCH_CEILING_VERBS: readonly AdCeilingVerb[] = Object.freeze(['resume', 'spawn-with-reuse', 'plain-spawn'])

/**
 * The ceiling's name in the warning line: `resume/spawn-with-reuse/plain-spawn`
 * for any verb of the shared launch row, the verb itself otherwise.
 */
function ceilingName(verb: AdCeilingVerb): string {
  return AD_LAUNCH_CEILING_VERBS.includes(verb) ? AD_LAUNCH_CEILING_VERBS.join('/') : verb
}

/** Each verb's ceiling in milliseconds, exact. */
export type AdVerbCeilingsMs = Readonly<Record<AdCeilingVerb, bigint>>

/** The larger of two exact values. */
function maxBigInt(a: bigint, b: bigint): bigint {
  return a > b ? a : b
}

/**
 * Each verb's ceiling in milliseconds (agent-director contract), from the values in
 * effect, with Q, A and C the query, action and create timeouts, W
 * `pipe_close_wait_ms`, E `kill_exit_wait_ms` and B `sweep_budget_seconds`
 * (converted to milliseconds):
 * - `kill`: max(2Q + 2A + E + 4W, 3Q + 2A + 5W)
 * - `read-pane`: 3Q + A + 4W
 * - `send-keys`: 3Q + 2A + 5W
 * - `pause`: 3Q + 2A + 5W, plus `[pause] timeout_seconds` (converted) when it
 *   is used; without it when the value is not used (its wait is unknown)
 * - `resume`, `spawn-with-reuse` and `plain-spawn`: max(Q + C + 2A + 4W, 2Q + C + 3W)
 * - `find-missing` and `expire`: B + Q + W
 * At the defaults: 12.4, 6.9, 9, 39 (9 + 30), 10.9 and 16.6 s. Pure and
 * exact: computed on the `bigint` values, so no value the reader can hold loses
 * precision or wraps.
 */
export function adVerbCeilingsMs(values: AdSettingsInEffect): AdVerbCeilingsMs {
  const {
    query_timeout_ms: q,
    action_timeout_ms: a,
    create_timeout_ms: c,
    pipe_close_wait_ms: w,
    kill_exit_wait_ms: e,
    sweep_budget_seconds: budgetSeconds,
  } = values.tmux
  const sendKeys = 3n * q + 2n * a + 5n * w
  const pauseWait = values.pauseTimeout.kind === 'used' ? values.pauseTimeout.seconds * MS_PER_SECOND : 0n
  const launch = maxBigInt(q + c + 2n * a + 4n * w, 2n * q + c + 3n * w)
  const sweep = budgetSeconds * MS_PER_SECOND + q + w
  return Object.freeze({
    kill: maxBigInt(2n * q + 2n * a + e + 4n * w, sendKeys),
    'read-pane': 3n * q + a + 4n * w,
    'send-keys': sendKeys,
    pause: sendKeys + pauseWait,
    resume: launch,
    'spawn-with-reuse': launch,
    'plain-spawn': launch,
    'find-missing': sweep,
    expire: sweep,
  })
}

/**
 * The need and what sets it: the verb whose ceiling is the largest, or, when
 * `[pause] timeout_seconds` holds a value that is not used, that value
 * (the reader's token-free description of it), since `pause`'s wait is then unknown.
 */
export type AdCallTimeoutNeedSetBy =
  | { readonly kind: 'verb'; readonly verb: AdCeilingVerb }
  | { readonly kind: 'unused-pause-value'; readonly found: string }

/** The call timeout's need, in milliseconds, exact, and what sets it. */
export interface AdCallTimeoutNeed {
  readonly needMs: bigint
  readonly setBy: AdCallTimeoutNeedSetBy
}

/**
 * The call timeout's need: the largest ceiling among the
 * verbs CSCB calls (every verb of {@link AD_CEILING_VERBS} but `expire`),
 * plus {@link AD_CALL_TIMEOUT_NEED_MARGIN_MS}. A tie names the earlier verb in
 * table order. When `[pause] timeout_seconds` holds a value that is not used,
 * `pause` counts without its wait and the need is set by that unused value.
 * 54 s at the defaults, set by `pause`. Pure and exact.
 */
export function adCallTimeoutNeed(values: AdSettingsInEffect): AdCallTimeoutNeed {
  const ceilings = adVerbCeilingsMs(values)
  let largest: { verb: AdCeilingVerb; ms: bigint } | undefined
  for (const { verb, cscbCalls } of AD_CEILING_VERBS) {
    if (!cscbCalls) continue
    if (largest === undefined || ceilings[verb] > largest.ms) largest = { verb, ms: ceilings[verb] }
  }
  // AD_CEILING_VERBS is a fixed, non-empty list of verbs CSCB calls.
  const { verb, ms } = largest!
  const needMs = ms + AD_CALL_TIMEOUT_NEED_MARGIN_MS
  if (values.pauseTimeout.kind === 'not-used') {
    return { needMs, setBy: { kind: 'unused-pause-value', found: values.pauseTimeout.found } }
  }
  return { needMs, setBy: { kind: 'verb', verb } }
}

/** The setting the check sizes; typed against the configuration, so a rename fails the typecheck. */
const CALL_TIMEOUT_SETTING: keyof ServerSettings = 'agent_director_call_timeout_ms'

/**
 * Whether `callTimeoutMs` is at or below `needMs`, exactly. A value that is
 * not a number of milliseconds (NaN) counts as at or below: it gets the
 * warning rather than none.
 */
function isAtOrBelow(callTimeoutMs: number, needMs: bigint): boolean {
  if (Number.isNaN(callTimeoutMs) || callTimeoutMs === Number.NEGATIVE_INFINITY) return true
  if (callTimeoutMs === Number.POSITIVE_INFINITY) return false
  // For an integer need, x <= need exactly when ⌈x⌉ <= need.
  return BigInt(Math.ceil(callTimeoutMs)) <= needMs
}

/**
 * The startup check's warning line, or `undefined` when none
 * is due: one line when `callTimeoutMs` is at or below the need, or when
 * `[pause] timeout_seconds` holds a value that is not used (then the line
 * names that value where it would name the verb, whatever the setting).
 * `<ceiling>` is the verb that sets the need, or, for the launch row that
 * `resume`, `spawn-with-reuse` and `plain-spawn` share,
 * `resume/spawn-with-reuse/plain-spawn` ({@link AD_LAUNCH_CEILING_VERBS}).
 *
 * [slack] agent-director settings: agent_director_call_timeout_ms is <value>, at or below its need of <need> ms (the <ceiling> ceiling plus the 15000 ms margin): a call can time out while its verb still acts; see the switch-over runbook in docs/migration.md, section "<title>"
 * [slack] agent-director settings: agent_director_call_timeout_ms is <value>; its need is unknown: [pause] timeout_seconds holds <found>, a value that is not used, so pause's wait is not counted and the need without it is <need> ms; see the switch-over runbook in docs/migration.md, section "<title>"
 *
 * The need is in milliseconds, like the setting. `<found>` is the reader's token-free
 * description; the line holds no file text, no string value and no token.
 * Pure.
 */
export function buildAdCallTimeoutWarningLine(callTimeoutMs: number, values: AdSettingsInEffect): string | undefined {
  const { needMs, setBy } = adCallTimeoutNeed(values)
  const runbook = `see the switch-over runbook in ${PHASE1_RUNBOOK_DOC}, section "${PHASE1_RUNBOOK_SECTION_TITLE}"`
  const head = `${AD_SETTINGS_LOG_PREFIX} ${CALL_TIMEOUT_SETTING} is ${callTimeoutMs}`
  if (setBy.kind === 'unused-pause-value') {
    return (
      `${head}; its need is unknown: [${AD_PAUSE_TABLE}] ${AD_PAUSE_TIMEOUT_KEY} holds ${setBy.found}, a value that is not used, ` +
      `so pause's wait is not counted and the need without it is ${needMs} ms; ${runbook}`
    )
  }
  if (!isAtOrBelow(callTimeoutMs, needMs)) return undefined
  return (
    `${head}, at or below its need of ${needMs} ms ` +
    `(the ${ceilingName(setBy.verb)} ceiling plus the ${AD_CALL_TIMEOUT_NEED_MARGIN_MS} ms margin): ` +
    `a call can time out while its verb still acts; ${runbook}`
  )
}

/** The startup call-timeout check's dependencies. */
export interface AdCallTimeoutCheckDeps {
  /** The server log. */
  log: (line: string) => void
  /** The values in effect, `[pause] timeout_seconds` included. Production: {@link adSettingsInEffect}. */
  valuesInEffect?: () => AdSettingsInEffect
}

/**
 * The startup call-timeout check: computes the need from the
 * values in effect and writes {@link buildAdCallTimeoutWarningLine}'s line,
 * if one is due, to `deps.log`. The server runs it once per start, right
 * after the startup read of agent-director's settings and before the start
 * pass; it is never run on the 120 s tick. It writes at most one line, never
 * throws, never exits, changes no value, arms no timer and registers nothing.
 * Answers the line it wrote, or `undefined`.
 */
export function checkAdCallTimeoutAtStartup(callTimeoutMs: number, deps: AdCallTimeoutCheckDeps): string | undefined {
  let line: string | undefined
  try {
    line = buildAdCallTimeoutWarningLine(callTimeoutMs, (deps.valuesInEffect ?? adSettingsInEffect)())
  } catch {
    /* non-critical: the check never stops the start */
    return undefined
  }
  if (line === undefined) return undefined
  try {
    deps.log(line)
  } catch {
    /* non-critical: the log sink failing never stops the start */
  }
  return line
}
