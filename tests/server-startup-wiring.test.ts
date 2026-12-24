import { clearDeliveredInputHold } from '../src/ad-input-custody.ts'
import { isSupportedPersona, isRefusedPersona, channelModeOf, type PersonaConfig, type Persona } from '../src/config.ts'
import { agentProfileFor, CODEX_PROFILE } from '../src/agent-profiles.ts'
import { expectRejection, expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { startStallAttribution, testSyncWorkStart } from '../src/test-stall-attribution.ts'
import { createChannelMembership } from '../src/channel-membership.ts'
import { createMembershipScanner, membershipConnectionListener, type MembershipScanner } from '../src/channel-membership-scan.ts'
import { createMembershipReadiness } from '../src/channel-membership-readiness.ts'
import { makeSharedAuthority } from './test-helpers/shared-channels.ts'
import { makePersonaConfigInput, makePersona, makeMultiPersonaConfig, refusePersona, refusedPersona } from './test-helpers/persona-config.ts'
import { makeNotifierHarness, readStartupEntries } from './test-helpers/persona-notifier.ts'
import { renderPersonaRef, personaInstanceId } from '../src/persona-identity.ts'
import { requireSupportedPersona } from './test-helpers/persona-config.ts'


import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import * as initializationRegistry from '../src/registry.ts'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import type * as AdSettingsModule from '../src/ad-settings.ts'
import { AD_SETTINGS_RELATIVE_PATH } from '../src/ad-settings.ts'
import type * as AdVersionGateModule from '../src/ad-version-gate.ts'
import { AD_VERSION_RECHECK_STOP_EXIT_CODE, type AdVersionRecheckDeps } from '../src/ad-version-gate.ts'
import type * as AdStartupModule from '../src/agent-director-startup.ts'
import type { runAgentDirectorStartupGate, StartupGateOptions } from '../src/agent-director-startup.ts'
import type * as ChannelDeliveryModule from '../src/channel-delivery.ts'
import type { SharedStateReportingDeps } from '../src/shared-state-reports.ts'
import { _resetAckTracker, createQueuedAckCallback, forgetPersonaAcks, createDeliveryAckCallback, type DeliveryAckDeps } from '../src/ack-tracker.ts'
import { createDeliveryPreparation } from '../src/delivery-intake.ts'
import { type DeliveryQueueOptions, type QueueEvent, type QueueThreadJoin, type DeliveryQueue, type ReplyReminderQueue, QUEUE_COMPACT_INTERVAL_MS, QUEUE_GROUP_COMMIT_MAX, REPLY_REMINDER_KEEP_MS, type QueueItem, type QueueAcceptResult, type ReactionKey } from '../src/delivery-queue.ts'
import { installTestTimerOverrides } from '../src/test-timer-overrides.ts'
import { TEST_MEASUREMENTS_FILE_NAME, buildTestMeasurementsStartLine, createTestMeasurements, queueEventMeasurement, postHoldEventMeasurement, ackTimingMeasurement, durableAppendMeasurement, threadSaveMeasurement, threadCompactionMeasurement, type TestMeasurements, type TestMeasurementsDeps, type TestMeasurement } from '../src/test-measurements.ts'
import type { DurableAppendTimer } from '../src/durable-journal.ts'
import { type AckTiming, createPersonaRouting, type PersonaRouting, type PersonaRoutingDeps } from '../src/persona-routing.ts'
import { type ThreadMemorySave, createThreadMemory } from '../src/thread-memory.ts'
import type * as ReactionsInForceModule from '../src/persona-reactions.ts'
import { _resetReactionsInForce, forgetReactionsInForce, reactionsInForceOf, recordReactionsInForce } from '../src/persona-reactions.ts'
import { createDeliveryReporting, createQueuedRestorationListener, MESSAGE_RECEIVED } from '../src/delivery-notices.ts'
import { createOriginalConversationPoster } from '../src/notice-correction.ts'
import { createPersonaBringUpController } from '../src/persona-bringup-controller.ts'
import { composePersonaStatusListeners, createPersonaUpFlushListener, createPersonaUpPredicate, reportRefusedPersonas } from '../src/persona-start.ts'
import { PERSONA_AGENT_REFUSED, personaAgentRefusedLogLine } from '../src/persona-diagnostics.ts'
import { recordStartupError } from '../src/startup-errors.ts'
import { configInEffect, type ReloadControllerDeps } from '../src/reload.ts'
import type * as ConflictLatchModule from '../src/conflict-latch.ts'
import type { ConflictLatch, ConflictLatchDeps, ConflictLatchHolds, LatchRecheckController } from '../src/conflict-latch.ts'
import { bindLatchRecheck, createConflictLatch, LATCH_RECHECK_INTERVAL_MS } from '../src/conflict-latch.ts'
import type { HealthCheckDeps } from '../src/health-check.ts'
import type * as InvalidFlagsHoldModule from '../src/invalid-flags-hold.ts'
import type {
  InvalidFlagsHold,
  InvalidFlagsHoldDeps,
  InvalidFlagsHoldSetReactionDeps,
  InvalidFlagsHoldVersionChangeDeps,
} from '../src/invalid-flags-hold.ts'
import type * as KillRetryModule from '../src/kill-retry.ts'
import type * as LiveRowSequenceModule from '../src/live-row-sequence.ts'
import type { LiveRowSequenceRegistry, LiveRowSequenceRegistryOptions } from '../src/live-row-sequence.ts'
import type * as LivenessReadingModule from '../src/liveness-reading.ts'
import type { PendingLivenessReading } from '../src/liveness-reading.ts'
import type * as OutageStateModule from '../src/outage-state.ts'
import type * as OwnPostModule from '../src/own-post.ts'
import type * as OwnPostLookupModule from '../src/own-post-lookup.ts'
import { createOwnPostLookups } from '../src/own-post-lookup.ts'
import type * as PostHoldsModule from '../src/post-holds.ts'
import { createMemoryHoldResolver, type MemoryHoldResolver, type MemoryHoldResult } from '../src/memory-holds.ts'
import { createPersonaLifecycle, forgetPersonaState, type PersonaLifecycleDeps } from '../src/persona-lifecycle.ts'
import { createPersonaSerializer } from '../src/persona-serializer.ts'
import * as fs from 'node:fs'
import type * as ThreadMemoryModule from '../src/thread-memory.ts'
import { createThreadMemoryRetries, type ThreadMemoryRetries, type ThreadMemoryRetriesDeps, type ThreadMemoryRetryEvent } from '../src/thread-memory-retry.ts'
import { createThreadMemoryReporting, buildThreadMemorySealNotSavedLine, buildThreadMemorySealSavedLine, buildThreadMemoryCompactionFailedLine, buildThreadMemoryCompactionRecoveredLine, buildThreadMemoryHoldsNotResolvedLine, buildThreadMemoryHoldsResolvedLine, buildThreadMemoryJoinsLostNotice, buildThreadMemoryUnreadableNotice, buildThreadMemoryNotSavedNotice, buildThreadMemoryRecoveredNotice } from '../src/thread-memory-reports.ts'
import { createThreadMemorySeal } from '../src/thread-memory-seal.ts'
import { createPersonaEpisodes, type KillFailureAlerts, type KillFailureAlertsDeps, type PersonaEpisodes, type PersonaEpisodesDeps, type TmuxUnresponsiveCondition, type TmuxUnresponsiveConditionDeps, type UnclassifiedErrorEpisodes, type UnclassifiedErrorEpisodesDeps } from '../src/persona-episodes.ts'
import { formatPersonaNotice, type PersonaNotifier } from '../src/persona-notifier.ts'
import { THREAD_MEMORY_RETRY_MIN_MS, THREAD_MEMORY_RETRY_MAX_MS, THREAD_MEMORY_NOTICE_MAX_CHARS, ENTER_DELAY_MS, DELIVERY_ROW_POLL_MS, TYPED_SHUTDOWN_SETTLE_MS } from '../src/delivery-constants.ts'
import type * as ThreadJoinRecoveryModule from '../src/thread-join-recovery.ts'
import { recoverQueuedJoins } from '../src/thread-join-recovery.ts'
import type * as ThreadMemorySealModule from '../src/thread-memory-seal.ts'
import type { OutageClass, OutageStateDeps } from '../src/outage-state.ts'
import type * as PendingRowModule from '../src/pending-row.ts'
import type * as PersonaConnectionsModule from '../src/persona-connections.ts'
import type * as PersonaEpisodesModule from '../src/persona-episodes.ts'
import type * as CoveredReconnectRefusalsModule from '../src/covered-reconnect-refusals.ts'
import type { PollerDeps } from '../src/permission-poller.ts'
import type * as PersonaNotifierModule from '../src/persona-notifier.ts'
import type * as ReactHandoffModule from '../src/react-handoff.ts'
import type { ReactHandoff, ReactHandoffClock, ReactHandoffDeps } from '../src/react-handoff.ts'
import type { SessionAdmissionOptions, SessionToolDeps } from '../src/registry.ts'
import type * as RestartModule from '../src/restart.ts'
import type { RestartDeps } from '../src/restart.ts'
import type * as RetiredKeysModule from '../src/retired-keys.ts'
import type { OldLifeHoldSet } from '../src/retired-keys.ts'
import { durableWriteFileSync } from '../src/atomic-write.ts'
import { createHandoffOutcomeSink, handoffNotAppliedLine, reportHandoffDiscards } from '../src/handoff-outcome.ts'
import { handoffBindingFor, handoffLines, readHandoffBindings, writeRetiredKeysRecord } from './test-helpers/retired-keys.ts'
import { readRetiredKeysAtStart, RETIRED_KEYS_FILE_NAME } from '../src/retired-keys.ts'
import type * as ServerModule from '../src/server.ts'
import { _buildHandleInitialized, createInputHoldLoader, type HandleInitializedDeps, type RestartDisconnectedPersonaDeps, type TmuxUnavailableRetryDeps } from '../src/server.ts'
import { personaServiceEligibility } from '../src/session-manager.ts'
import type * as SessionManagerModule from '../src/session-manager.ts'
import type { LatchRecheck, LatchRecheckInput, OldLifeHoldEndRetryDeps, OldLifeWaitBindings, PendingRowRuleDepsInput, PendingRowRuleInstall } from '../src/session-manager.ts'
import { buildLatchRecheck, setConflictLatch } from '../src/session-manager.ts'
import { beginOwnRowRead, beginShutdownOwnRowRead, closeOwnRowReads, openOwnRowReads, onOwnRowReadCancelled, qualifyOwnRowRead, OwnRowSettleCancelled } from '../src/own-row-settle.ts'
import type { ShutdownDeadlineDeps } from '../src/shutdown-deadline.ts'
import type * as SlowRecoveryModule from '../src/slow-recovery.ts'
import type { SlowRecoveryTracker, SlowRecoveryTrackerDeps } from '../src/slow-recovery.ts'
import type * as UnavailableRetryModule from '../src/unavailable-retry.ts'
import type { FullModeRetryDeps, RetryRunGateDeps, UnavailableRetryController, UnavailableRetryDeps } from '../src/unavailable-retry.ts'
import { ownRowRetryReadGoes, runWithOwnRowRecoveryScope } from '../src/unavailable-retry.ts'
import { makeStubCallLog } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak, writtenFile, sentinelInMessage } from './test-helpers/credentials.ts'
import { resumeObservationRequestFailedLine } from '../src/server.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { inputBinding, makeInputHoldFixture } from './test-helpers/ad-input-holds.ts'
import { buildAdInputHoldNotice } from '../src/ad-input-notices.ts'
import { createDeliveryLifecycle } from '../src/delivery-engine.ts'
import { buildTypedShutdownEntryLine } from '../src/delivery-shutdown.ts'
import type { DeliveryEngineDeps } from '../src/delivery-engine.ts'
import { makeDeliveryNoticeHarness } from './test-helpers/delivery-notices.ts'
import { deliveredRecord, heldSlackInput, injectedInput, memoryHold, makeQueue, queuePath, reactionInput, readQueue, refusedRecord, sentRecord, slackInput } from './test-helpers/delivery-queue.ts'
import { threadJoin, threadHeader, seedThreads, threadFsControls, threadSealFsControls, threadConfig, threadPath, THREAD_PERSONAS, THREAD_ROOTS, THREAD_CHANNELS, THREAD_STAMP } from './test-helpers/thread-memory.ts'
import { makeConnectionHarness } from './test-helpers/persona-connection-harness.ts'
import { makeOwnPostHarness } from './test-helpers/own-post.ts'
import { makeOwnFileShare, makeChannelMessage, mentionText, makeStubSlack } from './test-helpers/slack-stub.ts'
import { ownPostStampState, pendingOwnPostViews } from '../src/own-post.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { makeBacklogMemory } from './test-helpers/thread-memory-backlog.ts'
import { observedMembership } from './test-helpers/persona-routing-harness.ts'
import { createChannelDeliveryStore } from '../src/channel-delivery.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { durableIo } from './test-helpers/durable-io.ts'
import {
  atMainTopLevel,
  balancedAfter,
  callArguments,
  importSource,
  indicesOf,
  insideMain as insideMainOf,
  loadedConfigName,
  mainBody,
  maskLiterals,
  objectProperties,
  onlyCallArguments,
  shutdownBody,
  splitTopLevel,
  startResolution,
  stripComments,
} from './test-helpers/source-audit.ts'

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url))
const SERVER_PATH = join(SRC_DIR, 'server.ts')

/** server.ts with every comment removed (see stripComments). */
const SERVER_CODE = stripComments(readFileSync(SERVER_PATH, 'utf-8'))

describe('MCP receipt memory production ownership', () => {
  test('health reads the real receipt/profile owners; restart uses that same profile and cause dispatch', () => {
    const health = onlyCallProps('initHealthCheck')
    expect(health.get('runningAgentProfile')).toBe('runningAgentProfileOf')
    expect(health.get('hasDeliveryReceiptSinceMcpConnected')).toBe('hasDeliveryReceiptSinceMcpConnected')
    expect(onlyCallProps('initRestart').get('runningAgentProfile')).toBe('runningAgentProfileOf')
    expect(health.get('notifyNotConnected')).toBe("(key, cause) => cause === 'agent-managed' ? notifyAgentManagedNotConnected(key) : notifyDisconnectedWithAutoRestartDisabled(key)")
    expect(health.get('endNotConnectedEpisode')).toBe('forgetNotConnectedEpisode')
  })

  test('actual teardown forgets receipt memory and shutdown invalidates it after cancellation begins, before waiting', () => {
    const forget = onlyCallProps('createPersonaLifecycle').get('forgetDisconnectedStreak')!
    expect(splitTopLevel(onlyCallArguments(forget, 'forgetDisconnectedStreak'))).toEqual(['key'])
    expect(splitTopLevel(onlyCallArguments(forget, 'forgetMcpDeliveryState'))).toEqual(['key'])
    expect(callsOf('forgetMcpDeliveryState')).toHaveLength(1)
    const shutdown = SERVER_CODE.slice(...shutdownBody(SERVER_CODE))
    const clear = shutdown.indexOf('clearMcpDeliveryState()')
    expect(clear).toBeGreaterThan(shutdown.indexOf('const deliveryStopping = deliveryEngines?.stop()'))
    expect(clear).toBeLessThan(shutdown.indexOf('await deliveryStopping'))
    expect(clear).toBeLessThan(shutdown.indexOf('clearNotConnectedEpisodes()'))
    expect(callsOf('clearMcpDeliveryState')).toHaveLength(1)
  })

  test('connect/reset writers exist only in server admission and lifetime wiring; only the engine confirms', () => {
    const owners: Record<string, string[]> = {
      noteMcpConnected: [], forgetMcpDeliveryState: [], clearMcpDeliveryState: [], noteDeliveryReceiptConfirmed: [],
    }
    for (const file of readdirSync(SRC_DIR).filter(name => name.endsWith('.ts') && name !== 'mcp-delivery-state.ts')) {
      const code = stripComments(readFileSync(join(SRC_DIR, file), 'utf8'))
      for (const name of Object.keys(owners)) {
        for (const _ of indicesOf(new RegExp(`\\b${name}\\s*(?:\\)\\s*)?\\(`, 'g'), code)) owners[name]!.push(file)
      }
    }
    expect(owners).toEqual({ noteMcpConnected: ['server.ts'], forgetMcpDeliveryState: ['server.ts'], clearMcpDeliveryState: ['server.ts'], noteDeliveryReceiptConfirmed: ['delivery-engine.ts'] })
  })
})

test.each(['Codex only', 'mixed', 'all refused', 'Claude default'] as const)('actual startup cleanup selection: %s keeps only supported requesting profile targets', kind => {
  const dir = mkdtempSync(join(tmpdir(), 'startup-cleanup-'))
  try {
    const config = makeMultiPersonaConfig([
      { name: 'Claude own', claude_config_dir: join(dir, 'claude') },
      { name: 'Claude default' },
      { name: 'Codex own', agent: CODEX_PROFILE.agent, codex_home: join(dir, 'codex') },
      { name: 'Codex default', agent: CODEX_PROFILE.agent },
    ], dir)
    const refused = refusePersona(config.personas[0]!)
    const personas = kind === 'Codex only' ? config.personas.slice(2)
      : kind === 'all refused' ? [refused]
      : kind === 'Claude default' ? [config.personas[1]!]
      : [...config.personas, refused]
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const main = tree.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'main')!
    const statements = main.body!.statements
    const selections = statements.filter((node): node is ts.VariableStatement => ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(tree) === 'legacyHookPersonas'))
    expect(selections).toHaveLength(1)
    const selection = selections[0]!, gate = statements[statements.indexOf(selection) + 1]!
    expect(ts.isIfStatement(gate)).toBe(true)
    expect(selection.getText(tree)).toContain('personaConfig.personas.filter(isSupportedPersona)')
    expect(selection.getText(tree)).toContain('agentProfileFor(persona.agent).maintenance.retiredStopHookCleanup')
    expect(gate.getText(tree)).toContain('removeLegacyReplyHooks(legacyHookPersonas.map(persona => persona[agentProfileFor(persona.agent).agentFolder.settingKey]))')
    const targets: unknown[] = []
    expression<() => void>(`() => { ${selection.getText(tree)} ${gate.getText(tree)} }`, {
      personaConfig: { ...config, personas }, agentProfileFor,
      removeLegacyReplyHooks: (dirs: unknown) => targets.push(dirs),
    })()
    expect(targets).toEqual(kind === 'mixed' ? [[join(dir, 'claude'), undefined]] : kind === 'Claude default' ? [[undefined]] : [])
    assertNoLeak([targets, personas])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/** Run only an actual dependency expression, with isolated bindings, never server main. */
function expression<T>(code: string, bindings: Record<string, unknown>): T {
  bindings = { isSupportedPersona, isRefusedPersona, ...bindings }
  const js = ts.transpileModule(`const callback = (${code});`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
  return new Function(...Object.keys(bindings), `${js}\nreturn callback;`)(...Object.values(bindings)) as T
}

/** Retain line breaks when executing a callback: `return` uses ASI. */
function sourceCallback(factory: string, property: string): string {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === factory) {
      const options = node.arguments[0]
      if (options && ts.isObjectLiteralExpression(options)) for (const member of options.properties) {
        if (ts.isPropertyAssignment(member) && member.name.getText(tree) === property) found.push(member.initializer.getText(tree))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  expect(found).toHaveLength(1)
  return found[0]!
}

/** The start's per-key recovery step, a module-scope function shared with a journal loaded after start. */
const START_RECOVERY_STEP = 'recoverQueueKeyAtStart'

/**
 * main's start recovery loop, located by its call rather than by the other
 * queue-key loops, preceded by the step it runs, transpiled to a function
 * body over its free names.
 */
function startJoinRecoveryLoop(): string {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const loops: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isForOfStatement(node) && node.statement.getText(tree).includes(`${START_RECOVERY_STEP}(`)) loops.push(node.getText(tree))
    ts.forEachChild(node, visit)
  }
  visit(tree)
  expect(loops).toHaveLength(1)
  return ts.transpileModule(`${serverFunction(START_RECOVERY_STEP)}\n${loops[0]!}`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
}

/** Extract the actual module-scope adapter, without importing or starting main. */
function serverFunction(name: string, code = SERVER_CODE): string {
  const tree = ts.createSourceFile('adapter.ts', code, ts.ScriptTarget.Latest, true)
  const functions = tree.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  expect(functions).toHaveLength(1)
  return functions[0]!.getText(tree).replace(/^export /, '')
}

type ShutdownEngineInputs = Pick<DeliveryEngineDeps, 'isUp' | 'isUpForShutdown' | 'isServingForShutdown' | 'isHeld' | 'isConnected'>

/** Full production shutdown and its actual engine admission expressions share
 * the same shutdown flag. Holder overrides can use real lifecycle services. */
function shutdownWiring(bindings: Record<string, unknown>) {
  const optional = [
    'reactHandoff', 'sharedStateReporting', 'unsubscribeSharedStateReporting',
    'membershipScanner', 'channelMembership', 'membershipReadiness', 'reloadController',
    'cronScheduler', 'liveRowSequences', 'unavailableRetry', 'latchRecheckTimers',
    'personaEpisodes', 'threadMemoryReporting', 'oldLifeWaitUnclassifiedErrors',
    'personaInvalidFlagsHold', 'bringUps', 'httpServer', 'replyReminders', 'deliveryReporting',
    'memoryHolds', 'postHolds', 'unsubscribePostHolds', 'deliveryPreparation',
    'deliveryQueue', 'threadMemoryRetries', 'ownPostLookups', 'ownPostJoins',
    'unsubscribeThreadMemory', 'threadMemory', 'threadMemorySeal', 'testMeasurements',
    'unsubscribeTestMeasurements', 'connections',
  ]
  const noop = () => {}
  const props = onlyCallProps('createDeliveryEngines')
  return expression<() => { run(reason: string, exitCode?: number): Promise<void>; isShuttingDown(): boolean; inputs: ShutdownEngineInputs }>(`() => {
    let shuttingDown = false;
    let ${optional.map(name => `${name} = holders.${name}`).join(', ')};
    ${serverFunction('shutdown')}
    return { run: shutdown, isShuttingDown: () => shuttingDown, inputs: {
      ${['isUp', 'isUpForShutdown', 'isServingForShutdown', 'isHeld', 'isConnected'].map(name => `${name}: (${props.get(name)})`).join(',')}
    } };
  }`, {
    refuseAllPendingSessionMappings: noop, stopPermissionPoller: noop, stopHealthCheck: noop,
    disposeAdVersionRecheck: noop, cancelAllRestartTimers: noop,
    UNAVAILABLE_RETRY_STOP_SHUTDOWN: 'shutdown',
    closeOwnRowReads: noop,
    personaDestinationHold: { cancelAll: noop }, stopAllKeepAliveTimers: noop,
    console: { error: noop }, drainPendingSessionResponses: async () => {},
    deliveryClients: undefined,
    setSubmissionInputServices: noop, clearNotConnectedEpisodes: noop,
    clearMcpDeliveryState: noop, setDeliveryLifecycle: noop,
    getAllPendingSessions: () => [], getAllSessions: () => [], closeClient: noop,
    removeServerPortRecord: noop, SERVER_PORT_FILE: 'unused', removePidFile: noop, PID_FILE: 'unused',
    process: { exit: noop },
    isPersonaUp: () => false, clientFor: () => undefined,
    invalidFlagsHold: { isHeld: () => false }, personaKillFailureAlerts: undefined,
    waitsOnKillFailedHold: () => false, isOwnRowOldLifeHeld: () => false, isLiveRowSequenceRunning: () => false,
    getSessionByPersona: () => undefined,
    holders: bindings, ...bindings,
  })()
}

test.each(['SIGTERM', 'SIGINT'])('b.63q %s shutdown awaits draft settling before own-row reads and delivery stop close', async signal => {
  const order: string[] = [], release = Promise.withResolvers<void>()
  const wiring = shutdownWiring({
    deliveryEngines: {
      async settleForShutdown() { order.push('settle'); await release.promise; order.push('settled') },
      async stop() { order.push('engine-stop') },
    },
    deliveryClients: { async close() { order.push('clients-close') } },
    closeOwnRowReads: () => order.push('close-own-row-reads'),
    process: { exit: (code: number) => order.push(`exit:${code}`) },
  })
  const stopping = wiring.run(`received ${signal}`)
  try {
    await createFakeClock().flush()
    expect(order).toEqual(['settle'])
  } finally { release.resolve(); await stopping }
  expect(order).toEqual(['settle', 'settled', 'close-own-row-reads', 'engine-stop', 'clients-close', 'exit:0'])
})

describe('b.63q signal-entry admission through the real bring-up controller', () => {
  const guards = ['not up at entry', 'refused at entry', 'removed at entry', 'latched at entry', 'InvalidFlags held', 'kill-failure held', 'live-row held', 'MCP disconnect', 'Slack disconnect', 'runtime refusal', 'cancelled retry'] as const
  const phases = ['text-to-Enter gap', 'Enter deferred to receipt'] as const
  const matrix = (['SIGTERM', 'SIGINT'] as const).flatMap(signal =>
    (['claude', 'codex'] as const).flatMap(agent => phases.flatMap(phase =>
      (['waiting', 'working through deadline'] as const).map(mode => ({ signal, agent, phase, mode })))))
  const cases = [...matrix, ...guards.flatMap(mode => {
    const agents = ['MCP disconnect', 'Slack disconnect', 'runtime refusal', 'cancelled retry'].includes(mode)
      ? ['claude'] as const : ['claude', 'codex'] as const
    return agents.map(agent => ({ signal: 'SIGTERM' as const, agent, phase: phases[1], mode }))
  })]
  test.each(cases)('$signal $agent $phase: $mode retains entry admission and live guards', async ({ signal, agent, phase, mode }) => {
    let wiring!: ReturnType<typeof shutdownWiring>, h!: EngineHarness
    let signalEntered = false, synchronousStopsDone = false, revivedUp = false, retryGoes = true
    let held: 'InvalidFlags held' | 'kill-failure held' | 'live-row held' | undefined
    const trace: string[] = [], shutdownInfo: string[] = [], readStates: string[] = [], late = Promise.withResolvers<void>()
    let heldRead = false, settlingCalls = 0
    const firstShutdownCall = () => {
      expect(synchronousStopsDone).toBe(true)
      expect(controller.isUp('alpha')).toBe(false)
      expect(up('alpha')).toBe(false)
      expect(conn.clientFor('alpha')).toBeDefined()
      expect(h.p().connected).toBe(true)
    }
    h = await makeEngineHarness({ keys: ['alpha', 'empty'], appendComposerText: true, configuredAgent: agent, row: { agent },
      onShutdownInfo: line => shutdownInfo.push(line),
      isUp: key => wiring.inputs.isUp(key), isUpForShutdown: key => wiring.inputs.isUpForShutdown!(key),
      isServingForShutdown: key => wiring.inputs.isServingForShutdown!(key),
      isHeld: key => wiring.inputs.isHeld(key),
      isConnected: key => wiring.inputs.isConnected(key),
      clientFor: async key => { if (signalEntered) { firstShutdownCall(); trace.push('client') }; return h.client(key) },
      call: async (_key, verb, client, run) => {
        if (signalEntered) {
          firstShutdownCall()
          if (verb !== 'get' && verb !== 'send-keys') throw new Error('unexpected shutdown AD verb')
          trace.push(verb)
          if (verb === 'get') readStates.push(h.p().row.state)
          else expect(readStates.at(-1)).toBe('waiting')
        }
        const result = await run(client)
        if (signalEntered && verb === 'get' && (mode === 'MCP disconnect' || mode === 'Slack disconnect')) {
          heldRead = true; await late.promise
        }
        return result
      },
    })
    const conn = makeConnectionHarness([{ name: 'alpha', agent }], h.root, { files: true })
    let applied: readonly PersonaConfig['personas'][number][] = conn.personas
    const controller = createPersonaBringUpController({ connections: conn.manager, clock: conn.clock, dryRun: false,
      checkConfigDir: () => ({ ok: true }), appliedPersonas: () => applied,
      isShuttingDown: () => wiring.isShuttingDown(),
      launch: async () => {}, log: line => conn.lines.push(line),
    })
    const up = createPersonaUpPredicate(conn.manager, {
      isUp: key => revivedUp || controller.isUp(key), isApplied: key => controller.isApplied(key),
      isEligible: key => applied.some(p => p.key === key && isSupportedPersona(p)),
    })
    const clearHold = (kind: typeof held) => { if (held === kind) held = undefined }
    wiring = shutdownWiring({
      isPersonaUp: up, clientFor: conn.clientFor,
      invalidFlagsHold: { isHeld: () => held === 'InvalidFlags held' },
      personaKillFailureAlerts: { isOpen: () => held === 'kill-failure held' },
      isLiveRowSequenceRunning: () => held === 'live-row held',
      getSessionByPersona: (key: string) => ({ connected: h.p(key).connected }),
      personaInvalidFlagsHold: { forgetAll: () => clearHold('InvalidFlags held') },
      personaEpisodes: { close: () => clearHold('kill-failure held') },
      liveRowSequences: { async close() { clearHold('live-row held') } },
      bringUps: { cancelAll() { controller.cancelAll(); trace.push('bring-ups-cancelled') } },
      stopAllKeepAliveTimers() {
        synchronousStopsDone = true; trace.push('synchronous-stops-done')
        // Cancellation removes holds and can expose replacement state. None
        // of that may admit a draft excluded at signal entry.
        if (mode === 'not up at entry' || mode === 'refused at entry' || mode === 'removed at entry') {
          applied = conn.personas; revivedUp = true
        }
        h.p().latched = false
      },
      closeOwnRowReads: () => { trace.push('own-row-close') },
      deliveryEngines: { ...h.engine,
        settleForShutdown: () => { settlingCalls++; return h.engine.settleForShutdown() },
        stop: async () => { trace.push('engine-stop'); await h.engine.stop() },
      },
      process: { exit: (code: number) => { trace.push(`exit:${code}`) } },
    })
    try {
      await controller.bringUp(conn.p('alpha'), conn.personas)
      expect(controller.isUp('alpha')).toBe(true)
      expect(up('alpha')).toBe(true)
      await h.accept('signal draft\n  exact final line'); await h.accept('successor')
      await h.tick(); await h.tick('empty')
      expect(h.textCalls().map(c => c.params.text)).toEqual(['signal draft\n  exact final line'])
      h.p().row.state = 'working'; h.p().autoReceipt = false
      if (phase === 'Enter deferred to receipt') await h.clock.advance(ENTER_DELAY_MS)
      expect(h.engine.snapshot('alpha')?.e.phase).toBe(phase === 'Enter deferred to receipt' ? 'receipt' : 'enter')
      if (mode === 'not up at entry') { controller.cancel('alpha'); expect(up('alpha')).toBe(false) }
      if (mode === 'refused at entry') applied = conn.personas.map(p => refusePersona(p))
      if (mode === 'removed at entry') applied = []
      if (mode === 'refused at entry' || mode === 'removed at entry') expect(up('alpha')).toBe(false)
      if (mode === 'latched at entry') h.p().latched = true
      if (mode === 'InvalidFlags held' || mode === 'kill-failure held' || mode === 'live-row held') held = mode
      const offset = h.calls.length, emptyCalls = h.calls.filter(c => c.key === 'empty'), started = h.clock.now(), records = h.records()
      signalEntered = true
      const reason = mode === 'runtime refusal' ? 'the runtime version re-check refused the agent-director binary (see startup-errors.log)' : `received ${signal}`
      const exitCode = mode === 'runtime refusal' ? AD_VERSION_RECHECK_STOP_EXIT_CODE : 0
      const stopping = mode === 'cancelled retry'
        ? runWithOwnRowRecoveryScope('alpha', { owner: {}, goes: () => retryGoes }, () => wiring.run(reason, exitCode))
        : wiring.run(reason, exitCode)
      retryGoes = false
      // The whole synchronous cancellation prefix ran before a client/get.
      expect(trace).toEqual(['bring-ups-cancelled', 'synchronous-stops-done'])
      expect(h.calls).toHaveLength(offset)
      expect(controller.isUp('alpha')).toBe(false)
      if (mode === 'not up at entry' || mode === 'refused at entry' || mode === 'removed at entry') expect(up('alpha')).toBe(true)
      else expect(up('alpha')).toBe(false)
      expect(held).toBeUndefined()
      expect(h.p().latched).toBe(false)
      const admitted = mode === 'waiting' || mode === 'working through deadline' || mode === 'MCP disconnect' || mode === 'Slack disconnect' || mode === 'cancelled retry'
      expect(shutdownInfo).toEqual(mode === 'runtime refusal' ? [] : [buildTypedShutdownEntryLine(admitted ? 1 : 0)])
      await h.clock.flush()
      if (mode === 'MCP disconnect' || mode === 'Slack disconnect') {
        expect(heldRead).toBe(true)
        if (mode === 'MCP disconnect') h.p().connected = false
        else { await conn.manager.stop('alpha'); expect(conn.clientFor('alpha')).toBeUndefined() }
        late.resolve()
      }
      if (mode === 'working through deadline') {
        await h.clock.advance(TYPED_SHUTDOWN_SETTLE_MS - 1)
        expect(trace).not.toContain('exit:0')
        expect(h.keyCalls()).toHaveLength(1)
        await h.clock.advance(1)
        expect(h.clock.now() - started).toBe(TYPED_SHUTDOWN_SETTLE_MS)
      } else {
        h.p().row.state = 'waiting'
        await h.clock.advance(DELIVERY_ROW_POLL_MS)
      }
      await stopping
      const delivers = mode === 'waiting' || mode === 'cancelled retry'
      expect(settlingCalls).toBe(mode === 'runtime refusal' ? 0 : 1)
      expect(h.keyCalls().map(c => c.params.text ?? c.params.key)).toEqual(delivers ? ['signal draft\n  exact final line', 'Enter'] : ['signal draft\n  exact final line'])
      expect(h.calls.filter(c => c.key === 'empty')).toEqual(emptyCalls)
      if (delivers) {
        expect(h.calls.slice(offset).map(c => c.verb)).toEqual(phase === 'text-to-Enter gap' ? ['get', 'send-keys'] : ['get', 'get', 'send-keys'])
        expect(h.keyCalls().at(-1)!.params).toEqual({ instance_id: h.p().row.instance_id, key: 'Enter' })
        expect(h.keyCalls().at(-1)!.at).toBeGreaterThanOrEqual(started + (phase === 'text-to-Enter gap' ? ENTER_DELAY_MS : DELIVERY_ROW_POLL_MS))
        expect(trace.indexOf('get')).toBeGreaterThan(trace.indexOf('synchronous-stops-done'))
        expect(trace.indexOf('own-row-close')).toBeGreaterThan(trace.lastIndexOf('send-keys'))
      } else if (mode === 'working through deadline') {
        expect(h.calls.slice(offset).length).toBeGreaterThan(0)
        expect(h.calls.slice(offset).every(c => c.key === 'alpha' && c.verb === 'get')).toBe(true)
        expect(readStates.every(state => state === 'working')).toBe(true)
      } else if (mode !== 'MCP disconnect' && mode !== 'Slack disconnect') expect(h.calls).toHaveLength(offset)
      else expect(h.calls.slice(offset).map(c => c.verb)).toEqual(['get'])
      expect(trace.at(-1)).toBe(`exit:${exitCode}`)
      expect(h.clock.now() - started).toBeLessThanOrEqual(TYPED_SHUTDOWN_SETTLE_MS)
      expect(h.queue.openCount('alpha')).toBe(2)
      expect(h.records()).toEqual(records)
      expect(h.queue.items('alpha').map(item => item.accepted.seq)).toEqual([1, 2])
      expect(h.events.filter(event => event.type === 'delivered' || event.type === 'item-delivered')).toEqual([])
      expect(h.records().filter(r => ['delivered', 'refused', 'abandoned'].includes(r.kind))).toEqual([])
      expect(h.clock.pending()).toEqual([])
      expect(runWithOwnRowRecoveryScope('alpha', { owner: {}, goes: () => retryGoes }, () => ownRowRetryReadGoes('alpha'))).toBe(false)
      expect(h.errors).toEqual([])
    } finally {
      late.resolve()
      try { await h.clock.flush() }
      finally {
        controller.cancelAll()
        try { await conn.manager.stopAll() }
        finally {
          try {
            const slack = conn.stub(conn.p('alpha'))
            assertNoLeak({ lines: conn.lines, results: conn.statuses,
              slack: { calls: slack.calls, callLog: slack.callLog, identity: slack.identity, activity: conn.slack.activity },
              trace, shutdownInfo, calls: h.calls, events: h.events, errors: h.errors,
            })
          } finally { await h.cleanup() }
        }
      }
    }
  })
})

function uninstalledShutdownLatch(clock: ReturnType<typeof createFakeClock>, latch = createConflictLatch({ log() {} })) {
  const episodes = createPersonaEpisodes({ clock, log() {}, sink() {} })
  const service = buildLatchRecheck({ clock, latch,
    episodes, appliedConfig: () => undefined, log() {}, serialize: async (_key, work) => work(),
  })
  return { latch, service, dispose() { service.stopAll(); episodes.close() } }
}

/** Execute main's actual installation statements so the fixture cannot omit
 * the setter or conceal a change to the production startup order. */
function latchStartupStatements() {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const main = tree.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'main')!
  const names = ['buildLatchRecheck', 'bindLatchRecheck', 'setConflictLatch']
  const statements = main.body!.statements.flatMap(statement => {
    const calls = ts.isVariableStatement(statement) ? statement.declarationList.declarations.map(declaration => declaration.initializer)
      : ts.isExpressionStatement(statement) ? [statement.expression] : []
    return calls.flatMap(call => call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) && names.includes(call.expression.text)
      ? [{ name: call.expression.text, at: statement.getStart(tree), code: statement.getText(tree) }] : [])
  })
  expect(statements.map(statement => statement.name).sort()).toEqual([...names].sort())
  return statements
}

function shutdownLatch(clock: ReturnType<typeof createFakeClock>, provisional?: (service: LatchRecheck) => void) {
  setConflictLatch(undefined)
  const latch = createConflictLatch({ log() {} }), episodes = createPersonaEpisodes({ clock, log() {}, sink() {} })
  const service = expression<() => LatchRecheck>(`() => {
    ${latchStartupStatements().map(statement => statement.code).join('\n')}
    return ${constOf('buildLatchRecheck')};
  }`, {
    [constOf('createConflictLatch')]: latch,
    buildLatchRecheck: (input: LatchRecheckInput) => {
      if (provisional) provisional(buildLatchRecheck(input))
      return buildLatchRecheck(input)
    },
    bindLatchRecheck, setConflictLatch,
    SYSTEM_PERSONA_CONNECTION_CLOCK: clock, testTimers: { latchRecheckIntervalMs: LATCH_RECHECK_INTERVAL_MS },
    personaLifecycle: { run: async <T,>(_key: string, work: () => T | Promise<T>) => work() },
    personaConfig: undefined, noticeEpisodes: episodes, console: { error() {} },
    deliveryQueueWake: { wake() {} }, canRelaunch: () => true, backoffIsAtCap: () => false,
    RESTART_FAILURE_CAP: 1, forgetFailures() {},
  })()
  return { latch, service, dispose() { service.stopAll(); episodes.close(); setConflictLatch(undefined) } }
}

describe('b.63q complete shutdown with the real latch service and process read gate', () => {
  test.each(['SIGTERM', 'SIGINT', 'runtime refusal'])('%s cancels ordinary reads before bounded delivery and fully closes afterward', async mode => {
    openOwnRowReads()
    let wiring!: ReturnType<typeof shutdownWiring>, h!: EngineHarness, up = true, readHeld = false
    const release = Promise.withResolvers<void>(), trace: string[] = []
    h = await makeEngineHarness({
      isUp: key => wiring.inputs.isUp(key), isUpForShutdown: key => wiring.inputs.isUpForShutdown!(key),
      isServingForShutdown: key => wiring.inputs.isServingForShutdown!(key), isConnected: key => wiring.inputs.isConnected(key),
      call: async (_key, verb, client, run) => {
        const result = await run(client)
        if (wiring.isShuttingDown()) {
          expect(trace).toContain('latch-stop')
          expect(beginOwnRowRead('ordinary-during-ad-call').current()).toBe(false)
          trace.push(String(verb))
          if (verb === 'get') { readHeld = true; await release.promise }
        }
        return result
      },
    })
    const latch = shutdownLatch(h.clock)
    const oldRead = beginOwnRowRead('ordinary-before-shutdown')
    const qualificationOwner = beginOwnRowRead('unrelated-qualification')
    let cancelledAt: number | undefined, qualificationError: unknown, confirmations = 0
    const qualifying = qualifyOwnRowRead({ state: 'pending', launch_started_at: null }, async () => {
      confirmations++; return { state: 'waiting', launch_started_at: null }
    }, { owner: 'unrelated-qualification', ownership: qualificationOwner, goes: () => true,
      services: { clock: h.clock, effectiveWaitMs: () => TYPED_SHUTDOWN_SETTLE_MS * 10 },
    }).catch(error => { qualificationError = error; cancelledAt = h.clock.now() })
    let newOrdinary!: ReturnType<typeof beginOwnRowRead>, duringShutdown!: ReturnType<typeof beginShutdownOwnRowRead>
    let stopAt: number | undefined, stopMode: Parameters<LatchRecheck['stopAll']>[0], settleCalls = 0, stopping: Promise<void> | undefined
    const mcp = { cwd: h.root, connected: true, transport: { async close() { trace.push('mcp-close') } } }
    wiring = shutdownWiring({
      isPersonaUp: () => up, clientFor: () => ({}), getSessionByPersona: () => mcp,
      bringUps: { cancelAll() { up = false } },
      latchRecheckTimers: { stopAll(options: Parameters<LatchRecheck['stopAll']>[0]) {
        stopMode = options; latch.service.stopAll(options); stopAt = h.clock.now(); trace.push('latch-stop')
        newOrdinary = beginOwnRowRead('ordinary-after-latch-stop')
        duringShutdown = beginShutdownOwnRowRead('shutdown-after-latch-stop')
      } },
      closeOwnRowReads() { closeOwnRowReads(); trace.push('full-read-close') },
      httpServer: { stop() { trace.push('http-close') } },
      getAllSessions: () => [mcp],
      deliveryEngines: { ...h.engine,
        settleForShutdown() { settleCalls++; return h.engine.settleForShutdown() },
        async stop() { trace.push('engine-stop'); await h.engine.stop() },
      },
      deliveryClients: { async close() { trace.push('clients-close') } },
      process: { exit: (code: number) => { trace.push(`exit:${code}`) } },
    })
    try {
      await h.accept('full shutdown draft'); await h.tick(); h.p().autoReceipt = false
      expect(oldRead.current()).toBe(true)
      const offset = h.calls.length, started = h.clock.now(), signal = mode !== 'runtime refusal'
      const reason = signal ? `received ${mode}` : 'the runtime version re-check refused the agent-director binary (see startup-errors.log)'
      const exitCode = signal ? 0 : AD_VERSION_RECHECK_STOP_EXIT_CODE
      stopping = wiring.run(reason, exitCode)
      const atSynchronousStop = { old: oldRead.current(), qualification: qualificationOwner.current(), ordinary: newOrdinary.current(), shutdown: duringShutdown.current() }
      await h.clock.flush()
      expect(atSynchronousStop.old).toBe(false)
      expect(qualificationError).toBeInstanceOf(OwnRowSettleCancelled)
      await qualifying
      if (signal) await h.clock.advance(ENTER_DELAY_MS)
      // Capture the server while its real candidate read is unresolved.
      const whileWaiting = { held: readHeld, ordinary: beginOwnRowRead('while-server-awaits').current(),
        shutdown: duringShutdown.current(), mcp: mcp.connected, trace: [...trace] }
      release.resolve(); await h.clock.flush(); await stopping
      expect(h.keyCalls().map(c => c.params.text ?? c.params.key)).toEqual(signal ? ['full shutdown draft', 'Enter'] : ['full shutdown draft'])
      expect(h.calls.slice(offset).map(c => c.verb)).toEqual(signal ? ['get', 'send-keys'] : [])
      expect(stopMode).toEqual({ allowShutdownDelivery: signal })
      expect(settleCalls).toBe(signal ? 1 : 0)
      expect(atSynchronousStop).toEqual({ old: false, qualification: false, ordinary: false, shutdown: signal })
      expect(stopAt).toBe(started)
      expect(cancelledAt).toBe(started)
      expect(qualificationError).toBeInstanceOf(OwnRowSettleCancelled)
      expect(confirmations).toBe(0)
      if (signal) {
        expect(whileWaiting).toMatchObject({ held: true, ordinary: false, shutdown: true, mcp: true })
        expect(whileWaiting.trace).not.toContain('full-read-close')
        expect(whileWaiting.trace).not.toContain('engine-stop')
        expect(trace.indexOf('full-read-close')).toBeGreaterThan(trace.indexOf('send-keys'))
      }
      for (const close of ['http-close', 'engine-stop', 'clients-close', 'mcp-close']) expect(trace.indexOf(close)).toBeGreaterThan(trace.indexOf('full-read-close'))
      expect(beginOwnRowRead('after-full-close').current()).toBe(false)
      expect(beginShutdownOwnRowRead('after-full-close').current()).toBe(false)
      expect(mcp.connected).toBe(false)
      expect(trace.at(-1)).toBe(`exit:${exitCode}`)
      openOwnRowReads()
      for (const token of [oldRead, qualificationOwner, newOrdinary, duringShutdown]) expect(token.current()).toBe(false)
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(h.records().filter(r => ['delivered', 'abandoned', 'refused'].includes(r.kind))).toEqual([])
      expect(h.clock.pending()).toEqual([])
      assertNoLeak(trace)
    } finally {
      release.resolve(); closeOwnRowReads(); await h.clock.advance(TYPED_SHUTDOWN_SETTLE_MS)
      await stopping; await qualifying; latch.dispose(); await h.cleanup(); openOwnRowReads()
    }
  })

  test.each([undefined, { allowShutdownDelivery: false }])('default/false latch stop fully closes both admissions: %j', options => {
    openOwnRowReads()
    const latch = shutdownLatch(createFakeClock()), old = beginOwnRowRead('before-default-stop')
    try {
      latch.service.stopAll(options)
      expect(old.current()).toBe(false)
      expect(beginOwnRowRead('ordinary-after-default-stop').current()).toBe(false)
      expect(beginShutdownOwnRowRead('shutdown-after-default-stop').current()).toBe(false)
      openOwnRowReads(); expect(old.current()).toBe(false)
    } finally { latch.dispose(); closeOwnRowReads(); openOwnRowReads() }
  })

  test('default stop after quiescence closes reads, but a stale service cannot close its replacement', () => {
    openOwnRowReads()
    const first = uninstalledShutdownLatch(createFakeClock())
    let stale: ReturnType<typeof uninstalledShutdownLatch> | undefined, replacement: ReturnType<typeof uninstalledShutdownLatch> | undefined
    try {
      first.service.stopAll({ allowShutdownDelivery: true })
      const shutdown = beginShutdownOwnRowRead('signal-read')
      expect(shutdown.current()).toBe(true)
      first.service.stopAll()
      expect(shutdown.current()).toBe(false)
      expect(beginShutdownOwnRowRead('after-repeated-stop').current()).toBe(false)
      openOwnRowReads(); expect(shutdown.current()).toBe(false)
      stale = uninstalledShutdownLatch(createFakeClock())
      stale.service.stopAll({ allowShutdownDelivery: true })
      openOwnRowReads()
      replacement = uninstalledShutdownLatch(createFakeClock())
      const ordinary = beginOwnRowRead('replacement-normal'), fresh = beginShutdownOwnRowRead('replacement-shutdown')
      stale.service.stopAll()
      expect(ordinary.current()).toBe(true)
      expect(fresh.current()).toBe(true)
      replacement.service.stopAll()
      expect(ordinary.current()).toBe(false)
      expect(fresh.current()).toBe(false)
    } finally { first.dispose(); stale?.dispose(); replacement?.dispose(); closeOwnRowReads(); openOwnRowReads() }
  })
})

describe('b.63q CR3 production latch installation', () => {
  test('CR3 source order installs before building and binding the read service', () => {
    const steps = latchStartupStatements(), build = steps.find(step => step.name === 'buildLatchRecheck')!, bind = steps.find(step => step.name === 'bindLatchRecheck')!
    expect(steps.map(step => step.name)).toEqual(['setConflictLatch', 'buildLatchRecheck', 'bindLatchRecheck'])
    expect(bind.at).toBeGreaterThan(build.at)
    expect(onlyCallArgs('setConflictLatch')).toEqual([constOf('createConflictLatch')])
    for (const step of steps) {
      expect(atMainTopLevel(SERVER_CODE, step.at)).toBe(true)
      for (const start of latchStartPass()) expect(step.at).toBeLessThan(start)
    }
    expect(indicesOf(/\bawait\b/g, SERVER_CODE.slice(steps[0]!.at, steps.at(-1)!.at))).toEqual([])
  })

  test('production-installed service signal stop followed by default stop closes both read paths', () => {
    const latch = shutdownLatch(createFakeClock()), old = beginOwnRowRead('installed-service-old')
    try {
      latch.service.stopAll({ allowShutdownDelivery: true })
      const refused = beginOwnRowRead('ordinary-during-signal'), worker = beginShutdownOwnRowRead('signal-worker')
      expect(old.current()).toBe(false)
      expect(refused.current()).toBe(false)
      expect(worker.current()).toBe(true)
      latch.service.stopAll()
      expect(worker.current()).toBe(false)
      expect(beginOwnRowRead('ordinary-after-default').current()).toBe(false)
      expect(beginShutdownOwnRowRead('shutdown-after-default').current()).toBe(false)
      openOwnRowReads()
      for (const token of [old, refused, worker]) expect(token.current()).toBe(false)
    } finally { latch.dispose(); closeOwnRowReads(); openOwnRowReads() }
  })

  test.each(['same latch setter', 'undefined reset', 'direct open'])('%s after successful startup cannot restore the retired service', boundary => {
    const latch = shutdownLatch(createFakeClock())
    try {
      latch.service.stopAll({ allowShutdownDelivery: true })
      if (boundary === 'same latch setter') setConflictLatch(latch.latch)
      else if (boundary === 'undefined reset') setConflictLatch(undefined)
      else openOwnRowReads()
      const fresh = beginOwnRowRead('new-composition')
      latch.service.stopAll()
      expect(fresh.current()).toBe(true)
      expect(beginOwnRowRead('new-composition-next').current()).toBe(true)
    } finally { latch.dispose(); closeOwnRowReads(); openOwnRowReads() }
  })

  test.each(['direct open', 'undefined reset', 'signal stopped'])('%s before a pending installation cannot restore the retired service', boundary => {
    setConflictLatch(undefined)
    const latch = uninstalledShutdownLatch(createFakeClock())
    try {
      if (boundary === 'direct open') openOwnRowReads()
      else if (boundary === 'undefined reset') setConflictLatch(undefined)
      else latch.service.stopAll({ allowShutdownDelivery: true })
      bindLatchRecheck(latch.latch, latch.service)
      setConflictLatch(latch.latch)
      const fresh = beginOwnRowRead('after-retired-service-install')
      latch.service.stopAll()
      expect(fresh.current()).toBe(true)
      expect(beginOwnRowRead('after-retired-service-next').current()).toBe(true)
    } finally { latch.dispose(); setConflictLatch(undefined); closeOwnRowReads(); openOwnRowReads() }
  })

  test('only the current matching service binds when two provisional services share a latch', () => {
    let retired!: LatchRecheck
    const current = shutdownLatch(createFakeClock(), service => { retired = service })
    try {
      retired.stopAll({ allowShutdownDelivery: true })
      expect(beginOwnRowRead('ordinary-before-current-stop').current()).toBe(true)
      current.service.stopAll({ allowShutdownDelivery: true })
      const worker = beginShutdownOwnRowRead('current-service-worker')
      expect(beginOwnRowRead('ordinary-after-current-stop').current()).toBe(false)
      expect(worker.current()).toBe(true)
      retired.stopAll()
      expect(worker.current()).toBe(true)
      current.service.stopAll()
      expect(worker.current()).toBe(false)
      expect(beginShutdownOwnRowRead('after-current-default-stop').current()).toBe(false)
    } finally { retired.stopAll(); current.dispose(); closeOwnRowReads(); openOwnRowReads() }
  })

  test('a service built after latch installation cannot regain authority on a later matching setter', () => {
    setConflictLatch(undefined)
    const latch = createConflictLatch({ log() {} })
    setConflictLatch(latch)
    const service = uninstalledShutdownLatch(createFakeClock(), latch)
    try {
      bindLatchRecheck(latch, service.service)
      setConflictLatch(latch)
      const fresh = beginOwnRowRead('later-installation')
      service.service.stopAll({ allowShutdownDelivery: true })
      expect(fresh.current()).toBe(true)
      expect(beginOwnRowRead('later-installation-next').current()).toBe(true)
    } finally { service.dispose(); setConflictLatch(undefined); closeOwnRowReads(); openOwnRowReads() }
  })

  test.each(['direct open', 'nested matching setter'])('CR5 cancellation callback %s cannot restore older service authority', boundary => {
    setConflictLatch(undefined)
    const service = uninstalledShutdownLatch(createFakeClock()), old = beginOwnRowRead({})
    let fresh: ReturnType<typeof beginOwnRowRead> | undefined, callbacks = 0
    const detach = onOwnRowReadCancelled(old, () => {
      callbacks++
      if (boundary === 'direct open') openOwnRowReads()
      else setConflictLatch(service.latch)
      fresh = beginOwnRowRead('nested-composition')
    })
    try {
      setConflictLatch(service.latch)
      expect(callbacks).toBe(1)
      expect(old.current()).toBe(false)
      expect(fresh?.current()).toBe(true)
      service.service.stopAll()
      expect(fresh?.current()).toBe(true)
      service.service.stopAll({ allowShutdownDelivery: true })
      expect(fresh?.current()).toBe(true)
      expect(beginOwnRowRead('nested-composition-next').current()).toBe(true)
    } finally { detach(); service.dispose(); setConflictLatch(undefined); closeOwnRowReads(); openOwnRowReads() }
  })
})

describe('b.63q CR2 service lifetime', () => {
  test('a stale deferred close stays inert after the replacement service quiesces', () => {
    openOwnRowReads()
    const a = uninstalledShutdownLatch(createFakeClock())
    let b: ReturnType<typeof uninstalledShutdownLatch> | undefined
    try {
      a.service.stopAll({ allowShutdownDelivery: true })
      b = uninstalledShutdownLatch(createFakeClock())
      a.service.stopAll() // Inert now must also mean inert after B's stop.
      expect(beginShutdownOwnRowRead('before-b-quiesces').current()).toBe(true)
      b.service.stopAll({ allowShutdownDelivery: true })
      const active = beginShutdownOwnRowRead('newer-service-worker')
      expect(active.current()).toBe(true)
      a.service.stopAll()
      expect(active.current()).toBe(true)
      expect(beginShutdownOwnRowRead('newer-service-next').current()).toBe(true)
      expect(beginOwnRowRead('ordinary-still-refused').current()).toBe(false)
    } finally { a.dispose(); b?.dispose(); setConflictLatch(undefined); closeOwnRowReads(); openOwnRowReads() }
  })

  const reopen = ['setConflictLatch reset', 'direct open'] as const
  const histories = ['after signal stop', 'first default stop', 'first signal stop'] as const
  test.each(reopen.flatMap(boundary => histories.map(history => [boundary, history] as const)))('%s fences an old service\'s %s', (boundary, history) => {
    openOwnRowReads()
    const a = uninstalledShutdownLatch(createFakeClock())
    try {
      if (history === 'after signal stop') a.service.stopAll({ allowShutdownDelivery: true })
      if (boundary === 'setConflictLatch reset') setConflictLatch(undefined)
      else openOwnRowReads()
      const active = beginOwnRowRead('new-composition')
      expect(active.current()).toBe(true)
      if (history === 'first signal stop') a.service.stopAll({ allowShutdownDelivery: true })
      else a.service.stopAll()
      expect(active.current()).toBe(true)
      expect(beginOwnRowRead('new-composition-next').current()).toBe(true)
      expect(beginShutdownOwnRowRead('new-composition-shutdown').current()).toBe(true)
    } finally { a.dispose(); setConflictLatch(undefined); closeOwnRowReads(); openOwnRowReads() }
  })

  test('reopening without a close permanently revokes a current shutdown token', () => {
    openOwnRowReads()
    const a = uninstalledShutdownLatch(createFakeClock())
    let b: ReturnType<typeof uninstalledShutdownLatch> | undefined
    try {
      a.service.stopAll({ allowShutdownDelivery: true })
      const old = beginShutdownOwnRowRead('reused-key')
      expect(old.current()).toBe(true)
      openOwnRowReads() // No intervening full close may supply cancellation.
      expect(old.current()).toBe(false)
      expect(beginOwnRowRead('reused-key').current()).toBe(true)
      b = uninstalledShutdownLatch(createFakeClock())
      b.service.stopAll({ allowShutdownDelivery: true })
      expect(old.current()).toBe(false)
      expect(beginShutdownOwnRowRead('reused-key').current()).toBe(true)
    } finally { a.dispose(); b?.dispose(); setConflictLatch(undefined); closeOwnRowReads(); openOwnRowReads() }
  })

  test('opening a composition cancels ordinary qualification immediately at clock zero', async () => {
    openOwnRowReads()
    const clock = createFakeClock(), old = beginOwnRowRead('ordinary-qualification')
    let cancelledAt: number | undefined, failure: unknown, confirmations = 0
    const pending = qualifyOwnRowRead({ state: 'pending', launch_started_at: null }, async () => {
      confirmations++; return { state: 'waiting', launch_started_at: null }
    }, { owner: 'ordinary-qualification', ownership: old, goes: () => true,
      services: { clock, effectiveWaitMs: () => TYPED_SHUTDOWN_SETTLE_MS * 10 },
    }).catch(error => { cancelledAt = clock.now(); failure = error })
    try {
      expect(clock.pendingCount()).toBe(1)
      openOwnRowReads(); await clock.flush()
      expect(cancelledAt).toBe(0)
      expect(failure).toBeInstanceOf(OwnRowSettleCancelled)
      expect(old.current()).toBe(false)
      expect(confirmations).toBe(0)
      expect(clock.now()).toBe(0)
      expect(clock.pending()).toEqual([])
      expect(beginOwnRowRead('new-composition-reader').current()).toBe(true)
      await pending
    } finally { closeOwnRowReads(); await clock.flush(); await pending; openOwnRowReads() }
  })
})

function serverInitializer(name: string): string {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const declarations = tree.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
    .filter(node => node.name.getText(tree) === name)
  expect(declarations).toHaveLength(1)
  return declarations[0]!.initializer!.getText(tree)
}

function threadMemoryReplay(): string {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const main = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'main') as ts.FunctionDeclaration
  const statements = [...main.body!.statements]
  const replay = statements.findIndex(node => ts.isForOfStatement(node) && node.expression.getText(tree).includes('bufferedThreadMemoryEvents'))
  expect(replay).toBeGreaterThanOrEqual(0)
  expect(statements[replay + 1]!.getText(tree)).toBe('threadMemoryReporting.startupFindings(threadMemorySeal.startupFindings())')
  return statements.slice(replay, replay + 2).map(node => node.getText(tree)).join('\n')
}

type MemoryReporter = ReturnType<typeof createThreadMemoryReporting>
interface MemoryWiringHolders {
  threadMemory?: Pick<ThreadMemoryModule.ThreadMemory, 'outage'> & Partial<Pick<ThreadMemoryModule.ThreadMemory, 'retryRead' | 'flush' | 'retryPendingJoins'>>
  threadMemorySeal?: Pick<ThreadMemorySealModule.ThreadMemorySeal, 'flush' | 'startupFindings'>
  threadMemoryRetries?: ThreadMemoryRetries
  ownPostLookups?: Partial<OwnPostLookupModule.OwnPostLookups>
  reloadController?: { sharedChannels(): unknown }
  memoryHolds?: Pick<MemoryHoldResolver, 'resolve' | 'forget'>
  postHolds?: Pick<PostHoldsModule.PostHoldResolver, 'forget'>
  threadMemoryReporting?: MemoryReporter
  personaEpisodes?: Pick<PersonaEpisodes, 'isClosed' | 'teardownWindowState'>
  shuttingDown?: boolean
  personaConfig?: unknown
  getAppliedPersona?: (key: string) => unknown
}

/** Production ports, call-time holders and replay; no copies of dispatch logic. */
function threadMemoryWiring() {
  const names = ['threadMemory', 'threadMemorySeal', 'threadMemoryRetries', 'ownPostLookups', 'reloadController', 'memoryHolds', 'postHolds', 'threadMemoryReporting', 'personaEpisodes', 'shuttingDown', 'personaConfig', 'getAppliedPersona']
  const retryProps = onlyCallProps('createThreadMemoryRetries')
  return expression<() => {
    memory: (event: ThreadMemoryModule.ThreadMemoryEvent) => void
    seal: (event: ThreadMemorySealModule.ThreadMemorySealEvent) => void
    holds: MemoryReporter['holdsEvent']
    lookup: MemoryReporter['lookupEvent']
    retry: (event: ThreadMemoryRetryEvent) => void
    firstRead: ThreadMemoryRetriesDeps['firstRead']
    canRun(key: string): boolean
    cancel(key: string): void | Promise<void>
    retryDeps(clock: ReturnType<typeof createFakeClock>): ThreadMemoryRetriesDeps
    set(next: MemoryWiringHolders): void
    start(reporting: MemoryReporter, seal: Pick<ThreadMemorySealModule.ThreadMemorySeal, 'startupFindings'>): void
    buffered(): Array<{ source: string; event: { type: string }; outage?: ThreadMemoryModule.ThreadMemoryOutage }>
  }>(`() => {
    let ${names.join(', ')};
    const bufferedThreadMemoryEvents = [];
    ${serverFunction('dispatchThreadMemoryReport')}
    ${serverFunction('threadMemoryEligible')}
    ${serverFunction('threadMemoryWorkAllowed')}
    return {
      memory: (${serverInitializer('threadMemoryEvents')}).emit,
      seal: (${serverInitializer('threadMemorySealEvents')}).emit,
      holds: (${serverInitializer('memoryHoldEvents')}).emit,
      lookup: (${onlyCallProps('createOwnPostLookups').get('onEvent')}),
      retry: (${retryProps.get('onEvent')}),
      firstRead: (${retryProps.get('firstRead')}),
      canRun: threadMemoryWorkAllowed,
      cancel: (${onlyCallProps('createPersonaLifecycle').get('cancelThreadMemory')}),
      retryDeps(SYSTEM_PERSONA_CONNECTION_CLOCK) { return { ${callArguments(SERVER_CODE, onlyCallOf('createThreadMemoryRetries')).trim().slice(1, -1)} } },
      set(next) { ${names.map(name => `if ('${name}' in next) ${name} = next.${name};`).join('\n')} },
      start(reporting, seal) { threadMemoryReporting = reporting; threadMemorySeal = seal; ${threadMemoryReplay()} },
      buffered: () => bufferedThreadMemoryEvents,
    };
  }`, { forgetPersonaState })()
}

/** Preserve shutdown's own awaited statements, including the final result handler. */
function threadMemoryShutdown(bindings: Record<string, unknown>): () => Promise<void> {
  const [start, end] = shutdownBody(SERVER_CODE)
  const tree = ts.createSourceFile('shutdown.ts', SERVER_CODE.slice(start, end), ts.ScriptTarget.Latest, true)
  const statements = tree.statements.map(node => node.getText(tree))
  const first = statements.findIndex(code => code === 'memoryHolds?.stop()')
  const last = statements.findIndex(code => code === 'threadMemoryRetries?.stopSeal()')
  expect(first).toBeGreaterThanOrEqual(0)
  expect(last).toBeGreaterThan(first)
  return expression(`async () => { ${statements.slice(first, last + 1).join('\n')} }`, {
    deliveryPreparation: undefined, deliveryStopping: undefined, remindersStopping: undefined, deliveryClients: undefined,
    setSubmissionInputServices: (services: unknown) => { expect(services).toBeUndefined() },
    setDeliveryLifecycle: (lifecycle: unknown) => { expect(lifecycle).toBeUndefined() },
    reactHandoffDrained: undefined, clearNotConnectedEpisodes: () => {}, buildThreadMemorySealNotSavedLine, ...bindings,
  })
}

/** The production kill-retry clock; renaming it fails the typecheck. */
const KILL_RETRY_PRODUCTION_CLOCK: keyof typeof KillRetryModule = 'KILL_RETRY_SYSTEM_CLOCK'

/** Awaits main itself executes, including branches, excluding stored callbacks. */
function mainExecutionAwaits(): number[] {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const main = tree.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'main')
  expect(main?.body).toBeDefined()
  const offsets: number[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return
    if (ts.isAwaitExpression(node)) offsets.push(node.getStart(tree))
    ts.forEachChild(node, visit)
  }
  visit(main!.body!)
  return offsets
}

/** Offsets of every code call of `name` in server.ts. */
function callsOf(name: string): number[] {
  return indicesOf(new RegExp(`\\b${name}\\s*(?:\\)\\s*)?\\(`, 'g'), SERVER_CODE)
}

/** The offset of the only code call of `name`; fails unless there is exactly one. */
function onlyCallOf(name: string): number {
  const calls = callsOf(name)
  expect(calls).toHaveLength(1)
  return calls[0]!
}

/** The top-level arguments of the only code call of `name` (whitespace collapsed). */
function onlyCallArgs(name: string): string[] {
  return splitTopLevel(onlyCallArguments(SERVER_CODE, name))
}

/**
 * The top-level properties of the object literal passed to the only call of
 * `name`, a spread of a const object merged in (see `spreadConstObject`; an
 * override of a spread member throws).
 */
function onlyCallProps(name: string): Map<string, string> {
  return objectProperties(onlyCallArguments(SERVER_CODE, name), spreadConstObject)
}

/**
 * The object literal a spread `...<name>` in server.ts takes its members
 * from: the one `const <name>(<Type>)? = { … }` declaration, from its `{`.
 * Fails unless there is exactly one.
 */
function spreadConstObject(name: string): string {
  const decls = indicesOf(new RegExp(`\\bconst\\s+${name}(?:\\s*:\\s*\\w+)?\\s*=\\s*\\{`, 'g'), SERVER_CODE)
  expect([name, decls]).toEqual([name, [expect.any(Number)]])
  return SERVER_CODE.slice(SERVER_CODE.indexOf('{', decls[0]!))
}

/** The retry run's gate type, as imported in server.ts. */
const RETRY_RUN_GATE_TYPE = 'RetryRunGateDeps'

function retryRunGate(): { name: string; at: number; start: number; end: number; props: Map<string, string> } {
  const decls = [...SERVER_CODE.matchAll(new RegExp(`\\bconst\\s+(\\w+)\\s*:\\s*${RETRY_RUN_GATE_TYPE}\\s*=\\s*\\{`, 'g'))]
  expect(decls).toHaveLength(1)
  const name = decls[0]![1]!
  declaredOnce(name)
  const at = decls[0]!.index!
  const [start, end] = balancedAfter(SERVER_CODE, at, '{', '}')
  return { name, at, start, end, props: objectProperties(SERVER_CODE.slice(start - 1)) }
}

/** How many of `offsets` lie inside the retry run's gate object (see `retryRunGate`). */
function withinRetryRunGate(offsets: number[]): number {
  const { start, end } = retryRunGate()
  return offsets.filter((offset) => offset > start && offset < end).length
}

/** The name `const <name> = <call>(` binds, for the only such declaration; fails unless there is exactly one. */
function constOf(call: string): string {
  const decls = [...SERVER_CODE.matchAll(new RegExp(`\\bconst\\s+(\\w+)(?:\\s*:\\s*[\\w<>, ]+)?\\s*=\\s*${call}\\s*\\(`, 'g'))]
  expect(decls.map((m) => m[1])).toHaveLength(1)
  return decls[0]![1]!
}

/** `name` is declared exactly once in server.ts (no local shadow, no second instance). */
function declaredOnce(name: string): void {
  expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
}

/** A pattern for the call pattern `call` as the one statement of a `try` whose `catch` swallows (its body empty once comments are stripped). */
function isolated(call: string): string {
  return `try \\{ ${call};? \\} catch(?: \\(\\w+\\))? \\{ \\}`
}

/** The latch's holds binder; renaming it fails the typecheck. */
const BIND_LATCH_HOLDS: keyof typeof ConflictLatchModule = 'bindConflictLatchHolds'
/** The latch's five holds; renaming one fails the typecheck. */
const HOLD_STOP_RETRY: keyof ConflictLatchHolds = 'stopRetryTimer'
const HOLD_END_TMUX: keyof ConflictLatchHolds = 'endTmuxUnresponsive'
const HOLD_END_UNCLASSIFIED: keyof ConflictLatchHolds = 'endUnclassifiedError'
const HOLD_END_SLOW_RECOVERY: keyof ConflictLatchHolds = 'endSlowRecovery'
const HOLD_END_STUCK_LAUNCH: keyof ConflictLatchHolds = 'endStuckLaunch'

/** `(key) => <call>` or `(key) => { <call> }`, `<call>` given `\1` for the parameter, whose name is free. */
function oneKeyArrow(call: string): RegExp {
  return new RegExp(`^\\(?(\\w+)\\)? => (?:\\{ ${call};? \\}|${call})$`)
}

/**
 * the holds object main binds to the latch, as its
 * properties (name → value text). Fails unless the binder is called exactly
 * once, with three arguments (the latch, the holds, the log), and its second
 * is an object literal.
 */
function latchHoldProps(): Map<string, string> {
  const args = onlyCallArgs(BIND_LATCH_HOLDS)
  expect(args).toHaveLength(3)
  expect(args[1]!.startsWith('{')).toBe(true)
  return objectProperties(args[1]!)
}

/** The latch's factory; renaming it fails the typecheck. */
const LATCH_FACTORY: keyof typeof ConflictLatchModule = 'createConflictLatch'

/** The latch re-check's one builder, the session manager's; renaming it fails the typecheck. */
const RECHECK_BUILDER: keyof typeof SessionManagerModule = 'buildLatchRecheck'
/** The latch re-check's binder; renaming it fails the typecheck. */
const RECHECK_BIND: keyof typeof ConflictLatchModule = 'bindLatchRecheck'
/** The clear by hand's binding over the re-check, the `/clear-latch` route's clear; renaming it fails the typecheck. */
const CLEAR_BY_HAND_OF: keyof typeof SessionManagerModule = 'clearByHandOf'
/** The builder's latch input; renaming it fails the typecheck. */
const RECHECK_LATCH: keyof LatchRecheckInput = 'latch'

/** Every path that can launch, and so latch or meet a latched persona: the retry controller's retries, the restart module, the start bring-up and the health check. */
function latchStartPass(): number[] {
  return [
    onlyCallOf('createUnavailableRetryController'),
    onlyCallOf('initRestart'),
    startResolution(SERVER_CODE).bringUpAt,
    onlyCallOf('initHealthCheck'),
  ]
}

/** The reconnect adapter's builder; renaming it fails the typecheck. */
const RECONNECT_ADAPTER: keyof typeof ServerModule = '_buildReconnectSessionAdapter'

/** The restart module's reconnect build; the other build drives deferred reconnects without duplicate prompt notices. */
function onlyReconnectAdapterBuild(): number {
  const builds = indicesOf(new RegExp(`(?<![\\w.$]|function\\s+)${RECONNECT_ADAPTER}\\s*\\(`, 'g'), SERVER_CODE)
  expect(builds).toHaveLength(2)
  const restart = onlyCallOf('initRestart')
  const [open, close] = balancedAfter(SERVER_CODE, restart, '(', ')')
  const inRestart = builds.filter(at => at > open && at < close)
  expect(inRestart).toHaveLength(1)
  return inRestart[0]!
}

/** The top-level arguments of the reconnect adapter's only build (whitespace collapsed). */
function reconnectAdapterArgs(): string[] {
  return splitTopLevel(callArguments(SERVER_CODE, onlyReconnectAdapterBuild()))
}

/** The retry action's in-flight member; renaming it fails the typecheck. */
const RETRY_IN_FLIGHT_MEMBER: keyof FullModeRetryDeps = 'isInFlight'
/** The health check's in-flight member; renaming it fails the typecheck. */
const TICK_IN_FLIGHT_MEMBER: keyof HealthCheckDeps = 'isLaunchInFlight'

/** `text` with every string and template literal blanked (offsets kept), so brackets inside a log line never count. */
function blankLiterals(text: string): string {
  return text.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, (m) => ' '.repeat(m.length))
}

/**
 * The module-scope function `name` in server.ts. Fails unless it is declared
 * exactly once (no local shadow, no second declaration), as a plain
 * `function <name>(…)` starting a line of its own (so in no other function or
 * block) outside main(). Returns its declaration's offset, its parameters'
 * names, and its body as [start, end) and as text.
 */
function moduleFunction(name: string): { at: number; params: string[]; start: number; end: number; body: string } {
  declaredOnce(name)
  const decls = indicesOf(new RegExp(`^function\\s+${name}\\s*\\(`, 'gm'), SERVER_CODE)
  expect(decls).toHaveLength(1)
  const at = decls[0]!
  expect(insideMain(at)).toBe(false)
  const [paramsStart, paramsEnd] = balancedAfter(SERVER_CODE, at, '(', ')')
  const params = splitTopLevel(SERVER_CODE.slice(paramsStart, paramsEnd)).map((p) => p.match(/^(\w+)/)![1]!)
  const [start, end] = balancedAfter(SERVER_CODE, paramsEnd + 1, '{', '}')
  return { at, params, start, end, body: SERVER_CODE.slice(start, end) }
}

/** The one production session-disconnect handler: private to server.ts, so named by string. */
const DISCONNECT_HANDLER = 'restartDisconnectedPersona'

/** The `tmux-unavailable` retry check's deps type, as imported above. */
const CHECK_DEPS_TYPE = 'TmuxUnavailableRetryDeps'
/** The check's latched and in-flight members; renaming one fails the typecheck. */
const CHECK_LATCHED: keyof TmuxUnavailableRetryDeps = 'isLatched'
const CHECK_IN_FLIGHT: keyof TmuxUnavailableRetryDeps = 'isWorkInFlight'

/**
 * the production deps of the `tmux-unavailable` retry check,
 * the one module-scope `const <name>: TmuxUnavailableRetryDeps = { … }`
 * outside main(), declared once (no second set). Returns its name, its
 * object literal's [start, end) (braces excluded) and its properties.
 */
function retryCheckDeps(): { name: string; start: number; end: number; props: Map<string, string> } {
  const decls = [...SERVER_CODE.matchAll(new RegExp(`^const\\s+(\\w+)\\s*:\\s*${CHECK_DEPS_TYPE}\\s*=\\s*\\{`, 'gm'))]
  expect(decls).toHaveLength(1)
  const name = decls[0]![1]!
  declaredOnce(name)
  expect(insideMain(decls[0]!.index!)).toBe(false)
  const [start, end] = balancedAfter(SERVER_CODE, decls[0]!.index!, '{', '}')
  return { name, start, end, props: objectProperties(SERVER_CODE.slice(start - 1)) }
}

/** [start, end) of the body of server.ts's one module-scope `export function <name>(…)`, braces excluded. */
function exportedFunctionBody(name: string): [number, number] {
  const decls = indicesOf(new RegExp(`^export\\s+function\\s+${name}\\s*\\(`, 'gm'), SERVER_CODE)
  expect(decls).toHaveLength(1)
  const paramsEnd = balancedAfter(SERVER_CODE, decls[0]!, '(', ')')[1]
  return balancedAfter(SERVER_CODE, paramsEnd + 1, '{', '}')
}

/** server.ts's one ENVIRONMENT arm path: private to server.ts, so named by string. */
const ENVIRONMENT_ARM = 'armEnvironmentRetryTimer'

/** The retry controller's one module-scope handle (assigned only the one controller, once, in main(); pinned in the controller's describe). */
function retryHandle(): string {
  return SERVER_CODE.match(/^let\s+(\w+)\s*:\s*UnavailableRetryController\s*\|\s*undefined\s*$/m)![1]!
}

/** How many of `offsets` lie inside the parentheses of the call (or the declaration's parameter list) at `at`. */
function withinCall(offsets: number[], at: number): number {
  const [open, close] = balancedAfter(SERVER_CODE, at, '(', ')')
  return offsets.filter((offset) => offset > open && offset < close).length
}

/** The session manager's launch-in-flight query; renaming it fails the typecheck. */
const LAUNCH_IN_FLIGHT: keyof typeof SessionManagerModule = 'isLaunchInFlight'

/** The session manager's live-row sequence running query; renaming it fails the typecheck. */
const SEQUENCE_RUNNING: keyof typeof SessionManagerModule = 'isLiveRowSequenceRunning'
/** The session manager's "which work blocks a retry" query; renaming it fails the typecheck. */
const RETRY_BLOCK_CAUSE: keyof typeof SessionManagerModule = 'personaRetryBlockCause'
/** The retry action's cause member (the again-reason and skip line name the cause); renaming it fails the typecheck. */
const RETRY_BLOCK_CAUSE_MEMBER: keyof FullModeRetryDeps = 'retryBlockCause'

function inFlightBindings(): { retryBlocked: string; workInFlight: string } {
  for (const query of [LAUNCH_IN_FLIGHT, RETRY_BLOCK_CAUSE]) {
    expect([query, importSource(SERVER_CODE, query)]).toEqual([query, './session-manager.ts'])
    expect([query, indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${query}\\b`, 'g'), SERVER_CODE)]).toEqual([query, []])
  }

  // "Blocks a retry": the retry action's binding.
  const retryBlocked = onlyCallProps('createFullModeRetryAction').get(RETRY_IN_FLIGHT_MEMBER)
  expect(retryBlocked).toMatch(/^\w+$/)
  expect(importSource(SERVER_CODE, retryBlocked!)).toBeUndefined()
  const narrow = moduleFunction(retryBlocked!)
  expect(narrow.params).toHaveLength(1)
  expect(narrow.body.replace(/\s+/g, ' ').trim()).toBe(`return ${RETRY_BLOCK_CAUSE}(${narrow.params[0]}) !== undefined`)
  // No second narrow predicate: this is server.ts's only declared function or
  // const/let/var arrow whose body starts by calling isLaunchInFlight or the
  // cause query with its own key, so none can block a retry on a launch alone
  // while a sequence or an old-life wait step runs. (The persona routing's

  //.)
  const narrowCall = `(?:${LAUNCH_IN_FLIGHT}|${RETRY_BLOCK_CAUSE})\\(\\s*\\1\\s*\\)`
  const wrappers = [
    ...indicesOf(new RegExp(`\\bfunction\\s+\\w+\\s*\\(\\s*(\\w+)(?:\\s*:\\s*string)?\\s*\\)(?:\\s*:\\s*boolean)?\\s*\\{\\s*return\\s+${narrowCall}`, 'g'), SERVER_CODE),
    ...indicesOf(new RegExp(`\\b(?:const|let|var)\\s+\\w+(?:\\s*:[^=\\n]+)?\\s*=\\s*\\(?\\s*(\\w+)(?:\\s*:\\s*string)?\\s*\\)?(?:\\s*:\\s*boolean)?\\s*=>\\s*\\{?\\s*(?:return\\s+)?${narrowCall}`, 'g'), SERVER_CODE),
  ]
  expect(wrappers).toEqual([narrow.at])
  // The cause query: its import, the narrow one's body, the retry action's
  // cause member (bare), so the again-reason names what blocked the retry,
  // and the hold's version-changed listener's retry (its 4th argument, so a
  // skip line there names the cause too).
  const causeNamed = indicesOf(new RegExp(`\\b${RETRY_BLOCK_CAUSE}\\b`, 'g'), SERVER_CODE)
  expect(causeNamed).toHaveLength(4)
  expect(causeNamed.filter((offset) => offset > narrow.start && offset < narrow.end)).toHaveLength(1)
  expect(onlyCallProps('createFullModeRetryAction').get(RETRY_BLOCK_CAUSE_MEMBER)).toBe(RETRY_BLOCK_CAUSE)
  expect(withinCall(causeNamed, onlyCallOf('createFullModeRetryAction'))).toBe(1)
  expect(withinCall(causeNamed, onlyCallOf('onAdVersionChanged'))).toBe(1)

  // "In flight for P": the health tick's binding, built from the narrow one.
  const workInFlight = onlyCallProps('initHealthCheck').get(TICK_IN_FLIGHT_MEMBER)
  expect(workInFlight).toMatch(/^\w+$/)
  expect(workInFlight).not.toBe(retryBlocked)
  expect(importSource(SERVER_CODE, workInFlight!)).toBeUndefined()
  const broad = moduleFunction(workInFlight!)
  expect(broad.params).toHaveLength(1)
  const key = broad.params[0]!
  expect(broad.body.replace(/\s+/g, ' ').trim()).toBe(`return ${retryBlocked}(${key})`)

  // The narrow one: its declaration, the retry action, the broad one's body
  // and the hold's version-changed listener.
  const narrowNamed = indicesOf(new RegExp(`\\b${retryBlocked}\\b`, 'g'), SERVER_CODE)
  expect(narrowNamed).toHaveLength(4)
  expect(narrowNamed[0]).toBe(SERVER_CODE.indexOf(retryBlocked!, narrow.at))
  expect(withinCall(narrowNamed, onlyCallOf('createFullModeRetryAction'))).toBe(1)
  expect(narrowNamed.filter((offset) => offset > broad.start && offset < broad.end)).toHaveLength(1)
  expect(withinCall(narrowNamed, onlyCallOf('onAdVersionChanged'))).toBe(1)

  // The broad one: its declaration, the health tick, the retry check's deps
  // and the persona routing's read gate, once each, and nowhere else.
  const broadNamed = indicesOf(new RegExp(`\\b${workInFlight}\\b`, 'g'), SERVER_CODE)
  expect(broadNamed).toHaveLength(4)
  expect(broadNamed[0]).toBe(SERVER_CODE.indexOf(workInFlight!, broad.at))
  expect(withinCall(broadNamed, onlyCallOf('initHealthCheck'))).toBe(1)
  const check = retryCheckDeps()
  expect(check.props.get(CHECK_IN_FLIGHT)).toBe(workInFlight)
  expect(broadNamed.filter((offset) => offset > check.start && offset < check.end)).toHaveLength(1)
  expect(onlyCallProps('createPersonaRouting').get(ROUTING_WORK_IN_FLIGHT)).toBe(workInFlight)
  expect(withinCall(broadNamed, onlyCallOf('createPersonaRouting'))).toBe(1)
  return { retryBlocked: retryBlocked!, workInFlight: workInFlight! }
}

/** Offsets of every plain assignment to `name` (`name = …`, not `==`, not a declaration or property). */
function assignmentsTo(name: string): Array<{ at: number; value: string }> {
  return [...SERVER_CODE.matchAll(new RegExp(`(?<![\\w.$]|(?:let|const|var)\\s+)${name}\\s*=(?![=>])\\s*([^\\n;]*)`, 'g'))]
    .map((m) => ({ at: m.index!, value: m[1]!.trim() }))
}

/** Whether `offset` lies inside main()'s body in server.ts. */
function insideMain(offset: number): boolean {
  return insideMainOf(SERVER_CODE, offset)
}

/** The persona routing's read-gate in-flight member; renaming it fails the typecheck. */
const ROUTING_WORK_IN_FLIGHT: keyof PersonaRoutingDeps = 'isWorkInFlight'
/** The persona routing's lost-message row read; renaming it fails the typecheck. */
const ROUTING_ROW_READ: keyof PersonaRoutingDeps = 'readRowLiveness'

/** The persona routing's latched member; renaming it fails the typecheck. */
const ROUTING_LATCHED: keyof PersonaRoutingDeps = 'isLatched'
/** The persona routing's `tmux-unresponsive` member; renaming it fails the typecheck. */
const ROUTING_TMUX_UNRESPONSIVE: keyof PersonaRoutingDeps = 'isTmuxUnresponsive'
/** The persona routing's own-message intake hook; renaming it fails the typecheck. */
const ROUTING_OWN_MESSAGE: keyof PersonaRoutingDeps = 'onOwnMessage'
/** The persona routing's per-persona Reactions In Force lookup; renaming it fails the typecheck. */
const ROUTING_REACTIONS: keyof PersonaRoutingDeps = 'reactionsInForce'

/**
 * the module-scope holder through which the persona routing's
 * `member` reads `query` on one instance main() builds, at call time. The
 * routing is built at module scope, before main() builds the instance, so the
 * member must read the holder at each call:
 * `(key) => <holder>?.<query>(key) ?? false` (or `=== true`). Fails unless
 * the member has that form; the holder is a module-scope `let` declared once
 * with no initializer (no copy taken at import); it is assigned exactly once,
 * in main()'s own statement list, the bare name `instance` (the one instance,
 * never a second one), after that instance is built and before the start
 * bring-up (the first time a persona can connect and lose a message); and it
 * is named nowhere else (its declaration, that assignment and the member),
 * but once in each member in `checkReaders` of the `tmux-unavailable` retry
 * check's production deps (see retryCheckDeps), each the same call-time
 * query for its own parameter, `(key) => <holder>?.<query>(key) === true`
 * (the latch's: the check's `isLatched`, which the session-disconnect handler
 * and the routing's arm ask), and once inside each
 * range of `alsoIn` ([start, end) offsets; the `ErrInvalidFlags` hold's:
 * shutdown's body, whose forget-all reads it). With `orCall`
 * (a call name), the member is that read `|| <orCall>(key)` instead, both
 * halves for the member's own parameter (the kill-failed member's old-life
 * half). Returns the holder's name and the [start, end) of its
 * assignment.
 */
function routingHolder(
  member: keyof PersonaRoutingDeps,
  query: string,
  instance: string,
  checkReaders: Array<keyof TmuxUnavailableRetryDeps> = [],
  alsoIn: Array<readonly [number, number]> = [],
  orCall?: string,
): { holder: string; at: number; end: number } {
  const binding = onlyCallProps('createPersonaRouting').get(member)
  expect(binding).toBeDefined()
  const tail = orCall === undefined ? '' : ` \\|\\| ${orCall}\\(\\1\\)`
  const form = binding!.match(new RegExp(`^\\(?(\\w+)\\)? => (\\w+)\\?\\.${query}\\(\\1\\) (?:\\?\\? false|=== true)${tail}$`))
  expect(form).not.toBeNull()
  const holder = form![2]!

  declaredOnce(holder)
  const decls = [...SERVER_CODE.matchAll(new RegExp(`^let\\s+${holder}\\s*:[^=\\n]+$`, 'gm'))]
  expect(decls).toHaveLength(1)
  expect(insideMain(decls[0]!.index!)).toBe(false)

  const assigned = [...SERVER_CODE.matchAll(new RegExp(`(?<![\\w.$]|(?:let|const|var)\\s+)${holder}\\s*=(?![=>])\\s*([^\\n;]*)`, 'g'))]
  expect(assigned.map((m) => m[1]!.trim())).toEqual([instance])
  const at = assigned[0]!.index!
  expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
  const built = SERVER_CODE.search(new RegExp(`\\bconst\\s+${instance}\\s*=`))
  expect(built).toBeGreaterThan(-1)
  expect(at).toBeGreaterThan(built)
  expect(at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)

  const named = indicesOf(new RegExp(`\\b${holder}\\b`, 'g'), SERVER_CODE)
  if (checkReaders.length > 0) {
    const check = retryCheckDeps()
    for (const reader of checkReaders) {
      expect([reader, check.props.get(reader)]).toEqual([reader, expect.stringMatching(new RegExp(`^\\(?(\\w+)\\)? => ${holder}\\?\\.${query}\\(\\1\\) === true$`))])
    }
    expect(named.filter((offset) => offset > check.start && offset < check.end)).toHaveLength(checkReaders.length)
  }
  for (const [start, end] of alsoIn) expect(named.filter((offset) => offset > start && offset < end)).toHaveLength(1)
  const engineReads = indicesOf(new RegExp(`\\b${holder}\\?\\.${query}\\s*\\(`, 'g'), SERVER_CODE).filter(at => withinCall([at], onlyCallOf('createDeliveryEngines')) === 1)
  expect(engineReads).toHaveLength(query === 'isOpen' ? 1 : 0)
  const reportingReads = named.filter(at => withinCall([at], onlyCallOf('createDeliveryReporting')) === 1)
  expect(reportingReads).toHaveLength(query === 'isOpen' ? 1 : 0)
  const reminderReads = named.filter(at => withinCall([at], onlyCallOf('createReplyReminders')) === 1)
  expect(reminderReads).toHaveLength(query === 'isOpen' ? 1 : 0)
  expect(named).toHaveLength(3 + checkReaders.length + alsoIn.length + engineReads.length + reportingReads.length + reminderReads.length)
  return { holder, at, end: at + assigned[0]![0].length }
}

/** Every `.ts` file under src/, as [repo-relative path, source text]. */
function srcFiles(dir = SRC_DIR): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...srcFiles(full))
    else if (full.endsWith('.ts')) out.push([`src/${relative(SRC_DIR, full)}`, readFileSync(full, 'utf-8')])
  }
  return out
}

// ---------------------------------------------------------------------------
// Static audit: no module-scope Slack client or token read
// ---------------------------------------------------------------------------

describe('server.ts builds no Slack client and reads no token itself', () => {
  test.each(['loadTokens', 'SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN', 'MCP_HOST', 'MCP_PORT', 'routingConfig'])(
    'server.ts code never names %s',
    (name) => {
      expect(indicesOf(new RegExp(`\\b${name}\\b`, 'g'), SERVER_CODE)).toEqual([])
    },
  )

  test('constructs no WebClient or SocketModeClient and imports Slack library types only', () => {
    expect(indicesOf(/\bnew\s+(?:WebClient|SocketModeClient)\b/g, SERVER_CODE)).toEqual([])
    // A static import of a Slack package must be `import type`; `[^'"]` keeps
    // a match inside one import statement.
    const valueImports = [...SERVER_CODE.matchAll(/\bimport\s+(type\s+)?[^'"]*?\bfrom\s*['"](@slack\/[\w-]+)['"]/g)]
      .filter((m) => m[1] === undefined)
      .map((m) => m[2])
    expect(valueImports).toEqual([])
    expect(indicesOf(/\b(?:import|require)\s*\(\s*['"]@slack\//g, SERVER_CODE)).toEqual([])
  })

  test('builds the persona connection manager once, inside main()', () => {
    expect(insideMain(onlyCallOf('createPersonaConnectionManager'))).toBe(true)
  })

  test('no file under src/ other than cli.ts names a token variable', () => {
    const offenders = srcFiles()
      .filter(([path]) => path !== 'src/cli.ts')
      .filter(([, source]) => /\bSLACK_(?:BOT|APP)_TOKEN\b/.test(stripComments(source)))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })

  test('no file under src/ references the deleted route→persona adapter module', () => {
    expect(existsSync(join(SRC_DIR, 'route-persona-adapter.ts'))).toBe(false)
    const offenders = srcFiles()
      .filter(([, source]) => /route-persona-adapter/.test(source))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Static audit: the start resolution
// ---------------------------------------------------------------------------

describe('main() resolves the start through the reload controller and exits on a refused start', () => {
  test('imports createReloadController and reloadFilePaths from the reload module, and neither the start loader nor a route loader from the config module', () => {
    expect(SERVER_CODE).toMatch(
      /import\s*\{[^}]*\bcreateReloadController\b[^}]*\}\s*from\s*['"]\.\/reload\.ts['"]/,
    )
    expect(SERVER_CODE).toMatch(/import\s*\{[^}]*\breloadFilePaths\b[^}]*\}\s*from\s*['"]\.\/reload\.ts['"]/)
    const configImports = [...SERVER_CODE.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]\.\/config\.ts['"]/g)]
    expect(configImports).toHaveLength(1)
    const names = configImports[0]![1]!.split(',').map((n) => n.trim().replace(/^type\s+/, ''))
    // The start never reads the config file around the controller.
    for (const loader of ['loadStartPersonaConfig', 'loadPersonaConfig', 'parsePersonaConfigBytes', 'readPersonaConfigBytes']) {
      expect(names).not.toContain(loader)
      expect(callsOf(loader)).toEqual([])
    }
    for (const routeName of ['loadConfig', 'resolveConfig', 'applyDefaults', 'validateConfig']) {
      expect(names).not.toContain(routeName)
    }
    // No route type either (the removed route config types all contained "Rout").
    expect(names.filter((n) => /rout/i.test(n))).toEqual([])
  })

  test('builds the controller once, inside main(), over CONFIG_PATH\'s reload files (the server config path), and resolves the start once', () => {
    expect(SERVER_CODE).toMatch(/\bconst\s+CONFIG_PATH\s*=\s*resolveServerConfigPath\s*\(\s*\)/)
    // startResolution pins one resolveStart and one runStartBringUp, both
    // called on this controller.
    const { createAt, resolveAt } = startResolution(SERVER_CODE)
    expect(onlyCallOf('createReloadController')).toBe(createAt)
    expect(insideMain(createAt)).toBe(true)
    expect(insideMain(resolveAt)).toBe(true)
    expect(onlyCallProps('createReloadController').get('paths')).toBe('reloadFilePaths(CONFIG_PATH)')
  })

  test('a refused start exits 1 right after the resolution, before the applied config is set; on the start path the outcome\'s config is the only applied config, and nothing re-reads the config file into it', () => {
    const { controller, outcome, loaded, resolveAt, assignAt, bringUpAt } = startResolution(SERVER_CODE)
    // `const <outcome> = <controller>.resolveStart()`, then the refusal exit as
    // the whole `if`, then `<loaded> = <outcome>.config`: nothing in between.
    const sequence = new RegExp(
      `\\bconst\\s+${outcome}\\s*=\\s*${controller}\\s*\\.\\s*resolveStart\\s*\\(\\s*\\)\\s*;?\\s*` +
        `if\\s*\\(\\s*${outcome}\\s*\\.\\s*kind\\s*===\\s*'refused'\\s*\\)\\s*\\{?\\s*process\\s*\\.\\s*exit\\s*\\(\\s*1\\s*\\)\\s*;?\\s*\\}?\\s*` +
        `${loaded}\\s*=\\s*${outcome}\\s*\\.\\s*config\\b`,
      'g',
    )
    expect(indicesOf(sequence, SERVER_CODE)).toHaveLength(1)
    // The start path, from the resolution to the start bring-up request (where
    // every start pass reads the applied config), assigns it from the outcome
    // once. A later assignment outside that window (a confirmed apply,
    // ) is not the start's.
    const assigns = assignmentsTo(loaded)
    expect(assigns.filter(({ at }) => at > resolveAt && at < bringUpAt).map(({ at }) => at)).toEqual([assignAt])
    // No assignment anywhere reads the config file (the import test above
    // also bans every config loader from server.ts).
    for (const { value } of assigns) {
      expect(value).not.toMatch(/\bCONFIG_PATH\b|\breadFileSync\b|\b(?:load|parse|read)\w*Config\w*\s*\(/)
    }
  })

  test('the start resolution comes AFTER the PID check, so a duplicate start never writes the record', () => {
    const { resolveAt } = startResolution(SERVER_CODE)
    expect(resolveAt).toBeGreaterThan(onlyCallOf('checkPidConflict'))
  })

  test.each([
    ['the PID file', 'writePidFile'],
    ['the template install', 'installSlackChannelBotTemplate'],
    ['the connection manager', 'createPersonaConnectionManager'],
    ['Bun.serve', 'Bun\\.serve'],
    ['the per-persona bring-up', 'runStartBringUp'],
  ])('sets the applied config BEFORE %s', (_label, anchor) => {
    const { assignAt } = startResolution(SERVER_CODE)
    const later = callsOf(anchor)
    expect(later.length).toBeGreaterThan(0)
    for (const at of later) expect(assignAt).toBeLessThan(at)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the unhandledRejection handler
// ---------------------------------------------------------------------------

describe('main() installs the unhandledRejection handler before any persona connects', () => {
  const INSTALL = /\bprocess\.on\s*\(\s*['"]unhandledRejection['"]\s*,\s*createUnhandledRejectionHandler\s*\(/g

  test('installs createUnhandledRejectionHandler from the connection-errors module, once, inside main() and never at module scope', () => {
    expect(SERVER_CODE).toMatch(
      /import\s*\{[^}]*\bcreateUnhandledRejectionHandler\b[^}]*\}\s*from\s*['"]\.\/persona-connection-errors\.ts['"]/,
    )
    const installs = indicesOf(INSTALL, SERVER_CODE)
    expect(installs).toHaveLength(1)
    // Any other mention of the event (a second install in another form) must
    // also sit inside main().
    for (const at of indicesOf(/['"]unhandledRejection['"]/g, SERVER_CODE)) expect(insideMain(at)).toBe(true)
  })

  test.each([
    ['the connection manager is built', 'createPersonaConnectionManager'],
    ['the per-persona bring-up (the start bring-up request)', 'runStartBringUp'],
  ])('installs it BEFORE %s', (_label, anchor) => {
    const [install] = indicesOf(INSTALL, SERVER_CODE)
    expect(install).toBeDefined()
    expect(install!).toBeLessThan(onlyCallOf(anchor))
  })
})

// ---------------------------------------------------------------------------
// Static audit: the agent-director startup gate runs first
// ---------------------------------------------------------------------------

describe('main() runs the agent-director startup gate before any other work, always with the Phase 1 floor', () => {
  /** The gate's floor-exempt option; typed against the gate's options, so a rename fails the typecheck. */
  const FLOOR_EXEMPT_OPTION: keyof StartupGateOptions = 'skipPhase1Floor'

  /** Offset of the only `runAgentDirectorStartupGate(` call; fails unless there is exactly one. */
  const gateCall = (): number => onlyCallOf('runAgentDirectorStartupGate')

  test('imports runAgentDirectorStartupGate from the startup module and calls it exactly once, awaited, in main()\'s own statement list, with no argument', () => {
    expect(importSource(SERVER_CODE, 'runAgentDirectorStartupGate')).toBe('./agent-director-startup.ts')
    const at = gateCall()
    const awaitAt = SERVER_CODE.slice(0, at).search(/\bawait\s+$/)
    expect(awaitAt).toBeGreaterThanOrEqual(0)
    expect(atMainTopLevel(SERVER_CODE, awaitAt)).toBe(true)
    expect(onlyCallArguments(SERVER_CODE, 'runAgentDirectorStartupGate').trim()).toBe('')
  })

  test('server.ts never names the floor-exempt option and never calls runStartupGate, so the server\'s start always runs the Phase 1 floor', () => {
    expect(indicesOf(new RegExp(`\\b${FLOOR_EXEMPT_OPTION}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(callsOf('runStartupGate')).toEqual([])
  })

  test.each([
    ['the PID check', 'checkPidConflict'],
    ['the start resolution', 'resolveStart'],
    ['the connection manager', 'createPersonaConnectionManager'],
    ['Bun.serve', 'Bun\\.serve'],
    ['the start bring-up', 'runStartBringUp'],
  ])('calls it BEFORE %s', (_label, anchor) => {
    const later = callsOf(anchor)
    expect(later.length).toBeGreaterThan(0)
    for (const at of later) expect(gateCall()).toBeLessThan(at)
  })

  test('inside main(), only the state-directory migration and its stop, the state and inbox directory creations and the unhandledRejection handler install come before it', () => {
    const [mainStart] = mainBody(SERVER_CODE)
    // The gate statement starts at its `await`, or at a single
    // `const <name> = ` that binds the gate's result ( reads its `adVersion`
    // for the runtime re-check). Only that binding is admitted: any other code
    // before the gate is still left in `before` and fails the check below.
    const gateStatement = SERVER_CODE.slice(0, gateCall()).search(/(?:\bconst\s+[A-Za-z_$][\w$]*\s*=\s*)?\bawait\s+$/)
    const before = SERVER_CODE.slice(mainStart, gateStatement)
    // Cut out each expected statement: every `mkdirSync(…)` call and the
    // guarded install `if (!unhandledRejectionHandlerInstalled) { … }`.
    const cuts: Array<[number, number]> = []
    const dirs: string[] = []
    // the state-directory migration statement and the `if` that stops
    // the start when it could not make the move safe (pinned in full by the
    // describe below).
    const migrations = indicesOf(/\bconst\s+stateDirMigration\s*=\s*migrateStateDirAtStart\s*\(/g, before)
    expect(migrations).toHaveLength(1)
    const [migrationArgsStart, migrationArgsEnd] = balancedAfter(before, migrations[0]!, '(', ')')
    expect(migrationArgsStart).toBeLessThan(migrationArgsEnd)
    cuts.push([migrations[0]!, migrationArgsEnd + 1])
    const stops = indicesOf(/\bif\s*\(\s*stateDirMigration\.paths\s*!==\s*undefined\b/g, before)
    expect(stops).toHaveLength(1)
    const [, stopEnd] = balancedAfter(before, stops[0]!, '{', '}')
    cuts.push([stops[0]!, stopEnd + 1])
    for (const at of indicesOf(/\bmkdirSync\s*\(/g, before)) {
      const [argsStart, argsEnd] = balancedAfter(before, at, '(', ')')
      dirs.push(splitTopLevel(before.slice(argsStart, argsEnd))[0]!)
      cuts.push([at, argsEnd + 1])
    }
    // the migration's outcome kind and the one-line `if` that repoints
    // the console redirect at the new directory's server.log (pinned below).
    for (const statement of [/\bconst\s+migrationKind\s*=/g, /\bif\s*\(\s*migrationKind\b/g]) {
      const found = indicesOf(statement, before)
      expect(found).toHaveLength(1)
      const lineEnd = before.indexOf('\n', found[0]!)
      cuts.push([found[0]!, lineEnd < 0 ? before.length : lineEnd])
    }
    const guards = indicesOf(/\bif\s*\(\s*!\s*unhandledRejectionHandlerInstalled\s*\)\s*\{/g, before)
    expect(guards).toHaveLength(1)
    const [, guardEnd] = balancedAfter(before, guards[0]!, '{', '}')
    const guardBlock = before.slice(guards[0]!, guardEnd + 1)
    expect(indicesOf(/\bprocess\.on\s*\(\s*['"]unhandledRejection['"]\s*,\s*createUnhandledRejectionHandler\s*\(/g, guardBlock)).toHaveLength(1)
    cuts.push([guards[0]!, guardEnd + 1])

    expect(dirs.sort()).toEqual(['INBOX_DIR', 'STATE_DIR'])
    const rest = cuts
      .sort((a, b) => b[0] - a[0])
      .reduce((text, [from, to]) => text.slice(0, from) + text.slice(to), before)
    expect(rest.replace(/[\s;]/g, '')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Static audit: the state-directory migration runs first
//
// What the migration does with each state of the old and new directories is
// driven through its real module in tests/state-dir-migration.test.ts. What
// only server.ts holds is WHERE it runs: before the state directory is made
// and so before anything reads or writes it, and what the start does when the
// migration says it could not make the move safe.
// ---------------------------------------------------------------------------

describe('main() migrates the state directory before anything reads or writes it', () => {
  /** Offset of the only `migrateStateDirAtStart(` call; fails unless there is exactly one. */
  const migrationCall = (): number => onlyCallOf('migrateStateDirAtStart')

  test('imports migrateStateDirAtStart from the state-dir-migration module and calls it exactly once, in main()\'s own statement list', () => {
    expect(importSource(SERVER_CODE, 'migrateStateDirAtStart')).toBe('./state-dir-migration.ts')
    const statement = SERVER_CODE.slice(0, migrationCall()).search(/\bconst\s+[A-Za-z_$][\w$]*\s*=\s*$/)
    expect(statement).toBeGreaterThanOrEqual(0)
    expect(atMainTopLevel(SERVER_CODE, statement)).toBe(true)
  })

  test('it is the first statement of main()', () => {
    const [mainStart] = mainBody(SERVER_CODE)
    const statement = SERVER_CODE.slice(0, migrationCall()).search(/\bconst\s+[A-Za-z_$][\w$]*\s*=\s*$/)
    expect(SERVER_CODE.slice(mainStart + 1, statement).trim()).toBe('')
  })

  test.each([
    ['the state directory creation', 'mkdirSync'],
    ['the PID check', 'checkPidConflict'],
    ['the start resolution', 'resolveStart'],
    ['the retired-key read', 'readRetiredKeysAtStart'],
    ['the agent-director startup gate', 'runAgentDirectorStartupGate'],
    ['the persona connection manager', 'createPersonaConnectionManager'],
  ])('calls it BEFORE %s', (_label, anchor) => {
    const later = callsOf(anchor).filter((at) => insideMain(at))
    expect(later.length).toBeGreaterThan(0)
    for (const at of later) expect(migrationCall()).toBeLessThan(at)
  })

  test('the stop records the migration\'s error class and message in startupErrorDir (resolveCliStateDir before the move: where the CLI and the daemon\'s log look, not the stopping step\'s legacy directory), then exits 1 (no state-directory file is touched first)', () => {
    const ifAt = indicesOf(/\bif\s*\(\s*stateDirMigration\.paths\s*!==\s*undefined\b/g, SERVER_CODE)
    expect(ifAt).toHaveLength(1)
    expect(ifAt[0]!).toBeGreaterThan(migrationCall())
    const [headStart, headEnd] = balancedAfter(SERVER_CODE, ifAt[0]!, '(', ')')
    expect(SERVER_CODE.slice(headStart, headEnd).replace(/\s+/g, ' ')).toContain('stateDirMigrationStopsStart(stateDirMigration.outcome)')
    const [bodyStart, bodyEnd] = balancedAfter(SERVER_CODE, headEnd, '{', '}')
    const body = SERVER_CODE.slice(bodyStart, bodyEnd)
    const record = indicesOf(/\brecordStartupError\s*\(/g, body)
    expect(record).toHaveLength(1)
    const args = splitTopLevel(onlyCallArguments(body, 'recordStartupError'))
    expect(args[0]).toBe('STATE_MIGRATE_STARTUP_ERROR_CLASS')
    expect(args[1]).toBe('stateDirStopMessage(stateDirMigration.paths, stateDirMigration.outcome)')
    expect(args[3]!.replace(/\s+/g, ' ')).toBe('{ logDir: stateDirMigration.startupErrorDir }')
    const exits = indicesOf(/\bprocess\.exit\s*\(\s*1\s*\)/g, body)
    expect(exits).toHaveLength(1)
    expect(record[0]!).toBeLessThan(exits[0]!)
    // Nothing else runs in the stop.
    expect(indicesOf(/\bmkdirSync\s*\(/g, body)).toEqual([])
  })

  // The daemon's console redirect starts at the path the CLI chose before the
  // move, in the old directory (src/logging.ts repointLogging says what the
  // redirect does); only main() knows when the move has happened.
  test('after the state directory is made, the console redirect is repointed to the new directory\'s server.log, for a moved or pending outcome only', () => {
    expect(importSource(SERVER_CODE, 'repointLogging')).toBe('./logging.ts')
    const call = onlyCallOf('repointLogging')
    expect(insideMain(call)).toBe(true)
    const stateDirMade = indicesOf(/\bmkdirSync\s*\(\s*STATE_DIR\b/g, SERVER_CODE)
    expect(stateDirMade).toHaveLength(1)
    expect(stateDirMade[0]!).toBeLessThan(call)
    expect(call).toBeGreaterThan(migrationCall())
    expect(onlyCallArguments(SERVER_CODE, 'repointLogging').replace(/\s+/g, ' ')).toBe("join(STATE_DIR, 'server.log')")
    // The kind it reads is the migration's own, and the call is the body of a
    // one-line `if` on those two kinds and no other.
    expect(SERVER_CODE).toMatch(/\bconst\s+migrationKind\s*=\s*stateDirMigration\.outcome\.kind\b/)
    const guard = SERVER_CODE.slice(0, call).match(/\bif\s*\(([^)]*)\)\s*$/)
    expect(guard).not.toBeNull()
    expect(guard![1]!.replace(/\s+/g, ' ').trim()).toBe("migrationKind === 'moved' || migrationKind === 'pending'")
  })
})

// ---------------------------------------------------------------------------
// Static audit: the runtime agent-director version re-check
//
// What the re-check does (its 120 s timer, each outcome, the stop calling
// `stop(AD_VERSION_RECHECK_STOP_EXIT_CODE)` once, dispose) is driven through
// its real module in tests/ad-version-gate.test.ts. What only server.ts holds
// is where main() installs it, what it is given, and what shutdown does.
// ---------------------------------------------------------------------------

describe('main() installs the runtime agent-director version re-check right after the startup gate, and shutdown disposes it and makes no agent-director call', () => {
  /** The gate result's version field; typed against the gate, so a rename fails the typecheck. */
  const GATE_VERSION_FIELD: keyof Awaited<ReturnType<typeof runAgentDirectorStartupGate>> = 'adVersion'

  /** The options main() passes, and only those: no `clock` (real timers), no interval of its own. */
  const INSTALL_OPTIONS: ReadonlyArray<keyof AdVersionRecheckDeps> = [
    'baselineVersion',
    'log',
    'recordStartupError',
    'resolveSystemBinary',
    'stop',
  ]

  /**
   * The options the stop passes to armShutdownDeadline, and only those: no
   * `clock` (real timers) and no `deadlineMs` (the module's constant).
   */
  const ARM_OPTIONS: ReadonlyArray<keyof ShutdownDeadlineDeps> = ['exit', 'exitCode', 'log']

  /** A parameter name at the start of an arrow function: `(x) =>` or `x =>`. */
  const ARROW_PARAM = /^\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>/

  /**
   * Whether the code at `offset` in the block body `body` starts one of that
   * block's own statements, run on every pass: inside no nested bracket, and
   * not the brace-less body of an `if`, `else`, `while` or `for`. String and
   * template literals are blanked first, so a bracket inside one (a log
   * line's "(see …)") never counts.
   */
  function statementOfBlock(body: string, offset: number): boolean {
    const code = body.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, (lit) => `"${' '.repeat(lit.length - 2)}"`)
    const before = code.slice(0, offset)
    let depth = 0
    for (const ch of before) {
      if ('({['.includes(ch)) depth++
      else if (')}]'.includes(ch)) depth--
    }
    if (depth !== 0) return false
    const prior = before.trimEnd()
    if (/\belse$/.test(prior)) return false
    if (!prior.endsWith(')')) return true
    // After a `)`: refuse it when that closes a branch or loop header.
    for (const header of indicesOf(/\b(?:if|while|for)\s*\(/g, prior)) {
      if (balancedAfter(code, header, '(', ')')[1] === prior.length - 1) return false
    }
    return true
  }

  /** The body text of `shutdown()` in server.ts. */
  const shutdownCode = (): string => SERVER_CODE.slice(...shutdownBody(SERVER_CODE))

  /** Offsets in `code` of every `process.exit(` call. */
  const exitsIn = (code: string): number[] => indicesOf(/\bprocess\s*\.\s*exit\s*\(/g, code)

  /** Offsets in `code` of every plain `shutdown(` call. */
  const shutdownCallsIn = (code: string): number[] => indicesOf(/(?<![\w.$])shutdown\s*\(/g, code)

  test('imports installAdVersionRecheck and disposeAdVersionRecheck from the version gate module and resolveSystemBinary from agent-director, and declares none of them itself', () => {
    expect(importSource(SERVER_CODE, 'installAdVersionRecheck')).toBe('./ad-version-gate.ts')
    expect(importSource(SERVER_CODE, 'disposeAdVersionRecheck')).toBe('./ad-version-gate.ts')
    expect(importSource(SERVER_CODE, 'resolveSystemBinary')).toBe('agent-director')
    expect(importSource(SERVER_CODE, 'recordStartupError')).toBe('./startup-errors.ts')
    for (const name of ['installAdVersionRecheck', 'disposeAdVersionRecheck', 'resolveSystemBinary', 'recordStartupError']) {
      expect([name, indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
    }
  })

  test('installs it exactly once, in main()\'s own statement list (behind no branch), in the statement right after the awaited startup gate and before the PID check', () => {
    const at = onlyCallOf('installAdVersionRecheck')
    // The import and this call are the only mentions: no second install in
    // another form (an alias, a callback).
    expect(indicesOf(/\binstallAdVersionRecheck\b/g, SERVER_CODE)).toHaveLength(2)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    const gate = onlyCallOf('runAgentDirectorStartupGate')
    expect(at).toBeGreaterThan(gate)
    // Right after: nothing but the gate call itself sits between the two.
    const [, gateEnd] = balancedAfter(SERVER_CODE, gate, '(', ')')
    expect(SERVER_CODE.slice(gateEnd + 1, at).replace(/[\s;]/g, '')).toBe('')
    const pidChecks = callsOf('checkPidConflict')
    expect(pidChecks.length).toBeGreaterThan(0)
    for (const pid of pidChecks) expect(at).toBeLessThan(pid)
  })

  test('its options are exactly the resolve, the baseline, the record hook, the stop and the log: no clock and nothing that names health_check_interval', () => {
    const props = onlyCallProps('installAdVersionRecheck')
    expect([...props.keys()].sort()).toEqual([...INSTALL_OPTIONS])
    expect(onlyCallArguments(SERVER_CODE, 'installAdVersionRecheck')).not.toMatch(/\bhealth_check_interval\b/)
  })

  test('its baseline version is the gate\'s result by name: `const <gate> = await runAgentDirectorStartupGate()`, then baselineVersion: <gate>.adVersion', () => {
    const decls = [...SERVER_CODE.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+runAgentDirectorStartupGate\s*\(/g)]
    expect(decls).toHaveLength(1)
    expect(onlyCallProps('installAdVersionRecheck').get('baselineVersion')).toBe(`${decls[0]![1]}.${GATE_VERSION_FIELD}`)
  })

  test('its resolve is agent-director\'s resolveSystemBinary, its record hook recordStartupError and its log the server log', () => {
    const props = onlyCallProps('installAdVersionRecheck')
    expect(props.get('resolveSystemBinary')).toBe('resolveSystemBinary')
    expect(props.get('recordStartupError')).toBe('recordStartupError')
    expect(props.get('log')).toMatch(/^\((\w+)\) => console\.error\(\1\)$/)
  })

  // The re-check calls `stop(AD_VERSION_RECHECK_STOP_EXIT_CODE)` (driven in
  // tests/ad-version-gate.test.ts); this case pins that main()'s stop hands
  // that code on untouched, to shutdown and to the exit of a rejected shutdown.
  test('its stop runs shutdown with the exit code the re-check passes (AD_VERSION_RECHECK_STOP_EXIT_CODE, non-zero), and a rejected shutdown still exits with it', () => {
    expect(AD_VERSION_RECHECK_STOP_EXIT_CODE).not.toBe(0)
    const stop = onlyCallProps('installAdVersionRecheck').get('stop')
    expect(stop).toBeDefined()
    const param = stop!.match(ARROW_PARAM)
    expect(param).not.toBeNull()
    const code = param![1]!
    const calls = shutdownCallsIn(stop!)
    expect(calls).toHaveLength(1)
    const args = splitTopLevel(callArguments(stop!, calls[0]!))
    expect(args).toHaveLength(2)
    expect(args[1]).toBe(code)
    // The shutdown promise's rejection is caught with an exit on the same code.
    const [, callEnd] = balancedAfter(stop!, calls[0]!, '(', ')')
    expect(stop!.slice(callEnd + 1)).toMatch(/^\s*\.\s*catch\s*\(/)
    const exits = exitsIn(stop!)
    expect(exits).toHaveLength(1)
    expect(splitTopLevel(callArguments(stop!, exits[0]!))).toEqual([code])
  })

  // No outside party ends a re-check stop (the CLI's SIGKILL follows only its
  // own stop), so the stop arms the fallback exit before it runs shutdown.
  // What the deadline does is driven in tests/shutdown-deadline.test.ts; this
  // case pins that only this stop arms it, first, with the stop's code, the
  // real exit and the module's own clock and deadline.
  test('its stop arms the shutdown deadline first: the one armShutdownDeadline call, from shutdown-deadline.ts, with the stop\'s exit code, process.exit, the server log and no clock or deadline override; the signals and shutdown arm none', () => {
    expect(importSource(SERVER_CODE, 'armShutdownDeadline')).toBe('./shutdown-deadline.ts')
    expect(indicesOf(/\b(?:let|const|var|function)\s+armShutdownDeadline\b/g, SERVER_CODE)).toEqual([])
    // The import and the one call are its only mentions: no alias, no second arm.
    expect(indicesOf(/\barmShutdownDeadline\b/g, SERVER_CODE)).toHaveLength(2)
    onlyCallOf('armShutdownDeadline')

    const stop = onlyCallProps('installAdVersionRecheck').get('stop')
    expect(stop).toBeDefined()
    const code = stop!.match(ARROW_PARAM)![1]!
    // The first statement of the stop's body, behind no branch, so it runs
    // before the stop's shutdown call.
    const body = stop!.slice(...balancedAfter(stop!, stop!.indexOf('=>'), '{', '}'))
    expect(body.trimStart()).toMatch(/^armShutdownDeadline\s*\(/)
    const arms = indicesOf(/(?<![\w.$])armShutdownDeadline\s*\(/g, stop!)
    expect(arms).toHaveLength(1)
    const shutdowns = shutdownCallsIn(stop!)
    expect(shutdowns).toHaveLength(1)
    expect(arms[0]!).toBeLessThan(shutdowns[0]!)

    const args = splitTopLevel(callArguments(stop!, arms[0]!))
    expect(args).toHaveLength(1)
    const props = objectProperties(args[0]!)
    expect([...props.keys()].sort()).toEqual([...ARM_OPTIONS])
    expect(props.get('exitCode')).toBe(code)
    expect(props.get('exit')).toMatch(/^process\s*\.\s*exit(?:\s*\.\s*bind\s*\(\s*process\s*\))?$/)
    expect(props.get('log')).toMatch(/^\((\w+)\) => console\.error\(\1\)$/)

    for (const signal of ['SIGTERM', 'SIGINT']) {
      const handlers = indicesOf(new RegExp(`\\bprocess\\s*\\.\\s*(?:on|once)\\s*\\(\\s*['"]${signal}['"]`, 'g'), SERVER_CODE)
      expect(handlers).toHaveLength(1)
      expect([signal, indicesOf(/\barmShutdownDeadline\b/g, callArguments(SERVER_CODE, handlers[0]!))]).toEqual([signal, []])
    }
    expect(indicesOf(/\barmShutdownDeadline\b/g, shutdownCode())).toEqual([])
  })

  // A shutdown that hangs on a promise with no open handle behind it lets the
  // process run out of work and exit on its own, before the unref'd deadline
  // can fire; that exit carries `process.exitCode`. So the stop sets it to its
  // own code before it runs shutdown, and nothing else in server.ts touches it
  // (a signal's shutdown exits 0 through `shutdown`'s own exit).
  test('its stop sets process.exitCode to the stop\'s exit code, as a statement of its body, before its shutdown call; nothing else in server.ts names process.exitCode', () => {
    const exitCodeRefs = indicesOf(/\bprocess\s*\.\s*exitCode\b/g, SERVER_CODE)
    expect(exitCodeRefs).toHaveLength(1)
    const [argsStart, argsEnd] = balancedAfter(SERVER_CODE, onlyCallOf('installAdVersionRecheck'), '(', ')')
    expect(exitCodeRefs[0]! > argsStart && exitCodeRefs[0]! < argsEnd).toBe(true)

    const stop = onlyCallProps('installAdVersionRecheck').get('stop')
    expect(stop).toBeDefined()
    const code = stop!.match(ARROW_PARAM)![1]!
    const [bodyStart, bodyEnd] = balancedAfter(stop!, stop!.indexOf('=>'), '{', '}')
    const body = stop!.slice(bodyStart, bodyEnd)
    const sets = [...body.matchAll(/\bprocess\s*\.\s*exitCode\s*=(?!=)\s*([^;\s]+)/g)]
    expect(sets).toHaveLength(1)
    expect(sets[0]![1]).toBe(code)
    expect(statementOfBlock(body, sets[0]!.index!)).toBe(true)
    const shutdowns = shutdownCallsIn(body)
    expect(shutdowns).toHaveLength(1)
    expect(sets[0]!.index!).toBeLessThan(shutdowns[0]!)

    for (const signal of ['SIGTERM', 'SIGINT']) {
      const handlers = indicesOf(new RegExp(`\\bprocess\\s*\\.\\s*(?:on|once)\\s*\\(\\s*['"]${signal}['"]`, 'g'), SERVER_CODE)
      expect(handlers).toHaveLength(1)
      expect([signal, indicesOf(/\bexitCode\b/g, callArguments(SERVER_CODE, handlers[0]!))]).toEqual([signal, []])
    }
    expect(indicesOf(/\bprocess\s*\.\s*exitCode\b/g, shutdownCode())).toEqual([])
  })

  // The stop can come while main() is still starting up (the re-check's
  // timer is armed before the PID check). shutdown() stops what it finds, so
  // main() must not start the HTTP server, the start bring-up, the health
  // check or the detection tick once a shutdown has begun; nor the start
  // sweep or a bootstrap pass after it (trust, JSONL safeguard, legacy cleanup),
  // so a version re-check's stop changes no agent-director row. main can only observe that after it resumes from an
  // await, so each of those calls needs an `if (shuttingDown) return` between
  // the last await in main's execution and the call. Awaits inside a stored
  // callback do not run during startup; awaits in conditional blocks do count.
  test.each<[string, (controller: string) => RegExp]>([
    ['the HTTP server (Bun.serve)', () => /\bBun\s*\.\s*serve\s*\(/g],
    ['the start bring-up (<controller>.runStartBringUp)', (controller) => new RegExp(`\\b${controller}\\s*\\.\\s*runStartBringUp\\s*\\(`, 'g')],
    ['the health check (startHealthCheck)', () => /(?<![\w.$])startHealthCheck\s*\(/g],
    ['the reload detection tick (<controller>.startDetection)', (controller) => new RegExp(`\\b${controller}\\s*\\.\\s*startDetection\\s*\\(`, 'g')],
    ['the boot template install (installSlackChannelBotTemplate)', () => /(?<![\w.$])installSlackChannelBotTemplate\s*\(/g],
    ['the start sweep (reconcileOrphans)', () => /(?<![\w.$])reconcileOrphans\s*\(/g],
    ['the JSONL-persistence safeguard (runJsonlPersistenceSafeguard)', () => /(?<![\w.$])runJsonlPersistenceSafeguard\s*\(/g],
    ['the legacy hook cleanup', () => /(?<![\w.$])removeLegacyReplyHooks\s*\(legacyHookPersonas\.map/g],
  ])('main() starts %s only if no shutdown has begun: an `if (shuttingDown) return` in main()\'s own statement list after the last await before the call', (_what, callPattern) => {
    const [start, end] = mainBody(SERVER_CODE)
    const calls = indicesOf(callPattern(startResolution(SERVER_CODE).controller), SERVER_CODE)
    expect(calls).toHaveLength(1)
    const at = calls[0]!
    expect(at > start && at < end).toBe(true)
    // The call's own `await`, when it has one, is not an await before it.
    const own = SERVER_CODE.slice(start, at).match(/\bawait\s*$/)
    const callStart = own ? at - own[0].length : at
    const awaits = mainExecutionAwaits().filter(a => a > start && a < callStart)
    expect(awaits.length).toBeGreaterThan(0)
    const lastAwait = awaits[awaits.length - 1]!
    const guards = indicesOf(/\bif\s*\(\s*shuttingDown\s*\)\s*return\b/g, SERVER_CODE)
      .filter((g) => g > lastAwait && g < callStart && atMainTopLevel(SERVER_CODE, g))
    expect(guards.length).toBeGreaterThan(0)
  })

  test('shutdown disposes the re-check exactly once, with no argument, before its first await and before it exits', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const at = onlyCallOf('disposeAdVersionRecheck')
    expect(at > start && at < end).toBe(true)
    expect(onlyCallArguments(SERVER_CODE, 'disposeAdVersionRecheck').trim()).toBe('')
    // Before shutdown first yields, so no re-check starts while it closes things.
    const firstAwait = SERVER_CODE.slice(start, end).search(/\bawait\b/)
    expect(firstAwait).toBeGreaterThan(-1)
    expect(at).toBeLessThan(start + firstAwait)
    const exits = exitsIn(SERVER_CODE).filter((exit) => exit > start && exit < end)
    expect(exits.length).toBeGreaterThan(0)
    for (const exit of exits) expect(at).toBeLessThan(exit)
  })

  test('shutdown(reason, exitCode = 0) ends by exiting with its exit code, and exits nowhere else', () => {
    const decl = SERVER_CODE.search(/\basync\s+function\s+shutdown\s*\(/)
    expect(decl).toBeGreaterThan(-1)
    const params = splitTopLevel(callArguments(SERVER_CODE, decl))
    expect(params).toHaveLength(2)
    const exitParam = params[1]!.match(/^([A-Za-z_$][\w$]*)\s*(?::\s*number\s*)?=\s*0$/)
    expect(exitParam).not.toBeNull()
    const code = shutdownCode()
    const exits = exitsIn(code)
    expect(exits).toHaveLength(1)
    expect(splitTopLevel(callArguments(code, exits[0]!))).toEqual([exitParam![1]])
    const [, exitEnd] = balancedAfter(code, exits[0]!, '(', ')')
    expect(code.slice(exitEnd + 1).replace(/[\s;]/g, '')).toBe('')
  })

  test.each(['SIGTERM', 'SIGINT'])('the %s handler runs shutdown with no non-zero exit code', (signal) => {
    const handlers = indicesOf(new RegExp(`\\bprocess\\s*\\.\\s*(?:on|once)\\s*\\(\\s*['"]${signal}['"]`, 'g'), SERVER_CODE)
    expect(handlers).toHaveLength(1)
    const handler = splitTopLevel(callArguments(SERVER_CODE, handlers[0]!))[1]
    expect(handler).toBeDefined()
    const calls = shutdownCallsIn(handler!)
    expect(calls).toHaveLength(1)
    const args = splitTopLevel(callArguments(handler!, calls[0]!))
    // A reason alone (the default exit code 0) or an explicit 0.
    expect(args.length === 1 || (args.length === 2 && args[1] === '0')).toBe(true)
  })

  test('shutdown makes no agent-director call: no client, no detection wrapper, no resolve and no verb the stub client records', () => {
    // The shutdown wiring test pins this receiver to Thread Memory's identity
    // Map; its lookup shares the name of AD's get verb but is not an AD call.
    const code = shutdownCode().replace(/\bcompleted\.get\s*\(/g, 'completed.mapLookup(')
    for (const name of ['getClient', 'withOutageDetection', 'withSpawnDetection', 'resolveSystemBinary']) {
      expect([name, indicesOf(new RegExp(`\\b${name}\\s*(?:\\)\\s*)?\\(`, 'g'), code)]).toEqual([name, []])
    }
    // The verbs: every key of the stub client's call log, less its `Calls` suffix.
    const keys = Object.keys(makeStubCallLog())
    const verbs = keys.map((key) => key.replace(/Calls$/, ''))
    expect(verbs.length).toBeGreaterThan(0)
    expect(verbs.every((verb, i) => verb !== keys[i] && verb !== '')).toBe(true)
    for (const verb of verbs) {
      // A method call (`x.verb(`, `x?.verb(`) or a plain one.
      expect([verb, indicesOf(new RegExp(`(?<![\\w$])${verb}\\s*\\(`, 'g'), code)]).toEqual([verb, []])
    }
  })
})

// ---------------------------------------------------------------------------
// Static audit: agent-director's timing settings are read at start, and again
// only on the version re-check's tick
//
// What the install does (the startup read, the re-read after each 120 s
// re-check tick whatever health_check_interval is, none after the re-check's
// dispose, the file under the process's HOME) is driven through its real
// module in tests/ad-settings.test.ts. What only server.ts holds is where
// main() calls it, with what, and that nothing else in server.ts reads the
// file.
// ---------------------------------------------------------------------------

describe('main() installs agent-director\'s settings read once, after the startup gate and the start\'s configuration resolution and before the start bring-up, under the process\'s own HOME', () => {
  /** The install; typed against its module, so a rename fails the typecheck. */
  const INSTALL: keyof typeof AdSettingsModule = 'installAdSettings'

  /**
   * What would read the settings, or re-read them, other than through the
   * install: a reader of its own, the reader's production HOME, the file's
   * path, and a listener of its own on the re-check's tick. Typed against
   * their modules, so a rename fails the typecheck.
   */
  const OTHER_READ_NAMES: ReadonlyArray<keyof typeof AdSettingsModule | keyof typeof AdVersionGateModule> = [
    'createAdSettingsReader',
    'productionAdSettingsHome',
    'AD_SETTINGS_RELATIVE_PATH',
    'onAdVersionRecheckTick',
  ]

  /** src/ad-settings.ts with every comment removed. */
  const AD_SETTINGS_CODE = stripComments(readFileSync(join(SRC_DIR, 'ad-settings.ts'), 'utf-8'))

  test('imports the install from the settings module and declares it nowhere itself; the import and one call are its only mentions', () => {
    expect(importSource(SERVER_CODE, INSTALL)).toBe('./ad-settings.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${INSTALL}\\b`, 'g'), SERVER_CODE)).toEqual([])
    // No second install in another form (an alias, a callback, a timer).
    expect(indicesOf(new RegExp(`\\b${INSTALL}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    onlyCallOf(INSTALL)
  })

  test('calls it in main()\'s own statement list, behind no branch (so in dry run too), as a statement of its own whose result is dropped', () => {
    const at = onlyCallOf(INSTALL)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    // Nothing before it on its statement: no binding of the reader it
    // returns (which could be read again on a timer), no await, no operand.
    const before = SERVER_CODE.slice(0, at).trimEnd()
    expect(before).not.toMatch(/(?:[=(,:?&|!+\-*/<>[.]|\b(?:return|await|void|yield|new|typeof|throw|delete))$/)
  })

  test.each<[string, () => number]>([
    ['the startup gate (runAgentDirectorStartupGate)', () => onlyCallOf('runAgentDirectorStartupGate')],
    ['the start resolution (<controller>.resolveStart)', () => startResolution(SERVER_CODE).resolveAt],
    ['the applied config\'s start assignment (<loaded> = <outcome>.config)', () => startResolution(SERVER_CODE).assignAt],
  ])('calls it AFTER %s', (_label, anchor) => {
    expect(onlyCallOf(INSTALL)).toBeGreaterThan(anchor())
  })

  test('calls it BEFORE the start bring-up (<controller>.runStartBringUp)', () => {
    expect(onlyCallOf(INSTALL)).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
  })

  test('passes no argument, so the read takes its production dependencies: the file under the server process\'s own HOME, and no HOME, health_check_interval or persona value from the configuration', () => {
    expect(onlyCallArguments(SERVER_CODE, INSTALL).trim()).toBe('')
  })

  test('nothing else in server.ts reads the settings: no reader or tick listener of its own, no production HOME, and neither the settings file nor the TOML parser named', () => {
    for (const name of OTHER_READ_NAMES) {
      expect([name, indicesOf(new RegExp(`\\b${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
    }
    for (const path of [AD_SETTINGS_RELATIVE_PATH, basename(AD_SETTINGS_RELATIVE_PATH)]) {
      expect([path, SERVER_CODE.includes(path)]).toEqual([path, false])
    }
    // The parser package is the one the settings module imports its parse from.
    const parser = importSource(AD_SETTINGS_CODE, 'parse')
    expect(parser).toBeDefined()
    expect(indicesOf(new RegExp(`['"\`]${parser}['"\`]`, 'g'), SERVER_CODE)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Static audit: the call-timeout start step runs once per start, right after
// the settings read and before the start pass
//
// What the step does (one startup check, then the persona client built with
// the setting's value, a warning never stopping the start) is driven through
// the exported step in tests/server.test.ts, and the check and the need in
// tests/ad-settings.test.ts. What only server.ts holds is where main() calls
// the step, with what, and that nothing calls it again.
// ---------------------------------------------------------------------------

describe('main() runs the call-timeout start step once, after the startup gate, the start\'s configuration resolution and the settings read, and before the template install and the start bring-up, over the start-time config', () => {
  /** The step, the check it runs and the persona-client builder; typed against their modules, so a rename fails the typecheck. */
  const STEP: keyof typeof ServerModule = '_runCallTimeoutStartStep'
  const CHECK: keyof typeof AdSettingsModule = 'checkAdCallTimeoutAtStartup'
  const BUILD: keyof typeof AdStartupModule = 'buildPersonaClientOrExit'
  const SETTINGS_INSTALL: keyof typeof AdSettingsModule = 'installAdSettings'

  /** Offsets of every code call of the step (its declaration excluded). */
  const stepCalls = (): number[] =>
    indicesOf(new RegExp(`(?<![\\w.$]|\\bfunction\\s+)${STEP}\\s*\\(`, 'g'), SERVER_CODE)

  /** Offset of the only call of the step; fails unless there is exactly one. */
  const stepCall = (): number => {
    const calls = stepCalls()
    expect(calls).toHaveLength(1)
    return calls[0]!
  }

  /** [start, end) of the step's own body in server.ts. */
  const stepBody = (): [number, number] => {
    const decls = indicesOf(new RegExp(`\\bexport\\s+async\\s+function\\s+${STEP}\\s*\\(`, 'g'), SERVER_CODE)
    expect(decls).toHaveLength(1)
    const [, paramsEnd] = balancedAfter(SERVER_CODE, decls[0]!, '(', ')')
    return balancedAfter(SERVER_CODE, paramsEnd, '{', '}')
  }

  test('server.ts declares the step once and calls it exactly once, awaited, in main()\'s own statement list (behind no branch, so in dry run too); its declaration and that call are its only mentions', () => {
    expect(indicesOf(new RegExp(`\\b${STEP}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    stepBody()
    const at = stepCall()
    expect(insideMain(at)).toBe(true)
    const awaitAt = SERVER_CODE.slice(0, at).search(/\bawait\s+$/)
    expect(awaitAt).toBeGreaterThanOrEqual(0)
    expect(atMainTopLevel(SERVER_CODE, awaitAt)).toBe(true)
  })

  test('the startup gate is still called exactly once, with no argument, and before the step: its version probe keeps the client\'s default call timeout', () => {
    expect(onlyCallArguments(SERVER_CODE, 'runAgentDirectorStartupGate').trim()).toBe('')
    expect(onlyCallOf('runAgentDirectorStartupGate')).toBeLessThan(stepCall())
  })

  test.each<[string, () => number]>([
    ['the start resolution (<controller>.resolveStart)', () => startResolution(SERVER_CODE).resolveAt],
    ['the applied config\'s start assignment (<loaded> = <outcome>.config)', () => startResolution(SERVER_CODE).assignAt],
    ['the settings install (installAdSettings)', () => onlyCallOf(SETTINGS_INSTALL)],
  ])('calls it AFTER %s', (_label, anchor) => {
    expect(stepCall()).toBeGreaterThan(anchor())
  })

  test.each<[string, () => number[]]>([
    ['the template install (installSlackChannelBotTemplate)', () => callsOf('installSlackChannelBotTemplate')],
    ['the start bring-up (<controller>.runStartBringUp)', () => [startResolution(SERVER_CODE).bringUpAt]],
  ])('calls it BEFORE %s', (_label, anchors) => {
    const later = anchors()
    expect(later.length).toBeGreaterThan(0)
    for (const at of later) expect(stepCall()).toBeLessThan(at)
  })

  // The start-time applied config: the variable set from the start outcome's
  // config, never replaced after (a confirmed apply replaces the applied persona set,
  // `<loaded>`, not it). So the step takes the configuration the start
  // resolved, never a loader, the file or a literal.
  test('passes one argument, the start-time applied config: a variable whose one assignment is `= <loaded>`, after the start assignment and before the step, and which no declaration initializes', () => {
    const { loaded, assignAt } = startResolution(SERVER_CODE)
    const args = splitTopLevel(callArguments(SERVER_CODE, stepCall()))
    expect(args).toHaveLength(1)
    const config = args[0]!
    expect(config).toMatch(/^[A-Za-z_$][\w$]*$/)
    const assigns = assignmentsTo(config)
    expect(assigns.map(({ value }) => value)).toEqual([loaded])
    expect(assigns[0]!.at).toBeGreaterThan(assignAt)
    for (const { at } of assigns) expect(at).toBeLessThan(stepCall())
    expect(indicesOf(new RegExp(`\\b(?:let|const|var)\\s+${config}\\b\\s*(?:!?\\s*:[^=;\\n]*)?=(?![=>])`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('the step and the check are on no tick and no timer: no tick listener, interval, timeout or microtask in server.ts names the step, the check or the persona-client builder, and the check runs only inside the step', () => {
    for (const hook of ['onAdVersionRecheckTick', 'setInterval', 'setTimeout', 'queueMicrotask']) {
      for (const at of callsOf(hook)) {
        const args = callArguments(SERVER_CODE, at)
        for (const name of [STEP, CHECK, BUILD]) {
          expect([hook, name, indicesOf(new RegExp(`\\b${name}\\b`, 'g'), args)]).toEqual([hook, name, []])
        }
      }
    }
    // The check: one call in server.ts, inside the step's body, which itself
    // registers nothing on a tick or a timer.
    const [bodyStart, bodyEnd] = stepBody()
    const checks = indicesOf(new RegExp(`(?<![\\w.$])${CHECK}\\s*\\(`, 'g'), SERVER_CODE)
    expect(checks).toHaveLength(1)
    expect(checks[0]! > bodyStart && checks[0]! < bodyEnd).toBe(true)
    const body = SERVER_CODE.slice(bodyStart, bodyEnd)
    for (const hook of ['onAdVersionRecheckTick', 'setInterval', 'setTimeout', 'queueMicrotask', 'installAdVersionRecheck']) {
      expect([hook, indicesOf(new RegExp(`\\b${hook}\\b`, 'g'), body)]).toEqual([hook, []])
    }
  })

  // main() passes the step no deps, so these defaults are what production
  // runs; tests/server.test.ts drives the step only with injected ones.
  test('the step\'s production defaults (PRODUCTION_CALL_TIMEOUT_START_STEP_DEPS), declared once and spread first into the step\'s deps: buildPersonaClient hands the call timeout to buildPersonaClientOrExit, valuesInEffect is adSettingsInEffect, log writes to console.error', () => {
    const decls = indicesOf(/^const\s+PRODUCTION_CALL_TIMEOUT_START_STEP_DEPS\b[^=]*=\s*\{/gm, SERVER_CODE)
    expect(decls).toHaveLength(1)
    const props = objectProperties(SERVER_CODE.slice(SERVER_CODE.indexOf('=', decls[0]!)))
    expect([...props.keys()]).toEqual(['buildPersonaClient', 'valuesInEffect', 'log'])
    expect(props.get('buildPersonaClient')).toMatch(new RegExp(`^\\(\\s*(\\w+)\\s*\\)\\s*=>\\s*${BUILD}\\(\\s*\\1\\s*\\)$`))
    const inEffect: keyof typeof AdSettingsModule = 'adSettingsInEffect'
    expect(props.get('valuesInEffect')).toBe(inEffect)
    expect(props.get('log')).toMatch(/^\(\s*(\w+)\s*\)\s*=>\s*console\.error\(\s*\1\s*\)$/)
    expect(assignmentsTo('PRODUCTION_CALL_TIMEOUT_START_STEP_DEPS')).toEqual([])

    const body = SERVER_CODE.slice(...stepBody())
    expect(body).toMatch(/\{\s*\.\.\.PRODUCTION_CALL_TIMEOUT_START_STEP_DEPS\s*,\s*\.\.\.deps\s*\}/)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the retired-key record's start read
//
// What the read does (a missing file, each unreadable form and its one
// startup-errors entry, the store) is driven through the module in
// tests/retired-keys.test.ts. What only server.ts holds is where main() reads
// the record, over which directory, that a refusal exits, and that main()
// holds the one store.
// ---------------------------------------------------------------------------

describe('main() reads the retired-key record once, behind no branch, after the PID check and before the start resolution, the start sweep and the start bring-up, exits on a refusal and holds the one store', () => {
  /** The start read; typed against its module, so a rename fails the typecheck. */
  const START_READ: keyof typeof RetiredKeysModule = 'readRetiredKeysAtStart'
  /** What else could build a store, or name or write the file; typed against the module. */
  const OTHER_RECORD_NAMES: ReadonlyArray<keyof typeof RetiredKeysModule> = [
    'loadRetiredKeyStore',
    'retiredKeysPath',
    'serializeRetiredKeys',
    'parseRetiredKeys',
    'RETIRED_KEYS_FILE_NAME',
  ]

  /** The `const <outcome> = readRetiredKeysAtStart(` binding: its name and the call's offset. */
  const startRead = (): { outcome: string; at: number } => ({ outcome: constOf(START_READ), at: onlyCallOf(START_READ) })

  test('imports the start read from the record module, declares it nowhere, and binds its one call to a const in main()\'s own statement list (so in dry run too)', () => {
    expect(importSource(SERVER_CODE, START_READ)).toBe('./retired-keys.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${START_READ}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(indicesOf(new RegExp(`\\b${START_READ}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    const { outcome, at } = startRead()
    const decl = SERVER_CODE.slice(0, at).search(new RegExp(`\\bconst\\s+${outcome}\\b[^=]*=\\s*$`))
    expect(decl).toBeGreaterThanOrEqual(0)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
  })

  test('reads over the server state directory (STATE_DIR, resolveServerStateDir()) with only a log to console.error, so production\'s reader, writer, clock and startup-errors recorder are used', () => {
    expect(SERVER_CODE).toMatch(/^const\s+STATE_DIR\s*=\s*resolveServerStateDir\s*\(\s*\)/m)
    const args = onlyCallArgs(START_READ)
    expect(args).toHaveLength(2)
    expect(args[0]).toBe('STATE_DIR')
    const props = objectProperties(args[1]!)
    expect([...props.keys()]).toEqual(['log'])
    expect(props.get('log')).toMatch(/^\(\s*(\w+)\s*\)\s*=>\s*console\.error\(\s*\1\s*\)$/)
  })

  test('a refused read exits 1 in the next statement, and the loaded store is bound once, to a const, from the outcome', () => {
    const { outcome, at } = startRead()
    const [, argsEnd] = balancedAfter(SERVER_CODE, at, '(', ')')
    const after = SERVER_CODE.slice(argsEnd + 1)
    const sequence = new RegExp(
      `^\\s*;?\\s*if\\s*\\(\\s*${outcome}\\s*\\.\\s*kind\\s*===\\s*'refused'\\s*\\)\\s*\\{?\\s*process\\s*\\.\\s*exit\\s*\\(\\s*1\\s*\\)\\s*;?\\s*\\}?\\s*` +
        `const\\s+(\\w+)(?:\\s*:\\s*\\w+)?\\s*=\\s*${outcome}\\s*\\.\\s*store\\b`,
    )
    const match = after.match(sequence)
    expect(match).not.toBeNull()
    declaredOnce(match![1]!)
    // The outcome is named only at its binding, the refusal check and the store's binding.
    expect(indicesOf(new RegExp(`\\b${outcome}\\b`, 'g'), SERVER_CODE)).toHaveLength(3)
  })

  test.each<[string, () => number]>([
    ['the startup gate (runAgentDirectorStartupGate)', () => onlyCallOf('runAgentDirectorStartupGate')],
    ['the PID check (checkPidConflict)', () => onlyCallOf('checkPidConflict')],
  ])('reads AFTER %s', (_label, anchor) => {
    expect(startRead().at).toBeGreaterThan(anchor())
  })

  // The start sweep (reconcileOrphans) runs inside the start bring-up, which
  // the controller runs after the start resolution; its call is also later in
  // the source.
  test.each<[string, () => number[]]>([
    ['the reload controller (createReloadController)', () => [startResolution(SERVER_CODE).createAt]],
    ['the start resolution, which can write the last-applied record (<controller>.resolveStart)', () => [startResolution(SERVER_CODE).resolveAt]],
    ['the start sweep (reconcileOrphans)', () => callsOf('reconcileOrphans')],
    ['the start bring-up (<controller>.runStartBringUp)', () => [startResolution(SERVER_CODE).bringUpAt]],
    ['the PID file (writePidFile)', () => callsOf('writePidFile')],
    ['the connection manager (createPersonaConnectionManager)', () => callsOf('createPersonaConnectionManager')],
    ['Bun.serve', () => callsOf('Bun\\.serve')],
  ])('reads BEFORE %s', (_label, anchors) => {
    const later = anchors()
    expect(later.length).toBeGreaterThan(0)
    for (const at of later) expect(startRead().at).toBeLessThan(at)
  })

  test('main() builds no second store and server.ts names the file only through the module; no other src file reads the record at start or builds a store', () => {
    for (const name of OTHER_RECORD_NAMES) {
      expect([name, indicesOf(new RegExp(`\\b${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
    }
    expect(SERVER_CODE.includes(RETIRED_KEYS_FILE_NAME)).toBe(false)
    const builders = srcFiles()
      .filter(([path]) => path !== 'src/retired-keys.ts')
      .filter(([, source]) => new RegExp(`\\b(?:${START_READ}|loadRetiredKeyStore)\\s*\\(`).test(stripComments(source)))
      .map(([path]) => path)
    expect(builders).toEqual(['src/server.ts'])
  })
})

describe('the loaded store and the one handoff outcome sink at startup', () => {
  test('the sink is local to main and shared by resolution, cleanup and the shutdown-aware orphan sweep', () => {
    const factory = 'createHandoffOutcomeSink'
    const sink = constOf(factory)
    const at = onlyCallOf(factory)
    const start = startResolution(SERVER_CODE)
    declaredOnce(sink)
    expect(importSource(SERVER_CODE, factory)).toBe('./handoff-outcome.ts')
    expect(importSource(SERVER_CODE, 'reportHandoffDiscards')).toBe('./handoff-outcome.ts')
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(onlyCallOf('readRetiredKeysAtStart'))
    expect(at).toBeLessThan(start.createAt)
    const props = onlyCallProps(factory)
    expect(props.get('stateDir')).toBe('STATE_DIR')
    expect(props.get('log')).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
    expect(onlyCallProps('createReloadController').get('handoffOutcomeSink')).toBe(sink)
    expect(onlyCallArgs('reconcileOrphans')).toEqual([start.loaded, KILL_RETRY_PRODUCTION_CLOCK, '() => shuttingDown', sink])
    expect(onlyCallArgs('reportHandoffDiscards')[0]).toBe(sink)
    const cleanup = onlyCallOf('discardHandoffBindingsAtStart')
    expect(cleanup).toBeGreaterThan(start.assignAt)
    for (const later of [onlyCallOf('setPersonaEligibilityQuery'), onlyCallOf('reconcileOrphans'), start.bringUpAt]) {
      expect(cleanup).toBeLessThan(later)
    }
    const shutdown = SERVER_CODE.slice(...shutdownBody(SERVER_CODE))
    expect(shutdown).not.toMatch(/\b(?:removeHandoffBinding|discardHandoffBindingsAtStart|reportHandoffDiscards|handoffOutcomeSink)\b/)
  })

  test.each(['normal', 'write failed', 'throwing sink', 'dry run', 'stopping', 'stop during cleanup'])(
    'run the actual post-resolution cleanup before eligibility and replay — %s',
    mode => {
      const stateDir = mkdtempSync(join(tmpdir(), 'handoff-start-'))
      try {
        const config: PersonaConfig = makeMultiPersonaConfig(['peer', 'refused', 'future', 'expired'].map(name => ({ name })), stateDir)
        config.personas[1] = refusedPersona(requireSupportedPersona(config.personas[1]!))
        const clock = createFakeClock({ start: 100 })
        const at = clock.now()
        const bindings = new Map([
          ['peer', handoffBindingFor('peer', at)], ['refused', handoffBindingFor('refused', at)],
          ['expired', handoffBindingFor('expired', at - 1, 1)], ['future', handoffBindingFor('future', at + 1)],
          ['gone', handoffBindingFor('gone', at, 1)],
        ])
        writeRetiredKeysRecord(stateDir, {}, bindings)
        const logs: string[] = []
        const log = (line: string) => { logs.push(line) }
        const writes: Uint8Array[] = []
        const failure = Object.assign(new Error(sentinelInMessage('cleanup')), { code: 'EIO' })
        const loaded = readRetiredKeysAtStart(stateDir, {
          log, now: clock.now, write: (path, bytes) => {
            writes.push(bytes)
            if (mode === 'write failed' && writes.length === 1) throw failure
            durableWriteFileSync(path, bytes)
          },
        })
        if (loaded.kind !== 'loaded') throw new Error('valid mixed record refused')
        const store = loaded.store
        const sink = createHandoffOutcomeSink({ stateDir, log, now: clock.now })
        const start = startResolution(SERVER_CODE)
        // Preparation now follows the immediate reaction record. Its startup
        // dependencies run separately in test-tag-max-bytes.test.ts; execute
        // the complete cleanup (including both shutdown guards) after it.
        const [, end] = balancedAfter(SERVER_CODE, onlyCallOf('createDeliveryPreparation'), '(', ')')
        const block = SERVER_CODE.slice(end + 1, onlyCallOf('setPersonaEligibilityQuery'))
        const storeName = onlyCallProps('createReloadController').get('retiredKeys')!
        const sinkName = constOf('createHandoffOutcomeSink')
        let reads = 0, batches = 0
        let failureLine: string | undefined
        const cleanup = store.discardHandoffBindingsAtStart
        store.discardHandoffBindingsAtStart = (keys, time) => {
          batches++
          const result = cleanup(keys, time)
          failureLine = result.failureLine
          return result
        }
        const run = expression<() => boolean | undefined>(`() => {
          let shuttingDown = stopping
          const ` + sinkName + ` = line => {
            sink(line)
            if (shutdownOnLine) shuttingDown = true
            if (throwOnLine) throw new Error('outcome unavailable')
          }
          ` + block + `
          return true
        }`, {
          [start.outcome]: { config }, [storeName]: store, reportHandoffDiscards, sink,
          console: { error: log }, Date: { now: () => at + reads++ },
          isDryRun: () => mode === 'dry run', stopping: mode === 'stopping',
          shutdownOnLine: mode === 'stop during cleanup', throwOnLine: mode === 'throwing sink',
        })
        const continued = run()
        const skipped = mode === 'dry run' || mode === 'stopping'
        expect(continued).toBe(mode === 'stopping' || mode === 'stop during cleanup' ? undefined : true)
        expect([reads, batches, writes.length]).toEqual(skipped ? [0, 0, 0] : [1, 1, 1])
        const lines = skipped ? [] : ['expired', 'future', 'gone'].map(key =>
          handoffNotAppliedLine(key, bindings.get(key)!, key === 'gone' ? 'key-not-configured-at-start' : 'past-window', at))
        expect(failureLine !== undefined).toBe(mode === 'write failed')
        const failureLines = failureLine === undefined ? [] : [failureLine]
        expect(logs).toEqual([...failureLines, ...lines])
        expect(handoffLines(stateDir)).toEqual(lines)
        const kept = new Map([...bindings].filter(([key]) => key === 'peer' || key === 'refused'))
        for (const key of bindings.keys()) expect(store.handoffBinding(key)).toEqual((skipped ? bindings : kept).get(key))
        expect(readHandoffBindings(stateDir)).toEqual(skipped || failureLines.length ? bindings : kept)
        if (failureLines.length) {
          expect(store.putHandoffBinding('peer', kept.get('peer')!).outcome).toBe('written')
          expect(readHandoffBindings(stateDir)).toEqual(kept)
          expect(handoffLines(stateDir)).toEqual(lines)
          expect(logs.filter(line => lines.includes(line) || failureLines.includes(line))).toEqual([...failureLines, ...lines])
        }
        assertNoLeak({ logs, writes, files: writtenFile(stateDir) })
      } finally {
        rmSync(stateDir, { recursive: true, force: true })
      }
    },
  )
})

// ---------------------------------------------------------------------------
// Static audit: the bring-up gets the loaded config and the bring-up
// controller; shutdown cancels the controller's retries
// ---------------------------------------------------------------------------

describe('startupSessionManager runs the bring-up over the loaded persona config through the bring-up controller, which shutdown cancels', () => {
  test('is the reload controller\'s start bring-up: it launches over configInEffect(<start-time config>, <the applied config the controller supplies>), as its bring-up the bring-up controller, and as its shutdown query a live read of `shuttingDown`', () => {
    // The only startupSessionManager call is returned by the controller's
    // lifecycle `startBringUp`, right after a guard that throws while the
    // start-time config is unset. Its first argument is configInEffect of the
    // start-time config and that closure's parameter: the controller's applied
    // persona set (the record's at a start from the record) over the
    // start-time server-wide values, as every later launch reads them. Bug
    // a start that fell back to the old crontable sets that path in the
    // start-time config only, so the controller's config as a whole is never
    // the one a launch reads. Never the module-level config or a config read again from the file. main()
    // requests the pass with no argument, so the controller supplies the config.
    const { createAt, bringUpAt, controller } = startResolution(SERVER_CODE)
    const startTime = startTimeConfig().name
    const lifecycle = objectProperties(callArguments(SERVER_CODE, createAt)).get('lifecycle')
    expect(lifecycle).toBeDefined()
    const startBringUp = objectProperties(lifecycle!).get('startBringUp')
    expect(startBringUp).toBeDefined()
    const body = startBringUp!.match(
      new RegExp(
        `^\\(?\\s*(\\w+)\\s*\\)?\\s*=>\\s*\\{\\s*` +
          `if\\s*\\(\\s*${startTime}\\s*===\\s*undefined\\s*\\)\\s*throw\\s+new\\s+Error\\s*\\(\\s*'[^']*'\\s*\\)\\s*;?\\s*` +
          `return\\s+startupSessionManager\\s*\\(`,
      ),
    )
    expect(body).not.toBeNull()
    // The call is the tail of the body: only the block's closing brace follows its closing bracket.
    const [, close] = balancedAfter(startBringUp!, body![0].length - 1, '(', ')')
    expect(startBringUp!.slice(close + 1)).toMatch(/^\s*;?\s*\}$/)
    const [start, end] = balancedAfter(SERVER_CODE, createAt, '(', ')')
    const at = onlyCallOf('startupSessionManager')
    expect(at > start && at < end).toBe(true)

    const args = onlyCallArgs('startupSessionManager')
    expect(args).toHaveLength(2)
    expect(args[0]).toBe(`configInEffect(${startTime}, ${body![1]})`)
    const options = objectProperties(args[1]!)
    expect([...options.keys()]).toEqual(['bringUp', 'isShuttingDown'])
    expect(options.get('bringUp')).toBe(constOf('createPersonaBringUpController'))
    // (the gate): the launch pool asks the query before each
    // launch, so it is an arrow reading the flag at call time, never a value
    // captured when the pass began. The flag is server.ts's one module-level
    // `let shuttingDown` (tests/start-sweep-wiring.test.ts pins that).
    expect(options.get('isShuttingDown')).toBe('() => shuttingDown')

    expect(insideMain(bringUpAt)).toBe(true)
    expect(SERVER_CODE.slice(bringUpAt)).toMatch(/^runStartBringUp\s*\(\s*\)/)
    expect(SERVER_CODE.slice(0, bringUpAt)).toMatch(new RegExp(`\\bawait\\s+${controller}\\s*\\.\\s*$`))
  })

  test('the health check starts only after the start bring-up returns: one startHealthCheck, inside main(), after the awaited runStartBringUp(), at the applied config\'s interval', () => {
    // The previous test pins `await <controller>.runStartBringUp()`, so a call
    // after it in main() runs once the pass has returned. The reload detection
    // tick follows the same rule.
    const { bringUpAt, loaded } = startResolution(SERVER_CODE)
    const at = onlyCallOf('startHealthCheck')
    expect(insideMain(at)).toBe(true)
    expect(at).toBeGreaterThan(bringUpAt)
    expect(onlyCallArgs('startHealthCheck')).toEqual([`${loaded}.health_check_interval`])
  })

  test('the bring-up controller is built once, inside main(), over the connection manager, with dry run passed through and spawnForPersona over the applied config as its launch', () => {
    const at = onlyCallOf('createPersonaBringUpController')
    expect(insideMain(at)).toBe(true)
    expect(at).toBeGreaterThan(onlyCallOf('createPersonaConnectionManager'))
    // Built before the start bring-up runs startupSessionManager with it.
    expect(at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)

    const props = onlyCallProps('createPersonaBringUpController')
    // The whole manager, so a claude_config_dir hold can close
    // the persona's connection with its `stop`.
    expect(props.get('connections')).toBe(constOf('createPersonaConnectionManager'))
    expect(props.get('dryRun')).toBe('isDryRun()')
    expect(props.get('isShuttingDown')).toBe('() => shuttingDown')
    // the launch reads the applied config at call time (a
    // confirmed apply's step 1 swaps it), falling back to the start-time one.
    const loaded = loadedConfigName(SERVER_CODE)
    const launch = props.get('launch')
    expect(launch).toMatch(new RegExp(`^\\((\\w+)\\) => spawnForPersona\\(\\1, ${loaded} \\?\\? (\\w+), false\\)$`))
    // The fallback is the start-time applied config getRestartDelay reads.
    const appliedName = launch!.match(/\?\? (\w+), false\)$/)![1]
    expect(appliedName).not.toBe(loaded)
    expect(onlyCallProps('initRestart').get('getRestartDelay')).toBe(`() => ${appliedName}.session_restart_delay`)
  })

  // optional in the controller's type, so only this audit makes
  // sure production binds it. Without it every known persona counts as
  // applied: a removed persona's retry would still launch it, and a re-check
  // would use the set it was brought up with (the stale-set carry).
  test('the bring-up controller reads the live applied persona set: appliedPersonas is () => <applied config>?.personas ?? []', () => {
    const props = onlyCallProps('createPersonaBringUpController')
    const loaded = loadedConfigName(SERVER_CODE)
    expect(props.get('appliedPersonas')).toBe(`() => ${loaded}?.personas ?? []`)
    // The same module-level holder the start sets and the reload controller's onApplied swaps.
    expect(SERVER_CODE).toMatch(new RegExp(`^let\\s+${loaded}\\s*:\\s*PersonaConfig\\s*\\|\\s*null\\s*=\\s*null\\s*$`, 'm'))
  })

  test('main() stores the controller for the manager\'s status listener and for shutdown: `bringUps = <controller>` once, inside main(), right after it is built and before anything connects', () => {
    expect(SERVER_CODE).toMatch(/^let\s+bringUps\s*:\s*PersonaBringUpController\s*\|\s*undefined\s*$/m)
    const controller = constOf('createPersonaBringUpController')
    const assigns = assignmentsTo('bringUps')
    expect(assigns.map((a) => a.value)).toEqual([controller])
    const at = assigns[0]!.at
    expect(insideMain(at)).toBe(true)
    expect(at).toBeGreaterThan(onlyCallOf('createPersonaBringUpController'))
    // Nothing connects before the start pass: server.ts never calls a
    // connection manager's bringUp itself, the controller does, from
    // startupSessionManager (the reload controller's start bring-up). So the
    // holder is set before any status can fire. The one `.bringUp(` in
    // server.ts is the reload controller's `lifecycle.bringUp` member (a
    // confirmed apply's step 5), which runs only after the start; what it
    // forwards to is pinned in tests/reload-wiring.test.ts.
    const bringUpCalls = indicesOf(/\.\s*bringUp\s*\(/g, SERVER_CODE)
    expect(bringUpCalls).toHaveLength(1)
    const [optionsStart, optionsEnd] = balancedAfter(SERVER_CODE, onlyCallOf('createReloadController'), '(', ')')
    expect(bringUpCalls[0]!).toBeGreaterThan(optionsStart)
    expect(bringUpCalls[0]!).toBeLessThan(optionsEnd)
    const lifecycle = objectProperties(onlyCallProps('createReloadController').get('lifecycle') ?? '')
    expect(indicesOf(/\.\s*bringUp\s*\(/g, lifecycle.get('bringUp') ?? '')).toHaveLength(1)
    expect(at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    // Right after it is built: the only code between the controller's
    // construction and the assignment is the construction itself.
    const [, callEnd] = balancedAfter(SERVER_CODE, onlyCallOf('createPersonaBringUpController'), '(', ')')
    expect(SERVER_CODE.slice(callEnd + 1, at).trim()).toBe('')
  })

  // an unresolvable claude_config_dir is a retrying state the
  // bring-up controller holds, with no Slack connection. Both bindings are
  // optional (the controller's `checkConfigDir` defaults to a check against
  // the OS home and file system, and with no hook a launch only logs and
  // launches nothing), so only this audit makes sure production wires them:
  // without the hook a persona whose directory stops resolving after it came
  // up would keep its connection and never be launched once the directory
  // resolves; with another check, the check before its Slack step or the
  // re-check could pass a directory the launch then refuses.
  test('the bring-up controller checks and re-checks a persona\'s claude_config_dir with the launch\'s own check, checkLaunchConfigDir from the session manager', () => {
    expect(onlyCallProps('createPersonaBringUpController').get('checkConfigDir')).toBe('checkLaunchConfigDir')
    expect(importSource(SERVER_CODE, 'checkLaunchConfigDir')).toBe('./session-manager.ts')
    expect(indicesOf(/\b(?:let|const|var|function)\s+checkLaunchConfigDir\b/g, SERVER_CODE)).toEqual([])
  })

  // the reload preview lists an added persona whose
  // claude_config_dir cannot be resolved. Its `checkConfigDir` is optional
  // (default: a check against the OS home and file system), so only this
  // audit makes sure the preview resolves the directory with the same check
  // the persona's bring-up and launch will use; with another check the
  // preview could promise a persona that is then held, or warn about one
  // that comes up.
  test('the reload preview checks an added persona\'s claude_config_dir with the launch\'s own check, checkLaunchConfigDir from the session manager', () => {
    expect(onlyCallProps('createReloadController').get('checkConfigDir')).toBe('checkLaunchConfigDir')
    expect(importSource(SERVER_CODE, 'checkLaunchConfigDir')).toBe('./session-manager.ts')
    expect(indicesOf(/\b(?:let|const|var|function)\s+checkLaunchConfigDir\b/g, SERVER_CODE)).toEqual([])
  })

  test('a launch hands an unresolvable claude_config_dir to the bring-up controller: setConfigDirUnresolvableHook(<controller>.holdForConfigDir) once, on every start, after `bringUps = <controller>` and before any launch path is wired', () => {
    const controller = constOf('createPersonaBringUpController')
    const at = onlyCallOf('setConfigDirUnresolvableHook')
    expect(onlyCallArgs('setConfigDirUnresolvableHook')).toEqual([`${controller}.holdForConfigDir`])
    expect(importSource(SERVER_CODE, 'setConfigDirUnresolvableHook')).toBe('./session-manager.ts')
    expect(indicesOf(/\b(?:let|const|var|function)\s+setConfigDirUnresolvableHook\b/g, SERVER_CODE)).toEqual([])
    // In main()'s own statement list, so dry run included and behind no branch.
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    const handoff = assignmentsTo('bringUps')
    expect(handoff).toHaveLength(1)
    expect(at).toBeGreaterThan(handoff[0]!.at)
    // Before the restart module (its launches) and the start bring-up (the
    // start's launches) can launch anything.
    expect(at).toBeLessThan(onlyCallOf('initRestart'))
    expect(at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
  })

  test('shutdown cancels every persona\'s bring-up retry, once, before the Slack connections stop', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const inShutdown = (at: number) => at > start && at < end

    const cancels = indicesOf(/\bbringUps\s*\?\.\s*cancelAll\s*\(\s*\)/g, SERVER_CODE)
    expect(cancels).toHaveLength(1)
    expect(inShutdown(cancels[0]!)).toBe(true)

    const stops = indicesOf(/\bconnections\s*\?\.\s*stopAll\s*\(\s*\)/g, SERVER_CODE)
    expect(stops).toHaveLength(1)
    expect(inShutdown(stops[0]!)).toBe(true)
    expect(cancels[0]!).toBeLessThan(stops[0]!)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the persona connection seams
//
// The seams themselves (clientFor, the identity getter, the up→flush listener,
// the event router, the archive source) are driven through the real connection
// manager in tests/persona-connection-wiring.test.ts; what only main() and the
// module scope hold is which seam gets which argument.
// ---------------------------------------------------------------------------

describe('server.ts wires the persona connection seams', () => {
  test('the connection manager takes dry run from isDryRun() and, on each status, flushes on up the notifier every persona notice goes through, tells the bring-up controller and reconciles queued feedback on up', () => {
    const notifier = constOf('createPersonaNotifier')
    // The notices' notifier: the session manager's sink and the outage state's
    // notify. The outage notify passes its options through, so the notifier
    // routes the all-clear of an outage whose onset a persona teardown's
    // window routed as that onset was; the
    // parameters' names are free.
    expect(onlyCallArgs('setSessionNotifier')).toEqual([`${notifier}.notify`])
    expect(onlyCallProps('initOutageState').get('notify')).toMatch(
      new RegExp(`^\\((\\w+), (\\w+), (\\w+)\\) => \\{ void ${notifier}\\.notify\\(\\1, \\2, \\3\\);? \\}$`),
    )

    const props = onlyCallProps('createPersonaConnectionManager')
    expect(props.get('dryRun')).toBe('isDryRun()')
    expect(props.get('onStatus')).toStartWith('composePersonaStatusListeners(')
    const listeners = onlyCallArgs('composePersonaStatusListeners')
    expect(listeners).toHaveLength(5)
    expect(listeners[0]).toBe('(key, status) => { membershipStatus?.(key, status); membershipReadiness?.report(key) }')
    expect(listeners[1]).toBe(`createPersonaUpFlushListener(${notifier}, key => getAppliedPersona(key) !== undefined)`)
    // The controller is built after (and over) the manager, so the listener
    // reaches it through the module-scope holder, never the local const (which
    // would be in its temporal dead zone when the manager is built).
    expect(listeners[2]).toMatch(/^\((\w+), (\w+)\) => bringUps\?\.onConnectionStatus\(\1, \2\)$/)
    expect(listeners[2]).not.toContain(constOf('createPersonaBringUpController'))
    // Resolve reporting on the up notification, when the current client is
    // usable: the one importable restoration seam the harnesses also install,
    // reading the module-scope reporting holder at each status. What the seam
    // does on up is driven in 'production bring-up reaction recovery' below
    // and in tests/test-helpers/queued-ack.ts.
    expect(listeners[3]).toBe('createQueuedRestorationListener(() => deliveryReporting)')
    expect(importSource(SERVER_CODE, 'createQueuedRestorationListener')).toBe('./delivery-notices.ts')
    expect(callsOf('createQueuedRestorationListener')).toHaveLength(1)
    expect(listeners[4]).toBe("(key, status) => { if (status.state === 'up' && threadMemoryWorkAllowed(key)) ownPostLookups?.kick(key) }")
  })

  test('the Slack API base URL override (section 4): resolved once, inside main(), from process.env with the manager’s log, before the manager is built, and passed to it as slackApiUrl', () => {
    expect(importSource(SERVER_CODE, 'resolveSlackApiUrlOverride')).toBe('./persona-slack-clients.ts')
    const resolveAt = onlyCallOf('resolveSlackApiUrlOverride')
    expect(insideMain(resolveAt)).toBe(true)
    expect(resolveAt).toBeLessThan(onlyCallOf('createPersonaConnectionManager'))
    const managerProps = onlyCallProps('createPersonaConnectionManager')
    expect(onlyCallArgs('resolveSlackApiUrlOverride')).toEqual(['process.env', managerProps.get('log')!])
    expect(managerProps.get('log')).toBe('(line) => console.error(line)')
    expect(managerProps.get('slackApiUrl')).toBe(constOf('resolveSlackApiUrlOverride'))
  })

  test('only persona-slack-clients.ts names CSCB_SLACK_API_URL or its constant; no other src file reads the variable', () => {
    const offenders = srcFiles()
      .filter(([path]) => path !== 'src/persona-slack-clients.ts')
      .filter(([, source]) => /\bCSCB_SLACK_API_URL\b|\bSLACK_API_URL_OVERRIDE_ENV\b/.test(stripComments(source)))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })

  test('the notifier and the permission poller share one destination resolver: createPersonaDestinations built once, at module scope, and passed as `destinations` to both', () => {
    const resolver = constOf('createPersonaDestinations')
    expect(insideMain(onlyCallOf('createPersonaDestinations'))).toBe(false)
    expect(onlyCallProps('createPersonaNotifier').get('destinations')).toBe(resolver)
    expect(onlyCallProps('startPermissionPoller').get('destinations')).toBe(resolver)
  })

  // a stuck-prompt warning raised in a persona's teardown
  // window goes to the notifier, whose window writes it; the poller is handed
  // the one notifier main() builds.
  test('the permission poller\'s teardownNotices is the one persona notifier (createPersonaNotifier\'s constant), beside its destination hold', () => {
    const poller = onlyCallProps('startPermissionPoller')
    expect(poller.get('teardownNotices')).toBe(constOf('createPersonaNotifier'))
    expect(poller.get('destinationHold')).toBe(constOf('createPersonaDestinationHold'))
  })

  test('main() points the lookups at the manager: `connections = <manager>` once, inside main(), before the bring-up', () => {
    const manager = constOf('createPersonaConnectionManager')
    const assigns = assignmentsTo('connections')
    expect(assigns.map((a) => a.value)).toEqual([manager])
    expect(insideMain(assigns[0]!.at)).toBe(true)
    expect(assigns[0]!.at).toBeGreaterThan(onlyCallOf('createPersonaConnectionManager'))
    expect(assigns[0]!.at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
  })

  test('clientFor and identityFor are the persona-start lookups over the connection view of `connections` and the loaded config', () => {
    const view = SERVER_CODE.search(/\bconst\s+connectionView\b[^=]*=\s*\{/)
    expect(view).toBeGreaterThan(-1)
    const viewProps = objectProperties(SERVER_CODE.slice(SERVER_CODE.indexOf('=', view)))
    expect([...viewProps.keys()].sort()).toEqual(['identity', 'status', 'webClient'])
    for (const [query, value] of viewProps) {
      expect(value).toMatch(new RegExp(`^\\((\\w+)\\) => connections\\?\\.${query}\\(\\1\\)$`))
    }

    const loaded = loadedConfigName(SERVER_CODE)
    expect(constOf('createPersonaClientLookup')).toBe('clientFor')
    expect(onlyCallArgs('createPersonaClientLookup')).toEqual(['connectionView', `() => ${loaded}`])
    expect(constOf('createPersonaIdentityLookup')).toBe('identityFor')
    expect(onlyCallArgs('createPersonaIdentityLookup')).toEqual(['connectionView', `() => ${loaded}`])
  })

  test('the persona routing reads bot identities through identityFor and archives through archiveWrite; preparation uses clientFor', () => {
    const props = onlyCallProps('createPersonaRouting')
    expect(props.get('getBotIdentity')).toBe('identityFor')
    expect(props.has('getBotUserId')).toBe(false)
    expect(onlyCallProps('createDeliveryPreparation').get('clientFor')).toBe('clientFor')
    expect(props.get('archive')).toMatch(/^\((\w+), (\w+)\) => archiveWrite\?\.\(\1, \2\)$/)
  })

  // Both members are optional in SessionToolDeps (no claim falls back to the
  // ack tracker's own, no getter means no hand-off), so only this audit makes
  // sure production binds the real claim and reads each react's identity anew.
  const SESSION_TOOLS_CLAIM: keyof SessionToolDeps = 'claimReactAnswer'
  const SESSION_TOOLS_BOT_USER_ID: keyof SessionToolDeps = 'getBotUserId'
  test("the session tools claim through ack-tracker.ts's claimReactAnswer and read each react's bot user ID through identityFor at call time, the key passed through", () => {
    const props = objectProperties(spreadConstObject('sessionToolDeps'))
    expect(props.get(SESSION_TOOLS_CLAIM)).toBe('claimReactAnswer')
    expect(importSource(SERVER_CODE, 'claimReactAnswer')).toBe('./ack-tracker.ts')
    expect(indicesOf(/\b(?:function|let|const|var)\s+claimReactAnswer\b/g, SERVER_CODE)).toEqual([])
    const identity = constOf('createPersonaIdentityLookup')
    expect(props.get(SESSION_TOOLS_BOT_USER_ID)).toMatch(new RegExp(`^\\(?(\\w+)\\)? => ${identity}\\(\\1\\)\\?\\.botUserId$`))
    expect(indicesOf(new RegExp(`\\bsessionToolDeps\\s*\\.\\s*(?:${SESSION_TOOLS_CLAIM}|${SESSION_TOOLS_BOT_USER_ID})\\b`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('durable intake binds preparation to the shared queue, persona name resolver, wake hook and captured startup cap or host default on the production clock', () => {
    const props = onlyCallProps('createDeliveryPreparation')
    expect([...props.keys()].sort()).toEqual(['queue', 'resolveUserName', 'clientFor', 'wake', 'onPending', 'onReceived', 'tagMaxBytes', 'log', 'persona'].sort())
    expect(props.get('tagMaxBytes')).toBe('testTagMaxBytes ?? tagMaxBytesFor(process.platform)')
    expect(props.get('log')).toBe('(line) => console.error(line)')
    expect(props.get('log')).toBe(onlyCallProps('createPersonaConnectionManager').get('log')!)
    expect(props.get('persona')).toBe('getAppliedPersona')
    expect(props.get('queue')).toBe('deliveryQueue')
    expect(props.get('resolveUserName')).toBe('resolvePersonaUserName')
    expect(props.get('clientFor')).toBe('clientFor')
    expect(props.get('wake')).toMatch(/^\(?([a-zA-Z]+)\)? => deliveryQueueWake\.wake\(\1\)$/)
    expect(props.get('onPending')).toMatch(/^\(?([a-zA-Z]+)\)? => deliveryEngines\?\.wake\(\1\)$/)
    const routing = onlyCallProps('createPersonaRouting')
    expect(routing.get('prepare')).toMatch(/^\((\w+), (\w+)\) => deliveryPreparation\?\.prepare\(\1, \2\) \?\? Promise\.resolve\(\)$/)
    expect(routing.has('notify')).toBe(false)
  })

  // SR-2.4, SR-4.2: the reaction decision asks the manager's own Run Bot
  // Identities (never a set rebuilt from the personas), and the reaction-key
  // check the live queue. The routing is built at module scope, before main()
  // assigns `connections` and `deliveryQueue`, so each binding must read its
  // holder at every call; one bound to a copy taken at import would type-check
  // and answer as absent for the whole run.
  test('the persona routing asks the manager\'s Run Bot Identities through `connections` and the live queue\'s reaction keys through `deliveryQueue`, each read at call time: false and no answer while absent, then the instance\'s own answer', () => {
    const RUN_BOT: keyof PersonaRoutingDeps = 'isRunBotIdentity'
    const MANAGER_QUERY: keyof PersonaConnectionsModule.PersonaConnectionManager = 'isRunBotIdentity'
    const LOOKUP: keyof DeliveryQueue = 'lookupReactionKey'
    const SLACK_LOOKUP: keyof DeliveryQueue = 'lookupSlackKey'
    const ACCEPT: keyof DeliveryQueue = 'accept'
    const routing = onlyCallProps('createPersonaRouting')
    const runBot = routing.get(RUN_BOT)!
    expect(runBot).toMatch(new RegExp(`^\\(?(\\w+)\\)? => connections\\?\\.${MANAGER_QUERY}\\(\\1\\) \\?\\? false$`))
    const queue = objectProperties(routing.get('queue')!)
    // The branch's thread_hybrid intake also stores through acceptDecided.
    expect([...queue.keys()].sort()).toEqual([ACCEPT, 'acceptDecided', LOOKUP, SLACK_LOOKUP].sort())
    // The same holder as the Slack-key lookup (and preparation's queue, pinned above).
    for (const lookup of [LOOKUP, SLACK_LOOKUP]) {
      expect(queue.get(lookup)).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => deliveryQueue\\?\\.${lookup}\\(\\1, \\2\\)$`))
    }

    // The actual binding text, run with each holder a `let` set only after the bindings exist.
    const js = ts.transpileModule(`const value = { runBot: ${runBot}, lookup: ${queue.get(LOOKUP)} };`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText
    const live = new Function(`let connections, deliveryQueue;\n${js}\nreturn { value, setConnections: (v) => { connections = v }, setQueue: (v) => { deliveryQueue = v } };`)() as {
      value: { runBot(id: string): boolean; lookup(key: string, reactionKey: ReactionKey): QueueAcceptResult | undefined }
      setConnections(v: Pick<PersonaConnectionsModule.PersonaConnectionManager, 'isRunBotIdentity'>): void
      setQueue(v: Pick<DeliveryQueue, 'lookupReactionKey'>): void
    }
    const reactionKey: ReactionKey = { chat_id: 'C0WIRE', message_ts: '1.1', reactor: 'U0PERSON', emoji: 'eyes', change: 'added', event_ts: '1.2' }
    expect(live.value.runBot('U0BOT')).toBe(false)
    expect(live.value.lookup('alpha', reactionKey)).toBeUndefined()

    const asked: unknown[] = []
    const held: QueueAcceptResult = { status: 'duplicate', seq: 7 }
    live.setConnections({ isRunBotIdentity: (id) => { asked.push(id); return id === 'U0BOT' } })
    live.setQueue({ lookupReactionKey: (key, rk) => { asked.push([key, rk]); return held } })
    expect([live.value.runBot('U0BOT'), live.value.runBot('U0PERSON')]).toEqual([true, false])
    expect(live.value.lookup('alpha', reactionKey)).toBe(held)
    expect(asked).toEqual(['U0BOT', 'U0PERSON', ['alpha', reactionKey]])
  })

  test('archiveWrite is set only inside main(), to the persona archive writer over the name resolver source on clientFor', () => {
    const assigns = assignmentsTo('archiveWrite')
    expect(assigns.length).toBeGreaterThan(0)
    for (const { at } of assigns) expect(insideMain(at)).toBe(true)
    const writers = assigns.filter((a) => a.value !== 'undefined')
    expect(writers).toHaveLength(1)
    expect(writers[0]!.value).toStartWith('createPersonaArchiveWriter(')
    const call = SERVER_CODE.indexOf('createPersonaArchiveWriter', writers[0]!.at)
    const args = splitTopLevel(callArguments(SERVER_CODE, call))
    expect(args).toHaveLength(3)
    expect(args[1]).toBe('createPersonaNameResolverSource(clientFor)')
  })
})

// ---------------------------------------------------------------------------
// Static audit: the react hand-off (SR-6.2, SR-6.5)
// ---------------------------------------------------------------------------

/** The hand-off's factory and members; renaming one fails the typecheck. */
const REACT_HANDOFF_FACTORY: keyof typeof ReactHandoffModule = 'createReactHandoff'
const HANDOFF_ON_CLAIM: keyof ReactHandoff = 'onReactClaimed'
const HANDOFF_FORGET: keyof ReactHandoff = 'forget'
const HANDOFF_STOP: keyof ReactHandoff = 'stop'
const SESSION_TOOLS_REACT_CLAIMED: keyof SessionToolDeps = 'onReactClaimed'
const ROUTING_BOT_TOOL_INTAKE: keyof PersonaRouting = 'receiveBotToolReaction'
const LIFECYCLE_STOP_DELIVERY: keyof PersonaLifecycleDeps = 'stopDelivery'
const RELOAD_STOP_DELIVERY: keyof ReloadControllerDeps = 'stopDelivery'

/** The module-scope holder the session tools' onReactClaimed delegates to, read from that delegate. */
function reactHandoffHolder(): string {
  const delegate = objectProperties(spreadConstObject('sessionToolDeps')).get(SESSION_TOOLS_REACT_CLAIMED)
  const form = new RegExp(`^\\(?(\\w+)\\)? => (\\w+)\\?\\.${HANDOFF_ON_CLAIM}\\(\\1\\)$`)
  expect(delegate).toMatch(form)
  return delegate!.match(form)![2]!
}

/** shutdown()'s own statements in order: each one's code (whitespace collapsed) and whether it awaits outside a nested function. */
function shutdownStatements(): Array<{ code: string; awaits: boolean }> {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const shutdown = tree.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'shutdown')
  expect(shutdown?.body).toBeDefined()
  return shutdown!.body!.statements.map((statement) => {
    let awaits = false
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return
      if (ts.isAwaitExpression(node)) awaits = true
      ts.forEachChild(node, visit)
    }
    visit(statement)
    return { code: statement.getText(tree).replace(/\s+/g, ' '), awaits }
  })
}

// Every member is optional or a closure the type cannot tell from a stub or a
// copy taken at import, so only this audit makes sure production builds the
// one owner before any session can react, hands it each winning claim as it
// is, cancels a key's work as its teardown starts and drains it at shutdown.
// The owner's behaviour is tests/react-handoff.test.ts's; its composition with
// the real tools is tests/registry.test.ts's.
describe('main() builds the one react hand-off before MCP admission, the session tools hand it each winning claim, a persona stop cancels its key\'s work first and shutdown stops and drains it', () => {
  test('one owner, built at main()\'s own top level before Bun.serve and the start bring-up, into a module-scope holder declared with no initializer; the holder is named only where it is built, delegated to, forgotten and stopped', () => {
    expect(importSource(SERVER_CODE, REACT_HANDOFF_FACTORY)).toBe('./react-handoff.ts')
    expect(indicesOf(new RegExp(`\\b(?:function|let|const|var)\\s+${REACT_HANDOFF_FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])
    const built = onlyCallOf(REACT_HANDOFF_FACTORY)
    const holder = reactHandoffHolder()
    declaredOnce(holder)
    const decls = [...SERVER_CODE.matchAll(new RegExp(`^let\\s+${holder}\\s*:[^=\\n]+$`, 'gm'))]
    expect(decls).toHaveLength(1)
    expect(insideMain(decls[0]!.index!)).toBe(false)
    const assigned = assignmentsTo(holder)
    expect(assigned.map((a) => a.value)).toEqual([`${REACT_HANDOFF_FACTORY}({`])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
    expect(SERVER_CODE.indexOf(REACT_HANDOFF_FACTORY, assigned[0]!.at)).toBe(built)
    const serve = callsOf('Bun\\.serve')
    expect(serve).toHaveLength(1)
    for (const later of [serve[0]!, startResolution(SERVER_CODE).bringUpAt]) expect(built).toBeLessThan(later)
    // Its declaration, its assignment, the delegate, the two stopDelivery forgets and shutdown's stop.
    expect(indicesOf(new RegExp(`\\b${holder}\\b`, 'g'), SERVER_CODE)).toHaveLength(6)
    expect(indicesOf(new RegExp(`\\b${holder}\\?\\.${HANDOFF_FORGET}\\(`, 'g'), SERVER_CODE)).toHaveLength(2)
    expect(indicesOf(new RegExp(`\\b${holder}\\?\\.${HANDOFF_STOP}\\(`, 'g'), SERVER_CODE)).toHaveLength(1)
  })

  test('the session tools\' onReactClaimed hands each claim, unchanged and synchronously, to the holder read at each call: with no owner yet it does nothing, then the owner gets the very claim before the call returns', () => {
    const delegate = objectProperties(spreadConstObject('sessionToolDeps')).get(SESSION_TOOLS_REACT_CLAIMED)!
    const holder = reactHandoffHolder()
    expect(insideMain(SERVER_CODE.search(/\bconst\s+sessionToolDeps\b/))).toBe(false)
    expect(indicesOf(new RegExp(`\\bsessionToolDeps\\s*(?:\\.\\s*${SESSION_TOOLS_REACT_CLAIMED}\\b|\\[)`, 'g'), SERVER_CODE)).toEqual([])

    // The actual binding text, run with the holder a `let` set only after the binding exists.
    const js = ts.transpileModule(`const value = ${delegate};`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
    const live = new Function(`let ${holder};\n${js}\nreturn { value, install: (v) => { ${holder} = v } };`)() as {
      value(claim: unknown): unknown
      install(owner: { onReactClaimed(claim: unknown): void }): void
    }
    const claim = { chatId: 'C0WIRE', messageId: '1.1' }
    expect(live.value(claim)).toBeUndefined()
    const got: unknown[] = []
    live.install({ onReactClaimed: (c) => { got.push(c) } })
    expect(live.value(claim)).toBeUndefined()
    expect(got).toHaveLength(1)
    expect(got[0]).toBe(claim)
  })

  test("the owner reads the applied personas of the configuration in effect and A's confirmed identity through identityFor, gives A's reaction to the one routing's bot-tool intake read at each call, and runs on the real clock, the live shutdown flag and the server log", () => {
    const props = onlyCallProps(REACT_HANDOFF_FACTORY)
    const members: Array<keyof ReactHandoffDeps> = ['getAppliedPersonas', 'getBotIdentity', 'receiveBotToolReaction', 'clock', 'isShuttingDown', 'log']
    expect([...props.keys()].sort()).toEqual([...members].sort())
    expect(props.get('getAppliedPersonas')).toBe(`() => ${loadedConfigName(SERVER_CODE)}?.personas.filter(isSupportedPersona) ?? []`)
    expect(props.get('getBotIdentity')).toBe(constOf('createPersonaIdentityLookup'))
    // The routing is built at module scope; the closure names it, so no copy of its method is taken.
    const routing = constOf('createPersonaRouting')
    expect(insideMain(onlyCallOf('createPersonaRouting'))).toBe(false)
    expect(props.get('receiveBotToolReaction')).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => ${routing}\\.${ROUTING_BOT_TOOL_INTAKE}\\(\\1, \\2\\)$`))
    // The one intake path: its member name and that call.
    expect(indicesOf(new RegExp(`\\b${ROUTING_BOT_TOOL_INTAKE}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    const clock = objectProperties(props.get('clock')!)
    const clockMembers: Array<keyof ReactHandoffClock> = ['now', 'setTimeout', 'clearTimeout']
    expect([...clock.keys()].sort()).toEqual([...clockMembers].sort())
    expect(clock.get('now')).toBe('() => Date.now()')
    expect(clock.get('setTimeout')).toMatch(/^\((\w+), (\w+)\) => globalThis\.setTimeout\(\1, \2\)$/)
    expect(clock.get('clearTimeout')).toMatch(/^\(?(\w+)\)? => globalThis\.clearTimeout\(\1(?: as [^()]+)?\)$/)
    expect(props.get('isShuttingDown')).toBe('() => shuttingDown')
    expect(props.get('log')).toMatch(/^\(\s*(\w+)\s*\)\s*=>\s*console\.error\(\s*\1\s*\)$/)
  })

  // The lifecycle calls stopDelivery when a teardown is submitted, without
  // awaiting it, so only its synchronous first part runs then; the forget must
  // be in it, not behind an await or the later routing forget.
  test.each<[string, string, string]>([
    ["the persona lifecycle's", 'createPersonaLifecycle', LIFECYCLE_STOP_DELIVERY],
    ["the reload controller's", 'createReloadController', RELOAD_STOP_DELIVERY],
  ])("%s stopDelivery forgets the key's react hand-off work as its first statement, before the delivery engines' forget and any await", (_label, factory, member) => {
    const holder = reactHandoffHolder()
    const body = onlyCallProps(factory).get(member)
    // The persona lifecycle's also stops the branch's membership discovery for the key before the engines' forget.
    expect(body).toMatch(new RegExp(`^async \\(?(\\w+)\\)? => \\{ ${holder}\\?\\.${HANDOFF_FORGET}\\(\\1\\); (?:membershipScanner\\?\\.stop\\(\\1\\); membershipReadiness\\?\\.forget\\(\\1\\); )?const \\w+ = deliveryEngines\\?\\.forget\\(\\1\\);`))
    expect(body!.indexOf('await')).toBeGreaterThan(body!.indexOf(`${holder}?.${HANDOFF_FORGET}(`))
  })

  test('shutdown stops the owner after raising shuttingDown and before its first await, and awaits the drain stop returns before preparation and the queue stop', () => {
    const holder = reactHandoffHolder()
    const statements = shutdownStatements()
    const only = (re: RegExp): number => {
      const at = statements.flatMap((s, i) => (re.test(s.code) ? [i] : []))
      expect([String(re), at.length]).toEqual([String(re), 1])
      return at[0]!
    }
    const raised = only(/^shuttingDown = true;?$/)
    const stopped = only(new RegExp(`^const (\\w+) = ${holder}\\?\\.${HANDOFF_STOP}\\(\\);?$`))
    const drain = statements[stopped]!.code.match(/^const (\w+) =/)![1]!
    const drained = only(new RegExp(`^await ${drain};?$`))
    expect(raised).toBeLessThan(stopped)
    expect(statements.findIndex((s) => s.awaits)).toBeGreaterThan(stopped)
    expect(drained).toBeLessThan(only(/^await deliveryPreparation\?\.stop\(\);?$/))
    expect(drained).toBeLessThan(only(/^await deliveryQueue\?\.stop\(\);?$/))
    // The drain is named only where it is taken and awaited.
    expect(statements.filter((s) => new RegExp(`\\b${drain}\\b`).test(s.code))).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
// Static audit: only a serving persona is relaunched; the restart delay
// ---------------------------------------------------------------------------

describe('server.ts gates every relaunch on the persona\'s connection and reads the restart delay from the applied config', () => {
  test('the relaunch gate is built once, inside main(), over the connection manager and the bring-up controller\'s outcomes', () => {
    constOf('createPersonaRelaunchGate')
    const at = onlyCallOf('createPersonaRelaunchGate')
    expect(insideMain(at)).toBe(true)
    expect(at).toBeGreaterThan(onlyCallOf('createPersonaBringUpController'))
    const args = onlyCallArgs('createPersonaRelaunchGate')
    expect(args).toHaveLength(3)
    expect(args[0]).toBe(constOf('createPersonaConnectionManager'))
    expect(args[2]).toBe(constOf('createPersonaBringUpController'))
  })

  test('the restart module asks the gate before it touches a persona: canRestart is the gate', () => {
    expect(onlyCallProps('initRestart').get('canRestart')).toBe(constOf('createPersonaRelaunchGate'))
  })

  test('the restart module\'s launch passes the live applied config (read at call time), the gate to launchSession as canLaunch, and the escalate-dead verdict it is handed as deadEvidence', () => {
    const gate = constOf('createPersonaRelaunchGate')
    const binding = onlyCallProps('initRestart').get('launchSession')!
    expect(binding).toContain('launchSession(')
    const args = onlyCallArgs('launchSession')
    expect(args).toHaveLength(3)
    // The live applied set a confirmed reload swaps, never the start-time config.
    expect(args[1]).toBe(loadedConfigName(SERVER_CODE))
    const options = objectProperties(args[2]!)
    expect(options.get('canLaunch')).toBe(gate)
    // The binding's fourth parameter, `RestartDeps.launchSession`'s verdict,
    // is what it passes on, unchanged: the relaunch after an escalate-dead
    // answer carries that verdict into the ladder.
    const params = splitTopLevel(binding.slice(...balancedAfter(binding, 0, '(', ')')))
    expect(params).toHaveLength(4)
    expect(params[0]).toBe(args[0])
    expect(options.get('deadEvidence')).toBe(params[3])
    expect([...options.keys()].sort()).toEqual(['canLaunch', 'deadEvidence'])
  })

  // restart recovery is never authorized by installation discovery.
  test('restart production wiring has no kill dependency', () => {
    expect(onlyCallProps('initRestart').has('killSession')).toBe(false)
    // The compatibility factory is declared but never built for production.
    expect(indicesOf(/(?<![\w.$]|function\s+)_buildKillSessionAdapter\s*\(/g, SERVER_CODE)).toHaveLength(0)
    // getAppliedPersona reads the holder at call time (pinned in tests/reload-wiring.test.ts).
    expect(indicesOf(/\bfunction\s+getAppliedPersona\s*\(/g, SERVER_CODE)).toHaveLength(1)
  })

  // the clock the adapter's kill retry waits on is the
  // production one, imported from src/kill-retry.ts: no copy or test clock
  // declared in server.ts.
  test('the production kill-retry clock is the one src/kill-retry.ts exports, imported, never declared in server.ts', () => {
    expect(importSource(SERVER_CODE, KILL_RETRY_PRODUCTION_CLOCK)).toBe('./kill-retry.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${KILL_RETRY_PRODUCTION_CLOCK}\\b`, 'g'), SERVER_CODE)).toEqual([])
  })

  // main installs the persona kill retry's
  // keep-going query once, over the server's up predicate and its
  // shutting-down flag, before anything can kill (the start sweep, the
  // restart module, the start bring-up).
  test('the kill retry\'s keep-going query is installed once in main(), over isPersonaUp and the shutting-down flag, before the start sweep and the restart module', () => {
    const at = onlyCallOf('setPersonaKillKeepGoingQuery')
    expect(insideMain(at)).toBe(true)
    const props = onlyCallProps('setPersonaKillKeepGoingQuery')
    expect([...props.keys()].sort()).toEqual(['isPersonaUp', 'isShuttingDown'])
    expect(props.get('isPersonaUp')).toBe(constOf('createPersonaUpPredicate'))
    expect(props.get('isShuttingDown')).toBe('() => shuttingDown')
    expect(importSource(SERVER_CODE, 'setPersonaKillKeepGoingQuery')).toBe('./session-manager.ts')
    expect(at).toBeLessThan(onlyCallOf('reconcileOrphans'))
    expect(at).toBeLessThan(onlyCallOf('initRestart'))
    expect(at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
  })

  test('the health check\'s work list is built over the loaded config with the gate', () => {
    expect(onlyCallProps('initHealthCheck').get('getPersonas')).toContain('buildPersonaWorkList(')
    expect(onlyCallArgs('buildPersonaWorkList')).toEqual([loadedConfigName(SERVER_CODE), constOf('createPersonaRelaunchGate')])
  })

  test('getRestartDelay reads session_restart_delay from the config main() loaded', () => {
    const { loaded, assignAt, createAt } = startResolution(SERVER_CODE)
    const delay = onlyCallProps('initRestart').get('getRestartDelay')?.match(/^\(\) => (\w+)\.session_restart_delay$/)
    expect(delay).not.toBeNull()
    // The start-time config: declared once, inside main(), before the reload
    // controller (whose onApplied also reads it), and assigned from the loaded
    // config after the start resolution set it.
    const startTime = delay![1]!
    const decls = [...SERVER_CODE.matchAll(new RegExp(`\\b(?:let|const|var)\\s+${startTime}\\b[^\\n]*`, 'g'))]
    expect(decls.map((d) => d[0].trim())).toEqual([`let ${startTime}!: PersonaConfig`])
    expect(insideMain(decls[0]!.index!)).toBe(true)
    expect(decls[0]!.index!).toBeLessThan(createAt)
    const assignments = assignmentsTo(startTime)
    expect(assignments.map((a) => a.value)).toEqual([loaded])
    expect(insideMain(assignments[0]!.at)).toBe(true)
    expect(assignments[0]!.at).toBeGreaterThan(assignAt)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the UNAVAILABLE retry timers
//
// A trigger reaches a persona's retry timer only through the controller
// main() installs as the outage state's trigger sink, so the install must
// come before the start bring-up's launches (the first attempts that can arm
// one); shutdown stops every timer. What the controller does (the waits, the
// stop rules, close refusing later arms) is driven on a fake clock in
// tests/unavailable-retry.test.ts; the teardown's stop is pinned in
// tests/reload-wiring.test.ts. Pinned here: placement, and which production
// function backs each of the full-mode retry action's stop and in-flight
// reads, and what the restart module's arm hook arms.
// ---------------------------------------------------------------------------

describe('main() installs one UNAVAILABLE retry controller as the trigger sink before the start bring-up, and shutdown stops every retry timer', () => {
  test('the controller is built exactly once, in main()\'s own statement list (not at module scope, behind no branch), on the production clock, and handed to the module-scope handle shutdown reads', () => {
    const at = onlyCallOf('createUnavailableRetryController')
    const controller = constOf('createUnavailableRetryController')
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${controller}\\s*=\\s*createUnavailableRetryController\\s*\\(`))
    expect(decl).toBeLessThan(at)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    expect(importSource(SERVER_CODE, 'createUnavailableRetryController')).toBe('./unavailable-retry.ts')
    expect(indicesOf(/\b(?:let|const|var|function)\s+createUnavailableRetryController\b/g, SERVER_CODE)).toEqual([])

    // The production clock: none given (the controller's default is the
    // system clock), or the system clock by name.
    const clock = onlyCallProps('createUnavailableRetryController').get('clock')
    expect([undefined, 'SYSTEM_PERSONA_CONNECTION_CLOCK']).toContain(clock)
    if (clock !== undefined) expect(importSource(SERVER_CODE, clock)).toBe('./persona-connections.ts')

    // The one handle shutdown reads: a module-scope `let`, assigned only
    // this controller, once, in main()'s own statement list after it is built.
    const handles = [...SERVER_CODE.matchAll(/^let\s+(\w+)\s*:\s*UnavailableRetryController\s*\|\s*undefined\s*$/gm)]
    expect(handles).toHaveLength(1)
    const handle = handles[0]![1]!
    expect(insideMain(handles[0]!.index!)).toBe(false)
    const assigned = assignmentsTo(handle)
    expect(assigned.map((a) => a.value)).toEqual([controller])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
    expect(assigned[0]!.at).toBeGreaterThan(at)
  })

  test('it is the trigger sink of the one initOutageState call, in main()\'s own statement list, after the controller is built and before the start bring-up and the restart module', () => {
    const controller = constOf('createUnavailableRetryController')
    const install = onlyCallOf('initOutageState')
    expect(onlyCallProps('initOutageState').get('triggerSink')).toBe(controller)
    expect(atMainTopLevel(SERVER_CODE, install)).toBe(true)
    expect(install).toBeGreaterThan(onlyCallOf('createUnavailableRetryController'))
    expect(install).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    expect(install).toBeLessThan(onlyCallOf('initRestart'))
    // Nothing else names a trigger sink in server.ts.
    expect(indicesOf(/\btriggerSink\b/g, SERVER_CODE)).toHaveLength(1)
  })

  test('shutdown stops every retry timer exactly once, with the shutdown reason: after the shutting-down flag is raised, right after cancelAllRestartTimers, and before the HTTP server stops', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const inShutdown = (at: number) => at > start && at < end
    const handle = SERVER_CODE.match(/^let\s+(\w+)\s*:\s*UnavailableRetryController\s*\|\s*undefined\s*$/m)![1]!

    const closes = indicesOf(new RegExp(`\\b${handle}\\s*\\?\\.\\s*close\\s*\\(\\s*UNAVAILABLE_RETRY_STOP_SHUTDOWN\\s*\\)`, 'g'), SERVER_CODE)
    expect(closes).toHaveLength(1)
    const at = closes[0]!
    expect(inShutdown(at)).toBe(true)
    expect(importSource(SERVER_CODE, 'UNAVAILABLE_RETRY_STOP_SHUTDOWN')).toBe('./unavailable-retry.ts')
    // No other stop of every timer anywhere in server.ts.
    expect(indicesOf(new RegExp(`\\b${handle}\\s*[?!]?\\.\\s*(?:close|stopAll)\\s*\\(`, 'g'), SERVER_CODE)).toEqual([at])
    const controller = constOf('createUnavailableRetryController')
    expect(indicesOf(new RegExp(`\\b${controller}\\s*[?!]?\\.\\s*(?:close|stopAll)\\s*\\(`, 'g'), SERVER_CODE)).toEqual([])

    // After the flag is raised (so no launch that meets UNAVAILABLE after it
    // is mistaken for live work), beside the restart timers' cancel.
    const raises = indicesOf(/(?<![\w.$])shuttingDown\s*=\s*true\b/g, SERVER_CODE)
    expect(raises).toHaveLength(1)
    expect(inShutdown(raises[0]!)).toBe(true)
    expect(at).toBeGreaterThan(raises[0]!)
    const cancels = indicesOf(/(?<![\w.$])cancelAllRestartTimers\s*\(\s*\)/g, SERVER_CODE).filter(inShutdown)
    expect(cancels).toHaveLength(1)
    expect(SERVER_CODE.slice(balancedAfter(SERVER_CODE, cancels[0]!, '(', ')')[1] + 1, at).replace(/[\s;]/g, '')).toBe('')

    // Before the HTTP server stops, and before shutdown first yields.
    const httpStops = indicesOf(/\bhttpServer\s*\.\s*stop\s*\(/g, SERVER_CODE).filter(inShutdown)
    expect(httpStops).toHaveLength(1)
    expect(at).toBeLessThan(httpStops[0]!)
    const firstAwait = SERVER_CODE.slice(start, end).search(/\bawait\b/)
    expect(firstAwait).toBeGreaterThan(-1)
    expect(at).toBeLessThan(start + firstAwait)
  })

  // A stub for any of these dependencies type-checks, so only this audit
  // makes sure production binds the real one: a stub in-flight or cap read
  // would still launch over an in-flight launch or past the cap. Only these
  // members are pinned, not the full key set.

  // the restart module's arm hook is optional (absent, nothing
  // is armed), so a production wiring that dropped it, or bound it to a stub
  // or another controller, would type-check and pass every behaviour suite
  // while an `unknown` liveness reading armed no retry. What the hook's call
  // does is tested in tests/restart.test.ts; pinned here: its binding.
  test('the restart module\'s arm hook (armRetryTimer) arms this controller for the persona it is given, with the read-error cause', () => {
    const controller = constOf('createUnavailableRetryController')
    const hook = onlyCallProps('initRestart').get('armRetryTimer')
    expect(hook).toBeDefined()
    // `(key) => { <controller>.arm(key, { kind: UNAVAILABLE_RETRY_CAUSE_READ_ERROR }) }`,
    // or the same call as an expression body; the parameter's name is free.
    const arm = `${controller}\\.arm\\(\\1, \\{ kind: UNAVAILABLE_RETRY_CAUSE_READ_ERROR \\}\\)`
    expect(hook).toMatch(new RegExp(`^\\(?(\\w+)\\)? => (?:\\{ ${arm};? \\}|${arm})$`))
    expect(importSource(SERVER_CODE, 'UNAVAILABLE_RETRY_CAUSE_READ_ERROR')).toBe('./unavailable-retry.ts')
    // The controller is built before the restart module is initialised.
    expect(onlyCallOf('createUnavailableRetryController')).toBeLessThan(onlyCallOf('initRestart'))
  })

  // the health check's retry-timer read and arm are optional
  // (absent, the tick arms nothing), so a production wiring that dropped
  // either, bound the read to a constant or another controller, or armed with
  // a no-op or another cause would type-check and pass every behaviour suite
  // while a persona whose retry stopped with its tmux-unavailable outage still
  // raised was never attempted again. What the tick does with them is tested
  // in tests/health-check.test.ts; pinned here: their bindings. The arm is
  // server.ts's one ENVIRONMENT arm path (armEnvironmentRetryTimer), which the
  // tmux-unavailable retry check's production deps also bind.
  test('the health check\'s retry-timer read (isRetryArmed) is this controller\'s isArmed, and its arm (armRetryTimer) is server.ts\'s one ENVIRONMENT arm path, armEnvironmentRetryTimer, which arms this controller, through its one module-scope handle, for the persona it is given, with the environment cause', () => {
    // Tied to src by type: renaming any of these fails the typecheck.
    const TICK_READ: keyof HealthCheckDeps = 'isRetryArmed'
    const TICK_ARM: keyof HealthCheckDeps = 'armRetryTimer'
    const IS_ARMED: keyof UnavailableRetryController = 'isArmed'
    const ARM: keyof UnavailableRetryController = 'arm'
    const CAUSE: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_CAUSE_ENVIRONMENT'

    const controller = constOf('createUnavailableRetryController')
    declaredOnce(controller)
    const props = onlyCallProps('initHealthCheck')

    // `(key) => <controller>.isArmed(key)`; the parameter's name is free.
    const read = props.get(TICK_READ)
    expect(read).toBeDefined()
    expect(read).toMatch(new RegExp(`^\\(?(\\w+)\\)? => ${controller}\\.${IS_ARMED}\\(\\1\\)$`))

    // The arm is server.ts's one ENVIRONMENT arm path, a module-scope
    // function (not imported) whose whole body arms, with the ENVIRONMENT
    // cause, the persona it is given, on the retry controller's one
    // module-scope handle, read at call time; that handle is assigned exactly
    // once, in main(), this controller (so nothing is armed before it exists,
    // and never on a second controller).
    const hook = props.get(TICK_ARM)
    expect(hook).toBe(ENVIRONMENT_ARM)
    expect(importSource(SERVER_CODE, ENVIRONMENT_ARM)).toBeUndefined()
    const { params, body } = moduleFunction(ENVIRONMENT_ARM)
    expect(params).toHaveLength(1)
    const handle = retryHandle()
    expect(body.replace(/\s+/g, ' ').trim()).toMatch(
      new RegExp(`^${handle}\\?\\.${ARM}\\(${params[0]}, \\{ kind: ${CAUSE} \\}\\);?$`),
    )
    const assigned = assignmentsTo(handle)
    expect(assigned.map((a) => a.value)).toEqual([controller])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
    // The one arm path: the ENVIRONMENT cause is named only by its import and
    // this function; server.ts's only other arm is the restart module's
    // read-error hook (pinned above); and the function is named only at its
    // declaration, the tick's binding and the tmux-unavailable retry check's
    // production deps' `armRetryTimer` (which the
    // session-disconnect handler and the routing's arm decide through).
    expect(indicesOf(new RegExp(`\\b${CAUSE}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    const arms = indicesOf(new RegExp(`\\.\\s*${ARM}\\s*\\(`, 'g'), SERVER_CODE)
    expect(arms).toHaveLength(2)
    expect(withinCall(arms, onlyCallOf('initRestart'))).toBe(1)
    expect(indicesOf(new RegExp(`\\b${ENVIRONMENT_ARM}\\b`, 'g'), SERVER_CODE)).toHaveLength(3)
    const CHECK_ARM: keyof TmuxUnavailableRetryDeps = 'armRetryTimer'
    expect(retryCheckDeps().props.get(CHECK_ARM)).toBe(ENVIRONMENT_ARM)
    // The retry module's own cause: imported, never declared or shadowed here.
    expect(importSource(SERVER_CODE, CAUSE)).toBe('./unavailable-retry.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${CAUSE}\\b`, 'g'), SERVER_CODE)).toEqual([])

    // The controller is built before the health check is initialised.
    expect(onlyCallOf('createUnavailableRetryController')).toBeLessThan(onlyCallOf('initHealthCheck'))
  })
})

// ---------------------------------------------------------------------------

//

// nothing that shutdown already stops ends it: a wiring that dropped the
// stop-all, ran it after the agent-director client is closed, or ran it only
// after shutdown's awaits would type-check and pass every behaviour suite

// starts after it) is tested in tests/session-manager.test.ts and through the
// recovery harness; pinned here: where shutdown calls it.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Static audit: the one live-row sequence registry
//
// The session manager answers "not installed" and false with no registry
// installed, and the restart work's running query is optional (absent, no
// sequence runs), so a wiring that dropped the install, built a second
// registry, installed it after the start pass, dropped the restart query or
// the shutdown close, or closed it after the client is released would
// type-check and pass every behaviour suite while a launch path raced a
// running sequence, a restart ran over it, or a sequence made calls during
// shutdown. What the registry, the gates and the stops do is tested in
// tests/live-row-sequence.test.ts, tests/session-manager.test.ts,
// tests/restart.test.ts and through the recovery and reload harnesses;
// "blocks a retry" is pinned in inFlightBindings, the routing's
// sequence/wait member in the routing describe and the teardown's stop in
// tests/reload-wiring.test.ts; pinned here: the build, the install, the
// restart query and the shutdown close.
// ---------------------------------------------------------------------------

describe('main() builds the one live-row sequence registry and installs it before the start pass, the restart work asks its running query, and shutdown closes it once before the client is released', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof LiveRowSequenceModule = 'createLiveRowSequenceRegistry'
  const BUILDER: keyof typeof SessionManagerModule = 'buildLiveRowSequenceDeps'
  const INSTALL: keyof typeof SessionManagerModule = 'setLiveRowSequenceRegistry'
  const ATTEMPT: keyof typeof UnavailableRetryModule = 'runDetachedRecoveryAttempt'
  const CLOSE: keyof LiveRowSequenceRegistry = 'close'
  const RESTART_QUERY: keyof RestartDeps = 'isLiveRowSequenceRunning'
  const DEPS: keyof LiveRowSequenceRegistryOptions = 'deps'
  const RUN_ATTEMPT: keyof LiveRowSequenceRegistryOptions = 'runAttempt'
  const RUN_OUTSIDE_ATTEMPT: keyof LiveRowSequenceRegistryOptions = 'runOutsideAttempt'
  const OUTSIDE_ATTEMPTS: keyof typeof UnavailableRetryModule = 'runOutsideAttempts'
  const RESTART_GATE: keyof typeof SessionManagerModule = 'liveRowSequenceGate'

  /** The module-scope holder shutdown() closes: `let <name>: LiveRowSequenceRegistry | undefined`. */
  function holder(): string {
    const match = SERVER_CODE.match(/^let\s+(\w+)\s*:\s*LiveRowSequenceRegistry\s*\|\s*undefined\s*$/m)
    expect(match).not.toBeNull()
    return match![1]!
  }

  test('the registry is built exactly once, in main()\'s own statement list, from the sequence module, over the session manager\'s one dependency builder (the retry controller\'s arm, the system clock, the server log and the applied configuration read at call time), production\'s detached attempt runner and its outside-every-attempt runner', () => {
    expect(importSource(SERVER_CODE, FACTORY)).toBe('./live-row-sequence.ts')
    expect(importSource(SERVER_CODE, BUILDER)).toBe('./session-manager.ts')
    expect(importSource(SERVER_CODE, ATTEMPT)).toBe('./unavailable-retry.ts')
    expect(importSource(SERVER_CODE, OUTSIDE_ATTEMPTS)).toBe('./unavailable-retry.ts')
    for (const name of [FACTORY, BUILDER, ATTEMPT, OUTSIDE_ATTEMPTS, INSTALL]) {
      expect([name, indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
    }
    const registry = constOf(FACTORY)
    declaredOnce(registry)
    expect(atMainTopLevel(SERVER_CODE, SERVER_CODE.search(new RegExp(`\\bconst\\s+${registry}\\s*=\\s*${FACTORY}\\s*\\(`)))).toBe(true)
    const props = onlyCallProps(FACTORY)
    expect([...props.keys()].sort()).toEqual([DEPS, RUN_ATTEMPT, RUN_OUTSIDE_ATTEMPT].sort())
    expect(props.get(RUN_ATTEMPT)).toBe(ATTEMPT)
    // An old-life wait runs outside every recovery attempt: the unavailable
    // retry module's runner, bare or as a pass-through arrow.
    const outside = props.get(RUN_OUTSIDE_ATTEMPT)!
    expect(outside === OUTSIDE_ATTEMPTS || new RegExp(`^\\(?(\\w+)\\)? => ${OUTSIDE_ATTEMPTS}\\(\\1\\)$`).test(outside)).toBe(true)
    // Named in server.ts only at its import and this member.
    expect(indicesOf(new RegExp(`\\b${OUTSIDE_ATTEMPTS}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    expect(props.get(DEPS)!.startsWith(`${BUILDER}(`)).toBe(true)
    const deps = onlyCallProps(BUILDER)
    // The kill-failure alerts are the builder's default, the installed instance.
    expect([...deps.keys()].sort()).toEqual(['appliedConfig', 'clock', 'log', 'retryArm'])
    expect(deps.get('retryArm')).toBe(constOf('createUnavailableRetryController'))
    expect(deps.get('clock')).toBe('SYSTEM_PERSONA_CONNECTION_CLOCK')
    expect(importSource(SERVER_CODE, 'SYSTEM_PERSONA_CONNECTION_CLOCK')).toBe('./persona-connections.ts')
    expect(deps.get('log')).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
    expect(deps.get('appliedConfig')).toBe(`() => ${loadedConfigName(SERVER_CODE)}`)
    // Built after the retry controller whose arm it takes.
    expect(onlyCallOf(FACTORY)).toBeGreaterThan(onlyCallOf('createUnavailableRetryController'))
  })

  test('it is installed in the session manager exactly once, with that registry, in main()\'s own statement list, after the latch\'s install and before the restart module, the start bring-up and the health check; the shutdown holder is assigned it once there', () => {
    const registry = constOf(FACTORY)
    const at = onlyCallOf(INSTALL)
    expect(onlyCallArguments(SERVER_CODE, INSTALL).trim()).toBe(registry)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(onlyCallOf('setConflictLatch'))
    expect(at).toBeGreaterThan(onlyCallOf(FACTORY))
    for (const later of [onlyCallOf('initRestart'), startResolution(SERVER_CODE).bringUpAt, onlyCallOf('initHealthCheck')]) expect(at).toBeLessThan(later)
    // Named in server.ts only at its import and this call.
    expect(indicesOf(new RegExp(`\\b${INSTALL}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    const assigned = assignmentsTo(holder())
    expect(assigned.map((a) => a.value)).toEqual([registry])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
  })

  // the bare running query would refuse a restart over an
  // old-life wait on the persona's own row without arming its retry timer,
  // so nothing would retry it once the wait is over.
  test('the restart work uses liveRowSequenceGate to arm old-life retries; the bare running query only guards reconnect deferral and delivery holds', () => {
    const query = onlyCallProps('initRestart').get(RESTART_QUERY)
    expect(query).toMatch(new RegExp(`^\\(?(\\w+)\\)? => ${RESTART_GATE}\\(\\1, '[^']+'\\)$`))
    expect(importSource(SERVER_CODE, RESTART_GATE)).toBe('./session-manager.ts')
    // The gate: named only at its import and this member.
    const gates = indicesOf(new RegExp(`\\b${RESTART_GATE}\\b`, 'g'), SERVER_CODE)
    expect(gates).toHaveLength(2)
    expect(withinCall(gates, onlyCallOf('initRestart'))).toBe(1)
    // GONE recovery must keep a running sequence from rearming reconnect
    // deferral or allowing delivery keys, without replacing the restart gate.
    expect(importSource(SERVER_CODE, SEQUENCE_RUNNING)).toBe('./session-manager.ts')
    const calls = callsOf(SEQUENCE_RUNNING)
    expect(calls).toHaveLength(3)
    expect(withinCall(calls, onlyCallOf('initRestart'))).toBe(0)
    const [start, end] = exportedFunctionBody('_buildReconnectSessionAdapter')
    expect(calls.filter(at => at > start && at < end)).toHaveLength(2)
    const adapter = SERVER_CODE.slice(start, end)
    // Four MCP deferral paths share a per-invocation closure. Its captures
    // precede run's awaits: reading the current request/run inside the helper
    // would let an old completion move a newer continuation's deadline.
    const invocations = indicesOf(/\breturn async key =>/g, adapter)
    expect(invocations).toHaveLength(1)
    const invocation = adapter.slice(...balancedAfter(adapter, invocations[0]!, '{', '}'))
    const captures = 'const life = getDeliveryLifecycle(), request = life?.coveredReconnect(key), runBefore = life?.coveredReconnectRun(key)'
    expect(invocation.trim().startsWith("if (!ownRowRetryReadGoes(key)) return 'transient'")).toBe(true)
    expect(invocation.indexOf(captures)).toBeLessThan(invocation.indexOf('await '))
    expect(invocation.replace(/\s+/g, ' ')).toContain(`${captures} const ownership = { life, request, run: runBefore }`)
    const helperDecls = indicesOf(/\bconst deferMcpReconnect\s*=/g, adapter)
    expect(helperDecls).toHaveLength(1)
    expect(helperDecls[0]).toBeGreaterThan(invocations[0]!)
    expect(invocation).toContain('const deferMcpReconnect = (): void => {')
    const helper = adapter.slice(...balancedAfter(adapter, helperDecls[0]!, '{', '}'))
    expect(helper.replace(/\s+/g, ' ').trim()).toBe(
      `if (life !== getDeliveryLifecycle()) return if (mayScheduleMcpReconnect(life, key, request, runBefore) && !${SEQUENCE_RUNNING}(key)) life?.defer(key)`,
    )
    expect(adapter).toContain('const run = async (key: string, deferMcpReconnect: () => void, ownership: McpReconnectOwnership)')
    expect(onlyCallArguments(adapter, 'run').trim()).toBe('key, deferMcpReconnect, ownership')
    expect(invocation.indexOf('const result = await run(')).toBeGreaterThan(invocation.indexOf('const deferMcpReconnect'))
    // Both the inner operation and its callee retain the original capture.
    // Each awaited boundary checks it before dispatch or outer deferral.
    const runBody = adapter.slice(...balancedAfter(adapter, adapter.indexOf('const run = async'), '{', '}'))
    const runCode = runBody.replace(/\s+/g, ' ')
    expect(runCode).toContain('const life = ownership.life const ownsReconnect = () => ownsMcpReconnect(getDeliveryLifecycle(), key, ownership)')
    expect(runCode).toContain("if (!ownsReconnect()) return 'transient' if (stopExpiredCoveredReconnect(key))")
    expect(runCode).toContain("const upgrade = await inspectPersonaUpgrade(key, getPersona?.(key) ?? appliedPersona(key), false, options) if (!ownRowRetryReadGoes(key)) return 'confirmation-cancelled' if (!ownsReconnect()) return 'transient'")
    expect(runCode).toContain("if (life && !await life.recoverBeforeReconnect(key)) { deferMcpReconnect(); return 'transient' } if (!ownRowRetryReadGoes(key)) return 'confirmation-cancelled' if (!ownsReconnect()) return 'transient'")
    const statusAt = runBody.indexOf('const st = await qualifyPersonaOwnRowRead(')
    const statusGuard = runBody.indexOf("if (!ownsReconnect()) return 'transient'", statusAt)
    expect(statusAt).toBeGreaterThan(0)
    expect(statusGuard).toBeGreaterThan(statusAt)
    expect(statusGuard).toBeLessThan(runBody.indexOf('const latchedNow'))
    expect(runCode).toContain('promptRowReconnectVerdict(key, state, latchedNow, options.noNotice, ownership)')
    expect(runCode).toContain("if (!ownsReconnect()) return 'transient' const result = await reconnectMcpWithCause(key, latchRowStateRead(state), undefined, { ownership, retryStoreBusy: options.retryStoreBusy })")
    expect(onlyCallArguments(runBody, 'reconnectMcpWithCause').trim()).toBe('key, latchRowStateRead(state), undefined, { ownership, retryStoreBusy: options.retryStoreBusy }')
    expect(invocation.replace(/\s+/g, ' ')).toContain("const result = await run(key, deferMcpReconnect, ownership) if (!ownRowRetryReadGoes(key) || result === 'confirmation-cancelled') return 'transient' if (!ownsMcpReconnect(getDeliveryLifecycle(), key, ownership)) return result === 'retry-disabled' ? 'transient' : result")
    const defers = callsOf('deferMcpReconnect')
    expect(defers).toHaveLength(4)
    expect(defers.every(at => at > start && at < end)).toBe(true)
    for (const branch of [
      /if\s*\(upgrade !== 'current'\)/g,
      /if\s*\(life\?\.owner\(key\) !== undefined && life\.owner\(key\) !== 'free'\)/g,
      /if\s*\(life && !await life\.recoverBeforeReconnect\(key\)\)/g,
      /else if\s*\(mayScheduleMcpReconnect\(life, key, request, runBefore\)\)/g,
    ]) {
      const branches = indicesOf(branch, adapter)
      expect(branches).toHaveLength(1)
      const body = adapter.slice(...balancedAfter(adapter, branches[0]!, '{', '}'))
      expect(indicesOf(/\bdeferMcpReconnect\(\)/g, body)).toHaveLength(1)
    }
    expect(adapter).toContain(`if (!${SEQUENCE_RUNNING}(key) && !life?.deferred(key)) life?.defer(key)`)
    expect(withinCall(calls, onlyCallOf('createDeliveryEngines'))).toBe(1)
    expect(onlyCallProps('createDeliveryEngines').get('isHeld')).toMatch(new RegExp(`\\|\\| ${SEQUENCE_RUNNING}\\(key\\)$`))
    for (const at of calls) expect(callArguments(SERVER_CODE, at).trim()).toBe('key')
    // One import, three calls and the restart dependency's member name.
    expect(indicesOf(new RegExp(`\\b${SEQUENCE_RUNNING}\\b`, 'g'), SERVER_CODE)).toHaveLength(5)
  })

  test('shutdown() closes the registry exactly once, through its holder, after the shutting-down flag, before the retry controller closes, before it first yields and before closeClient(); nothing else closes or stops every sequence', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const inShutdown = (offset: number) => offset > start && offset < end
    const name = holder()
    const closes = indicesOf(new RegExp(`(?<![\\w.$])${name}\\s*\\?\\.\\s*${CLOSE}\\s*\\(\\s*\\)`, 'g'), SERVER_CODE)
    expect(closes).toHaveLength(1)
    const at = closes[0]!
    expect(inShutdown(at)).toBe(true)
    // The holder is named only at its declaration, its assignment and this close.
    expect(indicesOf(new RegExp(`(?<![\\w.$])${name}\\b`, 'g'), SERVER_CODE)).toHaveLength(3)
    // No stop-all of the sequences anywhere in server.ts.
    expect(indicesOf(/\.\s*stopAll\s*\(\s*LIVE_ROW_STOP/g, SERVER_CODE)).toEqual([])

    const raises = indicesOf(/(?<![\w.$])shuttingDown\s*=\s*true\b/g, SERVER_CODE)
    expect(at).toBeGreaterThan(raises[0]!)
    const retryCloses = indicesOf(new RegExp(`(?<![\\w.$])${retryHandle()}\\s*\\?\\.\\s*close\\s*\\(`, 'g'), SERVER_CODE).filter(inShutdown)
    expect(retryCloses).toHaveLength(1)
    expect(at).toBeLessThan(retryCloses[0]!)
    const firstAwait = SERVER_CODE.slice(start, end).search(/\bawait\b/)
    expect(at).toBeLessThan(start + firstAwait)
    const clientCloses = indicesOf(/(?<![\w.$])closeClient\s*\(/g, SERVER_CODE).filter(inShutdown)
    expect(clientCloses).toHaveLength(1)
    expect(at).toBeLessThan(clientCloses[0]!)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the old-life wait's
// bindings
//
// The bindings' alert sinks are optional (absent, the session manager falls
// back to its installed kill-failure alerts and `recordStartupError`), and
// absent bindings start no wait at all, so a production wiring that dropped
// the install, installed it after the start pass, or bound a second retry
// controller, alerts or episodes instance would type-check and pass every
// behaviour suite while no old life was killed, a waiting persona's timer
// was armed on a controller nothing closes, or the wait's kill-failure entry
// bypassed the one episodes instance a teardown forgets. What the wait does
// is tested in tests/old-life-wait.test.ts and through the recovery harness;
// pinned here: the install and its members.
// ---------------------------------------------------------------------------

describe('main() installs the old-life wait\'s bindings once, beside the live-row sequence registry and before the start pass, over the one retry controller, the system clock, the server log, the applied configuration, the one kill-failure alerts instance and recordStartupError', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const INSTALL: keyof typeof SessionManagerModule = 'setOldLifeWaitBindings'
  const REGISTRY_INSTALL: keyof typeof SessionManagerModule = 'setLiveRowSequenceRegistry'
  const START_SWEEP: keyof typeof SessionManagerModule = 'reconcileOrphans'
  const RETRY_ARM: keyof OldLifeWaitBindings = 'retryArm'
  const CLOCK: keyof OldLifeWaitBindings = 'clock'
  const LOG: keyof OldLifeWaitBindings = 'log'
  const APPLIED: keyof OldLifeWaitBindings = 'appliedConfig'
  const ALERTS: keyof OldLifeWaitBindings = 'killFailureAlerts'
  const RECORD: keyof OldLifeWaitBindings = 'recordStartupError'
  const EPISODES: keyof OldLifeWaitBindings = 'unclassifiedErrorEpisodes'
  const EPISODES_FACTORY: keyof typeof SessionManagerModule = 'createOldLifeWaitUnclassifiedErrors'

  test('installed exactly once, in main()\'s own statement list, the session manager\'s import, after the registry\'s install and before the restart module, the start sweep, the start bring-up and the health check', () => {
    expect(importSource(SERVER_CODE, INSTALL)).toBe('./session-manager.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${INSTALL}\\b`, 'g'), SERVER_CODE)).toEqual([])
    const at = onlyCallOf(INSTALL)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(onlyCallOf(REGISTRY_INSTALL))
    for (const later of [onlyCallOf('initRestart'), onlyCallOf(START_SWEEP), startResolution(SERVER_CODE).bringUpAt, onlyCallOf('initHealthCheck')]) {
      expect(at).toBeLessThan(later)
    }
    // Named in server.ts only at its import and this call.
    expect(indicesOf(new RegExp(`\\b${INSTALL}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
  })

  test('its members are exactly the one retry controller, the system clock, the server log, the applied configuration read at call time, the one kill-failure alerts instance, one recordStartupError call with the class and entry it is given, and the wait\'s one unclassified-error episodes instance', () => {
    const props = onlyCallProps(INSTALL)
    expect([...props.keys()].sort()).toEqual([RETRY_ARM, CLOCK, LOG, APPLIED, ALERTS, RECORD, EPISODES].sort())
    // the wait's own episodes instance, built before the install, never a persona's.
    expect(props.get(EPISODES)).toBe(constOf(EPISODES_FACTORY))
    expect(onlyCallOf(INSTALL)).toBeGreaterThan(onlyCallOf(EPISODES_FACTORY))
    // Each waiting persona's timer is armed on the one controller shutdown closes.
    expect(props.get(RETRY_ARM)).toBe(constOf('createUnavailableRetryController'))
    expect(props.get(CLOCK)).toBe('SYSTEM_PERSONA_CONNECTION_CLOCK')
    expect(props.get(LOG)).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
    expect(props.get(APPLIED)).toBe(`() => ${loadedConfigName(SERVER_CODE)}`)
    // The one alerts instance, over the one notice episodes (pinned in the
    // kill-failure alerts' describe), never a second one.
    expect(props.get(ALERTS)).toBe(constOf('createKillFailureAlerts'))
    expect(onlyCallOf(INSTALL)).toBeGreaterThan(onlyCallOf('createKillFailureAlerts'))
    const call = 'recordStartupError\\(\\1, \\2\\)'
    expect(props.get(RECORD)).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => (?:\\{ ${call};? \\}|${call})$`))
  })

  test('the wait\'s unclassified-error episodes are built exactly once, in main()\'s own statement list, from the session manager, on the system clock, with the server log, \'s alert threshold in effect and one recordStartupError call', () => {
    expect(importSource(SERVER_CODE, EPISODES_FACTORY)).toBe('./session-manager.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${EPISODES_FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(atMainTopLevel(SERVER_CODE, onlyCallOf(EPISODES_FACTORY))).toBe(true)
    const props = onlyCallProps(EPISODES_FACTORY)
    expect([...props.keys()].sort()).toEqual(['alertThresholdMs', 'log', 'recordStartupError'])
    expect(props.get('log')).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
    expect(props.get('alertThresholdMs')).toBe('adAlertThresholdMsInEffect')
    const call = 'recordStartupError\\(\\1, \\2\\)'
    expect(props.get('recordStartupError')).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => (?:\\{ ${call};? \\}|${call})$`))
  })

  test('shutdown() closes the wait\'s unclassified-error episodes exactly once, through the module-scope holder main() assigns them to once, after the shutting-down flag', () => {
    const handles = [...SERVER_CODE.matchAll(/^let\s+(\w+)\s*:\s*OldLifeWaitUnclassifiedErrors\s*\|\s*undefined\s*$/gm)]
    expect(handles).toHaveLength(1)
    const handle = handles[0]![1]!
    const assigned = assignmentsTo(handle)
    expect(assigned.map((a) => a.value)).toEqual([constOf(EPISODES_FACTORY)])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
    const [start, end] = shutdownBody(SERVER_CODE)
    const closes = indicesOf(new RegExp(`(?<![\\w.$])${handle}\\s*\\?\\.\\s*close\\s*\\(\\s*\\)`, 'g'), SERVER_CODE)
    expect(closes).toHaveLength(1)
    expect(closes[0]! > start && closes[0]! < end).toBe(true)
    const raises = indicesOf(/(?<![\w.$])shuttingDown\s*=\s*true\b/g, SERVER_CODE)
    expect(closes[0]!).toBeGreaterThan(raises[0]!)
    // The holder is named only at its declaration, its assignment and this close.
    expect(indicesOf(new RegExp(`(?<![\\w.$])${handle}\\b`, 'g'), SERVER_CODE)).toHaveLength(3)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the restart module's `pending`
// deferral is server.ts's one `deferPendingRow`
//
// `RestartDeps.deferPendingRow` is optional (absent, a `pending` liveness
// reading defers silently), so a production wiring that dropped it, bound it
// to a stub or dropped the reading's launch start would type-check and pass
// every behaviour suite while the deferral line lost the launch start or went
// unlogged. What the deferral does is tested in tests/restart.test.ts and
// tests/server.test.ts; pinned here: its binding.
// ---------------------------------------------------------------------------

describe('main() binds the restart module\'s pending deferral (deferPendingRow) to server.ts\'s one deferPendingRow, its answer returned to the restart work, with the reading\'s launch start', () => {
  // Tied to src by type: renaming the member or the reading's field fails the typecheck.
  const DEP: keyof RestartDeps = 'deferPendingRow'
  const LAUNCH_FIELD: keyof PendingLivenessReading = 'launchStartedAt'

  test('the hook returns the one module-scope async deferPendingRow\'s answer for its own key and the reading\'s launch start, and makes no lookup of its own (the deferral\'s default, the server\'s applied config, decides)', () => {
    const hook = onlyCallProps('initRestart').get(DEP)
    expect(hook).toBeDefined()
    // `async (key, reading) => deferPendingRow(key, reading.launchStartedAt)`,
    // or the call returned from a block body; the parameters' names are free.
    // the restart work reads the deferral's answer (a row read
    // gone at a retry goes on to the relaunch in the same run), so a body that
    // only awaits the call, or drops it, would lose the gone answer.
    const call = `${DEP}\\(\\1, \\2\\.${LAUNCH_FIELD}\\)`
    expect(hook).toMatch(new RegExp(`^(?:async )?\\((\\w+), (\\w+)\\) => (?:\\{ return ${call};? \\}|${call})$`))
    // Not an import, and declared once, at module scope, as an async function.
    expect(importSource(SERVER_CODE, DEP)).toBeUndefined()
    expect(indicesOf(new RegExp(`\\b(?:function|const|let|var)\\s+${DEP}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
    expect(indicesOf(new RegExp(`^export async function ${DEP}\\(`, 'gm'), SERVER_CODE)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the pending-only retry's pending-row
// step is the session manager's `retryPendingRowStep` over the applied config
//
// `FullModeRetryDeps.stepPendingRow` is optional (absent, a pending-only
// retry whose row reads `pending` is a refusal with no `get`), so a
// production wiring that dropped it, bound it to a stub or to a lookup other
// than the applied config would type-check and pass every behaviour suite
// while an uncovered row at the retry was never sent through the live-row
// sequence. What the step does is tested in tests/unavailable-retry.test.ts
// and tests/pending-row.test.ts; pinned here: its binding.
// ---------------------------------------------------------------------------

describe('main() passes the full-mode retry action the pending-row step, retryPendingRowStep over getAppliedPersona', () => {
  // Tied to src by type: renaming the member or the step fails the typecheck.
  const DEP: keyof FullModeRetryDeps = 'stepPendingRow'
  const STEP: keyof typeof SessionManagerModule = 'retryPendingRowStep'

  test('the member calls the session manager\'s retryPendingRowStep with the key it is given and the live applied-persona lookup\'s persona for that key', () => {
    // `(key) => retryPendingRowStep(key, getAppliedPersona(key))`; the parameter's name is free.
    expect(onlyCallProps('createFullModeRetryAction').get(DEP)).toMatch(new RegExp(`^\\(?(\\w+)\\)? => ${STEP}\\(\\1, getAppliedPersona\\(\\1\\)\\)$`))
    expect(importSource(SERVER_CODE, STEP)).toBe('./session-manager.ts')
    // The one call of the step in server.ts is this binding's.
    const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf('createFullModeRetryAction'), '(', ')')
    const step = onlyCallOf(STEP)
    expect(step > open && step < close).toBe(true)
    declaredOnce('getAppliedPersona')
  })
})

// ---------------------------------------------------------------------------
// Static audit: one retry run gate for the

//

// dropped only at shutdown), and the retry action takes any applied, latched,
// held, up, cap and shutdown reads. So a production wiring that dropped the

// drifts from the retry action's, would type-check and pass every behaviour
// suite while a run queued behind P's teardown made calls for a key outside
// the applied set. What the gate does is tested in tests/pending-row.test.ts
// and tests/session-manager.test.ts; each member's binding is pinned with the
// retry action's (above, and the latch's and the hold's describes); pinned
// here: one object, shared.
// ---------------------------------------------------------------------------

describe('main() builds one retry run gate, spreads it into the full-mode retry action and installs it as the pending-row rule\'s gate', () => {
  // Every member of the gate's type; a member added to it fails the typecheck here.
  const GATE_MEMBERS: Record<keyof RetryRunGateDeps, true> = {
    isShuttingDown: true,
    appliedPersona: true,
    isLatched: true,
    isHeld: true,
    canRelaunch: true,
    isAtCap: true,
  }
  const INSTALL: keyof typeof SessionManagerModule = 'setPendingRowRule'
  const GATE: keyof PendingRowRuleInstall = 'gate'

  test('declared once, in main()\'s own statement list, typed by the unavailable-retry module\'s gate type, before the retry controller and the rule\'s install; its members are exactly the gate type\'s', () => {
    const gate = retryRunGate()
    expect(atMainTopLevel(SERVER_CODE, gate.at)).toBe(true)
    expect(SERVER_CODE).toMatch(new RegExp(`\\bimport\\s*\\{[^}]*\\btype\\s+${RETRY_RUN_GATE_TYPE}\\b[^}]*\\}\\s*from\\s*'\\./unavailable-retry\\.ts'`))
    expect(gate.at).toBeLessThan(onlyCallOf('createUnavailableRetryController'))
    expect(gate.at).toBeLessThan(onlyCallOf(INSTALL))
    expect([...gate.props.keys()].sort()).toEqual(Object.keys(GATE_MEMBERS).sort())
  })

  test('named exactly three times: its declaration, one spread into the retry action\'s deps (none of whose own members overrides it) and the install\'s gate, bound by its bare name', () => {
    const { name, at, props } = retryRunGate()
    const named = indicesOf(new RegExp(`\\b${name}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(3)
    expect(named[0]).toBe(SERVER_CODE.indexOf(name, at))
    const actionParts = splitTopLevel(SERVER_CODE.slice(...balancedAfter(SERVER_CODE, onlyCallOf('createFullModeRetryAction'), '{', '}')))
    expect(actionParts.filter((part) => part.startsWith('...'))).toEqual([`...${name}`])
    expect(withinCall(named, onlyCallOf('createFullModeRetryAction'))).toBe(1)
    // An own member of the action named like a gate member would override the
    // spread; the merged read throws on that (objectProperties' duplicate).
    const action = onlyCallProps('createFullModeRetryAction')
    for (const member of Object.keys(GATE_MEMBERS)) expect([member, action.get(member)]).toEqual([member, props.get(member)])
    expect(onlyCallProps(INSTALL).get(GATE)).toBe(name)
    expect(withinCall(named, onlyCallOf(INSTALL))).toBe(1)
  })

  test('the merged read refuses a spread member overridden by an own member', () => {
    const spread = (): string => '{ isLatched: a }'
    expect(() => objectProperties('{ ...g, isLatched: b }', spread)).toThrow(/duplicate property isLatched/)
    expect([...objectProperties('{ ...g, retry: r }', spread)]).toEqual([
      ['isLatched', 'a'],
      ['retry', 'r'],
    ])
    expect(() => objectProperties('{ ...g }')).toThrow(/not a plain property/)
  })
})

// ---------------------------------------------------------------------------
// Static audit: main's one pending-row rule
//
// The session manager's install is optional (with none installed, a retry or

// pending-only arm only), and its dependency builder takes any lookup,
// episodes and log. So a production wiring that dropped the install, built
// the rule over a hand-made deps object, gave its held post episodes other
// than the one notice episodes instance (whose posts the stuck-launch

// serializer, or installed the rule after the start pass would type-check and
// pass every behaviour suite. The rule is reached from the retry action, the

// does is tested in tests/pending-row.test.ts and through the recovery
// harness, which composes it the same way; pinned here: the build and the
// install.
// ---------------------------------------------------------------------------

describe('main() builds the one pending-row rule through its factory over the session manager\'s dependency builder, and installs it with the persona lifecycle serializer after the live-row sequence registry and before the start pass', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof PendingRowModule = 'createPendingRowRule'
  const BUILDER: keyof typeof SessionManagerModule = 'buildPendingRowRuleDeps'
  const INSTALL: keyof typeof SessionManagerModule = 'setPendingRowRule'
  const RESET: keyof typeof SessionManagerModule = '_resetPendingRowRule'
  const REGISTRY_INSTALL: keyof typeof SessionManagerModule = 'setLiveRowSequenceRegistry'
  const START_SWEEP: keyof typeof SessionManagerModule = 'reconcileOrphans'
  const SERIALIZE: keyof PendingRowRuleInstall = 'serialize'
  const GATE: keyof PendingRowRuleInstall = 'gate'
  const APPLIED: keyof PendingRowRuleDepsInput = 'appliedPersona'
  const EPISODES: keyof PendingRowRuleDepsInput = 'episodes'
  const LOG: keyof PendingRowRuleDepsInput = 'log'

  test('installed exactly once, in main()\'s own statement list, the session manager\'s import, after the live-row sequence registry\'s install and before the restart module, the start sweep, the start bring-up and the health check; server.ts never removes it', () => {
    expect(importSource(SERVER_CODE, INSTALL)).toBe('./session-manager.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${INSTALL}\\b`, 'g'), SERVER_CODE)).toEqual([])
    const at = onlyCallOf(INSTALL)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(onlyCallOf(REGISTRY_INSTALL))
    for (const later of [onlyCallOf('initRestart'), onlyCallOf(START_SWEEP), startResolution(SERVER_CODE).bringUpAt, onlyCallOf('initHealthCheck')]) {
      expect(at).toBeLessThan(later)
    }
    // Named in server.ts only at its import and this call; the test-only reset never.
    expect(indicesOf(new RegExp(`\\b${INSTALL}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    expect(indicesOf(new RegExp(`\\b${RESET}\\b`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('the rule\'s dependencies are exactly the live applied-persona lookup, the one notice episodes instance (its held post\'s), built before the install, and the server log', () => {
    const deps = onlyCallProps(BUILDER)
    expect([...deps.keys()].sort()).toEqual([APPLIED, EPISODES, LOG].sort())
    expect(deps.get(APPLIED)).toBe('getAppliedPersona')
    declaredOnce('getAppliedPersona')
    expect(deps.get(EPISODES)).toBe(constOf('createPersonaEpisodes'))
    expect(onlyCallOf(INSTALL)).toBeGreaterThan(onlyCallOf('createPersonaEpisodes'))
    expect(deps.get(LOG)).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
  })

  test('no other file under src/ builds or installs a pending-row rule', () => {
    const callers = (name: string): string[] =>
      srcFiles()
        .filter(([, text]) => new RegExp(`(?<!function\\s)\\b${name}\\s*\\(`).test(stripComments(text)))
        .map(([path]) => path)
    expect([FACTORY, INSTALL].map(callers)).toEqual([['src/server.ts'], ['src/server.ts']])
  })
})

describe('main() installs covered reconnect refusal reporting before startup can reconnect', () => {
  const FACTORY: keyof typeof CoveredReconnectRefusalsModule = 'createCoveredReconnectRefusals'
  const INSTALL: keyof typeof SessionManagerModule = 'setCoveredReconnectRefusals'

  test('builds and installs exactly one tracker in main with shared episodes, the live persona lookup and server logging', () => {
    expect(importSource(SERVER_CODE, FACTORY)).toBe('./covered-reconnect-refusals.ts')
    expect(importSource(SERVER_CODE, INSTALL)).toBe('./session-manager.ts')
    const factoryAt = onlyCallOf(FACTORY), installAt = onlyCallOf(INSTALL)
    expect(insideMain(factoryAt)).toBe(true)
    expect(atMainTopLevel(SERVER_CODE, installAt)).toBe(true)
    expect(onlyCallArgs(INSTALL)).toEqual(splitTopLevel(`${FACTORY}(${onlyCallArguments(SERVER_CODE, FACTORY)})`))
    expect(Object.fromEntries(onlyCallProps(FACTORY))).toEqual({
      episodes: constOf('createPersonaEpisodes'),
      persona: 'getAppliedPersona',
      log: 'line => console.error(line)',
    })
    declaredOnce('getAppliedPersona')
    expect(installAt).toBeGreaterThan(onlyCallOf('createPersonaEpisodes'))
    for (const later of [onlyCallOf('initRestart'), onlyCallOf('reconcileOrphans'), startResolution(SERVER_CODE).bringUpAt, onlyCallOf('initHealthCheck')]) {
      expect(factoryAt).toBeLessThan(later)
      expect(installAt).toBeLessThan(later)
    }
  })
})

// ---------------------------------------------------------------------------
// Static audit: the one set of per-persona notice episodes
//
// The episodes' clock is optional (absent, the system clock) and any sink
// type-checks, so a production wiring on a fake clock, with a sink that
// bypasses the persona notifier, built twice (two latches for one episode),
// behind a branch or after the start pass (a first launch's notice with no
// latch to reach) would pass every behaviour suite. What the episodes do is
// tested in tests/persona-episodes.test.ts and the teardown's forget in
// tests/persona-lifecycle.test.ts and tests/reload-wiring.test.ts; pinned
// here: the build, its dependencies (the sink and the teardown query
//) and shutdown's close. A forget-all in its
// place would end every episode but leave a later begin open: a launch still
// in flight at shutdown could open an episode and arm an alert check after it.
// ---------------------------------------------------------------------------

describe('main() builds the one set of per-persona notice episodes before the start pass, on the production clock, with the persona notifier as its sink, and shutdown closes them', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const SINK: keyof PersonaEpisodesDeps = 'sink'
  const CLOCK: keyof PersonaEpisodesDeps = 'clock'
  const FORGET_ALL: keyof PersonaEpisodes = 'forgetAll'
  const CLOSE: keyof PersonaEpisodes = 'close'
  const SYSTEM_CLOCK: keyof typeof PersonaConnectionsModule = 'SYSTEM_PERSONA_CONNECTION_CLOCK'
  const NOTIFIER_FACTORY: keyof typeof PersonaNotifierModule = 'createPersonaNotifier'
  const NOTIFY: keyof PersonaNotifier = 'notify'
  const TEARDOWN_WINDOW: keyof PersonaEpisodesDeps = 'teardownWindow'
  const WINDOW_STATE: keyof PersonaNotifier = 'teardownWindowState'

  /** The one module-scope `let <handle>: PersonaEpisodes | undefined` shutdown reads. */
  const HANDLE = /^let\s+(\w+)\s*:\s*PersonaEpisodes\s*\|\s*undefined\s*$/gm

  test('the instance is built exactly once, in main()\'s own statement list (not at module scope, behind no branch), before the retry controller, initRestart, the start bring-up and initHealthCheck, and handed to the module-scope handle shutdown reads', () => {
    const at = onlyCallOf(FACTORY)
    const episodes = constOf(FACTORY)
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${episodes}\\s*=\\s*${FACTORY}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    expect(decl).toBeLessThan(at)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    expect(importSource(SERVER_CODE, FACTORY)).toBe('./persona-episodes.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])

    // Before every poster can reach it: the retry controller (whose retries
    // post), the restart module, the start bring-up (the first launches) and
    // the health check.
    const { bringUpAt } = startResolution(SERVER_CODE)
    for (const later of [onlyCallOf('createUnavailableRetryController'), onlyCallOf('initRestart'), bringUpAt, onlyCallOf('initHealthCheck')]) {
      expect(at).toBeLessThan(later)
    }

    // The one handle shutdown reads: a module-scope `let`, assigned only this
    // instance, once, in main()'s own statement list, after it is built and
    // before the start bring-up.
    const handles = [...SERVER_CODE.matchAll(HANDLE)]
    expect(handles).toHaveLength(1)
    expect(insideMain(handles[0]!.index!)).toBe(false)
    const assigned = assignmentsTo(handles[0]![1]!)
    expect(assigned.map((a) => a.value)).toEqual([episodes])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
    expect(assigned[0]!.at).toBeGreaterThan(at)
    expect(assigned[0]!.at).toBeLessThan(bringUpAt)
  })

  test('its clock is the production default and its sink is the module-scope persona notifier\'s notify', () => {
    const props = onlyCallProps(FACTORY)

    // The production clock: none given (the factory's default is the system
    // clock), or the system clock by name.
    const clock = props.get(CLOCK)
    expect<Array<string | undefined>>([undefined, SYSTEM_CLOCK]).toContain(clock)
    if (clock !== undefined) expect(importSource(SERVER_CODE, clock)).toBe('./persona-connections.ts')

    // The one persona notifier, the module-scope const the outage state and
    // the session manager's notices also go through; not a local of main().
    const notifier = constOf(NOTIFIER_FACTORY)
    expect(insideMain(onlyCallOf(NOTIFIER_FACTORY))).toBe(false)
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${notifier}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)

    // Exactly `(key, text, options) => { void <notifier>.notify(key, text, options) }`,
    // the parameters' names free: every argument passed through in order, so
    // the kill-failure survivor version's class reaches the notifier's
    // teardown window.
    expect(props.get(SINK)).toMatch(new RegExp(`^\\((\\w+), (\\w+), (\\w+)\\) => \\{ void ${notifier}\\.${NOTIFY}\\(\\1, \\2, \\3\\);? \\}$`))
  })

  // the teardown query is optional (absent, every key reads
  // `none`), so a production wiring with no query, a stand-in, or another
  // notifier's query would type-check while an old half's posts reached the
  // new half's destination between a teardown's submit and its turn, and the
  // episodes' log-only routes bypassed the window. What the query does is
  // tested in tests/persona-episodes.test.ts and the window in
  // tests/persona-notifier.test.ts.
  test('its teardown query is bound once, to the one module-scope persona notifier\'s teardownWindowState, the key passed through', () => {
    const notifier = constOf(NOTIFIER_FACTORY)
    expect(importSource(SERVER_CODE, NOTIFIER_FACTORY)).toBe('./persona-notifier.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${NOTIFIER_FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(callsOf(NOTIFIER_FACTORY)).toHaveLength(1)
    declaredOnce(notifier)

    // `(key) => <notifier>.teardownWindowState(key)` (an expression body: a
    // block with no return would answer undefined), or the method itself.
    expect(onlyCallProps(FACTORY).get(TEARDOWN_WINDOW)).toMatch(
      new RegExp(`^(?:${notifier}\\.${WINDOW_STATE}|\\(?(\\w+)\\)? => ${notifier}\\.${WINDOW_STATE}\\(\\1\\))$`),
    )
    // This remains the notifier's only reader; Thread Memory asks the central
    // episodes for the same window through its shared work gate.
    expect(indicesOf(new RegExp(`\\b${notifier}\\.${WINDOW_STATE}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
  })

  test('shutdown closes the episodes exactly once, through the handle, before it first yields, and nothing forgets them all', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const handle = SERVER_CODE.match(new RegExp(HANDLE.source, 'm'))![1]!

    const closes = indicesOf(new RegExp(`\\b${handle}\\s*\\?\\.\\s*${CLOSE}\\s*\\(\\s*\\)`, 'g'), SERVER_CODE)
    expect(closes).toHaveLength(1)
    const at = closes[0]!
    expect(at > start && at < end).toBe(true)
    // No other close anywhere in server.ts, through the handle or the instance,
    // and no forget-all of the episodes (which would leave a later begin
    // open). The ErrInvalidFlags hold's own forget-all at shutdown is pinned
    // in the hold's describe.
    const episodes = constOf(FACTORY)
    expect(indicesOf(new RegExp(`\\b(?:${handle}|${episodes})\\s*[?!]?\\.\\s*${CLOSE}\\s*\\(`, 'g'), SERVER_CODE)).toEqual([at])
    expect(indicesOf(new RegExp(`\\b(?:${handle}|${episodes})\\s*[?!]?\\.\\s*${FORGET_ALL}\\s*\\(`, 'g'), SERVER_CODE)).toEqual([])

    // Before shutdown first yields, so a stalled await never keeps an episode open.
    const firstAwait = SERVER_CODE.slice(start, end).search(/\bawait\b/)
    expect(firstAwait).toBeGreaterThan(-1)
    expect(at).toBeLessThan(start + firstAwait)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the tmux-unresponsive
// condition's production bindings
//
// Every hook that starts or ends the condition is optional with a no-op
// default (`OutageStateDeps.conditionSink`, `HealthCheckDeps.
// endTmuxUnresponsive`, `FullModeRetryDeps.endTmuxUnresponsive` and its two
// probes, `TmuxUnresponsiveConditionDeps.conditionEnded`), so a production
// wiring that dropped one, bound it to a no-op or a local shadow, built a
// second condition, or installed the sink after the start pass would
// type-check and pass every behaviour suite while a refusal started nothing,
// a healthy tick or retry ended nothing, or an end never reached the retry
// timer. What each hook does is tested in tests/tmux-unresponsive.test.ts,
// tests/outage-state.test.ts, tests/health-check.test.ts and
// tests/unavailable-retry.test.ts; pinned here: the bindings.
// ---------------------------------------------------------------------------

// Shared by this audit and the next. Tied to src by type: renaming either fails the typecheck.
/** The outage state's cleared-flag observer. */
const FLAG_CLEARED: keyof OutageStateDeps = 'onFlagCleared'
/** The class the retry's healthy-row hook clears and the observer reports. */
const TMUX_UNAVAILABLE_CLASS: OutageClass = 'tmux-unavailable'

describe('main() builds the one tmux-unresponsive condition over the notice episodes, installs it as the condition sink before the start pass, and binds the tick\'s and the retry\'s ends to it and its end to the retry controller', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof PersonaEpisodesModule = 'createTmuxUnresponsiveCondition'
  const EPISODES_FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const EPISODES: keyof TmuxUnresponsiveConditionDeps = 'episodes'
  const CONDITION_ENDED: keyof TmuxUnresponsiveConditionDeps = 'conditionEnded'
  const END: keyof TmuxUnresponsiveCondition = 'end'
  const END_TICK: keyof typeof PersonaEpisodesModule = 'TMUX_UNRESPONSIVE_END_TICK'
  const END_RETRY: keyof typeof PersonaEpisodesModule = 'TMUX_UNRESPONSIVE_END_RETRY'
  const CONDITION_SINK: keyof OutageStateDeps = 'conditionSink'
  const TRIGGER_SINK: keyof OutageStateDeps = 'triggerSink'
  const TICK_HOOK: keyof HealthCheckDeps = 'endTmuxUnresponsive'
  const RETRY_HOOK: keyof FullModeRetryDeps = 'endTmuxUnresponsive'
  const RETRY_CONNECTED: keyof FullModeRetryDeps = 'isSessionConnected'
  const CONTROLLER_END: keyof UnavailableRetryController = 'conditionEnded'
  const RETRY_CONDITION: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_CONDITION_TMUX_UNRESPONSIVE'
  const LIVE: keyof typeof LivenessReadingModule = 'LIVENESS_LIVE'

  test('the condition is built exactly once, in main()\'s own statement list (not at module scope, behind no branch), over the one notice episodes instance, after the retry controller and before the start bring-up, initRestart and initHealthCheck', () => {
    const at = onlyCallOf(FACTORY)
    const condition = constOf(FACTORY)
    declaredOnce(condition)
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${condition}\\s*=\\s*${FACTORY}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    expect(decl).toBeLessThan(at)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    expect(importSource(SERVER_CODE, FACTORY)).toBe('./persona-episodes.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])

    // Over the one episodes instance (so the condition is that instance's
    // tmux-unresponsive episode, forgotten by a teardown and at shutdown).
    const episodes = constOf(EPISODES_FACTORY)
    declaredOnce(episodes)
    expect(onlyCallProps(FACTORY).get(EPISODES)).toBe(episodes)
    expect(at).toBeGreaterThan(onlyCallOf(EPISODES_FACTORY))

    // After the controller its end hook reports to; before every path that
    // can start or end it.
    expect(at).toBeGreaterThan(onlyCallOf('createUnavailableRetryController'))
    const { bringUpAt } = startResolution(SERVER_CODE)
    for (const later of [onlyCallOf('initRestart'), bringUpAt, onlyCallOf('initHealthCheck')]) {
      expect(at).toBeLessThan(later)
    }
  })

  test('it is the condition sink of the one initOutageState call, beside the retry controller\'s trigger sink, in main()\'s own statement list after it is built and before the start bring-up and initRestart', () => {
    const condition = constOf(FACTORY)
    const install = onlyCallOf('initOutageState')
    const props = onlyCallProps('initOutageState')
    expect(props.get(CONDITION_SINK)).toBe(condition)
    expect(props.get(TRIGGER_SINK)).toBe(constOf('createUnavailableRetryController'))
    expect(atMainTopLevel(SERVER_CODE, install)).toBe(true)
    expect(install).toBeGreaterThan(onlyCallOf(FACTORY))
    expect(install).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    expect(install).toBeLessThan(onlyCallOf('initRestart'))
    // Nothing else names a condition sink in server.ts.
    expect(indicesOf(new RegExp(`\\b${CONDITION_SINK}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
  })

  test('the health check\'s end hook ends this condition for the persona it is given, with the tick reason and the live reading', () => {
    const condition = constOf(FACTORY)
    const hook = onlyCallProps('initHealthCheck').get(TICK_HOOK)
    expect(hook).toBeDefined()
    // `(key) => { <condition>.end(key, TMUX_UNRESPONSIVE_END_TICK, LIVENESS_LIVE) }`,
    // or the same call as an expression body; the parameter's name is free.
    const call = `${condition}\\.${END}\\(\\1, ${END_TICK}, ${LIVE}\\)`
    expect(hook).toMatch(new RegExp(`^\\(?(\\w+)\\)? => (?:\\{ ${call};? \\}|${call})$`))
    expect(importSource(SERVER_CODE, END_TICK)).toBe('./persona-episodes.ts')
    expect(importSource(SERVER_CODE, LIVE)).toBe('./liveness-reading.ts')
  })

  test('the full-mode retry action\'s end hook ends this condition for the persona it is given, with the retry reason and the retry\'s own reading, over the connectedness and stream probes the health check reads', () => {
    const condition = constOf(FACTORY)
    const props = onlyCallProps('createFullModeRetryAction')
    const hook = props.get(RETRY_HOOK)
    expect(hook).toBeDefined()
    // `(key, reading) => { ...; <condition>.end(key, TMUX_UNRESPONSIVE_END_RETRY, reading); ... }`:
    // the end is a statement of its own in the block body, never skipped
    // behind a branch (no braces, branch keyword, `?`, `&&` or `||` before
    // it); the parameters' names are free. What else the body does (the
    // healthy-row `tmux-unavailable` clear) is pinned
    // in the describe below.
    const call = `${condition}\\.${END}\\(\\1, ${END_RETRY}, \\2\\)`
    const unbranched = `(?:(?!\\b(?:if|else|for|while|do|switch|return|try|catch)\\b)[^{}?&|])*`
    expect(hook).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => \\{ (?:${unbranched} )?${call};?(?: [^{}]*)? \\}$`))
    expect(importSource(SERVER_CODE, END_RETRY)).toBe('./persona-episodes.ts')

    // Absent, either probe answers "not connected" and a retry ends nothing:
    // the registry entry's connected flag, and the one stream probe the
    // health check also reads.
    expect(props.get(RETRY_CONNECTED)).toMatch(/^\(?(\w+)\)? => getSessionByPersona\(\1\)\?\.connected === true$/)
    expect(importSource(SERVER_CODE, 'getSessionByPersona')).toBe('./registry.ts')
  })

  test('the tick\'s and the retry\'s hooks and the latch\'s silent-end hold are the only ends server.ts calls on the condition, one each', () => {
    const condition = constOf(FACTORY)
    const ends = indicesOf(new RegExp(`\\b${condition}\\s*[?!]?\\.\\s*${END}\\s*\\(`, 'g'), SERVER_CODE)
    expect(ends).toHaveLength(3)
    const tickHook = onlyCallProps('initHealthCheck').get(TICK_HOOK)!
    const retryHook = onlyCallProps('createFullModeRetryAction').get(RETRY_HOOK)!
    // What the hold's end passes is pinned in the latch holds' describe below.
    const latchHold = latchHoldProps().get(HOLD_END_TMUX)!
    const endCall = new RegExp(`\\b${condition}\\.${END}\\(`, 'g')
    expect([tickHook, retryHook, latchHold].map((hook) => (hook.match(endCall) ?? []).length)).toEqual([1, 1, 1])
  })

  test('the condition\'s end hook is the retry controller\'s condition-end entry, for the persona it is given, the tmux-unresponsive condition and the end\'s reading', () => {
    const controller = constOf('createUnavailableRetryController')
    declaredOnce(controller)
    const hook = onlyCallProps(FACTORY).get(CONDITION_ENDED)
    expect(hook).toBeDefined()
    // `(key, reading) => <controller>.conditionEnded(key, UNAVAILABLE_RETRY_CONDITION_TMUX_UNRESPONSIVE, reading)`,
    // or the same call in a block body; the parameters' names are free.
    const call = `${controller}\\.${CONTROLLER_END}\\(\\1, ${RETRY_CONDITION}, \\2\\)`
    expect(hook).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => (?:\\{ (?:return )?${call};? \\}|${call})$`))
    expect(importSource(SERVER_CODE, RETRY_CONDITION)).toBe('./unavailable-retry.ts')
    // No other report of a condition's end anywhere in server.ts: this hook's
    // and the outage state's cleared-flag observer's (
    // pinned in the describe below) are the only two.
    const endEntry = new RegExp(`\\.\\s*${CONTROLLER_END}\\s*\\(`, 'g')
    expect(indicesOf(endEntry, SERVER_CODE)).toHaveLength(2)
    expect(hook!.match(endEntry) ?? []).toHaveLength(1)
    expect(onlyCallProps('initOutageState').get(FLAG_CLEARED)?.match(endEntry) ?? []).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the
// `tmux-unavailable` clear's production bindings
//
// The outage state's cleared-flag observer (`OutageStateDeps.onFlagCleared`)
// is optional (absent, a clear reaches nobody) and the full-mode retry
// action's healthy-row hook (`FullModeRetryDeps.endTmuxUnresponsive`) takes
// any body, so a production wiring that dropped either, bound the observer to
// a no-op, another controller or the wrong condition, reported every class's
// clear, dropped the clear's reading, installed a second observer or
// installed it after the start pass would type-check and pass every behaviour
// suite while a real `tmux-unavailable` clear never stopped the persona's
// retry timer, or a retry that found the row healthy never cleared the
// outage. What the observer and the clear do is tested in
// tests/outage-state.test.ts and tests/unavailable-retry.test.ts; pinned
// here: the bindings.
// ---------------------------------------------------------------------------

describe('main() binds the outage state\'s cleared-flag observer to the retry controller\'s condition-end entry for a tmux-unavailable clear, and the retry\'s healthy-row hook clears tmux-unavailable, both before the start pass', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const CLEAR: keyof typeof OutageStateModule = 'clearOutageFlag'
  const INIT: keyof typeof OutageStateModule = 'initOutageState'
  const CONTROLLER_END: keyof UnavailableRetryController = 'conditionEnded'
  const RETRY_CONDITION: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_CONDITION_TMUX_UNAVAILABLE'
  const RETRY_HOOK: keyof FullModeRetryDeps = 'endTmuxUnresponsive'
  const CONDITION_FACTORY: keyof typeof PersonaEpisodesModule = 'createTmuxUnresponsiveCondition'
  const END: keyof TmuxUnresponsiveCondition = 'end'
  const END_RETRY: keyof typeof PersonaEpisodesModule = 'TMUX_UNRESPONSIVE_END_RETRY'

  /** Every path that can raise, clear or read the flag: the start bring-up, the restart module and the health check. */
  function startPass(): number[] {
    return [startResolution(SERVER_CODE).bringUpAt, onlyCallOf('initRestart'), onlyCallOf('initHealthCheck')]
  }

  test('the observer reports only a tmux-unavailable clear, for the persona it is given and with the clear\'s reading, to the one retry controller\'s condition-end entry for the tmux-unavailable condition', () => {
    const controller = constOf('createUnavailableRetryController')
    declaredOnce(controller)
    const hook = onlyCallProps(INIT).get(FLAG_CLEARED)
    expect(hook).toBeDefined()
    // `(key, cls, reading) => { if (cls === 'tmux-unavailable') { <controller>.conditionEnded(key, UNAVAILABLE_RETRY_CONDITION_TMUX_UNAVAILABLE, reading) } }`,
    // the if's body braced or not; the parameters' names are free.
    const call = `${controller}\\.${CONTROLLER_END}\\(\\1, ${RETRY_CONDITION}, \\3\\)`
    expect(hook).toMatch(new RegExp(
      `^\\((\\w+), (\\w+), (\\w+)\\) => \\{ if \\(\\2 === '${TMUX_UNAVAILABLE_CLASS}'\\) (?:\\{ ${call};? \\}|${call};?) \\}$`,
    ))
    expect(importSource(SERVER_CODE, RETRY_CONDITION)).toBe('./unavailable-retry.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${RETRY_CONDITION}\\b`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('the observer is installed once, through the one initOutageState call, in main()\'s own statement list after the retry controller is built and before the start bring-up, the restart module and the health check', () => {
    const install = onlyCallOf(INIT)
    expect(importSource(SERVER_CODE, INIT)).toBe('./outage-state.ts')
    expect(atMainTopLevel(SERVER_CODE, install)).toBe(true)
    expect(install).toBeGreaterThan(onlyCallOf('createUnavailableRetryController'))
    for (const later of startPass()) expect(install).toBeLessThan(later)
    // Nothing else names the observer in server.ts: no second install.
    const named = indicesOf(new RegExp(`\\b${FLAG_CLEARED}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(1)
    const [open, close] = balancedAfter(SERVER_CODE, install, '(', ')')
    expect(named[0]! > open && named[0]! < close).toBe(true)
  })

  test('the full-mode retry action\'s healthy-row hook clears the persona\'s tmux-unavailable outage with the retry\'s own reading, as a statement of its own beside the condition\'s end, through the outage state\'s clearOutageFlag', () => {
    const condition = constOf(CONDITION_FACTORY)
    const hook = onlyCallProps('createFullModeRetryAction').get(RETRY_HOOK)
    expect(hook).toBeDefined()
    // `(key, reading) => { <condition>.end(key, TMUX_UNRESPONSIVE_END_RETRY, reading); clearOutageFlag(key, 'tmux-unavailable', reading) }`,
    // in either order; the parameters' names are free.
    const end = `${condition}\\.${END}\\(\\1, ${END_RETRY}, \\2\\)`
    const clear = `${CLEAR}\\(\\1, '${TMUX_UNAVAILABLE_CLASS}', \\2\\)`
    expect(hook).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => \\{ (?:${end};? ${clear}|${clear};? ${end});? \\}$`))
    // The outage state's own clear: imported, never declared or shadowed here.
    expect(importSource(SERVER_CODE, CLEAR)).toBe('./outage-state.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${CLEAR}\\b`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('that hook\'s clear is server.ts\'s only tmux-unavailable clear, inside the one full-mode retry action built in main() before the start pass; every clear in server.ts names its class as a quoted literal', () => {
    const clears = indicesOf(new RegExp(`\\b${CLEAR}\\s*\\(`, 'g'), SERVER_CODE)
    const classOf = (at: number) => splitTopLevel(callArguments(SERVER_CODE, at))[1]
    // A class held in a variable could be tmux-unavailable unseen: every clear
    // names its class literally.
    for (const at of clears) expect(classOf(at)).toMatch(/^'[a-z-]+'$/)
    const tmuxClears = clears.filter((at) => classOf(at) === `'${TMUX_UNAVAILABLE_CLASS}'`)
    expect(tmuxClears).toHaveLength(1)

    const action = onlyCallOf('createFullModeRetryAction')
    const [open, close] = balancedAfter(SERVER_CODE, action, '(', ')')
    expect(tmuxClears[0]! > open && tmuxClears[0]! < close).toBe(true)
    expect(insideMain(action)).toBe(true)
    for (const later of startPass()) expect(action).toBeLessThan(later)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the tmux-unresponsive
// condition's onset hooks, mode, alert threshold and alert stops
//
// The health check's tick-end hook and clock (`HealthCheckDeps.onTickEnd`,
// `now`), the retry controller's per-fire and stop observers
// (`UnavailableRetryDeps.onRetryFire`, `onStopped`) and the condition's mode
// and threshold accessors (`TmuxUnresponsiveConditionDeps.healthCheckOn`,
// `alertThresholdMs`) are all optional: absent, no onset is ever posted, a
// stopped timer leaves its alert check armed, the mode is "on" and no alert
// check is armed. So a production wiring that dropped one, bound it to a
// no-op, a local shadow or another instance, read the tick's start on a clock
// other than the one the first refusal is read on, or copied the mode or the
// threshold once would type-check and pass every behaviour suite. What each
// entry does is tested in tests/tmux-unresponsive.test.ts,
// tests/health-check.test.ts and tests/unavailable-retry.test.ts; the
// teardown's alert cancel in tests/reload-wiring.test.ts; shutdown's close in
// the describe above. Pinned here: the bindings.
// ---------------------------------------------------------------------------

describe('main() binds the tmux-unresponsive condition\'s onset to the tick\'s end and to each retry fire, reads its mode and alert threshold at each check, and cancels its alert only at a retry-timer stop, at a teardown\'s timer stop and at shutdown', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof PersonaEpisodesModule = 'createTmuxUnresponsiveCondition'
  const EPISODES_FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const EPISODES_CLOCK: keyof PersonaEpisodes = 'clock'
  const ONSET_AT_TICK: keyof TmuxUnresponsiveCondition = 'onsetAtTick'
  const ONSET_AT_RETRY: keyof TmuxUnresponsiveCondition = 'onsetAtRetry'
  const CANCEL_ALERT: keyof TmuxUnresponsiveCondition = 'cancelAlert'
  const MODE: keyof TmuxUnresponsiveConditionDeps = 'healthCheckOn'
  const THRESHOLD: keyof TmuxUnresponsiveConditionDeps = 'alertThresholdMs'
  const TICK_END: keyof HealthCheckDeps = 'onTickEnd'
  const TICK_NOW: keyof HealthCheckDeps = 'now'
  const RETRY_FIRE: keyof UnavailableRetryDeps = 'onRetryFire'
  const RETRY_STOPPED: keyof UnavailableRetryDeps = 'onStopped'
  const UNCLASSIFIED_FACTORY: keyof typeof PersonaEpisodesModule = 'createUnclassifiedErrorEpisodes'
  const RETRY_STOPPED_ENTRY: keyof UnclassifiedErrorEpisodes = 'retryStopped'
  const TORN_DOWN: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_STOP_TORN_DOWN'
  const THRESHOLD_IN_EFFECT: keyof typeof AdSettingsModule = 'adAlertThresholdMsInEffect'
  const INTERVAL: keyof PersonaConfig = 'health_check_interval'

  test('the health check\'s tick-end hook is the condition\'s tick onset entry, given the tick\'s start, and the tick reads its start on the notice episodes\' own clock', () => {
    const condition = constOf(FACTORY)
    declaredOnce(condition)
    const props = onlyCallProps('initHealthCheck')

    // `(t) => <condition>.onsetAtTick(t)` (block or expression body), or the
    // entry itself; the parameter's name is free.
    const call = `${condition}\\.${ONSET_AT_TICK}\\(\\1\\)`
    expect(props.get(TICK_END)).toMatch(
      new RegExp(`^(?:${condition}\\.${ONSET_AT_TICK}|\\(?(\\w+)\\)? => (?:\\{ ${call};? \\}|${call}))$`),
    )

    // The clock the condition reads its first refusal on (the episodes'),
    // read at each tick: not the system clock by another name, not a value.
    const episodes = constOf(EPISODES_FACTORY)
    declaredOnce(episodes)
    expect(props.get(TICK_NOW)).toMatch(new RegExp(`^\\(\\) => ${episodes}\\.${EPISODES_CLOCK}\\.now\\(\\)$`))
  })

  test('the retry controller\'s per-fire observer is the condition\'s retry onset entry, given the persona and the fire time', () => {
    const condition = constOf(FACTORY)
    declaredOnce(condition)
    const hook = onlyCallProps('createUnavailableRetryController').get(RETRY_FIRE)
    expect(hook).toBeDefined()
    // `(key, firedAt) => <condition>.onsetAtRetry(key, firedAt)` (block or
    // expression body); the parameters' names are free. Only a wrapper: the
    // condition is declared after the controller is built.
    const call = `${condition}\\.${ONSET_AT_RETRY}\\(\\1, \\2\\)`
    expect(hook).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => (?:\\{ ${call};? \\}|${call})$`))
  })

  test('the two onset entries are called only from those two bindings', () => {
    const condition = constOf(FACTORY)
    for (const [entry, binding] of [
      [ONSET_AT_TICK, onlyCallProps('initHealthCheck').get(TICK_END)!],
      [ONSET_AT_RETRY, onlyCallProps('createUnavailableRetryController').get(RETRY_FIRE)!],
    ]) {
      expect([entry, indicesOf(new RegExp(`\\.\\s*${entry}\\b`, 'g'), SERVER_CODE).length]).toEqual([entry, 1])
      expect(binding).toContain(`${condition}.${entry}`)
    }
  })

  test('the mode is read at each check from the applied config holder\'s health_check_interval (the field startHealthCheck starts the tick with), with the start-time config as the fallback', () => {
    const mode = onlyCallProps(FACTORY).get(MODE)
    expect(mode).toBeDefined()
    // `() => (<holder> ?? <start-time>).health_check_interval !== 0`: read
    // at call time, never a value or a copy of the holder taken once.
    const loaded = loadedConfigName(SERVER_CODE)
    const m = mode!.match(new RegExp(`^\\(\\) => \\(${loaded} \\?\\? (\\w+)\\)\\.${INTERVAL} !== 0$`))
    expect(m).not.toBeNull()
    // The fallback is the start-time applied config the bring-up launch and
    // the restart delay read (pinned in the bring-up describe above).
    const launch = onlyCallProps('createPersonaBringUpController').get('launch')!
    expect(launch.match(/\?\? (\w+), false\)$/)![1]).toBe(m![1])
    expect(m![1]).not.toBe(loaded)
    // The same field the tick is started with.
    expect(onlyCallArgs('startHealthCheck')).toEqual([`${loaded}.${INTERVAL}`])
  })

  test('the alert threshold is \'s accessor of the threshold in effect itself, imported from ad-settings, never called (a value taken once) or shadowed in server.ts', () => {
    expect(onlyCallProps(FACTORY).get(THRESHOLD)).toBe(THRESHOLD_IN_EFFECT)
    expect(importSource(SERVER_CODE, THRESHOLD_IN_EFFECT)).toBe('./ad-settings.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${THRESHOLD_IN_EFFECT}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(indicesOf(new RegExp(`\\b${THRESHOLD_IN_EFFECT}\\s*\\(`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('the retry controller\'s stop observer calls the condition\'s alert cancel and the unclassified-error episodes\' stop entry, each given the persona and the stop reason and each in its own try/catch', () => {
    const condition = constOf(FACTORY)
    declaredOnce(condition)
    const unclassified = constOf(UNCLASSIFIED_FACTORY)
    declaredOnce(unclassified)
    const hook = onlyCallProps('createUnavailableRetryController').get(RETRY_STOPPED)
    expect(hook).toBeDefined()
    // `(key, reason) => { try { <condition>.cancelAlert(key, reason) } catch { }
    // try { <episodes>.retryStopped(key, reason) } catch { } }`, in either
    // order; the parameters' names are free. Only a wrapper: both are
    // declared after the controller is built. Each call is isolated, so one
    // consumer that throws never skips the other.
    const cancel = isolated(`${condition}\\.${CANCEL_ALERT}\\(\\1, \\2\\)`)
    const stopped = isolated(`${unclassified}\\.${RETRY_STOPPED_ENTRY}\\(\\1, \\2\\)`)
    expect(hook).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => \\{ (?:${cancel} ${stopped}|${stopped} ${cancel}) \\}$`))
  })

  test('the alert is cancelled only by the retry controller\'s stop observer and by the lifecycle\'s stopRetryTimer, with the torn-down reason (server.ts\'s two cancelAlert calls)', () => {
    const condition = constOf(FACTORY)
    const cancels = indicesOf(new RegExp(`\\.\\s*${CANCEL_ALERT}\\s*\\(`, 'g'), SERVER_CODE)
    expect(cancels).toHaveLength(2)
    expect(onlyCallProps('createUnavailableRetryController').get(RETRY_STOPPED)).toContain(`${condition}.${CANCEL_ALERT}(`)
    expect(onlyCallProps('createPersonaLifecycle').get('stopRetryTimer')).toMatch(
      new RegExp(`\\b${condition}\\.${CANCEL_ALERT}\\((\\w+), ${TORN_DOWN}\\)`),
    )
    // One call lies inside each factory's argument.
    const inside = (factory: string) => {
      const [start, end] = balancedAfter(SERVER_CODE, onlyCallOf(factory), '(', ')')
      return cancels.filter((at) => at > start && at < end).length
    }
    expect([inside('createUnavailableRetryController'), inside('createPersonaLifecycle')]).toEqual([1, 1])
  })
})

// ---------------------------------------------------------------------------
// Static audit: the unclassified-error episodes'
// production bindings
//
// The outage state's unclassified sink (`OutageStateDeps.unclassifiedSink`),
// the episodes' configured-key lookup and log-only route
// (`UnclassifiedErrorEpisodesDeps.isConfigured`, `logOnly`), the retry
// controller's stop observer and the restart module's `onCapReached` are all
// optional or take any body: absent, no UNCLASSIFIED outcome reaches an
// episode, every key reads as configured (an alert for a persona no longer
// configured would reach Slack), a log-only alert goes nowhere, and an
// episode never ends at a recovered retry or at the cap. So a production
// wiring that dropped one, bound it to a no-op or a local shadow, built a
// second instance, installed the sink twice or after the start pass would
// type-check and pass every behaviour suite. What the episodes do is tested
// in tests/persona-episodes.test.ts, the reporting point in
// tests/outage-state.test.ts and the end-to-end cases in
// tests/unavailable-retry.test.ts; the stop observer's binding is pinned in
// the describe above. Pinned here: the build and the other bindings.
// ---------------------------------------------------------------------------

describe('main() builds the one unclassified-error episodes instance over the notice episodes before the start pass, installs it as the outage state\'s unclassified sink, routes its log-only alert through recordStartupError, and ends its episode at the restart cap', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof PersonaEpisodesModule = 'createUnclassifiedErrorEpisodes'
  const EPISODES_FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const LABEL: keyof typeof PersonaEpisodesModule = 'PERSONA_UNCLASSIFIED_ERROR_LABEL'
  const END_CAPPED: keyof typeof PersonaEpisodesModule = 'UNCLASSIFIED_ERROR_END_CAPPED'
  const EPISODES: keyof UnclassifiedErrorEpisodesDeps = 'episodes'
  const LOG: keyof UnclassifiedErrorEpisodesDeps = 'log'
  const THRESHOLD: keyof UnclassifiedErrorEpisodesDeps = 'alertThresholdMs'
  const IS_CONFIGURED: keyof UnclassifiedErrorEpisodesDeps = 'isConfigured'
  const LOG_ONLY: keyof UnclassifiedErrorEpisodesDeps = 'logOnly'
  const END: keyof UnclassifiedErrorEpisodes = 'end'
  const RETRY_STOPPED_ENTRY: keyof UnclassifiedErrorEpisodes = 'retryStopped'
  const REPORT: keyof UnclassifiedErrorEpisodes = 'report'
  const SINK: keyof OutageStateDeps = 'unclassifiedSink'
  const CAP_REACHED: keyof RestartDeps = 'onCapReached'
  const RETRY_STOPPED: keyof UnavailableRetryDeps = 'onStopped'
  const THRESHOLD_IN_EFFECT: keyof typeof AdSettingsModule = 'adAlertThresholdMsInEffect'

  /** Every path that can report an UNCLASSIFIED outcome: the start bring-up, the restart module and the health check. */
  function startPass(): number[] {
    return [startResolution(SERVER_CODE).bringUpAt, onlyCallOf('initRestart'), onlyCallOf('initHealthCheck')]
  }

  test('the instance is built exactly once, in main()\'s own statement list (not at module scope, behind no branch), over the one notice episodes instance, after it and before the retry controller, the outage state\'s install and the start pass', () => {
    const at = onlyCallOf(FACTORY)
    const unclassified = constOf(FACTORY)
    declaredOnce(unclassified)
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${unclassified}\\s*=\\s*${FACTORY}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    expect(decl).toBeLessThan(at)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    expect(importSource(SERVER_CODE, FACTORY)).toBe('./persona-episodes.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])

    // Over the one episodes instance: a teardown's forget and shutdown's
    // close reach its episode.
    const episodes = constOf(EPISODES_FACTORY)
    expect(onlyCallProps(FACTORY).get(EPISODES)).toBe(episodes)
    expect(at).toBeGreaterThan(onlyCallOf(EPISODES_FACTORY))

    for (const later of [onlyCallOf('createUnavailableRetryController'), onlyCallOf('initOutageState'), ...startPass()]) {
      expect(at).toBeLessThan(later)
    }
  })

  test('its log is the server log and its alert threshold is \'s accessor of the threshold in effect itself, never a value taken once', () => {
    const props = onlyCallProps(FACTORY)
    expect(props.get(LOG)).toMatch(/^\((\w+)\) => console\.error\(\1\)$/)
    expect(props.get(THRESHOLD)).toBe(THRESHOLD_IN_EFFECT)
    expect(importSource(SERVER_CODE, THRESHOLD_IN_EFFECT)).toBe('./ad-settings.ts')
  })

  test('its configured-key lookup asks the live applied-persona lookup, getAppliedPersona, for the key it is given, at each check', () => {
    // `(key) => getAppliedPersona(key) !== undefined`; the parameter's name is free.
    expect(onlyCallProps(FACTORY).get(IS_CONFIGURED)).toMatch(/^\(?(\w+)\)? => getAppliedPersona\(\1\) !== undefined$/)
    declaredOnce('getAppliedPersona')
    expect(importSource(SERVER_CODE, 'getAppliedPersona')).toBeUndefined()
  })

  test('its log-only route is one recordStartupError call with the exported persona-unclassified-error label and the exported entry text of the persona\'s key and the alert\'s text', () => {
    const ENTRY_TEXT = 'personaUnclassifiedErrorEntryText'
    const route = onlyCallProps(FACTORY).get(LOG_ONLY)
    expect(route).toBeDefined()
    // `(key, text) => recordStartupError(PERSONA_UNCLASSIFIED_ERROR_LABEL, personaUnclassifiedErrorEntryText(key, text))`
    // (block or expression body); the parameters' names are free.
    const call = `recordStartupError\\(${LABEL}, ${ENTRY_TEXT}\\(\\1, \\2\\)\\)`
    expect(route).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => (?:\\{ ${call};? \\}|${call})$`))
    expect(importSource(SERVER_CODE, 'recordStartupError')).toBe('./startup-errors.ts')
    expect(importSource(SERVER_CODE, LABEL)).toBe('./persona-episodes.ts')
    expect(importSource(SERVER_CODE, ENTRY_TEXT)).toBe('./persona-episodes.ts')
    for (const name of ['recordStartupError', LABEL, ENTRY_TEXT]) {
      expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)).toEqual([])
    }
  })

  test('it is the unclassified sink of the one initOutageState call, in main()\'s own statement list before the start pass; nothing else names an unclassified sink', () => {
    const install = onlyCallOf('initOutageState')
    expect(onlyCallProps('initOutageState').get(SINK)).toBe(constOf(FACTORY))
    expect(atMainTopLevel(SERVER_CODE, install)).toBe(true)
    for (const later of startPass()) expect(install).toBeLessThan(later)
    const named = indicesOf(new RegExp(`\\b${SINK}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(1)
    const [open, close] = balancedAfter(SERVER_CODE, install, '(', ')')
    expect(named[0]! > open && named[0]! < close).toBe(true)
  })

  test('the restart module\'s onCapReached raises the cap notice, ends the persona\'s episode with the capped reason and stops its retry timer with the capped reason, for the key it is given, each in its own try/catch', () => {
    // Tied to src by type: renaming either fails the typecheck.
    const STOP: keyof UnavailableRetryController = 'stop'
    const STOP_CAPPED: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_STOP_CAPPED'
    const unclassified = constOf(FACTORY)
    const controller = constOf('createUnavailableRetryController')
    const hook = onlyCallProps('initRestart').get(CAP_REACHED)
    expect(hook).toBeDefined()
    // `(key) => { try { notifyRestartCapReached(key) } catch { } try { <episodes>.end(key, UNCLASSIFIED_ERROR_END_CAPPED) } catch { }
    // try { <controller>.stop(key, UNAVAILABLE_RETRY_STOP_CAPPED) } catch { } }`, in any order; the parameter's name is free.
    const steps = [
      isolated('notifyRestartCapReached\\(\\1\\)'),
      isolated(`${unclassified}\\.${END}\\(\\1, ${END_CAPPED}\\)`),
      isolated(`${controller}\\.${STOP}\\(\\1, ${STOP_CAPPED}\\)`),
    ]
    const orders = steps.flatMap((a) => steps.filter((b) => b !== a).flatMap((b) => steps.filter((c) => c !== a && c !== b).map((c) => `${a} ${b} ${c}`)))
    expect(orders).toHaveLength(6)
    expect(hook).toMatch(new RegExp(`^\\(?(\\w+)\\)? => \\{ (?:${orders.join('|')}) \\}$`))
    expect(importSource(SERVER_CODE, 'notifyRestartCapReached')).toBe('./session-manager.ts')
    expect(importSource(SERVER_CODE, END_CAPPED)).toBe('./persona-episodes.ts')
    expect(importSource(SERVER_CODE, STOP_CAPPED)).toBe('./unavailable-retry.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+(?:notifyRestartCapReached|${END_CAPPED}|${STOP_CAPPED})\\b`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('the instance is named only at its build, as the sink, in the stop observer, in onCapReached and in the latch\'s unclassified hold: its end and stop entries are called from those bindings alone, and server.ts reports to it directly nowhere', () => {
    const unclassified = constOf(FACTORY)
    const named = indicesOf(new RegExp(`\\b${unclassified}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(5)
    // Each use located: the declaration, and one inside each binding (the
    // latch's hold names it before its declaration, as a call-time read).
    const decl = SERVER_CODE.match(new RegExp(`\\bconst\\s+${unclassified}\\b`))!
    expect(named).toContain(decl.index! + decl[0].length - unclassified.length)
    const within = (call: string) => {
      const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf(call), '(', ')')
      return named.filter((at) => at > open && at < close).length
    }
    expect([within('initOutageState'), within('createUnavailableRetryController'), within('initRestart'), within(BIND_LATCH_HOLDS)]).toEqual([1, 1, 1, 1])

    const calls = (entry: string) => indicesOf(new RegExp(`\\b${unclassified}\\s*[?!]?\\.\\s*${entry}\\s*\\(`, 'g'), SERVER_CODE)
    expect(calls(REPORT)).toEqual([])
    expect(calls(END)).toHaveLength(2)
    expect(calls(RETRY_STOPPED_ENTRY)).toHaveLength(1)
    expect(onlyCallProps('initRestart').get(CAP_REACHED)).toContain(`${unclassified}.${END}(`)
    expect(latchHoldProps().get(HOLD_END_UNCLASSIFIED)).toContain(`${unclassified}.${END}(`)
    expect(onlyCallProps('createUnavailableRetryController').get(RETRY_STOPPED)).toContain(`${unclassified}.${RETRY_STOPPED_ENTRY}(`)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the kill-failure
// alerts' production bindings
//
// `KillFailureAlertsDeps.isConfigured` and `logOnly` are optional (absent,
// every key reads as configured, so an alert for a persona no longer in the
// applied configuration would reach Slack, and a log-only alert goes
// nowhere), the session manager's install is optional (absent, every alert is
// one log line and no episode ever opens or ends), and any episodes object
// type-checks as `episodes` (one a teardown never forgets and shutdown never
// closes). So a production wiring that dropped one, bound it to a constant or
// a second instance, installed the alerts after the start sweep or the start
// pass, or kept a module-scope copy would type-check and pass every behaviour
// suite. What the alerts do is tested in tests/persona-episodes.test.ts and
// end to end on the recovery harness (tests/restart.test.ts,
// tests/session-manager.test.ts); the routing's kill-failed query is pinned in
// the routing's describe below. Pinned here: the build, the install, the
// restart adapter's raise and where the persona teardown's alert raiser names
// the instance (its form is pinned in tests/reload-wiring.test.ts).
// ---------------------------------------------------------------------------

describe('main() builds the one kill-failure alerts instance over the notice episodes, with the live applied-persona lookup and recordStartupError as its log-only route, and installs it in the session manager before the restart module, the start sweep and the start pass', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof PersonaEpisodesModule = 'createKillFailureAlerts'
  const EPISODES_FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const INSTALL: keyof typeof SessionManagerModule = 'setKillFailureAlerts'
  const RAISE: keyof typeof SessionManagerModule = 'raisePersonaKillFailureAlert'
  const START_SWEEP: keyof typeof SessionManagerModule = 'reconcileOrphans'
  const KILL_ADAPTER: keyof typeof ServerModule = '_buildKillSessionAdapter'
  const EPISODES: keyof KillFailureAlertsDeps = 'episodes'
  const LOG: keyof KillFailureAlertsDeps = 'log'
  const IS_CONFIGURED: keyof KillFailureAlertsDeps = 'isConfigured'
  const LOG_ONLY: keyof KillFailureAlertsDeps = 'logOnly'

  test('the instance is built exactly once, in main()\'s own statement list (not at module scope, behind no branch), over the one notice episodes instance, after it; its deps are exactly these four', () => {
    const at = onlyCallOf(FACTORY)
    const alerts = constOf(FACTORY)
    declaredOnce(alerts)
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${alerts}\\s*=\\s*${FACTORY}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    expect(importSource(SERVER_CODE, FACTORY)).toBe('./persona-episodes.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])

    // Over the one episodes instance: a teardown's forget and shutdown's
    // close reach its episode, and its destination post is the notifier's.
    expect(onlyCallProps(FACTORY).get(EPISODES)).toBe(constOf(EPISODES_FACTORY))
    expect(at).toBeGreaterThan(onlyCallOf(EPISODES_FACTORY))
    expect([...onlyCallProps(FACTORY).keys()].sort()).toEqual([EPISODES, IS_CONFIGURED, LOG, LOG_ONLY].sort())
  })

  test('its log is the server log; its configured-key lookup asks the live applied-persona lookup, getAppliedPersona, for the key it is given, at each raise', () => {
    const props = onlyCallProps(FACTORY)
    expect(props.get(LOG)).toMatch(/^\((\w+)\) => console\.error\(\1\)$/)
    // `(key) => getAppliedPersona(key) !== undefined`; the parameter's name is free.
    expect(props.get(IS_CONFIGURED)).toMatch(/^\(?(\w+)\)? => getAppliedPersona\(\1\) !== undefined$/)
    declaredOnce('getAppliedPersona')
    expect(importSource(SERVER_CODE, 'getAppliedPersona')).toBeUndefined()
  })

  test('its log-only route is one recordStartupError call with the class and the entry it is given, unchanged', () => {
    // `(classLabel, entry) => recordStartupError(classLabel, entry)` (block or
    // expression body); the parameters' names are free.
    const call = 'recordStartupError\\(\\1, \\2\\)'
    expect(onlyCallProps(FACTORY).get(LOG_ONLY)).toMatch(new RegExp(`^\\((\\w+), (\\w+)\\) => (?:\\{ ${call};? \\}|${call})$`))
    expect(importSource(SERVER_CODE, 'recordStartupError')).toBe('./startup-errors.ts')
  })

  test('it is installed in the session manager exactly once, in main()\'s own statement list, after its build and before the restart module, the start sweep and the start pass; the install is the session manager\'s import', () => {
    const alerts = constOf(FACTORY)
    const install = onlyCallOf(INSTALL)
    expect(onlyCallArgs(INSTALL)).toEqual([alerts])
    expect(atMainTopLevel(SERVER_CODE, install)).toBe(true)
    expect(install).toBeGreaterThan(onlyCallOf(FACTORY))
    for (const later of [onlyCallOf('initRestart'), onlyCallOf(START_SWEEP), startResolution(SERVER_CODE).bringUpAt]) {
      expect(install).toBeLessThan(later)
    }
    for (const name of [INSTALL, RAISE]) {
      expect([name, importSource(SERVER_CODE, name)]).toEqual([name, './session-manager.ts'])
      expect([name, indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
    }
  })

  test('the instance is named only at its build, its install, the routing holder\'s assignment, the persona teardown\'s alert raiser and the old-life wait\'s bindings (no module-scope copy, no second use)', () => {
    const alerts = constOf(FACTORY)
    const ALERT_RAISE: keyof KillFailureAlerts = 'raise'
    const TEARDOWN_RAISER: keyof PersonaLifecycleDeps = 'raiseKillFailureAlert'
    const WAIT_ALERTS: keyof OldLifeWaitBindings = 'killFailureAlerts'
    const named = indicesOf(new RegExp(`\\b${alerts}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(5)
    // The fifth is the old-life wait's alert sink: that one
    // member of its bindings and nothing else there (its install is pinned in
    // the old-life wait's describe).
    const waitProps = onlyCallProps('setOldLifeWaitBindings')
    expect(withinCall(named, onlyCallOf('setOldLifeWaitBindings'))).toBe(1)
    expect([...waitProps].filter(([, value]) => new RegExp(`\\b${alerts}\\b`).test(value)).map(([prop]) => prop)).toEqual([WAIT_ALERTS])
    // The install's one argument starts right at its opening parenthesis.
    expect(named).toContain(balancedAfter(SERVER_CODE, onlyCallOf(INSTALL), '(', ')')[0])
    // The third is the routing holder's assignment (pinned in the routing's describe below).
    // The fourth is the persona teardown's raiser: one
    // raise on the instance inside createPersonaLifecycle's call, as the value
    // of its alert raiser and nothing else (its whole form is pinned in
    // tests/reload-wiring.test.ts).
    const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf('createPersonaLifecycle'), '(', ')')
    expect(named.filter((at) => at > open && at < close)).toHaveLength(1)
    const lifecycleProps = onlyCallProps('createPersonaLifecycle')
    expect(lifecycleProps.get(TEARDOWN_RAISER)).toContain(`${alerts}.${ALERT_RAISE}(`)
    expect([...lifecycleProps].filter(([, value]) => new RegExp(`\\b${alerts}\\b`).test(value)).map(([prop]) => prop)).toEqual([TEARDOWN_RAISER])
    for (const at of named) expect(insideMain(at)).toBe(true)
  })

  test('the restart kill adapter raises the kill retry\'s decision once, for its key and the retry\'s result, after the outcome\'s own handling (latchOnRestartKillOutcome) and before it answers the outcome; server.ts raises it nowhere else', () => {
    const [start, end] = exportedFunctionBody(KILL_ADAPTER)
    const raises = callsOf(RAISE)
    expect(raises).toHaveLength(1)
    const at = raises[0]!
    expect(at > start && at < end).toBe(true)
    const body = SERVER_CODE.slice(start, end)
    // The adapter's key (the returned arrow's first parameter; its name is free) and the retry's result.
    const key = body.match(/\breturn\s+async\s+\(\s*(\w+)/)![1]!
    const retried = body.match(/\bconst\s+(\w+)\s*=\s*await\s+retryPersonaKill\s*\(/)![1]!
    const [first, second] = splitTopLevel(callArguments(SERVER_CODE, at))
    expect([first, second]).toEqual([key, retried])
    expect(at).toBeGreaterThan(callsOf('latchOnRestartKillOutcome').find((offset) => offset > start && offset < end)!)
    expect(at).toBeLessThan(start + body.lastIndexOf('return outcome'))
  })
})

// ---------------------------------------------------------------------------
// Static audit: the one per-persona latch and its
// CONFLICT notice binding
//
// Nothing makes main() build the latch or bind its notice, and any episodes
// object with `begin` and `post` type-checks as the binding's target. So a
// production wiring that dropped the build or the binding, built a second
// latch (one a launch sets, another the notice watches), built or bound it
// after the start pass (a first launch's CONFLICT with no latch, or no
// notice, to reach), bound the notice twice (two posts in one episode) or to
// episodes other than the one instance (which a teardown never forgets and
// shutdown never closes), or seeded the latch from a file (it is
// held in server memory only) would pass every behaviour suite. What the
// latch and its notice do is tested in tests/conflict-latch.test.ts; pinned
// here: the build and the binding.
// ---------------------------------------------------------------------------

describe('main() builds the one per-persona latch, in server memory only, before the start pass, and binds its CONFLICT notice once to the one set of notice episodes', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const BIND: keyof typeof ConflictLatchModule = 'bindConflictNotice'
  const OBSERVER_FACTORY: keyof typeof ConflictLatchModule = 'createConflictNoticeObserver'
  const EPISODES_FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const LOG: keyof ConflictLatchDeps = 'log'
  const ADD_OBSERVER: keyof ConflictLatch = 'addSetObserver'
  const SET: keyof ConflictLatch = 'set'
  const SET_FROM_CONFLICT: keyof ConflictLatch = 'setFromConflict'

  const LATCH_PATH = join(SRC_DIR, 'conflict-latch.ts')

  test('the latch is built exactly once, in main()\'s own statement list (not at module scope, behind no branch), after the notice episodes and before the retry controller and the start pass', () => {
    const at = onlyCallOf(LATCH_FACTORY)
    const latch = constOf(LATCH_FACTORY)
    declaredOnce(latch)
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${latch}\\s*=\\s*${LATCH_FACTORY}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    expect(decl).toBeLessThan(at)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    expect(importSource(SERVER_CODE, LATCH_FACTORY)).toBe('./conflict-latch.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${LATCH_FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])

    expect(at).toBeGreaterThan(onlyCallOf(EPISODES_FACTORY))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)
  })

  test('its only dependency is the server log: no option loads latch state from anywhere', () => {
    const props = onlyCallProps(LATCH_FACTORY)
    expect([...props.keys()]).toEqual([LOG])
    expect(props.get(LOG)).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
  })

  test('its CONFLICT notice is bound exactly once, in main()\'s own statement list after the build and before the retry controller and the start pass, to the latch and the one notice episodes instance; nothing else in server.ts adds a set observer', () => {
    const at = onlyCallOf(BIND)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(importSource(SERVER_CODE, BIND)).toBe('./conflict-latch.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${BIND}\\b`, 'g'), SERVER_CODE)).toEqual([])

    expect(onlyCallArgs(BIND)).toEqual([constOf(LATCH_FACTORY), constOf(EPISODES_FACTORY)])
    expect(at).toBeGreaterThan(onlyCallOf(LATCH_FACTORY))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)

    // No second binding by hand: the notice's observer is built only inside
    // the binding, and no set observer is added in server.ts.
    expect(callsOf(OBSERVER_FACTORY)).toEqual([])
    expect(indicesOf(new RegExp(`\\.\\s*${ADD_OBSERVER}\\s*\\(`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('nothing in main() loads latch state from a file: no statement of main() sets the latch, the instance is named only at its build, its two bindings, its install, the latch re-check\'s build and binding, its five latched queries in main() (the retry action\'s, the restart work\'s, the reconnect adapter\'s inside the restart module\'s call, the health tick\'s and the permission poller\'s), the persona routing\'s holder assignment and the teardown\'s forget, and the latch module imports no file-system module', () => {
    const latch = constOf(LATCH_FACTORY)
    const IS_LATCHED: keyof ConflictLatch = 'isLatched'

    // No seed: no statement in main()'s own list records a latch, and nothing
    // in server.ts calls a set entry on it at all.
    const sets = indicesOf(new RegExp(`\\b${latch}\\s*[?!]?\\.\\s*(?:${SET}|${SET_FROM_CONFLICT})\\s*\\(`, 'g'), SERVER_CODE)
    for (const set of sets) expect(atMainTopLevel(SERVER_CODE, set)).toBe(false)
    expect(sets).toEqual([])

    // Named only at its build, then once inside each of: the holds' binding
    // and the notice's binding, the latch
    // re-check's build (its `latch` input) and its binding (
    // both pinned in the re-check's describe below), the session
    // manager's install, the retry run's gate's latched query (the retry

    // check's latched query, and the persona teardown's latch forget (its
    // form is pinned in tests/reload-wiring.test.ts); twice inside the restart
    // module's call: its own latched query and the reconnect adapter's, asked
    // right before /mcp reconnect is typed; once inside the permission
    // poller's call, its latched-persona query; and once as the
    // value of the persona routing's module-scope holder, which the routing's
    // lost-message latched query reads at call time. The
    // queries' forms are pinned in the describe below; the holder's in the
    // persona routing's describe.
    const named = indicesOf(new RegExp(`\\b${latch}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(17)
    expect(withinCall(named, onlyCallOf('createReplyReminders'))).toBe(1)
    expect(withinCall(named, onlyCallOf('createDeliveryReporting'))).toBe(1)
    const decl = SERVER_CODE.match(new RegExp(`\\bconst\\s+${latch}\\b`))!
    expect(named[0]).toBe(decl.index! + decl[0].length - latch.length)
    const withinAt = (at: number) => {
      const [open, close] = balancedAfter(SERVER_CODE, at, '(', ')')
      return named.filter((offset) => offset >= open && offset < close).length
    }
    const within = (call: string) => withinAt(onlyCallOf(call))
    expect(
      [BIND_LATCH_HOLDS, BIND, RECHECK_BUILDER, RECHECK_BIND, 'setConflictLatch', 'createFullModeRetryAction', 'initRestart', 'initHealthCheck', 'createPersonaLifecycle', 'startPermissionPoller'].map(within),
    ).toEqual([1, 1, 1, 1, 1, 0, 2, 1, 1, 1])
    expect(onlyCallProps(RECHECK_BUILDER).get(RECHECK_LATCH)).toBe(latch)
    expect(within('createDeliveryEngines')).toBe(1)
    expect(withinRetryRunGate(named)).toBe(1)
    // The restart module's second: the reconnect adapter's, built inside its call.
    const [restartOpen, restartClose] = balancedAfter(SERVER_CODE, onlyCallOf('initRestart'), '(', ')')
    const adapter = onlyReconnectAdapterBuild()
    expect(adapter > restartOpen && adapter < restartClose).toBe(true)
    expect(withinAt(adapter)).toBe(1)
    expect(onlyCallProps('createPersonaLifecycle').get('forgetConflictLatch')).toContain(`${latch}.`)
    // The twelfth: the routing holder's one assignment, the bare latch.
    const routing = routingHolder(ROUTING_LATCHED, IS_LATCHED, latch, [CHECK_LATCHED])
    expect(named.filter((offset) => offset > routing.at && offset < routing.end)).toHaveLength(1)

    // The factory itself reads no file: the latch module imports no
    // file-system module and opens no file through Bun.
    const latchCode = stripComments(readFileSync(LATCH_PATH, 'utf-8'))
    expect(indicesOf(/\bfrom\s*['"](?:node:)?fs(?:\/promises)?['"]/g, latchCode)).toEqual([])
    expect(indicesOf(/\brequire\s*\(/g, latchCode)).toEqual([])
    expect(indicesOf(/\bBun\s*\.\s*file\s*\(/g, latchCode)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Static audit: what
// the latch holds back: its hold observer, its install in the session
// manager and its latched query
//
// Every one of these bindings is optional or takes any body: absent, the
// session manager has no latch (a CONFLICT logs one line and nothing is
// latched for later launches to ask), the restart work, the retry action and
// the health tick read every persona as not latched (each attempts again for
// a latched persona), and a latch leaves its retry timer running, its
// tmux-unresponsive condition open (a recovery posted later, or never) and its
// unclassified-error episode open. Observers run in the order they are added,
// so holds bound after the notice would post the CONFLICT notice with the
// timer still armed. A production wiring that dropped one, bound it twice,
// bound it to a no-op, the wrong reason or the condition-end entry (whose
// exceptions must not apply to a latch), or installed the latch after
// the start pass would type-check and pass every behaviour suite. What each
// does is tested in tests/conflict-latch.test.ts, tests/session-manager.test.ts,
// tests/restart.test.ts, tests/unavailable-retry.test.ts and
// tests/health-check.test.ts; pinned here: the bindings.
// ---------------------------------------------------------------------------

describe('main() binds the latch\'s holds before its CONFLICT notice, installs the latch in the session manager before the start pass, and binds its latched query into the retry action, the restart work, the health tick and the permission poller', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const BIND_NOTICE: keyof typeof ConflictLatchModule = 'bindConflictNotice'
  const HOLD_OBSERVER_FACTORY: keyof typeof ConflictLatchModule = 'createConflictLatchHoldObserver'
  const IS_LATCHED: keyof ConflictLatch = 'isLatched'
  const RETRY_LATCHED: keyof FullModeRetryDeps = 'isLatched'
  const RESTART_LATCHED: keyof RestartDeps = 'isLatched'
  const TICK_LATCHED: keyof HealthCheckDeps = 'isLatched'
  const POLLER_LATCHED: keyof PollerDeps = 'isPersonaLatched'
  const STOP: keyof UnavailableRetryController = 'stop'
  const CONDITION_END: keyof TmuxUnresponsiveCondition = 'end'
  const EPISODE_END: keyof UnclassifiedErrorEpisodes = 'end'
  const STOP_LATCHED: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_STOP_LATCHED'
  const TMUX_END_LATCHED: keyof typeof PersonaEpisodesModule = 'TMUX_UNRESPONSIVE_END_LATCHED'
  const UNCLASSIFIED_END_LATCHED: keyof typeof PersonaEpisodesModule = 'UNCLASSIFIED_ERROR_END_LATCHED'
  const INSTALL: keyof typeof SessionManagerModule = 'setConflictLatch'

  /** `name` is imported from `module` and declared nowhere in server.ts. */
  function importedOnly(name: string, module: string): void {
    expect(importSource(SERVER_CODE, name)).toBe(module)
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)).toEqual([])
  }

  test('the holds are bound exactly once, in main()\'s own statement list, to the one latch with the server log, after the latch is built and BEFORE its CONFLICT notice is bound (set observers run in the order they are added), and before the start pass; server.ts builds no hold observer by hand', () => {
    const at = onlyCallOf(BIND_LATCH_HOLDS)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    importedOnly(BIND_LATCH_HOLDS, './conflict-latch.ts')

    const [latch, , log] = onlyCallArgs(BIND_LATCH_HOLDS)
    expect(latch).toBe(constOf(LATCH_FACTORY))
    expect(log).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)

    expect(at).toBeGreaterThan(onlyCallOf(LATCH_FACTORY))
    expect(at).toBeLessThan(onlyCallOf(BIND_NOTICE))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)

    expect(callsOf(HOLD_OBSERVER_FACTORY)).toEqual([])
  })

  test('the holds are exactly five: the retry timer stop, the silent end of tmux-unresponsive, the end of the unclassified-error episode, the slow-recovery end and the stuck-launch end (the last two bindings are pinned in their describes below)', () => {
    expect([...latchHoldProps().keys()].sort()).toEqual([HOLD_STOP_RETRY, HOLD_END_TMUX, HOLD_END_UNCLASSIFIED, HOLD_END_SLOW_RECOVERY, HOLD_END_STUCK_LAUNCH].sort())
  })

  test('the retry-timer hold stops the persona\'s timer on the one retry controller through its stop entry, with the latch\'s own stop reason, never through the condition-end entry', () => {
    const controller = constOf('createUnavailableRetryController')
    declaredOnce(controller)
    const hold = latchHoldProps().get(HOLD_STOP_RETRY)
    expect(hold).toMatch(oneKeyArrow(`${controller}\\.${STOP}\\(\\1, ${STOP_LATCHED}\\)`))
    expect(hold).not.toContain('conditionEnded')
    importedOnly(STOP_LATCHED, './unavailable-retry.ts')
    // The latch's reason is named only by its import and this hold.
    expect(indicesOf(new RegExp(`\\b${STOP_LATCHED}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
  })

  test('the tmux-unresponsive hold ends the one condition silently (no recovery notice), for the persona it is given, with the latch\'s end reason and no reading', () => {
    const condition = constOf('createTmuxUnresponsiveCondition')
    declaredOnce(condition)
    const hold = latchHoldProps().get(HOLD_END_TMUX)
    expect(hold).toMatch(oneKeyArrow(`${condition}\\.${CONDITION_END}\\(\\1, ${TMUX_END_LATCHED}, undefined, \\{ silent: true \\}\\)`))
    importedOnly(TMUX_END_LATCHED, './persona-episodes.ts')
    expect(indicesOf(new RegExp(`\\b${TMUX_END_LATCHED}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    // The hold's is server.ts's only silent end.
    expect(indicesOf(/\bsilent\s*:/g, SERVER_CODE)).toHaveLength(1)
  })

  test('the unclassified hold ends the persona\'s episode on the one unclassified-error episodes instance, with the latch\'s end reason', () => {
    const unclassified = constOf('createUnclassifiedErrorEpisodes')
    declaredOnce(unclassified)
    const hold = latchHoldProps().get(HOLD_END_UNCLASSIFIED)
    expect(hold).toMatch(oneKeyArrow(`${unclassified}\\.${EPISODE_END}\\(\\1, ${UNCLASSIFIED_END_LATCHED}\\)`))
    importedOnly(UNCLASSIFIED_END_LATCHED, './persona-episodes.ts')
    expect(indicesOf(new RegExp(`\\b${UNCLASSIFIED_END_LATCHED}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
  })

  test('the latch is installed in the session manager exactly once (nothing uninstalls it), in main()\'s own statement list, after its holds and its notice are bound and before the retry controller and the start pass', () => {
    const at = onlyCallOf(INSTALL)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    importedOnly(INSTALL, './session-manager.ts')
    expect(onlyCallArgs(INSTALL)).toEqual([constOf(LATCH_FACTORY)])

    expect(at).toBeGreaterThan(onlyCallOf(BIND_LATCH_HOLDS))
    expect(at).toBeGreaterThan(onlyCallOf(BIND_NOTICE))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)
  })

  // The holds name the retry controller, the condition and the unclassified
  // episodes, all built after the latch is installed: a hold run before they
  // exist would throw (and be logged) and hold nothing back. Only a launch
  // can latch, and none starts before main() first yields.
  test('no statement awaits between the latch\'s install and the build of the last of the holds\' targets', () => {
    const install = onlyCallOf(INSTALL)
    const built = ['createUnavailableRetryController', 'createTmuxUnresponsiveCondition', 'createUnclassifiedErrorEpisodes'].map(onlyCallOf)
    const last = Math.max(...built)
    expect(last).toBeGreaterThan(install)
    expect(indicesOf(/\bawait\b/g, SERVER_CODE.slice(install, last))).toEqual([])
  })

  test('six latched queries and one read: the latched query is bound exactly once into each of the full-mode retry action, the restart work, the reconnect adapter (its second argument, after the persona lookup), the health tick and the permission poller (its isPersonaLatched), as a call-time read of the one latch\'s isLatched for the key it is given, and once into the persona routing, through its module-scope holder of that one latch, which the tmux-unavailable retry check\'s production deps also ask once', () => {
    const latch = constOf(LATCH_FACTORY)
    declaredOnce(latch)
    const query = oneKeyArrow(`${latch}\\.${IS_LATCHED}\\(\\1\\)`)
    expect(onlyCallProps('createFullModeRetryAction').get(RETRY_LATCHED)).toMatch(query)
    expect(onlyCallProps('initRestart').get(RESTART_LATCHED)).toMatch(query)
    expect(onlyCallProps('initHealthCheck').get(TICK_LATCHED)).toMatch(query)
    // the permission poller skips a latched persona's rows outside
    // check_permission, so the latch's re-check rounds stay its only reads.
    expect(onlyCallProps('startPermissionPoller').get(POLLER_LATCHED)).toMatch(query)
    // the reconnect adapter asks it right before typing /mcp reconnect.
    const [lookup, adapterQuery, ...extra] = reconnectAdapterArgs()
    expect([lookup, extra]).toEqual(['getAppliedPersona', ['getAppliedPersona', '{ retryStoreBusy: true }']])
    expect(adapterQuery).toMatch(query)

    // the persona routing, built at module scope before the
    // latch exists, reads it through its holder, whose one assignment is this
    // same latch (no second latch, no copy; see routingHolder). The
    // tmux-unavailable retry check's production deps read the same holder
    // once, for the key they are given.
    routingHolder(ROUTING_LATCHED, IS_LATCHED, latch, [CHECK_LATCHED])

    // No other latched member or query anywhere in server.ts: one member
    // inside each of the three calls in main(), one inside the module-scope
    // routing's call and one in the retry check's production deps, and one
    // query inside each of the three calls, the permission poller's call
    // (bound as isPersonaLatched, so no `isLatched:` member), the reconnect adapter's build
    // (the one inside the restart module's call), the routing's call and the
    // retry check's deps, which the check itself asks once (its `deps`
    // parameter's). Outside main, `isLatched:` is otherwise only a
    // parameter's type annotation (the reconnect adapter's latched gate), no
    // binding.
    const within = withinCall
    // The retry action's member and query sit in the retry run's gate, which
    // the action spreads (see the gate's describe).
    const allMembers = indicesOf(new RegExp(`\\b${IS_LATCHED}\\s*:`, 'g'), SERVER_CODE)
    const members = allMembers.filter(insideMain)
    expect(members).toHaveLength(4)
    expect(['createFullModeRetryAction', 'initRestart', 'initHealthCheck'].map((call) => within(members, onlyCallOf(call)))).toEqual([0, 1, 1])
    expect(withinRetryRunGate(members)).toBe(1)
    const outside = allMembers.filter((offset) => !insideMain(offset))
    const check = retryCheckDeps()
    const inCheck = (offsets: number[]) => offsets.filter((offset) => offset > check.start && offset < check.end).length
    expect(outside).toHaveLength(3)
    expect(within(outside, onlyCallOf('createPersonaRouting'))).toBe(1)
    expect(inCheck(outside)).toBe(1)
    expect(within(outside, SERVER_CODE.search(/\bfunction\s+reconnectLatchedAt\s*\(/))).toBe(1)
    const queries = indicesOf(new RegExp(`\\.\\s*${IS_LATCHED}\\s*\\(`, 'g'), SERVER_CODE)
    expect(queries).toHaveLength(12)
    expect(withinCall(queries, onlyCallOf('createReplyReminders'))).toBe(1)
    expect(withinCall(queries, onlyCallOf('createDeliveryReporting'))).toBe(1)
    expect(['createFullModeRetryAction', 'initRestart', 'initHealthCheck', 'createPersonaRouting', 'startPermissionPoller'].map((call) => within(queries, onlyCallOf(call)))).toEqual([0, 2, 1, 1, 1])
    expect(withinRetryRunGate(queries)).toBe(1)
    expect(within(queries, onlyReconnectAdapterBuild())).toBe(1)
    expect(inCheck(queries)).toBe(1)
    const CHECK: keyof typeof ServerModule = 'armMissingTmuxUnavailableRetry'
    const [checkStart, checkEnd] = exportedFunctionBody(CHECK)
    expect(queries.filter((offset) => offset > checkStart && offset < checkEnd)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the latch re-check
//
// Nothing in the type system makes main() build the re-check, build it once,
// over the one latch and the one persona serializer, bind it (its set
// observer arms a persona's timer at a new latch; its forget observer stops
// the timer at a teardown's forget), bind it after the holds and the notice
// (set observers run in the order they are added), before the start pass (a
// launch there can latch), or stop it at shutdown before the client is
// released. A wiring that dropped, doubled or reordered any of these would
// type-check and pass every behaviour suite while a latched persona was never
// looked at again, its rounds ran on a second serializer beside the
// lifecycle's (overlapping a teardown or a restart), or a round fired during
// shutdown. What the re-check does is tested in tests/conflict-latch.test.ts,
// tests/session-manager.test.ts and tests/restart.test.ts; pinned here: the
// build, its input, the binding, the holder and the shutdown stop.
// ---------------------------------------------------------------------------

describe('main() builds the latch re-check once, through the session manager\'s builder over the one latch, the system clock and the one persona serializer, binds it after the latch\'s holds and CONFLICT notice and before the start pass, and shutdown stops every re-check timer before the client is released', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const BIND_NOTICE: keyof typeof ConflictLatchModule = 'bindConflictNotice'
  const EPISODES_FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const CONTROLLER_FACTORY: keyof typeof ConflictLatchModule = 'createLatchRecheckController'
  const CLEAR: keyof typeof ConflictLatchModule = 'createLatchClear'
  const ROUND: keyof typeof SessionManagerModule = 'runLatchRecheckRound'
  const CLEAR_SEQUENCE: keyof typeof SessionManagerModule = 'runLatchClearSequence'
  const IN_TURN: keyof typeof RestartModule = 'runRestartWorkInTurn'
  const RETRY_IN_TURN: keyof typeof RestartModule = 'runRestartRetryInTurn'
  const HOLD_ACTIVE: keyof typeof RestartModule = 'holdRestartActive'
  const ADD_SET: keyof ConflictLatch = 'addSetObserver'
  const ADD_FORGET: keyof ConflictLatch = 'addForgetObserver'
  const STOP_ALL: keyof LatchRecheck = 'stopAll'
  const STOP: keyof LatchRecheckController = 'stop'
  const ARM: keyof LatchRecheckController = 'arm'
  const CLOCK: keyof LatchRecheckInput = 'clock'
  const SERIALIZE: keyof LatchRecheckInput = 'serialize'
  const APPLIED_CONFIG: keyof LatchRecheckInput = 'appliedConfig'
  const LOG: keyof LatchRecheckInput = 'log'
  const EPISODES: keyof LatchRecheckInput = 'episodes'
  const CAN_RELAUNCH: keyof LatchRecheckInput = 'canRelaunch'
  const IS_AT_CAP: keyof LatchRecheckInput = 'isAtCap'
  const RESET_RESTART_FAILURES: keyof LatchRecheckInput = 'resetRestartFailures'

  /** The one module-scope service holder owns process read admission too. */
  function holder(): string {
    const decls = [...SERVER_CODE.matchAll(/^let\s+(\w+)\s*:\s*LatchRecheck\s*\|\s*undefined\s*$/gm)]
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const imports = tree.statements.filter(ts.isImportDeclaration).flatMap(node => {
      const names = node.importClause?.namedBindings
      return names && ts.isNamedImports(names) && ts.isStringLiteral(node.moduleSpecifier)
        ? names.elements.filter(spec => spec.name.text === 'LatchRecheck').map(spec => ({ source: (node.moduleSpecifier as ts.StringLiteral).text, typeOnly: spec.isTypeOnly || node.importClause!.isTypeOnly })) : []
    })
    expect(imports).toEqual([{ source: './session-manager.ts', typeOnly: true }])
    expect(decls).toHaveLength(1)
    expect(insideMain(decls[0]!.index!)).toBe(false)
    declaredOnce(decls[0]![1]!)
    return decls[0]![1]!
  }

  test('the re-check is built exactly once, by the session manager\'s builder, bound to a const in main()\'s own statement list (not at module scope, behind no branch), after the latch, the notice episodes and both the holds\' and the notice\'s bindings, and before the start pass; server.ts declares neither name and builds no re-check controller, round, clear entry, after-clear sequence, in-turn run or in-turn retry, nor holds a persona active, of its own (the clear is the builder\'s)', () => {
    expect(importSource(SERVER_CODE, RECHECK_BUILDER)).toBe('./session-manager.ts')
    for (const name of [RECHECK_BUILDER, RECHECK_BIND]) {
      expect([name, indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
    }
    // The composition lives in the builder only, so main() and the recovery harness run the same re-check.
    for (const name of [CONTROLLER_FACTORY, CLEAR, ROUND, CLEAR_SEQUENCE, IN_TURN, RETRY_IN_TURN, HOLD_ACTIVE]) {
      expect([name, indicesOf(new RegExp(`\\b${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
    }
    // Named only at its import and the one call.
    expect(indicesOf(new RegExp(`\\b${RECHECK_BUILDER}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    const at = onlyCallOf(RECHECK_BUILDER)
    const recheck = constOf(RECHECK_BUILDER)
    declaredOnce(recheck)
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${recheck}\\s*=\\s*${RECHECK_BUILDER}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)

    for (const earlier of [LATCH_FACTORY, EPISODES_FACTORY, BIND_LATCH_HOLDS, BIND_NOTICE]) {
      expect([earlier, at > onlyCallOf(earlier)]).toEqual([earlier, true])
    }
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)
  })

  test('its input is exactly the one latch, the system clock, the one persona lifecycle serializer\'s run (the restart module\'s too, so a round never overlaps a teardown, a bring-up or a restart for the persona), the applied configuration read at each round, the server log, the one notice episodes instance, the relaunch gate the restart path asks, read at call time, the restart cap over the one failure counter (the cap wins over the re-check) and that counter\'s own reset, for the clear by hand', () => {
    const props = onlyCallProps(RECHECK_BUILDER)
    // `intervalMs` is the test-only override's latch interval (see the override block's wiring audit below).
    expect([...props.keys()].sort()).toEqual([APPLIED_CONFIG, CAN_RELAUNCH, CLOCK, EPISODES, 'intervalMs', IS_AT_CAP, RECHECK_LATCH, LOG, RESET_RESTART_FAILURES, SERIALIZE, 'wakeDelivery'].sort())
    expect(props.get('wakeDelivery')).toBe('key => deliveryQueueWake.wake(key)')
    expect(props.get(RECHECK_LATCH)).toBe(constOf(LATCH_FACTORY))
    expect(props.get(CLOCK)).toBe('SYSTEM_PERSONA_CONNECTION_CLOCK')
    expect(importSource(SERVER_CODE, 'SYSTEM_PERSONA_CONNECTION_CLOCK')).toBe('./persona-connections.ts')
    const serialize = `${constOf('createPersonaSerializer')}.run`
    expect(props.get(SERIALIZE)).toBe(serialize)
    expect(onlyCallProps('initRestart').get('serialize')).toBe(serialize)
    expect(props.get(APPLIED_CONFIG)).toBe(`() => ${loadedConfigName(SERVER_CODE)}`)
    expect(props.get(LOG)).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
    expect(props.get(EPISODES)).toBe(constOf(EPISODES_FACTORY))
    // The one relaunch gate (the restart path's canRestart), through a call-time
    // wrapper: the gate is declared after the re-check is built.
    const gate = constOf('createPersonaRelaunchGate')
    expect(onlyCallProps('initRestart').get('canRestart')).toBe(gate)
    expect(props.get(CAN_RELAUNCH)).toMatch(new RegExp(`^\\(?(\\w+)\\)? => ${gate}\\(\\1\\)$`))
    // The same cap query the retry action's isAtCap is (the restart path's
    // RESTART_FAILURE_CAP over the backoff module's counter).
    expect(props.get(IS_AT_CAP)).toMatch(/^\(?(\w+)\)? => backoffIsAtCap\(\1, RESTART_FAILURE_CAP\)$/)
    expect(importSource(SERVER_CODE, 'backoffIsAtCap')).toBe('./backoff.ts')
    expect(importSource(SERVER_CODE, 'RESTART_FAILURE_CAP')).toBe('./restart.ts')
    // The reset of that same counter (and its cap-notified latch), not a
    // stub or another forget of the same type: a clear by hand that clears
    // a latch resets what the cap query above reads.
    expect(props.get(RESET_RESTART_FAILURES)).toBe('forgetFailures')
    expect(importSource(SERVER_CODE, 'forgetFailures')).toBe('./backoff.ts')
  })

  test('it is bound exactly once, in main()\'s own statement list, to the one latch, after its build with no await between, after the holds\' and the notice\'s bindings (so a set runs the holds, the notice, then the timer\'s arm) and before the start pass; server.ts adds no set or forget observer by hand', () => {
    const at = onlyCallOf(RECHECK_BIND)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(importSource(SERVER_CODE, RECHECK_BIND)).toBe('./conflict-latch.ts')
    expect(onlyCallArgs(RECHECK_BIND)).toEqual([constOf(LATCH_FACTORY), constOf(RECHECK_BUILDER)])
    // Named only at its import and the one call.
    expect(indicesOf(new RegExp(`\\b${RECHECK_BIND}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)

    const built = onlyCallOf(RECHECK_BUILDER)
    expect(at).toBeGreaterThan(built)
    expect(indicesOf(/\bawait\b/g, SERVER_CODE.slice(built, at))).toEqual([])
    expect(at).toBeGreaterThan(onlyCallOf(BIND_LATCH_HOLDS))
    expect(at).toBeGreaterThan(onlyCallOf(BIND_NOTICE))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)

    expect(indicesOf(new RegExp(`\\.\\s*(?:${ADD_SET}|${ADD_FORGET})\\s*\\(`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('the re-check is named only at its build, the holder\'s one assignment, its binding and the one clear-by-hand binding over it (the health tick, the restart module and the retry controller are not handed it); the holder is assigned it once, in main()\'s own statement list after the build, and named only at its declaration, that assignment and shutdown\'s stop', () => {
    const recheck = constOf(RECHECK_BUILDER)
    const named = indicesOf(new RegExp(`\\b${recheck}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(4)
    expect(withinCall(named, onlyCallOf(RECHECK_BIND))).toBe(1)
    // the fourth is the sole argument of the one clear-by-hand
    // binding, not a second build (withinCall skips a first argument, so the
    // argument's start is checked).
    expect(onlyCallArgs(CLEAR_BY_HAND_OF)).toEqual([recheck])
    expect(named).toContain(balancedAfter(SERVER_CODE, onlyCallOf(CLEAR_BY_HAND_OF), '(', ')')[0])
    for (const call of ['initHealthCheck', 'initRestart', 'createUnavailableRetryController']) {
      expect([call, withinCall(named, onlyCallOf(call))]).toEqual([call, 0])
    }

    const name = holder()
    const assigned = assignmentsTo(name)
    expect(assigned.map((a) => a.value)).toEqual([recheck])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
    expect(assigned[0]!.at).toBeGreaterThan(onlyCallOf(RECHECK_BUILDER))
    expect(indicesOf(new RegExp(`(?<![\\w.$])${name}\\b`, 'g'), SERVER_CODE)).toHaveLength(3)
  })

  test('shutdown() stops every re-check timer once with signal-only delivery admission, before its first yield and client close; other reasons fully close reads', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const inShutdown = (offset: number) => offset > start && offset < end
    const name = holder()
    const stops = indicesOf(new RegExp(`(?<![\\w.$])${name}\\s*\\?\\.\\s*${STOP_ALL}\\s*\\(`, 'g'), SERVER_CODE)
    expect(stops).toHaveLength(1)
    const at = stops[0]!
    const args = splitTopLevel(callArguments(SERVER_CODE, at))
    expect(args).toEqual(["{ allowShutdownDelivery: reason === 'received SIGTERM' || reason === 'received SIGINT' }"])
    const mode = expression<(reason: string) => { allowShutdownDelivery: boolean }>(`reason => (${args[0]})`, {})
    for (const reason of ['received SIGTERM', 'received SIGINT', 'runtime-version refusal', 'other shutdown']) expect(mode(reason)).toEqual({ allowShutdownDelivery: reason === 'received SIGTERM' || reason === 'received SIGINT' })
    expect(inShutdown(at)).toBe(true)
    const recheck = constOf(RECHECK_BUILDER)
    expect(indicesOf(new RegExp(`\\b(?:${name}|${recheck})\\s*[?!]?\\.\\s*(?:${STOP_ALL}|${STOP}|${ARM})\\s*\\(`, 'g'), SERVER_CODE)).toEqual([at])

    const raises = indicesOf(/(?<![\w.$])shuttingDown\s*=\s*true\b/g, SERVER_CODE)
    expect(raises).toHaveLength(1)
    expect(at).toBeGreaterThan(raises[0]!)
    const firstAwait = SERVER_CODE.slice(start, end).search(/\bawait\b/)
    expect(firstAwait).toBeGreaterThan(-1)
    expect(at).toBeLessThan(start + firstAwait)
    const clientCloses = indicesOf(/(?<![\w.$])closeClient\s*\(/g, SERVER_CODE).filter(inShutdown)
    expect(clientCloses).toHaveLength(1)
    expect(at).toBeLessThan(clientCloses[0]!)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the one
// slow-recovery tracker
//
// `RestartDeps.slowRecovery`, `HealthCheckDeps.resetSlowRecoveryCount` and
// `ConflictLatchHolds.endSlowRecovery` are optional, and absent the restart
// work, the health check and the latch behave the same. So a production
// wiring that dropped any binding, built a second tracker (one the restart
// work counts on, another the health check resets or the latch ends), built
// it over episodes
// other than the one instance (which a teardown never forgets and shutdown
// never closes, so its count and episode would outlive the persona), or built
// it after the start pass would type-check and pass every behaviour suite
// while no slow-recovery notice was ever posted, a persona healed between
// ticks kept its count, or a latch left P's episode open. What the tracker does is tested in tests/slow-recovery.test.ts and
// tests/restart.test.ts, its healthy reset's call in
// tests/health-check.test.ts, and its latch end in
// tests/conflict-latch.test.ts; pinned here: the bindings.
// ---------------------------------------------------------------------------

describe('main() builds the one slow-recovery tracker over the notice episodes before the start pass, hands it to the restart work as its slow-recovery observer, binds its healthy reset into the health check and its latch end into the latch\'s holds', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof SlowRecoveryModule = 'createSlowRecoveryTracker'
  const EPISODES_FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const EPISODES: keyof SlowRecoveryTrackerDeps = 'episodes'
  const LOG: keyof SlowRecoveryTrackerDeps = 'log'
  const OBSERVER: keyof RestartDeps = 'slowRecovery'
  const LATCH_END: keyof SlowRecoveryTracker = 'endForLatch'
  const HEALTHY_RESET: keyof SlowRecoveryTracker = 'noteHealthy'
  const TICK_RESET: keyof HealthCheckDeps = 'resetSlowRecoveryCount'
  /** Every other entry of the tracker: the restart work's notes and the read-only queries. */
  const OTHER_ENTRIES: ReadonlyArray<keyof SlowRecoveryTracker> = ['noteLive', 'noteDead', 'noteInstallGone', 'noteOther', 'count', 'isOpen']
  const INSTALL: keyof typeof SessionManagerModule = 'setConflictLatch'

  test('the tracker is built exactly once, in main()\'s own statement list (not at module scope, behind no branch), from the slow-recovery module, after the notice episodes and before the restart module and the start pass, with no await between the latch\'s install and its build', () => {
    const at = onlyCallOf(FACTORY)
    const tracker = constOf(FACTORY)
    declaredOnce(tracker)
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${tracker}\\s*=\\s*${FACTORY}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    expect(importSource(SERVER_CODE, FACTORY)).toBe('./slow-recovery.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])

    expect(at).toBeGreaterThan(onlyCallOf(EPISODES_FACTORY))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)
    // The latch's hold names the tracker before its declaration, as a call-time
    // read: nothing may yield between the latch's install and the tracker's
    // build, so no latch is set before the hold's target exists.
    const install = onlyCallOf(INSTALL)
    expect(indicesOf(/\bawait\b/g, SERVER_CODE.slice(Math.min(install, at), Math.max(install, at)))).toEqual([])
  })

  test('its dependencies are exactly the one notice episodes instance, which holds its count and episode, and the server log', () => {
    const props = onlyCallProps(FACTORY)
    expect([...props.keys()].sort()).toEqual([EPISODES, LOG].sort())
    expect(props.get(EPISODES)).toBe(constOf(EPISODES_FACTORY))
    expect(props.get(LOG)).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
  })

  test('the restart module\'s slow-recovery observer is this tracker, by name', () => {
    expect(onlyCallProps('initRestart').get(OBSERVER)).toBe(constOf(FACTORY))
  })

  test('the health check\'s slow-recovery reset hook calls this tracker\'s healthy reset for the persona it is given', () => {
    expect(onlyCallProps('initHealthCheck').get(TICK_RESET)).toMatch(oneKeyArrow(`${constOf(FACTORY)}\\.${HEALTHY_RESET}\\(\\1\\)`))
  })

  test('the latch\'s slow-recovery hold calls this tracker\'s latch end for the persona it is given', () => {
    expect(latchHoldProps().get(HOLD_END_SLOW_RECOVERY)).toMatch(oneKeyArrow(`${constOf(FACTORY)}\\.${LATCH_END}\\(\\1\\)`))
  })

  test('the tracker is named only at its build, in the restart module\'s call, in the health check\'s call and in the latch\'s holds; server.ts calls its healthy reset once, its latch end once and none of its other entries (the restart work tells it each run), and no other file under src/ builds one', () => {
    const tracker = constOf(FACTORY)
    const named = indicesOf(new RegExp(`\\b${tracker}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(4)
    const decl = SERVER_CODE.match(new RegExp(`\\bconst\\s+${tracker}\\b`))!
    expect(named).toContain(decl.index! + decl[0].length - tracker.length)
    const within = (call: string) => {
      const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf(call), '(', ')')
      return named.filter((offset) => offset > open && offset < close).length
    }
    expect([within('initRestart'), within('initHealthCheck'), within(BIND_LATCH_HOLDS)]).toEqual([1, 1, 1])

    const calls = (entry: string) => indicesOf(new RegExp(`\\.\\s*${entry}\\s*\\(`, 'g'), SERVER_CODE)
    expect(indicesOf(new RegExp(`\\b${tracker}\\s*[?!]?\\.\\s*${LATCH_END}\\s*\\(`, 'g'), SERVER_CODE)).toHaveLength(1)
    expect(calls(LATCH_END)).toHaveLength(1)
    expect(indicesOf(new RegExp(`\\b${tracker}\\s*[?!]?\\.\\s*${HEALTHY_RESET}\\s*\\(`, 'g'), SERVER_CODE)).toHaveLength(1)
    expect(calls(HEALTHY_RESET)).toHaveLength(1)
    expect(OTHER_ENTRIES.filter((entry) => indicesOf(new RegExp(`\\b${tracker}\\s*[?!]?\\.\\s*${entry}\\b`, 'g'), SERVER_CODE).length > 0)).toEqual([])

    const builders = srcFiles().filter(([, text]) => new RegExp(`\\b${FACTORY}\\s*\\(`).test(stripComments(text)))
    expect(builders.map(([path]) => path).sort()).toEqual(['src/server.ts', 'src/slow-recovery.ts'])
  })
})

// ---------------------------------------------------------------------------
// Static audit: the stuck-launch
// episode's production bindings
//
// The session manager's install is optional (absent, no own-row read ever
// ends a stuck-launch episode) and so is `ConflictLatchHolds.endStuckLaunch`
// (absent, a latch leaves the episode open), and any episodes object
// type-checks as either's target. So a production wiring that dropped
// either, bound it to episodes other than the one notice episodes instance
// (whose posts the episode counts, and which a teardown forgets and shutdown
// closes), installed it after the start sweep or the start pass, or removed
// it would type-check and pass every behaviour suite while a persona's
// stuck-launch episode never ended. What the end does is tested in
// tests/session-manager.test.ts and tests/server.test.ts (the reads) and
// tests/conflict-latch.test.ts (the latch); pinned here: the bindings.
// ---------------------------------------------------------------------------

describe('main() installs the one notice episodes instance in the session manager for the stuck-launch episode before the start sweep and the start pass, and binds the latch\'s stuck-launch hold to end that episode over the same instance', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const EPISODES_FACTORY: keyof typeof PersonaEpisodesModule = 'createPersonaEpisodes'
  const INSTALL: keyof typeof SessionManagerModule = 'setStuckLaunchEpisodes'
  const START_SWEEP: keyof typeof SessionManagerModule = 'reconcileOrphans'
  const LATCH_END: keyof typeof PendingRowModule = 'endStuckLaunchEpisodeForLatch'

  test('the episodes are installed exactly once (nothing removes them), in main()\'s own statement list, with exactly the one notice episodes instance, after its build and before the start sweep and the start pass; the install is the session manager\'s import', () => {
    const at = onlyCallOf(INSTALL)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(onlyCallArgs(INSTALL)).toEqual([constOf(EPISODES_FACTORY)])
    expect(importSource(SERVER_CODE, INSTALL)).toBe('./session-manager.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${INSTALL}\\b`, 'g'), SERVER_CODE)).toEqual([])

    expect(at).toBeGreaterThan(onlyCallOf(EPISODES_FACTORY))
    for (const later of [onlyCallOf(START_SWEEP), ...latchStartPass()]) expect(at).toBeLessThan(later)
  })

  test('the latch\'s stuck-launch hold ends the persona\'s episode through endStuckLaunchEpisodeForLatch over the one notice episodes instance, for the key it is given, with the server log', () => {
    const hold = latchHoldProps().get(HOLD_END_STUCK_LAUNCH)!
    const shape = hold.match(oneKeyArrow(`${LATCH_END}\\(.*\\)`))
    expect(shape).not.toBeNull()
    const [episodes, key, log, ...extra] = splitTopLevel(onlyCallArguments(hold, LATCH_END))
    expect([episodes, key, extra]).toEqual([constOf(EPISODES_FACTORY), shape![1]!, []])
    expect(log).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
  })

  test('endStuckLaunchEpisodeForLatch is the pending-row module\'s import, declared nowhere in server.ts, and called once, inside the latch\'s holds binding', () => {
    expect(importSource(SERVER_CODE, LATCH_END)).toBe('./pending-row.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${LATCH_END}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(withinCall([onlyCallOf(LATCH_END)], onlyCallOf(BIND_LATCH_HOLDS))).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Static audit: /
// the ErrInvalidFlags hold's production bindings
//
// The session manager's hold install, the held queries of the retry action,
// the restart work and the health tick, and the routing's cannot-launch
// member are all optional: absent, no persona is held (a reuse spawn's
// ErrInvalidFlags still answers `held`, but nothing holds the persona back,
// so the next tick, retry or restart calls agent-director again), and a
// hold's set reaction and version-change reaction take any body. A
// production wiring that dropped one, bound it twice, to a second hold, to
// the condition-end entry (whose exceptions must not apply to a
// hold), registered no version-changed listener (a hold that never ends) or
// two (two retries), installed the hold after the start pass, or seeded it
// from anywhere (a hold that survives a restart) would type-check and pass
// every behaviour suite. What each does is tested in
// tests/ad-version-gate.test.ts, tests/session-manager.test.ts,
// tests/restart.test.ts, tests/unavailable-retry.test.ts,
// tests/health-check.test.ts and tests/inbound-recovery-drop-branch.test.ts;
// pinned here: the bindings. The routing's member is pinned in the routing's
// describe below; the teardown's forget in tests/reload-wiring.test.ts.
// ---------------------------------------------------------------------------

describe('main() builds the one ErrInvalidFlags hold before the start pass, installs it in the session manager, binds its set reaction to the retry controller\'s stop entry and the notice episodes, ends it on the one version-changed listener, binds its held query into the retry action, the restart work and the health tick, and shutdown forgets every hold', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const FACTORY: keyof typeof InvalidFlagsHoldModule = 'createInvalidFlagsHold'
  const BIND_SET: keyof typeof InvalidFlagsHoldModule = 'bindInvalidFlagsHoldSetReaction'
  const REACTION_FACTORY: keyof typeof InvalidFlagsHoldModule = 'createInvalidFlagsHoldSetReaction'
  const VERSION_CHANGE: keyof typeof InvalidFlagsHoldModule = 'endInvalidFlagsHoldsOnVersionChange'
  const LOG: keyof InvalidFlagsHoldDeps = 'log'
  const SET_STOP: keyof InvalidFlagsHoldSetReactionDeps = 'stopRetryTimer'
  const SET_EPISODES: keyof InvalidFlagsHoldSetReactionDeps = 'episodes'
  const SET_LOG: keyof InvalidFlagsHoldSetReactionDeps = 'log'
  const VC_EPISODES: keyof InvalidFlagsHoldVersionChangeDeps = 'episodes'
  const VC_APPLIED: keyof InvalidFlagsHoldVersionChangeDeps = 'isApplied'
  const VC_RETRY: keyof InvalidFlagsHoldVersionChangeDeps = 'retryAtOnce'
  const VC_LOG: keyof InvalidFlagsHoldVersionChangeDeps = 'log'
  const IS_HELD: keyof InvalidFlagsHold = 'isHeld'
  const SET: keyof InvalidFlagsHold = 'set'
  const VERSION_CHANGED: keyof InvalidFlagsHold = 'versionChanged'
  const FORGET_ALL: keyof InvalidFlagsHold = 'forgetAll'
  const ADD_SET_OBSERVER: keyof InvalidFlagsHold = 'addSetObserver'
  const ADD_END_OBSERVER: keyof InvalidFlagsHold = 'addEndObserver'
  const RETRY_HELD: keyof FullModeRetryDeps = 'isHeld'
  const RESTART_HELD: keyof RestartDeps = 'isHeld'
  const TICK_HELD: keyof HealthCheckDeps = 'isHeld'
  const ROUTING_HELD: keyof PersonaRoutingDeps = 'isHeldOnInvalidFlags'
  const STOP: keyof UnavailableRetryController = 'stop'
  const STOP_HELD: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_STOP_HELD'
  const INSTALL: keyof typeof SessionManagerModule = 'setInvalidFlagsHold'
  const RESET: keyof typeof SessionManagerModule = '_resetInvalidFlagsHold'
  const ON_CHANGED: keyof typeof AdVersionGateModule = 'onAdVersionChanged'
  const RETRY_ENTRY: keyof typeof RestartModule = 'runRestartRetry'
  const HOLD_PATH = join(SRC_DIR, 'invalid-flags-hold.ts')

  /** `name` is imported from `module` and declared nowhere in server.ts. */
  function importedOnly(name: string, module: string): void {
    expect(importSource(SERVER_CODE, name)).toBe(module)
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)).toEqual([])
  }

  /** The routing member's module-scope holder (its form and assignment are pinned in the routing's describe). */
  function holderName(): string {
    return onlyCallProps('createPersonaRouting').get(ROUTING_HELD)!.match(new RegExp(`=> (\\w+)\\?\\.${IS_HELD}\\(`))![1]!
  }

  test('the hold is built exactly once, in main()\'s own statement list, its only dependency the server log, and installed in the session manager exactly once (nothing uninstalls it), after its build and its set reaction\'s binding and before the retry controller, initRestart, the start bring-up and initHealthCheck', () => {
    const at = onlyCallOf(FACTORY)
    const hold = constOf(FACTORY)
    declaredOnce(hold)
    const decl = SERVER_CODE.search(new RegExp(`\\bconst\\s+${hold}\\s*=\\s*${FACTORY}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    importedOnly(FACTORY, './invalid-flags-hold.ts')
    const props = onlyCallProps(FACTORY)
    expect([...props.keys()]).toEqual([LOG])
    expect(props.get(LOG)).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)

    const install = onlyCallOf(INSTALL)
    expect(atMainTopLevel(SERVER_CODE, install)).toBe(true)
    importedOnly(INSTALL, './session-manager.ts')
    expect(onlyCallArgs(INSTALL)).toEqual([hold])
    expect(install).toBeGreaterThan(at)
    expect(install).toBeGreaterThan(onlyCallOf(BIND_SET))
    for (const later of latchStartPass()) expect(install).toBeLessThan(later)
    expect(callsOf(RESET)).toEqual([])
  })

  test('its set reaction is bound exactly once, in main()\'s own statement list after the build and before the start pass, to the one hold: it stops the persona\'s timer on the one retry controller through its stop entry with the hold\'s own reason, never through the condition-end entry, and posts through the one notice episodes instance, with the server log; server.ts builds no reaction by hand and adds no hold observer', () => {
    const at = onlyCallOf(BIND_SET)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    importedOnly(BIND_SET, './invalid-flags-hold.ts')
    const args = onlyCallArgs(BIND_SET)
    expect(args).toHaveLength(2)
    expect(args[0]).toBe(constOf(FACTORY))
    expect(at).toBeGreaterThan(onlyCallOf(FACTORY))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)

    const props = objectProperties(args[1]!)
    expect([...props.keys()].sort()).toEqual([SET_STOP, SET_EPISODES, SET_LOG].sort())
    const controller = constOf('createUnavailableRetryController')
    declaredOnce(controller)
    expect(props.get(SET_STOP)).toMatch(oneKeyArrow(`${controller}\\.${STOP}\\(\\1, ${STOP_HELD}\\)`))
    expect(props.get(SET_STOP)).not.toContain('conditionEnded')
    expect(props.get(SET_EPISODES)).toBe(constOf('createPersonaEpisodes'))
    expect(props.get(SET_LOG)).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
    importedOnly(STOP_HELD, './unavailable-retry.ts')
    // The hold's reason is named only by its import and this binding.
    expect(indicesOf(new RegExp(`\\b${STOP_HELD}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)

    expect(callsOf(REACTION_FACTORY)).toEqual([])
    for (const add of [ADD_SET_OBSERVER, ADD_END_OBSERVER]) {
      expect([add, indicesOf(new RegExp(`\\b${constOf(FACTORY)}\\s*[?!]?\\.\\s*${add}\\b`, 'g'), SERVER_CODE)]).toEqual([add, []])
    }
  })

  // The reaction names the retry controller, built after the hold is
  // installed: a set before it exists would throw (and be logged) and leave
  // the timer running. Only a launch can hold, and none starts before main()
  // first yields.
  test('no statement awaits between the hold\'s install and the retry controller\'s build', () => {
    const install = onlyCallOf(INSTALL)
    const built = onlyCallOf('createUnavailableRetryController')
    expect(built).toBeGreaterThan(install)
    expect(indicesOf(/\bawait\b/g, SERVER_CODE.slice(install, built))).toEqual([])
  })

  test('exactly one version-changed listener is registered (onAdVersionChanged), in main()\'s own statement list after the hold is built and before the start bring-up: it ends the one hold\'s holds on the new version through the version-change reaction, ending each episode on the one notice episodes instance, asking the live applied-persona lookup, and retrying each ended persona at once through the restart module\'s retry entry with "blocks a retry"', () => {
    const hold = constOf(FACTORY)
    const at = onlyCallOf(ON_CHANGED)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    importedOnly(ON_CHANGED, './ad-version-gate.ts')
    expect(at).toBeGreaterThan(onlyCallOf(FACTORY))
    expect(at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)

    // One listener, whose whole body is the version-change reaction over the
    // one hold and the listener's new version (its second parameter).
    const listener = onlyCallArgs(ON_CHANGED)
    expect(listener).toHaveLength(1)
    const form = listener[0]!.match(new RegExp(`^\\((\\w+), (\\w+)\\) => \\{ ${VERSION_CHANGE}\\(([\\s\\S]*)\\);? \\}$`))
    expect(form).not.toBeNull()
    expect(withinCall([onlyCallOf(VERSION_CHANGE)], at)).toBe(1)
    importedOnly(VERSION_CHANGE, './invalid-flags-hold.ts')
    const args = onlyCallArgs(VERSION_CHANGE)
    expect(args).toHaveLength(3)
    expect([args[0], args[1]]).toEqual([hold, form![2]])

    const props = objectProperties(args[2]!)
    expect([...props.keys()].sort()).toEqual([VC_EPISODES, VC_APPLIED, VC_RETRY, VC_LOG].sort())
    expect(props.get(VC_EPISODES)).toBe(constOf('createPersonaEpisodes'))
    expect(props.get(VC_APPLIED)).toMatch(/^\(?(\w+)\)? => getAppliedPersona\(\1\) !== undefined$/)
    expect(props.get(VC_LOG)).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
    // Retried at once: the restart module's retry entry (no delay gate) for
    // the key, in the applied persona's working directory, with "blocks a
    // retry" and its cause query (so a skip line names what blocks it), only
    // while the persona is applied.
    const { retryBlocked } = inFlightBindings()
    const retry = props.get(VC_RETRY)!
    expect(retry).toMatch(
      new RegExp(
        `^\\(?(\\w+)\\)? => \\{ const (\\w+) = getAppliedPersona\\(\\1\\);? if \\(\\2 === undefined\\) return undefined;? ` +
          `return ${RETRY_ENTRY}\\(\\1, \\2\\.working_directory, ${retryBlocked}, ${RETRY_BLOCK_CAUSE}\\)`,
      ),
    )
    expect(indicesOf(new RegExp(`\\b${RETRY_ENTRY}\\s*\\(`, 'g'), retry)).toHaveLength(1)
    importedOnly(RETRY_ENTRY, './restart.ts')

    // The reaction is the hold's only end on a version change: nothing else
    // calls it, and server.ts asks no hold's versionChanged itself.
    expect(indicesOf(new RegExp(`\\.\\s*${VERSION_CHANGED}\\s*\\(`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('the held query is bound exactly once into each of the full-mode retry action, the restart work and the health tick, as a call-time read of the one hold\'s isHeld for the key it is given; with the routing\'s member (through its holder) these are server.ts\'s only held members and queries', () => {
    const hold = constOf(FACTORY)
    const query = oneKeyArrow(`${hold}\\.${IS_HELD}\\(\\1\\)`)
    expect(onlyCallProps('createFullModeRetryAction').get(RETRY_HELD)).toMatch(query)
    expect(onlyCallProps('initRestart').get(RESTART_HELD)).toMatch(query)
    expect(onlyCallProps('initHealthCheck').get(TICK_HELD)).toMatch(query)

    // The retry action's member and query sit in the retry run's gate, which
    // the action spreads (see the gate's describe).
    const members = indicesOf(new RegExp(`\\b${IS_HELD}\\s*:`, 'g'), SERVER_CODE)
    expect(members).toHaveLength(4)
    expect(['createFullModeRetryAction', 'initRestart', 'initHealthCheck'].map((call) => withinCall(members, onlyCallOf(call)))).toEqual([0, 1, 1])
    expect(withinRetryRunGate(members)).toBe(1)
    const queries = indicesOf(new RegExp(`\\.\\s*${IS_HELD}\\s*\\(`, 'g'), SERVER_CODE)
    expect(queries).toHaveLength(7)
    expect(withinCall(queries, onlyCallOf('createReplyReminders'))).toBe(1)
    expect(withinCall(queries, onlyCallOf('createDeliveryReporting'))).toBe(1)
    expect(['createFullModeRetryAction', 'initRestart', 'initHealthCheck', 'createPersonaRouting'].map((call) => withinCall(queries, onlyCallOf(call)))).toEqual([0, 1, 1, 1])
    expect(withinRetryRunGate(queries)).toBe(1)
    expect(indicesOf(new RegExp(`\\b${ROUTING_HELD}\\s*:`, 'g'), SERVER_CODE)).toHaveLength(1)
  })

  test('shutdown forgets every hold exactly once, through the routing\'s holder of the one hold; nothing else in server.ts forgets them all', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const holder = holderName()
    const forgets = indicesOf(new RegExp(`\\b${holder}\\s*\\?\\.\\s*${FORGET_ALL}\\s*\\(\\s*\\)`, 'g'), SERVER_CODE)
    expect(forgets).toHaveLength(1)
    expect(forgets[0]! > start && forgets[0]! < end).toBe(true)
    expect(indicesOf(new RegExp(`\\b(?:${holder}|${constOf(FACTORY)})\\s*[?!]?\\.\\s*${FORGET_ALL}\\b`, 'g'), SERVER_CODE)).toEqual(forgets)
  })

  test('nothing loads a hold: server.ts never sets one, the instance is named only at its build, its set reaction\'s binding, its install, the routing holder\'s assignment, the version-change reaction, its three held queries and the teardown\'s forget, and the hold module imports no file-system module (a server restart holds nothing)', () => {
    const hold = constOf(FACTORY)
    expect(indicesOf(new RegExp(`\\b${hold}\\s*[?!]?\\.\\s*${SET}\\s*\\(`, 'g'), SERVER_CODE)).toEqual([])
    expect(indicesOf(new RegExp(`\\b${holderName()}\\s*[?!]?\\.\\s*${SET}\\s*\\(`, 'g'), SERVER_CODE)).toEqual([])

    const named = indicesOf(new RegExp(`\\b${hold}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(12)
    expect(withinCall(named, onlyCallOf('createReplyReminders'))).toBe(1)
    expect(withinCall(named, onlyCallOf('createDeliveryReporting'))).toBe(1)
    const decl = SERVER_CODE.match(new RegExp(`\\bconst\\s+${hold}\\b`))!
    expect(named[0]).toBe(decl.index! + decl[0].length - hold.length)
    const within = (call: string) => {
      const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf(call), '(', ')')
      return named.filter((offset) => offset >= open && offset < close).length
    }
    expect([BIND_SET, INSTALL, VERSION_CHANGE, 'createFullModeRetryAction', 'initRestart', 'initHealthCheck', 'createPersonaLifecycle'].map(within)).toEqual([1, 1, 1, 0, 1, 1, 1])
    // The retry action's held query sits in the retry run's gate, which it spreads.
    expect(withinRetryRunGate(named)).toBe(1)
    expect(onlyCallProps('createPersonaLifecycle').get('forgetInvalidFlagsHold')).toContain(`${hold}.`)
    // The ninth: the routing holder's one assignment, the bare hold.
    const assigned = assignmentsTo(holderName())
    expect(assigned.map((a) => a.value)).toEqual([hold])
    expect(named.filter((offset) => offset >= assigned[0]!.at && offset < assigned[0]!.at + holderName().length + hold.length + 4)).toHaveLength(1)

    const holdCode = stripComments(readFileSync(HOLD_PATH, 'utf-8'))
    expect(indicesOf(/\bfrom\s*['"](?:node:)?fs(?:\/promises)?['"]/g, holdCode)).toEqual([])
    expect(indicesOf(/\brequire\s*\(/g, holdCode)).toEqual([])
    expect(indicesOf(/\bBun\s*\.\s*file\s*\(/g, holdCode)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Static audit: the persona routing's lost-message state
// inputs
//
// Every lost-message input of `PersonaRoutingDeps` is optional and answers
// false when absent, so a production wiring that dropped one, bound it to a
// constant, to a second latch or condition, or to a copy taken at import
// (before main() builds the one instance, so it stays empty for good) would
// type-check and pass every behaviour suite while a message lost for a
// latched, not-answering or starting persona reported `starting-now` and
// fired a restart. The routing is built at module scope and the latch and the
// condition in main(), so each is read through a module-scope holder at call
// time. State 5's outage flags are read by the routing from the outage state
// itself, so they have no binding here. What the routing does with each input
// is tested in tests/inbound-recovery-drop-branch.test.ts,
// tests/dispatch-get-stream.test.ts and tests/lost-message.test.ts; pinned
// here: the bindings.
// ---------------------------------------------------------------------------

describe('server.ts binds the persona routing\'s lost-message state inputs to the one latch, the one tmux-unresponsive condition, the one kill-failure alerts\' episode or the old-life hold\'s kill-failed mark, and the session manager\'s launch-in-flight, approver-running and sequence-or-wait queries, each read at call time', () => {
  /** The session manager's old-life kill-failed query; renaming it fails the typecheck. */
  const KILL_FAILED_HOLD: keyof typeof SessionManagerModule = 'waitsOnKillFailedHold'
  // Tied to src by type: renaming any of these fails the typecheck.
  const IS_LATCHED: keyof ConflictLatch = 'isLatched'
  const HOLDS: keyof TmuxUnresponsiveCondition = 'holds'
  const LAUNCH_RUNNING: keyof PersonaRoutingDeps = 'isLaunchRunning'
  const KILL_FAILED: keyof PersonaRoutingDeps = 'isKillFailed'
  const IS_OPEN: keyof KillFailureAlerts = 'isOpen'
  /** The sequence/wait input: a running live-row sequence (or an old-life wait step) reports `restarting`. */
  const SEQUENCE_WAIT: keyof PersonaRoutingDeps = 'isSequenceOrWaitRunning'
  /** The cannot-launch input (state 3): P is held on ErrInvalidFlags. */
  const HELD_ON_INVALID_FLAGS: keyof PersonaRoutingDeps = 'isHeldOnInvalidFlags'
  const IS_HELD: keyof InvalidFlagsHold = 'isHeld'

  test('the latched query reads the one latch at call time, through a module-scope holder assigned that latch once in main(), before the start bring-up (state 2, held for a human)', () => {
    const latch = constOf(LATCH_FACTORY)
    declaredOnce(latch)
    const { at } = routingHolder(ROUTING_LATCHED, IS_LATCHED, latch, [CHECK_LATCHED])
    // After the latch is built (the one the collision ladder sets), and before
    // every path that can launch, and so latch.
    expect(at).toBeGreaterThan(onlyCallOf(LATCH_FACTORY))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)
  })

  test('the tmux-unresponsive query reads the one condition\'s holds at call time, through a module-scope holder assigned that condition once in main(), before the start bring-up (state 5, not answering)', () => {
    const condition = constOf('createTmuxUnresponsiveCondition')
    declaredOnce(condition)
    const { at } = routingHolder(ROUTING_TMUX_UNRESPONSIVE, HOLDS, condition)
    expect(at).toBeGreaterThan(onlyCallOf('createTmuxUnresponsiveCondition'))
    // The holder's read is server.ts's only holds query: no second condition
    // or copy is asked anywhere.
    const holdsQueries = indicesOf(new RegExp(`\\.\\s*${HOLDS}\\s*\\(`, 'g'), SERVER_CODE)
    expect(holdsQueries).toHaveLength(1)
    const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf('createPersonaRouting'), '(', ')')
    expect(holdsQueries[0]! > open && holdsQueries[0]! < close).toBe(true)
  })

  // ruling ("two separate inputs"): state 6's input is a

  // registry, each asked of the session manager for the key at call
  // time; it is neither named in-flight binding main() builds (see
  // inFlightBindings), which later components widen with work that must report
  // `restarting` instead. "In flight for P" is named in the routing's call
  // only as its read gate's in-flight member (see the read-gate describe
  // below), and "blocks a retry" not at all.

  // state 4: P's kill-failure
  // episode is open, or P waits on an old-life hold whose old key's kill
  // failed. The alerts are built in main() over the notice episodes (pinned
  // in the kill-failure alerts' describe below); the routing reads their
  // episode through a holder assigned that one instance, never a second one
  // or a copy, and the hold's mark through the session manager's query, each
  // for the key it is given, at call time.
  test('the kill-failed query reads the one kill-failure alerts\' isOpen at call time, through a module-scope holder assigned that instance once in main(), after its build and before the start bring-up, or the session manager\'s old-life kill-failed query (state 4, kill failed)', () => {
    const alerts = constOf('createKillFailureAlerts')
    declaredOnce(alerts)
    const { at } = routingHolder(KILL_FAILED, IS_OPEN, alerts, [], [], KILL_FAILED_HOLD)
    expect(at).toBeGreaterThan(onlyCallOf('createKillFailureAlerts'))
    expect(importSource(SERVER_CODE, KILL_FAILED_HOLD)).toBe('./session-manager.ts')
    // Named in server.ts only at its import and this member.
    const named = indicesOf(new RegExp(`\\b${KILL_FAILED_HOLD}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(5)
    expect(withinCall(named, onlyCallOf('createReplyReminders'))).toBe(1)
    expect(withinCall(named, onlyCallOf('createDeliveryReporting'))).toBe(1)
    expect(withinCall(named, onlyCallOf('createPersonaRouting'))).toBe(1)
    expect(withinCall(named, onlyCallOf('createDeliveryEngines'))).toBe(1)
  })

  // the sequence/wait input is the session
  // manager's sequence-or-wait query for the key it is given, read at call
  // time (the registry, the hold set and the wait's bindings are installed in
  // main(), after the routing is built), never the bare sequence query (which
  // misses a wait step for a hold P waits on) nor the state-6

  // state 3, P is held on ErrInvalidFlags. The
  // hold is built in main() (pinned in the hold's describe above); the
  // routing reads it through a holder assigned that one instance, never a
  // second one or a copy. Shutdown's forget-all of every hold reads the same
  // holder, once, and nothing else does.
  test('the held-on-invalid-flags query reads the one ErrInvalidFlags hold\'s isHeld at call time, through a module-scope holder assigned that hold once in main(), after its build and before the start bring-up, and named elsewhere only by shutdown\'s forget-all (state 3, cannot launch)', () => {
    const hold = constOf('createInvalidFlagsHold')
    declaredOnce(hold)
    const { at } = routingHolder(HELD_ON_INVALID_FLAGS, IS_HELD, hold, [], [shutdownBody(SERVER_CODE)])
    expect(at).toBeGreaterThan(onlyCallOf('createInvalidFlagsHold'))
    for (const later of latchStartPass()) expect(at).toBeLessThan(later)
    // The member is named once in server.ts: in the routing's call.
    expect(indicesOf(new RegExp(`\\b${HELD_ON_INVALID_FLAGS}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
    // Every lost-message input is bound (each pinned above or in the read-gate describe below).
    const props = onlyCallProps('createPersonaRouting')
    for (const member of [ROUTING_LATCHED, ROUTING_TMUX_UNRESPONSIVE, LAUNCH_RUNNING, KILL_FAILED, ROUTING_WORK_IN_FLIGHT, ROUTING_ROW_READ, SEQUENCE_WAIT, HELD_ON_INVALID_FLAGS]) expect(props.has(member)).toBe(true)
  })

  // ("state 5 applies only while P's retry timer is
  // armed"): `isRetryArmed` is optional, and absent the routing decides state
  // 5 without the armed-timer gate, so a wiring that dropped it, bound it to a
  // constant, to a copy of the controller taken at import (before main()
  // builds it) or to a second controller would type-check and pass every
  // behaviour suite while a persona whose retry timer stopped reported CSCB
  // retrying. What the routing does with it is tested in
  // tests/inbound-recovery-drop-branch.test.ts and through the recovery
  // harness in tests/unavailable-retry.test.ts; pinned here: the binding.
  test('the retry-timer query (isRetryArmed) reads the one retry controller\'s isArmed at call time, through its one module-scope handle (assigned that controller once, in main()), true only when it answers exactly true (state 5, not answering)', () => {
    const IS_ARMED: keyof UnavailableRetryController = 'isArmed'
    const ROUTING_RETRY_ARMED: keyof PersonaRoutingDeps = 'isRetryArmed'
    const handle = retryHandle()
    expect(onlyCallProps('createPersonaRouting').get(ROUTING_RETRY_ARMED)).toMatch(
      new RegExp(`^\\(?(\\w+)\\)? => ${handle}\\?\\.${IS_ARMED}\\(\\1\\) === true$`),
    )
    // The handle is the one controller, assigned once in main() (no copy, no second controller).
    const assigned = assignmentsTo(handle)
    expect(assigned.map((a) => a.value)).toEqual([constOf('createUnavailableRetryController')])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
    // The routing's call names the handle only in this member.
    const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf('createPersonaRouting'), '(', ')')
    expect(indicesOf(new RegExp(`\\b${handle}\\b`, 'g'), SERVER_CODE.slice(open, close))).toHaveLength(1)
  })

  // A new routing input (one reading the unclassified-error episode, say)
  // fails here until it is pinned like the others. `getChannelDelivery` gives
  // the stored choices and their readability the routing reads at each
  // fungible-mode event.
  test('the routing\'s call binds exactly these members, no more', () => {
    const MEMBERS: Array<keyof PersonaRoutingDeps> = [
      'getPersonaConfig', 'getBotIdentity', 'isRunBotIdentity', 'queue', 'prepare', 'onReceived', 'archive', 'log',
      'isPersonaUp', ROUTING_LATCHED, ROUTING_TMUX_UNRESPONSIVE, LAUNCH_RUNNING, KILL_FAILED, ROUTING_WORK_IN_FLIGHT, ROUTING_ROW_READ,
      'isRetryArmed', 'armRetryTimerIfMissing', SEQUENCE_WAIT, HELD_ON_INVALID_FLAGS, 'getChannelDelivery', 'membership',
      'threadMemory', 'pendingOwnPosts', 'joins', 'threadStampUndecided', 'threadStampEpisodes', 'onHoldStored', ROUTING_OWN_MESSAGE,
      'monotonicNow', 'ackTiming', 'postHolds', 'retainOwnPostOutcomes', ROUTING_REACTIONS,
    ]
    expect([...onlyCallProps('createPersonaRouting').keys()].sort()).toEqual([...MEMBERS].sort())
    // Intake's queued choice reads the one per-persona lookup (pinned with
    // the other consumers in 'Reactions In Force: one start record and one
    // per-persona lookup').
    expect(onlyCallProps('createPersonaRouting').get(ROUTING_REACTIONS)).toBe('reactionsInForceFor')
  })
})

// ---------------------------------------------------------------------------
// Static audit: the persona routing's
// lost-message read gate and its one row read
//
// Both members are optional: absent, nothing counts as in flight and no read
// is made. A wiring that dropped the read, or bound it to a copy taken at
// import (before main() builds the adapter), would type-check and pass every
// behaviour suite while a message lost on a `pending` row reported a later
// state and fired a restart over the row; one that bound the gate to a second
// in-flight predicate would read the row while work the retry timer and the
// health tick count as in flight runs, and miss what later components add to the
// shared one ; and one that built a second adapter, or called
// the client itself, would read the row outside the one adapter's raise and
// clear rules and what later components add there . The
// routing is built at module scope and the adapter in main(), so the read
// goes through a module-scope holder at call time. What the routing does with
// the read is tested in tests/persona-routing.test.ts and through the
// recovery harness's lost-message driver; pinned here: the bindings.
// ---------------------------------------------------------------------------

describe('server.ts binds the persona routing\'s read gate to "in flight for P" and its one row read to the one liveness adapter main() builds, read at call time through a module-scope holder', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const ADAPTER: keyof typeof ServerModule = '_buildIsSessionAliveAdapter'
  const RESTART_ALIVE: keyof RestartDeps = 'isSessionAlive'
  const TICK_ALIVE: keyof HealthCheckDeps = 'isSessionAlive'
  const UNKNOWN: keyof typeof LivenessReadingModule = 'LIVENESS_READING_UNKNOWN'

  /** The offsets of every build of the liveness adapter in server.ts, its declaration aside. */
  function adapterBuilds(): number[] {
    return indicesOf(new RegExp(`(?<![\\w.$]|function\\s+)${ADAPTER}\\s*\\(`, 'g'), SERVER_CODE)
  }

  /** The routing's row-read binding, `(key) => <holder>?.(key) ?? Promise.resolve(<unknown>)`; returns the holder's name. */
  function rowReadHolder(): string {
    const binding = onlyCallProps('createPersonaRouting').get(ROUTING_ROW_READ)
    expect(binding).toBeDefined()
    const form = binding!.match(new RegExp(`^\\(?(\\w+)\\)? => (\\w+)\\?\\.\\(\\1\\) \\?\\? Promise\\.resolve\\(${UNKNOWN}\\)$`))
    expect(form).not.toBeNull()
    return form![2]!
  }

  // the gate reads no row while a launch call or a

  // attempt then; the retry action gets the narrow "blocks a retry", since a

  test('the read gate\'s in-flight member is "in flight for P", bound by its bare name: the very binding the health tick\'s isLaunchInFlight gets, not "blocks a retry", which the full-mode retry action\'s isInFlight gets (see inFlightBindings)', () => {
    const { retryBlocked, workInFlight } = inFlightBindings()
    expect([
      onlyCallProps('createPersonaRouting').get(ROUTING_WORK_IN_FLIGHT),
      onlyCallProps('initHealthCheck').get(TICK_IN_FLIGHT_MEMBER),
      onlyCallProps('createFullModeRetryAction').get(RETRY_IN_FLIGHT_MEMBER),
    ]).toEqual([workInFlight, workInFlight, retryBlocked])
  })

  test('the liveness adapter is built exactly once, in main()\'s own statement list, as one const that the restart module\'s and the health tick\'s isSessionAlive both get', () => {
    const builds = adapterBuilds()
    expect(builds).toHaveLength(1)
    expect(atMainTopLevel(SERVER_CODE, builds[0]!)).toBe(true)
    const adapter = constOf(ADAPTER)
    declaredOnce(adapter)
    expect([onlyCallProps('initRestart').get(RESTART_ALIVE), onlyCallProps('initHealthCheck').get(TICK_ALIVE)]).toEqual([adapter, adapter])
  })

  test('the row read reads that one adapter at call time, through a module-scope holder declared once with no initializer and assigned the adapter exactly once, in main()\'s own statement list, after its build and before the start bring-up; before then the read answers the unknown reading, never pending, and the holder is named nowhere else', () => {
    const holder = rowReadHolder()
    expect(importSource(SERVER_CODE, UNKNOWN)).toBe('./liveness-reading.ts')

    declaredOnce(holder)
    const decls = [...SERVER_CODE.matchAll(new RegExp(`^let\\s+${holder}\\s*:(.+)$`, 'gm'))]
    expect(decls).toHaveLength(1)
    expect(insideMain(decls[0]!.index!)).toBe(false)
    // No initializer: once the type's arrows are set aside, no `=` is left.
    expect(decls[0]![1]!.replace(/=>/g, '')).not.toContain('=')

    const adapter = constOf(ADAPTER)
    const assigned = assignmentsTo(holder)
    expect(assigned.map((a) => a.value)).toEqual([adapter])
    const at = assigned[0]!.at
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(adapterBuilds()[0]!)
    expect(at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)

    // Its declaration, that assignment and the routing's member.
    expect(indicesOf(new RegExp(`\\b${holder}\\b`, 'g'), SERVER_CODE)).toHaveLength(3)
  })

  test('the routing\'s call reaches agent-director only through that holder: it names no client and builds no adapter (no new getClient() site)', () => {
    const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf('createPersonaRouting'), '(', ')')
    const call = SERVER_CODE.slice(open, close)
    expect(indicesOf(/\bgetClient\b/g, call)).toEqual([])
    expect(indicesOf(new RegExp(`\\b${ADAPTER}\\b`, 'g'), call)).toEqual([])
    expect(indicesOf(new RegExp(`\\b${rowReadHolder()}\\b`, 'g'), call)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the session-disconnect handler's and the
// lost-message routing's `tmux-unavailable` retry check: production bindings
//
// While a persona's `tmux-unavailable` outage is raised, the only attempts
// made for it are its retry timer's, and a raised flag with no
// timer (a retry that stopped as not up, on a declined launch or on a failed
// run) must still get one. The session-disconnect handler and the routing's
// `armRetryTimerIfMissing` both decide through `armMissingTmuxUnavailableRetry`
// over one set of production deps. What the handler and the check do with
// their deps is tested in tests/session-disconnect.test.ts, and what the
// routing's arm does through the real controller in
// tests/unavailable-retry.test.ts; both inject their deps, so a production
// wiring that built a second handler, overrode a check member, bound a deps
// member to a constant, a copy or a second latch, predicate or controller,
// or dropped the routing's shutdown guard would pass them. Pinned here: the
// one handler's build and its two callers, the deps' members, and the
// routing's arm binding.
// ---------------------------------------------------------------------------

describe('the session-disconnect handler and the routing\'s retry-timer arm decide through one tmux-unavailable retry check over one set of production deps: the outage flag, the one controller, the one latch, "in flight for P" and the one ENVIRONMENT arm path', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const BUILD: keyof typeof ServerModule = '_buildRestartDisconnectedPersona'
  const CHECK: keyof typeof ServerModule = 'armMissingTmuxUnavailableRetry'
  const ROUTING_ARM: keyof PersonaRoutingDeps = 'armRetryTimerIfMissing'
  const IS_ARMED: keyof UnavailableRetryController = 'isArmed'
  const IS_LATCHED: keyof ConflictLatch = 'isLatched'
  const HANDLER_MEMBERS: Array<Exclude<keyof RestartDisconnectedPersonaDeps, keyof TmuxUnavailableRetryDeps>> = [
    'getPersona', 'scheduleRestart', 'isShuttingDown',
  ]

  /** The restart module's shutdown-flag binding, `() => <flag>`; returns the flag's name. */
  function shutdownFlag(): string {
    const binding = onlyCallProps('initRestart').get('isShuttingDown')
    const flag = binding?.match(/^\(\) => (\w+)$/)?.[1]
    expect(flag).toBeDefined()
    declaredOnce(flag!)
    expect(insideMain(SERVER_CODE.search(new RegExp(`\\blet\\s+${flag}\\b`)))).toBe(false)
    return flag!
  }

  test('the handler is built once, at module scope, as the one const restartDisconnectedPersona, over the production deps spread first (no member after it overrides one), getAppliedPersona, the restart module\'s scheduleRestart and the restart module\'s shutdown flag, each read at call time; its only callers are the session close and the SSE abort', () => {
    const builds = indicesOf(new RegExp(`(?<![\\w.$]|function\\s+)${BUILD}\\s*\\(`, 'g'), SERVER_CODE)
    expect(builds).toHaveLength(1)
    expect(insideMain(builds[0]!)).toBe(false)
    expect(constOf(BUILD)).toBe(DISCONNECT_HANDLER)
    declaredOnce(DISCONNECT_HANDLER)
    expect(importSource(SERVER_CODE, BUILD)).toBeUndefined()
    expect(indicesOf(new RegExp(`\\b${BUILD}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)

    const args = splitTopLevel(callArguments(SERVER_CODE, builds[0]!))
    expect(args).toHaveLength(1)
    const parts = splitTopLevel(args[0]!.slice(...balancedAfter(args[0]!, 0, '{', '}')))
    expect(parts[0]).toBe(`...${retryCheckDeps().name}`)
    const props = objectProperties(`{ ${parts.slice(1).join(', ')} }`)
    expect([...props.keys()].sort()).toEqual([...HANDLER_MEMBERS].sort())
    expect(props.get('getPersona')).toBe('getAppliedPersona')
    expect(importSource(SERVER_CODE, 'getAppliedPersona')).toBeUndefined()
    expect(props.get('scheduleRestart')).toMatch(/^(?:scheduleRestart|\((\w+), (\w+)\) => scheduleRestart\(\1, \2\))$/)
    expect(importSource(SERVER_CODE, 'scheduleRestart')).toBe('./restart.ts')
    expect(props.get('isShuttingDown')).toBe(`() => ${shutdownFlag()}`)

    // Named at its declaration and in the two session-close paths, with their `via`.
    expect(indicesOf(new RegExp(`\\b${DISCONNECT_HANDLER}\\b`, 'g'), SERVER_CODE)).toHaveLength(3)
    const calls = callsOf(DISCONNECT_HANDLER).map((at) => splitTopLevel(callArguments(SERVER_CODE, at)))
    expect(calls.map((callArgs) => callArgs[1]).sort()).toEqual(["' (SSE abort)'", "''"])
    for (const callArgs of calls) expect(callArgs).toHaveLength(2)
  })

  test('the routing\'s armRetryTimerIfMissing does nothing while shutting down (the restart module\'s flag, asked first), else asks the check for the key it is given over the production deps, with the lost-message arm line; the check is called nowhere else but in the handler\'s builder', () => {
    const binding = onlyCallProps('createPersonaRouting').get(ROUTING_ARM)
    expect(binding).toBeDefined()
    const flag = shutdownFlag()
    const shape = blankLiterals(binding!.replace(/buildQueuedMessageRetryLine\([^)]*\)/, '"line"')).replace(/\s+/g, ' ').trim()
    expect(shape).toMatch(new RegExp(`^\\(?(\\w+)\\)? => \\{ if \\(${flag}\\) return;? ${CHECK}\\([^()]*\\);? \\}$`))
    const key = shape.match(/^\(?(\w+)\)?/)![1]!
    const args = splitTopLevel(callArguments(binding!, binding!.indexOf(`${CHECK}(`)))
    expect(args.slice(0, 2)).toEqual([key, retryCheckDeps().name])
    expect(args[2]).toBe(`buildQueuedMessageRetryLine(${key})`)

    // The check: its declaration, the builder's call and the routing's.
    expect(importSource(SERVER_CODE, CHECK)).toBeUndefined()
    const named = indicesOf(new RegExp(`\\b${CHECK}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(3)
    const [bodyStart, bodyEnd] = exportedFunctionBody(BUILD)
    expect(named.filter((offset) => offset > bodyStart && offset < bodyEnd)).toHaveLength(1)
    const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf('createPersonaRouting'), '(', ')')
    expect(named.filter((offset) => offset > open && offset < close)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the configured-persona query
//
// The note rule latches a persona only when the session manager's
// configured-persona query counts its key as configured. The install is
// optional: absent, no key counts and no `provenance_conflict` note latches
// anyone; installed over a copy of the configuration taken once, a persona a
// reload adds is never latched by its note and one it removes still is;
// installed after the start sweep or the start pass, a note read there
// latches no one. Any of these would type-check and pass every behaviour
// suite. What the rule does is tested in tests/session-manager.test.ts and
// tests/conflict-latch.test.ts; pinned here: the install.
// ---------------------------------------------------------------------------

describe('main() installs the configured-persona query over the live applied configuration, beside the latch, before the start sweep and the start pass', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const QUERY_INSTALL: keyof typeof SessionManagerModule = 'setConfiguredPersonaQuery'
  const QUERY_RESET: keyof typeof SessionManagerModule = '_resetConfiguredPersonaQuery'
  const LATCH_INSTALL: keyof typeof SessionManagerModule = 'setConflictLatch'
  const START_SWEEP: keyof typeof SessionManagerModule = 'reconcileOrphans'

  test('the query is installed in the session manager exactly once (nothing uninstalls or resets it), in main()\'s own statement list, through the session manager\'s own install', () => {
    const at = onlyCallOf(QUERY_INSTALL)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(importSource(SERVER_CODE, QUERY_INSTALL)).toBe('./session-manager.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${QUERY_INSTALL}\\b`, 'g'), SERVER_CODE)).toEqual([])
    // The test-only reset is never named in server.ts.
    expect(indicesOf(new RegExp(`\\b${QUERY_RESET}\\b`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('the configured query keeps refused entries and reads the current whole configuration', () => {
    const args = onlyCallArgs(QUERY_INSTALL)
    expect(args).toHaveLength(1)
    const holder = expression<() => { query(key: string): boolean; set(config: unknown): void }>(`() => {
      let personaConfig;
      return { query: (${args[0]}), set(config) { personaConfig = config } };
    }`, {})()
    expect(holder.query('missing')).toBe(false)
    holder.set({ personas: [{ key: 'supported', agentStatus: 'supported' }, { key: 'refused', agentStatus: 'refused' }] })
    expect(['supported', 'refused', 'missing'].map(holder.query)).toEqual([true, true, false])
    holder.set({ personas: [] })
    expect(holder.query('refused')).toBe(false)
  })

  test('configured membership stays inclusive while the separate service query composes supported and configured lookups', () => {
    const args = onlyCallArgs(QUERY_INSTALL)
    expect(args).toHaveLength(1)
    // The parameter's name is free; its type annotation is optional.
    expect(args[0]).toBe('key => personaConfig?.personas.some(persona => persona.key === key) ?? false')
    expect(onlyCallArgs('setPersonaEligibilityQuery')).toEqual(['personaServiceEligibility(key => getAppliedPersona(key) !== undefined, key => personaConfig?.personas.some(persona => persona.key === key) ?? false)'])
    for (const name of ['setPersonaEligibilityQuery', 'personaServiceEligibility']) {
      expect(importSource(SERVER_CODE, name)).toBe('./session-manager.ts')
    }
    // getAppliedPersona reads the holder at call time (pinned in tests/reload-wiring.test.ts).
    declaredOnce('getAppliedPersona')
    expect(importSource(SERVER_CODE, 'getAppliedPersona')).toBeUndefined()
  })

  test('the query\'s and the latch\'s installs both come before the start sweep (reconcileOrphans) and the start pass, with no await between them', () => {
    const query = onlyCallOf(QUERY_INSTALL)
    const latch = onlyCallOf(LATCH_INSTALL)
    const sweep = onlyCallOf(START_SWEEP)
    expect(insideMain(sweep)).toBe(true)
    for (const install of [query, latch]) {
      for (const later of [sweep, ...latchStartPass()]) expect(install).toBeLessThan(later)
    }
    // Installed together: nothing else runs between the two installs.
    expect(indicesOf(/\bawait\b/g, SERVER_CODE.slice(Math.min(query, latch), Math.max(query, latch)))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Static audit: the retired-key store for the
// session manager's own-row reads
//
// The session manager's install is optional: with no store installed no read
// clears an entry, so an entry whose new life reads live stays retired. A
// store of its own (a second in-memory view beside the one the reload
// controller records through), an install after the start sweep or a launch
// path, or an install behind a branch would type-check and pass every
// behaviour suite. What the clear does is tested in tests/retired-keys.test.ts
// and through the shared reads in tests/session-manager.test.ts and
// tests/server.test.ts; pinned here: the install.
// ---------------------------------------------------------------------------

describe('main() installs the one retired-key store for the session manager once, behind no branch, before the start sweep and every launch path', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const INSTALL: keyof typeof SessionManagerModule = 'setRetiredKeyStore'
  const SINK: keyof typeof SessionManagerModule = 'setHandoffOutcomeSink'
  const RESET: keyof typeof SessionManagerModule = '_resetRetiredKeyStore'
  const START_READ: keyof typeof RetiredKeysModule = 'readRetiredKeysAtStart'
  const STORE_DEP: keyof ReloadControllerDeps = 'retiredKeys'
  const START_SWEEP: keyof typeof SessionManagerModule = 'reconcileOrphans'
  const LIVENESS_ADAPTER: keyof typeof ServerModule = '_buildIsSessionAliveAdapter'

  /** The `const <store> = <outcome>.store` binding of the one start read: its name and offset. */
  function storeBinding(): { store: string; at: number } {
    const outcome = constOf(START_READ)
    const bindings = [...SERVER_CODE.matchAll(new RegExp(`\\bconst\\s+(\\w+)(?:\\s*:\\s*\\w+)?\\s*=\\s*${outcome}\\s*\\.\\s*store\\b`, 'g'))]
    expect(bindings).toHaveLength(1)
    return { store: bindings[0]![1]!, at: bindings[0]!.index! }
  }

  test('the store is installed exactly once, in main()\'s own statement list (behind no branch), through the session manager\'s own install; no other src file installs one and the test-only reset is never named', () => {
    const at = onlyCallOf(INSTALL)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(importSource(SERVER_CODE, INSTALL)).toBe('./session-manager.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${INSTALL}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(indicesOf(new RegExp(`\\b${RESET}\\b`, 'g'), SERVER_CODE)).toEqual([])
    // only the server writes the record, so the CLI and every
    // other module install no store; the session manager only declares it.
    const installers = srcFiles()
      .filter(([path]) => path !== 'src/server.ts' && path !== 'src/session-manager.ts')
      .filter(([, source]) => indicesOf(new RegExp(`\\b${INSTALL}\\s*\\(`, 'g'), stripComments(source)).length > 0)
      .map(([path]) => path)
    expect(installers).toEqual([])
  })

  test('its one argument is the one store main() loaded, by the binding the start read\'s store was bound to: the very binding the reload controller records through, never a second store', () => {
    const { store } = storeBinding()
    declaredOnce(store)
    expect(onlyCallArgs(INSTALL)).toEqual([store])
    expect(onlyCallProps('createReloadController').get(STORE_DEP)).toBe(store)
  })

  test('it is installed after the store is bound and before the start sweep, every launch path (the retry controller, the restart module, the start bring-up, the health check), the liveness adapter, the connection manager and Bun.serve', () => {
    const install = onlyCallOf(INSTALL)
    expect(install).toBeGreaterThan(storeBinding().at)
    const sinkInstall = onlyCallOf(SINK)
    expect(importSource(SERVER_CODE, SINK)).toBe('./session-manager.ts')
    expect(atMainTopLevel(SERVER_CODE, sinkInstall)).toBe(true)
    expect(onlyCallArgs(SINK)).toEqual([constOf('createHandoffOutcomeSink')])
    expect(sinkInstall).toBeGreaterThan(onlyCallOf('createHandoffOutcomeSink'))
    const sweep = onlyCallOf(START_SWEEP)
    expect(insideMain(sweep)).toBe(true)
    const adapterBuilds = indicesOf(new RegExp(`(?<![\\w.$]|function\\s+)${LIVENESS_ADAPTER}\\s*\\(`, 'g'), SERVER_CODE)
    expect(adapterBuilds).toHaveLength(1)
    const later = [
      sweep,
      ...latchStartPass(),
      ...adapterBuilds,
      onlyCallOf('createPersonaConnectionManager'),
      onlyCallOf('Bun\\.serve'),
    ]
    for (const at of later) {
      expect(install).toBeLessThan(at)
      expect(sinkInstall).toBeLessThan(at)
    }
  })
})

// ---------------------------------------------------------------------------
// Static audit: the one old-life hold set
//
// Holds live in server memory: the reload controller's apply step 1 begins
// them, and the session manager's reads end them, its start sweep begins its
// own and its teardown kill marks them. The controller's set and the session
// manager's install are both optional: a second set (each side its own), a
// missing binding, or an install after the start sweep (whose holds would
// begin in no set) would type-check and pass every behaviour suite, as the
// harnesses compose one set themselves. What the holds do is tested in
// tests/old-life-wait.test.ts, tests/reload-apply.test.ts and
// tests/session-manager.test.ts; pinned here: the one set, its install and
// the controller's binding.
// ---------------------------------------------------------------------------

describe('main() builds one old-life hold set, installs it for the session manager before the start sweep and gives the same set to the reload controller', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const BUILD: keyof typeof RetiredKeysModule = 'createOldLifeHoldSet'
  const INSTALL: keyof typeof SessionManagerModule = 'setOldLifeHolds'
  const RESET: keyof typeof SessionManagerModule = '_resetOldLifeHolds'
  const HOLDS_DEP: keyof ReloadControllerDeps = 'oldLifeHolds'
  const START_SWEEP: keyof typeof SessionManagerModule = 'reconcileOrphans'
  const STORE_INSTALL: keyof typeof SessionManagerModule = 'setRetiredKeyStore'

  test('the set is built exactly once, imported from the record module, bound to a const in main()\'s own statement list (behind no branch), with only a log to console.error; no other src file builds one', () => {
    expect(importSource(SERVER_CODE, BUILD)).toBe('./retired-keys.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${BUILD}\\b`, 'g'), SERVER_CODE)).toEqual([])
    const at = onlyCallOf(BUILD)
    const holds = constOf(BUILD)
    declaredOnce(holds)
    const decl = SERVER_CODE.slice(0, at).search(new RegExp(`\\bconst\\s+${holds}\\b[^=]*=\\s*$`))
    expect(decl).toBeGreaterThanOrEqual(0)
    expect(atMainTopLevel(SERVER_CODE, decl)).toBe(true)
    const args = onlyCallArgs(BUILD)
    expect(args).toHaveLength(1)
    const props = objectProperties(args[0]!)
    expect([...props.keys()]).toEqual(['log'])
    expect(props.get('log')).toMatch(/^\(\s*(\w+)\s*\)\s*=>\s*console\.error\(\s*\1\s*\)$/)
    // One set per server: no other src file (the session manager and the CLI included) builds one.
    const builders = srcFiles()
      .filter(([path]) => path !== 'src/server.ts' && path !== 'src/retired-keys.ts')
      .filter(([, source]) => indicesOf(new RegExp(`\\b${BUILD}\\s*\\(`, 'g'), stripComments(source)).length > 0)
      .map(([path]) => path)
    expect(builders).toEqual([])
  })

  test('the set is installed exactly once, in main()\'s own statement list (behind no branch), through the session manager\'s own install, by its binding; no other src file installs one and the test-only reset is never named', () => {
    const at = onlyCallOf(INSTALL)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(importSource(SERVER_CODE, INSTALL)).toBe('./session-manager.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${INSTALL}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(indicesOf(new RegExp(`\\b${RESET}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(onlyCallArgs(INSTALL)).toEqual([constOf(BUILD)])
    const installers = srcFiles()
      .filter(([path]) => path !== 'src/server.ts' && path !== 'src/session-manager.ts')
      .filter(([, source]) => indicesOf(new RegExp(`\\b${INSTALL}\\s*\\(`, 'g'), stripComments(source)).length > 0)
      .map(([path]) => path)
    expect(installers).toEqual([])
  })

  test('the reload controller gets the same set, by its binding, as its oldLifeHolds', () => {
    expect(onlyCallProps('createReloadController').get(HOLDS_DEP)).toBe(constOf(BUILD))
  })

  test('the set is built before the reload controller and its install, and installed beside the retired-key store, before the start sweep (reconcileOrphans), every launch path, the liveness adapter, the connection manager and Bun.serve', () => {
    const build = onlyCallOf(BUILD)
    const install = onlyCallOf(INSTALL)
    expect(build).toBeLessThan(startResolution(SERVER_CODE).createAt)
    expect(build).toBeLessThan(install)
    const sweep = onlyCallOf(START_SWEEP)
    expect(insideMain(sweep)).toBe(true)
    const adapterBuilds = indicesOf(/(?<![\w.$]|function\s+)_buildIsSessionAliveAdapter\s*\(/g, SERVER_CODE)
    expect(adapterBuilds).toHaveLength(1)
    const later = [sweep, ...latchStartPass(), ...adapterBuilds, onlyCallOf('createPersonaConnectionManager'), onlyCallOf('Bun\\.serve')]
    for (const at of later) expect(install).toBeLessThan(at)
    // Beside the store's install: nothing awaited between the two.
    const store = onlyCallOf(STORE_INSTALL)
    expect(indicesOf(/\bawait\b/g, SERVER_CODE.slice(Math.min(store, install), Math.max(store, install)))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Static audit: what a hold refuses
//
// The held-directory query, the restart path's old-life hook and the
// end-retry observer are all optional where main() binds them (absent: no
// session is held, no restart is held back, a hold's end retries no one), so
// a production wiring that dropped one, bound a stub or captured the hold
// set at build time would type-check and pass every behaviour suite while a
// session from a held directory was served, a restart launched into an old
// life's directory, or a waiting persona waited for its timer. What each
// does is tested in tests/registry.test.ts, tests/restart.test.ts,
// tests/session-manager.test.ts and, end to end, tests/reload-apply.test.ts
// and tests/old-life-wait.test.ts; pinned here: the bindings.
// ---------------------------------------------------------------------------

/** Production's factory call, excluding the exported factory declaration. */
function initializedBinding(): Map<string, string> {
  const at = SERVER_CODE.search(/\bconst\s+handleInitialized\s*=\s*_buildHandleInitialized\s*\(/)
  expect(at).toBeGreaterThan(-1)
  return objectProperties(callArguments(SERVER_CODE, SERVER_CODE.indexOf('_buildHandleInitialized', at)))
}

function admissionAdapterArgs(): string[] {
  const adapter = initializedBinding().get('decideSessionAdmission')!
  expect(adapter).toMatch(/^\(identity, personas\) => decideSessionAdmission\(/)
  const args = splitTopLevel(callArguments(adapter, adapter.indexOf('=>') + 2))
  expect(adapter).toBe(`(identity, personas) => decideSessionAdmission(${args.join(', ')})`)
  return args
}

/** The actual returned handler, rather than the factory's dependency/type declarations. */
function initializedHandlerCode(): string {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const factory = tree.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === '_buildHandleInitialized')
  expect(factory?.body).toBeDefined()
  const result = factory!.body!.statements.find(ts.isReturnStatement)?.expression
  expect(result && ts.isArrowFunction(result) && ts.isBlock(result.body)).toBe(true)
  return (result as ts.ArrowFunction).body.getText(tree)
}

describe('main() binds what a hold refuses: the held-directory query into the MCP admission, the old-life hook into the restart work, and the end-retry observer over the retry controller\'s run-now entry on the one hold set', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const HELD_QUERY: keyof typeof SessionManagerModule = 'oldLifeHeldDirectory'
  const ADMISSION_HELD: keyof SessionAdmissionOptions = 'heldDirectory'
  const HOLD_STEP: keyof typeof SessionManagerModule = 'oldLifeHoldStep'
  const RESTART_HOOK: keyof RestartDeps = 'isHeldForOldLife'
  const END_RETRY: keyof typeof SessionManagerModule = 'createOldLifeHoldEndRetry'
  const RUN_NOW_DEP: keyof OldLifeHoldEndRetryDeps = 'runNow'
  const APPLIED_DEP: keyof OldLifeHoldEndRetryDeps = 'isApplied'
  const RUN_NOW: keyof UnavailableRetryController = 'runNow'
  const ON_END: keyof OldLifeHoldSet = 'onEnd'
  const HOLD_CAUSE: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD'
  const HOLD_ENDED: keyof typeof UnavailableRetryModule = 'UNAVAILABLE_RETRY_RUN_NOW_HOLD_ENDED'
  const HOLDS_INSTALL: keyof typeof SessionManagerModule = 'setOldLifeHolds'
  const START_SWEEP: keyof typeof SessionManagerModule = 'reconcileOrphans'

  /** `name` is imported from `module` and declared nowhere in server.ts. */
  function importedOnly(name: string, module: string): void {
    expect([name, importSource(SERVER_CODE, name)]).toEqual([name, module])
    expect([name, indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
  }

  test('handleInitialized gives decideSessionAdmission the session manager\'s held-directory query, by its bare name (the hold set read at call time), beside isPersonaUp; the options are exactly these four, and server.ts names the query nowhere else', () => {
    const args = admissionAdapterArgs()
    expect(args.slice(0, 2)).toEqual(['identity', 'personas'])
    expect(args).toHaveLength(3)
    const props = objectProperties(args[2]!)
    expect([...props.keys()].sort()).toEqual(['describeNotUp', ADMISSION_HELD, 'isPersonaUp', 'log'].sort())
    expect(props.get(ADMISSION_HELD)).toBe(HELD_QUERY)
    expect(props.get('isPersonaUp')).toBe('isPersonaUp')
    importedOnly(HELD_QUERY, './session-manager.ts')
    // Named only at its import and this member: never called with a captured set, never wrapped.
    const named = indicesOf(new RegExp(`\\b${HELD_QUERY}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(4)
    expect(withinCall(named, onlyCallOf('createReplyReminders'))).toBe(1)
    expect(withinCall(named, onlyCallOf('createDeliveryReporting'))).toBe(1)
    const admission = indicesOf(/(?<![\w.$])decideSessionAdmission\s*\(/g, SERVER_CODE)
    expect(admission).toHaveLength(1)
    expect(withinCall(named, admission[0]!)).toBe(1)
    // The factory delegates once, without bypassing the admission adapter.
    const handler = initializedHandlerCode()
    expect(indicesOf(/\bdeps\.decideSessionAdmission\s*\(/g, handler)).toHaveLength(1)
    expect(handler).toContain('deps.decideSessionAdmission(identity, deps.getPersonas())')
    expect(handler).not.toMatch(/\b(?:oldLifeHeldDirectory|matchPersonaByRootsPath|getClient|agentDirector)\s*\(/)
  })

  test('the restart work\'s old-life hook runs the session manager\'s hold step over the live applied persona for the key it is given, with a site of its own, and answers false for a key that is not applied; the step is named nowhere else', () => {
    const hook = onlyCallProps('initRestart').get(RESTART_HOOK)
    expect(hook).toBeDefined()
    const shape = new RegExp(
      `^\\(?(\\w+)\\)? => \\{ const (\\w+) = getAppliedPersona\\(\\1\\);? return \\2 !== undefined && ${HOLD_STEP}\\(\\2, '[^']+'\\);? \\}$`,
    )
    expect(hook).toMatch(shape)
    importedOnly(HOLD_STEP, './session-manager.ts')
    const named = indicesOf(new RegExp(`\\b${HOLD_STEP}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(2)
    expect(withinCall(named, onlyCallOf('initRestart'))).toBe(1)
  })

  test('the end-retry observer is built once, as the one argument of its registration on the one hold set\'s onEnd, a statement of main()\'s own list, after the set\'s install (so after the session manager\'s own end observer) and before the start sweep and the start bring-up', () => {
    importedOnly(END_RETRY, './session-manager.ts')
    const at = onlyCallOf(END_RETRY)
    const holds = constOf('createOldLifeHoldSet')
    const registrations = indicesOf(new RegExp(`(?<![\\w.$])${holds}\\s*\\.\\s*${ON_END}\\s*\\(`, 'g'), SERVER_CODE)
    expect(registrations).toHaveLength(1)
    // The observer is the registration's one argument, and nothing else in server.ts registers an end observer.
    expect(indicesOf(new RegExp(`\\.\\s*${ON_END}\\s*\\(`, 'g'), SERVER_CODE)).toHaveLength(1)
    expect(withinCall([at], registrations[0]!)).toBe(1)
    expect(splitTopLevel(callArguments(SERVER_CODE, registrations[0]!))).toHaveLength(1)
    expect(atMainTopLevel(SERVER_CODE, registrations[0]!)).toBe(true)
    expect(registrations[0]!).toBeGreaterThan(onlyCallOf(HOLDS_INSTALL))
    for (const later of [onlyCallOf(START_SWEEP), startResolution(SERVER_CODE).bringUpAt]) expect(registrations[0]!).toBeLessThan(later)
  })

  test('its members are exactly the one retry controller\'s run-now entry for the key, with the held-for-an-old-life cause and the hold-ended label, and the live applied-persona lookup', () => {
    const props = onlyCallProps(END_RETRY)
    expect([...props.keys()].sort()).toEqual([RUN_NOW_DEP, APPLIED_DEP].sort())
    const controller = constOf('createUnavailableRetryController')
    expect(props.get(RUN_NOW_DEP)).toMatch(
      new RegExp(`^\\(?(\\w+)\\)? => ${controller}\\.${RUN_NOW}\\(\\1, \\{ kind: ${HOLD_CAUSE} \\}, ${HOLD_ENDED}\\)$`),
    )
    expect(props.get(APPLIED_DEP)).toMatch(/^\(?(\w+)\)? => getAppliedPersona\(\1\) !== undefined$/)
    importedOnly(HOLD_CAUSE, './unavailable-retry.ts')
    importedOnly(HOLD_ENDED, './unavailable-retry.ts')
    // Built after the controller whose entry it calls.
    expect(onlyCallOf(END_RETRY)).toBeGreaterThan(onlyCallOf('createUnavailableRetryController'))
  })

  test('no binding above reaches agent-director itself: none names getClient() or builds a client (no new getClient() site)', () => {
    const bindings = [
      objectProperties(onlyCallArgs('decideSessionAdmission')[2]!).get(ADMISSION_HELD)!,
      onlyCallProps('initRestart').get(RESTART_HOOK)!,
      onlyCallArguments(SERVER_CODE, END_RETRY),
    ]
    for (const binding of bindings) expect(binding).not.toMatch(/\bgetClient\b|\bnew\s+Client\b|\binitClient\b/)
  })
})

// ---------------------------------------------------------------------------
// Static audit: a stale `working` row must not strand a persona
//
// The health check's dependencies are optional (a test deps object
// without them keeps the old behaviour), and so is nothing else that ends a
// not-connected episode, so only these audits make sure production binds
// them: the launch-in-flight skip, the delay-0 not-connected notice read from
// the same restart delay the restart module uses, the pending working-row
// evidence, the end of the episode on a healthy tick and when the persona's
// MCP session registers, and the reconnect adapter's persona lookup (without
// it a fresh session's transcript is never found). What each does is tested in tests/health-check.test.ts and
// tests/session-manager.test.ts.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Static audit: a persona that is not up is refused service
//
// The admission decision, the drop and the up predicate are driven through
// their real imports in tests/registry.test.ts; what only server.ts holds is
// which call gets the predicate, the drop listener, and what handleInitialized
// does with a refused session.
// ---------------------------------------------------------------------------

describe('server.ts refuses service to a persona that is not up', () => {
  /** Parse declarations with object-shaped return types without confusing type braces with the body. */
  function sessionFunction(name: string): ts.FunctionDeclaration {
    const tree = ts.createSourceFile('session.ts', serverFunction(name), ts.ScriptTarget.Latest, true)
    const declaration = tree.statements[0]!
    expect(ts.isFunctionDeclaration(declaration)).toBe(true)
    return declaration as ts.FunctionDeclaration
  }

  /** [start, end) of the body of `async function <name>(…)`. */
  function asyncFunctionBody(name: string): [number, number] {
    const decl = SERVER_CODE.search(new RegExp(`\\basync\\s+function\\s+${name}\\s*\\(`))
    expect(decl).toBeGreaterThan(-1)
    const [, paramsEnd] = balancedAfter(SERVER_CODE, decl, '(', ')')
    return balancedAfter(SERVER_CODE, paramsEnd + 1, '{', '}')
  }

  // `isApplied` is optional in PersonaUpQuery (a query without it
  // counts every key as applied), so this audit is what makes sure production
  // binds it: a removed persona must stop being up for MCP admission, the
  // permission poller and /interject from a confirmed apply's step 1 on.
  test('isPersonaUp is built once, at module scope, from createPersonaUpPredicate over the connection view and the controller\'s isUp and isApplied (both false before main() builds it); server.ts has no up check of its own', () => {
    expect(constOf('createPersonaUpPredicate')).toBe('isPersonaUp')
    expect(insideMain(onlyCallOf('createPersonaUpPredicate'))).toBe(false)
    const args = onlyCallArgs('createPersonaUpPredicate')
    expect(args).toHaveLength(2)
    expect(args[0]).toBe('connectionView')
    const outcomes = objectProperties(args[1]!)
    expect([...outcomes.keys()]).toEqual(['isUp', 'isApplied', 'isEligible'])
    expect(outcomes.get('isEligible')).toBe('(key) => !!getAppliedPersona(key)')
    expect(outcomes.get('isUp')).toMatch(/^\((\w+)\) => bringUps\?\.isUp\(\1\) \?\? false$/)
    expect(outcomes.get('isApplied')).toMatch(/^\((\w+)\) => bringUps\?\.isApplied\(\1\) \?\? false$/)
    // Never called directly, and no serving check copied in.
    expect(callsOf('isPersonaUp')).toHaveLength(6)
    expect(withinCall(callsOf('isPersonaUp'), onlyCallOf('createOwnPostLookups'))).toBe(1)
    expect(objectProperties(spreadConstObject('sessionToolDeps')).get('isPersonaUp')).toBe('key => !shuttingDown && isPersonaUp(key)')
    expect(withinCall(callsOf('isPersonaUp'), onlyCallOf('createDeliveryReporting'))).toBe(1)
    expect(withinCall(callsOf('isPersonaUp'), onlyCallOf('createDeliveryEngines'))).toBe(1)
    expect(withinCall(callsOf('isPersonaUp'), onlyCallOf('createReplyReminders'))).toBe(1)
    expect(indicesOf(/\bisPersonaClientServing\b/g, SERVER_CODE)).toEqual([])
  })

  test('the permission poller and MCP admission decision get isPersonaUp; interject uses durable acceptance regardless of up state', () => {
    expect(onlyCallProps('startPermissionPoller').get('isPersonaUp')).toBe('isPersonaUp')
    const interject = onlyCallArgs('handleInterject')
    expect(interject).toHaveLength(3)
    const intake = objectProperties(interject[2]!)
    expect([...intake.keys()].sort()).toEqual(['accept', 'getPersonaConfig'])
    expect(intake.get('accept')).toMatch(/^\((\w+), (\w+)\) => deliveryPreparation!\.accept\(\1, \2\)$/)
    expect(onlyCallProps('decideSessionAdmission').get('isPersonaUp')).toBe('isPersonaUp')
  })

  // `isPersonaUp` is optional in PersonaRoutingDeps (without it every
  // persona counts as up), so only this audit makes sure production binds it:
  // a message that reaches a persona which is no longer up (it stopped being
  // up mid-dispatch, or the old half of a destructive modify) must get the
  // not-up notice and no restart.
  test('the persona routing gets the one isPersonaUp predicate, built before it, so a lost message for a persona that is not up restarts nothing', () => {
    expect(onlyCallProps('createPersonaRouting').get('isPersonaUp')).toBe('isPersonaUp')
    // Read when the routing is built: the predicate must already exist.
    expect(onlyCallOf('createPersonaRouting')).toBeGreaterThan(onlyCallOf('createPersonaUpPredicate'))
  })

  test('handleInitialized decides admission over the selected header or roots identity and the loaded personas, with the controller\'s not-up description, and no longer matches personas itself', () => {
    const code = initializedHandlerCode()
    const binding = initializedBinding()
    expect(constOf('_buildHandleInitialized')).toBe('handleInitialized')
    const callbackAt = SERVER_CODE.search(/server\.oninitialized\s*=\s*\(\)\s*=>\s*\{/)
    expect(callbackAt).toBeGreaterThan(-1)
    const callback = SERVER_CODE.slice(...balancedAfter(SERVER_CODE, callbackAt, '{', '}'))
    expect(callback).toContain('handleInitialized(pendingId, server, personaHeader, startingLives).catch(')
    expect(indicesOf(/\bhandleInitialized\s*\(/g, SERVER_CODE)).toHaveLength(1)
    expect(code).toContain('deps.decideSessionAdmission(identity, deps.getPersonas())')
    expect(code).toContain("identity = { kind: 'roots', rootsPath: resolve(expandTilde(fileURLToPath(roots[0]!.uri))) }")
    expect(binding.get('getPersonas')).toBe(`() => ${loadedConfigName(SERVER_CODE)}?.personas ?? []`)
    expect(binding.get('getIncarnation')).toBe('key => channelDeliveryStore?.authority.incarnation(key)')
    expect(binding.get('isRetiring')).toBe('key => channelDeliveryStore?.isRetiring(key)')
    expect(binding.get('isShuttingDown')).toBe('() => shuttingDown')
    expect(binding.get('waitForSseStream')).toBe('waitForSseStream')
    expect(binding.get('listRoots')).toBe('server => server.listRoots()')
    expect(callsOf('matchPersonaByRootsPath')).toEqual([])

    const args = admissionAdapterArgs()
    expect(args).toHaveLength(3)
    expect(args[0]).toBe('identity')
    expect(args[1]).toBe('personas')
    const props = objectProperties(args[2]!)
    expect([...props.keys()].sort()).toEqual(['describeNotUp', 'heldDirectory', 'isPersonaUp', 'log'])
    expect(props.get('isPersonaUp')).toBe('isPersonaUp')
    expect(props.get('heldDirectory')).toBe('oldLifeHeldDirectory')
    expect(props.get('describeNotUp')).toBe('describePersonaNotUpByKey')
    expect(props.get('isPersonaUp')).toBe('isPersonaUp')
    expect(props.get('log')).toMatch(/^\((\w+)\) => console\.error\(\1\)$/)
    const describe = SERVER_CODE.search(/\bfunction\s+describePersonaNotUpByKey\s*\(/)
    expect(describe).toBeGreaterThan(-1)
    const [, paramsEnd] = balancedAfter(SERVER_CODE, describe, '(', ')')
    const body = SERVER_CODE.slice(...balancedAfter(SERVER_CODE, paramsEnd + 1, '{', '}')).trim()
    expect(body).toMatch(/^return describePersonaNotUp\(bringUps\?\.state\((\w+)\)\)$/)
    for (const name of ['getPendingSession', 'getSessionByPersona', 'registerSession', 'registerMcpSessionId',
      'completePendingSessionMapping', 'refusePendingSessionMapping', 'cancelRestartTimer'] as const) {
      expect(binding.get(name)).toBe(name)
      expect(importSource(SERVER_CODE, name)).toBe(name === 'cancelRestartTimer' ? './restart.ts' : './registry.ts')
    }
    expect(binding.get('requestResumeConnectionRead')).toBe('requestResumeConnectionRead')
    expect(importSource(SERVER_CODE, 'requestResumeConnectionRead')).toBe('./session-manager.ts')
  })

  test('fetch routes every existing session ID before capturing identity, and unknown IDs return the exact 404 without creating a session', async () => {
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const callbacks: ts.MethodDeclaration[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(tree) === 'Bun.serve') {
        const options = node.arguments[0]!
        expect(ts.isObjectLiteralExpression(options)).toBe(true)
        for (const member of (options as ts.ObjectLiteralExpression).properties) {
          if (ts.isMethodDeclaration(member) && member.name.getText(tree) === 'fetch') callbacks.push(member)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(callbacks).toHaveLength(1)
    const body = callbacks[0]!.body!.getText(tree)
    expect(body).toContain("const mcpSessionId = req.headers.get('mcp-session-id')")
    const routeAt = body.indexOf('if (mcpSessionId)')
    expect(routeAt).toBeGreaterThan(-1)
    const [routeStart, routeEnd] = balancedAfter(body, routeAt, '{', '}')
    const route = body.slice(routeStart, routeEnd)
    expect(splitTopLevel(onlyCallArguments(route, 'resolveTransportForRequest'))).toEqual(['req'])
    expect(route).toContain('const entry = resolveTransportForRequest(req)')
    const unknownAt = route.indexOf('if (entry === undefined)')
    expect(unknownAt).toBeGreaterThan(-1)
    const unknown = route.slice(...balancedAfter(route, unknownAt, '{', '}'))
    // Execute only the response expression, never main/the HTTP callback.
    const response = expression<() => Response>(`() => { ${unknown} }`, {})()
    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.json()).toEqual({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null })
    expect(route.trim()).toEndWith('return (entry as NonNullable<typeof entry>).transport.handleRequest(req)')
    expect(route).not.toMatch(/captureMcpPersonaHeader|initPendingSession|registerSession/)
    const tail = body.slice(routeEnd + 1, -1).trim()
    expect(tail.replace(/\s+/g, ' ')).toBe('const personaHeader = captureMcpPersonaHeader(req) const { transport } = initPendingSession(personaHeader) return transport.handleRequest(req)')
    // The text matcher includes the one declaration, as well as this one call.
    expect(callsOf('captureMcpPersonaHeader')).toHaveLength(2)
    expect(callsOf('initPendingSession')).toHaveLength(2)
  })

  test('the initial observation reaches only the SDK oninitialized callback unchanged; capture never reads the MCP body', () => {
    const init = sessionFunction('initPendingSession')
    expect(init.parameters.map(p => p.getText())).toEqual(['personaHeader: string | null'])
    const code = init.body!.getText()
    expect(splitTopLevel(onlyCallArguments(code, 'createSessionServer'))).toEqual(['entryStub', 'sessionToolDeps'])
    expect(splitTopLevel(onlyCallArguments(code, 'createPendingSession'))).toEqual(['pendingId', 'transport', 'server', 'entryStub'])
    const callbackAt = code.indexOf('server.oninitialized = () =>')
    expect(callbackAt).toBeGreaterThan(-1)
    const callback = code.slice(...balancedAfter(code, callbackAt, '{', '}'))
    expect(splitTopLevel(onlyCallArguments(callback, 'handleInitialized'))).toEqual(['pendingId', 'server', 'personaHeader', 'startingLives'])
    expect(callsOf('handleInitialized')).toHaveLength(1)
    expect(code).toContain('entryStub.server = server')
    expect(code).toContain('entryStub.transport = transport')
    expect(code.indexOf('server.connect(transport)')).toBeGreaterThan(callbackAt)
    const transportOptions = objectProperties(onlyCallArguments(code, 'WebStandardStreamableHTTPServerTransport'))
    expect(transportOptions.get('onsessioninitialized')).toBe('(_mcpSessionId) => { }')
    expect(code).not.toMatch(/personaHeader\s*=|captureMcpPersonaHeader\s*\(|\.headers\b/)
    const capture = sessionFunction('captureMcpPersonaHeader').body!.getText()
    expect(capture).not.toMatch(/\.(?:json|text|arrayBuffer|formData|clone)\s*\(|\.body\b|initialize|registerSession|createPendingSession/)
  })

  test('only absent-header identity waits for SSE and decodes the first roots result; header identity goes straight to common admission', () => {
    const code = initializedHandlerCode()
    expect(splitTopLevel(onlyCallArguments(code, 'choosePendingSessionIdentity'))).toEqual(['personaHeader'])
    expect(code).toContain('const choice = choosePendingSessionIdentity(personaHeader)')
    const branchAt = code.indexOf("if (choice.kind === 'header')")
    expect(branchAt).toBeGreaterThan(code.indexOf('choosePendingSessionIdentity(personaHeader)'))
    const [headerStart, headerEnd] = balancedAfter(code, branchAt, '{', '}')
    expect(code.slice(headerStart, headerEnd).trim()).toBe('identity = choice')
    expect(code.slice(headerEnd + 1)).toMatch(/^\s*else\s*\{/)
    const [rootsStart, rootsEnd] = balancedAfter(code, headerEnd + 1, '{', '}')
    const roots = code.slice(rootsStart, rootsEnd)
    expect(splitTopLevel(onlyCallArguments(roots, 'deps.waitForSseStream'))).toEqual(['pendingEntry.transport'])
    expect(splitTopLevel(onlyCallArguments(roots, 'deps.listRoots'))).toEqual(['server'])
    expect(roots.indexOf('await deps.waitForSseStream')).toBeLessThan(roots.indexOf('await deps.listRoots'))
    expect(roots.trim()).toEndWith("identity = { kind: 'roots', rootsPath: resolve(expandTilde(fileURLToPath(roots[0]!.uri))) }")
    expect(code.slice(0, branchAt) + code.slice(rootsEnd + 1)).not.toMatch(/waitForSseStream|listRoots|getClientCapabilities|runningAgent|setRunningAgent/i)
    expect(code.slice(rootsEnd + 1).trim()).toStartWith('const admission = deps.decideSessionAdmission(identity,')
  })

  test('only unmatched roots log the legacy unmatched line, while admitted identities share configured-cwd promotion and episode/MCP mapping', () => {
    const code = initializedHandlerCode()
    const unmatchedAt = code.indexOf("if (admission.kind === 'unmatched' && identity.kind === 'roots')")
    expect(unmatchedAt).toBeGreaterThan(-1)
    const [unmatchedStart, unmatchedEnd] = balancedAfter(code, unmatchedAt, '{', '}')
    const unmatched = code.slice(unmatchedStart, unmatchedEnd)
    expect(unmatched).toContain('resolveRealPath(identity.rootsPath)')
    expect(unmatched).toContain('— no matching persona')
    expect(code.slice(0, unmatchedAt) + code.slice(unmatchedEnd + 1)).not.toMatch(/no matching persona|sessionHeaderUnmatchedLine/)
    expect(code).toContain("const realCwd = resolveRealPath(identity.kind === 'header' ? persona.working_directory : identity.rootsPath)")
    expect(splitTopLevel(onlyCallArguments(code, 'deps.registerSession'))).toEqual(['realCwd', 'persona.key', 'pendingId', 'undefined', 'incarnation'])
    expect(splitTopLevel(onlyCallArguments(code, 'deps.forgetNotConnectedEpisode'))).toEqual(['persona.key'])
    const connectedCall = '(deps.noteMcpConnected ?? noteMcpConnected)(persona.key)'
    expect(code.split(connectedCall)).toHaveLength(2)
    expect(splitTopLevel(onlyCallArguments(code, 'deps.registerMcpSessionId'))).toEqual(['pendingId', 'persona.key'])
    expect(code.indexOf('registerSession(')).toBeLessThan(code.indexOf('forgetNotConnectedEpisode('))
    expect(code.indexOf('registerSession(')).toBeLessThan(code.indexOf(connectedCall))
    expect(code.indexOf(connectedCall)).toBeLessThan(code.indexOf('registerMcpSessionId('))
    // Common admitted tail, including replacement: no conditional or await
    // can reset before promotion, or omit only the header/roots variant.
    const commit = code.slice(code.indexOf('const entry = deps.registerSession('), code.indexOf('cancelRestart(persona.key'))
    expect(commit).not.toMatch(/\b(?:if|await)\b/)
    expect(commit).toContain(connectedCall)
    expect(code.indexOf('forgetNotConnectedEpisode(')).toBeLessThan(code.indexOf('registerMcpSessionId('))
    expect(code).toContain('const existingSession = deps.getSessionByPersona(persona.key)')
    expect(code.indexOf('if (existingSession)')).toBeGreaterThan(code.indexOf('registerMcpSessionId('))
  })

  /** The top-level arguments of every `closePendingSession(…)` call in `code`, in order. */
  function closeCallsIn(code: string): string[][] {
    return indicesOf(/(?<![\w.$])closePendingSession\s*\(/g, code).map((at) => splitTopLevel(callArguments(code, at)))
  }

  /** A hand-rolled pending close: the pieces `closePendingSession` does, called directly. */
  const HAND_ROLLED_CLOSE = /\bremovePendingSession\s*\(|\bstopSseKeepAlive\s*\(|\.close\s*\(/

  test('pendingSessionCloseDeps is one module-scope object wiring exactly removePending: removePendingSession and stopKeepAlive: stopSseKeepAlive, and closePendingSession is the registry\'s', () => {
    expect(SERVER_CODE).toMatch(/import\s*\{[^}]*\bclosePendingSession\b[^}]*\}\s*from\s*['"]\.\/registry\.ts['"]/)
    expect(SERVER_CODE).not.toMatch(/\bfunction\s+closePendingSession\b|\b(?:const|let|var)\s+closePendingSession\b/)

    const decls = indicesOf(/^const\s+pendingSessionCloseDeps\b[^=]*=\s*\{/gm, SERVER_CODE)
    expect(decls).toHaveLength(1)
    expect(indicesOf(/\b(?:const|let|var)\s+pendingSessionCloseDeps\b/g, SERVER_CODE)).toEqual(decls)
    const props = objectProperties(SERVER_CODE.slice(SERVER_CODE.indexOf('=', decls[0]!)))
    expect([...props.entries()]).toEqual([
      ['removePending', 'removePendingSession'],
      ['stopKeepAlive', 'stopSseKeepAlive'],
    ])
    expect(assignmentsTo('pendingSessionCloseDeps')).toEqual([])
  })

  describe('initialization factory authorization and cleanup', () => {
    let root: string
    const releases: Array<() => void> = []
    const work: Promise<unknown>[] = []
    const transports: WebStandardStreamableHTTPServerTransport[] = []
    const spies: Array<{ mockRestore(): void }> = []
    const logs: unknown[][] = []

    beforeEach(() => {
      initializationRegistry._resetRegistry()
      root = mkdtempSync(join(tmpdir(), 'initialization-wiring-'))
      spies.push(spyOn(console, 'error').mockImplementation((...values) => { logs.push(values) }))
    })
    afterEach(async () => {
      try {
        for (const release of releases.splice(0)) release()
        await Promise.all(work.splice(0))
        initializationRegistry._resetRegistry()
        for (const transport of transports.splice(0)) await transport.close()
        assertNoLeak(logs)
      } finally {
        for (const spy of spies.splice(0).reverse()) spy.mockRestore()
        logs.length = 0
        rmSync(root, { recursive: true, force: true })
      }
    })

    function fixture() {
      const config = makeMultiPersonaConfig([{ name: 'alpha' }, { name: 'beta' }], root)
      const [persona, neighbour] = config.personas
      const lives = new Map(config.personas.map(p => [p.key, `life-${p.key}`]))
      const retiring = new Set<string>()
      const effects: string[] = [], cleanup: string[] = []
      const registrations: Parameters<HandleInitializedDeps['registerSession']>[] = []
      const cancellations: Parameters<NonNullable<HandleInitializedDeps['cancelRestartTimer']>>[] = []
      const resumeReads: Parameters<NonNullable<HandleInitializedDeps['requestResumeConnectionRead']>>[] = []
      const rootsCalls: unknown[] = [], admissionCalls: unknown[][] = []
      const closeEntered = Promise.withResolvers<void>(), closeRelease = Promise.withResolvers<void>()
      releases.push(() => closeRelease.resolve())
      function wire() {
        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
        transports.push(transport)
        return { transport, server: new Server({ name: 'initialization-wiring', version: '1' }) }
      }
      const existing = config.personas.map(p => {
        const { transport, server } = wire()
        const entry = initializationRegistry.registerSession(p.working_directory, p.key, transport, server, lives.get(p.key))
        initializationRegistry.registerMcpSessionId(`existing-${p.key}`, p.key)
        return entry
      })
      const { transport, server } = wire()
      const stub: initializationRegistry.SessionEntry = {
        cwd: '', personaKey: '', transport, server, connected: true, peerPort: 0,
      }
      const pending = initializationRegistry.createPendingSession('initializing', transport, server, stub)
      const close = transport.close.bind(transport)
      spies.push(spyOn(transport, 'close').mockImplementation(async () => {
        cleanup.push('transport-close')
        closeEntered.resolve()
        await closeRelease.promise
        await close()
      }))
      // Exercise the real production adapter; its single shared deps object
      // is independently pinned below, including both exact function bindings.
      const closeAdapter = expression<HandleInitializedDeps['closePendingSession']>(initializedBinding().get('closePendingSession')!, {
        closePendingSession: initializationRegistry.closePendingSession,
        pendingSessionCloseDeps: {
          removePending: initializationRegistry.removePendingSession,
          stopKeepAlive: (closed: unknown) => { expect(closed).toBe(transport); cleanup.push('keep-alive-stop') },
        },
      })
      const deps: HandleInitializedDeps = {
        getPersonas: () => config.personas,
        getIncarnation: key => lives.get(key),
        isRetiring: key => retiring.has(key),
        isShuttingDown: () => false,
        waitForSseStream: async received => { expect(received).toBe(transport); return true },
        listRoots: async received => {
          rootsCalls.push(received)
          return { roots: [{ uri: pathToFileURL(persona!.working_directory).href }] }
        },
        decideSessionAdmission: (cwd, personas) => {
          admissionCalls.push([cwd, personas])
          return initializationRegistry.decideSessionAdmission(cwd, personas, {
            isPersonaUp: () => true, describeNotUp: () => 'not up', log: line => { logs.push([line]) },
          })
        },
        getPendingSession: initializationRegistry.getPendingSession,
        closePendingSession: async (id, closed) => {
          expect([id, closed]).toEqual([pending.pendingId, transport])
          cleanup.push('close-helper')
          await closeAdapter(id, closed)
        },
        getSessionByPersona: initializationRegistry.getSessionByPersona,
        registerSession: (...args) => {
          effects.push('register'); registrations.push(args)
          return initializationRegistry.registerSession(...args)
        },
        forgetNotConnectedEpisode: () => { effects.push('forget') },
        registerMcpSessionId: (...args) => { effects.push('http-index'); initializationRegistry.registerMcpSessionId(...args) },
        cancelRestartTimer: (...args) => { effects.push('cancel'); cancellations.push(args); return false },
        requestResumeConnectionRead: (...args) => { effects.push('resume-read'); resumeReads.push(args) },
        completePendingSessionMapping: (...args) => { effects.push('complete'); return initializationRegistry.completePendingSessionMapping(...args) },
        refusePendingSessionMapping: entry => {
          expect(entry).toBe(pending)
          cleanup.push('refuse')
          initializationRegistry.refusePendingSessionMapping(entry)
        },
        log: (...values) => { logs.push(values) },
      }
      let settled = false
      function start() {
        // Observe rejection immediately, while finally is held at close.
        const result = _buildHandleInitialized(deps)(pending.pendingId, server).then(
          () => { settled = true; return undefined },
          error => { settled = true; return error },
        )
        work.push(result)
        return result
      }
      return { config, persona: persona!, neighbour: neighbour!, lives, retiring, effects, cleanup, registrations, resumeReads,
        cancellations, rootsCalls, admissionCalls, existing, pending, stub, transport, server, deps,
        closeEntered: closeEntered.promise, releaseClose: () => closeRelease.resolve(), settled: () => settled, start }
    }

    type Fixture = ReturnType<typeof fixture>
    const BEFORE_COMMIT: Array<[string, (h: Fixture) => void, number, number, boolean]> = [
      ['the SSE stream never opened', h => { h.deps.waitForSseStream = async () => false }, 0, 0, false],
      ['roots/list failed', h => { h.deps.listRoots = async () => { throw new Error('roots failed') } }, 0, 0, false],
      ['the client reported no roots', h => { h.deps.listRoots = async () => ({ roots: [] }) }, 0, 0, false],
      ...(['unmatched', 'not-up', 'held'] as const).map(kind => [
        `admission is ${kind}`,
        (h: Fixture) => { h.deps.decideSessionAdmission = () => kind === 'not-up'
          ? { kind, persona: h.persona } : kind === 'held'
          ? { kind, directory: h.persona.working_directory, instanceIds: [] } : { kind } },
        1, 0, false,
      ] as [string, (h: Fixture) => void, number, number, boolean]),
      ...(['changed', 'missing', 'retiring'] as const).map(kind => [
        `the matched incarnation is ${kind}`,
        (h: Fixture) => {
          const list = h.deps.listRoots
          h.deps.listRoots = async server => {
            if (kind === 'changed') h.lives.set(h.persona.key, 'replacement-life')
            else if (kind === 'missing') h.lives.delete(h.persona.key)
            else h.retiring.add(h.persona.key)
            return list(server)
          }
        }, 1, 1, false,
      ] as [string, (h: Fixture) => void, number, number, boolean]),
      ['shutdown before SSE', h => { h.deps.isShuttingDown = () => true }, 0, 0, false],
      ...(['SSE', 'roots'] as const).flatMap(stage =>
        (['shutdown', 'removed', 'replaced', 'disconnected'] as const).map(change => [
          `${change} while awaiting ${stage}`,
          (h: Fixture) => {
            const mutate = () => {
              if (change === 'shutdown') h.deps.isShuttingDown = () => true
              else if (change === 'removed') initializationRegistry.removePendingSession(h.pending.pendingId)
              else if (change === 'replaced') initializationRegistry.createPendingSession(h.pending.pendingId,
                newReplacementTransport(), h.server)
              else h.stub.connected = false
            }
            function newReplacementTransport() {
              const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
              transports.push(transport)
              return transport
            }
            if (stage === 'SSE') h.deps.waitForSseStream = async () => { mutate(); return true }
            else {
              const list = h.deps.listRoots
              h.deps.listRoots = async server => { mutate(); return list(server) }
            }
          }, stage === 'roots' ? 1 : 0, 0, false,
        ] as [string, (h: Fixture) => void, number, number, boolean])),
      ['SSE readiness throws', h => { h.deps.waitForSseStream = async () => { throw new Error('SSE failed') } }, 0, 0, true],
      ['roots are malformed', h => { h.deps.listRoots = async () => ({ roots: [{ uri: 'not-a-file-url' }] }) }, 0, 0, true],
      ['admission throws', h => { h.deps.decideSessionAdmission = () => { throw new Error('admission failed') } }, 1, 0, true],
    ]

    test.each(BEFORE_COMMIT)('when %s, refuse and await the shared close; never promote, map or cancel', async (_label, arrange, roots, admissions, rejects) => {
      const h = fixture()
      arrange(h)
      const result = h.start()
      await h.closeEntered
      expect(h.settled()).toBe(false)
      expect(h.cleanup).toEqual(['refuse', 'close-helper', 'keep-alive-stop', 'transport-close'])
      expect(h.effects).toEqual([])
      expect(h.rootsCalls).toHaveLength(roots)
      expect(h.admissionCalls).toHaveLength(admissions)
      expect(h.stub.connected).toBe(false)
      for (const [index, persona] of h.config.personas.entries()) {
        expect(initializationRegistry.getSessionByPersona(persona.key)).toBe(h.existing[index])
        expect(h.existing[index]!.connected).toBe(true)
        expect(initializationRegistry.resolveTransportForRequest(new Request('http://localhost/mcp', {
          headers: { 'mcp-session-id': `existing-${persona.key}` },
        }))).toBe(h.existing[index])
      }
      // Closing the captured entry must not delete a replacement under its ID.
      const remaining = initializationRegistry.getPendingSession(h.pending.pendingId)
      if (_label.startsWith('replaced')) {
        expect(remaining).toBeDefined()
        expect(remaining).not.toBe(h.pending)
      } else expect(remaining).toBeUndefined()
      h.releaseClose()
      const error = await result
      if (rejects) expect(error).toBeInstanceOf(Error)
      else expect(error).toBeUndefined()
      expect(h.settled()).toBe(true)
      expect(h.effects).toEqual([])
      expect(h.cleanup).toEqual(['refuse', 'close-helper', 'keep-alive-stop', 'transport-close'])
    })

    test.each(['register', 'forget', 'http-index', 'cancel', 'complete-throws', 'complete-refuses'] as const)(
      'a promotion that stops at %s refuses and awaits cleanup without running later commit steps', async stop => {
        const h = fixture()
        const failure = new Error('promotion failed')
        const fail = () => { throw failure }
        if (stop === 'register') h.deps.registerSession = () => { h.effects.push('register'); return fail() }
        else if (stop === 'forget') h.deps.forgetNotConnectedEpisode = () => { h.effects.push('forget'); fail() }
        else if (stop === 'http-index') h.deps.registerMcpSessionId = () => { h.effects.push('http-index'); fail() }
        else if (stop === 'cancel') h.deps.cancelRestartTimer = () => { h.effects.push('cancel'); return fail() }
        else h.deps.completePendingSessionMapping = () => {
          h.effects.push('complete')
          return stop === 'complete-refuses' ? false : fail()
        }
        const result = h.start()
        await h.closeEntered
        expect(h.settled()).toBe(false)
        expect(h.cleanup).toEqual(['refuse', 'close-helper', 'keep-alive-stop', 'transport-close'])
        const steps = ['register', 'forget', 'http-index', 'cancel', 'complete']
        expect(h.effects).toEqual(steps.slice(0, steps.indexOf(stop.startsWith('complete') ? 'complete' : stop) + 1))
        expect(h.stub.connected).toBe(false)
        expect(initializationRegistry.getSessionByPersona(h.persona.key)).toBe(stop === 'register' ? h.existing[0] : undefined)
        expect(initializationRegistry.getSessionByPersona(h.neighbour.key)).toBe(h.existing[1])
        expect(h.existing[1]!.connected).toBe(true)
        h.releaseClose()
        expect(await result).toBe(stop === 'complete-refuses' ? undefined : failure)
      },
    )

    test('a successful guard carries exactly the matched incarnation through registration, HTTP index, cancellation and completion, without refusal or close', async () => {
      const h = fixture()
      expect(await h.start()).toBeUndefined()
      expect(h.effects).toEqual(['register', 'forget', 'http-index', 'cancel', 'complete', 'resume-read'])
      expect(h.resumeReads).toHaveLength(1)
      expect(h.resumeReads[0]![0]).toBe(h.persona.key)
      expect(h.resumeReads[0]![1]!()).toBe(true)
      expect(h.registrations).toEqual([[h.persona.working_directory, h.persona.key, h.pending.pendingId, undefined, h.lives.get(h.persona.key)]])
      expect(h.cancellations).toEqual([[h.persona.key, { reason: 'session-connected' }]])
      expect(h.admissionCalls).toEqual([[{ kind: 'roots', rootsPath: h.persona.working_directory }, h.config.personas]])
      expect(h.cleanup).toEqual([])
      expect(initializationRegistry.getSessionByPersona(h.persona.key)).toBe(h.stub)
      expect(h.stub.personaIncarnation).toBe(h.lives.get(h.persona.key))
      expect(h.stub.connected).toBe(true)
      expect(initializationRegistry.getSessionByPersona(h.neighbour.key)).toBe(h.existing[1])
      expect(h.existing[1]!.connected).toBe(true)
      expect(initializationRegistry.resolveTransportForRequest(new Request('http://localhost/mcp', {
        headers: { 'mcp-session-id': h.pending.pendingId },
      }))).toBe(h.stub)
    })

    test.each(['shutdown', 'replaced', 'retiring'] as const)('the requested resume read loses its authority when the persona is %s', async change => {
      const h = fixture()
      await h.start()
      const current = h.resumeReads[0]![1]!
      expect(current()).toBe(true)
      if (change === 'shutdown') h.deps.isShuttingDown = () => true
      else if (change === 'replaced') h.lives.set(h.persona.key, 'new-incarnation')
      else h.retiring.add(h.persona.key)
      expect(current()).toBe(false)
    })

    test('a failed resume-observation request cannot undo a completed mapping', async () => {
      const h = fixture()
      const failure = new Error(sentinelInMessage('observation failed'))
      h.deps.requestResumeConnectionRead = () => { throw failure }
      expect(await h.start()).toBeUndefined()
      expect(initializationRegistry.getSessionByPersona(h.persona.key)).toBe(h.stub)
      expect(h.stub.connected).toBe(true)
      expect(h.cleanup).toEqual([])
      expect(logs).toContainEqual([resumeObservationRequestFailedLine(h.persona.key, describeThrownValue(failure))])
      assertNoLeak(logs)
    })

    test('an entry absent before initialization performs no admission, promotion, cancellation or close', async () => {
      const h = fixture()
      initializationRegistry.removePendingSession(h.pending.pendingId)
      expect(await h.start()).toBeUndefined()
      expect(h.rootsCalls).toEqual([])
      expect(h.admissionCalls).toEqual([])
      expect(h.effects).toEqual([])
      expect(h.cleanup).toEqual([])
    })
  })

  test('every non-commit exit shares one finally: refusal precedes the awaited injected close; production uses only pendingSessionCloseDeps with no hand-rolled close', () => {
    const code = initializedHandlerCode()
    for (const [alias, dependency] of [
      ['completeMapping', 'completePendingSessionMapping'],
      ['refuseMapping', 'refusePendingSessionMapping'],
      ['cancelRestart', 'cancelRestartTimer'],
    ]) expect(SERVER_CODE).toContain(`const ${alias} = deps.${dependency} ?? ${dependency}`)
    const finallyAt = code.search(/\bfinally\s*\{/)
    expect(finallyAt).toBeGreaterThan(-1)
    expect(indicesOf(/\bfinally\s*\{/g, code)).toHaveLength(1)
    const cleanup = code.slice(...balancedAfter(code, finallyAt, '{', '}')).replace(/\s+/g, ' ').trim()
    expect(cleanup).toBe('if (!committed) { refuseMapping(pendingEntry) await deps.closePendingSession(pendingId, pendingEntry.transport) }')
    expect(indicesOf(/\bdeps\.closePendingSession\s*\(/g, code)).toHaveLength(1)
    expect(code).not.toMatch(HAND_ROLLED_CLOSE)
    expect(initializedBinding().get('closePendingSession')).toBe('(pendingId, transport) => closePendingSession(pendingId, transport, pendingSessionCloseDeps)')
    // No alternate source close can masquerade as the injected shared adapter.
    const bindingCode = initializedBinding().get('closePendingSession')!
    expect(closeCallsIn(bindingCode)).toEqual([['pendingId', 'transport', 'pendingSessionCloseDeps']])
    expect(bindingCode).not.toMatch(HAND_ROLLED_CLOSE)

    const tree = ts.createSourceFile('handler.ts', `const handler = async () => ${code}`, ts.ScriptTarget.Latest, true)
    const handler = (tree.statements[0] as ts.VariableStatement).declarationList.declarations[0]!.initializer as ts.ArrowFunction
    const body = handler.body as ts.Block
    const tryNode = body.statements.find(ts.isTryStatement)!
    expect(tryNode).toBeDefined()
    // After capturing the pending entry, all fallible work and every return
    // belong to this try/finally. No unguarded work follows it.
    expect(body.statements.at(-1)).toBe(tryNode)
    expect(body.statements.slice(0, -1).map(node => node.kind)).toEqual([
      ts.SyntaxKind.VariableStatement, ts.SyntaxKind.IfStatement,
      ts.SyntaxKind.VariableStatement, ts.SyntaxKind.VariableStatement,
    ])
    expect(body.statements[0]!.getText(tree)).toBe('const pendingEntry = deps.getPendingSession(pendingId)')
    expect((body.statements[1] as ts.IfStatement).expression.getText(tree)).toBe('!pendingEntry')
    expect(body.statements.slice(0, -1).map(node => node.getText(tree)).join(' ')).toMatch(/let committed = false\s*$/)
    const commitAt = code.indexOf('committed = true')
    expect(indicesOf(/\bcommitted\s*=/g, code)).toHaveLength(2)
    expect(commitAt).toBeGreaterThan(code.indexOf('if (!completeMapping(pendingEntry, entry)) return'))
    expect(code.slice(code.indexOf('const entry = deps.registerSession'), commitAt)).not.toMatch(/\bawait\b/)
    const guard = code.indexOf('if (!incarnation || startingLives.get(persona.key) !== incarnation || deps.isRetiring(persona.key) || !current()) return')
    expect(guard).toBeGreaterThan(code.indexOf('await deps.listRoots(server)'))
    expect(code.indexOf('const startingLives = new Map')).toBeLessThan(code.indexOf('await deps.waitForSseStream'))
    expect(code.indexOf('deps.registerSession(realCwd, persona.key, pendingId, undefined, incarnation)')).toBeGreaterThan(guard)
  })

  test('the bring-up controller\'s onLeftUp drops the persona\'s MCP session through createNotUpSessionDropper over dropPersonaSessionAndKeepAlive, which stops the keep-alive and then calls dropPersonaSession', () => {
    expect(onlyCallProps('createPersonaBringUpController').get('onLeftUp')).toStartWith('createNotUpSessionDropper(')
    const dropper = onlyCallProps('createNotUpSessionDropper')
    expect([...dropper.keys()].sort()).toEqual(['drop', 'log'])
    expect(dropper.get('drop')).toBe('dropPersonaSessionAndKeepAlive')
    expect(dropper.get('log')).toMatch(/^\((\w+)\) => console\.error\(\1\)$/)

    const [start, end] = asyncFunctionBody('dropPersonaSessionAndKeepAlive')
    const body = SERVER_CODE.slice(start, end)
    const session = body.match(/\bconst\s+(\w+)\s*=\s*getSessionByPersona\s*\(\s*(\w+)\s*\)/)
    expect(session).not.toBeNull()
    const [, s, key] = session!
    const stop = body.search(new RegExp(`\\bstopSseKeepAlive\\s*\\(\\s*${s}\\.transport\\s*\\)`))
    const drop = body.search(new RegExp(`\\breturn\\s+dropPersonaSession\\s*\\(\\s*${key}\\s*\\)`))
    expect(stop).toBeGreaterThan(-1)
    expect(drop).toBeGreaterThan(stop)
    // The one drop call in server.ts.
    const drops = callsOf('dropPersonaSession')
    expect(drops).toHaveLength(1)
    expect(drops[0]! > start && drops[0]! < end).toBe(true)
  })
})

// The registry helper tests cannot prove that these production events invoke
// them. Keep the assertions reusable over source text so each omitted or
// deferred delegation has a mutation control without changing src on disk.
describe('pending session lifecycle event wiring (b.a4b TR1-2)', () => {
  function one<T extends ts.Node>(root: ts.Node, predicate: (node: ts.Node) => node is T): T {
    const matches: T[] = []
    const visit = (node: ts.Node): void => {
      if (predicate(node)) matches.push(node)
      ts.forEachChild(node, visit)
    }
    visit(root)
    expect(matches).toHaveLength(1)
    return matches[0]!
  }

  function assertPendingClose(source: string, event: 'DELETE' | 'GET abort'): void {
    const code = stripComments(source)
    const tree = ts.createSourceFile('server.ts', code, ts.ScriptTarget.Latest, true)
    expect(importSource(code, 'closePendingSession')).toBe('./registry.ts')
    let callback: ts.ArrowFunction
    let id: string, transport: string
    if (event === 'DELETE') {
      const init = one(tree, (node): node is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(node) && node.name?.text === 'initPendingSession')
      const declaration = one(init, (node): node is ts.VariableDeclaration =>
        ts.isVariableDeclaration(node) && node.name.getText(tree) === 'transport')
      const constructor = declaration.initializer as ts.NewExpression
      expect(ts.isNewExpression(constructor)).toBe(true)
      expect(constructor.expression.getText(tree)).toBe('WebStandardStreamableHTTPServerTransport')
      const options = constructor.arguments![0] as ts.ObjectLiteralExpression
      expect(ts.isObjectLiteralExpression(options)).toBe(true)
      const closed = one(options, (node): node is ts.PropertyAssignment =>
        ts.isPropertyAssignment(node) && node.name.getText(tree) === 'onsessionclosed')
      callback = closed.initializer as ts.ArrowFunction
      expect(ts.isArrowFunction(callback)).toBe(true)
      expect(callback.modifiers?.some(node => node.kind === ts.SyntaxKind.AsyncKeyword)).toBe(true)
      expect(callback.parameters).toHaveLength(1)
      id = callback.parameters[0]!.name.getText(tree)
      transport = declaration.name.getText(tree)
    } else {
      const main = one(tree, (node): node is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(node) && node.name?.text === 'main')
      const serve = one(main, (node): node is ts.CallExpression =>
        ts.isCallExpression(node) && node.expression.getText(tree) === 'Bun.serve')
      const fetch = one(serve.arguments[0]!, (node): node is ts.MethodDeclaration =>
        ts.isMethodDeclaration(node) && node.name.getText(tree) === 'fetch')
      const sessionId = one(fetch, (node): node is ts.VariableDeclaration =>
        ts.isVariableDeclaration(node) && node.name.getText(tree) === 'mcpSessionId')
      expect(sessionId.initializer!.getText(tree)).toBe("req.headers.get('mcp-session-id')")
      id = sessionId.name.getText(tree)
      const get = one(fetch, (node): node is ts.IfStatement =>
        ts.isIfStatement(node) && node.expression.getText(tree) === "req.method === 'GET'")
      const listener = one(get.thenStatement, (node): node is ts.CallExpression =>
        ts.isCallExpression(node) && node.expression.getText(tree) === 'req.signal.addEventListener')
      expect(listener.arguments).toHaveLength(2)
      expect(listener.arguments[0]!.getText(tree)).toBe("'abort'")
      callback = listener.arguments[1] as ts.ArrowFunction
      expect(ts.isArrowFunction(callback)).toBe(true)
      expect(callback.parameters).toHaveLength(0)
      transport = 'pending.transport'
    }
    expect(ts.isBlock(callback.body)).toBe(true)
    const body = callback.body as ts.Block
    const pending = one(body, (node): node is ts.VariableDeclaration =>
      ts.isVariableDeclaration(node) && node.name.getText(tree) === 'pending')
    expect(pending.initializer!.getText(tree)).toBe(`getPendingSession(${id})`)
    expect(pending.parent.parent.parent).toBe(body) // Read at event time, not listener construction.
    const guard = one(body, (node): node is ts.IfStatement =>
      ts.isIfStatement(node) && node.expression.getText(tree) === 'pending')
    expect(guard.parent).toBe(body)
    expect(ts.isBlock(guard.thenStatement)).toBe(true)
    const branch = guard.thenStatement as ts.Block
    const close = one(branch, (node): node is ts.CallExpression =>
      ts.isCallExpression(node) && node.expression.getText(tree) === 'closePendingSession')
    expect(close.arguments.map(node => node.getText(tree))).toEqual([id, transport, 'pendingSessionCloseDeps'])
    expect(close.parent.kind).toBe(event === 'DELETE' ? ts.SyntaxKind.AwaitExpression : ts.SyntaxKind.VoidExpression)
    expect(ts.isExpressionStatement(close.parent.parent)).toBe(true)
    expect(close.parent.parent.parent).toBe(branch) // No deferred callback or extra condition.
    const returns = branch.statements.filter(ts.isReturnStatement)
    expect(returns).toHaveLength(1)
    expect(branch.statements.at(-1)).toBe(returns[0])
    expect(returns[0]!.expression).toBeUndefined()
    expect(close.getStart(tree)).toBeLessThan(returns[0]!.getStart(tree))
  }

  function assertShutdownMappingOrder(source: string): void {
    const code = stripComments(source)
    for (const name of ['refuseAllPendingSessionMappings', 'drainPendingSessionResponses']) {
      expect(importSource(code, name)).toBe('./registry.ts')
    }
    const tree = ts.createSourceFile('shutdown.ts', code.slice(...shutdownBody(code)), ts.ScriptTarget.Latest, true)
    const call = (name: string) => one(tree, (node): node is ts.CallExpression =>
      ts.isCallExpression(node) && node.expression.getText(tree) === name)
    const refuse = call('refuseAllPendingSessionMappings')
    expect(refuse.arguments).toHaveLength(0)
    expect(ts.isExpressionStatement(refuse.parent)).toBe(true)
    expect(refuse.parent.parent).toBe(tree) // Unconditional, direct and synchronous.
    const flag = tree.statements.find(node => node.getText(tree) === 'shuttingDown = true')
    expect(flag).toBeDefined()
    expect(flag!.getStart(tree)).toBeLessThan(refuse.getStart(tree))
    const awaits: ts.AwaitExpression[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return
      if (ts.isAwaitExpression(node)) awaits.push(node)
      ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(awaits.length).toBeGreaterThan(0)
    expect(refuse.end).toBeLessThan(awaits[0]!.getStart(tree))

    const drain = call('drainPendingSessionResponses')
    expect(drain.arguments).toHaveLength(0)
    expect(ts.isAwaitExpression(drain.parent)).toBe(true)
    expect(ts.isExpressionStatement(drain.parent.parent)).toBe(true)
    expect(drain.parent.parent.parent).toBe(tree) // No conditional or detached drain.
    const stop = call('httpServer.stop')
    expect(stop.arguments.map(node => node.getText(tree))).toEqual(['true'])
    expect(ts.isExpressionStatement(stop.parent)).toBe(true)
    expect(ts.isBlock(stop.parent.parent)).toBe(true)
    const stopGuard = stop.parent.parent.parent as ts.IfStatement
    expect(ts.isIfStatement(stopGuard)).toBe(true)
    expect(stopGuard.expression.getText(tree)).toBe('httpServer')
    expect(stopGuard.parent).toBe(tree)
    expect(drain.end).toBeLessThan(stopGuard.getStart(tree))
  }

  test.each(['DELETE', 'GET abort'] as const)('%s delegates the pending entry to the shared close with its own ID and transport before returning', event => {
    assertPendingClose(SERVER_CODE, event)
  })

  test('shutdown synchronously refuses pending mappings before its first yield, then awaits response drain before stopping HTTP', () => {
    assertShutdownMappingOrder(SERVER_CODE)
    // Comments/whitespace do not determine execution or await ownership.
    assertShutdownMappingOrder(SERVER_CODE.replace('await drainPendingSessionResponses()',
      '/* drain before stop */ await  drainPendingSessionResponses( )'))
  })

  test.each([
    ['missing refusal', (code: string) => code.replace('refuseAllPendingSessionMappings()', '')],
    ['microtask-deferred refusal', (code: string) => code.replace('refuseAllPendingSessionMappings()', 'queueMicrotask(() => refuseAllPendingSessionMappings())')],
    ['refusal after first yield', (code: string) => code.replace('refuseAllPendingSessionMappings()', '')
      .replace('await drainPendingSessionResponses()', 'await drainPendingSessionResponses(); refuseAllPendingSessionMappings()')],
    ['missing drain', (code: string) => code.replace('await drainPendingSessionResponses()', 'void 0')],
    ['unawaited drain', (code: string) => code.replace('await drainPendingSessionResponses()', 'drainPendingSessionResponses()')],
    ['drain after HTTP stop', (code: string) => code.replace('await drainPendingSessionResponses()', '')
      .replace('httpServer.stop(true)', 'httpServer.stop(true); await drainPendingSessionResponses()')],
  ] as const)('shutdown audit rejects %s', (_label, mutate) => {
    const mutant = mutate(SERVER_CODE)
    expect(mutant).not.toBe(SERVER_CODE)
    expect(() => assertShutdownMappingOrder(mutant)).toThrow()
  })

  test.each([
    ['DELETE', 'await closePendingSession(mcpSessionId, transport, pendingSessionCloseDeps)'],
    ['GET abort', 'void closePendingSession(mcpSessionId, pending.transport, pendingSessionCloseDeps)'],
  ] as const)('%s audit rejects omitted pending-close delegation and wrong captured arguments', (event, delegation) => {
    expect(SERVER_CODE).toContain(delegation)
    for (const replacement of ['', delegation.replace('mcpSessionId,', "'foreign-session',"),
      delegation.replace(event === 'DELETE' ? ', transport,' : ', pending.transport,', ', foreignTransport,'),
      delegation.replace('pendingSessionCloseDeps', '{}')]) {
      expect(() => assertPendingClose(SERVER_CODE.replace(delegation, replacement), event)).toThrow()
    }
  })
})

// ---------------------------------------------------------------------------
// Static audit: start-up side effects and dry run
// ---------------------------------------------------------------------------

describe('main() owns the start-up side effects', () => {
  test('creates the state and inbox directories inside main(), before the PID check and the PID file', () => {
    const calls = callsOf('mkdirSync')
    expect(calls.map((at) => splitTopLevel(callArguments(SERVER_CODE, at))[0]).sort()).toEqual(['INBOX_DIR', 'STATE_DIR'])
    for (const at of calls) {
      expect(insideMain(at)).toBe(true)
      expect(at).toBeLessThan(onlyCallOf('checkPidConflict'))
      expect(at).toBeLessThan(onlyCallOf('writePidFile'))
    }
  })

  test('starts the permission poller only outside dry run (the else branch of `if (isDryRun())`)', () => {
    const poller = onlyCallOf('startPermissionPoller')
    const inElse = indicesOf(/\bif\s*\(\s*isDryRun\s*\(\s*\)\s*\)\s*\{/g, SERVER_CODE).some((at) => {
      const [, thenEnd] = balancedAfter(SERVER_CODE, at, '{', '}')
      if (!/^\s*else\s*\{/.test(SERVER_CODE.slice(thenEnd + 1))) return false
      const [elseStart, elseEnd] = balancedAfter(SERVER_CODE, thenEnd + 1, '{', '}')
      return poller > elseStart && poller < elseEnd
    })
    expect(inElse).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the file guard refuses every persona credentials file
// ---------------------------------------------------------------------------

describe('server.ts\'s file guard refuses every persona credentials file (section 5 carry)', () => {
  test('assertSendable builds its protected list per call from the reload controller (the applied personas and the config file), with the config file\'s paths before main() builds it, and the session tools get it with clientFor', () => {
    expect(SERVER_CODE).toMatch(/import\s*\{[^}]*\bassertSendable\s+as\s+libAssertSendable\b[^}]*\}\s*from\s*['"]\.\/lib\.ts['"]/)
    const fn = SERVER_CODE.search(/\bfunction\s+assertSendable\s*\(/)
    expect(fn).toBeGreaterThan(-1)
    const body = SERVER_CODE.slice(...balancedAfter(SERVER_CODE, fn, '{', '}'))
    const list = body.match(
      /\bconst\s+(\w+)\s*=\s*reloadController\s*\?\.\s*protectedCredentialsFiles\s*\(\s*\)\s*\?\?\s*credentialsFilesToProtect\s*\(/,
    )
    expect(list).not.toBeNull()
    const fallback = list!.index! + list![0].lastIndexOf('credentialsFilesToProtect')
    expect(splitTopLevel(callArguments(body, fallback))).toEqual(['[]', 'CONFIG_PATH'])
    // The holder is the module-scope controller main() builds, set once, inside
    // main(), before the MCP server (and so any session tool) can run.
    expect(SERVER_CODE).toMatch(/^let\s+reloadController\s*:\s*ReloadController\s*\|\s*undefined\s*$/m)
    const { controller } = startResolution(SERVER_CODE)
    const holder = assignmentsTo('reloadController')
    expect(holder.map((a) => a.value)).toEqual([controller])
    expect(insideMain(holder[0]!.at)).toBe(true)
    expect(holder[0]!.at).toBeLessThan(onlyCallOf('Bun\\.serve'))
    const guard = body.search(/\blibAssertSendable\s*\(/)
    expect(guard).toBeGreaterThan(-1)
    expect(splitTopLevel(callArguments(body, guard))).toEqual(['filePath', 'resolve(STATE_DIR)', 'resolve(INBOX_DIR)', list![1]])

    const deps = SERVER_CODE.search(/\bconst\s+sessionToolDeps\s*:\s*SessionToolDeps\s*=\s*\{/)
    expect(deps).toBeGreaterThan(-1)
    const props = objectProperties(SERVER_CODE.slice(SERVER_CODE.indexOf('=', deps)))
    expect(props.get('assertSendable')).toBe('assertSendable')
    expect(props.get('clientFor')).toBe('clientFor')
  })

  // Configuration and authority reads are complete by default. The unrelated
  // agent-director settings and legacy hook cleanup explicitly retain their
  // bounded policies; only these named readers may pass a size-policy option.
  test('only the named readers pass a size policy, and agent-director settings and legacy hook cleanup explicitly remain bounded', () => {
    const files = srcFiles().map(([path, source]) => [path, stripComments(source)] as const)
    const POLICY_SITES: ReadonlyArray<[string, RegExp, string]> = [
      ['src/config.ts', /\bexport\s+function\s+credentialsFilesToProtect\s*\(/, '{ uncapped: true }'],
      ['src/retired-keys.ts', /\bexport\s+function\s+loadRetiredKeyStore\s*\(/, '{ uncapped: true }'],
      ['src/ad-settings.ts', /\bfunction\s+readAdSettingsFile\s*\(/, '{ uncapped: false }'],
      ['src/ad-settings.ts', /\bexport\s+function\s+readAdDisableAskUser\s*\(/, '{ uncapped: false }'],
      ['src/legacy-reply-hook-cleanup.ts', /\bexport\s+function\s+removeLegacyReplyHooks\s*\(/, '{ uncapped: false }'],
    ]
    const sitePaths = POLICY_SITES.map(([path]) => path)
    // config.ts declares the option; elsewhere each named site permits one occurrence.
    const namesOutsideCalls = files
      .filter(([path]) => path !== 'src/config.ts')
      .map(([path, code]) => [path, indicesOf(/\buncapped\b/g, code).length] as const)
      .filter(([path, count]) => count > sitePaths.filter((sitePath) => sitePath === path).length)
    expect(namesOutsideCalls).toEqual([])

    const withOptions = files.flatMap(([path, code]) =>
      indicesOf(/(?<![\w.$]|function\s+)readPersonaConfigBytes\s*\(/g, code)
        .map((at) => ({ path, code, at, args: splitTopLevel(callArguments(code, at)) }))
        .filter((call) => call.args.length > 2),
    )
    expect(withOptions.map((c) => [c.path, c.args[2]]).sort()).toEqual(POLICY_SITES.map(([path, , policy]) => [path, policy]).sort())
    for (const [path, fnRe, policy] of POLICY_SITES) {
      const code = files.find(([filePath]) => filePath === path)![1]
      const fn = code.search(fnRe)
      expect([path, fn]).not.toEqual([path, -1])
      const [bodyStart, bodyEnd] = balancedAfter(code, balancedAfter(code, fn, '(', ')')[1], '{', '}')
      const siteCalls = withOptions.filter((c) => c.path === path && c.at > bodyStart && c.at < bodyEnd)
      expect(siteCalls).toHaveLength(1)
      const { at, args } = siteCalls[0]!
      expect([path, at > bodyStart && at < bodyEnd]).toEqual([path, true])
      expect(args[2]).toBe(policy)
    }
  })
})

// ---------------------------------------------------------------------------
// Static audit: the session tools read the channel mode at call time
//
// ---------------------------------------------------------------------------

/** The session tools' channel-mode reader; renaming it fails the typecheck. */
const SESSION_TOOLS_CHANNEL_MODE: keyof SessionToolDeps = 'getChannelMode'

describe('the session tools read the channel mode of the configuration in effect at each call', () => {
  // a tool call's target check reads the mode from the
  // configuration in effect at that call. The member is optional in
  // SessionToolDeps, so only this audit makes sure production binds it, binds
  // it to the applied config holder, and hands it to the session server: a
  // mode taken once at start (a const or let, a value handed in, a later
  // reassignment of the member) or a different deps object would not follow
  // the configuration in effect.
  test('sessionToolDeps, built at module scope and passed to createSessionServer, has getChannelMode exactly `() => channelModeOf(<applied config holder>)`, and channelModeOf is used only by the tools and shared-state reporter, with getChannelMode only here', () => {
    const holder = loadedConfigName(SERVER_CODE)
    // An arrow with no parameters whose body calls config.ts's channelModeOf
    // on the holder itself, so each call reads the holder anew.
    const props = objectProperties(spreadConstObject('sessionToolDeps'))
    expect(props.get(SESSION_TOOLS_CHANNEL_MODE)).toBe(`() => channelModeOf(${holder})`)
    expect(importSource(SERVER_CODE, 'channelModeOf')).toBe('./config.ts')
    expect(indicesOf(/\b(?:function|let|const|var)\s+channelModeOf\b/g, SERVER_CODE)).toEqual([])

    // The deps object is built at module scope, so the arrow closes over the
    // module-scope holder, and it is the object the session server receives.
    const deps = SERVER_CODE.search(/\bconst\s+sessionToolDeps\s*:\s*SessionToolDeps\s*=\s*\{/)
    expect(deps).toBeGreaterThan(-1)
    expect(insideMain(deps)).toBe(false)
    expect(onlyCallArgs('createSessionServer')[1]).toBe('sessionToolDeps')

    // Nothing takes the mode once: channelModeOf is named only in its import
    // and the two late-bound members. The tools member is named nowhere
    // else, so nothing reassigns it or binds a second one.
    expect(onlyCallProps('createSharedStateReporting').get('mode')).toBe(props.get(SESSION_TOOLS_CHANNEL_MODE))
    expect(indicesOf(/\bchannelModeOf\b/g, SERVER_CODE)).toHaveLength(3)
    expect(indicesOf(new RegExp(`\\b${SESSION_TOOLS_CHANNEL_MODE}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Static audit: the stored-choice store's start load and its one holder
// (beside)
//
// What the load does (the read, the unreadable state, the start rules) is
// driven through the module in tests/channel-delivery.test.ts. What only
// server.ts holds is where main() loads the store, with what, that it holds
// the one store in one module-scope holder, and that every reader reads that
// holder at call time.
// ---------------------------------------------------------------------------

/** The store's start load and its factory; typed against the module, so a rename fails the typecheck. */
const CHANNEL_DELIVERY_START_LOAD: keyof typeof ChannelDeliveryModule = 'createChannelDeliveryStore'
const CHANNEL_DELIVERY_FACTORY: keyof typeof ChannelDeliveryModule = 'createChannelDeliveryStore'
/** server.ts's one stored-choice holder: private to server.ts, so named by string. */
const CHANNEL_DELIVERY_HOLDER = 'channelDeliveryStore'
/** The reload controller's store accessor; renaming it fails the typecheck. */
const CONTROLLER_CHANNEL_DELIVERY: keyof ReloadControllerDeps = 'channelDelivery'
/** The routing's and the session tools' store reader; renaming either fails the typecheck. */
const ROUTING_CHANNEL_DELIVERY: keyof PersonaRoutingDeps = 'getChannelDelivery'
const SESSION_TOOLS_CHANNEL_DELIVERY: keyof SessionToolDeps = 'getChannelDelivery'

/** The offset of the start load's only call in server.ts; fails unless there is exactly one. */
function channelDeliveryStartLoad(): number {
  return onlyCallOf(CHANNEL_DELIVERY_START_LOAD)
}

/**
 * The start-time applied config (declared before the reload controller): the
 * one variable assigned exactly `<loaded>` as a statement of its own, in
 * main()'s own statement list, after the start assignment, and assigned
 * nothing else and initialized by no declaration. Returns its name
 * and the offset of that assignment.
 */
function startTimeConfig(): { name: string; at: number } {
  const { loaded, assignAt } = startResolution(SERVER_CODE)
  const assigns = [...SERVER_CODE.matchAll(new RegExp(`(?<![\\w.$]|(?:let|const|var)\\s+)(\\w+)\\s*=(?![=>])\\s*${loaded}\\s*;?\\s*$`, 'gm'))]
  expect(assigns.map((m) => m[1])).toHaveLength(1)
  const name = assigns[0]![1]!
  const at = assigns[0]!.index!
  expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
  expect(at).toBeGreaterThan(assignAt)
  expect(assignmentsTo(name).map(({ at: where, value }) => [where, value])).toEqual([[at, loaded]])
  expect(indicesOf(new RegExp(`\\b(?:let|const|var)\\s+${name}\\b\\s*(?:!?\\s*:[^=;\\n]*)?=(?![=>])`, 'g'), SERVER_CODE)).toEqual([])
  return { name, at }
}

describe('main() adapts the recovered shared authority once before bring-up', () => {
  test('the adapter receives the controller authority after successful start resolution', () => {
    const at = onlyCallOf('createChannelDeliveryStore')
    expect(importSource(SERVER_CODE, 'createChannelDeliveryStore')).toBe('./channel-delivery.ts')
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(startResolution(SERVER_CODE).assignAt)
    expect(at).toBeLessThan(onlyCallOf('runStartBringUp'))
    expect(onlyCallArgs('createChannelDeliveryStore')).toEqual(['reload.sharedChannels()!', "(key, channel) => !isDryRun() && !shuttingDown && isPersonaUp(key) && channelMembership?.read(key, channel, 'open').kind === 'eligible'"])
    expect(SERVER_CODE).not.toMatch(/\b(?:loadChannelDeliveryStore|loadChannelDeliveryAtStart|serializeChannelDelivery|parseChannelDelivery)\b/)
  })
  test('the one adapter holder is assigned only from that recovered authority', () => {
    declaredOnce(CHANNEL_DELIVERY_HOLDER)
    expect(assignmentsTo(CHANNEL_DELIVERY_HOLDER).map(({ value }) => value)).toEqual(['createChannelDeliveryStore(reload.sharedChannels()!, (key, channel) =>'])
    const accessor = onlyCallProps('createReloadController').get(CONTROLLER_CHANNEL_DELIVERY)
    expect(accessor).toContain('return channelDeliveryStore')
  })
})

/** set_channel_delivery's call-time inputs; renaming one fails the typecheck. */
const SESSION_TOOLS_MEMBERSHIP: keyof SessionToolDeps = 'readChannelMembership'
const SESSION_TOOLS_UP: keyof SessionToolDeps = 'isPersonaUp'
const SESSION_TOOLS_LOG: keyof SessionToolDeps = 'log'


describe('the routing and the session tools read the one stored-choice store through its holder at each call, and set_channel_delivery\'s other inputs at each call', () => {
  // Every member here is optional in PersonaRoutingDeps or SessionToolDeps,
  // so a dropped member, or one bound to a copy taken at import (before
  // main() loads the store), would type-check and pass every behaviour suite
  // while the routing applied no stored choice and the tool refused every
  // call. Only this audit
  // makes sure production binds them, each to a call-time read.
  test.each<[string, () => string | undefined]>([
    ['the routing\'s getChannelDelivery', () => onlyCallProps('createPersonaRouting').get(ROUTING_CHANNEL_DELIVERY)],
    ['the session tools\' getChannelDelivery', () => objectProperties(spreadConstObject('sessionToolDeps')).get(SESSION_TOOLS_CHANNEL_DELIVERY)],
  ])('%s is exactly `() => channelDeliveryStore`, the holder itself read at each call', (_label, member) => {
    expect(member()).toBe(`() => ${CHANNEL_DELIVERY_HOLDER}`)
  })

  test('the session tools read current membership and up/shutdown state at every call, and log writes to console.error', () => {
    const props = objectProperties(spreadConstObject('sessionToolDeps'))
    expect(insideMain(onlyCallOf('createPersonaRouting'))).toBe(false)
    expect(props.get(SESSION_TOOLS_MEMBERSHIP)).toBe("(key, channel, mode) => channelMembership?.read(key, channel, mode) ?? { kind: 'unresolved', reason: 'current-membership-missing' }")
    expect(props.get(SESSION_TOOLS_UP)).toBe('key => !shuttingDown && isPersonaUp(key)')
    expect(props.get(SESSION_TOOLS_LOG)).toMatch(/^\(\s*(\w+)\s*\)\s*=>\s*console\.error\(\s*\1\s*\)$/)
  })

  // A member set later (`sessionToolDeps.getChannelDelivery = …`) would
  // replace the call-time read; only the port is set that way.
  test('nothing replaces these members: getChannelDelivery is named only in the routing\'s call and the session tools\' deps, and server.ts reads or writes none of the session tools\' four members through the object', () => {
    const named = indicesOf(/\bgetChannelDelivery\b/g, SERVER_CODE)
    expect(named).toHaveLength(2)
    expect(withinCall(named, onlyCallOf('createPersonaRouting'))).toBe(1)
    const members = [SESSION_TOOLS_CHANNEL_DELIVERY, SESSION_TOOLS_MEMBERSHIP, SESSION_TOOLS_UP, SESSION_TOOLS_LOG].join('|')
    expect(indicesOf(new RegExp(`\\bsessionToolDeps\\s*(?:\\.\\s*(?:${members})\\b|\\[)`, 'g'), SERVER_CODE)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Import-time behaviour, in a child process with a temp HOME
// ---------------------------------------------------------------------------

/**
 * Every path created under `home`, relative to it, except Bun's own
 * transpiler cache (`.bun/install/cache`), which the child runtime writes for
 * any module it loads under a fresh HOME, whatever the module does.
 */
function createdUnder(home: string, dir = home): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const rel = relative(home, full)
    const bunCache = ['.bun', join('.bun', 'install'), join('.bun', 'install', 'cache')]
    if (rel.startsWith(join('.bun', 'install', 'cache') + '/')) continue
    if (!bunCache.includes(rel)) out.push(rel)
    if (statSync(full).isDirectory()) out.push(...createdUnder(home, full))
  }
  return out
}

describe('importing src/server.ts has no side effect', () => {
  let home: string | undefined

  afterEach(() => {
    if (home) rmSync(home, { recursive: true, force: true })
    home = undefined
  })

  test(
    'with a temp HOME and no token variables, the import completes, exits 0, installs no rejection handler, prints no token error and creates nothing under HOME',
    () => {
      home = mkdtempSync(join(tmpdir(), 'cscb-server-import-'))
      const stateDir = join(home, 'state')
      // The child's env comes from hostSafeChildEnv: only HOME, PATH,
      // TMUX_TMPDIR, SLACK_STATE_DIR and FAKE_HOME_INPUT_JSON (no token,
      // CSCB_*, CLAUDE_* or AGENT_DIRECTOR_* variable). It imports server.ts
      // from an eval script, so server.ts is never the entry point.
      const res = runInFakeHome({
        modulePath: SERVER_PATH,
        call: `process.stdout.write('IMPORTED::' + typeof mod.main + ' LISTENERS::' + process.listenerCount('unhandledRejection') + '\\n')`,
        input: null,
        home,
        stateDir,
        timeoutMs: 60_000,
      })

      expect(res.observedHomedir).toBe(home)
      // The import finished (no exit on the way) and installed no rejection handler.
      expect(res.stdout).toContain('IMPORTED::function LISTENERS::0')
      expect(res.status).toBe(0)
      expect(`${res.stdout}\n${res.stderr}`).not.toMatch(/SLACK_(?:BOT|APP)_TOKEN/)
      expect(existsSync(stateDir)).toBe(false)
      expect(createdUnder(home)).toEqual([])
    },
    90_000,
  )
})

// ---------------------------------------------------------------------------
// The test-only timer override block
// ---------------------------------------------------------------------------

describe('main() reads the test-only timer override block once, right after the start resolves, and feeds the latch re-check and the retry timers from it', () => {
  const INSTALL = 'installTestTimerOverrides'
  const installAt = (): number => onlyCallOf(INSTALL)

  test('it is imported from test-timer-overrides.ts, named only at the import and the one call, which sits in main()\'s own statement list (behind no branch)', () => {
    expect(importSource(SERVER_CODE, INSTALL)).toBe('./test-timer-overrides.ts')
    expect(indicesOf(new RegExp(`\\b${INSTALL}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
    expect(atMainTopLevel(SERVER_CODE, installAt())).toBe(true)
  })

  test('it comes after the version re-check is installed, the start resolution and the start-time config assignment, and before the latch re-check, the retry controller, the settings install and the start bring-up', () => {
    const at = installAt()
    const { resolveAt, assignAt, bringUpAt } = startResolution(SERVER_CODE)
    expect(at).toBeGreaterThan(onlyCallOf('installAdVersionRecheck'))
    expect(at).toBeGreaterThan(resolveAt)
    expect(at).toBeGreaterThan(assignAt)
    expect(at).toBeLessThan(onlyCallOf('buildLatchRecheck'))
    expect(at).toBeLessThan(onlyCallOf('createUnavailableRetryController'))
    expect(at).toBeLessThan(onlyCallOf('installAdSettings'))
    expect(at).toBeLessThan(bringUpAt)
  })

  test('its arguments are the start-time config\'s test_timer_overrides and the server log (stderr); its result is the one const the feeds below read', () => {
    const [block, log] = onlyCallArgs(INSTALL)
    expect(onlyCallArgs(INSTALL)).toHaveLength(2)
    expect(block).toBe(`${loadedConfigName(SERVER_CODE)}.test_timer_overrides`)
    expect(log).toMatch(/^\(?(\w+)\)? => console\.error\(\1\)$/)
    expect(constOf(INSTALL)).toMatch(/^\w+$/)
  })

  test('the latch re-check\'s interval and the retry controller\'s base and ceiling are the result\'s timers, and nothing else in server.ts names the block', () => {
    const timers = constOf(INSTALL)
    expect(onlyCallProps('buildLatchRecheck').get('intervalMs')).toBe(`${timers}.latchRecheckIntervalMs`)
    const retry = onlyCallProps('createUnavailableRetryController')
    expect(retry.get('baseS')).toBe(`${timers}.unavailableRetryBaseS`)
    expect(retry.get('ceilingS')).toBe(`${timers}.unavailableRetryCeilingS`)
    expect(indicesOf(/\btest_timer_overrides\b/g, SERVER_CODE)).toHaveLength(1)
  })
})

// / D8: runtime unit suites use injected clients and
// clocks; these bindings prove the server shares that ownership in main.
describe('test-only measurement wiring (Decision 25)', () => {
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const main = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'main') as ts.FunctionDeclaration
  const statements = [...main.body!.statements]
  const statementAt = (at: number) => statements.findIndex(node => node.getStart(tree) <= at && at < node.end)
  const enabledAt = statements.findIndex(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(tree) === 'testMeasurementsEnabled'))
  const branchAt = statements.findIndex(node => ts.isIfStatement(node) && node.expression.getText(tree) === 'testMeasurementsEnabled')
  const installAt = statementAt(onlyCallOf('installTestTimerOverrides'))
  const branch = statements[branchAt]!
  const timingsBranch = ((branch as ts.IfStatement).thenStatement as ts.Block).statements
    .find(node => ts.isIfStatement(node) && node.expression.getText(tree) === 'personaConfig.test_measurement_timings === true')!
  const shutdown = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'shutdown') as ts.FunctionDeclaration
  const stopAt = onlyCallOf('testMeasurements\\.stop')
  const stopStatement = shutdown.body!.statements.find(node => node.getStart(tree) <= stopAt && stopAt < node.end)!
  const detachAt = onlyCallOf('unsubscribeTestMeasurements\\?\\.')
  // Include the guard and await, not just the call inside the statement.
  const stopCode = SERVER_CODE.slice(stopStatement.getStart(tree), detachAt + 'unsubscribeTestMeasurements?.()'.length)
  const exitStatement = shutdown.body!.statements.find(node => node.getText(tree) === 'process.exit(exitCode)')!
  const roots: string[] = [], stops: Array<() => Promise<void>> = []
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop()
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  /** Execute the actual start binding and reload callback over isolated ports.
   * This does not call main or model a complete server start/stop. */
  function wired(enabled: boolean | undefined, interval?: number, throws?: 'record' | 'queue-mapper' | 'post-mapper', timings?: boolean) {
    const root = mkdtempSync(join(tmpdir(), 'cscb-measurement-wiring-')); roots.push(root)
    const config = makeMultiPersonaConfig([], root, {
      ...(enabled === undefined ? {} : { test_measurements: enabled }),
      ...(timings === undefined ? {} : { test_measurement_timings: timings }),
      ...(interval === undefined ? {} : { test_timer_overrides: { queue_compact_interval_ms: interval } }),
    })
    const clock = createFakeClock({ start: 555.25 }), logs: string[] = []
    const flags: boolean[] = [], intervals: Array<[string, number]> = [], recorded: TestMeasurement[] = []
    const forwarded: QueueEvent[] = [], original = (event: QueueEvent) => { forwarded.push(event) }
    const deliveryQueueEvents = { emit: original }
    const postHoldDeps: Pick<PostHoldsModule.PostHoldResolverDeps, 'onEvent' | 'onTiming'> = {}
    let appendTimer: DurableAppendTimer | undefined, saveObserver: ((save: ThreadMemorySave) => void) | undefined
    let compactionObserver: ((compaction: ThreadMemoryModule.ThreadMemoryCompaction) => void) | undefined
    const compactionObservers: Array<typeof compactionObserver> = []
    let created = 0, unrefs = 0, attributionStarts = 0, attributionStops = 0
    const result = expression<() => {
      stop(): Promise<void>; apply(config: PersonaConfig): void; recorder(): TestMeasurements | undefined
      ackObserver(): ((timing: AckTiming) => void) | undefined
    }>(`() => {
      let personaConfig = config, appliedConfig = config;
      let testMeasurements, unsubscribeTestMeasurements, ackTimingObserver;
      ${statements.slice(installAt, branchAt + 1).map(node => node.getText(tree)).join('\n')}
      return { stop: async () => { ${stopCode} }, apply: ${onlyCallProps('createReloadController').get('onApplied')!}, recorder: () => testMeasurements,
        ackObserver: () => ackTimingObserver };
    }`, {
      config, installTestTimerOverrides, configInEffect,
      HOLD_CLOCK: { now: clock.now },
      startStallAttribution: (enabled: boolean, deps: Parameters<typeof startStallAttribution>[1]) => {
        attributionStarts++
        const stop = startStallAttribution(enabled, { ...deps, now: clock.now, cpu: () => ({ user: 0, system: 0 }),
          heap: () => ({ heap_used: 1, heap_total: 2 }), read: () => { throw new Error('unavailable fixture cgroup') },
          timers: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout } })
        return () => { attributionStops++; stop() }
      },
      deliveryPreparation: undefined, sharedStateReporting: undefined,
      deliveryQueue: { setMeasureTimings: (value: boolean) => { flags.push(value) }, startMaintenance: (ms: number) => { intervals.push(['queue', ms]) } },
      threadMemory: {
        startMaintenance: (ms: number) => { intervals.push(['memory', ms]) },
        setSaveObserver: (observer: typeof saveObserver) => { saveObserver = observer },
        setCompactionObserver: (observer: typeof compactionObserver) => { compactionObservers.push(observer); compactionObserver = observer },
      },
      performance: { now: clock.now },
      setDurableAppendTimer: (timer: DurableAppendTimer | undefined) => { appendTimer = timer },
      ackTimingMeasurement, durableAppendMeasurement, threadSaveMeasurement, threadCompactionMeasurement,
      STATE_DIR: root, join, TEST_MEASUREMENTS_FILE_NAME, buildTestMeasurementsStartLine,
      fsPromises: fs.promises, appendFileSync: fs.appendFileSync,
      setTimeout: (callback: () => void, ms: number) => Object.assign(clock.setTimeout(callback, ms), { unref() { unrefs++ } }),
      clearTimeout: clock.clearTimeout, console: { error: (line: string) => { logs.push(line) } },
      deliveryQueueEvents, postHoldDeps,
      queueEventMeasurement: (event: QueueEvent) => { if (throws === 'queue-mapper') throw new Error('observer failed'); return queueEventMeasurement(event) },
      postHoldEventMeasurement: (event: PostHoldsModule.PostHoldEvent) => { if (throws === 'post-mapper') throw new Error('observer failed'); return postHoldEventMeasurement(event) },
      createTestMeasurements: (deps: TestMeasurementsDeps) => {
        created++
        const recorder = createTestMeasurements({ ...deps, monotonicNow: clock.now })
        return { ...recorder, record(entry: TestMeasurement) { if (throws === 'record') throw new Error('observer failed'); recorded.push(entry); recorder.record(entry) } }
      },
    })
    const run = result(); stops.push(run.stop)
    return { ...run, root, config, clock, logs, flags, intervals, recorded, forwarded, deliveryQueueEvents, original, postHoldDeps,
      appendTimer: () => appendTimer, saveObserver: () => saveObserver, compactionObserver: () => compactionObserver, compactionObservers,
      attributionStarts: () => attributionStarts, attributionStops: () => attributionStops,
      created: () => created, unrefs: () => unrefs, path: join(root, TEST_MEASUREMENTS_FILE_NAME) }
  }

  test.each([undefined, false, true].flatMap(measurements => [undefined, false, true].map(timings =>
    [measurements, timings, measurements === true ? 1 : 0] as const)))(
    'attribution follows only the base switch: measurements=%s timings=%s', async (measurements, timings, count) => {
      const h = wired(measurements, undefined, undefined, timings)
      expect(h.attributionStarts()).toBe(count)
      expect(h.clock.pendingCount()).toBe(count)
      expect(testSyncWorkStart()).toBe(count ? h.clock.now() : undefined)
      expect(typeof h.postHoldDeps.onTiming).toBe(count ? 'function' : 'undefined')
      if (count) h.postHoldDeps.onTiming!({ kind: 'post-hold-timing', key: 'alpha', seq: 1, phase: 'evaluate',
        received_mono_ms: 1, due_mono_ms: 3001, at_mono_ms: 3005 })
      expect(h.recorded.filter(r => r.kind === 'post-hold-timing')).toHaveLength(count)
      await h.stop()
      expect(h.attributionStops()).toBe(count)
      expect(h.clock.pendingCount()).toBe(0)
      expect(h.postHoldDeps.onTiming).toBeUndefined()
      expect(testSyncWorkStart()).toBeUndefined()
    })

  test('one strict switch read follows the one start resolution beside test_mcp_drop_endpoint; all measurement effects are in its true branch', () => {
    expect(enabledAt).toBeGreaterThan(installAt)
    expect(branchAt).toBe(enabledAt + 1)
    expect(statements[enabledAt]!.getText(tree)).toBe('const testMeasurementsEnabled = personaConfig.test_measurements === true')
    expect(statements[enabledAt - 1]!.getText(tree)).toBe('if (testMcpDropEnabled) console.error(TEST_MCP_DROP_START_LINE)')
    expect(statements[enabledAt - 2]!.getText(tree)).toBe('const testMcpDropEnabled = personaConfig.test_mcp_drop_endpoint === true')
    expect(indicesOf(/\btest_measurements\b/g, SERVER_CODE)).toHaveLength(1)
    expect(callsOf('reload\\.resolveStart')).toHaveLength(1)
    expect(statements[enabledAt]!.getStart(tree)).toBeGreaterThan(startResolution(SERVER_CODE).assignAt)
    const within = (at: number, node: ts.Node) => { expect(at).toBeGreaterThan(node.getStart(tree)); expect(at).toBeLessThan(node.end) }
    for (const name of ['createTestMeasurements', 'buildTestMeasurementsStartLine', 'queueEventMeasurement', 'postHoldEventMeasurement', 'threadCompactionMeasurement']) {
      expect(importSource(SERVER_CODE, name)).toBe('./test-measurements.ts')
      within(onlyCallOf(name), branch)
      expect(timingsBranch.getText(tree)).not.toContain(`${name}(`)
    }
    within(onlyCallOf('startStallAttribution'), branch)
    expect(timingsBranch.getText(tree)).not.toContain('startStallAttribution(')
    expect(timingsBranch.getText(tree)).not.toContain('postHoldDeps.onTiming')
    // Compactions need only test_measurements, including the startup compactions.
    const compactionCalls = callsOf('threadMemory\\??\\.setCompactionObserver')
    expect(compactionCalls).toHaveLength(2)
    for (const at of compactionCalls) {
      within(at, branch)
      expect(at > timingsBranch.getStart(tree) && at < timingsBranch.end).toBe(false)
    }
    const compactionAt = onlyCallOf('threadMemory\\.setCompactionObserver')
    const binding = ((branch as ts.IfStatement).thenStatement as ts.Block).statements
      .find(node => node.getStart(tree) === compactionAt)
    expect(binding).toBeDefined()
    // The per-event timings need their own switch, read once, strictly, inside the measurement branch.
    expect(timingsBranch).toBeDefined()
    expect(indicesOf(/\btest_measurement_timings\b/g, SERVER_CODE)).toHaveLength(1)
    for (const name of ['ackTimingMeasurement', 'durableAppendMeasurement', 'threadSaveMeasurement']) {
      expect(importSource(SERVER_CODE, name)).toBe('./test-measurements.ts')
      within(onlyCallOf(name), timingsBranch)
    }
    // Each timing observer is installed only in the timings branch; the cleanup clears all three in the measurement branch.
    expect(importSource(SERVER_CODE, 'setDurableAppendTimer')).toBe('./durable-journal.ts')
    for (const name of ['setDurableAppendTimer', 'threadMemory\\??\\.setSaveObserver']) {
      const calls = callsOf(name)
      expect(calls).toHaveLength(2)
      for (const at of calls) within(at, branch)
      expect(calls.filter(at => at > timingsBranch.getStart(tree) && at < timingsBranch.end)).toHaveLength(1)
    }
    // Intake asks for the ack observer at each receipt; only the timings branch sets it, and the cleanup clears it.
    expect(onlyCallProps('createPersonaRouting').get('ackTiming')).toBe('() => ackTimingObserver')
    expect(SERVER_CODE).toMatch(/^let ackTimingObserver: \(\(timing: AckTiming\) => void\) \| undefined$/m)
    const sets = indicesOf(/\backTimingObserver = /g, SERVER_CODE)
    expect(sets).toHaveLength(2)
    for (const at of sets) within(at, branch)
    expect(sets.filter(at => at > timingsBranch.getStart(tree) && at < timingsBranch.end)).toHaveLength(1)
    expect(onlyCallArgs('deliveryQueue\\.setMeasureTimings')).toEqual(['true'])
    expect(onlyCallOf('deliveryQueue\\.setMeasureTimings')).toBeGreaterThan(branch.getStart(tree))
    expect(onlyCallOf('deliveryQueue\\.setMeasureTimings')).toBeLessThan(branch.end)
    for (const factory of ['createDeliveryQueue', 'createThreadMemory']) {
      expect(onlyCallProps(factory).has('measureTimings')).toBe(false)
      expect(onlyCallProps(factory).has('monotonicNow')).toBe(false)
    }
    expect(onlyCallProps('createThreadMemory').get('onEvent')).toBe('event => threadMemoryEvents.emit(event)')
    expect(SERVER_CODE).not.toMatch(/thread-memory-loaded|threadMemoryEventMeasurement/)
    expect(onlyCallProps('createTestMeasurements').get('fs')).toBe('{ appendFile: fsPromises.appendFile, appendFileSync }')
    expect(onlyCallProps('createTestMeasurements').get('path')).toBe('path')
    expect(branch.getText(tree)).toContain('join(STATE_DIR, TEST_MEASUREMENTS_FILE_NAME)')
    // No measurement construction/option can run from the reload callback.
    expect(onlyCallProps('createReloadController').get('onApplied')).not.toMatch(/[Mm]easure|startMaintenance|installTestTimer/)
  })

  test('both maintenance calls follow overrides, after eligibility-aware journal startup and before activation', () => {
    expect(statements.slice(installAt + 1, installAt + 3).map(node => node.getText(tree))).toEqual([
      'deliveryQueue.startMaintenance(testTimers.queueCompactIntervalMs)',
      'threadMemory.startMaintenance(testTimers.queueCompactIntervalMs)',
    ])
    for (const name of ['deliveryQueue', 'threadMemory']) {
      expect(onlyCallArgs(`${name}\\.startMaintenance`)).toEqual(['testTimers.queueCompactIntervalMs'])
      expect(atMainTopLevel(SERVER_CODE, onlyCallOf(`${name}\\.startMaintenance`))).toBe(true)
    }
    const oldSite = statementAt(onlyCallOf('createDeliveryPreparation'))
    const yields: string[] = []
    const visit = (node: ts.Node): void => {
      // Callback bodies are only declared here; the code review separately
      // checks the constructors and resolveStart do not invoke them.
      if (ts.isFunctionLike(node)) return
      if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) yields.push(node.getText(tree))
      ts.forEachChild(node, visit)
    }
    expect(oldSite).toBeLessThan(installAt)
    const activationAt = statementAt(onlyCallOf('threadMemory\\.activate'))
    expect(activationAt).toBeGreaterThan(branchAt)
    statements.slice(installAt, activationAt).forEach(visit)
    expect(yields).toEqual([])
    expect(branch.end).toBeLessThan(onlyCallOf('threadMemory\\.activate'))
    const loop = statements.find(node => ts.isForOfStatement(node) && node.getText(tree).includes(`${START_RECOVERY_STEP}(`))!
    expect(loop.getStart(tree)).toBeGreaterThan(branch.end)
    expect(onlyCallProps('createDeliveryQueue').get('onLoadedAfterStart')).toContain('if (!queueStartRecovered || shuttingDown) return')
    expect(SERVER_CODE).toMatch(/let queueStartRecovered = false/)
    expect(SERVER_CODE.indexOf('queueStartRecovered = true')).toBeGreaterThan(loop.end)
  })

  test.each([undefined, false, true].flatMap(enabled => [undefined, 37].map(interval => ({ enabled, interval }))))(
    'switch=$enabled, interval=$interval: maintenance takes the override or hourly default', async ({ enabled, interval }) => {
      const h = wired(enabled, interval)
      expect(h.intervals).toEqual([['queue', interval ?? QUEUE_COMPACT_INTERVAL_MS], ['memory', interval ?? QUEUE_COMPACT_INTERVAL_MS]])
      await h.stop()
      assertNoLeak(h.logs)
    },
  )

  test.each([undefined, false])('switch=%s: no recorder, flag, observer, file or line at binding or stop, including after reload turns it on', async enabled => {
    const h = wired(enabled)
    expect(h.created()).toBe(0)
    expect(h.recorder()).toBeUndefined()
    expect(h.flags).toEqual([])
    expect(h.deliveryQueueEvents.emit).toBe(h.original)
    expect(h.postHoldDeps.onEvent).toBeUndefined()
    const noNewObservers = () => {
      expect(h.ackObserver()).toBeUndefined()
      expect(h.appendTimer()).toBeUndefined()
      expect(h.saveObserver()).toBeUndefined()
      expect(h.compactionObserver()).toBeUndefined()
      expect(h.compactionObservers).toEqual([])
      expect(h.attributionStarts()).toBe(0)
      expect(h.postHoldDeps.onTiming).toBeUndefined()
    }
    noNewObservers()
    h.apply({ ...h.config, test_measurements: true, test_measurement_timings: true })
    h.deliveryQueueEvents.emit({ type: 'fixed-stored', key: 'reader', seq: 7, storeMs: 4, atMonoMs: 90 })
    noNewObservers()
    await h.stop()
    expect(h.created()).toBe(0)
    expect(h.flags).toEqual([])
    expect(h.deliveryQueueEvents.emit).toBe(h.original)
    expect(h.postHoldDeps.onEvent).toBeUndefined()
    noNewObservers()
    expect(h.logs).toEqual([])
    expect(h.clock.pendingCount()).toBe(0)
    expect(existsSync(h.path)).toBe(false)
    expect(readdirSync(h.root)).toEqual([])
    expect(h.forwarded).toHaveLength(1)
    assertNoLeak(h.logs)
  })

  test.each([undefined, false])('test_measurement_timings=%s with test_measurements on: store and compaction rows are recorded without per-event timing observers, including after reload', async timings => {
    const h = wired(true, undefined, undefined, timings)
    expect(h.created()).toBe(1)
    expect(h.flags).toEqual([true])
    expect(h.postHoldDeps.onEvent).toBeFunction()
    expect(h.postHoldDeps.onTiming).toBeFunction()
    expect(h.attributionStarts()).toBe(1)
    const noTimingObservers = () => {
      expect(h.ackObserver()).toBeUndefined()
      expect(h.appendTimer()).toBeUndefined()
      expect(h.saveObserver()).toBeUndefined()
    }
    noTimingObservers()
    const compactionObserver = h.compactionObserver()
    expect(compactionObserver).toBeFunction()
    expect(h.compactionObservers).toEqual([compactionObserver])
    compactionObserver!({ key: 'reader', startMonoMs: 70.25, writeStartMonoMs: 72, endMonoMs: 75.5, outcome: 'rewritten' })
    h.apply({ ...h.config, test_measurement_timings: true })
    noTimingObservers()
    expect(h.compactionObserver()).toBe(compactionObserver)
    expect(h.compactionObservers).toEqual([compactionObserver])
    compactionObserver!({ key: 'writer', startMonoMs: 76.25, endMonoMs: 77.5, outcome: 'skipped' })
    h.deliveryQueueEvents.emit({ type: 'stored', key: 'reader', seq: 7, store: 'accepted', storeMs: 2, atMonoMs: 80 })
    await h.stop()
    noTimingObservers()
    expect(h.compactionObserver()).toBeUndefined()
    expect(h.compactionObservers).toEqual([compactionObserver, undefined])
    expect(readFileSync(h.path, 'utf8').trim().split('\n').map(line => JSON.parse(line))).toEqual([
      { v: 1, kind: 'thread-compaction', at_mono_ms: 75.5, key: 'reader', start_mono_ms: 70.25, write_start_mono_ms: 72, end_mono_ms: 75.5, outcome: 'rewritten' },
      { v: 1, kind: 'thread-compaction', at_mono_ms: 77.5, key: 'writer', start_mono_ms: 76.25, end_mono_ms: 77.5, outcome: 'skipped' },
      { v: 1, kind: 'store', key: 'reader', seq: 7, store: 'accepted', store_ms: 2, at_mono_ms: 80 },
    ])
    assertNoLeak({ logs: h.logs, file: writtenFile(h.path) })
  })

  test('enabled: timed queue facts and saved Post Holds reach the file, timer is unref\'d, reload keeps the observer, stop detaches it', async () => {
    const h = wired(true, undefined, undefined, true)
    expect(h.created()).toBe(1)
    expect(h.flags).toEqual([true])
    expect(h.logs).toEqual([buildTestMeasurementsStartLine(h.path)])
    expect(h.deliveryQueueEvents.emit).not.toBe(h.original)
    expect(h.postHoldDeps.onEvent).toBeFunction()
    const events: QueueEvent[] = [
      { type: 'stored', key: 'reader', seq: 7, store: 'accepted', storeMs: 2, atMonoMs: 80 },
      { type: 'fixed-stored', key: 'reader', seq: 7, storeMs: 4, atMonoMs: 90 },
      { type: 'holds-resolved', key: 'reader', resolutions: [{ seq: 8, outcome: 'released', at: 999 }], storeMs: 3, atMonoMs: 100 },
      { type: 'stored', key: 'reader' },
    ]
    events.forEach(event => h.deliveryQueueEvents.emit(event))
    const observer = h.postHoldDeps.onEvent
    const compactionObserver = h.compactionObserver()
    expect(compactionObserver).toBeFunction()
    h.apply({ ...h.config, test_measurements: false, test_measurement_timings: false })
    expect(h.postHoldDeps.onEvent).toBe(observer)
    expect(h.compactionObserver()).toBe(compactionObserver)
    expect(h.compactionObservers).toEqual([compactionObserver])
    h.postHoldDeps.onEvent!({ kind: 'post-hold-resolved', key: 'reader', seq: 8, outcome: 'released', cause: 'restart' })
    // The new observers: the routing ack hook, the journal timer (on performance.now, the recorder's clock) and the Thread Memory save observer.
    expect(h.ackObserver()).toBeFunction()
    expect(h.appendTimer()!.now()).toBe(555.25)
    h.ackObserver()!({ keys: ['reader'], ts: '1730000000.000100', targets: [{ key: 'reader', seq: 7 }], outcome: 'acked', receiveToAckMs: 5, ackCallMs: 1, atMonoMs: 110 })
    h.appendTimer()!.record({ dir: join(h.root, 'queue'), path: join(h.root, 'queue', 'reader.jsonl'), records: 3, bytes: 300, appendMs: 9, fileFsyncMs: 6, dirFsyncMs: 2, fsyncs: 2, atMonoMs: 120 })
    h.appendTimer()!.record({ dir: join(h.root, 'queue'), path: join(h.root, 'queue', 'reader.unreadable'), records: 1, bytes: 10, appendMs: 1, fileFsyncMs: 1, dirFsyncMs: 0, fsyncs: 2, atMonoMs: 121 })
    h.saveObserver()!({ key: 'reader', records: 2, joins: 1, intents: 1, outcomes: 0 })
    compactionObserver!({ key: 'reader', startMonoMs: 122.25, writeStartMonoMs: 123, endMonoMs: 124.5, outcome: 'rewritten' })
    expect(h.unrefs()).toBe(1)
    expect(h.forwarded).toEqual(events)
    expect(h.recorded).toHaveLength(8)
    await h.stop()
    const records = readFileSync(h.path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(records).toEqual([
      { v: 1, kind: 'store', key: 'reader', seq: 7, store: 'accepted', store_ms: 2, at_mono_ms: 80 },
      { v: 1, kind: 'store', key: 'reader', seq: 7, store: 'fixed', store_ms: 4, at_mono_ms: 90 },
      { v: 1, kind: 'resolution-store', key: 'reader', seqs: [8], store_ms: 3, at_mono_ms: 100 },
      { v: 1, kind: 'post-hold-resolved', key: 'reader', seq: 8, outcome: 'released', cause: 'restart', at_mono_ms: 555.25 },
      { v: 1, kind: 'ack', at_mono_ms: 110, keys: ['reader'], ts: '1730000000.000100', targets: [{ key: 'reader', seq: 7 }], outcome: 'acked', receive_to_ack_ms: 5, ack_call_ms: 1 },
      { v: 1, kind: 'append', at_mono_ms: 120, journal: 'queue', key: 'reader', records: 3, bytes: 300, append_ms: 9, file_fsync_ms: 6, dir_fsync_ms: 2, fsyncs: 2 },
      { v: 1, kind: 'thread-save', at_mono_ms: 555.25, key: 'reader', records: 2, joins: 1, intents: 1, outcomes: 0 },
      { v: 1, kind: 'thread-compaction', at_mono_ms: 124.5, key: 'reader', start_mono_ms: 122.25, write_start_mono_ms: 123, end_mono_ms: 124.5, outcome: 'rewritten' },
    ])
    expect(h.clock.pendingCount()).toBe(0)
    expect(h.deliveryQueueEvents.emit).toBe(h.original)
    expect(h.postHoldDeps.onEvent).toBeUndefined()
    expect(h.ackObserver()).toBeUndefined()
    expect(h.appendTimer()).toBeUndefined()
    expect(h.saveObserver()).toBeUndefined()
    expect(h.compactionObserver()).toBeUndefined()
    expect(h.compactionObservers).toEqual([compactionObserver, undefined])
    expect(h.created()).toBe(1)
    assertNoLeak({ logs: h.logs, file: writtenFile(h.path) })
  })

  test.each(['record', 'queue-mapper', 'post-mapper'] as const)('a throwing %s observer cannot escape or suppress ordinary queue reporting', async throws => {
    const h = wired(true, undefined, throws)
    const event: QueueEvent = { type: 'stored', key: 'reader', seq: 1, store: 'accepted', storeMs: 2, atMonoMs: 3 }
    expect(() => h.deliveryQueueEvents.emit(event)).not.toThrow()
    expect(h.forwarded).toEqual([event])
    expect(() => h.postHoldDeps.onEvent!({ kind: 'post-hold-resolved', key: 'reader', seq: 1, outcome: 'released', cause: 'timer', heldMs: 9 })).not.toThrow()
    // Both observers are synchronous and contain no await or return of a
    // recorder promise into intake/store/ack/resolution. Those flows themselves
    // remain covered by their production-module suites, not this slice.
    expect(branch.getText(tree)).not.toMatch(/\bawait\b/)
    await h.stop()
    assertNoLeak({ logs: h.logs, ...(existsSync(h.path) ? { file: writtenFile(h.path) } : {}) })
  })

  test('recorder stop follows both resolvers, queue drain and Thread Memory/seal stops, then detaches the observers', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const stop = onlyCallOf('testMeasurements\\.stop'), detach = onlyCallOf('unsubscribeTestMeasurements\\?\\.')
    expect(stop).toBeGreaterThan(start)
    expect(detach).toBeLessThan(end)
    for (const name of ['memoryHolds', 'postHolds', 'deliveryQueue', 'threadMemory', 'threadMemorySeal']) {
      expect(onlyCallOf(`${name}\\?\\.stop`)).toBeLessThan(stop)
    }
    expect(onlyCallOf('threadMemoryRetries\\?\\.stopSeal')).toBeLessThan(stop)
    expect(SERVER_CODE.slice(stopStatement.getStart(tree), detach).trim()).toBe('if (testMeasurements) await testMeasurements.stop()')
    expect(detach).toBeLessThan(exitStatement.getStart(tree))
    const cleanup: string[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.left.getText(tree) === 'unsubscribeTestMeasurements') cleanup.push(node.right.getText(tree))
      ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(cleanup).toEqual([`() => {
      stopAttribution(); delete postHoldDeps.onTiming
      deliveryQueueEvents.emit = emit; delete postHoldDeps.onEvent; ackTimingObserver = undefined
      setDurableAppendTimer(undefined); threadMemory?.setSaveObserver(undefined)
      threadMemory?.setCompactionObserver(undefined)
    }`])
  })

  test.each([undefined, false, true])('shutdown switch=%s: disabled adds no yield; enabled waits before detach and exit', async enabled => {
    const h = wired(enabled), order: string[] = []
    const gate = Promise.withResolvers<void>()
    const recorder = h.recorder()
    // Execute the actual measurement shutdown statement and detach, followed
    // by the actual exit statement as a marker. Unrelated shutdown drains are
    // omitted here; their relative order is pinned above.
    const stop = expression<() => Promise<void>>(`async () => {
      ${stopCode}
      ${exitStatement.getText(tree)}
    }`, {
      testMeasurements: recorder && { stop: () => { order.push('stop'); return gate.promise } },
      unsubscribeTestMeasurements: () => { order.push('detach') },
      process: { exit: (code: number) => { order.push(`exit:${code}`) } }, exitCode: 0,
    })
    const stopped = stop()
    try {
      if (enabled) {
        expect(order).toEqual(['stop'])
        await h.clock.flush()
        expect(order).toEqual(['stop'])
      } else {
        // Check before yielding even one microtask: awaiting an absent recorder
        // would postpone these effects and change production's disabled path.
        expect(order).toEqual(['detach', 'exit:0'])
      }
    } finally { gate.resolve(); await stopped }
    expect(order).toEqual(enabled ? ['stop', 'detach', 'exit:0'] : ['detach', 'exit:0'])
    await h.stop()
  })
})

describe('production refusal reporting and eligibility wiring', () => {
  test('main reports once after resolving the applied config, outside retries and before serving, through its actual log and startup-error sinks', () => {
    const at = onlyCallOf('reportRefusedPersonas')
    const { loaded, assignAt, bringUpAt } = startResolution(SERVER_CODE)
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(assignAt)
    for (const later of [bringUpAt, onlyCallOf('createPersonaConnectionManager'), onlyCallOf('startPermissionPoller'), onlyCallOf('Bun\\.serve')]) {
      expect(at).toBeLessThan(later)
    }
    expect(importSource(SERVER_CODE, 'reportRefusedPersonas')).toBe('./persona-start.ts')
    expect(importSource(SERVER_CODE, 'recordStartupError')).toBe('./startup-errors.ts')
    const args = onlyCallArgs('reportRefusedPersonas')
    expect(args).toHaveLength(3)
    expect([args[0], args[2]]).toEqual([`${loaded}.personas`, 'recordStartupError'])
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const main = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'main') as ts.FunctionDeclaration
    const reports = main.body!.statements.filter(node => ts.isExpressionStatement(node) &&
      ts.isCallExpression(node.expression) && node.expression.expression.getText(tree) === 'reportRefusedPersonas')
    expect(reports).toHaveLength(1)

    const root = mkdtempSync(join(tmpdir(), 'wired-refusal-report-'))
    try {
      const original = makeMultiPersonaConfig([{ name: 'alpha' }, { name: 'bravo' }, { name: 'charlie' }], root)
      const config: PersonaConfig = { ...original, personas: [refusePersona(original.personas[0]!), original.personas[1]!, refusePersona(original.personas[2]!, 'unsupported')] }
      const messages = config.personas.filter(isRefusedPersona).map(persona => persona.refusal.message)
      const normalLog = join(root, 'server.log')
      const normalCalls: unknown[][] = [], writes: Array<[string, string]> = []
      const invoke = expression<(config: PersonaConfig) => void>(`(${loaded}) => { ${reports[0]!.getText(tree)} }`, {
        reportRefusedPersonas,
        console: { error: (...values: unknown[]) => {
          normalCalls.push(values)
          fs.appendFileSync(normalLog, values.map(String).join(' ') + '\n')
        } },
        recordStartupError: (kind: string, message: string) => {
          writes.push([kind, message])
          recordStartupError(kind, message, undefined, { logDir: root })
        },
      })
      invoke(config)
      expect(normalCalls).toEqual(messages.map(message => [personaAgentRefusedLogLine(message)]))
      expect(readFileSync(normalLog, 'utf8').trimEnd().split('\n')).toEqual(messages.map(personaAgentRefusedLogLine))
      expect(writes).toEqual(messages.map(message => [PERSONA_AGENT_REFUSED, message]))
      const entries = readStartupEntries(root)
      expect(entries).toEqual(messages.map(text => ({ classLabel: PERSONA_AGENT_REFUSED, text })))
      assertNoLeak({ config, normalCalls, writes, entries, files: writtenFile(root) })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  test('installed session, queue, poller and connection guards read the mutable full configuration despite stale up facts', () => {
    const install = onlyCallOf('setPersonaEligibilityQuery')
    const args = onlyCallArgs('setPersonaEligibilityQuery')
    expect(args).toHaveLength(1)
    expect(atMainTopLevel(SERVER_CODE, install)).toBe(true)
    expect(importSource(SERVER_CODE, 'setPersonaEligibilityQuery')).toBe('./session-manager.ts')
    expect(install).toBeGreaterThan(startResolution(SERVER_CODE).assignAt)
    expect(install).toBeLessThan(onlyCallOf('threadMemory\\.readAtStart'))
    expect(onlyCallProps('createDeliveryQueue').get('canMaintain')).toBe('threadMemoryWorkAllowed')
    const queue = sourceCallback('createDeliveryQueue', 'canMaintain')
    const poller = sourceCallback('startPermissionPoller', 'isPersonaEligible')
    const connection = sourceCallback('createPersonaConnectionManager', 'isEligible')
    const holder = expression<() => {
      set(config: PersonaConfig): void
      queries: Record<string, (key: string) => boolean>
    }>(`() => {
      let personaConfig;
      const shuttingDown = false;
      const personaEpisodes = { isClosed: () => false, teardownWindowState: () => 'none' };
      const connectionView = { status: () => ({ state: 'up', identity: { botUserId: 'U0BOTUSER1', botId: 'B0BOTID001' } }) };
      const bringUps = { isUp: () => true, isApplied: key => personaConfig?.personas.some(persona => persona.key === key) ?? false };
      ${serverFunction('getAppliedPersona')}
      ${serverFunction('threadMemoryEligible')}
      ${serverFunction('threadMemoryWorkAllowed')}
      return {
        set(config) { personaConfig = config },
        queries: { session: (${args[0]}), queue: (${queue}), poller: (${poller}), connection: (${connection}), up: (${serverInitializer('isPersonaUp')}) }
      };
    }`, { createPersonaUpPredicate, personaServiceEligibility })()
    const root = mkdtempSync(join(tmpdir(), 'wired-refusal-eligibility-'))
    try {
      const config = makeMultiPersonaConfig([{ name: 'alpha' }, { name: 'bravo' }], root)
      const [a, b] = config.personas
      holder.set(config)
      for (const [name, query] of Object.entries(holder.queries)) expect([name, query(a!.key), query(b!.key)]).toEqual([name, true, true])
      const refused: PersonaConfig = { ...config, personas: [refusePersona(a!), b!] }
      holder.set(refused)
      for (const [name, query] of Object.entries(holder.queries)) expect([name, query(a!.key), query(b!.key)]).toEqual([name, false, true])
      assertNoLeak(refused)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

describe('delivery ownership wiring', () => {
  test('main uses the exported input-hold factory callback for startup, submission preparation and client access', () => {
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const factory = tree.statements.filter(ts.isFunctionDeclaration).filter(node => node.name?.text === 'createInputHoldLoader')
    expect(factory).toHaveLength(1)
    expect(factory[0]!.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)).toBe(true)
    const main = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'main') as ts.FunctionDeclaration
    const built = main.body!.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
      .filter(node => node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(tree) === 'createInputHoldLoader')
    expect(built).toHaveLength(1)
    const callback = built[0]!.name.getText(tree)
    expect(Object.fromEntries(objectProperties((built[0]!.initializer as ts.CallExpression).arguments[0]!.getText(tree)))).toEqual({
      getAppliedPersona: 'getAppliedPersona', inputHolds: 'inputHolds', deliveryQueue: 'deliveryQueue!', deliveryLifecycle: 'deliveryLifecycle', noticeEpisodes: 'noticeEpisodes',
    })
    expect(main.body!.statements.filter(ts.isForOfStatement).map(node => node.getText(tree)))
      .toContain(`for (const persona of personaConfig.personas.filter(isSupportedPersona)) ${callback}(persona.key)`)
    const submission = callsOf('setSubmissionInputServices').filter(insideMain)
    expect(submission).toHaveLength(1)
    expect(objectProperties(callArguments(SERVER_CODE, submission[0]!)).get('prepare')).toBe(callback)
    expect(onlyCallProps('createDeliveryEngines').get('clientFor')).toBe(`key => { ${callback}(key); return deliveryClients!.clientFor(key) }`)
    expect(callsOf(callback)).toHaveLength(2)
  })

  test.each(['text-intent', 'text-ready', 'enter-intent', 'uncertain', 'malformed'] as const)(
    'the imported loader preserves refused %s hold bytes and clears a supported peer once', async step => {
      const root = mkdtempSync(join(tmpdir(), 'refused-input-hold-'))
      const life = createDeliveryLifecycle({}), queue = await makeQueue(root)
      const config: PersonaConfig = makeMultiPersonaConfig([{ name: 'refused' }, { name: 'peer' }], root)
      const [p, peer] = config.personas.map(persona => persona.key) as [string, string]
      const disk = await makeInputHoldFixture(root)
      const holds = disk.fresh(), reads = spyOn(holds, 'load'), clears = spyOn(holds, 'clear')
      try {
        let peerRevision = 0
        for (const key of [p, peer]) {
          disk.store.load(key)
          const binding = inputBinding({ instanceId: personaInstanceId(key) })
          const initial = key === p && step === 'uncertain'
            ? disk.store.markUncertain(key, binding, 'submission_unconfirmed', { seq: 1, part: 1, attempt: 1 })
            : disk.store.begin(key, binding)
          expect(initial.ok).toBe(true)
          if (!initial.ok) throw new Error(initial.code)
          if (key === peer) peerRevision = initial.value.revision
          if (key === p && (step === 'text-ready' || step === 'enter-intent')) expect(disk.store.advance(key, initial.value.revision, step).ok).toBe(true)
        }
        if (step === 'uncertain') {
          expect((await queue.accept(p, slackInput())).status).toBe('accepted')
          await queue.append(p, { v: 1, kind: 'fixed', seq: 1, parts: ['confirmed part'] })
          await queue.append(p, sentRecord())
          await queue.append(p, deliveredRecord(1, Date.now()))
          expect(queue.item(p, 1)?.delivered).toBe(true)
        }
        if (step === 'malformed') fs.writeFileSync(disk.store.path(p), '{broken\n')
        const before = readFileSync(disk.store.path(p))
        const persona = config.personas[0]!
        if (!isSupportedPersona(persona)) throw new Error('fixture requires supported input before refusal')
        config.personas[0] = refusedPersona(persona)
        const notices: unknown[][] = []
        const load = createInputHoldLoader({
          getAppliedPersona: key => { const candidate = config.personas.find(value => value.key === key); return candidate && isSupportedPersona(candidate) ? candidate : undefined },
          inputHolds: holds, deliveryQueue: queue, deliveryLifecycle: life,
          noticeEpisodes: { begin: (...args) => { notices.push(args); return 'begun' }, post: (...args) => { notices.push(args); return true } },
        })
        expect([reads.mock.calls, clears.mock.calls]).toEqual([[], []])
        load(p); load(peer); load(p); load(peer)
        expect(reads.mock.calls).toEqual([[peer]])
        expect(clears.mock.calls).toEqual([[peer, peerRevision]])
        expect(readFileSync(holds.path(p))).toEqual(before)
        expect(existsSync(holds.path(peer))).toBe(false)
        expect(notices).toEqual([])
        for (const key of [p, peer]) {
          expect(life.inputHeld(key)).toBe(false)
          expect(life.reconnectInput(key)).toBeUndefined()
        }
        assertNoLeak([notices, writtenFile(root)])
      } finally {
        reads.mockRestore(); clears.mockRestore()
        await life.stop(); await queue.stop(); rmSync(root, { recursive: true, force: true })
      }
    },
  )

  function inputHoldLoader(bindings: Record<string, unknown>): (key: string) => void {
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const holders: ts.VariableDeclaration[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'loadInputHold') holders.push(node)
      ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(holders).toHaveLength(1)
    return expression(holders[0]!.initializer!.getText(tree), bindings)
  }

  test.each(['text-intent', 'enter-intent', 'text-ready', 'uncertain', 'delivered'] as const)('a refused persona preserves its saved %s bytes through the startup loop and later loadInputHold calls', async step => {
    const root = mkdtempSync(join(tmpdir(), 'refused-startup-input-hold-'))
    const life = createDeliveryLifecycle({}), calls: unknown[] = [], loadedInputKeys = new Set<string>()
    let queue: DeliveryQueue | undefined
    try {
      queue = await makeQueue(root)
      const disk = await makeInputHoldFixture(root)
      for (const key of ['alpha', 'bravo']) {
        disk.store.load(key)
        const initial = step === 'delivered' && key === 'alpha'
          ? disk.store.markUncertain(key, inputBinding(), 'submission_unconfirmed', { seq: 1, part: 1, attempt: 1 })
          : disk.store.begin(key, inputBinding({ instanceId: personaInstanceId(key) }))
        expect(initial.ok).toBe(true)
        if (!initial.ok) throw new Error(initial.code)
        if (key === 'alpha' && step !== 'text-intent' && step !== 'delivered') {
          expect(disk.store.advance(key, initial.value.revision, step, step === 'uncertain' ? 'submission_unconfirmed' : undefined).ok).toBe(true)
        }
      }
      if (step === 'delivered') {
        expect((await queue.accept('alpha', slackInput())).status).toBe('accepted')
        await queue.append('alpha', { v: 1, kind: 'fixed', seq: 1, parts: ['already delivered'] })
        await queue.append('alpha', sentRecord())
        await queue.append('alpha', deliveredRecord(1, Date.now()))
      }
      const inputHolds = disk.fresh()
      const bytes = readFileSync(inputHolds.path('alpha'))
      const read = disk.io.read, remove = disk.io.remove
      const reads: string[] = [], removes: string[] = []
      disk.io.read = path => { reads.push(path); return read(path) }
      disk.io.remove = path => { removes.push(path); return remove(path) }
      const config = makeMultiPersonaConfig([{ name: 'alpha' }, { name: 'bravo' }], root)
      const personaConfig: PersonaConfig = { ...config, personas: [refusePersona(config.personas[0]!), config.personas[1]!] }
      const load = inputHoldLoader({
        loadedInputKeys, inputHolds, deliveryLifecycle: life, clearDeliveredInputHold, deliveryQueue: queue,
        noticeEpisodes: { begin: (...args: unknown[]) => calls.push(args), post: (...args: unknown[]) => calls.push(args) },
        getAppliedPersona: (key: string) => personaConfig.personas.find(persona => persona.key === key && isSupportedPersona(persona)),
        buildAdInputHoldNotice,
      })
      // Execute the actual startup loop, recording entry separately from the
      // callback's guard so removing either fence is detected independently.
      const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
      const main = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'main') as ts.FunctionDeclaration
      const callback = constOf('createInputHoldLoader')
      const loops = main.body!.statements.filter(node => ts.isForOfStatement(node) && node.statement.getText(tree).includes(`${callback}(`))
      expect(loops).toHaveLength(1)
      const entered: string[] = []
      const startup = expression<() => void>(`() => { ${loops[0]!.getText(tree)} }`, {
        personaConfig, [callback]: (key: string) => { entered.push(key); load(key) },
      })
      startup()
      expect(entered).toEqual(['bravo'])
      expect(existsSync(inputHolds.path('bravo'))).toBe(false)
      expect(readFileSync(inputHolds.path('alpha'))).toEqual(bytes)
      load('alpha'); load('alpha')
      expect(readFileSync(inputHolds.path('alpha'))).toEqual(bytes)
      expect(reads).toEqual([`${inputHolds.path('bravo')}.released`, inputHolds.path('bravo')])
      expect(removes).toEqual([inputHolds.path('bravo')])
      expect(loadedInputKeys).toEqual(new Set(['bravo']))
      expect([life.inputHeld('alpha'), life.reconnectInput('alpha'), calls]).toEqual([false, undefined, []])
      assertNoLeak([calls, writtenFile(root)])
    } finally { await life.stop(); await queue?.stop(); rmSync(root, { recursive: true, force: true }) }
  })

  test.each(['text-intent', 'text-ready', 'enter-intent', 'uncertain', 'blocked', 'delivered', 'delivered-part'] as const)('startup input %s holds only uncertainty or invalid storage', async step => {
    const root = mkdtempSync(join(tmpdir(), 'startup-input-hold-'))
    const life = createDeliveryLifecycle({}), calls: unknown[] = []
    const persona = makeMultiPersonaConfig([{ name: 'alpha' }], root).personas[0]!
    let deliveryQueue: Awaited<ReturnType<typeof makeQueue>> | undefined
    try {
      deliveryQueue = await makeQueue(root)
      const disk = await makeInputHoldFixture(root)
      disk.store.load('alpha')
      const delivered = step === 'delivered' || step === 'delivered-part'
      const initial = delivered
        ? disk.store.markUncertain('alpha', inputBinding(), 'submission_unconfirmed', { seq: 1, part: 1, attempt: 1 })
        : disk.store.begin('alpha', inputBinding())
      expect(initial.ok).toBe(true)
      if (!initial.ok) throw new Error(initial.code)
      if (step === 'blocked') disk.faults.read = true
      else if (delivered) {
        expect((await deliveryQueue.accept('alpha', slackInput())).status).toBe('accepted')
        await deliveryQueue.append('alpha', { v: 1, kind: 'fixed', seq: 1, parts: step === 'delivered' ? ['already receipted'] : ['already receipted', 'next part'] })
        await deliveryQueue.append('alpha', sentRecord())
        await deliveryQueue.append('alpha', step === 'delivered' ? deliveredRecord(1, Date.now()) : deliveredRecord())
        expect(deliveryQueue.item('alpha', 1)?.records.some(r => r.kind === 'delivered' && r.part === 1)).toBe(true)
        await deliveryQueue.stop()
        deliveryQueue = await makeQueue(root)
        // Startup compaction removes a fully delivered item, while a delivered
        // part remains in the journal when another part is still open.
        if (step === 'delivered') expect(deliveryQueue.item('alpha', 1)).toBeUndefined()
        else expect(deliveryQueue.item('alpha', 1)?.records.some(r => r.kind === 'delivered' && r.part === 1)).toBe(true)
        expect(disk.fresh().load('alpha')).toMatchObject({ kind: 'record', record: { step: 'uncertain', delivery: { seq: 1, part: 1, attempt: 1 } } })
      } else if (step !== 'text-intent') expect(disk.store.advance('alpha', initial.value.revision, step, step === 'uncertain' ? 'submission_unconfirmed' : undefined).ok).toBe(true)
      const inputHolds = disk.fresh()
      const reads: string[] = []
      const load = createInputHoldLoader({
        inputHolds: { ...inputHolds, load: key => { reads.push(key); return inputHolds.load(key) } }, deliveryLifecycle: life, deliveryQueue,
        noticeEpisodes: { begin: (...args) => { calls.push(args); return 'begun' }, post: (...args) => { calls.push(args); return true } },
        getAppliedPersona: key => key === persona.key ? persona : undefined,
      })
      load('alpha'); load('alpha')
      const held = step === 'uncertain' || step === 'blocked'
      expect(life.inputHeld('alpha')).toBe(held)
      expect(reads).toEqual(['alpha'])
      expect(calls).toEqual(held ? [['alpha', 'ad-input-unconfirmed'], ['alpha', 'ad-input-unconfirmed', buildAdInputHoldNotice(persona, inputHolds.path('alpha'))]] : [])
      expect(life.reconnectInput('alpha')).toEqual(step === 'text-ready' ? { session: inputBinding().sessionId, launchStartedAt: inputBinding().launchStartedAt } : undefined)
      if (delivered || step === 'text-intent' || step === 'enter-intent') {
        expect(existsSync(inputHolds.path('alpha'))).toBe(false)
        expect(disk.fresh().load('alpha')).toEqual({ kind: 'clear' })
      }
      assertNoLeak([calls, writtenFile(root)])
    } finally { await life.stop(); await deliveryQueue?.stop(); rmSync(root, { recursive: true, force: true }) }
  })

  test.each(['expired', 'different-attempt', 'withdrawn', 'refused', 'durability-pending', 'writer-blocked'] as const)('startup keeps the uncertain hold with %s completion evidence', async fault => {
    const root = mkdtempSync(join(tmpdir(), 'startup-completion-evidence-'))
    const clock = createFakeClock({ start: Date.parse('2026-11-20T02:00:00Z') })
    const life = createDeliveryLifecycle({ clock }), calls: unknown[] = []
    const io = threadFsControls(root)
    let queue: Awaited<ReturnType<typeof makeQueue>> | undefined
    try {
      queue = await makeQueue(root, { now: clock.now, fs: io.fs })
      const disk = await makeInputHoldFixture(root, clock.now)
      disk.store.load('alpha')
      expect(disk.store.markUncertain('alpha', inputBinding(), 'submission_unconfirmed', { seq: 1, part: 1, attempt: 1 }).ok).toBe(true)
      expect((await queue.accept('alpha', fault === 'withdrawn' ? reactionInput() : slackInput())).status).toBe('accepted')
      if (fault !== 'withdrawn') await queue.append('alpha', { v: 1, kind: 'fixed', seq: 1, parts: ['completed item'] })
      if (fault !== 'different-attempt' && fault !== 'withdrawn') await queue.append('alpha', sentRecord())
      if (fault === 'refused') await queue.append('alpha', refusedRecord(1, 1, clock.now()))
      if (fault === 'different-attempt' || fault === 'refused') await queue.append('alpha', sentRecord(1, 2))
      if (fault === 'withdrawn') await queue.append('alpha', { v: 1, kind: 'withdrawn', seq: 1, at: clock.now(), reason: 'conversation-unknown' })
      else await queue.append('alpha', deliveredRecord(1, fault === 'expired' ? clock.now() - REPLY_REMINDER_KEEP_MS - 1 : clock.now()))
      await queue.stop()
      if (fault === 'durability-pending') {
        fs.appendFileSync(queuePath(root), '{"v":1,"kind":"accepted","seq":3,')
        io.fail('openSync', 'alpha', { match: path => path.endsWith('.tmp') })
      }
      queue = await makeQueue(root, { now: clock.now, fs: io.fs })
      if (fault !== 'durability-pending') expect(queue.item('alpha', 1)).toBeUndefined()
      if (fault === 'writer-blocked') {
        const accepted = await queue.accept('alpha', injectedInput({ text: 'later item' }))
        expect(accepted.status).toBe('accepted')
        if (accepted.status === 'failed') throw new Error('fixture acceptance failed')
        io.fail('fsync', 'alpha', { match: path => path === queuePath(root) })
        await expectRejectionToThrow(queue.append('alpha', sentRecord(accepted.seq)), 'fixture fsync refused')
      }
      const unsafe = fault === 'durability-pending' || fault === 'writer-blocked'
      expect(queue.isWritable!('alpha')).toBe(!unsafe)
      expect(queue.durabilityPending!('alpha')).toBe(fault === 'durability-pending')
      const reminders = queue.replyReminderItems('alpha')
      if (fault === 'expired' || fault === 'withdrawn') expect(reminders).toEqual([])
      else expect(reminders).toMatchObject([{ seq: 1, delivery_attempts: fault === 'different-attempt' || fault === 'refused' ? [2] : [1] }])
      const holds = disk.fresh()
      const persona = makeMultiPersonaConfig([{ name: 'alpha' }], root).personas[0]!
      const reads: string[] = []
      const load = createInputHoldLoader({
        inputHolds: { ...holds, load: key => { reads.push(key); return holds.load(key) } }, deliveryQueue: queue, deliveryLifecycle: life,
        noticeEpisodes: { begin: (...args) => { calls.push(args); return 'begun' }, post: (...args) => { calls.push(args); return true } },
        getAppliedPersona: key => key === persona.key ? persona : undefined,
      })
      load('alpha'); load('alpha')
      expect(reads).toEqual(['alpha'])
      expect(life.inputHeld('alpha')).toBe(true)
      expect(calls).toEqual([['alpha', 'ad-input-unconfirmed'], ['alpha', 'ad-input-unconfirmed', buildAdInputHoldNotice(persona, holds.path('alpha'))]])
      expect(holds.get('alpha')).toMatchObject({ kind: 'record', record: { step: 'uncertain', delivery: { seq: 1, part: 1, attempt: 1 } } })
      expect(disk.fresh().load('alpha')).toEqual(holds.get('alpha'))
      expect(existsSync(holds.path('alpha'))).toBe(true)
      expect(life.reconnectInput('alpha')).toBeUndefined()
      expect(clock.pending()).toEqual([])
      assertNoLeak([calls, reminders, writtenFile(root)])
    } finally { await life.stop(); await queue?.stop(); rmSync(root, { recursive: true, force: true }) }
  })

  test('main installs the same lifecycle in the session manager and engines before the start bring-up', () => {
    const built = onlyCallOf('createDeliveryLifecycle')
    const engines = onlyCallOf('createDeliveryEngines')
    const installed = callsOf('setDeliveryLifecycle').filter(insideMain)
    expect(installed).toHaveLength(1)
    expect(callArguments(SERVER_CODE, installed[0]!).trim()).toBe('deliveryLifecycle')
    expect(onlyCallProps('createDeliveryEngines').get('lifecycle')).toBe('deliveryLifecycle')
    expect(installed[0]).toBeGreaterThan(built)
    expect(installed[0]).toBeLessThan(engines)
    expect(engines).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    // These are unconditional main statements, including with health checks
    // disabled. The lifecycle's timer, rather than a health tick, retries.
    for (const at of [built, installed[0]!, engines]) expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
  })

  test('delivery uses independent configured clients through outage wrapping, with the same latch and held guards', () => {
    expect(onlyCallArgs('createDeliveryClientFactory')).toEqual(['agentDirectorCallTimeoutMsOf(personaConfig)'])
    const engine = onlyCallProps('createDeliveryEngines')
    expect(engine.get('clientFor')).toBe('key => { prepareInputHold(key); return deliveryClients!.clientFor(key) }')
    expect(engine.get('call')).toContain('withOutageDetection(key, undefined, verb, c => run(c), { client: client as Client, isShuttingDown: () => shuttingDown || current?.() === false, armsNothing:')
    expect(engine.get('isLatched')).toBe('key => conflictLatch.isLatched(key)')
    expect(engine.get('isHeld')).toContain('invalidFlagsHold.isHeld(key)')
    for (const [hook, handler] of [
      ['onKeyError', 'handleDeliveryKeyError'],
      ['onReadError', 'handleDeliveryReadError'],
    ]) {
      expect(engine.get(hook!)).toBe(handler)
      expect(importSource(SERVER_CODE, handler!)).toBe('./session-manager.ts')
    }
    expect(engine.get('onRow')).toBe('(key, row, observation) => { const held = applyDeliveryOwnRowRead(key, row, observation) if (!held && ownRowRetryReadGoes(key)) void replyReminders?.observe(key, row) return held }')
    expect(importSource(SERVER_CODE, 'applyDeliveryOwnRowRead')).toBe('./session-manager.ts')
    expect(engine.get('prepare')).toContain('deliveryPreparation!.owns(key, item.accepted.seq)')
    const [shutdownStart, shutdownEnd] = shutdownBody(SERVER_CODE)
    const stopping = SERVER_CODE.slice(shutdownStart, shutdownEnd)
    expect(stopping).toContain('deliveryEngines?.stop()')
    expect(stopping).toContain('await deliveryClients?.close()')
    expect(stopping.indexOf('deliveryEngines?.stop()')).toBeLessThan(stopping.indexOf('await deliveryClients?.close()'))
  })

  test('deferred reconnects use the guarded adapter without a second prompt notice and run in the persona client scope', () => {
    const adapters = indicesOf(new RegExp(`(?<![\\w.$]|function\\s+)${RECONNECT_ADAPTER}\\s*\\(`, 'g'), SERVER_CODE)
    const deferred = adapters.find(at => at !== onlyReconnectAdapterBuild())!
    expect(splitTopLevel(callArguments(SERVER_CODE, deferred))).toEqual(['getAppliedPersona', 'key => conflictLatch.isLatched(key)', 'getAppliedPersona', '{ noNotice: true }'])
    const reconnect = onlyCallProps('createDeliveryEngines').get('reconnect')!
    expect(reconnect).toContain('deliveryScope.run(key, client as Client, beforeCall, async () =>')
    expect(reconnect).toContain('await deferredReconnect(key)')
  })
})

describe('the own-post observer shares one Thread Memory owner', () => {
  const observer: keyof typeof OwnPostModule = 'createOwnPostObserver'
  const owner: keyof typeof OwnPostModule = 'createOwnPostJoins'
  const choice: keyof typeof OwnPostModule = 'ownPostChoice'
  const eligibility: keyof typeof OwnPostModule = 'ownPostEligibility'
  const harness = stripComments(readFileSync(new URL('./test-helpers/persona-routing-harness.ts', import.meta.url), 'utf-8'))

  test('server.ts builds none of the removed participation pieces and defers no intake notice', () => {
    expect(SERVER_CODE.match(/participation|rootLookup|grantedScope|RECOVERY_CLOCK|reportOwnPost|beginIntake/gi)).toBeNull()
  })

  test('the routing harness mirrors the observer and owner over its own memory, queue and current membership', () => {
    const production = onlyCallArgs(observer)
    expect(production).toEqual(['() => ownPostJoins'])
    expect(splitTopLevel(onlyCallArguments(harness, observer))).toEqual(production)
    for (const name of [observer, owner, choice, eligibility]) expect(importSource(harness, name)).toBe('../../src/own-post.ts')
    const deps = Object.fromEntries(onlyCallProps(owner))
    expect(Object.fromEntries(objectProperties(onlyCallArguments(harness, owner)))).toEqual({
      ...deps,
      memory: 'h.threads.memory',
      lookupSlackKey: '(key, slackKey) => queue.lookupSlackKey(key, slackKey)',
      isDryRun: '() => false',
    })
    const sourcesAt = indicesOf(/\bconst\s+ownPostSources\s*=\s*\{/g, harness)
    expect(sourcesAt).toHaveLength(1)
    expect(Object.fromEntries(objectProperties(harness.slice(harness.indexOf('{', sourcesAt[0]!))))).toEqual({
      config: '() => h.config', persona: 'getPersona', choices: '() => h.channelDelivery ?? undefined',
      membership: '(key: string, channel: string, mode: ChannelMode) => opts.membership?.read(key, channel, mode)',
    })
    // Routing's Pending Own Posts: production's adapter body, behind the harness's opt-in and read log only.
    const member: keyof PersonaRoutingDeps = 'pendingOwnPosts', mapping: keyof typeof OwnPostModule = 'pendingOwnPostViews'
    const binding = onlyCallProps('createPersonaRouting').get(member)!, arrow = binding.indexOf(' => ')
    expect(importSource(harness, mapping)).toBe('../../src/own-post.ts')
    // The harness's routing deps hold a conditional spread, so read its top-level members directly.
    const routingDeps = onlyCallArguments(harness, 'createPersonaRouting')
    expect(splitTopLevel(routingDeps.slice(...balancedAfter(routingDeps, 0, '{', '}'))).filter(part => new RegExp(`\\b${member}\\b`).test(part))).toEqual([
      `${member}: opts.threadMemory === undefined ? undefined : ${binding.slice(0, arrow)} => { h.pendingOwnPostReads.push([key, channel]) return ${binding.slice(arrow + 4)} }`,
    ])
    expect(indicesOf(new RegExp(`(?<![\\w.$])${mapping}\\s*\\(`, 'g'), harness)).toHaveLength(1)
    // Post Hold registration and outcome retention: production's members, each bound only behind an opt-in,
    // so runs that don't opt in keep routing's absent defaults; `held` keeps production's shape, and the
    // retention is production's adapter over the same owner pendingOwnPosts reads.
    const parts = splitTopLevel(routingDeps.slice(...balancedAfter(routingDeps, 0, '{', '}')))
    const bound = (name: keyof PersonaRoutingDeps, optIn: string) => {
      const found = parts.filter(part => part.startsWith(`${name}:`))
      expect(found).toHaveLength(1)
      const prefix = `${name}: ${optIn} ? undefined : `
      expect(found[0]!.startsWith(prefix)).toBe(true)
      return found[0]!.slice(prefix.length)
    }
    expect(onlyCallProps('createPersonaRouting').get('monotonicNow')).toBe('HOLD_CLOCK.now')
    expect(bound('monotonicNow', 'receiptNow === undefined')).toMatch(/^\(\) => \{ .* return receiptNow\(\) \}$/)
    const held = (value: string) => [...objectProperties(value)].map(([name, arrow]) => [name, arrow.slice(0, arrow.indexOf(' => '))])
    expect(held(bound('postHolds', '!registers'))).toEqual(held(onlyCallProps('createPersonaRouting').get('postHolds')!))
    expect(held(bound('postHolds', '!registers'))).toEqual([['held', '(key, hold, retention)']])
    expect(bound('retainOwnPostOutcomes', 'opts.threadMemory === undefined')).toBe(onlyCallProps('createPersonaRouting').get('retainOwnPostOutcomes')!)
  })

  // The end-to-end Post Hold and k8 crash cases run over the reload harness's
  // hand copy of these, so a copy left behind a source change must fail here.
  test('the reload harness mirrors the start step, its late-load binding, the start loop, the bring-up\'s Post Hold chain, routing\'s thread view and the stored-hold hook', () => {
    const reload = stripComments(readFileSync(new URL('./test-helpers/reload-harness.ts', import.meta.url), 'utf-8'))
    const flat = (text: string) => text.replace(/\s+/g, ' ').trim()
    /** The one node anywhere in `code` that `keep` accepts; fails unless there is exactly one. */
    const only = (code: string, keep: (node: ts.Node) => boolean): ts.Node => {
      const found: ts.Node[] = []
      const visit = (node: ts.Node): void => { if (keep(node)) found.push(node); ts.forEachChild(node, visit) }
      visit(ts.createSourceFile('audit.ts', code, ts.ScriptTarget.Latest, true))
      expect(found).toHaveLength(1)
      return found[0]!
    }
    const bound = (code: string, name: string) =>
      (only(code, node => ts.isPropertyAssignment(node) && node.name.getText() === name) as ts.PropertyAssignment).initializer as ts.ArrowFunction
    const parts = (code: string) => {
      const loop = only(code, node => ts.isForOfStatement(node) && node.statement.getText().startsWith(`${START_RECOVERY_STEP}(`)) as ts.Statement
      const siblings = (loop.parent as ts.Block).statements
      const bringUp = (bound(code, 'loadThreadMemory').body as ts.Block).statements.find(node => ts.isIfStatement(node) && ts.isBlock(node.thenStatement))! as ts.IfStatement
      return {
        step: flat(only(code, node => ts.isFunctionDeclaration(node) && node.name?.text === START_RECOVERY_STEP).getText()),
        loaded: flat(bound(code, 'onLoadedAfterStart').body.getText()),
        start: [loop, siblings[siblings.indexOf(loop) + 1]!].map(node => flat(node.getText())),
        bringUp: (bringUp.thenStatement as ts.Block).statements.map(node => flat(node.getText())),
      }
    }
    // server.ts in the harness's names: its queue always exists, so the step's holder preamble and queue
    // guard go; its fence is memoryWorkAllowed, its stop flag stopped, and it asserts memoryHolds.
    const renames: Array<[RegExp, string]> = [
      [/const queue = deliveryQueue, resolver = postHolds /, ''],
      [/if \(!queue \|\| !threadMemory \|\| !resolver \|\| !threadMemoryWorkAllowed\(key\)\) return/, 'if (!threadMemory || !postHolds || !threadMemoryWorkAllowed(key)) return'],
      [/\bresolver\./g, 'postHolds.'], [/\bthreadMemoryWorkAllowed\b/g, 'memoryWorkAllowed'], [/\bshuttingDown\b/g, 'stopped'],
      [/\bdeliveryQueue\?\.unresolvedHolds\(key\) \?\? \[\]/g, 'queue.unresolvedHolds(key)'], [/\bdeliveryQueue\b/g, 'queue'],
    ]
    const asHarness = (text: string) => renames.reduce((out, [from, to]) => out.replace(from, to), text)
    const asserted = (text: string) => text.replace(/\bmemoryHolds!\./g, 'memoryHolds?.')
    const server = parts(SERVER_CODE), harness = parts(reload)
    expect(asserted(harness.step)).toBe(asHarness(server.step))
    expect(harness.loaded).toBe(asHarness(server.loaded))
    expect(harness.start).toEqual(server.start.map(asHarness))
    expect(harness.bringUp.map(asserted)).toEqual(server.bringUp.map(asHarness))
    // Routing's thread view, stored-hold hook and outcome retention bodies, in the harness's names:
    // its queue always exists, and its delivery reporting is `reporting`.
    const intake = (code: string, names: Array<[RegExp, string]> = []) => ['threadMemory', 'onHoldStored', 'retainOwnPostOutcomes']
      .map(name => names.reduce((out, [from, to]) => out.replace(from, to), flat(bound(code, name).body.getText())))
    expect(intake(reload)).toEqual(intake(SERVER_CODE, [[/\bdeliveryQueue\?\./g, 'queue.'], [/\bdeliveryReporting\b/g, 'reporting']]))
    // The decision's retention reaches the resolver, or is released when there is none.
    const handoff = (code: string) => {
      const held = (only(code, node => ts.isPropertyAssignment(node) && node.name.getText() === 'postHolds') as ts.PropertyAssignment).initializer as ts.ObjectLiteralExpression
      return held.properties.map(member => [member.name!.getText(), flat(((member as ts.PropertyAssignment).initializer as ts.ArrowFunction).body.getText())])
    }
    expect(handoff(reload)).toEqual(handoff(SERVER_CODE))
  })

  test('every posting surface shares the one observer, which reads the one owner holder at call time', () => {
    expect(importSource(SERVER_CODE, observer)).toBe('./own-post.ts')
    expect(callsOf(observer)).toHaveLength(1)
    declaredOnce('ownPosts')
    expect(constOf(observer)).toBe('ownPosts')
    // No explicit onFault: retain the observer's default swallowing callback.
    expect(onlyCallArgs(observer)).toEqual(['() => ownPostJoins'])
    expect(assignmentsTo('ownPosts')).toEqual([])
    expect(insideMain(onlyCallOf(observer))).toBe(false)
    expect(objectProperties(spreadConstObject('sessionToolDeps')).get('ownPosts')).toBe('ownPosts')
    expect(onlyCallProps('createPersonaDestinations').get('ownPosts')).toBe('ownPosts')
    expect(importSource(SERVER_CODE, 'createOriginalConversationPoster')).toBe('./notice-correction.ts')
    expect(onlyCallProps('createOriginalConversationPoster').get('ownPosts')).toBe('ownPosts')
    expect(onlyCallProps('createOriginalConversationPoster').get('clientFor')).toBe('clientFor')
    expect(onlyCallProps('createDeliveryReporting').get('postOriginalNotice')).toBe('createOriginalConversationPoster({ clientFor, ownPosts })')
    declaredOnce('ownPostJoins')
    const assigned = assignmentsTo('ownPostJoins')
    expect(assigned.map(({ value }) => value)).toEqual([`${owner}({`])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)
    expect(onlyCallOf(owner)).toBeGreaterThan(onlyCallOf('createThreadMemory'))
    expect(onlyCallOf(owner)).toBeLessThan(onlyCallOf('threadMemory\\.readAtStart'))
    const getter = expression<() => { get(): OwnPostModule.OwnPostJoins | undefined; set(value: OwnPostModule.OwnPostJoins): void }>(`() => {
      let ownPostJoins;
      return { get: ${onlyCallArgs(observer)[0]}, set: value => { ownPostJoins = value } };
    }`, {})()
    expect(getter.get()).toBeUndefined()
    const sentinel = {} as OwnPostModule.OwnPostJoins
    getter.set(sentinel)
    expect(getter.get()).toBe(sentinel)
  })

  // GE-1: intake reads the one owner's in-memory Pending Own Posts, as intended.
  test('routing reads Pending Own Posts from the one owner holder at call time, synchronously and with no I/O', () => {
    const member: keyof PersonaRoutingDeps = 'pendingOwnPosts', mapping: keyof typeof OwnPostModule = 'pendingOwnPostViews'
    const routing = onlyCallOf('createPersonaRouting'), binding = onlyCallProps('createPersonaRouting').get(member)
    // The whole adapter: no await, log, Slack, file or queue call; one owner read through the pure mapping.
    expect(binding).toBe(`(key, channel) => ${mapping}(ownPostJoins?.pendingOwnPosts(key, channel) ?? [])`)
    expect(importSource(SERVER_CODE, mapping)).toBe('./own-post.ts')
    expect(withinCall(callsOf(mapping), routing)).toBe(1)
    expect(callsOf(mapping)).toHaveLength(1)
    expect(callsOf('ownPostJoins\\?\\.pendingOwnPosts')).toHaveLength(1)
    const named = indicesOf(new RegExp(`\\b${member}\\s*:`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(1)
    expect(withinCall(named, routing)).toBe(1)
    expect(indicesOf(new RegExp(`(?:\\.\\s*${member}\\b(?!\\s*\\()|\\[\\s*['"]${member}['"]\\s*\\])`, 'g'), SERVER_CODE)).toEqual([])
    // Execute the actual adapter over an isolated holder and the real mapping.
    const adapter = expression<() => {
      read: NonNullable<PersonaRoutingDeps['pendingOwnPosts']>
      set(owner?: Pick<OwnPostModule.OwnPostJoins, 'pendingOwnPosts'>): void
    }>(`() => {
      let ownPostJoins;
      return { read: (${binding}), set: value => { ownPostJoins = value } };
    }`, { [mapping]: pendingOwnPostViews })()
    const channel = THREAD_CHANNELS.primary, calls: string[][] = []
    expect(adapter.read(THREAD_PERSONAS.primary, channel)).toEqual([])
    const posts: OwnPostModule.PendingOwnPost[] = [
      { operationId: 'reply-post', key: THREAD_PERSONAS.primary, channel, parent: THREAD_ROOTS.primary, root: THREAD_ROOTS.primary, issuedAt: 10, state: 'awaiting-answer' },
      { operationId: 'channel-post', key: THREAD_PERSONAS.primary, channel, issuedAt: 20, state: 'unknown' },
    ]
    for (const marker of ['first', 'replacement']) {
      adapter.set({ pendingOwnPosts: (key, at) => { calls.push([marker, key, at]); return posts } })
      expect(adapter.read(THREAD_PERSONAS.primary, channel)).toEqual([
        { operation: 'reply-post', root: THREAD_ROOTS.primary, issuedAt: 10 }, { operation: 'channel-post', issuedAt: 20 },
      ])
    }
    expect(calls).toEqual([['first', THREAD_PERSONAS.primary, channel], ['replacement', THREAD_PERSONAS.primary, channel]])
    adapter.set()
    expect(adapter.read(THREAD_PERSONAS.secondary, channel)).toEqual([])
  })

  test('the owner gets the existing memory, queue and current shared sources, a wall clock, unique IDs and dry-run check', () => {
    for (const name of [owner, choice, eligibility]) expect(importSource(SERVER_CODE, name)).toBe('./own-post.ts')
    expect(Object.fromEntries(onlyCallProps(owner))).toEqual({
      memory: 'threadMemory',
      lookupSlackKey: '(key, slackKey) => deliveryQueue?.lookupSlackKey(key, slackKey)',
      choice: `${choice}(ownPostSources)`, eligibility: `${eligibility}(ownPostSources)`,
      now: 'Date.now', operationId: '() => crypto.randomUUID()', isDryRun: 'isDryRun',
    } satisfies Record<keyof OwnPostModule.OwnPostJoinsDeps, string>)
    expect(onlyCallArgs(choice)).toEqual(['ownPostSources'])
    expect(onlyCallArgs(eligibility)).toEqual(['ownPostSources'])
    expect(Object.fromEntries(objectProperties(spreadConstObject('ownPostSources')))).toEqual({
      config: '() => personaConfig', persona: 'getAppliedPersona', choices: '() => channelDeliveryStore',
      membership: '(key: string, channel: string, mode: ChannelMode) => channelMembership?.read(key, channel, mode)',
    } satisfies Record<keyof OwnPostModule.OwnPostEligibilitySources, string>)
    expect(callsOf('createThreadMemory')).toHaveLength(1)
    expect(callsOf('createChannelMembership')).toHaveLength(1)
    expect(importSource(SERVER_CODE, 'isDryRun')).toBe('./tokens.ts')
  })

  test('shutdown drains preparation and queue, then stops the owner once before closing Thread Memory', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const code = SERVER_CODE.slice(start, end)
    expect(code).not.toMatch(/personaRouting\.stop\s*\(/)
    const calls = ['deliveryPreparation?.stop', 'deliveryQueue?.stop', 'ownPostJoins?.stop', 'threadMemory?.stop']
    const offsets = calls.map(name => {
      const at = indicesOf(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(', 'g'), code)
      expect(at).toHaveLength(1)
      expect(callArguments(code, at[0]!)).toBe('')
      return at[0]!
    })
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b))
    expect(callsOf('ownPostJoins\\?\\.stop')).toHaveLength(1)
  })
})

describe('own-post lookup server wiring', () => {
  const factory: keyof typeof OwnPostLookupModule = 'createOwnPostLookups'

  test('one runner is built only outside dry run, after the one owner and memory, before their first read', () => {
    expect(importSource(SERVER_CODE, factory)).toBe('./own-post-lookup.ts')
    declaredOnce('ownPostLookups')
    expect(assignmentsTo('ownPostLookups').map(({ value }) => value)).toEqual([`${factory}({`])
    const built = onlyCallOf(factory)
    expect(insideMain(built)).toBe(true)
    expect(built).toBeGreaterThan(onlyCallOf('createOwnPostJoins'))
    expect(built).toBeGreaterThan(onlyCallOf('createThreadMemory'))
    expect(built).toBeLessThan(onlyCallOf('threadMemory\\.readAtStart'))
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const guards: ts.IfStatement[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isIfStatement(node) && node.thenStatement.getStart(tree) <= built && node.thenStatement.end > built) guards.push(node)
      ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(guards).toHaveLength(1)
    expect(guards[0]!.expression.getText(tree)).toBe('!isDryRun()')
    expect(guards[0]!.elseStatement).toBeUndefined()
    expect(atMainTopLevel(SERVER_CODE, guards[0]!.getStart(tree))).toBe(true)
  })

  test('the runner shares the real owner, memory readers, stamp reader, connection manager and clock', () => {
    expect(Object.fromEntries(onlyCallProps(factory))).toEqual({
      owner: 'ownPostJoins', memory: 'threadMemory',
      stamp: '(key, channel, stamp) => ownPostStampState(threadMemory!, key, channel, stamp)',
      connections: '{ metadataCall: (key, connectionId, method, args, signal) => connections!.metadataCall(key, connectionId, method, args, signal), currentConnectionId: key => connections?.provenance(key)?.connectionId, isUp: key => threadMemoryWorkAllowed(key) && getAppliedPersona(key) !== undefined && isPersonaUp(key), identity: key => connections?.identity(key), }',
      clock: 'SYSTEM_PERSONA_CONNECTION_CLOCK',
      onEvent: "event => dispatchThreadMemoryReport({ source: 'lookup', event })",
    } satisfies Record<keyof OwnPostLookupModule.OwnPostLookupsDeps, string>)
    expect(importSource(SERVER_CODE, 'ownPostStampState')).toBe('./own-post.ts')
    expect(importSource(SERVER_CODE, 'SYSTEM_PERSONA_CONNECTION_CLOCK')).toBe('./persona-connections.ts')
    expect(callsOf('createPersonaConnectionManager')).toHaveLength(1)
  })

  test('connection-up kicks only a permitted life and uses the current lookup holder', () => {
    const listener = onlyCallArgs('composePersonaStatusListeners')[4]!
    const bindings = expression<() => {
      status(key: string, status: { state: string }): void
      set(allowed: boolean, runner?: Pick<OwnPostLookupModule.OwnPostLookups, 'kick'>): void
    }>(`() => {
      let allowed = true, ownPostLookups;
      const threadMemoryWorkAllowed = () => allowed;
      return { status: ${listener}, set(value, runner) { allowed = value; ownPostLookups = runner } };
    }`, {})()
    bindings.status('alpha', { state: 'up' })
    const calls: string[] = []
    for (const life of ['initial', 'replacement']) {
      const runner = { kick: (key: string) => calls.push(`${life}:${key}`) }
      bindings.set(true, runner)
      for (const state of ['connecting', 'broken', 'retrying', 'up']) bindings.status('alpha', { state })
      bindings.set(false, runner); bindings.status('alpha', { state: 'up' })
    }
    expect(calls).toEqual(['initial:alpha', 'replacement:alpha'])
  })

  test('production publication and unknown-event wiring schedule lookup work on a microtask', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-lookup-wiring-')), h = await makeOwnPostHarness(root)
    const enumerated: string[] = [], reports: OwnPostLookupModule.OwnPostLookupEvent[] = []
    const owner = { ...h.owner, unknownOwnPosts(key: string) { enumerated.push(key); return h.owner.unknownOwnPosts(key) } }
    const lookups = createOwnPostLookups(expression<OwnPostLookupModule.OwnPostLookupsDeps>(callArguments(SERVER_CODE, onlyCallOf(factory)), {
      ownPostJoins: owner, threadMemory: h.memory, ownPostStampState,
      connections: h.members.h.manager, threadMemoryWorkAllowed: () => true,
      getAppliedPersona: h.sources.persona, isPersonaUp: () => false,
      SYSTEM_PERSONA_CONNECTION_CLOCK: h.clock,
      dispatchThreadMemoryReport: ({ event }: { event: OwnPostLookupModule.OwnPostLookupEvent }) => reports.push(event),
    }))
    const key = h.authority.config().personas[0]!.key
    const publish = expression<() => void>(callArguments(SERVER_CODE, onlyCallOf('subscribeThreadView')), {
      shuttingDown: false, threadMemory: h.memory, personaConfig: h.authority.config(), ownPostJoins: owner,
      ownPostLookups: lookups, threadMemoryWorkAllowed: () => true, deliveryQueue: h.queue,
      getAppliedPersona: h.sources.persona, memoryHolds: undefined,
    })
    try {
      publish()
      expect(enumerated).toEqual([])
      await h.flush()
      expect(enumerated).toContain(key)
      const post = h.observer.start(key, 'text', { channel: h.authority.threadView().threadHybridChannels(key)[0]! }, { kind: 'text', text: 'wiring unknown post' })
      expect(post).toBeDefined(); await post!.ready
      enumerated.length = 0
      h.observer.end(post!.operation, { kind: 'no-answer' })
      expect(enumerated).toEqual([])
      await h.flush()
      expect(enumerated).toContain(key)
      expect(h.owner.unknownOwnPosts(key)).toHaveLength(1)
      assertNoLeak([h.captured(), reports])
    } finally { lookups.stop(); await h.close(); rmSync(root, { recursive: true, force: true }) }
  })

  test('routing\'s one own-message hook calls the one runner\'s ownMessage at call time, and does nothing without a runner', () => {
    type Hook = NonNullable<PersonaRoutingDeps['onOwnMessage']>
    const binding = onlyCallProps('createPersonaRouting').get(ROUTING_OWN_MESSAGE)
    // Synchronous and awaits nothing: intake calls it before the ack.
    expect(binding).toBe('(key, event, identity) => ownPostLookups?.ownMessage(key, event, identity)')
    expect(callsOf('ownPostLookups\\?\\.ownMessage')).toHaveLength(1)
    // No second runner or owner; server.ts's one owner subscription is the Post Hold resolver's (pinned with it).
    expect(callsOf(factory)).toHaveLength(1)
    expect(callsOf('createOwnPostJoins')).toHaveLength(1)
    expect(indicesOf(/\bownPostJoins\b[!?]*\.subscribe\s*\(/g, SERVER_CODE)).toHaveLength(1)
    const hook = expression<() => { call: Hook; set(runner?: Pick<OwnPostLookupModule.OwnPostLookups, 'ownMessage'>): void }>(`() => {
      let ownPostLookups;
      return { call: ${binding}, set: value => { ownPostLookups = value } };
    }`, {})()
    const identity = { botUserId: 'U0WIRING', botId: 'B0WIRING' } as Parameters<Hook>[2]
    const event = makeOwnFileShare({ identity, channel: 'C0WIRING', ts: '1.000001' })
    // No runner, as in a dry run (the guard above): nothing happens.
    expect(hook.call('alpha', event, identity)).toBeUndefined()
    const calls: Parameters<Hook>[] = []
    hook.set({ ownMessage: (...args) => { calls.push(args as Parameters<Hook>) } })
    hook.call('alpha', event, identity)
    expect(calls).toHaveLength(1)
    expect(calls[0]![0]).toBe('alpha'); expect(calls[0]![1]).toBe(event); expect(calls[0]![2]).toBe(identity)
  })

  test('the owner\'s awaiting-thread event kicks the same runner through its one owner subscription, on a microtask', async () => {
    const lookupCode = stripComments(readFileSync(join(SRC_DIR, 'own-post-lookup.ts'), 'utf-8'))
    expect(indicesOf(/\.subscribe\s*\(/g, lookupCode)).toHaveLength(1)
    const root = mkdtempSync(join(tmpdir(), 'cscb-upload-wiring-')), h = await makeOwnPostHarness(root)
    const awaited: string[] = [], reports: OwnPostLookupModule.OwnPostLookupEvent[] = []
    let subscriptions = 0
    const owner = { ...h.owner,
      subscribe(listener: Parameters<typeof h.owner.subscribe>[0]) { subscriptions++; return h.owner.subscribe(listener) },
      awaitingUploads(key: string, channel?: string) { awaited.push(key); return h.owner.awaitingUploads(key, channel) } }
    const lookups = createOwnPostLookups(expression<OwnPostLookupModule.OwnPostLookupsDeps>(callArguments(SERVER_CODE, onlyCallOf(factory)), {
      ownPostJoins: owner, threadMemory: h.memory, ownPostStampState,
      connections: h.members.h.manager, threadMemoryWorkAllowed: () => true,
      getAppliedPersona: h.sources.persona, isPersonaUp: () => false,
      SYSTEM_PERSONA_CONNECTION_CLOCK: h.clock,
      dispatchThreadMemoryReport: ({ event }: { event: OwnPostLookupModule.OwnPostLookupEvent }) => reports.push(event),
    }))
    const key = h.authority.config().personas[0]!.key
    const channel = h.authority.threadView().threadHybridChannels(key)[0]!
    let stopped = false
    try {
      expect(subscriptions).toBe(1)
      const post = h.observer.start(key, 'file', { channel }, { kind: 'file', name: 'wiring-upload.txt', size: 12 })
      expect(post).toBeDefined(); await post!.ready
      await h.flush()
      awaited.length = 0
      h.observer.end(post!.operation, { kind: 'confirmed', channel, file: 'F0WIRING1' })
      expect(h.events.filter(event => event.type === 'awaiting-thread')).toHaveLength(1)
      expect(awaited).toEqual([])
      await h.flush()
      expect(awaited).toContain(key)
      expect(h.owner.awaitingUploads(key)).toHaveLength(1)
      // stop() removes that one subscription: a later upload kicks nothing.
      lookups.stop(); stopped = true
      const later = h.observer.start(key, 'file', { channel }, { kind: 'file', name: 'wiring-upload.txt', size: 12 })
      expect(later).toBeDefined(); await later!.ready
      awaited.length = 0
      h.observer.end(later!.operation, { kind: 'confirmed', channel, file: 'F0WIRING2' })
      await h.flush()
      expect(awaited).toEqual([])
      expect(h.members.h.stub(h.members.h.p(h.authority.config().personas[0]!.name)).web.callLog
        .filter(call => call.method === 'conversations.history')).toEqual([])
      assertNoLeak([h.captured(), reports])
    } finally { if (!stopped) lookups.stop(); await h.close(); rmSync(root, { recursive: true, force: true }) }
  })
})

describe('SR-9.11 production server routing queue adapter', () => {
  /** Evaluate the actual queue property, including its live holder and not-started
   * branch. Passing the queue directly to routing would omit this boundary. */
  function serverQueuePort() {
    return expression<() => { queue: PersonaRoutingDeps['queue']; set(queue?: DeliveryQueue): void }>(`() => {
      let deliveryQueue;
      const queue = (${onlyCallProps('createPersonaRouting').get('queue')!});
      return { queue, set: value => { deliveryQueue = value } };
    }`, {})()
  }
  type Run = { h: Awaited<ReturnType<typeof makeBacklogMemory>>; releases: Array<() => void>; work: Promise<void>[]; retired: boolean }
  const runs: Run[] = []
  afterEach(async () => {
    for (const run of runs.splice(0)) {
      run.retired = true
      for (const release of run.releases) release()
      await Promise.all(run.work); await run.h.close()
      expect(run.h.clock.pendingCount()).toBe(0)
    }
  })
  async function setup() {
    const h = await makeBacklogMemory(), run: Run = { h, releases: [], work: [], retired: false }
    runs.push(run); await h.start()
    const port = serverQueuePort(); port.set(h.queue)
    const identity = makeStubSlack().identity, channel = THREAD_CHANNELS.primary
    const decisions: string[] = [], reads: string[] = []
    const joins = expression<NonNullable<PersonaRoutingDeps['joins']>>(onlyCallProps('createPersonaRouting').get('joins')!, {
      threadMemory: h.memory, reloadController: { sharedChannels: () => h.authority },
    })
    const channelDelivery = createChannelDeliveryStore(h.authority)
    const config = { ...h.authority.config(), session_restart_delay: 0 } // This fixture serves no agent session.
    const routing = createPersonaRouting({ queue: port.queue,
      getPersonaConfig: () => config, getBotIdentity: () => identity,
      getChannelDelivery: () => channelDelivery, membership: observedMembership({ alpha: [channel] }),
      archive() {}, log() {}, prepare: async () => {},
      threadMemory: (key, channel, root) => { reads.push(root); return h.memory.view(key, channel, root) },
      joins: { ...joins, hasSavedJoin(...args) {
        decisions.push(args[2])
        return joins.hasSavedJoin(...args)
      } },
    })
    const rootMention = (root: string) => makeChannelMessage({ channel, ts: root, text: mentionText(identity.botUserId) })
    const hold = (directory = false) => {
      const gate = h.queueIo.hold('fsync', 'alpha', { match: p => p === (directory ? join(h.stateDir, 'queue') : queuePath(h.stateDir)) })
      run.releases.push(gate.release); return gate
    }
    return { h, run, routing, port, channel, decisions, reads, rootMention, hold }
  }

  test('sixteen independent root mentions share two capped commits through the real server queue property', async () => {
    const { h, run, routing, channel, rootMention, hold, decisions } = await setup()
    const count = 2 * QUEUE_GROUP_COMMIT_MAX
    const events = Array.from({ length: count }, (_, i) => rootMention(`1700000400.${String(i + 1).padStart(6, '0')}`))
    const first = hold(), directory = hold(true), second = hold()
    const firstAcks = Promise.withResolvers<void>()
    const acks: Array<{ index: number; seq?: number; joined: string }> = []
    const work = Promise.all(events.map((event, index) => routing.receive(event, () => {
      const stored = h.queue.lookupSlackKey('alpha', { chat_id: channel, ts: event.ts as string })
      acks.push({ index, seq: stored && stored.status !== 'failed' ? stored.seq : undefined,
        joined: h.memory.view('alpha', channel, event.ts as string) })
      if (acks.length === QUEUE_GROUP_COMMIT_MAX) firstAcks.resolve()
    }, ['alpha']))).then(() => {})
    run.work.push(work)
    await first.reached
    if (run.retired) return
    expect(decisions.length).toBeGreaterThanOrEqual(QUEUE_GROUP_COMMIT_MAX)
    expect(readQueue(h.stateDir).map(r => r.seq)).toEqual(Array.from({ length: QUEUE_GROUP_COMMIT_MAX }, (_, i) => i + 1))
    expect(h.queue.items('alpha')).toEqual([]); expect(acks).toEqual([])
    for (const event of events) expect(h.memory.view('alpha', channel, event.ts as string)).toBe('not-joined')
    first.release(); await directory.reached
    expect(h.queue.items('alpha')).toEqual([]); expect(acks).toEqual([])
    directory.release(); await second.reached; await firstAcks.promise
    expect(h.queue.items('alpha')).toHaveLength(QUEUE_GROUP_COMMIT_MAX)
    expect(acks).toEqual(events.slice(0, QUEUE_GROUP_COMMIT_MAX).map((_, index) => ({ index, seq: index + 1, joined: 'joined' })))
    expect(readQueue(h.stateDir).map(r => r.seq)).toEqual(Array.from({ length: count }, (_, i) => i + 1))
    second.release(); await work
    expect(decisions).toEqual(events.map(e => e.ts as string))
    expect(h.queue.items('alpha').map(i => [i.accepted.seq, i.accepted.via, i.accepted.thread_join?.thread_ts]))
      .toEqual(events.map((event, i) => [i + 1, 'mention', event.ts as string]))
    expect(acks).toEqual(events.map((_, index) => ({ index, seq: index + 1, joined: 'joined' })))
    expect(h.queueIo.calls.filter(c => c.op === 'fsync' && c.path === queuePath(h.stateDir))).toHaveLength(2)
    expect(h.queueIo.calls.filter(c => c.op === 'fsync' && c.path === join(h.stateDir, 'queue'))).toHaveLength(1)
  })

  test('same-thread reply waits for the mention join through the real server queue property', async () => {
    const { h, run, routing, channel, rootMention, hold, reads } = await setup()
    const root = '1700000500.000001', mention = rootMention(root)
    const reply = makeChannelMessage({ channel, thread_ts: root, text: 'reply waiting for its mention' })
    const fsync = hold(), acks: number[] = []
    const work = Promise.all([mention, reply].map((event, i) => routing.receive(event, () => { acks.push(i) }, ['alpha']))).then(() => {})
    run.work.push(work)
    await fsync.reached
    expect(reads).toEqual([]); expect(acks).toEqual([]); expect(h.queue.items('alpha')).toEqual([])
    expect(h.memory.view('alpha', channel, root)).toBe('not-joined')
    fsync.release(); await work
    expect(reads).toEqual([root]); expect(acks).toEqual([0, 1])
    expect(h.queue.items('alpha').map(i => [i.accepted.seq, i.accepted.via])).toEqual([[1, 'mention'], [2, 'thread']])
    expect(h.memory.view('alpha', channel, root)).toBe('joined')
  })

  test('queue-not-started branch still decides with unchecked key, preserves skips and refuses stores', async () => {
    const { queue } = serverQueuePort(), input = slackInput(), seen: boolean[] = []
    const thread = { channel: input.channel!, root: input.ts! }
    expect(queue.lookupSlackKey('alpha', input.key!)).toBeUndefined()
    const skipped = await queue.acceptDecided('alpha', input.key, facts => { seen.push(facts.keyChecked); return { skip: 'not-mentioned' } }, thread)
    expect(skipped).toEqual({ status: 'skipped', outcome: 'not-mentioned' })
    const store = await queue.acceptDecided('alpha', input.key, facts => { seen.push(facts.keyChecked); return { store: input } }, thread)
    expect(store.status).toBe('failed')
    if (store.status !== 'failed') throw new Error('not-started store must fail')
    expect(store.error).toBeInstanceOf(Error); expect((store.error as Error).message).toBe('Queue not started')
    const accepted = await queue.accept('alpha', input)
    expect(accepted.status).toBe('failed')
    if (accepted.status !== 'failed') throw new Error('not-started acceptance must fail')
    expect((accepted.error as Error).message).toBe('Queue not started')
    expect(seen).toEqual([false, false])
  })
})

describe('Thread Memory server lifecycle wiring', () => {
  const factory: keyof typeof ThreadMemoryModule = 'createThreadMemory'
  const sealFactory: keyof typeof ThreadMemorySealModule = 'createThreadMemorySeal'
  const routingMember: keyof PersonaRoutingDeps = 'threadMemory'
  const joinsMember: keyof PersonaRoutingDeps = 'joins'
  const retentionMember: keyof DeliveryQueueOptions = 'threadJoinSaved'
  const recovery: keyof typeof ThreadJoinRecoveryModule = 'recoverQueuedJoins'

  test('routing settles deferred own posts synchronously before reading the live Thread Memory holder, which is unknown while the key\'s queue repair is pending', () => {
    const routing = onlyCallOf('createPersonaRouting')
    const binding = onlyCallProps('createPersonaRouting').get(routingMember)
    expect(binding).toBe("(key, channel, root) => { ownPostJoins?.settleDeferred(key, channel) if (deliveryQueue?.durabilityPending?.(key)) return 'unknown' return threadMemory?.view(key, channel, root) ?? 'unknown' }")
    expect(callsOf('ownPostJoins\\?\\.settleDeferred')).toHaveLength(1)
    declaredOnce('threadMemory')
    const declaration = indicesOf(/\blet\s+threadMemory\s*:\s*ThreadMemory\s*\|\s*undefined\s*(?=\n)/g, SERVER_CODE)
    expect(declaration).toHaveLength(1)
    expect(insideMain(declaration[0]!)).toBe(false)
    expect(declaration[0]!).toBeLessThan(routing)
    expect(insideMain(routing)).toBe(false)
    const assigned = assignmentsTo('threadMemory')
    expect(assigned.map(({ value }) => value)).toEqual([`${factory}({`])
    expect(atMainTopLevel(SERVER_CODE, assigned[0]!.at)).toBe(true)

    // Execute the actual adapter alone, with its holder in an isolated closure;
    // importing or starting the server cannot expose this private dependency.
    const adapter = expression<() => {
      read: NonNullable<PersonaRoutingDeps['threadMemory']>
      set: (value: Pick<ThreadMemoryModule.ThreadMemory, 'view'>, owner: Pick<OwnPostModule.OwnPostJoins, 'settleDeferred'>,
        queue?: Pick<DeliveryQueue, 'durabilityPending'>) => void
    }>(`() => {
      let threadMemory, ownPostJoins, deliveryQueue;
      return { read: (${binding}), set: (value, owner, queue) => { threadMemory = value; ownPostJoins = owner; deliveryQueue = queue } };
    }`, {})()
    expect(adapter.read('alpha', 'C0THREAD', '1.000001')).toBe('unknown')
    const calls: string[][] = []
    let settled = false
    const owner = { settleDeferred: (key: string, channel?: string) => { calls.push(['settle', key, channel!]); settled = true } }
    adapter.set({ view: (...args) => { expect(settled).toBe(true); calls.push(['view', ...args]); return 'joined' } }, owner)
    expect(adapter.read('alpha', 'C0THREAD', '1.000001')).toBe('joined')
    settled = false
    adapter.set({ view: (...args) => { expect(settled).toBe(true); calls.push(['view', ...args]); return 'not-joined' } }, owner)
    expect(adapter.read('beta', 'C0OTHER', '2.000001')).toBe('not-joined')
    expect(calls).toEqual([
      ['settle', 'alpha', 'C0THREAD'], ['view', 'alpha', 'C0THREAD', '1.000001'],
      ['settle', 'beta', 'C0OTHER'], ['view', 'beta', 'C0OTHER', '2.000001'],
    ])
    // A key whose queue replay awaits its repair rewrite has untrusted queued joins:
    // each of its threads reads unknown once its deferred posts settle; others read the view.
    calls.length = 0
    const pending = new Set(['alpha'])
    adapter.set({ view: (...args) => { calls.push(['view', ...args]); return 'not-joined' } }, owner,
      { durabilityPending: key => pending.has(key) })
    expect(adapter.read('alpha', 'C0THREAD', '1.000001')).toBe('unknown')
    expect(adapter.read('beta', 'C0OTHER', '2.000001')).toBe('not-joined')
    pending.delete('alpha')
    expect(adapter.read('alpha', 'C0THREAD', '1.000001')).toBe('not-joined')
    expect(calls).toEqual([
      ['settle', 'alpha', 'C0THREAD'],
      ['settle', 'beta', 'C0OTHER'], ['view', 'beta', 'C0OTHER', '2.000001'],
      ['settle', 'alpha', 'C0THREAD'], ['view', 'alpha', 'C0THREAD', '1.000001'],
    ])
  })

  test('the Thread Memory adapter is supplied only in the routing call and never replaced elsewhere', () => {
    const named = indicesOf(new RegExp(`\\b${routingMember}\\s*:`, 'g'), SERVER_CODE)
    // The typed holder declaration and the inline routing member, with no
    // other object carrying a replacement member (including Object.assign).
    // An iterable spread of the holder is not a property access on an object.
    expect(named).toHaveLength(2)
    expect(withinCall(named, onlyCallOf('createPersonaRouting'))).toBe(1)
    expect(indicesOf(new RegExp(`(?:(?<!\\.)\\.\\s*${routingMember}\\b|\\[\\s*['"]${routingMember}['"]\\s*\\])`, 'g'), SERVER_CODE)).toEqual([])
  })

  test('queue retention and routing joins read the live holder, preserve the decision clock and bind every argument', () => {
    const queue = onlyCallOf('createDeliveryQueue')
    expect(queue).toBeLessThan(onlyCallOf(factory))
    expect(onlyCallProps('createDeliveryQueue').get(retentionMember)).toBe(
      'key => { const memory = threadMemory, isSaved = memory?.threadJoinSavedForPass(key) return (channel, fact) => { memory?.advancePast(key, fact.at) return isSaved?.(channel, fact.thread_ts, fact.stamp, fact.at) ?? false } }',
    )
    expect(Object.fromEntries(objectProperties(onlyCallProps('createPersonaRouting').get(joinsMember)!))).toEqual({
      stamp: '(key, channel) => threadMemory ? reloadController?.sharedChannels()?.channelStamp(key, channel) : undefined',
      hasSavedJoin: '(key, channel, root, stamp) => threadMemory?.hasSavedJoin(key, channel, root, stamp) ?? false',
      clock: 'key => threadMemory!.clock(key)',
      addJoin: '(key, fact) => threadMemory?.addJoin(key, fact) ?? false',
      saveJoins: "(key, facts) => threadMemory?.saveJoins(key, facts, { coalesce: true }) ?? Promise.resolve({ kind: 'cancelled' })",
    })
    for (const [member, call] of [[retentionMember, queue], [joinsMember, onlyCallOf('createPersonaRouting')]] as const) {
      const bindings = indicesOf(new RegExp(`\\b${member}\\s*:`, 'g'), SERVER_CODE)
      expect(bindings).toHaveLength(1)
      expect(withinCall(bindings, call)).toBe(1)
      // No later assignment, Object.assign target or alternate options object.
      const accesses = indicesOf(new RegExp(`(?:\\.\\s*${member}\\b|\\[\\s*['"]${member}['"]\\s*\\])`, 'g'), SERVER_CODE)
      expect(accesses).toHaveLength(0)
      expect(withinCall(accesses, call)).toBe(accesses.length)
    }
  })

  test('the actual join adapters safely answer before creation and observe replacement holders in each new pass', async () => {
    // Evaluate only the private adapters, with isolated holders. No server
    // import/start, storage or reproduction of the adapters' implementations.
    const js = ts.transpileModule(`let threadMemory; let reloadController;
      const retained = (${onlyCallProps('createDeliveryQueue').get(retentionMember)});
      const joins = (${onlyCallProps('createPersonaRouting').get(joinsMember)});
      return { retained, joins, set: value => { threadMemory = value } };`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
    const adapters = new Function(js)() as {
      retained: NonNullable<DeliveryQueueOptions['threadJoinSaved']>
      joins: NonNullable<PersonaRoutingDeps['joins']>
      set(value: Pick<ThreadMemoryModule.ThreadMemory, 'advancePast' | 'threadJoinSavedForPass' | 'hasSavedJoin' | 'saveJoins'>): void
    }
    const fact = threadJoin(), key = THREAD_PERSONAS.primary
    const queued: QueueThreadJoin = { thread_ts: fact.root, stamp: fact.stamp, at: fact.at }
    expect(adapters.retained(key)(fact.channel, queued)).toBe(false)
    expect(adapters.joins.stamp(key, fact.channel)).toBeUndefined()
    expect(adapters.joins.hasSavedJoin(key, fact.channel, fact.root, fact.stamp)).toBe(false)
    expect(adapters.joins.addJoin(key, fact)).toBe(false)
    expect(await adapters.joins.saveJoins(key, [fact])).toEqual({ kind: 'cancelled' })
    for (const saved of [true, false]) {
      const calls: unknown[][] = []
      adapters.set({
        advancePast: (...args) => { calls.push(['advance', ...args]) },
        threadJoinSavedForPass: k => (...args) => { calls.push(['retention', k, ...args]); return saved },
        hasSavedJoin: (...args) => { calls.push(['saved', ...args]); return saved },
        saveJoins: async (...args) => { calls.push(['save', ...args]); return { kind: saved ? 'saved' : 'kept' } },
      })
      expect(adapters.retained(key)(fact.channel, queued)).toBe(saved)
      expect(adapters.joins.hasSavedJoin(key, fact.channel, fact.root, fact.stamp)).toBe(saved)
      expect(await adapters.joins.saveJoins(key, [fact])).toEqual({ kind: saved ? 'saved' : 'kept' })
      expect(calls).toEqual([
        ['advance', key, fact.at], ['retention', key, fact.channel, fact.root, fact.stamp, fact.at],
        ['saved', key, fact.channel, fact.root, fact.stamp],
        ['save', key, [fact], { coalesce: true }],
      ])
    }
  })

  test('one seal uses the queue state directory, real filesystem and live shared-state readers, reports each queue-journal opening to the live queue, and publishes its events', () => {
    expect(importSource(SERVER_CODE, sealFactory)).toBe('./thread-memory-seal.ts')
    const seal = onlyCallOf(sealFactory)
    expect(atMainTopLevel(SERVER_CODE, seal)).toBe(true)
    declaredOnce('threadMemorySeal')
    expect(assignmentsTo('threadMemorySeal').map(({ value }) => value)).toEqual([`${sealFactory}({`])
    const props = onlyCallProps(sealFactory)
    // No fs override: the seal factory supplies node:fs in production.
    expect(Object.fromEntries(props)).toEqual({
      stateDir: onlyCallProps('createDeliveryQueue').get('stateDir')!,
      canRun: 'threadMemoryEligible',
      queueJournalPath: 'key => join(STATE_DIR, \'queue\', `${key}.jsonl`)',
      onQueueJournalOpened: 'key => deliveryQueue?.journalOpened(key)',
      appliedKeys: '() => personaConfig?.personas.map(persona => persona.key) ?? []',
      threadHybrid: 'key => (reloadController?.sharedChannels()?.threadView().threadHybridChannels(key).length ?? 0) > 0',
      created: 'key => reloadController?.sharedChannels()?.threadMemoryCreated(key) ?? false',
      onEvent: 'event => threadMemorySealEvents.emit(event)',
    })
    expect(props.get('stateDir')).toBe('STATE_DIR')
    expect(seal).toBeGreaterThan(onlyCallOf('createDeliveryQueue'))
    expect(seal).toBeLessThan(onlyCallOf(factory))
    // The queue holder is set once, by the factory call before the seal, so the seal's start reads find it.
    expect(assignmentsTo('deliveryQueue').map(({ value }) => value)).toEqual(['createDeliveryQueue({'])
    // Execute the actual observer alone, with its holder in an isolated closure.
    const observer = expression<() => {
      opened: NonNullable<ThreadMemorySealModule.ThreadMemorySealOptions['onQueueJournalOpened']>
      set: (queue: Pick<ReplyReminderQueue, 'journalOpened'>) => void
    }>(`() => {
      let deliveryQueue;
      return { opened: (${props.get('onQueueJournalOpened')}), set: queue => { deliveryQueue = queue } };
    }`, {})()
    observer.opened('alpha')
    const opened: string[] = []
    observer.set({ journalOpened: key => { opened.push(key) } })
    observer.opened('alpha'); observer.opened('beta')
    expect(opened).toEqual(['alpha', 'beta'])
  })

  test('one store reads, then awaits the seal before queue replay even in dry run, and maintenance starts beside the queue', () => {
    expect(importSource(SERVER_CODE, factory)).toBe('./thread-memory.ts')
    const props = onlyCallProps(factory)
    expect(Object.fromEntries(props)).toEqual({
      stateDir: 'STATE_DIR', dryRun: 'isDryRun()', seal: 'threadMemorySeal',
      acceptanceBacklog: '{ has: key => deliveryQueue?.hasAcceptanceBacklog?.(key) ?? false, onCleared: (key, callback) => deliveryQueue?.onAcceptanceBacklogCleared?.(key, callback) ?? (() => {}), }',
      canRun: 'threadMemoryWorkAllowed',
      appliedKeys: '() => personaConfig?.personas.map(persona => persona.key) ?? []',
      stamp: '(key, channel) => reloadController?.sharedChannels()?.channelStamp(key, channel)',
      stampFacts: '() => reloadController?.sharedChannels()?.stampFacts()',
      authorityReady: '() => reloadController?.sharedChannels() !== undefined',
      heldStamps: 'key => deliveryQueue?.memoryHoldStamps?.(key) ?? deliveryQueue?.unresolvedHolds(key).filter(hold => hold.memoryDependent).map(hold => ({ channel: hold.channel, stamp: hold.stamp })) ?? []',
      unsavedOwnPosts: 'key => ownPostJoins?.unsavedDeferredPosts(key) ?? 0',
      threadHybridChannels: 'key => reloadController?.sharedChannels()?.threadView().threadHybridChannels(key) ?? []',
      markerKeys: '() => reloadController?.sharedChannels()?.threadMemoryCreatedKeys() ?? []',
      canRemove: 'key => reloadController?.sharedChannels()?.reviewHeld(key) === false',
      setCreated: "key => reloadController?.sharedChannels()?.setThreadMemoryCreated(key) ?? { kind: 'failed' }",
      clearCreated: "key => reloadController?.sharedChannels()?.clearThreadMemoryCreated(key) ?? { kind: 'failed' }",
      onEvent: 'event => threadMemoryEvents.emit(event)',
    })
    const read = onlyCallOf('threadMemory\\.readAtStart')
    const load = onlyCallOf('threadMemorySeal\\.loadAtStart')
    expect(onlyCallArgs('threadMemorySeal\\.loadAtStart')).toEqual(['threadMemory.journalFacts()'])
    expect(SERVER_CODE.slice(load - 6, load)).toBe('await ')
    for (const at of [onlyCallOf(factory), read, load - 6, onlyCallOf('threadMemory\\.startMaintenance')]) {
      expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    }
    expect(onlyCallOf(factory)).toBeLessThan(read)
    // A failed seal result never gates replay; only a shutdown interrupts it.
    expect(SERVER_CODE.slice(read, onlyCallOf('deliveryQueue\\.start') + 'deliveryQueue.start()'.length).replace(/\s+/g, ' ').trim())
      .toBe('threadMemory.readAtStart() await threadMemorySeal.loadAtStart(threadMemory.journalFacts()) if (shuttingDown) return await deliveryQueue.start()')
    expect(SERVER_CODE.slice(onlyCallOf('deliveryQueue\\.startMaintenance'), onlyCallOf('threadMemory\\.startMaintenance')).replace(/\s+/g, ' ').trim()).toBe('deliveryQueue.startMaintenance(testTimers.queueCompactIntervalMs)')
    expect(onlyCallArgs('threadMemory\\.startMaintenance')).toEqual(['testTimers.queueCompactIntervalMs'])
  })

  test('actual backlog and held-stamp adapters read the live queue and its retention-only stamps', async () => {
    const props = onlyCallProps(factory)
    const adapter = expression<() => {
      backlog: NonNullable<ThreadMemoryModule.ThreadMemoryOptions['acceptanceBacklog']>
      held: NonNullable<ThreadMemoryModule.ThreadMemoryOptions['heldStamps']>
      set(queue?: Pick<DeliveryQueue, 'hasAcceptanceBacklog' | 'onAcceptanceBacklogCleared' | 'memoryHoldStamps' | 'unresolvedHolds'>): void
    }>(`() => { let deliveryQueue;
      const backlog = (${props.get('acceptanceBacklog')}), held = (${props.get('heldStamps')});
      return { backlog, held, set: value => { deliveryQueue = value } };
    }`, {})()
    const key = THREAD_PERSONAS.primary, other = THREAD_PERSONAS.secondary, fact = threadJoin()
    const cleared: string[] = []
    expect(adapter.backlog.has(key)).toBe(false)
    adapter.backlog.onCleared(key, () => cleared.push('absent'))()
    expect(adapter.held(key)).toEqual([])
    const root = mkdtempSync(join(tmpdir(), 'cscb-backlog-wiring-'))
    const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const io = durableIo({ before(step) {
      if (step.op === 'fsync' && step.path === queuePath(root, key)) {
        reached.resolve(); return release.promise
      }
    } })
    const queue = await makeQueue(root, { fs: io.fs })
    let pending: ReturnType<DeliveryQueue['acceptDecided']> | undefined
    try {
      adapter.set(queue)
      expect(adapter.backlog.has(key)).toBe(queue.hasAcceptanceBacklog!(key))
      expect(adapter.backlog.has(key)).toBe(false)
      const input = heldSlackInput(memoryHold(fact.at, { stamp: fact.stamp }), { channel: fact.channel })
      pending = queue.acceptDecided(key, input.key, () => ({ store: input }), undefined)
      await reached.promise
      expect(adapter.backlog.has(key)).toBe(queue.hasAcceptanceBacklog!(key))
      expect(adapter.backlog.has(key)).toBe(true)
      expect(adapter.backlog.has(other)).toBe(false)
      const stamps = [{ channel: fact.channel, stamp: fact.stamp }]
      expect(adapter.held(key)).toEqual(queue.memoryHoldStamps!(key))
      expect(adapter.held(key)).toEqual(stamps)
      expect(adapter.held(other)).toEqual([])
      const unsubscribe = adapter.backlog.onCleared(key, () => cleared.push(key))
      adapter.backlog.onCleared(key, () => cleared.push('cancelled'))()
      adapter.backlog.onCleared(other, () => cleared.push(other))()
      expect(cleared).toEqual([other])
      release.resolve(); expect((await pending).status).toBe('accepted')
      expect(adapter.backlog.has(key)).toBe(false)
      expect(adapter.backlog.has(key)).toBe(queue.hasAcceptanceBacklog!(key))
      expect(cleared).toEqual([other, key])
      unsubscribe()
      expect(adapter.held(key)).toEqual(stamps)
      // A replacement live holder exposes stamps absent from unresolvedHolds.
      const retained = [...stamps, { channel: THREAD_CHANNELS.secondary, stamp: fact.stamp }]
      const reads: string[] = []
      adapter.set({ memoryHoldStamps: k => { reads.push(k); return retained },
        unresolvedHolds: () => { throw new Error('retention adapter must use memoryHoldStamps') } })
      expect(adapter.held(key)).toEqual(retained)
      expect(reads).toEqual([key])
      adapter.set()
      expect(adapter.backlog.has(key)).toBe(false)
      expect(adapter.held(key)).toEqual([])
    } finally {
      release.resolve(); await pending; await queue.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('thread-view subscription and awaited activation follow the recovered choice adapter and precede membership, connections and bring-up', () => {
    const subscription = onlyCallOf('subscribeThreadView')
    // This closed list of calls starts no save in the listener: the owners schedule work.
    expect(splitTopLevel(callArguments(SERVER_CODE, subscription))).toEqual(['() => { if (shuttingDown) return threadMemory?.published() for (const persona of personaConfig?.personas.filter(isSupportedPersona) ?? []) { ownPostJoins?.onSharedStatePublished(persona.key) if (threadMemoryWorkAllowed(persona.key)) ownPostLookups?.kick(persona.key) } for (const key of deliveryQueue?.keys() ?? []) { if (getAppliedPersona(key)) void memoryHolds?.retryPending(key).catch(() => {}) } }'])
    expect(callsOf('ownPostJoins\\?\\.onSharedStatePublished')).toHaveLength(1)
    expect(SERVER_CODE.slice(0, subscription).endsWith('reload.sharedChannels()!.')).toBe(true)
    const activation = onlyCallOf('threadMemory\\.activate')
    expect(atMainTopLevel(SERVER_CODE, activation)).toBe(true)
    expect(SERVER_CODE.slice(activation - 6, activation)).toBe('await ')
    const points = [startResolution(SERVER_CODE).assignAt, onlyCallOf('createChannelDeliveryStore'), subscription, activation,
      onlyCallOf('createChannelMembership'), onlyCallOf('createPersonaConnectionManager'), startResolution(SERVER_CODE).bringUpAt]
    expect(points).toEqual([...points].sort((a, b) => a - b))
    expect(onlyCallProps('createPersonaRouting').get('threadStampUndecided')).toBe("(key, channel) => reloadController?.sharedChannels()?.channelStamp(key, channel)?.kind === 'undecided'")
    expect(Object.fromEntries(objectProperties(onlyCallProps('createPersonaRouting').get('threadStampEpisodes')!))).toEqual({
      begin: '(key, channel) => personaEpisodes?.threadStampUndecided.begin(key, channel) ?? false',
      end: '(key, channel) => personaEpisodes?.threadStampUndecided.end(key, channel)',
    })
  })

  test('later bring-up loads the key and every teardown forget runs through the isolation helper', () => {
    const props = onlyCallProps('createPersonaLifecycle')
    // Recovery, then the Post Hold release and, after it, k8's bring-up resolution, both detached.
    expect(props.get('loadThreadMemory')).toBe(`async key => { if (!threadMemoryWorkAllowed(key)) return await threadMemory?.loadKey(key) if (threadMemoryWorkAllowed(key) && deliveryQueue && threadMemory) { ${recovery}(key, deliveryQueue, threadMemory) void postHolds?.releaseUntracked(key).then(() => { if (threadMemoryWorkAllowed(key)) return memoryHolds?.resolve(key, 'recovered') }).catch(() => {}) ownPostLookups?.kick(key) } }`)
    expect(importSource(SERVER_CODE, 'forgetPersonaState')).toBe('./persona-lifecycle.ts')
    const args = splitTopLevel(onlyCallArguments(props.get('routing')!, 'forgetPersonaState'))
    expect(args[0]).toBe('key')
    expect(splitTopLevel(args[1]!.slice(1, -1))).toEqual([
      'k => personaRouting.forget(k)', 'k => deliveryReporting?.forget(k)', 'k => sharedStateReporting?.forget(k)', 'k => deliveryPreparation?.forget(k)',
      'k => deliveryEngines?.forget(k)', 'k => deliveryLifecycle?.forget(k)', 'k => memoryHolds?.forget(k)', 'k => postHolds?.forget(k)',
      'k => threadMemoryRetries?.forget(k)', 'k => ownPostLookups?.forget(k)', 'k => ownPostJoins?.forget(k)', 'k => threadMemory?.forget(k)',
    ])
    expect(props.get('routing')).toContain('forget: key => forgetPersonaState(key, [')
    const teardown = objectProperties(onlyCallProps('createReloadController').get('lifecycle')!).get('teardown')!
    const removalForgets = indicesOf(/(?<![\w.$])forgetPersonaState\s*\(/g, teardown).map(at => splitTopLevel(callArguments(teardown, at)))
    expect(removalForgets.map(([key, list]) => [key, splitTopLevel(list!.slice(1, -1))])).toEqual([
      ['persona.key', ['key => ownPostLookups?.forget(key)', 'key => ownPostJoins?.forget(key)']],
      ['persona.key', ['key => postHolds?.forget(key)', 'key => memoryHolds?.forget(key)']],
    ])
  })

  test('start recovers every queue key immediately after activation, isolates each failure, and precedes all intake wiring', () => {
    expect(importSource(SERVER_CODE, recovery)).toBe('./thread-join-recovery.ts')
    const recoveries = callsOf(recovery)
    expect(recoveries).toHaveLength(2)
    expect(withinCall(recoveries, onlyCallOf('createPersonaLifecycle'))).toBe(1)
    const startRecovery = recoveries.find(at => withinCall([at], onlyCallOf('createPersonaLifecycle')) === 0)!
    // The start's recovery is the one module-scope step, run by main for every queue key right after activation.
    const step = moduleFunction(START_RECOVERY_STEP)
    expect(startRecovery).toBeGreaterThan(step.start)
    expect(startRecovery).toBeLessThan(step.end)
    const activation = onlyCallOf('threadMemory\\.activate')
    const membership = onlyCallOf('createChannelMembership')
    expect(SERVER_CODE.slice(activation, membership).replace(/\s+/g, ' ').trim()).toBe(
      `threadMemory.activate() if (shuttingDown) return for (const persona of personaConfig.personas.filter(isSupportedPersona)) ownPostLookups?.journalRead(persona.key) for (const key of deliveryQueue.keys()) ${START_RECOVERY_STEP}(key) queueStartRecovered = true for (const persona of personaConfig.personas.filter(isSupportedPersona)) ownPostLookups?.kick(persona.key) channelMembership =`,
    )
    const stepCalls = indicesOf(new RegExp(`(?<!function\\s+)\\b${START_RECOVERY_STEP}\\s*\\(`, 'g'), SERVER_CODE)
    expect(stepCalls).toHaveLength(2)
    const startCall = stepCalls.find(at => insideMain(at) && withinCall([at], onlyCallOf('createDeliveryQueue')) === 0)!
    expect(startCall).toBeLessThan(onlyCallOf('createPersonaConnectionManager'))
    expect(startCall).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    // The other call is a journal loaded after start, in its loading turn.
    expect(withinCall(stepCalls, onlyCallOf('createDeliveryQueue'))).toBe(1)
    expect(splitTopLevel(callArguments(SERVER_CODE, startRecovery))).toEqual(['key', 'queue', 'threadMemory'])
    expect(step.body).toContain('const queue = deliveryQueue')
    const bringUp = recoveries.find(at => at !== startRecovery)!
    expect(splitTopLevel(callArguments(SERVER_CODE, bringUp))).toEqual(['key', 'deliveryQueue', 'threadMemory'])
  })

  test('the actual start loop uses the shared recovery step for every key and preserves retained item order after one key throws', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-join-wiring-'))
    const queue = await makeQueue(root)
    const preparation = createDeliveryPreparation({ queue, clientFor: () => undefined,
      resolveUserName: async (_key, user) => user, clock: createFakeClock(),
    })
    try {
      const facts = [threadJoin({ root: THREAD_ROOTS.secondary, source: 'broadcast' }), threadJoin()]
      for (const key of Object.values(THREAD_PERSONAS)) {
        for (const fact of facts) {
          const stored = await queue.accept(key, slackInput({ channel: fact.channel, ts: fact.root,
            key: { chat_id: fact.channel, ts: fact.root }, via: fact.source as 'mention' | 'broadcast',
            thread_join: { thread_ts: fact.root, stamp: fact.stamp, at: fact.at },
          }))
          expect(stored.status).toBe('accepted')
        }
        await preparation.prepare(key, queue.items(key)[0]!)
        await queue.append(key, deliveredRecord(1))
        expect(queue.items(key).map(item => item.delivered)).toEqual([true, false])
      }
      const loop = new Function('deliveryQueue', 'threadMemory', recovery, 'postHolds', 'threadMemoryWorkAllowed', 'memoryHolds', startJoinRecoveryLoop())
      const releases: string[] = [], resolutions: unknown[][] = [], compactions: string[] = []
      const pending = Promise.withResolvers<'resolved'>()
      const reads: string[] = [], recovered: Array<[string, readonly ThreadMemoryModule.ThreadJoin[]]> = []
      loop({ keys: () => queue.keys(), items: (key: string) => { reads.push(key); return queue.items(key) }, compact: async (key: string) => { compactions.push(key) } }, {
        recoverJoins(key: string, candidates: readonly ThreadMemoryModule.ThreadJoin[]) {
          recovered.push([key, candidates])
          if (key === THREAD_PERSONAS.primary) throw new Error('fixture recovery failed')
        },
      }, recoverQueuedJoins, { releaseUntracked: async (key: string) => { releases.push(key) } }, () => true,
      { resolve: (...args: unknown[]) => { resolutions.push(args); return pending.promise } })
      // A failed key does not stop later recovery or its own release, and a pending resolution
      // does not keep the loop open or gate intake. The failed key's Memory Holds wait for its
      // bring-up, so its releases are compacted here; k8 compacts after its own resolution.
      expect(releases).toEqual([THREAD_PERSONAS.primary, THREAD_PERSONAS.secondary])
      await createFakeClock().flush()
      expect(resolutions).toEqual([[THREAD_PERSONAS.secondary, 'recovered', true]])
      expect(compactions).toEqual([THREAD_PERSONAS.primary])
      pending.resolve('resolved'); await createFakeClock().flush()
      expect(compactions).toEqual([THREAD_PERSONAS.primary])
      expect(reads).toEqual([THREAD_PERSONAS.primary, THREAD_PERSONAS.secondary])
      expect(recovered).toEqual([[THREAD_PERSONAS.primary, facts], [THREAD_PERSONAS.secondary, facts]])
    } finally {
      await preparation.stop()
      await queue.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })

  const assertShutdownOrder = (source: string): void => {
    const code = source.slice(...shutdownBody(source))
    const tree = ts.createSourceFile('shutdown-body.ts', code, ts.ScriptTarget.Latest, true)
    const calls: ts.CallExpression[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) calls.push(node)
      ts.forEachChild(node, visit)
    }
    visit(tree)
    const call = (name: string) => {
      const matches = calls.filter(node => node.expression.getText(tree).replaceAll('?.', '.') === name)
      expect(matches).toHaveLength(1)
      return matches[0]!
    }
    const sequence = [
      'deliveryQueue.stop', 'threadMemoryRetries.stopKeys', 'ownPostLookups.stop',
      'ownPostJoins.stop', 'unsubscribeThreadMemory', 'threadMemory.quiesce',
      'threadMemorySeal.writeShutdown', 'threadMemory.stop', 'threadMemorySeal.stop',
      'threadMemoryRetries.stopSeal',
    ].map(call)
    const owners = sequence.map(node => {
      let statement: ts.Node = node
      while (statement.parent !== tree) statement = statement.parent
      return statement
    })
    const positions = owners.map(node => tree.statements.indexOf(node as ts.Statement))
    expect(positions.every((position, i) => i === 0 || position > positions[i - 1]!)).toBe(true)
    for (let i = 0; i < owners.length; i++) {
      const owner = owners[i]!
      if (i === 6) {
        expect(ts.isIfStatement(owner)).toBe(true)
        const guard = owner as ts.IfStatement
        expect(guard.expression.getText(tree).replace(/\s+/g, ' ')).toBe('threadMemorySeal?.loadedAtStart() && threadMemory')
        expect(guard.elseStatement).toBeUndefined()
        // The write is directly awaited in the guarded block, never gated by dry run.
        expect(ts.isBlock(guard.thenStatement)).toBe(true)
        expect(sequence[i]!.parent.kind).toBe(ts.SyntaxKind.AwaitExpression)
        let writeStatement: ts.Node = sequence[i]!
        while (!ts.isVariableStatement(writeStatement) && !ts.isExpressionStatement(writeStatement)) writeStatement = writeStatement.parent
        expect(writeStatement.parent).toBe(guard.thenStatement)
      } else {
        expect(ts.isExpressionStatement(owner)).toBe(true)
        const expression = (owner as ts.ExpressionStatement).expression
        const awaited = [0, 5, 7, 8].includes(i)
        expect(ts.isAwaitExpression(expression)).toBe(awaited)
        expect(awaited ? (expression as ts.AwaitExpression).expression : expression).toBe(sequence[i]!)
      }
    }
  }

  test('shutdown awaits queue drain and quiescence, seals all known stores only after load, then stops memory and seal even in dry run', () => {
    assertShutdownOrder(SERVER_CODE)
    // Local names and diagnostic text inside the seal block are irrelevant.
    assertShutdownOrder(SERVER_CODE.replaceAll('shutdownEntries', 'entriesForShutdown').replaceAll('const completed =', '/* harmless comment */ const completed ='))
  })

  test.each([
    ['missing drain', (code: string) => code.replace('await deliveryQueue?.stop()', 'void 0')],
    ['duplicate memory stop', (code: string) => code.replace('await threadMemory?.stop()', 'await threadMemory?.stop(); await threadMemory?.stop()')],
    ['quiescence moved after sealing', (code: string) => code.replace('await threadMemory?.quiesce()', '').replace('await threadMemory?.stop()', 'await threadMemory?.quiesce(); await threadMemory?.stop()')],
    ['missing loaded-at-start guard', (code: string) => code.replace('threadMemorySeal?.loadedAtStart() && threadMemory', 'threadMemory')],
    ['missing memory guard', (code: string) => code.replace('threadMemorySeal?.loadedAtStart() && threadMemory', 'threadMemorySeal?.loadedAtStart()')],
    ['dry-run-gated shutdown', (code: string) => {
      const [start, end] = shutdownBody(code)
      return code.slice(0, start) + 'if (!DRY_RUN) {' + code.slice(start, end) + '}' + code.slice(end)
    }],
  ] as const)('shutdown audit rejects %s', (_label, mutate) => {
    expect(() => assertShutdownOrder(mutate(SERVER_CODE))).toThrow()
  })
})

describe('Thread Memory failure wiring', () => {
  const key = THREAD_PERSONAS.primary

  test('one retry owner precedes reads; one reporter follows delivery reporting and precedes replay and bring-up', () => {
    for (const [factory, path, holder] of [
      ['createThreadMemoryRetries', './thread-memory-retry.ts', 'threadMemoryRetries'],
      ['createThreadMemoryReporting', './thread-memory-reports.ts', 'threadMemoryReporting'],
    ]) {
      expect(importSource(SERVER_CODE, factory!)).toBe(path!)
      declaredOnce(holder!)
      expect(assignmentsTo(holder!).map(({ value }) => value)).toEqual([`${factory}({`])
      expect(atMainTopLevel(SERVER_CODE, onlyCallOf(factory!))).toBe(true)
    }
    const retryAt = onlyCallOf('createThreadMemoryRetries'), reportAt = onlyCallOf('createThreadMemoryReporting')
    expect(retryAt).toBeGreaterThan(onlyCallOf('createThreadMemory'))
    expect(retryAt).toBeLessThan(onlyCallOf('threadMemory\\.readAtStart'))
    expect(reportAt).toBeGreaterThan(onlyCallOf('createDeliveryReporting'))
    expect(reportAt).toBeLessThan(SERVER_CODE.indexOf(threadMemoryReplay().split('\n')[0]!))
    expect(reportAt).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    const retries = onlyCallProps('createThreadMemoryRetries')
    expect([...retries.keys()].sort()).toEqual(['canRun', 'clock', 'flush', 'retryRead', 'sealFlush', 'firstRead', 'onEvent'].sort())
    expect(retries.get('canRun')).toBe('threadMemoryWorkAllowed')
    expect(retries.get('clock')).toBe('SYSTEM_PERSONA_CONNECTION_CLOCK')
    expect(retries.get('flush')).toBe('key => threadMemory!.flush(key)')
    expect(retries.get('retryRead')).toBe('key => threadMemory!.retryRead(key)')
    expect(retries.get('sealFlush')).toBe('() => threadMemorySeal!.flush()')
    expect(Object.fromEntries(onlyCallProps('createThreadMemoryReporting'))).toEqual({
      episodes: constOf('createPersonaEpisodes'), persona: 'getAppliedPersona', log: 'line => console.error(line)',
      threadHybridChannels: 'key => reload.sharedChannels()?.threadView().threadHybridChannels(key) ?? []',
      outage: 'key => threadMemory!.outage(key)',
    })
  })

  test.each(['none', 'reporter', 'retry'] as const)('dispatcher routes isolate consumers, throwing=%s', throwing => {
    const wiring = threadMemoryWiring(), reported: unknown[][] = [], retried: unknown[][] = []
    const report = (source: string) => (...args: unknown[]) => {
      reported.push([source, ...args]); if (throwing === 'reporter') throw new Error('fixture report refused')
    }
    const retry = (series: string) => (...args: unknown[]) => {
      retried.push([series, ...args]); if (throwing === 'retry') throw new Error('fixture retry refused')
    }
    const outage = { unknown: true, unsaved: 1, missing: false }
    wiring.set({ threadMemory: { outage: () => outage },
      threadMemoryReporting: { close() {}, threadMemoryEvent: report('memory'), sealEvent: report('seal'), retryEvent: report('retry'), holdsEvent: report('holds'), lookupEvent: report('lookup'), startupFindings: report('findings') },
      threadMemoryRetries: { appendFailed: retry('append'), readFailed: retry('read'), sealWriteFailed: retry('seal'), forget() {}, stopKeys() {}, stopSeal() {} },
    })
    const error = new Error('fixture unavailable'), path = 'fixture-journal'
    const memoryEvents: ThreadMemoryModule.ThreadMemoryEvent[] = [
      { type: 'append-failed', key, path, step: 'journal-append', error, noticeOnly: false },
      { type: 'append-failed', key, path, step: 'journal-append', error, noticeOnly: true },
      { type: 'creation-failed', key, path, step: 'journal-header', error },
      { type: 'read-failed', key, path, error }, { type: 'saved-after-failure', key, path },
      { type: 'outage-settled', key, path },
      { type: 'compaction-failed', key, path, step: 'journal-rewrite', error },
      { type: 'compacted', key, path, outcome: 'rewritten' },
    ]
    const seal: ThreadMemorySealModule.ThreadMemorySealEvent = { type: 'seal-write-failed', path, error, unsynced: false }
    const retryEvent: ThreadMemoryRetryEvent = { type: 'read-after-retries', key, attempts: 1 }
    const holds: Array<Parameters<MemoryReporter['holdsEvent']>[0]> = [
      { type: 'resolution-failed', key, error }, { type: 'resolution-saved', key }, { type: 'release-failed', key, seq: 1, error },
    ]
    const lookup: OwnPostLookupModule.OwnPostLookupEvent = { kind: 'joins-lost', key, channel: THREAD_CHANNELS.primary, threads: [], cause: 'unmatched' }
    memoryEvents.forEach(wiring.memory); wiring.seal(seal); wiring.retry(retryEvent); holds.forEach(wiring.holds); wiring.lookup(lookup)
    expect(reported).toEqual([...memoryEvents.map(event => ['memory', event, outage]), ['seal', seal], ['retry', retryEvent, outage], ...holds.map(event => ['holds', event]), ['lookup', lookup]])
    expect(retried).toEqual([['append', key], ['append', key], ['append', key], ['read', key], ['seal']])
    assertNoLeak([reported, retried])
  })

  test.each([false, true])('real reporter deduplicates seal logs while every failure independently reaches retry; logger throws=%s', async throwLog => {
    const wiring = threadMemoryWiring(), clock = createFakeClock(), logs: string[] = [], posts: string[] = [], retried: string[] = []
    const episodes = createPersonaEpisodes({ clock, log: line => logs.push(line), sink: (_key, text) => { posts.push(text) } })
    const reporting = createThreadMemoryReporting({ episodes, log(line) { logs.push(line); if (throwLog) throw new Error('fixture logger refused') },
      persona: () => ({ key, name: key }), threadHybridChannels: () => [], outage: () => ({ unknown: false, unsaved: 0, missing: false }) })
    const path = 'fixture-seal', error = new Error('fixture seal unavailable')
    wiring.set({ personaEpisodes: episodes, threadMemoryRetries: {
      appendFailed() {}, readFailed() {}, sealWriteFailed() { retried.push('seal') }, forget() {}, stopKeys() {}, stopSeal() {},
    } })
    wiring.start(reporting, { startupFindings: () => [] })
    try {
      for (const unsynced of [false, true, false]) wiring.seal({ type: 'seal-write-failed', path, error, unsynced })
      expect(retried).toEqual(['seal', 'seal', 'seal'])
      expect(logs).toEqual([buildThreadMemorySealNotSavedLine(path, error, false)])
      wiring.seal({ type: 'seal-written', path }); wiring.seal({ type: 'seal-written', path })
      wiring.seal({ type: 'seal-write-failed', path, error, unsynced: false })
      expect(retried).toEqual(['seal', 'seal', 'seal', 'seal'])
      expect(logs).toEqual([buildThreadMemorySealNotSavedLine(path, error, false), buildThreadMemorySealSavedLine(path), buildThreadMemorySealNotSavedLine(path, error, false)])
      expect(posts).toEqual([]); assertNoLeak([logs, posts, retried])
    } finally { reporting.close(); episodes.close(); await clock.flush(); expect(clock.pendingCount()).toBe(0) }
  })

  test.each(['shutdown', 'episodes closed'] as const)('ordinary seal failures cannot rearm shared retries during %s', state => {
    const wiring = threadMemoryWiring(), retried: string[] = []
    wiring.set({ shuttingDown: state === 'shutdown',
      personaEpisodes: { isClosed: () => state === 'episodes closed', teardownWindowState: () => 'none' },
      threadMemoryRetries: { appendFailed() {}, readFailed() {}, sealWriteFailed() { retried.push('seal') }, forget() {}, stopKeys() {}, stopSeal() {} },
    })
    wiring.seal({ type: 'seal-write-failed', path: 'fixture', error: new Error('late ordinary failure'), unsynced: true })
    expect(retried).toEqual([])
  })

  test('shutdown closes ordinary reporting after persona episodes and before draining or writing the final seal', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const close = onlyCallOf('threadMemoryReporting\\?\\.close')
    expect(close).toBeGreaterThan(start); expect(close).toBeLessThan(end)
    expect(close).toBeGreaterThan(onlyCallOf('personaEpisodes\\?\\.close'))
    expect(close).toBeLessThan(onlyCallOf('memoryHolds\\?\\.stop'))
    expect(callArguments(SERVER_CODE, close)).toBe('')
  })

  test('startup replays all five sources in observation order, once, before retained seal findings', () => {
    const wiring = threadMemoryWiring(), seen: unknown[][] = []
    let outage = { unknown: true, unsaved: 2, missing: false }
    wiring.set({ threadMemory: { outage: () => outage } })
    const memory: ThreadMemoryModule.ThreadMemoryEvent = { type: 'read', key, path: 'fixture', firstSuccessfulRead: true }
    const retry: ThreadMemoryRetryEvent = { type: 'read-after-retries', key, attempts: 1 }
    const seal: ThreadMemorySealModule.ThreadMemorySealEvent = { type: 'seal-write-failed', path: 'fixture', error: new Error('fixture failure'), unsynced: true }
    const holds: Parameters<MemoryReporter['holdsEvent']>[0] = { type: 'resolution-failed', key, error: new Error('fixture failure') }
    const lookup: OwnPostLookupModule.OwnPostLookupEvent = { kind: 'joins-lost', key, channel: THREAD_CHANNELS.primary, threads: [THREAD_ROOTS.primary], cause: 'ambiguous' }
    const finding: ThreadMemorySealModule.ThreadMemorySealFinding = { key, case: 'unclean-stop', wording: 'unclean' }
    const lost: ThreadMemorySealModule.ThreadMemoryOwnPostLossFinding = { key, case: 'own-post-joins-lost', threads: [{ channel: THREAD_CHANNELS.primary, root: THREAD_ROOTS.primary }] }
    wiring.seal({ type: 'own-post-joins-lost', ...lost })
    wiring.memory(memory); wiring.seal({ type: 'changed-while-stopped', ...finding }); wiring.retry(retry); wiring.seal(seal); wiring.lookup(lookup); wiring.holds(holds)
    const completion: ThreadMemoryModule.ThreadMemoryEvent = { type: 'compacted', key, path: 'fixture', outcome: 'skipped' }
    const resolved: Parameters<MemoryReporter['holdsEvent']>[0] = { type: 'resolution-saved', key }
    wiring.memory(completion); wiring.holds(resolved); wiring.seal({ type: 'seal-written', path: 'fixture' })
    const observed = outage
    outage = { unknown: false, unsaved: 0, missing: false }
    const record = (source: string) => (...args: unknown[]) => { seen.push([source, ...args]) }
    const reporting: MemoryReporter = { close() {}, threadMemoryEvent: record('memory'), retryEvent: record('retry'), sealEvent: record('seal'), holdsEvent: record('holds'), lookupEvent: record('lookup'), startupFindings: record('findings') }
    wiring.start(reporting, { startupFindings: () => [finding, lost] })
    expect(seen).toEqual([['memory', memory, observed], ['retry', retry, observed], ['seal', seal], ['lookup', lookup], ['holds', holds],
      ['memory', completion, observed], ['holds', resolved], ['seal', { type: 'seal-written', path: 'fixture' }], ['findings', [finding, lost]]])
    expect(wiring.buffered()).toEqual([])
    seen.length = 0
    wiring.start(reporting, { startupFindings: () => [] })
    expect(seen).toEqual([['findings', []]])
    // A finding from a later first read still reaches the live reporter.
    wiring.seal({ type: 'changed-while-stopped', ...finding })
    expect(seen.at(-1)).toEqual(['seal', { type: 'changed-while-stopped', ...finding }])
    assertNoLeak(seen)
  })

  test.each([false, true])('overlapping real read/write outage reports one recovery; buffered=%s', async buffered => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-replay-wiring-')), io = threadFsControls(root), wiring = threadMemoryWiring()
    const clock = createFakeClock(), posts: string[] = [], logs: string[] = [], events: ThreadMemoryModule.ThreadMemoryEvent[] = []
    clock.settleOn(io.durable)
    seedThreads(root, [threadHeader()])
    const episodes = createPersonaEpisodes({ clock, sink: (_key, text) => { posts.push(text) }, log: line => logs.push(line) })
    const memory = createThreadMemory({ stateDir: root, fs: io.fs, canRun: wiring.canRun, appliedKeys: () => [key], markerKeys: () => [key],
      stamp: () => ({ kind: 'decided', ...THREAD_STAMP }), threadHybridChannels: () => [THREAD_CHANNELS.primary],
      setCreated: () => ({ kind: 'saved' }), clearCreated: () => ({ kind: 'saved' }),
      onEvent(event) { events.push(event); wiring.memory(event) },
    })
    const persona = { name: key, key }, channels = [THREAD_CHANNELS.primary], ref = renderPersonaRef(persona.name, key)
    const reporting = createThreadMemoryReporting({ episodes, log: line => logs.push(line), persona: () => persona, threadHybridChannels: () => channels, outage: k => memory.outage(k) })
    wiring.set({ threadMemory: memory })
    try {
      if (!buffered) wiring.start(reporting, { startupFindings: () => [] })
      io.fail('readFileSync'); memory.readAtStart(); await memory.activate()
      memory.recoverJoins(key, [threadJoin()])
      io.heal(); expect(await memory.retryRead(key)).toBe('read')
      expect(memory.outage(key).unsaved).toBeGreaterThan(0)
      io.fail('writeSync'); memory.retryPendingJoins(key); await clock.flush()
      const failed = events.find((event): event is Extract<ThreadMemoryModule.ThreadMemoryEvent, { type: 'append-failed' | 'creation-failed' }> => event.type === 'append-failed')!
      expect(failed).toBeDefined()
      io.heal(); expect(await memory.flush(key)).toEqual({ kind: 'saved' })
      expect(memory.outage(key)).toEqual({ unknown: false, unsaved: 0, missing: false })
      const compactionError = io.fail('rename'); await memory.compact(key); await memory.compact(key)
      io.heal(); await memory.compact(key)
      const recurrence = io.fail('rename'); await memory.compact(key)
      io.heal(); await memory.compact(key)
      const resolutionError = new Error('fixture resolution append failed')
      wiring.holds({ type: 'resolution-failed', key, error: resolutionError })
      wiring.holds({ type: 'resolution-saved', key })
      if (buffered) {
        expect(posts).toEqual([])
        expect(wiring.buffered().find(value => value.event.type === 'read')!.outage!.unsaved).toBeGreaterThan(0)
        wiring.start(reporting, { startupFindings: () => [] })
      }
      expect(posts).toEqual([
        buildThreadMemoryUnreadableNotice(ref, channels, failed.path),
        buildThreadMemoryNotSavedNotice(ref, channels, failed.path, failed.step, failed.error),
        buildThreadMemoryRecoveredNotice(ref, channels),
      ])
      expect(logs.slice(3)).toEqual([
        buildThreadMemoryCompactionFailedLine(key, threadPath(root), 'journal-rewrite', compactionError),
        buildThreadMemoryCompactionRecoveredLine(key, threadPath(root)),
        buildThreadMemoryCompactionFailedLine(key, threadPath(root), 'journal-rewrite', recurrence),
        buildThreadMemoryCompactionRecoveredLine(key, threadPath(root)),
        buildThreadMemoryHoldsNotResolvedLine(key, resolutionError), buildThreadMemoryHoldsResolvedLine(key),
      ])
      const prior = [...logs]
      wiring.start(reporting, { startupFindings: () => [] }); expect(logs).toEqual(prior)
      assertNoLeak([posts, logs, events])
    } finally { reporting.close(); episodes.close(); await memory.stop(); rmSync(root, { recursive: true, force: true }) }
  })

  test('live read captures its boundary before a held resolution and flush, then kicks only after both settle', async () => {
    const wiring = threadMemoryWiring(), clock = createFakeClock(), calls: unknown[][] = []
    const resolving = Promise.withResolvers<'resolved'>(), flushing = Promise.withResolvers<ThreadMemoryModule.ThreadMemoryWriteResult>()
    const readAt = clock.now()
    wiring.set({ reloadController: { sharedChannels: () => ({}) }, getAppliedPersona: () => ({ key }),
      ownPostLookups: { journalRead(k) { calls.push(['read', k, clock.now()]) }, kick(k) { calls.push(['kick', k, clock.now()]) } },
      threadMemory: { outage: () => ({ unknown: false, unsaved: 0, missing: false }),
        retryPendingJoins(k) { calls.push(['judge', k]) }, flush(k) { calls.push(['flush', k]); return flushing.promise } },
      memoryHolds: { forget() {}, resolve(k, mode) { calls.push(['resolve', k, mode]); return resolving.promise } },
    })
    wiring.memory({ type: 'read', key, path: 'fixture', firstSuccessfulRead: true })
    const work = wiring.firstRead(key, () => true)
    expect(calls).toEqual([['read', key, readAt], ['judge', key], ['resolve', key, 'live']])
    await clock.advance(THREAD_MEMORY_RETRY_MIN_MS)
    resolving.resolve('resolved'); await clock.flush()
    expect(calls).toEqual([['read', key, readAt], ['judge', key], ['resolve', key, 'live'], ['flush', key]])
    await clock.advance(THREAD_MEMORY_RETRY_MIN_MS)
    flushing.resolve({ kind: 'saved' }); await work
    expect(calls).toEqual([['read', key, readAt], ['judge', key], ['resolve', key, 'live'], ['flush', key], ['kick', key, clock.now()]])
  })

  test.each(['startup', 'shutdown', 'submitted', 'closed', 'capture-throws'] as const)('read capture is fenced or isolated: %s', state => {
    const wiring = threadMemoryWiring(), captured: string[] = []
    wiring.set({ reloadController: { sharedChannels: () => state === 'startup' ? undefined : {} },
      shuttingDown: state === 'shutdown',
      personaEpisodes: { isClosed: () => state === 'closed', teardownWindowState: () => state === 'submitted' ? 'submitted' : 'none' },
      ownPostLookups: { journalRead(k) { captured.push(k); throw new Error('fixture capture failure') } },
    })
    const event: ThreadMemoryModule.ThreadMemoryEvent = { type: 'read', key, path: 'fixture', firstSuccessfulRead: true }
    wiring.memory(event)
    expect(captured).toEqual(state === 'capture-throws' ? [key] : [])
    // Capture failure must still deliver the read to reporting.
    expect(wiring.buffered().map(value => value.event)).toEqual([event])
  })

  test.each(['none', 'judge', 'resolve', 'flush-failed', 'flush-throws', 'kept-unsaved', 'kept-empty'] as const)('firstRead uses current holders and isolates ordered steps: %s', async failure => {
    const wiring = threadMemoryWiring(), calls: unknown[][] = [], clock = createFakeClock()
    const deps = wiring.retryDeps(clock)
    expect(deps.clock).toBe(clock)
    wiring.set({ getAppliedPersona: () => ({ key }), shuttingDown: false })
    await wiring.firstRead(key, () => true) // before the memory/resolver holders exist
    for (const life of ['first', 'replacement']) {
      wiring.set({ threadMemory: {
        outage: () => ({ unknown: false, unsaved: failure === 'kept-unsaved' ? 1 : 0, missing: false }),
        retryPendingJoins(k) { calls.push([life, 'judge', k]); if (failure === 'judge') throw new Error('fixture judge refused') },
        async retryRead(k) { calls.push([life, 'read', k]); return 'read' },
        async flush(k) { calls.push([life, 'flush', k]); if (failure === 'flush-throws') throw new Error('fixture flush refused'); return { kind: failure === 'flush-failed' ? 'failed' : failure.startsWith('kept-') ? 'kept' : 'saved' } },
      }, memoryHolds: { forget() {}, async resolve(...args) { calls.push([life, 'resolve', ...args]); if (failure === 'resolve') throw new Error('fixture resolution refused'); return 'resolved' } },
      threadMemoryRetries: { appendFailed(k) { calls.push([life, 'retry', k]) }, readFailed() {}, sealWriteFailed() {}, forget() {}, stopKeys() {}, stopSeal() {} },
      ownPostLookups: { kick(k) { calls.push([life, 'lookup', k]) } },
      threadMemorySeal: { startupFindings: () => [], async flush() { calls.push([life, 'seal']); return { kind: 'written' } } } })
      await deps.firstRead(key, () => true)
      expect(calls.splice(0)).toEqual([[life, 'judge', key], [life, 'resolve', key, 'live'], [life, 'flush', key],
        ...(['flush-failed', 'flush-throws', 'kept-unsaved'].includes(failure) ? [[life, 'retry', key]] : []), [life, 'lookup', key]])
      await deps.retryRead(key); await deps.sealFlush()
      expect(calls.splice(0)).toEqual([[life, 'read', key], [life, 'seal']])
    }
  })

  test.each(['cancelled', 'shutdown', 'removed'] as const)('firstRead refuses initially and after awaited resolution: %s', async stop => {
    const wiring = threadMemoryWiring(), calls: string[] = [], pending = Promise.withResolvers<'resolved'>()
    let current = true
    const halt = () => {
      if (stop === 'cancelled') current = false
      if (stop === 'shutdown') wiring.set({ shuttingDown: true })
      if (stop === 'removed') wiring.set({ getAppliedPersona: () => undefined })
    }
    wiring.set({ shuttingDown: false, getAppliedPersona: () => ({ key }), ownPostLookups: { kick() { calls.push('lookup') } }, threadMemory: {
      outage: () => ({ unknown: false, unsaved: 0, missing: false }), retryPendingJoins() { calls.push('judge') },
      retryRead: async () => 'read', async flush() { calls.push('flush'); return { kind: 'failed' } },
    }, memoryHolds: { forget() {}, resolve() { calls.push('resolve'); return pending.promise } } })
    const work = wiring.firstRead(key, () => current)
    expect(calls).toEqual(['judge', 'resolve'])
    halt(); pending.resolve('resolved'); await work
    await wiring.firstRead(key, () => current)
    expect(calls).toEqual(['judge', 'resolve'])
  })

  test.each(['cancelled', 'shutdown', 'removed'] as const)('firstRead cannot start saving from a late kept flush after %s', async stop => {
    const wiring = threadMemoryWiring(), pending = Promise.withResolvers<ThreadMemoryModule.ThreadMemoryWriteResult>()
    const calls: string[] = []
    let current = true
    wiring.set({ getAppliedPersona: () => ({ key }), ownPostLookups: { kick() { calls.push('lookup') } }, threadMemory: {
      outage: () => ({ unknown: false, unsaved: 1, missing: false }),
      retryPendingJoins() {}, flush() { calls.push('flush'); return pending.promise },
    }, threadMemoryRetries: { appendFailed() { calls.push('append') }, readFailed() {}, sealWriteFailed() {}, forget() {}, stopKeys() {}, stopSeal() {} } })
    const work = wiring.firstRead(key, () => current)
    await createFakeClock().flush()
    expect(calls).toEqual(['flush'])
    if (stop === 'cancelled') current = false
    if (stop === 'shutdown') wiring.set({ shuttingDown: true })
    if (stop === 'removed') wiring.set({ getAppliedPersona: () => undefined })
    pending.resolve({ kind: 'kept' }); await work
    expect(calls).toEqual(['flush'])
  })

  test.each([false, true])('kept first-read hands off to one spaced save owner through publication; buffered=%s', async buffered => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-kept-wiring-')), io = threadFsControls(root), wiring = threadMemoryWiring()
    const clock = createFakeClock(), authority = makeSharedAuthority(root, threadConfig(root))
    clock.settleOn(io.durable)
    const posts: string[] = [], logs: string[] = [], events: ThreadMemoryModule.ThreadMemoryEvent[] = []
    const retriesSeen: ThreadMemoryRetryEvent[] = []
    seedThreads(root, [threadHeader()]); expect(authority.setThreadMemoryCreated(key).kind).toBe('saved')
    let undecided = false
    const episodes = createPersonaEpisodes({ clock, sink: (_key, text) => { posts.push(text) }, log: line => logs.push(line) })
    const memory = createThreadMemory({ stateDir: root, fs: io.fs, canRun: wiring.canRun,
      appliedKeys: () => authority.config().personas.map(p => p.key), markerKeys: () => authority.threadMemoryCreatedKeys(),
      stamp: (k, channel) => undecided ? { kind: 'undecided' } : authority.channelStamp(k, channel),
      threadHybridChannels: k => authority.threadView().threadHybridChannels(k),
      setCreated: k => authority.setThreadMemoryCreated(k), clearCreated: k => authority.clearThreadMemoryCreated(k),
      onEvent(event) { events.push(event); wiring.memory(event) },
    })
    wiring.set({ threadMemory: memory, personaEpisodes: episodes, getAppliedPersona: k => authority.config().personas.find(p => p.key === k) })
    const deps = wiring.retryDeps(clock), retries = createThreadMemoryRetries({ ...deps, onEvent(event) { retriesSeen.push(event); deps.onEvent?.(event) } })
    wiring.set({ threadMemoryRetries: retries })
    const reporting = createThreadMemoryReporting({ episodes, log: line => logs.push(line), persona: k => authority.config().personas.find(p => p.key === k),
      threadHybridChannels: k => authority.threadView().threadHybridChannels(k), outage: k => memory.outage(k) })
    try {
      if (!buffered) wiring.start(reporting, { startupFindings: () => [] })
      io.fail('readFileSync'); memory.readAtStart(); await memory.activate()
      const stamp = authority.channelStamp(key, THREAD_CHANNELS.primary)
      if (stamp?.kind !== 'decided' || !stamp.threadHybridSince) throw new Error('fixture requires a decided stamp')
      const fact = threadJoin({ stamp: { incarnation: stamp.incarnation, threadHybridSince: stamp.threadHybridSince } })
      expect(memory.addJoin(key, fact)).toBe(true)
      expect(await memory.saveJoins(key, [fact])).toEqual({ kind: 'kept' })
      undecided = true; io.heal()
      await clock.advance(THREAD_MEMORY_RETRY_MIN_MS)
      expect(memory.outage(key)).toEqual({ unknown: false, unsaved: 1, missing: false })
      expect(retriesSeen.filter(e => e.type === 'append-retry-started')).toHaveLength(1)
      expect(clock.pending().map(t => t.delayMs)).toEqual([THREAD_MEMORY_RETRY_MIN_MS])
      io.reset()
      await clock.advance(THREAD_MEMORY_RETRY_MIN_MS - 1); expect(io.writes()).toEqual([])
      await clock.advance(1); expect(io.writes()).toEqual([])
      expect(clock.pending().map(t => t.delayMs)).toEqual([2 * THREAD_MEMORY_RETRY_MIN_MS])
      const due = clock.pending()[0]!.dueAt
      undecided = false; memory.published(); memory.published(); await clock.flush()
      expect(clock.pending().map(t => t.dueAt)).toEqual([due])
      expect(memory.isJoinSaved(key, fact)).toBe(false)
      await clock.advance(2 * THREAD_MEMORY_RETRY_MIN_MS - 1); expect(io.writes()).toEqual([])
      await clock.advance(1)
      expect(memory.isJoinSaved(key, fact)).toBe(true)
      expect(io.calls.filter(c => c.op === 'writeSync' && c.path === threadPath(root))).toHaveLength(1)
      expect(clock.pendingCount()).toBe(0)
      expect(retriesSeen.filter(e => e.type === 'saved-after-retries')).toEqual([{ type: 'saved-after-retries', key, attempts: 2 }])
      const settled = events.find(e => e.type === 'outage-settled')
      expect(settled).toBeDefined()
      if (buffered) {
        expect(posts).toEqual([])
        expect(wiring.buffered().find(v => v.event.type === 'read')!.outage!.unsaved).toBe(1)
        expect(wiring.buffered().find(v => v.event.type === 'outage-settled')!.outage).toEqual({ unknown: false, unsaved: 0, missing: false })
        // Replay must use the stored settled observation, even if today's view has changed again.
        wiring.set({ threadMemory: { ...memory, outage: () => ({ unknown: true, unsaved: 9, missing: false }) } })
        wiring.start(reporting, { startupFindings: () => [] })
      }
      const persona = authority.config().personas[0]!, ref = renderPersonaRef(persona.name, key), channels = [THREAD_CHANNELS.primary]
      expect(posts).toEqual([buildThreadMemoryUnreadableNotice(ref, channels, threadPath(root)), buildThreadMemoryRecoveredNotice(ref, channels)])
      expect(logs).toHaveLength(2)
      assertNoLeak([posts, logs, retriesSeen, events, writtenFile(root)])
    } finally { retries.stopKeys(); retries.stopSeal(); episodes.close(); await memory.stop(); rmSync(root, { recursive: true, force: true }) }
  })

  test.each(['none', 'retry', 'lookup', 'resolver', 'post-holds'] as const)('submit cancellation calls every owner synchronously and isolates %s failure', async failure => {
    const wiring = threadMemoryWiring(), calls: string[] = [], pending = Promise.withResolvers<void>()
    wiring.set({ threadMemoryRetries: {
      appendFailed() {}, readFailed() {}, sealWriteFailed() {}, stopKeys() {}, stopSeal() {},
      forget(k) { calls.push(`retry:${k}`); if (failure === 'retry') throw new Error('fixture retry forget failed') },
    }, ownPostLookups: {
      forget(k) { calls.push(`lookup:${k}`); if (failure === 'lookup') throw new Error('fixture lookup forget failed') },
    }, memoryHolds: {
      resolve: async () => 'resolved',
      forget(k) { calls.push(`resolver:${k}`); if (failure === 'resolver') throw new Error('fixture resolver forget failed'); return pending.promise },
    }, postHolds: {
      forget(k) { calls.push(`post-holds:${k}`); if (failure === 'post-holds') throw new Error('fixture post-holds forget failed') },
    } })
    const done = wiring.cancel(key)
    // No await: an earlier owner's completion cannot defer the next invocation.
    expect(calls).toEqual([`retry:${key}`, `lookup:${key}`, `resolver:${key}`, `post-holds:${key}`])
    pending.resolve()
    if (failure === 'none') await done
    else await expectRejectionToThrow(done as Promise<void>, `fixture ${failure} forget failed`)
  })

  test('production gate fences submitted/open windows, cancels late reads, and rearms only the next life', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-cancel-wiring-'))
    const config = makeMultiPersonaConfig([{ name: key }, { name: THREAD_PERSONAS.secondary }], root)
    const notifier = makeNotifierHarness(config), clock = notifier.clock, wiring = threadMemoryWiring(), calls: string[] = [], logs: string[] = []
    const persona = config.personas[0]!, sibling = config.personas[1]!.key
    const late = Promise.withResolvers<ThreadMemoryModule.ThreadMemoryReadResult>()
    let first = true
    const episodes = createPersonaEpisodes({ clock, log: line => logs.push(line),
      teardownWindow: k => notifier.notifier.teardownWindowState(k), sink: notifier.notifier.notify })
    const reporting = createThreadMemoryReporting({ episodes, log: line => logs.push(line), persona: k => config.personas.find(p => p.key === k),
      threadHybridChannels: () => [], outage: () => ({ unknown: true, unsaved: 1, missing: false }) })
    wiring.set({ personaEpisodes: episodes, getAppliedPersona: k => config.personas.find(p => p.key === k),
      reloadController: { sharedChannels: () => ({}) },
      ownPostLookups: { forget(k) { calls.push(`lookup-forget:${k}`) }, kick(k) { calls.push(`lookup-kick:${k}`) }, journalRead(k) { calls.push(`lookup-read:${k}`) } },
      threadMemory: {
      outage: () => ({ unknown: true, unsaved: 1, missing: false }),
      retryPendingJoins(k) { calls.push(`judge:${k}`) },
      async flush(k) { calls.push(`flush:${k}`); return { kind: 'saved' } },
      retryRead(k) { calls.push(`read:${k}`); if (first) { first = false; return late.promise }; return Promise.resolve('read') },
    }, memoryHolds: { forget(k) { calls.push(`forget:${k}`) }, async resolve(k) { calls.push(`resolve:${k}`); return 'resolved' } } })
    const retries = createThreadMemoryRetries(wiring.retryDeps(clock))
    wiring.set({ threadMemoryRetries: retries }); wiring.start(reporting, { startupFindings: () => [] })
    const serializer = createPersonaSerializer(), turn = Promise.withResolvers<void>(), delivery = Promise.withResolvers<void>()
    const lifecycleLogs: string[] = [], noop = () => {}, unexpected = (): never => { throw new Error('unexpected lifecycle operation') }
    // Only the unrelated lifecycle edges are inert. Submission, serialization,
    // notice windows and the production server cancel callback all run for real.
    const lifecycle = createPersonaLifecycle({ serialize: serializer.run, cancelThreadMemory: wiring.cancel,
      bringUps: { cancel: noop, state: () => undefined, bringUp: unexpected, changeCredentials: unexpected },
      connections: { stop: async () => {}, reconnectCredentials: unexpected, replaceRetryTokens: unexpected },
      routing: { forget: noop }, destinations: notifier.destinations, destinationHold: notifier.hold, notifier: notifier.notifier,
      appliedPersonas: () => config.personas, dryRun: true, isShuttingDown: () => false, log: line => lifecycleLogs.push(line),
      stopDelivery: () => delivery.promise, whenLaunchSettled: async () => {}, cancelRestartTimer: noop, stopRetryTimer: noop,
      forgetFailures: noop, forgetDisconnectedStreak: noop, forgetNoticeEpisodes: k => episodes.forget(k),
      forgetConflictLatch: noop, forgetInvalidFlagsHold: noop, resetOutageState: noop, forgetPersonaPrompts: noop,
      forgetAcks: noop, forgetReactionsInForce: noop, dropSession: async () => {}, killInstance: unexpected, raiseKillFailureAlert: unexpected,
      storageCheck: unexpected, launch: unexpected,
    })
    const prior = serializer.run(key, () => turn.promise)
    let teardown: Promise<void> | undefined
    try {
      retries.readFailed(key); await clock.advance(THREAD_MEMORY_RETRY_MIN_MS)
      expect(calls).toEqual([`read:${key}`])
      teardown = lifecycle.teardown(persona)
      expect(wiring.canRun(key)).toBe(false); expect(wiring.canRun(sibling)).toBe(true)
      expect(notifier.notifier.teardownWindowState(key)).toBe('submitted')
      expect(calls).toEqual([`read:${key}`, `lookup-forget:${key}`, `forget:${key}`])
      const error = new Error('old life unavailable'), path = threadPath(root)
      const oldEvents = () => {
        wiring.memory({ type: 'append-failed', noticeOnly: false, key, path, step: 'journal-append', error }); wiring.memory({ type: 'read-failed', key, path, error })
        wiring.memory({ type: 'read', key, path, firstSuccessfulRead: true })
      }
      oldEvents(); expect(clock.pendingCount()).toBe(0)
      turn.resolve(); await prior; await clock.flush()
      expect(notifier.notifier.teardownWindowState(key)).toBe('open')
      expect(wiring.canRun(key)).toBe(false)
      expect(calls.filter(c => c === `forget:${key}`)).toHaveLength(2)
      expect(calls.filter(c => c === `lookup-forget:${key}`)).toHaveLength(2)
      oldEvents(); expect(clock.pendingCount()).toBe(0)
      expect(calls).not.toContain(`lookup-read:${key}`)
      retries.appendFailed(sibling); await clock.advance(THREAD_MEMORY_RETRY_MIN_MS)
      expect(calls).toContain(`flush:${sibling}`)
      delivery.resolve(); await teardown
      expect(notifier.notifier.teardownWindowState(key)).toBe('none')
      expect(wiring.canRun(key)).toBe(true)
      late.resolve('read'); await clock.flush()
      expect(calls).not.toContain(`judge:${key}`)
      expect(calls).not.toContain(`resolve:${key}`)
      expect(calls).not.toContain(`lookup-kick:${key}`)
      retries.readFailed(key); await clock.advance(THREAD_MEMORY_RETRY_MIN_MS)
      expect(calls.slice(-5)).toEqual([`read:${key}`, `judge:${key}`, `resolve:${key}`, `flush:${key}`, `lookup-kick:${key}`])
      expect(clock.pendingCount()).toBe(0)
      expect(notifier.totalPosts()).toBe(0); expect(logs).toEqual([])
      wiring.set({ shuttingDown: true }); expect(wiring.canRun(sibling)).toBe(false)
      wiring.set({ shuttingDown: false }); episodes.close(); expect(wiring.canRun(sibling)).toBe(false)
      assertNoLeak([calls, logs, lifecycleLogs, notifier.allPosts(), notifier.logs])
    } finally { turn.resolve(); delivery.resolve(); await prior; await teardown; retries.stopKeys(); retries.stopSeal(); episodes.close(); notifier.cleanup(); rmSync(root, { recursive: true, force: true }) }
  })

  test.each([
    { loaded: true, failure: 'failed', throwLog: false },
    { loaded: true, failure: 'unsynced', throwLog: false },
    { loaded: true, failure: 'failed', throwLog: true },
    { loaded: true, failure: 'none', throwLog: false },
    { loaded: false, failure: 'failed', throwLog: false },
  ] as const)('final shutdown seal owns its log and cancels all work: %j', async ({ loaded, failure, throwLog }) => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-shutdown-wiring-')), io = threadSealFsControls(root), wiring = threadMemoryWiring(), clock = createFakeClock()
    const order: string[] = [], logs: string[] = [], posts: string[] = [], keyCalls: string[] = [], events: ThreadMemorySealModule.ThreadMemorySealEvent[] = []
    const drain = Promise.withResolvers<void>(), quiesce = Promise.withResolvers<void>()
    const episodes = createPersonaEpisodes({ clock, log: line => logs.push(line), sink: (_key, text) => { posts.push(text) } })
    const reporting = createThreadMemoryReporting({ episodes, log: line => logs.push(line), persona: () => ({ name: key, key }),
      threadHybridChannels: () => [], outage: () => ({ unknown: false, unsaved: 0, missing: false }) })
    const seal = createThreadMemorySeal({ stateDir: root, fs: io.fs, queueJournalPath: k => queuePath(root, k), appliedKeys: () => [key],
      threadHybrid: () => true, created: () => true, onEvent(event) { events.push(event); wiring.seal(event) } })
    wiring.set({ personaEpisodes: episodes, threadMemorySeal: seal, threadMemory: {
      outage: () => ({ unknown: true, unsaved: 1, missing: false }),
      async flush(k) { keyCalls.push(`flush:${k}`); return { kind: 'failed' } },
      async retryRead(k) { keyCalls.push(`read:${k}`); return 'unreadable' },
    } })
    const retries = createThreadMemoryRetries(wiring.retryDeps(clock))
    wiring.set({ threadMemoryRetries: retries }); wiring.start(reporting, seal)
    const header = threadHeader(), completed = new Map([[key, { storeId: header.storeId, lastRecordNumber: header.highWater }]])
    try {
      if (loaded) {
        await seal.loadAtStart(new Map()); expect((await seal.entryCreated(key, header.storeId, header.highWater)).kind).toBe('written')
        io.failWrite()
        expect((await seal.flush()).kind).toBe('failed')
      }
      const priorLogs = [...logs], priorFailures = events.filter(e => e.type === 'seal-write-failed').length
      expect(priorLogs).toHaveLength(loaded ? 1 : 0)
      retries.appendFailed(key); retries.readFailed(key)
      expect(clock.pendingCount()).toBe(loaded ? 3 : 2)
      // shutdown() closes episodes before this drain/final-write segment.
      episodes.close(); reporting.close(); wiring.set({ shuttingDown: true })
      io.heal(); io.reset(); if (failure !== 'none') io.failWrite(failure === 'unsynced')
      const run = threadMemoryShutdown({ memoryHolds: { stop() { order.push('holds') } },
        postHolds: { stop() { order.push('post-holds') } }, unsubscribePostHolds: () => order.push('post-holds-unsubscribe'),
        deliveryQueue: { stop() { order.push('queue'); return drain.promise } },
        ownPostLookups: { stop() { order.push('lookup-stop') } },
        ownPostJoins: { stop() { order.push('own-post-stop') }, memoryOnlyJoins: () => [] },
        unsubscribeThreadMemory: () => order.push('unsubscribe'),
        threadMemory: {
          quiesce() { order.push('quiesce'); return quiesce.promise },
          completedStores() { order.push('stores'); return completed },
          journalFacts() { return new Map([...completed].map(([key, identity]) => [key, { kind: 'read', ...identity }])) },
          async stop() { order.push('memory-stop') },
        },
        threadMemorySeal: { ...seal,
          async writeShutdown(stores: typeof completed) { order.push('write'); expect(stores).toEqual(completed); return seal.writeShutdown(stores) },
          async stop() { order.push('seal-stop'); await seal.stop() },
        },
        threadMemoryRetries: { ...retries,
          stopKeys() { order.push('keys-stop'); retries.stopKeys() },
          stopSeal() { order.push('seal-retries-stop'); retries.stopSeal() },
        },
        console: { error(line: string) { order.push('log'); logs.push(line); if (throwLog) throw new Error('fixture diagnostic failed') } },
      })
      const stopping = run(); await clock.flush()
      const holds = ['holds', 'post-holds', 'post-holds-unsubscribe', 'queue']
      expect(order).toEqual(holds); expect(io.calls).toEqual([])
      drain.resolve(); await clock.flush()
      expect(order).toEqual([...holds, 'keys-stop', 'lookup-stop', 'own-post-stop', 'unsubscribe', 'quiesce']); expect(io.calls).toEqual([])
      // The shared retry owner is deliberately still live until after the final write.
      // A late ordinary observation must not arm it during that window.
      const timers = clock.pending()
      wiring.seal({ type: 'seal-write-failed', path: seal.path, error: new Error('late ordinary failure'), unsynced: true })
      expect(clock.pending()).toEqual(timers); expect(logs).toEqual(priorLogs)
      quiesce.resolve(); await stopping
      const failed = loaded && failure !== 'none'
      expect(order).toEqual([...holds, 'keys-stop', 'lookup-stop', 'own-post-stop', 'unsubscribe', 'quiesce', ...(loaded ? ['stores', 'write'] : []),
        ...(failed ? ['log'] : []), 'memory-stop', 'seal-stop', 'seal-retries-stop'])
      const failureEvents = events.filter((e): e is Extract<ThreadMemorySealModule.ThreadMemorySealEvent, { type: 'seal-write-failed' }> => e.type === 'seal-write-failed')
      expect(failureEvents).toHaveLength(priorFailures + (failed ? 1 : 0))
      expect(logs).toEqual([...priorLogs, ...(failed ? [buildThreadMemorySealNotSavedLine(seal.path, failureEvents.at(-1)!.error, failure === 'unsynced')] : [])])
      if (failed) expect(failureEvents.at(-1)!.unsynced).toBe(failure === 'unsynced')
      expect(posts).toEqual([]); expect(keyCalls).toEqual([]); expect(clock.pendingCount()).toBe(0)
      const count = io.calls.length, oldLogs = [...logs]
      wiring.memory({ type: 'read-failed', key, path: threadPath(root), error: new Error('late closed event') })
      wiring.seal({ type: 'seal-write-failed', path: seal.path, error: new Error('late closed event'), unsynced: false })
      wiring.seal({ type: 'seal-written', path: seal.path })
      wiring.memory({ type: 'compacted', key, path: threadPath(root), outcome: 'rewritten' })
      wiring.holds({ type: 'resolution-saved', key })
      wiring.holds({ type: 'release-failed', key, seq: 1, error: new Error('late callback failure') })
      await clock.advance(2 * THREAD_MEMORY_RETRY_MAX_MS)
      expect(io.calls).toHaveLength(count); expect(keyCalls).toEqual([]); expect(posts).toEqual([]); expect(logs).toEqual(oldLogs)
      expect(clock.pendingCount()).toBe(0)
      assertNoLeak([logs, posts, keyCalls, order, writtenFile(root)])
    } finally { drain.resolve(); quiesce.resolve(); retries.stopKeys(); await seal.stop(); retries.stopSeal(); reporting.close(); episodes.close(); rmSync(root, { recursive: true, force: true }) }
  })

  test.each(['none', THREAD_PERSONAS.primary, THREAD_PERSONAS.secondary])('shutdown snapshots the stopped owner after quiescence and isolates a throwing key: %s', async throwing => {
    const keys = Object.values(THREAD_PERSONAS), header = threadHeader()
    const completed = new Map(keys.map(key => [key, { storeId: header.storeId, lastRecordNumber: header.highWater }]))
    const threads = keys.map((_, index) => [{ channel: THREAD_CHANNELS.primary, root: Object.values(THREAD_ROOTS)[index]! }])
    const quiesce = Promise.withResolvers<void>(), order: string[] = []
    const writes: Array<Map<string, ThreadMemorySealModule.ThreadMemoryShutdownEntry>> = []
    let ready = false
    const run = threadMemoryShutdown({
      memoryHolds: undefined, postHolds: undefined, unsubscribePostHolds: undefined, deliveryQueue: undefined, ownPostLookups: undefined, unsubscribeThreadMemory: undefined,
      threadMemoryRetries: { stopKeys() { order.push('retry-stop') }, stopSeal() { order.push('seal-retry-stop') } },
      ownPostJoins: {
        stop() { order.push('owner-stop') },
        memoryOnlyJoins(key: string) {
          order.push(`snapshot:${key}`)
          expect(ready).toBe(true)
          if (key === throwing) throw new Error('fixture snapshot refused')
          return threads[keys.indexOf(key as typeof keys[number])]
        },
      },
      threadMemory: {
        quiesce() { order.push('quiesce'); return quiesce.promise },
        completedStores() { order.push('stores'); return completed },
        journalFacts() { return new Map([...completed].map(([key, identity]) => [key, { kind: 'read', ...identity }])) },
        stop() { order.push('memory-stop') },
      },
      threadMemorySeal: {
        loadedAtStart: () => true,
        writeShutdown(stores: typeof writes[number]) { order.push('write'); writes.push(stores); return { kind: 'written' } },
        stop() { order.push('seal-stop') },
      },
    })
    const work = run()
    try {
      await createFakeClock().flush()
      expect(order).toEqual(['retry-stop', 'owner-stop', 'quiesce'])
      expect(writes).toHaveLength(0)
      ready = true; quiesce.resolve(); await work
      expect(order).toEqual(['retry-stop', 'owner-stop', 'quiesce', 'stores', ...keys.map(key => `snapshot:${key}`),
        'write', 'memory-stop', 'seal-stop', 'seal-retry-stop'])
      expect(writes).toEqual([new Map(keys.map((key, index) => [key, {
        ...completed.get(key)!, ...(key === throwing ? {} : { memoryOnlyJoins: threads[index] }),
      }]))])
      // Gathering a seal snapshot must not mutate the store's identity map.
      expect([...completed.values()]).toEqual(keys.map(() => ({ storeId: header.storeId, lastRecordNumber: header.highWater })))
    } finally { ready = true; quiesce.resolve(); await work }
  })

  test('reporter adapters read the replacement memory and shared authority at call time', () => {
    const props = onlyCallProps('createThreadMemoryReporting'), clock = createFakeClock()
    const episodes = createPersonaEpisodes({ clock, sink() {}, log() {} }), calls: unknown[][] = []
    const adapters = expression<() => { deps: Parameters<typeof createThreadMemoryReporting>[0]; replace(n: number): void }>(`() => {
      let current = 0;
      let threadMemory;
      const reload = { sharedChannels: () => current ? { threadView: () => ({ threadHybridChannels: key => [String(current), key] }) } : undefined };
      const deps = { ${[...props].map(([name, value]) => `${name}: ${value}`).join(',')} };
      return { deps, replace(n) { current = n; threadMemory = { outage: key => ({ unknown: false, unsaved: n, missing: false }) } } };
    }`, { noticeEpisodes: episodes, getAppliedPersona: (key: string) => ({ key, name: key }), console: { error: (...args: unknown[]) => calls.push(args) } })()
    expect(adapters.deps.episodes).toBe(episodes)
    expect(adapters.deps.threadHybridChannels(key)).toEqual([])
    for (const n of [1, 2]) {
      adapters.replace(n)
      expect(adapters.deps.outage(key).unsaved).toBe(n)
      expect(adapters.deps.threadHybridChannels(key)).toEqual([String(n), key])
      expect(adapters.deps.persona(key)).toEqual({ key, name: key })
    }
    adapters.deps.log('fixture diagnostic')
    expect(calls).toEqual([['fixture diagnostic']])
    episodes.close(); assertNoLeak(calls)
  })

  test('committed withdrawals reach the production dispatcher and episode sink with the budgeted notifier prefix', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cscb-loss-wiring-'))
    const config = makeMultiPersonaConfig([{ name: 'a'.repeat(2100), channels: [{ id: THREAD_CHANNELS.primary, delivery: 'thread_hybrid' }] }], root)
    const notifier = makeNotifierHarness(config), wiring = threadMemoryWiring(), logs: string[] = []
    const persona = config.personas[0]!, clock = notifier.clock, queue = await makeQueue(root, { now: clock.now })
    const episodes = createPersonaEpisodes({ clock, sink: expression(onlyCallProps('createPersonaEpisodes').get('sink')!, { personaNotifier: notifier.notifier }), log: line => logs.push(line) })
    const reporting = createThreadMemoryReporting({ episodes, log: line => logs.push(line), persona: () => persona,
      threadHybridChannels: () => [THREAD_CHANNELS.primary], outage: () => ({ unknown: false, unsaved: 0, missing: false }) })
    const resolver = createMemoryHoldResolver({ queue, memory: { joinedBy: () => false, pruneHeldJoins: () => {} }, now: clock.now, clock,
      release() { throw new Error('withdrawn item must not release') }, onEvent: expression(onlyCallProps('createMemoryHoldResolver').get('onEvent')!, { memoryHoldEvents: { emit: wiring.holds } }) })
    try {
      wiring.start(reporting, { startupFindings: () => [] })
      const input = heldSlackInput(memoryHold(clock.now()), { channel: THREAD_CHANNELS.primary })
      expect((await queue.acceptDecided(persona.key, input.key, () => ({ store: input }), undefined)).status).toBe('accepted')
      expect(await resolver.resolve(persona.key, 'live')).toBe('resolved')
      await clock.flush()
      expect(input.channel).toBeDefined(); expect(input.ts).toBeDefined(); expect(input.thread_ts).toBeDefined()
      const loss = { threads: [{ channel: input.channel!, root: input.thread_ts! }], messages: [{ channel: input.channel!, ts: input.ts! }] }
      const notice = buildThreadMemoryJoinsLostNotice(persona, loss)
      expect(notifier.posts(persona.key).map(post => post.text)).toEqual([formatPersonaNotice(persona, notice.text, notice.options)])
      expect(notifier.posts(persona.key)[0]!.text.length).toBeLessThanOrEqual(THREAD_MEMORY_NOTICE_MAX_CHARS)
      expect(logs).toHaveLength(1)
      expect(logs[0]).toContain(persona.name)
      expect(await resolver.resolve(persona.key, 'live')).toBe('resolved')
      await clock.flush(); expect(notifier.totalPosts()).toBe(1)
      assertNoLeak([notifier.allPosts(), logs, queue.items(persona.key)])
    } finally { resolver.stop(); episodes.close(); await queue.stop(); notifier.cleanup(); rmSync(root, { recursive: true, force: true }) }
  })
})

describe('Memory Hold server wiring', () => {
  test('one resolver shares the queue, memory, release callback, clock and event port', () => {
    expect(importSource(SERVER_CODE, 'createMemoryHoldResolver')).toBe('./memory-holds.ts')
    declaredOnce('memoryHolds')
    expect(assignmentsTo('memoryHolds').map(({ value }) => value)).toEqual(['createMemoryHoldResolver({'])
    const created = onlyCallOf('createMemoryHoldResolver')
    expect(atMainTopLevel(SERVER_CODE, created)).toBe(true)
    expect(Object.fromEntries(onlyCallProps('createMemoryHoldResolver'))).toEqual({
      canRun: 'threadMemoryWorkAllowed',
      queue: 'deliveryQueue', memory: 'threadMemory',
      release: '(key, item, mode) => personaRouting.releaseHeld(key, item, mode)',
      now: 'Date.now',
      clock: '{ setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) }',
      onEvent: 'event => memoryHoldEvents.emit(event)',
    })
    // compactAfter=true in the start's step delegates the detached second
    // compaction and its hourly retry to this resolver over the real queue,
    // after the key's Post Hold release; the step compacts itself only when k8
    // answers unknown or a failed join recovery keeps it from being asked (its
    // cases below).
    expect(moduleFunction(START_RECOVERY_STEP).body.replace(/\s+/g, ' ')).toContain("memoryHolds?.resolve(key, 'recovered', true)")
    expect(created).toBeLessThan(onlyCallOf('threadMemory\\.activate'))
    const [start, end] = shutdownBody(SERVER_CODE)
    const stop = onlyCallOf('memoryHolds\\?\\.stop')
    expect(stop).toBeGreaterThan(start)
    expect(stop).toBeLessThan(end)
    expect(stop).toBeLessThan(onlyCallOf('deliveryQueue\\?\\.stop'))
  })

  test('one Post Hold resolver on the hold clock shares the queue, owner, release adapter and decision clock, and hands parked holds to k8', () => {
    const factory: keyof typeof PostHoldsModule = 'createPostHoldResolver'
    expect(importSource(SERVER_CODE, factory)).toBe('./post-holds.ts')
    declaredOnce('postHolds')
    expect(assignmentsTo('postHolds').map(({ value }) => value)).toEqual([`${factory}(postHoldDeps)`])
    const created = onlyCallOf(factory), memory = onlyCallProps('createMemoryHoldResolver')
    expect(atMainTopLevel(SERVER_CODE, created)).toBe(true)
    // The retained dependency object has no observer at construction; the
    // test-only consumer is bound after start resolution, only when enabled.
    expect(onlyCallArgs(factory)).toEqual(['postHoldDeps'])
    expect(Object.fromEntries(objectProperties(spreadConstObject('postHoldDeps')))).toEqual({
      canRun: memory.get('canRun')!, queue: 'deliveryQueue', owner: 'ownPostJoins',
      release: memory.get('release')!, onParked: 'key => resolveMemoryHolds(key)',
      clock: 'HOLD_CLOCK', decisionNow: memory.get('now')!,
    } satisfies Partial<Record<keyof PostHoldsModule.PostHoldResolverDeps, string>>)
    expect(memory.get('release')).toBe('(key, item, mode) => personaRouting.releaseHeld(key, item, mode)')
    expect(memory.get('now')).toBe('Date.now')
    for (const [before, after] of [[onlyCallOf('createMemoryHoldResolver'), created], [onlyCallOf('createOwnPostJoins'), created],
      [created, onlyCallOf('deliveryQueue\\.startMaintenance')], [created, onlyCallOf('createPersonaConnectionManager')],
      [created, startResolution(SERVER_CODE).bringUpAt]]) expect(before).toBeLessThan(after!)
    // Shutdown stops it and drops the owner subscription beside k8's stop, before the queue drains.
    const [start, end] = shutdownBody(SERVER_CODE)
    const tree = ts.createSourceFile('shutdown.ts', SERVER_CODE.slice(start, end), ts.ScriptTarget.Latest, true)
    const statements = tree.statements.map(node => node.getText(tree))
    const k8Stop = statements.indexOf('memoryHolds?.stop()')
    expect(k8Stop).toBeGreaterThanOrEqual(0)
    expect(statements.slice(k8Stop, k8Stop + 3)).toEqual(['memoryHolds?.stop()', 'postHolds?.stop()', 'unsubscribePostHolds?.()'])
    expect(statements.indexOf('await deliveryQueue?.stop()')).toBeGreaterThan(k8Stop + 2)
    for (const call of ['postHolds\\?\\.stop', 'unsubscribePostHolds\\?\\.']) expect(callsOf(call)).toHaveLength(1)
  })

  test('the hold clock reads performance.now with unref\'d timers and is the only clock of the hold timer and routing\'s receipt reading', () => {
    const name = 'HOLD_CLOCK'
    const declared = indicesOf(new RegExp(`^const\\s+${name}\\s*:\\s*PostHoldClock\\s*=`, 'gm'), SERVER_CODE)
    expect(declared).toHaveLength(1)
    expect(insideMain(declared[0]!)).toBe(false)
    // Shared by declaration, routing receipt, resolver and the test-only stall probe.
    const named = indicesOf(new RegExp(`\\b${name}\\b`, 'g'), SERVER_CODE)
    expect(named).toHaveLength(4)
    expect(withinCall(named, onlyCallOf('createPersonaRouting'))).toBe(1)
    expect(objectProperties(spreadConstObject('postHoldDeps')).get('clock')).toBe(name)
    expect(onlyCallProps('createPersonaRouting').get('monotonicNow')).toBe(`${name}.now`)
    expect(serverInitializer(name)).not.toMatch(/\bDate\b/)
    const calls: unknown[][] = [], timer = { unref: () => { calls.push(['unref']) } }
    const clock = expression<PostHoldsModule.PostHoldClock>(serverInitializer(name), {
      performance: { now: () => 1234.5 },
      setTimeout: (callback: () => void, ms: number) => { calls.push(['set', callback, ms]); return timer },
      clearTimeout: (handle: unknown) => { calls.push(['clear', handle]) },
    })
    expect(clock.now()).toBe(1234.5)
    const fire = () => {}
    expect(clock.setTimeout(fire, 25)).toBe(timer)
    clock.clearTimeout(timer)
    expect(calls).toEqual([['set', fire, 25], ['unref'], ['clear', timer]])
  })

  test('routing retains through the one owner holder and hands each retention to the current Post Hold holder, which releases it when absent, and the one owner subscription only checks each event\'s key', () => {
    const binding = onlyCallProps('createPersonaRouting').get('postHolds')!
    expect(binding).toBe('{ held: (key, hold, retention) => postHolds ? postHolds.held(key, hold, retention) : retention() }')
    const retain = onlyCallProps('createPersonaRouting').get('retainOwnPostOutcomes')!
    // The registration and retention members are bound only in the routing call (the holder's declaration aside).
    const members: Array<keyof PersonaRoutingDeps> = ['monotonicNow', 'postHolds', 'retainOwnPostOutcomes']
    for (const member of members) {
      const bound = indicesOf(new RegExp(`(?<!\\blet\\s+)\\b${member}\\s*:`, 'g'), SERVER_CODE)
      expect(bound).toHaveLength(1)
      expect(withinCall(bound, onlyCallOf('createPersonaRouting'))).toBe(1)
      expect(indicesOf(new RegExp(`(?:\\.\\s*${member}\\b|\\[\\s*['"]${member}['"]\\s*\\])`, 'g'), SERVER_CODE)).toEqual([])
    }
    const subscriptions = indicesOf(/\bownPostJoins\b[!?]*\.subscribe\s*\(/g, SERVER_CODE)
    expect(subscriptions).toHaveLength(1)
    declaredOnce('unsubscribePostHolds')
    expect(assignmentsTo('unsubscribePostHolds').map(({ value }) => value)).toEqual(['ownPostJoins.subscribe(event => postHolds?.check(event.key))'])
    const subscribed = assignmentsTo('unsubscribePostHolds')[0]!.at
    expect(atMainTopLevel(SERVER_CODE, subscribed)).toBe(true)
    expect(subscribed).toBeGreaterThan(onlyCallOf('createPostHoldResolver'))
    expect(subscribed).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    const listener = callArguments(SERVER_CODE, subscriptions[0]!)
    const adapter = expression<() => {
      held: NonNullable<PersonaRoutingDeps['postHolds']>['held']
      retain: NonNullable<PersonaRoutingDeps['retainOwnPostOutcomes']>
      listener(event: OwnPostModule.OwnPostEvent): void
      set(resolver?: Pick<PostHoldsModule.PostHoldResolver, 'held' | 'check'>): void
      own(owner?: Pick<OwnPostModule.OwnPostJoins, 'retainOutcomes'>): void
    }>(`() => {
      let postHolds, ownPostJoins;
      return { held: (${binding}).held, retain: (${retain}), listener: (${listener}), set: value => { postHolds = value }, own: value => { ownPostJoins = value } };
    }`, {})()
    const key = THREAD_PERSONAS.primary, hold: PostHoldsModule.StoredPostHold = { seq: 3, operations: ['op'], threadRoot: THREAD_ROOTS.primary, rootUnknown: false, receivedAt: 7 }
    const kinds: Array<OwnPostModule.OwnPostEvent['type']> = ['registered', 'decided', 'unknown', 'awaiting-thread', 'deferred']
    const event = (type: OwnPostModule.OwnPostEvent['type'], at: string = key): OwnPostModule.OwnPostEvent => ({ type, key: at, channel: THREAD_CHANNELS.primary, operationId: 'op' })
    const released: string[] = [], retention = (name: string) => () => { released.push(name) }
    // Before the owner and resolver exist, a retention is a no-op, held releases
    // the one it is handed, and the listener does nothing.
    const none = adapter.retain(key, ['op'])
    expect(none()).toBeUndefined()
    expect(adapter.held(key, hold, retention('absent'))).toBeUndefined()
    expect(released).toEqual(['absent'])
    adapter.listener(event('registered'))
    const calls: unknown[][] = []
    for (const life of ['first', 'replacement']) {
      const handle = retention(life)
      adapter.own({ retainOutcomes: (...args) => { calls.push([life, 'retain', ...args]); return handle } })
      adapter.set({ held: (k, stored, r) => { calls.push([life, 'held', k, stored, r === handle]) }, check: (...args) => { calls.push([life, 'check', ...args]) } })
      adapter.held(key, hold, adapter.retain(key, ['op']))
      for (const type of kinds) adapter.listener(event(type, type === 'deferred' ? THREAD_PERSONAS.secondary : key))
    }
    // Each life's resolver takes its owner's very handle, and the adapter releases none of them.
    expect(calls).toEqual(['first', 'replacement'].flatMap(life => [[life, 'retain', key, ['op']], [life, 'held', key, hold, true],
      ...kinds.map(type => [life, 'check', type === 'deferred' ? THREAD_PERSONAS.secondary : key])]))
    expect(released).toEqual(['absent'])
  })

  test('bring-up releases the key\'s Post Holds after its recovery, then resolves its Memory Holds, detached and fenced', async () => {
    const load = sourceCallback('createPersonaLifecycle', 'loadThreadMemory'), key = THREAD_PERSONAS.primary
    const run = async (release: () => Promise<void>, allowed: boolean) => {
      const calls: unknown[][] = []
      let live = true
      const bringUp = expression<(key: string) => Promise<void>>(load, {
        shuttingDown: false, deliveryQueue: {}, threadMemoryWorkAllowed: () => live,
        threadMemory: { loadKey: async (k: string) => { calls.push(['load', k]) } },
        recoverQueuedJoins: (k: string) => { calls.push(['recover', k]) },
        postHolds: { releaseUntracked: (k: string) => { calls.push(['release', k]); live = allowed; return release() } },
        memoryHolds: { resolve: (...args: unknown[]) => { calls.push(['resolve', ...args]); return Promise.resolve('resolved') } },
        ownPostLookups: { kick: (k: string) => { calls.push(['kick', k]) } },
      })
      await bringUp(key)
      return calls
    }
    const released = Promise.withResolvers<void>(), steps = [['load', key], ['recover', key], ['release', key], ['kick', key]]
    const calls = await run(() => released.promise, true)
    // The bring-up does not wait for the release; k8's resolution waits for it.
    expect(calls).toEqual(steps)
    released.resolve(); await createFakeClock().flush()
    expect(calls).toEqual([...steps, ['resolve', key, 'recovered']])
    // A teardown fence closed by then, or a failed release, resolves nothing.
    for (const [release, allowed] of [[() => Promise.resolve(), false], [() => Promise.reject(new Error('fixture release failed')), true]] as const) {
      const fenced = await run(release, allowed)
      await createFakeClock().flush()
      expect(fenced).toEqual(steps) // Eligibility is lost during release, after these synchronous effects.
    }
  })

  test('held-stamp and stored-hold inputs are bound only in their construction', () => {
    for (const [member, factory] of [['heldStamps', 'createThreadMemory'], ['onHoldStored', 'createPersonaRouting']]) {
      const bindings = indicesOf(new RegExp(`\\b${member}\\s*:`, 'g'), SERVER_CODE)
      expect(bindings).toHaveLength(1)
      expect(withinCall(bindings, onlyCallOf(factory!))).toBe(1)
      expect(indicesOf(new RegExp(`(?:\\.\\s*${member}\\b|\\[\\s*['"]${member}['"]\\s*\\])`, 'g'), SERVER_CODE)).toEqual([])
    }
    // One hook for its three owners, each in its own try: k8's live resolution,
    // the Post Hold check, then reporting's correction of a held exact save.
    expect(onlyCallProps('createPersonaRouting').get('onHoldStored')).toBe('key => { try { void resolveMemoryHolds(key).catch(() => {}) } catch { } try { postHolds?.check(key) } catch { } try { deliveryReporting?.holdStored(key) } catch { } }')
  })

  test.each([false, true])('actual held-stamp adapter sees the decision during store and its outcome; failed=%s', async fail => {
    const adapter = expression<() => {
      held: NonNullable<ThreadMemoryModule.ThreadMemoryOptions['heldStamps']>
      set(queue?: Pick<DeliveryQueue, 'unresolvedHolds'>): void
    }>(`() => { let deliveryQueue;
      const held = (${onlyCallProps('createThreadMemory').get('heldStamps')});
      return { held, set: value => { deliveryQueue = value } };
    }`, {})()
    const key = THREAD_PERSONAS.primary, fact = threadJoin()
    expect(adapter.held(key)).toEqual([])
    const root = mkdtempSync(join(tmpdir(), 'cscb-held-stamp-wiring-'))
    const observed: unknown[] = []
    const seam = durableIo({ before(step) {
      if (step.op !== 'fsync' || step.path !== queuePath(root, key)) return
      observed.push(adapter.held(key))
      if (fail) throw new Error('fixture hold store failed')
    } }).fs
    const queue = await makeQueue(root, { fs: seam })
    try {
      adapter.set(queue)
      const input = heldSlackInput(memoryHold(fact.at, { stamp: fact.stamp }), { channel: fact.channel })
      const stored = await queue.acceptDecided(key, input.key, () => ({ store: input }), undefined)
      const stamps = [{ channel: fact.channel, stamp: fact.stamp }]
      // A failed fsync also attempts rollback. Every store-time observation,
      // including that rollback, must still protect the decided hold.
      expect(observed.length).toBeGreaterThan(0)
      for (const value of observed) expect(value).toEqual(stamps)
      expect(stored.status).toBe(fail ? 'failed' : 'accepted')
      expect(adapter.held(key)).toEqual(fail ? [] : stamps)
      expect(adapter.held(THREAD_PERSONAS.secondary)).toEqual([])
      // A replacement holder is read on the next call; non-dependent holds
      // must not retain a stamp in Thread Memory.
      const holds = queue.unresolvedHolds(key)
      adapter.set({ unresolvedHolds: () => holds.map(hold => ({ ...hold, memoryDependent: false })) })
      expect(adapter.held(key)).toEqual([])
      adapter.set(queue)
      expect(adapter.held(key)).toEqual(fail ? [] : stamps)
      adapter.set()
      expect(adapter.held(key)).toEqual([])
    } finally {
      await queue.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('stored-hold callback resolves live, checks Post Holds and corrects held storage warnings through the current holders, each isolated, k8 guarded by shutdown and applied key', async () => {
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const fn = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'resolveMemoryHolds')!
    expect(fn.getText(tree).replace(/\s+/g, ' ')).toBe("export function resolveMemoryHolds(key: string, mode: 'live' | 'recovered' = 'live'): Promise<unknown> { return !shuttingDown && getAppliedPersona(key) ? memoryHolds?.resolve(key, mode) ?? Promise.resolve() : Promise.resolve() }")
    const adapter = expression<() => {
      stored: NonNullable<PersonaRoutingDeps['onHoldStored']>
      resolve: typeof ServerModule.resolveMemoryHolds
      set(value?: Pick<MemoryHoldResolver, 'resolve'>, stopping?: boolean, applied?: boolean, post?: Pick<PostHoldsModule.PostHoldResolver, 'check'>,
        reporting?: Pick<ReturnType<typeof createDeliveryReporting>, 'holdStored'>): void
    }>(`() => {
      let memoryHolds, postHolds, deliveryReporting, shuttingDown = false, applied = true;
      const getAppliedPersona = () => applied;
      ${fn.getText(tree).replace(/^export /, '')}
      const stored = (${onlyCallProps('createPersonaRouting').get('onHoldStored')});
      return { stored, resolve: resolveMemoryHolds, set(value, stopping = false, present = true, post, reporting) {
        memoryHolds = value; shuttingDown = stopping; applied = present; postHolds = post; deliveryReporting = reporting;
      } };
    }`, {})()
    const key = THREAD_PERSONAS.primary, calls: unknown[][] = []
    await adapter.stored(key)
    for (const marker of ['first', 'replacement']) {
      const resolver = { resolve: async (...args: Parameters<MemoryHoldResolver['resolve']>) => {
        calls.push([marker, ...args]); return 'resolved' as const
      } }
      adapter.set(resolver)
      await adapter.stored(key)
      await adapter.resolve(key, 'recovered')
      adapter.set(resolver, true)
      await adapter.stored(key)
      adapter.set(resolver, false, false)
      await adapter.stored(key)
    }
    expect(calls).toEqual(['first', 'replacement'].flatMap(marker => [[marker, key, 'live'], [marker, key, 'recovered']]))
    // The same hook checks the current Post Hold holder, then asks the current
    // reporting to correct a posted storage warning for an exact held save.
    // No owner's failure skips a later one or reaches routing.
    calls.length = 0
    for (const how of ['ok', 'throws', 'rejects'] as const) {
      adapter.set({ resolve: (...args: Parameters<MemoryHoldResolver['resolve']>) => {
        calls.push(['resolve', how, ...args])
        if (how === 'throws') throw new Error('fixture resolve threw')
        return how === 'ok' ? Promise.resolve('resolved' as const) : Promise.reject(new Error('fixture resolve rejected'))
      } }, false, true, { check: (k: string) => { calls.push(['check', how, k]); if (how !== 'ok') throw new Error('fixture check threw') } },
      { holdStored: (k: string) => { calls.push(['holdStored', how, k]); if (how !== 'ok') throw new Error('fixture holdStored threw') } })
      expect(() => adapter.stored(key)).not.toThrow()
    }
    await createFakeClock().flush()
    expect(calls).toEqual(['ok', 'throws', 'rejects'].flatMap(how => [['resolve', how, key, 'live'], ['check', how, key], ['holdStored', how, key]]))
    // The reporting holder is read at call time: a replacement gets the next
    // stored hold, and none at all is skipped quietly.
    calls.length = 0
    for (const marker of ['first', 'replacement']) {
      adapter.set(undefined, false, true, undefined, { holdStored: (k: string) => { calls.push([marker, k]) } })
      expect(() => adapter.stored(key)).not.toThrow()
    }
    adapter.set()
    expect(() => adapter.stored(key)).not.toThrow()
    expect(calls).toEqual([['first', key], ['replacement', key]])
  })

  test('a saved hold resolution wakes only its key\'s engine through the one call-time adapter, detached from intake', () => {
    expect(onlyCallProps('createDeliveryQueue').get('onEvent')).toBe('event => deliveryQueueEvents.emit(event)')
    expect(callsOf('deliveryQueueEvents\\.emit')).toHaveLength(1)
    declaredOnce('deliveryQueueEvents'); declaredOnce('deliveryQueueWake')
    const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
    const port = tree.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [])
      .find(d => ts.isIdentifier(d.name) && d.name.text === 'deliveryQueueEvents')!.initializer!.getText(tree)
    // Nothing else joins the resolution path, and nothing in it awaits.
    expect(port.replace(/\s+/g, ' ')).toBe("{ emit: (event: QueueEvent): void => { if (event.type === 'holds-resolved') { try { deliveryQueueWake.wake(event.key) } catch { } } if (deliveryReporting) deliveryReporting.queueEvent(event); else bufferedQueueEvents.push(event) } }")
    // The adapter is bound once; preparation and automatic latch clearance also wake it.
    const bound = indicesOf(/\bdeliveryQueueWake\.wake\s*=(?![=>])/g, SERVER_CODE)
    expect(bound).toHaveLength(1)
    expect(insideMain(bound[0]!)).toBe(true)
    expect(SERVER_CODE.slice(bound[0]!).split('\n')[0]!.trim()).toBe('deliveryQueueWake.wake = key => deliveryEngines?.wake(key)')
    expect(callsOf('deliveryQueueWake\\.wake')).toHaveLength(3)
    expect(withinCall(callsOf('deliveryQueueWake\\.wake'), onlyCallOf(RECHECK_BUILDER))).toBe(1)
    expect(withinCall(callsOf('deliveryQueueWake\\.wake'), onlyCallOf('createDeliveryPreparation'))).toBe(1)

    const woken: string[] = [], reported: QueueEvent[] = [], buffered: QueueEvent[] = []
    let failing = false
    const wake = { wake: (key: string) => { woken.push(key); if (failing) throw new Error('fixture wake failed') } }
    const emitter = (reporting?: { queueEvent(event: QueueEvent): void }) => expression<() => { emit(event: QueueEvent): void }>(
      `() => (${port})`, { deliveryQueueWake: wake, deliveryReporting: reporting, bufferedQueueEvents: buffered })()
    const live = emitter({ queueEvent: event => { reported.push(event) } })
    const resolved = (key: string): QueueEvent => ({ type: 'holds-resolved', key, resolutions: [{ seq: 1, outcome: 'withdrawn', at: 1 }] })
    const others: QueueEvent[] = [{ type: 'stored', key: 'alpha' }, { type: 'writable', key: 'alpha' }, { type: 'retained', key: 'alpha', count: 1 }]
    for (const event of others) expect(live.emit(event)).toBeUndefined()
    expect(woken).toEqual([])
    expect(live.emit(resolved('alpha'))).toBeUndefined()
    expect(live.emit(resolved('beta'))).toBeUndefined()
    expect(woken).toEqual(['alpha', 'beta'])
    failing = true
    expect(() => live.emit(resolved('alpha'))).not.toThrow()
    expect(reported).toEqual([...others, resolved('alpha'), resolved('beta'), resolved('alpha')])
    failing = false
    emitter().emit(resolved('beta'))
    expect(woken).toEqual(['alpha', 'beta', 'alpha', 'beta'])
    expect(buffered).toEqual([resolved('beta')])
  })

  test('hold clock advancement follows queue replay and precedes resolution, maintenance and intake', () => {
    const started = onlyCallOf('deliveryQueue\\.start'), created = onlyCallOf('createMemoryHoldResolver')
    const maintenance = onlyCallOf('deliveryQueue\\.startMaintenance')
    expect(created).toBeLessThan(started)
    expect(started).toBeLessThan(maintenance)
    const between = SERVER_CODE.slice(started, maintenance)
    expect(between).toMatch(/for \(const key of deliveryQueue.keys\(\)\) if \(threadMemoryWorkAllowed\(key\)\)/)
    expect(between).toContain('threadMemory.advancePast(key, hold.arrived_at)')
    expect(created).toBeLessThan(onlyCallOf('deliveryQueue\\.startMaintenance'))
    expect(created).toBeLessThan(onlyCallOf('createPersonaConnectionManager'))
    expect(created).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    expect(mainExecutionAwaits().map(at => SERVER_CODE.slice(at, at + 70)).some(code => /(?:memoryHolds\.(resolve|retryPending)|postHolds\??\.)/.test(code))).toBe(false)
  })

  test('publication recovers joins then schedules own posts for applied personas before detached hold retries', async () => {
    const subscription = callArguments(SERVER_CODE, onlyCallOf('subscribeThreadView'))
    const keys = Object.values(THREAD_PERSONAS), calls: unknown[][] = []
    const pending = Promise.withResolvers<void>()
    for (const shuttingDown of [false, true]) {
      const publish = expression<() => void>(subscription, {
        shuttingDown, threadMemory: { published: () => calls.push(['published']) },
        personaConfig: { personas: keys.map(key => ({ key, agentStatus: 'supported' })) },
        ownPostJoins: { onSharedStatePublished: (key: string) => calls.push(['own-post', key]) },
        ownPostLookups: { kick: (key: string) => calls.push(['lookup', key]) },
        threadMemoryWorkAllowed: () => true,
        deliveryQueue: { keys: () => keys }, getAppliedPersona: (key: string) => key === keys[1],
        memoryHolds: { retryPending: (key: string) => { calls.push(['retry', key]); return pending.promise } },
      })
      expect(publish()).toBeUndefined()
    }
    expect(calls).toEqual([['published'], ...keys.flatMap(key => [['own-post', key], ['lookup', key]]), ['retry', keys[1]]])
    pending.reject(new Error('fixture resolution failed'))
    await createFakeClock().flush()
  })

  test('start runs the step for every key in the loop\'s own turn, and no key\'s resolution waits for another key\'s release', async () => {
    const keys: string[] = Object.values(THREAD_PERSONAS), calls: unknown[][] = [], releases = keys.map(() => Promise.withResolvers<void>())
    const loop = new Function('deliveryQueue', 'threadMemory', 'recoverQueuedJoins', 'postHolds', 'threadMemoryWorkAllowed', 'memoryHolds', startJoinRecoveryLoop())
    loop({ keys: () => keys, compact: async () => {} }, {}, (key: string) => calls.push(['recover', key]),
      { releaseUntracked: (key: string) => { calls.push(['release', key]); return releases[keys.indexOf(key)]!.promise } }, () => true,
      { resolve: async (...args: unknown[]) => { calls.push(['resolve', ...args]); return 'resolved' } })
    expect(calls.splice(0)).toEqual(keys.flatMap(key => [['recover', key], ['release', key]]))
    // Each key's one start resolution, with k8's second compaction, follows its own release.
    for (const index of [1, 0]) {
      releases[index]!.resolve(); await createFakeClock().flush()
      expect(calls.splice(0)).toEqual([['resolve', keys[index], 'recovered', true]])
    }
  })

  /**
   * The actual start step over recording holders: k8 answers `answer`, the
   * release settles when `released` does, and the teardown fence is open unless
   * `fence` closes it, always or only for its first reading (k8's ask).
   */
  function startStep(options: { answer?: MemoryHoldResult; fence?: 'closed' | 'closed for k8'; recoveryThrows?: boolean } = {}) {
    const calls: unknown[][] = [], released = Promise.withResolvers<void>()
    let readings = 0
    const step = expression<(key: string, loadingTurn?: boolean) => void>(`(() => { ${serverFunction(START_RECOVERY_STEP)}\nreturn ${START_RECOVERY_STEP} })()`, {
      deliveryQueue: { compact: async (key: string, current: () => boolean) => { calls.push(['compact', key, current()]) } },
      threadMemory: {}, threadMemoryWorkAllowed: () => options.fence === undefined || (options.fence === 'closed for k8' && readings++ !== 1),
      recoverQueuedJoins: (key: string) => { calls.push(['recover', key]); if (options.recoveryThrows) throw new Error('fixture recovery failed') },
      postHolds: { releaseUntracked: (key: string) => { calls.push(['release', key]); return released.promise } },
      memoryHolds: { resolve: async (...args: unknown[]) => { calls.push(['resolve', ...args]); return options.answer ?? 'resolved' } },
    })
    return { calls, released, step }
  }

  test.each([['resolved', 0], ['unknown', 1], ['retrying', 0], ['cancelled', 0]] as const)('the step compacts the key itself only when k8 cannot judge: %s gives %i', async (answer, compactions) => {
    const key = THREAD_PERSONAS.primary
    for (const loadingTurn of [false, true]) {
      const { calls, released, step } = startStep({ answer })
      step(key, loadingTurn)
      await createFakeClock().flush()
      // Nothing is compacted before the release is saved.
      expect(calls.filter(call => call[0] === 'compact')).toEqual([])
      released.resolve(); await createFakeClock().flush()
      expect(calls).toEqual([['recover', key], ['release', key], ['resolve', key, 'recovered', true], ...Array.from({ length: compactions }, () => ['compact', key, true])])
    }
  })

  test('at start k8 resolves only once the release settles; in a loading turn it is asked after the release, before the turn returns', async () => {
    const key = THREAD_PERSONAS.primary, start = startStep(), loading = startStep()
    start.step(key)
    await createFakeClock().flush()
    expect(start.calls).toEqual([['recover', key], ['release', key]])
    start.released.resolve(); await createFakeClock().flush()
    expect(start.calls).toEqual([['recover', key], ['release', key], ['resolve', key, 'recovered', true]])
    loading.step(key, true)
    expect(loading.calls).toEqual([['recover', key], ['release', key], ['resolve', key, 'recovered', true]])
    loading.released.resolve()
  })

  test.each([
    ['join recovery throws', { recoveryThrows: true }, 1], ['the fence is closed', { fence: 'closed' }, 0],
    ['the fence is closed for k8\'s ask and open by the compaction check', { fence: 'closed for k8' }, 0],
  ] as const)('when %s, no hold resolution runs beyond its permitted boundary', async (_label, options, compactions) => {
    const key = THREAD_PERSONAS.primary
    for (const loadingTurn of [false, true]) {
      const { calls, released, step } = startStep(options)
      step(key, loadingTurn)
      released.resolve(); await createFakeClock().flush()
      // A failed join recovery compacts the released key itself; a fence closed when k8 would be
      // asked compacts nothing, even when it has reopened by the check (no start resolution was made).
      expect(calls).toEqual('fence' in options && options.fence === 'closed' ? [] : [['recover', key], ['release', key], ...Array.from({ length: compactions }, () => ['compact', key, true])])
    }
  })

  test('a journal loaded after start gets the start step in its loading turn, after its clock passes each unresolved hold, once start has run and never while stopping', () => {
    const hook = onlyCallProps('createDeliveryQueue').get('onLoadedAfterStart')!
    expect(hook).toBe(`key => { if (!queueStartRecovered || shuttingDown) return for (const hold of deliveryQueue?.unresolvedHolds(key) ?? []) threadMemory?.advancePast(key, hold.arrived_at) ${START_RECOVERY_STEP}(key, true) }`)
    declaredOnce('queueStartRecovered')
    expect(assignmentsTo('queueStartRecovered').map(({ value }) => value)).toEqual(['true'])
    // Run the binding's own lines: collapsing them would join a bare `return` to the next statement.
    const bound = indicesOf(/\bonLoadedAfterStart\s*:/g, SERVER_CODE)
    expect(bound).toHaveLength(1)
    expect(withinCall(bound, onlyCallOf('createDeliveryQueue'))).toBe(1)
    const raw = SERVER_CODE.slice(SERVER_CODE.indexOf(':', bound[0]!) + 1, balancedAfter(SERVER_CODE, bound[0]!, '{', '}')[1] + 1)
    const key = THREAD_PERSONAS.primary
    const run = (recovered: boolean, stopping: boolean) => {
      const calls: unknown[][] = []
      const loaded = expression<(key: string) => void>(`(() => { ${serverFunction(START_RECOVERY_STEP)}\nreturn ${raw} })()`, {
        queueStartRecovered: recovered, shuttingDown: stopping, threadMemoryWorkAllowed: () => true,
        deliveryQueue: { unresolvedHolds: () => [{ arrived_at: 11 }, { arrived_at: 12 }], compact: async () => { calls.push(['compact']) } },
        threadMemory: { advancePast: (...args: unknown[]) => { calls.push(['advance', ...args]) } },
        recoverQueuedJoins: (k: string) => { calls.push(['recover', k]) },
        postHolds: { releaseUntracked: (k: string) => { calls.push(['release', k]); return Promise.resolve() } },
        memoryHolds: { resolve: async (...args: unknown[]) => { calls.push(['resolve', ...args]); return 'resolved' } },
      })
      loaded(key)
      return calls
    }
    // Before start's own pass has run, or while stopping, the hook does nothing.
    expect(run(false, false)).toEqual([])
    expect(run(true, true)).toEqual([])
    expect(run(true, false)).toEqual([['advance', key, 11], ['advance', key, 12], ['recover', key], ['release', key], ['resolve', key, 'recovered', true]])
  })

  test.each(['memoryHolds', 'postHolds', 'ownPostLookups', 'ownPostJoins'])('teardown isolates %s forget from the remaining per-key cleanup', async failed => {
    const calls: string[] = [], key = THREAD_PERSONAS.primary
    const error = new Error('fixture forget failed')
    const owners = ['personaRouting', 'deliveryReporting', 'sharedStateReporting', 'deliveryPreparation', 'deliveryEngines', 'deliveryLifecycle', 'memoryHolds', 'postHolds', 'threadMemoryRetries', 'ownPostLookups', 'ownPostJoins', 'threadMemory']
    const routing = expression<{ forget(key: string): Promise<void> }>(onlyCallProps('createPersonaLifecycle').get('routing')!, {
      forgetPersonaState,
      ...Object.fromEntries(owners.map(name => [name, {
        forget: (received: string) => { expect(received).toBe(key); calls.push(name); if (name === failed) throw error },
      }])),
    })
    expect(await expectRejection(routing.forget(key))).toBe(error)
    expect(calls).toEqual(owners)
  })

  test('removed-key cleanup forgets both resolvers before removing memory even after lifecycle teardown fails', async () => {
    const key = THREAD_PERSONAS.primary, calls: unknown[][] = []
    const teardown = objectProperties(onlyCallProps('createReloadController').get('lifecycle')!).get('teardown')!
    for (const present of [true, false]) {
      const error = new Error('fixture teardown failed')
      const run = expression<(persona: { key: string }) => Promise<void>>(teardown, {
        forgetPersonaState, ownPostLookups: { forget: (key: string) => calls.push(['lookup', key]) },
        ownPostJoins: { forget: (key: string) => calls.push(['own-post', key]) },
        personaLifecycleOps: { teardown: async () => { throw error } },
        personaConfig: { personas: present ? [{ key }] : [] },
        postHolds: { forget: (key: string) => calls.push(['post-holds', key]) },
        memoryHolds: { forget: (key: string) => calls.push(['forget', key]) },
        threadMemoryRetries: { forget: (...args: unknown[]) => calls.push(['retries', ...args]) },
        threadMemory: { remove: async (key: string) => { calls.push(['remove', key]) } },
      })
      expect(await expectRejection(run({ key }))).toBe(error)
    }
    expect(calls).toEqual([['lookup', key], ['own-post', key], ['post-holds', key], ['forget', key], ['retries', key, 'removal'], ['remove', key]])
  })

  test.each(['memoryHolds', 'postHolds', 'ownPostLookups', 'ownPostJoins'])('removed-key cleanup still removes Thread Memory when %s forget throws', async failed => {
    const key = THREAD_PERSONAS.primary, calls: unknown[][] = [], error = new Error('fixture forget failed')
    const teardown = objectProperties(onlyCallProps('createReloadController').get('lifecycle')!).get('teardown')!
    const run = expression<(persona: { key: string }) => Promise<void>>(teardown, {
      forgetPersonaState,
      ownPostLookups: { forget: (key: string) => { calls.push(['lookup', key]); if (failed === 'ownPostLookups') throw error } },
      ownPostJoins: { forget: (key: string) => { calls.push(['own-post', key]); if (failed === 'ownPostJoins') throw error } },
      postHolds: { forget: (key: string) => { calls.push(['post-holds', key]); if (failed === 'postHolds') throw error } },
      personaLifecycleOps: { teardown: async () => {} }, personaConfig: { personas: [] },
      memoryHolds: { forget: (key: string) => { calls.push(['forget', key]); if (failed === 'memoryHolds') throw error } },
      threadMemoryRetries: { forget: (...args: unknown[]) => calls.push(['retries', ...args]) },
      threadMemory: { remove: async (key: string) => { calls.push(['remove', key]) } },
    })
    expect(await expectRejection(run({ key }))).toBe(error)
    expect(calls).toEqual([['lookup', key], ['own-post', key], ['post-holds', key], ['forget', key], ['retries', key, 'removal'], ['remove', key]])
  })

  test('start wake and reload count read open queue work through the shared predicates', () => {
    expect(importSource(SERVER_CODE, 'isOpenItem')).toBe('./delivery-queue.ts')
    expect(SERVER_CODE).toContain("for (const p of personaConfig.personas) if (deliveryQueue!.items(p.key).some(i => isOpenItem(i) && i.records.some(r => r.kind === 'sent'))) deliveryEngines.wake(p.key)")
    expect(onlyCallProps('createReloadController').get('queueOpenCount')).toBe('key => deliveryQueue?.openCount(key) ?? 0')
  })

  test('recovered releases buffered before reporting are replayed from the current queue then cleared', () => {
    const created = onlyCallOf('createDeliveryReporting')
    const replay = SERVER_CODE.indexOf('for (const { key, item } of bufferedHeldReleases.values())')
    expect(replay).toBeGreaterThan(created)
    const end = SERVER_CODE.indexOf('bufferedHeldReleases.clear()', replay) + 'bufferedHeldReleases.clear()'.length
    expect(SERVER_CODE.slice(replay, end).replace(/\s+/g, ' ').trim()).toBe("for (const { key, item } of bufferedHeldReleases.values()) deliveryReporting.received(key, deliveryQueue.item(key, item.accepted.seq) ?? item, 'recovered') bufferedHeldReleases.clear()")
    expect(replay).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
  })
})

describe('reply reminders use authoritative rows and the durable delivery path', () => {
  test('b.kgd turn-end engine reads and reply-reminder wiring keep their default single-call path', () => {
    const engine = stripComments(readFileSync(new URL('../src/delivery-engine.ts', import.meta.url), 'utf8'))
    const at = engine.indexOf('async function readRow(')
    expect(at).toBeGreaterThanOrEqual(0)
    const readRow = engine.slice(...balancedAfter(engine, at, '{', '}'))
    const native = readRow.slice(...balancedAfter(readRow, readRow.indexOf('const read = async () =>'), '{', '}'))
    const gets = indicesOf(/\breadClient\.get\s*\(/g, native)
    expect(gets).toHaveLength(1)
    expect(callArguments(native, gets[0]!)).toBe('{ instance_id: deps.instanceId(key) }')
    expect(indicesOf(/\bad\s*\(/g, native)).toHaveLength(1)
    expect(native).not.toMatch(/\b(?:catch|for|while)\b/)
    const engineCall = onlyCallProps('createDeliveryEngines').get('call')!
    expect(indicesOf(/\bwithOutageDetection\s*\(/g, engineCall)).toHaveLength(1)
    const reminder = onlyCallProps('createReplyReminders').get('getRow')!
    for (const path of [readRow, engineCall, reminder]) {
      expect(path).not.toMatch(/\b(?:retryStoreBusyRead|callWithAdTries|readPersonaOwnRow)\s*\(/)
      expect(path).not.toMatch(/\bretryStoreBusy\s*:\s*true\b/)
    }
  })

  test('independent polling starts unconditionally before the start bring-up, including when health checks are disabled', () => {
    const starts = indicesOf(/\breplyReminders\.start\s*\(/g, SERVER_CODE)
    expect(starts).toHaveLength(1)
    expect(atMainTopLevel(SERVER_CODE, starts[0]!)).toBe(true)
    expect(callArguments(SERVER_CODE, starts[0]!)).toBe('')
    expect(starts[0]).toBeGreaterThan(onlyCallOf('createReplyReminders'))
    expect(starts[0]).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
  })

  test('the poller reads through the persona client and gates on the live up/configured/connected state', () => {
    expect(importSource(SERVER_CODE, 'createReplyReminders')).toBe('./reply-reminder.ts')
    const deps = onlyCallProps('createReplyReminders')
    expect([...deps.keys()].sort()).toEqual(['queue', 'getRow', 'ready', 'enabled', 'prepare', 'onError'].sort())
    expect(deps.get('queue')).toBe(onlyCallProps('createDeliveryEngines').get('queue'))
    const getRow = deps.get('getRow')!
    expect(getRow).toBe("async (key, current) => { const at = ownRowObservationAt(key, { site: 'reply reminder', what: 'get', actGoes: current }) try { at.readOwnership!.check() const client = await deliveryClients!.clientFor(key) if (!current()) return undefined at.readOwnership!.check() const read = () => withOutageDetection(key, undefined, 'get', c => c.get({ instance_id: personaInstanceId(key) }), { client: client as Client, runningAgentReadGoes: () => current() && at.readOwnership!.current(), isShuttingDown: () => !at.readOwnership!.current() || !current(), armsNothing: { personaConfigured: () => !!getAppliedPersona(key) } }) const row = await qualifyPersonaOwnRowRead(key, await read(), read, at) at.readOwnership!.check() if (!current()) return undefined return applyDeliveryOwnRowRead(key, row, at.observation) ? undefined : row } catch (error) { if (error instanceof OwnRowSettleCancelled || !at.readOwnership!.current()) return undefined if (!current()) return undefined await handleDeliveryReadError(key, error, 'get') throw error } }")
    expect(importSource(SERVER_CODE, 'applyDeliveryOwnRowRead')).toBe('./session-manager.ts')
    expect(importSource(SERVER_CODE, 'handleDeliveryReadError')).toBe('./session-manager.ts')
    expect(deps.get('ready')).toBe('key => !shuttingDown && deliveryLifecycle?.active(key) === true && !!getAppliedPersona(key) && isPersonaUp(key) && getSessionByPersona(key)?.connected === true && !isDryRun() && !isRestartPendingOrActive(key) && !conflictLatch.isLatched(key) && !invalidFlagsHold.isHeld(key) && personaKillFailureAlerts?.isOpen(key) !== true && !waitsOnKillFailedHold(key) && !isOwnRowOldLifeHeld(key) && !oldLifeHeldDirectory(getAppliedPersona(key)!.working_directory)')
    expect(deps.get('enabled')).toBe('key => getAppliedPersona(key)?.stop_hook_bootstrap !== false')
    expect(deps.get('prepare')).toBe('(key, item) => deliveryPreparation!.prepare(key, item)')
  })

  test('reply calls reach the reminder tracker and shutdown stops it before clients and the journal close', () => {
    const tools = objectProperties(spreadConstObject('sessionToolDeps'))
    expect(tools.get('onReplyCall')).toBe('key => replyReminders?.noteReplyCall(key)')
    const [start, end] = shutdownBody(SERVER_CODE)
    const stopping = SERVER_CODE.slice(start, end)
    expect(stopping).toContain('const remindersStopping = replyReminders?.stop()')
    expect(stopping.indexOf('await remindersStopping')).toBeGreaterThan(stopping.indexOf('replyReminders?.stop()'))
    expect(stopping.indexOf('await remindersStopping')).toBeLessThan(stopping.indexOf('await deliveryClients?.close()'))
    expect(stopping.indexOf('await remindersStopping')).toBeLessThan(stopping.indexOf('await deliveryQueue?.stop()'))
  })
})

function stageLookup(): string {
  return onlyCallProps('createQueuedAckCallback').get('reactionsInForce')!
}

/** The stage lookup's whole declaration in server.ts, to run as an expression. */
function stageLookupText(): string {
  const fn = moduleFunction(stageLookup())
  return SERVER_CODE.slice(fn.at, fn.end + 1)
}

// main cannot run in units; behavior belongs to the reporting suites.
describe('typed delivery reporting production wiring', () => {
  test('one reporting consumer uses the live applied lookup, notifier, episodes and timer', () => {
    expect(callsOf('createDeliveryReporting')).toHaveLength(1)
    const props = onlyCallProps('createDeliveryReporting')
    expect(props.get('queue')).toBe('deliveryQueue!')
    expect(props.get('episodes')).toBe(constOf('createPersonaEpisodes'))
    expect(props.get('persona')).toBe('getAppliedPersona')
    expect(props.get('notify')).toBe('(key, text, options) => personaNotifier.notify(key, text, options)')
    const calls: unknown[][] = [], options = { tracking: { signal: new AbortController().signal } }
    const notify = expression<(key: string, text: string, options?: unknown) => void>(props.get('notify')!, {
      personaNotifier: { notify: (...args: unknown[]) => { calls.push(args) } },
    })
    notify('alpha', 'notice', options); notify('beta', 'plain notice')
    expect(calls).toEqual([['alpha', 'notice', options], ['beta', 'plain notice', undefined]])
    expect(calls[0]![2]).toBe(options)
    expect(props.get('stuckAfterMs')).toBe('testTimers.deliveryStuckAfterMs')
    const state = props.get('state')!
    for (const dependency of ['isPersonaUp', 'isLatched', 'isHeld', 'waitsOnKillFailedHold', 'isOwnRowOldLifeHeld', 'isTagUpgradePending', 'backoffIsAtCap', 'getOutageFlags', 'hasNotConnectedEpisode', 'hasNativePromptWarning', 'isLaunchInFlight']) expect(state).toContain(dependency + '(')
    expect(state).toContain('!shuttingDown')
  })
  test('startup corruption evidence is buffered before reporting exists, then replayed after its creation', () => {
    expect(SERVER_CODE).toMatch(/else bufferedQueueEvents\.push\(event\)/)
    expect(SERVER_CODE).toMatch(/for \(const event of bufferedQueueEvents\.splice\(0\)\) deliveryReporting\.queueEvent\(event\)/)
    expect(SERVER_CODE).toMatch(/deliveryReporting\.startupFindings\(deliveryQueue!\.startupFindings\(\)\)/)
    const created = onlyCallOf('createDeliveryReporting')
    expect(SERVER_CODE.indexOf('bufferedQueueEvents.splice(0)')).toBeGreaterThan(created)
    expect(SERVER_CODE.indexOf('deliveryReporting.startupFindings')).toBeGreaterThan(created)
  })
  test('intake and engine report through the one consumer; upgrade inspection retains the per-persona scope', () => {
    expect(onlyCallProps('createDeliveryPreparation').get('onReceived')).toBe('(key, item) => deliveryReporting?.received(key, item)')
    expect(onlyCallProps('createPersonaRouting').get('onReceived')).toBe("(key, item, mode) => { if (deliveryReporting) deliveryReporting.received(key, item, mode) else if (mode === 'recovered') bufferedHeldReleases.set(`${key}:${item.accepted.seq}`, { key, item }) }")
    const engine = onlyCallProps('createDeliveryEngines')
    expect(engine.get('onEvent')).toBe("event => { if (event.type === 'item-delivered') noticeEpisodes.end(event.key, 'ad-delivery-unconfirmed') deliveryEngineEvents.emit(event) }")
    expect(engine.get('inspectUpgrade')).toContain('deliveryScope.run(key, client as Client, beforeCall,')
    expect(engine.get('inspectUpgrade')).toContain('inspectPersonaUpgrade(key, getAppliedPersona(key))')
    expect(engine.get('refreshTranscript')).toContain('deliveryScope.run(key, client as Client, beforeCall, () => refreshDeliveryTranscript(key, current))')
    expect(importSource(SERVER_CODE, 'refreshDeliveryTranscript')).toBe('./session-manager.ts')
    const life = onlyCallProps('createDeliveryLifecycle')
    expect(life.has('onReconnectScreen')).toBe(false)
    expect(onlyCallProps('createDeliveryReporting').has('reconnectBlocked')).toBe(false)
  })
  test.each([
    ['queued', 'createQueuedAckCallback'],
    ['delivered', 'createDeliveryAckCallback'],
  ])('%s reporting reads the per-persona Reactions In Force and uses the persona client', (stage, factory) => {
    const ACK_REACTIONS: keyof DeliveryAckDeps = 'reactionsInForce'
    const effect = onlyCallProps('createDeliveryReporting').get(stage)!
    expect(effect).toBe(`${factory}({ ${ACK_REACTIONS}: reactionsInForceFor, clientFor, queue: deliveryQueue! })`)
    expect(callsOf(factory)).toHaveLength(1)
    expect(importSource(SERVER_CODE, factory)).toBe('./ack-tracker.ts')
    const adapter = onlyCallProps(factory)
    expect([...adapter.keys()].sort()).toEqual([ACK_REACTIONS, 'clientFor', 'queue'].sort())
    expect(adapter.get(ACK_REACTIONS)).toBe('reactionsInForceFor')
    expect(adapter.get('clientFor')).toBe('clientFor')
    expect(adapter.get('queue')).toBe('deliveryQueue!')
    expect(effect).not.toContain('consumeAck(')
    expect(effect).not.toContain('getReplySettings')
  })

  test('the production queued and delivered callbacks, executed, add each persona\'s own Reaction In Force: a recorded one, else its applied Effective one, and nothing for Off', async () => {
    _resetAckTracker(); _resetReactionsInForce()
    const config = makeMultiPersonaConfig([
      { name: 'Alpha', queued_ack_reaction: 'alpha_applied_q', ack_reaction: 'alpha_applied_d' },
      { name: 'Beta', queued_ack_reaction: false, ack_reaction: 'beta_applied_d' },
      { name: 'Gamma', queued_ack_reaction: 'gamma_applied_q', ack_reaction: false },
    ], '/base')
    const [alpha, beta, gamma] = config.personas as [Persona, Persona, Persona]
    const keys = [alpha.key, beta.key, gamma.key]
    // Alpha's record differs from its applied values; Beta and Gamma have none and fall back to their applied ones.
    recordReactionsInForce({ key: alpha.key, queued_ack_reaction: 'alpha_recorded_q', ack_reaction: 'alpha_recorded_d' })
    const calls: string[] = []
    const web = (key: string) => ({ reactions: {
      add: async ({ name }: { name: string }) => { calls.push(`${key}:add:${name}`) },
      remove: async ({ name }: { name: string }) => { calls.push(`${key}:remove:${name}`) },
    } })
    const remembered: string[] = []
    const lookup = expression<DeliveryAckDeps['reactionsInForce']>(stageLookupText(), {
      reactionsInForceOf, getAppliedPersona: (key: string) => config.personas.find(p => p.key === key),
    })
    const bindings = {
      createQueuedAckCallback, createDeliveryAckCallback, [stageLookup()]: lookup, clientFor: web,
      deliveryQueue: { rememberQueuedReaction: async (key: string, _seq: number, name: string) => { remembered.push(`${key}:${name}`); return name } },
    }
    const reporting = onlyCallProps('createDeliveryReporting')
    const queued = expression<(key: string, item: QueueItem) => Promise<void>>(reporting.get('queued')!, bindings)
    const delivered = expression<(key: string, item: QueueItem) => Promise<void>>(reporting.get('delivered')!, bindings)
    // An unannotated record, so the queued stage adopts the persona's Queued Reaction In Force.
    const item = (seq: number, isDelivered: boolean): QueueItem => ({
      accepted: { v: 1, kind: 'accepted', seq, received_at: 1, ...slackInput({ ts: `1700000000.00000${seq}` }), ts: `1700000000.00000${seq}` },
      records: [], delivered: isDelivered, unknownSend: false, retypeCount: 0, nextAttempt: 1,
    })
    try {
      for (const key of keys) await queued(key, item(1, false))
      expect(calls).toEqual([`${alpha.key}:add:alpha_recorded_q`, `${gamma.key}:add:gamma_applied_q`])
      expect(remembered).toEqual([`${alpha.key}:alpha_recorded_q`, `${gamma.key}:gamma_applied_q`])
      calls.length = 0
      for (const key of keys) await delivered(key, item(2, true))
      expect(calls).toEqual([`${alpha.key}:add:alpha_recorded_d`, `${beta.key}:add:beta_applied_d`])
    } finally {
      _resetAckTracker(); _resetReactionsInForce()
    }
  })
})

// ---------------------------------------------------------------------------
// Static audit: server start records each persona's Reactions In Force from
// the start configuration, before anything can connect or launch; a confirmed
// apply records none (only its bring-ups' Launch Calls do, in
// session-manager.ts)
// ---------------------------------------------------------------------------

describe('main() records each persona\'s Reactions In Force from the start configuration, right after the start assignment and before any Slack connection or launch; a confirmed apply records none', () => {
  const RECORD: keyof typeof ReactionsInForceModule = 'recordReactionsInForce'
  const recordCalls = (): number[] => indicesOf(new RegExp(`(?<![\\w.$]|function\\s+)${RECORD}\\s*\\(`, 'g'), SERVER_CODE)
  /** Offset of the `for` statement of server.ts's only record call. */
  const recordLoop = (): number => {
    const calls = recordCalls()
    expect(calls).toHaveLength(1)
    return SERVER_CODE.lastIndexOf('for', calls[0]!)
  }

  test('server.ts calls it once, as `for (const <p> of <the start configuration>.personas) recordReactionsInForce(<p>)`, a statement of main()\'s own list (behind no branch, so in dry run too), with persona-reactions.ts\'s function', () => {
    const { outcome, loaded } = startResolution(SERVER_CODE)
    const at = recordLoop()
    const statement = SERVER_CODE.slice(at, SERVER_CODE.indexOf('\n', at)).trim()
    expect(statement).toMatch(new RegExp(`^for \\(const (\\w+) of (?:${outcome}\\.config|${loaded})\\.personas\\) ${RECORD}\\(\\1\\);?$`))
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(importSource(SERVER_CODE, RECORD)).toBe('./persona-reactions.ts')
    // Its import and that call are its only mentions.
    expect(indicesOf(new RegExp(`\\b${RECORD}\\b`, 'g'), SERVER_CODE)).toHaveLength(2)
  })

  test('runs immediately after the start assignment, before journal replay or service work', () => {
    const { assignAt } = startResolution(SERVER_CODE)
    const at = recordLoop()
    expect(at).toBeGreaterThan(assignAt)
    expect(mainExecutionAwaits().filter(offset => offset > assignAt && offset < at).map(offset => SERVER_CODE.slice(offset, SERVER_CODE.indexOf('\n', offset)).trim())).toEqual([])
  })

  test.each<[string, () => number[]]>([
    ['the connection manager (createPersonaConnectionManager)', () => callsOf('createPersonaConnectionManager')],
    ['the bring-up controller (createPersonaBringUpController)', () => callsOf('createPersonaBringUpController')],
    ['the delivery reporting with the stage callbacks (createDeliveryReporting)', () => callsOf('createDeliveryReporting')],
    ['every launching path (the retry controller, the restart module, the start bring-up and the health check)', latchStartPass],
    ['Bun.serve', () => callsOf('Bun\\.serve')],
  ])('runs BEFORE %s', (_label, anchors) => {
    const later = anchors()
    expect(later.length).toBeGreaterThan(0)
    for (const at of later) expect(recordLoop()).toBeLessThan(at)
  })

  test('a confirmed apply records none: onApplied names no record call, the one call is outside the reload controller, and only server.ts (start) and session-manager.ts (Launch Calls) call it in src/', () => {
    const onApplied = onlyCallProps('createReloadController').get('onApplied')!
    expect(onApplied).toBeDefined()
    expect(onApplied).not.toContain(RECORD)
    const [open, close] = balancedAfter(SERVER_CODE, onlyCallOf('createReloadController'), '(', ')')
    expect(recordCalls().filter((at) => at > open && at < close)).toEqual([])
    const callers = srcFiles()
      .filter(([path]) => path !== 'src/persona-reactions.ts')
      .filter(([, source]) => new RegExp(`(?<![\\w.$]|function\\s+)${RECORD}\\s*\\(`).test(stripComments(source)))
      .map(([path]) => path)
      .sort()
    expect(callers).toEqual(['src/server.ts', 'src/session-manager.ts'])
  })
})

// ---------------------------------------------------------------------------
// Static audit: Reactions In Force (SR-3.1, SR-3.2, SR-3.5, SR-3.6)
//
// main() records each configured persona's two reactions from the start's
// resolved configuration as the statement right after the start sets the
// applied config: before the queue starts (its replay), before any stage
// callback, connection, MCP tool or launch exists. A confirmed apply records
// none; only a Launch Call's end does (session-manager.ts, covered in
// tests/launch-contract.test.ts). Every reaction consumer (intake's queued
// choice, both acknowledgement stages, the react/reply tools) holds the one
// module-scope lookup, read at call time. The runtime timing is driven through
// the reload harness in tests/reaction-lifecycle.test.ts; main() never runs.
// ---------------------------------------------------------------------------

describe('Reactions In Force: one start record and one per-persona lookup', () => {
  const RECORD: keyof typeof ReactionsInForceModule = 'recordReactionsInForce'
  const LOOKUP: keyof typeof ReactionsInForceModule = 'reactionsInForceOf'
  const SESSION_TOOLS_REACTIONS: keyof SessionToolDeps = 'reactionsInForce'
  const ACK_REACTIONS: keyof DeliveryAckDeps = 'reactionsInForce'

  test('the start records every configured persona from the resolved start configuration, as the statement right after the applied config is set, and nowhere else', () => {
    expect(importSource(SERVER_CODE, RECORD)).toBe('./persona-reactions.ts')
    const { outcome, loaded, assignAt } = startResolution(SERVER_CODE)
    const recordLoop = new RegExp(
      `(?<![\\w.$])${loaded}\\s*=\\s*${outcome}\\s*\\.\\s*config\\s*;?\\s*` +
        `for\\s*\\(\\s*const\\s+(\\w+)\\s+of\\s+(?:${outcome}\\s*\\.\\s*config|${loaded})\\s*\\.\\s*personas\\s*\\)\\s*\\{?\\s*${RECORD}\\s*\\(\\s*\\1\\s*\\)\\s*;?\\s*\\}?`,
      'g',
    )
    expect(indicesOf(recordLoop, SERVER_CODE)).toEqual([assignAt])
    const loopAt = assignAt + SERVER_CODE.slice(assignAt).search(/\bfor\s*\(/)
    expect(atMainTopLevel(SERVER_CODE, loopAt)).toBe(true)
    // The start's is server.ts's only record: no apply callback, bring-up or
    // reload step records one, so a confirmed change waits for a Launch.
    expect(callsOf(RECORD)).toEqual([expect.any(Number)])
    expect(callsOf(RECORD)[0]!).toBeGreaterThan(loopAt)
  })

  test.each<[string, () => number[]]>([
    ['the queue start, which replays the journal', () => [onlyCallOf('deliveryQueue\\.start')]],
    ['the delivery reporting that holds both stage callbacks', () => [onlyCallOf('createDeliveryReporting')]],
    ['the delivery engines', () => [onlyCallOf('createDeliveryEngines')]],
    ['the connection manager (intake)', () => [onlyCallOf('createPersonaConnectionManager')]],
    ['Bun.serve (the MCP tools)', () => callsOf('Bun\\.serve')],
    ['the launch prompt preparer', () => [onlyCallOf('setSystemPromptPreparer')]],
    ['the start bring-up (<controller>.runStartBringUp)', () => [startResolution(SERVER_CODE).bringUpAt]],
    ['the restart and health-check launches', () => [onlyCallOf('initRestart'), onlyCallOf('initHealthCheck')]],
  ])('the start record comes before %s', (_label, later) => {
    const recordAt = onlyCallOf(RECORD)
    const offsets = later()
    expect(offsets.length).toBeGreaterThan(0)
    for (const at of offsets) expect(recordAt).toBeLessThan(at)
  })

  test('intake, both acknowledgement stages and the react/reply tools hold the one module-scope lookup over the applied persona, read at call time', () => {
    expect(importSource(SERVER_CODE, LOOKUP)).toBe('./persona-reactions.ts')
    declaredOnce('reactionsInForceFor')
    expect(insideMain(SERVER_CODE.search(/\bfunction\s+reactionsInForceFor\b/))).toBe(false)
    expect(serverFunction('reactionsInForceFor').replace(/\s+/g, ' '))
      .toBe(`function reactionsInForceFor(key: string): ReactionsInForce | undefined { return ${LOOKUP}(key, getAppliedPersona(key)) }`)
    expect(callsOf(LOOKUP)).toHaveLength(1)
    expect(objectProperties(spreadConstObject('sessionToolDeps')).get(SESSION_TOOLS_REACTIONS)).toBe('reactionsInForceFor')
    expect(onlyCallProps('createPersonaRouting').get(ROUTING_REACTIONS)).toBe('reactionsInForceFor')
    for (const factory of ['createQueuedAckCallback', 'createDeliveryAckCallback']) expect(onlyCallProps(factory).get(ACK_REACTIONS)).toBe('reactionsInForceFor')
    // The declaration and those four bindings are its only mentions: no
    // wrapper, no copy taken at import, no second lookup.
    expect(indicesOf(/\breactionsInForceFor\b/g, maskLiterals(SERVER_CODE))).toHaveLength(5)
  })

  test('the reply settings carry chunking only: server.ts reads no reaction setting outside the lookup', () => {
    expect(objectProperties(spreadConstObject('sessionToolDeps')).get('getReplySettings')).toBe('getReplySettings')
    expect(indicesOf(/\b(?:queued_)?ack_reaction\b/g, maskLiterals(SERVER_CODE))).toEqual([])
  })
})

describe('production bring-up reaction recovery', () => {
  test.each(['remove/re-add', 'destructive modification', 'startup retry'] as const)('%s restores retained queued feedback on actual client bring-up, without an extra manual recovery', async path => {
    _resetAckTracker(); _resetReactionsInForce()
    const e = await makeEngineHarness()
    e.p().row.state = 'working'
    const n = await makeDeliveryNoticeHarness({ queue: e.queue })
    const authority = makeSharedAuthority(e.root, makePersonaConfigInput({ personas: [makePersona({ name: 'alpha' }, e.root)] }, e.root))
    const conn = makeConnectionHarness([{ name: 'alpha' }], e.root, {
      incarnationFor: key => authority.incarnation(key),
      files: true, stubOptions: { alpha: { appId: 'A0RESTORE', ...(path === 'startup retry' ? { authTest: [{ kind: 'network' } as const] } : {}) } },
    })
    const persona = conn.p('alpha'), config = conn.config!, stub = conn.stub(persona)
    // The persona's own Queued Reaction In Force, as server start records it,
    // unlike its applied (server-wide default) value.
    const queuedName = 'alpha_in_force'
    expect(persona.queued_ack_reaction).not.toBe(queuedName)
    recordReactionsInForce({ key: persona.key, queued_ack_reaction: queuedName, ack_reaction: persona.ack_reaction })
    const lookup = expression(stageLookupText(), { reactionsInForceOf, getAppliedPersona: conn.getPersona })
    const launches: string[] = []
    const controller = createPersonaBringUpController({
      connections: conn.manager, clock: conn.clock, dryRun: false,
      checkConfigDir: () => ({ ok: true }), appliedPersonas: () => conn.personas,
      launch: expression(onlyCallProps('createPersonaBringUpController').get('launch')!, {
        personaConfig: config, appliedConfig: config,
        spawnForPersona: async (p: typeof persona) => { launches.push(p.key) },
      }),
      log: line => conn.lines.push(line),
    })
    const reporting = createDeliveryReporting({
      queue: e.queue, episodes: n.rig.episodes, persona: conn.getPersona,
      postOriginalNotice: createOriginalConversationPoster({ clientFor: conn.clientFor }),
      state: key => ({ up: controller.isUp(key) }), log: line => n.logs.push(line),
      notify: (key, text) => n.h.notifier.notify(key, text),
      queued: expression(onlyCallProps('createDeliveryReporting').get('queued')!, {
        createQueuedAckCallback, [stageLookup()]: lookup, clientFor: conn.clientFor, deliveryQueue: e.queue,
      }),
    })
    const preparation = createDeliveryPreparation({
      queue: e.queue, clock: conn.clock, clientFor: conn.clientFor, resolveUserName: async (_key, user) => user,
      onReceived: (key, item) => reporting.received(key, item), wake: key => e.engine.wake(key),
    })
    const membership = createChannelMembership({ authority, dryRun: false, log: line => conn.lines.push(line), requestReconciliation: key => scanner.request(key) })
    const scanner = createMembershipScanner({ authority, membership, dryRun: false, connections: conn.manager, clock: conn.clock, log: line => conn.lines.push(line) })
    const membershipStatus = membershipConnectionListener(membership, scanner, conn.manager, false)
    const membershipReadiness = createMembershipReadiness({ authority, provenance: key => conn.manager.provenance(key), inventory: key => scanner.status(key), dryRun: false, log: line => conn.lines.push(line) })
    const bindings = {
      membershipStatus, membershipReadiness, ownPostLookups: undefined, threadMemoryWorkAllowed: () => true,
      composePersonaStatusListeners, createPersonaUpFlushListener, createQueuedRestorationListener, personaNotifier: n.h.notifier, bringUps: controller,
      deliveryPreparation: preparation, deliveryReporting: reporting, sharedStateReporting: undefined, clientFor: conn.clientFor,
      personaConfig: config, appliedConfig: config, configInEffect,
    }
    conn.onStatus = expression(onlyCallProps('createPersonaConnectionManager').get('onStatus')!, bindings)
    const onApplied = expression<(config: PersonaConfig) => void>(onlyCallProps('createReloadController').get('onApplied')!, bindings)
    const settle = async () => { await conn.clock.flush(); await e.clock.flush() }
    const teardown = async () => {
      controller.cancel(persona.key)
      await conn.manager.stop(persona.key)
      reporting.forget(persona.key); preparation.forget(persona.key); forgetPersonaAcks(persona.key); forgetReactionsInForce(persona.key)
      await settle()
    }
    try {
      // Unannotated, so the queued stage takes the name from the persona's lookup (and keeps it on the record).
      const accepted = await e.queue.accept(persona.key, slackInput())
      if (accepted.status === 'failed') throw new Error('store failed')
      await e.queue.append(persona.key, { v: 1, kind: 'fixed', seq: accepted.seq, parts: ['retained fixed input'] })
      await controller.bringUp(persona, conn.personas)
      // The server's end-of-startup recovery is allowed once. Subsequent
      // recovery must be triggered by the actual production callbacks.
      await preparation.recover()
      await settle()
      if (path === 'startup retry') {
        expect(conn.clientFor(persona.key)).toBeUndefined()
        expect(stub.calls.reactionsAdd).toEqual([])
        await conn.clock.runNext()
      } else {
        expect(stub.calls.reactionsAdd.map(call => call.name)).toEqual([queuedName])
        if (path === 'destructive modification') { onApplied(config); await settle() }
        await teardown()
        expect(conn.clientFor(persona.key)).toBeUndefined()
        if (path === 'remove/re-add') { onApplied(config); await settle() }
        expect(stub.calls.reactionsRemove.map(call => call.name)).toEqual([queuedName])
        await controller.bringUp(persona, conn.personas)
      }
      expect(conn.manager.status(persona.key)?.state).toBe('up')
      for (let turn = 0; turn < 5 && scanner.status(persona.key).state !== 'complete'; turn++) await conn.clock.runNext()
      expect(membershipReadiness.read(persona.key).inventory.state).toBe('complete')
      expect(conn.lines.filter(line => line.includes('status listener'))).toEqual([])
      expect(controller.isUp(persona.key)).toBe(true)
      expect(conn.clientFor(persona.key)).toBeDefined()
      if (path === 'startup retry') expect(launches).toEqual([persona.key])
      const expectedAdds = path === 'startup retry' ? 1 : 2
      for (let turn = 0; turn < 20 && stub.calls.reactionsAdd.length < expectedAdds; turn++) await settle()
      await e.tick()
      expect(e.keyCalls()).toEqual([])
      expect(e.queue.openCount(persona.key)).toBe(1)
      expect(e.queue.item(persona.key, accepted.seq)!.fixed!.parts).toEqual(['retained fixed input'])
      expect(n.logs.filter(line => line.includes(MESSAGE_RECEIVED))).toHaveLength(1)
      const visible = new Set<string>()
      for (const call of stub.callLog) {
        if (call.method !== 'reactions.add' && call.method !== 'reactions.remove') continue
        const args = call.args
        if (typeof args !== 'object' || args === null || !('name' in args) || typeof args.name !== 'string') throw new Error('invalid reaction call')
        if (call.method === 'reactions.add') visible.add(args.name)
        else visible.delete(args.name)
        expect(visible.size).toBeLessThanOrEqual(1)
      }
      expect({ adds: stub.calls.reactionsAdd.map(call => call.name), visible: [...visible] }).toEqual({
        adds: Array(expectedAdds).fill(queuedName), visible: [queuedName],
      })
    } finally {
      scanner.close(); membership.close(); membershipReadiness.close()
      controller.cancelAll()
      await conn.manager.stopAll()
      await preparation.stop()
      expect(conn.clock.pendingCount()).toBe(0)
      assertNoLeak({ lines: conn.lines, logs: n.logs, calls: stub.callLog, authority: writtenFile(authority.path) })
      await n.cleanup(); await e.cleanup(); _resetAckTracker(); _resetReactionsInForce()
    }
  })
})

// Exercise only extracted production wiring, never main or reporter policy.
describe('shared-state reporting production wiring', () => {
  const factory = 'createSharedStateReporting'
  const watch = 'reload\\.sharedChannels\\(\\)!\\.watch'

  function mainStatements(): string[] {
    const tree = ts.createSourceFile('main.ts', SERVER_CODE.slice(...mainBody(SERVER_CODE)), ts.ScriptTarget.Latest, true)
    return tree.statements.map(node => node.getText(tree))
  }

  test('one reporter beside delivery reporting shares episodes, log, persona and the recovered authority', () => {
    const at = onlyCallOf(factory), props = onlyCallProps(factory)
    expect(importSource(SERVER_CODE, factory)).toBe('./shared-state-reports.ts')
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(onlyCallOf('createDeliveryReporting'))
    expect(at).toBeGreaterThan(onlyCallOf('createChannelMembership'))
    expect(at).toBeLessThan(onlyCallOf('createMembershipScanner'))
    const delivery = onlyCallProps('createDeliveryReporting')
    for (const name of ['episodes', 'log', 'persona']) expect(props.get(name)).toBe(delivery.get(name))
    expect(props.get('episodes')).toBe(constOf('createPersonaEpisodes'))
    expect(props.get('authority')).toBe(onlyCallProps('createChannelMembership').get('authority'))
    expect(props.get('membership')).toBe('channelMembership')
    expect(props.get('mode')).toBe(objectProperties(spreadConstObject('sessionToolDeps')).get(SESSION_TOOLS_CHANNEL_MODE))
    expect(SERVER_CODE).toMatch(/sharedStateReporting = createSharedStateReporting\(/)
  })

  test('scanner and mode adapters read holders at call time, including before the scanner exists', () => {
    const props = onlyCallProps(factory), calls: unknown[][] = []
    const authority = {}, membership = {}, episodes = {}
    const adapters = expression<() => {
      deps: SharedStateReportingDeps
      replace(scanner: Pick<MembershipScanner, 'status' | 'ended'>, mode: 'strict' | 'open'): void
    }>(`() => {
      let membershipScanner;
      let personaConfig = { channel_mode: 'strict' };
      const deps = { ${[...props].map(([name, value]) => `${name}: ${value}`).join(',')} };
      return { deps, replace(scanner, mode) { membershipScanner = scanner; personaConfig = { channel_mode: mode }; } };
    }`, {
      noticeEpisodes: episodes, channelMembership: membership, reload: { sharedChannels: () => authority }, channelModeOf,
      getAppliedPersona: (key: string) => ({ key, name: key }), console: { error: (...args: unknown[]) => calls.push(args) },
    })()
    expect<object>(adapters.deps.episodes).toBe(episodes)
    expect<object>(adapters.deps.authority).toBe(authority)
    expect<object>(adapters.deps.membership).toBe(membership)
    expect(adapters.deps.mode()).toBe('strict')
    expect(adapters.deps.scanStatus(THREAD_PERSONAS.primary)).toEqual({ state: 'unverified', pages: 0, positives: 0 })
    expect(adapters.deps.scanEnded(THREAD_PERSONAS.primary)).toBe(false)
    for (const mode of ['open', 'strict'] as const) {
      const status = { state: 'complete' as const, pages: 1, positives: 1 }
      adapters.replace({
        status: key => { calls.push(['status', mode, key]); return status },
        ended: key => { calls.push(['ended', mode, key]); return mode === 'strict' },
      }, mode)
      expect(adapters.deps.mode()).toBe(mode)
      expect(adapters.deps.scanStatus(THREAD_PERSONAS.primary)).toBe(status)
      expect(adapters.deps.scanEnded(THREAD_PERSONAS.secondary)).toBe(mode === 'strict')
    }
    expect(calls).toEqual(['open', 'strict'].flatMap(mode => [
      ['status', mode, THREAD_PERSONAS.primary], ['ended', mode, THREAD_PERSONAS.secondary],
    ]))
  })

  test('the authority watch coalesces into a deferred full check of current configured keys and suppresses shutdown work', () => {
    const at = onlyCallOf(watch), statements = mainStatements()
    expect(at).toBeGreaterThan(onlyCallOf(factory))
    expect(at).toBeLessThan(onlyCallOf('runStartBringUp'))
    const index = statements.findIndex(code => code.startsWith('unsubscribeSharedStateReporting ='))
    expect(index).toBeGreaterThan(0)
    const registration = statements.slice(index - 1, index + 1).join('\n')
    const pending: Array<() => void> = [], checks: string[][] = []
    let listener: (() => void) | undefined
    const unsubscribe = () => {}
    const wiring = expression<() => { configure(keys: string[]): void; shutdown(): void; unsubscribe(): void }>(`() => {
      let shuttingDown = false, personaConfig, unsubscribeSharedStateReporting;
      ${registration}
      return {
        configure(keys) { personaConfig = { personas: keys.map(key => ({ key, agentStatus: 'supported' })) }; },
        shutdown() { shuttingDown = true; },
        unsubscribe: unsubscribeSharedStateReporting,
      };
    }`, {
      reload: { sharedChannels: () => ({ watch: (callback: () => void) => { expect(listener).toBeUndefined(); listener = callback; return unsubscribe } }) },
      sharedStateReporting: { checkAll: (keys: string[]) => checks.push(keys) },
      queueMicrotask: (callback: () => void) => pending.push(callback),
    })()
    expect(wiring.unsubscribe).toBe(unsubscribe)
    expect(listener).toBeDefined()
    expect(pending).toHaveLength(0)
    wiring.configure([THREAD_PERSONAS.primary])
    listener!(); listener!(); listener!()
    expect(checks).toEqual([])
    expect(pending).toHaveLength(1)
    wiring.configure([THREAD_PERSONAS.secondary, THREAD_PERSONAS.primary])
    pending.shift()!()
    expect(checks).toEqual([[THREAD_PERSONAS.secondary, THREAD_PERSONAS.primary]])
    listener!()
    expect(pending).toHaveLength(1)
    pending.shift()!()
    expect(checks).toHaveLength(2)
    listener!()
    expect(pending).toHaveLength(1)
    wiring.shutdown()
    pending.shift()!()
    listener!()
    expect(pending).toHaveLength(0)
    expect(checks).toHaveLength(2)
  })

  test('scanner status and reload callbacks reach the same late-bound reporter', () => {
    const status = onlyCallProps('createMembershipScanner').get('onStatus')
    const failed = onlyCallProps('createReloadController').get('onApplyFailed')
    expect(status).toBe('key => sharedStateReporting?.check(key)')
    expect(failed).toBe('failure => sharedStateReporting?.reloadApplyFailed(failure)')
    const applied = onlyCallProps('createReloadController').get('onApplied')!
    expect(indicesOf(/sharedStateReporting\?\.reloadApplied\(\)/g, applied)).toHaveLength(1)
    const calls: unknown[][] = []
    const callbacks = expression<() => {
      status(key: string): void; failed(value: object): void; install(): void
    }>(`() => {
      let sharedStateReporting;
      return { status: (${status}), failed: (${failed}), install() { sharedStateReporting = reporter; } };
    }`, { reporter: { check: (key: string) => calls.push(['check', key]), reloadApplyFailed: (value: unknown) => calls.push(['failed', value]) } })()
    const failure = { record: 'authority', fingerprint: 'fixture' }
    callbacks.status(THREAD_PERSONAS.primary); callbacks.failed(failure)
    expect(calls).toEqual([])
    callbacks.install()
    callbacks.status(THREAD_PERSONAS.primary); callbacks.failed(failure)
    expect(calls).toEqual([['check', THREAD_PERSONAS.primary], ['failed', failure]])
  })

  test.each([false, true])('startup checks all configured keys after bring-up and activates repair only when reported: %s', activated => {
    const checkAt = onlyCallOf('sharedStateReporting\\.checkAll')
    const repairAt = onlyCallOf('sharedStateReporting\\.repairActivated')
    expect(checkAt).toBeGreaterThan(onlyCallOf('runStartBringUp'))
    expect(repairAt).toBeGreaterThan(onlyCallOf('runStartBringUp'))
    expect(checkAt).toBeLessThan(onlyCallOf('initHealthCheck'))
    expect(atMainTopLevel(SERVER_CODE, checkAt)).toBe(true)
    const statements = mainStatements()
    const index = statements.findIndex(code => code.startsWith('const sharedStateKeys ='))
    expect(index).toBeGreaterThan(0)
    const calls: unknown[][] = [], keys = [THREAD_PERSONAS.primary, THREAD_PERSONAS.secondary]
    expression<() => void>(`() => { ${statements.slice(index, index + 3).join('\n')} }`, {
      personaConfig: { personas: keys.map(key => ({ key, agentStatus: 'supported' })) },
      reload: { repairActivated: () => activated },
      sharedStateReporting: {
        repairActivated: (received: string[]) => calls.push(['repair', received]),
        checkAll: (received: string[]) => calls.push(['check', received]),
      },
    })()
    expect(calls).toEqual([...(activated ? [['repair', keys]] : []), ['check', keys]])
  })

  test('delivery reporting is forgotten at routing and both stop adapters; shared shutdown ordering stays intact', () => {
    const routing = onlyCallProps('createPersonaLifecycle').get('routing')!
    const deliveryForget = callsOf('deliveryReporting\\?\\.forget')
    const sharedForget = callsOf('sharedStateReporting\\?\\.forget')
    expect(deliveryForget).toHaveLength(3)
    expect(sharedForget).toHaveLength(1)
    for (const factory of ['createReloadController', 'createPersonaLifecycle']) {
      const stopDelivery = onlyCallProps(factory).get('stopDelivery')!
      const report = stopDelivery.indexOf('deliveryReporting?.forget(key)')
      expect(report).toBeGreaterThan(stopDelivery.indexOf('deliveryEngines?.forget(key)'))
      expect(report).toBeGreaterThan(stopDelivery.indexOf('reactHandoff?.forget(key)'))
      expect(report).toBeLessThan(stopDelivery.indexOf('deliveryLifecycle?.forget(key)'))
      expect(report).toBeLessThan(stopDelivery.indexOf('await Promise.all'))
    }
    expect(routing).toContain('k => deliveryReporting?.forget(k), k => sharedStateReporting?.forget(k)')
    const [start, end] = shutdownBody(SERVER_CODE)
    const stop = onlyCallOf('sharedStateReporting\\?\\.stop')
    const unsubscribe = onlyCallOf('unsubscribeSharedStateReporting\\?\\.')
    const close = onlyCallOf('personaEpisodes\\?\\.close')
    for (const at of [stop, unsubscribe]) {
      expect(at).toBeGreaterThan(start)
      expect(at).toBeLessThan(end)
      expect(at).toBeLessThan(close)
    }
    expect(SERVER_CODE.slice(start, stop)).toContain('shuttingDown = true')
    expect(SERVER_CODE.slice(unsubscribe, end)).toContain('unsubscribeSharedStateReporting = undefined')
  })
})

describe('membership uses the recovered authority and real lifecycle/HTTP boundaries', () => {
  test('one membership/scanner/readiness composition is wired before start, with dry run and shutdown cancellation', () => {
    for (const name of ['createChannelMembership', 'createMembershipScanner', 'createMembershipReadiness']) {
      const at = onlyCallOf(name)
      expect(insideMain(at)).toBe(true)
      expect(at).toBeLessThan(onlyCallOf('runStartBringUp'))
      expect(onlyCallProps(name).get('authority')).toBe('reload.sharedChannels()!')
      expect(onlyCallProps(name).get('dryRun')).toBe('isDryRun()')
    }
    expect(onlyCallProps('createMembershipScanner').get('connections')).toBe('manager')
    expect(onlyCallProps('createChannelMembership').get('requestReconciliation')).toBe('key => membershipScanner?.request(key)')
    expect(onlyCallProps('createPersonaEventRouter').get('membership')).toBe('channelMembership')
    expect(onlyCallProps('createPersonaConnectionManager').get('incarnationFor')).toBe('key => channelDeliveryStore?.authority.incarnation(key)')
    expect(onlyCallProps('createPersonaConnectionManager').get('canRevalidateMembership')).toBe('key => !shuttingDown && channelDeliveryStore?.isRetiring(key) === false && bringUps?.canRevalidateMembership(key) === true')
    for (const owner of ['membershipScanner', 'channelMembership', 'membershipReadiness']) expect(SERVER_CODE).toContain(`${owner}?.close()`)
    expect(SERVER_CODE).toContain('membershipScanner?.stop(key)')
  })
  test('the production HTTP route passes the actual peer address to the operator handler', () => {
    const args = onlyCallArgs('handleMembershipReadiness')
    expect(args).toHaveLength(3)
    expect(args[0]).toBe('req')
    expect(args[1]).toContain('requestIP(req)')
    expect(args[1]).not.toContain('headers')
    expect(args[2]).toContain('readiness: membershipReadiness')
    expect(SERVER_CODE).toContain('MEMBERSHIP_READINESS_ROUTE')
  })
})


test('only sharedAppliedConfig grants the validated replacement destination-reset exception to the config reader', () => {
  const callbacks = srcFiles().flatMap(([file, text]) => {
    const code = stripComments(text)
    return [...code.matchAll(/\bresetDestination\s*:\s*persona\s*=>/g)].map(match => ({ file, at: match.index!, code }))
  })
  expect(callbacks).toHaveLength(1)
  const callback = callbacks[0]!
  expect(callback.file).toEndWith('/shared-channels.ts')
  const start = callback.code.indexOf('export function sharedAppliedConfig(')
  const body = callback.code.slice(start, callback.code.indexOf('export function', start + 1))
  expect(body).toContain('resetDestination: persona => resetDestination(state, persona, deps.realpath)')
  expect(callback.at).toBeGreaterThan(start)
})


test('start resolves eligibility before durable recovery and gates input-hold load and clears', () => {
  const resolve = onlyCallOf('reload\\.resolveStart'), eligible = onlyCallOf('setPersonaEligibilityQuery')
  expect(resolve).toBeLessThan(eligible)
  for (const call of ['threadMemory\\.readAtStart', 'threadMemorySeal\\.loadAtStart', 'deliveryQueue\\.start']) expect(eligible).toBeLessThan(onlyCallOf(call))
  expect(onlyCallProps('createDeliveryQueue').get('canMaintain')).toBe('threadMemoryWorkAllowed')
  const tree = ts.createSourceFile('server.ts', SERVER_CODE, ts.ScriptTarget.Latest, true)
  const holders: ts.VariableDeclaration[] = []
  const visit = (node: ts.Node): void => { if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'loadInputHold') holders.push(node); ts.forEachChild(node, visit) }
  visit(tree)
  expect(holders).toHaveLength(1)
  const body = ((holders[0]!.initializer as ts.ArrowFunction).body as ts.Block).statements
  expect(body[0]!.getText(tree)).toBe('if (!getAppliedPersona(key) || loadedInputKeys.has(key)) return')
  const remaining = body.slice(1).map(n => n.getText(tree)).join('\n')
  expect(remaining).toContain('inputHolds.load(key)')
  expect(remaining).toContain('inputHolds.clear(key, loaded.record.revision)')
  expect(remaining).toContain('clearDeliveredInputHold(deliveryQueue!, inputHolds, key)')
})


describe('three boot Templates precede Bot bring-up without apply snapshots', () => {
  test('main awaits the sole three-variant installer before any Bot connection or bring-up', () => {
    const at = onlyCallOf('installSlackChannelBotTemplate')
    expect(SERVER_CODE.slice(at - 6, at)).toBe('await ')
    expect(at).toBeLessThan(onlyCallOf('createPersonaConnectionManager'))
    expect(at).toBeLessThan(startResolution(SERVER_CODE).bringUpAt)
    expect(onlyCallArgs('installSlackChannelBotTemplate')).toEqual([])
  })

  test('Decision 5: apply lifecycle carries no refresh callback, snapshots or client', () => {
    const lifecycle = onlyCallProps('createPersonaLifecycle')
    expect(lifecycle.has('templateRefresh')).toBe(false)
    for (const field of ['installedTemplates', 'refreshTemplates', 'getClient']) expect(lifecycle.has(field)).toBe(false)
    expect(SERVER_CODE.match(/installSlackChannelBotTemplate\(/g)).toHaveLength(1)
  })
})
