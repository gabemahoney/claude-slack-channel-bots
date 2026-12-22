import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { requireClaudePersona, requireSupportedPersona, makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { readAppliedPersonaConfig, RELOAD_APPLIED, RELOAD_INVALID, RELOAD_NOOP, RELOAD_NOTHING_PENDING, RELOAD_PREVIEW, RELOAD_RECORD_WRITE_FAILED, RELOAD_STALE_CONFIRMATION, reloadRetiredKeysPutBackClause, reloadSharedAuthorityApplyFailedLine, reloadSharedAuthorityStartFailedLine, reloadSharedAuthorityStartLine } from '../src/reload.ts'
import { reviewLedger, reviewOutcomeLine, RELOAD_REVIEW_OUTCOME } from '../src/reload-review.ts'
import { applicationState, withIndependentDestination } from './test-helpers/shared-channels.ts'
import { reviewRecoveryLine } from '../src/reload-review.ts'
import { HANDOFF_NOT_APPLIED_PREFIX, HANDOFF_OUTCOME_LOG_FILE_NAME, handoffNotAppliedLine } from '../src/handoff-outcome.ts'
import { parseSharedChannelState } from '../src/shared-channels.ts'
import { handoffBindingFor, handoffLines, readHandoffBindings, retiredKeysRecordOf, writeRetiredKeysRecord } from './test-helpers/retired-keys.ts'
import { activationRecord, configBytes, sharedRecoveryRequest } from './test-helpers/shared-channels.ts'
import { queueRetentionClause, RECOVERY_PRESERVATION } from '../src/reload-preview-clauses.ts'
import { sharedRecoveryLine } from '../src/reload-recovery.ts'
import { recoveryHash } from '../src/shared-recovery.ts'
/**
 * reload.test.ts — The reload controller's start rules, the
 * record-start real-path collisions (record-start part), the
 * guard source and pending-change detection (the pending
 * file's lifecycle, its fingerprint and the held credentials compare),
 * driven end to end through `makeReloadHarness`: the
 * real controller over a temp configuration directory, the real bring-up
 * controller and connection manager over stub Slack, a fake clock and a
 * manual tick driver. No real timer, home, Slack client or agent-director.
 *
 * Parse and validation details are `config.test.ts`'s and the durable write
 * itself is `atomic-write.test.ts`'s; this file asserts what a start does
 * with them: which file it applies, what it writes, what it brings up and
 * what it logs. Detection cases assert pending state, the pending file's
 * presence and fingerprint, lifecycle calls and the log; the preview itself
 * is asserted as the tick writes and logs it: the pending
 * file's body, its logged emission (the same lines, each classed
 * `reload-preview`, once per pending-state change), the INVALID form
 * (`reload-invalid`), an added persona that cannot come up, a changed
 * claude_config_dir (own or the top-level default) that cannot be resolved,
 * warned about and still applied once confirmed, a persona's own Operator
 * Prompt File (`append_system_prompt_file`) that cannot be read, warned
 * about, checked once per path per pass and still applied once confirmed,
 * and a fact the tick could not gather. The plan and renderer on their own are
 * `reload-preview.test.ts`'s. Confirmation and apply: the
 * rename that applies, invalid, stale, malformed,
 * unreadable and undeletable confirmations, step 1's record write and its
 * failures (an apply that removes a persona writes the retired-key record
 * first, and a failed rewrite puts it back, here
 * only as the writes, deletes and lines each case asserts exactly; what step
 * 1 records and restores is `reload-apply.test.ts`'s), the pending file
 * rewritten after a consumed confirmation,
 * `reload-noop`, and the order of the step 2–5 slots. Confirmed credentials
 * changes end to end: a persona credentials-broken
 * at start comes up once its file is fixed and the change confirmed, and
 * only then; a failed change stays pending; the held content follows
 * the outcome. The 64 KiB read cap on
 * the start, tick and confirmation paths. Token secrecy on the reload path
 * a Slack token pasted under a `bot_token` or `app_token`
 * key is an INVALID candidate on a running server, a confirmed one and a
 * refused start (from the config file or a hand-edited record), with every
 * server-side file under the temp root leak-checked. A token-shaped persona
 * name is not a secret (no format rule): renaming a persona to
 * one, or adding one, is a valid candidate previewed and applied with the
 * name as written, and a start from the config file or the record with one
 * starts. Every test runs `assertNoLeak` over what each run captured and
 * checks no Slack post, except the one pure case of the default step 3 body
 * (`lifecycleApplySlots` gives each persona one in-place update), which
 * builds no run and handles no token. The token-shaped-name runs' artifacts
 * are asserted to hold that name (built by `fakeToken`, so it carries the
 * sentinel), so they run `assertNoLeak` with the name and its key masked
 * (`withoutName`): the rest, credential values included, is still checked.
 *
 * The channel modes: a start without a
 * record, and the tick, judge a configuration by the mode its own switch
 * picks, so a candidate that turns fungible mode on or off is INVALID when the
 * section it puts in force breaks that mode's rules, naming the persona and
 * the setting, and its confirmation applies nothing; a malformed section the
 * candidate does not put in force leaves it valid. An edit of the switch, or
 * of `invited.permission_prompts` in fungible mode, is held as a pending
 * change over many checks with delivery, the reply tool's posting scope,
 * `set_channel_delivery`'s answer and the notice destination as they were,
 * until its confirmation. A pasted value in the switch or in
 * `invited.permission_prompts` reaches no preview, pending file or log line.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import * as nodeFs from 'node:fs'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { SET_CHANNEL_DELIVERY_TOOL } from '../src/channel-delivery.ts'
import { CLAUDE_PROFILE, CODEX_PROFILE, agentProfileFor } from '../src/agent-profiles.ts'
import { checkPersonaConfigDir } from '../src/persona-bringup.ts'
import { configDirClearedContinuing, type PersonaBringUpOutcome, type PersonaCredentialsChangeResult } from '../src/persona-bringup-controller.ts'
import { DurableWriteUnsyncedError } from '../src/atomic-write.ts'
import { errnoSuffix, CREDENTIALS_UNREADABLE_MARKER } from '../src/persona-credentials.ts'
import { operatorPromptFileProblem, OPERATOR_PROMPT_FILE_NOT_REGULAR } from '../src/bot-system-prompt.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import {
  ALLOWED_SYSTEM_PROMPT_MODES,
  buildAgentDeliveryInvalidReason,
  channelModeOf,
  configReadFailurePredicate,
  DEFAULT_PERSONA_CONFIG_FS,
  parsePersonaConfigBytes,
  prePersonaConversionMessage,
  prefixRelatedKeysReason,
  type ChannelMode,
  type Persona,
  type PersonaConfigFs,
  type PersonaInput,
} from '../src/config.ts'
import { personaTmuxSessionName, renderPersonaRef } from '../src/persona-identity.ts'
import { agentSwitchFreshStartLine, mcpUrlFreshStartLine } from '../src/live-row-sequence.ts'
import { botMcpUrl, botMcpUrlLabelValue } from '../src/bot-mcp-url.ts'
import { MCP_URL_DIFFER_WHY } from '../src/session-manager.ts'
import {
  formatCredentialsChangeFailed,
  type CredentialsChangeKept,
  PERSONA_CREDENTIALS_CHANGE_FAILED,
  PERSONA_CREDENTIALS_INVALID,
  PERSONA_CREDENTIALS_MISSING,
  PERSONA_CREDENTIALS_REFUSED,
} from '../src/persona-diagnostics.ts'
import { OPERATOR_PROMPT_FILE_CHECK_FAILURE } from '../src/reload.ts'
import {
  APPLY_STEPS,
  lifecycleApplySlots,
  type ApplyLifecycleMembers,
  type ApplyStepInputs,
  type ApplyStepName,
  type ApplyStepSlots,
  type InPlaceApplyInput,
} from '../src/reload-apply.ts'
import { composePendingFile, PENDING_FILE_HEADER, reloadFingerprint } from '../src/reload-fingerprint.ts'
import { createReloadTickDriver } from '../src/reload-timer.ts'
import { channelDeliveryDeclarativeRefusal } from '../src/registry.ts'
import {
  DESTRUCTIVE_PREFIX,
  DESTRUCTIVE_RETIRED_CLAUSE,
  FACT_UNKNOWN,
  inheritedPromptFileWarnings,
  MODE_SWITCH_SETTING,
  nextLaunchClause,
  ownPromptFileWarning,
  REMOVED_RETIRED_CLAUSE,
} from '../src/reload-plan.ts'
import { OLD_LIFE_HOLD_LOG_PREFIX, RETIRED_KEYS_LOG_PREFIX } from '../src/retired-keys.ts'
import {
  HANDOFF_REMOVALS_HELD,
  RETIRED_KEY_CAUSE_REMOVED,
  serializeRetiredKeys,
} from '../src/retired-keys.ts'
import {
  APP_TOKEN_PREFIX,
  assertNoLeak,
  BOT_TOKEN_PREFIX,
  fakeToken,
  LEAK_SENTINEL,
  makeCredentials,
  REDACTED_SENTINEL_TAIL,
  sentinelInMessage,
  withoutName,
  writtenFile,
} from './test-helpers/credentials.ts'
import { stubCallCount } from './test-helpers/agent-director-stub.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import {
  makeReloadHarness,
  mkfifoAvailable,
  NO_RUN_ACTIVITY,
  SLACK_AUTH_REJECTED,
  SLACK_UNREACHABLE,
  type PreparedPersonaState,
  type ReloadHarness,
  type ReloadRun,
  type ReloadRunActivity,
  type ReloadRunOptions,
  type ReloadToolResult,
} from './test-helpers/reload-harness.ts'
import { makeChannelMessage, mentionText, type StubSlackOptions } from './test-helpers/slack-stub.ts'

const CONFIG_REFUSAL = '[slack] Fatal: configuration error — '
const RECORD_REFUSAL = '[slack] Fatal: last-applied record error — '

/** `reload-nothing-pending` when there was no pending file to remove. */
const NOTHING_PENDING =
  `[slack] ${RELOAD_NOTHING_PENDING}: the configuration file and the credentials files it references match ` +
  'what is applied; no change is pending'

let h: ReloadHarness

beforeEach(() => {
  h = makeReloadHarness()
})

afterEach(async () => {
  await h.cleanup()
})

/** `{ personas }` in file form. */
function configOf(...personas: PersonaInput[]): { personas: PersonaInput[] } {
  return { personas }
}

/**
 * The loader's rejection of `alpha` then `alpha_2`, whose key starts with
 * `alpha`'s (the prefix-related key rule follow-up), after the
 * `Persona config validation error: ` prefix. The reason sentence is
 * built by the loader's own reason builder for
 * `slack_bot_alpha` and `slack_bot_alpha_2`.
 */
function prefixRelatedKeysRejection(): string {
  const reason = prefixRelatedKeysReason(
    personaTmuxSessionName(h.key('alpha')),
    personaTmuxSessionName(h.key('alpha_2')),
  )
  return (
    `personas[1] "alpha_2" (key=${h.key('alpha_2')}): key alpha_2 starts with the key of personas[0] "alpha" (key=${h.key('alpha')}). ` +
    `${reason} ` +
    "No persona's key may start with another persona's key: rename one of the two so that neither key starts with the other. " +
    'For example, rename personas[0] "alpha" (key=alpha) to "alpha_main" (key=alpha_main).'
  )
}

/** A symlink `<root>/<name>` to `<root>/<name>-target`, which does not exist; returns the link's path. */
function danglingLink(name: string): string {
  const link = join(h.root, name)
  symlinkSync(join(h.root, `${name}-target`), link)
  return link
}

/** Personas with credentials files and working directories on disk. */
function materialized(...names: string[]): PersonaInput[] {
  const personas = names.map((name) => h.persona(name))
  h.materialize(...personas)
  return personas
}

/** The keys the start pass brought up, sorted. */
function broughtUp(run: ReloadRun): string[] {
  return run.lifecycle.keys('bring-up').sort()
}

/** The keys of `names`, sorted. */
function keysOf(...names: string[]): string[] {
  return names.map((n) => h.key(n)).sort()
}

/** A malformed file whose first invalid character (line 3, column 5) is the sentinel. */
function malformedWithSentinel(): string {
  return `{\n  "personas": [\n    ${LEAK_SENTINEL}\n  ]\n}\n`
}

/** The recovery hint preserves authority and prepared input for repair. */
function recoveryHint(): string {
  return (
    `Preserve the shared channel authority "${h.paths.lastApplied}" and prepared configuration ` +
    `"${h.paths.config}"; restore trustworthy authority evidence before starting again.`
  )
}

/**
 * Assert the applied outcome's `config` is the very object the start pass
 * received, holding exactly the personas named, in order.
 */
function expectOutcomeConfigIsStartPass(run: ReloadRun, ...names: string[]): void {
  const config = run.outcome?.kind === 'applied' ? run.outcome.config : undefined
  expect(run.lifecycle.startPasses).toHaveLength(1)
  expect(config).toEqual(run.lifecycle.startPasses[0]!)
  expect(config?.personas.map((p) => p.key)).toEqual(names.map((n) => h.key(n)))
}

/** Every test's closing check, per run: nothing posted to Slack and no token in anything captured. */
function expectNoPostNoLeak(...runs: ReloadRun[]): void {
  for (const run of runs) {
    expect(run.slackPosts()).toEqual([])
    assertNoLeak(run.captured())
  }
}

/** Yield event-loop turns (no timer) until `cond` holds; fails if it never does. */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 1_000 && !cond(); i++) await new Promise((done) => setImmediate(done))
  expect(cond()).toBe(true)
}

/** `reload-nothing-pending` when the check removed the pending file. */
function nothingPendingRemoved(): string {
  return `${NOTHING_PENDING}, and the pending-change file "${h.paths.pending}" is removed`
}

/** The end of a logged preview's first line while the pending file (`h.paths.pending` unless given) holds it. */
function previewFileSuffix(pendingFile: string = h.paths.pending): string {
  return ` (preview in ${JSON.stringify(pendingFile)})`
}

/**
 * The log lines of one preview emission: each of
 * `lines` (the pending file's preview body by default) classed
 * `reload-preview`, the first pointing at the pending file (`pendingFile`,
 * `h.paths.pending` by default) unless `written` is false (the write failed).
 */
function loggedPreview(lines: string[] | undefined = h.pendingLines(), written = true, pendingFile?: string): string[] {
  expect(lines).toBeDefined()
  return lines!.map((line, i) => `[slack] ${RELOAD_PREVIEW}: ${line}${i === 0 && written ? previewFileSuffix(pendingFile) : ''}`)
}

/**
 * A stretch of checks that wrote the pending file once and logged `logs`,
 * nothing else. By default `logs` is the preview the file now holds, logged
 * once: so the logged preview is the file's body, line for line.
 */
function pendingWritten(logs: string[] = loggedPreview()): ReloadRunActivity {
  return { ...NO_RUN_ACTIVITY, logs, writes: [h.lastAppliedWrite(), { path: h.paths.pending, ok: true }] }
}

/** The preview header's counts, every term defaulting to 0. */
interface PreviewCounts {
  added?: number
  removed?: number
  destructive?: number
  inPlace?: number
  credentials?: number
  settings?: number
}

/** The counts as the preview header and the `reload-applied` line word them. */
function countsText(c: PreviewCounts): string {
  return (
    `personas: ${c.added ?? 0} added, ${c.removed ?? 0} removed, ${c.destructive ?? 0} destructively modified, ` +
    `${c.inPlace ?? 0} modified in place, ${c.credentials ?? 0} with changed credentials; ` +
    `server-wide settings: ${c.settings ?? 0} changed`
  )
}

/** A valid candidate's preview header with these counts. */
function previewHeader(c: PreviewCounts = {}): string {
  return `A configuration change is pending; nothing has been applied. ${countsText(c)}.`
}

/** The whole preview of a candidate with no effect. */
const NO_EFFECTIVE_CHANGE_PREVIEW =
  'A configuration change is pending; nothing has been applied. no effective change: applying it would change ' +
  'no persona and no server-wide setting.'

/** An INVALID candidate's whole preview body: the error and that nothing will be applied. */
function invalidPreview(error: string): string[] {
  return [`INVALID: ${error} Nothing will be applied.`]
}

/**
 * The one `reload-invalid` line of an INVALID candidate, pointing at the
 * pending file (`pendingFile`, `h.paths.pending` by default) unless the
 * write failed.
 */
function invalidLogged(error: string, written = true, pendingFile?: string): string {
  return (
    `[slack] ${RELOAD_INVALID}: the pending configuration is invalid and nothing will be applied: ${error}` +
    (written ? previewFileSuffix(pendingFile) : '')
  )
}

/** A persona's JSON-quoted name and key, as every preview line names it. */
function personaRef(name: string): string {
  return `persona ${JSON.stringify(name)} (key=${h.key(name)})`
}

/** The `DESTRUCTIVE:` line of a removed persona: it will be retired, from the exported clause. */
function removedLine(name: string): string {
  return `${DESTRUCTIVE_PREFIX} ${personaRef(name)} is removed: ${REMOVED_RETIRED_CLAUSE}; ${queueRetentionClause(0)}.`
}

/**
 * The `DESTRUCTIVE:` line of a persona whose one destructive `setting`
 * changed to `path`: it will be retired and brought up fresh, from the exported clause.
 */
function destructiveLine(name: string, setting: 'credentials_file' | 'working_directory', path: string): string {
  return `${DESTRUCTIVE_PREFIX} ${personaRef(name)} ${setting} changed to ${JSON.stringify(path)}: ${DESTRUCTIVE_RETIRED_CLAUSE}.`
}

/** The line of an added persona: brought up and launched, or `causes` saying why it cannot come up. */
function addedLine(name: string, causes: string[] = []): string {
  return causes.length === 0
    ? `${personaRef(name)} is added: it will be brought up and launched.`
    : `${personaRef(name)} is added but cannot come up: ${causes.join('; ')}.`
}

/** A stretch of checks that removed the pending file once and logged `logs` (`reload-nothing-pending`, file removed, by default), nothing else. */
function pendingRemoved(logs: string[] = [nothingPendingRemoved()], observed = true): ReloadRunActivity {
  return { ...NO_RUN_ACTIVITY,
    writes: observed ? [h.lastAppliedWrite()] : [], logs, removes: [{ path: h.paths.pending, ok: true, removed: true, unsynced: false }] }
}

/** Matches a failure line by its opening words, the quoted `path` and the errno code (not the rest of its wording). */
function failureLine(opening: string, path: string, code: string): string {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return expect.stringMatching(new RegExp(`^${escape(opening)}.*"${escape(path)}".*\\(${code}\\)`))
}

/** Matches a pending-file write or delete failure line: the `[slack] reload:` prefix, the pending path and the errno code (not its wording). */
function fileFailureLine(code: string): string {
  return failureLine('[slack] reload: ', h.paths.pending, code)
}

/**
 * Run `body` (statements over `h`, a harness under this test's root) in a
 * child `bun` process with a 10 s bound, so a blocking FIFO open fails the
 * test instead of hanging the suite. `body` prints one JSON line; returns it
 * parsed, and the child's stderr. The child starts no process of its own
 * except `mkfifo`, through `h.makeFifo` (the shared FIFO helper), so `mkfifo`
 * is its only tool; only cases guarded by `mkfifoAvailable()` call this.
 */
function runHarnessInChild<T>(body: string): { result: T; stderr: string } {
  const harnessPath = join(import.meta.dir, 'test-helpers', 'reload-harness.ts')
  const script = `
    const { makeReloadHarness } = await import(${JSON.stringify(harnessPath)})
    const h = makeReloadHarness({ parentDir: ${JSON.stringify(h.root)} })
    try {
      ${body}
    } finally {
      await h.cleanup()
    }
  `
  const child = spawnSync(process.execPath, ['-e', script], {
    timeout: 10_000,
    encoding: 'utf-8',
    env: hostSafeChildEnv(h.home, { tools: ['mkfifo'], extras: { SLACK_STATE_DIR: join(h.home, 'state') } }),
  })
  expect(child.signal).toBeNull()
  expect(child.status).toBe(0)
  return { result: JSON.parse(child.stdout.trim()) as T, stderr: child.stderr }
}

/**
 * A credentials change's previewed effect (credentials row), by
 * the persona's bring-up state and whether the new content can be used:
 * - `reconnect`: up, content valid (a new connection, then the old one closes);
 * - `kept`: up, content unusable (the current connection is kept);
 * - `retry`: retrying, with no connection yet: it retries with valid new
 *   content, and keeps retrying with its current content when the new one is
 *   unusable;
 * - `bring-up`: broken by its credentials, content valid;
 * - `stays-broken`: broken by its credentials, content still unusable;
 * - `unchecked`: its bring-up state could not be checked (valid or unusable content).
 */
type CredentialsEffect = 'reconnect' | 'kept' | 'retry' | 'bring-up' | 'stays-broken' | 'unchecked'

/** The effects that only follow unusable content, and those that only follow valid content. */
const UNUSABLE_ONLY: readonly CredentialsEffect[] = ['kept', 'stays-broken']
const VALID_ONLY: readonly CredentialsEffect[] = ['reconnect', 'bring-up']

/**
 * The preview line naming `persona` as a credentials change, by its
 * JSON-quoted name and key and its credentials file's path (never content),
 * with `effect`. `cause` is why the new content cannot be used (the
 * credentials check's token-free wording), undefined when it is valid.
 */
function credentialsChangedLine(persona: PersonaInput, effect: CredentialsEffect = 'reconnect', cause?: string): string {
  if (cause === undefined ? UNUSABLE_ONLY.includes(effect) : VALID_ONLY.includes(effect)) {
    throw new Error(`credentialsChangedLine: effect ${effect} ${cause === undefined ? 'needs' : 'takes no'} cause`)
  }
  const changed = `${personaRef(persona.name)}: credentials file ${JSON.stringify(persona.credentials_file)} changed`
  const head = cause === undefined ? changed : `${changed}, but it cannot be used (${cause})`
  switch (effect) {
    case 'reconnect':
      return `${changed}: a new connection opens, then the old one closes, instance kept.`
    case 'kept':
      return `${head}: the current connection is kept, instance kept.`
    case 'retry':
      // Unusable content is not taken: the persona keeps retrying with what it holds.
      return cause === undefined
        ? `${changed}: it has no connection yet, so it retries with the new content, instance kept.`
        : `${head}: it keeps retrying with its current content, instance kept.`
    case 'bring-up':
      return `${changed}: it is broken by its credentials now, so it will be brought up.`
    case 'stays-broken':
      return `${head}: it stays broken by its credentials.`
    case 'unchecked':
      return `${head}; whether it is broken by its credentials now could not be checked.`
  }
}

/** The credentials check's causes the tick cases below produce. */
const CREDENTIALS_MISSING = 'credentials file does not exist'
const CREDENTIALS_DIRECTORY = 'credentials file is a directory'
const CREDENTIALS_NOT_JSON = 'credentials file is invalid: not valid JSON'
const CREDENTIALS_BAD_PREFIX = 'credentials file is invalid: bot_token must start with xoxb-'

/** The pending preview's lines that state a credentials change (none when there is no pending file). */
function credentialsChangeLines(): string[] {
  return (h.pendingLines() ?? []).filter((line) => line.includes('credentials file "'))
}

/** Recover the exact reviewed bytes, including whitespace, for an operator revert. */
function sourceBytesOf(recordBytes: Uint8Array): Buffer {
  return Buffer.from(JSON.parse(Buffer.from(recordBytes).toString()).sourceBytesBase64, 'base64')
}

/** `bytes` with one newline appended: different bytes, the same content. */
function withNewline(bytes: Uint8Array): Buffer {
  return Buffer.concat([bytes, Buffer.from('\n')])
}

/**
 * A running server: `names` materialized and written as both the record and
 * the configuration file (byte-equal), detection started and the first check
 * run (nothing pending).
 */
async function running(
  names: string[],
  opts?: ReloadRunOptions,
): Promise<{ run: ReloadRun; personas: PersonaInput[]; recordBytes: Buffer }> {
  const personas = materialized(...names)
  const recordBytes = h.writeRecord(configOf(...personas))
  h.writeConfig(configOf(...personas))
  const run = await h.startDetecting(opts)
  await run.ticks.tick()
  expect(h.pendingExists()).toBe(false)
  return { run, personas, recordBytes: h.readRecord()! }
}

/** Assert the run refused: nothing written, applied, brought up or launched. */
function expectNothingApplied(run: ReloadRun): void {
  expect(run.outcome?.kind).toBe('refused')
  expect(run.controller.applied()).toBeUndefined()
  expect(run.lifecycle.startPasses).toEqual([])
  expect(run.lifecycle.records).toEqual([])
  expect(run.slack.builds).toEqual([])
  expect(Object.values(run.slackCalls()).flat()).toEqual([])
}

// ---------------------------------------------------------------------------
// No record
// ---------------------------------------------------------------------------

describe('a start without a record applies the configuration file or refuses', () => {
  test.each([
    { label: 'default', realFsync: false, pathScoped: false },
    { label: 'default with an unrelated path failure', realFsync: false, pathScoped: true },
    { label: 'native durability requested', realFsync: true, pathScoped: false },
  ])('reload persistence bypasses a stalling native sync unless requested: $label', async ({ realFsync, pathScoped }) => {
    await h.cleanup()
    const nativeFsync = nodeFs.fsyncSync
    const syncs: string[] = []
    const sync = spyOn(nodeFs, 'fsyncSync').mockImplementation(fd => {
      syncs.push(nodeFs.fstatSync(fd).isDirectory() ? 'directory' : 'file')
      // A deterministic stand-in for a syscall that would stall the host.
      // Reaching it on the default path must fail, without a real delay.
      if (!realFsync) throw new Error('native fsync would stall')
      nativeFsync(fd)
    })
    try {
      h = realFsync ? makeReloadHarness({ realFsync: true }) : makeReloadHarness()
      if (pathScoped) h.failWrites({ step: 'fsyncSync', path: h.retiredKeysFile })
      const [alpha] = materialized('alpha')
      const original = h.writeConfig(configOf(alpha!))
      const run = await h.start({ dryRun: true })
      expect(run.outcome.kind).toBe('applied')
      expect(run.startDetection()).toBe(true)
      expect(sourceBytesOf(h.readRecord()!)).toEqual(original)
      const alphaKey = h.key('alpha'), bravoKey = h.key('bravo')
      const alphaBuildsBefore = run.slack.buildsOf(alphaKey).length
      const detection = run.checkpoint()
      const [bravo] = materialized('bravo')
      const changed = h.writeConfig(configOf(alpha!, bravo!))
      await run.ticks.tick()
      expect(run.since(detection).lifecycle).toEqual([])
      expect(run.since(detection).slackBuilds).toBe(0)
      expect(run.since(detection).slackCalls).toEqual([])
      expect(run.lifecycle.timeline).toEqual([])
      expect(run.appliedKeys()).toEqual([alphaKey])
      expect(run.pendingWrites()).toEqual([{ path: h.paths.pending, ok: true }])
      expect(sourceBytesOf(h.readRecord()!)).toEqual(original)
      expectNoPostNoLeak(run)
      const apply = run.checkpoint()
      h.confirm()
      await run.ticks.tick()
      expect(run.since(apply).lifecycle).toEqual([
        { op: 'bring-up', key: bravoKey, via: 'apply', result: { outcome: 'up', failures: [] } },
        { op: 'launch', key: bravoKey, via: 'apply' },
      ])
      expect(run.lifecycle.timeline).toEqual([
        { op: 'bring-up', key: bravoKey, phase: 'start' },
        { op: 'bring-up', key: bravoKey, phase: 'settled' },
      ])
      expect(run.since(apply).lifecycle.filter(record => record.key === alphaKey)).toEqual([])
      expect(run.slack.buildsOf(alphaKey)).toHaveLength(alphaBuildsBefore)
      expect(run.since(apply).slackCalls).toEqual([])
      expect(sourceBytesOf(h.readRecord()!)).toEqual(changed)
      expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
      expect(run.writes.every(write => write.ok)).toBe(true)
      expect(run.removes).toContainEqual({ path: h.paths.apply, ok: true, removed: true, unsynced: false })
      expectNoPostNoLeak(run)
      if (realFsync) {
        expect(syncs).toContain('file')
        expect(syncs).toContain('directory')
      } else expect(syncs).toEqual([])
    } finally {
      sync.mockRestore()
      expectNoPostNoLeak(...h.runs)
    }
  })

  test('a valid configuration file is recorded byte for byte and exactly its personas are brought up', async () => {
    const personas = materialized('alpha', 'bravo')
    const configBytes = h.writeConfig(configOf(...personas))

    const run = await h.start()

    expect(run.outcome.kind).toBe('applied')
    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe('config')
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(h.readConfig()).toEqual(configBytes)
    expect(run.writes).toEqual([h.lastAppliedWrite()])
    // No temporary sibling (or any other file) is left beside the config.
    expect(h.configDirEntries()).toEqual(['config.json', 'config.json.last-applied'])
    expect(run.lifecycle.startPasses.map((c) => c.personas.map((p) => p.key))).toEqual([[h.key('alpha'), h.key('bravo')]])
    expectOutcomeConfigIsStartPass(run, 'alpha', 'bravo')
    expect(broughtUp(run)).toEqual(keysOf('alpha', 'bravo'))
    expect(run.lifecycle.keys('launch').sort()).toEqual(keysOf('alpha', 'bravo'))
    expect(run.logs).toContain(
      reloadSharedAuthorityStartLine(h.paths.lastApplied, 1),
    )
    assertNoLeak(run.captured())
  })

  test.each([
    {
      label: 'a JSON syntax error (line and column, no content)',
      bytes: () => malformedWithSentinel(),
      expected: () => `malformed JSON in "${h.paths.config}" at line 3, column 5.`,
    },
    {
      label: 'an violation (two personas sharing a working directory)',
      bytes: () =>
        JSON.stringify(configOf(h.persona('alpha'), h.persona('bravo', { working_directory: h.persona('alpha').working_directory }))),
      expected: () => `invalid persona config in "${h.paths.config}": `,
    },
    {
      label: 'two personas whose keys are prefix-related (alpha and alpha_2follow-up)',
      bytes: () => JSON.stringify(configOf(h.persona('alpha'), h.persona('alpha_2'))),
      expected: () => `invalid persona config in "${h.paths.config}": Persona config validation error: ${prefixRelatedKeysRejection()}`,
    },
    {
      label: 'a pre-persona file (routes, default_route, default_dm_session): the conversion message',
      bytes: () => JSON.stringify({ routes: {}, default_route: 'C0OLD', default_dm_session: 'C0OLD' }),
      expected: () => prePersonaConversionMessage('routes'),
    },
  ])('an invalid configuration file refuses the start and logs why: $label', async ({ bytes, expected }) => {
    materialized('alpha', 'bravo')
    const written = h.writeConfigBytes(bytes())

    const run = await h.start()

    expectNothingApplied(run)
    expect(run.outcome.kind === 'refused' && run.outcome.source).toBe('config')
    expect(run.outcome.kind === 'refused' && run.outcome.class).toBeUndefined()
    expect(h.readRecord()).toBeUndefined()
    expect(run.writes).toEqual([])
    expect(h.readConfig()).toEqual(written)
    expect(run.logs).toHaveLength(1)
    expect(run.logs[0]!.startsWith(CONFIG_REFUSAL)).toBe(true)
    expect(run.logs[0]).toContain(expected())
    assertNoLeak(run.captured())
  })

  test.each([
    { label: 'missing', setUp: () => h.remove(h.paths.config), expected: 'does not exist' },
    { label: 'a directory', setUp: () => h.replaceWithDirectory(h.paths.config), expected: 'cannot be read (EISDIR)' },
  ])('a configuration file that is $label refuses the start and names the file', async ({ setUp, expected }) => {
    setUp()

    const run = await h.start()

    expectNothingApplied(run)
    expect(run.outcome.kind === 'refused' && run.outcome.source).toBe('config')
    expect(h.readRecord()).toBeUndefined()
    expect(run.writes).toEqual([])
    expect(run.logs).toEqual([
      `${CONFIG_REFUSAL}The configuration file "${h.paths.config}" ${expected}. The server requires the configuration file to start.`,
    ])
    assertNoLeak(run.captured())
  })

  test.each([
    { step: 'openSync', code: 'EIO', call: undefined },
    { step: 'writeSync', code: 'ENOSPC', call: undefined },
    { step: 'fsyncSync', code: 'EIO', call: 1 },
    { step: 'renameSync', code: 'EROFS', call: undefined },
    { step: 'writeSync', code: fakeToken(BOT_TOKEN_PREFIX, 'unsafe-errno'), call: undefined },
  ] as const)('a record that cannot be written ($step) refuses the start with reload-record-write-failed', async ({ step, code, call }) => {
    const personas = materialized('alpha')
    const configBytes = h.writeConfig(configOf(...personas))
    h.failWrites({ step, code, call })

    const run = await h.start()

    expectNothingApplied(run)
    expect(run.outcome.kind === 'refused' && run.outcome.class).toBe(RELOAD_RECORD_WRITE_FAILED)
    expect(run.writes).toEqual([h.lastAppliedWrite(false)])
    expect(h.readRecord()).toBeUndefined()
    expect(h.readConfig()).toEqual(configBytes)
    expect(h.configDirEntries()).toEqual(['config.json'])
    expect(run.logs).toEqual([
      reloadSharedAuthorityStartFailedLine(h.paths.lastApplied, { code }),
    ])
    assertNoLeak(run.captured())
  })

  test.each([
    { label: 'safe errno', code: 'EIO' },
    { label: 'secret-bearing errno and error message', code: fakeToken(BOT_TOKEN_PREFIX, 'unsynced-errno') },
  ])('a record written but whose directory cannot be synced ($label) refuses the start, says so, and the next start runs it', async ({ code }) => {
    const personas = materialized('alpha', 'bravo')
    const configBytes = h.writeConfig(configOf(personas[0]!))
    // The second fsync is the directory's, after the rename.
    h.failWrites({ step: 'fsyncSync', code, call: 2 })

    const run = await h.start()

    expectNothingApplied(run)
    expect(run.outcome.kind === 'refused' && run.outcome.source).toBe('config')
    expect(run.outcome.kind === 'refused' && run.outcome.class).toBe(RELOAD_RECORD_WRITE_FAILED)
    expect(run.writes).toEqual([h.lastAppliedWrite(false)])
    expect(run.logs).toEqual([
      reloadSharedAuthorityStartFailedLine(h.paths.lastApplied, new DurableWriteUnsyncedError(h.paths.lastApplied, { code })),
    ])
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(h.configDirEntries()).toEqual(['config.json', 'config.json.last-applied'])
    assertNoLeak(run.captured({ record: writtenFile(h.paths.lastApplied) }))

    // As the line says: the next start runs the record, whatever the config file now holds.
    h.clearWriteFailure()
    h.writeConfig(configOf(...personas))
    const next = await h.start()
    expect(next.outcome.kind === 'applied' && next.outcome.source).toBe('record')
    expectOutcomeConfigIsStartPass(next, 'alpha')
    expect(next.lifecycle.outcome(h.key('alpha'))).toBe('up')
    expect(next.writes).toEqual([])
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    assertNoLeak(next.captured())
  })
})

// ---------------------------------------------------------------------------
// The channel modes at a start and in the reload tick: shared helpers
// ---------------------------------------------------------------------------

/** A public channel no persona lists, and one no persona names as a destination. */
const UNLISTED_CHANNEL = 'C0RLDUNLIST1'
/** A fungible destination bravo moves to in a held edit, listed and named by no persona. */
// ---------------------------------------------------------------------------
// Record present
// ---------------------------------------------------------------------------

describe('a start with a record runs the record', () => {
  /** The applied personas' keys and channels, as the start pass received them. */
  function appliedShape(run: ReloadRun): Array<[string, unknown]> {
    return run.lifecycle.startPasses[0]!.personas.map((p) => [p.key, p.channels])
  }

  test.each([
    { label: 'a persona added', config: () => configOf(h.persona('alpha'), h.persona('bravo'), h.persona('charlie')) },
    { label: 'a persona removed (start half: the applied set comes back)', config: () => configOf(h.persona('alpha')) },
    {
      label: 'a persona modified',
      config: () =>
        configOf(h.persona('alpha', { channels: [{ id: 'C0RLDEDIT', delivery: 'mentions' }], permission_prompts: 'C0RLDEDIT' }), h.persona('bravo')),
    },
  ])('the config file differs ($label): exactly the record set comes up and neither file changes', async ({ config }) => {
    const [alpha, bravo] = materialized('alpha', 'bravo', 'charlie')
    const recordBytes = h.writeRecord(configOf(alpha!, bravo!))
    const configBytes = h.writeConfig(config())

    const run = await h.start()

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe('record')
    expect(JSON.parse(Buffer.from(run.controller.applied()!.bytes).toString())).toEqual(JSON.parse(recordBytes.toString()).source)
    expect(appliedShape(run)).toEqual([
      [h.key('alpha'), [{ id: alpha!.channels![0]!.id, delivery: 'all' }]],
      [h.key('bravo'), [{ id: bravo!.channels![0]!.id, delivery: 'all' }]],
    ])
    expectOutcomeConfigIsStartPass(run, 'alpha', 'bravo')
    expect(broughtUp(run)).toEqual(keysOf('alpha', 'bravo'))
    expect(run.lifecycle.keys('launch').sort()).toEqual(keysOf('alpha', 'bravo'))
    expect(run.writes).toEqual([])
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(h.readConfig()).toEqual(configBytes)
    expect(run.logs).toContain(reloadSharedAuthorityStartLine(h.paths.lastApplied, 1))
    assertNoLeak(run.captured())
  })

  test.each([
    { label: 'missing', setUp: () => h.remove(h.paths.config) },
    { label: 'malformed', setUp: () => void h.writeConfigBytes(malformedWithSentinel()) },
    { label: 'a directory', setUp: () => h.replaceWithDirectory(h.paths.config) },
  ])('the config file is $label: the record alone suffices and the start runs it', async ({ setUp }) => {
    const personas = materialized('alpha')
    const recordBytes = h.writeRecord(configOf(...personas))
    setUp()

    const run = await h.start()

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe('record')
    expect(broughtUp(run)).toEqual(keysOf('alpha'))
    expect(run.lifecycle.outcome(h.key('alpha'))).toBe('up')
    expect(run.writes).toEqual([])
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.logs.filter((l) => l.includes('Fatal'))).toEqual([])
    assertNoLeak(run.captured())
  })

  test('credentials files are read as they stand at a start from the record', async () => {
    const [alpha, bravo, charlie] = materialized('alpha', 'bravo', 'charlie')
    h.writeConfig(configOf(alpha!, bravo!, charlie!))
    const first = await h.start()
    expect(first.outcome.kind === 'applied' && first.outcome.source).toBe('config')
    expect(first.lifecycle.outcome(h.key('alpha'))).toBe('up')
    expect(first.lifecycle.outcome(h.key('bravo'))).toBe('up')
    const firstCaptured = first.captured()
    await first.stop()

    // While the server is down: alpha's file gets a new valid token set,
    // bravo's is made invalid, charlie's is left alone.
    const rotated = h.writeCredentials(alpha!)
    h.writeCredentialsContent(bravo!, 'not json')

    const run = await h.start()

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe('record')
    const alphaKey = h.key('alpha')
    expect(run.lifecycle.outcome(alphaKey)).toBe('up')
    expect(run.slack.buildsOf(alphaKey, 'validation')[0]!.hasToken(rotated.botToken)).toBe(true)
    expect(run.slack.buildsOf(alphaKey, 'socket')[0]!.hasToken(rotated.appToken)).toBe(true)
    expect(run.lifecycle.outcome(h.key('bravo'))).toBe('broken')
    expect(run.lifecycle.classes(h.key('bravo'))).toEqual(['persona-credentials-invalid'])
    expect(run.lifecycle.outcome(h.key('charlie'))).toBe('up')
    expect(run.lifecycle.keys('launch').sort()).toEqual(keysOf('alpha', 'charlie'))
    // The record holds no credentials content: it was written by the first
    // start and is checked, as a written file, for any token.
    assertNoLeak({ ...run.captured({ record: writtenFile(h.paths.lastApplied) }), firstCaptured })
  })

  test.each([
    {
      label: 'cannot be read (a directory at its path)',
      setUp: () => h.replaceWithDirectory(h.paths.lastApplied),
      expected: () => `The last-applied record "${h.paths.lastApplied}" cannot be read (EISDIR).`,
    },
    {
      label: 'has a JSON syntax error (line and column, no content)',
      setUp: () => void h.writeRecordBytes(malformedWithSentinel()),
      expected: () => `malformed JSON in "${h.paths.lastApplied}" at line 3, column 5.`,
    },
    {
      label: 'breaks an rule record mode keeps (a duplicate name)',
      setUp: () => void h.writeRecord(configOf(h.persona('alpha'), h.persona('alpha', { credentials_file: join(h.root, 'other.json') }))),
      expected: () => `invalid persona config in "${h.paths.lastApplied}": `,
    },
    {
      label: 'breaks the prefix-related key rule, which record mode keeps (alpha and alpha_2follow-up)',
      setUp: () => void h.writeRecord(configOf(h.persona('alpha'), h.persona('alpha_2'))),
      expected: () => `invalid persona config in "${h.paths.lastApplied}": Persona config validation error: ${prefixRelatedKeysRejection()}`,
    },
    {
      label: 'has the pre-persona shape',
      setUp: () => void h.writeRecord({ routes: {}, default_route: 'C0OLD' }),
      expected: () => prePersonaConversionMessage('routes'),
    },
  ])('a record that $label stops the start with the preservation and recovery hint and is left in place', async ({ setUp, expected }) => {
    const personas = materialized('alpha')
    const configBytes = h.writeConfig(configOf(...personas))
    const trustworthyRecord = h.writeRecord(configOf(...personas))
    setUp()
    const recordBefore = existsSync(h.paths.lastApplied) && statSync(h.paths.lastApplied).isFile() ? h.readRecord() : undefined

    const run = await h.start()

    // No fallback to the (valid) config file: nothing is applied.
    expectNothingApplied(run)
    expect(run.outcome.kind === 'refused' && run.outcome.source).toBe('record')
    expect(run.writes).toEqual([])
    expect(run.logs).toHaveLength(recordBefore === undefined ? 1 : 2)
    if (recordBefore !== undefined) expect(run.logs[0]).toBe(damagedAuthorityLine(recordBefore))
    expect(run.logs.at(-1)!.startsWith(RECORD_REFUSAL)).toBe(true)
    expect(run.logs.at(-1)).toContain(expected())
    expect(run.logs.at(-1)!.endsWith(recoveryHint())).toBe(true)
    expect(existsSync(h.paths.lastApplied)).toBe(true)
    if (recordBefore !== undefined) expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBefore))
    expect(h.readConfig()).toEqual(configBytes)
    assertNoLeak(run.captured())

    // Restore known trustworthy evidence; the unconfirmed configuration remains independent.
    h.remove(h.paths.lastApplied)
    h.writeRecordBytes(trustworthyRecord)
    const next = await h.start()
    expect(next.outcome.kind === 'applied' && next.outcome.source).toBe('record')
    expect(broughtUp(next)).toEqual(keysOf('alpha'))
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    assertNoLeak(next.captured())
  })

  test('the start arms no detection tick; startDetection arms exactly one, only once the start bring-up pass has returned', async () => {
    const personas = materialized('alpha')
    h.writeRecord(configOf(...personas))
    h.writeConfig(configOf(h.persona('bravo')))
    const run = h.build()

    expect(run.startDetection()).toBe(false)
    expect(run.resolveStart().kind).toBe('applied')
    expect(run.startDetection()).toBe(false)
    // The pass's bring-up and launch are done, but the pass itself has not returned.
    await run.queueReady
    const release = run.lifecycle.holdStartPass()
    const pass = run.controller.runStartBringUp()
    await until(() => run.lifecycle.keys('launch').length === 1)
    expect(run.startDetection()).toBe(false)
    release()
    await pass

    // The start armed nothing on its own; the first call arms one tick, a second call nothing more.
    expect(run.ticks.startCalls).toBe(0)
    expect(run.startDetection()).toBe(true)
    expect(run.ticks.armed).toBe(true)
    expect(run.startDetection()).toBe(false)
    expect(run.ticks.startCalls).toBe(1)
    expect(run.ticks.ticksRun).toBe(0)
    expect(run.lifecycle.of('teardown')).toEqual([])
    expect(run.lifecycle.of('reconnect')).toEqual([])
    expect(run.lifecycle.of('update-in-place')).toEqual([])
    expect(run.lifecycle.startPasses).toHaveLength(1)
    expectNoPostNoLeak(run)

    // A start pass that throws has still returned (main() starts detection after a failing pass): it arms, and the first check runs.
    const failing = h.build()
    expect(failing.resolveStart().kind).toBe('applied')
    await failing.queueReady
    const hold = failing.lifecycle.holdStartPass()
    const failingPass = failing.controller.runStartBringUp()
    await until(() => failing.lifecycle.keys('launch').length === 1)
    expect(failing.startDetection()).toBe(false)
    hold.fail(new Error('the start pass failed'))
    await expectRejectionToThrow(failingPass, 'the start pass failed')
    expect(failing.startDetection()).toBe(true)
    const beforeFirst = failing.checkpoint()
    await failing.ticks.tick()
    // The config file names bravo, the record alpha: the first check writes the pending file.
    expect(failing.since(beforeFirst)).toEqual(pendingWritten())
    expectNoPostNoLeak(failing)

    // Stopped before it was started, it never arms.
    const stoppedFirst = await h.start()
    stoppedFirst.controller.stopDetection()
    expect(stoppedFirst.startDetection()).toBe(false)
    expect(stoppedFirst.ticks.startCalls).toBe(0)
    expectNoPostNoLeak(stoppedFirst)

    // A refused start never arms.
    h.remove(h.paths.lastApplied)
    h.remove(h.paths.config)
    const refused = await h.start()
    expect(refused.outcome.kind).toBe('refused')
    expect(refused.startDetection()).toBe(false)
    expect(refused.ticks.startCalls).toBe(0)
    expectNoPostNoLeak(refused)
  })

  test('with the production tick driver on the fake clock, the first check runs 5 s after startDetection and never before it', async () => {
    const recordBytes = h.writeRecord(configOf())
    h.writeConfigBytes(Buffer.concat([sourceBytesOf(recordBytes), Buffer.from('\n')]))
    const run = await h.start({ tickDriver: ({ clock, log }) => createReloadTickDriver({ clock, log }) })

    await run.clock.advance(60_000)
    expect(h.pendingExists()).toBe(false)
    expect(run.startDetection()).toBe(true)
    await run.clock.advance(4_999)
    expect(h.pendingExists()).toBe(false)
    await run.clock.advance(1)
    expect(h.pendingExists()).toBe(true)
    expect(run.pendingWrites()).toEqual([{ path: h.paths.pending, ok: true }])
    // Later passes find the file current and write nothing more.
    await run.clock.advance(20_000)
    expect(run.pendingWrites()).toHaveLength(1)
    expect(run.previewEmissionCount()).toBe(1)
    await run.stop()
    expect(run.clock.pendingCount()).toBe(0)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Zero personas
// ---------------------------------------------------------------------------

describe('a start with zero personas runs', () => {
  test('a config with an empty personas array and no record starts, is recorded and brings nobody up', async () => {
    const configBytes = h.writeConfig(configOf())

    const run = await h.start()

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe('config')
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.lifecycle.startPasses.map((c) => c.personas)).toEqual([[]])
    expect(run.lifecycle.records).toEqual([])
    assertNoLeak(run.captured())
  })

  test('a record with zero personas starts and brings nobody up, whatever the config file holds', async () => {
    materialized('alpha')
    const recordBytes = h.writeRecord(configOf())
    h.writeConfig(configOf(h.persona('alpha')))

    const run = await h.start()

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe('record')
    expect(run.lifecycle.startPasses.map((c) => c.personas)).toEqual([[]])
    expect(run.lifecycle.records).toEqual([])
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    assertNoLeak(run.captured())
  })
})

// ---------------------------------------------------------------------------
// Record-start real-path collisions (record-start part)
// ---------------------------------------------------------------------------

describe('a record-start real-path collision is a bring-up failure of each persona involved', () => {
  test.each([
    { setting: 'working_directory', via: 'the same path', outcome: 'retrying', cls: 'persona-directory-unusable' },
    { setting: 'working_directory', via: 'a symlink', outcome: 'retrying', cls: 'persona-directory-unusable' },
    { setting: 'credentials_file', via: 'the same path', outcome: 'broken', cls: 'persona-credentials-invalid' },
    { setting: 'credentials_file', via: 'a symlink', outcome: 'broken', cls: 'persona-credentials-invalid' },
  ] as const)('two personas sharing a $setting through $via: both $outcome with $cls, the third comes up', async ({ setting, via, outcome, cls }) => {
    const [alpha, charlie] = materialized('alpha', 'charlie')
    const base = h.persona('bravo')
    let shared: string
    if (via === 'the same path') {
      shared = alpha![setting]
    } else {
      shared = join(dirname(base[setting]), `link-to-alpha-${setting}`)
      h.makeWorkingDirectory({ working_directory: dirname(shared) })
      symlinkSync(alpha![setting], shared)
    }
    const bravo = { ...base, [setting]: shared }
    // bravo's own other file exists, so the shared one is its only cause.
    if (setting === 'working_directory') h.writeCredentials(bravo)
    else h.makeWorkingDirectory(bravo)
    h.writeRecord(configOf(alpha!, bravo, charlie!))

    const run = await h.start()

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe('record')
    for (const key of [h.key('alpha'), h.key('bravo')]) {
      expect(run.lifecycle.outcome(key)).toBe(outcome)
      expect(run.lifecycle.classes(key)).toEqual([cls])
    }
    expect(run.lifecycle.outcome(h.key('charlie'))).toBe('up')
    expect(run.lifecycle.keys('launch')).toEqual([h.key('charlie')])
    // No Slack client is built for either involved persona, so nothing is posted.
    expect([...new Set(run.slack.builds.map((b) => b.persona))]).toEqual([h.key('charlie')])
    expect(run.slackPosts()).toEqual([])
    // A directory collision re-checks on the fake clock; it still never comes up.
    await run.clock.advance(5_000)
    expect(run.lifecycle.keys('launch')).toEqual([h.key('charlie')])
    await run.stop()
    expect(run.clock.pendingCount()).toBe(0)
    assertNoLeak(run.captured())
  })
})

// ---------------------------------------------------------------------------
// guard source
// ---------------------------------------------------------------------------

describe('the file guard source', () => {
  test('lists the applied and the current config file credentials paths, and only the applied ones once the config is malformed', () => {
    const alpha = h.persona('alpha')
    const bravo = h.persona('bravo')
    h.writeRecord(configOf(alpha))
    h.writeConfig(configOf(alpha, bravo))
    const run = h.build()
    expect(run.resolveStart().kind).toBe('applied')

    const listed = () => [...new Set(run.controller.protectedCredentialsFiles())].sort()
    expect(listed()).toEqual([alpha.credentials_file, bravo.credentials_file].sort())

    h.writeConfigBytes(malformedWithSentinel())
    expect(listed()).toEqual([alpha.credentials_file])
    assertNoLeak(run.captured({ listed: listed() }))
  })
})

// ---------------------------------------------------------------------------
// Call order
// ---------------------------------------------------------------------------

describe('the controller enforces the start call order', () => {
  const RESOLVE_ONCE = 'reload: resolveStart may be called only once'
  const BRING_UP_ONCE = 'reload: the start bring-up runs once, after the start resolved an applied configuration'

  test('resolveStart runs once; the start bring-up runs once, only after an applied start, never after a refused one', async () => {
    const personas = materialized('alpha')
    h.writeConfig(configOf(...personas))
    const run = h.build()

    await expectRejectionToThrow(run.controller.runStartBringUp(), BRING_UP_ONCE)
    expect(run.resolveStart().kind).toBe('applied')
    expect(() => run.resolveStart()).toThrow(RESOLVE_ONCE)
    await run.queueReady
    const release = run.lifecycle.holdStartPass()
    const pass = run.controller.runStartBringUp()
    // A second call while the pass is still running; settled only after the release, so it can't deadlock.
    const during = expectRejectionToThrow(run.controller.runStartBringUp(), BRING_UP_ONCE)
    release()
    await pass
    await during
    await expectRejectionToThrow(run.controller.runStartBringUp(), BRING_UP_ONCE)

    expect(run.lifecycle.startPasses).toHaveLength(1)
    expect(broughtUp(run)).toEqual(keysOf('alpha'))
    expect(run.writes).toEqual([h.lastAppliedWrite()])
    assertNoLeak(run.captured())

    h.remove(h.paths.lastApplied)
    h.remove(h.paths.config)
    const refused = h.build()
    expect(refused.resolveStart().kind).toBe('refused')
    await expectRejectionToThrow(refused.controller.runStartBringUp(), BRING_UP_ONCE)
    expect(() => refused.resolveStart()).toThrow(RESOLVE_ONCE)
    expect(refused.logs).toHaveLength(1)
    expect(refused.lifecycle.startPasses).toEqual([])
    expect(refused.lifecycle.records).toEqual([])
    assertNoLeak(refused.captured())
  })
})

// ---------------------------------------------------------------------------
// `~` under the injected home
// ---------------------------------------------------------------------------

describe('a `~` in the applied configuration expands under the injected home', () => {
  test.each(['record', 'config'] as const)('from the %s: the persona files are found under the home and the persona comes up', async (source) => {
    const credentials = join(h.home, 'reload-home', 'alpha', 'credentials.json')
    const work = join(h.home, 'reload-home', 'alpha', 'work')
    const tokens = h.writeCredentials({ name: 'alpha', credentials_file: credentials })
    h.makeWorkingDirectory({ working_directory: work })
    const alpha = h.persona('alpha', {
      credentials_file: '~/reload-home/alpha/credentials.json',
      working_directory: '~/reload-home/alpha/work',
    })
    if (source === 'record') h.writeRecord(configOf(alpha))
    else h.writeConfig(configOf(alpha))

    const run = await h.start()

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe(source)
    const applied = run.lifecycle.startPasses[0]!.personas[0]!
    expect([applied.credentials_file, applied.working_directory]).toEqual([credentials, work])
    const key = h.key('alpha')
    expect(run.lifecycle.outcome(key)).toBe('up')
    expect(run.lifecycle.keys('launch')).toEqual([key])
    expect(run.slack.buildsOf(key, 'validation')[0]!.hasToken(tokens.botToken)).toBe(true)
    assertNoLeak(run.captured())
  })
})

// ---------------------------------------------------------------------------
// Dry run
// ---------------------------------------------------------------------------

describe('a dry-run start follows the same start rules', () => {
  test.each([
    { label: 'no record: the config file is recorded and applied', withRecord: false },
    { label: 'a record present: it is run and left unchanged', withRecord: true },
  ])('$label; no Slack client is built', async ({ withRecord }) => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    const recordBytes = withRecord ? h.writeRecord(configOf(alpha!)) : undefined
    const configBytes = h.writeConfig(configOf(alpha!, bravo!))

    const run = await h.start({ dryRun: true })

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe(withRecord ? 'record' : 'config')
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse((recordBytes ? sourceBytesOf(recordBytes) : configBytes).toString()))
    expect(h.readConfig()).toEqual(configBytes)
    expect(run.writes).toEqual(withRecord ? [] : [h.lastAppliedWrite()])
    const names = withRecord ? ['alpha'] : ['alpha', 'bravo']
    expectOutcomeConfigIsStartPass(run, ...names)
    expect(broughtUp(run)).toEqual(keysOf(...names))
    expect(run.slack.builds).toEqual([])
    assertNoLeak(run.captured())
  })
})

// ---------------------------------------------------------------------------
// A record or config file that is not a regular file
// ---------------------------------------------------------------------------

describe('a record or config file that is not a regular file refuses the start unread', () => {
  /**
   * A configFs seam over the real file system that reports `path` as neither
   * a file nor a directory (a FIFO or device), recording which paths were read
   * and closed.
   */
  function reportsNonRegular(path: string): { fs: Partial<PersonaConfigFs>; reads: string[]; closes: string[] } {
    const real = DEFAULT_PERSONA_CONFIG_FS
    const opened = new Map<number, string>()
    const reads: string[] = []
    const closes: string[] = []
    const fs: Partial<PersonaConfigFs> = {
      openFile(p) {
        const fd = real.openFile(p)
        opened.set(fd, p)
        return fd
      },
      fstatFile: (fd) => (opened.get(fd) === path ? { isFile: () => false, isDirectory: () => false } : real.fstatFile(fd)),
      readFileFd(fd) {
        reads.push(opened.get(fd)!)
        return real.readFileFd(fd)
      },
      closeFile(fd) {
        closes.push(opened.get(fd)!)
        real.closeFile(fd)
      },
    }
    return { fs, reads, closes }
  }

  test.each([
    {
      label: 'config.json, with no record',
      target: () => h.paths.config,
      withRecord: false,
      source: 'config',
      line: () =>
        `${CONFIG_REFUSAL}The configuration file "${h.paths.config}" cannot be read (not a regular file). ` +
        'The server requires the configuration file to start.',
    },
    {
      label: 'the record, beside a valid config.json (no fallback)',
      target: () => h.paths.lastApplied,
      withRecord: true,
      source: 'record',
      line: () => `${RECORD_REFUSAL}The last-applied record "${h.paths.lastApplied}" cannot be read (not a regular file). ${recoveryHint()}`,
    },
  ] as const)('$label (injected fstat)', async ({ target, withRecord, source, line }) => {
    const personas = materialized('alpha')
    const configBytes = h.writeConfig(configOf(...personas))
    const recordBytes = withRecord ? h.writeRecord(configOf(...personas)) : undefined
    const seam = reportsNonRegular(target())

    const run = await h.start({ configFs: seam.fs })

    expectNothingApplied(run)
    expect(run.outcome.kind === 'refused' && run.outcome.source).toBe(source)
    expect(run.logs).toEqual([line()])
    // Never read, but closed; the record refusal never goes on to config.json.
    expect(seam.reads).toEqual([])
    expect(seam.closes).toEqual(withRecord ? [target(), target()] : [target()])
    expect(run.writes).toEqual([])
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(h.readConfig()).toEqual(configBytes)
    assertNoLeak(run.captured())
  })

  // In a child process with a 10 s bound: a blocking open of a FIFO with no
  // writer never returns, so in-process it would hang the whole suite instead
  // of failing this test.
  test.skipIf(!mkfifoAvailable()).each(['config', 'record'] as const)(
    'a real FIFO at the %s path: the start returns at once and refuses (child process, 10 s bound; skipped where mkfifo is unavailable)',
    (which) => {
      const { result, stderr } = runHarnessInChild<{
        paths: { config: string; lastApplied: string }
        outcome: unknown
        logs: string[]
        records: unknown[]
        writes: unknown[]
      }>(`
        const alpha = h.persona('alpha')
        h.materialize(alpha)
        const fifo = ${JSON.stringify(which)} === 'record' ? h.paths.lastApplied : h.paths.config
        if (fifo !== h.paths.config) h.writeConfig({ personas: [alpha] })
        h.makeFifo(fifo)
        const run = await h.start()
        console.log(JSON.stringify({ paths: h.paths, outcome: run.outcome, logs: run.logs, records: run.lifecycle.records, writes: run.writes }))
      `)

      const { config, lastApplied } = result.paths
      const fifo = which === 'record' ? lastApplied : config
      const expectedLine =
        which === 'record'
          ? `${RECORD_REFUSAL}The last-applied record "${lastApplied}" cannot be read (not a regular file). ` +
            `Preserve the shared channel authority "${lastApplied}" and prepared configuration "${config}"; restore trustworthy authority evidence before starting again.`
          : `${CONFIG_REFUSAL}The configuration file "${fifo}" cannot be read (not a regular file). ` +
            'The server requires the configuration file to start.'
      expect(result.outcome).toEqual({ kind: 'refused', source: which, line: expectedLine })
      expect(result.logs).toEqual([expectedLine])
      expect(result.records).toEqual([])
      expect(result.writes).toEqual([])
      assertNoLeak({ result, stderr })
    },
    15_000,
  )
})

// ---------------------------------------------------------------------------
// Detection: the config file (62, 70)
// ---------------------------------------------------------------------------

describe('detection keeps the pending file in step with the config file and applies nothing', () => {
  test.each([
    { label: 'from the config file (no record)', withRecord: false },
    { label: 'from the record', withRecord: true },
  ])('a clean start $label (one persona up, one retrying, one broken by a missing credentials file) writes and logs nothing over many checks', async ({ withRecord }) => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    const charlie = h.persona('charlie')
    h.makeWorkingDirectory(charlie)
    if (withRecord) h.writeRecord(configOf(alpha!, bravo!, charlie))
    h.writeConfig(configOf(alpha!, bravo!, charlie))

    const run = await h.startDetecting({ slack: { bravo: SLACK_UNREACHABLE } })
    expect(run.lifecycle.outcome(h.key('alpha'))).toBe('up')
    expect(run.lifecycle.outcome(h.key('bravo'))).toBe('retrying')
    expect(run.lifecycle.outcome(h.key('charlie'))).toBe('broken')
    const cp = run.checkpoint()
    await run.ticks.ticks(30)

    expect(run.since(cp)).toEqual({ ...NO_RUN_ACTIVITY, writes: [h.lastAppliedWrite()] })
    expect(h.pendingExists()).toBe(false)
    expect(run.logsOf(RELOAD_PREVIEW)).toEqual([])
    expect(run.logsOf(RELOAD_NOTHING_PENDING)).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('only the config bytes differing from the record (one newline added) is a pending change, previewed and logged once as no effective change', async () => {
    const { run, recordBytes } = await running(['alpha'])
    const cp = run.checkpoint()

    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.ticks(20)

    expect(run.since(cp)).toEqual(pendingWritten(loggedPreview([NO_EFFECTIVE_CHANGE_PREVIEW, ...h.reviewLines()])))
    expect(h.readPendingText()?.startsWith(`${PENDING_FILE_HEADER}\n`)).toBe(true)
    expect(h.pendingFingerprint()).toMatch(/^[0-9a-f]{64}$/)
    expect(h.pendingLines()).toEqual([...[NO_EFFECTIVE_CHANGE_PREVIEW], ...h.reviewLines()])
    expectNoPostNoLeak(run)
  })

  test.each([
    { label: 'a persona added', edit: (a: PersonaInput, b: PersonaInput) => configOf(a, b, h.persona('charlie')) },
    { label: 'a persona removed', edit: (a: PersonaInput) => configOf(a) },
    {
      label: 'a persona changed in place',
      edit: (a: PersonaInput, b: PersonaInput) => configOf({ ...a, channels: [{ id: a.channels![0]!.id, delivery: 'mentions' }] }, b),
    },
    { label: 'a server-wide setting changed', edit: (a: PersonaInput, b: PersonaInput) => ({ ...configOf(a, b), stop_timeout: 45 }) },
  ])('an edit held over many ticks ($label) causes no lifecycle call and nothing reaches Slack', async ({ edit }) => {
    materialized('charlie')
    const { run, personas, recordBytes } = await running(['alpha', 'bravo'])
    const cp = run.checkpoint()

    h.writeConfig(edit(personas[0]!, personas[1]!))
    await run.ticks.ticks(50)

    // One pending-file write and one preview line; no teardown, bring-up,
    // launch, reconnect or in-place update, no Slack client and no Slack call.
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(h.pendingExists()).toBe(true)
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expectNoPostNoLeak(run)
  })

  test('a revert deletes the pending file and logs reload-nothing-pending exactly once, leaving no temporary file', async () => {
    const { run, personas, recordBytes } = await running(['alpha', 'bravo'])
    h.writeConfig(configOf(personas[0]!))
    await run.ticks.tick()
    expect(h.pendingExists()).toBe(true)
    const cp = run.checkpoint()

    h.writeConfigBytes(sourceBytesOf(recordBytes))
    await run.ticks.ticks(20)

    expect(run.since(cp)).toEqual(pendingRemoved())
    expect(h.pendingExists()).toBe(false)
    expect(h.configDirEntries()).toEqual(['config.json', 'config.json.last-applied'])
    expectNoPostNoLeak(run)
  })

  test.each([
    { label: 'a persona removed', edit: (a: PersonaInput) => configOf(a) },
    {
      label: "a persona's working_directory changed",
      edit: (a: PersonaInput, b: PersonaInput) => configOf(withIndependentDestination({ ...a, working_directory: join(dirname(a.working_directory), 'moved') }), b),
    },
  ])('an unconfirmed destructive edit ($label) survives a restart: the applied set comes back and the first check leaves the edit pending', async ({ edit }) => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    h.makeWorkingDirectory({ working_directory: join(dirname(alpha!.working_directory), 'moved') })
    const recordBytes = h.writeRecord(configOf(alpha!, bravo!))
    const configBytes = h.writeConfig(edit(alpha!, bravo!))
    const run = h.build()

    expect(run.resolveStart()).toMatchObject({ kind: 'applied', source: 'record' })
    await run.queueReady
    const release = run.lifecycle.holdStartPass()
    const pass = run.controller.runStartBringUp()
    await until(() => run.lifecycle.keys('launch').length === 2)
    // The start's bring-ups have run; no pending file yet, and no check can be armed.
    expect(h.pendingExists()).toBe(false)
    expect(run.startDetection()).toBe(false)
    release()
    await pass

    expect(broughtUp(run)).toEqual(keysOf('alpha', 'bravo'))
    expect(run.lifecycle.keys('launch').sort()).toEqual(keysOf('alpha', 'bravo'))
    expect(run.lifecycle.of('teardown')).toEqual([])
    expect(h.pendingExists()).toBe(false)
    expect(run.startDetection()).toBe(true)
    expect(h.pendingExists()).toBe(false)
    const cp = run.checkpoint()

    await run.ticks.tick()
    expect(h.pendingExists()).toBe(true)
    await run.ticks.ticks(20)

    expect(run.since(cp)).toEqual(pendingWritten())
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(h.readConfig()).toEqual(configBytes)
    expectNoPostNoLeak(run)
  })

  test('a leftover pending file is removed by the first check, logged once; a file placed later while nothing is pending is removed silently', async () => {
    const [alpha] = materialized('alpha')
    h.writeRecord(configOf(alpha!))
    h.writeConfig(configOf(alpha!))
    h.writePendingBytes(composePendingFile('0'.repeat(64), 'left over from before the restart'))

    const run = await h.startDetecting()
    expect(run.logsOf(RELOAD_NOTHING_PENDING)).toEqual([])
    const cp = run.checkpoint()
    await run.ticks.ticks(10)

    expect(run.since(cp)).toEqual(pendingRemoved())
    expect(h.pendingExists()).toBe(false)

    h.writePendingBytes('placed by hand')
    const later = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(later)).toEqual(pendingRemoved([], false))
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test('while a change stays pending, a missing or stale pending file is rewritten at the next check with no log line, and unchanged checks write nothing', async () => {
    const { run, recordBytes } = await running(['alpha'])
    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.tick()
    const current = h.readPending()!
    const rewritten = { ...NO_RUN_ACTIVITY, writes: [{ path: h.paths.pending, ok: true }] }

    let cp = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(cp)).toEqual(NO_RUN_ACTIVITY)

    const damage = [
      () => h.remove(h.paths.pending),
      () => void h.writePendingBytes(composePendingFile('0'.repeat(64), 'a stale preview placed by hand')),
      () => void h.writePendingBytes(Buffer.concat([current, Buffer.from('an edit to the preview\n')])),
    ]
    for (const spoil of damage) {
      spoil()
      cp = run.checkpoint()
      await run.ticks.tick()
      expect(run.since(cp)).toEqual(rewritten)
      expect(h.readPending()).toEqual(current)
      cp = run.checkpoint()
      await run.ticks.ticks(3)
      expect(run.since(cp)).toEqual(NO_RUN_ACTIVITY)
    }
    expect(run.previewEmissionCount()).toBe(1)
    expectNoPostNoLeak(run)
  })

  test('the preview is logged once per change of the pending state, not per check: a second edit logs once more, as does a return to the first', async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const [alpha, bravo] = personas
    const cp = run.checkpoint()

    h.writeConfig(configOf(alpha!))
    await run.ticks.ticks(5)
    const first = h.pendingFingerprint()
    const firstPreview = h.pendingLines()
    expect(firstPreview?.[0]).toBe(previewHeader({ removed: 1 }))
    expect(run.previewEmissionCount()).toBe(1)
    expect(run.lastPreviewText()).toEqual(firstPreview)

    const second = run.checkpoint()
    h.writeConfig({ ...configOf(alpha!, bravo!), stop_timeout: 45 })
    await run.ticks.ticks(5)
    expect(h.pendingFingerprint()).not.toBe(first)
    // The setting line's wording is reload-preview.test.ts's; here the header counts it and the log is the file's body.
    expect(h.pendingHeader()).toBe(previewHeader({ settings: 1 }))
    expect(h.pendingLines()).toHaveLength(2 + h.reviewLines().length)
    expect(run.since(second)).toEqual(pendingWritten())
    expect(run.previewEmissionCount()).toBe(2)

    const third = run.checkpoint()
    h.writeConfig(configOf(alpha!))
    await run.ticks.ticks(5)
    expect(h.pendingFingerprint()).not.toBe(first)
    expect(h.pendingLines()).toEqual(firstPreview)
    expect(run.since(third)).toEqual(pendingWritten())
    expect(run.previewEmissionCount()).toBe(3)
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.since(cp).writes).toEqual(Array.from({ length: 3 }, () => [h.lastAppliedWrite(), { path: h.paths.pending, ok: true }]).flat())
    expectNoPostNoLeak(run)
  })

  // a pending invalid candidate reads INVALID with the loader's full error (or the missing or
  // unreadable file) and logs exactly one reload-invalid line per pending-state change, never reload-preview.
  test.each<{ label: string; edit: (alpha: PersonaInput) => void; error: (alpha: PersonaInput) => string }>([
    {
      label: 'has a JSON syntax error (around a pasted token)',
      edit: () => void h.writeConfigBytes(malformedWithSentinel()),
      error: () => `loadPersonaConfig: malformed JSON in "${h.paths.config}" at line 3, column 5.`,
    },
    {
      label: 'breaks the schema (an unknown delivery mode)',
      edit: (alpha) => void h.writeConfig(configOf({ ...alpha, channels: [{ id: alpha.channels![0]!.id, delivery: 'sometimes' as 'all' }] })),
      error: () =>
        `loadPersonaConfig: invalid persona config in "${h.paths.config}": Persona config validation error: ` +
        `personas[0] "alpha" (key=${h.key('alpha')}): channels[0].delivery is invalid. Allowed values are: off, mentions, all, thread_hybrid.`,
    },
    {
      label: 'has the pre-persona shape (the conversion text)',
      edit: () => void h.writeConfig({ routes: {}, default_route: 'C0OLD' }),
      error: () =>
        `loadPersonaConfig: invalid persona config in "${h.paths.config}": Persona config validation error: ` +
        prePersonaConversionMessage('routes'),
    },
    {
      label: 'has a real-path collision (a second persona whose working_directory is a symlink to the first one’s), rejected in default mode',
      edit: (alpha) => {
        const link = join(dirname(h.persona('bravo').working_directory), 'link-to-alpha')
        h.makeWorkingDirectory({ working_directory: dirname(link) })
        symlinkSync(alpha.working_directory, link)
        h.writeConfig(configOf(alpha, h.persona('bravo', { working_directory: link })))
      },
      error: (alpha) =>
        `loadPersonaConfig: invalid persona config in "${h.paths.config}": Persona config validation error: ` +
        `personas[1] "bravo" (key=${h.key('bravo')}): working_directory ` +
        `${JSON.stringify(join(dirname(h.persona('bravo').working_directory), 'link-to-alpha'))} is also the working_directory of ` +
        `personas[0] "alpha" (key=${h.key('alpha')}): its working_directory ${JSON.stringify(alpha.working_directory)} and ` +
        `this one both resolve to ${JSON.stringify(alpha.working_directory)}. Each persona needs its own working_directory.`,
    },
    {
      label: 'adds a persona whose key starts with an applied persona’s key (alpha_2 beside alpha follow-up)',
      edit: (alpha) => void h.writeConfig(configOf(alpha, h.persona('alpha_2'))),
      error: () =>
        `loadPersonaConfig: invalid persona config in "${h.paths.config}": Persona config validation error: ` +
        prefixRelatedKeysRejection(),
    },
    { label: 'is missing', edit: () => h.deleteConfig(), error: () => `the configuration file "${h.paths.config}" does not exist.` },
    {
      label: 'is unreadable (a directory at its path)',
      edit: () => h.replaceWithDirectory(h.paths.config),
      error: () => `the configuration file "${h.paths.config}" cannot be read (EISDIR).`,
    },
  ])('an INVALID candidate: a config file that $label while a record exists reads INVALID, logs one reload-invalid line and applies nothing; a valid edit then logs the preview once, and the record bytes clear it', async ({ edit, error }) => {
    const { run, personas, recordBytes } = await running(['alpha'])
    const [alpha] = personas
    const cp = run.checkpoint()

    edit(alpha!)
    await run.ticks.ticks(10)

    // The pending file (a written file) is checked for the pasted token while it still exists: the revert removes it.
    assertNoLeak(run.captured())
    expect(h.pendingLines()).toEqual(invalidPreview(error(alpha!)))
    expect(run.since(cp)).toEqual(pendingWritten([invalidLogged(error(alpha!))]))
    expect(run.logsOf(RELOAD_PREVIEW)).toEqual([])

    // Corrected to a different, valid edit: the preview is logged once and the file rewritten.
    h.remove(h.paths.config)
    const corrected = run.checkpoint()
    h.writeConfig({ ...configOf(alpha!), stop_timeout: 45 })
    await run.ticks.ticks(5)
    expect(h.pendingHeader()).toBe(previewHeader({ settings: 1 }))
    expect(run.since(corrected)).toEqual(pendingWritten())
    expect(run.previewEmissionCount()).toBe(1)
    expect(run.invalidLines()).toHaveLength(1)

    h.writeConfigBytes(sourceBytesOf(recordBytes))
    const back = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(back)).toEqual(pendingRemoved())
    expectNoPostNoLeak(run)
  })

  // the tick writes loader errors into the pending file and the log on every
  // pending-state change, so a key named with a pasted token must never be echoed there.
  test.each<{ level: string; edit: (alpha: PersonaInput) => Record<string, unknown> }>([
    { level: 'top-level', edit: (alpha) => ({ ...configOf(alpha), [LEAK_SENTINEL]: 1, chanels: [] }) },
    { level: 'persona entry', edit: (alpha) => configOf({ ...alpha, [LEAK_SENTINEL]: 1, chanels: [] } as unknown as PersonaInput) },
  ])('an unknown $level key named with a pasted token is an INVALID candidate whose pending file and log never echo it, while a typo beside it is named', async ({ edit }) => {
    const { run, personas, recordBytes } = await running(['alpha'])
    const cp = run.checkpoint()

    h.writeConfigBytes(JSON.stringify(edit(personas[0]!)))
    await run.ticks.ticks(5)

    // Checked first, while the pending file exists: captured() holds it as a written file.
    assertNoLeak(run.captured())
    const lines = h.pendingLines()!
    expect(lines).toHaveLength(1)
    expect(lines[0]).toStartWith(`INVALID: loadPersonaConfig: invalid persona config in "${h.paths.config}": `)
    expect(lines[0]).toEndWith(' Nothing will be applied.')
    expect(lines[0]).toContain('"chanels", plus 1 field whose name is not shown')
    // The one reload-invalid line carries the same error; no reload-preview line.
    const error = lines[0]!.slice('INVALID: '.length, -' Nothing will be applied.'.length)
    expect(run.since(cp)).toEqual(pendingWritten([invalidLogged(error)]))
    expect(run.logsOf(RELOAD_PREVIEW)).toEqual([])

    h.writeConfigBytes(sourceBytesOf(recordBytes))
    const back = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(back)).toEqual(pendingRemoved())
    expectNoPostNoLeak(run)
  })

  test('the fingerprint is stable over unchanged checks and follows the config bytes and each referenced credentials file (bytes, empty, missing, unreadable), never an unreferenced one', async () => {
    const [charlie] = materialized('charlie')
    const { run, personas, recordBytes } = await running(['alpha', 'bravo'])
    const [alpha, bravo] = personas
    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.tick()
    const fingerprints = [h.pendingFingerprint()]
    const cp = run.checkpoint()

    await run.ticks.ticks(3)
    h.writeCredentials(charlie!)
    await run.ticks.ticks(3)
    expect(run.since(cp)).toEqual(NO_RUN_ACTIVITY)
    expect(h.pendingFingerprint()).toBe(fingerprints[0])

    const edits = [
      () => void h.writeConfigBytes(withNewline(withNewline(sourceBytesOf(recordBytes)))),
      () => void h.writeCredentials(alpha!),
      () => void h.writeCredentialsContent(bravo!, ''),
      () => h.deleteCredentials(bravo!),
      () => h.makeCredentialsUnreadable(bravo!),
    ]
    for (const edit of edits) {
      edit()
      await run.ticks.tick()
      fingerprints.push(h.pendingFingerprint())
    }
    expect(fingerprints.every((fp) => fp !== undefined)).toBe(true)
    expect(new Set(fingerprints).size).toBe(fingerprints.length)
    expect(run.since(cp).lifecycle).toEqual([])
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Detection: the channel modes
// ---------------------------------------------------------------------------

/**
 * A candidate the tick must judge INVALID with the loader's `error`: written
 * over the running server, it is held over many checks as the INVALID
 * preview with one `reload-invalid` line; its confirmation applies nothing
 * (no lifecycle operation, the last-applied record byte for byte as it was,
 * the applied configuration the same object, `onApplied` never told, the mode
 * in effect still `mode`) and logs one `reload-invalid` line. Every capture is
 * leak-checked while the pending file exists, and again after the
 * confirmation.
 */
async function expectHeldInvalidAppliesNothing(
  run: ReloadRun,
  recordBytes: Buffer,
  candidate: unknown,
  error: string,
  mode: ChannelMode,
  operatorWritten?: string[],
): Promise<void> {
  const applied = run.controller.applied()
  const cp = run.checkpoint()

  h.writeConfig(candidate)
  await run.ticks.ticks(20)

  // Checked first, while the pending file exists: captured() holds it as a written file.
  assertNoLeak({ ...run.captured(), ...(operatorWritten ? { server: h.serverSideFiles(...operatorWritten) } : {}) })
  expect(h.pendingLines()).toEqual(invalidPreview(error))
  expect(run.since(cp)).toEqual(pendingWritten([invalidLogged(error)]))
  expect(run.logsOf(RELOAD_PREVIEW)).toEqual([])

  const confirmed = run.checkpoint()
  h.confirm()
  await run.ticks.tick()

  expect(run.since(confirmed)).toEqual({
    ...NO_RUN_ACTIVITY,
    logs: [confirmedInvalidLogged(error), invalidLogged(error)],
    writes: [h.lastAppliedWrite(), h.lastAppliedWrite(), h.lastAppliedWrite(), { path: h.paths.pending, ok: true }],
    removes: [applyRemoved()],
  })
  expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
  expect(run.controller.applied()).toBe(applied)
  expect(run.appliedConfigs).toEqual([])
  expect(channelModeOf(run.serverConfig())).toBe(mode)
  expect(h.pendingLines()).toEqual(invalidPreview(error))
  // The rewritten pending file is checked while it exists.
  expectNoPostNoLeak(run)
  if (operatorWritten) assertNoLeak(h.serverSideFiles(...operatorWritten))

  const later = run.checkpoint()
  await run.ticks.ticks(5)
  expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
}

/** One row: the running mode, alpha and bravo as started, bravo as the candidate writes it, and the setting the error names. */
interface ModeTurnRow {
  label: string
  from: ChannelMode
  start: () => PersonaInput[]
  bravo: (bravo: PersonaInput) => PersonaInput
  /** The candidate's top-level settings; by default the switch written to turn the other mode on. */
  top?: Record<string, unknown>
  setting: string
}

describe('detection compares each referenced credentials file with what its persona holds', () => {
  test("a token rotated inside an up persona's credentials file (config.json byte-equal to the record) is previewed as a credentials line naming the persona and path, with no token anywhere and no reconnect before confirmation", async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const [alpha] = personas
    const filesBefore = readdirSync(h.root, { recursive: true }).map(String).sort()
    const cp = run.checkpoint()

    h.writeCredentials(alpha!)
    await run.ticks.ticks(20)

    // Checked while the pending file exists: neither the old nor the new token set (both sentinel-bearing) is in it or the log.
    assertNoLeak(run.captured())
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha!)], ...h.reviewLines()])
    expect(h.pendingDestructiveLines()).toEqual([])
    // Logged once, as the file's body; no teardown, bring-up, launch or reconnect over the ticks.
    const since = run.since(cp)
    expect(since).toEqual(pendingWritten())
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    expect(h.readPendingText()).not.toContain('"bravo"')
    expect(run.lifecycle.outcome(h.key('alpha'))).toBe('up')
    // Digests stay in memory: the tick wrote the pending file and nothing else, anywhere under the root.
    expect(run.writes).toEqual([h.lastAppliedWrite(), h.lastAppliedWrite(), { path: h.paths.pending, ok: true }])
    expect(readdirSync(h.root, { recursive: true }).map(String).sort()).toEqual(
      [...filesBefore, join('config', 'config.json.pending')].sort(),
    )
    expectNoPostNoLeak(run)
  })

  type Edit = (persona: PersonaInput) => void
  const rotate: Edit = (p) => void h.writeCredentials(p)
  const addNewline: Edit = (p) => void h.writeCredentialsContent(p, withNewline(h.readCredentialsBytes(p)!).toString('utf-8'))
  const remove: Edit = (p) => h.deleteCredentials(p)
  const unreadable: Edit = (p) => h.makeCredentialsUnreadable(p)
  const nothing: Edit = () => undefined
  // Unusable content that carries the leak sentinel: the preview names the cause, never the content.
  const notJson: Edit = (p) => void h.writeCredentialsContent(p, `{${LEAK_SENTINEL}`)
  const badPrefix: Edit = (p) => void h.writeCredentialsContent(p, { bot_token: fakeToken('xoxp-') })

  // The preview's effect is decided by the persona's bring-up state and whether the new content can be used: up is reconnected when it can, else keeps its current connection; retrying retries with the new content
  // when it can, else keeps retrying with its current content;
  // broken by its credentials (a local credentials failure, or Slack refusing a token) is brought up when it can,
  // else stays broken. The cause is the credentials check's own wording over the bytes the tick read. A persona
  // broken by a missing file that is then created, or by invalid content that is then fixed, is the (preview
  // half) case below.
  test.each<{
    label: string
    before: Edit
    slack?: StubSlackOptions
    outcome: PersonaBringUpOutcome
    edit: Edit
    effect: CredentialsEffect
    cause?: string
  }>([
    { label: 'up, its token rotated', before: rotate, outcome: 'up', edit: rotate, effect: 'reconnect' },
    { label: 'up, its file deleted', before: rotate, outcome: 'up', edit: remove, effect: 'kept', cause: CREDENTIALS_MISSING },
    {
      label: 'up, its file made unreadable',
      before: rotate,
      outcome: 'up',
      edit: unreadable,
      effect: 'kept',
      cause: CREDENTIALS_DIRECTORY,
    },
    {
      label: 'up, its file rewritten as malformed JSON holding a token',
      before: rotate,
      outcome: 'up',
      edit: notJson,
      effect: 'kept',
      cause: CREDENTIALS_NOT_JSON,
    },
    {
      label: 'up, its bot token replaced by one with the wrong prefix',
      before: rotate,
      outcome: 'up',
      edit: badPrefix,
      effect: 'kept',
      cause: CREDENTIALS_BAD_PREFIX,
    },
    {
      label: 'retrying (Slack unreachable), its token rotated',
      before: rotate,
      slack: SLACK_UNREACHABLE,
      outcome: 'retrying',
      edit: rotate,
      effect: 'retry',
    },
    {
      label: 'retrying (Slack unreachable), its file deleted',
      before: rotate,
      slack: SLACK_UNREACHABLE,
      outcome: 'retrying',
      edit: remove,
      effect: 'retry',
      cause: CREDENTIALS_MISSING,
    },
    {
      label: 'broken because Slack refused its token, re-saved with only a trailing newline added',
      before: rotate,
      slack: SLACK_AUTH_REJECTED,
      outcome: 'broken',
      edit: addNewline,
      effect: 'bring-up',
    },
    {
      label: 'broken because Slack refused its token, its file rewritten as malformed JSON holding a token',
      before: rotate,
      slack: SLACK_AUTH_REJECTED,
      outcome: 'broken',
      edit: notJson,
      effect: 'stays-broken',
      cause: CREDENTIALS_NOT_JSON,
    },
    {
      label: 'broken by a missing file, made unreadable',
      before: nothing,
      outcome: 'broken',
      edit: unreadable,
      effect: 'stays-broken',
      cause: CREDENTIALS_DIRECTORY,
    },
    {
      label: 'broken by an unreadable file, the file deleted',
      before: unreadable,
      outcome: 'broken',
      edit: remove,
      effect: 'stays-broken',
      cause: CREDENTIALS_MISSING,
    },
  ])('a persona $label is a pending credentials change previewed as $effect; putting back what it holds clears it', async ({ before, slack, outcome, edit, effect, cause }) => {
    const [bravo] = materialized('bravo')
    const alpha = h.persona('alpha')
    h.makeWorkingDirectory(alpha)
    before(alpha)
    h.writeRecord(configOf(alpha, bravo!))
    h.writeConfig(configOf(alpha, bravo!))
    const run = await h.startDetecting({ slack: slack === undefined ? undefined : { alpha: slack } })
    expect(run.lifecycle.outcome(h.key('alpha'))).toBe(outcome)
    await run.ticks.ticks(3)
    expect(h.pendingExists()).toBe(false)
    const restore = h.saveCredentials(alpha)
    const cp = run.checkpoint()

    edit(alpha)
    await run.ticks.ticks(10)

    const since = run.since(cp)
    expect(since).toEqual(pendingWritten())
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, effect, cause)], ...h.reviewLines()])
    expect(h.readPendingText()).not.toContain('"bravo"')
    assertNoLeak(run.captured())

    restore()
    const back = run.checkpoint()
    await run.ticks.ticks(10)
    expect(run.since(back)).toEqual(pendingRemoved())
    expectNoPostNoLeak(run)
  })

  test('a credentials file the config file does not reference is never compared', async () => {
    const [charlie] = materialized('charlie')
    const { run } = await running(['alpha'])
    const cp = run.checkpoint()

    h.writeCredentials(charlie!)
    await run.ticks.ticks(5)
    h.deleteCredentials(charlie!)
    await run.ticks.ticks(5)

    expect(run.since(cp)).toEqual(NO_RUN_ACTIVITY)
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  /**
   * A running server whose record and config file (byte-equal) hold alpha,
   * bravo sharing alpha's credentials file (an record-start
   * collision) and charlie; detection started and its first check run.
   */
  async function sharedCredentialsRunning(): Promise<{ run: ReloadRun; alpha: PersonaInput; bravo: PersonaInput; charlie: PersonaInput }> {
    const [alpha, charlie] = materialized('alpha', 'charlie')
    const bravo = h.persona('bravo', { credentials_file: alpha!.credentials_file })
    h.makeWorkingDirectory(bravo)
    h.writeRecord(configOf(alpha!, bravo, charlie!))
    h.writeConfig(configOf(alpha!, bravo, charlie!))
    const run = await h.startDetecting()
    await run.ticks.tick()
    expect(h.pendingExists()).toBe(false)
    return { run, alpha: alpha!, bravo, charlie: charlie! }
  }

  test("the current rule reversed: two personas broken by a shared credentials file each hold its bytes' digest, so re-saving it is pending for both; putting the bytes back clears it", async () => {
    const { run, alpha, bravo, charlie } = await sharedCredentialsRunning()
    for (const name of ['alpha', 'bravo']) {
      expect(run.lifecycle.outcome(h.key(name))).toBe('broken')
      expect(run.lifecycle.classes(h.key(name))).toEqual(['persona-credentials-invalid'])
      expect(run.bringUps.credentialsDigest(h.key(name))).toBe(h.credentialsDigestOf(alpha))
      // Hashed only: no Slack client was built for either.
      expect(run.slack.buildsOf(h.key(name))).toEqual([])
    }
    expect(run.lifecycle.outcome(h.key('charlie'))).toBe('up')
    const restore = h.saveCredentials(alpha)
    const cp = run.checkpoint()

    addNewline(alpha)
    await run.ticks.ticks(5)

    const since = run.since(cp)
    expect(since).toEqual(pendingWritten())
    // Both are broken by their credentials (the collision), so each would be brought up, not reconnected.
    expect(h.pendingLines()).toEqual([...[
      previewHeader({ credentials: 2 }),
      credentialsChangedLine(alpha, 'bring-up'),
      credentialsChangedLine(bravo, 'bring-up'),
    ], ...h.reviewLines()])
    expect(h.readPendingText()).not.toContain(JSON.stringify(charlie.name))
    // Checked while the pending file exists: the revert below removes it.
    assertNoLeak(run.captured())

    restore()
    const back = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(back)).toEqual(pendingRemoved())
    expectNoPostNoLeak(run)
  })

  // The case behind the reversal: once the collision is fixed by giving bravo its own file, alpha's
  // declaration is unchanged, so only its held digest lets a re-save of its file show as pending.
  test("the current rule reversed: with the collision fixed in the config file (bravo given its own file), a re-save of alpha's file adds alpha's credentials change to what is pending; reverting its bytes takes it out again", async () => {
    const { run, alpha, bravo, charlie } = await sharedCredentialsRunning()
    const bravoOwn = withIndependentDestination(h.persona('bravo'))
    h.writeCredentials(bravoOwn)
    expect(bravoOwn.credentials_file).not.toBe(bravo.credentials_file)
    const cp = run.checkpoint()

    h.writeConfig(configOf(alpha, bravoOwn, charlie))
    await run.ticks.ticks(3)
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(credentialsChangeLines()).toEqual([])
    const configOnly = h.pendingFingerprint()
    const configOnlyPreview = h.pendingLines()

    const restore = h.saveCredentials(alpha)
    const resaved = run.checkpoint()
    addNewline(alpha)
    await run.ticks.ticks(3)
    expect(run.since(resaved)).toEqual(pendingWritten())
    // Alpha is still broken by the collision, so it would be brought up. Bravo's path changed: it is pending by the
    // config bytes only (its DESTRUCTIVE line), never compared by content; charlie is unchanged.
    expect(credentialsChangeLines()).toEqual([credentialsChangedLine(alpha, 'bring-up')])
    assertNoLeak(run.captured())

    restore()
    const reverted = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(reverted)).toEqual(pendingWritten())
    expect(credentialsChangeLines()).toEqual([])
    expect(h.pendingLines()).toEqual(configOnlyPreview)
    expect(h.pendingFingerprint()).not.toBe(configOnly)
    expect(run.since(cp).lifecycle).toEqual([])
    expectNoPostNoLeak(run)
  })

  test("a persona whose credentials_file path changed is pending by the config bytes; its new file is not compared with the old one's held content", async () => {
    const { run, personas } = await running(['alpha'])
    const [alpha] = personas
    const moved = withIndependentDestination({ ...alpha!, credentials_file: join(dirname(alpha!.credentials_file), 'moved-credentials.json') })
    h.writeCredentials(moved)
    const cp = run.checkpoint()

    h.writeConfig(configOf(moved))
    await run.ticks.ticks(3)
    const first = h.pendingFingerprint()
    expect(h.pendingExists()).toBe(true)
    expect(run.previewEmissionCount()).toBe(1)
    expect(h.pendingLines()).toEqual([...[
      previewHeader({ destructive: 1 }),
      destructiveLine('alpha', 'credentials_file', moved.credentials_file),
    ], ...h.reviewLines()])
    const preview = h.pendingLines()

    // An edit of the new file changes the fingerprint only.
    h.writeCredentials(moved)
    await run.ticks.ticks(3)
    expect(h.pendingFingerprint()).not.toBe(first)
    expect(run.previewEmissionCount()).toBe(2)
    expect(h.pendingLines()).toEqual(preview)
    expect(credentialsChangeLines()).toEqual([])

    // The old file is no longer referenced: an edit of it changes nothing.
    const quiet = run.checkpoint()
    const second = h.pendingFingerprint()
    h.writeCredentials(alpha!)
    await run.ticks.ticks(3)
    expect(run.since(quiet)).toEqual(NO_RUN_ACTIVITY)
    expect(h.pendingFingerprint()).toBe(second)
    expect(run.since(cp).lifecycle).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('(pending half): the next start from the record applies a pending credentials rotation, and its first check removes the leftover pending file', async () => {
    const { run: first, personas } = await running(['alpha'])
    const rotated = h.writeCredentials(personas[0]!)
    await first.ticks.tick()
    expect(h.pendingExists()).toBe(true)
    // Checked while the first run's pending file exists: the second run's first check removes it.
    assertNoLeak(first.captured())
    await first.stop()

    const run = await h.startDetecting()
    const key = h.key('alpha')
    expect(run.outcome).toMatchObject({ kind: 'applied', source: 'record' })
    expect(run.lifecycle.outcome(key)).toBe('up')
    expect(run.slack.buildsOf(key, 'validation')[0]!.hasToken(rotated.botToken)).toBe(true)
    expect(run.slack.buildsOf(key, 'socket')[0]!.hasToken(rotated.appToken)).toBe(true)
    expect(h.pendingExists()).toBe(true)
    const cp = run.checkpoint()
    await run.ticks.ticks(10)

    expect(run.since(cp)).toEqual(pendingRemoved())
    expectNoPostNoLeak(first, run)
  })

  // In a child process with a 10 s bound: a blocking open of a FIFO with no
  // writer never returns, so in-process it would hang the whole suite.
  test.skipIf(!mkfifoAvailable()).each(['config file', 'credentials file'] as const)(
    'a FIFO at the referenced %s path leaves each check bounded and counts as unreadable (child process, 10 s bound; skipped where mkfifo is unavailable)',
    (which) => {
      const { result, stderr } = runHarnessInChild<{
        config: string
        pending: string
        alpha: PersonaInput
        lines: string[] | null
        reviewLines: string[]
        since: ReloadRunActivity
      }>(`
        const alpha = h.persona('alpha')
        h.materialize(alpha)
        h.writeRecord({ personas: [alpha] })
        h.writeConfig({ personas: [alpha] })
        const run = await h.startDetecting()
        await run.ticks.tick()
        const cp = run.checkpoint()
        h.makeFifo(${JSON.stringify(which)} === 'config file' ? h.paths.config : alpha.credentials_file)
        await run.ticks.ticks(3)
        console.log(JSON.stringify({
          config: h.paths.config,
          pending: h.paths.pending,
          alpha,
          lines: h.pendingLines() ?? null,
          reviewLines: ${JSON.stringify(which)} === 'config file' ? [] : h.reviewLines(),
          since: run.since(cp),
        }))
      `)

      // One pending-file write and one logged preview (or reload-invalid line); no lifecycle call, Slack client or Slack call.
      expect({ ...result.since, logs: NO_RUN_ACTIVITY.logs, writes: NO_RUN_ACTIVITY.writes }).toEqual(NO_RUN_ACTIVITY)
      expect(result.since.writes).toEqual([{ path: result.pending.replace(/\.pending$/, '.last-applied'), ok: true }, { path: result.pending, ok: true }])
      if (which === 'config file') {
        expect(result.lines).toHaveLength(1)
        expect(result.lines![0]).toStartWith(`INVALID: the configuration file "${result.config}" cannot be read`)
        expect(result.lines![0]).toEndWith(' Nothing will be applied.')
        const error = result.lines![0]!.slice('INVALID: '.length, -' Nothing will be applied.'.length)
        expect(result.since.logs).toEqual([invalidLogged(error, true, result.pending)])
      } else {
        expect(result.lines).toEqual([
          previewHeader({ credentials: 1 }),
          credentialsChangedLine(result.alpha, 'kept', 'credentials file is not a regular file'),
          ...result.reviewLines,
        ])
        expect(result.since.logs).toEqual(loggedPreview(result.lines!, true, result.pending))
      }
      assertNoLeak({ result, stderr })
    },
    15_000,
  )
})

// ---------------------------------------------------------------------------
// The pending-change preview (preview half)
// ---------------------------------------------------------------------------

describe('the pending-change preview in the pending file and the server log', () => {
  test('removing B and moving C’s working_directory writes a preview with a DESTRUCTIVE line for each, logged once as reload-preview lines equal to the file’s body, and nothing is applied over many ticks', async () => {
    const { run, personas } = await running(['alpha', 'bravo', 'charlie'])
    const [alpha, , charlie] = personas
    const moved = join(dirname(charlie!.working_directory), 'moved')
    h.makeWorkingDirectory({ working_directory: moved })
    const cp = run.checkpoint()

    h.writeConfig(configOf(alpha!, withIndependentDestination({ ...charlie!, working_directory: moved })))
    await run.ticks.ticks(50)

    assertNoLeak(run.captured())
    const destructive = [removedLine('bravo'), destructiveLine('charlie', 'working_directory', moved)]
    expect(h.pendingLines()).toEqual([...[previewHeader({ removed: 1, destructive: 1 }), ...destructive], ...h.reviewLines()])
    expect(h.pendingDestructiveLines()).toEqual(destructive)
    // Logged once, over several lines, each classed reload-preview, the header pointing at the file; nothing else
    // written, logged or applied: no teardown, bring-up, launch, reconnect or in-place update.
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.previewEmissions()).toEqual([loggedPreview()])
    expect(run.since(cp).logs.every((line) => line.startsWith(`[slack] ${RELOAD_PREVIEW}: `))).toBe(true)
    expect(run.since(cp).logs[0]).toEndWith(previewFileSuffix())
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    expectNoPostNoLeak(run)
  })

  test('(tick path): a restart from the record with an unconfirmed edit brings back every recorded persona with no operator step, and its first check previews the edit', async () => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    // The first start has no record: it applies and records config.json.
    const configBytes = h.writeConfig(configOf(alpha!, bravo!))
    const first = await h.start()
    expect(first.outcome).toMatchObject({ kind: 'applied', source: 'config' })
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    await first.stop()

    // While the server is down, bravo is dropped from config.json. The reboot has fresh in-memory state and no pending file.
    h.writeConfig(configOf(alpha!))
    expect(h.pendingExists()).toBe(false)
    const run = await h.startDetecting()

    expect(run.outcome).toMatchObject({ kind: 'applied', source: 'record' })
    expect(broughtUp(run)).toEqual(keysOf('alpha', 'bravo'))
    expect(run.lifecycle.keys('launch').sort()).toEqual(keysOf('alpha', 'bravo'))
    expect(run.lifecycle.of('teardown')).toEqual([])
    const cp = run.checkpoint()

    await run.ticks.ticks(10)

    expect(h.pendingLines()).toEqual([previewHeader({ removed: 1 }), removedLine('bravo'), ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expectNoPostNoLeak(first, run)
  })

  test.each<{ label: string; broken: (persona: PersonaInput) => void }>([
    { label: 'a missing credentials file, then created', broken: () => undefined },
    { label: 'invalid credentials content, then fixed', broken: (p) => void h.writeCredentialsContent(p, 'not json') },
  ])('(preview half): a persona broken by $label is previewed as brought up, not reconnected, stays broken before confirmation, and putting the broken file back clears it', async ({ broken }) => {
    const [bravo] = materialized('bravo')
    const alpha = h.persona('alpha')
    h.makeWorkingDirectory(alpha)
    broken(alpha)
    h.writeRecord(configOf(alpha, bravo!))
    h.writeConfig(configOf(alpha, bravo!))
    const run = await h.startDetecting()
    await run.ticks.tick()
    expect(run.lifecycle.outcome(h.key('alpha'))).toBe('broken')
    expect(h.pendingExists()).toBe(false)
    const restore = h.saveCredentials(alpha)
    const cp = run.checkpoint()

    h.writeCredentials(alpha)
    await run.ticks.ticks(20)

    // Checked while the pending file exists: the new token set is in neither it nor the log.
    assertNoLeak(run.captured())
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, 'bring-up')], ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.lifecycle.outcome(h.key('alpha'))).toBe('broken')

    restore()
    const back = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(back)).toEqual(pendingRemoved())
    expectNoPostNoLeak(run)
  })

  test('the tick compares real paths: alpha’s working_directory rewritten as a symlink to the same directory is no effective change, never DESTRUCTIVE', async () => {
    const { run, personas } = await running(['alpha'])
    const [alpha] = personas
    const link = join(h.root, 'links', 'alpha-work')
    h.makeWorkingDirectory({ working_directory: dirname(link) })
    symlinkSync(alpha!.working_directory, link)
    const cp = run.checkpoint()

    h.writeConfig(configOf({ ...alpha!, working_directory: link }))
    await run.ticks.ticks(5)

    // The config bytes differ, so a change is pending, but the plan finds the same real path: nothing to apply.
    expect(h.pendingLines()).toEqual([...[NO_EFFECTIVE_CHANGE_PREVIEW], ...h.reviewLines()])
    expect(h.pendingDestructiveLines()).toEqual([])
    expect(run.since(cp)).toEqual(pendingWritten())
    expectNoPostNoLeak(run)
  })

  test("the file is rewritten with no log line when only a fact changes: creating an added persona's missing working directory drops its cannot-come-up remark", async () => {
    const { run, recordBytes, personas } = await running(['alpha'])
    const delta = h.preparePersona('delta', { workingDirectory: 'missing' })
    const cp = run.checkpoint()

    h.writeConfig(configOf(personas[0]!, delta))
    await run.ticks.ticks(3)
    expect(h.pendingLines()).toEqual([...[previewHeader({ added: 1 }), addedLine('delta', ['working directory does not exist'])], ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten())
    const fingerprint = h.pendingFingerprint()

    h.makeWorkingDirectory(delta)
    const fact = run.checkpoint()
    await run.ticks.ticks(5)

    // The fingerprint (config and credentials bytes) is unchanged, so the pending state is too: one rewrite, no log.
    expect(run.since(fact)).toEqual({ ...NO_RUN_ACTIVITY, writes: [{ path: h.paths.pending, ok: true }] })
    expect(h.pendingLines()).toEqual([...[previewHeader({ added: 1 }), addedLine('delta')], ...h.reviewLines()])
    expect(h.pendingFingerprint()).toBe(fingerprint)
    expect(run.previewEmissionCount()).toBe(1)
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expectNoPostNoLeak(run)
  })

  test.each([
    { label: 'a valid candidate', invalid: false },
    { label: 'an INVALID candidate', invalid: true },
  ])('$label logged while the pending file cannot be written does not point at it; the write that succeeds later logs nothing more', async ({ invalid }) => {
    const { run, personas } = await running(['alpha', 'bravo'])
    h.failWrites({ path: h.paths.pending })
    const cp = run.checkpoint()

    if (invalid) h.writeConfigBytes(malformedWithSentinel())
    else h.writeConfig(configOf(personas[0]!))
    await run.ticks.ticks(5)

    const error = `loadPersonaConfig: malformed JSON in "${h.paths.config}" at line 3, column 5.`
    const expected = invalid ? invalidPreview(error) : [previewHeader({ removed: 1 }), removedLine('bravo'), ...h.reviewLines()]
    const logged = invalid ? [invalidLogged(error, false)] : loggedPreview(expected, false)
    expect(run.since(cp).logs).toEqual([fileFailureLine('EIO'), ...logged])
    expect(h.pendingExists()).toBe(false)

    h.clearWriteFailure()
    const cleared = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(cleared)).toEqual({ ...NO_RUN_ACTIVITY, writes: [{ path: h.paths.pending, ok: true }] })
    expect(h.pendingLines()).toEqual(expected)
    expect(run.since(cp).lifecycle).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('a fact the tick cannot gather (the bring-up state lookup throws) is logged once and previewed as not checked, never as an answer; the pass still writes and logs the preview, and the latch re-arms after a pass that gathers every fact', async () => {
    let lookupFails = false
    const { run, personas } = await running(['alpha'], {
      bringUpState: (key, state) => {
        if (lookupFails) throw new Error('the bring-up state lookup failed')
        return state(key)
      },
    })
    const [alpha] = personas
    lookupFails = true
    // Pinned by its prefix, the persona it names and its closing clause, not the whole sentence.
    const cannotCheck = expect.stringMatching(
      new RegExp(`^\\[slack\\] reload: cannot check the bring-up state of persona "alpha" \\(key=${h.key('alpha')}\\): .*; the preview `),
    )
    const unknownLine = credentialsChangedLine(alpha!, 'unchecked')
    const cp = run.checkpoint()

    h.writeCredentials(alpha!)
    await run.ticks.ticks(10)

    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), unknownLine], ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten([cannotCheck, ...loggedPreview()]))
    assertNoLeak(run.captured())

    // Gathered again: the file gets the answer (a fact, not a state change), with no log line.
    lookupFails = false
    const good = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(good)).toEqual({ ...NO_RUN_ACTIVITY, writes: [{ path: h.paths.pending, ok: true }] })
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha!)], ...h.reviewLines()])
    assertNoLeak(run.captured())

    // Failing again after a good pass is logged again, once.
    lookupFails = true
    const again = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(again)).toEqual({ ...NO_RUN_ACTIVITY, logs: [cannotCheck], writes: [{ path: h.paths.pending, ok: true }] })
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), unknownLine], ...h.reviewLines()])
    expect(run.logsOf('reload').filter((l) => l.includes('detection check failed'))).toEqual([])
    expect(run.previewEmissionCount()).toBe(1)
    expectNoPostNoLeak(run)
  })

  test('with the bring-up state unknown and the new content unusable, the line still says why the content cannot be used', async () => {
    const { run, personas } = await running(['alpha'], {
      bringUpState: () => {
        throw new Error('the bring-up state lookup failed')
      },
    })
    const [alpha] = personas
    const cp = run.checkpoint()

    h.writeCredentialsContent(alpha!, `{${LEAK_SENTINEL}`)
    await run.ticks.ticks(3)

    expect(h.pendingLines()).toEqual([...[
      previewHeader({ credentials: 1 }),
      credentialsChangedLine(alpha!, 'unchecked', CREDENTIALS_NOT_JSON),
    ], ...h.reviewLines()])
    const cannotCheck = expect.stringMatching(/^\[slack\] reload: cannot check the bring-up state of persona "alpha" /)
    expect(run.since(cp)).toEqual(pendingWritten([cannotCheck, ...loggedPreview()]))
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; state: PreparedPersonaState; causes: Array<string | RegExp> }>([
    { label: 'its credentials file missing', state: { credentials: 'missing' }, causes: ['credentials file does not exist'] },
    { label: 'its credentials file invalid', state: { credentials: 'invalid' }, causes: [/^credentials file is invalid: .+/] },
    { label: 'its credentials file a directory', state: { credentials: 'unreadable' }, causes: ['credentials file is a directory'] },
    { label: 'its working directory missing', state: { workingDirectory: 'missing' }, causes: ['working directory does not exist'] },
    { label: 'its working directory a plain file', state: { workingDirectory: 'file' }, causes: ['working directory is not a directory'] },
    {
      label: 'both its credentials file and its working directory missing',
      state: { credentials: 'missing', workingDirectory: 'missing' },
      causes: ['credentials file does not exist', 'working directory does not exist'],
    },
    { label: 'nothing wrong (the control)', state: {}, causes: [] },
  ])('an added persona with $label is previewed with every cause that stops it coming up', async ({ state, causes }) => {
    const { run, personas } = await running(['alpha'])
    const delta = h.preparePersona('delta', state)
    const cp = run.checkpoint()

    h.writeConfig(configOf(personas[0]!, delta))
    await run.ticks.ticks(5)

    assertNoLeak(run.captured())
    const lines = h.pendingLines()!
    expect(lines).toHaveLength(2 + h.reviewLines().length)
    expect(lines[0]).toBe(previewHeader({ added: 1 }))
    if (causes.every((c) => typeof c === 'string')) {
      expect(lines[1]).toBe(addedLine('delta', causes as string[]))
    } else {
      const prefix = `persona "delta" (key=${h.key('delta')}) is added but cannot come up: `
      expect(lines[1]).toStartWith(prefix)
      expect(lines[1]).toEndWith('.')
      const found = lines[1]!.slice(prefix.length, -1).split('; ')
      expect(found).toHaveLength(causes.length)
      causes.forEach((cause, i) => expect(found[i]).toMatch(cause))
    }
    expect(run.since(cp)).toEqual(pendingWritten())
    expectNoPostNoLeak(run)
  })

  // the bring-up checks an added persona's claude_config_dir before
  // its Slack step (resolveRealPathStrict: no lexical fallback), so the
  // preview lists an unresolvable one, worded as the check's `problem`
  // (without the held persona's consequence), after the credentials and
  // working-directory causes. A directory not created yet under a resolvable
  // ancestor is created by the launch, so it is not listed.
  const DANGLING_CONFIG_DIR = 'claude_config_dir cannot be resolved to a real path (ENOENT: a symlink on its path points to nothing)'
  test.each<{ label: string; state: PreparedPersonaState; configDir: () => string; causes: string[] }>([
    {
      label: 'a claude_config_dir that is a symlink pointing to nothing',
      state: {},
      configDir: () => danglingLink('dangling-config'),
      causes: [DANGLING_CONFIG_DIR],
    },
    {
      label: 'a claude_config_dir under a symlink pointing to nothing',
      state: {},
      configDir: () => join(danglingLink('dangling-parent'), 'claude'),
      causes: [DANGLING_CONFIG_DIR],
    },
    {
      label: 'a claude_config_dir not created yet under an existing ancestor (the control: the launch creates it)',
      state: {},
      configDir: () => join(h.root, 'not-created-yet', 'claude'),
      causes: [],
    },
    {
      label: 'its credentials file missing and a claude_config_dir pointing to nothing',
      state: { credentials: 'missing' },
      configDir: () => danglingLink('dangling-config'),
      causes: ['credentials file does not exist', DANGLING_CONFIG_DIR],
    },
    {
      label: 'its credentials file and working directory missing and a claude_config_dir pointing to nothing',
      state: { credentials: 'missing', workingDirectory: 'missing' },
      configDir: () => danglingLink('dangling-config'),
      causes: ['credentials file does not exist', 'working directory does not exist', DANGLING_CONFIG_DIR],
    },
  ])('an added persona with $label is previewed with every cause that stops it coming up', async ({ state, configDir, causes }) => {
    const { run, personas } = await running(['alpha'])
    const dir = configDir()
    const delta = h.preparePersona('delta', state, { claude_config_dir: dir })
    const cp = run.checkpoint()

    h.writeConfig(configOf(personas[0]!, delta))
    await run.ticks.ticks(5)

    expect(h.pendingLines()).toEqual([...[previewHeader({ added: 1 }), addedLine('delta', causes)], ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten())
    // The preview never creates the directory it checks.
    expect(existsSync(dir)).toBe(false)
    assertNoLeak(run.captured())
    expectNoPostNoLeak(run)
  })

  test('once the dangling claude_config_dir link\'s target exists, the added persona is previewed as able to come up', async () => {
    const { run, personas } = await running(['alpha'])
    const target = join(h.root, 'config-target')
    const link = join(h.root, 'config-link')
    symlinkSync(target, link)
    const delta = h.preparePersona('delta', {}, { claude_config_dir: link })

    h.writeConfig(configOf(personas[0]!, delta))
    await run.ticks.ticks(3)
    expect(h.pendingLines()).toEqual([...[previewHeader({ added: 1 }), addedLine('delta', [DANGLING_CONFIG_DIR])], ...h.reviewLines()])

    mkdirSync(target)
    await run.ticks.ticks(3)
    expect(h.pendingLines()).toEqual([...[previewHeader({ added: 1 }), addedLine('delta')], ...h.reviewLines()])
    expect(run.previewEmissionCount()).toBe(1)
    assertNoLeak(run.captured())
    expectNoPostNoLeak(run)
  })

  // merge-prep: a confirmed claude_config_dir change to a
  // directory that cannot be resolved holds the persona at its next launch
  // (its Slack connection closed, its launch waiting), so the preview warns on
  // the change's own line, with the added persona's check and wording. It is
  // a warning, not a refusal: the confirmation still applies the change.
  const NEXT_LAUNCH_FRESH = 'takes effect at its next launch, which starts fresh (the conversation is not resumed), instance kept until then'
  test.each<{ label: string; configDir: () => string; warned: boolean }>([
    { label: 'a symlink pointing to nothing', configDir: () => danglingLink('dangling-config'), warned: true },
    { label: 'a directory under a symlink pointing to nothing', configDir: () => join(danglingLink('dangling-parent'), 'claude'), warned: true },
    { label: 'a directory not created yet under an existing ancestor (the control)', configDir: () => join(h.root, 'not-created-yet', 'claude'), warned: false },
  ])("a persona's own claude_config_dir changed to $label is previewed with the warning exactly when it cannot be resolved, and the confirmation applies it", async ({ configDir, warned }) => {
    const { run, personas } = await running(['alpha'])
    const [alpha] = personas
    const dir = configDir()
    const cp = run.checkpoint()

    h.writeConfig(configOf({ ...requireClaudePersona(alpha!), claude_config_dir: dir }))
    await run.ticks.ticks(3)

    const warning = warned ? `; but at that launch it cannot come up: ${DANGLING_CONFIG_DIR}` : ''
    expect(h.pendingLines()).toEqual([...[
      previewHeader({ inPlace: 1 }),
      `${personaRef('alpha')}: claude_config_dir changed: ${NEXT_LAUNCH_FRESH}${warning}.`,
    ], ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten())
    // The preview never creates the directory it checks.
    expect(existsSync(dir)).toBe(false)

    h.confirm()
    await run.ticks.tick()
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ inPlace: 1 })])
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test('a changed top-level claude_config_dir that cannot be resolved warns on its settings line, naming every persona that inherits it', async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const dir = danglingLink('dangling-default')
    const cp = run.checkpoint()

    h.writeConfig({ ...configOf(...personas), claude_config_dir: dir })
    await run.ticks.ticks(3)

    const inheritors = `${JSON.stringify('alpha')} (key=${h.key('alpha')}), ${JSON.stringify('bravo')} (key=${h.key('bravo')})`
    expect(h.pendingLines()).toEqual([...[
      previewHeader({ settings: 1 }),
      `server-wide setting claude_config_dir changed: inherited by ${inheritors}; ` +
        "takes effect at each one's next launch, which starts fresh (the conversation is not resumed), instance kept until then; " +
        `but at that launch ${inheritors} cannot come up: ${DANGLING_CONFIG_DIR}.`,
    ], ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten())
    assertNoLeak(run.captured())
    expectNoPostNoLeak(run)
  })

  test("once the changed claude_config_dir's link target exists, the preview drops the warning", async () => {
    const { run, personas } = await running(['alpha'])
    const [alpha] = personas
    const target = join(h.root, 'config-target')
    const link = join(h.root, 'config-link')
    symlinkSync(target, link)

    h.writeConfig(configOf({ ...requireClaudePersona(alpha!), claude_config_dir: link }))
    await run.ticks.ticks(3)
    expect(h.pendingLines()![1]).toBe(`${personaRef('alpha')}: claude_config_dir changed: ${NEXT_LAUNCH_FRESH}; but at that launch it cannot come up: ${DANGLING_CONFIG_DIR}.`)

    mkdirSync(target)
    await run.ticks.ticks(3)
    expect(h.pendingLines()).toEqual([...[previewHeader({ inPlace: 1 }), `${personaRef('alpha')}: claude_config_dir changed: ${NEXT_LAUNCH_FRESH}.`], ...h.reviewLines()])
    expect(run.previewEmissionCount()).toBe(1)
    expectNoPostNoLeak(run)
  })

  test('in dry run an added persona is never judged by its credentials: no credentials file is read and only a working-directory cause appears', async () => {
    const [alpha] = materialized('alpha')
    h.writeRecord(configOf(alpha!))
    h.writeConfig(configOf(alpha!))
    const run = await h.startDetecting({ dryRun: true })
    await run.ticks.tick()
    const delta = h.preparePersona('delta', { credentials: 'missing', workingDirectory: 'missing' })

    h.writeConfig(configOf(alpha!, delta))
    await run.ticks.ticks(3)
    expect(h.pendingLines()).toEqual([...[previewHeader({ added: 1 }), addedLine('delta', ['working directory does not exist'])], ...h.reviewLines()])

    h.makeWorkingDirectory(delta)
    await run.ticks.ticks(3)
    expect(h.pendingLines()).toEqual([...[previewHeader({ added: 1 }), addedLine('delta')], ...h.reviewLines()])
    expect(run.tickCredentialsReads).toEqual([])
    expect(run.tickDirectoryChecks.length).toBeGreaterThan(0)
    expect(run.previewEmissionCount()).toBe(1)
    expectNoPostNoLeak(run)
  })

  test('unchanged and modified personas are not probed: each check reads each referenced credentials file once and checks only the added persona’s working directory', async () => {
    const { run, personas } = await running(['alpha', 'bravo', 'charlie'])
    const [alpha, bravo, charlie] = personas
    const delta = h.preparePersona('delta')
    const reads = run.tickCredentialsReads.length
    const checks = run.tickDirectoryChecks.length

    // alpha unchanged, bravo modified in place, charlie unchanged, delta added.
    h.writeConfig(configOf(alpha!, { ...bravo!, channels: [{ id: bravo!.channels![0]!.id, delivery: 'mentions' }] }, charlie!, delta))
    await run.ticks.ticks(3)

    // bravo's in-place line is worded in reload-preview.test.ts; here the header counts it.
    expect(h.pendingHeader()).toBe(previewHeader({ added: 1, inPlace: 1 }))
    expect(h.pendingLines()).toHaveLength(3 + h.reviewLines().length)
    expect(h.pendingLines()).toContain(addedLine('delta'))
    const perCheck = [alpha!, bravo!, charlie!, delta].map((p) => p.credentials_file)
    expect(run.tickCredentialsReads.slice(reads)).toEqual([...perCheck, ...perCheck, ...perCheck])
    expect(run.tickDirectoryChecks.slice(checks)).toEqual([delta.working_directory, delta.working_directory, delta.working_directory])
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// The own Operator Prompt File check
// ---------------------------------------------------------------------------

describe("the tick checks a persona's own Operator Prompt File and warns on its line, and the warning never blocks confirmation", () => {
  /** A persona's own `append_system_prompt_file` change line, ending with the own-form warning for `problem`. */
  function ownPromptFileLine(name: string, problem: string | typeof FACT_UNKNOWN | undefined): string {
    return (
      `${personaRef(name)}: append_system_prompt_file changed: ${nextLaunchClause('append_system_prompt_file', 'own')}` +
      `${ownPromptFileWarning(problem)}.`
    )
  }

  /** A path under the harness root for an Operator Prompt File; nothing is created there. */
  function promptPath(name: string): string {
    return join(h.root, 'prompts', name)
  }

  /** The override that records each check and answers with the production check. */
  const productionCheck: ReloadRunOptions['operatorPromptFileProblem'] = (path, check) => check(path)

  test.each<{ label: string; make: (path: string) => void; problem: string }>([
    { label: 'a path that does not exist', make: () => undefined, problem: configReadFailurePredicate('ENOENT') },
    { label: 'a directory', make: (path) => h.replaceWithDirectory(path), problem: OPERATOR_PROMPT_FILE_NOT_REGULAR },
  ])('(tick path, production check): a persona given its own append_system_prompt_file at $label writes the pending file once with the own-form warning, logged once as its body, and calls nothing', async ({ make, problem }) => {
    const { run, personas } = await running(['alpha'])
    const path = promptPath('alpha.md')
    make(path)
    const cp = run.checkpoint()

    h.writeConfig(configOf({ ...personas[0]!, append_system_prompt_file: path }))
    await run.ticks.ticks(5)

    assertNoLeak(run.captured())
    expect(h.pendingLines()).toEqual([previewHeader({ inPlace: 1 }), ownPromptFileLine('alpha', problem), ...h.reviewLines()])
    // One write and one emission equal to the file's body; no lifecycle call, Slack client or Slack call.
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.previewEmissions()).toEqual([loggedPreview()])
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    // No override: the controller used its production default, so the harness recorded nothing.
    expect(run.promptFileChecks).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('one pass checks a path once however many lines ask about it: an own line and a top-level system_prompt_mode line', async () => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    const shared = promptPath('shared.md')
    // alpha sets its own mode and file; bravo its own file but inherits the mode, `none` at the top level.
    const appliedAlpha: PersonaInput = { ...alpha!, system_prompt_mode: 'append', append_system_prompt_file: promptPath('alpha.md') }
    const ownBravo: PersonaInput = { ...bravo!, append_system_prompt_file: shared }
    h.writeRecord({ ...configOf(appliedAlpha, ownBravo), system_prompt_mode: 'none' })
    h.writeConfig({ ...configOf(appliedAlpha, ownBravo), system_prompt_mode: 'none' })
    const run = await h.startDetecting({ operatorPromptFileProblem: productionCheck })
    await run.ticks.tick()
    expect(h.pendingExists()).toBe(false)
    expect(run.promptFileChecks).toEqual([])
    const cp = run.checkpoint()

    // alpha's own file moves to bravo's, and the top-level mode turns `append` for bravo.
    h.writeConfig({ ...configOf({ ...appliedAlpha, append_system_prompt_file: shared }, ownBravo), system_prompt_mode: 'append' })
    await run.ticks.ticks(3)

    assertNoLeak(run.captured())
    const lines = h.pendingLines()!
    expect(lines).toContain(ownPromptFileLine('alpha', configReadFailurePredicate('ENOENT')))
    const modeLine = lines.find((line) => line.startsWith('server-wide setting system_prompt_mode changed: '))
    expect(modeLine).toEndWith(
      `${inheritedPromptFileWarnings([{ name: 'bravo', key: h.key('bravo'), ownPromptFileProblem: configReadFailurePredicate('ENOENT') }])}.`,
    )
    // Both lines ask about the same path: one check per pass, three passes.
    expect(run.promptFileChecks).toEqual([shared, shared, shared])
    expect(run.since(cp)).toEqual(pendingWritten())
    expectNoPostNoLeak(run)
  })

  test('a persona the plan does not consult is never checked: Effective mode none, an inherited file, no prompt-key change; and an INVALID candidate checks nothing', async () => {
    const [alpha, bravo, charlie] = materialized('alpha', 'bravo', 'charlie')
    const ownAlpha: PersonaInput = { ...alpha!, system_prompt_mode: 'append', append_system_prompt_file: promptPath('alpha.md') }
    const ownCharlie: PersonaInput = { ...charlie!, append_system_prompt_file: promptPath('charlie.md') }
    h.writeRecord(configOf(ownAlpha, bravo!, ownCharlie))
    h.writeConfig(configOf(ownAlpha, bravo!, ownCharlie))
    const run = await h.startDetecting({ operatorPromptFileProblem: productionCheck })
    await run.ticks.tick()
    expect(h.pendingExists()).toBe(false)
    const cp = run.checkpoint()

    // alpha turns its own mode to none and moves its own file; bravo inherits a new top-level file; charlie changes only its delivery.
    h.writeConfig({
      ...configOf(
        { ...ownAlpha, system_prompt_mode: 'none', append_system_prompt_file: promptPath('alpha-moved.md') },
        bravo!,
        { ...ownCharlie, channels: [{ id: charlie!.channels![0]!.id, delivery: 'mentions' }] },
      ),
      append_system_prompt_file: promptPath('top-level.md'),
    })
    await run.ticks.ticks(3)

    assertNoLeak(run.captured())
    expect(h.pendingExists()).toBe(true)
    expect(run.since(cp)).toEqual(pendingWritten())
    expect((h.pendingLines() ?? []).some((line) => line.includes('its own append_system_prompt_file'))).toBe(false)
    expect(run.promptFileChecks).toEqual([])

    // An INVALID candidate that would otherwise ask about alpha's own file: nothing is checked.
    const invalid = run.checkpoint()
    h.writeConfig({
      ...configOf({ ...ownAlpha, append_system_prompt_file: promptPath('alpha-moved.md') }, bravo!, ownCharlie),
      system_prompt_mode: 'bogus',
    })
    await run.ticks.ticks(3)
    assertNoLeak(run.captured())
    expect(h.pendingLines()![0]).toStartWith('INVALID: ')
    expect(run.since(invalid)).toEqual(pendingWritten([expect.stringMatching(new RegExp(`^\\[slack\\] ${RELOAD_INVALID}: `))]))
    expect(run.promptFileChecks).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('a check that throws is logged once and previewed as not checked; a pass that gathers every fact rewrites the file unlogged and re-arms the line', async () => {
    const CONTENT = 'operator prompt body that no log line may show'
    let checkFails = false
    const { run, personas } = await running(['alpha'], {
      operatorPromptFileProblem: (path, check) => {
        if (checkFails) throw new Error('the prompt file check failed')
        return check(path)
      },
    })
    const path = promptPath('alpha.md')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, CONTENT)
    const [what, cause] = OPERATOR_PROMPT_FILE_CHECK_FAILURE
    const cannotCheck = expect.stringContaining(`[slack] reload: cannot check ${what}: ${describeThrownValue(cause)}`)
    checkFails = true
    const cp = run.checkpoint()

    h.writeConfig(configOf({ ...personas[0]!, append_system_prompt_file: path }))
    await run.ticks.ticks(10)

    assertNoLeak(run.captured())
    expect(h.pendingLines()).toEqual([previewHeader({ inPlace: 1 }), ownPromptFileLine('alpha', FACT_UNKNOWN), ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten([cannotCheck, ...loggedPreview()]))
    expect(run.logs.some((line) => line.includes(CONTENT))).toBe(false)
    expect(h.readPendingText()).not.toContain(CONTENT)

    // Gathered again: the file is readable, so the warning goes, with a rewrite and no log line.
    checkFails = false
    const good = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(good)).toEqual({ ...NO_RUN_ACTIVITY, writes: [{ path: h.paths.pending, ok: true }] })
    expect(h.pendingLines()).toEqual([previewHeader({ inPlace: 1 }), ownPromptFileLine('alpha', undefined), ...h.reviewLines()])

    // Failing again after a good pass is logged again, once.
    checkFails = true
    const again = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(again)).toEqual({ ...NO_RUN_ACTIVITY, logs: [cannotCheck], writes: [{ path: h.paths.pending, ok: true }] })
    expect(h.pendingLines()).toEqual([previewHeader({ inPlace: 1 }), ownPromptFileLine('alpha', FACT_UNKNOWN), ...h.reviewLines()])
    expect(run.logsOf('reload').filter((l) => l.includes('detection check failed'))).toEqual([])
    expect(run.previewEmissionCount()).toBe(1)
    expectNoPostNoLeak(run)
  })

  test('one confirmation applies a pending change with the warning, next launch with no lifecycle call; the applying pass checks the confirmed path, and a later pass with nothing pending checks nothing', async () => {
    const { run, personas } = await running(['alpha'], { operatorPromptFileProblem: productionCheck })
    const path = promptPath('alpha.md')
    const configBytes = h.writeConfig(configOf({ ...personas[0]!, append_system_prompt_file: path }))
    await run.ticks.tick()
    assertNoLeak(run.captured())
    expect(h.pendingLines()).toEqual([previewHeader({ inPlace: 1 }), ownPromptFileLine('alpha', configReadFailurePredicate('ENOENT')), ...h.reviewLines()])
    const asked = run.promptFileChecks.length
    const cp = run.checkpoint()

    await (await run.confirmPending()).applying

    // confirmPending refreshes the preview. The applying tick shares
    // a single check across both authority revalidations.
    expect(run.promptFileChecks.slice(asked)).toEqual([path, path])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ inPlace: 1 })])
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(h.pendingExists()).toBe(false)
    expect(existsSync(h.paths.apply)).toBe(false)
    // A prompt-key change is next-launch: the persona keeps its instance, with no per-persona call.
    expect(run.since(cp).lifecycle.filter((record) => record.key === h.key('alpha'))).toEqual([])

    const settled = run.promptFileChecks.length
    const later = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.promptFileChecks.slice(settled)).toEqual([])
    expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Detection in dry run
// ---------------------------------------------------------------------------

describe('in dry run, detection ignores credentials files', () => {
  test('a credentials rotation with the config file equal to the record is never pending', async () => {
    const [alpha] = materialized('alpha')
    h.writeRecord(configOf(alpha!))
    h.writeConfig(configOf(alpha!))
    const run = await h.startDetecting({ dryRun: true })
    // A dry-run bring-up reads no credentials file, so nothing is held to compare with.
    expect(run.bringUps.credentialsDigest(h.key('alpha'))).toBeUndefined()
    const cp = run.checkpoint()

    h.writeCredentials(alpha!)
    await run.ticks.ticks(5)
    h.deleteCredentials(alpha!)
    await run.ticks.ticks(5)

    expect(run.since(cp)).toEqual({ ...NO_RUN_ACTIVITY, writes: [h.lastAppliedWrite()] })
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test('with a config edit pending, the fingerprint covers config bytes and authority revision and a credentials change rewrites nothing', async () => {
    const [alpha] = materialized('alpha')
    const recordBytes = h.writeRecord(configOf(alpha!))
    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    const run = await h.startDetecting({ dryRun: true })
    await run.ticks.tick()
    const fingerprint = h.pendingFingerprint()
    expect(fingerprint).toBe(reviewLedger(run.controller.sharedChannels()!.snapshot())!.active!.fingerprint)
    const cp = run.checkpoint()

    // Rotated, then unusable (malformed, deleted, a directory): no credentials line and no cause, ever.
    h.writeCredentials(alpha!)
    await run.ticks.ticks(5)
    h.writeCredentialsContent(alpha!, `{${LEAK_SENTINEL}`)
    await run.ticks.ticks(2)
    h.deleteCredentials(alpha!)
    await run.ticks.ticks(2)
    h.makeCredentialsUnreadable(alpha!)
    await run.ticks.ticks(2)

    expect(run.since(cp)).toEqual(NO_RUN_ACTIVITY)
    expect(h.pendingFingerprint()).toBe(fingerprint)
    expect(h.pendingLines()).toEqual([...[NO_EFFECTIVE_CHANGE_PREVIEW], ...h.reviewLines()])
    expect(run.tickCredentialsReads).toEqual([])
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Pending-file write and delete failures
// ---------------------------------------------------------------------------

describe('a pending-file write or delete that fails is logged once per episode and retried', () => {
  test.each([
    { step: 'openSync', code: 'EIO' },
    { step: 'renameSync', code: 'EROFS' },
  ] as const)('a write failing at $step ($code) is logged once over many checks, applies nothing, and succeeds at the first check after', async ({ step, code }) => {
    const { run, recordBytes } = await running(['alpha'])
    h.failWrites({ path: h.paths.pending, step, code })
    const cp = run.checkpoint()

    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.ticks(10)

    const failedWrites = (n: number) => Array.from({ length: n }, () => ({ path: h.paths.pending, ok: false }))
    const since = run.since(cp)
    // The failure, then the preview logged once, not pointing at a file that was never written.
    expect(since.logs).toEqual([fileFailureLine(code), ...loggedPreview([NO_EFFECTIVE_CHANGE_PREVIEW, ...h.reviewLines()], false)])
    expect(since.writes).toEqual([h.lastAppliedWrite(), ...failedWrites(10)])
    expect({ ...since, logs: NO_RUN_ACTIVITY.logs, writes: NO_RUN_ACTIVITY.writes }).toEqual(NO_RUN_ACTIVITY)
    expect(h.configDirEntries()).toEqual(['config.json', 'config.json.last-applied'])

    h.clearWriteFailure()
    const cleared = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(cleared)).toEqual({ ...NO_RUN_ACTIVITY, writes: [{ path: h.paths.pending, ok: true }] })
    expect(h.pendingExists()).toBe(true)

    // The success ended the episode: in the same pending state, the next failing write is logged again.
    h.remove(h.paths.pending)
    h.failWrites({ path: h.paths.pending, step, code })
    const again = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(again)).toEqual({ ...NO_RUN_ACTIVITY, logs: [fileFailureLine(code)], writes: failedWrites(5) })
    expectNoPostNoLeak(run)
  })

  test('a write whose directory sync fails is logged once and written again at the next check', async () => {
    const { run, recordBytes } = await running(['alpha'])
    // The second fsync is the directory's, after the rename.
    h.failWrites({ path: h.paths.pending, step: 'fsyncSync', call: 2 })
    const cp = run.checkpoint()

    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.ticks(5)

    // An unsynced write still put the preview in place, so the logged preview points at it.
    expect(run.since(cp).logs).toEqual([fileFailureLine('EIO'), ...loggedPreview([NO_EFFECTIVE_CHANGE_PREVIEW, ...h.reviewLines()])])
    expect(run.logsOf('reload')).toEqual([fileFailureLine('EIO')])
    expect(run.since(cp).writes).toEqual([
      h.lastAppliedWrite(),
      { path: h.paths.pending, ok: false },
      { path: h.paths.pending, ok: true },
    ])
    expect(h.pendingExists()).toBe(true)
    expect(run.since(cp).lifecycle).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('a delete that fails after a revert is logged once over many checks; reload-nothing-pending follows the delete that succeeds', async () => {
    const { run, recordBytes } = await running(['alpha'])
    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.tick()
    h.failRemoves()
    const cp = run.checkpoint()

    h.writeConfigBytes(sourceBytesOf(recordBytes))
    await run.ticks.ticks(10)

    const failedRemoves = (n: number) =>
      Array.from({ length: n }, () => ({ path: h.paths.pending, ok: false, removed: undefined, unsynced: false }))
    expect(run.since(cp)).toEqual({ ...NO_RUN_ACTIVITY, logs: [fileFailureLine('EIO')], writes: [h.lastAppliedWrite()], removes: failedRemoves(10) })
    expect(h.pendingExists()).toBe(true)

    h.clearRemoveFailure()
    const cleared = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(cleared)).toEqual(pendingRemoved(undefined, false))

    // The success ended the episode: with nothing pending still, the next failing delete is logged again.
    h.writePendingBytes('placed by hand')
    h.failRemoves()
    const again = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(again)).toEqual({ ...NO_RUN_ACTIVITY, logs: [fileFailureLine('EIO')], removes: failedRemoves(5) })
    expectNoPostNoLeak(run)
  })

  test('a delete whose directory sync fails counts as removed: logged once, then reload-nothing-pending, and never retried', async () => {
    const { run, recordBytes } = await running(['alpha'])
    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.tick()
    h.failRemoves({ step: 'fsyncSync' })
    const cp = run.checkpoint()

    h.writeConfigBytes(sourceBytesOf(recordBytes))
    await run.ticks.ticks(5)

    expect(run.since(cp)).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [fileFailureLine('EIO'), nothingPendingRemoved()],
      writes: [h.lastAppliedWrite()],
      removes: [{ path: h.paths.pending, ok: true, removed: true, unsynced: true }],
    })
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test('each change of the pending state starts a new episode: with writes failing, an edit, a revert and the same edit again log the write failure twice', async () => {
    const { run, recordBytes } = await running(['alpha'])
    h.failWrites({ path: h.paths.pending })
    const cannotWrite = fileFailureLine('EIO')
    const cp = run.checkpoint()

    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.ticks(3)
    expect(run.logsOf('reload')).toEqual([cannotWrite])

    // Nothing was ever written, so the revert has nothing to remove.
    h.writeConfigBytes(sourceBytesOf(recordBytes))
    await run.ticks.ticks(3)
    expect(run.logsOf(RELOAD_NOTHING_PENDING)).toEqual([NOTHING_PENDING])

    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.ticks(3)
    expect(run.logsOf('reload')).toEqual([cannotWrite, cannotWrite])
    expect(run.previewEmissionCount()).toBe(2)
    expect(run.since(cp).removes).toEqual([])
    expect(run.since(cp).lifecycle).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('a detection check that throws is logged once over many checks, and the next good check writes the pending file', async () => {
    let lookupFails = false
    const { run, recordBytes } = await running(['alpha'], {
      heldCredentialsDigest: (key, held) => {
        if (lookupFails) throw new Error('the held-digest lookup failed')
        return held(key)
      },
    })
    lookupFails = true
    const cp = run.checkpoint()

    h.writeConfigBytes(withNewline(sourceBytesOf(recordBytes)))
    await run.ticks.ticks(10)

    expect(run.since(cp)).toEqual({ ...NO_RUN_ACTIVITY, logs: [expect.stringMatching(/^\[slack\] reload: detection check failed/)] })
    expect(h.pendingExists()).toBe(false)

    lookupFails = false
    const good = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(good)).toEqual(pendingWritten())
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Confirmation and apply (last clause)
// ---------------------------------------------------------------------------

/** The `reload-applied` line of a confirmed change with these counts (the preview header's terms). */
function appliedLogged(c: PreviewCounts = {}): string {
  return (
    `[slack] ${RELOAD_APPLIED}: applied the confirmed configuration change without a restart (${countsText(c)}); ` +
    `the last-applied record ${JSON.stringify(h.paths.lastApplied)} now holds it`
  )
}

/** The `reload-noop` line. */
function noopLogged(): string {
  return (
    `[slack] ${RELOAD_NOOP}: the confirmed configuration has no effective change, so no persona and no server-wide ` +
    `setting changed; the last-applied record ${JSON.stringify(h.paths.lastApplied)} was rewritten with it`
  )
}

/** The `reload-invalid` line of a confirmed invalid candidate, carrying the loader's full error. */
function confirmedInvalidLogged(error: string): string {
  return `[slack] ${RELOAD_INVALID}: the confirmed configuration is invalid, so nothing is applied: ${error}`
}

/** Why a confirmation is stale, as its `reload-stale-confirmation` line says it. */
const STALE_MISMATCH =
  'does not match the configuration as it stands (the configuration file or a credentials file it references ' +
  'changed after that preview was written)'
const STALE_MALFORMED = 'holds no well-formed fingerprint (it is not a pending-change file as the server writes it)'
const STALE_TOO_LARGE = 'is larger than the 64 KiB limit'

/** The one `reload-stale-confirmation` line. */
function staleLogged(what: string): string {
  return `[slack] ${RELOAD_STALE_CONFIRMATION}: the confirmation ${JSON.stringify(h.paths.apply)} ${what}; nothing is applied`
}

/** Matches the line of a confirmation whose delete failed with `code` (its opening words, the apply path and the code). */
function undeletableLogged(code: string): string {
  return failureLine('[slack] reload: cannot remove the confirmation ', h.paths.apply, code)
}

/** Matches the line of a confirmation removed although its directory sync failed with `code`. */
function removedUnsyncedLogged(code: string): string {
  return failureLine('[slack] reload: removed the confirmation ', h.paths.apply, code)
}

/** A durable delete that removed the confirmation, and one that failed. */
function applyRemoved(): ReloadRunActivity['removes'][number] {
  return { path: h.paths.apply, ok: true, removed: true, unsynced: false }
}
function applyNotRemoved(): ReloadRunActivity['removes'][number] {
  return { path: h.paths.apply, ok: false, removed: undefined, unsynced: false }
}

/** The retired-key record removed durably: a failed rewrite's restore to the empty record held before the apply. */
function retiredKeysRemoved(): ReloadRunActivity['removes'][number] {
  return { path: h.retiredKeysFile, ok: true, removed: true, unsynced: false }
}

/**
 * The retired-key store's own line for `action` (`recorded`, `restored`):
 * its wording is the store's, so it is matched by the store's prefix and
 * the action only.
 */
function retiredKeysLogged(action: 'recorded' | 'restored'): string {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return expect.stringMatching(new RegExp(`^${escape(`${RETIRED_KEYS_LOG_PREFIX} ${action} `)}`))
}

/**
 * The hold set's begin line for the key apply step 1 recorded, once the
 * last-applied rewrite succeeded: its wording is pinned in
 * `tests/reload-apply.test.ts`, so it is matched by the hold set's prefix
 * only.
 */
function oldLifeHoldBeganLogged(): string {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return expect.stringMatching(new RegExp(`^${escape(`${OLD_LIFE_HOLD_LOG_PREFIX} began `)}`))
}

/**
 * `activity` with its lifecycle records left out: a confirmed change's
 * teardowns and bring-ups are pinned in `tests/reload-apply.test.ts`, so
 * these cases neither assert them nor their absence for a changed persona.
 */
function outsideLifecycle(activity: ReloadRunActivity): ReloadRunActivity {
  return { ...activity, lifecycle: [] }
}

/** What one step's inputs name, by class: the keys of each class the step binds to. */
type SlotActedOn = string[] | Record<string, string[]>

/** One call of a recording apply-step slot: its step, what it acted on, and what step 1 had done by then. */
interface SlotCall {
  step: ApplyStepName
  keys: SlotActedOn
  recordIsCandidate: boolean
  applied: string[] | undefined
}

/** The keys of `personas`, in order. */
function keysIn(personas: readonly { key: string }[]): string[] {
  return personas.map((p) => p.key)
}

/**
 * Apply-step slots that record each call, in order, with the keys of each
 * class their step acts on (step 2: `removed` and `destructiveOld`; step 3:
 * `inPlace`; step 4: `credentials` and `credentialsBroken`; step 5: `added`
 * and `destructiveNew`), whether the
 * record already held `candidate()` and the applied keys at that moment.
 * `failing` names the steps whose bodies reject after recording.
 */
function recordingSlots(run: () => ReloadRun, candidate: () => Buffer | undefined, failing: readonly ApplyStepName[] = []) {
  const calls: SlotCall[] = []
  const events: string[] = []
  const actedOn = (inputs: ApplyStepInputs, step: ApplyStepName): SlotActedOn => {
    switch (step) {
      case 'teardowns':
        return { removed: keysIn(inputs.removed), destructiveOld: keysIn(inputs.destructiveOld) }
      case 'in-place-updates':
        return keysIn(inputs.inPlace.map((u) => u.persona))
      case 'credentials-reconnects':
        return {
          credentials: keysIn(inputs.credentials.map((c) => c.persona)),
          credentialsBroken: keysIn(inputs.credentialsBroken.map((c) => c.persona)),
        }
      case 'bring-ups':
        return { added: keysIn(inputs.added), destructiveNew: keysIn(inputs.destructiveNew) }
    }
  }
  const slot = (step: ApplyStepName) => async (inputs: ApplyStepInputs) => {
    events.push(`start ${step}`)
    const record = h.readRecord()
    calls.push({
      step,
      keys: actedOn(inputs, step),
      recordIsCandidate: record !== undefined && candidate() !== undefined && JSON.stringify(JSON.parse(record.toString()).source) === JSON.stringify(JSON.parse(candidate()!.toString())),
      applied: run().appliedKeys(),
    })
    // A later step must not start before this one settles.
    await new Promise((done) => setImmediate(done))
    events.push(`end ${step}`)
    if (failing.includes(step)) throw new Error(`slot ${step} failed`)
  }
  const slots: ApplyStepSlots = Object.fromEntries(APPLY_STEPS.map((step) => [step, slot(step)]))
  return { slots, calls, events }
}

describe('the default step 3 body updates each persona once (lifecycleApplySlots)', () => {
  test('an in-place list naming one persona key twice gets exactly one updateInPlace for that persona, with its first entry; other personas are still updated and no other member runs', async () => {
    const previous = makeMultiPersonaConfig([{ name: 'alpha' }, { name: 'bravo' }], h.root)
    const applied = makeMultiPersonaConfig(
      [
        { name: 'alpha', channels: [{ id: 'C0TEST001', delivery: 'mentions' }] },
        { name: 'bravo', permission_prompts: 'dm', dm: { enabled: true } },
      ],
      h.root,
    )
    const [alpha, bravo] = applied.personas as [Persona, Persona]
    const [alphaPrev, bravoPrev] = previous.personas as [Persona, Persona]
    const alphaFirst: InPlaceApplyInput = { persona: alpha, previous: alphaPrev, settings: ['delivery'] }
    const bravoChange: InPlaceApplyInput = {
      persona: bravo,
      previous: bravoPrev,
      settings: ['permission_prompts', 'dm.enabled'],
    }
    const alphaAgain: InPlaceApplyInput = { persona: alpha, previous: alphaPrev, settings: ['channels'] }
    const calls: string[] = []
    const updates: InPlaceApplyInput[] = []
    const failures: string[] = []
    const members: ApplyLifecycleMembers = {
      teardown: async (persona) => void calls.push(`teardown ${persona.key}`),
      bringUp: async (persona) => void calls.push(`bringUp ${persona.key}`),
      reconnectCredentials: async (persona) => void calls.push(`reconnectCredentials ${persona.key}`),
      updateInPlace: async (change) => {
        calls.push(`updateInPlace ${change.persona.key}`)
        updates.push(change)
      },
    }
    const slots = lifecycleApplySlots(members, (step, persona) => failures.push(`${step} ${persona.key}`))
    const inputs: ApplyStepInputs = {
      previous,
      applied,
      refused: [],
      removed: [],
      added: [],
      destructiveOld: [],
      destructiveNew: [],
      inPlace: [alphaFirst, bravoChange, alphaAgain],
      credentials: [],
      credentialsBroken: [],
    }

    await slots['in-place-updates']!(inputs)

    expect(calls).toEqual([`updateInPlace ${alpha.key}`, `updateInPlace ${bravo.key}`])
    expect(updates).toHaveLength(2)
    expect(updates[0]).toBe(alphaFirst)
    expect(updates[1]).toBe(bravoChange)
    expect(failures).toEqual([])
  })
})

/**
 * A running server over `names` (see `running`) whose config file then drops
 * the last of them, checked once so the pending file holds the removal.
 */
async function pendingRemoval(names: string[], opts?: ReloadRunOptions) {
  const started = await running(names, opts)
  const configBytes = h.writeConfig(configOf(...started.personas.slice(0, -1)))
  await started.run.ticks.tick()
  expect(h.pendingHeader()).toBe(previewHeader({ removed: 1 }))
  return { ...started, configBytes, fingerprint: h.pendingFingerprint()! }
}

describe('handoffs across server lives and reviewed retirement', () => {
  const disk = () => parseSharedChannelState(h.readRecord()!, h.paths.lastApplied)!
  const outcomes = (run: ReloadRun) => run.logs.filter(line => line.startsWith(HANDOFF_NOT_APPLIED_PREFIX))
  const storeLines = (run: ReloadRun) => run.logs.filter(line => line.startsWith(RETIRED_KEYS_LOG_PREFIX))
  function checkRun(run: ReloadRun, personas: PersonaInput[]): void {
    expectNoPostNoLeak(run)
    assertNoLeak(h.serverSideFiles(h.paths.config, ...personas.map(p => p.credentials_file)))
  }

  test.each(['stop', 'crash'] as const)('simulated %s and reopen preserve a live binding without any outcome', async end => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const binding = handoffBindingFor('bravo', run.clock.now())
    expect(run.retiredKeys.putHandoffBinding('bravo', binding).outcome).toBe('written')
    const before = readHandoffBindings(h.stateDir)
    const cp = run.checkpoint()
    await run[end]()
    expect(run.since(cp).writes.filter(w => w.path === h.retiredKeysFile)).toEqual([])
    expect(outcomes(run)).toEqual([])
    checkRun(run, personas)
    const next = await h.start()
    expectOutcomeConfigIsStartPass(next, 'alpha', 'bravo')
    expect(next.retiredKeys.handoffBinding('bravo')).toEqual(binding)
    expect(next.retiredKeys.discardHandoffBindingsAtStart(new Set(next.appliedKeys()), next.clock.now())).toEqual({
      outcome: 'unchanged', discarded: [],
    })
    expect(readHandoffBindings(h.stateDir)).toEqual(before)
    expect(outcomes(next)).toEqual([])
    expect(handoffLines(h.stateDir)).toEqual([])
    checkRun(next, personas)
  })

  /** A real rejected start stages a cold replacement. Confirm only after checking the pending evidence. */
  async function confirmReplacement(personas: PersonaInput[]) {
    const input = h.writeConfig(configOf(...personas))
    const damage = h.writeRecordBytes('damaged authority')
    const request = sharedRecoveryRequest('handoff-replacement', damage, input)
    h.writeRequestBytes(configBytes(request))
    const stage = await h.start()
    expectNothingApplied(stage)
    const fingerprint = h.pendingFingerprint()!
    expect(reviewLedger(disk())!.active!.fingerprint).toBe(fingerprint)
    expect(disk().recovery).toMatchObject({ phase: 'review', request })
    checkRun(stage, personas)
    await stage.stop()
    h.confirm()
    return { input, request, fingerprint, confirmation: h.readApply()! }
  }

  test.each(['success', 'outcome append failed', 'record failed', 'activation failed', 'restore unresolved'] as const)(
    'reviewed replacement reports the discarded binding before leaving activation — %s',
    async mode => {
      const personas = materialized('bravo')
      const binding = handoffBindingFor('bravo', 0)
      const peer = handoffBindingFor('peer', 0)
      writeRetiredKeysRecord(h.stateDir, {}, new Map([['bravo', binding], ['peer', peer]]))
      const { input, request, fingerprint, confirmation } = await confirmReplacement(personas)
      const appendFails = mode === 'outcome append failed'
      const logPath = join(h.stateDir, HANDOFF_OUTCOME_LOG_FILE_NAME)
      if (appendFails) h.replaceWithDirectory(logPath)
      if (mode === 'record failed' || mode === 'restore unresolved') {
        h.failWrites({ path: h.retiredKeysFile, step: 'openSync', call: mode === 'record failed' ? 1 : undefined })
      }
      const run = await h.start({ beforeWrite(path, bytes) {
        if (mode === 'activation failed' && path === h.paths.lastApplied && activationRecord(bytes, path)) {
          h.failWrites({ path, step: 'openSync', call: 1 })
        }
      } })
      h.clearWriteFailure()
      const expected = handoffNotAppliedLine('bravo', binding, 'persona-state-torn-down', run.clock.now())
      expect(outcomes(run)).toEqual([expected])
      if (appendFails) expect(statSync(logPath).isDirectory()).toBe(true)
      else expect(handoffLines(h.stateDir)).toEqual([expected])
      expect(run.retiredKeys.handoffBinding('bravo')).toBeUndefined()
      expect(run.retiredKeys.handoffBinding('peer')).toEqual(peer)
      const state = disk()
      const ledger = reviewLedger(state)!
      const unresolved = mode === 'restore unresolved'
      if (mode === 'success' || appendFails) {
        expectOutcomeConfigIsStartPass(run, 'bravo')
        expect(run.controller.repairActivated()).toBe(true)
        expect(state.recovery?.phase).toBe('active')
        expect(ledger.outcomes[fingerprint]?.status).toBe('consumed')
        expect(run.retiredKeys.isRecorded('bravo')).toBe(true)
        expect(storeLines(run)).toHaveLength(1)
        expect(h.applyExists()).toBe(false)
      } else {
        expectNothingApplied(run)
        expect(state.recovery).toMatchObject({ phase: 'review', request })
        expect(h.readConfig()).toEqual(input)
        expect(h.readApply()).toEqual(confirmation)
        expect(ledger.outcomes[fingerprint]?.status).toBe(unresolved ? 'attempted' : 'rejected')
        expect(ledger.retirement?.fingerprint).toBe(unresolved ? fingerprint : undefined)
        expect(run.retiredKeys.isRecorded('bravo')).toBe(false)
        expect(storeLines(run)).toHaveLength(2)
        if (mode !== 'activation failed') expect(storeLines(run)[0]).toEndWith(HANDOFF_REMOVALS_HELD)
        expect(run.logs.indexOf(expected)).toBeLessThan(run.logs.indexOf(storeLines(run)[1]!))
        expect(run.logs.some(line => line.startsWith(sharedRecoveryLine(unresolved ? 'durability unresolved' : 'confirmation not activated')))).toBe(true)
      }
      expect(readHandoffBindings(h.stateDir)?.get('bravo')).toEqual(unresolved ? binding : undefined)
      expect(run.retiredKeys.putHandoffBinding('peer', peer).outcome).toBe('written')
      expect(readHandoffBindings(h.stateDir)).toEqual(new Map([['peer', peer]]))
      expect(outcomes(run)).toEqual([expected])
      if (appendFails) expect(statSync(logPath).isDirectory()).toBe(true)
      else expect(handoffLines(h.stateDir)).toEqual([expected])
      checkRun(run, personas)
    },
  )

  test.each(['ordinary', 'replacement'].flatMap(path => [false, true].map(fail => ({ path, fail }))))(
    'a real interrupted $path journal re-retires a newly bound key before recovery returns (restore fails=$fail)',
    async ({ path, fail }) => {
      const prior = { bravo: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: true } } as const
      const peer = handoffBindingFor('alpha', 0)
      writeRetiredKeysRecord(h.stateDir, prior, new Map([['alpha', peer]]))
      const stopBeforeWrite = (file: string, bytes: Uint8Array) => file === h.paths.lastApplied && activationRecord(bytes, file)
      let interrupted: ReloadRun, personas: PersonaInput[], fingerprint: string
      if (path === 'ordinary') {
        const pending = await pendingRemoval(['alpha', 'bravo'], { stopBeforeWrite })
        ;({ run: interrupted, personas, fingerprint } = pending)
        checkRun(interrupted, personas)
        h.confirm()
        await interrupted.ticks.tick()
      } else {
        personas = materialized('bravo')
        fingerprint = (await confirmReplacement(personas)).fingerprint
        interrupted = await h.start({ stopBeforeWrite })
      }
      expect(interrupted.stoppedBeforeWrite).toBe(true)
      checkRun(interrupted, personas)
      await interrupted.stop()
      const journal = reviewLedger(disk())!.retirement!
      expect(journal).toEqual({ fingerprint, recovery: {
        keys: ['bravo'], beforeBase64: Buffer.from(serializeRetiredKeys(retiredKeysRecordOf(prior))).toString('base64'),
      } })
      // Keep the interrupted authority intact. A later life has cleared the
      // retirement and acquired a new binding under that same key.
      const binding = handoffBindingFor('new-life', 0)
      const live = new Map([['alpha', peer], ['bravo', binding]])
      writeRetiredKeysRecord(h.stateDir, {}, live)
      if (fail) h.failWrites({ path: h.retiredKeysFile, step: 'openSync' })
      const run = await h.start()
      const expected = handoffNotAppliedLine('bravo', binding, 'persona-state-torn-down', run.clock.now())
      expect(outcomes(run)).toEqual([expected])
      expect(handoffLines(h.stateDir)).toEqual([expected])
      expect(storeLines(run)).toHaveLength(1)
      if (fail) expect(storeLines(run)[0]).toEndWith(HANDOFF_REMOVALS_HELD)
      expect(run.retiredKeys.handoffBinding('bravo')).toBeUndefined()
      expect(run.retiredKeys.handoffBinding('alpha')).toEqual(peer)
      expect(run.retiredKeys.isMarked('bravo')).toBe(!fail)
      const kept = new Map([['alpha', peer]])
      expect(readHandoffBindings(h.stateDir)).toEqual(fail ? live : kept)
      const ledger = reviewLedger(disk())!
      expect(ledger.retirement).toEqual(fail ? journal : undefined)
      expect(ledger.outcomes[fingerprint]?.status).toBe(fail ? 'attempted' : 'rejected')
      if (path === 'ordinary') {
        expect(run.logs).toContain(reviewRecoveryLine(fail ? 'unresolved' : 'recovered'))
        expect(run.appliedKeys()).toEqual(['alpha', 'bravo'])
        expect(run.lifecycle.startPasses.map(p => p.personas.map(persona => persona.key))).toEqual([fail ? ['alpha'] : ['alpha', 'bravo']])
        expect(run.lifecycle.keys('launch')).toEqual(fail ? ['alpha'] : ['alpha', 'bravo'])
      } else {
        expectNothingApplied(run)
        expect(disk().recovery?.phase).toBe('review')
        expect(run.logs.some(line => line.startsWith(sharedRecoveryLine(fail ? 'durability unresolved' : 'confirmation not activated')))).toBe(true)
      }
      checkRun(run, personas)
      h.clearWriteFailure()
      if (fail && path === 'ordinary') {
        expect(run.startDetection()).toBe(true)
        await run.ticks.tick()
        await until(() => run.lifecycle.keys('launch').includes('bravo'))
        expect(run.lifecycle.keys('launch')).toEqual(['alpha', 'bravo'])
        expect(reviewLedger(disk())!.retirement).toBeUndefined()
        expect(run.retiredKeys.isMarked('bravo')).toBe(true)
      } else {
        expect(run.retiredKeys.putHandoffBinding('alpha', peer).outcome).toBe('written')
      }
      expect(readHandoffBindings(h.stateDir)).toEqual(kept)
      expect(outcomes(run)).toEqual([expected])
      expect(handoffLines(h.stateDir)).toEqual([expected])
      checkRun(run, personas)
    },
  )
})

describe('confirmation and apply', () => {
  test('one rename of the pending file applies a removal: the record becomes the config bytes, the applied set shrinks, the confirmation is gone, nothing is pending and one reload-applied line is logged', async () => {
    const { run, configBytes } = await pendingRemoval(['alpha', 'bravo'])
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.appliedKeys()).toEqual(keysOf('alpha'))
    expect(run.appliedConfigs.map((c) => c.personas.map((p) => p.key))).toEqual([keysOf('alpha')])
    expect(JSON.parse(Buffer.from(run.controller.applied()!.bytes).toString())).toEqual(JSON.parse(configBytes.toString()))
    expect(h.configDirEntries()).toEqual(['config.json', 'config.json.last-applied'])
    // No reload-nothing-pending line: the apply's own line says what happened. Step 1 writes the retired-key record first.
    expect(outsideLifecycle(run.since(cp))).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [retiredKeysLogged('recorded'), oldLifeHoldBeganLogged(), appliedLogged({ removed: 1 })],
      writes: [h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()],
      removes: [applyRemoved()],
    })

    // Used once: later ticks apply nothing further.
    const after = run.checkpoint()
    await run.ticks.ticks(10)
    expect(run.since(after)).toEqual(NO_RUN_ACTIVITY)
    expectNoPostNoLeak(run)
  })

  test('a confirmed addition rewrites the record and puts the new key in the applied set, with one reload-applied line', async () => {
    const [charlie] = materialized('charlie')
    const { run, personas } = await running(['alpha'])
    const configBytes = h.writeConfig(configOf(personas[0]!, charlie!))
    await run.ticks.tick()

    h.confirm()
    await run.ticks.tick()

    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie'))
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ added: 1 })])
    expect(h.applyExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test('after an apply, detection compares with the new applied set: the old config back is previewed as an addition', async () => {
    const { run, personas } = await pendingRemoval(['alpha', 'bravo'])
    h.confirm()
    await run.ticks.tick()
    const cp = run.checkpoint()

    h.writeConfig(configOf(personas[0]!, withIndependentDestination(personas[1]!)))
    await run.ticks.ticks(3)

    expect(h.pendingHeader()).toBe(previewHeader({ added: 1 }))
    expect(h.pendingLines()).toContain(addedLine('bravo'))
    expect(run.since(cp)).toEqual(pendingWritten())
    expectNoPostNoLeak(run)
  })

  test('a confirmation made while the server was down requires a new review after the first check after a start from the record', async () => {
    const { run, recordBytes, configBytes } = await pendingRemoval(['alpha', 'bravo'])
    await run.stop()
    h.confirm()

    const next = await h.startDetecting()
    expect(next.outcome.kind === 'applied' && next.outcome.source).toBe('record')
    expect(broughtUp(next)).toEqual(keysOf('alpha', 'bravo'))
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    await next.ticks.tick()

    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(next.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
    expect(next.logsOf(RELOAD_REVIEW_OUTCOME)).toEqual([reviewOutcomeLine('superseded')])
    expect(next.appliedConfigs).toEqual([])
    assertNoLeak(next.captured())
    h.confirm(); await next.ticks.tick()
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(next.appliedKeys()).toEqual(keysOf('alpha'))
    expect(next.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ removed: 1 })])
    expect(h.applyExists()).toBe(false)
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run, next)
  })

  test('confirmation evidence survives through authority activation and is consumed after a successful application', async () => {
    const seen: Array<[string, boolean]> = []
    const { run } = await pendingRemoval(['alpha', 'bravo'], {
      beforeWrite: (path) => void (path === h.paths.lastApplied && seen.push(['record write', h.applyExists()])),
      onApplied: () => void seen.push(['onApplied', h.applyExists()]),
    })

    seen.length = 0
    h.confirm()
    await run.ticks.tick()

    expect(seen).toEqual([
      ['record write', true], // spend gesture
      ['record write', true], // activation
      ['onApplied', true],
      ['record write', false], // post-activation observation
    ])
    expectNoPostNoLeak(run)
  })

  // an invalid candidate, confirmed, changes nothing and logs the loader's full error.
  test.each<{ label: string; edit: (alpha: PersonaInput) => void; error: () => string }>([
    {
      label: 'a JSON syntax error',
      edit: () => void h.writeConfigBytes(malformedWithSentinel()),
      error: () => `loadPersonaConfig: malformed JSON in "${h.paths.config}" at line 3, column 5.`,
    },
    {
      label: 'a schema violation',
      edit: (alpha) => void h.writeConfig(configOf({ ...alpha, channels: [{ id: alpha.channels![0]!.id, delivery: 'sometimes' as 'all' }] })),
      error: () =>
        `loadPersonaConfig: invalid persona config in "${h.paths.config}": Persona config validation error: ` +
        `personas[0] "alpha" (key=${h.key('alpha')}): channels[0].delivery is invalid. Allowed values are: off, mentions, all, thread_hybrid.`,
    },
    {
      label: 'the pre-persona shape',
      edit: () => void h.writeConfig({ routes: {}, default_route: 'C0OLD' }),
      error: () =>
        `loadPersonaConfig: invalid persona config in "${h.paths.config}": Persona config validation error: ` +
        prePersonaConversionMessage('routes'),
    },
    {
      label: 'an added persona whose key starts with an applied persona’s key (follow-up)',
      edit: (alpha) => void h.writeConfig(configOf(alpha, h.persona('alpha_2'))),
      error: () =>
        `loadPersonaConfig: invalid persona config in "${h.paths.config}": Persona config validation error: ` +
        prefixRelatedKeysRejection(),
    },
    { label: 'the config file missing', edit: () => h.deleteConfig(), error: () => `the configuration file "${h.paths.config}" does not exist.` },
  ])('a confirmed INVALID candidate ($label) applies nothing, deletes the confirmation, logs one reload-invalid line with the full error and rewrites the INVALID preview', async ({ edit, error }) => {
    let run!: ReloadRun
    const slots = recordingSlots(() => run, () => h.readConfig())
    const started = await running(['alpha'], { applySteps: slots.slots })
    run = started.run
    edit(started.personas[0]!)
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual(invalidPreview(error()))
    const pendingBytes = h.readPending()
    const applied = run.controller.applied()
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp)).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [confirmedInvalidLogged(error()), invalidLogged(error())],
      writes: [h.lastAppliedWrite(), h.lastAppliedWrite(), h.lastAppliedWrite(), { path: h.paths.pending, ok: true }],
      removes: [applyRemoved()],
    })
    expect(h.readPending()).not.toEqual(pendingBytes)
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(started.recordBytes))
    expect(run.controller.applied()).toBe(applied)
    expect(run.appliedConfigs).toEqual([])
    expect(slots.calls).toEqual([])
    expect(h.applyExists()).toBe(false)
    // Checked while the rewritten pending file exists.
    expectNoPostNoLeak(run)

    const later = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
  })

  test('a confirmation of an INVALID candidate present at a start is logged as exactly one reload-invalid line on the first check', async () => {
    const { run, recordBytes } = await running(['alpha'])
    h.writeConfigBytes(malformedWithSentinel())
    await run.ticks.tick()
    await run.stop()
    h.confirm()

    const next = await h.startDetecting()
    await next.ticks.ticks(5)

    const error = `loadPersonaConfig: malformed JSON in "${h.paths.config}" at line 3, column 5.`
    expect(next.invalidLines()).toEqual([invalidLogged(error)])
    expect(next.logsOf(RELOAD_REVIEW_OUTCOME)).toEqual([reviewOutcomeLine('superseded')])
    expect(h.pendingLines()).toEqual(invalidPreview(error))
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(next.appliedConfigs).toEqual([])
    expect(next.lifecycle.records.filter((r) => r.via !== 'start')).toEqual([])
    expect(h.applyExists()).toBe(false)
    expectNoPostNoLeak(run, next)
  })

  test('a confirmation made stale by an edit before the next check applies nothing and is logged once, and the pending file is rewritten on that check; a revert to its content needs a fresh rename, which then applies', async () => {
    const { run, personas, recordBytes, configBytes, fingerprint } = await pendingRemoval(['alpha', 'bravo'])
    const [alpha, bravo] = personas
    const applied = run.controller.applied()

    h.confirm()
    h.writeConfig({ ...configOf(alpha!, bravo!), stop_timeout: 45 })
    const cp = run.checkpoint()
    await run.ticks.tick()

    // (last clause): the pending file is written again on the same check, with the current fingerprint and preview.
    expect(h.pendingHeader()).toBe(previewHeader({ settings: 1 }))
    expect(h.pendingFingerprint()).not.toBe(fingerprint)
    expect(run.since(cp)).toEqual({ ...pendingWritten([reviewOutcomeLine('superseded'), ...loggedPreview()]), removes: [applyRemoved()] })
    expect(h.applyExists()).toBe(false)

    const later = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)

    // Back to the confirmed content: pending again, but nothing applies without a fresh rename.
    h.writeConfigBytes(configBytes)
    const reverted = run.checkpoint()
    await run.ticks.ticks(5)
    expect(h.pendingFingerprint()).not.toBe(fingerprint)
    expect(run.since(reverted)).toEqual(pendingWritten())
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.controller.applied()).toBe(applied)
    expect(run.appliedConfigs).toEqual([])
    expect(run.logsOf(RELOAD_REVIEW_OUTCOME)).toEqual([reviewOutcomeLine('superseded')])

    h.confirm()
    await run.ticks.tick()
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.appliedKeys()).toEqual(keysOf('alpha'))
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ removed: 1 })])
    expect(run.logsOf(RELOAD_REVIEW_OUTCOME)).toHaveLength(1)
    expectNoPostNoLeak(run)
  })

  test.each([
    { label: 'makes the confirmation stale', dryRun: false },
    { label: 'is not compared in dry run, so the confirmation applies', dryRun: true },
  ])('a referenced credentials file rewritten after the pending file was written $label', async ({ dryRun }) => {
    const { run, personas, recordBytes, configBytes } = await pendingRemoval(['alpha', 'bravo'], { dryRun })

    h.confirm()
    h.writeCredentials(personas[0]!)
    await run.ticks.tick()

    if (dryRun) {
      expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
      expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ removed: 1 })])
      expect(run.logsOf(RELOAD_REVIEW_OUTCOME)).toEqual([])
    } else {
      expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
      expect(run.appliedConfigs).toEqual([])
      expect(run.logsOf(RELOAD_REVIEW_OUTCOME)).toEqual([reviewOutcomeLine('superseded')])
      expect(h.pendingHeader()).toBe(previewHeader({ removed: 1, credentials: 1 }))
    }
    expect(h.applyExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; place: () => void; what: string; opts?: () => ReloadRunOptions }>([
    {
      // Not a pending-change file at all, and token-bearing: none of its content reaches the log.
      label: 'a credentials file placed at the apply path',
      place: () => void h.writeApplyBytes(JSON.stringify(makeCredentials())),
      what: STALE_MALFORMED,
    },
    {
      label: 'the pending layout with no fingerprint line',
      place: () => void h.writeApplyBytes(`${PENDING_FILE_HEADER}\n\n${h.pendingBody()}\n`),
      what: STALE_MALFORMED,
    },
    {
      label: 'a well-formed but wrong fingerprint',
      place: () => void h.writeApplyBytes(composePendingFile('0'.repeat(64), h.pendingBody()!)),
      what: STALE_MISMATCH,
    },
    {
      label: 'a matching copy whose read fails (injected EIO)',
      place: () => void h.writeApplyBytes(h.readPending()!),
      what: 'cannot be read (EIO)',
      opts: () => ({
        configFs: {
          openFile: (path) => {
            if (path === h.paths.apply && h.applyExists()) throw Object.assign(new Error('EIO: injected'), { code: 'EIO' })
            return DEFAULT_PERSONA_CONFIG_FS.openFile(path)
          },
        },
      }),
    },
  ])('a malformed or unreadable confirmation ($label) applies nothing and logs one reload-stale-confirmation line', async ({ place, what, opts }) => {
    const { run, recordBytes } = await pendingRemoval(['alpha', 'bravo'], opts?.())
    const applied = run.controller.applied()
    place()
    const cp = run.checkpoint()

    await run.ticks.ticks(5)

    // The pending file (still current) is left as it is.
    expect(run.since(cp)).toEqual({ ...NO_RUN_ACTIVITY, logs: [staleLogged(what)], removes: [applyRemoved()] })
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.controller.applied()).toBe(applied)
    expect(run.appliedConfigs).toEqual([])
    expect(h.applyExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test('sprint demo: an older copy of the pending file (P1, kept before a second edit wrote P2) placed at the apply path applies nothing: over many checks one reload-stale-confirmation line, the record and applied set unchanged, and P2 still pending', async () => {
    let told = 0
    const { run, personas, recordBytes } = await running(['alpha', 'bravo'], { onApplied: () => void told++ })
    const [alpha, bravo] = personas
    const applied = run.controller.applied()

    // Edit 1 (bravo removed), check: P1 is pending; the operator keeps a copy.
    h.writeConfig(configOf(alpha!))
    await run.ticks.tick()
    expect(h.pendingHeader()).toBe(previewHeader({ removed: 1 }))
    const p1 = h.readPending()!
    const fingerprint1 = h.pendingFingerprint()

    // Edit 2 (bravo back, a server-wide setting changed), check: P2 replaces P1.
    h.writeConfig({ ...configOf(alpha!, bravo!), stop_timeout: 45 })
    await run.ticks.tick()
    expect(h.pendingHeader()).toBe(previewHeader({ settings: 1 }))
    const p2 = h.readPending()!
    expect(h.pendingFingerprint()).not.toBe(fingerprint1)

    // The saved P1 copy renamed into place instead of P2.
    h.writeApplyBytes(p1)
    const cp = run.checkpoint()
    await run.ticks.ticks(5)

    expect(run.since(cp)).toEqual({ ...NO_RUN_ACTIVITY, logs: [reviewOutcomeLine('superseded')], removes: [applyRemoved()] })
    expect(run.logsOf(RELOAD_REVIEW_OUTCOME)).toEqual([reviewOutcomeLine('superseded')])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.controller.applied()).toBe(applied)
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
    expect(run.appliedConfigs).toEqual([])
    expect(told).toBe(0)
    expect(h.applyExists()).toBe(false)
    expect(h.readPending()).toEqual(p2)
    expectNoPostNoLeak(run)
  })

  test('a directory at the apply path is unreadable and undeletable: over many checks one reload-stale-confirmation line, one delete-failure line, nothing applied', async () => {
    const { run, recordBytes } = await pendingRemoval(['alpha', 'bravo'])
    const applied = run.controller.applied()
    h.replaceWithDirectory(h.paths.apply)
    const cp = run.checkpoint()

    await run.ticks.ticks(10)

    expect(run.since(cp)).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [undeletableLogged('EISDIR'), staleLogged('cannot be read (EISDIR)')],
      removes: Array.from({ length: 10 }, applyNotRemoved),
    })
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.controller.applied()).toBe(applied)
    expect(h.pendingExists()).toBe(true)
    expectNoPostNoLeak(run)
  })

  test('a confirmation that cannot be deleted is applied once, then ignored with its delete retried silently, and processed again once its content changes', async () => {
    const { run, configBytes } = await pendingRemoval(['alpha', 'bravo'])
    h.confirm()
    h.failRemoves()
    const cp = run.checkpoint()

    await run.ticks.tick()

    expect(outsideLifecycle(run.since(cp))).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [retiredKeysLogged('recorded'), oldLifeHoldBeganLogged(), appliedLogged({ removed: 1 }), undeletableLogged('EIO')],
      writes: [h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()],
      removes: [applyNotRemoved()],
    })
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(h.applyExists()).toBe(true)

    const ignored = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(ignored)).toEqual({ ...NO_RUN_ACTIVITY, removes: Array.from({ length: 5 }, applyNotRemoved) })
    expect(run.appliedConfigs).toHaveLength(1)

    // New content: processed again (here stale), once.
    h.writeApplyBytes('not a pending-change file')
    const changed = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(changed)).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [undeletableLogged('EIO'), staleLogged(STALE_MALFORMED)],
      removes: Array.from({ length: 3 }, applyNotRemoved),
    })

    // Deletable again: the retry removes it, silently.
    h.clearRemoveFailure()
    const cleared = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(cleared)).toEqual({ ...NO_RUN_ACTIVITY, removes: [applyRemoved()] })
    expect(h.applyExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test('an undeletable stale confirmation still applies nothing once the config is edited back to match it, including edits to the old confirmation; only a fresh current review applies', async () => {
    const { run, personas, recordBytes, configBytes } = await pendingRemoval(['alpha', 'bravo'])
    const [alpha, bravo] = personas
    h.confirm()
    h.writeConfig({ ...configOf(alpha!, bravo!), stop_timeout: 45 })
    h.failRemoves()
    await run.ticks.tick()
    expect(run.logsOf(RELOAD_REVIEW_OUTCOME)).toEqual([reviewOutcomeLine('superseded')])
    expect(run.logsOf('reload')).toEqual([undeletableLogged('EIO')])

    // Edited back: the current fingerprint (and the whole pending file) now matches the confirmation.
    h.writeConfigBytes(configBytes)
    await run.ticks.ticks(5)
    expect(h.readPending()).not.toEqual(h.readApply())
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.appliedConfigs).toEqual([])
    expect(run.logsOf(RELOAD_REVIEW_OUTCOME)).toHaveLength(1)
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])

    // Its content changes (the preview edited, the fingerprint kept): processed again. The edit back
    // superseded the review in between, which dropped this one's outcome, so it is stale.
    h.writeApplyBytes(Buffer.concat([h.readApply()!, Buffer.from('an edit to the preview\n')]))
    await run.ticks.tick()
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.appliedConfigs).toEqual([])
    expect(run.logsOf(RELOAD_REVIEW_OUTCOME)).toEqual([reviewOutcomeLine('superseded')])
    expect(run.logsOf(RELOAD_STALE_CONFIRMATION)).toEqual([staleLogged(STALE_MISMATCH)])
    assertNoLeak(run.captured())
    h.clearRemoveFailure(); h.confirm(); await run.ticks.tick()
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ removed: 1 })])
    // The delete seam fails the pending file's removal too, after the apply.
    expect(run.logsOf('reload')).toEqual([undeletableLogged('EIO'), undeletableLogged('EIO')])
    expectNoPostNoLeak(run)
  })

  test('a consumed undeletable confirmation removed by hand is processed again but stale against the advanced authority revision', async () => {
    const { run, configBytes } = await pendingRemoval(['alpha', 'bravo'])
    h.confirm()
    const confirmation = h.readApply()!
    h.failRemoves()
    await run.ticks.tick()
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ removed: 1 })])
    expect(h.applyExists()).toBe(true)

    // Gone by hand (the delete seam still failing): a check that finds no confirmation does nothing.
    rmSync(h.paths.apply)
    const gone = run.checkpoint()
    await run.ticks.tick()
    expect(run.since(gone)).toEqual(NO_RUN_ACTIVITY)

    // The same bytes are a new file gesture, but their reviewed revision has already been consumed.
    h.writeApplyBytes(confirmation)
    const again = run.checkpoint()
    await run.ticks.tick()
    expect(outsideLifecycle(run.since(again))).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [undeletableLogged('EIO'), reviewOutcomeLine('consumed')],
      removes: [applyNotRemoved()],
    })
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.appliedConfigs).toHaveLength(1)
    expectNoPostNoLeak(run)
  })

  test('a confirmation removed although its directory sync fails is logged once and still applied, and nothing retries the delete', async () => {
    const { run, configBytes } = await pendingRemoval(['alpha', 'bravo'])
    h.confirm()
    h.failRemoves({ step: 'fsyncSync' })
    const cp = run.checkpoint()

    await run.ticks.tick()

    expect(outsideLifecycle(run.since(cp))).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [retiredKeysLogged('recorded'), oldLifeHoldBeganLogged(), appliedLogged({ removed: 1 }), removedUnsyncedLogged('EIO')],
      writes: [h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()],
      removes: [{ path: h.paths.apply, ok: true, removed: true, unsynced: true }],
    })
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.appliedKeys()).toEqual(keysOf('alpha'))
    expect(h.applyExists()).toBe(false)

    const later = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
    expectNoPostNoLeak(run)
  })

  test('after a consumed confirmation whose change stays pending in the same state (its fingerprint line damaged after the rename), the pending file is rewritten on the same check with no second preview', async () => {
    const { run } = await pendingRemoval(['alpha', 'bravo'])
    const pendingBytes = h.readPending()!
    h.confirm()
    h.writeApplyBytes(pendingBytes.toString('utf-8').replace('fingerprint: sha256:', 'fingerprint: '))
    const cp = run.checkpoint()

    await run.ticks.tick()

    expect(run.since(cp)).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [staleLogged(STALE_MALFORMED)],
      writes: [{ path: h.paths.pending, ok: true }],
      removes: [applyRemoved()],
    })
    expect(h.readPending()).toEqual(pendingBytes)
    expect(run.previewEmissionCount()).toBe(1)
    expectNoPostNoLeak(run)
  })

  // Step 1 writes the retired-key record first: that durable write opens and fsyncs its
  // temporary file and its directory, so the last-applied write's own open is the third openSync and its
  // directory fsync the fourth fsyncSync, counted from failWrites.
  test.each([
    {
      label: 'before the rename (openSync)',
      failure: { step: 'openSync', call: 5 },
      line: () => reloadSharedAuthorityApplyFailedLine(h.paths.lastApplied, 'failed', errnoSuffix({ code: 'EIO' }), reloadRetiredKeysPutBackClause(h.retiredKeysFile)),
      recordWrites: [false],
    },

  ] as const)(': a record write failing $label applies nothing, logs one reload-record-write-failed line and retains failed confirmation evidence without retry', async ({ failure, line, recordWrites }) => {
    let run!: ReloadRun
    const slots = recordingSlots(() => run, () => h.readConfig())
    const started = await pendingRemoval(['alpha', 'bravo'], { applySteps: slots.slots })
    run = started.run
    const pendingBytes = h.readPending()
    const applied = run.controller.applied()
    h.confirm()
    h.failWrites(failure)
    const cp = run.checkpoint()

    await run.ticks.tick()

    // The retired-key record step 1 wrote is put back to the empty record held before the apply: removed.
    expect(run.since(cp)).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [retiredKeysLogged('recorded'), retiredKeysLogged('restored'), line(), ...loggedPreview()],
      writes: [
        h.lastAppliedWrite(),
        h.retiredKeysWrite(),
        ...recordWrites.map((ok) => h.lastAppliedWrite(ok)),
        h.lastAppliedWrite(), h.lastAppliedWrite(),
        { path: h.paths.pending, ok: true },
      ],
      removes: [retiredKeysRemoved()],
    })
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(started.recordBytes))
    expect(run.controller.applied()).toBe(applied)
    expect(run.appliedConfigs).toEqual([])
    expect(slots.calls).toEqual([])
    expect(h.readPending()).not.toEqual(pendingBytes)
    expect(run.previewEmissionCount()).toBe(2)
    assertNoLeak(run.captured({ record: writtenFile(h.paths.lastApplied) }))

    // Failure evidence is retained with no silent retry; a fresh confirming rename permits another attempt.
    expect(h.applyExists()).toBe(true)
    h.clearWriteFailure()
    const later = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
    h.confirm()
    await run.ticks.tick()
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(started.configBytes.toString()))
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ removed: 1 })])
    expectNoPostNoLeak(run)
  })

  test.each([
    { label: 'reformatted whitespace', edit: (bytes: Buffer) => withNewline(bytes) },
    {
      label: 'reordered keys',
      edit: (bytes: Buffer) => {
        const parsed = JSON.parse(bytes.toString('utf-8')) as { personas: Record<string, unknown>[] }
        const reordered = { personas: parsed.personas.map((p) => Object.fromEntries(Object.entries(p).reverse())) }
        return Buffer.from(JSON.stringify(reordered))
      },
    },
  ])('a confirmed candidate with no effective change ($label) logs reload-noop only, rewrites the record, runs no step and leaves nothing pending', async ({ edit }) => {
    let run!: ReloadRun
    const slots = recordingSlots(() => run, () => h.readConfig())
    const started = await running(['alpha'], { applySteps: slots.slots })
    run = started.run
    const configBytes = h.writeConfigBytes(edit(sourceBytesOf(started.recordBytes)))
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual([...[NO_EFFECTIVE_CHANGE_PREVIEW], ...h.reviewLines()])
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp)).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [noopLogged()],
      writes: [h.lastAppliedWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()],
      removes: [applyRemoved()],
    })
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.appliedConfigs).toHaveLength(1)
    expect(slots.calls).toEqual([])
    expect(h.pendingExists()).toBe(false)
    const later = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
    expectNoPostNoLeak(run)
  })

  test('a confirmed server-wide-only change rewrites the record and logs reload-applied (not reload-noop), with no lifecycle call and nothing left pending', async () => {
    const { run, personas } = await running(['alpha'])
    const configBytes = h.writeConfig({ ...configOf(personas[0]!), stop_timeout: 45 })
    await run.ticks.tick()
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp)).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [appliedLogged({ settings: 1 })],
      writes: [h.lastAppliedWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()],
      removes: [applyRemoved()],
    })
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test('an untouched persona gets no lifecycle call, Slack client or auth.test from a confirmed apply of another change', async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const alphaKey = h.key('alpha')
    h.writeConfig({ ...configOf(personas[0]!), stop_timeout: 45 })
    await run.ticks.tick()
    const buildsBefore = run.slack.buildsOf(alphaKey).length
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ removed: 1, settings: 1 })])
    expect(run.since(cp).lifecycle.filter((r) => r.key === alphaKey)).toEqual([])
    expect(run.slack.buildsOf(alphaKey)).toHaveLength(buildsBefore)
    expect(run.since(cp).slackCalls).toEqual([])
    expect(run.bringUps.credentialsDigest(alphaKey)).toBe(h.credentialsDigestOf(personas[0]!))
    expectNoPostNoLeak(run)
  })

  test('the apply runs steps 2–5 after step 1, in order, each settled before the next; a failing step is logged by its number and the later ones still run', async () => {
    const charlie = h.persona('charlie', { claude_config_dir: join(h.root, 'charlie-claude') })
    h.materialize(charlie)
    let run!: ReloadRun
    let candidate: Buffer | undefined
    const slots = recordingSlots(() => run, () => candidate, ['in-place-updates', 'bring-ups'])
    const started = await running(['alpha', 'bravo'], { applySteps: slots.slots })
    run = started.run
    const [alpha] = started.personas
    // alpha changed in place and its token rotated, bravo removed, charlie added under a new config directory (no step of its own).
    h.writeCredentials(alpha!)
    candidate = h.writeConfig(configOf({ ...alpha!, channels: [{ id: alpha!.channels![0]!.id, delivery: 'mentions' }] }, charlie))
    await run.ticks.tick()

    h.confirm()
    await run.ticks.tick()

    const after = { recordIsCandidate: true, applied: keysOf('alpha', 'charlie') }
    // Each class lands only in its own input: the removal is no destructive
    // old half, the addition no destructive new half, and alpha's rotation
    // (alpha is up) is a reconnect, not a credentials-broken bring-up.
    expect(slots.calls).toEqual([
      { step: 'teardowns', keys: { removed: [h.key('bravo')], destructiveOld: [] }, ...after },
      { step: 'in-place-updates', keys: [h.key('alpha')], ...after },
      { step: 'credentials-reconnects', keys: { credentials: [h.key('alpha')], credentialsBroken: [] }, ...after },
      { step: 'bring-ups', keys: { added: [h.key('charlie')], destructiveNew: [] }, ...after },
    ])
    expect(slots.events).toEqual(['teardowns', 'in-place-updates', 'credentials-reconnects', 'bring-ups'].flatMap((step) => [`start ${step}`, `end ${step}`]))
    expect(run.logsOf('reload')).toEqual([
      expect.stringMatching(/^\[slack\] reload: apply step 3 \(in-place-updates\) failed: /),
      expect.stringMatching(/^\[slack\] reload: apply step 5 \(bring-ups\) failed: /),
    ])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged({ added: 1, removed: 1, inPlace: 1, credentials: 1 })])
    expect(h.pendingExists()).toBe(true)
    expect(h.pendingLines()?.some((line) => line.includes(alpha!.credentials_file))).toBe(true)
    expect(run.previewEmissionCount()).toBe(2)
    expectNoPostNoLeak(run)
  })

  test('the step inputs are split by class: a destructive modify is only its two halves (old and new declaration), and a rotation of a persona broken by its credentials only credentialsBroken', async () => {
    let run!: ReloadRun
    let seen: ApplyStepInputs | undefined
    const slots = recordingSlots(() => run, () => h.readConfig())
    const started = await running(['alpha', 'bravo'], {
      slack: { bravo: SLACK_AUTH_REJECTED },
      applySteps: {
        ...slots.slots,
        teardowns: async (inputs) => {
          seen = inputs
          await slots.slots.teardowns!(inputs)
        },
      },
    })
    run = started.run
    const [alpha, bravo] = started.personas
    expect(run.lifecycle.outcome(h.key('bravo'))).toBe('broken')
    // alpha moves to a new working directory (destructive); bravo's file is rotated.
    const moved = withIndependentDestination({ ...alpha!, working_directory: join(h.root, 'alpha-moved') })
    h.makeWorkingDirectory(moved)
    h.writeCredentials(bravo!)
    h.writeConfig(configOf(moved, bravo!))
    await run.ticks.tick()

    h.confirm()
    await run.ticks.tick()

    expect(slots.calls.map((c) => [c.step, c.keys])).toEqual([
      ['teardowns', { removed: [], destructiveOld: [h.key('alpha')] }],
      ['in-place-updates', []],
      ['credentials-reconnects', { credentials: [], credentialsBroken: [h.key('bravo')] }],
      ['bring-ups', { added: [], destructiveNew: [h.key('alpha')] }],
    ])
    // The old half is the previous declaration, the new half the applied one.
    expect(seen!.destructiveOld[0]).toBe(seen!.previous.personas[0]!)
    expect(seen!.destructiveNew[0]).toBe(requireSupportedPersona(seen!.applied.personas[0]))
    expect(seen!.destructiveNew[0]!.working_directory).not.toBe(seen!.destructiveOld[0]!.working_directory)
    expect(seen!.credentialsBroken[0]!.change.credentialsBroken).toBe(true)
    expectNoPostNoLeak(run)
  })

  test("a throw from the server's onApplied is logged and the apply goes on: steps 2–5 run and reload-applied is logged", async () => {
    let run!: ReloadRun
    const slots = recordingSlots(() => run, () => h.readConfig())
    const started = await pendingRemoval(['alpha', 'bravo'], {
      applySteps: slots.slots,
      onApplied: () => {
        // The message is kept, through redactSlackLogText: the sentinel sits only inside a fake token and a URL (`sentinelInMessage`).
        throw new Error(`onApplied failed for ${sentinelInMessage('APPLIED')}`)
      },
    })
    run = started.run
    h.confirm()
    const cp = run.checkpoint()

    await run.ticks.tick()

    expect(outsideLifecycle(run.since(cp))).toEqual({
      ...NO_RUN_ACTIVITY,
      logs: [
        retiredKeysLogged('recorded'),
        oldLifeHoldBeganLogged(),
        expect.stringMatching(
          new RegExp(
            "^\\[slack\\] reload: updating the server's applied configuration failed: Error " +
              `message="onApplied failed for ${REDACTED_SENTINEL_TAIL}"( |$)`,
          ),
        ),
        appliedLogged({ removed: 1 }),
      ],
      writes: [h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()],
      removes: [applyRemoved()],
    })
    // Every step, after step 1.
    expect(slots.calls.map((c) => c.step)).toEqual(['teardowns', 'in-place-updates', 'credentials-reconnects', 'bring-ups'])
    expect(slots.calls[0]).toEqual({
      step: 'teardowns',
      keys: { removed: [h.key('bravo')], destructiveOld: [] },
      recordIsCandidate: true,
      applied: keysOf('alpha'),
    })
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(started.configBytes.toString()))
    expect(run.appliedKeys()).toEqual(keysOf('alpha'))
    expect(run.appliedConfigs).toHaveLength(1)
    expect(h.pendingExists()).toBe(false)
    // The thrown message is logged redacted: neither the fake token nor the URL (each holding the sentinel) survives.
    expectNoPostNoLeak(run)
  })

  test('a shutdown while an apply step runs ends the pass there: once the step settles, no pending-file write or delete follows', async () => {
    let entered!: () => void
    let release!: () => void
    const inStep = new Promise<void>((done) => (entered = done))
    const held = new Promise<void>((done) => (release = done))
    const { run, personas } = await pendingRemoval(['alpha', 'bravo'], {
      applySteps: {
        teardowns: async () => {
          entered()
          await held
        },
      },
    })
    h.confirm()
    const tick = run.ticks.tick()
    await inStep

    // An edit while the step runs: a pass that went on would write the pending file for it.
    h.writeConfig({ ...configOf(personas[0]!), stop_timeout: 45 })
    const cp = run.checkpoint()
    await run.stop()
    release()
    await tick

    const since = run.since(cp)
    expect(since.writes).toEqual([])
    expect(since.removes).toEqual([])
    expect(since.logs.filter((l) => l.startsWith('[slack] reload'))).toEqual([])
    expect(h.pendingExists()).toBe(false)
    expect(run.previewEmissionCount()).toBe(1)
    expectNoPostNoLeak(run)
  })

  test('a confirmed no-op whose claude_config_dir changed lexically (a symlink to the same directory) runs no apply step and logs reload-noop', async () => {
    const configDir = join(h.home, '.claude')
    mkdirSync(configDir)
    const link = join(h.root, 'claude-link')
    symlinkSync(configDir, link)
    const alpha = h.persona('alpha', { claude_config_dir: configDir })
    h.materialize(alpha)
    h.writeRecord(configOf(alpha))
    h.writeConfig(configOf(alpha))
    let run!: ReloadRun
    let candidate: Buffer | undefined
    const slots = recordingSlots(() => run, () => candidate)
    run = await h.startDetecting({ applySteps: slots.slots })
    await run.ticks.tick()
    candidate = h.writeConfig(configOf({ ...requireClaudePersona(alpha), claude_config_dir: link }))
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual([...[NO_EFFECTIVE_CHANGE_PREVIEW], ...h.reviewLines()])

    h.confirm()
    await run.ticks.tick()

    expect(slots.calls).toEqual([])
    expect(run.logsOf(RELOAD_NOOP)).toEqual([noopLogged()])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(candidate.toString()))
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Confirmed credentials changes end to end
// ---------------------------------------------------------------------------

describe('confirmed credentials changes: recovery of a credentials-broken persona and the pending state end to end', () => {
  /** How the persona starts credentials-broken, and the class of its start-time line. */
  interface StartCause {
    label: string
    prepare: (alpha: PersonaInput) => void
    slack?: StubSlackOptions
    cls: string
  }
  const MISSING_AT_START: StartCause = {
    label: 'a missing credentials file',
    prepare: () => undefined,
    cls: PERSONA_CREDENTIALS_MISSING,
  }
  const INVALID_AT_START: StartCause = {
    label: 'a locally invalid credentials file',
    // Malformed content holding the sentinel: no cause or preview may echo it.
    prepare: (p) => void h.writeCredentialsContent(p, `{${LEAK_SENTINEL}`),
    cls: PERSONA_CREDENTIALS_INVALID,
  }
  const REFUSED_AT_START: StartCause = {
    label: 'a token Slack refused',
    prepare: (p) => void h.writeCredentials(p),
    slack: SLACK_AUTH_REJECTED,
    cls: PERSONA_CREDENTIALS_REFUSED,
  }

  /**
   * A running server whose record and config file (byte-equal) hold alpha,
   * credentials-broken at start by `cause`, and bravo, healthy; detection
   * started and its first check run (nothing pending).
   */
  async function brokenBesideHealthy(
    cause: StartCause,
    opts: ReloadRunOptions = {},
  ): Promise<{ run: ReloadRun; alpha: PersonaInput }> {
    const [bravo] = materialized('bravo')
    const alpha = h.persona('alpha')
    h.makeWorkingDirectory(alpha)
    cause.prepare(alpha)
    h.writeRecord(configOf(alpha, bravo!))
    h.writeConfig(configOf(alpha, bravo!))
    const run = await h.startDetecting({ ...opts, slack: cause.slack === undefined ? undefined : { alpha: cause.slack } })
    await run.ticks.tick()
    expect(run.bringUps.state(h.key('alpha'))?.outcome).toBe('broken')
    expect(run.lifecycle.classes(h.key('alpha'))).toEqual([cause.cls])
    expect(run.isUp('alpha')).toBe(false)
    expect(run.isUp('bravo')).toBe(true)
    expect(h.pendingExists()).toBe(false)
    return { run, alpha }
  }

  /** The start-rules line of class `cls` for `persona` (declared first), by its persona and path. */
  function brokenLinePrefix(cls: string, persona: PersonaInput): string {
    return `[slack] ${cls}: personas[0] ${JSON.stringify(persona.name)} (key=${h.key(persona.name)}) path=${JSON.stringify(persona.credentials_file)}: `
  }

  /**
   * Matches alpha's one `persona-credentials-change-failed` line by its
   * persona and path, for a Slack refusal whose cause is the classifier's;
   * the rest of its wording is pinned with the diagnostics.
   */
  function changeFailedLine(persona: PersonaInput): string {
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return expect.stringMatching(new RegExp(`^${escape(brokenLinePrefix(PERSONA_CREDENTIALS_CHANGE_FAILED, persona))}`))
  }

  /** personas[0]'s whole `persona-credentials-change-failed` line: its cause and what it keeps (its connection, or with none yet its content). */
  function changeFailedExact(persona: PersonaInput, cause: string, kept: CredentialsChangeKept): string {
    const path = persona.credentials_file!
    return formatCredentialsChangeFailed({ name: persona.name, key: h.key(persona.name), index: 0, path, cause, kept })
  }

  /** The `[slack] reload…` lines of a stretch (the reload controller's own classes). */
  function reloadLines(activity: ReloadRunActivity): string[] {
    return activity.logs.filter((line) => line.startsWith('[slack] reload'))
  }

  /** The bravo-side view an apply must leave alone: its lifecycle records, Slack clients and Web API calls. */
  function bravoSide(run: ReloadRun) {
    const key = h.key('bravo')
    return {
      records: run.lifecycle.records.filter((r) => r.key === key).length,
      builds: run.slack.buildsOf(key).length,
      calls: run.slackCalls()[key]?.length,
      up: run.isUp('bravo'),
    }
  }

  const notJson = (p: PersonaInput) => void h.writeCredentialsContent(p, `{${LEAK_SENTINEL}`)

  // Over the recorder's stand-in and over the real lifecycle composition (persona-lifecycle.ts's recovery).
  const RELOAD_EVENT_ROWS = [MISSING_AT_START, INVALID_AT_START, REFUSED_AT_START].flatMap((cause) => [
    { cause, label: cause.label, realLifecycle: false, over: "the recorder's stand-in lifecycle" },
    { cause, label: cause.label, realLifecycle: true, over: 'the real lifecycle composition' },
  ])

  test.each(RELOAD_EVENT_ROWS)(
    'a persona credentials-broken at start by $label ($over) is previewed as brought up once a good file is placed, stays broken over many ticks and a long clock advance, and after one rename comes up with the new tokens, with no restart and nothing done to the healthy persona',
    async ({ cause, realLifecycle }) => {
      const { run, alpha } = await brokenBesideHealthy(cause, { realLifecycle })
      const key = h.key('alpha')
      const bravoBefore = bravoSide(run)
      const cp = run.checkpoint()

      const { tokens } = h.rotateCredentials(alpha)
      await run.ticks.tick()
      expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, 'bring-up')], ...h.reviewLines()])
      // Checked while the pending file exists: the new token set is in neither it nor the log.
      assertNoLeak(run.captured())

      // Neither detection nor time brings it up: it is not retried, and ticks apply nothing.
      await run.ticks.ticks(50)
      await run.clock.advance(3_600_000)
      await run.ticks.ticks(50)
      expect(run.since(cp)).toEqual(pendingWritten())
      expect(run.bringUps.state(key)?.outcome).toBe('broken')
      expect(run.isUp('alpha')).toBe(false)
      const applyCp = run.checkpoint()

      h.confirm()
      await run.ticks.tick()

      // Step 5's recovery bring-up, then its launch: no reconnect, and nothing for bravo.
      expect(run.since(applyCp).lifecycle).toEqual([
        { op: 'bring-up', key, via: 'apply', recovery: true, result: { outcome: 'up', failures: [] } },
        { op: 'launch', key, via: 'apply' },
      ])
      expect(run.bringUps.state(key)?.outcome).toBe('up')
      expect(run.isUp('alpha')).toBe(true)
      expect(run.slack.buildsOf(key, 'validation').at(-1)!.hasToken(tokens.botToken)).toBe(true)
      expect(run.slack.buildsOf(key, 'socket').at(-1)!.hasToken(tokens.appToken)).toBe(true)
      expect(run.bringUps.credentialsDigest(key)).toBe(h.credentialsDigestOf(alpha))
      // No restart: the one start pass, the same run.
      expect(run.lifecycle.startPasses).toHaveLength(1)
      expect(bravoSide(run)).toEqual(bravoBefore)
      if (realLifecycle) {
        // Its leftover state is cleared before the fresh bring-up; its instance is kept (no agent-director call).
        expect(run.composition!.calls).toEqual([
          ['bringUps.cancel', key],
          ['connections.stop', key],
          ['destinations.forget', key],
          ['storageCheck', key],
          ['bringUps.bringUp', key],
          ['launch', key],
        ])
        expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
      }
      expect(reloadLines(run.since(applyCp))).toEqual([appliedLogged({ credentials: 1 })])
      expect(h.pendingExists()).toBe(false)

      const later = run.checkpoint()
      await run.ticks.ticks(5)
      expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
      expectNoPostNoLeak(run)
    },
  )

  test("a persona Slack refused at start, whose app is then fixed on Slack's side, stays broken with no auth.test retry over ticks and backoff periods; a byte-only re-save of its file, confirmed, brings it up", async () => {
    const { run, alpha } = await brokenBesideHealthy(REFUSED_AT_START)
    const key = h.key('alpha')
    const stub = run.stub('alpha')
    // The scripted refusal is used up: Slack now accepts the same token.
    expect(stub.script.authTest).toEqual([])
    expect(stub.calls.authTest).toHaveLength(1)
    const cp = run.checkpoint()

    // Well past the schedule's steps (5 s doubling to 300 s), with checks in between.
    for (let i = 0; i < 12; i++) {
      await run.clock.advance(300_000)
      await run.ticks.ticks(5)
    }
    expect(run.since(cp)).toEqual(NO_RUN_ACTIVITY)
    expect(stub.calls.authTest).toHaveLength(1)
    expect(run.clock.pendingCount()).toBe(0)
    expect(run.bringUps.state(key)?.outcome).toBe('broken')
    expect(run.isUp('alpha')).toBe(false)

    // Same tokens, one more byte: a credentials change, previewed as a bring-up.
    h.writeCredentialsContent(alpha, withNewline(h.readCredentialsBytes(alpha)!).toString('utf-8'))
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, 'bring-up')], ...h.reviewLines()])
    assertNoLeak(run.captured())
    expect(stub.calls.authTest).toHaveLength(1)
    const applyCp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(run.since(applyCp).lifecycle).toEqual([
      { op: 'bring-up', key, via: 'apply', recovery: true, result: { outcome: 'up', failures: [] } },
      { op: 'launch', key, via: 'apply' },
    ])
    expect(stub.calls.authTest).toHaveLength(2)
    expect(run.isUp('alpha')).toBe(true)
    expect(run.bringUps.credentialsDigest(key)).toBe(h.credentialsDigestOf(alpha))
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; edit: (alpha: PersonaInput) => void; effect: CredentialsEffect; cause?: string }>([
    { label: 'rewritten as malformed JSON holding a token', edit: notJson, effect: 'kept', cause: CREDENTIALS_NOT_JSON },
    { label: 'deleted', edit: (p) => h.deleteCredentials(p), effect: 'kept', cause: CREDENTIALS_MISSING },
    {
      label: 'rotated to tokens Slack refuses',
      edit: (p) => void h.rotateCredentials(p, { slack: SLACK_AUTH_REJECTED }),
      effect: 'reconnect',
    },
  ])('a confirmed credentials change of an up persona whose new file is $label is not used: one persona-credentials-change-failed line, the old connection keeps serving, the change stays pending with its credentials line, and a good file confirmed afresh reconnects', async ({ edit, effect, cause }) => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const alpha = personas[0]!
    const key = h.key('alpha')
    const held = run.bringUps.credentialsDigest(key)
    const sockets = run.socketActivity('alpha')
    const identity = run.connections.manager.identity(key)
    const bravoBefore = bravoSide(run)

    edit(alpha)
    await run.ticks.tick()
    const preview = [previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, effect, cause), ...h.reviewLines()]
    expect(h.pendingLines()).toEqual(preview)
    const fingerprint = h.pendingFingerprint()
    const authorityRevision = JSON.parse(h.readRecord()!.toString()).revision
    assertNoLeak(run.captured())
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'reconnect', key, via: 'apply', change: { kind: 'failed', cause: expect.any(String) } },
    ])
    // A local cause is pinned whole, with what an up persona keeps: its connection.
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([
      cause === undefined ? changeFailedLine(alpha) : changeFailedExact(alpha, cause, 'connection'),
    ])
    // The credentials stay pending under the new authority revision; the consumed confirmation cannot replay.
    expect(h.pendingLines()).toEqual(preview)
    expect(h.pendingFingerprint()).not.toBe(fingerprint)
    expect(JSON.parse(h.readRecord()!.toString()).revision).toBe(authorityRevision + 3)
    expect(run.bringUps.credentialsDigest(key)).toBe(held)
    // The old connection keeps serving: no socket opened or closed, the same identity, still up.
    expect(run.socketActivity('alpha')).toEqual(sockets)
    expect(run.connections.manager.identity(key)).toEqual(identity)
    expect(run.connections.manager.status(key)?.state).toBe('up')
    expect(run.isUp('alpha')).toBe(true)
    // Checked while the pending file exists.
    assertNoLeak(run.captured())

    // Later checks leave it pending and apply nothing.
    const quiet = run.checkpoint()
    await run.ticks.ticks(10)
    expect(run.since(quiet)).toEqual(NO_RUN_ACTIVITY)

    const { label } = h.rotateCredentials(alpha)
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, 'reconnect')], ...h.reviewLines()])
    assertNoLeak(run.captured())
    const fix = run.checkpoint()
    h.confirm()
    await run.ticks.tick()

    expect(run.since(fix).lifecycle).toEqual([{ op: 'reconnect', key, via: 'apply', change: { kind: 'swapped' } }])
    expect(run.currentStub('alpha')).toBe(run.credentialsStub('alpha', label))
    expect(run.bringUps.credentialsDigest(key)).toBe(h.credentialsDigestOf(alpha))
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toHaveLength(1)
    expect(h.pendingExists()).toBe(false)
    expect(bravoSide(run)).toEqual(bravoBefore)
    expectNoPostNoLeak(run)
  })

  test('a retrying persona (Slack unreachable) whose confirmed new file is unusable keeps retrying with its current content and the change stays pending; a good file confirmed then is what its next retry comes up with', async () => {
    const { run, personas } = await running(['alpha', 'bravo'], { slack: { alpha: SLACK_UNREACHABLE } })
    const alpha = personas[0]!
    const key = h.key('alpha')
    const firstSet = run.stub('alpha')
    expect(run.bringUps.state(key)?.outcome).toBe('retrying')
    const held = run.bringUps.credentialsDigest(key)
    const bravoBefore = bravoSide(run)

    notJson(alpha)
    await run.ticks.tick()
    const preview = [previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, 'retry', CREDENTIALS_NOT_JSON), ...h.reviewLines()]
    expect(h.pendingLines()).toEqual(preview)
    assertNoLeak(run.captured())
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'reconnect', key, via: 'apply', change: { kind: 'failed', cause: CREDENTIALS_NOT_JSON } },
    ])
    // The whole line: with no connection yet, what it keeps is its current content.
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([changeFailedExact(alpha, CREDENTIALS_NOT_JSON, 'content')])
    expect(h.pendingLines()).toEqual(preview)
    expect(run.bringUps.credentialsDigest(key)).toBe(held)
    assertNoLeak(run.captured())
    // Its next retry still uses the content it holds: another auth.test on the first set's stub.
    const attempts = firstSet.calls.authTest.length
    await run.clock.advance(300_000)
    expect(firstSet.calls.authTest.length).toBeGreaterThan(attempts)
    expect(run.bringUps.state(key)?.outcome).toBe('retrying')

    const { tokens, label } = h.rotateCredentials(alpha)
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, 'retry')], ...h.reviewLines()])
    assertNoLeak(run.captured())
    const fix = run.checkpoint()
    h.confirm()
    await run.ticks.tick()

    expect(run.since(fix).lifecycle).toEqual([
      { op: 'reconnect', key, via: 'apply', change: { kind: 'retrying', connection: 'none' } },
    ])
    // Nothing is pending: it holds the new file's content, which its retries now use.
    expect(run.bringUps.credentialsDigest(key)).toBe(h.credentialsDigestOf(alpha))
    expect(h.pendingExists()).toBe(false)
    await run.clock.advance(300_000)
    expect(run.bringUps.state(key)?.outcome).toBe('up')
    expect(run.isUp('alpha')).toBe(true)
    expect(run.currentStub('alpha')).toBe(run.credentialsStub('alpha', label))
    expect(run.slack.buildsOf(key, 'validation').at(-1)!.hasToken(tokens.botToken)).toBe(true)
    expect(run.lifecycle.of('launch').filter((r) => r.key === key)).toEqual([{ op: 'launch', key, via: 'retry' }])
    expect(bravoSide(run)).toEqual(bravoBefore)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; slack?: StubSlackOptions; change: PersonaCredentialsChangeResult }>([
    { label: 'the new connection swapped in', change: { kind: 'swapped' } },
    {
      label: 'the new connection left retrying (Slack unreachable)',
      slack: SLACK_UNREACHABLE,
      change: { kind: 'retrying', connection: 'kept' },
    },
  ])('after a confirmed rotation of an up persona with $label, it holds the new file’s content, so nothing is pending and later checks do nothing', async ({ slack, change }) => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const alpha = personas[0]!
    const key = h.key('alpha')
    const bravoBefore = bravoSide(run)
    h.rotateCredentials(alpha, { slack })
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), credentialsChangedLine(alpha, 'reconnect')], ...h.reviewLines()])
    assertNoLeak(run.captured())
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp).lifecycle).toEqual([{ op: 'reconnect', key, via: 'apply', change }])
    expect(run.bringUps.credentialsDigest(key)).toBe(h.credentialsDigestOf(alpha))
    expect(run.isUp('alpha')).toBe(true)
    // The apply's own line says what happened; no preview and no failure line.
    expect(reloadLines(run.since(cp))).toEqual([appliedLogged({ credentials: 1 })])
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
    expect(h.pendingExists()).toBe(false)

    const later = run.checkpoint()
    await run.ticks.ticks(10)
    expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
    expect(bravoSide(run)).toEqual(bravoBefore)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; start: StartCause; edit: (alpha: PersonaInput) => void; preview: (alpha: PersonaInput) => string; cls: string }>([
    {
      label: 'broken by a missing file, given malformed JSON holding a token',
      start: MISSING_AT_START,
      edit: notJson,
      preview: (p) => credentialsChangedLine(p, 'stays-broken', CREDENTIALS_NOT_JSON),
      cls: PERSONA_CREDENTIALS_INVALID,
    },
    {
      label: 'refused by Slack, given tokens Slack refuses too',
      start: REFUSED_AT_START,
      edit: (p) => void h.rotateCredentials(p, { slack: SLACK_AUTH_REJECTED }),
      preview: (p) => credentialsChangedLine(p, 'bring-up'),
      cls: PERSONA_CREDENTIALS_REFUSED,
    },
  ])('a credentials-broken persona ($label) whose confirmed new file is still bad stays credentials-broken with its start-rules line, not persona-credentials-change-failed, and holds the new file’s content, so nothing is pending', async ({ start, edit, preview, cls }) => {
    const { run, alpha } = await brokenBesideHealthy(start)
    const key = h.key('alpha')
    const bravoBefore = bravoSide(run)
    edit(alpha)
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual([...[previewHeader({ credentials: 1 }), preview(alpha)], ...h.reviewLines()])
    assertNoLeak(run.captured())
    const cp = run.checkpoint()

    h.confirm()
    await run.ticks.tick()

    const since = run.since(cp)
    expect(since.lifecycle.map((r) => [r.op, r.key, r.via, r.recovery, r.result?.outcome])).toEqual([
      ['bring-up', key, 'apply', true, 'broken'],
    ])
    expect(run.lifecycle.classes(key)).toEqual([cls])
    expect(run.bringUps.state(key)?.outcome).toBe('broken')
    expect(run.isUp('alpha')).toBe(false)
    expect(since.logs.filter((line) => line.startsWith(brokenLinePrefix(cls, alpha)))).toHaveLength(1)
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
    // The held digest is the content that broke it: nothing is pending.
    expect(run.bringUps.credentialsDigest(key)).toBe(h.credentialsDigestOf(alpha))
    expect(reloadLines(since)).toEqual([appliedLogged({ credentials: 1 })])
    expect(h.pendingExists()).toBe(false)

    const later = run.checkpoint()
    await run.ticks.ticks(10)
    expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
    expect(bravoSide(run)).toEqual(bravoBefore)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// The 64 KiB read cap on the tick and confirmation paths
// ---------------------------------------------------------------------------

describe('the independent credential-file safety limit', () => {
  test("an oversized referenced credentials file is previewed as an unusable credentials change and never leaks", async () => {
    const { run, personas } = await running(['alpha'])
    const cp = run.checkpoint()

    h.writeOversized(personas[0]!.credentials_file)
    await run.ticks.ticks(5)

    assertNoLeak(run.captured())
    expect(credentialsChangeLines()).toEqual([
      credentialsChangedLine(personas[0]!, 'kept', 'credentials file is larger than the 64 KiB limit'),
    ])
    expect(run.since(cp)).toEqual(pendingWritten())
    expectNoPostNoLeak(run)
  })

  test('a persona whose credentials file is oversized at the start is broken and holds the unreadable marker, so later checks find nothing pending', async () => {
    const [alpha] = materialized('alpha')
    h.writeOversized(alpha!.credentials_file)
    h.writeRecord(configOf(alpha!))
    h.writeConfig(configOf(alpha!))
    const run = await h.startDetecting()
    expect(run.lifecycle.outcome(h.key('alpha'))).toBe('broken')
    expect(run.bringUps.credentialsDigest(h.key('alpha'))).toBe(CREDENTIALS_UNREADABLE_MARKER)
    expect(h.credentialsDigestOf(alpha!)).toBe(CREDENTIALS_UNREADABLE_MARKER)
    const cp = run.checkpoint()

    await run.ticks.ticks(10)

    expect(run.since(cp)).toEqual({ ...NO_RUN_ACTIVITY, writes: [h.lastAppliedWrite()] })
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Token secrecy on the reload path
// ---------------------------------------------------------------------------

/** The loader's error for `source` (the config file or the record) with this validation `detail`. */
function loaderError(source: string, detail: string): string {
  return `loadPersonaConfig: invalid persona config in "${source}": Persona config validation error: ${detail}`
}

/** The one line a refused start logs: the config file's error, or the record's with the preservation and recovery hint. */
function startRefusal(source: 'config' | 'record', detail: string): string {
  return source === 'config'
    ? `${CONFIG_REFUSAL}${loaderError(h.paths.config, detail)}`
    : `${RECORD_REFUSAL}${loaderError(h.paths.lastApplied, detail)} ${recoveryHint()}`
}

function damagedAuthorityLine(evidence: Uint8Array): string {
  return sharedRecoveryLine('unresolved', `No trustworthy authority anchor; evidence sha256=${recoveryHash(evidence)}. An explicit replacement request and review are required. ${RECOVERY_PRESERVATION}`)
}

/**
 * A start over `file` (a whole configuration input) as the configuration
 * file with no record, or as a hand-edited record beside a valid config
 * file: it refuses with exactly `startRefusal(source, detail)`, applies and
 * writes nothing, and nothing it captured or left on disk carries a token.
 */
async function expectStartRefused(
  source: 'config' | 'record',
  file: unknown,
  detail: string,
  credentialsFiles: string[],
): Promise<ReloadRun> {
  const valid = h.persona('alpha')
  const configBytes = source === 'config' ? h.writeConfig(file) : h.writeConfig(configOf(valid))
  const recordBytes = source === 'record' ? h.writeRecord(file) : undefined

  const run = await h.start()

  expectNothingApplied(run)
  expect(run.outcome.kind === 'refused' && run.outcome.source).toBe(source)
  expect(run.logs).toEqual([...(recordBytes ? [damagedAuthorityLine(recordBytes)] : []), startRefusal(source, detail)])
  expect(run.writes).toEqual([])
  expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
  expect(h.readConfig()).toEqual(configBytes)
  // The config file, the credentials files and the hand-edited record are the operator's; everything else is checked.
  const operatorWritten = [h.paths.config, ...credentialsFiles, ...(source === 'record' ? [h.paths.lastApplied] : [])]
  expectNoPostNoLeak(run)
  assertNoLeak({ ...run.captured(), server: h.serverSideFiles(...operatorWritten) })
  return run
}

/**
 * A running server over alpha whose config file is then edited to `file`
 * (an INVALID candidate with `detail` as its validation error): the ticks
 * write the INVALID preview and log exactly one `reload-invalid` line; a
 * confirmation of it applies nothing (no lifecycle call, the record byte for
 * byte unchanged, one `reload-invalid` line) and later ticks do nothing.
 * Every capture and every server-side file is leak-checked while the pending
 * file exists, and again after the confirmation. `edit` gets alpha.
 */
async function expectInvalidCandidateStaysClean(
  edit: (alpha: PersonaInput) => { file: unknown; credentialsFiles?: string[] },
  detail: string,
): Promise<ReloadRun> {
  const { run, personas, recordBytes } = await running(['alpha'])
  const applied = run.controller.applied()
  const { file, credentialsFiles = [] } = edit(personas[0]!)
  const operatorWritten = [h.paths.config, personas[0]!.credentials_file, ...credentialsFiles]
  const error = loaderError(h.paths.config, detail)
  const cp = run.checkpoint()

  h.writeConfig(file)
  await run.ticks.ticks(5)

  // Checked first, while the pending file exists.
  assertNoLeak({ ...run.captured(), server: h.serverSideFiles(...operatorWritten) })
  expect(h.pendingLines()).toEqual(invalidPreview(error))
  expect(run.since(cp)).toEqual(pendingWritten([invalidLogged(error)]))
  expect(run.logsOf(RELOAD_PREVIEW)).toEqual([])

  const confirmed = run.checkpoint()
  h.confirm()
  await run.ticks.tick()

  expect(run.since(confirmed)).toEqual({
    ...NO_RUN_ACTIVITY,
    logs: [confirmedInvalidLogged(error), invalidLogged(error)],
    writes: [h.lastAppliedWrite(), h.lastAppliedWrite(), h.lastAppliedWrite(), { path: h.paths.pending, ok: true }],
    removes: [applyRemoved()],
  })
  expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
  expect(run.controller.applied()).toBe(applied)
  expect(run.appliedConfigs).toEqual([])
  expect(h.applyExists()).toBe(false)
  expect(h.pendingLines()).toEqual(invalidPreview(error))
  // The rewritten pending file is checked while it exists.
  expectNoPostNoLeak(run)
  assertNoLeak(h.serverSideFiles(...operatorWritten))

  const later = run.checkpoint()
  await run.ticks.ticks(5)
  expect(run.since(later)).toEqual(NO_RUN_ACTIVITY)
  return run
}

describe('operator prompt files at the pending-change boundary', () => {
  function expectNoLifecycleOrSlack(activity: ReloadRunActivity): void {
    expect(activity.lifecycle).toEqual([])
    expect(activity.slackBuilds).toBe(0)
    expect(activity.slackCalls).toEqual([])
  }

  test('an own file shared by mode inheritors is checked once per tick, without reading or binding its contents to the review', async () => {
    const shared = join(h.root, 'shared.md')
    const peer = join(h.root, 'peer.md')
    const top = join(h.root, 'default.md')
    const personas = [
      h.persona('alpha'), h.persona('bravo', { append_system_prompt_file: shared }),
      h.persona('charlie', { system_prompt_mode: 'append', append_system_prompt_file: peer }), h.persona('delta'),
    ]
    h.materialize(...personas)
    const initial = { personas, append_system_prompt_file: top, system_prompt_mode: 'none' }
    h.writeRecord(initial)
    h.writeConfig(initial)
    const checks: string[] = []
    let reads = 0
    let fail = false
    const run = await h.startDetecting({
      operatorPromptFileProblem(path) {
        checks.push(path)
        if (fail) throw new Error(sentinelInMessage('prompt-check'))
        return operatorPromptFileProblem(path, {
          readFileFd() { reads++; throw new Error('preview must not read prompt bytes') },
        })
      },
    })
    const clean = () => {
      expectNoPostNoLeak(run)
      assertNoLeak(h.serverSideFiles(h.paths.config, shared, ...personas.map(p => p.credentials_file)))
    }
    await run.ticks.tick()
    expect(checks).toEqual([])
    const before = run.controller.applied()
    const cp = run.checkpoint()
    const edited = [{ ...personas[0]!, append_system_prompt_file: shared }, ...personas.slice(1)]
    const confirmed = h.writeConfig({ ...initial, system_prompt_mode: 'append', personas: edited })
    await run.ticks.tick()

    // Delta inherits only the default file, and Charlie overrides the mode.
    const refs = ['alpha', 'bravo', 'delta'].map(name => renderPersonaRef(name, h.key(name)))
    const own = `${personaRef('alpha')}: append_system_prompt_file changed: ${nextLaunchClause('append_system_prompt_file', 'own')}`
    const inherited = `server-wide setting system_prompt_mode changed: inherited by ${refs.join(', ')}; ${nextLaunchClause('system_prompt_mode', 'top-level')}`
    const counts = { inPlace: 1, settings: 1 }
    const lines = h.pendingLines()!
    expect(lines[0]).toBe(previewHeader(counts))
    expect(lines[1]).toStartWith(own)
    expect(lines[1]).toContain(configReadFailurePredicate('ENOENT'))
    expect(lines[2]).toStartWith(inherited)
    expect(lines[2]).toContain(`${refs.slice(0, 2).join(', ')} ${configReadFailurePredicate('ENOENT')}`)
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.lastPreviewText()).toEqual(lines)
    expect(checks.splice(0)).toEqual([shared])
    const fingerprint = h.pendingFingerprint()
    expect(fingerprint).toBeDefined()
    clean()

    // Readability changes just the preview. A content edit changes neither the
    // preview nor the fingerprint, even as the two successful checks coalesce.
    const readable = run.checkpoint()
    writeFileSync(shared, `private prompt ${LEAK_SENTINEL}`)
    await run.ticks.tick()
    expect(checks.splice(0)).toEqual([shared])
    expect(run.since(readable)).toEqual({ ...NO_RUN_ACTIVITY, writes: [{ path: h.paths.pending, ok: true }] })
    expect(h.pendingLines()).toEqual([previewHeader(counts), `${own}.`, `${inherited}.`, ...h.reviewLines()])
    clean()
    const quiet = run.checkpoint()
    writeFileSync(shared, `replacement text ${LEAK_SENTINEL}`)
    await run.ticks.ticks(2)
    expect(checks.splice(0)).toEqual([shared, shared])
    expect(run.since(quiet)).toEqual(NO_RUN_ACTIVITY)
    expect(h.pendingFingerprint()).toBe(fingerprint)
    expect(run.previewEmissionCount()).toBe(1)
    expect(run.controller.applied()).toBe(before)
    clean()

    // Failure is new at confirmation. Its safe diagnostic proves the new
    // result reached the planner, and revalidation must reuse that check.
    fail = true
    const apply = run.checkpoint()
    h.confirm()
    await run.ticks.tick()
    expect(checks.splice(0)).toEqual([shared])
    const [what, cause] = OPERATOR_PROMPT_FILE_CHECK_FAILURE
    expect(run.since(apply).logs).toEqual([
      expect.stringContaining(`[slack] reload: cannot check ${what}: ${describeThrownValue(cause)}`),
      appliedLogged(counts),
    ])
    expectNoLifecycleOrSlack(run.since(apply))
    expect(sourceBytesOf(h.readRecord()!)).toEqual(confirmed)
    expect(run.appliedConfigs).toHaveLength(1)
    expect(h.applyExists()).toBe(false)
    expect(h.pendingExists()).toBe(false)
    clean()

    const contentOnly = run.checkpoint()
    writeFileSync(shared, `after confirmation ${LEAK_SENTINEL}`)
    await run.ticks.ticks(3)
    expect(checks).toEqual([])
    expect(reads).toBe(0)
    expect(run.since(contentOnly)).toEqual(NO_RUN_ACTIVITY)
    expect(run.previewEmissionCount()).toBe(1)
    expect(h.pendingExists()).toBe(false)
    clean()
  })

  test('confirmation checks the reviewed path and the post-apply preview checks only the later eligible edit', async () => {
    const checks: string[] = []
    const { run, personas: [alpha, bravo, charlie] } = await running(['alpha', 'bravo', 'charlie'], {
      operatorPromptFileProblem(path) {
        checks.push(path)
        return operatorPromptFileProblem(path)
      },
    })
    const original = join(h.root, 'first.md')
    const later = join(h.root, 'later.md')
    const peer = { ...charlie!, append_system_prompt_file: join(h.root, 'peer.md') }
    const reviewed = { ...alpha!, append_system_prompt_file: original }
    const cp = run.checkpoint()
    const bytes = h.writeConfig(configOf(reviewed, bravo!, peer))
    await run.ticks.tick()
    expect(checks.splice(0).sort()).toEqual([original, peer.append_system_prompt_file].sort())
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    expect(h.pendingHeader()).toBe(previewHeader({ inPlace: 2 }))
    expectNoPostNoLeak(run)
    run.beforeApplySteps(() => {
      h.writeConfig(configOf(
        { ...reviewed, append_system_prompt_file: later },
        { ...bravo!, system_prompt_mode: 'none', append_system_prompt_file: join(h.root, 'disabled.md') },
        { ...peer, ack_reaction: 'changed' },
      ))
    })
    const apply = run.checkpoint()
    h.confirm()
    await run.ticks.tick()
    expect(checks.splice(0)).toEqual([original, peer.append_system_prompt_file, later])
    expect(sourceBytesOf(h.readRecord()!)).toEqual(bytes)
    expect(run.controller.applied()!.config.personas[0]!.append_system_prompt_file).toBe(original)
    expect(run.appliedConfigs).toHaveLength(1)
    expectNoLifecycleOrSlack(run.since(apply))
    expect(run.since(apply).logs).toEqual([appliedLogged({ inPlace: 2 }), ...loggedPreview()])
    expect(h.pendingHeader()).toBe(previewHeader({ inPlace: 3 }))
    expect(h.pendingLines()![1]).toContain(configReadFailurePredicate('ENOENT'))
    expect(run.previewEmissionCount()).toBe(2)
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    const quiet = run.checkpoint()
    await run.ticks.tick()
    expect(checks).toEqual([later])
    expect(run.since(quiet)).toEqual(NO_RUN_ACTIVITY)
    expectNoPostNoLeak(run)
  })

  test('the default checker warns on destructive and added lines without starting either persona', async () => {
    const { run, personas: [alpha] } = await running(['alpha'])
    const moved = { ...alpha!, working_directory: join(h.root, 'moved'), append_system_prompt_file: h.home }
    h.makeWorkingDirectory(moved)
    const added = h.preparePersona('bravo', {}, { append_system_prompt_file: join(h.root, 'missing.md') })
    const cp = run.checkpoint()
    h.writeConfig(configOf(moved, added))
    await run.ticks.ticks(2)
    expect(h.pendingHeader()).toBe(previewHeader({ destructive: 1, added: 1 }))
    const lines = h.pendingLines()!
    expect(lines[1]).toStartWith(destructiveLine('alpha', 'working_directory', moved.working_directory).slice(0, -1))
    expect(lines[1]).toContain(OPERATOR_PROMPT_FILE_NOT_REGULAR)
    expect(lines[2]).toStartWith(addedLine('bravo').slice(0, -1))
    expect(lines[2]).toContain(configReadFailurePredicate('ENOENT'))
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.lastPreviewText()).toEqual(lines)
    expect(run.previewEmissionCount()).toBe(1)
    expectNoPostNoLeak(run)
    assertNoLeak(h.serverSideFiles(h.paths.config, moved.credentials_file, added.credentials_file))
  })

  test.skipIf(!mkfifoAvailable())('an own FIFO warns and still applies without blocking either tick (skipped where mkfifo is unavailable)', () => {
    const { result, stderr } = runHarnessInChild<{
      lines: string[]
      pending: string
      preview: ReloadRunActivity
      apply: ReloadRunActivity
      applied: boolean
      posts: unknown[]
    }>(`
      const { assertNoLeak } = await import(${JSON.stringify(join(import.meta.dir, 'test-helpers', 'credentials.ts'))})
      const alpha = h.preparePersona('alpha', {})
      h.writeConfig({ personas: [alpha] })
      const run = await h.startDetecting()
      await run.ticks.tick()
      const fifo = h.root + '/own.fifo'
      h.makeFifo(fifo)
      const cp = run.checkpoint()
      h.writeConfig({ personas: [{ ...alpha, append_system_prompt_file: fifo }] })
      await run.ticks.tick()
      const lines = h.pendingLines()
      const preview = run.since(cp)
      const clean = () => assertNoLeak(run.captured({ files: h.serverSideFiles(h.paths.config, alpha.credentials_file) }))
      clean()
      const apply = run.checkpoint()
      h.confirm()
      await run.ticks.tick()
      clean()
      console.log(JSON.stringify({
        lines, pending: h.paths.pending, preview, apply: run.since(apply), posts: run.slackPosts(),
        applied: run.controller.applied().config.personas[0].append_system_prompt_file === fifo && !h.pendingExists() && !h.applyExists(),
      }))
    `)
    assertNoLeak({ result, stderr })
    expect(result.lines[0]).toBe(previewHeader({ inPlace: 1 }))
    expect(result.lines[1]).toStartWith(`${personaRef('alpha')}: append_system_prompt_file changed:`)
    expect(result.lines[1]).toContain(OPERATOR_PROMPT_FILE_NOT_REGULAR)
    expect(result.preview.logs).toEqual(loggedPreview(result.lines, true, result.pending))
    expectNoLifecycleOrSlack(result.preview)
    expectNoLifecycleOrSlack(result.apply)
    expect(result.posts).toEqual([])
    expect(result.applied).toBe(true)
  }, 15_000)

  test.each([
    { key: 'system_prompt_mode', value: () => fakeToken(BOT_TOKEN_PREFIX, 'bad-mode'), rule: `is invalid. Allowed values are: ${ALLOWED_SYSTEM_PROMPT_MODES.join(', ')}.` },
    { key: 'append_system_prompt_file', value: () => ({ pasted: [sentinelInMessage('bad-file', APP_TOKEN_PREFIX)] }), rule: 'must be a string when set.' },
  ])('rejected $key stays private through detection and confirmed INVALID', async ({ key, value, rule }) => {
    await expectInvalidCandidateStaysClean(alpha => ({
      file: configOf({ ...alpha, [key]: value() }),
    }), `personas[0] "alpha" (key=${h.key('alpha')}): ${key} ${rule}`)
  })
})

describe('refused declarations at startup', () => {
  test('a supported editable candidate supplies credentials facts without serving its refused applied key', async () => {
    const [alpha] = materialized('alpha')
    const { agent, ...missing } = alpha!
    const raw = { personas: [missing] }
    h.writeConfig(raw)
    const run = await h.startDetecting()
    await run.ticks.tick()
    expect(run.tickCredentialsReads).toEqual([])
    const before = JSON.parse(h.readRecord()!.toString())
    h.writeConfig({ personas: [alpha!] })
    await run.ticks.tick()
    expect(run.tickCredentialsReads).toContain(alpha!.credentials_file)
    expect(run.controller.applied()!.config.personas.map(p => p.agentStatus)).toEqual(['refused'])
    expect(run.bringUps.state(h.key('alpha'))).toBeUndefined()
    expect(run.connections.slack.buildsOf(h.key('alpha'))).toEqual([])
    expect(run.lifecycle.records).toEqual([])
    const after = JSON.parse(h.readRecord()!.toString())
    expect({ source: after.source, personas: after.personas }).toEqual({ source: before.source, personas: before.personas })
    expectNoPostNoLeak(run)
  })

  test.each([false, true])('all refused=%s: records the whole configuration, with no refused bring-up or credential read', async allRefused => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    const { agent, ...missing } = bravo!
    const raw = { personas: [allRefused ? { ...alpha!, agent: null } : alpha!, missing] }
    h.writeConfig(raw)
    const run = await h.startDetecting()
    expect(run.outcome).toMatchObject({ kind: 'applied', source: 'config' })
    const config = run.controller.applied()!.config
    expect(config.personas.map(p => p.agentStatus)).toEqual([allRefused ? 'refused' : 'supported', 'refused'])
    expect(run.bringUps.state(h.key('bravo'))).toBeUndefined()
    expect(run.connections.slack.buildsOf(h.key('bravo'))).toEqual([])
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(raw)
    expect(readAppliedPersonaConfig(h.paths.config, h.home)).toEqual(config)
    expect(run.controller.protectedCredentialsFiles()).toContain(bravo!.credentials_file)
    await run.ticks.tick()
    const authorityBefore = h.readRecord()
    const cp = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(cp)).toEqual(NO_RUN_ACTIVITY)
    expect(run.tickCredentialsReads).not.toContain(bravo!.credentials_file)
    if (allRefused) expect(run.tickCredentialsReads).toEqual([])
    expect(h.readRecord()).toEqual(authorityBefore)
    const editedPath = join(h.root, 'invalid-edit-credentials.json')
    h.writeConfig({ personas: [{ ...missing, credentials_file: editedPath, unknown_field: true }] })
    const readsBefore = run.tickCredentialsReads.length
    await run.ticks.tick()
    expect(run.tickCredentialsReads.slice(readsBefore)).toEqual([])
    expect(run.controller.protectedCredentialsFiles()).toEqual(expect.arrayContaining([bravo!.credentials_file, editedPath]))
    // Detection may persist its review metadata; source, identities and choices stay fixed.
    const before = JSON.parse(authorityBefore!.toString()), after = JSON.parse(h.readRecord()!.toString())
    expect({ source: after.source, personas: after.personas }).toEqual({ source: before.source, personas: before.personas })
    expectNoPostNoLeak(run)
  })
})

describe('agent_delivery at the startup and pending-change consumers', () => {
  test('startup keeps a rejected declaration configured and brings up only its healthy peer', async () => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    const rejected = 'unsupported-delivery'
    h.writeConfig({
      personas: [{ ...alpha!, agent_delivery: 'typed' }, { ...bravo!, agent_delivery: rejected }],
    })
    const run = await h.start()
    expect(run.outcome).toMatchObject({ kind: 'applied', source: 'config' })
    expect(run.controller.applied()!.config.personas.map(p => p.agentStatus)).toEqual(['supported', 'refused'])
    expect(broughtUp(run)).toEqual(keysOf('alpha'))
    expect(run.lifecycle.keys('launch')).toEqual(keysOf('alpha'))
    expect(JSON.stringify(run.controller.applied()!.config)).not.toContain(rejected)
    expectNoPostNoLeak(run)
  })

  test('a pending refused declaration is valid input, leaves applied work untouched, and probes only supported credentials', async () => {
    const { run, personas: [alpha, bravo], recordBytes } = await running(['alpha', 'bravo'])
    const rejected = fakeToken(APP_TOKEN_PREFIX, 'agent-delivery-pending')
    const cp = run.checkpoint()
    const reads = run.tickCredentialsReads.length
    h.writeConfig({ personas: [alpha!, { ...bravo!, agent_delivery: rejected }] })
    await run.ticks.tick()
    expect(run.invalidLines()).toEqual([])
    expect(run.previewEmissionCount()).toBe(1)
    expect(run.since(cp).lifecycle).toEqual([])
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    expect(JSON.stringify(run.lastPreviewText())).not.toContain(rejected)
    const unchanged = run.checkpoint()
    await run.ticks.ticks(5)
    expect(run.since(unchanged)).toEqual(NO_RUN_ACTIVITY)
    expect(run.tickCredentialsReads.slice(reads)).toContain(alpha!.credentials_file)
    expect(run.tickCredentialsReads.slice(reads)).not.toContain(bravo!.credentials_file)
    expectNoPostNoLeak(run)
  })

  test('a bridge-written record missing delivery starts refused without falling back to edited config', async () => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    const { agent_delivery, ...historical } = bravo!
    h.writeRecordBytes(JSON.stringify({ personas: [alpha!, historical] }))
    h.writeConfig({ personas: [alpha!, { ...bravo!, agent_delivery: 'typed' }] })
    const run = await h.start()
    expect(run.outcome).toMatchObject({ kind: 'applied', source: 'record' })
    const recorded = run.controller.applied()!.config
    expect(recorded.personas.map(p => [p.key, p.agentStatus])).toEqual([[h.key('alpha'), 'supported'], [h.key('bravo'), 'refused']])
    expect(recorded.personas[1]!.refusal?.reason).toBe('agent_delivery_missing')
    expect(readAppliedPersonaConfig(h.paths.config, h.home).personas).toEqual(recorded.personas)
    expect(broughtUp(run)).toEqual(keysOf('alpha'))
    expect(run.lifecycle.keys('launch')).toEqual(keysOf('alpha'))
    expectNoPostNoLeak(run)
  })

  test.each(['strict', 'open'] as const)('%s: each new agent_delivery-only pending state emits one complete counted preview without applying', async channel_mode => {
    const [alpha, bravo] = materialized('alpha', 'bravo')
    h.writeRecord({ channel_mode, personas: [alpha!, bravo!] })
    h.writeConfig({ channel_mode, personas: [alpha!, bravo!] })
    const run = await h.startDetecting()
    await run.ticks.tick()
    const before = applicationState(h.readRecord()!)
    for (const [index, value] of (['typed'] as const).entries()) {
      const cp = run.checkpoint()
      h.writeConfig({ channel_mode, personas: [alpha!, { ...bravo!, agent_delivery: value }] })
      await run.ticks.tick()
      expect(h.pendingHeader()).toBe(previewHeader({ inPlace: 1 }))
      expect(h.pendingLines()!.filter(line => line.startsWith(`${personaRef('bravo')}:`))).toHaveLength(1)
      expect(run.lastPreviewText()).toEqual(h.pendingLines())
      expect(run.since(cp)).toEqual(pendingWritten())
      expect(run.previewEmissionCount()).toBe(index + 1)
      expect(applicationState(h.readRecord()!)).toEqual(before)
      expect(run.appliedConfigs).toEqual([])
      expectNoPostNoLeak(run)
      const unchanged = run.checkpoint()
      await run.ticks.ticks(5)
      expect(run.since(unchanged)).toEqual(NO_RUN_ACTIVITY)
    }
  })
})

// A token pasted as a setting's value: the loader names the key (a plain setting name, the current rule left intact)
// and never the value; the tick carries that error into the pending file and the log, the confirmation into the log,
// and the start into its refusal. The token-named keys are the unknown-key block's above.
describe('a Slack token pasted under a bot_token or app_token key never reaches the pending file, the log, the record or a start refusal', () => {
  const placements: Array<{ label: string; place: (alpha: PersonaInput) => unknown; detail: () => string }> = [
    {
      label: 'a bot_token key in a persona entry',
      place: (alpha) => configOf({ ...alpha, bot_token: fakeToken(BOT_TOKEN_PREFIX, 'PASTED') } as unknown as PersonaInput),
      detail: () => `personas[0] "alpha" (key=${h.key('alpha')}): unknown field(s) in the persona entry: "bot_token".`,
    },
    {
      label: 'an app_token key in a persona entry',
      place: (alpha) => configOf({ ...alpha, app_token: fakeToken(APP_TOKEN_PREFIX, 'PASTED') } as unknown as PersonaInput),
      detail: () => `personas[0] "alpha" (key=${h.key('alpha')}): unknown field(s) in the persona entry: "app_token".`,
    },
    {
      label: 'a bot_token key at the top level',
      place: (alpha) => ({ ...configOf(alpha), bot_token: fakeToken(BOT_TOKEN_PREFIX, 'PASTED') }),
      detail: () => 'unknown top-level field(s) in config.json: "bot_token".',
    },
  ]

  test.each(placements)('on a running server, $label is an INVALID candidate naming the key; its confirmation applies nothing', async ({ place, detail }) => {
    await expectInvalidCandidateStaysClean((alpha) => ({ file: place(alpha) }), detail())
  })

  test.each(placements.flatMap((p) => (['config', 'record'] as const).map((source) => ({ ...p, source }))))(
    'a start from the $source with $label refuses, naming the key and never the value',
    async ({ source, place, detail }) => {
      const [alpha] = materialized('alpha')
      await expectStartRefused(source, place(alpha!), detail(), [alpha!.credentials_file])
    },
  )
})

// Operator decision A ( section 0"no format rule"): a persona name shaped like a Slack token is an
// ordinary name. It loads unmasked, and the pending file, the log, the record and the applied set carry it as written.
// The name comes from fakeToken, so it holds the sentinel: these runs' artifacts are asserted to contain it, so their
// leak check masks the name and its key first (withoutName) and checks the rest, the credentials files these runs read
// and bring the personas up with included.
describe('a token-shaped persona name is an ordinary name: previewed, applied and started as written', () => {
  /** A name that holds a whole fake bot token after a space, as a paste into the name field would. */
  const tokenShapedName = (): string => `Ops bot ${fakeToken(BOT_TOKEN_PREFIX, 'NAME')}`

  /**
   * No Slack post, and `run.captured()` plus every server-side file but the operator-written ones passes
   * `assertNoLeak` once `name` and its key are masked.
   */
  function expectNoPostNoLeakBesideName(run: ReloadRun, name: string, operatorWritten: string[]): void {
    expect(run.slackPosts()).toEqual([])
    const captured = { ...run.captured(), server: h.serverSideFiles(...operatorWritten) }
    assertNoLeak(withoutName(captured, name, h.key(name)), 'captured without the name')
  }

  test.each<{
    label: string
    edit: (alpha: PersonaInput, name: string) => PersonaInput[]
    counts: PreviewCounts
    removed: string[]
    remaining: string[]
  }>([
    {
      // The key follows the name, so a rename is alpha's removal plus the new name's addition over alpha's files.
      label: 'an existing persona renamed to one',
      edit: (alpha, name) => [withIndependentDestination({ ...alpha, name })],
      counts: { added: 1, removed: 1 },
      removed: ['alpha'],
      remaining: [],
    },
    {
      label: 'a new persona added with one',
      edit: (alpha, name) => {
        // Charlie's own files, so everything but the name is valid (paths are derived from the name otherwise).
        const [charlie] = materialized('charlie')
        return [alpha, { ...charlie!, name }]
      },
      counts: { added: 1 },
      removed: [],
      remaining: ['alpha'],
    },
  ])('on a running server, $label is a valid candidate previewed with the name as written; one confirmation applies it', async ({ edit, counts, removed, remaining }) => {
    const name = tokenShapedName()
    const { run, personas } = await running(['alpha'])
    const edited = edit(personas[0]!, name)
    const configBytes = h.writeConfig(configOf(...edited))
    const operatorWritten = [h.paths.config, ...edited.map((p) => p.credentials_file)]
    const cp = run.checkpoint()
    await run.ticks.tick()

    expect(h.pendingLines()).toEqual([...[previewHeader(counts), ...removed.map(removedLine), addedLine(name)], ...h.reviewLines()])
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.logsOf(RELOAD_INVALID)).toEqual([])
    // Checked while the pending file exists: captured() holds it as a written file.
    expectNoPostNoLeakBesideName(run, name, operatorWritten)

    h.confirm()
    await run.ticks.tick()

    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(configBytes.toString()))
    expect(run.appliedKeys()!.sort()).toEqual([...keysOf(...remaining), h.key(name)].sort())
    expect(run.controller.applied()!.config.personas.find((p) => p.key === h.key(name))?.name).toBe(name)
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([appliedLogged(counts)])
    expect(run.lifecycle.keys('bring-up')).toContain(h.key(name))
    expect(h.applyExists()).toBe(false)
    expect(h.pendingExists()).toBe(false)
    expectNoPostNoLeakBesideName(run, name, operatorWritten)
  })

  test.each(['config', 'record'] as const)('a start from the %s with a token-shaped persona name starts, the name as written', async (source) => {
    const [alpha, charlie] = materialized('alpha', 'charlie')
    const name = tokenShapedName()
    const file = configOf(alpha!, { ...charlie!, name })
    const bytes = source === 'config' ? h.writeConfig(file) : h.writeRecord(file)
    // A start from the record runs it whatever the config file holds.
    if (source === 'record') h.writeConfig(configOf(alpha!))

    const run = await h.start()

    expect(run.outcome.kind === 'applied' && run.outcome.source).toBe(source)
    expect(sourceBytesOf(h.readRecord()!)).toEqual(source === 'config' ? bytes : sourceBytesOf(bytes))
    expect(run.controller.applied()!.config.personas.map((p) => [p.name, p.key])).toEqual([
      ['alpha', h.key('alpha')],
      [name, h.key(name)],
    ])
    expect(broughtUp(run)).toEqual([h.key('alpha'), h.key(name)].sort())
    expect(run.lifecycle.keys('launch').sort()).toEqual([h.key('alpha'), h.key(name)].sort())
    expect(run.logs.filter((l) => l.includes('Fatal'))).toEqual([])
    // The record is operator-written only on a start from the record; from the config, CSCB writes it.
    const operatorWritten = [h.paths.config, alpha!.credentials_file, charlie!.credentials_file]
    expectNoPostNoLeakBesideName(run, name, source === 'record' ? [...operatorWritten, h.paths.lastApplied] : operatorWritten)
  })
})

// ---------------------------------------------------------------------------
// No import side effects
// ---------------------------------------------------------------------------

describe('module import', () => {
  test('importing src/reload.ts in a child with a fresh HOME exits 0, prints nothing and leaves HOME empty', () => {
    const home = h.home
    // Precondition: the harness's temp home starts empty (nothing materialized).
    expect(readdirSync(home)).toEqual([])
    const modulePath = join(import.meta.dir, '..', 'src', 'reload.ts')
    // The export check keeps the test from passing on an import that never ran.
    const script =
      `const m = await import(${JSON.stringify(modulePath)}); ` +
      `if (typeof m.readAppliedPersonaConfig !== 'function') process.exit(3)`

    const child = spawnSync(process.execPath, ['-e', script], {
      cwd: home,
      timeout: 10_000,
      encoding: 'utf-8',
      // Started by absolute path and runs nothing by name: no tools on PATH.
      env: hostSafeChildEnv(home, {
        tools: [],
        extras: {
          SLACK_STATE_DIR: join(home, 'state'),
          // Bun's own runtime transpiler cache would otherwise land in $HOME/.bun.
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        },
      }),
    })

    expect(child.signal).toBeNull()
    expect(child.status).toBe(0)
    expect(child.stdout).toBe('')
    expect(child.stderr).toBe('')
    expect(readdirSync(home)).toEqual([])
  }, 15_000)
})



describe('Agent service detection stays pure until confirmation', () => {
  test.each([false, true])('confirmed profile switch during an open hold retains the opening key and later checks the current key (start Codex=%s)', async codex => {
    const folder = join(h.root, 'held-agent'), target = join(h.root, 'held-target')
    mkdirSync(target)
    symlinkSync(target, folder)
    const before = h.persona('alpha', codex ? { agent: CODEX_PROFILE.agent, codex_home: folder } : { claude_config_dir: folder })
    const sibling = h.persona('bravo')
    for (const persona of [before, sibling]) h.materialize(persona)
    h.writeRecord(configOf(before, sibling))
    h.writeConfig(configOf(before, sibling))
    const run = await h.startDetecting({ realLifecycle: true })
    await run.ticks.tick()
    const key = h.key(before.name), applied = () => requireSupportedPersona(run.controller.applied()!.config.personas.find(p => p.key === key))
    rmSync(target, { recursive: true })
    const failure = checkPersonaConfigDir(applied(), { home: h.home })
    if (failure.ok) throw new Error('scratch link must be dangling')
    expect(run.bringUps.holdForConfigDir(applied(), failure)).toBe(true)
    await run.clock.flush()
    expect(run.isUp(before.name)).toBe(false)
    expect(run.isUp(sibling.name)).toBe(true)
    const cp = run.checkpoint(), calls = run.composition!.agentDirectorCalls.length
    const after = h.persona(before.name, codex ? { agent: CLAUDE_PROFILE.agent } : { agent: CODEX_PROFILE.agent })
    h.writeConfig(configOf(after, sibling))
    await run.ticks.tick()
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    expect(run.since(cp).lifecycle).toEqual([])
    expectNoPostNoLeak(run)
    h.confirm()
    await run.ticks.tick()
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.composition!.agentDirectorCalls.slice(calls)).toEqual([])
    expect(applied().agent).toBe(after.agent)
    await run.clock.runNext()
    const oldKey = codex ? 'codex_home' : 'claude_config_dir', newKey = codex ? 'claude_config_dir' : 'codex_home'
    expect(run.logs).toContain(`[slack] persona-config-dir-unresolvable: personas[0] ${renderPersonaRef(before.name, key)} path=${JSON.stringify(folder)}: ${configDirClearedContinuing(oldKey)}`)
    expect(run.isUp(before.name)).toBe(true)
    // A later check opens a fresh episode against the current applied profile.
    const next = h.persona(before.name, codex ? { agent: CLAUDE_PROFILE.agent, claude_config_dir: folder } : { agent: CODEX_PROFILE.agent, codex_home: folder })
    h.writeConfig(configOf(next, sibling))
    await run.ticks.tick()
    expectNoPostNoLeak(run)
    h.confirm()
    await run.ticks.tick()
    const nextFailure = checkPersonaConfigDir(applied(), { home: h.home })
    if (nextFailure.ok) throw new Error('the scratch link remains dangling')
    expect(run.bringUps.holdForConfigDir(applied(), nextFailure)).toBe(true)
    expect(run.logs).toContain(nextFailure.line)
    expect(nextFailure.line).toContain(newKey)
    expectNoPostNoLeak(run)
  })
  test.each(['to Codex', 'to Claude', 'codex_home'] as const)('%s confirmation keeps the session, connection and row with no lifecycle or AD call', async kind => {
    if (kind === 'codex_home') {
      await h.cleanup()
      h = makeReloadHarness({ personaConfigDirs: true })
    }
    const before = h.persona('Ops Bot', kind === 'to Codex'
      ? { agent: CLAUDE_PROFILE.agent }
      : { agent: CODEX_PROFILE.agent, codex_home: undefined })
    const refused = h.persona('refused', { agent: undefined })
    h.materialize(before)
    h.writeRecord(configOf(before, refused))
    h.writeConfig(configOf(before, refused))
    const row = h.seedRow(before, { state: 'working', sessionId: 'kept-session', labels: { service: 'cscb', persona: h.key(before.name) } })
    const run = await h.startDetecting({ realLifecycle: true })
    await run.ticks.tick()
    const session = run.registerSession(before.name)
    const connection = run.currentStub(before.name)
    const key = h.key(before.name)
    expect(run.connections.manager.status(key)?.state).toBe('up')
    const cp = run.checkpoint()
    const ad = run.composition!.agentDirectorCalls.length
    const after = h.persona(before.name, kind === 'to Claude'
      ? { agent: CLAUDE_PROFILE.agent }
      : { agent: CODEX_PROFILE.agent })
    if (kind === 'codex_home') {
      expect(before.codex_home).toBeUndefined()
      expect(after.codex_home).toBe(h.configDir(key))
      expect(after.claude_config_dir).toBeUndefined()
    }
    h.writeConfig(configOf(after, refused))
    await run.ticks.tick()
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    expect(run.composition!.agentDirectorCalls.slice(ad)).toEqual([])
    expectNoPostNoLeak(run)
    const quiet = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(quiet)).toEqual(NO_RUN_ACTIVITY)
    h.confirm()
    await run.ticks.tick()
    const applied = run.controller.applied()!.config.personas[0]!
    expect(applied.agent).toBe(after.agent)
    expect(applied.codex_home).toBe(after.codex_home)
    expect(sourceBytesOf(h.readRecord()!)).toEqual(h.readConfig()!)
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.composition!.agentDirectorCalls.slice(ad)).toEqual([])
    expect(run.session(before.name)).toBe(session)
    expect(run.currentStub(before.name)).toBe(connection)
    expect(run.connections.manager.status(key)?.state).toBe('up')
    expect(h.rowOf(before.name)).toEqual(row)
    expectNoPostNoLeak(run)
  })

  test.each(['dangling', 'missing-descendant', 'unknown'] as const)('Codex %s folder facts flow through the real controller without AD reads', async kind => {
    const bot = h.persona('alpha', { agent: CODEX_PROFILE.agent })
    const other = h.persona('bravo')
    const refused = h.persona('refused', { agent: undefined })
    h.materialize(bot)
    h.materialize(other)
    h.writeRecord(configOf(bot, other, refused))
    h.writeConfig(configOf(bot, other, refused))
    const selected: Array<[string, string | undefined]> = []
    const folder = kind === 'dangling' ? danglingLink('codex-account') : join(h.home, 'not-created', 'codex-account')
    const run = await h.startDetecting({ realLifecycle: true, checkConfigDir: (persona, check) => {
      selected.push([persona.key, persona.codex_home])
      if (kind === 'unknown' && persona.codex_home === folder) throw new Error(sentinelInMessage('folder-check'))
      return check(persona)
    } })
    await run.ticks.tick()
    const cp = run.checkpoint()
    const ad = run.composition!.agentDirectorCalls.length
    selected.length = 0
    h.writeConfig(configOf(h.persona(bot.name, { agent: CODEX_PROFILE.agent, codex_home: folder }), other, refused))
    await run.ticks.tick()
    expect(selected).toEqual([[h.key(bot.name), undefined], [h.key(bot.name), folder]])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.composition!.agentDirectorCalls.slice(ad)).toEqual([])
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    if (kind === 'dangling') expect(h.pendingBody()).toContain('codex_home cannot be resolved to a real path (ENOENT: a symlink on its path points to nothing)')
    else if (kind === 'unknown') expect(h.pendingBody()).toContain('whether it can come up at that launch could not be checked')
    else expect(h.pendingBody()).not.toContain('cannot come up')
    if (kind !== 'dangling') expect(existsSync(folder)).toBe(false)
    expectNoPostNoLeak(run)
    if (kind !== 'unknown') {
      const quiet = run.checkpoint()
      await run.ticks.ticks(3)
      expect(run.since(quiet)).toEqual(NO_RUN_ACTIVITY)
      expect(run.composition!.agentDirectorCalls.slice(ad)).toEqual([])
      expectNoPostNoLeak(run)
    }
  })

  test('an unusable top-level Claude default causes no Codex folder check or warning during preview', async () => {
    const codex = h.persona('alpha', { agent: CODEX_PROFILE.agent })
    const ownClaude = h.persona('bravo', { claude_config_dir: join(h.home, 'own-claude') })
    const refused = h.persona('refused', { agent: undefined })
    h.materialize(codex)
    h.materialize(ownClaude)
    h.writeRecord(configOf(codex, ownClaude, refused))
    h.writeConfig(configOf(codex, ownClaude, refused))
    const selected: string[] = []
    const run = await h.startDetecting({ realLifecycle: true, checkConfigDir: (persona, check) => { selected.push(persona.key); return check(persona) } })
    await run.ticks.tick()
    const ad = run.composition!.agentDirectorCalls.length
    const cp = run.checkpoint()
    h.writeConfig({ ...configOf(codex, ownClaude, refused), claude_config_dir: danglingLink('unused-default'), port: 3200, bind: '0.0.0.0' })
    await run.ticks.tick()
    expect(selected).toEqual([])
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    expect(h.pendingBody()).not.toContain('cannot come up')
    expect(run.composition!.agentDirectorCalls.slice(ad)).toEqual([])
    expectNoPostNoLeak(run)
    const quiet = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(quiet)).toEqual(NO_RUN_ACTIVITY)
    expectNoPostNoLeak(run)
  })

  test.each(['restore', 'refuse', 'all-refused', 'refused-noop'] as const)('%s: one safe pending emission, no AD fact or lifecycle work, and silent unchanged ticks', async kind => {
    const personas = materialized('alpha', 'bravo')
    if (kind === 'restore' || kind === 'refused-noop') personas.forEach(p => Reflect.deleteProperty(p, 'agent'))
    h.writeRecord(configOf(...personas))
    h.writeConfig(configOf(...personas))
    const run = await h.startDetecting({ realLifecycle: true })
    await run.ticks.tick()
    const before = JSON.parse(h.readRecord()!.toString())
    const after = structuredClone(personas)
    if (kind === 'restore') after[0]!.agent = 'claude'
    else if (kind === 'refuse') Reflect.deleteProperty(after[0]!, 'agent')
    else if (kind === 'all-refused') after.forEach(p => Reflect.deleteProperty(p, 'agent'))
    const reads = run.tickCredentialsReads.length
    const ad = run.composition!.agentDirectorCalls.length
    const cp = run.checkpoint()
    h.writeConfigBytes(JSON.stringify({ personas: after }, null, 4))
    await run.ticks.tick()
    expect(run.since(cp)).toEqual(pendingWritten())
    expect(h.pendingHeader()).toBe(kind === 'refused-noop' ? NO_EFFECTIVE_CHANGE_PREVIEW : previewHeader({ inPlace: kind === 'all-refused' ? 2 : 1 }))
    expect(run.lastPreviewText()).toEqual(h.pendingLines())
    expect(run.composition!.agentDirectorCalls.slice(ad)).toEqual([])
    if (kind !== 'restore') expect(run.tickCredentialsReads.slice(reads)).not.toContain(after[0]!.credentials_file)
    else expect(run.tickCredentialsReads.slice(reads)).toContain(after[0]!.credentials_file)
    expect(run.controller.applied()!.config.personas[0]!.agentStatus).toBe(kind === 'restore' || kind === 'refused-noop' ? 'refused' : 'supported')
    const current = JSON.parse(h.readRecord()!.toString())
    expect({ source: current.source, applied: current.applied }).toEqual({ source: before.source, applied: before.applied })
    expectNoPostNoLeak(run)
    const unchanged = run.checkpoint()
    await run.ticks.ticks(3)
    expect(run.since(unchanged)).toEqual(NO_RUN_ACTIVITY)
    expect(run.composition!.agentDirectorCalls.slice(ad)).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('an independent validation error still blocks an all-refused candidate and confirmation', async () => {
    const personas = materialized('alpha', 'bravo')
    h.writeRecord(configOf(...personas))
    h.writeConfig(configOf(...personas))
    const run = await h.startDetecting({ realLifecycle: true })
    await run.ticks.tick()
    const before = applicationState(h.readRecord()!)
    const calls = run.composition!.agentDirectorCalls.length
    const after = personas.map(p => { const refused = { ...p }; Reflect.deleteProperty(refused, 'agent'); return refused })
    const cp = run.checkpoint()
    h.writeConfig({ personas: after, unknown_setting: true })
    await run.ticks.tick()
    expect(h.pendingHeader()).toStartWith('INVALID: ')
    expect(run.invalidLines()).toHaveLength(1)
    expect(run.since(cp).lifecycle).toEqual([])
    expectNoPostNoLeak(run)
    h.confirm()
    await run.ticks.tick()
    expect(h.pendingHeader()).toStartWith('INVALID: ')
    expect(applicationState(h.readRecord()!)).toEqual(before)
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.composition!.agentDirectorCalls.slice(calls)).toEqual([])
    expectNoPostNoLeak(run)
  })

})

// ---------------------------------------------------------------------------
// SR-4.7 / SR-4.8 / SR-12.4 through the real controller and the real launch
// path over the harness's row table, whose rows keep their own Agent: a
// confirmed Agent Switch makes no lifecycle call (Task 1's assertion above)
// and takes effect only at the Bot's next ordinary Launch, which replaces the
// row by one reuse spawn naming the configured Agent, never resuming the old
// Conversation; a switch back does the same. A Codex Bot compares the
// running endpoint: a confirmed port or bind edit changes nothing until the
// server restarts; then the new URL replaces the row, an equal URL keeps the
// Conversation, and a Claude Bot is unaffected.
// ---------------------------------------------------------------------------

describe('a confirmed Agent Switch and Bot MCP URL change take effect at the next Launch', () => {
  const OTHER = { [CLAUDE_PROFILE.agent]: CODEX_PROFILE.agent, [CODEX_PROFILE.agent]: CLAUDE_PROFILE.agent } as Record<string, typeof CLAUDE_PROFILE.agent | typeof CODEX_PROFILE.agent>
  const REAL_LAUNCH = { realLaunch: true, launchPromptPreparer: true } as const
  /** The persona's instance calls from `from` on, as `<verb> <result>`, a reuse spawn reading `reuse-spawn`. */
  const callsSince = (run: ReloadRun, name: string, from: number): string[] =>
    run.composition!.instanceCallsOf(name).slice(from).map((c) => `${c.reuse === true ? 'reuse-spawn' : c.verb} ${c.result}`)
  const switchLines = (run: ReloadRun) => run.logs.filter((line) => line.startsWith('[slack] spawnForPersona: ') && line.includes(' agent changed from '))
  const urlLabelOf = (config: { bind: string; port: number }): string => botMcpUrlLabelValue(botMcpUrl(config))

  /** Check every run even if an assertion or stop fails, before outer cleanup removes its files. */
  async function withCheckedRuns(work: () => Promise<void>): Promise<void> {
    try { await work() } finally {
      try { for (const run of h.runs) await run.stop() } finally { expectNoPostNoLeak(...h.runs) }
    }
  }

  test.each([CLAUDE_PROFILE.agent, CODEX_PROFILE.agent])('a %s Bot switched and confirmed: no call at confirmation, the row keeps its Agent; its next relaunch is one reuse naming the new Agent, one switch line; switching back reuses fresh again; the neighbour is untouched', async (first) => withCheckedRuns(async () => {
    const bot = h.persona('Ops Bot', { agent: first })
    const sibling = h.persona('bravo')
    h.materialize(bot, sibling)
    h.writeRecord(configOf(bot, sibling))
    h.writeConfig(configOf(bot, sibling))
    const run = await h.startDetecting(REAL_LAUNCH)
    await run.ticks.tick()
    expectNoPostNoLeak(run)
    const ref = renderPersonaRef(bot.name, h.key(bot.name))
    // the Bot's finished row, holding the Conversation it ran on its first Agent.
    h.seedRow(bot, { state: 'ended', sessionId: 'first-conversation' })
    const cp = run.checkpoint(), ad = run.composition!.agentDirectorCalls.length
    const switched = h.persona(bot.name, { agent: OTHER[first] })
    h.writeConfig(configOf(switched, sibling))
    await run.ticks.tick()
    expectNoPostNoLeak(run)
    expect(h.pendingExists()).toBe(true)
    h.confirm()
    await run.ticks.tick()
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.composition!.agentDirectorCalls.slice(ad)).toEqual([])
    expect(h.rowOf(bot.name)).toMatchObject({ state: 'ended', agent: first, sessionId: 'first-conversation' })

    const from = run.composition!.instanceCallsOf(bot.name).length
    expect(await run.relaunch(bot.name)).toBe(true)
    expect(callsSince(run, bot.name, from)).toEqual(['spawn ErrInstanceIdCollision', 'reuse-spawn ok'])
    expect(run.composition!.instanceCallsOf(bot.name).at(-1)).toMatchObject({ reuse: true, agent: OTHER[first], template: agentProfileFor(OTHER[first]!).templateName })
    expect(h.rowOf(bot.name)).toMatchObject({ state: 'waiting', agent: OTHER[first] })
    expect(switchLines(run)).toEqual([agentSwitchFreshStartLine(ref, first, OTHER[first]!)])
    expectNoPostNoLeak(run)

    // back to the first Agent: the same id reused fresh again; the earlier Conversation is never resumed.
    h.seedRow(switched, { state: 'ended', sessionId: 'second-conversation' })
    const back = h.persona(bot.name, { agent: first })
    h.writeConfig(configOf(back, sibling))
    await run.ticks.tick()
    expectNoPostNoLeak(run)
    expect(h.pendingExists()).toBe(true)
    h.confirm()
    await run.ticks.tick()
    const again = run.composition!.instanceCallsOf(bot.name).length
    expect(await run.relaunch(bot.name)).toBe(true)
    expect(callsSince(run, bot.name, again)).toEqual(['spawn ErrInstanceIdCollision', 'reuse-spawn ok'])
    expect(run.composition!.instanceCallsOf(bot.name).filter((c) => c.verb === 'resume')).toEqual([])
    expect(h.rowOf(bot.name)).toMatchObject({ state: 'waiting', agent: first })
    expect(switchLines(run)).toEqual([agentSwitchFreshStartLine(ref, first, OTHER[first]!), agentSwitchFreshStartLine(ref, OTHER[first]!, first)])
    expect(run.composition!.instanceCallsOf(sibling.name).filter((c) => c.verb !== 'spawn' || c.reuse === true)).toEqual([])
    expectNoPostNoLeak(run)
  }))

  // [label, the server-wide edit, whether the Codex Bot's next Launch after restart keeps its Conversation, whether the restart runs delivery]
  test.each<[string, { port?: number; bind?: string }, boolean, boolean?]>([
    ['an unchanged URL with delivery enabled', { bind: '0.0.0.0' }, true, true],
    ['a port change', { port: 1 }, false],
    ['a bind change that gives a different URL', { bind: '127.0.0.2' }, false],
    ['a bind spelling that gives the same URL (0.0.0.0 for 127.0.0.1)', { bind: '0.0.0.0' }, true],
  ])('%s: confirmed, the Codex Bot still resumes on the running endpoint; after the server restarts, its next Launch compares the new URL; a Claude Bot resumes either way', async (_label, edit, kept, delivery = false) => withCheckedRuns(async () => {
    const codex = h.persona('Codex Bot', { agent: CODEX_PROFILE.agent })
    const claude = h.persona('Claude Bot')
    h.materialize(codex, claude)
    h.writeRecord(configOf(codex, claude))
    h.writeConfig(configOf(codex, claude))
    const first = await h.startDetecting(REAL_LAUNCH)
    await first.ticks.tick()
    expectNoPostNoLeak(first)
    const started = first.serverConfig()!
    expect(started.bind).toBe('127.0.0.1')
    const running = { bind: started.bind, port: started.port }
    const seedBoth = () => {
      h.seedRow(codex, { state: 'ended', sessionId: 'codex-conversation', labels: { ...h.seedRow(codex).labels, mcp_url: urlLabelOf(running) } })
      h.seedRow(claude, { state: 'ended', sessionId: 'claude-conversation' })
    }
    seedBoth()
    const changed = { ...running, ...(edit.port === undefined ? {} : { port: running.port + edit.port }), ...(edit.bind === undefined ? {} : { bind: edit.bind }) }
    const previewCheckpoint = first.checkpoint()
    const previewCalls = first.composition!.agentDirectorCalls.length
    h.writeConfig({ ...configOf(codex, claude), ...changed })
    await first.ticks.tick()
    expect(first.since(previewCheckpoint).lifecycle).toEqual([])
    expect(first.composition!.agentDirectorCalls.slice(previewCalls)).toEqual([])
    expectNoPostNoLeak(first)
    expect(h.pendingExists()).toBe(true)
    h.confirm()
    await first.ticks.tick()
    // the listener keeps its start-time settings until the server restarts.
    expect([first.serverConfig()!.bind, first.serverConfig()!.port]).toEqual([running.bind, running.port])
    const before = first.composition!.instanceCallsOf(codex.name).length
    expect(await first.relaunch(codex.name)).not.toBe(false)
    expect(callsSince(first, codex.name, before)).toEqual(['spawn ErrInstanceIdCollision', 'resume ok'])
    expect(h.rowOf(codex.name)).toMatchObject({ agent: CODEX_PROFILE.agent, sessionId: 'codex-conversation', labels: { mcp_url: urlLabelOf(running) } })
    expect(first.logs.filter(line => line.includes(`(${MCP_URL_DIFFER_WHY}; `))).toEqual([])
    expectNoPostNoLeak(first)
    await first.stop()
    expectNoPostNoLeak(first)

    // the server restarts over the same owned directories: its start pass is each Bot's next Launch.
    seedBoth()
    const second = await h.startDetecting({ ...REAL_LAUNCH, delivery })
    await second.ticks.tick()
    expectNoPostNoLeak(second)
    expect([second.serverConfig()!.bind, second.serverConfig()!.port]).toEqual([changed.bind, changed.port])
    const ref = renderPersonaRef(codex.name, h.key(codex.name))
    expect(callsSince(second, codex.name, 0)).toEqual(kept ? ['spawn ErrInstanceIdCollision', 'resume ok'] : ['spawn ErrInstanceIdCollision', 'reuse-spawn ok'])
    expect(second.logs.filter((line) => line === mcpUrlFreshStartLine(ref))).toHaveLength(kept ? 0 : 1)
    expect(second.logs.filter(line => line.includes(`(${MCP_URL_DIFFER_WHY}; `))).toHaveLength(kept ? 0 : 1)
    expect(h.rowOf(codex.name)?.labels.mcp_url).toBe(urlLabelOf(kept ? running : changed))
    expect(callsSince(second, claude.name, 0)).toEqual(['spawn ErrInstanceIdCollision', 'resume ok'])
    expect(switchLines(second)).toEqual([])
    if (delivery) expect(h.conversationOf(codex.name)?.sessionId).toBe('codex-conversation')
    expectNoPostNoLeak(second)
  }))
})

describe('reaction settings at the pending-change boundary', () => {
  test('own and inherited reaction edits emit once per pending state, keep the overriding peer out, and apply nothing', async () => {
    const { run, personas: [alpha, bravo, charlie], recordBytes } = await running(['alpha', 'bravo', 'charlie'])
    const applied = run.controller.applied()
    // Charlie keeps its old Effective value by overriding the edited default.
    const peer = h.persona('charlie', { queued_ack_reaction: run.serverConfig()!.queued_ack_reaction })
    for (const [index, ack_reaction] of ([false, 'own-delivered'] as const).entries()) {
      const cp = run.checkpoint()
      h.writeConfig({ queued_ack_reaction: 'inherited-queued', personas: [{ ...alpha!, ack_reaction }, bravo!, peer] })
      await run.ticks.tick()

      expect(h.pendingLines()).toEqual([
        previewHeader({ inPlace: 1, settings: 1 }),
        `${personaRef('alpha')}: ack_reaction changed: ${nextLaunchClause('ack_reaction', 'own')}.`,
        `server-wide setting queued_ack_reaction changed: inherited by ${renderPersonaRef('alpha', h.key('alpha'))}, ${renderPersonaRef('bravo', h.key('bravo'))}; ${nextLaunchClause('queued_ack_reaction', 'top-level')}.`,
        ...h.reviewLines(),
      ])
      expect(run.since(cp)).toEqual(pendingWritten())
      expect(run.lastPreviewText()).toEqual(h.pendingLines())
      expect(run.previewEmissionCount()).toBe(index + 1)
      expect(run.controller.applied()).toBe(applied)
      expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
      expect(run.appliedConfigs).toEqual([])
      expectNoPostNoLeak(run)
      assertNoLeak(h.serverSideFiles(h.paths.config, alpha!.credentials_file, bravo!.credentials_file, charlie!.credentials_file))

      const unchanged = run.checkpoint()
      await run.ticks.ticks(5)
      expect(run.since(unchanged)).toEqual(NO_RUN_ACTIVITY)
    }
  })

  test.each(['queued_ack_reaction', 'ack_reaction'] as const)('%s rejected content stays private through detection and confirmed INVALID', async setting => {
    await expectInvalidCandidateStaysClean(alpha => ({
      file: configOf({ ...alpha, [setting]: { pasted: [fakeToken(BOT_TOKEN_PREFIX, setting), { value: sentinelInMessage(setting, APP_TOKEN_PREFIX) }] } }),
    }), `personas[0] "alpha" (key=${h.key('alpha')}): ${setting} must be a non-empty string or false when set.`)
  })
})
