import { PRE_CODEX_BOTS_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { AD_BELOW_CODEX_BOTS_FLOOR } from '../src/install-check-labels.ts'
import { buildBelowCodexBotsFloorMessage, CODEX_BOTS_REQUIRED_PHRASE, CODEX_BOTS_UPGRADE_INSTRUCTION } from '../src/ad-version-gate.ts'


import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { classifyAdError, describeAgentDirectorFailure, killFailedDescriptionOf } from '../src/ad-error-class.ts'
import { adAlertThresholdMsInEffect } from '../src/ad-settings.ts'
import {
  AGENT_DELIVERY_FLOOR_VERSION,
  AGENT_DELIVERY_INSTALL_INSTRUCTION,
  AGENT_DELIVERY_REQUIRED_PHRASE,
  buildBelowAgentDeliveryFloorMessage,
  FOUND_BY_RUNTIME_RECHECK,
  AD_VERSION_RECHECK_INTERVAL_MS,
  AD_VERSION_RECHECK_STOP_EXIT_CODE,
  DEBUG_SKILL_PATH,
  PHASE1_FLOOR_VERSION,
  PHASE1_REQUIRED_PHRASE,
  PHASE1_RUNBOOK_SECTION_TITLE,
  PHASE1_SWITCH_OVER_INSTRUCTION,
  RUNTIME_RECHECK_PHRASE,
  createAdVersionRecheck,
  type AdVersionRecheck,
} from '../src/ad-version-gate.ts'
import { resetClientForTests } from '../src/agent-director-client.ts'
import { CSCB_BUN_VERSION_TOO_OLD, cscbBunTooOldMessage, runAgentDirectorStartupGate } from '../src/agent-director-startup.ts'
import { KILL_OUTCOME_KILLED, describeKillOutcome, killOutcomeOf } from '../src/checked-kill.ts'
import {
  CLEAN_RESTART_NOT_RESTARTED_LABEL,
  CLEAN_RESTART_NOT_STARTED_SENTENCE,
  CLI_COMMAND_CLEAN_RESTART,
  CLI_COMMAND_STOP_BOTS,
  CLI_TEARDOWN_FAILED_LABEL,
  TEARDOWN_STEP_PAUSE,
  cleanRestartNotRestartedAlert,
  personaTeardownReportOf,
  teardownErrorReportOf,
  teardownFailed,
  teardownKillOutcomeOf,
  type CliTeardownPersona,
} from '../src/cli-teardown.ts'
import { configReadFailurePredicate, type Persona, parsePersonaConfigBytes, isRefusedPersona } from '../src/config.ts'
import { AD_BELOW_AGENT_DELIVERY_FLOOR, AD_BELOW_PHASE1_FLOOR, AD_SYSTEM_INSTALL_TOO_OLD } from '../src/install-check-labels.ts'
import { renderInstallSkillInstructions } from '../src/install-skill-pointer.ts'
import {
  KILL_FAILURE_CLOSING_CLI_TEARDOWN,
  KILL_FAILURE_CLOSING_DESTINATION,
  KILL_FAILURE_CLOSING_DESTINATION_LATCHED,
  KILL_FAILURE_CLOSING_LOG_ONLY,
  KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN,
  KILL_FAILURE_CONTEXT_RECOVERY,
  KILL_FAILURE_CONTEXT_START_SWEEP,
  KILL_FAILURE_VERSION_ORDINARY,
  KILL_FAILURE_VERSION_SURVIVOR,
  ORPHAN_CLEANUP_LABEL,
  PERSONA_KILL_FAILED_LABEL,
  PERSONA_KILL_SURVIVOR_LABEL,
  PERSONA_TEARDOWN_NOTICE_LABEL,
  killFailureAlertEntryText,
  killFailureAlertText,
  killFailureCliTeardownEntryContext,
  killFailureClosingSentence,
  renderKillFailureAlertEntryContext,
  type KillFailureAlertContent,
  type KillFailureClosing,
} from '../src/kill-failure-alert.ts'
import {
  KILL_RETRY_ALERT_ORDINARY,
  KILL_RETRY_ALERT_SURVIVOR,
  KILL_RETRY_END_EXHAUSTED,
  KILL_RETRY_END_SETTLED,
  KILL_RETRY_TRIES,
  type KillRetryAlert,
  type KillRetryResult,
} from '../src/kill-retry.ts'
import {
  LIVE_ROW_OUTCOME_STOPPED,
  LIVE_ROW_STOP_SHUTDOWN,
  LIVE_ROW_STOP_TEARDOWN,
  liveRowStopCauseText,
} from '../src/live-row-sequence.ts'
import {
  PERSONA_UNCLASSIFIED_ERROR_LABEL,
  unclassifiedErrorAlertText,
  type KillFailureAlerts,
  type UnclassifiedErrorEpisodes
} from '../src/persona-episodes.ts'
import { personaInstanceId, personaTmuxSessionName, renderPersonaRef } from '../src/persona-identity.ts'
import { PERSONA_TEARDOWN_NOTICE_RAISED } from '../src/persona-notifier.ts'
import { RETIRED_KEYS_UNREADABLE_LABEL, readRetiredKeysAtStart, retiredKeysPath, retiredKeysUnreadableMessage } from '../src/retired-keys.ts'
import { PERSONA_KILL_STOP_CAUSE_NOT_UP, STARTUP_ERROR_SPAWN_FAILED, startSweepKillFailedEntry } from '../src/session-manager.ts'
import { recordStartupError, type StartupErrorOptions } from '../src/startup-errors.ts'
import { withoutAgentDeliveryRunbookSpan, expectRuntimeEntryPointsToDebugSkill } from './test-helpers/ad-version-entries.ts'
import {
  errInternal,
  errSystemInstallTooOld,
  errTmuxKillFailed,
  errTmuxSessionCreate,
  errTmuxUnresponsive,
  makePassingGateDeps,
  makeStubClient,
  makeStubCreateClient,
  makeStubResolveSystemBinary,
  type StubResolveSystemBinaryOutcome
} from './test-helpers/agent-director-stub.ts'
import { CODEX_BOTS_VERSION, CODEX_BOTS_LATER_PATCH, PRE_AGENT_DELIVERY_AD_VERSION, INSTALL_PAIR_AD_VERSION, CLIENT_MIN_VERSION, DEV_PLACEHOLDER_VERSION } from './test-helpers/agent-director-versions.ts'
import { LEAK_SENTINEL, assertNoLeak, sentinelInMessage, writtenFile } from './test-helpers/credentials.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { STALE_VERSION } from './test-helpers/install-check-fixtures.ts'
import { flat } from './test-helpers/markdown.ts'
import { listed, sweepOver } from './test-helpers/old-life.ts'
import { makeMultiPersonaConfig, refusedPersona, makePersona } from './test-helpers/persona-config.ts'
import {
  makeNoticeAlertsRig,
  makeNotifierHarness,
  readStartupEntries,
  teardownNoticeEntry,
  teardownNoticeLine,
  type NotifierHarness,
  type StartupEntry,
} from './test-helpers/persona-notifier.ts'
import {
  killFailureLines,
  killFailureNotRaisedLine,
  killFailureStoppedEntry,
  killFailureStoppedEntryLine,
  launchThroughSequence,
  makeRecoveryHarness,
  ordinaryAlertContent,
  personaOf,
  scriptLiveRowElsewhere,
  survivorAlertContent,
  type RecoveryHarness,
} from './test-helpers/recovery-harness.ts'
import { UPGRADE_FORMS } from './test-helpers/upgrade-forms.ts'
import { reportRefusedPersonas } from '../src/persona-start.ts'
import { PERSONA_AGENT_REFUSED, personaAgentRefusedLogLine } from '../src/persona-diagnostics.ts'

/** The module under test, by absolute path, for the child to import. */
const STARTUP_ERRORS_SRC = resolve(import.meta.dir, '..', 'src', 'startup-errors.ts')

/** The log file's name inside its directory. */
const LOG_NAME = 'startup-errors.log'


test('process startup records each refusal once through the real writer and the normal log sink', () => {
  const missing: Record<string, unknown> = { ...makePersona({ name: 'missing' }, root) }
  delete missing.agent
  const input = { personas: [
    makePersona({ name: 'supported' }, root),
    missing,
    { ...makePersona({ name: 'unsupported' }, root), agent: LEAK_SENTINEL },
  ] }
  const config = parsePersonaConfigBytes(Buffer.from(JSON.stringify(input)), join(stateDir, 'config.json'), stateDir, { home })
  const messages = config.personas.filter(isRefusedPersona).map(p => p.refusal.message)
  // A later process start repeats reporting once, in its own log directory.
  for (const start of ['first', 'second']) {
    const directory = join(logDir, start)
    mkdirSync(directory, { recursive: true })
    const normalLog = join(directory, 'server.log')
    const writes: Array<[string, string]> = []
    const realWriter = recorderInto(directory)
    reportRefusedPersonas(config.personas, line => appendFileSync(normalLog, line + '\n'), (kind, message) => {
      writes.push([kind, message])
      realWriter(kind, message)
    })
    expect(writes).toEqual(messages.map(message => [PERSONA_AGENT_REFUSED, message]))
    expect(readFileSync(normalLog, 'utf8').trimEnd().split('\n')).toEqual(messages.map(personaAgentRefusedLogLine))
    const entries = readStartupEntries(directory)
    expect(entries.map(e => e.classLabel)).toEqual(messages.map(() => PERSONA_AGENT_REFUSED))
    for (const [i, message] of messages.entries()) expect(entries[i]!.text).toContain(message)
    assertNoLeak({ config, writes, entries, normalLog: writtenFile(normalLog), startupLog: writtenFile(join(directory, LOG_NAME)) })
  }
})

/** An entry message spread over lines, as a failure line followed by an alert is. */
const MESSAGE = 'first line\nsecond line\r\nthird line\rfourth line'

/** `MESSAGE` as the entry carries it: one line. */
const FLAT_MESSAGE = 'first line second line third line fourth line'

let root: string
let home: string
let stateDir: string
let logDir: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'startup-errors-test-'))
  home = join(root, 'home')
  stateDir = join(root, 'state')
  logDir = join(root, 'log')
  mkdirSync(home)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** Run `recordStartupError(CLI_TEARDOWN_FAILED_LABEL, MESSAGE, undefined, options)` in a child; its fd 2 and stdout. */
function record(options: StartupErrorOptions): { stderr: string; stdout: string } {
  const res = runInFakeHome({
    modulePath: STARTUP_ERRORS_SRC,
    call: 'mod.recordStartupError(input.classLabel, input.message, undefined, input.options)',
    input: { classLabel: CLI_TEARDOWN_FAILED_LABEL, message: MESSAGE, options },
    home,
    stateDir,
  })
  expect(res.observedHomedir).toBe(home)
  expect(res.status).toBe(0)
  return { stderr: res.stderr, stdout: res.stdout }
}

/** The lines of `text`, empty ones dropped. */
function linesOf(text: string): string[] {
  return text.split('\n').filter((line) => line.length > 0)
}

/** Fails unless `line` is the one entry: a timestamp, the class in brackets, then the flattened message. */
function expectEntry(line: string | undefined): void {
  expect(line).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] /)
  expect(line!.slice(line!.indexOf('] ') + 2)).toBe(`[${CLI_TEARDOWN_FAILED_LABEL}] ${FLAT_MESSAGE}`)
}

/** Fails unless the case's tree holds nothing but the log directory's one file and the empty home (the child runtime's cache aside). */
function expectNoStrayWrite(): void {
  expect(readdirSync(root).sort()).toEqual(['home', 'log'])
  expect(readdirSync(logDir)).toEqual([LOG_NAME])
  expect(readdirSync(home).filter((e) => e !== '.bun')).toEqual([])
  expect(existsSync(stateDir)).toBe(false)
}

describe("recordStartupError's omitStderr option", () => {
  test('with omitStderr: one one-line entry under the given class in logDir, and nothing on fd 2', () => {
    const { stderr, stdout } = record({ logDir, omitStderr: true })
    const logged = linesOf(readFileSync(join(logDir, LOG_NAME), 'utf-8'))

    expect(stderr).toBe('')
    expect(logged).toHaveLength(1)
    expectEntry(logged[0])
    expectNoStrayWrite()
    assertNoLeak({ stderr, stdout, logged })
  })

  test.each<[string, boolean | undefined]>([
    ['omitStderr unset', undefined],
    ['omitStderr false', false],
  ])('with %s: the same one-line entry in logDir and on fd 2, as before', (_label, omitStderr) => {
    const { stderr, stdout } = record(omitStderr === undefined ? { logDir } : { logDir, omitStderr })
    const logged = linesOf(readFileSync(join(logDir, LOG_NAME), 'utf-8'))

    expect(logged).toHaveLength(1)
    expectEntry(logged[0])
    expect(linesOf(stderr)).toEqual(logged)
    expectNoStrayWrite()
    assertNoLeak({ stderr, stdout, logged })
  })

  test('with omitStderr and a logDir that cannot be made: no entry anywhere, and the one-line disk-failure warning still on fd 2', () => {
    const blocker = join(root, 'blocker')
    writeFileSync(blocker, '')
    const { stderr, stdout } = record({ logDir: join(blocker, 'log'), omitStderr: true })

    const warnings = linesOf(stderr)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(join(blocker, 'log', LOG_NAME))
    expect(warnings[0]).not.toContain(FLAT_MESSAGE)
    expect(readFileSync(blocker, 'utf-8')).toBe('')
    expect(readdirSync(root).sort()).toEqual(['blocker', 'home'])
    assertNoLeak({ stderr, stdout })
  })
})

// ===========================================================================
// one entry per class, read from the case's log directory
// ===========================================================================

/** The real `recordStartupError` into `dir`, as the server's recorder writes an entry (its fd-2 copy included). */
function recorderInto(dir: string): (classLabel: string, message: string) => void {
  return (classLabel, message) => recordStartupError(classLabel, message, undefined, { logDir: dir })
}

/** The CLI's recorder (`src/cli.ts`): the real `recordStartupError` into `dir`, with no fd-2 copy. */
function cliRecorderInto(dir: string): (classLabel: string, message: string) => void {
  return (classLabel, message) => recordStartupError(classLabel, message, undefined, { logDir: dir, omitStderr: true })
}

test('each process start reports every Refused Bot once through the real startup-errors writer, with no Slack post', () => {
  const config = makeMultiPersonaConfig([{ name: 'missing' }, { name: 'invalid' }, { name: 'healthy' }], root)
  const refused = [refusedPersona(config.personas[0]!), refusedPersona(config.personas[1]!, 'invalid')]
  const personas = [...refused, config.personas[2]!]
  const h = makeNotifierHarness(config)
  const logs: string[] = []
  try {
    // The process-start API receives only the log and the real disk writer;
    // no notifier or Web API is needed to report a refusal.
    for (const starts of [1, 2]) {
      reportRefusedPersonas(personas, line => logs.push(line), cliRecorderInto(logDir))
      expect(logs).toEqual(Array.from({ length: starts }, () => refused.map(p => personaAgentRefusedLogLine(p.refusal.message))).flat())
      expect(readStartupEntries(logDir)).toEqual(Array.from({ length: starts }, () => refused.map(p => ({ classLabel: PERSONA_AGENT_REFUSED, text: oneLine(p.refusal.message) }))).flat())
      const lines = linesOf(readFileSync(join(logDir, LOG_NAME), 'utf8'))
      expect(lines).toHaveLength(starts * refused.length)
      for (const line of lines) expect(line).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] /)
      expect(Object.values(h.allPosts()).flat()).toHaveLength(0)
    }
    assertNoLeak({ logs, file: writtenFile(join(logDir, LOG_NAME)) })
  } finally { h.cleanup() }
})

/** `text` as `recordStartupError` writes it: each line break a space. */
function oneLine(text: string): string {
  return text.replace(/\r?\n/g, ' ').replace(/\r/g, ' ')
}

/** The entries in `dir`'s `startup-errors.log`: fails unless there is exactly one, of `classLabel`. Answers its text. */
function onlyEntry(dir: string, classLabel: string): string {
  const entries = readStartupEntries(dir)
  expect(entries.map((entry) => entry.classLabel)).toEqual([classLabel])
  return entries[0]!.text
}

test.each(['1.3.12', '1.4.0'])('CSCB Bun %s: real writer persists exactly one refusal before AD construction', async bunVersion => {
  const exits: number[] = []
  let constructions = 0
  try {
    await expectRejectionToThrow(runAgentDirectorStartupGate(makePassingGateDeps({
      bunVersion,
      createClient: async () => { constructions++; return makeStubClient({ binaryVersion: CODEX_BOTS_VERSION }) },
      recordStartupError: recorderInto(logDir),
      exit: code => { exits.push(code); throw new Error(`exit(${code})`) },
    })), 'exit(1)')
    expect(constructions).toBe(0)
    expect(exits).toEqual([1])
    expect(onlyEntry(logDir, CSCB_BUN_VERSION_TOO_OLD)).toBe(cscbBunTooOldMessage(bunVersion))
    const written = readFileSync(join(logDir, LOG_NAME), 'utf8')
    expect(linesOf(written)).toHaveLength(1)
    expect(written).toMatch(/^\[\d{4}-\d{2}-\d{2}T/)
    assertNoLeak(written)
  } finally { resetClientForTests() }
})

/** Fails unless `text` holds every one of `named` and none of `absent`. */
function expectNames(text: string, named: readonly string[], absent: readonly string[] = []): void {
  for (const part of named) expect(text).toContain(part)
  for (const part of absent) expect(text).not.toContain(part)
}

/** Fails if `text` carries an instruction to upgrade agent-director or an upgrade or install command. */
function expectNoUpgradeForm(text: string): void {
  for (const [, pattern] of UPGRADE_FORMS) expect(flat(text)).not.toMatch(pattern)
}

// ---------------------------------------------------------------------------
// The two version classes, from the startup gate and from a runtime re-check
// (design A3)
// ---------------------------------------------------------------------------

describe('(hatch A3): ad-below-phase1-floor and ad-system-install-too-old, from the startup gate and from a runtime re-check', () => {
  const rechecks: AdVersionRecheck[] = []

  afterEach(() => {
    for (const recheck of rechecks.splice(0)) recheck.dispose()
    resetClientForTests()
  })

  /** A binary path of the case's own, so an entry shows the path it was given is passed through. */
  const binaryPath = (): string => join(root, 'bin', 'agent-director')

  /** The startup gate (`runAgentDirectorStartupGate`) over `createClient`, its record the real recorder into `logDir`: one exit, non-zero. */
  async function startupGate(createClient: ReturnType<typeof makeStubCreateClient>): Promise<void> {
    const exits: number[] = []
    const exit = (code: number): never => {
      exits.push(code)
      throw new Error(`exit(${code})`)
    }
    await expectRejectionToThrow(runAgentDirectorStartupGate(makePassingGateDeps({ createClient, recordStartupError: recorderInto(logDir), exit })))
    expect(exits).toHaveLength(1)
    expect(exits[0]).not.toBe(0)
  }

  /** One runtime re-check (`createAdVersionRecheck`) on a fake clock, the resolve answering `outcome`, its record the real recorder into `logDir`: one stop. */
  async function runtimeRecheck(outcome: StubResolveSystemBinaryOutcome): Promise<void> {
    const clock = createFakeClock()
    const stops: number[] = []
    const logs: string[] = []
    const recheck = createAdVersionRecheck({
      resolveSystemBinary: makeStubResolveSystemBinary({ outcomes: [outcome] }),
      baselineVersion: CODEX_BOTS_VERSION,
      recordStartupError: recorderInto(logDir),
      stop: (code) => {
        stops.push(code)
      },
      log: (line) => {
        logs.push(line)
      },
      clock,
    })
    rechecks.push(recheck)
    recheck.start()
    await clock.advance(AD_VERSION_RECHECK_INTERVAL_MS)
    expect(stops).toEqual([AD_VERSION_RECHECK_STOP_EXIT_CODE])
    expect(logs).toEqual([])
    await clock.advance(AD_VERSION_RECHECK_INTERVAL_MS * 2)
    expect(stops).toEqual([AD_VERSION_RECHECK_STOP_EXIT_CODE])
    expect(clock.pendingCount()).toBe(0)
  }

  test.each(['startup', 'runtime'] as const)('Agent Delivery %s refusal: real writer persists exactly one builder-derived, token-free entry of the new class', async site => {
    const path = binaryPath()
    if (site === 'startup') {
      await startupGate(makeStubCreateClient({ client: makeStubClient({ binaryVersion: PRE_AGENT_DELIVERY_AD_VERSION, binaryPath: path }) }))
    } else { await runtimeRecheck({ version: PRE_AGENT_DELIVERY_AD_VERSION, path }) }
    const message = buildBelowAgentDeliveryFloorMessage({ foundVersion: PRE_AGENT_DELIVERY_AD_VERSION, binaryPath: path }, site === 'runtime' ? FOUND_BY_RUNTIME_RECHECK : undefined)
    const entry = onlyEntry(logDir, AD_BELOW_AGENT_DELIVERY_FLOOR)
    expect(entry).toBe(oneLine(message))
    expect(entry).toContain(`agent-director ${INSTALL_PAIR_AD_VERSION} install together`)
    expect(entry).not.toContain(`agent-director ${AGENT_DELIVERY_FLOOR_VERSION} install together`)
    expect(entry).toContain(AGENT_DELIVERY_REQUIRED_PHRASE)
    expect(message).toContain(AGENT_DELIVERY_INSTALL_INSTRUCTION)
    expectNoUpgradeForm(withoutAgentDeliveryRunbookSpan(message))
    const written = readFileSync(join(logDir, LOG_NAME), 'utf-8').trim().split('\n')
    expect(written).toHaveLength(1)
    expect(written[0]).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] /)
    assertNoLeak(writtenFile(join(logDir, LOG_NAME)))
  })

  test.each(['startup', 'runtime'] as const)('Codex Bots %s refusal: real writer persists exactly one builder-derived, token-free entry of the new class', async site => {
    const path = binaryPath()
    if (site === 'startup') {
      await startupGate(makeStubCreateClient({ client: makeStubClient({ binaryVersion: PRE_CODEX_BOTS_AD_VERSION, binaryPath: path }) }))
    } else { await runtimeRecheck({ version: PRE_CODEX_BOTS_AD_VERSION, path }) }
    const message = buildBelowCodexBotsFloorMessage({ foundVersion: PRE_CODEX_BOTS_AD_VERSION, binaryPath: path }, site === 'runtime' ? FOUND_BY_RUNTIME_RECHECK : undefined)
    expect(onlyEntry(logDir, AD_BELOW_CODEX_BOTS_FLOOR)).toBe(oneLine(message))
    expect(message).toContain(CODEX_BOTS_REQUIRED_PHRASE)
    expect(message).toContain(CODEX_BOTS_UPGRADE_INSTRUCTION)
    expectNoUpgradeForm(message.replace(CODEX_BOTS_UPGRADE_INSTRUCTION, ''))
    const written = readFileSync(join(logDir, LOG_NAME), 'utf-8').trim().split('\n')
    expect(written).toHaveLength(1)
    expect(written[0]).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] /)
    assertNoLeak(writtenFile(join(logDir, LOG_NAME)))
  })

  test.each([CODEX_BOTS_VERSION, CODEX_BOTS_LATER_PATCH])('%s: startup and runtime passing controls persist no entry and neither exit nor stop', async version => {
    const exits: number[] = [], stops: number[] = []
    await runAgentDirectorStartupGate(makePassingGateDeps({
      createClient: makeStubCreateClient({ client: makeStubClient({ binaryVersion: version }) }),
      recordStartupError: recorderInto(logDir), exit: code => { exits.push(code); throw new Error('unexpected-exit') },
    }))
    const clock = createFakeClock()
    const recheck = createAdVersionRecheck({
      resolveSystemBinary: makeStubResolveSystemBinary({ version }), baselineVersion: CODEX_BOTS_VERSION,
      recordStartupError: recorderInto(logDir), stop: code => { stops.push(code) }, log: () => {}, clock,
    })
    rechecks.push(recheck)
    recheck.start()
    await clock.advance(AD_VERSION_RECHECK_INTERVAL_MS)
    expect(readStartupEntries(logDir)).toEqual([])
    expect([exits, stops]).toEqual([[], []])
    assertNoLeak({ exits, stops, entries: readStartupEntries(logDir) })
  })

  test('below the floor, at the startup gate: one entry naming the version found, the floor, the binary path, that the startup check found it, and the switch-over runbook sentence with its section', async () => {
    const path = binaryPath()

    await startupGate(makeStubCreateClient({ client: makeStubClient({ binaryVersion: DEV_PLACEHOLDER_VERSION, binaryPath: path }) }))

    const text = onlyEntry(logDir, AD_BELOW_PHASE1_FLOOR)
    expectNames(text, [DEV_PLACEHOLDER_VERSION, PHASE1_FLOOR_VERSION, path, PHASE1_SWITCH_OVER_INSTRUCTION, PHASE1_RUNBOOK_SECTION_TITLE], [RUNTIME_RECHECK_PHRASE, DEBUG_SKILL_PATH])
    expectNoUpgradeForm(text)
    assertNoLeak(writtenFile(join(logDir, LOG_NAME)))
  })

  test('below the floor, at a runtime re-check: one entry naming the version found, the floor, the binary path, the runtime phrase, that this release requires Phase 1 and the debug skill; neither the runbook nor the install skill', async () => {
    const path = binaryPath()

    await runtimeRecheck({ version: DEV_PLACEHOLDER_VERSION, path })

    const text = onlyEntry(logDir, AD_BELOW_PHASE1_FLOOR)
    expectNames(text, [DEV_PLACEHOLDER_VERSION, PHASE1_FLOOR_VERSION, path, PHASE1_REQUIRED_PHRASE])
    expectRuntimeEntryPointsToDebugSkill(text)
    assertNoLeak(writtenFile(join(logDir, LOG_NAME)))
  })

  test("the client's too-old refusal, at the startup gate: one entry naming the version found, the client's minimum, the floor, the binary path and the runbook section, ending with the install-skill block", async () => {
    const path = binaryPath()

    await startupGate(makeStubCreateClient({ error: errSystemInstallTooOld(STALE_VERSION, CLIENT_MIN_VERSION, path) }))

    const text = onlyEntry(logDir, AD_SYSTEM_INSTALL_TOO_OLD)
    expectNames(text, [STALE_VERSION, CLIENT_MIN_VERSION, PHASE1_FLOOR_VERSION, path, PHASE1_RUNBOOK_SECTION_TITLE], [RUNTIME_RECHECK_PHRASE, DEBUG_SKILL_PATH])
    expect(text.endsWith(oneLine(renderInstallSkillInstructions()))).toBe(true)
    expectNoUpgradeForm(text)
    assertNoLeak(writtenFile(join(logDir, LOG_NAME)))
  })

  test("the client's too-old refusal, at a runtime re-check: one entry naming the version found, the client's minimum, the floor, the binary path, the runtime phrase and the debug skill; neither the runbook nor the install skill", async () => {
    const path = binaryPath()

    await runtimeRecheck({ throws: errSystemInstallTooOld(STALE_VERSION, CLIENT_MIN_VERSION, path) })

    const text = onlyEntry(logDir, AD_SYSTEM_INSTALL_TOO_OLD)
    expectNames(text, [STALE_VERSION, CLIENT_MIN_VERSION, PHASE1_FLOOR_VERSION, path])
    expectRuntimeEntryPointsToDebugSkill(text)
    assertNoLeak(writtenFile(join(logDir, LOG_NAME)))
  })
})

// ---------------------------------------------------------------------------
// The kill-failure classes, the teardown notice and the unclassified-error
// alert, on their log-only routes (
// the and design notes)
// ---------------------------------------------------------------------------

/**
 * The server's notice composition, as `main()` builds it: the real persona
 * notifier over one Slack stub per persona (its teardown window's recorder
 * the real `recordStartupError` into `logDir`), and the shared notice rig
 * over it (`makeNoticeAlertsRig`: the notice episodes, the kill-failure
 * alerts and the unclassified-error episodes, their log-only routes the real
 * recorder into `logDir`, at the alert threshold in effect). Every timer
 * runs on the harness's one fake clock (`h.clock`).
 */
interface NoticeRig {
  readonly h: NotifierHarness
  readonly lines: string[]
  readonly alerts: KillFailureAlerts
  readonly unclassified: UnclassifiedErrorEpisodes
  /** The first persona, the one each case raises for. */
  readonly persona: Persona
  /** Drop the first persona from the applied configuration (a reload that removed it). */
  remove(): void
}

describe('persona-kill-failed, persona-kill-survivor, persona-teardown-notice and persona-unclassified-error on their log-only routes', () => {
  let rig: NoticeRig | undefined

  afterEach(async () => {
    const done = rig
    rig = undefined
    if (done === undefined) return
    try {
      // Nothing reached Slack: no post through any persona's stub, once every pending hand-off ran.
      await done.h.clock.flush()
      expect(done.h.allPosts()).toEqual(Object.fromEntries([...done.h.stubs.keys()].map((key) => [key, []])))
      expect(done.h.clock.pendingCount()).toBe(0)
      assertNoLeak({ lines: done.lines, logs: done.h.logs, entries: readStartupEntries(logDir), file: writtenFile(join(logDir, LOG_NAME)) })
    } finally {
      done.h.cleanup()
    }
  })

  function buildRig(): NoticeRig {
    const config = makeMultiPersonaConfig([{ name: 'Ops Bot' }, { name: 'dev' }], root)
    const h = makeNotifierHarness(config, { leakMarker: LEAK_SENTINEL, recordStartupError: recorderInto(logDir) })
    const { lines, alerts, unclassified } = makeNoticeAlertsRig(h, { logDir, alertThresholdMs: adAlertThresholdMsInEffect })
    const persona = h.personas[0]!
    rig = {
      h,
      lines,
      alerts,
      unclassified,
      persona,
      remove: () => {
        h.personas.splice(h.personas.indexOf(persona), 1)
      },
    }
    return rig
  }

  /** A survivor-naming `ErrTmuxKillFailed` whose description carries the sentinel (in its session name). */
  const survivorNaming = (label: string): Error => errTmuxKillFailed(sentinelInMessage(label), 'pane-process-survived')

  /** The raw description an `ErrTmuxKillFailed` carries. */
  function descriptionOf(err: Error): string {
    const description = killFailedDescriptionOf(err)
    if (description === undefined) throw new Error('no ErrTmuxKillFailed description')
    return description
  }

  test('persona-kill-failed (the not-configured route): the ordinary version for a persona no longer in the applied configuration is one entry naming the persona, the context and the alert text; one written line', () => {
    const r = buildRig()
    const err = errTmuxKillFailed(sentinelInMessage('not-configured'))
    r.remove()

    expect(r.alerts.raise({ key: r.persona.key, decision: { kind: KILL_RETRY_ALERT_ORDINARY, lastKillFailedDescription: descriptionOf(err) }, latched: false, context: KILL_FAILURE_CONTEXT_RECOVERY })).toBe('logged')

    const content: KillFailureAlertContent = {
      version: KILL_FAILURE_VERSION_ORDINARY,
      session: personaTmuxSessionName(r.persona.key),
      instanceId: personaInstanceId(r.persona.key),
      quotes: { lastKillFailedDescription: descriptionOf(err) },
    }
    const text = onlyEntry(logDir, PERSONA_KILL_FAILED_LABEL)
    expect(text).toBe(killFailureAlertEntryText(`persona=${r.persona.key}`, KILL_FAILURE_CONTEXT_RECOVERY, killFailureAlertText(content, KILL_FAILURE_CLOSING_LOG_ONLY, false)))
    expect(r.lines.filter((line) => line.includes(`(${PERSONA_KILL_FAILED_LABEL})`))).toHaveLength(1)
  })

  // Rows: the version raised during P's teardown, the decision, its content for P, and the entry's class.
  test.each<[string, (description: string) => KillRetryAlert, (key: string, description: string) => KillFailureAlertContent, string]>([
    [
      'persona-kill-survivor: the survivor version',
      (description) => ({ kind: KILL_RETRY_ALERT_SURVIVOR, survivorDescription: description }),
      (key, description) => ({ version: KILL_FAILURE_VERSION_SURVIVOR, session: personaTmuxSessionName(key), survivorDescription: description }),
      PERSONA_KILL_SURVIVOR_LABEL,
    ],
    [
      'persona-teardown-notice: the ordinary version',
      (description) => ({ kind: KILL_RETRY_ALERT_ORDINARY, lastKillFailedDescription: description }),
      (key, description) => ({ version: KILL_FAILURE_VERSION_ORDINARY, session: personaTmuxSessionName(key), instanceId: personaInstanceId(key), quotes: { lastKillFailedDescription: description } }),
      PERSONA_TEARDOWN_NOTICE_LABEL,
    ],
  ])('%s raised during the persona\'s teardown (the persona-teardown route, E25) is one entry of its class naming the persona, "raised during its teardown" and the alert text, and one window line', async (_label, decision, contentOf, classLabel) => {
    const r = buildRig()
    const description = descriptionOf(survivorNaming('teardown-route'))

    await r.h.duringTeardown(r.persona, () => {
      expect(r.alerts.raise({ key: r.persona.key, decision: decision(description), latched: false, context: KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN })).toBe('logged')
    })

    const text = killFailureAlertText(contentOf(r.persona.key, description), KILL_FAILURE_CLOSING_LOG_ONLY, false)
    expect(readStartupEntries(logDir)).toEqual([teardownNoticeEntry(r.persona, text, PERSONA_TEARDOWN_NOTICE_RAISED, classLabel)])
    expect(r.h.logs.filter((line) => line === teardownNoticeLine(r.persona, text, PERSONA_TEARDOWN_NOTICE_RAISED, classLabel))).toHaveLength(1)
  })

  test('persona-unclassified-error: the alert of an episode past its threshold, for a persona no longer in the applied configuration, is one entry naming the persona key and the alert text', async () => {
    const r = buildRig()
    const first = errInternal(sentinelInMessage('unclassified-first'))
    const err = errInternal(sentinelInMessage('unclassified-alert'))

    expect(r.unclassified.report(r.persona.key, first)).toBe('begun')
    await r.h.clock.advance(adAlertThresholdMsInEffect() + 1)
    r.remove()
    expect(r.unclassified.report(r.persona.key, err)).toBe('alerted')

    const text = onlyEntry(logDir, PERSONA_UNCLASSIFIED_ERROR_LABEL)
    expectNames(text, [r.persona.key])
    expect(text.endsWith(unclassifiedErrorAlertText(classifyAdError(err), { escapeForSlack: false }))).toBe(true)
    expect(r.lines.filter((line) => line.includes(`(${PERSONA_UNCLASSIFIED_ERROR_LABEL})`))).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// The CLI teardown's classes, and its route of the kill classes with the
// command as context (the design note)
// ---------------------------------------------------------------------------

describe('cli-teardown-failed, clean-restart-not-restarted and the CLI route of the kill classes, through the CLI\'s recorder', () => {
  const PERSONA: CliTeardownPersona = { name: 'Ops Bot', key: 'ops_bot' }
  const OTHER: CliTeardownPersona = { name: 'dev', key: 'dev' }

  /** One persona's report under `command`, recorded as the CLI records it (`src/cli.ts`). */
  function recordReport(command: typeof CLI_COMMAND_STOP_BOTS | typeof CLI_COMMAND_CLEAN_RESTART, persona: CliTeardownPersona, outcome: Parameters<typeof personaTeardownReportOf>[2]): void {
    const { entry } = personaTeardownReportOf(command, persona, outcome)
    if (entry === undefined) throw new Error('the report has no startup-errors entry')
    cliRecorderInto(logDir)(entry.classLabel, entry.message)
  }

  /** A persona and its session, as the CLI's lines name them. */
  const named = (persona: CliTeardownPersona): string[] => [renderPersonaRef(persona.name, persona.key), personaTmuxSessionName(persona.key)]

  /** The kill-failure alert text on the CLI teardown's route for `content`. */
  const cliAlert = (persona: CliTeardownPersona, command: string, content: KillFailureAlertContent): string =>
    killFailureAlertEntryText(`persona ${renderPersonaRef(persona.name, persona.key)}`, killFailureCliTeardownEntryContext(command), killFailureAlertText(content, KILL_FAILURE_CLOSING_CLI_TEARDOWN, false))

  test.each([CLI_COMMAND_STOP_BOTS, CLI_COMMAND_CLEAN_RESTART] as const)('cli-teardown-failed (%s): a pause that failed is one entry naming the command, the persona, its session, the class and the redacted description', (command) => {
    const err = errInternal(sentinelInMessage('cli-pause'))
    const report = teardownErrorReportOf(err)

    recordReport(command, PERSONA, teardownFailed(TEARDOWN_STEP_PAUSE, report))

    const text = onlyEntry(logDir, CLI_TEARDOWN_FAILED_LABEL)
    expectNames(text, [command, ...named(PERSONA), report.errorClass, report.description])
    assertNoLeak({ text, file: writtenFile(join(logDir, LOG_NAME)) })
  })

  test('clean-restart-not-restarted: one entry naming each failed persona with its session and class, and the closing sentence', () => {
    const failures = [
      { persona: PERSONA, errorClass: classifyAdError(errInternal()).errorClass },
      { persona: OTHER, errorClass: classifyAdError(errTmuxUnresponsive('pause')).errorClass },
    ]

    cliRecorderInto(logDir)(CLEAN_RESTART_NOT_RESTARTED_LABEL, cleanRestartNotRestartedAlert(failures))

    const text = onlyEntry(logDir, CLEAN_RESTART_NOT_RESTARTED_LABEL)
    expectNames(text, [CLI_COMMAND_CLEAN_RESTART, ...named(PERSONA), ...named(OTHER), ...failures.map((f) => f.errorClass), CLEAN_RESTART_NOT_STARTED_SENTENCE])
    expect(text.endsWith(CLEAN_RESTART_NOT_STARTED_SENTENCE)).toBe(true)
  })

  test.each([CLI_COMMAND_STOP_BOTS, CLI_COMMAND_CLEAN_RESTART] as const)('persona-kill-failed on the CLI route (%s): a kill that failed after its tries is one entry naming the persona, the context with the command, and the ordinary alert text', (command) => {
    const err = errTmuxKillFailed(sentinelInMessage('cli-kill'))
    const retried: KillRetryResult = {
      outcome: killOutcomeOf({ thrown: err }),
      end: KILL_RETRY_END_EXHAUSTED,
      tries: KILL_RETRY_TRIES,
      reads: KILL_RETRY_TRIES - 1,
      alert: { kind: KILL_RETRY_ALERT_ORDINARY, lastKillFailedDescription: killFailedDescriptionOf(err)! },
    }

    recordReport(command, PERSONA, teardownKillOutcomeOf(retried))

    const text = onlyEntry(logDir, PERSONA_KILL_FAILED_LABEL)
    const content: KillFailureAlertContent = {
      version: KILL_FAILURE_VERSION_ORDINARY,
      session: personaTmuxSessionName(PERSONA.key),
      instanceId: personaInstanceId(PERSONA.key),
      quotes: { lastKillFailedDescription: killFailedDescriptionOf(err)! },
    }
    expect(text.endsWith(cliAlert(PERSONA, command, content))).toBe(true)
    expectNames(text, [renderKillFailureAlertEntryContext(killFailureCliTeardownEntryContext(command)), ...named(PERSONA)])
    assertNoLeak({ text, file: writtenFile(join(logDir, LOG_NAME)) })
  })

  test.each([CLI_COMMAND_STOP_BOTS, CLI_COMMAND_CLEAN_RESTART] as const)('persona-kill-survivor on the CLI route (%s): a kill that succeeded after a survivor-naming failure is one entry naming the persona, the context with the command, and the survivor alert text', (command) => {
    const survivor = errTmuxKillFailed(sentinelInMessage('cli-survivor'), 'pane-process-survived')
    const outcome = killOutcomeOf({ result: { kill_sent: true } })
    expect(outcome.kind).toBe(KILL_OUTCOME_KILLED)
    const retried: KillRetryResult = {
      outcome,
      end: KILL_RETRY_END_SETTLED,
      tries: 2,
      reads: 1,
      alert: { kind: KILL_RETRY_ALERT_SURVIVOR, survivorDescription: killFailedDescriptionOf(survivor)! },
    }

    recordReport(command, PERSONA, teardownKillOutcomeOf(retried))

    const content: KillFailureAlertContent = { version: KILL_FAILURE_VERSION_SURVIVOR, session: personaTmuxSessionName(PERSONA.key), survivorDescription: killFailedDescriptionOf(survivor)! }
    expect(onlyEntry(logDir, PERSONA_KILL_SURVIVOR_LABEL)).toBe(cliAlert(PERSONA, command, content))
    assertNoLeak(writtenFile(join(logDir, LOG_NAME)))
  })
})

// ---------------------------------------------------------------------------
// retired-keys-unreadable
// ---------------------------------------------------------------------------

describe('retired-keys-unreadable', () => {
  test('a record that cannot be read at start (a directory at its path) is one entry naming the file and the remedy', () => {
    mkdirSync(stateDir)
    const path = retiredKeysPath(stateDir)
    mkdirSync(path)
    const logs: string[] = []

    const outcome = readRetiredKeysAtStart(stateDir, { log: (line) => logs.push(line), recordStartupError: recorderInto(logDir) })

    assertNoLeak({ outcome, logs, file: writtenFile(join(logDir, LOG_NAME)) })
    expect(outcome).toEqual({ kind: 'refused', path })
    expect(onlyEntry(logDir, RETIRED_KEYS_UNREADABLE_LABEL)).toBe(retiredKeysUnreadableMessage(path, configReadFailurePredicate('EISDIR')))
    expect(logs).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The recovery harness's classes: the start sweep's orphan-cleanup (
// the design note) and the start pass's spawn-failed (the design note)
// ---------------------------------------------------------------------------

describe('orphan-cleanup from the start sweep, and spawn-failed from a start-pass launch', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
  })

  test('orphan-cleanup: a start-sweep kill of a persona\'s old row that failed through its tries is one entry naming the row, its persona, its outcome and the ordinary alert text (start sweep); no delete', async () => {
    const h = (harness = makeRecoveryHarness())
    const b = h.keys[1]!
    const err = errTmuxKillFailed(sentinelInMessage('orphan-cleanup'))
    h.script({ killError: err })
    const row = listed(h, b, { instance_id: `${personaInstanceId(b)}_old` })

    await sweepOver(h, [row])

    const text = onlyEntry(h.stateDir, ORPHAN_CLEANUP_LABEL)
    const outcome = killOutcomeOf({ thrown: err })
    expect(
      text.startsWith(
        startSweepKillFailedEntry({
          instanceId: row.instance_id,
          persona: renderPersonaRef(personaOf(h, b).name, b),
          state: row.state,
          session: row.tmux_session_name,
          outcome: describeKillOutcome(outcome),
          stoppedAtShutdown: false,
        }),
      ),
    ).toBe(true)
    const content: KillFailureAlertContent = {
      version: KILL_FAILURE_VERSION_ORDINARY,
      session: row.tmux_session_name,
      instanceId: row.instance_id,
      quotes: { lastKillFailedDescription: killFailedDescriptionOf(err)! },
    }
    expect(text.endsWith(killFailureAlertEntryText(`instanceId=${row.instance_id}`, KILL_FAILURE_CONTEXT_START_SWEEP, killFailureAlertText(content, KILL_FAILURE_CLOSING_LOG_ONLY, false)))).toBe(true)
    expect(h.stub.calls.deleteCalls).toEqual([])
    expect([h.episodeNotices, h.notices]).toEqual([[], []])
  })

  test('spawn-failed: a start-pass launch whose spawn failed to create its session is one entry naming the persona and the described failure', async () => {
    const h = (harness = makeRecoveryHarness())
    const p = h.keys[0]!
    const err = errTmuxSessionCreate('spawn')
    h.script({ spawnError: err })

    await h.launch(p)

    const text = onlyEntry(h.stateDir, STARTUP_ERROR_SPAWN_FAILED)
    expectNames(text, [renderPersonaRef(personaOf(h, p).name, p), describeAgentDirectorFailure(err)])
  })
})

// ===========================================================================
// a launch or recovery attempt's
// kill whose tries stop rule stopped between tries
//
// P's launch meets its own row read live in another directory and starts P's
// live-row sequence (`scriptLiveRowElsewhere`, `launchThroughSequence`), whose
// step-1 kill answers the scripted error at its first try; the stop comes as
// that try returns. Every expected line and entry is built by the harness's
// builders over `src/`'s (`killFailureStoppedRetryText`).
// ===========================================================================

describe('a stopped kill retry posts nothing and raises neither version', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
  })

  /** A survivor-naming `ErrTmuxKillFailed` whose description carries the sentinel. */
  const survivorFailure = (): Error => errTmuxKillFailed(sentinelInMessage('stopped-survivor'), 'pane-process-survived')

  /** Run `stop` as P's first kill try returns. */
  function stopAtFirstKill(h: RecoveryHarness, stop: () => void): void {
    const kill = h.stub.client.kill.bind(h.stub.client)
    h.stub.client.kill = async (params) => {
      try {
        return await kill(params)
      } finally {
        stop()
      }
    }
  }

  /** Every closing sentence of both versions of the kill-failure alert. */
  const CLOSINGS: readonly KillFailureClosing[] = [
    KILL_FAILURE_CLOSING_DESTINATION,
    KILL_FAILURE_CLOSING_DESTINATION_LATCHED,
    KILL_FAILURE_CLOSING_CLI_TEARDOWN,
    KILL_FAILURE_CLOSING_LOG_ONLY,
  ]

  /** Fails if `text` carries either version's alert text for P (its body or any closing sentence), quoting `err` when it carries a description. */
  function expectNoAlertText(text: string, p: string, err: Error): void {
    const described = killFailedDescriptionOf(err) !== undefined
    const contents: KillFailureAlertContent[] = described ? [ordinaryAlertContent(p, { last: err }), survivorAlertContent(p, err)] : [ordinaryAlertContent(p)]
    for (const content of contents) {
      for (const closing of CLOSINGS) {
        expect(text).not.toContain(killFailureAlertText(content, closing, false))
        expect(text).not.toContain(killFailureClosingSentence(content.version, closing))
      }
    }
  }

  /** No post, no alert episode and no persona-kill-survivor or persona-teardown-notice entry: nothing reached Slack. */
  function expectNothingPosted(h: RecoveryHarness, p: string): void {
    expect([h.episodeNotices, h.notices, h.outageNotices]).toEqual([[], [], []])
    for (const key of h.keys) expect(h.slack(key).callLog).toEqual([])
    expect(h.killFailureOpen(p)).toBe(false)
  }

  test.each<[string, () => Error, (err: Error) => { last?: Error }]>([
    ['a survivor-naming ErrTmuxKillFailed: the entry quotes it', survivorFailure, (err) => ({ last: err })],
    ['ErrTmuxUnresponsive, with no survivor-naming failure (a `none` decision): the entry names no description', () => errTmuxUnresponsive('kill'), () => ({})],
  ])(
    'P removed from the applied configuration as its first try returned %s; no further kill, one stop line, and one persona-kill-failed entry holding that line\'s content, with no alert text; never persona-teardown-notice',
    async (_label, make, quoted) => {
      const h = (harness = makeRecoveryHarness())
      const p = h.keys[0]!
      const err = make()
      scriptLiveRowElsewhere(h, p, { killError: err })
      stopAtFirstKill(h, () => h.remove(p))

      expect(await launchThroughSequence(h, p)).toMatchObject({ kind: LIVE_ROW_OUTCOME_STOPPED })

      expect(h.stub.calls.killCalls).toHaveLength(1)
      const entries: StartupEntry[] = readStartupEntries(h.stateDir)
      expect(entries).toEqual([{ classLabel: PERSONA_KILL_FAILED_LABEL, text: killFailureStoppedEntry(p, PERSONA_KILL_STOP_CAUSE_NOT_UP, quoted(err)) }])
      expectNoAlertText(entries[0]!.text, p, err)
      expect(killFailureLines(h, p)).toEqual([killFailureNotRaisedLine(p, PERSONA_KILL_STOP_CAUSE_NOT_UP, quoted(err)), killFailureStoppedEntryLine(p)])
      expectNothingPosted(h, p)
    },
  )

  test.each<[string, (h: RecoveryHarness, p: string) => void, string]>([
    ['its teardown', (h, p) => h.teardown(p), liveRowStopCauseText(LIVE_ROW_STOP_TEARDOWN)],
    ['its stopping being up', (h, p) => h.setUp(p, false), PERSONA_KILL_STOP_CAUSE_NOT_UP],
    ['a server shutdown', (h) => h.shutdown(), liveRowStopCauseText(LIVE_ROW_STOP_SHUTDOWN)],
  ])(
    'configured P\'s tries stopped by %s as a survivor-naming ErrTmuxKillFailed returned: one line quoting that description and naming the stop\'s cause; no startup-errors entry of any class',
    async (_label, stop, cause) => {
      const h = (harness = makeRecoveryHarness())
      const p = h.keys[0]!
      const err = survivorFailure()
      scriptLiveRowElsewhere(h, p, { killError: err })
      stopAtFirstKill(h, () => stop(h, p))

      expect(await launchThroughSequence(h, p)).toMatchObject({ kind: LIVE_ROW_OUTCOME_STOPPED })

      expect(h.stub.calls.killCalls).toHaveLength(1)
      expect(readStartupEntries(h.stateDir)).toEqual([])
      const line = killFailureNotRaisedLine(p, cause, { last: err })
      expect(killFailureLines(h, p)).toEqual([line])
      expectNothingPosted(h, p)
    },
  )
})

// ---------------------------------------------------------------------------
// The default log directory
// ---------------------------------------------------------------------------

describe('recordStartupError without a logDir writes under the server\'s state directory', () => {
  /** `recordStartupError` with no `logDir` in a child with the fake home, SLACK_STATE_DIR unset, and `env` more. */
  function recordWithoutLogDir(opts: { env?: Record<string, string> }): void {
    const res = runInFakeHome({
      modulePath: STARTUP_ERRORS_SRC,
      call: 'mod.recordStartupError(input.classLabel, input.message, undefined, input.options)',
      input: { classLabel: CLI_TEARDOWN_FAILED_LABEL, message: MESSAGE, options: { omitStderr: true } },
      home,
      ...opts,
    })
    expect(res.observedHomedir).toBe(home)
    expect(res.status).toBe(0)
  }

  test('SLACK_STATE_DIR unset: <home>/.config/claude-slack-channel-bots/startup-errors.log, and nothing under ~/.claude', () => {
    recordWithoutLogDir({})

    expectEntry(linesOf(readFileSync(join(home, '.config', 'claude-slack-channel-bots', LOG_NAME), 'utf-8')).at(0))
    expect(existsSync(join(home, '.claude'))).toBe(false)
  })

  test('SLACK_STATE_DIR unset and an absolute XDG_CONFIG_HOME: <XDG_CONFIG_HOME>/claude-slack-channel-bots/startup-errors.log, and nothing under <home>/.config', () => {
    const xdg = join(root, 'xdg')

    recordWithoutLogDir({ env: { XDG_CONFIG_HOME: xdg } })

    expectEntry(linesOf(readFileSync(join(xdg, 'claude-slack-channel-bots', LOG_NAME), 'utf-8')).at(0))
    expect(existsSync(join(home, '.config'))).toBe(false)
  })
})
