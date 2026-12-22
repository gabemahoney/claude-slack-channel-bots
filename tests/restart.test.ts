import { cscbServerLabelValue } from '../src/persona-identity.ts'
import { _resetCscbServerLabelValue, setCscbServerLabelValue } from '../src/session-manager.ts'
import { isSupportedPersona, type Persona, type PersonaConfig } from '../src/config.ts'
import { setDeliveryPersonaLookup, inspectPersonaUpgrade, setSystemPromptPreparer, restartCapReachedNoticeText, setPersonaEligibilityQuery, _resetConfigDirFs, _resetConfiguredPersonaQuery, _resetFindMissingMemo, _resetInFlightLaunches, _resetNotConnectedEpisodes, _resetNow, _resetSpawnHomeDir, _setConfigDirFs, _setNow, _setSpawnHomeDir, applyOwnRowStatusStep, carriedDeadEvidenceOf, checkLaunchConfigDir, DEAD_EVIDENCE_VOIDED_BY_ROW_NOT_INTERACTIVE, DEAD_SESSION_CAUSE_ROW_READ_FINISHED, deadEvidenceVoidedLine, ESCALATE_DEAD_EVIDENCE, ESCALATE_DEAD_VERDICTS, FIND_MISSING_MEMO_TTL_MS, forgetLaunchCalls, isLaunchInFlight, isLiveRowSequenceRunning, launchSession as launchPersonaSession, notifyRestartCapReached, PROMPT_ROW_STATES, readPersonaOwnRow, RESUME_READ_NO_ROW, resumedLaunchFailedLine, resumeEndedUnreportedLine, sequenceLaunchAtCapLine, setConfigDirUnresolvableHook, setConfiguredPersonaQuery, setConflictLatch, setSessionNotifier, spawnForPersona, uncoveredPendingRowLine, UNREPORTED_RESUME_FALLBACK_AFTER, unreportedResumeFallbackLine, type CarriedDeadEvidence, type ConfigDirUnresolvableHook, type DeadEvidenceSource, type EscalateDeadVerdict, type OwnRowReadSite } from '../src/session-manager.ts'
import { requireSupportedPersona, makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { SERVER_POST_METADATA } from './test-helpers/server-post.ts'
import { REPLY_TOOL_PREALLOWED_LABEL } from '../src/reply-reminder.ts'
import { cannedReadPaneResult } from './test-helpers/ad-results.ts'
import { useImmediateTypingLifecycle } from './test-helpers/legacy-typing.ts'
import { CLAUDE_PROFILE, CODEX_PROFILE, agentProfileFor, type SupportedAgent } from '../src/agent-profiles.ts'
import { observeRunningAgentRow, runningAgentProfileOf, _resetRunningAgents } from '../src/running-agent.ts'
import { agentSwitchFreshStartLine, agentUnreadableDeferLine, LIVE_ROW_LAUNCH_REASON_KEEPS_CONVERSATION, LIVE_ROW_LAUNCH_RESUME, LIVE_ROW_LAUNCH_REUSE, LIVE_ROW_NOT_LAUNCHED_CAPPED, LIVE_ROW_OUTCOME_LAUNCHED, LIVE_ROW_OUTCOME_NOT_LAUNCHED, LIVE_ROW_SEQUENCE_ENTRY_GET, LIVE_ROW_SEQUENCE_SITE, liveRowSequenceStartLine } from '../src/live-row-sequence.ts'
import { createLaunchPromptPreparer } from '../src/bot-system-prompt.ts'
import { botMcpUrl, botMcpUrlLabelValue } from '../src/bot-mcp-url.ts'
import { IDLE_PANE } from './test-helpers/working-row-panes.ts'
import { createDeliveryLifecycle } from '../src/delivery-lifecycle.ts'
import { _setDeliveryLifecycle, _buildIsSessionAliveAdapter, _buildKillSessionAdapter, _buildReconnectSessionAdapter, deferPendingRow, deferringPendingRowLine, LIVENESS_STATUS_SITE } from '../src/server.ts'
import { createPendingSession, getPendingSession, getSessionByPersona, registerMcpSessionId, registerSession, removePendingSession, unregisterSession } from '../src/registry.ts'
import { makeSessionServer, makeTransport } from './test-helpers/persona-routing-harness.ts'
import { ENTER_DELAY_MS, TYPED_RECONNECT_CONFIRM_MS, TYPED_RECONNECT_POLL_MS } from '../src/delivery-constants.ts'
useImmediateTypingLifecycle()
/**
 * restart.test.ts — Tests for auto-restart scheduling logic.
 *
 * SPDX-License-Identifier: MIT
 */

import type { Client, FindMissingParams, KillParams, ReadPaneParams, ResumeParams, SendKeysParams, SpawnParams, SpawnResult, StatusParams, StatusResult } from 'agent-director'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { handoffAcceptedLine } from '../src/handoff-outcome.ts'
import { markResumeIntentionallyStopped, AMBIGUOUS_RESUME_HOLD_AFTER, requestResumeConnectionRead, resumeConnectionReadFailedLine, unreportedResumeFallbackFor } from '../src/session-manager.ts'
import { LATCH_CASE_RESUME_OUTCOME_UNOBSERVED, LATCH_CASE_LAUNCH_START_NOT_RECORDED, REFUSED_OPERATION_NONE, resumeOutcomeUnobservedNoticeText } from '../src/conflict-latch.ts'
import { handleNamedRestart, NAMED_RESTART_ROUTE, HANDOFF_RESTART_RESUME_DISABLED_REASON, HANDOFF_RESTART_UNREPORTED_REASON, HANDOFF_RESTART_WRITE_FAILED_REASON, type NamedRestartDeps } from '../src/clean-restart-intent.ts'
import { RESUME_FROM_MIN_VERSION } from '../src/covered-delivery.ts'
import type { HandoffBinding } from '../src/handoff-binding.ts'
import { AD_ERROR_CLASS_UNAVAILABLE, AD_ERROR_CLASS_UNCLASSIFIED, CSCB_UNKNOWN_ERROR_NAME } from '../src/ad-error-class.ts'
import { installAdVersionRecheck, RECHECK_OUTCOME_PASS, RECHECK_OUTCOME_STOP, resetAdVersionRecheckForTests } from '../src/ad-version-gate.ts'
import {
  getClient,
  resetClientForTests,
  setClientForTests,
} from '../src/agent-director-client.ts'
import {
  _resetBackoffState,
  getFailureCount,
  forgetFailures,
  isAtCap,
  nextBackoffDelay,
  recordFailure,
  shouldNotifyCap,
} from '../src/backoff.ts'
import {
  describeKillOutcome,
  KILL_OUTCOME_KILLED,
  KILL_OUTCOME_NOT_KILLED,
  KILL_OUTCOME_ROW_FINISHED,
  KILL_OUTCOME_SESSION_GONE,
  KILL_ROW_FINISHED_MISSING,
  KILL_ROW_FINISHED_NO_ROW,
  killOutcomeOf,
  type KillOutcome,
} from '../src/checked-kill.ts'
import {
  conflictNoticeText,
  createConflictLatch,
  LATCH_CASE_LEFTOVER,
  latchRowStateRead,
  launchStartNotRecordedNoticeText,
  REFUSED_OPERATION_BRING_UP,
  REFUSED_OPERATION_PLAIN_SPAWN,
  type ConflictLatch,
  type ConflictLatchRecord,
} from '../src/conflict-latch.ts'
import { _resetHealthCheckState, _runHealthCheckTickForTest, healthCheckAtCapSkipLine, initHealthCheck } from '../src/health-check.ts'
import { createInvalidFlagsHold, INVALID_FLAGS_HOLD_LOG_PREFIX, type InvalidFlagsHold } from '../src/invalid-flags-hold.ts'
import { KILL_FAILURE_ROUTE_NOT_CONFIGURED, KILL_FAILURE_VERSION_ORDINARY, PERSONA_KILL_FAILED_LABEL } from '../src/kill-failure-alert.ts'
import {
  AGENT_DIRECTOR_PENDING_STATE,
  LIVENESS_DEAD_ROW_ENDED,
  LIVENESS_DEAD_SOURCE_INSTALL_GONE,
  LIVENESS_DEAD_ROW_MISSING,
  LIVENESS_DEAD_ROW_NO_ROW,
  LIVENESS_PENDING,
  LIVENESS_READING_DEAD,
  LIVENESS_READING_DEAD_ENDED,
  LIVENESS_READING_DEAD_INSTALL_GONE,
  LIVENESS_READING_DEAD_MISSING,
  LIVENESS_READING_DEAD_NO_ROW,
  LIVENESS_READING_LIVE,
  LIVENESS_READING_PENDING,
  LIVENESS_READING_UNKNOWN,
  pendingLivenessReading,
  type DeadLivenessReading,
  type DeadRowRead,
  type LivenessReading,
  type PendingLivenessReading,
} from '../src/liveness-reading.ts'
import {
  _resetOutageState,
  initOutageState,
  getOutageFlags,
} from '../src/outage-state.ts'
import { PROBE_PANE_READ_LINES } from '../src/pane-read.ts'
import {
  PENDING_ROW_REASON_CWD_MISMATCH
} from '../src/pending-row.ts'
import { createPersonaBringUpController, type PersonaBringUpController } from '../src/persona-bringup-controller.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import type { PersonaConnectionStatus } from '../src/persona-connections.ts'
import { PERSONA_CONFIG_DIR_UNRESOLVABLE } from '../src/persona-diagnostics.ts'
import {
  createPersonaEpisodes,
  KILL_FAILURE_END_ROW_FINISHED,
  TMUX_UNRESPONSIVE_ONSET_FLOOR_MS,
  tmuxUnresponsiveOnsetText,
} from '../src/persona-episodes.ts'
import { configDirLabelValue, personaInstanceId, renderPersonaRef } from '../src/persona-identity.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
import { createPersonaSerializer, type PersonaSerialize } from '../src/persona-serializer.ts'
import { createPersonaRelaunchGate } from '../src/persona-start.ts'
import {
  _resetRestartState,
  _setCleanExitRelaunchDelay,
  _setRestartNow,
  _setRestartTimerClock,
  cancelAllRestartTimers,
  cancelRestartTimer,
  CLEAN_EXIT_RELAUNCH_DELAY,
  cleanExitDelayStandsLine,
  cleanExitLoopGuardLine,
  cleanExitRelaunchLine,
  holdRestartActive,
  HUMAN_TRIGGER_DELAY_CEILING,
  initRestart,
  isRestartPendingOrActive,
  KILL_SESSION_NOT_KILLED_GUARD,
  killNotSucceededLine,
  killStopsServerLine,
  killVoidsVerdictLine,
  LAUNCH_RESUMED_UNREPORTED,
  pendingDeferralFailedLine,
  pendingDeferralGoneLine,
  recordLaunchResultOutsideRestartWork,
  RELAUNCH_KILL_NONE,
  RELAUNCH_NO_KILL_ROW_READ,
  RELAUNCH_NO_KILL_VERDICT_VOIDED,
  relaunchAfterKillLine,
  relaunchWithoutKillLine,
  reprobeDeadLine,
  reprobeLiveLine,
  reprobePendingLine,
  reprobeUnhandledLine,
  reprobeUnknownLine,
  RESTART_FAILURE_CAP,
  RESTART_OUTCOME_ALREADY_CONNECTED,
  RESTART_OUTCOME_CAPPED,
  RESTART_OUTCOME_COUNTED_FAILURE,
  RESTART_OUTCOME_HELD,
  RESTART_OUTCOME_IN_FLIGHT,
  RESTART_OUTCOME_LATCHED,
  RESTART_OUTCOME_LAUNCH_SKIPPED,
  RESTART_OUTCOME_LAUNCHED,
  RESTART_OUTCOME_LIVENESS_UNKNOWN,
  RESTART_OUTCOME_NOT_INITIALISED,
  RESTART_OUTCOME_NOT_UP,
  RESTART_OUTCOME_PENDING_DEFERRED,
  RESTART_OUTCOME_RECONNECT_DEFERRED,
  RESTART_OUTCOME_RECONNECTED,
  RESTART_OUTCOME_PROFILE_SKIPPED,
  RESTART_OUTCOME_REFUSED,
  RESTART_OUTCOME_SEQUENCE_WAITING,
  RESTART_OUTCOME_SHUTTING_DOWN,
  RESTART_SLOW_RECOVERY_OTHER_PENDING_PROBE,
  RESTART_SLOW_RECOVERY_OTHER_PENDING_REPROBE,
  RESTART_SLOW_RECOVERY_OTHER_VERDICT,
  restartCapReachedLine,
  restartOldLifeHeldLine,
  restartRetryCapSkippedLine,
  restartRetrySkippedLine,
  runRestartRetry,
  runRestartRetryInTurn,
  runRestartWorkInTurn,
  scheduleRestart,
  type KillSessionResult,
  type LaunchSessionResult,
  type ReconnectEscalateDead,
  type ReconnectSessionResult,
  type RestartDeps,
  type RestartPendingDeferralAnswer,
  type RestartRetryOutcome,
  type RestartSlowRecoveryObserver,
  type RestartWorkOutcome,
  type SlowRecoveryOtherReason,
} from '../src/restart.ts'
import { _buildHandleInitialized } from '../src/server.ts'
import {
  createSlowRecoveryTracker,
  SLOW_RECOVERY_POST_THRESHOLD,
  SLOW_RECOVERY_RESET_OTHER_VERDICT,
  slowRecoveryCountResetLine,
  slowRecoveryNoticePostedLine,
  slowRecoveryText,
} from '../src/slow-recovery.ts'
import {
  createUnavailableRetryController,
  holdsLatchRecheckPermit,
  latchRecheckScopeOf,
  RETRY_BLOCK_LAUNCH,
  RETRY_BLOCK_LIVE_ROW_SEQUENCE,
  runInLatchRecheck,
  UNAVAILABLE_RETRY_BASE_S,
  UNAVAILABLE_RETRY_CAUSE_COLLISION,
  UNAVAILABLE_RETRY_CAUSE_KILL_FAILED,
  UNAVAILABLE_RETRY_CAUSE_LOST_RACE,
  UNAVAILABLE_RETRY_CAUSE_PENDING_ROW,
  UNAVAILABLE_RETRY_CAUSE_READ_ERROR,
  UNAVAILABLE_RETRY_CAUSE_UNAVAILABLE,
  UNAVAILABLE_RETRY_CAUSE_UNCLASSIFIED,
  UNAVAILABLE_RETRY_CEILING_S,
  UNAVAILABLE_RETRY_MODE_FULL,
  UNAVAILABLE_RETRY_MODE_PENDING_ONLY,
  type LatchRecheckPermit,
  type LatchRecheckScope,
  type RetryBlockCause,
  type UnavailableRetryController,
} from '../src/unavailable-retry.ts'
import {
  cannedErr, cannedFindMissing,
  cannedGetResult, cannedKillResult, cannedOk,
  cannedSpawnResult, cannedStatusResult,
  errCallTimeout,
  errConfigMalformed,
  errGeneric,
  errInstanceIdCollision,
  resumeRefusal,
  errInternal,
  errInvalidFlags,
  errSpawnNotFound,
  errSpawnNotInteractive,
  errSpawnNotResumable,
  errSystemInstallDisappeared, errTmuxCaptureFailed, errTmuxKillFailed, errTmuxNotAvailable,
  errTmuxSendKeys,
  errTmuxSessionConflict,
  errTmuxSessionCreate,
  errTmuxUnresponsive, errUnusableName, holdFindMissing,
  holdSpawns, KILL_FAILED_DESCRIPTIONS, makeStubClient as makeBaseStubClient, makeStubCallLog,
  makeStubResolveSystemBinary,
  nonLatchingNotes,
  provenanceNote,
  SAMPLE_LAUNCH_START_FRACTIONAL,
  SAMPLE_LAUNCH_START_NONE,
  SAMPLE_LAUNCH_START_WHOLE,
  stubCallCount, UNAVAILABLE_FORMS,
  unavailableForms, type SpawnHold,
  type StubCallLog,
  type StubDeleteParams,
  type StubResolveSystemBinaryOutcome,
  type StubSpawnResult,
  type UnavailableForm
} from './test-helpers/agent-director-stub.ts'
import { OLD_AD_VERSION, CODEX_BOTS_VERSION } from './test-helpers/agent-director-versions.ts'
import {
  launchStartRecord,
  NO_LAUNCH_START_FORM_NAMES,
  NO_LAUNCH_START_FORMS,
  reconnectConflictRowsAt,
  RESTART_KILL_CONFLICT_CASE_ROWS,
  RESTART_KILL_UNUSABLE_NAME_CASE_ROWS,
  tmuxTouchingCallsIn,
  UNUSABLE_NAME_CASE_ROWS,
} from './test-helpers/conflict-cases.ts'
import { APP_TOKEN_PREFIX, assertNoLeak, fakeToken, LEAK_SENTINEL, REDACTED_SENTINEL_TAIL, sentinelInMessage } from './test-helpers/credentials.ts'
import { DEAD_EVIDENCE_OF } from './test-helpers/dead-evidence.ts'
import { createFakeClock, type FakeClock } from './test-helpers/fake-clock.ts'
import { lineParts } from './test-helpers/line-parts.ts'
import { beginApplyHold } from './test-helpers/old-life.ts'
import { makeConnectionHarness, type ConnectionHarness } from './test-helpers/persona-connection-harness.ts'
import { makeNotifierHarness, type NotifierHarness } from './test-helpers/persona-notifier.ts'
import {
  RESUME_REFUSALS,
  expectResumeHeld,
  callCounts,
  callCountsSince,
  expectPendingOnlyWatch,
  holdThroughReuse,
  killFailureEndedLine,
  killFailureLines,
  killFailureLoggedLine,
  killFailureNotice,
  killFailureRecoveryEntry,
  makeRecoveryHarness as makeBaseRecoveryHarness,
  bindHandoff,
  expectHandoffLines,
  personaCallCounts,
  personaOf,
  personaRow,
  retryNow,
  reuseSpawnOf,
  rowReadsUntilSpawn,
  startupEntriesOf,
  type RecoveryHarness,
  type RecoveryHarnessOptions,
  type RecoveryStubScript
} from './test-helpers/recovery-harness.ts'
import { observeLaunchCalls } from './test-helpers/launch-calls.ts'
import { stubOpenedDmId, type StubWebMethod } from './test-helpers/slack-stub.ts'

const reconnectFixtureRegistrations = new Set<string>()
/** Register only the named positive control's fresh connection at accepted Enter. */
function connectRestartOnEnter(key: string, cwd: string): void {
  const client = getClient()
  const sendKeys = client.sendKeys.bind(client)
  client.sendKeys = async params => {
    const result = await sendKeys(params)
    if (params.instance_id === personaInstanceId(key) && params.key === 'Enter') {
      reconnectFixtureRegistrations.add(key)
      registerSession(cwd, key, makeTransport(`restart-fixture-${key}`), makeSessionServer([]))
    }
    return result
  }
}
afterEach(() => {
  for (const key of reconnectFixtureRegistrations) unregisterSession(key)
  reconnectFixtureRegistrations.clear()
})


/** Bind the fixture's live applied authority separately from launch arguments. */
function installAppliedLookup(getConfig: () => PersonaConfig, isApplied: (key: string) => boolean = () => true): void {
  setDeliveryPersonaLookup(key => isApplied(key) ? getConfig().personas.filter(isSupportedPersona).find(p => p.key === key) : undefined, getConfig)
}
afterEach(() => { setDeliveryPersonaLookup(() => undefined); _resetCscbServerLabelValue() })

function makeStubClient(options: Parameters<typeof makeBaseStubClient>[0] = {}) {
  return makeBaseStubClient({ readPaneResults: [cannedReadPaneResult(IDLE_PANE)], ...options })
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const FAST_DELAY_S = 0.01  // 10 ms timer — fast enough for tests
const SLOW_DELAY_S = 9999  // large enough to never fire during a test
const WAIT_MS = 50         // wait after scheduling; long enough for FAST_DELAY_S to fire
const CAP_BASE_DELAY_S = 0.001  // 1 ms base for the cap-driving helper below
const CAP_MARGIN_MS = 40        // margin above each computed backoff delay

async function forgetLaunchRecords(): Promise<void> {

  _resetInFlightLaunches()
}

/**
 * The restart work's line for a kill that did not succeed and latched nothing
 * no relaunch, nothing counted.
 */
const KILL_REFUSED_LINE = (key: string, outcome: KillOutcome) => killNotSucceededLine(key, describeKillOutcome(outcome), false)

/** The head of the restart work's not-succeeded kill line for `key`, from its builder. */
function killNotSucceededHead(key: string): string {
  const marker = '\u0000'
  const line = killNotSucceededLine(key, marker, false)
  return line.slice(0, line.indexOf(marker))
}

/** A kill outcome that lets the launch follow, as `relaunchAfterKillLine` names it. */
type KillSuccessOutcome = Exclude<Parameters<typeof relaunchAfterKillLine>[2], typeof RELAUNCH_KILL_NONE | typeof KILL_SESSION_NOT_KILLED_GUARD>

/** The kill's success the hand-built `killSession` stand-ins answer: `kill_sent: true` (only a success lets the launch follow). */
const KILL_SUCCEEDED: KillSuccessOutcome = { kind: KILL_OUTCOME_KILLED, killSent: true }

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

type DepsOpts = {
  isSessionAliveResult?: LivenessReading  // default: LIVENESS_READING_DEAD (session is dead)
  isSessionConnectedResult?: boolean  // default: false (not yet reconnected)
  launchSessionResult?: LaunchSessionResult  // default: true (launch succeeds); 'skipped': the relaunch gate declined
  launchSession?: (key: string, cwd: string, sessionId?: string, deadEvidence?: CarriedDeadEvidence) => Promise<LaunchSessionResult>  // override entire launchSession
  killSession?: (key: string, lastRead: DeadLivenessReading) => Promise<KillSessionResult>  // runs after the capture (e.g. the real kill adapter), given the run's dead reading; its answer is the kill's (default: KILL_SUCCEEDED)
  restartDelay?: number           // default: FAST_DELAY_S
  isShuttingDown?: boolean        // default: false
  onCapReached?: (key: string) => void  // called after the capture (e.g. the real cap-notice function)
}

/** One `RestartDeps.launchSession` call: `deadEvidence` is present only when the call passed a verdict. */
type LaunchSessionCall = { key: string; cwd: string; sessionId: string | undefined; deadEvidence?: CarriedDeadEvidence }

/**
 * The reconnect adapter's escalate-dead answer carrying `verdict`, the
 * verdict it swept with, decided by the session manager's own builder.
 */
function escalateDeadWith(verdict: DeadEvidenceSource): ReconnectEscalateDead {
  return { outcome: 'escalate-dead', deadEvidence: carriedDeadEvidenceOf(verdict) }
}

/**
 * The escalate-dead answer of the contract GONE-based verdict (a `working` row's
 * `read-pane` answered GONE): dead evidence, so a re-probe of
 * `ErrSystemInstallDisappeared` after it leads to the checked kill and then
 * the relaunch carrying it, and a re-probe that read the row `ended`,
 * `missing` or gone voids it: no kill, a relaunch carrying none (
 * dead evidence covers one life).
 */
const ESCALATE_DEAD_WORKING_GONE = escalateDeadWith('prompt-row-tmux-gone')

function makeDeps(opts: DepsOpts = {}): RestartDeps & {
  isSessionAliveCalls: string[]
  killSessionCalls: string[]
  /** The `dead` reading each `killSession` call was handed, in call order. */
  killSessionReads: DeadLivenessReading[]
  /** Each launch call; `deadEvidence` only on a call that carried a verdict. */
  launchSessionCalls: LaunchSessionCall[]
  reconnectSessionCalls: string[]
  onCapReachedCalls: string[]
  armRetryTimerCalls: string[]
} {
  const isSessionAliveCalls: string[] = []
  const killSessionCalls: string[] = []
  const killSessionReads: DeadLivenessReading[] = []
  const launchSessionCalls: LaunchSessionCall[] = []
  const reconnectSessionCalls: string[] = []
  const onCapReachedCalls: string[] = []
  const armRetryTimerCalls: string[] = []

  return {
    isSessionAliveCalls,
    killSessionCalls,
    killSessionReads,
    launchSessionCalls,
    reconnectSessionCalls,
    onCapReachedCalls,
    armRetryTimerCalls,

    canRestart: () => true,
    runningAgentProfile: () => CLAUDE_PROFILE,
    async isSessionAlive(key) {
      isSessionAliveCalls.push(key)
      // The synthetic liveness observer represents the fixture's actual Claude
      // row. Configuration is deliberately not an identity source.
      observeRunningAgentRow(key, cannedGetResult({ instance_id: personaInstanceId(key), agent: CLAUDE_PROFILE.agent }))
      return opts.isSessionAliveResult ?? LIVENESS_READING_DEAD
    },
    isSessionConnected(_key) {
      return opts.isSessionConnectedResult ?? false
    },
    async reconnectSession(key) {
      reconnectSessionCalls.push(key)
    },
    async killSession(key, lastRead) {
      killSessionCalls.push(key)
      killSessionReads.push(lastRead)
      return opts.killSession ? opts.killSession(key, lastRead) : KILL_SUCCEEDED
    },
    async launchSession(key, cwd, sessionId, deadEvidence) {
      launchSessionCalls.push({ key, cwd, sessionId, ...(deadEvidence === undefined ? {} : { deadEvidence }) })
      if (opts.launchSession) return opts.launchSession(key, cwd, sessionId, deadEvidence)
      return opts.launchSessionResult ?? true
    },
    getRestartDelay: () => opts.restartDelay ?? FAST_DELAY_S,
    isShuttingDown: () => opts.isShuttingDown ?? false,
    onCapReached: (key) => {
      onCapReachedCalls.push(key)
      opts.onCapReached?.(key)
    },
    armRetryTimer: (key) => {
      armRetryTimerCalls.push(key)
    },
  }
}

/**
 * Drive `count` consecutive failed launches for persona `key` (deps must fail
 * its launches and use CAP_BASE_DELAY_S), waiting out each backoff delay from
 * the persona's own current failure count.
 */
async function driveFailures(key: string, cwd: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const backoffDelayMs = Math.min(CAP_BASE_DELAY_S * Math.pow(2, getFailureCount(key)), 900) * 1000
    scheduleRestart(key, cwd)
    await Bun.sleep(backoffDelayMs + CAP_MARGIN_MS)
  }
}

/** One call the restart work made to the slow-recovery observer: the note, the persona key and, for `noteOther`, its reason. */
type SlowRecoveryNote = readonly [note: keyof RestartSlowRecoveryObserver, key: string, reason?: SlowRecoveryOtherReason]

/** A slow-recovery observer that appends each note it is told to `into`, in call order. */
function recordingSlowRecovery(into: unknown[]): RestartSlowRecoveryObserver {
  return {
    noteLive: (key) => { into.push(['noteLive', key]) },
    noteDead: (key) => { into.push(['noteDead', key]) },
    noteInstallGone: (key) => { into.push(['noteInstallGone', key]) },
    noteOther: (key, reason) => { into.push(['noteOther', key, reason]) },
  }
}

/**
 * Make each restart run of `deps` awaitable: installs a `serialize` that runs
 * the work at once and records its outcome in `outcomes`. `tick(key, cwd)`
 * schedules a restart and resolves once its work has run and one event-loop
 * turn has passed (in which the timer body releases its active marker), or at
 * once when `scheduleRestart` armed no timer; never a fixed sleep.
 */
function awaitRuns(deps: RestartDeps): { outcomes: unknown[]; tick: (key: string, cwd: string) => Promise<void> } {
  const outcomes: unknown[] = []
  let workDone = Promise.withResolvers<void>()
  deps.serialize = async <T>(_key: string, operation: () => T | Promise<T>): Promise<T> => {
    try {
      const outcome = await operation()
      outcomes.push(outcome)
      return outcome
    } catch (err) {
      workDone.reject(err)
      throw err
    } finally {
      workDone.resolve()
    }
  }
  const tick = async (key: string, cwd: string): Promise<void> => {
    workDone = Promise.withResolvers<void>()
    scheduleRestart(key, cwd)
    if (!isRestartPendingOrActive(key)) return
    await workDone.promise
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  return { outcomes, tick }
}

/**
 * The stub calls in `log` that are one persona's, by verb, leaving out verbs
 * with none: those naming its instance `instanceId`, and those naming no
 * instance (the whole-store `find-missing`). A call another case left running
 * for another persona is never counted.
 */
function ownStubCalls(log: StubCallLog, instanceId: string): Record<string, number> {
  const isOwn = (params: unknown): boolean => {
    const named = (params as { instance_id?: unknown } | undefined)?.instance_id
    return named === undefined || named === instanceId
  }
  return Object.fromEntries(
    Object.entries(log)
      .map(([verb, calls]) => [verb, (calls as unknown[]).filter(isOwn).length] as const)
      .filter(([, count]) => count > 0),
  )
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

afterEach(() => setSystemPromptPreparer(undefined))

beforeEach(() => {
  _resetRunningAgents()
  _resetRestartState()
  _resetBackoffState()
})

// ---------------------------------------------------------------------------
// scheduleRestart
// ---------------------------------------------------------------------------

describe('scheduleRestart', () => {
  test('1. delay > 0 — timer fires, launchSession called with correct args', async () => {
    const deps = makeDeps()
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(deps.launchSessionCalls).toHaveLength(1)
    expect(deps.launchSessionCalls[0].key).toBe('test_bot_1')
    expect(deps.launchSessionCalls[0].cwd).toBe('/cwd/test')
  })

  test('2. delay = 0 — no timer scheduled, launchSession never called', async () => {
    const deps = makeDeps({ restartDelay: 0 })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(deps.launchSessionCalls).toHaveLength(0)
  })

  test('3. timer fires, session already alive — reconnectSession called, launchSession NOT called', async () => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(deps.isSessionAliveCalls).toHaveLength(1)
    expect(deps.reconnectSessionCalls).toHaveLength(1)
    expect(deps.reconnectSessionCalls[0]).toBe('test_bot_1')
    expect(deps.launchSessionCalls).toHaveLength(0)
  })

  test('3b. session alive but reconnectSession throws — does not propagate, launchSession NOT called', async () => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    let reconnectCalled = false
    deps.reconnectSession = async () => {
      reconnectCalled = true
      throw new Error('sendKeys failed')
    }
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(reconnectCalled).toBe(true)
    expect(deps.launchSessionCalls).toHaveLength(0)
  })

  // each dep failure the timer's work catches is logged
  // as its description (type, safe code, message through `redactSlackLogText`,
  // frames), never the error itself. The thrown error carries fake tokens in
  // its message (with a `ticket=` URL) and properties, and every console.error
  // argument is kept unformatted. A thrown liveness probe reads `unknown`
  // its line is the unknown line naming the failure, nothing
  // is killed or launched, and the arm hook is called once.
  const describedFailure = (dep: string) => `Error code=EIO message="${dep} refused (${REDACTED_SENTINEL_TAIL})" at `
  test.each<[string, 'isSessionAlive' | 'reconnectSession' | 'launchSession', DepsOpts, string, string, string[], string[]]>([
    ['isSessionAlive throws', 'isSessionAlive', {}, 'isSessionAlive failed',
      `[slack] Liveness unknown for persona=test_bot_1 (isSessionAlive failed: ${describedFailure('isSessionAlive')}`, [], ['test_bot_1']],
    ['reconnectSession throws (session alive)', 'reconnectSession', { isSessionAliveResult: LIVENESS_READING_LIVE }, 'reconnectSession failed',
      `[slack] restart: reconnectSession failed for persona=test_bot_1: ${describedFailure('reconnectSession')}`, [], []],
    ['launchSession throws', 'launchSession', {}, 'launchSession threw',
      `[slack] restart: launchSession threw for persona=test_bot_1: ${describedFailure('launchSession')}`, [], []],
  ])('%s with an error carrying fake tokens — one line naming its type, code and redacted message; nothing leaks', async (_label, dep, opts, phrase, linePrefix, kills, armed) => {
    const deps = makeDeps(opts)
    deps[dep] = async () => {
      throw Object.assign(new Error(`${dep} refused (${sentinelInMessage('msg')})`), {
        code: 'EIO',
        detail: fakeToken(APP_TOKEN_PREFIX, 'detail'),
        note: LEAK_SENTINEL,
      })
    }
    initRestart(deps)
    const errArgs: unknown[][] = []
    const origConsoleError = console.error
    console.error = (...args: unknown[]) => { errArgs.push(args) }
    try {
      scheduleRestart('test_bot_1', '/cwd/test')
      await Bun.sleep(WAIT_MS)
    } finally {
      console.error = origConsoleError
    }

    const lines = errArgs.filter((args) => String(args[0]).includes(phrase))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toHaveLength(1)
    expect(String(lines[0]![0])).toStartWith(linePrefix)
    expect(deps.killSessionCalls).toEqual(kills)
    // The launchSession row replaces the recording launch; no other row launches.
    if (dep !== 'launchSession') expect(deps.launchSessionCalls).toEqual([])
    expect(deps.armRetryTimerCalls).toEqual(armed)
    assertNoLeak({ errArgs })
  })

  // Shutdown at schedule time (no timer armed, the gate not asked) is pinned in
  // the not-up guard block below; this is shutdown starting after scheduling.
  test('shutdown starts after the restart was scheduled — the timer fires, asks neither the gate nor the probe, and kills, reconnects and launches nothing', async () => {
    let shuttingDown = false
    const gateAsked: string[] = []
    const deps = makeDeps()
    deps.isShuttingDown = () => shuttingDown
    deps.canRestart = (key) => { gateAsked.push(key); return true }
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    expect(isRestartPendingOrActive('test_bot_1')).toBe(true)
    expect(gateAsked).toEqual(['test_bot_1'])

    shuttingDown = true
    const lines: string[] = []
    const origConsoleError = console.error
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
    try {
      await Bun.sleep(WAIT_MS)
    } finally {
      console.error = origConsoleError
    }

    // Only the schedule-time gate check: the timer returned at its shutdown check.
    expect(lines).toEqual(['[slack] Skipping restart — server is shutting down (persona=test_bot_1)'])
    expect(gateAsked).toEqual(['test_bot_1'])
    expect(deps.isSessionAliveCalls).toHaveLength(0)
    expect(deps.reconnectSessionCalls).toHaveLength(0)
    expect(deps.killSessionCalls).toHaveLength(0)
    expect(deps.launchSessionCalls).toHaveLength(0)
    expect(getFailureCount('test_bot_1')).toBe(0)
    expect(isRestartPendingOrActive('test_bot_1')).toBe(false)
  })

  // connection alone makes a live session deliverable.
  test('live and connected skips reconnect without a stream dependency', async () => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE, isSessionConnectedResult: true })
    initRestart(deps)
    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
  })

  test('4. timer fires, session dead (its row read ended) — no kill, launchSession called', async () => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toHaveLength(1)
    expect(deps.launchSessionCalls[0].key).toBe('test_bot_1')
  })

  test('8. restart with stored session ID — launchSession receives session ID argument', async () => {
    const deps = makeDeps()
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test', 'saved-session-123')
    await Bun.sleep(WAIT_MS)

    expect(deps.launchSessionCalls).toHaveLength(1)
    expect(deps.launchSessionCalls[0].key).toBe('test_bot_1')
    expect(deps.launchSessionCalls[0].cwd).toBe('/cwd/test')
    expect(deps.launchSessionCalls[0].sessionId).toBe('saved-session-123')
  })

  test('9. restart without stored session ID — launchSession called without session ID', async () => {
    const deps = makeDeps()
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(deps.launchSessionCalls).toHaveLength(1)
    expect(deps.launchSessionCalls[0].sessionId).toBeUndefined()
  })

  test('10. launchSession succeeds — no failure state accumulates', async () => {
    const deps = makeDeps({ launchSessionResult: true })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test', 'saved-session-123')
    await Bun.sleep(WAIT_MS)

    expect(deps.launchSessionCalls).toHaveLength(1)
    expect(deps.launchSessionCalls[0].sessionId).toBe('saved-session-123')
    // No failure tracking exists — restart retries indefinitely on death
    expect(isRestartPendingOrActive('test_bot_1')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// cancelAllRestartTimers
// ---------------------------------------------------------------------------

describe('cancelAllRestartTimers', () => {
  test('8. clears all pending timers — launchSession never called after cancel', async () => {
    const deps = makeDeps() // FAST_DELAY_S = 10 ms
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/one')
    scheduleRestart('test_bot_2', '/cwd/two')

    // Cancel synchronously before the 10 ms timers can fire
    cancelAllRestartTimers()

    // Wait longer than the timer delay to confirm they did not fire
    await Bun.sleep(WAIT_MS)

    expect(deps.launchSessionCalls).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// cancelRestartTimer — one persona's pending timer (a teardown)
//
// The teardown cancels the persona's pending timer; its failure count and cap
// latch are forgotten separately (`forgetFailures`, backoff.test.ts), so the
// cancel itself records no success or failure.
// ---------------------------------------------------------------------------

describe('cancelRestartTimer — per-persona clear', () => {
  const A = 'persona_a'
  const B = 'persona_b'
  let errLines: string[]
  let origConsoleError: typeof console.error

  beforeEach(() => {
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
  })

afterEach(() => {
    console.error = origConsoleError
  })

  const cancelledLines = () => errLines.filter((l) => l.startsWith('[slack] Cancelled restart timer'))

  test('cancels B\'s pending timer so it never fires (no probe, reconnect, kill or launch; B\'s count untouched); A\'s timer still fires and A restarts; logged once, only when a timer was pending', async () => {
    recordFailure(A)
    recordFailure(B)
    recordFailure(B)
    const deps = makeDeps({ restartDelay: CAP_BASE_DELAY_S })
    initRestart(deps)
    scheduleRestart(A, '/cwd/a')
    scheduleRestart(B, '/cwd/b')

    expect(cancelRestartTimer(B)).toBe(true)
    expect(isRestartPendingOrActive(B)).toBe(false)
    expect(isRestartPendingOrActive(A)).toBe(true)
    expect(cancelRestartTimer(B)).toBe(false)           // nothing pending any more
    expect(cancelRestartTimer('never_scheduled')).toBe(false)
    expect(cancelledLines()).toEqual([`[slack] Cancelled restart timer for persona=${B}`])

    await Bun.sleep(WAIT_MS)

    expect(deps.isSessionAliveCalls).toEqual([A])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([A])
    expect(getFailureCount(A)).toBe(0)                  // A's launch succeeded
    expect(getFailureCount(B)).toBe(2)                  // the cancel is neither success nor failure
    expect(isRestartPendingOrActive(B)).toBe(false)
    expect(cancelledLines()).toHaveLength(1)
  })

  test('work that already started is left alone: cancelRestartTimer returns false and the running restart still launches', async () => {
    let releaseLaunch!: (ok: boolean) => void
    const deps = makeDeps({ launchSession: () => new Promise<boolean>((res) => { releaseLaunch = res }) })
    initRestart(deps)
    scheduleRestart(B, '/cwd/b')
    await Bun.sleep(WAIT_MS)                            // fired; the launch is held

    expect(cancelRestartTimer(B)).toBe(false)
    expect(isRestartPendingOrActive(B)).toBe(true)
    expect(cancelledLines()).toEqual([])

    releaseLaunch(true)
    await Bun.sleep(1)
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([B])
    expect(isRestartPendingOrActive(B)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Restart timers, clean-exit checks and history share virtual time: a real
// pause between the two timer arms cannot reverse their virtual deadlines.
describe('session-connected restart cancellation (b.a4b)', () => {
  const KEY = 'persona_connected'
  const OTHER = 'persona_other'
  const BASE_S = 60
  let clock: FakeClock
  let lines: string[]
  let spies: Array<{ mockRestore(): void }>

  beforeEach(() => {
    clock = createFakeClock()
    lines = []
    spies = [
      spyOn(console, 'error').mockImplementation((...args) => { lines.push(args.map(String).join(' ')) }),
    ]
    _setRestartNow(clock.now)
    _setRestartTimerClock(clock)
    _setCleanExitRelaunchDelay(FAST_DELAY_S / 2)
  })
  afterEach(() => {
    try {
      _resetRestartState()
      expect(clock.pendingCount()).toBe(0)
      assertNoLeak(lines)
    } finally { for (const spy of spies.reverse()) spy.mockRestore() }
  })
  const cancels = () => lines.filter(line => line.startsWith('[slack] Cancelled restart timer'))

  test.each([
    [false, 0],
    [true, 0],
    [false, 8], // A real pause between OTHER's restart arm and its check arm.
  ] as const)('cancels a pending schedule (human-clamped=%s, arm-pause=%s ms) and its check exactly once, leaving the other persona alone', async (humanTrigger, pauseMs) => {
    const opts = { restartDelay: FAST_DELAY_S, isSessionAliveResult: LIVENESS_READING_LIVE, isSessionConnectedResult: true }
    const deps = makeDeps(opts)
    initRestart(deps)
    let arms = 0
    if (pauseMs > 0) _setRestartTimerClock({
      setTimeout(callback, ms) {
        const handle = clock.setTimeout(callback, ms)
        if (++arms === 1) Bun.sleepSync(pauseMs)
        return handle
      },
      clearTimeout: clock.clearTimeout,
    })
    try { scheduleRestart(OTHER, '/cwd/other') }
    finally { _setRestartTimerClock(clock) }
    if (pauseMs > 0) expect(arms).toBe(2)
    if (humanTrigger) {
      opts.restartDelay = BASE_S
      const before = new Set(clock.pending().map(timer => timer.id))
      scheduleRestart(KEY, '/cwd/connected', undefined, { humanTrigger: true })
      expect(clock.pending().filter(timer => !before.has(timer.id)).map(timer => timer.delayMs)).toEqual([HUMAN_TRIGGER_DELAY_CEILING * 1000])
    } else scheduleRestart(KEY, '/cwd/connected')
    expect(isRestartPendingOrActive(KEY)).toBe(true)
    expect(cancelRestartTimer(KEY, { reason: 'session-connected' })).toBe(true)
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(isRestartPendingOrActive(OTHER)).toBe(true)
    expect(cancelRestartTimer(KEY, { reason: 'session-connected' })).toBe(false)
    expect(cancelRestartTimer('never-scheduled', { reason: 'session-connected' })).toBe(false)
    expect(cancels()).toEqual([`[slack] Cancelled restart timer for persona=${KEY}`])
    await clock.advance(FAST_DELAY_S * 1000 / 2)
    expect(deps.isSessionAliveCalls).toEqual([OTHER])
    await clock.advance(FAST_DELAY_S * 1000 / 2)
    expect(deps.isSessionAliveCalls).toEqual([OTHER, OTHER])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(cancels()).toHaveLength(1)
    expect(isRestartPendingOrActive(OTHER)).toBe(false)
    expect(clock.pendingCount()).toBe(0)
  })

  test('retains the failure count and cap-notified latch; teardown still forgets them through its separate accounting reset', () => {
    initRestart(makeDeps({ restartDelay: BASE_S }))
    for (let n = 0; n < RESTART_FAILURE_CAP; n++) recordFailure(KEY)
    expect(shouldNotifyCap(KEY, RESTART_FAILURE_CAP)).toBe(true)
    scheduleRestart(KEY, '/cwd/connected')
    expect(cancelRestartTimer(KEY, { reason: 'session-connected' })).toBe(true)
    expect(clock.pendingCount()).toBe(0)
    expect(getFailureCount(KEY)).toBe(RESTART_FAILURE_CAP)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(true)
    expect(shouldNotifyCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    expect(cancelRestartTimer(KEY)).toBe(false)
    expect(getFailureCount(KEY)).toBe(RESTART_FAILURE_CAP)
    forgetFailures(KEY) // Production teardown owns this separate reset.
    expect(getFailureCount(KEY)).toBe(0)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    for (let n = 0; n < RESTART_FAILURE_CAP; n++) recordFailure(KEY)
    expect(shouldNotifyCap(KEY, RESTART_FAILURE_CAP)).toBe(true)
  })

  test('retains clean-exit relaunch history at connect, while default teardown cancellation resets the loop guard', async () => {
    const deps = makeDeps({ restartDelay: BASE_S, isSessionAliveResult: LIVENESS_READING_DEAD_ENDED })
    initRestart(deps)
    scheduleRestart(KEY, '/cwd/connected')
    await clock.advance(FAST_DELAY_S * 1000 / 2)
    expect(deps.launchSessionCalls.map(call => call.key)).toEqual([KEY])
    scheduleRestart(KEY, '/cwd/connected')
    expect(isRestartPendingOrActive(KEY)).toBe(true)
    expect(cancelRestartTimer(KEY, { reason: 'session-connected' })).toBe(true)
    scheduleRestart(KEY, '/cwd/connected')
    expect(lines.filter(line => line === cleanExitLoopGuardLine(KEY, 0, BASE_S, BASE_S))).toHaveLength(2)
    await clock.advance(FAST_DELAY_S * 1000 / 2)
    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY])
    expect(deps.launchSessionCalls.map(call => call.key)).toEqual([KEY])
    expect(cancelRestartTimer(KEY)).toBe(true)
    expect(clock.pendingCount()).toBe(0)
    scheduleRestart(KEY, '/cwd/connected')
    await clock.advance(FAST_DELAY_S * 1000 / 2)
    expect(deps.launchSessionCalls.map(call => call.key)).toEqual([KEY, KEY])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(clock.pendingCount()).toBe(0)
  })

  test('invalidates a clean-exit probe that was awaiting liveness when the session connected', async () => {
    const probe = Promise.withResolvers<LivenessReading>()
    const entered = Promise.withResolvers<void>()
    const deps = makeDeps({ restartDelay: BASE_S })
    deps.isSessionAlive = async key => { deps.isSessionAliveCalls.push(key); entered.resolve(); return probe.promise }
    initRestart(deps)
    scheduleRestart(KEY, '/cwd/connected')
    await clock.advance(FAST_DELAY_S * 1000 / 2)
    await entered.promise
    expect(cancelRestartTimer(KEY, { reason: 'session-connected' })).toBe(true)
    probe.resolve(LIVENESS_READING_DEAD_ENDED)
    await clock.flush()
    expect(deps.isSessionAliveCalls).toEqual([KEY])
    expect(deps.launchSessionCalls).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(clock.pendingCount()).toBe(0)
  })

  test.each(['active', 'serializer-queued'] as const)('leaves already-fired %s work active; its connected-session skip still prevents reconnect/launch', async mode => {
    const hold = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const opts: DepsOpts = { restartDelay: FAST_DELAY_S, isSessionAliveResult: LIVENESS_READING_LIVE }
    const deps = makeDeps(opts)
    let blocked: Promise<unknown> = Promise.resolve()
    if (mode === 'serializer-queued') {
      const serializer = createPersonaSerializer()
      deps.serialize = serializer.run
      blocked = serializer.run(KEY, async () => { entered.resolve(); await hold.promise })
    } else {
      const read = deps.isSessionAlive
      deps.isSessionAlive = async key => { entered.resolve(); await hold.promise; return read(key) }
    }
    initRestart(deps)
    scheduleRestart(KEY, '/cwd/connected', undefined, { humanTrigger: true })
    await clock.advance(FAST_DELAY_S * 1000)
    await entered.promise
    try {
      expect(isRestartPendingOrActive(KEY)).toBe(true)
      expect(cancelRestartTimer(KEY, { reason: 'session-connected' })).toBe(false)
      expect(isRestartPendingOrActive(KEY)).toBe(true)
      expect(cancels()).toEqual([])
      opts.isSessionConnectedResult = true
    } finally { hold.resolve(); await blocked; await clock.flush() }
    expect(deps.isSessionAliveCalls).toEqual([KEY])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(lines).toContain(`[slack] Session already reconnected — skipping restart for persona=${KEY}`)
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(clock.pendingCount()).toBe(0)
  })
})

// RestartDeps.serialize — a fired timer's work runs through the per-persona
// lifecycle serializer. While it waits behind another
// operation for the same persona the restart counts as active, and its
// shutdown and not-up checks run when the work starts, not when it fired.
// ---------------------------------------------------------------------------

describe('RestartDeps.serialize — the timer\'s work waits behind the persona\'s running operation', () => {
  const A = 'persona_a'
  const B = 'persona_b'
  const skipLine = `[slack] Skipping restart for persona=${B} — the persona is no longer up; its instance is left as it is`
  const shutdownLine = `[slack] Skipping restart — server is shutting down (persona=${B})`
  let errLines: string[]
  let origConsoleError: typeof console.error

  beforeEach(() => {
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
  })

  test.each<[string, 'none' | 'shutdown' | 'not-up']>([
    ['nothing changes while queued: the work probes and relaunches B once released, with no kill for its dead reading', 'none'],
    ['shutdown starts while queued: the work skips at its shutdown check, before the gate', 'shutdown'],
    ['B stops being up while queued: the work skips at its not-up check', 'not-up'],
  ])('B\'s fired restart is submitted for B, does nothing while B\'s earlier operation runs, and counts as active; A restarts meanwhile — %s', async (_label, change) => {
    let shuttingDown = false
    const up = new Set([A, B])
    const asked: string[] = []
    const submitted: string[] = []
    const serializer = createPersonaSerializer()
    const serialize: PersonaSerialize = (key, op) => { submitted.push(key); return serializer.run(key, op) }
    const deps = makeDeps({ restartDelay: CAP_BASE_DELAY_S })
    deps.isShuttingDown = () => shuttingDown
    deps.canRestart = (key) => { asked.push(key); return up.has(key) }
    deps.serialize = serialize
    initRestart(deps)

    // An earlier operation for B (a teardown, a bring-up retry's launch) is running.
    let releaseEarlier!: () => void
    const earlier = serializer.run(B, () => new Promise<void>((res) => { releaseEarlier = res }))

    scheduleRestart(B, '/cwd/b')
    scheduleRestart(A, '/cwd/a')
    await Bun.sleep(WAIT_MS)

    // Both timers fired and submitted their work; A's ran, B's waits.
    expect(submitted.sort()).toEqual([A, B])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([A])
    expect(deps.isSessionAliveCalls).toEqual([A])
    expect(asked.filter((k) => k === B)).toEqual([B])   // only at scheduling
    expect(isRestartPendingOrActive(B)).toBe(true)
    expect(isRestartPendingOrActive(A)).toBe(false)

    if (change === 'shutdown') shuttingDown = true
    if (change === 'not-up') up.delete(B)
    releaseEarlier()
    await earlier
    await Bun.sleep(WAIT_MS)

    const bLines = errLines.filter((l) => l.includes(`persona=${B}`) && !l.startsWith('[slack] Scheduling restart'))
    expect(deps.killSessionCalls).toEqual([])
    if (change === 'none') {
      expect(deps.isSessionAliveCalls).toEqual([A, B])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([A, B])
      expect(asked.filter((k) => k === B)).toEqual([B, B, B])
      expect(bLines).toEqual([
        relaunchWithoutKillLine(B, undefined, RELAUNCH_NO_KILL_ROW_READ, LIVENESS_READING_DEAD),
        relaunchAfterKillLine(B, '/cwd/b', RELAUNCH_KILL_NONE),
      ])
    } else {
      expect(deps.isSessionAliveCalls).toEqual([A])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([A])
      expect(asked.filter((k) => k === B)).toEqual(change === 'shutdown' ? [B] : [B, B])
      expect(bLines).toEqual([change === 'shutdown' ? shutdownLine : skipLine])
    }
    expect(getFailureCount(B)).toBe(0)
    expect(isRestartPendingOrActive(B)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// isRestartPendingOrActive
// ---------------------------------------------------------------------------

describe('isRestartPendingOrActive', () => {
  test('returns false for persona with no timer and no active launch', () => {
    expect(isRestartPendingOrActive('test_bot_1')).toBe(false)
  })

  test('returns true after scheduleRestart is called (timer pending, not yet fired)', () => {
    const deps = makeDeps({ restartDelay: SLOW_DELAY_S })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')

    expect(isRestartPendingOrActive('test_bot_1')).toBe(true)
  })

  test('returns true while launchSession is in progress', async () => {
    let launchResolve!: (ok: boolean) => void
    const launchPromise = new Promise<boolean>((res) => { launchResolve = res })

    const deps = makeDeps({ launchSession: () => launchPromise })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS) // timer has fired; launchSession is now awaiting

    expect(isRestartPendingOrActive('test_bot_1')).toBe(true)

    launchResolve(true)
    await Bun.sleep(1) // let finally block run
  })

  test('returns false after launchSession completes successfully', async () => {
    let launchResolve!: (ok: boolean) => void
    const launchPromise = new Promise<boolean>((res) => { launchResolve = res })

    const deps = makeDeps({ launchSession: () => launchPromise })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    launchResolve(true)
    await Bun.sleep(1)

    expect(isRestartPendingOrActive('test_bot_1')).toBe(false)
  })

  test('returns false after launchSession completes with failure', async () => {
    let launchResolve!: (ok: boolean) => void
    const launchPromise = new Promise<boolean>((res) => { launchResolve = res })

    const deps = makeDeps({ launchSession: () => launchPromise })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    launchResolve(false)
    await Bun.sleep(1)

    expect(isRestartPendingOrActive('test_bot_1')).toBe(false)
  })

  test('returns false for different persona while another has restart in progress', async () => {
    let launchResolve!: (ok: boolean) => void
    const launchPromise = new Promise<boolean>((res) => { launchResolve = res })

    const deps = makeDeps({ launchSession: () => launchPromise })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(isRestartPendingOrActive('test_bot_1')).toBe(true)
    expect(isRestartPendingOrActive('test_bot_2')).toBe(false)

    launchResolve(true)
    await Bun.sleep(1)
  })

  test('returns false after cancelAllRestartTimers clears pending timer', () => {
    const deps = makeDeps({ restartDelay: SLOW_DELAY_S })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    expect(isRestartPendingOrActive('test_bot_1')).toBe(true)

    cancelAllRestartTimers()

    expect(isRestartPendingOrActive('test_bot_1')).toBe(false)
  })

  test('regression returns true while isSessionAlive is pending (race window between pendingRestartTimers.delete and activeLaunches.add is closed)', async () => {
    // Before the fix, activeLaunches.add happened after pendingRestartTimers.delete
    // but before the first await (isSessionAlive). During that gap,
    // isRestartPendingOrActive returned false even though a restart was in progress.
    // The fix moves activeLaunches.add immediately after pendingRestartTimers.delete.
    let aliveResolve!: (reading: LivenessReading) => void
    const alivePromise = new Promise<LivenessReading>((res) => { aliveResolve = res })

    const deps: RestartDeps = {
      canRestart: () => true,
      isSessionAlive: (_key) => alivePromise,  // never resolves until we say so
      isSessionConnected: () => false,
      reconnectSession: async () => {},
      killSession: async () => KILL_SUCCEEDED,
      launchSession: async () => true,
      getRestartDelay: () => FAST_DELAY_S,
      isShuttingDown: () => false,
      onCapReached: (_key) => { /* no-op stub */ },
    }
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS) // timer has fired; isSessionAlive is now awaiting

    // pendingRestartTimers no longer has test_bot_1 (timer removed itself),
    // so the only thing keeping isRestartPendingOrActive true is activeLaunches.
    // Before the fix this returned false; after the fix it must return true.
    expect(isRestartPendingOrActive('test_bot_1')).toBe(true)

    aliveResolve(LIVENESS_READING_DEAD) // avoid dangling promise
    await Bun.sleep(1)  // let finally block run
  })
})

// ---------------------------------------------------------------------------
// _resetRestartState
// ---------------------------------------------------------------------------

describe('_resetRestartState', () => {
  test('clears activeLaunches — isRestartPendingOrActive returns false after reset', async () => {
    let launchResolve!: (ok: boolean) => void
    const launchPromise = new Promise<boolean>((res) => { launchResolve = res })

    const deps = makeDeps({ launchSession: () => launchPromise })
    initRestart(deps)

    scheduleRestart('test_bot_1', '/cwd/test')
    await Bun.sleep(WAIT_MS) // launch is now in progress

    expect(isRestartPendingOrActive('test_bot_1')).toBe(true)

    _resetRestartState()

    expect(isRestartPendingOrActive('test_bot_1')).toBe(false)

    launchResolve(true) // resolve to avoid dangling promise
  })
})

// ---------------------------------------------------------------------------
// Backoff integration — section C subtask 2t
//
// Asserts via pure-module state (getFailureCount / isAtCap), not setTimeout
// spies. The numeric ladder lives in backoff.test.ts; these tests focus on:
//   (1) launchSession=false increments counter; launchSession=true resets it
//   (2) 5 consecutive failures → onCapReached exactly once, no pending timer
//       after cap (the tick-level no-6th-launch property lives in health-check)
//   (3) post-cap scheduleRestart re-attempt resets on success; no re-fire of
//       onCapReached within the same episode
//   (4) reconnect 'success' resets counter; escalated/failed reconnect leaves
//       counter unchanged at that site (single-counting-site pin)
// (5) no-stacking: pending-timer dedupe still works alongside backoff
// ---------------------------------------------------------------------------

describe('backoff integration', () => {
  // -------------------------------------------------------------------------
  // (1) Counter increments on failure, resets on success
  // -------------------------------------------------------------------------

  test('(1a) launchSession=false increments getFailureCount by 1 per call', async () => {
    const deps = makeDeps({ launchSessionResult: false })
    initRestart(deps)

    scheduleRestart('backoff_bot', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(getFailureCount('backoff_bot')).toBe(1)
  })

  test('(1b) launchSession=true resets getFailureCount to 0', async () => {
    const deps = makeDeps({ launchSessionResult: false })
    initRestart(deps)

    // Accumulate a failure first
    scheduleRestart('backoff_bot', '/cwd/test')
    await Bun.sleep(WAIT_MS)
    expect(getFailureCount('backoff_bot')).toBe(1)

    // Now succeed — deps returns true by default once opts is refreshed
    // Re-init with success result and fire again
    const deps2 = makeDeps({ launchSessionResult: true })
    initRestart(deps2)
    scheduleRestart('backoff_bot', '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(getFailureCount('backoff_bot')).toBe(0)
  })

  // -------------------------------------------------------------------------
  // (2) 5 consecutive failures → onCapReached exactly once, no 6th launch
  // -------------------------------------------------------------------------

  test('(2) 5 consecutive failures → onCapReached EXACTLY once; no pending timer after cap', async () => {
    const KEY = 'cap_bot'
    const CAP = 5
    let launchCount = 0

    // Use a custom launchSession that always fails and counts attempts.
    // Use a tiny base delay; each iteration waits long enough for the current
    // backoff delay to fire (min(base*2^i, 900) * 1000 ms + margin).
    const BASE_DELAY_S = 0.001  // 1 ms base — keeps all iterations fast
    const MARGIN_MS = 40        // margin above the computed backoff delay

    const deps = makeDeps({
      restartDelay: BASE_DELAY_S,
      launchSession: async (_key) => {
        launchCount++
        return false
      },
    })
    initRestart(deps)

    // Drive 5 sequential failures: each scheduleRestart fires, fails, increments counter.
    // Wait per iteration = min(BASE_DELAY_S * 2^i, 900) * 1000 ms + MARGIN_MS.
    for (let i = 0; i < CAP; i++) {
      const backoffDelayMs = Math.min(BASE_DELAY_S * Math.pow(2, i), 900) * 1000
      scheduleRestart(KEY, '/cwd/test')
      await Bun.sleep(backoffDelayMs + MARGIN_MS)
    }

    // onCapReached fired exactly once (on the 5th failure)
    expect(deps.onCapReachedCalls).toHaveLength(1)
    expect(deps.onCapReachedCalls[0]).toBe(KEY)

    // getFailureCount is at cap
    expect(getFailureCount(KEY)).toBe(CAP)
    expect(isAtCap(KEY, CAP)).toBe(true)

    // No pending timer after cap — restart.ts returned early without scheduling.
    // This is the load-bearing assertion alongside onCapReachedCalls length 1:
    // once at cap, restart.ts arms no further timer.
    expect(isRestartPendingOrActive(KEY)).toBe(false)

    // NOTE: this test drives exactly CAP scheduleRestart calls, so launchCount==CAP
    // is guaranteed by the driver, not proven by restart.ts. The "no 6th launch"
    // property — that a subsequent health tick does NOT re-launch a capped persona —
    // is the tick-guard's job and is covered in health-check.test.ts.
  })

  // -------------------------------------------------------------------------
  // (3) Post-cap explicit scheduleRestart re-attempts; success resets;
  //     onCapReached did NOT re-fire during the capped episode
  // -------------------------------------------------------------------------

  test('(3) post-cap scheduleRestart re-attempt: success resets isAtCap; onCapReached not re-fired', async () => {
    const KEY = 'cap_then_recover_bot'
    const CAP = 5
    let launchCount = 0

    // Use a tiny base delay so backoff stays within a few ms per iteration.
    const BASE_DELAY_S = 0.001  // 1 ms base
    const MARGIN_MS = 40

    // Phase 1: reach the cap (5 failures)
    const failingDeps = makeDeps({
      restartDelay: BASE_DELAY_S,
      launchSession: async () => {
        launchCount++
        return false
      },
    })
    initRestart(failingDeps)

    for (let i = 0; i < CAP; i++) {
      const backoffDelayMs = Math.min(BASE_DELAY_S * Math.pow(2, i), 900) * 1000
      scheduleRestart(KEY, '/cwd/test')
      await Bun.sleep(backoffDelayMs + MARGIN_MS)
    }

    expect(isAtCap(KEY, CAP)).toBe(true)
    expect(failingDeps.onCapReachedCalls).toHaveLength(1)

    // Phase 2: an inbound trigger (explicit scheduleRestart — simulates user message
    // re-entering recovery path) causes a successful launch.
    // At this point the failure count is CAP, so nextBackoffDelay = min(0.001 * 2^5, 900) = 0.032s.
    // Use MARGIN_MS=40 which is > 32ms, so the timer fires.
    const recoveringDeps = makeDeps({ restartDelay: BASE_DELAY_S, launchSessionResult: true })
    initRestart(recoveringDeps)

    const backoffAtCap = Math.min(BASE_DELAY_S * Math.pow(2, CAP), 900) * 1000
    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(backoffAtCap + MARGIN_MS)

    // Successful launch resets the cap
    expect(isAtCap(KEY, CAP)).toBe(false)
    expect(getFailureCount(KEY)).toBe(0)

    // onCapReached did NOT re-fire during this recovery (new deps, no calls)
    expect(recoveringDeps.onCapReachedCalls).toHaveLength(0)
  })

  // the restart work stops at the cap only for a persona that reached
  // it during the work (a read that counted its resumed launch as failed,
  // its row ended before reporting in); the probe's stand-in makes that count
  // through the session manager's count (`recordLaunchResultOutsideRestartWork`).
  test('(3b) a post-cap scheduleRestart re-attempt whose liveness read counts one more failure still launches (the persona was at the cap when the work began), with no cap-reached line; the launch\'s success resets the count', async () => {
    const KEY = 'cap_then_read_bot'
    for (let i = 0; i < RESTART_FAILURE_CAP; i++) recordFailure(KEY)
    const deps = makeDeps({ restartDelay: CAP_BASE_DELAY_S, isSessionAliveResult: LIVENESS_READING_DEAD_ENDED })
    const probe = deps.isSessionAlive
    deps.isSessionAlive = async (key) => {
      const reading = await probe(key)
      recordLaunchResultOutsideRestartWork(key, false, resumedLaunchFailedLine(key))
      return reading
    }
    const { outcomes, tick } = awaitRuns(deps)
    initRestart(deps)
    const lines: string[] = []
    const saved = console.error
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
    try {
      await tick(KEY, '/cwd/test')
    } finally {
      console.error = saved
    }

    expect(outcomes).toEqual([RESTART_OUTCOME_LAUNCHED])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([KEY])
    expect(countedLinesOf(lines, KEY)).toHaveLength(1)
    expect(lines.filter((l) => l === restartCapReachedLine(KEY, 'before its relaunch decision') || l === restartCapReachedLine(KEY, 'before its launch'))).toEqual([])
    expect(getFailureCount(KEY)).toBe(0)
  })

  // -------------------------------------------------------------------------
  // (4) Reconnect path: 'success' resets counter; non-success does NOT
  //     record a failure at the reconnect site (single-counting-site pin).
  //
  //     Single-counting-site pin: the reconnect path never calls recordFailure.
  //     A non-success reconnect outcome ('escalate-dead' or 'transient') does NOT
  //     re-enter scheduleRestart. For 'escalate-dead' (dead-tmux) the adapter
  //     upstream fires CSCB's internal reconcileMissingSweep so the frozen
  //     `working` row reconciles to `missing`; the same restart run then probes
  //     liveness again and, when the row reads dead, relaunches at once,
  // without a kill (a row that still reads alive
  //     is left to a later tick) — recovery is internal, not deferred to the external
  // ~/startup/find-missing-loop.sh (belt-and-braces only; component /
  //). Whether or not that sweep fires, the reconnect verdict path still
  //     records neither success nor failure: the one and only place a failure is
  //     counted is the launchSession boolean on the dead-session relaunch path.
  //     Recording a failure at the reconnect site too would be a spurious second
  //     count of the same episode, and escalate-dead ticks must not accumulate
  // toward the 5-spawn cap.
  //
  //     These tests pin the negative: a non-success reconnect leaves the counter
  //     untouched. To distinguish "left unchanged" from "erroneously reset to 0
  //     by recordSuccess", each pre-seeds one failure and asserts the count stays 1.
  // -------------------------------------------------------------------------

  test('(4a) reconnect result=success resets getFailureCount to 0', async () => {
    const KEY = 'reconnect_success_bot'

    // Pre-seed a failure count so there is something to reset
    const failDeps = makeDeps({ launchSessionResult: false })
    initRestart(failDeps)
    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)
    expect(getFailureCount(KEY)).toBe(1)

    // Now simulate alive=true with reconnect returning 'success'
    const reconnectDeps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    reconnectDeps.reconnectSession = async (_key) => 'success'
    initRestart(reconnectDeps)

    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(getFailureCount(KEY)).toBe(0)
  })

  test('(4b) reconnect result=escalate-dead leaves counter unchanged at reconnect site (single-counting-site pin; no cap accumulation)', async () => {
    // Single-counting-site pin: the reconnect path does NOT call recordFailure.
    // 'escalate-dead' does NOT re-enter scheduleRestart; internal recovery flows
    // through the adapter's reconcileMissingSweep (component). Here
    // the liveness re-probe that follows the verdict still reads alive,
    // so this run relaunches nothing and a later tick retries; the re-probe that
    // reads dead and relaunches in the same run is pinned in the re-probe
    // block below. The lone place failures are counted is the
    // launchSession boolean on the relaunch path. This test also proves the
    // reconnect path does not erroneously RESET the counter: it pre-seeds one
    // failure and asserts the count remains 1 — so escalate-dead ticks never
    // accumulate toward the 5-spawn cap (a pre-seeded failure stays put,
    // and repeated escalate-dead ticks would leave it there rather than climbing).
    const KEY = 'reconnect_escalate_bot'

    // Pre-seed a failure so "unchanged" is distinguishable from "reset to 0"
    const failDeps = makeDeps({ launchSessionResult: false })
    initRestart(failDeps)
    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)
    expect(getFailureCount(KEY)).toBe(1)

    // Simulate alive=true with reconnect returning 'escalate-dead'
    const escapingDeps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    escapingDeps.reconnectSession = async (_key) => ESCALATE_DEAD_WORKING_GONE
    initRestart(escapingDeps)

    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)

    // Counter UNCHANGED at the reconnect site — neither incremented nor reset.
    // No cap accumulation: the escalate-dead tick did not climb the
    // failure count toward the 5-spawn cap, and onCapReached never fired.
    expect(getFailureCount(KEY)).toBe(1)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    expect(escapingDeps.onCapReachedCalls).toHaveLength(0)
  })

  // 'pending' (the row reads `pending`, nothing typed) is a
  // deferral like 'transient' on the restart timer's path: nothing counted.
  test.each<[string, 'transient' | 'pending']>([
    ['transient', 'transient'],
    ['pending (a row not started yet)', 'pending'],
  ])('(4c) reconnect result=%s leaves counter unchanged at reconnect site', async (_label, verdict) => {
    const KEY = 'reconnect_transient_bot'

    // Pre-seed a failure so "unchanged" is distinguishable from "reset to 0"
    const failDeps = makeDeps({ launchSessionResult: false })
    initRestart(failDeps)
    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)
    expect(getFailureCount(KEY)).toBe(1)

    const transientDeps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    transientDeps.reconnectSession = async (_key) => verdict
    initRestart(transientDeps)

    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)

    // Counter unchanged — counting is not done at the reconnect site
    expect(getFailureCount(KEY)).toBe(1)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    expect(transientDeps.onCapReachedCalls).toHaveLength(0)
  })

  test('(4d) reconnect throws (undefined result) — counter unchanged at reconnect site', async () => {
    const KEY = 'reconnect_throw_bot'

    // Pre-seed a failure so "unchanged" is distinguishable from "reset to 0"
    const failDeps = makeDeps({ launchSessionResult: false })
    initRestart(failDeps)
    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)
    expect(getFailureCount(KEY)).toBe(1)

    const throwingDeps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    throwingDeps.reconnectSession = async (_key) => {
      throw new Error('sendKeys failed')
    }
    initRestart(throwingDeps)

    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)

    // Counter unchanged — the catch block sets result=undefined, no recordFailure
    expect(getFailureCount(KEY)).toBe(1)
  })

  // -------------------------------------------------------------------------
  // (5) no-stacking: pending-timer dedupe still works alongside
  //     backoff. A second scheduleRestart for the same persona cancels the
  //     first timer (cancel-and-replace semantic).
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // (6) reconnect defer contract. A tick-driven reconnect that returns
  //     'transient' (e.g. the server.ts adapter deferring a `working` session,
  // hazard 2 /) or that fails must not consume the cap and must
  //     leave the persona free for a later tick to retry: no launchSession, no
  //     killSession, no recordFailure, no onCapReached, and no pending timer
  //     re-armed from restart.ts (the tick is the retry driver, not re-entry).
  // -------------------------------------------------------------------------

  // a 'pending' deferral (the row not started yet) takes the
  // same no-op path.
  test.each<[string, 'transient' | 'pending']>([
    ['"transient" (working-state defer)', 'transient'],
    ['"pending" (a row not started yet)', 'pending'],
  ])('(6a) alive + reconnect=%s does not relaunch or re-arm', async (_label, verdict) => {
    // Unique to this case (the "transient leaves the counter unchanged" behavior
    // is already pinned by 4c): the working-state defer takes NO recovery action
    // and restart.ts does NOT re-enter scheduleRestart — the tick is the retry
    // driver. This asserts the observable no-op side of the defer contract.
    const KEY = 'defer_9a7_bot'
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    deps.reconnectSession = async (key) => {
      deps.reconnectSessionCalls.push(key)
      return verdict
    }
    initRestart(deps)

    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)

    // Reconnect was attempted, but the defer path leaves the turn undisturbed:
    // no kill, no relaunch.
    expect(deps.reconnectSessionCalls).toEqual([KEY])
    expect(deps.killSessionCalls).toHaveLength(0)
    expect(deps.launchSessionCalls).toHaveLength(0)
    // restart.ts does NOT re-enter scheduleRestart — no pending timer remains;
    // the next health-check tick is the retry driver.
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  test('(6b) repeated reconnect failures never consume the cap (single counting site)', async () => {
    const KEY = 'retry_9a7_bot'
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    // Every reconnect attempt fails (throws → undefined result). Simulate the
    // tick re-driving scheduleRestart many times over.
    deps.reconnectSession = async (key) => {
      deps.reconnectSessionCalls.push(key)
      throw new Error('sendKeys failed')
    }
    initRestart(deps)

    for (let i = 0; i < RESTART_FAILURE_CAP + 3; i++) {
      scheduleRestart(KEY, '/cwd/test')
      await Bun.sleep(WAIT_MS)
    }

    // Reconnect was attempted every time, but the reconnect path never counts a
    // failure, so the cap is never reached despite far more than CAP attempts.
    expect(deps.reconnectSessionCalls.length).toBe(RESTART_FAILURE_CAP + 3)
    expect(getFailureCount(KEY)).toBe(0)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    expect(deps.onCapReachedCalls).toHaveLength(0)
  })

  // -------------------------------------------------------------------------
  // (7) backoff, cap latch and pending timers are per persona
  //     key: capping persona A leaves persona B's state untouched.
  // -------------------------------------------------------------------------

  test('(7) two personas: capping A fires onCapReached once for A; B\'s count, cap latch and pending timer are untouched and B still launches', async () => {
    const A = 'persona_a'
    const B = 'persona_b'
    let bLaunchOk = false
    const deps = makeDeps({
      restartDelay: CAP_BASE_DELAY_S,
      launchSession: async (key) => (key === B ? bLaunchOk : false),
    })
    initRestart(deps)

    // B: one failure on record, then a pending (never-firing) timer.
    await driveFailures(B, '/cwd/b', 1)
    deps.getRestartDelay = () => SLOW_DELAY_S
    scheduleRestart(B, '/cwd/b')
    deps.getRestartDelay = () => CAP_BASE_DELAY_S

    // A: fail to the cap.
    await driveFailures(A, '/cwd/a', RESTART_FAILURE_CAP)

    expect(deps.onCapReachedCalls).toEqual([A])
    expect(getFailureCount(A)).toBe(RESTART_FAILURE_CAP)
    expect(isRestartPendingOrActive(A)).toBe(false)
    // B is exactly as it was: one failure, not at cap, timer still pending.
    expect(getFailureCount(B)).toBe(1)
    expect(isAtCap(B, RESTART_FAILURE_CAP)).toBe(false)
    expect(isRestartPendingOrActive(B)).toBe(true)
    expect(deps.launchSessionCalls.filter((c) => c.key === B)).toHaveLength(1)

    // B still schedules (replacing its pending timer) and launches.
    bLaunchOk = true
    await driveFailures(B, '/cwd/b', 1)
    expect(deps.launchSessionCalls.filter((c) => c.key === B)).toHaveLength(2)
    expect(getFailureCount(B)).toBe(0)
    expect(getFailureCount(A)).toBe(RESTART_FAILURE_CAP)

    // A's cap latch is A's alone: B reaching the cap notifies for B too.
    bLaunchOk = false
    await driveFailures(B, '/cwd/b', RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([A, B])
  })

  // -------------------------------------------------------------------------
  // (8) The relaunch gate at the launch: launchSession answers 'skipped' when
  //     the persona stopped being up after the timer's last `canRestart`
  //     check (the one right after the liveness probe; true here, the
  //     makeDeps default), before the launch. Nothing
  //     was attempted, so the counter, backoff and cap latch are left exactly
  //     as they were. A persona that is not up at either timer check (before
  //     or after the probe) never reaches the kill or the launch: see the
  //     not-up guard block below.
  // -------------------------------------------------------------------------

  const GATED = 'gated_bot'
  test.each<[string, boolean, number, string[]]>([
    ['a failed launch counts: the count reaches the cap and the cap notice fires once', false, RESTART_FAILURE_CAP, [GATED]],
    ['a successful launch resets the count', true, 0, []],
  ])('(8) launchSession=skipped is neither a success nor a failure (no reset, no count, no cap); the next serving restart counts — %s', async (_label, next, count, capCalls) => {
    for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(GATED)
    let outcome: boolean | 'skipped' = 'skipped'
    const deps = makeDeps({ restartDelay: CAP_BASE_DELAY_S, launchSession: async () => outcome })
    initRestart(deps)

    // Two declined restarts: one short of the cap, a counted failure would cap it.
    await driveFailures(GATED, '/cwd/gated', 2)

    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([GATED, GATED])
    expect(deps.killSessionCalls).toEqual([])
    expect(getFailureCount(GATED)).toBe(RESTART_FAILURE_CAP - 1)
    expect(isAtCap(GATED, RESTART_FAILURE_CAP)).toBe(false)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(isRestartPendingOrActive(GATED)).toBe(false)

    // Serving again: the next restart's launch counts as usual.
    outcome = next
    await driveFailures(GATED, '/cwd/gated', 1)

    expect(deps.launchSessionCalls).toHaveLength(3)
    expect(getFailureCount(GATED)).toBe(count)
    expect(deps.onCapReachedCalls).toEqual(capCalls)
  })

  test('(5) no-stacking: second scheduleRestart cancels first pending timer (cancel-and-replace)', async () => {
    const deps = makeDeps({ restartDelay: SLOW_DELAY_S, launchSessionResult: false })
    initRestart(deps)

    scheduleRestart('nostack_bot', '/cwd/test')
    expect(isRestartPendingOrActive('nostack_bot')).toBe(true)

    // A second call cancels the first and replaces it — still one pending timer
    scheduleRestart('nostack_bot', '/cwd/test')
    expect(isRestartPendingOrActive('nostack_bot')).toBe(true)

    // Only one pending timer exists (cancel-and-replace): counter has not changed
    // because no timer has fired yet
    expect(getFailureCount('nostack_bot')).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// a clean exit relaunches fast. Beside a full-delay restart timer,
// `scheduleRestart` arms a clean-exit check that reads the persona's liveness
// once: a row read `ended` (agent-director pause's `/exit`) runs the restart
// then; any other reading, a launch failure on record, a gate that stops it,
// a cancel, or a fast relaunch within session_restart_delay (the loop guard)
// leaves the full delay. The restart timers stay real (Bun's fake timers do
// not fake setTimeout): a full delay of LONG_S never fires during a case, and
// the check is shortened with `_setCleanExitRelaunchDelay` and waited for in
// real time (WAIT_MS), as the file does for its restart timers. The loop
// guard's clock is a fake one (`_setRestartNow`), stepped past the window
// with no wait. `_resetRestartState` restores both.
// ---------------------------------------------------------------------------

describe('a clean exit relaunches at the clean-exit check, not after session_restart_delay', () => {
  const KEY = 'clean_exit_bot'
  const OTHER = 'clean_exit_other_bot'
  const CWD = '/cwd/clean'
  const CHECK_S = 0.01  // the check fires well within WAIT_MS
  const LONG_S = 60     // session_restart_delay's default: never fires during a case, below the backoff ceiling
  let errLines: string[]
  let origConsoleError: typeof console.error

  beforeEach(() => {
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
    _setCleanExitRelaunchDelay(CHECK_S)
  })

  afterEach(() => {
    cancelAllRestartTimers()
    console.error = origConsoleError
  })

  /** Every clean-exit decision line (relaunch, delay stands, loop guard). */
  const isCleanExitLine = (line: string): boolean => /^\[slack\] (?:Session for persona=.* ended cleanly|Clean-exit check for persona=|No clean-exit check for persona=)/.test(line)
  const cleanExitLines = (): string[] => errLines.filter(isCleanExitLine)

  // The literal pins of the clean-exit lines; each `why` the stands line
  // carries is pinned in the tables below, against the whole line.
  test('the clean-exit lines as logged, and the check\'s delay: CLEAN_EXIT_RELAUNCH_DELAY is 3 s', () => {
    expect(CLEAN_EXIT_RELAUNCH_DELAY).toBe(3)
    expect(cleanExitRelaunchLine(KEY, 60)).toBe(
      `[slack] Session for persona=${KEY} ended cleanly (agent-director reads its row ended) — relaunching now instead of in 60s`,
    )
    expect(cleanExitDelayStandsLine(KEY, 60, 'its row does not read ended (dead: the row missing)')).toBe(
      `[slack] Clean-exit check for persona=${KEY}: its row does not read ended (dead: the row missing) — the full 60s restart delay stands`,
    )
    expect(cleanExitLoopGuardLine(KEY, 12, 60, 120)).toBe(
      `[slack] No clean-exit check for persona=${KEY} — its last clean-exit relaunch ran 12s ago, within session_restart_delay (60s); the full 120s restart delay stands (the clean-exit loop guard: at most one clean-exit relaunch per session_restart_delay)`,
    )
  })

  test('a row read ended at the check relaunches then, not after session_restart_delay: one launch, no kill, nothing counted', async () => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED, restartDelay: LONG_S })
    initRestart(deps)

    scheduleRestart(KEY, CWD, 'sid-1')
    expect(deps.isSessionAliveCalls).toEqual([])   // nothing is read at the disconnect itself
    await Bun.sleep(WAIT_MS)

    // The check's read, then the restart work's own probe.
    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([{ key: KEY, cwd: CWD, sessionId: 'sid-1' }])
    expect(cleanExitLines()).toEqual([cleanExitRelaunchLine(KEY, LONG_S)])
    expect(getFailureCount(KEY)).toBe(0)
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  test('two back-to-back full-delay restarts (the MCP close, then a health tick) with the row read ended: the newer replaces the older with its check — two reads (one check, one work probe) and one launch', async () => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED, restartDelay: LONG_S })
    initRestart(deps)

    scheduleRestart(KEY, CWD)
    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)

    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([KEY])
    expect(cleanExitLines()).toEqual([cleanExitRelaunchLine(KEY, LONG_S)])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  // A crash (`missing`, no row) and every other reading but `ended`: the check
  // reads once and leaves the restart timer pending at its full delay (what
  // that timer's work does when it fires is pinned by the rest of the file).
  test.each<[string, LivenessReading, string]>([
    ['missing (a crash or kill)', LIVENESS_READING_DEAD_MISSING, 'its row does not read ended (dead: the row missing)'],
    ['no row (ErrSpawnNotFound; a crash)', LIVENESS_READING_DEAD_NO_ROW, 'its row does not read ended (dead: no row (ErrSpawnNotFound))'],
    ['unknown from ErrSystemInstallDisappeared', LIVENESS_READING_DEAD_INSTALL_GONE, 'its row does not read ended (unknown)'],
    ['dead with no row state', LIVENESS_READING_DEAD, 'its row does not read ended (dead: no row state)'],
    ['live', LIVENESS_READING_LIVE, 'its row does not read ended (live)'],
    ['pending', LIVENESS_READING_PENDING, 'its row does not read ended (pending)'],
    ['unknown', LIVENESS_READING_UNKNOWN, 'its row does not read ended (unknown)'],
  ])('a reading of %s at the check leaves the full delay: one read, no kill, reconnect or launch, one line naming the reading, the restart still pending', async (_label, reading, why) => {
    const deps = makeDeps({ isSessionAliveResult: reading, restartDelay: LONG_S })
    initRestart(deps)

    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)

    expect(deps.isSessionAliveCalls).toEqual([KEY])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(cleanExitLines()).toEqual([cleanExitDelayStandsLine(KEY, LONG_S, why)])
    expect(isRestartPendingOrActive(KEY)).toBe(true)
  })

  // as in the scheduleRestart block's table: a probe
  // that throws at the check is logged as its description (type, safe code,
  // message through `redactSlackLogText`, frames), never the error itself.
  test('isSessionAlive throws at the check with an error carrying fake tokens — one stands line naming its type, code and redacted message; the full delay stands; nothing leaks', async () => {
    const thrown = Object.assign(new Error(`isSessionAlive refused (${sentinelInMessage('msg')})`), {
      code: 'EIO',
      detail: fakeToken(APP_TOKEN_PREFIX, 'detail'),
      note: LEAK_SENTINEL,
    })
    const deps = makeDeps({ restartDelay: LONG_S })
    deps.isSessionAlive = async (key) => { deps.isSessionAliveCalls.push(key); throw thrown }
    initRestart(deps)
    // Every console.error argument kept unformatted (errors whole).
    const errArgs: unknown[][] = []
    console.error = (...args: unknown[]) => { errArgs.push(args) }

    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)

    const lines = errArgs.filter((args) => isCleanExitLine(String(args[0])))
    expect(lines).toEqual([[
      cleanExitDelayStandsLine(KEY, LONG_S, `its row does not read ended (unknown (isSessionAlive failed: ${describeThrownValue(thrown)}))`),
    ]])
    expect(String(lines[0]![0])).toStartWith(
      `[slack] Clean-exit check for persona=${KEY}: its row does not read ended (unknown (isSessionAlive failed: Error code=EIO message="isSessionAlive refused (${REDACTED_SENTINEL_TAIL})" at `,
    )
    expect(deps.isSessionAliveCalls).toEqual([KEY])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(isRestartPendingOrActive(KEY)).toBe(true)
    assertNoLeak({ errArgs })
  })

  test('a fast relaunch that fails counts; each later restart (a failure on record) gets no check and waits its doubled delay, and the cap stops it at RESTART_FAILURE_CAP', async () => {
    // The first restart waits LONG_S, so only its check can launch it. The
    // later ones back off from a small base; every such delay is above the
    // check's own, so only the failure on record keeps the check off.
    const CHECK = 0.002
    const BASE = 0.002
    const laterDelays = Array.from({ length: RESTART_FAILURE_CAP - 1 }, (_, i) => BASE * Math.pow(2, i + 1))
    expect(Math.min(...laterDelays)).toBeGreaterThan(CHECK)
    _setCleanExitRelaunchDelay(CHECK)
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED, restartDelay: LONG_S, launchSessionResult: false })
    initRestart(deps)

    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)
    expect(deps.launchSessionCalls).toHaveLength(1)
    expect(getFailureCount(KEY)).toBe(1)

    deps.getRestartDelay = () => BASE
    for (const delay of laterDelays) {
      scheduleRestart(KEY, CWD)
      await Bun.sleep(delay * 1000 + CAP_MARGIN_MS)
    }

    expect(errLines.filter((l) => l.startsWith(`[slack] Scheduling restart for persona=${KEY} `))).toEqual(
      [LONG_S, ...laterDelays].map((delay) => `[slack] Scheduling restart for persona=${KEY} in ${delay}s (backoff)`),
    )
    // The first restart's check relaunched it; no later restart got a check.
    expect(cleanExitLines()).toEqual([cleanExitRelaunchLine(KEY, LONG_S)])
    // One check read, on the first restart only; every restart's work read once.
    expect(deps.isSessionAliveCalls).toHaveLength(RESTART_FAILURE_CAP + 1)
    expect(deps.launchSessionCalls).toHaveLength(RESTART_FAILURE_CAP)
    expect(getFailureCount(KEY)).toBe(RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([KEY])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  test('loop guard: a restart within session_restart_delay of the last fast relaunch gets no check and keeps the full delay; another persona\'s guard is its own; at the window\'s end a clean exit relaunches fast again', async () => {
    const clock = createFakeClock()
    _setRestartNow(clock.now)
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED, restartDelay: LONG_S })
    initRestart(deps)
    const launched = () => deps.launchSessionCalls.map((c) => c.key)
    const guardLine = (since: number) => cleanExitLoopGuardLine(KEY, since, LONG_S, LONG_S)

    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)
    expect(launched()).toEqual([KEY])                // the first fast relaunch, at virtual time 0

    // The relaunched session exits again 1 s later; OTHER exits cleanly beside it.
    await clock.advance(1_000)
    scheduleRestart(KEY, CWD)
    scheduleRestart(OTHER, CWD)
    await Bun.sleep(WAIT_MS)

    // KEY's restart read nothing and keeps its full delay; OTHER's guard is its own.
    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY, OTHER, OTHER])
    expect(launched()).toEqual([KEY, OTHER])
    expect(isRestartPendingOrActive(KEY)).toBe(true)
    expect(cleanExitLines()).toEqual([cleanExitRelaunchLine(KEY, LONG_S), guardLine(1), cleanExitRelaunchLine(OTHER, LONG_S)])

    // 1 s before the window ends: still no check.
    await clock.advanceTo(LONG_S * 1000 - 1_000)
    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)
    expect(deps.isSessionAliveCalls).toHaveLength(4)
    expect(launched()).toEqual([KEY, OTHER])
    expect(cleanExitLines().slice(3)).toEqual([guardLine(LONG_S - 1)])

    // At the window's end, a clean exit relaunches fast again.
    await clock.advanceTo(LONG_S * 1000)
    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)
    expect(launched()).toEqual([KEY, OTHER, KEY])
    expect(cleanExitLines().slice(4)).toEqual([cleanExitRelaunchLine(KEY, LONG_S)])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  test('a teardown (cancelRestartTimer) forgets the last fast relaunch: a restart inside the window after it still gets its check and relaunches fast', async () => {
    const clock = createFakeClock()
    _setRestartNow(clock.now)
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED, restartDelay: LONG_S })
    initRestart(deps)

    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([KEY])

    await clock.advance(1_000)
    expect(cancelRestartTimer(KEY)).toBe(false)     // no timer pending: the relaunch already ran
    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)

    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY, KEY, KEY])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([KEY, KEY])
    expect(cleanExitLines()).toEqual([cleanExitRelaunchLine(KEY, LONG_S), cleanExitRelaunchLine(KEY, LONG_S)])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  test('the check\'s relaunch runs through the persona\'s serializer: while an earlier operation holds the persona\'s turn its work is submitted and waits, the persona counting as pending or active, and it launches only once released', async () => {
    const serializer = createPersonaSerializer()
    const submitted: string[] = []
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED, restartDelay: LONG_S })
    deps.serialize = (key, op) => { submitted.push(key); return serializer.run(key, op) }
    initRestart(deps)

    // An earlier operation for the persona (a teardown, a bring-up retry's launch) holds its turn.
    let releaseEarlier!: () => void
    const earlier = serializer.run(KEY, () => new Promise<void>((res) => { releaseEarlier = res }))

    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)

    // The check read the row (outside the serializer) and submitted the work, which waits.
    expect(cleanExitLines()).toEqual([cleanExitRelaunchLine(KEY, LONG_S)])
    expect(submitted).toEqual([KEY])
    expect(deps.isSessionAliveCalls).toEqual([KEY])
    expect(deps.launchSessionCalls).toEqual([])
    expect(isRestartPendingOrActive(KEY)).toBe(true)

    releaseEarlier()
    await earlier
    await serializer.whenIdle(KEY)
    await Bun.sleep(1)                               // the timer body releases its active marker

    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([KEY])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  test.each<[string, () => void, boolean]>([
    ['cancelRestartTimer (a teardown)', () => { cancelRestartTimer(KEY) }, false],
    ['cancelAllRestartTimers', () => { cancelAllRestartTimers() }, false],
    ['a newer human-triggered scheduleRestart, which gets no check', () => { scheduleRestart(KEY, CWD, undefined, { humanTrigger: true }) }, true],
  ])('%s clears the check with the timer: no read and no launch at the check', async (_label, cancel, pending) => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED, restartDelay: LONG_S })
    initRestart(deps)

    scheduleRestart(KEY, CWD)
    cancel()
    await Bun.sleep(WAIT_MS)

    expect(deps.isSessionAliveCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(isRestartPendingOrActive(KEY)).toBe(pending)
  })

  // What stops the check before its read, set between the schedule and the
  // check. `change` answers a release for a hold it took.
  const GATE_ERROR = new Error('gate failed')
  test.each<[string, (deps: ReturnType<typeof makeDeps>) => (() => void) | void, string]>([
    ['the persona latched', (deps) => { deps.isLatched = () => true }, 'the persona is latched — no liveness read'],
    ['the persona held on ErrInvalidFlags', (deps) => { deps.isHeld = () => true }, 'the persona is held on ErrInvalidFlags — no liveness read'],
    ['the server shutting down', (deps) => { deps.isShuttingDown = () => true }, 'the server is shutting down — no liveness read'],
    ['the persona no longer up', (deps) => { deps.canRestart = () => false }, 'the persona is not up — no liveness read'],
    ['a launch failure counted while the check waited', () => { recordFailure(KEY) }, 'the persona\'s consecutive launch failure count is 1 — no liveness read'],
    ['a restart work active for the persona (a holdRestartActive hold)', () => holdRestartActive(KEY), 'a restart work is already active for the persona — no liveness read'],
    ['the relaunch gate throwing', (deps) => { deps.canRestart = () => { throw GATE_ERROR } }, `the check failed: ${describeThrownValue(GATE_ERROR)}`],
  ])('%s at the check: no liveness read, one line naming the stop, the full delay stands', async (_label, change, why) => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED, restartDelay: LONG_S })
    initRestart(deps)

    scheduleRestart(KEY, CWD)
    const release = change(deps)
    await Bun.sleep(WAIT_MS)

    expect(deps.isSessionAliveCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(cleanExitLines()).toEqual([cleanExitDelayStandsLine(KEY, LONG_S, why)])
    expect(isRestartPendingOrActive(KEY)).toBe(true)
    release?.()
  })

  test.each<[string, 'cancel' | 'shutdown']>([
    ['the restart is cancelled', 'cancel'],
    ['the server begins to stop', 'shutdown'],
  ])('the check\'s read answers ended after %s meanwhile: no launch', async (_label, change) => {
    let shuttingDown = false
    const read = Promise.withResolvers<LivenessReading>()
    const deps = makeDeps({ restartDelay: LONG_S })
    deps.isShuttingDown = () => shuttingDown
    deps.isSessionAlive = (key) => { deps.isSessionAliveCalls.push(key); return read.promise }
    initRestart(deps)

    scheduleRestart(KEY, CWD)
    await Bun.sleep(WAIT_MS)                         // the check fired; its read is held
    expect(deps.isSessionAliveCalls).toEqual([KEY])

    if (change === 'cancel') cancelRestartTimer(KEY)
    else shuttingDown = true
    read.resolve(LIVENESS_READING_DEAD_ENDED)
    await Bun.sleep(1)

    expect(deps.launchSessionCalls).toEqual([])
    // A cancelled restart ends the check silently; a shutdown is named.
    expect(cleanExitLines()).toEqual(change === 'shutdown' ? [cleanExitDelayStandsLine(KEY, LONG_S, 'the server is shutting down')] : [])
    expect(isRestartPendingOrActive(KEY)).toBe(change === 'shutdown')
  })
})

// ---------------------------------------------------------------------------
// The not-up guard: a persona that is not up (broken,
// or retrying its bring-up) keeps its agent-director row and its running
// instance. `RestartDeps.canRestart` is asked when a restart is scheduled
// (unless restarts are disabled or the server is shutting down), when
// its timer fires (before the liveness probe) and again after the probe
// (before the reconnect or the kill). The case that matters is a restart scheduled while the persona was
// up that fires after it became broken (e.g. Slack refused a token on a
// reopen). The persona's failure count and cap latch are never
// touched by the guard, so an up persona follows today's backoff and cap.
// ---------------------------------------------------------------------------

describe('not-up guard: a persona that is not up is never restarted', () => {
  const KEY = 'notup_bot'
  const OTHER = 'up_bot'
  /** Personas the fake gate answers true for. */
  let up: Set<string>
  /** Every key `canRestart` was asked about, in order. */
  let asked: string[]
  let errLines: string[]
  let origConsoleError: typeof console.error

  const skipLine = (key: string) =>
    `[slack] Skipping restart for persona=${key} — the persona is no longer up; its instance is left as it is`
  const refuseLine = (key: string) =>
    `[slack] Not scheduling restart for persona=${key} — the relaunch gate refused it (the persona is not up, or is no longer in the applied configuration)`
  const linesFor = (key: string, prefix: string) =>
    errLines.filter((l) => l.startsWith(prefix) && l.includes(`persona=${key}`))

  /** makeDeps with `canRestart` answering from `up` and recording each key asked. */
  function makeGatedDeps(opts: DepsOpts = {}): ReturnType<typeof makeDeps> {
    const deps = makeDeps({ restartDelay: CAP_BASE_DELAY_S, ...opts })
    deps.canRestart = (key) => {
      asked.push(key)
      return up.has(key)
    }
    return deps
  }

  /** Wait out the timer `scheduleRestart(key)` armed from the key's current failure count. */
  async function waitForTimer(key: string): Promise<void> {
    await Bun.sleep(Math.min(CAP_BASE_DELAY_S * Math.pow(2, getFailureCount(key)), 900) * 1000 + CAP_MARGIN_MS)
  }

  beforeEach(() => {
    up = new Set([KEY, OTHER])
    asked = []
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
  })

  test.each<[string, LivenessReading]>([
    ['its session dead (the relaunch branch)', LIVENESS_READING_DEAD],
    ['its session alive (the reconnect branch)', LIVENESS_READING_LIVE],
  ])('a restart scheduled while up, whose persona is no longer up when the timer fires, probes, reconnects, kills and launches nothing; its count and cap latch are unchanged; the skip is logged — %s', async (_label, reading) => {
    // One failure short of the cap: a counted failure would cap and notify.
    for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(KEY)
    const deps = makeGatedDeps({ isSessionAliveResult: reading, launchSessionResult: false })
    initRestart(deps)

    scheduleRestart(KEY, '/cwd/notup')
    expect(isRestartPendingOrActive(KEY)).toBe(true)
    expect(linesFor(KEY, '[slack] Scheduling restart')).toHaveLength(1)

    // The persona stops being up before the timer fires.
    up.delete(KEY)
    await waitForTimer(KEY)

    // Asked once when scheduled (up) and once when the timer fired (not up).
    expect(asked).toEqual([KEY, KEY])
    expect(deps.isSessionAliveCalls).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(KEY)).toBe(RESTART_FAILURE_CAP - 1)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(errLines.filter((l) => l === skipLine(KEY))).toHaveLength(1)
    expect(linesFor(KEY, '[slack] Relaunching session')).toEqual([])

    // Up again: the next restart runs as today, and its failed launch is the
    // one that reaches the cap, since the guard left the count as it was.
    up.add(KEY)
    scheduleRestart(KEY, '/cwd/notup')
    await waitForTimer(KEY)
    expect(deps.isSessionAliveCalls).toEqual([KEY])
    if (reading === LIVENESS_READING_LIVE) {
      expect(deps.reconnectSessionCalls).toEqual([KEY])
      expect(deps.launchSessionCalls).toEqual([])
      expect(getFailureCount(KEY)).toBe(RESTART_FAILURE_CAP - 1)
    } else {
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([KEY])
      expect(getFailureCount(KEY)).toBe(RESTART_FAILURE_CAP)
      expect(deps.onCapReachedCalls).toEqual([KEY])
    }
  })

  test.each<[string, LivenessReading]>([
    ['the probe answers dead (the relaunch branch)', LIVENESS_READING_DEAD],
    ['the probe answers alive and disconnected (the reconnect branch)', LIVENESS_READING_LIVE],
    ['the probe answers unknown (the not-up skip comes first, so the arm hook is not called)', LIVENESS_READING_UNKNOWN],
  ])('the persona stops being up while the liveness probe is pending: once the probe settles nothing is reconnected, killed or launched; its count and cap latch are unchanged; the skip is logged once — %s', async (_label, reading) => {
    // One failure short of the cap: a counted failure would cap and notify.
    for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(KEY)
    const deps = makeGatedDeps({ launchSessionResult: false })
    // Hold the probe open until the test settles it.
    let settleProbe!: () => void
    const probeEntered = new Promise<void>((entered) => {
      deps.isSessionAlive = (key) => {
        deps.isSessionAliveCalls.push(key)
        entered()
        return new Promise<LivenessReading>((res) => { settleProbe = () => res(reading) })
      }
    })
    initRestart(deps)

    scheduleRestart(KEY, '/cwd/notup')
    await probeEntered

    // Up at scheduling and when the timer fired, so the probe ran.
    expect(asked).toEqual([KEY, KEY])
    expect(deps.isSessionAliveCalls).toEqual([KEY])
    expect(isRestartPendingOrActive(KEY)).toBe(true)

    // The persona stops being up mid-probe; then the probe answers.
    up.delete(KEY)
    settleProbe()
    await Bun.sleep(WAIT_MS)

    // Asked a third time after the probe (not up): it returned there.
    expect(asked).toEqual([KEY, KEY, KEY])
    expect(deps.isSessionAliveCalls).toEqual([KEY])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(KEY)).toBe(RESTART_FAILURE_CAP - 1)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(errLines.filter((l) => l === skipLine(KEY))).toHaveLength(1)
    expect(linesFor(KEY, '[slack] Session alive but disconnected')).toEqual([])
    expect(linesFor(KEY, '[slack] Relaunching session')).toEqual([])
  })

  test.each<[string, { humanTrigger?: boolean } | undefined]>([
    ['a disconnect or health-check restart', undefined],
    ['the human trigger', { humanTrigger: true }],
  ])('scheduleRestart for a persona that is not up arms no timer and touches nothing, however often it is asked; each refusal is logged — %s', async (_label, opts) => {
    up.delete(KEY)
    recordFailure(KEY)
    const deps = makeGatedDeps({ launchSessionResult: false })
    initRestart(deps)

    // More requests than the cap: none may count toward it.
    const REQUESTS = RESTART_FAILURE_CAP + 1
    for (let i = 0; i < REQUESTS; i++) {
      scheduleRestart(KEY, '/cwd/notup', undefined, opts)
      expect(isRestartPendingOrActive(KEY)).toBe(false)
    }
    await waitForTimer(KEY)

    expect(asked).toEqual(Array(REQUESTS).fill(KEY))
    expect(errLines.filter((l) => l === refuseLine(KEY))).toHaveLength(REQUESTS)
    expect(linesFor(KEY, '[slack] Scheduling restart')).toEqual([])
    expect(deps.isSessionAliveCalls).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(KEY)).toBe(1)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  test('with restarts disabled (delay 0) the gate is not asked and the disabled line is the only one', async () => {
    up.delete(KEY)
    const deps = makeGatedDeps({ restartDelay: 0 })
    initRestart(deps)

    scheduleRestart(KEY, '/cwd/notup')

    expect(asked).toEqual([])
    expect(errLines).toEqual([`[slack] Auto-restart disabled (delay=0) — skipping restart for persona=${KEY}`])
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })

  test('during shutdown (every bring-up cancelled, so no persona is up) an MCP stream abort\'s scheduleRestart arms no timer and does not ask the gate; the shutdown skip is the only line, never the not-up refusal', async () => {
    // Graceful shutdown cancels the bring-up controller before the HTTP
    // server's stop aborts every MCP stream: the gate would answer false.
    up.clear()
    recordFailure(KEY)
    const deps = makeGatedDeps({ isShuttingDown: true, launchSessionResult: false })
    initRestart(deps)

    scheduleRestart(KEY, '/cwd/notup')
    scheduleRestart(OTHER, '/cwd/up', undefined, { humanTrigger: true })
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(isRestartPendingOrActive(OTHER)).toBe(false)
    await waitForTimer(KEY)

    expect(asked).toEqual([])
    expect(errLines).toEqual([
      `[slack] Skipping restart — server is shutting down (persona=${KEY})`,
      `[slack] Skipping restart — server is shutting down (persona=${OTHER})`,
    ])
    expect(deps.isSessionAliveCalls).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(KEY)).toBe(1)
    expect(getFailureCount(OTHER)).toBe(0)
    expect(deps.onCapReachedCalls).toEqual([])
  })

  test('an up persona beside a not-up one restarts exactly as today — relaunched (no kill for its dead reading), each failure counted, the cap reached and notified once — while the not-up one\'s pending restart does nothing', async () => {
    const deps = makeGatedDeps({ launchSessionResult: false })
    initRestart(deps)

    // KEY's restart is scheduled while it is up; it stops being up before it fires.
    scheduleRestart(KEY, '/cwd/notup')
    up.delete(KEY)

    await driveFailures(OTHER, '/cwd/up', RESTART_FAILURE_CAP)

    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual(Array(RESTART_FAILURE_CAP).fill(OTHER))
    expect(deps.launchSessionCalls.every((c) => c.cwd === '/cwd/up')).toBe(true)
    expect(getFailureCount(OTHER)).toBe(RESTART_FAILURE_CAP)
    expect(isAtCap(OTHER, RESTART_FAILURE_CAP)).toBe(true)
    expect(deps.onCapReachedCalls).toEqual([OTHER])
    expect(isRestartPendingOrActive(OTHER)).toBe(false)

    expect(deps.isSessionAliveCalls.filter((k) => k === KEY)).toEqual([])
    expect(getFailureCount(KEY)).toBe(0)
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(errLines.filter((l) => l === skipLine(KEY))).toHaveLength(1)
    expect(errLines.filter((l) => l === skipLine(OTHER) || l === refuseLine(OTHER))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The not-up guard through the real gate and the real adapters.
// `canRestart` is the server's relaunch gate (`createPersonaRelaunchGate` over
// a fake connection status and bring-up outcome), and the liveness probe,
// reconnect, kill and launch are the real adapters over one stub
// agent-director client, so "left alone" is observed as no agent-director
// call of any kind for that persona's instance.
// ---------------------------------------------------------------------------

describe('not-up guard through the real relaunch gate and adapters: no agent-director call for a persona that is not up', () => {
  let dir: string
  let config: PersonaConfig
  let a: Persona
  let b: Persona
  /** The fake connection manager's status per persona key. */
  let statuses: Map<string, PersonaConnectionStatus>
  /** Keys whose bring-up outcome is `up` (the bring-up controller's query). */
  let outcomesUp: Set<string>
  /** Keys in the applied persona set (the bring-up controller's live `isApplied`). */
  let applied: Set<string>
  /** Keys `onCapReached` was called for. */
  let capCalls: string[]
  let gateLines: string[]
  let statusCalls: StatusParams[]
  let sendKeysCalls: SendKeysParams[]
  let killCalls: KillParams[]
  let deleteCalls: StubDeleteParams[]
  let spawnCalls: SpawnParams[]
  let findMissingCalls: FindMissingParams[]
  /** The stub's `status` answer per call; a case may replace it. */
  let rowStatus: (p: StatusParams) => StatusResult | Error
  let errLines: string[]
  let origConsoleError: typeof console.error

  const UP: PersonaConnectionStatus = { state: 'up', identity: { botUserId: 'U0GUARD', botId: 'B0GUARD' } }
  const REFUSED = { kind: 'credentials-refused' } as never

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-notup-'))
    // A 1 ms poll, so a launch through the real adapter polls its row in 1 ms steps.
    config = makeMultiPersonaConfig([{ name: 'alpha_bot' }, { name: 'beta_bot' }], dir, { agent_director_poll_interval_ms: 1 })
    ;[a, b] = config.personas as [Persona, Persona]
    statuses = new Map([[a.key, UP], [b.key, UP]])
    outcomesUp = new Set([a.key, b.key])
    applied = new Set([a.key, b.key])
    installAppliedLookup(() => config, key => applied.has(key))
    capCalls = []
    gateLines = []
    statusCalls = []
    sendKeysCalls = []
    killCalls = []
    deleteCalls = []
    spawnCalls = []
    findMissingCalls = []
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }

    // A's row is gone (a restart would kill and relaunch it); B's is live and
    // idle (a restart reconnects it).
    rowStatus = (p) => (p.instance_id === personaInstanceId(a.key) ? errSpawnNotFound() : cannedStatusResult({ state: 'waiting' }))
    const stub = makeStubClient({
      statusFn: (p) => rowStatus(p),
      statusCalls,
      sendKeysCalls,
      killCalls,
      deleteCalls,
      spawnCalls,
      findMissingCalls,
    })
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    setSessionNotifier(() => {})
    _resetFindMissingMemo()
  })

  afterEach(async () => {
    cancelAllRestartTimers()
    console.error = origConsoleError
    await forgetLaunchRecords()
    resetClientForTests()
    _resetOutageState()
    setSessionNotifier(undefined)
    _resetFindMissingMemo()
    _resetSpawnHomeDir()

    rmSync(dir, { recursive: true, force: true })
  })

  function makeRealDeps(): RestartDeps {
    for (const persona of config.personas) observeRunningAgentRow(persona.key, cannedGetResult({ instance_id: personaInstanceId(persona.key) }))
    const gate = createPersonaRelaunchGate(
      { status: (key) => statuses.get(key) },
      (line) => { gateLines.push(line) },
      { isUp: (key) => outcomesUp.has(key), isApplied: (key) => applied.has(key) },
    )
    return {
      canRestart: gate,
      runningAgentProfile: runningAgentProfileOf,
      isSessionAlive: _buildIsSessionAliveAdapter(() => config),
      isSessionConnected: () => false,
      reconnectSession: _buildReconnectSessionAdapter(),
      killSession: _buildKillSessionAdapter(),
      launchSession: (key) => launchPersonaSession(key, config, { canLaunch: gate }),
      getRestartDelay: () => CAP_BASE_DELAY_S,
      isShuttingDown: () => false,
      onCapReached: (key) => { capCalls.push(key) },
    }
  }

  const callsFor = (calls: Array<StatusParams | SendKeysParams>, p: Persona) =>
    calls.filter((c) => c.instance_id === personaInstanceId(p.key))

  test.each<[string, () => void, string]>([
    // The gate names the reason: the connection when it is not serving, the
    // bring-up when the connection is serving but the outcome is not `up`.
    ['Slack refused its token on a reopen (connection broken)', () => { statuses.set(a.key, { state: 'broken', phase: 'reopen', outcome: REFUSED }) }, 'its Slack connection is broken'],
    ['its bring-up outcome stopped being up (connection still up)', () => { outcomesUp.delete(a.key) }, 'its bring-up has not succeeded'],
  ])('A\'s restart, scheduled while up, fires after %s: A gets no status, send-keys, kill, delete, find-missing or spawn call and no count; B beside it is probed and reconnected as today', async (_label, flip, reason) => {
    recordFailure(a.key)
    connectRestartOnEnter(b.key, b.working_directory)
    initRestart(makeRealDeps())

    scheduleRestart(a.key, a.working_directory)
    scheduleRestart(b.key, b.working_directory)
    expect(isRestartPendingOrActive(a.key)).toBe(true)
    flip()
    await Bun.sleep(WAIT_MS)

    // Nothing reached agent-director for A: no probe, no `/mcp reconnect`, and
    // (for anyone) no kill, delete, spawn or find-missing sweep.
    expect(callsFor(statusCalls, a)).toEqual([])
    expect(callsFor(sendKeysCalls, a)).toEqual([])
    expect(killCalls).toEqual([])
    expect(deleteCalls).toEqual([])
    expect(spawnCalls).toEqual([])
    expect(findMissingCalls).toEqual([])
    expect(getFailureCount(a.key)).toBe(1)
    expect(isRestartPendingOrActive(a.key)).toBe(false)
    expect(gateLines).toEqual([`[slack] persona=${a.key}: not relaunched — ${reason}; eligible again once it is up`])
    expect(errLines).toContain(`[slack] Skipping restart for persona=${a.key} — the persona is no longer up; its instance is left as it is`)

    // B: the liveness probe and the reconnect adapter's probe, then one
    // `/mcp reconnect`; never killed or respawned.
    expect(callsFor(statusCalls, b)).toHaveLength(2)
    expect(callsFor(sendKeysCalls, b)).toHaveLength(2)
    expect(getFailureCount(b.key)).toBe(0)
  })

  // from a confirmed apply's step 1 on, a key outside the
  // applied set is never restarted, even while its connection still serves and
  // its bring-up outcome is still `up` (until its teardown). The applied check
  // lives in the relaunch gate (`canRestart`), so RestartDeps is unchanged.
  // A refused request logs the gate's removal line (once per persona) and
  // restart.ts's own "Not scheduling restart" line (per request; its wording
  // names both reasons the gate can refuse, PM N5).
  const removedLine = (key: string) => `[slack] persona=${key}: not relaunched — it is no longer in the applied configuration`
  const refuseLine = (key: string) =>
    `[slack] Not scheduling restart for persona=${key} — the relaunch gate refused it (the persona is not up, or is no longer in the applied configuration)`

  test.each<[string, { humanTrigger?: boolean } | undefined]>([
    ['a disconnect or health-check restart', undefined],
    ['the human trigger', { humanTrigger: true }],
  ])('scheduleRestart for a key outside the applied set, still up and serving, arms no timer and makes no agent-director call; the gate logs the removal once; B, still applied, restarts as before — %s', async (_label, opts) => {
    recordFailure(a.key)
    applied.delete(a.key)
    connectRestartOnEnter(b.key, b.working_directory)
    initRestart(makeRealDeps())

    scheduleRestart(a.key, a.working_directory, undefined, opts)
    expect(isRestartPendingOrActive(a.key)).toBe(false)
    scheduleRestart(a.key, a.working_directory, undefined, opts)
    expect(isRestartPendingOrActive(a.key)).toBe(false)
    scheduleRestart(b.key, b.working_directory, undefined, opts)
    expect(isRestartPendingOrActive(b.key)).toBe(true)
    await Bun.sleep(WAIT_MS)

    expect(callsFor(statusCalls, a)).toEqual([])
    expect(callsFor(sendKeysCalls, a)).toEqual([])
    expect(killCalls).toEqual([])
    expect(deleteCalls).toEqual([])
    expect(spawnCalls).toEqual([])
    expect(findMissingCalls).toEqual([])
    expect(getFailureCount(a.key)).toBe(1)
    expect(capCalls).toEqual([])
    expect(gateLines).toEqual([removedLine(a.key)])
    expect(errLines.filter((l) => l === refuseLine(a.key))).toHaveLength(2)
    expect(errLines.filter((l) => l.startsWith('[slack] Scheduling restart'))).toEqual([
      expect.stringContaining(`persona=${b.key} `),
    ])

    // Control: B is probed and reconnected exactly as today.
    expect(callsFor(statusCalls, b)).toHaveLength(2)
    expect(callsFor(sendKeysCalls, b)).toHaveLength(2)
    expect(getFailureCount(b.key)).toBe(0)
    expect(isRestartPendingOrActive(b.key)).toBe(false)
  })

  test('a restart armed while A is applied, whose key then leaves the applied set (still up and serving), fires with no probe, reconnect, kill or launch; its count and cap latch are unchanged and no cap notice is raised; B, still applied, restarts as before', async () => {
    // One failure short of the cap: a counted failure would cap and notify.
    for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(a.key)
    connectRestartOnEnter(b.key, b.working_directory)
    initRestart(makeRealDeps())

    scheduleRestart(a.key, a.working_directory)
    scheduleRestart(b.key, b.working_directory)
    expect(isRestartPendingOrActive(a.key)).toBe(true)
    expect(gateLines).toEqual([])

    // Step 1 of a confirmed apply removes A; its connection and outcome stay up.
    applied.delete(a.key)
    await Bun.sleep(WAIT_MS)

    expect(callsFor(statusCalls, a)).toEqual([])
    expect(callsFor(sendKeysCalls, a)).toEqual([])
    expect(killCalls).toEqual([])
    expect(deleteCalls).toEqual([])
    expect(spawnCalls).toEqual([])
    expect(findMissingCalls).toEqual([])
    expect(getFailureCount(a.key)).toBe(RESTART_FAILURE_CAP - 1)
    expect(isAtCap(a.key, RESTART_FAILURE_CAP)).toBe(false)
    expect(capCalls).toEqual([])
    expect(isRestartPendingOrActive(a.key)).toBe(false)
    expect(gateLines).toEqual([removedLine(a.key)])
    expect(errLines.filter((l) => l === `[slack] Skipping restart for persona=${a.key} — the persona is no longer up; its instance is left as it is`)).toHaveLength(1)
    expect(errLines.filter((l) => l.startsWith('[slack] Relaunching session'))).toEqual([])

    // Control: B is probed and reconnected exactly as today.
    expect(callsFor(statusCalls, b)).toHaveLength(2)
    expect(callsFor(sendKeysCalls, b)).toHaveLength(2)
    expect(getFailureCount(b.key)).toBe(0)
  })

  // the clean-exit check asks the relaunch gate again before its
  // liveness read, so a key that left the applied set while its full-delay
  // restart waited gets no read and no launch from the check.
  test('both rows read ended; A leaves the applied set before the clean-exit checks fire — A gets no status, kill or spawn call and keeps its full delay; B, still applied, relaunches at its check through the real launch adapter', async () => {
    const LONG_S = 60
    const instanceOf = (p: Persona) => personaInstanceId(p.key)
    const idsFor = <T extends { instance_id?: unknown }>(list: T[], p: Persona): T[] =>
      list.filter((c) => c.instance_id === instanceOf(p))
    // Each row reads ended (a clean exit) until its persona is spawned again.
    rowStatus = (p) => (spawnCalls.some((s) => s.instance_id === p.instance_id) ? cannedStatusResult({ state: 'waiting' }) : cannedStatusResult({ state: 'ended' }))
    mkdirSync(b.working_directory, { recursive: true })
    _setSpawnHomeDir(dir)
    setCscbServerLabelValue(cscbServerLabelValue(realpathSync(dir)))

    _setCleanExitRelaunchDelay(0.01)
    const deps = makeRealDeps()
    deps.getRestartDelay = () => LONG_S
    initRestart(deps)

    scheduleRestart(a.key, a.working_directory)
    scheduleRestart(b.key, b.working_directory)
    // Step 1 of a confirmed apply removes A; its connection and outcome stay up.
    applied.delete(a.key)
    // A bounded 1 ms poll for B's launch through the real spawnForPersona.
    const deadline = Date.now() + 2_000
    while (isRestartPendingOrActive(b.key) && Date.now() < deadline) await Bun.sleep(1)

    // A: nothing reached agent-director; the gate refused it at the check, and its full delay stands.
    expect(idsFor(statusCalls, a)).toEqual([])
    expect(idsFor(sendKeysCalls, a)).toEqual([])
    expect(idsFor(killCalls, a)).toEqual([])
    expect(idsFor(spawnCalls, a)).toEqual([])
    expect(deleteCalls).toEqual([])
    expect(gateLines).toEqual([removedLine(a.key)])
    expect(errLines.filter((l) => l.startsWith(`[slack] Clean-exit check for persona=${a.key}:`))).toEqual([
      cleanExitDelayStandsLine(a.key, LONG_S, 'the persona is not up — no liveness read'),
    ])
    expect(isRestartPendingOrActive(a.key)).toBe(true)
    expect(getFailureCount(a.key)).toBe(0)

    // B: read ended at its check and relaunched then, with no kill.
    expect(errLines).toContain(cleanExitRelaunchLine(b.key, LONG_S))
    expect(idsFor(killCalls, b)).toEqual([])
    expect(idsFor(spawnCalls, b)).toHaveLength(1)
    expect(isRestartPendingOrActive(b.key)).toBe(false)
    expect(getFailureCount(b.key)).toBe(0)
    expect(capCalls).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Restart cap notice — `onCapReached` calls the session
// manager's `notifyRestartCapReached`, which goes through the real per-persona
// notifier installed with `setSessionNotifier`. Each persona has its own stub
// Slack, so the post's client, destination and text are all observable.
// ---------------------------------------------------------------------------

describe('restart cap notice goes to the persona destination', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-cap-notice-'))
  })

  afterEach(() => {
    setSessionNotifier(undefined)
    rmSync(dir, { recursive: true, force: true })
  })

  /**
   * Two personas and the real notifier over one stub Slack each, installed
   * with `setSessionNotifier`. A's destination is its second channel, so a
   * post to "the channel" (its first) is distinguishable from a post to the
   * destination.
   */
  function setupCapNotice(alphaDestination: Pick<Persona, 'dm' | 'permission_prompts'> = {
    dm: { enabled: false },
    permission_prompts: 'C0ALPHAPR',
  }): { a: Persona; b: Persona; h: NotifierHarness; bodies: string[] } {
    const config = makeMultiPersonaConfig([
      {
        name: 'Alpha Bot',
        channels: [{ id: 'C0ALPHA01', delivery: 'all' }, { id: 'C0ALPHAPR', delivery: 'all' }],
        ...alphaDestination,
      },
      { name: 'beta_bot' },
    ], dir)
    const [a, b] = config.personas as [Persona, Persona]
    const h = makeNotifierHarness(config)
    // The notice bodies the session manager raised, in order.
    const bodies: string[] = []
    setSessionNotifier((key, text, options) => {
      bodies.push(text)
      return h.notifier.notify(key, text, options)
    })
    return { a, b, h, bodies }
  }

  const DM_CONTACT = 'U0ALPHADM'

  /** Let the fire-and-forget cap notice post settle. */
  async function settleNotices(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  test.each([
    {
      label: 'A\'s permission_prompts channel',
      destination: { dm: { enabled: false }, permission_prompts: 'C0ALPHAPR' },
      channel: 'C0ALPHAPR',
      methods: ['chat.postMessage'],
    },
    {
      // DM destination: the DM with A's contact, opened on A's
      // client, posted to the returned D… conversation (never the user ID).
      label: 'A\'s DM with its contact',
      destination: { dm: { enabled: true, contact: DM_CONTACT }, permission_prompts: 'dm' },
      channel: stubOpenedDmId(DM_CONTACT),
      methods: ['conversations.open', 'chat.postMessage'],
    },
  ] as Array<{ label: string; destination: Pick<Persona, 'dm' | 'permission_prompts'>; channel: string; methods: StubWebMethod[] }>)(
    'cap for persona A posts exactly one notice on A\'s client to $label, naming A; nothing on B',
    async ({ destination, channel, methods }) => {
      const { a, b, h, bodies } = setupCapNotice(destination)

      const deps = makeDeps({
        restartDelay: CAP_BASE_DELAY_S,
        launchSessionResult: false,
        onCapReached: notifyRestartCapReached,
      })
      initRestart(deps)

      await driveFailures(a.key, a.working_directory, RESTART_FAILURE_CAP)
      await settleNotices()

      expect(deps.onCapReachedCalls).toEqual([a.key])
      const posts = h.posts(a.key)
      expect(posts).toEqual([{ channel, text: expect.any(String), metadata: SERVER_POST_METADATA }])
      expect(h.stub(a.key).web.callLog.map((c) => c.method)).toEqual(methods)
      if (destination.permission_prompts === 'dm') {
        expect(h.stub(a.key).calls.conversationsOpen).toEqual([{ users: DM_CONTACT }])
      }
      expect(h.stub(b.key).callLog).toEqual([])
      expect(h.logs).toEqual([])

      // The same text for either destination: the persona reference + the raised body.
      expect(bodies).toHaveLength(1)
      const text = posts[0]!.text
      expect(text).toBe(formatPersonaNotice(a, bodies[0]!))
      expect(text.startsWith(`Persona ${renderPersonaRef(a.name, a.key)}: `)).toBe(true)
      expect(text).toContain('`SpawnCapReached`')
      expect(text).not.toMatch(/this channel/i)
      for (const id of ['C0ALPHA01', 'C0ALPHAPR', channel, DM_CONTACT]) expect(text).not.toContain(id)
    },
  )

  test('a further failed re-attempt after the cap was reached and notified does not notify again (PM N7)', async () => {
    const { a, b, h } = setupCapNotice()

    const deps = makeDeps({
      restartDelay: CAP_BASE_DELAY_S,
      launchSessionResult: false,
      onCapReached: notifyRestartCapReached,
    })
    initRestart(deps)

    await driveFailures(a.key, a.working_directory, RESTART_FAILURE_CAP)
    await settleNotices()
    expect(deps.onCapReachedCalls).toEqual([a.key])
    expect(h.posts(a.key)).toHaveLength(1)

    // An explicit re-attempt (e.g. an inbound message) while capped fails again:
    // the failure is counted, but the once-per-episode latch holds.
    await driveFailures(a.key, a.working_directory, 1)
    await settleNotices()

    expect(deps.launchSessionCalls.filter((c) => c.key === a.key)).toHaveLength(RESTART_FAILURE_CAP + 1)
    expect(getFailureCount(a.key)).toBe(RESTART_FAILURE_CAP + 1)
    expect(deps.onCapReachedCalls).toEqual([a.key])
    expect(h.posts(a.key)).toHaveLength(1)
    expect(h.posts(b.key)).toHaveLength(0)
    expect(h.logs).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Escalate-dead internal recovery (component)
//
// The fake-deps tests above inject a fake `reconnectSession` that returns
// 'escalate-dead' directly, so they never touch the real adapter or the
// session-manager sweep wrapper. This block instead composes the REAL
// `_buildReconnectSessionAdapter` as the injected `deps.reconnectSession`, wired
// to a single stub AD client via setClientForTests + initOutageState. That is
// the seam component demands: a dead-tmux verdict driven through the stub's
// send-keys failures ('dead-session' → 'escalate-dead') must fire CSCB's OWN
// memoized reconcileMissingSweep (observed as exactly one findMissing call — the
// external ~/startup/find-missing-loop.sh is absent by construction, never
// referenced here). The restart run then probes liveness again: once
// that sweep has (in production) reconciled the frozen `working` row to
// `missing`, the re-probe reads it dead and the same run relaunches it, with
// no kill for a row just read `missing`; while the
// row still reads alive, the run relaunches nothing and a SUBSEQUENT tick
// that sees the session dead does.
//
// Seams only: the reconnect is one send-keys through the stub, with no tmux
// server start and no retry, so no live tmux/fleet is ever
// touched. The findMissing memo is reset per test so the call count is
// deterministic (the TTL setter alone does not clear the memo).
// ---------------------------------------------------------------------------

describe('escalate-dead internal recovery via real adapter', () => {
  /**
   * Build restart deps whose `reconnectSession` is the REAL adapter, plus a
   * mutable liveness reading so a test can flip it between simulated ticks.
   * The stub client is shared by the adapter's status probe and reconnectMcp's
   * send-keys (both flow through withOutageDetection's getClient), and its
   * findMissing capture is the observable seam for "the sweep ran".
   */
  function makeRealAdapterDeps(): {
    deps: RestartDeps & {
      killSessionCalls: string[]
      launchSessionCalls: string[]
    }
    findMissingCalls: FindMissingParams[]
    statusCalls: StatusParams[]
    sendKeysCalls: SendKeysParams[]
    setAlive: (v: LivenessReading) => void
  } {
    let alive: LivenessReading = LIVENESS_READING_LIVE
    const killSessionCalls: string[] = []
    const launchSessionCalls: string[] = []
    const findMissingCalls: FindMissingParams[] = []
    const statusCalls: StatusParams[] = []
    const sendKeysCalls: SendKeysParams[] = []

    // Non-working status → adapter falls through to the reconnect; one
    // ErrTmuxSendKeys on send-keys → 'dead-session' (`tmux-gone`) at once →
    // adapter maps to 'escalate-dead' and fires the internal sweep.
    const stub = makeStubClient({
      statusFn: () => (cannedStatusResult({ state: 'waiting' })),
      statusCalls,
      sendKeysError: errTmuxSendKeys(),
      sendKeysCalls,
      findMissingCalls,
    })
    _resetOutageState()
    initOutageState({
      notify: () => {},
      getClient: () => stub as unknown as Client,
    })
    setClientForTests(stub as unknown as Client)

    // The adapter resolves the instance ID from the persona key alone
    // — here the persona key C_DEADTMUX.
    const reconnectSession = _buildReconnectSessionAdapter()

    const deps: RestartDeps & { killSessionCalls: string[]; launchSessionCalls: string[] } = {
      killSessionCalls,
      launchSessionCalls,
      canRestart: () => true,
      runningAgentProfile: () => CLAUDE_PROFILE,
      async isSessionAlive() { return alive },
      isSessionConnected() { return false },
      reconnectSession,
      async killSession(key) { killSessionCalls.push(key); return KILL_SUCCEEDED },
      async launchSession(key) { launchSessionCalls.push(key); return true },
      getRestartDelay: () => FAST_DELAY_S,
      isShuttingDown: () => false,
      onCapReached: () => {},
    }
    return { deps, findMissingCalls, statusCalls, sendKeysCalls, setAlive: (v: LivenessReading) => { alive = v } }
  }

  beforeEach(() => {
    _resetFindMissingMemo()
  })

  afterEach(() => {
    resetClientForTests()
    _resetOutageState()
    _resetFindMissingMemo()
  })

  test('tick 1: alive+dead-tmux verdict fires exactly one internal findMissing sweep; the re-probe still reads alive (no kill/relaunch); tick 2: the row read missing → a relaunch with no kill', async () => {
    const KEY = 'C_DEADTMUX'
    const { deps, findMissingCalls, statusCalls, sendKeysCalls, setAlive } = makeRealAdapterDeps()
    initRestart(deps)

    // --- Tick 1: row still looks alive; the real adapter runs reconnectMcp,
    // which returns 'dead-session' → 'escalate-dead', firing the internal sweep.
    setAlive(LIVENESS_READING_LIVE)
    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)

    // The existing memoized sweep ran exactly once — this is CSCB's own recovery,
    // not the external loop (absent by construction). The liveness re-probe
    // that follows the escalate-dead verdict still reads alive here (the
    // sweep did not reconcile the row), so this tick takes NO relaunch action.
    expect(findMissingCalls).toHaveLength(1)
    expect(deps.killSessionCalls).toHaveLength(0)
    expect(deps.launchSessionCalls).toHaveLength(0)
    // Single counting site: escalate-dead never records a failure.
    expect(getFailureCount(KEY)).toBe(0)
    expect(isAtCap(KEY, RESTART_FAILURE_CAP)).toBe(false)
    // The adapter's AD calls address the persona's cscb_<key> instance: one
    // status probe, then exactly one send-keys reconnect (no second try).
    expect(statusCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(KEY)])
    expect(sendKeysCalls.map((c) => c.instance_id)).toEqual(['cscb_C_DEADTMUX'])

    // --- Tick 2: the row has since been reconciled to `missing`, so the next
    // tick observes the session dead. The relaunch branch runs, with no kill
    // for a row just read `missing`.
    // Reset the memo so this tick's semantics don't depend on the prior sweep's
    // TTL — we are simulating a LATER tick past the memo window.
    _resetFindMissingMemo()
    setAlive(LIVENESS_READING_DEAD_MISSING)
    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)

    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([KEY])
    // Tick 2 found the session dead at its first probe: no reconnect, so still one send-keys.
    expect(sendKeysCalls).toHaveLength(1)
  })

  test('the sweep reconciles the row before the re-probe → the same run relaunches once, with no kill (the read voids the GONE verdict) and no second relaunch', async () => {
    const KEY = 'C_DEADTMUX'
    const { deps, findMissingCalls, sendKeysCalls } = makeRealAdapterDeps()
    // The row reads alive until the sweep has run and `missing` after it (what
    // AD does for a row whose tmux session is gone).
    deps.isSessionAlive = async () => (findMissingCalls.length === 0 ? LIVENESS_READING_LIVE : LIVENESS_READING_DEAD_MISSING)
    initRestart(deps)

    scheduleRestart(KEY, '/cwd/test')
    await Bun.sleep(WAIT_MS)

    // 'dead-session' → 'escalate-dead': the one send-keys reconnect answered
    // GONE and the sweep ran once; the re-probe read the row `missing`, which
    // voids the GONE-based verdict, so this one run relaunched
    // it with no kill and armed nothing further.
    expect(sendKeysCalls).toHaveLength(1)
    expect(findMissingCalls).toHaveLength(1)
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([KEY])
    expect(getFailureCount(KEY)).toBe(0)
    expect(isRestartPendingOrActive(KEY)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// (HO C14 Verify): a row the escalate-dead
// sweep leaves live for several ticks.
//
// P's row reads `working` on every `status`; its `read-pane` answers GONE
// (`ErrTmuxCaptureFailed`), so the reconnect adapter sweeps and answers
// 'escalate-dead'; every `find-missing` leaves P's own row in
// `unverified_ids`, so the run reads that row with one `get`,
// whose note latches no one; and the re-probe still reads the row live. P
// reads disconnected, except on a run a case marks healed, where it reads
// connected with its stream and the run stops as already connected. The
// liveness probe and the reconnect adapter are the REAL ones over one stub
// client, the slow-recovery observer is the real tracker over a real episodes
// instance on a fake clock, whose sink records each post, and the latch and
// the configured-persona query are installed as `main()` installs them. Kill
// and launch are recording fakes. The findMissing memo runs on the same fake
// clock (`_setNow`), moved past `FIND_MISSING_MEMO_TTL_MS` between runs, so
// every run sweeps. Each run is awaited (`awaitRuns`), and only P's own stub
// calls are counted (`ownStubCalls`).
// ---------------------------------------------------------------------------

describe('a row the escalate-dead sweep leaves in unverified_ids for several ticks (HO C14 Verify)', () => {
  /** Two runs past the post, so a second post or one before the threshold shows. */
  const RUNS = SLOW_RECOVERY_POST_THRESHOLD + 2
  let dir: string
  let clock: FakeClock
  let latch: ConflictLatch
  let errLines: string[]
  /** The persona keys the session manager raised a spawn-failure notice for. */
  let raised: string[]
  let origConsoleError: typeof console.error

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-slow-recovery-'))
    _resetFindMissingMemo()
    clock = createFakeClock()
    _setNow(() => clock.now())
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
    raised = []
    setSessionNotifier((key) => { raised.push(key) })
    latch = createConflictLatch({ log: (line) => { errLines.push(line) } })
    setConflictLatch(latch)
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
    resetClientForTests()
    _resetOutageState()
    _resetFindMissingMemo()
    _resetNow()
    setConflictLatch(undefined)
    _resetConfiguredPersonaQuery()
    setSessionNotifier(undefined)
    rmSync(dir, { recursive: true, force: true })
  })

  /**
   * P's restart deps as the describe comment says; the `get` after each
   * sweep carries `noteOfRun(run)` (runs count from 1). On a run
   * `connectedOnRun(run)` answers true for, P reads connected with its
   * stream (it healed on its own), so that run stops at its first probe as
   * already connected. `nextRun()` moves the clock past the memo window,
   * then schedules P's restart and awaits it.
   */
  function slowRecoveryRuns(noteOfRun: (run: number) => string, connectedOnRun: (run: number) => boolean = () => false) {
    const config = makeMultiPersonaConfig([{ name: 'alpha_bot' }], dir)
    const persona = config.personas[0]!
    const KEY = persona.key
    const instanceId = personaInstanceId(KEY)
    setConfiguredPersonaQuery((key) => key === KEY)
    let run = 0
    let sweepsBeforeRun = 0
    const log = makeStubCallLog()
    const stub = makeStubClient({
      ...log,
      statusFn: () => (cannedStatusResult({ state: 'working' })),
      sendKeysError: errTmuxSendKeys(),
      findMissingResult: cannedFindMissing({ rows: { [instanceId]: 'unverified_ids' } }),
      getFn: () => cannedGetResult({ instance_id: instanceId, state: log.findMissingCalls.length > sweepsBeforeRun ? 'working' : 'waiting', liveness_note: log.findMissingCalls.length > sweepsBeforeRun ? noteOfRun(run) : nonLatchingNotes[0] }),
    })
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    const posts: Array<[string, string]> = []
    const episodes = createPersonaEpisodes({ sink: (key, text) => { posts.push([key, text]) }, log: (line) => { errLines.push(line) }, clock })
    const kills: string[] = []
    const launches: string[] = []
    const armed: string[] = []
    observeRunningAgentRow(persona.key, cannedGetResult({ instance_id: personaInstanceId(persona.key) }))
    const deps: RestartDeps = {
      canRestart: () => true,
      runningAgentProfile: runningAgentProfileOf,
      isSessionAlive: _buildIsSessionAliveAdapter(() => config),
      isSessionConnected: () => connectedOnRun(run),
      reconnectSession: _buildReconnectSessionAdapter(),
      async killSession(key) { kills.push(key); return KILL_SUCCEEDED },
      async launchSession(key) { launches.push(key); return true },
      getRestartDelay: () => FAST_DELAY_S,
      isShuttingDown: () => false,
      onCapReached: () => {},
      armRetryTimer: (key) => { armed.push(key) },
      isLatched: (key) => latch.isLatched(key),
      slowRecovery: createSlowRecoveryTracker({ episodes, log: (line) => { errLines.push(line) } }),
    }
    const { outcomes, tick } = awaitRuns(deps)
    initRestart(deps)
    const nextRun = async (): Promise<void> => {
      await clock.advance(FIND_MISSING_MEMO_TTL_MS)
      run++
      sweepsBeforeRun = log.findMissingCalls.length
      await tick(KEY, persona.working_directory)
    }
    return { KEY, posts, kills, launches, armed, outcomes, nextRun, stubCalls: () => ownStubCalls(log, instanceId) }
  }

  test(`demo: ${SLOW_RECOVERY_POST_THRESHOLD + 2} ticks, each an escalate-dead verdict whose re-probe still reads the row live → one sweep and one get per tick, no delete, kill or launch, no counted failure, no spawn-failure notice, and exactly one slow-recovery post, after tick ${SLOW_RECOVERY_POST_THRESHOLD}, with text`, async () => {
    const runs = slowRecoveryRuns((run) => nonLatchingNotes[(run - 1) % nonLatchingNotes.length]!)

    for (let run = 1; run <= RUNS; run++) {
      await runs.nextRun()
      // The probe, the adapter's state read, its read-pane, the sweep and its
      // get of P's own row, then the re-probe: nothing typed, deleted, killed
      // or launched.
      expect(runs.stubCalls()).toEqual({ statusCalls: 3 * run, sendKeysCalls: run, findMissingCalls: run, getCalls: 4 * run })
      expect(runs.posts).toEqual(run >= SLOW_RECOVERY_POST_THRESHOLD ? [[runs.KEY, slowRecoveryText(runs.KEY)]] : [])
      expect(errLines.filter((l) => l === reprobeLiveLine(runs.KEY))).toHaveLength(run)
    }

    expect(runs.outcomes).toEqual(Array(RUNS).fill(RESTART_OUTCOME_RECONNECT_DEFERRED))
    // no kill outside the live-row sequence, and no
    // sequence started for P either: the escalate-dead verdict (GONE-based,
    // dead evidence) leads to no kill, delete or launch while the row reads live.
    expect(runs.kills).toEqual([])
    expect(isLiveRowSequenceRunning(runs.KEY)).toBe(false)
    expect(runs.launches).toEqual([])
    expect(getFailureCount(runs.KEY)).toBe(0)
    expect(raised).toEqual([])
    expect(runs.armed).toEqual([])
    expect(latch.isLatched(runs.KEY)).toBe(false)
    expect(isRestartPendingOrActive(runs.KEY)).toBe(false)
    expect(clock.pendingCount()).toBe(0)
    assertNoLeak({ errLines, posts: runs.posts })
  })

  // "consecutive": a run between them that finds P healed on its
  // own (connected with its stream) resets the count, so the post waits for
  // threshold-many escalate-dead runs in a row after it.
  test(`a run that finds P already connected with its stream, after ${SLOW_RECOVERY_POST_THRESHOLD - 1} escalate-dead ticks whose re-probe reads live, resets the count: no post until ${SLOW_RECOVERY_POST_THRESHOLD} more such ticks in a row, then exactly one`, async () => {
    const healedRun = SLOW_RECOVERY_POST_THRESHOLD
    const total = 2 * SLOW_RECOVERY_POST_THRESHOLD
    const runs = slowRecoveryRuns(() => nonLatchingNotes[0]!, (run) => run === healedRun)

    for (let run = 1; run <= total; run++) {
      await runs.nextRun()
      expect(runs.posts).toEqual(run === total ? [[runs.KEY, slowRecoveryText(runs.KEY)]] : [])
    }

    expect(runs.outcomes).toEqual([
      ...Array(healedRun - 1).fill(RESTART_OUTCOME_RECONNECT_DEFERRED),
      RESTART_OUTCOME_ALREADY_CONNECTED,
      ...Array(total - healedRun).fill(RESTART_OUTCOME_RECONNECT_DEFERRED),
    ])
    // The healed run's probe only: no state read, read-pane, sweep or get.
    const escalated = total - 1
    expect(runs.stubCalls()).toEqual({ statusCalls: 3 * escalated + 1, sendKeysCalls: escalated, findMissingCalls: escalated, getCalls: 4 * escalated })
    expect(errLines.filter((l) => l === slowRecoveryCountResetLine(runs.KEY, healedRun - 1, SLOW_RECOVERY_RESET_OTHER_VERDICT))).toHaveLength(1)
    expect(errLines.filter((l) => l === slowRecoveryNoticePostedLine(runs.KEY, SLOW_RECOVERY_POST_THRESHOLD))).toHaveLength(1)
    expect(runs.kills).toEqual([])
    expect(runs.launches).toEqual([])
    expect(getFailureCount(runs.KEY)).toBe(0)
    expect(raised).toEqual([])
    expect(clock.pendingCount()).toBe(0)
    assertNoLeak({ errLines, posts: runs.posts })
  })

  // The second tick, and the tick that would post: a re-probe after the
  // latch would count that tick and post.
  test.each([2, SLOW_RECOVERY_POST_THRESHOLD])('a provenance_conflict note on the get after tick %p\'s sweep latches P (E14): that run stops before its re-probe, the later ticks schedule nothing (E13), and no slow-recovery post is made', async (latchRun) => {
    const runs = slowRecoveryRuns((run) => (run === latchRun ? provenanceNote : nonLatchingNotes[0]!))

    for (let run = 1; run <= RUNS; run++) await runs.nextRun()

    expect(latch.isLatched(runs.KEY)).toBe(true)
    // The ticks before as in the demo; the latching tick with no re-probe; no
    // agent-director call after it.
    expect(runs.stubCalls()).toEqual({ statusCalls: 3 * latchRun - 1, sendKeysCalls: latchRun, findMissingCalls: latchRun, getCalls: 4 * latchRun })
    expect(runs.outcomes).toEqual([...Array(latchRun - 1).fill(RESTART_OUTCOME_RECONNECT_DEFERRED), RESTART_OUTCOME_LATCHED])
    expect(errLines.filter((l) => l.startsWith(`[slack] Not scheduling restart for persona=${runs.KEY} — the persona is latched`))).toHaveLength(RUNS - latchRun)
    expect(runs.posts).toEqual([])
    expect(runs.kills).toEqual([])
    expect(runs.launches).toEqual([])
    expect(getFailureCount(runs.KEY)).toBe(0)
    expect(raised).toEqual([])
    expect(clock.pendingCount()).toBe(0)
    assertNoLeak({ errLines, posts: runs.posts })
  })
})

// ---------------------------------------------------------------------------
// a persona killed mid-turn is relaunched, not
// deferred forever.
//
// The live Check 7 shape: the persona's session is killed while it is
// `working`, so its MCP session drops and AD's row stays frozen at `working`
// until a findMissing sweep reconciles it. The liveness probe and the reconnect
// adapter are the REAL ones over one stub AD client whose row reads `working`
// (or `waiting`) until a findMissing sweep has run and `missing` after it (what
// AD does for a row whose session is gone). The row's evidence is the one
// `read-pane` the reconnect adapter makes of it: GONE (`ErrTmuxCaptureFailed`)
// sweeps and escalates with nothing typed, and the restart run's liveness
// re-probe after the 'escalate-dead' verdict reads the reconciled row, so the
// relaunch happens in that same run; a re-probe that read the row voids the
// verdict, so no kill comes before it. An
// UNAVAILABLE `read-pane` of a `working` row is no proof the session is gone:
// the run defers, with no sweep, kill, launch or accounting. Kill and launch
// are recording fakes. Each case awaits its restart work's end, not a
// fixed sleep, and counts only the run's own calls (its persona's instance
// and the whole-store sweep), so neither a late timer nor another persona's
// call made while the case runs changes a count.
// ---------------------------------------------------------------------------

describe('a working persona whose tmux session is gone is relaunched in the same restart run', () => {
  let dir: string
  let errLines: string[]
  let origConsoleError: typeof console.error

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-d61-'))
    _resetFindMissingMemo()
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
    resetClientForTests()
    _resetOutageState()
    _resetFindMissingMemo()
    rmSync(dir, { recursive: true, force: true })
  })

  /** P's `status` answer, by whether the findMissing sweep has run yet. */
  type RowAnswer = (swept: boolean) => { state: string } | Error

  /**
   * One persona's restart deps over the real liveness and reconnect adapters
   * and one stub client: its `status` answers `row`, its `read-pane` rejects
   * with `readPaneError`, kill and launch record (the launch answering
   * `launchResult`, and `carriedIn` the verdict each launch was handed
   *), and the arm hook, the slow-recovery observer's notes
   * (`notes`) and the serialized work's outcome are
   * recorded. `tick()` schedules the persona's restart and resolves once its
   * work has run (`awaitRuns`), whenever the timer fires. `stubCalls()`
   * is the run's stub calls by verb (`ownStubCalls`): those naming the
   * persona's own instance, and the whole-store `find-missing`, which names
   * none. The stub is the process's agent-director client while the case
   * runs, so a call another case left running (another persona's launch
   * wait, which polls until its timeout) is never counted as the run's.
   */
  function d61Run(row: RowAnswer, readPaneError: Error, launchResult = true, refusedSend = false) {
    const config = makeMultiPersonaConfig([{ name: 'alpha_bot' }], dir)
    const persona = config.personas[0]!
    const instanceId = personaInstanceId(persona.key)
    const log = makeStubCallLog()
    const stub = makeStubClient({ ...log, statusFn: () => { const answer = row(log.findMissingCalls.length > 0); return answer instanceof Error ? answer : cannedStatusResult(answer) }, readPaneError, ...(refusedSend ? { sendKeysError: errTmuxSendKeys() } : {}) })
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    const kills: string[] = []
    const launches: string[] = []
    const carriedIn: Array<CarriedDeadEvidence | undefined> = []
    const armed: string[] = []
    const notes: SlowRecoveryNote[] = []
    observeRunningAgentRow(persona.key, cannedGetResult({ instance_id: personaInstanceId(persona.key) }))
    const deps: RestartDeps = {
      canRestart: () => true,
      runningAgentProfile: runningAgentProfileOf,
      isSessionAlive: _buildIsSessionAliveAdapter(() => config),
      isSessionConnected: () => false,
      reconnectSession: _buildReconnectSessionAdapter(),
      async killSession(key) { kills.push(key); return KILL_SUCCEEDED },
      async launchSession(key, _cwd, _sessionId, deadEvidence) { launches.push(key); carriedIn.push(deadEvidence); return launchResult },
      getRestartDelay: () => FAST_DELAY_S,
      isShuttingDown: () => false,
      onCapReached: () => {},
      armRetryTimer: (key) => { armed.push(key) },
      slowRecovery: recordingSlowRecovery(notes),
    }
    const { outcomes, tick } = awaitRuns(deps)
    initRestart(deps)
    const stubCalls = (): Record<string, number> => ownStubCalls(log, instanceId)
    /** The run's pane reads, as `[instance id, lines]`. */
    const paneReads = (): Array<[string, number | undefined]> =>
      log.readPaneCalls.filter((c) => c.instance_id === instanceId).map((c) => [c.instance_id, c.n_lines])
    return { KEY: persona.key, CWD: persona.working_directory, kills, launches, carriedIn, armed, notes, outcomes, tick: () => tick(persona.key, persona.working_directory), stubCalls, paneReads }
  }

  /** The escalate-dead verdict lines (one per sweep the adapter fires); only `verdict`'s, with its evidence text, when given. */
  const escalateLines = (verdict?: EscalateDeadVerdict): string[] =>
    errLines
      .filter((l) => l.startsWith('[slack] escalate-dead: ') && l.includes(' verdict='))
      .filter((l) => verdict === undefined || l.includes(` verdict=${verdict} — ${ESCALATE_DEAD_EVIDENCE[verdict]},`))

  /** A row reading `state` until the sweep and `missing` after it. */
  const untilSwept = (state: string): RowAnswer => (swept) => ({ state: swept ? 'missing' : state })

  // (HO C18 Verify): a `working` row's read-pane that
  // could not run is never proof the session is gone. Every UNAVAILABLE form
  // a read can meet (the kill-failure form is a kill's only).
  const READ_PANE_UNAVAILABLE_FORMS = UNAVAILABLE_FORMS.filter(([, , cause]) => cause === UNAVAILABLE_RETRY_CAUSE_UNAVAILABLE)

  // (/ci-live run 6), a persona whose session
  // died while its row read `ask_user` or `check_permission`. agent-director
  // only refreshes the row at SessionEnd, so it keeps reading the prompt state
  // until a findMissing sweep reaps it. Before the fix the adapter deferred
  // the row as blocked on a prompt on every run and raised a *Waiting on a
  // prompt* notice about the dead session, and nothing relaunched the persona
  // (Checks 24-teardown, 25 and 27 then lost their messages). The row's
  // evidence is now the adapter's one one-line `read-pane` of it: GONE sweeps
  // and escalates with no notice, and the run's re-probe relaunches the
  // persona; UNAVAILABLE is taken as alive, so the run defers with the
  // notice and relaunches nothing. Every not-connected notice is recorded.
  describe('a persona whose session died under a prompt', () => {
    /** Every not-connected notice raised, by persona. */
    let raised: string[]

    beforeEach(() => {
      _resetNotConnectedEpisodes()
      raised = []
      setSessionNotifier((key) => { raised.push(key) })
    })

    afterEach(() => {
      setSessionNotifier(undefined)
      _resetNotConnectedEpisodes()
    })

    test.each([...PROMPT_ROW_STATES])('REPRO: alive (%s) but disconnected, its one-line read-pane answering GONE → one read-pane of its own row, one findMissing sweep (verdict prompt-row-tmux-gone), no send-keys and no Waiting on a prompt notice; the re-probe reads the row missing → no kill and one relaunch carrying no verdict in that run, no failure counted, nothing armed', async (state) => {
      const run = d61Run(untilSwept(state), errTmuxCaptureFailed())

      await run.tick()

      expect(run.stubCalls()).toEqual({ getCalls: 1, statusCalls: 3, readPaneCalls: 1, findMissingCalls: 1 })
      expect(run.paneReads()).toEqual([[personaInstanceId(run.KEY), PROBE_PANE_READ_LINES]])
      expect(escalateLines()).toHaveLength(1)
      expect(escalateLines('prompt-row-tmux-gone')).toHaveLength(1)
      expect(raised).toEqual([])
      // GONE-based, dead evidence, but the re-probe
      // read the row `missing`, which voids it: no kill, a relaunch carrying none.
      expect(run.kills).toEqual([])
      expect(run.launches).toEqual([run.KEY])
      expect(run.carriedIn).toEqual([undefined])
      expect(run.outcomes).toEqual([RESTART_OUTCOME_LAUNCHED])
      expect(getFailureCount(run.KEY)).toBe(0)
      expect(run.armed).toEqual([])
      expect(isRestartPendingOrActive(run.KEY)).toBe(false)
    })

    test.each([...PROMPT_ROW_STATES].flatMap((state) => READ_PANE_UNAVAILABLE_FORMS.map(([label, make]) => [state, label, make] as const)))('alive (%s) but disconnected, its one-line read-pane answering UNAVAILABLE (%s) → taken as alive: the run defers with the Waiting on a prompt notice; no sweep, send-keys, kill or launch, nothing counted or reset, nothing armed', async (state, _label, make) => {
      const run = d61Run(untilSwept(state), make('read-pane'))
      // One failure on record, so a reset or a counted launch would show.
      recordFailure(run.KEY)

      await run.tick()

      expect(run.stubCalls()).toEqual({ getCalls: 1, statusCalls: 2, readPaneCalls: 1 })
      expect(run.paneReads()).toEqual([[personaInstanceId(run.KEY), PROBE_PANE_READ_LINES]])
      expect(escalateLines()).toEqual([])
      expect(raised).toEqual([run.KEY])
      expect(run.kills).toEqual([])
      expect(run.launches).toEqual([])
      expect(run.outcomes).toEqual([RESTART_OUTCOME_RECONNECT_DEFERRED])
      expect(getFailureCount(run.KEY)).toBe(1)
      expect(run.armed).toEqual([])
      expect(isRestartPendingOrActive(run.KEY)).toBe(false)
    })
  })

  const STATUS_ERRORS: ReadonlyArray<[string, 'noteDead' | undefined, () => Error]> = [
    ['a plain Error', undefined, () => new Error('status blew up')],
    ['ErrCallTimeout', undefined, () => errCallTimeout('status')],
    ['a wrapped UnknownError', undefined, () => errGeneric('status', CSCB_UNKNOWN_ERROR_NAME, 'Error: boom')],
    ['CONFIG (ErrConfigMalformed)', undefined, () => errConfigMalformed()],
    ['ErrTmuxNotAvailable', undefined, () => errTmuxNotAvailable(undefined, 'status')],
    ['ErrSpawnNotFound', 'noteDead', () => errSpawnNotFound()],
    ['ErrSystemInstallDisappeared', undefined, () => errSystemInstallDisappeared('status')],
  ]
  const PROBES: ReadonlyArray<['first probe' | 're-probe']> = [['first probe'], ['re-probe']]
  const STATUS_ERROR_CASES = PROBES.flatMap(([probe]) => STATUS_ERRORS.map(([label, note, build]) => [probe, label, note, build] as const))

  test.each(STATUS_ERROR_CASES)('the %s\'s status answers %s → slow-recovery note %p (only an authoritative dead note relaunches; unknown arms the hook once, counts nothing and tells the observer nothing)', async (probe, _label, note, build) => {
    const dead = note !== undefined
    // First probe: status fails at once. Re-probe: the row reads `working`
    // (the reconnect adapter's read-pane answers GONE and it sweeps) until
    // the sweep, and status fails after it.
    const run = d61Run((swept) => (probe === 'first probe' || swept ? build() : { state: 'working' }), errTmuxCaptureFailed(), false, true)
    // One failure on record, so a reset or a counted launch would show.
    recordFailure(run.KEY)

    await run.tick()

    // The first probe, the reconnect adapter's state read and read-pane, and
    // the re-probe (the first-probe case stops, or goes straight to the kill,
    // after one).
    expect(run.stubCalls()).toEqual(probe === 'first probe' ? { statusCalls: 1 } : { getCalls: 3, statusCalls: 3, sendKeysCalls: 1, findMissingCalls: 1 })
    expect(run.kills).toEqual([])
    expect(run.launches).toEqual(dead ? [run.KEY] : [])
    expect(run.carriedIn).toEqual(dead ? [undefined] : [])
    // A failed launch counts; an unknown run counts nothing and resets nothing.
    expect(getFailureCount(run.KEY)).toBe(dead ? 2 : 1)
    expect(run.armed).toEqual(dead ? [] : [run.KEY])
    expect(run.notes).toEqual(dead ? [[note, run.KEY]] : [])
    expect(isRestartPendingOrActive(run.KEY)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// a findMissing sweep ends the row just before the reconnect lands.
//
// The liveness probe and the reconnect adapter read the persona's row
// `waiting`; a findMissing sweep (another persona's launch wait starts with
// one) marks it `missing` just before the `/mcp reconnect` keystrokes
// land, and agent-director refuses them with ErrSpawnNotInteractive. The probe
// and the adapter are the REAL ones over one stub AD client; kill and launch
// are recording fakes. The reconnect answers 'dead-session' (cause
// `row-not-interactive`) after one `send-keys`, the adapter sweeps and
// answers escalate-dead carrying the `row-not-interactive` verdict, which is
// not dead evidence, and the re-probe decides: a row
// read `missing` is relaunched in that same run with no kill, the relaunch
// carrying the verdict (design A2: the refusal never
// by itself leads to a kill); a
// row read `pending` (another process's launch may hold it) is left alone,
// with nothing killed, launched or counted. Before the fix the adapter
// answered 'transient' after a spawn-failure notice, and the persona stayed
// down until a later tick. Each run is awaited (`runRestartRetry`).
// ---------------------------------------------------------------------------

describe('a persona whose row is ended just before its reconnect lands is relaunched in the same restart run', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-dup-'))
    _resetFindMissingMemo()
  })

  afterEach(() => {
    cancelAllRestartTimers()
    resetClientForTests()
    _resetOutageState()
    _resetFindMissingMemo()
    setSessionNotifier(undefined)
    rmSync(dir, { recursive: true, force: true })
  })

  /**
   * One restart run for a persona whose row reads `waiting` until its
   * keystrokes are refused (ErrSpawnNotInteractive), and `afterRefusal`
   * from then on (what the sweep that ended it, or another launch, left).
   * One failure is counted for it first, so a recordFailure or a
   * recordSuccess in the run shows. Answers the run's outcome, its calls,
   * the spawn-failure notices raised and its console.error lines.
   */
  async function refusedRun(afterRefusal: string) {
    const config = makeMultiPersonaConfig([{ name: 'alpha_bot' }], dir)
    const KEY = config.personas[0]!.key
    let rowState = 'waiting'
    const sendKeysCalls: SendKeysParams[] = []
    const findMissingCalls: FindMissingParams[] = []
    const stub = makeStubClient({ statusFn: () => cannedStatusResult({ state: rowState }), findMissingCalls })
    stub.sendKeys = async (params) => {
      sendKeysCalls.push(params)
      rowState = afterRefusal // a findMissing sweep, or another launch, landed just before the keystrokes
      throw errSpawnNotInteractive('send-keys')
    }
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    const raised: string[] = []
    setSessionNotifier((key) => { raised.push(key) })
    observeRunningAgentRow(KEY, cannedGetResult({ instance_id: personaInstanceId(KEY) }))
    recordFailure(KEY)

    const killSessionCalls: string[] = []
    const launchSessionCalls: string[] = []
    const carriedIn: Array<CarriedDeadEvidence | undefined> = []
    initRestart({
      canRestart: () => true,
      runningAgentProfile: runningAgentProfileOf,
      isSessionAlive: _buildIsSessionAliveAdapter(() => config),
      isSessionConnected: () => false,
      reconnectSession: _buildReconnectSessionAdapter(),
      async killSession(key) { killSessionCalls.push(key); return KILL_SUCCEEDED },
      async launchSession(key, _cwd, _sessionId, deadEvidence) { launchSessionCalls.push(key); carriedIn.push(deadEvidence); return true },
      getRestartDelay: () => FAST_DELAY_S,
      isShuttingDown: () => false,
      onCapReached: () => {},
    })

    const lines: string[] = []
    const orig = console.error
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
    const CWD = config.personas[0]!.working_directory
    let outcome: RestartRetryOutcome
    try {
      outcome = await runRestartRetry(KEY, CWD, () => false)
    } finally {
      console.error = orig
    }
    assertNoLeak({ lines })
    return { KEY, CWD, outcome, sendKeysCalls, findMissingCalls, killSessionCalls, launchSessionCalls, carriedIn, raised, lines }
  }

  test('REPRO: alive (waiting) but disconnected; the keystrokes are refused (ErrSpawnNotInteractive) → one send-keys and one sweep; the re-probe reads the row missing → one relaunch carrying the row-not-interactive verdict and zero kills in that run (hatch A2); no spawn-failure notice, no failure counted', async () => {
    const run = await refusedRun('missing')

    expect(run.outcome).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(run.sendKeysCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(run.KEY)])
    expect(run.findMissingCalls).toHaveLength(1)
    expect(run.killSessionCalls).toEqual([])
    expect(run.launchSessionCalls).toEqual([run.KEY])
    // the relaunch carries the verdict.
    const carried = carriedDeadEvidenceOf('row-not-interactive')
    expect(run.carriedIn).toEqual([carried])
    expect(run.lines.filter((l) => l === relaunchWithoutKillLine(run.KEY, carried))).toHaveLength(1)
    // The no-kill line's one literal pin: it names the verdict carried and says it is not dead evidence.
    expect(relaunchWithoutKillLine(run.KEY, carried)).toBe(
      `[slack] No kill before the relaunch for persona=${run.KEY} — its escalate-dead verdict (verdict=row-not-interactive) is not dead evidence, which never by itself leads to a kill; the relaunch's own row read decides`,
    )
    expect(relaunchWithoutKillLine(run.KEY)).toBe(
      `[slack] No kill before the relaunch for persona=${run.KEY} — its escalate-dead verdict (none carried) is not dead evidence, which never by itself leads to a kill; the relaunch's own row read decides`,
    )
    // The relaunch line names no kill, built by the relaunch-line builder's
    // no-kill form; its text is pinned literally.
    const noKillLine = relaunchAfterKillLine(run.KEY, run.CWD, RELAUNCH_KILL_NONE)
    expect(noKillLine).toBe(`[slack] Relaunching session for persona=${run.KEY} cwd="${run.CWD}" — kill: none`)
    expect(run.lines.filter((l) => l === noKillLine)).toHaveLength(1)
    expect(run.lines.filter((l) => l.startsWith(`[slack] Relaunching session for persona=${run.KEY} `))).toEqual([noKillLine])
    expect(run.raised).toEqual([])
    // The relaunch's success is the run's only accounting.
    expect(getFailureCount(run.KEY)).toBe(0)
    expect(isRestartPendingOrActive(run.KEY)).toBe(false)
  })

  test('the keystrokes are refused (ErrSpawnNotInteractive) and the re-probe reads the row pending (another process\'s launch may hold it) → one send-keys and one sweep; no kill, no launch, no recordFailure or recordSuccess, no spawn-failure notice', async () => {
    const run = await refusedRun(AGENT_DIRECTOR_PENDING_STATE)

    expect(run.outcome).toBe(RESTART_OUTCOME_PENDING_DEFERRED)
    expect(run.sendKeysCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(run.KEY)])
    expect(run.findMissingCalls).toHaveLength(1)
    expect(run.killSessionCalls).toEqual([])
    expect(run.launchSessionCalls).toEqual([])
    expect(run.lines.filter((l) => l.startsWith(`[slack] No kill before the relaunch for persona=${run.KEY} `))).toEqual([])
    expect(run.lines.filter((l) => l.startsWith(`[slack] Relaunching session for persona=${run.KEY} `))).toEqual([])
    expect(run.raised).toEqual([])
    expect(getFailureCount(run.KEY)).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Test line (homed in , observed here)
// half: the restart path's relaunch after each escalate-dead
// verdict meets ErrSpawnNotResumable on a row its re-read finds live.
//
// On the recovery harness (the real liveness, reconnect and kill adapters
// over one stub, the restart deps bound as `main()` binds them, the live-row
// sequence's registry installed). Each verdict comes from the reconnect adapter's own
// reads, P disconnected: its row reads the verdict's state until the
// escalate-dead sweep and `missing` after it, so the run's re-probe reads it
// finished. The relaunch's optimistic spawn collides, its collision `get`
// reads the row `ended`, its `resume` answers ErrSpawnNotResumable once and
// its re-read finds the row `waiting`; every later `get` (a sequence's) reads
// it `ended` with a session id. Dead evidence covers one life: the re-probe's read of the row voids a GONE-based verdict, so
// every verdict makes no kill at any point, no sequence and no launch over
// the live row: a lost race, nothing counted, no spawn-failure notice, P
// armed with the lost-race cause. A covered `pending` re-read
// starts no sequence and makes no kill, whatever the verdict.
//
// sequence through the restart path: a GONE-based verdict whose
// re-probe reads `ErrSystemInstallDisappeared` (no row read) keeps the
// checked kill and is carried into the ladder, whose collision `get` reads
// the row `waiting` and whose reconnect's `send-keys` answers GONE; then
// ErrSpawnNotResumable and a re-read of `waiting` start one live-row
// sequence with the conversation kept (alert context `recovery`), which ends
// in one `resume` of the row; nothing is recorded as a failure. A second
// run for P while that sequence runs answers `sequence-waiting` with no
// call. The same relaunch whose reconnect answers ErrSpawnNotInteractive
// instead voids the carried verdict: a lost race.
// ---------------------------------------------------------------------------

describe('the restart path\'s relaunch after each escalate-dead verdict meets ErrSpawnNotResumable on a row re-read live', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      expect(h.stub.calls.deleteCalls).toEqual([])
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
    expect(h.clock.pendingCount()).toBe(0)
  })

  /** One escalate-dead verdict and the reconnect adapter's reads that give it: P's row state before the sweep and the adapter's failing answer. */
  interface VerdictReach {
    readonly verdict: EscalateDeadVerdict
    readonly state: string
    readonly script: RecoveryStubScript
  }

  /** Every escalate-dead verdict, as the reconnect adapter reaches it. */
  const VERDICT_REACHES: readonly VerdictReach[] = [
    { verdict: 'dead-session', state: 'waiting', script: { sendKeysError: errTmuxSendKeys() } },
    { verdict: 'prompt-row-tmux-gone', state: 'check_permission', script: { readPaneError: errTmuxCaptureFailed() } },
    { verdict: 'row-not-interactive', state: 'waiting', script: { sendKeysError: errSpawnNotInteractive('send-keys') } },
  ]

  test('every escalate-dead verdict has a reach here', () => {
    expect(new Set(VERDICT_REACHES.map((reach) => reach.verdict))).toEqual(new Set(['dead-session', 'prompt-row-tmux-gone', 'row-not-interactive']))
  })

  /**
   * A harness over P's row as `reach` gives its verdict, with the relaunch's
   * re-read answering `reread`; P's key and working directory.
   */
  function build(reach: VerdictReach, reread: (h: RecoveryHarness, persona: Persona) => Record<string, unknown>, codex = false) {
    const h = (harness = makeRecoveryHarness({ alertThresholdMs: false, ...(codex ? { personas: [{ agent: CODEX_PROFILE.agent }, {}] } : {}) }))
    if (h.config.personas.some(p => p.agent === CODEX_PROFILE.agent)) setSystemPromptPreparer(createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir, removeLegacyReplyHooks: () => {}, log: line => h.errors.push(line) }))
    const persona = requireSupportedPersona(h.config.personas[0])
    const calls = h.stub.calls
    // P's row as its spawn wrote it, its Bot MCP URL label included (a Claude row ignores it).
    const spawnedLabels = { ...cannedGetResult({}, persona, h.home).labels, mcp_url: botMcpUrlLabelValue(botMcpUrl(h.config)) }
    const spawnedRow = (overrides: Record<string, unknown>) => cannedGetResult({ labels: spawnedLabels, ...overrides }, persona, h.home)
    let rereadSent = false
    h.script({
      spawnQueue: [cannedErr<SpawnResult>(errInstanceIdCollision())],
      // The store stays live until the sweep, then ended until resume loses
      // its race. Provenance reads observe that same store state.
      getFn: () => {
        if (calls.findMissingCalls.length === 0) return spawnedRow({ state: reach.state, agent: CLAUDE_PROFILE.agent })
        if (calls.resumeCalls.length === 0) return spawnedRow({ state: LIVENESS_DEAD_ROW_ENDED })
        if (!rereadSent) {
          rereadSent = true
          return spawnedRow(reread(h, persona))
        }
        return spawnedRow({ state: LIVENESS_DEAD_ROW_ENDED, session_id: 'a-session-id' })
      },
      statusFn: () => cannedStatusResult({ state: calls.findMissingCalls.length > 0 ? LIVENESS_DEAD_ROW_MISSING : reach.state }),
      resumeQueue: [cannedErr(errSpawnNotResumable())],
      ...reach.script,
    })
    return { h, p: persona.key, cwd: persona.working_directory }
  }

  const WAITING = (): Record<string, unknown> => ({ state: 'waiting' })

  test.each([...VERDICT_REACHES.map((reach) => [reach.verdict, reach, false] as const), ["Codex authoritative missing followed by live re-read", VERDICT_REACHES[0]!, true] as const])('verdict %s, the re-probe reading the row missing and the re-read finding the row waiting: no kill at any point, no sequence, no launch over the live row, P armed with the lost-race cause (a GONE-based verdict voided by the re-probe\'s read, with its line); never a recordFailure or a spawn-failure notice', async (_label, reach, codex) => {
    const verdict = reach.verdict
    const { h, p, cwd } = build(reach, WAITING, codex)

    expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_REFUSED)

    expect(getFailureCount(p)).toBe(0)
    expect(h.notices).toEqual([])
    expect(h.stub.calls.resumeCalls).toHaveLength(1)
    expect([h.stub.calls.killCalls, isLiveRowSequenceRunning(p)]).toEqual([[], false])
    // The relaunch's optimistic spawn, which collided, is its only spawn.
    expect(h.stub.calls.spawnCalls).toHaveLength(1)
    expect(h.triggers.filter((t) => t.key === p).map((t) => t.kind)).toEqual([UNAVAILABLE_RETRY_CAUSE_LOST_RACE])
    // a GONE-based verdict is voided by the re-probe's read, with one line; any other is not dead evidence.
    const voided = relaunchWithoutKillLine(p, carriedDeadEvidenceOf(verdict), RELAUNCH_NO_KILL_VERDICT_VOIDED, LIVENESS_READING_DEAD_MISSING)
    expect(h.errors.filter((l) => l === voided)).toHaveLength(DEAD_EVIDENCE_OF[verdict] ? 1 : 0)
  })

  test.each(VERDICT_REACHES.map((reach) => [reach.verdict, reach] as const))('verdict %s, the re-read finding a covered pending row (a launch in progress): no sequence and no kill; nothing counted or posted', async (_verdict, reach) => {
    const { h, p, cwd } = build(reach, () => ({ state: AGENT_DIRECTOR_PENDING_STATE }))

    await runRestartRetry(p, cwd, isLaunchInFlight)

    expect(isLiveRowSequenceRunning(p)).toBe(false)
    // the re-probe read the row `missing`, so no kill for any verdict.
    expect(h.stub.calls.killCalls).toEqual([])
    expect([getFailureCount(p), h.notices, h.episodeNotices]).toEqual([0, [], []])
    expect(h.triggers.filter((t) => t.key === p && t.kind === UNAVAILABLE_RETRY_CAUSE_LOST_RACE)).toEqual([])
  })

})

// ---------------------------------------------------------------------------
// (option A: CSCB never tells
// agent-director to kill an ended bot): a foreign launch that lands after
// the restart path read P's row `ended` is never killed. On the recovery
// harness (the real adapters over one stub), P's row reads `ended` at the
// run's first liveness read, or, after a GONE-based escalate-dead (its
// `working` row's `read-pane` answering GONE), at the re-probe; right after
// that read a launch the path never saw makes the row `pending` (P's own
// directory and labels, a launch start), where the kill would once have
// been made. The run sends no kill at any point and its launch carries no
// verdict; its spawn collides with the foreign launch's row.
// ---------------------------------------------------------------------------

describe('a foreign launch after the restart path read the row ended is never killed', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      expect(h.stub.calls.deleteCalls).toEqual([])
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
    expect(h.clock.pendingCount()).toBe(0)
  })

  test.each<[string, 'first probe' | 're-probe']>([
    ['the first liveness read', 'first probe'],
    ['the re-probe after a GONE-based escalate-dead', 're-probe'],
  ])('%s reads the row ended, then a foreign launch makes it pending before the launch → no kill is called on it; one collided spawn, the no-kill line', async (_label, at) => {
    const h = (harness = makeRecoveryHarness({ alertThresholdMs: false }))
    const persona = requireSupportedPersona(h.config.personas[0])
    const p = persona.key
    // The run's `status` read that finds the row `ended`: the first probe, or the re-probe after the probe and the adapter's own read.
    const endedRead = at === 'first probe' ? 1 : 3
    let reads = 0
    let foreign = false
    h.script({
      statusFn: () => {
        if (foreign) return cannedStatusResult({ state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: SAMPLE_LAUNCH_START_WHOLE })
        if (++reads < endedRead) return cannedStatusResult({ state: 'working' })
        foreign = true
        return cannedStatusResult({ state: LIVENESS_DEAD_ROW_ENDED })
      },
      getFn: () => personaRow(h, p, { state: foreign ? AGENT_DIRECTOR_PENDING_STATE : 'waiting' }),
      sendKeysError: errTmuxSendKeys(),
      spawnQueue: [cannedErr<SpawnResult>(errInstanceIdCollision())],
    })

    await runRestartRetry(p, persona.working_directory, isLaunchInFlight)
    await h.settle()

    expect(h.stub.calls.killCalls).toEqual([])
    expect(h.stub.calls.spawnCalls).toHaveLength(1)
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(isLiveRowSequenceRunning(p)).toBe(false)
    const noKill = at === 'first probe'
      ? relaunchWithoutKillLine(p, undefined, RELAUNCH_NO_KILL_ROW_READ, LIVENESS_READING_DEAD_ENDED)
      : relaunchWithoutKillLine(p, carriedDeadEvidenceOf('dead-session'), RELAUNCH_NO_KILL_VERDICT_VOIDED, LIVENESS_READING_DEAD_ENDED)
    expect(h.errors.filter((l) => l.startsWith('[slack] No kill before the '))).toEqual([noKill])
    expect(getFailureCount(p)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// the reconnect's transient and latching answers in
// the restart run, on the recovery harness (the real adapters over one stub,
// the latch composed as `main()` composes it). P's row reads `waiting` and P
// is disconnected, so the run reaches the reconnect adapter's one
// `send-keys`. An UNAVAILABLE answer is `transient`: no sweep, kill, launch,
// notice or counted failure in the run (its retry timer is case above).
// A CONFLICT answer latches P with one post, and the next run for P makes no
// agent-director call and counts nothing. One failure is counted for P
// first, so a recordFailure or a recordSuccess in the run shows. Each run is
// awaited (`runRestartRetry`).
// ---------------------------------------------------------------------------

describe('the reconnect\'s transient and latching answers in the restart run', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    assertNoLeak(h.captured())
    h.cleanup()
    expect(h.clock.pendingCount()).toBe(0)
  })

  /** A harness with no alert check; P's row reads `waiting` and its send-keys answers `err`; one failure counted for P. */
  function build(err: Error): { h: RecoveryHarness; p: string; cwd: string } {
    const h = (harness = makeRecoveryHarness({ alertThresholdMs: false }))
    const p = h.keys[0]!
    recordFailure(p)
    h.script({ statusResult: cannedStatusResult({ state: 'waiting' }), sendKeysError: err })
    return { h, p, cwd: h.config.personas[0]!.working_directory }
  }

  /** P's run made exactly one send-keys and nothing after it: no sweep, kill or launch; nothing counted or posted as a spawn failure. */
  function expectOneSendKeysAndNothingAfter(h: RecoveryHarness, p: string): void {
    expect(h.stub.calls.sendKeysCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(p)])
    expect(h.stub.calls.findMissingCalls).toEqual([])
    expect(h.stub.calls.killCalls).toEqual([])
    expect(h.stub.spawnedIds()).toEqual([])
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(getFailureCount(p)).toBe(1)
    expect(h.capReached).toEqual([])
    expect(h.notices).toEqual([])
    expect(h.startupErrors()).toEqual([])
  }

  const SEND_KEYS_UNAVAILABLE = UNAVAILABLE_FORMS.filter(([, , cause]) => cause !== UNAVAILABLE_RETRY_CAUSE_KILL_FAILED)

  test.each(SEND_KEYS_UNAVAILABLE)('the reconnect\'s send-keys answers %s → the run defers: one send-keys, then no sweep, kill, launch, notice or counted failure', async (_label, make) => {
    const { h, p, cwd } = build(make('send-keys'))

    expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_RECONNECT_DEFERRED)

    expectOneSendKeysAndNothingAfter(h, p)
    expect(h.latch.isLatched(p)).toBe(false)
    expect(h.episodeNotices).toEqual([])
  })

  test('the reconnect\'s send-keys answers CONFLICT → P latched with one post; the next scheduled run and the retry entry for P make no agent-director call and count nothing', async () => {
    const row = reconnectConflictRowsAt('waiting')[0]!
    const { h, p, cwd } = build(row.build())

    expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_RECONNECT_DEFERRED)

    expectOneSendKeysAndNothingAfter(h, p)
    expect(h.latch.isLatched(p)).toBe(true)
    expect(h.latch.record(p)?.latchCase).toBe(row.latchCase)
    expect(h.episodeNotices).toEqual([{ key: p, text: row.notice.text }])

    const calls = h.stub.callCount()
    scheduleRestart(p, cwd)
    expect(isRestartPendingOrActive(p)).toBe(false)
    expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_LATCHED)
    expect(h.stub.callCount()).toBe(calls)
    expect(getFailureCount(p)).toBe(1)
    expect(h.episodeNotices).toHaveLength(1)
    expect(h.notices).toEqual([])
  })
})


describe('after an escalate-dead reconnect, the restart run probes liveness again', () => {
  const KEY = 'reprobe_bot'
  const CWD = '/cwd/reprobe'
  const RELAUNCH = reprobeDeadLine(KEY)
  const STILL_LIVE = reprobeLiveLine(KEY)
  const PENDING = reprobePendingLine(KEY)
  const UNKNOWN = reprobeUnknownLine(KEY)
  /** The unknown line of a re-probe that threw, up to where what it threw begins. */
  const THROWN_MARK = '\u0001'
  const UNKNOWN_THROWN_HEAD = reprobeUnknownLine(KEY, THROWN_MARK).split(THROWN_MARK)[0]!
  /** The unhandled-kind line, up to where the kind begins. */
  const UNHANDLED_HEAD = reprobeUnhandledLine(KEY, THROWN_MARK).split(THROWN_MARK)[0]!
  /** Every raw console.error argument list, so a leak in an error object shows. */
  let errArgs: unknown[][]
  let origConsoleError: typeof console.error

  const lines = () => errArgs.map((args) => args.map(String).join(' '))
  const linesStarting = (prefix: string) => lines().filter((l) => l.startsWith(prefix) && l.includes(`persona=${KEY}`))
  /** The re-probe's lines for KEY: any builder's line, an unknown line naming what the re-probe threw, or an unhandled-kind line. */
  const reprobeLines = () =>
    lines().filter((l) => [RELAUNCH, STILL_LIVE, PENDING, UNKNOWN].includes(l) || l.startsWith(UNKNOWN_THROWN_HEAD) || l.startsWith(UNHANDLED_HEAD))

  /**
   * makeDeps whose first liveness probe reads `live`, whose reconnect answers
   * `answer` (default: escalate-dead carrying the GONE-based
   * `prompt-row-tmux-gone`), and whose re-probe runs `reprobe`.
   */
  function makeEscalateDeps(
    reprobe: () => Promise<LivenessReading>,
    opts: DepsOpts = {},
    answer: ReconnectSessionResult = ESCALATE_DEAD_WORKING_GONE,
  ): ReturnType<typeof makeDeps> {
    const deps = makeDeps(opts)
    deps.isSessionAlive = async (key) => {
      deps.isSessionAliveCalls.push(key)
      return deps.isSessionAliveCalls.length === 1 ? LIVENESS_READING_LIVE : reprobe()
    }
    deps.reconnectSession = async (key) => {
      deps.reconnectSessionCalls.push(key)
      return answer
    }
    return deps
  }

  /**
   * `DepsOpts` whose kill and failing launch append `['kill', key]` and
   * `['launch', key]` to `timeline`, where a recording observer's notes go
   * too, so the order of the notes and the instance calls shows.
   */
  const timelineOpts = (timeline: unknown[]): DepsOpts => ({
    killSession: async (key) => { timeline.push(['kill', key]); return KILL_SUCCEEDED },
    launchSession: async (key) => { timeline.push(['launch', key]); return false },
  })

  beforeEach(() => {
    errArgs = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errArgs.push(args) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
  })

  /** What follows the re-probe: nothing or a relaunch without a kill. */
  type ReprobeRelaunch = 'none' | 'relaunch'

  test.each<[string, () => Promise<LivenessReading>, ReprobeRelaunch, string, string, SlowRecoveryNote[]]>([
    ['reads dead (a row read: missing) → noteDead, then the same run relaunches once, with no kill and no verdict (the read voids the GONE-based one)', async () => LIVENESS_READING_DEAD_MISSING, 'relaunch', RELAUNCH, '', [['noteDead', KEY]]],
    [
      'installation failure reads unknown and preserves recovery state',
      async () => LIVENESS_READING_DEAD_INSTALL_GONE,
      'none',
      UNKNOWN,
      KEY,
      [],
    ],
    [
      'throws → read unknown, never dead: nothing is killed or launched, nothing counted, the arm hook is called once, the observer is told nothing; the failure is logged as its redacted description',
      async () => {
        throw Object.assign(new Error(`status refused (${sentinelInMessage('reprobe')})`), { code: 'EIO', note: LEAK_SENTINEL })
      },
      'none',
      `${UNKNOWN_THROWN_HEAD}Error code=EIO message="status refused (${REDACTED_SENTINEL_TAIL})" at `,
      KEY,
      [],
    ],
    ['reads unknown → nothing is killed or launched, nothing counted, the arm hook is called once, the observer is told nothing', async () => LIVENESS_READING_UNKNOWN, 'none', UNKNOWN, KEY, []],
    [
      'answers a reading of a kind no reading names (cast) → read unknown, never the unhandled-kind line: nothing is killed or launched, nothing counted, the arm hook is called once, the observer is told nothing',
      async () => ({ kind: 'zombie' }) as unknown as LivenessReading,
      'none',
      UNKNOWN,
      KEY,
      [],
    ],
    [
      'reads pending → its session has not started: nothing is killed or launched, nothing counted, nothing armed; noteOther with the pending re-probe reason, never noteLive',
      async () => LIVENESS_READING_PENDING,
      'none',
      PENDING,
      '',
      [['noteOther', KEY, RESTART_SLOW_RECOVERY_OTHER_PENDING_REPROBE]],
    ],
    [
      'still reads live → noteLive; nothing is killed or launched, nothing counted or armed; the row may stay live for further ticks',
      async () => LIVENESS_READING_LIVE,
      'none',
      STILL_LIVE,
      '',
      [['noteLive', KEY]],
    ],
  ])('the re-probe %s', async (_label, reprobe, relaunch, line, armedKey, notes) => {
    // One failure on record and a failed launch, so the count shows whether the
    // launch was attempted, and a reset would show too (the escalate-dead
    // verdict itself never counts: single counting site).
    recordFailure(KEY)
    const timeline: unknown[] = []
    const deps = makeEscalateDeps(reprobe, timelineOpts(timeline))
    deps.slowRecovery = recordingSlowRecovery(timeline)
    const run = awaitRuns(deps)
    initRestart(deps)

    await run.tick(KEY, CWD)

    const relaunched = relaunch !== 'none'
    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY])
    expect(deps.reconnectSessionCalls).toEqual([KEY])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual(relaunched ? [KEY] : [])
    // the relaunch carries the GONE-based verdict the answer carried, unless the re-probe's read voided it.
    expect(deps.launchSessionCalls.map((c) => c.deadEvidence)).toEqual(relaunched ? [undefined] : [])
    // The re-probe's note, told before the same run's kill and relaunch.
    expect(timeline).toEqual([...notes, ...(relaunched ? [['launch', KEY]] : [])])
    expect(getFailureCount(KEY)).toBe(relaunched ? 2 : 1)
    expect(deps.armRetryTimerCalls).toEqual(armedKey === '' ? [] : [armedKey])
    // restart.ts re-arms nothing either way: the health-check tick is the retry driver.
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    // Exactly one of the re-probe's lines, and it is this case's.
    const reprobed = reprobeLines()
    expect(reprobed).toHaveLength(1)
    expect(reprobed[0]).toStartWith(line)
    assertNoLeak({ errArgs })
  })

  test.each<[string, 'shutdown' | 'not-up', string, number]>([
    ['the server starts shutting down', 'shutdown', `[slack] Skipping restart — server is shutting down (persona=${KEY})`, 3],
    ['the persona stops being up', 'not-up', `[slack] Skipping restart for persona=${KEY} — the persona is no longer up; its instance is left as it is`, 4],
  ])('%s while the re-probe is pending: though the row now reads dead, nothing is killed or launched; the count is unchanged; the skip is logged once; the observer is told nothing', async (_label, flip, skipLine, gateAsks) => {
    // One failure on record, so a reset or a counted launch would show.
    recordFailure(KEY)
    let shuttingDown = false
    let up = true
    const asked: string[] = []
    const notes: SlowRecoveryNote[] = []
    const deps = makeEscalateDeps(async () => {
      if (flip === 'shutdown') shuttingDown = true
      else up = false
      return LIVENESS_READING_DEAD
    }, { launchSessionResult: false })
    deps.isShuttingDown = () => shuttingDown
    deps.canRestart = (key) => { asked.push(key); return up }
    deps.slowRecovery = recordingSlowRecovery(notes)
    const run = awaitRuns(deps)
    initRestart(deps)

    await run.tick(KEY, CWD)

    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY])
    expect(deps.reconnectSessionCalls).toEqual([KEY])
    // Asked when scheduled, when the timer fired and after the first probe; the
    // not-up case is asked once more after the re-probe, while shutdown returns
    // before the gate is asked.
    expect(asked).toEqual(Array(gateAsks).fill(KEY))
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(KEY)).toBe(1)
    expect(isRestartPendingOrActive(KEY)).toBe(false)
    expect(lines().filter((l) => l === skipLine)).toHaveLength(1)
    expect(linesStarting(RELAUNCH)).toEqual([])
    expect(linesStarting('[slack] Relaunching session')).toEqual([])
    // a run its gates stop after the re-probe tells nothing.
    expect(notes).toEqual([])
  })

  const ADAPTER_VERDICTS: readonly DeadEvidenceSource[] = [...ESCALATE_DEAD_VERDICTS, DEAD_SESSION_CAUSE_ROW_READ_FINISHED]
  const CARRIED_VERDICTS: ReadonlyArray<readonly [string, ReconnectSessionResult, CarriedDeadEvidence | undefined, boolean]> = [
    ...ADAPTER_VERDICTS.map((verdict) => [`the verdict ${verdict}`, escalateDeadWith(verdict), carriedDeadEvidenceOf(verdict), DEAD_EVIDENCE_OF[verdict]] as const),
    ['no verdict (a bare escalate-dead)', 'escalate-dead', undefined, false],
  ]
  /** Authoritative terminal or absent-row readings. */
  const DEAD_REPROBES: ReadonlyArray<readonly [string, DeadLivenessReading]> = [
    ['the row ended', LIVENESS_READING_DEAD_ENDED],
    ['the row missing', LIVENESS_READING_DEAD_MISSING],
    ['no row (ErrSpawnNotFound)', LIVENESS_READING_DEAD_NO_ROW],
  ]

  test.each(CARRIED_VERDICTS.flatMap(([label, answer, carried, gone]) => DEAD_REPROBES.map(([reads, reading]) => [label, reads, answer, carried, gone, reading] as const)))('escalate-dead carrying %s, then an authoritative dead re-probe reading %s → one relaunch without a kill; GONE evidence is voided', async (_label, _reads, answer, carried, gone, reading) => {
    const timeline: unknown[] = []
    const deps = makeEscalateDeps(async () => reading, timelineOpts(timeline), answer)
    const run = awaitRuns(deps)
    initRestart(deps)

    await run.tick(KEY, CWD)

    const voided = gone
    const handed = voided ? undefined : carried
    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY])
    expect(timeline).toEqual([['launch', KEY]])
    expect(deps.killSessionReads).toEqual([])
    expect(deps.launchSessionCalls).toEqual([{ key: KEY, cwd: CWD, sessionId: undefined, ...(handed === undefined ? {} : { deadEvidence: handed }) }])
    const noKillLine = voided ? relaunchWithoutKillLine(KEY, carried, RELAUNCH_NO_KILL_VERDICT_VOIDED, reading) : relaunchWithoutKillLine(KEY, carried)
    expect(lines().filter((l) => l.startsWith(`[slack] No kill before the `))).toEqual([noKillLine])
    expect(lines().filter((l) => l.startsWith(`[slack] Relaunching session for persona=${KEY} `))).toEqual([
      relaunchAfterKillLine(KEY, CWD, RELAUNCH_KILL_NONE),
    ])
    assertNoLeak({ errArgs })
  })


  // The literal pins of the decision's new lines (the not-dead-evidence form's are in the REPRO case).
  test('the no-kill lines for a row read and a voided verdict, and the kill\'s void lines, as logged', () => {
    const verdict = ESCALATE_DEAD_WORKING_GONE.deadEvidence!
    expect(relaunchWithoutKillLine(KEY, undefined, RELAUNCH_NO_KILL_ROW_READ, LIVENESS_READING_DEAD_ENDED)).toBe(
      `[slack] No kill before the launch for persona=${KEY} — its liveness read found the row ended: no kill is sent for a row just read finished or gone, which proves nothing about a worker, and a launch that started since that read is not the one it saw; the launch carries no verdict`,
    )
    expect(relaunchWithoutKillLine(KEY, verdict, RELAUNCH_NO_KILL_VERDICT_VOIDED, LIVENESS_READING_DEAD_NO_ROW)).toBe(
      `[slack] No kill before the relaunch for persona=${KEY} — its escalate-dead verdict (verdict=prompt-row-tmux-gone) is dead evidence, but the re-probe found no row (ErrSpawnNotFound), which voids it (dead evidence covers one life): the relaunch carries no verdict`,
    )
    expect(killVoidsVerdictLine(KEY, verdict)).toBe(
      `[slack] The kill before the relaunch for persona=${KEY} answered ErrSpawnNotFound (the row is gone), which voids its escalate-dead verdict (verdict=prompt-row-tmux-gone; dead evidence covers one life): the relaunch carries no verdict`,
    )
    expect(killVoidsVerdictLine(KEY, verdict, KILL_ROW_FINISHED_MISSING)).toBe(
      `[slack] The kill before the relaunch for persona=${KEY} ended its tries at a status read that found the row missing, which voids its escalate-dead verdict (verdict=prompt-row-tmux-gone; dead evidence covers one life): the relaunch carries no verdict`,
    )
  })

  // (no kill outside the live-row sequence): after any
  // escalate-dead answer, a re-probe that does not read `dead` kills and
  // relaunches nothing.
  test.each(CARRIED_VERDICTS.flatMap(([label, answer]) => ([
    ['live', LIVENESS_READING_LIVE],
    ['pending', LIVENESS_READING_PENDING],
    ['unknown', LIVENESS_READING_UNKNOWN],
  ] as const).map(([reads, reading]) => [label, reads, answer, reading] as const)))('escalate-dead carrying %s, then a re-probe reading %s → no kill and no relaunch', async (_label, _reads, answer, reading) => {
    const deps = makeEscalateDeps(async () => reading, {}, answer)
    const run = awaitRuns(deps)
    initRestart(deps)

    await run.tick(KEY, CWD)

    expect(deps.isSessionAliveCalls).toEqual([KEY, KEY])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
  })

  // the slow-recovery observer (`RestartDeps.slowRecovery`)
  // beyond the re-probe: a dead first probe, a reconnect ending with another
  // verdict, a pending first probe and a session already connected, the runs
  // that tell nothing, a note that throws, and a run with no observer.
  describe('what each restart run tells the slow-recovery observer', () => {
    test.each<[string, DeadLivenessReading, SlowRecoveryNote, KillSuccessOutcome | undefined]>([
      ['a row read of ended → noteDead', LIVENESS_READING_DEAD_ENDED, ['noteDead', KEY], undefined],
      ['a row read of missing → noteDead', LIVENESS_READING_DEAD_MISSING, ['noteDead', KEY], undefined],
      ['a row read of no row (ErrSpawnNotFound) → noteDead', LIVENESS_READING_DEAD_NO_ROW, ['noteDead', KEY], undefined],
      ['a reading with no row state → noteDead', LIVENESS_READING_DEAD, ['noteDead', KEY], undefined],
    ])('a first liveness probe reading dead from %s, told before any kill and the launch; no reconnect', async (_label, reading, note, killAnswer) => {
      const timeline: unknown[] = []
      const deps = makeDeps({
        isSessionAliveResult: reading,
        ...timelineOpts(timeline),
        killSession: async (key) => { timeline.push(['kill', key]); return killAnswer ?? KILL_SUCCEEDED },
      })
      deps.slowRecovery = recordingSlowRecovery(timeline)
      const run = awaitRuns(deps)
      initRestart(deps)

      await run.tick(KEY, CWD)

      const killed = killAnswer !== undefined
      expect(deps.isSessionAliveCalls).toEqual([KEY])
      expect(deps.reconnectSessionCalls).toEqual([])
      expect(timeline).toEqual([note, ...(killed ? [['kill', KEY]] : []), ['launch', KEY]])
      expect(deps.killSessionReads).toEqual(killed ? [reading] : [])
      // no escalate-dead answer, so the launch carries no verdict.
      expect(deps.launchSessionCalls).toEqual([{ key: KEY, cwd: CWD, sessionId: undefined }])
      expect(lines().filter((l) => l.startsWith('[slack] No kill before the '))).toEqual(
        killed ? [] : [relaunchWithoutKillLine(KEY, undefined, RELAUNCH_NO_KILL_ROW_READ, reading)],
      )
      expect(lines().filter((l) => l.startsWith(`[slack] Relaunching session for persona=${KEY} `))).toEqual([
        relaunchAfterKillLine(KEY, CWD, killAnswer ?? RELAUNCH_KILL_NONE),
      ])
      expect(lines().filter((l) => l.startsWith('[slack] The kill before the relaunch '))).toEqual([])
      expect(run.outcomes).toEqual([RESTART_OUTCOME_COUNTED_FAILURE])
    })

    test.each<[string, (key: string) => Promise<ReconnectSessionResult>, RestartWorkOutcome]>([
      ['success', async () => 'success', RESTART_OUTCOME_RECONNECTED],
      ['transient', async () => 'transient', RESTART_OUTCOME_RECONNECT_DEFERRED],
      ['pending (its own read found the row pending)', async () => 'pending', RESTART_OUTCOME_PENDING_DEFERRED],
      ['nothing', async () => undefined, RESTART_OUTCOME_RECONNECT_DEFERRED],
      ['by throwing', async () => { throw new Error('reconnect broke') }, RESTART_OUTCOME_RECONNECT_DEFERRED],
    ])('a first probe reading live and a reconnect answering %s → one noteOther with the other-verdict reason; no re-probe, kill or launch', async (_label, reconnect, outcome) => {
      const notes: SlowRecoveryNote[] = []
      const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
      deps.reconnectSession = reconnect
      deps.slowRecovery = recordingSlowRecovery(notes)
      const run = awaitRuns(deps)
      initRestart(deps)

      await run.tick(KEY, CWD)

      expect(notes).toEqual([['noteOther', KEY, RESTART_SLOW_RECOVERY_OTHER_VERDICT]])
      expect(deps.isSessionAliveCalls).toEqual([KEY])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
      expect(run.outcomes).toEqual([outcome])
      assertNoLeak({ errArgs })
    })

    /** Changes the escalate-dead deps (whose re-probe reads dead) so the run stops before its reconnect. */
    type StopBeforeTelling = (deps: ReturnType<typeof makeDeps>) => void
    test.each<[string, StopBeforeTelling, RestartWorkOutcome, SlowRecoveryOtherReason]>([
      ['the first probe reads pending', (deps) => { deps.isSessionAlive = async () => LIVENESS_READING_PENDING }, RESTART_OUTCOME_PENDING_DEFERRED, RESTART_SLOW_RECOVERY_OTHER_PENDING_PROBE],
      ['the session is already connected with its stream', (deps) => { deps.isSessionConnected = () => true }, RESTART_OUTCOME_ALREADY_CONNECTED, RESTART_SLOW_RECOVERY_OTHER_VERDICT],
    ])('%s → one noteOther with reason %p; no reconnect, kill or launch', async (_label, stop, outcome, reason) => {
      const notes: SlowRecoveryNote[] = []
      const deps = makeEscalateDeps(async () => LIVENESS_READING_DEAD)
      stop(deps)
      deps.slowRecovery = recordingSlowRecovery(notes)
      const run = awaitRuns(deps)
      initRestart(deps)

      await run.tick(KEY, CWD)

      expect(run.outcomes).toEqual([outcome])
      expect(notes).toEqual([['noteOther', KEY, reason]])
      expect(deps.reconnectSessionCalls).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
    })

    test.each<[string, StopBeforeTelling, RestartWorkOutcome]>([
      ['the first probe reads unknown', (deps) => { deps.isSessionAlive = async () => LIVENESS_READING_UNKNOWN }, RESTART_OUTCOME_LIVENESS_UNKNOWN],
      ['the first probe throws', (deps) => { deps.isSessionAlive = async () => { throw new Error('status broke') } }, RESTART_OUTCOME_LIVENESS_UNKNOWN],
      [
        'the persona stops being up during a first probe that reads dead',
        (deps) => {
          let up = true
          deps.canRestart = () => up
          deps.isSessionAlive = async () => { up = false; return LIVENESS_READING_DEAD }
        },
        RESTART_OUTCOME_NOT_UP,
      ],
      [
        'the escalate-dead reconnect\'s sweep latches the persona',
        (deps) => {
          let latched = false
          deps.isLatched = () => latched
          deps.reconnectSession = async () => { latched = true; return ESCALATE_DEAD_WORKING_GONE }
        },
        RESTART_OUTCOME_LATCHED,
      ],
      [
        'the persona latches during a re-probe that reads dead',
        (deps) => {
          let latched = false
          deps.isLatched = () => latched
          const probe = deps.isSessionAlive
          deps.isSessionAlive = async (key) => {
            const reading = await probe(key)
            if (deps.isSessionAliveCalls.length === 2) latched = true
            return reading
          }
        },
        RESTART_OUTCOME_LATCHED,
      ],
    ])('%s → the observer is told nothing; nothing is killed or launched', async (_label, stop, outcome) => {
      const notes: SlowRecoveryNote[] = []
      const deps = makeEscalateDeps(async () => LIVENESS_READING_DEAD)
      stop(deps)
      deps.slowRecovery = recordingSlowRecovery(notes)
      const run = awaitRuns(deps)
      initRestart(deps)

      await run.tick(KEY, CWD)

      expect(run.outcomes).toEqual([outcome])
      expect(notes).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
    })

    test.each<[keyof RestartSlowRecoveryObserver, LivenessReading, boolean, RestartWorkOutcome]>([
      ['noteLive', LIVENESS_READING_LIVE, false, RESTART_OUTCOME_RECONNECT_DEFERRED],
      ['noteDead', LIVENESS_READING_DEAD_MISSING, true, RESTART_OUTCOME_LAUNCHED],
    ])('a %s that throws is logged once as its redacted description and changes nothing else: the run goes on as without the observer', async (note, reading, relaunched, outcome) => {
      const broke = (): never => {
        throw Object.assign(new Error(`note broke (${sentinelInMessage('note')})`), { note: LEAK_SENTINEL })
      }
      const deps = makeEscalateDeps(async () => reading)
      deps.slowRecovery = { noteLive: broke, noteDead: broke, noteInstallGone: broke, noteOther: broke }
      const run = awaitRuns(deps)
      initRestart(deps)

      await run.tick(KEY, CWD)

      const failed = lines().filter((l) => l.startsWith('[slack] restart: the slow-recovery '))
      expect(failed).toHaveLength(1)
      expect(failed[0]).toStartWith(`[slack] restart: the slow-recovery ${note} failed for persona=${KEY}: Error message="note broke (${REDACTED_SENTINEL_TAIL})" at `)
      expect(run.outcomes).toEqual([outcome])
      // the dead re-probe read the row, so no kill either way.
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual(relaunched ? [KEY] : [])
      expect(getFailureCount(KEY)).toBe(0)
      assertNoLeak({ errArgs })
    })

    test.each<[string, LivenessReading]>([
      ['live', LIVENESS_READING_LIVE],
      ['pending', LIVENESS_READING_PENDING],
      ['dead (a row read)', LIVENESS_READING_DEAD],
    ])('with no observer, a run whose re-probe reads %s makes the same calls, logs the same lines and answers the same outcome as with one', async (_label, reading) => {
      /** One run from a clean restart and backoff state, with or without a recording observer. */
      const runOnce = async (withObserver: boolean) => {
        _resetRestartState()
        _resetBackoffState()
        errArgs = []
        const notes: SlowRecoveryNote[] = []
        const deps = makeEscalateDeps(async () => reading)
        if (withObserver) deps.slowRecovery = recordingSlowRecovery(notes)
        const run = awaitRuns(deps)
        initRestart(deps)
        await run.tick(KEY, CWD)
        const { isSessionAliveCalls, reconnectSessionCalls, killSessionCalls, launchSessionCalls, onCapReachedCalls, armRetryTimerCalls } = deps
        const recorded = { isSessionAliveCalls, reconnectSessionCalls, killSessionCalls, launchSessionCalls, onCapReachedCalls, armRetryTimerCalls }
        return { notes, run: { recorded, outcomes: run.outcomes, failures: getFailureCount(KEY), lines: lines() } }
      }

      const withOne = await runOnce(true)
      const withNone = await runOnce(false)

      // The observer was told the reading, so the run is one that tells it something.
      expect(withOne.notes).toHaveLength(1)
      expect(withNone.run).toEqual(withOne.run)
    })
  })
})

// ---------------------------------------------------------------------------
// Restart-triggered launches: one in flight per persona (
// row 4). `RestartDeps.launchSession` is the session manager's REAL
// launch adapter, so each restart launch goes through `spawnForPersona`'s
// per-persona single-flight, and `RestartDeps.killSession` is server.ts's REAL
// kill adapter (`_buildKillSessionAdapter`). restart.ts itself does not stop a
// second timer for a persona whose launch is still running: the kill adapter
// must not kill the session that launch is bringing up, and the session
// manager must join that launch instead of starting a second ladder.
//
// `holdSpawns` keeps the stub AD client's `spawn` open per instance ID, so a
// launch can be kept in flight while a second restart fires. `status` answers

//) stops at its first lap; a case awaits that stop

// launch, and afterEach stops any still running. No launch path runs tmux,
// the `config_dir` label derives from a temp home, and every persona path
// lies under a temp directory removed in afterEach.
// ---------------------------------------------------------------------------

describe('restart: one in-flight launch per persona', () => {
  let dir: string
  let config: PersonaConfig
  let a: Persona
  let b: Persona
  /** Instance IDs whose `spawn` is held open until released. */
  let holdIds: Set<string>
  let hold: SpawnHold
  /** Every `kill` the stub AD client received. */
  let killCalls: KillParams[]
  /** Each result restart received from `launchSession`, in settle order. */
  let launchResults: Array<{ key: string; ok: LaunchSessionResult }>
  /** Session-manager notices (spawn-failure notices land here). */
  let notices: Array<{ key: string; text: string }>
  /** console.error lines written during the test. */
  let errLines: string[]
  let origConsoleError: typeof console.error

  function spawnsFor(p: Persona): SpawnParams[] {
    return hold.calls.filter((c) => c.instance_id === personaInstanceId(p.key))
  }

  function killsFor(p: Persona): number {
    return killCalls.filter((k) => k.instance_id === personaInstanceId(p.key)).length
  }

  function skipLine(p: Persona): string {
    return `[slack] killSession (restart adapter): launch already in flight for persona=${p.key} — not killing`
  }

  function makeInFlightDeps(): ReturnType<typeof makeDeps> {
    return makeDeps({
      isSessionAliveResult: LIVENESS_READING_DEAD_ENDED,
      killSession: _buildKillSessionAdapter(),
      launchSession: async (key) => {
        const ok = await launchPersonaSession(key, config)
        launchResults.push({ key, ok })
        return ok
      },
    })
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-inflight-'))
    config = makeMultiPersonaConfig([{ name: 'alpha_bot' }, { name: 'beta_bot' }], dir)
    installAppliedLookup(() => config)
    ;[a, b] = config.personas as [Persona, Persona]
    holdIds = new Set()
    killCalls = []
    launchResults = []
    notices = []
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }

    const stub = makeStubClient({ statusFn: () => (cannedStatusResult({ state: 'waiting' })), killCalls })
    hold = holdSpawns(stub, (id) => holdIds.has(id))
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    setSessionNotifier((key, text) => { notices.push({ key, text }) })

    _resetInFlightLaunches()
    _setSpawnHomeDir(dir)
    setCscbServerLabelValue(cscbServerLabelValue(realpathSync(dir)))

  })

  afterEach(async () => {
    // Let any launch a failed assertion left held settle before tearing down.
    hold.releaseAll()
    await Bun.sleep(WAIT_MS)
    await forgetLaunchRecords()
    console.error = origConsoleError
    cancelAllRestartTimers()
    resetClientForTests()
    _resetOutageState()
    setSessionNotifier(undefined)
    _resetSpawnHomeDir()

    rmSync(dir, { recursive: true, force: true })
  })

  test('kill adapter: no kill for a persona whose launch is in flight (skip logged); another persona is killed meanwhile; kills once the launch settles', async () => {
    holdIds.add(personaInstanceId(a.key))
    const launch = launchPersonaSession(a.key, config)
    await hold.entered(personaInstanceId(a.key))
    expect(isLaunchInFlight(a.key)).toBe(true)
    const killSession = _buildKillSessionAdapter()

    await killSession(a.key, LIVENESS_READING_DEAD_ENDED)
    expect(killCalls).toEqual([])
    expect(errLines).toContain(skipLine(a))

    await killSession(b.key, LIVENESS_READING_DEAD_ENDED)
    expect(killCalls.map((k) => k.instance_id)).toEqual([personaInstanceId(b.key)])
    expect(errLines).not.toContain(skipLine(b))

    hold.release(personaInstanceId(a.key))
    expect(await launch).toBe(true)
    expect(isLaunchInFlight(a.key)).toBe(false)

    await killSession(a.key, LIVENESS_READING_DEAD_ENDED)
    expect(killCalls.map((k) => k.instance_id)).toEqual([personaInstanceId(b.key), personaInstanceId(a.key)])
    expect(errLines.filter((l) => l === skipLine(a))).toHaveLength(1)
  })

  test('same persona: a second restart while the first launch is held neither kills it nor spawns again — it joins; both launches resolve alike; a later restart spawns again', async () => {
    const deps = makeInFlightDeps()
    initRestart(deps)
    holdIds.add(personaInstanceId(a.key))

    // The first launch is held inside `spawn`.
    scheduleRestart(a.key, a.working_directory)
    await Bun.sleep(WAIT_MS)
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([a.key])
    expect(killsFor(a)).toBe(0)
    expect(spawnsFor(a)).toHaveLength(1)
    expect(launchResults).toEqual([])

    // Second restart for A fires while the first launch is still in flight:
    // Its launch joins the one already running.
    scheduleRestart(a.key, a.working_directory)
    await Bun.sleep(WAIT_MS)
    expect(deps.killSessionCalls).toEqual([])
    expect(killsFor(a)).toBe(0)
    expect(errLines).not.toContain(skipLine(a))
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([a.key, a.key])
    expect(spawnsFor(a)).toHaveLength(1)
    expect(hold.held()).toHaveLength(1)
    expect(launchResults).toEqual([])

    // Release the one held spawn: both launchSession calls resolve true.
    hold.release(personaInstanceId(a.key))
    await Bun.sleep(WAIT_MS)
    expect(launchResults).toEqual([{ key: a.key, ok: true }, { key: a.key, ok: true }])

    expect(spawnsFor(a)).toHaveLength(1)
    expect(getFailureCount(a.key)).toBe(0)
    expect(isRestartPendingOrActive(a.key)).toBe(false)

    // Once the launch settles, another restart starts a new ladder.
    holdIds.clear()
    scheduleRestart(a.key, a.working_directory)
    await Bun.sleep(WAIT_MS)
    expect(killsFor(a)).toBe(0)
    expect(spawnsFor(a)).toHaveLength(2)
    expect(launchResults).toHaveLength(3)
    expect(launchResults[2]).toEqual({ key: a.key, ok: true })
    expect(hold.calls.every((c) => c.instance_id === personaInstanceId(a.key))).toBe(true)
    expect(errLines.filter((l) => l === skipLine(a))).toHaveLength(0)
  })

  test('same persona: a joined launch that fails with a LAUNCH FAILURE counts one failure per launchSession boolean restart receives (single counting site); nothing is killed and no spawn is made in its place', async () => {
    const deps = makeInFlightDeps()
    initRestart(deps)
    holdIds.add(personaInstanceId(a.key))

    scheduleRestart(a.key, a.working_directory)
    await Bun.sleep(WAIT_MS)
    scheduleRestart(a.key, a.working_directory)
    await Bun.sleep(WAIT_MS)
    expect(deps.launchSessionCalls).toHaveLength(2)
    expect(killsFor(a)).toBe(0)
    expect(spawnsFor(a)).toHaveLength(1)
    expect(getFailureCount(a.key)).toBe(0)

    // The one held spawn fails with a LAUNCH FAILURE (ErrTmuxSessionCreate,
    //): the one shared ladder answers `failed` with no kill and
    // no spawn in its place, so each launchSession call hands restart
    // `false`, and each is counted.
    const launchFailure = errTmuxSessionCreate('spawn')
    hold.fail(personaInstanceId(a.key), launchFailure)
    await Bun.sleep(WAIT_MS)
    expect(launchResults).toEqual([{ key: a.key, ok: false }, { key: a.key, ok: false }])
    expect(getFailureCount(a.key)).toBe(2)
    // One ladder ran: one spawn and one spawn-failure notice for A.
    expect(spawnsFor(a)).toHaveLength(1)
    expect(killsFor(a)).toBe(0)
    expect(hold.held()).toEqual([])
    expect(notices.map((n) => n.key)).toEqual([a.key])
    expect(notices[0]!.text).toContain(launchFailure.errName)
  })

  test('different persona: while A\'s launch is held, a restart for B spawns B and completes without waiting for A', async () => {
    const deps = makeInFlightDeps()
    initRestart(deps)
    holdIds.add(personaInstanceId(a.key))

    scheduleRestart(a.key, a.working_directory)
    await Bun.sleep(WAIT_MS)
    expect(spawnsFor(a)).toHaveLength(1)
    expect(launchResults).toEqual([])

    scheduleRestart(b.key, b.working_directory)
    await Bun.sleep(WAIT_MS)
    // B completes its own launch while A remains held.
    expect(killsFor(b)).toBe(0)
    expect(errLines).not.toContain(skipLine(b))
    expect(spawnsFor(b)).toHaveLength(1)
    expect(spawnsFor(b)[0]!.cwd).toBe(b.working_directory)
    expect(launchResults).toEqual([{ key: b.key, ok: true }])
    expect(hold.held()).toEqual([personaInstanceId(a.key)])
    expect(getFailureCount(b.key)).toBe(0)

    hold.release(personaInstanceId(a.key))
    await Bun.sleep(WAIT_MS)

    expect(launchResults).toEqual([{ key: b.key, ok: true }, { key: a.key, ok: true }])
    expect(spawnsFor(a)).toHaveLength(1)
    expect(spawnsFor(b)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Restart-triggered relaunches use the session manager's real launch adapter
// over isolated working/config directories and a recording AD stub.
// ---------------------------------------------------------------------------

describe('restart: the real launch adapter uses the applied configuration', () => {
  let dir: string
  let configDir: string
  let errLines: string[]
  let origConsoleError: typeof console.error
  /** The stub's spawn and resume calls, in order. */
  let events: string[]
  let spawnCalls: SpawnParams[]
  let resumeCalls: ResumeParams[]
  let sendKeysCalls: SendKeysParams[]
  let findMissingCalls: FindMissingParams[]
  let killCalls: KillParams[]
  const registered = new Set<string>()

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-launch-'))
    configDir = join(dir, 'claude-config')
    mkdirSync(configDir)
    events = []
    spawnCalls = []
    resumeCalls = []
    sendKeysCalls = []
    findMissingCalls = []
    killCalls = []
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
    setSessionNotifier(() => {})
    _resetInFlightLaunches()
    _setSpawnHomeDir(dir)
    setCscbServerLabelValue(cscbServerLabelValue(realpathSync(dir)))

  })

  afterEach(async () => {
    await forgetLaunchRecords()
    console.error = origConsoleError
    cancelAllRestartTimers()
    resetClientForTests()
    _resetOutageState()
    setSessionNotifier(undefined)
    _resetSpawnHomeDir()
    _resetNow()
    for (const key of registered) unregisterSession(key)
    registered.clear()
    rmSync(dir, { recursive: true, force: true })
  })

  /**
   * One persona, `Alpha Desk` (a hashed key), with the given effective
   * stop_hook_bootstrap and its own claude_config_dir, and a stub AD client whose row is gone (`row: 'gone'`,
   * the spawn succeeds) or `ended` (the spawn collides and the row resumes).
   */
  function setup(stopHookBootstrap: boolean, row: 'gone' | 'ended' | 'waiting') {
    const config = makeMultiPersonaConfig(
      [{ name: 'Alpha Desk', claude_config_dir: configDir, stop_hook_bootstrap: stopHookBootstrap }],
      dir,
      { agent_director_poll_interval_ms: 1 },
    )
    installAppliedLookup(() => config)
    const [a] = config.personas as [Persona]
    mkdirSync(a.working_directory, { recursive: true })
    const stub = observeLaunchCalls(makeStubClient({
      statusFn: () => (cannedStatusResult({ state: 'waiting' })),
      spawnCalls,
      resumeCalls,
      sendKeysCalls,
      findMissingCalls,
      killCalls,
      spawnQueue: row === 'ended' ? [cannedErr<SpawnResult>(errInstanceIdCollision())] : undefined,
      getResult: cannedGetResult({ state: row === 'waiting' ? 'waiting' : 'ended' }, a, dir),
    }), (call) => {
      events.push(call)
    })
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    return { config, a, stub }
  }

  /** Poll (foreground) until `cond` holds or `ms` elapse. */
  async function waitFor(cond: () => boolean, ms = 1000): Promise<void> {
    const deadline = Date.now() + ms
    while (!cond() && Date.now() < deadline) await Bun.sleep(5)
  }

  // Relaunch through the real adapter; the ladder matrices are covered in
  // session-manager.test.ts.
  test('dead session, ended row: the optimistic spawn collides, then the row resumes', async () => {
    const { config, a } = setup(false, 'ended')
    const results: LaunchSessionResult[] = []
    const deps = makeDeps({
      isSessionAliveResult: LIVENESS_READING_DEAD_ENDED,
      launchSession: async (key) => {
        const ok = await launchPersonaSession(key, config)
        results.push(ok)
        return ok
      },
    })
    initRestart(deps)

    scheduleRestart(a.key, a.working_directory)
    await waitFor(() => results.length > 0)

    // no kill for a row just read `ended`.
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([a.key])
    // a resume answers resumed-unreported; its row reads waiting, so no failure is counted for it.
    expect(results).toEqual([LAUNCH_RESUMED_UNREPORTED])
    expect(events).toEqual(['spawn', 'resume'])
    expect(resumeCalls).toHaveLength(1)
    expect(getFailureCount(a.key)).toBe(0)
  })

  test('live session: the restart reconnects through the real adapter without launching', async () => {
    const { a, stub } = setup(true, 'waiting')
    const sendKeys = stub.sendKeys.bind(stub)
    stub.sendKeys = async params => {
      const result = await sendKeys(params)
      if (params.key === 'Enter') {
        registered.add(a.key)
        registerSession(a.working_directory, a.key, makeTransport('restart-live-connected'), makeSessionServer([]))
      }
      return result
    }
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    deps.reconnectSession = _buildReconnectSessionAdapter()
    initRestart(deps)

    scheduleRestart(a.key, a.working_directory)
    await waitFor(() => sendKeysCalls.length > 0 && !isRestartPendingOrActive(a.key))

    expect(sendKeysCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(a.key), personaInstanceId(a.key)])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(events).toEqual([])
    expect(spawnCalls).toEqual([])
  })

  test.each([false, true])('b.ehz: restart accounting through the real adapter requires a fresh MCP entry (connects during confirmation: %s)', async connects => {
    const { a } = setup(true, 'waiting')
    const clock = createFakeClock()
    const life = createDeliveryLifecycle({ clock })
    _setNow(clock.now)
    const prior = registerSession(a.working_directory, a.key, makeTransport('restart-disconnected'), makeSessionServer([]))
    registered.add(a.key)
    prior.connected = false
    life.defer(a.key)
    _setDeliveryLifecycle({ ...life, pause: async ms => {
      await clock.advance(ms)
      if (connects && sendKeysCalls.at(-1)?.key === 'Enter' && getSessionByPersona(a.key) === prior) {
        registerSession(a.working_directory, a.key, makeTransport('restart-confirmed'), makeSessionServer([]))
      }
    } })
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    deps.isSessionConnected = key => getSessionByPersona(key)?.connected === true
    const adapter = _buildReconnectSessionAdapter()
    deps.reconnectSession = async key => {
      deps.reconnectSessionCalls.push(key)
      return adapter(key)
    }
    initRestart(deps)
    for (let count = 0; count < RESTART_FAILURE_CAP - 1; count++) recordFailure(a.key)
    const accounting = () => ({ count: getFailureCount(a.key), capped: isAtCap(a.key, RESTART_FAILURE_CAP), delay: nextBackoffDelay(a.key, 1) })
    const before = accounting()
    try {
      // The in-turn retry reaches restartWorkSteps without a real restart timer.
      const outcome = await runRestartRetryInTurn(a.key, a.working_directory, () => false)
      expect({ outcome, accounting: accounting(), deferred: life.deferred(a.key) !== undefined }).toEqual({
        outcome: connects ? RESTART_OUTCOME_RECONNECTED : RESTART_OUTCOME_RECONNECT_DEFERRED,
        accounting: connects ? { count: 0, capped: false, delay: nextBackoffDelay('unfailed-persona', 1) } : before,
        deferred: !connects,
      })
      expect(getSessionByPersona(a.key)?.connected).toBe(connects)
      if (connects) expect(getSessionByPersona(a.key)).not.toBe(prior)
      else expect(getSessionByPersona(a.key)).toBe(prior)
      expect(deps.reconnectSessionCalls).toEqual([a.key])
      expect(sendKeysCalls.map(call => [call.instance_id, call.key ?? 'text'])).toEqual([
        [personaInstanceId(a.key), 'text'], [personaInstanceId(a.key), 'Enter'],
      ])
      expect([deps.killSessionCalls, deps.launchSessionCalls, deps.onCapReachedCalls, deps.armRetryTimerCalls, findMissingCalls, killCalls, spawnCalls, resumeCalls, events]).toEqual([[], [], [], [], [], [], [], [], []])
      expect(life.owner(a.key)).toBe('free')
    } finally {
      await life.stop()
      _setDeliveryLifecycle(undefined)
    }
  })

  test.each(['reactivate', 'replace lifecycle', 'stop', 'forget', 'lose eligibility'] as const)(
    'b.ehz TR2: %s during adapter confirmation rejects a late connection without rearming or changing accounting', async cancellation => {
      const { a } = setup(true, 'waiting')
      const clock = createFakeClock()
      const life = createDeliveryLifecycle({ clock })
      const replacement = createDeliveryLifecycle({ clock })
      const retries: string[] = []
      for (const owner of [life, replacement]) owner.setReconnect(async key => { retries.push(key) })
      _setNow(clock.now)
      _setDeliveryLifecycle(life)
      let eligible = true
      setPersonaEligibilityQuery(() => eligible)
      const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
      const adapter = _buildReconnectSessionAdapter()
      const answers: ReconnectSessionResult[] = []
      deps.reconnectSession = async key => {
        deps.reconnectSessionCalls.push(key)
        const answer = await adapter(key)
        answers.push(answer)
        return answer
      }
      initRestart(deps)
      for (let count = 0; count < RESTART_FAILURE_CAP - 1; count++) recordFailure(a.key)
      const accounting = () => [getFailureCount(a.key), isAtCap(a.key, RESTART_FAILURE_CAP), nextBackoffDelay(a.key, 1)]
      const before = accounting()
      let work: Promise<RestartRetryOutcome> | undefined
      let settled = false
      try {
        work = runRestartRetryInTurn(a.key, a.working_directory, () => false).then(result => { settled = true; return result })
        await clock.flush()
        await clock.advance(ENTER_DELAY_MS)
        expect(sendKeysCalls.map(call => call.key ?? 'text')).toEqual(['text', 'Enter'])
        expect(life.owner(a.key)).toBe('reconnect')
        expect(life.deferred(a.key)).toBeUndefined()
        expect(settled).toBe(false)
        expect(clock.pending().map(timer => timer.delayMs)).toEqual([TYPED_RECONNECT_POLL_MS])
        expect(getSessionByPersona(a.key)).toBeUndefined()
        const keysBefore = [...sendKeysCalls]

        if (cancellation === 'reactivate') { life.forget(a.key); life.activate(a.key) }
        else if (cancellation === 'replace lifecycle') _setDeliveryLifecycle(replacement)
        else if (cancellation === 'stop') void life.stop()
        else if (cancellation === 'forget') life.forget(a.key)
        else eligible = false
        // This real connected entry arrives after cancellation, before the
        // old confirmation resumes. It cannot authorize that invocation.
        registered.add(a.key)
        const late = registerSession(a.working_directory, a.key, makeTransport('restart-cancelled-late'), makeSessionServer([]))
        expect(late.connected).toBe(true)
        await clock.advance(TYPED_RECONNECT_POLL_MS)
        expect(settled).toBe(true)
        expect(await work).toBe(RESTART_OUTCOME_RECONNECT_DEFERRED)
        expect(answers).toEqual(['transient'])
        expect(accounting()).toEqual(before)
        for (const owner of [life, replacement]) {
          expect(owner.deferred(a.key)).toBeUndefined()
          expect(owner.owner(a.key)).toBe('free')
        }
        expect(clock.pendingCount()).toBe(0)
        // A late retry must not be hidden just beyond this poll.
        await clock.advance(TYPED_RECONNECT_CONFIRM_MS)
        expect(retries).toEqual([])
        expect(clock.pendingCount()).toBe(0)
        expect(sendKeysCalls).toEqual(keysBefore)
        expect(deps.reconnectSessionCalls).toEqual([a.key])
        expect([deps.killSessionCalls, deps.launchSessionCalls, deps.onCapReachedCalls, deps.armRetryTimerCalls, findMissingCalls, killCalls, spawnCalls, resumeCalls, events]).toEqual([[], [], [], [], [], [], [], [], []])
      } finally {
        await life.stop()
        await replacement.stop()
        await Promise.allSettled(work ? [work] : [])
        setPersonaEligibilityQuery(undefined)
        _setDeliveryLifecycle(undefined)
      }
    },
  )

  // next-launch rows: restart.ts keeps no persona
  // values; each relaunch goes through the launch adapter, handed the applied
  // set at that moment (the server's `personaConfig`, which a confirmed
  // apply's step 1 swaps).
  test('claude_config_dir changed between two restarts: the first relaunch uses the old values; the second gives the old-label row a reuse spawn of the same id with the new CLAUDE_CONFIG_DIR (not created yet), and deletes nothing', async () => {
    const newDir = join(dir, 'claude-config-new')
    const configFor = (claude_config_dir: string, stop_hook_bootstrap: boolean) =>
      makeMultiPersonaConfig([{ name: 'Alpha Desk', claude_config_dir, stop_hook_bootstrap }], dir, { agent_director_poll_interval_ms: 1 })
    const before = configFor(configDir, true)
    let applied = before
    installAppliedLookup(() => applied)
    const [a] = before.personas as [Persona]
    mkdirSync(a.working_directory, { recursive: true })
    // The row the first relaunch leaves behind, labelled for the old directory.
    const oldRow = cannedGetResult({ state: 'ended' }, a, dir)
    const deleteCalls: StubDeleteParams[] = []
    const stub = makeStubClient({
      statusFn: () => (cannedStatusResult({ state: 'waiting' })),
      spawnCalls,
      resumeCalls,
      deleteCalls,
      spawnQueue: [
        cannedOk<StubSpawnResult>({ instance_id: personaInstanceId(a.key) }),
        cannedErr<SpawnResult>(errInstanceIdCollision()),
        cannedOk<StubSpawnResult>({ instance_id: personaInstanceId(a.key) }),
      ],
      getResult: oldRow,
    })
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    const results: LaunchSessionResult[] = []
    initRestart(makeDeps({
      launchSession: async (key) => {
        const ok = await launchPersonaSession(key, applied)
        results.push(ok)
        return ok
      },
    }))

    scheduleRestart(a.key, a.working_directory)
    await waitFor(() => results.length === 1)

    expect(results).toEqual([true])
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0]!.extra_env?.['CLAUDE_CONFIG_DIR']).toBe(configDir)
    expect(spawnCalls[0]!.label).toContain(`config_dir=${oldRow.labels['config_dir']}`)

    // Step 1 of a confirmed apply: the applied set now holds the new values.
    applied = configFor(newDir, false)
    scheduleRestart(a.key, a.working_directory)
    await waitFor(() => results.length === 2)

    expect(results).toEqual([true, true])
    expect(resumeCalls).toEqual([])
    // the finished old-label row is replaced by a reuse spawn of the same id; nothing is deleted.
    expect(deleteCalls).toEqual([])
    expect(spawnCalls).toHaveLength(3)
    expect(spawnCalls.map((call) => [call.instance_id, call.reuse_finished])).toEqual([
      [personaInstanceId(a.key), undefined],
      [personaInstanceId(a.key), undefined],
      [personaInstanceId(a.key), true],
    ])
    expect(spawnCalls[2]!.extra_env?.['CLAUDE_CONFIG_DIR']).toBe(newDir)
    expect(spawnCalls[2]!.label).toEqual([
      'service=cscb',
      `cscb_server=${cscbServerLabelValue(realpathSync(dir))}`,
      'tag_prompt=1',
      REPLY_TOOL_PREALLOWED_LABEL,
      `persona=${a.key}`,
      `config_dir=${configDirLabelValue(join(realpathSync(dir), 'claude-config-new'))}`,
    ])
    expect(getFailureCount(a.key)).toBe(0)
    expect(errLines.filter((l) => l.includes(PERSONA_CONFIG_DIR_UNRESOLVABLE))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// a restart of a persona whose claude_config_dir cannot be
// resolved to a real path, wired as server.ts wires it: the real relaunch
// gate over the real bring-up controller (on the connection harness's fake
// clock, the personas brought up on the stub Slack), the real liveness, kill
// (with the applied-persona getter) and launch adapters, the controller's
// `holdForConfigDir` installed as the session manager's hook and its
// pre-launch check (`checkLaunchConfigDir`) as the controller's re-check. The
// controller gets the manager's `stop` (recorded) as production wires it, so
// a hold that starts at the restart closes the persona's Slack connection
// (directory-broken shape), and its recovery connects again
// before the launch. The failing realpath is injected through
// `_setConfigDirFs`. Every persona path is under a temp dir removed in
// afterEach.
// ---------------------------------------------------------------------------

describe('a restart with an unresolvable claude_config_dir', () => {
  let dir: string
  let h: ConnectionHarness
  let controller: PersonaBringUpController
  let a: Persona
  let b: Persona
  let aConfigDir: string
  /** Whether the injected realpath fails for A's claude_config_dir. */
  let broken: boolean
  let calls: StubCallLog
  let controllerLines: string[]
  let gateLines: string[]
  let errLines: string[]
  let leftUp: string[]
  let capCalls: string[]
  /** Every key the controller stopped (its connection closed), in call order. */
  let stops: string[]
  let origConsoleError: typeof console.error

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'restart-g57-'))
    aConfigDir = join(dir, 'claude-a')
    const bConfigDir = join(dir, 'claude-b')
    mkdirSync(aConfigDir)
    mkdirSync(bConfigDir)
    h = makeConnectionHarness(
      [{ name: 'Alpha Desk', claude_config_dir: aConfigDir }, { name: 'Beta Ops', claude_config_dir: bConfigDir }],
      dir,
      { files: true, overrides: { agent_director_poll_interval_ms: 1 } },
    )
    installAppliedLookup(() => h.config!)
    ;[a, b] = h.personas as [Persona, Persona]
    controllerLines = []
    gateLines = []
    errLines = []
    leftUp = []
    capCalls = []
    stops = []
    broken = false
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }

    _setSpawnHomeDir(dir)
    setCscbServerLabelValue(cscbServerLabelValue(realpathSync(dir)))
    _resetInFlightLaunches()

    _setConfigDirFs({
      realpath: (path) => {
        if (broken && (path === aConfigDir || path.startsWith(`${aConfigDir}/`))) {
          throw Object.assign(new Error('EIO: injected'), { code: 'EIO' })
        }
        return realpathSync(path)
      },
    })

    // A's session is dead and its row `ended`, labelled for its directory (a
    // spawn collides with it); B's row is gone. Each reports `waiting` once relaunched.
    calls = makeStubCallLog()
    const launched = (p: Persona) =>
      calls.resumeCalls.some((r) => r.instance_id === personaInstanceId(p.key)) ||
      calls.spawnCalls.some((s) => s.instance_id === personaInstanceId(p.key))
    const stub = makeStubClient({
      ...calls,
      getResult: cannedGetResult({ state: 'ended' }, a, dir),
      statusFn: (p) => {
        const persona = p.instance_id === personaInstanceId(a.key) ? a : b
        if (persona === a && calls.resumeCalls.length > 0) return cannedStatusResult({ state: 'waiting' })
        if (persona === a) return cannedStatusResult({ state: 'ended' })
        return launched(b) ? cannedStatusResult({ state: 'waiting' }) : errSpawnNotFound()
      },
    })
    const realSpawn = stub.spawn.bind(stub)
    stub.spawn = async (params) => {
      if (params.instance_id !== personaInstanceId(a.key)) return realSpawn(params)
      calls.spawnCalls.push(params)
      throw errInstanceIdCollision()
    }
    // The resume joins the shared step log, after the harness's `slack:<key>` markers.
    const realResume = stub.resume.bind(stub)
    stub.resume = async (params) => {
      h.order.push(`resume:${String(params.instance_id)}`)
      return realResume(params)
    }
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    setSessionNotifier(() => {})

    controller = createPersonaBringUpController({
      connections: {
        bringUp: h.connections.bringUp,
        status: (key) => h.manager.status(key),
        // A recording stand-in for the manager's `stop`, which it then runs.
        stop: (key) => {
          stops.push(key)
          h.order.push(`stop:${key}`)
          return h.manager.stop(key)
        },
      },
      dryRun: false,
      log: (line) => void controllerLines.push(line),
      launch: (persona) => spawnForPersona(persona, h.config!, false),
      checkConfigDir: checkLaunchConfigDir,
      appliedPersonas: () => h.config?.personas ?? [],
      onLeftUp: (persona) => void leftUp.push(persona.key),
      clock: h.clock,
    })
    h.onStatus = (key, status) => controller.onConnectionStatus(key, status)
    setConfigDirUnresolvableHook(controller.holdForConfigDir)
    for (const persona of h.personas) expect((await controller.bringUp(persona, h.personas)).outcome).toBe('up')
  })

  afterEach(async () => {
    console.error = origConsoleError
    cancelAllRestartTimers()
    controller.cancelAll()
    await h.manager.stopAll()
    setConfigDirUnresolvableHook(undefined)
    _resetConfigDirFs()
    await forgetLaunchRecords()
    resetClientForTests()
    _resetOutageState()
    setSessionNotifier(undefined)
    _resetSpawnHomeDir()

    rmSync(dir, { recursive: true, force: true })
  })

  function makeRealDeps(): RestartDeps {
    for (const persona of h.personas) observeRunningAgentRow(persona.key, cannedGetResult({ instance_id: personaInstanceId(persona.key) }))
    const gate = createPersonaRelaunchGate(
      { status: (key) => h.manager.status(key) },
      (line) => void gateLines.push(line),
      { isUp: (key) => controller.isUp(key), isApplied: (key) => controller.isApplied(key) },
    )
    return {
      canRestart: gate,
      runningAgentProfile: runningAgentProfileOf,
      isSessionAlive: _buildIsSessionAliveAdapter(() => h.config),
      isSessionConnected: () => false,
      reconnectSession: _buildReconnectSessionAdapter(),
      killSession: _buildKillSessionAdapter((key) => h.getPersona(key)),
      launchSession: (key) => launchPersonaSession(key, h.config!, { canLaunch: gate }),
      getRestartDelay: () => FAST_DELAY_S,
      isShuttingDown: () => false,
      onCapReached: (key) => void capCalls.push(key),
    }
  }

  /** Poll (foreground, real time) until `cond` holds or `ms` elapse. */
  async function waitFor(cond: () => boolean, ms = 1000): Promise<void> {
    const deadline = Date.now() + ms
    while (!cond() && Date.now() < deadline) await Bun.sleep(1)
  }

  /** The calls in `list` addressed to `p`'s instance. */
  const idsFor = <T extends { instance_id?: unknown }>(list: T[], p: Persona): T[] =>
    list.filter((c) => c.instance_id === personaInstanceId(p.key))

  /** Every `persona-config-dir-unresolvable` line, from the controller and the console. */
  const classLines = () => [...controllerLines, ...errLines].filter((l) => l.includes(`${PERSONA_CONFIG_DIR_UNRESOLVABLE}:`))

  test('realpath throwing for A\'s claude_config_dir at a restart — no kill, delete, spawn or resume for A (its row untouched), one line naming A and the path, A\'s Slack connection closed, A not up and its count unchanged, its launch held by its own config-dir check (no kill for its row read ended); once it resolves (fake clock) A reconnects to Slack, then resumes the same row with no confirmation; B restarts as before', async () => {
    recordFailure(a.key)
    initRestart(makeRealDeps())
    const orderAtStart = h.order.length
    broken = true

    scheduleRestart(a.key, a.working_directory)
    scheduleRestart(b.key, b.working_directory)
    await waitFor(() => !isRestartPendingOrActive(a.key) && !isRestartPendingOrActive(b.key))

    // A: only the liveness probe reached agent-director.
    expect(idsFor(calls.killCalls, a)).toEqual([])
    expect(calls.deleteCalls).toEqual([])
    expect(idsFor(calls.spawnCalls, a)).toEqual([])
    expect(calls.resumeCalls).toEqual([])
    expect(idsFor(calls.statusCalls, a)).toHaveLength(1)
    // Class, persona, path and reason; the whole sentence is pinned in tests/persona-bringup.test.ts.
    expect(classLines()).toHaveLength(1)
    expect(classLines()[0]).toStartWith(
      `[slack] ${PERSONA_CONFIG_DIR_UNRESOLVABLE}: personas[${a.index}] ${renderPersonaRef(a.name, a.key)} path=${JSON.stringify(aConfigDir)}: `,
    )
    expect(classLines()[0]).toContain('(EIO)')
    expect(controller.isUp(a.key)).toBe(false)
    expect(controller.state(a.key)).toEqual({
      outcome: 'retrying',
      causes: { configDir: { step: 'claude-config-dir', class: PERSONA_CONFIG_DIR_UNRESOLVABLE, cause: expect.stringContaining('(EIO)') } },
    })
    expect(leftUp).toEqual([a.key])
    expect(getFailureCount(a.key)).toBe(1)
    expect(capCalls).toEqual([])
    // no kill for A's row read `ended`, so the kill
    // adapter's hold is not reached; the launch's gate let A through (still
    // up) and the launch's own config-dir check held it, with no call.
    expect(gateLines).toEqual([])
    // The hold closed A's Slack connection (the manager forgot it); B's is untouched.
    expect(stops).toEqual([a.key])
    expect(h.manager.status(a.key)).toBeUndefined()
    expect(h.manager.status(b.key)?.state).toBe('up')
    // B, beside it: spawned fresh with no kill (its row read gone), still up, nothing counted.
    expect(idsFor(calls.killCalls, b)).toEqual([])
    expect(idsFor(calls.spawnCalls, b)).toHaveLength(1)
    expect(controller.isUp(b.key)).toBe(true)
    expect(getFailureCount(b.key)).toBe(0)

    // Still unresolvable at the first re-check (5 s): nothing more, no second line.
    await h.clock.advance(5_000)
    expect(calls.resumeCalls).toEqual([])
    expect(idsFor(calls.spawnCalls, a)).toEqual([])
    expect(classLines()).toHaveLength(1)
    expect(controller.isUp(a.key)).toBe(false)
    expect(h.manager.status(a.key)).toBeUndefined()
    expect(h.order.slice(orderAtStart)).toEqual([`stop:${a.key}`])

    // It resolves: the next re-check (10 s on) clears the hold and launches A,
    // whose row still carries the matching label, so the ladder resumes it.
    broken = false
    await h.clock.advance(10_000)
    await waitFor(() => calls.resumeCalls.length > 0 && !isLaunchInFlight(a.key))

    expect(calls.resumeCalls.map((r) => r.instance_id)).toEqual([personaInstanceId(a.key)])
    expect(calls.deleteCalls).toEqual([])
    expect(idsFor(calls.killCalls, a)).toEqual([])
    expect(idsFor(calls.spawnCalls, a)).toHaveLength(1) // the spawn that collided with the row
    expect(controller.isUp(a.key)).toBe(true)
    expect(classLines()).toEqual([expect.any(String), expect.stringContaining(': cleared: claude_config_dir resolves to a real path again')])
    // A connected again with its own held tokens, before the resume reached agent-director.
    expect(h.order.slice(orderAtStart)).toEqual([`stop:${a.key}`, `slack:${a.key}`, `resume:${personaInstanceId(a.key)}`])
    expect(h.bringUpCalls.filter((c) => c.key === a.key)).toEqual([
      { key: a.key, gotTokens: true, ownTokens: true },
      { key: a.key, gotTokens: true, ownTokens: true },
    ])
    expect(h.manager.status(a.key)?.state).toBe('up')
    expect(stops).toEqual([a.key])
    expect(idsFor(calls.spawnCalls, b)).toHaveLength(1)
    assertNoLeak({ controllerLines, gateLines, errLines, managerLines: h.lines })
  })
})

// ---------------------------------------------------------------------------
// the kill adapter's lines carry no credential value:
// the "not killing" line for a persona whose claude_config_dir cannot be
// resolved, and the generic "error for persona" line for a kill
// that fails, which keeps the error's message only through
// `redactSlackLogText`. The adapter is called directly; the failing realpath
// is injected through `_setConfigDirFs` and the failing kill through the stub
// client, and each error carries fake tokens in its message and properties
// (in a message, the marker sits only inside a fake token and a URL).
// Every raw console.error argument is kept (errors whole), so a line that
// echoed the thrown error would fail the check. The configured
// claude_config_dir path is not a credential (paths stay echoed on purpose),
// so it stays a plain temp path.
// ---------------------------------------------------------------------------

describe('the restart kill adapter\'s lines carry no credential value', () => {
  let dir: string
  let calls: StubCallLog
  /** Every console.error call, its arguments unformatted. */
  let errArgs: unknown[][]
  let origConsoleError: typeof console.error

  /** A realpath failure whose message, path and syscall carry fake tokens (its errno code is real). */
  function sentinelRealpathError(): NodeJS.ErrnoException {
    return Object.assign(new Error(`EIO: i/o error, realpath (${sentinelInMessage('realpath')})`), {
      code: 'EIO',
      path: fakeToken(APP_TOKEN_PREFIX, 'path'),
      syscall: LEAK_SENTINEL,
    })
  }

  /** The one persona, whose claude_config_dir is `<dir>/claude-a`, and its adapter over the applied-persona getter. */
  function setUp() {
    const config = makeMultiPersonaConfig([{ name: 'Alpha Desk', claude_config_dir: join(dir, 'claude-a') }], dir)
    const [a] = config.personas as [Persona]
    _setConfigDirFs({ realpath: () => { throw sentinelRealpathError() } })
    const kill = _buildKillSessionAdapter((key) => config.personas.find((p) => p.key === key))
    return { a, kill }
  }

  const adapterLines = () =>
    errArgs.map((args) => args.map(String).join(' ')).filter((l) => l.startsWith('[slack] killSession (restart adapter):'))

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-ac20-'))
    errArgs = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errArgs.push(args) }
    calls = makeStubCallLog()
    const stub = makeStubClient({ ...calls })
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
    setClientForTests(stub as unknown as Client)
    _resetInFlightLaunches()
    _setSpawnHomeDir(dir)
    setCscbServerLabelValue(cscbServerLabelValue(realpathSync(dir)))
  })

  afterEach(() => {
    console.error = origConsoleError
    setConfigDirUnresolvableHook(undefined)
    _resetConfigDirFs()
    _resetInFlightLaunches()
    resetClientForTests()
    _resetOutageState()
    _resetSpawnHomeDir()
    rmSync(dir, { recursive: true, force: true })
  })

  test.each<[string, ConfigDirUnresolvableHook | undefined]>([
    ['no hold hook (the session manager logs the failure line)', undefined],
    ['a hook that holds the persona', () => true],
    [
      'a hook that throws an error carrying a fake token',
      () => {
        throw Object.assign(new Error(`hold failed (${sentinelInMessage('hook')})`), { detail: LEAK_SENTINEL })
      },
    ],
  ])('realpath throws an error carrying fake tokens, %s — the kill is skipped with its one line; no captured argument carries a credential value', async (_label, hook) => {
    const { a, kill } = setUp()
    const held: Array<Parameters<ConfigDirUnresolvableHook>> = []
    if (hook !== undefined) setConfigDirUnresolvableHook((...args) => (held.push(args), hook(...args)))

    await kill(a.key, LIVENESS_READING_DEAD_ENDED)

    expect(Object.values(calls).flat()).toEqual([])
    expect(adapterLines()).toEqual([
      `[slack] killSession (restart adapter): persona=${a.key} claude_config_dir cannot be resolved to a real path — not killing; its row is kept`,
    ])
    assertNoLeak({ errArgs, held })
  })

  // A plain `Error` is no agent-director error, so it classifies UNAVAILABLE
  // a base AgentDirectorError of a name CSCB gives no
  // handling is UNCLASSIFIED; each answers its non-success
  // outcome with the adapter's one outcome line, its message redacted. A GONE
  // class is the session-gone success (for `kill`,
  // gone is success): its line names the outcome and the GONE name only, so
  // the description's token never reaches it.
  test.each<[string, () => Error, (key: string) => string, object]>([
    [
      'a plain error with a safe code (UNAVAILABLE) — one outcome line; the adapter answers the non-success',
      () => Object.assign(new Error(`kill refused (${sentinelInMessage('kill')})`), { code: 'ECONNRESET', detail: LEAK_SENTINEL }),
      (key) =>
        `[slack] killSession (restart adapter): kill for persona=${key}: outcome=${KILL_OUTCOME_NOT_KILLED} class=${AD_ERROR_CLASS_UNAVAILABLE} Error code=ECONNRESET message="kill refused (${REDACTED_SENTINEL_TAIL})"`,
      { kind: KILL_OUTCOME_NOT_KILLED, errorClass: AD_ERROR_CLASS_UNAVAILABLE },
    ],
    [
      'a base AgentDirectorError of a name CSCB gives no handling (UNCLASSIFIED) whose description carries a fake token — one outcome line; the adapter answers the non-success',
      () => errGeneric('kill', 'ErrKillBroken', `kill refused (${sentinelInMessage('kill', APP_TOKEN_PREFIX)})`),
      (key) =>
        `[slack] killSession (restart adapter): kill for persona=${key}: outcome=${KILL_OUTCOME_NOT_KILLED} class=${AD_ERROR_CLASS_UNCLASSIFIED} name=ErrKillBroken message="kill refused (${REDACTED_SENTINEL_TAIL})"`,
      { kind: KILL_OUTCOME_NOT_KILLED, errorClass: AD_ERROR_CLASS_UNCLASSIFIED },
    ],
    [
      'an ErrTmuxCaptureFailed (GONE) whose description carries a fake token — one outcome line; the adapter answers the session-gone success (for kill, gone is success)',
      // The builder puts its session name argument in the description.
      () => errTmuxCaptureFailed(`capture failed (${sentinelInMessage('kill', APP_TOKEN_PREFIX)})`, 'kill'),
      (key) => `[slack] killSession (restart adapter): kill for persona=${key}: outcome=${KILL_OUTCOME_SESSION_GONE} (ErrTmuxCaptureFailed)`,
      { kind: KILL_OUTCOME_SESSION_GONE, name: 'ErrTmuxCaptureFailed' },
    ],
  ])('the kill answers %s; the line names the outcome with any message redacted; no captured argument carries a credential value', async (_label, makeError, line, expected) => {
    const config = makeMultiPersonaConfig([{ name: 'Alpha Desk' }], dir)
    const [a] = config.personas as [Persona]
    const killCalls: KillParams[] = []
    const failing = makeStubClient({ killError: makeError(), killCalls })
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => failing as unknown as Client })

    expect(await _buildKillSessionAdapter()(a.key, LIVENESS_READING_DEAD_ENDED)).toMatchObject(expected)

    expect(killCalls.map((k) => k.instance_id)).toEqual([personaInstanceId(a.key)])
    // the kill's one try (the run read the row dead) has its
    // own line from the bounded retry; then the adapter's outcome line.
    const [tryLine, ...outcomeLines] = adapterLines()
    expect(tryLine).toContain(`: kill try 1 of 1 for ${personaInstanceId(a.key)}: `)
    // The error's stack frames (' at …', up to the line's tail) are left out.
    expect(outcomeLines.map((l) => l.replace(/ at .*?(?= — |$)/, ''))).toEqual([line(a.key)])
    assertNoLeak({ errArgs })
  })
})

// ---------------------------------------------------------------------------
// the restart run is a recovery attempt. Its
// liveness read, its reconnect (the status read, the pane read and the
// `/mcp reconnect` send-keys), its kill and its relaunch run inside it, so an
// UNAVAILABLE outcome from any of them, or a `status` read error, arms the
// persona's UNAVAILABLE retry timer. A relaunch answered UNAVAILABLE is
// `'refused'`: the timer owns the persona and restart.ts never counts it, so
// the cap is never reached on UNAVAILABLE alone. A LAUNCH FAILURE (`false`)
// still counts and caps, and arms P's timer at once in pending-only mode.
//
// The adapters are server.ts's and the session manager's REAL ones over the
// stub AD client, and a real retry controller is installed as the outage
// wrappers' trigger sink (`initOutageState({ triggerSink })`), on a fake clock
// that is never moved: no retry ever runs, and no real retry timer exists.
// The restart timer is the file's accepted real one; each run is awaited with
// a foreground poll until the persona's restart is neither pending nor active.
// Two personas are configured: P (`alpha_bot`) is restarted and Q
// (`beta_bot`) never is, so each case shows Q's timer left alone.
// ---------------------------------------------------------------------------

describe('the restart run arms the UNAVAILABLE retry timer, and a refused relaunch is never counted', () => {
  let dir: string
  let config: PersonaConfig
  let p: Persona
  let q: Persona
  let clock: FakeClock
  let retry: UnavailableRetryController
  /** Every line the retry controller logged. */
  let retryLines: string[]
  /** console.error lines written during the test. */
  let errLines: string[]
  let origConsoleError: typeof console.error
  /** Each result restart received from the real launch adapter, in settle order. */
  let launchResults: LaunchSessionResult[]

  const REFUSED_LINE = (key: string) =>
    `[slack] Session relaunch refused for persona=${key} — not counted; its UNAVAILABLE retry timer owns the persona`
  const FAILED_LINE = (key: string) => `[slack] Session relaunch failed for persona=${key}`

  /** The controller's armed lines for `key` (one per first arm; a trigger while armed logs none). */
  const armedLines = (key: string) => retryLines.filter((l) => l.startsWith(`[slack] unavailable-retry: persona=${key} armed (`))

  /** A plain `Error` (not an agent-director error, so UNAVAILABLE) whose message carries a fake token. */
  const plainError = () => new Error(`agent-director went away (${sentinelInMessage('unavailable')})`)

  /** Install a stub AD client built from `opts` (status answers `waiting` unless overridden), with the controller as the trigger sink. */
  function installStub(opts: Parameters<typeof makeStubClient>[0]): void {
    const stub = makeStubClient({ statusFn: () => (cannedStatusResult({ state: 'waiting' })), ...opts })
    _resetOutageState()
    initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client, triggerSink: retry })
    setClientForTests(stub as unknown as Client)
  }

  /** The real launch adapter over the applied config, recording each result restart receives. */
  const realLaunch = async (key: string): Promise<LaunchSessionResult> => {
    const ok = await launchPersonaSession(key, config)
    launchResults.push(ok)
    return ok
  }

  /** Schedule one restart of `key` and wait (foreground poll) until its run has finished. */
  async function runRestart(key: string, ms = 2000): Promise<void> {
    scheduleRestart(key, config.personas.find((x) => x.key === key)!.working_directory)
    const deadline = Date.now() + ms
    while (isRestartPendingOrActive(key) && Date.now() < deadline) await Bun.sleep(5)
    expect(isRestartPendingOrActive(key)).toBe(false)
  }

  /** P's timer is armed once, with `cause` only, its first retry `UNAVAILABLE_RETRY_BASE_S` out; Q's is not armed. */
  function expectArmedOnce(cause: string): void {
    expect(armedLines(p.key)).toHaveLength(1)
    expect(retry.armedKeys()).toEqual([p.key])
    expect(retry.view(p.key)).toEqual({
      phase: 'waiting',
      dueAt: UNAVAILABLE_RETRY_BASE_S * 1000,
      waitMs: UNAVAILABLE_RETRY_BASE_S * 1000,
      refusals: 0,
      causes: [cause],
      mode: UNAVAILABLE_RETRY_MODE_FULL,
    })
    expect(clock.pendingCount()).toBe(1)
    expect(retry.isArmed(q.key)).toBe(false)
    expect(armedLines(q.key)).toEqual([])
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-unavailable-'))
    config = makeMultiPersonaConfig([{ name: 'alpha_bot' }, { name: 'beta_bot' }], dir)
    installAppliedLookup(() => config)
    ;[p, q] = config.personas as [Persona, Persona]
    clock = createFakeClock()
    retryLines = []
    retry = createUnavailableRetryController({
      log: (line) => { retryLines.push(line) },
      // Never reached: the fake clock is never moved.
      action: () => ({ kind: 'stop', reason: 'test action' }),
      clock,
    })
    launchResults = []
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
    setSessionNotifier(() => {})
    _resetInFlightLaunches()
    _resetFindMissingMemo()
    _setSpawnHomeDir(dir)
    setCscbServerLabelValue(cscbServerLabelValue(realpathSync(dir)))

  })

  afterEach(async () => {
    await forgetLaunchRecords()
    console.error = origConsoleError
    retry.stopAll('test end')
    // Checked after the cleanup below, so a failed check never skips it.
    const pendingAfterStop = clock.pendingCount()
    cancelAllRestartTimers()
    resetAdVersionRecheckForTests()
    _resetFindMissingMemo()
    resetClientForTests()
    _resetOutageState()
    setSessionNotifier(undefined)
    _resetSpawnHomeDir()

    rmSync(dir, { recursive: true, force: true })
    // Every case: no retry timer outlives the test, and no line the retry
    // controller or console.error wrote carries a credential value.
    expect(pendingAfterStop).toBe(0)
    assertNoLeak({ retryLines, errLines })
  })

  // Each site answers UNAVAILABLE with each generic value, and the kill with
  // ErrTmuxKillFailed, the kill-failure cause told apart by class.
  type Site = 'kill' | 'send-keys' | 'spawn'
  const UNAVAILABLE_VALUES: ReadonlyArray<[string, (verb: string) => Error]> = [
    ['a plain Error', () => plainError()],
    ['ErrCallTimeout', (verb) => errCallTimeout(verb)],
    ['ErrTmuxUnresponsive', (verb) => errTmuxUnresponsive(verb)],
  ]
  const SITE_CASES: Array<[Site, string, () => Error, string]> = [
    ...(['send-keys', 'spawn'] as const).flatMap((site) =>
      UNAVAILABLE_VALUES.map(([label, make]): [Site, string, () => Error, string] => [site, label, () => make(site), UNAVAILABLE_RETRY_CAUSE_UNAVAILABLE]),
    ),
  ]

  test.each(SITE_CASES)('the restart run\'s %s answers %s → P\'s retry timer is armed once (cause %s is recorded); Q\'s is left alone', async (site, _label, makeError, cause) => {
    const err = makeError()
    const sendKeysCalls: SendKeysParams[] = []
    const readPaneCalls: ReadPaneParams[] = []
    const spawnCalls: SpawnParams[] = []
    const killCalls: KillParams[] = []
    installStub({
      sendKeysCalls,
      readPaneCalls,
      spawnCalls,
      killCalls,
      ...(site === 'kill' ? { killError: err } : {}),
      ...(site === 'send-keys' ? { sendKeysError: err } : {}),
      ...(site === 'spawn' ? { spawnError: err } : {}),
    })
    const reconnectSite = site === 'send-keys'
    const deps = makeDeps({
      isSessionAliveResult: reconnectSite ? LIVENESS_READING_LIVE : LIVENESS_READING_DEAD,
      launchSession: site === 'spawn' ? realLaunch : undefined,
    })
    if (reconnectSite) deps.reconnectSession = _buildReconnectSessionAdapter()
    initRestart(deps)

    await runRestart(p.key)

    // The failing call was made, addressed to P.
    const reached: Record<Site, number> = {
      kill: killCalls.length,
      'send-keys': sendKeysCalls.length,
      spawn: spawnCalls.length,
    }
    expect(reached[site]).toBeGreaterThan(0)
    expectArmedOnce(cause)
    if (site === 'spawn') expect(launchResults).toEqual(['refused'])
    // the kill's UNAVAILABLE stops the run before its launch.
    if (site === 'kill') {
      expect(deps.launchSessionCalls).toEqual([])
      expect(spawnCalls).toEqual([])
      expect(errLines).toContain(KILL_REFUSED_LINE(p.key, killOutcomeOf({ thrown: err })))
    }
    // No retry ran, and nothing was counted at the restart counting site.
    expect(retryLines.filter((l) => l.includes(' retry 1 '))).toEqual([])
    expect(getFailureCount(p.key)).toBe(0)
    expect(errLines.filter((l) => l === FAILED_LINE(p.key))).toEqual([])
  })

  test('the reconnect adapter\'s status read fails with a non-UNAVAILABLE error → a read-error cause arms P\'s timer once; nothing is typed', async () => {
    const sendKeysCalls: SendKeysParams[] = []
    const statusCalls: StatusParams[] = []
    installStub({ statusFn: undefined, statusError: errGeneric('status', 'ErrStatusBroken', 'the store could not be read'), statusCalls, sendKeysCalls })
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    deps.reconnectSession = _buildReconnectSessionAdapter()
    initRestart(deps)

    await runRestart(p.key)

    expect(statusCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(p.key)])
    expect(sendKeysCalls).toEqual([])
    expectArmedOnce(UNAVAILABLE_RETRY_CAUSE_READ_ERROR)
  })

  // Ruling (a): the liveness adapter's `status` error inside a restart run
  // arms the timer ( adapter report). the error reads
  // `unknown`, never dead, so the run kills and launches nothing, counts
  // nothing, and calls the arm hook once besides.
  test.each<[string, () => Error, string]>([
    ['UNAVAILABLE (ErrTmuxUnresponsive)', () => errTmuxUnresponsive('status'), UNAVAILABLE_RETRY_CAUSE_UNAVAILABLE],
    ['UNAVAILABLE (ErrCallTimeout)', () => errCallTimeout('status'), UNAVAILABLE_RETRY_CAUSE_UNAVAILABLE],
    ['a read error (an unclassified name)', () => errGeneric('status', 'ErrStatusBroken', 'the store could not be read'), UNAVAILABLE_RETRY_CAUSE_READ_ERROR],
  ])('the liveness adapter\'s status throws %s inside the restart run → P\'s timer is armed once (cause %s), the arm hook is called once and nothing is killed, launched or counted; Q\'s is left alone', async (_label, makeError, cause) => {
    const statusCalls: StatusParams[] = []
    const killCalls: KillParams[] = []
    const spawnCalls: SpawnParams[] = []
    installStub({ statusFn: undefined, statusError: makeError(), statusCalls, killCalls, spawnCalls })
    // One failure on record, so a counted launch or a reset would show.
    recordFailure(p.key)
    const deps = makeDeps()
    deps.isSessionAlive = _buildIsSessionAliveAdapter(() => config)
    initRestart(deps)

    await runRestart(p.key)

    expect(statusCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(p.key)])
    expectArmedOnce(cause)
    expect(deps.armRetryTimerCalls).toEqual([p.key])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(killCalls).toEqual([])
    expect(spawnCalls).toEqual([])
    expect(getFailureCount(p.key)).toBe(1)
  })

  test('the liveness adapter\'s status throws ErrSpawnNotFound inside the restart run → nothing is armed (the site keeps its meaning)', async () => {
    installStub({ statusFn: undefined, statusError: errSpawnNotFound() })
    const deps = makeDeps()
    deps.isSessionAlive = _buildIsSessionAliveAdapter(() => config)
    initRestart(deps)

    await runRestart(p.key)

    expect(retry.armedKeys()).toEqual([])
    expect(retryLines).toEqual([])
    // It reads dead (no row): the launch runs with no kill, and the arm hook is not called.
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([p.key])
    expect(deps.armRetryTimerCalls).toEqual([])
  })

  test('the liveness adapter\'s status throws UNAVAILABLE outside any attempt (the health tick\'s call) → nothing is armed; it reads unknown, never dead', async () => {
    installStub({ statusFn: undefined, statusError: errTmuxUnresponsive('status') })

    expect(await _buildIsSessionAliveAdapter(() => config)(p.key)).toBe(LIVENESS_READING_UNKNOWN)

    expect(retry.armedKeys()).toEqual([])
    expect(retryLines).toEqual([])
  })

  test(`every relaunch answered UNAVAILABLE is 'refused' — across ${RESTART_FAILURE_CAP + 2} restart runs the failure count stays 0, the cap is never reached and onCapReached never fires; P's timer was armed once`, async () => {
    const spawnCalls: SpawnParams[] = []
    installStub({ spawnError: errTmuxUnresponsive('spawn'), spawnCalls })
    const deps = makeDeps({ launchSession: realLaunch })
    initRestart(deps)

    const runs = RESTART_FAILURE_CAP + 2
    for (let i = 0; i < runs; i++) await runRestart(p.key)

    expect(spawnCalls).toHaveLength(runs)
    expect(launchResults).toEqual(Array(runs).fill('refused'))
    expect(getFailureCount(p.key)).toBe(0)
    expect(isAtCap(p.key, RESTART_FAILURE_CAP)).toBe(false)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(errLines.filter((l) => l === REFUSED_LINE(p.key))).toHaveLength(runs)
    expect(errLines.filter((l) => l === FAILED_LINE(p.key))).toEqual([])
    // Later triggers while armed keep the first arm's due time.
    expectArmedOnce(UNAVAILABLE_RETRY_CAUSE_UNAVAILABLE)
  })

  // LAUNCH FAILURE row: a launch's
  // ErrTmuxSessionCreate is one counted failure per run, with no kill because
  // of it and no launch in its place; it arms P's timer at once in
  // pending-only mode, which never marks the
  // launch refused, so each run still counts.
  test.each<[string, (stubOpts: { spawnCalls: SpawnParams[]; resumeCalls: ResumeParams[]; killCalls: KillParams[] }) => Parameters<typeof makeStubClient>[0], { spawns: number; resumes: number }]>([
    ['the first spawn', (calls) => ({ ...calls, spawnError: errTmuxSessionCreate('spawn') }), { spawns: 1, resumes: 0 }],
    [
      'a resume of an ended row',
      (calls) => ({
        ...calls,
        spawnError: errInstanceIdCollision(),
        getResult: cannedGetResult({ state: LIVENESS_DEAD_ROW_ENDED, session_id: 'a-session-id' }, p, dir),
        resumeError: errTmuxSessionCreate('resume'),
      }),
      { spawns: 1, resumes: 1 },
    ],
  ])('a relaunch whose %s fails with a LAUNCH FAILURE (ErrTmuxSessionCreate) answers false: each run counts once with one launch call at the failing site and no kill before or after it, no launch after it, the cap is reached and onCapReached fires once; P\'s timer is armed once, pending-only', async (_label, stubOpts, perRun) => {
    const calls = { spawnCalls: [] as SpawnParams[], resumeCalls: [] as ResumeParams[], killCalls: [] as KillParams[] }
    installStub(stubOpts(calls))
    const deps = makeDeps({ restartDelay: CAP_BASE_DELAY_S, launchSession: realLaunch })
    initRestart(deps)

    for (let i = 0; i < RESTART_FAILURE_CAP; i++) {
      await runRestart(p.key)
      expect(getFailureCount(p.key)).toBe(i + 1)
    }

    expect(launchResults).toEqual(Array(RESTART_FAILURE_CAP).fill(false))
    expect([calls.spawnCalls.length, calls.resumeCalls.length]).toEqual([perRun.spawns * RESTART_FAILURE_CAP, perRun.resumes * RESTART_FAILURE_CAP])
    expect(deps.killSessionCalls).toEqual([])
    expect(calls.killCalls).toEqual([])
    expect(isAtCap(p.key, RESTART_FAILURE_CAP)).toBe(true)
    expect(deps.onCapReachedCalls).toEqual([p.key])
    expect(errLines.filter((l) => l === REFUSED_LINE(p.key))).toEqual([])
    expect(errLines.filter((l) => l === FAILED_LINE(p.key))).toHaveLength(RESTART_FAILURE_CAP)
    // One arm: later arms while armed log nothing and keep its due time.
    expect(retryLines.filter((l) => l.startsWith(`[slack] unavailable-retry: persona=${p.key} armed`))).toEqual([
      expect.stringContaining(`persona=${p.key} armed in pending-only mode (`),
    ])
    expect(retry.armedKeys()).toEqual([p.key])
    expect(retry.view(p.key)).toMatchObject({ mode: UNAVAILABLE_RETRY_MODE_PENDING_ONLY, causes: [UNAVAILABLE_RETRY_CAUSE_PENDING_ROW] })
    expect(retry.isArmed(q.key)).toBe(false)
  })

  // The restart counting site alone: `'refused'` from the deps is neither a
  // success nor a failure, like `'skipped'`, and logs its one line.
  test('launchSession=refused is neither a success nor a failure (no reset, no count, no cap) and logs the refused line; a later false launch counts and caps', async () => {
    for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(p.key)
    let outcome: LaunchSessionResult = 'refused'
    const deps = makeDeps({ restartDelay: CAP_BASE_DELAY_S, launchSession: async () => outcome })
    initRestart(deps)

    // Two refused runs one short of the cap: a counted one would cap it.
    await runRestart(p.key)
    await runRestart(p.key)

    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([p.key, p.key])
    expect(getFailureCount(p.key)).toBe(RESTART_FAILURE_CAP - 1)
    expect(isAtCap(p.key, RESTART_FAILURE_CAP)).toBe(false)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(errLines.filter((l) => l === REFUSED_LINE(p.key))).toHaveLength(2)
    expect(errLines.filter((l) => l === FAILED_LINE(p.key))).toEqual([])

    outcome = false
    await runRestart(p.key)

    expect(getFailureCount(p.key)).toBe(RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([p.key])
  })

  // The resume item's restart half: a resume answered ErrInvalidFlags whose
  // immediate version re-check decided the stop makes the real launch adapter
  // answer 'skipped', which records no failure. The real re-check is installed
  // over a stub resolveSystemBinary that answers a version below the floor,
  // on its own fake clock that is never moved; its stop is recorded, not run.
  test(': the relaunch\'s resume answers ErrInvalidFlags and the version re-check decides the stop → the launch is \'skipped\': no failure is recorded, the count is unchanged, no cap and no timer', async () => {
    const stops: number[] = []
    installAdVersionRecheck({
      resolveSystemBinary: makeStubResolveSystemBinary({ outcomes: [{ version: OLD_AD_VERSION }] }),
      baselineVersion: CODEX_BOTS_VERSION,
      recordStartupError: () => {},
      stop: (exitCode) => { stops.push(exitCode) },
      log: () => {},
      clock: createFakeClock(),
    })
    const resumeCalls: ResumeParams[] = []
    installStub({
      spawnQueue: [cannedErr<SpawnResult>(errInstanceIdCollision())],
      getResult: cannedGetResult({ state: 'ended' }, p, dir),
      resumeError: errInvalidFlags('resume'),
      resumeCalls,
    })
    // One failure on record, so a counted launch or a reset would show.
    recordFailure(p.key)
    const deps = makeDeps({ launchSession: realLaunch })
    initRestart(deps)

    await runRestart(p.key)

    expect(resumeCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(p.key)])
    expect(stops).toHaveLength(1)
    expect(launchResults).toEqual(['skipped'])
    expect(getFailureCount(p.key)).toBe(1)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(errLines.filter((l) => l === FAILED_LINE(p.key))).toEqual([])
    expect(errLines.filter((l) => l === REFUSED_LINE(p.key))).toEqual([])
    expect(retry.armedKeys()).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// the retry entry (`runRestartRetry`). The UNAVAILABLE retry
// timer's full-mode retries rerun the restart work for P: the shutdown and
// not-up checks, the liveness read, then a reconnect, or a kill and a launch,
// with today's accounting. The entry bypasses only the restart delay and the
// restart timer, so every case here runs with `getRestartDelay` answering 0
// and calls the entry directly. Its first step, inside its own serialized
// work, is the caller's in-flight check: while a launch is in flight for P it
// answers in-flight with no agent-director call. Its second is the restart
// cap: a retry whose turn starts with P at the cap answers capped with no
// agent-director call, nothing counted and no notice (the cap re-check).
//
// Every wait is a microtask flush or a controllable promise; the per-key
// active-count cases alone fire one real restart timer, the file's accepted
// real-timer exception.
// ---------------------------------------------------------------------------

/** The retry entry's line for persona `key` at the restart cap. */
const capSkipLine = restartRetryCapSkippedLine

describe('runRestartRetry reruns the restart decision without the delay gate or a restart timer', () => {
  const P = 'persona_p'
  const CWD = '/cwd/p'
  const skipLine = restartRetrySkippedLine(P, RETRY_BLOCK_LAUNCH)
  let errLines: string[]
  let errArgs: unknown[][]
  let origConsoleError: typeof console.error
  /** How many times the deps' `getRestartDelay` was read. */
  let delayReads: number
  /** Each key the in-flight predicate was asked about. */
  let inFlightAsked: string[]

  const notInFlight = (key: string): boolean => { inFlightAsked.push(key); return false }

  /** Let every continuation queued so far run (no timer, no real delay). */
  async function flush(): Promise<void> {
    for (let i = 0; i < 50; i++) await Promise.resolve()
  }

  /** The file's deps with the restart delay at 0 (unless `opts` says otherwise), counting its reads. */
  function retryDeps(opts: DepsOpts = {}): ReturnType<typeof makeDeps> {
    const deps = makeDeps({ restartDelay: 0, ...opts })
    const delay = deps.getRestartDelay
    deps.getRestartDelay = () => { delayReads++; return delay() }
    return deps
  }

  /** A launch that stays pending until the test settles it; each call's settle, in call order. */
  function heldLaunches(): { launch: () => Promise<LaunchSessionResult>; settle: Array<(ok: LaunchSessionResult) => void> } {
    const settle: Array<(ok: LaunchSessionResult) => void> = []
    return { settle, launch: () => new Promise<LaunchSessionResult>((res) => { settle.push(res) }) }
  }

  /** Nothing was probed, reconnected, killed or launched. */
  function expectNoWork(deps: ReturnType<typeof makeDeps>): void {
    expect(deps.isSessionAliveCalls).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
  }

  beforeEach(() => {
    delayReads = 0
    inFlightAsked = []
    errLines = []
    errArgs = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errArgs.push(args); errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
  })

  test('before initRestart: answers not-initialised, asks nothing, logs once and leaves P inactive', async () => {
    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_NOT_INITIALISED)
    expect(inFlightAsked).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
    expect(errLines).toEqual([`[slack] runRestartRetry: deps not initialized — skipping the retry for persona=${P}`])
  })

  test('with the restart delay at 0 scheduleRestart arms nothing, yet the retry launches P at once (no kill for its dead reading): it reads no delay and arms no restart timer', async () => {
    const held = heldLaunches()
    const order: string[] = []
    const deps = retryDeps({
      killSession: async () => { order.push('kill'); return KILL_SUCCEEDED },
      launchSession: () => { order.push('launch'); return held.launch() },
    })
    initRestart(deps)

    scheduleRestart(P, CWD)
    expect(isRestartPendingOrActive(P)).toBe(false)
    expect(delayReads).toBe(1)

    const retry = runRestartRetry(P, CWD, notInFlight)
    await flush()
    // The launch is held: P is active, yet no restart timer is pending.
    expect(order).toEqual(['launch'])
    expect(deps.launchSessionCalls).toEqual([{ key: P, cwd: CWD, sessionId: undefined }])
    expect(isRestartPendingOrActive(P)).toBe(true)
    expect(cancelRestartTimer(P)).toBe(false)

    held.settle[0]!(true)
    expect(await retry).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(isRestartPendingOrActive(P)).toBe(false)
    expect(delayReads).toBe(1)
    expect(errLines.filter((l) => l.startsWith('[slack] Scheduling restart'))).toEqual([])
  })

  test('a restart timer already pending for P is left pending by a retry: neither cleared nor re-armed', async () => {
    const deps = retryDeps({ restartDelay: SLOW_DELAY_S })
    initRestart(deps)
    scheduleRestart(P, CWD)
    const scheduledLines = () => errLines.filter((l) => l.startsWith('[slack] Scheduling restart'))
    expect(scheduledLines()).toHaveLength(1)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_LAUNCHED)

    expect(delayReads).toBe(1)
    expect(scheduledLines()).toHaveLength(1)
    expect(isRestartPendingOrActive(P)).toBe(true)
    expect(cancelRestartTimer(P)).toBe(true)
  })

  // The failure count starts at 1, so a recorded success or failure would show.
  test.each<[string, (deps: ReturnType<typeof makeDeps>) => void, RestartRetryOutcome, number]>([
    ['the server is shutting down', (deps) => { deps.isShuttingDown = () => true }, RESTART_OUTCOME_SHUTTING_DOWN, 0],
    ['P is not up', (deps) => { deps.canRestart = () => false }, RESTART_OUTCOME_NOT_UP, 0],
    ['P stops being up during the liveness read', (deps) => {
      let asked = 0
      deps.canRestart = () => ++asked === 1
    }, RESTART_OUTCOME_NOT_UP, 1],
  ])('%s → no reconnect, kill or launch, nothing counted, and the matching outcome', async (_label, setUp, outcome, probes) => {
    recordFailure(P)
    const deps = retryDeps({ isSessionAliveResult: LIVENESS_READING_LIVE, launchSessionResult: false })
    setUp(deps)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(outcome)

    expect(deps.isSessionAliveCalls).toHaveLength(probes)
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  test('the row reads live and P is connected with its stream → already-connected: no reconnect, kill or launch, nothing counted', async () => {
    recordFailure(P)
    const deps = retryDeps({ isSessionAliveResult: LIVENESS_READING_LIVE, isSessionConnectedResult: true })
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_ALREADY_CONNECTED)

    expect(deps.isSessionAliveCalls).toEqual([P])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(1)
  })

  // The row reads live but P is not connected: a reconnect. Its verdict decides
  // the rest; an 'escalate-dead' is followed by a second liveness read.
  test.each<[string, ReconnectSessionResult, LivenessReading, RestartRetryOutcome, number]>([
    ['the reconnect succeeds → reconnected, a success recorded', 'success', LIVENESS_READING_LIVE, RESTART_OUTCOME_RECONNECTED, 0],
    ['the reconnect is transient → reconnect-deferred, nothing counted', 'transient', LIVENESS_READING_LIVE, RESTART_OUTCOME_RECONNECT_DEFERRED, 1],
    ['the reconnect answers pending (the row not started yet) → pending-deferred, nothing counted', 'pending', LIVENESS_READING_LIVE, RESTART_OUTCOME_PENDING_DEFERRED, 1],
    ['the reconnect gives no answer → reconnect-deferred, nothing counted', undefined, LIVENESS_READING_LIVE, RESTART_OUTCOME_RECONNECT_DEFERRED, 1],
    ['a GONE-based escalate-dead and the row still reads live → reconnect-deferred, nothing counted', ESCALATE_DEAD_WORKING_GONE, LIVENESS_READING_LIVE, RESTART_OUTCOME_RECONNECT_DEFERRED, 1],
    ['a GONE-based escalate-dead and the row now reads missing, which voids it → a launch carrying no verdict and no kill in the same retry, launched', ESCALATE_DEAD_WORKING_GONE, LIVENESS_READING_DEAD_MISSING, RESTART_OUTCOME_LAUNCHED, 0],
    ['GONE-based escalate-dead then installation failure defers recovery', ESCALATE_DEAD_WORKING_GONE, LIVENESS_READING_DEAD_INSTALL_GONE, RESTART_OUTCOME_LIVENESS_UNKNOWN, 1],
  ])('alive but not connected: %s', async (_label, verdict, reprobe, outcome, count) => {
    recordFailure(P)
    const deps = retryDeps()
    const readings = [LIVENESS_READING_LIVE, reprobe]
    deps.isSessionAlive = async (key) => { deps.isSessionAliveCalls.push(key); return readings.shift()! }
    deps.reconnectSession = async (key) => { deps.reconnectSessionCalls.push(key); return verdict }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(outcome)

    expect(deps.reconnectSessionCalls).toEqual([P])
    const relaunched = outcome === RESTART_OUTCOME_LAUNCHED
    expect(deps.isSessionAliveCalls).toHaveLength(verdict === ESCALATE_DEAD_WORKING_GONE ? 2 : 1)
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual(relaunched ? [P] : [])
    expect(deps.launchSessionCalls.map((c) => c.deadEvidence)).toEqual(relaunched ? [undefined] : [])
    expect(getFailureCount(P)).toBe(count)
  })

  test('a pending reconnect logs exactly what a transient one does; only the outcome differs', async () => {
    const linesFor = async (verdict: 'transient' | 'pending'): Promise<{ outcome: RestartRetryOutcome; lines: string[] }> => {
      errLines = []
      const deps = retryDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
      deps.reconnectSession = async (key) => { deps.reconnectSessionCalls.push(key); return verdict }
      initRestart(deps)
      const outcome = await runRestartRetry(P, CWD, notInFlight)
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
      return { outcome, lines: [...errLines] }
    }

    const transient = await linesFor('transient')
    const pending = await linesFor('pending')

    expect(transient.outcome).toBe(RESTART_OUTCOME_RECONNECT_DEFERRED)
    expect(pending.outcome).toBe(RESTART_OUTCOME_PENDING_DEFERRED)
    expect(pending.lines).toEqual(transient.lines)
    expect(pending.lines).toEqual([`[slack] Session alive but disconnected — reconnecting MCP for persona=${P}`])
  })

  test.each<[string, LaunchSessionResult, RestartRetryOutcome, number]>([
    ['the launch succeeds → launched, a success recorded', true, RESTART_OUTCOME_LAUNCHED, 0],
    ['the launch resumed a row that has not reported in → launched, nothing recorded: the count unchanged', LAUNCH_RESUMED_UNREPORTED, RESTART_OUTCOME_LAUNCHED, 1],
    ['the launch fails → counted-failure, recordFailure once', false, RESTART_OUTCOME_COUNTED_FAILURE, 2],
    ['the launch answers UNAVAILABLE → refused, the count unchanged', 'refused', RESTART_OUTCOME_REFUSED, 1],
    ['the launch is declined by its own gate → launch-skipped, the count unchanged', 'skipped', RESTART_OUTCOME_LAUNCH_SKIPPED, 1],
  ])('dead: a launch with no kill — %s', async (_label, result, outcome, count) => {
    recordFailure(P)
    const order: string[] = []
    const deps = retryDeps({
      killSession: async () => { order.push('kill'); return KILL_SUCCEEDED },
      launchSession: async () => { order.push('launch'); return result },
    })
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(outcome)

    expect(order).toEqual(['launch'])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(count)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  // The retry past the cap is skipped by the entry's cap re-check: no kill,
  // no launch, nothing counted and no second notice.
  test('counted failures up to RESTART_FAILURE_CAP: the one that reaches it answers capped and fires onCapReached once; a retry after it answers capped by the cap re-check, with no kill, no launch, no count and no second notice', async () => {
    for (let i = 0; i < RESTART_FAILURE_CAP - 2; i++) recordFailure(P)
    const deps = retryDeps({ launchSessionResult: false })
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_COUNTED_FAILURE)
    expect(deps.onCapReachedCalls).toEqual([])

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_CAPPED)
    expect(getFailureCount(P)).toBe(RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([P])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P, P])
    expect(errLines).not.toContain(capSkipLine(P))

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_CAPPED)
    expect(getFailureCount(P)).toBe(RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([P])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P, P])
    expect(errLines.filter((l) => l === capSkipLine(P))).toHaveLength(1)
  })

  test('an authoritative terminal probe counts a resumed launch to the cap before the relaunch decision', async () => {
    for (let i = 1; i < RESTART_FAILURE_CAP; i++) recordFailure(P)
    const deps = retryDeps({ isSessionAliveResult: LIVENESS_READING_DEAD_ENDED })
    const probe = deps.isSessionAlive
    deps.isSessionAlive = async key => {
      const reading = await probe(key)
      recordLaunchResultOutsideRestartWork(key, false, resumedLaunchFailedLine(key))
      return reading
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_CAPPED)
    expect([deps.killSessionCalls, deps.launchSessionCalls]).toEqual([[], []])
    expect([getFailureCount(P), deps.onCapReachedCalls]).toEqual([RESTART_FAILURE_CAP, [P]])
    expect(errLines.filter(line => line === restartCapReachedLine(P, 'before its relaunch decision'))).toHaveLength(1)
    expect(countedLinesOf(errLines, P)).toHaveLength(1)
  })

  test('cap re-check: a retry for P already at RESTART_FAILURE_CAP answers capped after the in-flight check, with no shutdown or not-up check, no probe, reconnect, kill or launch, nothing counted, no notice, and one skip line', async () => {
    for (let i = 0; i < RESTART_FAILURE_CAP; i++) recordFailure(P)
    const asked: string[] = []
    const deps = retryDeps({ launchSessionResult: false })
    deps.isShuttingDown = () => { asked.push('shutdown'); return false }
    deps.canRestart = () => { asked.push('gate'); return true }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_CAPPED)

    expect(inFlightAsked).toEqual([P])
    expect(asked).toEqual([])
    expectNoWork(deps)
    expect(getFailureCount(P)).toBe(RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
    expect(errLines).toEqual([capSkipLine(P)])
  })

  test('cap re-check: two retries queued through serialize one failure short of the cap — the first\'s launch fails and answers capped; the second answers capped with no launch (exactly one launch, one notice)', async () => {
    for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(P)
    const held = heldLaunches()
    const serializer = createPersonaSerializer()
    const deps = retryDeps({ launchSession: held.launch })
    deps.serialize = (key, op) => serializer.run(key, op)
    initRestart(deps)

    const first = runRestartRetry(P, CWD, notInFlight)
    const second = runRestartRetry(P, CWD, notInFlight)
    await flush()
    // The first holds P's turn in its launch; the second waits, asking nothing.
    expect(held.settle).toHaveLength(1)
    expect(inFlightAsked).toEqual([P])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P])

    held.settle[0]!(false)
    expect(await first).toBe(RESTART_OUTCOME_CAPPED)
    expect(await second).toBe(RESTART_OUTCOME_CAPPED)

    expect(inFlightAsked).toEqual([P, P])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P])
    expect(getFailureCount(P)).toBe(RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([P])
    expect(errLines.filter((l) => l === capSkipLine(P))).toHaveLength(1)
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  // The restart timer here is the file's accepted real one (a 16 ms backoff
  // from four recorded failures at CAP_BASE_DELAY_S), polled until it has
  // submitted its work behind the gated operation.
  test('cap re-check: a fired restart timer\'s work queued ahead of a retry one failure short of the cap — the timer\'s launch fails and reaches the cap; the retry then makes no launch and answers capped', async () => {
    for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(P)
    const submitted: string[] = []
    const serializer = createPersonaSerializer()
    const deps = retryDeps({ restartDelay: CAP_BASE_DELAY_S, launchSessionResult: false })
    deps.serialize = (key, op) => { submitted.push(key); return serializer.run(key, op) }
    initRestart(deps)

    // An earlier operation for P holds P's turn while both are queued.
    const gate = Promise.withResolvers<void>()
    const earlier = serializer.run(P, () => gate.promise)
    scheduleRestart(P, CWD)
    const deadline = Date.now() + 2000
    while (submitted.length === 0 && Date.now() < deadline) await Bun.sleep(5)
    expect(submitted).toEqual([P])
    const retry = runRestartRetry(P, CWD, notInFlight)
    await flush()
    expect(submitted).toEqual([P, P])
    expectNoWork(deps)

    gate.resolve()
    await earlier
    expect(await retry).toBe(RESTART_OUTCOME_CAPPED)

    // The timer's work ran first: one launch (no kill for its dead reading), the failure that reached the cap and its one notice.
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P])
    expect(getFailureCount(P)).toBe(RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([P])
    expect(inFlightAsked).toEqual([P])
    expect(errLines.filter((l) => l === capSkipLine(P))).toHaveLength(1)
    await flush()
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  // The in-flight check is the first step: nothing else is asked, and a check
  // that throws counts as in flight. The thrown error carries a fake token.
  test.each<[string, boolean]>([
    ['the in-flight check answers true', false],
    ['the in-flight check throws (treated as in flight)', true],
  ])('%s → in-flight: no shutdown or not-up check, no probe, reconnect, kill or launch, nothing counted', async (_label, throws) => {
    recordFailure(P)
    const asked: string[] = []
    const deps = retryDeps({ launchSessionResult: false })
    deps.isShuttingDown = () => { asked.push('shutdown'); return false }
    deps.canRestart = () => { asked.push('gate'); return true }
    initRestart(deps)

    const isInFlight = (key: string): boolean => {
      inFlightAsked.push(key)
      if (throws) throw new Error(`in-flight check broke (${sentinelInMessage('in-flight')})`)
      return true
    }
    expect(await runRestartRetry(P, CWD, isInFlight)).toBe(RESTART_OUTCOME_IN_FLIGHT)

    expect(inFlightAsked).toEqual([P])
    expect(asked).toEqual([])
    expectNoWork(deps)
    expect(getFailureCount(P)).toBe(1)
    expect(isRestartPendingOrActive(P)).toBe(false)
    if (throws) {
      expect(errLines).toHaveLength(2)
      expect(errLines[0]).toStartWith(`[slack] restart retry: in-flight check failed for persona=${P}: Error message="in-flight check broke (${REDACTED_SENTINEL_TAIL})" at `)
      expect(errLines[0]).toEndWith(' — treated as in flight')
      expect(errLines[1]).toBe(skipLine)
    } else {
      expect(errLines).toEqual([skipLine])
    }
    assertNoLeak({ errArgs })
  })

  test.each<[string, 'none' | 'not-up' | 'in-flight', RestartRetryOutcome]>([
    ['nothing changes while queued: its turn runs the in-flight check, the gate, the probe and the launch (no kill for its dead reading)', 'none', RESTART_OUTCOME_LAUNCHED],
    ['P stops being up while queued: its turn stops at the not-up check', 'not-up', RESTART_OUTCOME_NOT_UP],
    ['a launch goes in flight for P while queued: its turn stops at the in-flight check', 'in-flight', RESTART_OUTCOME_IN_FLIGHT],
  ])('through serialize: the retry waits behind a gated operation for P, asking nothing meanwhile, and runs its checks when its turn starts — %s', async (_label, change, outcome) => {
    let up = true
    let launching = false
    const gateAsked: string[] = []
    const submitted: string[] = []
    const serializer = createPersonaSerializer()
    const deps = retryDeps()
    deps.canRestart = (key) => { gateAsked.push(key); return up }
    deps.serialize = (key, op) => { submitted.push(key); return serializer.run(key, op) }
    initRestart(deps)

    // An earlier operation for P (a teardown, a bring-up retry's launch) holds P's turn.
    const gate = Promise.withResolvers<void>()
    const earlier = serializer.run(P, () => gate.promise)
    const retry = runRestartRetry(P, CWD, (key) => { inFlightAsked.push(key); return launching })
    await flush()

    expect(submitted).toEqual([P])
    expect(inFlightAsked).toEqual([])
    expect(gateAsked).toEqual([])
    expectNoWork(deps)
    expect(isRestartPendingOrActive(P)).toBe(true)

    if (change === 'not-up') up = false
    if (change === 'in-flight') launching = true
    gate.resolve()
    await earlier
    expect(await retry).toBe(outcome)

    expect(inFlightAsked).toEqual([P])
    if (change === 'none') {
      expect(gateAsked).toEqual([P, P])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P])
    } else {
      expect(gateAsked).toEqual(change === 'not-up' ? [P] : [])
      expectNoWork(deps)
    }
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  // P is active while any restart work for it runs: one ending never hides
  // another. The restart timer here is the file's accepted real one (a 2 ms
  // backoff from one recorded failure), waited out with `Bun.sleep(WAIT_MS)`.
  test.each<[string, 'retry' | 'timer']>([
    ['the retry finishes first: P stays active while the fired restart timer\'s work still runs', 'retry'],
    ['the fired restart timer\'s work finishes first: P stays active while the retry still runs', 'timer'],
  ])('per-key active count, a retry and a fired restart timer\'s work running at once for P — %s', async (_label, first) => {
    recordFailure(P)
    const held = heldLaunches()
    const deps = retryDeps({ restartDelay: CAP_BASE_DELAY_S, launchSession: held.launch })
    initRestart(deps)

    const retry = runRestartRetry(P, CWD, notInFlight)
    scheduleRestart(P, CWD)
    await Bun.sleep(WAIT_MS)
    // Both launches are held: the retry's first, then the timer's.
    expect(held.settle).toHaveLength(2)
    const [retryLaunch, timerLaunch] = held.settle as [(ok: LaunchSessionResult) => void, (ok: LaunchSessionResult) => void]
    expect(isRestartPendingOrActive(P)).toBe(true)
    expect(cancelRestartTimer(P)).toBe(false)

    if (first === 'retry') {
      retryLaunch(true)
      expect(await retry).toBe(RESTART_OUTCOME_LAUNCHED)
      expect(isRestartPendingOrActive(P)).toBe(true)
      timerLaunch(true)
      await flush()
    } else {
      timerLaunch(true)
      await flush()
      expect(getFailureCount(P)).toBe(0)                 // the timer's work recorded its success
      expect(isRestartPendingOrActive(P)).toBe(true)
      retryLaunch(true)
      expect(await retry).toBe(RESTART_OUTCOME_LAUNCHED)
    }
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  // The real launch adapter and `isLaunchInFlight` over one stub AD client
  // whose `spawn` is held (`holdSpawns`), with every other adapter real too,
  // so any agent-director call the retry made would land in the stub's log.
  // Every raw-tmux seam is a no-op and every persona path lies under a temp
  // directory removed in afterEach.
  describe('a launch call in flight for P, through the real adapters', () => {
    let dir: string
    let config: PersonaConfig
    let a: Persona
    let log: StubCallLog
    let hold: SpawnHold

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'restart-retry-'))
      config = makeMultiPersonaConfig([{ name: 'alpha_bot' }], dir)
      installAppliedLookup(() => config)
      ;[a] = config.personas as [Persona]
      log = makeStubCallLog()
      const stub = makeStubClient({ ...log, statusFn: () => (cannedStatusResult({ state: 'waiting' })) })
      hold = holdSpawns(stub)
      _resetOutageState()
      initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
      setClientForTests(stub as unknown as Client)
      setSessionNotifier(() => {})
      _resetInFlightLaunches()
      _setSpawnHomeDir(dir)
      setCscbServerLabelValue(cscbServerLabelValue(realpathSync(dir)))

    })

    afterEach(async () => {
      hold.releaseAll()
      await forgetLaunchRecords()
      resetClientForTests()
      _resetOutageState()
      setSessionNotifier(undefined)
      _resetSpawnHomeDir()

      rmSync(dir, { recursive: true, force: true })
    })

    test('the retry makes no agent-director call at all and answers in-flight; the held launch still completes', async () => {
      const deps = retryDeps({
        killSession: _buildKillSessionAdapter(),
        launchSession: (key) => launchPersonaSession(key, config),
      })
      deps.isSessionAlive = _buildIsSessionAliveAdapter(() => config)
      deps.reconnectSession = _buildReconnectSessionAdapter()
      initRestart(deps)

      const id = personaInstanceId(a.key)
      const launch = launchPersonaSession(a.key, config)
      await hold.entered(id)
      expect(isLaunchInFlight(a.key)).toBe(true)
      const before = stubCallCount(log)

      expect(await runRestartRetry(a.key, a.working_directory, isLaunchInFlight)).toBe(RESTART_OUTCOME_IN_FLIGHT)

      expect(stubCallCount(log)).toBe(before)
      expect(hold.calls).toHaveLength(1)
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
      expect(getFailureCount(a.key)).toBe(0)

      hold.release(id)
      expect(await launch).toBe(true)
      expect(isLaunchInFlight(a.key)).toBe(false)

    })
  })
})

// ---------------------------------------------------------------------------
// (HO C12): only a `dead` reading leads to a kill and a
// launch. A liveness probe that reads `unknown`, throws, or answers something
// that is not a reading, at the first probe or at the contract re-probe after an
// 'escalate-dead' reconnect, reconnects, kills and launches nothing, records
// no success or failure, answers `RESTART_OUTCOME_LIVENESS_UNKNOWN` and calls
// the arm hook (`RestartDeps.armRetryTimer`, a recording double here) once
// with the key. A re-probe that reads `pending` relaunches nothing and arms
// nothing. Each case runs through the retry entry (`runRestartRetry`, called
// directly with the delay at 0) and, where the outcome is not needed, through
// the restart timer (the file's `Bun.sleep(WAIT_MS)` wait). The failure count
// starts at 1, so a recorded success (a reset) or failure shows.
// ---------------------------------------------------------------------------

describe('an unknown or thrown liveness probe kills and launches nothing, counts nothing and calls the arm hook', () => {
  const P = 'persona_p'
  const CWD = '/cwd/p'
  const UNKNOWN_LINE = `[slack] Liveness unknown for persona=${P}`
  const NOTHING_DONE = ' — no reconnect, kill or launch; nothing counted'
  let errLines: string[]
  let errArgs: unknown[][]
  let origConsoleError: typeof console.error

  const notInFlight = (): boolean => false
  /** A probe failure whose message and properties carry fake tokens. */
  const probeError = () =>
    Object.assign(new Error(`status refused (${sentinelInMessage('probe')})`), { code: 'EIO', note: LEAK_SENTINEL })
  const probeFailure = `(isSessionAlive failed: Error code=EIO message="status refused (${REDACTED_SENTINEL_TAIL})" at `

  beforeEach(() => {
    errLines = []
    errArgs = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errArgs.push(args); errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
  })

  /** Nothing was reconnected, killed or launched, and the failure count is still 1. */
  function expectNothingDone(deps: ReturnType<typeof makeDeps>): void {
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
  }

  // A live row with P connected and its stream would answer already-connected,
  // and a dead one would kill and launch: P is neither connected nor streaming,
  // so any reading other than `unknown` would act.
  const FIRST_PROBES: ReadonlyArray<[string, () => Promise<LivenessReading>, string]> = [
    ['reads unknown', async () => LIVENESS_READING_UNKNOWN, `${UNKNOWN_LINE}${NOTHING_DONE}`],
    ['throws', async () => { throw probeError() }, `${UNKNOWN_LINE} ${probeFailure}`],
    ['answers something that is not a reading (a boolean)', async () => true as unknown as LivenessReading, `${UNKNOWN_LINE}${NOTHING_DONE}`],
  ]
  const ENTRIES: ReadonlyArray<['the retry entry' | 'the restart timer']> = [['the retry entry'], ['the restart timer']]
  const FIRST_PROBE_CASES = ENTRIES.flatMap(([entry]) => FIRST_PROBES.map(([label, probe, line]) => [entry, label, probe, line] as const))

  test.each(FIRST_PROBE_CASES)('through %s, the first probe %s → no reconnect, kill or launch; nothing counted; the arm hook is called once with the key; one unknown line', async (entry, _label, probe, line) => {
    recordFailure(P)
    const deps = makeDeps({ restartDelay: entry === 'the retry entry' ? 0 : FAST_DELAY_S, launchSessionResult: false })
    deps.isSessionAlive = async (key) => { deps.isSessionAliveCalls.push(key); return probe() }
    initRestart(deps)

    if (entry === 'the retry entry') {
      expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_LIVENESS_UNKNOWN)
    } else {
      scheduleRestart(P, CWD)
      await Bun.sleep(WAIT_MS)
    }

    expect(deps.isSessionAliveCalls).toEqual([P])
    expectNothingDone(deps)
    expect(deps.armRetryTimerCalls).toEqual([P])
    const unknownLines = errLines.filter((l) => l.startsWith(UNKNOWN_LINE))
    expect(unknownLines).toHaveLength(1)
    expect(unknownLines[0]).toStartWith(line)
    if (!line.includes('isSessionAlive failed')) expect(unknownLines[0]).toBe(line)
    expect(errLines.filter((l) => l.startsWith('[slack] Relaunching session'))).toEqual([])
    assertNoLeak({ errArgs })
  })

  // re-probe, through the retry entry so its outcome shows (the
  // restart timer's path is pinned in the re-probe describe above).
  test.each<[string, () => Promise<LivenessReading>, RestartRetryOutcome, boolean]>([
    ['reads unknown → liveness-unknown: no kill, no relaunch, nothing counted, the arm hook called once', async () => LIVENESS_READING_UNKNOWN, RESTART_OUTCOME_LIVENESS_UNKNOWN, true],
    ['throws → liveness-unknown: no kill, no relaunch, nothing counted, the arm hook called once', async () => { throw probeError() }, RESTART_OUTCOME_LIVENESS_UNKNOWN, true],
    ['reads pending → pending-deferred: no kill, no relaunch, nothing counted, nothing armed', async () => LIVENESS_READING_PENDING, RESTART_OUTCOME_PENDING_DEFERRED, false],
  ])('after an escalate-dead reconnect, the re-probe %s', async (_label, reprobe, outcome, armed) => {
    recordFailure(P)
    const deps = makeDeps({ restartDelay: 0, launchSessionResult: false })
    deps.isSessionAlive = async (key) => {
      deps.isSessionAliveCalls.push(key)
      return deps.isSessionAliveCalls.length === 1 ? LIVENESS_READING_LIVE : reprobe()
    }
    deps.reconnectSession = async (key) => { deps.reconnectSessionCalls.push(key); return ESCALATE_DEAD_WORKING_GONE }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(outcome)

    expect(deps.isSessionAliveCalls).toEqual([P, P])
    expect(deps.reconnectSessionCalls).toEqual([P])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect(deps.armRetryTimerCalls).toEqual(armed ? [P] : [])
    assertNoLeak({ errArgs })
  })

  // The hook is optional, and one that throws is logged by its redacted
  // description and changes nothing else: the outcome is still liveness-unknown.
  test.each<[string, 'absent' | 'throws']>([
    ['absent: nothing is armed and nothing more is logged', 'absent'],
    ['throws: one redacted line, and nothing else changes', 'throws'],
  ])('the arm hook %s', async (_label, hook) => {
    recordFailure(P)
    const deps = makeDeps({ restartDelay: 0, isSessionAliveResult: LIVENESS_READING_UNKNOWN })
    if (hook === 'absent') {
      delete deps.armRetryTimer
    } else {
      deps.armRetryTimer = (key) => {
        deps.armRetryTimerCalls.push(key)
        throw Object.assign(new Error(`arm refused (${sentinelInMessage('arm')})`), { note: LEAK_SENTINEL })
      }
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_LIVENESS_UNKNOWN)

    expectNothingDone(deps)
    expect(deps.armRetryTimerCalls).toEqual(hook === 'absent' ? [] : [P])
    const armFailed = errLines.filter((l) => l.startsWith(`[slack] restart: arming the retry timer failed for persona=${P}`))
    if (hook === 'absent') {
      expect(armFailed).toEqual([])
    } else {
      expect(armFailed).toHaveLength(1)
      expect(armFailed[0]).toStartWith(`[slack] restart: arming the retry timer failed for persona=${P}: Error message="arm refused (${REDACTED_SENTINEL_TAIL})" at `)
    }
    assertNoLeak({ errArgs })
  })
})

// ---------------------------------------------------------------------------
// a liveness probe that reads `pending` (the row's
// session has not started) hands the row to the `pending` deferral
// (`RestartDeps.deferPendingRow`) once, with its reading (the launch start
// carried), whatever the session's connection shows: connected with its
// connection (never "already reconnected"), or disconnected. Nothing is reconnected, killed or launched, no success or
// failure is recorded, nothing is armed, and the work answers
// `RESTART_OUTCOME_PENDING_DEFERRED`. The connection is never read. A
// deferral that throws is logged by its redacted description and changes
// nothing else; an absent one is skipped with the same outcome. `live` and
// `dead` are unchanged and never reach the deferral. A row with no launch
// start is deferred the same way (its latch is ). The failure count
// starts at 1, so a recorded success (a reset) or failure shows.
// ---------------------------------------------------------------------------

describe('a pending reading goes to the pending deferral whatever the connection shows', () => {
  const P = 'persona_p'
  const CWD = '/cwd/p'
  /** The pending-deferral failure line's head for P, ahead of its failure. */
  const [DEFER_FAILED] = lineParts((hole) => pendingDeferralFailedLine(P, hole)) as [string]
  let errLines: string[]
  let errArgs: unknown[][]
  let origConsoleError: typeof console.error

  const notInFlight = (): boolean => false

  beforeEach(() => {
    errLines = []
    errArgs = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errArgs.push(args); errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
  })

  /** P's connection as the registry shows it: [label, connected present]. */
  const CONNECTIONS: ReadonlyArray<readonly [string, boolean]> = [
    ['connected', true],
    ['disconnected', false],
  ]
  const LAUNCH_STARTS: ReadonlyArray<readonly [string, string | undefined]> = [
    ['with a launch start', SAMPLE_LAUNCH_START_FRACTIONAL],
    ['with no launch start', SAMPLE_LAUNCH_START_NONE],
  ]
  const ENTRIES: ReadonlyArray<'the retry entry' | 'the restart timer'> = ['the retry entry', 'the restart timer']

  /**
   * The file's deps with a recording `pending` deferral, the probe answering
   * `reading`, P's connection as given (each read recorded) and launches
   * failing, so a launch would be counted.
   */
  function pendingDeps(reading: LivenessReading, connected: boolean, restartDelay = 0): {
    deps: ReturnType<typeof makeDeps>
    deferred: Array<[string, PendingLivenessReading]>
    connectionReads: string[]
  } {
    const deps = makeDeps({ restartDelay, isSessionAliveResult: reading, launchSessionResult: false })
    const deferred: Array<[string, PendingLivenessReading]> = []
    const connectionReads: string[] = []
    deps.isSessionConnected = (key) => { connectionReads.push(`connected:${key}`); return connected }
    deps.deferPendingRow = (key, r) => { deferred.push([key, r]) }
    return { deps, deferred, connectionReads }
  }

  /** Nothing reconnected, killed, launched, counted, notified or armed; no restart line beyond the scheduling one. */
  function expectNothingDone(deps: ReturnType<typeof makeDeps>): void {
    expect(deps.isSessionAliveCalls).toEqual([P])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
  }

  /** The lines other than the restart timer's scheduling line and a deferral failure. */
  const otherLines = (): string[] =>
    errLines.filter((l) => !l.startsWith('[slack] Scheduling restart') && !l.startsWith(DEFER_FAILED))

  const DEFER_CASES = ENTRIES.flatMap((entry) =>
    CONNECTIONS.flatMap(([conn, connected]) =>
      LAUNCH_STARTS.map(([startLabel, start]) => [entry, conn, startLabel, connected, start] as const)))

  test.each(DEFER_CASES)('through %s, a pending first probe, P %s, %s → the deferral once with the key and the reading; no reconnect, kill or launch; nothing counted or armed; the connection never read; pending-deferred', async (entry, _conn, _startLabel, connected, start) => {
    recordFailure(P)
    const reading = pendingLivenessReading(start)
    const { deps, deferred, connectionReads } = pendingDeps(reading, connected, entry === 'the retry entry' ? 0 : FAST_DELAY_S)
    initRestart(deps)

    if (entry === 'the retry entry') {
      expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)
    } else {
      scheduleRestart(P, CWD)
      await Bun.sleep(WAIT_MS)
    }

    expect(deferred).toHaveLength(1)
    const [key, handed] = deferred[0]!
    expect(key).toBe(P)
    expect(handed.kind).toBe(LIVENESS_PENDING)
    expect(handed.launchStartedAt).toBe(start)
    expect(handed).toEqual(reading)
    expect(connectionReads).toEqual([])
    expectNothingDone(deps)
    expect(otherLines()).toEqual([])
  })

  // The launch start is read off the probe's reading raw; one that is not a
  // non-empty string is handed on as none.
  test.each<[string, unknown, string | undefined]>([
    ['a whole-second launch start → handed on raw', SAMPLE_LAUNCH_START_WHOLE, SAMPLE_LAUNCH_START_WHOLE],
    ['an empty launch start → handed on as none', '', undefined],
    ['a launch start that is not a string → handed on as none', 42, undefined],
  ])('the probe\'s pending reading carries %s', async (_label, raw, handedStart) => {
    recordFailure(P)
    const reading = { kind: LIVENESS_PENDING, launchStartedAt: raw } as unknown as LivenessReading
    const { deps, deferred } = pendingDeps(reading, true)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)

    expect(deferred).toEqual([[P, pendingLivenessReading(handedStart)]])
    expect(deferred[0]![1].launchStartedAt).toBe(handedStart)
    if (handedStart === undefined) expect(deferred[0]![1]).toEqual(LIVENESS_READING_PENDING)
    expectNothingDone(deps)
  })

  test.each(CONNECTIONS)('a deferral that throws, P %s → one redacted line; still no reconnect, kill or launch, nothing counted or armed; pending-deferred', async (_conn, connected) => {
    recordFailure(P)
    const thrown = Object.assign(new Error(`defer refused (${sentinelInMessage('defer')})`), { note: LEAK_SENTINEL })
    const { deps, deferred, connectionReads } = pendingDeps(pendingLivenessReading(SAMPLE_LAUNCH_START_FRACTIONAL), connected)
    deps.deferPendingRow = (key, r) => {
      deferred.push([key, r])
      throw thrown
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)

    expect(deferred).toHaveLength(1)
    expect(connectionReads).toEqual([])
    expectNothingDone(deps)
    const failed = errLines.filter((l) => l.startsWith(DEFER_FAILED))
    expect(failed).toEqual([pendingDeferralFailedLine(P, describeThrownValue(thrown))])
    expect(failed[0]).toContain(`Error message="defer refused (${REDACTED_SENTINEL_TAIL})" at `)
    expect(otherLines()).toEqual([])
    assertNoLeak({ errArgs })
  })

  test.each(CONNECTIONS)('no deferral member, P %s → nothing called or logged; still no reconnect, kill or launch, nothing counted or armed; pending-deferred', async (_conn, connected) => {
    recordFailure(P)
    const { deps, connectionReads } = pendingDeps(pendingLivenessReading(SAMPLE_LAUNCH_START_FRACTIONAL), connected)
    delete deps.deferPendingRow
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)

    expect(connectionReads).toEqual([])
    expectNothingDone(deps)
    expect(errLines).toEqual([])
  })

  // (design note ): re-probe after an
  // escalate-dead reconnect that reads `pending` hands its reading to the
  // same deferral, once, after the re-probe's pending line; the deferral is
  // awaited at both probe points, and one that rejects is logged like one
  // that throws.
  type ProbePoint = 'the first probe' | 'the re-probe after an escalate-dead reconnect'
  const PROBE_POINTS: ProbePoint[] = ['the first probe', 'the re-probe after an escalate-dead reconnect']

  /** `pendingDeps` whose probe at `point` reads `reading`: at the re-probe, the first probe reads `live` and the reconnect answers escalate-dead with dead evidence. */
  function pendingAt(point: ProbePoint, reading: LivenessReading): ReturnType<typeof pendingDeps> {
    if (point === 'the first probe') return pendingDeps(reading, false)
    const built = pendingDeps(LIVENESS_READING_LIVE, false)
    const { deps } = built
    deps.isSessionAlive = async (key) => {
      deps.isSessionAliveCalls.push(key)
      return deps.isSessionAliveCalls.length === 1 ? LIVENESS_READING_LIVE : reading
    }
    deps.reconnectSession = async (key) => { deps.reconnectSessionCalls.push(key); return ESCALATE_DEAD_WORKING_GONE }
    return built
  }

  /** At the re-probe, the two probes and the one reconnect; nothing killed, launched, counted, notified or armed. */
  function expectNothingDoneAt(point: ProbePoint, deps: ReturnType<typeof makeDeps>): void {
    if (point === 'the first probe') {
      expectNothingDone(deps)
      return
    }
    expect(deps.isSessionAliveCalls).toEqual([P, P])
    expect(deps.reconnectSessionCalls).toEqual([P])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
  }

  test.each(LAUNCH_STARTS)('after an escalate-dead reconnect, a re-probe reading pending %s → the deferral once with the key and the re-probe\'s reading, after the re-probe\'s pending line; no kill or launch; nothing counted or armed; pending-deferred', async (_startLabel, start) => {
    recordFailure(P)
    const reading = pendingLivenessReading(start)
    const { deps, deferred } = pendingAt('the re-probe after an escalate-dead reconnect', reading)
    let linesAtDeferral: string[] = []
    deps.deferPendingRow = (key, r) => {
      deferred.push([key, r])
      linesAtDeferral = [...errLines]
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)

    expect(deferred).toEqual([[P, reading]])
    expect(deferred[0]![1].launchStartedAt).toBe(start)
    expect(linesAtDeferral.filter((l) => l === reprobePendingLine(P))).toHaveLength(1)
    expect(errLines.filter((l) => l === reprobePendingLine(P))).toHaveLength(1)
    expectNothingDoneAt('the re-probe after an escalate-dead reconnect', deps)
  })

  test.each(PROBE_POINTS)('the deferral is awaited at %s: the run answers only once the deferral has settled', async (point) => {
    recordFailure(P)
    const { deps, deferred } = pendingAt(point, pendingLivenessReading(SAMPLE_LAUNCH_START_FRACTIONAL))
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    deps.deferPendingRow = async (key, r) => {
      deferred.push([key, r])
      entered.resolve()
      await release.promise
    }
    initRestart(deps)

    let answered: RestartRetryOutcome | undefined
    const run = runRestartRetry(P, CWD, notInFlight).then((outcome) => { answered = outcome; return outcome })
    await entered.promise
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(answered).toBeUndefined()

    release.resolve()
    expect(await run).toBe(RESTART_OUTCOME_PENDING_DEFERRED)
    expect(deferred).toHaveLength(1)
    expectNothingDoneAt(point, deps)
  })

  test.each(PROBE_POINTS)('a deferral that rejects at %s → one redacted line; still no kill or launch, nothing counted or armed; pending-deferred', async (point) => {
    recordFailure(P)
    const thrown = Object.assign(new Error(`defer rejected (${sentinelInMessage('defer')})`), { note: LEAK_SENTINEL })
    const { deps, deferred } = pendingAt(point, pendingLivenessReading(SAMPLE_LAUNCH_START_FRACTIONAL))
    deps.deferPendingRow = async (key, r) => {
      deferred.push([key, r])
      await Promise.resolve()
      throw thrown
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)

    expect(deferred).toHaveLength(1)
    expectNothingDoneAt(point, deps)
    const failed = errLines.filter((l) => l.startsWith(DEFER_FAILED))
    expect(failed).toEqual([pendingDeferralFailedLine(P, describeThrownValue(thrown))])
    expect(failed[0]).toContain(`Error message="defer rejected (${REDACTED_SENTINEL_TAIL})" at `)
    assertNoLeak({ errArgs })
  })

  // `live` and `dead` never reach the deferral: a connected `live` row with
  // its stream is still already-connected, another `live` row is reconnected,
  // and a `dead` one is launched and counted, as before (with no kill).
  test.each<[string, LivenessReading, boolean, RestartRetryOutcome]>([
    ['live, connected with its stream → already-connected, no reconnect', LIVENESS_READING_LIVE, true, RESTART_OUTCOME_ALREADY_CONNECTED],
    ['live, disconnected → reconnected', LIVENESS_READING_LIVE, false, RESTART_OUTCOME_RECONNECTED],
    ['dead → a launch without a kill, the failed launch counted', LIVENESS_READING_DEAD, false, RESTART_OUTCOME_COUNTED_FAILURE],
  ])('%s; the deferral is never called', async (_label, reading, connected, outcome) => {
    recordFailure(P)
    const { deps, deferred } = pendingDeps(reading, connected)
    deps.reconnectSession = async (key) => { deps.reconnectSessionCalls.push(key); return 'success' }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD, notInFlight)).toBe(outcome)

    expect(deferred).toEqual([])
    const reconnected = outcome === RESTART_OUTCOME_RECONNECTED
    const launched = outcome === RESTART_OUTCOME_COUNTED_FAILURE
    expect(deps.reconnectSessionCalls).toEqual(reconnected ? [P] : [])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((c) => c.key)).toEqual(launched ? [P] : [])
    expect(getFailureCount(P)).toBe(reconnected ? 0 : launched ? 2 : 1)
    expect(deps.armRetryTimerCalls).toEqual([])
  })

  // Through the real liveness and reconnect adapters over the stub, with the
  // deferral bound as `main()` binds it: `status` answers `pending`, with or
  // without a launch start, under a key no configured persona uses (the
  // configured-persona query counts no key), so the row latches no one
  // a configured persona's own such row with no launch
  // start latches it instead (the describe below). One `status` read
  // (the liveness probe's) and no other agent-director call: no send-keys,
  // kill, spawn or resume. One deferral line, naming the launch start when
  // there is one.
  describe('through the real adapters over the stub, under a key no configured persona uses', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'restart-pending-'))
      setConfiguredPersonaQuery(() => false)
    })

    afterEach(() => {
      resetClientForTests()
      _resetOutageState()
      _resetConfiguredPersonaQuery()
      rmSync(dir, { recursive: true, force: true })
    })

    const REAL_CASES = CONNECTIONS.flatMap(([conn, connected]) =>
      LAUNCH_STARTS.map(([startLabel, start]) => [conn, startLabel, connected, start] as const))

    test.each(REAL_CASES)('status answers pending, P %s, %s, its key one no configured persona uses → one status read and no other agent-director call; no kill or launch; nothing counted; one deferral line; pending-deferred', async (_conn, _startLabel, connected, start) => {
      const config = makeMultiPersonaConfig([{ name: 'alpha_bot' }], dir)
      const KEY = config.personas[0]!.key
      const log = makeStubCallLog()
      const stub = makeStubClient({ ...log, statusResult: cannedStatusResult({ state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: start }) })
      _resetOutageState()
      initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
      setClientForTests(stub as unknown as Client)

      recordFailure(KEY)
      const killSessionCalls: string[] = []
      const launchSessionCalls: string[] = []
      const armed: string[] = []
      const deferred: Array<[string, PendingLivenessReading]> = []
      initRestart({
        canRestart: () => true,
        isSessionAlive: _buildIsSessionAliveAdapter(() => config),
        isSessionConnected: () => connected,
        reconnectSession: _buildReconnectSessionAdapter(),
        async killSession(key) { killSessionCalls.push(key); return KILL_SUCCEEDED },
        async launchSession(key) { launchSessionCalls.push(key); return false },
        getRestartDelay: () => 0,
        isShuttingDown: () => false,
        onCapReached: () => {},
        armRetryTimer: (key) => { armed.push(key) },
        // As main() binds it: the deferral awaited.
        deferPendingRow: async (key, reading) => {
          deferred.push([key, reading])
          await deferPendingRow(key, reading.launchStartedAt)
        },
      })

      expect(await runRestartRetry(KEY, config.personas[0]!.working_directory, notInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)

      expect(log.statusCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(KEY)])
      expect(stubCallCount(log)).toBe(1)
      expect(deferred).toEqual([[KEY, pendingLivenessReading(start)]])
      expect(killSessionCalls).toEqual([])
      expect(launchSessionCalls).toEqual([])
      expect(armed).toEqual([])
      expect(getFailureCount(KEY)).toBe(1)
      // the deferral's one line, naming the launch start when there is one.
      expect(errLines).toEqual([deferringPendingRowLine(KEY, start)])
      if (start !== undefined) expect(errLines[0]).toContain(start)
    })
  })

  describe('a deferral answering the row gone continues the restart run to its relaunch, with no kill', () => {
    const GONE: ReadonlyArray<readonly [DeadRowRead, DeadLivenessReading]> = [
      [LIVENESS_DEAD_ROW_ENDED, LIVENESS_READING_DEAD_ENDED],
      [LIVENESS_DEAD_ROW_MISSING, LIVENESS_READING_DEAD_MISSING],
      [LIVENESS_DEAD_ROW_NO_ROW, LIVENESS_READING_DEAD_NO_ROW],
    ]
    const GONE_LINES = GONE.map(([gone]) => pendingDeferralGoneLine(P, gone))

    test.each(PROBE_POINTS.flatMap((point) => GONE.map(([gone, reading]) => [point, gone, reading] as const)))('at %s, the deferral answering %s → its gone line and the observer told dead, then one relaunch in the same run with no kill, its no-kill line naming why; the failed launch is counted', async (point, gone, reading) => {
      recordFailure(P)
      const timeline: unknown[] = []
      const { deps, deferred } = pendingAt(point, pendingLivenessReading(SAMPLE_LAUNCH_START_FRACTIONAL))
      deps.deferPendingRow = (key, r) => {
        deferred.push([key, r])
        return gone
      }
      deps.launchSession = async (key, cwd, sessionId, deadEvidence) => {
        deps.launchSessionCalls.push({ key, cwd, sessionId, ...(deadEvidence === undefined ? {} : { deadEvidence }) })
        timeline.push(['launch', key])
        return false
      }
      deps.slowRecovery = recordingSlowRecovery(timeline)
      initRestart(deps)

      expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_COUNTED_FAILURE)

      const atReprobe = point !== 'the first probe'
      expect(deferred).toHaveLength(1)
      expect(deps.killSessionCalls).toEqual([])
      // At the re-probe, the read voids the escalate-dead verdict: the relaunch carries none.
      expect(deps.launchSessionCalls).toEqual([{ key: P, cwd: CWD, sessionId: undefined }])
      expect(timeline).toEqual([
        ['noteOther', P, atReprobe ? RESTART_SLOW_RECOVERY_OTHER_PENDING_REPROBE : RESTART_SLOW_RECOVERY_OTHER_PENDING_PROBE],
        ['noteDead', P],
        ['launch', P],
      ])
      expect(errLines.filter((l) => GONE_LINES.includes(l))).toEqual([pendingDeferralGoneLine(P, gone)])
      const noKill = atReprobe
        ? relaunchWithoutKillLine(P, ESCALATE_DEAD_WORKING_GONE.deadEvidence, RELAUNCH_NO_KILL_VERDICT_VOIDED, reading)
        : relaunchWithoutKillLine(P, undefined, RELAUNCH_NO_KILL_ROW_READ, reading)
      expect(errLines.filter((l) => l.startsWith('[slack] No kill before the '))).toEqual([noKill])
      expect(errLines.filter((l) => l.startsWith(`[slack] Relaunching session for persona=${P} `))).toEqual([relaunchAfterKillLine(P, CWD, RELAUNCH_KILL_NONE)])
      expect(getFailureCount(P)).toBe(2)
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(isRestartPendingOrActive(P)).toBe(false)
    })

    test.each(PROBE_POINTS.flatMap((point) => ([
      ["'pending'", 'pending'],
      ['nothing', undefined],
      ['a value that is no gone answer (cast)', 'waiting'],
    ] as const).map(([label, answer]) => [point, label, answer] as const)))('at %s, the deferral answering %s → pending-deferred with no gone line: nothing killed or launched, nothing counted or armed', async (point, _label, answer) => {
      recordFailure(P)
      const { deps, deferred } = pendingAt(point, pendingLivenessReading(SAMPLE_LAUNCH_START_FRACTIONAL))
      deps.deferPendingRow = (key, r) => {
        deferred.push([key, r])
        return answer as RestartPendingDeferralAnswer
      }
      initRestart(deps)

      expect(await runRestartRetry(P, CWD, notInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)

      expect(deferred).toHaveLength(1)
      expectNothingDoneAt(point, deps)
      expect(errLines.filter((l) => GONE_LINES.includes(l))).toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------
// (design notes ) on the recovery harness: the
// restart path's `pending` reading, at its first probe or at the contract
// re-probe after an escalate-dead reconnect, goes through the server's
// deferral, bound and awaited as `main()` binds it over the harness's
// applied persona. The deferral reads P's row once (`get`): a covered row
// (P's own directory and labels, a launch start) arms P's retry timer in
// pending-only mode; an uncovered one (another working directory) is sent
// through the live-row sequence, the conversation not kept (alert context
// `recovery`), its one line naming the reason. The restart run answers
// `pending-deferred`, counts nothing and makes no kill, launch or keystroke
// of its own. The re-probe is reached by P's `working` row's `read-pane`
// answering GONE (verdict `prompt-row-tmux-gone`); the row reads `pending` once
// the escalate-dead sweep has run. One failure is on record first, so a
// recorded success or failure shows. The uncovered cases hold the
// sequence at its first bypassing run, then let it end in its reuse.
// ---------------------------------------------------------------------------

describe('on the recovery harness, a pending reading at either probe goes through the deferral, which arms a covered row and sends an uncovered one through the live-row sequence', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      expect(h.stub.calls.deleteCalls).toEqual([])
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
    expect(h.clock.pendingCount()).toBe(0)
  })

  type ProbePoint = 'the first probe' | 'the re-probe after an escalate-dead reconnect'
  const PROBE_POINTS: ProbePoint[] = ['the first probe', 'the re-probe after an escalate-dead reconnect']
  /** The launch start P's `pending` status reads carry. */
  const START = SAMPLE_LAUNCH_START_WHOLE

  /**
   * A harness whose liveness read of P reads `pending` with `START` at
   * `point` (at the re-probe: `working` until a find-missing run was made,
   * its `read-pane` answering GONE); P's `get`s keep the pending row
   * until the sequence's sweep marks it missing. `runs` includes held runs.
   */
  function build(point: ProbePoint, row: (h: RecoveryHarness, key: string) => ReturnType<typeof personaRow>, runs: () => number = () => 0) {
    const h = (harness = makeRecoveryHarness({ alertThresholdMs: false }))
    const persona = requireSupportedPersona(h.config.personas[0])
    const p = persona.key
    recordFailure(p)
    const pending = cannedStatusResult({ state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: START })
    h.script({
      getFn: () => {
        if (point !== 'the first probe' && h.stub.calls.findMissingCalls.length + runs() === 0) return personaRow(h, p, { state: 'waiting' })
        const pendingStage = point === 'the first probe' ? 0 : 1
        return h.stub.calls.findMissingCalls.length + runs() > pendingStage
          ? personaRow(h, p, { state: LIVENESS_DEAD_ROW_MISSING })
          : row(h, p)
      },
      ...(point === 'the first probe'
        ? { statusResult: pending }
        : {
            statusFn: () => (h.stub.calls.findMissingCalls.length + runs() > 0 ? pending : cannedStatusResult({ state: 'working' })),
            sendKeysError: errTmuxSendKeys(),
          }),
    })
    return { h, p, persona, ref: renderPersonaRef(persona.name, p), cwd: persona.working_directory }
  }

  const COVERED = (h: RecoveryHarness, key: string) => personaRow(h, key, { state: AGENT_DIRECTOR_PENDING_STATE })
  const ELSEWHERE = (h: RecoveryHarness, key: string) => personaRow(h, key, { state: AGENT_DIRECTOR_PENDING_STATE, cwd: h.home })

  /** The run's own deferral line (`deferringPendingRowLine`): exactly one, naming the reading's launch start. */
  function expectOneDeferral(h: RecoveryHarness, p: string): void {
    const deferrals = h.errors.filter((l) => l.startsWith(deferringPendingRowLine(p).split(' — ')[0]!))
    expect(deferrals).toEqual([deferringPendingRowLine(p, START)])
    expect(deferrals[0]).toContain(START)
  }

  /** At the re-probe, its pending line came first; at the first probe there is none. */
  function expectReprobeLine(h: RecoveryHarness, p: string, point: ProbePoint): void {
    expect(h.errors.filter((l) => l === reprobePendingLine(p))).toHaveLength(point === 'the first probe' ? 0 : 1)
  }

  test.each(PROBE_POINTS)('%s reads a covered pending row → pending-deferred; one deferral naming the launch start, the upgrade and pending gets, P armed pending-only; no kill, launch, keystroke or sequence; nothing counted', async (point) => {
    const { h, p, cwd } = build(point, COVERED)

    expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_PENDING_DEFERRED)

    expectReprobeLine(h, p, point)
    expectOneDeferral(h, p)
    expect(h.stub.calls.getCalls).toHaveLength(point === 'the first probe' ? 2 : 5)
    expect(h.triggers).toEqual([{ key: p, kind: UNAVAILABLE_RETRY_CAUSE_PENDING_ROW }])
    expectPendingOnlyWatch(h, p)
    expect([h.stub.calls.killCalls, h.stub.calls.spawnCalls, h.stub.calls.resumeCalls]).toEqual([[], [], []])
    expect(h.stub.calls.sendKeysCalls).toHaveLength(point === 'the first probe' ? 0 : 1)
    expect(isLiveRowSequenceRunning(p)).toBe(false)
    expect([getFailureCount(p), h.capReached, h.notices]).toEqual([1, [], []])
  })

  test.each(PROBE_POINTS)('%s reads a pending row in another working directory (not covered) → pending-deferred; one deferral, the uncovered line and one sequence start at step 1 (conversation not kept, context recovery); the run makes no launch or keystroke and arms nothing; the sequence ends in one reuse', async (point) => {
    let hold: ReturnType<typeof holdFindMissing> | undefined
    const { h, p, ref, cwd } = build(point, ELSEWHERE, () => hold?.calls.length ?? 0)
    hold = holdFindMissing(h.stub.client)

    const run = runRestartRetry(p, cwd, isLaunchInFlight)
    // At the re-probe, the escalate-dead sweep is the first run: let it judge nothing.
    if (point !== 'the first probe') {
      await hold.entered(1)
      hold.release(cannedFindMissing())
    }
    expect(await run).toBe(RESTART_OUTCOME_PENDING_DEFERRED)
    const sweeps = point === 'the first probe' ? 0 : 1
    await h.driveSequence(hold.entered(sweeps + 1))

    expectReprobeLine(h, p, point)
    expectOneDeferral(h, p)
    expect(h.errors).toContain(uncoveredPendingRowLine(ref, PENDING_ROW_REASON_CWD_MISMATCH))
    expect(h.lines).toContain(liveRowSequenceStartLine(ref, h.sequenceRequest(p, { lastReadState: AGENT_DIRECTOR_PENDING_STATE })))
    expect(isLiveRowSequenceRunning(p)).toBe(true)
    expect([h.stub.calls.spawnCalls, h.stub.calls.resumeCalls]).toEqual([[], []])
    expect(h.stub.calls.sendKeysCalls).toHaveLength(point === 'the first probe' ? 0 : 1)
    expect(h.triggers).toEqual([])
    expect([getFailureCount(p), h.capReached, h.notices]).toEqual([1, [], []])

    hold.release(cannedFindMissing({ rows: { [personaInstanceId(p)]: 'ids' } }))
    expect(await h.driveSequence(h.sequenceSettled(p))).toMatchObject({ kind: LIVE_ROW_OUTCOME_LAUNCHED, launchKind: LIVE_ROW_LAUNCH_REUSE, result: { key: p } })
    // The sequence's own step-1 kill and reuse; never a resume or keystroke.
    expect(h.stub.calls.killCalls).toHaveLength(1)
    expect([h.stub.calls.spawnCalls, h.stub.calls.resumeCalls]).toEqual([[reuseSpawnOf(h, p)], []])
    expect(h.stub.calls.sendKeysCalls).toHaveLength(point === 'the first probe' ? 0 : 1)

  })
})


describe('an UNAVAILABLE or UNCLASSIFIED send-keys or relaunch in the restart run launches nothing, counts nothing and posts no spawn-failure notice', () => {
  describe('through the real adapters over the stub, on the recovery harness', () => {
    let harness: RecoveryHarness | undefined

    afterEach(() => {
      const h = harness
      harness = undefined
      if (h === undefined) return
      assertNoLeak(h.captured())
      h.cleanup()
      expect(h.clock.pendingCount()).toBe(0)
    })

    function build(): { h: RecoveryHarness; p: string; cwd: string } {
      const h = (harness = makeRecoveryHarness({ alertThresholdMs: false }))
      const p = h.keys[0]!
      for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(p)
      return { h, p, cwd: h.config.personas[0]!.working_directory }
    }

    /** Nothing counted for `key`, no cap notice, no spawn-failure notice and no startup-errors entry. */
    function expectNothingCounted(h: RecoveryHarness, key: string): void {
      expect(getFailureCount(key)).toBe(RESTART_FAILURE_CAP - 1)
      expect(h.capReached).toEqual([])
      expect(h.notices).toEqual([])
      expect(h.startupErrors()).toEqual([])
      expect(h.outageNotices).toEqual([])
    }

    /**
     * The refusing answers, each built for the verb that meets it, and the
     * cause each arms: UNAVAILABLE forms of agent-director's own errors,
     * then the UNCLASSIFIED ones.
     */
    const REFUSING_ANSWERS: ReadonlyArray<UnavailableForm> = [
      ...unavailableForms('ErrUnknownErrorName', 'ErrCallTimeout', 'a wrapped UnknownError', 'ErrTmuxUnresponsive', 'ErrTmuxKillFailed'),
      ['ErrInternal (UNCLASSIFIED)', () => errInternal(), UNAVAILABLE_RETRY_CAUSE_UNCLASSIFIED],
      ['an AgentDirectorError of a name CSCB gives no handling (UNCLASSIFIED)', (verb) => errGeneric(verb, 'ErrSomethingElse', 'it broke'), UNAVAILABLE_RETRY_CAUSE_UNCLASSIFIED],
    ]

    // (for the UNCLASSIFIED rows; HO C2 Verify,
    // restart-path half, for these classes): the kill's refusal is the
    // adapter's, so no step follows it (no launch, spawn, resume or delete:
    // the exact call counts) and nothing is counted (P's failure count one
    // short of the cap stays, with no recordFailure, recordSuccess or cap).

    // retried, an UNCLASSIFIED relaunch is still never counted, so P
    // never reaches the cap on it; a later retry that launches clears nothing
    // it did not count.
    test('a spawn that keeps answering an unrelated ErrInternal across retries never counts a failure or reaches the cap; success clears P’s count', async () => {
      const { h, p, cwd } = build()
      rowReadsUntilSpawn(h, 'ended')
      h.script({ spawnError: errInternal() })

      expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_REFUSED)
      for (let i = 0; i < RESTART_FAILURE_CAP + 1; i++) await retryNow(h, p)

      expect(h.attempts).toHaveLength(RESTART_FAILURE_CAP + 1)
      expect(h.stub.calls.spawnCalls).toHaveLength(RESTART_FAILURE_CAP + 2)
      expect(new Set(h.triggers.map((t) => t.kind))).toEqual(new Set([UNAVAILABLE_RETRY_CAUSE_UNCLASSIFIED]))
      expectNothingCounted(h, p)

      h.script({ spawnError: undefined })
      await retryNow(h, p)
      expect(h.stub.calls.spawnCalls).toHaveLength(RESTART_FAILURE_CAP + 3)
      expect(getFailureCount(p)).toBe(0)
      expect(h.capReached).toEqual([])
      expect(h.notices).toEqual([])
    })

    // (for the UNCLASSIFIED rows): a refusing
    // `send-keys` in the reconnect is never 'escalate-dead'.
    test.each(REFUSING_ANSWERS)('the reconnect\'s send-keys on a live row answers %s → no escalate-dead, no re-probe, no sweep, no kill, no launch; nothing counted, no spawn-failure notice; the timer is armed (cause %s)', async (_label, make, cause) => {
      const { h, p, cwd } = build()
      h.script({ statusFn: () => cannedStatusResult({ state: 'waiting' }), sendKeysError: make('send-keys') })

      expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_RECONNECT_DEFERRED)

      // The liveness read and the reconnect adapter's own read: no re-probe,
      // no sweep, no kill, no spawn or resume.
      expect(h.stub.calls.statusCalls).toHaveLength(2)
      expect(h.stub.calls.sendKeysCalls).toHaveLength(1)
      expect(callCounts(h)).toEqual({ getCalls: 4, sendKeysCalls: 1, statusCalls: 2 })
      expect(h.errors.filter((l) => l.startsWith('[slack] escalate-dead'))).toEqual([])
      expect(h.triggers).toEqual([{ key: p, kind: cause }])
      expectNothingCounted(h, p)
      expect(h.episodeNotices).toEqual([])
    })

    // (for the UNCLASSIFIED rows): a refusing
    // relaunch is never counted toward the cap and posts no spawn-failure
    // notice.
    test.each(REFUSING_ANSWERS)('the relaunch after a dead reading answers %s → refused: one spawn and nothing after it, no recordFailure, no onCapReached, no spawn-failure notice; the timer is armed (cause %s)', async (_label, make, cause) => {
      const { h, p, cwd } = build()
      rowReadsUntilSpawn(h, 'ended')
      h.script({ spawnError: make('spawn') })

      expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_REFUSED)
      await h.settle()

      // no kill for the row just read `ended`.
      expect(h.stub.calls.killCalls).toEqual([])
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.spawnedIds()).toEqual([personaInstanceId(p)])
      expect(h.stub.calls.resumeCalls).toEqual([])
      expect(h.stub.calls.deleteCalls).toEqual([])
      expect(h.triggers).toEqual([{ key: p, kind: cause }])
      expect(h.errors.filter((l) => l.startsWith(killNotSucceededHead(p)))).toEqual([])
      expectNothingCounted(h, p)
      expect(h.episodeNotices).toEqual([])
    })

    test('HO C3 Verify, a relaunch that keeps answering ErrTmuxUnresponsive across several retries posts one onset for P and nothing more, and counts nothing', async () => {
      const { h, p, cwd } = build()
      rowReadsUntilSpawn(h, 'ended')
      h.script({ spawnError: errTmuxUnresponsive('spawn') })
      const firstAt = h.clock.now()

      expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_REFUSED)
      // Retries until twice the onset floor has passed since the first refusal.
      while (h.clock.now() - firstAt < 2 * TMUX_UNRESPONSIVE_ONSET_FLOOR_MS) await retryNow(h, p)

      expect(h.attempts.length).toBeGreaterThan(2)
      expect(h.stub.calls.spawnCalls).toHaveLength(h.attempts.length + 1)
      expect(h.tmuxUnresponsive.holds(p)).toBe(true)
      expect(h.episodeNotices).toEqual([{ key: p, text: tmuxUnresponsiveOnsetText(p) }])
      expectNothingCounted(h, p)
    })

    test('HO C3 Verify, a relaunch refused once that succeeds at the next retry posts nothing', async () => {
      const { h, p, cwd } = build()
      rowReadsUntilSpawn(h, 'ended')
      h.script({ spawnError: errTmuxUnresponsive('spawn') })

      expect(await runRestartRetry(p, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_REFUSED)
      expect(h.tmuxUnresponsive.holds(p)).toBe(true)
      h.script({ spawnError: undefined })
      await retryNow(h, p)

      expect(h.attempts).toHaveLength(1)
      expect(h.stub.calls.spawnCalls).toHaveLength(2)
      expect(h.tmuxUnresponsive.holds(p)).toBe(false)
      expect(getFailureCount(p)).toBe(0)
      expect(h.episodeNotices).toEqual([])
      expect(h.notices).toEqual([])
      expect(h.outageNotices).toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------
// the restart path holds back for a latched persona
//
// While P is latched, a scheduled restart or a human-triggered restart request
// arms no timer (its latched query is asked before every other gate, and one
// line says no restart was scheduled), and the one gate at the start of the
// restart work (before the liveness read) answers `RESTART_OUTCOME_LATCHED`
// for the UNAVAILABLE retry entry (before its in-flight and cap checks) and
// for a restart timer armed before P latched: nothing is probed, reconnected,
// killed or launched, nothing is counted, the cap state is left as it was and
// nothing is armed. A launch that latches P (a CONFLICT at its spawn, which
// the session manager answers as 'skipped') ends the run latched, counted
// nothing. No automated path's recorded calls then include a kill of P (AC
// 46). Another persona restarts as before. Every line is leak-checked.
// ---------------------------------------------------------------------------

describe('the restart path makes no attempt for a latched persona', () => {
  /**
   * A latched line's two parts: for a latched persona the line is
   * `head + tail`; for a latched query that threw, ` (the latched query
   * failed: … — taken as latched)` sits between them.
   */
  type LatchedLine = { head: string; tail: string }
  /** The restart work's line for a latched persona (its gates before the probe, after it, and before the kill). */
  const skipLine = (key: string): LatchedLine => ({
    head: `[slack] Skipping restart for persona=${key} — the persona is latched`,
    tail: '; no agent-director call, nothing recorded',
  })
  /** The restart work's line for a launch that answered skipped for a latched persona. */
  const atLaunchLine = (key: string): LatchedLine => ({
    head: `[slack] Session relaunch for persona=${key} ended latched`,
    tail: ' — not counted; nothing more is done for it',
  })
  /** scheduleRestart's line for a latched persona: no timer armed. */
  const notSchedulingLine = (key: string): LatchedLine => ({
    head: `[slack] Not scheduling restart for persona=${key} — the persona is latched`,
    tail: '; no timer armed',
  })
  const fullLine = (line: LatchedLine): string => `${line.head}${line.tail}`
  /** agent-director's CONFLICT (the stub's `errTmuxSessionConflict`): the pre-spawn scan found a session left over from an earlier life. */
  const conflict = () => errTmuxSessionConflict('spawn', 'scan-leftover')

  describe('over the file\'s deps', () => {
    const P = 'persona_p'
    const Q = 'persona_q'
    const CWD: Record<string, string> = { [P]: '/cwd/p', [Q]: '/cwd/q' }
    let errLines: string[]
    let origConsoleError: typeof console.error
    let latch: ConflictLatch
    /** Each serialized work's outcome, in order. */
    let outcomes: Array<{ key: string; outcome: unknown }>

    beforeEach(() => {
      errLines = []
      outcomes = []
      origConsoleError = console.error
      console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
      latch = createConflictLatch({ log: (line) => { errLines.push(line) } })
    })

    afterEach(() => {
      console.error = origConsoleError
      cancelAllRestartTimers()
      assertNoLeak({ errLines })
    })

    /** Latch `key` as a refused plain spawn latches it. */
    function latchPersona(key: string): void {
      latch.setFromConflict(key, conflict(), { refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: latchRowStateRead('ended') })
    }

    /**
     * The file's deps over a dead row, P's launch failing (a counted one would
     * show in P's failure count) and Q's succeeding, with the latched query over
     * the case's latch and a serializer that records each work's outcome.
     */
    function latchedDeps(opts: DepsOpts = {}): ReturnType<typeof makeDeps> {
      const deps = makeDeps({ launchSession: async (key) => key !== P, ...opts })
      deps.isLatched = (key) => latch.isLatched(key)
      deps.serialize = async <T>(key: string, operation: () => T | Promise<T>): Promise<T> => {
        const outcome = await operation()
        outcomes.push({ key, outcome })
        return outcome
      }
      return deps
    }

    /** The two scheduleRestart entries: a scheduled restart and a human-triggered restart request. */
    const SCHEDULE_ENTRIES: Array<[string, { humanTrigger: true } | undefined]> = [
      ['a scheduled restart', undefined],
      ['a human-triggered restart request', { humanTrigger: true }],
    ]

    /**
     * Record, by key, each read of the delay setting, the shutdown flag and the
     * relaunch gate, the gates scheduleRestart asks after the latched query.
     */
    function recordGates(deps: ReturnType<typeof makeDeps>): string[] {
      const asked: string[] = []
      const [delay, shutdown, gate] = [deps.getRestartDelay, deps.isShuttingDown, deps.canRestart]
      deps.getRestartDelay = () => { asked.push('delay'); return delay() }
      deps.isShuttingDown = () => { asked.push('shutdown'); return shutdown() }
      deps.canRestart = (key) => { asked.push(`gate:${key}`); return gate(key) }
      return asked
    }

    // A latched query that throws counts as latched (fail safe): the same
    // gates answer latched with nothing more done or recorded, and the one
    // line names what it threw (redacted). The thrown error carries a fake
    // token in its message and the bare sentinel in a field CSCB never reads.
    const queryBroke = () => Object.assign(new Error(`latched query broke (${sentinelInMessage('latched')})`), { note: LEAK_SENTINEL })
    const THROWN_PREFIX = `(the latched query failed: Error message="latched query broke (${REDACTED_SENTINEL_TAIL})" at `
    /** P's latched query throws; Q's answers false. */
    const throwingForP = (key: string): boolean => {
      if (key === P) throw queryBroke()
      return false
    }

    type MakeLatched = (deps: ReturnType<typeof makeDeps>) => void
    type ExpectLatchedLine = (line: LatchedLine) => void
    /**
     * The two ways P counts as latched from the moment `makeLatched(deps)` is
     * called: P latched (as a refused plain spawn latches it), or P's latched
     * query starting to throw. `expectLine(line)` checks the one line of that
     * kind: exactly the latched line, or one naming what the query threw.
     */
    const LATCH_SOURCES: Array<[string, MakeLatched, ExpectLatchedLine]> = [
      ['P latched', () => latchPersona(P), (line) => {
        expect(errLines.filter((l) => l.startsWith(line.head))).toEqual([fullLine(line)])
      }],
      ['P\'s latched query throwing', (deps) => { deps.isLatched = throwingForP }, (line) => {
        const matching = errLines.filter((l) => l.startsWith(line.head))
        expect(matching).toHaveLength(1)
        expect(matching[0]).toStartWith(`${line.head} ${THROWN_PREFIX}`)
        expect(matching[0]).toEndWith(` — taken as latched)${line.tail}`)
      }],
    ]
    /** LATCH_SOURCES crossed with SCHEDULE_ENTRIES. */
    const LATCH_SOURCES_X_ENTRIES = LATCH_SOURCES.flatMap(([source, makeLatched, expectLine]) =>
      SCHEDULE_ENTRIES.map(([entry, opts]): [string, string, MakeLatched, ExpectLatchedLine, { humanTrigger: true } | undefined] => [source, entry, makeLatched, expectLine, opts]),
    )

    // P's one recorded failure keeps its backoff (20 ms) inside WAIT_MS.
    test.each(LATCH_SOURCES_X_ENTRIES)('%s: %s for P arms no timer: one not-scheduling line and nothing else for P, the delay, shutdown and relaunch gates never asked, no probe, reconnect, kill or launch, nothing counted, the cap state unchanged; Q beside it restarts as before', async (_source, _entry, makeLatched, expectLine, opts) => {
      recordFailure(P)
      const deps = latchedDeps()
      makeLatched(deps)
      const asked = recordGates(deps)
      initRestart(deps)
      const from = errLines.length

      scheduleRestart(P, CWD[P]!, undefined, opts)

      expect(isRestartPendingOrActive(P)).toBe(false)
      expect(asked).toEqual([])
      expect(errLines.slice(from)).toHaveLength(1)
      await Bun.sleep(WAIT_MS)

      scheduleRestart(Q, CWD[Q]!, undefined, opts)
      expect(isRestartPendingOrActive(Q)).toBe(true)
      await Bun.sleep(WAIT_MS)

      expect(outcomes).toEqual([{ key: Q, outcome: RESTART_OUTCOME_LAUNCHED }])
      expect(deps.isSessionAliveCalls).toEqual([Q])
      expect(deps.reconnectSessionCalls).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([Q])
      expect(getFailureCount(P)).toBe(1)
      expect(getFailureCount(Q)).toBe(0)
      expect(deps.onCapReachedCalls).toEqual([])
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(isRestartPendingOrActive(P)).toBe(false)
      expectLine(notSchedulingLine(P))
      // Since P counted as latched, the not-scheduling line is the only line naming P.
      expect(errLines.slice(from).filter((l) => l.includes(`persona=${P}`))).toHaveLength(1)
      expect(errLines.filter((l) => l.includes(`persona=${Q}`) && l.includes('latched'))).toEqual([])
    })

    test.each(LATCH_SOURCES)('%s: the UNAVAILABLE retry entry (runRestartRetry) for P answers latched: no probe, reconnect, kill or launch, nothing counted, the cap state unchanged, nothing armed, one skip line; Q beside it restarts as before', async (_source, makeLatched, expectLine) => {
      recordFailure(P)
      const deps = latchedDeps()
      makeLatched(deps)
      initRestart(deps)

      await runRestartRetry(P, CWD[P]!, () => false)
      await runRestartRetry(Q, CWD[Q]!, () => false)

      expect(outcomes).toEqual([{ key: P, outcome: RESTART_OUTCOME_LATCHED }, { key: Q, outcome: RESTART_OUTCOME_LAUNCHED }])
      expect(deps.isSessionAliveCalls).toEqual([Q])
      expect(deps.reconnectSessionCalls).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([Q])
      expect(getFailureCount(P)).toBe(1)
      expect(getFailureCount(Q)).toBe(0)
      expect(deps.onCapReachedCalls).toEqual([])
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(isRestartPendingOrActive(P)).toBe(false)
      expectLine(skipLine(P))
      expect(errLines.filter((l) => l.startsWith(`[slack] Not scheduling restart for persona=${P}`))).toEqual([])
      expect(errLines.filter((l) => l.includes(`persona=${Q}`) && l.includes('latched'))).toEqual([])
    })

    test.each(LATCH_SOURCES_X_ENTRIES)('%s only after %s for P was armed: it is left pending; a later request logs the not-scheduling line and leaves it as it is; when it fires its work answers latched with no probe, reconnect, kill or launch, nothing counted', async (_source, _entry, makeLatched, expectLine, opts) => {
      recordFailure(P)
      const deps = latchedDeps()
      initRestart(deps)

      scheduleRestart(P, CWD[P]!, undefined, opts)
      expect(isRestartPendingOrActive(P)).toBe(true)
      makeLatched(deps)
      const from = errLines.length
      scheduleRestart(P, CWD[P]!, undefined, opts)

      expect(errLines.slice(from)).toHaveLength(1)
      expect(isRestartPendingOrActive(P)).toBe(true)
      await Bun.sleep(WAIT_MS)

      expect(outcomes).toEqual([{ key: P, outcome: RESTART_OUTCOME_LATCHED }])
      expect(deps.isSessionAliveCalls).toEqual([])
      expect(deps.reconnectSessionCalls).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
      expect(getFailureCount(P)).toBe(1)
      expect(deps.onCapReachedCalls).toEqual([])
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(isRestartPendingOrActive(P)).toBe(false)
      expect(errLines.filter((l) => l.startsWith('[slack] Scheduling restart for persona='))).toHaveLength(1)
      expectLine(notSchedulingLine(P))
      expectLine(skipLine(P))
    })

    test.each(LATCH_SOURCES)('%s: the retry entry for P, at the cap and with a launch in flight, answers latched first: the in-flight, shutdown and not-up checks are never asked, nothing is done, and the skip line is its only line', async (_source, makeLatched, expectLine) => {
      for (let i = 0; i < RESTART_FAILURE_CAP; i++) recordFailure(P)
      const asked: string[] = []
      const deps = latchedDeps()
      makeLatched(deps)
      deps.isShuttingDown = () => { asked.push('shutdown'); return false }
      deps.canRestart = () => { asked.push('gate'); return true }
      initRestart(deps)
      const from = errLines.length

      const outcome = await runRestartRetry(P, CWD[P]!, () => { asked.push('in-flight'); return true })

      expect(outcome).toBe(RESTART_OUTCOME_LATCHED)
      expect(asked).toEqual([])
      expect(deps.isSessionAliveCalls).toEqual([])
      expect(deps.reconnectSessionCalls).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
      expect(getFailureCount(P)).toBe(RESTART_FAILURE_CAP)
      expect(deps.onCapReachedCalls).toEqual([])
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(errLines.slice(from)).toHaveLength(1)
      expectLine(skipLine(P))
    })

    test.each(LATCH_SOURCES)('%s from P\'s launch on (a CONFLICT, answered as skipped): the run answers latched: the launch (no kill before it for its dead reading) and nothing after it, nothing counted, no cap notice, no restart timer, one ended-latched line; a later retry or scheduled restart makes no attempt', async (_source, makeLatched, expectLine) => {
      recordFailure(P)
      const deps = latchedDeps({
        launchSession: async () => {
          makeLatched(deps)
          return 'skipped'
        },
      })
      initRestart(deps)

      expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LATCHED)

      expect(deps.isSessionAliveCalls).toEqual([P])
      expect(deps.reconnectSessionCalls).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P])
      expect(getFailureCount(P)).toBe(1)
      expect(deps.onCapReachedCalls).toEqual([])
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(isRestartPendingOrActive(P)).toBe(false)
      expectLine(atLaunchLine(P))
      expect(errLines.filter((l) => l.startsWith('[slack] Skipping restart'))).toEqual([])
      expect(errLines.filter((l) => l.startsWith('[slack] Scheduling restart'))).toEqual([])

      // no later automated attempt probes, kills or launches P; a
      // scheduled restart arms no timer at all.
      expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LATCHED)
      scheduleRestart(P, CWD[P]!)
      expect(isRestartPendingOrActive(P)).toBe(false)
      await Bun.sleep(WAIT_MS)

      expect(outcomes.map((o) => o.outcome)).toEqual([RESTART_OUTCOME_LATCHED, RESTART_OUTCOME_LATCHED])
      expectLine(notSchedulingLine(P))
      expectLine(skipLine(P))
      expect(errLines.filter((l) => l.startsWith('[slack] Scheduling restart'))).toEqual([])
      expect(deps.isSessionAliveCalls).toEqual([P])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P])
      expect(getFailureCount(P)).toBe(1)
    })

    test('a launch declined by its own gate (skipped) while P is not latched still answers launch-skipped, with the latched query present', async () => {
      recordFailure(P)
      const deps = latchedDeps({ launchSessionResult: 'skipped', launchSession: undefined })
      initRestart(deps)

      expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LAUNCH_SKIPPED)

      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([P])
      expect(getFailureCount(P)).toBe(1)
      expect(errLines.filter((l) => l.startsWith(atLaunchLine(P).head))).toEqual([])
    })

    // A launch outside the serializer can latch P while the work awaits
    // agent-director, so the latch is asked again after the liveness probe
    // and right before the kill: a persona latched by then is never
    // reconnected or killed, and nothing is armed or deferred for its reading.
    const PROBE_READINGS: Array<[string, LivenessReading]> = [
      ['dead', LIVENESS_READING_DEAD],
      ['live (P disconnected)', LIVENESS_READING_LIVE],
      ['unknown', LIVENESS_READING_UNKNOWN],
      ['pending', LIVENESS_READING_PENDING],
    ]
    const LATCH_SOURCES_X_READINGS = LATCH_SOURCES.flatMap(([source, makeLatched, expectLine]) =>
      PROBE_READINGS.map(([label, reading]): [string, string, MakeLatched, ExpectLatchedLine, LivenessReading] => [source, label, makeLatched, expectLine, reading]),
    )

    test.each(LATCH_SOURCES_X_READINGS)('%s from during the liveness probe, which reads %s: the work answers latched with no reconnect, kill or launch, nothing armed or deferred, nothing counted, and the skip line its only line for P', async (_source, _reading, makeLatched, expectLine, reading) => {
      recordFailure(P)
      const deferred: string[] = []
      const deps = latchedDeps()
      deps.isSessionAlive = async (key) => {
        deps.isSessionAliveCalls.push(key)
        makeLatched(deps)
        return reading
      }
      deps.deferPendingRow = (key) => { deferred.push(key) }
      initRestart(deps)
      const from = errLines.length

      expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LATCHED)

      expect(deps.isSessionAliveCalls).toEqual([P])
      expect(deps.reconnectSessionCalls).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(deferred).toEqual([])
      expect(getFailureCount(P)).toBe(1)
      expect(deps.onCapReachedCalls).toEqual([])
      expect(isRestartPendingOrActive(P)).toBe(false)
      expectLine(skipLine(P))
      // The latch's own line aside, the skip line is the only line naming P.
      expect(errLines.slice(from).filter((l) => l.includes(`persona=${P}`) && !l.startsWith('[slack] conflict-latch:'))).toHaveLength(1)
    })

    const LATCH_SOURCES_X_ESCALATE = LATCH_SOURCES.flatMap(([source, makeLatched, expectLine]) =>
      (['reconnect', 're-probe'] as const).map((during): [string, string, MakeLatched, ExpectLatchedLine] => [source, during, makeLatched, expectLine]),
    )

    // Latched during the reconnect (its findMissing sweep's post-run `get` can
    // latch P): no re-probe follows. Latched during the
    // re-probe (which would read dead): no kill follows.
    test.each(LATCH_SOURCES_X_ESCALATE)('%s from during the escalate-dead path\'s %s: the work answers latched with no re-probe after a latching reconnect, no kill or launch, nothing counted, nothing armed, one skip line', async (_source, during, makeLatched, expectLine) => {
      recordFailure(P)
      const deps = latchedDeps()
      const readings = [LIVENESS_READING_LIVE, LIVENESS_READING_DEAD]
      deps.isSessionAlive = async (key) => {
        deps.isSessionAliveCalls.push(key)
        if (during === 're-probe' && readings.length === 1) makeLatched(deps)
        return readings.shift()!
      }
      deps.reconnectSession = async (key) => {
        deps.reconnectSessionCalls.push(key)
        if (during === 'reconnect') makeLatched(deps)
        return ESCALATE_DEAD_WORKING_GONE
      }
      initRestart(deps)

      expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LATCHED)

      expect(deps.isSessionAliveCalls).toEqual(during === 'reconnect' ? [P] : [P, P])
      expect(deps.reconnectSessionCalls).toEqual([P])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
      expect(getFailureCount(P)).toBe(1)
      expect(deps.onCapReachedCalls).toEqual([])
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(isRestartPendingOrActive(P)).toBe(false)
      expectLine(skipLine(P))
      expect(errLines.filter((l) => l.startsWith(`[slack] Relaunching session for persona=${P}`))).toEqual([])
    })

    // A success resets the failure count and a counted failure raises it, so
    // Q's one failure on record shows which was recorded: none for a latched
    // persona (above), a success here.
    const UNLATCHED_ESCALATE: Array<[string, (deps: ReturnType<typeof makeDeps>) => void]> = [
      ['with the latched query present, answering false for Q', () => {}],
      ['with a hand-built RestartDeps that has no latched query', (deps) => {
        delete deps.isLatched
      }],
    ]

    test.each(UNLATCHED_ESCALATE)('an unlatched persona on the escalate-dead path, %s: the reconnect, the re-probe that reads the row missing, one launch without a kill, launched, a success recorded', async (_label, setLatchQuery) => {
      recordFailure(Q)
      const deps = latchedDeps()
      setLatchQuery(deps)
      const readings = [LIVENESS_READING_LIVE, LIVENESS_READING_DEAD_MISSING]
      deps.isSessionAlive = async (key) => {
        deps.isSessionAliveCalls.push(key)
        return readings.shift()!
      }
      deps.reconnectSession = async (key) => {
        deps.reconnectSessionCalls.push(key)
        return ESCALATE_DEAD_WORKING_GONE
      }
      initRestart(deps)

      expect(await runRestartRetry(Q, CWD[Q]!, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)

      expect(deps.isSessionAliveCalls).toEqual([Q, Q])
      expect(deps.reconnectSessionCalls).toEqual([Q])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls.map((c) => c.key)).toEqual([Q])
      expect(getFailureCount(Q)).toBe(0)
      expect(deps.armRetryTimerCalls).toEqual([])
      expect(errLines.filter((l) => l.includes(`persona=${Q}`) && l.includes('latched'))).toEqual([])
    })
  })

  describe('through the real adapters over the stub, on the recovery harness', () => {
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
      expect(h.clock.pendingCount()).toBe(0)
    })

    test('a relaunch whose spawn answers a CONFLICT latches P (a plain spawn, the row as read then), counts nothing, posts no spawn-failure notice and arms or schedules nothing; no later restart reaches agent-director for P, while Q restarts as before', async () => {
      const h = (harness = makeRecoveryHarness({ alertThresholdMs: false }))
      const [p, q] = [h.keys[0]!, h.keys[1]!]
      const cwdOf = (key: string): string => h.config.personas.find((persona) => persona.key === key)!.working_directory
      for (let i = 0; i < RESTART_FAILURE_CAP - 1; i++) recordFailure(p)
      rowReadsUntilSpawn(h, 'ended')
      h.script({ spawnError: conflict() })

      expect(await runRestartRetry(p, cwdOf(p), isLaunchInFlight)).toBe(RESTART_OUTCOME_LATCHED)
      await h.settle()

      const record = h.latch.record(p)
      expect(record).toMatchObject({
        latchCase: LATCH_CASE_LEFTOVER,
        refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN,
        rowState: latchRowStateRead('ended'),
      })
      // The harness's latch, wired as main() wires it: the set, then the three holds, then the one CONFLICT post.
      expect(h.latchEvents.map((event) => (event.step === 'hold' ? [event.step, event.key, event.hold] : [event.step, event.key]))).toEqual([
        ['set', p],
        ['hold', p, 'retry timer stop'],
        ['hold', p, 'tmux-unresponsive end'],
        ['hold', p, 'unclassified-error end'],
        ['notice', p],
      ])
      expect(h.episodeNotices).toEqual([
        { key: p, text: conflictNoticeText({ sessionName: record!.sessionName, latchCase: LATCH_CASE_LEFTOVER, description: record!.description }) },
      ])
      expect(h.stub.calls.killCalls).toEqual([])
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.calls.resumeCalls).toEqual([])
      expect(h.stub.calls.deleteCalls).toEqual([])
      expect(getFailureCount(p)).toBe(RESTART_FAILURE_CAP - 1)
      expect(h.capReached).toEqual([])
      expect(h.notices).toEqual([])
      expect(h.startupErrors()).toEqual([])
      expect(h.triggers).toEqual([])
      expect(h.controller.armedKeys()).toEqual([])
      expect(isRestartPendingOrActive(p)).toBe(false)

      // with the stub answering again, a later retry for P still makes no call.
      h.script({ spawnError: undefined })
      const before = callCounts(h)
      expect(await runRestartRetry(p, cwdOf(p), isLaunchInFlight)).toBe(RESTART_OUTCOME_LATCHED)
      expect(callCounts(h)).toEqual(before)
      // A scheduled restart for P arms no timer.
      scheduleRestart(p, cwdOf(p))
      expect(isRestartPendingOrActive(p)).toBe(false)
      expect(h.errors.filter((line) => line.startsWith(`[slack] Not scheduling restart for persona=${p} `))).toEqual([
        `[slack] Not scheduling restart for persona=${p} — the persona is latched; no timer armed`,
      ])
      expect(callCounts(h)).toEqual(before)

      // Q, not latched, is relaunched as before; neither row read `ended` is killed.
      expect(await runRestartRetry(q, cwdOf(q), isLaunchInFlight)).toBe(RESTART_OUTCOME_LAUNCHED)
      await h.settle()
      expect(h.latch.isLatched(q)).toBe(false)
      expect(h.stub.calls.killCalls.map((c) => c.instance_id)).toEqual([])
      expect(h.stub.spawnedIds()).toEqual([personaInstanceId(p), personaInstanceId(q)])
      expect(getFailureCount(q)).toBe(0)
      expect(h.latchEvents).toHaveLength(5)
      expect(h.episodeNotices).toHaveLength(1)
    })
  })
})

// ---------------------------------------------------------------------------
// the restart path holds back for a persona held on
// ErrInvalidFlags
//
// Over the file's deps, with the optional held query (`RestartDeps.isHeld`)
// over a real hold (`createInvalidFlagsHold`). While P is held, a scheduled
// restart and a human-triggered restart request arm no timer; the work's
// held gate, right after its latched gate, answers `RESTART_OUTCOME_HELD` for
// the retry entry (before its in-flight and cap checks) and for a restart
// timer armed before P was held: nothing is probed, reconnected, killed or
// launched, nothing is recorded, the cap state is left as it was. A launch
// that answers 'skipped' because its reuse held P ends the run held. A held
// query that throws counts as held. Q restarts as before, and deps with no
// query behave as before. On the recovery harness, P held through a real
// reuse: the retry entry makes no stub call for P. Every line is
// leak-checked; the retry timer's reading of the outcome is
// tests/unavailable-retry.test.ts's.
// ---------------------------------------------------------------------------

describe('the restart path makes no attempt for a persona held on ErrInvalidFlags', () => {
  const P = 'persona_p'
  const Q = 'persona_q'
  const CWD: Record<string, string> = { [P]: '/cwd/p', [Q]: '/cwd/q' }
  /** What every line the restart module logs for a held persona says. */
  const HELD_WORDS = 'held on ErrInvalidFlags'
  let errLines: string[]
  let origConsoleError: typeof console.error
  let hold: InvalidFlagsHold
  /** Each serialized work's outcome, in order. */
  let outcomes: Array<{ key: string; outcome: unknown }>

  beforeEach(() => {
    errLines = []
    outcomes = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
    hold = createInvalidFlagsHold({ log: (line) => { errLines.push(line) } })
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
    assertNoLeak({ errLines })
  })

  /**
   * The file's deps over a dead row, every launch succeeding (P's would
   * reset its failure on record), the held query over the case's hold and a
   * serializer that records each work's outcome.
   */
  function heldDeps(opts: DepsOpts = {}): ReturnType<typeof makeDeps> {
    const deps = makeDeps(opts)
    deps.isHeld = (key) => hold.isHeld(key)
    deps.serialize = async <T>(key: string, operation: () => T | Promise<T>): Promise<T> => {
      const outcome = await operation()
      outcomes.push({ key, outcome })
      return outcome
    }
    return deps
  }

  /** P made no call and recorded nothing: its one failure on record kept, no cap notice, nothing armed. */
  function expectNothingForP(deps: ReturnType<typeof makeDeps>): void {
    expect(deps.isSessionAliveCalls.filter((key) => key === P)).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls.filter((key) => key === P)).toEqual([])
    expect(deps.launchSessionCalls.filter((call) => call.key === P)).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
  }

  /** P's lines that say it is held: exactly `count`. */
  function expectHeldLines(count: number): void {
    expect(errLines.filter((line) => line.includes(`persona=${P}`) && line.includes(HELD_WORDS) && !line.startsWith(INVALID_FLAGS_HOLD_LOG_PREFIX))).toHaveLength(count)
  }

  const SCHEDULE_ENTRIES: Array<[string, { humanTrigger: true } | undefined]> = [
    ['a scheduled restart', undefined],
    ['a human-triggered restart request', { humanTrigger: true }],
  ]

  test.each(SCHEDULE_ENTRIES)('%s for a held P arms no timer: one line, no probe, reconnect, kill or launch, nothing recorded; Q beside it restarts as before', async (_entry, opts) => {
    recordFailure(P)
    hold.set(P, CODEX_BOTS_VERSION)
    const deps = heldDeps()
    initRestart(deps)

    scheduleRestart(P, CWD[P]!, undefined, opts)
    expect(isRestartPendingOrActive(P)).toBe(false)
    scheduleRestart(Q, CWD[Q]!, undefined, opts)
    await Bun.sleep(WAIT_MS)

    expect(outcomes).toEqual([{ key: Q, outcome: RESTART_OUTCOME_LAUNCHED }])
    expect(deps.launchSessionCalls.map((call) => call.key)).toEqual([Q])
    expectNothingForP(deps)
    expectHeldLines(1)
  })

  test('the retry entry (runRestartRetry) for a held P answers held: nothing probed, reconnected, killed or launched, nothing recorded, one line; Q beside it restarts as before', async () => {
    recordFailure(P)
    hold.set(P, CODEX_BOTS_VERSION)
    const deps = heldDeps()
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_HELD)
    expect(await runRestartRetry(Q, CWD[Q]!, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)

    expect(outcomes).toEqual([{ key: P, outcome: RESTART_OUTCOME_HELD }, { key: Q, outcome: RESTART_OUTCOME_LAUNCHED }])
    expectNothingForP(deps)
    expectHeldLines(1)
  })

  test('the retry entry for a held P at the cap and with a launch in flight answers held first: the in-flight, shutdown and relaunch checks are never asked', async () => {
    for (let i = 0; i < RESTART_FAILURE_CAP; i++) recordFailure(P)
    hold.set(P, CODEX_BOTS_VERSION)
    const asked: string[] = []
    const deps = heldDeps()
    deps.isShuttingDown = () => { asked.push('shutdown'); return false }
    deps.canRestart = () => { asked.push('gate'); return true }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => { asked.push('in-flight'); return true })).toBe(RESTART_OUTCOME_HELD)

    expect(asked).toEqual([])
    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls]).toEqual([[], [], []])
    expect(getFailureCount(P)).toBe(RESTART_FAILURE_CAP)
    expect(deps.onCapReachedCalls).toEqual([])
  })

  test('a restart timer armed before P was held: when it fires, its work answers held with no call, nothing recorded', async () => {
    recordFailure(P)
    const deps = heldDeps()
    initRestart(deps)

    scheduleRestart(P, CWD[P]!)
    expect(isRestartPendingOrActive(P)).toBe(true)
    hold.set(P, CODEX_BOTS_VERSION)
    await Bun.sleep(WAIT_MS)

    expect(outcomes).toEqual([{ key: P, outcome: RESTART_OUTCOME_HELD }])
    expectNothingForP(deps)
  })

  test('a run whose launch answers \'skipped\' because its reuse held P answers held: the launch (no kill before it for its dead reading) and nothing after it, nothing counted, no cap notice and no restart scheduled; a later retry makes no attempt', async () => {
    recordFailure(P)
    const deps = heldDeps({
      launchSession: async (key) => {
        hold.set(key, CODEX_BOTS_VERSION)
        return 'skipped'
      },
    })
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_HELD)

    expect(deps.isSessionAliveCalls).toEqual([P])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((call) => call.key)).toEqual([P])
    expect(getFailureCount(P)).toBe(1)
    expect([deps.onCapReachedCalls, deps.armRetryTimerCalls]).toEqual([[], []])
    expect(isRestartPendingOrActive(P)).toBe(false)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_HELD)
    expect(deps.launchSessionCalls).toHaveLength(1)
    expect(deps.isSessionAliveCalls).toEqual([P])
  })

  test('held during the liveness probe: the work answers held with no reconnect, kill or launch, nothing armed, nothing recorded', async () => {
    recordFailure(P)
    const deps = heldDeps()
    deps.isSessionAlive = async (key) => {
      deps.isSessionAliveCalls.push(key)
      hold.set(key, CODEX_BOTS_VERSION)
      return LIVENESS_READING_UNKNOWN
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_HELD)

    expect(deps.isSessionAliveCalls).toEqual([P])
    expect([deps.reconnectSessionCalls, deps.killSessionCalls, deps.launchSessionCalls, deps.armRetryTimerCalls]).toEqual([[], [], [], []])
    expect(getFailureCount(P)).toBe(1)
  })

  test('a held query that throws counts as held (fail safe): no call, held, one line naming what it threw, redacted', async () => {
    recordFailure(P)
    const deps = heldDeps()
    deps.isHeld = (key) => {
      if (key === P) throw Object.assign(new Error(`held query broke (${sentinelInMessage('held')})`), { note: LEAK_SENTINEL })
      return false
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_HELD)
    expect(await runRestartRetry(Q, CWD[Q]!, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)

    expectNothingForP(deps)
    const lines = errLines.filter((line) => line.includes(`persona=${P}`) && line.includes(HELD_WORDS))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(`held query failed: Error message="held query broke (${REDACTED_SENTINEL_TAIL})"`)
  })

  test.each([
    ['with the held query present, answering false', (_deps: ReturnType<typeof makeDeps>) => {}],
    ['with a hand-built RestartDeps that has no held query', (deps: ReturnType<typeof makeDeps>) => { delete deps.isHeld }],
  ] as const)('%s: P restarts as before, its success recorded', async (_label, shape) => {
    recordFailure(P)
    const deps = heldDeps()
    shape(deps)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(getFailureCount(P)).toBe(0)
    expectHeldLines(0)
  })

  describe('on the recovery harness', () => {
    let h: RecoveryHarness | undefined

    afterEach(() => {
      if (h === undefined) return
      assertNoLeak(h.captured())
      h.cleanup()
      h = undefined
    })

    test('P held through a real reuse: the retry entry and a scheduled restart make no status, kill, send-keys, spawn, resume or delete for cscb_<key>, record nothing and arm nothing', async () => {
      h = makeRecoveryHarness()
      const [p] = h.keys as [string]
      const persona = h.config.personas.find((x) => x.key === p)!
      await holdThroughReuse(h, p)
      const before = personaCallCounts(h, p)

      expect(await runRestartRetry(p, persona.working_directory, () => false)).toBe(RESTART_OUTCOME_HELD)
      scheduleRestart(p, persona.working_directory)
      expect(isRestartPendingOrActive(p)).toBe(false)
      await h.settle()

      expect(personaCallCounts(h, p)).toEqual(before)
      expect([getFailureCount(p), h.controller.isArmed(p), h.capReached]).toEqual([0, false, []])
    })
  })
})

// ---------------------------------------------------------------------------
// the restart path makes no attempt while P's
// live-row sequence runs
//
// Over the file's deps, with the optional running query
// (`RestartDeps.isLiveRowSequenceRunning`) answering for P. Right after the
// first latched gate of the serialized work, a running sequence answers
// `RESTART_OUTCOME_SEQUENCE_WAITING` for a fired restart timer (a scheduled
// restart or a human-triggered restart request) and for the retry entry:
// nothing is probed, reconnected, killed or launched, nothing is recorded
// and nothing counts toward the cap. The retry entry's own in-flight check
// and a latched P answer first. Q restarts as before, and fixtures with no
// query, or one answering false, behave as before. Every line is
// leak-checked. The retry timer's reading of the outcome is
// tests/unavailable-retry.test.ts's.
// ---------------------------------------------------------------------------

describe('the restart path makes no attempt while P\'s live-row sequence runs', () => {
  const P = 'persona_p'
  const Q = 'persona_q'
  const CWD: Record<string, string> = { [P]: '/cwd/p', [Q]: '/cwd/q' }
  /** The restart work's one line for a persona whose sequence runs. */
  const sequenceSkipLine = (key: string, failure = ''): string =>
    `[slack] Skipping restart for persona=${key} — its live-row sequence runs${failure}; no agent-director call, nothing recorded (sequence-waiting)`
  /** The restart work's one line for a persona whose sequence is found running when the gate is asked again, at `where`. */
  const sequenceFurtherLine = (key: string, where: string): string =>
    `[slack] Restart for persona=${key} goes no further ${where} — its live-row sequence runs; nothing more is called for it, nothing recorded (sequence-waiting)`
  /**
   * Q's asks of the running query in one run over a dead row that launches: at the work's start, after its probe,
   * before its relaunch decision and before its launch (asked again wherever the latched gate is, and before the launch).
   */
  const Q_RUN_ASKS = [Q, Q, Q, Q]
  let errLines: string[]
  let origConsoleError: typeof console.error
  /** Each serialized work's outcome, in order. */
  let outcomes: Array<{ key: string; outcome: unknown }>
  /** Every ask of the running query, by key. */
  let asked: string[]

  beforeEach(() => {
    errLines = []
    outcomes = []
    asked = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
    assertNoLeak({ errLines })
  })

  /**
   * The file's deps over a dead row, every launch succeeding, the running
   * query answering `running(key)` (each ask recorded) and a serializer that
   * records each work's outcome.
   */
  function sequenceDeps(running: (key: string) => boolean): ReturnType<typeof makeDeps> {
    const deps = makeDeps()
    deps.isLiveRowSequenceRunning = (key) => {
      asked.push(key)
      return running(key)
    }
    deps.serialize = async <T>(key: string, operation: () => T | Promise<T>): Promise<T> => {
      const outcome = await operation()
      outcomes.push({ key, outcome })
      return outcome
    }
    return deps
  }

  /**
   * P made no agent-director call and recorded nothing: its one failure on
   * record kept (a success would reset it, a counted failure raise it; one
   * keeps P's backoff inside WAIT_MS), no cap notice, nothing armed.
   */
  function expectNothingForP(deps: ReturnType<typeof makeDeps>): void {
    expect(deps.isSessionAliveCalls.filter((key) => key === P)).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls.filter((key) => key === P)).toEqual([])
    expect(deps.launchSessionCalls.filter((call) => call.key === P)).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
    expect(errLines.filter((line) => line.includes(`persona=${P}`) && line.startsWith('[slack] Skipping restart'))).toEqual([sequenceSkipLine(P)])
  }

  test.each<[string, { humanTrigger: true } | undefined]>([
    ['a scheduled restart', undefined],
    ['a human-triggered restart request', { humanTrigger: true }],
  ])('%s for P whose timer fires while its sequence runs: the work answers sequence-waiting with no probe, reconnect, kill or launch, nothing recorded and nothing toward the cap; Q beside it restarts as before', async (_entry, opts) => {
    const clock = createFakeClock()
    _setRestartTimerClock(clock)
    recordFailure(P)
    const deps = sequenceDeps((key) => key === P)
    initRestart(deps)

    scheduleRestart(P, CWD[P]!, undefined, opts)
    scheduleRestart(Q, CWD[Q]!, undefined, opts)
    await clock.advance(FAST_DELAY_S * 1000)
    expect(outcomes).toEqual([{ key: Q, outcome: RESTART_OUTCOME_LAUNCHED }])
    await clock.advance(FAST_DELAY_S * 1000)

    // Q, with no failure on record, fires first.
    expect(outcomes).toEqual([{ key: Q, outcome: RESTART_OUTCOME_LAUNCHED }, { key: P, outcome: RESTART_OUTCOME_SEQUENCE_WAITING }])
    expectNothingForP(deps)
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((call) => call.key)).toEqual([Q])
    expect(asked).toEqual([...Q_RUN_ASKS, P])
    expect(clock.pendingCount()).toBe(0)
  })

  test.each<[string, boolean, RestartRetryOutcome]>([
    ['its in-flight predicate answering false: sequence-waiting', false, RESTART_OUTCOME_SEQUENCE_WAITING],
    ['its in-flight predicate answering true (a running sequence counts there too): that check answers first, in-flight', true, RESTART_OUTCOME_IN_FLIGHT],
  ])('the retry entry for P while its sequence runs, %s, with no agent-director call and nothing recorded', async (_label, inFlight, outcome) => {
    recordFailure(P)
    const deps = sequenceDeps((key) => key === P)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => inFlight)).toBe(outcome)
    expect(await runRestartRetry(Q, CWD[Q]!, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)

    expect(deps.isSessionAliveCalls).toEqual([Q])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((call) => call.key)).toEqual([Q])
    expect(getFailureCount(P)).toBe(1)
    expect([deps.onCapReachedCalls, deps.armRetryTimerCalls]).toEqual([[], []])
    // The in-flight check answers before the serialized work: the running query is not asked for P then.
    expect(asked).toEqual(inFlight ? Q_RUN_ASKS : [P, ...Q_RUN_ASKS])
  })

  test.each<[number, string, { probes: number; reconnects: number; kills: number }]>([
    [2, 'after its liveness probe', { probes: 1, reconnects: 0, kills: 0 }],
    [3, 'after its escalate-dead reconnect', { probes: 1, reconnects: 1, kills: 0 }],
    [4, 'after its re-probe', { probes: 2, reconnects: 1, kills: 0 }],
    [5, 'before its relaunch decision', { probes: 2, reconnects: 1, kills: 0 }],
    [6, 'before its launch', { probes: 2, reconnects: 1, kills: 0 }],
  ])('the running query first answering true at ask %i (%s): the work goes no further, answers sequence-waiting, records nothing and arms nothing', async (runningFrom, where, made) => {
    recordFailure(P)
    const deps = sequenceDeps((key) => key === P && asked.filter((k) => k === P).length >= runningFrom)
    const probes = [LIVENESS_READING_LIVE, LIVENESS_READING_DEAD_MISSING]
    deps.isSessionAlive = async (key) => {
      deps.isSessionAliveCalls.push(key)
      return probes[deps.isSessionAliveCalls.length - 1] ?? LIVENESS_READING_DEAD
    }
    deps.reconnectSession = async (key) => {
      deps.reconnectSessionCalls.push(key)
      return ESCALATE_DEAD_WORKING_GONE
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_SEQUENCE_WAITING)

    expect(asked).toEqual(Array(runningFrom).fill(P))
    expect({
      probes: deps.isSessionAliveCalls.length,
      reconnects: deps.reconnectSessionCalls.length,
      kills: deps.killSessionCalls.length,
    }).toEqual(made)
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect([deps.onCapReachedCalls, deps.armRetryTimerCalls]).toEqual([[], []])
    expect(errLines.filter((line) => line.includes('live-row sequence'))).toEqual([sequenceFurtherLine(P, where)])
  })

  // the restart's own launch reaches a collision
  // ladder replacement site over a live row, which starts P's sequence and
  // answers sequence-waiting (`launchSession`'s uncounted 'refused'): the work
  // answers sequence-waiting too, so a retry's re-armed line names the
  // sequence. Control: a refused launch with no sequence running stays the
  // refused outcome.
  test.each<[string, boolean, RestartRetryOutcome]>([
    ['its ladder starts P\'s sequence: sequence-waiting', true, RESTART_OUTCOME_SEQUENCE_WAITING],
    ['no sequence runs (control): refused', false, RESTART_OUTCOME_REFUSED],
  ])('a restart whose own launch answers refused while %s; nothing recorded, nothing armed', async (_label, startsSequence, outcome) => {
    recordFailure(P)
    let started = false
    const deps = sequenceDeps((key) => key === P && started)
    deps.launchSession = async (key, cwd, sessionId) => {
      deps.launchSessionCalls.push({ key, cwd, sessionId })
      started = startsSequence
      return 'refused'
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(outcome)

    // no kill for the dead reading; the gate before the kill decision is still asked.
    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls.map((call) => call.key)]).toEqual([[P], [], [P]])
    expect(asked).toEqual([P, P, P, P, P])
    expect(getFailureCount(P)).toBe(1)
    expect([deps.onCapReachedCalls, deps.armRetryTimerCalls]).toEqual([[], []])
    expect(errLines.filter((line) => line.includes('live-row sequence'))).toEqual(startsSequence ? [sequenceFurtherLine(P, 'after its launch')] : [])
  })

  test('a latched P whose sequence runs answers latched first: the running query is not asked', async () => {
    const latch = createConflictLatch({ log: (line) => { errLines.push(line) } })
    latch.setFromConflict(P, errTmuxSessionConflict('spawn', 'scan-leftover'), { refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: latchRowStateRead(LIVENESS_DEAD_ROW_ENDED) })
    const deps = sequenceDeps(() => true)
    deps.isLatched = (key) => latch.isLatched(key)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LATCHED)

    expect(asked).toEqual([])
    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls]).toEqual([[], [], []])
  })

  test('a running query that throws counts as running (fail safe): sequence-waiting, its one line naming what it threw, redacted', async () => {
    recordFailure(P)
    const deps = sequenceDeps((key) => {
      if (key === P) throw Object.assign(new Error(`running query broke (${sentinelInMessage('sequence')})`), { note: LEAK_SENTINEL })
      return false
    })
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_SEQUENCE_WAITING)

    const lines = errLines.filter((line) => line.startsWith(`[slack] Skipping restart for persona=${P} — its live-row sequence runs (the running query failed: `))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(`Error message="running query broke (${REDACTED_SENTINEL_TAIL})"`)
    expect(lines[0]).toEndWith(' — taken as running); no agent-director call, nothing recorded (sequence-waiting)')
    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls]).toEqual([[], [], []])
    expect(getFailureCount(P)).toBe(1)
  })

  test.each<[string, (deps: ReturnType<typeof makeDeps>) => void]>([
    ['a hand-built RestartDeps with no running query', (deps) => { delete deps.isLiveRowSequenceRunning }],
    ['the running query answering false', () => {}],
  ])('%s: P\'s retry runs as before — one probe, one launch (no kill for its dead reading), launched', async (_label, setQuery) => {
    const deps = sequenceDeps(() => false)
    setQuery(deps)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)

    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls.map((call) => call.key)]).toEqual([[P], [], [P]])
    expect(errLines.filter((line) => line.includes('live-row sequence'))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// the restart path's old-life gate
//
// Over the file's deps, with the optional old-life hook
// (`RestartDeps.isHeldForOldLife`; production binds the session manager's
// hold step, which records P as waiting, starts the hold's wait and arms P's
// timer) answering for P. After the sequence gate and the shutdown and
// not-up checks (a server shutting down or a P not up never reaches the
// hook), a held P answers
// `RESTART_OUTCOME_SEQUENCE_WAITING` for a fired restart timer (a scheduled
// restart, a human-triggered restart request: the lost-message trigger's
// restart is one) and for the retry entry: nothing is probed, reconnected,
// killed or launched, nothing is recorded and nothing counts toward the cap,
// and the hook is asked once. A persona already running whose directory
// becomes held during the run (the hook first answering true at a later ask)
// is not reconnected, killed or launched from there on. The sequence gate
// answers first. Q restarts as before, and fixtures with no hook, or one
// answering false, behave as before. Every line is leak-checked. What the
// hook itself does is tests/session-manager.test.ts's; the retry timer's
// reading of the outcome is tests/unavailable-retry.test.ts's.
// ---------------------------------------------------------------------------

describe('the restart path makes no attempt while an old life holds P\'s working directory', () => {
  const P = 'persona_p'
  const Q = 'persona_q'
  const CWD: Record<string, string> = { [P]: '/cwd/p', [Q]: '/cwd/q' }
  /**
   * Q's asks of the hook in one run over a dead row that launches: at the work's start, after its probe, before its
   * kill and before its launch (asked again wherever the sequence gate is, before the instance is touched).
   */
  const Q_RUN_ASKS = [Q, Q, Q, Q]
  let errLines: string[]
  let origConsoleError: typeof console.error
  /** Each serialized work's outcome, in order. */
  let outcomes: Array<{ key: string; outcome: unknown }>
  /** Every ask of the old-life hook, by key. */
  let asked: string[]

  beforeEach(() => {
    errLines = []
    outcomes = []
    asked = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
    assertNoLeak({ errLines })
  })

  /**
   * The file's deps over a dead row, every launch succeeding, the old-life
   * hook answering `held(key)` (each ask recorded) and a serializer that
   * records each work's outcome.
   */
  function heldDeps(held: (key: string) => boolean): ReturnType<typeof makeDeps> {
    const deps = makeDeps()
    deps.isHeldForOldLife = (key) => {
      asked.push(key)
      return held(key)
    }
    deps.serialize = async <T>(key: string, operation: () => T | Promise<T>): Promise<T> => {
      const outcome = await operation()
      outcomes.push({ key, outcome })
      return outcome
    }
    return deps
  }

  /** The old-life gate's lines among the captured lines. */
  const heldLines = (): string[] => errLines.filter((line) => line.includes(' held for an old life '))

  /**
   * P made no agent-director call and recorded nothing: its one failure on
   * record kept (a success would reset it, a counted failure raise it; one
   * keeps P's backoff inside WAIT_MS), no cap notice, nothing armed, and the
   * one skip line.
   */
  function expectNothingForP(deps: ReturnType<typeof makeDeps>): void {
    expect(deps.isSessionAliveCalls.filter((key) => key === P)).toEqual([])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(deps.killSessionCalls.filter((key) => key === P)).toEqual([])
    expect(deps.launchSessionCalls.filter((call) => call.key === P)).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect(deps.onCapReachedCalls).toEqual([])
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
    expect(heldLines()).toEqual([restartOldLifeHeldLine(P)])
  }

  test.each<[string, { humanTrigger: true } | undefined]>([
    ['a scheduled restart', undefined],
    ['a human-triggered restart request (the lost-message trigger\'s)', { humanTrigger: true }],
  ])('%s for a held P: the work answers sequence-waiting with no probe, reconnect, kill or launch, nothing recorded and nothing toward the cap, the hook asked once; Q beside it restarts as before', async (_entry, opts) => {
    const clock = createFakeClock()
    _setRestartTimerClock(clock)
    recordFailure(P)
    const deps = heldDeps((key) => key === P)
    initRestart(deps)

    scheduleRestart(P, CWD[P]!, undefined, opts)
    scheduleRestart(Q, CWD[Q]!, undefined, opts)
    await clock.advance(FAST_DELAY_S * 1000)
    expect(outcomes).toEqual([{ key: Q, outcome: RESTART_OUTCOME_LAUNCHED }])
    await clock.advance(FAST_DELAY_S * 1000)

    // Q, with no failure on record, fires first.
    expect(outcomes).toEqual([{ key: Q, outcome: RESTART_OUTCOME_LAUNCHED }, { key: P, outcome: RESTART_OUTCOME_SEQUENCE_WAITING }])
    expectNothingForP(deps)
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls.map((call) => call.key)).toEqual([Q])
    expect(asked).toEqual([...Q_RUN_ASKS, P])
    expect(clock.pendingCount()).toBe(0)
  })

  test('the retry entry for a held P: sequence-waiting, with no agent-director call, nothing recorded and the hook asked once', async () => {
    recordFailure(P)
    const deps = heldDeps((key) => key === P)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_SEQUENCE_WAITING)
    expect(await runRestartRetry(Q, CWD[Q]!, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)

    expectNothingForP(deps)
    expect(asked).toEqual([P, ...Q_RUN_ASKS])
  })

  test.each<[number, string, { probes: number; reconnects: number; kills: number }]>([
    [2, 'after its liveness probe', { probes: 1, reconnects: 0, kills: 0 }],
    [3, 'after its escalate-dead reconnect', { probes: 1, reconnects: 1, kills: 0 }],
    [4, 'before its relaunch decision', { probes: 2, reconnects: 1, kills: 0 }],
    [5, 'before its launch', { probes: 2, reconnects: 1, kills: 0 }],
  ])('the hook first answering held at ask %i (%s): the work goes no further, answers sequence-waiting, records nothing and arms nothing', async (heldFrom, where, made) => {
    recordFailure(P)
    const deps = heldDeps((key) => key === P && asked.filter((k) => k === P).length >= heldFrom)
    const probes = [LIVENESS_READING_LIVE, LIVENESS_READING_DEAD_MISSING]
    deps.isSessionAlive = async (key) => {
      deps.isSessionAliveCalls.push(key)
      return probes[deps.isSessionAliveCalls.length - 1] ?? LIVENESS_READING_DEAD
    }
    deps.reconnectSession = async (key) => {
      deps.reconnectSessionCalls.push(key)
      return ESCALATE_DEAD_WORKING_GONE
    }
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_SEQUENCE_WAITING)

    expect(asked).toEqual(Array(heldFrom).fill(P))
    expect({
      probes: deps.isSessionAliveCalls.length,
      reconnects: deps.reconnectSessionCalls.length,
      kills: deps.killSessionCalls.length,
    }).toEqual(made)
    expect(deps.launchSessionCalls).toEqual([])
    expect(getFailureCount(P)).toBe(1)
    expect([deps.onCapReachedCalls, deps.armRetryTimerCalls]).toEqual([[], []])
    expect(heldLines()).toEqual([restartOldLifeHeldLine(P, where)])
  })

  test('the sequence gate answers first: with P\'s sequence running and P held, the hook is not asked and the line is the sequence\'s', async () => {
    recordFailure(P)
    const deps = heldDeps(() => true)
    deps.isLiveRowSequenceRunning = (key) => key === P
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_SEQUENCE_WAITING)

    expect(asked).toEqual([])
    expect(heldLines()).toEqual([])
    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls]).toEqual([[], [], []])
  })

  test('a latched P answers latched first: the hook is not asked', async () => {
    const latch = createConflictLatch({ log: (line) => { errLines.push(line) } })
    latch.setFromConflict(P, errTmuxSessionConflict('spawn', 'scan-leftover'), { refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: latchRowStateRead(LIVENESS_DEAD_ROW_ENDED) })
    const deps = heldDeps(() => true)
    deps.isLatched = (key) => latch.isLatched(key)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LATCHED)

    expect(asked).toEqual([])
    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls]).toEqual([[], [], []])
  })

  // the hook is asked only after the shutdown and
  // not-up checks, so a server shutting down or a persona not up never
  // reaches it (its hold step would arm a timer that must stay stopped).
  test.each<[string, (deps: ReturnType<typeof makeDeps>) => void, RestartRetryOutcome]>([
    ['the server shutting down', (deps) => { deps.isShuttingDown = () => true }, RESTART_OUTCOME_SHUTTING_DOWN],
    ['P not up', (deps) => { deps.canRestart = (key) => key !== P }, RESTART_OUTCOME_NOT_UP],
  ])('%s with P held: the hook is not asked and the work answers its own outcome, with no old-life line and no call', async (_label, arrange, outcome) => {
    recordFailure(P)
    const deps = heldDeps(() => true)
    arrange(deps)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(outcome)

    expect(asked).toEqual([])
    expect(heldLines()).toEqual([])
    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls, deps.armRetryTimerCalls]).toEqual([[], [], [], []])
    expect(getFailureCount(P)).toBe(1)
  })

  test('a hook that throws counts as held (fail safe): sequence-waiting, its one line naming what it threw, redacted', async () => {
    recordFailure(P)
    const thrown = Object.assign(new Error(`hold step broke (${sentinelInMessage('hold')})`), { note: LEAK_SENTINEL })
    const deps = heldDeps((key) => {
      if (key === P) throw thrown
      return false
    })
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_SEQUENCE_WAITING)

    const lines = heldLines()
    expect(lines).toEqual([restartOldLifeHeldLine(P, undefined, describeThrownValue(thrown))])
    expect(lines[0]).toContain(`Error message="hold step broke (${REDACTED_SENTINEL_TAIL})"`)
    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls]).toEqual([[], [], []])
    expect(getFailureCount(P)).toBe(1)
  })

  test.each<[string, (deps: ReturnType<typeof makeDeps>) => void]>([
    ['a hand-built RestartDeps with no old-life hook', (deps) => { delete deps.isHeldForOldLife }],
    ['the hook answering false', () => {}],
    ['the hook answering a value that is not exactly true', (deps) => { deps.isHeldForOldLife = () => 'held' as unknown as boolean }],
  ])('%s: P\'s retry runs as before — one probe, one launch (no kill for its dead reading), launched', async (_label, setHook) => {
    const deps = heldDeps(() => false)
    setHook(deps)
    initRestart(deps)

    expect(await runRestartRetry(P, CWD[P]!, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)

    expect([deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls.map((call) => call.key)]).toEqual([[P], [], [P]])
    expect(heldLines()).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// a restart run whose own liveness read
// latches P
//
// The real liveness adapter applies the own-row `status` step with the
// configured-persona query the recovery harness installs (as `main()` does),
// so P's own read latches P and reads `unknown` when it answers UNUSABLE NAME
// (the case "unusable recorded name", the state unreadable) or reads P's own
// row `pending` with no launch start (absent, `null` or one that does not
// parse: "launch start not recorded", refused operation "none", the state
// `pending`). The restart work asks the latch again right after each probe:
// after the first probe, and (UNUSABLE NAME) after re-probe that
// follows an escalate-dead reconnect (a `working` row whose one `read-pane`
// answers GONE, swept once). Either way the run answers
// `RESTART_OUTCOME_LATCHED` with no `pending` deferral, no further reconnect,
// no kill, spawn, `resume` or send-keys, no tmux-touching call after that
// read-pane, no arm hook and nothing recorded (P's one failure on record
// stays one: a success would reset it, a counted failure raise it), for a
// scheduled restart, a human-triggered restart request and retry entry
// alike. The latch's holds and its one or post run as
// `main()` binds them. Control: P's pending row with a launch start latches
// no one and is handed to the `pending` deferral as left it. Q beside P,
// whose row reads `ended`, is relaunched as before, with no kill. One fault row
// and one no-launch-start form per entry: every fault and form is covered at
// the adapters, in tests/server.test.ts. The scheduled entries wait out their
// short restart timers with `Bun.sleep(WAIT_MS)`.
// ---------------------------------------------------------------------------

/** The restart work's line for a latched persona. */
const latchedSkipLine = (key: string): string =>
  `[slack] Skipping restart for persona=${key} — the persona is latched; no agent-director call, nothing recorded`

/** How each entry runs persona `key`'s restart work, waiting for it as the file does. */
type RestartEntry = (key: string, cwd: string) => Promise<void>
const RESTART_ENTRIES: ReadonlyArray<readonly [string, RestartEntry]> = [
  ['a scheduled restart', async (key, cwd) => {
    scheduleRestart(key, cwd)
    await Bun.sleep(WAIT_MS)
  }],
  ['a human-triggered restart request', async (key, cwd) => {
    scheduleRestart(key, cwd, undefined, { humanTrigger: true })
    await Bun.sleep(WAIT_MS)
  }],
  ["E8's retry entry (runRestartRetry)", async (key, cwd) => {
    await runRestartRetry(key, cwd, isLaunchInFlight)
  }],
]

/** P's `status` answer for its `read`-th own-row read (from 0). */
type OwnStatusAnswer = (read: number) => ReturnType<typeof cannedStatusResult> | Error

/**
 * A recovery harness whose restart deps record each `pending` deferral, each
 * arm-hook call and each run's outcome. P's `status` answers `ownStatus` for
 * each of its reads; Q's (every other persona's) reads `ended` until its
 * relaunch's spawn, then `waiting`. P has one failure on record.
 */
function ownReadLatchHarness(ownStatus: OwnStatusAnswer) {
  const deferred: string[] = []
  const armHook: string[] = []
  const outcomes: Array<{ key: string; outcome: unknown }> = []
  const h = makeRecoveryHarness({
    alertThresholdMs: false,
    restartDeps: {
      getRestartDelay: () => FAST_DELAY_S,
      deferPendingRow: (key) => { deferred.push(key) },
      armRetryTimer: (key) => { armHook.push(key) },
      serialize: async <T>(key: string, operation: () => T | Promise<T>): Promise<T> => {
        const outcome = await operation()
        outcomes.push({ key, outcome })
        return outcome
      },
    },
  })
  const [p, q] = [h.keys[0]!, h.keys[1]!]
  const cwdOf = (key: string): string => h.config.personas.find((persona) => persona.key === key)!.working_directory
  const othersRow = rowReadsUntilSpawn(h, 'ended')
  let ownReads = 0
  h.script({
    statusFn: (params) => params.instance_id === personaInstanceId(p) ? ownStatus(ownReads++) : othersRow(params),
  })
  recordFailure(p)
  return { h, p, q, cwdOf, deferred, armHook, outcomes }
}

describe('a restart run whose own liveness read latches P stops there', () => {
  /** The first `status` row of the unusable-name table. */
  const UNUSABLE_NAME_ROW = UNUSABLE_NAME_CASE_ROWS.find((row) => row.site === 'status')!

  let harness: RecoveryHarness | undefined

  afterEach(() => {
    cancelAllRestartTimers()
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
    expect(h.clock.pendingCount()).toBe(0)
  })

  /** What a latching case expects of P: its stub calls by verb, its latch record and its one notice. */
  interface LatchExpectation {
    readonly calls: Record<string, number>
    readonly record: (key: string) => ConflictLatchRecord
    readonly notice: (key: string) => string
  }

  /** Run P's restart work through `run`, expect it latched as `expected` says, then Q's, relaunched as before. */
  async function expectLatchedThenOtherRelaunched(
    rig: ReturnType<typeof ownReadLatchHarness>,
    run: RestartEntry,
    expected: LatchExpectation,
  ): Promise<void> {
    const { h, p, q, cwdOf, deferred, armHook, outcomes } = rig

    await run(p, cwdOf(p))

    // The sweep's findMissing names no instance; every other call is P's own.
    const { findMissingCalls: _sweeps, ...ownCalls } = expected.calls
    // The only tmux-touching call is the read-pane whose GONE escalated, made
    // before P latched; none follows the latch.
    const tmuxBeforeLatch = expected.calls.sendKeysCalls === undefined ? [] : [['send-keys', personaInstanceId(p)]]

    expect(outcomes).toEqual([{ key: p, outcome: RESTART_OUTCOME_LATCHED }])
    expect(callCounts(h)).toEqual(expected.calls)
    expect(personaCallCounts(h, p)).toEqual(ownCalls)
    expect(tmuxTouchingCallsIn(h.stub.calls).map((c) => [c.verb, (c.params as { instance_id?: string }).instance_id])).toEqual(tmuxBeforeLatch)
    expect(h.latch.record(p)).toEqual(expected.record(p))
    expect(h.latchEvents.filter((event) => event.step === 'set').map((event) => event.key)).toEqual([p])
    expect(h.episodeNotices).toEqual([{ key: p, text: expected.notice(p) }])
    expect(deferred).toEqual([])
    expect(armHook).toEqual([])
    expect(h.controller.armedKeys()).toEqual([])
    expect(h.triggers).toEqual([])
    expect(getFailureCount(p)).toBe(1)
    expect(h.capReached).toEqual([])
    expect(h.notices).toEqual([])
    expect(h.errors.filter((line) => line === latchedSkipLine(p))).toHaveLength(1)
    expect(h.errors.filter((line) => line.startsWith(`[slack] Deferring persona=${p}`))).toEqual([])
    expect(h.errors.filter((line) => line.startsWith(`[slack] Relaunching session for persona=${p}`))).toEqual([])

    // Q, not latched, is relaunched through the same entry, with no kill for its row read `ended`.
    await run(q, cwdOf(q))
    await h.settle()

    expect(outcomes).toEqual([{ key: p, outcome: RESTART_OUTCOME_LATCHED }, { key: q, outcome: RESTART_OUTCOME_LAUNCHED }])
    expect(h.latch.isLatched(q)).toBe(false)
    expect(h.stub.calls.killCalls).toEqual([])
    expect(h.stub.spawnedIds()).toEqual([personaInstanceId(q)])
    expect(personaCallCounts(h, p)).toEqual(ownCalls)
    expect(getFailureCount(q)).toBe(0)
    expect(h.episodeNotices).toHaveLength(1)
    expect(deferred).toEqual([])
    expect(armHook).toEqual([])
  }

  /**
   * Where P's own `status` answers UNUSABLE NAME: `liveReads` is how many of
   * P's reads answer a live `working` row before it, and `paneGone` whether
   * the reconnect adapter's one `read-pane` of P's row answers GONE (so it
   * sweeps once and escalates); `calls` is every stub call the run makes for
   * P, by verb.
   */
  const PROBES: Array<[string, { liveReads: number; refusedSend: boolean; calls: Record<string, number> }]> = [
    ['the first probe', { liveReads: 0, refusedSend: false, calls: { statusCalls: 1 } }],
    // The probe reads working (live, P not connected), the reconnect adapter
    // reads working too; its read-pane answers GONE and it sweeps once.
    ["re-probe after an escalate-dead reconnect", { liveReads: 2, refusedSend: true, calls: { getCalls: 4, statusCalls: 3, sendKeysCalls: 1, findMissingCalls: 1 } }],
  ]

  test.each(RESTART_ENTRIES.flatMap(([entry, run]) => PROBES.map(([probe, opts]) => [entry, probe, run, opts] as const)))(
    '%s, P\'s status answering UNUSABLE NAME at %s: P latches once with one post; the run answers latched with no deferral, kill, spawn, resume or send-keys, no arm hook, nothing counted; Q beside it restarts as before',
    async (_entry, _probe, run, opts) => {
      const err = UNUSABLE_NAME_ROW.build()
      const rig = ownReadLatchHarness((read) => read < opts.liveReads ? cannedStatusResult({ state: 'working' }) : err)
      harness = rig.h
      // P's read-pane is the run's first: GONE, once; Q's launch reads the stub's default pane.
      if (opts.refusedSend) rig.h.script({ sendKeysQueue: [cannedErr(errTmuxSendKeys())] })

      await expectLatchedThenOtherRelaunched(rig, run, {
        calls: opts.calls,
        record: UNUSABLE_NAME_ROW.record,
        notice: UNUSABLE_NAME_ROW.notice,
      })
    },
  )

  // One no-launch-start form per entry, rotated so each form runs once.
  test.each(RESTART_ENTRIES.map(([entry, run], i) => [entry, NO_LAUNCH_START_FORM_NAMES[i % NO_LAUNCH_START_FORM_NAMES.length]!, run] as const))(
    '%s, P\'s own row pending with its launch start %s: P latches once with state pending and one post; the run answers latched with no deferral, kill, spawn, resume or send-keys, no arm hook, nothing counted; Q beside it restarts as before',
    async (_entry, form, run) => {
      const rig = ownReadLatchHarness(() =>
        cannedStatusResult({ state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: NO_LAUNCH_START_FORMS[form] }))
      harness = rig.h

      await expectLatchedThenOtherRelaunched(rig, run, {
        calls: { statusCalls: 2 },
        record: launchStartRecord,
        notice: launchStartNotRecordedNoticeText,
      })
    },
  )

  test.each(RESTART_ENTRIES)(
    'control, %s, P\'s own row pending with a launch start: no latch, no post; the row is handed to the pending deferral as E9 left it, with no kill, spawn, resume or send-keys, nothing counted',
    async (_entry, run) => {
      const rig = ownReadLatchHarness(() =>
        cannedStatusResult({ state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: SAMPLE_LAUNCH_START_FRACTIONAL }))
      const { h, p, cwdOf, deferred, armHook, outcomes } = rig
      harness = h

      await run(p, cwdOf(p))

      expect(outcomes).toEqual([{ key: p, outcome: RESTART_OUTCOME_PENDING_DEFERRED }])
      expect(deferred).toEqual([p])
      expect(callCounts(h)).toEqual({ statusCalls: 1, getCalls: 1 })
      expect(h.latch.isLatched(p)).toBe(false)
      expect(h.latchEvents).toEqual([])
      expect(h.episodeNotices).toEqual([])
      expect(armHook).toEqual([])
      expect(getFailureCount(p)).toBe(1)
      expect(h.errors.filter((line) => line === latchedSkipLine(p))).toEqual([])
    },
  )
})

// ---------------------------------------------------------------------------
// the kill-failure alert at the restart
// path's kill
//
// The restart path kills only after a `dead` reading, so its kill is one try
// of the bounded retry ( reconcile note): an

// ---------------------------------------------------------------------------
// the latch re-check's own run of the restart path's
// decision (`runRestartWorkInTurn`)
//
// makes "one run of the restart path's decision for P" with P still
// latched (here a bring-up refused with conflicting labels on a row read
// `ended`)"beyond the re-check" lets only that run past the
// latch. The re-check makes the run from inside the operation that holds P's
// serializer turn, with its permit, and revokes the permit at the run's first
// refusal (any set of P's latch). Over the file's deps with a real latch:
// with the permit holding, every latched gate of the work (at its start,
// after the liveness probe, after an escalate-dead reconnect, after the
// re-probe and before the kill) lets the run through, and it makes its
// decision once, with the work's usual accounting; with a permit that does
// not hold or throws it answers latched with no call. Revoked mid-run, the
// next gate stops it and nothing more is called. The permit is P's alone and
// lives only inside the run: no later scheduled, lost-message or retried run
// for P, and no run for Q made inside P's, gets past the latch. Inside the
// run, while P is latched, an `unknown` reading arms nothing (no
// information); once P's latch is gone it arms as before. On a real persona
// serializer the run settles inside P's turn with no submission of its own,
// and a retry for P submitted meanwhile waits for the turn, then meets the
// latch. Through the real reconnect adapter, its latched gate passes on the
// permit and meets the latch once the permit is revoked. Which latch's
// re-check makes this run, and the clear after a run with no refusal, are
// tests/conflict-latch.test.ts's and tests/session-manager.test.ts's. Every
// line is leak-checked.
// ---------------------------------------------------------------------------

describe('the latch re-check\'s own run of the restart path\'s decision (runRestartWorkInTurn)', () => {
  const P = 'persona_p'
  const Q = 'persona_q'
  const CWD: Record<string, string> = { [P]: '/cwd/p', [Q]: '/cwd/q' }
  /** A permit that holds throughout. */
  const HOLDING: LatchRecheckPermit = { holds: () => true }
  /** The restart work's line for a launch that answered skipped for a latched persona. */
  const endedLatchedLine = (key: string): string =>
    `[slack] Session relaunch for persona=${key} ended latched — not counted; nothing more is done for it`
  let errLines: string[]
  let origConsoleError: typeof console.error
  let latch: ConflictLatch

  beforeEach(() => {
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
    latch = createConflictLatch({ log: (line) => { errLines.push(line) } })
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
    assertNoLeak({ errLines })
  })

  /** Latch `key` as a refused bring-up whose CONFLICT names conflicting labels, its row read `ended`: a latch whose re-check runs the restart path's decision. */
  function latchPersona(key: string): void {
    latch.setFromConflict(key, errTmuxSessionConflict('spawn', 'conflicting-labels'), { refusedOperation: REFUSED_OPERATION_BRING_UP, rowState: latchRowStateRead('ended') })
  }

  /** Relatch `key` with another case: a refusal met during the run. */
  function relatch(key: string): void {
    latch.setFromConflict(key, errTmuxSessionConflict('spawn', 'scan-leftover'), { refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: latchRowStateRead('ended') })
  }

  /** A permit revoked, as the re-check revokes it, at the first set of `key`'s latch after it is made. */
  function permitUntilRefused(key: string): { permit: LatchRecheckPermit; refused: () => boolean } {
    let refused = false
    latch.addSetObserver((event) => {
      if (event.key === key) refused = true
    })
    return { permit: { holds: () => !refused }, refused: () => refused }
  }

  /** The file's deps with the latched query over the case's latch. */
  function latchedDeps(opts: DepsOpts = {}): ReturnType<typeof makeDeps> {
    const deps = makeDeps(opts)
    deps.isLatched = (key) => latch.isLatched(key)
    return deps
  }

  type RunCalls = { probes: string[]; reconnects: string[]; kills: string[]; launches: string[] }
  const NO_CALLS: RunCalls = { probes: [], reconnects: [], kills: [], launches: [] }
  /** The probe, reconnect, kill and launch calls the deps saw, by key. */
  const runCalls = (deps: ReturnType<typeof makeDeps>): RunCalls => ({
    probes: deps.isSessionAliveCalls,
    reconnects: deps.reconnectSessionCalls,
    kills: deps.killSessionCalls,
    launches: deps.launchSessionCalls.map((c) => c.key),
  })
  /** Every line saying the restart work stopped for a latched persona. */
  const latchedStops = (): string[] => errLines.filter((l) => l.startsWith('[slack] Skipping restart for persona=') || l.includes(' ended latched '))

  /** The liveness probe answers `readings` in turn, calling `onProbe(n)` before the n-th (from 0). */
  function probing(deps: ReturnType<typeof makeDeps>, readings: LivenessReading[], onProbe: (n: number) => void = () => {}): void {
    let n = 0
    deps.isSessionAlive = async (key) => {
      deps.isSessionAliveCalls.push(key)
      onProbe(n)
      return readings[n++]!
    }
  }

  /** The reconnect answers `answer`, calling `onReconnect` first. */
  function reconnecting(deps: ReturnType<typeof makeDeps>, answer: ReconnectSessionResult, onReconnect: () => void = () => {}): void {
    deps.reconnectSession = async (key) => {
      deps.reconnectSessionCalls.push(key)
      onReconnect()
      return answer
    }
  }

  // P has one failure on record: a success resets it, a counted failure raises it.
  const DECISIONS: Array<[string, DepsOpts, (deps: ReturnType<typeof makeDeps>) => void, RestartRetryOutcome, RunCalls, number]> = [
    ['dead: the launch', {}, () => {}, RESTART_OUTCOME_LAUNCHED, { ...NO_CALLS, probes: [P], launches: [P] }, 0],
        ['dead, the launch failing: one failure counted', { launchSessionResult: false }, () => {}, RESTART_OUTCOME_COUNTED_FAILURE, { ...NO_CALLS, probes: [P], launches: [P] }, 2],
    ['live, P connected: nothing more', { isSessionAliveResult: LIVENESS_READING_LIVE, isSessionConnectedResult: true }, () => {}, RESTART_OUTCOME_ALREADY_CONNECTED, { ...NO_CALLS, probes: [P] }, 1],
    ['live, P disconnected: the reconnect', { isSessionAliveResult: LIVENESS_READING_LIVE }, (deps) => reconnecting(deps, 'success'), RESTART_OUTCOME_RECONNECTED, { ...NO_CALLS, probes: [P], reconnects: [P] }, 0],
    [
      'live, then escalate-dead and an authoritative missing row: the reconnect, re-probe and launch',
      {},
      (deps) => {
        probing(deps, [LIVENESS_READING_LIVE, LIVENESS_READING_DEAD_MISSING])
        reconnecting(deps, ESCALATE_DEAD_WORKING_GONE)
      },
      RESTART_OUTCOME_LAUNCHED,
      { probes: [P, P], reconnects: [P], kills: [], launches: [P] },
      0,
    ],
  ]

  test.each(DECISIONS)('with a permit that holds, the run for latched P whose probe reads %s: every latched gate lets it through and it makes its decision once, with the work\'s accounting, no arm and no skip line; the run itself leaves P latched', async (_label, opts, setUp, outcome, calls, failures) => {
    recordFailure(P)
    latchPersona(P)
    const deps = latchedDeps(opts)
    setUp(deps)
    initRestart(deps)

    expect(await runRestartWorkInTurn(P, CWD[P]!, HOLDING)).toBe(outcome)

    expect(runCalls(deps)).toEqual(calls)
    expect(deps.launchSessionCalls.map((c) => c.cwd)).toEqual(calls.launches.map(() => CWD[P]!))
    expect(getFailureCount(P)).toBe(failures)
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(deps.onCapReachedCalls).toEqual([])
    expect(latchedStops()).toEqual([])
    expect(latch.isLatched(P)).toBe(true)
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  test.each<[string, LatchRecheckPermit]>([
    ['a permit that does not hold', { holds: () => false }],
    ['a permit whose query throws', { holds: () => { throw new Error('permit query broke') } }],
  ])('with %s, the run for latched P answers latched at its first gate: no probe, reconnect, kill or launch, nothing counted or armed, one skip line', async (_label, permit) => {
    recordFailure(P)
    latchPersona(P)
    const deps = latchedDeps()
    initRestart(deps)

    expect(await runRestartWorkInTurn(P, CWD[P]!, permit)).toBe(RESTART_OUTCOME_LATCHED)

    expect(runCalls(deps)).toEqual(NO_CALLS)
    expect(getFailureCount(P)).toBe(1)
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(latchedStops()).toEqual([latchedSkipLine(P)])
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  // The refusal is P relatched with another case while the call awaits; the
  // re-check's permit is revoked by it, so the next latched gate stops the run.
  const REFUSALS: Array<[string, (deps: ReturnType<typeof makeDeps>, refuse: () => void) => void, RunCalls, string]> = [
    ['its liveness probe (reading dead)', (deps, refuse) => probing(deps, [LIVENESS_READING_DEAD], refuse), { ...NO_CALLS, probes: [P] }, latchedSkipLine(P)],
    [
      'its escalate-dead reconnect',
      (deps, refuse) => {
        probing(deps, [LIVENESS_READING_LIVE, LIVENESS_READING_DEAD])
        reconnecting(deps, ESCALATE_DEAD_WORKING_GONE, refuse)
      },
      { ...NO_CALLS, probes: [P], reconnects: [P] },
      latchedSkipLine(P),
    ],
    [
      'its re-probe (reading ErrSystemInstallDisappeared)',
      (deps, refuse) => {
        probing(deps, [LIVENESS_READING_LIVE, LIVENESS_READING_DEAD_INSTALL_GONE], (n) => { if (n === 1) refuse() })
        reconnecting(deps, ESCALATE_DEAD_WORKING_GONE)
      },
      { ...NO_CALLS, probes: [P, P], reconnects: [P] },
      latchedSkipLine(P),
    ],
    [
      'its launch (answered skipped)',
      (deps, refuse) => {
        deps.launchSession = async (key, cwd, sessionId) => {
          deps.launchSessionCalls.push({ key, cwd, sessionId })
          refuse()
          return 'skipped'
        }
      },
      { ...NO_CALLS, probes: [P], launches: [P] },
      endedLatchedLine(P),
    ],
  ]

  test.each(REFUSALS)('a permitted run for latched P that meets a refusal at %s stops at the next latched gate: latched, nothing more called, nothing counted or armed, one line saying so', async (_at, setUp, calls, line) => {
    recordFailure(P)
    latchPersona(P)
    const { permit, refused } = permitUntilRefused(P)
    const deps = latchedDeps()
    setUp(deps, () => relatch(P))
    initRestart(deps)

    expect(await runRestartWorkInTurn(P, CWD[P]!, permit)).toBe(RESTART_OUTCOME_LATCHED)

    expect(refused()).toBe(true)
    expect(runCalls(deps)).toEqual(calls)
    expect(getFailureCount(P)).toBe(1)
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(deps.onCapReachedCalls).toEqual([])
    expect(latchedStops()).toEqual([line])
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  // Under the permit the work's latched checks after a launch or a kill count
  // only a latch that revoked it (`readLatchedForCall`): a call declined or
  // failed for another reason, while P is still latched with the permit
  // holding, gets the answer it gets for any persona.
  test('a permitted run for latched P whose launch answers skipped with the permit still holding (declined by its own gate, no refusal): launch-skipped, never latched; nothing counted or armed, no latched line', async () => {
    recordFailure(P)
    latchPersona(P)
    const deps = latchedDeps({ launchSessionResult: 'skipped' })
    initRestart(deps)

    expect(await runRestartWorkInTurn(P, CWD[P]!, HOLDING)).toBe(RESTART_OUTCOME_LAUNCH_SKIPPED)

    expect(latch.isLatched(P)).toBe(true)
    expect(runCalls(deps)).toEqual({ ...NO_CALLS, probes: [P], launches: [P] })
    expect(getFailureCount(P)).toBe(1)
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(deps.onCapReachedCalls).toEqual([])
    expect(latchedStops()).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  test('a permitted run for latched P whose launch revokes the permit (an answer with no information) and answers skipped: latched, not counted, one ended-latched line', async () => {
    recordFailure(P)
    latchPersona(P)
    let revoked = false
    const permit: LatchRecheckPermit = { holds: () => !revoked }
    const deps = latchedDeps({
      launchSession: async () => {
        revoked = true
        return 'skipped'
      },
    })
    initRestart(deps)

    expect(await runRestartWorkInTurn(P, CWD[P]!, permit)).toBe(RESTART_OUTCOME_LATCHED)

    expect(runCalls(deps)).toEqual({ ...NO_CALLS, probes: [P], launches: [P] })
    expect(getFailureCount(P)).toBe(1)
    expect(deps.armRetryTimerCalls).toEqual([])
    expect(latchedStops()).toEqual([endedLatchedLine(P)])
  })


  test.each<[string, boolean, string[]]>([
    ['P still latched: the answer gives no information, so the arm hook is not called', false, []],
    ['P\'s latch forgotten during the probe: the arm hook is called as before', true, [P]],
  ])('a permitted run whose liveness probe reads unknown, %s; nothing else is called or counted', async (_label, forgets, armed) => {
    recordFailure(P)
    latchPersona(P)
    const deps = latchedDeps()
    probing(deps, [LIVENESS_READING_UNKNOWN], () => { if (forgets) latch.forget(P) })
    initRestart(deps)

    expect(await runRestartWorkInTurn(P, CWD[P]!, HOLDING)).toBe(RESTART_OUTCOME_LIVENESS_UNKNOWN)

    expect(deps.armRetryTimerCalls).toEqual(armed)
    expect(runCalls(deps)).toEqual({ ...NO_CALLS, probes: [P] })
    expect(getFailureCount(P)).toBe(1)
    expect(errLines.filter((l) => l.startsWith(`[slack] Liveness unknown for persona=${P}`))).toHaveLength(1)
    expect(latchedStops()).toEqual([])
  })

  test.each(RESTART_ENTRIES)('the permit carries to no later run: after a permitted run that launched P and left it latched, %s for P makes no call and logs one line saying P is latched', async (_entry, run) => {
    latchPersona(P)
    const deps = latchedDeps()
    initRestart(deps)
    expect(await runRestartWorkInTurn(P, CWD[P]!, HOLDING)).toBe(RESTART_OUTCOME_LAUNCHED)
    const from = errLines.length

    await run(P, CWD[P]!)

    expect(holdsLatchRecheckPermit(P)).toBe(false)
    expect(runCalls(deps)).toEqual({ ...NO_CALLS, probes: [P], launches: [P] })
    const lines = errLines.slice(from).filter((l) => l.includes(`persona=${P}`))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(' — the persona is latched; ')
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  test('the permit is P\'s alone and lives only inside the run: inside it the scope is the caller\'s with the permit added, a retry for latched Q made there answers latched with no call for Q, and after it the caller\'s scope holds no permit', async () => {
    latchPersona(P)
    latchPersona(Q)
    const inside: unknown[] = []
    const deps = latchedDeps({
      launchSession: async () => {
        inside.push({
          scope: latchRecheckScopeOf(P),
          permitForP: holdsLatchRecheckPermit(P),
          permitForQ: holdsLatchRecheckPermit(Q),
          retryForQ: await runRestartRetry(Q, CWD[Q]!, () => false),
        })
        return true
      },
    })
    initRestart(deps)
    // The round's own scope, with a field of its own the run must keep.
    const round: LatchRecheckScope & { readonly roundField: string } = { key: P, isLatched: (key) => latch.isLatched(key), roundField: 'the round\'s' }

    const after = await runInLatchRecheck(round, async () => ({
      outcome: await runRestartWorkInTurn(P, CWD[P]!, HOLDING),
      scope: latchRecheckScopeOf(P),
      permitForP: holdsLatchRecheckPermit(P),
    }))

    expect(inside).toEqual([{ scope: { ...round, permit: HOLDING }, permitForP: true, permitForQ: false, retryForQ: RESTART_OUTCOME_LATCHED }])
    expect(after).toEqual({ outcome: RESTART_OUTCOME_LAUNCHED, scope: round, permitForP: false })
    expect(runCalls(deps)).toEqual({ ...NO_CALLS, probes: [P], launches: [P] })
    expect(latchedStops()).toEqual([latchedSkipLine(Q)])
  })

  test('on the persona serializer, from inside the operation holding P\'s turn: the run settles with no submission of its own (no deadlock), while a retry for P submitted meanwhile waits for the turn and then meets the latch with no call', async () => {
    latchPersona(P)
    const serializer = createPersonaSerializer()
    const submitted: string[] = []
    const launchReached = Promise.withResolvers<void>()
    const launchRelease = Promise.withResolvers<void>()
    const deps = latchedDeps({
      launchSession: async () => {
        launchReached.resolve()
        await launchRelease.promise
        return true
      },
    })
    deps.serialize = <T>(key: string, operation: () => T | Promise<T>): Promise<T> => {
      submitted.push(key)
      return serializer.run(key, operation)
    }
    initRestart(deps)

    // The re-check's round holds P's turn, as the re-check timer submits it.
    const round = serializer.run(P, () => runRestartWorkInTurn(P, CWD[P]!, HOLDING))
    await launchReached.promise
    expect(isRestartPendingOrActive(P)).toBe(true)
    const retry = runRestartRetry(P, CWD[P]!, () => false)
    for (let i = 0; i < 20; i++) await Promise.resolve()

    // The retry is queued behind the turn: none of its work has run.
    expect(submitted).toEqual([P])
    expect(runCalls(deps)).toEqual({ ...NO_CALLS, probes: [P], launches: [P] })
    expect(latchedStops()).toEqual([])

    launchRelease.resolve()
    expect(await round).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(await retry).toBe(RESTART_OUTCOME_LATCHED)

    // The only submission was the retry's; it met the latch with no call.
    expect(submitted).toEqual([P])
    expect(runCalls(deps)).toEqual({ ...NO_CALLS, probes: [P], launches: [P] })
    expect(latchedStops()).toEqual([latchedSkipLine(P)])
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  test('before initRestart it answers not-initialised with one line and marks nothing active', async () => {
    expect(await runRestartWorkInTurn(P, CWD[P]!, HOLDING)).toBe(RESTART_OUTCOME_NOT_INITIALISED)

    expect(errLines).toEqual([`[slack] runRestartWorkInTurn: deps not initialized — skipping the re-check's run for persona=${P}`])
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  describe('through the real reconnect adapter over the stub', () => {
    let dir: string
    let statusCalls: StatusParams[]
    let readPaneCalls: ReadPaneParams[]
    let sendKeysCalls: SendKeysParams[]
    /** Called at each `status` read, before it answers `waiting`. */
    let onStatus: () => void

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'restart-permitted-reconnect-'))
      statusCalls = []
      readPaneCalls = []
      sendKeysCalls = []
      onStatus = () => {}
      const stub = makeStubClient({
        statusFn: () => {
          onStatus()
          return cannedStatusResult({ state: 'waiting' })
        },
        statusCalls,
        readPaneCalls,
        sendKeysCalls,
      })
      _resetOutageState()
      initOutageState({ notify: () => {}, getClient: () => stub as unknown as Client })
      setClientForTests(stub as unknown as Client)
      _resetFindMissingMemo()
    })

    afterEach(() => {
      resetClientForTests()
      _resetOutageState()
      _resetFindMissingMemo()
      rmSync(dir, { recursive: true, force: true })
    })

    test.each<[string, boolean, RestartRetryOutcome]>([
      ['with the permit holding, its latched gate lets the run through: /mcp reconnect is typed into P\'s session and the run answers reconnected', false, RESTART_OUTCOME_RECONNECTED],
      ['with the permit revoked during its state read (P relatched), its latched gate stops the run: no pane read, nothing typed, the reconnect deferred', true, RESTART_OUTCOME_RECONNECT_DEFERRED],
    ])('a permitted run for latched P whose probe reads live and disconnected reaches the reconnect adapter (main()\'s, with the latched query): %s; no kill or launch', async (_label, refuseAtRead, outcome) => {
      recordFailure(P)
      latchPersona(P)
      const { permit, refused } = permitUntilRefused(P)
      if (refuseAtRead) onStatus = () => relatch(P)
      else connectRestartOnEnter(P, dir)
      const deps = latchedDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
      deps.reconnectSession = _buildReconnectSessionAdapter(undefined, (key) => latch.isLatched(key))
      initRestart(deps)

      expect(await runRestartWorkInTurn(P, CWD[P]!, permit)).toBe(outcome)

      expect(refused()).toBe(refuseAtRead)
      expect(statusCalls.map((c) => c.instance_id)).toEqual([personaInstanceId(P)])
      expect(sendKeysCalls.map((c) => c.instance_id)).toEqual(refuseAtRead ? [] : [personaInstanceId(P), personaInstanceId(P)])
      if (refuseAtRead) expect(readPaneCalls).toEqual([])
      expect(deps.killSessionCalls).toEqual([])
      expect(deps.launchSessionCalls).toEqual([])
      expect(getFailureCount(P)).toBe(refuseAtRead ? 1 : 0)
      expect(deps.armRetryTimerCalls).toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------
// the retry entry from inside P's serializer turn
// (`runRestartRetryInTurn`) and P's active hold (`holdRestartActive`)
//
// The after-clear sequence retries P at once from inside the job that holds
// P's lifecycle serializer turn: `runRestartRetryInTurn` makes the retry
// entry's gates (latched, held, "blocks a retry" with its skip line, the
// restart cap) in that order and its restart work with the same accounting,
// with no submission of its own, so awaiting it inside the turn settles; P is
// active while it runs. Each gate is compared with `runRestartRetry` over the
// same deps, so the two stay one entry. `holdRestartActive` holds P active
// from the clear to the job's end: the health tick and the lost-message
// path read a restart under way until the release, which is idempotent and
// never hides another work still active. Which clear calls them, and the
// health tick's skip, are tests/conflict-latch.test.ts's.
// ---------------------------------------------------------------------------

describe('runRestartRetryInTurn is the retry entry\'s gates and work inside the caller\'s serializer turn, and holdRestartActive holds P active until released', () => {
  const P = 'persona_p'
  const CWD = '/cwd/p'
  let errLines: string[]
  let origConsoleError: typeof console.error

  beforeEach(() => {
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
  })

  afterEach(() => {
    console.error = origConsoleError
    cancelAllRestartTimers()
    assertNoLeak({ errLines })
  })

  /** The file's deps with a recording `serialize`: the in-turn entry must never submit. */
  function inTurnDeps(opts: DepsOpts = {}): ReturnType<typeof makeDeps> & { submitted: string[] } {
    const submitted: string[] = []
    const deps = Object.assign(makeDeps(opts), { submitted })
    deps.serialize = async <T>(key: string, operation: () => T | Promise<T>): Promise<T> => {
      submitted.push(key)
      return operation()
    }
    return deps
  }

  test('before initRestart it answers not-initialised with one line, asks nothing and marks nothing active', async () => {
    const asked: string[] = []
    expect(await runRestartRetryInTurn(P, CWD, (key) => { asked.push(key); return false })).toBe(RESTART_OUTCOME_NOT_INITIALISED)
    expect(asked).toEqual([])
    expect(isRestartPendingOrActive(P)).toBe(false)
    expect(errLines).toEqual([`[slack] runRestartRetryInTurn: deps not initialized — skipping the retry for persona=${P}`])
  })

  /** One gate: how the deps and the in-flight query are set, the outcome, and the one skip line. */
  type Gate = readonly [string, (deps: ReturnType<typeof makeDeps>) => void, boolean, RestartRetryOutcome, string]
  const heldLine = `[slack] Skipping restart for persona=${P} — the persona is held on ErrInvalidFlags; no agent-director call, nothing recorded`
  const GATES: Gate[] = [
    // Each gate is checked first among the later ones: every later one also holds.
    ['latched (held, in flight and capped too)', (deps) => { deps.isLatched = () => true; deps.isHeld = () => true }, true, RESTART_OUTCOME_LATCHED, latchedSkipLine(P)],
    ['held on ErrInvalidFlags (in flight and capped too)', (deps) => { deps.isHeld = () => true }, true, RESTART_OUTCOME_HELD, heldLine],
    ['blocked by its live-row sequence (capped too)', () => {}, true, RESTART_OUTCOME_IN_FLIGHT, restartRetrySkippedLine(P, RETRY_BLOCK_LIVE_ROW_SEQUENCE)],
    ['at the restart cap', () => {}, false, RESTART_OUTCOME_CAPPED, capSkipLine(P)],
  ]

  test.each(GATES)('%s: the same outcome and skip line as runRestartRetry, no probe, kill or launch, nothing counted, no submission, and P inactive after', async (_label, setUp, inFlight, outcome, line) => {
    const answers: unknown[] = []
    for (const entry of ['in-turn', 'retry entry'] as const) {
      _resetBackoffState()
      for (let i = 0; i < RESTART_FAILURE_CAP; i++) recordFailure(P)
      errLines.length = 0
      const deps = inTurnDeps()
      setUp(deps)
      initRestart(deps)
      const blockCause = (): RetryBlockCause => RETRY_BLOCK_LIVE_ROW_SEQUENCE
      const answer = entry === 'in-turn'
        ? await runRestartRetryInTurn(P, CWD, () => inFlight, blockCause)
        : await runRestartRetry(P, CWD, () => inFlight, blockCause)
      answers.push([entry, answer, errLines.slice(), deps.isSessionAliveCalls, deps.killSessionCalls, deps.launchSessionCalls, getFailureCount(P), isRestartPendingOrActive(P)])
      expect([entry, deps.submitted]).toEqual([entry, entry === 'in-turn' ? [] : [P]])
    }
    const expected = (entry: string) => [entry, outcome, [line], [], [], [], RESTART_FAILURE_CAP, false]
    expect(answers).toEqual([expected('in-turn'), expected('retry entry')])
  })

  test.each<[string, DepsOpts, RestartRetryOutcome, number]>([
    ['dead: one launch, the earlier failure reset', {}, RESTART_OUTCOME_LAUNCHED, 0],
    ['dead, the launch failing: one failure counted', { launchSessionResult: false }, RESTART_OUTCOME_COUNTED_FAILURE, 2],
    ['pending: the deferral, nothing counted', { isSessionAliveResult: LIVENESS_READING_PENDING }, RESTART_OUTCOME_PENDING_DEFERRED, 1],
  ])('no gate holding, the probe reading %s, as the retry entry does; P is active during the work only and nothing is submitted', async (_label, opts, outcome, failures) => {
    const results: unknown[] = []
    for (const entry of ['in-turn', 'retry entry'] as const) {
      _resetBackoffState()
      recordFailure(P)
      const activeAtProbe: boolean[] = []
      const deps = inTurnDeps(opts)
      const probe = deps.isSessionAlive.bind(deps)
      deps.isSessionAlive = async (key) => {
        activeAtProbe.push(isRestartPendingOrActive(key))
        return probe(key)
      }
      initRestart(deps)
      const answer = entry === 'in-turn' ? await runRestartRetryInTurn(P, CWD, () => false) : await runRestartRetry(P, CWD, () => false)
      results.push([entry, answer, deps.isSessionAliveCalls, deps.launchSessionCalls.map((c) => c.key), getFailureCount(P), activeAtProbe, isRestartPendingOrActive(P), deps.submitted.length])
    }
    const launches = outcome === RESTART_OUTCOME_PENDING_DEFERRED ? [] : [P]
    expect(results).toEqual([
      ['in-turn', outcome, [P], launches, failures, [true], false, 0],
      ['retry entry', outcome, [P], launches, failures, [true], false, 1],
    ])
  })

  test('awaited inside P\'s turn on a real persona serializer it settles there with no submission of its own; a retry for P submitted meanwhile waits for the turn', async () => {
    const serializer = createPersonaSerializer()
    const deps = inTurnDeps()
    deps.serialize = <T>(key: string, operation: () => T | Promise<T>): Promise<T> => {
      deps.submitted.push(key)
      return serializer.run(key, operation)
    }
    const launchReached = Promise.withResolvers<void>()
    const launchRelease = Promise.withResolvers<void>()
    const order: string[] = []
    deps.launchSession = async (key) => {
      order.push(`launch ${key}`)
      launchReached.resolve()
      await launchRelease.promise
      return true
    }
    initRestart(deps)

    const turn = serializer.run(P, async () => {
      const outcome = await runRestartRetryInTurn(P, CWD, () => false)
      order.push(`in-turn ${outcome}`)
      return outcome
    })
    await launchReached.promise
    const retry = runRestartRetry(P, CWD, () => false)
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(order).toEqual([`launch ${P}`])
    expect(deps.submitted).toEqual([P])

    launchRelease.resolve()
    expect(await turn).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(await retry).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(order).toEqual([`launch ${P}`, `in-turn ${RESTART_OUTCOME_LAUNCHED}`, `launch ${P}`])
    expect(deps.submitted).toEqual([P])
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  test('holdRestartActive: P reads active until the release, a second release changes nothing, and another persona is untouched', () => {
    const release = holdRestartActive(P)
    expect([isRestartPendingOrActive(P), isRestartPendingOrActive('persona_q')]).toEqual([true, false])
    release()
    expect(isRestartPendingOrActive(P)).toBe(false)
    release()
    expect(isRestartPendingOrActive(P)).toBe(false)
  })

  test('holdRestartActive never hides another work still active: a hold released, or released twice, while P\'s retry runs leaves P active until that retry ends; two holds keep P active until both are released', async () => {
    const deps = inTurnDeps()
    const launchReached = Promise.withResolvers<void>()
    const launchRelease = Promise.withResolvers<void>()
    deps.launchSession = async () => {
      launchReached.resolve()
      await launchRelease.promise
      return true
    }
    initRestart(deps)
    const release = holdRestartActive(P)
    const retry = runRestartRetry(P, CWD, () => false)
    await launchReached.promise
    release()
    release()
    expect(isRestartPendingOrActive(P)).toBe(true)
    launchRelease.resolve()
    expect(await retry).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(isRestartPendingOrActive(P)).toBe(false)

    const first = holdRestartActive(P)
    const second = holdRestartActive(P)
    first()
    first()
    expect(isRestartPendingOrActive(P)).toBe(true)
    second()
    expect(isRestartPendingOrActive(P)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// a resumed launch counts once its row reports in
//
// agent-director's `resume` checks only that the transcript file exists, and
// Claude Code exits before SessionStart on a transcript it cannot load, so
// such a resume succeeds and its row goes `missing` without ever reporting
// in; once counted as a success, it was resumed again forever. A resumed
// launch is now counted once a read settles it: a live state other than
// `pending` is a success, `ended`, `missing` or no row a counted launch
// failure, and after `UNREPORTED_RESUME_FALLBACK_AFTER` resumes in a row that
// ended so, the collision ladder makes a reuse spawn of the same id in place
// of a resume.
// ---------------------------------------------------------------------------

/**
 * The lines among `lines` a read logged for persona `ref`'s resumed launch
 * that ended before reporting in (`resumeEndedUnreportedLine`), whatever the
 * read, the state or the count (each an open part, the count written as the
 * hole).
 */
function resumeEndedLinesOf(lines: readonly string[], ref: string): string[] {
  const [head, , forRef, , tail] = lineParts((hole) =>
    resumeEndedUnreportedLine({ site: hole, what: hole }, ref, hole, hole as unknown as number),
  ) as [string, string, string, string, string]
  return lines.filter((line) => line.startsWith(head) && line.includes(forRef) && line.endsWith(tail))
}

/** The ladder's fallback lines among `lines` for persona `ref` (`unreportedResumeFallbackLine`), whatever the count. */
function resumeFallbackLinesOf(lines: readonly string[], ref: string): string[] {
  const [head, tail] = lineParts((hole) => unreportedResumeFallbackLine(ref, hole as unknown as number)) as [string, string]
  return lines.filter((line) => line.startsWith(head) && line.endsWith(tail))
}

/** The counted lines among `lines` of persona `key`'s resumed launches that ended before reporting in (`resumedLaunchFailedLine`). */
function countedLinesOf(lines: readonly string[], key: string): string[] {
  return lines.filter((line) => line === resumedLaunchFailedLine(key))
}

// On the recovery harness (`buildResumeLoop`): each persona's row reads
// `missing` with a session id, its plain spawn collides and its `resume`
// succeeds; after its nth `resume` the row reads what `afterResume(n)` gives

// `get`), and once a reuse spawn of its id has succeeded it reads `waiting`
// (a fresh life, on a new transcript). Each launch is awaited and settled,

// `launchSession` hands its `resumed` result over as that launch settles, so
// every read here comes after the hand-over; the next describe lands one
// before it.
describe('a resumed launch counts once its row reports in, and resumes that end before reporting in fall back to a reuse spawn', () => {
  let harness: RecoveryHarness | undefined

  afterEach(() => {
    const h = harness
    harness = undefined
    if (h === undefined) return
    try {
      // Nothing is deleted, whatever the fallback did.
      expect(h.stub.calls.deleteCalls).toEqual([])
      assertNoLeak(h.captured())
    } finally {
      for (const key of h.keys) unregisterSession(key)
      h.cleanup()
    }
    expect(h.clock.pendingCount()).toBe(0)
  })

  const N = UNREPORTED_RESUME_FALLBACK_AFTER
  const RUN = Array.from({ length: N }, (_, i) => i + 1)
  const MISSING = LIVENESS_DEAD_ROW_MISSING

  /** What a persona's row reads after its nth `resume`: a state, or an error every read of it answers. */
  type AfterResume = (n: number) => StatusResult['state'] | Error

  interface ResumeLoop {
    readonly h: RecoveryHarness
    /** The first persona's key and the second's. */
    readonly p: string
    readonly q: string
    readonly refOf: (key: string) => string
    readonly cwdOf: (key: string) => string
  }

  /**
   * The harness with each persona's row scripted as the comment above says;
   * a persona's first `reuseFailures.length` reuse spawns answer those
   * errors, in order, and every later one succeeds.
   */
  function buildResumeLoop(
    afterResume: AfterResume,
    options: { readonly reuseFailures?: readonly Error[]; readonly harness?: RecoveryHarnessOptions } = {},
  ): ResumeLoop {
    const h = (harness = makeRecoveryHarness({ alertThresholdMs: false, ...options.harness }))
    if (h.config.personas.some(p => p.agent === CODEX_PROFILE.agent)) setSystemPromptPreparer(createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir, removeLegacyReplyHooks: () => {}, log: line => h.errors.push(line) }))
    const calls = h.stub.calls
    const keyOf = new Map(h.keys.map((key) => [personaInstanceId(key), key] as const))
    const reuseFailures = new Map<string, Error[]>(h.keys.map((key) => [personaInstanceId(key), [...(options.reuseFailures ?? [])]]))
    const freshLives = new Set<string>()
    const rowOf = (id: string): StatusResult['state'] | Error => {
      if (freshLives.has(id)) return 'waiting'
      const resumes = calls.resumeCalls.filter((call) => call.instance_id === id).length
      return resumes === 0 ? MISSING : afterResume(resumes)
    }
    h.script({
      spawnFn: (params) => {
        const id = params.instance_id ?? ''
        if (!keyOf.has(id)) return undefined
        if (params.reuse_finished !== true) return errInstanceIdCollision()
        const failure = reuseFailures.get(id)!.shift()
        if (failure !== undefined) return failure
        freshLives.add(id)
        return cannedSpawnResult(id, 'ok')
      },
      getFn: (params) => {
        const key = keyOf.get(params.instance_id)
        if (key === undefined) return undefined
        const row = rowOf(params.instance_id)
        // As its spawn wrote it, its Bot MCP URL label included (a Claude row ignores it).
        const labels = { ...personaRow(h, key).labels, mcp_url: botMcpUrlLabelValue(botMcpUrl(h.config)) }
        return row instanceof Error ? row : personaRow(h, key, { state: row, session_id: 'a-session-id', labels })
      },
      statusFn: (params) => {
        if (!keyOf.has(params.instance_id)) return undefined
        const row = rowOf(params.instance_id)
        return row instanceof Error ? row : cannedStatusResult({ state: row })
      },
    })
    return {
      h,
      p: h.keys[0]!,
      q: h.keys[1]!,
      refOf: (key) => renderPersonaRef(personaOf(h, key).name, key),
      cwdOf: (key) => personaOf(h, key).working_directory,
    }
  }

  /** One restart-path run for `key` (`runRestartRetry`), settled; answers its outcome. */
  async function restartRun(loop: ResumeLoop, key: string): Promise<RestartRetryOutcome> {
    const outcome = await runRestartRetry(key, loop.cwdOf(key), isLaunchInFlight)
    await loop.h.settle()
    if (outcome === RESTART_OUTCOME_LAUNCHED) await readPersonaOwnRow(key, { site: 'restart.test', what: 'observe resumed row', ref: loop.refOf(key) })
    return outcome
  }

  /** Observe memory only, with all verbs (including non-persona probes) in the budget. */
  function resumeSnapshot({ h, p, q }: ResumeLoop) {
    return {
      calls: Object.fromEntries(Object.entries(h.stub.calls).map(([verb, calls]) => [verb, calls.length])),
      timers: h.clock.pending(),
      failures: [getFailureCount(p), getFailureCount(q)],
      latches: [h.latch.record(p), h.latch.record(q)],
      rechecks: [h.latchRecheck.isArmed(p), h.latchRecheck.isArmed(q)],
      watches: [h.controller.view(p), h.controller.view(q)],
      sessions: [getSessionByPersona(p), getSessionByPersona(q)],
      lines: [...h.lines],
      errors: [...h.errors],
      notices: [...h.notices, ...h.episodeNotices],
      triggers: [...h.triggers],
    }
  }

  function expectFallback(loop: ResumeLoop, p: boolean, q = false): void {
    const before = resumeSnapshot(loop)
    for (let read = 0; read < 3; read++) {
      expect(unreportedResumeFallbackFor(loop.p)).toBe(p)
      expect(unreportedResumeFallbackFor(loop.q)).toBe(q)
    }
    expect(resumeSnapshot(loop)).toEqual(before)
  }

  /** Narrow storage seam: persistence is covered by the handler/store suites. */
  function namedRestartDeps(loop: ResumeLoop, options: { ordinary?: boolean; failedPut?: boolean; resumeDisabled?: boolean } = {}): NamedRestartDeps {
    const bindings = new Map<string, HandoffBinding>()
    const handoffFacts: string[] = []
    const fact = <T>(name: string, value: T): T => { handoffFacts.push(name); return value }
    return {
      getPersonaConfig: () => loop.h.config,
      isShuttingDown: () => false,
      getBinaryVersion: () => fact('version', options.ordinary ? undefined : RESUME_FROM_MIN_VERSION),
      getHandoffSettings: () => fact('settings', { ...loop.h.config, resume_enabled: !(options.ordinary || options.resumeDisabled) }),
      isRetiredKey: () => fact('retired', options.ordinary === true),
      unreportedResumeFallbackFor: key => fact('fallback', options.ordinary ? true : unreportedResumeFallbackFor(key)),
      handoffStore: {
        handoffBinding: key => bindings.get(key),
        putHandoffBinding: (key, binding) => {
          expect(options.ordinary).not.toBe(true)
          if (options.failedPut) return { outcome: 'failed', failureLine: 'injected handoff write failure' }
          const previous = bindings.get(key)
          bindings.set(key, binding)
          return { outcome: 'written', previous }
        },
        removeHandoffBinding: () => { throw new Error('unexpected clear in mark-accounting fixture') },
      },
      markIntentionallyStopped: key => {
        if (options.ordinary) expect(handoffFacts).toEqual([])
        else expect(bindings.has(key)).toBe(true) // the committed put precedes the real mark
        markResumeIntentionallyStopped(key)
      },
      handoffOutcomeSink: line => loop.h.errors.push(line),
      now: loop.h.clock.now,
    }
  }

  async function acknowledge(loop: ResumeLoop, deps: NamedRestartDeps, handoff = false): Promise<{ status: number; body: unknown }> {
    const before = resumeSnapshot(loop)
    const response = await handleNamedRestart(new Request(`http://localhost${NAMED_RESTART_ROUTE}`, {
      method: 'POST', body: JSON.stringify({ persona: loop.p, ...(handoff ? { from_agent: 'source-agent' } : {}) }),
    }), '127.0.0.1', deps)
    // No setup/observation awaits belong in the acknowledgement's zero-call window.
    const after = resumeSnapshot(loop)
    expect(after.calls).toEqual(before.calls)
    expect(after.timers).toEqual(before.timers)
    expect(after.failures).toEqual(before.failures)
    expect(after.latches).toEqual(before.latches)
    expect(after.rechecks).toEqual(before.rechecks)
    expect(after.watches).toEqual(before.watches)
    expect(after.sessions).toEqual(before.sessions)
    const result = { status: response.status, body: await response.json() }
    assertNoLeak(result)
    return result
  }

  /** Admit through the production promotion, with registry and resume bookkeeping intact. */
  async function promoteConnection(loop: ResumeLoop, key = loop.p, admitted = true): Promise<void> {
    const { h } = loop
    const id = `resume-connection-${key}-${h.stub.calls.resumeCalls.length}`
    const transport = makeTransport(id)
    const server = makeSessionServer([])
    createPendingSession(id, transport, server)
    await _buildHandleInitialized({
      getPersonas: () => h.config.personas,
      getIncarnation: k => `resume-life-${k}`,
      isRetiring: () => false,
      isShuttingDown: () => false,
      waitForSseStream: async () => true,
      listRoots: async () => ({ roots: [{ uri: pathToFileURL(loop.cwdOf(key)).href }] }),
      decideSessionAdmission: identity => h.admitSession(identity),
      getPendingSession,
      closePendingSession: async pendingId => { removePendingSession(pendingId); await transport.close() },
      getSessionByPersona,
      registerSession,
      forgetNotConnectedEpisode: () => {},
      registerMcpSessionId,
      cancelRestartTimer,
      log: () => {},
    })(id, server)
    expect(getSessionByPersona(key)?.connected === true).toBe(admitted)
    await h.clock.flush()
  }

  test('connected resumes keep their conversation across external restarts before the pending watch reads them', async () => {
    let row: StatusResult['state'] = MISSING
    const loop = buildResumeLoop(() => row)
    const { h, p, q } = loop
    const answers: unknown[] = []
    const alive = _buildIsSessionAliveAdapter(() => h.config)
    try {
      for (let launch = 0; launch <= N; launch++) {
        answers.push(await h.launch(p))
        row = 'waiting'
        await promoteConnection(loop)
        // The named CLI restart ends the worker outside the server's own kill scope.
        row = 'ended'
        unregisterSession(p)
        await alive(p)
      }
      expect(answers).toEqual(Array.from({ length: N + 1 }, () => ({ key: p, action: 'resumed' })))
      expect(h.stub.calls.resumeCalls).toHaveLength(N + 1)
      expect(h.reuseSpawns()).toEqual([])
      expect(resumeEndedLinesOf(h.errors, `persona=${p}`)).toEqual([])
      expect(personaCallCounts(h, q)).toEqual({})
      // No fake time elapsed: the existing delayed pending watch did not supply a live read.
      expect(h.controller.view(p)?.refusals).toBe(0)
    } finally {
      unregisterSession(p)
    }
  })

  test.each(['pending', 'refused', 'late'] as const)('acknowledged named restarts keep the conversation beyond the silent bound with a %s connection read', async mode => {
    let row: StatusResult['state'] | Error = MISSING
    const loop = buildResumeLoop(() => row)
    const { h, p, q } = loop
    const get = h.stub.client.get.bind(h.stub.client)
    let release: (() => void) | undefined
    let hold = false
    h.stub.client.get = async params => {
      if (hold) { hold = false; await new Promise<void>(resolve => { release = resolve }) }
      return get(params)
    }
    const deps = namedRestartDeps(loop, { ordinary: true })
    recordFailure(p)
    try {
      for (let i = 0; i < N + 2; i++) {
        row = MISSING
        expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
        row = mode === 'refused' ? errCallTimeout('get') : AGENT_DIRECTOR_PENDING_STATE
        hold = mode === 'late'
        await promoteConnection(loop)
        for (let duplicate = 0; duplicate < 2; duplicate++) {
          expect(await acknowledge(loop, deps)).toEqual({ status: 200, body: { ok: true, persona: p } })
        }
        row = 'ended'
        unregisterSession(p)
        await readPersonaOwnRow(p, { site: 'named restart', what: 'terminal read' })
        release?.(); release = undefined
        await h.clock.flush()
        expect(getFailureCount(p)).toBe(1) // neither failure nor synthetic success
        expect(h.latch.isLatched(p)).toBe(false)
      }
    } finally {
      release?.()
      await h.clock.flush()
    }
    expect(h.stub.calls.resumeCalls).toHaveLength(N + 2)
    expect(h.reuseSpawns()).toEqual([])
    expect(personaCallCounts(h, q)).toEqual({})
  })

  test.each([false, true])('a named ACK before the resume reply exempts that call only (MCP admitted=%s)', async admitted => {
    let row: StatusResult['state'] = MISSING
    const loop = buildResumeLoop(() => row, { harness: { latchRecheck: true, harnessNow: true } })
    const { h, p, q } = loop
    const deps = namedRestartDeps(loop, { ordinary: true })
    // The first call adopts. The remaining ordinary controls must not inherit its mark.
    const binding = bindHandoff(h, p)
    const resume = h.stub.client.resume.bind(h.stub.client)
    for (let i = 0; i <= AMBIGUOUS_RESUME_HOLD_AFTER; i++) {
      row = MISSING
      const entered = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
      h.stub.client.resume = async params => {
        const result = await resume(params)
        entered.resolve()
        await reply.promise
        return result
      }
      const launch = launchPersonaSession(p, h.config)
      try {
        await entered.promise
        row = AGENT_DIRECTOR_PENDING_STATE
        if (admitted) await promoteConnection(loop)
        const before = personaCallCounts(h, p)
        expect(await acknowledge(loop, deps)).toEqual({ status: 200, body: { ok: true, persona: p } })
        expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({})
        row = 'ended'
      } finally { reply.resolve() }
      expect(await launch).toBe(LAUNCH_RESUMED_UNREPORTED)
      await h.clock.flush()
      await readPersonaOwnRow(p, { site: 'early named ACK', what: 'terminal read' })
      unregisterSession(p)
      expect(getFailureCount(p)).toBe(0)
      expect(h.latch.isLatched(p)).toBe(false)
    }
    expect(h.stub.calls.resumeCalls.map(c => c.resume_from)).toEqual([binding.fromAgent, ...Array(AMBIGUOUS_RESUME_HOLD_AFTER).fill(undefined)])
    expectHandoffLines(h, handoffAcceptedLine(p, binding))
    h.stub.client.resume = resume
    // A later call receives no old exemption, with or without MCP on the
    // acknowledged calls. No live answer or fresh spawn resets history.
    row = MISSING
    expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
    await readPersonaOwnRow(p, { site: 'newer unmarked call', what: 'terminal read' })
    expect(getFailureCount(p)).toBe(1)
    expect(h.latch.isLatched(p)).toBe(false)
    expect(h.stub.calls.resumeCalls).toHaveLength(AMBIGUOUS_RESUME_HOLD_AFTER + 2)
    expect(h.reuseSpawns()).toEqual([])
    expect(personaCallCounts(h, q)).toEqual({})
  })

  test.each(['refusal', 'teardown', 'reset'] as const)('an early named ACK is discarded on resume %s before a later unmarked call', async invalidation => {
    let row: StatusResult['state'] = MISSING
    const loop = buildResumeLoop(() => row)
    const { h, p, q } = loop
    const resume = h.stub.client.resume.bind(h.stub.client)
    const entered = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
    h.stub.client.resume = async params => {
      const result = await resume(params)
      entered.resolve()
      await reply.promise
      if (invalidation === 'refusal') throw errTmuxSessionCreate('resume')
      return result
    }
    const launch = launchPersonaSession(p, h.config)
    try {
      await entered.promise
      markResumeIntentionallyStopped(p)
      if (invalidation === 'teardown') forgetLaunchCalls(p)
      else if (invalidation === 'reset') _resetInFlightLaunches()
    } finally { reply.resolve() }
    await launch
    await readPersonaOwnRow(p, { site: 'invalidated early ACK', what: 'terminal read' })
    h.stub.client.resume = resume
    const before = getFailureCount(p)
    expect(before).toBe(invalidation === 'refusal' ? 0 : 1)
    expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
    await readPersonaOwnRow(p, { site: 'later unmarked call', what: 'terminal read' })
    expect(getFailureCount(p)).toBe(before + 1)
    expect(h.reuseSpawns()).toEqual([])
    expect(personaCallCounts(h, q)).toEqual({})
  })

  test.each(['pending call', 'returned record'] as const)('a handoff ACK marks only its %s and preserves the earlier silent streak', async phase => {
    let row: StatusResult['state'] = 'waiting'
    const loop = buildResumeLoop(() => row)
    const { h, p, q } = loop
    await launchPersonaSession(q, h.config)
    await promoteConnection(loop, q)
    const peer = getSessionByPersona(q)
    const peerCalls = personaCallCounts(h, q)
    row = MISSING
    for (let n = 1; n < N; n++) {
      await launchPersonaSession(p, h.config)
      await readPersonaOwnRow(p, { site: 'before handoff', what: 'silent end' })
    }
    expect(getFailureCount(p)).toBe(N - 1)
    expectFallback(loop, false)

    const resume = h.stub.client.resume.bind(h.stub.client)
    const kill = h.stub.client.kill.bind(h.stub.client)
    const entered = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
    const killEntered = Promise.withResolvers<void>(), killReply = Promise.withResolvers<void>()
    let olderKill: Promise<KillSessionResult> | undefined
    let launch: Promise<unknown> | undefined
    try {
      if (phase === 'pending call') {
        expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
        row = AGENT_DIRECTOR_PENDING_STATE
        // Keep the older record genuinely unsettled through the production
        // own-kill scope while the next resume starts. No history setter.
        h.script({ killQueue: [cannedOk(cannedKillResult(true))] })
        h.stub.client.kill = async params => {
          const result = await kill(params)
          killEntered.resolve()
          await killReply.promise
          return result
        }
        olderKill = _buildKillSessionAdapter(undefined, h.clock)(p, LIVENESS_READING_DEAD_ENDED)
        await killEntered.promise
        h.stub.client.resume = async params => {
          const result = await resume(params)
          entered.resolve()
          await reply.promise
          return result
        }
      }
      row = MISSING
      launch = launchPersonaSession(p, h.config)
      if (phase === 'pending call') await entered.promise
      else expect(await launch).toBe(LAUNCH_RESUMED_UNREPORTED)
      const deps = namedRestartDeps(loop)
      for (let duplicate = 0; duplicate < 2; duplicate++) {
        const ack = await acknowledge(loop, deps, true)
        expect(ack.status).toBe(200)
      }
      // Finishing the old kill removes only its own record. The ACK must
      // already belong to the pending call, not that older record.
      killReply.resolve()
      if (olderKill) expect(await olderKill).toEqual(KILL_SUCCEEDED)
      reply.resolve()
      expect(await launch).toBe(LAUNCH_RESUMED_UNREPORTED)
      await h.clock.flush()
      await readPersonaOwnRow(p, { site: 'handoff ACK', what: 'intentional end' })
      expect(getFailureCount(p)).toBe(N - 1)
      expectFallback(loop, false)
      expect(h.latch.isLatched(p)).toBe(false)
    } finally {
      killReply.resolve(); reply.resolve()
      await olderKill; await launch
      h.stub.client.kill = kill
      h.stub.client.resume = resume
    }

    // No success was invented and no exemption transfers to the next call.
    expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
    await readPersonaOwnRow(p, { site: 'after handoff', what: 'unmarked end' })
    expect(getFailureCount(p)).toBe(N)
    expectFallback(loop, true)
    expect(h.reuseSpawns()).toEqual([])
    expect(await restartRun(loop, p)).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(h.reuseSpawns()).toEqual([reuseSpawnOf(h, p)])
    expect(h.stub.calls.resumeCalls.filter(call => call.instance_id === personaInstanceId(p))).toHaveLength(N + (phase === 'pending call' ? 2 : 1))
    expectFallback(loop, false)
    expect(getFailureCount(p)).toBe(0)
    expect(personaCallCounts(h, q)).toEqual(peerCalls)
    expect(getSessionByPersona(q)).toBe(peer)
    expect(peer?.connected).toBe(true)
  })

  test.each([
    ['admission refusal', { resumeDisabled: true }, 409, HANDOFF_RESTART_RESUME_DISABLED_REASON],
    ['failed put', { failedPut: true }, 500, HANDOFF_RESTART_WRITE_FAILED_REASON],
  ] as const)('a handoff %s grants no exemption to the pending resume or the next call', async (_name, options, status, reason) => {
    const loop = buildResumeLoop(() => MISSING)
    const { h, p, q } = loop
    const resume = h.stub.client.resume.bind(h.stub.client)
    const entered = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
    h.stub.client.resume = async params => {
      const result = await resume(params)
      entered.resolve()
      await reply.promise
      return result
    }
    const launch = launchPersonaSession(p, h.config)
    try {
      await entered.promise
      expect(await acknowledge(loop, namedRestartDeps(loop, options), true)).toEqual({ status, body: { error: reason } })
    } finally {
      reply.resolve()
      expect(await launch).toBe(LAUNCH_RESUMED_UNREPORTED)
      h.stub.client.resume = resume
    }
    await readPersonaOwnRow(p, { site: 'refused handoff', what: 'unmarked end' })
    expect(getFailureCount(p)).toBe(1)
    for (let n = 1; n < N; n++) {
      expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
      await readPersonaOwnRow(p, { site: 'after refused handoff', what: 'later unmarked end' })
    }
    expect(getFailureCount(p)).toBe(N)
    expectFallback(loop, true)
    expect(h.latch.isLatched(p)).toBe(false)
    expect(h.reuseSpawns()).toEqual([])
    expect(personaCallCounts(h, q)).toEqual({})
  })

  test.each(['live read', 'fresh spawn', 'forget', 'reset'] as const)('populated fallback facts are per-key and cleared by %s', async boundary => {
    let row: StatusResult['state'] = MISSING
    const loop = buildResumeLoop(() => row)
    const { h, p, q } = loop
    for (const key of [p, q]) {
      for (let n = 0; n < N; n++) {
        await launchPersonaSession(key, h.config)
        await readPersonaOwnRow(key, { site: 'fallback facts', what: 'silent end' })
      }
    }
    expectFallback(loop, true, true)
    expect(await acknowledge(loop, namedRestartDeps(loop), true)).toEqual({ status: 409, body: { error: HANDOFF_RESTART_UNREPORTED_REASON } })
    expectFallback(loop, true, true)
    const peerBefore = personaCallCounts(h, q)
    if (boundary === 'live read') {
      row = 'waiting'
      await readPersonaOwnRow(p, { site: 'fallback facts', what: 'live success' })
      row = MISSING
    } else if (boundary === 'fresh spawn') {
      h.script({ spawnFn: params => params.instance_id === personaInstanceId(p) ? cannedSpawnResult(params.instance_id, 'ok') : undefined })
      expect(await h.launch(p)).toEqual({ key: p, action: 'spawned' })
      h.script({ spawnFn: () => errInstanceIdCollision() })
    } else if (boundary === 'forget') forgetLaunchCalls(p)
    else _resetInFlightLaunches()
    expectFallback(loop, false, boundary !== 'reset')
    expect(await h.launch(p)).toEqual({ key: p, action: 'resumed' })
    expect(h.reuseSpawns()).toEqual([])
    expect(personaCallCounts(h, q)).toEqual(peerBefore)
  })

  test.each([['silent', 'ambiguous', 'silent'], ['ambiguous', 'silent', 'ambiguous']] as const)('mixed unresolved history %s/%s/%s holds and never authorizes reuse', async (...history) => {
    let row: StatusResult['state'] = MISSING
    const loop = buildResumeLoop(() => row, { harness: { latchRecheck: true } })
    const { h, p, q } = loop
    for (const outcome of history) {
      row = MISSING
      expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
      if (outcome === 'ambiguous') {
        row = AGENT_DIRECTOR_PENDING_STATE // Codex ordering: no first prompt
        await promoteConnection(loop)
      }
      row = 'ended'
      unregisterSession(p)
      await readPersonaOwnRow(p, { site: 'mixed history', what: 'terminal read' })
      expectFallback(loop, false)
    }
    expect(h.latch.record(p)?.latchCase).toBe(LATCH_CASE_RESUME_OUTCOME_UNOBSERVED)
    expect(h.latchRecheck.isArmed(p)).toBe(false)
    // An ambiguity hold is not the server's silent-fallback refusal.
    const ack = await acknowledge(loop, namedRestartDeps(loop), true)
    expect(ack.status).toBe(200)
    expect(h.latch.record(p)?.latchCase).toBe(LATCH_CASE_RESUME_OUTCOME_UNOBSERVED)
    const before = personaCallCounts(h, p)
    expect(await h.launch(p)).toEqual({ key: p, action: 'latched' })
    await h.advance(60_000)
    expectFallback(loop, false)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({})
    expect(h.reuseSpawns()).toEqual([])
    expect(personaCallCounts(h, q)).toEqual({})
    expect(h.episodeNotices).toEqual([{ key: p, text: resumeOutcomeUnobservedNoticeText() }])
    expect(h.errors).toContain(resumeEndedUnreportedLine({ site: 'mixed history', what: 'terminal read' }, `persona=${p}`, 'ended', history.filter(outcome => outcome === 'silent').length, true))
  })

  test('the ambiguity bound is pinned', () => {
    expect(AMBIGUOUS_RESUME_HOLD_AFTER).toBe(2)
  })

  test('an admitted resume whose connection read lands only after an external stop is ambiguous even without count hand-over', async () => {
    let row: StatusResult['state'] = MISSING
    const loop = buildResumeLoop(() => row, { harness: { latchRecheck: true } })
    const { h, p, q } = loop
    const get = h.stub.client.get.bind(h.stub.client)
    for (let i = 0; i < AMBIGUOUS_RESUME_HOLD_AFTER; i++) {
      row = MISSING
      expect(await h.launch(p)).toEqual({ key: p, action: 'resumed' }) // no count hand-over
      const gate = Promise.withResolvers<void>()
      let hold = true
      h.stub.client.get = async params => {
        if (hold) { hold = false; await gate.promise }
        return get(params)
      }
      await promoteConnection(loop)
      row = 'ended'; unregisterSession(p)
      gate.resolve()
      await h.clock.flush()
      await readPersonaOwnRow(p, { site: 'duplicate', what: 'terminal read' })
      expect(getFailureCount(p)).toBe(0)
    }
    expect(h.latch.record(p)?.latchCase).toBe(LATCH_CASE_RESUME_OUTCOME_UNOBSERVED)
    expect(h.episodeNotices).toEqual([{ key: p, text: resumeOutcomeUnobservedNoticeText() }])
    expect(h.latchRecheck.isArmed(p)).toBe(false)
    expect(await h.launch(p)).toEqual({ key: p, action: 'latched' })
    expect(h.reuseSpawns()).toEqual([])
    expect(personaCallCounts(h, q)).toEqual({})
  })

  test('relatching from an automatically checked case into the resume outcome hold cancels the older timer', async () => {
    const loop = buildResumeLoop(() => 'waiting', { harness: { latchRecheck: true } })
    const { h, p } = loop
    h.latchSet.set(p, { latchCase: LATCH_CASE_LAUNCH_START_NOT_RECORDED, refusedOperation: REFUSED_OPERATION_NONE, rowState: latchRowStateRead(AGENT_DIRECTOR_PENDING_STATE) })
    expect(h.latchRecheck.isArmed(p)).toBe(true)
    h.latchSet.set(p, { latchCase: LATCH_CASE_RESUME_OUTCOME_UNOBSERVED, refusedOperation: REFUSED_OPERATION_NONE, rowState: latchRowStateRead('ended') })
    expect(h.latchRecheck.isArmed(p)).toBe(false)
    await h.advance(60_000)
    expect(personaCallCounts(h, p)).toEqual({})
  })

  test('a named mark does not exempt a newer resume and an authoritative live answer still counts success', async () => {
    let row: StatusResult['state'] = MISSING
    const { h, p } = buildResumeLoop(() => row)
    recordFailure(p)
    await launchPersonaSession(p, h.config)
    markResumeIntentionallyStopped(p)
    row = 'waiting'
    await readPersonaOwnRow(p, { site: 'named mark', what: 'live read' })
    expect(getFailureCount(p)).toBe(0)
    row = MISSING
    await launchPersonaSession(p, h.config)
    await readPersonaOwnRow(p, { site: 'new resume', what: 'terminal read' })
    expect(getFailureCount(p)).toBe(1)
  })

  test('an explicit clear resets both unresolved runs before recovery while a live read alone does not release a hold', async () => {
    let row: StatusResult['state'] = MISSING
    const loop = buildResumeLoop(() => row, { harness: { latchRecheck: true } })
    const { h, p } = loop
    for (let i = 0; i < AMBIGUOUS_RESUME_HOLD_AFTER; i++) {
      row = MISSING
      await launchPersonaSession(p, h.config)
      row = AGENT_DIRECTOR_PENDING_STATE
      await promoteConnection(loop)
      row = 'ended'; unregisterSession(p)
      await readPersonaOwnRow(p, { site: 'hold', what: 'terminal read' })
    }
    row = 'waiting'
    expectFallback(loop, false)
    await readPersonaOwnRow(p, { site: 'hold', what: 'incidental live read' })
    expectFallback(loop, false)
    expect(await h.launch(p)).toEqual({ key: p, action: 'latched' })
    row = MISSING
    expect(await h.latchRecheck.clearByHand(p)).toBe(true)
    await h.serializer.whenIdle(p); await h.settle()
    expect(h.latch.isLatched(p)).toBe(false)
    expect(h.stub.calls.resumeCalls).toHaveLength(AMBIGUOUS_RESUME_HOLD_AFTER + 1)
    expect(h.reuseSpawns()).toEqual([])
    await readPersonaOwnRow(p, { site: 'after clear', what: 'silent terminal read' })
    expect(getFailureCount(p)).toBe(1)
    expect(h.latch.isLatched(p)).toBe(false)
    expectFallback(loop, false)
  })

  test('operator clear resets a populated mixed history without an intervening live answer', async () => {
    let row: StatusResult['state'] = MISSING
    const loop = buildResumeLoop(() => row, { harness: { latchRecheck: true } })
    const { h, p, q } = loop
    for (const outcome of ['silent', 'ambiguous', 'silent']) {
      row = MISSING
      expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
      if (outcome === 'ambiguous') {
        row = AGENT_DIRECTOR_PENDING_STATE
        await promoteConnection(loop)
      }
      row = 'ended'; unregisterSession(p)
      await readPersonaOwnRow(p, { site: 'populated mixed history', what: 'terminal read' })
    }
    expect(getFailureCount(p)).toBe(2)
    expect(h.latch.record(p)?.latchCase).toBe(LATCH_CASE_RESUME_OUTCOME_UNOBSERVED)
    expect(h.reuseSpawns()).toEqual([])
    expectFallback(loop, false)
    row = MISSING
    expect(await h.latchRecheck.clearByHand(p)).toBe(true)
    await h.serializer.whenIdle(p); await h.settle()
    expect(getFailureCount(p)).toBe(0)
    expect(h.latch.isLatched(p)).toBe(false)
    expect(h.stub.calls.resumeCalls).toHaveLength(4)
    expectFallback(loop, false)
    // The clear's recovery resumed the existing transcript; its first new
    // silent end is the start of a new streak and does not re-hold it.
    await readPersonaOwnRow(p, { site: 'after mixed clear', what: 'first silent end' })
    expect(getFailureCount(p)).toBe(1)
    expect(h.latch.isLatched(p)).toBe(false)
    expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
    row = AGENT_DIRECTOR_PENDING_STATE
    await promoteConnection(loop)
    row = 'ended'; unregisterSession(p)
    await readPersonaOwnRow(p, { site: 'after mixed clear', what: 'first ambiguous end' })
    expect(getFailureCount(p)).toBe(1)
    expect(h.latch.isLatched(p)).toBe(false)
    expect(h.stub.calls.resumeCalls).toHaveLength(5)
    expectFallback(loop, false)
    expect(h.reuseSpawns()).toEqual([])
    expect(h.stub.calls.deleteCalls).toEqual([])
    expect(personaCallCounts(h, q)).toEqual({})
  })

  test('unexpected detached observation failure is redacted and leaves the launch unsettled', async () => {
    const { h, p } = buildResumeLoop(() => AGENT_DIRECTOR_PENDING_STATE)
    await launchPersonaSession(p, h.config)
    const error = new Error(sentinelInMessage('observation'))
    let calls = 0
    requestResumeConnectionRead(p, () => { if (++calls > 1) throw error; return true })
    await h.clock.flush()
    const line = resumeConnectionReadFailedLine(`persona=${p}`, describeThrownValue(error))
    expect(h.errors).toContain(line)
    assertNoLeak(line)
    expect(getFailureCount(p)).toBe(0)
  })

  test.each(['down', 'unapplied'] as const)('an ineligible %s persona cannot request the observation; its eligible peer can', async mode => {
    const loop = buildResumeLoop(() => 'waiting')
    const { h, p, q } = loop
    await h.launch(p); await h.launch(q)
    if (mode === 'down') h.setUp(p, false)
    else h.remove(p)
    const before = personaCallCounts(h, p)
    await promoteConnection(loop, p, false)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({})
    const peerBefore = personaCallCounts(h, q)
    await promoteConnection(loop, q)
    expect(callCountsSince(personaCallCounts(h, q), peerBefore)).toEqual({ getCalls: 1 })
  })

  test('MCP observations add no calls without an unsettled resume, and one get only after a resume, even with repeated connections', async () => {
    const loop = buildResumeLoop(() => 'waiting')
    const { h, p, q } = loop
    await promoteConnection(loop)
    expect(personaCallCounts(h, p)).toEqual({})
    recordFailure(p)
    expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
    const before = personaCallCounts(h, p)
    expect(getFailureCount(p)).toBe(1)
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 1 })
    expect(getFailureCount(p)).toBe(0)
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 1 })
    expect(personaCallCounts(h, q)).toEqual({})
    // A successful fresh spawn starts no resumed-launch observation.
    h.script({ spawnFn: params => cannedSpawnResult(params.instance_id!, 'ok') })
    expect(await h.launch(p)).toEqual({ key: p, action: 'spawned' })
    const fresh = personaCallCounts(h, p)
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), fresh)).toEqual({})
  })

  test.each([false, true])('MCP connection before the resume reply requests no read until success, then one get (resume refuses=%s)', async refuses => {
    const loop = buildResumeLoop(() => 'waiting', { harness: { harnessNow: true } })
    const { h, p } = loop
    const binding = refuses ? undefined : bindHandoff(h, p)
    const entered = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
    const resume = h.stub.client.resume.bind(h.stub.client)
    h.stub.client.resume = async params => {
      const result = await resume(params)
      entered.resolve()
      await reply.promise
      if (refuses) throw errTmuxSessionCreate('resume')
      return result
    }
    recordFailure(p)
    const launch = launchPersonaSession(p, h.config)
    try {
      await entered.promise
      const before = personaCallCounts(h, p)
      await promoteConnection(loop)
      await promoteConnection(loop)
      expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({})
      expect(getFailureCount(p)).toBe(1)
      reply.resolve()
      await launch
      await h.clock.flush()
      if (binding) {
        expect(h.stub.calls.resumeCalls[0]?.resume_from).toBe(binding.fromAgent)
        expectHandoffLines(h, handoffAcceptedLine(p, binding))
      }
      expect(callCountsSince(personaCallCounts(h, p), before)).toEqual(refuses ? {} : { getCalls: 1 })
      expect(getFailureCount(p)).toBe(refuses ? 1 : 0)
      await promoteConnection(loop)
      expect(callCountsSince(personaCallCounts(h, p), before)).toEqual(refuses ? {} : { getCalls: 1 })
    } finally {
      reply.resolve()
      await launch
    }
  })

  test('a connection get that is still pending leaves success to the existing pending-only watch', async () => {
    let row: StatusResult['state'] = AGENT_DIRECTOR_PENDING_STATE
    const loop = buildResumeLoop(() => row)
    const { h, p } = loop
    recordFailure(p)
    expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
    const before = personaCallCounts(h, p)
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 1 })
    expect(getFailureCount(p)).toBe(1)
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 1 })
    row = 'waiting'
    const watch = h.controller.view(p)!
    await h.advance(watch.dueAt! - h.clock.now())
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 1, statusCalls: 1 })
    expect(getFailureCount(p)).toBe(0)
    expect(h.controller.isArmed(p)).toBe(false)
  })

  test('a plain spawn collision that keeps the existing pending resume does not discard its connection observation', async () => {
    let row: StatusResult['state'] = AGENT_DIRECTOR_PENDING_STATE
    const loop = buildResumeLoop(() => row)
    const { h, p } = loop
    recordFailure(p)
    expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
    expect(await h.launch(p)).toEqual({ key: p, action: 'no-op' })
    const before = personaCallCounts(h, p)
    row = 'waiting'
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 1 })
    expect(getFailureCount(p)).toBe(0)
  })

  test('an ambiguous connection get uses the shared two-get qualification before latching, with no reconnect polling', async () => {
    const loop = buildResumeLoop(() => AGENT_DIRECTOR_PENDING_STATE)
    const { h, p } = loop
    expect(await h.launch(p)).toEqual({ key: p, action: 'resumed' })
    h.script({ getFn: () => personaRow(h, p, { state: AGENT_DIRECTOR_PENDING_STATE, launch_started_at: undefined }) })
    const before = personaCallCounts(h, p)
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 2 })
    expect(h.latch.isLatched(p)).toBe(true)
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 2 })
    expect(getFailureCount(p)).toBe(0)
  })

  test.each<[string, () => StatusResult['state'] | Error, boolean]>([
    ['pending', () => AGENT_DIRECTOR_PENDING_STATE, false],
    ['unknown', () => 'future-state' as StatusResult['state'], false],
    ['refused', () => errCallTimeout('get'), false],
    ['ended', () => 'ended' as const, true],
    ['missing', () => MISSING, true],
    ['absent', () => errSpawnNotFound(), true],
  ])('MCP connection is no success when AD reads %s; ambiguous ends hold without replacing the conversation', async (_name, answer, _terminal) => {
    let row: StatusResult['state'] | Error = answer()
    const loop = buildResumeLoop(() => row)
    const { h, p } = loop
    const alive = _buildIsSessionAliveAdapter(() => h.config)
    for (let launch = 0; launch < AMBIGUOUS_RESUME_HOLD_AFTER; launch++) {
      row = MISSING
      expect(await launchPersonaSession(p, h.config)).toBe(LAUNCH_RESUMED_UNREPORTED)
      row = answer()
      const before = personaCallCounts(h, p)
      await promoteConnection(loop)
      await promoteConnection(loop)
      expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ getCalls: 1 })
      expect(getFailureCount(p)).toBe(0)
      row = MISSING
      await alive(p)
      expect(getFailureCount(p)).toBe(0)
    }
    expect(h.latch.record(p)?.latchCase).toBe(LATCH_CASE_RESUME_OUTCOME_UNOBSERVED)
    expect(await h.launch(p)).toEqual({ key: p, action: 'latched' })
    expect(h.stub.calls.resumeCalls).toHaveLength(AMBIGUOUS_RESUME_HOLD_AFTER)
    expect(h.reuseSpawns()).toHaveLength(0)
    const before = personaCallCounts(h, p)
    await promoteConnection(loop)
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({})
  })

  test.each(['teardown', 'reset', 'new launch'] as const)('a late connection get cannot settle or clear the run after %s', async ending => {
    let row: StatusResult['state'] = 'waiting'
    const loop = buildResumeLoop(() => row)
    const { h, p } = loop
    expect(await h.launch(p)).toEqual({ key: p, action: 'resumed' })
    const get = h.stub.client.get.bind(h.stub.client)
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    let held = false
    h.stub.client.get = async params => {
      const result = await get(params)
      if (!held) {
        held = true
        entered.resolve()
        await release.promise
      }
      return result
    }
    try {
      await promoteConnection(loop)
      await entered.promise
      if (ending === 'teardown') forgetLaunchCalls(p)
      else if (ending === 'reset') _resetInFlightLaunches()
      else {
        row = MISSING
        expect(await h.launch(p)).toEqual({ key: p, action: 'resumed' })
      }
      recordFailure(p)
      release.resolve()
      await h.clock.flush()
      expect(getFailureCount(p)).toBe(1)
      // A new record gets its own observation; discarded records do not.
      const before = personaCallCounts(h, p)
      row = 'waiting'
      await promoteConnection(loop)
      expect(callCountsSince(personaCallCounts(h, p), before)).toEqual(ending === 'new launch' ? { getCalls: 1 } : {})
    } finally {
      release.resolve()
      await h.clock.flush()
    }
  })

  // The regression (the silent loop): the resumes went on, about every 90 s at default timings.

  /** How P is launched in a loop case: its launch, settled, and what each launch answers (a resume first, then the fallback). */
  interface LoopEntry {
    readonly launch: (loop: ResumeLoop) => Promise<unknown>
    readonly answers: (p: string) => readonly unknown[]
    /** P's failure count after each launch. */
    readonly counts: readonly number[]
    /** How many counted lines (`resumedLaunchFailedLine`) P's launches log in all. */
    readonly countedLines: number
  }

  const LOOP_ENTRIES: ReadonlyArray<readonly [string, LoopEntry]> = [
    ['the restart path (runRestartRetry), which counts each such resume as one launch failure, with its counted line, the reuse spawn\'s success resetting the count', {
      launch: (loop) => restartRun(loop, loop.p),
      answers: () => [...RUN, 0].map(() => RESTART_OUTCOME_LAUNCHED),
      counts: [...RUN, 0],
      countedLines: N,
    }],
    ['the start pass (spawnForPersona), whose resumes count toward the fallback but never as launch failures, with no counted line', {
      launch: async (loop) => {
        const result = await loop.h.launch(loop.p)
        await loop.h.settle()
        await readPersonaOwnRow(loop.p, { site: 'restart.test', what: 'observe resumed row', ref: loop.refOf(loop.p) })
        return result
      },
      answers: (p) => [...RUN.map(() => ({ key: p, action: 'resumed' })), { key: p, action: 'spawned' }],
      counts: [...RUN, 0].map(() => 0),
      countedLines: 0,
    }],
  ]

  // The regression (the silent loop): the resumes went on, about every 90 s at default timings.
  test.each([...LOOP_ENTRIES.map(([name, entry]) => [name, entry, false] as const), ['Codex missing before report', LOOP_ENTRIES[0]![1], true] as const])('the silent resume loop ends, through %s: after UNREPORTED_RESUME_FALLBACK_AFTER resumes whose row went missing before reporting in, the next launch is one reuse spawn of the same id, never a resume, with one fallback line; each such resume logs one line with its run\'s count; nothing deleted or posted, Q untouched', async (_label, entry, codex) => {
    const loop = buildResumeLoop(() => MISSING, codex ? { harness: { personas: [{ agent: CODEX_PROFILE.agent }, {}] } } : {})
    const { h, p, q } = loop
    const ref = loop.refOf(p)
    const answers: unknown[] = []
    const counts: number[] = []
    expectFallback(loop, false)

    for (let launch = 0; launch <= N; launch++) {
      expectFallback(loop, launch === N)
      answers.push(await entry.launch(loop))
      counts.push(getFailureCount(p))
      expectFallback(loop, launch === N - 1)
    }

    expect(answers).toEqual([...entry.answers(p)])
    expect(counts).toEqual([...entry.counts])
    expect(countedLinesOf(h.errors, p)).toHaveLength(entry.countedLines)
    expect(h.stub.calls.resumeCalls).toEqual(RUN.map(() => (codex ? { instance_id: personaInstanceId(p) } : { instance_id: personaInstanceId(p), delivery: 'busy_send', send_mode: 'steer_turn' })))
    expect(h.reuseSpawns()).toEqual([codex ? expect.objectContaining({ instance_id: personaInstanceId(p), reuse_finished: true,
      agent: CODEX_PROFILE.agent, extra_env: { CSCB_PERSONA: p, CSCB_CRONTABLE_PATH: h.config.cron_table_path, CODEX_HOME: join(h.home, '.codex') } }) : reuseSpawnOf(h, p)])
    expect(resumeEndedLinesOf(h.errors, ref)).toEqual(RUN.map((n) => resumeEndedUnreportedLine({ site: 'restart.test', what: 'observe resumed row' }, ref, MISSING, n)))
    expect(resumeFallbackLinesOf(h.errors, ref)).toEqual([unreportedResumeFallbackLine(ref, N)])
    expect([h.notices, h.episodeNotices, h.capReached]).toEqual([[], [], []])
    expect(personaCallCounts(h, q)).toEqual({})
  })

  test('a resume whose row reports in between counts as a success and ends the run: a resume that ends before reporting in after it is the first of a new run, so the next launch still resumes, and the fallback comes only after UNREPORTED_RESUME_FALLBACK_AFTER in a row', async () => {
    // Resume 2's session reports in, then exits later (a crash after reporting in).
    let crashedAfterReportingIn = false
    const loop = buildResumeLoop((n) => (n === 2 && !crashedAfterReportingIn ? 'waiting' : MISSING))
    const { h, p } = loop
    const ref = loop.refOf(p)
    const counts: number[] = []
    const run = async (): Promise<void> => {
      expect(await restartRun(loop, p)).toBe(RESTART_OUTCOME_LAUNCHED)
      counts.push(getFailureCount(p))
    }

    await run()
    expectFallback(loop, N <= 1)
    await run()
    expectFallback(loop, false)
    crashedAfterReportingIn = true
    for (let i = 0; i < N; i++) {
      await run()
      expectFallback(loop, i + 1 === N)
    }
    expect(h.reuseSpawns()).toEqual([])
    await run()
    expectFallback(loop, false)

    expect(counts).toEqual([1, 0, ...RUN, 0])
    // One counted line per resume that ended before reporting in; none for the one that reported in.
    expect(countedLinesOf(h.errors, p)).toHaveLength(1 + N)
    expect(h.stub.calls.resumeCalls).toHaveLength(2 + N)
    expect(h.reuseSpawns()).toEqual([reuseSpawnOf(h, p)])
    expect(resumeEndedLinesOf(h.errors, ref)).toEqual([1, ...RUN].map((n) => resumeEndedUnreportedLine({ site: 'restart.test', what: 'observe resumed row' }, ref, MISSING, n)))
    expect(resumeFallbackLinesOf(h.errors, ref)).toEqual([unreportedResumeFallbackLine(ref, N)])
  })

  /** A fallback reuse spawn that does not succeed: its answers, the run's outcome, P's count after it, and whether P's timer is armed with the collision cause. */
  const FAILED_REUSES: ReadonlyArray<readonly [string, readonly Error[], RestartRetryOutcome, number, boolean]> = [
    ['collides with a live row twice (its one re-run of get-then-act included): refused, nothing counted, the collision cause armed', [errInstanceIdCollision(), errInstanceIdCollision()], RESTART_OUTCOME_REFUSED, N, true],
    ['fails to launch (ErrTmuxSessionCreate): one counted launch failure', [errTmuxSessionCreate('spawn')], RESTART_OUTCOME_COUNTED_FAILURE, N + 1, false],
  ]

  test.each(FAILED_REUSES)('a fallback reuse spawn that %s: the run of resumes stays, so the next launch is a reuse spawn again, never a resume, and its success resets the count', async (_label, failures, outcome, count, collisionArmed) => {
    const loop = buildResumeLoop(() => MISSING, { reuseFailures: failures })
    const { h, p } = loop
    const ref = loop.refOf(p)
    for (let i = 0; i < N; i++) expect(await restartRun(loop, p)).toBe(RESTART_OUTCOME_LAUNCHED)
    expectFallback(loop, true)

    expect(await restartRun(loop, p)).toBe(outcome)
    expectFallback(loop, true)

    expect(getFailureCount(p)).toBe(count)
    expect(h.reuseSpawns()).toHaveLength(failures.length)
    // One fallback line for each reuse spawn: the re-run of get-then-act decides again.
    expect(resumeFallbackLinesOf(h.errors, ref)).toHaveLength(failures.length)
    expect(h.triggers.some((t) => t.key === p && t.kind === UNAVAILABLE_RETRY_CAUSE_COLLISION)).toBe(collisionArmed)

    expect(await restartRun(loop, p)).toBe(RESTART_OUTCOME_LAUNCHED)
    expectFallback(loop, false)

    expect(h.stub.calls.resumeCalls).toHaveLength(N)
    expect(h.reuseSpawns()).toEqual([...failures, undefined].map(() => reuseSpawnOf(h, p)))
    expect(resumeFallbackLinesOf(h.errors, ref)).toEqual([...failures, undefined].map(() => unreportedResumeFallbackLine(ref, N)))
    expect(getFailureCount(p)).toBe(0)
  })

  test('the teardown\'s forget (forgetLaunchCalls) drops P\'s resumed launch still waiting on its row, and only P\'s: once both rows end, P\'s read logs and counts nothing, while Q\'s counts one launch failure', async () => {
    let ended = false
    const loop = buildResumeLoop(() => (ended ? MISSING : AGENT_DIRECTOR_PENDING_STATE))
    const { h, p, q } = loop
    for (const key of [p, q]) expect(await restartRun(loop, key)).toBe(RESTART_OUTCOME_LAUNCHED)

    h.teardown(p)

    forgetLaunchCalls(p)
    ended = true
    for (const key of [p, q]) await readPersonaOwnRow(key, { site: 'restart.test', what: 'a read after the rows ended', ref: loop.refOf(key) })

    expect([getFailureCount(p), getFailureCount(q)]).toEqual([0, 1])
    expect(resumeEndedLinesOf(h.errors, loop.refOf(p))).toEqual([])
    expect(resumeEndedLinesOf(h.errors, loop.refOf(q))).toHaveLength(1)
  })

  test.each([false, true])('a resume that ends before reporting in with P one failure below the cap is counted to the cap: the cap notice fires once, and a later read of its ended row counts nothing more (Codex=%s)', async codex => {
    const loop = buildResumeLoop(() => MISSING, codex ? { harness: { personas: [{ agent: CODEX_PROFILE.agent }, {}] } } : {})
    const { h, p, q } = loop
    const ref = loop.refOf(p)
    for (let i = 1; i < RESTART_FAILURE_CAP; i++) recordFailure(p)

    expect(await restartRun(loop, p)).toBe(RESTART_OUTCOME_LAUNCHED)

    expect([getFailureCount(p), h.capReached]).toEqual([RESTART_FAILURE_CAP, [p]])
    expect(h.notices).toEqual([{ key: p, text: restartCapReachedNoticeText() }])
    const beforeRead = personaCallCounts(h, p)
    await readPersonaOwnRow(p, { site: 'restart.test', what: 'a later read', ref })
    expect(callCountsSince(personaCallCounts(h, p), beforeRead)).toEqual({ getCalls: 1 })
    expect([getFailureCount(p), h.capReached]).toEqual([RESTART_FAILURE_CAP, [p]])
    expect(h.notices).toEqual([{ key: p, text: restartCapReachedNoticeText() }])
    expect(resumeEndedLinesOf(h.errors, ref)).toEqual([resumeEndedUnreportedLine({ site: 'restart.test', what: 'observe resumed row' }, ref, MISSING, 1)])
    expect(countedLinesOf(h.errors, p)).toHaveLength(1)
    expect([h.stub.calls.killCalls, h.stub.calls.deleteCalls]).toEqual([[], []])
    expect(personaCallCounts(h, q)).toEqual({})
    expect(getFailureCount(q)).toBe(0)
  })

  test('a pending resumed row reports waiting later: the authoritative own-row read resets the earlier failure exactly once', async () => {
    let reported = false
    const loop = buildResumeLoop(() => reported ? 'waiting' : AGENT_DIRECTOR_PENDING_STATE)
    recordFailure(loop.p)
    expect(await restartRun(loop, loop.p)).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(getFailureCount(loop.p)).toBe(1)
    reported = true
    for (let n = 0; n < 2; n++) await readPersonaOwnRow(loop.p, { site: 'restart.test', what: 'later reported row', ref: loop.refOf(loop.p) })
    expect(getFailureCount(loop.p)).toBe(0)
    expect(resumeEndedLinesOf(loop.h.errors, loop.refOf(loop.p))).toEqual([])
    expect(loop.h.capReached).toEqual([])
  })

  async function handedOverPending(failures: number): Promise<{ readonly loop: ResumeLoop; readonly setRow: (row: StatusResult['state'] | Error) => void }> {
    let row: StatusResult['state'] | Error = AGENT_DIRECTOR_PENDING_STATE
    const loop = buildResumeLoop(() => row)
    for (let i = 0; i < failures; i++) recordFailure(loop.p)
    expect(await restartRun(loop, loop.p)).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(getFailureCount(loop.p)).toBe(failures)
    return { loop, setRow: (next) => { row = next } }
  }

  /**
   * One health tick body over persona `key` alone (`_runHealthCheckTickForTest`),
   * its liveness read the production adapter over the harness's configuration
   * and its cap query the real one, as `main()` binds them; never connected.
   * Resolves with the keys it scheduled a restart for.
   */
  async function healthTick(loop: ResumeLoop, key: string): Promise<string[]> {
    const scheduled: string[] = []
    initHealthCheck({
      getPersonas: () => ({ [key]: loop.cwdOf(key) }),
      isShuttingDown: () => false,
      isSessionAlive: _buildIsSessionAliveAdapter(() => loop.h.config),
      isSessionConnected: () => false,
      isRestartPendingOrActive,
      isLaunchInFlight,
      isAtCap: (k) => isAtCap(k, RESTART_FAILURE_CAP),
      statRoute: async () => true,
      scheduleRestart: (k) => void scheduled.push(k),
    })
    try {
      await _runHealthCheckTickForTest()
    } finally {
      _resetHealthCheckState()
    }
    return scheduled
  }

  /** A read of the row of P's handed-over resume that ends it before reporting in: what the row reads, and the state its line names. */
  const ENDED_READS: ReadonlyArray<readonly [string, () => StatusResult['state'] | Error, string]> = [
    ['missing', () => MISSING, MISSING],
    ['gone (ErrSpawnNotFound)', () => errSpawnNotFound(), RESUME_READ_NO_ROW],
  ]

  // A read inside a restart run, or the health tick's, can take P to the cap
  // (its handed-over resume ended before reporting in, a counted failure):
  // nothing more is killed, launched or scheduled for P.
  test.each(ENDED_READS)('the restart path\'s run (runRestartRetry, which a full-mode retry calls) whose liveness probe reads the row of P\'s handed-over resume %s, with P one failure below the cap: the probe counts it to the cap (one cap notice, one counted line) and the run answers capped before its relaunch decision, with one line: no kill and no launch call', async (_label, read, state) => {
    const { loop, setRow } = await handedOverPending(RESTART_FAILURE_CAP - 1)
    const { h, p } = loop
    const before = personaCallCounts(h, p)
    setRow(read())

    expect(await restartRun(loop, p)).toBe(RESTART_OUTCOME_CAPPED)

    // The probe's status only: no kill, spawn, get or resume.
    expect(callCountsSince(personaCallCounts(h, p), before)).toEqual({ statusCalls: 1 })
    expect([getFailureCount(p), h.capReached, h.notices.filter((n) => n.key === p).length]).toEqual([RESTART_FAILURE_CAP, [p], 1])
    expect(countedLinesOf(h.errors, p)).toHaveLength(1)
    expect(resumeEndedLinesOf(h.errors, `persona=${p}`)).toEqual([resumeEndedUnreportedLine(LIVENESS_STATUS_SITE, `persona=${p}`, state, 1)])
    expect(h.errors.filter((line) => line === restartCapReachedLine(p, 'before its relaunch decision') || line === restartCapReachedLine(p, 'before its launch'))).toEqual([restartCapReachedLine(p, 'before its relaunch decision')])
  })

  test.each(ENDED_READS)('a health tick whose liveness read finds the row of P\'s handed-over resume %s, with P one failure below the cap: the read counts it to the cap (one cap notice, one counted line), and the tick skips P with one at-cap line: no restart scheduled', async (_label, read) => {
    const { loop, setRow } = await handedOverPending(RESTART_FAILURE_CAP - 1)
    const { h, p } = loop
    setRow(read())

    expect(await healthTick(loop, p)).toEqual([])

    expect([getFailureCount(p), h.capReached, h.notices.filter((n) => n.key === p).length]).toEqual([RESTART_FAILURE_CAP, [p], 1])
    expect(countedLinesOf(h.errors, p)).toHaveLength(1)
    expect(h.errors.filter((line) => line === healthCheckAtCapSkipLine(p))).toHaveLength(1)
  })

  // The sequence enters at step 2, its `get`, as the stuck-launch abort's
  // does: a step-1 kill is CSCB's own kill of the row, which ends P's resumed
  // launch with nothing counted (the own-kill cases below).
  test.each(ENDED_READS)('the live-row sequence entered at step 2, P one failure below the cap when it started, whose get reads the row of P\'s handed-over resume %s: the get counts it to the cap, and step 6 makes no launch call: not launched (capped), one line, nothing more counted or armed', async (_label, read, state) => {
    const { loop, setRow } = await handedOverPending(RESTART_FAILURE_CAP - 1)
    const { h, p } = loop
    setRow(read())
    const before = personaCallCounts(h, p)

    expect(await h.runSequence(p, { lastReadState: AGENT_DIRECTOR_PENDING_STATE, entryStep: LIVE_ROW_SEQUENCE_ENTRY_GET })).toMatchObject({
      kind: LIVE_ROW_OUTCOME_NOT_LAUNCHED,
      launchKind: LIVE_ROW_LAUNCH_REUSE,
      notLaunched: LIVE_ROW_NOT_LAUNCHED_CAPPED,
    })

    const since = callCountsSince(personaCallCounts(h, p), before)
    // No kill and no launch call: no spawn and no resume.
    expect([since.killCalls ?? 0, since.spawnCalls ?? 0, since.resumeCalls ?? 0]).toEqual([0, 0, 0])
    expect([getFailureCount(p), h.capReached, h.notices.filter((n) => n.key === p).length]).toEqual([RESTART_FAILURE_CAP, [p], 1])
    expect(countedLinesOf(h.errors, p)).toHaveLength(1)
    // The sequence's own get settled it.
    expect(resumeEndedLinesOf(h.errors, `persona=${p}`)).toEqual([resumeEndedUnreportedLine({ site: LIVE_ROW_SEQUENCE_SITE, what: 'get' }, `persona=${p}`, state, 1)])
    expect(h.errors.filter((line) => line === sequenceLaunchAtCapLine(loop.refOf(p)))).toHaveLength(1)
    expect(h.controller.armedKeys()).toEqual([])
  })

  // Its counterpart: a sequence that began with P at the cap (a restart's
  // re-attempt at the cap handing off) is launched, as that restart's own
  // launch would be, though a read in it counts one more failure.
  test('the live-row sequence entered at step 2 with P already at the cap when it started, whose get reads the row of P\'s handed-over resume missing and counts one more failure: step 6 still launches its one reuse spawn, with no at-cap line and no second cap notice, and the launch\'s success resets the count', async () => {
    const { loop, setRow } = await handedOverPending(RESTART_FAILURE_CAP - 1)
    const { h, p } = loop
    // P reaches the cap before the sequence starts: one more counted launch failure, with its one cap notice.
    recordLaunchResultOutsideRestartWork(p, false)
    expect([getFailureCount(p), h.capReached]).toEqual([RESTART_FAILURE_CAP, [p]])
    setRow(MISSING)

    expect(await h.runSequence(p, { lastReadState: AGENT_DIRECTOR_PENDING_STATE, entryStep: LIVE_ROW_SEQUENCE_ENTRY_GET })).toMatchObject({
      kind: LIVE_ROW_OUTCOME_LAUNCHED,
      launchKind: LIVE_ROW_LAUNCH_REUSE,
      result: { key: p, action: 'spawned' },
    })

    expect(h.reuseSpawns()).toEqual([reuseSpawnOf(h, p)])
    expect(h.stub.calls.killCalls).toEqual([])
    expect(h.errors.filter((line) => line === sequenceLaunchAtCapLine(loop.refOf(p)))).toEqual([])
    // The get counted the resume (past the cap, so no second notice); the reuse's success then reset the count.
    expect(resumeEndedLinesOf(h.errors, `persona=${p}`)).toEqual([resumeEndedUnreportedLine({ site: LIVE_ROW_SEQUENCE_SITE, what: 'get' }, `persona=${p}`, MISSING, 1)])
    expect(countedLinesOf(h.errors, p)).toHaveLength(1)
    expect([getFailureCount(p), h.capReached]).toEqual([0, [p]])

  })

  /** A read of the row of P's handed-over resume that settles nothing: a failed read, or a state CSCB does not know. */
  const UNSETTLING_READS: ReadonlyArray<readonly [string, () => StatusResult['state'] | Error]> = [
    ['answers UNAVAILABLE (ErrCallTimeout)', () => errCallTimeout('status')],
    ['answers UNAVAILABLE (ErrTmuxUnresponsive)', () => errTmuxUnresponsive('status')],
    ['reads a state CSCB does not know', () => 'not-a-known-state' as StatusResult['state']],
  ]

  test.each(UNSETTLING_READS)('a read of the row of P\'s handed-over resume that %s (a liveness status and an own-row get) leaves it unsettled: nothing counted and no line of an ended resume; a later read of waiting counts the resume as a success, resetting P\'s failure on record', async (_label, read) => {
    const { loop, setRow } = await handedOverPending(1)
    const { h, p } = loop
    const ref = loop.refOf(p)
    const isSessionAlive = _buildIsSessionAliveAdapter(() => h.config)
    setRow(read())

    await isSessionAlive(p)
    await readPersonaOwnRow(p, { site: 'restart.test', what: 'a get of the row', ref })

    expect(getFailureCount(p)).toBe(1)
    expect([...resumeEndedLinesOf(h.errors, ref), ...resumeEndedLinesOf(h.errors, `persona=${p}`)]).toEqual([])
    expect(countedLinesOf(h.errors, p)).toEqual([])

    setRow('waiting')
    await isSessionAlive(p)

    expect(getFailureCount(p)).toBe(0)
    expect([...resumeEndedLinesOf(h.errors, ref), ...resumeEndedLinesOf(h.errors, `persona=${p}`)]).toEqual([])
    expect(h.capReached).toEqual([])
  })

  // The stuck-launch abort, in its production order: the

  // sequence, which keeps the conversation. The abort's own kill ends P's
  // resumed launch, which is no failed resume.

  /** Run `act` as the stub's first `kill` is called, before that kill goes on. */
  function onFirstKill(h: RecoveryHarness, act: () => unknown): void {
    const kill = h.stub.client.kill.bind(h.stub.client)
    let done = false
    h.stub.client.kill = async (params) => {
      if (!done) {
        done = true
        await act()
      }
      return kill(params)
    }
  }

  /** A read of P's row after CSCB's own kill of it, through the shared own-row read. */
  const readAfterKill = (ref: string): OwnRowReadSite => ({ site: 'restart.test', what: 'a read after the kill', ref })

  // A read from another path (a health tick's liveness read) while the
  // abort's kill of the row runs: a finished row is that kill's own end, so
  // it settles nothing, whatever the kill then answers; a row read reported
  // in is still the resume's success.

  // An old-life wait's kill of a persona's own `cscb_<key>`
  // row holds that persona's resumed launch, as the persona's own kills do;
  // a wait's kill of another persona's row holds nothing of P's. Each wait
  // is on apply step 1's hold of that persona's own row.
  test.each<[string, (loop: ResumeLoop) => string, number]>([
    ['P\'s own row: the read settles nothing, and the kill, which ends P\'s launch, drops its record, so a later read counts nothing', (loop) => loop.p, 0],
    ['Q\'s own row: the read settles P\'s resume as ended before reporting in, one counted launch failure, and a later read counts nothing more', (loop) => loop.q, 1],
  ])('a liveness read of P\'s row (its handed-over resume) while an old-life wait kills %s', async (_label, heldKey, counted) => {
    const { loop, setRow } = await handedOverPending(1)
    const { h, p } = loop
    const ref = loop.refOf(p)
    const id = personaInstanceId(heldKey(loop))
    const isSessionAlive = _buildIsSessionAliveAdapter(() => h.config)
    const countsAtRead: number[] = []
    onFirstKill(h, async () => {
      setRow(MISSING)
      await isSessionAlive(p)
      countsAtRead.push(getFailureCount(p))
    })
    beginApplyHold(h, heldKey(loop))

    await h.runOldLifeWait(id)

    expect(h.stub.calls.killCalls[0]).toEqual({ instance_id: id })
    expect(countsAtRead).toEqual([1 + counted])
    await readPersonaOwnRow(p, readAfterKill(ref))
    expect(getFailureCount(p)).toBe(1 + counted)
    expect(countedLinesOf(h.errors, p)).toHaveLength(counted)
    expect([...resumeEndedLinesOf(h.errors, ref), ...resumeEndedLinesOf(h.errors, `persona=${p}`)]).toEqual(
      counted === 1 ? [resumeEndedUnreportedLine(LIVENESS_STATUS_SITE, `persona=${p}`, MISSING, 1)] : [],
    )
  })
})

// ---------------------------------------------------------------------------
// a read that settles a resumed launch before the launch caller hands
// it over
//

// for the launch it follows to settle. A read made elsewhere (a health tick,
// a retry) can land first, between the resume's after-launch step, which
// makes its record, and the restart path's `launchSession`, which hands it
// over as it returns. The after-launch step's pending-only arm is its one
// call out in that window, so the case's outage trigger sink applies one
// own-row `status` answer there (`applyOwnRowStatusStep`, the step every
// own-row `status` goes through) and notes P's failure count at that read.
// One persona, its own claude_config_dir; its optimistic spawn collides with
// its `ended` row, which it resumes, and every `status` reads `state`.
// ---------------------------------------------------------------------------

describe('a read that settles a resumed launch before its hand-over: nothing counted at the read, counted once at the hand-over', () => {
  let dir: string
  let errLines: string[]
  let origConsoleError: typeof console.error

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-resume-read-first-'))
    errLines = []
    origConsoleError = console.error
    console.error = (...args: unknown[]) => { errLines.push(args.map(String).join(' ')) }
    setSessionNotifier(() => {})
    _resetInFlightLaunches()
    _setSpawnHomeDir(dir)
    setCscbServerLabelValue(cscbServerLabelValue(realpathSync(dir)))

  })

  afterEach(async () => {
    await forgetLaunchRecords()
    console.error = origConsoleError
    resetClientForTests()
    _resetOutageState()
    setSessionNotifier(undefined)
    _resetSpawnHomeDir()

    rmSync(dir, { recursive: true, force: true })
    assertNoLeak({ errLines })
  })

  /** The read the case lands before the hand-over. */
  const EARLY_READ = { site: 'restart.test', what: 'a status read before the hand-over' } as const

  test.each<[string, StatusResult['state'], number, number]>([
    ['waiting (reported in)', 'waiting', 1, 0],
    ['missing (ended before reporting in)', LIVENESS_DEAD_ROW_MISSING, 0, 1],
  ])('the row read %s first: P\'s failure count is unchanged at that read, and the launch is counted once, at the hand-over; the approver\'s read after it counts nothing more', async (_label, state, before, after) => {
    const configDir = join(dir, 'claude-config')
    mkdirSync(configDir)
    const config = makeMultiPersonaConfig([{ name: 'Alpha Desk', claude_config_dir: configDir }], dir, { agent_director_poll_interval_ms: 1 })
    installAppliedLookup(() => config)
    const [a] = config.personas as [Persona]
    mkdirSync(a.working_directory, { recursive: true })
    const ref = renderPersonaRef(a.name, a.key)
    const at = { ...EARLY_READ, ref }
    const stub = makeStubClient({
      spawnQueue: [cannedErr<SpawnResult>(errInstanceIdCollision())],
      getResult: cannedGetResult({ state: LIVENESS_DEAD_ROW_ENDED, session_id: 'a-session-id' }, a, dir),
      statusResult: cannedStatusResult({ state }),
    })
    const countsAtRead: number[] = []
    initOutageState({
      notify: () => {},
      getClient: () => stub as unknown as Client,
      triggerSink: {
        arm: () => true,
        armPendingOnly: (key) => {
          applyOwnRowStatusStep(key, { result: cannedStatusResult({ state }) }, at)
          countsAtRead.push(getFailureCount(key))
        },
      },
    })
    setClientForTests(stub as unknown as Client)
    for (let i = 0; i < before; i++) recordFailure(a.key)

    expect(await launchPersonaSession(a.key, config)).toBe(LAUNCH_RESUMED_UNREPORTED)

    expect(countsAtRead).toEqual([before])
    expect(getFailureCount(a.key)).toBe(after)

    expect(getFailureCount(a.key)).toBe(after)
    expect(resumeEndedLinesOf(errLines, ref)).toEqual(after === 1 ? [resumeEndedUnreportedLine(at, ref, state, 1)] : [])
    expect(countedLinesOf(errLines, a.key)).toHaveLength(after)
  })
})

// dead evidence takes the existing launch path even with
// an installed upgrade inspector; live/pending and unknown keep their gates.
describe('guard: restart liveness with upgrade inspection installed', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'e4-restart-inspection-')) })
  afterEach(() => { cancelAllRestartTimers(); resetClientForTests(); rmSync(dir, { recursive: true, force: true }) })

  test.each([
    ['absent row', errSpawnNotFound()],
    ['ended row', cannedStatusResult({ state: 'ended' })],
    ['missing row', cannedStatusResult({ state: 'missing' })],
  ] as const)('%s bypasses inspection and launches through ordinary recovery', async (_label, answer) => {
    const config = makeMultiPersonaConfig([{ name: 'upgrade_probe_bot' }], dir)
    const persona = config.personas[0]!
    const calls = makeStubCallLog()
    setClientForTests(makeStubClient({ ...calls, statusFn: () => answer }) as unknown as Client)
    const deps = makeDeps()
    deps.isSessionAlive = _buildIsSessionAliveAdapter(() => config)
    const inspections: string[] = []
    deps.inspectUpgrade = async key => { inspections.push(key); throw new Error('dead row must bypass upgrade inspection') }
    recordFailure(persona.key)
    initRestart(deps)
    expect(await runRestartRetry(persona.key, persona.working_directory, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(calls.statusCalls).toEqual([{ instance_id: personaInstanceId(persona.key) }])
    expect(inspections).toEqual([])
    expect(deps.killSessionCalls).toEqual([])
    expect(deps.launchSessionCalls).toEqual([{ key: persona.key, cwd: persona.working_directory, sessionId: undefined }])
    expect(deps.reconnectSessionCalls).toEqual([])
    expect(getFailureCount(persona.key)).toBe(0)
  })

  test.each([
    ['live', LIVENESS_READING_LIVE, RESTART_OUTCOME_RECONNECT_DEFERRED, true],
    ['pending', LIVENESS_READING_PENDING, RESTART_OUTCOME_RECONNECT_DEFERRED, true],
    ['unknown', LIVENESS_READING_UNKNOWN, RESTART_OUTCOME_LIVENESS_UNKNOWN, false],
  ] as const)('%s retains the inspection or unknown-read gate', async (_label, reading, expected, inspected) => {
    const deps = makeDeps({ isSessionAliveResult: reading, isSessionConnectedResult: true })
    const inspections: string[] = []
    deps.inspectUpgrade = async key => { inspections.push(key); return true }
    initRestart(deps)
    expect(await runRestartRetry('upgrade_probe_bot', dir, () => false)).toBe(expected)
    expect(inspections).toEqual(inspected ? ['upgrade_probe_bot'] : [])
    expect([deps.killSessionCalls, deps.launchSessionCalls, deps.reconnectSessionCalls]).toEqual([[], [], []])
    expect(deps.armRetryTimerCalls).toEqual(inspected ? [] : ['upgrade_probe_bot'])
    expect(getFailureCount('upgrade_probe_bot')).toBe(0)
  })
})

// Installation discovery is not an observation of the agent.
describe('installation failure defers recovery until authoritative agent state', () => {
  let dir: string
  let episodes: ReturnType<typeof createPersonaEpisodes> | undefined
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'jpf-install-outage-')) })
  afterEach(() => {
    episodes?.close()
    episodes = undefined
    cancelAllRestartTimers()
    resetClientForTests()
    _resetOutageState()
    rmSync(dir, { recursive: true, force: true })
  })

  const READINGS: ReadonlyArray<readonly [string, LivenessReading | undefined]> = [
    ['typed ErrSystemInstallDisappeared through the real adapter', undefined],
    ['legacy exported reading', LIVENESS_READING_DEAD_INSTALL_GONE],
    ['legacy dead-shaped reading', { kind: LIVENESS_READING_DEAD.kind, source: LIVENESS_DEAD_SOURCE_INSTALL_GONE }],
    ['legacy dead shape with an unreadable source', Object.defineProperty({ kind: LIVENESS_READING_DEAD.kind }, 'source', { get() { throw new Error('unreadable source') } })],
  ]

  test.each(READINGS.flatMap(([label, reading]) => [false, true].map(reprobe => [`${label}, ${reprobe ? 're-probe' : 'initial probe'}`, reprobe, reading] as const)))('%s preserves the outage, failure count and slow episode; a later missing row permits recovery', async (_label, reprobe, reading) => {
    const config = makeMultiPersonaConfig([{ name: 'outage_bot' }], dir)
    const p = config.personas[0]!
    const calls = makeStubCallLog()
    let authoritative = false
    let reads = 0
    const stub = makeStubClient({
      ...calls,
      statusFn: () => authoritative ? cannedStatusResult({ state: 'missing' }) : errSystemInstallDisappeared('status'),
    })
    setClientForTests(stub as unknown as Client)
    const notices: Array<[string, string]> = []
    initOutageState({ notify: (key, text) => { notices.push([key, text]) }, getClient: () => stub as unknown as Client })
    episodes = createPersonaEpisodes({ sink: (key, text) => { notices.push([key, text]) }, log: () => {}, clock: createFakeClock() })
    const slow = createSlowRecoveryTracker({ episodes, log: () => {} })
    for (let i = 0; i < SLOW_RECOVERY_POST_THRESHOLD; i++) slow.noteLive(p.key)
    const before = notices.slice()
    const deps = makeDeps({ restartDelay: 0 })
    const adapter = _buildIsSessionAliveAdapter(() => config)
    deps.isSessionAlive = async key => {
      deps.isSessionAliveCalls.push(key)
      if (!authoritative && reprobe && reads++ === 0) return LIVENESS_READING_LIVE
      return authoritative || reading === undefined ? adapter(key) : reading
    }
    deps.reconnectSession = async key => { deps.reconnectSessionCalls.push(key); return ESCALATE_DEAD_WORKING_GONE }
    deps.slowRecovery = slow
    recordFailure(p.key)
    initRestart(deps)

    expect(await runRestartRetry(p.key, p.working_directory, () => false)).toBe(RESTART_OUTCOME_LIVENESS_UNKNOWN)
    expect(deps.isSessionAliveCalls).toEqual(Array(reprobe ? 2 : 1).fill(p.key))
    expect(deps.reconnectSessionCalls).toEqual(reprobe ? [p.key] : [])
    expect([deps.killSessionCalls, deps.launchSessionCalls, deps.onCapReachedCalls]).toEqual([[], [], []])
    expect(deps.armRetryTimerCalls).toEqual([p.key])
    expect(getFailureCount(p.key)).toBe(1)
    expect([slow.count(p.key), slow.isOpen(p.key)]).toEqual([SLOW_RECOVERY_POST_THRESHOLD, true])
    if (reading === undefined) {
      expect([...getOutageFlags(p.key)]).toEqual(['ad-unreachable'])
      expect(notices.slice(before.length)).toHaveLength(1)
      expect(notices.at(-1)![1]).toContain('agent-director unreachable')
    } else {
      expect(notices).toEqual(before)
    }
    expect(calls.killCalls).toEqual([])

    authoritative = true
    expect(await runRestartRetry(p.key, p.working_directory, () => false)).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(deps.launchSessionCalls).toEqual([{ key: p.key, cwd: p.working_directory, sessionId: undefined }])
    expect(deps.killSessionCalls).toEqual([])
    expect([...getOutageFlags(p.key)]).toEqual([])
    expect(getFailureCount(p.key)).toBe(0)
    expect([slow.count(p.key), slow.isOpen(p.key)]).toEqual([0, false])
  })
})

// ---------------------------------------------------------------------------
// SR-4.6 through the restart path (the health check's and retry's relaunch,
// `runRestartRetry`) on the recovery harness: a finished row written by the
// other Agent is relaunched by the ordinary run, whose collision get finds the
// switch: one switch line and one reuse naming the Bot's configured Agent,
// never a resume; nothing counted; the Claude neighbour untouched. An
// unreadable Agent defers with its one line and no launch call; a matching
// row resumes (the control).
// ---------------------------------------------------------------------------

describe('an Agent Switch through the restart path\'s relaunch, both directions', () => {
  let harness: RecoveryHarness | undefined
  afterEach(() => {
    const h = harness
    harness = undefined
    setSystemPromptPreparer(undefined)
    if (h === undefined) return
    try {
      expect(h.stub.calls.deleteCalls).toEqual([])
      assertNoLeak(h.captured())
    } finally { h.cleanup() }
  })

  const OTHER = { [CLAUDE_PROFILE.agent]: CODEX_PROFILE.agent, [CODEX_PROFILE.agent]: CLAUDE_PROFILE.agent } as Record<SupportedAgent, SupportedAgent>

  /** One restart run for P on `agent`, its finished row's `agent` reading `rowAgent` until a reuse starts a new life. */
  async function relaunchOver(agent: SupportedAgent, rowAgent: unknown) {
    const h = (harness = makeRecoveryHarness({ alertThresholdMs: false, personas: [{ agent }, {}] }))
    setSystemPromptPreparer(createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir, removeLegacyReplyHooks: () => {}, log: line => h.errors.push(line) }))
    const p = h.keys[0]!, q = h.keys[1]!, id = personaInstanceId(p)
    let replaced = false
    const url: Record<string, string> = agentProfileFor(agent).mcpUrlChangeStartsNewConversation ? { mcp_url: botMcpUrlLabelValue(botMcpUrl(h.config)) } : {}
    h.script({
      spawnFn: (params) => params.instance_id !== id ? undefined : params.reuse_finished === true ? ((replaced = true), cannedSpawnResult(id, 'ok')) : errInstanceIdCollision(),
      getFn: (params) => params.instance_id !== id ? undefined : replaced
        ? personaRow(h, p, { state: 'waiting' })
        : personaRow(h, p, { state: LIVENESS_DEAD_ROW_MISSING, session_id: 'a-session-id', agent: rowAgent as string, labels: { ...personaRow(h, p).labels, ...url } }),
      statusFn: (params) => params.instance_id !== id ? undefined : cannedStatusResult({ state: replaced ? 'waiting' : LIVENESS_DEAD_ROW_MISSING }),
    })
    const outcome = await runRestartRetry(p, personaOf(h, p).working_directory, isLaunchInFlight)
    await h.settle()
    const ref = renderPersonaRef(personaOf(h, p).name, p)
    const agentLines = [...h.errors, ...h.lines].filter((line) => line.includes(' agent changed from ') || line.includes("its row's agent could not be read"))
    return { h, p, q, outcome, ref, agentLines }
  }

  test.each([CLAUDE_PROFILE.agent, CODEX_PROFILE.agent])('a %s Bot whose finished row is the other Agent\'s: the run relaunches with one reuse naming the Bot\'s Agent; one switch line; no resume, nothing counted', async (agent) => {
    const { h, p, q, outcome, ref, agentLines } = await relaunchOver(agent, OTHER[agent])
    expect(outcome).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(h.stub.calls.resumeCalls).toEqual([])
    expect(h.stub.calls.spawnCalls.filter((call) => call.reuse_finished === true)).toEqual([expect.objectContaining({ instance_id: personaInstanceId(p), agent, template: agentProfileFor(agent).templateName })])
    expect(agentLines).toEqual([agentSwitchFreshStartLine(ref, OTHER[agent], agent)])
    expect(getFailureCount(p)).toBe(0)
    expect(h.stub.calls.spawnCalls.filter((call) => call.instance_id === personaInstanceId(q))).toEqual([])
  })

  test.each([CLAUDE_PROFILE.agent, CODEX_PROFILE.agent])('a %s Bot whose finished row\'s Agent cannot be read: one defer line, no reuse and no resume', async (agent) => {
    const { h, outcome, ref, agentLines } = await relaunchOver(agent, undefined)
    expect(outcome).not.toBe(RESTART_OUTCOME_LAUNCHED)
    expect([h.stub.calls.resumeCalls, h.stub.calls.spawnCalls.filter((call) => call.reuse_finished === true)]).toEqual([[], []])
    expect(agentLines).toEqual([agentUnreadableDeferLine(ref)])
  })

  test.each([CLAUDE_PROFILE.agent, CODEX_PROFILE.agent])('the control: a %s Bot whose finished row matches resumes with current Claude delivery or Codex instance id only', async (agent) => {
    const { h, p, outcome, agentLines } = await relaunchOver(agent, agent)
    expect(outcome).toBe(RESTART_OUTCOME_LAUNCHED)
    expect(h.stub.calls.resumeCalls).toEqual([agent === CLAUDE_PROFILE.agent
      ? { instance_id: personaInstanceId(p), delivery: 'busy_send', send_mode: 'steer_turn' }
      : { instance_id: personaInstanceId(p) }])
    expect(agentLines).toEqual([])
  })
})

/** Pre-existing running rows for recovery controls; applied Agent is independent.
 * Later ordinary reads and Launch Calls remain responsible for replacing them. */
function makeRecoveryHarness(options: Parameters<typeof makeBaseRecoveryHarness>[0] = {}) {
  const h = makeBaseRecoveryHarness(options)
  for (const persona of h.config.personas) {
    observeRunningAgentRow(persona.key, personaRow(h, persona.key, { agent: 'claude' }))
  }
  return h
}


describe('resume preparation during scheduled recovery', () => {
  test.each(RESUME_REFUSALS.flatMap(([cause]) =>
    (['health', 'lost message', 'restart'] as const).map(route => [cause, route] as const),
  ))('%s during %s recovery keeps the existing failures and does not schedule another launch', async (cause, route) => {
    const h = makeRecoveryHarness({ resumeEnabled: true, sessionRestartDelay: 1, latchRecheck: true })
    const key = h.keys[0]!, cwd = personaOf(h, key).working_directory
    const refusal = resumeRefusal(cause)
    const row = personaRow(h, key, { state: 'ended', session_id: 'kept-on-restart' })
    _setRestartNow(h.clock.now)
    _setRestartTimerClock(h.clock)
    h.script({
      getResult: row, statusResult: cannedStatusResult({ state: row.state }),
      spawnError: errInstanceIdCollision(), resumeError: refusal.error,
    })
    initHealthCheck({
      getPersonas: () => ({ [key]: cwd }), isShuttingDown: () => false,
      isSessionAlive: _buildIsSessionAliveAdapter(() => h.config), isSessionConnected: () => false,
      isRestartPendingOrActive, isLaunchInFlight, isLatched: k => h.latch.isLatched(k),
      isAtCap: k => isAtCap(k, RESTART_FAILURE_CAP), statRoute: async () => true, scheduleRestart,
    })
    try {
      recordFailure(key)
      if (route === 'health') await _runHealthCheckTickForTest()
      else if (route === 'lost message') {
        expect(await h.loseMessage(key)).toMatchObject({ acknowledged: true, stored: 1, restartRequested: true })
      } else scheduleRestart(key, cwd)
      expect(isRestartPendingOrActive(key)).toBe(true)
      await h.advance(nextBackoffDelay(key, h.config.session_restart_delay) * 1000)
      await h.serializer.whenIdle(key)
      await h.settle()
      const before = callCounts(h)
      expect(before).toEqual({ statusCalls: route === 'restart' ? 1 : 2, spawnCalls: 1, getCalls: 1, resumeCalls: 1 })
      expect(h.stub.calls.resumeCalls[0]?.instance_id).toBe(row.instance_id)
      expectResumeHeld(h, key, cause, refusal, 1)
      await h.advance(2 * UNAVAILABLE_RETRY_CEILING_S * 1000)
      expect(callCounts(h)).toEqual(before)
      // The independent health tick still observes a latched row for outage recovery.
      await _runHealthCheckTickForTest()
      const afterTick = callCounts(h)
      expect(callCountsSince(afterTick, before)).toEqual({ statusCalls: 1 })
      expect(await runRestartRetry(key, cwd, isLaunchInFlight)).toBe(RESTART_OUTCOME_LATCHED)
      expect(await h.loseMessage(key)).toMatchObject({ acknowledged: true, stored: 1, restartRequested: false, calls: {} })
      expect(h.queued(key)).toHaveLength(route === 'lost message' ? 2 : 1)
      await h.advance(2 * UNAVAILABLE_RETRY_CEILING_S * 1000)
      expect(callCounts(h)).toEqual(afterTick)
      expect(isRestartPendingOrActive(key)).toBe(false)
      expectResumeHeld(h, key, cause, refusal, 1)
    } finally { _resetHealthCheckState(); h.cleanup() }
  })
})

describe('restart profile-skipped propagation keeps recovery accounting', () => {
  const entries = ['scheduled', 'retry', 'retry-in-turn', 'work-in-turn'] as const
  test.each(entries.flatMap(entry => ['codex', undefined, 'unsupported'].map(agent => [entry, agent] as const)))('%s skips a disconnected %p row without reconnecting, resetting or escalating', async (entry, agent) => {
    const key = 'profile-skip', cwd = '/test/profile-skip', seen: string[] = [], notes: unknown[] = []
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    deps.isSessionAlive = async k => { deps.isSessionAliveCalls.push(k); seen.push('status'); return LIVENESS_READING_LIVE }
    deps.runningAgentProfile = runningAgentProfileOf
    deps.inspectUpgrade = async k => {
      seen.push('upgrade')
      observeRunningAgentRow(k, cannedGetResult({ instance_id: personaInstanceId(k), agent: agent as 'codex' }))
      return false
    }
    deps.slowRecovery = recordingSlowRecovery(notes)
    recordFailure(key)
    const run = awaitRuns(deps)
    initRestart(deps)
    const original = console.error, lines: string[] = []
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
    try {
      let result: unknown
      if (entry === 'scheduled') { await run.tick(key, cwd); result = run.outcomes[0] }
      else if (entry === 'retry') result = await runRestartRetry(key, cwd, () => false)
      else if (entry === 'retry-in-turn') result = await runRestartRetryInTurn(key, cwd, () => false)
      else result = await runRestartWorkInTurn(key, cwd, { holds: () => true })
      expect(result).toBe(RESTART_OUTCOME_PROFILE_SKIPPED)
      expect(seen).toEqual(['status', 'upgrade'])
      expect(deps.isSessionAliveCalls).toEqual([key])
      expect([deps.reconnectSessionCalls, deps.killSessionCalls, deps.launchSessionCalls, deps.onCapReachedCalls, deps.armRetryTimerCalls, notes]).toEqual([[], [], [], [], [], []])
      expect(getFailureCount(key)).toBe(1)
      expect(isRestartPendingOrActive(key)).toBe(false)
      expect(lines.some(line => /reconnecting MCP|Relaunching|reconnected|dead/i.test(line))).toBe(false)
      assertNoLeak([seen, lines, notes])
    } finally { console.error = original; cancelAllRestartTimers() }
  })

  test('a reconnect adapter skip after the initial Claude decision is not success and keeps the counter', async () => {
    const deps = makeDeps({ isSessionAliveResult: LIVENESS_READING_LIVE })
    deps.reconnectSession = async key => { deps.reconnectSessionCalls.push(key); return 'profile-skipped' }
    const notes: unknown[] = []
    deps.slowRecovery = recordingSlowRecovery(notes)
    initRestart(deps); recordFailure('profile-late')
    expect(await runRestartRetry('profile-late', '/test', () => false)).toBe(RESTART_OUTCOME_PROFILE_SKIPPED)
    expect(deps.reconnectSessionCalls).toEqual(['profile-late'])
    expect([deps.killSessionCalls, deps.launchSessionCalls, deps.armRetryTimerCalls, notes]).toEqual([[], [], [], []])
    expect(getFailureCount('profile-late')).toBe(1)
  })
})


describe('restart learns Running Agent through the existing full-row upgrade inspection', () => {
  test.each([
    ['claude', 'codex', false, RESTART_OUTCOME_PROFILE_SKIPPED],
    ['codex', 'claude', false, RESTART_OUTCOME_RECONNECTED],
    ['codex', undefined, false, RESTART_OUTCOME_PROFILE_SKIPPED],
    ['claude', 'codex', true, RESTART_OUTCOME_ALREADY_CONNECTED],
  ] as const)('configured %s, running %p, connected %p: actual evidence selects %s', async (configured, running, connected, expected) => {
    let h!: RecoveryHarness
    h = makeBaseRecoveryHarness({ personas: [{ agent: configured }, {}], restartDeps: {
      inspectUpgrade: async key => (await inspectPersonaUpgrade(key, personaOf(h, key))) !== 'current',
    } })
    const key = h.keys[0]!, row = personaRow(h, key, { state: 'waiting', agent: running })
    h.script({ getResult: row, statusResult: cannedStatusResult({ state: 'waiting' }) })
    h.setConnected(key, connected)
    if (expected === RESTART_OUTCOME_RECONNECTED) h.connectOnNextEnter(key)
    recordFailure(key)
    try {
      expect(runningAgentProfileOf(key)).toBeUndefined()
      expect(await h.drive(runRestartRetry(key, personaOf(h, key).working_directory, () => false))).toBe(expected)
      const reconnects = expected === RESTART_OUTCOME_RECONNECTED
      expect(ownStubCalls(h.stub.calls, row.instance_id)).toEqual(reconnects ? { statusCalls: 2, getCalls: 5, sendKeysCalls: 2 } : { statusCalls: 1, getCalls: 1 })
      expect(h.stub.calls.sendKeysCalls.some(call => 'allow_pending' in call)).toBe(false)
      expect(getFailureCount(key)).toBe(reconnects ? 0 : 1)
      expect([h.notices, h.stub.calls.pauseCalls, h.stub.calls.resumeCalls, h.stub.calls.killCalls, h.stub.calls.spawnCalls]).toEqual([[], [], [], [], []])
      expect(h.controller.isArmed(key)).toBe(false)
      assertNoLeak(h.captured())
    } finally { h.cleanup() }
  })
})
