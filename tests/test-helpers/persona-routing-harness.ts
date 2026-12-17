import { reactionsInForceOf } from '../../src/persona-reactions.ts'
import { personaInputOf, supportedPersonaFor, makeMultiPersonaConfig, type PersonaSpec } from './persona-config.ts'
import { isSupportedPersona, channelModeOf, replySettingsOf, type ChannelMode, type Persona, type PersonaConfig, type PersonaConfigFs, type ReplySettings } from '../../src/config.ts'
import { mkdtempSync } from 'node:fs'

import { createDeliveryQueue, type QueueAccept, type QueueItem, type DeliveryQueueOptions } from '../../src/delivery-queue.ts'
import { createOwnPostObserver, createOwnPostJoins, ownPostChoice, ownPostEligibility, pendingOwnPostViews, type OwnPostJoins } from '../../src/own-post.ts'
import { createPostHoldResolver, type PostHoldEvent, type PostHoldResolver, type StoredPostHold } from '../../src/post-holds.ts'
import { createMemoryHoldResolver, type MemoryHoldEvent, type MemoryHoldMode, type MemoryHoldResolver } from '../../src/memory-holds.ts'
import { createDeliveryPreparation, type DeliveryPreparation, type DeliveryPreparationDeps } from '../../src/delivery-intake.ts'
import * as fs from 'node:fs'
import { join, resolve } from 'node:path'
import type { Database } from 'bun:sqlite'
import type { WebClient } from '@slack/web-api'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import type { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { durableWriteFileSync } from '../../src/atomic-write.ts'
import { createChannelDeliveryStore, type ChannelDeliveryStore } from '../../src/channel-delivery.ts'
import { createSharedChannelAuthority, type SharedChannelAuthority } from '../../src/shared-channels.ts'
import { configBytes, initialSharedState, readSharedState, sharedChannelPath } from './shared-channels.ts'
import { createPersonaRouting, type BotToolReactionInput, type BotToolReactionIntakeResult, type PersonaRouting, type PersonaRoutingDeps, type SlackAck } from '../../src/persona-routing.ts'
import { formatPersonaNotice, type PersonaNotifier } from '../../src/persona-notifier.ts'
import type { PersonaDestinationHold } from '../../src/persona-destination-hold.ts'
import { LOST_MESSAGE_STATES, type LostMessageState } from '../../src/lost-message.ts'
import { createConflictLatch, type ConflictLatch, LATCH_ROW_STATE_NO_ROW, REFUSED_OPERATION_PLAIN_SPAWN } from '../../src/conflict-latch.ts'
import { createInvalidFlagsHold, type InvalidFlagsHold } from '../../src/invalid-flags-hold.ts'
import {
  createPersonaEpisodes,
  createTmuxUnresponsiveCondition,
  type PersonaEpisodes,
  type TmuxUnresponsiveCondition,
} from '../../src/persona-episodes.ts'
import { _resetOutageState, initOutageState } from '../../src/outage-state.ts'
import { _resetOldLifeHolds, _resetOldLifeWaitBindings, isSequenceOrOldLifeWaitRunning, personaRetryBlockCause, setOldLifeHolds, setOldLifeWaitBindings, waitsOnKillFailedHold } from '../../src/session-manager.ts'
import { OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1, createOldLifeHoldSet } from '../../src/retired-keys.ts'
import { personaInstanceId } from '../../src/persona-identity.ts'
import { createSessionServer, registerSession, _resetRegistry, type SessionEntry, type SessionToolDeps } from '../../src/registry.ts'
import {
  initRestart,
  isRestartPendingOrActive,
  scheduleRestart,
  _resetRestartState,
  RESTART_FAILURE_CAP,
  type RestartDeps,
} from '../../src/restart.ts'
import { LIVENESS_READING_DEAD, type LivenessReading } from '../../src/liveness-reading.ts'
import type { PersonaSerialize } from '../../src/persona-serializer.ts'
import { KILL_OUTCOME_KILLED } from '../../src/checked-kill.ts'
import { _resetBackoffState, isAtCap, recordFailure } from '../../src/backoff.ts'
import { createPersonaUpPredicate } from '../../src/persona-start.ts'
import type { PersonaConnectionStatus, PersonaEventProvenance } from '../../src/persona-connections.ts'
import { _resetAckTracker, consumeAck } from '../../src/ack-tracker.ts'
import { _resetReactionsInForce } from '../../src/persona-reactions.ts'
import {
  archiveSlackMessage,
  createNameResolver,
  type NameResolverWebClient,
  type SlackMessageEvent,
} from '../../src/message-archive.ts'
import { envelopeFlagOf, makeStubSlack, type EnvelopeOverrides, type StubSlack, type StubSlackOptions } from './slack-stub.ts'
import { isRealHome, isUnder, osTempDir } from './host-safe-env.ts'
import { makePersonaClients, posts, type PersonaClients } from './permission-relay-harness.ts'
import { LEAK_SENTINEL, REDACTED_SENTINEL_TAIL, sentinelInMessage } from './credentials.ts'
import { createFakeClock, type FakeClock } from './fake-clock.ts'
import { durableIo, type DurableIo } from './durable-io.ts'
import { makeNotifierStack } from './persona-notifier.ts'
import { errTmuxUnresponsive } from './agent-director-stub.ts'
import { CODEX_BOTS_VERSION } from './agent-director-versions.ts'
import { conflictForPersona } from './conflict-cases.ts'
import { makeThreadMemoryHarness, type ThreadMemoryHarness, type ThreadHarnessOptions } from './thread-memory.ts'
import { eligibleMembership } from './fungible-decision.ts'

/** Explicit observations for tests of queue/recovery behavior. This projection
 * is deliberately separate from configured choices; production membership
 * composition tests use makeMembershipHarness instead. */
export function observedMembership(channels: Readonly<Record<string, readonly string[]>>): NonNullable<PersonaRoutingDeps['membership']> {
  return {
    read: (key, channel) => channels[key]?.includes(channel) ? eligibleMembership(key) : { kind: 'ineligible', reason: 'absent' },
    hasUnresolved: () => false,
    request: () => {},
  }
}

/** Default restart delay (seconds): the restart timer fires within a few ms. */
export const FAST_RESTART_DELAY_S = 0.005

/** A restart delay (seconds) that never fires during a test. */
export const NEVER_FIRE_RESTART_DELAY_S = 9999

/** A connection that serves, so only the bring-up outcome decides whether a persona is up. */
const SERVING_CONNECTION: PersonaConnectionStatus = { state: 'up', identity: { botUserId: 'U0SERVING', botId: 'B0SERVING' } }

// ---------------------------------------------------------------------------
// Lost-message recovery states
// ---------------------------------------------------------------------------

/**
 * Every recovery state a lost-message notice reports, in the contract order:
 * the list `src/lost-message.ts` exports, re-exported, never a copy.
 */
export { LOST_MESSAGE_STATES }

/**
 * What a recovery state needs of the harness it is arranged on: the up check
 * (`upCheck`, so `arrange` can take P's bring-up outcome off `up`), every
 * restart launch held open (`holdLaunches`, released by
 * `h.releaseLaunches()`), and the server-wide `session_restart_delay` (0:
 * auto-restart disabled). A caller's own harness wrapper takes these three
 * and hands them to `makeRoutingHarness` (the delay through `overrides`).
 */
export interface LostStateOptions {
  upCheck?: boolean
  holdLaunches?: boolean
  sessionRestartDelay?: number
}

/** How one recovery state is arranged for P's next lost message, and what follows once it is handled. */
export interface LostStateSetup {
  /** Harness options the state needs (see `LostStateOptions`), merged over the caller's. */
  opts: LostStateOptions
  /**
   * Put persona `key`, whose launches run in `cwd`, in the state, through the
   * harness's real inputs, on a harness whose restart delay fires fast (so a
   * wrongly scheduled restart would launch). Throws when the input did not
   * take.
   */
  arrange(h: RoutingHarness, key: string, cwd: string): Promise<void> | void
  /** Whether a restart of P is pending or active right after the message (one arranged before it, or its own). */
  pending: boolean
  /** The launches there are once the message is handled, each of P in `cwd`. */
  launches: number
}

/** Throws `what` unless `ok`: an arrangement whose input did not take. */
function arranged(ok: boolean, what: string): void {
  if (!ok) throw new Error(`lost-message state arrangement failed: ${what}`)
}

/**
 * Put persona `key` at the restart cap through the real backoff
 * state: `RESTART_FAILURE_CAP` failures recorded with `recordFailure`, as
 * counted launch failures record them. Throws unless `isAtCap` then answers
 * true. `resetRoutingState()` undoes it, as the recovery harness's
 * `cleanup()` does. The one copy: tests/test-helpers/recovery-harness.ts
 * exports it beside that harness, so no file keeps its own.
 */
export function putAtRestartCap(key: string): void {
  for (let i = 0; i < RESTART_FAILURE_CAP; i++) recordFailure(key)
  arranged(isAtCap(key, RESTART_FAILURE_CAP), 'P is not at the restart cap')
}

/**
 * Make persona `key` wait on an old-life hold whose old key's kill failed
 * as production reaches it: a real hold set
 * (`createOldLifeHoldSet`) installed in the session manager
 * (`setOldLifeHolds`) with the old-life wait's bindings over the harness's
 * applied config (`setOldLifeWaitBindings`: the waiting personas are read
 * from it; an arm that arms nothing, since no wait starts here), one hold on
 * P's own `cscb_<key>` at its working directory, as apply step 1 begins it,
 * marked kill-failed as a failed teardown kill marks it. Throws unless the
 * session manager's `waitsOnKillFailedHold` then answers true for P.
 * `resetRoutingState()` removes both installs.
 */
export function waitOnKillFailedHold(h: RoutingHarness, key: string): void {
  const persona = supportedPersonaFor(h.config, key)
  if (persona === undefined) throw new Error(`lost-message state arrangement failed: no applied persona ${JSON.stringify(key)}`)
  const holds = createOldLifeHoldSet({ log: () => {} })
  setOldLifeHolds(holds)
  setOldLifeWaitBindings({ retryArm: { arm: () => false }, clock: h.holdClock, log: () => {}, appliedConfig: () => h.config })
  const instanceId = personaInstanceId(key)
  holds.begin({ instanceId, oldKey: key, directory: persona.working_directory, cause: OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1 })
  holds.markKillFailed(instanceId)
  arranged(waitsOnKillFailedHold(key), 'P does not wait on an old-life hold marked kill-failed')
}

/**
 * The one per-state table for a lost message's recovery state: each state of `LOST_MESSAGE_STATES` arranged through
 * the harness's real inputs, with what it leaves. Only `starting-now`
 * schedules a restart from the message; `session-starting`'s launch and
 * `restarting`'s timer were arranged before it.
 */
export const LOST_STATE_SETUPS: Readonly<Record<LostMessageState, LostStateSetup>> = {
  // P's bring-up outcome is not up while its connection still
  // delivers the message, through the real up predicate.
  'not-up': {
    opts: { upCheck: true },
    arrange: (h, key) => { h.notUp.add(key) },
    pending: false,
    launches: 0,
  },
  // set entry, on a CONFLICT.
  'held-for-human': {
    opts: {},
    arrange: (h, key) => {
      h.latch.setFromConflict(key, conflictForPersona(key), { refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: LATCH_ROW_STATE_NO_ROW })
      arranged(h.latch.isLatched(key), 'P is not latched')
    },
    pending: false,
    launches: 0,
  },
  // The hold's set, as a reuse spawn's ErrInvalidFlags whose re-check passed sets it.
  'cannot-launch': {
    opts: {},
    arrange: (h, key) => {
      h.invalidFlagsHold.set(key, CODEX_BOTS_VERSION)
      arranged(h.invalidFlagsHold.isHeld(key), 'P is not held on ErrInvalidFlags')
    },
    pending: false,
    launches: 0,
  },
  // old-life half, through the session manager's real query
  // (`waitsOnKillFailedHold`, as main() binds it): P waits on a hold of its
  // own row whose old key's kill failed (`waitOnKillFailedHold`).
  'kill-failed': { opts: {}, arrange: (h, key) => { waitOnKillFailedHold(h, key) }, pending: false, launches: 0 },
  // entry: a refusal from a tmux-touching verb starts the condition,
  // with P's retry timer armed (state 5 applies only while it is
  // production arms it at the same refusal).
  'not-answering': {
    opts: {},
    arrange: (h, key) => {
      arranged(h.tmuxUnresponsive.start(key, 'resume', errTmuxUnresponsive('resume')) === 'started', 'the condition did not start')
      h.retryArmed.add(key)
    },
    pending: false,
    launches: 0,
  },
  // A restart's launch of P in flight and held open: a launch running
  // (production: `isLaunchInFlight`). A stacked launch would make two.
  'session-starting': {
    opts: { holdLaunches: true },
    arrange: async (h, key, cwd) => {
      scheduleRestart(key, cwd)
      await waitFor(() => h.launches.length === 1)
      arranged(h.launches.length === 1 && h.isLaunchInFlight(key), 'no launch of P in flight')
    },
    pending: true,
    launches: 1,
  },
  // A restart of P whose timer never fires; restart.ts can launch again after.
  'restarting': {
    opts: {},
    arrange: (h, key, cwd) => {
      const delay = h.restartDelayS
      h.restartDelayS = NEVER_FIRE_RESTART_DELAY_S
      scheduleRestart(key, cwd)
      h.restartDelayS = delay
      arranged(isRestartPendingOrActive(key), 'no restart of P pending')
    },
    pending: true,
    launches: 0,
  },
  'starting-now': { opts: {}, arrange: () => {}, pending: true, launches: 1 },
  // restart.ts itself would launch (a nonzero restart delay) if it were asked.
  'auto-restart-disabled': { opts: { sessionRestartDelay: 0 }, arrange: () => {}, pending: false, launches: 0 },
  'restart-limit-reached': {
    opts: {},
    arrange: (_h, key) => { putAtRestartCap(key) },
    pending: false,
    launches: 0,
  },
}

// ---------------------------------------------------------------------------
// The lost-message row read
// ---------------------------------------------------------------------------

/** A scripted row read that rejects (see `ROW_READ_REJECTION_MESSAGE`). */
export const ROW_READ_REJECTS = 'rejects'

/** What one scripted row read answers: a reading from src/liveness-reading.ts, or a rejection. */
export type RowReadAnswer = LivenessReading | typeof ROW_READ_REJECTS

/**
 * Runs, awaited, after a scripted read of persona `key` is recorded and
 * before it settles: latch P, raise an outage or hold the read open.
 */
export type RowReadDuring = (h: RoutingHarness, key: string) => void | Promise<void>

/** One persona's scripted row read. */
export interface RowReadScript {
  answer: RowReadAnswer
  during?: RowReadDuring
}

/** What a persona with no script answers: the `dead` reading (no row), as the restart deps' probe. */
export const UNSCRIPTED_ROW_READING: LivenessReading = LIVENESS_READING_DEAD

/**
 * The message of a scripted rejection's error: the leak sentinel only inside
 * a fake token and a ticket URL (`sentinelInMessage`), the shapes
 * `redactSlackLogText` removes.
 */
export const ROW_READ_REJECTION_MESSAGE = `status read failed (${sentinelInMessage('row-read')})`

/** `ROW_READ_REJECTION_MESSAGE` as a log line keeps it once redacted. */
export const ROW_READ_REJECTION_REDACTED = `status read failed (${REDACTED_SENTINEL_TAIL})`

/** The error a scripted rejection throws: its message as above, its `detail` the bare sentinel (never to be logged). */
function rowReadRejection(): Error {
  return Object.assign(new Error(ROW_READ_REJECTION_MESSAGE), { detail: LEAK_SENTINEL })
}

/** A script, from an answer alone or a whole script. */
function toRowReadScript(value: RowReadAnswer | RowReadScript): RowReadScript {
  return typeof value === 'object' && 'answer' in value ? value : { answer: value }
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/** One captured `notifications/claude/channel` call. */
export interface ChannelNotification {
  method: string
  params: { content: string; meta: Record<string, string> }
}

/**
 * Runs when a fake session's `notification()` is called, before the call is
 * recorded; awaited, so a pending hook holds the send open and a throwing one
 * fails it (the notification is then not recorded).
 */
export type NotifyHook = (msg: ChannelNotification) => void | Promise<void>

/**
 * A fake MCP server whose `notification()` records into `notifications`, or
 * throws when `throws`. `onNotify`, when given, runs first (see `NotifyHook`).
 * The thrown message carries `LEAK_SENTINEL` only inside a fake token and a
 * `wss://…?ticket=` URL (`sentinelInMessage`): log lines keep a message
 * after `redactSlackLogText`, which removes both shapes, so the sentinel
 * shows only if redaction is skipped.
 */
export function makeSessionServer(notifications: ChannelNotification[], throws = false, onNotify?: NotifyHook): Server {
  return {
    connect: async () => {},
    notification: async (msg: ChannelNotification) => {
      if (throws) throw new Error(`notification failed (${sentinelInMessage('notify')})`)
      if (onNotify) await onNotify(msg)
      notifications.push(msg)
    },
  } as unknown as Server
}

/** A fake transport with MCP session ID `sessionId`; `_streamMapping` holds `_GET_stream` unless `streamless`. */
export function makeTransport(sessionId: string, streamless = false): WebStandardStreamableHTTPServerTransport {
  return {
    sessionId,
    _streamMapping: new Map<string, unknown>(streamless ? [] : [['_GET_stream', {}]]),
    handleRequest: async () => new Response(),
    close: async () => {},
  } as unknown as WebStandardStreamableHTTPServerTransport
}

/** One session the harness registered. */
export interface SessionHandle {
  /** Working directory the session reports. */
  cwd: string
  /** Its transport's MCP session ID. */
  mcpSessionId: string
  /** Notifications its server received. */
  notifications: ChannelNotification[]
}

export interface RegisterSessionOptions {
  /** Distinguishes this session's cwd and MCP session ID from the persona's first one. */
  tag?: string
  /** The session has lost its `_GET_stream`. */
  streamless?: boolean
  /** The session reads `connected: false`. */
  disconnected?: boolean
  /** The session's `notification()` throws. */
  throwOnNotify?: boolean
  /** Runs when the session's `notification()` is called, awaited before it is recorded (see `NotifyHook`). */
  onNotify?: NotifyHook
}

// ---------------------------------------------------------------------------
// Restart deps
// ---------------------------------------------------------------------------

/** One launch the restart module issued. `sessionId` is present only when it passed one. */
export interface LaunchCall {
  key: string
  cwd: string
  sessionId?: string
}

export interface RestartFakeOptions {
  /** Restart delay (seconds), or a getter read at call time. Default `FAST_RESTART_DELAY_S`. */
  restartDelayS?: number | (() => number)
  /** Replaces the launch outcome (default: resolves true). Called after the launch is recorded. */
  launchSession?: (key: string, cwd: string, sessionId?: string) => Promise<boolean>
  /** The restart work's per-persona serializer (`RestartDeps.serialize`); absent, the work runs at once. */
  serialize?: PersonaSerialize
}

/** What `makeRestartDeps` adds to the restart deps: its captures and its in-flight query. */
export interface RestartFakeCaptures {
  /** Every launch issued, in order. */
  launches: LaunchCall[]
  /** Every key the relaunch gate (`canRestart`) was asked about, in order. */
  restartAsks: string[]
  /** Whether a launch for `key` has been issued and has not settled (production: `isLaunchInFlight`). */
  isLaunchInFlight(key: string): boolean
}

/**
 * Restart deps whose session always reads `dead`, whose kill answers the
 * success outcome (`killed` with `kill_sent: true`, `src/checked-kill.ts`
 * only a success lets the launch follow), whose launches are recorded
 * in `launches` (and counted in flight until their outcome settles) and whose
 * relaunch-gate asks are recorded in `restartAsks`.
 */
export function makeRestartDeps(opts: RestartFakeOptions = {}): RestartDeps & RestartFakeCaptures {
  const launches: LaunchCall[] = []
  const restartAsks: string[] = []
  const inFlight = new Map<string, number>()
  const delay = opts.restartDelayS ?? FAST_RESTART_DELAY_S
  return {
    launches,
    restartAsks,
    isLaunchInFlight: (key) => (inFlight.get(key) ?? 0) > 0,
    canRestart: (key) => {
      restartAsks.push(key)
      return true
    },
    isSessionAlive: async () => LIVENESS_READING_DEAD,
    isSessionConnected: () => false,
    reconnectSession: async () => 'success',
    killSession: async () => ({ kind: KILL_OUTCOME_KILLED, killSent: true }),
    launchSession: async (key, cwd, sessionId) => {
      launches.push(sessionId === undefined ? { key, cwd } : { key, cwd, sessionId })
      inFlight.set(key, (inFlight.get(key) ?? 0) + 1)
      try {
        return opts.launchSession ? await opts.launchSession(key, cwd, sessionId) : true
      } finally {
        const left = (inFlight.get(key) ?? 1) - 1
        if (left > 0) inFlight.set(key, left)
        else inFlight.delete(key)
      }
    },
    getRestartDelay: () => (typeof delay === 'function' ? delay() : delay),
    isShuttingDown: () => false,
    onCapReached: () => {},
    ...(opts.serialize === undefined ? {} : { serialize: opts.serialize }),
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** One persona as the harness built it. */
export interface PersonaHandle {
  persona: Persona
  stub: StubSlack
  /** Notifications its first registered session received (empty when it has none). */
  notifications: ChannelNotification[]
  /** Working directory its first registered session reports, when it has one. */
  sessionCwd?: string
}

export interface RoutingHarnessOptions {
  /** Caller-supplied current observations, never inferred from configuration. */
  membership?: PersonaRoutingDeps['membership']
  /** Names with a registered session; default every persona. */
  sessions?: readonly string[]
  /** Names whose registered session has lost its `_GET_stream`. */
  streamless?: readonly string[]
  /** Names whose registered session reads `connected: false`. */
  disconnected?: readonly string[]
  /** Names whose session's `notification()` throws. */
  throwOnNotify?: readonly string[]
  /** Per-name hook on the harness-registered session's `notification()` (see `NotifyHook`). */
  onNotify?: Readonly<Record<string, NotifyHook>>
  /** Per-name stub options, merged over the leak marker. */
  stubOptions?: Readonly<Record<string, StubSlackOptions>>
  /** The Delivered Reaction In Force `h.reply`'s legacy acknowledgement removal reads for every persona; default Off (no Slack call). */
  ackReaction?: string
  /** The archive DB the archive seam writes to; the seam is a no-op without one. */
  archiveDb?: Database
  /** Replaces the user-name lookup (default: `users.info` on P's client from `clientFor`, the user ID when it has none). */
  resolveUserName?: DeliveryPreparationDeps['resolveUserName']
  /** Lookup timer dependency; independent from recovery timers. */
  preparationClock?: DeliveryPreparationDeps['clock']
  /** Server-wide config overrides (e.g. `session_restart_delay`). */
  overrides?: Partial<Omit<PersonaConfig, 'personas'>>
  /** Initial `h.restartDelayS`. Default `FAST_RESTART_DELAY_S`. */
  restartDelayS?: number
  /** Replaces the restart deps' launch outcome, e.g. a promise held open. */
  launchSession?: RestartFakeOptions['launchSession']
  /** The restart deps' serializer (see `RestartFakeOptions.serialize`). */
  serialize?: RestartFakeOptions['serialize']
  /** Clock for the per-persona dedupe stores (e.g. a fake clock's `now`); default the module's (`Date.now`). */
  dedupeClock?: () => number
  /** Replaces the routing's `notify` (default: the real notifier, `h.notifier.notify`); calls are still recorded in `h.notices`. */
  notify?: PersonaNotifier['notify']
  /** The routing's up predicate; absent, as by default (and without `upCheck`), every persona counts as up. */
  isPersonaUp?: PersonaRoutingDeps['isPersonaUp']
  /**
   * Bind the up check (see the file comment): the real up predicate, not up
   * for the keys in `h.notUp`, each ask recorded in `h.upAsks`. `isPersonaUp`
   * replaces it.
   */
  upCheck?: boolean
  /** Names whose bring-up outcome is not up first (`h.notUp`); implies `upCheck`. */
  notUp?: readonly string[]
  /** Hold every restart launch's outcome open until `h.releaseLaunches()` (ignored when `launchSession` is given). */
  holdLaunches?: boolean
  /**
   * Bind the routing's `armRetryTimerIfMissing` as a member
   * that records each ask in `h.retryTimerArms` and arms P's timer (adds the
   * key to `h.retryArmed`). Absent, as by default: the member is absent.
   */
  armRetryTimer?: boolean
  /**
   * Names whose retry timer is armed first (`h.retryArmed`, read by the
   * routing's `isRetryArmed`); default every persona, as production arms it
   * at every state-5 source. `[]`: none armed.
   */
  retryArmed?: readonly string[]
  /**
   * Install the real outage state (`initOutageState`) with a recording sink
   * (`h.outageNotices`) and no agent-director client, so a raise or clear
   * works and its notice is not a Slack post. Default off: no outage state is
   * installed, and a raise does nothing. `resetRoutingState()` removes it.
   */
  outageState?: boolean

  isLaunchRunning?: PersonaRoutingDeps['isLaunchRunning']
  /** Names first held on `ErrInvalidFlags` (`h.invalidFlagsHold`, `cannot-launch`). */
  heldOnInvalidFlags?: readonly string[]
  /** Names whose kill failed first (`h.killFailed`, `kill-failed`). */
  killFailed?: readonly string[]
  /** Names with a live-row sequence or old-life wait step running first (`h.sequenceOrWaitRunning`, `restarting`). */
  sequenceOrWaitRunning?: readonly string[]
  /**
   * Names with work in flight that is not a launch first (`h.workInFlight`),
   * read by the routing's in-flight gate beside the harness's own launches
   * in flight.
   */
  workInFlight?: readonly string[]
  /**
   * Give the routing its lost-message row read, scripted
   * per persona name: an answer, or a script with a `during` callback (see
   * the file comment). `{}` binds the read with every persona unscripted
   * (`UNSCRIPTED_ROW_READING`). Absent, as by default: no read is bound, so
   * none is made.
   */
  rowRead?: Readonly<Record<string, RowReadAnswer | RowReadScript>>
  /**
   * The channel mode `h.config` is built in, through its
   * `allow_invited_channels` switch; it replaces a switch in
   * `overrides`. Absent: the switch as `overrides` sets it, else declarative
   * mode.
   */
  mode?: ChannelMode
  /** Opt in to real Thread Memory over the same shared authority as routing. */
  threadMemory?: {
    fs?: ThreadHarnessOptions['fs']
    /** Exercise the unresolved-store boundary when the joins dependency is absent. */
    joins?: false
    onHoldStored?: PersonaRoutingDeps['onHoldStored']
    /** Routing's receipt clock: a fake clock's `now`, never the wall clock. Each reading adds `monotonic` to `h.order`. */
    monotonicNow?: () => number
    /**
     * Give routing a recording `postHolds` (`h.heldPostHolds`, `held:<key>` in
     * `h.order`). It tracks nothing, so it releases the outcome retention it is
     * handed; `'throw'` throws after recording, leaving routing to release it.
     */
    postHolds?: 'record' | 'throw'
    /**
     * Compose the production Post Hold and Memory Hold resolvers as server.ts
     * does (`h.resolvers`), replacing `monotonicNow` and `postHolds`: over this
     * harness's queue, Thread Memory and own-post owner, with routing's
     * `releaseHeld` as their release, the owner's events checking the Post Hold
     * resolver, and both hold owners notified on `onHoldStored`. Their clock is
     * `h.resolvers.clock`; the harness's `threads.close()`/`crash()` stops them.
     */
    resolvers?: true
  }
  /** Queue I/O and event seams; all paths remain under baseDir. */
  queueOptions?: Pick<DeliveryQueueOptions, 'fs' | 'onEvent'>
  onReceived?: PersonaRoutingDeps['onReceived']
  /** Passed to the routing unchanged. Absent, as by default: no own-message hook. */
  onOwnMessage?: PersonaRoutingDeps['onOwnMessage']
  /**
   * Load the stored-choice store the routing reads (`h.channelDelivery`
   * ) over the caller's state directory (see
   * `RoutingChannelDeliveryOptions`). Absent: no store, so no stored choice
   * applies.
   */
  channelDelivery?: RoutingChannelDeliveryOptions
  /**
   * The routing's Run Bot Identities query, each ask recorded in
   * `h.runBotAsks`. Absent, as by default: the member is absent, so the
   * routing counts every reactor as a Run Bot and accepts no reaction.
   */
  isRunBotIdentity?: (id: string) => boolean
  /** Wraps the queue's `accept` as the routing calls it (a scripted failed or rejected store); the queue itself is unchanged. */
  wrapAccept?: (accept: QueueAccept) => QueueAccept
  /** Wraps the queue's `lookupReactionKey` as the routing calls it (a scripted failed lookup); the queue itself is unchanged. */
  wrapLookupReactionKey?: (lookup: PersonaRoutingDeps['queue']['lookupReactionKey']) => PersonaRoutingDeps['queue']['lookupReactionKey']
  /** Wraps the real preparation's `prepare` as the routing calls it (to record or hold it); the preparation itself is unchanged. */
  wrapPrepare?: (prepare: DeliveryPreparation['prepare']) => DeliveryPreparation['prepare']
  /** Runs for each log line once it is in `h.logs`; a throw makes the log seam throw. */
  logHook?: (line: string) => void
  /**
   * A queue its owner has started and stops (an engine harness's), used by
   * the routing and its preparation instead of a queue of their own;
   * `h.queueFaults` then injects nothing. Stop `h.preparation` before the
   * owner stops it.
   */
  queue?: ReturnType<typeof createDeliveryQueue>
}

/** The stored-choice store a routing harness loads. */
export interface RoutingChannelDeliveryOptions {
  /** Reuse a membership fixture's live authority, including its publications. */
  authority?: SharedChannelAuthority
  /**
   * The caller's own `mkdtempSync` state directory, under the OS temp
   * directory, holding the stored-choice file (seeded beforehand with
   * `writeChannelDeliveryRecord`, or none). The harness throws for any other
   * directory, and writes no file there itself.
   */
  stateDir: string
  /**
   * Load the store unreadable: its read seam fails the open with `EACCES`,
   * so the store logs its `channel-delivery-unreadable` line to `h.logs` and
   * answers no stored choice for the run. The file, if any, is not read.
   */
  unreadable?: boolean
}

/** The errno an unreadable store's open fails with. */
const UNREADABLE_STORE_CODE = 'EACCES'

/** A read seam whose open fails, so the store is loaded unreadable without touching the file. */
const UNREADABLE_STORE_FS: Partial<PersonaConfigFs> = {
  openFile: () => {
    throw Object.assign(new Error(`${UNREADABLE_STORE_CODE}: permission denied`), { code: UNREADABLE_STORE_CODE })
  },
}

/** Throws unless `stateDir` is a directory under the OS temp directory and not the real home. */
function requireTempStateDir(stateDir: string): void {
  const dir = resolve(stateDir)
  const tempDir = osTempDir()
  if (isRealHome(dir) || dir === tempDir || !isUnder(dir, tempDir)) {
    throw new Error('makeRoutingHarness: the channelDelivery state directory must be a mkdtempSync directory under the OS temp directory')
  }
}

/** One notice the routing raised: the persona key and the body, without the notifier's persona prefix. */
export interface RaisedNotice {
  key: string
  text: string
}

/** The opt-in production hold resolvers (`threadMemory.resolvers`), as server.ts composes them. */
export interface RoutingHoldResolvers {
  /**
   * The hold clock: routing's receipt reading (`monotonic` in `h.order`) and
   * both resolvers' timers, as HOLD_CLOCK. Its flush waits for the queue's and
   * Thread Memory's disk work. Decision times are Thread Memory's clock.
   */
  clock: FakeClock
  post: PostHoldResolver
  memory: MemoryHoldResolver
  postEvents: PostHoldEvent[]
  memoryEvents: MemoryHoldEvent[]
  /** Each release a resolver fed back through routing's `releaseHeld`, in order. */
  releases: Array<{ owner: 'post' | 'memory'; key: string; seq: number; mode: MemoryHoldMode }>
}

/** One `held` call routing made on the opt-in recording `postHolds` or production resolvers. */
export interface HeldPostHoldCall {
  key: string
  hold: StoredPostHold
  /** No microtask had run since the key's queue `stored` event: the call ran in its store's own turn. */
  storeTurn: boolean
}

/** One captured `chat.postMessage`, tagged with the key of the persona whose stub made it. */
export interface HarnessPost {
  key: string
  channel: string
  text: string | undefined
}

export interface RoutingHarness {
  threads?: ThreadMemoryHarness
  threadMemoryReads: Array<[string, string, string]>
  /** Every Pending Own Posts read the opt-in Thread Memory wiring answered, in order. */
  pendingOwnPostReads: Array<[string, string]>
  /** Resolver notifications, recorded only by the opt-in Thread Memory wiring. */
  holdStored: string[]
  /** Each `held` call of the opt-in recording `postHolds` or production resolvers, in order. */
  heldPostHolds: HeldPostHoldCall[]
  /** The one own-post owner the opt-in Thread Memory wiring builds; its `operation` views show which outcomes stay retained. */
  readonly ownPostJoins: OwnPostJoins | undefined
  /** The opt-in production hold resolvers (`threadMemory.resolvers`). */
  resolvers?: RoutingHoldResolvers
  releaseHeld: PersonaRouting['releaseHeld']
  /** Preparation requests made by opt-in routing, including requests the preparer refuses. */
  preparationCalls: Array<{ key: string; seq: number }>
  /** Hold the routing's detached saves for one persona; release before cleanup. */
  holdJoinSaves(key: string): () => void
  settleJoinSaves(): Promise<void>
  ready(): Promise<void>
  queue: ReturnType<typeof createDeliveryQueue>
  /** Tracks the queue's disk waits; the opt-in Thread Memory clock's flush settles on it. */
  queueIo: DurableIo
  queued(name: string): QueueItem[]
  /** The applied config the routing reads at call time; set to null for none, or edit it. */
  config: PersonaConfig | null
  /** The persona handle by name. */
  p(name: string): PersonaHandle
  all: PersonaHandle[]
  clients: PersonaClients
  /** Lines from the module's log seam. */
  logs: string[]
  /** Ordered markers: `ack`, `archive:<key>`, `config`, `identity:<key>`; with Thread Memory, `hold-stored:<key>`, and with its Post Hold options `monotonic` and `held:<key>`. */
  order: string[]
  /** Launches the restart module issued. */
  launches: LaunchCall[]
  /** Every key the restart module's relaunch gate (`canRestart`) was asked about: one per restart scheduled and one per timer fire. */
  restartAsks: string[]
  /** Whether one of the harness's restart launches for `key` is in flight (issued, outcome not settled). */
  isLaunchInFlight(key: string): boolean
  /** The latch the routing's latched query reads: factory, bare (no set observer, so a set posts nothing). */
  latch: ConflictLatch
  /** The episodes instance on `episodesClock`; its sink records into `episodeNotices`, never a Slack stub. */
  episodes: PersonaEpisodes
  /** The fake clock the episodes run on. */
  episodesClock: FakeClock
  /** Every notice `episodes` handed to its sink (the condition's onset, alert or recovery), in order. */
  episodeNotices: RaisedNotice[]
  /** `tmux-unresponsive` condition over `episodes`; the routing asks its `holds`. No alert threshold, so no timer. */
  tmuxUnresponsive: TmuxUnresponsiveCondition
  /** Every onset or all-clear the outage state emitted (with the `outageState` option), in order; never a Slack post. */
  outageNotices: RaisedNotice[]
  /** The hold the routing's held-on-invalid-flags query reads (`cannot-launch`): the hold's factory, bare (no set reaction, so a set posts nothing). */
  invalidFlagsHold: InvalidFlagsHold
  /** Keys whose kill failed (`kill-failed`), read at call time. */
  killFailed: Set<string>
  /** Keys with a live-row sequence or old-life wait step running (`restarting`), read at call time. */
  sequenceOrWaitRunning: Set<string>
  /** Keys with work in flight that is not a launch, read by the in-flight gate at call time. */
  workInFlight: Set<string>
  /** Each persona's scripted row read, by key, read at call time (with the `rowRead` option). */
  rowReadScripts: Map<string, RowReadScript>
  /** The key of every row read the routing made, in order, recorded at the read's start. */
  rowReads: string[]
  /** `read:<key>` at each row read's start and `notice:<key>` for each notice the routing raised, in order. */
  readOrder: string[]
  /** Keys whose bring-up outcome is not up, read by the up check at call time (with `upCheck` or `notUp`). */
  notUp: Set<string>
  /** Every key the up check was asked about, in order (with `upCheck` or `notUp`). */
  upAsks: string[]
  /** The bring-up outcome the up check reads (`up` unless the key is in `notUp`), for a relaunch gate over the same state. */
  upOutcomes: { isUp(key: string): boolean }
  /** Settle every launch outcome held open (`holdLaunches`) as `ok`; returns how many were held. */
  releaseLaunches(ok?: boolean): number
  /** Every key `armRetryTimerIfMissing` was asked to arm, in order (with `armRetryTimer`). */
  retryTimerArms: string[]
  /** Keys whose retry timer is armed, read by the routing's `isRetryArmed` at call time (see `retryArmed`). */
  retryArmed: Set<string>
  /** Restart delay (seconds) the restart deps report, read at call time. */
  restartDelayS: number
  /** Archive writes started through the seam. */
  archiveWrites: Promise<boolean>[]
  /**
   * Feed one event to the named personas (default: all), with a recording ack
   * unless `ack` is given, and the envelope flag an envelope with `envelope`
   * overrides carries (`envelopeFlagOf`, default `false`; one
   * of `ENVELOPE_FLAG_FORMS` for each form), and `provenance` passed to
   * routing unchanged (default none).
   */
  receive(
    event: unknown,
    names?: readonly string[],
    ack?: () => Promise<void> | void,
    envelope?: EnvelopeOverrides,
    provenance?: PersonaEventProvenance,
  ): Promise<void>
  /** Feed one event to raw persona keys, with a recording ack and the envelope flag as `receive` gives it. */
  receiveKeys(event: unknown, keys: readonly string[], envelope?: EnvelopeOverrides): Promise<void>
  /**
   * Replace `h.config` with the same personas built under `mode`'s switch
   * as a confirmed switch change applies in place:
   * the next event is decided in that mode. Edits a case made to `h.config`
   * are not carried over; `h.p(name).persona` keeps the persona as first built.
   */
  setMode(mode: ChannelMode): void
  /**
   * The stored choices the routing reads at each fungible-mode event
   * (`getChannelDelivery`): the store the `channelDelivery`
   * option loaded, else null. A case may replace it.
   */
  channelDelivery: ChannelDeliveryStore | null
  /** The path of every write the store made, in order; the routing makes none. */
  channelDeliveryWrites: string[]
  /** Persona `key`'s heard set, through the routing's own `heardChannels`. */
  heardChannels(key: string): ReadonlySet<string>
  /** The routing's own per-key forget, as the persona teardown calls it. */
  forget(key: string): void
  /** Keys of the named personas. */
  keys(names: readonly string[]): string[]
  /** Register a (further) session for the named persona in the real registry; a live one is replaced. */
  registerFor(name: string, opts?: RegisterSessionOptions): SessionHandle
  /** Every `chat.postMessage` on every stub, tagged with the stub's persona key, in persona order. */
  allPosts(): HarnessPost[]
  /** The `chat.postMessage` calls to conversation `channel` (a `C…` or `D…` ID), on any persona's stub. */
  postsTo(channel: string): HarnessPost[]
  /** The real persona notifier the routing's `notify` defaults to (`flush(key)` posts held notices). */
  notifier: PersonaNotifier
  /** The notifier's destination hold (holds and retries a notice whose destination fails), on `holdClock`. */
  hold: PersonaDestinationHold
  /** The fake clock the destination hold runs on. */
  holdClock: FakeClock
  /** Every notice the routing raised through `notify`, in order (body only). */
  notices: RaisedNotice[]
  /** The text the notifier posts for persona `name` and notice body `body` (its persona prefix, then the body). */
  noticeText(name: string, body: string): string
  /**
   * Persona `name`'s `reply` tool call with `args`, through the real session
   * server over the same clients, the real ack tracker and the same reply
   * settings as the routing (see the file comment). Resolves once the call has
   * returned; rejects when the tool reports an error.
   */
  reply(name: string, args: Record<string, unknown>): Promise<void>
  /** Results from the real reply tool, including errors, in completion order. */
  replyResults: Array<Awaited<ReturnType<Client['callTool']>>>
  /**
   * Feed one reaction event to the named persona's reaction intake once the
   * queue is ready, with a recording ack unless `ack` is given and the
   * envelope flag as `receive` gives it.
   */
  receiveReaction(event: unknown, name: string, ack?: SlackAck, envelope?: EnvelopeOverrides): Promise<void>
  /**
   * Hand the named persona's reaction intake one reaction another persona
   * made with its `react` tool, once the queue is ready: no envelope and no
   * ack. Resolves with the intake's result.
   */
  receiveBotToolReaction(name: string, input: BotToolReactionInput): Promise<BotToolReactionIntakeResult>
  /** The real preparation the routing prepares through; stop it in cleanup. */
  readonly preparation: DeliveryPreparation
  /** Every ask of the `isRunBotIdentity` option's query, in order. */
  runBotAsks: string[]
  /** Every `onReceived` report the routing made (queued feedback for accepted work), in order. */
  received: Array<{ key: string; seq: number }>
  /** Confirmed identities by persona key, replacing the stub's (`undefined`: not known), read at call time. */
  identities: Map<string, ReturnType<PersonaRoutingDeps['getBotIdentity']>>
  /**
   * Queue disk control: `fileSync`, when set, runs before each fsync of a
   * regular queue file, never the directory's; a throw fails that fsync.
   */
  queueFaults: { fileSync?: () => void }
  /** Everything the harness captured, for `assertNoLeak`. */
  captured(): Record<string, unknown>
}

/**
 * Build the real routing module over `specs` (see the file comment). Every
 * persona path is under `baseDir`, the test's own temp directory.
 */
export function makeRoutingHarness(
  specs: PersonaSpec[],
  baseDir: string,
  opts: RoutingHarnessOptions = {},
): RoutingHarness {
  if (opts.channelDelivery !== undefined) requireTempStateDir(opts.channelDelivery.stateDir)
  /** The configuration under `mode`'s switch, or the switch `overrides` sets when no mode is given. */
  const configIn = (mode: ChannelMode | undefined) =>
    makeMultiPersonaConfig(specs, baseDir, {
      ...opts.overrides,
      ...(mode === undefined ? {} : { channel_mode: mode }),
    })
  const config = configIn(opts.mode)
  const handles = config.personas.map((persona): PersonaHandle => ({
    persona,
    stub: makeStubSlack({ leakMarker: LEAK_SENTINEL, ...opts.stubOptions?.[persona.name] }),
    notifications: [],
  }))
  const byKey = (key: string) => handles.find((x) => x.persona.key === key)
  const byName = (name: string) => {
    const found = handles.find((x) => x.persona.name === name)
    if (!found) throw new Error(`no persona ${name}`)
    return found
  }
  const clients = makePersonaClients((key) => byKey(key)?.stub)
  const extraNotifications: ChannelNotification[][] = []

  function registerFor(name: string, reg: RegisterSessionOptions = {}): SessionHandle {
    const { persona } = byName(name)
    const suffix = reg.tag ? `-${reg.tag}` : ''
    const session: SessionHandle = {
      cwd: join(baseDir, 'live', `${persona.key}${suffix}`),
      mcpSessionId: `mcp-${persona.key}${suffix}`,
      notifications: [],
    }
    const entry = registerSession(
      session.cwd,
      persona.key,
      makeTransport(session.mcpSessionId, reg.streamless ?? false),
      makeSessionServer(session.notifications, reg.throwOnNotify ?? false, reg.onNotify),
    )
    if (reg.disconnected) entry.connected = false
    return session
  }

  const withSession = new Set(opts.sessions ?? config.personas.map((p) => p.name))
  for (const handle of handles) {
    const { name } = handle.persona
    if (!withSession.has(name)) continue
    const session = registerFor(name, {
      streamless: opts.streamless?.includes(name),
      disconnected: opts.disconnected?.includes(name),
      throwOnNotify: opts.throwOnNotify?.includes(name),
      onNotify: opts.onNotify?.[name],
    })
    handle.notifications = session.notifications
    handle.sessionCwd = session.cwd
  }

  // `holdLaunches`: every launch outcome pending until `h.releaseLaunches()`.
  const heldLaunches: Array<(ok: boolean) => void> = []
  const holdLaunch = (): Promise<boolean> => new Promise<boolean>((resolve) => { heldLaunches.push(resolve) })
  const restartDeps = makeRestartDeps({
    restartDelayS: () => h.restartDelayS,
    launchSession: opts.launchSession ?? (opts.holdLaunches === true ? holdLaunch : undefined),
    serialize: opts.serialize,
  })

  // The up check, as main() builds it: a connection that serves for every
  // persona, so only the bring-up outcome (read at call time) decides.
  const notUp = new Set<string>()
  const upOutcomes = { isUp: (key: string) => !notUp.has(key) }
  const isUp = createPersonaUpPredicate({ status: () => SERVING_CONNECTION }, upOutcomes)
  const upAsks: string[] = []
  const upCheck: PersonaRoutingDeps['isPersonaUp'] = opts.upCheck === true || opts.notUp !== undefined
    ? (key) => {
      upAsks.push(key)
      return isUp(key)
    }
    : undefined

  // The lost-message state inputs, as main builds them:
  // one latch, bare; one episodes instance on its own fake clock with the
  // condition over it (no alert threshold, so no timer); the outage state
  // only with `outageState`. Every sink records apart from the Slack stubs.
  // (`h` is read only when they are called.)
  const latch = createConflictLatch({ log: (line) => { h.logs.push(line) } })
  const invalidFlagsHold = createInvalidFlagsHold({ log: (line) => { h.logs.push(line) } })
  const episodesClock = createFakeClock()
  const episodes = createPersonaEpisodes({
    sink: (key, text) => { h.episodeNotices.push({ key, text }) },
    log: (line) => { h.logs.push(line) },
    clock: episodesClock,
  })
  const tmuxUnresponsive = createTmuxUnresponsiveCondition({ episodes, log: (line) => { h.logs.push(line) } })
  if (opts.outageState === true) {
    _resetOutageState()
    initOutageState({
      notify: (key, text) => { h.outageNotices.push({ key, text }) },
      getClient: () => { throw new Error('the routing harness has no agent-director client') },
    })
  }
  const keySet = (names: readonly string[] | undefined): Set<string> =>
    new Set((names ?? []).map((n) => byName(n).persona.key))

  // The notifier and its hold, as server.ts builds them: the applied persona
  // read at call time, the same client lookup as the routing, one log. (`h`
  // is read only when they are called.)
  const log = (line: string): void => { h.logs.push(line); opts.logHook?.(line) }
  const getPersona = (key: string): Persona | undefined => supportedPersonaFor(h.config, key)
  const webClientFor = (key: string) => clients.clientFor(key) as unknown as WebClient | undefined
  // As server.ts: one observer reads the owner built over this harness's memory.
  let ownPostJoins: OwnPostJoins | undefined
  const ownPosts = createOwnPostObserver(() => ownPostJoins)
  const { notifier, hold, clock: holdClock } = makeNotifierStack({
    getPersona,
    clientFor: webClientFor,
    getPersonaConfig: () => h.config,
    log,
    ownPosts,
  })
  // `h.reply`'s chunking source and per-persona reaction lookup, as server.ts binds the tools'.
  const getReplySettings = (): ReplySettings => replySettingsOf(null)
  const reactionsInForce: NonNullable<SessionToolDeps['reactionsInForce']> = key => {
    const persona = getPersona(key)
    return persona && { queued_ack_reaction: persona.queued_ack_reaction, ack_reaction: opts.ackReaction ?? false }
  }

  async function reply(name: string, args: Record<string, unknown>): Promise<void> {
    const { persona } = byName(name)
    const deps: SessionToolDeps = {
      log: line => h.logs.push(line),
      assertSendable: () => {},
      getReplySettings,
      getPersona,
      reactionsInForce,
      clientFor: webClientFor,
      inboxDir: join(baseDir, 'inbox'),
      resolveUserName: async (_key, userId) => userId,
      consumeAck,
      ownPosts,
      serverPort: 0,
      // The mode of the configuration in effect, read on every call from
      // `h.config` as src/server.ts reads it.
      getChannelMode: () => channelModeOf(h.config),
    }
    const entry: SessionEntry = {
      cwd: join(baseDir, 'reply', persona.key),
      personaKey: persona.key,
      transport: makeTransport(`mcp-reply-${persona.key}`),
      server: makeSessionServer([]),
      connected: true,
      peerPort: 0,
    }
    const server = createSessionServer(entry, deps)
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    const client = new Client({ name: 'routing-harness-reply', version: '1.0.0' }, { capabilities: {} })
    await client.connect(clientTransport)
    try {
      const result = await client.callTool({ name: 'reply', arguments: args })
      h.replyResults.push(result)
      if (result.isError) throw new Error(`reply as ${name} reported an error`)
    } finally {
      await client.close()
    }
  }

  const queueFaults: RoutingHarness['queueFaults'] = {}
  // With a `postHolds` bound, a key's store turn lasts until the next microtask after its `stored` event.
  const storeTurns = new Set<string>()
  const registers = opts.threadMemory?.postHolds !== undefined || opts.threadMemory?.resolvers === true
  const queueOptions: RoutingHarnessOptions['queueOptions'] = !registers ? opts.queueOptions : {
    ...opts.queueOptions,
    onEvent: event => {
      if (event.type === 'stored') { storeTurns.add(event.key); queueMicrotask(() => { storeTurns.delete(event.key) }) }
      opts.queueOptions?.onEvent?.(event)
    },
  }
  // `queueFaults.fileSync` runs before each fsync of a regular queue file, never the directory's.
  const queueIo = durableIo({
    base: queueOptions?.fs,
    before: step => { if (step.op === 'fsync' && step.fd !== undefined && queueFaults.fileSync && fs.fstatSync(step.fd).isFile()) queueFaults.fileSync() },
  })
  const queue = opts.queue ?? createDeliveryQueue({ stateDir: baseDir, now: opts.dedupeClock, ...queueOptions, fs: queueIo.fs })
  const joinSaveHolds = new Map<string, Promise<void>>()
  const joinSaves: Promise<unknown>[] = []
  const queueReady = opts.queue === undefined ? queue.start() : Promise.resolve()
  const h: RoutingHarness = {
    queue,
    queueIo,
    threadMemoryReads: [],
    pendingOwnPostReads: [],
    holdStored: [],
    heldPostHolds: [],
    get ownPostJoins() { return ownPostJoins },
    releaseHeld: (key, item, mode) => routing.releaseHeld(key, item, mode),
    preparationCalls: [],
    holdJoinSaves(key) {
      if (joinSaveHolds.has(key)) throw new Error('join saves already held')
      let release!: () => void
      joinSaveHolds.set(key, new Promise<void>(resolve => { release = resolve }))
      return () => { joinSaveHolds.delete(key); release() }
    },
    settleJoinSaves: async () => { await Promise.all(joinSaves) },
    ready: async () => { await queueReady; await threadReady },
    queued: name => queue.items(byName(name).persona.key),
    config,
    p: byName,
    all: handles,
    clients,
    logs: [],
    order: [],
    launches: restartDeps.launches,
    restartAsks: restartDeps.restartAsks,
    isLaunchInFlight: restartDeps.isLaunchInFlight,
    latch,
    episodes,
    episodesClock,
    episodeNotices: [],
    tmuxUnresponsive,
    outageNotices: [],
    invalidFlagsHold,
    killFailed: keySet(opts.killFailed),
    sequenceOrWaitRunning: keySet(opts.sequenceOrWaitRunning),
    workInFlight: keySet(opts.workInFlight),
    rowReadScripts: new Map(Object.entries(opts.rowRead ?? {}).map(([name, v]) => [byName(name).persona.key, toRowReadScript(v)])),
    rowReads: [],
    readOrder: [],
    notUp,
    upAsks,
    upOutcomes,
    releaseLaunches: (ok = true) => {
      const held = heldLaunches.splice(0)
      for (const settle of held) settle(ok)
      return held.length
    },
    retryTimerArms: [],
    retryArmed: keySet(opts.retryArmed ?? config.personas.map((p) => p.name)),
    restartDelayS: opts.restartDelayS ?? FAST_RESTART_DELAY_S,
    archiveWrites: [],
    receive: async (event, names, ack, envelope, provenance) => { await h.ready(); return routing.receive(
      event,
      ack ?? (() => { h.order.push('ack') }),
      h.keys(names ?? handles.map((x) => x.persona.name)),
      envelopeFlagOf(envelope),
      provenance,
    ) },
    receiveKeys: async (event, keys, envelope) => { await h.ready(); return routing.receive(event, () => { h.order.push('ack') }, keys, envelopeFlagOf(envelope)) },
    receiveReaction: async (event, name, ack, envelope) => {
      await h.ready()
      return routing.receiveReaction(event, ack ?? (() => { h.order.push('ack') }), byName(name).persona.key, envelopeFlagOf(envelope))
    },
    receiveBotToolReaction: async (name, input) => {
      await h.ready()
      return routing.receiveBotToolReaction(byName(name).persona.key, input)
    },
    get preparation() { return preparation },
    runBotAsks: [],
    received: [],
    identities: new Map(),
    queueFaults,
    setMode: (mode) => {
      h.config = configIn(mode)
    },
    channelDelivery: null,
    channelDeliveryWrites: [],
    heardChannels: (key) => routing.heardChannels(key),
    forget: (key) => {
      try { ownPostJoins?.forget(key) } finally {
        try { h.resolvers?.post.forget(key); h.resolvers?.memory.forget(key) } finally { routing.forget(key) }
      }
    },
    keys: (names) => names.map((n) => byName(n).persona.key),
    registerFor: (name, reg) => {
      const session = registerFor(name, reg)
      extraNotifications.push(session.notifications)
      return session
    },
    allPosts: () => handles.flatMap((x) =>
      posts(x.stub).map((c) => ({ key: x.persona.key, channel: c.channel, text: c.text })),
    ),
    postsTo: (channel) => h.allPosts().filter((c) => c.channel === channel),
    notifier,
    hold,
    holdClock,
    notices: [],
    noticeText: (name, body) => formatPersonaNotice(byName(name).persona, body),
    reply,
    replyResults: [],
    captured: () => ({
      replyResults: h.replyResults,
      logs: h.logs,
      calls: Object.fromEntries(handles.map((x) => [x.persona.name, x.stub.calls])),
      notifications: [...handles.map((x) => x.notifications), ...extraNotifications],
      posts: h.allPosts(),
      notices: h.notices,
      episodeNotices: h.episodeNotices,
      outageNotices: h.outageNotices,
      holdEvents: [h.resolvers?.postEvents ?? [], h.resolvers?.memoryEvents ?? []],
    }),
  }

  const notify: PersonaNotifier['notify'] = opts.notify ?? ((key, text, options) => notifier.notify(key, text, options))
  const resolver = (key: string) => createNameResolver(byKey(key)!.stub.web as unknown as NameResolverWebClient)
  // As server.ts: the lookup goes through the persona's client, and a persona
  // with no client (not validated yet, dry run) gets the user ID.
  const resolveUserName: DeliveryPreparationDeps['resolveUserName'] = async (key, userId) => {
    const client = webClientFor(key)
    return client ? createNameResolver(client as unknown as NameResolverWebClient).resolveUserName(userId) : userId
  }
  // The one lost-message row read, only with `rowRead`:
  // recorded at its start, then the script's `during`, then its answer.
  const readRowLiveness: PersonaRoutingDeps['readRowLiveness'] = opts.rowRead === undefined
    ? undefined
    : async (key) => {
      h.rowReads.push(key)
      h.readOrder.push(`read:${key}`)
      const script = h.rowReadScripts.get(key) ?? { answer: UNSCRIPTED_ROW_READING }
      if (script.during) await script.during(h, key)
      if (script.answer === ROW_READ_REJECTS) throw rowReadRejection()
      return script.answer
    }
  // The stored-choice store, loaded once as main loads it,
  // its lines in `h.logs` and each write recorded before it is made.
  {
    const stateDir = opts.channelDelivery?.stateDir ?? mkdtempSync(join(baseDir, 'routing-authority-'))
    const raw = { ...config, personas: config.personas.map(personaInputOf) }
    const state = readSharedState(stateDir) ?? initialSharedState(stateDir, raw)
    h.channelDelivery = createChannelDeliveryStore(opts.channelDelivery?.authority ?? createSharedChannelAuthority(sharedChannelPath(stateDir), state, {
      write(path, bytes) { h.channelDeliveryWrites.push(path); durableWriteFileSync(path, bytes) },
    }))
    h.channelDelivery.authority.subscribe(next => { h.config = next })
  }

  if (opts.threadMemory !== undefined) h.threads = makeThreadMemoryHarness(baseDir, {
    authority: h.channelDelivery!.authority,
    fs: opts.threadMemory.fs,
    // Query at use time: unresolvedHolds includes a decided hold whose store
    // is still in flight, not just the accepted items visible in the queue.
    heldStamps: key => queue.unresolvedHolds(key).filter(hold => hold.memoryDependent).map(hold => ({ channel: hold.channel, stamp: hold.stamp })),
  })
  h.threads?.clock.settleOn(queueIo)
  const threadReady = h.threads?.start()
  if (h.threads) {
    const ownPostSources = {
      config: () => h.config,
      persona: getPersona,
      choices: () => h.channelDelivery ?? undefined,
      membership: (key: string, channel: string, mode: ChannelMode) => opts.membership?.read(key, channel, mode),
    }
    ownPostJoins = createOwnPostJoins({
      memory: h.threads.memory,
      lookupSlackKey: (key, slackKey) => queue.lookupSlackKey(key, slackKey),
      choice: ownPostChoice(ownPostSources),
      eligibility: ownPostEligibility(ownPostSources),
      now: Date.now,
      operationId: () => crypto.randomUUID(),
      isDryRun: () => false,
    })
    const unsubscribe = h.channelDelivery!.authority.subscribeThreadView(() => {
      for (const persona of h.config?.personas ?? []) ownPostJoins?.onSharedStatePublished(persona.key)
    })
    const unsubscribeHolds = opts.threadMemory?.resolvers === true ? composeResolvers(h.threads, ownPostJoins) : undefined
    for (const method of ['close', 'crash'] as const) {
      const closeMemory = h.threads[method]
      h.threads[method] = async () => {
        h.resolvers?.memory.stop(); h.resolvers?.post.stop(); unsubscribeHolds?.()
        ownPostJoins?.stop(); unsubscribe(); await closeMemory()
      }
    }
  }

  /**
   * As main() builds them: one Memory Hold resolver and one Post Hold
   * resolver over the same queue, memory and owner, releasing through
   * routing (read at call time), parked holds handed to k8, and one owner
   * subscription that only checks each event's key. Returns that unsubscribe.
   */
  function composeResolvers(threads: ThreadMemoryHarness, owner: OwnPostJoins): () => void {
    const clock = createFakeClock()
    clock.settleOn(queueIo); clock.settleOn(threads.io.durable)
    const resolvers: RoutingHoldResolvers = {
      clock, postEvents: [], memoryEvents: [], releases: [],
      memory: undefined as unknown as MemoryHoldResolver, post: undefined as unknown as PostHoldResolver,
    }
    const release = (from: 'post' | 'memory') => (key: string, item: QueueItem, mode: MemoryHoldMode) => {
      resolvers.releases.push({ owner: from, key, seq: item.accepted.seq, mode })
      return routing.releaseHeld(key, item, mode)
    }
    resolvers.memory = createMemoryHoldResolver({
      queue, memory: threads.memory, release: release('memory'), now: threads.clock.now, clock,
      onEvent: event => { resolvers.memoryEvents.push(event) },
    })
    resolvers.post = createPostHoldResolver({
      queue, owner, release: release('post'), onParked: key => resolveMemoryHolds(key),
      clock, decisionNow: threads.clock.now,
      onEvent: event => { resolvers.postEvents.push(event) },
    })
    h.resolvers = resolvers
    return owner.subscribe(event => resolvers.post.check(event.key))
  }
  /** server.ts's resolveMemoryHolds: an applied persona's live resolution. */
  function resolveMemoryHolds(key: string): Promise<unknown> {
    return getPersona(key) ? h.resolvers?.memory.resolve(key, 'live') ?? Promise.resolve() : Promise.resolve()
  }

  // Routing's receipt reading: the resolvers' hold clock, as main() binds HOLD_CLOCK, else the case's own.
  const receiptNow = h.resolvers ? h.resolvers.clock.now : opts.threadMemory?.monotonicNow
  const preparation = createDeliveryPreparation({ queue, clock: opts.preparationClock, clientFor: webClientFor, resolveUserName: opts.resolveUserName ?? resolveUserName })
  const routing = createPersonaRouting({
    reactionsInForce: key => reactionsInForceOf(key, supportedPersonaFor(h.config, key)),
    membership: opts.membership,
    threadMemory: opts.threadMemory === undefined ? undefined : (key, channel, root) => {
      h.threadMemoryReads.push([key, channel, root])
      ownPostJoins?.settleDeferred(key, channel)
      return h.threads!.memory.view(key, channel, root)
    },
    // As server.ts: the one owner's in-memory posts through the production mapping; none before it exists.
    pendingOwnPosts: opts.threadMemory === undefined ? undefined : (key, channel) => {
      h.pendingOwnPostReads.push([key, channel])
      return pendingOwnPostViews(ownPostJoins?.pendingOwnPosts(key, channel) ?? [])
    },
    threadStampUndecided: opts.threadMemory === undefined ? undefined :
      (key, channel) => h.channelDelivery?.authority.channelStamp(key, channel)?.kind === 'undecided',
    joins: opts.threadMemory === undefined || opts.threadMemory.joins === false ? undefined : {
      stamp: (key, channel) => h.channelDelivery?.authority.channelStamp(key, channel),
      hasSavedJoin: (key, channel, root, stamp) => h.threads!.memory.hasSavedJoin(key, channel, root, stamp),
      clock: key => h.threads!.memory.clock(key),
      addJoin: (key, fact) => h.threads!.memory.addJoin(key, fact),
      saveJoins: (key, facts) => {
        h.order.push(`save-join:${key}`)
        const hold = joinSaveHolds.get(key)
        const saved = hold ? hold.then(() => h.threads!.memory.saveJoins(key, facts)) : h.threads!.memory.saveJoins(key, facts)
        joinSaves.push(saved)
        return saved
      },
    },
    // Post Hold registration, each opt-in: production binds the hold clock's `now` and the resolver's `held`.
    monotonicNow: receiptNow === undefined ? undefined : () => {
      h.order.push('monotonic')
      return receiptNow()
    },
    postHolds: !registers ? undefined : { held: (key, hold, retention) => {
      h.heldPostHolds.push({ key, hold: structuredClone(hold), storeTurn: storeTurns.has(key) })
      h.order.push(`held:${key}`)
      if (opts.threadMemory?.postHolds === 'throw') throw new Error('recording postHolds: held throws')
      // The resolver takes the decision's retention; the recorder tracks nothing and releases it.
      if (h.resolvers) h.resolvers.post.held(key, hold, retention)
      else retention()
    } },
    // As server.ts binds it: the same owner that answers pendingOwnPosts.
    retainOwnPostOutcomes: opts.threadMemory === undefined ? undefined : (key, operationIds) => ownPostJoins?.retainOutcomes(key, operationIds) ?? (() => {}),
    onHoldStored: opts.threadMemory === undefined ? undefined : key => {
      h.holdStored.push(key)
      h.order.push(`hold-stored:${key}`)
      // As server.ts: both hold owners, each isolated, then the case's own hook.
      if (h.resolvers) {
        try { void resolveMemoryHolds(key).catch(() => {}) } catch { /* independent hold owners */ }
        try { h.resolvers.post.check(key) } catch { /* independent hold owners */ }
      }
      return opts.threadMemory?.onHoldStored?.(key)
    },
    onReceived: (key, item, mode) => {
      h.received.push({ key, seq: item.accepted.seq })
      return opts.onReceived?.(key, item, mode)
    },
    onOwnMessage: opts.onOwnMessage,
    queue: opts.wrapAccept === undefined && opts.wrapLookupReactionKey === undefined ? queue : {
      lookupSlackKey: queue.lookupSlackKey,
      lookupReactionKey: opts.wrapLookupReactionKey?.(queue.lookupReactionKey) ?? queue.lookupReactionKey,
      accept: opts.wrapAccept?.(queue.accept) ?? queue.accept,
      acceptDecided: queue.acceptDecided,
    },
    prepare: (() => {
      const prepare = opts.wrapPrepare?.(preparation.prepare) ?? preparation.prepare
      return opts.threadMemory === undefined ? prepare : (key: string, item: QueueItem) => {
        h.preparationCalls.push({ key, seq: item.accepted.seq })
        return prepare(key, item)
      }
    })(),
    ...(opts.isRunBotIdentity === undefined ? {} : {
      isRunBotIdentity: (id: string) => {
        h.runBotAsks.push(id)
        return opts.isRunBotIdentity!(id)
      },
    }),
    getPersonaConfig: () => {
      h.order.push('config')
      return h.config
    },
    // As main binds it: the one store, read at call time.
    getChannelDelivery: () => h.channelDelivery,
    getBotIdentity: (key) => {
      h.order.push(`identity:${key}`)
      return h.identities.has(key) ? h.identities.get(key) : byKey(key)?.stub.identity
    },
    archive: (key, event) => {
      h.order.push(`archive:${key}`)
      if (opts.archiveDb) h.archiveWrites.push(archiveSlackMessage(opts.archiveDb, event as SlackMessageEvent, resolver(key)))
    },
    log,
    now: opts.dedupeClock,
    isPersonaUp: opts.isPersonaUp ?? upCheck,
    // As main() binds them, each asked with the persona key at call time.
    isLatched: (key) => h.latch.isLatched(key),
    isTmuxUnresponsive: (key) => h.tmuxUnresponsive.holds(key),
    isRetryArmed: (key) => h.retryArmed.has(key),
    // As main binds it: a launch call, or the dialog

    isLaunchRunning: opts.isLaunchRunning ?? ((key) => h.isLaunchInFlight(key)),
    // As main binds it (state 3): the one hold's
    // isHeld, read at call time.
    isHeldOnInvalidFlags: (key) => h.invalidFlagsHold.isHeld(key) === true,
    // As main composes it (state 4): P's
    // kill-failure episode is open (a case's own arrangement, `h.killFailed`;
    // production binds the kill-failure alerts' episode) or P waits on an
    // old-life hold whose old key's kill failed (the session manager's
    // `waitsOnKillFailedHold`, as main() binds it), read at call time.
    isKillFailed: (key) => h.killFailed.has(key) || waitsOnKillFailedHold(key),
    // As main binds it: the session
    // manager's `isSequenceOrOldLifeWaitRunning` (P's live-row sequence, or an
    // old-life wait step for a hold P waits on), read at call time, or a
    // case's own arrangement, `h.sequenceOrWaitRunning`.
    isSequenceOrWaitRunning: (key) => h.sequenceOrWaitRunning.has(key) || isSequenceOrOldLifeWaitRunning(key),
    // As main() composes "in flight for P": "blocks a retry" (the session
    // manager's `personaRetryBlockCause`: a launch call, a running live-row
    // sequence or an old-life wait step P waits on; the harness's own restart
    // launches; the non-launch work a case marks), or a

    isWorkInFlight: (key) =>
      h.isLaunchInFlight(key) ||
      personaRetryBlockCause(key) !== undefined ||
      h.workInFlight.has(key) ||
      false,
    readRowLiveness,
    ...(opts.armRetryTimer === true
      ? {
        armRetryTimerIfMissing: (key: string) => {
          h.retryTimerArms.push(key)
          h.retryArmed.add(key)
        },
      }
      : {}),
  })

  for (const key of keySet(opts.notUp)) notUp.add(key)
  // Held under the version a passing re-check reads, once `h` exists (the set logs to it).
  for (const key of keySet(opts.heldOnInvalidFlags)) invalidFlagsHold.set(key, CODEX_BOTS_VERSION)
  initRestart(restartDeps)
  return h
}

/**
 * Reset the registry, restart (timers cancelled), backoff, ack-tracker,
 * Reactions In Force and outage state the harness drives, and the session
 * manager's old-life hold set and wait bindings a `kill-failed` arrangement
 * installed: afterwards no outage flag is raised, no outage state is
 * installed, no hold is held and no Reactions In Force is recorded.
 */
export function resetRoutingState(): void {
  _resetRestartState()
  _resetRegistry()
  _resetBackoffState()
  _resetAckTracker()
  _resetReactionsInForce()
  _resetOutageState()
  _resetOldLifeHolds()
  _resetOldLifeWaitBindings()
}

/** Poll `cond` every 5 ms for at most `ms` (the fast restart timer fires within this). */
export async function waitFor(cond: () => boolean, ms = 100): Promise<void> {
  for (let waited = 0; !cond() && waited < ms; waited += 5) await new Promise((r) => setTimeout(r, 5))
}
