import { cscbServerLabelValue } from '../../src/persona-identity.ts'
import { _resetCscbServerLabelValue, setCscbServerLabelValue } from '../../src/session-manager.ts'
import { CLAUDE_PROFILE, agentProfileFor, isSupportedAgent } from '../../src/agent-profiles.ts'
import { isSupportedPersona, isRefusedPersona, resolveRealPath, channelModeOf, parsePersonaConfigBytes, DM_DESTINATION, MAX_RELOAD_FILE_BYTES, replySettingsOf, type Persona, type PersonaFields, type PersonaConfig, type PersonaConfigFs, type PersonaInput, type ReplySettings, MCP_SERVER_NAME } from '../../src/config.ts'
import { supportedPersonaFor, makePersona } from './persona-config.ts'
import { buildChangePlan, reviewedChannelLine, DESTRUCTIVE_PREFIX, PENDING_PREVIEW_TITLE, type FactUnknown, type InPlaceSetting } from '../../src/reload-plan.ts'
import { reviewIntentLine, buildReviewRequest, composeReviewRequest, REVIEW_REQUEST_SUFFIX, type ReviewRequest, type OperatorAssignment } from '../../src/reload-request.ts'
import { createChannelMembership, type ChannelMembership } from '../../src/channel-membership.ts'
import { createMembershipScanner, membershipConnectionListener, type MembershipScanner } from '../../src/channel-membership-scan.ts'
import { createDeliveryQueue, type AcceptedInput, type QueueAcceptResult, type QueueItem, type QueueEvent, type DeliveryQueueOptions } from '../../src/delivery-queue.ts'
import { createDeliveryPreparation } from '../../src/delivery-intake.ts'
import { createMemoryHoldResolver, type MemoryHoldResolver, type MemoryHoldEvent, type MemoryHoldMode } from '../../src/memory-holds.ts'
import { createPostHoldResolver, type PostHoldResolver, type PostHoldEvent, type StoredPostHold } from '../../src/post-holds.ts'
import { createDeliveryReporting, createQueuedRestorationListener } from '../../src/delivery-notices.ts'
import { createOriginalConversationPoster } from '../../src/notice-correction.ts'
import { setDeliveryLifecycle, _resetConfiguredPersonaQuery, _resetFindMissingMemo, _resetInFlightLaunches, _resetInvalidFlagsHold, _resetLiveRowSequenceRegistry, _resetOldLifeHolds, _resetOldLifeWaitBindings, _resetRetiredKeyStore, _resetSpawnHomeDir, _setSpawnHomeDir, buildLiveRowSequenceDeps, checkLaunchConfigDir, createOldLifeHoldEndRetry, forgetOldLifeWaits, isLiveRowSequenceRunning, isOwnRowOldLifeHeld, oldLifeHeldDirectory, personaRetryBlockCause, killPersonaInstanceForTeardown, launchSession, oldLifeHoldStep, personaConfigDirLabelValue, setConfigDirUnresolvableHook, setConfiguredPersonaQuery, setConflictLatch, setInvalidFlagsHold, setLiveRowSequenceRegistry, setOldLifeHolds, setOldLifeWaitBindings, setRetiredKeyStore, setSessionNotifier, SPAWN_ACTION_FRESH_RETIRED, spawnForPersona, startLiveRowSequence, stopLiveRowSequence, waitsOnKillFailedHold, whenLaunchSettled, type SpawnPersonaResult, setSystemPromptPreparer, setDeliveryPersonaLookup, setPersonaEligibilityQuery } from '../../src/session-manager.ts'
import { createThreadMemory, type ThreadMemory, type ThreadMemoryEvent, type ThreadMemoryOptions } from '../../src/thread-memory.ts'
import { createThreadMemorySeal, type ThreadMemorySeal, type ThreadMemorySealEvent, type ThreadMemorySealOptions } from '../../src/thread-memory-seal.ts'
import { createThreadMemoryRetries, type ThreadMemoryRetries, type ThreadMemoryRetryEvent } from '../../src/thread-memory-retry.ts'
import { createThreadMemoryReporting, buildThreadMemorySealNotSavedLine } from '../../src/thread-memory-reports.ts'
import { createSharedStateReporting } from '../../src/shared-state-reports.ts'
import { recoverQueuedJoins } from '../../src/thread-join-recovery.ts'
import { createOwnPostJoins, createOwnPostObserver, ownPostChoice, ownPostEligibility, ownPostStampState, pendingOwnPostViews, type OwnPostJoins, type OwnPostEvent } from '../../src/own-post.ts'
import { createOwnPostLookups, type OwnPostLookups, type OwnPostLookupEvent } from '../../src/own-post-lookup.ts'
import { assertSendable as libAssertSendable } from '../../src/lib.ts'
import { threadJoin } from './thread-memory.ts'
import { createDeliveryEngines, createDeliveryLifecycle, DELIVERY_ROW_POLL_MS, type DeliveryEngineEvent, type DeliveryEngines, type DeliveryLifecycle } from '../../src/delivery-engine.ts'

import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import {
  durableUnlinkSync,
  DurableUnlinkUnsyncedError,
  durableWriteFileSync,
  type DurableWriteFs,
} from '../../src/atomic-write.ts'
import {
  createChannelDeliveryStore,
  type ChannelDeliveryStore,
} from '../../src/channel-delivery.ts'
import {
  DEFAULT_WORKING_DIRECTORY_FS,
  checkPersonaConfigDir,
  type PersonaBringUpFs,
  type WorkingDirectoryFs,
} from '../../src/persona-bringup.ts'
import {
  createNotUpSessionDropper,
  createPersonaBringUpController,
  describePersonaNotUp,
  isCredentialsBroken,
  type PersonaBringUpController,
  type PersonaBringUpOutcome,
  type PersonaBringUpResultSummary,
  type PersonaBringUpState,
  type PersonaCredentialsChangeResult,
} from '../../src/persona-bringup-controller.ts'
import {
  credentialsDigest,
  DEFAULT_CREDENTIALS_FS,
  PersonaSlackTokens,
  readCredentialsFile,
  type CredentialsDigest,
  type CredentialsFs,
} from '../../src/persona-credentials.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ErrorCode, McpError, type JSONRPCResponse, type JSONRPCError } from '@modelcontextprotocol/sdk/types.js'
import { type MakeTemplateParams, type SendKeysParams, type SpawnParams } from 'agent-director'

import { _resetAckTracker, consumeAck, createDeliveryAckCallback, createQueuedAckCallback, forgetPersonaAcks } from '../../src/ack-tracker.ts'
import { _resetReactionsInForce, forgetReactionsInForce, reactionsInForceOf, recordReactionsInForce } from '../../src/persona-reactions.ts'
import { resetClientForTests, setClientForTests } from '../../src/agent-director-client.ts'
import { createLaunchPromptPreparer, operatorPromptFileProblem } from '../../src/bot-system-prompt.ts'
import { bindConflictNotice, createConflictLatch, type ConflictLatch } from '../../src/conflict-latch.ts'
import { createKillFailureAlerts, createPersonaEpisodes, type KillFailureAlerts } from '../../src/persona-episodes.ts'
import { bindInvalidFlagsHoldSetReaction, createInvalidFlagsHold, type InvalidFlagsHold } from '../../src/invalid-flags-hold.ts'
import {
  LIVE_ROW_SEQUENCE_ENTRY_KILL,
  LIVE_ROW_START_STARTED,
  LIVE_ROW_STOP_TEARDOWN,
  createLiveRowSequenceRegistry,
  type LiveRowSequenceOutcome,
  type LiveRowSequenceRegistry,
} from '../../src/live-row-sequence.ts'
import { KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN, KILL_FAILURE_CONTEXT_RECOVERY } from '../../src/kill-failure-alert.ts'
import { AGENT_DIRECTOR_DEAD_STATES } from '../../src/liveness-reading.ts'
import {
  UNAVAILABLE_RETRY_AGAIN_LAUNCH_FAILED,
  UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD,
  UNAVAILABLE_RETRY_RUN_NOW_HOLD_ENDED,
  UNAVAILABLE_RETRY_STOP_HELD,
  UNAVAILABLE_RETRY_STOP_LATCHED,
  UNAVAILABLE_RETRY_STOP_NOT_APPLIED,
  UNAVAILABLE_RETRY_STOP_NOT_UP,
  UNAVAILABLE_RETRY_STOP_RECOVERED,
  UNAVAILABLE_RETRY_STOP_SHUTDOWN,
  UNAVAILABLE_RETRY_STOP_TORN_DOWN,
  createUnavailableRetryController,
  retryBlockAgainReason,
  runDetachedRecoveryAttempt,
  sequenceWaitingAgainReason,
  type UnavailableRetryController,
  type UnavailableRetryOutcome,
} from '../../src/unavailable-retry.ts'
import { personaInstanceId, personaKey, renderPersonaRef } from '../../src/persona-identity.ts'
import { createPersonaEventRouter } from '../../src/persona-event-router.ts'
import { createPersonaLifecycle, forgetPersonaState, type PersonaLifecycle } from '../../src/persona-lifecycle.ts'
import { createPersonaRouting, type SlackAck } from '../../src/persona-routing.ts'
import { createPersonaSerializer } from '../../src/persona-serializer.ts'
import {
  composePersonaStatusListeners,
  createPersonaClientLookup,
  createPersonaIdentityLookup,
  createPersonaRelaunchGate,
  createPersonaUpFlushListener,
  createPersonaUpPredicate,
} from '../../src/persona-start.ts'
import { _resetOutageState, initOutageState } from '../../src/outage-state.ts'
import { cancelRestartTimer, type LaunchSessionResult } from '../../src/restart.ts'
import {
  _resetRegistry,
  createSessionServer,
  decideSessionAdmission,
  dropPersonaSession,
  getSessionByPersona,
  registerSession,
  type SessionEntry,
  type SessionToolDeps,
} from '../../src/registry.ts'
import type { ApplyBringUpOptions, ApplyStepSlots, InPlaceApplyInput } from '../../src/reload-apply.ts'
import { composePendingFile, parsePendingFingerprint } from '../../src/reload-fingerprint.ts'
import {
  configInEffect,
  createReloadController,
  RELOAD_INVALID,
  RELOAD_PREVIEW,
  reloadFilePaths,
  type ReloadController,
  type ReloadControllerDeps,
  type ReloadFilePaths,
  type ReloadLifecycleOps,
  type ReloadStartOutcome,
  type ReloadTick,
  type ReloadTickDriver,
} from '../../src/reload.ts'
import { createHandoffOutcomeSink, HANDOFF_OUTCOME_LOG_FILE_NAME } from '../../src/handoff-outcome.ts'
import {
  createOldLifeHoldSet,
  loadRetiredKeyStore,
  retiredKeysPath,
  type OldLifeHoldSet,
  type RetiredKeyStore,
} from '../../src/retired-keys.ts'
import {
  cannedGetResult,
  cannedStatusResult,
  errInstanceIdCollision,
  errSpawnNotFound,
  holdFindMissing,
  holdSpawns,
  makeStubCallLog,
  makeStubClient,
  SAMPLE_LAUNCH_START_DEFAULT,
  type CannedGetResult,
  type FindMissingHold,
  type SpawnHold,
  type StubCallLog,
  type StubClientOptions,
} from './agent-director-stub.ts'
import { readChannelDeliveryRecord, type ChannelDeliveryRecord } from './channel-delivery.ts'
import { sharedChannelPath } from './shared-channels.ts'
import { initialSharedChannelState, serializeSharedChannelState } from '../../src/shared-channels.ts'
import {
  APP_TOKEN_PREFIX,
  BOT_TOKEN_PREFIX,
  fakeToken,
  LEAK_SENTINEL,
  writeCredentialsFile,
  writtenFile,
  type CredentialsOverrides,
  type WrittenFile,
} from './credentials.ts'
import { createFakeClock, type FakeClock } from './fake-clock.ts'
import { durableIo } from './durable-io.ts'
import { makeManualInterval } from './permission-relay-harness.ts'
import { makeFifo as makeFifoAt, mkfifoAvailable } from './fifo.ts'
import { makeConnectionHarness, type ConnectionHarness } from './persona-connection-harness.ts'
import { makeNotifierStack } from './persona-notifier.ts'
import { makeSessionServer, makeTransport, type ChannelNotification } from './persona-routing-harness.ts'
import {
  INITIAL_CREDENTIALS,
  type EnvelopeOverrides,
  type SlackEvent,
  type StubSlack,
  type StubSlackFactory,
  type StubSlackOptions,
  type StubSlackScript,
  type StubWebCall,
  type WebApiOutcome,
} from './slack-stub.ts'
import { appendTranscript, endedTurn, promptEntry, replyEntry, writeTranscript } from './working-row-panes.ts'

// ---------------------------------------------------------------------------
// Scripted Slack outcomes for a start
// ---------------------------------------------------------------------------

/**
 * `opts.slack` scripts that put a persona in each held-content state at the
 * start (pass under the persona's name, e.g. `{ slack: { bravo:
 * SLACK_UNREACHABLE } }`). Unscripted, a persona with a valid credentials
 * file and working directory comes up (`up`).
 *
 * - `SLACK_UNREACHABLE`: every `auth.test` fails with a network error, so the
 *   persona ends `retrying` and stays so however far `run.clock` advances;
 * - `SLACK_AUTH_REJECTED`: `auth.test` answers `invalid_auth` (a named auth
 *   error), so the persona ends `broken` with its credentials held.
 *
 * Either way the bring-up read the credentials file, so the persona holds
 * its digest (`run.bringUps.credentialsDigest(key)`).
 */
export const SLACK_UNREACHABLE: StubSlackOptions = Object.freeze({
  authTest: Object.freeze(Array.from({ length: 1_000 }, () => ({ kind: 'network' as const }))),
})

/** See `SLACK_UNREACHABLE`. */
export const SLACK_AUTH_REJECTED: StubSlackOptions = Object.freeze({
  authTest: Object.freeze([{ kind: 'platform' as const, error: 'invalid_auth' }]),
})

/**
 * Whether `mkfifo` is available here (probed once; the shared FIFO helper's
 * check). Guard a real-FIFO case with `test.skipIf(!mkfifoAvailable())`, the
 * reason in the test name.
 */
export { mkfifoAvailable }

// ---------------------------------------------------------------------------
// Manual tick driver
// ---------------------------------------------------------------------------

/**
 * A `ReloadTickDriver` driven by the test. Like the production driver it is
 * single-use: the first `start` arms the tick; a later `start`, or a `start`
 * after `stop`, is counted but arms nothing.
 */
export interface ManualTickDriver extends ReloadTickDriver {
  /** Every `start` call, armed or not. */
  readonly startCalls: number
  /** Every `stop` call. */
  readonly stopCalls: number
  /** A tick is registered and the driver is not stopped. */
  readonly armed: boolean
  /** Ticks run so far through `tick` / `ticks`. */
  readonly ticksRun: number
  /** Run the armed tick once and wait until it settles (after any tick still running). Throws if nothing is armed. */
  tick(): Promise<void>
  /** Run `n` ticks one after another, each settled before the next. */
  ticks(n: number): Promise<void>
}

/** Build a manual tick driver; see `ManualTickDriver`. */
export function createManualTickDriver(): ManualTickDriver {
  let registered: ReloadTick | undefined
  let stopped = false
  let startCalls = 0
  let stopCalls = 0
  let ticksRun = 0
  let last: Promise<void> = Promise.resolve()

  const driver: ManualTickDriver = {
    start(tick) {
      startCalls++
      if (registered === undefined && !stopped && startCalls === 1) registered = tick
    },
    stop() {
      stopCalls++
      stopped = true
      registered = undefined
    },
    get startCalls() {
      return startCalls
    },
    get stopCalls() {
      return stopCalls
    },
    get armed() {
      return registered !== undefined
    },
    get ticksRun() {
      return ticksRun
    },
    tick() {
      const tick = registered
      if (tick === undefined) {
        return Promise.reject(new Error('reload-harness: no tick is armed (the driver was never started, or was stopped)'))
      }
      ticksRun++
      const run = last.then(() => tick())
      last = run.catch(() => undefined)
      return run
    },
    async ticks(n) {
      for (let i = 0; i < n; i++) await driver.tick()
    },
  }
  return driver
}

// ---------------------------------------------------------------------------
// Lifecycle recorder
// ---------------------------------------------------------------------------

/** A per-persona lifecycle call the recorder saw. */
export type ReloadLifecycleOp = 'bring-up' | 'launch' | 'teardown' | 'reconnect' | 'update-in-place'

/**
 * What caused it: the start pass (`start`), the bring-up controller's own
 * retry (`retry`, launches only), a lifecycle op the controller called for
 * one persona (`apply`), the restart module's launch (`restart`, launches
 * only, `run.relaunch`), or a retry of the run's UNAVAILABLE retry timer
 * (`unavailable-retry`, launches only, with `opts.realLaunch`; see
 * `run.retryTimers`).
 */
export type ReloadLifecycleVia = 'start' | 'retry' | 'apply' | 'restart' | 'unavailable-retry'

/** One lifecycle call, in call order. Holds no token. */
export interface ReloadLifecycleRecord {
  readonly op: ReloadLifecycleOp
  readonly key: string
  readonly via: ReloadLifecycleVia
  /** Bring-up only: the controller's summary, set once the bring-up resolved. */
  result?: PersonaBringUpResultSummary
  /** In-place update only: the changed settings the controller passed (`InPlaceApplyInput.settings`), in its order. */
  readonly settings?: readonly InPlaceSetting[]
  /**
   * Apply bring-up only, and only when set: the step-5 recovery bring-up of a
   * persona broken by its credentials whose credentials file changed (the
   * controller passed `{ recovery: true }`). Absent for an
   * added persona's bring-up, so its record compares as before.
   */
  readonly recovery?: true
  /** Reconnect only: how the credentials change settled (its first attempt), set once it resolved. */
  change?: PersonaCredentialsChangeResult
  /**
   * Launch only, with `opts.realLaunch`: what the real launch path
   * (`spawnForPersona`) did, set once it resolved (`spawned`, `resumed`,
   * `reconnected`, `deferred`, `failed`, …; `fresh-retired`,
   * `SPAWN_ACTION_FRESH_RETIRED`, for a recorded retired key's reuse that
   * began its new life). Absent for a recorded-only launch.
   */
  action?: SpawnPersonaResult['action']
  /**
   * Launch via `restart` only (`run.relaunch`): what the restart module's
   * `launchSession` answered (`true`, `false`, `'skipped'` when the
   * relaunch gate refused it or the launch was deferred, or `'refused'` when
   * the launch's UNAVAILABLE retry timer owns the persona),
   * set once resolved.
   */
  restart?: LaunchSessionResult
}

export interface ReloadLifecycleRecorder {
  /** The lifecycle operations the reload controller receives. */
  readonly ops: Required<ReloadLifecycleOps>
  /** Every per-persona call, in call order. */
  readonly records: readonly ReloadLifecycleRecord[]
  /** The applied configuration of each `startBringUp` call, in order. */
  readonly startPasses: readonly PersonaConfig[]
  /** The records of one op, in call order. */
  of(op: ReloadLifecycleOp): ReloadLifecycleRecord[]
  /** The persona keys of one op's records, in call order. */
  keys(op: ReloadLifecycleOp): string[]
  /** The outcome of the persona's latest resolved bring-up record; undefined if none resolved. */
  outcome(key: string): PersonaBringUpOutcome | undefined
  /** The failure classes of the persona's latest resolved bring-up record (credentials, directory, Slack order). */
  classes(key: string): string[]
  /**
   * Keep the next start pass from resolving (after its bring-ups and
   * launches) until the returned function is called, or make it reject with
   * `err` once its `fail(err)` is called.
   */
  holdStartPass(): StartPassHold
  /**
   * Gate the next apply-time call of `op` (`teardown`, `update-in-place`,
   * `reconnect` or `bring-up`) for the persona `key`: the call is recorded and its `start`
   * timeline entry made when it arrives, then it waits, its body not yet run,
   * until `gate.release()` (the body runs) or `gate.fail(err)` (the call
   * rejects with `err` and its body never runs). Call `fail` before the call
   * arrives to make it reject at once. Other personas' calls are not held.
   */
  hold(op: LifecycleGateOp, key: string): LifecycleGate
  /**
   * The apply-time `teardown`, `update-in-place`, `reconnect` and `bring-up`
   * calls (a recovery bring-up included) in the
   * order they started and settled (`start`, then `settled` or `rejected`),
   * across personas and steps 2–5, so step order is asserted without timing.
   * A held call's `start()` comes when it arrives, its
   * `settled` after its body ran. Start-pass bring-ups are not here.
   */
  readonly timeline: readonly LifecycleTimelineEntry[]
}

/** A per-persona apply-time lifecycle call a test can hold (`run.lifecycle.hold(op, key)`). */
export type LifecycleGateOp = 'teardown' | 'update-in-place' | 'reconnect' | 'bring-up'

/** `run.lifecycle.hold(op, key)`'s handle. */
export interface LifecycleGate {
  /** Resolves once the held call arrived (its record and `start` entry made). */
  readonly entered: Promise<void>
  /** Let the held call run its body. */
  release(): void
  /** Make the held call reject with `err`, its body never run. */
  fail(err: Error): void
}

/** One entry of `run.lifecycle.timeline`. Holds no token. */
export interface LifecycleTimelineEntry {
  readonly op: LifecycleGateOp
  readonly key: string
  readonly phase: 'start' | 'settled' | 'rejected'
}

export interface RealLifecycleComposition {
  /** The existing composed Template call, exposed for a controllable write gate. */
  readonly client: Pick<ReturnType<typeof makeStubClient>, 'makeTemplate'>
  /** The composition the recorder's `teardown`, `updateInPlace`, `reconnectCredentials` and `bringUp` call. */
  readonly lifecycle: PersonaLifecycle
  /** Every agent-director verb call, by verb (`killCalls`, `deleteCalls`, …). */
  readonly agentDirector: StubCallLog
  /**
   * The agent-director `kill` calls in call order, as `kill <instance ID>`
   * (one per try of a teardown's bounded retry). No CSCB path deletes a row
   * a `delete` call would show here too, as
   * `delete <instance IDs>`, and leave the row as it was.
   */
  readonly agentDirectorOrder: readonly string[]

  readonly calls: ReadonlyArray<readonly [string, string]>
  /**
   * Every agent-director call the stub received, in call order, with what a
   * test needs of it (see `AgentDirectorCall`): the teardown kill's tries and
   * the `status` reads between them, any `makeTemplate` (no apply makes one), and with `opts.realLaunch` the launch
   * path's spawn, get, resume, status and the rest. Their full params are on
   * `agentDirector` by verb.
   */
  readonly agentDirectorCalls: readonly AgentDirectorCall[]
  /**
   * The persona's instance calls (`spawn`, `resume`, `kill`, and a `delete`,
   * which no CSCB path makes, of `cscb_<key>`) among `agentDirectorCalls`, in
   * order, with their results (a teardown's kill is one `kill` per try):
   * a relaunch from an `ended` row with an old `config_dir` label reads
   * spawn (`ErrInstanceIdCollision`), then a reuse spawn of the same id
   * (`reuse` set, `ok`), with no delete; one with the current label spawn
   * (`ErrInstanceIdCollision`), resume (`ok`).
   */
  instanceCallsOf(name: string): AgentDirectorCall[]
  /**
   * Hold every `find-missing` call the stub gets from now on until the case
   * settles it (the stub's `holdFindMissing`): with `opts.realLaunch`, a
   * live-row sequence's run (`run.startSequence`) stays outstanding while
   * the case drives an apply. The case releases every held
   * call before the harness's cleanup.
   */
  holdFindMissing(): FindMissingHold
  /**
   * Hold every `spawn` the stub gets from now on whose instance ID satisfies
   * `shouldHold` until the case settles it (the stub's `holdSpawns`); a
   * released spawn then acts on the row table as any spawn that went through.
   * A spawn the row table answers with a collision never reaches the stub,
   * so it is never held. The case releases every held spawn before the
   * harness's cleanup.
   */
  holdSpawns(shouldHold: (id: string) => boolean): SpawnHold
  /**
   * Every entry the run's kill-failure alerts wrote through their log-only
   * route (production's `recordStartupError`: the server log and
   * `startup-errors.log`), in order, as its class label and entry text: a
   * persona teardown's alert is one
   * `persona-teardown-notice` (ordinary) or `persona-kill-survivor` entry.
   * Unless `opts.oldLifeWait` is `false`, the old-life wait's entries join them: its
   * kill-failure alerts (`persona-kill-failed`, `persona-kill-survivor`)
   * and its startup-errors recorder's (`persona-teardown-notice` "during
   * the wait"). Nothing on this route reaches Slack.
   */
  readonly killFailureEntries: ReadonlyArray<{ readonly classLabel: string; readonly entry: string }>
}

/**
 * One agent-director call in `run.composition.agentDirectorCalls`. Holds no
 * token. `id` is the instance ID (`cscb_<key>`) for a per-instance verb.
 * A `spawn` also carries its `cwd`, the `CLAUDE_CONFIG_DIR` of its spawn
 * environment (undefined when absent), its `config_dir` label value
 * (undefined when absent) and `reuse`: true for a reuse spawn of the same id
 * (`reuse_finished`), false for a plain spawn. `result` is set once the call settled: `'ok'`, or
 * the rejection's agent-director error name (`ErrInstanceIdCollision` for
 * the ladder's optimistic spawn that met a row, `ErrSpawnNotFound`, …) or
 * error name. A spawn that created an instance is `{ verb: 'spawn', result:
 * 'ok' }`.
 */
export interface AgentDirectorCall {
  readonly verb: string
  readonly id?: string
  readonly cwd?: string
  readonly claudeConfigDir?: string
  readonly configDirLabel?: string
  /** A spawn only: true for a reuse spawn (`reuse_finished: true`), false for a plain spawn. */
  readonly reuse?: boolean
  /** A spawn only: the Agent and template it named. */
  readonly agent?: string
  readonly template?: string
  result?: string
}

/** How a rejected agent-director call is named in `AgentDirectorCall.result`. */
function errorName(err: unknown): string {
  const errName = (err as { errName?: unknown } | undefined)?.errName
  if (typeof errName === 'string') return errName
  return err instanceof Error ? err.name : 'thrown'
}

/**
 * A persona's agent-director row in the harness's row table (shared by every
 * run, as agent-director's store outlives a server restart). With
 * `opts.realLaunch`, a plain spawn creates the row (`waiting`, the spawn's
 * `cwd` and labels; `pending` for a spawn `opts.leaveSpawnsPending` picks) and
 * collides with any row there; a reuse spawn of the same id
 * (`reuse_finished`) replaces an `ended` or `missing` row with a new life
 * (`waiting`, the reuse's `cwd` and labels), creates a missing one, and
 * collides with a live row; a resume sets it `waiting` and a kill that
 * succeeds `ended`, and a failed kill leaves it as it was. Nothing removes a
 * row: no CSCB path deletes one, so a torn-down persona's
 * row is kept, `ended`. `get` answers it and `status` its state (a `working`
 * row answers `waiting`, its turn over), a `pending` row's with its launch
 * start; in a delivery run (`opts.delivery`), `get` also answers the row's
 * life's session and transcript (`h.conversationOf`). `h.seedRow` sets or
 * changes it.
 */
export interface AgentDirectorRow {
  readonly state: string
  readonly cwd: string
  /**
   * The row's own Agent, as agent-director keeps it: the `agent` of the spawn
   * that started its life (a resume keeps it), or the seeded one. Never
   * taken from the configuration applied later, so an old row keeps the
   * Agent its Conversation ran on.
   */
  readonly agent: string
  /** Historical Conversation, when explicitly seeded; survives resume and CSCB-only restarts. */
  readonly sessionId?: string
  /** Scratch transcript belonging to that Conversation, never replaced on reconnect. */
  readonly transcriptPath?: string
  /** The row's labels (`service`, `persona`, `config_dir`, …). */
  readonly labels: Readonly<Record<string, string>>
  /** A `pending` row's launch start (`launch_started_at`); absent for a row in any other state, or a `pending` row with none. */
  readonly launchStartedAt?: string
}

/** `h.seedRow`'s fields; each one given replaces the row's. */
export interface AgentDirectorRowSeed {
  /** `ended` (the default for a new row), `missing`, `waiting`, `working`, … */
  state?: string
  cwd?: string
  /** The row's own Agent; a new row's defaults to the seeded persona's (its Agent when the row was written). */
  agent?: string
  sessionId?: string
  transcriptPath?: string
  /**
   * The `config_dir` label, as the directory it names: its value is
   * `personaConfigDirLabelValue(configDir, h.home)`. `null` removes the
   * label. For a new row it defaults to the persona's own Agent Folder (its
   * profile's setting, or the temp home's default folder for that Agent).
   */
  configDir?: string | null
  /** Replace all labels (wins over `configDir`). */
  labels?: Record<string, string>
  /** A `pending` row's launch start (`launch_started_at`); `null` removes it. */
  launchStartedAt?: string | null
}

/** A row as the harness's row table holds it (`AgentDirectorRow`, mutable). */
interface TableRow {
  state: string
  cwd: string
  agent: string
  sessionId?: string
  transcriptPath?: string
  labels: Record<string, string>
  launchStartedAt?: string
}

/**
 * A persona's instance life as a delivery run's agent-director clients answer
 * it (`h.conversationOf`): the same for its launch and delivery clients, kept
 * across server runs; a spawn starts a new one.
 */
export interface AgentDirectorConversation {
  /** The life's `session_id`: never empty, and a new life's differs. */
  readonly sessionId: string
  /** The life's transcript (`jsonl_path`): written once, when the life is first read, then only appended to. */
  readonly transcript: string
}

/** One instance life the harness simulates: its conversation, and what its input box holds. */
interface InstanceLife {
  readonly session: string
  readonly path: string
  box: string
}

/**
 * The launch start a `status` or `get` of `row` carries: a `pending` row's
 * own (absent: none, as agent-director answers a `pending` row with no
 * launch start), nothing for any other state.
 */
function launchStartOf(row: TableRow): { launch_started_at?: string } {
  return row.state === 'pending' ? { launch_started_at: row.launchStartedAt } : {}
}

/** The verbs `instanceCallsOf` keeps: those that start, stop or remove an instance. */
const INSTANCE_VERBS: ReadonlySet<string> = new Set(['spawn', 'resume', 'kill', 'delete'])

/**
 * The launch actions after which a retry of the run's retry timer stops it,
 * the persona being up (`UNAVAILABLE_RETRY_STOP_RECOVERED`): the launch
 * brought it up, or found it running (see `retryLaunch`).
 */
const RETRY_LAUNCH_UP_ACTIONS: ReadonlySet<SpawnPersonaResult['action']> = new Set<SpawnPersonaResult['action']>([
  'spawned',
  SPAWN_ACTION_FRESH_RETIRED,
  'resumed',
  'reconnected',
  'not-reconnected',
  'no-op',
  'fresh-after-amnesia',
  'fresh-after-inconclusive-amnesia',
])

/** The label naming a row's config dir (`config_dir=<value>`). */
const CONFIG_DIR_LABEL = 'config_dir'

/** A spawn's `KEY=VALUE` labels as a row's label record. */
function parseLabels(labels: readonly string[] | undefined): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const label of labels ?? []) {
    const at = label.indexOf('=')
    if (at > 0) parsed[label.slice(0, at)] = label.slice(at + 1)
  }
  return parsed
}

/** `h.rotateCredentials`'s options. */
export interface CredentialsRotationOptions {
  /**
   * Scripts the new credential set's stub in every live run (see
   * `h.rotateCredentials`); the leak marker is always on. Unscripted, the new
   * tokens are accepted: `auth.test` answers with the new stub's own
   * identity (a different bot user ID and bot ID from the old set's) and its
   * socket connects.
   */
  slack?: StubSlackOptions
}

/** A credential set `h.rotateCredentials` wrote. */
export interface RotatedCredentials {
  /** The new token pair (sentinel-bearing fakes; never print them). */
  readonly tokens: PersonaSlackTokens
  /**
   * The set's harness label, `credentials-<n>` (n counts the persona's
   * writes): the label `run.credentialsStub(name, label)` and
   * `run.socketActivity(name)` use for it in every run.
   */
  readonly label: string
}

/** The Web API script queues of a stub (every queue but `authTest` and `connect`). */
export type StubWebApiQueue = Exclude<keyof StubSlackScript, 'authTest' | 'connect'>

/** Every `StubWebApiQueue`, so `run.revokeBotToken` reaches whichever call a consumer makes first. */
const WEB_API_QUEUES: readonly StubWebApiQueue[] = [
  'post',
  'update',
  'upload',
  'history',
  'replies',
  'info',
  'open',
  'reactionsAdd',
  'reactionsRemove',
  'usersInfo',
  'apiCall',
]

/** `run.revokeBotToken`'s options. */
export interface BotTokenRevocation {
  /** The Slack error the next Web API call answers (default `token_revoked`; also `invalid_auth`, `account_inactive`, `not_authed`, or any other to show it is ignored). */
  error?: string
  /** The credential set whose stub answers it (harness label); default the one whose socket connected last (`run.currentStub`). */
  credentials?: string
  /** The queues scripted; default every Web API queue, so whichever call comes first answers it. */
  queues?: readonly StubWebApiQueue[]
}

/**
 * `run.admitSession`'s answer: the registered session when the persona was
 * admitted; `held` when its working directory is held for an old life (
 * with `opts.realLaunch` only).
 */
export type ReloadSessionAdmission =
  | { readonly kind: 'admitted'; readonly session: SessionEntry }
  | { readonly kind: 'not-up' | 'unmatched' | 'held' }

/** One message the routing delivered to a persona's registered session (`run.deliveries`). Holds no token. */
export interface ReloadDelivery {
  readonly chat_id: string
  /** The meta `via` (`dm`, `mention`, `broadcast`, `receive_all`, `receive_all_shared`). */
  readonly via: string | undefined
  readonly content: string
}

/** `run.callTool`'s result: whether the MCP tool answered with an error, and its text. */
export interface ReloadToolResult {
  readonly isError: boolean
  readonly text: string
}

/** Complete attempted tools/call response, copied before forwarding or loss.
 * Correlation IDs are retained; omit only `message.id` when comparing calls. */
export interface ReloadToolResponse {
  readonly key: string
  readonly message: JSONRPCResponse | JSONRPCError
  readonly lost: boolean
}

/**
 * `h.poisonTokenEnvironment()`'s handle: the fake values it put in
 * `SLACK_BOT_TOKEN` and `SLACK_APP_TOKEN` (sentinel-bearing, distinct from
 * every harness token set; never print them) and every read of either
 * variable through `process.env` since.
 */
export interface TokenEnvironmentWatch {
  readonly bot: string
  readonly app: string
  /** The names read (`SLACK_BOT_TOKEN` / `SLACK_APP_TOKEN`), one entry per read, in order. */
  readonly reads: readonly string[]
  /** Put `process.env` and both variables back as they were. Idempotent; `h.cleanup()` calls it. */
  restore(): void
}

/** The variables `h.poisonTokenEnvironment()` sets and watches. */
const TOKEN_ENV_NAMES = ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'] as const

/** `holdStartPass()`'s handle: call it to let the held start pass return, or `fail(err)` to make it throw `err`. */
export interface StartPassHold {
  (): void
  fail(err: Error): void
}

// ---------------------------------------------------------------------------
// Write-failure seam
// ---------------------------------------------------------------------------

/** A `DurableWriteFs` call the seam can fail. */
export type DurableWriteStep = keyof DurableWriteFs

/** An injected write failure: every call of `step` (or only its `call`-th) throws an error with `code`. */
export interface WriteFailure {
  /** Limit injection and call counting to this destination. */
  path?: string
  step: DurableWriteStep
  /** An errno code such as `EIO`, `ENOSPC` or `EROFS`. */
  code: string
  /** Fail only this call of `step` (1-based, counted from `failWrites`); every call when unset. */
  call?: number
}

/** One call of the controller's writer. */
export interface ReloadWriteRecord {
  readonly path: string
  /** Whether the durable write returned without throwing. */
  readonly ok: boolean
}

/**
 * One call of the controller's durable delete (`durableUnlinkSync` over the
 * remove seam), recorded as what happened to the file:
 * - `{ ok: true, removed: true, unsynced: false }`: removed and its directory synced;
 * - `{ ok: true, removed: false, unsynced: false }`: the path was already absent;
 * - `{ ok: true, removed: true, unsynced: true }`: removed, but the directory
 *   open or fsync failed after the unlink (`DurableUnlinkUnsyncedError`, which
 *   the delete threw on to the controller): the file IS gone;
 * - `{ ok: false, removed: undefined, unsynced: false }`: any other throw; the
 *   file is still there.
 */
export interface ReloadRemoveRecord {
  readonly path: string
  /** Whether the file is gone after the call (removed, durably or not, or already absent). */
  readonly ok: boolean
  /** True when this call removed a file, false when the path was already absent; undefined when the unlink itself failed. */
  readonly removed: boolean | undefined
  /** The file was removed but its directory could not be synced (the delete threw `DurableUnlinkUnsyncedError`). */
  readonly unsynced: boolean
}

/** The regular files under the configuration and state directories at one moment, by path (`opts.stopBeforeWrite`). */
type DiskImage = Map<string, Buffer>

/** Positions in a run's captures, taken by `run.checkpoint()`; compare with `run.since(cp)`. */
export interface ReloadRunCheckpoint {
  readonly logs: number
  readonly writes: number
  readonly removes: number
  readonly lifecycle: number
  readonly slackBuilds: number
  /** Offsets per credential-set capture stream, retained after retirement.
   * All clients of one set share its stub's log; persona totals are not cursors. */
  readonly slackCalls: ReadonlyMap<StubSlack, number>
}

/** What a run did since a checkpoint (`run.since(cp)`). */
export interface ReloadRunActivity {
  /** `[slack]` lines logged since (reload, bring-up and manager). */
  logs: string[]
  /** Calls of the controller's writer since. */
  writes: ReloadWriteRecord[]
  /** Calls of the controller's durable delete since. */
  removes: ReloadRemoveRecord[]
  /** Lifecycle records made since (any op, any `via`). */
  lifecycle: ReloadLifecycleRecord[]
  /** Slack clients the stub factory built since (connection manager or reload controller). */
  slackBuilds: number
  /** Web API calls made since, on any persona's stub. */
  slackCalls: StubWebCall[]
}

/**
 * A run that did nothing: `expect(run.since(cp)).toEqual(NO_RUN_ACTIVITY)`
 * shows a stretch of ticks logged, wrote, deleted, called a lifecycle op,
 * built a Slack client and called Slack not at all.
 */
export const NO_RUN_ACTIVITY: Readonly<ReloadRunActivity> = Object.freeze({
  logs: [],
  writes: [],
  removes: [],
  lifecycle: [],
  slackBuilds: 0,
  slackCalls: [],
})

// ---------------------------------------------------------------------------
// Preview emissions in the log
// ---------------------------------------------------------------------------

/** Start of every `reload-preview` log line. */
const PREVIEW_LINE_START = `[slack] ${RELOAD_PREVIEW}: `

/**
 * Start of the first log line of every preview emission: the header, which
 * opens both the counted preview and the `no effective change` one. No other
 * preview line starts with the title.
 */
export const PREVIEW_EMISSION_START = `${PREVIEW_LINE_START}${PENDING_PREVIEW_TITLE}`

/**
 * The preview emissions among `lines` (any log slice, e.g. `run.logs` or
 * `run.since(cp).logs`), in order: each is a header line (starting
 * `PREVIEW_EMISSION_START`) and the `reload-preview` lines that follow it
 * until the next header or a line of any other kind. The full log lines are
 * kept. A `reload-invalid` line is no emission (see `run.invalidLines()`).
 * A `reload-preview` line before any header is dropped (none is expected).
 */
export function previewEmissions(lines: readonly string[]): string[][] {
  const emissions: string[][] = []
  let current: string[] | undefined
  for (const line of lines) {
    if (line.startsWith(PREVIEW_EMISSION_START)) {
      current = [line]
      emissions.push(current)
    } else if (current !== undefined && line.startsWith(PREVIEW_LINE_START)) {
      current.push(line)
    } else {
      current = undefined
    }
  }
  return emissions
}

/**
 * One emission's lines as the preview body reads them: the `[slack]
 * reload-preview: ` prefix removed from each, and from the header the
 * ` (preview in "<pendingFile>")` suffix when it is exactly that. With the
 * file written, the result equals `h.pendingLines()`. A header without the
 * suffix (the write failed) is kept as it is: assert the suffix on the full
 * log line (`run.lastPreviewEmission()[0]`).
 */
export function previewEmissionText(emission: readonly string[], pendingFile: string): string[] {
  const suffix = ` (preview in ${JSON.stringify(pendingFile)})`
  return emission.map((line, i) => {
    const text = line.startsWith(PREVIEW_LINE_START) ? line.slice(PREVIEW_LINE_START.length) : line
    return i === 0 && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text
  })
}

// ---------------------------------------------------------------------------
// Prospective bring-up fixtures (an added persona that cannot come up)
// ---------------------------------------------------------------------------

/**
 * The state `h.preparePersona` leaves a persona's credentials file in:
 * - `valid`: `h.writeCredentials` (a fresh fake token set);
 * - `missing`: nothing at the path;
 * - `invalid`: a parseable file without `bot_token` (`credentials file is invalid: …`);
 * - `unreadable`: an empty directory at the path (`credentials file is a directory`).
 */
export type PreparedCredentials = 'valid' | 'missing' | 'invalid' | 'unreadable'

/**
 * The state `h.preparePersona` leaves a persona's working directory in:
 * `present` (created), `missing` (nothing at the path) or `file` (a plain
 * file at the path: `working directory is not a directory`).
 */
export type PreparedWorkingDirectory = 'present' | 'missing' | 'file'

/** `h.preparePersona`'s file states; each defaults to the one that lets the persona come up. */
export interface PreparedPersonaState {
  credentials?: PreparedCredentials
  workingDirectory?: PreparedWorkingDirectory
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export interface ReloadRunOptions {
  /** Bind main's shared-authority watcher, scan observer and notice lifecycle. */
  sharedStateReports?: boolean
  /** Opt in to the production Thread Memory and real lifecycle composition.
   * Journals live in stateDir; optional fs overrides inject storage failures. */
  threadMemory?: {
    fs?: ThreadMemoryOptions['fs']; queueFs?: DeliveryQueueOptions['fs']; sealFs?: ThreadMemorySealOptions['fs']
    onQueueEvent?: (event: QueueEvent) => void
    /** Await the real lifecycle's sequence stop, or routing's release feedback. */
    stopSequence?: (key: string) => Promise<void>
    beforeRelease?: (key: string) => Promise<void>
  }
  /** Let `reply` send files from `<root>/inbox` through the production guard,
   * bound as server.ts binds it; without this every file is refused. */
  uploads?: boolean
  /** Observe the first admission boundary, before any start bring-up. */
  beforeStartBringUp?: (run: ReloadRun) => void | Promise<void>
  /** Actual MCP callbacks, held independently of the reload transaction. */
  onReplyCall?: SessionToolDeps['onReplyCall']
  consumeAck?: SessionToolDeps['consumeAck']
  /** Hold a serialized MCP tools/call before the server receives it. Tests
   * release their own gate; authority is always resolved by production code. */
  beforeToolCall?: () => Promise<void>
  /** Fault/sensitivity seam on an actual tools/call response, before capture
   * and SDK delivery/loss. Mutate the payload, never its correlation ID. */
  beforeToolResponse?: (message: JSONRPCResponse | JSONRPCError) => void
  /** Dry run, passed as a flag to the connection manager and the bring-up controller. */
  dryRun?: boolean
  /** Per-persona-name stub options (scripted Slack outcomes); the leak marker is always on. */
  slack?: Readonly<Record<string, StubSlackOptions>>
  /** Overrides for the bring-up controller's file-system seam (credentials and working-directory checks). */
  bringUpFs?: Partial<PersonaBringUpFs>
  /** Overrides for the reload controller's file-system seam (reading the record, the configuration file and the pending file). */
  configFs?: Partial<PersonaConfigFs>
  /** Observe or fail the preview's selected-folder check; `check` uses the real filesystem under this harness's home. */
  checkConfigDir?: (persona: Persona, check: NonNullable<ReloadControllerDeps['checkConfigDir']>) => ReturnType<NonNullable<ReloadControllerDeps['checkConfigDir']>>
  /**
   * Overrides for the detection tick's credentials reads (`CredentialsFs`,
   * e.g. an `fstatFile` reporting a FIFO). The bring-up's own credentials
   * reads use `bringUpFs`.
   */
  credentialsFs?: Partial<CredentialsFs>
  /**
   * Replace the manual tick driver the controller gets (`run.ticks` is then
   * never armed). Only for the one case that shows the production driver's
   * first pass comes 5 s after `startDetection`: pass
   * `({ clock, log }) => createReloadTickDriver({ clock, log })`, which runs on
   * the run's fake clock (`run.clock`), never a real timer. Every other
   * reload test drives ticks through `run.ticks`.
   */
  tickDriver?: (deps: { clock: FakeClock; log: (line: string) => void }) => ReloadTickDriver
  /**
   * Wrap the reload controller's held-digest lookup: called with the persona
   * key and the default lookup (`run.bringUps.credentialsDigest`), e.g. to
   * throw and so fail a detection pass.
   */
  heldCredentialsDigest?: (
    key: string,
    held: (key: string) => CredentialsDigest | undefined,
  ) => CredentialsDigest | undefined
  /**
   * Wrap the reload controller's bring-up state lookup: called with the
   * persona key and the default lookup (`run.bringUps.state`, as `server.ts`
   * binds it), e.g. to throw and so leave a fact out of the preview.
   */
  bringUpState?: (
    key: string,
    state: (key: string) => PersonaBringUpState | undefined,
  ) => PersonaBringUpState | undefined
  /**
   * Wrap the reload controller's check of a persona's own Operator Prompt
   * File (`ReloadControllerDeps.operatorPromptFileProblem`): called with the
   * absolute path and the default check (`operatorPromptFileProblem` over the
   * real file system), e.g. to record, replace or throw. Every call is
   * recorded in `run.promptFileChecks`. Absent: the controller gets no
   * override and uses its production default, as `server.ts` binds it, and
   * nothing is recorded.
   */
  operatorPromptFileProblem?: (
    path: string,
    check: (path: string) => string | FactUnknown | undefined,
  ) => string | FactUnknown | undefined
  /** The controller's apply step 2–5 bodies (`ApplyStepSlots`); unbound by default, so a step does nothing. */
  applySteps?: ApplyStepSlots
  /** Also called with every configuration the controller's `onApplied` is told (after `run.appliedConfigs` records it). */
  onApplied?: (config: PersonaConfig) => void
  /** Observe definite apply failures after reporting; throws reach the controller's isolation catch. */
  onApplyFailed?: ReloadControllerDeps['onApplyFailed']
  /** Bind an instrumented or real delivery worker's retirement callback. */
  stopDelivery?: (key: string) => unknown
  /**
   * Also called with every configuration the controller's `onApplySettled`
   * is told (after `run.settledConfigs` records it and the run's reclaim has
   * started); e.g. to see how far the apply had got at that moment. What it
   * returns other than `undefined` is what the controller gets back in place
   * of the reclaim's promise, and a throw reaches the controller as the
   * binding's own, so a case can make the server's post-apply work fail
   * (a rejected promise) or never settle.
   */
  onApplySettled?: (config: PersonaConfig, serviceKeys: readonly string[]) => unknown
  /**
   * The bound of the preparation's name and reaction lookups, on `run.clock`
   * (production's `NAME_LOOKUP_TIMEOUT_MS` by default). A case that holds a
   * lookup while it moves `run.clock` for other work sets it past that
   * drive, so the held lookup answers only when the case says.
   */
  lookupTimeoutMs?: number
  /**
   * With `realLaunch`: the run's delivery (`run.delivery`), the production
   * engines over the run's queue and its one preparation, as `main()` builds
   * them (see `ReloadDeliveryDriver`). Off by default: the run then has no
   * engine, and its preparation wakes nothing.
   */
  delivery?: boolean
  /**
   * With `delivery`: server.ts's delivery reporting (`createDeliveryReporting`)
   * over the run's queue, episodes, notifier and clients, with both
   * acknowledgement stages as `main()` builds them
   * (`createQueuedAckCallback` and `createDeliveryAckCallback` over the run's
   * `reactionsInForceFor`, `clientFor` and queue), and routed as `main()`
   * routes it: the routing's and the preparation's receipts (`onReceived`),
   * every queue event, every engine event (`item-delivered` reports the final
   * receipt and the delivered stage), a teardown's `stopDelivery` (`forget`)
   * and the run's stop (`stop`). So each stage's reaction is a real
   * `reactions.add`/`reactions.remove` call on the persona's own Slack stub.
   * Off by default. Thread Memory and `ackReactions` also enable reporting
   * for queue events, routing receipts and the connection listener. Only
   * `deliveryReporting` forwards engine events and preparation receipts.
   * In every run with reporting, server.ts's `up` listener
   * (`createQueuedRestorationListener`) is the only path that restores
   * retained queued feedback, as in production (never a session's
   * registration).
   */
  deliveryReporting?: boolean
  /**
   * Bind the real lifecycle composition (`run.composition`, see
   * `RealLifecycleComposition`) behind the recorder's `teardown`,
   * `updateInPlace`, `reconnectCredentials` and `bringUp` (a recovery
   * included), instead of the stand-ins; the bring-up
   * controller then also gets the composition's serializer and the
   * controller's live applied set, and the connection manager that
   * serializer, as `server.ts` wires them.
   */
  realLifecycle?: boolean

  realLaunch?: boolean
  /**
   * With `realLaunch`: install the production launch preparer as `server.ts`
   * installs it (`setSystemPromptPreparer(createLaunchPromptPreparer(...))`),
   * its `appliedConfig` reading the run's controller's applied configuration
   * at each call, its `stateDir` `h.stateDir`, its legacy reply-hook cleanup
   * a no-op and its `log` `run.logs`. Every Launch Call of the run then
   * writes the persona's Persona Prompt File and the Shared Prompt File under
   * `h.stateDir` first, and the session manager logs the returned warning
   * lines to `run.logs`. The harness holds no preparer logic of its own. Off
   * by default: a realLaunch run without it installs none (and removes any
   * an earlier run left installed), so its launches write no prompt file.
   * Removed at `h.cleanup()`.
   */
  launchPromptPreparer?: boolean
  /** With `realLifecycle`: options for the agent-director stub (e.g. `killError`). Its call captures are the harness's own. */
  agentDirector?: StubClientOptions
  /** Explicit success fixture: called only after an accepted reconnect text
   * and Enter. Calling register creates fresh MCP evidence for that persona. */
  onReconnectEnter?: (key: string, register: () => SessionEntry) => void

  leaveSpawnsPending?: (id: string) => boolean
  /**
   * With `realLaunch`: install the old-life wait's bindings
   * (`setOldLifeWaitBindings`), as `main()` installs them
   * beside the live-row sequence registry, so a launch the old-life gate
   * holds back starts the hold's wait (its kill and `find-missing` steps on
   * the old key, with no launch), and the waiting persona's retry timer is
   * armed on the run's retry timers (`run.retryTimers`). On by default, as
   * `main()` always installs it; `false` installs none (and removes any left
   * installed), so the run starts no wait (`ensureOldLifeWait` answers
   * `not-installed`) and arms no waiting persona. The teardown member and
   * the end-retry observer are bound either way. Removed at `run.stop()` and
   * `h.cleanup()`.
   */
  oldLifeWait?: boolean
  /**
   * With `realLaunch`: a kill that succeeds on a row whose instance ID this
   * picks (asked at each kill) leaves the row's state as it was, instead of
   * `ended`: a worker the kill did not end, so the reads after it (a live-row
   * sequence's or an old-life wait's `get`, `status`) still read it live and
   * the sequence goes on to its `find-missing` steps. Absent: every successful kill ends the row.
   */
  killLeavesRowLive?: (id: string) => boolean
  /**
   * Called with the path before every call of the controller's writer (the
   * record, the pending file, the retired-key record, the stored-choice
   * file), e.g. to observe what exists when the record is written.
   */
  beforeWrite?: (path: string, bytes: Uint8Array) => void
  afterWrite?: (path: string, bytes: Uint8Array) => void
  /**
   * A server stop (a crash) just before the run's writer is first called for
   * this path (e.g. `h.paths.lastApplied`, to stop between apply step 1's
   * retired-key write and its last-applied write). At that moment the
   * harness keeps an image of every regular file under the configuration
   * and state directories; `run.stop()` puts that image back, so the next
   * run over the same directories (a restart) starts from the disk as it
   * stood when that write was about to start. The write itself, and the rest
   * of this run, go on as usual and the controller sees no failure, so no
   * failure path (no restore of the retired-key record) runs for it.
   * `run.stoppedBeforeWrite` says whether the stop point was reached. A run
   * that reached it must be stopped before the next run is built.
   */
  stopBeforeWrite?: string | ((path: string, bytes: Uint8Array) => boolean)
  /**
   * Wire the received reporting with its two acknowledgement stages, as
   * `server.ts` does (`createDeliveryReporting` with
   * `createQueuedAckCallback` and `createDeliveryAckCallback`, each stage
   * reading the persona's Reactions In Force at call time through
   * `reactionsInForceOf`, over the run's queue, client lookup, episodes and
   * notifier): the routing reports each accepted message to it, so its Queued
   * Reaction is added on the persona's stub, the queue's events reach it, and
   * `run.deliverQueued` reports a delivery to it. As in `server.ts`, a
   * connection status `up` reconciles the persona's queued messages
   * (`reconcileQueued`), and the lifecycle's routing forget also forgets the
   * key in the reporting. Not mirrored: `server.ts`'s routing forget also
   * forgets the key in the delivery preparation, engines and lifecycle; the
   * harness has no delivery engine or delivery lifecycle, and its preparation
   * is not forgotten. Off by default: the routing then reports nothing, no
   * stage makes a Slack call, and the `up` listener and forget do nothing more.
   */
  ackReactions?: boolean
}

/** A run's latch, read-only: the latched query and the record. */
export type ReloadLatchView = Pick<ConflictLatch, 'isLatched' | 'record'>

/** A run's `ErrInvalidFlags` hold, read-only: the held query and the version a hold began under. */
export type ReloadInvalidFlagsHoldView = Pick<InvalidFlagsHold, 'isHeld' | 'beganUnder'>

/** A run's old-life hold set, read-only: its queries. */
export type ReloadOldLifeHoldsView = Pick<OldLifeHoldSet, 'holdOf' | 'holdsOnDirectory' | 'holdsWaitedOnBy' | 'waitsOnKillFailed' | 'snapshot'>

/** A realLaunch run's UNAVAILABLE retry timers, read-only: their queries. */
export type ReloadRetryTimersView = Pick<UnavailableRetryController, 'view' | 'isArmed' | 'armedKeys' | 'whenRunSettled'>

/**
 * A run's delivery (`opts.delivery`): the production engines
 * (`createDeliveryEngines`) over `run.queue` and the run's one preparation,
 * bound as `main()` binds them: on `run.clock`, an applied persona's working
 * directory as its `cwd`, the run's up check, latch and held conditions, its
 * MCP session's `connected`, and `prepare` only for an item the preparation
 * owns. The preparation's `wake` and `onPending` wake them, and a teardown,
 * a retired key's apply step 1 and the routing's forget stop the key's engine
 * and delivery lifecycle, as server.ts binds them. Their agent-director
 * client is an isolated stub over the harness's row table, as production's
 * delivery client is its own: `get` answers the row with its life's session
 * and transcript (each spawn starts a new life, a resume keeps it), as the
 * run's launch client's `get` does, and a `send-keys` Enter writes the typed
 * text to that transcript as the agent's prompt, followed by its reply: the
 * exact receipt the engine waits for. Lives are the harness's, not the run's
 * (`h.conversationOf`): a later run's clients answer an earlier run's life's
 * same session and append to its transcript, as after a server restart.
 */
export interface ReloadDeliveryDriver {
  /** The text of every send of the persona's instance's input box (`send-keys` with `no_enter`), in order. */
  texts(name: string): string[]
  /** Every engine event (`delivered`, `item-delivered`, `waiting`, …), in order. */
  readonly events: readonly DeliveryEngineEvent[]
  /** Every key the run's preparation woke after a durable outcome, in order. */
  readonly wakes: readonly string[]
  /** Every error the engines or their lifecycle reported, and any restart or reconnect they asked for. */
  readonly errors: readonly unknown[]
  /** Whether the run's preparation owns the persona's item `seq` now (what the engine's `prepare` guard reads). */
  owns(name: string, seq: number): boolean
  /** The transcript of each of the persona's instance lives that any delivery run of the harness read, oldest first. */
  transcripts(name: string): string[]
  /**
   * Move `run.clock` in half-poll steps, ticking each running engine, until
   * `predicate` holds; throws once `limitMs` of virtual time has passed
   * without it. Every timer on `run.clock` fires on the way (a lookup's
   * bound included).
   */
  until(predicate: () => boolean, limitMs?: number): Promise<void>
  /**
   * Advance only the fake clock, settling its registered I/O and promise
   * continuations. Never tick or wake an engine: autonomous progress must
   * come from production timers. Throws at the virtual-time bound.
   */
  untilClockOnly(predicate: () => boolean, limitMs?: number): Promise<void>
}

/** One server start over the harness's files; see the file comment. */
export interface ReloadRun {
  readonly ownPostJoins: OwnPostJoins | undefined
  readonly ownPostEvents: OwnPostEvent[]
  readonly ownPostLookupEvents: OwnPostLookupEvent[]
  readonly threadMemorySeal: ThreadMemorySeal | undefined
  readonly threadMemoryRetries: ThreadMemoryRetries | undefined
  readonly threadMemoryRetryEvents: ThreadMemoryRetryEvent[]
  readonly threadMemorySealEvents: ThreadMemorySealEvent[]
  readonly threadMemoryReporting: ReturnType<typeof createThreadMemoryReporting> | undefined
  /** Replay a captured old-life observation through the same store observer port. */
  observeThreadMemoryEvent(event: ThreadMemoryEvent): void
  threadMemoryWindow(key: string): 'none' | 'submitted' | 'open'
  /** Run injected pending work on the production serializer before teardown submission. */
  inPersonaTurn<T>(key: string, body: () => Promise<T>): Promise<T>
  readonly threadMemory: ThreadMemory | undefined
  readonly threadMemoryEvents: ThreadMemoryEvent[]
  readonly memoryHolds: MemoryHoldResolver | undefined
  readonly memoryHoldEvents: MemoryHoldEvent[]
  readonly heldReleases: Array<{ key: string; seq: number; mode: MemoryHoldMode }>
  /** The Post Hold resolver as server.ts builds it, with `run.clock` as its hold clock. */
  readonly postHolds: PostHoldResolver | undefined
  readonly postHoldEvents: PostHoldEvent[]
  /** Each Post Hold release handed to routing's `releaseHeld`, in call order. */
  readonly postHoldReleases: Array<{ key: string; seq: number; mode: MemoryHoldMode }>
  /** Seed through the real store under the authority's current Channel Stamp. */
  joinThread(name: string, channel: string, root: string): Promise<void>
  /** Write a real operator request; a later tick records it. */
  request(action: ReviewRequest['action'], assignments?: OperatorAssignment[], requestId?: string): ReviewRequest
  queue: ReturnType<typeof createDeliveryQueue>
  /** After resolveStart installs eligibility: the seal load, then queue recovery, awaited before serving. */
  readonly queueReady: Promise<void>
  queueEvents: QueueEvent[]
  queued(name: string): QueueItem[]
  /** Complete the production preparation recovery before snapshotting accepted items. */
  prepareQueued(): Promise<void>
  /**
   * Injected intake (`/interject`, cron) for the persona: the run's
   * preparation's `accept`, as server.ts binds both. Once the item is
   * durable its preparation is scheduled on `run.clock` with a zero delay,
   * so nothing prepares it until the case moves `run.clock`.
   */
  accept(name: string, input: AcceptedInput): Promise<QueueAcceptResult>
  /** With `opts.delivery`, the run's delivery engines and their captures; undefined otherwise. */
  readonly delivery: ReloadDeliveryDriver | undefined
  /**
   * Hold the acknowledgement of the next event the persona's connection hands
   * the routing (a message or a reaction): the routing stores it and then
   * waits in its `ack` (`entered`) until the case calls `release`, after
   * which the Slack ack goes out as usual. Release every hold before
   * `h.cleanup()`, which otherwise waits on it.
   */
  holdAck(name: string): { readonly entered: Promise<void>; release(): void }
  /** The real reload controller. */
  readonly controller: ReloadController
  /** The real bring-up controller the start pass drives. */
  readonly bringUps: PersonaBringUpController
  /** The connection harness: the real manager over the stub factory. */
  readonly connections: ConnectionHarness
  /** The stub factory the manager and the reload controller build Slack clients from. */
  readonly slack: StubSlackFactory
  /** The fake clock of the manager and the bring-up controller's retries. */
  readonly clock: FakeClock
  readonly ticks: ManualTickDriver
  readonly lifecycle: ReloadLifecycleRecorder
  /** The `[slack]` stream: every line the reload controller, bring-up controller and manager logged, in order. */
  readonly logs: string[]
  /** Every call of the controller's writer, in order: the retired-key store's and the stored-choice store's writes included. */
  readonly writes: readonly ReloadWriteRecord[]
  /** Every call of the controller's durable delete, in order. */
  readonly removes: readonly ReloadRemoveRecord[]
  /**
   * The run's retired-key store (`loadRetiredKeyStore` over `h.stateDir`,
   *), built at the run's start as `main()` builds its one
   * store, and handed to the controller (`retiredKeys`): its writes and
   * deletes go through the run's writer and delete, so they are in
   * `run.writes` / `run.removes` and `h.failWrites` / `h.failRemoves` count
   * them with the record's; its lines go to `run.logs`; its times come from
   * `run.clock`. A later run (a restart) loads a new store from the disk.
   * With `opts.realLaunch` it is also the session manager's installed store
   * (`setRetiredKeyStore`) until the run stops.
   */
  readonly retiredKeys: RetiredKeyStore
  /**
   * The run's one stored-choice store:
   * `loadChannelDeliveryAtStart` over `h.stateDir`, loaded by
   * `run.resolveStart()` once the start resolves to an applied configuration
   * (in dry run too), with the start rules over the applied personas and
   * `run.retiredKeys`, as `main()` loads its one store, and handed to the
   * controller as `channelDelivery`. Its lines go to `run.logs`; its clock is
   * `run.clock`; its writes take the run's writer path (in `run.writes`,
   * seen by `opts.beforeWrite` and `opts.stopBeforeWrite`) over their own
   * failure seam, `h.failChannelDeliveryWrites`; its deletes go through the
   * run's delete (`run.removes`, `h.failRemoves`). Reading it before the
   * start resolved to an applied configuration, or after a refused start,
   * throws. A later run (a restart) loads a fresh store from the disk, so
   * its retiring keys and unwritten drops start empty.
   */
  readonly channelDelivery: ChannelDeliveryStore
  /** Membership and scanner share controller.sharedChannels() with channelDelivery.
   * Hold a collection by pushing makeDeferredWebApiCall().outcome to
   * currentStub(name).script.inventory, then runNext()/flush() on
   * membershipClock. Settle that call with membershipPage(...) and flush to
   * finish it. advanceTo(membershipScanner.status(key).nextAttemptAt!) drives retries.
   * For a mid-scan operator write use request('request', assignments), tick,
   * h.confirm(), tick (or confirmPending()); this runs the real reviewed apply.
   * Bot writes use channelDelivery.attempt or callTool in open, non-dry mode. */
  readonly membership: ChannelMembership
  readonly membershipScanner: MembershipScanner
  /** Discovery has its own injectable clock; connection retry assertions use clock. */
  readonly membershipClock: FakeClock
  /**
   * The run's old-life hold set, read-only (`createOldLifeHoldSet`
   *), built empty at the run's start as `main()` builds its one set,
   * and handed to the controller (`oldLifeHolds`), so a confirmed apply's
   * step 1 begins its holds here; its lines go to `run.logs`. With
   * `opts.realLaunch` it is also the session manager's installed set
   * (`setOldLifeHolds`) until the run stops. A later run (a restart) starts
   * with a new, empty set.
   */
  readonly oldLifeHolds: ReloadOldLifeHoldsView
  /**
   * With `opts.realLaunch`: the run's UNAVAILABLE retry timers, read-only
   * (`createUnavailableRetryController` on `run.clock`, its lines to
   * `run.logs`; see the file comment's old-life wait paragraph). Undefined
   * without the real launch path.
   */
  readonly retryTimers: ReloadRetryTimersView | undefined
  /** Whether the run reached its `opts.stopBeforeWrite` stop point (the disk image was kept). */
  readonly stoppedBeforeWrite: boolean

  /** The latest `run.resolveStart()` outcome (also set by `h.start`). */
  readonly outcome: ReloadStartOutcome | undefined
  /** The real lifecycle composition, with `opts.realLifecycle`; undefined otherwise. */
  readonly composition: RealLifecycleComposition | undefined
  /**
   * Register an MCP session for the persona named `name` in the real
   * registry, as its instance's session: a fake transport holding its GET
   * stream and a server recording what the routing delivers
   * (`run.deliveries(name)`). A newer registration replaces the older one,
   * as in the registry. `h.cleanup()` resets the registry and ack tracker.
   */
  registerSession(name: string): SessionEntry
  /** The persona's registered session now (`getSessionByPersona`); compare by identity to show it was kept. */
  session(name: string): SessionEntry | undefined
  /** Every message the routing delivered to the persona's registered sessions, in order. */
  deliveries(name: string): ReloadDelivery[]
  /**
   * Deliver `event` on the persona's current socket stub
   * (`run.stub(name).socket.deliver`), through the event router and the
   * routing. `envelope` is passed to the
   * stub unchanged: its overrides of the envelope's fields (for example
   * `is_ext_shared_channel`, an `ENVELOPE_FLAG_FORMS` entry); with none the
   * envelope carries `is_ext_shared_channel: false`.
   */
  deliver(name: string, event: SlackEvent, envelope?: EnvelopeOverrides): Promise<void>
  /**
   * With `opts.ackReactions`: deliver the persona's oldest undelivered
   * message as the delivery engine completes one once the final part's
   * receipt is read: a `delivered` record for each of its fixed parts in the
   * queue, then the engine's `item-delivered` event to the reporting, which
   * runs the delivered stage. The typing and the transcript read before it
   * are not modelled. Needs the persona up with a connected registered
   * session (the engine's `isUp` and `isConnected`) and the message prepared
   * (fixed); throws otherwise. Resolves to the delivered item once every
   * acknowledgement stage started so far has settled.
   */
  deliverQueued(name: string): Promise<QueueItem>
  /** With `opts.ackReactions`: resolves once every acknowledgement stage started so far has settled. */
  acksSettled(): Promise<void>
  /** Raise a notice for the persona through the real notifier, as a notice site does; read the Slack calls on `run.stub(name).callLog`. */
  notice(name: string, text: string): Promise<void>
  /**
   * The destination hold's own fake clock (never `run.clock`): advance it to
   * drive the retries of a notice held after a failed post (for example one
   * refused with `token_revoked`, which the hold keeps and retries once the
   * persona has a client again).
   */
  readonly noticeClock: FakeClock
  /**
   * Call MCP tool `tool` with `args` as the persona's instance: an in-memory
   * MCP client over `createSessionServer` for its registered session (the
   * real tool handlers, whose posting scope reads the applied persona at
   * each call), with the run's tool deps as server.ts binds them: the client lookup, the channel mode of `run.serverConfig()`,
   * the run's stored-choice store (`set_channel_delivery` writes through it,
   * so the shared durable writer seam fails its write), current authenticated
   * membership, the up/shutdown predicate and applied personas, read at call time; its
   * `persona-channel-delivery-set` line goes to `run.logs` in every run.
   * Needs `run.registerSession` first. No file may be sent (the file guard
   * refuses every path).
   *
   * `session`: an entry kept from `run.session(name)`; the
   * call goes through a client over that entry, even after the registry
   * dropped it or a newer registration replaced it, so the tool resolves
   * the session it was given. Without it the call goes through the
   * persona's registered session now. Throws when the entry is matched to
   * another key. One client per entry, closed by `run.stop()`.
   */
  callTool(name: string, tool: string, args: Record<string, unknown>, session?: SessionEntry): Promise<ReloadToolResult>
  /** Negotiated SDK listing from the same production server/session. */
  listTools(name: string, session?: SessionEntry): ReturnType<Client['listTools']>
  /** Drop the whole next tools/call response and close its transport. The
   * retained caller arguments are never rewritten; the caller must reconnect. */
  loseToolResponse(name: string, tool: string, args: Record<string, unknown>, session?: SessionEntry): Promise<void>
  /** Every configuration the controller's `onApplied` was told, in order (one per confirmed apply's step 1). */
  readonly appliedConfigs: readonly PersonaConfig[]
  /**
   * Every configuration the controller's `onApplySettled` was told, in order
   * (one per confirmed apply, once its steps 2–6 settled). As server.ts binds
   * it, each starts the preparation's `reclaim` of its persona keys, detached.
   */
  readonly settledConfigs: readonly PersonaConfig[]
  /** The persona keys of the controller's applied configuration now, in order; undefined before the start applied. */
  appliedKeys(): string[] | undefined
  /**
   * `controller.resolveStart()`, keeping the outcome as `outcome`. An applied
   * start records every persona's Reactions In Force from its configuration
   * first, as main() does right after its resolution, then starts the queue.
   */
  resolveStart(): ReloadStartOutcome
  /** `controller.startDetection()`: whether it armed the tick on `run.ticks`. */
  startDetection(): boolean
  /** The writer calls on `h.paths.pending`, in order. */
  pendingWrites(): ReloadWriteRecord[]
  /** The delete calls on `h.paths.pending`, in order. */
  pendingRemoves(): ReloadRemoveRecord[]
  /**
   * The logged lines of one diagnostic class or prefix label: those starting
   * `[slack] <label>: `, e.g. `logsOf(RELOAD_NOTHING_PENDING)`,
   * `logsOf(RELOAD_PREVIEW)`, or `logsOf('reload')` for the unclassed
   * `[slack] reload: …` lines (write, delete and tick failures).
   */
  logsOf(label: string): string[]
  /** `previewEmissions(run.logs)`: every preview emission so far, each as its full log lines. */
  previewEmissions(): string[][]
  /** How many times the preview was logged so far, however many lines each emission spans. */
  previewEmissionCount(): number
  /** The full log lines of the latest preview emission; undefined when none. */
  lastPreviewEmission(): string[] | undefined
  /**
   * The latest emission as the preview body reads it (`previewEmissionText`
   * over `h.paths.pending`): equals `h.pendingLines()` when the file was
   * written. Undefined when none.
   */
  lastPreviewText(): string[] | undefined
  /** `logsOf(RELOAD_INVALID)`: the `reload-invalid` lines (one per invalid pending state logged). */
  invalidLines(): string[]
  /**
   * Every path the detection tick's credentials reads opened (its
   * `CredentialsFs.openFile`, through `opts.credentialsFs` when given), in
   * order. Empty for a whole run in dry run. The
   * start's bring-up reads are not here (they use `bringUpFs`). Not part of
   * `since`: slice it by length around a stretch of ticks.
   */
  readonly tickCredentialsReads: readonly string[]
  /**
   * Every path the detection tick's working-directory check stat'd (the
   * added personas' directories), in order. Not part of `since`.
   */
  readonly tickDirectoryChecks: readonly string[]
  /**
   * Every path the controller asked its Operator Prompt File check about
   * (through `opts.operatorPromptFileProblem`), in order: at most once per
   * path per pass, since the controller caches the answer for the pass.
   * Empty when that option is not given. Not part of `since`.
   */
  readonly promptFileChecks: readonly string[]
  /** Where every capture stands now; see `since`. */
  checkpoint(): ReloadRunCheckpoint
  /** Everything captured after `cp` (compare with `NO_RUN_ACTIVITY` for "did nothing"). */
  since(cp: ReloadRunCheckpoint): ReloadRunActivity
  /** Activity for each actual MCP tools/call, from dispatch after beforeToolCall
   * to its response (including a deliberately lost response). An unanswered
   * call reports activity through now. Captures all personas, no request data. */
  toolActivities(): ReloadRunActivity[]
  /** Full protocol responses, including failures and attempted lost responses.
   * `captured()` also retains complete SDK results and thrown errors; callTool
   * keeps its existing text projection for callers that do not need payloads. */
  toolResponses(): ReloadToolResponse[]
  /** The stub of the persona with this name. Throws in dry run or for a persona with no written credentials. */
  stub(name: string): StubSlack
  /** Every Web API call, grouped by persona across current and retired sets. */
  slackCalls(): Record<string, StubWebCall[]>
  /** Every `chat.postMessage` call on any persona's stub. */
  slackPosts(): StubWebCall[]
  /** Everything captured, plus `extra`, for `assertNoLeak`; written files as `writtenFile`. */
  captured(extra?: Record<string, unknown>): Record<string, unknown>
  /**
   * The operator's whole confirmation, for a change already on disk (a
   * rotated credentials file, an edited `config.json`): one tick (which must
   * write the pending file; throws otherwise), the rename (`h.confirm()`),
   * then the tick that applies it, started and returned unawaited as
   * `applying`, so a test can hold a lifecycle call or advance `run.clock`
   * while it runs (`await (await run.confirmPending()).applying`).
   */
  confirmPending(): Promise<{ applying: Promise<void> }>
  /**
   * Run `hook` once, at the next confirmed apply's step 1: after the record
   * was rewritten and the applied set swapped, before step 2 starts (the
   * moment `opts.onApplied` is called, with the same configuration). E.g. to
   * retarget a symlink so a credentials real path collides with another
   * applied persona's after the candidate was validated (apply
   * part). A throw is logged by the controller as a failed `onApplied`.
   */
  beforeApplySteps(hook: (applied: PersonaConfig) => void): void
  /**
   * The stub of the persona's credential set `label` (a harness label, see
   * `RotatedCredentials`; default the persona's latest, `h.credentialsLabel`)
   * in this run: its script queues, captures, sockets and `identity`. The
   * set the run was built with is also `run.stub(name)`. Throws for a set this
   * run does not route (written before it was built and replaced since).
   */
  credentialsStub(name: string, label?: string): StubSlack
  /**
   * The stub of the credential set whose socket most recently connected for
   * the persona (after a reconnect's swap, the new set's; before any
   * connection, `run.stub(name)`): the one serving it now.
   */
  currentStub(name: string): StubSlack
  /**
   * The persona's socket clients in the order things happened to them, as
   * `<event> <harness label>` (`built`, `started`, `connected`, `discarded`,
   * `disconnected`; see `StubClientEvent`), over the factory's activity
   * record: a credentials reconnect that opens the new connection before
   * closing the old reads `…, 'built credentials-2', 'started credentials-2',
   * 'connected credentials-2', 'discarded credentials-1', 'disconnected
   * credentials-1'`. Every kind with its build record: `run.slack.activityOf(key)`.
   */
  socketActivity(name: string): string[]
  /**
   * Make the persona's bot token look revoked to Slack: the next
   * call on each Web API queue of its current stub (`currentStub`, or
   * `opts.credentials`) answers the platform error `opts.error` (default
   * `token_revoked`), put at the front of each queue. Whichever call a
   * consumer makes first (a notice, a tool call, a delivery's `users.info`)
   * trips the watch and marks the persona broken; every later call through
   * that client is refused locally and never reaches the stub, so the other
   * scripted entries stay queued. The returned function removes the entries
   * still queued (e.g. before the same tokens are used again). Scripts only;
   * makes no call itself.
   */
  revokeBotToken(name: string, opts?: BotTokenRevocation): () => void
  /**
   * Make a running persona credentials-broken by a refused reopen: Slack drops its live socket and the reopen's `start()` is
   * refused with `error` (default `invalid_auth`). Resolves once the manager
   * reports it `broken` (phase `reopen`); throws if it never does. Its
   * instance is kept and its MCP session dropped (`onLeftUp`, as server.ts
   * wires it).
   */
  refuseReopen(name: string, error?: string): Promise<void>
  /**
   * The real up check (`createPersonaUpPredicate` over the manager and the
   * bring-up controller's `isUp` and `isApplied`, as server.ts builds it):
   * whether the persona's instance may register, be served and be launched.
   */
  isUp(name: string): boolean
  /**
   * The MCP admission of the persona's instance, as server.ts decides it
   * (`decideSessionAdmission` over its applied working directory, the
   * applied set and `isUp`, with `describePersonaNotUp` for the one refusal
   * line in `run.logs`): registers the session when admitted, else leaves
   * any registered session as it is.
   */
  admitSession(name: string): ReloadSessionAdmission
  /** Every `run.logs` line naming the persona (its rendered name and key: lifecycle, bring-up, manager and diagnostic lines), in order. */
  linesOf(name: string): string[]
  /**
   * The configuration the server runs now (`server.ts`'s `personaConfig`):
   * the applied persona set over the start's server-wide settings
   * (`configInEffect`), so after an apply that changed `port`, `bind`, the
   * acknowledgement or chunking settings, these still read their start-time
   * values while `h.readRecord()` holds the new ones. Every consumer the run
   * wires (routing, client and identity lookups, notices, tools) and every
   * real launch read it. Undefined before the start applied.
   */
  serverConfig(): PersonaConfig | undefined
  /**
   * The persona's next launch through the restart path (`opts.realLaunch`):
   * what `server.ts`'s restart `launchSession` adapter does, in the
   * persona's serializer turn: `launchSession(key, run.serverConfig(), {
   * canLaunch })` with the real relaunch gate (`createPersonaRelaunchGate`
   * over the manager and the bring-up controller). Recorded as a `launch`
   * via `restart` with its answer (`restart`). Set the row first
   * (`h.seedRow(persona, { state: 'ended' })`) to choose the ladder's path.
   * Resolves with the answer. Throws without `opts.realLaunch`.
   */
  relaunch(name: string): Promise<LaunchSessionResult>
  /**
   * Start the persona's live-row sequence (`opts.realLaunch`)
   * through the session manager's start entry, as later start sites reach
   * the run's registry: from step 1, the row last read live (`waiting`
   * unless `lastReadState` says otherwise), its launch kept, the recovery
   * context. Throws unless the entry answered `started`. Resolves at once,
   * with the sequence's outcome promise, which settles once the sequence has
   * settled. Throws without `opts.realLaunch`.
   */
  startSequence(name: string, lastReadState?: string): { readonly outcome: Promise<LiveRowSequenceOutcome> }
  /** Whether the persona's live-row sequence runs (the session manager's running query). */
  sequenceRunning(name: string): boolean
  /** Every session-manager notice raised (spawn failure, restart cap, lost history) with `opts.realLaunch`, by persona key, in order. */
  readonly sessionNotices: ReadonlyArray<{ readonly key: string; readonly text: string }>
  /**
   * The run's one latch, read-only (`isLatched`, `record`):
   * a CONFLICT at a real launch's ladder spawn or `resume` sets it, the
   * teardown's `forgetConflictLatch` forgets the key, and a later run starts
   * with none (a server restart drops every latch).
   */
  readonly latch: ReloadLatchView
  /**
   * The run's one `ErrInvalidFlags` hold, read-only (`isHeld`, `beganUnder`
   * ): a real launch's reuse spawn answering `ErrInvalidFlags`
   * sets it, the teardown's `forgetInvalidFlagsHold` forgets the key, and a
   * later run starts with none (a server restart ends every hold).
   */
  readonly invalidFlagsHold: ReloadInvalidFlagsHoldView
  /**
   * Every post of the run's notice episodes (the CONFLICT notice's body,
   * and the `ErrInvalidFlags` hold's alert), by
   * persona key, in order, as handed to the run's notifier (which posts it
   * to the persona's destination).
   */
  readonly episodeNotices: ReadonlyArray<{ readonly key: string; readonly text: string }>
  /**
   * Stop detection (`controller.stopDetection()`, which stops `run.ticks`),
   * cancel every bring-up retry and stop every connection; when the run
   * reached its `opts.stopBeforeWrite` stop point, put the disk image back
   * first. Idempotent.
   */
  stop(): Promise<void>
  /** Discard an idle run without queue/Thread Memory stop, compaction or seal
   * work. Finish issued intake before calling; no old-run driver is usable afterwards. */
  crash(): Promise<void>
}

/** A run whose start was resolved (and brought up when applied) by `h.start`. */
export interface StartedReloadRun extends ReloadRun {
  readonly outcome: ReloadStartOutcome
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

export interface ReloadHarnessOptions {
  /** Directory to create the root in; the OS temp directory by default. */
  parentDir?: string
  /** Use native fsync for successful write/delete steps; otherwise only inject sync failures. */
  realFsync?: boolean
  /**
   * Give every `h.persona` its own `claude_config_dir`, `h.configDir(<key>)`
   * (created), unless its overrides name one (`claude_config_dir:
   * undefined` for a persona that inherits the top-level default). Without
   * it a persona has none, so its effective directory is the temp home's
   * `.claude` (`h.home`), never the operator's.
   */
  personaConfigDirs?: boolean
}

/** A persona as far as the file helpers need it. */
export type ReloadPersonaFiles = Pick<PersonaInput, 'name' | 'credentials_file' | 'working_directory'>

export interface ReloadHarness {
  /** Pure production review suffix for controller assertions; literal wording belongs to reload-preview.test.ts. */
  reviewLines(): string[]
  readonly requestPath: string
  writeRequest(request: ReviewRequest): Buffer
  writeRequestBytes(bytes: Uint8Array | string): Buffer
  /** The `mkdtempSync` root (real path); every other path is under it. */
  readonly root: string
  /** The configuration directory: only the files live here. */
  readonly dir: string
  /** The temp home handed to the controller for `~` expansion, and the spawn home of a real launch (nothing is created in it). */
  readonly home: string
  /** The temp server state directory (`server.ts`'s `STATE_DIR`), under the root. */
  readonly stateDir: string
  /** A temp `claude_config_dir` under the root named `name` (`<root>/claude-config/<name>`), created; returns its path. */
  configDir(name: string): string
  /**
   * Set or change the persona's agent-director row in the row table (see
   * `AgentDirectorRow`), before a launch, to choose the ladder's path: an
   * `ended` row with an old `config_dir` label is replaced by a reuse spawn
   * of the same id, nothing deleted, one with the current label resumed, a
   * `waiting` one reconnected; a `pending` one carries `launchStartedAt`. A new
   * row takes `seed`'s fields, else the persona's `working_directory`, its
   * own Agent (`agent`, Claude when it names none) and that Agent's folder for
   * the label (`claude_config_dir` or `codex_home`), and the state `ended`;
   * an existing row changes only the fields given.
   */
  seedRow(
    persona: Pick<PersonaInput, 'name' | 'working_directory' | 'claude_config_dir'> & { readonly agent?: unknown; readonly codex_home?: string },
    seed?: AgentDirectorRowSeed,
  ): AgentDirectorRow
  /** The persona's row in the row table now; undefined when it has none. */
  rowOf(name: string): AgentDirectorRow | undefined
  /**
   * The conversation of the persona's row's life now, as every delivery run's
   * agent-director clients answer it (`opts.delivery`; see
   * `AgentDirectorConversation`); undefined when it has no row, or no delivery
   * run has read its row since its spawn.
   */
  conversationOf(name: string): AgentDirectorConversation | undefined
  /** `reloadFilePaths(<dir>/config.json)`. */
  readonly paths: ReloadFilePaths
  /** The retired-key record's path, `retiredKeysPath(stateDir)`. */
  readonly retiredKeysFile: string
  /** A writer call on the retired-key record, as `run.writes` holds it: apply step 1's record, or a restore. */
  retiredKeysWrite(ok?: boolean): ReloadRunActivity['writes'][number]
  /** A writer call on the last-applied record (`paths.lastApplied`), as `run.writes` holds it. */
  lastAppliedWrite(ok?: boolean): ReloadRunActivity['writes'][number]
  /** The stored-choice file's path, `paths.lastApplied`. */
  readonly channelDeliveryFile: string
  /**
   * A writer call on the stored-choice file, as `run.writes` holds it: a
   * drop's write, the write of unwritten drops before a bring-up, or a
   * stored choice's write.
   */
  channelDeliveryWrite(ok?: boolean): ReloadRunActivity['writes'][number]
  /**
   * The stored-choice record as the module's parser reads it
   * (`readChannelDeliveryRecord` over `h.stateDir`, from
   * `tests/test-helpers/channel-delivery.ts`), or null when there is no file
   * Throws when the parser refuses the file. Seed a
   * valid record with `writeChannelDeliveryRecord(h.stateDir, entries)`
   * (`tests/test-helpers/channel-delivery.ts`).
   */
  readChannelDelivery(): ChannelDeliveryRecord | null
  /**
   * Put exactly `bytes` at `h.channelDeliveryFile`, outside every seam and
   * record (not in `run.writes`, not in `run.captured()`), for an invalid or
   * unreadable seed; returns them. A valid seed
   * goes through `writeChannelDeliveryRecord` instead.
   */
  writeChannelDeliveryBytes(bytes: string | Uint8Array): Buffer
  /** The persona key of `name` (`personaKey`). */
  key(name: string): string
  /** A file-form persona named `name`: its own `all` channel, DMs off, paths under `<root>/personas/<key>/`. */
  persona(name: string, overrides?: Partial<PersonaInput>): PersonaInput
  /** Write `input` as JSON to `paths.config`; returns the bytes written. */
  writeConfig(input: unknown): Buffer
  /** Write raw bytes to `paths.config`; returns them. */
  writeConfigBytes(bytes: string | Uint8Array): Buffer
  /** Write `input` as JSON to `paths.lastApplied`, in `writeConfig`'s format; returns the bytes written. */
  writeRecord(input: unknown): Buffer
  /** Write raw bytes to `paths.lastApplied`; returns them. */
  writeRecordBytes(bytes: string | Uint8Array): Buffer
  /** The configuration file's bytes, or undefined when it does not exist. */
  readConfig(): Buffer | undefined
  /** The record's bytes, or undefined when it does not exist. */
  readRecord(): Buffer | undefined
  /** Delete a file or directory under the root (absent is fine). */
  remove(path: string): void
  /** Replace whatever is at `path` (under the root) with an empty directory. */
  replaceWithDirectory(path: string): void
  /** The names in the configuration directory, sorted. */
  configDirEntries(): string[]
  /**
   * The directory sweep: every regular file under the root but
   * `excluded` (the operator-written ones: `config.json`, credentials files,
   * a hand-edited record), as a `writtenFile` keyed by its root-relative
   * path, for `assertNoLeak`, which checks both the key (the file's name)
   * and the content. That is what the server wrote anywhere under the root
   * (the pending file, the record, a leftover confirmation, queue
   * records, anything under the state directory or the home). Symlinks are
   * not followed and FIFOs are skipped: the server writes only regular
   * files, so a symlink or FIFO under the root is a test fixture (a
   * `claude_config_dir` link, `h.makeFifo`), a symlink's target is swept
   * where it lives when it is under the root (and may dangle on purpose),
   * and opening a FIFO would block the test.
   */
  serverSideFiles(...excluded: string[]): Record<string, WrittenFile>
  /**
   * Write a valid credentials file for `persona` with a fresh token set;
   * returns the set (never print it). `h.rotateCredentials` without options.
   */
  writeCredentials(persona: Pick<ReloadPersonaFiles, 'name' | 'credentials_file'>): PersonaSlackTokens
  /**
   * Write a valid credentials file for `persona` with a fresh token set (a
   * rotation when it had one) and register the pair with every live run: a
   * run that already routes the persona gets it as a new credential set
   * (`addCredentials`, under the returned `label`, scripted by `opts.slack`),
   * so its old and new tokens answer apart; a run that does not route the
   * persona yet (its first file, created while the run is live) gets it as
   * the persona's set (`run.stub(name)`, scripted by `opts.slack` over the
   * run's `opts.slack[name]`). A run built afterwards routes only the latest
   * set, as `run.stub(name)`.
   */
  rotateCredentials(
    persona: Pick<ReloadPersonaFiles, 'name' | 'credentials_file'>,
    opts?: CredentialsRotationOptions,
  ): RotatedCredentials
  /** The harness label of the latest set `writeCredentials` / `rotateCredentials` wrote for `name`. Throws if none. */
  credentialsLabel(name: string): string
  /** Write `content` (see `CredentialsOverrides`) as `persona`'s credentials file; returns its path. */
  writeCredentialsContent(persona: Pick<ReloadPersonaFiles, 'credentials_file'>, content: CredentialsOverrides): string
  /** The latest token set `writeCredentials` wrote for the persona named `name`. Throws if none. */
  tokens(name: string): PersonaSlackTokens
  /** Create the persona's working directory; returns its path. */
  makeWorkingDirectory(persona: Pick<ReloadPersonaFiles, 'working_directory'>): string
  /** `writeCredentials` and `makeWorkingDirectory` for each persona. */
  materialize(...personas: ReloadPersonaFiles[]): void
  /**
   * Snapshot the persona's credentials file (its bytes, its absence, or an
   * empty directory at its path as `makeCredentialsUnreadable` leaves it) and
   * latest token set; the returned function puts both back exactly (a file
   * with mode 0600), e.g. to revert a rotation.
   */
  saveCredentials(persona: Pick<ReloadPersonaFiles, 'name' | 'credentials_file'>): () => void
  /** Delete the persona's credentials file (absent is fine). */
  deleteCredentials(persona: Pick<ReloadPersonaFiles, 'credentials_file'>): void
  /** Put an empty directory at the persona's credentials path: unreadable as a file, even as root. */
  makeCredentialsUnreadable(persona: Pick<ReloadPersonaFiles, 'credentials_file'>): void
  /** The credentials file's bytes, or undefined when it does not exist. */
  readCredentialsBytes(persona: Pick<ReloadPersonaFiles, 'credentials_file'>): Buffer | undefined
  /**
   * The digest or marker the production reader gives the persona's
   * credentials file as it stands (`credentialsDigest(readCredentialsFile(…))`),
   * to compare with `run.bringUps.credentialsDigest(key)`. Never print it.
   */
  credentialsDigestOf(persona: Pick<ReloadPersonaFiles, 'credentials_file'>): CredentialsDigest
  /** Delete `paths.config` (absent is fine). */
  deleteConfig(): void
  /** Replace whatever is at `path` (under the root) with a FIFO (`mkfifo`); guard the test with `mkfifoAvailable()`. */
  makeFifo(path: string): void
  /** Whether `paths.pending` exists (as anything). */
  pendingExists(): boolean
  /** `paths.pending`'s bytes, or undefined when it is not a readable file. */
  readPending(): Buffer | undefined
  /** `paths.pending` as UTF-8 text, or undefined when it is not a readable file. */
  readPendingText(): string | undefined
  /** The fingerprint `paths.pending` records (`parsePendingFingerprint`), or undefined when absent or not in the pending layout. */
  pendingFingerprint(): string | undefined
  /** Write raw bytes to `paths.pending` (a leftover or hand-placed file); returns them. */
  writePendingBytes(bytes: string | Uint8Array): Buffer
  /**
   * The operator's confirmation gesture: rename
   * `paths.pending` to `paths.apply`, content unchanged. Throws when there is
   * no pending file.
   */
  confirm(): void
  /** Write raw bytes to `paths.apply` (an older pending copy, a malformed confirmation); returns them. */
  writeApplyBytes(bytes: string | Uint8Array): Buffer
  /** Whether `paths.apply` exists (as anything). */
  applyExists(): boolean
  /** `paths.apply`'s bytes, or undefined when it is not a readable file. */
  readApply(): Buffer | undefined
  /**
   * Write a file larger than the 64 KiB read cap at `path` (under the root):
   * `prefix` (none by default), then sentinel-bearing fake-token text, `size`
   * bytes in all (`MAX_RELOAD_FILE_BYTES + 1` by default). Returns the bytes.
   */
  writeOversized(path: string, opts?: { prefix?: string | Uint8Array; size?: number }): Buffer
  /**
   * The preview body of `paths.pending`: the text after its two fingerprint
   * lines and the blank line (found through `parsePendingFingerprint` and
   * `composePendingFile`), without the file's final newline, so it equals
   * `renderPreview(plan)`. Undefined when the file is absent, not a regular
   * file, or not in the pending layout.
   */
  pendingBody(): string | undefined
  /** `pendingBody()` split into its lines; undefined when there is no body. */
  pendingLines(): string[] | undefined
  /** The preview's first line (the header, or the `INVALID:` line); undefined when there is no body. */
  pendingHeader(): string | undefined
  /** The body's lines starting `DESTRUCTIVE:` (`DESTRUCTIVE_PREFIX`), in order; undefined when there is no body. */
  pendingDestructiveLines(): string[] | undefined
  /**
   * A file-form persona (`h.persona(name, overrides)`) whose credentials
   * file and working directory are left in the given states (see
   * `PreparedCredentials`, `PreparedWorkingDirectory`; by default `valid`
   * and `present`, so it can come up). Whatever was at either path is
   * replaced. For an added persona that cannot come up, e.g.
   * `h.preparePersona('delta', { credentials: 'missing', workingDirectory: 'missing' })`.
   */
  preparePersona(name: string, state?: PreparedPersonaState, overrides?: Partial<PersonaInput>): PersonaInput
  /** Delete the persona's working directory (absent is fine). */
  deleteWorkingDirectory(persona: Pick<ReloadPersonaFiles, 'working_directory'>): void
  /** Put a plain empty file at the persona's working-directory path (replacing whatever was there). */
  makeWorkingDirectoryAFile(persona: Pick<ReloadPersonaFiles, 'working_directory'>): void
  /** Make the controller's durable writer fail (default every `openSync` call, `EIO`) until cleared. */
  failWrites(failure?: Partial<WriteFailure>): void
  /** Let the controller's durable writer succeed again. */
  clearWriteFailure(): void
  /**
   * Make the controller's durable delete fail (default every `unlinkSync`
   * call, `EIO`) until cleared: its own seam, counted apart from
   * `failWrites`. `{ step: 'fsyncSync' }` fails the directory fsync after
   * the unlink (the file is then gone).
   */
  failRemoves(failure?: Partial<WriteFailure>): void
  /** Let the controller's durable delete succeed again. */
  clearRemoveFailure(): void
  /**
   * Make the stored-choice store's writer fail (default every `openSync`
   * call, `EIO`) until cleared: the same `WriteFailure`
   * options as `failWrites`, on its own seam, which fails only the store's
   * writes and counts their calls apart from `failWrites` (whose seam never
   * fails a stored-choice write). `{ step: 'fsyncSync', call: 2 }` fails the
   * directory fsync after the rename (an unsynced rename); `{ step:
   * 'fsyncSync' }` fails the file's fsync first, before any rename.
   */
  failChannelDeliveryWrites(failure?: Partial<WriteFailure>): void
  /** Let the stored-choice store's writer succeed again. */
  clearChannelDeliveryWriteFailure(): void
  /**
   * Set `SLACK_BOT_TOKEN` and `SLACK_APP_TOKEN` to distinct sentinel-bearing
   * fakes and record every read of them through `process.env` (a proxy over
   * it), until the returned watch's `restore()` or `h.cleanup()`: to show
   * that nothing uses or reads the token environment. At most one at a time.
   */
  poisonTokenEnvironment(): TokenEnvironmentWatch
  /** Build a run without resolving its start. */
  build(opts?: ReloadRunOptions): ReloadRun
  /** Build a run, resolve its start and, when applied, run the start bring-up pass. */
  start(opts?: ReloadRunOptions): Promise<StartedReloadRun>
  /**
   * `start`, then `run.startDetection()`, as `main()` does. Throws when the
   * tick was not armed (a refused start); use `start` and
   * `run.startDetection()` to test that.
   */
  startDetecting(opts?: ReloadRunOptions): Promise<StartedReloadRun>
  /** Every run built, in order. */
  readonly runs: readonly ReloadRun[]
  /** Stop every run and remove the root; then throw if a stand-in refused a call that needs `opts.realLifecycle`. */
  cleanup(): Promise<void>
}

/** First part of every channel ID `h.persona` assigns. */
const CHANNEL_ID_STEM = 'C0RLD'

/** An errno-style error for the write-failure seam. */
function injectedWriteError(failure: WriteFailure): Error {
  return Object.assign(new Error(`${failure.code}: reload-harness injected ${failure.step} failure`), {
    code: failure.code,
  })
}

/** Real file operations with simulated successful syncs unless native fsync is requested; each step can fail. */
interface FailureSeam {
  readonly fs: DurableWriteFs
  forPath(path: string): DurableWriteFs
  fail(failure?: Partial<WriteFailure>): void
  clear(): void
}

function makeFailureSeam(defaultStep: DurableWriteStep, realFsync = false): FailureSeam {
  let failure: WriteFailure | undefined
  /** Calls of `failure.step` since `fail`. */
  let failingStepCalls = 0

  function seamCall<A extends unknown[], R>(step: DurableWriteStep, call: (...args: A) => R): (...args: A) => R {
    return (...args) => {
      if (failure?.step === step) {
        failingStepCalls++
        if (failure.call === undefined || failure.call === failingStepCalls) throw injectedWriteError(failure)
      }
      return call(...args)
    }
  }

  const sync = (fd: number): void => { if (realFsync) fsyncSync(fd) }
  const direct: DurableWriteFs = { openSync, writeSync, fsyncSync: sync, closeSync, renameSync, unlinkSync }
  const seam: FailureSeam = {
    forPath(path) { return failure?.path && failure.path !== path ? direct : seam.fs },
    fs: {
      openSync: seamCall('openSync', (path: string, flags: string) => openSync(path, flags)),
      writeSync: seamCall('writeSync', (fd: number, buffer: Uint8Array, offset: number, length: number) =>
        writeSync(fd, buffer, offset, length),
      ),
      fsyncSync: seamCall('fsyncSync', sync),
      closeSync: seamCall('closeSync', (fd: number) => closeSync(fd)),
      renameSync: seamCall('renameSync', (from: string, to: string) => renameSync(from, to)),
      unlinkSync: seamCall('unlinkSync', (path: string) => unlinkSync(path)),
    },
    fail(f = {}) {
      failure = { step: f.step ?? defaultStep, code: f.code ?? 'EIO', call: f.call, path: f.path }
      failingStepCalls = 0
    },
    clear() {
      failure = undefined
    },
  }
  return seam
}

/** Build the harness described in the file comment. */
export function makeReloadHarness(opts: ReloadHarnessOptions = {}): ReloadHarness {
  const savedDryRun = process.env['SLACK_DRY_RUN']
  const root = realpathSync(mkdtempSync(join(opts.parentDir ?? tmpdir(), 'reload-harness-')))
  const dir = join(root, 'config')
  const home = join(root, 'home')
  mkdirSync(dir)
  mkdirSync(home)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir)
  const paths = reloadFilePaths(join(dir, 'config.json'))

  /** The agent-director row table, by instance ID: shared by every run (see `AgentDirectorRow`). */
  const rows = new Map<string, TableRow>()
  /**
   * Each instance life a delivery run read, by the row a spawn made (a resume
   * keeps the row, a spawn makes a new one): shared by every run, as
   * agent-director's row and the agent's transcript outlive a server restart.
   * So a later run's clients answer the same life's session and append to its
   * transcript, and only a new life writes a new one.
   */
  const lives = new WeakMap<TableRow, InstanceLife>()
  /** Every life's transcript by instance ID, oldest first: shared by every run. */
  const transcripts = new Map<string, string[]>()
  /** Use the seeded Conversation on first read. Only a generated transcript needs an initial ended turn. */
  function lifeOf(id: string, row: TableRow): InstanceLife {
    let life = lives.get(row)
    if (life === undefined) {
      const paths = transcripts.get(id) ?? []
      transcripts.set(id, paths)
      const path = row.transcriptPath ?? join(root, 'transcripts', `${id}-life-${paths.length + 1}.jsonl`)
      mkdirSync(dirname(path), { recursive: true })
      if (row.transcriptPath === undefined) writeTranscript(path, endedTurn())
      paths.push(path)
      life = { session: row.sessionId ?? `${id}-session-${paths.length}`, path, box: '' }
      lives.set(row, life)
    }
    return life
  }
  /** Both clients read the same row. A delivery run also supplies a life for unseeded fields. */
  function rowGetResult(id: string, row: TableRow, delivery: boolean): CannedGetResult {
    const life = delivery ? lifeOf(id, row) : undefined
    const session = life?.session ?? row.sessionId
    const transcript = life?.path ?? row.transcriptPath
    const result = cannedGetResult({
      instance_id: id,
      state: row.state,
      cwd: row.cwd,
      agent: row.agent,
      labels: { ...row.labels },
      ...launchStartOf(row),
      ...(session === undefined ? {} : { session_id: session }),
      ...(transcript === undefined ? {} : { jsonl_path: transcript }),
    })
    if (life) result.transcript_status = 'present'
    return result
  }
  /** A realLaunch run installed the session manager's module seams: reset them at cleanup. */
  let launchSeamsInstalled = false
  /**
   * The retired-key store installed in the session manager now (the latest
   * realLaunch run's), so a run's stop resets the install only when it is its own.
   */
  let installedRetiredKeys: RetiredKeyStore | undefined
  /** The old-life hold set installed in the session manager now (the latest realLaunch run's), likewise. */
  let installedOldLifeHolds: OldLifeHoldSet | undefined
  /** The run whose old-life wait bindings are installed in the session manager now (the latest realLaunch run's), likewise. */
  let installedWaitBindingsOwner: ReloadRun | undefined
  /** `console.error` before the harness captured it (a realLaunch run), restored at cleanup. */
  const originalConsoleError = console.error
  let consoleCaptured = false
  /** Where captured console lines go: the latest live realLaunch run's log. */
  const consoleSinks: Array<{ readonly lines: string[]; readonly live: () => boolean }> = []

  function captureConsole(sink: { readonly lines: string[]; readonly live: () => boolean }): void {
    consoleSinks.push(sink)
    if (consoleCaptured) return
    consoleCaptured = true
    console.error = (...args: unknown[]) => {
      const target = [...consoleSinks].reverse().find((s) => s.live())
      if (target === undefined) return originalConsoleError(...args)
      target.lines.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' '))
    }
  }

  const channels = new Map<string, string>()
  const tokensByName = new Map<string, PersonaSlackTokens>()
  /** The harness label (`credentials-<n>`) of each persona's latest token set, by name. */
  const labelsByName = new Map<string, string>()
  const credentialWrites = new Map<string, number>()
  const runs: ReloadRun[] = []
  /** Per run: register a token set written after the run was built with its stub factory. */
  const lateRegistrations: Array<
    (name: string, tokens: PersonaSlackTokens, label: string, slack: StubSlackOptions | undefined) => void
  > = []
  let outageStateInstalled = false
  /** A run registered an MCP session (or delivered through the routing): reset the registry and ack tracker at cleanup. */
  let registryTouched = false
  let tokenWatch: TokenEnvironmentWatch | undefined
  /**
   * Every stand-in call refused because it needs `opts.realLifecycle`. The
   * refusal otherwise shows only as the controller's one line for a rejected
   * lifecycle call, so `h.cleanup()` throws these.
   */
  const standInRefusals: string[] = []

  /** `path`, resolved, if it is strictly under the root; throws otherwise. */
  function inside(path: string): string {
    const full = resolve(root, path)
    const rel = relative(root, full)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`reload-harness: path must be under the harness root, got ${JSON.stringify(path)}`)
    }
    return full
  }

  function serialize(input: unknown): Buffer {
    return Buffer.from(JSON.stringify(input, null, 2), 'utf-8')
  }

  function writeBytes(path: string, bytes: string | Uint8Array): Buffer {
    const buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf-8') : Buffer.from(bytes)
    writeFileSync(inside(path), buf)
    return buf
  }

  function readIfPresent(path: string): Buffer | undefined {
    return existsSync(path) ? readFileSync(path) : undefined
  }

  /** A regular file's bytes; undefined when absent or not a regular file (a directory, a FIFO: never opened). */
  function readFileIfPresent(path: string): Buffer | undefined {
    try {
      if (!statSync(path).isFile()) return undefined
    } catch {
      return undefined
    }
    return readFileSync(path)
  }

  const writeSeam = makeFailureSeam('openSync', opts.realFsync)
  const removeSeam = makeFailureSeam('unlinkSync', opts.realFsync)
  /** The stored-choice store's own write-failure seam, counted apart from `writeSeam`. */
  const channelDeliveryWriteSeam = makeFailureSeam('openSync', opts.realFsync)

  /** Runs that reached their `opts.stopBeforeWrite` stop point and were not stopped yet. */
  const runsStoppedBeforeWrite = new Set<ReloadRun>()

  /** Every regular file under the configuration and state directories, with its bytes. */
  function diskImage(): DiskImage {
    const image: DiskImage = new Map()
    const walk = (at: string): void => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.isFile()) image.set(path, readFileSync(path))
      }
    }
    walk(dir)
    walk(stateDir)
    return image
  }

  /** Make the configuration and state directories hold exactly `image`'s regular files again. */
  function putDiskImageBack(image: DiskImage): void {
    const now = diskImage()
    for (const path of now.keys()) if (!image.has(path)) rmSync(path, { force: true })
    for (const [path, bytes] of image) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, bytes)
    }
  }

  function build(runOpts: ReloadRunOptions = {}): ReloadRun {
    let stopped = false
    if (runsStoppedBeforeWrite.size > 0) {
      throw new Error('reload-harness: a run reached its stopBeforeWrite stop point; await run.stop() before building the next run')
    }
    // A new server process keeps no Reactions In Force until its start
    // resolves (`run.resolveStart()` records them, as main() does).
    _resetReactionsInForce()
    const dryRun = runOpts.dryRun ?? false
    if (dryRun) process.env['SLACK_DRY_RUN'] = '1'
    else delete process.env['SLACK_DRY_RUN']
    const realLaunch = runOpts.realLaunch === true
    const reportsDelivery = runOpts.deliveryReporting === true
    if (reportsDelivery && runOpts.delivery !== true) {
      throw new Error("reload-harness: opts.deliveryReporting needs opts.delivery (the delivered stage follows the engines' final receipts)")
    }
    const realLifecycle = runOpts.realLifecycle === true || realLaunch || runOpts.threadMemory !== undefined || runOpts.sharedStateReports === true
    // With the real composition, one serializer shared by the manager, the
    // bring-up controller and the lifecycle, as server.ts shares its one.
    const serializer = realLifecycle ? createPersonaSerializer() : undefined
    const connections = makeConnectionHarness(
      [...tokensByName.keys()].map((name) => ({ name })),
      root,
      {
        dryRun,
        stubOptions: Object.fromEntries([...tokensByName.keys()].map((name, i) => [name, { appId: `A0RELOAD${i}`, ...runOpts.slack?.[name] }])),
        incarnationFor: key => controller.sharedChannels()?.incarnation(key),
        isEligible: key => getAppliedPersona(key) !== undefined,
        canRevalidateMembership: key => !stopped && channelDeliveryStore?.isRetiring(key) === false && bringUps.canRevalidateMembership(key),
        tokens: Object.fromEntries(tokensByName),
        ...(serializer === undefined ? {} : { serialize: serializer.run }),
      },
    )
    const logs = connections.lines
    const log = (line: string) => void logs.push(line)
    const records: ReloadLifecycleRecord[] = []
    const startPasses: PersonaConfig[] = []
    const writes: ReloadWriteRecord[] = []
    const removes: ReloadRemoveRecord[] = []
    /** The disk as it stood at `opts.stopBeforeWrite`'s stop point; put back by `run.stop()`. */
    let stopImage: DiskImage | undefined
    let stopImagePutBack = false
    const appliedConfigs: PersonaConfig[] = []
    const settledConfigs: PersonaConfig[] = []
    let startHold: Promise<void> | undefined
    let outcome: ReloadStartOutcome | undefined
    /** The configuration the start applied (`run.resolveStart()`): its server-wide settings stay in effect. */
    let startConfig: PersonaConfig | undefined
    const sessionNotices: Array<{ key: string; text: string }> = []

    /** The start's configuration: what `run.resolveStart()` applied, else the start pass's. */
    function startTimeConfig(): PersonaConfig | undefined {
      return startConfig ?? startPasses[0]
    }

    function record(
      op: ReloadLifecycleOp,
      key: string,
      via: ReloadLifecycleVia,
      extra: Pick<ReloadLifecycleRecord, 'recovery'> = {},
    ): ReloadLifecycleRecord {
      const entry: ReloadLifecycleRecord = { op, key, via, ...extra }
      records.push(entry)
      return entry
    }

    // Declared before the bring-up controller, whose applied-set getter reads it (late).
    let controller!: ReloadController

    /** `server.ts`'s `personaConfig`: the applied persona set over the start's server-wide settings. */
    function serverConfig(): PersonaConfig | undefined {
      const applied = controller.applied()?.config
      if (applied === undefined) return undefined
      const start = startTimeConfig()
      return start === undefined ? applied : configInEffect(start, applied)
    }

    /**
     * One launch of `persona`, recorded; with `opts.realLaunch` the real
     * launch path over the configuration the server runs (never a startup
     * launch, so nothing reaches `startup-errors.log`).
     */
    async function launch(persona: Persona, via: ReloadLifecycleVia): Promise<ReloadLifecycleRecord> {
      const entry = record('launch', persona.key, via)
      if (!realLaunch) return entry
      const config = serverConfig()
      if (config === undefined) throw new Error('reload-harness: a real launch ran before the start applied a configuration')
      entry.action = (await spawnForPersona(persona, config, false)).action
      return entry
    }

    const bringUps = createPersonaBringUpController({
      connections: {
        bringUp: (persona, tokens) => connections.connections.bringUp(persona, tokens),
        status: (key) => connections.manager.status(key),
        // As server.ts wires it (the manager itself): a claude_config_dir
        // hold that starts later closes the persona's connection.
        stop: (key) => connections.manager.stop(key),
      },
      clock: connections.clock,
      dryRun,
      log,
      fs: runOpts.bringUpFs,
      isShuttingDown: () => stopped,
      incarnationFor: key => controller.sharedChannels()?.incarnation(key),
      launch: (persona) => launch(persona, 'retry'),
      // As server.ts wires it: a persona's claude_config_dir is checked
      // before its Slack step, and re-checked while it is held, exactly as
      // the launch checks it. Without a real launch, against the
      // temp home as the reload controller checks it, never the process home.
      checkConfigDir: realLaunch ? checkLaunchConfigDir : (persona) => checkPersonaConfigDir(persona, { home }),
      // As server.ts wires it: a persona that stops being up (a refused
      // reopen, a Web API call refused for its bot token) has its registered
      // MCP session dropped; its instance is kept.
      onLeftUp: createNotUpSessionDropper({ drop: dropPersonaSession, log }),
      // As server.ts wires it, with the real composition only.
      ...(serializer === undefined
        ? {}
        : { serialize: serializer.run, appliedPersonas: () => controller.applied()?.config.personas ?? [] }),
    })

    // The consumers of the applied settings, as server.ts wires them: each
    // reads the server's `personaConfig` (the applied persona set over the
    // start's server-wide settings) at call time.
    const appliedConfig = () => serverConfig() ?? null
    const getAppliedPersona = (key: string): Persona | undefined => supportedPersonaFor(appliedConfig(), key)
    const clientFor = createPersonaClientLookup(connections.manager, appliedConfig)
    const identityFor = createPersonaIdentityLookup(connections.manager, appliedConfig)
    // server.ts's one up check (MCP admission, the poller's skip, /interject).
    const isPersonaUp = createPersonaUpPredicate(connections.manager, {
      isUp: (key) => bringUps.isUp(key),
      isApplied: (key) => bringUps.isApplied(key),
      isEligible: key => getAppliedPersona(key) !== undefined,
    })
    // server.ts's relaunch gate (the restart module and its launch).
    const relaunchGate = createPersonaRelaunchGate(connections.manager, log, bringUps)
    const resolveUserName = async (key: string, userId: string): Promise<string> => {
      const client = clientFor(key)
      if (!client) return userId
      const res = await client.users.info({ user: userId })
      return res.user?.profile?.display_name || userId
    }
    // As server.ts wires its destination resolver:
    // the switch is read from the configuration in effect at each attempt.
    let ownPostJoins: OwnPostJoins | undefined
    let ownPostLookups: OwnPostLookups | undefined
    const ownPostEvents: OwnPostEvent[] = [], ownPostLookupEvents: OwnPostLookupEvent[] = []
    const ownPosts = runOpts.threadMemory === undefined ? undefined : createOwnPostObserver(() => ownPostJoins)
    const noticeStack = makeNotifierStack({
      ownPosts,
      getPersona: getAppliedPersona,
      clientFor,
      log,
      isDryRun: () => dryRun,
      getPersonaConfig: appliedConfig,
      ...(runOpts.threadMemory === undefined && !runOpts.sharedStateReports ? {} : { clock: connections.clock }),
    })
    // As main builds them: the run's one
    // set of notice episodes, on the run's fake clock, posting through the
    // run's notifier (each post also recorded in `episodeNotices`), and the
    // run's one latch, in memory only, so a later run (a server restart) and
    // another harness start with none. Its CONFLICT notice is bound to the
    // episodes. The holds main() binds before the notice are not bound: a run
    // has no UNAVAILABLE retry controller, tmux-unresponsive condition or
    // unclassified-error episode for them to stop or end.
    const episodeNotices: Array<{ key: string; text: string }> = []
    const episodes = createPersonaEpisodes({
      sink: (key, text, options) => {
        episodeNotices.push({ key, text })
        void noticeStack.notifier.notify(key, text, options)
      },
      ...(runOpts.threadMemory === undefined && !runOpts.sharedStateReports ? {} : { teardownWindow: noticeStack.notifier.teardownWindowState }),
      log,
      clock: connections.clock,
    })
    const latch = createConflictLatch({ log })
    bindConflictNotice(latch, episodes)
    // As main builds it: the run's one
    // ErrInvalidFlags hold, in memory only, its set reaction bound to the
    // run's episodes (one alert per hold episode). The run has no UNAVAILABLE
    // retry controller, so the reaction's timer stop stops nothing.
    const invalidFlagsHold = createInvalidFlagsHold({ log })
    bindInvalidFlagsHoldSetReaction(invalidFlagsHold, { stopRetryTimer: () => {}, episodes, log })
    // server.ts's getReplySettings: config.ts's replySettingsOf over
    // `personaConfig` at call time, so after an apply the start's chunking
    // (configInEffect). Reactions come from `reactionsInForceFor`.
    const getReplySettings = (): ReplySettings => replySettingsOf(serverConfig())
    // server.ts's reactionsInForceFor: the persona's recorded Reactions In
    // Force, else the applied persona's own Effective pair, at call time.
    const reactionsInForceFor = (key: string) => reactionsInForceOf(key, getAppliedPersona(key))
    const queueEvents: QueueEvent[] = []
    // Only opted-in runs arm queue maintenance. Its real interval callback is
    // driven by the run's fake clock, never a wall-clock timer.
    let queueTimer: unknown
    let queueIntervalLive = false
    // The journals wait for the disk on the I/O pool; the run's clock waits for
    // their started steps wherever it yields, never for steps a test holds.
    const queueIo = durableIo({ base: runOpts.threadMemory?.queueFs })
    connections.clock.settleOn(queueIo)
    const memoryEligible = (key: string) => !serverConfig()?.personas.some(p => p.key === key && p.agentStatus === 'refused')
    const memoryWorkAllowed = (key: string) => memoryEligible(key) && !stopped && !episodes.isClosed() && episodes.teardownWindowState(key) === 'none'
    const queue = createDeliveryQueue({
      canMaintain: memoryWorkAllowed,
      stateDir, now: connections.clock.now, fs: queueIo.fs, onEvent: event => {
        queueEvents.push(event)
        reporting?.queueEvent(event)
        runOpts.threadMemory?.onQueueEvent?.(event)
      },
      ...(runOpts.threadMemory === undefined ? {} : {
        // As server.ts binds it: a journal start() couldn't read gets the start's steps when it first loads.
        onLoadedAfterStart: (key: string) => {
          if (!queueStartRecovered || stopped) return
          for (const hold of queue.unresolvedHolds(key)) threadMemory?.advancePast(key, hold.arrived_at)
          recoverQueueKeyAtStart(key, true)
        },
        threadJoinSaved: (key: string) => {
          const memory = threadMemory, isSaved = memory?.threadJoinSavedForPass(key)
          return (channel: string, fact: NonNullable<QueueItem['accepted']['thread_join']>) => {
            memory?.advancePast(key, fact.at)
            return isSaved?.(channel, fact.thread_ts, fact.stamp, fact.at) ?? false
          }
        },
        setInterval: ((callback: () => void, ms: number) => {
          queueIntervalLive = true
          const tick = () => {
            if (!queueIntervalLive) return
            callback()
            queueTimer = connections.clock.setTimeout(tick, ms)
          }
          queueTimer = connections.clock.setTimeout(tick, ms)
          return { unref() {} }
        }) as unknown as typeof globalThis.setInterval,
        clearInterval: (() => {
          queueIntervalLive = false
          connections.clock.clearTimeout(queueTimer)
        }) as typeof globalThis.clearInterval,
      }),
    })
    const threadMaintenance = makeManualInterval()
    const threadMemoryEvents: ThreadMemoryEvent[] = []
    const threadMemoryRetryEvents: ThreadMemoryRetryEvent[] = [], threadMemorySealEvents: ThreadMemorySealEvent[] = []
    let threadMemoryRetries: ThreadMemoryRetries | undefined
    let threadMemoryReporting: ReturnType<typeof createThreadMemoryReporting> | undefined
    // Same observation-time snapshot as main: replay never asks a healed store
    // what an earlier read/append failure looked like.
    const bufferedReports: Array<() => void> = []
    function dispatchReport(report: () => void): void {
      if (!threadMemoryReporting) bufferedReports.push(report)
      else { try { report() } catch { /* observer isolation */ } }
    }
    const threadMemorySeal = runOpts.threadMemory === undefined ? undefined : createThreadMemorySeal({
      stateDir, fs: runOpts.threadMemory.sealFs, canRun: memoryEligible,
      queueJournalPath: key => join(stateDir, 'queue', `${key}.jsonl`),
      appliedKeys: () => serverConfig()?.personas.map(p => p.key) ?? [],
      threadHybrid: key => (controller?.sharedChannels()?.threadView().threadHybridChannels(key).length ?? 0) > 0,
      created: key => controller?.sharedChannels()?.threadMemoryCreated(key) ?? false,
      onEvent(event) {
        threadMemorySealEvents.push(event)
        if (threadMemoryReporting || event.type !== 'changed-while-stopped') dispatchReport(() => threadMemoryReporting?.sealEvent(event))
        if (event.type === 'seal-write-failed') threadMemoryRetries?.sealWriteFailed()
      },
    })
    function observeThreadMemoryEvent(event: ThreadMemoryEvent): void {
        if (event.type === 'read' && controller?.sharedChannels() && memoryWorkAllowed(event.key)) ownPostLookups?.journalRead(event.key)
        threadMemoryEvents.push(event)
        const outage = threadMemory?.outage(event.key)
        dispatchReport(() => threadMemoryReporting?.threadMemoryEvent(event, outage))
        if (event.type === 'append-failed' || event.type === 'creation-failed') threadMemoryRetries?.appendFailed(event.key)
        else if (event.type === 'read-failed') threadMemoryRetries?.readFailed(event.key)
    }
    const threadMemoryIo = durableIo({ base: runOpts.threadMemory?.fs })
    connections.clock.settleOn(threadMemoryIo)
    const threadMemory = runOpts.threadMemory === undefined ? undefined : createThreadMemory({
      stateDir, dryRun, seal: threadMemorySeal, fs: threadMemoryIo.fs, now: connections.clock.now,
      canRun: memoryWorkAllowed,
      onEvent: observeThreadMemoryEvent,
      setInterval: threadMaintenance.setInterval as typeof globalThis.setInterval,
      clearInterval: threadMaintenance.clearInterval as typeof globalThis.clearInterval,
      appliedKeys: () => serverConfig()?.personas.map(p => p.key) ?? [],
      stamp: (key, channel) => controller?.sharedChannels()?.channelStamp(key, channel),
      stampFacts: () => controller?.sharedChannels()?.stampFacts(),
      authorityReady: () => controller?.sharedChannels() !== undefined,
      heldStamps: key => queue.unresolvedHolds(key).filter(hold => hold.memoryDependent).map(hold => ({ channel: hold.channel, stamp: hold.stamp })),
      threadHybridChannels: key => controller?.sharedChannels()?.threadView().threadHybridChannels(key) ?? [],
      markerKeys: () => controller?.sharedChannels()?.threadMemoryCreatedKeys() ?? [],
      canRemove: key => controller?.sharedChannels()?.reviewHeld(key) === false,
      setCreated: key => controller?.sharedChannels()?.setThreadMemoryCreated(key) ?? { kind: 'failed' },
      clearCreated: key => controller?.sharedChannels()?.clearThreadMemoryCreated(key) ?? { kind: 'failed' },
    })
    if (threadMemory) {
      const sources = {
        config: appliedConfig, persona: getAppliedPersona, choices: () => channelDeliveryStore,
        membership: (key: string, channel: string, mode: Parameters<ChannelMembership['read']>[2]) => membership?.read(key, channel, mode),
      }
      ownPostJoins = createOwnPostJoins({
        memory: threadMemory, lookupSlackKey: queue.lookupSlackKey,
        choice: ownPostChoice(sources), eligibility: ownPostEligibility(sources),
        now: connections.clock.now, operationId: () => crypto.randomUUID(), isDryRun: () => dryRun,
      })
      ownPostJoins.subscribe(event => { ownPostEvents.push(event) })
      if (!dryRun) ownPostLookups = createOwnPostLookups({
        owner: ownPostJoins, memory: threadMemory,
        stamp: (key, channel, stamp) => ownPostStampState(threadMemory, key, channel, stamp),
        connections: {
          metadataCall: (...args) => connections.manager.metadataCall(...args),
          currentConnectionId: key => connections.manager.provenance(key)?.connectionId,
          isUp: key => memoryWorkAllowed(key) && getAppliedPersona(key) !== undefined && isPersonaUp(key),
          identity: key => connections.manager.identity(key),
        },
        clock: connections.clock,
        onEvent: event => {
          ownPostLookupEvents.push(event)
          dispatchReport(() => threadMemoryReporting?.lookupEvent(event))
        },
      })
    }
    if (threadMemory) threadMemoryRetries = createThreadMemoryRetries({
      canRun: memoryWorkAllowed, clock: connections.clock,
      flush: key => threadMemory.flush(key), retryRead: key => threadMemory.retryRead(key),
      sealFlush: () => threadMemorySeal!.flush(),
      firstRead: async (key, current) => {
        const live = () => current() && !stopped && getAppliedPersona(key) !== undefined
        if (!live()) return
        try { threadMemory.retryPendingJoins(key) } catch { /* independent steps */ }
        if (!live()) return
        try { await memoryHolds?.resolve(key, 'live') } catch { /* saving is independent */ }
        if (!live()) return
        try {
          const result = await threadMemory.flush(key)
          if (live() && (result.kind === 'failed' || (result.kind === 'kept' && threadMemory.outage(key).unsaved > 0))) threadMemoryRetries?.appendFailed(key)
        } catch { if (live()) threadMemoryRetries?.appendFailed(key) }
        if (live()) ownPostLookups?.kick(key)
      },
      onEvent(event) {
        threadMemoryRetryEvents.push(event)
        const outage = 'key' in event ? threadMemory.outage(event.key) : undefined
        dispatchReport(() => threadMemoryReporting?.retryEvent(event, outage))
      },
    })
    // Production resolves the configured set before any durable recovery.
    // Keep the existing readiness seam for callers that build before starting.
    const queueRecovery = Promise.withResolvers<void>()
    const queueReady = queueRecovery.promise
    /** With `opts.delivery`, the run's engines and their lifecycle (built with the composition below). */
    let engines: DeliveryEngines | undefined
    let deliveryLifecycle: DeliveryLifecycle | undefined
    let launchLifecycle: DeliveryLifecycle | undefined
    /** Per key, the ack holds `run.holdAck` asked for, oldest first. */
    const ackHolds = new Map<string, Array<{ enter: () => void; released: Promise<void> }>>()
    /** With `opts.delivery`: its captures for `run.captured()`. */
    let deliveryCaptured: (() => Record<string, unknown>) | undefined
    const deliveryWakes: string[] = []
    let threadMemoryReady = Promise.resolve()
    let unsubscribeThreadMemory: (() => void) | undefined
    /** With `opts.ackReactions`: every acknowledgement stage started and not yet settled (`run.acksSettled`). */
    const ackWork = new Set<Promise<void>>()
    const watchAck = (stage: (key: string, item: QueueItem, finalReceipt?: boolean) => Promise<void>) => (key: string, item: QueueItem, finalReceipt?: boolean): Promise<void> => {
      const work = stage(key, item, finalReceipt)
      ackWork.add(work)
      void work.finally(() => ackWork.delete(work)).catch(() => undefined)
      return work
    }
    const reporting = threadMemory === undefined && !runOpts.ackReactions && !reportsDelivery ? undefined : createDeliveryReporting({
      queue, episodes, persona: getAppliedPersona,
      postOriginalNotice: createOriginalConversationPoster({ clientFor, ownPosts }),
      state: key => ({ up: !stopped && isPersonaUp(key) }), log,
      notify: (key, text) => noticeStack.notifier.notify(key, text), now: connections.clock.now,
      queued: watchAck(createQueuedAckCallback({ reactionsInForce: reactionsInForceFor, clientFor, queue })),
      delivered: watchAck(createDeliveryAckCallback({ reactionsInForce: reactionsInForceFor, clientFor, queue })),
    })
    // As main builds it: its lookup bounds, retries and an injected item's
    // zero-delay preparation on the run's fake clock, its reaction lines in
    // `run.logs`, the applied persona for their names, and its wakes to the
    // run's engines (with `opts.delivery`).
    const preparation = createDeliveryPreparation({
      queue,
      clientFor,
      resolveUserName,
      clock: connections.clock,
      now: connections.clock.now,
      log,
      persona: getAppliedPersona,
      wake: (key) => {
        deliveryWakes.push(key)
        engines?.wake(key)
      },
      onPending: (key) => engines?.wake(key),
      lookupTimeoutMs: runOpts.lookupTimeoutMs,
      // As main binds it, with `opts.deliveryReporting` only.
      ...(reportsDelivery ? { onReceived: (key: string, item: QueueItem) => reporting?.received(key, item) } : {}),
    })
    const memoryHoldEvents: MemoryHoldEvent[] = []
    const heldReleases: Array<{ key: string; seq: number; mode: MemoryHoldMode }> = []
    const memoryHolds = threadMemory === undefined ? undefined : createMemoryHoldResolver({
      canRun: memoryWorkAllowed,
      queue, memory: threadMemory, clock: connections.clock, now: connections.clock.now,
      async release(key, item, mode) {
        heldReleases.push({ key, seq: item.accepted.seq, mode })
        await runOpts.threadMemory?.beforeRelease?.(key)
        return routing.releaseHeld(key, item, mode)
      },
      onEvent(event) {
        memoryHoldEvents.push(event)
        dispatchReport(() => threadMemoryReporting?.holdsEvent(event))
      },
    })
    const resolveMemoryHolds = (key: string) => !stopped && getAppliedPersona(key) ? memoryHolds!.resolve(key, 'live') : Promise.resolve()
    const postHoldEvents: PostHoldEvent[] = []
    const postHoldReleases: Array<{ key: string; seq: number; mode: MemoryHoldMode }> = []
    // As server.ts builds it, with the run's fake clock as HOLD_CLOCK and as the
    // decision time k8 uses, and routing's releaseHeld through a call-time adapter.
    const holdOwner = ownPostJoins
    const postHolds = threadMemory === undefined || holdOwner === undefined ? undefined : createPostHoldResolver({
      canRun: memoryWorkAllowed,
      queue, owner: holdOwner,
      release(key, item, mode) {
        postHoldReleases.push({ key, seq: item.accepted.seq, mode })
        return routing.releaseHeld(key, item, mode)
      },
      onParked: key => resolveMemoryHolds(key),
      clock: connections.clock, decisionNow: connections.clock.now,
      onEvent: event => { postHoldEvents.push(event) },
    })
    // One owner subscription; every event only queues a check of its key.
    const unsubscribePostHolds = postHolds === undefined ? undefined : holdOwner?.subscribe(event => postHolds.check(event.key))
    let queueStartRecovered = false
    /** server.ts's recoverQueueKeyAtStart: the key's queued joins now, then, detached,
     * its Post Hold restart release and k8's 'recovered' resolution, whose compaction
     * follows both saves; the releases are compacted here only when k8 can't judge
     * (unknown) or a failed join recovery keeps it from being asked. In a journal's
     * loading turn after start, k8 takes that journal's holds at once. */
    function recoverQueueKeyAtStart(key: string, loadingTurn = false): void {
      if (!threadMemory || !postHolds || !memoryWorkAllowed(key)) return
      let joinsRecovered = true
      try { recoverQueuedJoins(key, queue, threadMemory) } catch { joinsRecovered = false }
      const resolveMemory = () => joinsRecovered && memoryWorkAllowed(key) ? memoryHolds?.resolve(key, 'recovered', true) : undefined
      const releasing = postHolds.releaseUntracked(key)
      const resolving = loadingTurn ? resolveMemory() : releasing.then(resolveMemory)
      void Promise.all([resolving, releasing]).then(async ([resolved]) => {
        if ((!joinsRecovered || resolved === 'unknown') && memoryWorkAllowed(key)) await queue.compact(key, () => memoryWorkAllowed(key))
      }).catch(() => {})
    }
    const membershipClock = createFakeClock()
    let membership: ChannelMembership | undefined
    let membershipScanner: MembershipScanner | undefined
    let membershipStatus: ReturnType<typeof membershipConnectionListener> | undefined
    let sharedStateReporting: ReturnType<typeof createSharedStateReporting> | undefined
    let unsubscribeSharedStateReporting: (() => void) | undefined
    const coreRouting = createPersonaRouting({
      membership: {
        read: (key, channel, mode) => membership?.read(key, channel, mode) ?? { kind: 'unresolved', reason: 'current-membership-missing' },
        hasUnresolved: (key, channel) => membership?.hasUnresolved(key, channel) ?? true,
        request: key => membership?.request(key),
      },
      getPersonaConfig: appliedConfig,
      reactionsInForce: reactionsInForceFor,
      getBotIdentity: identityFor,
      queue,
      prepare: preparation.prepare,
      ...(threadMemory === undefined ? {} : {
        // As server.ts extends k8's hook: both hold owners, then reporting's
        // correction of a posted storage warning by a held exact save, each isolated.
        onHoldStored: (key: string) => {
          try { void resolveMemoryHolds(key).catch(() => {}) } catch { /* independent hold owners */ }
          try { postHolds?.check(key) } catch { /* independent hold owners */ }
          try { reporting?.holdStored(key) } catch { /* reporting is independent of the holds */ }
        },
        monotonicNow: connections.clock.now,
        // As server.ts binds them: the resolver takes the decision's retention (released
        // with no resolver), and that retention comes from the owner pendingOwnPosts reads.
        postHolds: { held: (key: string, hold: StoredPostHold, retention: () => void) => postHolds ? postHolds.held(key, hold, retention) : retention() },
        pendingOwnPosts: (key: string, channel: string) => pendingOwnPostViews(ownPostJoins?.pendingOwnPosts(key, channel) ?? []),
        retainOwnPostOutcomes: (key: string, operationIds: readonly string[]) => ownPostJoins?.retainOutcomes(key, operationIds) ?? (() => {}),
        // As server.ts binds it: no runner in a dry run, so the hook does nothing.
        onOwnMessage: (...args: Parameters<OwnPostLookups['ownMessage']>) => ownPostLookups?.ownMessage(...args),
      }),
      ...(reporting === undefined ? {} : { onReceived: (key: string, item: QueueItem, mode?: MemoryHoldMode) => reporting.received(key, item, mode) }),
      archive: () => undefined,
      log,
      now: connections.clock.now,
      // As server.ts wires it (beside,
      //): the stored choices and their readability, read at each
      // fungible-mode event from the run's one stored-choice store (the one
      // `run.channelDelivery` exposes). The holder, not that getter: before
      // the start loads the store, and after a refused start, it is
      // undefined, so no stored choice applies and nothing throws.
      getChannelDelivery: () => channelDeliveryStore,
      threadMemory: (key, channel, root) => {
        ownPostJoins?.settleDeferred(key, channel)
        // As server.ts binds it: a queue replay awaiting its repair rewrite holds
        // untrusted joins, so none of that key's threads is not-joined until then.
        if (queue.durabilityPending?.(key)) return 'unknown'
        return threadMemory?.view(key, channel, root) ?? 'unknown'
      },
      ...(threadMemory === undefined ? {} : { joins: {
        stamp: (key: string, channel: string) => controller?.sharedChannels()?.channelStamp(key, channel),
        hasSavedJoin: threadMemory.hasSavedJoin,
        clock: threadMemory.clock,
        addJoin: threadMemory.addJoin,
        saveJoins: threadMemory.saveJoins,
      } }),
      threadStampUndecided: (key, channel) => controller.sharedChannels()?.channelStamp(key, channel)?.kind === 'undecided',
      threadStampEpisodes: episodes.threadStampUndecided,
      // As server.ts wires it: a lost message for a persona that is not up restarts nothing.
      isPersonaUp,
      // As server.ts wires it: the Run Bot Identities are the manager's (absent, every reactor counts as one).
      isRunBotIdentity: (id) => connections.manager.isRunBotIdentity(id),
    })
    /** The routing's ack for the next event of `key`, held until the case releases it when `run.holdAck` asked. */
    const ackFor = (key: string, ack: SlackAck): SlackAck => {
      const hold = ackHolds.get(key)?.shift()
      if (hold === undefined) return ack
      return async () => {
        hold.enter()
        await hold.released
        await ack()
      }
    }
    const routing = {
      ...coreRouting,
      receive: async (...args: Parameters<typeof coreRouting.receive>) => {
        await queueReady
        const [event, ack, keys, ...rest] = args
        return coreRouting.receive(event, typeof keys === 'string' ? ackFor(keys, ack) : ack, keys, ...rest)
      },
      receiveReaction: (event: unknown, ack: SlackAck, key: string, flag?: unknown) =>
        coreRouting.receiveReaction(event, ackFor(key, ack), key, flag),
    }
    connections.onEvent = createPersonaEventRouter({ routing, membership: { observe: (...args) => membership?.observe(...args) ?? false }, clientFor, getPersona: getAppliedPersona, log })
    connections.onStatus = composePersonaStatusListeners(
      (key, status) => membershipStatus?.(key, status),
      createPersonaUpFlushListener(noticeStack.notifier, key => getAppliedPersona(key) !== undefined),
      (key, status) => bringUps.onConnectionStatus(key, status),
      // server.ts's own listener, in its place: an `up` restores retained
      // queued feedback with the usable client (nothing without reporting).
      createQueuedRestorationListener(() => reporting),
      (key, status) => { if (status.state === 'up' && memoryWorkAllowed(key)) ownPostLookups?.kick(key) },
    )

    /**
     * The run's UNAVAILABLE retry timers (`opts.realLaunch`,
     *), as `main()` builds its one controller: on `run.clock`, its
     * lines to `run.logs`, its action `retryLaunch`. Bound below as `main()`
     * binds it: the old-life wait's arm (`setOldLifeWaitBindings`), the hold
     * set's end observer (`createOldLifeHoldEndRetry` over its `runNow`) and
     * the teardown's retry-timer stop. Closed at `run.stop()`.
     */
    const retryTimers: UnavailableRetryController | undefined = realLaunch
      ? createUnavailableRetryController({ log, clock: connections.clock, action: (key) => retryLaunch(key) })
      : undefined
    /** Removes the run's end-retry observer from its hold set (installed with the launch seams). */
    let removeOldLifeEndRetry: (() => void) | undefined

    /**
     * One retry of the run's retry timer for persona `key`: a stand-in for
     * `main()`'s full-mode action over the restart module's retry entry (the
     * harness has no restart module), with its gates in its order: a stopped
     * run, a key outside the applied set, a latched or `ErrInvalidFlags`-held
     * persona and one the relaunch gate refuses stop the timer with the
     * production reason; work that blocks a retry (`personaRetryBlockCause`:
     * a launch in flight, a live-row sequence, an old-life wait step for a
     * hold the persona waits on) is a refusal naming it, with no call. Then
     * the restart path's old-life hook, bound as `main()` binds
     * `RestartDeps.isHeldForOldLife` (`oldLifeHoldStep(persona,
     * 'runRestartWork')`, asked after the shutdown and not-up checks
     *): a held persona is recorded as waiting, the hold's
     * wait started and its timer armed by the step, and the retry is a
     * refusal naming what blocks it (`sequenceWaitingAgainReason`) with no
     * call and no launch record. Else
     * the launch, in the persona's serializer turn, recorded as a `launch`
     * record via `unavailable-retry` with its `action`: a launch that brought
     * the persona up stops the timer (`UNAVAILABLE_RETRY_STOP_RECOVERED`), a
     * `sequence-waiting` one (an old-life hold or a live-row sequence) is a
     * refusal naming what blocks it (`sequenceWaitingAgainReason`), a latch
     * or hold stops it, and any other answer is a refusal.
     */
    async function retryLaunch(key: string): Promise<UnavailableRetryOutcome> {
      const stop = (reason: string): UnavailableRetryOutcome => ({ kind: 'stop', reason })
      if (stopped) return stop(UNAVAILABLE_RETRY_STOP_SHUTDOWN)
      const persona = getAppliedPersona(key)
      if (persona === undefined) return stop(UNAVAILABLE_RETRY_STOP_NOT_APPLIED)
      if (latch.isLatched(key)) return stop(UNAVAILABLE_RETRY_STOP_LATCHED)
      if (invalidFlagsHold.isHeld(key)) return stop(UNAVAILABLE_RETRY_STOP_HELD)
      if (!relaunchGate(key)) return stop(UNAVAILABLE_RETRY_STOP_NOT_UP)
      const blocked = personaRetryBlockCause(key)
      if (blocked !== undefined) return { kind: 'again', reason: retryBlockAgainReason(blocked) }
      if (oldLifeHoldStep(persona, 'runRestartWork')) return { kind: 'again', reason: sequenceWaitingAgainReason(personaRetryBlockCause(key)) }
      const entry = await serializer!.run(key, () => launch(persona, 'unavailable-retry'))
      const action = entry.action
      if (action !== undefined && RETRY_LAUNCH_UP_ACTIONS.has(action)) return stop(UNAVAILABLE_RETRY_STOP_RECOVERED)
      if (action === 'sequence-waiting') return { kind: 'again', reason: sequenceWaitingAgainReason(personaRetryBlockCause(key)) }
      if (action === 'latched') return stop(UNAVAILABLE_RETRY_STOP_LATCHED)
      if (action === 'held') return stop(UNAVAILABLE_RETRY_STOP_HELD)
      return { kind: 'again', reason: UNAVAILABLE_RETRY_AGAIN_LAUNCH_FAILED }
    }

    const composition = realLifecycle ? buildComposition() : undefined
    /** The run's live-row sequence registry (`opts.realLaunch`), built and installed with the launch seams. */
    let sequences: LiveRowSequenceRegistry | undefined
    const delivery = runOpts.delivery === true ? buildDelivery() : undefined

    /** As main's `stopDelivery`: the key's engine, reporting (`opts.deliveryReporting`) and delivery lifecycle stop (nothing without `opts.delivery`). */
    async function stopDeliveryOf(key: string): Promise<void> {
      const stopping = engines?.forget(key)
      if (reportsDelivery) reporting?.forget(key)
      deliveryLifecycle?.forget(key)
      await stopping
    }

    /** The run's delivery (`opts.delivery`); see `ReloadDeliveryDriver`. */
    function buildDelivery(): ReloadDeliveryDriver {
      if (!realLaunch) throw new Error("reload-harness: opts.delivery needs opts.realLaunch (the engines read the launch path's rows)")
      const events: DeliveryEngineEvent[] = []
      const errors: unknown[] = []
      const keyCalls: Array<{ id: string; params: SendKeysParams }> = []
      // Each life (`lives`) is the harness's: this run's clients answer, and append to, what an earlier run's left.
      const client = makeStubClient({
        getFn: (params) => {
          const row = rows.get(params.instance_id)
          if (row === undefined) return errSpawnNotFound()
          return rowGetResult(params.instance_id, row, true)
        },
        sendKeysFn: (params) => {
          keyCalls.push({ id: params.instance_id, params: { ...params } })
          const row = rows.get(params.instance_id)
          if (row === undefined) return errSpawnNotFound()
          const life = lifeOf(params.instance_id, row)
          if (params.no_enter) life.box = params.text ?? ''
          else if (params.key === 'Enter') {
            if (life.box) appendTranscript(life.path, [promptEntry(life.box), replyEntry()])
            life.box = ''
          }
          return {}
        },
      })
      deliveryLifecycle = createDeliveryLifecycle({ clock: connections.clock, onError: (error) => void errors.push(error) })
      const built = createDeliveryEngines({
        queue,
        lifecycle: deliveryLifecycle,
        clock: connections.clock,
        clientFor: async () => client,
        instanceId: personaInstanceId,
        persona: (key) => {
          const persona = getAppliedPersona(key)
          return persona === undefined ? undefined : { cwd: persona.working_directory }
        },
        isUp: (key) => !stopped && isPersonaUp(key),
        isLatched: (key) => latch.isLatched(key),
        isHeld: (key) =>
          invalidFlagsHold.isHeld(key) ||
          composition!.killFailureAlerts.isOpen(key) ||
          waitsOnKillFailedHold(key) ||
          isOwnRowOldLifeHeld(key) ||
          isLiveRowSequenceRunning(key),
        isConnected: (key) => getSessionByPersona(key)?.connected === true,
        // As main binds it: only post-ack intake or recovery may start an
        // item's lookups; an unfixed head waits for its owner's wake.
        prepare: (key, item) => (preparation.owns(key, item.accepted.seq) ? preparation.prepare(key, item) : Promise.resolve()),
        isRestartPendingOrActive: () => false,
        scheduleRestart: (key) => void errors.push(new Error(`reload-harness: delivery asked to restart ${key}`)),
        reconnect: async (key) => void errors.push(new Error(`reload-harness: delivery asked to reconnect ${key}`)),
        // As main's `deliveryEngineEvents.emit`, with `opts.deliveryReporting`: reporting sees each event.
        onEvent: (event) => {
          events.push(event)
          if (reportsDelivery) reporting?.engineEvent(event)
        },
        onError: (_key, error) => void errors.push(error),
      })
      engines = built
      deliveryCaptured = () => {
        const journals = join(stateDir, 'queue')
        return {
          events,
          errors,
          keyCalls,
          // What the engines read and the queue wrote: every life's transcript and every key's journal.
          transcripts: [...transcripts.values()].flat().map((path) => writtenFile(path)),
          journals: existsSync(journals) ? readdirSync(journals).map((name) => writtenFile(join(journals, name))) : [],
        }
      }
      return {
        texts: (name) => {
          const id = personaInstanceId(personaKey(name))
          return keyCalls.filter((c) => c.id === id && c.params.no_enter === true).map((c) => c.params.text ?? '')
        },
        events,
        wakes: deliveryWakes,
        errors,
        owns: (name, seq) => preparation.owns(personaKey(name), seq),
        transcripts: (name) => [...(transcripts.get(personaInstanceId(personaKey(name))) ?? [])],
        async untilClockOnly(predicate, limitMs = 300_000) {
          const clock = connections.clock
          const end = clock.now() + limitMs
          await clock.flush()
          while (!predicate() && clock.now() < end) {
            await clock.advanceTo(Math.min(end, clock.now() + DELIVERY_ROW_POLL_MS / 2))
          }
          if (!predicate()) throw new Error(`reload-harness: clock-only delivery condition was not reached by ${clock.now()} ms`)
        },
        async until(predicate, limitMs = 300_000) {
          const clock = connections.clock
          const end = clock.now() + limitMs
          /** A few event-loop turns: long enough for a tick that is not blocked, never a real delay. */
          const turns = async (): Promise<void> => {
            for (let i = 0; i < 20; i++) await new Promise<void>((done) => setImmediate(done))
          }
          while (!predicate() && clock.now() < end) {
            await clock.advanceTo(Math.min(end, clock.now() + DELIVERY_ROW_POLL_MS / 2))
            // An engine whose tick waits on a held preparation stays busy; the others go on.
            for (const persona of serverConfig()?.personas.filter(isSupportedPersona) ?? []) {
              if (built.running(persona.key)) await Promise.race([built.tick(persona.key), turns()])
            }
          }
          if (!predicate()) throw new Error(`reload-harness: the delivery condition was not reached by ${clock.now()} ms`)
        },
      }
    }

    /** The real composition over this run (`opts.realLifecycle`); see `RealLifecycleComposition`. */
    function buildComposition(): RealLifecycleComposition & {
      readonly client: unknown
      readonly killFailureAlerts: KillFailureAlerts
      readonly recordStartupError: (classLabel: string, entry: string) => void
    } {
      const calls: Array<readonly [string, string]> = []
      const agentDirector = makeStubCallLog()
      const agentDirectorOrder: string[] = []
      const agentDirectorCalls: AgentDirectorCall[] = []
      /** Whether a spawn of `id` leaves its row `pending` (`opts.leaveSpawnsPending`); none by default. */
      const spawnsLeftPending = (id: string): boolean => runOpts.leaveSpawnsPending?.(id) === true
      const stub = makeStubClient({ ...runOpts.agentDirector, ...agentDirector })
      const reconnectDrafts = new Set<string>()
      /** Log `call`, run `body`, and note on `call` how it ended. */
      async function tracked<T>(call: AgentDirectorCall, body: () => Promise<T>): Promise<T> {
        agentDirectorCalls.push(call)
        try {
          const result = await body()
          call.result = 'ok'
          return result
        } catch (err) {
          call.result = errorName(err)
          throw err
        }
      }
      /** A row the table holds for `id`, or ErrSpawnNotFound (agent-director's answer for an unknown instance). */
      const rowFor = (id: string) => {
        const row = rows.get(id)
        if (row === undefined) throw errSpawnNotFound()
        return row
      }
      // The stub behind the harness's row table: each verb goes through the
      // stub first (its captures and scripted outcomes), then acts on the row.
      const client = {
        ...stub,
        kill(params: Parameters<typeof stub.kill>[0]) {
          const id = params.instance_id
          agentDirectorOrder.push(`kill ${id}`)
          return tracked({ verb: 'kill', id }, async () => {
            const result = await stub.kill(params)
            const row = rows.get(id)
            if (row !== undefined && runOpts.killLeavesRowLive?.(id) !== true) row.state = 'ended'
            return result
          })
        },
        // No CSCB path deletes a row: a delete is
        // only recorded (`agentDirectorOrder`, `instanceCallsOf`), so a case's
        // exact expectation fails on it, and it changes no row.
        delete(params: Parameters<typeof stub.delete>[0]) {
          const ids = params.instance_id
          agentDirectorOrder.push(`delete ${ids.join(',')}`)
          return tracked({ verb: 'delete', id: ids.join(',') }, () => stub.delete(params))
        },
        spawn(params: SpawnParams) {
          const id = String(params.instance_id)
          const labels = parseLabels(params.label)
          const reuse = params.reuse_finished === true
          const call: AgentDirectorCall = {
            verb: 'spawn',
            id,
            cwd: params.cwd,
            claudeConfigDir: params.extra_env?.['CLAUDE_CONFIG_DIR'],
            configDirLabel: labels[CONFIG_DIR_LABEL],
            reuse,
            agent: params.agent,
            template: params.template,
          }
          return tracked(call, async () => {
            // agent-director's reuse replaces a finished row with a new life
            // (or creates a missing one) and collides with a live one; a
            // plain spawn collides with any row.
            const existing = rows.get(id)
            if (existing !== undefined && !(reuse && AGENT_DIRECTOR_DEAD_STATES.has(existing.state))) {
              agentDirector.spawnCalls.push(params)
              throw errInstanceIdCollision()
            }
            const result = await stub.spawn(params)
            // the new life runs on the spawn's own Agent, whatever the row's old one was.
            const agent = String(params.agent)
            // A spawn `opts.leaveSpawnsPending` picks leaves its row `pending`, with a launch start, until the case moves it.
            rows.set(
              id,
              spawnsLeftPending(id)
                ? { state: 'pending', cwd: params.cwd, agent, labels, launchStartedAt: SAMPLE_LAUNCH_START_DEFAULT }
                : { state: 'waiting', cwd: params.cwd, agent, labels },
            )
            return result
          })
        },
        resume(params: Parameters<typeof stub.resume>[0]) {
          const id = params.instance_id
          return tracked({ verb: 'resume', id }, async () => {
            const result = await stub.resume(params)
            rowFor(id).state = 'waiting'
            return result
          })
        },
        get(params: Parameters<typeof stub.get>[0]) {
          const id = params.instance_id
          return tracked({ verb: 'get', id }, async () => {
            agentDirector.getCalls.push(params)
            const row = rowFor(id)
            return rowGetResult(id, row, runOpts.delivery === true)
          })
        },
        status(params: Parameters<typeof stub.status>[0]) {
          const id = params.instance_id
          return tracked({ verb: 'status', id }, async () => {
            agentDirector.statusCalls.push(params)
            const row = rowFor(id)
            // A working instance's turn is over by the first poll.
            if (row.state === 'working') row.state = 'waiting'
            return { state: row.state, ...launchStartOf(row) }
          })
        },
        sendKeys: (params: Parameters<typeof stub.sendKeys>[0]) =>
          tracked({ verb: 'sendKeys', id: params.instance_id }, async () => {
            const result = await stub.sendKeys(params)
            if (params.no_enter && params.text === `/mcp reconnect ${MCP_SERVER_NAME}`) reconnectDrafts.add(params.instance_id)
            if (params.key === 'Enter' && reconnectDrafts.delete(params.instance_id)) {
              const persona = serverConfig()?.personas.filter(isSupportedPersona).find(p => personaInstanceId(p.key) === params.instance_id)
              if (persona) runOpts.onReconnectEnter?.(persona.key, () => registerRunSession(persona.name))
            }
            return result
          }),
        readPane: (params: Parameters<typeof stub.readPane>[0]) =>
          tracked({ verb: 'readPane', id: params.instance_id }, () => stub.readPane(params)),
        findMissing: (params: Parameters<typeof stub.findMissing>[0]) =>
          tracked({ verb: 'findMissing' }, () => stub.findMissing(params)),
        makeTemplate: (params: MakeTemplateParams) => tracked({ verb: 'makeTemplate' }, () => stub.makeTemplate(params)),
      }
      // The real kill and its reads run through withOutageDetection, whose
      // module state this installs (reset by `h.cleanup()`).
      initOutageState({
        getClient: () => client as unknown as ReturnType<Parameters<typeof initOutageState>[0]['getClient']>,
        notify: (key) => void calls.push(['outage-notice', key]),
      })
      outageStateInstalled = true
      // As main builds them: the kill-failure alerts over
      // the run's notice episodes, a key configured while the run's applied
      // configuration holds it, and the log-only route (production's
      // `recordStartupError`) recorded in `killFailureEntries`, never Slack.
      const killFailureEntries: Array<{ classLabel: string; entry: string }> = []
      const killFailureAlerts = createKillFailureAlerts({
        episodes,
        log,
        isConfigured: (key) => getAppliedPersona(key) !== undefined,
        logOnly: (classLabel, entry) => void killFailureEntries.push({ classLabel, entry }),
      })
      /** A recording dependency: logs `[member, key]`, then returns `result(key)`. */
      const rec =
        <R>(member: string, result: (key: string) => R = () => undefined as R) =>
        (key: string): R => {
          calls.push([member, key])
          return result(key)
        }
      const lifecycle = createPersonaLifecycle({
        serialize: serializer!.run,
        bringUps: {
          bringUp: (persona, applied, options) => {
            calls.push(['bringUps.bringUp', persona.key])
            return bringUps.bringUp(persona, applied, options)
          },
          cancel: rec('bringUps.cancel', (key) => bringUps.cancel(key)),
          // A query (a recovery's re-check): not recorded.
          state: (key) => bringUps.state(key),
          changeCredentials: (persona, applied, changeConnections, hooks) => {
            calls.push(['bringUps.changeCredentials', persona.key])
            return bringUps.changeCredentials(persona, applied, changeConnections, hooks)
          },
        },
        connections: {
          stop: rec('connections.stop', (key) => connections.manager.stop(key)),
          // Every argument forwarded: the lifecycle's DM forget runs in `beforeSwap`.
          reconnectCredentials: (key, tokens, onLaterOutcome, beforeSwap) => {
            calls.push(['connections.reconnectCredentials', key])
            return connections.manager.reconnectCredentials(key, tokens, onLaterOutcome, beforeSwap)
          },
          replaceRetryTokens: (key, tokens) => {
            calls.push(['connections.replaceRetryTokens', key])
            return connections.manager.replaceRetryTokens(key, tokens)
          },
        },
        // The run's routing's per-key forget, as server.ts binds it, so a
        // torn-down key's dedupe store and heard set are dropped, its
        // preparation life ends (no lookup it started appends, logs, wakes or
        // retries) and, with `opts.delivery`, its engine and delivery
        // lifecycle stop.
        routing: { forget: rec('routing.forget', (key) => {
          reporting?.forget(key)
          sharedStateReporting?.forget(key)
          if (threadMemory === undefined) { routing.forget(key); preparation.forget(key) }
          else forgetPersonaState(key, [k => routing.forget(k), k => preparation.forget(k), k => memoryHolds!.forget(k), k => postHolds?.forget(k), k => threadMemoryRetries!.forget(k), k => ownPostLookups?.forget(k), k => ownPostJoins?.forget(k), k => threadMemory.forget(k)])
          void engines?.forget(key)
          deliveryLifecycle?.forget(key)
        }) },
        ...(threadMemory === undefined ? {} : { cancelThreadMemory: (key: string) => forgetPersonaState(key, [
          k => threadMemoryRetries!.forget(k), k => ownPostLookups?.forget(k), k => memoryHolds!.forget(k), k => postHolds?.forget(k),
        ]), loadThreadMemory: async (key: string) => {
          if (!memoryWorkAllowed(key)) return
          await threadMemory.loadKey(key)
          if (memoryWorkAllowed(key)) {
            recoverQueuedJoins(key, queue, threadMemory)
            // As server.ts: the bring-up's Post Hold release, then k8's resolution.
            void postHolds?.releaseUntracked(key).then(() => {
              if (memoryWorkAllowed(key)) return memoryHolds!.resolve(key, 'recovered')
            }).catch(() => {})
            ownPostLookups?.kick(key)
          }
        } }),
        // The real tracker's per-key forget, as server.ts binds it, so a key
        // added again starts with no ack-reaction entry.
        forgetAcks: rec('forgetAcks', (key) => forgetPersonaAcks(key)),
        forgetReactionsInForce: rec('forgetReactionsInForce', (key) => forgetReactionsInForce(key)),
        // The run's one destination resolver, which the notices post through.
        destinations: { forget: rec('destinations.forget', (key) => noticeStack.destinations.forget(key)) },
        destinationHold: { cancel: rec('destinationHold.cancel', key => { if (threadMemory || runOpts.sharedStateReports) noticeStack.hold.cancel(key) }) },
        notifier: threadMemory || runOpts.sharedStateReports ? noticeStack.notifier : { forget: rec('notifier.forget', () => 0) },
        appliedPersonas: () => controller.applied()?.config.personas ?? [],
        dryRun,
        isShuttingDown: () => stopped,
        incarnationFor: key => controller.sharedChannels()?.incarnation(key),
        suspendService: rec('suspendService', key => {
          deliveryLifecycle?.clearDeferred(key)
          reporting?.suspend(key)
          cancelRestartTimer(key)
          retryTimers?.stop(key, UNAVAILABLE_RETRY_STOP_NOT_UP)
        }),
        log,
        // As main binds it: a teardown stops the

        // As main binds it: right after the

        // manager's stop entry (with a realLaunch run's registry installed;
        // with none it stops nothing).
        stopLiveRowSequence: rec('stopLiveRowSequence', (key) => runOpts.threadMemory?.stopSequence?.(key) ?? stopLiveRowSequence(key, LIVE_ROW_STOP_TEARDOWN)),
        whenLaunchSettled: rec('whenLaunchSettled', (key) => whenLaunchSettled(key)),
        cancelRestartTimer: rec('cancelRestartTimer', () => false),
        // With the real launch path, as main() binds it: the run's retry
        // timers stop the key's timer; else a recording
        // no-op, as such a run arms no UNAVAILABLE retry timer.
        stopRetryTimer: rec('stopRetryTimer', (key) => retryTimers?.stop(key, UNAVAILABLE_RETRY_STOP_TORN_DOWN)),
        // With the real launch path, as main binds it:
        // right after each retry-timer stop before the kill, the key is
        // forgotten from every old-life hold's waiting record, and a wait no
        // persona left in the applied configuration waits on is stopped.
        ...(realLaunch ? { forgetOldLifeWaits: rec('forgetOldLifeWaits', (key) => forgetOldLifeWaits(key)) } : {}),
        forgetFailures: rec('forgetFailures'),
        forgetDisconnectedStreak: rec('forgetDisconnectedStreak'),
        // As main binds them: the run's latch
        // forgets the key silently, then the run's episodes end every kind of
        // the key's episode (its CONFLICT episode included), silently.
        forgetConflictLatch: rec('forgetConflictLatch', (key) => latch.forget(key)),
        // As main binds it: the run's hold forgets
        // the key silently (no post, no retry), right after its latch.
        forgetInvalidFlagsHold: rec('forgetInvalidFlagsHold', (key) => invalidFlagsHold.forget(key)),
        forgetNoticeEpisodes: rec('forgetNoticeEpisodes', (key) => episodes.forget(key)),
        resetOutageState: (keys) => {
          for (const key of keys) calls.push(['resetOutageState', key])
        },
        forgetPersonaPrompts: rec('forgetPersonaPrompts', () => 0),
        dropSession: rec('dropSession', dropPersonaSession),
        // As main binds it: the
        // teardown's kill with the bounded retry, its waits between tries on
        // the run's fake clock (`run.clock`), never a real timer; there is no
        // delete, so the row is kept whatever the outcome.
        killInstance: (key) => {
          calls.push(['killInstance', key])
          return killPersonaInstanceForTeardown(key, { clock: connections.clock })
        },
        // As main binds it: the retry's kill-failure alert
        // decision through the run's kill-failure alerts, with the context
        // 'persona teardown' (the log-only route: `killFailureEntries`).
        raiseKillFailureAlert: (key, decision) => {
          calls.push(['raiseKillFailureAlert', key])
          return killFailureAlerts.raise({ key, decision, latched: false, context: KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN })
        },
        forgetReplyReminders: rec('forgetReplyReminders', async () => undefined),
        // With `opts.delivery`, as main binds it: the key's engine and
        // delivery lifecycle stop (not recorded, so the calls match a run without).
        ...(runOpts.delivery === true ? { stopDelivery: (key: string) => stopDeliveryOf(key) } : {}),
        storageCheck: (persona) => void calls.push(['storageCheck', persona.key]),
        launch: async (persona) => {
          calls.push(['launch', persona.key])
          await launch(persona, 'apply')
        },
      })
      return {
        lifecycle,
        agentDirector,
        agentDirectorOrder,
        calls,
        agentDirectorCalls,
        instanceCallsOf: (name) => {
          const id = personaInstanceId(personaKey(name))
          return agentDirectorCalls.filter((c) => c.id === id && INSTANCE_VERBS.has(c.verb))
        },
        holdFindMissing: () => holdFindMissing(stub),
        holdSpawns: (shouldHold) => holdSpawns(stub, shouldHold),
        killFailureEntries,
        client,
        killFailureAlerts,
        // The old-life wait's startup-errors recorder (production's
        // `recordStartupError`): into the same log-only record.
        recordStartupError: (classLabel: string, entry: string) => void killFailureEntries.push({ classLabel, entry }),
      }
    }

    const timeline: LifecycleTimelineEntry[] = []
    const gates = new Map<string, { enter: () => void; wait: Promise<void> }>()

    /** One `timeline` entry. */
    function onTimeline(op: LifecycleGateOp, key: string, phase: LifecycleTimelineEntry['phase']): void {
      timeline.push({ op, key, phase })
    }

    /**
     * One apply-time call of `op` for `key`: its `start` entry, then the
     * test's gate (if one was set with `hold`), then `body`, then `settled`
     * or `rejected`.
     */
    async function gated<T>(op: LifecycleGateOp, key: string, body: () => Promise<T>): Promise<T> {
      onTimeline(op, key, 'start')
      let result: T
      try {
        const gate = gates.get(`${op} ${key}`)
        if (gate !== undefined) {
          gates.delete(`${op} ${key}`)
          gate.enter()
          await gate.wait
        }
        result = await body()
      } catch (err) {
        onTimeline(op, key, 'rejected')
        throw err
      }
      onTimeline(op, key, 'settled')
      return result
    }

    /** One persona's bring-up through the real controller, then its recorded launch when up. */
    async function bringUpAndLaunch(
      persona: Persona,
      applied: PersonaConfig,
      via: ReloadLifecycleVia,
      entry: ReloadLifecycleRecord = record('bring-up', persona.key, via),
    ): Promise<void> {
      entry.result = await bringUps.bringUp(persona, applied.personas)
      if (entry.result.outcome === 'up') await launch(persona, via)
    }

    /**
     * Refuse a stand-in call that would diverge from the lifecycle
     * (`createPersonaLifecycle`): recorded for `h.cleanup()`, then thrown.
     */
    function needsRealLifecycle(what: string, persona: PersonaFields, reason: string): never {
      const message = `reload-harness: the stand-in ${what} of ${JSON.stringify(persona.name)} would diverge from the lifecycle (${reason}): pass opts.realLifecycle`
      standInRefusals.push(message)
      throw new Error(message)
    }

    /**
     * Whether the persona has had a `dm` destination in this run (the start
     * configuration, any applied one or the entry the call got): the run's
     * destination resolver may then hold a cached DM conversation for it,
     * which the lifecycle forgets and the stand-ins do not. A channel
     * destination never caches one.
     */
    function mayHaveCachedDm(persona: PersonaFields): boolean {
      const entries = [...startPasses, ...appliedConfigs].flatMap((c) => c.personas.filter((p) => p.key === persona.key))
      return [persona, ...entries].some((p) => p.permission_prompts === DM_DESTINATION)
    }

    /**
     * The stand-in recovery bring-up (no composition), for a persona still
     * broken by its credentials when it runs: its bring-up state cancelled
     * and its connection stopped, then brought up afresh, as the lifecycle
     * does. A persona no longer broken by its credentials (the lifecycle
     * applies the change as a reconnect), or one that may hold a cached DM
     * conversation (the lifecycle forgets it), needs the real composition.
     */
    async function standInRecovery(persona: Persona, applied: PersonaConfig, entry: ReloadLifecycleRecord): Promise<void> {
      if (!isCredentialsBroken(bringUps.state(persona.key))) {
        needsRealLifecycle('recovery bring-up', persona, 'it is no longer broken by its credentials')
      }
      if (mayHaveCachedDm(persona)) needsRealLifecycle('recovery bring-up', persona, 'it has had a dm destination')
      bringUps.cancel(persona.key)
      await connections.manager.stop(persona.key)
      await bringUpAndLaunch(persona, applied, 'apply', entry)
    }

    const ops: Required<ReloadLifecycleOps> = {
      async startBringUp(applied) {
        await queueReady
        if (threadMemory) await threadMemoryReady
        if (runOpts.beforeStartBringUp) await runOpts.beforeStartBringUp(run)
        startPasses.push(applied)
        connections.config = applied
        await Promise.all(applied.personas.filter(isSupportedPersona).map((persona) => bringUpAndLaunch(persona, applied, 'start')))
        if (startHold !== undefined) await startHold
        const sharedStateKeys = controller.applied()?.config.personas.map(persona => persona.key) ?? []
        if (controller.repairActivated()) sharedStateReporting?.repairActivated(sharedStateKeys)
        sharedStateReporting?.checkAll(sharedStateKeys)
      },
      async bringUp(persona, applied, options?: ApplyBringUpOptions) {
        connections.config = applied
        const recovery = options?.recovery === true
        if (composition === undefined && !recovery) {
          await gated('bring-up', persona.key, () => bringUpAndLaunch(persona, applied, 'apply'))
          return
        }
        const entry = record('bring-up', persona.key, 'apply', recovery ? { recovery: true } : {})
        await gated('bring-up', persona.key, async () => {
          if (composition === undefined) await standInRecovery(persona, applied, entry)
          else entry.result = await composition.lifecycle.bringUp(persona, applied, options)
        })
      },
      async teardown(persona) {
        record('teardown', persona.key, 'apply')
        try { await gated('teardown', persona.key, async () => {
          if (composition !== undefined) {
            await composition.lifecycle.teardown(persona)
            return
          }
          // The old half of a destructive modify keeps its key applied, so
          // its new half would post through a DM conversation the lifecycle
          // forgets and the stand-in does not.
          const stillApplied = controller.applied()?.config.personas.some((p) => p.key === persona.key) === true
          if (stillApplied && mayHaveCachedDm(persona)) {
            needsRealLifecycle('destructive-modify teardown', persona, 'it has had a dm destination')
          }
          bringUps.cancel(persona.key)
          await connections.manager.stop(persona.key)
        }) } finally {
          if (!serverConfig()?.personas.some(p => p.key === persona.key)) {
            threadMemoryRetries?.forget(persona.key, 'removal')
            ownPostLookups?.forget(persona.key)
            ownPostJoins?.forget(persona.key)
            postHolds?.forget(persona.key)
            await threadMemory?.remove(persona.key)
          }
        }
      },
      async reconnectCredentials(persona, applied) {
        connections.config = applied
        const entry = record('reconnect', persona.key, 'apply')
        // The result goes back to the step bodies: a `credentials-broken` one
        // leaves the persona to step 5's recovery bring-up.
        return gated('reconnect', persona.key, async () => {
          if (composition !== undefined) {
            entry.change = await composition.lifecycle.reconnectCredentials(persona, applied)
            return entry.change
          }
          // The stand-in: the real controller's change over the manager. The
          // lifecycle also forgets the cached DM conversation right before the
          // swap; a persona that may hold one needs the real composition.
          if (mayHaveCachedDm(persona)) needsRealLifecycle('credentials reconnect', persona, 'it has had a dm destination')
          entry.change = await bringUps.changeCredentials(persona, applied.personas, connections.manager)
          return entry.change
        })
      },
      async updateInPlace(change: InPlaceApplyInput) {
        const { key } = change.persona
        records.push({ op: 'update-in-place', key, via: 'apply', settings: [...change.settings] })
        await gated('update-in-place', key, async () => {
          if (composition !== undefined) await composition.lifecycle.updateInPlace(change)
        })
      },
    }

    function latestResolvedBringUp(key: string): ReloadLifecycleRecord | undefined {
      return records.filter((r) => r.op === 'bring-up' && r.key === key && r.result !== undefined).at(-1)
    }

    const lifecycle: ReloadLifecycleRecorder = {
      ops,
      records,
      startPasses,
      timeline,
      of: (op) => records.filter((r) => r.op === op),
      keys: (op) => records.filter((r) => r.op === op).map((r) => r.key),
      outcome: (key) => latestResolvedBringUp(key)?.result?.outcome,
      classes: (key) => latestResolvedBringUp(key)?.result?.failures.map((f) => f.class) ?? [],
      holdStartPass() {
        let release!: () => void
        let fail!: (err: Error) => void
        startHold = new Promise<void>((done, reject) => {
          release = done
          fail = reject
        })
        // Handled here too, so a `fail` before the pass reaches its await is no unhandled rejection.
        startHold.catch(() => undefined)
        return Object.assign(() => release(), { fail })
      },
      hold(op: LifecycleGateOp, key: string) {
        let enter!: () => void
        let release!: () => void
        let fail!: (err: Error) => void
        const entered = new Promise<void>((done) => (enter = done))
        const wait = new Promise<void>((done, reject) => {
          release = done
          fail = reject
        })
        // Handled here too, so a `fail` before the call arrives is no unhandled rejection.
        wait.catch(() => undefined)
        gates.set(`${op} ${key}`, { enter, wait })
        return { entered, release: () => release(), fail: (err) => fail(err) }
      },
    }

    const ticks = createManualTickDriver()
    const tickCredentialsReads: string[] = []
    const tickDirectoryChecks: string[] = []
    const promptFileChecks: string[] = []
    const promptFileOverride = runOpts.operatorPromptFileProblem
    const checkPromptFile =
      promptFileOverride === undefined
        ? undefined
        : (path: string) => {
            promptFileChecks.push(path)
            return promptFileOverride(path, (p) => operatorPromptFileProblem(p))
          }
    const credentialsFs: Partial<CredentialsFs> = {
      ...runOpts.credentialsFs,
      openFile: (path) => {
        tickCredentialsReads.push(path)
        return (runOpts.credentialsFs?.openFile ?? DEFAULT_CREDENTIALS_FS.openFile)(path)
      },
    }
    const workingDirectoryFs: Partial<WorkingDirectoryFs> = {
      stat: (path) => {
        tickDirectoryChecks.push(path)
        return DEFAULT_WORKING_DIRECTORY_FS.stat(path)
      },
    }
    // The run's writer path over one failure seam: every writer call is
    // recorded in `writes`, in order, and passes `opts.beforeWrite` and
    // `opts.stopBeforeWrite`, whichever seam it goes through.
    const writerOver = (seam: FailureSeam) => (path: string, bytes: Uint8Array): void => {
      if (stopImage === undefined && (typeof runOpts.stopBeforeWrite === 'function' ? runOpts.stopBeforeWrite(path, bytes) : runOpts.stopBeforeWrite === path)) {
        stopImage = diskImage()
        runsStoppedBeforeWrite.add(run)
      }
      runOpts.beforeWrite?.(path, bytes)
      try {
        durableWriteFileSync(path, bytes, seam.forPath(path))
      } catch (err) {
        writes.push({ path, ok: false })
        throw err
      }
      writes.push({ path, ok: true })
      runOpts.afterWrite?.(path, bytes)
    }
    // The run's writer and delete: the controller's, and the retired-key
    // store's, so both reach the disk through the same seams and records.
    const write = writerOver(writeSeam)
    // The stored-choice store's writer: the same writer
    // path, over its own failure seam (`h.failChannelDeliveryWrites`), so
    // `h.failWrites` never fails a stored-choice write and neither seam
    // counts the other's calls.
    const writeChannelDelivery = writerOver(channelDeliveryWriteSeam)
    const remove = (path: string): boolean => {
      let removed: boolean
      try {
        removed = durableUnlinkSync(path, removeSeam.fs)
      } catch (err) {
        const unsynced = err instanceof DurableUnlinkUnsyncedError
        removes.push(unsynced ? { path, ok: true, removed: true, unsynced } : { path, ok: false, removed: undefined, unsynced })
        throw err
      }
      removes.push({ path, ok: true, removed, unsynced: false })
      return removed
    }
    // As main loads its one store before the start resolution.
    const loadedRetiredKeys = loadRetiredKeyStore(stateDir, { write, remove, log, now: () => connections.clock.now() })
    if (loadedRetiredKeys.kind !== 'loaded') {
      throw new Error(`reload-harness: the run cannot load the retired-key record: ${loadedRetiredKeys.message}`)
    }
    const retiredKeys = loadedRetiredKeys.store
    const handoffOutcomeSink = createHandoffOutcomeSink({ stateDir, log, now: connections.clock.now })
    // As main builds its one set beside the store: in
    // memory only, so each run (a server start) begins with none.
    const oldLifeHolds = createOldLifeHoldSet({ log })
    /**
     * The run's one stored-choice store: loaded by
     * `run.resolveStart()` once the start resolves to an applied
     * configuration, as `main()` loads its one store; undefined before that
     * and after a refused start.
     */
    let channelDeliveryStore: ChannelDeliveryStore | undefined
    /**
     * As `main()` loads it: right after the start
     * resolved the configuration it runs and before the start bring-up pass,
     * behind no branch (both modes, dry run too), the start rules over the
     * applied personas and the run's retired-key store. Its lines go to
     * `run.logs`, its clock is `run.clock`, its writes take the run's writer
     * path over its own failure seam and its deletes the run's delete.
     */
    function loadChannelDeliveryForStart(start: PersonaConfig): void {
      const authority = controller.sharedChannels()
      if (!authority) throw new Error('reload-harness: resolved start has no shared authority')
      channelDeliveryStore = createChannelDeliveryStore(authority, (key, channel) =>
        !dryRun && !stopped && isPersonaUp(key) && membership?.read(key, channel, 'open').kind === 'eligible')
      const wireMembership = () => {
        membership = createChannelMembership({ authority, dryRun, log, requestReconciliation: key => membershipScanner?.request(key) })
        if (runOpts.sharedStateReports) {
          sharedStateReporting = createSharedStateReporting({
            episodes, persona: getAppliedPersona, log, authority, membership,
            mode: () => channelModeOf(appliedConfig()),
            scanStatus: key => membershipScanner?.status(key) ?? { state: 'unverified', pages: 0, positives: 0 },
            scanEnded: key => membershipScanner?.ended(key) ?? false,
          })
          let sharedStateCheckPending = false
          unsubscribeSharedStateReporting = authority.watch(() => {
            if (stopped || sharedStateCheckPending) return
            sharedStateCheckPending = true
            queueMicrotask(() => {
              sharedStateCheckPending = false
              if (!stopped) sharedStateReporting?.checkAll(appliedConfig()?.personas.map(persona => persona.key) ?? [])
            })
          })
        }
        membershipScanner = createMembershipScanner({ authority, membership, connections: connections.manager, clock: membershipClock, dryRun, log,
          ...(runOpts.sharedStateReports ? { onStatus: (key: string) => sharedStateReporting?.check(key) } : {}),
        })
        membershipStatus = membershipConnectionListener(membership, membershipScanner, connections.manager, dryRun)
      }
      if (threadMemory) {
        unsubscribeThreadMemory = authority.subscribeThreadView(() => {
          if (stopped) return
          threadMemory.published()
          for (const persona of serverConfig()?.personas.filter(isSupportedPersona) ?? []) {
            ownPostJoins?.onSharedStatePublished(persona.key)
            if (memoryWorkAllowed(persona.key)) ownPostLookups?.kick(persona.key)
          }
          for (const key of queue.keys()) if (getAppliedPersona(key)) void memoryHolds!.retryPending(key)
        })
        threadMemoryReady = queueReady.then(() => {
          for (const key of queue.keys()) if (memoryWorkAllowed(key)) for (const hold of queue.unresolvedHolds(key)) threadMemory.advancePast(key, hold.arrived_at)
          threadMemory.startMaintenance()
          return threadMemory.activate()
        }).then(() => {
          for (const persona of serverConfig()?.personas.filter(isSupportedPersona) ?? []) ownPostLookups?.journalRead(persona.key)
          for (const key of queue.keys()) recoverQueueKeyAtStart(key)
          queueStartRecovered = true
          for (const persona of serverConfig()?.personas.filter(isSupportedPersona) ?? []) ownPostLookups?.kick(persona.key)
          queue.startMaintenance()
          threadMemoryReporting = createThreadMemoryReporting({
            episodes, persona: getAppliedPersona, log,
            threadHybridChannels: key => authority.threadView().threadHybridChannels(key),
            outage: key => threadMemory.outage(key),
          })
          for (const report of bufferedReports.splice(0)) dispatchReport(report)
          threadMemoryReporting.startupFindings(threadMemorySeal!.startupFindings())
          wireMembership()
        })
      } else wireMembership()
    }
    controller = createReloadController({
      now: () => connections.clock.now(),
      membership: () => membership,
      // As main binds it (step 1, for each key it records): with
      // `opts.delivery` the key's engine and delivery lifecycle stop.
      stopDelivery: runOpts.stopDelivery ?? stopDeliveryOf,
      queueOpenCount: queue.openCount,
      onQueueRetained: key => queue.retained(key),
      paths,
      retiredKeys,
      handoffOutcomeSink,
      // As main passes it: an accessor
      // over the run's one stored-choice store, with main()'s guard for an
      // apply before the start loaded it.
      channelDelivery: () => {
        if (channelDeliveryStore === undefined) throw new Error('a confirmed apply ran before the start loaded the stored-choice store')
        return channelDeliveryStore
      },
      // As main passes it: apply step 1 begins its holds in
      // the run's one set, the set a realLaunch run installs for the session
      // manager.
      oldLifeHolds,
      // As main binds it: apply step 1 stops the

      // stood; with the real launch path also the session manager's real stop

      lifecycle: ops,
      log,
      write,
      remove,
      tickDriver: runOpts.tickDriver?.({ clock: connections.clock, log }) ?? ticks,
      dryRun,
      heldCredentialsDigest: (key) => {
        const held = (k: string) => bringUps.credentialsDigest(k)
        return runOpts.heldCredentialsDigest === undefined ? held(key) : runOpts.heldCredentialsDigest(key, held)
      },
      bringUpState: (key) => {
        const state = (k: string) => bringUps.state(k)
        return runOpts.bringUpState === undefined ? state(key) : runOpts.bringUpState(key, state)
      },
      operatorPromptFileProblem: checkPromptFile,
      checkConfigDir: runOpts.checkConfigDir && (persona => runOpts.checkConfigDir!(persona, p => checkPersonaConfigDir(p, { home }))),
      credentialsFs,
      workingDirectoryFs,
      slackClientFactory: connections.slack.factory,
      home,
      configFs: runOpts.configFs,
      applySteps: runOpts.applySteps,
      onApplied: (config) => {
        appliedConfigs.push(config)
        runOpts.onApplied?.(config)
        const hook = applyHook
        applyHook = undefined
        hook?.(config)
        sharedStateReporting?.reloadApplied()
      },
      onApplyFailed: failure => {
        sharedStateReporting?.reloadApplyFailed(failure)
        runOpts.onApplyFailed?.(failure)
      },
      // As main binds it: once the apply's steps have settled, the
      // preparation reclaims the applied keys' claimed work under their lives
      // now, detached (its promise is the controller's, which awaits nothing).
      onApplySettled: (config, serviceKeys) => {
        settledConfigs.push(config)
        const reclaiming = preparation.reclaim(serviceKeys)
        const observed = runOpts.onApplySettled?.(config, serviceKeys)
        return observed === undefined ? reclaiming : observed
      },
    })

    /** Every persona key with a stub: those registered at build, then those whose credentials were written later. */
    const stubKeys = dryRun ? [] : connections.personas.map((p) => p.key)
    // Append-only registration: retiring/replacing a client must never discard
    // its log, and adding a stream must not shift any other stream's cursor.
    const slackStreams = new Map<StubSlack, string>(stubKeys.map(key => [connections.slack.persona(key), key]))
    /** Per key: the harness label of the set registered as the persona's `INITIAL_CREDENTIALS` set in this run. */
    const initialLabels = new Map<string, string>(
      dryRun ? [] : connections.personas.map((p) => [p.key, labelsByName.get(p.name)!] as const),
    )
    lateRegistrations.push((name, tokens, label, slack) => {
      const key = personaKey(name)
      if (dryRun || stopped) return
      if (stubKeys.includes(key)) {
        slackStreams.set(connections.slack.addCredentials(key, label, tokens, { leakMarker: LEAK_SENTINEL, ...slack }), key)
        return
      }
      slackStreams.set(connections.slack.addPersona(key, tokens, { leakMarker: LEAK_SENTINEL, ...runOpts.slack?.[name], ...slack }), key)
      stubKeys.push(key)
      initialLabels.set(key, label)
    })

    /** The factory's label of a harness label in this run. */
    function factoryLabel(key: string, label: string): string {
      return initialLabels.get(key) === label ? INITIAL_CREDENTIALS : label
    }

    /** The harness label of a factory label in this run. */
    function harnessLabel(key: string, label: string | undefined): string {
      return label === INITIAL_CREDENTIALS ? (initialLabels.get(key) ?? label) : String(label)
    }

    let applyHook: ((applied: PersonaConfig) => void) | undefined

    function captureStreams(): Map<StubSlack, string> {
      // Also cover sets registered directly through the exposed factory APIs.
      // Builds expose safe routing labels, never credentials or client options.
      for (const build of connections.slack.builds) {
        if (build.persona !== undefined && build.credentials !== undefined) {
          slackStreams.set(connections.slack.credentials(build.persona, build.credentials), build.persona)
        }
      }
      return slackStreams
    }

    function slackCalls(): Record<string, StubWebCall[]> {
      const calls = new Map<string, StubWebCall[]>()
      for (const [stub, key] of captureStreams()) {
        const group = calls.get(key) ?? []
        group.push(...stub.callLog)
        calls.set(key, group)
      }
      return Object.fromEntries(calls)
    }

    function checkpoint(): ReloadRunCheckpoint {
      return {
        logs: logs.length,
        writes: writes.length,
        removes: removes.length,
        lifecycle: records.length,
        slackBuilds: connections.slack.builds.length,
        slackCalls: new Map([...captureStreams().keys()].map(stub => [stub, stub.callLog.length])),
      }
    }

    function since(cp: ReloadRunCheckpoint): ReloadRunActivity {
      return {
        logs: logs.slice(cp.logs),
        writes: writes.slice(cp.writes),
        removes: removes.slice(cp.removes),
        lifecycle: records.slice(cp.lifecycle),
        slackBuilds: connections.slack.builds.length - cp.slackBuilds,
        slackCalls: [...captureStreams().keys()].flatMap(stub => stub.callLog.slice(cp.slackCalls.get(stub) ?? 0)),
      }
    }

    // MCP sessions in the real registry, and the tool clients opened on them.
    const notificationsByKey = new Map<string, ChannelNotification[]>()
    interface ToolClient {
      client: Client
      requests: Set<Promise<unknown>>
      closing?: Promise<void>
    }
    const toolClients = new Map<SessionEntry, ToolClient>()
    const initializingToolClients = new Map<SessionEntry, Promise<ToolClient>>()
    // Own clients before any await, including initializers and clients removed after response loss.
    const ownedToolClients = new Set<ToolClient>()
    const responseLoss = new Set<SessionEntry>()
    const lostResponses = new Set<SessionEntry>()
    const toolActivity: Array<{ start: ReloadRunCheckpoint; finished?: ReloadRunActivity }> = []
    const toolResponses: ReloadToolResponse[] = []
    const toolResults: Array<{ key: string; result?: unknown; error?: unknown }> = []
    let sessionSeq = 0
    const toolDeps: SessionToolDeps = {
      ownPosts,
      assertSendable: (path) => {
        if (runOpts.uploads) return libAssertSendable(path, stateDir, join(root, 'inbox'), controller?.protectedCredentialsFiles() ?? [])
        throw new Error(`reload-harness: no file may be sent (${JSON.stringify(path)})`)
      },
      getReplySettings,
      getPersona: getAppliedPersona,
      reactionsInForce: reactionsInForceFor,
      clientFor,
      inboxDir: join(root, 'inbox'),
      resolveUserName,
      onReplyCall: runOpts.onReplyCall,
      consumeAck: runOpts.consumeAck ?? consumeAck,
      serverPort: 0,
      // As server.ts binds them, each read
      // at call time over the run's own objects: the channel mode of the
      // configuration in effect; the run's one stored-choice store (its
      // holder, undefined before the start loads it, so the tool refuses and
      // writes nothing; no second store is built, so its writes take the
      // run's writer path and `h.failChannelDeliveryWrites`); the routing's
      // current membership and up/shutdown state.
      // The tool's `persona-channel-delivery-set` line goes to `run.logs` in
      // every run (server.ts sends it to `console.error`, the `[slack]`
      // stream).
      getChannelMode: () => channelModeOf(serverConfig()),
      getChannelDelivery: () => channelDeliveryStore,
      isPersonaUp: key => !stopped && isPersonaUp(key),
      readChannelMembership: (key, channel, mode) => membership?.read(key, channel, mode) ?? { kind: 'unresolved', reason: 'current-membership-missing' },
      log,
    }

    function registerRunSession(name: string): SessionEntry {
      const key = personaKey(name)
      registryTouched = true
      let captured = notificationsByKey.get(key)
      if (captured === undefined) {
        captured = []
        notificationsByKey.set(key, captured)
      }
      const cwd = getAppliedPersona(key)?.working_directory ?? join(root, 'sessions', key)
      // No feedback restoration here: as in production, only the connection's
      // `up` listener (`createQueuedRestorationListener`) restores it.
      return registerSession(cwd, key, makeTransport(`mcp-${key}-${++sessionSeq}`), makeSessionServer(captured), controller.sharedChannels()?.incarnation(key))
    }

    function assertToolClientOpen(owned?: ToolClient): void {
      if (stopped || owned?.closing) throw new McpError(ErrorCode.ConnectionClosed, 'Connection closed')
    }

    function toolRequest<T>(owned: ToolClient, perform: (signal: AbortSignal) => Promise<T>): Promise<T> {
      assertToolClientOpen(owned)
      const controller = new AbortController()
      const request = (async () => {
        try { return await perform(controller.signal) } catch (error) {
          // SDK 1.27.1 rejects on close without clearing the request timer.
          // Abort only after capturing that rejection, then preserve its identity.
          controller.abort(error)
          throw error
        }
      })()
      owned.requests.add(request)
      // Both branches fulfill: unlike finally(), this observation creates no abandoned rejection.
      void request.then(() => owned.requests.delete(request), () => owned.requests.delete(request))
      return request
    }

    function closeToolClient(owned: ToolClient): Promise<void> {
      return owned.closing ??= (async () => {
        try { await owned.client.close() } finally {
          // Close rejects client requests without waiting for held server/Slack handlers.
          await Promise.allSettled([...owned.requests])
          ownedToolClients.delete(owned)
        }
      })()
    }

    /**
     * The tool client over `session` when given (an entry kept from
     * `run.session(name)`, whether or not the registry holds it now), else
     * over the persona's registered session now. One client per entry.
     */
    async function toolClientFor(name: string, session?: SessionEntry): Promise<ToolClient> {
      assertToolClientOpen()
      const key = personaKey(name)
      const entry = session ?? getSessionByPersona(key)
      if (entry === undefined) throw new Error(`reload-harness: no session registered for ${JSON.stringify(name)}`)
      if (entry.personaKey !== key) {
        throw new Error(
          `reload-harness: the session given for ${JSON.stringify(name)} is matched to key ${JSON.stringify(entry.personaKey)}`,
        )
      }
      const ready = toolClients.get(entry)
      if (ready) return ready
      const initializing = initializingToolClients.get(entry)
      if (initializing) return initializing
      const pending = connectToolClient(entry, key)
      initializingToolClients.set(entry, pending)
      try { return await pending } finally { initializingToolClients.delete(entry) }
    }

    async function connectToolClient(entry: SessionEntry, key: string): Promise<ToolClient> {
      const client = new Client({ name: 'reload-harness', version: '1.0.0' }, { capabilities: {} })
      const owned: ToolClient = { client, requests: new Set() }
      ownedToolClients.add(owned)
      const server = createSessionServer(entry, toolDeps)
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
      const calls = new Map<string | number, typeof toolActivity[number]>()
      const sendRequest = clientTransport.send.bind(clientTransport)
      clientTransport.send = async message => {
        if ('method' in message && message.method === 'tools/call' && 'id' in message) {
          await runOpts.beforeToolCall?.()
          assertToolClientOpen(owned)
          const activity = { start: checkpoint() }
          toolActivity.push(activity)
          calls.set(message.id, activity)
        }
        return sendRequest(message)
      }
      const sendResponse = serverTransport.send.bind(serverTransport)
      serverTransport.send = async message => {
        if ('id' in message && message.id !== undefined && ('result' in message || 'error' in message)) {
          const activity = calls.get(message.id)
          if (activity) {
            runOpts.beforeToolResponse?.(message)
            activity.finished = since(activity.start)
            calls.delete(message.id)
            const lost = responseLoss.delete(entry)
            toolResponses.push({ key, message: structuredClone(message), lost })
            if (lost) {
              lostResponses.add(entry)
              await closeToolClient(owned)
              return
            }
          }
        }
        return sendResponse(message)
      }
      try {
        await server.connect(serverTransport)
        await toolRequest(owned, signal => client.connect(clientTransport, { signal }))
        assertToolClientOpen(owned)
        toolClients.set(entry, owned)
        return owned
      } catch (error) {
        await closeToolClient(owned)
        throw error
      }
    }

    const run: ReloadRun = {
      get queueReady() { return queueReady },
      ownPostJoins, ownPostEvents, ownPostLookupEvents,
      threadMemory,
      threadMemorySeal, threadMemoryRetries, threadMemoryRetryEvents, threadMemorySealEvents,
      observeThreadMemoryEvent,
      get threadMemoryReporting() { return threadMemoryReporting },
      threadMemoryWindow: noticeStack.notifier.teardownWindowState,
      inPersonaTurn: (key, body) => {
        if (!serializer) throw new Error('inPersonaTurn requires the real lifecycle')
        return serializer.run(key, body)
      },
      threadMemoryEvents,
      memoryHolds, memoryHoldEvents, heldReleases,
      postHolds, postHoldEvents, postHoldReleases,
      async joinThread(name, channel, root) {
        const key = personaKey(name), stamp = controller.sharedChannels()?.channelStamp(key, channel)
        if (!threadMemory || stamp?.kind !== 'decided' || !stamp.threadHybridSince) {
          throw new Error('joinThread needs opted-in Thread Memory and a current thread_hybrid Channel Stamp')
        }
        const result = await threadMemory.saveJoins(key, [threadJoin({ channel, root,
          stamp: { incarnation: stamp.incarnation, threadHybridSince: stamp.threadHybridSince }, at: threadMemory.clock(key) })])
        if (result.kind !== 'saved') throw new Error('joinThread could not save its join')
      },
      async prepareQueued() { await preparation.recover(serverConfig()?.personas.map(p => p.key) ?? []) },
      queue,
      queueEvents,
      queued: name => queue.items(personaKey(name)),
      accept: (name, input) => preparation.accept(personaKey(name), input),
      delivery,
      holdAck(name) {
        let enter!: () => void
        let release!: () => void
        const entered = new Promise<void>((done) => (enter = done))
        const released = new Promise<void>((done) => (release = done))
        const key = personaKey(name)
        ackHolds.set(key, [...(ackHolds.get(key) ?? []), { enter, released }])
        return { entered, release }
      },
      controller,
      bringUps,
      connections,
      slack: connections.slack,
      clock: connections.clock,
      ticks,
      lifecycle,
      logs,
      writes,
      removes,
      retiredKeys,
      membershipClock,
      get membership() { if (!membership) throw new Error('membership not loaded'); return membership },
      get membershipScanner() { if (!membershipScanner) throw new Error('membership scanner not loaded'); return membershipScanner },
      get channelDelivery() {
        if (channelDeliveryStore === undefined) {
          throw new Error(
            "reload-harness: run.channelDelivery was read before the run's start resolved to an applied configuration (no stored-choice store is loaded yet)",
          )
        }
        return channelDeliveryStore
      },
      retryTimers:
        retryTimers === undefined
          ? undefined
          : Object.freeze({
              view: (key: string) => retryTimers.view(key),
              isArmed: (key: string) => retryTimers.isArmed(key),
              armedKeys: () => retryTimers.armedKeys(),
              whenRunSettled: (key: string) => retryTimers.whenRunSettled(key),
            }),
      oldLifeHolds: Object.freeze({
        holdOf: (instanceId: string) => oldLifeHolds.holdOf(instanceId),
        holdsOnDirectory: (directory: string) => oldLifeHolds.holdsOnDirectory(directory),
        holdsWaitedOnBy: (persona: Parameters<OldLifeHoldSet['holdsWaitedOnBy']>[0]) => oldLifeHolds.holdsWaitedOnBy(persona),
        waitsOnKillFailed: (persona: Parameters<OldLifeHoldSet['waitsOnKillFailed']>[0]) => oldLifeHolds.waitsOnKillFailed(persona),
        snapshot: () => oldLifeHolds.snapshot(),
      }),
      get stoppedBeforeWrite() {
        return stopImage !== undefined
      },
      get outcome() {
        return outcome
      },
      composition,
      registerSession: registerRunSession,
      session: (name) => getSessionByPersona(personaKey(name)),
      deliveries: name => queue.items(personaKey(name)).map(i => ({chat_id:i.accepted.channel!,via:i.accepted.via,content:i.accepted.text})),
      async deliver(name, event, envelope) {
        registryTouched = true
        await run.stub(name).socket.deliver(event, envelope)
      },
      async deliverQueued(name) {
        if (reporting === undefined) throw new Error('reload-harness: run.deliverQueued() needs opts.ackReactions')
        const key = personaKey(name)
        if (!isPersonaUp(key) || getSessionByPersona(key)?.connected !== true) {
          throw new Error(`reload-harness: deliverQueued(${JSON.stringify(name)}): the persona is not up with a connected session`)
        }
        const head = queue.items(key).find((i) => !i.delivered)
        if (head === undefined) throw new Error(`reload-harness: deliverQueued(${JSON.stringify(name)}): nothing is queued`)
        if (head.fixed === undefined) throw new Error(`reload-harness: deliverQueued(${JSON.stringify(name)}): the head is not prepared`)
        const seq = head.accepted.seq
        for (let part = 1; part <= head.fixed.parts.length; part++) {
          const receipt = { path: join(root, 'transcripts', `${key}.jsonl`), offset: part - 1 }
          await queue.append(key, { v: 1, kind: 'delivered', seq, part, at: connections.clock.now(), receipt })
        }
        const item = queue.item(key, seq)!
        reporting.engineEvent({ type: 'item-delivered', key, seq, at: connections.clock.now(), waitMs: Math.max(0, connections.clock.now() - item.accepted.received_at) })
        await run.acksSettled()
        return queue.item(key, seq)!
      },
      async acksSettled() {
        while (ackWork.size > 0) await Promise.allSettled([...ackWork])
      },
      notice: (name, text) => Promise.resolve(noticeStack.notifier.notify(personaKey(name), text)),
      noticeClock: noticeStack.clock,
      async callTool(name, tool, args, session) {
        const owned = await toolClientFor(name, session)
        try {
          const result = await toolRequest(owned, signal => owned.client.callTool({ name: tool, arguments: args }, undefined, { signal }))
          toolResults.push({ key: personaKey(name), result: structuredClone(result) })
          const content = result.content as Array<{ type: string; text?: string }>
          return { isError: result.isError === true, text: content.map(c => c.text ?? '').join('\n') }
        } catch (error) {
          // Keep the Error itself: assertNoLeak traverses its non-enumerable
          // message/stack/cause and custom fields as well as protocol data.
          toolResults.push({ key: personaKey(name), error })
          throw error
        }
      },
      async listTools(name, session) {
        const owned = await toolClientFor(name, session)
        return toolRequest(owned, signal => owned.client.listTools(undefined, { signal }))
      },
      async loseToolResponse(name, tool, args, session) {
        const entry = session ?? getSessionByPersona(personaKey(name))!
        await toolClientFor(name, entry)
        responseLoss.add(entry)
        let rejected = false
        try { await run.callTool(name, tool, args, entry) } catch { rejected = true }
        if (!rejected || !lostResponses.delete(entry)) throw new Error('reload-harness: expected complete MCP response loss')
        toolClients.delete(entry)
      },
      request(action, assignments = [], requestId = `fixture-request-${++nextRequestId}`) {
        const request = buildReviewRequest(requestId, controller.sharedChannels()!.operatorIntent().generation, action, assignments)
        h.writeRequest(request)
        return request
      },
      appliedConfigs,
      settledConfigs,
      appliedKeys: () => controller.applied()?.config.personas.map((p) => p.key),
      resolveStart() {
        outcome = controller.resolveStart()
        if (outcome.kind === 'applied') {
          startConfig = outcome.config
          // As main() records them: every persona's Reactions In Force from
          // the start configuration's Effective values, right after the start
          // resolves, before queue replay, any callback or any Launch Call.
          for (const persona of outcome.config.personas) recordReactionsInForce(persona)
          threadMemory?.readAtStart()
          void (threadMemory ? threadMemorySeal!.loadAtStart(threadMemory.journalFacts()).then(() => queue.start()) : queue.start()).then(queueRecovery.resolve, queueRecovery.reject)
          // One store per run, loaded at main()'s point: after the resolution,
          // before the template install and the start bring-up pass.
          if (channelDeliveryStore === undefined) loadChannelDeliveryForStart(outcome.config)
        } else queueRecovery.resolve()
        return outcome
      },
      startDetection: () => controller.startDetection(),
      pendingWrites: () => writes.filter((w) => w.path === paths.pending),
      pendingRemoves: () => removes.filter((r) => r.path === paths.pending),
      logsOf: (label) => logs.filter((line) => line.startsWith(`[slack] ${label}: `)),
      previewEmissions: () => previewEmissions(logs),
      previewEmissionCount: () => previewEmissions(logs).length,
      lastPreviewEmission: () => previewEmissions(logs).at(-1),
      lastPreviewText() {
        const last = run.lastPreviewEmission()
        return last === undefined ? undefined : previewEmissionText(last, paths.pending)
      },
      invalidLines: () => run.logsOf(RELOAD_INVALID),
      tickCredentialsReads,
      tickDirectoryChecks,
      promptFileChecks,
      checkpoint,
      since,
      toolActivities: () => toolActivity.map(activity => activity.finished ?? since(activity.start)),
      toolResponses: () => structuredClone(toolResponses),
      stub: (name) => connections.slack.persona(personaKey(name)),
      slackCalls,
      slackPosts: () => Object.values(slackCalls()).flat().filter((c) => c.method === 'chat.postMessage'),
      captured: (extra = {}) => ({
        ...(threadMemory === undefined ? {} : { threadMemoryEvents, memoryHoldEvents, heldReleases, postHoldEvents, postHoldReleases, threadMemoryRetryEvents, threadMemorySealEvents, ownPostEvents, ownPostLookupEvents }),
        logs,
        statuses: connections.statuses,
        lifecycle: records,
        outcome,
        writes,
        removes,
        slack: slackCalls(),
        toolResponses,
        toolResults,
        episodeNotices,
        killFailureEntries: composition?.killFailureEntries ?? [],
        written: [...new Set([...writes.filter(w => w.ok).map(w => w.path), join(stateDir, HANDOFF_OUTCOME_LOG_FILE_NAME)])]
          .filter((path) => existsSync(path))
          .map((path) => writtenFile(path)),
        ...(deliveryCaptured === undefined ? {} : { delivery: deliveryCaptured() }),
        ...extra,
      }),
      async confirmPending() {
        await ticks.tick()
        if (!existsSync(paths.pending)) throw new Error('reload-harness: confirmPending(): the tick wrote no pending file')
        renameSync(paths.pending, paths.apply)
        return { applying: ticks.tick() }
      },
      beforeApplySteps(hook) {
        applyHook = hook
      },
      credentialsStub(name, label = h.credentialsLabel(name)) {
        const key = personaKey(name)
        return connections.slack.credentials(key, factoryLabel(key, label))
      },
      currentStub(name) {
        const key = personaKey(name)
        const connected = connections.slack
          .activityOf(key)
          .filter((a) => a.kind === 'socket' && a.event === 'connected')
          .at(-1)
        return connected === undefined ? run.stub(name) : connections.slack.credentials(key, connected.credentials!)
      },
      socketActivity(name) {
        const key = personaKey(name)
        return connections.slack
          .activityOf(key)
          .filter((a) => a.kind === 'socket')
          .map((a) => `${a.event} ${harnessLabel(key, a.credentials)}`)
      },
      revokeBotToken(name, opts = {}) {
        const stub = opts.credentials === undefined ? run.currentStub(name) : run.credentialsStub(name, opts.credentials)
        const outcome: WebApiOutcome = { kind: 'platform', error: opts.error ?? 'token_revoked' }
        const queues = opts.queues ?? WEB_API_QUEUES
        for (const queue of queues) stub.script[queue].unshift(outcome)
        return () => {
          for (const queue of queues) {
            const list = stub.script[queue]
            for (let i = list.indexOf(outcome); i !== -1; i = list.indexOf(outcome)) list.splice(i, 1)
          }
        }
      },
      async refuseReopen(name, error = 'invalid_auth') {
        const key = personaKey(name)
        const stub = run.currentStub(name)
        stub.script.connect.unshift({ kind: 'platform', error })
        stub.socket.drop()
        const broken = () => connections.manager.status(key)?.state === 'broken'
        // Event-loop turns only, no timer: the reopen starts on the drop itself.
        for (let i = 0; i < 1_000 && !broken(); i++) await new Promise((done) => setImmediate(done))
        if (!broken()) throw new Error(`reload-harness: refuseReopen(${JSON.stringify(name)}): the persona did not end broken`)
      },
      isUp: (name) => isPersonaUp(personaKey(name)),
      admitSession(name) {
        const key = personaKey(name)
        const persona = serverConfig()?.personas.find(p => p.key === key)
        if (persona === undefined) throw new Error(`reload-harness: admitSession(${JSON.stringify(name)}): not applied`)
        registryTouched = true
        const admission = decideSessionAdmission(persona.working_directory, appliedConfig()?.personas ?? [], {
          isPersonaUp,
          describeNotUp: (k) => describePersonaNotUp(bringUps.state(k)),
          log,
          // As server.ts passes it: the session
          // manager's held-directory query over the installed hold set, the
          // run's own with the real launch path.
          ...(realLaunch ? { heldDirectory: oldLifeHeldDirectory } : {}),
        })
        if (admission.kind !== 'admitted') return { kind: admission.kind }
        return { kind: 'admitted', session: registerRunSession(admission.persona.name) }
      },
      linesOf(name) {
        const ref = renderPersonaRef(name, personaKey(name))
        return logs.filter((line) => line.includes(ref))
      },
      serverConfig,
      async relaunch(name) {
        if (!realLaunch || serializer === undefined) throw new Error('reload-harness: run.relaunch() needs opts.realLaunch')
        const key = personaKey(name)
        const entry = record('launch', key, 'restart')
        // As server.ts's restart adapter, in the persona's turn (the restart module's serialize).
        entry.restart = await serializer.run(key, async () => {
          const config = serverConfig()
          return config === undefined ? false : launchSession(key, config, { canLaunch: relaunchGate })
        })
        return entry.restart
      },
      startSequence(name, lastReadState = cannedStatusResult().state) {
        if (!realLaunch || sequences === undefined) throw new Error('reload-harness: run.startSequence() needs opts.realLaunch')
        const key = personaKey(name)
        const answer = startLiveRowSequence({
          key,
          instanceId: personaInstanceId(key),
          lastReadState,
          entryStep: LIVE_ROW_SEQUENCE_ENTRY_KILL,
          keepsConversation: false,
          retiredKey: false,
          launches: true,
          alertContext: KILL_FAILURE_CONTEXT_RECOVERY,
        })
        if (answer !== LIVE_ROW_START_STARTED) throw new Error(`reload-harness: the start entry answered ${answer} for ${name}`)
        const registry = sequences
        return {
          outcome: registry._whenSettled(key).then((outcome) => {
            if (outcome === undefined) throw new Error(`reload-harness: ${name}'s sequence settled with no outcome`)
            return outcome
          }),
        }
      },
      sequenceRunning: (name) => isLiveRowSequenceRunning(personaKey(name)),
      sessionNotices,
      latch: Object.freeze({ isLatched: (key: string) => latch.isLatched(key), record: (key: string) => latch.record(key) }),
      invalidFlagsHold: Object.freeze({
        isHeld: (key: string) => invalidFlagsHold.isHeld(key),
        beganUnder: (key: string) => invalidFlagsHold.beganUnder(key),
      }),
      episodeNotices,
      stop: () => finishRun(true),
      crash: () => finishRun(false),
    }

    async function finishRun(graceful: boolean): Promise<void> {
      if (stopped) return
      stopped = true
      await run.acksSettled()
      if (outcome === undefined) queueRecovery.resolve()
      // As main, whose shutdown follows its awaited queue start: a start's disk waits never outlive the run.
      // Its failure, if any, is the start's or routing's to report.
      await queueReady.catch(() => {})
      sharedStateReporting?.stop()
      unsubscribeSharedStateReporting?.()
      if (threadMemory || runOpts.sharedStateReports) episodes.close()
      // As main's shutdown, with `opts.deliveryReporting`: no stage or notice after it.
      if (reportsDelivery) reporting?.stop()
      memoryHolds?.stop()
      postHolds?.stop()
      unsubscribePostHolds?.()
      membershipScanner?.close()
      membership?.close()
      if (graceful) {
        // As main's shutdown: the engines stop before the preparation drains.
        await engines?.stop()
        await preparation.stop()
        await queue.stop()
        threadMemoryRetries?.stopKeys()
        ownPostLookups?.stop()
        ownPostJoins?.stop()
        if (threadMemory) await threadMemoryReady
        unsubscribeThreadMemory?.()
        await threadMemory?.quiesce()
        if (threadMemorySeal?.loadedAtStart() && threadMemory) {
          const result = await threadMemorySeal.writeShutdown(threadMemory.completedStores())
          if (result.kind === 'failed') log(buildThreadMemorySealNotSavedLine(threadMemorySeal.path, result.error, result.unsynced))
        }
        await threadMemory?.stop()
        await threadMemorySeal?.stop()
        threadMemoryRetries?.stopSeal()
      } else {
        threadMemoryRetries?.stopKeys(); threadMemoryRetries?.stopSeal()
        ownPostLookups?.stop()
        ownPostJoins?.stop()
        // Drop old-run memory and timers; no durable shutdown API runs.
        unsubscribeThreadMemory?.()
        queueIntervalLive = false
        connections.clock.clearTimeout(queueTimer)
        for (const key of queue.keys()) threadMemory?.forget(key)
        for (const persona of serverConfig()?.personas.filter(isSupportedPersona) ?? []) dropPersonaSession(persona.key)
      }
      // The server stopped at `opts.stopBeforeWrite`: nothing it wrote after that point survives.
      if (stopImage !== undefined && !stopImagePutBack) {
        stopImagePutBack = true
        putDiskImageBack(stopImage)
        runsStoppedBeforeWrite.delete(run)
      }
      // As the server process ends: its store is no longer the session
      // manager's (only when this run's is the one installed).
      if (installedRetiredKeys === retiredKeys) {
        _resetRetiredKeyStore()
        installedRetiredKeys = undefined
      }
      // Likewise its old-life hold set, which the process's end drops.
      if (installedOldLifeHolds === oldLifeHolds) {
        _resetOldLifeHolds()
        installedOldLifeHolds = undefined
      }
      // Its end-retry observer leaves its set, and its old-life wait bindings
      // the session manager, when they are the installed ones.
      removeOldLifeEndRetry?.()
      removeOldLifeEndRetry = undefined
      if (installedWaitBindingsOwner === run) {
        _resetOldLifeWaitBindings()
        installedWaitBindingsOwner = undefined
      }
      controller.stopDetection()
      bringUps.cancelAll()
      noticeStack.hold.cancelAll()
      // As main()'s shutdown closes them: nothing opens or posts after it.
      episodes.close()
      // As main's shutdown: every live-row sequence is
      // stopped, none starts after it.
      void sequences?.close()
      // As main's shutdown: every retry timer is stopped,
      // and no later arm is taken.
      retryTimers?.close(UNAVAILABLE_RETRY_STOP_SHUTDOWN)
      await Promise.all([...ownedToolClients].map(closeToolClient))
      await Promise.allSettled([...initializingToolClients.values()])
      toolClients.clear()
      await connections.manager.stopAll()
      await launchLifecycle?.stop()
    }
    if (realLaunch) installLaunchSeams()
    runs.push(run)
    return run

    /**
     * The session manager's module seams, pointed at this run as `server.ts`
     * installs them (see `opts.realLaunch`); the latest realLaunch run owns
     * them, and `h.cleanup()` resets them.
     */
    function installLaunchSeams(): void {
      launchSeamsInstalled = true
      // This simulated process uses standalone reconnects. A stopped engine
      // installed by an earlier suite must not supply its closed gate here.
      // Successful typed-reconnect fixtures use the run's virtual clock for
      // the text/Enter pause as well as the connection confirmation.
      if (runOpts.onReconnectEnter) {
        launchLifecycle = createDeliveryLifecycle({ clock: connections.clock })
        setDeliveryLifecycle({ ...launchLifecycle, pause: async ms => { await connections.clock.advance(ms) } })
      } else setDeliveryLifecycle(undefined)
      captureConsole({ lines: logs, live: () => !stopped })
      setClientForTests(composition!.client as Parameters<typeof setClientForTests>[0])
      _setSpawnHomeDir(home)
      setCscbServerLabelValue(cscbServerLabelValue(realpathSync(stateDir)))
      // A new server process: nothing in flight (no launch, no dialog

      _resetInFlightLaunches()
      _resetFindMissingMemo()
      setConfigDirUnresolvableHook((persona, failure) => bringUps.holdForConfigDir(persona, failure))
      setSessionNotifier((key, text, options) => {
        sessionNotices.push({ key, text })
        return noticeStack.notifier.notify(key, text, options)
      })
      // As main installs it before the start pass:
      // the collision ladder latches through the run's latch on a CONFLICT at
      // a spawn or resume, and launches no latched persona.
      setConflictLatch(latch)
      // As main installs it beside the latch: a reuse
      // spawn's ErrInvalidFlags holds the persona through the run's hold, and
      // no held persona's launch makes an agent-director call.
      setInvalidFlagsHold(invalidFlagsHold)
      // As main installs it beside the latch: a key counts
      // as configured while the run's applied configuration holds it, read at
      // each call, so a note on a configured persona's own row latches it.
      setDeliveryPersonaLookup(getAppliedPersona, serverConfig)
      setConfiguredPersonaQuery((key) => serverConfig()?.personas.some(p => p.key === key) ?? false)
      setPersonaEligibilityQuery((require('../../src/session-manager.ts') as typeof import('../../src/session-manager.ts')).personaServiceEligibility((key) => getAppliedPersona(key) !== undefined, (key) => serverConfig()?.personas.some(p => p.key === key) ?? false))
      // As main() installs it right after the configured-persona query
      // the run's one retired-key store,
      // the controller's, so a launch reads the keys apply step 1 records, a
      // reuse success for a recorded key sets its mark through it, and an
      // own-row read clears through it.
      setRetiredKeyStore(retiredKeys)
      installedRetiredKeys = retiredKeys
      // As main() installs it beside the store, before its start sweep
      // the run's one old-life hold set, the controller's,
      // so the session manager's reads end or re-point the holds apply step 1
      // begins, a recorded key's new life ends its hold, and the teardown's
      // kill marks one kill-failed.
      setOldLifeHolds(oldLifeHolds)
      installedOldLifeHolds = oldLifeHolds
      // As main builds and installs it after the latch: the
      // run's one live-row sequence registry, its dependencies from the
      // session manager's builder on the run's clock over the configuration
      // the server runs, each sequence in its own detached recovery attempt.
      // A run has no UNAVAILABLE retry controller, so its arm arms nothing.
      sequences = createLiveRowSequenceRegistry({
        deps: buildLiveRowSequenceDeps({
          retryArm: { arm: () => false },
          clock: connections.clock,
          log,
          appliedConfig: serverConfig,
        }),
        runAttempt: runDetachedRecoveryAttempt,
      })
      setLiveRowSequenceRegistry(sequences)
      // As main installs them beside the registry: the old-life wait's bindings, its arm the run's retry
      // timers (a waiting persona's arm, cause held-for-old-life), its waits
      // and its kill's waits between tries on `run.clock`, its lines to
      // `run.logs`, the configuration the server runs, the run's kill-failure
      // alerts (their log-only route in `killFailureEntries`) and the
      // startup-errors recorder, which records into `killFailureEntries`
      // too. No unclassified-error episode is bound (its line says so).
      // Unless `opts.oldLifeWait` is `false` (see the option); then none is
      // installed, a stopped run's included.
      if (runOpts.oldLifeWait !== false) {
        setOldLifeWaitBindings({
          retryArm: retryTimers!,
          clock: connections.clock,
          log,
          appliedConfig: serverConfig,
          killFailureAlerts: composition!.killFailureAlerts,
          recordStartupError: composition!.recordStartupError,
        })
        installedWaitBindingsOwner = run
      } else {
        _resetOldLifeWaitBindings()
        installedWaitBindingsOwner = undefined
      }
      // As main() installs it (see `opts.launchPromptPreparer`); otherwise none.
      setSystemPromptPreparer(
        runOpts.launchPromptPreparer === true
          ? createLaunchPromptPreparer({
              appliedConfig: () => controller.applied()?.config,
              stateDir,
              removeLegacyReplyHooks: () => undefined,
              log,
            })
          : undefined,
      )
      // As main() registers it, after the session manager's own end observer
      // (`setOldLifeHolds` above), so a hold's wait is stopped first: once a hold ends, each persona recorded as waiting on it
      // that is still applied and not latched is retried at once through the
      // run's retry timers (`runNow`, armed with the held-for-an-old-life
      // cause when it was not). Removed at `run.stop()`.
      removeOldLifeEndRetry = oldLifeHolds.onEnd(
        createOldLifeHoldEndRetry({
          runNow: (key) => retryTimers!.runNow(key, { kind: UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD }, UNAVAILABLE_RETRY_RUN_NOW_HOLD_ENDED),
          isApplied: (key) => getAppliedPersona(key) !== undefined,
        }),
      )
    }
  }

  let nextRequestId = 0
  const h: ReloadHarness = {
    root,
    dir,
    home,
    stateDir,
    configDir(name) {
      const path = inside(join('claude-config', name))
      mkdirSync(path, { recursive: true })
      return path
    },
    seedRow(persona, seed = {}) {
      const id = personaInstanceId(personaKey(persona.name))
      const existing = rows.get(id)
      // a new row is written by the seeded persona's own Agent, labelled with its own Agent Folder.
      const agent: string = isSupportedAgent(persona.agent) ? persona.agent : CLAUDE_PROFILE.agent
      const folder = agentProfileFor(isSupportedAgent(persona.agent) ? persona.agent : CLAUDE_PROFILE.agent).agentFolder
      const row: TableRow = existing ?? {
        state: 'ended',
        cwd: persona.working_directory,
        agent,
        labels: {
          tag_prompt: '1', service: 'cscb',
          persona: personaKey(persona.name),
          [CONFIG_DIR_LABEL]: personaConfigDirLabelValue((persona as Record<string, string | undefined>)[folder.settingKey] ?? join(home, folder.defaultSubdir), home),
        },
      }
      if (seed.state !== undefined) row.state = seed.state
      if (seed.cwd !== undefined) row.cwd = seed.cwd
      if (seed.agent !== undefined) row.agent = seed.agent
      if (seed.sessionId !== undefined) row.sessionId = seed.sessionId
      if (seed.transcriptPath !== undefined) row.transcriptPath = inside(seed.transcriptPath)
      if (seed.configDir === null) delete row.labels[CONFIG_DIR_LABEL]
      else if (seed.configDir !== undefined) row.labels[CONFIG_DIR_LABEL] = personaConfigDirLabelValue(seed.configDir, home)
      if (seed.labels !== undefined) row.labels = { ...seed.labels }
      if (seed.launchStartedAt === null) delete row.launchStartedAt
      else if (seed.launchStartedAt !== undefined) row.launchStartedAt = seed.launchStartedAt
      rows.set(id, row)
      return h.rowOf(persona.name)!
    },
    rowOf(name) {
      const row = rows.get(personaInstanceId(personaKey(name)))
      if (row === undefined) return undefined
      const read = { state: row.state, cwd: row.cwd, agent: row.agent, labels: { ...row.labels },
        ...(row.sessionId === undefined ? {} : { sessionId: row.sessionId }),
        ...(row.transcriptPath === undefined ? {} : { transcriptPath: row.transcriptPath }),
      }
      const { launch_started_at: launchStartedAt } = launchStartOf(row)
      return launchStartedAt === undefined ? read : { ...read, launchStartedAt }
    },
    conversationOf(name) {
      const row = rows.get(personaInstanceId(personaKey(name)))
      const life = row === undefined ? undefined : lives.get(row)
      return life === undefined ? undefined : { sessionId: life.session, transcript: life.path }
    },
    paths,
    reviewLines() {
      const run = runs.at(-1)!
      const authority = run.controller.sharedChannels()!
      const bytes = h.readConfig()!
      const reviewed = authority.planReviewed(bytes, authority.declaredAssignments(bytes))
      const plan = buildChangePlan(authority.config(), { kind: 'valid', config: reviewed.config }, {
        realPath: resolveRealPath, dryRun: true,
        sharedReview: { generation: authority.operatorIntent().generation, channels: reviewed.channels },
        membership: (key, channel, mode) => run.membership.read(key, channel, mode),
      })
      if (!plan.valid || !plan.sharedReview) throw new Error('expected a valid shared review')
      return [reviewIntentLine(plan.sharedReview.generation, plan.sharedReview.channels.filter(c => c.kind === 'declared').length),
        ...plan.sharedReview.channels.map(reviewedChannelLine)]
    },
    requestPath: paths.config + REVIEW_REQUEST_SUFFIX,
    writeRequest: request => writeBytes(paths.config + REVIEW_REQUEST_SUFFIX, composeReviewRequest(request)),
    writeRequestBytes: bytes => writeBytes(paths.config + REVIEW_REQUEST_SUFFIX, bytes),
    retiredKeysFile: retiredKeysPath(stateDir),
    retiredKeysWrite: (ok = true) => ({ path: retiredKeysPath(stateDir), ok }),
    lastAppliedWrite: (ok = true) => ({ path: paths.lastApplied, ok }),
    channelDeliveryFile: paths.lastApplied,
    channelDeliveryWrite: (ok = true) => ({ path: paths.lastApplied, ok }),
    readChannelDelivery: () => readChannelDeliveryRecord(dir),
    writeChannelDeliveryBytes: (bytes) => writeBytes(paths.lastApplied, bytes),
    key: (name) => personaKey(name),
    persona(name, overrides = {}) {
      let channel = channels.get(name)
      if (channel === undefined) {
        channel = `${CHANNEL_ID_STEM}${String(channels.size + 1).padStart(3, '0')}`
        channels.set(name, channel)
      }
      const persona = makePersona(
        { name, channels: [{ id: channel, delivery: 'all' }], permission_prompts: channel, ...overrides },
        root,
      )
      if (opts.personaConfigDirs === true && isSupportedAgent(persona.agent)) {
        const folder = agentProfileFor(persona.agent).agentFolder
        if (!(folder.settingKey in overrides)) Object.assign(persona, { [folder.settingKey]: h.configDir(personaKey(name)) })
      }
      return persona
    },
    writeConfig: (input) => writeBytes(paths.config, serialize(input)),
    writeConfigBytes: (bytes) => writeBytes(paths.config, bytes),
    writeRecord: input => {
      const bytes = serialize(input)
      // Normal fixtures use the production envelope. Deliberately invalid
      // baseline fixtures remain raw so startup itself must refuse them.
      let envelope: Uint8Array
      try {
        const config = parsePersonaConfigBytes(bytes, paths.lastApplied, dir, { home, record: true })
        envelope = serializeSharedChannelState(initialSharedChannelState(bytes, config))
      } catch { return writeBytes(paths.lastApplied, bytes) }
      return writeBytes(paths.lastApplied, envelope)
    },
    writeRecordBytes: (bytes) => writeBytes(paths.lastApplied, bytes),
    readConfig: () => readIfPresent(paths.config),
    readRecord: () => readIfPresent(paths.lastApplied),
    remove: (path) => rmSync(inside(path), { recursive: true, force: true }),
    replaceWithDirectory(path) {
      const full = inside(path)
      rmSync(full, { recursive: true, force: true })
      mkdirSync(full, { recursive: true })
    },
    configDirEntries: () => readdirSync(dir).sort(),
    serverSideFiles(...excluded) {
      const files: Record<string, WrittenFile> = {}
      const walk = (at: string): void => {
        for (const entry of readdirSync(at, { withFileTypes: true })) {
          const path = join(at, entry.name)
          if (entry.isDirectory()) walk(path)
          else if (entry.isFile() && !excluded.includes(path)) files[relative(root, path)] = writtenFile(path)
        }
      }
      walk(root)
      return files
    },
    writeCredentials: (persona) => h.rotateCredentials(persona).tokens,
    rotateCredentials(persona, rotation = {}) {
      const key = personaKey(persona.name)
      const n = (credentialWrites.get(key) ?? 0) + 1
      credentialWrites.set(key, n)
      const tokens = new PersonaSlackTokens(
        fakeToken(BOT_TOKEN_PREFIX, `${key}-bot-${n}`),
        fakeToken(APP_TOKEN_PREFIX, `${key}-app-${n}`),
      )
      const label = `credentials-${n}`
      writeCredentialsFile(root, relative(root, inside(persona.credentials_file)), {
        bot_token: tokens.botToken,
        app_token: tokens.appToken,
      })
      tokensByName.set(persona.name, tokens)
      labelsByName.set(persona.name, label)
      for (const register of lateRegistrations) register(persona.name, tokens, label, rotation.slack)
      return { tokens, label }
    },
    credentialsLabel(name) {
      const label = labelsByName.get(name)
      if (label === undefined) throw new Error(`reload-harness: no credentials written for ${JSON.stringify(name)}`)
      return label
    },
    writeCredentialsContent: (persona, content) =>
      writeCredentialsFile(root, relative(root, inside(persona.credentials_file)), content),
    tokens(name) {
      const tokens = tokensByName.get(name)
      if (tokens === undefined) throw new Error(`reload-harness: no credentials written for ${JSON.stringify(name)}`)
      return tokens
    },
    makeWorkingDirectory(persona) {
      const full = inside(persona.working_directory)
      mkdirSync(full, { recursive: true })
      return full
    },
    materialize(...personas) {
      for (const persona of personas) {
        h.writeCredentials(persona)
        h.makeWorkingDirectory(persona)
      }
    },
    saveCredentials(persona) {
      const path = inside(persona.credentials_file)
      const bytes = readFileIfPresent(path)
      const wasDirectory = bytes === undefined && existsSync(path) && statSync(path).isDirectory()
      const tokens = tokensByName.get(persona.name)
      const label = labelsByName.get(persona.name)
      return () => {
        rmSync(path, { recursive: true, force: true })
        if (wasDirectory) mkdirSync(path, { recursive: true })
        if (bytes !== undefined) {
          mkdirSync(dirname(path), { recursive: true })
          writeFileSync(path, bytes, { mode: 0o600 })
          chmodSync(path, 0o600)
        }
        if (tokens === undefined) tokensByName.delete(persona.name)
        else tokensByName.set(persona.name, tokens)
        if (label === undefined) labelsByName.delete(persona.name)
        else labelsByName.set(persona.name, label)
      }
    },
    deleteCredentials: (persona) => h.remove(persona.credentials_file),
    makeCredentialsUnreadable: (persona) => h.replaceWithDirectory(persona.credentials_file),
    readCredentialsBytes: (persona) => readFileIfPresent(inside(persona.credentials_file)),
    credentialsDigestOf: (persona) => credentialsDigest(readCredentialsFile(inside(persona.credentials_file))),
    deleteConfig: () => h.remove(paths.config),
    makeFifo(path) {
      const full = inside(path)
      rmSync(full, { recursive: true, force: true })
      mkdirSync(dirname(full), { recursive: true })
      makeFifoAt(full)
    },
    pendingExists: () => existsSync(paths.pending),
    readPending: () => readFileIfPresent(paths.pending),
    readPendingText: () => readFileIfPresent(paths.pending)?.toString('utf-8'),
    pendingFingerprint() {
      const text = h.readPendingText()
      return text === undefined ? undefined : parsePendingFingerprint(text)
    },
    writePendingBytes: (bytes) => writeBytes(paths.pending, bytes),
    confirm() {
      if (!existsSync(paths.pending)) throw new Error('reload-harness: confirm() needs a pending file to rename')
      renameSync(paths.pending, paths.apply)
    },
    writeApplyBytes: (bytes) => writeBytes(paths.apply, bytes),
    applyExists: () => existsSync(paths.apply),
    readApply: () => readFileIfPresent(paths.apply),
    writeOversized(path, { prefix = '', size = MAX_RELOAD_FILE_BYTES + 1 } = {}) {
      const head = typeof prefix === 'string' ? Buffer.from(prefix, 'utf-8') : Buffer.from(prefix)
      const filler = Buffer.from(`${fakeToken(BOT_TOKEN_PREFIX, 'oversized')}\n`, 'utf-8')
      const bytes = Buffer.alloc(size)
      head.copy(bytes, 0, 0, Math.min(head.length, size))
      for (let at = head.length; at < size; at += filler.length) filler.copy(bytes, at, 0, Math.min(filler.length, size - at))
      mkdirSync(dirname(inside(path)), { recursive: true })
      return writeBytes(path, bytes)
    },
    pendingBody() {
      const text = h.readPendingText()
      const fingerprint = text === undefined ? undefined : parsePendingFingerprint(text)
      if (text === undefined || fingerprint === undefined) return undefined
      // The layout before the body, exactly as the writer composes it.
      const head = composePendingFile(fingerprint, '')
      if (!text.startsWith(head)) return undefined
      const body = text.slice(head.length)
      return body.endsWith('\n') ? body.slice(0, -1) : body
    },
    pendingLines: () => h.pendingBody()?.split('\n'),
    pendingHeader: () => h.pendingLines()?.[0],
    pendingDestructiveLines: () => h.pendingLines()?.filter((line) => line.startsWith(DESTRUCTIVE_PREFIX)),
    preparePersona(name, state = {}, overrides = {}) {
      const persona = h.persona(name, overrides)
      switch (state.credentials ?? 'valid') {
        case 'valid':
          h.deleteCredentials(persona)
          h.writeCredentials(persona)
          break
        case 'missing':
          h.deleteCredentials(persona)
          break
        case 'invalid':
          h.deleteCredentials(persona)
          h.writeCredentialsContent(persona, { bot_token: undefined })
          break
        case 'unreadable':
          h.makeCredentialsUnreadable(persona)
          break
      }
      switch (state.workingDirectory ?? 'present') {
        case 'present':
          h.deleteWorkingDirectory(persona)
          h.makeWorkingDirectory(persona)
          break
        case 'missing':
          h.deleteWorkingDirectory(persona)
          break
        case 'file':
          h.makeWorkingDirectoryAFile(persona)
          break
      }
      return persona
    },
    deleteWorkingDirectory: (persona) => h.remove(persona.working_directory),
    makeWorkingDirectoryAFile(persona) {
      const full = inside(persona.working_directory)
      rmSync(full, { recursive: true, force: true })
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, '')
    },
    failWrites: (failure) => writeSeam.fail(failure),
    clearWriteFailure: () => writeSeam.clear(),
    failRemoves: (failure) => removeSeam.fail(failure),
    clearRemoveFailure: () => removeSeam.clear(),
    failChannelDeliveryWrites: (failure) => writeSeam.fail(failure),
    clearChannelDeliveryWriteFailure: () => writeSeam.clear(),
    poisonTokenEnvironment() {
      if (tokenWatch !== undefined) throw new Error('reload-harness: the token environment is already poisoned')
      const original = process.env
      const previous = TOKEN_ENV_NAMES.map((name) => [name, original[name]] as const)
      const bot = fakeToken(BOT_TOKEN_PREFIX, 'environment-bot')
      const app = fakeToken(APP_TOKEN_PREFIX, 'environment-app')
      original['SLACK_BOT_TOKEN'] = bot
      original['SLACK_APP_TOKEN'] = app
      const reads: string[] = []
      const watched: ReadonlySet<string> = new Set(TOKEN_ENV_NAMES)
      process.env = new Proxy(original, {
        get(target, name, receiver) {
          if (typeof name === 'string' && watched.has(name)) reads.push(name)
          return Reflect.get(target, name, receiver)
        },
      })
      let restored = false
      const watch: TokenEnvironmentWatch = {
        bot,
        app,
        reads,
        restore() {
          if (restored) return
          restored = true
          process.env = original
          for (const [name, value] of previous) {
            if (value === undefined) delete original[name]
            else original[name] = value
          }
          tokenWatch = undefined
        },
      }
      tokenWatch = watch
      return watch
    },
    build,
    async start(runOpts) {
      const run = build(runOpts)
      const outcome = run.resolveStart()
      await run.queueReady
      if (outcome.kind === 'applied') await run.controller.runStartBringUp()
      return run as StartedReloadRun
    },
    async startDetecting(runOpts) {
      const run = await h.start(runOpts)
      if (!run.startDetection()) {
        throw new Error(`reload-harness: startDetection() armed nothing (start outcome: ${run.outcome.kind})`)
      }
      return run
    },
    runs,
    async cleanup() {
      try {
        for (const run of runs) await run.stop()
      } finally {
        tokenWatch?.restore()
        if (savedDryRun === undefined) delete process.env['SLACK_DRY_RUN']
        else process.env['SLACK_DRY_RUN'] = savedDryRun
        if (consoleCaptured) console.error = originalConsoleError
        if (launchSeamsInstalled) {
          setDeliveryLifecycle(undefined)
          _resetInFlightLaunches()
          resetClientForTests()
          _resetSpawnHomeDir()
          _resetCscbServerLabelValue()
          _resetFindMissingMemo()
          setConfigDirUnresolvableHook(undefined)
          setSessionNotifier(undefined)
          setSystemPromptPreparer(undefined)
          setConflictLatch(undefined)
          _resetInvalidFlagsHold()
          _resetConfiguredPersonaQuery()
          setDeliveryPersonaLookup(() => undefined)
          _resetRetiredKeyStore()
          installedRetiredKeys = undefined
          _resetOldLifeHolds()
          installedOldLifeHolds = undefined
          _resetOldLifeWaitBindings()
          installedWaitBindingsOwner = undefined
          _resetLiveRowSequenceRegistry()
        }
        if (outageStateInstalled) _resetOutageState()
        if (registryTouched) {
          _resetRegistry()
          _resetAckTracker()
        }
        // Every run's start records them, launch seams or not.
        _resetReactionsInForce()
        rmSync(root, { recursive: true, force: true })
      }
      if (standInRefusals.length > 0) throw new Error(standInRefusals.join('\n'))
    },
  }
  return h
}
