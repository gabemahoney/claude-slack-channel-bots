#!/usr/bin/env bun
import { qualifyPersonaOwnRowRead, ownRowObservationAt } from './session-manager.ts'
import { OwnRowSettleCancelled, closeOwnRowReads } from './own-row-settle.ts'
import { openBusySendTimingStore, setBusySendTimingStore, launchedBusySendTiming } from './busy-send-timing.ts'
import { createAdInputHoldStore, createAdInputHoldIo, type AdInputHoldStore } from './ad-input-holds.ts'
import { clearDeliveredInputHold } from './ad-input-custody.ts'
import { noteMcpConnected, forgetMcpDeliveryState, clearMcpDeliveryState, hasDeliveryReceiptSinceMcpConnected } from './mcp-delivery-state.ts'
import { runningAgentProfileOf } from './running-agent.ts'
import { setSubmissionInputServices, prepareSubmissionInput } from './session-manager.ts'
import { buildAdInputHoldNotice, buildAdDeliveryUnconfirmedNotice, buildAdInputOutcomeLine } from './ad-input-notices.ts'
/**
 * Slack Channel for Claude Code
 *
 * Two-way Slack ↔ Claude Code bridge via Socket Mode + MCP HTTP (StreamableHTTP).
 * Security: per-persona delivery rules, persona posting scope, file exfiltration
 * guard, bot token sent only to Slack-hosted file URLs.
 *
 * Configuration: `main()` resolves the start through the reload controller
 * (`reload.ts`): it runs `config.json.last-applied` beside
 * `config.json` in the state directory (`resolveServerConfigPath`) when that
 * record exists, and otherwise validates, records and applies `config.json`.
 * A missing, unreadable, pre-persona or invalid file with no record, a record
 * that cannot be read or validated, or a record that cannot be written stops
 * the start with one line. Once the start bring-up pass has
 * returned, the controller's detection tick (every 5 s, `reload-timer.ts`)
 * keeps `config.json.pending` in step with any unconfirmed change, and applies
 * a change only once the operator confirms it: removed personas are torn
 * down and added ones brought up through `persona-lifecycle.ts`. Nothing about it is posted to Slack.
 * No Slack client is built and no token is read at module scope.
 *
 * agent-director: `main()` first runs the startup gate
 * (`agent-director-startup.ts`), then installs the runtime version re-check
 * (`ad-version-gate.ts`): every 120 s it re-checks the host
 * binary, and one that fails the gate stops the server through `shutdown()`
 * with a non-zero exit.
 *
 * Slack: one connection per persona, run by the connection manager
 * (`persona-connections.ts`) and brought up at start through the
 * procedure (`startupSessionManager` → the bring-up controller in
 * `persona-bringup-controller.ts`, then the launch). Each persona ends its
 * start `up`, `broken` or `retrying`; retries run on the persona's own timers
 * and launch it once it is up. Only a persona that is up is touched by the
 * health check or a restart (`createPersonaRelaunchGate`). Each persona's
 * `message`, `app_mention` and `interactive` events reach the event router
 * (`persona-event-router.ts`) tagged with that persona's key.
 *
 * Multi-session routing: each Claude Code session connects to its own MCP Server
 * instance and is matched to a persona by the real path of its roots working
 * directory; it registers only while that persona is up, and a persona that
 * stops being up has its session dropped. Inbound Slack
 * messages go through the receiving persona's pipeline in
 * `persona-routing.ts`: a persona hears the channels it is configured into
 * (every message in a `delivery: all` channel, only its direct mentions in a
 * `delivery: mentions` one) and, with `dm.enabled` on, direct messages to its
 * own app; group DMs are never delivered. A delivered message reaches
 * that persona's session only. Outbound tool calls post as the session's persona,
 * through its own client, and are scoped to that persona's configured channels
 * and, while its `dm.enabled` is on, its DM conversations and (for `reply`)
 * user IDs (`checkPersonaTarget` in `registry.ts`).
 *
 * SPDX-License-Identifier: MIT
 */

import { createThreadMemory, type ThreadMemory, type ThreadMemoryEvent } from './thread-memory.ts'
import { createThreadMemoryRetries, type ThreadMemoryRetries, type ThreadMemoryRetryEvent } from './thread-memory-retry.ts'
import { createThreadMemoryReporting, buildThreadMemorySealNotSavedLine } from './thread-memory-reports.ts'
import { createMemoryHoldResolver, type MemoryHoldResolver, type MemoryHoldEvent } from './memory-holds.ts'
import { createPostHoldResolver, type PostHoldResolver, type PostHoldClock, type PostHoldResolverDeps } from './post-holds.ts'
import { recoverQueuedJoins } from './thread-join-recovery.ts'
import { createThreadMemorySeal, type ThreadMemorySeal, type ThreadMemorySealEvent } from './thread-memory-seal.ts'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { createLaunchPromptPreparer, promptFileFailureLine, writeSharedPromptFile } from './bot-system-prompt.ts'
import { scrubProcessEnv } from './child-env.ts'
import type { Client } from 'agent-director'
import { createDeliveryEngines, createDeliveryLifecycle, DeliveryBudgetWait, mayScheduleMcpReconnect, ownsMcpReconnect, retireProfileSkippedReconnect, type McpReconnectOwnership, type DeliveryEngines, type DeliveryLifecycle, type DeliveryEngineEvent } from './delivery-engine.ts'
import { createDeliveryAdScope } from './delivery-ad-scope.ts'
import { buildCoveredDeliveryBlockedNotice, buildCoveredOrderBreakNotice } from './covered-delivery.ts'
import { setDeliveryLifecycle, getDeliveryLifecycle, setDeliveryPersonaLookup, inspectPersonaUpgrade, buildRecoveryUpgradeInspector, isTagUpgradePending, hasNotConnectedEpisode, applyDeliveryOwnRowRead, handleDeliveryKeyError, handleDeliveryReadError, recoverDeliveryGone, refreshDeliveryTranscript } from './session-manager.ts'
import type { WebClient } from '@slack/web-api'
import { join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { appendFileSync, mkdirSync, realpathSync, promises as fsPromises } from 'fs'
import { assertSendable as libAssertSendable } from './lib.ts'
import {
  expandTilde,
  credentialsFilesToProtect,
  resolveRealPath,
  resolveServerConfigPath,
  resolveServerStateDir,
  type Persona,
  type ConfiguredPersona,
  isSupportedPersona,
  isRefusedPersona,
  type PersonaConfig,
  type ReplySettings,
  replySettingsOf,
  agentDirectorCallTimeoutMsOf,
  channelModeOf,
  type ChannelMode,
  type ServerSettings,
  MCP_SERVER_NAME,
  TEST_TAG_MAX_BYTES_WARNING,
} from './config.ts'
import { cscbServerLabelValue, personaInstanceId, renderPersonaRef, resolvePersonaTarget } from './persona-identity.ts'
import { setCscbServerLabelValue } from './session-manager.ts'
import {
  applyOwnRowStatusStep,
  buildLatchRecheck,
  type LatchRecheck,
  buildLiveRowSequenceDeps,
  cancelWorkingRowWait,
  checkLaunchConfigDir,
  checkPromptRowDeferral,
  clearByHandOf,
  carriedDeadEvidenceOf,
  DEAD_SESSION_CAUSE_ROW_READ_FINISHED,
  type DeadEvidenceSource,
  escalateDeadVerdictOfCause,
  ESCALATE_DEAD_REPROBE_DECIDES,
  ESCALATE_DEAD_ROW_ABSENT_AT_PANE_READ,
  type EscalateDeadVerdict,
  endPromptRowDeferral,
  forgetNotConnectedEpisode,
  setCoveredReconnectRefusals,
  stopExpiredCoveredReconnect,
  clearNotConnectedEpisodes,
  holdLaunchIfConfigDirUnresolvable,
  isLaunchInFlight,
  isLiveRowSequenceRunning,
  createOldLifeHoldEndRetry,
  forgetOldLifeWaits,
  isOwnRowOldLifeHeld,
  isSequenceOrOldLifeWaitRunning,
  liveRowSequenceGate,
  oldLifeHeldDirectory,
  oldLifeHoldStep,
  personaRetryBlockCause,
  killPersonaInstanceForTeardown,
  latchOnRestartKillOutcome,
  raisePersonaKillFailureAlert,
  retryPersonaKill,
  setKillFailureAlerts,
  setPersonaKillKeepGoingQuery,
  setStuckLaunchEpisodes,
  launchSession,
  notifyDisconnectedWithAutoRestartDisabled,
  notifyPersonaNotConnected,
  notifyAgentManagedNotConnected,
  notifyRestartCapReached,
  PROMPT_ROW_STATES,
  readPersonaOwnPane,
  readAndStepPendingRow,
  readPersonaRowState,
  requestResumeConnectionRead,
  markResumeIntentionallyStopped,
  unreportedResumeFallbackFor,
  reconcileOrphans,
  retryPendingRowStep,
  runPendingRowRuleAtRetry,
  buildPendingRowRuleDeps,
  setPendingRowRule,
  PENDING_ROW_STEP_LATCHED,
  PENDING_ROW_STEP_NO_ROW,
  PENDING_ROW_STEP_NOT_PENDING,
  PENDING_ROW_STEP_REFUSED,
  reconnectMcpWithCause,
  retiredKeyReadingOf,
  setConfigDirUnresolvableHook,
  setConfiguredPersonaQuery,
  setPersonaEligibilityQuery,
  personaServiceEligibility,
  setConflictLatch,
  setInvalidFlagsHold,
  setLiveRowSequenceRegistry,
  setOldLifeHolds,
  setOldLifeWaitBindings,
  createOldLifeWaitUnclassifiedErrors,
  type OldLifeWaitUnclassifiedErrors,
  waitsOnKillFailedHold,
  setSystemPromptPreparer,
  setHandoffOutcomeSink,
  setRetiredKeyStore,
  setSessionNotifier,
  spawnForPersona,
  startLiveRowSequence,
  startupSessionManager,
  stopLiveRowSequence,
  sweepDeadTmuxChannelWithCause,
  whenLaunchSettled,
} from './session-manager.ts'
import {
  PANE_READ_ABSENT,
  PANE_READ_CONFIG,
  PANE_READ_ENVIRONMENT,
  PANE_READ_GONE,
  PANE_READ_LATCHED,
  PANE_READ_PANE,
  PANE_READ_UNAVAILABLE,
  PANE_READ_UNCLASSIFIED,
  paneReadClassNote,
  type PaneReadFailure,
  PROBE_PANE_READ_LINES,
} from './pane-read.ts'
import { createPersonaNotifier } from './persona-notifier.ts'
import {
  createKillFailureAlerts,
  createPersonaEpisodes,
  createTmuxUnresponsiveCondition,
  createUnclassifiedErrorEpisodes,
  PERSONA_UNCLASSIFIED_ERROR_LABEL,
  personaUnclassifiedErrorEntryText,
  TMUX_UNRESPONSIVE_END_LATCHED,
  TMUX_UNRESPONSIVE_END_RETRY,
  TMUX_UNRESPONSIVE_END_TICK,
  UNCLASSIFIED_ERROR_END_CAPPED,
  UNCLASSIFIED_ERROR_END_LATCHED,
  type KillFailureAlerts,
  type PersonaEpisodes,
  type TmuxUnresponsiveCondition,
} from './persona-episodes.ts'
import {
  bindConflictLatchHolds,
  bindConflictNotice,
  bindLatchRecheck,
  createConflictLatch,
  latchRowStateRead,
  type ConflictLatch,
} from './conflict-latch.ts'
import { createPendingRowRule, endStuckLaunchEpisodeForLatch, PENDING_ROW_COVERED, PENDING_ROW_RULE_GONE } from './pending-row.ts'
import {
  bindInvalidFlagsHoldSetReaction,
  createInvalidFlagsHold,
  endInvalidFlagsHoldsOnVersionChange,
  type InvalidFlagsHold,
} from './invalid-flags-hold.ts'
import { createPersonaDestinations } from './persona-destination.ts'
import { createPersonaDestinationHold } from './persona-destination-hold.ts'
import { createSlowRecoveryTracker } from './slow-recovery.ts'
import { createCoveredReconnectRefusals } from './covered-reconnect-refusals.ts'
import { createDeliveryReporting, createQueuedRestorationListener } from './delivery-notices.ts'
import { createOriginalConversationPoster } from './notice-correction.ts'
import { ABANDON_MESSAGE_ROUTE, handleAbandonMessage } from './abandon-message.ts'
import { createSharedStateReporting } from './shared-state-reports.ts'
import { buildQueuedMessageRetryLine } from './persona-diagnostics.ts'
import { createPersonaRouting, type AckTiming } from './persona-routing.ts'
import { createDeliveryQueue, isOpenItem, type ReplyReminderQueue, type QueueEvent, type QueueItem } from './delivery-queue.ts'
import { createOwnPostObserver, createOwnPostJoins, ownPostChoice, ownPostEligibility, ownPostStampState, pendingOwnPostViews, type OwnPostJoins } from './own-post.ts'
import { createOwnPostLookups, type OwnPostLookups, type OwnPostLookupEvent } from './own-post-lookup.ts'
import { createReplyReminders, type ReplyReminders } from './reply-reminder.ts'
import { createDeliveryPreparation, type DeliveryPreparation } from './delivery-intake.ts'
import { createReactHandoff } from './react-handoff.ts'
import { tagMaxBytesFor } from './tag-wrapper.ts'
import {
  createPersonaConnectionManager,
  SYSTEM_PERSONA_CONNECTION_CLOCK,
  type PersonaConnectionManager,
} from './persona-connections.ts'
import {
  createLiveRowSequenceRegistry,
  LIVE_ROW_SEQUENCE_ENTRY_KILL,
  LIVE_ROW_STOP_TEARDOWN,
  type LiveRowSequenceRegistry,
} from './live-row-sequence.ts'
import { KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN, KILL_FAILURE_CONTEXT_RECOVERY } from './kill-failure-alert.ts'
import { resolveSlackApiUrlOverride } from './persona-slack-clients.ts'
import { createUnhandledRejectionHandler, describeThrownValue, renderLogMessageText } from './persona-connection-errors.ts'
import { createPersonaEventRouter } from './persona-event-router.ts'
import { createChannelMembership, type ChannelMembership } from './channel-membership.ts'
import { createMembershipScanner, membershipConnectionListener, type MembershipScanner } from './channel-membership-scan.ts'
import { createMembershipReadiness, handleMembershipReadiness, MEMBERSHIP_READINESS_ROUTE, type MembershipReadiness } from './channel-membership-readiness.ts'
import {
  composePersonaStatusListeners,
  createPersonaClientLookup,
  createPersonaIdentityLookup,
  createPersonaRelaunchGate,
  createPersonaUpFlushListener,
  createPersonaUpPredicate,
  reportRefusedPersonas,
} from './persona-start.ts'
import {
  createNotUpSessionDropper,
  createPersonaBringUpController,
  describePersonaNotUp,
  type PersonaBringUpController,
} from './persona-bringup-controller.ts'
import { createPersonaSerializer } from './persona-serializer.ts'
import { forgetPersonaState, createPersonaLifecycle, type PersonaLifecycle } from './persona-lifecycle.ts'
import { describeKillOutcome, killOutcomeStopsServer } from './checked-kill.ts'
import { KILL_RETRY_SEED_NOT_LIVE_VALUE, KILL_RETRY_SYSTEM_CLOCK, killRetryStopped, type KillRetryWait } from './kill-retry.ts'
import { resolveSystemBinary } from 'agent-director'
import {
  ErrSpawnNotFound,
  ErrSystemInstallDisappeared,
} from './agent-director-errors.ts'
import {
  AD_ERROR_CLASS_CONFIG,
  AD_ERROR_CLASS_ENVIRONMENT,
  classifyAdError,
  describeAdFailureForLog,
  isAdErrorInstance,
} from './ad-error-class.ts'
import {
  AGENT_DIRECTOR_DEAD_STATES,
  AGENT_DIRECTOR_PENDING_STATE,
  LIVENESS_DEAD_ROW_ENDED,
  LIVENESS_DEAD_ROW_MISSING,
  LIVENESS_DEAD_ROW_NO_ROW,
  LIVENESS_LIVE,
  LIVENESS_READING_DEAD,
  LIVENESS_READING_DEAD_NO_ROW,
  LIVENESS_READING_UNKNOWN,
  LIVENESS_UNKNOWN,
  livenessReadingForStatus,
  pendingLaunchStartOf,
  type DeadLivenessReading,
  type DeadRowRead,
  type LivenessReading,
} from './liveness-reading.ts'
import { getClient, closeClient } from './agent-director-client.ts'
import { runJsonlPersistenceSafeguard, runPersonaStorageCheck } from './jsonl-persistence-check.ts'
import { removeLegacyReplyHooks } from './legacy-reply-hook-cleanup.ts'
import { agentProfileFor, sessionIdentificationMethods } from './agent-profiles.ts'
import { forgetPersonaPrompts, startPermissionPoller, stopPermissionPoller, hasNativePromptWarning } from './permission-poller.ts'
import {
  initRestart,
  scheduleRestart,
  cancelAllRestartTimers,
  cancelRestartTimer,
  isRestartPendingOrActive,
  runRestartRetry,
  KILL_SESSION_NOT_KILLED_GUARD,
  RESTART_FAILURE_CAP,
  type KillSessionResult,
  type ReconnectEscalateDead,
} from './restart.ts'
import {
  createFullModeRetryAction,
  createUnavailableRetryController,
  holdsLatchRecheckPermit,
  isInsideTimerRetry,
  ownRowRetryReadGoes,
  runDetachedRecoveryAttempt,
  runOutsideAttempts,
  UNAVAILABLE_RETRY_CAUSE_ENVIRONMENT,
  UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD,
  UNAVAILABLE_RETRY_CAUSE_READ_ERROR,
  UNAVAILABLE_RETRY_RUN_NOW_HOLD_ENDED,
  UNAVAILABLE_RETRY_RUN_NOW_RAN,
  UNAVAILABLE_RETRY_RUN_NOW_ARMED,
  UNAVAILABLE_RETRY_CONDITION_TMUX_UNAVAILABLE,
  UNAVAILABLE_RETRY_CONDITION_TMUX_UNRESPONSIVE,
  UNAVAILABLE_RETRY_STOP_CAPPED,
  UNAVAILABLE_RETRY_STOP_HELD,
  UNAVAILABLE_RETRY_STOP_LATCHED,
  UNAVAILABLE_RETRY_STOP_NOT_UP,
  UNAVAILABLE_RETRY_STOP_SHUTDOWN,
  UNAVAILABLE_RETRY_STOP_TORN_DOWN,
  type RetryRunGateDeps,
  type UnavailableRetryController,
} from './unavailable-retry.ts'
import {
  buildPersonaWorkList,
  forgetDisconnectedStreak,
  initHealthCheck,
  startHealthCheck,
  stopHealthCheck,
} from './health-check.ts'
import { forgetFailures, isAtCap as backoffIsAtCap } from './backoff.ts'
import { isDryRun } from './tokens.ts'
import { checkPidConflict, writePidFile, removePidFile } from './pid.ts'
import { createQueuedAckCallback, createDeliveryAckCallback, consumeAck, claimReactAnswer, forgetPersonaAcks } from './ack-tracker.ts'
import { forgetReactionsInForce, reactionsInForceOf, recordReactionsInForce, type ReactionsInForce } from './persona-reactions.ts'
import {
  openArchiveDatabase,
  createPersonaArchiveWriter,
  createPersonaNameResolverSource,
} from './message-archive.ts'
import {
  registerSession,
  unregisterByMcpSessionId,
  getSessionByPersona,
  decideSessionAdmission,
  dropPersonaSession,
  resolveTransportForRequest,
  registerMcpSessionId,
  createSessionServer,
  getAllSessions,
  createPendingSession,
  getPendingSession,
  removePendingSession,
  getAllPendingSessions,
  closePendingSession,
  completePendingSessionMapping,
  refusePendingSessionMapping,
  refuseAllPendingSessionMappings,
  drainPendingSessionResponses,
  type ClosePendingSessionDeps,
  type SessionToolDeps,
  type SessionEntry,
  type SessionAdmissionIdentity,
} from './registry.ts'
import { buildPersonaClientOrExit, runAgentDirectorStartupGate, createDeliveryClientFactory } from './agent-director-startup.ts'
import { disposeAdVersionRecheck, installAdVersionRecheck, onAdVersionChanged } from './ad-version-gate.ts'
import { installTestTimerOverrides } from './test-timer-overrides.ts'
import { startStallAttribution } from './test-stall-attribution.ts'
import { createTestMeasurements, buildTestMeasurementsStartLine, TEST_MEASUREMENTS_FILE_NAME, queueEventMeasurement, postHoldEventMeasurement, ackTimingMeasurement, durableAppendMeasurement, threadSaveMeasurement, threadCompactionMeasurement, type TestMeasurements } from './test-measurements.ts'
import { setDurableAppendTimer } from './durable-journal.ts'
import {
  adAlertThresholdMsInEffect,
  adSettingsInEffect,
  checkAdCallTimeoutAtStartup,
  installAdSettings,
  type AdSettingsInEffect,
} from './ad-settings.ts'
import { armShutdownDeadline } from './shutdown-deadline.ts'
import { recordStartupError } from './startup-errors.ts'
import { installSlackChannelBotTemplate } from './agent-director-template.ts'
import { createCronLog } from './cron-log.ts'
import { createCronDispatcher } from './cron-dispatch.ts'
import { handleInterject } from './interject.ts'
import {
  CLEAR_LATCH_ROUTE,
  handleClearLatch,
  removeServerPortRecord,
  serverPortFilePath,
  serverPortWriteFailedLine,
  writeServerPortRecord,
} from './clear-latch.ts'
import { handleNamedRestart, handleNamedRelaunch, NAMED_RESTART_ROUTE, NAMED_RELAUNCH_ROUTE } from './clean-restart-intent.ts'
import { handleTestMcpDrop, TEST_MCP_DROP_ROUTE, TEST_MCP_DROP_START_LINE } from './test-mcp-drop.ts'
import { createCronScheduler, type CronScheduler } from './cron-scheduler.ts'
import { repointLogging } from './logging.ts'
import {
  migrateStateDirAtStart,
  STATE_MIGRATE_STARTUP_ERROR_CLASS,
  stateDirMigrationStopsStart,
  stateDirStopMessage,
} from './state-dir-migration.ts'
import { configInEffect, createReloadController, reloadFilePaths, type ReloadController } from './reload.ts'
import {
  createChannelDeliveryStore,
  type ChannelDeliveryStore,
} from './channel-delivery.ts'
import { createReloadTickDriver } from './reload-timer.ts'
import { createHandoffOutcomeSink, reportHandoffDiscards } from './handoff-outcome.ts'
import { createOldLifeHoldSet, readRetiredKeysAtStart, type OldLifeHoldSet, type RetiredKeyStore } from './retired-keys.ts'
import { PRODUCTION_SLACK_CLIENT_FACTORY } from './persona-slack-clients.ts'
import { initOutageState, getOutageFlags, setOutageFlag, clearOutageFlag, raiseAdConfigMalformed, raiseTmuxUnavailable, resetAllToHealthy, withOutageDetection, reportAgentDirectorError } from './outage-state.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Per-request HTTP access-line verbosity gate.
 *
 * The `/mcp` endpoint's `fetch` handler is hit on every MCP round-trip — client
 * polls, notifications, tool-call responses, and each SSE stream open — so a
 * one-line-per-request access log is the highest-frequency routine "success"
 * line left in server.log after silenced the SubprocessClient dumps. It
 * has the same signal/noise profile: routine and continuous at steady state,
 * useful only when debugging a specific transport/session-routing problem.
 *
 * OFF by default (mirrors CSCB_AD_VERBOSE). Set CSCB_HTTP_VERBOSE to a
 * truthy value (`1`, `true`, `yes`, `on`, case-insensitive) to restore the
 * per-request line for transport debugging. Real events (session connect /
 * disconnect / persona mismatch / errors) are logged unconditionally elsewhere.
 *
 * Exported as an env-parameterized seam (mirrors isVerbose in
 * agent-director-logger.ts) so behavior can be tested by injecting `env`;
 * the call site passes no argument and reads process.env per request.
 */
export const HTTP_VERBOSE_ENV = 'CSCB_HTTP_VERBOSE'

export function isHttpVerbose(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[HTTP_VERBOSE_ENV]
  if (raw === undefined) return false
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase())
}


// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STATE_DIR = resolveServerStateDir()
/** The configuration file main() loads; the file guard also reads it. */
const CONFIG_PATH = resolveServerConfigPath()
const INBOX_DIR = join(STATE_DIR, 'inbox')
const PID_FILE = join(STATE_DIR, 'server.pid')
/** The listener's PID-and-port record beside the PID file. */
const SERVER_PORT_FILE = serverPortFilePath(STATE_DIR)
const KEEP_ALIVE_INTERVAL_MS = 30_000

// ---------------------------------------------------------------------------
// SSE keep-alive — prevents idle stream disconnection
// ---------------------------------------------------------------------------

const keepAliveTimers = new Map<WebStandardStreamableHTTPServerTransport, ReturnType<typeof setInterval>>()

export function startSseKeepAlive(transport: WebStandardStreamableHTTPServerTransport): void {
  const id = setInterval(() => {
    const streamEntry = (transport as any)._streamMapping?.get('_GET_stream')
    if (streamEntry?.controller && streamEntry?.encoder) {
      try {
        streamEntry.controller.enqueue(streamEntry.encoder.encode(':ping\n\n'))
      } catch {
        clearInterval(id)
        keepAliveTimers.delete(transport)
      }
    }
  }, KEEP_ALIVE_INTERVAL_MS)
  keepAliveTimers.set(transport, id)
}

export function stopSseKeepAlive(transport: WebStandardStreamableHTTPServerTransport): void {
  const id = keepAliveTimers.get(transport)
  if (id !== undefined) {
    clearInterval(id)
    keepAliveTimers.delete(transport)
  }
}

export function stopAllKeepAliveTimers(): void {
  for (const id of keepAliveTimers.values()) {
    clearInterval(id)
  }
  keepAliveTimers.clear()
}

// ---------------------------------------------------------------------------
// Persona Slack connections
//
// The connection manager is constructed in main(); nothing Slack-related is
// built or read at import. Until then every lookup below answers "no client".
// ---------------------------------------------------------------------------

let connections: PersonaConnectionManager | undefined
let channelMembership: ChannelMembership | undefined
let membershipScanner: MembershipScanner | undefined
let membershipReadiness: MembershipReadiness | undefined

/**
 * The per-persona bring-up outcomes and retries; built in main(), told of
 * every connection status by the manager's listener, cancelled on shutdown.
 */
let bringUps: PersonaBringUpController | undefined

/**
 * The per-persona UNAVAILABLE retry timers; built in main before the start pass, closed on shutdown.
 */
let unavailableRetry: UnavailableRetryController | undefined

/**
 * The per-persona latch re-check timers; built in main
 * before the start pass, every timer stopped on shutdown.
 */
let latchRecheckTimers: LatchRecheck | undefined

/**
 * The per-persona notice episodes; built in main before
 * the start pass, every episode forgotten on shutdown.
 */
let personaEpisodes: PersonaEpisodes | undefined

/**
 * The old-life wait's unclassified-error episodes,
 * keyed by held instance id in an episodes instance of their own; built in
 * main() with the wait's bindings, every episode ended on shutdown.
 */
let oldLifeWaitUnclassifiedErrors: OldLifeWaitUnclassifiedErrors | undefined

/**
 * The kill-failure alerts, for the lost-message
 * state's kill-failed query (state 4); built in main over the
 * notice episodes, before the start pass. Undefined before then, when no
 * kill-failure episode is open.
 */
let personaKillFailureAlerts: Pick<KillFailureAlerts, 'isOpen'> | undefined

/**
 * The server's one per-persona latch, for the lost-message
 * state's latched query; built in main() before the start pass. Undefined
 * before then, when no persona is latched.
 */
let personaLatch: Pick<ConflictLatch, 'isLatched'> | undefined

/**
 * The server's one `ErrInvalidFlags` hold, for the
 * lost-message state's cannot-launch query (state 3) and shutdown's
 * forget-all; built in main() before the start pass. Undefined before then,
 * when no persona is held.
 */
let personaInvalidFlagsHold: Pick<InvalidFlagsHold, 'isHeld' | 'forgetAll'> | undefined

/**
 * The server's one live-row sequence registry, built and
 * installed in the session manager in main() before the start pass; closed
 * by shutdown(). Undefined before then, when no sequence runs.
 */
let liveRowSequences: LiveRowSequenceRegistry | undefined


function isPersonaRetryBlocked(key: string): boolean {
  return personaRetryBlockCause(key) !== undefined
}


function isPersonaWorkInFlight(key: string): boolean {
  return isPersonaRetryBlocked(key)
}

/**
 * arm the persona's UNAVAILABLE retry timer with the
 * ENVIRONMENT cause, the `tmux-unavailable` outage's own class, on the
 * controller main() builds (read at call time; nothing is armed before it
 * exists). The one arm path for a persona held off on that outage with no
 * timer: the health tick's `armRetryTimer` and the `tmux-unavailable` retry
 * check (`armMissingTmuxUnavailableRetry`, for the session disconnect handler
 * and the lost-message routing) both call it. An arm while the timer is armed
 * or running keeps its due time and wait count.
 */
function armEnvironmentRetryTimer(key: string): void {
  unavailableRetry?.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_ENVIRONMENT })
}

/**
 * The per-persona `tmux-unresponsive` conditions, for the
 * lost-message state's holds query; built in main() before the start pass.
 * Undefined before then, when no condition holds.
 */
let personaTmuxUnresponsive: Pick<TmuxUnresponsiveCondition, 'holds'> | undefined

/**
 * The liveness adapter main() builds (`_buildIsSessionAliveAdapter`, the one
 * instance the restart path and the health tick also receive), for the
 * lost-message row read; set in main before the
 * start bring-up pass. Undefined before then, when no read is made.
 */
let personaRowLiveness: ((key: string) => Promise<LivenessReading>) | undefined

/** The manager's per-persona queries, answering nothing before main() builds it. */
const connectionView: Pick<PersonaConnectionManager, 'status' | 'webClient' | 'identity'> = {
  status: (key) => connections?.status(key),
  webClient: (key) => connections?.webClient(key),
  identity: (key) => connections?.identity(key),
}

/**
 * The persona's Web client: its long-lived client from the connection manager
 * while it is serving (up, lost, or retrying a reopen); undefined otherwise,
 * for an unknown key and in dry run (see `createPersonaClientLookup`).
 */
const clientFor = createPersonaClientLookup(connectionView, () => personaConfig)

/** The persona's bot identity while it is serving; the placeholder identity in dry run. */
const identityFor = createPersonaIdentityLookup(connectionView, () => personaConfig)

/**
 * Whether a persona is up: its connection is serving, its
 * bring-up outcome is `up` and its key is applied. False for
 * every persona before main() builds the controller. The one check behind
 * MCP session admission, the permission poller's skip and `/interject`'s 503
 * (see `createPersonaUpPredicate`).
 */
const isPersonaUp = createPersonaUpPredicate(connectionView, {
  isUp: (key) => bringUps?.isUp(key) ?? false,
  isApplied: (key) => bringUps?.isApplied(key) ?? false,
  isEligible: (key) => !!getAppliedPersona(key),
})

/**
 * The per-persona lifecycle serializer: a restart timer's
 * work, each bring-up retry attempt with its launch, and the apply's
 * lifecycle operations run through it, one at a time per persona. Holds
 * nothing until the first operation.
 */
const personaLifecycle = createPersonaSerializer()

/** A not-up persona's outcome and cause, for the refusal and session-drop lines. */
function describePersonaNotUpByKey(key: string): string {
  return describePersonaNotUp(bringUps?.state(key))
}

/** Installed once, in main(), before any persona connects. */
let unhandledRejectionHandlerInstalled = false

// ---------------------------------------------------------------------------
// Message archive — write every inbound Slack message to SQLite (feature-gated)
// ---------------------------------------------------------------------------

/**
 * The archive writer for the receiving persona (name lookups on its own
 * client), set in main() when `message_archive_db` is configured. Undefined
 * when the archive is disabled.
 */
let archiveWrite: ((key: string, event: unknown) => void) | undefined

// Permission relay state lives in src/permission-poller.ts (polling
// model). AskUserQuestion is denied at the agent-director template level
// the prior in-process pendingQuestions registry has been
// removed.

// ---------------------------------------------------------------------------
// Security — assertSendable (file exfiltration guard)
// ---------------------------------------------------------------------------

/**
 * Refuses files under the state directory outside the inbox, and every
 * persona credentials file named by the applied config or by the config file
 * currently on disk: the reload controller's guard source,
 * which main() builds. The protected list is built per call. Before main()
 * builds the controller there is no applied config, and the config file's
 * paths are still refused.
 */
function assertSendable(filePath: string): void {
  const protectedPaths = reloadController?.protectedCredentialsFiles() ?? credentialsFilesToProtect([], CONFIG_PATH)
  libAssertSendable(filePath, resolve(STATE_DIR), resolve(INBOX_DIR), protectedPaths)
}

// ---------------------------------------------------------------------------
// Resolve user display name
// ---------------------------------------------------------------------------

// Persona-scoped names: credentials and workspaces may differ.
const userNameCache = new WeakMap<WebClient, Map<string, string>>()

async function lookupUserName(client: WebClient, userId: string): Promise<string> {
  let cache = userNameCache.get(client)
  if (!cache) { cache = new Map(); userNameCache.set(client, cache) }
  if (cache.has(userId)) return cache.get(userId)!
  try {
    const res = await client.users.info({ user: userId })
    const name =
      res.user?.profile?.display_name ||
      res.user?.profile?.real_name ||
      res.user?.name ||
      userId
    cache.set(userId, name)
    return name
  } catch {
    return userId
  }
}

/**
 * Display name for a persona's inbound dispatch or tool call, looked up on the
 * persona's client; the user ID itself when the persona has no client.
 */
function resolvePersonaUserName(personaKey: string, userId: string): Promise<string> {
  const client = clientFor(personaKey)
  return client ? lookupUserName(client, userId) : Promise.resolve(userId)
}

// ---------------------------------------------------------------------------
// Tool dependencies shared by all session servers. Each tool call reads the
// persona and its client through these at call time.
// ---------------------------------------------------------------------------

/**
 * The one own-post adapter, shared by replies, prompts, warnings and notices.
 * main() installs its owner after constructing Thread Memory.
 */
let ownPostJoins: OwnPostJoins | undefined
const ownPosts = createOwnPostObserver(() => ownPostJoins)

const sessionToolDeps: SessionToolDeps = {
  ownPosts,
  assertSendable,
  getReplySettings,
  getPersona: getAppliedPersona,
  reactionsInForce: reactionsInForceFor,
  clientFor,
  inboxDir: INBOX_DIR,
  resolveUserName: resolvePersonaUserName,
  consumeAck,
  claimReactAnswer,
  // Read at each react, beside its client, never copied at session creation.
  getBotUserId: (key) => identityFor(key)?.botUserId,
  // The one hand-off owner main() builds before admission; synchronous, so the react result never waits on it.
  onReactClaimed: (claim) => reactHandoff?.onReactClaimed(claim),
  onReplyCall: key => replyReminders?.noteReplyCall(key),
  serverPort: 0, // updated to actual port in main() before Bun.serve
  // The applied channel mode, read at each tool call.
  getChannelMode: () => channelModeOf(personaConfig),
  // The shared-authority adapter and current up/membership evidence are read
  // beside set_channel_delivery's inputs at call time. Before main() binds the
  // adapter, the call is refused and nothing is written.
  getChannelDelivery: () => channelDeliveryStore,
  isPersonaUp: key => !shuttingDown && isPersonaUp(key),
  readChannelMembership: (key, channel, mode) => channelMembership?.read(key, channel, mode) ?? { kind: 'unresolved', reason: 'current-membership-missing' },
  // the persona-channel-delivery-set line goes to the
  // [slack] stream, as the routing's persona lines do.
  log: (line) => console.error(line),
}

// ---------------------------------------------------------------------------
// Pending session factory
//
// Creates a Transport + Server pair for an init request before the session's
// persona is known. The session is held in the pending map until roots/list
// matches its working directory to a persona.
// ---------------------------------------------------------------------------

/**
 * Which branch {@link armMissingTmuxUnavailableRetry} took for a persona
 * the first that applies:
 *   - `not-raised`: its `tmux-unavailable` outage is not raised; nothing done;
 *   - `retry-armed`: its retry timer is armed (waiting or running); nothing done;
 *   - `latched`: it is latched; nothing armed;
 *   - `in-flight`: work is in flight for it; nothing armed;
 *   - `no-controller`: there is no retry controller to ask (`isRetryArmed`
 *     answered neither true nor false); nothing armed;
 *   - `armed`: none of the above, and its retry timer was armed.
 */
export type TmuxUnavailableRetryBranch =
  | 'not-raised'
  | 'retry-armed'
  | 'latched'
  | 'in-flight'
  | 'no-controller'
  | 'armed'

/** The dependencies of {@link armMissingTmuxUnavailableRetry}, each asked at call time. */
export interface TmuxUnavailableRetryDeps {
  /** Whether the persona's `tmux-unavailable` outage flag is raised. */
  isTmuxUnavailable(key: string): boolean
  /**
   * Whether the persona has a retry timer, waiting or running (production:
   * the retry controller's `isArmed`); `undefined` when there is no
   * controller. Only exactly `false` lets a timer be armed.
   */
  isRetryArmed(key: string): boolean | undefined
  /** Whether the persona is latched (production: the server's one latch). Only exactly `true` counts. */
  isLatched(key: string): boolean
  /** Whether work is in flight for the persona (production: `isPersonaWorkInFlight`). */
  isWorkInFlight(key: string): boolean
  /** Arm the persona's retry timer with the ENVIRONMENT cause (production: `armEnvironmentRetryTimer`). */
  armRetryTimer(key: string): void
  /** Writes one log line. */
  log(line: string): void
}

/**
 * while persona `key`'s `tmux-unavailable` outage is raised,
 * the only attempt made for it is its retry timer's, one per backoff
 * interval, whatever `session_restart_delay` and `health_check_interval`
 * are. A raised flag does not guarantee a timer: a retry that stopped as not
 * up, on a declined launch or on a failed run leaves the flag raised with
 * none, and then nothing would ever attempt for it. So when the flag is
 * raised, no timer is armed (`isRetryArmed` answers exactly false), the
 * persona is not latched and nothing is in flight for it, this logs
 * `armLine` and arms its timer; otherwise it does nothing. The armed read is
 * made once, before the latch and in-flight checks. Answers the branch it
 * took. It never schedules a restart: arming the timer is the outage's own
 * retry, not a human-triggered restart. The session-disconnect
 * handler (`_buildRestartDisconnectedPersona`) and the lost-message routing
 * (`armRetryTimerIfMissing`) both decide through it.
 */
export function armMissingTmuxUnavailableRetry(
  key: string,
  deps: TmuxUnavailableRetryDeps,
  armLine: string,
): TmuxUnavailableRetryBranch {
  if (!deps.isTmuxUnavailable(key)) return 'not-raised'
  const armed = deps.isRetryArmed(key)
  if (armed === true) return 'retry-armed'
  if (deps.isLatched(key) === true) return 'latched'
  if (deps.isWorkInFlight(key)) return 'in-flight'
  if (armed !== false) return 'no-controller'
  deps.log(armLine)
  deps.armRetryTimer(key)
  return 'armed'
}


const tmuxUnavailableRetryDeps: TmuxUnavailableRetryDeps = {
  isTmuxUnavailable: (key) => getOutageFlags(key).has('tmux-unavailable'),
  isRetryArmed: (key) => unavailableRetry?.isArmed(key),
  isLatched: (key) => personaLatch?.isLatched(key) === true,
  isWorkInFlight: isPersonaWorkInFlight,
  armRetryTimer: armEnvironmentRetryTimer,
  log: (line) => console.error(line),
}

/** The dependencies of {@link _buildRestartDisconnectedPersona}. */
export interface RestartDisconnectedPersonaDeps extends TmuxUnavailableRetryDeps {
  /** The applied persona with this key, read at call time; undefined when there is none. */
  getPersona(key: string): Persona | undefined
  /** Schedule a restart of the persona in its working directory (production: `restart.ts`'s `scheduleRestart`). */
  scheduleRestart(key: string, cwd: string): void
  /** Whether the server is shutting down (production: the flag `shutdown()` raises). */
  isShuttingDown(): boolean
}

/**
 * _buildRestartDisconnectedPersona — the session-disconnect handler over its
 * dependencies; `server.ts` builds the one production instance,
 * `restartDisconnectedPersona`, bound to the real holders at call time.
 *
 * A registered session for persona `key` closed: log it and schedule a
 * restart of that persona in its working directory. `via` qualifies the log
 * line (e.g. ` (SSE abort)`). A key that is not an applied persona gets one
 * line and nothing more.
 *
 * While the server is shutting down (the HTTP server's stop aborts every MCP
 * stream, which lands here), it logs one skip line, the one
 * `scheduleRestart` logs then, and does nothing more: no restart, no arm.
 *
 * while the persona's `tmux-unavailable` outage is raised, the
 * retry timer's retries, one per backoff interval, are the only attempts made
 * for it, so no restart is ever scheduled here, and one line says what was
 * done instead (`armMissingTmuxUnavailableRetry` decides):
 *   - its retry timer is armed: nothing more;
 *   - it is latched or work is in flight for it: nothing is armed;
 *   - there is no retry controller: nothing is armed;
 *   - otherwise its timer is armed with the ENVIRONMENT cause, so a retry
 *     comes even with `session_restart_delay` 0 and `health_check_interval` 0.
 *
 * @internal
 */
export function _buildRestartDisconnectedPersona(
  deps: RestartDisconnectedPersonaDeps,
): (key: string, via: string) => void {
  return (key, via) => {
    const persona = deps.getPersona(key)
    if (!persona) {
      deps.log(`[slack] Session disconnected${via}: persona=${key} is not an applied persona`)
      return
    }
    const ref = renderPersonaRef(persona.name, persona.key)
    deps.log(`[slack] Session disconnected${via}: persona ${ref} cwd="${persona.working_directory}"`)
    if (deps.isShuttingDown()) {
      deps.log(`[slack] Skipping restart — server is shutting down (persona=${key})`)
      return
    }
    const head = `[slack] Session disconnected${via}: persona ${ref} has its tmux-unavailable outage raised`
    const branch = armMissingTmuxUnavailableRetry(
      key,
      deps,
      `${head} with no retry timer — no restart scheduled; arming one`,
    )
    switch (branch) {
      case 'not-raised':
        const profile = runningAgentProfileOf(key)
        if (!profile || profile.recoversOwnMcpSession) return
        // Session-id resume is owned by agent-director; launchSession
        // relaunches the persona in its own working directory.
        deps.scheduleRestart(key, persona.working_directory)
        return
      case 'retry-armed':
        deps.log(`${head} — no restart scheduled; its retry timer recovers it`)
        return
      case 'latched':
        deps.log(`${head} and is latched — no restart scheduled, no retry timer armed`)
        return
      case 'in-flight':
        deps.log(`${head} with work in flight — no restart scheduled, no retry timer armed`)
        return
      case 'no-controller':
        deps.log(`${head} and no retry controller — no restart scheduled, no retry timer armed`)
        return
      case 'armed':
        return
    }
  }
}

/**
 * The one session-disconnect handler, reached from a registered session's
 * close and its SSE abort (see `_buildRestartDisconnectedPersona`), over the
 * applied-persona lookup, `restart.ts`'s `scheduleRestart`, the shutdown flag
 * and the production `tmuxUnavailableRetryDeps`, each read at call time.
 */
const restartDisconnectedPersona = _buildRestartDisconnectedPersona({
  ...tmuxUnavailableRetryDeps,
  getPersona: getAppliedPersona,
  scheduleRestart: (key, cwd) => scheduleRestart(key, cwd),
  isShuttingDown: () => shuttingDown,
})

/**
 * Drop the session registered for persona `key` (`dropPersonaSession`: the
 * registry entry and its MCP session IDs go before the transport closes, so
 * neither `onsessionclosed` nor the SSE abort restarts anything) and stop its
 * SSE keep-alive. Resolves whether a session was registered.
 */
async function dropPersonaSessionAndKeepAlive(key: string): Promise<boolean> {
  const session = getSessionByPersona(key)
  if (session) stopSseKeepAlive(session.transport)
  return dropPersonaSession(key)
}

/** Capture only the initial request's normalized header, without consuming its body. */
export function captureMcpPersonaHeader(input: Request | Headers): string | null {
  const headers = input instanceof Request ? input.headers : input
  for (const method of sessionIdentificationMethods()) {
    if (method.kind !== 'header') continue
    const value = headers.get(method.headerName)
    if (value !== null) return value
  }
  return null
}

/** Presence selects header identity even when its value will fail admission. */
export function choosePendingSessionIdentity(header: string | null): { kind: 'roots' } | Extract<SessionAdmissionIdentity, { kind: 'header' }> {
  return header === null ? { kind: 'roots' } : { kind: 'header', value: header }
}

function initPendingSession(personaHeader: string | null): { pendingId: string; transport: WebStandardStreamableHTTPServerTransport } {
  const pendingId = crypto.randomUUID()
  // Bind the pending connection to the lives present before the SDK handshake.
  const startingLives = new Map((personaConfig?.personas ?? []).map(persona =>
    [persona.key, channelDeliveryStore?.authority.incarnation(persona.key)]))

  // Stub entry the session's tool handlers close over. Its persona key stays
  // empty (tools refuse) until identity admission promotes this same object in
  // place with the persona key and the real-path cwd.
  const entryStub: SessionEntry = {
    cwd: '',
    personaKey: '',
    transport: null as unknown as WebStandardStreamableHTTPServerTransport,
    server: null as unknown as import('@modelcontextprotocol/sdk/server/index.js').Server,
    connected: true,
    peerPort: 0,
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => pendingId,
    onsessioninitialized: (_mcpSessionId) => {
      // Transport-level init. Identity admission happens via server.oninitialized.
    },
    onsessionclosed: async (mcpSessionId) => {
      stopSseKeepAlive(transport)
      // Session closed — clean up pending or registered state
      const pending = getPendingSession(mcpSessionId)
      if (pending) {
        removePendingSession(mcpSessionId)
        console.error(`[slack] Session disconnected: pending (not yet matched to a persona)`)
        await closePendingSession(mcpSessionId, transport, pendingSessionCloseDeps)
        return
      }
      const key = unregisterByMcpSessionId(mcpSessionId)
      if (key) restartDisconnectedPersona(key, '')
    },
  })

  entryStub.transport = transport
  startSseKeepAlive(transport)

  // Build the MCP server (its tools close over entryStub)
  const server = createSessionServer(entryStub, sessionToolDeps)
  entryStub.server = server

  // Admit only after the SDK accepts initialization and its initialized notification.
  server.oninitialized = () => {
    const caps = server.getClientCapabilities()
    const clientInfo = server.getClientVersion?.() ?? (server as any)._clientVersion
    console.error(`[slack] Session "${pendingId}" initialized`)
    console.error(`[slack]   Client: ${JSON.stringify(clientInfo)}`)
    console.error(`[slack]   Capabilities: ${JSON.stringify(caps)}`)
    handleInitialized(pendingId, server, personaHeader, startingLives).catch((err) => {
      console.error(`[slack] Error in roots handler for session "${pendingId}":`, err)
    })
  }

  // Store as pending — pass entryStub so the promotion path can mutate it in
  // place, keeping tool handler closures in sync with the registry entry.
  createPendingSession(pendingId, transport, server, entryStub)

  // Wire server to transport
  server.connect(transport).catch(async (err) => {
    console.error(`[slack] Error connecting MCP server for pending session "${pendingId}":`, err)
    await closePendingSession(pendingId, transport, pendingSessionCloseDeps)
  })

  return { pendingId, transport }
}

// ---------------------------------------------------------------------------
// Request-driven session identification
//
// Called after the MCP initialized notification. A captured header selects
// a configured persona key; only its absence waits for SSE and roots/list.
// Both methods admit a matched persona only while that persona is up
// (`decideSessionAdmission`), and never while that directory is held
// for an old life that may still be running. On admission: promotes the pending session to
// registered under the persona key. On no match, a held directory, a persona
// that is not up, or an error: disconnects it.
// ---------------------------------------------------------------------------

/**
 * Wait for the client to open a GET SSE stream on the transport.
 * The MCP SDK silently drops server-to-client requests when no SSE stream
 * is available, so we must wait before calling roots/list.
 */
async function waitForSseStream(
  transport: WebStandardStreamableHTTPServerTransport,
  timeoutMs = 10_000,
): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    // Check the transport's internal stream mapping for the standalone GET stream
    if ((transport as any)._streamMapping?.has('_GET_stream')) return true
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return false
}

/**
 * How `handleInitialized` disconnects a pending session it will not register
 * (`closePendingSession`): the pending map's remove and this module's SSE
 * keep-alive stop.
 */
const pendingSessionCloseDeps: ClosePendingSessionDeps<WebStandardStreamableHTTPServerTransport> = {
  removePending: removePendingSession,
  stopKeepAlive: stopSseKeepAlive,
}

/** The argument is a redacted thrown-value description. Pure. */
export function resumeObservationRequestFailedLine(key: string, failure: string): string {
  return `[slack] requesting a resumed-launch observation for persona=${key} failed: ${failure}`
}

export interface HandleInitializedDeps {
  /** Applied configuration and authority facts, read where the initialization flow needs them. */
  getPersonas(): readonly ConfiguredPersona[]
  getIncarnation(key: string): string | undefined
  isRetiring(key: string): boolean | undefined
  /** Live shutdown query, checked after waits and before promotion. */
  isShuttingDown(): boolean
  /** Transport adapters; production keeps the existing SSE and SDK roots-request timeouts. */
  waitForSseStream: typeof waitForSseStream
  listRoots(server: Pick<import('@modelcontextprotocol/sdk/server/index.js').Server, 'listRoots'>): Promise<{ roots: { uri: string }[] }>
  /** Roots admission over the live up predicate and old-life directory hold. */
  decideSessionAdmission: (identity: SessionAdmissionIdentity, personas: readonly ConfiguredPersona[]) => ReturnType<typeof decideSessionAdmission>
  getPendingSession: typeof getPendingSession
  closePendingSession(pendingId: string, transport: WebStandardStreamableHTTPServerTransport): Promise<void>
  getSessionByPersona: typeof getSessionByPersona
  registerSession: typeof registerSession
  forgetNotConnectedEpisode: typeof forgetNotConnectedEpisode
  registerMcpSessionId: typeof registerMcpSessionId
  /** Defaults are the real registry/restart functions, including in seam callers. */
  completePendingSessionMapping?: typeof completePendingSessionMapping
  refusePendingSessionMapping?: typeof refusePendingSessionMapping
  cancelRestartTimer?: typeof cancelRestartTimer
  noteMcpConnected?: typeof noteMcpConnected
  requestResumeConnectionRead?: typeof requestResumeConnectionRead
  log(...values: unknown[]): void
}

/**
 * Initialization orchestration over injected transport, admission and registry
 * operations. The production binding below reads its holders at call time.
 * Only the synchronous promotion commit releases held tools; every other
 * ending refuses its gate before closing the transport.
 * @internal
 */
export function _buildHandleInitialized(
  deps: HandleInitializedDeps,
): (pendingId: string, server: Pick<import('@modelcontextprotocol/sdk/server/index.js').Server, 'listRoots'>, personaHeader?: string | null, initialLives?: ReadonlyMap<string, string | undefined>) => Promise<void> {
  const completeMapping = deps.completePendingSessionMapping ?? completePendingSessionMapping
  const refuseMapping = deps.refusePendingSessionMapping ?? refusePendingSessionMapping
  const cancelRestart = deps.cancelRestartTimer ?? cancelRestartTimer
  const observeResume = deps.requestResumeConnectionRead ?? requestResumeConnectionRead
  return async (pendingId, server, personaHeader = null, initialLives) => {
    const pendingEntry = deps.getPendingSession(pendingId)
    if (!pendingEntry) {
      deps.log(`[slack] Pending session "${pendingId}" disappeared before roots resolution`)
      return
    }
    const current = () => !deps.isShuttingDown() && deps.getPendingSession(pendingId) === pendingEntry &&
      pendingEntry.stub?.connected !== false
    let committed = false
    try {
      const startingLives = initialLives ?? new Map(deps.getPersonas().map(persona =>
        [persona.key, deps.getIncarnation(persona.key)]))
      if (!current()) return

      const choice = choosePendingSessionIdentity(personaHeader)
      let identity: SessionAdmissionIdentity
      if (choice.kind === 'header') {
        identity = choice
      } else {
        // Only roots identity waits for SSE and asks for roots.
        const sseReady = await deps.waitForSseStream(pendingEntry.transport)
        if (!sseReady) {
          deps.log(`[slack] Timed out waiting for SSE stream from session "${pendingId}" — disconnecting`)
          return
        }
        if (!current()) return
        let roots: { uri: string }[]
        try { roots = (await deps.listRoots(server)).roots }
        catch (err) {
          deps.log(`[slack] roots/list failed for pending session "${pendingId}":`, err)
          return
        }
        if (!current()) return
        if (!roots.length) {
          deps.log(`[slack] Pending session "${pendingId}" reported no roots — disconnecting`)
          return
        }
        identity = { kind: 'roots', rootsPath: resolve(expandTilde(fileURLToPath(roots[0]!.uri))) }
      }
      const admission = deps.decideSessionAdmission(identity, deps.getPersonas())
      if (admission.kind !== 'admitted') {
        if (admission.kind === 'unmatched' && identity.kind === 'roots') {
          deps.log(`[slack] Session connected with CWD "${resolveRealPath(identity.rootsPath)}" — no matching persona`)
        }
        return
      }

      const { persona } = admission
      const realCwd = resolveRealPath(identity.kind === 'header' ? persona.working_directory : identity.rootsPath)
      const incarnation = deps.getIncarnation(persona.key)
      if (!incarnation || startingLives.get(persona.key) !== incarnation || deps.isRetiring(persona.key) || !current()) return
      const ref = renderPersonaRef(persona.name, persona.key)
      const existingSession = deps.getSessionByPersona(persona.key)

      // No await in this commit: tools wake only after routing and restart
      // state both refer to this newly registered session.
      const entry = deps.registerSession(realCwd, persona.key, pendingId, undefined, incarnation)
      ;(deps.noteMcpConnected ?? noteMcpConnected)(persona.key)
      deps.forgetNotConnectedEpisode(persona.key)
      deps.registerMcpSessionId(pendingId, persona.key)
      cancelRestart(persona.key, { reason: 'session-connected' })
      if (!completeMapping(pendingEntry, entry)) return
      committed = true
      try {
        observeResume(persona.key, () => !deps.isShuttingDown() &&
          deps.getIncarnation(persona.key) === incarnation && !deps.isRetiring(persona.key))
      } catch (err) {
        deps.log(resumeObservationRequestFailedLine(persona.key, describeThrownValue(err)))
      }

      if (existingSession) {
        deps.log(`[slack] Session replaced existing connection for persona ${ref}`)
      }
      deps.log(`[slack] Session connected: persona ${ref} cwd="${realCwd}"`)
    } finally {
      // Includes malformed roots, thrown admission/registration dependencies,
      // shutdown and a pending entry closed or replaced during either await.
      if (!committed) {
        refuseMapping(pendingEntry)
        await deps.closePendingSession(pendingId, pendingEntry.transport)
      }
    }
  }
}

/** The initialization handler used by every production session's oninitialized callback. */
const handleInitialized = _buildHandleInitialized({
  getPersonas: () => personaConfig?.personas ?? [],
  getIncarnation: key => channelDeliveryStore?.authority.incarnation(key),
  isRetiring: key => channelDeliveryStore?.isRetiring(key),
  isShuttingDown: () => shuttingDown,
  waitForSseStream,
  listRoots: server => server.listRoots(),
  decideSessionAdmission: (identity, personas) => decideSessionAdmission(identity, personas, {
    isPersonaUp,
    describeNotUp: describePersonaNotUpByKey,
    log: (line) => console.error(line),
    heldDirectory: oldLifeHeldDirectory,
  }),
  getPendingSession,
  closePendingSession: (pendingId, transport) => closePendingSession(pendingId, transport, pendingSessionCloseDeps),
  getSessionByPersona,
  registerSession,
  forgetNotConnectedEpisode,
  registerMcpSessionId,
  completePendingSessionMapping,
  refusePendingSessionMapping,
  cancelRestartTimer,
  requestResumeConnectionRead,
  log: (...values) => console.error(...values),
})

// ---------------------------------------------------------------------------
// Inbound delivery per persona
// ---------------------------------------------------------------------------

/**
 * The one persona-routing instance. The event router hands each `message`,
 * `app_mention`, `reaction_added` and `reaction_removed` event to it with
 * the receiving persona as the only receiver.
 */
// Holders are populated in main(), after the duplicate-server guard and before admission.
let deliveryQueue: ReplyReminderQueue | undefined
let threadMemory: ThreadMemory | undefined
let memoryHolds: MemoryHoldResolver | undefined
let postHolds: PostHoldResolver | undefined
let unsubscribePostHolds: (() => void) | undefined
let testMeasurements: TestMeasurements | undefined
let unsubscribeTestMeasurements: (() => void) | undefined
/** Set only by the measurement record; intake reads it at each receipt. */
let ackTimingObserver: ((timing: AckTiming) => void) | undefined
const HOLD_CLOCK: PostHoldClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => { const timer = setTimeout(callback, ms); timer.unref(); return timer },
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}
let threadMemorySeal: ThreadMemorySeal | undefined
let threadMemoryRetries: ThreadMemoryRetries | undefined
let ownPostLookups: OwnPostLookups | undefined
let threadMemoryReporting: ReturnType<typeof createThreadMemoryReporting> | undefined
type BufferedThreadMemoryEvent = (
  | { source: 'memory'; event: ThreadMemoryEvent }
  | { source: 'seal'; event: ThreadMemorySealEvent }
  | { source: 'retry'; event: ThreadMemoryRetryEvent }
  | { source: 'holds'; event: MemoryHoldEvent }
  | { source: 'lookup'; event: OwnPostLookupEvent }
) & { outage?: ReturnType<ThreadMemory['outage']> }
const bufferedThreadMemoryEvents: BufferedThreadMemoryEvent[] = []
function dispatchThreadMemoryReport(value: BufferedThreadMemoryEvent): void {
  try {
    // Keep observation-time readiness with startup events. Replaying an early
    // read against the final healthy store would close its outage too soon.
    if ((value.source === 'memory' || value.source === 'retry') && 'key' in value.event && value.outage === undefined) {
      value = { ...value, outage: threadMemory?.outage(value.event.key) }
    }
    if (!threadMemoryReporting) {
      // The seal retains these for startupFindings, including late first reads.
      if (value.source !== 'seal' || (value.event.type !== 'changed-while-stopped' && value.event.type !== 'own-post-joins-lost')) bufferedThreadMemoryEvents.push(value)
      return
    }
    switch (value.source) {
      case 'memory': threadMemoryReporting.threadMemoryEvent(value.event, value.outage); return
      case 'seal': threadMemoryReporting.sealEvent(value.event); return
      case 'retry': threadMemoryReporting.retryEvent(value.event, value.outage); return
      case 'holds': threadMemoryReporting.holdsEvent(value.event); return
      case 'lookup': threadMemoryReporting.lookupEvent(value.event); return
    }
  } catch { /* reporting must not reach a store or skip its retry consumer */ }
}
/** The existing lifecycle window fences old events as well as armed work. */
function threadMemoryEligible(key: string): boolean {
  return !personaConfig?.personas.some(p => p.key === key && isRefusedPersona(p))
}
function threadMemoryWorkAllowed(key: string): boolean {
  return !shuttingDown && !personaEpisodes?.isClosed() && (personaEpisodes?.teardownWindowState(key) ?? 'none') === 'none' &&
    threadMemoryEligible(key)
}
let unsubscribeThreadMemory: (() => void) | undefined
let replyReminders: ReplyReminders | undefined
let deliveryPreparation: DeliveryPreparation | undefined
let deliveryEngines: DeliveryEngines | undefined
let deliveryLifecycle: DeliveryLifecycle | undefined
/** Test seam: share one typing gate and launch identity with the session manager; undefined resets both. */
export function _setDeliveryLifecycle(value: DeliveryLifecycle | undefined): void {
  deliveryLifecycle = value
  setDeliveryLifecycle(value)
}
let deliveryReporting: ReturnType<typeof createDeliveryReporting> | undefined
let sharedStateReporting: ReturnType<typeof createSharedStateReporting> | undefined
let unsubscribeSharedStateReporting: (() => void) | undefined
/** The one `react` hand-off owner (Bot-to-Bot Reaction Notices); persona teardown forgets its key's work, shutdown stops it. */
let reactHandoff: ReturnType<typeof createReactHandoff> | undefined
const bufferedQueueEvents: QueueEvent[] = []
const bufferedHeldReleases = new Map<string, { key: string; item: QueueItem }>()
/** Independent observer ports; none can interrupt durability. */
export const memoryHoldEvents = { emit: (event: MemoryHoldEvent): void => dispatchThreadMemoryReport({ source: 'holds', event }) }
export const threadMemoryEvents = { emit: (event: ThreadMemoryEvent): void => {
  // At startup the queue must first advance the persona clock past its saved
  // arrivals; activation below captures that read. A live first read captures
  // here, before its asynchronous hold resolution and flush can move the end.
  try {
    if (event.type === 'read' && reloadController?.sharedChannels() && threadMemoryWorkAllowed(event.key)) ownPostLookups?.journalRead(event.key)
  } catch { /* range capture cannot interrupt reporting or read recovery */ }
  dispatchThreadMemoryReport({ source: 'memory', event })
  try {
    if (event.type === 'append-failed' || event.type === 'creation-failed') threadMemoryRetries?.appendFailed(event.key)
    else if (event.type === 'read-failed') threadMemoryRetries?.readFailed(event.key)
  } catch { /* a retry consumer cannot affect reporting or the store */ }
} }
export function resolveMemoryHolds(key: string, mode: 'live' | 'recovered' = 'live'): Promise<unknown> {
  return !shuttingDown && getAppliedPersona(key) ? memoryHolds?.resolve(key, mode) ?? Promise.resolve() : Promise.resolve()
}
/** Set once start has recovered every queue key; a journal loaded later recovers in its loading turn. */
let queueStartRecovered = false
/** The start's recovery of one queue key: its queued joins now, then, detached,
 * its Post Holds' restart release and k8's 'recovered' resolution. k8's
 * compaction follows both saves, after its own save's retry too; only when k8
 * can't judge (unknown), or a failed join recovery keeps it from being asked,
 * are the releases compacted here. At start k8 resolves once the releases are
 * saved. In the turn that first loads a journal after start, k8 takes the
 * journal's holds at once, before that turn can store a live one; the
 * releases' save is already queued ahead of k8's first write. A failed join
 * recovery leaves the queue's join copies, and k8's resolution, to this key's
 * next bring-up. */
function recoverQueueKeyAtStart(key: string, loadingTurn = false): void {
  const queue = deliveryQueue, resolver = postHolds
  if (!queue || !threadMemory || !resolver || !threadMemoryWorkAllowed(key)) return
  let joinsRecovered = true
  try { recoverQueuedJoins(key, queue, threadMemory) } catch { joinsRecovered = false }
  const resolveMemory = () => joinsRecovered && threadMemoryWorkAllowed(key) ? memoryHolds?.resolve(key, 'recovered', true) : undefined
  const releasing = resolver.releaseUntracked(key)
  const resolving = loadingTurn ? resolveMemory() : releasing.then(resolveMemory)
  void Promise.all([resolving, releasing]).then(async ([resolved]) => {
    if ((!joinsRecovered || resolved === 'unknown') && threadMemoryWorkAllowed(key)) await queue.compact(key, () => threadMemoryWorkAllowed(key))
  }).catch(() => {})
}
/** Observer port for Thread Memory reporting; the seal retains startup findings. */
export const threadMemorySealEvents = { emit: (event: ThreadMemorySealEvent): void => {
  dispatchThreadMemoryReport({ source: 'seal', event })
  try {
    if (event.type === 'seal-write-failed' && !shuttingDown && !personaEpisodes?.isClosed()) threadMemoryRetries?.sealWriteFailed()
  } catch { /* isolated retry consumer */ }
} }
let deliveryClients: ReturnType<typeof createDeliveryClientFactory> | undefined
export const deliveryEngineEvents = { emit: (event: DeliveryEngineEvent): void => { deliveryReporting?.engineEvent(event); if (event.type === 'item-delivered') replyReminders?.wake(event.key) } }
/** binds event handling here; supplies facts without notices or wording. */
export const deliveryQueueEvents = { emit: (event: QueueEvent): void => {
  // A saved withdrawal or parking unblocks the FIFO with no new traffic.
  if (event.type === 'holds-resolved') { try { deliveryQueueWake.wake(event.key) } catch { /* the next tick still delivers */ } }
  if (deliveryReporting) deliveryReporting.queueEvent(event); else bufferedQueueEvents.push(event)
} }
/** engine binds this hook after startup; until then queued work waits. */
export const deliveryQueueWake = { wake: (_key: string): void => {} }
const personaRouting = createPersonaRouting({
  membership: {
    read: (key, channel, mode) => channelMembership?.read(key, channel, mode) ?? { kind: 'unresolved', reason: 'current-membership-missing' },
    hasUnresolved: (key, channel) => channelMembership?.hasUnresolved(key, channel) ?? false,
    request: key => channelMembership?.request(key),
  },
  getPersonaConfig: () => personaConfig,
  reactionsInForce: reactionsInForceFor,
  getBotIdentity: identityFor,
  queue: {
    accept: (key, input) => {
      if (!deliveryQueue) return Promise.resolve({ status: 'failed' as const, error: new Error('Queue not started') })
      return deliveryQueue.accept(key, input)
    },
    acceptDecided: (key, slackKey, decide, thread) => {
      if (!deliveryQueue) {
        const decision = decide({ keyChecked: false })
        return Promise.resolve('skip' in decision ? { status: 'skipped' as const, outcome: decision.skip }
          : { status: 'failed' as const, error: new Error('Queue not started') })
      }
      return deliveryQueue.acceptDecided(key, slackKey, decide, thread)
    },
    lookupSlackKey: (key, slackKey) => deliveryQueue?.lookupSlackKey(key, slackKey),
    lookupReactionKey: (key, reactionKey) => deliveryQueue?.lookupReactionKey(key, reactionKey),
  },
  // main() builds the connection manager after this; no event arrives before it.
  isRunBotIdentity: (id) => connections?.isRunBotIdentity(id) ?? false,
  prepare: (key, item) => deliveryPreparation?.prepare(key, item) ?? Promise.resolve(),
  onReceived: (key, item, mode) => {
    if (deliveryReporting) deliveryReporting.received(key, item, mode)
    else if (mode === 'recovered') bufferedHeldReleases.set(`${key}:${item.accepted.seq}`, { key, item })
  },
  monotonicNow: HOLD_CLOCK.now,
  ackTiming: () => ackTimingObserver,
  // The resolver takes the decision's retention; with no resolver it is released.
  postHolds: { held: (key, hold, retention) => postHolds ? postHolds.held(key, hold, retention) : retention() },
  onHoldStored: key => {
    try { void resolveMemoryHolds(key).catch(() => {}) } catch { /* independent hold owners */ }
    try { postHolds?.check(key) } catch { /* independent hold owners */ }
    // A held exact save corrects a posted storage warning without its release.
    try { deliveryReporting?.holdStored(key) } catch { /* reporting is independent of the holds */ }
  },
  archive: (key, event) => archiveWrite?.(key, event),
  // No runner in a dry run: the hook does nothing.
  onOwnMessage: (key, event, identity) => ownPostLookups?.ownMessage(key, event, identity),
  log: (line) => console.error(line),
  // Both intake modes read current shared choices and readability through
  // the adapter main() binds, also used by session tools and reload. Before
  // it is bound, channel selection remains unresolved.
  getChannelDelivery: () => channelDeliveryStore,
  threadMemory: (key, channel, root) => {
    ownPostJoins?.settleDeferred(key, channel)
    // A queue replay awaiting its repair rewrite holds untrusted joins: no
    // thread is not-joined until the repair turn has recovered them.
    if (deliveryQueue?.durabilityPending?.(key)) return 'unknown'
    return threadMemory?.view(key, channel, root) ?? 'unknown'
  },
  // The one owner's in-memory posts under the current stamp; none before it exists.
  pendingOwnPosts: (key, channel) => pendingOwnPostViews(ownPostJoins?.pendingOwnPosts(key, channel) ?? []),
  // The same owner's retention, which a Post Hold's decision hands to postHolds.held.
  retainOwnPostOutcomes: (key, operationIds) => ownPostJoins?.retainOutcomes(key, operationIds) ?? (() => {}),
  joins: {
    stamp: (key, channel) => threadMemory ? reloadController?.sharedChannels()?.channelStamp(key, channel) : undefined,
    hasSavedJoin: (key, channel, root, stamp) => threadMemory?.hasSavedJoin(key, channel, root, stamp) ?? false,
    clock: key => threadMemory!.clock(key),
    addJoin: (key, fact) => threadMemory?.addJoin(key, fact) ?? false,
    saveJoins: (key, facts) => threadMemory?.saveJoins(key, facts, { coalesce: true }) ?? Promise.resolve({ kind: 'cancelled' }),
  },
  threadStampUndecided: (key, channel) => reloadController?.sharedChannels()?.channelStamp(key, channel)?.kind === 'undecided',
  threadStampEpisodes: {
    begin: (key, channel) => personaEpisodes?.threadStampUndecided.begin(key, channel) ?? false,
    end: (key, channel) => personaEpisodes?.threadStampUndecided.end(key, channel),
  },
  // Asked for a lost message only: one lost for a persona that is not up
  // restarts nothing.
  isPersonaUp,
  isLatched: (key) => personaLatch?.isLatched(key) ?? false,
  isTmuxUnresponsive: (key) => personaTmuxUnresponsive?.holds(key) ?? false,
  isLaunchRunning: (key) => isLaunchInFlight(key),
  isWorkInFlight: isPersonaWorkInFlight,
  // while P's live-row sequence,
  // or an old-life wait step for a hold P waits on, runs, a lost message
  // reports `restarting`, asked after states 1 to 5 and before
  // `session-starting`, even while its row reads `pending`, with no status
  // read and no human-triggered restart. Resolved at call time through the
  // session manager's queries, which answer false before main() installs
  // the registry, the hold set and the wait's bindings.
  isSequenceOrWaitRunning: (key) => isSequenceOrOldLifeWaitRunning(key),
  // the lost-message read is the liveness adapter's
  // one `status` for P (no new getClient() site), read at call time; before
  // main() builds the adapter no read is made and the answer is `unknown`,
  // which leaves session-starting out. It runs outside any launch or
  // recovery attempt, so an UNAVAILABLE or UNCLASSIFIED answer arms nothing
  // and opens no episode, while ENVIRONMENT and CONFIG raise their outages
  // and arm the retry timer as from any verb.
  readRowLiveness: (key) => personaRowLiveness?.(key) ?? Promise.resolve(LIVENESS_READING_UNKNOWN),
  // state 5 applies only while P's retry timer is
  // armed. Its notice says CSCB is retrying, so a P whose retry timer is not
  // armed is not reported `not-answering`, whatever condition or flag is
  // raised. The routing also asks the restart cap itself, so a P
  // at the cap reports `restart-limit-reached` even while a timer that will
  // stop at its next retry is still armed. Read at call time through the
  // holder main() sets: before main() builds the controller no timer is armed.
  isRetryArmed: (key) => unavailableRetry?.isArmed(key) === true,
  // before a lost message's state is decided, a P that would
  // be `not-answering` but for the retry-timer gate, with its
  // tmux-unavailable outage raised and below the restart cap, has
  // its retry timer armed when none is armed, P is not latched and nothing
  // is in flight for it: the same check the session-disconnect handler
  // makes, over the same holders, read at call time. The decision then sees
  // the armed timer and reports `not-answering`. It never schedules a
  // restart. While the server is shutting down it arms nothing
  // and logs nothing: shutdown has closed the retry controller, which would
  // refuse the arm.
  armRetryTimerIfMissing: (key) => {
    if (shuttingDown) return
    armMissingTmuxUnavailableRetry(
      key,
      tmuxUnavailableRetryDeps,
      buildQueuedMessageRetryLine(key),
    )
  },
  // state 4: P's kill-failure episode is open (the ordinary
  // version of the kill-failure alert was raised at P's destination and its
  // row has not since read `ended` or `missing`, or been found gone), or P
  // waits on an old-life hold whose old key's kill has failed (
  // a teardown, start-sweep or wait kill decided the ordinary
  // version, or the wait's step 5 found the row still live; until the hold
  // ends). Read at call time through the holder main() sets and the session
  // manager's hold query: before main() builds the alerts and installs the
  // hold set, neither holds. The survivor version opens no episode and marks
  // no hold, so it never reports this state.
  isKillFailed: (key) => personaKillFailureAlerts?.isOpen(key) === true || waitsOnKillFailedHold(key),
  // state 3, P is held on ErrInvalidFlags (a reuse
  // spawn's ErrInvalidFlags whose re-check did not stop the server): a lost
  // message reports `cannot-launch` and fires no human-triggered restart.
  // Read at call time through the holder main() sets: before main() builds
  // the hold no persona is held.
  isHeldOnInvalidFlags: (key) => personaInvalidFlagsHold?.isHeld(key) === true,
})

// Permission Block Kit builders moved to src/permission-poller.ts
// (owns the message + action_id encoding).

// ---------------------------------------------------------------------------
// Persona configuration
// ---------------------------------------------------------------------------

/**
 * The applied persona configuration, as main()'s start resolution chose it
 * the last-applied record when there is one, never the
 * edited config file. A confirmed apply's step 1 reassigns it (
 * the reload controller's `onApplied`, through
 * `configInEffect`) to the confirmed persona set and the confirmed
 * `channel_mode` switch, with every other server-wide value kept
 * from start time until the next start. The switch is the one server-wide
 * setting applied in place: every consumer of the channel mode reads it from
 * here at call time (`channelModeOf`). Null only before main() resolves the
 * start; every getter reads it at call time.
 */
let personaConfig: PersonaConfig | null = null

/**
 * The reload controller: built in main, which resolves the
 * start through it; the file guard reads its protected credentials files.
 * Undefined before main() builds it (nothing is built or read at import).
 */
let reloadController: ReloadController | undefined

/**
 * The adapter (`channel-delivery.ts`) over the sole shared authority in
 * config.json.last-applied: bound by main after startup recovery resolves the
 * applied configuration and before bring-up. Routing in both modes, session
 * tools and reload read it at call time. It owns no separate file or fallback
 * choices. Undefined before main() binds it (nothing is read at import):
 * channel selection is unresolved and the assignment tool refuses.
 */
let channelDeliveryStore: ChannelDeliveryStore | undefined

/**
 * The applied persona with this key, read from the current persona config at
 * call time; undefined when there is none. The one by-key lookup: the
 * notifier and the MCP tools both use it.
 */
function getAppliedPersona(key: string): Persona | undefined {
  const persona = personaConfig?.personas.find((p) => p.key === key)
  return persona && isSupportedPersona(persona) ? persona : undefined
}

/**
 * Persona `key`'s Reactions In Force: the pair its live server-start
 * Activation or Bring-Up recorded (`persona-reactions.ts`), else the applied
 * persona's own Effective pair, else undefined (no reaction). The one
 * per-persona reaction lookup: intake's queued name, the queued and delivered
 * acknowledgement stages, and the `react`/`reply` tools' delivered name and
 * legacy removal all read it at call time.
 */
function reactionsInForceFor(key: string): ReactionsInForce | undefined {
  return reactionsInForceOf(key, getAppliedPersona(key))
}

/**
 * The server-wide reply chunking: `reply_chunk_limit` and `reply_chunk_mode`,
 * read from `personaConfig` at call time. A confirmed apply keeps their
 * start-time values (`configInEffect`), so they change only at the next start.
 * Before main resolves the start: the default chunking (`replySettingsOf`).
 * The `reply` tool's one chunking source; reactions come from
 * `reactionsInForceFor`.
 */
function getReplySettings(): ReplySettings {
  return replySettingsOf(personaConfig)
}


// ---------------------------------------------------------------------------
// Persona notices
// ---------------------------------------------------------------------------

/**
 * The one destination resolver: resolves each persona's
 * destination and caches its DM conversation per persona and contact. Shared
 * by the notifier and the permission poller, so they open a persona's DM
 * once. The one destination rule reads the switch from `personaConfig`, the
 * configuration in effect, at each attempt.
 * Side-effect-free to build: an empty cache, no timer, no Slack call.
 */
const personaDestinations = createPersonaDestinations({
  log: (line) => console.error(line),
  getPersonaConfig: () => personaConfig,
  ownPosts,
})

/**
 * The one destination hold: when a post to a persona's
 * destination fails, holds that persona's prompts and notices, retries them
 * on the backoff and logs one `persona-destination-failed` line per
 * episode. Shared by the notifier and the permission poller, so one persona's
 * prompts and notices share one episode. Built at module scope like the
 * notifier it is given to: side-effect-free, no Slack call, and no timer until
 * a notice is held (the real clock is its default). A persona's teardown reaches a
 * persona's `cancel(key)` here, beside `personaDestinations.forget(key)`;
 * shutdown cancels every persona.
 */
const personaDestinationHold = createPersonaDestinationHold({
  destinations: personaDestinations,
  getPersona: getAppliedPersona,
  clientFor,
  log: (line) => console.error(line),
})

/**
 * The one per-persona notifier. Outage state, the session manager, the JSONL
 * safeguard (installed in main()) and the persona routing's lost-message
 * notices send every persona notice through it.
 * A notice raised while its persona has no client is held, and flushed when
 * that persona reports up (the manager's status listener).
 * while a persona's teardown window is open (the
 * persona lifecycle opens it for the whole of `runTeardown`), every notice
 * for its key is written instead, one server-log line and one
 * `startup-errors.log` entry (`persona-teardown-notice`, or
 * `persona-kill-survivor` for the kill-failure alert's survivor version)
 * through `recordStartupError` with its default log directory, and so is the
 * all-clear of an outage whose onset the window routed, whenever it comes;
 * none is posted or dropped. Building it writes nothing.
 */
const personaNotifier = createPersonaNotifier({
  getPersona: getAppliedPersona,
  clientFor,
  destinations: personaDestinations,
  destinationHold: personaDestinationHold,
  isDryRun,
  log: (line) => console.error(line),
  recordStartupError: (classLabel, message) => recordStartupError(classLabel, message),
})

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

let shuttingDown = false
let httpServer: ReturnType<typeof Bun.serve> | null = null
let cronScheduler: CronScheduler | null = null


async function shutdown(reason: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return
  // Freeze candidate admission before the shutdown flag makes personas
  // ineligible or cancellation erases bring-up outcomes and holds.
  // The engine yields before any AD call; all synchronous stops
  // below complete before its candidate-only continuation can run.
  const deliverySettling = reason === 'received SIGTERM' || reason === 'received SIGINT'
    ? deliveryEngines?.settleForShutdown() : undefined
  shuttingDown = true
  refuseAllPendingSessionMappings()
  // No new message read or intake from here; an intake already started is
  // awaited below, before preparation and the queue stop.
  const reactHandoffDrained = reactHandoff?.stop()
  sharedStateReporting?.stop()
  unsubscribeSharedStateReporting?.()
  unsubscribeSharedStateReporting = undefined
  membershipScanner?.close()
  channelMembership?.close()
  membershipReadiness?.close()
  stopPermissionPoller()
  stopHealthCheck()
  // The runtime version re-check: its timers are cleared and
  // a call in flight is never acted on. Its ticks were the only re-reads of
  // agent-director's timing settings, so those stop with it.
  disposeAdVersionRecheck()
  // The reload detection tick: no further pending-file check.
  reloadController?.stopDetection()
  if (cronScheduler) {
    cronScheduler.stop()
    cronScheduler = null
  }
  void liveRowSequences?.close().catch((err: unknown) => {
    console.error(`[slack] stopping the live-row sequences on shutdown failed: ${describeThrownValue(err)}`)
  })
  cancelAllRestartTimers()
  // every persona's UNAVAILABLE retry timer stops, and none is
  // armed again (a launch still in flight that meets UNAVAILABLE arms
  // nothing), so no retry is pending after this and none fires.
  unavailableRetry?.close(UNAVAILABLE_RETRY_STOP_SHUTDOWN)
  // every latched persona's re-check timer stops and none is
  // armed again, so no re-check round is due after this; a round already in
  // its turn finishes and schedules nothing. Before the client is released.
  latchRecheckTimers?.stopAll({ allowShutdownDelivery: reason === 'received SIGTERM' || reason === 'received SIGINT' })
  // every persona's notice episodes end silently, which
  // cancels every tmux-unresponsive alert check and ends every
  // unclassified-error episode, and none begins again (a launch still in
  // flight that meets UNAVAILABLE or UNCLASSIFIED starts no condition and no
  // episode), so nothing is posted and no alert check is pending after this.
  personaEpisodes?.close()
  threadMemoryReporting?.close()
  // the old-life waits' unclassified-error episodes
  // end silently with them, and none begins again.
  oldLifeWaitUnclassifiedErrors?.close()
  // every persona's ErrInvalidFlags hold ends with the server,
  // with no post and no retry; nothing persists it, so a restart holds nothing.
  personaInvalidFlagsHold?.forgetAll()
  // Every persona's bring-up retry (directory re-checks); the manager's Slack
  // retries stop with stopAll() below.
  bringUps?.cancelAll()
  // Every persona's held notices and destination retry timer; one line per
  // persona whose held notices are dropped unposted.
  personaDestinationHold.cancelAll()
  stopAllKeepAliveTimers()


  console.error(`[slack] Shutting down: ${reason}`)

  // Await only after background work is stopped, before closing input/MCP.
  // Runtime-version refusal never starts this opportunity or any new AD call.
  await deliverySettling
  closeOwnRowReads()
  await drainPendingSessionResponses()
  if (httpServer) {
    console.error('[slack] Stopping HTTP server')
    httpServer.stop(true)
    httpServer = null
  }

  // finish fixation and drain the shared writers after every
  // synchronous stop above, before closing the transports and clients.
  const remindersStopping = replyReminders?.stop()
  deliveryReporting?.stop()
  const deliveryStopping = deliveryEngines?.stop()
  clearMcpDeliveryState()
  memoryHolds?.stop()
  postHolds?.stop()
  unsubscribePostHolds?.()
  await reactHandoffDrained
  await deliveryPreparation?.stop()
  await deliveryStopping
  setSubmissionInputServices(undefined)
  clearNotConnectedEpisodes()
  await remindersStopping
  setDeliveryLifecycle(undefined)
  await deliveryClients?.close()
  await deliveryQueue?.stop()
  threadMemoryRetries?.stopKeys()
  ownPostLookups?.stop()
  ownPostJoins?.stop()
  unsubscribeThreadMemory?.()
  await threadMemory?.quiesce()
  if (threadMemorySeal?.loadedAtStart() && threadMemory) {
    const completed = threadMemory.completedStores()
    const shutdownEntries = new Map([...threadMemory.journalFacts().keys()].map(key => {
      const identity = completed.get(key) ?? {}
      let memoryOnlyJoins: { channel: string; root: string }[] = []
      try { memoryOnlyJoins = ownPostJoins?.memoryOnlyJoins(key) ?? [] } catch { /* isolate each key's snapshot */ }
      return [key, { ...identity, ...(memoryOnlyJoins.length ? { memoryOnlyJoins } : {}) }] as const
    }))
    const result = await threadMemorySeal.writeShutdown(shutdownEntries)
    // Episodes are already closed, so their observer suppresses this event.
    // The final authorized durability operation still needs its log-only result.
    try {
      if (result.kind === 'failed') console.error(buildThreadMemorySealNotSavedLine(threadMemorySeal.path, result.error, result.unsynced))
    } catch { /* a diagnostic failure must not skip the remaining shutdown stops */ }
  }
  await threadMemory?.stop()
  await threadMemorySeal?.stop()
  threadMemoryRetries?.stopSeal()
  if (testMeasurements) await testMeasurements.stop()
  unsubscribeTestMeasurements?.()

  // Close all pending (not yet routed) MCP transports
  for (const pending of getAllPendingSessions()) {
    console.error('[slack] Closing pending MCP transport (not yet routed)')
    removePendingSession(pending.pendingId)
    try {
      await pending.transport.close()
    } catch { /* ignore */ }
  }

  // Close all active MCP transports
  for (const entry of getAllSessions()) {
    if (entry.connected) {
      console.error(`[slack] Closing MCP transport for CWD "${entry.cwd}"`)
      try {
        await entry.transport.close()
      } catch { /* ignore */ }
      entry.connected = false
    }
  }

  console.error('[slack] Disconnecting persona Slack connections')
  try {
    await connections?.stopAll()
  } catch { /* ignore */ }

  // Event 11: release the agent-director Client handle. close is
  // idempotent + never throws per the library contract, but wrap defensively.
  try {
    closeClient()
  } catch (err) {
    console.error(`[slack] closeClient on shutdown threw (ignored): ${describeThrownValue(err)}`)
  }

  // the listener's record goes with the PID file.
  removeServerPortRecord(SERVER_PORT_FILE)
  removePidFile(PID_FILE)

  console.error('[slack] Shutdown complete')
  process.exit(exitCode)
}

process.on('SIGTERM', () => { shutdown('received SIGTERM').catch(() => process.exit(1)) })
process.on('SIGINT',  () => { shutdown('received SIGINT').catch(() => process.exit(1)) })

// ---------------------------------------------------------------------------
// _runCallTimeoutStartStep
// ---------------------------------------------------------------------------

/** The dependencies of {@link _runCallTimeoutStartStep}; production defaults for any omitted. */
export interface CallTimeoutStartStepDeps {
  /**
   * Build the persona client with the call timeout and install it as the
   * singleton, closing the gate's client. Production:
   * `buildPersonaClientOrExit`, which on a construct failure or a floor
   * refusal records one startup error and exits non-zero, as the gate does.
   */
  buildPersonaClient: (callTimeoutMs: number) => Promise<unknown>
  /** The values in effect of agent-director's settings. Production: `adSettingsInEffect`. */
  valuesInEffect: () => AdSettingsInEffect
  /** The server log. */
  log: (line: string) => void
}

const PRODUCTION_CALL_TIMEOUT_START_STEP_DEPS: CallTimeoutStartStepDeps = {
  buildPersonaClient: (callTimeoutMs) => buildPersonaClientOrExit(callTimeoutMs),
  valuesInEffect: adSettingsInEffect,
  log: (line) => console.error(line),
}

/**
 * The call-timeout start step, which `main()` runs once per
 * start, right after the startup read of agent-director's settings and before
 * the template install and the start pass. With `config`, the start-time
 * configuration the start resolved (the last-applied record, else
 * `config.json`), it takes `agent_director_call_timeout_ms` (its default when
 * absent), then:
 * 1. runs the startup check once (`checkAdCallTimeoutAtStartup`): at most one
 *    warning line when the setting is at or below the need or
 *    `[pause] timeout_seconds` holds a value that is not used; a warning
 *    never stops the start and changes no value;
 * 2. builds the persona client with that value and installs it as the
 *    singleton, so every later agent-director call the server makes uses it.
 *
 * Exported for tests (`main()` cannot run in one); production passes no deps.
 *
 * @internal
 */
export async function _runCallTimeoutStartStep(
  config: ServerSettings,
  deps: Partial<CallTimeoutStartStepDeps> = {},
): Promise<void> {
  const d: CallTimeoutStartStepDeps = { ...PRODUCTION_CALL_TIMEOUT_START_STEP_DEPS, ...deps }
  const callTimeoutMs = agentDirectorCallTimeoutMsOf(config)
  checkAdCallTimeoutAtStartup(callTimeoutMs, { log: d.log, valuesInEffect: d.valuesInEffect })
  await d.buildPersonaClient(callTimeoutMs)
}

// ---------------------------------------------------------------------------
// _buildIsSessionAliveAdapter
// ---------------------------------------------------------------------------

/**
 * _buildIsSessionAliveAdapter — test-only factory for the liveness probe the
 * health tick, the restart path and re-probe share. Production code
 * wires this via main() as `isSessionAliveAdapter`; tests call it directly
 * without importing the private closure inside main().
 *
 * It answers one of four readings (`src/liveness-reading.ts`):
 * a `status` result maps through `livenessReadingForStatus` (`pending` →
 * `pending`, carrying the row's raw launch start when the result shows one,
 * another live state → `live`, `ended` or `missing` → `dead`
 * carrying the state it read, any other state → `unknown`, logged), and clears `ad-unreachable` and
 * `ad-config-malformed` (agent-director loaded its config and
 * read the store). It
 * never clears `tmux-unavailable`: a `status` is not
 * tmux-touching, so neither its success nor its `ErrSpawnNotFound` shows tmux
 * answering; only a tmux-touching success or GONE (the outage wrappers), or a
 * check that finds the row live and connected with its stream (the health
 * tick's healthy branch, a retry's healthy row), clears it. A `status` error
 * is decided by class through `src/ad-error-class.ts`:
 *   - `ErrSpawnNotFound` → `dead`, carrying no row as what it read
 *     (`LIVENESS_READING_DEAD_NO_ROW`); clears `ad-unreachable` and
 *     `ad-config-malformed`, as a state answer does;
 *   - `ErrSystemInstallDisappeared` → `unknown`: no agent state was read;
 *     raises `ad-unreachable` with its binary path, and recovery waits for
 * an authoritative agent-director observation;
 *   - `ErrTmuxNotAvailable` (ENVIRONMENT) → `unknown`; raises
 *     `tmux-unavailable` through `raiseTmuxUnavailable` with the error, which
 * posts onset for the re-bound-socket form;
 *   - a CONFIG answer (`ErrConfigMalformed`) → `unknown`; raises
 *     `ad-config-malformed` through `raiseAdConfigMalformed` with the error
 * (its one onset per episode, and its raise line), and
 *     logs the shared line below at every read;
 *   - any other thrown value (each UNAVAILABLE form, `ErrCallTimeout`,
 *     CSCB's `UnknownError` wrapper, `ErrInternal`, a name CSCB does not
 *     know, a value that is not an agent-director error) → `unknown`, with
 *     one log line: a `status` error is never read as dead.
 * Every error but `ErrSpawnNotFound` leaves `ad-config-malformed` as it was.
 * A key not in the persona config (or no config) reads `dead` with no
 * `status` call; the relaunch gate refuses such a key before any kill or
 * launch.
 *
 * After its own call it applies the session manager's own-row `status` step
 * (`applyOwnRowStatusStep`) to the answer: an UNUSABLE NAME
 * answer latches the persona (it is never reported as an
 * unclassified error, and arms nothing), and so does a latch decision of the
 * row-read rule over a returned result: a configured persona's own row
 * that reads `pending` with no launch start latches it with "launch start
 * not recorded", so such a row is never read `pending` and
 * never handed to `deferPendingRow`. The step reads the result whole, its
 * `launch_started_at` included. An answer that latched the persona
 * reads `unknown` (`livenessLatchedReading`), so the restart work, the
 * health tick and the lost-message routing ask the latch next. The step also
 * ends an old-life hold on `cscb_<key>` when the row reads `ended` or
 * `missing`, or the answer is `ErrSpawnNotFound`, and keeps it on any live
 * reading, `pending` included, so this read needs no hold
 * call of its own.
 *
 * Its bare `status` is the one persona call not made through the outage
 * wrappers, so its error branches report the error themselves
 * (`reportAgentDirectorError` with the verb `status`): inside a restart run
 * it arms the persona's retry timer, and from the health
 * tick, which runs outside every attempt, it arms nothing, except for an
 * ENVIRONMENT or CONFIG answer, which arms the persona's timer in any context
 * Inside a restart run an UNCLASSIFIED answer (an
 * `ErrInternal`, a store-open name, a name CSCB gives no handling) is also
 * reported to the persona's unclassified-error episode, but
 * `ErrSystemInstallDisappeared` is not: its `ad-unreachable` outage reports
 * the failure, and its reading is `unknown`. From the health tick nothing
 * is reported.
 *
 * The same instance is the persona routing's lost-message row read, made from the Slack event path, outside any launch or
 * recovery attempt, as the health tick's is; a read there that latched the
 * persona makes the lost message report it held for a human, with no
 * restart, since the routing decides its states again after the read. An UNAVAILABLE or UNCLASSIFIED
 * answer arms no retry timer and opens no unclassified-error episode, and,
 * `status` not being tmux-touching, no answer starts a `tmux-unresponsive`
 * condition; an ENVIRONMENT or CONFIG answer raises its outage and arms the
 * retry timer, and `ErrSystemInstallDisappeared` raises `ad-unreachable` and
 * reads `unknown`.
 *
 * @internal
 */
export function _buildIsSessionAliveAdapter(
  getPersonaConfig: () => PersonaConfig | null | undefined,
): (key: string) => Promise<LivenessReading> {
  // `key` is the persona key.
  return async (key: string) => {
    const config = getPersonaConfig()
    const persona = config?.personas.find(p => p.key === key)
    if (!persona) return LIVENESS_READING_DEAD
    if (!isSupportedPersona(persona)) return LIVENESS_READING_UNKNOWN
    const instance_id = personaInstanceId(key)
    const at = ownRowObservationAt(key, { ...LIVENESS_STATUS_SITE, actGoes: () => getPersonaConfig()?.personas.some(p => p.key === key && isSupportedPersona(p)) === true })
    try {
      at.readOwnership!.check()
      const client = getClient()
      const read = () => client.status({ instance_id })
      const readSettleEvidence = () => client.get({ instance_id })
      const r = await qualifyPersonaOwnRowRead(key, await read(), read, at, readSettleEvidence)
      at.readOwnership!.check()
      if (!getPersonaConfig()?.personas.some(p => p.key === key && isSupportedPersona(p))) return LIVENESS_READING_UNKNOWN
      // a `status` is not tmux-touching, so its success never
      // clears `tmux-unavailable`. It reads agent-director's store, so it
      // clears `ad-unreachable` and `ad-config-malformed`.
      clearOutageFlag(key, 'ad-unreachable')
      clearOutageFlag(key, 'ad-config-malformed')
      // the own-row rules over this answer; a read that
      // latched the persona reads `unknown`. the same step
      // ends an old-life hold on cscb_<key> when the row reads `ended` or
      // `missing`; a live reading, `pending` included, keeps it.
      if (applyOwnRowStatusStep(key, { result: r }, at)) return livenessLatchedReading()
      const reading = livenessReadingForStatus(r)
      if (reading.kind === LIVENESS_UNKNOWN) {
        console.error(`[slack] isSessionAlive: status answered a state CSCB does not know for persona=${key} — read as unknown, not dead`)
      }
      return reading
    } catch (err) {
      if (err instanceof OwnRowSettleCancelled || !at.readOwnership!.current()) return LIVENESS_READING_UNKNOWN
      if (!getPersonaConfig()?.personas.some(p => p.key === key && isSupportedPersona(p))) return LIVENESS_READING_UNKNOWN
      // inside a restart run (a recovery attempt) a status
      // error arms the persona's retry timer, whatever the reading below.
      // an UNCLASSIFIED status there is reported to the
      // persona's unclassified-error episode, except ErrSystemInstallDisappeared,
      // whose ad-unreachable outage already reports the failure.
      reportAgentDirectorError(key, err, 'status', {
        reportUnclassified: !isAdErrorInstance(err, ErrSystemInstallDisappeared),
      })
      // an UNUSABLE NAME answer latches the persona
      // (the own-row `status` step) and reads `unknown`, never `dead`.
      // the same step ends an old-life hold on cscb_<key> on
      // `ErrSpawnNotFound` (no row); any other error keeps it.
      if (applyOwnRowStatusStep(key, { thrown: err }, at)) return livenessLatchedReading()
      return statusErrorReading(key, err)
    }
  }
}

/** Who reads, in the own-row `status` step's lines for the liveness adapter's read. */
export const LIVENESS_STATUS_SITE = { site: 'isSessionAlive', what: 'status' } as const

/**
 * The liveness adapter's reading for a `status` answer that latched the
 * persona: `unknown`, never `dead` or `live`; the
 * step logged the one line. The restart work and the health tick then ask
 * the latch and stop; the lost-message routing decides its states again and
 * reports the latched persona as held for a human.
 */
function livenessLatchedReading(): LivenessReading {
  return LIVENESS_READING_UNKNOWN
}

/**
 * The liveness adapter's reading for a `status` error, with
 * its outage flags; see `_buildIsSessionAliveAdapter`. Decided by class
 * through `src/ad-error-class.ts`. Only `ErrSpawnNotFound` reads `dead`:
 * an installation failure supplies no observation of the agent.
 */
function statusErrorReading(key: string, err: unknown): LivenessReading {
  if (isAdErrorInstance(err, ErrSpawnNotFound)) {
    // agent-director answered, but tmux did not; `tmux-unavailable` stays raised.
    // It loaded its config and read the store, so `ad-config-malformed` clears.
    clearOutageFlag(key, 'ad-unreachable')
    clearOutageFlag(key, 'ad-config-malformed')
    return LIVENESS_READING_DEAD_NO_ROW
  }
  if (isAdErrorInstance(err, ErrSystemInstallDisappeared)) {
    setOutageFlag(key, 'ad-unreachable', binaryPathOf(err))
    // The executable disappearing says nothing about its agents. Keep the
    // outage and wait for an authoritative status answer before recovery.
    return LIVENESS_READING_UNKNOWN
  }
  if (classifyAdError(err).errorClass === AD_ERROR_CLASS_ENVIRONMENT) {
    // the raising error picks the onset.
    raiseTmuxUnavailable(key, err)
    return LIVENESS_READING_UNKNOWN
  }
  // a CONFIG answer raises `ad-config-malformed` (once per
  // episode) and still reads `unknown`, with the shared line below.
  if (classifyAdError(err).errorClass === AD_ERROR_CLASS_CONFIG) raiseAdConfigMalformed(key, err)
  console.error(`[slack] isSessionAlive: status error for persona=${key}: ${describeThrownValue(err)} — read as unknown, not dead`)
  return LIVENESS_READING_UNKNOWN
}

/** The `binaryPath` an `ErrSystemInstallDisappeared` carries, when it is a string. Never throws. */
function binaryPathOf(err: unknown): string | undefined {
  try {
    const path = (err as { readonly binaryPath?: unknown }).binaryPath
    return typeof path === 'string' ? path : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// _buildStatRouteImpl
// ---------------------------------------------------------------------------

/**
 * _buildStatRouteImpl — test-only factory for the health-check tick's
 * statRoute dependency. Production code wires this via main()'s
 * initHealthCheck call with no deps; tests inject `stat` / `setTimeout` /
 * `clearTimeout` to exercise the 5-second timeout budget and the
 * fsPromises.stat error swallowing against the REAL factory (not a replica).
 *
 * @internal
 */
export function _buildStatRouteImpl(deps?: {
  stat?: (path: string) => Promise<{ isDirectory(): boolean }>
  setTimeout?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeout?: (handle: ReturnType<typeof setTimeout> | undefined) => void
}): (cwd: string) => Promise<boolean> {
  const stat = deps?.stat ?? ((p: string) => fsPromises.stat(p) as Promise<{ isDirectory(): boolean }>)
  const setT = deps?.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearT = deps?.clearTimeout ?? ((h: ReturnType<typeof setTimeout> | undefined) => clearTimeout(h))
  const STAT_TIMEOUT_MS = 5_000
  return async (cwd: string) => {
    const statPromise = (async () => {
      try {
        const st = await stat(cwd)
        return st.isDirectory()
      } catch (err) {
        console.error(`[slack] health-check: statRoute(${cwd}) failed: ${describeThrownValue(err)}`)
        return false
      }
    })()
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    const timeoutPromise = new Promise<boolean>((resolve) => {
      timeoutHandle = setT(() => {
        console.error(`[slack] health-check: statRoute(${cwd}) timed out after ${STAT_TIMEOUT_MS}ms — treating as unreachable`)
        resolve(false)
      }, STAT_TIMEOUT_MS)
    })
    try {
      return await Promise.race([statPromise, timeoutPromise])
    } finally {
      clearT(timeoutHandle)
    }
  }
}

// ---------------------------------------------------------------------------
// _buildKillSessionAdapter
// ---------------------------------------------------------------------------

/** The restart kill adapter's line prefix, its latch-time `status` read's included. */
const KILL_SESSION_ADAPTER_SITE = 'killSession (restart adapter)'

export function killSessionConfigDirHeldLine(key: string, settingKey: string): string {
  return `[slack] ${KILL_SESSION_ADAPTER_SITE}: persona=${key} ${settingKey} cannot be resolved to a real path — not killing; its row is kept`
}

/**
 * Legacy checked-kill adapter retained for compatibility with direct callers.
 * Restart work no longer calls it: installation failure is unknown and
 * supplies no agent observation that can authorize recovery.
 *
 * Guards refuse a kill while a launch is in flight or the persona's config
 * directory cannot be resolved. Otherwise `retryPersonaKill` decides the
 * checked-kill outcome, which is logged and handled by class: CONFLICT and
 * UNUSABLE NAME latch the persona, retryable failures arm its retry timer,
 * and the retry's kill-failure alert decision is raised. `lastRead` supplies
 * the latch's row state; absent a state, latching reads status once.
 * This factory does not launch or count a launch outcome.
 *
 * @param getPersona The applied persona; without it the directory is not checked.
 * @param clock The wait between the kill's tries; the production clock by default.
 * @internal
 */
export function _buildKillSessionAdapter(
  getPersona?: (key: string) => Persona | undefined,
  clock: KillRetryWait = KILL_RETRY_SYSTEM_CLOCK,
): (key: string, lastRead: DeadLivenessReading) => Promise<KillSessionResult> {
  // `key` is the persona key; `lastRead` is the caller's `dead` reading.
  return async (key: string, lastRead: DeadLivenessReading) => {
    if (isLaunchInFlight(key)) {
      console.error(`[slack] killSession (restart adapter): launch already in flight for persona=${key} — not killing`)
      return KILL_SESSION_NOT_KILLED_GUARD
    }
    const persona = getPersona?.(key)
    if (getPersona && (!persona || !isSupportedPersona(persona))) return KILL_SESSION_NOT_KILLED_GUARD
    if (persona !== undefined && holdLaunchIfConfigDirUnresolvable(persona)) {
      console.error(
        killSessionConfigDirHeldLine(key, agentProfileFor(persona.agent).agentFolder.settingKey),
      )
      return KILL_SESSION_NOT_KILLED_GUARD
    }
    // The restart path kills only after a `dead` reading, so this
    // kill is not of a row read live: not tmux-touching, and one try of the
    // bounded retry. It runs inside the restart work's
    // recovery attempt.
    const retried = await retryPersonaKill(key, {
      rowReadLive: false,
      lastRead: KILL_RETRY_SEED_NOT_LIVE_VALUE,
      site: KILL_SESSION_ADAPTER_SITE,
      ref: `persona=${key}`,
      clock,
    })
    if (getPersona && !getPersona(key)) return KILL_SESSION_NOT_KILLED_GUARD
    const { outcome } = retried
    console.error(`[slack] killSession (restart adapter): kill for persona=${key}: ${describeKillOutcome(outcome)}`)
    // a stop the re-check decided is answered as it is, and
    // nothing more is done here. so is a stop of the
    // tries (the persona latched, or is no longer up, or shutdown).
    if (!killOutcomeStopsServer(outcome) && !killRetryStopped(retried)) {
      await latchOnRestartKillOutcome(key, outcome, KILL_SESSION_ADAPTER_SITE, lastRead)
    }
    // the retry's kill-failure alert decision, after
    // the outcome's own handling and before the launch that a success lets
    // run; a keep-going stop that is not a latch posts nothing.
    raisePersonaKillFailureAlert(key, retried, KILL_SESSION_ADAPTER_SITE, `persona=${key}`)
    return outcome
  }
}

// ---------------------------------------------------------------------------
// _buildReconnectSessionAdapter
// ---------------------------------------------------------------------------


export function _buildReconnectSessionAdapter(
  getPersona?: (key: string) => Persona | undefined,
  isLatched?: (key: string) => boolean,
  appliedPersona: (key: string) => Persona | undefined = getAppliedPersona,
  options: { noNotice?: boolean; retryStoreBusy?: boolean } = {},
):(key: string) => Promise<'success' | ReconnectEscalateDead | 'transient' | 'pending' | 'profile-skipped'> {
  // `key` is the persona key.
  const run = async (key: string, deferMcpReconnect: () => void, ownership: McpReconnectOwnership): Promise<'success' | ReconnectEscalateDead | 'transient' | 'pending' | 'retry-disabled' | 'profile-skipped' | 'confirmation-cancelled'> => {
    const life = ownership.life
    const ownsReconnect = () => ownsMcpReconnect(getDeliveryLifecycle(), key, ownership)
    if (!ownRowRetryReadGoes(key)) return 'confirmation-cancelled'
    if (!ownsReconnect()) return 'transient'
    if (stopExpiredCoveredReconnect(key)) return 'retry-disabled'
    prepareSubmissionInput(key)
    const upgrade = await inspectPersonaUpgrade(key, getPersona?.(key) ?? appliedPersona(key), false, options)
    if (!ownRowRetryReadGoes(key)) return 'confirmation-cancelled'
    if (!ownsReconnect()) return 'transient'
    if (upgrade !== 'current') {
      // The inspection's refusal/replacement retains its own outcome and retry
      // owner; only a supported MCP recovery may retain this timer as well.
      deferMcpReconnect()
      return 'transient'
    }
    if (getSessionByPersona(key)?.connected === true && !life?.reconnectInput(key) && !life?.inputHeld(key) && !life?.coveredReconnect(key) && !life?.coveredReconnectRun(key)) { life?.clearDeferred(key); return 'success' }
    if (life?.owner(key) !== undefined && life.owner(key) !== 'free') { deferMcpReconnect(); return 'transient' }
    if (life && !await life.recoverBeforeReconnect(key)) { deferMcpReconnect(); return 'transient' }
    if (!ownRowRetryReadGoes(key)) return 'confirmation-cancelled'
    if (!ownsReconnect()) return 'transient'
    let state: string
    // a `pending` row's raw launch start, for `deferPendingRow`.
    let launchStartedAt: string | undefined
    const at = ownRowObservationAt(key, RECONNECT_STATUS_SITE)
    try {
      at.readOwnership!.check()
      const instance_id = personaInstanceId(key)
      let readClient: ReturnType<typeof getClient> | undefined
      const read = () => withOutageDetection(key, undefined, 'status', (client) => {
        readClient = client
        return client.status({ instance_id })
      }, { ...(readClient ? { client: readClient } : {}), isShuttingDown: () => !at.readOwnership!.current() })
      const readSettleEvidence = () => withOutageDetection(key, undefined, 'get', client => client.get({ instance_id }), {
        client: readClient, isShuttingDown: () => !at.readOwnership!.current(),
      })
      const st = await qualifyPersonaOwnRowRead(key, await read(), read, at, readSettleEvidence)
      at.readOwnership!.check()
      // the own-row rules over this answer; a read that
      // latched the persona types nothing. the same step ends
      // an old-life hold on cscb_<key> when the row reads `ended` or
      // `missing`; a live reading, `pending` included, keeps it.
      if (applyOwnRowStatusStep(key, { result: st }, at)) return reconnectLatchedByRead()
      state = st.state
      launchStartedAt = pendingLaunchStartOf(st)
    } catch (err) {
      if (!at.readOwnership!.current()) return 'transient'
      if (err instanceof DeliveryBudgetWait || err instanceof OwnRowSettleCancelled) throw err
      // an UNUSABLE NAME answer latches the persona
      // (the own-row `status` step); nothing is typed. the
      // same step ends an old-life hold on cscb_<key> on `ErrSpawnNotFound`
      // (no row); any other error keeps it.
      if (applyOwnRowStatusStep(key, { thrown: err }, at)) return reconnectLatchedByRead()
      // nothing is known about the session, so nothing is typed.
      console.error(reconnectStatusCheckFailedLine(key, describeAdFailureForLog(err)))
      return 'transient'
    }
    // the state read is awaited, and the persona may have
    // latched elsewhere meanwhile; a latched persona gets no pane read, sweep
    // or notice, and nothing typed.
    if (!ownsReconnect()) return 'transient'
    const latchedNow = (): boolean => reconnectLatchedAt(key, isLatched)
    if (latchedNow()) return 'transient'
    // a retired key's old life, and a held own row,
    // are never typed into; the live-row sequence replaces it and the adapter
    // reports 'transient'.
    const oldLife = ownRowOldLifeOf(key, state)
    if (oldLife !== undefined) return replaceOwnRowOldLife(key, state, oldLife)
    if (!PROMPT_ROW_STATES.has(state)) endPromptRowDeferral(key)
    if (state === 'working' && isLaunchInFlight(key)) return 'transient'
    if (state === 'pending') {
      // A deliberate deviation from the contract ("at each retry"): no
      // pending-row rule run here. This branch is reached only in a race,
      // since the probe had just read the row live and not `pending`, and
      // its 'pending' answer cannot carry a gone answer. The cost is the
      // rule running at the next retry, whose first probe reads the row.
      await deferPendingRow(key, launchStartedAt, appliedPersona, { mayRunRule: false, retryStoreBusy: options.retryStoreBusy === true })
      return 'pending'
    }
    if (!AGENT_DIRECTOR_DEAD_STATES.has(state)) {
      const profile = runningAgentProfileOf(key)
      if (!profile || profile.recoversOwnMcpSession) return 'profile-skipped'
    }
    if (PROMPT_ROW_STATES.has(state)) return promptRowReconnectVerdict(key, state, latchedNow, options.noNotice, ownership)
    // Widened return type (single counting site): surface the
    // ReconnectOutcome to restart.ts so it can call recordSuccess on the
    // success path. Map the ReconnectOutcome onto the restart union —
    // 'ok' is the only success signal restart.ts acts on; 'dead-session'
    // and 'transient' are non-success (no recordSuccess, no recordFailure).
    // 'dead-session' maps to an escalate-dead answer (-amended),
    // carrying the verdict swept with: restart.ts does not
    // re-enter scheduleRestart on it. For the escalate-dead case
    // CSCB recovers ITSELF: we fire the internal
    // sweep wrapper here, which may reconcile the frozen `working` row to
    // `missing`, and restart.ts probes liveness again in the same restart run
    // a re-probe that reads `dead` relaunches at once, with no kill.
    // A row read voids GONE-based evidence for an older life.
    // Installation failure reads unknown. `pending` or
    // `unknown` leaves the relaunch undone
    // (`unknown` arms the retry timer). The sweep may leave the row live (in
    // `unverified_ids`, or, when `pending`, not judged at all
    //), and the row may then stay live for further ticks: nothing
    // promises that the re-probe or the next tick reads it dead. Each later
    // escalate-dead tick sweeps again, with no step beyond the sweep, and
    // restart.ts's slow-recovery observer posts the slow-recovery notice once
    // after 3 such ticks whose re-probe still reads the row live. After a run the sweep
    // makes, each configured persona's own row left in `unverified_ids` is
    // read with one `get`, and only a `provenance_conflict` note there
    // latches; restart.ts asks the latch right after this
    // verdict, before its re-probe, so a persona latched that way gets no
    // further agent-director call, and again right before its
    // kill. The external
    // ~/startup/find-missing-loop.sh is belt-and-braces only (it may also
    // reconcile the row, but recovery no longer silently depends on it —
    // removing it is a separate operator decision). Not counting here keeps
    // failures attributed to the launchSession site, which owns the single
    // counting site.
    //
    // the reads above are awaited, and a launch outside the
    // restart serializer (e.g. the start pass's) may have latched the persona
    // meanwhile. Ask the latch right before typing: a latched persona (or a
    // query that throws: fail safe) gets nothing typed, 'transient'.
    if (latchedNow()) return 'transient'
    // the pane reads above are awaited, and the key
    // may have been recorded meanwhile (an apply's step 1), or its own row
    // held: the store and the hold set are asked again right before typing,
    // so an old life is never typed into.
    const oldLifeNow = ownRowOldLifeOf(key, state)
    if (oldLifeNow !== undefined) return replaceOwnRowOldLife(key, state, oldLifeNow)
    // the reconnect's last read is this adapter's
    // `status` read; the fresh waiting row still decides before keys.
    if (!ownsReconnect()) return 'transient'
    const result = await reconnectMcpWithCause(key, latchRowStateRead(state), undefined, { ownership, retryStoreBusy: options.retryStoreBusy })
    if (result.outcome === 'profile-skipped') return 'profile-skipped'
    if (!ownRowRetryReadGoes(key)) return 'confirmation-cancelled'
    if (result.outcome === 'ok') return 'success'
    if (result.outcome === 'connection-unconfirmed') return result.cancelled ? 'confirmation-cancelled' : 'transient'
    if (result.outcome === 'transient' && result.retryDisabled) return 'retry-disabled'
    if (result.outcome === 'dead-session') {
      // trigger the internal memoized findMissing sweep before
      // returning the verdict. The escalate-dead return value is unchanged
      // regardless of sweep outcome (the wrapper never throws).
      // the verdict says what agent-director answered, so the line
      // claims no dead tmux session for a refused keystroke or an
      // absent row.
      //
      // Memo-TTL vs. tick-cadence: reconcileMissingSweep's 10s memo window is
      // harmless at the ~120s health-check tick cadence — a later
      // escalate-dead tick's sweep runs again well past the window, though a
      // row agent-director leaves live may stay live for
      // further ticks whatever the sweep's age; each such tick sweeps again
      // and nothing more. And the fleet-wide
      // post-reboot case (/tmp wiped, ALL personas dead-tmux at once)
      // is served correctly by the single in-flight-shared sweep: one
      // findMissing reconciles the whole store for every escalating persona.
      // a refused sweep stops the restart run: 'transient',
      // so no re-probe, kill or relaunch follows.
      const verdict = escalateDeadVerdictOfCause(result.deadCause)
      const sweep = await sweepDeadTmuxChannelWithCause(key, verdict)
      if (!ownRowRetryReadGoes(key)) return 'confirmation-cancelled'
      if (sweep.refused) return 'transient'
      // the answer carries the verdict swept with;
      // only `dead-session` (`tmux-gone`) is dead evidence. A refusal as not
      // interactive or an absent row never by itself leads to a kill:
      // restart.ts relaunches after a `dead` re-probe with no kill.
      return escalateDeadWith(verdict)
    }
    // A held or transient input never sweeps, restarts or counts a failure.
    return 'transient'
  }
  return async key => {
    if (!ownRowRetryReadGoes(key)) return 'transient'
    const life = getDeliveryLifecycle(), request = life?.coveredReconnect(key), runBefore = life?.coveredReconnectRun(key)
    const ownership = { life, request, run: runBefore }
    // Every deferral, including those after run's awaits, belongs to these
    // original captures. A newer lifecycle or continuation keeps its deadline.
    const deferMcpReconnect = (): void => {
      if (life !== getDeliveryLifecycle()) return
      if (mayScheduleMcpReconnect(life, key, request, runBefore) && !isLiveRowSequenceRunning(key)) life?.defer(key)
    }
    if (mayScheduleMcpReconnect(life, key, request, runBefore) && life?.deferred(key)) life.defer(key)
    const result = await run(key, deferMcpReconnect, ownership)
    if (!ownRowRetryReadGoes(key) || result === 'confirmation-cancelled') return 'transient'
    if (!ownsMcpReconnect(getDeliveryLifecycle(), key, ownership)) return result === 'retry-disabled' ? 'transient' : result
    if (result === 'profile-skipped') { retireProfileSkippedReconnect(life, key, request, runBefore); return result }
    if (result === 'retry-disabled') { if (!life?.coveredReconnect(key) && !life?.coveredReconnectRun(key)) life?.clearDeferred(key); return 'transient' }
    if (result === 'transient' || result === 'pending') {
      if (result === 'pending') {
        if (!isLiveRowSequenceRunning(key) && !life?.deferred(key)) life?.defer(key)
      } else if (mayScheduleMcpReconnect(life, key, request, runBefore)) {
        if (!life?.deferred(key)) deferMcpReconnect()
      } else retireProfileSkippedReconnect(life, key, request, runBefore)
    } else if (!life?.coveredReconnect(key) && !life?.coveredReconnectRun(key)) life?.clearDeferred(key)
    return result
  }
}

/** Who reads, in the own-row `status` step's lines for the reconnect adapter's state read. */
export const RECONNECT_STATUS_SITE = { site: 'reconnectSession', what: 'status check' } as const

/** `ownRowOldLifeOf`: the key is recorded as retired with no "new life has begun" mark. */
const OWN_ROW_OLD_LIFE_RETIRED = 'retired'
/** `ownRowOldLifeOf`: the key's own row is held for an old life while the key is not recorded. */
const OWN_ROW_OLD_LIFE_HELD = 'held'

/** Why the reconnect adapter reads persona `key`'s own live row as an old life. */
type OwnRowOldLife = typeof OWN_ROW_OLD_LIFE_RETIRED | typeof OWN_ROW_OLD_LIFE_HELD

/**
 * Whether persona `key`'s own row, read `state` by the reconnect adapter's
 * `status` read, is an old life, and why. Only a row that reads live other
 * than `pending` (`waiting`, `working`, a prompt state, or a state CSCB does
 * not know) can be one; a `pending` row keeps the `pending` deferral, and an
 * `ended` or `missing` row the adapter's own handling. Then:
 * - `retired`: the installed retired-key store has the key
 *     recorded with no "new life has begun" mark (`retiredKeyReadingOf`, the
 *     in-memory mark of a failed write counting as set). With the mark set
 *     the live row is the new life, reconnected as any other;
 * - `held`: the key is not recorded, and its own row
 *     `cscb_<key>` is held for an old life (`isOwnRowOldLifeHeld`): a row the
 *     start sweep swept for its `cwd` whose kill did not succeed.
 * Undefined otherwise: the row is reconnected as before. Never throws.
 */
function ownRowOldLifeOf(key: string, state: string): OwnRowOldLife | undefined {
  if (state === AGENT_DIRECTOR_PENDING_STATE || AGENT_DIRECTOR_DEAD_STATES.has(state)) return undefined
  const retired = retiredKeyReadingOf(key)
  if (retired.recorded) return retired.marked ? undefined : OWN_ROW_OLD_LIFE_RETIRED
  return isOwnRowOldLifeHeld(key) ? OWN_ROW_OLD_LIFE_HELD : undefined
}

/**
 * The reconnect adapter's answer for persona `key`'s own row read `state`
 * that is an old life (`ownRowOldLifeOf`): no
 * `/mcp reconnect` is typed into it and no pane is read. One path serves a
 * retired key's old life and a held own row of a key that is not recorded:
 * the `working`-row evidence and the runs of deferrals on the row are ended
 * (they were the old life's), one live-row sequence is started through the
 * session manager's start entry (`startLiveRowSequence`: seeded with
 * `state`, entry at step 1, the conversation not kept, the retired-key flag
 * set only for a retired key, ending in a launch, alert context
 * `recovery`), so its step 6 is the reuse spawn that begins the new life,
 * and one line names the start's answer:
 *
 * [slack] reconnectSession: persona=<key> is <state> and its key is retired with no new life begun — not typing /mcp reconnect into its old life; the live-row sequence replaces it (start answered <answer>); deferring
 * [slack] reconnectSession: persona=<key> is <state> and its own row is held for an old life — not typing /mcp reconnect into it; the live-row sequence replaces it (start answered <answer>); deferring
 *
 * While the old-life wait runs on the row the start answers `already-running`
 * and the start entry arms the persona's retry timer with the
 * held-for-an-old-life cause, so no sequence starts beside
 * the wait. The answer is 'transient', which restart.ts neither counts nor
 * escalates (`RESTART_OUTCOME_RECONNECT_DEFERRED`), whatever the start
 * answered; the running sequence then holds every other launch path for the
 * persona. Never throws.
 */
function replaceOwnRowOldLife(key: string, state: string, why: OwnRowOldLife): 'transient' {
  endPromptRowDeferral(key)
  const startAnswer = startLiveRowSequence({
    key,
    ref: `persona=${key}`,
    instanceId: personaInstanceId(key),
    lastReadState: state,
    entryStep: LIVE_ROW_SEQUENCE_ENTRY_KILL,
    keepsConversation: false,
    retiredKey: why === OWN_ROW_OLD_LIFE_RETIRED,
    launches: true,
    alertContext: KILL_FAILURE_CONTEXT_RECOVERY,
  })
  console.error(
    why === OWN_ROW_OLD_LIFE_RETIRED
      ? reconnectRetiredOldLifeLine(key, state, startAnswer)
      : reconnectHeldOwnRowLine(key, state, startAnswer),
  )
  return 'transient'
}

/**
 * The reconnect adapter's line for a `status` read that failed: nothing is typed and the persona is deferred to a later tick;
 * `failure` is the thrown value as `describeAdFailureForLog` renders it
 * (redacted; an agent-director error as its reported name and message). Pure.
 *
 * [slack] reconnectSession: persona=<key> status check failed: <failure> — not typing /mcp reconnect blind; deferring to a later tick
 */
export function reconnectStatusCheckFailedLine(key: string, failure: string): string {
  return `[slack] reconnectSession: persona=${key} status check failed: ${failure} — not typing /mcp reconnect blind; deferring to a later tick`
}

/**
 * The reconnect adapter's line for a retired key's old life (
 * `replaceOwnRowOldLife`): its key is recorded as retired with no "new life
 * has begun" mark, so nothing is typed and the live-row sequence replaces it:
 *
 * [slack] reconnectSession: persona=<key> is <state> and its key is retired with no new life begun — not typing /mcp reconnect into its old life; the live-row sequence replaces it (start answered <answer>); deferring
 *
 * Pure.
 */
export function reconnectRetiredOldLifeLine(key: string, state: string, startAnswer: string): string {
  return `[slack] reconnectSession: persona=${key} is ${state} and its key is retired with no new life begun — not typing /mcp reconnect into its old life; the live-row sequence replaces it (start answered ${startAnswer}); deferring`
}

/**
 * The reconnect adapter's line for a held own row of a key that is not
 * recorded (`replaceOwnRowOldLife`):
 *
 * [slack] reconnectSession: persona=<key> is <state> and its own row is held for an old life — not typing /mcp reconnect into it; the live-row sequence replaces it (start answered <answer>); deferring
 *
 * Pure.
 */
export function reconnectHeldOwnRowLine(key: string, state: string, startAnswer: string): string {
  return `[slack] reconnectSession: persona=${key} is ${state} and its own row is held for an old life — not typing /mcp reconnect into it; the live-row sequence replaces it (start answered ${startAnswer}); deferring`
}

/**
 * The reconnect adapter's answer for a state read that latched the persona
 * nothing is typed (the step logged
 * the one line), and the
 * adapter answers 'transient', which restart.ts neither counts nor escalates
 * to a kill.
 */
function reconnectLatchedByRead(): 'transient' {
  return 'transient'
}

/**
 * The reconnect adapter's escalate-dead answer: it carries
 * `source`, the verdict the adapter swept with (`escalateRowWithNoPane`, the
 * reconnect's `dead-session`), or, for the prompt row's 10-minute sweep, the
 * cause its re-read gave (`row-read-finished`), with whether it is dead
 * evidence (`carriedDeadEvidenceOf`). restart.ts kills before its relaunch
 * only for dead evidence and carries the verdict into the relaunch.
 */
function escalateDeadWith(source: DeadEvidenceSource): ReconnectEscalateDead {
  return { outcome: 'escalate-dead', deadEvidence: carriedDeadEvidenceOf(source) }
}

/**
 * The reconnect adapter's latched gate, asked after its
 * state read, after the `read-pane` of a `working`, `waiting` or prompt row,
 * right before each not-connected notice of the `working`, `waiting` and
 * prompt-row checks, and right before `/mcp reconnect` is typed
 * (see `_buildReconnectSessionAdapter`): true, after logging one line naming
 * the persona,
 * when `isLatched` answers exactly `true` for persona `key` or throws (fail
 * safe: the line names what it threw); false when it answers anything else or
 * is absent, and false for a call that carries the latch re-check's permit
 * (`holdsLatchRecheckPermit`: the re-check's own run of the restart path's
 * decision, until its first refusal). Never throws.
 */
function reconnectLatchedAt(key: string, isLatched: ((key: string) => boolean) | undefined): boolean {
  if (isLatched === undefined) return false
  // the latch re-check's own run of the restart
  // path's decision passes this gate while its permit holds.
  if (holdsLatchRecheckPermit(key)) return false
  let queryFailure: string | undefined
  try {
    if (isLatched(key) !== true) return false
  } catch (err) {
    queryFailure = describeThrownValue(err)
  }
  console.error(reconnectLatchedGateLine(key, queryFailure))
  return true
}

/**
 * The reconnect adapter's latched gate line (
 * `reconnectLatchedAt`): nothing is typed. `queryFailure`, when given, is
 * what the latched query threw as `describeThrownValue` renders it
 * (redacted), the persona then taken as latched. Pure.
 *
 * [slack] reconnectSession: persona=<key> is latched[ (the latched query failed: <queryFailure> — taken as latched)] — not typing /mcp reconnect; nothing done
 */
export function reconnectLatchedGateLine(key: string, queryFailure?: string): string {
  const failure = queryFailure === undefined ? '' : ` (the latched query failed: ${queryFailure} — taken as latched)`
  return `[slack] reconnectSession: persona=${key} is latched${failure} — not typing /mcp reconnect; nothing done`
}

/**
 * the reconnect adapter's verdict for a persona whose
 * row reads `ask_user` or `check_permission` (see
 * `_buildReconnectSessionAdapter`)"reconnect
 * verdict" column. Nothing is ever typed into such a row. But a
 * session that dies under a prompt keeps its row in that state
 * (agent-director only refreshes a row at SessionEnd and leaves reaping to
 * its findMissing sweep), so the row alone is no proof anyone is waiting on
 * a prompt. Checked in order:
 *   - a launch for the persona is in flight → 'transient', first and with no
 *     agent-director call and no notice: the launch owns the session;
 *   - otherwise one `read-pane` of the persona's own row through the shared
 *     reader (`readPersonaOwnPane`: `PROBE_PANE_READ_LINES`, the row state
 *     the adapter read as the recorded state), with no tmux call, mapped:
 *     - CONFLICT or UNUSABLE NAME (the reader latched the persona with that
 * row state and logged its line), or a persona
 *       already latched, which the reader does not read → 'transient', with
 *       no deferral noted and no notice (`promptRowLatchedLine`);
 *     - an UNCLASSIFIED carrying the stop mark (`stopping`: the reader's
 * `ErrInvalidFlags` re-check decided that the server stops
 *) → 'transient', nothing more called
 *       (`promptRowPaneReadStoppingLine`);
 *     - latched by the time the read answers (`latchedNow`, the adapter's
 * `reconnectLatchedAt` for the persona) → 'transient',
 *       with no sweep, no deferral noted and no notice;
 *     - a pane → the deferral below: a pane leads at most to the deferral.
 * It may be a single leftover's, so it is no
 *       proof that the worker's own session is there, and nothing is typed
 *       on it. The backstop is the later reconnect's `send-keys`
 *       (`reconnectMcpWithCause`), made only once a later tick reads the row
 *       `waiting`, or shows a `working` row stale: on a live row that is not
 *       `pending` it answers CONFLICT "not this launch's session" when a
 *       leftover holds the persona's session, and then nothing is typed, P
 * latches with its CONFLICT notice posted once, and
 * the refused `send-keys` is never retried;
 *     - GONE (`ErrTmuxCaptureFailed`: agent-director found no pane of the
 *       row's launch) → the run of deferrals on the row ends, the dead-tmux
 *       sweep runs (`escalateRowWithNoPane`, verdict `prompt-row-tmux-gone`)
 *       and the answer is escalate-dead carrying that verdict
 *       (`escalateDeadWith`), with no notice (`promptRowPaneGoneLine`);
 *     - the row absent (`ErrSpawnNotFound`) → the same, carrying the verdict
 *       `row-absent-at-pane-read`: a row read that takes the GONE column
 * without being a GONE (`promptRowAbsentAtPaneReadLine`);
 *     - UNAVAILABLE (timeouts included), CONFIG (the wrapper raised the
 * `ad-config-malformed` outage) or UNCLASSIFIED (
 * the wrapper reported the persona's unclassified-error
 *       episode, or the reader did after an `ErrInvalidFlags` re-check) →
 *       taken as alive, with one line naming the class
 *       (`promptRowTakenAsAliveLine`), then the deferral below: a read that
 * could not run is never proof the session is dead;
 * - ENVIRONMENT (the wrapper raised the `tmux-unavailable` outage
 *) → 'transient', with no deferral noted and no notice
 *       (`promptRowPaneReadEnvironmentLine`).
 * The deferral is one more deferral on the row (`checkPromptRowDeferral`):
 * once the run has lasted `PROMPT_ROW_SWEEP_AFTER_MS`, it sweeps and reads
 * the row again, and a row now `ended` or `missing` answers escalate-dead
 * carrying `row-read-finished`, a row read and not dead evidence;
 * a persona latched once that sweep is done (a post-run `get` of its own row
 * read a `provenance_conflict` note, or the latch
 * answers it latched) gets no row read and is never escalated: the check
 * answers `latched`, and this answers 'transient' with no notice, since the
 * persona is held and its latch's own notice already tells
 * the human. Otherwise the latch is asked once more (`latchedNow`)
 * right before `deferPromptRow`, which defers and raises the
 * `blocked-on-prompt` notice: a persona latched meanwhile (for example by a
 * launch outside the restart serializer during the `read-pane`) gets
 * 'transient' with no notice.
 * Each escalate-dead answer carries its verdict (`escalateDeadWith`
 *): `prompt-row-tmux-gone`, dead evidence; `row-absent-at-pane-read`
 * and the 10-minute sweep's `row-read-finished`, row reads that are not.
 * After it restart.ts re-probes and, when the row reads dead, relaunches the
 * persona in the same run, killing first only for dead evidence; a
 * row the sweep leaves live may stay live for further ticks, each
 * escalate-dead tick sweeping again with no step beyond the sweep and the
 * slow-recovery notice posted once after 3 such ticks. A refused sweep at either step answers
 * 'transient', with no notice: nothing is re-probed, killed or relaunched.
 * Never throws: the reader, the sweep and the deferral check swallow their
 * own failures.
 */
async function promptRowReconnectVerdict(
  key: string,
  state: string,
  latchedNow: () => boolean,
  noNotice = false,
  ownership: McpReconnectOwnership,
): Promise<ReconnectEscalateDead | 'transient' | 'profile-skipped'> {
  const profile = runningAgentProfileOf(key)
  if (!profile || profile.recoversOwnMcpSession) return 'profile-skipped'
  if (isLaunchInFlight(key)) {
    console.error(`[slack] reconnectSession: persona=${key} is ${state} and a launch for it is in flight — deferring to a later tick`)
    return 'transient'
  }
  const read = await readPersonaOwnPane(key, {
    nLines: PROBE_PANE_READ_LINES,
    // The adapter has just read the row in this prompt state.
    lastRead: latchRowStateRead(state),
    site: PROMPT_ROW_PANE_READ_SITE,
  })
  if (!ownRowRetryReadGoes(key)) return 'transient'
  if (!ownsMcpReconnect(getDeliveryLifecycle(), key, ownership) || read.kind === 'skipped') return 'transient'
  if (read.kind === PANE_READ_LATCHED) {
    console.error(promptRowLatchedLine(key, state))
    return 'transient'
  }
  // the reader's version re-check decided that the server
  // stops → nothing more is called for the persona.
  if (read.kind === PANE_READ_UNCLASSIFIED && read.stopping === true) {
    console.error(promptRowPaneReadStoppingLine(key, state, read))
    return 'transient'
  }
  // latched during the read → no sweep, no deferral, no notice.
  if (latchedNow()) return 'transient'
  switch (read.kind) {
    case PANE_READ_PANE:
      return promptRowDeferral(key, state, latchedNow, noNotice, ownership)
    case PANE_READ_GONE:
      endPromptRowDeferral(key)
      console.error(promptRowPaneGoneLine(key, state, read))
      return escalateRowWithNoPane(key, 'prompt-row-tmux-gone', latchedNow)
    case PANE_READ_ABSENT:
      endPromptRowDeferral(key)
      console.error(promptRowAbsentAtPaneReadLine(key, state, read))
      return escalateRowWithNoPane(key, ESCALATE_DEAD_ROW_ABSENT_AT_PANE_READ, latchedNow)
    case PANE_READ_UNAVAILABLE:
    case PANE_READ_CONFIG:
    case PANE_READ_UNCLASSIFIED:
      console.error(promptRowTakenAsAliveLine(key, state, read))
      return promptRowDeferral(key, state, latchedNow, noNotice, ownership)
    case PANE_READ_ENVIRONMENT:
      console.error(promptRowPaneReadEnvironmentLine(key, state, read))
      return 'transient'
  }
}

/** The site label of the prompt-row verdict's read, the head of the shared reader's latch line. */
const PROMPT_ROW_PANE_READ_SITE = 'reconnectSession: prompt row'

/**
 * `promptRowReconnectVerdict`'s deferral, for a pane or a read taken
 * as alive: one more deferral on the row (`checkPromptRowDeferral`), then
 * escalate-dead for a row its 10-minute sweep found `ended` or `missing`,
 * carrying the cause `row-read-finished`, a row read and not dead evidence
 * as the check's line says,
 * 'transient' with no notice for a refused sweep or a persona latched after
 * it, and otherwise, unless `latchedNow` finds the persona latched right
 * before it ('transient', no notice), `deferPromptRow`'s
 * deferral and notice. Never throws.
 */
async function promptRowDeferral(
  key: string,
  state: string,
  latchedNow: () => boolean,
  noNotice = false,
  ownership: McpReconnectOwnership,
): Promise<ReconnectEscalateDead | 'transient' | 'profile-skipped'> {
  const profile = runningAgentProfileOf(key)
  if (!profile || profile.recoversOwnMcpSession) return 'profile-skipped'
  const deferral = await checkPromptRowDeferral(key, state)
  if (!ownRowRetryReadGoes(key)) return 'transient'
  if (!ownsMcpReconnect(getDeliveryLifecycle(), key, ownership)) return 'transient'
  if (deferral === 'escalate') return escalateDeadWith(DEAD_SESSION_CAUSE_ROW_READ_FINISHED)
  if (deferral === 'refused') return 'transient'
  // latched after the sweep (its line is logged there): no notice.
  if (deferral === 'latched') return 'transient'
  // latched elsewhere while the read or the deferral check was
  // awaited (the gate logs its line): no notice.
  if (latchedNow()) return 'transient'
  const currentProfile = runningAgentProfileOf(key)
  if (!currentProfile || currentProfile.recoversOwnMcpSession) return 'profile-skipped'
  // a failed read preserves prompt-row liveness retries,
  ownership.life?.defer(key)
  return deferPromptRow(key, state, noNotice)
}

/**
 * `promptRowReconnectVerdict`'s line when persona `key`'s row reads `state`
 * (`ask_user` or `check_permission`) and the row's `read-pane` answered GONE
 * `read` is that failure. Exported for tests.
 *
 * @internal
 */
export function promptRowPaneGoneLine(key: string, state: string, read: PaneReadFailure): string {
  return `[slack] reconnectSession: persona=${key} is ${state} but agent-director's read-pane found no pane of its launch: ${read.description} — not deferring; ${ESCALATE_DEAD_REPROBE_DECIDES} (${paneReadClassNote(read)})`
}

/**
 * `promptRowReconnectVerdict`'s line when persona `key`'s row reads `state`
 * but was absent (`ErrSpawnNotFound`) at its `read-pane`;
 * `read` is that failure. Exported for tests.
 *
 * @internal
 */
export function promptRowAbsentAtPaneReadLine(key: string, state: string, read: PaneReadFailure): string {
  return `[slack] reconnectSession: persona=${key} is ${state} but its agent-director row was absent at the pane read: ${read.description} — not deferring; ${ESCALATE_DEAD_REPROBE_DECIDES} (${paneReadClassNote(read)})`
}

/**
 * `promptRowReconnectVerdict`'s line when persona `key`'s row reads `state`
 * and its `read-pane` answered UNAVAILABLE, CONFIG or UNCLASSIFIED, taken as
 * alive; `read` is that failure.
 * Exported for tests.
 *
 * @internal
 */
export function promptRowTakenAsAliveLine(key: string, state: string, read: PaneReadFailure): string {
  return `[slack] reconnectSession: persona=${key} is ${state} and reading its pane failed: ${read.description} — taken as alive (no proof the session is gone); deferring as for a pane (${paneReadClassNote(read)})`
}

/**
 * `promptRowReconnectVerdict`'s line when persona `key`'s row reads `state`
 * and its `read-pane` answered ENVIRONMENT: the
 * wrapper raised the `tmux-unavailable` outage; no deferral is noted and no
 * notice raised. `read` is that failure. Exported for tests.
 *
 * @internal
 */
export function promptRowPaneReadEnvironmentLine(key: string, state: string, read: PaneReadFailure): string {
  return `[slack] reconnectSession: persona=${key} is ${state} and reading its pane failed: ${read.description} — tmux is not available; deferring to a later tick, no deferral noted and no notice (${paneReadClassNote(read)})`
}

/**
 * `promptRowReconnectVerdict`'s line when persona `key`'s row reads `state`
 * and its `read-pane` carried the stop mark of a version re-check that
 * decided that the server stops; `read` is that
 * failure. Exported for tests.
 *
 * @internal
 */
export function promptRowPaneReadStoppingLine(key: string, state: string, read: PaneReadFailure): string {
  return `[slack] reconnectSession: persona=${key} is ${state} and reading its pane failed: ${read.description} — the agent-director version re-check decided that the server stops; nothing more is called for it (${paneReadClassNote(read)})`
}

/**
 * `promptRowReconnectVerdict`'s line when persona `key`'s row reads `state`
 * and the shared reader answered latched: its CONFLICT or UNUSABLE NAME
 * answer latched the persona (the reader logged that line), or the persona
 * was already latched and was not read.
 * Exported for tests.
 *
 * @internal
 */
export function promptRowLatchedLine(key: string, state: string): string {
  return `[slack] reconnectSession: persona=${key} is ${state} and is latched — deferring; no deferral noted, no notice, nothing typed`
}


function deferPromptRow(key: string, state: string, noNotice = false): 'transient' {
  console.error(
    `[slack] reconnectSession: persona=${key} is ${state} — its session waits on a prompt or dialog; not typing /mcp reconnect into it, deferring to a later tick`,
  )
  if (!noNotice) notifyPersonaNotConnected(key, { reason: 'blocked-on-prompt', autoRestartDisabled: false })
  return 'transient'
}

/**
 * A launch start as `deferPendingRow` logs it: timestamp characters only
 * (digits, `T`, `Z`, `:`, `.`, `+`, `-`), at most 40 of them. agent-director
 * supplies the value, so one that fails this (a line break that could fake a
 * `[slack]` line, or any other text) is left out of the line rather than
 * echoed. Exported for tests.
 *
 * @internal
 */
export const LAUNCH_START_LOG_RE = /^[0-9TZ:.+-]{1,40}$/

/**
 * `deferPendingRow`'s first line for persona `key`,
 * naming the launch start `launchStartedAt` only when it passes
 * `LAUNCH_START_LOG_RE` (anything else is left out):
 *
 * [slack] Deferring persona=<key>: its row reads pending[ (launch started <ts>)] — its session has not started (SessionStart has not fired) and agent-director refuses send-keys until it does; no reconnect typed, nothing counted; the restart path defers the pending row to the pending-row step, whose own lines say what follows
 *
 * It says only what the deferral itself does: the pending-row step decides
 * whether the row is armed, left undecided or sent through the live-row
 * sequence, and logs that. Pure. Exported for tests.
 *
 * @internal
 */
export function deferringPendingRowLine(key: string, launchStartedAt?: string): string {
  const launch =
    typeof launchStartedAt === 'string' && LAUNCH_START_LOG_RE.test(launchStartedAt)
      ? ` (launch started ${launchStartedAt})`
      : ''
  return `[slack] Deferring persona=${key}: its row reads pending${launch} — its session has not started (SessionStart has not fired) and agent-director refuses send-keys until it does; no reconnect typed, nothing counted; the restart path defers the pending row to the pending-row step, whose own lines say what follows`
}


export async function deferPendingRow(
  key: string,
  launchStartedAt?: string,
  appliedPersona: (key: string) => Persona | undefined = getAppliedPersona,
  options: DeferPendingRowOptions = {},
): Promise<DeferPendingRowAnswer> {
  console.error(deferringPendingRowLine(key, launchStartedAt))
  // A key that is not applied is not read again; its restart work stops on its own gates.
  const persona = appliedPersona(key)
  if (persona === undefined) return 'pending'
  // the rule, and a gone answer, only at a retry of P's timer.
  const atRetry = options.mayRunRule !== false && isInsideTimerRetry(key)
  try {
    const step = await readAndStepPendingRow(persona, { retryStoreBusy: options.retryStoreBusy !== false })
    switch (step.kind) {
      case PENDING_ROW_STEP_NOT_PENDING:
        if (atRetry && isFinishedRowState(step.state)) return deferralGone(key, step.state)
        console.error(deferralNotPendingLine(key, step.state))
        break
      case PENDING_ROW_STEP_NO_ROW:
        if (atRetry) return deferralGone(key, LIVENESS_DEAD_ROW_NO_ROW)
        console.error(deferralNoRowLine(key))
        break
      case PENDING_ROW_COVERED: {
        if (!atRetry) break
        const ruled = await runPendingRowRuleAtRetry(persona, step.row)
        if (ruled?.kind === PENDING_ROW_RULE_GONE) return deferralGone(key, ruled.state)
        break
      }
      case PENDING_ROW_STEP_REFUSED:
        console.error(deferralRefusedLine(key, describeAdFailureForLog(step.error)))
        break
      case PENDING_ROW_STEP_LATCHED:
        // The shared read logged the latch; the latch's gates stop later work.
        break
      default:
        // Undecided: armed pending-only (the controller's line); not
        // covered: the sequence started (the step's lines).
        break
    }
  } catch (err) {
    console.error(deferralStepFailedLine(key, describeThrownValue(err)))
  }
  return 'pending'
}

/**
 * `deferPendingRow`'s line when the step's read finds the row no longer
 * `pending`, `state` as read (rendered by
 * `renderLogMessageText`). Pure.
 *
 * [slack] Deferring persona=<key>: its row now reads <state> — nothing more in this run; the next run decides
 */
export function deferralNotPendingLine(key: string, state: string): string {
  return `[slack] Deferring persona=${key}: its row now reads ${renderLogMessageText(state)} — nothing more in this run; the next run decides`
}

/**
 * `deferPendingRow`'s line when the step's read finds no row
 * (`ErrSpawnNotFound`). Pure.
 *
 * [slack] Deferring persona=<key>: its row is gone (ErrSpawnNotFound) — nothing more in this run; the next run decides
 */
export function deferralNoRowLine(key: string): string {
  return `[slack] Deferring persona=${key}: its row is gone (ErrSpawnNotFound) — nothing more in this run; the next run decides`
}

/**
 * `deferPendingRow`'s line when the step's read was refused;
 * `failure` is the refusal as `describeAdFailureForLog` renders it
 * (redacted; an agent-director error as its reported name and message). Pure.
 *
 * [slack] Deferring persona=<key>: its row could not be read again (<failure>) — nothing more in this run; the next run decides
 */
export function deferralRefusedLine(key: string, failure: string): string {
  return `[slack] Deferring persona=${key}: its row could not be read again (${failure}) — nothing more in this run; the next run decides`
}

/**
 * `deferPendingRow`'s line when the pending-row step threw; `failure` is the
 * thrown value as `describeThrownValue` renders it (redacted). Pure.
 *
 *   [slack] Deferring persona=<key>: the pending-row step failed: <failure> — nothing more in this run
 */
export function deferralStepFailedLine(key: string, failure: string): string {
  return `[slack] Deferring persona=${key}: the pending-row step failed: ${failure} — nothing more in this run`
}

/** What `deferPendingRow` is told about its caller. */
export interface DeferPendingRowOptions {
  /** False for a delivery-owned reconnect; ordinary restart deferral opts in. */
  readonly retryStoreBusy?: boolean
  /**
   * False for the reconnect adapter's deferral (`_buildReconnectSessionAdapter`),
   * whose answer the restart path reads as `pending` only: no pending-row
   * rule run and no gone answer there (the next retry's first probe reads
   * the row and runs the rule). Absent or true: the restart work's deferral,
   * at its first probe and its re-probe.
   */
  readonly mayRunRule?: boolean
}

/**
 * What `deferPendingRow` answers: 'pending' (the row is deferred, nothing
 * counted), or, at a retry of the persona's timer only, that the row is gone
 * (its `DeadRowRead`: `ended`, `missing` or `no-row`), for the restart work
 * to go on to its dead branch in the same run.
 */
export type DeferPendingRowAnswer = 'pending' | DeadRowRead

/** True for a finished row state (`ended` or `missing`), which the deferral's gone answer carries; no row is not a state, so not included. Pure. */
function isFinishedRowState(state: string): state is typeof LIVENESS_DEAD_ROW_ENDED | typeof LIVENESS_DEAD_ROW_MISSING {
  return state === LIVENESS_DEAD_ROW_ENDED || state === LIVENESS_DEAD_ROW_MISSING
}

/**
 * The deferral's line when, at a retry of the persona's timer, the row is
 * gone: no longer `pending`, so the restart work
 * goes on to its dead branch in this run, with no kill. Pure. Exported for
 * tests.
 *
 * @internal
 */
export function deferringPendingRowGoneLine(key: string, gone: DeadRowRead): string {
  return `[slack] Deferring persona=${key}: at this retry its row reads ${gone} — no longer pending; the restart run goes on to its relaunch, with no kill for a row read finished`
}

/** The deferral's gone answer for persona `key`, with its line. */
function deferralGone(key: string, gone: DeadRowRead): DeferPendingRowAnswer {
  console.error(deferringPendingRowGoneLine(key, gone))
  return gone
}



/**
 * The reconnect adapter's answer for a `working`, `waiting`, `ask_user` or
 * `check_permission` row whose `read-pane` found no pane of its launch (GONE)
 * or found the row absent: nothing is typed; the
 * persona's working-row evidence is forgotten, the dead-tmux sweep runs once
 * with `verdict` (`sweepDeadTmuxChannelWithCause`, which logs the
 * escalate-dead line) and the answer is escalate-dead carrying that same
 * verdict (`escalateDeadWith`, the GONE verdicts are dead
 * evidence, `row-absent-at-pane-read` is not), or 'transient' when
 * the sweep was refused. A persona `latchedNow` finds
 * latched first gets no sweep: 'transient'. restart.ts then
 * probes liveness again in the same run; the row may still read live
 * then and at further ticks, each escalate-dead tick sweeping again. Never throws.
 */
async function escalateRowWithNoPane(
  key: string,
  verdict: EscalateDeadVerdict,
  latchedNow: () => boolean,
): Promise<ReconnectEscalateDead | 'transient'> {
  if (!ownRowRetryReadGoes(key)) return 'transient'
  if (latchedNow()) return 'transient'
  const sweep = await sweepDeadTmuxChannelWithCause(key, verdict)
  return sweep.refused ? 'transient' : escalateDeadWith(verdict)
}

// ---------------------------------------------------------------------------
// Main
//
// HTTP routing strategy (roots-based session identity):
//
//   POST /mcp              — init request (no Mcp-Session-Id); creates a pending
//                            session and matches it to a persona via roots/list
//   GET/POST/DELETE /mcp   — subsequent requests (Mcp-Session-Id header required)
//   *                      — 404 for all other paths
//
// All Claude Code sessions point to the same URL: http://<host>:<port>/mcp
// Persona assignment happens after the MCP initialized notification when the
// server calls roots/list and matches the CWD, by real path, to the working
// directory of exactly one applied persona.
// ---------------------------------------------------------------------------

export interface InputHoldLoaderDeps {
  getAppliedPersona: (key: string) => Persona | undefined
  inputHolds: AdInputHoldStore
  deliveryQueue: ReplyReminderQueue
  deliveryLifecycle: Pick<DeliveryLifecycle, 'rememberReconnectInput' | 'holdInput'>
  noticeEpisodes: Pick<PersonaEpisodes, 'begin' | 'post'>
}

/** Build the production startup/bring-up loader without reading or changing any hold until called. */
export function createInputHoldLoader({ getAppliedPersona, inputHolds, deliveryQueue, deliveryLifecycle, noticeEpisodes }: InputHoldLoaderDeps): (key: string) => void {
  const loadedInputKeys = new Set<string>()
  const loadInputHold = (key: string): void => {
    if (!getAppliedPersona(key) || loadedInputKeys.has(key)) return
    const loaded = inputHolds.load(key)
    // A crash intent alone restores the pre-hold startup path. Remove it
    // before either writer starts; a failed durable removal remains blocked.
    if (loaded.kind === 'record' && ['text-intent', 'enter-intent'].includes(loaded.record.step)) inputHolds.clear(key, loaded.record.revision)
    clearDeliveredInputHold(deliveryQueue!, inputHolds, key)
    const reading = inputHolds.get(key)
    loadedInputKeys.add(key)
    if (reading.kind === 'record' && reading.record.step === 'text-ready') {
      deliveryLifecycle!.rememberReconnectInput(key, { session: reading.record.binding.sessionId, launchStartedAt: reading.record.binding.launchStartedAt })
    } else if (reading.kind === 'blocked' || (reading.kind === 'record' && reading.record.step === 'uncertain')) {
      deliveryLifecycle!.holdInput(key)
      noticeEpisodes.begin(key, 'ad-input-unconfirmed')
      noticeEpisodes.post(key, 'ad-input-unconfirmed', buildAdInputHoldNotice(getAppliedPersona(key) ?? { key }, inputHolds.path(key)))
    }
  }
  return loadInputHold
}

export async function main(): Promise<void> {
  // Bugs the state directory's default sits outside ~/.claude
  // ($XDG_CONFIG_HOME/claude-slack-channel-bots, ~/.config/claude-slack-channel-bots),
  // where Claude Code does not ask before a write. On an existing host the old
  // defaults' files (~/.claude/channels/slack, ~/.config/cscb) move there,
  // and each old directory becomes a symbolic link to the new one
  // (state-dir-migration.ts says what happens to each entry, and why it is
  // not done by the CLI or postinstall). First of all: before the directory
  // is made, and so before anything reads or writes it (the PID check, the
  // retired keys, the last-applied record, config.json,
  // the logs, the permission trail). With SLACK_STATE_DIR set it does nothing.
  // It never throws; a start it cannot make safe (an old server still running
  // on the old directory, a step that failed) stops here with the reason in
  // startup-errors.log and on stderr, and moves nothing it has not placed.
  // The log goes to the directory the CLI and the daemon's server.log use
  // (resolveCliStateDir, computed by the migration before it moves anything):
  // the directory that holds the configuration, not the legacy directory of
  // the step that stopped (on a 0.14.0 host the configuration is in
  // ~/.claude/channels/slack while the stopping step is ~/.config/cscb, which
  // holds only the crontable and prompts/).
  const stateDirMigration = migrateStateDirAtStart({ log: (line) => console.error(line) })
  if (stateDirMigration.paths !== undefined && stateDirMigrationStopsStart(stateDirMigration.outcome)) {
    recordStartupError(
      STATE_MIGRATE_STARTUP_ERROR_CLASS,
      stateDirStopMessage(stateDirMigration.paths, stateDirMigration.outcome),
      undefined,
      { logDir: stateDirMigration.startupErrorDir },
    )
    process.exit(1)
  }

  // The state and inbox directories, before any file in the state directory
  // is read or written (nothing is created at import).
  mkdirSync(STATE_DIR, { recursive: true })
  mkdirSync(INBOX_DIR, { recursive: true })

  // The CLI's daemon redirected the console to the server log at the path it
  // chose before this move: in the old directory. After a move that is a name
  // in the old directory (a link, per file while the move is pending), and a
  // rotation would rename the link and reopen a file there. Log to the new
  // directory's file from here on (the same file). Where nothing moved, or the
  // old directory is not ours to move (legacy-unusable), the log stays where
  // the CLI reads a startup failure from.
  const migrationKind = stateDirMigration.outcome.kind
  if (migrationKind === 'moved' || migrationKind === 'pending') repointLogging(join(STATE_DIR, 'server.log'))

  // one persona's stray rejection must not take the process
  // down. Installed once, before any persona connects; never at import.
  if (!unhandledRejectionHandlerInstalled) {
    process.on('unhandledRejection', createUnhandledRejectionHandler((line) => console.error(line)))
    unhandledRejectionHandlerInstalled = true
  }

  // agent-director startup gate.
  // Runs before any other CSCB work — imports the library, constructs the
  // Client (whose construction probes the binary's version and applies the
  // client's own minimum), refuses a binary below CSCB's Phase 1 floor
  // before the Client is installed as the singleton, probes
  // the library's API surface, and verifies that the existing
  // ~/.config/agent-director/state.db (if any) is owned by the current user. Any
  // failure records to startup-errors.log and exits non-zero. The gate runs
  // before the configuration is read, so its client has the client's default
  // call timeout; the call-timeout start step below replaces it with the
  // persona client, built with the configured agent_director_call_timeout_ms,
  // before any other agent-director call.
  //
  // once the gate passes, and before the PID check or any
  // Slack connection, the runtime version re-check is installed from the
  // gate's result, in the statement right after the gate. Its first re-check
  // runs one interval later, on its own timer, whatever health_check_interval
  // is (0 included), in dry run too. Its baseline is the version the gate
  // read. After each timed re-check that does not stop, agent-director's
  // timing settings are read again (installAdSettings below,
  // after the start's configuration resolution). A re-check that refuses
  // the binary records one startup-errors entry, then runs shutdown() with
  // a non-zero exit code; shutdown()
  // disposes the re-check before its first await, so no stop reaches a
  // shutdown already running, and a rejected shutdown still exits non-zero.
  // No outside party ends such a stop (the CLI's SIGKILL follows only its own
  // stop), so the stop first arms an unref'd deadline (shutdown-deadline.ts)
  // and sets process.exitCode to its code: a shutdown that hangs with a
  // handle still open is ended by the deadline, and one that hangs with no
  // handle open lets the process run out of work and exit on its own, with
  // that same non-zero code. The signals leave exitCode as
  // it is. The stop can come while main() is still starting up; main()
  // checks shuttingDown after its awaits and starts nothing more once a
  // shutdown has begun.
  const startupGate = await runAgentDirectorStartupGate()
  installAdVersionRecheck({
    resolveSystemBinary,
    baselineVersion: startupGate.adVersion,
    recordStartupError,
    stop: (exitCode) => {
      armShutdownDeadline({ exitCode, exit: process.exit.bind(process), log: (line) => console.error(line) })
      process.exitCode = exitCode
      shutdown('the runtime version re-check refused the agent-director binary (see startup-errors.log)', exitCode)
        .catch(() => process.exit(exitCode))
    },
    log: (line) => console.error(line),
  })

  // Check for an existing server BEFORE any side-effectful startup work —
  // before writePidFile (which would clobber the live server's PID file),
  // and before the template overwrite and the persona Slack connections below
  // (crontable bootstrap now happens later, inside the scheduler started after
  // Bun.serve). A duplicate start must fail fast without mutating shared state.
  checkPidConflict(PID_FILE)

  // Capture one canonical state-directory identity for launches and list filters.
  const serverLabelValue = cscbServerLabelValue(realpathSync(STATE_DIR))
  setCscbServerLabelValue(serverLabelValue)

  // replay and compact every journal before Slack/HTTP admission.
  deliveryQueue = createDeliveryQueue({
    stateDir: STATE_DIR, onEvent: event => deliveryQueueEvents.emit(event),
    canMaintain: threadMemoryWorkAllowed,
    // A journal start() couldn't read, or whose repair rewrite failed, gets the
    // start's steps in the turn that first loads or repairs it, before that
    // turn's own work: the clock passes its holds' arrivals, then its key is
    // recovered as at start. Until start has recovered every key, start's own
    // pass covers it.
    onLoadedAfterStart: key => {
      if (!queueStartRecovered || shuttingDown) return
      for (const hold of deliveryQueue?.unresolvedHolds(key) ?? []) threadMemory?.advancePast(key, hold.arrived_at)
      recoverQueueKeyAtStart(key, true)
    },
    threadJoinSavedCurrent: key => {
      const memory = threadMemory, queue = deliveryQueue, version = queue?.memoryHoldStampsVersion?.(key)
      // Only the held-stamp Set is a snapshot. Saved/held joins, readability,
      // authority and Channel Stamps are read live by each predicate call.
      return () => memory === threadMemory && queue === deliveryQueue && version !== undefined && version === queue?.memoryHoldStampsVersion?.(key)
    },
    threadJoinSaved: key => {
      const memory = threadMemory, isSaved = memory?.threadJoinSavedForPass(key)
      return (channel, fact) => {
        // A covered delivered join can disappear in start compaction before
        // recovery reads items(). Its decision time still advances this clock.
        memory?.advancePast(key, fact.at)
        return isSaved?.(channel, fact.thread_ts, fact.stamp, fact.at) ?? false
      }
    },
  })
  threadMemorySeal = createThreadMemorySeal({
    stateDir: STATE_DIR,
    // Final shutdown sealing still runs after the ordinary work window closes.
    canRun: threadMemoryEligible,
    queueJournalPath: key => join(STATE_DIR, 'queue', `${key}.jsonl`),
    onQueueJournalOpened: key => deliveryQueue?.journalOpened(key),
    appliedKeys: () => personaConfig?.personas.map(persona => persona.key) ?? [],
    threadHybrid: key => (reloadController?.sharedChannels()?.threadView().threadHybridChannels(key).length ?? 0) > 0,
    created: key => reloadController?.sharedChannels()?.threadMemoryCreated(key) ?? false,
    onEvent: event => threadMemorySealEvents.emit(event),
  })
  threadMemory = createThreadMemory({
    stateDir: STATE_DIR, dryRun: isDryRun(), seal: threadMemorySeal,
    acceptanceBacklog: {
      has: key => deliveryQueue?.hasAcceptanceBacklog?.(key) ?? false,
      onCleared: (key, callback) => deliveryQueue?.onAcceptanceBacklogCleared?.(key, callback) ?? (() => {}),
    },
    canRun: threadMemoryWorkAllowed,
    appliedKeys: () => personaConfig?.personas.map(persona => persona.key) ?? [],
    stamp: (key, channel) => reloadController?.sharedChannels()?.channelStamp(key, channel),
    stampFacts: () => reloadController?.sharedChannels()?.stampFacts(),
    authorityReady: () => reloadController?.sharedChannels() !== undefined,
    heldStamps: key => deliveryQueue?.memoryHoldStamps?.(key) ?? deliveryQueue?.unresolvedHolds(key).filter(hold => hold.memoryDependent).map(hold => ({ channel: hold.channel, stamp: hold.stamp })) ?? [],
    unsavedOwnPosts: key => ownPostJoins?.unsavedDeferredPosts(key) ?? 0,
    threadHybridChannels: key => reloadController?.sharedChannels()?.threadView().threadHybridChannels(key) ?? [],
    markerKeys: () => reloadController?.sharedChannels()?.threadMemoryCreatedKeys() ?? [],
    canRemove: key => reloadController?.sharedChannels()?.reviewHeld(key) === false,
    setCreated: key => reloadController?.sharedChannels()?.setThreadMemoryCreated(key) ?? { kind: 'failed' },
    clearCreated: key => reloadController?.sharedChannels()?.clearThreadMemoryCreated(key) ?? { kind: 'failed' },
    onEvent: event => threadMemoryEvents.emit(event),
  })
  const ownPostSources = {
    config: () => personaConfig,
    persona: getAppliedPersona,
    choices: () => channelDeliveryStore,
    membership: (key: string, channel: string, mode: ChannelMode) => channelMembership?.read(key, channel, mode),
  }
  ownPostJoins = createOwnPostJoins({
    memory: threadMemory,
    lookupSlackKey: (key, slackKey) => deliveryQueue?.lookupSlackKey(key, slackKey),
    choice: ownPostChoice(ownPostSources),
    eligibility: ownPostEligibility(ownPostSources),
    now: Date.now,
    operationId: () => crypto.randomUUID(),
    isDryRun,
  })
  if (!isDryRun()) ownPostLookups = createOwnPostLookups({
    owner: ownPostJoins, memory: threadMemory,
    stamp: (key, channel, stamp) => ownPostStampState(threadMemory!, key, channel, stamp),
    connections: {
      metadataCall: (key, connectionId, method, args, signal) => connections!.metadataCall(key, connectionId, method, args, signal),
      currentConnectionId: key => connections?.provenance(key)?.connectionId,
      isUp: key => threadMemoryWorkAllowed(key) && getAppliedPersona(key) !== undefined && isPersonaUp(key),
      identity: key => connections?.identity(key),
    },
    clock: SYSTEM_PERSONA_CONNECTION_CLOCK,
    onEvent: event => dispatchThreadMemoryReport({ source: 'lookup', event }),
  })
  threadMemoryRetries = createThreadMemoryRetries({
    canRun: threadMemoryWorkAllowed,
    clock: SYSTEM_PERSONA_CONNECTION_CLOCK,
    flush: key => threadMemory!.flush(key),
    retryRead: key => threadMemory!.retryRead(key),
    sealFlush: () => threadMemorySeal!.flush(),
    firstRead: async (key, current) => {
      const live = () => current() && !shuttingDown && getAppliedPersona(key) !== undefined
      if (!live()) return
      try { threadMemory?.retryPendingJoins(key) } catch { /* continue to resolution and saving */ }
      if (!live()) return
      try { await memoryHolds?.resolve(key, 'live') } catch { /* saving is independent */ }
      if (!live()) return
      try {
        const result = await threadMemory?.flush(key)
        // A readable journal can still keep joins behind an undecided stamp.
        // Keep the existing save owner until publication lets its retry save.
        if (live() && (result?.kind === 'failed' || (result?.kind === 'kept' && (threadMemory?.outage(key).unsaved ?? 0) > 0))) threadMemoryRetries?.appendFailed(key)
      } catch { if (live()) threadMemoryRetries?.appendFailed(key) }
      if (live()) ownPostLookups?.kick(key)
    },
    onEvent: event => dispatchThreadMemoryReport({ source: 'retry', event }),
  })
  memoryHolds = createMemoryHoldResolver({
    canRun: threadMemoryWorkAllowed,
    queue: deliveryQueue, memory: threadMemory,
    release: (key, item, mode) => personaRouting.releaseHeld(key, item, mode),
    now: Date.now,
    clock: { setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) },
    onEvent: event => memoryHoldEvents.emit(event),
  })
  // Retain the deps so the test-only observer can be bound once config resolves.
  const postHoldDeps: PostHoldResolverDeps = {
    canRun: threadMemoryWorkAllowed,
    queue: deliveryQueue, owner: ownPostJoins,
    release: (key, item, mode) => personaRouting.releaseHeld(key, item, mode),
    onParked: key => resolveMemoryHolds(key),
    clock: HOLD_CLOCK, decisionNow: Date.now,
  }
  postHolds = createPostHoldResolver(postHoldDeps)
  // Events may fire within intake's view read; check only queues a microtask.
  // Include awaiting-thread: it supplies no verdict until its thread is learnt.
  unsubscribePostHolds = ownPostJoins.subscribe(event => postHolds?.check(event.key))
  // Before MCP admission, so every winning react reaches it. A's intake is the
  // one routing's, named only inside the closure.
  reactHandoff = createReactHandoff({
    getAppliedPersonas: () => personaConfig?.personas.filter(isSupportedPersona) ?? [],
    getBotIdentity: identityFor,
    receiveBotToolReaction: (key, input) => personaRouting.receiveBotToolReaction(key, input),
    clock: {
      now: () => Date.now(),
      setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
      clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
    },
    isShuttingDown: () => shuttingDown,
    log: (line) => console.error(line),
  })

  // the retired-key record (retired-keys.json in the
  // state directory) is read once here, after the PID check (so a duplicate
  // start reads nothing) and before the reload controller's start resolution
  // below (which can write config.json.last-applied), the start sweep and
  // every bring-up; in dry run too. A record that exists but cannot be read,
  // parsed or validated records one retired-keys-unreadable startup-errors
  // entry naming the file and the move-aside remedy, and the start stops here,
  // before any port, PID file, Slack connection, sweep, launch or last-applied
  // write: the start never guesses. Otherwise `retiredKeys` is the server's
  // one store: only the server writes the file, through it, and nothing else
  // builds a store.
  const retiredKeysStart = readRetiredKeysAtStart(STATE_DIR, { log: (line) => console.error(line) })
  if (retiredKeysStart.kind === 'refused') process.exit(1)
  const retiredKeys: RetiredKeyStore = retiredKeysStart.store
  // the server's one old-life hold set, in memory only, built
  // beside the store: the reload controller's apply step 1 begins holds in it
  // and the session manager (installed below, before the start sweep) ends
  // them at its reads, begins the start sweep's and marks kill failures. A
  // restart drops every hold; the start sweep rebuilds the ones still needed
  // from its list and the retired-key record.
  const oldLifeHolds: OldLifeHoldSet = createOldLifeHoldSet({ log: (line) => console.error(line) })
  // Startup recovery can retire keys during resolveStart, before the ordinary start pass.
  const handoffOutcomeSink = createHandoffOutcomeSink({ stateDir: STATE_DIR, log: line => console.error(line) })

  // The agent-director store owns session-id state; CSCB keeps no
  // sessions.json registry.

  // every start runs the last-applied record
  // (config.json.last-applied) when there is one, so an edit of config.json
  // that was never applied does not run. Without a record, config.json is
  // validated, recorded and applied. A missing, unreadable, pre-persona or
  // invalid file (with no record), a record that cannot be read or validated,
  // or a record that cannot be written stops the start here with one logged
  // line, before any port, PID file, Slack connection or spawn, and after the
  // PID check, so a duplicate start never writes the record. The start pass
  // is the controller's lifecycle bring-up, run below after the pre-launch
  // steps; the bring-up controller it uses is built further down.
  // The detection tick is armed only by
  // startDetection() after the start bring-up pass below; it reads the held
  // credentials digests and bring-up states from the bring-up controller
  // built further down.
  //
  // The applied config at the start (the record's at a start from the
  // record): the server-wide values that hold until the next start, e.g. the
  // restart delay. Set below, right after the start resolves; never replaced
  // after that. A confirmed apply replaces `personaConfig`'s persona set and
  // its channel_mode switch, and keeps every other server-wide value
  // from here (`configInEffect`); the start
  // bring-up launches over the same rule. The reload controller keeps its own
  // applied configuration, the record's as resolved, without that override.
  // Declared here, before the controller whose onApplied reads it, so that
  // closure never depends on declaration order (no temporal dead zone).
  let appliedConfig!: PersonaConfig
  // A confirmed apply's teardowns (step 2, destructive old halves included),
  // in-place updates (step 3), credentials changes (step 4) and bring-ups
  // (step 5, recoveries and destructive new halves included), composed in
  // persona-lifecycle.ts once the bring-up controller exists (below).
  // Declared here for the same reason as appliedConfig; an apply runs only
  // after the start bring-up pass, long after it is set.
  let personaLifecycleOps!: PersonaLifecycle
  // a confirmed apply's step 1 records the
  // retired keys (removed personas, a rename's old key, destructive modifies'
  // old halves, and an added persona's key held only in memory) in
  // `retiredKeys`, the one store loaded above, before it rewrites the
  // last-applied record. A definite failure restores only retirements,
  // never discarded handoffs. Both writers use durableWriteFileSync.
  const reload = createReloadController({
    paths: reloadFilePaths(CONFIG_PATH),
    membership: () => channelMembership,
    retiredKeys,
    handoffOutcomeSink,
    queueOpenCount: key => deliveryQueue?.openCount(key) ?? 0,
    onQueueRetained: key => deliveryQueue?.retained(key),
    // apply step 1 begins its old-life holds in the one hold
    // set, once the last-applied rewrite has succeeded.
    oldLifeHolds,
    // A retired key's react hand-off is cancelled first, as at persona teardown.
    stopDelivery: async (key) => { reactHandoff?.forget(key); const stopping = deliveryEngines?.forget(key); deliveryReporting?.forget(key); deliveryLifecycle?.forget(key); const remindersStopping = replyReminders?.forget(key); await Promise.all([stopping, remindersStopping]) },
    // Confirmed apply step 1 marks retiring keys through the shared-authority
    // adapter; the reviewed authority transaction applies choice changes.
    // Read the holder at call time. Applying before it is bound is unexpected
    // (detection starts after bring-up) and throws before any write; the
    // controller logs the failure.
    channelDelivery: () => {
      if (channelDeliveryStore === undefined) throw new Error('a confirmed apply ran before the start loaded the stored-choice store')
      return channelDeliveryStore
    },
    lifecycle: {
      // the pass's launch pool reads
      // `shuttingDown` live before starting each launch, so a shutdown begun
      // during the pass (a version re-check's stop included) starts no
      // queued launch and changes no agent-director row.
      // The pass launches over the server's configuration in effect, as every
      // later launch does: the controller's applied persona set and switch over
      // appliedConfig's start-time server-wide settings (configInEffect), never
      // over the controller's configuration as a whole. The pass runs only
      // after the start resolved, so appliedConfig is set; a call before that
      // throws rather than launch without the start-time values, and main()
      // logs it.
      startBringUp: (applied) => {
        if (appliedConfig === undefined) throw new Error('the start bring-up ran before the start resolved its configuration')
        return startupSessionManager(configInEffect(appliedConfig, applied), { bringUp: personaBringUps, isShuttingDown: () => shuttingDown })
      },
      teardown: async (persona) => {
        try { await personaLifecycleOps.teardown(persona) } finally {
          if (!personaConfig?.personas.some(applied => applied.key === persona.key)) {
            try { await forgetPersonaState(persona.key, [key => ownPostLookups?.forget(key), key => ownPostJoins?.forget(key)]) } finally {
              try { await forgetPersonaState(persona.key, [key => postHolds?.forget(key), key => memoryHolds?.forget(key)]) } finally {
                try { threadMemoryRetries?.forget(persona.key, 'removal') } finally {
                  await threadMemory?.remove(persona.key)
                }
              }
            }
          }
        }
      },
      updateInPlace: (change) => personaLifecycleOps.updateInPlace(change),
      bringUp: (persona, applied, options) => personaLifecycleOps.bringUp(persona, applied, options),
      reconnectCredentials: (persona, applied) => personaLifecycleOps.reconnectCredentials(persona, applied),
    },
    log: (line) => console.error(line),
    tickDriver: createReloadTickDriver({ log: (line) => console.error(line) }),
    dryRun: isDryRun(),
    heldCredentialsDigest: (key) => bringUps?.credentialsDigest(key),
    // For the preview: a persona broken by its credentials is brought up at
    // apply rather than reconnected.
    bringUpState: (key) => bringUps?.state(key),
    // the preview checks an added persona's claude_config_dir with
    // the launch's own check, as its bring-up will.
    checkConfigDir: checkLaunchConfigDir,
    slackClientFactory: PRODUCTION_SLACK_CLIENT_FACTORY,
    // step 1, once the record holds a confirmed
    // change, the server runs its persona set and its channel_mode
    // switch, the one server-wide setting applied in place. Every other
    // server-wide setting keeps its start-time value (the next start applies
    // it). Everything that reads the applied set or the channel mode reads
    // `personaConfig` at call time: the bring-up controller's applied set,
    // reply reminders, routing, the destination resolver, the notifier,
    // /interject, cron, the health work list and MCP admission.
    // An apply before the start resolved is never expected (detection is
    // armed only after the start bring-up); it throws rather than build a
    // config without the start-time values, and the controller logs it.
    onApplied: (config) => {
      if (appliedConfig === undefined) throw new Error('a confirmed apply ran before the start resolved its configuration')
      personaConfig = configInEffect(appliedConfig, config)
      sharedStateReporting?.reloadApplied()
    },
    onApplyFailed: failure => sharedStateReporting?.reloadApplyFailed(failure),
    // once the apply's teardowns and bring-ups have settled, every applied
    // key's claimed work is prepared again, detached from the apply and the
    // tick. A destructive modify's teardown forgot the preparation life that
    // held its accepted-only items, whose lookups then append nothing; the
    // key's next life starts here and fixes them. An item a new connection
    // stored whose ack is still pending is not claimed and stays with its
    // intake. A removed key's queue stays retained, unprepared.
    onApplySettled: (_config, serviceKeys) => deliveryPreparation?.reclaim(serviceKeys),
  })
  reloadController = reload
  const start = reload.resolveStart()
  if (start.kind === 'refused') process.exit(1)
  personaConfig = start.config
  // each applied persona's Reactions In Force from the start configuration's
  // Effective values, before queue replay, any callback or any Launch Call;
  // a confirmed apply records none itself.
  for (const persona of start.config.personas) recordReactionsInForce(persona)
  // Capture the private cap only after startup validation, before queue replay.
  // Preparation retains this number across reloads; fixed parts stay immutable.
  const testTagMaxBytes = personaConfig.test_tag_max_bytes
  if (testTagMaxBytes !== undefined) console.error(TEST_TAG_MAX_BYTES_WARNING)
  deliveryPreparation = createDeliveryPreparation({
    queue: deliveryQueue,
    onReceived: (key, item) => deliveryReporting?.received(key, item),
    resolveUserName: resolvePersonaUserName,
    clientFor,
    wake: key => deliveryQueueWake.wake(key),
    onPending: key => deliveryEngines?.wake(key),
    tagMaxBytes: testTagMaxBytes ?? tagMaxBytesFor(process.platform),
    log: (line) => console.error(line),
    persona: getAppliedPersona,
  })
  // Include configured personas refused service. The whole batch uses one
  // wall-clock reading and reports removals even if they are held in memory.
  if (shuttingDown) return
  if (!isDryRun()) {
    const configuredKeys = new Set(start.config.personas.map(p => p.key))
    const cleanup = retiredKeys.discardHandoffBindingsAtStart(configuredKeys, Date.now())
    if (cleanup.failureLine) {
      try { console.error(cleanup.failureLine) } catch { /* still report the discards */ }
    }
    reportHandoffDiscards(handoffOutcomeSink, cleanup.discarded)
  }
  if (shuttingDown) return
  setPersonaEligibilityQuery(personaServiceEligibility(key => getAppliedPersona(key) !== undefined, key => personaConfig?.personas.some(persona => persona.key === key) ?? false))
  reportRefusedPersonas(personaConfig.personas, line => console.error(line), recordStartupError)
  threadMemory.readAtStart()
  await threadMemorySeal.loadAtStart(threadMemory.journalFacts())
  if (shuttingDown) return
  await deliveryQueue.start()
  if (shuttingDown) return
  for (const key of deliveryQueue.keys()) if (threadMemoryWorkAllowed(key)) {
    for (const hold of deliveryQueue.unresolvedHolds(key)) threadMemory.advancePast(key, hold.arrived_at)
  }
  // the test-only timer override block, read once here from the
  // start-time configuration (never again: a reload does not apply a change
  // of it live). Off unless the file has the block; when any override is
  // active it logs one loud line, moves the version re-check's interval
  // (installed before the configuration was read) and sets B's floor. The
  // latch re-check and the retry timers below take their values from it.
  const testTimers = installTestTimerOverrides(personaConfig.test_timer_overrides, (line) => console.error(line))
  // No await separates replay's end from here: maintenance is still armed in
  // that same turn, now with the resolved test-only interval (hourly by default).
  deliveryQueue.startMaintenance(testTimers.queueCompactIntervalMs)
  threadMemory.startMaintenance(testTimers.queueCompactIntervalMs)
  const testMcpDropEnabled = personaConfig.test_mcp_drop_endpoint === true
  if (testMcpDropEnabled) console.error(TEST_MCP_DROP_START_LINE)
  const testMeasurementsEnabled = personaConfig.test_measurements === true
  if (testMeasurementsEnabled) {
    deliveryQueue.setMeasureTimings(true)
    const path = join(STATE_DIR, TEST_MEASUREMENTS_FILE_NAME)
    const recorder = createTestMeasurements({
      path, fs: { appendFile: fsPromises.appendFile, appendFileSync },
      timers: {
        setTimeout: (callback, ms) => { const timer = setTimeout(callback, ms); timer.unref(); return timer },
        clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
      log: line => console.error(line),
    })
    testMeasurements = recorder
    console.error(buildTestMeasurementsStartLine(path))
    const emit = deliveryQueueEvents.emit
    deliveryQueueEvents.emit = event => {
      try { const entry = queueEventMeasurement(event); if (entry) recorder.record(entry) } catch { /* isolated measurement observer */ }
      emit(event)
    }
    postHoldDeps.onEvent = event => {
      try { const entry = postHoldEventMeasurement(event); if (entry) recorder.record(entry) } catch { /* isolated measurement observer */ }
    }
    threadMemory.setCompactionObserver(compaction => { recorder.record(threadCompactionMeasurement(compaction)) })
    // Deadline/stall attribution uses the base measurement gate in every SR-8 case.
    postHoldDeps.onTiming = timing => recorder.record(timing)
    const stopAttribution = startStallAttribution(true, { record: entry => recorder.record(entry), now: HOLD_CLOCK.now })
    // The per-event timings add work to every receipt, append and save, so
    // only the scenario that reads them turns them on.
    if (personaConfig.test_measurement_timings === true) {
      ackTimingObserver = timing => { recorder.record(ackTimingMeasurement(timing)) }
      setDurableAppendTimer({
        now: () => performance.now(),
        record: timing => { const entry = durableAppendMeasurement(timing, STATE_DIR); if (entry) recorder.record(entry) },
      })
      threadMemory.setSaveObserver(save => { recorder.record(threadSaveMeasurement(save)) })
    }
    unsubscribeTestMeasurements = () => {
      stopAttribution(); delete postHoldDeps.onTiming
      deliveryQueueEvents.emit = emit; delete postHoldDeps.onEvent; ackTimingObserver = undefined
      setDurableAppendTimer(undefined); threadMemory?.setSaveObserver(undefined)
      threadMemory?.setCompactionObserver(undefined)
    }
  }
  // Before every product Launch (covered recovery skips preparation): its Persona Prompt File, from
  // that Persona's Effective prompt keys, and the Shared Prompt File, from
  // the reload controller's applied top-level prompt keys (never the
  // start-time configInEffect values), read at each call. Spawns name the
  // Persona Prompt File under the preparer's STATE_DIR.
  setSystemPromptPreparer(createLaunchPromptPreparer({
    appliedConfig: () => reload.applied()?.config,
    stateDir: STATE_DIR,
    removeLegacyReplyHooks,
    log: line => console.error(line),
  }))
  // Initialize the Shared Prompt File only when missing. Retain existing bytes
  // for covered recovery; genuine Launches still refresh it and fail closed.
  try {
    writeSharedPromptFile(start.config, STATE_DIR)
  } catch (err) {
    console.error(promptFileFailureLine('server-start', err, STATE_DIR))
  }

  console.error(`[slack] Loaded persona config: ${personaConfig.personas.length} persona(s)`)
  // The start-time applied config (declared before the reload controller).
  appliedConfig = personaConfig

  // Every consumer shares the authority already recovered by the reload controller.
  // This adapter creates no store and performs no I/O.

  channelDeliveryStore = createChannelDeliveryStore(reload.sharedChannels()!, (key, channel) =>
    !isDryRun() && !shuttingDown && isPersonaUp(key) && channelMembership?.read(key, channel, 'open').kind === 'eligible')
  // Thread-view notifications include undecided stamps during restoration,
  // and run before the authority's ordinary subscribe listeners.
  unsubscribeThreadMemory = reload.sharedChannels()!.subscribeThreadView(() => {
    if (shuttingDown) return
    threadMemory?.published()
    for (const persona of personaConfig?.personas.filter(isSupportedPersona) ?? []) {
      ownPostJoins?.onSharedStatePublished(persona.key)
      if (threadMemoryWorkAllowed(persona.key)) ownPostLookups?.kick(persona.key)
    }
    // published() synchronously recovers deferred queue joins before these
    // per-key resolver turns run. A forgotten life is never recreated here.
    for (const key of deliveryQueue?.keys() ?? []) {
      if (getAppliedPersona(key)) void memoryHolds?.retryPending(key).catch(() => {})
    }
  })
  await threadMemory.activate()
  if (shuttingDown) return
  for (const persona of personaConfig.personas.filter(isSupportedPersona)) ownPostLookups?.journalRead(persona.key)
  for (const key of deliveryQueue.keys()) recoverQueueKeyAtStart(key)
  queueStartRecovered = true
  // Resolution and its second compaction are detached; intake never waits.
  for (const persona of personaConfig.personas.filter(isSupportedPersona)) ownPostLookups?.kick(persona.key)

  channelMembership = createChannelMembership({
    authority: reload.sharedChannels()!, dryRun: isDryRun(),
    log: line => console.error(line), requestReconciliation: key => membershipScanner?.request(key),
  })

  // agent-director's timing settings. Read once here, after
  // the startup gate has passed and the start has resolved its configuration,
  // and before the boot template install and the start bring-up; in dry run
  // too. The install also registers the re-read on the version re-check's
  // 120 s tick, so the file is read again only at those ticks, whatever
  // health_check_interval is, and never after shutdown() disposes the
  // re-check. It reads the file under the server process's HOME, never a
  // HOME from the configuration or a persona. Its outcome never stops the
  // start: a refused read logs one line and leaves the defaults in effect.
  // The call-timeout check right after reads the values this read left in
  // effect.
  installAdSettings()

  // the call timeout. Once, right after the settings read
  // above and before the boot template install (the first agent-director
  // call after the start's resolution) and the start pass, in dry run too:
  // the startup check writes at most one warning when
  // agent_director_call_timeout_ms is at or below the need the values in
  // effect give (it never stops the start), then the persona client is built
  // with the start-time configuration's value and installed in place of the
  // gate's client, so every later agent-director call the server makes uses
  // it (a later confirmed apply's value takes effect at the next start). A
  // construct failure or a floor refusal of that client records one startup
  // error and exits non-zero, as the gate does.
  await _runCallTimeoutStartStep(appliedConfig)
  // A re-check stop may have begun a shutdown during the await above; nothing
  // more is started.
  if (shuttingDown) return

  // install the slack-channel-bot agent-director template on every
  // boot: its allow holds the reply rule only, and each spawn carries its
  // persona's own Memory-Read Rule. Atomic replacement via
  // Client.makeTemplate(..., overwrite: true) gives us "ensure post-state"
  // semantics. Fatal startup error on failure. A confirmed apply never
  // rewrites it.
  await installSlackChannelBotTemplate()
  // A re-check stop may have begun a shutdown during the await above; it has
  // already stopped what it found, so nothing more is started (no poller,
  // no Bun.serve, no scheduler).
  if (shuttingDown) return

  // Initialize message archive if configured. Name lookups run on the
  // receiving persona's own client.
  if (personaConfig.message_archive_db) {
    try {
      const archiveDb = openArchiveDatabase(personaConfig.message_archive_db)
      archiveWrite = createPersonaArchiveWriter(archiveDb, createPersonaNameResolverSource(clientFor), (err) => {
        console.error(`[slack] message-archive write failed: ${describeThrownValue(err)}`)
      })
      console.error(`[slack] Message archive enabled: ${personaConfig.message_archive_db}`)
    } catch (err) {
      const cause = err instanceof Error ? err.message : String(err)
      console.error(`[slack] Warning: failed to initialize message archive: ${cause}`)
      archiveWrite = undefined
    }
  }

  // NOTE: crontable bootstrap (ensureCrontableExists) is NOT called here. The
  // cron scheduler's start() is the ONLY caller of ensure-exists, wired after
  // Bun.serve() below.

  // the one set of per-persona notice episodes, on the system
  // clock, built before the retry controller and the start pass, so every
  // poster reaches it from the first launch. Its posts go through the persona
  // notifier. A teardown forgets the key's episodes and shutdown closes it.
  // its teardown query is the one notifier's
  // `teardownWindowState`: from a persona teardown's submit until its window
  // opens the key's posts are muted, and while the window is open its
  // log-only routes (the unclassified alert for a key no longer applied,
  // every kill-failure alert for the key) go through the notifier too, whose
  // window writes them; the survivor version's class rides in the options.
  const noticeEpisodes = createPersonaEpisodes({
    sink: (key, text, options) => {
      void personaNotifier.notify(key, text, options)
    },
    log: (line) => console.error(line),
    teardownWindow: (key) => personaNotifier.teardownWindowState(key),
  })
  personaEpisodes = noticeEpisodes
  // the stuck-launch episode lives in these
  // episodes; the session manager's shared own-row reads end it on a row
  // read live out of `pending` (installed before the start pass, so the
  // first read already ends it). Shutdown's `close` ends every episode.
  setStuckLaunchEpisodes(noticeEpisodes)
  setCoveredReconnectRefusals(createCoveredReconnectRefusals({
    episodes: noticeEpisodes,
    log: line => console.error(line),
    persona: getAppliedPersona,
  }))

  // the server's one per-persona latch, in
  // memory only (nothing is loaded from a file), built before the start pass
  // so it exists before any launch can latch a persona. Its one notice
  // reaction is bound to the notice episodes and posts every latch kind's
  // notice: a latch, or a relatch with a new case, ends the persona's open
  // episodes of the other latch kinds silently, begins the episode of its own
  // kind (CONFLICT, the unusable-recorded-name hold or the
  // launch-start-not-recorded hold) and posts that kind's
  // notice once through the persona notifier; the same case posts nothing.
  // its holds are bound first, so
  // they run before the notice on every set: the persona's retry timer stops
  // through the controller's `stop` with the latch's reason (never the
  // condition-end entry, whose `pending` and kill-failure exceptions do not
  // apply to a latch), its tmux-unresponsive condition ends silently (no
  // recovery notice; the latch's notice follows), its unclassified-error
  // episode ends, and its slow-recovery count resets and that episode ends
  // silently, and its stuck-launch episode ends
  // silently. The first four are built below; no latch
  // can be set before the start pass, by which time they exist.
  const conflictLatch = createConflictLatch({ log: (line) => console.error(line) })
  bindConflictLatchHolds(
    conflictLatch,
    {
      stopRetryTimer: (key) => retryTimers.stop(key, UNAVAILABLE_RETRY_STOP_LATCHED),
      endTmuxUnresponsive: (key) => {
        tmuxUnresponsive.end(key, TMUX_UNRESPONSIVE_END_LATCHED, undefined, { silent: true })
      },
      endUnclassifiedError: (key) => {
        unclassifiedErrors.end(key, UNCLASSIFIED_ERROR_END_LATCHED)
      },
      endSlowRecovery: (key) => {
        slowRecovery.endForLatch(key)
      },
      endStuckLaunch: (key) => {
        endStuckLaunchEpisodeForLatch(noticeEpisodes, key, (line) => console.error(line))
      },
    },
    (line) => console.error(line),
  )
  bindConflictNotice(conflictLatch, noticeEpisodes)
  // Install the latch after its holds and notice, before the re-check service
  // claims read authority. Installing opens a new read composition and revokes
  // any older service; the service built below must claim that new composition.
  // The collision ladder latches through it on a CONFLICT at a spawn or resume,
  // and launches no latched persona. Restart work, retry and health ask it below.
  // Persona teardown forgets its latch silently (bound below); a server restart
  // drops every latch with the process, so there is no forget-all at shutdown.
  setConflictLatch(conflictLatch)
  // the latch re-check, built once through the session
  // manager's one builder (the recovery harness calls the same), on the
  // system clock and the one persona lifecycle serializer. Its observer is
  // bound after the holds and the notice, so a set runs the read, the set,
  // the holds, the notice, then the timer's arm: a persona that latches gets
  // one timer, its first round 120 s later whatever health_check_interval
  // is, and a relatch adds none. Its clear hand-off clears through the one
  // clear entry (one recovery post through the notice episodes, the episode
  // ended, the timer stopped) and, after a clear that launched nothing,
  // retries the persona at once; the binding also stops a
  // persona's timer at every forget of its latch (the persona teardown's,
  // bound below), and shutdown() stops every timer. The health tick is not
  // handed it.
  const latchRecheck = buildLatchRecheck({
    wakeDelivery: key => deliveryQueueWake.wake(key),
    latch: conflictLatch,
    clock: SYSTEM_PERSONA_CONNECTION_CLOCK,
    intervalMs: testTimers.latchRecheckIntervalMs,
    serialize: personaLifecycle.run,
    appliedConfig: () => personaConfig,
    log: (line) => console.error(line),
    episodes: noticeEpisodes,
    // a round's launch asks the relaunch gate the restart path
    // asks. It is built below; the first round comes 120 s after a latch,
    // and a round that asks before it is built finds it throwing, which the
    // round reads as not up (no launch).
    canRelaunch: (key) => canRelaunch(key),
    // the cap wins over the re-check. A persona at the restart
    // cap gets its reads, so its latch can still clear, but no launch and no
    // run of the restart path's decision from a round.
    isAtCap: (key) => backoffIsAtCap(key, RESTART_FAILURE_CAP),
    // a clear by hand that clears a latch resets
    // the persona's restart failure count (the counter the cap query above
    // reads) before its retry at once, so the cap does not refuse that retry.
    // Only the clear by hand is handed it; the re-check's own clears leave
    // the count as it is.
    resetRestartFailures: forgetFailures,
  })
  latchRecheckTimers = latchRecheck
  bindLatchRecheck(conflictLatch, latchRecheck)
  // the clear by hand the `/clear-latch`
  // route uses, through the re-check's one clear entry and after-clear
  // sequence with the "cleared by hand" reason. A clear that clears a latch
  // also resets the persona's restart failure count before the retry at once;
  // one that finds the persona unlatched changes nothing. It answers once the
  // clear (and that reset) has run in the persona's serializer turn.
  const clearByHand = clearByHandOf(latchRecheck)
  // the persona routing's lost-message state reads it.
  personaLatch = conflictLatch
  // which keys are configured personas, for the note
  // rule at every read of a persona's own row (a `provenance_conflict` note on
  // a configured persona's own row latches it through the latch above). It
  // reads the applied configuration at each call, so a persona an apply adds
  // counts at once and one it removes stops counting at once; it holds no
  // state, so shutdown has nothing to undo. Installed with the latch, before
  // the start sweep and the start pass.
  setConfiguredPersonaQuery(key => personaConfig?.personas.some(persona => persona.key === key) ?? false)
  // the one retired-key store loaded above, for the clear at
  // every own-row read: any key's own row read waiting, working, ask_user or
  // check_permission while the key is recorded with its mark set clears the
  // key's entry. Installed here, with no branch, before the start sweep, the
  // start bring-up pass, the health tick and the restart path, so the first
  // row the server reads already clears; with no store installed no read
  // would clear, and an entry whose new life reads live would stay retired.
  setRetiredKeyStore(retiredKeys)
  // Launches use the same binding record and both log destinations as startup and named restarts.
  setHandoffOutcomeSink(handoffOutcomeSink)
  // the one old-life hold set built above, the one the reload
  // controller begins apply step 1's holds in, installed with no branch
  // before the start sweep (which rebuilds the holds a restart dropped, from
  // its list and the retired-key record), the start bring-up pass, the health
  // tick and the restart path, so every row read ends or re-points a hold.
  setOldLifeHolds(oldLifeHolds)
  // a persona's kill retry (the restart path's kill,
  // the live-row sequence's kills) makes no further try once the
  // persona is torn down or not up (`isPersonaUp`: serving, its bring-up
  // `up`, its key applied), or the server is shutting down; the session
  // manager asks the latch itself. It holds no state.
  setPersonaKillKeepGoingQuery({ isPersonaUp, isShuttingDown: () => shuttingDown })

  // the server's one ErrInvalidFlags hold,
  // in memory only (a server restart ends every hold), built before the
  // start pass so it exists before any reuse spawn can hold a persona. The
  // session manager holds a persona through it when a reuse spawn answers
  // ErrInvalidFlags and the immediate version re-check passes or cannot run,
  // and answers `held` from every launch entry for a held persona with no
  // agent-director call. its set reaction first stops the
  // persona's retry timer through the controller's `stop` with the hold's
  // reason (never the condition-end entry, whose `pending` and kill-failure
  // exceptions do not apply to a hold), then begins the persona's
  // ErrInvalidFlags hold episode and posts alert once in it
  // through the persona notifier; a second ErrInvalidFlags in the same
  // episode posts nothing. It does not end the persona's unclassified-error
  // episode. The controller is built below; no hold can be set
  // before the start pass, by which time it exists. The restart work, the
  // retry action and the health tick ask it below; a teardown forgets a
  // persona's hold silently (bound into the persona lifecycle below) and
  // shutdown() forgets every hold.
  const invalidFlagsHold = createInvalidFlagsHold({ log: (line) => console.error(line) })
  bindInvalidFlagsHoldSetReaction(invalidFlagsHold, {
    stopRetryTimer: (key) => retryTimers.stop(key, UNAVAILABLE_RETRY_STOP_HELD),
    episodes: noticeEpisodes,
    log: (line) => console.error(line),
  })
  setInvalidFlagsHold(invalidFlagsHold)
  // state 3: the persona routing's lost-message state reads it.
  personaInvalidFlagsHold = invalidFlagsHold
  // the runtime re-check's version-changed signal is
  // the hold's end. A re-check (timed or triggered) that passes with a
  // version different from the last version seen ends every hold whose
  // version differs from the new one, or that began under none; each ended
  // persona's hold episode ends silently and, when it is still applied, it
  // is retried at once: one run of the restart path's retry entry, without
  // the delay gate, given the cause query so a skip line names what blocks
  // it. A new ErrInvalidFlags then starts a new episode with one new alert.
  onAdVersionChanged((_previousVersion, newVersion) => {
    endInvalidFlagsHoldsOnVersionChange(invalidFlagsHold, newVersion, {
      episodes: noticeEpisodes,
      isApplied: (key) => getAppliedPersona(key) !== undefined,
      retryAtOnce: (key) => {
        const persona = getAppliedPersona(key)
        if (persona === undefined) return undefined
        return runRestartRetry(key, persona.working_directory, isPersonaRetryBlocked, personaRetryBlockCause).then((outcome) => {
          console.error(`[slack] invalid-flags-hold: persona=${key} retry after its hold ended answered ${outcome}`)
        })
      },
      log: (line) => console.error(line),
    })
  })

  // each persona's unclassified-error episode, held
  // in the notice episodes (so a teardown forgets it and shutdown closes it).
  // The outage state's reporting point feeds it each UNCLASSIFIED outcome in a
  // launch or recovery attempt (installed as its unclassified sink below,
  // before the start pass). Its one alert per episode is posted at the first
  // such outcome met longer than agent-director's alert threshold in effect
  // after the episode's first: to the persona's destination while
  // the persona is in the applied configuration, else written only to the
  // server log and startup-errors.log (`persona-unclassified-error`).
  // It ends when the retry timer stops because the persona's state got
  // better (the retry timer's stop observer below): a retry finds nothing
  // left to recover, a pending-only retry reads the row live out of
  // `pending` or ended or gone, or the timer's tmux condition ends; and at
  // the restart cap (`onCapReached`).
  const unclassifiedErrors = createUnclassifiedErrorEpisodes({
    episodes: noticeEpisodes,
    log: (line) => console.error(line),
    alertThresholdMs: adAlertThresholdMsInEffect,
    isConfigured: (key) => getAppliedPersona(key) !== undefined,
    logOnly: (key, text) => recordStartupError(PERSONA_UNCLASSIFIED_ERROR_LABEL, personaUnclassifiedErrorEntryText(key, text)),
  })

  // the kill-failure alerts, their
  // episode held in the notice episodes (so a teardown forgets it and
  // shutdown closes it). The session manager raises them from the bounded
  // kill retry's decision at the restart path's kill and the live-row
  // sequence's kills (installed here, before the start pass), the persona
  // teardown raises them with the context 'persona teardown' (its log-only
  // route; bound below; while a key's teardown
  // window is open every alert for it takes that route, written by the
  // notifier's window), and
  // ends a persona's episode at any read of its own row that reads `ended`
  // or `missing`, or finds it gone. A persona in the applied configuration
  // gets the alert at its destination (the ordinary version once per
  // episode, the survivor version once per bounded retry); any other gets
  // only a server-log line and a startup-errors entry (`persona-kill-failed`
  // or `persona-kill-survivor`), so the persona notifier, which drops a
  // notice for a key no longer applied, never sees it. The persona routing's
  // lost-message state reads its episode (state 4).
  const killFailureAlerts = createKillFailureAlerts({
    episodes: noticeEpisodes,
    log: (line) => console.error(line),
    isConfigured: (key) => getAppliedPersona(key) !== undefined,
    logOnly: (classLabel, entry) => recordStartupError(classLabel, entry),
  })
  setKillFailureAlerts(killFailureAlerts)
  personaKillFailureAlerts = killFailureAlerts

  // the slow dead-session recovery
  // tracker, its count and episode held in the notice episodes (so a
  // teardown's forget clears both and shutdown's close drops them). The
  // restart work tells it each run's readings and verdicts (initRestart's
  // `slowRecovery` below), and the health tick resets its count on each tick
  // that finds the persona healthy (initHealthCheck's
  // `resetSlowRecoveryCount` below): the third escalate-dead verdict in a
  // row whose re-probe still reads the row live posts once per
  // episode through the persona notifier. A row read of `ended`, `missing` or no row
  // ends the episode; the latch's hold above ends it at a latch. It adds no
  // timer and makes no agent-director call.
  const slowRecovery = createSlowRecoveryTracker({
    episodes: noticeEpisodes,
    log: (line) => console.error(line),
  })

  const retryRunGate: RetryRunGateDeps = {
    appliedPersona: getAppliedPersona,
    canRelaunch: (key) => canRelaunch(key),
    isAtCap: (key) => backoffIsAtCap(key, RESTART_FAILURE_CAP),
    isShuttingDown: () => shuttingDown,
    // a retry of a latched persona makes no call and stops the timer.
    isLatched: (key) => conflictLatch.isLatched(key),
    // so does a retry of a persona held on
    // ErrInvalidFlags, whatever its causes.
    isHeld: (key) => invalidFlagsHold.isHeld(key),
  }
  const retryTimers = createUnavailableRetryController({
    log: (line) => console.error(line),
    baseS: testTimers.unavailableRetryBaseS,
    ceilingS: testTimers.unavailableRetryCeilingS,
    onRetryFire: (key, firedAt) => tmuxUnresponsive.onsetAtRetry(key, firedAt),
    onStopped: (key, reason) => {
      try {
        tmuxUnresponsive.cancelAlert(key, reason)
      } catch {
        /* isolated: the episode's stop handler still runs */
      }
      try {
        unclassifiedErrors.retryStopped(key, reason)
      } catch {
        /* isolated: a stop never fails because of an observer */
      }
    },
    action: createFullModeRetryAction({
      retry: runRestartRetry,
      ...retryRunGate,
      isInFlight: isPersonaRetryBlocked,
      retryBlockCause: personaRetryBlockCause,
      readRow: readPersonaRowState,
      isSessionConnected: (key) => getSessionByPersona(key)?.connected === true,
      endTmuxUnresponsive: (key, reading) => {
        tmuxUnresponsive.end(key, TMUX_UNRESPONSIVE_END_RETRY, reading)
        clearOutageFlag(key, 'tmux-unavailable', reading)
      },
      stepPendingRow: (key) => retryPendingRowStep(key, getAppliedPersona(key)),
    }),
  })
  unavailableRetry = retryTimers

  const sequences = createLiveRowSequenceRegistry({
    deps: buildLiveRowSequenceDeps({
      retryArm: retryTimers,
      clock: SYSTEM_PERSONA_CONNECTION_CLOCK,
      log: (line) => console.error(line),
      appliedConfig: () => personaConfig,
    }),
    runAttempt: runDetachedRecoveryAttempt,
    // an old-life wait runs outside every attempt.
    runOutsideAttempt: (run) => runOutsideAttempts(run),
  })
  liveRowSequences = sequences
  setLiveRowSequenceRegistry(sequences)

  setPendingRowRule({
    rule: createPendingRowRule(
      buildPendingRowRuleDeps({
        appliedPersona: getAppliedPersona,
        episodes: noticeEpisodes,
        log: (line) => console.error(line),
      }),
    ),
    serialize: personaLifecycle.run,
    gate: retryRunGate,
  })

  // the old-life wait's bindings, installed
  // with the registry its waits run in: each waiting persona's retry timer
  // through the retry controller's arm (never the old key's), the system
  // clock, the applied configuration read at each call, and the alert sinks
  // the persona teardown's are given: the kill-failure alerts over the one
  // episodes instance (its log-only route for the context 'old-life wait')
  // and the startup-errors recorder (the `persona-teardown-notice` entries
  // worded "during the wait"); and the wait's own unclassified-error
  // episodes, keyed by the held instance id, apart from every
  // persona's: each round that keeps the hold reports its first UNCLASSIFIED
  // answer, the one alert per episode is the `persona-unclassified-error`
  // entry naming the wait's reference (log-only, against the alert threshold
  // in effect), and the hold's end ends the episode. Nothing reaches Slack. A
  // wait is started only through the session manager's ensure entry; its
  // hold's end and shutdown's close of the registry stop it.
  const waitUnclassifiedErrors = createOldLifeWaitUnclassifiedErrors({
    log: (line) => console.error(line),
    alertThresholdMs: adAlertThresholdMsInEffect,
    recordStartupError: (classLabel, entry) => recordStartupError(classLabel, entry),
  })
  oldLifeWaitUnclassifiedErrors = waitUnclassifiedErrors
  setOldLifeWaitBindings({
    retryArm: retryTimers,
    clock: SYSTEM_PERSONA_CONNECTION_CLOCK,
    log: (line) => console.error(line),
    appliedConfig: () => personaConfig,
    killFailureAlerts,
    recordStartupError: (classLabel, entry) => recordStartupError(classLabel, entry),
    unclassifiedErrorEpisodes: waitUnclassifiedErrors,
  })
  // once a hold ends, each persona recorded as waiting on it
  // that is still applied and not latched is retried at once through the
  // retry controller's run-now entry (armed with the held-for-an-old-life
  // cause when it was not); one waiting on its own row, once the wait the
  // end stopped there has settled. Registered on the one hold set after the
  // session manager's own end observer (`setOldLifeHolds` above), so the
  // hold's wait is stopped first. The set lives for the server's life;
  // nothing removes it.
  oldLifeHolds.onEnd(
    createOldLifeHoldEndRetry({
      runNow: (key) => retryTimers.runNow(key, { kind: UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD }, UNAVAILABLE_RETRY_RUN_NOW_HOLD_ENDED),
      isApplied: (key) => getAppliedPersona(key) !== undefined,
    }),
  )

  // the per-persona tmux-unresponsive condition,
  // held in the notice episodes, apart from the outage flags. The outage
  // state's wrappers start and end it (installed as its condition sink
  // below, before the start pass); the health tick and a retry end it too.
  // Each end is reported once to the retry controller's condition-end entry
  // with the live reading a tick or a retry brings. It posts its
  // onset, alert and recovery through the
  // notice episodes: the onset at a health tick, or with
  // health_check_interval 0 (read from the configuration in effect at each
  // check) at a retry; the alert against agent-director's threshold in
  // effect.
  const tmuxUnresponsive = createTmuxUnresponsiveCondition({
    episodes: noticeEpisodes,
    log: (line) => console.error(line),
    conditionEnded: (key, reading) =>
      retryTimers.conditionEnded(key, UNAVAILABLE_RETRY_CONDITION_TMUX_UNRESPONSIVE, reading),
    healthCheckOn: () => (personaConfig ?? appliedConfig).health_check_interval !== 0,
    alertThresholdMs: adAlertThresholdMsInEffect,
  })
  // the persona routing's lost-message state reads its holds.
  personaTmuxUnresponsive = tmuxUnresponsive

  // Every persona notice goes through the one per-persona notifier: it holds
  // a notice until the persona's client is available and logs instead of
  // posting in dry run. An agent-director error inside a launch or recovery
  // attempt, or an ENVIRONMENT answer from any call, arms the persona's retry
  // timer through the trigger sink, a tmux-touching call's UNAVAILABLE
  // there starts the persona's tmux-unresponsive condition through the
  // condition sink, and an UNCLASSIFIED answer there (a row read's included)
  // reaches the persona's unclassified-error episode through the
  // unclassified sink. each real clear of a persona's
  // `tmux-unavailable` outage (never the silent boot or teardown reset) is
  // reported once to the retry controller's condition-end entry, with the
  // reading the clear brought (the live reading of a tick or a retry that
  // found the row healthy, or a launch call's `pending`), so the timer stops
  // unless its `pending` or kill-failure exception holds.
  const deliveryScope = createDeliveryAdScope()
  initOutageState({
    deliveryScope,
    // each onset and all-clear carries its phase
    // and classes, so the notifier writes the all-clear of an outage whose
    // onset a persona teardown's window routed as that onset was.
    notify: (key, text, options) => {
      void personaNotifier.notify(key, text, options)
    },
    getClient,
    triggerSink: retryTimers,
    conditionSink: tmuxUnresponsive,
    unclassifiedSink: unclassifiedErrors,
    onFlagCleared: (key, cls, reading) => {
      if (cls === 'tmux-unavailable') {
        retryTimers.conditionEnded(key, UNAVAILABLE_RETRY_CONDITION_TMUX_UNAVAILABLE, reading)
      }
    },
  })


  // one gate for every automatic key path, independent
  // delivery clients and retry ownership even with health checks disabled.
  deliveryReporting = createDeliveryReporting({
    queue: deliveryQueue!, episodes: noticeEpisodes,
    messagesWaitingGracePeriod: personaConfig.messages_waiting_grace_period,
    reportingStatus: key => deliveryEngines?.reportingStatus(key),
    postOriginalNotice: createOriginalConversationPoster({ clientFor, ownPosts }),
    persona: getAppliedPersona,
    state: key => ({
      up: !shuttingDown && isPersonaUp(key),
      latched: conflictLatch.isLatched(key), invalidFlags: invalidFlagsHold.isHeld(key),
      killFailed: personaKillFailureAlerts?.isOpen(key) === true || waitsOnKillFailedHold(key),
      oldLife: isOwnRowOldLifeHeld(key) || !!(getAppliedPersona(key) && oldLifeHeldDirectory(getAppliedPersona(key)!.working_directory)), upgrade: isTagUpgradePending(key),
      atRestartLimit: backoffIsAtCap(key, RESTART_FAILURE_CAP), restartsOff: personaConfig?.session_restart_delay === 0,
      outage: getOutageFlags(key).size > 0,
      prompt: hasNotConnectedEpisode(key) || hasNativePromptWarning(key),
      launch: noticeEpisodes.isOpen(key, 'stuck-launch') || isLaunchInFlight(key),
    }),
    stuckAfterMs: testTimers.deliveryStuckAfterMs,
    log: line => console.error(line),
    notify: (key, text, options) => personaNotifier.notify(key, text, options),
    queued: createQueuedAckCallback({ reactionsInForce: reactionsInForceFor, clientFor, queue: deliveryQueue! }),
    delivered: createDeliveryAckCallback({ reactionsInForce: reactionsInForceFor, clientFor, queue: deliveryQueue! }),
  })
  sharedStateReporting = createSharedStateReporting({
    episodes: noticeEpisodes, persona: getAppliedPersona,
    log: line => console.error(line),
    authority: reload.sharedChannels()!, membership: channelMembership,
    mode: () => channelModeOf(personaConfig),
    scanStatus: key => membershipScanner?.status(key) ?? { state: 'unverified', pages: 0, positives: 0 },
    scanEnded: key => membershipScanner?.ended(key) ?? false,
  })
  let sharedStateCheckPending = false
  unsubscribeSharedStateReporting = reload.sharedChannels()!.watch(() => {
    if (shuttingDown || sharedStateCheckPending) return
    sharedStateCheckPending = true
    queueMicrotask(() => {
      sharedStateCheckPending = false
      if (!shuttingDown) sharedStateReporting?.checkAll(personaConfig?.personas.map(persona => persona.key) ?? [])
    })
  })
  for (const event of bufferedQueueEvents.splice(0)) deliveryReporting.queueEvent(event)
  for (const { key, item } of bufferedHeldReleases.values()) deliveryReporting.received(key, deliveryQueue.item(key, item.accepted.seq) ?? item, 'recovered')
  bufferedHeldReleases.clear()
  deliveryReporting.startupFindings(deliveryQueue!.startupFindings())
  threadMemoryReporting = createThreadMemoryReporting({
    episodes: noticeEpisodes, persona: getAppliedPersona,
    log: line => console.error(line),
    threadHybridChannels: key => reload.sharedChannels()?.threadView().threadHybridChannels(key) ?? [],
    outage: key => threadMemory!.outage(key),
  })
  for (const event of bufferedThreadMemoryEvents.splice(0)) dispatchThreadMemoryReport(event)
  threadMemoryReporting.startupFindings(threadMemorySeal.startupFindings())
  deliveryLifecycle = createDeliveryLifecycle({
    onError: error => console.error(`[slack] deferred reconnect failed: ${describeThrownValue(error)}`),
  })
  setDeliveryLifecycle(deliveryLifecycle)
  setBusySendTimingStore(openBusySendTimingStore(STATE_DIR, {
    appliedTiming: key => getAppliedPersona(key)?.busy_send_timing ?? 'next_step',
    log: (_key, line) => console.error(line),
  }))
  const inputHolds = createAdInputHoldStore({ stateDir: STATE_DIR, now: Date.now, io: createAdInputHoldIo() })
  const prepareInputHold = createInputHoldLoader({ getAppliedPersona, inputHolds, deliveryQueue: deliveryQueue!, deliveryLifecycle, noticeEpisodes })
  for (const persona of personaConfig.personas.filter(isSupportedPersona)) prepareInputHold(persona.key)
  setSubmissionInputServices({ holds: inputHolds, prepare: prepareInputHold, released: key => { noticeEpisodes.end(key, 'ad-input-unconfirmed') }, log: line => console.error(line), notify: (key, text) => {
    noticeEpisodes.begin(key, 'ad-input-unconfirmed')
    noticeEpisodes.post(key, 'ad-input-unconfirmed', text)
  } })
  setDeliveryPersonaLookup(getAppliedPersona, () => personaConfig ?? undefined)
  deliveryClients = createDeliveryClientFactory(agentDirectorCallTimeoutMsOf(personaConfig))
  const deferredReconnect = _buildReconnectSessionAdapter(getAppliedPersona, key => conflictLatch.isLatched(key), getAppliedPersona, { noNotice: true })
  deliveryEngines = createDeliveryEngines({
    queue: deliveryQueue!, lifecycle: deliveryLifecycle, inputHolds,
    clientFor: key => { prepareInputHold(key); return deliveryClients!.clientFor(key) },
    call: (key, verb, client, run, current) => withOutageDetection(key, undefined, verb, c => run(c), { client: client as Client, isShuttingDown: () => shuttingDown || current?.() === false, armsNothing: { personaConfigured: () => !!getAppliedPersona(key) } }),
    instanceId: personaInstanceId,
    busySendTiming: launchedBusySendTiming,
    persona: key => { const p = getAppliedPersona(key); return p ? { cwd: p.working_directory } : undefined },
    isUp: key => !shuttingDown && isPersonaUp(key),
    isUpForShutdown: isPersonaUp,
    isServingForShutdown: key => clientFor(key) !== undefined,
    onShutdownInfo: line => console.error(line),
    isLatched: key => conflictLatch.isLatched(key),
    isHeld: key => invalidFlagsHold.isHeld(key) || personaKillFailureAlerts?.isOpen(key) === true || waitsOnKillFailedHold(key) || isOwnRowOldLifeHeld(key) || isLiveRowSequenceRunning(key),
    isConnected: key => getSessionByPersona(key)?.connected === true,
    // The engine can notice a newly accepted head while its Slack handler
    // is still acknowledging it. Only post-ack intake/recovery may start
    // name lookups; an unfixed head waits for that owner's durable wake.
    prepare: (key, item) => deliveryPreparation!.owns(key, item.accepted.seq) ? deliveryPreparation!.prepare(key, item) : Promise.resolve(),
    onRow: (key, row, observation) => {
      const held = applyDeliveryOwnRowRead(key, row, observation)
      if (!held && ownRowRetryReadGoes(key)) void replyReminders?.observe(key, row)
      return held
    },
    inspectUpgrade: (key, _row, client, beforeCall) => deliveryScope.run(key, client as Client, beforeCall, async () => { await inspectPersonaUpgrade(key, getAppliedPersona(key)) }),
    refreshTranscript: (key, client, beforeCall, current) => deliveryScope.run(key, client as Client, beforeCall, () => refreshDeliveryTranscript(key, current)),
    onKeyError: handleDeliveryKeyError,
    onSubmissionUnconfirmed: (key, facts, row, seq) => {
      console.error(buildAdInputOutcomeLine({ personaRef: key, site: 'delivery', facts, state: row.state }))
      noticeEpisodes.begin(key, 'ad-delivery-unconfirmed')
      if (noticeEpisodes.post(key, 'ad-delivery-unconfirmed', buildAdDeliveryUnconfirmedNotice(getAppliedPersona(key) ?? { key })) && seq !== undefined) deliveryReporting?.noticePosted(key, seq, 'ad-delivery-unconfirmed')
    },
    onCoveredBlocked: (key, _reason, legacyTs, seq, legacyHoldKind) => {
      if (seq !== undefined) deliveryReporting?.noticePosted(key, seq, legacyTs ? 'held-legacy' : 'covered-blocked')
      void personaNotifier.notify(key, buildCoveredDeliveryBlockedNotice(getAppliedPersona(key) ?? { key }, legacyTs, legacyHoldKind))
    },
    onCoveredOrderBreak: (key, ts, seq) => {
      if (seq !== undefined) deliveryReporting?.noticePosted(key, seq, 'order-break')
      void personaNotifier.notify(key, buildCoveredOrderBreakNotice(getAppliedPersona(key) ?? { key }, ts))
    },
    onReadError: handleDeliveryReadError,
    isRestartPendingOrActive, scheduleRestart,
    recoverGone: recoverDeliveryGone,
    recoverAbsent: key => {
      if (!deliveryLifecycle?.active(key)) return false
      const result = retryTimers.runNow(key, { kind: 'delivery-row-absent' }, 'delivery-row-absent')
      // An already running retry may stop on a row read from before the
      // absence. Keep the engine's GONE evidence unless a new pass started.
      return result === UNAVAILABLE_RETRY_RUN_NOW_RAN || result === UNAVAILABLE_RETRY_RUN_NOW_ARMED
    },
    onEvent: event => {
      if (event.type === 'item-delivered') noticeEpisodes.end(event.key, 'ad-delivery-unconfirmed')
      deliveryEngineEvents.emit(event)
    },
    onError: (key, error) => console.error(`[slack] delivery persona=${key}: ${describeThrownValue(error)}`),
    onInfo: (key, message) => console.log(`[slack] delivery persona=${key}: ${message}`),
    reconnect: (key, client, beforeCall) => deliveryScope.run(key, client as Client, beforeCall, async () => {
      const result = await deferredReconnect(key)
      if (typeof result === 'object' && !isRestartPendingOrActive(key)) {
        const p = getAppliedPersona(key)
        if (p) scheduleRestart(key, p.working_directory)
      }
    }),
  })
  replyReminders = createReplyReminders({
    queue: deliveryQueue!,
    getRow: async (key, current) => {
      const at = ownRowObservationAt(key, { site: 'reply reminder', what: 'get', actGoes: current })
      try {
        at.readOwnership!.check()
        const client = await deliveryClients!.clientFor(key)
        if (!current()) return undefined
        at.readOwnership!.check()
        const read = () => withOutageDetection(key, undefined, 'get', c => c.get({ instance_id: personaInstanceId(key) }), { client: client as Client, runningAgentReadGoes: () => current() && at.readOwnership!.current(), isShuttingDown: () => !at.readOwnership!.current() || !current(), armsNothing: { personaConfigured: () => !!getAppliedPersona(key) } })
        const row = await qualifyPersonaOwnRowRead(key, await read(), read, at)
        at.readOwnership!.check()
        if (!current()) return undefined
        return applyDeliveryOwnRowRead(key, row, at.observation) ? undefined : row
      } catch (error) {
        if (error instanceof OwnRowSettleCancelled || !at.readOwnership!.current()) return undefined
        if (!current()) return undefined
        await handleDeliveryReadError(key, error, 'get')
        throw error
      }
    },
    ready: key => !shuttingDown && deliveryLifecycle?.active(key) === true && !!getAppliedPersona(key) && isPersonaUp(key) && getSessionByPersona(key)?.connected === true && !isDryRun() && !isRestartPendingOrActive(key)
      && !conflictLatch.isLatched(key) && !invalidFlagsHold.isHeld(key) && personaKillFailureAlerts?.isOpen(key) !== true && !waitsOnKillFailedHold(key) && !isOwnRowOldLifeHeld(key)
      && !oldLifeHeldDirectory(getAppliedPersona(key)!.working_directory),
    // Legacy configuration remains accepted as the reminder opt-out. It no
    // longer patches settings or installs a Claude-only hook.
    enabled: key => getAppliedPersona(key)?.stop_hook_bootstrap !== false,
    prepare: (key, item) => deliveryPreparation!.prepare(key, item),
    onError: key => console.error(`[slack] reply-reminder persona=${key}: observation or journal update failed; retrying`),
  })
  replyReminders.start()
  deliveryQueueWake.wake = key => deliveryEngines?.wake(key)
  // Retained in-flight items need recovery before launch reconnects; an
  // accepted-only head has no keys to recover and is fixed after bring-up.
  for (const p of personaConfig.personas) if (deliveryQueue!.items(p.key).some(i => isOpenItem(i) && i.records.some(r => r.kind === 'sent'))) deliveryEngines.wake(p.key)
  setSessionNotifier(personaNotifier.notify)

  // one Slack connection per persona. Each connection's
  // `message`, `app_mention` and `interactive` events reach the event router
  // with that persona's key; each time a persona reports up its held notices
  // are flushed, and a persona that reaches up from retrying its
  // bring-up is launched by the bring-up controller. Nothing
  // connects until the bring-up pass below. The controller is built over this
  // manager, so the listener reaches it through the module-scope `bringUps`,
  // assigned right after it is built and before anything connects.
  //
  // The integration suite's Slack API base URL override: read once here, at
  // start, honoured only for an http URL on 127.0.0.1 or [::1] (its origin
  // logged once), any other value ignored with one warning. Unset, the clients use the library
  // default. Never set on an operator's host.
  const slackApiUrl = resolveSlackApiUrlOverride(process.env, (line) => console.error(line))
  let membershipStatus: ReturnType<typeof membershipConnectionListener> | undefined
  const manager = createPersonaConnectionManager({
    onEvent: createPersonaEventRouter({
      routing: personaRouting,
      membership: channelMembership,
      clientFor,
      getPersona: getAppliedPersona,
      log: (line) => console.error(line),
    }),
    log: (line) => console.error(line),
    dryRun: isDryRun(),
    slackApiUrl,
    incarnationFor: key => channelDeliveryStore?.authority.incarnation(key),
    isEligible: key => getAppliedPersona(key) !== undefined,
    canRevalidateMembership: key => !shuttingDown && channelDeliveryStore?.isRetiring(key) === false && bringUps?.canRevalidateMembership(key) === true,
    // a running persona whose Web API call is refused for its bot
    // token is marked credentials-broken at once; only the network close of
    // its detached socket goes through the per-persona serializer.
    serialize: personaLifecycle.run,
    onStatus: composePersonaStatusListeners(
      (key, status) => { membershipStatus?.(key, status); membershipReadiness?.report(key) },
      createPersonaUpFlushListener(personaNotifier, key => getAppliedPersona(key) !== undefined),
      (key, status) => bringUps?.onConnectionStatus(key, status),
      // Apply recovery runs once the apply's steps settle, which can be before
      // a retried bring-up reaches up. Restore retained feedback with the
      // usable client, on initial success and background retry alike.
      createQueuedRestorationListener(() => deliveryReporting),
      (key, status) => { if (status.state === 'up' && threadMemoryWorkAllowed(key)) ownPostLookups?.kick(key) },
    ),
  })
  connections = manager
  membershipScanner = createMembershipScanner({
    authority: reload.sharedChannels()!, membership: channelMembership,
    connections: manager, dryRun: isDryRun(), log: line => console.error(line),
    onStatus: key => sharedStateReporting?.check(key),
  })
  membershipStatus = membershipConnectionListener(channelMembership, membershipScanner, manager, isDryRun())
  membershipReadiness = createMembershipReadiness({
    authority: reload.sharedChannels()!, provenance: key => manager.provenance(key),
    inventory: key => membershipScanner!.status(key), dryRun: isDryRun(),
    isRetiring: key => shuttingDown || channelDeliveryStore!.isRetiring(key), log: line => console.error(line),
  })

  // each persona's bring-up outcome (up, broken or
  // retrying) and its retries on its own timers. A persona that reaches up
  // through a retry is launched from there, through the one-launch-in-flight
  // guard restarts use; its restart counter is not touched.
  const personaBringUps = createPersonaBringUpController({
    connections: manager,
    isShuttingDown: () => shuttingDown,
    incarnationFor: key => channelDeliveryStore?.authority.incarnation(key),
    dryRun: isDryRun(),
    log: (line) => console.error(line),
    // The persona set applied now: a retry re-checks against
    // it, and a persona no longer in it is neither re-checked nor launched.
    appliedPersonas: () => personaConfig?.personas ?? [],
    launch: (persona) => spawnForPersona(persona, personaConfig ?? appliedConfig, false),
    // a persona's claude_config_dir is checked before its Slack
    // step, and re-checked while it is held, exactly as the launch checks it.
    checkConfigDir: checkLaunchConfigDir,
    serialize: personaLifecycle.run,
    // a session is registered only while its persona is up. A
    // persona that stops being up (a refused reopen) has its session dropped;
    // its instance and row are kept, nothing is restarted or posted, and the
    // instance registers again once the persona is up.
    onLeftUp: createNotUpSessionDropper({
      drop: dropPersonaSessionAndKeepAlive,
      log: (line) => console.error(line),
    }),
  })
  bringUps = personaBringUps
  // a launch that finds a persona's claude_config_dir unresolvable
  // launches nothing and hands the persona to the controller, which holds it
  // retrying, closes its Slack connection (the manager's `stop`), and once
  // the directory resolves connects it with its held credentials and
  // launches it.
  setConfigDirUnresolvableHook(personaBringUps.holdForConfigDir)

  personaLifecycleOps = createPersonaLifecycle({
    serialize: personaLifecycle.run,
    incarnationFor: key => channelDeliveryStore?.authority.incarnation(key),
    bringUps: personaBringUps,
    connections: manager,
    suspendService: key => {
      // Keep the delivery/input lifetime and accepted work. Only its delayed
      // service attempts end; all admission guards read the refused config.
      deliveryLifecycle?.clearDeferred(key)
      deliveryReporting?.suspend(key)
      cancelRestartTimer(key)
      retryTimers.stop(key, UNAVAILABLE_RETRY_STOP_NOT_UP)
    },
    cancelThreadMemory: key => forgetPersonaState(key, [
      k => threadMemoryRetries?.forget(k), k => ownPostLookups?.forget(k), k => memoryHolds?.forget(k), k => postHolds?.forget(k),
    ]),
    routing: { ...personaRouting, forget: key => forgetPersonaState(key, [
      k => personaRouting.forget(k), k => deliveryReporting?.forget(k), k => sharedStateReporting?.forget(k), k => deliveryPreparation?.forget(k),
      k => deliveryEngines?.forget(k), k => deliveryLifecycle?.forget(k), k => memoryHolds?.forget(k), k => postHolds?.forget(k),
      k => threadMemoryRetries?.forget(k), k => ownPostLookups?.forget(k), k => ownPostJoins?.forget(k), k => threadMemory?.forget(k),
    ]) },
    loadThreadMemory: async key => {
      if (!threadMemoryWorkAllowed(key)) return
      await threadMemory?.loadKey(key)
      if (threadMemoryWorkAllowed(key) && deliveryQueue && threadMemory) {
        recoverQueuedJoins(key, deliveryQueue, threadMemory)
        void postHolds?.releaseUntracked(key).then(() => {
          if (threadMemoryWorkAllowed(key)) return memoryHolds?.resolve(key, 'recovered')
        }).catch(() => {})
        ownPostLookups?.kick(key)
      }
    },
    destinations: personaDestinations,
    destinationHold: personaDestinationHold,
    notifier: personaNotifier,
    appliedPersonas: () => personaConfig?.personas ?? [],
    dryRun: isDryRun(),
    isShuttingDown: () => shuttingDown,
    log: (line) => console.error(line),
    whenLaunchSettled,
    // The react hand-off's cancel comes first: called at submission and again in the teardown's turn.
    stopDelivery: async (key) => { reactHandoff?.forget(key); membershipScanner?.stop(key); membershipReadiness?.forget(key); const stopping = deliveryEngines?.forget(key); deliveryReporting?.forget(key); deliveryLifecycle?.forget(key); const remindersStopping = replyReminders?.forget(key); await Promise.all([stopping, remindersStopping]) },
    stopLiveRowSequence: (key) => stopLiveRowSequence(key, LIVE_ROW_STOP_TEARDOWN),
    // a teardown cancels a launch's wait for a `working` row rather
    // than wait it out (up to 10 min).
    cancelLaunchWait: cancelWorkingRowWait,
    cancelRestartTimer,
    // the stop also cancels the key's tmux-unresponsive alert
    // check (at a destructive modify's submit too), here as well as through
    // the controller's stop observer: the observer runs only for a timer the
    // stop really stopped, and a teardown silences the alert even with none
    // armed (a failed first arm). The cancel is idempotent and logs only a
    // check it really cancels, so one line at most. The episode is forgotten
    // at the teardown's turn.
    stopRetryTimer: (key) => {
      retryTimers.stop(key, UNAVAILABLE_RETRY_STOP_TORN_DOWN)
      tmuxUnresponsive.cancelAlert(key, UNAVAILABLE_RETRY_STOP_TORN_DOWN)
    },
    // right after each of those stops before the kill, the
    // key is forgotten from every old-life hold's waiting record, and a wait
    // no persona left in the applied configuration waits on is stopped.
    forgetOldLifeWaits,
    forgetFailures,
    forgetDisconnectedStreak: (key) => { forgetDisconnectedStreak(key); forgetMcpDeliveryState(key) },
    forgetNotConnectedEpisode,
    // the teardown forgets the key's latch silently
    // (no observer call, no post, no line) three times: in its first group,
    // again once its launch in flight settled, each right before its notice
    // episodes (the CONFLICT episode included), and once more after the kill.
    forgetConflictLatch: (key) => conflictLatch.forget(key),
    // likewise its ErrInvalidFlags hold, with no post
    // and no retry, right after its latch and before its notice episodes,
    // the hold episode included.
    forgetInvalidFlagsHold: (key) => invalidFlagsHold.forget(key),
    forgetNoticeEpisodes: (key) => noticeEpisodes.forget(key),
    resetOutageState: resetAllToHealthy,
    forgetPersonaPrompts,
    forgetAcks: forgetPersonaAcks,
    forgetReactionsInForce,
    dropSession: dropPersonaSessionAndKeepAlive,
    // the teardown's kill, with the bounded
    // retry on the real clock, arming nothing and latching nothing; there is
    // no delete, so the row is kept whatever the outcome.
    killInstance: (key) => killPersonaInstanceForTeardown(key, { clock: KILL_RETRY_SYSTEM_CLOCK }),
    // its kill-failure alert, through the one
    // kill-failure alerts instance over the notice episodes, with the context
    // 'persona teardown': raised in its window, so the notifier writes it to
    // the server log and a startup-errors entry, never Slack.
    raiseKillFailureAlert: (key, decision) =>
      killFailureAlerts.raise({ key, decision, latched: false, context: KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN }),
    // the key's outage flags, read after its kill,
    // so a standing non-success whose outage onset the window wrote raises
    // no second notice.
    outageFlags: getOutageFlags,
    forgetReplyReminders: key => replyReminders?.forget(key) ?? Promise.resolve(),
    storageCheck: (persona) => runPersonaStorageCheck(persona, personaNotifier.notify),
    launch: (persona) => spawnForPersona(persona, personaConfig ?? appliedConfig, false),
  })

  // Only a persona that is up may be restarted or relaunched: the health
  // check's work list, the restart module (before any kill or reconnect) and
  // the restart launch all ask this gate, so a broken or retrying persona's
  // instance is never touched. It logs once per persona per non-serving state.
  const canRelaunch = createPersonaRelaunchGate(manager, (line) => console.error(line), personaBringUps)

  if (isDryRun()) {
    console.error('[slack] Running in dry-run mode — Slack disabled')
  } else {
    // A clean outage slate for every applied persona before any of them is
    // brought up (the boundary for pre-start observations).
    resetAllToHealthy(personaConfig.personas.map((p) => p.key))

    // permission poller — single-threaded interval loop monitors AD
    // live permission requests and posts Block Kit prompts to
    // each persona's destination through its client. It does
    // not wait for any persona: one with no client yet is skipped.
    startPermissionPoller({
      serverLabelValue,
      isPersonaEligible: key => getAppliedPersona(key) !== undefined,
      getClient,
      clientFor,
      destinations: personaDestinations,
      destinationHold: personaDestinationHold,
      // a stuck-prompt warning raised in a persona's teardown
      // window is written by the notifier's window, never posted.
      teardownNotices: personaNotifier,
      getPersona: getAppliedPersona,
      // a not-up persona's rows are skipped, its prompts and
      // wedge state held until it is up.
      isPersonaUp,
      isPersonaLatched: (key) => conflictLatch.isLatched(key),
      intervalMs: personaConfig.agent_director_poll_interval_ms,
    })
  }

  const mcpHost = personaConfig.bind
  const mcpPort = personaConfig.port

  // Propagate resolved port to tool deps for peer PID discovery
  sessionToolDeps.serverPort = mcpPort

  // -------------------------------------------------------------------------
  // HTTP server — single /mcp endpoint, roots-based session identity
  // -------------------------------------------------------------------------

  httpServer = Bun.serve({
    hostname: mcpHost,
    port: mcpPort,
    idleTimeout: 0, // Disabled: SSE connections are long-lived and idle between messages. Dead processes are detected by TCP socket closure (localhost) and the health check (isClaudeRunning).
    async fetch(req: Request, server: { requestIP(r: Request): { address: string } | null; timeout(req: Request, seconds: number): void }): Promise<Response> {
      const url = new URL(req.url)
      const mcpSid = req.headers.get('mcp-session-id')
      if (testMcpDropEnabled && url.pathname === TEST_MCP_DROP_ROUTE) {
        return handleTestMcpDrop(req, server.requestIP(req)?.address, {
          getPersonaConfig: () => personaConfig,
          log: (line) => console.error(line),
          disconnect: async (key) => {
            const entry = getSessionByPersona(key)
            if (!entry?.connected) return
            const sessionId = entry.transport.sessionId
            if (!sessionId) throw new Error('No MCP session ID')
            // Exercise the SDK's actual client DELETE path: it invokes
            // onsessionclosed BEFORE closing, preserving normal reconnect.
            const response = await entry.transport.handleRequest(new Request('http://127.0.0.1/mcp', {
              method: 'DELETE', headers: { 'mcp-session-id': sessionId },
            }))
            if (!response.ok) throw new Error('MCP session termination refused')
          },
        })
      }
      if (isHttpVerbose()) {
        console.error(`[slack] HTTP ${req.method} ${url.pathname} session=${mcpSid ?? '(none)'}`)
      }


      // -----------------------------------------------------------------------
      // /interject — inject a message into one persona's session from
      // localhost (handler in src/interject.ts)
      // -----------------------------------------------------------------------
      if (url.pathname === '/interject') {
        return handleInterject(req, server.requestIP(req)?.address, {
          getPersonaConfig: () => personaConfig,
          accept: (key, input) => deliveryPreparation!.accept(key, input),
        })
      }

      // -----------------------------------------------------------------------
      // /clear-latch — clear one persona's latch by hand from localhost, for
      // the operator only (handler in
      // src/clear-latch.ts)
      // -----------------------------------------------------------------------
      if (url.pathname === CLEAR_LATCH_ROUTE) {
        return handleClearLatch(req, server.requestIP(req)?.address, {
          getPersonaConfig: () => personaConfig,
          clearByHand,
        })
      }

      if (url.pathname === NAMED_RESTART_ROUTE) {
        // Admission uses cached facts and personaConfig's configInEffect
        // settings. The handler writes through the installed store before
        // marking; it makes no AD call and reads no fresh applied record.
        return handleNamedRestart(req, server.requestIP(req)?.address, {
          getPersonaConfig: () => personaConfig,
          isShuttingDown: () => shuttingDown,
          markIntentionallyStopped: markResumeIntentionallyStopped,
          getBinaryVersion: () => getClient().binaryVersion,
          getHandoffSettings: () => personaConfig!,
          isRetiredKey: key => retiredKeyReadingOf(key).recorded,
          unreportedResumeFallbackFor,
          handoffStore: retiredKeys,
          handoffOutcomeSink,
          now: Date.now,
          log: line => console.error(line),
        })
      }

      if (url.pathname === NAMED_RELAUNCH_ROUTE) {
        return handleNamedRelaunch(req, server.requestIP(req)?.address, {
          getPersonaConfig: () => personaConfig,
          isShuttingDown: () => shuttingDown,
          scheduleRestart: (key) => {
            const persona = getAppliedPersona(key)
            if (persona) scheduleRestart(key, persona.working_directory)
          },
        })
      }

      if (url.pathname === ABANDON_MESSAGE_ROUTE) {
        return handleAbandonMessage(req, server.requestIP(req)?.address, {
          getPersonaConfig: () => personaConfig, isUp: isPersonaUp, queue: deliveryQueue!,
          abandonHead: (key, seq) => deliveryEngines!.abandonHead(key, seq),
          log: line => console.error(line),
        })
      }

      if (url.pathname === MEMBERSHIP_READINESS_ROUTE) {
        return handleMembershipReadiness(req, server.requestIP(req)?.address, {
          getPersonaConfig: () => personaConfig, readiness: membershipReadiness!,
        })
      }

      // Only /mcp is the MCP endpoint — everything else is a 404
      if (url.pathname !== '/mcp') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32000, message: 'Not found' },
            id: null,
          }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        )
      }

      // --- Existing session: route by Mcp-Session-Id header ---
      const mcpSessionId = req.headers.get('mcp-session-id')
      if (mcpSessionId) {
        const entry = resolveTransportForRequest(req)
        if (entry === undefined) {
          // Unknown session ID
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              error: { code: -32001, message: 'Session not found' },
              id: null,
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        // entry is non-null here (null means init request, but we have a session ID)

        // Propagate peer port to registered sessions for tool call PID discovery
        if (entry !== null && 'personaKey' in entry) {
          const remoteAddr = server.requestIP(req) as { address: string; port: number } | null
          if (remoteAddr?.port) (entry as SessionEntry).peerPort = remoteAddr.port
        }

        // For GET requests (SSE streams), attach an abort listener to detect
        // client disconnections. The MCP SDK's onsessionclosed only fires on
        // explicit HTTP DELETE, so silent TCP/tmux kills are never detected
        // without this. When the signal aborts, look up the session by
        // mcpSessionId (not by entry state at attach time, since the session
        // may still be pending when the GET arrives but registered by abort time).
        if (req.method === 'GET') {
          server.timeout(req, 0)
          req.signal.addEventListener('abort', () => {
            // Look up the session at abort time — it may have been registered
            // after this GET request started (the SSE stream opens before
            // roots/list completes). Also guards against double-fire if
            // onsessionclosed already ran from an explicit DELETE.
            const pending = getPendingSession(mcpSessionId)
            if (pending) {
              void closePendingSession(mcpSessionId, pending.transport, pendingSessionCloseDeps)
              return
            }
            const key = unregisterByMcpSessionId(mcpSessionId)
            if (key) restartDisconnectedPersona(key, ' (SSE abort)')
          })
        }

        return (entry as NonNullable<typeof entry>).transport.handleRequest(req)
      }

      // --- Init request: no Mcp-Session-Id ---
      // Capture once; the SDK alone decides whether this request initializes a session.
      const personaHeader = captureMcpPersonaHeader(req)
      const { transport } = initPendingSession(personaHeader)
      return transport.handleRequest(req)
    },
  })

  // once the listener is up, record this process's PID and the
  // listener's bound port (the ephemeral one for a port-0 configuration),
  // before the PID file, so a `clear-latch` that finds a running PID finds
  // the record. A failed write is one line; the server keeps serving.
  try {
    writeServerPortRecord(SERVER_PORT_FILE, { pid: process.pid, port: httpServer.port ?? mcpPort })
  } catch (err) {
    console.error(serverPortWriteFailedLine(SERVER_PORT_FILE, describeThrownValue(err)))
  }
  writePidFile(PID_FILE)

  console.error(`[slack] MCP server listening on http://${mcpHost}:${mcpPort}/mcp`)
  console.error('')
  console.error('Save this to ~/.claude/slack-mcp.json:')
  console.error(JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: `http://${mcpHost}:${mcpPort}/mcp` } } }, null, 2))
  console.error('')
  console.error('Then launch Claude from a project directory with:')
  console.error(`  claude --mcp-config ~/.claude/slack-mcp.json`)
  console.error('')

  // scheduler acceptance goes directly to the shared queue.
  try {
    const cronLog = createCronLog(personaConfig.cron_log_path, { maxBytes: personaConfig.cron_log_max_bytes })
    const dispatcher = createCronDispatcher({
      accept: (key, input) => deliveryPreparation!.accept(key, input),
      cronLog,
      cronTablePath: personaConfig.cron_table_path,
      // Resolved against the applied persona config at each fire.
      resolveTarget: (target) => resolvePersonaTarget(personaConfig, target)?.key,
    })
    cronScheduler = createCronScheduler({
      dispatcher,
      cronLog,
      cronTablePath: personaConfig.cron_table_path,
    })
    cronScheduler.start()
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err)
    console.error(`[slack] Warning: cron scheduler failed to start — ${cause}`)
    cronScheduler = null
  }

  // Shared adapter: probes agent-director for the spawn's current state per
  // Event 6a and answers one of four readings: `pending`,
  // with the row's raw launch start when shown; `live` for another
  // live state; `dead` for a terminal state (ended, missing) or ErrSpawnNotFound;
  // `unknown` for every other status error, installation failure included,
  // and any state CSCB does not know. Only `dead` leads to a launch, with no kill;
  // the restart path hands `pending` to `deferPendingRow` and arms the
  // persona's retry timer on `unknown`; the health tick never counts
  // `pending` healthy and skips an `unknown` persona that tick. A configured
  // persona's own `pending` row with no launch start latches it instead and
  // reads `unknown`.
  const isSessionAliveAdapter = _buildIsSessionAliveAdapter(() => personaConfig)
  // the persona routing's lost-message row read is
  // this same instance, set before the start bring-up pass opens any
  // persona's connection.
  personaRowLiveness = isSessionAliveAdapter

  // Initialize restart module with library-backed adapters. Every key is a
  // persona key.
  initRestart({
    runningAgentProfile: runningAgentProfileOf,
    canRestart: canRelaunch,
    isSessionAlive: isSessionAliveAdapter,
    inspectUpgrade: buildRecoveryUpgradeInspector(),
    isSessionConnected: (key) => {
      const session = getSessionByPersona(key)
      return session?.connected === true
    },
    // the persona locates a `working` row's transcript (its
    reconnectSession: _buildReconnectSessionAdapter(getAppliedPersona, (key) => conflictLatch.isLatched(key), getAppliedPersona, { retryStoreBusy: true }),
    launchSession: async (key, _cwd, _sessionId, deadEvidence) => {
      if (!personaConfig) return false
      // Launches the applied persona with this key; false when there is none.
      // resume vs fresh is handled inside spawnForPersona (
      // collision-then-act). The cwd and session-id arguments from the legacy
      // restart deps are ignored — the persona carries its working directory
      // and AD owns the resume state, not CSCB. A persona that is not up is
      // skipped (neither success nor failure); a launch its UNAVAILABLE retry
      // timer was armed for is passed through as 'refused', which restart.ts
      // never counts. The escalate-dead verdict a
      // relaunch carries is passed on unchanged, into the ladder.
      return await launchSession(key, personaConfig, { canLaunch: canRelaunch, deadEvidence })
    },
    getRestartDelay: () => appliedConfig.session_restart_delay,
    isShuttingDown: () => shuttingDown,
    // The persona's restart-cap notice, built in the session
    // manager. reaching the cap also ends the persona's
    // unclassified-error episode silently; each step is isolated.
    // reaching the cap stops the persona's retry timer at
    // once, in either mode: a pending-only timer the counted launch failure
    // that reached the cap armed is not left until its first retry.
    onCapReached: (key) => {
      try {
        notifyRestartCapReached(key)
      } catch {
        /* isolated: the episode still ends */
      }
      try {
        unclassifiedErrors.end(key, UNCLASSIFIED_ERROR_END_CAPPED)
      } catch {
        /* isolated: the cap notice is unaffected */
      }
      try {
        retryTimers.stop(key, UNAVAILABLE_RETRY_STOP_CAPPED)
      } catch {
        /* isolated: the notice and the episode are unaffected */
      }
    },
    // a fired timer's work waits its turn behind any lifecycle
    // operation for the persona.
    serialize: personaLifecycle.run,
    // a restart run whose liveness reads `unknown`
    // (at its probe or re-probe) arms the persona's UNAVAILABLE retry
    // timer on the controller built above, with the read-error cause. An arm
    // while the timer is armed or running keeps its due time and wait count.
    armRetryTimer: (key) => {
      retryTimers.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_READ_ERROR })
    },
    // a restart run whose liveness reads
    // `pending` (its first probe or re-probe) hands the row, with its
    // launch start, to the `pending` deferral, awaited, whatever the
    // session's connection shows; nothing is reconnected, killed, launched or
    // counted. The deferral arms the persona's retry timer pending-only for a
    // covered row and sends a row that is not covered through the live-row
    // sequence. A configured persona's own `pending` row with no launch start
    // never reaches it: the probe latched the persona.
    // at a retry, a row the deferral reads gone lets the
    // restart work go on to its relaunch in the same run.
    deferPendingRow: async (key, reading) => deferPendingRow(key, reading.launchStartedAt),
    // a latched persona's restart work (a fired timer, a
    // retry, a human-triggered restart) makes no agent-director call.
    isLatched: (key) => conflictLatch.isLatched(key),
    // nor does the restart work of a persona held on
    // ErrInvalidFlags (no status, kill, send-keys, spawn or resume; nothing
    // recorded), and no restart timer is armed for it.
    isHeld: (key) => invalidFlagsHold.isHeld(key),
    // while the persona's live-row sequence runs, its
    // restart work (a fired timer, a retry, a human-triggered restart) makes
    // no agent-director call and answers sequence-waiting; the work asks
    // again wherever it asks the latch again and before its launch, and a
    // launch the sequence held answers sequence-waiting too.
    // when an old-life wait runs on the persona's own row, the gate also arms
    // its retry timer, since the wait launches no one.
    isLiveRowSequenceRunning: (key) => liveRowSequenceGate(key, 'runRestartWork'),
    // while an old life may still run in the applied
    // persona's working directory (a hold on its own row excepted), its
    // restart work (a fired timer, a retry, a human-triggered restart, the
    // lost-message trigger's included) makes no agent-director call: the
    // session manager's hold step records it as waiting, starts the hold's
    // wait and arms its retry timer, and the work answers sequence-waiting.
    isHeldForOldLife: (key) => {
      const persona = getAppliedPersona(key)
      return persona !== undefined && oldLifeHoldStep(persona, 'runRestartWork')
    },
    // each run's readings and verdicts feed the slow-recovery
    // count; nothing in the run changes because of it.
    slowRecovery,
  })

  // the
  // start sweep, before any spawn. One `list` reads every
  // `service=cscb` row in every state; foreign server rows and unlabelled
  // rows naming an unconfigured persona are kept without reads or effects.
  // Over the admitted rows, before
  // any kill, the latch pass (a latched persona's own row and every row
  // labelled with it are left unkilled) and one batch record of the keys of
  // rows naming a persona absent from the applied config as retired. Each
  // remaining live row naming an absent persona, or with an instance ID
  // other than `cscb_<key>` or a `cwd` other than the persona's working
  // directory, and each live row with no `persona` label (a pre-persona row,
  //), is killed with the result checked; a finished row is never
  // killed, and no row is deleted: pre-persona and absent-persona rows are
  // kept and never resumed until agent-director's `expire` removes them. One
  // findMissing run follows the kills, and one summary line ends the sweep.
  // The sweep reads `shuttingDown` live through its shutdown query: once a
  // shutdown has begun (a version re-check's stop) it makes no
  // further agent-director call and changes no agent-director row.
  // No sweep once a shutdown has begun.
  if (shuttingDown) return
  try {
    await reconcileOrphans(personaConfig, KILL_RETRY_SYSTEM_CLOCK, () => shuttingDown, handoffOutcomeSink)
  } catch (err) {
    console.error(`[slack] Warning: orphan reconciliation failed: ${describeThrownValue(err)}`)
  }

  // preventative JSONL-persistence safeguard. Detect non-persistent
  // storage directories (Layer 1) and AD-reported transcript references
  // (Layer 2), before startupSessionManager
  // runs the resume path, which on ErrJsonlMissing brings the persona up fresh
  // by a reuse spawn of the same id.
  // Runs over the applied personas. Awaited but wrapped so a rejection can
  // never kill startup. Its notices go through the per-persona notifier, which
  // only logs them in dry run.
  // It makes agent-director `get` calls: none once a shutdown has begun
  //.
  if (shuttingDown) return
  try {
    await runJsonlPersistenceSafeguard(personaConfig, personaNotifier.notify, { isShuttingDown: () => shuttingDown })
  } catch (err) {
    console.error(`[slack] Warning: jsonl-persistence safeguard failed — continuing: ${describeThrownValue(err)}`)
  }

  // Migration only: remove old managed entries before starting bots. Each
  // launch also retries cleanup, including config directories added by reload.
  if (shuttingDown) return
  const legacyHookPersonas = personaConfig.personas.filter(isSupportedPersona)
    .filter(persona => agentProfileFor(persona.agent).maintenance.retiredStopHookCleanup)
  if (legacyHookPersonas.length > 0) {
    removeLegacyReplyHooks(legacyHookPersonas.map(persona => persona[agentProfileFor(persona.agent).agentFolder.settingKey]))
  }

  // bring each applied persona up — one persona-start line,
  // the local credentials check (skipped in dry run), the working-directory
  // check, Slack validation and connection through the manager, then, for
  // each persona that is up, the launch (spawnForPersona: fresh spawn or
  // collision handling). The pass returns once every persona is
  // up, broken or retrying; a broken or retrying persona is logged, never
  // posted about, and a retrying one is launched later from its own retry.
  // it does not wait out a launch that is waiting for a `working` row
  // to settle (up to 10 min): that launch goes on in the background, in
  // flight, so one stuck persona does not hold up the health check and the
  // detection tick for the others.
  // A launch failure raises a notice to the persona's destination. The
  // server stays up. The pass is the reload controller's start bring-up
  // (startupSessionManager over the applied set and the bring-up controller),
  // so it runs exactly the applied persona set.
  // No bring-up (no Slack connection, no launch) once a shutdown has begun.
  if (shuttingDown) return
  try {
    await reload.runStartBringUp()
  } catch (err) {
    console.error(`[slack] Warning: session startup failed — continuing: ${describeThrownValue(err)}`)
  }

  // shutdown() stops the health check and the detection tick; neither is
  // started after it has begun.
  if (shuttingDown) return

  // Startup reports include keys withheld from bring-up by retirement review.
  const sharedStateKeys = personaConfig.personas.map(persona => persona.key)
  if (reload.repairActivated()) sharedStateReporting.repairActivated(sharedStateKeys)
  sharedStateReporting.checkAll(sharedStateKeys)

  // Initialize and start the health-check poller.
  initHealthCheck({
    runningAgentProfile: runningAgentProfileOf,
    hasDeliveryReceiptSinceMcpConnected,
    isSessionAlive: isSessionAliveAdapter,
    isReconnectDeferred: key => !!deliveryLifecycle?.deferred(key),
    inspectUpgrade: buildRecoveryUpgradeInspector(),
    // same connectedness adapter wired into initRestart above
    // (registry entry with connected === true). Lets the tick notice
    // alive-but-disconnected rows and route them to scheduleRestart.
    isSessionConnected: (key) => {
      const session = getSessionByPersona(key)
      return session?.connected === true
    },
    isRestartPendingOrActive,
    isLaunchInFlight: isPersonaWorkInFlight,
    // a latched persona is still read, but the tick
    // makes no attempt for it.
    isLatched: (key) => conflictLatch.isLatched(key),
    // so is a persona held on ErrInvalidFlags.
    isHeld: (key) => invalidFlagsHold.isHeld(key),
    // a persona held off on its `tmux-unavailable` outage that
    // the tick does not find healthy, with no retry timer on the controller
    // built above (a retry can stop with the flag still raised), gets one
    // armed with the ENVIRONMENT cause, the outage's own class; its stop
    // checks end it with no agent-director call for a persona not up.
    isRetryArmed: (key) => retryTimers.isArmed(key),
    armRetryTimer: armEnvironmentRetryTimer,
    // with session_restart_delay 0 scheduleRestart does nothing, so an
    // alive persona the tick would reconnect gets the not-connected notice
    // (once per episode, for a disconnected session)
    // instead of being left down silently; the episode ends when the tick
    // finds it deliverable again.
    isAutoRestartDisabled: () => appliedConfig.session_restart_delay === 0,
    notifyNotConnected: (key, cause) => cause === 'agent-managed' ? notifyAgentManagedNotConnected(key) : notifyDisconnectedWithAutoRestartDisabled(key),
    endNotConnectedEpisode: forgetNotConnectedEpisode,
    // a tick that finds the persona `live`, connected and with
    // its stream ends its tmux-unresponsive condition, with that reading.
    endTmuxUnresponsive: (key) => {
      tmuxUnresponsive.end(key, TMUX_UNRESPONSIVE_END_TICK, LIVENESS_LIVE)
    },
    // the same tick resets the persona's slow-recovery count
    // (the tracker built above), leaving an open episode open; the reset
    // logs only when the count was above 0.
    resetSlowRecoveryCount: (key) => {
      slowRecovery.noteHealthy(key)
    },
    // each tick body ends with the condition's onset check,
    // after all of its per-persona work, for every condition whose first
    // refusal precedes the tick's start, read on the notice episodes' clock
    // (the one the first refusal's time comes from).
    now: () => noticeEpisodes.clock.now(),
    onTickEnd: (tickStartedAt) => tmuxUnresponsive.onsetAtTick(tickStartedAt),
    isAtCap: (key) => backoffIsAtCap(key, RESTART_FAILURE_CAP),
    statRoute: _buildStatRouteImpl(),
    scheduleRestart,
    isShuttingDown: () => shuttingDown,
    // One entry per applied persona that is up: key → working directory. A
    // broken or retrying persona (or one whose connection is not serving) is
    // left out, so the tick never touches it; it joins once it is up.
    getPersonas: () => (personaConfig ? buildPersonaWorkList(personaConfig, canRelaunch) : {}),
  })

  // INVARIANT: Health check starts only after startupSessionManager() returns.
  // By then every start launch has settled, or is still waiting in the
  // background for a `working` row: such a launch stays in flight, and the
  // tick makes no attempt for a persona with work in flight
  // (`isPersonaWorkInFlight`), though it still reads it.
  // Do not move this call earlier in the startup sequence.
  startHealthCheck(personaConfig.health_check_interval)

  // INVARIANT: the reload detection tick starts only after the
  // start bring-up pass returns, like the health check; the controller arms
  // nothing before that, so every persona's bring-up has read its credentials
  // (a launch still waiting in the background for a `working` row does
  // not hold it up; a teardown of that persona waits for its launch).
  // Every 5 s it compares config.json (and, outside dry
  // run, the credentials files it references) with what is applied and keeps
  // config.json.pending in step, and applies a change the operator confirmed.
  reload.startDetection()
  // Fix accepted-only items with the clients available after bring-up, including retained keys.
  await deliveryPreparation?.recover()
}

if (import.meta.main) {
  scrubProcessEnv()
  main().catch((err) => {
    console.error('[slack] Fatal:', err)
    process.exit(1)
  })
}
