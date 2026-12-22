import { requireClaudePersona } from './test-helpers/persona-config.ts'
import { handleInterject } from '../src/interject.ts'
import { _assignFixture, fixtureThreadHybridSince, activationRecord, applicationState, membershipPage, deliveryAttempt, holdsLifetime, expectCurrent, expectSuperseded } from './test-helpers/shared-channels.ts'
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { confirmReload, previewReload } from './test-helpers/reload-confirmation.ts'
import { THREAD_ROOTS, threadPath, threadFsControls, readThreads } from './test-helpers/thread-memory.ts'
import { THREAD_MEMORY_RETRY_MIN_MS, RETYPE_BACKOFF_MS } from '../src/delivery-constants.ts'
import { buildThreadMemoryNotSavedNotice } from '../src/thread-memory-reports.ts'
import * as nodeFs from 'node:fs'
import { buildOperatorAssignment } from '../src/reload-request.ts'
import { reviewOutcomeLine } from '../src/reload-review.ts'
import { parseSharedChannelState, sharedAppliedConfig } from '../src/shared-channels.ts'
import { REPLY_TOOL_ALLOW_RULE } from '../src/agent-director-template.ts'
import { createHash } from 'node:crypto'
import { injectedInput, queuePath, readQueue, slackInput, sentRecord, deliveredRecord, reactionFields, seedQueue, acceptedRecord } from './test-helpers/delivery-queue.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { createReplyReminders, REPLY_TOOL_PREALLOWED_LABEL, type ReplyReminders } from '../src/reply-reminder.ts'
import { cannedReadPaneResult } from './test-helpers/ad-results.ts'
import { IDLE_PANE } from './test-helpers/working-row-panes.ts'
import { botSystemPromptPath } from '../src/bot-system-prompt.ts'
import { resolveServerStateDir, type ChannelMode, type DeliveryMode, type PersonaConfigInput, type PersonaInput, DEFAULT_ACK_REACTION, DEFAULT_QUEUED_ACK_REACTION, type PersonaReaction, MCP_SERVER_NAME, type AgentDelivery } from '../src/config.ts'
import { readPersonaOwnRow, ensureOldLifeWait, LIVE_ROW_START_NOT_INSTALLED, noteOldLifeRowRead, OLD_LIFE_ROW_READ_NO_ROW, oldLifeHoldEndRetryLine, personaConfigDirLabelValue, readPersonaRowState, retiredKeyReadingOf, RETRY_ROW_READ_SITE, REUSE_RECORDED_SINCE_RECORDED_AGAIN, reuseRecordedInFlightLine, SPAWN_ACTION_FRESH_RETIRED, spawnForPersona, setSubmissionInputServices, SPAWN_ACTION_RETRYING } from '../src/session-manager.ts'
import { createAdInputHoldIo, createAdInputHoldStore } from '../src/ad-input-holds.ts'
import { buildTagParts } from '../src/tag-wrapper.ts'
import { useImmediateTypingLifecycle } from './test-helpers/legacy-typing.ts'
useImmediateTypingLifecycle()

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { type DecideParams, type SpawnParams } from 'agent-director'

import { INVALID_FLAGS_HOLD_ALERT_TEXT } from '../src/invalid-flags-hold.ts'
import {
  KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN,
  KILL_FAILURE_ROUTE_NOT_CONFIGURED,
  KILL_FAILURE_VERSION_ORDINARY,
  PERSONA_KILL_FAILED_LABEL,
  PERSONA_TEARDOWN_NOTICE_LABEL,
  selectKillFailureAlertRoute,
} from '../src/kill-failure-alert.ts'
import { KILL_RETRY_SPACING_MS, KILL_RETRY_TRIES } from '../src/kill-retry.ts'
import {
  LIVE_ROW_LAUNCH_REASON_RETIRED_KEY,
  LIVE_ROW_LAUNCH_REUSE,
  LIVE_ROW_OUTCOME_LAUNCHED,
  LIVE_ROW_OUTCOME_STOPPED,
  LIVE_ROW_START_STARTED,
  LIVE_ROW_STOP_TEARDOWN,
  liveRowSequenceLaunchLine,
  type LiveRowSequenceOutcome,
} from '../src/live-row-sequence.ts'
import { OLD_LIFE_WAIT_END_HOLD_ENDED, OLD_LIFE_WAIT_END_KILL_FAILED, OLD_LIFE_WAIT_END_REFUSED, OLD_LIFE_WAIT_SITE } from '../src/old-life-wait.ts'
import { encodePermissionActionId } from '../src/permission-action-id.ts'
import { handlePermissionClick } from '../src/permission-click-handler.ts'
import { _resetPollerState, getLivePermission, stopPermissionPoller } from '../src/permission-poller.ts'
import { isCredentialsBroken, type PersonaBringUpOutcome } from '../src/persona-bringup-controller.ts'
import { destinationClearedCause, destinationFailedCause, type DestinationFailedAt } from '../src/persona-destination-hold.ts'
import {
  formatPersonaDiagnostic,
  MESSAGE_DELIVERED,
  PERSONA_CONFIG_DIR_UNRESOLVABLE,
  PERSONA_CREDENTIALS_CHANGE_FAILED,
  PERSONA_CREDENTIALS_INVALID,
  PERSONA_CREDENTIALS_MISSING,
  PERSONA_CREDENTIALS_REFUSED,
  PERSONA_CREDENTIALS_UNREADABLE,
  PERSONA_DESTINATION_FAILED,
  PERSONA_DIRECTORY_MISSING,
  PERSONA_DM_DROPPED,
  PERSONA_OPEN_CHANNEL,
  PERSONA_SLACK_UNREACHABLE,
  PERSONA_AGENT_REFUSED,
  personaAgentRefusedLogLine,
  UNCLAIMED_CHANNEL,
} from '../src/persona-diagnostics.ts'
import { configDirLabelValue, personaInstanceId, personaPromptFilePath, renderPersonaRef } from '../src/persona-identity.ts'
import { TAG_DESCRIPTION } from '../src/tag-description.ts'
import { DM_DESTINATION_SETTINGS as LIFECYCLE_DM_DESTINATION_SETTINGS } from '../src/persona-lifecycle.ts'
import { formatPersonaNotice, PERSONA_TEARDOWN_NOTICE_DURING_WAIT } from '../src/persona-notifier.ts'
import {
  channelDeliveryDeclarativeRefusal,
  channelDeliveryUnreadableRefusal,
  personaNotAppliedRefusal,
  type SessionEntry,
} from '../src/registry.ts'
import { buildReactionDroppedLine, REACTION_DROPPED } from '../src/reaction-intake-diagnostics.ts'
import { renderNoopLogLine } from '../src/reload-apply.ts'
import { errnoSuffix } from '../src/persona-credentials.ts'
import { DESTRUCTIVE_SETTINGS, MODE_SWITCH_SETTING, type DestructiveSetting, type InPlaceSetting, nextLaunchClause } from '../src/reload-plan.ts'
import { reactionsInForceOf, type ReactionsInForce } from '../src/persona-reactions.ts'
import {
  RELOAD_APPLIED,
  RELOAD_NOOP,
  RELOAD_RECORD_WRITE_FAILED,
  RELOAD_RETIRED_KEYS_RESTORE_FAILED,
  RELOAD_RETIRED_KEYS_RESTORED,
  reloadPostApplyFailedLine,
  reloadRetiredKeysPutBackClause,
  reloadRetiredKeysPutBackFailedClause,
  reloadSharedAuthorityApplyFailedLine,
  readAppliedPersonaConfig,
  type ReloadApplyFailure,
} from '../src/reload.ts'
import { LAUNCH_RESUMED_UNREPORTED, type LaunchSessionResult } from '../src/restart.ts'
import {
  OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1,
  OLD_LIFE_HOLD_END_READ_ENDED,
  OLD_LIFE_HOLD_LOG_PREFIX,
  oldLifeHoldBeganLine,
  oldLifeHoldEndedLine,
  parseRetiredKeys,
  RETIRED_KEY_CAUSE_ABSENT_AT_START,
  RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY,
  RETIRED_KEY_CAUSE_REMOVED,
  RETIRED_KEYS_LOG_PREFIX,
  HANDOFF_REMOVALS_HELD,
  retiredKeysCannotRestoreLine,
  serializeRetiredKeys,
  RETIRED_KEYS_WRITE_FAILED,
  type OldLifeHold,
  type RetiredKeyCause,
  type RetiredKeyRecord,
} from '../src/retired-keys.ts'
import {
  cannedErr,
  cannedFindMissing,
  cannedGetResultPlural,
  cannedGetResult,
  cannedKillResult,
  cannedOk,
  cannedPermissionRequest,
  errInvalidFlags,
  errTmuxKillFailed,
  errTmuxSessionConflict,
  errTmuxUnresponsive,
  stubCallCount,
  type FindMissingHold,
  type StubClientOptions
} from './test-helpers/agent-director-stub.ts'
import { declarationOf, writeChannelDeliveryRecord } from './test-helpers/channel-delivery.ts'
import { REUSE_SPAWN_CONFLICT_CASE_ROWS } from './test-helpers/conflict-cases.ts'
import {
  APP_TOKEN_PREFIX,
  assertNoLeak,
  BOT_TOKEN_PREFIX,
  fakeToken,
  LEAK_SENTINEL,
  REDACTED_SENTINEL_TAIL,
  sentinelInMessage,
  withoutName,
  writtenFile,
} from './test-helpers/credentials.ts'
import { oldLifeGateLine, waitEndLine, waitEndLinePrefix } from './test-helpers/old-life.ts'
import { makePersonaClients, makeTrailCapture, startManualPoller, updates } from './test-helpers/permission-relay-harness.ts'
import { killFailureLoggedLine } from './test-helpers/recovery-harness.ts'
import {
  makeReloadHarness,
  NO_RUN_ACTIVITY,
  SLACK_AUTH_REJECTED,
  SLACK_UNREACHABLE,
  type AgentDirectorCall,
  type LifecycleTimelineEntry,
  type PreparedPersonaState,
  type ReloadHarness,
  type ReloadLifecycleRecord,
  type ReloadRun,
  type ReloadRunOptions,
  type WriteFailure,
} from './test-helpers/reload-harness.ts'
import { builtAround } from './test-helpers/line-parts.ts'
import { HANDOFF_NOT_APPLIED_PREFIX, HANDOFF_OUTCOME_LOG_FILE_NAME, handoffNotAppliedLine } from '../src/handoff-outcome.ts'
import { handoffBindingFor, handoffLines, readHandoffBindings, readRetiredKeysRecord, retiredKeysRecordOf, RFC3339_UTC, writeRetiredKeysRecord } from './test-helpers/retired-keys.ts'
import {
  makeChannelMessage,
  makeAppMention,
  makeDeferredConnect,
  makeDeferredWebApiCall,
  makeDm,
  makePrivateChannelMessage,
  makeReaction,
  mentionText,
  broadcastText,
  stubOpenedDmId,
  type DeferredWebApiCall,
  type SettledWebApiOutcome,
  type SlackEvent,
  type StubSlackOptions,
  type StubWebCall,
  type WebApiOutcome,
} from './test-helpers/slack-stub.ts'

let h: ReloadHarness

beforeEach(() => {
  h = makeReloadHarness()
})

afterEach(async () => {
  await h.cleanup()
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** `{ personas }` in file form. */
function configOf(...personas: PersonaInput[]): { personas: PersonaInput[] } {
  return { personas }
}

describe.each(['strict', 'open'] as const)('%s Thread Memory retries at confirmed apply', mode => {
  const channel = 'C0THREAD1'
  const options = { channels: [{ id: channel, delivery: 'thread_hybrid' as const }], permission_prompts: 'dm' as const, dm: { enabled: true, contact: 'U0OPERATOR' } }
  const reportPosts = (run: ReloadRun, key: string, title: string) => run.stub(key).calls.postMessage.filter(p => 'text' in p && String(p.text).includes(`*${title}*`))
  async function mention(run: ReloadRun, key: string, ts: string) {
    await run.deliver(key, makeChannelMessage({ channel, ts, thread_ts: THREAD_ROOTS.third,
      text: `${mentionText(run.stub(key).identity.botUserId)} memory retry fixture` }))
    await run.clock.flush()
  }
  async function checkedRuns(body: () => Promise<void>) {
    try { await body() } finally {
      // Check every run even if setup, an assertion, stop or another leak
      // check failed. The outer afterEach removes files only after this.
      const failures: unknown[] = []
      for (const run of h.runs) {
        try { assertNoLeak(run.captured()) } catch (error) { failures.push(error) }
        try { await run.stop() } catch (error) { failures.push(error) }
        try { assertNoLeak(run.captured()) } catch (error) { failures.push(error) }
      }
      if (failures.length) throw new AggregateError(failures, 'Thread Memory apply run cleanup checks failed')
    }
  }

  test.each(['remove', 'rename'] as const)('%s cancels the old append retry without recreating its journal or disturbing its sibling', async action => checkedRuns(async () => {
    const io = threadFsControls(h.stateDir)
    const { run, personas: [alpha, bravo] } = await running([['alpha', options], ['bravo', options]],
      { sessions: true, top: { channel_mode: mode }, threadMemory: { fs: io.fs } })
    io.fail('writeSync', 'alpha'); io.fail('writeSync', 'bravo')
    await mention(run, 'alpha', '1700000500.000001'); await mention(run, 'bravo', '1700000500.000002')
    expect(reportPosts(run, 'alpha', 'Thread Memory not saved')).toHaveLength(1)
    expect(reportPosts(run, 'bravo', 'Thread Memory not saved')).toHaveLength(1)
    const renamed = h.persona('charlie', options)
    if (action === 'rename') h.materialize(renamed)
    const untouched = watchUntouched(run, 'alpha')
    const callsFrom = run.composition!.calls.length
    const instanceFrom = run.composition!.instanceCallsOf('alpha').length
    await previewConfig(run, action === 'remove' ? [alpha!] : [alpha!, renamed], { channel_mode: mode })
    untouched()
    const cp = run.checkpoint()
    h.confirm(); await run.ticks.tick()
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: 'bravo', via: 'apply' },
      ...(action === 'remove' ? [] : [
        { op: 'bring-up', key: 'charlie', via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
        { op: 'launch', key: 'charlie', via: 'apply' },
      ] satisfies ReloadLifecycleRecord[]),
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: 'bravo', phase: 'start' },
      { op: 'teardown', key: 'bravo', phase: 'settled' },
      ...(action === 'remove' ? [] : [
        { op: 'bring-up', key: 'charlie', phase: 'start' },
        { op: 'bring-up', key: 'charlie', phase: 'settled' },
      ] satisfies LifecycleTimelineEntry[]),
    ])
    // Apply must leave alpha alone. Its later background recovery is a
    // separate, permitted report, so check isolation before moving time.
    untouched()
    expect(run.composition!.calls.slice(callsFrom).filter(([, key]) => key === 'alpha')).toEqual([])
    expect(instanceCallsSince(run, 'alpha', instanceFrom)).toEqual([])
    expect(run.appliedKeys()).toEqual(action === 'remove' ? ['alpha'] : ['alpha', 'charlie'])
    expect(existsSync(threadPath(h.stateDir, 'bravo'))).toBe(false)
    expect(run.controller.sharedChannels()!.threadMemoryCreated('bravo')).toBe(false)
    const oldCalls = io.calls.filter(c => c.path === threadPath(h.stateDir, 'bravo')).length
    const oldReports = reportPosts(run, 'bravo', 'Thread Memory not saved').length
    io.heal(); await run.clock.advance(THREAD_MEMORY_RETRY_MIN_MS)
    expect(io.calls.filter(c => c.path === threadPath(h.stateDir, 'bravo'))).toHaveLength(oldCalls)
    expect(existsSync(threadPath(h.stateDir, 'bravo'))).toBe(false)
    expect(run.controller.sharedChannels()!.threadMemoryCreated('bravo')).toBe(false)
    expect(reportPosts(run, 'bravo', 'Thread Memory not saved')).toHaveLength(oldReports)
    expect(reportPosts(run, 'bravo', 'Thread Memory recovered')).toEqual([])
    expect(readThreads(h.stateDir, 'alpha').filter(r => r.kind === 'join')).toHaveLength(1)
    expect(reportPosts(run, 'alpha', 'Thread Memory recovered')).toHaveLength(1)
    expect(run.threadMemoryRetryEvents.filter(e => e.type === 'retry-cancelled' && 'key' in e && e.key === 'alpha')).toEqual([])
    await run.clock.advance(4 * THREAD_MEMORY_RETRY_MIN_MS)
    expect(existsSync(threadPath(h.stateDir, 'bravo'))).toBe(false)
    assertNoLeak(run.captured())
  }))

  test.each(['submitted', 'open'] as const)('destructive modify fences the still-applied key across a read deadline in its %s teardown window', async window => checkedRuns(async () => {
    await useConfigDirs()
    const { run: first, personas: [alpha, bravo] } = await running([['alpha', options], ['bravo', options]],
      { ...REAL_LAUNCH, sessions: true, top: { channel_mode: mode }, threadMemory: {} })
    await mention(first, 'alpha', '1700000501.000001'); await first.stop()
    assertNoLeak(first.captured())
    const io = threadFsControls(h.stateDir); io.fail('readFileSync', 'alpha')
    const reached = Promise.withResolvers<void>(), stop = Promise.withResolvers<void>()
    let stops = 0
    const run = await h.startDetecting({ ...REAL_LAUNCH, threadMemory: { fs: io.fs, stopSequence: key => {
      if (key !== 'alpha') return Promise.resolve()
      if (window === 'submitted' || ++stops !== 2) return Promise.resolve()
      reached.resolve(); return stop.promise
    } } })
    for (const key of ['alpha', 'bravo']) {
      run.registerSession(key); run.stub(key).script.inventory.push(membershipPage([channel]))
    }
    await run.membershipClock.runNext(); await run.ticks.tick()
    const reply = makeChannelMessage({ channel, thread_ts: THREAD_ROOTS.primary, ts: '1700000501.000002', text: 'held reply body' })
    await run.deliver('alpha', reply); await run.clock.flush()
    expect(run.queue.unresolvedHolds('alpha')).toHaveLength(1)
    expect(run.threadMemoryRetryEvents).toContainEqual({ type: 'read-retry-started', key: 'alpha' })
    const changed = { ...alpha!, working_directory: join(h.root, 'memory-replacement-work') }
    h.makeWorkingDirectory(changed)
    const untouched = watchUntouched(run, 'bravo')
    const callsFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const instanceFrom = run.composition!.instanceCallsOf('alpha').length
    const activityFrom = run.socketActivity('alpha').length
    const label = h.credentialsLabel('alpha'), id = personaInstanceId('alpha')
    expect(h.rowOf('alpha')).toMatchObject({ state: 'waiting', cwd: alpha!.working_directory })
    await previewConfig(run, [changed, bravo!], { channel_mode: mode })
    untouched()
    const cp = run.checkpoint()
    const previousTurn = window === 'submitted' ? run.inPersonaTurn('alpha', async () => { reached.resolve(); await stop.promise }) : Promise.resolve()
    const bringUp = run.lifecycle.hold('bring-up', 'alpha')
    let applying: Promise<void> | undefined
    try {
      h.confirm(); applying = run.ticks.tick()
      await reached.promise
      await run.clock.flush()
      expect(run.appliedKeys()).toContain('alpha')
      expect(run.threadMemoryWindow('alpha')).toBe(window)
      const attempts = io.calls.length
      io.heal()
      run.observeThreadMemoryEvent(run.threadMemoryEvents.find(e => e.type === 'read-failed' && e.key === 'alpha')!)
      run.threadMemoryRetries!.appendFailed('alpha')
      expect(await run.memoryHolds!.resolve('alpha', 'live')).toBe('cancelled')
      await run.clock.advance(4 * THREAD_MEMORY_RETRY_MIN_MS)
      expect(io.calls).toHaveLength(attempts)
      expect(run.queue.unresolvedHolds('alpha')).toHaveLength(1)
      expect(run.memoryHoldEvents).toEqual([])
      expect(reportPosts(run, 'alpha', 'Joins lost')).toEqual([])
      expect(run.logs.filter(l => l.includes('thread-memory-joins-lost'))).toEqual([])
      untouched()
      stop.resolve(); await previousTurn
      await bringUp.entered
      // The old life is ended but its row still exists while step 5 waits.
      expect(h.rowOf('alpha')).toMatchObject({ state: 'ended', cwd: alpha!.working_directory })
      expect(instanceCallsSince(run, 'alpha', instanceFrom)).toEqual(['kill ok'])
      expect(run.socketActivity('alpha').slice(activityFrom)).toEqual([`discarded ${label}`, `disconnected ${label}`])
      untouched()
    } finally { stop.resolve(); bringUp.release(); await previousTurn; await applying }
    await run.clock.flush()
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: 'alpha', via: 'apply' },
      { op: 'bring-up', key: 'alpha', via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: 'alpha', via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED },
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: 'alpha', phase: 'start' },
      { op: 'teardown', key: 'alpha', phase: 'settled' },
      { op: 'bring-up', key: 'alpha', phase: 'start' },
      { op: 'bring-up', key: 'alpha', phase: 'settled' },
    ])
    expect(instanceCallsSince(run, 'alpha', instanceFrom)).toEqual(['kill ok', 'reuse-spawn ok'])
    expect(lastSpawnOf(run, 'alpha')).toMatchObject({ id, reuse: true, cwd: changed.working_directory, claudeConfigDir: ownConfigDir('alpha') })
    expect(h.rowOf('alpha')).toMatchObject({ state: 'waiting', cwd: changed.working_directory })
    expect(run.socketActivity('alpha').slice(activityFrom)).toEqual([
      `discarded ${label}`, `disconnected ${label}`, `built ${label}`, `started ${label}`, `connected ${label}`,
    ])
    untouched()
    expect(run.composition!.calls.slice(callsFrom).filter(([, key]) => key === 'bravo')).toEqual([])
    expect(adCallsSince(run, adFrom).filter(call => call.id !== id)).toEqual([])
    expect(run.threadMemoryWindow('alpha')).toBe('none')
    expect(run.queue.unresolvedHolds('alpha')).toEqual([])
    expect(run.memoryHoldEvents).toEqual([
      { type: 'withdrawn', key: 'alpha', holds: [expect.objectContaining({ thread_ts: THREAD_ROOTS.primary, ts: reply.ts })] },
      { type: 'resolution-saved', key: 'alpha' },
    ])
    expect(reportPosts(run, 'alpha', 'Joins lost')).toHaveLength(1)
    expect(run.logs.filter(l => l.includes('thread-memory-joins-lost'))).toHaveLength(1)
    await run.memoryHolds!.resolve('alpha', 'live'); await run.clock.advance(THREAD_MEMORY_RETRY_MIN_MS)
    expect(reportPosts(run, 'alpha', 'Joins lost')).toHaveLength(1)
    expect(run.logs.filter(l => l.includes('thread-memory-joins-lost'))).toHaveLength(1)
    expect(run.threadMemoryRetryEvents.filter(e => e.type === 'read-retry-started')).toHaveLength(1)
    expect(reportPosts(run, 'bravo', 'Joins lost')).toEqual([])
    assertNoLeak(run.captured())
  }))
})

describe('Thread Memory at confirmed apply', () => {
  const channel = 'C0THREAD1', root = '1700000000.000001'
  const pathFor = (key: string) => join(h.stateDir, 'threads', `${key}.jsonl`)
  async function expectCreatedAfterIo(run: ReloadRun, key: string): Promise<void> {
    // Publication creates stores behind their durable disk steps. Drain only
    // existing work, without advancing time or starting a load/flush/retry.
    await run.clock.flush()
    expect(run.controller.sharedChannels()!.threadMemoryCreated(key)).toBe(true)
  }
  async function seeded(opts: ReloadRunOptions = {}) {
    const started = await running([
      ['alpha', { channels: [{ id: channel, delivery: 'thread_hybrid' }], permission_prompts: channel }],
      ['bravo', { channels: [{ id: channel, delivery: 'thread_hybrid' }], permission_prompts: channel }],
    ], { ...opts, threadMemory: opts.threadMemory ?? {} })
    const { run } = started
    const authority = run.controller.sharedChannels()!
    for (const key of ['alpha', 'bravo']) {
      const stamp = authority.channelStamp(key, channel)!
      if (stamp.kind !== 'decided' || !stamp.threadHybridSince) throw new Error('expected a decided thread stamp')
      expect(await run.threadMemory!.saveJoins(key, [{ channel, root,
        stamp: { incarnation: stamp.incarnation, threadHybridSince: stamp.threadHybridSince }, source: 'mention', at: run.threadMemory!.clock(key) }])).toEqual({ kind: 'saved' })
      expect(run.threadMemory!.view(key, channel, root)).toBe('joined')
      expect(authority.threadMemoryCreated(key)).toBe(true)
      const accepted = await run.queue.accept(key, slackInput({ channel, text: `accepted before apply: ${key}` }))
      expect(accepted.status).toBe('accepted')
    }
    await run.prepareQueued()
    return started
  }

  test.each((['off', 'mentions', 'all'] as const).flatMap(delivery =>
    (['addition', 'destructive modify'] as const).map(action => ({ delivery, action })),
  ))('$action with $delivery and no prior store skips journal reads and creates on the first hybrid apply after storage heals', async ({ delivery, action }) => {
    const destructive = action === 'destructive modify'
    if (destructive) await useConfigDirs()
    const reads: string[] = []
    let failRead = false
    const threadFs = { ...nodeFs, readFileSync: ((...args: Parameters<typeof nodeFs.readFileSync>) => {
      if (String(args[0]) === pathFor('bravo')) {
        reads.push(String(args[0]))
        if (failRead) throw Object.assign(new Error('fixture journal read refused'), { code: 'EACCES' })
      }
      return Reflect.apply(nodeFs.readFileSync, nodeFs, args)
    }) as typeof nodeFs.readFileSync }
    const bravoOptions = { channels: [{ id: channel, delivery }], permission_prompts: channel }
    const { run, personas: [alpha, oldBravo] } = await running([
      ['alpha', { channels: [{ id: channel, delivery: 'thread_hybrid' }], permission_prompts: channel }],
      ...(destructive ? [['bravo', bravoOptions] as PersonaSpec] : []),
    ], { ...(destructive ? REAL_LAUNCH : {}), threadMemory: { fs: threadFs } })
    const authority = run.controller.sharedChannels()!
    const stamp = authority.channelStamp('alpha', channel)!
    if (stamp.kind !== 'decided' || !stamp.threadHybridSince) throw new Error('expected a decided thread stamp')
    expect(await run.threadMemory!.saveJoins('alpha', [{ channel, root,
      stamp: { incarnation: stamp.incarnation, threadHybridSince: stamp.threadHybridSince }, source: 'mention', at: run.threadMemory!.clock('alpha') }])).toEqual({ kind: 'saved' })
    expect((await run.queue.accept('alpha', slackInput({ channel, text: 'accepted neighbor before apply' }))).status).toBe('accepted')
    await run.prepareQueued()
    const neighborJournal = readFileSync(pathFor('alpha'))
    const neighborQueue = readFileSync(queuePath(h.stateDir, 'alpha'))
    const untouched = watchUntouched(run, 'alpha')
    const callsFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const bravo = destructive
      ? { ...oldBravo!, working_directory: join(h.root, 'replacement-work') }
      : h.persona('bravo', bravoOptions)
    if (destructive) h.makeWorkingDirectory(bravo)
    else h.materialize(bravo)
    const noStore = () => {
      expect(existsSync(pathFor('bravo'))).toBe(false)
      expect(authority.threadMemoryCreated('bravo')).toBe(false)
      expect(run.threadMemoryEvents.filter(event => event.key === 'bravo')).toEqual([])
      expect(reads).toEqual([])
    }
    noStore()
    failRead = true
    const cp = run.checkpoint()
    const instanceFrom = run.composition!.instanceCallsOf('bravo').length
    const activityFrom = run.socketActivity('bravo').length
    const label = h.credentialsLabel('bravo')
    await previewConfig(run, [alpha!, bravo])
    noStore()
    expectNoPostNoLeak(run)
    const gate = run.lifecycle.hold('bring-up', 'bravo')
    h.confirm()
    const applying = run.ticks.tick()
    try {
      await gate.entered
      noStore()
      if (destructive) {
        expect(h.rowOf('bravo')).toMatchObject({ state: 'ended', cwd: oldBravo!.working_directory })
        expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual(['kill ok'])
        expect(run.socketActivity('bravo').slice(activityFrom)).toEqual([`discarded ${label}`, `disconnected ${label}`])
        expect(await run.relaunch('bravo')).toBe('skipped')
        expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual(['kill ok'])
      }
    } finally { gate.release(); await applying }
    expect(run.since(cp).lifecycle).toEqual([
      ...(destructive ? [{ op: 'teardown', key: 'bravo', via: 'apply' } as const] : []),
      { op: 'bring-up', key: 'bravo', via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      ...(destructive ? [{ op: 'launch', key: 'bravo', via: 'restart', restart: 'skipped' } as const] : []),
      { op: 'launch', key: 'bravo', via: 'apply', ...(destructive ? { action: SPAWN_ACTION_FRESH_RETIRED } : {}) },
    ])
    expect(run.lifecycle.timeline).toEqual([
      ...(destructive ? [
        { op: 'teardown', key: 'bravo', phase: 'start' },
        { op: 'teardown', key: 'bravo', phase: 'settled' },
      ] satisfies LifecycleTimelineEntry[] : []),
      { op: 'bring-up', key: 'bravo', phase: 'start' },
      { op: 'bring-up', key: 'bravo', phase: 'settled' },
    ])
    expect(run.socketActivity('bravo').slice(activityFrom)).toEqual([
      ...(destructive ? [`discarded ${label}`, `disconnected ${label}`] : []),
      `built ${label}`, `started ${label}`, `connected ${label}`,
    ])
    expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual(destructive ? ['kill ok', 'reuse-spawn ok'] : [])
    if (destructive) {
      expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: personaInstanceId('bravo'), reuse: true, cwd: bravo.working_directory, claudeConfigDir: ownConfigDir('bravo') })
      expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: bravo.working_directory })
    }
    expect(run.appliedKeys()).toEqual(['alpha', 'bravo'])
    expect(run.isUp('bravo')).toBe(true)
    noStore()
    await expectNothingPendingAfter(run)
    noStore()
    expectNoPostNoLeak(run)

    // Heal before the first hybrid choice. Only the real apply publication
    // drives creation: no direct loadKey/flush can rescue a poisoned store.
    failRead = false
    const hybrid = { ...bravo, channels: [{ id: channel, delivery: 'thread_hybrid' as const }] }
    const hybridCp = run.checkpoint()
    const hybridCallsFrom = run.composition!.agentDirectorCalls.length
    const bravoSlack = slackSideOf(run, 'bravo')
    await previewConfig(run, [alpha!, hybrid])
    noStore()
    expectNoPostNoLeak(run)
    h.confirm()
    await run.ticks.tick()
    await expectCreatedAfterIo(run, 'bravo')
    expect(run.since(hybridCp).lifecycle).toEqual([
      // The identity reset retired the previous channel assignment.
      { op: 'update-in-place', key: 'bravo', via: 'apply', settings: [destructive ? 'channels' : 'delivery'] },
    ])
    expect(run.lifecycle.timeline.slice(-2)).toEqual([
      { op: 'update-in-place', key: 'bravo', phase: 'start' },
      { op: 'update-in-place', key: 'bravo', phase: 'settled' },
    ])
    expect(authority.threadView().threadHybridChannels('bravo')).toEqual([channel])
    expect(authority.channelStamp('bravo', channel)).toMatchObject({ kind: 'decided', threadHybridSince: expect.any(String) })
    expect(existsSync(pathFor('bravo'))).toBe(true)
    expect(run.threadMemory!.store('bravo')).toMatchObject({ readable: true, created: true })
    expect(run.threadMemory!.view('bravo', channel, root)).toBe('not-joined')
    expect(run.threadMemoryEvents.filter(event => event.key === 'bravo')).toEqual([{ type: 'created', key: 'bravo', path: pathFor('bravo') }])
    expect(reads).toEqual([])
    expect(slackSideOf(run, 'bravo')).toEqual(bravoSlack)
    expect(adCallsSince(run, hybridCallsFrom)).toEqual([])
    await expectNothingPendingAfter(run)
    untouched()
    expect(run.composition!.calls.slice(callsFrom).filter(([, key]) => key === 'alpha')).toEqual([])
    expect(adCallsSince(run, adFrom).filter(call => call.id !== personaInstanceId('bravo'))).toEqual([])
    expect(readFileSync(pathFor('alpha'))).toEqual(neighborJournal)
    expect(readFileSync(queuePath(h.stateDir, 'alpha'))).toEqual(neighborQueue)
    expect(run.queue.openCount('alpha')).toBe(1)
    expect(run.threadMemory!.view('alpha', channel, root)).toBe('joined')
    expect(run.lifecycle.startPasses).toHaveLength(1)
    expect(h.runs).toHaveLength(1)
    const captures = () => ({ files: h.serverSideFiles(h.paths.config, alpha!.credentials_file, bravo.credentials_file),
      agentDirectorCalls: run.composition!.agentDirectorCalls, makeTemplateCalls: run.composition!.agentDirector.makeTemplateCalls })
    for (const capturedRun of h.runs) expectNoPostNoLeak(capturedRun, captures())
    await run.stop()
    for (const capturedRun of h.runs) expectNoPostNoLeak(capturedRun, captures())
  })

  test('the durable-I/O marker assertion rejects when creation is withheld', async () => {
    const { run, personas: [bravo] } = await running([
      ['bravo', { channels: [{ id: channel, delivery: 'off' }], permission_prompts: channel }],
    ], { threadMemory: {} })
    const authority = run.controller.sharedChannels()!
    expect(authority.threadMemoryCreated('bravo')).toBe(false)
    const marker = spyOn(authority, 'setThreadMemoryCreated').mockReturnValue({ kind: 'failed' })
    try {
      await previewConfig(run, [{ ...bravo!, channels: [{ id: channel, delivery: 'thread_hybrid' }] }])
      expectNoPostNoLeak(run)
      h.confirm()
      await run.ticks.tick()
      const now = run.clock.now()
      // Only the helper's strict toBe(true) on the marker, with or without bun's colour codes.
      const sgr = '(?:\\u001b\\[[0-9;]*m)*'
      await expectRejectionToThrow(expectCreatedAfterIo(run, 'bravo'), new RegExp(`toBe${sgr}\\(${sgr}expected${sgr}\\)${sgr}\\n\\nExpected: ${sgr}true${sgr}\\nReceived: ${sgr}false${sgr}\\n$`))
      expect(marker).toHaveBeenCalledWith('bravo')
      expect(authority.threadMemoryCreated('bravo')).toBe(false)
      expect(run.threadMemoryEvents.some(event => event.type === 'creation-failed' && event.key === 'bravo')).toBe(true)
      // The failed marker save is reported once, to bravo's prompt channel.
      const key = h.key('bravo')
      const notice = buildThreadMemoryNotSavedNotice(renderPersonaRef('bravo', key), [channel], pathFor(key), 'marker',
        new Error('Thread Memory created marker was not saved'))
      expect(run.slackPosts().map(postOf)).toEqual([{ channel, text: formatPersonaNotice({ name: 'bravo', key }, notice) }])
      expect(run.stub('bravo').calls.postMessage).toHaveLength(1)
      expect(run.clock.now()).toBe(now)
      assertNoLeak(run.captured())
    } finally { marker.mockRestore() }
  })

  test.each(['remove', 'rename'] as const)('%s unlinks only the old key after teardown, clears its marker afterward and preserves accepted queues', async action => {
    let run!: ReloadRun
    const unlinkObservations: unknown[] = []
    const started = await seeded({ threadMemory: { fs: { ...nodeFs, unlinkSync(path) {
      if (String(path) === pathFor('bravo')) unlinkObservations.push({
        settled: run.lifecycle.timeline.some(e => e.op === 'teardown' && e.key === 'bravo' && e.phase === 'settled'),
        marker: run.controller.sharedChannels()!.threadMemoryCreated('bravo'),
      })
      nodeFs.unlinkSync(path)
    } } } })
    run = started.run
    const [alpha, bravo] = started.personas
    const before = ['alpha', 'bravo'].map(key => readFileSync(queuePath(h.stateDir, key)))
    const siblingBytes = readFileSync(pathFor('alpha'))
    const renamed = h.persona('charlie', { channels: bravo!.channels, permission_prompts: channel })
    if (action === 'rename') h.materialize(renamed)
    const untouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()
    const callsFrom = run.composition!.calls.length
    await previewConfig(run, action === 'remove' ? [alpha!] : [alpha!, renamed])
    expectNoPostNoLeak(run)
    const gate = run.lifecycle.hold('teardown', 'bravo')
    h.confirm()
    const applying = run.ticks.tick()
    try {
      await gate.entered
      expect(existsSync(pathFor('bravo'))).toBe(true)
      expect(run.controller.sharedChannels()!.threadMemoryCreated('bravo')).toBe(true)
      expect(unlinkObservations).toEqual([])
    } finally { gate.release(); await applying }
    // Publication creates the renamed persona's store in the background, behind its header's disk wait.
    await run.clock.flush()
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: 'bravo', via: 'apply' },
      ...(action === 'remove' ? [] : [
        { op: 'bring-up', key: 'charlie', via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
        { op: 'launch', key: 'charlie', via: 'apply' },
      ] satisfies ReloadLifecycleRecord[]),
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: 'bravo', phase: 'start' },
      { op: 'teardown', key: 'bravo', phase: 'settled' },
      ...(action === 'remove' ? [] : [
        { op: 'bring-up', key: 'charlie', phase: 'start' },
        { op: 'bring-up', key: 'charlie', phase: 'settled' },
      ] satisfies LifecycleTimelineEntry[]),
    ])
    untouched()
    expect(run.composition!.calls.slice(callsFrom).filter(([, key]) => key === 'alpha')).toEqual([])
    expect(unlinkObservations).toEqual([{ settled: true, marker: true }])
    expect(existsSync(pathFor('bravo'))).toBe(false)
    expect(run.controller.sharedChannels()!.threadMemoryCreated('bravo')).toBe(false)
    expect(readFileSync(pathFor('alpha'))).toEqual(siblingBytes)
    expect(run.threadMemory!.view('alpha', channel, root)).toBe('joined')
    expect(['alpha', 'bravo'].map(key => readFileSync(queuePath(h.stateDir, key)))).toEqual(before)
    for (const key of ['alpha', 'bravo']) {
      expect(run.queue.openCount(key)).toBe(1)
      expect(run.queue.items(key)[0]!.fixed!.parts.join('')).toContain(`accepted before apply: ${key}`)
    }
    if (action === 'rename') {
      expect(existsSync(pathFor('charlie'))).toBe(true)
      expect(run.controller.sharedChannels()!.threadMemoryCreated('charlie')).toBe(true)
      expect(run.threadMemory!.view('charlie', channel, root)).toBe('not-joined')
    }
    expectNoPostNoLeak(run)
  })

  test('a destructive modify keeps its store identity, forgets the old incarnation and leaves accepted work deliverable', async () => {
    await useConfigDirs()
    const { run, personas: [alpha, bravo] } = await seeded(REAL_LAUNCH)
    const authority = run.controller.sharedChannels()!
    const oldStamp = authority.channelStamp('bravo', channel)
    const storeId = run.threadMemory!.store('bravo')!.storeId
    const sibling = readFileSync(pathFor('alpha'))
    const queues = ['alpha', 'bravo'].map(key => readFileSync(queuePath(h.stateDir, key)))
    const changed = { ...bravo!, working_directory: join(h.root, 'replacement-work') }
    h.makeWorkingDirectory(changed)
    const untouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()
    const callsFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const instanceFrom = run.composition!.instanceCallsOf('bravo').length
    const activityFrom = run.socketActivity('bravo').length
    const label = h.credentialsLabel('bravo')
    const bravoId = personaInstanceId('bravo')
    expect(h.rowOf('bravo')?.state).toBe('waiting')
    await previewConfig(run, [alpha!, changed])
    expectNoPostNoLeak(run)
    const gate = run.lifecycle.hold('bring-up', 'bravo')
    h.confirm()
    const applying = run.ticks.tick()
    try {
      await gate.entered
      expect(h.rowOf('bravo')).toMatchObject({ state: 'ended', cwd: bravo!.working_directory })
      expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual(['kill ok'])
      expect(run.socketActivity('bravo').slice(activityFrom)).toEqual([`discarded ${label}`, `disconnected ${label}`])
      expect(await run.relaunch('bravo')).toBe('skipped')
      expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual(['kill ok'])
    } finally { gate.release(); await applying }
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: 'bravo', via: 'apply' },
      { op: 'bring-up', key: 'bravo', via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: 'bravo', via: 'restart', restart: 'skipped' },
      { op: 'launch', key: 'bravo', via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED },
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: 'bravo', phase: 'start' },
      { op: 'teardown', key: 'bravo', phase: 'settled' },
      { op: 'bring-up', key: 'bravo', phase: 'start' },
      { op: 'bring-up', key: 'bravo', phase: 'settled' },
    ])
    expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual(['kill ok', 'reuse-spawn ok'])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: bravoId, reuse: true, cwd: changed.working_directory, claudeConfigDir: ownConfigDir('bravo') })
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: changed.working_directory })
    expect(run.socketActivity('bravo').slice(activityFrom)).toEqual([
      `discarded ${label}`, `disconnected ${label}`, `built ${label}`, `started ${label}`, `connected ${label}`,
    ])
    untouched()
    expect(run.composition!.calls.slice(callsFrom).filter(([, key]) => key === 'alpha')).toEqual([])
    expect(adCallsSince(run, adFrom).filter(call => call.id !== bravoId)).toEqual([])
    expect(authority.channelStamp('bravo', channel)).not.toEqual(oldStamp)
    expect(existsSync(pathFor('bravo'))).toBe(true)
    expect(authority.threadMemoryCreated('bravo')).toBe(true)
    expect(run.threadMemory!.store('bravo')!.storeId).toBe(storeId)
    expect(run.threadMemory!.view('bravo', channel, root)).toBe('not-joined')
    expect(run.threadMemory!.view('alpha', channel, root)).toBe('joined')
    expect(readFileSync(pathFor('alpha'))).toEqual(sibling)
    expect(['alpha', 'bravo'].map(key => readFileSync(queuePath(h.stateDir, key)))).toEqual(queues)
    const item = run.queue.items('bravo')[0]!
    // The production executor sends the unchanged pre-reset item and observes
    // a transcript receipt through the established fake-AD delivery driver.
    expect(item.fixed!.parts.join('')).toContain('accepted before apply: bravo')
    const delivery = await makeEngineHarness({ queue: run.queue, stateDir: h.stateDir, keys: ['bravo'] })
    try {
      await delivery.tick('bravo')
      await delivery.until(() => run.queue.openCount('bravo') === 0)
      expect(delivery.textCalls('bravo').map(call => call.params.text)).toEqual(item.fixed!.parts)
      expect(run.queue.items('bravo')[0]!.delivered).toBe(true)
      expect(delivery.errors).toEqual([])
      expect(delivery.restarts).toEqual([])
      expect(readFileSync(queuePath(h.stateDir, 'alpha'))).toEqual(queues[0]!)
      expect(run.queue.openCount('alpha')).toBe(1)
      assertNoLeak({ calls: delivery.calls, events: delivery.events, errors: delivery.errors })
    } finally { await delivery.cleanup() }
    expectNoPostNoLeak(run)
  })

  test('a failed unlink preserves the marker, does not fail apply and is retried on the next start', async () => {
    let failures = 0
    const { run, personas: [alpha] } = await seeded({ threadMemory: { fs: { ...nodeFs, unlinkSync(path) {
      if (String(path) === pathFor('bravo')) { failures++; throw Object.assign(new Error('unlink failed'), { code: 'EACCES' }) }
      nodeFs.unlinkSync(path)
    } } } })
    const bytes = readFileSync(pathFor('bravo'))
    const queues = ['alpha', 'bravo'].map(key => readFileSync(queuePath(h.stateDir, key)))
    const untouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()
    const callsFrom = run.composition!.calls.length
    await previewConfig(run, [alpha!])
    expectNoPostNoLeak(run)
    h.confirm()
    await run.ticks.tick()
    expect(run.since(cp).lifecycle).toEqual([{ op: 'teardown', key: 'bravo', via: 'apply' }])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: 'bravo', phase: 'start' },
      { op: 'teardown', key: 'bravo', phase: 'settled' },
    ])
    untouched()
    expect(run.composition!.calls.slice(callsFrom).filter(([, key]) => key === 'alpha')).toEqual([])
    expect(run.appliedKeys()).toEqual(['alpha'])
    expect(failures).toBe(1)
    expect(readFileSync(pathFor('bravo'))).toEqual(bytes)
    expect(run.controller.sharedChannels()!.threadMemoryCreated('bravo')).toBe(true)
    expect(['alpha', 'bravo'].map(key => readFileSync(queuePath(h.stateDir, key)))).toEqual(queues)
    expectNoPostNoLeak(run)
    await run.stop()
    const reopened = await h.start({ threadMemory: {} })
    expect(reopened.outcome.kind).toBe('applied')
    expect(existsSync(pathFor('bravo'))).toBe(false)
    expect(reopened.controller.sharedChannels()!.threadMemoryCreated('bravo')).toBe(false)
    expect(reopened.threadMemory!.view('alpha', channel, root)).toBe('joined')
    expect(reopened.queue.items('bravo')[0]!.fixed!.parts.join('')).toContain('accepted before apply: bravo')
    expectNoPostNoLeak(run)
    expectNoPostNoLeak(reopened)
  })

  test('dry-run activation and removing apply leave existing Thread Memory bytes and marker intact', async () => {
    const { run, personas: [alpha] } = await seeded()
    expectNoPostNoLeak(run)
    await run.stop()
    expectNoPostNoLeak(run)
    const before = ['alpha', 'bravo'].map(key => readFileSync(pathFor(key)))
    const writes: string[] = []
    const dry = await h.startDetecting({ dryRun: true, threadMemory: { fs: { ...nodeFs,
      openSync: ((path: nodeFs.PathLike, flags: nodeFs.OpenMode, mode?: nodeFs.Mode) => {
        if (flags !== 'r') writes.push(String(path))
        return nodeFs.openSync(path, flags, mode)
      }) as typeof nodeFs.openSync,
      unlinkSync(path) { writes.push(String(path)); nodeFs.unlinkSync(path) },
    } } })
    const cp = dry.checkpoint()
    const callsFrom = dry.composition!.calls.length
    await previewConfig(dry, [alpha!])
    expectNoPostNoLeak(dry)
    h.confirm()
    await dry.ticks.tick()
    expect(dry.since(cp).lifecycle).toEqual([{ op: 'teardown', key: 'bravo', via: 'apply' }])
    expect(dry.lifecycle.timeline).toEqual([
      { op: 'teardown', key: 'bravo', phase: 'start' },
      { op: 'teardown', key: 'bravo', phase: 'settled' },
    ])
    expect(dry.slack.builds).toEqual([])
    expect(dry.socketActivity('alpha')).toEqual([])
    expect(Object.values(dry.slackCalls()).flat()).toEqual([])
    expect(dry.composition!.calls.slice(callsFrom).filter(([, key]) => key === 'alpha')).toEqual([])
    expect(dry.appliedKeys()).toEqual(['alpha'])
    expect(writes).toEqual([])
    expect(['alpha', 'bravo'].map(key => readFileSync(pathFor(key)))).toEqual(before)
    expect(dry.controller.sharedChannels()!.threadMemoryCreated('bravo')).toBe(true)
    expectNoPostNoLeak(dry)
  })
})

/** Top-level (server-wide) settings in file form. */
type TopLevel = Partial<Omit<PersonaConfigInput, 'personas'>>

/** `top`'s settings and `personas`, in file form. */
function configWith(top: TopLevel, personas: PersonaInput[]): PersonaConfigInput {
  return { ...top, personas }
}

/** The keys of `names`, in order. */
function keysOf(...names: string[]): string[] {
  return names.map((n) => h.key(n))
}

/** A persona of `running`: its name, alone or with its overrides over `h.persona(name)`. */
type PersonaSpec = string | [name: string, overrides: Partial<PersonaInput>]

/**
 * `running`'s options: the run's, plus `sessions` to register an MCP session
 * for every persona once it has started, and `top` for the top-level
 * settings the record and configuration file carry.
 */
interface RunningOptions extends ReloadRunOptions {
  sessions?: boolean
  top?: TopLevel
}

/** The real composition, with an MCP session registered for every persona (the routing cases). */
const REAL_WITH_SESSIONS: RunningOptions = { realLifecycle: true, sessions: true }

/**
 * A running server over `specs`: each persona's files are created, then
 * `prepare` may break some, then the record and the configuration file are
 * written byte-equal, detection is started and its first check run (nothing
 * pending), and, with `opts.sessions`, each persona gets a registered MCP
 * session.
 */
async function running(
  specs: PersonaSpec[],
  opts: RunningOptions = {},
  prepare: (personas: PersonaInput[]) => void = () => undefined,
): Promise<{ run: ReloadRun; personas: PersonaInput[] }> {
  const { sessions, top = {}, ...runOpts } = opts
  const personas = specs.map((spec) => (typeof spec === 'string' ? h.persona(spec) : h.persona(...spec)))
  h.materialize(...personas)
  prepare(personas)
  h.writeRecord(configWith(top, personas))
  h.writeConfig(configWith(top, personas))
  const run = await h.startDetecting(runOpts)
  await run.ticks.tick()
  expect(h.pendingExists()).toBe(false)
  if (sessions) {
    for (const persona of personas) {
      run.registerSession(persona.name)
      run.stub(persona.name).script.inventory.push(membershipPage(persona.channels!.map(c => c.id)))
    }
    await run.membershipClock.runNext()
  }
  return { run, personas }
}

/**
 * Write `personas` (with the top-level settings `top`) as the configuration
 * file, check it (the pending file is written), confirm it and start the
 * tick that applies it; `applying` is that tick, not awaited.
 */
async function confirmConfig(run: ReloadRun, personas: PersonaInput[], top: TopLevel = {}): Promise<{ applying: Promise<void> }> {
  return confirmReload(h, run, configWith(top, personas))
}

/** `confirmConfig`, its apply awaited. */
async function applyConfig(run: ReloadRun, personas: PersonaInput[], top: TopLevel = {}): Promise<void> {
  await (await confirmConfig(run, personas, top)).applying
}

/**
 * Write `personas` (with `top`) as the configuration file and check it: the
 * pending file is written, nothing is applied, and the pending file and log
 * are leak-checked while the file exists. Returns the pending preview's
 * lines; `h.confirm()` and a tick then apply it.
 */
async function previewConfig(run: ReloadRun, personas: PersonaInput[], top: TopLevel = {}): Promise<string[]> {
  return previewReload(h, run, configWith(top, personas))
}

/** Every closing check: nothing posted to Slack and no token in anything captured. */
function expectNoPostNoLeak(run: ReloadRun, extra?: Record<string, unknown>): void {
  expect(run.slackPosts()).toEqual([])
  assertNoLeak(run.captured(extra))
}

/** After an apply: the next ticks find nothing pending and do nothing at all. */
async function expectNothingPendingAfter(run: ReloadRun): Promise<void> {
  expect(h.pendingExists()).toBe(false)
  expect(h.applyExists()).toBe(false)
  expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(h.readConfig()!.toString()))
  const cp = run.checkpoint()
  const before = applicationState(h.readRecord()!)
  await run.ticks.tick()
  const first = run.since(cp)
  expect(first.writes.length).toBeLessThanOrEqual(1)
  expect(first.writes).toEqual(first.writes.length ? [h.lastAppliedWrite()] : [])
  const metadataOnly = { ...first }; metadataOnly.writes = []
  expect(metadataOnly).toEqual(NO_RUN_ACTIVITY)
  expect(applicationState(h.readRecord()!)).toEqual(before)
  const settled = run.checkpoint()
  await run.ticks.ticks(3)
  expect(run.since(settled)).toEqual(NO_RUN_ACTIVITY)
}

/** Yield event-loop turns (no timer) until `cond` holds; fails if it never does. */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 1_000 && !cond(); i++) await new Promise((done) => setImmediate(done))
  expect(cond()).toBe(true)
}

/** A persona's Slack side as a snapshot: sockets built, closed and started, `auth.test` and other Web API calls, and client builds. */
function slackSideOf(run: ReloadRun, name: string) {
  const stub = run.stub(name)
  return {
    sockets: stub.sockets.length,
    disconnects: stub.sockets.map((s) => s.disconnectCalls),
    starts: stub.sockets.map((s) => s.startCalls),
    authTests: stub.calls.authTest.length,
    webCalls: stub.callLog.length,
    builds: run.slack.buildsOf(h.key(name)).length,
  }
}

/**
 * Watch a persona the change leaves alone: the returned check asserts it got
 * no lifecycle record from here on and that its Slack side is as it is now.
 */
function watchUntouched(run: ReloadRun, name: string): () => void {
  const cp = run.checkpoint()
  const before = slackSideOf(run, name)
  return () => {
    expect(run.since(cp).lifecycle.filter((r) => r.key === h.key(name))).toEqual([])
    expect(slackSideOf(run, name)).toEqual(before)
  }
}

/** The index in `timeline` of the first entry matching. */
function indexOf(timeline: readonly LifecycleTimelineEntry[], match: Partial<LifecycleTimelineEntry>): number {
  return timeline.findIndex((e) => Object.entries(match).every(([k, v]) => e[k as keyof LifecycleTimelineEntry] === v))
}

// ---------------------------------------------------------------------------
// Additions (at apply)
// ---------------------------------------------------------------------------

describe('refused declarations retain ordinary apply identity rules', () => {
  test.each((['supported', 'refused'] as const).flatMap(old =>
    (['remove', 'working_directory', 'credentials_file', 'rename'] as const).map(edit => ({ old, edit }))))(
    '$old old identity: $edit tears down and retires it; a refused new half gets no service', async ({ old, edit }) => {
      const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], { realLifecycle: true }, personas => {
        // Deliberately malformed raw input; it is parsed before any service sees it.
        if (old === 'refused') delete (personas[1] as Partial<PersonaInput>).agent_delivery
      })
      const key = h.key('bravo'), peerUntouched = watchUntouched(run, 'alpha')
      h.seedRow(bravo!, { state: 'waiting' })
      run.registerSession('bravo') // retained registration from an earlier server life
      const priorSession = run.session('bravo')!
      let next = { ...bravo! }
      if (edit === 'working_directory') next = movedDirectory(bravo!)
      if (edit === 'credentials_file') next = movedCredentials(bravo!)
      if (edit === 'rename') next = { ...withIndependentDestination(bravo!), name: 'delta' }
      delete (next as Partial<PersonaInput>).agent_delivery
      const cp = run.checkpoint(), reads = run.tickCredentialsReads.length
      await applyConfig(run, edit === 'remove' ? [alpha!] : [alpha!, next])
      expect(run.since(cp).lifecycle).toEqual([{ op: 'teardown', key, via: 'apply' }])
      expect(run.retiredKeys.isRecorded(key)).toBe(true)
      expect(readRetiredKeysRecord(h.stateDir)!.get(key)?.cause).toBe(
        edit === 'remove' || edit === 'rename' ? RETIRED_KEY_CAUSE_REMOVED : RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY)
      expect(run.composition!.agentDirector.killCalls.map(call => call.instance_id)).toEqual([personaInstanceId(key)])
      expect(priorSession.connected).toBe(false)
      expect(run.session('bravo')).toBeUndefined()
      expect(run.since(cp).slackBuilds).toBe(0)
      expect(run.since(cp).slackCalls).toEqual([])
      expect(run.tickCredentialsReads.slice(reads)).not.toContain(next.credentials_file)
      const applied = run.controller.applied()!.config.personas
      expect(applied.map(p => [p.key, p.agentStatus])).toEqual(edit === 'remove' ? [['alpha', 'supported']] : [['alpha', 'supported'], [h.key(next.name), 'refused']])
      expect(JSON.stringify(JSON.parse(h.readRecord()!.toString()).source)).not.toMatch(/agentStatus|refusal/)
      peerUntouched()
      expectNoPostNoLeak(run)
    },
  )

  test('a refused addition is recorded without service, and an unchanged refused identity keeps its incarnation and choices', async () => {
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], { realLifecycle: true }, personas => {
      delete (personas[1] as Partial<PersonaInput>).agent_delivery
    })
    const authority = run.controller.sharedChannels()!, key = h.key('bravo')
    const before = { incarnation: authority.incarnation(key), choice: authority.choice(key, bravo!.channels![0]!.id) }
    expect(before.incarnation).toBeDefined()
    expect(before.choice).toBe('all')
    const addition = h.persona('delta'); h.materialize(addition)
    delete (addition as Partial<PersonaInput>).agent_delivery
    const untouched = watchUntouched(run, 'alpha'), cp = run.checkpoint(), reads = run.tickCredentialsReads.length
    await applyConfig(run, [alpha!, bravo!, addition])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.since(cp).slackBuilds).toBe(0)
    expect(run.since(cp).slackCalls).toEqual([])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect(run.controller.applied()!.config.personas.map(p => p.agentStatus)).toEqual(['supported', 'refused', 'refused'])
    expect({ incarnation: authority.incarnation(key), choice: authority.choice(key, bravo!.channels![0]!.id) }).toEqual(before)
    expect(run.retiredKeys.isRecorded(h.key('delta'))).toBe(false)
    expect(run.tickCredentialsReads.slice(reads).every(path => path === alpha!.credentials_file)).toBe(true)
    expect(run.controller.protectedCredentialsFiles()).toEqual(expect.arrayContaining([bravo!.credentials_file, addition.credentials_file]))
    untouched()
    expectNoPostNoLeak(run)
  })
})

describe('a confirmed addition brings the persona up (at apply step 5)', () => {
  test('a persona whose working directory and credentials file are created while the server runs comes up from its file, never the token environment, and nothing happens to the running persona', async () => {
    const { run, personas } = await running(['alpha'], { realLifecycle: true })
    const [alpha] = personas
    const alphaKey = h.key('alpha')
    const charlieKey = h.key('charlie')
    const env = h.poisonTokenEnvironment()
    const envBefore = { ...process.env }
    const readsBefore = env.reads.length
    const alphaBefore = slackSideOf(run, 'alpha')

    // The brand-new files, created after the start.
    const charlie = h.persona('charlie')
    h.materialize(charlie)
    const cp = run.checkpoint()
    await applyConfig(run, [alpha!, charlie])

    // Exactly one bring-up, for charlie, which came up and launched.
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'bring-up', key: charlieKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: charlieKey, via: 'apply' },
    ])
    expect(run.bringUps.state(charlieKey)?.outcome).toBe('up')
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie'))
    // The tokens the credentials helper wrote into charlie's file reached its clients; the environment's never did.
    const tokens = h.tokens('charlie')
    const builds = run.slack.buildsOf(charlieKey)
    expect(builds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
    for (const build of builds) {
      expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    }
    expect(run.slack.builds.filter((b) => b.hasToken(env.bot) || b.hasToken(env.app))).toEqual([])
    expect(env.reads.slice(readsBefore)).toEqual([])
    expect(run.bringUps.credentialsDigest(charlieKey)).toBe(h.credentialsDigestOf(charlie))
    // Nothing for alpha: no lifecycle call, no dependency call, no agent-director call, its connection untouched.
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(run.composition!.calls).toEqual([
      ['storageCheck', charlieKey],
      ['bringUps.bringUp', charlieKey],
      ['launch', charlieKey],
    ])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect(slackSideOf(run, 'alpha')).toEqual(alphaBefore)
    expect(run.since(cp).slackCalls.map((c) => c.method)).toEqual(['auth.test'])
    expect(run.stub('charlie').calls.authTest).toHaveLength(1)
    // No restart: one start pass, one run.
    expect(run.lifecycle.startPasses).toHaveLength(1)
    expect(h.runs).toHaveLength(1)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    const envAfter = { ...process.env }
    expect(envAfter).toEqual(envBefore)
    expectNoPostNoLeak(run)
  })

  // a new persona that cannot be used is logged per the startup rules and touches no running persona.
  test.each<{ label: string; credentials: PreparedPersonaState['credentials']; oversized?: boolean; slack?: boolean; cls: string }>([
    { label: 'its credentials file missing', credentials: 'missing', cls: PERSONA_CREDENTIALS_MISSING },
    { label: 'its credentials file unreadable (a directory)', credentials: 'unreadable', cls: PERSONA_CREDENTIALS_UNREADABLE },
    { label: 'its credentials file unreadable (over the 64 KiB cap)', credentials: 'missing', oversized: true, cls: PERSONA_CREDENTIALS_UNREADABLE },
    { label: 'its credentials file locally invalid', credentials: 'invalid', cls: PERSONA_CREDENTIALS_INVALID },
    { label: "its tokens refused by Slack's auth.test", credentials: 'valid', slack: true, cls: PERSONA_CREDENTIALS_REFUSED },
  ])('an added persona with $label ends broken with its startup class, launches nothing, and leaves the running personas untouched (real composition)', async ({ credentials, oversized, slack, cls }) => {
    const { run, personas } = await running(['alpha', 'bravo'], {
      realLifecycle: true,
      ...(slack ? { slack: { delta: SLACK_AUTH_REJECTED } } : {}),
    })
    const deltaKey = h.key('delta')
    const before = { alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }
    const delta = h.preparePersona('delta', { credentials })
    if (oversized) h.writeOversized(delta.credentials_file)
    const cp = run.checkpoint()

    await applyConfig(run, [...personas, delta])

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'bring-up', key: deltaKey, via: 'apply', result: expect.objectContaining({ outcome: 'broken' }) },
    ])
    expect(run.lifecycle.classes(deltaKey)).toEqual([cls])
    // Its broken line names it and its credentials path.
    const deltaLines = run.logsOf(cls)
    expect(deltaLines).toHaveLength(1)
    expect(deltaLines[0]).toContain(renderPersonaRef('delta', deltaKey))
    expect(deltaLines[0]).toContain(delta.credentials_file)
    // The running personas: no lifecycle or dependency call, their Slack side untouched.
    expect(run.composition!.calls.filter(([, key]) => key !== deltaKey)).toEqual([])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(before)
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo', 'delta'))
    // Held: the content that broke it, so it is not pending again.
    expect(run.bringUps.credentialsDigest(deltaKey)).toBe(h.credentialsDigestOf(delta))
    // Its only Slack call is the auth.test that refused it, when there was one; nothing is posted anywhere.
    expect(run.since(cp).slackCalls.map((c) => c.method)).toEqual(slack ? ['auth.test'] : [])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; state: PreparedPersonaState; slack?: boolean; cls: string }>([
    { label: 'its working directory missing', state: { workingDirectory: 'missing' }, cls: PERSONA_DIRECTORY_MISSING },
    { label: 'Slack unreachable', state: {}, slack: true, cls: PERSONA_SLACK_UNREACHABLE },
  ])('an added persona with $label ends retrying: the apply completes and logs reload-applied without waiting for the retry, and the running persona is untouched', async ({ state, slack, cls }) => {
    const { run, personas } = await running(['alpha'], slack ? { slack: { delta: SLACK_UNREACHABLE } } : {})
    const deltaKey = h.key('delta')
    const alphaBefore = slackSideOf(run, 'alpha')
    const delta = h.preparePersona('delta', state)
    const cp = run.checkpoint()

    await applyConfig(run, [...personas, delta])

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'bring-up', key: deltaKey, via: 'apply', result: expect.objectContaining({ outcome: 'retrying' }) },
    ])
    expect(run.lifecycle.classes(deltaKey)).toEqual([cls])
    // Its retry is still due on the clock: the apply did not wait for it.
    expect(run.clock.pendingCount()).toBe(1)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(slackSideOf(run, 'alpha')).toEqual(alphaBefore)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// The component's dry-run sprint demo, first leg (a confirmed addition)
// ---------------------------------------------------------------------------

describe('the dry-run sprint demo: a confirmed addition (real composition, dry run)', () => {
  /** The preview header's and the `reload-applied` line's counts for one added persona. */
  const ONE_ADDED =
    'personas: 1 added, 0 removed, 0 destructively modified, 0 modified in place, 0 with changed credentials; ' +
    'server-wide settings: 0 changed'

  test('sprint demo: in dry run, a persona added to config.json is previewed on one check, confirmed by one rename and brought up and launched on the next, without a restart or any agent-director call; the running persona is untouched and nothing is pending afterwards', async () => {
    const { run, personas } = await running(['alpha'], { realLifecycle: true, dryRun: true })
    const [alpha] = personas
    const alphaKey = h.key('alpha')
    const charlieKey = h.key('charlie')
    expect(run.bringUps.state(alphaKey)?.outcome).toBe('up')
    const charlie = h.persona('charlie')
    h.materialize(charlie)
    const cp = run.checkpoint()

    // Edit, check: the pending file previews the addition and nothing is applied.
    h.writeConfig(configOf(alpha!, charlie))
    await run.ticks.tick()
    expect(h.pendingLines()).toEqual([...[
      `A configuration change is pending; nothing has been applied. ${ONE_ADDED}.`,
      `persona ${JSON.stringify('charlie')} (key=${charlieKey}) is added: it will be brought up and launched.`,
    ], ...h.reviewLines()])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.appliedKeys()).toEqual(keysOf('alpha'))

    // Rename, check: applied.
    h.confirm()
    await run.ticks.tick()

    // Exactly one bring-up, for charlie, which came up and launched.
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'bring-up', key: charlieKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: charlieKey, via: 'apply' },
    ])
    expect(run.bringUps.state(charlieKey)?.outcome).toBe('up')
    expect(run.connections.manager.status(charlieKey)?.state).toBe('up')
    expect(run.since(cp).logs).toContain(`[slack] persona ${renderPersonaRef('charlie', charlieKey)}: up at apply — launching`)
    expect(run.composition!.calls).toEqual([
      ['storageCheck', charlieKey],
      ['bringUps.bringUp', charlieKey],
      ['launch', charlieKey],
    ])
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie'))
    expect(run.appliedConfigs.map((c) => c.personas.map((p) => p.key))).toEqual([keysOf('alpha', 'charlie')])
    // Dry run: no credentials file read at the checks or the bring-up, no Slack client, no Slack call.
    expect(run.tickCredentialsReads).toEqual([])
    expect(run.bringUps.credentialsDigest(charlieKey)).toBeUndefined()
    expect(run.slack.builds).toEqual([])
    expect(Object.values(run.slackCalls()).flat()).toEqual([])
    // No agent-director kill, delete or any other call, and no teardown.
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect(run.composition!.agentDirectorOrder).toEqual([])
    expect(run.lifecycle.of('teardown')).toEqual([])
    // No restart: one start pass, one run.
    expect(run.lifecycle.startPasses).toHaveLength(1)
    expect(h.runs).toHaveLength(1)
    // Exactly one reload-applied line, naming one addition.
    const appliedLines = run.logsOf(RELOAD_APPLIED)
    expect(appliedLines).toEqual([
      `[slack] ${RELOAD_APPLIED}: applied the confirmed configuration change without a restart (${ONE_ADDED}); ` +
        `the last-applied record ${JSON.stringify(h.paths.lastApplied)} now holds it`,
    ])
    // alpha: no lifecycle record, dependency call or state change.
    expect(run.since(cp).lifecycle.filter((r) => r.key === alphaKey)).toEqual([])
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(run.bringUps.state(alphaKey)?.outcome).toBe('up')
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Removals
// ---------------------------------------------------------------------------

describe('a confirmed removal tears the persona down (step 2)', () => {
  test('removing bravo from alpha, bravo and charlie tears down bravo only through the real composition: it kills cscb_<bravo> only and deletes nothing, closes only its connection, forgets its bring-up, leaves the applied set, and posts nothing', async () => {
    const { run, personas } = await running(['alpha', 'bravo', 'charlie'], { realLifecycle: true })
    const [alpha, , charlie] = personas
    const bravoKey = h.key('bravo')
    const bravoRef = renderPersonaRef('bravo', bravoKey)
    const before = { alpha: slackSideOf(run, 'alpha'), charlie: slackSideOf(run, 'charlie') }
    const cp = run.checkpoint()
    const callsAtCp = run.composition!.calls.length

    await applyConfig(run, [alpha!, charlie!])

    expect(run.since(cp).lifecycle).toEqual([{ op: 'teardown', key: bravoKey, via: 'apply' }])
    const composition = run.composition!

    //): both recorded at its submission and again as its turn's first two steps, before every other
    // teardown step for bravo, the wait for its launch in flight included. Its turn starts by forgetting bravo's
    // outage state, once, right before its notice window opens and nowhere after the kill,
    // and the notices its destination hold kept are dropped as the window opens.
    // Once that launch settled, the sequence is stopped once more and the retry timer with it (a launch in flight can
    // start a sequence at a replacement site), before the kill.
    const bravoTeardownCalls = composition.calls.slice(callsAtCp).filter(([, key]) => key === bravoKey)
    const turnHead: Array<[string, string]> = [

      ['stopLiveRowSequence', bravoKey],
      ['resetOutageState', bravoKey],
      ['destinationHold.cancel', bravoKey],

      ['stopLiveRowSequence', bravoKey],
    ]
    expect(bravoTeardownCalls.slice(0, turnHead.length)).toEqual(turnHead)
    const laterMembers = bravoTeardownCalls.slice(turnHead.length).map(([member]) => member)
    expect(laterMembers.filter((member) => member === 'resetOutageState')).toEqual([])
    expect(laterMembers.filter((member) => member === 'stopApprover' || member === 'stopLiveRowSequence')).toEqual(['stopLiveRowSequence'])
    const settledAt = laterMembers.indexOf('whenLaunchSettled')
    expect(laterMembers.slice(settledAt, settledAt + 3)).toEqual(['whenLaunchSettled', 'stopLiveRowSequence', 'stopRetryTimer'])
    // One kill, which succeeds at its first try, and no delete: the row is kept.
    expect(composition.agentDirectorOrder).toEqual([`kill ${personaInstanceId(bravoKey)}`])
    expect(stubCallCount(composition.agentDirector)).toBe(1)
    // Every dependency call is for bravo alone.
    expect(composition.calls.filter(([, key]) => key !== bravoKey)).toEqual([])
    expect(run.stub('bravo').socket.disconnectCalls).toBe(1)
    expect(run.connections.manager.status(bravoKey)).toBeUndefined()
    expect(run.bringUps.state(bravoKey)).toBeUndefined()
    expect({ alpha: slackSideOf(run, 'alpha'), charlie: slackSideOf(run, 'charlie') }).toEqual(before)
    // No teardown line names another persona, and no apply step failed.
    const teardownLines = run.since(cp).logs.filter((l) => l.startsWith('[slack] persona teardown of '))
    expect(teardownLines.filter((l) => !l.startsWith(`[slack] persona teardown of ${bravoRef}: `))).toEqual([])
    expect(run.logsOf('reload')).toEqual([])
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie'))
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; breakBravo: (bravo: PersonaInput) => void; outcome: PersonaBringUpOutcome }>([
    { label: 'broken by its credentials', breakBravo: (bravo) => h.deleteCredentials(bravo), outcome: 'broken' },
    { label: 'retrying on a missing working directory', breakBravo: (bravo) => h.deleteWorkingDirectory(bravo), outcome: 'retrying' },
  ])('a persona that is not up ($label) is still torn down, and nothing brings it up or launches it afterwards (real composition)', async ({ breakBravo, outcome }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true }, ([, bravo]) => breakBravo(bravo!))
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe(outcome)
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!])

    expect(run.since(cp).lifecycle).toEqual([{ op: 'teardown', key: bravoKey, via: 'apply' }])
    expect(run.composition!.agentDirectorOrder).toEqual([`kill ${personaInstanceId(bravoKey)}`])
    // Its retry timer is gone: with its directory back, far past every retry, nothing runs for it.
    expect(run.clock.pendingCount()).toBe(0)
    h.materialize(bravo!)
    const after = run.checkpoint()
    await run.clock.advance(3_600_000)
    expect(run.since(after).lifecycle).toEqual([])
    expect(run.since(after).slackBuilds).toBe(0)
    expect(run.bringUps.state(bravoKey)).toBeUndefined()
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; trigger: (run: ReloadRun) => Promise<unknown> }>([
    { label: 'its Slack retry comes due', trigger: (run) => run.clock.advance(3_600_000) },
    {
      label: 'an up status for its connection reaches the bring-up controller',
      trigger: async (run) => {
        run.bringUps.onConnectionStatus(h.key('bravo'), { state: 'up', identity: run.stub('bravo').identity })
        await run.clock.advance(3_600_000)
      },
    },
  ])('after the removal of bravo, retrying on Slack, is applied, a launch trigger for it ($label) records no bring-up, launch or Slack call for it (real composition)', async ({ trigger }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true, slack: { bravo: SLACK_UNREACHABLE } })
    const bravoKey = h.key('bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe('retrying')
    await applyConfig(run, [personas[0]!])
    expect(run.lifecycle.keys('teardown')).toEqual([bravoKey])
    const bravoAuthTests = run.stub('bravo').calls.authTest.length
    const cp = run.checkpoint()

    await trigger(run)

    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.since(cp).slackBuilds).toBe(0)
    expect(run.stub('bravo').calls.authTest).toHaveLength(bravoAuthTests)
    expect(run.composition!.calls.filter(([member]) => member === 'launch')).toEqual([])
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// A name change (removal plus addition)
// ---------------------------------------------------------------------------

describe('a name change is a removal of the old key and an addition of the new one', () => {
  test('renaming bravo tears down its old key, then brings up the new key, and does nothing for alpha (real composition)', async () => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true })
    const [alpha, bravo] = personas
    const oldKey = h.key('bravo')
    const newKey = h.key('bravo2')
    expect(newKey).not.toBe(oldKey)
    const alphaBefore = slackSideOf(run, 'alpha')
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!, { ...withIndependentDestination(bravo!), name: 'bravo2' }])

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: oldKey, via: 'apply' },
      { op: 'bring-up', key: newKey, via: 'apply', result: expect.objectContaining({ outcome: 'up' }) },
      { op: 'launch', key: newKey, via: 'apply' },
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: oldKey, phase: 'start' },
      { op: 'teardown', key: oldKey, phase: 'settled' },
      { op: 'bring-up', key: newKey, phase: 'start' },
      { op: 'bring-up', key: newKey, phase: 'settled' },
    ])
    expect(run.composition!.agentDirectorOrder).toEqual([`kill ${personaInstanceId(oldKey)}`])
    expect(run.composition!.calls.filter(([, key]) => key === h.key('alpha'))).toEqual([])
    expect(slackSideOf(run, 'alpha')).toEqual(alphaBefore)
    expect(run.appliedKeys()).toEqual([h.key('alpha'), newKey])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Apply step 1: the retired keys
// ---------------------------------------------------------------------------

/** The time the run's store gives a key it records now (the store reads `run.clock`). */
function nowOf(run: ReloadRun): string {
  return new Date(run.clock.now()).toISOString()
}

/** The record holding each of `keys` with `cause`, recorded now by `run`'s store, with no mark. */
function recordedNow(run: ReloadRun, entries: Record<string, RetiredKeyCause>): RetiredKeyRecord {
  return retiredKeysRecordOf(Object.fromEntries(Object.entries(entries).map(([key, cause]) => [key, { cause, retiredAt: nowOf(run) }])))
}

/** The run's `reload-record-write-failed` lines (the store logs lines of its own beside them, which are not counted). */
function recordWriteFailedLines(run: ReloadRun): string[] {
  return run.logsOf(RELOAD_RECORD_WRITE_FAILED)
}

/** Service suspension, credential recovery and deferred settings keep the same persona life. */
function keepHandoff(run: ReloadRun, key: string): () => void {
  const binding = handoffBindingFor(key, run.clock.now())
  expect(run.retiredKeys.putHandoffBinding(key, binding).outcome).toBe('written')
  const before = readFileSync(h.retiredKeysFile)
  const from = run.checkpoint()
  return () => {
    expect(run.retiredKeys.handoffBinding(key)).toEqual(binding)
    expect(readFileSync(h.retiredKeysFile)).toEqual(before)
    expect(run.since(from).writes.filter(w => w.path === h.retiredKeysFile)).toEqual([])
    expect(run.logs.filter(line => line.startsWith(HANDOFF_NOT_APPLIED_PREFIX))).toEqual([])
    expect(handoffLines(h.stateDir)).toEqual([])
    assertNoLeak(run.captured())
  }
}

describe('confirmed retirement and handoff removal', () => {
  beforeEach(useConfigDirs)

  test.each(['success', 'outcome append fails', 'retirement fails', 'activation fails', 'restore fails'] as const)(
    'removal and destructive change are one image before fan-out, with one outcome each — %s',
    async mode => {
      const images: Uint8Array[] = []
      let armed = false
      const { run, personas } = await running(['alpha', 'bravo', 'charlie'], {
        ...REAL_LAUNCH,
        beforeWrite(path, bytes) {
          if (!armed) return
          if (path === h.retiredKeysFile) {
            images.push(bytes)
            if (images.length === 1 && mode === 'retirement fails') h.failWrites({ path, step: 'openSync', call: 1 })
          }
          if (path === h.paths.lastApplied && activationRecord(bytes, path)) {
            if (mode === 'activation fails') h.failWrites({ path, step: 'openSync', call: 1 })
            if (mode === 'restore fails') h.failWrites({ step: 'openSync' })
          }
        },
      })
      const [alpha, , charlie] = personas
      const peer = watchUntouched(run, 'alpha')
      const composition = run.composition!
      const calls = personas.map(p => composition.instanceCallsOf(p.name).length)
      const at = run.clock.now()
      const bindings = new Map(personas.map(p => [h.key(p.name), handoffBindingFor(p.name, at, 1)]))
      for (const [key, binding] of bindings) expect(run.retiredKeys.putHandoffBinding(key, binding).outcome).toBe('written')
      await previewConfig(run, [alpha!, movedDirectory(charlie!)])
      expectNoPostNoLeak(run)
      expect(handoffLines(h.stateDir)).toEqual([])
      const appendFails = mode === 'outcome append fails'
      const logPath = join(h.stateDir, HANDOFF_OUTCOME_LOG_FILE_NAME)
      if (appendFails) h.replaceWithDirectory(logPath)
      const checkAppend = () => {
        if (appendFails) expect(nodeFs.statSync(logPath).isDirectory()).toBe(true)
        else expect(handoffLines(h.stateDir)).toEqual(expected)
      }
      const alphaKey = h.key('alpha'), bravoKey = h.key('bravo'), charlieKey = h.key('charlie')
      const kept = new Map([[alphaKey, bindings.get(alphaKey)!]])
      const expected = [bravoKey, charlieKey].map(key => handoffNotAppliedLine(key, bindings.get(key)!, 'persona-state-torn-down', at))
      const first = serializeRetiredKeys(recordedNow(run, {
        [bravoKey]: RETIRED_KEY_CAUSE_REMOVED, [charlieKey]: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY,
      }), kept)
      const checkpoint = run.checkpoint()
      h.confirm()
      armed = true
      await run.ticks.tick()
      armed = false
      h.clearWriteFailure()
      const since = run.since(checkpoint)
      expect(images[0]).toEqual(first)
      const outcomes = () => run.logs.filter(line => line.startsWith(HANDOFF_NOT_APPLIED_PREFIX))
      expect(outcomes()).toEqual(expected)
      checkAppend()
      expect(readHandoffBindings(h.stateDir)).toEqual(kept)
      expect(run.retiredKeys.handoffBinding(alphaKey)).toEqual(kept.get(alphaKey))
      for (const key of [bravoKey, charlieKey]) expect(run.retiredKeys.handoffBinding(key)).toBeUndefined()
      peer()
      expect(instanceCallsSince(run, 'alpha', calls[0]!)).toEqual([])
      if (mode === 'success' || appendFails) {
        expect(run.appliedKeys()).toEqual([alphaKey, charlieKey])
        expect(since.lifecycle.map(r => [r.op, r.key])).toEqual([
          ['teardown', bravoKey], ['teardown', charlieKey], ['bring-up', charlieKey], ['launch', charlieKey],
        ])
        expect(instanceCallsSince(run, 'bravo', calls[1]!)).toEqual(['kill ok'])
        expect(instanceCallsSince(run, 'charlie', calls[2]!)).toEqual(['kill ok', 'reuse-spawn ok'])
        expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
        expect(recordWriteFailedLines(run)).toEqual([])
      } else {
        expect(images).toEqual([first, serializeRetiredKeys(new Map(), kept)])
        expect(run.appliedKeys()).toEqual([alphaKey, bravoKey, charlieKey])
        expect(since.lifecycle).toEqual([])
        expect(instanceCallsSince(run, 'bravo', calls[1]!)).toEqual([])
        expect(instanceCallsSince(run, 'charlie', calls[2]!)).toEqual([])
        expect(recordWriteFailedLines(run)).toHaveLength(1)
        const storeLines = run.logs.filter(line => line.startsWith(RETIRED_KEYS_LOG_PREFIX))
        expect(storeLines).toHaveLength(2)
        if (mode === 'retirement fails') expect(storeLines[0]).toEndWith(HANDOFF_REMOVALS_HELD)
        if (mode === 'restore fails') {
          expect(storeLines[1]).toMatch(builtAround(detail => retiredKeysCannotRestoreLine(JSON.stringify(h.retiredKeysFile), detail)))
        }
        expect(run.retiredKeys.keys()).toEqual(mode === 'restore fails' ? [bravoKey, charlieKey] : [])
        expect(run.logs.indexOf(expected[1]!)).toBeLessThan(run.logs.indexOf(storeLines[1]!))
      }
      expect(run.retiredKeys.putHandoffBinding(alphaKey, kept.get(alphaKey)!).outcome).toBe('written')
      expect(outcomes()).toEqual(expected)
      checkAppend()
      expectNoPostNoLeak(run, { images, files: h.serverSideFiles(h.paths.config, ...personas.map(p => p.credentials_file)) })
    },
  )
})

describe('confirmed apply failure observer', () => {
  const points = ['beginReviewAttempt', 'retired-keys', 'commitReview'] as const
  test.each(points.flatMap(point => [false, true].map(throws => ({ point, throws }))))('$point reports once after its existing line; throwing=$throws preserves the failed apply', async ({ point, throws }) => {
    const observed: { failure: ReloadApplyFailure; lines: string[] }[] = []
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], {
      onApplyFailed(failure) {
        observed.push({ failure, lines: [...recordWriteFailedLines(run)] })
        if (throws) throw new Error(sentinelInMessage('apply-observer'))
      },
    })
    const added = h.persona('charlie'); h.materialize(added)
    await previewConfig(run, [alpha!, added])
    const fingerprint = h.pendingFingerprint()!
    const before = applicationState(h.readRecord()!), applied = run.controller.applied()
    const cp = run.checkpoint()
    h.confirm()
    // Attempt / retirement / activation each open a temp file and directory.
    h.failWrites(point === 'retired-keys' ? { path: h.retiredKeysFile, call: 1 } : { path: h.paths.lastApplied, call: point === 'beginReviewAttempt' ? 1 : 3 })
    await run.ticks.tick()
    const failureLines = recordWriteFailedLines(run)
    expect(failureLines).toEqual([reloadSharedAuthorityApplyFailedLine(h.paths.lastApplied, 'failed',
      point === 'retired-keys' ? '' : errnoSuffix({ code: 'EIO' }), point === 'beginReviewAttempt' ? '' : reloadRetiredKeysPutBackClause(h.retiredKeysFile))])
    expect(observed).toEqual([{ failure: { fingerprint, record: point === 'retired-keys' ? 'retired-keys' : 'authority',
      failure: point === 'retired-keys' ? '' : errnoSuffix({ code: 'EIO' }), personas: [h.key(bravo!.name)] }, lines: failureLines }])
    expect(run.controller.applied()).toBe(applied)
    expect(applicationState(h.readRecord()!)).toEqual(before)
    expect(readRetiredKeysRecord(h.stateDir)).toBeNull()
    expect(run.retiredKeys.keys()).toEqual([])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.appliedConfigs).toEqual([])
    expect(h.pendingExists()).toBe(true)
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])
    const observerLines = run.logs.filter(line => line.startsWith('[slack] reload: reporting the failed configuration change failed:'))
    expect(observerLines).toHaveLength(throws ? 1 : 0)
    if (throws) expect(observerLines[0]).not.toMatch(/[\r\n]/)
    assertNoLeak({ observed, observerLines })
    expectNoPostNoLeak(run)
  })

  test.each(['settings-only', 'add-only'] as const)('%s failure names every applied persona and no addition', async change => {
    const failures: ReloadApplyFailure[] = []
    const { run, personas } = await running(['alpha', 'bravo'], { onApplyFailed: failure => { failures.push(failure) } })
    const added = h.persona('charlie'); h.materialize(added)
    await previewConfig(run, change === 'add-only' ? [...personas, added] : personas, change === 'settings-only' ? { reply_chunk_limit: 1234 } : {})
    const fingerprint = h.pendingFingerprint()!
    h.confirm(); h.failWrites({ path: h.paths.lastApplied, call: 1 }); await run.ticks.tick()
    expect(failures).toEqual([{ fingerprint, record: 'authority', failure: errnoSuffix({ code: 'EIO' }), personas: keysOf('alpha', 'bravo') }])
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
    expect(run.appliedConfigs).toEqual([])
    expectNoPostNoLeak(run)
  })

  test.each(['destructive', 'in-place', 'credentials', 'next-launch', 'overlapping'] as const)('%s plan names only its applied persona, once', async change => {
    const failures: ReloadApplyFailure[] = []
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], { onApplyFailed: failure => { failures.push(failure) } })
    let changed = bravo!
    if (change === 'destructive') changed = movedDirectory(changed)
    if (change === 'in-place' || change === 'overlapping') changed = { ...changed, stop_hook_bootstrap: false }
    if (change === 'credentials' || change === 'overlapping') h.writeCredentials(bravo!)
    if (change === 'next-launch' || change === 'overlapping') changed = { ...requireClaudePersona(changed), claude_config_dir: h.home }
    await previewConfig(run, [alpha!, changed])
    const fingerprint = h.pendingFingerprint()!
    h.confirm(); h.failWrites({ path: h.paths.lastApplied, call: 1 }); await run.ticks.tick()
    expect(failures).toEqual([{ fingerprint, record: 'authority', failure: errnoSuffix({ code: 'EIO' }), personas: [h.key(bravo!.name)] }])
    expect(run.appliedConfigs).toEqual([])
    expectNoPostNoLeak(run)
  })

  test.each(['attempt-unresolved', 'commit-unresolved', 'attempt-stale', 'commit-stale', 'stale-confirmation', 'invalid-plan'] as const)('%s never invokes the definite-failure observer', async outcome => {
    const failures: ReloadApplyFailure[] = []
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], {
      sharedStateReports: true, onApplyFailed: failure => { failures.push(failure) },
    })
    const before = applicationState(h.readRecord()!), applied = run.controller.applied()
    await previewConfig(run, outcome === 'invalid-plan' ? [{ ...alpha!, channels: [{ id: alpha!.channels![0]!.id, delivery: 'invalid' as DeliveryMode }] }, bravo!] : [alpha!])
    h.confirm()
    if (outcome === 'stale-confirmation') h.writeConfig({ ...configOf(alpha!), reply_chunk_limit: 1234 })
    if (outcome.endsWith('unresolved')) h.failWrites({ path: h.paths.lastApplied, step: 'fsyncSync', call: outcome === 'attempt-unresolved' ? 2 : 4 })
    // Force the race result at the authority seam; confirmation parsing still runs normally.
    const authority = run.controller.sharedChannels()!
    const stale = outcome === 'commit-stale' ? spyOn(authority, 'commitReview').mockReturnValue({ kind: 'stale', revision: authority.revision }) : undefined
    const staleAttempt = outcome === 'attempt-stale' ? spyOn(authority, 'transact').mockReturnValueOnce({ kind: 'stale', revision: authority.revision }) : undefined
    const cp = run.checkpoint()
    try { await run.ticks.tick() } finally { stale?.mockRestore(); staleAttempt?.mockRestore() }
    expect(failures).toEqual([])
    expect(run.controller.applied()).toBe(applied)
    expect(run.appliedConfigs).toEqual([])
    expect(run.since(cp).lifecycle).toEqual([])
    if (outcome.endsWith('unresolved')) {
      expect(authority.readable).toBe(false)
      expect(recordWriteFailedLines(run)).toHaveLength(1)
      expect(recordWriteFailedLines(run)[0]).toContain('unresolved')
    } else {
      expect(applicationState(h.readRecord()!)).toEqual(before)
      if (outcome.endsWith('-stale')) expect(recordWriteFailedLines(run)[0]).toContain('stale')
      if (outcome === 'stale-confirmation') {
        expect(run.logs.filter(line => line === reviewOutcomeLine('superseded'))).toHaveLength(1)
        expect(h.applyExists()).toBe(false)
      }
      if (outcome === 'invalid-plan') expect(run.invalidLines().some(line => line.includes('confirmed configuration is invalid'))).toBe(true)
    }
    // Unresolved authority may report its own hold, never a definite apply failure.
    expect(run.slackPosts().filter(post => JSON.stringify(post).includes('*Configuration change not applied*'))).toEqual([])
    assertNoLeak(run.captured())
  })
})

/**
 * Hold `key` as retired only in memory, as a start sweep whose write failed
 * leaves it: one batch through the run's store with the
 * `absent-at-start` cause, every write failing. The failed write is in
 * `run.writes`; take a checkpoint after it.
 */
function holdInMemory(run: ReloadRun, key: string): void {
  h.failWrites()
  const { outcome } = run.retiredKeys.record([{ key, cause: RETIRED_KEY_CAUSE_ABSENT_AT_START }])
  h.clearWriteFailure()
  expect(outcome).toBe(RETIRED_KEYS_WRITE_FAILED)
  expect(run.retiredKeys.isHeldInMemory(key)).toBe(true)
}

/** A change of `running`'s personas: the personas the configuration file then holds, and its top-level settings. */
type Step1Change = (personas: PersonaInput[]) => { personas: PersonaInput[]; top?: TopLevel }

/**
 * Each destructive setting's change of bravo, typed over
 * `DESTRUCTIVE_SETTINGS`, so a new destructive setting fails the typecheck
 * until it has a row. `name` keeps the key: the new name is the old key
 * itself (`personaKey` of a name in key form is the name), so the persona
 * running as `Bravo` is renamed to its own key.
 */
const DESTRUCTIVE_CHANGES: Record<DestructiveSetting, { name: string; change: Step1Change }> = {
  name: { name: 'Bravo', change: ([alpha, bravo]) => ({ personas: [alpha!, { ...withIndependentDestination(bravo!), name: h.key('Bravo') }] }) },
  credentials_file: { name: 'bravo', change: ([alpha, bravo]) => ({ personas: [alpha!, movedCredentials(bravo!)] }) },
  working_directory: { name: 'bravo', change: ([alpha, bravo]) => ({ personas: [alpha!, movedDirectory(bravo!)] }) },
}

describe('apply step 1 records the retired keys before the last-applied record is rewritten', () => {
  test.each<{ label: string; second: string; change: Step1Change; recorded: (run: ReloadRun) => RetiredKeyRecord }>([
    {
      label: 'a removal records its key as removed',
      second: 'bravo',
      change: ([alpha]) => ({ personas: [alpha!] }),
      recorded: (run) => recordedNow(run, { [h.key('bravo')]: RETIRED_KEY_CAUSE_REMOVED }),
    },
    {
      label: "a key-changing rename records its old key as removed, and not its new key",
      second: 'bravo',
      change: ([alpha, bravo]) => ({ personas: [alpha!, { ...withIndependentDestination(bravo!), name: 'bravo2' }] }),
      recorded: (run) => recordedNow(run, { [h.key('bravo')]: RETIRED_KEY_CAUSE_REMOVED }),
    },
    ...DESTRUCTIVE_SETTINGS.map((setting) => ({
      label: `a destructive modify of ${setting} records its key as destructive-modify`,
      second: DESTRUCTIVE_CHANGES[setting].name,
      change: DESTRUCTIVE_CHANGES[setting].change,
      recorded: (run: ReloadRun) => recordedNow(run, { [h.key(DESTRUCTIVE_CHANGES[setting].name)]: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY }),
    })),
  ])('$label, in one retired-key write made before the last-applied write; alpha, untouched, is never recorded', async ({ second, change, recorded }) => {
    const { run, personas } = await running(['alpha', second])
    expect(readRetiredKeysRecord(h.stateDir)).toBeNull()
    const next = change(personas)
    const cp = run.checkpoint()
    h.writeConfig(configWith(next.top ?? {}, next.personas))
    await run.ticks.tick()
    h.confirm()
    const applying = run.checkpoint()

    await run.ticks.tick()

    expect(run.since(applying).writes).toEqual([h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()])
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(recorded(run))
    expect(run.retiredKeys.isRecorded(h.key('alpha'))).toBe(false)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(run.since(cp).lifecycle.filter((r) => r.key === h.key('alpha'))).toEqual([])
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; change: Step1Change }>([
    {
      label: 'an in-place change',
      change: ([alpha, bravo]) => ({ personas: [alpha!, { ...bravo!, channels: [{ id: ownChannel('bravo'), delivery: 'mentions' }] }] }),
    },
    { label: 'a next-launch change', change: ([alpha, bravo]) => ({ personas: [alpha!, { ...requireClaudePersona(bravo!), claude_config_dir: h.configDir('bravo-next') }] }) },
    {
      label: "a change of a credentials file's content",
      change: (personas) => {
        h.rotateCredentials(personas[1]!)
        return { personas }
      },
    },
    { label: 'a server-wide change', change: (personas) => ({ personas, top: { reply_chunk_limit: 1200 } }) },
    {
      label: 'an addition whose key is not held only in memory',
      change: (personas) => {
        const charlie = h.persona('charlie')
        h.materialize(charlie)
        return { personas: [...personas, charlie] }
      },
    },
  ])('$label records nothing and makes no retired-key write: the apply writes the last-applied record only', async ({ change }) => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const next = change(personas)
    h.writeConfig(configWith(next.top ?? {}, next.personas))
    await run.ticks.tick()
    h.confirm()
    const applying = run.checkpoint()

    await run.ticks.tick()

    expect(run.since(applying).writes).toEqual([h.lastAppliedWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(readRetiredKeysRecord(h.stateDir)).toBeNull()
    expect(run.retiredKeys.keys()).toEqual([])
    expectNoPostNoLeak(run)
  })

  test('order: with a removal and a destructive modify, the retired-key write comes first, the last-applied write second, and both before any teardown starts; alpha is never recorded', async () => {
    /** Each step-1 write's path with the number of apply-time lifecycle calls made when it began. */
    const writesAt: Array<[string, number]> = []
    let run: ReloadRun | undefined
    const started = await running(['alpha', 'bravo', 'charlie'], {
      beforeWrite: (path) => {
        if (path !== h.paths.pending) writesAt.push([path, run?.lifecycle.timeline.length ?? -1])
      },
    })
    run = started.run
    const [alpha, , charlie] = started.personas
    const bravoKey = h.key('bravo')
    const charlieKey = h.key('charlie')
    const gate = run.lifecycle.hold('teardown', bravoKey)
    const cp = run.checkpoint()

    const { applying } = await confirmConfig(run, [alpha!, movedDirectory(charlie!)])
    await gate.entered

    // Held at step 2's first teardown: both writes are made, the retired-key one first, before any teardown began.
    expect(writesAt).toEqual([
      [h.paths.lastApplied, -1], // initial observation before the run is assigned
      [h.paths.lastApplied, 0], // candidate review
      [h.paths.lastApplied, 0], // spent attempt
      [h.retiredKeysFile, 0],
      [h.paths.lastApplied, 0],
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: bravoKey, phase: 'start' },
      { op: 'teardown', key: charlieKey, phase: 'start' },
    ])
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(
      recordedNow(run, { [bravoKey]: RETIRED_KEY_CAUSE_REMOVED, [charlieKey]: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY }),
    )
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(JSON.parse(h.readConfig()!.toString()))

    gate.release()
    await applying

    expect(run.since(cp).writes).toEqual([h.lastAppliedWrite(), { path: h.paths.pending, ok: true }, h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()])
    expect(run.lifecycle.keys('teardown')).toEqual([bravoKey, charlieKey])
    expect(run.since(cp).lifecycle.filter((r) => r.key === h.key('alpha'))).toEqual([])
    // The record is as step 1 wrote it: alpha never recorded, the teardowns change nothing in it.
    expect(run.retiredKeys.keys()).toEqual([bravoKey, charlieKey])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; mark: boolean; written: boolean }>([
    { label: "with its mark set has the mark cleared, its cause and time replaced, in the retired-key write", mark: true, written: true },
    { label: 'with no mark is left as it is, and no retired-key write is made', mark: false, written: false },
  ])('re-recording: a removed key already recorded $label', async ({ mark, written }) => {
    writeRetiredKeysRecord(h.stateDir, { [h.key('bravo')]: { cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, mark } })
    const seeded = readRetiredKeysRecord(h.stateDir)
    const { run, personas } = await running(['alpha', 'bravo'])
    h.writeConfig(configOf(personas[0]!))
    await run.ticks.tick()
    h.confirm()
    const applying = run.checkpoint()
    await run.ticks.tick()

    expect(run.since(applying).writes).toEqual([h.lastAppliedWrite(), ...(written ? [h.retiredKeysWrite()] : []), h.lastAppliedWrite(), h.lastAppliedWrite()])
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(written ? recordedNow(run, { [h.key('bravo')]: RETIRED_KEY_CAUSE_REMOVED }) : seeded)
    expect(run.retiredKeys.isMarked(h.key('bravo'))).toBe(false)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expectNoPostNoLeak(run)
  })

  test('stopped between step 1 and the teardown: after the restart, the removed key is recorded and the record holds the change (part)', async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const bravoKey = h.key('bravo')
    const gate = run.lifecycle.hold('teardown', bravoKey)
    const { applying } = await confirmConfig(run, [personas[0]!])
    await gate.entered
    expectNoPostNoLeak(run)

    await run.stop()
    const restarted = await h.start()

    expect(readRetiredKeysRecord(h.stateDir)).toEqual(recordedNow(run, { [bravoKey]: RETIRED_KEY_CAUSE_REMOVED }))
    expect(restarted.retiredKeys.isRecorded(bravoKey)).toBe(true)
    expect(restarted.retiredKeys.isHeldInMemory(bravoKey)).toBe(false)
    expect(restarted.appliedKeys()).toEqual(keysOf('alpha'))
    expectNoPostNoLeak(restarted)
    // The stopped server's teardown, let go, changes nothing on disk.
    gate.release()
    await applying
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(recordedNow(run, { [bravoKey]: RETIRED_KEY_CAUSE_REMOVED }))
  })

  test.each<{ label: string; held: boolean; cause: RetiredKeyCause }>([
    { label: 'a removed key', held: false, cause: RETIRED_KEY_CAUSE_REMOVED },
    // Recording a key held only in memory writes the record, with the cause it holds (design A3).
    { label: 'a removed key held only in memory after a failed start-sweep write', held: true, cause: RETIRED_KEY_CAUSE_ABSENT_AT_START },
  ])('stopped between the two writes: $label is prepared by step 1 and rolled back to its prior retirement after restart, which starts from the old last-applied record (part; )', async ({ held, cause }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { stopBeforeWrite: (path, bytes) => path === h.paths.lastApplied && activationRecord(bytes, path) })
    const bravoKey = h.key('bravo')
    const recordBytes = h.readRecord()
    if (held) holdInMemory(run, bravoKey)
    expect(readRetiredKeysRecord(h.stateDir)).toBeNull()
    const cp = run.checkpoint()

    await applyConfig(run, [personas[0]!])

    expect(run.stoppedBeforeWrite).toBe(true)
    expect(run.since(cp).writes).toEqual([h.lastAppliedWrite(), { path: h.paths.pending, ok: true }, h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()])
    expectNoPostNoLeak(run)

    await run.stop()
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    const restarted = await h.start()

    expect(restarted.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(held ? recordedNow(run, { [bravoKey]: cause }) : null)
    expect(restarted.retiredKeys.isRecorded(bravoKey)).toBe(held)
    expect(restarted.retiredKeys.isHeldInMemory(bravoKey)).toBe(false)
    expectNoPostNoLeak(restarted)
  })

  // Real launch: charlie's old row is `ended` with the current
  // `config_dir` label, which a key not recorded would resume. The apply's
  // launch is a reuse whose call is refused UNAVAILABLE, so no mark is set and
  // the row stays ended; after the restart the key is still recorded and the
  // start pass's launch of charlie is a reuse spawn of its id, never a resume.
  test('an add-only apply re-adding a persona whose key is held only in memory writes the retired-key record before the last-applied record, and after a restart the key is still recorded: the start pass launches the re-added persona by a reuse spawn, never a resume (hatch A3; real launch)', async () => {
    await useConfigDirs()
    const spawnQueue: SpawnQueue = []
    const { run, personas } = await running(['alpha'], { ...REAL_LAUNCH, agentDirector: { spawnQueue } })
    const charlieKey = h.key('charlie')
    holdInMemory(run, charlieKey)
    const charlie = h.persona('charlie')
    h.materialize(charlie)
    h.seedRow(charlie, { state: 'ended' })
    h.writeConfig(configOf(personas[0]!, charlie))
    await run.ticks.tick()
    h.confirm()
    spawnQueue.push(cannedErr(errTmuxUnresponsive('spawn')))
    const cp = run.checkpoint()

    await run.ticks.tick()

    expect(run.since(cp).writes).toEqual([h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()])
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(recordedNow(run, { [charlieKey]: RETIRED_KEY_CAUSE_ABSENT_AT_START }))
    expect(run.retiredKeys.isHeldInMemory(charlieKey)).toBe(false)
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie'))
    expect(run.since(cp).lifecycle.filter((r) => r.op === 'bring-up').map((r) => r.key)).toEqual([charlieKey])
    expect(recordWriteFailedLines(run)).toEqual([])
    expect(instanceCallsSince(run, 'charlie', 0)).toEqual(['reuse-spawn ErrTmuxUnresponsive'])
    expect(h.rowOf('charlie')?.state).toBe('ended')
    expectNoPostNoLeak(run)

    await run.stop()
    const restarted = await h.start(REAL_LAUNCH)

    expect(launchesOf(restarted, 'charlie')).toEqual([{ op: 'launch', key: charlieKey, via: 'start', action: SPAWN_ACTION_FRESH_RETIRED }])
    expect(instanceCallsSince(restarted, 'charlie', 0)).toEqual(['reuse-spawn ok'])
    expect(lastSpawnOf(restarted, 'charlie')).toMatchObject({ id: personaInstanceId(charlieKey), reuse: true })
    expect(markWrittenLines(restarted, charlieKey)).toHaveLength(1)
    expectNoPostNoLeak(restarted)
  })

  test('a removal of a persona with a token-shaped name records its key as written, and nothing captured or written holds a token but the name', async () => {
    const name = `Ops bot ${fakeToken(BOT_TOKEN_PREFIX, 'NAME')}`
    const { run, personas } = await running(['alpha', name])
    const key = h.key(name)

    await applyConfig(run, [personas[0]!])

    expect([...readRetiredKeysRecord(h.stateDir)!.keys()]).toEqual([key])
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(recordedNow(run, { [key]: RETIRED_KEY_CAUSE_REMOVED }))
    expect(run.slackPosts()).toEqual([])
    const operatorWritten = [h.paths.config, ...personas.map((p) => p.credentials_file)]
    assertNoLeak(withoutName({ ...run.captured(), server: h.serverSideFiles(...operatorWritten) }, name, key), 'captured without the name')
  })
})

describe('a failed apply undoes its recording', () => {
  /** zulu recorded before the apply, bravo recorded with its mark set: the record a failed rewrite must put back. */
  const SEEDED = { zulu: { cause: RETIRED_KEY_CAUSE_REMOVED }, bravo: { cause: RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY, mark: true } } as const

  /** Seed `SEEDED` (under bravo's key), or nothing; answers the record as read back, or null. */
  function seed(seeded: boolean): RetiredKeyRecord | null {
    if (seeded) writeRetiredKeysRecord(h.stateDir, { zulu: SEEDED.zulu, [h.key('bravo')]: SEEDED.bravo })
    return readRetiredKeysRecord(h.stateDir)
  }

  // The retired-key write opens and fsyncs its temporary file and its directory first, so the last-applied
  // write's own open is the third openSync and its directory fsync the fourth fsyncSync, counted from failWrites.
  test.each<{ label: string; failure: Partial<WriteFailure>; seeded: boolean; lastAppliedWrites: boolean[] }>([
    { label: 'before the rename, over a record seeded before the apply', failure: { step: 'openSync', call: 5 }, seeded: true, lastAppliedWrites: [false] },
    { label: 'before the rename, with no record before the apply', failure: { step: 'openSync', call: 5 }, seeded: false, lastAppliedWrites: [false] },
    { label: 'before the rename, with secret-bearing errno and error message', failure: { step: 'openSync', call: 5, code: fakeToken(BOT_TOKEN_PREFIX, 'apply-errno') }, seeded: true, lastAppliedWrites: [false] },
  ])('a rewrite failing $label applies nothing, logs one reload-record-write-failed line, and puts the record back: the keys it recorded removed, the marks it cleared back, keys recorded before it kept; a fresh confirmation then applies and records', async ({ failure, seeded, lastAppliedWrites }) => {
    const before = seed(seeded)
    const { run, personas } = await running(['alpha', 'bravo', 'charlie'])
    const [alpha, , charlie] = personas
    const recordBytes = h.readRecord()
    const applied = run.controller.applied()
    h.writeConfig(configOf(alpha!, movedDirectory(charlie!)))
    await run.ticks.tick()
    const fingerprint = h.pendingFingerprint()
    h.confirm()
    h.failWrites(failure)
    const cp = run.checkpoint()

    await run.ticks.tick()

    // Step 1 wrote the record, then put it back: written again, or removed when it was empty before.
    expect(run.since(cp).writes).toEqual([
      h.lastAppliedWrite(),
      h.retiredKeysWrite(),
      ...lastAppliedWrites.map((ok) => h.lastAppliedWrite(ok)),
      ...(seeded ? [h.retiredKeysWrite()] : []),
      h.lastAppliedWrite(), // reject the spent attempt
      h.lastAppliedWrite(), // persist the next review
      { path: h.paths.pending, ok: true },
    ])
    expect(run.since(cp).removes.filter((r) => r.path === h.retiredKeysFile)).toEqual(
      seeded ? [] : [{ path: h.retiredKeysFile, ok: true, removed: true, unsynced: false }],
    )
    expect(readRetiredKeysRecord(h.stateDir)).toEqual(before)
    expect(run.retiredKeys.keys()).toEqual(seeded ? [h.key('bravo'), 'zulu'].sort() : [])
    expect(run.retiredKeys.isMarked(h.key('bravo'))).toBe(seeded)

    // restore stops or restarts none.
    // Nothing applied, the change pending, one line naming the last-applied record and the retired-key record.
    const lines = recordWriteFailedLines(run)
    assertNoLeak(lines)
    expect(lines).toEqual([
      reloadSharedAuthorityApplyFailedLine(h.paths.lastApplied, 'failed', errnoSuffix({ code: failure.code ?? 'EIO' }), reloadRetiredKeysPutBackClause(h.retiredKeysFile)),
    ])
    // The restore succeeded: the line says the record is put back, never that the apply's keys stay retired.
    expect(lines[0]).toContain(reloadRetiredKeysPutBackClause(h.retiredKeysFile))
    expect(lines[0]).not.toContain(reloadRetiredKeysPutBackFailedClause(h.retiredKeysFile))
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.controller.applied()).toBe(applied)
    expect(run.appliedConfigs).toEqual([])
    // Nothing was applied, so nothing is told the apply settled and nothing is reclaimed.
    expect(run.settledConfigs).toEqual([])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(h.pendingFingerprint()).not.toBe(fingerprint)
    expectNoPostNoLeak(run)

    // A fresh confirmation, with the writer working, applies and records.
    h.clearWriteFailure()
    h.confirm()
    await run.ticks.tick()
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie'))
    expect(run.retiredKeys.keys()).toEqual([h.key('bravo'), h.key('charlie'), ...(seeded ? ['zulu'] : [])].sort())
    expect(run.retiredKeys.isMarked(h.key('bravo'))).toBe(false)
    expect(readRetiredKeysRecord(h.stateDir)!.get(h.key('charlie'))?.cause).toBe(RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expectNoPostNoLeak(run)
  })

  test.each([
    { label: 'seeded, safe errno', seeded: true, code: 'EIO' },
    { label: 'unseeded, safe errno', seeded: false, code: 'EIO' },
    { label: 'seeded, secret-bearing errno and error message', seeded: true, code: fakeToken(BOT_TOKEN_PREFIX, 'unsynced-apply-errno') },
  ])('uncertain authority activation preserves retirement and input evidence until reopen ($label)', async ({ seeded, code }) => {
    seed(seeded)
    const { run, personas: [alpha, , charlie] } = await running(['alpha', 'bravo', 'charlie'])
    const applied = run.controller.applied()
    const before = JSON.parse(h.readRecord()!.toString())
    const input = h.writeConfig(configOf(alpha!, movedDirectory(charlie!)))
    await run.ticks.tick()
    h.confirm()
    h.failWrites({ step: 'fsyncSync', call: 6, code })
    const checkpoint = run.checkpoint()
    await run.ticks.tick()
    expect(run.controller.sharedChannels()!.readable).toBe(false)
    expect(run.controller.applied()).toBe(applied)
    expect(JSON.parse(h.readRecord()!.toString()).revision).toBe(before.revision + 3)
    expect(h.readConfig()).toEqual(input)
    expect(run.retiredKeys.keys()).toEqual([h.key('bravo'), h.key('charlie'), ...(seeded ? ['zulu'] : [])].sort())
    expect(run.since(checkpoint).lifecycle).toEqual([])
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    expectNoPostNoLeak(run)
    expect(recordWriteFailedLines(run)).toEqual([
      reloadSharedAuthorityApplyFailedLine(h.paths.lastApplied, 'unresolved', errnoSuffix({ code })),
    ])
    h.clearWriteFailure()
    await run.ticks.tick()
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie'))
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expectNoPostNoLeak(run)
    await run.stop()
    const reopened = await h.start()
    expect(reopened.controller.sharedChannels()!.readable).toBe(true)
    expect(reopened.appliedKeys()).toEqual(keysOf('alpha', 'charlie'))
    expectNoPostNoLeak(reopened)
  })

  // The restore clauses' one literal pin; every other case builds them.
  test('the failed rewrite line\'s restore clauses: put back, and its restore failed (pin)', () => {
    expect(reloadRetiredKeysPutBackClause('/state/retired-keys.json')).toBe(
      '; restored the retirements held before this apply in "/state/retired-keys.json"',
    )
    expect(reloadRetiredKeysPutBackFailedClause('/state/retired-keys.json')).toBe(
      '; restoring the retirements held before this apply in "/state/retired-keys.json" failed, so newly recorded keys stay retired',
    )
  })

  test('a rewrite that fails with the restore failing too names the failed restore in its one line, and the keys the apply recorded stay retired', async () => {
    const before = seed(true)
    const code = fakeToken(BOT_TOKEN_PREFIX, 'restore-errno')
    let failing = false
    const { run, personas } = await running(['alpha', 'bravo', 'charlie'], {
      // From the last-applied write on, every write fails: the rewrite and the restore after it.
      beforeWrite: (path, bytes) => {
        if (failing && path === h.paths.lastApplied && activationRecord(bytes, path)) h.failWrites({ code })
      },
    })
    const [alpha, , charlie] = personas
    h.writeConfig(configOf(alpha!, movedDirectory(charlie!)))
    await run.ticks.tick()
    h.confirm()
    failing = true
    const cp = run.checkpoint()

    await run.ticks.tick()

    expect(run.since(cp).writes.slice(0, 4)).toEqual([h.lastAppliedWrite(), h.retiredKeysWrite(), h.lastAppliedWrite(false), h.retiredKeysWrite(false)])
    const lines = recordWriteFailedLines(run)
    assertNoLeak(lines)
    expect(lines).toEqual([
      reloadSharedAuthorityApplyFailedLine(h.paths.lastApplied, 'failed', errnoSuffix({ code }), reloadRetiredKeysPutBackFailedClause(h.retiredKeysFile)),
    ])
    expect(lines[0]).toContain(reloadRetiredKeysPutBackFailedClause(h.retiredKeysFile))
    expect(lines[0]).not.toContain(reloadRetiredKeysPutBackClause(h.retiredKeysFile))
    // The apply's keys stay recorded, on disk and in memory; the keys recorded before it too.
    const after = readRetiredKeysRecord(h.stateDir)!
    expect([...after.keys()].sort()).toEqual([h.key('bravo'), h.key('charlie'), 'zulu'].sort())
    expect(after.get('zulu')).toEqual(before!.get('zulu'))
    expect(run.retiredKeys.isRecorded(h.key('charlie'))).toBe(true)
    expect(run.appliedConfigs).toEqual([])
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; held: boolean; failure: Partial<WriteFailure> | undefined; restoreFails: boolean }>([
    { label: 'a removal, with no record before the apply', held: false, failure: { step: 'openSync', call: 1 }, restoreFails: false },
    { label: 'an add-only apply re-adding a key held only in memory, its restore writing the record held before', held: true, failure: { step: 'openSync', call: 1 }, restoreFails: false },
    { label: 'an add-only apply re-adding a key held only in memory, every write failing', held: true, failure: undefined, restoreFails: true },
  ])("step 1's own retired-key write failing ($label) applies nothing, leaves the last-applied record untouched and the change pending, and logs one reload-record-write-failed line naming the retired-key file (hatch A3)", async ({ held, failure, restoreFails }) => {
    const { run, personas } = await running(held ? ['alpha'] : ['alpha', 'bravo'])
    const charlieKey = h.key('charlie')
    if (held) holdInMemory(run, charlieKey)
    const charlie = h.persona('charlie')
    h.materialize(charlie)
    const next = held ? [personas[0]!, charlie] : [personas[0]!]
    const recordBytes = h.readRecord()
    const applied = run.controller.applied()
    h.writeConfig(configOf(...next))
    await run.ticks.tick()
    const fingerprint = h.pendingFingerprint()
    h.confirm()
    h.failWrites({ ...failure, path: h.retiredKeysFile })
    const cp = run.checkpoint()

    await run.ticks.tick()

    expect(run.since(cp).writes[1]).toEqual(h.retiredKeysWrite(false))
    expect(run.since(cp).writes.filter((w) => w.path === h.paths.lastApplied)).toEqual(restoreFails ? [h.lastAppliedWrite()] : [h.lastAppliedWrite(), h.lastAppliedWrite(), h.lastAppliedWrite()])
    expect(applicationState(h.readRecord()!)).toEqual(applicationState(recordBytes))
    expect(run.controller.applied()).toBe(applied)
    expect(run.appliedConfigs).toEqual([])
    expect(run.settledConfigs).toEqual([])
    expect(run.since(cp).lifecycle).toEqual([])
    const lines = recordWriteFailedLines(run)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(JSON.stringify(h.retiredKeysFile))
    // How the restore went: put back (the held-only-in-memory key written to the file), or failed too.
    expect(lines[0]).toContain(restoreFails ? reloadRetiredKeysPutBackFailedClause(h.retiredKeysFile) : reloadRetiredKeysPutBackClause(h.retiredKeysFile))
    expect(lines[0]).not.toContain(restoreFails ? reloadRetiredKeysPutBackClause(h.retiredKeysFile) : reloadRetiredKeysPutBackFailedClause(h.retiredKeysFile))
    if (held) {
      // Still retired: written by the restore, or still held only in memory when every write fails.
      expect(run.retiredKeys.isRecorded(charlieKey)).toBe(true)
      expect(run.retiredKeys.isHeldInMemory(charlieKey)).toBe(restoreFails)
      expect(readRetiredKeysRecord(h.stateDir)).toEqual(restoreFails ? null : recordedNow(run, { [charlieKey]: RETIRED_KEY_CAUSE_ABSENT_AT_START }))
    } else {
      expect(readRetiredKeysRecord(h.stateDir)).toBeNull()
      expect(run.retiredKeys.keys()).toEqual([])
    }
    expectNoPostNoLeak(run)

    // Still pending: with the writer working again, the next check holds the same pending change, and applies nothing.
    h.clearWriteFailure()
    await run.ticks.tick()
    expect(h.pendingFingerprint()).not.toBe(fingerprint)
    expect(run.appliedConfigs).toEqual([])
    expectNoPostNoLeak(run)
  })
})

describe('after a failed rewrite, the persona it would have retired resumes its conversation (real launch)', () => {
  beforeEach(useConfigDirs)

  test('a removal whose rewrite fails leaves bravo applied and unrecorded, and its next launch from an ended row resumes it: no reuse spawn, no delete', async () => {
    let activationAttempts = 0
    let retirementAtActivation = false
    const { run, personas } = await running(['alpha', 'bravo'], {
      ...REAL_LAUNCH,
      beforeWrite: (path, bytes) => {
        if (path !== h.paths.lastApplied || !activationRecord(bytes, path)) return
        activationAttempts++
        retirementAtActivation = readRetiredKeysRecord(h.stateDir) !== null
        h.failWrites({ path, step: 'openSync', call: 1 })
      },
    })
    const before = applicationState(h.readRecord()!)
    const cp = run.checkpoint()
    const bravoKey = h.key('bravo')
    h.writeConfig(configOf(personas[0]!))
    await run.ticks.tick()
    h.confirm()
    await run.ticks.tick()
    h.clearWriteFailure()
    expect(activationAttempts).toBe(1)
    expect(retirementAtActivation).toBe(true)
    expect(run.since(cp).writes.filter(write => !write.ok)).toEqual([h.lastAppliedWrite(false)])
    expect(applicationState(h.readRecord()!)).toEqual(before)
    expect(run.appliedConfigs).toEqual([])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(recordWriteFailedLines(run)).toHaveLength(1)
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
    expect(readRetiredKeysRecord(h.stateDir)).toBeNull()
    expect(run.retiredKeys.isRecorded(bravoKey)).toBe(false)

    h.seedRow(personas[1]!, { state: 'ended' })
    const from = run.composition!.instanceCallsOf('bravo').length
    // a resume is counted once its row reports in.
    expect(await run.relaunch('bravo')).toBe(LAUNCH_RESUMED_UNREPORTED)

    expect(instanceCallsSince(run, 'bravo', from)).toEqual(['spawn ErrInstanceIdCollision', 'resume ok'])
    expect(h.rowOf('bravo')?.state).toBe('waiting')
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// A retired key's launch
//
// Every case runs the real launch path over the row table, with the run's
// retired-key store installed for the session manager. The persona teardown
// keeps the old life's row: `ended`, with the persona's
// `cwd` and `config_dir` label, so a key that is not retired would be
// resumed from it. The new life's first row read that finds it live clears
// the key's entry, so the mark is read from the store's and
// the session manager's lines, or from the record as it stood just before
// that clear's write.
// ---------------------------------------------------------------------------

/** The store's lines saying `key`'s mark was written. */
function markWrittenLines(run: ReloadRun, key: string): string[] {
  return run.logs.filter((line) => line.startsWith(`${RETIRED_KEYS_LOG_PREFIX} persona=${key} marked: `))
}

/** The session manager's lines saying `name`'s reuse began a retired key's new life and answered `fresh-retired`. */
function freshRetiredLines(run: ReloadRun, name: string): string[] {
  const ref = renderPersonaRef(name, h.key(name))
  return run.logs.filter((line) => line.includes(`${ref}'s key is retired and its new life has begun — answering ${SPAWN_ACTION_FRESH_RETIRED}; `))
}

/** The launch records of `name` in `run`, in order. */
function launchesOf(run: ReloadRun, name: string): ReloadLifecycleRecord[] {
  return run.lifecycle.records.filter((r) => r.op === 'launch' && r.key === h.key(name))
}

/**
 * Keeps, in `record`, the retired-key record as it stood on disk (parsed by
 * the module's parser) just before the latest write of it that found `key`
 * marked there: what a server stopped after the mark's write, before any
 * later write of the record, leaves on disk. Pass `beforeWrite` to the run;
 * `restore()` writes that record back through `writeRetiredKeysRecord`.
 */
function markedRecordKeeper(key: string): { beforeWrite: (path: string) => void; record: () => RetiredKeyRecord | undefined; restore: () => void } {
  let kept: RetiredKeyRecord | undefined
  return {
    beforeWrite: (path) => {
      if (path !== h.retiredKeysFile || !existsSync(path)) return
      const parsed = parseRetiredKeys(readFileSync(path))
      if (!parsed.ok) throw new Error(`markedRecordKeeper: the record cannot be parsed: ${parsed.problem}`)
      const entry = parsed.record.get(key)
      if (entry !== undefined && entry.newLifeBegunAt !== null) kept = parsed.record
    },
    record: () => kept,
    restore: () => {
      if (kept === undefined) throw new Error('markedRecordKeeper: no record with the mark was kept')
      const seeds = Object.fromEntries(
        [...kept].map(([k, entry]) => [k, { cause: entry.cause, retiredAt: entry.retiredAt, mark: entry.newLifeBegunAt }] as const),
      )
      writeRetiredKeysRecord(h.stateDir, seeds)
    },
  }
}

describe('a retired key is launched by a reuse spawn at every launch path, never resumed, and its success sets the new-life mark (real launch)', () => {
  beforeEach(useConfigDirs)

  /**
   * alpha and bravo running; bravo removed (its key recorded by step 1),
   * its old row killed and kept by the teardown; the server restarted
   * over the same directories (`runOpts` for the new run); bravo's key still
   * recorded and unmarked there. Answers the new run, alpha and bravo.
   */
  async function removedThenRestarted(runOpts: RunningOptions = {}) {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    await applyConfig(run, [alpha!])
    expect(run.retiredKeys.isRecorded(bravoKey)).toBe(true)
    expect(h.rowOf('bravo')).toMatchObject({ state: 'ended', cwd: bravo!.working_directory })
    expectNoPostNoLeak(run)
    await run.stop()

    const restarted = await h.startDetecting({ ...REAL_LAUNCH, ...runOpts })
    await restarted.ticks.tick()
    expect(restarted.retiredKeys.isRecorded(bravoKey)).toBe(true)
    expect(restarted.retiredKeys.isMarked(bravoKey)).toBe(false)
    expect(restarted.appliedKeys()).toEqual(keysOf('alpha'))
    // The restart's start pass launched alpha only.
    expect(launchesOf(restarted, 'bravo')).toEqual([])
    return { run: restarted, alpha: alpha!, bravo: withIndependentDestination(bravo!) }
  }

  test("the session manager reads the real-launch run's own store while it runs: a restart installs the new run's, a run without the real launch installs none, and neither a stop nor the cleanup leaves one installed", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const bravoKey = h.key('bravo')
    expect(retiredKeyReadingOf(bravoKey)).toEqual({ recorded: false, marked: false })
    await applyConfig(run, [personas[0]!])
    expect(retiredKeyReadingOf(bravoKey)).toEqual({ recorded: true, marked: false })
    expectNoPostNoLeak(run)
    await run.stop()
    expect(retiredKeyReadingOf(bravoKey).recorded).toBe(false)

    const plain = await h.start()
    expect(plain.retiredKeys.isRecorded(bravoKey)).toBe(true)
    expect(retiredKeyReadingOf(bravoKey).recorded).toBe(false)
    await plain.stop()

    const restarted = await h.start(REAL_LAUNCH)
    expect(restarted.retiredKeys).not.toBe(run.retiredKeys)
    expect(retiredKeyReadingOf(bravoKey)).toEqual({ recorded: true, marked: false })
    expectNoPostNoLeak(restarted)

    await h.cleanup()
    h = makeReloadHarness({ personaConfigDirs: true })
    expect(retiredKeyReadingOf(bravoKey).recorded).toBe(false)
  })

  test('a removed persona re-added with the same key after a restart gets a reuse spawn of its id, never a plain spawn or a resume, answering fresh-retired with the mark written; its new life read live clears the entry, and after one more restart the start pass reconnects that live row: no sequence, no reuse, no resume', async () => {
    const { run, alpha, bravo } = await removedThenRestarted()
    const bravoKey = h.key('bravo')

    await applyConfig(run, [alpha, bravo])

    expect(launchesOf(run, 'bravo')).toEqual([{ op: 'launch', key: bravoKey, via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED }])
    expect(instanceCallsSince(run, 'bravo', 0)).toEqual(['reuse-spawn ok'])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: personaInstanceId(bravoKey), reuse: true, cwd: bravo.working_directory })
    expect(h.rowOf('bravo')?.state).toBe('waiting')
    // The mark, written through the store, then the entry cleared by the new life's first live read.
    expect(markWrittenLines(run, bravoKey)).toHaveLength(1)
    expect(freshRetiredLines(run, 'bravo')).toHaveLength(1)
    await readPersonaOwnRow(bravoKey, { site: 'reload-apply.test', what: 'observe returned row' })
    await until(() => !run.retiredKeys.isRecorded(bravoKey))
    expect(readRetiredKeysRecord(h.stateDir)?.has(bravoKey) ?? false).toBe(false)
    expectNoPostNoLeak(run)
    await run.stop()

    const again = await h.start(REAL_LAUNCH)

    expect(again.retiredKeys.isRecorded(bravoKey)).toBe(false)
    expect(launchesOf(again, 'bravo')).toEqual([{ op: 'launch', key: bravoKey, via: 'start', action: 'reconnected' }])
    // The plain first spawn of a key that is no longer recorded collides with the live row, which is kept.
    expect(instanceCallsSince(again, 'bravo', 0)).toEqual(['spawn ErrInstanceIdCollision'])
    expect(again.sequenceRunning('bravo')).toBe(false)
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: bravo.working_directory })
    expectNoPostNoLeak(again)
  })

  test("the mark survives a restart: with the server stopped after the mark's write and before its new life was read, the next start pass's one reuse collides with the live row, which is the new life: reconnected, never killed, sequenced or resumed, and that read clears the entry", async () => {
    const bravoKey = h.key('bravo')
    const keeper = markedRecordKeeper(bravoKey)
    const { run, alpha, bravo } = await removedThenRestarted({ beforeWrite: keeper.beforeWrite })

    await applyConfig(run, [alpha, bravo])
    expect(launchesOf(run, 'bravo')).toEqual([{ op: 'launch', key: bravoKey, via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED }])
    await readPersonaOwnRow(bravoKey, { site: 'reload-apply.test', what: 'observe returned row' })
    await until(() => keeper.record() !== undefined)
    expectNoPostNoLeak(run)
    await run.stop()
    // The disk as the stopped server left it: the mark written, the entry not yet cleared.
    keeper.restore()
    expect(readRetiredKeysRecord(h.stateDir)?.get(bravoKey)?.newLifeBegunAt).toMatch(RFC3339_UTC)

    const again = await h.start(REAL_LAUNCH)

    expect(launchesOf(again, 'bravo')).toEqual([{ op: 'launch', key: bravoKey, via: 'start', action: 'reconnected' }])
    expect(instanceCallsSince(again, 'bravo', 0)).toEqual(['reuse-spawn ErrInstanceIdCollision'])
    expect(again.composition!.agentDirectorCalls.filter((c) => c.verb === 'kill' || c.verb === 'delete' || c.verb === 'findMissing')).toEqual([])
    expect(again.sequenceRunning('bravo')).toBe(false)
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: bravo.working_directory })
    // The collision get read the new life live with the mark set: the entry is cleared.
    expect(again.retiredKeys.isRecorded(bravoKey)).toBe(false)
    expectNoPostNoLeak(again)
  })

  // bullet 2: the old key's hold is on the directory
  // the new key names, and a successful teardown kill ends no hold by itself,
  // so the new key's bring-up is held back and starts the hold's wait; the
  // wait's first read of the old row (ended) ends the hold, whose end retries
  // the new key at once: its plain first spawn comes only after that read.
  test("a renamed persona's new key gets a plain first spawn, only after the old-life wait's first read of the old row ends the hold, and its old key is recorded; renamed back, the old key comes up the same way by a reuse spawn of its id, never a resume, and the other key is now recorded", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const [bravoKey, renamedKey] = keysOf('bravo', 'bravo2')
    const [bravoId, renamedId] = [bravoKey, renamedKey].map(personaInstanceId)
    const renamed = { ...withIndependentDestination(bravo!), name: 'bravo2' }
    const adFrom = run.composition!.agentDirectorCalls.length

    await applyConfig(run, [alpha!, renamed])
    await until(() => launchesOf(run, 'bravo2').at(-1)?.action === 'spawned')

    // Step 5's bring-up was held back (no call on its id); the hold's end retried it at once.
    expect(launchesOf(run, 'bravo2')).toEqual([
      { op: 'launch', key: renamedKey, via: 'apply', action: 'sequence-waiting' },
      { op: 'launch', key: renamedKey, via: 'unavailable-retry', action: 'spawned' },
    ])
    expect(instanceCallsSince(run, 'bravo2', 0)).toEqual(['spawn ok'])
    expect(lastSpawnOf(run, 'bravo2')).toMatchObject({ id: renamedId, reuse: false })
    // The order: the teardown's kill, the wait's kill and its read of the old row, then the new key's spawn.
    expect(rowCallsUntilSpawnOf(run, adFrom, renamedId, [bravoId, renamedId])).toEqual([
      `kill ${bravoId} ok`,
      `kill ${bravoId} ok`,
      `get ${bravoId} ok`,
      `spawn ${renamedId} ok`,
    ])
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    expect(run.logs.filter((line) => line === oldLifeHoldEndRetryLine(bravoId, [renamedKey], []))).toHaveLength(1)
    expect(run.retryTimers!.armedKeys()).toEqual([])
    expect(run.retiredKeys.isRecorded(bravoKey)).toBe(true)
    expect(run.retiredKeys.isRecorded(renamedKey)).toBe(false)
    expect(markWrittenLines(run, renamedKey)).toEqual([])
    // The old key's row, killed and kept by its teardown.
    expect(h.rowOf('bravo')).toMatchObject({ state: 'ended', cwd: bravo!.working_directory })
    const bravoFrom = run.composition!.instanceCallsOf('bravo').length
    const bravoLaunches = launchesOf(run, 'bravo').length

    await applyConfig(run, [alpha!, { ...bravo!, channels: [{ id: 'C0RETURNNEW', delivery: 'all' }], permission_prompts: 'C0RETURNNEW' }])
    await until(() => launchesOf(run, 'bravo').at(-1)?.action === SPAWN_ACTION_FRESH_RETIRED)

    // The renamed key's old row now holds the directory: the same wait, then the retired key's reuse.
    expect(launchesOf(run, 'bravo').slice(bravoLaunches)).toEqual([
      { op: 'launch', key: bravoKey, via: 'apply', action: 'sequence-waiting' },
      { op: 'launch', key: bravoKey, via: 'unavailable-retry', action: SPAWN_ACTION_FRESH_RETIRED },
    ])
    expect(instanceCallsSince(run, 'bravo', bravoFrom)).toEqual(['reuse-spawn ok'])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: personaInstanceId(bravoKey), reuse: true })
    expect(markWrittenLines(run, bravoKey)).toHaveLength(1)
    expect(run.retiredKeys.isRecorded(renamedKey)).toBe(true)
    expect(run.retiredKeys.isMarked(renamedKey)).toBe(false)
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
    expectNoPostNoLeak(run)
  })

  test(", restart path: a re-add whose reuse is refused UNAVAILABLE leaves the row and the key's record as they were, and the restart path's retry is a reuse spawn of the id, never a resume, whose success sets the mark", async () => {
    const spawnQueue: SpawnQueue = []
    const { run, personas } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { spawnQueue } })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    await applyConfig(run, [alpha!])
    expect(h.rowOf('bravo')).toMatchObject({ state: 'ended', cwd: bravo!.working_directory })
    const from = run.composition!.instanceCallsOf('bravo').length
    spawnQueue.push(cannedErr(errTmuxUnresponsive('spawn')))

    await applyConfig(run, [alpha!, withIndependentDestination(bravo!)])

    expect(launchesOf(run, 'bravo').at(-1)).toMatchObject({ via: 'apply', action: 'failed' })
    expect(instanceCallsSince(run, 'bravo', from)).toEqual(['reuse-spawn ErrTmuxUnresponsive'])
    expect(h.rowOf('bravo')?.state).toBe('ended')
    expect(run.retiredKeys.isRecorded(bravoKey)).toBe(true)
    expect(run.retiredKeys.isMarked(bravoKey)).toBe(false)
    expect(markWrittenLines(run, bravoKey)).toEqual([])

    expect(await run.relaunch('bravo')).toBe(true)

    expect(instanceCallsSince(run, 'bravo', from)).toEqual(['reuse-spawn ErrTmuxUnresponsive', 'reuse-spawn ok'])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: personaInstanceId(bravoKey), reuse: true })
    expect(h.rowOf('bravo')?.state).toBe('waiting')
    expect(markWrittenLines(run, bravoKey)).toHaveLength(1)
    expect(freshRetiredLines(run, 'bravo')).toHaveLength(1)
    expectNoPostNoLeak(run)
  })

  // The moved working directory alone would send the old life through the
  // sequence by the `cwd` guard; the moved credentials file leaves the row's
  // `cwd` and `config_dir` as they were, so only the retired-key rule keeps
  // the old life from being reconnected.
  test.each<{ setting: string; move: (bravo: PersonaInput) => PersonaInput }>([
    { setting: 'working_directory', move: (bravo) => movedDirectory(bravo) },
    { setting: 'credentials_file', move: (bravo) => movedCredentials(bravo) },
  ])(', part, $setting moved: a server stopped between step 1 and the teardown of a destructive modify restarts with the key recorded, and the new declaration\'s bring-up is a reuse: the colliding reuse sends the old life, still live, through the live-row sequence, which ends in a reuse spawn, never a resume', async ({ move }) => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const gate = run.lifecycle.hold('teardown', bravoKey)
    const moved = move(bravo!)
    const { applying } = await confirmConfig(run, [alpha!, moved])
    await gate.entered
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: bravo!.working_directory })
    expectNoPostNoLeak(run)
    await run.stop()

    const restarted = await h.start(REAL_LAUNCH)

    expect(restarted.retiredKeys.isRecorded(bravoKey)).toBe(true)
    expect(readRetiredKeysRecord(h.stateDir)?.get(bravoKey)?.cause).toBe(RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY)
    expect(launchesOf(restarted, 'bravo')).toEqual([{ op: 'launch', key: bravoKey, via: 'start', action: 'sequence-waiting' }])
    await until(() => !restarted.sequenceRunning('bravo'))
    expect(instanceCallsSince(restarted, 'bravo', 0)).toEqual(['reuse-spawn ErrInstanceIdCollision', 'kill ok', 'reuse-spawn ok'])
    expect(lastSpawnOf(restarted, 'bravo')).toMatchObject({ id: personaInstanceId(bravoKey), reuse: true, cwd: moved.working_directory })
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: moved.working_directory })
    expect(markWrittenLines(restarted, bravoKey)).toHaveLength(1)
    expectNoPostNoLeak(restarted)

    // The stopped server's teardown, let go, is not part of the new server.
    gate.release()
    await applying
  })

  // the restart's sequence for bravo's old life ends in a
  // reuse spawn, held mid-call here; a destructive modify applied meanwhile
  // records bravo's key again (unmarked, so its step 1 writes nothing). The
  // reuse was decided before that recording, so its success sets no mark.
  test('a destructive modify of bravo, recorded with no mark, applied while its sequence\'s reuse spawn is in flight: the reuse succeeds with no mark set and answers spawned, with the in-flight line; the modify\'s bring-up then begins the new life and sets the mark', async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const bravoId = personaInstanceId(bravoKey)
    const gate = run.lifecycle.hold('teardown', bravoKey)
    const declared = movedCredentials(bravo!)
    const { applying } = await confirmConfig(run, [alpha!, declared])
    await gate.entered
    await run.stop()

    // install the hold before start, because extra provenance
    // reads can let the sequence reach reuse before startDetecting returns.
    const restarted = h.build(REAL_LAUNCH)
    let first = true
    const spawns = restarted.composition!.holdSpawns((id) => id === bravoId && first && !(first = false))
    expect(restarted.resolveStart().kind).toBe('applied')
    await restarted.controller.runStartBringUp()
    expect(restarted.startDetection()).toBe(true)
    expect(launchesOf(restarted, 'bravo')).toEqual([{ op: 'launch', key: bravoKey, via: 'start', action: 'sequence-waiting' }])
    await spawns.entered(bravoId)
    expect(restarted.retiredKeys.recordGeneration(bravoKey)).toBe(0)

    const teardown = restarted.lifecycle.hold('teardown', bravoKey)
    const { applying: modifying } = await confirmConfig(restarted, [alpha!, { ...movedDirectory(bravo!), credentials_file: declared.credentials_file }])
    await teardown.entered
    expect(restarted.retiredKeys.recordGeneration(bravoKey)).toBe(1)
    expect(restarted.retiredKeys.isMarked(bravoKey)).toBe(false)

    spawns.release(bravoId)
    await until(() => !restarted.sequenceRunning('bravo'))

    expect(instanceCallsSince(restarted, 'bravo', 0)).toEqual(['reuse-spawn ErrInstanceIdCollision', 'kill ok', 'reuse-spawn ok'])
    expect([restarted.retiredKeys.isRecorded(bravoKey), restarted.retiredKeys.isMarked(bravoKey)]).toEqual([true, false])
    expect(readRetiredKeysRecord(h.stateDir)?.get(bravoKey)?.newLifeBegunAt).toBeNull()
    expect(markWrittenLines(restarted, bravoKey)).toEqual([])
    expect(freshRetiredLines(restarted, 'bravo')).toEqual([])
    const inFlight = reuseRecordedInFlightLine(renderPersonaRef('bravo', bravoKey), REUSE_RECORDED_SINCE_RECORDED_AGAIN)
    expect(restarted.logs.filter((line) => line.startsWith('[slack] reuseSpawnForPersona: ') && line.includes(' was recorded as retired while '))).toEqual([inFlight])

    teardown.release()
    await modifying

    expect(launchesOf(restarted, 'bravo').at(-1)).toEqual({ op: 'launch', key: bravoKey, via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED })
    expect(markWrittenLines(restarted, bravoKey)).toHaveLength(1)
    expectNoPostNoLeak(restarted)

    // The stopped server's teardown, let go, is not part of the new server.
    gate.release()
    await applying
  })

  test('bring-up retries: a re-added retired persona whose bring-up first retries on its missing working directory comes up on the retry and launches by a reuse spawn of its id, never a resume', async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    await applyConfig(run, [alpha!])
    expect(h.rowOf('bravo')).toMatchObject({ state: 'ended', cwd: bravo!.working_directory })
    h.deleteWorkingDirectory(bravo!)
    const from = run.composition!.instanceCallsOf('bravo').length

    await applyConfig(run, [alpha!, withIndependentDestination(bravo!)])

    expect(run.bringUps.state(bravoKey)?.outcome).toBe('retrying')
    expect(instanceCallsSince(run, 'bravo', from)).toEqual([])
    expect(run.clock.pendingCount()).toBe(1)
    h.makeWorkingDirectory(bravo!)
    await run.clock.advance(3_600_000)

    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(launchesOf(run, 'bravo').at(-1)).toEqual({ op: 'launch', key: bravoKey, via: 'retry', action: SPAWN_ACTION_FRESH_RETIRED })
    expect(instanceCallsSince(run, 'bravo', from)).toEqual(['reuse-spawn ok'])
    expect(markWrittenLines(run, bravoKey)).toHaveLength(1)
    expect(run.clock.pendingCount()).toBe(0)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Step order
// ---------------------------------------------------------------------------

describe('step order: every teardown settles before any bring-up starts', () => {
  /** alpha, bravo and delta running; the change removes bravo and delta, rotates alpha's token and adds echo and foxtrot. */
  async function removeTwoAddTwo() {
    const { run, personas } = await running(['alpha', 'bravo', 'delta'])
    h.rotateCredentials(personas[0]!)
    const echo = h.persona('echo')
    const foxtrot = h.persona('foxtrot')
    h.materialize(echo, foxtrot)
    return { run, next: [personas[0]!, echo, foxtrot] }
  }

  test("with bravo's teardown held, delta's still runs and settles while no reconnect or bring-up starts; once bravo's is released alpha's reconnect runs and settles, then both bring-ups run, and reload-applied comes last", async () => {
    const { run, next } = await removeTwoAddTwo()
    const [alphaKey, bravoKey, deltaKey, echoKey, foxtrotKey] = keysOf('alpha', 'bravo', 'delta', 'echo', 'foxtrot')
    const gate = run.lifecycle.hold('teardown', bravoKey)

    const { applying } = await confirmConfig(run, next)
    await gate.entered
    await until(() => indexOf(run.lifecycle.timeline, { key: deltaKey, phase: 'settled' }) >= 0)
    // Give a premature step 5 every chance to start.
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))

    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: bravoKey, phase: 'start' },
      { op: 'teardown', key: deltaKey, phase: 'start' },
      { op: 'teardown', key: deltaKey, phase: 'settled' },
    ])
    expect(run.lifecycle.keys('bring-up').filter((k) => k === echoKey || k === foxtrotKey)).toEqual([])
    expect(run.lifecycle.keys('reconnect')).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])

    gate.release()
    await applying

    const timeline = run.lifecycle.timeline
    const firstBringUp = indexOf(timeline, { op: 'bring-up', phase: 'start' })
    // Step 4 between them: alpha's reconnect starts right after the last teardown settled and settles before any bring-up.
    expect(indexOf(timeline, { key: bravoKey, phase: 'settled' })).toBe(firstBringUp - 3)
    expect(timeline.slice(firstBringUp - 2, firstBringUp)).toEqual([
      { op: 'reconnect', key: alphaKey, phase: 'start' },
      { op: 'reconnect', key: alphaKey, phase: 'settled' },
    ])
    expect(run.lifecycle.of('reconnect')).toEqual([{ op: 'reconnect', key: alphaKey, via: 'apply', change: { kind: 'swapped' } }])
    expect(timeline.slice(firstBringUp).map((e) => [e.op, e.key, e.phase]).sort()).toEqual(
      [
        ['bring-up', echoKey, 'settled'],
        ['bring-up', echoKey, 'start'],
        ['bring-up', foxtrotKey, 'settled'],
        ['bring-up', foxtrotKey, 'start'],
      ].sort(),
    )
    expect(run.lifecycle.outcome(echoKey)).toBe('up')
    expect(run.lifecycle.outcome(foxtrotKey)).toBe('up')
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(run.logs.at(-1)).toStartWith(`[slack] ${RELOAD_APPLIED}: `)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// In-place updates (step 3)
// ---------------------------------------------------------------------------

/** Channel IDs no persona has at the start (`h.persona` assigns `C0RLD001`, `C0RLD002`, …). */
const EXTRA_CHANNEL = 'C0RLDEXTRA1'
const OTHER_CHANNEL = 'C0RLDEXTRA2'
/** DM contacts (`dm.contact`). */
const CONTACT = 'U0RLDCONTACT1'
const NEW_CONTACT = 'U0RLDCONTACT2'

/** The in-place settings whose change forgets the persona's cached DM conversation. */
const DM_DESTINATION_SETTINGS: readonly InPlaceSetting[] = ['permission_prompts', 'dm.enabled', 'dm.contact']

/** The channel `h.persona(name)` gives the persona (its own `all` channel and destination). */
function ownChannel(name: string): string {
  return h.persona(name).channels![0]!.id
}

/** Web API calls as `<method> <channel or users>`, in order. */
function callTargets(calls: readonly StubWebCall[]): string[] {
  return calls.map((c) => {
    const args = c.args as { channel?: string; users?: string }
    return `${c.method} ${args.channel ?? args.users ?? ''}`
  })
}

/** The persona's Web API calls made from `from` (a `callLog` length taken earlier) on. */
function callsSince(run: ReloadRun, name: string, from: number): string[] {
  return callTargets(run.stub(name).callLog.slice(from))
}

/** What the routing delivered to the persona from `from` (a `deliveries` length taken earlier) on, as `{chat_id, via}`. */
function deliveredSince(run: ReloadRun, name: string, from: number): Array<{ chat_id: string; via: string | undefined }> {
  return run.deliveries(name).slice(from).map(({ chat_id, via }) => ({ chat_id, via }))
}

/** Deliver `event` on the persona's socket and return what the routing delivered to it for that event. */
async function deliverTo(run: ReloadRun, name: string, event: Parameters<ReloadRun['deliver']>[1]) {
  const from = run.deliveries(name).length
  await run.deliver(name, event)
  return deliveredSince(run, name, from)
}

/** Raise a notice for the persona and return the Web API calls it made on the persona's stub. */
async function noticeCalls(run: ReloadRun, name: string): Promise<string[]> {
  const from = run.stub(name).callLog.length
  await run.notice(name, 'a server notice')
  return callsSince(run, name, from)
}

/** The start of the composition's in-place line for a persona and its changed settings. */
function inPlaceLineStart(name: string, settings: readonly InPlaceSetting[]): string {
  return `[slack] persona ${renderPersonaRef(name, h.key(name))}: updated in place (${settings.join(', ')})`
}

/** An MCP tool's posting-scope refusal naming the persona and `target`; its reason sentences are `tests/registry.test.ts`'s. */
function expectRefused(result: { isError: boolean; text: string }, name: string, target: string): void {
  expect(result.isError).toBe(true)
  expect(result.text).toStartWith(`Persona ${renderPersonaRef(name, h.key(name))} may not target ${JSON.stringify(target)}`)
}

/** One in-place row: bravo's settings before and after, as overrides over `h.persona('bravo')` given its own channel. */
interface InPlaceRow {
  label: string
  before: (own: string) => Partial<PersonaInput>
  after: (own: string) => Partial<PersonaInput>
  settings: InPlaceSetting[]
}

const IN_PLACE_ROWS: InPlaceRow[] = [
  {
    label: 'a channel added',
    before: () => ({}),
    after: (own) => ({ channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] }),
    settings: ['channels'],
  },
  {
    label: 'a channel turned off',
    before: (own) => ({ channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] }),
    after: (own) => ({ channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'off' }] }),
    settings: ['delivery'],
  },
  {
    label: "a channel's delivery flipped",
    before: () => ({}),
    after: (own) => ({ channels: [{ id: own, delivery: 'mentions' }] }),
    settings: ['delivery'],
  },
  {
    label: 'permission_prompts moved between two channels',
    before: (own) => ({ channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] }),
    after: (own) => ({
      channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }],
      permission_prompts: EXTRA_CHANNEL,
    }),
    settings: ['permission_prompts'],
  },
  {
    label: 'permission_prompts moved from a channel to dm',
    before: () => ({ dm: { enabled: true, contact: CONTACT } }),
    after: () => ({ dm: { enabled: true, contact: CONTACT }, permission_prompts: 'dm' }),
    settings: ['permission_prompts'],
  },
  {
    label: 'dm.contact changed',
    before: () => ({ dm: { enabled: true, contact: CONTACT }, permission_prompts: 'dm' }),
    after: () => ({ dm: { enabled: true, contact: NEW_CONTACT }, permission_prompts: 'dm' }),
    settings: ['dm.contact'],
  },
  {
    label: 'dm.enabled turned off',
    before: () => ({ dm: { enabled: true } }),
    after: () => ({}),
    settings: ['dm.enabled'],
  },
  {
    label: 'dm.enabled turned on',
    before: () => ({}),
    after: () => ({ dm: { enabled: true } }),
    settings: ['dm.enabled'],
  },
  {
    label: 'every in-place setting changed in one edit',
    before: () => ({}),
    after: (own) => ({
      channels: [{ id: own, delivery: 'mentions' }, { id: EXTRA_CHANNEL, delivery: 'all' }],
      dm: { enabled: true, contact: CONTACT },
      permission_prompts: 'dm',
    }),
    settings: ['channels', 'delivery', 'permission_prompts', 'dm.enabled', 'dm.contact'],
  },
]

describe('an in-place change keeps the instance (step 3, the in-place row)', () => {
  test.each(IN_PLACE_ROWS)('$label on bravo beside alpha records exactly one in-place update, for bravo, and nothing else: no teardown, bring-up, launch, agent-director call, socket close or re-validation, the same MCP session, and alpha untouched (real composition)', async ({ before, after, settings }) => {
    const own = ownChannel('bravo')
    const { run, personas } = await running(['alpha', ['bravo', before(own)]], REAL_WITH_SESSIONS)
    const [alpha] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const sessions = { alpha: run.session('alpha'), bravo: run.session('bravo') }
    const sides = { alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!, h.persona('bravo', after(own))])

    // One in-place update, for bravo, with the settings that changed; no other lifecycle call.
    expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key: bravoKey, via: 'apply', settings }])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'update-in-place', key: bravoKey, phase: 'start' },
      { op: 'update-in-place', key: bravoKey, phase: 'settled' },
    ])
    // The composition only forgets bravo's cached DM conversation, and only when a DM destination setting changed.
    const forgets = settings.some((s) => DM_DESTINATION_SETTINGS.includes(s))
    expect(run.composition!.calls).toEqual(forgets ? [['destinations.forget', bravoKey]] : [])
    // Its instance is kept: no agent-director call at all (no spawn, resume, kill, delete or send-keys).
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    // The same registered MCP session for both, still connected.
    expect(run.session('bravo')).toBe(sessions.bravo!)
    expect(run.session('alpha')).toBe(sessions.alpha!)
    expect(sessions.bravo!.connected).toBe(true)
    // No socket closed or reopened, no auth.test, no client built, no Web API call.
    expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
    expect(run.since(cp).slackBuilds).toBe(0)
    expect(run.since(cp).slackCalls).toEqual([])
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    // One in-place line, for bravo; nothing for alpha; no step failed.
    const personaLines = run.since(cp).logs.filter((l) => l.startsWith('[slack] persona '))
    expect(personaLines).toHaveLength(1)
    expect(personaLines[0]).toStartWith(`${inPlaceLineStart('bravo', settings)}; `)
    expect(run.since(cp).logs.filter((l) => l.includes(renderPersonaRef('alpha', alphaKey)))).toEqual([])
    expect(run.logsOf('reload')).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(run.appliedKeys()).toEqual([alphaKey, bravoKey])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

describe.each(['strict', 'open'] as const)('%s agent_delivery through real confirmation', channel_mode => {
  test.each<{ change: string; before: AgentDelivery; after: AgentDelivery }>([
    { change: 'Busy Send to Typed', before: 'busy_send', after: 'typed' },
    { change: 'Typed to Busy Send', before: 'typed', after: 'busy_send' },
  ])('$change keeps running identities and survives automatic persistence, CLI reads and restart', async ({ before, after }) => {
    const declaration = (value: AgentDelivery | undefined): Partial<PersonaInput> => value === undefined ? {} : { agent_delivery: value }
    const { run, personas: [alpha, bravo] } = await running(['alpha', ['bravo', declaration(before)]], {
      ...REAL_WITH_SESSIONS, top: { channel_mode },
    })
    const edited = [alpha!, h.persona('bravo', declaration(after))]
    const key = h.key('bravo')
    const rows = [alpha!, bravo!].map(persona => h.seedRow(persona, { state: 'waiting' }))
    const session = run.session('bravo')!
    const neighbourSession = run.session('alpha')!
    const identity = identityOf(run.stub('bravo'))
    const authority = run.controller.sharedChannels()!
    const incarnation = authority.incarnation(key)
    const client = run.connections.clientFor(key)
    const side = slackSideOf(run, 'bravo')
    const untouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()

    await previewConfig(run, edited, { channel_mode })
    expect(run.serverConfig()!.personas.find(p => p.key === key)!.agent_delivery).toBe(before)
    expectNoPostNoLeak(run)
    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.lifecycle.timeline).toEqual([])
    expect(run.composition!.calls).toEqual([])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect(run.composition!.agentDirectorCalls).toEqual([])
    expect(run.since(cp).slackBuilds).toBe(0)
    expect(run.since(cp).slackCalls).toEqual([])
    expect(slackSideOf(run, 'bravo')).toEqual(side)
    expect(run.session('bravo')).toBe(session)
    expect(session.connected).toBe(true)
    expect(run.session('alpha')).toBe(neighbourSession)
    expect(run.connections.clientFor(key)).toBe(client)
    expect(identityOf(run.stub('bravo'))).toEqual(identity)
    expect(authority.incarnation(key)).toBe(incarnation)
    expect(['alpha', 'bravo'].map(name => h.rowOf(name))).toEqual(rows)
    expect(run.bringUps.state(key)?.outcome).toBe('up')
    expect(run.serverConfig()!.personas.find(p => p.key === key)!.agent_delivery).toBe(after)
    untouched()
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)

    // Read all production projections; absence must remain absence, with no default.
    const recordedDeclaration = () => {
      const state = parseSharedChannelState(h.readRecord()!, h.paths.lastApplied, { home: h.home })!
      expect(state).toBeDefined()
      for (const raw of [state.source, state.applied]) {
        const entry = (raw.personas as Array<Record<string, unknown>>).find(p => p.name === 'bravo')!
        expect(Object.hasOwn(entry, 'agent_delivery')).toBe(after !== undefined)
        expect(entry.agent_delivery).toBe(after)
      }
      for (const config of [sharedAppliedConfig(state, h.paths.lastApplied, { home: h.home }),
        readAppliedPersonaConfig(h.paths.config, h.home)]) {
        const persona = config.personas.find(p => p.key === key)!
        expect(Object.hasOwn(persona, 'agent_delivery')).toBe(after !== undefined)
        expect(persona.agent_delivery).toBe(after)
      }
      return state
    }
    const confirmed = recordedDeclaration()
    // A subsequent real membership transaction rewrites the authority.
    const own = ownChannel('bravo')
    run.stub('bravo').script.inventory.push(membershipPage([own, EXTRA_CHANNEL]))
    run.membershipScanner.request(key)
    await run.membershipClock.runNext()
    const persisted = recordedDeclaration()
    expect(persisted.revision).toBeGreaterThan(confirmed.revision)
    expect(persisted.personas[key]!.membership[EXTRA_CHANNEL]?.member).toBe(true)
    if (channel_mode === 'open') {
      const result = await run.callTool('bravo', 'set_channel_delivery', deliveryAttempt('bridge-channel-choice', EXTRA_CHANNEL, 'mentions'), session)
      expect(result.isError).toBe(false)
      assertNoLeak(run.captured({ result }))
      const assigned = recordedDeclaration()
      expect(assigned.revision).toBeGreaterThan(persisted.revision)
      expect(authority.choice(key, EXTRA_CHANNEL)).toBe('mentions')
    }
    untouched()

    // Ordinary routing and MCP still use the original session/client/Conversation.
    expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: own })))
      .toEqual([{ chat_id: own, via: 'receive_all' }])
    const fetched = await run.callTool('bravo', 'fetch_messages', { channel: own }, session)
    expect(fetched.isError).toBe(false)
    assertNoLeak(run.captured({ fetched }))
    expect(run.deliveries('alpha')).toEqual([])
    expect(run.session('bravo')).toBe(session)
    expect(run.connections.clientFor(key)).toBe(client)
    expect(['alpha', 'bravo'].map(name => h.rowOf(name))).toEqual(rows)
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    untouched()
    expectNoPostNoLeak(run)

    // Differing editable declarations cannot override the confirmed record.
    h.writeConfig({ channel_mode, personas: [alpha!, bravo!] })
    recordedDeclaration()
    await run.stop()
    const restarted = await h.start()
    expect(restarted.outcome).toMatchObject({ kind: 'applied', source: 'record' })
    const restored = restarted.controller.applied()!.config.personas.find(p => p.key === key)!
    expect(Object.hasOwn(restored, 'agent_delivery')).toBe(after !== undefined)
    expect(restored.agent_delivery).toBe(after)
    recordedDeclaration()
    expectNoPostNoLeak(restarted)
    assertNoLeak(run.captured())
  })
})

test.each([
  { before: 'typed', after: 'busy_send', changeBack: false },
  { before: 'busy_send', after: 'typed', changeBack: false },
  { before: 'typed', after: 'busy_send', changeBack: true },
  { before: 'busy_send', after: 'typed', changeBack: true },
] as const)('$before to $after, change back=$changeBack: the next ordinary Launch resumes with the last confirmed delivery', async ({ before, after, changeBack }) => {
  const { run, personas: [alpha, bravo] } = await running([
    ['alpha', { agent_delivery: after }], ['bravo', { agent_delivery: before }],
  ], { ...REAL_LAUNCH, sessions: true })
  const key = h.key('bravo')
  const row = h.rowOf('bravo')!
  const session = run.session('bravo')!
  const side = slackSideOf(run, 'bravo')
  const untouched = watchUntouched(run, 'alpha')
  const cp = run.checkpoint()
  const adFrom = run.composition!.agentDirectorCalls.length
  const confirmed = { ...requireClaudePersona(bravo!), agent_delivery: after }
  await previewConfig(run, [alpha!, confirmed])
  expect(run.controller.applied()!.config.personas.find(p => p.key === key)!.agent_delivery).toBe(before)
  expectNoPostNoLeak(run)
  h.confirm()
  await run.ticks.tick()
  if (changeBack) await applyConfig(run, [alpha!, bravo!])
  const expected = changeBack ? before : after
  expect(run.since(cp).lifecycle).toEqual([])
  expect(adCallsSince(run, adFrom)).toEqual([])
  expect(run.composition!.calls).toEqual([])
  expect(run.since(cp).slackBuilds).toBe(0)
  expect(run.since(cp).slackCalls).toEqual([])
  expect(h.rowOf('bravo')).toEqual(row)
  expect(slackSideOf(run, 'bravo')).toEqual(side)
  expect(run.session('bravo')).toBe(session)
  expect(session.connected).toBe(true)
  expect(run.controller.applied()!.config.personas.find(p => p.key === key)!.agent_delivery).toBe(expected)
  const authority = parseSharedChannelState(h.readRecord()!, h.paths.lastApplied, { home: h.home })!
  for (const projection of [authority.source, authority.applied]) {
    expect((projection.personas as Array<Record<string, unknown>>).find(p => p.name === 'bravo')!.agent_delivery).toBe(expected)
  }
  untouched()

  // A later pending edit is deliberately opposite to the last confirmation.
  await previewConfig(run, [alpha!, { ...requireClaudePersona(bravo!), agent_delivery: expected === 'typed' ? 'busy_send' : 'typed' }])
  expectNoPostNoLeak(run)
  h.seedRow(bravo!, { state: 'ended' })
  const launchFrom = run.composition!.instanceCallsOf('bravo').length
  const resumeFrom = run.composition!.agentDirector.resumeCalls.length
  expect(await run.relaunch('bravo')).toBe(LAUNCH_RESUMED_UNREPORTED)
  expect(instanceCallsSince(run, 'bravo', launchFrom)).toEqual(['spawn ErrInstanceIdCollision', 'resume ok'])
  expect(run.composition!.agentDirector.resumeCalls.slice(resumeFrom)).toEqual([
    { instance_id: personaInstanceId(key), delivery: expected, ...(expected === 'busy_send' ? { send_mode: 'steer_turn' } : {}) },
  ])
  expect(run.composition!.agentDirector.spawnCalls.at(-1)).toMatchObject({
    instance_id: personaInstanceId(key), delivery: expected,
  })
  expect(h.rowOf('bravo')).toEqual(row)
  expect(slackSideOf(run, 'bravo')).toEqual(side)
  expect(run.session('bravo')).toBe(session)
  expect(run.retiredKeys.snapshot().entries.size).toBe(0)
  untouched()
  expectNoPostNoLeak(run)
})

test('one confirmation prepares every Bot with both agent_delivery values and no running-session effects', async () => {
  const { run, personas } = await running([['alpha', { agent_delivery: 'busy_send' }], ['bravo', { agent_delivery: 'typed' }]], REAL_WITH_SESSIONS)
  const names = personas.map(p => p.name)
  const sessions = names.map(name => run.session(name))
  const sides = names.map(name => slackSideOf(run, name))
  const values = ['typed', 'busy_send'] as const
  const cp = run.checkpoint()
  await applyConfig(run, personas.map((p, i) => ({ ...requireClaudePersona(p), agent_delivery: values[i]! })))
  expect(run.since(cp).lifecycle).toEqual([])
  expect(run.composition!.calls).toEqual([])
  expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
  expect(run.composition!.agentDirectorCalls).toEqual([])
  for (const [i, name] of names.entries()) expect(run.session(name)).toBe(sessions[i]!)
  expect(names.map(name => slackSideOf(run, name))).toEqual(sides)
  expect(run.appliedConfigs.at(-1)!.personas.map(p => p.agent_delivery)).toEqual([...values])
  const state = parseSharedChannelState(h.readRecord()!, h.paths.lastApplied, { home: h.home })!
  for (const raw of [state.source, state.applied]) {
    expect((raw.personas as Array<Record<string, unknown>>).map(p => p.agent_delivery)).toEqual([...values])
  }
  await expectNothingPendingAfter(run)
  expectNoPostNoLeak(run)
})

test('agent_delivery mixed with delivery retains the independent next-event effect and isolates the neighbour', async () => {
  const { run, personas: [alpha, bravo] } = await running(['alpha', ['bravo', { agent_delivery: 'typed' }]], REAL_WITH_SESSIONS)
  const own = ownChannel('bravo')
  const session = run.session('bravo')!
  const untouched = watchUntouched(run, 'alpha')
  expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: own }))).toEqual([{ chat_id: own, via: 'receive_all' }])
  expect(run.deliveries('alpha')).toEqual([])
  untouched()
  const side = slackSideOf(run, 'bravo')
  const cp = run.checkpoint()
  await applyConfig(run, [alpha!, { ...requireClaudePersona(bravo!), agent: 'claude', agent_delivery: 'busy_send', channels: [{ id: own, delivery: 'mentions' }] }])
  expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key: h.key('bravo'), via: 'apply', settings: ['delivery'] }])
  expect(slackSideOf(run, 'bravo')).toEqual(side)
  expect(run.composition!.calls).toEqual([])
  expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
  untouched()
  expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: own }))).toEqual([])
  expect(run.deliveries('alpha')).toEqual([])
  untouched()
  expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: own, text: mentionText(run.stub('bravo').identity.botUserId) })))
    .toEqual([{ chat_id: own, via: 'mention' }])
  expect(run.deliveries('alpha')).toEqual([])
  expect(run.session('bravo')).toBe(session)
  expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
  expect(run.composition!.calls).toEqual([])
  untouched()
  expectNoPostNoLeak(run)
})

test('a legacy raw bridge record is authoritative for startup and the read-only CLI resolver', async () => {
  const alpha = h.persona('alpha', { agent: 'claude' })
  h.materialize(alpha)
  const input = configOf(alpha)
  h.writeRecordBytes(JSON.stringify(input))
  const { agent, ...editable } = alpha
  h.writeConfig({ personas: [editable] })
  expect(readAppliedPersonaConfig(h.paths.config, h.home).personas[0]!.agent).toBe('claude')
  const run = await h.start()
  expect(run.outcome).toMatchObject({ kind: 'applied', source: 'record' })
  expect(run.controller.applied()!.config.personas[0]!.agent).toBe('claude')
  const state = parseSharedChannelState(h.readRecord()!, h.paths.lastApplied, { home: h.home })!
  expect(sharedAppliedConfig(state, h.paths.lastApplied, { home: h.home }).personas[0]!.agent).toBe('claude')
  expect(readAppliedPersonaConfig(h.paths.config, h.home).personas[0]!.agent).toBe('claude')
  expect(state.source).toEqual(input)
  expect(JSON.parse(h.readConfig()!.toString())).toEqual({ personas: [editable] })
  expectNoPostNoLeak(run)
})

test('legacy raw agent_delivery records remain authoritative for startup and the read-only CLI resolver', async () => {
  const personas = ['alpha', 'bravo'].map((name, i) => h.persona(name, { agent_delivery: i === 0 ? 'typed' : 'busy_send' }))
  h.materialize(...personas)
  h.writeRecordBytes(JSON.stringify(configOf(...personas)))
  h.writeConfigBytes(JSON.stringify({ personas: personas.map(({ agent_delivery, ...editable }) => editable) }))
  expect(readAppliedPersonaConfig(h.paths.config, h.home).personas.map(p => p.agent_delivery)).toEqual(['typed', 'busy_send'])
  const run = await h.start()
  expect(run.outcome).toMatchObject({ kind: 'applied', source: 'record' })
  expect(run.controller.applied()!.config.personas.map(p => p.agent_delivery)).toEqual(['typed', 'busy_send'])
  const state = parseSharedChannelState(h.readRecord()!, h.paths.lastApplied, { home: h.home })!
  expect(sharedAppliedConfig(state, h.paths.lastApplied, { home: h.home }).personas.map(p => p.agent_delivery)).toEqual(['typed', 'busy_send'])
  expect(readAppliedPersonaConfig(h.paths.config, h.home).personas.map(p => p.agent_delivery)).toEqual(['typed', 'busy_send'])
  expectNoPostNoLeak(run)
})

describe('routing, posting scope and destinations follow the new values from the next event or post (real composition)', () => {
  test(" channels: bravo gets events in its added channel and not in its disabled one (unclaimed-channel logged), and the reply tool refuses the removed channel naming bravo and it while posting to the added one", async () => {
    const own = ownChannel('bravo')
    const { run, personas } = await running(
      ['alpha', ['bravo', { channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] }]],
      REAL_WITH_SESSIONS,
    )
    const [alpha] = personas
    const bravoRef = renderPersonaRef('bravo', h.key('bravo'))
    // Before: the old channel is delivered and the new one is not, and the tools (the MCP server built now) allow the old one.
    expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: EXTRA_CHANNEL }))).toEqual([
      { chat_id: EXTRA_CHANNEL, via: 'receive_all' },
    ])
    expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: OTHER_CHANNEL }))).toEqual([])
    const allowedBefore = await run.callTool('bravo', 'reply', { reply_in: 'channel', chat_id: EXTRA_CHANNEL, text: 'to the old channel' })
    expect(allowedBefore.isError).toBe(false)

    await applyConfig(run, [alpha!, h.persona('bravo', { channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'off' }, { id: OTHER_CHANNEL, delivery: 'all' }] })])
    run.stub('bravo').script.inventory.push(membershipPage([own, EXTRA_CHANNEL, OTHER_CHANNEL]))
    run.membershipScanner.request(h.key('bravo')); await run.membershipClock.runNext()
    const cp = run.checkpoint()
    const bravoCalls = run.stub('bravo').callLog.length

    expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: OTHER_CHANNEL }))).toEqual([
      { chat_id: OTHER_CHANNEL, via: 'receive_all' },
    ])
    expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: EXTRA_CHANNEL }))).toEqual([])
    expect(run.deliveries('alpha')).toEqual([])
    const unclaimed = run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${UNCLAIMED_CHANNEL}: `))
    expect(unclaimed).toEqual([])
    // The explicitly off choice is retained, so it is a known channel that delivers nothing.
    expect(run.controller.applied()!.config.personas.find(p => p.key === h.key('bravo'))!.channels).toContainEqual({ id: EXTRA_CHANNEL, delivery: 'off' })

    const refused = await run.callTool('bravo', 'reply', { reply_in: 'channel', chat_id: EXTRA_CHANNEL, text: 'to the removed channel' })
    expectRefused(refused, 'bravo', EXTRA_CHANNEL)
    const posted = await run.callTool('bravo', 'reply', { reply_in: 'channel', chat_id: OTHER_CHANNEL, text: 'to the added channel' })
    expect(posted.isError).toBe(false)
    // The only posts since the apply: the one reply, in the added channel, on bravo's client.
    expect(callsSince(run, 'bravo', bravoCalls).filter((c) => c.startsWith('chat.postMessage'))).toEqual([
      `chat.postMessage ${OTHER_CHANNEL}`,
    ])
    expect(callTargets(run.slackPosts())).toEqual([`chat.postMessage ${EXTRA_CHANNEL}`, `chat.postMessage ${OTHER_CHANNEL}`])
    assertNoLeak(run.captured({ allowedBefore, refused, posted }))
  })

  test.each<{ from: 'all' | 'mentions'; to: 'all' | 'mentions' }>([
    { from: 'all', to: 'mentions' },
    { from: 'mentions', to: 'all' },
  ])('delivery: after bravo\'s channel goes from $from to $to, the next plain message is delivered or dropped by the new mode, and a mention is delivered', async ({ from, to }) => {
    const own = ownChannel('bravo')
    const { run, personas } = await running(['alpha', ['bravo', { channels: [{ id: own, delivery: from }] }]], REAL_WITH_SESSIONS)
    const plainExpected = (mode: 'all' | 'mentions') => (mode === 'all' ? [{ chat_id: own, via: 'receive_all' }] : [])
    expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: own }))).toEqual(plainExpected(from))

    await applyConfig(run, [personas[0]!, h.persona('bravo', { channels: [{ id: own, delivery: to }] })])

    expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: own }))).toEqual(plainExpected(to))
    const mention = makeChannelMessage({ channel: own, text: `${mentionText(run.stub('bravo').identity.botUserId)} are you there` })
    expect(await deliverTo(run, 'bravo', mention)).toEqual([{ chat_id: own, via: 'mention' }])
    expect(run.deliveries('alpha')).toEqual([])
    expectNoPostNoLeak(run)
  })

  test("delivery: after bravo's copy of a channel it shares with alpha goes from all to mentions, alpha's next plain message there arrives as receive_all, not receive_all_shared, though alpha itself was not updated", async () => {
    const shared = ownChannel('alpha')
    const bravoWith = (delivery: 'all' | 'mentions'): Partial<PersonaInput> => ({
      channels: [{ id: ownChannel('bravo'), delivery: 'all' }, { id: shared, delivery }],
    })
    const { run, personas } = await running(['alpha', ['bravo', bravoWith('all')]], REAL_WITH_SESSIONS)
    // Before: bravo also receives every message there, so alpha's delivery is shared.
    expect(await deliverTo(run, 'alpha', makeChannelMessage({ channel: shared }))).toEqual([
      { chat_id: shared, via: 'receive_all_shared' },
    ])
    const cp = run.checkpoint()

    await applyConfig(run, [personas[0]!, h.persona('bravo', bravoWith('mentions'))])

    // Only bravo was updated in place; alpha's own entry is unchanged.
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'update-in-place', key: h.key('bravo'), via: 'apply', settings: ['delivery'] },
    ])
    expect(await deliverTo(run, 'alpha', makeChannelMessage({ channel: shared }))).toEqual([
      { chat_id: shared, via: 'receive_all' },
    ])
    expect(run.deliveries('bravo')).toEqual([])
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; before: (own: string) => Partial<PersonaInput>; after: (own: string) => Partial<PersonaInput>; old: (own: string) => string[]; next: (own: string) => string[] }>([
    {
      label: 'another channel',
      before: (own) => ({ channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] }),
      after: (own) => ({ channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }], permission_prompts: EXTRA_CHANNEL }),
      old: (own) => [`chat.postMessage ${own}`],
      next: () => [`chat.postMessage ${EXTRA_CHANNEL}`],
    },
    {
      label: 'dm from a channel',
      before: () => ({ dm: { enabled: true, contact: CONTACT } }),
      after: () => ({ dm: { enabled: true, contact: CONTACT }, permission_prompts: 'dm' }),
      old: (own) => [`chat.postMessage ${own}`],
      next: () => [`conversations.open ${CONTACT}`, `chat.postMessage ${stubOpenedDmId(CONTACT)}`],
    },
    {
      label: 'a channel from dm',
      before: () => ({ dm: { enabled: true, contact: CONTACT }, permission_prompts: 'dm' }),
      after: (own) => ({ dm: { enabled: true, contact: CONTACT }, permission_prompts: own }),
      old: () => [`conversations.open ${CONTACT}`, `chat.postMessage ${stubOpenedDmId(CONTACT)}`],
      next: (own) => [`chat.postMessage ${own}`],
    },
  ])('permission_prompts: after bravo\'s destination moves to $label, the next notice posts to the new destination through bravo\'s client and nothing goes to the old one', async ({ before, after, old, next }) => {
    const own = ownChannel('bravo')
    const { run, personas } = await running(['alpha', ['bravo', before(own)]], REAL_WITH_SESSIONS)
    expect(await noticeCalls(run, 'bravo')).toEqual(old(own))

    await applyConfig(run, [personas[0]!, h.persona('bravo', after(own))])

    expect(await noticeCalls(run, 'bravo')).toEqual(next(own))
    expect(run.stub('alpha').callLog.map((c) => c.method)).toEqual(['auth.test', 'bots.info', 'users.conversations'])
    assertNoLeak(run.captured())
  })

  test("dm.contact: the apply opens no conversation; the next notice opens the DM with the new contact on bravo's client and posts there, never to the conversation cached for the old contact", async () => {
    const dmTo = (contact: string): Partial<PersonaInput> => ({ dm: { enabled: true, contact }, permission_prompts: 'dm' })
    const { run, personas } = await running(['alpha', ['bravo', dmTo(CONTACT)]], REAL_WITH_SESSIONS)
    const oldDm = stubOpenedDmId(CONTACT)
    const newDm = stubOpenedDmId(NEW_CONTACT)
    expect(newDm).not.toBe(oldDm)
    // Before: the first notice opens the old contact's DM, the second reuses it (cached).
    expect(await noticeCalls(run, 'bravo')).toEqual([`conversations.open ${CONTACT}`, `chat.postMessage ${oldDm}`])
    expect(await noticeCalls(run, 'bravo')).toEqual([`chat.postMessage ${oldDm}`])
    const cp = run.checkpoint()

    await applyConfig(run, [personas[0]!, h.persona('bravo', dmTo(NEW_CONTACT))])

    // The apply itself makes no Slack call: the DM is opened on the next post, not eagerly.
    expect(run.since(cp).slackCalls).toEqual([])
    expect(run.lifecycle.keys('update-in-place')).toEqual([h.key('bravo')])
    expect(await noticeCalls(run, 'bravo')).toEqual([`conversations.open ${NEW_CONTACT}`, `chat.postMessage ${newDm}`])
    expect(await noticeCalls(run, 'bravo')).toEqual([`chat.postMessage ${newDm}`])
    expect(run.stub('alpha').callLog.map((c) => c.method)).toEqual(['auth.test', 'bots.info', 'users.conversations'])
    assertNoLeak(run.captured())
  })

  test("permission_prompts: after bravo's destination moves from dm to a channel and back to dm, the next notice opens the DM again: an apply forgets the conversation cached before it", async () => {
    const own = ownChannel('bravo')
    const dmOn = { enabled: true, contact: CONTACT }
    const dm = stubOpenedDmId(CONTACT)
    const { run, personas } = await running(['alpha', ['bravo', { dm: dmOn, permission_prompts: 'dm' }]], { realLifecycle: true })
    // Before: the first notice opens the DM, the second reuses the cached conversation.
    expect(await noticeCalls(run, 'bravo')).toEqual([`conversations.open ${CONTACT}`, `chat.postMessage ${dm}`])
    expect(await noticeCalls(run, 'bravo')).toEqual([`chat.postMessage ${dm}`])

    await applyConfig(run, [personas[0]!, h.persona('bravo', { dm: dmOn, permission_prompts: own })])
    expect(await noticeCalls(run, 'bravo')).toEqual([`chat.postMessage ${own}`])
    await applyConfig(run, [personas[0]!, h.persona('bravo', { dm: dmOn, permission_prompts: 'dm' })])

    // Same contact, yet the conversation is opened again rather than taken from the cache.
    expect(await noticeCalls(run, 'bravo')).toEqual([`conversations.open ${CONTACT}`, `chat.postMessage ${dm}`])
    expect(run.lifecycle.keys('update-in-place')).toEqual(keysOf('bravo', 'bravo'))
    expect(run.stub('alpha').callLog.map((c) => c.method)).toEqual(['auth.test', 'bots.info'])
    assertNoLeak(run.captured())
  })

  test('dm.enabled off: a DM on bravo\'s connection is dropped with one persona-dm-dropped line naming bravo, and the reply tool refuses a DM conversation and a user ID with no conversations.open', async () => {
    const { run, personas } = await running(['alpha', ['bravo', { dm: { enabled: true, contact: CONTACT } }]], REAL_WITH_SESSIONS)
    const dm = makeDm().channel as string
    expect(await deliverTo(run, 'bravo', makeDm())).toEqual([{ chat_id: dm, via: 'dm' }])
    // Before: the tools (the MCP server built now) may reply in the DM.
    const allowedBefore = await run.callTool('bravo', 'reply', { reply_in: 'channel', chat_id: dm, text: 'in the DM, DMs on' })
    expect(allowedBefore.isError).toBe(false)

    await applyConfig(run, [personas[0]!, h.persona('bravo', { dm: { enabled: false, contact: CONTACT } })])
    const cp = run.checkpoint()
    const bravoCalls = run.stub('bravo').callLog.length

    expect(await deliverTo(run, 'bravo', makeDm())).toEqual([])
    const dropped = run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${PERSONA_DM_DROPPED}: `))
    expect(dropped).toHaveLength(1)
    expect(dropped[0]).toContain(renderPersonaRef('bravo', h.key('bravo')))
    const toDm = await run.callTool('bravo', 'reply', { reply_in: 'channel', chat_id: dm, text: 'in the DM' })
    const toUser = await run.callTool('bravo', 'reply', { reply_in: 'channel', chat_id: CONTACT, text: 'to the contact' })
    expectRefused(toDm, 'bravo', dm)
    expectRefused(toUser, 'bravo', CONTACT)
    // No Slack call on bravo's client since the apply: no open, no post.
    expect(callsSince(run, 'bravo', bravoCalls)).toEqual([])
    expect(callTargets(run.slackPosts())).toEqual([`chat.postMessage ${dm}`])
    assertNoLeak(run.captured({ allowedBefore, toDm, toUser }))
  })

  test('dm.enabled on: a DM on bravo\'s connection, dropped before the apply, is delivered after it with via "dm"', async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const dm = makeDm().channel as string
    expect(await deliverTo(run, 'bravo', makeDm())).toEqual([])
    expect(run.logsOf(PERSONA_DM_DROPPED)).toHaveLength(1)

    await applyConfig(run, [personas[0]!, h.persona('bravo', { dm: { enabled: true } })])

    expect(await deliverTo(run, 'bravo', makeDm())).toEqual([{ chat_id: dm, via: 'dm' }])
    expect(run.logsOf(PERSONA_DM_DROPPED)).toHaveLength(1)
    expect(run.deliveries('alpha')).toEqual([])
    expectNoPostNoLeak(run)
  })
})

describe('step order with teardowns, in-place updates and bring-ups (steps 2, 3 and 5)', () => {
  /** alpha, bravo and charlie running; the change removes charlie, adds a channel to bravo and adds delta. */
  async function removeModifyAdd() {
    const { run, personas } = await running(['alpha', 'bravo', 'charlie'])
    const own = ownChannel('bravo')
    const delta = h.persona('delta')
    h.materialize(delta)
    const bravo = h.persona('bravo', { channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] })
    return { run, next: [personas[0]!, bravo, delta] }
  }

  /** Yield event-loop turns so a premature next step would have started. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
  }

  test("with charlie's teardown held, bravo's in-place update does not start; with bravo's update held, delta's bring-up does not start; releasing each runs the next step, and reload-applied comes last", async () => {
    const { run, next } = await removeModifyAdd()
    const [bravoKey, charlieKey, deltaKey] = keysOf('bravo', 'charlie', 'delta')
    const teardown = run.lifecycle.hold('teardown', charlieKey)
    const update = run.lifecycle.hold('update-in-place', bravoKey)

    const { applying } = await confirmConfig(run, next)
    await teardown.entered
    await settle()
    expect(run.lifecycle.timeline).toEqual([{ op: 'teardown', key: charlieKey, phase: 'start' }])
    expect(run.lifecycle.keys('update-in-place')).toEqual([])

    teardown.release()
    await update.entered
    await settle()
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: charlieKey, phase: 'start' },
      { op: 'teardown', key: charlieKey, phase: 'settled' },
      { op: 'update-in-place', key: bravoKey, phase: 'start' },
    ])
    expect(run.lifecycle.keys('bring-up').filter((k) => k === deltaKey)).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])

    update.release()
    await applying

    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: charlieKey, phase: 'start' },
      { op: 'teardown', key: charlieKey, phase: 'settled' },
      { op: 'update-in-place', key: bravoKey, phase: 'start' },
      { op: 'update-in-place', key: bravoKey, phase: 'settled' },
      { op: 'bring-up', key: deltaKey, phase: 'start' },
      { op: 'bring-up', key: deltaKey, phase: 'settled' },
    ])
    expect(run.lifecycle.of('update-in-place')).toEqual([{ op: 'update-in-place', key: bravoKey, via: 'apply', settings: ['channels'] }])
    expect(run.lifecycle.outcome(deltaKey)).toBe('up')
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(run.logs.at(-1)).toStartWith(`[slack] ${RELOAD_APPLIED}: `)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test("a removal, an in-place change, a credentials rotation and an addition in one apply run as teardown, then in-place update, then reconnect, then bring-up; with alpha's reconnect held, delta's bring-up does not start", async () => {
    const { run, next } = await removeModifyAdd()
    const [alphaKey, bravoKey, charlieKey, deltaKey] = keysOf('alpha', 'bravo', 'charlie', 'delta')
    h.rotateCredentials(next[0]!)
    const reconnect = run.lifecycle.hold('reconnect', alphaKey)

    const { applying } = await confirmConfig(run, next)
    await reconnect.entered
    await settle()
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: charlieKey, phase: 'start' },
      { op: 'teardown', key: charlieKey, phase: 'settled' },
      { op: 'update-in-place', key: bravoKey, phase: 'start' },
      { op: 'update-in-place', key: bravoKey, phase: 'settled' },
      { op: 'reconnect', key: alphaKey, phase: 'start' },
    ])
    expect(run.lifecycle.keys('bring-up').filter((k) => k === deltaKey)).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])

    reconnect.release()
    await applying

    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: charlieKey, phase: 'start' },
      { op: 'teardown', key: charlieKey, phase: 'settled' },
      { op: 'update-in-place', key: bravoKey, phase: 'start' },
      { op: 'update-in-place', key: bravoKey, phase: 'settled' },
      { op: 'reconnect', key: alphaKey, phase: 'start' },
      { op: 'reconnect', key: alphaKey, phase: 'settled' },
      { op: 'bring-up', key: deltaKey, phase: 'start' },
      { op: 'bring-up', key: deltaKey, phase: 'settled' },
    ])
    expect(run.lifecycle.of('reconnect')).toEqual([{ op: 'reconnect', key: alphaKey, via: 'apply', change: { kind: 'swapped' } }])
    expect(run.lifecycle.outcome(deltaKey)).toBe('up')
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(run.logs.at(-1)).toStartWith(`[slack] ${RELOAD_APPLIED}: `)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  /**
   * alpha, bravo, charlie, delta, golf and hotel running; the change removes
   * bravo and delta (step 2), adds a channel to alpha and to charlie (step
   * 3), rotates golf's and hotel's tokens (step 4), and adds echo and foxtrot
   * (step 5): two personas in each step.
   */
  async function twoOfEach(opts: RunningOptions = {}) {
    const { run, personas } = await running(['alpha', 'bravo', 'charlie', 'delta', 'golf', 'hotel'], opts)
    const withExtra = (name: string, extra: string) =>
      h.persona(name, { channels: [{ id: ownChannel(name), delivery: 'all' }, { id: extra, delivery: 'all' }] })
    const [, , , , golf, hotel] = personas
    h.rotateCredentials(golf!)
    h.rotateCredentials(hotel!)
    const echo = h.persona('echo')
    const foxtrot = h.persona('foxtrot')
    h.materialize(echo, foxtrot)
    expect(personas.map((p) => p.name)).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'golf', 'hotel'])
    return { run, next: [withExtra('alpha', EXTRA_CHANNEL), withExtra('charlie', OTHER_CHANNEL), golf!, hotel!, echo, foxtrot] }
  }

  /** The apply step each timeline op belongs to, in step order. */
  const STEP_OF: Record<LifecycleTimelineEntry['op'], number> = { teardown: 2, 'update-in-place': 3, reconnect: 4, 'bring-up': 5 }

  // Each row fails the step's second persona, so the line must name the one that failed.
  // Either way the failure is one controller line with its message redacted, the step's
  // other persona still settles, every later step still runs, and the apply finishes.
  test.each<{ label: string; op: LifecycleTimelineEntry['op']; failing: string; step: string }>([
    { label: 'step 2', op: 'teardown', failing: 'delta', step: '2 (teardowns)' },
    { label: 'step 3', op: 'update-in-place', failing: 'charlie', step: '3 (in-place-updates)' },
    { label: 'step 4', op: 'reconnect', failing: 'hotel', step: '4 (credentials-reconnects)' },
    { label: 'step 5', op: 'bring-up', failing: 'foxtrot', step: '5 (bring-ups)' },
  ])("$label: when one $op rejects, it is logged once by the controller with its message redacted, the step's other persona still settles, the later steps still run, and the apply finishes, telling its settlement once every step has settled and before reload-applied", async ({ op, failing, step }) => {
    // How far the apply had got each time its settlement was told.
    const settledAt: Array<{ timeline: number; applied: number }> = []
    const { run, next } = await twoOfEach({
      onApplySettled: () => void settledAt.push({ timeline: run.lifecycle.timeline.length, applied: run.logsOf(RELOAD_APPLIED).length }),
    })
    const [alphaKey, bravoKey, charlieKey, deltaKey, echoKey, foxtrotKey, golfKey, hotelKey] = keysOf(
      'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel',
    )
    const failingKey = h.key(failing)
    // A failure whose message holds the sentinel inside a fake token and a Socket Mode
    // URL: the line keeps the message with both redacted.
    run.lifecycle.hold(op, failingKey).fail(new Error(`lifecycle op exploded ${sentinelInMessage('failure', APP_TOKEN_PREFIX)}`))

    await applyConfig(run, next)

    // Every entry of a step, start and end, comes before any entry of the next step; each call ended once.
    const timeline = run.lifecycle.timeline
    const steps = timeline.map((e) => STEP_OF[e.op])
    expect(steps).toEqual([...steps].sort((a, b) => a - b))
    const ended = (callOp: typeof op, key: string) => (callOp === op && key === failingKey ? 'rejected' : 'settled')
    const call = (callOp: typeof op, key: string) => [
      [callOp, key, 'start'],
      [callOp, key, ended(callOp, key)],
    ]
    expect(timeline.map((e) => [e.op, e.key, e.phase]).sort()).toEqual(
      [
        ...call('teardown', bravoKey),
        ...call('teardown', deltaKey),
        ...call('update-in-place', alphaKey),
        ...call('update-in-place', charlieKey),
        ...call('reconnect', golfKey),
        ...call('reconnect', hotelKey),
        ...call('bring-up', echoKey),
        ...call('bring-up', foxtrotKey),
      ].sort(),
    )
    expect(run.lifecycle.outcome(echoKey)).toBe('up')
    expect(run.lifecycle.outcome(foxtrotKey)).toBe(op === 'bring-up' ? undefined : 'up')
    const failed = run.logsOf('reload')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toStartWith(
      `[slack] reload: apply step ${step} failed for persona ${renderPersonaRef(failing, failingKey)}: Error`,
    )
    expect(failed[0]).toContain(`lifecycle op exploded ${REDACTED_SENTINEL_TAIL}`)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie', 'golf', 'hotel', 'echo', 'foxtrot'))
    // Told once, with every step's calls already ended (the rejected one included), before reload-applied.
    expect(settledAt).toEqual([{ timeline: timeline.length, applied: 0 }])
    expect(run.settledConfigs.map((c) => c.personas.map((p) => p.key))).toEqual([run.appliedKeys()!])
    expect(run.lifecycle.of('reconnect').find((r) => r.key === golfKey)!.change).toEqual({ kind: 'swapped' })
    if (op === 'reconnect') {
      // The rejected reconnect never ran, so hotel's change is pending again.
      await expectCredentialsPending(run, next[3]!)
    } else {
      await expectNothingPendingAfter(run)
    }
    expectNoPostNoLeak(run)
  })
})

describe('a persona that is not up is still updated in place, and nothing brings it up', () => {
  test.each<{ label: string; breakBravo: (bravo: PersonaInput) => void; outcome: PersonaBringUpOutcome }>([
    { label: 'retrying on a missing working directory', breakBravo: (bravo) => h.deleteWorkingDirectory(bravo), outcome: 'retrying' },
    { label: 'broken by a missing credentials file', breakBravo: (bravo) => h.deleteCredentials(bravo), outcome: 'broken' },
  ])('bravo $label, given a new channel, records one in-place update and no bring-up, teardown or retry reset; once up it routes by the new values (real composition)', async ({ breakBravo, outcome }) => {
    const own = ownChannel('bravo')
    const { run, personas } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS, ([, bravo]) => breakBravo(bravo!))
    const bravoKey = h.key('bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe(outcome)
    const pendingBefore = run.clock.pending()
    const cp = run.checkpoint()
    const edited = h.persona('bravo', { channels: [{ id: own, delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] })

    await applyConfig(run, [personas[0]!, edited])

    expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key: bravoKey, via: 'apply', settings: ['channels'] }])
    expect(run.composition!.calls).toEqual([])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    // Its retry (if any) is exactly as it was: not reset, cancelled or rescheduled.
    expect(run.clock.pending()).toEqual(pendingBefore)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe(outcome)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)

    if (outcome === 'retrying') {
      // Its pending re-check still fires on the fake clock and brings it up with no confirmation.
      h.makeWorkingDirectory(edited)
      const retry = run.checkpoint()
      await run.clock.runNext()
      expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
      expect(run.since(retry).lifecycle).toEqual([{ op: 'launch', key: bravoKey, via: 'retry' }])
      // The new connection must discover its memberships before routing.
      run.stub('bravo').script.inventory.splice(0, run.stub('bravo').script.inventory.length, membershipPage([own, EXTRA_CHANNEL]))
      await run.membershipClock.runNext()
      // Up, it routes by the new values: its added channel is delivered.
      expect(await deliverTo(run, 'bravo', makeChannelMessage({ channel: EXTRA_CHANNEL }))).toEqual([
        { chat_id: EXTRA_CHANNEL, via: 'receive_all' },
      ])
    } else {
      expect(pendingBefore).toEqual([])
    }
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test("permission_prompts: a notice raised while bravo retries on a missing working directory is held; after the apply moves its destination and the directory appears, the retry brings it up and the notice posts once, to the new destination, never the old (real composition)", async () => {
    const own = ownChannel('bravo')
    const channels = [{ id: own, delivery: 'all' as const }, { id: EXTRA_CHANNEL, delivery: 'all' as const }]
    const { run, personas } = await running(['alpha', ['bravo', { channels }]], { realLifecycle: true }, ([, bravo]) =>
      h.deleteWorkingDirectory(bravo!),
    )
    const bravoKey = h.key('bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe('retrying')
    // Raised before the apply: bravo has no validated client, so the notifier holds it.
    await run.notice('bravo', 'a notice raised before the apply')
    expect(run.slackPosts()).toEqual([])
    const edited = h.persona('bravo', { channels, permission_prompts: EXTRA_CHANNEL })

    await applyConfig(run, [personas[0]!, edited])

    expect(run.lifecycle.keys('update-in-place')).toEqual([bravoKey])
    expect(run.slackPosts()).toEqual([])
    // The directory appears; the pending retry brings bravo up and its up status flushes the held notice.
    h.makeWorkingDirectory(edited)
    await run.clock.runNext()
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    await until(() => run.slackPosts().length > 0)
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    const posts = run.slackPosts()
    expect(callTargets(posts)).toEqual([`chat.postMessage ${EXTRA_CHANNEL}`])
    expect(posts[0]!.args).toMatchObject({ text: expect.stringContaining('a notice raised before the apply') })
    // On bravo's own client.
    expect(run.stub('bravo').callLog.filter((c) => c.method === 'chat.postMessage')).toEqual(posts)
    assertNoLeak(run.captured())
  })
})

// ---------------------------------------------------------------------------
// Credentials changes (step 4, step 5's extra case and the
// credentials row reconnect partrecoveryapply part)
// ---------------------------------------------------------------------------

/** A persona's bot identity as the manager and a stub name it. */
function identityOf(stub: { identity: { botUserId: string; botId: string; teamId: string; appId?: string } }) {
  return { ...stub.identity }
}

/** The start of a preview's credentials line for `persona` (its wording is `tests/reload-preview.test.ts`'s). */
function credentialsLineStart(persona: PersonaInput): string {
  return `persona ${renderPersonaRef(persona.name, h.key(persona.name))}: credentials file ${JSON.stringify(persona.credentials_file)} changed`
}

/** The `persona-credentials-change-failed` lines naming `persona` at entry `index`, with its credentials path. */
function changeFailedLines(run: ReloadRun, persona: PersonaInput, index: number): string[] {
  const start = `[slack] ${PERSONA_CREDENTIALS_CHANGE_FAILED}: personas[${index}] ${renderPersonaRef(persona.name, h.key(persona.name))} path=${JSON.stringify(persona.credentials_file)}: `
  return run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED).filter((l) => l.startsWith(start))
}

/**
 * The change is pending again: the next check writes `config.json.pending`
 * with `persona`'s credentials line (checked for leaks while it exists).
 */
async function expectCredentialsPending(run: ReloadRun, persona: PersonaInput): Promise<void> {
  await run.ticks.tick()
  expect(h.pendingExists()).toBe(true)
  expect(h.pendingLines()!.filter((l) => l.startsWith(credentialsLineStart(persona)))).toHaveLength(1)
  assertNoLeak(run.captured())
}

/** The persona's socket activity from `from` (a `socketActivity` length taken earlier) on. */
function socketActivitySince(run: ReloadRun, name: string, from: number): string[] {
  return run.socketActivity(name).slice(from)
}

describe('a confirmed token rotation reconnects only that persona (step 4, the credentials row)', () => {
  test("bravo's token rotated in the same file and confirmed records exactly one reconnect for bravo: the new connection opens before the old closes, its identity comes from the new auth.test (another bot and app), its instance and MCP session are kept, and alpha gets no lifecycle call and no auth.test (real composition)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const [, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const oldLabel = h.credentialsLabel('bravo')
    const oldStub = run.stub('bravo')
    const oldIdentity = identityOf(oldStub)
    const sessions = { alpha: run.session('alpha'), bravo: run.session('bravo') }
    const alphaBefore = slackSideOf(run, 'alpha')
    const activityFrom = run.socketActivity('bravo').length
    const oldAuthTests = oldStub.calls.authTest.length

    const { tokens, label } = h.rotateCredentials(bravo!, { slack: { appId: 'A0ROTATED' } })
    const cp = run.checkpoint()
    await (await run.confirmPending()).applying

    // Only a reconnect, for bravo, and it swapped: no teardown, bring-up or launch.
    expect(run.since(cp).lifecycle).toEqual([{ op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'swapped' } }])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'reconnect', key: bravoKey, phase: 'start' },
      { op: 'reconnect', key: bravoKey, phase: 'settled' },
    ])
    expect(run.composition!.calls).toEqual([
      ['bringUps.changeCredentials', bravoKey],
      ['connections.reconnectCredentials', bravoKey],
      ['destinations.forget', bravoKey],
    ])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    // The new connection opened, then the old one closed.
    expect(socketActivitySince(run, 'bravo', activityFrom)).toEqual([
      `built ${label}`,
      `started ${label}`,
      `connected ${label}`,
      `discarded ${oldLabel}`,
      `disconnected ${oldLabel}`,
    ])
    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    // Every client built for the change took the new file's tokens; the identity is the new auth.test's.
    const newBuilds = run.slack.buildsOf(bravoKey).filter((b) => b.credentials === label)
    expect(newBuilds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
    for (const build of newBuilds) expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    expect(run.credentialsStub('bravo', label).calls.authTest).toHaveLength(1)
    expect(oldStub.calls.authTest).toHaveLength(oldAuthTests)
    const newIdentity = identityOf(run.credentialsStub('bravo', label))
    expect(newIdentity.botUserId).not.toBe(oldIdentity.botUserId)
    expect(newIdentity.botId).not.toBe(oldIdentity.botId)
    expect(run.connections.manager.identity(bravoKey)).toEqual(newIdentity)
    // Instance and conversation kept: the same MCP session, still up and admitted.
    expect(run.session('bravo')).toBe(sessions.bravo!)
    expect(run.session('alpha')).toBe(sessions.alpha!)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.isUp('bravo')).toBe(true)
    // Its next event arrives on the new connection, and the new client names the author.
    const own = ownChannel('bravo')
    run.credentialsStub('bravo', label).script.inventory.push(membershipPage([own]))
    await run.membershipClock.runNext()
    const usersInfoFrom = run.credentialsStub('bravo', label).calls.usersInfo.length
    await run.credentialsStub('bravo', label).socket.deliver(makeChannelMessage({ channel: own }))
    expect(deliveredSince(run, 'bravo', 0)).toEqual([{ chat_id: own, via: 'receive_all' }])
    expect(run.credentialsStub('bravo', label).calls.usersInfo).toHaveLength(usersInfoFrom + 1)
    // alpha: nothing at all.
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(slackSideOf(run, 'alpha')).toEqual(alphaBefore)
    expect(run.since(cp).logs.filter((l) => l.includes(renderPersonaRef('alpha', alphaKey)))).toEqual([])
    // The held content is the new file's, so nothing is left pending.
    expect(run.bringUps.credentialsDigest(bravoKey)).toBe(h.credentialsDigestOf(bravo!))
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
    expect(run.logsOf('reload')).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; slack?: StubSlackOptions; swapped: boolean }>([
    { label: 'succeeds', swapped: true },
    { label: 'is refused by Slack', slack: SLACK_AUTH_REJECTED, swapped: false },
  ])("the DM-destination cache: after bravo's credentials change $label, its next notice to its dm destination opens the conversation again through the new client, or reuses the cached one on the old client when the change failed (real composition)", async ({ slack, swapped }) => {
    const dmTo: Partial<PersonaInput> = { dm: { enabled: true, contact: CONTACT }, permission_prompts: 'dm' }
    const { run, personas } = await running(['alpha', ['bravo', dmTo]], { realLifecycle: true })
    const bravoKey = h.key('bravo')
    const dm = stubOpenedDmId(CONTACT)
    // Before: the first notice opens the DM on the old client, which caches it.
    expect(await noticeCalls(run, 'bravo')).toEqual([`conversations.open ${CONTACT}`, `chat.postMessage ${dm}`])
    const oldFrom = run.stub('bravo').callLog.length
    const { label } = h.rotateCredentials(personas[1]!, { slack })

    await (await run.confirmPending()).applying
    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: swapped ? { kind: 'swapped' } : { kind: 'failed', cause: expect.any(String) } },
    ])
    expect(run.composition!.calls.filter(([member]) => member === 'destinations.forget')).toEqual(
      swapped ? [['destinations.forget', bravoKey]] : [],
    )
    await run.notice('bravo', 'after the change')

    const newCalls = callTargets(run.credentialsStub('bravo', label).callLog.filter((c) => c.method !== 'auth.test'))
    if (swapped) {
      expect(newCalls).toEqual([`conversations.open ${CONTACT}`, `chat.postMessage ${dm}`])
      expect(callsSince(run, 'bravo', oldFrom)).toEqual([])
    } else {
      expect(newCalls).toEqual([])
      expect(callsSince(run, 'bravo', oldFrom)).toEqual([`chat.postMessage ${dm}`])
    }
    expect(run.stub('alpha').callLog.map((c) => c.method)).toEqual(['auth.test', 'bots.info'])
    assertNoLeak(run.captured())
  })

  test("a reconnect whose start() never settles holds the apply at step 4 until 10 s on the fake clock, while alpha keeps delivering its events; then it is abandoned, the old connection stays open and in use, the reconnect retries (complete for step order), step 5 then brings up the persona added in the same apply, alpha gets no lifecycle call and its Slack side is untouched, and a later tick detects and previews a further edit", async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const [alpha, bravo] = personas
    const [bravoKey, deltaKey] = keysOf('bravo', 'delta')
    run.registerSession('alpha')
    run.stub('alpha').script.inventory.push(membershipPage([ownChannel('alpha')]))
    await run.membershipClock.runNext()
    const oldLabel = h.credentialsLabel('bravo')
    const oldIdentity = identityOf(run.stub('bravo'))
    const { label } = h.rotateCredentials(bravo!, { slack: { connect: [{ kind: 'open-never-answers' }] } })
    const delta = h.persona('delta')
    h.materialize(delta)
    h.writeConfig(configOf(alpha!, bravo!, delta))
    const activityFrom = run.socketActivity('bravo').length
    const t0 = run.clock.now()
    const alphaUntouched = watchUntouched(run, 'alpha')

    const { applying } = await run.confirmPending()
    await until(() => run.socketActivity('bravo').includes(`started ${label}`))
    // Just short of the bound: still at step 4, so step 5 has not started.
    await run.clock.advanceTo(t0 + 9_999)
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    expect(run.lifecycle.timeline).toEqual([{ op: 'reconnect', key: bravoKey, phase: 'start' }])
    expect(run.lifecycle.keys('bring-up').filter((k) => k === deltaKey)).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])
    // Nothing of bravo's hang reaches alpha: untouched so far, and its next event is delivered while step 4 still holds.
    alphaUntouched()
    expect(await deliverTo(run, 'alpha', makeChannelMessage({ channel: ownChannel('alpha') }))).toEqual([
      { chat_id: ownChannel('alpha'), via: 'receive_all' },
    ])
    expect(run.lifecycle.timeline).toEqual([{ op: 'reconnect', key: bravoKey, phase: 'start' }])
    // The delivery's one users.info call is alpha's only Slack call; watch again from here.
    const alphaStillUntouched = watchUntouched(run, 'alpha')

    // At 10 s the attempt is abandoned; the reconnect is left retrying, and the apply moves on.
    await run.clock.advanceTo(t0 + 10_000)
    await applying

    expect(run.lifecycle.timeline).toEqual([
      { op: 'reconnect', key: bravoKey, phase: 'start' },
      { op: 'reconnect', key: bravoKey, phase: 'settled' },
      { op: 'bring-up', key: deltaKey, phase: 'start' },
      { op: 'bring-up', key: deltaKey, phase: 'settled' },
    ])
    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'retrying', connection: 'kept' } },
    ])
    expect(run.lifecycle.outcome(deltaKey)).toBe('up')
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    // The old connection stays open and in use: never closed, same identity, its client posts.
    const activity = socketActivitySince(run, 'bravo', activityFrom)
    expect(activity).not.toContain(`connected ${label}`)
    expect(activity.filter((a) => a.endsWith(` ${oldLabel}`))).toEqual([])
    expect(run.stub('bravo').socket.disconnectCalls).toBe(0)
    expect(run.connections.manager.status(bravoKey)?.state).toBe('up')
    expect(run.connections.manager.identity(bravoKey)).toEqual(oldIdentity)
    expect(run.currentStub('bravo')).toBe(run.stub('bravo'))
    expect(await noticeCalls(run, 'bravo')).toEqual([`chat.postMessage ${ownChannel('bravo')}`])
    // Its next attempt is due on the backoff's first step.
    expect(run.clock.pending().map((t) => t.dueAt)).toContain(t0 + 15_000)
    alphaStillUntouched()

    // Later ticks run: nothing is pending (the confirmed content is held), and a further edit is previewed.
    await run.ticks.tick()
    expect(h.pendingExists()).toBe(false)
    h.writeConfig(configOf(h.persona('alpha', { channels: [{ id: ownChannel('alpha'), delivery: 'mentions' }] }), bravo!, delta))
    await run.ticks.tick()
    expect(h.pendingHeader()).toStartWith('A configuration change is pending; nothing has been applied. ')
    expect(h.pendingHeader()).toContain('1 modified in place')
    assertNoLeak(run.captured())
  })

  test.each<{ label: string; spoil: (bravo: PersonaInput) => void }>([
    { label: 'missing', spoil: (bravo) => h.deleteCredentials(bravo) },
    { label: 'unreadable (a directory at its path)', spoil: (bravo) => h.makeCredentialsUnreadable(bravo) },
    { label: 'locally invalid (no bot_token)', spoil: (bravo) => void h.writeCredentialsContent(bravo, { bot_token: undefined }) },
    { label: 'refused by Slack', spoil: (bravo) => void h.rotateCredentials(bravo, { slack: SLACK_AUTH_REJECTED }) },
  ])("a confirmed credentials file that is $label keeps bravo's old connection, logs one persona-credentials-change-failed line naming bravo, its entry and path, and stays pending, while alpha's in-place change in the same apply is applied", async ({ spoil }) => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const [, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const oldIdentity = identityOf(run.stub('bravo'))
    const alphaEdited = h.persona('alpha', { channels: [{ id: ownChannel('alpha'), delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] })
    spoil(bravo!)
    h.writeConfig(configOf(alphaEdited, bravo!))
    const cp = run.checkpoint()

    await (await run.confirmPending()).applying

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'update-in-place', key: alphaKey, via: 'apply', settings: ['channels'] },
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'failed', cause: expect.any(String) } },
    ])
    // The old connection stays: never closed, same identity, still up.
    expect(run.stub('bravo').socket.disconnectCalls).toBe(0)
    expect(run.currentStub('bravo')).toBe(run.stub('bravo'))
    expect(run.connections.manager.identity(bravoKey)).toEqual(oldIdentity)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    // One failed-change line, for bravo, naming its entry and credentials path.
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toHaveLength(1)
    expect(changeFailedLines(run, bravo!, 1)).toHaveLength(1)
    // alpha's change was applied.
    expect(run.appliedConfigs.at(-1)!.personas.find((p) => p.key === alphaKey)!.channels.map((c) => c.id)).toEqual([
      ownChannel('alpha'),
      EXTRA_CHANNEL,
    ])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    // The credentials change is pending again.
    await expectCredentialsPending(run, bravo!)
    expect(run.slackPosts()).toEqual([])
  })

  test.each<{ label: string; later: WebApiOutcome; swaps: boolean }>([
    { label: 'answers', later: { kind: 'ok' }, swaps: true },
    { label: 'refuses the new token', later: { kind: 'platform', error: 'invalid_auth' }, swaps: false },
  ])("Slack unreachable for bravo's new file: the old connection stays while the new one retries on the backoff and nothing is pending; when a later attempt $label, the swap completes or the change fails and is pending again, and alpha gets no lifecycle call and its Slack side is untouched", async ({ later, swaps }) => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const [, bravo] = personas
    const bravoKey = h.key('bravo')
    const oldIdentity = identityOf(run.stub('bravo'))
    const oldDigest = run.bringUps.credentialsDigest(bravoKey)
    const { label } = h.rotateCredentials(bravo!, { slack: { authTest: [{ kind: 'network' }, later] } })
    const newStub = run.credentialsStub('bravo', label)
    const t0 = run.clock.now()
    const alphaUntouched = watchUntouched(run, 'alpha')

    await (await run.confirmPending()).applying

    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'retrying', connection: 'kept' } },
    ])
    expect(run.currentStub('bravo')).toBe(run.stub('bravo'))
    expect(run.connections.manager.identity(bravoKey)).toEqual(oldIdentity)
    expect(run.clock.pending().map((t) => t.dueAt)).toEqual([t0 + 5_000])
    // The confirmed content is held while it retries, so the change is not left pending.
    await run.ticks.tick()
    expect(h.pendingExists()).toBe(false)
    expect(run.bringUps.credentialsDigest(bravoKey)).toBe(h.credentialsDigestOf(bravo!))

    await run.clock.advanceTo(t0 + 5_000)
    expect(newStub.calls.authTest).toHaveLength(2)

    if (swaps) {
      expect(run.currentStub('bravo')).toBe(newStub)
      expect(run.connections.manager.identity(bravoKey)).toEqual(identityOf(newStub))
      expect(run.stub('bravo').socket.disconnectCalls).toBe(1)
      expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
      await run.ticks.tick()
      expect(h.pendingExists()).toBe(false)
    } else {
      expect(run.currentStub('bravo')).toBe(run.stub('bravo'))
      expect(run.connections.manager.identity(bravoKey)).toEqual(oldIdentity)
      expect(run.stub('bravo').socket.disconnectCalls).toBe(0)
      expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
      expect(changeFailedLines(run, bravo!, 1)).toHaveLength(1)
      expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toHaveLength(1)
      expect(run.bringUps.credentialsDigest(bravoKey)).toBe(oldDigest)
      await expectCredentialsPending(run, bravo!)
    }
    expect(run.lifecycle.of('bring-up').filter((r) => r.via === 'apply')).toEqual([])
    alphaUntouched()
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; opts: RunningOptions; prepare: (personas: PersonaInput[]) => void; bringBack: (run: ReloadRun, bravo: PersonaInput) => Promise<unknown> }>([
    {
      label: 'Slack-unreachable',
      opts: { slack: { bravo: SLACK_UNREACHABLE } },
      prepare: () => undefined,
      bringBack: (run) => run.clock.runNext(),
    },
    {
      label: 'directory-broken',
      opts: {},
      prepare: ([, bravo]) => h.deleteWorkingDirectory(bravo!),
      bringBack: (run, bravo) => {
        h.makeWorkingDirectory(bravo)
        return run.clock.runNext()
      },
    },
  ])('bravo retrying ($label) whose credentials change is confirmed retries with the new content: once it comes up, every client it builds has the new tokens, and alpha gets no lifecycle call and its Slack side is untouched', async ({ opts, prepare, bringBack }) => {
    const { run, personas } = await running(['alpha', 'bravo'], opts, prepare)
    const [, bravo] = personas
    const bravoKey = h.key('bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe('retrying')
    const oldTokens = h.tokens('bravo')
    const oldAuthTests = run.stub('bravo').calls.authTest.length
    const buildsFrom = run.slack.buildsOf(bravoKey).length
    const alphaUntouched = watchUntouched(run, 'alpha')
    const { tokens, label } = h.rotateCredentials(bravo!)

    await (await run.confirmPending()).applying

    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'retrying', connection: 'none' } },
    ])
    expect(run.bringUps.credentialsDigest(bravoKey)).toBe(h.credentialsDigestOf(bravo!))
    const cp = run.checkpoint()
    await bringBack(run, bravo!)

    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.since(cp).lifecycle).toEqual([{ op: 'launch', key: bravoKey, via: 'retry' }])
    expect(run.connections.manager.identity(bravoKey)).toEqual(identityOf(run.credentialsStub('bravo', label)))
    const builds = run.slack.buildsOf(bravoKey).slice(buildsFrom)
    expect(builds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
    for (const build of builds) {
      expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
      expect(build.hasToken(oldTokens.appToken) || build.hasToken(oldTokens.botToken)).toBe(false)
    }
    expect(run.stub('bravo').calls.authTest).toHaveLength(oldAuthTests)
    alphaUntouched()
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test('a later confirmed removal of bravo, whose reconnect is still retrying, cancels the reconnect: no further auth.test or start() for it on the fake clock, and alpha gets no lifecycle call from either apply and its Slack side is untouched', async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const alphaUntouched = watchUntouched(run, 'alpha')
    const { label } = h.rotateCredentials(bravo!, { slack: { connect: Array.from({ length: 50 }, () => ({ kind: 'network' as const })) } })
    const newStub = run.credentialsStub('bravo', label)
    await (await run.confirmPending()).applying
    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'retrying', connection: 'kept' } },
    ])
    await run.clock.runNext()
    expect(newStub.calls.authTest).toHaveLength(2)

    await applyConfig(run, [alpha!])
    expect(run.lifecycle.keys('teardown')).toEqual([bravoKey])
    // Its next attempt's timer went with it.
    expect(run.clock.pendingCount()).toBe(0)
    const authTests = newStub.calls.authTest.length
    const starts = newStub.sockets.map((s) => s.startCalls)
    const cp = run.checkpoint()
    await run.clock.advance(3_600_000)

    expect(newStub.calls.authTest).toHaveLength(authTests)
    expect(newStub.sockets.map((s) => s.startCalls)).toEqual(starts)
    expect(run.since(cp).slackBuilds).toBe(0)
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.clock.pendingCount()).toBe(0)
    alphaUntouched()
    expectNoPostNoLeak(run)
  })

  test("bravo's old connection's reopen is refused while its confirmed reconnect retries: it stops being up, its MCP session dropped and its instance kept; when the reconnect later succeeds it comes up with no second confirmation and is launched again, while alpha gets no lifecycle or dependency call, keeps its session and its Slack side is untouched (real composition)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const [, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const alphaSession = run.session('alpha')
    const alphaUntouched = watchUntouched(run, 'alpha')
    const { label } = h.rotateCredentials(bravo!, { slack: { authTest: [{ kind: 'network' }] } })
    await (await run.confirmPending()).applying
    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'retrying', connection: 'kept' } },
    ])
    const ticksRun = run.ticks.ticksRun

    await run.refuseReopen('bravo')

    expect(run.bringUps.state(bravoKey)?.outcome).toBe('broken')
    expect(run.isUp('bravo')).toBe(false)
    expect(run.session('bravo')).toBeUndefined()
    expect(run.admitSession('bravo').kind).toBe('not-up')
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    const cp = run.checkpoint()

    // The pending reconnect's next attempt succeeds.
    await run.clock.runNext()

    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.isUp('bravo')).toBe(true)
    expect(run.since(cp).lifecycle).toEqual([{ op: 'launch', key: bravoKey, via: 'retry' }])
    // No kill, delete or fresh start of its instance: the launch reaches it.
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect(run.admitSession('bravo').kind).toBe('admitted')
    // No second confirmation: no tick ran, nothing is pending.
    expect(run.ticks.ticksRun).toBe(ticksRun)
    await run.ticks.tick()
    expect(h.pendingExists()).toBe(false)
    // alpha: nothing.
    alphaUntouched()
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(run.session('alpha')).toBe(alphaSession!)
    expect(run.isUp('alpha')).toBe(true)
    expectNoPostNoLeak(run)
  })
})

describe("step 5 brings up a credentials-broken persona whose credentials changed (step 5's recovery)", () => {
  interface RecoveryRow {
    label: string
    opts: RunningOptions
    prepare: (personas: PersonaInput[]) => void
    /** Break bravo after the start (before the change), if the row does. */
    breakRunning?: (run: ReloadRun) => Promise<void>
  }

  const RECOVERY_ROWS: RecoveryRow[] = [
    {
      label: 'broken at start by a missing credentials file, then created',
      opts: REAL_WITH_SESSIONS,
      prepare: ([, bravo]) => h.deleteCredentials(bravo!),
    },
    {
      label: 'broken at start by locally invalid content, then fixed',
      opts: REAL_WITH_SESSIONS,
      prepare: ([, bravo]) => void h.writeCredentialsContent(bravo!, { bot_token: undefined }),
    },
    {
      label: 'broken at start by Slack refusing its token',
      opts: { ...REAL_WITH_SESSIONS, slack: { bravo: SLACK_AUTH_REJECTED } },
      prepare: () => undefined,
    },
    {
      label: 'revoked while running (a refused reopen)',
      opts: REAL_WITH_SESSIONS,
      prepare: () => undefined,
      breakRunning: (run) => run.refuseReopen('bravo'),
    },
  ]

  // The agent-director stub holds no row for bravo, and the harness only
  // records a launch: these rows show the recovery makes no agent-director
  // call (no kill or delete) and asks for a launch, not what the launch does
  // with an existing row.
  test.each(RECOVERY_ROWS)('bravo $label: a confirmed good file brings it up at step 5 as a recovery (no reconnect), with the new tokens, no agent-director call and a launch recorded, its MCP registration accepted again, and alpha untouched (real composition)', async ({ opts, prepare, breakRunning }) => {
    const { run, personas } = await running(['alpha', 'bravo'], opts, prepare)
    const [, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    if (breakRunning !== undefined) await breakRunning(run)
    const checkBinding = keepHandoff(run, bravoKey)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('broken')
    const alphaBefore = slackSideOf(run, 'alpha')
    const { tokens, label } = h.rotateCredentials(bravo!)
    const cp = run.checkpoint()

    await (await run.confirmPending()).applying

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'bring-up', key: bravoKey, via: 'apply', recovery: true, result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply' },
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'bring-up', key: bravoKey, phase: 'start' },
      { op: 'bring-up', key: bravoKey, phase: 'settled' },
    ])
    checkBinding()
    // Its leftover state is cleared first, then the same bring-up and a recorded launch; no agent-director call (no kill or delete).
    expect(run.composition!.calls).toEqual([
      ['bringUps.cancel', bravoKey],
      ['connections.stop', bravoKey],
      ['destinations.forget', bravoKey],
      ['storageCheck', bravoKey],
      ['bringUps.bringUp', bravoKey],
      ['launch', bravoKey],
    ])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    // Up with the new file's tokens, on the new set's clients.
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    const builds = run.slack.buildsOf(bravoKey).filter((b) => b.credentials === label)
    expect(builds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
    for (const build of builds) expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    expect(run.isUp('bravo')).toBe(true)
    expect(run.admitSession('bravo').kind).toBe('admitted')
    // alpha: nothing.
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(slackSideOf(run, 'alpha')).toEqual(alphaBefore)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test("bravo, up when the apply's plan was built (a reconnect), is revoked while step 2 runs; step 4 re-checks it at step time and leaves it, and step 5 brings it up as a recovery with the new tokens (real composition)", async () => {
    const { run, personas } = await running(['alpha', 'bravo', 'charlie'], REAL_WITH_SESSIONS)
    const [alpha, bravo] = personas
    const [bravoKey, charlieKey] = keysOf('bravo', 'charlie')
    const { tokens, label } = h.rotateCredentials(bravo!)
    const teardown = run.lifecycle.hold('teardown', charlieKey)
    const cp = run.checkpoint()

    // Up when the applying check builds its plan, so the plan lists bravo for a reconnect.
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    const { applying } = await confirmConfig(run, [alpha!, bravo!])
    await teardown.entered
    await run.refuseReopen('bravo')
    teardown.release()
    await applying

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: charlieKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', recovery: true, result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply' },
    ])
    expect(run.lifecycle.keys('reconnect')).toEqual([])
    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    for (const build of run.slack.buildsOf(bravoKey).filter((b) => b.credentials === label)) {
      expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    }
    expect(run.isUp('bravo')).toBe(true)
    expect(run.admitSession('bravo').kind).toBe('admitted')
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test("The current rule, at the reconnect itself: bravo, up when step 4 chose it for a reconnect, is revoked by a Web API call while that reconnect waits to start; the reconnect finds it credentials-broken and leaves it, and step 5 brings it up as a recovery with the new tokens (real composition)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const { tokens, label } = h.rotateCredentials(personas[1]!)
    const reconnect = run.lifecycle.hold('reconnect', bravoKey)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()

    const { applying } = await run.confirmPending()
    // Step 4 chose bravo (up at its filter) and its reconnect is recorded, its body not yet run.
    await reconnect.entered
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    // Now bravo's bot token is revoked, and its next Web API call (a tool call) finds it so: credentials-broken.
    run.revokeBotToken('bravo')
    // The tool handler's failure line goes to console.error: captured for the leak check, not printed.
    const consoleLines: string[] = []
    const consoleSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => void consoleLines.push(args.map(String).join(' ')))
    let refused: { isError: boolean; text: string }
    try {
      refused = await run.callTool('bravo', 'react', { chat_id: ownChannel('bravo'), message_id: '1700000000.000100', emoji: 'eyes' })
    } finally {
      consoleSpy.mockRestore()
    }
    expect(refused.isError).toBe(true)
    expect(consoleLines).toHaveLength(1)
    expect(isCredentialsBroken(run.bringUps.state(bravoKey))).toBe(true)
    reconnect.release()
    await applying

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'credentials-broken' } },
      { op: 'bring-up', key: bravoKey, via: 'apply', recovery: true, result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply' },
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'reconnect', key: bravoKey, phase: 'start' },
      { op: 'reconnect', key: bravoKey, phase: 'settled' },
      { op: 'bring-up', key: bravoKey, phase: 'start' },
      { op: 'bring-up', key: bravoKey, phase: 'settled' },
    ])
    // The reconnect built nothing; the recovery cleared bravo's state and brought it up on the new set's clients.
    expect(run.composition!.calls).toEqual([
      ['bringUps.changeCredentials', bravoKey],
      ['bringUps.cancel', bravoKey],
      ['connections.stop', bravoKey],
      ['destinations.forget', bravoKey],
      ['storageCheck', bravoKey],
      ['bringUps.bringUp', bravoKey],
      ['launch', bravoKey],
    ])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    const builds = run.slack.buildsOf(bravoKey).filter((b) => b.credentials === label)
    expect(builds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
    for (const build of builds) expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.isUp('bravo')).toBe(true)
    expect(run.admitSession('bravo').kind).toBe('admitted')
    // alpha: nothing.
    alphaUntouched()
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run, { refused, console: consoleLines })
  })

  test('a credentials-broken persona whose file did not change gets no bring-up and no auth.test from an apply that changes something else (real composition)', async () => {
    const { run } = await running(['alpha', 'bravo'], { realLifecycle: true, slack: { bravo: SLACK_AUTH_REJECTED } })
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('broken')
    const bravoBefore = slackSideOf(run, 'bravo')
    const cp = run.checkpoint()

    await applyConfig(run, [
      h.persona('alpha', { channels: [{ id: ownChannel('alpha'), delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] }),
      h.persona('bravo'),
    ])

    expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key: alphaKey, via: 'apply', settings: ['channels'] }])
    expect(run.composition!.calls.filter(([, key]) => key === bravoKey)).toEqual([])
    expect(slackSideOf(run, 'bravo')).toEqual(bravoBefore)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('broken')
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

describe('at apply: a credentials file whose real path is another applied persona\'s', () => {
  test('recovery after a record-start collision: alpha and bravo share a credentials file, so both are broken; a confirmed removal of alpha leaves bravo broken and untouched, and a byte change to the file, confirmed, brings bravo up at step 5 (real composition)', async () => {
    const [alpha, charlie] = [h.persona('alpha'), h.persona('charlie')]
    h.materialize(alpha, charlie)
    const bravo = h.persona('bravo', { credentials_file: alpha.credentials_file })
    h.makeWorkingDirectory(bravo)
    h.writeRecord(configOf(alpha, bravo, charlie))
    h.writeConfig(configOf(alpha, bravo, charlie))
    const run = await h.startDetecting({ realLifecycle: true })
    await run.ticks.tick()
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    for (const key of [alphaKey, bravoKey]) {
      expect(run.lifecycle.outcome(key)).toBe('broken')
      expect(run.lifecycle.classes(key)).toEqual([PERSONA_CREDENTIALS_INVALID])
    }

    // The removal of alpha: bravo stays broken and gets nothing.
    const removal = run.checkpoint()
    await applyConfig(run, [bravo, charlie])
    expect(run.since(removal).lifecycle).toEqual([{ op: 'teardown', key: alphaKey, via: 'apply' }])
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('broken')
    expect(run.slack.buildsOf(bravoKey)).toEqual([])
    await expectNothingPendingAfter(run)

    // A re-save with a byte change, confirmed: bravo comes up at step 5.
    const { tokens } = h.rotateCredentials(bravo)
    const cp = run.checkpoint()
    await (await run.confirmPending()).applying

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'bring-up', key: bravoKey, via: 'apply', recovery: true, result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply' },
    ])
    for (const build of run.slack.buildsOf(bravoKey)) {
      expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    }
    expect(run.lifecycle.of('bring-up').filter((r) => r.key === h.key('charlie') && r.via === 'apply')).toEqual([])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  /**
   * alpha up with its own file; bravo's credentials_file is a symlink
   * (`link`) to its own file (`target`), created by `prepare` or left
   * dangling. Detection started and its first check run.
   */
  async function linkedBravo(opts: RunningOptions, writeTarget: boolean) {
    const alpha = h.persona('alpha')
    h.materialize(alpha)
    const own = h.persona('bravo')
    const link = join(dirname(own.credentials_file), 'credentials-link.json')
    const bravo = h.persona('bravo', { credentials_file: link })
    h.makeWorkingDirectory(bravo)
    h.makeWorkingDirectory({ working_directory: dirname(link) })
    if (writeTarget) h.writeCredentials(own)
    symlinkSync(own.credentials_file, link)
    h.writeRecord(configOf(alpha, bravo))
    h.writeConfig(configOf(alpha, bravo))
    const run = await h.startDetecting(opts)
    await run.ticks.tick()
    expect(h.pendingExists()).toBe(false)
    /** Point the symlink at alpha's credentials file. */
    const retarget = () => {
      rmSync(link)
      symlinkSync(alpha.credentials_file, link)
    }
    return { run, alpha, bravo, own, retarget }
  }

  test("a collision created after validation (the symlink retargeted at step 1): the step-5 recovery bring-up of credentials-broken bravo ends credentials-broken with persona-credentials-invalid naming alpha (real composition)", async () => {
    const { run, bravo, own, retarget } = await linkedBravo({ realLifecycle: true }, false)
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe('broken')
    h.writeCredentials(own)
    run.beforeApplySteps(retarget)
    const cp = run.checkpoint()

    await (await run.confirmPending()).applying

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'bring-up', key: bravoKey, via: 'apply', recovery: true, result: expect.objectContaining({ outcome: 'broken' }) },
    ])
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('broken')
    const invalid = run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${PERSONA_CREDENTIALS_INVALID}: `))
    expect(invalid).toHaveLength(1)
    expect(invalid[0]).toContain(renderPersonaRef('bravo', bravoKey))
    expect(invalid[0]).toContain(`of ${renderPersonaRef('alpha', alphaKey)}`)
    expect(invalid[0]).toContain(JSON.stringify(bravo.credentials_file))
    expect(run.slack.buildsOf(bravoKey)).toEqual([])
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(run.bringUps.state(alphaKey)?.outcome).toBe('up')
    expectNoPostNoLeak(run)
  })

  test("a collision created after validation (the symlink retargeted at step 1): up bravo's confirmed credentials change logs persona-credentials-change-failed naming alpha, keeps its old connection and stays pending", async () => {
    const { run, bravo, own, retarget } = await linkedBravo({}, true)
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe('up')
    const oldIdentity = identityOf(run.stub('bravo'))
    h.rotateCredentials(own)
    run.beforeApplySteps(retarget)

    await (await run.confirmPending()).applying

    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'failed', cause: expect.stringContaining(`of ${renderPersonaRef('alpha', alphaKey)}`) } },
    ])
    const failed = changeFailedLines(run, bravo, 1)
    expect(failed).toHaveLength(1)
    expect(failed[0]).toContain(`of ${renderPersonaRef('alpha', alphaKey)}`)
    expect(run.stub('bravo').socket.disconnectCalls).toBe(0)
    expect(run.currentStub('bravo')).toBe(run.stub('bravo'))
    expect(run.connections.manager.identity(bravoKey)).toEqual(oldIdentity)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    await expectCredentialsPending(run, bravo)
    expectNoPostNoLeak(run)
  })

  test("the reconnect's re-check uses the applied set after step 1's swap: alpha removed in the same apply frees its credentials file, and up bravo's symlink retargeted to it at step 1 is no collision, so the reconnect swaps to the tokens read there (real composition)", async () => {
    const { run, alpha, bravo, own, retarget } = await linkedBravo({ realLifecycle: true }, true)
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe('up')
    const oldLabel = h.credentialsLabel('bravo')
    const { tokens, label } = h.rotateCredentials(own)
    h.writeConfig(configOf(bravo))
    // At step 1, after the swap (alpha no longer applied): alpha's file gets bravo's new bytes and bravo's symlink points at it.
    run.beforeApplySteps(() => {
      h.writeCredentialsContent(alpha, h.readCredentialsBytes(own)!.toString('utf-8'))
      retarget()
    })
    const activityFrom = run.socketActivity('bravo').length
    const cp = run.checkpoint()

    await (await run.confirmPending()).applying

    expect(run.appliedKeys()).toEqual([bravoKey])
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: alphaKey, via: 'apply' },
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'swapped' } },
    ])
    // No collision was found: no change-failed or invalid line.
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
    expect(run.logsOf(PERSONA_CREDENTIALS_INVALID)).toEqual([])
    // The new connection, on the tokens read through the retargeted symlink, opened before the old one closed.
    expect(socketActivitySince(run, 'bravo', activityFrom)).toEqual([
      `built ${label}`,
      `started ${label}`,
      `connected ${label}`,
      `discarded ${oldLabel}`,
      `disconnected ${oldLabel}`,
    ])
    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    const builds = run.slack.buildsOf(bravoKey).filter((b) => b.credentials === label)
    expect(builds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
    for (const build of builds) expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    expect(run.connections.manager.identity(bravoKey)).toEqual(identityOf(run.credentialsStub('bravo', label)))
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    // What it holds is what its path now reads, so nothing is left pending.
    expect(run.bringUps.credentialsDigest(bravoKey)).toBe(h.credentialsDigestOf(bravo))
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test('control: a credentials file freed by a persona removed in the same apply is used by a persona added in it, because the check runs against the new applied set (real composition)', async () => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true })
    const [alpha, bravo] = personas
    const [bravoKey, charlieKey] = keysOf('bravo', 'charlie')
    const charlie = h.persona('charlie', { credentials_file: bravo!.credentials_file })
    h.makeWorkingDirectory(charlie)
    const { tokens } = h.rotateCredentials(charlie)
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!, charlie])

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: charlieKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: charlieKey, via: 'apply' },
    ])
    for (const build of run.slack.buildsOf(charlieKey)) {
      expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    }
    expect(run.logsOf(PERSONA_CREDENTIALS_INVALID)).toEqual([])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test("a credentials file shared by two personas, fixed in one confirmation: after a record-start collision leaves alpha and bravo both broken, one confirmed edit moves alpha's credentials_file to its own new file and re-saves the shared file (now bravo's alone); alpha's destructive modify brings it up on its new file and bravo's step-5 recovery, checked against the just-applied set, brings it up in the same apply (real composition)", async () => {
    const [shared, charlie] = [h.persona('alpha'), h.persona('charlie')]
    h.materialize(shared, charlie)
    const bravo = h.persona('bravo', { credentials_file: shared.credentials_file })
    h.makeWorkingDirectory(bravo)
    h.writeRecord(configOf(shared, bravo, charlie))
    h.writeConfig(configOf(shared, bravo, charlie))
    const run = await h.startDetecting({ realLifecycle: true })
    await run.ticks.tick()
    const [alphaKey, bravoKey, charlieKey] = keysOf('alpha', 'bravo', 'charlie')
    for (const key of [alphaKey, bravoKey]) {
      expect(run.lifecycle.outcome(key)).toBe('broken')
      expect(run.lifecycle.classes(key)).toEqual([PERSONA_CREDENTIALS_INVALID])
    }
    const charlieBefore = slackSideOf(run, 'charlie')

    // One edit: alpha moved off the shared file onto its own, and the shared file re-saved with bravo's new tokens.
    const alpha = withIndependentDestination(h.persona('alpha', { credentials_file: join(dirname(shared.credentials_file), 'credentials-own.json') }))
    const { tokens: alphaTokens } = h.rotateCredentials(alpha)
    const { tokens: bravoTokens } = h.rotateCredentials(bravo)
    const cp = run.checkpoint()
    await applyConfig(run, [alpha, bravo, charlie])

    // alpha: its old half torn down, its new half brought up; bravo: the recovery bring-up. Both up, both launched.
    const since = run.since(cp).lifecycle
    expect(since[0]).toEqual({ op: 'teardown', key: alphaKey, via: 'apply' })
    expect(since.slice(1)).toEqual(
      expect.arrayContaining([
        { op: 'bring-up', key: alphaKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
        { op: 'bring-up', key: bravoKey, via: 'apply', recovery: true, result: expect.objectContaining({ outcome: 'up', failures: [] }) },
        { op: 'launch', key: alphaKey, via: 'apply' },
        { op: 'launch', key: bravoKey, via: 'apply' },
      ]),
    )
    expect(since).toHaveLength(5)
    expect(run.bringUps.state(alphaKey)?.outcome).toBe('up')
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    // No collision found in this apply: no invalid or change-failed line.
    expect(run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${PERSONA_CREDENTIALS_INVALID}: `))).toEqual([])
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
    // Each on its own file's tokens.
    for (const [key, tokens] of [[alphaKey, alphaTokens], [bravoKey, bravoTokens]] as const) {
      const builds = run.slack.buildsOf(key)
      expect(builds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
      for (const build of builds) expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    }
    expect(run.bringUps.credentialsDigest(alphaKey)).toBe(h.credentialsDigestOf(alpha))
    expect(run.bringUps.credentialsDigest(bravoKey)).toBe(h.credentialsDigestOf(bravo))
    // charlie: nothing.
    expect(run.composition!.calls.filter(([, key]) => key === charlieKey)).toEqual([])
    expect(slackSideOf(run, 'charlie')).toEqual(charlieBefore)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// Destructive modifies, next-launch and server-wide settings
// (60, 61table rows)
// ---------------------------------------------------------------------------

/**
 * Replace `h` with a harness whose every persona gets its own temp
 * `claude_config_dir` (`personaConfigDirs`), so a spawn's config directory
 * and its memory-read rule name known temp paths.
 */
async function useConfigDirs(): Promise<void> {
  await h.cleanup()
  h = makeReloadHarness({ personaConfigDirs: true })
}

/** The real launch path (`spawnForPersona` over the row table; implies the real composition). */
const REAL_LAUNCH: RunningOptions = { realLaunch: true,
  onReconnectEnter: (_key, register) => { register() },
  agentDirector: { readPaneResults: [cannedReadPaneResult(IDLE_PANE)] },
}

/** The temp `claude_config_dir` `personaConfigDirs` gives the persona named `name`. */
function ownConfigDir(name: string): string {
  return h.configDir(h.key(name))
}

/** The path of the entry named `name` among the temp config directories. */
function configDirLinkPath(name: string): string {
  return join(dirname(ownConfigDir('alpha')), name)
}

/** A symlink named `name` among the temp config directories, pointing at `target`; returns its path. */
function configDirLink(name: string, target: string): string {
  const path = configDirLinkPath(name)
  symlinkSync(target, path)
  return path
}

/** A spawn's per-call `allow` for the absolute config directory `dir`: its one memory-read rule, scoped to project memory. */
function spawnAllowFor(dir: string): string[] {
  return [`Read(/${dir}/projects/*/memory/**)`]
}

/** The agent-director calls made from `from` (an `agentDirectorCalls` length taken earlier) on. */
function adCallsSince(run: ReloadRun, from: number): AgentDirectorCall[] {
  return run.composition!.agentDirectorCalls.slice(from)
}

/**
 * The persona's instance calls (spawn, resume, kill, and a delete, which no path makes) from `from` on, as `<verb> <result>`; a reuse spawn of
 * the same id (`reuse_finished`) reads `reuse-spawn <result>`, so a plain spawn in its place fails the case.
 */
function instanceCallsSince(run: ReloadRun, name: string, from: number): string[] {
  return run.composition!.instanceCallsOf(name).slice(from).map((c) => `${c.reuse === true ? 'reuse-spawn' : c.verb} ${c.result}`)
}

/** The persona's last spawn call. */
function lastSpawnOf(run: ReloadRun, name: string): AgentDirectorCall | undefined {
  return run.composition!.instanceCallsOf(name).filter((c) => c.verb === 'spawn').at(-1)
}

/** The per-call `allow` of the persona's last spawn (a reuse included), as the stub received it. */
function lastSpawnAllowOf(run: ReloadRun, name: string): readonly string[] | undefined {
  return spawnParamsOf(run, name).at(-1)?.allow
}

/** Every `makeTemplate` call the stub received (nothing is installed at the start, and no apply makes one). */
function templateCalls(run: ReloadRun) {
  return run.composition!.agentDirector.makeTemplateCalls
}

/** The apply step each `timeline` op belongs to. */
const APPLY_STEP_OF: Record<LifecycleTimelineEntry['op'], number> = {
  teardown: 2,
  'update-in-place': 3,
  reconnect: 4,
  'bring-up': 5,
}

/** Yield event-loop turns (no timer), so a step that should wait would have started. */
async function turns(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
}

/** A replacement life uses an independently valid destination; copied old channel preferences confer no authority. */
function withIndependentDestination(persona: PersonaInput): PersonaInput {
  const id = 'C0REVIEW' + createHash('sha256').update(JSON.stringify([persona.name, persona.credentials_file, persona.working_directory])).digest('hex').slice(0, 8).toUpperCase()
  return { ...persona, channels: [{ id, delivery: 'all' }], permission_prompts: id }
}

/** bravo's working directory moved to a new directory beside its old one, created unless `create` is false. */
function movedDirectory(bravo: PersonaInput, create = true): PersonaInput {
  const moved = withIndependentDestination(h.persona(bravo.name, { working_directory: join(dirname(bravo.working_directory), 'moved') }))
  if (create) h.makeWorkingDirectory(moved)
  return moved
}

/** bravo's `credentials_file` moved to a new path, written there with a new token set unless `write` is false. */
function movedCredentials(bravo: PersonaInput, write = true): PersonaInput {
  const moved = withIndependentDestination(h.persona(bravo.name, { credentials_file: join(dirname(bravo.credentials_file), 'credentials-moved.json') }))
  if (write) h.rotateCredentials(moved)
  return moved
}

describe('a destructive modify tears the persona down at step 2 and brings it up fresh at step 5 (the credentials_file path and working_directory rows)', () => {
  beforeEach(useConfigDirs)

  test.each<{ setting: 'working_directory' | 'credentials_file'; move: (bravo: PersonaInput) => PersonaInput }>([
    { setting: 'working_directory', move: (bravo) => movedDirectory(bravo) },
    { setting: 'credentials_file', move: (bravo) => movedCredentials(bravo) },
  ])("bravo's $setting moved, beside alpha, is previewed DESTRUCTIVE:, then exactly one teardown and one bring-up for bravo: its old row killed and kept, nothing deleted, then replaced by a reuse spawn of its id (never a resume) from the new declaration, its old connection closed before the new one opened, and no call of any kind for alpha (real launch)", async ({ setting, move }) => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const bravoId = personaInstanceId(bravoKey)
    expect(h.rowOf('bravo')?.state).toBe('waiting')
    const oldLabel = h.credentialsLabel('bravo')
    const moved = move(bravo!)
    const newLabel = h.credentialsLabel('bravo')
    expect(newLabel === oldLabel).toBe(setting === 'working_directory')
    const tokens = h.tokens('bravo')
    const alphaUntouched = watchUntouched(run, 'alpha')
    const alphaInstanceCalls = run.composition!.instanceCallsOf('alpha').length
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    const adFrom = run.composition!.agentDirectorCalls.length
    const activityFrom = run.socketActivity('bravo').length
    const buildsFrom = run.slack.buildsOf(bravoKey).length
    const cp = run.checkpoint()

    // Before confirmation: one DESTRUCTIVE: line, for bravo's setting; nothing applied.
    await previewConfig(run, [alpha!, moved])
    expect(h.pendingDestructiveLines()).toHaveLength(1)
    expect(h.pendingDestructiveLines()![0]).toStartWith(`DESTRUCTIVE: persona ${renderPersonaRef('bravo', bravoKey)} ${setting} changed`)
    h.confirm()
    await run.ticks.tick()

    // One teardown at step 2, then one bring-up at step 5, launched fresh; nothing else. Its key is retired by step 1,
    // so the launch is a reuse spawn of the same id over the row the teardown kept `ended`, which resets it to a new
    // life.
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED },
    ])
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: bravoKey, phase: 'start' },
      { op: 'teardown', key: bravoKey, phase: 'settled' },
      { op: 'bring-up', key: bravoKey, phase: 'start' },
      { op: 'bring-up', key: bravoKey, phase: 'settled' },
    ])
    // Its old row killed and kept (no delete), then reused from the new declaration: never resumed.
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(['kill ok', 'reuse-spawn ok'])
    expect(markWrittenLines(run, bravoKey)).toHaveLength(1)
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: bravoId, cwd: moved.working_directory, claudeConfigDir: ownConfigDir('bravo') })
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: moved.working_directory })
    // The old connection closed before the new one opened, and the new one has the new declaration's tokens.
    expect(run.socketActivity('bravo').slice(activityFrom)).toEqual([
      `discarded ${oldLabel}`,
      `disconnected ${oldLabel}`,
      `built ${newLabel}`,
      `started ${newLabel}`,
      `connected ${newLabel}`,
    ])
    const builds = run.slack.buildsOf(bravoKey).slice(buildsFrom)
    expect(builds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
    for (const build of builds) expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.bringUps.credentialsDigest(bravoKey)).toBe(h.credentialsDigestOf(moved))
    // alpha: no lifecycle record, dependency call, agent-director call or Slack activity.
    alphaUntouched()
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(run.composition!.instanceCallsOf('alpha')).toHaveLength(alphaInstanceCalls)
    expect(adCallsSince(run, adFrom).filter((c) => c.id !== bravoId)).toEqual([])
    expect(run.logsOf('reload')).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; move: (bravo: PersonaInput) => PersonaInput; outcome: PersonaBringUpOutcome; cls: string; timers: number }>([
    { label: 'a new working directory that is missing', move: (bravo) => movedDirectory(bravo, false), outcome: 'retrying', cls: PERSONA_DIRECTORY_MISSING, timers: 1 },
    { label: 'a new credentials path that is missing', move: (bravo) => movedCredentials(bravo, false), outcome: 'broken', cls: PERSONA_CREDENTIALS_MISSING, timers: 0 },
  ])('bravo moved to $label is still torn down (its instance killed, nothing deleted), and its fresh bring-up ends $outcome under the startup rules, launching nothing, while alpha is untouched and nothing is pending (real composition)', async ({ move, outcome, cls, timers }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true })
    const [alpha, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const moved = move(bravo!)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!, moved])

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome }) },
    ])
    expect(run.lifecycle.classes(bravoKey)).toEqual([cls])
    expect(run.composition!.agentDirectorOrder).toEqual([`kill ${personaInstanceId(bravoKey)}`])
    expect(run.clock.pendingCount()).toBe(timers)
    alphaUntouched()
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test("bravo's working directory moved and its token rotated in the same credentials file, confirmed together, records only a teardown and a bring-up (no reconnect), and the bring-up connects with the new tokens (real composition)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const { tokens, label } = h.rotateCredentials(bravo!)
    const moved = movedDirectory(bravo!)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!, moved])

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply' },
    ])
    expect(run.composition!.calls.filter(([member]) => member.includes('Credentials'))).toEqual([])
    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    const builds = run.slack.buildsOf(bravoKey).filter((b) => b.credentials === label)
    expect(builds.map((b) => b.kind).sort()).toEqual(['socket', 'validation', 'web'])
    for (const build of builds) expect(build.hasToken(build.kind === 'socket' ? tokens.appToken : tokens.botToken)).toBe(true)
    expect(run.bringUps.credentialsDigest(bravoKey)).toBe(h.credentialsDigestOf(moved))
    alphaUntouched()
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; breakBravo: (bravo: PersonaInput) => void; outcome: PersonaBringUpOutcome; timers: number; fix: (bravo: PersonaInput) => void }>([
    {
      label: 'credentials-broken (its file missing) with its instance row kept',
      breakBravo: (bravo) => h.deleteCredentials(bravo),
      outcome: 'broken',
      timers: 0,
      fix: (bravo) => void h.writeCredentials(bravo),
    },
    {
      label: 'retrying on its missing working directory, with its instance row kept',
      breakBravo: (bravo) => h.deleteWorkingDirectory(bravo),
      outcome: 'retrying',
      timers: 1,
      fix: () => undefined,
    },
  ])("bravo $label, whose working directory is moved, is still torn down (its kept row killed, nothing deleted, any retry timer cancelled) and brought up fresh in the new directory; its old declaration never comes back (real launch)", async ({ breakBravo, outcome, timers, fix }) => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH, ([, bravo]) => {
      breakBravo(bravo!)
      h.seedRow(bravo!, { state: 'ended' })
    })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe(outcome)
    expect(run.clock.pendingCount()).toBe(timers)
    expect(h.rowOf('bravo')?.state).toBe('ended')
    fix(bravo!)
    const moved = movedDirectory(bravo!)
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    const alphaUntouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!, moved])

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED },
    ])
    // Its key retired by step 1: a reuse spawn of the same id over the row the teardown kept, never a resume.
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(['kill ok', 'reuse-spawn ok'])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ cwd: moved.working_directory })
    expect(run.clock.pendingCount()).toBe(0)
    // With its old directory back, far past every retry, nothing runs for its old declaration.
    h.makeWorkingDirectory(bravo!)
    const after = run.checkpoint()
    const spawns = run.composition!.instanceCallsOf('bravo').length
    await run.clock.advance(3_600_000)
    expect(run.since(after).lifecycle).toEqual([])
    expect(run.since(after).slackBuilds).toBe(0)
    expect(run.composition!.instanceCallsOf('bravo')).toHaveLength(spawns)
    alphaUntouched()
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test("bravo's credentials reconnect from an earlier apply, still retrying, is cancelled by a later working-directory change's teardown: after its fresh bring-up, no further auth.test or start() for it on the fake clock", async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const { label } = h.rotateCredentials(bravo!, { slack: { authTest: [{ kind: 'network' }] } })
    const newStub = run.credentialsStub('bravo', label)
    await (await run.confirmPending()).applying
    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'retrying', connection: 'kept' } },
    ])
    expect(run.clock.pendingCount()).toBe(1)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!, movedDirectory(bravo!)])

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply' },
    ])
    // The bring-up read the file as it stands: the rotated set, its one further auth.test.
    expect(newStub.calls.authTest).toHaveLength(2)
    expect(run.currentStub('bravo')).toBe(newStub)
    expect(run.clock.pendingCount()).toBe(0)
    const authTests = newStub.calls.authTest.length
    const starts = newStub.sockets.map((s) => s.startCalls)
    const after = run.checkpoint()
    await run.clock.advance(3_600_000)
    expect(newStub.calls.authTest).toHaveLength(authTests)
    expect(newStub.sockets.map((s) => s.startCalls)).toEqual(starts)
    expect(run.since(after).slackBuilds).toBe(0)
    expect(run.since(after).lifecycle).toEqual([])
    alphaUntouched()
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test.each<{ label: string; prepare: (personas: PersonaInput[]) => void; outcome: PersonaBringUpOutcome; trigger: (run: ReloadRun, bravo: PersonaInput) => Promise<unknown> }>([
    {
      label: 'a restart of its instance through the restart path',
      prepare: () => undefined,
      outcome: 'up',
      trigger: async (run) => expect(await run.relaunch('bravo')).toBe('skipped'),
    },
    {
      label: 'its bring-up retry, with its old directory back and the clock far past every retry',
      prepare: ([, bravo]) => h.deleteWorkingDirectory(bravo!),
      outcome: 'retrying',
      trigger: async (run, bravo) => {
        h.makeWorkingDirectory(bravo)
        await run.clock.advance(3_600_000)
      },
    },
  ])("between the halves (bravo's step-2 teardown settled, its step-5 bring-up held), $label launches, reconnects and registers nothing; once released, exactly one spawn for its instance (real launch)", async ({ prepare, outcome, trigger }) => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH, prepare)
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    expect(run.lifecycle.outcome(bravoKey)).toBe(outcome)
    const moved = movedDirectory(bravo!)
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    const rowBefore = h.rowOf('bravo')
    const gate = run.lifecycle.hold('bring-up', bravoKey)

    const { applying } = await confirmConfig(run, [alpha!, moved])
    await gate.entered
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: bravoKey, phase: 'start' },
      { op: 'teardown', key: bravoKey, phase: 'settled' },
      { op: 'bring-up', key: bravoKey, phase: 'start' },
    ])
    const between = run.checkpoint()
    await trigger(run, bravo!)
    await turns()

    // Nothing started it: no launch or bring-up, no client, no connection, and its instance would not be admitted.
    expect(run.since(between).lifecycle.filter((r) => r.via !== 'restart')).toEqual([])
    expect(run.since(between).slackBuilds).toBe(0)
    expect(run.connections.manager.status(bravoKey)).toBeUndefined()
    expect(run.isUp('bravo')).toBe(false)
    expect(run.admitSession('bravo').kind).toBe('not-up')
    // The teardown killed its row and kept it (if it had one), `ended` and otherwise as it was: nothing deleted.
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(['kill ok'])
    expect(h.rowOf('bravo')).toEqual(rowBefore === undefined ? undefined : { ...rowBefore, state: 'ended' })

    gate.release()
    await applying

    // The new half's one launch: its key retired by step 1, a reuse spawn of the same id over the kept row.
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(['kill ok', 'reuse-spawn ok'])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ cwd: moved.working_directory })
    expect(run.isUp('bravo')).toBe(true)
    expect(run.admitSession('bravo').kind).toBe('admitted')
    expectNoPostNoLeak(run)
  })

  test.each<{ setting: 'working_directory' | 'credentials_file'; move: (bravo: PersonaInput) => PersonaInput }>([
    { setting: 'working_directory', move: (bravo) => movedDirectory(bravo) },
    // Dry run reads no credentials file, so the new path need not exist.
    { setting: 'credentials_file', move: (bravo) => movedCredentials(bravo, false) },
  ])("in dry run: bravo's $setting moved in the configuration file is still a destructive modify: previewed DESTRUCTIVE:, then one teardown that skips the agent-director kill (no delete exists) and one bring-up under the dry-run rules (no credentials read, no Slack client, a launch recorded), and alpha is untouched (real composition, dry run)", async ({ setting, move }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true, dryRun: true })
    const [alpha, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const moved = move(bravo!)
    const cp = run.checkpoint()

    await previewConfig(run, [alpha!, moved])
    expect(h.pendingDestructiveLines()).toHaveLength(1)
    expect(h.pendingDestructiveLines()![0]).toStartWith(`DESTRUCTIVE: persona ${renderPersonaRef('bravo', bravoKey)} ${setting} changed`)
    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply' },
    ])
    // The teardown skipped the agent-director calls, saying so once.
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect(run.composition!.agentDirectorOrder).toEqual([])
    expect(run.logs.filter((l) => l.startsWith(`[slack] dry-run: persona teardown of ${renderPersonaRef('bravo', bravoKey)}: `))).toHaveLength(1)
    // The bring-up under the dry-run rules: no credentials file read, no Slack client or call.
    expect(run.tickCredentialsReads).toEqual([])
    expect(run.bringUps.credentialsDigest(bravoKey)).toBeUndefined()
    expect(run.slack.builds).toEqual([])
    expect(Object.values(run.slackCalls()).flat()).toEqual([])
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.appliedConfigs.at(-1)!.personas.find((p) => p.key === bravoKey)![setting]).toBe(moved[setting])
    // alpha: no lifecycle record, dependency call or state change (no Slack client exists in dry run).
    expect(run.since(cp).lifecycle.filter((r) => r.key === alphaKey)).toEqual([])
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(run.bringUps.state(alphaKey)?.outcome).toBe('up')
    const applied = run.logsOf(RELOAD_APPLIED)
    expect(applied).toHaveLength(1)
    expect(applied[0]).toContain('1 destructively modified')
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test.each<{ setting: 'working_directory' | 'credentials_file' }>([{ setting: 'working_directory' }, { setting: 'credentials_file' }])(
    "control:bravo's $setting written as a symlink to the same real path is no change: previewed with no effective change, and confirmed it records no teardown and no bring-up and logs reload-noop",
    async ({ setting }) => {
      const { run, personas } = await running(['alpha', 'bravo'])
      const [alpha, bravo] = personas
      const link = join(dirname(bravo![setting]), `link-${setting}`)
      symlinkSync(bravo![setting], link)
      const cp = run.checkpoint()

      await previewConfig(run, [alpha!, h.persona('bravo', { [setting]: link })])
      expect(h.pendingHeader()).toContain('no effective change')
      expect(h.pendingDestructiveLines()).toEqual([])
      h.confirm()
      await run.ticks.tick()

      expect(run.since(cp).lifecycle).toEqual([])
      expect(run.since(cp).slackCalls).toEqual([])
      expect(run.since(cp).slackBuilds).toBe(0)
      expect(run.logsOf(RELOAD_NOOP)).toHaveLength(1)
      expect(run.logsOf(RELOAD_APPLIED)).toEqual([])
      await expectNothingPendingAfter(run)
      expectNoPostNoLeak(run)
    },
  )
})

// ---------------------------------------------------------------------------
// an apply is never held up by a live-row sequence,
// and a teardown stops the persona's sequence before its first
// agent-director call
//
// On a realLaunch run, whose registry is built and installed as main()
// builds and installs it, with bravo's sequence started through the session
// manager's start entry and its first run held (`holdFindMissing` on the
// composition's stub): bravo's row is live, so the sequence kills it, reads
// it (`ended`) and makes one run. The teardown waits for the sequence's run
// in flight (as it waits for a launch in flight), so its kill comes only
// after the run is released.
// ---------------------------------------------------------------------------

describe('an apply returns while a live-row sequence runs, and a teardown stops the persona\'s sequence first (real launch)', () => {
  /** bravo's sequence, started and held at its first run. */
  async function heldSequence(run: ReloadRun): Promise<{ hold: FindMissingHold; outcome: Promise<LiveRowSequenceOutcome> }> {
    const hold = run.composition!.holdFindMissing()
    const { outcome } = run.startSequence('bravo')
    await hold.entered()
    expect(run.sequenceRunning('bravo')).toBe(true)
    return { hold, outcome }
  }

  /** A run's `find-missing` result that places bravo's row in `ids`: were the sequence not stopped, it would read the row and go on to its launch. */
  const bravoMarkedMissing = () => cannedFindMissing({ rows: { [personaInstanceId(h.key('bravo'))]: 'ids' } })

  test('a confirmed apply that adds charlie resolves while bravo\'s run is still held, and charlie comes up and launches; bravo\'s sequence runs on', async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const charlieKey = h.key('charlie')
    const charlie = h.persona('charlie')
    h.materialize(charlie)
    const { hold, outcome } = await heldSequence(run)
    const cp = run.checkpoint()

    await applyConfig(run, [alpha!, bravo!, charlie])

    expect([hold.heldCount(), run.sequenceRunning('bravo')]).toEqual([1, true])
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'bring-up', key: charlieKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: charlieKey, via: 'apply', action: 'spawned' },
    ])
    expect(h.rowOf('charlie')?.state).toBe('waiting')

    // Released, the run marks bravo's row missing: the sequence's step 6 is a reuse spawn of the same id over the
    // finished row, which starts its new life.
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    hold.release(bravoMarkedMissing())
    expect(await outcome).toMatchObject({ kind: LIVE_ROW_OUTCOME_LAUNCHED, launchKind: LIVE_ROW_LAUNCH_REUSE, result: { key: h.key('bravo'), action: 'spawned' } })
    expect(run.composition!.instanceCallsOf('bravo').slice(bravoInstanceCalls).map((c) => [c.verb, c.reuse, c.result])).toEqual([['spawn', true, 'ok']])
    expect(h.rowOf('bravo')?.state).toBe('waiting')
    expect(run.sequenceRunning('bravo')).toBe(false)
    expectNoPostNoLeak(run)
  })

  test.each<[string, (alpha: PersonaInput, bravo: PersonaInput) => PersonaInput[], string[]]>([
    ['a confirmed removal of bravo', (alpha) => [alpha], ['kill ok']],
    // The new half's launch is a reuse spawn over the kept row: step 1 retired its key.
    ['a destructive modify of bravo (its working directory moved)', (alpha, bravo) => [alpha, movedDirectory(bravo)], ['kill ok', 'reuse-spawn ok']],
  ])('%s while bravo\'s run is held: the teardown stops the sequence (at its submission and as its turn\'s step) before its first agent-director call, waits for the held run, and once it is released the sequence makes no further call; the apply then resolves', async (_label, next, instanceCalls) => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const { hold, outcome } = await heldSequence(run)
    const composition = run.composition!
    const adFrom = composition.agentDirectorCalls.length
    const callsFrom = composition.calls.length
    const bravoInstanceCalls = composition.instanceCallsOf('bravo').length
    const bravoCalls = () => composition.calls.slice(callsFrom).filter(([, key]) => key === bravoKey).map(([member]) => member)

    const { applying } = await confirmConfig(run, next(alpha!, bravo!))
    await until(() => bravoCalls().filter((member) => member === 'stopLiveRowSequence').length === 2)
    await turns()

    // waits on the sequence's run in flight: no kill and no agent-director call yet.
    const members = bravoCalls()
    expect(members.slice(0, 1)).toEqual([ 'stopLiveRowSequence'])
    expect(members.slice(members.lastIndexOf('stopLiveRowSequence'))).toEqual([ 'stopLiveRowSequence'])
    expect(members).not.toContain('killInstance')
    expect(adCallsSince(run, adFrom)).toEqual([])
    hold.release(bravoMarkedMissing())
    await applying

    expect(await outcome).toMatchObject({ kind: LIVE_ROW_OUTCOME_STOPPED, reason: LIVE_ROW_STOP_TEARDOWN })
    // The teardown's kill, no delete (and the new half's spawn), and no get, run or launch from the sequence.
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(instanceCalls)
    expect(adCallsSince(run, adFrom).filter((call) => call.verb === 'get' || call.verb === 'findMissing' || call.verb === 'resume')).toEqual([])
    expect(bravoCalls().indexOf('killInstance')).toBeGreaterThan(bravoCalls().lastIndexOf('stopLiveRowSequence'))
    expect(run.sequenceRunning('bravo')).toBe(false)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------

//
//

// many writes, apply-time timeline entries and agent-director calls the run
// had made when it was called. With the real launch path the stop is the
// session manager's real one with the retired-key reason; a spawn the run

// until it is stopped. A teardown kill that fails runs its bounded retry's
// waits on `run.clock`, moved to each wait as it is set.
// ---------------------------------------------------------------------------

/** The class of the log-only entry a persona teardown's ordinary kill-failure alert writes. */
const TEARDOWN_ALERT_CLASS = selectKillFailureAlertRoute({
  version: KILL_FAILURE_VERSION_ORDINARY,
  context: KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN,
  configured: true,
  latched: false,
}).classLabel!

/**
 * Move `run.clock` through the waits between a teardown kill's `tries` tries:
 * each time, once the retry's wait is the one timer pending, asking
 * `KILL_RETRY_SPACING_MS`, to its end.
 */
async function driveTeardownKillTries(run: ReloadRun, tries: number): Promise<void> {
  for (let i = 1; i < tries; i++) {
    await until(() => run.clock.pendingCount() > 0)
    expect(run.clock.pending().map((t) => t.delayMs)).toEqual([KILL_RETRY_SPACING_MS])
    await run.clock.advance(KILL_RETRY_SPACING_MS)
  }
}

/** The calls on `id` from `from` on, as `<verb> <result>`. */
function callsOnSince(run: ReloadRun, id: string, from: number): string[] {
  return adCallsSince(run, from)
    .filter((c) => c.id === id)
    .map((c) => `${c.verb} ${c.result}`)
}

// ---------------------------------------------------------------------------
// Apply step 1's old-life holds (design A3)
//
// The run's one hold set is the controller's and, with the real launch path,
// the session manager's (`run.oldLifeHolds`). How a hold ends and what it
// will refuse are tested in tests/old-life-wait.test.ts; here: which holds a
// confirmed apply begins and when, that a failed apply begins none, the
// teardown kill's kill-failed mark, and that a rename's new key is held back
// (the hold-refusal block below follows it to the hold's end).
// ---------------------------------------------------------------------------

/** The hold apply step 1 begins on `name`'s key at `directory` (the old declaration's working directory), waited on by no one recorded. */
function stepOneHold(name: string, directory: string, killFailed = false): OldLifeHold {
  const key = h.key(name)
  return {
    instanceId: personaInstanceId(key),
    oldKey: key,
    directory,
    realDirectory: realpathSync(directory),
    cause: OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1,
    killFailed,
    waiting: [],
  }
}

/** The hold set's lines in `run` (each begin and end), in order. */
function holdLines(run: ReloadRun): string[] {
  return run.logs.filter((line) => line.startsWith(`${OLD_LIFE_HOLD_LOG_PREFIX} `))
}

/** A persona as the hold set's waits queries read it: its key and working directory. */
function holdPersonaOf(persona: PersonaInput): { key: string; working_directory: string } {
  return { key: h.key(persona.name), working_directory: persona.working_directory }
}

/** The stub's kill answers, in order (each try takes the next). */
type KillQueue = NonNullable<StubClientOptions['killQueue']>

describe('apply step 1 begins an old-life hold on each key it records, once the last-applied rewrite has succeeded', () => {
  test.each<{ label: string; seeded: boolean; change: (alpha: PersonaInput, bravo: PersonaInput) => PersonaInput[] }>([
    { label: 'a removal', seeded: false, change: (alpha) => [alpha] },
    { label: 'a removal of a key already recorded with no mark (step 1 writes nothing)', seeded: true, change: (alpha) => [alpha] },
    { label: "a key-changing rename (the old key's only; the new key gets none)", seeded: false, change: (alpha, bravo) => [alpha, { ...withIndependentDestination(bravo), name: 'bravo2' }] },
    { label: 'a destructive modify of working_directory', seeded: false, change: (alpha, bravo) => [alpha, movedDirectory(bravo)] },
    { label: 'a destructive modify of credentials_file', seeded: false, change: (alpha, bravo) => [alpha, movedCredentials(bravo)] },
  ])("$label: bravo's key gets exactly one hold on cscb_<key> at its old working directory, begun after the last-applied write and before the teardown runs, with one begin line; alpha gets none", async ({ seeded, change }) => {
    const bravoKey = h.key('bravo')
    if (seeded) writeRetiredKeysRecord(h.stateDir, { [bravoKey]: { cause: RETIRED_KEY_CAUSE_REMOVED } })
    /** How many holds the run had when the last-applied write began. */
    let holdsAtRewrite: number | undefined
    let run: ReloadRun | undefined
    const started = await running(['alpha', 'bravo'], {
      beforeWrite: (path) => {
        if (path === h.paths.lastApplied) holdsAtRewrite = run?.oldLifeHolds.snapshot().length
      },
    })
    run = started.run
    const [alpha, bravo] = started.personas
    const gate = run.lifecycle.hold('teardown', bravoKey)
    const cp = run.checkpoint()

    const { applying } = await confirmConfig(run, change(alpha!, bravo!))
    await gate.entered

    const hold = stepOneHold('bravo', bravo!.working_directory)
    expect(holdsAtRewrite).toBe(0)
    expect(run.oldLifeHolds.snapshot()).toEqual([hold])
    expect(holdLines(run)).toEqual([oldLifeHoldBeganLine(hold)])
    gate.release()
    await applying

    // The teardown (the recorder's stand-in) reads no row, so the hold stays.
    expect(run.oldLifeHolds.snapshot()).toEqual([hold])
    expect(run.since(cp).writes).toEqual([h.lastAppliedWrite(), { path: h.paths.pending, ok: true }, h.lastAppliedWrite(), ...(seeded ? [] : [h.retiredKeysWrite()]), h.lastAppliedWrite(), h.lastAppliedWrite()])
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expectNoPostNoLeak(run)
  })

  test.each([
    { label: "step 1's own retired-key write fails", boundary: 'retirement' },
    { label: 'the last-applied rewrite fails before its rename, and the record is put back', boundary: 'activation' },
  ] as const)('$label: nothing is applied and no hold begins; the same change confirmed again with the writer working begins both holds', async ({ boundary }) => {
    let armed = false, reached = 0, retirementAtActivation = false
    const { run, personas } = await running(['alpha', 'bravo', 'charlie'], {
      beforeWrite: (path, bytes) => {
        if (!armed || !(boundary === 'retirement' ? path === h.retiredKeysFile : path === h.paths.lastApplied && activationRecord(bytes, path))) return
        armed = false; reached++
        if (boundary === 'activation') retirementAtActivation = readRetiredKeysRecord(h.stateDir) !== null
        h.failWrites({ path, step: 'openSync', call: 1 })
      },
    })
    const before = applicationState(h.readRecord()!)
    const [alpha, bravo, charlie] = personas
    h.writeConfig(configOf(alpha!, movedDirectory(charlie!)))
    await run.ticks.tick()
    h.confirm()
    armed = true
    const cp = run.checkpoint()

    await run.ticks.tick()

    expect(reached).toBe(1)
    if (boundary === 'activation') expect(retirementAtActivation).toBe(true)
    expect(run.since(cp).writes.filter(write => !write.ok)).toEqual([
      { path: boundary === 'retirement' ? h.retiredKeysFile : h.paths.lastApplied, ok: false },
    ])
    expect(applicationState(h.readRecord()!)).toEqual(before)
    expect(readRetiredKeysRecord(h.stateDir)).toBeNull()
    expect(run.retiredKeys.keys()).toEqual([])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(recordWriteFailedLines(run)).toHaveLength(1)
    expect(run.appliedConfigs).toEqual([])
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    expect(holdLines(run)).toEqual([])
    expectNoPostNoLeak(run)

    h.clearWriteFailure()
    h.confirm()
    await run.ticks.tick()

    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    const holds = [stepOneHold('bravo', bravo!.working_directory), stepOneHold('charlie', charlie!.working_directory)]
    expect(run.oldLifeHolds.snapshot()).toEqual(holds)
    expect(holdLines(run)).toEqual(holds.map((hold) => oldLifeHoldBeganLine(hold)))
    expectNoPostNoLeak(run)
  })

  // Real launch: the teardown's real kill (`killPersonaInstanceForTeardown`) through the stub, whose answers are queued.
  test.each<{ label: string; kills: () => KillQueue; tries: number; killFailed: boolean; live: boolean }>([
    {
      label: 'ErrTmuxKillFailed at every try (the ordinary kill-failure alert) marks it kill-failed',
      kills: () => Array.from({ length: KILL_RETRY_TRIES }, () => cannedErr(errTmuxKillFailed())),
      tries: KILL_RETRY_TRIES,
      killFailed: true,
      live: true,
    },
    {
      label: 'a survivor-naming ErrTmuxKillFailed, then a success (the survivor version only) does not mark it',
      kills: () => [cannedErr(errTmuxKillFailed(undefined, 'pane-process-survived')), cannedOk(cannedKillResult(true))],
      tries: 2,
      killFailed: false,
      live: false,
    },
    {
      label: 'a survivor-naming ErrTmuxKillFailed, then ErrTmuxUnresponsive for the remaining tries (the ordinary kill-failure alert) marks it kill-failed',
      kills: () => [cannedErr(errTmuxKillFailed(undefined, 'pane-process-survived')), ...Array.from({ length: KILL_RETRY_TRIES - 1 }, (): KillQueue[number] => cannedErr(errTmuxUnresponsive('kill')))],
      tries: KILL_RETRY_TRIES,
      killFailed: true,
      live: true,
    },
    { label: 'a success with kill_sent true does not mark or end it', kills: () => [cannedOk(cannedKillResult(true))], tries: 1, killFailed: false, live: false },
    { label: 'a success with kill_sent false does not mark or end it', kills: () => [cannedOk(cannedKillResult(false))], tries: 1, killFailed: false, live: false },
    {
      label: 'a CONFLICT does not mark or end it',
      kills: () => [cannedErr(errTmuxSessionConflict('kill', 'different-id'))],
      tries: 1,
      killFailed: false,
      live: true,
    },
  ])("bravo removed, its teardown kill: $label; the next read of the old row ends the hold when it reads finished, and keeps it and its mark when it reads live (real launch)", async ({ kills, tries, killFailed, live }) => {
    const killQueue: KillQueue = []
    const { run, personas } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { killQueue } })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const bravoId = personaInstanceId(bravoKey)
    killQueue.push(...kills())
    const adFrom = run.composition!.agentDirectorCalls.length

    const { applying } = await confirmConfig(run, [alpha!])
    await driveTeardownKillTries(run, tries)
    await applying

    expect(callsOnSince(run, bravoId, adFrom).filter((call) => call.startsWith('kill '))).toHaveLength(tries)
    expect(h.rowOf('bravo')?.state).toBe(live ? 'waiting' : 'ended')
    // The hold step 1 began is still there, whatever the kill did; marked only when its tries decided the ordinary alert.
    const hold = stepOneHold('bravo', bravo!.working_directory, killFailed)
    expect(run.oldLifeHolds.snapshot()).toEqual([hold])
    expect(run.oldLifeHolds.waitsOnKillFailed(holdPersonaOf(bravo!))).toBe(killFailed)
    expect(holdLines(run)).toEqual([oldLifeHoldBeganLine(stepOneHold('bravo', bravo!.working_directory))])

    // The next read of the old row (the retry timer's row read): ended ends the hold with one end line, then the
    // end-retry observer's line (no persona waited); live keeps it as it is.
    expect((await readPersonaRowState(bravoKey)).state).toBe(live ? 'waiting' : 'ended')

    expect(run.oldLifeHolds.snapshot()).toEqual(live ? [hold] : [])
    const readName = `${RETRY_ROW_READ_SITE.site}: ${RETRY_ROW_READ_SITE.what}`
    expect(holdLines(run).slice(1)).toEqual(
      live ? [] : [oldLifeHoldEndedLine(hold, OLD_LIFE_HOLD_END_READ_ENDED, readName), oldLifeHoldEndRetryLine(bravoId, [], [])],
    )
    expect(run.clock.pendingCount()).toBe(0)
    expectNoPostNoLeak(run)
  })

  // the hold now refuses the launch. The wait the gate starts
  // meets a CONFLICT at its kill here, so its round ends with the hold kept;
  // how the wait goes on and ends is the block's.
  test("a rename whose teardown kill fails leaves the old key's hold, marked kill-failed, on the working directory the new key names: the new key is recorded as waiting on it and held, its bring-up's launch answering sequence-waiting with no agent-director call on its id and its retry timer armed (real launch)", async () => {
    const killQueue: KillQueue = []
    const { run, personas } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { killQueue } })
    const [alpha, bravo] = personas
    const renamed = { ...withIndependentDestination(bravo!), name: 'bravo2' }
    const renamedKey = h.key('bravo2')
    for (let i = 0; i < KILL_RETRY_TRIES; i++) killQueue.push(cannedErr(errTmuxKillFailed()))
    killQueue.push(cannedErr(errTmuxSessionConflict('kill', 'different-id')))

    const { applying } = await confirmConfig(run, [alpha!, renamed])
    await driveTeardownKillTries(run, KILL_RETRY_TRIES)
    await applying
    await until(() => waitEndLines(run, 'bravo').length === 1)

    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: bravo!.working_directory })
    const held = { ...stepOneHold('bravo', bravo!.working_directory, true), waiting: [renamedKey] }
    expect(run.oldLifeHolds.snapshot()).toEqual([held])
    expect(run.oldLifeHolds.holdsWaitedOnBy(holdPersonaOf(renamed))).toEqual([held])
    expect(run.oldLifeHolds.waitsOnKillFailed(holdPersonaOf(renamed))).toBe(true)
    expect(launchesOf(run, 'bravo2')).toEqual([{ op: 'launch', key: renamedKey, via: 'apply', action: 'sequence-waiting' }])
    expect(instanceCallsSince(run, 'bravo2', 0)).toEqual([])
    expect(run.composition!.agentDirectorCalls.filter((call) => call.id === personaInstanceId(renamedKey))).toEqual([])
    expect(run.retryTimers!.armedKeys()).toEqual([renamedKey])
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo2'))
    expectNoPostNoLeak(run)
  })

  test("the session manager reads the real-launch run's own hold set, the controller's: a stopped run's is no longer read, a run without the real launch installs none, a restart starts with a new, empty set and installs it, and the cleanup leaves none installed", async () => {
    const { run, personas } = await running(['alpha', 'bravo', 'charlie', 'delta'], REAL_LAUNCH)
    const [alpha, bravo, charlie, delta] = personas
    const [bravoId, charlieId, deltaId] = keysOf('bravo', 'charlie', 'delta').map(personaInstanceId)
    /** A read the session manager notes: no row, which ends a hold on `id` in the installed set. */
    const noRow = (id: string) => noteOldLifeRowRead(id, { kind: OLD_LIFE_ROW_READ_NO_ROW }, 'test read')
    await applyConfig(run, [alpha!, charlie!, delta!])
    const bravoHold = stepOneHold('bravo', bravo!.working_directory)
    expect(run.oldLifeHolds.snapshot()).toEqual([bravoHold])
    expectNoPostNoLeak(run)
    await run.stop()
    noRow(bravoId)
    expect(run.oldLifeHolds.snapshot()).toEqual([bravoHold])

    const plain = await h.start()
    expect(plain.oldLifeHolds.snapshot()).toEqual([])
    noRow(bravoId)
    expect(run.oldLifeHolds.snapshot()).toEqual([bravoHold])
    await plain.stop()

    const restarted = await h.startDetecting(REAL_LAUNCH)
    await restarted.ticks.tick()
    expect(restarted.oldLifeHolds.snapshot()).toEqual([])
    await applyConfig(restarted, [alpha!])
    expect(restarted.oldLifeHolds.snapshot()).toEqual([stepOneHold('charlie', charlie!.working_directory), stepOneHold('delta', delta!.working_directory)])
    // Installed: the session manager's noted read ends the restarted run's hold, and never the stopped run's.
    noRow(charlieId)
    noRow(bravoId)
    expect(restarted.oldLifeHolds.snapshot()).toEqual([stepOneHold('delta', delta!.working_directory)])
    expect(run.oldLifeHolds.snapshot()).toEqual([bravoHold])
    expectNoPostNoLeak(restarted)

    // After the cleanup no set is installed: the noted read leaves delta's hold (its directory removed with the harness).
    await h.cleanup()
    h = makeReloadHarness({ personaConfigDirs: true })
    noRow(deltaId)
    expect(restarted.oldLifeHolds.snapshot().map((hold) => hold.instanceId)).toEqual([deltaId])
  })
})

// ---------------------------------------------------------------------------
// What a hold refuses, end to end (bullet 2,
//)
//
// Real launch with the old-life wait installed (the harness's default): a launch the
// old-life gate holds back starts the hold's wait (the live-row sequence's
// kill and `find-missing` steps on the old key, with no launch) and arms the
// waiting persona's retry timer on the run's retry timers; each later retry
// is held back again and starts the next round; the hold's end retries the
// waiting persona at once (the end-retry observer). Each round's kill takes
// the next answer on the stub's kill queue; `driveUntil` moves `run.clock`
// to each timer in turn (kill tries, retries, `find-missing` waits). The
// startup-errors entries are the run's log-only record
// (`run.composition.killFailureEntries`). How a wait's answers map to
// entries, outages and alerts, one class at a time, is
// tests/old-life-wait.test.ts's; the gate's unit cases are
// tests/session-manager.test.ts's.
// ---------------------------------------------------------------------------

/** The stub's `find-missing` answers, in order (each run takes the next; an empty queue answers no row). */
type FindMissingQueue = NonNullable<StubClientOptions['findMissingQueue']>

/** The old-life wait's end lines for the old key `name` (one per round), in order: those with the head its end lines share (`waitEndLinePrefix`). */
function waitEndLines(run: ReloadRun, name: string): string[] {
  const key = h.key(name)
  const head = waitEndLinePrefix(personaInstanceId(key), key)
  return run.logs.filter((line) => line.startsWith(head))
}

/**
 * Yield turns, then move `run.clock` to its next timer, until `cond` holds;
 * fails when nothing is pending and `cond` does not hold, or after 40 moves.
 */
async function driveUntil(run: ReloadRun, cond: () => boolean): Promise<void> {
  for (let moves = 0; moves < 40; moves++) {
    await turns()
    if (cond()) return
    const next = run.clock.pending().map((timer) => timer.dueAt)
    if (next.length === 0) break
    await run.clock.advanceTo(Math.min(...next))
  }
  await turns()
  expect(cond()).toBe(true)
}

/**
 * The calls on `ids` and every `find-missing` run, from `from` (an
 * `agentDirectorCalls` length) up to and including the first spawn of
 * `spawnId`, as `<verb> <id> <result>` (`findMissing <result>` for a run).
 */
function rowCallsUntilSpawnOf(run: ReloadRun, from: number, spawnId: string, ids: readonly string[]): string[] {
  const calls = adCallsSince(run, from).filter((c) => c.verb === 'findMissing' || (c.id !== undefined && ids.includes(c.id)))
  const spawnAt = calls.findIndex((c) => c.verb === 'spawn' && c.id === spawnId)
  return calls.slice(0, spawnAt === -1 ? undefined : spawnAt + 1).map((c) => (c.verb === 'findMissing' ? `findMissing ${c.result}` : `${c.verb} ${c.id} ${c.result}`))
}

/** The class labels of the run's startup-errors entries, in order. */
function entryLabels(run: ReloadRun): string[] {
  return run.composition!.killFailureEntries.map((entry) => entry.classLabel)
}

/** `n` kill answers of ErrTmuxKillFailed: a kill that fails after all its tries (the ordinary alert). */
function failedKills(n = KILL_RETRY_TRIES): KillQueue {
  return Array.from({ length: n }, () => cannedErr(errTmuxKillFailed()))
}

describe('no persona is brought up into a directory an old life holds; once the old row reads ended or is listed missing, it comes up at once by a plain first spawn (real launch)', () => {
  test.each<{ label: string; end: 'ended' | 'ids' }>([
    { label: "the old row set ended, read by the wait's next round", end: 'ended' },
    { label: "the old row, still live after the wait's next kill, listed in a find-missing run's ids", end: 'ids' },
  ])("a rename whose teardown kill fails: bravo2 is held back while bravo's row is live, the wait makes only kill, status, get and find-missing calls on the old key, its CONFLICT and its kill failure each write one entry and end nothing; $label, bravo2's first spawn is plain and comes only after that read", async ({ end }) => {
    const killQueue: KillQueue = []
    const findMissingQueue: FindMissingQueue = []
    const [bravoKey, renamedKey] = keysOf('bravo', 'bravo2')
    const [bravoId, renamedId] = [bravoKey, renamedKey].map(personaInstanceId)
    let rowSurvivesKill = false
    const { run, personas } = await running(['alpha', 'bravo'], {
      realLaunch: true,
      agentDirector: { killQueue, findMissingQueue },
      killLeavesRowLive: (id) => rowSurvivesKill && id === bravoId,
    })
    const [alpha, bravo] = personas
    const renamed = { ...withIndependentDestination(bravo!), name: 'bravo2' }
    const alphaUntouched = watchUntouched(run, 'alpha')
    const adFrom = run.composition!.agentDirectorCalls.length
    const bravoFrom = run.composition!.instanceCallsOf('bravo').length
    // The teardown's tries, then the wait's first round: a CONFLICT at its kill.
    killQueue.push(...failedKills(), cannedErr(errTmuxSessionConflict('kill', 'different-id')))

    const { applying } = await confirmConfig(run, [alpha!, renamed])
    await driveTeardownKillTries(run, KILL_RETRY_TRIES)
    await applying
    await until(() => waitEndLines(run, 'bravo').length === 1)

    // Step 5's bring-up was held back with no call on bravo2's id, started the wait and armed bravo2 only.
    expect(launchesOf(run, 'bravo2')).toEqual([{ op: 'launch', key: renamedKey, via: 'apply', action: 'sequence-waiting' }])
    expect(run.logs.filter((line) => line === oldLifeGateLine(spawnForPersona.name, renderPersonaRef('bravo2', renamedKey), realpathSync(bravo!.working_directory), bravoId, LIVE_ROW_START_STARTED))).toHaveLength(1)
    expect(run.retryTimers!.armedKeys()).toEqual([renamedKey])
    // The teardown's alert, then the wait's CONFLICT: one persona-teardown-notice entry "during the wait".
    expect(entryLabels(run)).toEqual([TEARDOWN_ALERT_CLASS, PERSONA_TEARDOWN_NOTICE_LABEL])
    expect(run.composition!.killFailureEntries[1]!.entry).toContain(PERSONA_TEARDOWN_NOTICE_DURING_WAIT)

    // The retry timer's next retry is held back again and starts the next round, whose kill fails after its tries.
    killQueue.push(...failedKills())
    await driveUntil(run, () => waitEndLines(run, 'bravo').length === 2)

    expect(entryLabels(run)).toEqual([TEARDOWN_ALERT_CLASS, PERSONA_TEARDOWN_NOTICE_LABEL, PERSONA_KILL_FAILED_LABEL])
    expect(run.composition!.killFailureEntries[2]!.entry).toContain(bravoId)
    // The wait's alert line: the old key's ordinary version, on the not-configured, log-only route.
    expect(run.logs.filter((line) => line === killFailureLoggedLine(bravoKey, KILL_FAILURE_VERSION_ORDINARY, PERSONA_KILL_FAILED_LABEL, KILL_FAILURE_ROUTE_NOT_CONFIGURED))).toHaveLength(1)
    // Neither ended the wait: the row is live, the hold is on (kill-failed, bravo2 waiting), bravo2 not brought up.
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: bravo!.working_directory })
    expect(run.oldLifeHolds.snapshot()).toEqual([{ ...stepOneHold('bravo', bravo!.working_directory, true), waiting: [renamedKey] }])
    expect(instanceCallsSince(run, 'bravo2', 0)).toEqual([])
    // The retry that started that round met the restart path's old-life hook (as main() binds it): no launch, one hook line.
    expect(launchesOf(run, 'bravo2').map((r) => r.action)).toEqual(['sequence-waiting'])
    expect(run.logs.filter((line) => line === oldLifeGateLine('runRestartWork', `persona=${renamedKey}`, realpathSync(bravo!.working_directory), bravoId, LIVE_ROW_START_STARTED))).toHaveLength(1)
    expect(run.retryTimers!.armedKeys()).toEqual([renamedKey])

    // The old row ends: set ended, or listed in the next find-missing run's ids with the row still live.
    if (end === 'ended') h.seedRow(bravo!, { state: 'ended' })
    else {
      // That round's kill answers kill_sent false (nothing was signalled), which ends nothing:
      // only the run's ids end the hold.
      rowSurvivesKill = true
      killQueue.push(cannedOk(cannedKillResult(false)))
      findMissingQueue.push(cannedOk(cannedFindMissing({ rows: { [bravoId]: 'ids' } })))
    }
    await driveUntil(run, () => instanceCallsSince(run, 'bravo2', 0).length > 0)
    await until(() => run.retryTimers!.armedKeys().length === 0)

    // bravo2's first spawn is plain, after the read that ended the hold, from the hold's end at once: each retry
    // before it (the one that started the last round included) was held back by the restart path's old-life hook,
    // with no launch, each starting the next round.
    expect(launchesOf(run, 'bravo2').map((r) => [r.via, r.action])).toEqual([
      ['apply', 'sequence-waiting'],
      ['unavailable-retry', 'spawned'],
    ])
    expect(run.logs.filter((line) => line === oldLifeGateLine('runRestartWork', `persona=${renamedKey}`, realpathSync(bravo!.working_directory), bravoId, LIVE_ROW_START_STARTED))).toHaveLength(2)
    // One end line per round: the CONFLICT and the kill failure keep the hold (the second marks it), each arming bravo2;
    // the last round's read ends the hold, arming no one.
    expect(waitEndLines(run, 'bravo')).toEqual([
      waitEndLine(bravoId, bravoKey, { kind: OLD_LIFE_WAIT_END_REFUSED, kept: true }, [renamedKey]),
      waitEndLine(bravoId, bravoKey, { kind: OLD_LIFE_WAIT_END_KILL_FAILED, kept: true, marked: true }, [renamedKey]),
      waitEndLine(bravoId, bravoKey, { kind: OLD_LIFE_WAIT_END_HOLD_ENDED, kept: false }, []),
    ])
    expect(instanceCallsSince(run, 'bravo2', 0)).toEqual(['spawn ok'])
    expect(lastSpawnOf(run, 'bravo2')).toMatchObject({ id: renamedId, reuse: false, cwd: bravo!.working_directory })
    const teardownTries = [`kill ${bravoId} ErrTmuxKillFailed`, `status ${bravoId} ok`, `kill ${bravoId} ErrTmuxKillFailed`, `status ${bravoId} ok`, `kill ${bravoId} ErrTmuxKillFailed`]
    const finalRound = end === 'ended' ? [`kill ${bravoId} ok`, `get ${bravoId} ok`] : [`kill ${bravoId} ok`, `get ${bravoId} ok`, 'findMissing ok']
    expect(rowCallsUntilSpawnOf(run, adFrom, renamedId, [bravoId, renamedId])).toEqual([
      ...teardownTries,
      `kill ${bravoId} ErrTmuxSessionConflict`,
      ...teardownTries,
      ...finalRound,
      `spawn ${renamedId} ok`,
    ])
    // Every scripted kill answer was taken: in the ids variant, the final round's kill took kill_sent false.
    expect(killQueue).toEqual([])
    expect(run.logs.filter((line) => line === oldLifeHoldEndRetryLine(bravoId, [renamedKey], []))).toHaveLength(1)
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    // The old key: only kills of its row, never a spawn, resume or delete, and never a retry timer.
    expect(instanceCallsSince(run, 'bravo', bravoFrom).every((call) => call.startsWith('kill '))).toBe(true)
    expect(run.retryTimers!.view(bravoKey)).toBeUndefined()
    // Nothing more was written once the hold ended; alpha untouched; nothing posted; no timer left.
    expect(run.composition!.killFailureEntries).toHaveLength(3)
    alphaUntouched()
    expect(run.clock.pendingCount()).toBe(0)
    expectNoPostNoLeak(run)
  })

  test("a removal whose teardown kill fails, then charlie added in bravo's old working directory: charlie is held back the same way, with no call on its id, until the old row reads ended, then comes up at once by a plain first spawn", async () => {
    const killQueue: KillQueue = []
    const { run, personas } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { killQueue } })
    const [alpha, bravo] = personas
    const [bravoId, charlieKey] = [personaInstanceId(h.key('bravo')), h.key('charlie')]
    const charlieId = personaInstanceId(charlieKey)
    killQueue.push(...failedKills())
    const { applying } = await confirmConfig(run, [alpha!])
    await driveTeardownKillTries(run, KILL_RETRY_TRIES)
    await applying
    // No persona waits yet: the hold is on, marked, and no wait runs.
    expect(run.oldLifeHolds.snapshot()).toEqual([stepOneHold('bravo', bravo!.working_directory, true)])
    expect(waitEndLines(run, 'bravo')).toEqual([])
    const charlie = h.persona('charlie', { working_directory: bravo!.working_directory })
    h.writeCredentials(charlie)
    const adFrom = run.composition!.agentDirectorCalls.length
    // The wait's first round meets a CONFLICT, so the hold goes on.
    killQueue.push(cannedErr(errTmuxSessionConflict('kill', 'different-id')))

    await applyConfig(run, [alpha!, charlie])
    await until(() => waitEndLines(run, 'bravo').length === 1)

    expect(launchesOf(run, 'charlie')).toEqual([{ op: 'launch', key: charlieKey, via: 'apply', action: 'sequence-waiting' }])
    expect(run.logs.filter((line) => line === oldLifeGateLine(spawnForPersona.name, renderPersonaRef('charlie', charlieKey), realpathSync(bravo!.working_directory), bravoId, LIVE_ROW_START_STARTED))).toHaveLength(1)
    expect(run.oldLifeHolds.snapshot()).toEqual([{ ...stepOneHold('bravo', bravo!.working_directory, true), waiting: [charlieKey] }])
    expect(run.composition!.agentDirectorCalls.filter((call) => call.id === charlieId)).toEqual([])
    expect(run.retryTimers!.armedKeys()).toEqual([charlieKey])

    h.seedRow(bravo!, { state: 'ended' })
    await driveUntil(run, () => run.composition!.instanceCallsOf('charlie').length > 0)
    await until(() => run.retryTimers!.armedKeys().length === 0)

    expect(launchesOf(run, 'charlie').at(-1)).toEqual({ op: 'launch', key: charlieKey, via: 'unavailable-retry', action: 'spawned' })
    expect(instanceCallsSince(run, 'charlie', 0)).toEqual(['spawn ok'])
    expect(lastSpawnOf(run, 'charlie')).toMatchObject({ id: charlieId, reuse: false, cwd: bravo!.working_directory })
    expect(rowCallsUntilSpawnOf(run, adFrom, charlieId, [bravoId, charlieId]).slice(-3)).toEqual([`kill ${bravoId} ok`, `get ${bravoId} ok`, `spawn ${charlieId} ok`])
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    expect(run.clock.pendingCount()).toBe(0)
    expectNoPostNoLeak(run)
  })

  test("a stopped run leaves nothing of the hold's refusal behind: its retry timers are closed with no timer pending, and the next real-launch run without the wait installed starts no wait on a hold its apply begins (the stopped run's wait bindings were removed)", async () => {
    const killQueue: KillQueue = []
    const { run, personas } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { killQueue } })
    const [alpha, bravo] = personas
    const renamedKey = h.key('bravo2')
    killQueue.push(...failedKills(), cannedErr(errTmuxSessionConflict('kill', 'different-id')))
    const { applying } = await confirmConfig(run, [alpha!, { ...withIndependentDestination(bravo!), name: 'bravo2' }])
    await driveTeardownKillTries(run, KILL_RETRY_TRIES)
    await applying
    await until(() => waitEndLines(run, 'bravo').length === 1)
    expect(run.retryTimers!.armedKeys()).toEqual([renamedKey])
    expect(run.clock.pendingCount()).toBe(1)

    await run.stop()

    expect(run.retryTimers!.armedKeys()).toEqual([])
    expect(run.clock.pendingCount()).toBe(0)
    const next = await h.startDetecting({ ...REAL_LAUNCH, oldLifeWait: false })
    await next.ticks.tick()
    await applyConfig(next, [alpha!])
    // The removal of bravo2 (applied before the stop) begins a hold on its key in the new run's set.
    const renamedId = personaInstanceId(renamedKey)
    expect(next.oldLifeHolds.holdOf(renamedId)).toBeDefined()
    expect(ensureOldLifeWait(renamedId)).toBe(LIVE_ROW_START_NOT_INSTALLED)
    expect(next.retryTimers!.armedKeys()).toEqual([])
    expectNoPostNoLeak(next)
  })

  // exception: the hold step 1 begins on cscb_bravo is on the directory the new half names, and is on the
  // new half's own row, so the old-life gate leaves the new half to the retired-key rule.
  test("a destructive modify of credentials_file whose teardown kill fails: the new half, whose own row is the old life, goes through the live-row sequence with the retired-key flag; its own launch starts no old-life wait on cscb_<key> and records no waiter (real launch, the wait installed)", async () => {
    const killQueue: KillQueue = []
    const { run, personas } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { killQueue } })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const bravoId = personaInstanceId(bravoKey)
    const bravoRef = renderPersonaRef('bravo', bravoKey)
    killQueue.push(...failedKills())
    const moved = movedCredentials(bravo!)
    const instanceFrom = run.composition!.instanceCallsOf('bravo').length
    const logFrom = run.logs.length

    const { applying } = await confirmConfig(run, [alpha!, moved])
    await driveTeardownKillTries(run, KILL_RETRY_TRIES)
    await applying
    await until(() => !run.sequenceRunning('bravo'))

    expect(launchesOf(run, 'bravo').at(-1)).toEqual({ op: 'launch', key: bravoKey, via: 'apply', action: 'sequence-waiting' })
    expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual([
      'kill ErrTmuxKillFailed',
      'kill ErrTmuxKillFailed',
      'kill ErrTmuxKillFailed',
      'reuse-spawn ErrInstanceIdCollision',
      'kill ok',
      'reuse-spawn ok',
    ])
    expect(run.logs.filter((l) => l === liveRowSequenceLaunchLine(bravoRef, { kind: LIVE_ROW_LAUNCH_REUSE, reason: LIVE_ROW_LAUNCH_REASON_RETIRED_KEY }))).toHaveLength(1)
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: bravoId, reuse: true, cwd: bravo!.working_directory })
    // No wait and no waiter: no wait line at all, and the hold the sequence's own read of the killed row ended
    // had no persona recorded as waiting on it (the gate would have recorded bravo).
    const since = run.logs.slice(logFrom)
    expect(since.filter((line) => line.startsWith(`[slack] ${OLD_LIFE_WAIT_SITE}`))).toEqual([])
    expect(since.filter((line) => line === oldLifeHoldEndRetryLine(bravoId, [], []))).toHaveLength(1)
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    expect(run.retryTimers!.armedKeys()).toEqual([])
    expect(run.clock.pendingCount()).toBe(0)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// A destructive modify of a latched persona
// ---------------------------------------------------------------------------

/**
 * The leftover refusal of a reuse spawn over a finished row (recorded `ended`; the row left as it was): what a
 * destructive modify's new half can meet, its key retired by step 1, so its launch is a reuse spawn of the id over
 * the row its old half's teardown killed and kept.
 */
const REUSE_LEFTOVER = REUSE_SPAWN_CONFLICT_CASE_ROWS.find(
  (row) => row.stubCase === 'leftover' && row.rowState.kind === 'read' && row.rowState.state === 'ended',
)!

/** The stub's spawn answers, in order (each spawn that reaches the stub takes the next; an empty queue spawns). */
type SpawnQueue = NonNullable<StubClientOptions['spawnQueue']>

/** A post's channel and text. */
function postOf(call: StubWebCall): { channel: string; text: string } {
  const { channel, text } = call.args as { channel: string; text: string }
  return { channel, text }
}

describe('a destructive modify does not carry a latch over to its new half, which latches, with one post to its own destination, only if it meets the same CONFLICT itself (real launch)', () => {
  beforeEach(useConfigDirs)

  test.each<{ label: string; again: boolean }>([
    { label: 'its reuse spawn succeeds: up and unlatched, nothing posted', again: false },
    { label: 'its reuse spawn meets the same CONFLICT: latched again with exactly one post, to the new declaration’s destination', again: true },
  ])("bravo, latched by a CONFLICT at its reuse spawn over its kept row, is destructively modified (working directory and destination moved): the old half's teardown forgets the latch and posts nothing, and the new half's spawn reaches agent-director; $label; alpha gets no call", async ({ again }) => {
    const spawnQueue: SpawnQueue = []
    const { run, personas } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { spawnQueue } })
    const [alpha, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const bravoId = personaInstanceId(bravoKey)
    const oldDestination = bravo!.permission_prompts!
    expect(run.latch.isLatched(alphaKey)).toBe(false)
    expect(run.latch.isLatched(bravoKey)).toBe(false)

    // A first destructive modify latches bravo: its reuse spawn over the row the teardown kept meets the leftover refusal.
    spawnQueue.push(cannedErr(REUSE_LEFTOVER.build()))
    const latchedDeclaration = movedDirectory(bravo!)
    await applyConfig(run, [alpha!, latchedDeclaration])
    expect(run.lifecycle.records.filter((r) => r.op === 'launch' && r.key === bravoKey).at(-1)?.action).toBe('latched')
    expect(run.latch.record(bravoKey)).toMatchObject({
      latchCase: REUSE_LEFTOVER.latchCase,
      refusedOperation: REUSE_LEFTOVER.refusedOperation,
      rowState: REUSE_LEFTOVER.rowState,
    })
    // The old life's row, killed and kept by the teardown; the refused reuse left it as it was.
    expect(h.rowOf('bravo')).toMatchObject({ state: 'ended', cwd: bravo!.working_directory })
    expect(run.episodeNotices).toEqual([{ key: bravoKey, text: REUSE_LEFTOVER.notice.text }])
    const posted = formatPersonaNotice({ name: 'bravo', key: bravoKey }, REUSE_LEFTOVER.notice.text)
    expect(run.slackPosts().map(postOf)).toEqual([{ channel: latchedDeclaration.permission_prompts, text: posted }])

    // The second destructive modify: a new working directory, and a destination no other persona claims.
    const newDestination = h.persona('charlie').permission_prompts!
    const moved = h.persona('bravo', {
      working_directory: join(dirname(bravo!.working_directory), 'moved-again'),
      channels: [...bravo!.channels!, { id: newDestination, delivery: 'all' }],
      permission_prompts: newDestination,
    })
    h.makeWorkingDirectory(moved)
    if (again) spawnQueue.push(cannedErr(REUSE_LEFTOVER.build()))
    const alphaUntouched = watchUntouched(run, 'alpha')
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    const adFrom = run.composition!.agentDirectorCalls.length
    const noticesFrom = run.episodeNotices.length
    const postsFrom = run.slackPosts().length
    const gate = run.lifecycle.hold('bring-up', bravoKey)
    const cp = run.checkpoint()

    const { applying } = await confirmConfig(run, [alpha!, moved])
    await gate.entered
    // Between the halves: the teardown forgot the latch, silently.
    expect(run.latch.isLatched(bravoKey)).toBe(false)
    expect(run.episodeNotices.slice(noticesFrom)).toEqual([])
    expect(run.slackPosts().slice(postsFrom)).toEqual([])
    gate.release()
    await applying
    await turns()

    // One teardown and one bring-up for bravo; its launch reached agent-director (a reuse spawn, never held as latched before the call).
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply', action: again ? 'latched' : SPAWN_ACTION_FRESH_RETIRED },
    ])
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual([
      'kill ok',
      `reuse-spawn ${again ? REUSE_LEFTOVER.build().name : 'ok'}`,
    ])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: bravoId, cwd: moved.working_directory })
    const newPosts = run.slackPosts().slice(postsFrom).map(postOf)
    if (again) {
      // Latched again with a new record and exactly one post, to the new declaration's destination only.
      expect(run.latch.record(bravoKey)).toMatchObject({
        latchCase: REUSE_LEFTOVER.latchCase,
        refusedOperation: REUSE_LEFTOVER.refusedOperation,
        rowState: REUSE_LEFTOVER.rowState,
      })
      expect(run.episodeNotices.slice(noticesFrom)).toEqual([{ key: bravoKey, text: REUSE_LEFTOVER.notice.text }])
      expect(newPosts).toEqual([{ channel: newDestination, text: posted }])
      expect(h.rowOf('bravo')).toMatchObject({ state: 'ended', cwd: bravo!.working_directory })
    } else {
      expect(run.latch.isLatched(bravoKey)).toBe(false)
      expect(run.episodeNotices.slice(noticesFrom)).toEqual([])
      expect(newPosts).toEqual([])
      expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: moved.working_directory })
    }
    expect(newPosts.filter((p) => p.channel === oldDestination)).toEqual([])
    expect(run.isUp('bravo')).toBe(true)
    // alpha: never latched, no lifecycle record, dependency call, agent-director call or Slack activity.
    expect(run.latch.isLatched(alphaKey)).toBe(false)
    alphaUntouched()
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(adCallsSince(run, adFrom).filter((c) => c.id !== bravoId)).toEqual([])
    await expectNothingPendingAfter(run)
    assertNoLeak(run.captured())
  })
})

// ---------------------------------------------------------------------------
// A destructive modify of a persona held on ErrInvalidFlags
// ---------------------------------------------------------------------------

describe('a destructive modify ends a held persona\'s ErrInvalidFlags hold at its old half\'s teardown, so its new half launches unheld, with no alert (real launch)', () => {
  beforeEach(useConfigDirs)

  test("bravo, held because its relaunch's reuse spawn answered ErrInvalidFlags, is destructively modified (working directory moved): the old half's teardown forgets the hold and posts nothing, the new half's bring-up launches bravo (not refused as held), and alpha gets no call", async () => {
    const spawnQueue: SpawnQueue = []
    const { run, personas } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { spawnQueue } })
    const [alpha, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const bravoId = personaInstanceId(bravoKey)
    expect(run.invalidFlagsHold.isHeld(bravoKey)).toBe(false)

    // Hold bravo: its row finished in another directory, so its relaunch
    // replaces the row by a reuse spawn of the same id, which answers
    // ErrInvalidFlags. No version re-check is installed (it answers not
    // running), so bravo is held under no version; one alert.
    h.seedRow(bravo!, { state: 'ended', cwd: join(dirname(bravo!.working_directory), 'elsewhere') })
    spawnQueue.push(cannedErr(errInvalidFlags('spawn')))
    const heldFrom = run.composition!.instanceCallsOf('bravo').length
    expect(await run.relaunch('bravo')).toBe('skipped')
    await turns()
    expect(instanceCallsSince(run, 'bravo', heldFrom).at(-1)).toBe('reuse-spawn ErrInvalidFlags')
    expect(instanceCallsSince(run, 'bravo', heldFrom).filter((c) => c.startsWith('kill') || c.startsWith('delete'))).toEqual([])
    expect(run.invalidFlagsHold.isHeld(bravoKey)).toBe(true)
    expect(run.invalidFlagsHold.beganUnder(bravoKey)).toBeUndefined()
    expect(run.episodeNotices).toEqual([{ key: bravoKey, text: INVALID_FLAGS_HOLD_ALERT_TEXT }])
    // While held, a further relaunch makes no agent-director call.
    const whileHeld = run.composition!.instanceCallsOf('bravo').length
    expect(await run.relaunch('bravo')).toBe('skipped')
    expect(instanceCallsSince(run, 'bravo', whileHeld)).toEqual([])

    const moved = movedDirectory(bravo!)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    const adFrom = run.composition!.agentDirectorCalls.length
    const callsFrom = run.composition!.calls.length
    const noticesFrom = run.episodeNotices.length
    const postsFrom = run.slackPosts().length
    const gate = run.lifecycle.hold('bring-up', bravoKey)
    const cp = run.checkpoint()

    const { applying } = await confirmConfig(run, [alpha!, moved])
    await gate.entered
    // Between the halves: the teardown forgot the hold, silently.
    expect(run.invalidFlagsHold.isHeld(bravoKey)).toBe(false)
    expect(run.episodeNotices.slice(noticesFrom)).toEqual([])
    expect(run.slackPosts().slice(postsFrom)).toEqual([])
    gate.release()
    await applying
    await turns()

    // One teardown and one bring-up for bravo; its launch reached agent-director and brought it up.
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED },
    ])
    // Its key retired by step 1: the new half's launch is a reuse spawn of the same id over the kept row.
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(['kill ok', 'reuse-spawn ok'])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ id: bravoId, cwd: moved.working_directory })
    // The hold forgotten in the teardown's first group and again once its launch in flight settled.
    expect(run.composition!.calls.slice(callsFrom).filter(([member]) => member === 'forgetInvalidFlagsHold')).toEqual([
      ['forgetInvalidFlagsHold', bravoKey],
      ['forgetInvalidFlagsHold', bravoKey],
    ])
    expect(run.invalidFlagsHold.isHeld(bravoKey)).toBe(false)
    expect(run.episodeNotices.slice(noticesFrom)).toEqual([])
    expect(run.slackPosts().slice(postsFrom)).toEqual([])
    expect(run.isUp('bravo')).toBe(true)
    // alpha: never held, no lifecycle record, dependency call, agent-director call or Slack activity.
    expect(run.invalidFlagsHold.isHeld(alphaKey)).toBe(false)
    alphaUntouched()
    expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])
    expect(adCallsSince(run, adFrom).filter((c) => c.id !== bravoId)).toEqual([])
    await expectNothingPendingAfter(run)
    assertNoLeak(run.captured())
  })
})

describe('reply-reminder configuration applies without relaunching', () => {
  const monitors: ReplyReminders[] = []
  afterEach(async () => { for (const monitor of monitors.splice(0)) await monitor.stop() })

  /** Observe the same AD life on either side of a real confirmed reload. */
  async function observeAcrossConfirmation(run: ReloadRun, names: string[]) {
    const errors: unknown[] = []
    const monitor = createReplyReminders({
      queue: run.queue, clock: run.clock,
      getRow: async () => undefined,
      ready: key => run.isUp(names.find(name => h.key(name) === key)!),
      enabled: key => run.serverConfig()!.personas.find(persona => persona.key === key)?.stop_hook_bootstrap === true,
      prepare: async () => {}, onError: (_key, error) => { errors.push(error) },
    })
    monitors.push(monitor)
    const rows = names.map(name => {
      const persona = run.serverConfig()!.personas.find(p => p.key === h.key(name))!
      const row = h.rowOf(name)!
      return cannedGetResult({ ...row, state: 'working', labels: { ...row.labels, ...Object.fromEntries([REPLY_TOOL_PREALLOWED_LABEL.split('=')]) } }, persona, h.root)
    })
    async function delivered(name: string, i: number) {
      const key = h.key(name)
      const accepted = await run.queue.accept(key, slackInput())
      if (accepted.status !== 'accepted') throw new Error('reminder fixture acceptance failed')
      await run.queue.append(key, { v: 1, kind: 'fixed', seq: accepted.seq, parts: ['delivered body'] })
      await run.queue.append(key, { ...sentRecord(accepted.seq), at: run.clock.now(), session_id: rows[i]!.session_id })
      await run.queue.append(key, deliveredRecord(accepted.seq, run.clock.now()))
    }
    for (const [i, name] of names.entries()) {
      const key = h.key(name)
      if (!run.serverConfig()!.personas.find(persona => persona.key === key)!.stop_hook_bootstrap) continue
      await delivered(name, i)
      await monitor.observe(key, rows[i]!)
    }
    return async (enabled: boolean[]) => {
      for (const [i, name] of names.entries()) {
        const key = h.key(name)
        // Opt-in covers the next delivered message; opt-out suppresses the
        // pending reminder already observed in this same AD life.
        if (run.queue.items(key).length === 0) await delivered(name, i)
        await monitor.observe(key, rows[i]!)
        await monitor.observe(key, { ...rows[i]!, state: 'waiting' })
        const reminders = run.queue.items(key).filter(item => item.accepted.reminder_for !== undefined)
        expect(reminders.map(item => item.accepted.reminder_for)).toEqual(enabled[i] ? [1] : [])
      }
      expect(errors).toEqual([])
      assertNoLeak({ errors, captured: run.captured() })
    }
  }

  test.each([false, true])('an own toggle to %s takes effect on confirmation and keeps both instances', async enabled => {
    const { run, personas } = await running(['alpha', ['bravo', { stop_hook_bootstrap: !enabled }]], { ...REAL_LAUNCH, sessions: true })
    const [alpha] = personas
    const bravoKey = h.key('bravo')
    const sides = { alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }
    const sessions = { alpha: run.session('alpha'), bravo: run.session('bravo') }
    const rows = { alpha: h.rowOf('alpha'), bravo: h.rowOf('bravo') }
    const observe = await observeAcrossConfirmation(run, ['alpha', 'bravo'])
    const cp = run.checkpoint()
    const adFrom = run.composition!.agentDirectorCalls.length
    const lines = await previewConfig(run, [alpha!, h.persona('bravo', { stop_hook_bootstrap: enabled })])
    expect(lines).toContain(`persona ${renderPersonaRef('bravo', bravoKey)}: stop_hook_bootstrap changed: applied in place immediately, instance kept.`)
    expect(run.serverConfig()!.personas.find(p => p.key === bravoKey)!.stop_hook_bootstrap).toBe(!enabled)
    h.confirm()
    await run.ticks.tick()
    expect(run.serverConfig()!.personas.find(p => p.key === bravoKey)!.stop_hook_bootstrap).toBe(enabled)
    expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key: bravoKey, via: 'apply', settings: ['stop_hook_bootstrap'] }])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
    expect(run.session('alpha')).toBe(sessions.alpha!)
    expect(run.session('bravo')).toBe(sessions.bravo!)
    expect({ alpha: h.rowOf('alpha'), bravo: h.rowOf('bravo') }).toEqual(rows)
    await observe([true, enabled])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test('a default toggle updates inheritors immediately and keeps an explicit override', async () => {
    const { run, personas } = await running(['alpha', 'bravo', ['charlie', { stop_hook_bootstrap: true }]], { ...REAL_LAUNCH, top: { stop_hook_bootstrap: true } })
    const adFrom = run.composition!.agentDirectorCalls.length
    const observe = await observeAcrossConfirmation(run, ['alpha', 'bravo', 'charlie'])
    const cp = run.checkpoint()
    await previewConfig(run, personas, { stop_hook_bootstrap: false })
    h.confirm()
    await run.ticks.tick()
    expect(run.serverConfig()!.personas.map(p => [p.name, p.stop_hook_bootstrap])).toEqual([
      ['alpha', false], ['bravo', false], ['charlie', true],
    ])
    expect(run.since(cp).lifecycle).toEqual(keysOf('alpha', 'bravo').map(key => ({ op: 'update-in-place', key, via: 'apply', settings: ['stop_hook_bootstrap'] })))
    expect(adCallsSince(run, adFrom)).toEqual([])
    await observe([false, false, true])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

describe('reaction-only confirmation keeps every persona undisturbed', () => {
  test.each([
    { own: 'queued_ack_reaction', inherited: 'ack_reaction' },
    { own: 'ack_reaction', inherited: 'queued_ack_reaction' },
  ] as const)('own $own Off and inherited $inherited are recorded without lifecycle or template work', async ({ own, inherited }) => {
    const names = ['alpha', 'bravo', 'charlie']
    const { run, personas: [alpha, bravo, charlie] } = await running([
      'alpha', 'bravo', ['charlie', { [inherited]: 'peer-reaction' }],
    ], { ...REAL_WITH_SESSIONS, top: { [own]: 'original-own', [inherited]: 'original-default' } }, personas => {
      // Existing live rows suffice: confirmation needs the real lifecycle
      // composition, but no launch, process or delivery engine.
      for (const persona of personas) h.seedRow(persona, { state: 'waiting' })
    })
    const snapshot = () => Object.fromEntries(names.map(name => [name, {
      instance: personaInstanceId(h.key(name)), row: h.rowOf(name), side: slackSideOf(run, name),
    }]))
    const kept = snapshot()
    const sessions = names.map(name => run.session(name))
    for (const name of names) {
      expect(h.rowOf(name)?.state).toBe('waiting')
      expect(run.session(name)).toBeDefined()
      expect(run.isUp(name)).toBe(true)
    }
    const cp = run.checkpoint()
    const callsFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const before = run.controller.applied()
    const top = { [own]: 'original-own', [inherited]: 'new-default' }
    const edited = [{ ...alpha!, [own]: false }, bravo!, charlie!]

    const lines = await previewConfig(run, edited, top)
    expect(lines.filter(line => line.startsWith(`persona ${renderPersonaRef('alpha', h.key('alpha'))}: ${own} changed:`))).toHaveLength(1)
    const defaultLines = lines.filter(line => line.startsWith(`server-wide setting ${inherited} changed:`))
    expect(defaultLines).toHaveLength(1)
    expect(defaultLines[0]).toContain(`inherited by ${renderPersonaRef('alpha', h.key('alpha'))}, ${renderPersonaRef('bravo', h.key('bravo'))};`)
    expect(defaultLines[0]).not.toContain(renderPersonaRef('charlie', h.key('charlie')))
    expect(run.controller.applied()).toBe(before)
    expect(readAppliedPersonaConfig(h.paths.config, h.home).personas).toEqual(before!.config.personas)
    expectNoPostNoLeak(run)
    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.composition!.calls.slice(callsFrom)).toEqual([])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
    expect(snapshot()).toEqual(kept)
    names.forEach((name, index) => expect(run.session(name)).toBe(sessions[index]!))
    expect(run.controller.applied()).not.toBe(before)
    const expected = [
      { [own]: false, [inherited]: 'new-default', own_settings: { [own]: true, [inherited]: false } },
      { [own]: 'original-own', [inherited]: 'new-default', own_settings: { [own]: false, [inherited]: false } },
      { [own]: 'original-own', [inherited]: 'peer-reaction', own_settings: { [own]: false, [inherited]: true } },
    ]
    for (const config of [run.controller.applied()!.config, run.appliedConfigs.at(-1)!, readAppliedPersonaConfig(h.paths.config, h.home)]) {
      expect(config.personas).toMatchObject(expected)
    }
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run, { files: h.serverSideFiles(h.paths.config, ...[alpha!, bravo!, charlie!].map(p => p.credentials_file)) })
  })
})

describe('prompt-only confirmation keeps every persona undisturbed', () => {
  beforeEach(useConfigDirs)

  test('own and inherited file and mode edits change the recorded choices but keep every conversation, session and connection', async () => {
    const oldFile = join(h.root, 'old.md')
    const ownFile = join(h.root, 'own.md')
    const newFile = join(h.root, 'new.md')
    const peerFile = join(h.root, 'peer.md')
    const { run, personas: [alpha, bravo, charlie] } = await running([
      'alpha', 'bravo', ['charlie', { append_system_prompt_file: peerFile, system_prompt_mode: 'none' }],
    ], { ...REAL_DELIVERY, top: { system_prompt_mode: 'none', append_system_prompt_file: oldFile } }, personas => {
      // The stub supplies a session ID on reading each existing row at startup.
      for (const persona of personas) h.seedRow(persona, { state: 'ended' })
    })
    const names = ['alpha', 'bravo', 'charlie']
    const snapshot = () => names.map(name => ({
      instance: personaInstanceId(h.key(name)), row: h.rowOf(name), conversation: h.conversationOf(name),
      side: slackSideOf(run, name),
    }))
    const kept = snapshot()
    const connections = names.map(name => ({
      name, session: run.session(name), socket: run.stub(name).socket, client: run.connections.clientFor(h.key(name)),
    }))
    for (const { row, conversation } of kept) {
      expect(row?.state).toBe('waiting')
      expect(conversation?.sessionId).toBeDefined()
    }
    const cp = run.checkpoint()
    const callsFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const stubCalls = stubCallCount(run.composition!.agentDirector)
    const effective = (file: string, mode: string, ownFile: boolean, ownMode: boolean) => ({
      append_system_prompt_file: file, system_prompt_mode: mode,
      own_settings: { append_system_prompt_file: ownFile, system_prompt_mode: ownMode },
    })

    // Alpha first sets its file and inherits the mode, then does the reverse.
    // Bravo inherits both throughout and Charlie overrides both throughout.
    for (const { edit, file, expected } of [
      { edit: { append_system_prompt_file: ownFile }, file: oldFile, expected: effective(ownFile, 'append', true, false) },
      { edit: { system_prompt_mode: 'none' }, file: newFile, expected: effective(newFile, 'none', false, true) },
    ]) {
      const before = run.controller.applied()!
      const top = { system_prompt_mode: 'append', append_system_prompt_file: file }
      const lines = await previewConfig(run, [{ ...alpha!, ...edit }, bravo!, charlie!], top)
      expect(lines[1]).toStartWith(`persona ${renderPersonaRef('alpha', h.key('alpha'))}:`)
      expect(lines[2]).toStartWith('server-wide setting ')
      expect(lines[2]).toContain(renderPersonaRef('bravo', h.key('bravo')))
      expect(lines[2]).not.toContain(renderPersonaRef('charlie', h.key('charlie')))
      expect(run.controller.applied()).toBe(before)
      expect(readAppliedPersonaConfig(h.paths.config, h.home).personas).toEqual(before.config.personas)
      expectNoPostNoLeak(run)
      h.confirm()
      await run.ticks.tick()
      await expectNothingPendingAfter(run)

      expect(run.controller.applied()).not.toBe(before)
      for (const config of [run.controller.applied()!.config, run.appliedConfigs.at(-1)!, readAppliedPersonaConfig(h.paths.config, h.home)]) {
        expect(config).toMatchObject(top)
        expect(config.personas).toMatchObject([expected, effective(file, 'append', false, false), effective(peerFile, 'none', true, true)])
      }
      expect(run.since(cp).lifecycle).toEqual([])
      expect(run.composition!.calls.slice(callsFrom)).toEqual([])
      expect(adCallsSince(run, adFrom)).toEqual([])
      expect(stubCallCount(run.composition!.agentDirector)).toBe(stubCalls)
      expect(snapshot()).toEqual(kept)
      for (const { name, session, socket, client } of connections) {
        expect(run.isUp(name)).toBe(true)
        expect(session?.connected).toBe(true)
        expect(run.session(name)).toBe(session)
        expect(run.stub(name).socket).toBe(socket)
        expect(client).toBeDefined()
        expect(run.connections.clientFor(h.key(name))).toBe(client)
      }
      expectNoPostNoLeak(run, { files: h.serverSideFiles(h.paths.config, alpha!.credentials_file, bravo!.credentials_file, charlie!.credentials_file) })
    }
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(2)
  })
})

describe('a claude_config_dir change keeps the session until the next launch', () => {
  beforeEach(useConfigDirs)

  test.each<{
    setting: 'claude_config_dir'
    what: string
    change: () => Partial<PersonaInput>
    nextLaunch: string[]
    /** What the next launch answers: true for a reuse spawn, resumed-unreported for a resume (counted once its row reports in). */
    answer: LaunchSessionResult
    /** The `config_dir` label the next launch must carry; default the strict label of the new directory. */
    label?: () => string
    /** Asserted before the next launch: the new directory is still not created. */
    uncreated?: boolean
  }>([
    {
      setting: 'claude_config_dir',
      what: 'claude_config_dir, moved to an existing directory,',
      change: () => ({ claude_config_dir: h.configDir('bravo-moved') }),
      // From an `ended` row labelled with the old directory: replaced by a reuse of the same id with the new one, nothing deleted.
      nextLaunch: ['spawn ErrInstanceIdCollision', 'reuse-spawn ok'],
      answer: true,
    },
    {
      setting: 'claude_config_dir',
      what: 'claude_config_dir, moved to a directory not created yet under a symlinked parent,',
      change: () => ({ claude_config_dir: join(configDirLink('bravo-parent-link', h.configDir('bravo-parent')), 'fresh', 'nested') }),
      nextLaunch: ['spawn ErrInstanceIdCollision', 'reuse-spawn ok'],
      answer: true,
      // The nearest existing ancestor's real path (the link's target) plus the rest, never the path as written.
      label: () => configDirLabelValue(join(h.configDir('bravo-parent'), 'fresh', 'nested'), h.home),
      uncreated: true,
    },
  ])("bravo's own $what changed records no lifecycle call and makes no agent-director call (no makeTemplate), keeps its connection, MCP session and row; its next launch uses the new value and carries exactly the new directory's memory-read rule as its allow, and running alpha is unaffected, its next spawn's allow unchanged (real launch)", async ({ setting, change, nextLaunch, answer, label: expectedLabel, uncreated }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH, sessions: true })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const alphaAllow = spawnAllowFor(ownConfigDir('alpha'))
    expect(lastSpawnAllowOf(run, 'alpha')).toEqual(alphaAllow)
    expect(lastSpawnAllowOf(run, 'bravo')).toEqual(spawnAllowFor(ownConfigDir('bravo')))
    const edited = h.persona('bravo', change())
    const checkBinding = keepHandoff(run, bravoKey)
    const rows = () => ({ alpha: h.rowOf('alpha'), bravo: h.rowOf('bravo') })
    const rowsBefore = rows()
    const sessions = { alpha: run.session('alpha'), bravo: run.session('bravo') }
    const sides = { alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }
    const compositionFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const alphaInstanceCalls = run.composition!.instanceCallsOf('alpha').length
    const cp = run.checkpoint()

    // Before confirmation: bravo's line says the change waits for its next launch; nothing destructive.
    const lines = await previewConfig(run, [alpha!, edited])
    const nextLaunchLine = `persona ${renderPersonaRef('bravo', bravoKey)}: ${setting} changed: takes effect at its next launch`
    expect(lines.filter((l) => l.startsWith(nextLaunchLine))).toHaveLength(1)
    expect(h.pendingDestructiveLines()).toEqual([])
    h.confirm()
    await run.ticks.tick()

    // No lifecycle record for either persona, no dependency call and no agent-director call: the template is not rewritten.
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.composition!.calls.slice(compositionFrom)).toEqual([])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect(templateCalls(run)).toEqual([])
    // Kept: the connection (no socket closed, client built or Slack call), the MCP session, the row and both records.
    expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
    expect(run.session('bravo')).toBe(sessions.bravo!)
    expect(run.session('alpha')).toBe(sessions.alpha!)
    expect(rows()).toEqual(rowsBefore)
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)

    checkBinding()
    // Its next launch, through the restart path from an ended row: the new value.
    if (uncreated) expect(existsSync(edited.claude_config_dir!)).toBe(false)
    h.seedRow(bravo!, { state: 'ended' })
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    const next = run.checkpoint()
    expect(await run.relaunch('bravo')).toBe(answer)
    expect(run.since(next).lifecycle).toEqual([{ op: 'launch', key: bravoKey, via: 'restart', restart: answer }])
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(nextLaunch)
    const label = expectedLabel?.() ?? personaConfigDirLabelValue(edited.claude_config_dir, h.home)
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ claudeConfigDir: edited.claude_config_dir, configDirLabel: label })
    // Its one rule is the new directory's, from the path as written: never the old one's, alpha's or a resolved path's.
    expect(lastSpawnAllowOf(run, 'bravo')).toEqual(spawnAllowFor(edited.claude_config_dir!))
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', labels: expect.objectContaining({ config_dir: label }) })
    // Never held as unresolvable, at the apply or the launch.
    expect(run.logsOf(PERSONA_CONFIG_DIR_UNRESOLVABLE)).toEqual([])
    expect(run.isUp('bravo')).toBe(true)
    // No lost-history or transcript-loss warning for it: no notice, no post.
    expect(run.sessionNotices).toEqual([])
    // alpha, running beside it: no instance call, its row unchanged.
    expect(run.composition!.instanceCallsOf('alpha')).toHaveLength(alphaInstanceCalls)
    expect(h.rowOf('alpha')).toEqual(rowsBefore.alpha)
    expect(run.session('alpha')).toBe(sessions.alpha!)
    // alpha's own next spawn still carries only its own rule.
    h.seedRow(alpha!, { state: 'ended' })
    await run.relaunch('alpha')
    expect(instanceCallsSince(run, 'alpha', alphaInstanceCalls)).toEqual(['spawn ErrInstanceIdCollision', 'resume ok'])
    expect(lastSpawnAllowOf(run, 'alpha')).toEqual(alphaAllow)
    expectNoPostNoLeak(run)
  })

  test("bravo, held because its claude_config_dir stopped resolving (a symlink whose target was removed), has its Slack connection closed and its row kept; a confirmed change moving it to a directory that resolves does nothing at the apply; its 5 s re-check reads the applied declaration, not the one it was held with, reconnects it with its held credentials and replaces its row by a reuse of the same id in the new directory, deleting nothing; alpha is untouched (real launch)", async () => {
    const target = h.configDir('bravo-target')
    const link = configDirLink('bravo-link', target)
    const { run, personas } = await running(['alpha', ['bravo', { claude_config_dir: link }]], REAL_LAUNCH)
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const alphaUntouched = watchUntouched(run, 'alpha')
    const alphaInstanceCalls = run.composition!.instanceCallsOf('alpha').length
    expect(run.isUp('bravo')).toBe(true)

    // The link's target goes: the next launch finds the directory unresolvable and holds bravo.
    rmSync(target, { recursive: true })
    h.seedRow(bravo!, { state: 'ended' })
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    const activityFrom = run.socketActivity('bravo').length
    const rowHeld = h.rowOf('bravo')
    expect(await run.relaunch('bravo')).toBe('skipped')
    await turns()
    expect(run.bringUps.state(bravoKey)).toMatchObject({ outcome: 'retrying', causes: { configDir: expect.anything() } })
    expect(run.isUp('bravo')).toBe(false)
    expect(run.logsOf(PERSONA_CONFIG_DIR_UNRESOLVABLE)).toHaveLength(1)
    // Its Slack connection is closed, as for a directory-broken persona; its row is kept.
    const label1 = h.credentialsLabel('bravo')
    expect(socketActivitySince(run, 'bravo', activityFrom)).toEqual([`discarded ${label1}`, `disconnected ${label1}`])
    expect(run.connections.manager.status(bravoKey)).toBeUndefined()
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual([])
    expect(h.rowOf('bravo')).toEqual(rowHeld)
    expect(run.clock.pendingCount()).toBe(1)

    // A confirmed move to a directory that resolves: a next-launch change, so nothing is done to bravo at the apply.
    const fresh = h.configDir('bravo-fresh')
    const cp = run.checkpoint()
    await applyConfig(run, [alpha!, h.persona('bravo', { claude_config_dir: fresh })])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual([])
    expect(run.isUp('bravo')).toBe(false)

    // Its re-check, 5 s after the hold: the new directory resolves, so one cleared line and one reuse of the same id there.
    await run.clock.advance(4_999)
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual([])
    const recheck = run.checkpoint()
    await run.clock.advance(1)
    expect(run.since(recheck).lifecycle).toEqual([{ op: 'launch', key: bravoKey, via: 'retry', action: 'spawned' }])
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(['spawn ErrInstanceIdCollision', 'reuse-spawn ok'])
    const label = personaConfigDirLabelValue(fresh, h.home)
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ claudeConfigDir: fresh, configDirLabel: label })
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', labels: expect.objectContaining({ config_dir: label }) })
    const lines = run.logsOf(PERSONA_CONFIG_DIR_UNRESOLVABLE)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('cleared')
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.isUp('bravo')).toBe(true)
    // Reconnected with the credentials it was held with: a new client over the same set.
    expect(socketActivitySince(run, 'bravo', activityFrom)).toEqual([
      `discarded ${label1}`,
      `disconnected ${label1}`,
      `built ${label1}`,
      `started ${label1}`,
      `connected ${label1}`,
    ])
    expect(run.connections.manager.status(bravoKey)?.state).toBe('up')
    expect(run.clock.pendingCount()).toBe(0)
    alphaUntouched()
    expect(run.composition!.instanceCallsOf('alpha')).toHaveLength(alphaInstanceCalls)
    expectNoPostNoLeak(run)
  })

  test("a confirmed change moving bravo's claude_config_dir to a directory that does not resolve (a dangling symlink) keeps its connection at the apply; its next launch holds it, closing its Slack connection and dropping its MCP session while its row is kept; a confirmed rotation while held opens no connection and is not pending again; once the directory appears it connects with the rotated credentials and is launched there (real launch)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH, sessions: true })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const alphaUntouched = watchUntouched(run, 'alpha')
    const alphaSession = run.session('alpha')
    const target = h.configDir('bravo-target')
    const link = configDirLink('bravo-link', target)
    rmSync(target, { recursive: true })
    const moved = h.persona('bravo', { claude_config_dir: link })
    const label1 = h.credentialsLabel('bravo')
    const bravoSide = slackSideOf(run, 'bravo')

    // The confirmed change: a next-launch change, so nothing is done to bravo at the apply.
    await applyConfig(run, [alpha!, moved])
    expect(run.isUp('bravo')).toBe(true)
    expect(slackSideOf(run, 'bravo')).toEqual(bravoSide)
    expect(run.logsOf(PERSONA_CONFIG_DIR_UNRESOLVABLE)).toEqual([])

    // Its next launch finds the directory unresolvable: held, its connection closed, its row kept.
    h.seedRow(bravo!, { state: 'ended' })
    const rowHeld = h.rowOf('bravo')
    const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
    const activityFrom = run.socketActivity('bravo').length
    expect(await run.relaunch('bravo')).toBe('skipped')
    await turns()
    expect(run.bringUps.state(bravoKey)).toMatchObject({ outcome: 'retrying', causes: { configDir: expect.anything() } })
    expect(run.isUp('bravo')).toBe(false)
    expect(run.logsOf(PERSONA_CONFIG_DIR_UNRESOLVABLE)).toHaveLength(1)
    expect(socketActivitySince(run, 'bravo', activityFrom)).toEqual([`discarded ${label1}`, `disconnected ${label1}`])
    expect(run.connections.manager.status(bravoKey)).toBeUndefined()
    expect(run.session('bravo')).toBeUndefined()
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual([])
    expect(h.rowOf('bravo')).toEqual(rowHeld)

    // A confirmed rotation while held: taken for its return, no connection opened, its cached DM forgotten.
    const { label: label2 } = h.rotateCredentials(moved)
    const callsFrom = run.composition!.calls.length
    const rotation = run.checkpoint()
    await (await run.confirmPending()).applying
    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'retrying', connection: 'none' } },
    ])
    expect(run.composition!.calls.slice(callsFrom)).toContainEqual(['destinations.forget', bravoKey])
    expect(run.since(rotation).slackBuilds).toBe(0)
    expect(socketActivitySince(run, 'bravo', activityFrom)).toEqual([`discarded ${label1}`, `disconnected ${label1}`])
    expect(run.connections.manager.status(bravoKey)).toBeUndefined()
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
    expect(run.isUp('bravo')).toBe(false)
    await expectNothingPendingAfter(run)

    // The directory appears: one cleared line, a connection with the rotated credentials, then the launch.
    h.configDir('bravo-target')
    const recheck = run.checkpoint()
    await run.clock.advance(5_000)
    const lines = run.logsOf(PERSONA_CONFIG_DIR_UNRESOLVABLE)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('cleared: ')
    expect(socketActivitySince(run, 'bravo', activityFrom)).toEqual([
      `discarded ${label1}`,
      `disconnected ${label1}`,
      `built ${label2}`,
      `started ${label2}`,
      `connected ${label2}`,
    ])
    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label2))
    expect(run.connections.manager.identity(bravoKey)).toEqual(identityOf(run.credentialsStub('bravo', label2)))
    expect(run.since(recheck).lifecycle).toEqual([{ op: 'launch', key: bravoKey, via: 'retry', action: 'spawned' }])
    // From the ended row labelled with the old directory: replaced by a reuse of the same id in the new one, nothing deleted.
    expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(['spawn ErrInstanceIdCollision', 'reuse-spawn ok'])
    expect(lastSpawnOf(run, 'bravo')).toMatchObject({ claudeConfigDir: link })
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    expect(run.isUp('bravo')).toBe(true)
    expect(run.clock.pendingCount()).toBe(0)
    await expectNothingPendingAfter(run)
    alphaUntouched()
    expect(run.session('alpha')).toBe(alphaSession)
    expectNoPostNoLeak(run)
  })
})

describe('a changed inherited default leaves every instance undisturbed and reaches each inheriting persona at its next launch', () => {
  beforeEach(useConfigDirs)

  test.each<{
    setting: 'claude_config_dir'
    before: () => TopLevel
    after: () => TopLevel
    /** alpha's and bravo's overrides: they inherit the default. */
    inherit: Partial<PersonaInput>
    /** charlie's overrides: its own value. */
    own: Partial<PersonaInput>
    /** Each inheriting persona's next launch, and charlie's. */
    inheritorLaunch: string[]
    ownLaunch: string[]
    /** What those launches answer: true for a reuse spawn, resumed-unreported for a resume (counted once its row reports in). */
    inheritorAnswer: LaunchSessionResult
    ownAnswer: LaunchSessionResult
    /** What each persona's next launch used: its spawn's config directory. */
    launched: (name: string) => { claudeConfigDir: string | undefined }
  }>([
    {
      setting: 'claude_config_dir',
      before: () => ({ claude_config_dir: h.configDir('default') }),
      after: () => ({ claude_config_dir: h.configDir('default-new') }),
      inherit: { claude_config_dir: undefined },
      own: {},
      inheritorLaunch: ['spawn ErrInstanceIdCollision', 'reuse-spawn ok'],
      ownLaunch: ['spawn ErrInstanceIdCollision', 'resume ok'],
      inheritorAnswer: true,
      ownAnswer: LAUNCH_RESUMED_UNREPORTED,
      launched: (name) => ({ claudeConfigDir: name === 'charlie' ? ownConfigDir('charlie') : h.configDir('default-new') }),
    },
  ])('the top-level $setting changed, inherited by alpha and bravo and overridden by charlie, is previewed as one line listing exactly alpha and bravo, records no lifecycle call and makes no agent-director call, and each inheritor\'s next launch uses the new default and its memory-read rule while charlie\'s keeps its own (real launch)', async ({ setting, before, after, inherit, own, inheritorLaunch, ownLaunch, inheritorAnswer, ownAnswer, launched }) => {
    const names = ['alpha', 'bravo', 'charlie']
    const { run, personas } = await running([['alpha', inherit], ['bravo', inherit], ['charlie', own]], { ...REAL_LAUNCH, top: before() })
    const snapshot = () =>
      Object.fromEntries(names.map((n) => [n, { row: h.rowOf(n), side: slackSideOf(run, n) }]))
    const kept = snapshot()
    const adFrom = run.composition!.agentDirectorCalls.length
    const cp = run.checkpoint()

    // Before confirmation: one line for the default, naming exactly the inheritors.
    const lines = await previewConfig(run, personas, after())
    const settingLines = lines.filter((l) => l.startsWith(`server-wide setting ${setting} changed:`))
    expect(settingLines).toHaveLength(1)
    expect(settingLines[0]).toStartWith(
      `server-wide setting ${setting} changed: inherited by ${renderPersonaRef('alpha', h.key('alpha'))}, ${renderPersonaRef('bravo', h.key('bravo'))}; `,
    )
    expect(settingLines[0]).not.toContain(renderPersonaRef('charlie', h.key('charlie')))
    h.confirm()
    await run.ticks.tick()

    // Nothing done to any persona, and no agent-director call (no makeTemplate).
    expect(run.since(cp).lifecycle).toEqual([])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect(snapshot()).toEqual(kept)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)

    // Each one's next launch, from an ended row.
    for (const persona of personas) h.seedRow(persona, { state: 'ended' })
    for (const name of names) {
      const from = run.composition!.instanceCallsOf(name).length
      expect(await run.relaunch(name)).toBe(name === 'charlie' ? ownAnswer : inheritorAnswer)
      expect(instanceCallsSince(run, name, from)).toEqual(name === 'charlie' ? ownLaunch : inheritorLaunch)
      const { claudeConfigDir } = launched(name)
      expect(lastSpawnOf(run, name)?.claudeConfigDir).toBe(claudeConfigDir)
      expect(lastSpawnAllowOf(run, name)).toEqual(spawnAllowFor(claudeConfigDir!))
    }
    expect(run.sessionNotices).toEqual([])
    expectNoPostNoLeak(run)
  })
})

/** Persona `name`'s Reactions In Force record alone, with no fallback to an applied persona; undefined when none is kept. */
function reactionsRecordOf(name: string): ReactionsInForce | undefined {
  return reactionsInForceOf(h.key(name), undefined)
}

/** The reactions every persona starts with when neither it nor the top level sets one. */
const DEFAULT_REACTIONS: ReactionsInForce = { queued_ack_reaction: DEFAULT_QUEUED_ACK_REACTION, ack_reaction: DEFAULT_ACK_REACTION }

/** Deliver a channel message stamped `ts` on persona `name`'s socket and return the accepted record's Queued Reaction fields, the same in memory and in the journal. */
async function acceptedQueuedReaction(run: ReloadRun, name: string, ts: string): Promise<Record<string, unknown>> {
  await run.deliver(name, makeChannelMessage({ channel: ownChannel(name), text: `for ${name} at ${ts}`, ts }))
  return queuedReactionOf(run, name, ts)
}

/** The Queued Reaction fields of persona `name`'s accepted Slack message `ts`, asserted equal in memory and in the journal. */
function queuedReactionOf(run: ReloadRun, name: string, ts: string): Record<string, unknown> {
  const items = run.queued(name).filter((i) => i.accepted.source === 'slack' && i.accepted.ts === ts)
  expect(items).toHaveLength(1)
  const durable = readQueue(h.stateDir, h.key(name)).filter((r) => r.kind === 'accepted' && !('compact' in r) && r.ts === ts)
  expect(durable).toHaveLength(1)
  expect(reactionFields(durable[0]!)).toEqual(reactionFields(items[0]!.accepted))
  return reactionFields(items[0]!.accepted)
}

/** The reactions persona `name`'s Slack stub was asked to add (`+name`) and to remove (`-name`) on its message `ts`, in one list in call order. */
function stubReactionsOn(run: ReloadRun, name: string, ts: string): string[] {
  return run.stub(name).callLog.flatMap(({ method, args }) => {
    if (method !== 'reactions.add' && method !== 'reactions.remove') return []
    const call = args as { channel?: string; timestamp?: string; name?: string }
    if (call.channel !== ownChannel(name) || call.timestamp !== ts) return []
    return [`${method === 'reactions.add' ? '+' : '-'}${call.name!}`]
  })
}

describe('a confirmed reaction change keeps every instance, and the new reactions are in force from the next launch or the next server start', () => {
  test.each<{ what: string; after: PersonaReaction }>([
    { what: 'an emoji', after: 'white_check_mark' },
    { what: 'false (Off)', after: false },
  ])("bravo's own ack_reaction changed to $what is previewed as its next-launch line; confirmed, it records no lifecycle call and makes no agent-director call, keeps bravo's connection, MCP session and row, leaves alpha untouched, and keeps bravo's Reactions In Force at its start values until its next launch records the new one (real launch)", async ({ after }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH, sessions: true })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    expect(reactionsRecordOf('alpha')).toEqual(DEFAULT_REACTIONS)
    expect(reactionsRecordOf('bravo')).toEqual(DEFAULT_REACTIONS)
    const rows = () => ({ alpha: h.rowOf('alpha'), bravo: h.rowOf('bravo') })
    const rowsBefore = rows()
    const sessions = { alpha: run.session('alpha'), bravo: run.session('bravo') }
    const sides = { alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }
    const compositionFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const cp = run.checkpoint()

    const lines = await previewConfig(run, [alpha!, h.persona('bravo', { ack_reaction: after })])
    expect(lines).toContain(`persona ${renderPersonaRef('bravo', bravoKey)}: ack_reaction changed: ${nextLaunchClause('ack_reaction', 'own')}.`)
    expect(lines.filter((l) => l.includes(renderPersonaRef('alpha', h.key('alpha'))))).toEqual([])
    expect(h.pendingDestructiveLines()).toEqual([])
    h.confirm()
    await run.ticks.tick()

    // In no apply step 2 to 5, and no instance call.
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.lifecycle.timeline).toEqual([])
    expect(run.composition!.calls.slice(compositionFrom)).toEqual([])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
    expect(run.session('alpha')).toBe(sessions.alpha!)
    expect(run.session('bravo')).toBe(sessions.bravo!)
    expect(rows()).toEqual(rowsBefore)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    // Applied, not yet in force.
    expect(run.serverConfig()!.personas.find((p) => p.key === bravoKey)!.ack_reaction).toBe(after)
    expect(reactionsRecordOf('bravo')).toEqual(DEFAULT_REACTIONS)
    expect(reactionsRecordOf('alpha')).toEqual(DEFAULT_REACTIONS)
    await expectNothingPendingAfter(run)

    // Its next launch, from an ended row, records the new value; alpha's record and row stay.
    h.seedRow(bravo!, { state: 'ended' })
    const bravoFrom = run.composition!.instanceCallsOf('bravo').length
    const alphaFrom = run.composition!.instanceCallsOf('alpha').length
    expect(await run.relaunch('bravo')).toBe(LAUNCH_RESUMED_UNREPORTED)
    expect(instanceCallsSince(run, 'bravo', bravoFrom)).toEqual(['spawn ErrInstanceIdCollision', 'resume ok'])
    expect(reactionsRecordOf('bravo')).toEqual({ ...DEFAULT_REACTIONS, ack_reaction: after })
    expect(reactionsRecordOf('alpha')).toEqual(DEFAULT_REACTIONS)
    expect(run.composition!.instanceCallsOf('alpha')).toHaveLength(alphaFrom)
    expect(h.rowOf('alpha')).toEqual(rowsBefore.alpha)
    expectNoPostNoLeak(run)
  })

  test.each<{ what: string; own: PersonaReaction }>([
    { what: 'its own emoji', own: 'ballot_box_with_check' },
    { what: 'false (Off)', own: false },
  ])("the top-level queued_ack_reaction changed, inherited by alpha and bravo and overridden by charlie with $what, is previewed as one line listing exactly alpha and bravo; confirmed, nothing is done to any persona and every row is kept; alpha's message accepted before its next launch gets the old Queued Reaction on Slack and one accepted after it the new one; each inheritor's next launch records the new value while charlie's keeps its own (real launch, acknowledgement stages wired)", async ({ own }) => {
    const names = ['alpha', 'bravo', 'charlie']
    const ref = (name: string) => renderPersonaRef(name, h.key(name))
    const { run, personas } = await running(['alpha', 'bravo', ['charlie', { queued_ack_reaction: own }]], {
      ...REAL_LAUNCH,
      ackReactions: true,
      sessions: true,
      top: { queued_ack_reaction: 'hourglass' },
    })
    const inherited: ReactionsInForce = { ...DEFAULT_REACTIONS, queued_ack_reaction: 'hourglass' }
    const charlies: ReactionsInForce = { ...DEFAULT_REACTIONS, queued_ack_reaction: own }
    const records = () => Object.fromEntries(names.map((n) => [n, reactionsRecordOf(n)]))
    expect(records()).toEqual({ alpha: inherited, bravo: inherited, charlie: charlies })
    const snapshot = () => Object.fromEntries(names.map((n) => [n, { row: h.rowOf(n), side: slackSideOf(run, n) }]))
    const kept = snapshot()
    const sessions = Object.fromEntries(names.map((n) => [n, run.session(n)]))
    const adFrom = run.composition!.agentDirectorCalls.length
    const cp = run.checkpoint()

    const lines = await previewConfig(run, personas, { queued_ack_reaction: 'tada' })
    expect(lines.filter((l) => l.startsWith('server-wide setting queued_ack_reaction changed:'))).toEqual([
      `server-wide setting queued_ack_reaction changed: inherited by ${ref('alpha')}, ${ref('bravo')}; ${nextLaunchClause('queued_ack_reaction', 'top-level')}.`,
    ])
    expect(lines.filter((l) => l.includes(ref('charlie')))).toEqual([])
    expect(lines.filter((l) => l.startsWith('persona '))).toEqual([])
    h.confirm()
    await run.ticks.tick()

    // Nothing done to any persona: no apply step, no instance call, every row, connection and session kept.
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.lifecycle.timeline).toEqual([])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect(snapshot()).toEqual(kept)
    for (const name of names) expect(run.session(name)).toBe(sessions[name]!)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(records()).toEqual({ alpha: inherited, bravo: inherited, charlie: charlies })
    await expectNothingPendingAfter(run)

    // Before alpha's next launch: the old Queued Reaction, stamped and on Slack.
    expect(await acceptedQueuedReaction(run, 'alpha', '1700000100.000001')).toEqual({ queued_ack_reaction: 'hourglass' })
    await run.acksSettled()
    expect(stubReactionsOn(run, 'alpha', '1700000100.000001')).toEqual(['+hourglass'])

    // Each one's next launch, from an ended row.
    for (const persona of personas) h.seedRow(persona, { state: 'ended' })
    expect(await run.relaunch('alpha')).toBe(LAUNCH_RESUMED_UNREPORTED)
    expect(records()).toEqual({ alpha: { ...inherited, queued_ack_reaction: 'tada' }, bravo: inherited, charlie: charlies })
    // After it: the new one; the message accepted before keeps the one it was stamped with.
    expect(await acceptedQueuedReaction(run, 'alpha', '1700000100.000002')).toEqual({ queued_ack_reaction: 'tada' })
    await run.acksSettled()
    expect(stubReactionsOn(run, 'alpha', '1700000100.000002')).toEqual(['+tada'])
    expect(stubReactionsOn(run, 'alpha', '1700000100.000001')).toEqual(['+hourglass'])
    expect(queuedReactionOf(run, 'alpha', '1700000100.000001')).toEqual({ queued_ack_reaction: 'hourglass' })
    for (const name of ['bravo', 'charlie']) expect(await run.relaunch(name)).toBe(LAUNCH_RESUMED_UNREPORTED)
    const tada: ReactionsInForce = { ...inherited, queued_ack_reaction: 'tada' }
    expect(records()).toEqual({ alpha: tada, bravo: tada, charlie: charlies })

    // No other reaction on any persona's Slack side: no Delivered Reaction, none removed.
    await run.acksSettled()
    expect(run.stub('alpha').calls.reactionsAdd).toHaveLength(2)
    expect(run.stub('alpha').calls.reactionsRemove).toEqual([])
    for (const name of ['bravo', 'charlie']) {
      expect(run.stub(name).calls.reactionsAdd).toEqual([])
      expect(run.stub(name).calls.reactionsRemove).toEqual([])
    }
    // Both messages stay queued, undelivered, and nothing else was accepted.
    expect(run.queued('alpha').map((i) => [i.accepted.ts, i.delivered])).toEqual([['1700000100.000001', false], ['1700000100.000002', false]])
    expect(run.queued('bravo')).toEqual([])
    expect(run.queued('charlie')).toEqual([])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test("a confirmed change of alpha's own ack_reaction and the top-level queued_ack_reaction stays out of force in the running server with no launch; a fresh start over the same directories, with no Launch Call, puts both new values in force for every persona", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], { sessions: true, top: { queued_ack_reaction: 'hourglass' } })
    const [, bravo] = personas
    const atStart: ReactionsInForce = { ...DEFAULT_REACTIONS, queued_ack_reaction: 'hourglass' }
    expect({ alpha: reactionsRecordOf('alpha'), bravo: reactionsRecordOf('bravo') }).toEqual({ alpha: atStart, bravo: atStart })
    const cp = run.checkpoint()

    await applyConfig(run, [h.persona('alpha', { ack_reaction: false }), bravo!], { queued_ack_reaction: 'tada' })
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.lifecycle.timeline).toEqual([])
    expect({ alpha: reactionsRecordOf('alpha'), bravo: reactionsRecordOf('bravo') }).toEqual({ alpha: atStart, bravo: atStart })
    expect(await acceptedQueuedReaction(run, 'bravo', '1700000200.000001')).toEqual({ queued_ack_reaction: 'hourglass' })
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)

    // The next server start, without the real launch path: no Launch Call records anything.
    await run.stop()
    const restarted = await h.startDetecting()
    for (const persona of personas) {
      restarted.registerSession(persona.name)
      restarted.stub(persona.name).script.inventory.push(membershipPage(persona.channels!.map(c => c.id)))
    }
    await restarted.membershipClock.runNext()
    await restarted.ticks.tick()
    expect(restarted.composition).toBeUndefined()
    expect({ alpha: reactionsRecordOf('alpha'), bravo: reactionsRecordOf('bravo') }).toEqual({
      alpha: { queued_ack_reaction: 'tada', ack_reaction: false },
      bravo: { ...DEFAULT_REACTIONS, queued_ack_reaction: 'tada' },
    })
    expect(await acceptedQueuedReaction(restarted, 'bravo', '1700000200.000002')).toEqual({ queued_ack_reaction: 'tada' })
    expect(queuedReactionOf(restarted, 'bravo', '1700000200.000001')).toEqual({ queued_ack_reaction: 'hourglass' })
    expect(restarted.queued('alpha')).toEqual([])
    await expectNothingPendingAfter(restarted)
    expectNoPostNoLeak(restarted)
  })

  test.each<{ what: string; after: PersonaReaction; atDelivery: string[]; atReply: string }>([
    {
      what: 'an emoji',
      after: 'white_check_mark',
      atDelivery: [`+${DEFAULT_QUEUED_ACK_REACTION}`, `-${DEFAULT_QUEUED_ACK_REACTION}`, '+white_check_mark'],
      atReply: '-white_check_mark',
    },
    { what: 'false (Off)', after: false, atDelivery: [`+${DEFAULT_QUEUED_ACK_REACTION}`], atReply: `-${DEFAULT_QUEUED_ACK_REACTION}` },
  ])("a message accepted for alpha and still queued when a change of alpha's own ack_reaction to $what is confirmed is delivered after alpha's relaunch with the new Delivered Reaction, never the old one; with Off it gets none and its Queued Reaction stays until alpha's first reply removes it; alpha's reply is the only post (real launch, acknowledgement stages wired)", async ({ after, atDelivery, atReply }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH, ackReactions: true, sessions: true })
    const [alpha, bravo] = personas
    const ts = '1700000300.000001'
    // Accepted, its Queued Reaction added, and queued undelivered.
    expect(await acceptedQueuedReaction(run, 'alpha', ts)).toEqual({ queued_ack_reaction: DEFAULT_QUEUED_ACK_REACTION })
    await run.acksSettled()
    expect(stubReactionsOn(run, 'alpha', ts)).toEqual([`+${DEFAULT_QUEUED_ACK_REACTION}`])
    expect(run.queued('alpha').map((i) => [i.accepted.ts, i.delivered])).toEqual([[ts, false]])
    const rowBefore = h.rowOf('alpha')
    const session = run.session('alpha')
    const adFrom = run.composition!.agentDirectorCalls.length
    const cp = run.checkpoint()

    // Confirmed: nothing done to alpha's instance, and the old reactions stay in force.
    await applyConfig(run, [h.persona('alpha', { ack_reaction: after }), bravo!])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.lifecycle.timeline).toEqual([])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect(h.rowOf('alpha')).toEqual(rowBefore)
    expect(run.session('alpha')).toBe(session!)
    expect(reactionsRecordOf('alpha')).toEqual(DEFAULT_REACTIONS)
    expect(run.queued('alpha').map((i) => [i.accepted.ts, i.delivered])).toEqual([[ts, false]])
    await run.acksSettled()
    expect(stubReactionsOn(run, 'alpha', ts)).toEqual([`+${DEFAULT_QUEUED_ACK_REACTION}`])
    expect(run.logsOf(MESSAGE_DELIVERED)).toEqual([])

    // Alpha's relaunch puts the new value in force; then the queued message is delivered.
    h.seedRow(alpha!, { state: 'ended' })
    expect(await run.relaunch('alpha')).toBe(LAUNCH_RESUMED_UNREPORTED)
    expect(reactionsRecordOf('alpha')).toEqual({ ...DEFAULT_REACTIONS, ack_reaction: after })
    expect((await run.deliverQueued('alpha')).delivered).toBe(true)
    expect(run.queued('alpha').map((i) => [i.accepted.ts, i.delivered])).toEqual([[ts, true]])
    // The delivered stage ran: its one message-delivered line for this message.
    const delivered = run.logsOf(MESSAGE_DELIVERED)
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toContain(`persona=${renderPersonaRef('alpha', h.key('alpha'))} `)
    expect(delivered[0]).toContain(` ts=${JSON.stringify(ts)} `)
    expect(stubReactionsOn(run, 'alpha', ts)).toEqual(atDelivery)
    expect(run.stub('alpha').calls.reactionsAdd.map((c) => c.name)).not.toContain(DEFAULT_ACK_REACTION)

    // Alpha's first reply removes what is showing: the Delivered Reaction, or with Off the Queued Reaction.
    const reply = await run.callTool('alpha', 'reply', { reply_in: 'channel', chat_id: ownChannel('alpha'), message_id: ts, text: 'answer' })
    expect(reply.isError).toBe(false)
    await until(() => stubReactionsOn(run, 'alpha', ts).length > atDelivery.length)
    await run.acksSettled()
    expect(stubReactionsOn(run, 'alpha', ts)).toEqual([...atDelivery, atReply])
    expect(run.logsOf(MESSAGE_DELIVERED)).toEqual(delivered)
    expect(run.slackPosts().map((c) => {
      const { channel, text } = c.args as { channel?: string; text?: string }
      return { channel, text }
    })).toEqual([{ channel: ownChannel('alpha'), text: 'answer' }])
    expect(run.stub('bravo').calls.reactionsAdd).toEqual([])
    expect(run.stub('bravo').calls.reactionsRemove).toEqual([])
    expect(run.queued('bravo')).toEqual([])
    assertNoLeak(run.captured())
  })
})

/** The prompt keys, in the order the preview reports them. */
type PromptKey = 'append_system_prompt_file' | 'system_prompt_mode'

/** A prompt file under the harness root, created so its real path is its own. */
function promptFile(name: string): string {
  const path = join(h.root, `${name}.md`)
  writeFileSync(path, `${name}\n`)
  return path
}

/** Persona `name`'s applied prompt-key Effective values and own flags, as `run.serverConfig()` holds them. */
function appliedPromptOf(run: ReloadRun, name: string) {
  const persona = run.serverConfig()!.personas.find((p) => p.key === h.key(name))!
  return {
    append_system_prompt_file: persona.append_system_prompt_file,
    system_prompt_mode: persona.system_prompt_mode,
    own: { append_system_prompt_file: persona.own_settings.append_system_prompt_file, system_prompt_mode: persona.own_settings.system_prompt_mode },
  }
}

describe('a confirmed prompt-key change keeps every instance, and takes effect at the persona\'s next launch', () => {
  test.each<{ what: string; keys: PromptKey[]; own: (files: { own: string }) => Partial<PersonaInput>; mode: string }>([
    { what: 'append_system_prompt_file', keys: ['append_system_prompt_file'], own: (f) => ({ append_system_prompt_file: f.own }), mode: 'append' },
    { what: 'system_prompt_mode', keys: ['system_prompt_mode'], own: () => ({ system_prompt_mode: 'none' }), mode: 'none' },
    {
      what: 'append_system_prompt_file and system_prompt_mode',
      keys: ['append_system_prompt_file', 'system_prompt_mode'],
      own: (f) => ({ append_system_prompt_file: f.own, system_prompt_mode: 'none' }),
      mode: 'none',
    },
  ])("bravo's own $what changed is previewed as its next-launch line; confirmed, it records no lifecycle call and makes no agent-director call, keeps bravo's connection, MCP session and row, leaves alpha untouched, and the applied bravo carries the new Effective value marked own (real launch)", async ({ keys, own, mode }) => {
    const shared = promptFile('shared')
    const files = { own: promptFile('bravo-own') }
    const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH, sessions: true, top: { append_system_prompt_file: shared } })
    const [alpha] = personas
    const names = ['alpha', 'bravo']
    const snapshot = () => Object.fromEntries(names.map((n) => [n, { row: h.rowOf(n), side: slackSideOf(run, n) }]))
    const kept = snapshot()
    const sessions = Object.fromEntries(names.map((n) => [n, run.session(n)]))
    const inherited = { append_system_prompt_file: shared, system_prompt_mode: 'append', own: { append_system_prompt_file: false, system_prompt_mode: false } }
    expect(appliedPromptOf(run, 'bravo')).toEqual(inherited)
    const compositionFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const cp = run.checkpoint()

    const lines = await previewConfig(run, [alpha!, h.persona('bravo', own(files))], { append_system_prompt_file: shared })
    expect(lines.filter((l) => l.startsWith('persona '))).toEqual([
      `persona ${renderPersonaRef('bravo', h.key('bravo'))}: ${keys.join(', ')} changed: ${nextLaunchClause(keys[0]!, 'own')}.`,
    ])
    expect(lines.filter((l) => l.includes(renderPersonaRef('alpha', h.key('alpha'))))).toEqual([])
    expect(lines.filter((l) => l.startsWith('server-wide setting '))).toEqual([])
    h.confirm()
    await run.ticks.tick()

    // In no apply step 2 to 5, and no instance call.
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.lifecycle.timeline).toEqual([])
    expect(run.composition!.calls.slice(compositionFrom)).toEqual([])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect(snapshot()).toEqual(kept)
    for (const name of names) expect(run.session(name)).toBe(sessions[name]!)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    // Applied: bravo's new Effective values, marked own; alpha's as before.
    expect(appliedPromptOf(run, 'bravo')).toEqual({
      append_system_prompt_file: keys.includes('append_system_prompt_file') ? files.own : shared,
      system_prompt_mode: mode,
      own: { append_system_prompt_file: keys.includes('append_system_prompt_file'), system_prompt_mode: keys.includes('system_prompt_mode') },
    })
    expect(appliedPromptOf(run, 'alpha')).toEqual(inherited)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test.each<{
    what: string
    keys: PromptKey[]
    after: (files: { shared: string; next: string }) => TopLevel
    charlie: (files: { charlie: string }) => Partial<PersonaInput>
    inheritors: (files: { shared: string; next: string }) => { append_system_prompt_file: string; system_prompt_mode: string }
  }>([
    {
      what: 'append_system_prompt_file',
      keys: ['append_system_prompt_file'],
      after: (f) => ({ append_system_prompt_file: f.next }),
      charlie: (f) => ({ append_system_prompt_file: f.charlie }),
      inheritors: (f) => ({ append_system_prompt_file: f.next, system_prompt_mode: 'append' }),
    },
    {
      what: 'system_prompt_mode',
      keys: ['system_prompt_mode'],
      after: (f) => ({ append_system_prompt_file: f.shared, system_prompt_mode: 'none' }),
      charlie: () => ({ system_prompt_mode: 'append' }),
      inheritors: (f) => ({ append_system_prompt_file: f.shared, system_prompt_mode: 'none' }),
    },
    {
      what: 'append_system_prompt_file and system_prompt_mode',
      keys: ['append_system_prompt_file', 'system_prompt_mode'],
      after: (f) => ({ append_system_prompt_file: f.next, system_prompt_mode: 'none' }),
      charlie: (f) => ({ append_system_prompt_file: f.charlie, system_prompt_mode: 'append' }),
      inheritors: (f) => ({ append_system_prompt_file: f.next, system_prompt_mode: 'none' }),
    },
  ])("the top-level $what changed, inherited by alpha and bravo and overridden by charlie, is previewed as one line per key listing exactly alpha and bravo and no persona line; confirmed, nothing is done to any persona and every row and session is kept; the applied inheritors carry the new Effective values and charlie its own, while the server's top-level values stay the start-time ones (real launch)", async ({ keys, after, charlie, inheritors }) => {
    const files = { shared: promptFile('shared'), next: promptFile('shared-next'), charlie: promptFile('charlie-own') }
    const names = ['alpha', 'bravo', 'charlie']
    const ref = (name: string) => renderPersonaRef(name, h.key(name))
    const { run, personas } = await running(['alpha', 'bravo', ['charlie', charlie(files)]], {
      ...REAL_LAUNCH,
      sessions: true,
      top: { append_system_prompt_file: files.shared },
    })
    const charlieBefore = appliedPromptOf(run, 'charlie')
    expect(charlieBefore.own).toEqual({
      append_system_prompt_file: 'append_system_prompt_file' in charlie(files),
      system_prompt_mode: 'system_prompt_mode' in charlie(files),
    })
    const snapshot = () => Object.fromEntries(names.map((n) => [n, { row: h.rowOf(n), side: slackSideOf(run, n) }]))
    const kept = snapshot()
    const sessions = Object.fromEntries(names.map((n) => [n, run.session(n)]))
    const compositionFrom = run.composition!.calls.length
    const adFrom = run.composition!.agentDirectorCalls.length
    const cp = run.checkpoint()

    const lines = await previewConfig(run, personas, after(files))
    expect(lines.filter((l) => l.startsWith('server-wide setting '))).toEqual(
      keys.map((key) => `server-wide setting ${key} changed: inherited by ${ref('alpha')}, ${ref('bravo')}; ${nextLaunchClause(key, 'top-level')}.`),
    )
    expect(lines.filter((l) => l.includes(ref('charlie')))).toEqual([])
    expect(lines.filter((l) => l.startsWith('persona '))).toEqual([])
    h.confirm()
    await run.ticks.tick()

    // Nothing done to any persona: no apply step, no instance call, every row, connection and session kept.
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.lifecycle.timeline).toEqual([])
    expect(run.composition!.calls.slice(compositionFrom)).toEqual([])
    expect(adCallsSince(run, adFrom)).toEqual([])
    expect(snapshot()).toEqual(kept)
    for (const name of names) expect(run.session(name)).toBe(sessions[name]!)
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    // Applied: the inheritors' new Effective values, charlie's own kept; the
    // top-level values stay the start-time ones (configInEffect), so the change
    // reaches a persona only through its Effective value at its next launch.
    const notOwn = { append_system_prompt_file: false, system_prompt_mode: false }
    for (const name of ['alpha', 'bravo']) expect(appliedPromptOf(run, name)).toEqual({ ...inheritors(files), own: notOwn })
    expect(appliedPromptOf(run, 'charlie')).toEqual(charlieBefore)
    expect(run.serverConfig()!.append_system_prompt_file).toBe(files.shared)
    expect(run.serverConfig()!.system_prompt_mode).toBe('append')
    expect(run.appliedConfigs.at(-1)!.append_system_prompt_file).toBe(after(files).append_system_prompt_file)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

/** The real launch path with the production launch preparer installed (`opts.launchPromptPreparer`). */
const REAL_LAUNCH_WITH_PREPARER: RunningOptions = { ...REAL_LAUNCH, launchPromptPreparer: true }

/** The generated file's content with `operator`'s content after the Tag Description, or the Tag Description alone. */
function promptContent(operator?: string): string {
  return operator === undefined ? TAG_DESCRIPTION : `${TAG_DESCRIPTION}\n\n${readFileSync(operator, 'utf-8')}`
}

/** Persona `name`'s Persona Prompt File as the run's preparer wrote it under `h.stateDir`; undefined when absent. */
function personaPromptOf(name: string): string | undefined {
  const path = personaPromptFilePath(h.stateDir, h.key(name))
  return existsSync(path) ? readFileSync(path, 'utf-8') : undefined
}

/** The Shared Prompt File as the run's preparer wrote it under `h.stateDir`; undefined when absent. */
function sharedPromptOf(): string | undefined {
  const path = botSystemPromptPath(h.stateDir)
  return existsSync(path) ? readFileSync(path, 'utf-8') : undefined
}

/** Every spawn's params the stub received for persona `name`, in order (collisions included). */
function spawnParamsOf(run: ReloadRun, name: string): SpawnParams[] {
  const id = personaInstanceId(h.key(name))
  return run.composition!.agentDirector.spawnCalls.filter((params) => params.instance_id === id)
}

/**
 * The per-call `agent_args` a spawn of persona `name` passes, spelled out
 * (start-time `mcp`, the snapshot pair unless `fresh` is `false`). The
 * Persona Prompt File sits under `promptDir`: the installed preparer's
 * `stateDir` (`h.stateDir` with `REAL_LAUNCH_WITH_PREPARER`), else, with no
 * preparer installed, `resolveServerStateDir()`.
 */
function expectedAgentArgs(name: string, mcp: string, { fresh = true, promptDir = resolveServerStateDir(), configDir = join(h.home, '.claude') }: { fresh?: boolean; promptDir?: string; configDir?: string } = {}): string[] {
  return [
    '--mcp-config', mcp,
    '--append-system-prompt-file', personaPromptFilePath(promptDir, h.key(name)),
    '--allowedTools', REPLY_TOOL_ALLOW_RULE, `Read(/${configDir}/projects/*/memory/**)`,
    '--disallowedTools', 'AskUserQuestion',
    ...(fresh ? ['--system-prompt-snapshot', 'off'] : []),
  ]
}

/**
 * Persona `name`'s next Launch through the restart path: its row is made
 * `ended` with another directory's `config_dir` label, so the ladder's
 * optimistic spawn collides and a reuse spawn of its id follows; both
 * generated files are removed first, so what they hold afterwards is what
 * this Launch wrote. Returns the reuse spawn's params.
 */
async function nextLaunch(run: ReloadRun, persona: PersonaInput): Promise<SpawnParams> {
  h.seedRow(persona, { state: 'ended', configDir: h.configDir(`${persona.name}-earlier`) })
  rmSync(personaPromptFilePath(h.stateDir, h.key(persona.name)), { force: true })
  rmSync(botSystemPromptPath(h.stateDir), { force: true })
  const from = run.composition!.instanceCallsOf(persona.name).length
  expect(await run.relaunch(persona.name)).toBe(true)
  expect(instanceCallsSince(run, persona.name, from)).toEqual(['spawn ErrInstanceIdCollision', 'reuse-spawn ok'])
  const spawns = spawnParamsOf(run, persona.name).slice(-2)
  // The collided spawn and the reuse spawn pass the same arguments.
  expect(spawns[0]!.agent_args).toEqual(spawns[1]!.agent_args)
  expect(spawns[1]!.reuse_finished).toBe(true)
  return spawns[1]!
}

describe('a confirmed prompt change reaches the next Launch through the launch preparer (real launch, production preparer)', () => {
  test.each<{ what: string; after: (files: { shared: string; next: string }) => TopLevel; inherited: (files: { shared: string; next: string }) => string | undefined }>([
    { what: 'append_system_prompt_file', after: (f) => ({ append_system_prompt_file: f.next }), inherited: (f) => f.next },
    { what: 'system_prompt_mode', after: (f) => ({ append_system_prompt_file: f.shared, system_prompt_mode: 'none' }), inherited: () => undefined },
  ])("a confirmed top-level $what change reaches alpha's next Launch (inheriting) in its Persona Prompt File and the Shared Prompt File; charlie's next Launch (own file and mode) keeps its own content while the Shared Prompt File still follows the top level; run.serverConfig() keeps the start-time values", async ({ after, inherited }) => {
    const files = { shared: promptFile('shared'), next: promptFile('shared-next'), charlie: promptFile('charlie-own') }
    const { run, personas } = await running(['alpha', ['charlie', { append_system_prompt_file: files.charlie, system_prompt_mode: 'append' }]], {
      ...REAL_LAUNCH_WITH_PREPARER,
      top: { append_system_prompt_file: files.shared },
    })
    const [alpha, charlie] = personas
    // The start's launches wrote each file from the start-time values.
    expect(personaPromptOf('alpha')).toBe(promptContent(files.shared))
    expect(personaPromptOf('charlie')).toBe(promptContent(files.charlie))
    expect(sharedPromptOf()).toBe(promptContent(files.shared))

    await applyConfig(run, personas, after(files))
    expect(run.serverConfig()!.append_system_prompt_file).toBe(files.shared)
    expect(run.serverConfig()!.system_prompt_mode).toBe('append')

    const alphaSpawn = await nextLaunch(run, alpha!)
    expect(personaPromptOf('alpha')).toBe(promptContent(inherited(files)))
    expect(sharedPromptOf()).toBe(promptContent(inherited(files)))
    expect(alphaSpawn.agent_args).toContain(personaPromptFilePath(h.stateDir, h.key('alpha')))

    const charlieSpawn = await nextLaunch(run, charlie!)
    expect(personaPromptOf('charlie')).toBe(promptContent(files.charlie))
    expect(sharedPromptOf()).toBe(promptContent(inherited(files)))
    expect(charlieSpawn.agent_args).toContain(personaPromptFilePath(h.stateDir, h.key('charlie')))

    // The running server's top-level values stay the start-time ones.
    expect(run.serverConfig()!.append_system_prompt_file).toBe(files.shared)
    expect(run.serverConfig()!.system_prompt_mode).toBe('append')
    expect(run.logs.filter((l) => l.includes('system-prompt-unwritable'))).toEqual([])
    expectNoPostNoLeak(run)
  })

  test("a confirmed change of bravo's own append_system_prompt_file makes no lifecycle call, and only bravo's next Launch writes the new content to its Persona Prompt File; alpha's file and the Shared Prompt File keep the top-level content", async () => {
    const files = { shared: promptFile('shared'), own: promptFile('bravo-own') }
    const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH_WITH_PREPARER, top: { append_system_prompt_file: files.shared } })
    const [alpha] = personas
    expect(personaPromptOf('bravo')).toBe(promptContent(files.shared))
    const cp = run.checkpoint()

    const bravo = h.persona('bravo', { append_system_prompt_file: files.own })
    await applyConfig(run, [alpha!, bravo], { append_system_prompt_file: files.shared })
    expect(run.since(cp).lifecycle).toEqual([])
    // Not yet launched: bravo's file is still the start's.
    expect(personaPromptOf('bravo')).toBe(promptContent(files.shared))

    await nextLaunch(run, bravo)
    expect(personaPromptOf('bravo')).toBe(promptContent(files.own))
    expect(sharedPromptOf()).toBe(promptContent(files.shared))
    expect(personaPromptOf('alpha')).toBe(promptContent(files.shared))
    expect(spawnParamsOf(run, 'alpha').length).toBe(1)
    expectNoPostNoLeak(run)
  })

  test('after a confirmed change of mcp_config_path and fresh_system_prompt, the next spawn still passes the start-time values in its per-call agent_args, naming its own Persona Prompt File', async () => {
    const start = join(h.root, 'mcp-start.json')
    const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH_WITH_PREPARER, top: { mcp_config_path: start } })
    const [, bravo] = personas
    expect(spawnParamsOf(run, 'bravo').at(-1)!.agent_args).toEqual(expectedAgentArgs('bravo', start, { promptDir: h.stateDir }))

    await applyConfig(run, personas, { mcp_config_path: join(h.root, 'mcp-next.json'), fresh_system_prompt: false })
    expect(run.appliedConfigs.at(-1)!.mcp_config_path).toBe(join(h.root, 'mcp-next.json'))
    expect(run.appliedConfigs.at(-1)!.fresh_system_prompt).toBe(false)

    const spawn = await nextLaunch(run, bravo!)
    expect(spawn.agent_args).toEqual(expectedAgentArgs('bravo', start, { promptDir: h.stateDir }))
    expect(personaPromptOf('bravo')).toBe(promptContent())
    expectNoPostNoLeak(run)
  })
})

describe('a changed server-wide setting is recorded and takes effect at the next server start (the server-wide row)', () => {
  test.each<{ setting: 'port' | 'reply_chunk_limit' | 'messages_waiting_grace_period'; before: number; after: number }>([
    { setting: 'messages_waiting_grace_period', before: 120, after: 0 },
    { setting: 'port', before: 3101, after: 3102 },
    { setting: 'reply_chunk_limit', before: 3000, after: 1200 },
  ])('$setting changed is listed in the preview; confirmed, it makes no lifecycle call, is recorded, counts as an effective change, and the running server keeps its start-time value until a fresh start over the same directories runs the new one', async ({ setting, before, after }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { top: { [setting]: before } as TopLevel })
    expect(run.serverConfig()![setting]).toBe(before)
    const sides = { alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }
    const cp = run.checkpoint()

    const lines = await previewConfig(run, personas, { [setting]: after } as TopLevel)
    expect(lines.filter((l) => l.startsWith(`server-wide setting ${setting} changed:`))).toHaveLength(1)
    expect(h.pendingHeader()).toContain('server-wide settings: 1 changed')
    h.confirm()
    await run.ticks.tick()

    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.since(cp).slackCalls).toEqual([])
    expect(run.since(cp).slackBuilds).toBe(0)
    expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
    // Recorded, and an effective change; the running server still reads the start-time value.
    expect(JSON.parse(h.readRecord()!.toString('utf-8')).source[setting]).toBe(after)
    expect(run.appliedConfigs.at(-1)![setting]).toBe(after)
    expect(run.serverConfig()![setting]).toBe(before)
    const applied = run.logsOf(RELOAD_APPLIED)
    expect(applied).toHaveLength(1)
    expect(applied[0]).toContain('server-wide settings: 1 changed')
    expect(run.logsOf(RELOAD_NOOP)).toEqual([])
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)

    // The next server start runs the record: the new value is in effect.
    await run.stop()
    const restarted = await h.start()
    expect(restarted.serverConfig()![setting]).toBe(after)
    expect(restarted.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
    expectNoPostNoLeak(restarted)
  })
})

describe("a confirmed change never rewrites the template, and each persona's spawn keeps its own memory-read rule", () => {
  beforeEach(useConfigDirs)

  /** The top-level default charlie inherits. */
  const DEFAULT_TOP = (): TopLevel => ({ claude_config_dir: h.configDir('default') })

  /** delta, its files created, added to `personas`. */
  function withDelta(personas: PersonaInput[], overrides: Partial<PersonaInput> = {}): PersonaInput[] {
    const delta = h.persona('delta', overrides)
    h.materialize(delta)
    return [...personas, delta]
  }

  test.each<{ label: string; next: (personas: PersonaInput[]) => PersonaInput[]; kept: string[]; added?: () => string }>([
    { label: 'bravo, the only persona using its directory, removed', next: ([alpha, , charlie]) => [alpha!, charlie!], kept: ['alpha', 'charlie'] },
    {
      label: "delta added whose claude_config_dir is a symlink to alpha's directory",
      next: (personas) => withDelta(personas, { claude_config_dir: configDirLink('delta-link', ownConfigDir('alpha')) }),
      kept: ['alpha', 'bravo', 'charlie'],
      // The rule is built from the path as written, never its real path (alpha's directory).
      added: () => configDirLinkPath('delta-link'),
    },
  ])("$label: the apply makes no makeTemplate call, an added persona's spawn carries only its own rule, and every other persona gets no lifecycle call and its next spawn keeps its own rule (real launch)", async ({ next, kept, added }) => {
    const { run, personas } = await running(['alpha', 'bravo', ['charlie', { claude_config_dir: undefined }]], { ...REAL_LAUNCH, top: DEFAULT_TOP() })
    const dirOf: Record<string, string> = { alpha: ownConfigDir('alpha'), bravo: ownConfigDir('bravo'), charlie: h.configDir('default') }
    for (const name of ['alpha', 'bravo', 'charlie']) expect(lastSpawnAllowOf(run, name)).toEqual(spawnAllowFor(dirOf[name]!))
    const cp = run.checkpoint()

    await applyConfig(run, next(personas), DEFAULT_TOP())

    expect(templateCalls(run)).toEqual([])
    expect(run.since(cp).lifecycle.filter((r) => keysOf(...kept).includes(r.key))).toEqual([])
    if (added !== undefined) {
      expect(run.lifecycle.outcome(h.key('delta'))).toBe('up')
      expect(spawnParamsOf(run, 'delta').map((p) => p.allow)).toEqual([spawnAllowFor(added())])
    }
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    for (const name of kept) {
      expect((await nextLaunch(run, personas.find((p) => p.name === name)!)).allow).toEqual(spawnAllowFor(dirOf[name]!))
    }
    expectNoPostNoLeak(run)
  })

  test("every spawn keeps its start-time per-call arguments: an apply that adds delta with a new directory and also changes mcp_config_path and the system-prompt settings makes no makeTemplate call; delta's spawn passes the start-time mcp_config_path and its own Persona Prompt File, never the operator file, whose absence changes nothing, and only delta's own memory-read rule; alpha's and bravo's next spawns keep their own rules (real launch)", async () => {
    const prompt = join(h.root, 'system-prompt.md')
    writeFileSync(prompt, 'be brief\n')
    const startTop: TopLevel = { mcp_config_path: join(h.root, 'mcp-start.json'), system_prompt_mode: 'append', append_system_prompt_file: prompt }
    const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH, top: startTop })
    // every spawn names its own generated prompt file; an
    // operator file's later absence cannot change a spawn's arguments.
    rmSync(prompt)
    for (const name of ['alpha', 'bravo']) {
      expect(spawnParamsOf(run, name).at(-1)!.agent_args).toEqual(expectedAgentArgs(name, startTop.mcp_config_path!, { configDir: ownConfigDir(name) }))
    }

    await applyConfig(run, withDelta(personas), { mcp_config_path: join(h.root, 'mcp-next.json'), system_prompt_mode: 'none' })

    expect(templateCalls(run)).toEqual([])
    expect(run.serverConfig()!.mcp_config_path).toBe(startTop.mcp_config_path!)
    expect(run.serverConfig()!.system_prompt_mode).toBe('append')
    expect(run.lifecycle.outcome(h.key('delta'))).toBe('up')
    const deltaSpawn = spawnParamsOf(run, 'delta').at(-1)!
    expect(deltaSpawn.agent_args).toEqual(expectedAgentArgs('delta', startTop.mcp_config_path!, { configDir: ownConfigDir('delta') }))
    expect(deltaSpawn.agent_args).not.toContain(prompt)
    expect(deltaSpawn.allow).toEqual(spawnAllowFor(ownConfigDir('delta')))
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    await expectNothingPendingAfter(run)
    for (const persona of personas) expect((await nextLaunch(run, persona)).allow).toEqual(spawnAllowFor(ownConfigDir(persona.name)))
    expectNoPostNoLeak(run)
  })

  // fresh_system_prompt is a start-time server-wide
  // setting. A confirmed change of only it is recorded; the running server keeps
  // `true` and its spawns the pair; the next start runs `false`.
  test("a confirmed change of only fresh_system_prompt to false is recorded and makes no template call or lifecycle operation: the running server keeps true and its next spawn the pair, and the next start's spawns pass no pair (real launch)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const [, bravo] = personas
    const mcp = run.serverConfig()!.mcp_config_path
    expect(spawnParamsOf(run, 'bravo').at(-1)!.agent_args).toEqual(expectedAgentArgs('bravo', mcp, { configDir: ownConfigDir('bravo') }))
    expect(run.serverConfig()!.fresh_system_prompt).toBe(true)
    const cp = run.checkpoint()

    await applyConfig(run, personas, { fresh_system_prompt: false })

    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.since(cp).slackCalls).toEqual([])
    expect(run.since(cp).slackBuilds).toBe(0)
    expect(templateCalls(run)).toEqual([])
    const applied = run.logsOf(RELOAD_APPLIED)
    expect(applied).toHaveLength(1)
    expect(applied[0]).toContain('server-wide settings: 1 changed')
    expect(run.logsOf(RELOAD_NOOP)).toEqual([])
    // The running server keeps its start-time value ...
    expect(run.serverConfig()!.fresh_system_prompt).toBe(true)
    // ... and the record holds the change.
    expect(JSON.parse(h.readRecord()!.toString('utf-8')).source.fresh_system_prompt).toBe(false)
    expect(run.appliedConfigs.at(-1)!.fresh_system_prompt).toBe(false)
    await expectNothingPendingAfter(run)
    // bravo's next spawn still passes the pair.
    expect((await nextLaunch(run, bravo!)).agent_args).toEqual(expectedAgentArgs('bravo', mcp, { configDir: ownConfigDir('bravo') }))
    expectNoPostNoLeak(run)

    await run.stop()
    // Each persona's kept row ended under another directory, so the restart's launch is a reuse spawn.
    for (const persona of personas) h.seedRow(persona, { state: 'ended', configDir: h.configDir(`${persona.name}-earlier`) })
    const restarted = await h.start(REAL_LAUNCH)

    expect(restarted.serverConfig()!.fresh_system_prompt).toBe(false)
    for (const persona of personas) {
      const spawn = spawnParamsOf(restarted, persona.name).at(-1)!
      expect(spawn.reuse_finished).toBe(true)
      expect(spawn.agent_args).toEqual(expectedAgentArgs(persona.name, mcp, { fresh: false, configDir: ownConfigDir(persona.name) }))
    }
    expectNoPostNoLeak(restarted)
  })

  test("step order across all four steps in one apply: bravo's removal and charlie's old half (step 2), delta's in-place change (3), golf's rotation (4), then echo's addition and charlie's new half (5); held members show step 3 starts only once step 2 settled and step 5 only once step 4 settled, and alpha gets nothing", async () => {
    const { run, personas } = await running(['alpha', 'bravo', 'charlie', 'delta', 'golf'])
    const [alpha, , charlie, , golf] = personas
    const [alphaKey, bravoKey, charlieKey, deltaKey, echoKey, golfKey] = keysOf('alpha', 'bravo', 'charlie', 'delta', 'echo', 'golf')
    const movedCharlie = movedDirectory(charlie!)
    const editedDelta = h.persona('delta', { channels: [{ id: ownChannel('delta'), delivery: 'all' }, { id: EXTRA_CHANNEL, delivery: 'all' }] })
    h.rotateCredentials(golf!)
    const echo = h.persona('echo')
    h.materialize(echo)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const teardown = run.lifecycle.hold('teardown', bravoKey)
    const reconnect = run.lifecycle.hold('reconnect', golfKey)

    const { applying } = await confirmConfig(run, [alpha!, movedCharlie, editedDelta, golf!, echo])
    await teardown.entered
    await turns()
    // Step 2 holds on bravo's teardown: charlie's old half settled beside it, and nothing later started.
    expect(run.lifecycle.timeline).toEqual([
      { op: 'teardown', key: bravoKey, phase: 'start' },
      { op: 'teardown', key: charlieKey, phase: 'start' },
      { op: 'teardown', key: charlieKey, phase: 'settled' },
    ])

    teardown.release()
    await reconnect.entered
    await turns()
    // Step 4 holds on golf's reconnect: step 3 settled, and no bring-up has started.
    expect(run.lifecycle.timeline.slice(3)).toEqual([
      { op: 'teardown', key: bravoKey, phase: 'settled' },
      { op: 'update-in-place', key: deltaKey, phase: 'start' },
      { op: 'update-in-place', key: deltaKey, phase: 'settled' },
      { op: 'reconnect', key: golfKey, phase: 'start' },
    ])

    reconnect.release()
    await applying

    const timeline = run.lifecycle.timeline
    expect(timeline[7]).toEqual({ op: 'reconnect', key: golfKey, phase: 'settled' })
    expect(timeline.slice(8).map((e) => `${e.op} ${e.key} ${e.phase}`).sort()).toEqual(
      [
        `bring-up ${charlieKey} settled`,
        `bring-up ${charlieKey} start`,
        `bring-up ${echoKey} settled`,
        `bring-up ${echoKey} start`,
      ].sort(),
    )
    const steps = timeline.map((e) => APPLY_STEP_OF[e.op])
    expect(steps).toEqual([...steps].sort((a, b) => a - b))
    expect(run.lifecycle.of('reconnect')).toEqual([{ op: 'reconnect', key: golfKey, via: 'apply', change: { kind: 'swapped' } }])
    expect(run.lifecycle.outcome(charlieKey)).toBe('up')
    expect(run.lifecycle.outcome(echoKey)).toBe('up')
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'charlie', 'delta', 'golf', 'echo'))
    expect(run.lifecycle.records.filter((r) => r.key === alphaKey && r.via === 'apply')).toEqual([])
    alphaUntouched()
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
    expect(run.logs.at(-1)).toStartWith(`[slack] ${RELOAD_APPLIED}: `)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })
})

// ---------------------------------------------------------------------------
// at apply: no credential value anywhere
// ---------------------------------------------------------------------------

/**
 * A sentinel-bearing error, as a failing Slack client or socket could reject
 * with: its message carries the sentinel inside a token and a URL
 * (`sentinelInMessage`, redacted in a log line), `data` carries it bare
 * (never read).
 */
function sentinelError(what: string): Error {
  return Object.assign(new Error(`${what} failed ${sentinelInMessage(what, APP_TOKEN_PREFIX)}`), {
    code: 'slack_socket_mode_stub_failure',
    data: { ok: false, error: 'internal_error', detail: fakeToken(BOT_TOKEN_PREFIX, what) },
  })
}

/** A plain `Error` (no Slack code) carrying the sentinel in its message (inside a token and a URL) and a request-like `original`. */
function plainSentinelError(): Error {
  return Object.assign(new Error(`socket hang up ${sentinelInMessage('hang-up')}`), {
    original: { headers: { Authorization: `Bearer ${fakeToken(BOT_TOKEN_PREFIX, 'header')}` } },
  })
}

describe('at apply: no credential value in any log line, error, notice, tool result or server-written file', () => {
  /** Rejections that escaped during the case (a test-scoped listener, removed in `afterEach`). */
  let rejections: unknown[]
  const onRejection = (reason: unknown) => void rejections.push(reason)
  /** Whether the case ran the directory sweep. */
  let swept: boolean

  beforeEach(() => {
    rejections = []
    swept = false
    process.on('unhandledRejection', onRejection)
  })

  afterEach(() => {
    process.off('unhandledRejection', onRejection)
    // Named by position only: an escaped reason could hold a token.
    expect(rejections.map((_, i) => `rejection ${i}`)).toEqual([])
    expect(swept).toBe(true)
  })

  /**
   * The closing check of every case: `assertNoLeak` over everything the run
   * captured (logs, statuses, lifecycle records, writer calls and the files
   * they wrote, Slack calls), the agent-director calls and template params,
   * the session notices, `extra`, and every regular file under the harness's
   * temp directory but the operator's own `config.json` and the credentials
   * files in `operatorFiles` (`h.serverSideFiles`: the pending file,
   * `config.json.last-applied`, any leftover `config.json.apply`, queue
   * records, anything else), each by name and content.
   */
  function sweep(run: ReloadRun, operatorFiles: readonly string[], extra: Record<string, unknown> = {}): void {
    const tree = h.serverSideFiles(h.paths.config, ...operatorFiles)
    // The sweep reaches the server-written record (the start and every apply rewrite it).
    expect(Object.keys(tree)).toContain(relative(h.root, h.paths.lastApplied))
    assertNoLeak({
      ...run.captured(extra),
      sessionNotices: run.sessionNotices,
      agentDirectorCalls: run.composition?.agentDirectorCalls ?? [],
      makeTemplateCalls: run.composition?.agentDirector.makeTemplateCalls ?? [],
      tree,
    })
    swept = true
  }

  /** The credentials files of `personas` (operator-written: they hold the fake tokens). */
  function credentialsFilesOf(...personas: PersonaInput[]): string[] {
    return personas.map((p) => p.credentials_file)
  }

  /** The one `reload-applied` line since `cp`, checked to carry no credentials detail (no path, no Slack error, no class). */
  function expectAppliedLineBare(run: ReloadRun, cp: ReturnType<ReloadRun['checkpoint']>, paths: readonly string[]): void {
    const applied = run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${RELOAD_APPLIED}: `))
    expect(applied).toHaveLength(1)
    for (const path of paths) expect(applied[0]).not.toContain(path)
    expect(applied[0]).not.toContain('invalid_auth')
    expect(applied[0]).not.toContain('persona-credentials-')
    expect(applied[0]).not.toContain('bot_token')
    expect(applied[0]).not.toContain('app_token')
  }

  test('control: the sweep fails when a file the server could have written under the temp directory holds the sentinel, and passes once it is gone', async () => {
    const { run, personas } = await running(['alpha'])
    const stray = join(h.stateDir, 'stray.log')
    writeFileSync(stray, `left behind ${fakeToken(BOT_TOKEN_PREFIX, 'stray')}\n`)
    expect(() => sweep(run, credentialsFilesOf(...personas))).toThrow('contains LEAK_SENTINEL')
    rmSync(stray)
    // A leftover confirmation copy in the configuration directory is swept too.
    h.writeApplyBytes(`{"note": "${fakeToken(APP_TOKEN_PREFIX, 'apply')}"}`)
    expect(() => sweep(run, credentialsFilesOf(...personas))).toThrow('contains LEAK_SENTINEL')
    rmSync(h.paths.apply)
    sweep(run, credentialsFilesOf(...personas))
  })

  /**
   * One apply-time Slack contact refused with a sentinel-bearing error (the
   * stub's leak marker: in the message, `original`, request headers and the
   * non-`error` fields of `data`, never in `data.error`).
   */
  interface ContactRow {
    label: string
    opts: RunningOptions
    /**
     * Put the change on disk (and in `config.json`) over the running alpha
     * and bravo; returns the persona the failure line names, as confirmed,
     * its entry index, and every credentials file written.
     */
    change: (personas: PersonaInput[]) => { named: PersonaInput; index: number; files: string[] }
    /** Drive what follows the apply (a backoff attempt on the fake clock). */
    after?: (run: ReloadRun, t0: number) => Promise<unknown>
    /** The class of the one failure line. */
    cls: string
    /** The change is pending again afterwards (a failed credentials change). */
    pendingAgain: boolean
    /** A Slack-unreachable episode opened (and ended with a cleared line) before the refusal. */
    unreachable?: boolean
  }

  const REFUSED_AUTH_TEST = SLACK_AUTH_REJECTED
  const REFUSED_OPEN: StubSlackOptions = { connect: [{ kind: 'platform', error: 'invalid_auth' }] }

  const CONTACT_ROWS: ContactRow[] = [
    {
      label: "bravo's confirmed rotation refused by auth.test (its bot token)",
      opts: { realLifecycle: true },
      change: ([, bravo]) => {
        h.rotateCredentials(bravo!, { slack: REFUSED_AUTH_TEST })
        return { named: bravo!, index: 1, files: [] }
      },
      cls: PERSONA_CREDENTIALS_CHANGE_FAILED,
      pendingAgain: true,
    },
    {
      label: "bravo's confirmed rotation refused at the Socket Mode open (its app token)",
      opts: { realLifecycle: true },
      change: ([, bravo]) => {
        h.rotateCredentials(bravo!, { slack: REFUSED_OPEN })
        return { named: bravo!, index: 1, files: [] }
      },
      cls: PERSONA_CREDENTIALS_CHANGE_FAILED,
      pendingAgain: true,
    },
    {
      label: "bravo's confirmed rotation with Slack unreachable (HTTP 503), then refused on its backoff attempt",
      opts: { realLifecycle: true },
      change: ([, bravo]) => {
        h.rotateCredentials(bravo!, { slack: { authTest: [{ kind: 'http', status: 503 }, { kind: 'platform', error: 'invalid_auth' }] } })
        return { named: bravo!, index: 1, files: [] }
      },
      after: (run, t0) => run.clock.advanceTo(t0 + 5_000),
      cls: PERSONA_CREDENTIALS_CHANGE_FAILED,
      pendingAgain: true,
      unreachable: true,
    },
    {
      label: "bravo's confirmed rotation with Slack unreachable (a plain error carrying the sentinel), then refused on its backoff attempt",
      opts: { realLifecycle: true },
      change: ([, bravo]) => {
        h.rotateCredentials(bravo!, {
          slack: { authTest: [{ kind: 'reject', value: plainSentinelError() }, { kind: 'platform', error: 'invalid_auth' }] },
        })
        return { named: bravo!, index: 1, files: [] }
      },
      after: (run, t0) => run.clock.advanceTo(t0 + 5_000),
      cls: PERSONA_CREDENTIALS_CHANGE_FAILED,
      pendingAgain: true,
      unreachable: true,
    },
    {
      label: 'delta, added, refused by auth.test at its bring-up',
      opts: { realLifecycle: true, slack: { delta: REFUSED_AUTH_TEST } },
      change: (personas) => {
        const delta = h.preparePersona('delta')
        h.writeConfig(configOf(...personas, delta))
        return { named: delta, index: 2, files: [delta.credentials_file] }
      },
      cls: PERSONA_CREDENTIALS_REFUSED,
      pendingAgain: false,
    },
    {
      label: 'delta, added, refused at the Socket Mode open at its bring-up',
      opts: { realLifecycle: true, slack: { delta: REFUSED_OPEN } },
      change: (personas) => {
        const delta = h.preparePersona('delta')
        h.writeConfig(configOf(...personas, delta))
        return { named: delta, index: 2, files: [delta.credentials_file] }
      },
      cls: PERSONA_CREDENTIALS_REFUSED,
      pendingAgain: false,
    },
    {
      label: "the fresh bring-up half of bravo's destructive modify (a new credentials_file path) refused by auth.test",
      opts: { realLifecycle: true },
      change: ([alpha, bravo]) => {
        const moved = withIndependentDestination(h.persona('bravo', { credentials_file: join(dirname(bravo!.credentials_file), 'credentials-moved.json') }))
        h.rotateCredentials(moved, { slack: REFUSED_AUTH_TEST })
        h.writeConfig(configOf(alpha!, moved))
        return { named: moved, index: 1, files: [moved.credentials_file] }
      },
      cls: PERSONA_CREDENTIALS_REFUSED,
      pendingAgain: false,
    },
    {
      label: 'the step-5 recovery bring-up of credentials-broken bravo refused by auth.test',
      opts: { realLifecycle: true, slack: { bravo: REFUSED_AUTH_TEST } },
      change: ([, bravo]) => {
        h.rotateCredentials(bravo!, { slack: REFUSED_AUTH_TEST })
        return { named: bravo!, index: 1, files: [] }
      },
      cls: PERSONA_CREDENTIALS_REFUSED,
      pendingAgain: false,
    },
  ]

  test.each(CONTACT_ROWS)('$label: one failure line names the persona, its personas[i] entry, the path and the Slack error code, and no captured line, error, record, pending file or other server-written file holds the sentinel or a token-like value; alpha is untouched (real composition)', async ({ opts, change, after, cls, pendingAgain, unreachable }) => {
    const { run, personas } = await running(['alpha', 'bravo'], opts)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const { named, index, files } = change(personas)
    const t0 = run.clock.now()
    const cp = run.checkpoint()

    await (await run.confirmPending()).applying
    if (after !== undefined) await after(run, t0)

    // One failure line of its class since the confirmation: the persona, its entry, its path, the Slack error code.
    const failures = run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${cls}: `))
    expect(failures).toHaveLength(1)
    const ref = renderPersonaRef(named.name, h.key(named.name))
    expect(failures[0]).toStartWith(`[slack] ${cls}: personas[${index}] ${ref} path=${JSON.stringify(named.credentials_file)}: `)
    expect(failures[0]).toContain('invalid_auth')
    // A Slack-unreachable episode first, closed by one cleared line before the refusal is logged.
    const unreachableLines = run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${PERSONA_SLACK_UNREACHABLE}: `))
    if (unreachable) {
      expect(unreachableLines).toHaveLength(2)
      expect(unreachableLines[0]).toContain(ref)
      expect(unreachableLines[1]).toContain('cleared: ')
    } else {
      expect(unreachableLines).toEqual([])
    }
    expectAppliedLineBare(run, cp, [named.credentials_file])
    alphaUntouched()
    if (pendingAgain) await expectCredentialsPending(run, named)
    expect(run.slackPosts()).toEqual([])
    sweep(run, [...credentialsFilesOf(...personas), ...files])
  })

  test.each<{ label: string; content: () => string | Record<string, unknown>; cause: string }>([
    { label: 'not JSON (a token written bare)', content: () => `{"bot_token": ${fakeToken(BOT_TOKEN_PREFIX, 'bare')}}`, cause: 'not valid JSON' },
    { label: 'a wrong prefix', content: () => ({ bot_token: fakeToken('xoxp-', 'wrong') }), cause: 'bot_token must start with xoxb-' },
    {
      label: 'swapped prefixes',
      content: () => ({ bot_token: fakeToken(APP_TOKEN_PREFIX, 'swapped'), app_token: fakeToken(BOT_TOKEN_PREFIX, 'swapped') }),
      cause: 'bot_token must start with xoxb-; app_token must start with xapp-',
    },
    {
      label: 'an extra key, itself named like a token',
      content: () => ({ [fakeToken(BOT_TOKEN_PREFIX, 'key')]: fakeToken(APP_TOKEN_PREFIX, 'value') }),
      cause: '1 unexpected key (only bot_token and app_token are allowed)',
    },
  ])("bravo's confirmed credentials file, locally invalid with the sentinel in the offending content ($label): the change-failed line describes the key and rule only, and the pending file rewritten on the next tick carries bravo's credentials line with no value (real composition)", async ({ content, cause }) => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true })
    const [, bravo] = personas
    const alphaUntouched = watchUntouched(run, 'alpha')
    const written = content()
    h.writeCredentialsContent(bravo!, written)
    const cp = run.checkpoint()

    await (await run.confirmPending()).applying

    const failed = changeFailedLines(run, bravo!, 1)
    expect(failed).toHaveLength(1)
    expect(failed[0]).toContain(`credentials file is invalid: ${cause}`)
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toHaveLength(1)
    expect(run.bringUps.state(h.key('bravo'))?.outcome).toBe('up')
    expectAppliedLineBare(run, cp, [bravo!.credentials_file])
    alphaUntouched()
    // Pending again: the credentials line, and nothing of the file's content, in the rewritten file.
    await expectCredentialsPending(run, bravo!)
    const credentialsLines = h.pendingLines()!.filter((l) => l.startsWith(credentialsLineStart(bravo!)))
    expect(credentialsLines).toHaveLength(1)
    assertNoLeak({ credentialsLines, pending: writtenFile(h.paths.pending) })
    // The operator's file does hold the sentinel: the sweep's exclusion of it is what lets the rest be checked.
    expect(() => assertNoLeak(writtenFile(bravo!.credentials_file))).toThrow()
    expect(run.slackPosts()).toEqual([])
    sweep(run, credentialsFilesOf(...personas))
  })

  test("the unhandled-rejection leg at apply: bravo's reconnect start() never settles, is abandoned at 10 s and then rejects with a sentinel-bearing error, and at the later swap the old socket's disconnect() rejects the same way; no rejection escapes, later ticks run, and nothing logged leaks", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true })
    const [, bravo] = personas
    const bravoKey = h.key('bravo')
    const alphaUntouched = watchUntouched(run, 'alpha')
    const deferred = makeDeferredConnect()
    const { label } = h.rotateCredentials(bravo!, { slack: { connect: [deferred.outcome] } })
    const oldSocket = run.stub('bravo').socket
    const disconnectErrors: Error[] = []
    const disconnect = spyOn(oldSocket, 'disconnect').mockImplementation(() => {
      const err = sentinelError('disconnect')
      disconnectErrors.push(err)
      return Promise.reject(err)
    })
    const t0 = run.clock.now()
    const cp = run.checkpoint()

    try {
      const { applying } = await run.confirmPending()
      await until(() => run.socketActivity('bravo').includes(`started ${label}`))
      await run.clock.advanceTo(t0 + 10_000)
      await applying
      expect(run.lifecycle.of('reconnect')).toEqual([
        { op: 'reconnect', key: bravoKey, via: 'apply', change: { kind: 'retrying', connection: 'kept' } },
      ])

      // The abandoned start() now rejects, late, with a sentinel-bearing Slack error.
      deferred.settle({ kind: 'platform', error: 'invalid_auth' })
      await turns()
      expect(rejections).toEqual([])

      // The backoff's next attempt connects and swaps; the old socket's close rejects.
      await run.clock.advanceTo(t0 + 15_000)
      await until(() => disconnect.mock.calls.length === 1)
      await turns()
    } finally {
      disconnect.mockRestore()
    }
    expect(disconnectErrors).toHaveLength(1)
    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    expect(run.connections.manager.identity(bravoKey)).toEqual(identityOf(run.credentialsStub('bravo', label)))
    expect(rejections).toEqual([])

    // Later ticks run: nothing is pending, and a further edit is previewed.
    const ticksRun = run.ticks.ticksRun
    await run.ticks.tick()
    expect(run.ticks.ticksRun).toBe(ticksRun + 1)
    expect(h.pendingExists()).toBe(false)
    h.writeConfig(configOf(h.persona('alpha', { channels: [{ id: ownChannel('alpha'), delivery: 'mentions' }] }), bravo!))
    await run.ticks.tick()
    expect(h.pendingHeader()).toContain('1 modified in place')
    // The lifecycle's late reconnected line, and every line since, token-free.
    expect(run.since(cp).logs).toContain(
      `[slack] persona ${renderPersonaRef('bravo', bravoKey)}: reconnected with its changed credentials; its instance and MCP session are kept`,
    )
    alphaUntouched()
    expect(run.slackPosts()).toEqual([])
    // The errors themselves hold the sentinel: what was logged of them does not.
    expect(() => assertNoLeak(disconnectErrors)).toThrow()
    sweep(run, credentialsFilesOf(...personas))
  })

  test("a Web API call rejected during an apply: bravo's bot token revoked while its confirmed reconnect waits; the persona-credentials-refused line gives the Web API cause (method and Slack error code), a later call through the client a consumer holds is refused locally (WebApiCallRefusedLocallyError), and the recovery that follows logs its lifecycle lines, none holding a value (real composition)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const [, bravo] = personas
    const bravoKey = h.key('bravo')
    const ref = renderPersonaRef('bravo', bravoKey)
    h.rotateCredentials(bravo!)
    const reconnect = run.lifecycle.hold('reconnect', bravoKey)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const oldStub = run.stub('bravo')
    // The watched client a consumer holds (as a poller or notice site that looked it up earlier would).
    const held = run.connections.manager.webClient(bravoKey)!
    const cp = run.checkpoint()

    const { applying } = await run.confirmPending()
    await reconnect.entered
    run.revokeBotToken('bravo')
    const react = { chat_id: ownChannel('bravo'), message_id: '1700000000.000100', emoji: 'eyes' }
    // The tool handler's failure line goes to console.error: captured for the leak check, not printed.
    const consoleLines: string[] = []
    const consoleSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => void consoleLines.push(args.map(String).join(' ')))
    let refused: { isError: boolean; text: string }
    try {
      refused = await run.callTool('bravo', 'react', react)
    } finally {
      consoleSpy.mockRestore()
    }
    expect(refused.isError).toBe(true)
    const refusedLines = run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${PERSONA_CREDENTIALS_REFUSED}: `))
    expect(refusedLines).toEqual([
      `[slack] ${PERSONA_CREDENTIALS_REFUSED}: personas[1] ${ref} path=${JSON.stringify(bravo!.credentials_file)}: bot_token refused by a Web API call (reactions.add): Slack error token_revoked`,
    ])
    // The next call through the latched client is refused locally: never sent to Slack.
    let local: unknown
    try {
      await held.reactions.add({ channel: ownChannel('bravo'), timestamp: '1700000000.000100', name: 'eyes' })
    } catch (err) {
      local = err
    }
    expect(local).toBeInstanceOf(Error)
    expect((local as Error).name).toBe('WebApiCallRefusedLocallyError')
    expect(oldStub.calls.reactionsAdd).toHaveLength(1)
    reconnect.release()
    await applying

    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    // The drop and recovery lifecycle lines by prefix and count only (their wording is persona-lifecycle.test.ts's), checked by the sweep.
    expect(run.since(cp).logs.filter((l) => l.startsWith(`[slack] persona ${ref}: `))).toHaveLength(4)
    expectAppliedLineBare(run, cp, [bravo!.credentials_file])
    alphaUntouched()
    await expectNothingPendingAfter(run)
    expect(run.slackPosts()).toEqual([])
    sweep(run, credentialsFilesOf(...personas), { refused, local, console: consoleLines })
  })

  test.each<{ label: string; slack?: StubSlackOptions; drive: (run: ReloadRun) => Promise<unknown>; lines: number }>([
    {
      label: 'swaps at once',
      drive: async () => undefined,
      lines: 1,
    },
    {
      label: 'meets Slack unreachable, then swaps on its backoff attempt (the reconnect episode and its cleared line)',
      slack: { authTest: [{ kind: 'http', status: 503 }] },
      drive: (run) => run.clock.runNext(),
      lines: 2,
    },
    {
      label: 'meets Slack unreachable while its old connection is refused on reopen, then swaps and is up again',
      slack: { authTest: [{ kind: 'network' }] },
      drive: async (run) => {
        await run.refuseReopen('bravo')
        await run.clock.runNext()
      },
      lines: 4,
    },
  ])("bravo's confirmed rotation $label: its $lines lifecycle line(s) and the manager's unreachable lines are logged, none holding a value (real composition)", async ({ slack, drive, lines }) => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const [, bravo] = personas
    const bravoKey = h.key('bravo')
    const alphaUntouched = watchUntouched(run, 'alpha')
    const { label } = h.rotateCredentials(bravo!, { slack })
    const cp = run.checkpoint()

    await (await run.confirmPending()).applying
    await drive(run)

    expect(run.currentStub('bravo')).toBe(run.credentialsStub('bravo', label))
    expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
    // The lifecycle's lines by prefix and count only (their wording is persona-lifecycle.test.ts's), checked by the sweep.
    const prefix = `[slack] persona ${renderPersonaRef('bravo', bravoKey)}: `
    expect(run.since(cp).logs.filter((l) => l.startsWith(prefix))).toHaveLength(lines)
    const unreachable = run.since(cp).logs.filter((l) => l.startsWith(`[slack] ${PERSONA_SLACK_UNREACHABLE}: `))
    expect(unreachable.map((l) => l.includes('cleared: '))).toEqual(slack === undefined ? [] : [false, true])
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
    alphaUntouched()
    await expectNothingPendingAfter(run)
    expect(run.slackPosts()).toEqual([])
    sweep(run, credentialsFilesOf(...personas))
  })

  test("a teardown step before its turn fails with a sentinel-bearing error (bravo's destructive modify): the \"before its turn failed\" line renders its message redacted, and the teardown and fresh bring-up still complete (real composition)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], { realLifecycle: true })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const alphaUntouched = watchUntouched(run, 'alpha')
    const moved = movedDirectory(bravo!)
    const thrown: Error[] = []
    const cancel = run.bringUps.cancel.bind(run.bringUps)
    // Only the first cancel (the one before its serializer turn) throws.
    const spy = spyOn(run.bringUps, 'cancel').mockImplementation((key: string) => {
      if (thrown.length === 0) {
        const err = sentinelError('cancel')
        thrown.push(err)
        throw err
      }
      return cancel(key)
    })
    const cp = run.checkpoint()

    try {
      await applyConfig(run, [alpha!, moved])
    } finally {
      spy.mockRestore()
    }

    expect(thrown).toHaveLength(1)
    const prefix = `[slack] persona teardown of ${renderPersonaRef('bravo', bravoKey)}`
    const beforeTurn = run.since(cp).logs.filter((l) => l.startsWith(`${prefix}: cancelling its bring-up retries before its turn failed: `))
    expect(beforeTurn).toHaveLength(1)
    // The describeThrownValue form (type, safe code, message, frames): the thrown message is kept with its token and URL redacted.
    expect(beforeTurn[0]).toStartWith(`${prefix}: cancelling its bring-up retries before its turn failed: Error code=slack_socket_mode_stub_failure `)
    expect(beforeTurn[0]).toContain(`cancel failed ${REDACTED_SENTINEL_TAIL}`)
    expect(run.since(cp).logs).toContain(`${prefix}: complete`)
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: bravoKey, via: 'apply' },
      { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: bravoKey, via: 'apply' },
    ])
    expect(() => assertNoLeak(thrown)).toThrow()
    alphaUntouched()
    await expectNothingPendingAfter(run)
    expect(run.slackPosts()).toEqual([])
    sweep(run, credentialsFilesOf(...personas))
  })

  test("delta, added with a claude_config_dir that does not resolve (a dangling symlink), is held at its apply bring-up (persona-config-dir-unresolvable) and never connects; its confirmed rotation opens no connection, is taken (not pending again) and is what it connects with once the directory resolves, then the cleared line and its launch follow; nothing holds a value (real launch)", async () => {
    await useConfigDirs()
    const { run, personas } = await running(['alpha', 'bravo'], REAL_LAUNCH)
    const deltaKey = h.key('delta')
    const target = h.configDir('delta-target')
    const link = configDirLink('delta-link', target)
    rmSync(target, { recursive: true })
    const delta = h.persona('delta', { claude_config_dir: link })
    h.materialize(delta)
    const alphaUntouched = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()

    // The addition: held before its Slack step, so no client is built and nothing connects.
    await applyConfig(run, [...personas, delta])
    expect(run.bringUps.state(deltaKey)).toMatchObject({ outcome: 'retrying', causes: { configDir: expect.anything() } })
    expect(run.isUp('delta')).toBe(false)
    const held = run.logsOf(PERSONA_CONFIG_DIR_UNRESOLVABLE)
    expect(held).toHaveLength(1)
    expect(held[0]).toStartWith(`[slack] ${PERSONA_CONFIG_DIR_UNRESOLVABLE}: personas[2] ${renderPersonaRef('delta', deltaKey)} path=${JSON.stringify(link)}: `)
    expect(run.socketActivity('delta')).toEqual([])
    expect(run.connections.manager.status(deltaKey)).toBeUndefined()
    expect(run.slackCalls()[deltaKey] ?? []).toEqual([])
    expect(run.lifecycle.records.filter((r) => r.key === deltaKey && r.op === 'launch')).toEqual([])

    // Its rotation, confirmed: taken for its return; it opens no connection.
    const { label } = h.rotateCredentials(delta)
    const rotation = run.checkpoint()
    await (await run.confirmPending()).applying
    expect(run.lifecycle.of('reconnect')).toEqual([
      { op: 'reconnect', key: deltaKey, via: 'apply', change: { kind: 'retrying', connection: 'none' } },
    ])
    expect(run.since(rotation).slackBuilds).toBe(0)
    expect(run.socketActivity('delta')).toEqual([])
    expect(run.connections.manager.status(deltaKey)).toBeUndefined()
    expect(run.logsOf(PERSONA_CREDENTIALS_CHANGE_FAILED)).toEqual([])
    expect(run.isUp('delta')).toBe(false)
    // Not pending again: later ticks find nothing to preview or apply.
    await expectNothingPendingAfter(run)

    // The directory comes back: its re-check logs the cleared line, connects with the rotated credentials and launches it.
    h.configDir('delta-target')
    await run.clock.advance(5_000)
    const lines = run.logsOf(PERSONA_CONFIG_DIR_UNRESOLVABLE)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('cleared: ')
    expect(run.socketActivity('delta')).toEqual([`built ${label}`, `started ${label}`, `connected ${label}`])
    expect(run.currentStub('delta')).toBe(run.credentialsStub('delta', label))
    expect(run.connections.manager.identity(deltaKey)).toEqual(identityOf(run.credentialsStub('delta', label)))
    expect(run.isUp('delta')).toBe(true)
    expect(run.lifecycle.records.filter((r) => r.key === deltaKey && r.op === 'launch')).toEqual([
      { op: 'launch', key: deltaKey, via: 'retry', action: 'spawned' },
    ])
    expect(lastSpawnOf(run, 'delta')).toMatchObject({ claudeConfigDir: link })
    expect(run.clock.pendingCount()).toBe(0)
    alphaUntouched()
    expect(run.slackPosts()).toEqual([])
    sweep(run, credentialsFilesOf(...personas, delta))
  })
})

describe('delivery and Joined Threads survive destination changes', () => {
  // Measured scheduler median: 234–271 ms. A host stall reached 4.9 s in job
  // j20261220003107-ba6696. This is a host-stall backstop, not the case's cost:
  // 20 s leaves over 3× margin above that stall plus the case's work.
  const DESTINATION_CHANGE_CASE_TIMEOUT_MS = 20_000
  test.each((['strict', 'open'] as const).flatMap(mode =>
    (['off', 'mentions', 'all', 'thread_hybrid'] as const).map(delivery => ({ mode, delivery }))))(
    '$mode / $delivery keeps choices, stamps and joins through confirmed destinations and mode switches', async ({ mode, delivery }) => {
    const channel = EXTRA_CHANNEL, neighbor = OTHER_CHANNEL
    const { run, personas: [alpha, bravo] } = await running([
      ['alpha', { channels: [{ id: channel, delivery }, { id: neighbor, delivery: 'thread_hybrid' }],
        permission_prompts: 'dm', dm: { enabled: true, contact: CONTACT } }],
      ['bravo', { channels: [{ id: channel, delivery: 'mentions' }, { id: neighbor, delivery: 'mentions' }],
        permission_prompts: 'dm', dm: { enabled: true, contact: CONTACT } }],
    ], { ...REAL_WITH_SESSIONS, threadMemory: {}, top: { channel_mode: mode } })
    const authority = run.controller.sharedChannels()!
    if (delivery === 'thread_hybrid') await run.joinThread('alpha', channel, THREAD_ROOTS.primary)
    await run.joinThread('alpha', neighbor, THREAD_ROOTS.secondary)
    const before = authority.snapshot().personas.alpha!, session = run.session('alpha')
    const stamps = [channel, neighbor].map(c => authority.channelStamp('alpha', c))
    const journal = readFileSync(threadPath(h.stateDir, 'alpha'))
    const confirmTransition = async (personas: PersonaInput[], nextMode: 'strict' | 'open', expected: Array<ReloadLifecycleRecord & { op: 'update-in-place' | 'teardown' }>) => {
      const cp = run.checkpoint(), timeline = run.lifecycle.timeline.length, calls = run.composition!.calls.length
      const adCalls = stubCallCount(run.composition!.agentDirector)
      const adOrder = run.composition!.agentDirectorOrder.length
      const kept = run.serverConfig()!.personas.map(({ name, key }) => ({
        name, key, side: slackSideOf(run, name), client: run.connections.clientFor(key),
        socket: run.stub(name).socket, session: run.session(name),
      }))
      const untouched = kept.filter(({ key }) => !expected.some(record => record.key === key))
        .map(({ name }) => watchUntouched(run, name))
      const expectKept = (removed: string[] = []) => {
        expect(run.since(cp).slackBuilds).toBe(0)
        expect(run.since(cp).slackCalls).toEqual([])
        for (const before of kept) {
          expect(slackSideOf(run, before.name)).toEqual(removed.includes(before.key)
            ? { ...before.side, disconnects: before.side.disconnects.map(n => n + 1) } : before.side)
          if (removed.includes(before.key)) continue
          expect(run.connections.clientFor(before.key)).toBe(before.client)
          expect(run.stub(before.name).socket).toBe(before.socket)
          expect(run.session(before.name)).toBe(before.session)
          expect(before.session!.connected).toBe(true)
        }
      }
      await previewConfig(run, personas, { channel_mode: nextMode })
      expect(run.since(cp).lifecycle).toEqual([])
      expect(run.lifecycle.timeline.slice(timeline)).toEqual([])
      expect(run.composition!.calls.slice(calls)).toEqual([])
      expect(stubCallCount(run.composition!.agentDirector)).toBe(adCalls)
      expectKept()
      h.confirm(); await run.ticks.tick()
      expect(run.since(cp).lifecycle).toEqual(expected)
      expect(run.lifecycle.timeline.slice(timeline)).toEqual(expected.flatMap(({ op, key }) => [
        { op, key, phase: 'start' }, { op, key, phase: 'settled' },
      ]))
      const removed = expected.filter(({ op }) => op === 'teardown').map(({ key }) => key)
      expectKept(removed)
      expect(stubCallCount(run.composition!.agentDirector)).toBe(adCalls + removed.length)
      expect(run.composition!.agentDirectorOrder.slice(adOrder)).toEqual(removed.map(key => `kill ${personaInstanceId(key)}`))
      for (const key of removed) {
        expect(run.connections.manager.status(key)).toBeUndefined()
        expect(run.bringUps.state(key)).toBeUndefined()
      }
      for (const check of untouched) check()
      for (const before of kept.filter(({ key }) => !expected.some(record => record.key === key))) {
        expect(run.composition!.calls.slice(calls).filter(([, key]) => key === before.key)).toEqual([])
      }
      if (removed.length === 0) {
        expect(run.composition!.calls.slice(calls)).toEqual(expected.map(({ key }) => ['destinations.forget', key]))
      }
      expectNoPostNoLeak(run)
    }
    let sequence = 0
    const assertUnchanged = async () => {
      expect(authority.snapshot().personas.alpha!.assignments).toEqual(before.assignments)
      expect(authority.choice('alpha', channel)).toBe(delivery)
      expect([channel, neighbor].map(c => authority.channelStamp('alpha', c))).toEqual(stamps)
      expect(readFileSync(threadPath(h.stateDir, 'alpha'))).toEqual(journal)
      expect(run.threadMemory!.view('alpha', channel, THREAD_ROOTS.primary)).toBe(delivery === 'thread_hybrid' ? 'joined' : 'not-joined')
      expect(run.threadMemory!.view('alpha', neighbor, THREAD_ROOTS.secondary)).toBe('joined')
      expect(run.session('alpha')).toBe(session)
      const from = run.queued('alpha').length
      const events = [
        { text: 'plain message' },
        { text: 'reply in joined thread', thread_ts: THREAD_ROOTS.primary },
        { text: 'reply in other thread', thread_ts: THREAD_ROOTS.third },
        { text: `${mentionText(run.stub('alpha').identity.botUserId)} mention`, thread_ts: THREAD_ROOTS.primary },
        { text: `${broadcastText()} broadcast`, thread_ts: THREAD_ROOTS.primary },
      ].map(event => makeChannelMessage({ channel, ...event, ts: `1700000010.${String(++sequence).padStart(6, '0')}` }))
      for (const event of events) await run.deliver('alpha', event)
      const selected = delivery === 'off' ? [] : delivery === 'all'
        ? [[0, 'receive_all'], [1, 'receive_all'], [2, 'receive_all'], [3, 'mention'], [4, 'broadcast']] as const
        : delivery === 'thread_hybrid' ? [[1, 'thread'], [3, 'mention'], [4, 'broadcast']] as const
          : [[3, 'mention'], [4, 'broadcast']] as const
      expect(run.queued('alpha').slice(from).map(({ accepted: { channel, ts, text, via } }) => ({ channel, ts, text, via }))).toEqual(
        selected.map(([index, via]) => ({ channel, ts: events[index]!.ts as string, text: events[index]!.text as string, via })))
      expect(run.queued('bravo')).toEqual([])
      assertNoLeak(run.captured())
    }
    await assertUnchanged()
    // Each transition is a real preview and confirmed application. No assignment
    // request accompanies it, so destination edits cannot rewrite the choices.
    for (const destination of [channel, 'dm', neighbor, channel]) {
      await confirmTransition([alpha!, { ...bravo!, permission_prompts: destination }], mode, [
        { op: 'update-in-place', key: h.key('bravo'), via: 'apply', settings: ['permission_prompts'] },
      ])
      await assertUnchanged()
    }
    for (const nextMode of [mode === 'open' ? 'strict' : 'open', mode] as const) {
      await confirmTransition([alpha!, { ...bravo!, permission_prompts: channel }], nextMode, [])
      expect(run.serverConfig()!.channel_mode).toBe(nextMode)
      run.stub('alpha').script.inventory.push(membershipPage([channel, neighbor]))
      run.membershipScanner.request('alpha'); await run.membershipClock.runNext()
      await assertUnchanged()
    }
    await confirmTransition([alpha!], mode, [{ op: 'teardown', key: h.key('bravo'), via: 'apply' }])
    await assertUnchanged()
    await confirmTransition([{ ...alpha!, permission_prompts: channel }], mode, [
      { op: 'update-in-place', key: h.key('alpha'), via: 'apply', settings: ['permission_prompts'] },
    ])
    await assertUnchanged()
    expectNoPostNoLeak(run)
  }, DESTINATION_CHANGE_CASE_TIMEOUT_MS)
})

describe('durable queues across confirmed persona changes', () => {
  test('next routed event and ordinary MCP tools share operator/bot/mode/destination changes without replacing sessions or clients', async () => {
    const shared = EXTRA_CHANNEL, discovered = 'C0DISCOVER', moved = OTHER_CHANNEL
    const { run, personas: [alpha, bravo] } = await running([
      ['alpha', { channels: [{ id: shared, delivery: 'all' }], permission_prompts: 'dm', dm: { enabled: true, contact: CONTACT } }],
      ['bravo', { channels: [{ id: shared, delivery: 'all' }, { id: moved, delivery: 'all' }], permission_prompts: shared }],
    ], { ...REAL_WITH_SESSIONS, top: { channel_mode: 'open' } })
    const authority = run.controller.sharedChannels()!, session = run.session('alpha'), siblingSession = run.session('bravo')
    const socket = run.stub('alpha').socket, client = run.connections.clientFor('alpha')
    const confirmTransition = async (expected: Array<ReloadLifecycleRecord & { op: 'update-in-place' }>, forgets: string[] = []) => {
      const cp = run.checkpoint(), timeline = run.lifecycle.timeline.length, calls = run.composition!.calls.length
      const adCalls = stubCallCount(run.composition!.agentDirector)
      const sides = { alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }
      const identities = ['alpha', 'bravo'].map(name => ({ name, client: run.connections.clientFor(h.key(name)), socket: run.stub(name).socket }))
      const expectKept = () => {
        expect(stubCallCount(run.composition!.agentDirector)).toBe(adCalls)
        expect(run.since(cp).slackBuilds).toBe(0); expect(run.since(cp).slackCalls).toEqual([])
        expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
        expect(run.session('alpha')).toBe(session); expect(session!.connected).toBe(true)
        expect(run.session('bravo')).toBe(siblingSession); expect(siblingSession!.connected).toBe(true)
        for (const kept of identities) {
          expect(run.connections.clientFor(h.key(kept.name))).toBe(kept.client)
          expect(run.stub(kept.name).socket).toBe(kept.socket)
        }
      }
      const untouched = ['alpha', 'bravo'].filter(name => !expected.some(record => record.key === h.key(name)))
        .map(name => watchUntouched(run, name))
      await run.ticks.tick()
      expect(h.pendingExists()).toBe(true)
      expect(run.since(cp).lifecycle).toEqual([])
      expect(run.lifecycle.timeline.slice(timeline)).toEqual([])
      expect(run.composition!.calls.slice(calls)).toEqual([])
      expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
      expectKept()
      assertNoLeak(run.captured())
      h.confirm(); await run.ticks.tick()
      expect(run.since(cp).lifecycle).toEqual(expected)
      expect(run.lifecycle.timeline.slice(timeline)).toEqual(expected.flatMap(({ op, key }) => [
        { op, key, phase: 'start' }, { op, key, phase: 'settled' },
      ]))
      expect(run.composition!.calls.slice(calls)).toEqual(forgets.map(key => ['destinations.forget', key]))
      expect(stubCallCount(run.composition!.agentDirector)).toBe(adCalls)
      expect(run.since(cp).slackBuilds).toBe(0); expect(run.since(cp).slackCalls).toEqual([])
      expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
      for (const check of untouched) check()
      expect(run.session('alpha')).toBe(session); expect(run.session('bravo')).toBe(siblingSession)
      expectKept()
      assertNoLeak(run.captured())
    }
    let number = 0
    const event = (text: string, channel = shared) => makeChannelMessage({ channel, text, ts: `1700000020.${String(++number).padStart(6, '0')}` })
    const send = async (text: string) => { await run.deliver('alpha', event(text)); return run.queued('alpha').length }
    // A saved all applies even in bravo's destination, and the paired mention
    // events retain exactly one accepted original item.
    expect(await send('plain at another destination')).toBe(1)
    const mention = event(`  ${mentionText(run.stub('alpha').identity.botUserId)} original\r\n😀  `)
    await run.deliver('alpha', makeAppMention({ ...mention, type: 'app_mention' })); await run.deliver('alpha', mention)
    expect(run.queued('alpha')).toHaveLength(2)
    expect(run.queued('alpha')[1]!.accepted).toMatchObject({ text: mention.text, via: 'mention' })
    const movedBravo = { ...bravo!, permission_prompts: moved }
    h.writeConfig({ personas: [alpha!, movedBravo], channel_mode: 'open' })
    await confirmTransition([{ op: 'update-in-place', key: h.key('bravo'), via: 'apply', settings: ['permission_prompts'] }], [h.key('bravo')])
    expect(authority.choice('alpha', shared)).toBe('all')
    expect(await send('saved all after destination moved')).toBe(3)
    run.stub('alpha').script.inventory.push(membershipPage([{ id: shared, is_channel: true, is_group: false, is_im: false, is_mpim: false, is_ext_shared: true }]))
    run.membershipScanner.request('alpha'); await run.membershipClock.runNext()
    expect(run.membership.read('alpha', shared, 'open')).toEqual({ kind: 'ineligible', reason: 'external-sharing' })
    expect(await send('open external share refused')).toBe(3)
    run.stub('alpha').script.inventory.push(membershipPage([shared]))
    run.membershipScanner.request('alpha'); await run.membershipClock.runNext()
    const request = deliveryAttempt('composition-bot-off', shared, 'off')
    expect((await run.callTool('alpha', 'set_channel_delivery', request)).isError).toBe(false)
    expect(await send('off after real MCP')).toBe(3)
    expect((await run.callTool('alpha', 'fetch_messages', { channel: shared })).isError).toBe(false)
    const strictInput = [alpha!, movedBravo]
    h.writeConfig({ personas: strictInput, channel_mode: 'strict' })
    await confirmTransition([])
    expect(authority.choice('alpha', shared)).toBe('off')
    const tools = [
      ['reply', (channel: string) => ({ reply_in: 'channel', chat_id: channel, text: 'ordinary' })],
      ['react', (channel: string) => ({ chat_id: channel, message_id: mention.ts, emoji: 'eyes' })],
      ['edit_message', (channel: string) => ({ chat_id: channel, message_id: mention.ts, text: 'ordinary' })],
      ['fetch_messages', (channel: string) => ({ channel })],
      ['download_attachment', (channel: string) => ({ chat_id: channel, message_id: mention.ts })],
    ] as const
    async function refusesEveryTool(channel: string) {
      const checkpoint = run.checkpoint()
      for (const [tool, args] of tools) expect((await run.callTool('alpha', tool, args(channel))).isError).toBe(true)
      expect(run.since(checkpoint).slackCalls).toEqual([])
    }
    await refusesEveryTool(shared) // open bot-off retained by strict activation
    run.stub('alpha').script.inventory.push(membershipPage([{ id: shared, is_channel: true, is_group: false, is_im: false, is_mpim: false, is_ext_shared: true }, discovered]))
    run.membershipScanner.request('alpha'); await run.membershipClock.runNext()
    expect(authority.choice('alpha', discovered)).toBe('off')
    await refusesEveryTool(discovered)
    const target = authority.config().personas.find(p => p.key === 'alpha')!
    const assign = async (delivery: DeliveryMode) => {
      run.request('request', [buildOperatorAssignment(target, authority.incarnation('alpha')!, shared, delivery)])
      await confirmTransition([{ op: 'update-in-place', key: h.key('alpha'), via: 'apply', settings: ['delivery'] }])
    }
    await assign('all')
    expect(run.membership.read('alpha', shared, 'strict').kind).toBe('eligible')
    expect(await send('strict externally shared accepted')).toBe(4)
    await assign('off'); expect(await send('operator off')).toBe(4); await refusesEveryTool(shared)
    await assign('all')
    expect(authority.choice('alpha', shared)).toBe('all')
    expect((await run.callTool('alpha', 'fetch_messages', { channel: shared })).isError).toBe(false)
    await run.stub('alpha').socket.deliver({ type: 'channel_left', channel: shared,
      event_ts: ((run.membershipClock.now() + 1) / 1000).toFixed(3) }, { event_id: 'EvCOMPOSEDLEAVE' })
    expect(authority.choice('alpha', shared)).toBeUndefined(); await refusesEveryTool(shared)
    expect(await send('removed')).toBe(4)
    expect(run.queued('alpha').map(({ accepted: { text, channel, via } }) => ({ text, channel, via }))).toEqual([
      { text: 'plain at another destination', channel: shared, via: 'receive_all_shared' },
      { text: String(mention.text), channel: shared, via: 'mention' },
      { text: 'saved all after destination moved', channel: shared, via: 'receive_all_shared' },
      { text: 'strict externally shared accepted', channel: shared, via: 'receive_all_shared' },
    ])
    expect(run.queued('bravo')).toEqual([])
    expect(run.session('alpha')).toBe(session); expect(run.session('bravo')).toBe(siblingSession)
    expect(run.stub('alpha').socket).toBe(socket); expect(run.connections.clientFor('alpha')).toBe(client)
    assertNoLeak(run.captured())
  })

describe('reaction_notices turned off and back on applies in place at confirmation, keeping the instance (the in-place row)', () => {
  /** The reacted message's ts: the persona's own message in its own channel. */
  const REACTED_TS = '1700000300.000100'

  test.each<ChannelMode>(['strict', 'open'])(
    "%s mode: bravo's setting is published only once confirmed, as one in-place update each way, with its session, connection and row kept and alpha untouched; bravo's next new reaction follows it, alpha's never",
    async (mode) => {
      const { run, personas } = await running(['alpha', 'bravo'], { ...REAL_WITH_SESSIONS, top: { channel_mode: mode } })
      const [alpha, bravo] = personas
      const bravoKey = h.key('bravo')
      const session = run.session('bravo')!
      const effective = () => run.serverConfig()!.personas.map((p) => [p.name, p.reaction_notices])
      expect(effective()).toEqual([['alpha', true], ['bravo', true]])
      const accepted: Record<string, string[]> = { alpha: [], bravo: [] }
      let n = 0
      /**
       * A new human reaction (a fresh `event_ts`) to the persona's message in
       * its own channel, through the run's socket and event router. It is
       * acked once, and either accepted (one more queued item, no drop line)
       * or, with `notices` false, dropped with only the builder's
       * `notices-off` line, no item and no Slack call. Every item the
       * persona holds is one this helper saw accepted, so nothing dropped is
       * ever backfilled.
       */
      async function react(name: string, notices: boolean, type: 'reaction_added' | 'reaction_removed' = 'reaction_added'): Promise<void> {
        const eventTs = `1700000300.${String(++n).padStart(6, '0')}`
        const channel = ownChannel(name)
        const socket = run.stub(name).socket
        const from = { acks: socket.acks.length, logs: run.logs.length, calls: run.stub(name).callLog.length }
        await run.deliver(name, makeReaction(type, {
          user: CONTACT, reaction: 'white_check_mark', item_user: run.stub(name).identity.botUserId, event_ts: eventTs,
        }, { channel, ts: REACTED_TS }))
        expect(socket.acks.length - from.acks).toBe(1)
        const drops = run.logs.slice(from.logs).filter((line) => line.startsWith(`[slack] ${REACTION_DROPPED}: `))
        if (notices) {
          accepted[name]!.push(eventTs)
          expect(drops).toEqual([])
        } else {
          expect(drops).toEqual([buildReactionDroppedLine({ key: h.key(name), name }, { reason: 'notices-off', chat_id: channel, message_ts: REACTED_TS })])
          expect(run.stub(name).callLog.length).toBe(from.calls)
        }
        expect(run.queued(name).map((i) => i.accepted.ts)).toEqual(accepted[name])
      }

      // On at the start, for both.
      await react('bravo', true)
      await react('alpha', true)

      // Off by writing false, then back on by removing the key again.
      for (const [next, value] of [[{ ...bravo!, reaction_notices: false }, false], [bravo!, true]] as const) {
        const cp = run.checkpoint()
        const timeline = run.lifecycle.timeline.length
        const calls = run.composition!.calls.length
        const applied = run.logsOf(RELOAD_APPLIED).length

        await previewConfig(run, [alpha!, next], { channel_mode: mode })
        expect(effective()).toEqual([['alpha', true], ['bravo', !value]])
        expect(run.since(cp).slackBuilds).toBe(0)
        expect(run.since(cp).slackCalls).toEqual([])

        // Previewed, not confirmed: bravo's next new reaction still follows the applied value, with no lifecycle work.
        await react('bravo', !value)
        await react('alpha', true)
        expect(run.since(cp).lifecycle).toEqual([])
        expect(h.pendingExists()).toBe(true)
        assertNoLeak(run.captured())

        const bravoSide = slackSideOf(run, 'bravo')
        const alphaUntouched = watchUntouched(run, 'alpha')
        const applyCp = run.checkpoint()
        h.confirm()
        await run.ticks.tick()

        expect(effective()).toEqual([['alpha', true], ['bravo', value]])
        expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key: bravoKey, via: 'apply', settings: ['reaction_notices'] }])
        expect(run.lifecycle.timeline.slice(timeline)).toEqual([
          { op: 'update-in-place', key: bravoKey, phase: 'start' },
          { op: 'update-in-place', key: bravoKey, phase: 'settled' },
        ])
        // Not a destination setting: no destinations.forget, nor any other composition call.
        expect(run.composition!.calls.slice(calls)).toEqual([])
        expect(run.since(applyCp).slackBuilds).toBe(0)
        expect(run.since(applyCp).slackCalls).toEqual([])
        expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(applied + 1)
        expect(slackSideOf(run, 'bravo')).toEqual(bravoSide)
        alphaUntouched()
        expect(run.session('bravo')).toBe(session)

        // Confirmed: bravo's next new reactions, added and removed, follow the new value; alpha's are still accepted.
        await react('bravo', value)
        await react('bravo', value, 'reaction_removed')
        await react('alpha', true)
      }

      expect(stubCallCount(run.composition!.agentDirector)).toBe(0)
      expect(run.session('bravo')).toBe(session)
      expect(session.connected).toBe(true)
      expect(run.bringUps.state(bravoKey)?.outcome).toBe('up')
      await expectNothingPendingAfter(run)
      expectNoPostNoLeak(run)
    },
  )
})
  test('three open items stay under a removed key; re-add restores their order and rename does not transfer them', async () => {
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const key = h.key('bravo')
    const authority = run.controller.sharedChannels()!, token = authority.lifetime(key, bravo!.channels![0]!.id)!
    expectCurrent(authority, token)
    for (const source of ['slack', 'interject', 'cron'] as const) {
      const input = source === 'slack'
        ? { source, text: 'slack', channel: bravo!.channels![0]!.id, via: 'receive_all', key: { chat_id: bravo!.channels![0]!.id, ts: '1700000000.000001' }, ts: '1700000000.000001' }
        : { source, text: source, sender: source }
      expect((await run.queue.accept(key, input)).status).toBe('accepted')
    }
    const durableBefore = readQueue(h.stateDir, key)
    const acceptedBefore = run.queued('bravo').map(i => structuredClone(i.accepted))
    const before = run.queued('bravo').map(i => ({ seq: i.accepted.seq, source: i.accepted.source, text: i.accepted.text, via: i.accepted.via }))
    const preview = await previewConfig(run, [alpha!])
    expect(preview.find(line => line.startsWith('DESTRUCTIVE:'))).toContain('3 open queued items kept, delivered only if a persona with the same key is added again')
    h.confirm(); await run.ticks.tick()
    expectSuperseded(authority, token)
    expect(run.queueEvents).toContainEqual({ type: 'retained', key, count: 3 })
    expect(existsSync(queuePath(h.stateDir, key))).toBe(true)
    expect(readQueue(h.stateDir, key)).toEqual(durableBefore)
    expect(run.queued('bravo').map(i => ({ seq: i.accepted.seq, source: i.accepted.source, text: i.accepted.text, via: i.accepted.via }))).toEqual(before)
    await applyConfig(run, [alpha!, withIndependentDestination(bravo!)])
    const replacement = authority.lifetime(key, bravo!.channels![0]!.id)!
    expect(replacement.incarnation).not.toBe(token.incarnation)
    expectCurrent(authority, replacement)
    expectSuperseded(authority, token)
    expect(run.queued('bravo').map(i => i.accepted.seq)).toEqual([1, 2, 3]); expect(run.queued('bravo').every(i => i.delivered === false)).toBe(true)
    const renamed = h.persona('bravo_two'); h.materialize(renamed); await applyConfig(run, [alpha!, renamed])
    expect(run.queued('bravo_two')).toEqual([]); expect(run.queue.openCount(key)).toBe(3); assertNoLeak(run.captured())
    expectSuperseded(authority, replacement)
    const cp = run.checkpoint(), timeline = run.lifecycle.timeline.length, calls = run.composition!.calls.length
    const alphaUntouched = watchUntouched(run, 'alpha'), alphaSession = run.session('alpha')!
    const alphaClient = run.connections.clientFor(h.key('alpha')), alphaSocket = run.stub('alpha').socket
    const adCalls = stubCallCount(run.composition!.agentDirector), adFrom = run.composition!.agentDirectorCalls.length
    const renamedKey = h.key('bravo_two'), renamedSocket = run.stub('bravo_two').socket
    const retainedBeforeBack = readQueue(h.stateDir, key)
    const sides = { alpha: slackSideOf(run, 'alpha'), renamed: slackSideOf(run, 'bravo_two'), bravo: slackSideOf(run, 'bravo') }
    await previewConfig(run, [alpha!, withIndependentDestination(bravo!)])
    expect(run.lifecycle.timeline.slice(timeline)).toEqual([])
    expect(run.composition!.calls.slice(calls)).toEqual([])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(adCalls)
    expect(run.since(cp).slackBuilds).toBe(0); expect(run.since(cp).slackCalls).toEqual([])
    expect({ alpha: slackSideOf(run, 'alpha'), renamed: slackSideOf(run, 'bravo_two'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo_two'))
    const gate = run.lifecycle.hold('bring-up', key)
    h.confirm(); const applying = run.ticks.tick()
    try {
      await gate.entered
      expect(run.lifecycle.timeline.slice(timeline)).toEqual([
        { op: 'teardown', key: renamedKey, phase: 'start' },
        { op: 'teardown', key: renamedKey, phase: 'settled' },
        { op: 'bring-up', key, phase: 'start' },
      ])
      expect(run.since(cp).lifecycle).toEqual([
        { op: 'teardown', key: renamedKey, via: 'apply' },
        { op: 'bring-up', key, via: 'apply' },
      ])
      expect(renamedSocket.disconnectCalls).toBe(sides.renamed.disconnects.at(-1)! + 1)
      expect(run.since(cp).slackBuilds).toBe(0)
    } finally { gate.release(); await applying }
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'teardown', key: renamedKey, via: 'apply' },
      { op: 'bring-up', key, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key, via: 'apply' },
    ])
    expect(run.lifecycle.timeline.slice(timeline)).toEqual([
      { op: 'teardown', key: renamedKey, phase: 'start' },
      { op: 'teardown', key: renamedKey, phase: 'settled' },
      { op: 'bring-up', key, phase: 'start' },
      { op: 'bring-up', key, phase: 'settled' },
    ])
    expect(run.composition!.agentDirectorCalls.slice(adFrom)).toEqual([{ verb: 'kill', id: personaInstanceId(renamedKey), result: 'ok' }])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(adCalls + 1)
    expect(run.composition!.calls.slice(calls).filter(([, key]) => key === h.key('alpha'))).toEqual([])
    expect(run.since(cp).slackBuilds).toBe(3)
    expect(run.since(cp).slackCalls.map(call => call.method)).toEqual(['auth.test', 'bots.info'])
    expect(run.stub('bravo').callLog.slice(sides.bravo.webCalls).map(call => call.method)).toEqual(['auth.test', 'bots.info'])
    expect(run.stub('bravo_two').callLog).toHaveLength(sides.renamed.webCalls)
    alphaUntouched()
    expect(run.session('alpha')).toBe(alphaSession); expect(alphaSession.connected).toBe(true)
    expect(run.connections.clientFor(h.key('alpha'))).toBe(alphaClient); expect(run.stub('alpha').socket).toBe(alphaSocket)
    expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo'))
    expect(run.isUp('bravo')).toBe(true); expect(run.isUp('bravo_two')).toBe(false)
    const current = authority.lifetime(key, bravo!.channels![0]!.id)!
    expect(current.incarnation).not.toBe(token.incarnation)
    expect(current.incarnation).not.toBe(replacement.incarnation)
    expectCurrent(authority, current)
    expectSuperseded(authority, token)
    expectSuperseded(authority, replacement)
    expect(run.queued('bravo').map(i => ({ seq: i.accepted.seq, source: i.accepted.source, text: i.accepted.text, via: i.accepted.via }))).toEqual(before)
    expect(run.queued('bravo').map(i => i.accepted)).toEqual(acceptedBefore)
    expect(readQueue(h.stateDir, key)).toEqual(retainedBeforeBack)
    expect(run.queued('alpha')).toEqual([]); expect(run.queued('bravo_two')).toEqual([])
    assertNoLeak(run.captured())
  })
  test('routing edits affect future arrivals while old accepted via and text remain fixed under their original key', async () => {
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const channel = alpha!.channels![0]!.id
    await run.deliver('alpha', makeChannelMessage({ channel, text: 'accepted before edit', ts: '1700000001.000001' }))
    const accepted = structuredClone(run.queued('alpha')[0]!.accepted)
    const changed = { ...alpha!, channels: [{ id: channel, delivery: 'mentions' as const }], dm: { enabled: false } }
    await applyConfig(run, [changed, bravo!])
    await run.deliver('alpha', makeChannelMessage({ channel, text: 'new plain input', ts: '1700000001.000002' }))
    expect(run.queued('alpha').map(i => i.accepted)).toEqual([accepted]); expect(run.queued('bravo')).toEqual([]); assertNoLeak(run.captured())
  })
})

test.each(['credentials_file', 'working_directory'] as const)('a destructive %s edit retains fixed open work under the same key', async field => {
  await useConfigDirs()
  const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH, sessions: true })
  const key = h.key('alpha')
  const authority = run.controller.sharedChannels()!, token = authority.lifetime(key, alpha!.channels![0]!.id)!
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  const completion = (async () => { await blocked; return holdsLifetime(authority, token) })()
  expect((await run.queue.accept(key, { source: 'interject', sender: 'ops', text: 'pending' })).status).toBe('accepted')
  await run.queue.append(key, { v: 1, kind: 'fixed', seq: 1, parts: ['immutable fixed input'] })
  const oldLabel = h.credentialsLabel('alpha')
  const nextPath = join(h.root, field === 'credentials_file' ? 'rotated-credentials.json' : 'new-working-directory')
  const changed = { ...alpha!, [field]: nextPath }; h.materialize(changed)
  const cp = run.checkpoint(), timeline = run.lifecycle.timeline.length, calls = run.composition!.calls.length
  const adCalls = stubCallCount(run.composition!.agentDirector), adFrom = run.composition!.agentDirectorCalls.length
  const instanceFrom = run.composition!.instanceCallsOf('alpha').length
  const activityFrom = run.socketActivity('alpha').length
  const newLabel = h.credentialsLabel('alpha')
  const siblingUntouched = watchUntouched(run, 'bravo'), siblingSession = run.session('bravo')!
  const siblingClient = run.connections.clientFor(h.key('bravo')), siblingSocket = run.stub('bravo').socket
  const sides = { alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }
  try {
    await previewConfig(run, [changed, bravo!])
    expect(run.lifecycle.timeline.slice(timeline)).toEqual([])
    expect(run.composition!.calls.slice(calls)).toEqual([])
    expect(stubCallCount(run.composition!.agentDirector)).toBe(adCalls)
    expect(run.since(cp).slackBuilds).toBe(0); expect(run.since(cp).slackCalls).toEqual([])
    expect({ alpha: slackSideOf(run, 'alpha'), bravo: slackSideOf(run, 'bravo') }).toEqual(sides)
    h.confirm(); await run.ticks.tick()
  } finally { release() }
  expect(run.since(cp).lifecycle).toEqual([
    { op: 'teardown', key, via: 'apply' },
    { op: 'bring-up', key, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
    { op: 'launch', key, via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED },
  ])
  expect(run.lifecycle.timeline.slice(timeline)).toEqual([
    { op: 'teardown', key, phase: 'start' }, { op: 'teardown', key, phase: 'settled' },
    { op: 'bring-up', key, phase: 'start' }, { op: 'bring-up', key, phase: 'settled' },
  ])
  expect(instanceCallsSince(run, 'alpha', instanceFrom)).toEqual(['kill ok', 'reuse-spawn ok'])
  expect(lastSpawnOf(run, 'alpha')).toMatchObject({ id: personaInstanceId(key), cwd: changed.working_directory, reuse: true })
  expect(adCallsSince(run, adFrom).filter(call => call.id !== personaInstanceId(key))).toEqual([])
  expect(run.composition!.calls.slice(calls).filter(([, key]) => key === h.key('bravo'))).toEqual([])
  expect(run.socketActivity('alpha').slice(activityFrom)).toEqual([
    `discarded ${oldLabel}`, `disconnected ${oldLabel}`, `built ${newLabel}`, `started ${newLabel}`, `connected ${newLabel}`,
  ])
  siblingUntouched()
  expect(run.session('bravo')).toBe(siblingSession); expect(siblingSession.connected).toBe(true)
  expect(run.connections.clientFor(h.key('bravo'))).toBe(siblingClient); expect(run.stub('bravo').socket).toBe(siblingSocket)
  expect(run.appliedKeys()).toEqual(keysOf('alpha', 'bravo')); expect(run.isUp('alpha')).toBe(true)
  expect(await completion).toBe(false)
  expectSuperseded(authority, token)
  expect(authority.lifetime(key, alpha!.channels![0]!.id)!.incarnation).not.toBe(token.incarnation)
  expect(run.queued('alpha')).toHaveLength(1); expect(run.queued('alpha')[0]!.fixed!.parts).toEqual(['immutable fixed input']); expect(run.queue.openCount(key)).toBe(1)
  expect(readQueue(h.stateDir, key).filter(r => r.kind === 'accepted' && !('compact' in r))).toHaveLength(1)
  expect(run.queued('bravo')).toEqual([]); assertNoLeak(run.captured())
})

// ---------------------------------------------------------------------------
// bravo's preparation in flight across a confirmed change of bravo
// ---------------------------------------------------------------------------

/** The real launch with the run's delivery engines, and an MCP session for every persona. */
const REAL_DELIVERY: RunningOptions = { ...REAL_LAUNCH, delivery: true, sessions: true }

describe('same-identity Agent Delivery service confirmation (real lifecycle and launch)', () => {
  beforeEach(useConfigDirs)

  const withoutDelivery = (p: PersonaInput): PersonaInput => {
    const copy = { ...p }
    delete (copy as Partial<PersonaInput>).agent_delivery
    return copy
  }

  test('refusal keeps the running row, accepted work, Thread Memory, choices and input hold; combined credentials/restoration runs fresh checks once with no reconnect or second bring-up', async () => {
    const opens: string[] = []
    const { run, personas: [alpha, bravo] } = await running(['alpha', ['bravo', {
      channels: [{ id: ownChannel('bravo'), delivery: 'thread_hybrid' }], permission_prompts: 'dm', dm: { enabled: true, contact: CONTACT },
    }]], { ...REAL_LAUNCH, sessions: true, threadMemory: {}, bringUpFs: {
      openFile(path) { opens.push(path); return nodeFs.openSync(path, nodeFs.constants.O_RDONLY | nodeFs.constants.O_NONBLOCK) },
    } })
    const key = h.key('bravo'), authority = run.controller.sharedChannels()!
    const checkBinding = keepHandoff(run, key)
    await run.joinThread('bravo', ownChannel('bravo'), THREAD_ROOTS.primary)
    expect(await run.accept('bravo', injectedInput({ text: 'retained accepted work' }))).toMatchObject({ status: 'accepted', seq: 1 })
    await run.notice('bravo', 'cache the current destination')
    const session = run.session('bravo')!, peerSession = run.session('alpha')!
    const row = h.rowOf('bravo'), incarnation = authority.incarnation(key)
    const assignments = authority.snapshot().personas[key]!.assignments
    const memory = readFileSync(threadPath(h.stateDir, key))
    const queue = readFileSync(queuePath(h.stateDir, key))
    const startupPath = join(resolveServerStateDir(), 'startup-errors.log')
    const startupBytes = () => existsSync(startupPath) ? readFileSync(startupPath) : undefined
    const startupBefore = startupBytes()
    const input = createAdInputHoldStore({ stateDir: h.stateDir, now: run.clock.now, io: createAdInputHoldIo() })
    input.load(key)
    const own = cannedGetResult({ instance_id: personaInstanceId(key) })
    expect(input.markUncertain(key, { instanceId: personaInstanceId(key), rowStartedAt: own.started_at,
      sessionId: own.session_id!, launchStartedAt: null }, 'submission_unconfirmed').ok).toBe(true)
    const holdBytes = readFileSync(input.path(key))
    setSubmissionInputServices({ holds: input, log: line => run.logs.push(line), notify: () => {} })
    const closeTransport = session.transport.close.bind(session.transport)
    let closed = 0
    const close = spyOn(session.transport, 'close').mockImplementation(async () => {
      // The registered entry is gone before close can initiate disconnect recovery.
      expect(run.session('bravo')).toBeUndefined()
      expect(session.connected).toBe(false)
      expect(run.session('alpha')).toBe(peerSession)
      closed++
      await closeTransport()
    })
    try {
      const untouched = watchUntouched(run, 'alpha')
      const cp = run.checkpoint(), ad = run.composition!.agentDirectorCalls.length, calls = run.composition!.calls.length
      await applyConfig(run, [alpha!, withoutDelivery(bravo!)])
      const refused = run.serverConfig()!.personas.find(p => p.key === key)!
      expect(refused.agentStatus).toBe('refused')
      if (refused.agentStatus !== 'refused') throw new Error('expected refused declaration')
      checkBinding()
      expect(run.logs).toContain(personaAgentRefusedLogLine(refused.refusal.message))
      expect(run.bringUps.state(key)).toMatchObject({ outcome: 'broken', causes: { agent: { class: PERSONA_AGENT_REFUSED } } })
      expect(run.session('bravo')).toBeUndefined()
      expect(session.connected).toBe(false)
      expect(closed).toBe(1)
      expect(run.connections.manager.status(key)).toBeUndefined()
      expect(run.stub('bravo').socket.disconnectCalls).toBe(1)
      expect(adCallsSince(run, ad)).toEqual([])
      expect(run.composition!.calls.slice(calls)).toEqual([
        ['suspendService', key], ['bringUps.bringUp', key],
      ])
      expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key, via: 'apply', settings: ['agent_delivery'] }])
      expect(h.rowOf('bravo')).toEqual(row)
      expect(readFileSync(queuePath(h.stateDir, key))).toEqual(queue)
      expect(readFileSync(threadPath(h.stateDir, key))).toEqual(memory)
      expect(readFileSync(input.path(key))).toEqual(holdBytes)
      expect(authority.incarnation(key)).toBe(incarnation)
      expect(authority.snapshot().personas[key]!.assignments).toEqual(assignments)
      expect(run.retiredKeys.snapshot().entries.size).toBe(0)
      expect(run.composition!.killFailureEntries).toEqual([])
      expect(startupBytes()).toEqual(startupBefore)
      untouched()

      // Detection sees both edits together. The apply's fresh controller read
      // must use this file once, with no credentials-reconnect or recovery pass.
      h.rotateCredentials(bravo!)
      const rotated = run.credentialsStub('bravo'), reads = opens.length
      const from = run.checkpoint(), instance = run.composition!.instanceCallsOf('bravo').length
      const dependencies = run.composition!.calls.length
      const reconnectKeys = run.composition!.agentDirector.sendKeysCalls.length
      await applyConfig(run, [alpha!, bravo!])
      expect(opens.slice(reads)).toEqual([bravo!.credentials_file])
      expect(run.currentStub('bravo')).toBe(rotated)
      expect(rotated.calls.authTest).toHaveLength(1)
      expect(run.since(from).lifecycle).toEqual([
        { op: 'update-in-place', key, via: 'apply', settings: ['agent_delivery'] },
        { op: 'launch', key, via: 'apply', action: SPAWN_ACTION_RETRYING },
      ])
      expect(run.composition!.calls.slice(dependencies)).toEqual([
        ['destinations.forget', key], ['storageCheck', key], ['bringUps.bringUp', key], ['launch', key],
      ])
      // A collision starts/resumes no session (the PRD's Launch definition).
      // Preserve the ordinary start ladder's exact attempted-call budget.
      expect(instanceCallsSince(run, 'bravo', instance)).toEqual(['spawn ErrInstanceIdCollision'])
      // The uncertain input hold forbids reconnect keys on this live launch.
      expect(run.composition!.agentDirector.sendKeysCalls.slice(reconnectKeys)).toEqual([])
      expect(run.session('bravo')).toBeUndefined()
      expect(h.rowOf('bravo')).toEqual(row)
      expect(authority.incarnation(key)).toBe(incarnation)
      expect(authority.snapshot().personas[key]!.assignments).toEqual(assignments)
      expect(readFileSync(threadPath(h.stateDir, key))).toEqual(memory)
      expect(run.threadMemory!.view(key, ownChannel('bravo'), THREAD_ROOTS.primary)).toBe('joined')
      expect(run.queue.items(key).map(i => [i.accepted.seq, i.accepted.text])).toEqual([[1, 'retained accepted work']])
      expect(readFileSync(input.path(key))).toEqual(holdBytes)
      expect(run.session('alpha')).toBe(peerSession)
      expect(peerSession.connected).toBe(true)
      untouched()
      const peerRead = await run.callTool('alpha', 'fetch_messages', { channel: ownChannel('alpha') }, peerSession)
      expect(peerRead.isError).toBe(false)
      // Only the DM destination cache was forgotten: the new credentials
      // must open that destination rather than reusing the former lookup.
      await run.notice('bravo', 'after restoration')
      expect(rotated.calls.conversationsOpen).toHaveLength(1)
      checkBinding()
      expect(run.retiredKeys.snapshot().entries.size).toBe(0)
      await expectNothingPendingAfter(run)
      assertNoLeak(run.captured({ hold: writtenFile(input.path(key)) }))
    } finally { close.mockRestore(); setSubmissionInputServices(undefined) }
  })

  test('a refused startup restores an ended matching row through the ordinary Conversation resume ladder', async () => {
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], REAL_LAUNCH, personas => {
      h.seedRow(personas[1]!, { state: 'ended' })
      delete (personas[1] as Partial<PersonaInput>).agent_delivery
    })
    const from = run.composition!.instanceCallsOf('bravo').length
    await applyConfig(run, [alpha!, { ...requireClaudePersona(bravo!), agent_delivery: 'typed' }])
    expect(instanceCallsSince(run, 'bravo', from)).toEqual(['spawn ErrInstanceIdCollision', 'resume ok'])
    expect(run.composition!.agentDirector.resumeCalls).toEqual([{ instance_id: personaInstanceId(h.key('bravo')), delivery: 'typed' }])
    expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting', cwd: bravo!.working_directory })
    expect(run.retiredKeys.snapshot().entries.size).toBe(0)
    expectNoPostNoLeak(run)
  })

  test.each(['CONFLICT', 'invalid-flags'] as const)('%s holds survive refusal and restoration without a new AD call', async hold => {
    const spawnQueue: SpawnQueue = []
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], { ...REAL_LAUNCH, agentDirector: { spawnQueue } })
    h.seedRow(bravo!, { state: 'ended', cwd: join(h.root, 'old-cwd') })
    spawnQueue.push(cannedErr(hold === 'CONFLICT' ? REUSE_LEFTOVER.build() : errInvalidFlags('spawn')))
    await run.relaunch('bravo')
    await turns()
    const key = h.key('bravo')
    const isHeld = () => hold === 'CONFLICT' ? run.latch.isLatched(key) : run.invalidFlagsHold.isHeld(key)
    expect(isHeld()).toBe(true)
    const before = { latch: run.latch.record(key), version: run.invalidFlagsHold.beganUnder(key), ad: run.composition!.agentDirectorCalls.length }
    await applyConfig(run, [alpha!, withoutDelivery(bravo!)])
    await applyConfig(run, [alpha!, bravo!])
    expect(isHeld()).toBe(true)
    expect(run.latch.record(key)).toEqual(before.latch)
    expect(run.invalidFlagsHold.beganUnder(key)).toBe(before.version)
    expect(adCallsSince(run, before.ad)).toEqual([])
    expect(run.retiredKeys.snapshot().entries.size).toBe(0)
    assertNoLeak(run.captured())
  })

  test('refusal-reason-only confirmation and the following no-op perform no service operation', async () => {
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], REAL_LAUNCH, personas => {
      delete (personas[1] as Partial<PersonaInput>).agent_delivery
    })
    const cp = run.checkpoint(), ad = run.composition!.agentDirectorCalls.length, calls = run.composition!.calls.length
    // Malformed editable data deliberately crosses the production parser.
    const invalid = { ...requireClaudePersona(bravo!), agent_delivery: 'unsupported' } as unknown as PersonaInput
    await applyConfig(run, [alpha!, invalid])
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.composition!.calls.slice(calls)).toEqual([])
    expect(adCallsSince(run, ad)).toEqual([])
    expect(run.since(cp).slackBuilds).toBe(0)
    await expectNothingPendingAfter(run)
    expectNoPostNoLeak(run)
  })

  test('two pre-start accepted-only records and refused-run interject/cron work replay FIFO on confirmation alone, through real preparation and receipt-backed delivery', async () => {
    const texts = ['older disk one', 'older disk two', 'refused interject', 'refused cron']
    const callbacks: Array<{ keys: readonly string[]; full: string[]; timeline: LifecycleTimelineEntry[]; applied: number }> = []
    let original: Buffer<ArrayBuffer>
    const { run, personas: [alpha, bravo, charlie] } = await running(['alpha', 'bravo', 'charlie'], {
      ...REAL_DELIVERY, sessions: false,
      onApplySettled: (config, keys) => {
        // REAL_LAUNCH registers only at the accepted reconnect Enter, before
        // the ladder can report success and this settled callback can run.
        expect(launchesOf(run, 'bravo')).toEqual([
          { op: 'launch', key: h.key('bravo'), via: 'apply', action: 'reconnected' },
        ])
        expect(run.composition!.agentDirector.sendKeysCalls).toEqual([
          { instance_id: personaInstanceId(h.key('bravo')), text: `/mcp reconnect ${MCP_SERVER_NAME}`, no_enter: true },
          { instance_id: personaInstanceId(h.key('bravo')), key: 'Enter' },
        ])
        expect(run.composition!.agentDirectorCalls.filter(c => c.verb === 'sendKeys')).toEqual([
          { verb: 'sendKeys', id: personaInstanceId(h.key('bravo')), result: 'ok' },
          { verb: 'sendKeys', id: personaInstanceId(h.key('bravo')), result: 'ok' },
        ])
        expect(run.isUp('bravo')).toBe(true)
        callbacks.push({ keys: [...keys], full: config.personas.map(p => p.key), timeline: [...run.lifecycle.timeline], applied: run.logsOf(RELOAD_APPLIED).length })
      },
    }, personas => {
      for (const p of personas.slice(1)) delete (p as Partial<PersonaInput>).agent_delivery
      seedQueue(h.stateDir, texts.slice(0, 2).map((text, i) => acceptedRecord(i + 1,
        injectedInput({ text, sender: 'ops', ts: `1700000000.00000${i + 1}` }), i + 1)), h.key('bravo'))
      original = readFileSync(queuePath(h.stateDir, h.key('bravo')))
      h.seedRow(personas[1]!, { state: 'waiting' })
    })
    const key = h.key('bravo'), delivery = run.delivery!
    await run.queueReady
    expect(run.queue.items(key)).toEqual([])
    expect(readFileSync(queuePath(h.stateDir, key))).toEqual(original!)
    expect(delivery.texts('bravo')).toEqual([])
    expect(run.slack.buildsOf(key)).toEqual([])
    expect(await run.accept('bravo', injectedInput({ sender: 'ops', text: texts[2]! }))).toMatchObject({ status: 'accepted', seq: 3 })
    expect(await run.accept('bravo', injectedInput({ source: 'cron', sender: 'cron', text: texts[3]! }))).toMatchObject({ status: 'accepted', seq: 4 })
    await run.clock.advance(1)
    expect(readQueue(h.stateDir, key).map(r => [r.kind, r.seq])).toEqual([1, 2, 3, 4].map(seq => ['accepted', seq]))
    expect(readFileSync(queuePath(h.stateDir, key)).subarray(0, original!.length)).toEqual(original!)
    expect(delivery.wakes).toEqual([])
    const before = run.composition!.instanceCallsOf('bravo').length
    const row = h.rowOf('bravo'), incarnation = run.controller.sharedChannels()!.incarnation(key)
    await applyConfig(run, [alpha!, { ...requireClaudePersona(bravo!), agent_delivery: 'typed' }, charlie!])
    expect(callbacks).toEqual([{
      keys: [h.key('alpha'), key], full: [h.key('alpha'), key, h.key('charlie')],
      timeline: [{ op: 'update-in-place', key, phase: 'start' }, { op: 'update-in-place', key, phase: 'settled' }], applied: 0,
    }])
    expect(instanceCallsSince(run, 'bravo', before)).toEqual(['spawn ErrInstanceIdCollision'])
    expect(h.rowOf('bravo')).toEqual(row)
    expect(run.controller.sharedChannels()!.incarnation(key)).toBe(incarnation)
    // Only drive virtual time now: no new event, intake, registration, reload
    // tick, manual prepare/reclaim, or process restart after the apply completes.
    await delivery.untilClockOnly(() => itemsDelivered(run, 'bravo').length === 4, DRIVE_LIMIT_MS)
    expect(itemsDelivered(run, 'bravo')).toEqual([1, 2, 3, 4])
    const expected = run.queue.items(key).flatMap(item => buildTagParts({
      user: item.accepted.sender, text: item.accepted.text, ts: item.accepted.ts,
    }))
    const deliveredByBot = () => Object.fromEntries(['alpha', 'bravo', 'charlie'].map(name => [name, delivery.texts(name)]))
    expect(deliveredByBot()).toEqual({ alpha: [], bravo: expected, charlie: [] })
    expect(expected).toHaveLength(4)
    for (const [i, text] of texts.entries()) expect(expected[i]).toContain(text)
    expect(readQueue(h.stateDir, key).filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2, 3, 4])
    expect(run.queue.openCount(key)).toBe(0)
    await run.clock.advance(1_000)
    expect(deliveredByBot()).toEqual({ alpha: [], bravo: expected, charlie: [] })
    expect(delivery.errors).toEqual([])
    expect(run.slack.buildsOf(h.key('charlie'))).toEqual([])
    expectNoPostNoLeak(run)
  })

  test.each(['refusal', 'removal', 'shutdown'] as const)(
    'restoration reclaim is detached; a lookup completing after later %s cannot fix, report, wake or rearm', async ending => {
      const lookup = makeDeferredWebApiCall()
      const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], {
        ...REAL_DELIVERY, sessions: false, lookupTimeoutMs: HELD_LOOKUP_BOUND_MS,
      }, personas => {
        delete (personas[1] as Partial<PersonaInput>).agent_delivery
        seedQueue(h.stateDir, [acceptedRecord(1, slackInput({ channel: ownChannel('bravo'), text: 'held restored replay' }), 1)], h.key('bravo'))
        h.seedRow(personas[1]!, { state: 'waiting' })
      })
      scriptLookup(run, 'slack', lookup.outcome)
      let stopping: Promise<void> = Promise.resolve()
      try {
        await applyConfig(run, [alpha!, { ...requireClaudePersona(bravo!), agent_delivery: 'typed' }])
        // The pending-to-apply gesture finishes while recovery still awaits Slack.
        await run.clock.flush()
        await until(() => run.stub('bravo').calls.conversationsInfo.length === 1)
        expect(lookup.settled).toBe(false)
        expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)
        expect(run.delivery!.owns('bravo', 1)).toBe(true)
        // Recovery compacts the replay and retains its allocation watermark.
        const journal = readQueue(h.stateDir, h.key('bravo'))
        expect(journal.filter(r => r.kind === 'accepted' && !('compact' in r))).toHaveLength(1)
        expect(journal.every(r => r.kind === 'accepted')).toBe(true)
        expect(journal).toContainEqual(expect.objectContaining({ kind: 'accepted', compact: 'allocation', seq: 1 }))
        const bytes = readFileSync(queuePath(h.stateDir, h.key('bravo')))
        if (ending === 'refusal') await applyConfig(run, [alpha!, bravo!])
        if (ending === 'removal') await applyConfig(run, [alpha!])
        if (ending === 'shutdown') { stopping = run.stop(); await turns() }
        const after = { logs: run.logs.length, wakes: run.delivery!.wakes.length, calls: run.composition!.agentDirectorCalls.length }
        lookup.settle(conversationNamed('obsolete restored lookup'))
        await run.clock.flush()
        await stopping
        await turns()
        expect(readFileSync(queuePath(h.stateDir, h.key('bravo')))).toEqual(bytes)
        expect(run.delivery!.texts('bravo')).toEqual([])
        expect(run.delivery!.wakes.slice(after.wakes)).toEqual([])
        expect(run.logs.slice(after.logs)).toEqual([])
        expect(adCallsSince(run, after.calls)).toEqual([])
        expect(run.clock.pending().filter(t => (RETYPE_BACKOFF_MS as readonly number[]).includes(t.delayMs))).toEqual([])
        assertNoLeak(run.captured())
      } finally {
        if (!lookup.settled) lookup.settle()
        await stopping
      }
    },
  )

  test('shutdown during restored Socket Mode connection discards its late completion without launch or post-apply reclaim', async () => {
    const connect = makeDeferredConnect()
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], {
      ...REAL_DELIVERY, sessions: false, slack: { bravo: { connect: [connect.outcome] } },
    }, personas => { delete (personas[1] as Partial<PersonaInput>).agent_delivery })
    const before = run.composition!.agentDirectorCalls.length
    let applying: Promise<void> = Promise.resolve()
    try {
      applying = (await confirmConfig(run, [alpha!, { ...requireClaudePersona(bravo!), agent_delivery: 'typed' }])).applying
      await until(() => run.stub('bravo').sockets.some(socket => socket.startCalls === 1))
      await run.stop()
      const after = { logs: run.logs.length, wakes: run.delivery!.wakes.length }
      connect.settle()
      await applying
      await turns()
      expect(run.connections.manager.status(h.key('bravo'))).toBeUndefined()
      expect(run.session('bravo')).toBeUndefined()
      expect(adCallsSince(run, before)).toEqual([])
      expect(run.settledConfigs).toEqual([])
      expect(run.delivery!.wakes.slice(after.wakes)).toEqual([])
      expect(run.logs.slice(after.logs).filter(line => /up at apply|MCP session dropped|persona-start/.test(line))).toEqual([])
      expect(run.clock.pendingCount()).toBe(0)
      assertNoLeak(run.captured())
    } finally {
      if (!connect.settled) connect.settle()
      await applying
    }
  })
})

/** The most virtual time one wait for receipt-backed delivery may drive `run.clock` (`run.delivery.until`). */
const DRIVE_LIMIT_MS = 60_000
/**
 * The lookup bound of a case that holds a lookup while it drives delivery
 * for other work: past every drive of the case together, so the held lookup
 * answers only when the case answers it, never by the production bound.
 */
const HELD_LOOKUP_BOUND_MS = 10 * DRIVE_LIMIT_MS

/** Where bravo's head item comes from: post-ack Slack intake (a message or a reaction) or injected intake (`/interject`). */
type HeadSource = 'slack' | 'reaction' | 'interject'

/** bravo's Slack sender, its head message's ts, and the ts of the message of bravo's own that a reaction reacts to. */
const HEAD_SENDER = 'U0RLDSENDER1'
/** The sender of an item bravo's new connection stores while the apply runs. */
const FRESH_SENDER = 'U0RLDSENDER2'
const HEAD_TS = '1700000500.000100'
const REACTED_TS = '1700000500.000050'
const HEAD_TEXT = 'the head item'
const NEXT_TEXT = 'the item after the head'

/** Slack's answer to a conversation lookup in bravo's channel, named so one life's facts tell from the other's. */
function conversationNamed(name: string): SettledWebApiOutcome {
  return { kind: 'ok', result: { channel: { id: ownChannel('bravo'), name, is_channel: true } } }
}

/** Script bravo's next conversation lookup to answer `lookup`; for a reaction, its reacted-message lookup first finds the message. */
function scriptLookup(run: ReloadRun, source: 'slack' | 'reaction', lookup: WebApiOutcome): void {
  const stub = run.stub('bravo')
  if (source === 'reaction') {
    stub.script.replies.push({ kind: 'ok', result: { messages: [{ ts: REACTED_TS, user: stub.identity.botUserId, text: 'the reacted message' }] } })
  }
  stub.script.info.push(lookup)
}

/** `user`'s message in bravo's own channel, or `user`'s reaction there to bravo's message, as `ts`. */
function slackEventOf(run: ReloadRun, source: 'slack' | 'reaction', user: string, ts: string): SlackEvent {
  const channel = ownChannel('bravo')
  return source === 'slack'
    ? makeChannelMessage({ channel, user, text: HEAD_TEXT, ts })
    : makeReaction('reaction_added', { user, reaction: 'white_check_mark', item_user: run.stub('bravo').identity.botUserId, event_ts: ts }, { channel, ts: REACTED_TS })
}

/**
 * bravo's head item from Slack, stored and acked by its current life, whose
 * preparation then waits on `lookup` (its conversation lookup). Resolves once
 * that lookup was asked; `delivered` settles once it is answered.
 */
async function heldSlackHead(run: ReloadRun, source: 'slack' | 'reaction', lookup: DeferredWebApiCall): Promise<{ delivered: Promise<void> }> {
  scriptLookup(run, source, lookup.outcome)
  const asked = run.stub('bravo').calls.conversationsInfo.length
  const delivered = run.deliver('bravo', slackEventOf(run, source, HEAD_SENDER, HEAD_TS))
  // Acceptance must finish its real journal I/O before post-ack preparation
  // asks Slack. Event-loop turns alone can outrun the fsync callback.
  await run.clock.flush()
  await until(() => run.stub('bravo').calls.conversationsInfo.length === asked + 1)
  return { delivered }
}

/** The kinds of the persona's durable records of item `seq`, in journal order. */
function journalOf(name: string, seq: number): string[] {
  return readQueue(h.stateDir, h.key(name)).filter((r) => r.seq === seq).map((r) => r.kind)
}

/** The parts of every fixed record the journal holds for the persona's item `seq` (a second one would show). */
function fixedParts(name: string, seq: number): string[][] {
  return readQueue(h.stateDir, h.key(name)).flatMap((r) => (r.kind === 'fixed' && r.seq === seq ? [r.parts] : []))
}

/** The seqs the persona's engine reported delivered, in order. */
function itemsDelivered(run: ReloadRun, name: string): number[] {
  return run.delivery!.events.flatMap((e) => (e.type === 'item-delivered' && e.key === h.key(name) ? [e.seq] : []))
}

/** `confirmConfig`, with the pending file leak-checked while it exists (`previewConfig`) before the confirmation. */
async function confirmPreviewed(run: ReloadRun, personas: PersonaInput[]): Promise<{ applying: Promise<void> }> {
  await previewConfig(run, personas)
  h.confirm()
  return { applying: run.ticks.tick() }
}

describe("a confirmed change of bravo while its preparation is in flight: the ended life adds nothing, and once the apply's steps settle the next life reclaims bravo's claimed work (real launch, delivery)", () => {
  beforeEach(useConfigDirs)

  // CR-1: each row fails at ffd0b92b, whose post-apply recovery ran at step 1, before the teardown ended the life that held the head.
  test.each<{ source: HeadSource; label: string }>([
    { source: 'slack', label: 'an ordinary Slack message whose name lookup is held' },
    { source: 'reaction', label: 'a Reaction Item whose conversation lookup is held' },
    { source: 'interject', label: 'an /interject accepted while the teardown is held, its zero-delay preparation not yet run' },
  ])("$label across a destructive modify: the ended life appends, logs, wakes and retries nothing; the next life fixes it from its own facts with no manual recovery, and with bravo up it and the item after it are delivered once each, in order, on transcript receipts, while alpha is untouched and delivers meanwhile", async ({ source }) => {
    const settledAt: Array<{ timeline: LifecycleTimelineEntry[]; applied: number }> = []
    const { run, personas } = await running(['alpha', 'bravo'], {
      ...REAL_DELIVERY,
      lookupTimeoutMs: HELD_LOOKUP_BOUND_MS,
      onApplySettled: () => void settledAt.push({ timeline: [...run.lifecycle.timeline], applied: run.logsOf(RELOAD_APPLIED).length }),
    })
    const [alpha, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const delivery = run.delivery!
    // The old life's lookup and the next life's, each held until the case answers it.
    const lookups = source === 'interject' ? [] : [makeDeferredWebApiCall(), makeDeferredWebApiCall()]
    const [oldLookup, newLookup] = lookups
    // bravo's teardown and bring-up, held in turn; released, with the apply joined, even when an assertion fails.
    const teardown = run.lifecycle.hold('teardown', bravoKey)
    const bringUp = run.lifecycle.hold('bring-up', bravoKey)
    let applying: Promise<void> = Promise.resolve()
    let head: { delivered: Promise<void> } = { delivered: Promise.resolve() }
    try {
      if (source !== 'interject') {
        head = await heldSlackHead(run, source, oldLookup!)
        expect(delivery.owns('bravo', 1)).toBe(true)
      }
      const moved = movedDirectory(bravo!)
      const label = h.credentialsLabel('bravo')
      const alphaUntouched = watchUntouched(run, 'alpha')
      const bravoInstanceCalls = run.composition!.instanceCallsOf('bravo').length
      const activityFrom = run.socketActivity('bravo').length
      const cp = run.checkpoint()

      applying = (await confirmPreviewed(run, [alpha!, moved])).applying
      await teardown.entered
      // Step 1 published the change before any lifecycle step, and nothing is told the apply settled yet.
      expect(run.serverConfig()!.personas.find((p) => p.key === bravoKey)!.working_directory).toBe(moved.working_directory)
      expect(run.settledConfigs).toEqual([])
      if (source === 'interject') {
        expect(await run.accept('bravo', injectedInput({ sender: 'ops', text: HEAD_TEXT }))).toMatchObject({ status: 'accepted', seq: 1 })
        expect(run.clock.pending().map((t) => t.delayMs)).toContain(0)
      }
      teardown.release()
      await bringUp.entered

      // The teardown ended the life that held the head: answering its lookup (or passing the accept's
      // boundary, with no life for bravo) appends, logs, wakes and retries nothing.
      const ended = { logs: run.logs.length, wakes: delivery.wakes.length }
      if (oldLookup !== undefined) {
        oldLookup.settle(conversationNamed('old-life-name'))
        await head.delivered
      } else {
        await run.clock.advance(1)
      }
      expect(journalOf('bravo', 1)).toEqual(['accepted'])
      expect(delivery.owns('bravo', 1)).toBe(false)
      expect(run.logs.slice(ended.logs)).toEqual([])
      expect(delivery.wakes.slice(ended.wakes)).toEqual([])
      expect(run.clock.pending().filter((t) => (RETYPE_BACKOFF_MS as readonly number[]).includes(t.delayMs))).toEqual([])

      // The item after the head is accepted before bravo is back, and its own boundary has not passed.
      expect(await run.accept('bravo', injectedInput({ sender: 'ops', text: NEXT_TEXT }))).toMatchObject({ status: 'accepted', seq: 2 })
      if (newLookup !== undefined) scriptLookup(run, source as 'slack' | 'reaction', newLookup.outcome)
      bringUp.release()
      await applying
      expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(1)

      // With no manual recovery, bravo's next life has claimed the head: its own lookup is asked
      // and held (the apply finished regardless), or, with no lookup to make, the head is fixed.
      if (newLookup !== undefined) {
        expect(run.stub('bravo').calls.conversationsInfo).toHaveLength(2)
        expect(delivery.owns('bravo', 1)).toBe(true)
        expect(journalOf('bravo', 1)).toEqual(['accepted'])
      } else {
        await run.clock.flush()
        await until(() => fixedParts('bravo', 1).length === 1)
      }
      // The next tick does nothing meanwhile.
      const tick = run.checkpoint()
      await run.ticks.tick()
      expect(run.since(tick)).toEqual(NO_RUN_ACTIVITY)
      // The reclaim took only claimed work: not the item whose boundary has not passed.
      expect(delivery.owns('bravo', 2)).toBe(false)
      expect(journalOf('bravo', 2)).toEqual(['accepted'])

      // bravo's new life connects its MCP session. alpha's own work is delivered meanwhile; its
      // clock passes the next item's boundary, so that item is fixed, but nothing passes the head.
      run.registerSession('bravo')
      expect(await run.accept('alpha', injectedInput({ sender: 'ops', text: 'alpha work' }))).toMatchObject({ status: 'accepted', seq: 1 })
      await delivery.until(() => itemsDelivered(run, 'alpha').length === 1, DRIVE_LIMIT_MS)
      expect(fixedParts('alpha', 1)).toEqual([delivery.texts('alpha')])
      expect(fixedParts('bravo', 2)).toHaveLength(1)
      if (newLookup !== undefined) {
        // Still held: alpha's drive left bravo's lookup unanswered and its head unfixed.
        expect(newLookup.settled).toBe(false)
        expect(delivery.owns('bravo', 1)).toBe(true)
        expect(journalOf('bravo', 1)).toEqual(['accepted'])
        expect(delivery.texts('bravo')).toEqual([])
        newLookup.settle(conversationNamed('new-life-name'))
      }
      await delivery.until(() => run.queue.openCount(bravoKey) === 0, DRIVE_LIMIT_MS)

      // One fixed record each: the head's from the next life's own facts, never the ended life's.
      const [headParts, nextParts] = [fixedParts('bravo', 1), fixedParts('bravo', 2)]
      expect([headParts.length, nextParts.length]).toEqual([1, 1])
      if (source === 'interject') expect(headParts[0]!.join('')).toContain(HEAD_TEXT)
      else {
        expect(headParts[0]!.join('')).toContain('channel_name="new-life-name"')
        expect(headParts[0]!.join('')).not.toContain('old-life-name')
      }
      expect(nextParts[0]!.join('')).toContain(NEXT_TEXT)
      // Each part typed once, the head's first, and each confirmed by its own receipt in the new life's transcript.
      expect(delivery.texts('bravo')).toEqual([...headParts[0]!, ...nextParts[0]!])
      expect(readQueue(h.stateDir, bravoKey).flatMap((r) => (r.kind === 'delivered' ? [r.seq] : []))).toEqual([
        ...headParts[0]!.map(() => 1),
        ...nextParts[0]!.map(() => 2),
      ])
      expect(itemsDelivered(run, 'bravo')).toEqual([1, 2])
      expect(delivery.errors).toEqual([])

      // The destructive modify itself: one teardown and one bring-up, the row killed and kept, then a reuse spawn,
      // the old connection closed before the new one opened, and nothing for alpha.
      expect(run.since(cp).lifecycle).toEqual([
        { op: 'teardown', key: bravoKey, via: 'apply' },
        { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
        { op: 'launch', key: bravoKey, via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED },
      ])
      expect(instanceCallsSince(run, 'bravo', bravoInstanceCalls)).toEqual(['kill ok', 'reuse-spawn ok'])
      expect(run.socketActivity('bravo').slice(activityFrom)).toEqual([
        `discarded ${label}`,
        `disconnected ${label}`,
        `built ${label}`,
        `started ${label}`,
        `connected ${label}`,
      ])
      alphaUntouched()
      expect(run.composition!.calls.filter(([, key]) => key === alphaKey)).toEqual([])

      // What claimed the head: the apply's settlement, told once with every applied key, after every
      // step had settled and before reload-applied, its reclaim detached from the apply.
      expect(settledAt).toEqual([
        {
          timeline: [
            { op: 'teardown', key: bravoKey, phase: 'start' },
            { op: 'teardown', key: bravoKey, phase: 'settled' },
            { op: 'bring-up', key: bravoKey, phase: 'start' },
            { op: 'bring-up', key: bravoKey, phase: 'settled' },
          ],
          applied: 0,
        },
      ])
      expect(run.settledConfigs.map((c) => c.personas.map((p) => p.key))).toEqual([[alphaKey, bravoKey]])
      expect(run.clock.pendingCount()).toBe(0)
      expectNoPostNoLeak(run)
    } finally {
      teardown.release()
      bringUp.release()
      for (const lookup of lookups) if (!lookup.settled) lookup.settle()
      await applying
      await head.delivered
    }
  })

  // CR1-R1: the reclaim takes only claimed work, never an item whose Slack ack is still pending.
  test.each<{ source: 'slack' | 'reaction'; label: string; lookups: string[] }>([
    { source: 'slack', label: 'an ordinary Slack message', lookups: ['users.info'] },
    { source: 'reaction', label: 'a Reaction Item', lookups: ['conversations.info', 'conversations.replies', 'users.info'] },
  ])("$label stored on bravo's new connection, its channel reassigned to the new life and verified, while the apply's launch is held, its ack still held when the reclaim runs: before the ack nothing looks it up, fixes it, wakes for it or owns it; once acked it is looked up, fixed and woken for once, and the head the ended life held is fixed by the next life in the same apply", async ({ source, lookups }) => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_DELIVERY)
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const bravoId = personaInstanceId(bravoKey)
    const delivery = run.delivery!
    const oldLookup = makeDeferredWebApiCall()
    const spawns = run.composition!.holdSpawns((id) => id === bravoId)
    let ack: ReturnType<ReloadRun['holdAck']> | undefined
    let applying: Promise<void> = Promise.resolve()
    let head: { delivered: Promise<void> } = { delivered: Promise.resolve() }
    let fresh: Promise<void> = Promise.resolve()
    try {
      head = await heldSlackHead(run, source, oldLookup)
      applying = (await confirmPreviewed(run, [alpha!, movedDirectory(bravo!)])).applying
      // Step 6 has connected bravo's new half and holds its launch: the teardown has settled.
      await spawns.entered(bravoId)
      oldLookup.settle(conversationNamed('old-life-name'))
      await head.delivered
      expect(journalOf('bravo', 1)).toEqual(['accepted'])

      // The destructive modify reset bravo's channel choices and membership with its old identity. Reassign its
      // channel to the new life and verify the new connection's membership, so that life serves the channel.
      const authority = run.controller.sharedChannels()!
      expect(_assignFixture(authority, bravoKey, authority.incarnation(bravoKey)!, ownChannel('bravo'), 'all', authority.revision, fixtureThreadHybridSince(authority.snapshot())).kind).toBe('applied')
      run.stub('bravo').script.inventory.push(membershipPage([ownChannel('bravo')]))
      run.membershipScanner.request(bravoKey); await run.membershipClock.runNext()

      // A new item on the new connection: stored, its ack held. Every lookup from here answers with the next life's facts.
      scriptLookup(run, source, conversationNamed('new-life-name'))
      scriptLookup(run, source, conversationNamed('new-life-name'))
      ack = run.holdAck('bravo')
      const acks = run.stub('bravo').socket.acks.length
      fresh = run.deliver('bravo', slackEventOf(run, source, FRESH_SENDER, '1700000500.000200'))
      await ack.entered
      expect(journalOf('bravo', 2)).toEqual(['accepted'])
      /** The new item's sender-name lookups, the one lookup only it makes, from before the reclaim on. */
      const freshNameLookups = () => run.stub('bravo').calls.usersInfo.filter((args) => args.user === FRESH_SENDER).length
      spawns.release(bravoId)
      await applying
      expect(run.settledConfigs).toHaveLength(1)

      // The reclaim fixed the claimed head from the next life's lookups, and took nothing else.
      await run.clock.flush()
      await until(() => fixedParts('bravo', 1).length === 1 && !delivery.owns('bravo', 1))
      expect(fixedParts('bravo', 1)[0]!.join('')).toContain('channel_name="new-life-name"')
      const reclaimed = { calls: run.stub('bravo').callLog.length, wakes: delivery.wakes.length }
      await turns()
      expect(freshNameLookups()).toBe(0)
      expect(run.stub('bravo').callLog.slice(reclaimed.calls)).toEqual([])
      expect(journalOf('bravo', 2)).toEqual(['accepted'])
      expect(delivery.owns('bravo', 2)).toBe(false)
      expect(delivery.wakes.slice(reclaimed.wakes)).toEqual([])
      expect(run.stub('bravo').socket.acks).toHaveLength(acks)

      // The ack goes out, then its intake prepares it: its own lookups, one fixed record, one wake.
      ack.release()
      await fresh
      expect(run.stub('bravo').socket.acks).toHaveLength(acks + 1)
      expect(freshNameLookups()).toBe(1)
      expect(run.stub('bravo').callLog.slice(reclaimed.calls).map((c): string => c.method).sort()).toEqual(lookups)
      expect(journalOf('bravo', 2)).toEqual(['accepted', 'fixed'])
      expect(fixedParts('bravo', 2)[0]!.join('')).toContain('channel_name="new-life-name"')
      expect(delivery.wakes.slice(reclaimed.wakes)).toEqual([bravoKey])
      expect(delivery.owns('bravo', 2)).toBe(false)
      expectNoPostNoLeak(run)
    } finally {
      ack?.release()
      if (!oldLookup.settled) oldLookup.settle()
      spawns.releaseAll()
      await applying
      await head.delivered
      await fresh
    }
  })

  test("an ordinary Slack message whose name lookup is held when bravo is removed stays retained: the removal's reclaim leaves its key alone and the ended life adds nothing, and once bravo is added again under the same key its next life fixes the message from its own facts (real composition)", async () => {
    const { run, personas } = await running(['alpha', 'bravo'], REAL_WITH_SESSIONS)
    const [alpha, bravo] = personas
    const [alphaKey, bravoKey] = keysOf('alpha', 'bravo')
    const oldLookup = makeDeferredWebApiCall()
    let head: { delivered: Promise<void> } = { delivered: Promise.resolve() }
    try {
      head = await heldSlackHead(run, 'slack', oldLookup)
      await (await confirmPreviewed(run, [alpha!])).applying
      expect(run.settledConfigs.map((c) => c.personas.map((p) => p.key))).toEqual([[alphaKey]])
      expect(run.queueEvents).toContainEqual({ type: 'retained', key: bravoKey, count: 1 })
      oldLookup.settle(conversationNamed('old-life-name'))
      await head.delivered
      await turns()
      expect(journalOf('bravo', 1)).toEqual(['accepted'])

      scriptLookup(run, 'slack', conversationNamed('new-life-name'))
      await (await confirmPreviewed(run, [alpha!, bravo!])).applying
      expect(run.settledConfigs.map((c) => c.personas.map((p) => p.key))).toEqual([[alphaKey], [alphaKey, bravoKey]])
      await run.clock.flush()
      await until(() => fixedParts('bravo', 1).length === 1)
      expect(fixedParts('bravo', 1)[0]!.join('')).toContain('channel_name="new-life-name"')
      expect(fixedParts('bravo', 1)[0]!.join('')).not.toContain('old-life-name')
      expectNoPostNoLeak(run)
    } finally {
      if (!oldLookup.settled) oldLookup.settle()
      await head.delivered
    }
  })

  // The controller does not await the server's post-apply work and isolates its failure.
  test.each<{ label: string; fails: boolean; work: (error: Error) => unknown }>([
    { label: 'throws', fails: true, work: (error) => { throw error } },
    { label: 'returns a promise that rejects', fails: true, work: (error) => Promise.reject(error) },
    { label: 'returns a promise that never settles', fails: false, work: () => new Promise(() => undefined) },
  ])("when the server's post-apply work $label, each apply still completes with exactly its own lifecycle effects, stays applied, leaves alpha untouched, and the next ticks find nothing: a failure is one line per apply, describing the error with its message redacted", async ({ fails, work }) => {
    // The sentinel sits in the message only inside a fake token and a URL (`sentinelInMessage`), and bare in another property.
    const error = Object.assign(new Error(`post-apply work failed for ${sentinelInMessage('SETTLED')}`), { detail: LEAK_SENTINEL })
    const { run, personas } = await running(['alpha', 'bravo'], { onApplySettled: () => work(error) })
    const [alpha, bravo] = personas
    const bravoKey = h.key('bravo')
    const failure = reloadPostApplyFailedLine(describeThrownValue(error))
    expect(failure).toContain(`message="post-apply work failed for ${REDACTED_SENTINEL_TAIL}"`)

    // bravo removed, then added again; each apply's lifecycle records are its own and nothing else's.
    // Its own config directory leaves and comes back with it; spawn carries its own memory rule.
    const applies: Array<{ next: PersonaInput[]; keys: string[]; lifecycle: ReloadLifecycleRecord[] }> = [
      { next: [alpha!], keys: keysOf('alpha'), lifecycle: [{ op: 'teardown', key: bravoKey, via: 'apply' }] },
      {
        next: [alpha!, bravo!],
        keys: keysOf('alpha', 'bravo'),
        lifecycle: [
          { op: 'bring-up', key: bravoKey, via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
          { op: 'launch', key: bravoKey, via: 'apply' },
        ],
      },
    ]
    for (const { next, keys, lifecycle } of applies) {
      const alphaUntouched = watchUntouched(run, 'alpha')
      const cp = run.checkpoint()
      await (await confirmPreviewed(run, next)).applying
      await turns()
      expect(run.since(cp).lifecycle).toEqual(lifecycle)
      alphaUntouched()
      expect(run.appliedKeys()).toEqual(keys)
      expect(run.settledConfigs.at(-1)!.personas.map((p) => p.key)).toEqual(keys)
      await expectNothingPendingAfter(run)
    }
    expect(run.logsOf(RELOAD_APPLIED)).toHaveLength(2)
    expect(run.logsOf('reload')).toEqual(fails ? [failure, failure] : [])
    expectNoPostNoLeak(run)
  })

  test('a confirmed candidate the tick refuses as INVALID is not applied, so no settlement is told', async () => {
    const { run, personas } = await running(['alpha', 'bravo'])
    h.writeConfig(configOf(personas[0]!, personas[0]!))
    await run.ticks.tick()
    expect(run.invalidLines()).toHaveLength(1)
    assertNoLeak(run.captured())
    h.confirm()
    await run.ticks.tick()
    expect(run.appliedConfigs).toEqual([])
    expect(run.settledConfigs).toEqual([])
    expect(run.logsOf(RELOAD_APPLIED)).toEqual([])
    expectNoPostNoLeak(run)
  })
})



// Confirmed Agent edits keep the same durable identity; removal/replacement below
// deliberately use the ordinary retirement path.
describe.each(['strict', 'open'] as const)('confirmed Agent service in %s mode', mode => {
  beforeEach(useConfigDirs)

  test('refusal drops real Slack/MCP service; interjects remain durable and restore to the same live session in FIFO order', async () => {
    const channel = ownChannel('bravo')
    const { run, personas: [alpha, bravo] } = await running([
      'alpha', ['bravo', { channels: [{ id: channel, delivery: 'thread_hybrid' }], permission_prompts: channel }],
    ], {
      ...REAL_DELIVERY, top: { channel_mode: mode }, threadMemory: {},
    })
    await run.joinThread('bravo', channel, THREAD_ROOTS.primary)
    const memoryPath = join(h.stateDir, 'threads', 'bravo.jsonl')
    const memory = readFileSync(memoryPath)
    const store = run.threadMemory!.store('bravo')
    const key = h.key('bravo'), id = personaInstanceId(key)
    const authority = run.controller.sharedChannels()!
    const incarnation = authority.incarnation(key)
    const choices = authority.snapshot().personas[key]
    const row = h.rowOf('bravo')
    const session = run.session('bravo')!
    const peer = watchUntouched(run, 'alpha')
    const refused = { ...bravo! }
    if (mode === 'strict') Reflect.deleteProperty(refused, 'agent')
    else Object.assign(refused, { agent: 'unsupported' })
    const beforeCalls = run.composition!.agentDirectorCalls.length
    const beforeDeps = run.composition!.calls.length
    const sockets = run.socketActivity('bravo').length
    const cp = run.checkpoint()
    await previewConfig(run, [alpha!, refused], { channel_mode: mode })
    expect(run.isUp('bravo')).toBe(true)
    expect(session.connected).toBe(true)
    h.confirm(); await run.ticks.tick()
    expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key, via: 'apply', settings: ['agent'] }])
    expect(run.composition!.calls.slice(beforeDeps)).toEqual([['suspendService', key], ['bringUps.bringUp', key]])
    expect(adCallsSince(run, beforeCalls)).toEqual([])
    expect(run.isUp('bravo')).toBe(false)
    expect(run.bringUps.state(key)?.outcome).toBe('broken')
    expect(session.connected).toBe(false)
    expect(run.session('bravo')).toBeUndefined()
    expect(run.admitSession('bravo').kind).toBe('not-up')
    expect(run.socketActivity('bravo').slice(sockets)).toEqual([
      'discarded ' + h.credentialsLabel('bravo'), 'disconnected ' + h.credentialsLabel('bravo'),
    ])
    expect(h.rowOf('bravo')).toEqual(row)
    expect(authority.incarnation(key)).toBe(incarnation)
    expect(authority.snapshot().personas[key]).toEqual(choices)
    expect(readFileSync(memoryPath)).toEqual(memory)
    expect(run.threadMemory!.store(key)).toEqual(store)
    expect(run.threadMemory!.view(key, channel, THREAD_ROOTS.primary)).toBe('joined')
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    expect(run.retiredKeys.isRecorded(key)).toBe(false)
    peer()

    for (const message of ['first while refused', 'second while refused']) {
      const response = await handleInterject(new Request('http://127.0.0.1/interject', {
        method: 'POST', body: JSON.stringify({ persona: key, message }),
      }), '127.0.0.1', {
        getPersonaConfig: () => run.serverConfig() ?? null,
        accept: (target, input) => run.accept(target, input), now: run.clock.now,
        log: line => run.logs.push(line),
      })
      expect(response.status).toBe(200)
    }
    await run.clock.advance(1_000)
    expect(readQueue(h.stateDir, key).flatMap(r => r.kind === 'accepted' && 'text' in r ? [r.text] : [])).toEqual(['first while refused', 'second while refused'])
    expect(readQueue(h.stateDir, key).some(r => r.kind === 'sent' || r.kind === 'delivered')).toBe(false)
    expect(run.delivery!.texts('bravo')).toEqual([])
    expect(run.delivery!.texts('alpha')).toEqual([])
    expect(adCallsSince(run, beforeCalls)).toEqual([])
    const raw = JSON.parse(h.readRecord()!.toString())
    expect(raw.source.personas[1]).toEqual(refused)
    expect(raw.applied.personas[1]).toEqual(refused)
    expect(JSON.stringify(raw.source)).not.toContain('agentStatus')
    assertNoLeak(run.captured())

    // Restoring alongside a content rotation must perform exactly one ordinary
    // bring-up, not a second credentials-recovery/reconnect pass.
    h.rotateCredentials(bravo!)
    const restoring = run.checkpoint()
    const restoreDeps = run.composition!.calls.length
    const instanceFrom = run.composition!.instanceCallsOf('bravo').length
    await previewConfig(run, [alpha!, bravo!], { channel_mode: mode })
    expect(run.isUp('bravo')).toBe(false)
    h.confirm(); await run.ticks.tick()
    expect(run.isUp('bravo')).toBe(true)
    expect(run.since(restoring).lifecycle).toEqual([
      { op: 'update-in-place', key, via: 'apply', settings: ['agent'] },
      { op: 'launch', key, via: 'apply', action: 'reconnected' },
    ])
    expect(run.composition!.calls.slice(restoreDeps)).toEqual([
      ['destinations.forget', key], ['storageCheck', key], ['bringUps.bringUp', key], ['launch', key],
    ])
    const instanceCalls = run.composition!.instanceCallsOf('bravo').slice(instanceFrom)
    expect(instanceCalls).toHaveLength(1)
    expect(instanceCalls[0]).toMatchObject({ verb: 'spawn', id, result: 'ErrInstanceIdCollision' })
    expect(instanceCalls[0]!.reuse).not.toBe(true)
    expect(h.rowOf('bravo')).toEqual(row)
    expect(authority.incarnation(key)).toBe(incarnation)
    expect(authority.snapshot().personas[key]).toEqual(choices)
    expect(readFileSync(memoryPath)).toEqual(memory)
    expect(run.threadMemory!.store(key)).toEqual(store)
    expect(run.threadMemory!.view(key, channel, THREAD_ROOTS.primary)).toBe('joined')
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    expect(run.retiredKeys.isRecorded(key)).toBe(false)
    peer()
    run.registerSession('bravo')
    await run.delivery!.until(() => run.queue.openCount(key) === 0, DRIVE_LIMIT_MS)
    expect(itemsDelivered(run, 'bravo')).toEqual([1, 2])
    const parts = [fixedParts('bravo', 1)[0]!, fixedParts('bravo', 2)[0]!]
    expect(parts[0]!.join('')).toContain('first while refused')
    expect(parts[1]!.join('')).toContain('second while refused')
    expect(run.delivery!.texts('bravo')).toEqual(parts.flat())
    expect(run.delivery!.texts('alpha')).toEqual([])
    expect(run.delivery!.transcripts('bravo')).toHaveLength(1)
    expect(run.delivery!.errors).toEqual([])
    expect(readQueue(h.stateDir, key).filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2])
    expectNoPostNoLeak(run)
  })

  test('a startup-refused declaration restores through the normal collision ladder with its seeded row retained', async () => {
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], {
      ...REAL_LAUNCH, top: { channel_mode: mode },
    }, personas => {
      h.seedRow(personas[1]!, { state: 'waiting' })
      Reflect.deleteProperty(personas[1]!, 'agent')
    })
    const row = h.rowOf('bravo'), incarnation = run.controller.sharedChannels()!.incarnation('bravo')
    const from = run.composition!.instanceCallsOf('bravo').length
    expect(from).toBe(0)
    expect(run.isUp('bravo')).toBe(false)
    const peer = watchUntouched(run, 'alpha')
    const cp = run.checkpoint()
    await previewConfig(run, [alpha!, { ...requireClaudePersona({ ...bravo!, agent: 'claude' } as unknown as PersonaInput), agent: 'claude' }], { channel_mode: mode })
    expect(run.composition!.instanceCallsOf('bravo')).toHaveLength(from)
    expect(run.isUp('bravo')).toBe(false)
    h.confirm(); await run.ticks.tick()
    expect(run.since(cp).lifecycle).toEqual([
      { op: 'update-in-place', key: h.key('bravo'), via: 'apply', settings: ['agent'] },
      { op: 'launch', key: h.key('bravo'), via: 'apply', action: 'reconnected' },
    ])
    expect(run.isUp('bravo')).toBe(true)
    expect(instanceCallsSince(run, 'bravo', from)).toEqual(['spawn ErrInstanceIdCollision'])
    expect(h.rowOf('bravo')).toEqual(row)
    expect(run.controller.sharedChannels()!.incarnation('bravo')).toBe(incarnation)
    expect(run.retiredKeys.isRecorded('bravo')).toBe(false)
    expect(run.oldLifeHolds.snapshot()).toEqual([])
    peer()
    expectNoPostNoLeak(run)
  })

  test('refused category changes and no-op rewrites persist raw authority without service work, even with rotated credentials', async () => {
    const { run, personas } = await running(['alpha', 'bravo'], {
      ...REAL_LAUNCH, top: { channel_mode: mode },
    }, entries => entries.forEach(p => Reflect.deleteProperty(p, 'agent')))
    const before = run.controller.sharedChannels()!.snapshot().personas
    const after = personas.map(p => Object.assign({ ...p }, { agent: 'unsupported', stop_hook_bootstrap: false }))
    h.rotateCredentials(personas[1]!)
    const reads = run.tickCredentialsReads.length
    await applyConfig(run, after, { channel_mode: mode })
    expect(run.composition!.agentDirectorCalls).toEqual([])
    expect(run.composition!.calls).toEqual([])
    expect(run.tickCredentialsReads.slice(reads)).toEqual([])
    expect(run.controller.sharedChannels()!.snapshot().personas).toEqual(before)
    expect(run.isUp('alpha')).toBe(false)
    expect(run.isUp('bravo')).toBe(false)
    expect(JSON.parse(h.readRecord()!.toString()).source.personas).toEqual(after)
    const cp = run.checkpoint()
    h.writeConfigBytes(Buffer.from(JSON.stringify({ personas: after, channel_mode: mode }, null, 4)))
    await run.ticks.tick()
    h.confirm(); await run.ticks.tick()
    expect(run.since(cp).lifecycle).toEqual([])
    expect(run.logsOf(RELOAD_NOOP)).toHaveLength(1)
    expect(run.retiredKeys.isRecorded('alpha')).toBe(false)
    const source = JSON.parse(h.readRecord()!.toString()).source
    await run.stop()
    h.writeConfig({ personas: personas.map(p => ({ ...p, agent: 'claude' })) })
    const restarted = await h.start(REAL_LAUNCH)
    expect(restarted.controller.applied()!.config.personas.map(p => p.agentStatus)).toEqual(['refused', 'refused'])
    expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(source)
    expect(readAppliedPersonaConfig(h.paths.config, h.home).personas.map(p => p.agentStatus)).toEqual(['refused', 'refused'])
    expectNoPostNoLeak(restarted)
    assertNoLeak(run.captured())
  })
})


describe('Agent refusal preserves ordinary identity retirement boundaries', () => {
  beforeEach(useConfigDirs)

  test.each<{
    label: string; oldRefused: boolean; newRefused: boolean
    change: 'remove' | 'replace' | 'rename'; allRefused?: boolean
  }>([
    { label: 'remove refused', oldRefused: true, newRefused: true, change: 'remove' },
    { label: 'replace refused with supported', oldRefused: true, newRefused: false, change: 'replace' },
    { label: 'replace supported with refused', oldRefused: false, newRefused: true, change: 'replace' },
    { label: 'replace refused with refused', oldRefused: true, newRefused: true, change: 'replace' },
    { label: 'rename refused to supported', oldRefused: true, newRefused: false, change: 'rename' },
    { label: 'rename refused to refused', oldRefused: true, newRefused: true, change: 'rename' },
    { label: 'all-refused candidate removes refused', oldRefused: true, newRefused: true, change: 'remove', allRefused: true },
    { label: 'all-refused candidate replaces supported with refused', oldRefused: false, newRefused: true, change: 'replace', allRefused: true },
  ])('$label retains original-key work and retires only the old life before selecting new service', async ({ oldRefused, newRefused, change, allRefused }) => {
    const stoppedWorkers: string[] = []
    const channel = ownChannel('bravo')
    const { run, personas: [initialAlpha, bravo] } = await running([
      'alpha', ['bravo', { channels: [{ id: channel, delivery: 'thread_hybrid' }], permission_prompts: channel }],
    ], { ...REAL_LAUNCH, sessions: true, threadMemory: {}, stopDelivery: key => void stoppedWorkers.push(key) })
    await run.joinThread('bravo', channel, THREAD_ROOTS.primary)
    const journalPath = join(h.stateDir, 'threads', 'bravo.jsonl')
    const memory = readFileSync(journalPath)
    const alpha = { ...initialAlpha! }
    if (allRefused) {
      Reflect.deleteProperty(alpha, 'agent')
      const bravoUntouched = watchUntouched(run, 'bravo')
      const refusingAlpha = run.checkpoint()
      await (await confirmPreviewed(run, [alpha, bravo!])).applying
      expect(run.since(refusingAlpha).lifecycle).toEqual([
        { op: 'update-in-place', key: h.key('alpha'), via: 'apply', settings: ['agent'] },
      ])
      expect(run.isUp('alpha')).toBe(false)
      bravoUntouched()
    }
    const oldLabel = h.credentialsLabel('bravo')
    const oldSockets = run.socketActivity('bravo').length
    if (oldRefused) {
      const refused = { ...bravo! }; Reflect.deleteProperty(refused, 'agent')
      const peer = watchUntouched(run, 'alpha')
      const refusingBravo = run.checkpoint()
      await (await confirmPreviewed(run, [alpha, refused])).applying
      expect(run.since(refusingBravo).lifecycle).toEqual([
        { op: 'update-in-place', key: h.key('bravo'), via: 'apply', settings: ['agent'] },
      ])
      peer()
    }
    expect(stoppedWorkers).toEqual([])
    expect(readFileSync(journalPath)).toEqual(memory)
    expect(await run.accept('bravo', injectedInput({ text: 'retained under original key', sender: 'ops' }))).toMatchObject({ status: 'accepted', seq: 1 })
    const incarnation = run.controller.sharedChannels()!.incarnation('bravo')
    const candidate = change === 'replace' ? movedDirectory(bravo!) : h.persona('delta')
    h.materialize(candidate)
    if (newRefused) Reflect.deleteProperty(candidate, 'agent')
    const next = change === 'remove' ? [alpha!] : [alpha!, candidate]
    if (allRefused) expect(next.every(persona => persona.agent === undefined)).toBe(true)
    const peer = watchUntouched(run, 'alpha')
    const cp = run.checkpoint(), ad = run.composition!.agentDirectorCalls.length
    const oldRow = h.rowOf('bravo')!
    expect(oldRow.state).toBe('waiting')
    const instanceFrom = run.composition!.instanceCallsOf('bravo').length
    const candidateFrom = run.composition!.instanceCallsOf(candidate.name).length
    const candidateSockets = run.socketActivity(candidate.name).length
    const builds = run.connections.slack.buildsOf(h.key(candidate.name)).length
    const gate = run.lifecycle.hold('teardown', 'bravo')
    let applying: Promise<void> | undefined
    try {
      applying = (await confirmPreviewed(run, next)).applying
      await gate.entered
      expect(stoppedWorkers).toEqual(['bravo'])
      expect(run.retiredKeys.isRecorded('bravo')).toBe(true)
      expect([...readRetiredKeysRecord(h.stateDir)!.keys()]).toEqual(['bravo'])
      expect(readRetiredKeysRecord(h.stateDir)!.get('bravo')!.cause).toBe(change === 'replace' ? RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY : RETIRED_KEY_CAUSE_REMOVED)
      expect(run.since(cp).writes).toContainEqual(h.retiredKeysWrite())
      expect(run.oldLifeHolds.holdOf(personaInstanceId('bravo'))).toBeDefined()
      expect(run.since(cp).lifecycle).toEqual([{ op: 'teardown', key: h.key('bravo'), via: 'apply' }])
      expect(run.composition!.instanceCallsOf(candidate.name).filter(c => c.reuse)).toEqual([])
      expect(run.socketActivity(candidate.name)).toHaveLength(candidateSockets)
      if (oldRefused) expect(run.socketActivity('bravo').slice(oldSockets)).toEqual([
        `discarded ${oldLabel}`, `disconnected ${oldLabel}`,
      ])
      expect(await run.relaunch('bravo')).toBe('skipped')
      expectNoPostNoLeak(run)
    } finally { gate.release(); await applying }
    const expectedLifecycle: ReloadLifecycleRecord[] = [
      { op: 'teardown', key: h.key('bravo'), via: 'apply' },
      { op: 'launch', key: h.key('bravo'), via: 'restart', restart: 'skipped' },
    ]
    if (change !== 'remove' && !newRefused) expectedLifecycle.push(
      { op: 'bring-up', key: h.key(candidate.name), via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: h.key(candidate.name), via: 'apply', action: change === 'replace' ? SPAWN_ACTION_FRESH_RETIRED : 'spawned' },
    )
    expect(run.since(cp).lifecycle).toEqual(expectedLifecycle)
    expect(stoppedWorkers).toEqual(['bravo'])
    expect(adCallsSince(run, ad).filter(c => c.verb === 'kill')).toEqual([expect.objectContaining({ id: personaInstanceId('bravo'), result: 'ok' })])
    expect(adCallsSince(run, ad).some(c => c.verb === 'delete' || c.verb === 'resume')).toBe(false)
    expect(run.queued('bravo').map(item => item.accepted.text)).toEqual(['retained under original key'])
    expect(readQueue(h.stateDir, h.key('bravo')).filter(record => record.kind === 'accepted')).toEqual([
      expect.objectContaining({ kind: 'accepted', seq: 1, text: 'retained under original key' }),
    ])
    if (change === 'replace') {
      expect(existsSync(journalPath)).toBe(true)
      expect(run.threadMemory!.view('bravo', channel, THREAD_ROOTS.primary)).not.toBe('joined')
    } else expect(existsSync(journalPath)).toBe(false)
    if (change === 'replace') {
      expect(run.controller.sharedChannels()!.incarnation('bravo')).toBeDefined()
      expect(run.controller.sharedChannels()!.incarnation('bravo')).not.toBe(incarnation)
    } else expect(run.controller.sharedChannels()!.incarnation('bravo')).toBeUndefined()
    expect(JSON.parse(h.readRecord()!.toString()).applied.personas).toEqual(next)
    if (change === 'remove' || newRefused) {
      expect(h.rowOf('bravo')).toEqual({ ...oldRow, state: 'ended' })
      expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual(['kill ok'])
      expect(run.retiredKeys.isMarked('bravo')).toBe(false)
    }
    if (change !== 'remove' && !newRefused) {
      const candidateId = personaInstanceId(h.key(candidate.name))
      expect(adCallsSince(run, ad).filter(c => ['kill', 'spawn', 'resume', 'delete'].includes(c.verb))).toEqual([
        { verb: 'kill', id: personaInstanceId('bravo'), result: 'ok' },
        expect.objectContaining({ verb: 'spawn', id: candidateId, result: 'ok', reuse: change === 'replace', cwd: candidate.working_directory }),
      ])
      expect(instanceCallsSince(run, 'bravo', instanceFrom)).toEqual(change === 'replace' ? ['kill ok', 'reuse-spawn ok'] : ['kill ok'])
      if (change === 'rename') {
        expect(instanceCallsSince(run, candidate.name, candidateFrom)).toEqual(['spawn ok'])
        expect(h.rowOf('bravo')).toEqual({ ...oldRow, state: 'ended' })
      }
      expect(lastSpawnOf(run, candidate.name)).toMatchObject({
        id: candidateId, cwd: candidate.working_directory, reuse: change === 'replace', result: 'ok',
        claudeConfigDir: ownConfigDir(candidate.name),
      })
      expect(run.isUp(candidate.name)).toBe(true)
      expect(h.rowOf(candidate.name)).toMatchObject({ state: 'waiting', cwd: candidate.working_directory, labels: { persona: h.key(candidate.name) } })
      const newLabel = h.credentialsLabel(candidate.name)
      const opened = [`built ${newLabel}`, `started ${newLabel}`, `connected ${newLabel}`]
      expect(run.socketActivity('bravo').slice(oldSockets)).toEqual([
        `discarded ${oldLabel}`, `disconnected ${oldLabel}`, ...(change === 'replace' ? opened : []),
      ])
      if (change === 'rename') expect(run.socketActivity(candidate.name).slice(candidateSockets)).toEqual(opened)
    }
    if (change !== 'remove' && newRefused) {
      expect(run.isUp(candidate.name)).toBe(false)
      expect(adCallsSince(run, ad).filter(c => c.verb === 'spawn')).toEqual([])
      expect(run.connections.slack.buildsOf(h.key(candidate.name))).toHaveLength(builds)
      expect(run.socketActivity(candidate.name).slice(candidateSockets)).toEqual(change === 'replace' && !oldRefused
        ? [`discarded ${oldLabel}`, `disconnected ${oldLabel}`] : [])
    }
    if (allRefused) expect(run.controller.applied()!.config.personas.every(persona => persona.agentStatus === 'refused')).toBe(true)
    if (change === 'rename') expect(run.queued('delta')).toEqual([])
    peer()
    if (change === 'remove') {
      const readded = withIndependentDestination(bravo!)
      const from = run.composition!.instanceCallsOf('bravo').length
      const readdPeer = watchUntouched(run, 'alpha')
      const readd = run.checkpoint()
      await (await confirmPreviewed(run, [alpha!, readded])).applying
      expect(run.since(readd).lifecycle).toEqual([
        { op: 'bring-up', key: h.key('bravo'), via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
        { op: 'launch', key: h.key('bravo'), via: 'apply', action: SPAWN_ACTION_FRESH_RETIRED },
      ])
      expect(instanceCallsSince(run, 'bravo', from)).toEqual(['reuse-spawn ok'])
      expect(run.isUp('bravo')).toBe(true)
      expect(run.queued('bravo').map(item => item.accepted.text)).toEqual(['retained under original key'])
      readdPeer()
    }
    expectNoPostNoLeak(run)
  })

  test('a refused added identity carries held retirement evidence to disk without serving it', async () => {
    const { run, personas } = await running(['alpha'], REAL_LAUNCH)
    const added = h.persona('bravo')
    h.materialize(added)
    Reflect.deleteProperty(added, 'agent')
    holdInMemory(run, 'bravo')
    const peer = watchUntouched(run, 'alpha')
    const cp = run.checkpoint(), calls = run.composition!.agentDirectorCalls.length
    await (await confirmPreviewed(run, [...personas, added])).applying
    expect(run.retiredKeys.isHeldInMemory('bravo')).toBe(false)
    expect(readRetiredKeysRecord(h.stateDir)!.get('bravo')!.cause).toBe(RETIRED_KEY_CAUSE_ABSENT_AT_START)
    expect(run.since(cp).writes).toContainEqual(h.retiredKeysWrite())
    expect(run.since(cp).lifecycle).toEqual([])
    expect(adCallsSince(run, calls)).toEqual([])
    expect(run.isUp('bravo')).toBe(false)
    expect(run.connections.slack.buildsOf('bravo')).toEqual([])
    peer()
    expectNoPostNoLeak(run)
  })
})



describe('Agent service changes retain independent holds and cancel service retry timers', () => {
  beforeEach(useConfigDirs)

  test('an invalid-flags hold survives refusal and restoration without retirement or another launch', async () => {
    const spawnQueue: SpawnQueue = []
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { spawnQueue } })
    h.seedRow(bravo!, { state: 'ended', cwd: join(h.root, 'earlier-working-directory') })
    spawnQueue.push(cannedErr(errInvalidFlags('spawn')))
    await run.relaunch('bravo')
    expect(run.invalidFlagsHold.isHeld('bravo')).toBe(true)
    const row = h.rowOf('bravo')
    const refused = { ...bravo! }; Reflect.deleteProperty(refused, 'agent')
    const posts = run.slackPosts()
    const calls = run.composition!.agentDirectorCalls.length
    const refusalPeer = watchUntouched(run, 'alpha')
    const refusing = run.checkpoint()
    await (await confirmPreviewed(run, [alpha!, refused])).applying
    expect(run.since(refusing).lifecycle).toEqual([
      { op: 'update-in-place', key: h.key('bravo'), via: 'apply', settings: ['agent'] },
    ])
    expect(run.invalidFlagsHold.isHeld('bravo')).toBe(true)
    expect(adCallsSince(run, calls)).toEqual([])
    expect(h.rowOf('bravo')).toEqual(row)
    expect(run.retiredKeys.isRecorded('bravo')).toBe(false)
    refusalPeer()
    const restorePeer = watchUntouched(run, 'alpha')
    const restoring = run.checkpoint()
    await (await confirmPreviewed(run, [alpha!, bravo!])).applying
    expect(run.since(restoring).lifecycle).toEqual([
      { op: 'update-in-place', key: h.key('bravo'), via: 'apply', settings: ['agent'] },
      { op: 'launch', key: h.key('bravo'), via: 'apply', action: 'held' },
    ])
    expect(run.invalidFlagsHold.isHeld('bravo')).toBe(true)
    expect(adCallsSince(run, calls)).toEqual([])
    expect(run.composition!.calls.some(([member]) => member === 'forgetInvalidFlagsHold')).toBe(false)
    expect(run.slackPosts()).toEqual(posts)
    restorePeer()
    assertNoLeak(run.captured())
  })

  test('refusal stops an armed old-life UNAVAILABLE retry without clearing its independent hold', async () => {
    const killQueue: KillQueue = []
    const { run, personas: [alpha, bravo] } = await running(['alpha', 'bravo'], { realLaunch: true, agentDirector: { killQueue } })
    const renamed = { ...withIndependentDestination(bravo!), name: 'bravo2' }
    killQueue.push(...failedKills(), cannedErr(errTmuxSessionConflict('kill', 'different-id')))
    const renamePeer = watchUntouched(run, 'alpha')
    const renaming = run.checkpoint()
    const { applying } = await confirmPreviewed(run, [alpha!, renamed])
    await driveTeardownKillTries(run, KILL_RETRY_TRIES)
    await applying
    await until(() => waitEndLines(run, 'bravo').length === 1)
    expect(run.since(renaming).lifecycle).toEqual([
      { op: 'teardown', key: h.key('bravo'), via: 'apply' },
      { op: 'bring-up', key: h.key('bravo2'), via: 'apply', result: expect.objectContaining({ outcome: 'up', failures: [] }) },
      { op: 'launch', key: h.key('bravo2'), via: 'apply', action: 'sequence-waiting' },
    ])
    renamePeer()
    expect(run.retryTimers!.armedKeys()).toEqual(['bravo2'])
    const holds = run.oldLifeHolds.snapshot()
    const row = h.rowOf('bravo')
    const refused = { ...renamed }; Reflect.deleteProperty(refused, 'agent')
    const calls = run.composition!.agentDirectorCalls.length
    const refusalPeer = watchUntouched(run, 'alpha')
    const refusing = run.checkpoint()
    await (await confirmPreviewed(run, [alpha!, refused])).applying
    expect(run.retryTimers!.armedKeys()).toEqual([])
    await run.clock.advance(60_000)
    expect(adCallsSince(run, calls)).toEqual([])
    expect(h.rowOf('bravo')).toEqual(row)
    expect(run.oldLifeHolds.snapshot()).toEqual(holds)
    expect(run.retiredKeys.isRecorded('bravo2')).toBe(false)
    expect(run.isUp('bravo2')).toBe(false)
    expect(run.since(refusing).lifecycle).toEqual([
      { op: 'update-in-place', key: h.key('bravo2'), via: 'apply', settings: ['agent'] },
    ])
    refusalPeer()
    expectNoPostNoLeak(run)
  })
})
