import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { MCP_SERVER_NAME } from '../src/config.ts'
import type { Client, GetResult } from 'agent-director'
import { createDeliveryAdScope } from '../src/delivery-ad-scope.ts'
import { buildCoveredDeliveryBlockedNotice, COVERED_WAIT_TURN_RACED_LOG, type CoveredLegacyHoldKind } from '../src/covered-delivery.ts'
import { ABANDON_MESSAGE_COMMAND } from '../src/abandon-message.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import { refreshDeliveryTranscript, applyDeliveryOwnRowRead, forgetLaunchCalls, handleDeliveryKeyError, recoverDeliveryGone, setDeliveryLifecycle, setDeliveryPersonaLookup } from '../src/session-manager.ts'
/** production executor over a durable queue and real adapters.
 * Receipt permutations and gate lifecycle live in their
 * own suite. Every timestamp and retry is driven by the injected fake clock. */
import { afterEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs'
import { readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDeliveryCallBudget, createDeliveryEngines, createDeliveryLifecycle, DELIVERY_MAX_AD_CALLS_PER_S, DELIVERY_ROW_POLL_MS, DeliveryBudgetWait, deliveryTextWasRefused, ENTER_DELAY_MS, NOT_NOW_RETRY_MS, RECEIPT_WAIT_MS, RETYPE_BACKOFF_MS, type DeliveryEngineDeps } from '../src/delivery-engine.ts'
import { inspect } from 'node:util'
import { LIVE_ROW_LAUNCH_REASON_KEEPS_CONVERSATION, LIVE_ROW_LAUNCH_RESUME, LIVE_ROW_OUTCOME_LAUNCHED } from '../src/live-row-sequence.ts'
import { KILL_RETRY_TRIES } from '../src/kill-retry.ts'
import { UNAVAILABLE_RETRY_MODE_PENDING_ONLY, UNAVAILABLE_RETRY_RUN_NOW_ARMED, UNAVAILABLE_RETRY_RUN_NOW_CLOSED, UNAVAILABLE_RETRY_RUN_NOW_RAN, UNAVAILABLE_RETRY_RUN_NOW_RUNNING, UNAVAILABLE_RETRY_STOP_ROW_LIVE, type UnavailableRetryController, type UnavailableRetryRunNowResult } from '../src/unavailable-retry.ts'
import { cannedFindMissing, cannedStatusResult, cannedPermissionRequest, errCallTimeout, errConfigMalformed, errDialogMaybeOpen, errInstanceIdCollision, errInternal, errInvalidFlags, errPaneChanged, errRelayFallenBack, errSendKeysWhileRelayed, errSpawnNotFound, errSpawnNotInteractive, errSubmissionUnconfirmed, errSystemInstallDisappeared, errTmuxNotAvailable, errTmuxSendKeys, errTmuxSessionConflict, errTmuxUnresponsive, errUnusableName, adShapedRow, cannedBusyResult, cannedDeliveryLookup, cannedGetResult, errCantSend, makeStubCallLog, makeStubClient, type StubClientOptions } from './test-helpers/agent-director-stub.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { makeCoveredAdSim } from './test-helpers/covered-ad-sim.ts'
import { partialReceiptText, partialReceiptSuffix } from './test-helpers/partial-receipt.ts'
import { noticedRecord, sentRecord, refusedRecord, deliveredRecord, fixedRecord, heldSlackInput, HOLD_FIELDS, memoryHold, injectedInput, makeQueue, postHold, reactionInput, readQueue, seedQueue, slackInput, unknownRootPostHold } from './test-helpers/delivery-queue.ts'
import type { AcceptedRecord, HoldField, HoldOutcome, QueueRecord, ReactionAcceptedInput } from '../src/delivery-queue.ts'
import { createDeliveryPolicyState, createDeliveryReading, decideEngine, decideGate, NO_DELIVERY_PAIR, selectDeliveryTarget, type DeliveryPair, type DeliveryPolicyKnowledge } from '../src/delivery-policy.ts'
import { DELIVERY_STUCK_AFTER_MS } from '../src/delivery-constants.ts'
import * as deliveryConstants from '../src/delivery-constants.ts'
import { TYPED_SHUTDOWN_LOG_PREFIX } from '../src/delivery-shutdown.ts'
import { beginOwnRowRead, closeOwnRowReads, openOwnRowReads, quiesceOwnRowReads } from '../src/own-row-settle.ts'
import { THREAD_CHANNELS, THREAD_ROOTS } from './test-helpers/thread-memory.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, LEAK_SENTINEL } from './test-helpers/credentials.ts'
import { abandonMessageTermsIn } from './test-helpers/abandon-message-terms.ts'
import { clearLatchTermsIn } from './test-helpers/clear-latch-terms.ts'
import { errResumeFromMismatch } from './test-helpers/agent-director-stub.ts'
import { describeReportedAdFailure } from '../src/ad-error-class.ts'
import { handoffAcceptedLine, handoffFailedLine } from '../src/handoff-outcome.ts'
import { bindHandoff, expectHandoffLines, makeRecoveryHarness, personaOf, personaRow, retryNow } from './test-helpers/recovery-harness.ts'
import { balancedAfter, onlyCallArguments, stripComments } from './test-helpers/source-audit.ts'
import { appendTranscript, codexPromptEntry, endedTurn, promptEntry, queueOperationEntry, replyEntry, writeTranscript } from './test-helpers/working-row-panes.ts'
import { _buildReconnectSessionAdapter } from '../src/server.ts'
import { getSessionByPersona, registerSession, unregisterSession } from '../src/registry.ts'
import { getFailureCount, recordFailure } from '../src/backoff.ts'
import { makeSessionServer, makeTransport } from './test-helpers/persona-routing-harness.ts'

const legacyDiagnosticAudits: Array<() => void> = []
afterEach(() => { for (const audit of legacyDiagnosticAudits.splice(0)) audit() })
import { _resetRunningAgents, observeRunningAgentRow, recordRunningAgentLaunch, runningAgentOf, watchRunningAgentRows } from '../src/running-agent.ts'
import { clearMcpDeliveryState, forgetMcpDeliveryState, hasDeliveryReceiptSinceMcpConnected, noteMcpConnected } from '../src/mcp-delivery-state.ts'
import { withOutageDetection } from '../src/outage-state.ts'
import { refusePersona, requireSupportedPersona } from './test-helpers/persona-config.ts'
import { createDeliveryReceiptReader } from '../src/delivery-receipt.ts'
import { CLAUDE_PROFILE } from '../src/agent-profiles.ts'

const harnesses: EngineHarness[] = []
afterEach(async () => {
  for (const h of harnesses.splice(0).reverse()) await h.cleanup()
  // Production-row compositions install this dependency; clear it only after
  // their engines and queue work have settled, before another suite reads rows.
  setDeliveryLifecycle(undefined)
  clearMcpDeliveryState()
})
async function harness(options: Parameters<typeof makeEngineHarness>[0] = {}) { clearMcpDeliveryState(); const h = await makeEngineHarness(options); harnesses.push(h); return h }
async function start(h: EngineHarness, key = 'alpha') { await h.tick(key) }
async function delivered(h: EngineHarness, key = 'alpha') { await h.until(() => h.queue.openCount(key) === 0) }

describe('profile-aware disconnected delivery', () => {
  test.each((['claude', 'codex'] as const).flatMap(agent => [false, true].map(restarted => [agent, restarted] as const)))(
    'actual %s overrides an unlaunched switch, with restart=%s', async (agent, restarted) => {
    const h = await harness({ row: { agent }, configuredAgent: agent === 'claude' ? 'codex' : 'claude' })
    h.p().connected = false
    h.p().autoReceipt = false
    await h.accept('first disconnected input')
    if (restarted) { await h.restartServer(); expect(runningAgentOf('alpha')).toBeUndefined() }
    await h.tick()
    expect(runningAgentOf('alpha')).toBe(agent)
    expect(h.engine.status('alpha')?.connected).toBe(false)
    expect(h.engine.snapshot('alpha')?.r.mcp).toBe(agent === 'codex')
    if (agent === 'claude') {
      await h.advance(ENTER_DELAY_MS)
      expect(h.keyCalls()).toEqual([])
      h.lifecycle.defer('alpha')
      await h.advance(NOT_NOW_RETRY_MS[0] + DELIVERY_ROW_POLL_MS)
      expect(h.calls.filter(c => c.verb === 'reconnect').length).toBeGreaterThan(0)
      h.p().connected = true
    }
    await h.until(() => h.keyCalls().some(c => c.params.key === 'Enter'))
    expect(h.keyCalls().map(c => c.params)).toEqual([
      { instance_id: 'cscb_alpha', text: 'first disconnected input', no_enter: true },
      { instance_id: 'cscb_alpha', key: 'Enter' },
    ])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(false)
    appendTranscript(h.p().path, [(agent === 'codex' ? codexPromptEntry : promptEntry)('first disconnected input')])
    await delivered(h)
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(true)
    if (agent === 'codex') {
      expect(h.p().connected).toBe(false)
      expect(h.calls.filter(c => c.verb === 'reconnect')).toEqual([])
    }
    expect(h.restarts).toEqual([])
    assertNoLeak([h.calls, h.events, h.errors, h.records()])
  })

  test.each([undefined, 'future-agent', 7, 'foreign-row', 'missing-row'] as const)(
    'disconnected unreadable identity %s cannot borrow configured Codex', async agent => {
    const h = await harness({ configuredAgent: 'codex' })
    h.p().connected = false
    if (agent === 'foreign-row') h.p().row = { ...h.p().row, agent: 'codex', instance_id: 'cscb_other' }
    else if (agent === 'missing-row') h.p().getError = errSpawnNotFound()
    else h.p().row.agent = agent as GetResult['agent']
    await h.accept('retain me')
    await h.tick(); await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.keyCalls()).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(runningAgentOf('alpha')).toBeUndefined()
    expect(h.engine.snapshot('alpha')?.r.mcp).toBe(false)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(false)
    expect(h.calls.filter(c => c.verb === 'reconnect')).toEqual([])
  })

  test.each(['working', 'unknown-agent', 'disconnect'] as const)('fresh Enter revalidation applies %s after disconnected Codex text', async change => {
    const h = await harness({ row: { agent: 'codex' } })
    h.p().connected = false
    h.p().keyHook = params => {
      if (params.no_enter) {
        if (change === 'working') h.p().row.state = 'working'
        if (change === 'unknown-agent') h.p().row.agent = undefined as unknown as GetResult['agent']
      }
      return undefined
    }
    await h.accept('guarded text'); await h.tick(); await h.advance(ENTER_DELAY_MS)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(change === 'disconnect' ? ['guarded text', 'Enter'] : ['guarded text'])
    if (change !== 'disconnect') {
      expect(h.queue.openCount('alpha')).toBe(1)
      h.p().row = { ...h.p().row, agent: 'codex', state: 'waiting' }
    }
    await delivered(h)
    expect(h.textCalls()).toHaveLength(1)
    expect(h.p().connected).toBe(false)
  })

  test.each(['text', 'Enter'] as const)('disconnected Codex definite %s refusal rereads before retry and preserves the draft', async step => {
    const h = await harness({ row: { agent: 'codex' } })
    h.p().connected = false
    let refused = false
    h.p().keyHook = params => {
      if (!refused && (step === 'text' ? params.no_enter : params.key === 'Enter')) {
        refused = true
        return errSubmissionUnconfirmed({ outcome: 'not_started', keys_sent: false, submission_confirmed: false, enter_may_have_been_sent: false })
      }
      return undefined
    }
    await h.accept('definite retry'); await h.tick(); await delivered(h)
    const keys = h.keyCalls()
    expect(keys.map(c => c.params.key ?? c.params.text)).toEqual(step === 'text' ? ['definite retry', 'definite retry', 'Enter'] : ['definite retry', 'Enter', 'Enter'])
    const refusedCall = keys[step === 'text' ? 0 : 1]!, retriedCall = keys[step === 'text' ? 1 : 2]!
    const between = h.calls.slice(h.calls.indexOf(refusedCall) + 1, h.calls.indexOf(retriedCall))
    expect(between.some(c => c.verb === 'get')).toBe(true)
    // A no-input Enter refusal keeps the text's intent; only refused text
    // appends a refused record, otherwise replay would discard the draft.
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(step === 'text' ? 1 : 0)
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
    assertNoLeak([h.calls, h.events, h.errors, h.records()])
  })

  test.each((['text', 'Enter'] as const).flatMap(step => ['uncertain', 'undecodable'].map(outcome => [step, outcome] as const)))(
    'disconnected Codex %s/%s retains receipt-only custody through failed reads and reopen', async (step, outcome) => {
    const h = await harness({ row: { agent: 'codex' } })
    h.p().connected = false; h.p().autoReceipt = false
    h.p().keyHook = params => (step === 'text' ? params.no_enter : params.key === 'Enter')
      ? errSubmissionUnconfirmed(outcome === 'undecodable' ? { outcome: 'future' } : { outcome: 'submission_unconfirmed', keys_sent: true, submission_confirmed: false, enter_may_have_been_sent: true }) : undefined
    await h.accept('uncertain input'); await h.tick(); await h.advance(ENTER_DELAY_MS)
    const keys = h.keyCalls().map(c => c.params)
    expect(keys).toHaveLength(step === 'text' ? 1 : 2)
    expect(h.records().some(r => r.kind === 'submission-blocked' && r.reason === 'ad-input-unconfirmed')).toBe(true)
    h.p().getError = errCallTimeout('get')
    await h.advance(RECEIPT_WAIT_MS * 2)
    await h.restartServer()
    h.p().getError = undefined
    await h.advance(RECEIPT_WAIT_MS * 2)
    expect(h.keyCalls().map(c => c.params)).toEqual(keys)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(false)
    appendTranscript(h.p().path, [codexPromptEntry('uncertain input')])
    await delivered(h)
    expect(h.keyCalls().map(c => c.params)).toEqual(keys)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(true)
    assertNoLeak([h.calls, h.events, h.errors, h.records()])
  })

  test.each(['connect', 'forget', 'stop', 'none'] as const)('native durable receipt completion respects %s during append', async boundary => {
    const h = await harness({ row: { agent: 'codex' } })
    h.p().connected = false; h.p().autoReceipt = false
    await h.accept('multipart', 'alpha', ['first part', 'second part'])
    await h.tick(); await h.advance(ENTER_DELAY_MS)
    appendTranscript(h.p().path, [codexPromptEntry('first part')])
    const writing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const append = h.queue.append.bind(h.queue)
    h.queue.append = async (key, record) => {
      if (record.kind === 'delivered') { writing.resolve(); await release.promise }
      await append(key, record)
    }
    const ticking = h.engine.tick('alpha')
    await writing.promise
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(false)
    expect(h.events.filter(e => e.type === 'delivered')).toEqual([])
    let stopped: Promise<void> | undefined
    if (boundary === 'connect') noteMcpConnected('alpha')
    if (boundary === 'forget') forgetMcpDeliveryState('alpha')
    if (boundary === 'stop') stopped = h.engine.stop()
    release.resolve(); await ticking; await stopped
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.part)).toEqual([1])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(boundary === 'none')
    clearMcpDeliveryState()
    await h.restartServer()
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(false)
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
  })

  test.each([false, true])('native append retry keeps the observation epoch (connect=%s)', async connected => {
    const h = await harness({ row: { agent: 'codex' } })
    h.p().connected = false
    await h.accept('one receipt'); h.failAppend('delivered')
    await h.tick()
    await h.until(() => h.errors.length === 1)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(false)
    if (connected) noteMcpConnected('alpha')
    await delivered(h)
    expect(h.textCalls()).toHaveLength(1)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(!connected)
  })

  test('disconnected Codex recovery Enter revalidates and preserves a definitely refused draft', async () => {
    const h = await harness({ row: { agent: 'codex' } })
    const p = h.p()
    p.connected = false; p.box = 'retained Codex input'
    await h.accept(p.box)
    await h.queue.append('alpha', sentRecord(1, 1, 'text', { part: 1, at: 0, session_id: p.row.session_id, transcript_path: p.path, transcript_size: 0 }))
    let refused = false
    p.keyHook = () => {
      if (refused) return undefined
      refused = true
      return errSubmissionUnconfirmed({ outcome: 'not_started', keys_sent: false, submission_confirmed: false, enter_may_have_been_sent: false })
    }
    await h.tick(); await delivered(h)
    expect(h.keyCalls().map(c => c.params)).toEqual([
      { instance_id: 'cscb_alpha', key: 'Enter' }, { instance_id: 'cscb_alpha', key: 'Enter' },
    ])
    expect(h.records().filter(r => r.kind === 'sent').map(r => 'send_kind' in r ? r.send_kind : undefined)).toEqual(['text', 'enter'])
    expect(h.events.filter(e => e.type === 'input-call-succeeded')).toEqual([{ type: 'input-call-succeeded', key: 'alpha', seq: 1, part: 1 }])
    expect(h.events.filter(e => e.type === 'input-refused')).toEqual([])
    expect(p.connected).toBe(false)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(true)
  })

  test.each(['delivered_confirmed', 'sent_unconfirmed'] as const)('production covered hook marks only durable %s while disconnected', async klass => {
    let h!: EngineHarness
    const calls = makeStubCallLog()
    const client = makeStubClient({ ...calls, getFn: () => h.p().row,
      sendKeysResult: cannedBusyResult({ class: klass, final: true, reason: klass === 'sent_unconfirmed' ? 'handed_over_not_proven' : 'delivered', wait: null }) })
    h = await harness({ row: { agent: 'codex', busy_send: 'covered' }, clientFor: async () => client })
    h.p().connected = false
    await h.accept('covered input')
    const append = h.queue.append.bind(h.queue)
    h.queue.append = async (key, record) => {
      if (record.kind === 'delivered') expect(hasDeliveryReceiptSinceMcpConnected(key)).toBe(false)
      await append(key, record)
    }
    await h.tick(); await delivered(h)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(klass === 'delivered_confirmed')
    expect(calls.sendKeysCalls).toHaveLength(1)
    expect(calls.getDeliveryCalls).toEqual([])
    expect(calls.sendKeysCalls[0]).not.toHaveProperty('no_enter')
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.events.filter(e => e.type === 'item-delivered')).toHaveLength(1)
    assertNoLeak([calls, h.events, h.errors, h.records()])
  })

  test.each(['codex', undefined] as const)('empty-queue new reconnect with profile %s is retired before client creation', async agent => {
    let clients = 0, reconnects = 0
    const h = await harness({ clientFor: async () => { clients++; return h.client() }, reconnect: async () => { reconnects++ } })
    h.p().connected = false
    if (agent) recordRunningAgentLaunch('alpha', agent)
    h.lifecycle.requestCoveredReconnect('alpha', 'request', 'session')
    h.lifecycle.beginCoveredReconnect('alpha', 'session')
    h.lifecycle.rememberReconnectInput('alpha', { session: 'draft' })
    await h.advance(NOT_NOW_RETRY_MS[0])
    expect([clients, reconnects]).toEqual([0, 0])
    expect(h.lifecycle.deferred('alpha')).toBeUndefined()
    expect(h.lifecycle.coveredReconnect('alpha')).toBeUndefined()
    expect(h.lifecycle.reconnectInput('alpha')).toEqual({ session: 'draft' })
  })

  test.each(['codex', 'unknown', 'replacement', 'teardown'] as const)('retained reconnect callback rechecks %s after awaiting its client', async change => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    let reconnects = 0
    const h = await harness({ clientFor: async () => { entered.resolve(); await release.promise; return h.client() }, reconnect: async () => { reconnects++ } })
    h.p().connected = false
    recordRunningAgentLaunch('alpha', 'claude')
    h.lifecycle.requestCoveredReconnect('alpha', 'old', 'session')
    const old = h.lifecycle.coveredReconnect('alpha')!
    h.lifecycle.beginCoveredReconnect('alpha', 'session')
    await h.clock.advance(NOT_NOW_RETRY_MS[0]); await entered.promise
    if (change === 'codex') recordRunningAgentLaunch('alpha', 'codex')
    else _resetRunningAgents()
    if (change === 'replacement') h.lifecycle.requestCoveredReconnect('alpha', 'new', 'new-session')
    if (change === 'teardown') h.lifecycle.forget('alpha')
    const current = h.lifecycle.coveredReconnect('alpha')
    release.resolve(); await h.lifecycle.retryReconnect('alpha'); await h.clock.flush()
    expect(reconnects).toBe(0)
    if (change === 'replacement') {
      expect(current).not.toBe(old)
      expect(h.lifecycle.coveredReconnect('alpha')).toBe(current)
      expect(h.lifecycle.deferred('alpha')).toBeDefined()
    } else expect(h.lifecycle.coveredReconnect('alpha')).toBeUndefined()
  })

  test.each([
    ['restored known profile after a covered resume', true, 'both'],
    ['unchanged ordinary callback', false, 'none'],
    ['ordinary callback replaced by a request', false, 'request'],
    ['ordinary callback replaced by a run', false, 'run'],
    ['ordinary callback replaced by both', false, 'both'],
  ] as const)('reconnect client await preserves captured work: %s', async (_name, resume, replacement) => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const dispatches: Array<{ key: string; at: number }> = []
    let clients = 0
    const h = await harness({ configuredAgent: 'codex',
      clientFor: async () => { clients++; entered.resolve(); await release.promise; return h.client() },
      reconnect: async key => { dispatches.push({ key, at: h.clock.now() }) },
    })
    const key = 'alpha', life = h.lifecycle, row = h.p().row
    h.p().connected = false
    if (resume) {
      // A failed existing resume may continue while identity is unknown.
      life.requestCoveredReconnect(key, 'old-route', row.session_id)
      life.beginCoveredReconnect(key, row.session_id)!.resumeAttempt = {
        instance: row.instance_id, rowStartedAt: row.started_at, unknown: false,
      }
      expect(runningAgentOf(key)).toBeUndefined()
    } else {
      observeRunningAgentRow(key, row)
      life.defer(key)
    }
    try {
      await h.clock.advance(NOT_NOW_RETRY_MS[0])
      await entered.promise
      expect(clients).toBe(1)
      expect(dispatches).toEqual([])
      const oldRun = life.coveredReconnectRun(key)
      if (oldRun) life.finishCoveredReconnectRun(key, oldRun)
      if (replacement === 'request' || replacement === 'both') life.requestCoveredReconnect(key, 'new-route', row.session_id)
      if (replacement === 'run' || replacement === 'both') life.beginCoveredReconnect(key, row.session_id)!.retryDelayMs = 60_000
      const request = life.coveredReconnect(key), run = life.coveredReconnectRun(key)
      if (replacement !== 'none') life.defer(key)
      const dueAt = h.clock.now() + (run?.retryDelayMs ?? NOT_NOW_RETRY_MS[0])
      // Ordinary complete-row evidence restores permission, but cannot grant
      // the old callback ownership of the newly selected request or run.
      observeRunningAgentRow(key, row)
      expect(runningAgentOf(key)).toBe('claude')
      release.resolve()
      await h.clock.flush()
      expect(life.coveredReconnect(key)).toBe(request)
      expect(life.coveredReconnectRun(key)).toBe(run)
      expect(life.deferred(key)).toEqual({ due: false })
      expect(dispatches).toEqual(replacement === 'none' ? [{ key, at: h.clock.now() }] : [])
      if (replacement !== 'none') {
        await h.clock.advanceTo(dueAt - 1)
        expect(dispatches).toEqual([])
        expect(clients).toBe(1)
        await h.clock.advance(1)
        expect(dispatches).toEqual([{ key, at: dueAt }])
        expect(clients).toBe(2)
        expect(life.coveredReconnect(key)).toBe(request)
        expect(life.coveredReconnectRun(key)).toBe(run)
      }
      expect(h.queue.openCount(key)).toBe(0)
      expect(h.keyCalls()).toEqual([])
      expect(h.errors).toEqual([])
    } finally {
      release.resolve()
      await h.clock.flush()
      assertNoLeak([dispatches, h.calls, h.events, h.errors])
    }
  })
})

describe('b.63q bounded Typed shutdown settling', () => {
  const body = 'shutdown draft FIRST\n  middle line <&>\nLAST distinct line'
  const terminalRecords = (h: EngineHarness) => h.records().filter(r => ['delivered', 'abandoned', 'refused'].includes(r.kind))

  test.each(['claude', 'codex'] as const)('%s without MCP uses its observed profile for shutdown Enter', async agent => {
    const h = await harness({ row: { agent }, configuredAgent: agent === 'claude' ? 'codex' : 'claude', appendComposerText: true })
    await h.accept(body); await h.accept('successor'); await h.tick()
    expect(runningAgentOf('alpha')).toBe(agent)
    expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', text: body, no_enter: true }])
    h.p().connected = false; h.p().autoReceipt = false
    const offset = h.calls.length, records = h.records()
    const settling = h.engine.settleForShutdown()
    await h.clock.advance(ENTER_DELAY_MS); await settling
    expect(h.calls.slice(offset).map(c => c.verb)).toEqual(agent === 'codex' ? ['get', 'send-keys'] : [])
    expect(h.keyCalls().map(c => c.params)).toEqual([
      { instance_id: 'cscb_alpha', text: body, no_enter: true },
      ...(agent === 'codex' ? [{ instance_id: 'cscb_alpha', key: 'Enter' }] : []),
    ])
    expect(h.p().box).toBe(agent === 'codex' ? '' : body)
    expect(h.records()).toEqual(records)
    expect(terminalRecords(h)).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(false)
    expect(h.errors).toEqual([])
    expect(h.clock.pending()).toEqual([])
  })

  test.each(['unknown', 'replaced'] as const)('%s Agent evidence during shutdown read cannot authorize disconnected Enter', async change => {
    const late = Promise.withResolvers<void>()
    let hold = false, entered = false
    const h = await harness({ row: { agent: 'codex' }, configuredAgent: 'codex', appendComposerText: true,
      call: async (_key, verb, client, run) => {
        const result = await run(client)
        if (hold && verb === 'get') {
          entered = true; await late.promise
          if (change === 'unknown') (result as GetResult).agent = undefined as unknown as GetResult['agent']
        }
        return result
      },
    })
    try {
      h.p().connected = false
      await h.accept(body); await h.tick()
      expect(h.keyCalls().map(c => c.params.text)).toEqual([body])
      const offset = h.calls.length, records = h.records()
      hold = true
      const settling = h.engine.settleForShutdown()
      await h.clock.advance(ENTER_DELAY_MS)
      expect(entered).toBe(true)
      if (change === 'replaced') recordRunningAgentLaunch('alpha', 'claude')
      late.resolve(); await h.clock.flush(); await settling
      expect(h.calls.slice(offset).map(c => c.verb)).toEqual(['get'])
      expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', text: body, no_enter: true }])
      // Shutdown reads do not publish ordinary Running Agent observations.
      // Even with that old Codex cache, the unknown fresh row grants no Enter.
      expect(runningAgentOf('alpha')).toBe(change === 'unknown' ? 'codex' : 'claude')
      expect(h.p().box).toBe(body)
      expect(h.records()).toEqual(records)
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(hasDeliveryReceiptSinceMcpConnected('alpha')).toBe(false)
      expect(h.errors).toEqual([])
      expect(h.clock.pending()).toEqual([])
    } finally { late.resolve(); await h.clock.flush() }
  })

  test.each(['text-to-Enter gap', 'Enter deferred to receipt'] as const)('%s: fresh waiting settles exactly one Enter without advancing FIFO', async phase => {
    const h = await harness({ appendComposerText: true }), p = h.p()
    await h.accept(body); await h.accept('successor must stay queued'); await h.tick()
    expect(h.textCalls().map(c => c.params.text)).toEqual([body])
    p.row.state = 'working'; p.autoReceipt = false
    if (phase === 'Enter deferred to receipt') {
      await h.clock.advance(ENTER_DELAY_MS)
      expect(h.engine.snapshot('alpha')?.e.phase).toBe('receipt')
    } else expect(h.engine.snapshot('alpha')?.e.phase).toBe('enter')
    const offset = h.calls.length, started = h.clock.now()
    // Production's ordinary service admission reads shutdown as down.
    p.up = false
    const settling = h.engine.settleForShutdown()
    await h.clock.flush()
    expect(h.keyCalls()).toHaveLength(1)
    p.row.state = 'waiting'
    await h.clock.advance(DELIVERY_ROW_POLL_MS)
    await settling
    expect(h.clock.now() - started).toBeLessThanOrEqual(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS)
    expect(h.calls.slice(offset).map(c => c.verb)).toContain('get')
    expect(h.keyCalls().map(c => c.params)).toEqual([
      { instance_id: 'cscb_alpha', text: body, no_enter: true },
      { instance_id: 'cscb_alpha', key: 'Enter' },
    ])
    expect(terminalRecords(h)).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.events.filter(e => e.type === 'delivered' || e.type === 'item-delivered')).toEqual([])
    const calls = [...h.calls]
    await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS)
    expect(h.calls).toEqual(calls)
    expect(h.clock.pending()).toEqual([])
    expect(h.errors).toEqual([])
  })

  test.each(['same surviving launch', 'later launch'] as const)('%s: deadline retains fixed FIFO work and restart delivers its exact body once', async launch => {
    const h = await harness({ appendComposerText: true }), p = h.p(), submitted: string[] = []
    await h.accept(body); await h.accept('successor'); await h.tick()
    p.row.state = 'working'
    await h.clock.advance(ENTER_DELAY_MS)
    expect(h.engine.snapshot('alpha')?.e.phase).toBe('receipt')
    let settled = false
    const started = h.clock.now()
    const settling = h.engine.settleForShutdown().then(() => { settled = true })
    await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS - 1)
    expect(settled).toBe(false)
    await h.clock.advance(1)
    expect(settled).toBe(true)
    await settling
    expect(h.clock.now() - started).toBe(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS)
    expect(h.keyCalls().map(c => c.params.text ?? c.params.key)).toEqual([body])
    expect(p.box).toBe(body)
    expect(terminalRecords(h)).toEqual([])
    expect(h.queue.items('alpha').filter(i => !i.delivered).map(i => i.accepted.seq)).toEqual([1, 2])
    expect(h.queue.item('alpha', 1)!.fixed!.parts).toEqual([body])
    await h.queue.compact('alpha')
    // stop() + reopen is deliberately separate from settleForShutdown():
    // a restart must not grant a second settling opportunity to the old life.
    if (launch === 'later launch') { p.box = ''; p.row.session_id = 'replacement-session' }
    p.keyHook = params => { if (params.key === 'Enter' && p.box) submitted.push(p.box); return undefined }
    p.row.state = 'waiting'
    const offset = h.calls.length
    await h.restartServer()
    if (launch === 'later launch') h.lifecycle.observeRow('alpha', { state: 'pending', session_id: p.row.session_id })
    await delivered(h)
    expect(submitted).toEqual([body, 'successor'])
    expect(h.textCalls().map(c => c.params.text)).toEqual(launch === 'same surviving launch' ? [body, 'successor'] : [body, body, 'successor'])
    const recovery = h.calls.slice(offset), firstKey = recovery.findIndex(c => c.verb === 'send-keys')
    expect(firstKey).toBeGreaterThan(0)
    expect(recovery.slice(0, firstKey).some(c => c.verb === 'get')).toBe(true)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2])
    expect(h.records().filter(r => r.kind === 'abandoned')).toEqual([])
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
    expect(h.errors).toEqual([])
  })

  test('empty, accepted-only and Enter-dispatched peers add zero shutdown calls', async () => {
    const h = await harness({ keys: ['alpha', 'empty', 'accepted', 'entered'] })
    await h.queue.accept('accepted', injectedInput({ text: 'not fixed' }))
    await h.tick('accepted'); await h.tick('empty')
    await h.accept('Enter already sent', 'entered')
    h.p('entered').autoReceipt = false
    await h.tick('entered'); await h.clock.advance(ENTER_DELAY_MS)
    expect(h.keyCalls('entered').map(c => c.params.key ?? 'text')).toEqual(['text', 'Enter'])
    await h.accept(body); await h.tick()
    const before = [...h.calls]
    const settling = h.engine.settleForShutdown()
    await h.clock.advance(ENTER_DELAY_MS)
    await settling
    for (const key of ['empty', 'accepted', 'entered']) expect(h.calls.filter(c => c.key === key)).toEqual(before.filter(c => c.key === key))
    expect(h.keyCalls().map(c => c.params.key ?? 'text')).toEqual(['text', 'Enter'])
    expect(h.errors).toEqual([])
  })

  test.each([['get', false], ['Enter', false], ['get', true], ['Enter', true]] as const)('late %s completion after the deadline (ordinary stop=%s) cannot rearm work', async (operation, stopFirst) => {
    const late = Promise.withResolvers<void>()
    const notices: string[] = []
    let hold = false, entered = false
    const h = await harness({ onInfo: (_key, line) => { notices.push(line) }, onSubmissionUnconfirmed: () => { notices.push('uncertain') }, call: async (_key, verb, client, run) => {
      // Dispatch to the real shared stub, then retain just its response.
      const result = await run(client)
      if (hold && verb === (operation === 'get' ? 'get' : 'send-keys')) { entered = true; await late.promise }
      return result
    } })
    await h.accept(body); await h.tick()
    h.p().autoReceipt = false
    hold = true
    let settled = false
    const started = h.clock.now()
    const settling = h.engine.settleForShutdown().then(() => { settled = true })
    try {
      await h.clock.advance(ENTER_DELAY_MS)
      expect(entered).toBe(true)
      await h.clock.advanceTo(started + deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS)
      expect(settled).toBe(true)
      await settling
      expect(h.clock.pending()).toEqual([])
      if (stopFirst) {
        let stopped = false
        const stopping = h.engine.stop().then(() => { stopped = true })
        await h.clock.flush()
        expect(stopped).toBe(true) // the remote response is still unresolved
        await stopping
      }
      const calls = [...h.calls], events = [...h.events], records = h.records(), priorNotices = [...notices], errors = [...h.errors]
      late.resolve(); await h.clock.flush()
      await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS * 2)
      expect(h.calls).toEqual(calls)
      expect(h.events).toEqual(events)
      expect(h.records()).toEqual(records)
      expect(notices).toEqual(priorNotices)
      expect(h.errors).toEqual(errors)
      expect(h.clock.pending()).toEqual([])
      expect(terminalRecords(h)).toEqual([])
    } finally { late.resolve(); await h.clock.flush() }
  })

  test('three candidates share one deadline while a ready sibling settles independently', async () => {
    const keys = ['alpha', 'beta', 'ready'], h = await harness({ keys })
    for (const key of keys) { await h.accept(`draft ${key}`, key); await h.tick(key); h.p(key).autoReceipt = false }
    h.p('alpha').row.state = h.p('beta').row.state = 'working'
    let settled = false
    const started = h.clock.now(), settling = h.engine.settleForShutdown().then(() => { settled = true })
    await h.clock.advance(ENTER_DELAY_MS)
    expect(h.keyCalls('ready').map(c => c.params.key ?? c.params.text)).toEqual(['draft ready', 'Enter'])
    expect(settled).toBe(false)
    await h.clock.advanceTo(started + deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS - 1)
    expect(settled).toBe(false)
    await h.clock.advance(1)
    expect(settled).toBe(true)
    await settling
    for (const key of keys) {
      expect(h.keyCalls(key).map(c => c.params.key ?? c.params.text)).toEqual(key === 'ready' ? [`draft ${key}`, 'Enter'] : [`draft ${key}`])
      expect(h.queue.openCount(key)).toBe(1)
      expect(h.records(key).filter(r => ['delivered', 'refused', 'abandoned'].includes(r.kind))).toEqual([])
    }
    expect(h.clock.now() - started).toBe(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS)
    expect(h.clock.pending()).toEqual([])
  })

  test.each(['latch', 'hold', 'MCP', 'marker', 'relay', 'session', 'lease', 'coverage'] as const)('%s changing during a fresh shutdown read prevents Enter', async guard => {
    const late = Promise.withResolvers<void>()
    let hold = false, entered = false, replacementLease: (() => void) | undefined
    const h = await harness({ call: async (_key, verb, client, run) => {
      const result = await run(client)
      if (hold && verb === 'get') {
        entered = true
        await late.promise
        const row = result as GetResult
        if (guard === 'marker') row.labels = { ...row.labels, tag_prompt: '0' }
        if (guard === 'relay') row.relay_mode = 'off'
        if (guard === 'session') row.session_id = 'replacement-session'
        if (guard === 'coverage') row.busy_send = 'covered'
      }
      return result
    } })
    try {
      await h.accept(body); await h.tick(); hold = true
      const offset = h.calls.length, settling = h.engine.settleForShutdown()
      await h.clock.advance(ENTER_DELAY_MS)
      expect(entered).toBe(true)
      if (guard === 'latch') h.p().latched = true
      if (guard === 'hold') h.p().held = true
      if (guard === 'MCP') h.p().connected = false
      if (guard === 'lease') {
        h.lifecycle.forget('alpha'); h.lifecycle.activate('alpha')
        replacementLease = h.lifecycle.acquire('alpha', 'reconnect')
        expect(replacementLease).toBeDefined()
      }
      late.resolve(); await h.clock.flush()
      await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS)
      await settling
      expect(h.calls.slice(offset).map(c => c.verb)).toEqual(['get'])
      expect(h.keyCalls().map(c => c.params.text ?? c.params.key)).toEqual([body])
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(terminalRecords(h)).toEqual([])
      if (guard === 'lease') expect(h.lifecycle.ownsLease('alpha', replacementLease)).toBe(true)
      expect(h.clock.pending()).toEqual([])
      expect(h.errors).toEqual([])
    } finally { replacementLease?.(); late.resolve(); await h.clock.flush() }
  })

  test('explicit Enter uncertainty retains custody without another shutdown read or notice', async () => {
    const notices: string[] = [], h = await harness({ onSubmissionUnconfirmed: () => { notices.push('uncertain') } })
    await h.accept(body); await h.tick()
    const offset = h.calls.length
    h.p().keyHook = params => params.key === 'Enter' ? errSubmissionUnconfirmed({ outcome: 'not_started', keys_sent: true,
      submission_confirmed: false, enter_may_have_been_sent: true }) : undefined
    const settling = h.engine.settleForShutdown()
    await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS); await settling
    expect(h.calls.slice(offset).map(c => c.verb)).toEqual(['get', 'send-keys'])
    expect(h.records().filter(r => r.kind === 'submission-blocked')).toMatchObject([{ seq: 1, attempt: 1, reason: 'ad-input-unconfirmed' }])
    expect(terminalRecords(h)).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(notices).toEqual([])
    expect(h.clock.pending()).toEqual([])
  })

  test('lifecycle reconnect quiescence cancels timers and admission while preserving the delivery lease', async () => {
    const h = await harness(), life = h.lifecycle, reconnected: string[] = []
    const lease = life.acquire('alpha', 'delivery')
    expect(lease).toBeDefined()
    life.setReconnect(async key => { reconnected.push(key) })
    life.defer('beta')
    expect(h.clock.pendingCount()).toBe(1)
    life.quiesceReconnects()
    expect(life.active('alpha')).toBe(true)
    expect(life.ownsLease('alpha', lease)).toBe(true)
    expect(life.deferred('beta')).toBeUndefined()
    expect(h.clock.pending()).toEqual([])
    life.defer('beta')
    await h.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
    await life.retryReconnect('beta')
    expect(reconnected).toEqual([])
    expect(life.acquire('alpha', 'reconnect')).toBeUndefined()
    expect(life.ownsLease('alpha', lease)).toBe(true)
    expect(h.clock.pending()).toEqual([])
    lease?.()
  })

  for (const observation of ['pending', 'ended', 'missing', 'resume-returned'] as const) {
    test.each(['gap', 'working poll', 'outstanding get'] as const)(`${observation} during %s permanently revokes the old shutdown draft`, async phase => {
      const late = Promise.withResolvers<void>()
      let hold = false, getHeld = false
      const h = await harness({ appendComposerText: true, call: async (_key, verb, client, run) => {
        const result = await run(client)
        if (hold && verb === 'get') { getHeld = true; await late.promise }
        return result
      } })
      try {
        await h.accept('old worker draft'); await h.tick()
        const p = h.p(); p.autoReceipt = false
        if (phase === 'working poll') { p.row.state = 'working'; await h.clock.advance(ENTER_DELAY_MS) }
        const offset = h.calls.length, records = h.records(), events = [...h.events]
        hold = phase === 'outstanding get'
        const settling = h.engine.settleForShutdown()
        await h.clock.flush()
        if (hold) { await h.clock.advance(ENTER_DELAY_MS); expect(getHeld).toBe(true) }
        const atRevocation = h.calls.length
        if (observation === 'resume-returned') h.lifecycle.observeResumedLaunch('alpha', {
          instance_id: p.row.instance_id, started_at: p.row.started_at, session_id: p.row.session_id,
        }, h.clock.now() + 1)
        else h.lifecycle.observeRow('alpha', { ...p.row, state: observation,
          ...(observation === 'pending' ? { launch_started_at: new Date(h.clock.now() + 1).toISOString() } : {}),
        })
        // The later waiting answer deliberately restores the same native
        // conversation and omits the pending-only launch-start projection.
        p.row.state = 'waiting'; h.lifecycle.observeRow('alpha', p.row)
        p.box = 'replacement composer must stay untouched'
        late.resolve(); await h.clock.flush()
        await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS); await settling
        expect(h.keyCalls().map(c => c.params.text ?? c.params.key)).toEqual(['old worker draft'])
        expect(h.calls).toHaveLength(atRevocation)
        expect(h.calls.slice(offset).map(c => c.verb)).toEqual(phase === 'gap' ? [] : ['get'])
        expect(p.box).toBe('replacement composer must stay untouched')
        expect(h.queue.openCount('alpha')).toBe(1)
        expect(h.queue.item('alpha', 1)!.fixed!.parts).toEqual(['old worker draft'])
        expect(h.records()).toEqual(records)
        expect(h.events).toEqual(events)
        expect(h.clock.pending()).toEqual([])
        await h.engine.settleForShutdown(); await h.clock.advance(DELIVERY_ROW_POLL_MS)
        expect(h.calls).toHaveLength(atRevocation)
      } finally { late.resolve(); await h.clock.flush() }
    })
  }

  test.each(['zero candidates', 'accepted Enter', 'working deadline', 'read refusal', 'relaunch cancellation', 'late Enter'] as const)('%s emits one metadata-only shutdown begin/end pair', async mode => {
    const lines: string[] = [], late = Promise.withResolvers<void>()
    let shuttingDown = false
    const secretBody = `${LEAK_SENTINEL} private draft\n  private composer bytes`
    const h = await harness({ onShutdownInfo: line => { lines.push(line) }, call: async (_key, verb, client, run) => {
      const result = await run(client)
      if (shuttingDown && mode === 'late Enter' && verb === 'send-keys') await late.promise
      return result
    } })
    try {
      if (mode !== 'zero candidates') { await h.accept(secretBody); await h.tick(); h.p().autoReceipt = false }
      if (mode === 'working deadline') h.p().row.state = 'working'
      if (mode === 'read refusal') h.p().getError = errTmuxUnresponsive('get', secretBody)
      shuttingDown = true
      const settling = h.engine.settleForShutdown()
      await h.clock.flush()
      if (mode === 'relaunch cancellation') h.lifecycle.observeRow('alpha', { ...h.p().row, state: 'pending' })
      await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS); await settling
      expect(lines).toHaveLength(2)
      expect(lines[0]).toBe(`${TYPED_SHUTDOWN_LOG_PREFIX} begin candidates=${mode === 'zero candidates' ? 0 : 1}`)
      const endPrefix = `${TYPED_SHUTDOWN_LOG_PREFIX} end outcomes=`
      expect(lines[1]).toStartWith(endPrefix)
      expect(JSON.parse(lines[1]!.slice(endPrefix.length))).toEqual(mode === 'zero candidates' ? [] : [{
        persona: 'alpha',
        outcome: mode === 'accepted Enter' || mode === 'late Enter' ? 'enter-dispatched' : mode === 'relaunch cancellation' ? 'cancelled' : 'unsettled',
        reason_class: mode === 'accepted Enter' ? 'accepted' : mode === 'read refusal' ? 'UNAVAILABLE' : mode === 'relaunch cancellation' ? 'launch-changed' : 'deadline',
      }])
      expect(h.queue.items('alpha').filter(item => item.delivered)).toEqual([])
      assertNoLeak(lines)
      const saved = [...lines]
      late.resolve(); await h.clock.flush(); await h.engine.settleForShutdown()
      await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS * 2)
      expect(lines).toEqual(saved)
      expect(h.clock.pending()).toEqual([])
      assertNoLeak(lines)
    } finally { late.resolve(); await h.clock.flush() }
  })

  test.each(['before worker continuation', 'text-to-Enter gap', 'after working poll'] as const)('b.63q CR2 composition opening %s revokes the old shutdown worker', async phase => {
    openOwnRowReads()
    const h = await harness({ appendComposerText: true })
    try {
      await h.accept('composition retained draft'); await h.tick(); h.p().autoReceipt = false
      if (phase === 'after working poll') h.p().row.state = 'working'
      const offset = h.calls.length, records = h.records(), settling = h.engine.settleForShutdown()
      quiesceOwnRowReads()
      if (phase !== 'before worker continuation') await h.clock.flush()
      if (phase === 'after working poll') await h.clock.advance(ENTER_DELAY_MS)
      const atOpen = h.calls.length
      openOwnRowReads()
      const fresh = beginOwnRowRead('replacement-composition-reader')
      expect(fresh.current()).toBe(true)
      h.p().row.state = 'waiting'
      await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS + DELIVERY_ROW_POLL_MS)
      await settling
      expect(h.keyCalls().map(c => c.params.text ?? c.params.key)).toEqual(['composition retained draft'])
      expect(h.calls).toHaveLength(atOpen)
      expect(h.calls.slice(offset).map(c => c.verb)).toEqual(phase === 'after working poll' ? ['get'] : [])
      expect(h.p().box).toBe('composition retained draft')
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(h.records()).toEqual(records)
      expect(fresh.current()).toBe(true)
      expect(beginOwnRowRead('replacement-composition-next').current()).toBe(true)
      expect(h.clock.pending()).toEqual([])
      expect(h.errors).toEqual([])
    } finally { closeOwnRowReads(); openOwnRowReads() }
  })
})

describe('b.aaa legacy preparation wake', () => {
  test.each(['delayed preparation', 'plain after late preparation'] as const)('%s types immediately after in-run preparation', async scenario => {
    const name = Promise.withResolvers<string>()
    const h = await harness({ preparation: { resolveUserName: () => name.promise } })
    const accepted = await h.queue.accept('alpha', slackInput())
    if (accepted.status !== 'accepted') throw new Error('fixture Slack acceptance failed')
    const prepare = h.preparation.prepare.bind(h.preparation), joinedAt: number[] = []
    h.preparation.prepare = (key, item) => { joinedAt.push(h.clock.now()); return prepare(key, item) }
    const preparing = h.preparation.prepare('alpha', accepted.item!)
    // Delayed lookup joins an explicit run; ordinary intake's onPending wake
    // alone starts the plain case before its late lookup/store completes.
    const ticking = scenario === 'delayed preparation' ? h.tick() : undefined
    await h.clock.advance(scenario === 'delayed preparation' ? 500 : 20)
    expect(joinedAt).toEqual([0, scenario === 'delayed preparation' ? 0 : 1])
    expect(h.queue.item('alpha', accepted.seq)!.fixed).toBeUndefined()
    expect(h.textCalls()).toEqual([])
    const preparedAt = h.clock.now()
    name.resolve('sender')
    await preparing
    if (ticking) await ticking
    await h.clock.flush()
    const fixed = h.queue.item('alpha', accepted.seq)!.fixed!
    // Let the old row poll fire too, so a failure reports the actual delay.
    await h.clock.advance(DELIVERY_ROW_POLL_MS)
    expect(h.textCalls()).toHaveLength(1)
    expect(h.textCalls()[0]!.params.text).toBe(fixed.parts[0])
    expect(h.textCalls()[0]!.at - preparedAt).toBe(0)
    expect(h.errors).toEqual([])
  })

  test('same-run preparation preserves per-persona call counts and empty queues make no AD calls', async () => {
    const name = Promise.withResolvers<string>()
    const h = await harness({ keys: ['alpha', 'beta'], preparation: { resolveUserName: () => name.promise } })
    for (const key of ['alpha', 'beta']) h.engine.wake(key)
    await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(h.calls).toEqual([])
    for (const key of ['alpha', 'beta']) {
      const accepted = await h.queue.accept(key, slackInput())
      if (accepted.status !== 'accepted') throw new Error('fixture Slack acceptance failed')
      void h.preparation.prepare(key, accepted.item!)
    }
    await h.clock.advance(500)
    name.resolve('sender')
    await h.clock.flush()
    await h.clock.advance(DELIVERY_ROW_POLL_MS * 3)
    for (const key of ['alpha', 'beta']) {
      expect(h.queue.openCount(key)).toBe(0)
      expect(h.textCalls(key)).toHaveLength(1)
      expect(h.keyCalls(key).map(c => c.params.key ?? 'text')).toEqual(['text', 'Enter'])
      // Unfixed baseline: four gets before text, two for Enter, one receipt
      // read, and the two key calls. Preparation must add no calls.
      expect(h.calls.filter(c => c.key === key).length).toBeLessThanOrEqual(9)
      for (const c of h.calls.filter(c => c.key === key)) {
        expect(h.calls.filter(x => x.key === key && x.at > c.at - 10000 && x.at <= c.at).length).toBeLessThanOrEqual(DELIVERY_MAX_AD_CALLS_PER_S * 10)
      }
    }
    const calls = [...h.calls]
    for (const key of ['alpha', 'beta']) h.engine.wake(key)
    await h.clock.advance(RECEIPT_WAIT_MS)
    expect(h.calls).toEqual(calls)
    expect(h.clock.pending()).toEqual([])
    expect(h.errors).toEqual([])
  })
})

describe('b.6cg operator abandonment', () => {
  test('abandoning an earlier released Memory Hold preserves the other item in receipt wait', async () => {
    const h = await harness(); h.p().autoReceipt = false
    await h.queue.accept('alpha', heldSlackInput(memoryHold(h.clock.now())))
    const b = await h.accept('B')
    h.engine.wake('alpha'); await h.clock.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    expect(h.engine.snapshot('alpha')?.e.phase).toBe('receipt')
    await h.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'released', at: h.clock.now() }])
    const before = structuredClone(h.engine.snapshot('alpha')!.e)
    expect(before.target).toEqual([b.accepted.seq, 1])
    expect(await h.engine.abandonHead('alpha', 1)).toBe('abandoned')
    expect(h.engine.running('alpha')).toBe(true)
    expect(h.engine.snapshot('alpha')!.e).toEqual(before)
    expect(h.lifecycle.owner('alpha')).toBe('delivery')
    expect(h.engine.status('alpha')?.seq).toBe(b.accepted.seq)
    h.p().autoReceipt = true
    await h.clock.advance(RECEIPT_WAIT_MS + RETYPE_BACKOFF_MS[0] + DELIVERY_ROW_POLL_MS * 2)
    expect(h.queue.item('alpha', b.accepted.seq)!.delivered).toBe(true)
    expect(h.textCalls().every(call => call.params.text === 'B')).toBe(true)
    expect(h.queue.item('alpha', 1)!.delivered).toBe(false)
  })

  test.each(['memory', 'post'] as const)('abandoning the last open item leaves an unresolved %s hold intact and makes no AD calls', async kind => {
    const h = await harness(); h.p().autoReceipt = false
    const a = await h.accept('head')
    const held = await h.queue.accept('alpha', heldSlackInput(HOLD_FIELDS[kind](h.clock.now())))
    if (held.status === 'failed') throw new Error('hold fixture store failed')
    h.engine.wake('alpha'); await h.clock.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    expect(h.engine.snapshot('alpha')?.e.phase).toBe('receipt')
    const calls = [...h.calls], hold = h.queue.item('alpha', held.seq!)
    expect(await h.engine.abandonHead('alpha', a.accepted.seq)).toBe('abandoned')
    await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(h.engine.running('alpha')).toBe(false)
    expect(h.queue.item('alpha', held.seq!)).toEqual(hold)
    expect(h.queue.item('alpha', held.seq!)!.hold?.state).toBe('unresolved')
    expect(h.calls).toEqual(calls)
    expect(await h.engine.abandonHead('alpha', held.seq!)).toBe(kind === 'post' ? 'abandoned' : 'not-head')
  })

  test('last-item abandonment retires on clock timers alone and releases deferred reconnect', async () => {
    const h = await harness()
    h.p().autoReceipt = false
    const a = await h.accept('last open item')
    h.engine.wake('alpha')
    await h.clock.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    expect(h.engine.snapshot('alpha')?.e.phase).toBe('receipt')
    let reconnects = 0
    h.lifecycle.setReconnect(async key => { reconnects++; h.lifecycle.clearDeferred(key) })
    h.lifecycle.defer('alpha')
    const calls = [...h.calls]
    expect(await h.engine.abandonHead('alpha', a.accepted.seq)).toBe('abandoned')
    await h.clock.advance(NOT_NOW_RETRY_MS[0] + DELIVERY_ROW_POLL_MS)
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(h.engine.running('alpha')).toBe(false)
    expect(h.lifecycle.owner('alpha')).toBe('free')
    expect(reconnects).toBe(1)
    expect(h.lifecycle.deferred('alpha')).toBeUndefined()
    expect(h.calls).toEqual(calls)
    expect(h.clock.pending()).toEqual([])
  })

  test.each(['receipt', 'backoff'] as const)('abandon during %s moves to B, clears A state and never types A again', async phase => {
    const h = await harness()
    h.p().autoReceipt = false
    const a = await h.accept('never taken in'), b = await h.accept('later message')
    await h.tick()
    await h.until(() => h.engine.snapshot('alpha')?.e.phase === 'receipt')
    if (phase === 'backoff') await h.until(() => h.events.some(e => e.type === 'waiting' && e.reason === 'backoff') && h.textCalls().length >= 2)
    expect(new Set(h.textCalls().map(c => c.params.text))).toEqual(new Set(['never taken in']))
    expect(h.queue.openCount('alpha')).toBe(2)
    const at = h.clock.now(), keysBefore = h.keyCalls().length
    expect(await h.engine.abandonHead('alpha', a.accepted.seq)).toBe('abandoned')
    expect(h.queue.item('alpha', a.accepted.seq)!.abandoned?.at).toBe(at)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.events.filter(e => e.type === 'item-abandoned')).toEqual([{ type: 'item-abandoned', key: 'alpha', seq: a.accepted.seq, at }])
    h.p().autoReceipt = true
    await delivered(h)
    await h.advance(RETYPE_BACKOFF_MS.at(-1)! * 2)
    expect(h.keyCalls().slice(keysBefore).filter(c => c.params.no_enter).map(c => c.params.text)).toEqual(['later message'])
    expect(h.queue.item('alpha', a.accepted.seq)!.delivered).toBe(false)
    expect(h.queue.item('alpha', b.accepted.seq)!.delivered).toBe(true)
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([b.accepted.seq])
    expect(h.errors).toEqual([])
  })

  test('between text and Enter is busy and changes neither keys nor journal', async () => {
    const h = await harness()
    await h.accept('head'); await h.accept('later')
    await h.tick()
    expect(h.engine.snapshot('alpha')?.e.phase).toBe('enter')
    const before = h.records(), keys = h.keyCalls().length
    expect(await h.engine.abandonHead('alpha', 1)).toBe('busy')
    expect(h.records()).toEqual(before)
    expect(h.keyCalls()).toHaveLength(keys)
    expect(h.events.filter(e => e.type === 'item-abandoned')).toEqual([])
    await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['head', 'later'])
  })

  test.each(['text', 'recovery-enter'] as const)('a call begun during an in-flight %s refuses busy after the running tick settles', async operation => {
    const h = await harness()
    await h.accept('head')
    if (operation === 'recovery-enter') await h.queue.append('alpha', sentRecord(1, 1, 'text', {
      at: h.clock.now() - RETYPE_BACKOFF_MS[0]!, transcript_path: h.p().path, session_id: h.p().row.session_id,
    }))
    expect(typeof h.engine.abandonHead).toBe('function')
    const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<undefined>()
    h.p().keyHook = async params => {
      if (operation === 'text' ? params.no_enter : params.key === 'Enter') { entered.resolve(); return gate.promise }
      return undefined
    }
    h.engine.wake('alpha')
    const ticking = h.advance(RETYPE_BACKOFF_MS[0]! + RECEIPT_WAIT_MS + ENTER_DELAY_MS)
    await entered.promise
    expect(h.lifecycle.owner('alpha')).toBe('delivery')
    const pending = h.engine.abandonHead('alpha', 1)
    gate.resolve(undefined)
    expect(await pending).toBe('busy')
    await ticking
    expect(h.queue.item('alpha', 1)!.abandoned).toBeUndefined()
    expect(h.events.filter(e => e.type === 'item-abandoned')).toEqual([])
  })

  test('a delivery lease held by another send cannot be released by abandonment', async () => {
    const h = await harness()
    await h.accept('head')
    const release = h.lifecycle.acquire('alpha', 'delivery')!
    expect(release).toBeDefined()
    try {
      expect(await h.engine.abandonHead('alpha', 1)).toBe('busy')
      expect(h.lifecycle.owner('alpha')).toBe('delivery')
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(h.keyCalls()).toEqual([])
    } finally { release() }
  })

  test('unknown, delivered, non-head and repeated requests are refused without an event', async () => {
    const h = await harness()
    await h.accept('done'); await h.queue.append('alpha', deliveredRecord())
    await h.accept('head'); await h.accept('later')
    h.p().held = true
    for (const [seq, answer] of [[99, 'unknown'], [1, 'delivered'], [3, 'not-head']] as const) {
      expect(await h.engine.abandonHead('alpha', seq)).toBe(answer)
    }
    expect(h.events.filter(e => e.type === 'item-abandoned')).toEqual([])
    expect(await h.engine.abandonHead('alpha', 2)).toBe('abandoned')
    expect(await h.engine.abandonHead('alpha', 2)).toBe('already-abandoned')
    expect(h.events.filter(e => e.type === 'item-abandoned')).toHaveLength(1)
    expect(h.keyCalls()).toEqual([])
  })

  test('restart and compaction project only remaining work into the unchanged FIFO policy', async () => {
    const h = await harness()
    h.p().autoReceipt = false
    const a = await h.accept('head'), b = await h.accept('later')
    await h.tick(); await h.until(() => h.engine.snapshot('alpha')?.e.phase === 'receipt')
    expect(await h.engine.abandonHead('alpha', a.accepted.seq)).toBe('abandoned')
    h.p().held = true
    await h.queue.compact('alpha'); await h.restartServer(); await h.tick()
    const knowledge = h.engine.snapshot('alpha')!
    expect(knowledge.p.accepted).toEqual([b.accepted.seq])
    expect(knowledge.p.fixed).toEqual([b.accepted.seq])
    expect(knowledge.p.sent.some(s => s.item === a.accepted.seq)).toBe(false)
    expect(knowledge.p.delivered.some(([seq]) => seq === a.accepted.seq)).toBe(false)
    expect(selectDeliveryTarget(knowledge)).toEqual([b.accepted.seq, 1])
    expect(h.engine.status('alpha')).toMatchObject({ seq: b.accepted.seq, count: 1, retypeCount: 0, receiptWorking: false })
    expect(h.engine.status('alpha')?.partialReceipt).toBeUndefined()
    const offset = h.textCalls().length
    h.p().autoReceipt = true; h.p().held = false
    await delivered(h)
    expect(h.textCalls().slice(offset).map(c => c.params.text)).toEqual(['later'])
    expect(h.records().filter(r => r.kind === 'abandoned')).toHaveLength(1)
  })

  test('partial receipt, receipt-working and escalating retries do not carry into the next item', async () => {
    const h = await harness()
    const text = partialReceiptText
    await h.accept(text); await h.accept('next')
    h.p().autoReceipt = false
    h.p().keyHook = params => {
      if (params.key === 'Enter') appendTranscript(h.p().path, [promptEntry(partialReceiptSuffix)])
      return undefined
    }
    await h.tick()
    await h.until(() => h.textCalls().length >= 3 && h.engine.snapshot('alpha')?.e.phase === 'receipt')
    expect(h.engine.status('alpha')?.partialReceipt).toBeDefined()
    h.p().row.state = 'working'
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.engine.status('alpha')?.receiptWorking).toBe(true)
    expect(await h.engine.abandonHead('alpha', 1)).toBe('abandoned')
    h.p().keyHook = undefined; h.p().row.state = 'waiting'
    const before = h.textCalls().length
    await h.until(() => h.textCalls().length > before)
    const first = h.textCalls().at(-1)!
    expect(first.params.text).toBe('next')
    expect(h.engine.status('alpha')).toMatchObject({ seq: 2, retypeCount: 0, receiptWorking: false })
    expect(h.engine.status('alpha')?.partialReceipt).toBeUndefined()
    await h.until(() => h.textCalls().length > before + 1)
    expect(h.textCalls().at(-1)!.at - first.at).toBeLessThanOrEqual(ENTER_DELAY_MS + RECEIPT_WAIT_MS + RETYPE_BACKOFF_MS[0]! + DELIVERY_ROW_POLL_MS * 2)
    h.p().autoReceipt = true
    await delivered(h)
    expect(h.queue.item('alpha', 1)!.delivered).toBe(false)
  })

  test('not-now retry steps reset for B after abandoning repeatedly refused A', async () => {
    const h = await harness()
    await h.accept('A'); await h.accept('B')
    h.p().keyHook = params => params.no_enter ? errPaneChanged() : undefined
    await h.tick(); await h.until(() => h.textCalls().length >= 3)
    expect(await h.engine.abandonHead('alpha', 1)).toBe('abandoned')
    const start = h.textCalls().length
    await h.until(() => h.textCalls().length >= start + 2)
    const [first, retry] = h.textCalls().slice(start)
    expect(first!.params.text).toBe('B'); expect(retry!.params.text).toBe('B')
    expect(retry!.at - first!.at).toBeLessThanOrEqual(NOT_NOW_RETRY_MS[0]! + DELIVERY_ROW_POLL_MS * 2)
    h.p().keyHook = undefined
    await delivered(h)
    expect(h.queue.item('alpha', 1)!.delivered).toBe(false)
  })

  test('a pending journal write refuses busy and leaves the head available for normal recovery', async () => {
    const h = await harness()
    await h.accept('head'); h.failAppend('sent', 2)
    await h.tick()
    expect(h.engine.snapshot('alpha')?.writer.kind).toBe('sent')
    expect(h.keyCalls()).toEqual([])
    expect(await h.engine.abandonHead('alpha', 1)).toBe('busy')
    expect(h.queue.item('alpha', 1)!.abandoned).toBeUndefined()
    await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['head'])
  })
})

async function hold(h: EngineHarness, ts: string = THREAD_ROOTS.secondary, key = 'alpha', field: (at: number) => HoldField = memoryHold) {
  const input = heldSlackInput(field(h.clock.now()), { ts, key: { chat_id: 'C0TEST001', ts } })
  const result = await h.queue.acceptDecided(key, input.key, () => ({ store: input }), { channel: input.channel!, root: input.hold!.thread_ts })
  if (result.status !== 'accepted') throw new Error('hold fixture acceptance failed')
  return result.item!
}

test.each([16, 64])('wakes preserve head, count and acceptance order over %i growing acceptances while the persona is down', async count => {
  const h = await harness()
  h.p().up = false
  for (let i = 0; i < count; i++) {
    expect((await h.queue.accept('alpha', injectedInput({ text: `queued ${i}` }))).status).toBe('accepted')
    h.engine.wake('alpha')
    await h.tick()
    expect(h.engine.status('alpha')).toMatchObject({ seq: 1, count: i + 1, up: false })
  }
  await h.tick()
  expect(h.engine.status('alpha')).toMatchObject({ seq: 1, count, up: false })
  for (let n = 0; n < 8; n++) {
    await h.tick()
    expect(h.engine.status('alpha')).toMatchObject({ seq: 1, count, up: false })
  }
  expect(h.engine.snapshot('alpha')?.p.accepted).toEqual(Array.from({ length: count }, (_, n) => n + 1))
  expect(h.calls).toEqual([])
  expect(h.queue.openCount('alpha')).toBe(count)
  expect(h.errors).toEqual([])
  assertNoLeak([h.events, h.calls, h.errors, h.records()])
})

test.each([64, 512])('receipt observations keep the pending head and all %i queued items without premature keys', async count => {
  const h = await harness()
  h.p().row.state = 'pending'
  for (let n = 0; n < count; n++) await h.accept(`queued ${n}`)
  await h.tick()
  for (let n = 0; n < 4; n++) {
    await h.accept(`later ${n}`)
    await h.advance(DELIVERY_ROW_POLL_MS)
  }
  expect(h.calls.filter(c => c.verb === 'get').length).toBeGreaterThanOrEqual(4)
  expect(h.engine.snapshot('alpha')?.r.row).toBe('pending')
  expect(h.queue.openCount('alpha')).toBe(count + 4)
  expect(h.engine.snapshot('alpha')?.p.accepted).toEqual(Array.from({ length: count + 4 }, (_, n) => n + 1))
  expect(h.keyCalls()).toEqual([])
  expect(h.errors).toEqual([])
})

describe('queue summaries across executor retirement', () => {

  test.each([16, 64].flatMap(count => (['released', 'withdrawn', 'parked'] as const).map(outcome => [count, outcome] as const)))('%i later items remain queued behind a Post Hold until %s', async (count, outcome) => {
    const h = await harness()
    h.p().up = outcome !== 'withdrawn'
    const held = await hold(h, THREAD_ROOTS.secondary, 'alpha', unknownRootPostHold)
    await h.accept('later 0')
    await h.queue.append('alpha', noticedRecord(2, h.clock.now()))
    await h.tick()
    for (let n = 1; n < count; n++) {
      await h.accept(`later ${n}`)
      h.engine.wake('alpha'); await h.tick()
      expect(h.engine.running('alpha')).toBe(false)
      expect(h.engine.status('alpha')).toBeUndefined()
      expect(h.clock.pendingCount()).toBe(0)
    }
    for (let n = 0; n < 8; n++) { h.engine.wake('alpha'); await h.tick() }
    expect(h.calls).toEqual([])
    expect(h.events).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(count)
    expect(h.clock.pendingCount()).toBe(0)
    await h.advance(RECEIPT_WAIT_MS)
    expect(h.calls).toEqual([])

    await h.queue.resolveHolds('alpha', [{ seq: held.accepted.seq, outcome, at: h.clock.now() }])
    h.p().up = false
    h.engine.wake('alpha'); await h.tick()
    const snapshot = h.engine.snapshot('alpha')!
    expect(snapshot.e.noticed).toEqual([2])
    expect(snapshot.p.accepted).toEqual(Array.from({ length: count + 1 }, (_, n) => n + 1).filter(seq => outcome !== 'withdrawn' || seq !== 1))
    expect(snapshot.holds).toEqual(outcome === 'parked' ? [{ item: 1, kind: 'memory' }] : [])
    expect(h.engine.status('alpha')).toMatchObject({ seq: outcome === 'released' ? 1 : 2, count: count + (outcome === 'released' ? 1 : 0) })

    if (outcome === 'released') await h.preparation.recover()
    h.p().up = true
    await h.tick(); await delivered(h)
    const later = Array.from({ length: count }, (_, n) => n + 2)
    const order = outcome === 'released' ? [1, ...later] : later
    expect(h.events.flatMap(e => e.type === 'item-delivered' ? [e.seq] : [])).toEqual(order)
    expect(h.textCalls().map(c => c.params.text)).toEqual(order.flatMap(seq => h.queue.item('alpha', seq)!.fixed!.parts))
    if (outcome === 'parked') {
      await h.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'released', at: h.clock.now() }])
      await h.preparation.recover(); h.engine.wake('alpha'); await delivered(h)
      expect(h.events.flatMap(e => e.type === 'item-delivered' ? [e.seq] : [])).toEqual([...later, 1])
    }
    expect(h.errors).toEqual([])
    assertNoLeak([h.events, h.calls, h.errors, h.records()])
  })

  test('new work after each drain preserves receipts and requires a fresh receipt for identical text', async () => {
    const h = await harness()
    await h.accept('first'); await h.tick(); await delivered(h)
    expect(h.engine.running('alpha')).toBe(false)
    for (let n = 1; n <= 16; n++) {
      h.p().up = false
      await h.accept(`next ${n}`)
      h.engine.wake('alpha'); await h.tick()
      expect(h.engine.status('alpha')).toMatchObject({ seq: n + 1, count: 1, up: false })
      expect(h.engine.snapshot('alpha')?.p.delivered).toEqual(Array.from({ length: n }, (_, i) => [i + 1, 1]))
      expect(h.engine.snapshot('alpha')?.p.sent.every(send => send.offset === 0)).toBe(true)
      h.p().up = true
      await h.tick(); await delivered(h)
      expect(h.engine.running('alpha')).toBe(false)
      expect(h.engine.status('alpha')).toBeUndefined()
      expect(h.clock.pendingCount()).toBe(0)
    }
    expect(h.queue.items('alpha')).toHaveLength(17)
    expect(h.events.flatMap(e => e.type === 'item-delivered' ? [e.seq] : [])).toEqual(Array.from({ length: 17 }, (_, n) => n + 1))
    expect(h.textCalls().map(c => c.params.text)).toEqual(['first', ...Array.from({ length: 16 }, (_, n) => `next ${n + 1}`)])
    // A fresh executor must not credit an earlier, identical delivered text.
    h.p().autoReceipt = false
    await h.accept('first'); await h.tick(); await h.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.queue.item('alpha', 18)?.delivered).toBe(false)
    appendTranscript(h.p().path, [promptEntry('first')])
    await delivered(h)
    expect(h.events.flatMap(e => e.type === 'item-delivered' ? [e.seq] : [])).toEqual(Array.from({ length: 18 }, (_, n) => n + 1))
    expect(h.errors).toEqual([])
    assertNoLeak([h.events, h.calls, h.errors, h.records()])
  })

  test('compaction while retired refreshes notices before the next executor', async () => {
    const h = await harness()
    await hold(h, THREAD_ROOTS.secondary, 'alpha', postHold)
    const withdrawn = await hold(h, THREAD_ROOTS.third)
    await h.accept('later')
    await h.queue.append('alpha', noticedRecord(withdrawn.accepted.seq, h.clock.now()))
    await h.queue.append('alpha', noticedRecord(3, h.clock.now()))
    await h.tick()
    expect(h.engine.running('alpha')).toBe(false)
    await h.queue.resolveHolds('alpha', [{ seq: withdrawn.accepted.seq, outcome: 'withdrawn', at: h.clock.now() }])
    await h.queue.compact('alpha')
    await h.tick()
    expect(h.engine.running('alpha')).toBe(false)
    await h.tick()
    await h.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'withdrawn', at: h.clock.now() }])
    h.p().up = false
    await h.tick()
    expect(h.engine.snapshot('alpha')?.p).toEqual({ accepted: [3], fixed: [3], sent: [], refused: [], delivered: [] , withdrawn: [] })
    expect(h.engine.snapshot('alpha')?.e.noticed).toEqual([3])
    expect(h.engine.snapshot('alpha')?.holds).toEqual([])
    expect(h.engine.status('alpha')).toMatchObject({ seq: 3, count: 1 })
    expect(h.calls).toEqual([])
    h.p().up = true
    await h.tick(); await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['later'])
    expect(h.errors).toEqual([])
    assertNoLeak([h.events, h.calls, h.errors, h.records()])
  })

  test.each([false, true])('forget discards only that persona summary (executor retired=%p)', async retired => {
    const h = await harness({ keys: ['alpha', 'beta'] })
    h.p().up = false; h.p('beta').up = false
    if (retired) await hold(h, THREAD_ROOTS.secondary, 'alpha', postHold)
    await h.accept('alpha later'); await h.accept('beta later', 'beta')
    await h.tick(); await h.tick('beta')
    expect(h.engine.running('alpha')).toBe(!retired)
    await h.engine.forget('alpha')
    expect(h.engine.running('alpha')).toBe(false)
    expect(h.engine.status('alpha')).toBeUndefined()
    await h.tick('beta')
    await h.tick()
    await h.tick()
    expect(h.calls).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.errors).toEqual([])
    assertNoLeak([h.events, h.calls, h.errors, h.records(), h.records('beta')])
  })
})

test('incremental policy inputs preserve ordered sends, refusal positions, unknown parts, holds and rebuilds', async () => {
  const h = await harness({ keys: ['alpha', 'beta'] })
  h.p().up = false; h.p('beta').up = false
  await hold(h)
  await h.accept('multipart', 'alpha', ['one', 'two'])
  await h.accept('later')
  await hold(h, THREAD_ROOTS.third, 'alpha', unknownRootPostHold)
  const withdrawn = await hold(h, THREAD_ROOTS.primary)
  await h.queue.resolveHolds('alpha', [{ seq: withdrawn.accepted.seq, outcome: 'withdrawn', at: h.clock.now() }])
  await h.accept('other persona', 'beta')
  await h.tick(); await h.tick('beta')
  const before = h.engine.snapshot('alpha')!
  const append = (record: QueueRecord) => h.queue.append('alpha', record)
  const sent = (seq: number, attempt: number, part = 1): QueueRecord => sentRecord(seq, attempt, 'text', { part, at: h.clock.now(), session_id: h.p().row.session_id, transcript_path: h.p().path, transcript_size: 0 })
  await append(sent(3, 1)); await append(refusedRecord(3, 1, h.clock.now()))
  await append(sent(2, 1)); await append(refusedRecord(2, 1, h.clock.now()))
  await append(sentRecord(2, 2, { unknown_outcome: true, at: h.clock.now(), quarantine: { path: join(h.root, 'quarantine'), line: 1 } }))
  for (const seq of [3, 2]) await append(noticedRecord(seq, h.clock.now()))
  const send = (item: number, part: number, attempt: number, how = 'text') => ({ item, part, attempt, how, offset: 0 })
  await h.tick()
  const first = h.engine.snapshot('alpha')!
  expect(first.p).toEqual({ accepted: [1, 2, 3, 4], fixed: [2, 3], sent: [send(2, 1, 1), send(2, 1, 2, 'unknown'), send(3, 1, 1)], refused: [1, 3], delivered: [] , withdrawn: [] })
  expect(first.parts).toEqual({ 1: 1, 2: 2, 3: 1, 4: 1 })
  expect(first.holds).toEqual([{ item: 1, kind: 'memory' }, { item: 4, kind: 'post' }])
  expect(first.e.noticed).toEqual([2, 3])
  expect(first.textFor?.([2, 2])).toBe('two')
  expect(first.textFor?.([5, 1])).toEqual([5, 1])
  expect(before.p.sent).toEqual([])
  await append(deliveredRecord(2, h.clock.now(), { part: 1, receipt: { path: h.p().path, offset: 1 } }))
  await append(sent(2, 3, 2))
  await h.tick()
  expect(h.engine.snapshot('alpha')?.p).toEqual({ accepted: [1, 2, 3, 4], fixed: [2, 3], sent: [send(2, 1, 1), send(2, 2, 2, 'unknown'), send(2, 2, 3), send(3, 1, 1)], refused: [1, 4], delivered: [[2, 1]] , withdrawn: [] })
  expect(first.p.sent).toEqual([send(2, 1, 1), send(2, 1, 2, 'unknown'), send(3, 1, 1)])
  await h.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'released', at: h.clock.now() }, { seq: 4, outcome: 'parked', at: h.clock.now() }])
  await h.queue.compact('alpha'); await h.tick()
  const compacted = h.engine.snapshot('alpha')!
  expect(compacted.p).toEqual({ accepted: [1, 2, 3, 4], fixed: [2, 3], sent: [send(2, 2, 2, 'unknown'), send(2, 2, 3)], refused: [], delivered: [[2, 1]] , withdrawn: [] })
  expect(compacted.holds).toEqual([{ item: 4, kind: 'memory' }])
  expect(compacted.e.noticed).toEqual([2, 3])
  // Item 2's durable in-flight attempt stays the reported target though released item 1 now precedes it.
  expect(h.engine.status('alpha')).toMatchObject({ seq: 2, count: 3 })
  expect(h.engine.snapshot('beta')?.p).toEqual({ accepted: [1], fixed: [1], sent: [], refused: [], delivered: [] , withdrawn: [] })
  await h.restartServer(); await h.tick()
  expect(h.engine.snapshot('alpha')?.p).toEqual(compacted.p)
  expect(h.engine.snapshot('alpha')?.holds).toEqual(compacted.holds)
  expect(h.errors).toEqual([])
  expect(h.calls).toEqual([])
  assertNoLeak([h.events, h.calls, h.errors, h.records(), h.records('beta')])
})

test('incremental policy projection includes each covered Pair, its refusal and completed part across rebuild', async () => {
  const h = await harness()
  h.p().up = false
  const older = await hold(h)
  const item = await h.accept('multipart', 'alpha', ['first', 'second'])
  await h.accept('tail')
  const submit = (part: number, attempt: number) => h.queue.append('alpha', { v: 1, kind: 'submitted', seq: item.accepted.seq,
    part, attempt, at: h.clock.now(), caller_uuid: h.queue.callerUuid!(), delivery_request_id: `projection/${part}`,
    instance_id: h.p().row.instance_id, session_id: h.p().row.session_id })
  await submit(1, 1); await submit(2, 2); await h.tick()
  const before = h.engine.snapshot('alpha')!
  expect(before.p.sent).toHaveLength(2)
  expect(before.p.sent).toMatchObject([{ item: 2, part: 1, attempt: 1 }, { item: 2, part: 2, attempt: 2 }])
  expect(before.p.refused).toEqual([])
  await h.queue.resolveHolds('alpha', [{ seq: older.accepted.seq, outcome: 'released', at: h.clock.now() }])
  await h.tick()
  expect(selectDeliveryTarget(h.engine.snapshot('alpha')!)).toEqual([2, 1])
  await h.queue.append('alpha', { v: 1, kind: 'refused', seq: 2, attempt: 1, at: h.clock.now() })
  await h.tick()
  expect(h.engine.snapshot('alpha')!.p.sent).toMatchObject([{ item: 2, part: 2, attempt: 2 }])
  expect(h.engine.snapshot('alpha')!.p.sent).toHaveLength(1)
  expect(selectDeliveryTarget(h.engine.snapshot('alpha')!)).toEqual([2, 1])
  await h.queue.append('alpha', { v: 1, kind: 'delivered', seq: 2, part: 2, at: h.clock.now(), receipt: { path: 'agent-director:get-delivery', uuid: 'projection/2' } })
  await h.tick()
  const final = h.engine.snapshot('alpha')!
  expect(final.p.delivered).toEqual([[2, 2]])
  expect(final.p.sent).toEqual([])
  expect(selectDeliveryTarget(final)).toEqual([1, 1])
  expect(before.p.refused).toEqual([])
  await h.restartServer(); await h.tick()
  expect(h.engine.snapshot('alpha')!.p).toEqual(final.p)
  expect(h.calls).toEqual([])
  expect(h.records().filter(r => r.kind === 'sent')).toEqual([])
  expect(h.errors).toEqual([])
})

describe('Memory Hold delivery', () => {
  test('passes unresolved and withdrawn work, preserves later FIFO and isolates personas', async () => {
    const h = await harness({ keys: ['alpha', 'beta'] })
    const held = await hold(h), withdrawn = await hold(h, THREAD_ROOTS.third)
    await h.queue.resolveHolds('alpha', [{ seq: withdrawn.accepted.seq, outcome: 'withdrawn', at: h.clock.now() }])
    for (const text of ['first later', 'second later']) {
      expect((await h.queue.accept('alpha', injectedInput({ text }))).status).toBe('accepted')
    }
    await h.preparation.recover()
    await h.accept('independent beta', 'beta')
    await h.tick('alpha'); await h.tick('beta')
    await h.until(() => h.queue.openCount('alpha') === 0 && h.queue.openCount('beta') === 0)
    expect(h.records().filter(r => r.kind === 'fixed').map(r => r.seq)).toEqual([3, 4])
    expect(h.records().filter(r => r.kind === 'sent').map(r => r.seq)).toEqual([3, 4])
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([3, 4])
    expect(h.textCalls().map(c => c.params.text)).toEqual(h.queue.items('alpha').slice(2).flatMap(i => i.fixed!.parts))
    expect(h.events.flatMap(e => e.type === 'item-delivered' && e.key === 'beta' ? [e.seq] : [])).toEqual([1])
    expect(h.textCalls('beta').map(c => c.params.text)).toEqual(['independent beta'])
    expect(h.queue.item('alpha', held.accepted.seq)?.fixed).toBeUndefined()
    expect(h.queue.item('alpha', withdrawn.accepted.seq)?.fixed).toBeUndefined()
    expect(h.engine.status('alpha')).toBeUndefined()
    expect(h.errors).toEqual([])
    assertNoLeak([h.events, h.calls, h.errors, h.records(), h.records('beta')])
  })

  test.each([['memory', false], ['memory', true], ['post', false], ['post', true]] as const)('a %s hold release opens at its original position and ages from release (compacted=%p)', async (kind, compacted) => {
    const field = HOLD_FIELDS[kind]
    const h = await harness(), held = await hold(h, THREAD_ROOTS.secondary, 'alpha', field), withdrawn = await hold(h, THREAD_ROOTS.third, 'alpha', field)
    await h.queue.resolveHolds('alpha', [{ seq: withdrawn.accepted.seq, outcome: 'withdrawn', at: h.clock.now() }])
    await h.tick()
    await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(h.engine.status('alpha')).toBeUndefined()
    expect(h.events.filter(e => e.type === 'waiting')).toEqual([])
    expect(h.keyCalls()).toEqual([])
    const releasedAt = h.clock.now()
    await h.queue.resolveHolds('alpha', [{ seq: held.accepted.seq, outcome: 'released', at: releasedAt }])
    if (compacted) await h.queue.compact('alpha')
    h.p().held = true
    await h.preparation.recover()
    await h.accept('after release')
    await h.tick()
    expect(h.engine.status('alpha')).toMatchObject({ seq: held.accepted.seq, count: 2, ageMs: 0 })
    await h.advance(DELIVERY_STUCK_AFTER_MS)
    expect(h.engine.status('alpha')).toMatchObject({ seq: held.accepted.seq, count: 2, ageMs: DELIVERY_STUCK_AFTER_MS })
    expect(h.events.filter(e => e.type === 'waiting').every(e => e.ageMs <= DELIVERY_STUCK_AFTER_MS)).toBe(true)
    h.p().held = false
    await h.tick(); await delivered(h)
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([held.accepted.seq, 3])
    const completion = h.events.find(e => e.type === 'item-delivered' && e.seq === held.accepted.seq)
    if (completion?.type !== 'item-delivered') throw new Error('released item was not delivered')
    expect(completion.waitMs).toBe(completion.at - releasedAt)
    expect(completion.waitMs).toBeLessThan(completion.at - held.accepted.received_at)
    expect(h.engine.status('alpha')).toBeUndefined()
    expect(h.errors).toEqual([])
    assertNoLeak([h.events, h.calls, h.errors, h.records()])
  })

  test('a release during text submission finishes the whole in-flight item before returning to the older hold', async () => {
    const h = await harness(), held = await hold(h)
    const parts = ['later part one', 'later part two', 'later part three']
    await h.accept('multipart', 'alpha', parts)
    await h.accept('last')
    let released = false
    h.p().keyHook = async params => {
      if (!released && params.no_enter) {
        released = true
        expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
        await h.queue.resolveHolds('alpha', [{ seq: held.accepted.seq, outcome: 'released', at: h.clock.now() }])
        await h.preparation.prepare('alpha', h.queue.item('alpha', held.accepted.seq)!)
      }
      return undefined
    }
    await h.tick(); await delivered(h)
    expect(released).toBe(true)
    expect(h.textCalls().map(c => c.params.text)).toEqual([...parts, ...h.queue.item('alpha', held.accepted.seq)!.fixed!.parts, 'last'])
    expect(h.records().filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[2, 1], [2, 2], [2, 3], [1, 1], [3, 1]])
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([2, 1, 3])
    expect(h.errors).toEqual([])
    assertNoLeak([h.events, h.calls, h.errors, h.records()])
  })
})

describe('Post Hold delivery', () => {
  const deliveredSeqs = (h: EngineHarness, key = 'alpha') => h.events.flatMap(e => e.type === 'item-delivered' && e.key === key ? [e.seq] : [])
  const typedSeqs = (h: EngineHarness) => h.records().flatMap(r => r.kind === 'sent' || r.kind === 'delivered' ? [r.seq] : [])
  // Later work from every source: another channel, a DM, cron and /interject.
  async function laterSources(h: EngineHarness) {
    const inputs = [
      slackInput({ channel: THREAD_CHANNELS.secondary, key: { chat_id: THREAD_CHANNELS.secondary, ts: THREAD_ROOTS.third }, ts: THREAD_ROOTS.third, text: 'other channel' }),
      slackInput({ channel: 'D0TEST001', channel_type: 'im', via: 'dm', key: { chat_id: 'D0TEST001', ts: THREAD_ROOTS.third }, ts: THREAD_ROOTS.third, text: 'direct message' }),
      injectedInput({ source: 'cron', sender: 'cron', text: 'cron prompt' }),
      injectedInput({ text: 'interjected prompt' }),
    ]
    const seqs: number[] = []
    for (const input of inputs) {
      const result = await h.queue.accept('alpha', input)
      if (result.status !== 'accepted') throw new Error('later fixture acceptance failed')
      seqs.push(result.seq)
    }
    await h.preparation.recover()
    return seqs
  }

  test.each(['released', 'withdrawn', 'parked'] as const)('blocks every later source and nothing else until it is %s, then the wake delivers with no new traffic', async (outcome: HoldOutcome) => {
    const h = await harness({ keys: ['alpha', 'beta'] })
    await h.accept('earlier'); await h.tick(); await delivered(h)
    const held = await hold(h, THREAD_ROOTS.secondary, 'alpha', unknownRootPostHold), seq = held.accepted.seq
    const later = await laterSources(h)
    await h.accept('independent beta', 'beta')
    const keys = h.keyCalls().length
    await h.tick(); await h.tick('beta')
    await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
    // However many ticks run, nothing is sent or typed for the hold or behind it.
    // Preparation has fixed the later items' text, but never the held item's.
    expect(h.keyCalls()).toHaveLength(keys)
    expect(typedSeqs(h)).toEqual([1, 1])
    expect(h.queue.item('alpha', seq)!.fixed).toBeUndefined()
    for (const s of later) expect(h.queue.item('alpha', s)!.fixed).toBeDefined()
    expect(h.queue.openCount('alpha')).toBe(later.length)
    expect(h.engine.running('alpha')).toBe(false)
    expect(h.engine.status('alpha')).toBeUndefined()
    expect(h.events.filter(e => e.type === 'waiting' && e.key === 'alpha')).toEqual([])
    // Another persona keeps delivering while this one is blocked.
    expect(deliveredSeqs(h, 'beta')).toEqual([1])

    await h.queue.resolveHolds('alpha', [{ seq, outcome, at: h.clock.now() }])
    await h.advance(DELIVERY_STUCK_AFTER_MS)
    expect(deliveredSeqs(h)).toEqual([1]) // A saved resolution alone sends nothing; the server wakes the engine.
    if (outcome === 'released') await h.preparation.recover()
    h.engine.wake('alpha')
    await delivered(h)
    expect(deliveredSeqs(h)).toEqual(outcome === 'released' ? [1, seq, ...later] : [1, ...later])
    expect(h.textCalls().map(c => c.params.text)).toEqual(deliveredSeqs(h).flatMap(s => h.queue.item('alpha', s)!.fixed!.parts))
    if (outcome === 'withdrawn') expect(h.queue.item('alpha', seq)!.fixed).toBeUndefined()
    if (outcome === 'parked') {
      // Parked, it is a Memory Hold: later items passed it, and it is delivered once released.
      expect(h.queue.item('alpha', seq)!.hold).toMatchObject({ kind: 'memory', state: 'unresolved' })
      await h.queue.resolveHolds('alpha', [{ seq, outcome: 'released', at: h.clock.now() }])
      await h.preparation.recover()
      h.engine.wake('alpha')
      await delivered(h)
      expect(deliveredSeqs(h)).toEqual([1, ...later, seq])
    }
    expect(h.errors).toEqual([])
    assertNoLeak([h.events, h.calls, h.errors, h.records(), h.records('beta')])
  })

  test('an item in flight when a Post Hold is stored finishes alone; nothing behind the hold is typed', async () => {
    const h = await harness(), parts = ['in flight one', 'in flight two']
    await h.accept('multipart', 'alpha', parts)
    let stored = false
    h.p().keyHook = async params => {
      if (!stored && params.no_enter) {
        stored = true
        await hold(h, THREAD_ROOTS.secondary, 'alpha', postHold)
        await h.accept('behind the hold')
      }
      return undefined
    }
    await h.tick()
    await h.until(() => h.queue.item('alpha', 1)?.delivered === true)
    await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(stored).toBe(true)
    expect(h.textCalls().map(c => c.params.text)).toEqual(parts)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2]])
    expect(typedSeqs(h).filter(s => s !== 1)).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.engine.running('alpha')).toBe(false)
    expect(h.errors).toEqual([])
  })

  test('a Memory Hold ahead of a Post Hold is passed, and selection stops at the Post Hold', async () => {
    const h = await harness()
    const memory = await hold(h)
    await h.accept('between')
    await hold(h, THREAD_ROOTS.third, 'alpha', postHold)
    await h.accept('behind')
    await h.tick(); await h.until(() => h.queue.item('alpha', 2)?.delivered === true)
    await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(deliveredSeqs(h)).toEqual([2])
    expect(h.engine.running('alpha')).toBe(false)
    // The released Memory Hold is delivered at its position, still not past the Post Hold.
    await h.queue.resolveHolds('alpha', [{ seq: memory.accepted.seq, outcome: 'released', at: h.clock.now() }])
    await h.preparation.recover()
    h.engine.wake('alpha')
    await h.until(() => h.queue.item('alpha', 1)?.delivered === true)
    await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
    expect(deliveredSeqs(h)).toEqual([2, 1])
    expect(h.textCalls().map(c => c.params.text)).toEqual([...h.queue.item('alpha', 2)!.fixed!.parts, ...h.queue.item('alpha', 1)!.fixed!.parts])
    expect(typedSeqs(h).filter(s => s > 2)).toEqual([])
    expect(h.errors).toEqual([])
  })
})
async function drainTimers(h: EngineHarness) {
  for (let turns = 0; h.engine.running('alpha') && turns < 1000; turns++) {
    await new Promise<void>(resolve => setImmediate(resolve))
    await h.clock.runNext()
  }
  expect(h.queue.openCount('alpha')).toBe(0)
  expect(h.engine.running('alpha')).toBe(false)
}

// Run main()'s actual callback without starting the server. A copied callback
// would miss a regression in the production ownership handoff.
const engineWiring = onlyCallArguments(
  stripComments(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8')), 'createDeliveryEngines',
)
const absentRecoveryProperty = engineWiring.match(/\brecoverAbsent\s*:/g)
if (absentRecoveryProperty?.length !== 1) throw new Error('server delivery engine must have one recoverAbsent callback')
const absentRecoveryStart = engineWiring.indexOf(absentRecoveryProperty[0]!) + absentRecoveryProperty[0]!.length
const absentRecoveryExpression = engineWiring.slice(absentRecoveryStart, balancedAfter(engineWiring, absentRecoveryStart, '{', '}')[1] + 1)
const bindAbsentRecovery = new Function(
  'deliveryLifecycle', 'retryTimers', 'UNAVAILABLE_RETRY_RUN_NOW_RAN', 'UNAVAILABLE_RETRY_RUN_NOW_ARMED',
  'UNAVAILABLE_RETRY_RUN_NOW_RUNNING', 'UNAVAILABLE_RETRY_RUN_NOW_CLOSED',
  `return (${absentRecoveryExpression})`,
) as (
  lifecycle: Pick<ReturnType<typeof createDeliveryLifecycle>, 'active'>,
  retryTimers: Pick<UnavailableRetryController, 'runNow'>,
  ...results: UnavailableRetryRunNowResult[]
) => (key: string) => boolean
function productionAbsentRecovery(
  lifecycle: Pick<ReturnType<typeof createDeliveryLifecycle>, 'active'>,
  retryTimers: Pick<UnavailableRetryController, 'runNow'>,
) {
  return bindAbsentRecovery(lifecycle, retryTimers, UNAVAILABLE_RETRY_RUN_NOW_RAN, UNAVAILABLE_RETRY_RUN_NOW_ARMED,
    UNAVAILABLE_RETRY_RUN_NOW_RUNNING, UNAVAILABLE_RETRY_RUN_NOW_CLOSED)
}

/** Restart with an unconfirmed text attempt and a stale AD waiting row.
 * Only AD's Enter outcome establishes that the old session is gone. */
async function goneRecovery(options: {
  adoption?: 'accepted' | 'refused'
  delay?: number; pending?: boolean; holdKill?: boolean; refusedKills?: number; keyError?: () => Error; recoverAbsent?: boolean
} = {}) {
  const h = makeRecoveryHarness({ personas: [{}], sessionRestartDelay: options.delay ?? 0, harnessNow: true })
  const key = h.keys[0]!, persona = personaOf(h, key)
  const binding = options.adoption && bindHandoff(h, key)
  const mismatch = binding && errResumeFromMismatch(binding.fromAgent)
  const lifecycle = createDeliveryLifecycle({ clock: h.clock })
  setDeliveryLifecycle(lifecycle)
  setDeliveryPersonaLookup(k => k === key ? persona : undefined)
  let queue = await makeQueue(h.stateDir, { now: h.clock.now })
  let path = join(h.stateDir, 'old-session.jsonl')
  writeTranscript(path, [])
  let row = personaRow(h, key, { state: 'waiting', session_id: 'old-session', jsonl_path: path })
  let resumed = false, draft = '', failed = false, restartAsks = 0, handoffs = 0, killAttempts = 0, up = true
  let readError: Error | undefined, statusError: Error | undefined, beforeGet: (() => Promise<void>) | undefined
  let afterKeyError: (() => void) | undefined
  let absent = false, acceptAbsent = true, absentHandoffs = 0
  let releaseKill!: () => void, enteredKill!: () => void
  const heldKill = new Promise<void>(resolve => { releaseKill = resolve })
  const killEntered = new Promise<void>(resolve => { enteredKill = resolve })
  const keys: string[] = [], owners: string[] = [], errors: unknown[] = [], recoveryCalls: string[] = []
  const absentResults: UnavailableRetryRunNowResult[] = []
  const recoverAbsent = productionAbsentRecovery(lifecycle, {
    runNow(...args) {
      const result = h.controller.runNow(...args)
      absentResults.push(result)
      return result
    },
  })
  h.script({
    spawnFn: () => {
      if (!absent) return errInstanceIdCollision()
      absent = false; resumed = true
      path = join(h.stateDir, 'spawned-session.jsonl')
      writeTranscript(path, [])
      row = { ...row, state: 'waiting', session_id: 'spawned-session', jsonl_path: path, launch_started_at: new Date(h.clock.now()).toISOString() }
      return { instance_id: row.instance_id }
    },
    getFn: () => readError ?? (absent ? errSpawnNotFound() : { ...row }),
    statusFn: () => statusError ?? (absent ? errSpawnNotFound() : cannedStatusResult({ state: row.state })),
    sendKeysFn(params) {
      keys.push(params.key ?? params.text ?? '')
      if (!resumed) { failed = true; return options.keyError?.() ?? errTmuxSendKeys() }
      if (params.no_enter) draft = params.text!
      else if (draft) { appendTranscript(path, [promptEntry(draft)]); draft = '' }
      return {}
    },
    async killFn() {
      enteredKill()
      if (options.holdKill) await heldKill
      if (killAttempts++ < (options.refusedKills ?? 0)) return errCallTimeout('kill')
      row = { ...row, state: 'missing' }
      return {}
    },
    resumeFn(params) {
      if (params.resume_from && options.adoption === 'refused') throw mismatch
      if (params.resume_from) {
        path = join(h.stateDir, 'adopted-session.jsonl')
        writeTranscript(path, [])
        row = { ...row, session_id: 'adopted-session', jsonl_path: path }
      }
      resumed = true
      row = { ...row, state: 'waiting', launch_started_at: new Date(h.clock.now()).toISOString() }
      return { instance_id: row.instance_id }
    },
  })
  for (let n = 0; n < 3; n++) {
    const accepted = await queue.accept(key, injectedInput({ text: `message ${n}` }))
    if (accepted.status === 'failed') throw new Error('fixture acceptance failed')
    await queue.append(key, fixedRecord(accepted.seq, [`message ${n}`]))
    if (n === 0) await queue.append(key, sentRecord(accepted.seq, 1, 'text', { part: 1, at: 0, session_id: row.session_id, transcript_path: path, transcript_size: 0 }))
  }
  // Reopen the actual on-disk journal as a new server process would.
  await queue.stop()
  queue = await makeQueue(h.stateDir, { now: h.clock.now })
  const engine = createDeliveryEngines({
    queue, lifecycle, clock: h.clock,
    constants: { ENTER_DELAY_MS: 1, RECEIPT_WAIT_MS: 10, RETYPE_BACKOFF_MS: [10], NOT_NOW_RETRY_MS: [1] },
    clientFor: async () => h.stub.client, instanceId: () => row.instance_id,
    call: async (_key, verb, client, run) => {
      if (verb === 'get') { recoveryCalls.push('get'); await beforeGet?.() }
      return run(client)
    },
    persona: () => ({ cwd: persona.working_directory }), isUp: () => up,
    isLatched: () => h.latch.isLatched(key), isHeld: () => h.sequenceRunning(key), isConnected: () => resumed,
    prepare: async () => {}, onRow: applyDeliveryOwnRowRead,
    onKeyError: async (...args) => { await handleDeliveryKeyError(...args); afterKeyError?.() },
    isRestartPendingOrActive: () => options.pending ?? false, scheduleRestart: () => { restartAsks++ },
    recoverGone: (...args) => { recoveryCalls.push('handoff'); handoffs++; owners.push(lifecycle.owner(key)); return recoverDeliveryGone(...args) },
    recoverAbsent: options.recoverAbsent ? key => {
      recoveryCalls.push('absent-handoff'); absentHandoffs++
      return acceptAbsent && recoverAbsent(key)
    } : undefined,
    reconnect: async () => {}, onError: (_key, error) => errors.push(error),
  })
  return {
    h, key, queue, engine, lifecycle, keys, owners, errors, recoveryCalls, absentResults, killEntered, releaseKill,
    binding, mismatch, transcript: () => path,
    failed: () => failed, resumed: () => resumed, restarts: () => restartAsks, handoffs: () => handoffs,
    absentHandoffs: () => absentHandoffs,
    setAbsent(value: boolean) { absent = value },
    acceptAbsent(value: boolean) { acceptAbsent = value },
    replaceWithHealthyRow() {
      absent = false; resumed = true
      path = join(h.stateDir, 'replacement-session.jsonl')
      writeTranscript(path, [])
      row = { ...row, session_id: 'replacement-session', jsonl_path: path, launch_started_at: new Date(h.clock.now() + 1).toISOString() }
      h.setConnected(key, true)
    },
    afterKeyError: (hook: () => void) => { afterKeyError = hook },
    setUp(value: boolean) { up = value; h.setUp(key, value) },
    changeRow(patch: Partial<typeof row>) { row = { ...row, ...patch } },
    failReads(error?: Error) { readError = error },
    failStatusReads(error?: Error) { statusError = error },
    beforeGet(hook?: () => Promise<void>) { beforeGet = hook },
    async advance() { await h.clock.advance(1000); await engine.tick(key) },
    async failRecoveryEnter() {
      expect((await h.launch(key)).action).toBe('retrying')
      for (let n = 0; n < 100 && !failed; n++) await this.advance()
      expect(failed).toBe(true)
      await engine.tick(key)
      expect(keys[0]).toBe('Enter')
    },
    async cleanup() {
      h.shutdown()
      releaseKill()
      await engine.stop()
      await h.driveSequence(h.sequenceSettled(key))
      await queue.stop()
      await lifecycle.stop()
      setDeliveryLifecycle(undefined)
      setDeliveryPersonaLookup(() => undefined)
      try { assertNoLeak(h.captured()); expect(h.clock.pending()).toEqual([]) } finally { h.cleanup() }
    },
  }
}

describe('AD GONE during durable startup recovery', () => {
  test.each([
    ...[0, 60].flatMap(delay => [false, true].map(pending => ({ delay, pending, adoption: undefined }))),
    ...(['accepted', 'refused'] as const).map(adoption => ({ delay: 0, pending: false, adoption })),
  ])(
    'delay=$delay, restart pending=$pending, adoption=$adoption: checked recovery resumes and drains FIFO', async options => {
      const f = await goneRecovery(options)
      try {
        expect(f.queue.openCount(f.key)).toBe(3)
        await f.failRecoveryEnter()
        expect(await f.h.driveSequence(f.h.sequenceSettled(f.key))).toMatchObject({
          kind: LIVE_ROW_OUTCOME_LAUNCHED, launchKind: LIVE_ROW_LAUNCH_RESUME, reason: LIVE_ROW_LAUNCH_REASON_KEEPS_CONVERSATION,
        })
        expect(f.resumed()).toBe(true)
        // Immediate AD waiting recovery can first defer to the launch in flight.
        expect(f.handoffs()).toBe(2)
        expect(f.owners).toEqual(['free', 'free'])
        expect(f.restarts()).toBe(0)
        expect(f.h.stub.calls.killCalls).toHaveLength(1)
        expect(f.h.stub.calls.findMissingCalls).toHaveLength(1)
        expect(f.h.stub.calls.resumeCalls.map(c => c.resume_from)).toEqual(options.adoption === 'refused'
          ? [f.binding!.fromAgent, undefined] : [f.binding?.fromAgent])
        if (f.binding) expectHandoffLines(f.h, options.adoption === 'refused'
          ? handoffFailedLine(f.key, f.binding, describeReportedAdFailure(f.mismatch!), 'adoption-refusal')
          : handoffAcceptedLine(f.key, f.binding))
        else expectHandoffLines(f.h)
        expect(f.h.stub.calls.resumeCalls[0]!.instance_id).toBe(f.h.stub.calls.killCalls[0]!.instance_id)
        expect(f.h.stub.calls.deleteCalls).toEqual([])
        expect(f.h.stub.calls.readPaneCalls).toEqual([])
        for (let n = 0; n < 200 && f.queue.openCount(f.key); n++) await f.advance()
        expect(f.queue.openCount(f.key)).toBe(0)
        // The resumed conversation checks the retained draft with Enter
        // before receipt expiry permits retyping the head.
        expect(f.keys).toEqual(['Enter', 'Enter', 'message 0', 'Enter', 'message 1', 'Enter', 'message 2', 'Enter'])
        const delivered = readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered')
        expect(delivered.map(r => [r.seq, r.receipt.path])).toEqual([1, 2, 3].map(seq => [seq, f.transcript()]))
        assertNoLeak([f.h.captured(), f.errors, delivered])
        expect(f.errors).toEqual([])
      } finally { await f.cleanup() }
    },
  )

  test('shutdown with a checked kill in flight stops the engine without waiting on its detached sequence', async () => {
    const f = await goneRecovery({ holdKill: true })
    try {
      await f.failRecoveryEnter()
      await f.h.driveSequence(f.killEntered)
      expect(f.h.sequenceRunning(f.key)).toBe(true)
      f.h.shutdown()
      await f.engine.stop()
      const count = f.keys.length
      f.releaseKill()
      await f.h.driveSequence(f.h.sequenceSettled(f.key))
      expect(f.keys).toHaveLength(count)
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.queue.openCount(f.key)).toBe(3)
    } finally { await f.cleanup() }
  })

  test('a not-up guard retains GONE without keys until bring-up allows checked recovery', async () => {
    const f = await goneRecovery()
    try {
      f.afterKeyError(() => f.setUp(false))
      await f.failRecoveryEnter()
      const count = f.keys.length
      for (let n = 0; n < 5; n++) await f.advance()
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.keys).toHaveLength(count)
      f.setUp(true)
      await f.advance()
      await f.h.driveSequence(f.h.sequenceSettled(f.key))
      expect(f.h.stub.calls.killCalls).toHaveLength(1)
      expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
      expect(f.restarts()).toBe(0)
    } finally { await f.cleanup() }
  })

  test('a launch changed during GONE classification receives none of the old launch handoff', async () => {
    const f = await goneRecovery()
    try {
      f.afterKeyError(() => f.lifecycle.observeRow(f.key, { state: 'pending' }))
      await f.failRecoveryEnter()
      expect(f.handoffs()).toBe(0)
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.restarts()).toBe(0)
    } finally { await f.cleanup() }
  })

  const retryGone = (f: Awaited<ReturnType<typeof goneRecovery>>, via: 'tick' | 'reconnect') =>
    via === 'tick' ? f.engine.tick(f.key) : f.engine.recoverBeforeReconnect(f.key)

  async function retainGoneThenRemoveRow(f: Awaited<ReturnType<typeof goneRecovery>>) {
    f.afterKeyError(() => f.setUp(false))
    await f.failRecoveryEnter()
    f.setAbsent(true)
    f.setUp(true)
    f.recoveryCalls.length = 0
  }

  async function expectExactFifoAfterAbsentRecovery(f: Awaited<ReturnType<typeof goneRecovery>>) {
    for (let n = 0; n < 200 && f.queue.openCount(f.key); n++) await f.advance()
    expect(f.queue.openCount(f.key)).toBe(0)
    expect(f.keys.filter(k => k !== 'Enter')).toEqual(['message 0', 'message 1', 'message 2'])
    expect(readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1], [2, 1], [3, 1]])
    // Further wakes cannot repeat a persisted receipt or a delivered part.
    const keys = [...f.keys]
    for (let n = 0; n < 3; n++) await f.advance()
    expect(f.keys).toEqual(keys)
    expect(readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered')).toHaveLength(3)
  }

  test.each([
    [UNAVAILABLE_RETRY_RUN_NOW_RAN, true],
    [UNAVAILABLE_RETRY_RUN_NOW_ARMED, true],
    [UNAVAILABLE_RETRY_RUN_NOW_RUNNING, false],
    [UNAVAILABLE_RETRY_RUN_NOW_CLOSED, false],
  ] as const)('server absent callback reports ownership correctly for %s', (result, accepted) => {
    const calls: unknown[][] = []
    const recover = productionAbsentRecovery({ active: () => true }, {
      runNow: (...args) => { calls.push(args); return result },
    })
    expect(recover('alpha')).toBe(accepted)
    expect(calls).toEqual([['alpha', { kind: 'delivery-row-absent' }, 'delivery-row-absent']])
  })

  test('server absent callback rejects an inactive persona without asking the retry controller', () => {
    const calls: unknown[][] = []
    const recover = productionAbsentRecovery({ active: () => false }, {
      runNow: (...args) => { calls.push(args); return UNAVAILABLE_RETRY_RUN_NOW_ARMED },
    })
    expect(recover('alpha')).toBe(false)
    expect(calls).toEqual([])
  })

  test.each(['tick', 'reconnect'] as const)('%s retains GONE when an overlapping pending-only retry stops on an older waiting result', async via => {
    const f = await goneRecovery({ recoverAbsent: true })
    let release!: () => void, entered!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const observedWaiting = new Promise<void>(resolve => { entered = resolve })
    try {
      await retainGoneThenRemoveRow(f)
      f.setAbsent(false)
      // Let the real pending-only action observe AD waiting, then delay its
      // result reaching the controller until the engine has observed absence.
      f.h.setAction(async (key, attempt) => {
        const outcome = await f.h.fullModeAction(key, attempt)
        expect(attempt.mode).toBe(UNAVAILABLE_RETRY_MODE_PENDING_ONLY)
        expect(outcome).toEqual({ kind: 'stop', reason: UNAVAILABLE_RETRY_STOP_ROW_LIVE, row: 'waiting', yieldsToFullMode: true })
        entered()
        await held
        return outcome
      })
      f.h.controller.armPendingOnly(f.key)
      expect(f.h.controller.runNow(f.key, { kind: 'pending-row' }, 'pending-row')).toBe(UNAVAILABLE_RETRY_RUN_NOW_RAN)
      await observedWaiting
      f.setAbsent(true)
      await retryGone(f, via)
      expect(f.absentResults).toEqual([UNAVAILABLE_RETRY_RUN_NOW_RUNNING])
      expect(f.queue.openCount(f.key)).toBe(3)
      expect(f.keys).toEqual(['Enter'])
      release()
      await f.h.settle()
      expect(f.h.controller.view(f.key)).toBeUndefined()
      expect(f.resumed()).toBe(false)
      expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
      f.h.setAction(undefined)
      // No clock advance: retained GONE must force the next fresh absence
      // handoff even while the engine's ordinary row cache would still apply.
      await f.engine.tick(f.key)
      await f.h.settle()
      expect(f.absentResults).toEqual([UNAVAILABLE_RETRY_RUN_NOW_RUNNING, UNAVAILABLE_RETRY_RUN_NOW_ARMED])
      expect(f.resumed()).toBe(true)
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.h.stub.calls.readPaneCalls).toEqual([])
      expect(f.restarts()).toBe(0)
      await expectExactFifoAfterAbsentRecovery(f)
    } finally { release(); await f.cleanup() }
  })

  test('an already armed retry accepts absent GONE ownership and drains exact FIFO receipts', async () => {
    const f = await goneRecovery({ recoverAbsent: true })
    try {
      await retainGoneThenRemoveRow(f)
      f.h.controller.arm(f.key, { kind: 'read-error' })
      await f.engine.tick(f.key)
      await f.h.settle()
      expect(f.absentResults).toEqual([UNAVAILABLE_RETRY_RUN_NOW_RAN])
      expect(f.resumed()).toBe(true)
      await expectExactFifoAfterAbsentRecovery(f)
      expect(f.absentHandoffs()).toBe(1)
    } finally { await f.cleanup() }
  })

  test('a closed retry controller leaves absent GONE retryable without keys or queue loss', async () => {
    const f = await goneRecovery({ recoverAbsent: true })
    try {
      await retainGoneThenRemoveRow(f)
      f.h.controller.close('test shutdown')
      await f.engine.tick(f.key)
      await f.engine.tick(f.key)
      expect(f.absentResults).toEqual([UNAVAILABLE_RETRY_RUN_NOW_CLOSED, UNAVAILABLE_RETRY_RUN_NOW_CLOSED])
      expect(f.h.attempts).toEqual([])
      expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.keys).toEqual(['Enter'])
      expect(f.queue.openCount(f.key)).toBe(3)
      expect(readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered')).toEqual([])
    } finally { await f.cleanup() }
  })

  test.each(['tick', 'reconnect'] as const)('%s transfers permanently absent GONE to real retry recovery with delay=0 and drains exact FIFO receipts', async via => {
    const f = await goneRecovery({ delay: 0, recoverAbsent: true })
    try {
      await retainGoneThenRemoveRow(f)
      await retryGone(f, via)
      await f.h.settle()
      expect(f.recoveryCalls.slice(0, 2)).toEqual(['get', 'absent-handoff'])
      expect(f.absentHandoffs()).toBe(1)
      expect(f.handoffs()).toBe(0)
      expect(f.h.attempts.some(a => a.causes.includes('delivery-row-absent'))).toBe(true)
      expect(f.resumed()).toBe(true)
      expect(f.h.stub.calls.spawnCalls).toHaveLength(2) // original collision, then absent-row spawn
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.h.stub.calls.deleteCalls).toEqual([])
      expect(f.h.stub.calls.readPaneCalls).toEqual([])
      expect(f.restarts()).toBe(0)
      await expectExactFifoAfterAbsentRecovery(f)
      expect(f.absentHandoffs()).toBe(1)
    } finally { await f.cleanup() }
  })

  test('a healthy replacement appearing after absent transfer is re-read by the retry owner without a stale kill', async () => {
    const f = await goneRecovery({ recoverAbsent: true })
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    try {
      await retainGoneThenRemoveRow(f)
      f.h.setAction(async (key, attempt) => { await held; return f.h.fullModeAction(key, attempt) })
      await f.engine.tick(f.key)
      expect(f.absentHandoffs()).toBe(1)
      expect(f.queue.openCount(f.key)).toBe(3)
      expect(f.keys).toEqual(['Enter'])
      f.replaceWithHealthyRow()
      release()
      await f.h.settle()
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      await expectExactFifoAfterAbsentRecovery(f)
    } finally { release(); await f.cleanup() }
  })

  test('a rejected absent transfer keeps GONE retryable without queue loss or keys', async () => {
    const f = await goneRecovery({ recoverAbsent: true })
    try {
      await retainGoneThenRemoveRow(f)
      f.acceptAbsent(false)
      await f.engine.tick(f.key)
      expect(f.absentHandoffs()).toBe(1)
      expect(f.h.attempts).toEqual([])
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.keys).toEqual(['Enter'])
      expect(f.queue.openCount(f.key)).toBe(3)
      expect(readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered')).toEqual([])
      f.acceptAbsent(true)
      await f.engine.tick(f.key) // same clock: force a fresh absence read
      await f.h.settle()
      expect(f.absentHandoffs()).toBe(2)
      expect(f.resumed()).toBe(true)
      await expectExactFifoAfterAbsentRecovery(f)
    } finally { await f.cleanup() }
  })

  test('accepted absent recovery preserves the real retry backoff after an AD status refusal', async () => {
    const f = await goneRecovery({ recoverAbsent: true })
    try {
      await retainGoneThenRemoveRow(f)
      f.failStatusReads(errCallTimeout('status'))
      await f.engine.tick(f.key)
      await f.h.settle()
      expect(f.absentHandoffs()).toBe(1)
      expect(f.h.attempts).toHaveLength(1)
      const retry = f.h.controller.view(f.key)!
      expect(retry.dueAt).toBeGreaterThan(f.h.clock.now())
      expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
      expect(f.keys).toEqual(['Enter'])
      expect(f.queue.openCount(f.key)).toBe(3)
      for (let n = 0; n < 3; n++) await f.engine.tick(f.key)
      expect(f.h.controller.view(f.key)).toEqual(retry)
      expect(f.h.attempts).toHaveLength(1)
      expect(f.absentHandoffs()).toBe(1)
      f.failStatusReads()
      expect(await retryNow(f.h, f.key)).toBe(retry.dueAt!)
      expect(f.resumed()).toBe(true)
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      await expectExactFifoAfterAbsentRecovery(f)
    } finally { await f.cleanup() }
  })

  test.each(['not up', 'new launch'] as const)('absence read rechecks %s before transferring retained GONE', async guard => {
    const f = await goneRecovery({ recoverAbsent: true })
    try {
      await retainGoneThenRemoveRow(f)
      f.beforeGet(async () => {
        if (guard === 'not up') f.setUp(false)
        else f.lifecycle.observeRow(f.key, { state: 'pending' })
      })
      await f.engine.tick(f.key)
      expect(f.absentHandoffs()).toBe(0)
      expect(f.h.attempts).toEqual([])
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
      expect(f.keys).toEqual(['Enter'])
      expect(f.queue.openCount(f.key)).toBe(3)
      expect(readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered')).toEqual([])
      if (guard === 'not up') {
        f.beforeGet()
        f.setUp(true)
        await f.engine.tick(f.key)
        await f.h.settle()
        expect(f.absentHandoffs()).toBe(1)
        await expectExactFifoAfterAbsentRecovery(f)
      }
    } finally { await f.cleanup() }
  })

  test.each((['tick', 'reconnect'] as const).flatMap(via =>
    (['session', 'launch timestamp'] as const).map(identity => [via, identity] as const),
  ))('%s freshly rejects retained GONE after an unannounced AD %s change', async (via, identity) => {
    const f = await goneRecovery()
    try {
      f.afterKeyError(() => f.setUp(false))
      await f.failRecoveryEnter()
      expect(f.handoffs()).toBe(0)
      const keys = f.keys.length
      // No lifecycle notification: the next get is the only way to learn
      // that another process replaced the launch while bring-up held it.
      f.changeRow(identity === 'session' ? { session_id: 'replacement-session' }
        : { launch_started_at: new Date(f.h.clock.now() + 1).toISOString() })
      f.setUp(true)
      f.recoveryCalls.length = 0
      await retryGone(f, via)
      expect(f.recoveryCalls[0]).toBe('get')
      expect(f.handoffs()).toBe(0)
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.keys.slice(keys)).toEqual(identity === 'session' ? ['Enter'] : [])
      expect(f.queue.openCount(f.key)).toBe(3)
      expect(readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered')).toEqual([])
    } finally { await f.cleanup() }
  })

  test.each((['tick', 'reconnect'] as const).flatMap(via => [
    [via, 'unreadable', () => errCallTimeout('get')],
    [via, 'absent', () => errSpawnNotFound()],
  ] as const))('%s retains GONE and queued work while the fresh AD row is %s', async (via, _label, makeError) => {
    const f = await goneRecovery()
    try {
      f.afterKeyError(() => f.setUp(false))
      await f.failRecoveryEnter()
      const keys = f.keys.length, error = makeError()
      f.failReads(error)
      f.setUp(true)
      f.recoveryCalls.length = 0
      await retryGone(f, via)
      expect(f.recoveryCalls[0]).toBe('get')
      expect(f.handoffs()).toBe(0)
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.keys).toHaveLength(keys)
      expect(f.queue.openCount(f.key)).toBe(3)
      expect(readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered')).toEqual([])
      expect(f.errors.length).toBeGreaterThan(0)
      expect(f.errors.every(e => e === error)).toBe(true)
      // Absence is AD relaunch evidence; a healthy replacement must not
      // inherit the old failed key. A refused read supplies no such evidence.
      f.failReads()
      if (_label === 'absent') f.replaceWithHealthyRow()
      f.recoveryCalls.length = 0
      await retryGone(f, via)
      expect(f.recoveryCalls[0]).toBe('get')
      if (_label === 'absent') {
        expect(f.handoffs()).toBe(0)
        expect(f.h.stub.calls.killCalls).toEqual([])
        expect(f.h.stub.calls.resumeCalls).toEqual([])
      } else {
        expect(f.recoveryCalls).toContain('handoff')
        await f.h.driveSequence(f.h.sequenceSettled(f.key))
        expect(f.handoffs()).toBe(1)
        expect(f.h.stub.calls.killCalls).toHaveLength(1)
        expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
      }
      expect(f.resumed()).toBe(true)
      for (let n = 0; n < 200 && f.queue.openCount(f.key); n++) await f.advance()
      expect(f.queue.openCount(f.key)).toBe(0)
    } finally { await f.cleanup() }
  })

  test.each(['tick', 'reconnect'] as const)('%s rechecks a not-up guard changed during the fresh GONE get', async via => {
    const f = await goneRecovery()
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let entered!: () => void
    const reading = new Promise<void>(resolve => { entered = resolve })
    try {
      f.afterKeyError(() => f.setUp(false))
      await f.failRecoveryEnter()
      f.setUp(true)
      f.beforeGet(() => { entered(); return held })
      f.recoveryCalls.length = 0
      const retry = retryGone(f, via)
      await reading
      f.setUp(false)
      release()
      await retry
      expect(f.recoveryCalls).toEqual(['get'])
      expect(f.handoffs()).toBe(0)
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.keys).toEqual(['Enter'])
      expect(f.queue.openCount(f.key)).toBe(3)
      f.beforeGet()
      f.setUp(true)
      f.recoveryCalls.length = 0
      await retryGone(f, via)
      expect(f.recoveryCalls[0]).toBe('get')
      expect(f.recoveryCalls).toContain('handoff')
      await f.h.driveSequence(f.h.sequenceSettled(f.key))
      expect(f.resumed()).toBe(true)
    } finally { release(); await f.cleanup() }
  })

  test('reconnect defers to an in-flight GONE refresh without another read or handoff', async () => {
    const f = await goneRecovery()
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let entered!: () => void
    const reading = new Promise<void>(resolve => { entered = resolve })
    try {
      f.afterKeyError(() => f.setUp(false))
      await f.failRecoveryEnter()
      f.setUp(true)
      f.beforeGet(() => { entered(); return held })
      f.recoveryCalls.length = 0
      const tick = f.engine.tick(f.key)
      await reading
      expect(await f.engine.recoverBeforeReconnect(f.key)).toBe(false)
      expect(f.recoveryCalls).toEqual(['get'])
      expect(f.handoffs()).toBe(0)
      release()
      await tick
      expect(f.recoveryCalls[0]).toBe('get')
      expect(f.recoveryCalls).toContain('handoff')
      await f.h.driveSequence(f.h.sequenceSettled(f.key))
      expect(f.handoffs()).toBe(1)
      expect(f.h.stub.calls.killCalls).toHaveLength(1)
      expect(f.resumed()).toBe(true)
    } finally { release(); await f.cleanup() }
  })

  test('exhausted checked kills retain the ordinary retry owner, whose later retry resumes recovery', async () => {
    const f = await goneRecovery({ refusedKills: KILL_RETRY_TRIES })
    try {
      await f.failRecoveryEnter()
      await f.h.driveSequence(f.h.sequenceSettled(f.key))
      expect(f.resumed()).toBe(false)
      expect(f.h.stub.calls.killCalls).toHaveLength(KILL_RETRY_TRIES)
      expect(f.h.controller.isArmed(f.key)).toBe(true)
      expect(f.lifecycle.deferred(f.key)).toBeUndefined()
      const count = f.keys.length
      for (let n = 0; n < 5; n++) await f.advance()
      expect(f.keys).toHaveLength(count)
      expect(f.handoffs()).toBe(2)
      await retryNow(f.h, f.key)
      await f.h.driveSequence(f.h.sequenceSettled(f.key))
      expect(f.resumed()).toBe(true)
      expect(f.handoffs()).toBe(3)
      expect(f.h.stub.calls.killCalls).toHaveLength(KILL_RETRY_TRIES + 1)
      expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
      expect(f.restarts()).toBe(0)
    } finally { await f.cleanup() }
  })

  test.each([
    ['UNAVAILABLE', () => errCallTimeout('send-keys')],
    ['dialog refusal', () => errDialogMaybeOpen()],
    ['relay refusal', () => errSendKeysWhileRelayed()],
  ] as const)('%s during recovery Enter retains the queue without a death handoff', async (_label, keyError) => {
    const f = await goneRecovery({ keyError })
    try {
      await f.failRecoveryEnter()
      for (let n = 0; n < 5; n++) await f.advance()
      expect(f.handoffs()).toBe(0)
      expect(f.h.stub.calls.killCalls).toEqual([])
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.restarts()).toBe(0)
      expect(f.queue.openCount(f.key)).toBe(3)
      expect(readQueue(f.h.stateDir, f.key).filter(r => r.kind === 'delivered')).toEqual([])
    } finally { await f.cleanup() }
  })
})

describe('durable FIFO and send sequence', () => {
  test.each((['claude', 'codex'] as const).flatMap(agent =>
    (['lost-enter', 'missing-receipt'] as const).flatMap(fault => [false, true].map(restarted => [agent, fault, restarted] as const))))(
    'one wake recovers running %s / %s after a configured switch (server restart=%s)', async (agent, fault, restarted) => {
    const h = await harness({ configuredAgent: agent, row: { agent, state: 'working' } })
    await h.accept('first'); await h.accept('second')
    const p = h.p()
    expect(runningAgentOf('alpha')).toBeUndefined()
    await h.tick()
    expect(runningAgentOf('alpha')).toBe(agent)
    const beforeSwitch = [...h.calls], session = p.row.session_id
    h.configureAgent(agent === 'claude' ? 'codex' : 'claude')
    expect(h.calls).toEqual(beforeSwitch)
    expect(runningAgentOf('alpha')).toBe(agent)
    if (restarted) {
      await h.restartServer()
      expect(runningAgentOf('alpha')).toBeUndefined()
      expect(h.queue.openCount('alpha')).toBe(2)
    }
    p.row = { ...p.row, state: 'waiting' }
    if (fault === 'lost-enter') p.lostEnters = 1
    else {
      let enters = 0
      p.keyHook = params => { if (params.key === 'Enter') p.autoReceipt = ++enters > 1; return undefined }
    }
    h.engine.wake('alpha')
    // Drive only the injected timers. Yield the real file writer's pending
    // I/O without calling tick, advance, until or another wake on the harness.
    for (let turns = 0; h.queue.openCount('alpha') > 0 && turns < 1000; turns++) {
      await new Promise<void>(resolve => setImmediate(resolve))
      await h.clock.runNext()
    }
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(runningAgentOf('alpha')).toBe(agent)
    expect(p.row.session_id).toBe(session)
    expect(h.restarts).toEqual([])
    expect(h.calls.every(c => c.verb === 'get' || c.verb === 'send-keys')).toBe(true)
    expect(h.errors).toEqual([])
    expect(h.events.filter(e => e.type === 'delivered').map(e => e.seq)).toEqual([1, 2])
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(fault === 'lost-enter'
      ? ['first', 'Enter', 'Enter', 'second', 'Enter']
      : ['first', 'Enter', 'Enter', 'first', 'Enter', 'second', 'Enter'])
    const records = h.records()
    expect(records.filter(r => r.kind === 'sent').map(r => 'send_kind' in r && r.send_kind)).toEqual(fault === 'lost-enter' ? ['text', 'enter', 'text'] : ['text', 'enter', 'retype', 'text'])
    expect(records.filter(r => r.kind === 'sent' || r.kind === 'delivered').map(r => [r.kind, r.seq])).toEqual([
      ['sent', 1], ['sent', 1], ...(fault === 'missing-receipt' ? [['sent' as const, 1]] : []), ['delivered', 1], ['sent', 2], ['delivered', 2],
    ])
    if (agent === 'codex') {
      const transcript = readFileSync(p.path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      expect(transcript.filter(record => record.type === 'response_item')).toEqual([codexPromptEntry('first'), codexPromptEntry('second')])
    }
    const calls = h.calls.length
    await h.clock.advance(RECEIPT_WAIT_MS)
    expect(h.calls).toHaveLength(calls)
    expect(h.clock.pending()).toEqual([])
    assertNoLeak([h.calls, h.events, h.errors, records])
  })

  test('30 items, multipart, retries, server reload and bot restart retain strict one-in-flight order', async () => {
    const h = await harness()
    const expected: string[] = []
    for (let n = 0; n < 30; n++) {
      const parts = n === 4 ? [`part ${n}/1`, `part ${n}/2`] : [`message ${n}`]
      expected.push(...parts)
      await h.accept(`message ${n}`, 'alpha', parts)
    }
    const p = h.p(), attempts: string[] = []
    p.keyHook = params => {
      if (params.no_enter) {
        const head = h.queue.items('alpha').find(i => !i.delivered)!
        const pending = head.fixed!.parts.find((_, i) => !head.records.some(r => r.kind === 'delivered' && r.part === i + 1))
        expect(params.text).toBe(pending)
        attempts.push(params.text!)
      }
      return undefined
    }
    p.lostEnters = 1
    await start(h)
    await h.until(() => h.events.filter(e => e.type === 'delivered').length >= 7)
    await h.restartServer()
    h.lifecycle.observeRow('alpha', { state: 'pending', session_id: h.p().row.session_id })
    await delivered(h)
    expect(attempts).toEqual(expected)
    expect(h.events.filter(e => e.type === 'delivered').map(e => [e.seq, e.part])).toEqual(expected.flatMap((_, i) => i < 4 ? [[i + 1, 1]] : i === 4 ? [[5, 1]] : i === 5 ? [[5, 2]] : [[i, 1]]))
    expect(h.queue.items('alpha').every(i => i.delivered)).toBe(true)
  })
  test('AD waiting permits text immediately; Enter remains separate and delayed', async () => {
    const h = await harness()
    await h.accept()
    const before = h.clock.now()
    await h.tick()
    expect(h.textCalls()).toHaveLength(1)
    const text = h.keyCalls()[0]!
    expect(text.at).toBe(before)
    expect(text.params).toEqual({ instance_id: 'cscb_alpha', text: 'message', no_enter: true })
    expect(h.events.filter(e => e.type.startsWith('launch-'))).toEqual([
      { type: 'launch-first-waiting', key: 'alpha', sessionId: h.p().row.session_id, at: before },
    ])
    expect(h.records().filter(r => r.kind === 'sent')).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'sent').every(r => !('launch_id' in r))).toBe(true)
    await h.advance(ENTER_DELAY_MS - 1)
    expect(h.keyCalls()).toHaveLength(1)
    await h.advance(1)
    expect(h.keyCalls()[1]).toMatchObject({ at: text.at + ENTER_DELAY_MS, params: { instance_id: 'cscb_alpha', key: 'Enter' } })
    await delivered(h)
    expect(h.events).toContainEqual({ type: 'delivered', key: 'alpha', seq: 1, part: 1 })
    const count = h.calls.length
    await h.advance(RECEIPT_WAIT_MS)
    expect(h.calls).toHaveLength(count)
  })
  test.each(['working', 'pending'] as const)('a first %s row supplies no readiness; waiting permits delivery with no settle timer', async state => {
    const h = await harness()
    h.p().row.state = state
    await h.accept()
    await h.tick()
    await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(h.textCalls()).toEqual([])
    expect(h.lifecycle.hasWaited('alpha')).toBe(false)
    h.p().row.state = 'waiting'
    await h.until(() => h.textCalls().length === 1)
    const firstWaiting = h.events.find(e => e.type === 'launch-first-waiting')!
    expect(h.textCalls()[0]!.at).toBe(firstWaiting.at)
    expect(h.events.filter(e => e.type === 'waiting').some(e => e.reason === ('launch-settle' as string))).toBe(false)
    await delivered(h)
  })
  test('20 sequential idle-ready messages meet with autonomous timers across empty queues', async () => {
    const h = await harness(), typing: number[] = [], confirmation: number[] = []
    for (let n = 0; n < 20; n++) {
      // A real idle gap, rather than a permanently nonempty batch, exercises
      // retirement of each engine while the native launch stays the same.
      const calls = h.calls.length
      await h.clock.advance(50)
      expect(h.calls).toHaveLength(calls)
      expect(h.clock.pending()).toEqual([])
      expect(h.p().row.state).toBe('waiting')
      expect(h.p().connected).toBe(true)
      expect(h.p().box).toBe('')
      const at = h.clock.now()
      await h.accept(`latency ${n}`)
      h.engine.wake('alpha')
      await drainTimers(h)
      typing.push(h.textCalls()[n]!.at - at)
      confirmation.push(h.clock.now() - at)
    }
    const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1]!
    // contract N2 / these are latency requirements, independent of retry
    // or receipt-wait constants that happen to have similar values.
    expect(p95(typing)).toBeLessThanOrEqual(2000)
    expect(p95(confirmation)).toBeLessThanOrEqual(10000)
    expect(h.events.filter(e => e.type.startsWith('launch-')).map(e => e.type)).toEqual(['launch-first-waiting'])
    expect(h.events.filter(e => e.type === 'delivered').map(e => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
    expect(h.textCalls().map(c => c.params.text)).toEqual(Array.from({ length: 20 }, (_, i) => `latency ${i}`))
    for (const c of h.calls) expect(h.calls.filter(x => x.at > c.at - 10000 && x.at <= c.at).length).toBeLessThanOrEqual(DELIVERY_MAX_AD_CALLS_PER_S * 10)
    const calls = h.calls.length
    await h.clock.advance(RECEIPT_WAIT_MS)
    expect(h.calls).toHaveLength(calls)
    expect(h.clock.pending()).toEqual([])
    expect(h.errors).toEqual([])
  })
  test.each(['pending', 'ended', 'missing', 'session', 'server'] as const)('%s after an empty queue obtains new waiting evidence and delivers immediately', async change => {
    const h = await harness()
    await h.accept('before'); h.engine.wake('alpha'); await drainTimers(h)
    await h.clock.advance(50)
    if (change === 'server') await h.restartServer()
    else if (change === 'session') h.p().row.session_id = 'replacement-session'
    else h.lifecycle.observeRow('alpha', { state: change, session_id: h.p().row.session_id })
    await h.accept('after'); await h.tick()
    const waiting = h.events.filter(e => e.type === 'launch-first-waiting').at(-1)!
    expect(h.events.filter(e => e.type === 'launch-first-waiting')).toHaveLength(2)
    expect(h.textCalls()[1]!.at).toBe(waiting.at)
    await drainTimers(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['before', 'after'])
    expect(h.errors).toEqual([])
  })
  test('a working row after queue retirement keeps its real first-waiting evidence without inventing another', async () => {
    const h = await harness()
    await h.accept('before'); h.engine.wake('alpha'); await drainTimers(h)
    const launchEvents = h.events.filter(e => e.type.startsWith('launch-'))
    await h.clock.advance(50)
    h.p().row.state = 'working'
    const at = h.clock.now()
    await h.accept('while working'); h.engine.wake('alpha')
    await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['before'])
    h.p().row.state = 'waiting'
    await drainTimers(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['before', 'while working'])
    expect(h.textCalls()[1]!.at - at).toBeGreaterThanOrEqual(DELIVERY_ROW_POLL_MS * 2)
    expect(h.events.filter(e => e.type.startsWith('launch-'))).toEqual(launchEvents)
    expect(h.errors).toEqual([])
  })
  test('an intake wake during the text-to-Enter pause keeps delivery ownership until the separate Enter', async () => {
    const h = await harness(); await h.accept()
    let notifyText!: () => void
    const textTyped = new Promise<void>(resolve => { notifyText = resolve })
    h.p().keyHook = params => { if (params.no_enter) notifyText(); return undefined }
    await h.tick()
    // Use only the production timer here, without the harness's explicit laps.
    const advancing = h.clock.flush()
    await textTyped; await advancing; await h.clock.flush()
    expect(h.keyCalls()).toHaveLength(1)
    expect(h.lifecycle.owner('alpha')).toBe('delivery')
    h.engine.wake('alpha') // Another accepted event can wake this same engine.
    await h.clock.advance(1)
    expect(h.lifecycle.owner('alpha')).toBe('delivery')
    await h.advance(ENTER_DELAY_MS - 1)
    expect(h.keyCalls()[1]?.params.key).toBe('Enter')
    await delivered(h)
  })
  test('stuck persona holds its own head while another persona delivers', async () => {
    const h = await harness({ keys: ['alpha', 'beta'] })
    await h.accept('stuck'); await h.accept('later'); await h.accept('other', 'beta')
    h.p().row.state = 'working'
    await h.tick(); await h.tick('beta'); await delivered(h, 'beta')
    expect(h.textCalls()).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.textCalls('beta').map(c => c.params.text)).toEqual(['other'])
    h.p().row.state = 'waiting'
    await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['stuck', 'later'])
  })
  test.each((['claude', 'codex'] as const).flatMap(agent => (['fresh', 'resumed'] as const).flatMap(launch =>
    [false, true].map(restarted => [agent, launch, restarted] as const))))(
    '%s %s delivery discovers a transcript reference published after Enter (server restart=%s)', async (agent, launch, restarted) => {
    let refreshes = 0
    const h = await harness({ configuredAgent: agent === 'claude' ? 'codex' : 'claude', row: { agent },
      refreshTranscript: agent === 'codex' ? async () => { refreshes++; return false } : undefined }), p = h.p()
    const oldPath = join(h.root, 'prior-transcript.jsonl')
    writeTranscript(oldPath, [])
    p.row = { ...p.row, jsonl_path: launch === 'fresh' ? '' : oldPath }
    p.autoReceipt = false
    await h.accept('late transcript reference')
    await h.accept('FIFO successor')
    await start(h)
    await h.advance(ENTER_DELAY_MS)
    expect(h.keyCalls().map(c => c.params.key ?? 'text')).toEqual(['text', 'Enter'])
    expect(h.queue.openCount('alpha')).toBe(2)
    if (restarted) {
      // Reconnect to the still-working session; its saved attempt needs a
      // receipt, and AD has not authorized a recovery Enter or fresh text.
      p.row = { ...p.row, state: 'working' }
      const custody = () => h.queue.items('alpha').map(item => ({ seq: item.accepted.seq, id: item.accepted.item_id,
        fixed: item.fixed, delivered: item.delivered, sends: item.records.filter(r => r.kind === 'sent') }))
      const durable = custody()
      await h.restartServer()
      expect(runningAgentOf('alpha')).toBeUndefined()
      expect(custody()).toEqual(durable)
    }
    const gets = h.calls.filter(c => c.verb === 'get').length
    const nativeEntry = agent === 'codex' ? codexPromptEntry : promptEntry
    const wrongEntry = agent === 'codex' ? promptEntry : codexPromptEntry
    // A plausible native/configured path is not AD's published reference.
    writeTranscript(join(h.root, 'configured-native-transcript.jsonl'), [nativeEntry('late transcript reference')])
    appendTranscript(p.path, [wrongEntry('late transcript reference')])
    // AD publishes the reference later, without changing session or state.
    p.row = { ...p.row, jsonl_path: p.path }
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.calls.filter(c => c.verb === 'get')).toHaveLength(gets + 1)
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.textCalls()).toHaveLength(1)
    expect(h.events.filter(event => event.type === 'delivered')).toEqual([])
    const references = h.events.filter(event => event.type === 'transcript-reference')
    expect(references).toEqual([{
      type: 'transcript-reference', key: 'alpha', instanceId: p.row.instance_id, sessionId: p.row.session_id, path: p.path,
      at: h.calls.filter(c => c.verb === 'get')[gets]!.at,
    }])
    appendTranscript(p.path, [nativeEntry('late transcript reference')])
    p.autoReceipt = true
    p.row = { ...p.row, state: 'waiting' }
    await delivered(h)
    expect(refreshes).toBe(0)
    expect(h.calls.every(c => c.verb === 'get' || c.verb === 'send-keys')).toBe(true)
    expect(h.restarts).toEqual([])
    expect(h.textCalls().map(c => c.params.text)).toEqual(['late transcript reference', 'FIFO successor'])
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([1, 2].map(seq => expect.objectContaining({ seq, receipt: expect.objectContaining({ path: p.path }) })))
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
    assertNoLeak([h.calls, h.events, h.errors, h.records()])
  })

  test.each((['claude', 'codex'] as const).flatMap(agent =>
    (['working', 'waiting'] as const).map(lastRead => [agent, lastRead] as const)))(
    '%s first session binding preserves the delayed receipt wait with last read %s', async (agent, lastRead) => {
    const h = await harness({ row: { agent, session_id: '', jsonl_path: '' } }), p = h.p()
    p.autoReceipt = false
    const parts = ['late binding part one', 'late binding part two']
    await h.accept('multipart late binding', 'alpha', parts)
    await h.accept('binding FIFO successor')
    await start(h); await h.advance(ENTER_DELAY_MS)
    const enteredAt = h.keyCalls()[1]!.at
    await h.advance(RECEIPT_WAIT_MS / 2)
    let bindingReads = 0
    p.row = { ...p.row, session_id: 'published-session', jsonl_path: p.path }
    // Replay fr17: observation and recovery gate say waiting; only the
    // final key guard may say working. Still-waiting also must not press Enter.
    p.getHook = () => { p.row.state = ++bindingReads >= 3 ? lastRead : 'waiting' }
    await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(bindingReads).toBeGreaterThan(0)
    expect(h.clock.now() - enteredAt).toBeLessThan(RECEIPT_WAIT_MS)
    expect(h.records().filter(r => r.kind === 'sent')).toEqual([
      expect.objectContaining({ seq: 1, part: 1, send_kind: 'text', attempt: 1 }),
    ])
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual([parts[0], 'Enter'])
    expect(h.queue.openCount('alpha')).toBe(2)
    appendTranscript(p.path, [(agent === 'codex' ? codexPromptEntry : promptEntry)(parts[0]!)])
    p.getHook = undefined; p.row.state = 'waiting'; p.autoReceipt = true
    await delivered(h)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual([
      parts[0], 'Enter', parts[1], 'Enter', 'binding FIFO successor', 'Enter',
    ])
    expect(h.records().filter(r => r.kind === 'sent')).toEqual([
      [1, 1, 1], [1, 2, 2], [2, 1, 1],
    ].map(([seq, part, attempt]) => expect.objectContaining({ seq, part, send_kind: 'text', attempt })))
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(3)
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
    expect(h.restarts).toEqual([]); expect(h.errors).toEqual([])
    assertNoLeak([h.calls, h.events, h.errors, h.records()])
  })

  test.each(['claude', 'codex'] as const)('%s first session binding retains the ordinary no-receipt recovery deadline', async agent => {
    const h = await harness({ row: { agent, session_id: '', jsonl_path: '' } }), p = h.p()
    p.autoReceipt = false
    await h.accept('missing late receipt'); await start(h); await h.advance(ENTER_DELAY_MS)
    const enteredAt = h.keyCalls()[1]!.at
    await h.advance(RECEIPT_WAIT_MS / 2)
    p.row = { ...p.row, session_id: 'published-session', jsonl_path: p.path }
    await h.advance(RECEIPT_WAIT_MS / 2 - 1)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['missing late receipt', 'Enter'])
    await h.until(() => h.keyCalls().length === 3)
    expect(h.keyCalls()[2]!.params.key).toBe('Enter')
    expect(h.keyCalls()[2]!.at - enteredAt).toBeGreaterThanOrEqual(RECEIPT_WAIT_MS)
    expect(h.keyCalls()[2]!.at - enteredAt).toBeLessThan(RECEIPT_WAIT_MS + DELIVERY_ROW_POLL_MS * 2)
    expect(h.records().filter(r => r.kind === 'sent')).toEqual([
      expect.objectContaining({ send_kind: 'text' }), expect.objectContaining({ send_kind: 'enter' }),
    ])
    await h.until(() => h.textCalls().length === 2)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['missing late receipt', 'Enter', 'Enter', 'missing late receipt'])
    expect(h.keyCalls()[3]!.at - h.keyCalls()[2]!.at).toBeGreaterThanOrEqual(RETYPE_BACKOFF_MS[0]!)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.restarts).toEqual([]); expect(h.errors).toEqual([])
    assertNoLeak([h.calls, h.events, h.errors, h.records()])
  })

  test.each(['claude', 'codex'] as const)('%s first session binding preserves a working receipt extension', async agent => {
    const h = await harness({ row: { agent, session_id: '', jsonl_path: '' } }), p = h.p()
    p.autoReceipt = false
    await h.accept('working through binding'); await start(h); await h.advance(ENTER_DELAY_MS)
    p.row.state = 'working'
    await h.advance(DELIVERY_ROW_POLL_MS)
    p.row = { ...p.row, session_id: 'published-session', jsonl_path: p.path }
    await h.advance(RECEIPT_WAIT_MS * 2)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['working through binding', 'Enter'])
    p.row.state = 'waiting'
    await h.advance(DELIVERY_ROW_POLL_MS)
    const waitingAt = h.clock.now()
    await h.advance(RECEIPT_WAIT_MS - DELIVERY_ROW_POLL_MS - 1)
    expect(h.records().filter(r => r.kind === 'sent')).toHaveLength(1)
    await h.until(() => h.keyCalls().length === 3)
    expect(h.keyCalls()[2]!.params.key).toBe('Enter')
    expect(h.keyCalls()[2]!.at - waitingAt).toBeGreaterThanOrEqual(RECEIPT_WAIT_MS - DELIVERY_ROW_POLL_MS)
    expect(h.keyCalls()[2]!.at - waitingAt).toBeLessThan(RECEIPT_WAIT_MS + DELIVERY_ROW_POLL_MS)
    expect(h.errors).toEqual([])
    assertNoLeak([h.calls, h.events, h.errors, h.records()])
  })

  test('a shared first binding ahead of the engine row cache retains receipt custody', async () => {
    const h = await harness({ row: { agent: 'codex', session_id: '', jsonl_path: '' } }), p = h.p()
    p.autoReceipt = false
    await h.accept('shared first binding'); await start(h); await h.advance(ENTER_DELAY_MS)
    const bound = { ...p.row, session_id: 'published-session', jsonl_path: p.path }
    h.lifecycle.observeRow('alpha', bound)
    await h.advance(1) // engine still has its own cached empty-session reading
    expect(h.keyCalls()).toHaveLength(2)
    p.row = bound
    await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(h.records().filter(r => r.kind === 'sent')).toHaveLength(1)
    expect(h.keyCalls()).toHaveLength(2)
    appendTranscript(p.path, [codexPromptEntry('shared first binding')])
    await delivered(h)
    expect(h.records().filter(r => r.kind === 'sent')).toHaveLength(1)
    expect(h.keyCalls()).toHaveLength(2)
    expect(h.errors).toEqual([])
  })

  test.each(['nonempty-session', 'pending-launch', 'changed-start'] as const)(
    'real replacement %s still resets receipt recovery after an early session change', async replacement => {
    const h = await harness({ row: { session_id: replacement === 'nonempty-session' ? 'old-session' : '' } }), p = h.p()
    p.autoReceipt = false
    await h.accept('replacement recovery'); await start(h); await h.advance(ENTER_DELAY_MS)
    const enteredAt = h.keyCalls()[1]!.at
    await h.advance(DELIVERY_ROW_POLL_MS)
    if (replacement === 'pending-launch') h.lifecycle.observeRow('alpha', { ...p.row, state: 'pending' })
    p.row = { ...p.row, session_id: 'replacement-session',
      ...(replacement === 'changed-start' ? { started_at: 'replacement-start' } : {}) }
    await h.until(() => h.keyCalls().length === 3)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['replacement recovery', 'Enter', 'Enter'])
    expect(h.keyCalls()[2]!.at - enteredAt).toBeLessThan(RECEIPT_WAIT_MS)
    expect(h.records().filter(r => r.kind === 'sent')).toEqual([
      expect.objectContaining({ send_kind: 'text' }), expect.objectContaining({ send_kind: 'enter' }),
    ])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.errors).toEqual([])
  })

  test.each((['healed', 'late-file', 'refused', 'teardown'] as const).flatMap(outcome => [false, true].map(restarted => [outcome, restarted] as const)))(
    'provisional running Claude/configured Codex: %s uses the shared sweep (server restart=%s)', async (outcome, restarted) => {
    const scope = createDeliveryAdScope()
    const recovery = makeRecoveryHarness({ personas: [{ name: 'alpha', agent: 'codex' }], harnessNow: true, deliveryScope: scope })
    const h = await harness({
      configuredAgent: 'codex', row: { agent: 'claude' },
      refreshTranscript: (key, client, beforeCall, current) => scope.run(key, client as Client, beforeCall, () => refreshDeliveryTranscript(key, current)),
    })
    setDeliveryLifecycle(h.lifecycle)
    const p = h.p()
    p.row = { ...p.row, jsonl_path: '' }
    const sweeps: number[] = []
    const readsAfterSweep: string[] = []
    p.getHook = () => { if (sweeps.length) readsAfterSweep.push(p.row.jsonl_path) }
    h.client('alpha').findMissing = async () => {
      sweeps.push(h.clock.now())
      if (outcome === 'refused') throw errCallTimeout('find-missing')
      if (outcome === 'teardown') void h.engine.forget('alpha')
      if (outcome !== 'late-file' || sweeps.length > 1) p.row = { ...p.row, jsonl_path: p.path }
      return cannedFindMissing()
    }
    try {
      await h.accept('provisional reference')
      if (restarted) {
        p.row.state = 'working'
        await h.tick()
        expect(runningAgentOf('alpha')).toBe('claude')
        await h.restartServer()
        setDeliveryLifecycle(h.lifecycle)
        expect(runningAgentOf('alpha')).toBeUndefined()
        p.row = { ...p.row, state: 'waiting' }
      }
      await start(h)
      expect(runningAgentOf('alpha')).toBe('claude')
      expect(sweeps).toEqual([])
      await h.advance(ENTER_DELAY_MS)
      // Native take-in exists, but get still reports no reference.
      expect(readFileSync(p.path, 'utf8')).toContain('provisional reference')
      expect(sweeps).toHaveLength(1)
      expect(readsAfterSweep).toEqual(outcome === 'refused' || outcome === 'teardown' ? [] : [p.row.jsonl_path])
      if (outcome === 'late-file') {
        await h.advance(DELIVERY_ROW_POLL_MS)
        expect(sweeps).toHaveLength(1) // shared successful sweep is memoized
        await recovery.clock.advanceTo(10000)
        await h.advance(DELIVERY_ROW_POLL_MS)
        expect(sweeps).toHaveLength(2)
      }
      const completes = outcome === 'healed' || outcome === 'late-file'
      expect(h.queue.openCount('alpha')).toBe(completes ? 0 : 1)
      expect(h.events.filter(event => event.type === 'transcript-reference')).toEqual(completes ? [{
        type: 'transcript-reference', key: 'alpha', instanceId: p.row.instance_id, sessionId: p.row.session_id, path: p.path, at: sweeps.at(-1)!,
      }] : [])
      expect(h.keyCalls().map(c => c.params.key ?? 'text')).toEqual(['text', 'Enter'])
      expect(recovery.stub.calls.findMissingCalls).toEqual([]) // isolated delivery client owns the sweep
      assertNoLeak({ calls: h.calls, events: h.events, errors: h.errors, recovery: recovery.captured() })
    } finally { await h.engine.stop(); recovery.cleanup() }
  })

  test.each(['claude', 'codex'] as const)('%s exact receipt at the recorded send path needs no provisional-reference sweep', async agent => {
    let sweeps = 0
    const h = await harness({ row: { agent }, configuredAgent: agent === 'claude' ? 'codex' : 'claude', refreshTranscript: async () => { sweeps++; return false } }), p = h.p()
    p.keyHook = params => {
      if (params.key === 'Enter') p.row = { ...p.row, jsonl_path: '' }
      return undefined
    }
    await h.accept('recorded path survives')
    await start(h)
    await delivered(h)
    expect(sweeps).toBe(0)
    expect(h.textCalls()).toHaveLength(1)
    expect(h.records().find(r => r.kind === 'delivered')).toMatchObject({ receipt: { path: p.path } })
  })

  test('accepted sends never confirm without a transcript record', async () => {
    const h = await harness()
    await h.accept('first'); await h.accept('second')
    h.p().autoReceipt = false
    await start(h); await h.advance(ENTER_DELAY_MS + RECEIPT_WAIT_MS)
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.events.filter(e => e.type === 'delivered')).toEqual([])
    expect(h.textCalls().every(c => c.params.text === 'first')).toBe(true)
    h.p().autoReceipt = true
    await delivered(h)
    expect(h.textCalls().at(-1)?.params.text).toBe('second')
  })

})

describe('Running Agent receipt observations', () => {
  const productionRows: Pick<DeliveryEngineDeps, 'call' | 'onRow'> = {
    call: (key, verb, client, run) => withOutageDetection(key, undefined, verb, c => run(c), { client: client as Client, armsNothing: { personaConfigured: () => true } }),
    onRow: applyDeliveryOwnRowRead,
  }

  test.each(['codex', undefined, 'future-agent'] as const)('refresh reread selects the replacement row profile (%s)', async replacement => {
    let refreshes = 0
    const afterRefresh: string[] = []
    const h = await harness({ configuredAgent: 'codex', row: { agent: 'claude', jsonl_path: '' },
      refreshTranscript: async () => {
        refreshes++
        h.p().row = { ...h.p().row, agent: replacement as GetResult['agent'], state: 'working', session_id: 'replacement-session', jsonl_path: h.p().path }
        return true
      } })
    h.p().autoReceipt = false
    h.p().getHook = () => { if (refreshes) afterRefresh.push(h.p().row.session_id) }
    await h.accept('replacement receipt')
    await h.tick()
    appendTranscript(h.p().path, [codexPromptEntry('replacement receipt')])
    await h.advance(ENTER_DELAY_MS)
    expect(refreshes).toBe(1)
    expect(afterRefresh).toEqual(['replacement-session'])
    expect(runningAgentOf('alpha')).toBe(replacement === 'codex' ? 'codex' : undefined)
    expect(h.queue.openCount('alpha')).toBe(replacement === 'codex' ? 0 : 1)
    if (replacement !== 'codex') {
      expect(h.engine.snapshot('alpha')?.r.readable).toBe(false)
      expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
      h.p().row = { ...h.p().row, agent: 'codex' }
      await h.advance(DELIVERY_ROW_POLL_MS)
    }
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['replacement receipt', 'Enter'])
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
    expect(refreshes).toBe(1)
    expect(h.errors).toEqual([])
  })

  test.each((['claude', 'codex'] as const).flatMap(agent =>
    (['absent', 'empty', 'malformed', 'unsupported'] as const).map(unknown => [agent, unknown] as const)))(
    '%s receipt custody survives an %s Agent and recovers without reusing a credit', async (agent, unknown) => {
    const opens: string[] = [], selected: unknown[] = []
    const reader = createDeliveryReceiptReader({ fs: { ...fs, openSync: (...args: Parameters<typeof fs.openSync>) => { opens.push(String(args[0])); return fs.openSync(...args) } } })
    let refreshes = 0
    const h = await harness({ row: { agent }, configuredAgent: agent === 'claude' ? 'codex' : 'claude',
      receiptReader: () => ({ ...reader, read: (profile, ...args) => { selected.push(profile); return reader.read(profile, ...args) } }),
      refreshTranscript: async () => { refreshes++; return false } })
    const nativeEntry = agent === 'claude' ? promptEntry : codexPromptEntry
    h.p().autoReceipt = false
    await h.accept('identical text'); await h.accept('identical text')
    await h.tick(); await h.advance(ENTER_DELAY_MS)
    appendTranscript(h.p().path, [nativeEntry('identical text')])
    await h.until(() => h.keyCalls().filter(c => c.params.key === 'Enter').length === 2)
    expect(h.queue.item('alpha', 1)?.delivered).toBe(true)
    expect(h.queue.item('alpha', 2)?.delivered).toBe(false)
    const durable = h.records(), keys = [...h.keyCalls()]
    const invalid = unknown === 'absent' ? undefined : unknown === 'empty' ? '' : unknown === 'malformed' ? 17 : fakeToken(BOT_TOKEN_PREFIX, 'unsupported-agent')
    h.p().row = { ...h.p().row, agent: invalid as GetResult['agent'] }
    if (unknown === 'absent') Reflect.deleteProperty(h.p().row, 'agent')
    // The cached old row stays authoritative until the next scheduled get.
    // Count native I/O starting at that new observation, including its read.
    h.p().getHook = () => { opens.length = 0; selected.length = 0 }
    opens.length = 0; selected.length = 0
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(selected.length).toBeGreaterThan(0)
    expect(selected.every(profile => profile === undefined)).toBe(true)
    expect(opens).toEqual([])
    expect(runningAgentOf('alpha')).toBeUndefined()
    expect(h.engine.snapshot('alpha')?.r).toMatchObject({ readable: false, receipts: [], records: [] })
    expect(h.records()).toEqual(durable)
    // Returning to the known schema cannot spend the first delivery's credit.
    h.p().row = { ...h.p().row, agent }
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.records()).toEqual(durable)
    h.p().row = { ...h.p().row, agent: invalid as GetResult['agent'], jsonl_path: '' }
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(runningAgentOf('alpha')).toBeUndefined()
    expect(h.records()).toEqual(durable)
    appendTranscript(h.p().path, [nativeEntry('identical text')])
    opens.length = 0
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(opens).toEqual([])
    expect(refreshes).toBe(0)
    expect(h.records()).toEqual(durable)
    expect(h.keyCalls()).toEqual(keys)
    h.p().row = { ...h.p().row, agent, jsonl_path: h.p().path }
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(h.keyCalls()).toEqual(keys)
    const receipts = h.records().filter(r => r.kind === 'delivered')
    expect(receipts.map(r => r.seq)).toEqual([1, 2])
    expect(receipts[0]!.receipt).not.toEqual(receipts[1]!.receipt)
    expect(h.errors).toEqual([])
    assertNoLeak([h.calls, h.events, h.errors, h.records(), runningAgentOf('alpha')])
  })

  test.each([false, true])('existing own-row reads publish independently per persona (production callback=%s)', async wrapped => {
    const recovery = makeRecoveryHarness({ personas: [{ name: 'alpha' }, { name: 'beta', agent: 'codex' }], harnessNow: true })
    const h = await harness({ keys: ['alpha', 'beta'], ...(wrapped ? productionRows : {}), row: { state: 'working' } })
    setDeliveryLifecycle(h.lifecycle)
    try {
      h.p('beta').row.agent = 'codex'
      await h.accept('alpha pending'); await h.accept('beta pending', 'beta')
      await h.tick(); await h.tick('beta')
      expect([runningAgentOf('alpha'), runningAgentOf('beta')]).toEqual(['claude', 'codex'])
      expect(h.calls.map(c => [c.key, c.verb])).toEqual([['alpha', 'get'], ['beta', 'get']])
      h.p().configured = refusePersona(requireSupportedPersona(h.p().configured))
      h.p().row = { ...h.p().row, agent: 'codex' }
      const beforeRefusal = h.calls.filter(c => c.key === 'alpha')
      await h.advance(DELIVERY_ROW_POLL_MS)
      expect(runningAgentOf('alpha')).toBe('claude')
      expect(h.calls.filter(c => c.key === 'alpha')).toEqual(beforeRefusal)
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(h.keyCalls()).toEqual([])
      // A different ID with convincing labels is not alpha's identity.
      h.configureAgent('codex')
      h.p().row = { ...h.p().row, instance_id: 'cscb_beta', agent: 'codex', labels: { ...h.p().row.labels, persona: 'alpha' } }
      await h.advance(DELIVERY_ROW_POLL_MS)
      expect([runningAgentOf('alpha'), runningAgentOf('beta')]).toEqual(['claude', 'codex'])
      expect(h.restarts).toEqual([])
      expect(h.keyCalls('beta')).toEqual([])
      assertNoLeak([h.calls, h.events, h.errors, recovery.captured()])
    } finally { await h.engine.stop(); recovery.cleanup() }
  })

  test.each([false, true])('a foreign row cannot select a receipt profile for an own durable attempt (production callback=%s)', async wrapped => {
    const recovery = makeRecoveryHarness({ personas: [{ name: 'alpha' }, { name: 'beta' }], harnessNow: true })
    const h = await harness({ row: { agent: 'claude', state: 'working' }, ...(wrapped ? productionRows : {}) })
    setDeliveryLifecycle(h.lifecycle)
    try {
      await h.accept('own sent text')
      await h.queue.append('alpha', sentRecord(1, 1, 'text', { at: h.clock.now(), session_id: h.p().row.session_id, transcript_path: h.p().path, transcript_size: statSync(h.p().path).size }))
      await h.tick()
      expect(runningAgentOf('alpha')).toBe('claude')
      const durable = h.records(), foreignPath = join(h.root, 'foreign.jsonl')
      writeTranscript(foreignPath, [codexPromptEntry('own sent text')])
      h.p().row = { ...h.p().row, instance_id: 'cscb_beta', session_id: 'beta-session', agent: 'codex', jsonl_path: foreignPath }
      await h.advance(DELIVERY_ROW_POLL_MS)
      expect(runningAgentOf('alpha')).toBe('claude')
      expect(runningAgentOf('beta')).toBeUndefined()
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(h.records()).toEqual(durable)
      expect(h.keyCalls()).toEqual([])
      h.p().row = { ...h.p().row, instance_id: 'cscb_alpha', session_id: 'alpha-session', agent: 'claude', jsonl_path: h.p().path }
      appendTranscript(h.p().path, [promptEntry('own sent text')])
      await h.advance(DELIVERY_ROW_POLL_MS)
      expect(h.queue.openCount('alpha')).toBe(0)
      expect(h.records().filter(r => r.kind === 'delivered')).toEqual([expect.objectContaining({ receipt: expect.objectContaining({ path: h.p().path }) })])
      expect(h.keyCalls()).toEqual([])
      assertNoLeak([h.calls, h.events, h.errors, recovery.captured()])
    } finally { await h.engine.stop(); recovery.cleanup() }
  })

  test.each([false, true].flatMap(wrapped => (['stop', 'forget', 'new-launch'] as const).map(boundary => [wrapped, boundary] as const)))(
    'a held old get cannot publish after %s / %s', async (wrapped, boundary) => {
    const recovery = makeRecoveryHarness({ personas: [{ name: 'alpha' }, { name: 'beta' }], harnessNow: true })
    const h = await harness({ keys: ['alpha', 'beta'], row: { agent: 'claude', state: 'working' }, ...(wrapped ? productionRows : {}) })
    setDeliveryLifecycle(h.lifecycle)
    const entered = Promise.withResolvers<void>(), pending = Promise.withResolvers<GetResult>()
    const seen: unknown[] = []
    const unwatch = watchRunningAgentRows('alpha', row => seen.push(row.agent))
    const oldRow = { ...h.p().row }
    const ordinaryGet = h.client().get
    h.client().get = async params => { h.calls.push({ key: 'alpha', verb: 'get', at: h.clock.now(), params }); entered.resolve(); return pending.promise }
    let stopping: Promise<void> | undefined
    try {
      await h.accept('retained'); await h.accept('sibling', 'beta')
      await h.queue.append('alpha', sentRecord(1, 1, 'text', { at: h.clock.now(), session_id: oldRow.session_id, transcript_path: h.p().path, transcript_size: statSync(h.p().path).size }))
      appendTranscript(h.p().path, [promptEntry('retained')])
      const durable = h.records()
      const reading = h.engine.tick('alpha')
      await entered.promise
      if (boundary === 'stop') stopping = h.engine.stop()
      else if (boundary === 'forget') { stopping = h.engine.forget('alpha'); forgetLaunchCalls('alpha') }
      else recordRunningAgentLaunch('alpha', 'codex')
      pending.resolve(oldRow)
      await reading; await stopping
      expect(seen).toEqual([])
      expect(runningAgentOf('alpha')).toBe(boundary === 'new-launch' ? 'codex' : undefined)
      expect(h.calls.filter(c => c.key === 'alpha').map(c => c.verb)).toEqual(['get'])
      expect(h.keyCalls()).toEqual([])
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(h.records()).toEqual(durable)
      if (boundary !== 'stop') {
        h.p().row = { ...h.p().row, agent: 'codex', session_id: 'new-session' }
        h.client().get = ordinaryGet
        h.p('beta').row = { ...h.p('beta').row, agent: 'codex', state: 'waiting' }
        await h.tick('beta'); await delivered(h, 'beta')
        expect(runningAgentOf('beta')).toBe('codex')
        expect(runningAgentOf('alpha')).toBe(boundary === 'new-launch' ? 'codex' : undefined)
      }
      assertNoLeak([h.calls, h.events, h.errors, recovery.captured()])
    } finally { pending.resolve(oldRow); unwatch(); await h.engine.stop(); recovery.cleanup() }
  })
})

describe('fresh send guards', () => {

  test.each(['prior session', 'late current path'] as const)(
    'b.x4j server replay never promotes a pre-send fragment from %s', async location => {
      const h = await harness(), p = h.p(), prior = join(h.root, 'prior.jsonl')
      p.autoReceipt = false
      p.row.launch_started_at = new Date(h.clock.now()).toISOString()
      const oldPath = location === 'prior session' ? prior : p.path
      writeTranscript(oldPath, [{ ...promptEntry(partialReceiptSuffix),
        sessionId: location === 'prior session' ? 'prior-session' : p.row.session_id,
        timestamp: new Date(h.clock.now() - 1).toISOString() }])
      if (location === 'prior session') p.row.prior_sessions = [{ recorded_at: '2026-05-24T12:00:00Z', jsonl_path: prior, session_id: 'prior-session' }]
      else { p.row.jsonl_path = ''; p.row.transcript_status = 'never_written' }
      await h.accept(partialReceiptText)
      await h.tick(); await h.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
      expect(h.engine.status('alpha')?.partialReceipt).toBeUndefined()
      expect(h.events.filter(event => event.type === 'partial-receipt')).toEqual([])

      await h.restartServer()
      p.row.jsonl_path = p.path; p.row.transcript_status = 'present'
      await h.tick(); await h.advance(DELIVERY_ROW_POLL_MS)
      expect(h.engine.status('alpha')).toBeDefined()
      expect(h.engine.status('alpha')?.partialReceipt).toBeUndefined()
      expect(h.events.filter(event => event.type === 'partial-receipt')).toEqual([])
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(h.queue.items('alpha')[0]).toMatchObject({ accepted: { text: partialReceiptText }, fixed: { parts: [partialReceiptText] } })
      expect(h.records().filter(record => record.kind === 'delivered')).toEqual([])
      // Replay retains the existing recovery Enter for the uncertain attempt.
      const replayKeys = h.keyCalls()
      expect(replayKeys.map(call => call.params.key ?? call.params.text)).toEqual([partialReceiptText, 'Enter', 'Enter'])

      appendTranscript(p.path, [{ ...promptEntry(partialReceiptSuffix), sessionId: p.row.session_id,
        timestamp: new Date(h.clock.now()).toISOString() }])
      await h.advance(DELIVERY_ROW_POLL_MS)
      expect(h.events.filter(event => event.type === 'partial-receipt')).toEqual([
        { type: 'partial-receipt', key: 'alpha', seq: 1, part: 1,
          expectedBytes: Buffer.byteLength(partialReceiptText), receivedBytes: Buffer.byteLength(partialReceiptSuffix) },
      ])
      expect(h.engine.status('alpha')?.partialReceipt?.part).toBe(1)
      expect(h.queue.openCount('alpha')).toBe(1)
      const full = promptEntry(partialReceiptText)
      appendTranscript(p.path, [full])
      await delivered(h)
      expect(h.records().filter(record => record.kind === 'delivered')).toMatchObject([{ receipt: { uuid: full.uuid } }])
      expect(h.keyCalls()).toEqual(replayKeys)
      expect(h.calls.filter(call => call.verb === 'read-pane')).toEqual([])
      expect(h.errors).toEqual([])
    })

  test.each(['uuid', 'path-offset'] as const)('b.x4j partial diagnostic dedup uses %s and new-launch evidence can be reported', async identity => {
    const h = await harness(), p = h.p()
    p.autoReceipt = false
    await h.accept(partialReceiptText)
    await h.tick(); await h.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    const fragment = promptEntry(partialReceiptSuffix)
    if (identity === 'path-offset') delete fragment.uuid
    appendTranscript(p.path, [fragment])
    await h.advance(DELIVERY_ROW_POLL_MS * 3)
    const partials = () => h.events.filter(event => event.type === 'partial-receipt')
    expect(partials()).toEqual([{ type: 'partial-receipt', key: 'alpha', seq: 1, part: 1,
      expectedBytes: Buffer.byteLength(partialReceiptText), receivedBytes: Buffer.byteLength(partialReceiptSuffix) }])
    expect(h.engine.status('alpha')?.partialReceipt).toEqual({ part: 1,
      expectedBytes: Buffer.byteLength(partialReceiptText), receivedBytes: Buffer.byteLength(partialReceiptSuffix) })
    p.row.state = 'pending'; p.row.launch_started_at = new Date(h.clock.now()).toISOString()
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.engine.status('alpha')?.partialReceipt).toBeUndefined()
    p.row.state = 'waiting'; delete p.row.launch_started_at
    await h.until(() => h.textCalls().length === 2)
    await h.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    expect(partials()).toHaveLength(1) // Old file bytes cannot label the new send.
    appendTranscript(p.path, [promptEntry(partialReceiptSuffix)])
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(partials()).toHaveLength(2)
    expect(h.engine.status('alpha')?.partialReceipt?.part).toBe(1)
    appendTranscript(p.path, [promptEntry(partialReceiptText)])
    await delivered(h)
    expect(h.engine.status('alpha')).toBeUndefined()
    expect(h.calls.filter(call => call.verb === 'read-pane')).toEqual([])
    expect(h.errors).toEqual([])
  })

  test.each(['working', 'relay-off', 'held'] as const)('b.x4j partial receipt cannot bypass %s or authorize another key', async guard => {
    const h = await harness(), p = h.p()
    await h.accept(partialReceiptText)
    p.autoReceipt = false
    await h.tick(); await h.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    appendTranscript(p.path, [promptEntry(partialReceiptSuffix)])
    if (guard === 'working') p.row.state = 'working'
    else if (guard === 'relay-off') p.row.relay_mode = 'off'
    else p.held = true
    await h.advance(RECEIPT_WAIT_MS * 4)
    expect(h.keyCalls().map(call => call.params.key ?? call.params.text)).toEqual([partialReceiptText, 'Enter'])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.queue.items('alpha')[0]!.fixed?.parts).toEqual([partialReceiptText])
    expect(h.records().filter(record => record.kind === 'delivered')).toEqual([])
    if (guard === 'working') expect(h.engine.status('alpha')?.row).toBe('working')
    p.row.state = 'waiting'; p.row.relay_mode = 'on'; p.held = false
    await h.until(() => h.events.some(event => event.type === 'retyped'))
    expect(h.keyCalls().map(call => call.params.key ?? call.params.text)).toEqual([partialReceiptText, 'Enter', 'Enter', partialReceiptText, 'Enter'])
    expect(h.textCalls()[1]!.at - h.textCalls()[0]!.at).toBeGreaterThanOrEqual(RECEIPT_WAIT_MS)
    const retyped = h.textCalls()[1]!, enter = h.keyCalls().at(-1)!
    expect(enter.at - retyped.at).toBeGreaterThanOrEqual(ENTER_DELAY_MS)
    appendTranscript(p.path, [promptEntry(partialReceiptText)])
    await delivered(h)
    expect(h.calls.filter(call => call.verb === 'read-pane')).toEqual([])
    expect(h.errors).toEqual([])
  })

  test.each((['claude', 'codex'] as const).flatMap(agent =>
    ['working', 'relay', 'pending', 'check_permission', 'ask_user', 'latched', 'held', 'down', 'marker', ...(agent === 'claude' ? ['mcp'] : [])].map(guard => [agent, guard] as const)))('%s: %s blocks and then releases the head', async (agent, guard) => {
    const h = await harness({ row: { agent } }), p = h.p()
    p.connected = agent !== 'codex'
    await h.accept()
    if (guard === 'working') p.row.state = 'working'
    else if (guard === 'relay') p.row.relay_mode = 'off'
    else if (['pending', 'check_permission', 'ask_user'].includes(guard)) p.row.state = guard as typeof p.row.state
    else if (guard === 'latched') p.latched = true
    else if (guard === 'held') p.held = true
    else if (guard === 'down') p.up = false
    else if (guard === 'mcp') p.connected = false
    else p.row.labels.tag_prompt = '0'
    await start(h); await h.advance(RECEIPT_WAIT_MS)
    expect(h.keyCalls()).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    if (guard === 'marker') expect(h.events.some(e => e.type === 'marker-missing')).toBe(true)
    p.pane = undefined; p.box = ''; p.row.relay_mode = 'on'; p.row.state = 'waiting'; p.latched = false; p.held = false; p.up = true; p.connected = agent !== 'codex'; p.row.labels.tag_prompt = '1'
    await delivered(h)
    expect(h.textCalls()).toHaveLength(1)
  })

  test('a reconnect gate owner blocks delivery without blocking a sibling persona', async () => {
    const h = await harness({ keys: ['alpha', 'beta'] })
    await h.accept('alpha text'); await h.accept('beta text', 'beta')
    const release = h.lifecycle.acquire('alpha', 'reconnect')!
    await h.tick(); await h.tick('beta'); await delivered(h, 'beta')
    expect(h.keyCalls()).toEqual([])
    release()
    const reconnectRelease = h.lifecycle.acquire('alpha', 'reconnect')!
    await h.advance(RECEIPT_WAIT_MS)
    expect(h.keyCalls()).toEqual([])
    reconnectRelease(); await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['alpha text'])
  })
  test('a key outside the applied set cannot start delivery while its applied sibling continues', async () => {
    const h = await harness({ keys: ['alpha', 'beta'] })
    await h.accept('retired'); await h.accept('live', 'beta')
    h.p().applied = false
    h.engine.wake('alpha'); h.engine.wake('not-configured')
    await h.tick(); await h.tick('not-configured'); await h.tick('beta')
    await delivered(h, 'beta')
    expect(h.keyCalls()).toEqual([])
    expect(h.calls.filter(c => c.key === 'alpha' || c.key === 'not-configured')).toEqual([])
    expect(h.restarts).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    h.p().applied = true; h.engine.wake('alpha')
    await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['retired'])
  })

})

describe('Enter and at-least-once recovery', () => {

  test.each(['text-typed', 'text-untyped', 'enter'] as const)('unknown %s outcome is checked before another text', async fault => {
    const h = await harness(); await h.accept(); const p = h.p(); let failed = false
    p.keyHook = params => {
      if (!failed && ((fault === 'enter') === (params.key === 'Enter'))) {
        failed = true
        if (fault === 'text-typed') p.box = params.text!
        return errTmuxUnresponsive('send-keys')
      }
      return undefined
    }
    await start(h); await delivered(h)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
    expect(h.textCalls()).toHaveLength(fault === 'text-untyped' ? 2 : 1)
  })
  test.each(['server-between-text-and-Enter', 'server-after-Enter', 'session', 'compaction'] as const)('%s checks existing receipts before retyping', async change => {
    const h = await harness(); await h.accept(); await start(h)
    const p = h.p()
    if (change !== 'server-between-text-and-Enter') await h.advance(ENTER_DELAY_MS)
    if (change.startsWith('server-')) await h.restartServer()
    else if (change === 'session') p.row.session_id = 'resumed-session'
    else appendTranscript(p.path, [{ type: 'system', subtype: 'compact_boundary' }])
    await delivered(h)
    expect(h.textCalls()).toHaveLength(1)
  })
  test('a server crash after durable sent but before the first key recovers the unknown attempt and retypes its head', async () => {
    const h = await harness(); await h.accept('first'); await h.accept('second')
    await h.queue.append('alpha', sentRecord(1, 1, 'text', { part: 1, at: h.clock.now(), session_id: h.p().row.session_id, transcript_path: h.p().path, transcript_size: statSync(h.p().path).size }))
    expect(h.keyCalls()).toEqual([])
    await h.restartServer()
    await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['first', 'second'])
    expect(h.records().filter(r => r.kind === 'sent').map(r => 'send_kind' in r && r.send_kind)).toEqual(['text', 'enter', 'retype', 'text'])
    expect(h.events.filter(e => e.type === 'delivered').map(e => e.seq)).toEqual([1, 2])
  })

  test('retypes follow every growing backoff, stay at the last slot and reset after a bot launch', async () => {
    const h = await harness(); await h.accept(); const p = h.p(); p.autoReceipt = false
    await start(h)
    // Unrelated replies never supply a user receipt.
    const original = p.keyHook
    p.keyHook = params => { if (params.key === 'Enter') appendTranscript(p.path, [replyEntry()]); return undefined }
    await h.until(() => h.textCalls().length >= RETYPE_BACKOFF_MS.length + 3, 3 * (RETYPE_BACKOFF_MS.reduce((n, t) => n + t, 0) + RETYPE_BACKOFF_MS.at(-1)! * 3))
    const texts = h.textCalls()
    for (let n = 1; n < texts.length; n++) {
      expect(texts[n]!.at - (texts[n - 1]!.at + ENTER_DELAY_MS)).toBeGreaterThanOrEqual(RETYPE_BACKOFF_MS[Math.min(n - 1, RETYPE_BACKOFF_MS.length - 1)]!)
    }
    expect(h.events.filter(e => e.type === 'first-unconfirmed-retype')).toHaveLength(1)
    await h.advance(ENTER_DELAY_MS)
    expect(h.events.filter(e => e.type === 'retyped')).toHaveLength(texts.length - 1)
    h.lifecycle.observeRow('alpha', { state: 'pending', session_id: h.p().row.session_id }); p.autoReceipt = true; p.keyHook = original
    await delivered(h)
    expect(h.textCalls().at(-1)!.at - texts.at(-1)!.at).toBeLessThan(RETYPE_BACKOFF_MS.at(-1)!)
  }, 30000)
})

describe('b.x8y Typed permission hold observations', () => {
  const holds = [
    { reason: 'relay-held', error: errSendKeysWhileRelayed },
    { reason: 'relay-fallen-back', error: errRelayFallenBack },
  ]
  async function observing(error: () => Error = errSendKeysWhileRelayed, options: Parameters<typeof makeEngineHarness>[0] = {}) {
    const callbacks: unknown[] = []
    const forwarded: EngineHarness['events'] = []
    const h = await harness({ ...options, onKeyError: async (_key, error) => { callbacks.push(error) }, onEvent: event => { forwarded.push(event) } })
    h.p().keyHook = () => error()
    return { h, callbacks, forwarded }
  }
  const waits = (h: EngineHarness) => h.events.filter(event => event.type === 'waiting' || event.type === 'poll')

  test.each(holds)('$reason: one callback, unchanged 30-minute refusal ladder, then receipt-backed FIFO drain', async ({ reason, error }) => {
    const { h, callbacks, forwarded } = await observing(error)
    await h.accept('first'); await h.accept('second')
    await h.tick(); await h.clock.advance(30 * 60_000)
    const expectedSeconds = [0, 5, 15, 35, 75, ...Array.from({ length: 28 }, (_, n) => 135 + n * 60)]
    expect(h.textCalls().map(call => call.at / 1000)).toEqual(expectedSeconds)
    expect(h.keyCalls()).toEqual(h.textCalls())
    expect(h.textCalls().every(call => call.params.text === 'first')).toBe(true)
    expect(h.records().filter(record => record.kind === 'refused').map(record => [record.seq, record.at / 1000])).toEqual(expectedSeconds.map(at => [1, at]))
    expect(h.records().filter(record => record.kind === 'delivered' || record.kind === 'submitted' || record.kind === 'submission-blocked')).toEqual([])
    expect(new Set(h.calls.map(call => call.verb))).toEqual(new Set(['get', 'send-keys']))
    expect(h.restarts).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(forwarded).toEqual(h.events)
    // PaneChanged is the unchanged, definitely-refused Typed lane. Compare the
    // entire AD trace, including every get, rather than only counting sends.
    const reference = await harness()
    reference.p().keyHook = () => errPaneChanged()
    await reference.accept('first'); await reference.accept('second')
    await reference.tick(); await reference.clock.advance(30 * 60_000)
    expect(h.calls).toEqual(reference.calls)
    h.p().keyHook = undefined
    await delivered(h)
    expect(h.textCalls().slice(33).map(call => call.params.text)).toEqual(['first', 'second'])
    expect(h.records().filter(record => record.kind === 'delivered').map(record => record.seq)).toEqual([1, 2])
    const drained = [...h.calls]
    await h.clock.advance(2 * 60_000)
    expect(h.calls).toEqual(drained)
    expect(h.clock.pendingCount()).toBe(0)
    expect(callbacks).toHaveLength(1)
    expect(waits(h).some(event => event.reason === reason)).toBe(true)
  })

  test.each(holds)('$reason: immediate and later waiting/poll facts keep the named cause with an empty permission list', async ({ reason, error }) => {
    const { h, callbacks } = await observing(error)
    await h.accept(); h.p().row.permission_requests = []
    await h.tick()
    const immediate = waits(h).at(-1)
    const from = h.events.length
    await h.clock.advance(NOT_NOW_RETRY_MS[0]! - 1)
    const later = h.events.slice(from).filter(event => event.type === 'waiting' || event.type === 'poll')
    expect(h.textCalls()).toHaveLength(1)
    expect(h.engine.status('alpha')).toMatchObject({ seq: 1, row: 'waiting' })
    expect(immediate).toMatchObject({ type: 'waiting', reason, status: { seq: 1, row: 'waiting' } })
    expect(later.length).toBeGreaterThan(0)
    expect(later.every(event => event.reason === reason)).toBe(true)
    await h.clock.advance(1)
    expect(h.textCalls()).toHaveLength(2)
    expect(callbacks).toHaveLength(1)
  })

  test.each(holds)('$reason: an ordinary budget poll retains the hold without another key callback', async ({ reason, error }) => {
    let budgetWait = false
    const { h, callbacks } = await observing(error, { call: async (_key, verb, client, run) => {
      if (budgetWait && verb === 'get') throw new DeliveryBudgetWait(DELIVERY_ROW_POLL_MS)
      return run(client)
    } })
    await h.accept(); await h.tick()
    budgetWait = true
    await h.clock.advance(DELIVERY_ROW_POLL_MS)
    const poll = waits(h).at(-1)
    expect(h.keyCalls()).toHaveLength(1)
    budgetWait = false
    await h.until(() => h.textCalls().length === 2)
    expect(poll).toMatchObject({ type: 'poll', reason, status: { seq: 1, row: 'waiting' } })
    expect(callbacks).toHaveLength(1)
  })

  test('A to B to A compares the current hold rather than a lifetime set of kinds', async () => {
    const { h, callbacks } = await observing()
    let calls = 0
    h.p().keyHook = () => ++calls <= 2 || calls >= 5 ? errSendKeysWhileRelayed() : errRelayFallenBack()
    await h.accept(); await h.tick()
    await h.until(() => h.textCalls().length === 6, 140_000)
    expect(h.records().filter(record => record.kind === 'refused')).toHaveLength(6)
    expect(callbacks.map(error => (error as Error).constructor.name)).toEqual([
      errSendKeysWhileRelayed().constructor.name, errRelayFallenBack().constructor.name, errSendKeysWhileRelayed().constructor.name,
    ])
  })

  test('another substantive refusal clears the observation and retains its per-error callback behavior', async () => {
    const { h, callbacks } = await observing()
    let calls = 0
    h.p().keyHook = () => ++calls === 3 || calls === 4 ? errPaneChanged() : errSendKeysWhileRelayed()
    await h.accept(); await h.tick()
    await h.until(() => h.textCalls().length === 6, 140_000)
    expect(callbacks.map(error => (error as Error).constructor.name)).toEqual([
      errSendKeysWhileRelayed().constructor.name, errPaneChanged().constructor.name, errPaneChanged().constructor.name, errSendKeysWhileRelayed().constructor.name,
    ])
  })

  test.each(holds)('$reason: successful text clears the hold before Enter; refused Enter preserves text until recovery Enter', async ({ reason, error }) => {
    const { h, callbacks } = await observing(error)
    await h.accept('exact surviving draft')
    await h.tick(); await h.clock.advance(NOT_NOW_RETRY_MS[0]!)
    h.p().keyHook = params => params.key === 'Enter' ? error() : undefined
    await h.until(() => h.keyCalls().some(call => call.params.key === 'Enter'))
    expect(h.p().box).toBe('exact surviving draft')
    expect(h.records().filter(record => record.kind === 'refused')).toHaveLength(2)
    const namedEnter = waits(h).some(event => event.type === 'waiting' && event.reason === reason && event.ageMs === h.keyCalls().find(call => call.params.key === 'Enter')!.at)
    await h.until(() => h.keyCalls().filter(call => call.params.key === 'Enter').length === 2)
    expect(h.p().box).toBe('exact surviving draft')
    let from = h.events.length
    h.p().keyHook = () => { from = h.events.length; return undefined }
    await delivered(h)
    expect(h.textCalls()).toHaveLength(3)
    expect(h.keyCalls().map(call => call.params.key ?? 'text')).toEqual(['text', 'text', 'text', 'Enter', 'Enter', 'Enter'])
    expect(h.events.slice(from).filter(event => event.type === 'waiting' || event.type === 'poll').some(event => event.reason === reason)).toBe(false)
    expect(callbacks).toHaveLength(2)
    expect(namedEnter).toBe(true)
  })

  test.each(holds)('$reason: successful recovery Enter clears the observation before the same part is retried', async ({ error }) => {
    const { h, callbacks } = await observing(error)
    let texts = 0, enters = 0
    h.p().autoReceipt = false
    h.p().keyHook = params => params.no_enter ? (++texts === 1 ? undefined : error()) : (++enters <= 2 ? error() : undefined)
    await h.accept(); await h.tick()
    await h.until(() => enters === 3)
    expect(h.textCalls()).toHaveLength(1)
    expect(h.p().box).toBe('')
    await h.until(() => h.textCalls().length === 3)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.records().filter(record => record.kind === 'refused')).toHaveLength(2)
    expect(callbacks).toHaveLength(2)
  })

  test.each(['target', 'part', 'instance_id', 'started_at', 'session_id', 'launch_started_at', 'same-session relaunch', 'forget', 'stop/rebuild'] as const)(
    '%s starts a new observation, with unchanged repeats suppressed on both sides', async change => {
      // A new identity must also be the one we ask AD for. A foreign
      // response cannot authorize keys or start a permission observation.
      let instanceId = 'cscb_alpha'
      const { h, callbacks } = await observing(undefined, { instanceId: () => instanceId })
      await h.accept('first', 'alpha', change === 'part' ? ['first', 'second'] : ['first'])
      if (change === 'target') await h.accept('second')
      await h.tick(); await h.clock.advance(NOT_NOW_RETRY_MS[0]!)
      const before = h.textCalls().length
      if (change === 'target') await h.queue.abandon('alpha', 1, h.clock.now())
      else if (change === 'part') await h.queue.append('alpha', deliveredRecord(1, h.clock.now(), { part: 1, receipt: { path: h.p().path, uuid: 'exact-first-part' } }))
      else if (change === 'forget') await h.engine.forget('alpha')
      else if (change === 'stop/rebuild') {
        await h.engine.stop()
        const stopped = [...h.calls]
        await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
        expect(h.calls).toEqual(stopped)
        await h.restartServer()
      } else if (change === 'same-session relaunch' || change === 'launch_started_at') {
        // AD publishes launch_started_at only while pending; the stub strips
        // it from waiting rows just as AD does. Observe the real boundary.
        h.p().row.state = 'pending'
        if (change === 'launch_started_at') h.p().row.launch_started_at = '1970-01-02T00:00:00.000Z'
        await h.clock.advance(DELIVERY_ROW_POLL_MS)
        expect(h.engine.status('alpha')?.row).toBe('pending')
        expect(h.textCalls()).toHaveLength(before)
        h.p().row.state = 'waiting'
        delete h.p().row.launch_started_at
      } else if (change === 'instance_id') {
        instanceId = h.p().row.instance_id = 'cscb_rebound'
      } else h.p().row[change] = change.endsWith('_at') ? '1970-01-02T00:00:00.000Z' : `new-${change}`
      await h.tick()
      await h.until(() => h.textCalls().length >= before + 2, 40_000)
      expect(h.engine.status('alpha')).toMatchObject({ seq: change === 'target' ? 2 : 1, row: 'waiting' })
      expect(callbacks).toHaveLength(2)
    })

  test.each(['held', 'marker', 'relay-off', 'mcp', 'check_permission', 'working'] as const)(
    '%s reports its own gate, then the unchanged hold returns without another callback', async gate => {
      const { h, callbacks } = await observing()
      await h.accept(); await h.tick()
      const p = h.p(), before = h.keyCalls().length
      if (gate === 'held') p.held = true
      else if (gate === 'marker') p.row.labels = {}
      else if (gate === 'relay-off') p.row.relay_mode = 'off'
      else if (gate === 'mcp') p.connected = false
      else p.row.state = gate
      await h.clock.advance(NOT_NOW_RETRY_MS[0]! + DELIVERY_ROW_POLL_MS)
      expect(h.keyCalls()).toHaveLength(before)
      expect(waits(h).at(-1)).toMatchObject({ reason: gate === 'check_permission' || gate === 'working' ? 'state' : gate })
      p.held = false; p.row.labels = { tag_prompt: '1' }; p.row.relay_mode = 'on'; p.connected = true; p.row.state = 'waiting'
      await h.until(() => h.textCalls().length > before)
      expect(waits(h).at(-1)).toMatchObject({ reason: 'relay-held' })
      expect(callbacks).toHaveLength(1)
    })

  test.each(['next_step', 'after_turn'] as const)('configured Busy Send %s with actual not_covered uses Typed holds', async timing => {
    const { h, callbacks } = await observing(errRelayFallenBack, { busySendTiming: () => timing })
    h.p().row.busy_send = 'not_covered'
    await h.accept(); await h.tick(); await h.clock.advance(NOT_NOW_RETRY_MS[0]!)
    expect(h.keyCalls().map(call => call.params)).toEqual(Array.from({ length: 2 }, () => ({ instance_id: 'cscb_alpha', text: 'message', no_enter: true })))
    expect(waits(h).at(-1)).toMatchObject({ reason: 'relay-fallen-back' })
    expect(callbacks).toHaveLength(1)
  })

  test('a new unresolved Head cannot inherit the previous target hold', async () => {
    const { h, callbacks } = await observing()
    await h.accept(); await h.tick(); await h.clock.advance(NOT_NOW_RETRY_MS[0]!)
    const pending = await h.queue.accept('alpha', injectedInput({ text: 'accepted only' }))
    if (pending.status !== 'accepted') throw new Error('accepted-only successor failed')
    await h.queue.abandon('alpha', 1, h.clock.now())
    const from = h.events.length
    await h.clock.advance(DELIVERY_ROW_POLL_MS)
    const next = h.events.slice(from).filter(event => event.type === 'waiting' || event.type === 'poll')
    expect(next.length).toBeGreaterThan(0)
    expect(next.every(event => event.seq === pending.seq && event.reason === 'state')).toBe(true)
    expect(h.textCalls()).toHaveLength(2)
    expect(callbacks).toHaveLength(1)
  })

  test('a caller without onKeyError still receives named hold facts', async () => {
    const h = await harness()
    await h.engine.stop()
    await h.accept(); h.p().keyHook = () => errRelayFallenBack()
    const lifecycle = createDeliveryLifecycle({ clock: h.clock })
    const engine = createDeliveryEngines({ queue: h.queue, lifecycle, clock: h.clock,
      ownRowSettle: { clock: h.clock, effectiveWaitMs: () => 0 },
      clientFor: async key => h.client(key), instanceId: key => `cscb_${key}`,
      persona: () => ({ cwd: h.root }), isUp: () => true, isHeld: () => false, isLatched: () => false, isConnected: () => true,
      prepare: async () => {}, scheduleRestart: () => {}, isRestartPendingOrActive: () => false,
      reconnect: async () => {}, onEvent: event => { h.events.push(event) },
    })
    try {
      await engine.tick('alpha'); await h.clock.advance(NOT_NOW_RETRY_MS[0]!)
      expect(h.textCalls()).toHaveLength(2)
      expect(waits(h).at(-1)).toMatchObject({ reason: 'relay-fallen-back' })
    } finally { await engine.stop() }
  })
})

describe('per-keystroke refusal and storage recovery', () => {
  const refusals = [
    ['invalid flags', () => errInvalidFlags('send-keys')], ['not found', errSpawnNotFound],
    ['pending', () => errSpawnNotInteractive('send-keys')], ['relayed', errSendKeysWhileRelayed],
    ['fallback', errRelayFallenBack], ['dialog', errDialogMaybeOpen], ['pane changed', errPaneChanged],
    ['conflict', () => errTmuxSessionConflict('send-keys', 'not-this-launch')], ['unusable', errUnusableName], ['environment', () => errTmuxNotAvailable(undefined, 'send-keys')],
    ['config', errConfigMalformed], ['binary gone', errSystemInstallDisappeared], ['pane gone', errTmuxSendKeys],
  ] as const
  const agentRefusals = [
    ...refusals.map(([label, error]) => ['claude', label, error] as const),
    ...refusals.filter(([label]) => label === 'relayed' || label === 'fallback').map(([label, error]) => ['codex', label, error] as const),
  ] as const
  test.each(agentRefusals)('%s %s text refusal is durably recorded and never delivered from send success', async (agent, _label, error) => {
    const h = await harness({ configuredAgent: agent, row: { agent } }); await h.accept(); let refused = false
    h.p().keyHook = params => { if (params.no_enter && !refused) { refused = true; return error() }; return undefined }
    await start(h)
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    expect(h.events.filter(e => e.type === 'delivered')).toEqual([])
    expect(h.keyCalls().map(c => c.params.key ?? 'text')).toEqual(['text'])
    if (h.restarts.length) h.lifecycle.observeRow('alpha', { state: 'pending', session_id: h.p().row.session_id })
    await delivered(h)
    expect(h.textCalls()).toHaveLength(2)
    expect(deliveryTextWasRefused(error())).toBe(true)
    if (agent === 'codex') {
      expect(h.calls.every(c => c.verb === 'get' || c.verb === 'send-keys')).toBe(true)
      expect(h.restarts).toEqual([])
      assertNoLeak({ calls: h.calls, events: h.events, errors: h.errors, records: h.records() })
    }
  })
  test.each(agentRefusals)('%s %s at Enter preserves the accepted text as an unknown outcome and checks it before retyping', async (agent, _label, error) => {
    const h = await harness({ configuredAgent: agent, row: { agent } }); await h.accept(); let failed = false
    h.p().keyHook = params => { if (params.key === 'Enter' && !failed) { failed = true; return error() }; return undefined }
    await start(h); await h.advance(ENTER_DELAY_MS)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.p().box).toBe('message')
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    expect(h.events.filter(e => e.type === 'delivered')).toEqual([])
    if (h.restarts.length) h.lifecycle.observeRow('alpha', { state: 'pending', session_id: h.p().row.session_id })
    await delivered(h)
    expect(h.textCalls()).toHaveLength(1)
    expect(h.keyCalls().map(c => c.params.key ?? 'text')).toEqual(['text', 'Enter', 'Enter'])
    if (agent === 'codex') {
      expect(h.calls.every(c => c.verb === 'get' || c.verb === 'send-keys')).toBe(true)
      expect(h.restarts).toEqual([])
      assertNoLeak({ calls: h.calls, events: h.events, errors: h.errors, records: h.records() })
    }
  })
  test('SpawnNotInteractive re-reads pending as a launch in progress, without scheduling a restart', async () => {
    const h = await harness(); await h.accept(); let failed = false
    h.p().keyHook = params => {
      if (params.no_enter && !failed) { failed = true; h.p().row.state = 'pending'; return errSpawnNotInteractive('send-keys') }
      return undefined
    }
    await start(h); await h.advance(RECEIPT_WAIT_MS)
    expect(h.restarts).toEqual([])
    expect(h.keyCalls()).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    h.p().row.state = 'waiting'
    await delivered(h)
    expect(h.textCalls()).toHaveLength(2)
  })
  test.each((['claude', 'codex'] as const).flatMap(agent => (['waiting', 'working'] as const).map(state => [agent, state] as const)))('a denied %s subagent request on %s reports the appropriate hold reason without giving up', async (agent, state) => {
    const h = await harness({ configuredAgent: agent, row: { agent, state: 'working' } }); const head = await h.accept()
    const child = cannedPermissionRequest({ decision: 'deny', delivery: 'delivered',
      unproven_since: '2026-05-24T12:00:01Z',
    })
    h.p().row.unproven_requests = [child]
    const originalRow = { ...h.p().row }
    // Snapshot after parent Stop: AD still reports the decided child unproven.
    // No native hook or pane/transcript supplies permission facts to CSCB.
    h.p().row.state = 'waiting'
    h.p().keyHook = params => {
      if (params.no_enter) { h.p().row.state = state; return errDialogMaybeOpen() }
      return undefined
    }
    await start(h)
    const initialCalls = h.calls.slice()
    expect(initialCalls.map(c => c.verb)).toEqual(['get', 'get', 'get', 'send-keys', 'get'])
    // The next AD snapshot, including after SubagentStop, retains that same
    // request. A later parent turn changes no child proof or session identity.
    h.p().row = { ...h.p().row, unproven_requests: [{ ...child }] }
    await h.advance(RECEIPT_WAIT_MS)
    expect(h.events.some(e => e.type === 'waiting' && e.reason === 'dialog-hold')).toBe(state === 'waiting')
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.queue.item('alpha', head.accepted.seq)?.accepted).toEqual(head.accepted)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    expect(h.events.filter(e => e.type === 'delivered')).toEqual([])
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(state === 'waiting' ? 2 : 1)
    expect(h.keyCalls().map(c => c.params.key ?? 'text')).toEqual(state === 'waiting' ? ['text', 'text'] : ['text'])
    for (const [index, call] of h.calls.entries()) {
      if (call.verb !== 'send-keys') continue
      expect(h.calls[index - 1]?.verb).toBe('get')
      expect(call.params).toMatchObject({ no_enter: true, text: 'message' })
      expect((call.params as { expect_pane_sha256?: string }).expect_pane_sha256).toBeUndefined()
    }
    expect(h.calls.every(c => c.verb === 'get' || c.verb === 'send-keys')).toBe(true)
    expect(h.p().row).toEqual({ ...originalRow, state, unproven_requests: [child] })
    expect(h.restarts).toEqual([])
    assertNoLeak({ calls: h.calls, events: h.events, errors: h.errors, records: h.records(), row: h.p().row })
    // Keep the ordinary Claude release control; Codex evidence stops while
    // the original session is live and the child remains unproven.
    if (agent === 'claude') {
      h.p().keyHook = undefined; h.p().row.state = 'waiting'; h.p().row.unproven_requests = []
      await delivered(h)
    }
  })
  test.each([['timeout', () => errCallTimeout('send-keys')], ['unclassified', errInternal]] as const)('%s has an unknown outcome, never a refused text', async (_label, error) => {
    const h = await harness(); await h.accept(); let failed = false
    h.p().keyHook = params => { if (params.no_enter && !failed) { failed = true; h.p().box = params.text!; return error() }; return undefined }
    await start(h); await delivered(h)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
    expect(h.textCalls()).toHaveLength(1)
  })
  test('GONE schedules one restart until new AD relaunch evidence arrives', async () => {
    const h = await harness(); await h.accept(); h.p().row.state = 'ended'
    await h.tick(); await h.advance(RECEIPT_WAIT_MS)
    expect(h.restarts).toEqual([{ key: 'alpha', cwd: h.root }])
    h.p().row.state = 'pending'; await h.advance(DELIVERY_ROW_POLL_MS); h.p().row.state = 'ended'; await h.advance(RECEIPT_WAIT_MS)
    expect(h.restarts).toHaveLength(2)
  })
  test.each([false, true])('a GONE text result bars all keys in that launch, restart already pending=%s', async pending => {
    const h = await harness(); await h.accept()
    h.p().restartPending = pending
    let failed = false
    h.p().keyHook = params => { if (params.no_enter && !failed) { failed = true; return errTmuxSendKeys() }; return undefined }
    await start(h)
    expect(h.restarts).toEqual(pending ? [] : [{ key: 'alpha', cwd: h.root }])
    await h.advance(NOT_NOW_RETRY_MS.at(-1)! + RECEIPT_WAIT_MS)
    expect(h.keyCalls()).toHaveLength(1)
    expect(h.queue.openCount('alpha')).toBe(1)
    h.lifecycle.observeRow('alpha', { state: 'pending', session_id: h.p().row.session_id })
    await delivered(h)
    expect(h.textCalls()).toHaveLength(2)
    expect(h.restarts).toHaveLength(pending ? 0 : 1)
  })
  test.each([false, true])('retype spacing resets for new items and spans same-item parts, multipart=%s', async multipart => {
    const h = await harness(); await h.accept('first', 'alpha', multipart ? ['first', 'second'] : ['first'])
    if (!multipart) await h.accept('second')
    h.p().autoReceipt = false
    h.p().keyHook = params => { if (params.key === 'Enter') appendTranscript(h.p().path, [replyEntry()]); return undefined }
    await start(h)
    await h.until(() => h.textCalls().filter(c => c.params.text === 'first').length === 3)
    await h.advance(ENTER_DELAY_MS)
    appendTranscript(h.p().path, [promptEntry('first')])
    await h.until(() => h.textCalls().filter(c => c.params.text === 'second').length === 2)
    const second = h.textCalls().filter(c => c.params.text === 'second')
    expect(second[1]!.at - second[0]!.at).toBe(ENTER_DELAY_MS + 2 * Math.max(RECEIPT_WAIT_MS, RETYPE_BACKOFF_MS[multipart ? 2 : 0]))
    h.p().autoReceipt = true
    await delivered(h)
  })
  test.each(['sent', 'delivered', 'refused'] as const)('failed %s append releases the gate, retries durably, and prevents overtaking', async kind => {
    const h = await harness(); await h.accept('first'); await h.accept('second'); h.failAppend(kind)
    if (kind === 'refused') { let failed = false; h.p().keyHook = params => { if (params.no_enter && !failed) { failed = true; return errDialogMaybeOpen() }; return undefined } }
    await start(h); await h.advance(ENTER_DELAY_MS + 1000)
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.textCalls().every(c => c.params.text === 'first')).toBe(true)
    expect(h.lifecycle.owner('alpha')).toBe('free')
    await delivered(h)
    expect(h.textCalls().at(-1)?.params.text).toBe('second')
  })
  test('NOT_NOW backoff grows through every slot and resets on accepted text', async () => {
    const h = await harness(); await h.accept(); let remaining = NOT_NOW_RETRY_MS.length + 2
    h.p().keyHook = params => params.no_enter && remaining-- > 0 ? errPaneChanged() : undefined
    await start(h); await delivered(h)
    const texts = h.textCalls()
    for (let n = 1; n < texts.length; n++) expect(texts[n]!.at - texts[n - 1]!.at).toBeGreaterThanOrEqual(NOT_NOW_RETRY_MS[Math.min(n - 1, NOT_NOW_RETRY_MS.length - 1)]!)
  })
})

describe('b.yqh validated not_started text retry', () => {
  const noInput = { outcome: 'not_started', keys_sent: false, submission_confirmed: false, enter_may_have_been_sent: false }

  test('one refusal retries after one row poll and re-reads AD before accepted text', async () => {
    const h = await harness(); await h.accept()
    let refused = false, refusalIndex = -1
    h.p().keyHook = params => {
      if (params.no_enter && !refused) {
        refused = true; refusalIndex = h.calls.length - 1
        return errSubmissionUnconfirmed(noInput)
      }
      return undefined
    }
    await start(h)
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    await h.advance(DELIVERY_ROW_POLL_MS - 1)
    expect(h.textCalls()).toHaveLength(1)
    await delivered(h)
    const [first, retry] = h.textCalls()
    expect(h.textCalls()).toHaveLength(2)
    const retryIndex = h.calls.indexOf(retry!)
    expect(h.calls.slice(refusalIndex + 1, retryIndex).some(c => c.verb === 'get')).toBe(true)
    expect(h.calls[retryIndex - 1]?.verb).toBe('get')
    expect(retry!.at - first!.at).toBe(DELIVERY_ROW_POLL_MS)
    expect(retry!.at - first!.at).toBeLessThan(NOT_NOW_RETRY_MS[0]!)
  })

  test('repeated refusals use one short retry then the first two ladder slots', async () => {
    const h = await harness(); await h.accept()
    let refusals = 3
    h.p().keyHook = params => params.no_enter && refusals-- > 0 ? errSubmissionUnconfirmed(noInput) : undefined
    await start(h); await delivered(h)
    const texts = h.textCalls()
    expect(texts).toHaveLength(4)
    expect(texts.slice(1).map((call, n) => call.at - texts[n]!.at))
      .toEqual([DELIVERY_ROW_POLL_MS, NOT_NOW_RETRY_MS[0]!, NOT_NOW_RETRY_MS[1]!])
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(3)
  })

  test('a refused class starts the ladder and a later not_started keeps its next slot', async () => {
    const h = await harness(); await h.accept()
    const refusals = [errDialogMaybeOpen(), errSubmissionUnconfirmed(noInput)]
    h.p().keyHook = params => params.no_enter ? refusals.shift() : undefined
    await start(h); await delivered(h)
    const texts = h.textCalls()
    expect(texts).toHaveLength(3)
    expect(texts.slice(1).map((call, n) => call.at - texts[n]!.at))
      .toEqual([NOT_NOW_RETRY_MS[0]!, NOT_NOW_RETRY_MS[1]!])
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(2)
  })

  test('accepted text restores the short retry for another refusal of the same item and part', async () => {
    const h = await harness(); await h.accept()
    h.p().autoReceipt = false
    let calls = 0
    h.p().keyHook = params => {
      if (params.no_enter) {
        calls++
        if (calls === 1 || calls === 3) return errSubmissionUnconfirmed(noInput)
        if (calls === 4) h.p().autoReceipt = true
      }
      return undefined
    }
    await start(h); await delivered(h)
    const texts = h.textCalls()
    expect(texts).toHaveLength(4)
    expect(h.records().filter(r => r.kind === 'sent' && 'send_kind' in r && r.send_kind !== 'enter')
      .map(r => [r.seq, 'part' in r ? r.part : undefined]))
      .toEqual([[1, 1], [1, 1], [1, 1], [1, 1]])
    // The missing receipt after the accepted text gets a recovery Enter
    // before the later retype; neither Enter resets the text-refusal spell.
    expect(h.keyCalls().map(c => c.params.no_enter ? 'text' : c.params.key))
      .toEqual(['text', 'text', 'Enter', 'Enter', 'text', 'text', 'Enter'])
    expect(texts[3]!.at - texts[2]!.at).toBe(DELIVERY_ROW_POLL_MS)
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(2)
  })

  test('new target restores the short retry for the next item without accepted text', async () => {
    const h = await harness()
    const first = await h.accept('first'); await h.accept('next')
    const refused = new Set<string>()
    h.p().keyHook = params => {
      if (params.no_enter && !refused.has(params.text!)) {
        refused.add(params.text!)
        return errSubmissionUnconfirmed(noInput)
      }
      return undefined
    }
    await start(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['first'])
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    // Supply the durable queue transition directly: abandonHead has its own
    // reset, which would hide a missing reset in new-target observation.
    expect(await h.queue.abandon('alpha', first.accepted.seq, h.clock.now())).toBe('abandoned')
    await h.tick(); await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['first', 'next', 'next'])
    expect(h.keyCalls().filter(c => c.params.key === 'Enter')).toHaveLength(1)
    expect(h.events.filter(e => e.type === 'input-target-changed').map(e => [e.seq, e.part]))
      .toEqual([[1, 1], [2, 1]])
    expect(h.textCalls()[2]!.at - h.textCalls()[1]!.at).toBe(DELIVERY_ROW_POLL_MS)
    expect(h.queue.item('alpha', 1)!.abandoned).toBeDefined()
    expect(h.queue.item('alpha', 2)!.delivered).toBe(true)
  })

  test('observeLaunch restores the short retry on the same target without accepted text', async () => {
    const h = await harness(); await h.accept()
    let refusals = 2
    h.p().keyHook = params => params.no_enter && refusals-- > 0 ? errSubmissionUnconfirmed(noInput) : undefined
    await start(h)
    expect(h.textCalls()).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    const session = h.p().row.session_id
    h.p().row.state = 'pending'
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.keyCalls()).toHaveLength(1)
    h.p().row.state = 'waiting'
    await h.tick(); await delivered(h)
    expect(h.p().row.session_id).toBe(session)
    expect(h.events.filter(e => e.type === 'input-target-changed').map(e => [e.seq, e.part])).toEqual([[1, 1]])
    expect(h.textCalls()).toHaveLength(3)
    expect(h.keyCalls().filter(c => c.params.key === 'Enter')).toHaveLength(1)
    expect(h.textCalls()[2]!.at - h.textCalls()[1]!.at).toBe(DELIVERY_ROW_POLL_MS)
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(2)
  })

  test('ordinary wakes and working-to-waiting reads preserve the used allowance during a refusal spell', async () => {
    const h = await harness(); await h.accept()
    let refusals = 3
    h.p().keyHook = params => params.no_enter && refusals-- > 0 ? errSubmissionUnconfirmed(noInput) : undefined
    await start(h)
    for (let n = 0; n < 3; n++) { h.engine.wake('alpha'); await h.tick() }
    expect(h.textCalls()).toHaveLength(1)
    h.p().row.state = 'working'
    await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(h.textCalls()).toHaveLength(1)
    h.p().row.state = 'waiting'
    await h.tick(); await delivered(h)
    const texts = h.textCalls()
    expect(texts).toHaveLength(4)
    expect(texts.slice(2).map((call, n) => call.at - texts[n + 1]!.at))
      .toEqual([NOT_NOW_RETRY_MS[0]!, NOT_NOW_RETRY_MS[1]!])
    expect(h.events.filter(e => e.type === 'input-target-changed').map(e => [e.seq, e.part])).toEqual([[1, 1]])
    expect(h.keyCalls().filter(c => c.params.key === 'Enter')).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(3)
  })

  test.each([
    ['keys_sent true', { ...noInput, keys_sent: true }],
    ['Enter may have been sent', { ...noInput, enter_may_have_been_sent: true }],
  ] as const)('unvalidated not_started with %s retains custody without a short retry', async (_label, details) => {
    const h = await harness(); await h.accept()
    h.p().keyHook = params => params.no_enter ? errSubmissionUnconfirmed(details) : undefined
    await start(h)
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.keyCalls()).toHaveLength(1)
    await h.advance(RECEIPT_WAIT_MS + Math.max(...NOT_NOW_RETRY_MS, ...RETYPE_BACKOFF_MS))
    expect(h.keyCalls()).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
    expect(h.records().filter(r => r.kind === 'submission-blocked')).toHaveLength(1)
    expect(h.events.filter(e => e.type === 'input-refused')).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
  })
})

describe('rolling load bound and lifecycle', () => {
  test.each(['forget', 'stop'] as const)('%s between text and Enter cancels further keys and retains the undelivered queue', async action => {
    const h = await harness({ keys: ['alpha', 'beta'] })
    await h.accept('alpha text'); await h.accept('beta text', 'beta')
    await start(h)
    expect(h.keyCalls()).toHaveLength(1)
    if (action === 'forget') { h.p().applied = false; await h.engine.forget('alpha') }
    else await h.engine.stop()
    const calls = h.calls.filter(c => c.key === 'alpha').length
    await h.advance(ENTER_DELAY_MS + RECEIPT_WAIT_MS)
    expect(h.keyCalls()).toHaveLength(1)
    expect(h.calls.filter(c => c.key === 'alpha')).toHaveLength(calls)
    expect(h.lifecycle.owner('alpha')).toBe('free')
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.events.filter(e => e.type === 'delivered' && e.key === 'alpha')).toEqual([])
    if (action === 'forget') { await h.tick('beta'); await delivered(h, 'beta'); expect(h.textCalls('beta').map(c => c.params.text)).toEqual(['beta text']) }
    else expect(h.keyCalls('beta')).toEqual([])
  })
  test('call budget includes its exact sliding-window boundary', () => {
    let now = 0
    const budget = createDeliveryCallBudget(() => now)
    for (let i = 0; i < DELIVERY_MAX_AD_CALLS_PER_S * 10; i++) budget()
    expect(budget).toThrow(DeliveryBudgetWait)
    now = 9999; expect(budget).toThrow(DeliveryBudgetWait)
    now = 10000; expect(budget).not.toThrow()
  })
  test('runtime never exceeds the per-persona call budget and empty queues make no calls', async () => {
    const h = await harness()
    h.engine.wake('alpha'); await h.tick(); await h.advance(RECEIPT_WAIT_MS)
    expect(h.calls).toEqual([])
    for (let i = 0; i < 25; i++) await h.accept(`m${i}`)
    await start(h); await delivered(h)
    for (const c of h.calls) expect(h.calls.filter(x => x.at > c.at - 10000 && x.at <= c.at).length).toBeLessThanOrEqual(DELIVERY_MAX_AD_CALLS_PER_S * 10)
    expect(h.textCalls()).toHaveLength(25)
    const before = h.calls.length
    await h.engine.forget('alpha'); await h.advance(RECEIPT_WAIT_MS)
    expect(h.calls).toHaveLength(before)
    expect(h.clock.pendingCount()).toBe(0)
  })
})

// events distinguish a confirmed part from durable item completion.
describe('operational delivery events', () => {
  test('failed final append emits neither part nor whole-item completion until the receipt is durable', async () => {
    const h = await harness()
    await h.accept('body')
    h.failAppend('delivered')
    await start(h)
    await h.until(() => h.errors.length > 0)
    expect(h.events.filter(e => e.type === 'item-delivered' || e.type === 'delivered')).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    await delivered(h)
    expect(h.events.filter(e => e.type === 'item-delivered')).toEqual([{ type: 'item-delivered', key: 'alpha', seq: 1, at: expect.any(Number), waitMs: expect.any(Number) }])
    expect(h.events.filter(e => e.type === 'delivered')).toHaveLength(1)
    expect(h.textCalls()).toHaveLength(1)
  })
  test('first typing happens once across retries and later parts', async () => {
    const h = await harness()
    await h.accept('message', 'alpha', ['part one', 'part two'])
    h.p().row.state = 'working'
    await start(h)
    expect(h.events.filter(e => e.type === 'first-typed')).toEqual([])
    const status = h.engine.status('alpha')!
    expect(status).toMatchObject({ key: 'alpha', seq: 1, count: 1, row: 'working', marker: true, relay: true, connected: true, ageMs: expect.any(Number), retypeCount: 0 })
    expect(JSON.stringify(status)).not.toContain('message')
    expect(JSON.stringify(status)).not.toContain('operator text')
    h.p().row.state = 'waiting'; h.p().lostEnters = 1
    await delivered(h)
    expect(h.events.filter(e => e.type === 'first-typed')).toEqual([{ type: 'first-typed', key: 'alpha', seq: 1, part: 1 }])
    expect(h.events.filter(e => e.type === 'delivered').map(e => 'part' in e && e.part)).toEqual([1, 2])
    expect(h.events.filter(e => e.type === 'item-delivered')).toHaveLength(1)
    expect(h.keyCalls().filter(c => c.params.key === 'Enter')).toHaveLength(3)
  })
})

describe('AD authority regressions', () => {
  test.each([false, true])('working receipts do not delay the next FIFO part, multipart=%s', async multipart => {
    const h = await harness()
    const bodies = Array.from({ length: 20 }, (_, n) => `item ${n + 1}`)
    if (multipart) await h.accept('multipart', 'alpha', bodies)
    else for (const body of bodies) await h.accept(body)
    const p = h.p(); p.autoReceipt = false
    p.keyHook = params => {
      if (params.key === 'Enter') {
        p.row.state = 'working'
        const body = p.box
        h.clock.setTimeout(() => appendTranscript(p.path, [promptEntry(body)]), 1500)
        h.clock.setTimeout(() => { p.row.state = 'waiting' }, 2500)
      }
      return undefined
    }
    await start(h)
    await h.advance(60000)
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(h.textCalls().map(call => call.params.text)).toEqual(bodies)
    const times = h.textCalls().map(call => call.at)
    expect(times.slice(1).map((at, n) => at - times[n]!)).toEqual(Array(19).fill(ENTER_DELAY_MS + 2500))
    expect(h.records().filter(record => record.kind === 'delivered').map(record => [record.seq, record.part]))
      .toEqual(bodies.map((_, n) => multipart ? [1, n + 1] : [n + 1, 1]))
    expect(h.errors).toEqual([])
  })

  test('a working receipt is cleared only after its failed delivered append becomes durable', async () => {
    const h = await harness()
    await h.accept('first'); await h.accept('second')
    const p = h.p(); p.autoReceipt = false
    p.keyHook = params => { if (params.key === 'Enter') p.row.state = 'working'; return undefined }
    await start(h); await h.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    expect(h.engine.status('alpha')?.receiptWorking).toBe(true)
    h.failAppend('delivered')
    appendTranscript(p.path, [promptEntry('first')])
    await h.until(() => h.errors.length === 1)
    expect(h.engine.status('alpha')?.receiptWorking).toBe(true)
    expect(h.records().filter(record => record.kind === 'delivered')).toEqual([])
    expect(h.textCalls().map(call => call.params.text)).toEqual(['first'])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.lifecycle.owner('alpha')).toBe('free')
    await h.advance(RETYPE_BACKOFF_MS[0] - 1)
    expect(h.engine.status('alpha')?.receiptWorking).toBe(true)
    expect(h.records().filter(record => record.kind === 'delivered')).toEqual([])
    await h.advance(1)
    expect(h.records().filter(record => record.kind === 'delivered').map(record => [record.seq, record.part])).toEqual([[1, 1]])
    expect(h.engine.status('alpha')?.receiptWorking).toBe(false)
    expect(h.engine.snapshot('alpha')?.e.timers.receipt).toBe(0)
    expect(h.textCalls().map(call => call.params.text)).toEqual(['first'])
    p.row.state = 'waiting'
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.textCalls().map(call => call.params.text)).toEqual(['first', 'second'])
  })

  test('observing a new launch discards the previous working receipt extension', async () => {
    const h = await harness(); await h.accept()
    const p = h.p(); p.autoReceipt = false
    p.keyHook = params => { if (params.key === 'Enter') p.row.state = 'working'; return undefined }
    await start(h); await h.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
    expect(h.engine.status('alpha')?.receiptWorking).toBe(true)
    h.lifecycle.observeRow('alpha', { state: 'pending' })
    await h.tick()
    expect(h.engine.status('alpha')?.receiptWorking).toBe(false)
    expect(h.records().filter(record => record.kind === 'delivered')).toEqual([])
    p.row.state = 'waiting'; p.keyHook = undefined
    const waitingAt = h.clock.now()
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.keyCalls().at(-1)!.at).toBeGreaterThanOrEqual(waitingAt)
    expect(h.keyCalls().at(-1)!.at).toBeLessThanOrEqual(waitingAt + DELIVERY_ROW_POLL_MS)
    expect(h.keyCalls().at(-1)!.params).toEqual({ instance_id: 'cscb_alpha', key: 'Enter' })
    expect(h.textCalls()).toHaveLength(1)
  })

  test.each(['claude', 'codex'] as const)('%s waiting permits delivery without reading arbitrary pane contents', async agent => {
    const h = await harness(), p = h.p()
    p.row.agent = agent
    p.pane = 'arbitrary private terminal content with no supported markers'
    p.paneError = new Error('pane must not be consulted for delivery')
    await h.accept('exact queued text')
    await start(h); await delivered(h)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['exact queued text', 'Enter'])
    expect(h.calls.filter(c => c.verb === 'read-pane')).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(0)
  })

  test.each(['claude', 'codex'] as const)('%s working never types from transcript completion or elapsed idle deadlines', async agent => {
    const h = await harness(), p = h.p()
    p.row.agent = agent; p.row.state = 'working'
    writeTranscript(p.path, agent === 'claude' ? endedTurn() : [
      { type: 'event_msg', payload: { type: 'task_started' } },
      { type: 'event_msg', payload: { type: 'task_complete' } },
    ])
    await h.accept('waiting for AD')
    await start(h); await h.advance(240000)
    expect(h.keyCalls()).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.calls.filter(c => c.verb === 'read-pane')).toEqual([])
    p.row.state = 'waiting'
    await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['waiting for AD'])
  })

  test('Enter rechecks AD waiting after text and keeps the head queued while AD reports working', async () => {
    const h = await harness(), p = h.p()
    p.keyHook = params => { if (params.no_enter) p.row.state = 'working'; return undefined }
    await h.accept('head'); await h.accept('successor')
    await start(h); await h.advance(ENTER_DELAY_MS + RECEIPT_WAIT_MS + RETYPE_BACKOFF_MS[0])
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['head'])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    p.keyHook = undefined; p.row.state = 'waiting'
    await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['head', 'successor'])
    expect(h.events.filter(e => e.type === 'delivered').map(e => e.seq)).toEqual([1, 2])
  })

  test('a recovery Enter is durable before the key and an append failure keeps the FIFO head queued', async () => {
    const h = await harness(), p = h.p()
    p.lostEnters = 1
    await h.accept('head'); await h.accept('successor')
    await start(h); await h.advance(ENTER_DELAY_MS)
    h.failAppend('sent')
    await h.until(() => h.errors.length > 0)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['head', 'Enter'])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.records().filter(r => r.kind === 'sent')).toHaveLength(1)
    p.keyHook = params => {
      if (params.key === 'Enter' && h.textCalls().length === 1) {
        expect(h.records().filter(r => r.kind === 'sent').at(-1)).toMatchObject({ seq: 1, part: 1, send_kind: 'enter', attempt: 2 })
      }
      return undefined
    }
    await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['head', 'successor'])
    expect(h.events.filter(e => e.type === 'delivered').map(e => e.seq)).toEqual([1, 2])
    expect(h.calls.filter(c => c.verb === 'read-pane')).toEqual([])
  })

  test('a restart after an uncertain recovery Enter retries the retained text with Enter before the successor', async () => {
    const h = await harness(), p = h.p()
    p.lostEnters = 1
    let enters = 0
    p.keyHook = params => params.key === 'Enter' && ++enters === 2 ? errTmuxUnresponsive('send-keys') : undefined
    await h.accept('head'); await h.accept('successor')
    await start(h); await h.until(() => enters === 2)
    expect(h.records().filter(r => r.kind === 'sent').at(-1)).toMatchObject({ seq: 1, send_kind: 'enter', attempt: 2 })
    expect(h.queue.openCount('alpha')).toBe(2)
    p.keyHook = undefined
    await h.restartServer(); await delivered(h)
    expect(h.textCalls().map(c => c.params.text)).toEqual(['head', 'successor'])
    expect(h.records().filter(r => r.kind === 'sent').map(r => 'send_kind' in r && r.send_kind)).toEqual(['text', 'enter', 'enter', 'text'])
    expect(h.events.filter(e => e.type === 'delivered').map(e => e.seq)).toEqual([1, 2])
  })

  test('non-receipt transcript records neither confirm delivery nor change the launch identity', async () => {
    const h = await harness(), p = h.p()
    p.autoReceipt = false
    await h.accept('exact head'); await start(h); await h.advance(ENTER_DELAY_MS)
    p.row.state = 'working'
    appendTranscript(p.path, [
      promptEntry('different message'), replyEntry(),
      queueOperationEntry('remove', 'exact head', 'delivered_to_agent'),
      { type: 'system', subtype: 'compact_boundary' },
    ])
    await h.advance(240000)
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    expect(h.textCalls()).toHaveLength(1)
    appendTranscript(p.path, [promptEntry('exact head')])
    await delivered(h)
    expect(h.textCalls()).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
  })
})


describe('b.2is pending journal recovery consumers', () => {
  const roots: string[] = [], recoveryHarnesses: EngineHarness[] = []
  afterEach(async () => {
    for (const h of recoveryHarnesses.splice(0)) await h.cleanup()
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  })
  async function tornJournal(blocked: boolean, retained: 'accepted' | 'sent' | 'empty' = 'accepted') {
    const root = fs.mkdtempSync(join(tmpdir(), 'delivery-recovery-')); roots.push(root)
    const first: AcceptedRecord = { ...injectedInput({ text: 'retained delivery' }), v: 1, kind: 'accepted', seq: 1, received_at: 0, ts: '1.000000' }
    const records: QueueRecord[] = retained === 'empty' ? [] : [first]
    if (retained === 'sent') records.push(
      fixedRecord(1, [first.text]),
      sentRecord(1, 1, 'text', { part: 1, at: 0, session_id: 'alpha-session', transcript_path: join(root, 'alpha-session.jsonl'), transcript_size: 0 }),
    )
    seedQueue(root, [...records, '{"v":1,"kind":"accepted","seq":3,'])
    const journalPath = join(root, 'queue', 'alpha.jsonl'), original = fs.readFileSync(journalPath)
    let fail = blocked, failures = 0
    const failTempOpen = (path: fs.PathLike, flags: fs.OpenMode) => {
      if (fail && String(path).endsWith('.tmp') && flags === 'wx') {
        failures++
        throw Object.assign(new Error('injected recovery ENOSPC'), { code: 'ENOSPC' })
      }
    }
    const queueFs = { ...fs,
      openSync(...args: Parameters<typeof fs.openSync>) { failTempOpen(args[0], args[1]); return fs.openSync(...args) },
      open(...args: unknown[]) {
        // Convert the same injected failure to the callback form used by rewrites.
        const callback = args.at(-1) as (error: NodeJS.ErrnoException | null, fd?: number) => void
        try { failTempOpen(args[0] as fs.PathLike, args[1] as fs.OpenMode) }
        catch (error) { queueMicrotask(() => callback(error as NodeJS.ErrnoException)); return }
        Reflect.apply(fs.open, fs, args)
      },
    } as typeof fs
    const h = await makeEngineHarness({ stateDir: root, queueFs }); recoveryHarnesses.push(h)
    // Match startup: preparation runs once while recovery can still be blocked.
    await h.preparation.recover()
    if (blocked) {
      // Give owned retries a chance to run while the storage fault persists.
      for (let turn = 0; turn < 3; turn++) await h.clock.runNext()
      expect(failures).toBeGreaterThan(0)
      expect(h.queue.isWritable!('alpha')).toBe(false)
      // Replay can be visible after durable quarantine; neither preparation
      // nor the engine may mutate the journal or send keys before repair.
      expect(fs.readFileSync(journalPath)).toEqual(original)
      expect(h.keyCalls()).toEqual([])
    }
    return { h, restoreWrites() { fail = false } }
  }
  async function runOwnedTimers(h: EngineHarness, lastSeq: number) {
    // Drive only timers owned by production preparation/engine. An explicit
    // prepare(), recover() or tick() here would hide the missing handoff.
    for (let turns = 0; turns < 1000 && !h.queue.item('alpha', lastSeq)?.delivered; turns++) {
      await new Promise<void>(resolve => setImmediate(resolve))
      await h.clock.runNext()
    }
  }

  test.each(['startup', 'preparation retry', 'maintenance', 'later intake'] as const)('%s recovery prepares and delivers the accepted-only FIFO head', async via => {
    const { h, restoreWrites } = await tornJournal(via !== 'startup')
    restoreWrites()
    if (via === 'maintenance') await h.queue.compact('alpha')
    if (via === 'later intake') {
      expect(await h.preparation.accept('alpha', injectedInput({ text: 'successor' }))).toMatchObject({ status: 'accepted', seq: 2 })
    }
    const seqs = via === 'later intake' ? [1, 2] : [1]
    await runOwnedTimers(h, seqs.at(-1)!)
    expect(h.queue.isWritable!('alpha')).toBe(true)
    expect(h.queue.item('alpha', 1)?.fixed).toBeDefined()
    expect([...new Set(h.received.map(r => r.seq))].sort()).toEqual(seqs)
    expect(h.queue.items('alpha').map(i => [i.accepted.seq, i.delivered])).toEqual(seqs.map(seq => [seq, true]))
    const fixed = h.records().filter(r => r.kind === 'fixed').sort((a, b) => a.seq - b.seq)
    expect(fixed.map(r => r.seq)).toEqual(seqs)
    expect(h.textCalls().map(c => c.params.text)).toEqual(fixed.flatMap(r => r.parts))
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual(seqs)
    expect(h.errors).toEqual([])
  })

  test.each([['available', false], ['pending', true]] as const)('reconnect waits for journal and retained-send recovery (startup rewrite %s)', async (_, blocked) => {
    const { h, restoreWrites } = await tornJournal(blocked, 'sent')
    h.p().connected = false
    h.p().box = 'retained delivery'
    if (blocked) {
      // This is the same public lifecycle gate that reconnect callers trust.
      expect(await h.lifecycle.recoverBeforeReconnect('alpha')).toBe(false)
      expect(h.keyCalls()).toEqual([])
      restoreWrites()
      // The reconnect gate itself must retry repair; no external compact call.
    }
    expect(await h.lifecycle.recoverBeforeReconnect('alpha')).toBe(false)
    expect(h.queue.isWritable!('alpha')).toBe(true)
    expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', key: 'Enter' }])
    // The shared AD stub writes an exact receipt for the retained draft on
    // Enter. Only after durable receipt reconciliation may reconnect type.
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(await h.lifecycle.recoverBeforeReconnect('alpha')).toBe(true)
    expect(h.queue.item('alpha', 1)?.delivered).toBe(true)
    expect(h.records().filter(r => r.kind === 'sent').map(r => 'send_kind' in r && r.send_kind)).toEqual(['text', 'enter'])
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
    expect(h.textCalls()).toEqual([])
    expect(h.errors).toEqual([])
  })

  test('reconnect retries pending repair even when no valid queue head remains', async () => {
    const { h, restoreWrites } = await tornJournal(true, 'empty')
    h.p().connected = false
    expect(h.queue.items('alpha')).toEqual([])
    for (let retry = 0; retry < 2; retry++) {
      expect(await h.lifecycle.recoverBeforeReconnect('alpha')).toBe(false)
      expect(h.queue.isWritable!('alpha')).toBe(false)
      expect(h.keyCalls()).toEqual([])
    }
    restoreWrites()
    expect(await h.lifecycle.recoverBeforeReconnect('alpha')).toBe(true)
    expect(h.queue.isWritable!('alpha')).toBe(true)
    expect(h.queue.items('alpha')).toEqual([])
    // Compaction may retain an allocation marker, but no delivery work.
    expect(h.records().filter(r => !('compact' in r))).toEqual([])
    expect(h.keyCalls()).toEqual([])
    expect(h.errors).toEqual([])
  })
})

describe('disconnected delivery draft is recovered before reconnect control text', () => {
  async function retainedDraft(failRecoveryAppend = false) {
    const h = await harness()
    await h.accept('retained delivery'); await h.accept('successor')
    const p = h.p()
    p.connected = false; p.autoReceipt = false; p.box = 'retained delivery'
    await h.queue.append('alpha', sentRecord(1, 1, 'text', { part: 1, at: 0, session_id: p.row.session_id, transcript_path: p.path, transcript_size: 0 }))
    if (failRecoveryAppend) h.failAppend('sent')
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    return h
  }

  test('an AD read timeout releases the lease without ending the recovery receipt wait', async () => {
    const h = await retainedDraft(), p = h.p()
    expect(h.keyCalls()).toEqual([{ key: 'alpha', verb: 'send-keys', at: 0, params: { instance_id: 'cscb_alpha', key: 'Enter' } }])
    const timeout = errCallTimeout('get')
    p.getError = timeout
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.errors).toEqual([timeout])
    expect(h.lifecycle.owner('alpha')).toBe('free')
    p.getError = undefined
    await h.clock.advance(1)
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    expect(h.clock.now()).toBe(DELIVERY_ROW_POLL_MS + 1)
    expect(h.engine.snapshot('alpha')?.e.timers.receipt).toBe(RECEIPT_WAIT_MS - DELIVERY_ROW_POLL_MS - 1)
    await h.advance(RECEIPT_WAIT_MS - DELIVERY_ROW_POLL_MS - 2)
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    expect(h.engine.snapshot('alpha')?.e.timers.receipt).toBe(1)
    await h.advance(1)
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(true)
    expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', key: 'Enter' }])
    expect(h.records().filter(r => r.kind === 'sent').map(r => [r.seq, 'send_kind' in r && r.send_kind, r.at])).toEqual([[1, 'text', 0], [1, 'enter', 0]])
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.calls.filter(c => c.verb === 'read-pane' || c.verb === 'reconnect')).toEqual([])
  })

  test('an exact recovery receipt permits reconnect early only after its delivered append is durable', async () => {
    const h = await retainedDraft(), p = h.p()
    await h.advance(DELIVERY_ROW_POLL_MS)
    const offset = statSync(p.path).size
    const receipt = { ...promptEntry('retained delivery'), uuid: 'recovery-receipt' }
    appendTranscript(p.path, [receipt])
    const append = h.queue.append.bind(h.queue)
    let markWriting!: () => void, releaseAppend!: () => void
    const writing = new Promise<void>(resolve => { markWriting = resolve })
    const held = new Promise<void>(resolve => { releaseAppend = resolve })
    h.queue.append = async (key, record) => {
      if (record.kind === 'delivered') { markWriting(); await held }
      await append(key, record)
    }
    const recovering = h.engine.recoverBeforeReconnect('alpha')
    await writing
    try {
      expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
      expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
      expect(h.queue.openCount('alpha')).toBe(2)
      expect(h.events.filter(e => e.type === 'delivered')).toEqual([])
    } finally { releaseAppend() }
    expect(await recovering).toBe(true)
    expect(h.clock.now()).toBeLessThan(RECEIPT_WAIT_MS)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([
      { v: 1, kind: 'delivered', seq: 1, part: 1, at: DELIVERY_ROW_POLL_MS, receipt: { path: p.path, uuid: receipt.uuid, offset } },
    ])
    expect(h.events.filter(e => e.type === 'delivered')).toEqual([{ type: 'delivered', key: 'alpha', seq: 1, part: 1 }])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', key: 'Enter' }])
  })

  test('a failed recovery-intent append keeps reconnect blocked through the append backoff', async () => {
    const h = await retainedDraft(true)
    expect(h.errors).toHaveLength(1)
    expect(h.lifecycle.owner('alpha')).toBe('free')
    expect(h.records().filter(r => r.kind === 'sent')).toHaveLength(1)
    expect(h.keyCalls()).toEqual([])
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    await h.advance(RETYPE_BACKOFF_MS[0] - 1)
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    expect(h.keyCalls()).toEqual([])
    await h.advance(1)
    expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', key: 'Enter' }])
    expect(h.records().filter(r => r.kind === 'sent').at(-1)).toMatchObject({ seq: 1, part: 1, attempt: 2, send_kind: 'enter' })
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
  })

  test('AD working extends recovery through a fresh receipt wait after waiting, even when a timeout freed the lease', async () => {
    const h = await retainedDraft(), p = h.p()
    p.row.state = 'working'
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.engine.status('alpha')?.receiptWorking).toBe(true)
    p.getError = errCallTimeout('get')
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(h.lifecycle.owner('alpha')).toBe('free')
    p.getError = undefined
    await h.advance(RECEIPT_WAIT_MS)
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    expect(h.engine.status('alpha')?.receiptWorking).toBe(true)
    p.row.state = 'waiting'
    await h.advance(DELIVERY_ROW_POLL_MS)
    const waitingAt = h.clock.now()
    expect(h.engine.status('alpha')?.receiptWorking).toBe(false)
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    expect(h.engine.snapshot('alpha')?.e.timers.receipt).toBe(RECEIPT_WAIT_MS)
    await h.advance(RECEIPT_WAIT_MS - 1)
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
    await h.advance(1)
    expect(h.clock.now()).toBe(waitingAt + RECEIPT_WAIT_MS)
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(true)
    expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', key: 'Enter' }])
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
  })

  test.each(['none', 'refused-enter', 'unknown-enter'] as const)(
    '%s: recovery retries Enter without repeating retained delivery text and keeps the FIFO head until its exact receipt', async fault => {
      const h = await harness()
      await h.accept('retained delivery')
      const p = h.p()
      p.connected = false
      p.autoReceipt = false
      p.box = 'retained delivery'
      await h.queue.append('alpha', sentRecord(1, 1, 'text', { part: 1, at: 0, session_id: p.row.session_id, transcript_path: p.path, transcript_size: 0 }))
      let enters = 0
      p.keyHook = params => {
        if (params.key === 'Enter' && ++enters === 1) {
          if (fault === 'refused-enter') return errDialogMaybeOpen()
          if (fault === 'unknown-enter') return errCallTimeout('send-keys')
        }
        return undefined
      }
      expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
      expect(h.keyCalls().map(c => c.params.key)).toEqual(['Enter'])
      if (fault !== 'none') {
        expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
        await h.until(() => enters >= 2)
      }
      await h.advance(RECEIPT_WAIT_MS + 1000)
      expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(true)
      expect(h.keyCalls().map(c => c.params)).toEqual(Array.from({ length: fault === 'none' ? 1 : 2 }, () => ({ instance_id: 'cscb_alpha', key: 'Enter' })))
      expect(h.queue.openCount('alpha')).toBe(1)
      expect(h.p().box).toBe('')
      expect(h.calls.filter(c => c.verb === 'read-pane')).toEqual([])
      expect(h.events.filter(e => e.type === 'delivered')).toEqual([])
    },
  )
})


describe('b.ehz typed deferred reconnect through the real adapter', () => {
  async function fixture(owner: 'engine' | 'lifecycle timer') {
    const scope = createDeliveryAdScope()
    const recovery = makeRecoveryHarness({ personas: [{ name: 'alpha' }], harnessNow: true, deliveryScope: scope,
      healthCheckInterval: 0, sessionRestartDelay: 0 })
    const key = recovery.keys[0]!, persona = personaOf(recovery, key)
    const attempts: Array<{ started: number; finished: number; result: unknown }> = []
    const clientRequests: number[] = []
    let beforeClient: (() => void) | undefined
    const adapter = _buildReconnectSessionAdapter(k => k === key ? persona : undefined,
      k => recovery.latch.isLatched(k), k => k === key ? persona : undefined, { noNotice: true })
    const h = await makeEngineHarness({ keys: [key], clock: recovery.clock,
      clientFor: async k => { clientRequests.push(recovery.clock.now()); beforeClient?.(); return h.client(k) },
      reconnect: (k, client, beforeCall) => scope.run(k, client as Client, beforeCall, async () => {
        const started = h.clock.now(), result = await adapter(k)
        attempts.push({ started, finished: h.clock.now(), result })
        // main() escalates only an object verdict from this callback.
        if (typeof result === 'object') h.restarts.push({ key: k, cwd: persona.working_directory })
      }),
    })
    setDeliveryLifecycle(h.lifecycle)
    setDeliveryPersonaLookup(k => k === key ? persona : undefined, () => recovery.config)
    const p = h.p(key)
    p.row = personaRow(recovery, key, { state: 'waiting', relay_mode: 'on', busy_send: 'not_covered',
      session_id: p.row.session_id, jsonl_path: p.path, transcript_status: 'present' })
    p.row.labels = { ...p.row.labels, tag_prompt: '1' }
    // This timer-only seam starts after an existing own-row observation.
    observeRunningAgentRow(key, p.row)
    const prior = registerSession(persona.working_directory, key, makeTransport('typed-prior'), makeSessionServer([]))
    prior.connected = false; p.connected = false
    const command = `/mcp reconnect ${MCP_SERVER_NAME}`
    const reconnectKeys = () => h.keyCalls(key).filter(c => c.params.text === command || c.params.key === 'Enter')
    async function advanceUntil(predicate: () => boolean) {
      // An observation ceiling, deliberately beyond the proposed 10 s confirmation
      // wait plus both retry waits. No dependency on a not-yet-exported constant.
      for (let turn = 0; !predicate() && turn < 100; turn++) await h.clock.advance(DELIVERY_ROW_POLL_MS / 2)
      expect(predicate()).toBe(true)
    }
    function noRestart() {
      expect(recovery.config.health_check_interval).toBe(0)
      expect(h.restarts).toEqual([])
      expect(recovery.triggers).toEqual([])
      expect(recovery.attempts).toEqual([])
      expect(recovery.notices).toEqual([])
      expect(recovery.stub.calls.sendKeysCalls).toEqual([]) // delivery's isolated client owns the keys
      expect(recovery.stub.calls.killCalls).toEqual([])
      expect(recovery.stub.calls.spawnCalls).toEqual([])
      expect(recovery.stub.calls.resumeCalls).toEqual([])
      expect(recovery.stub.calls.findMissingCalls).toEqual([])
      expect(h.calls.filter(c => c.verb === 'read-pane')).toEqual([])
      expect(getFailureCount(key)).toBe(0)
      expect(h.errors).toEqual([])
      assertNoLeak({ calls: h.calls, events: h.events, errors: h.errors, recovery: recovery.captured(), attempts })
    }
    async function startReconnect() {
      if (owner === 'engine') await h.accept('queued while disconnected', key)
      h.engine.wake(key); await h.clock.flush()
      expect(h.engine.running(key)).toBe(owner === 'engine')
      h.lifecycle.defer(key)
      await h.clock.advance(NOT_NOW_RETRY_MS[0] - 1)
      expect(reconnectKeys()).toEqual([])
      await advanceUntil(() => h.keyCalls(key).some(c => c.params.key === 'Enter'))
    }
    return { h, key, prior, command, attempts, reconnectKeys, advanceUntil, noRestart, startReconnect, recovery, clientRequests,
      beforeClient(callback: () => void) { beforeClient = callback },
      connect() {
        const fresh = registerSession(persona.working_directory, key, makeTransport('typed-fresh'), makeSessionServer([]))
        p.connected = fresh.connected
        return fresh
      },
      async cleanup() {
        try { await h.cleanup() }
        finally { setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined); unregisterSession(key); recovery.cleanup() }
      },
    }
  }

  test.each(['not up', 'not up during client creation', 'latched'] as const)(
    'b.ehz round7: idle retry while %s retains its deferral without keys, then reconnects within one tick', async blocked => {
      const f = await fixture('lifecycle timer'), { h, key } = f
      const setUp = (up: boolean) => { h.p(key).up = up; f.recovery.setUp(key, up) }
      try {
        recordFailure(key)
        const failures = getFailureCount(key)
        if (blocked === 'not up') setUp(false)
        if (blocked === 'latched') h.p(key).latched = true
        if (blocked === 'not up during client creation') {
          let dropped = false
          f.beforeClient(() => { if (!dropped) { dropped = true; setUp(false) } })
        }
        h.lifecycle.defer(key)
        for (let tick = 1; tick <= 3; tick++) {
          await h.clock.advance(NOT_NOW_RETRY_MS[0])
          expect(h.clock.now()).toBe(tick * NOT_NOW_RETRY_MS[0])
          expect(h.engine.running(key)).toBe(false)
          expect(h.keyCalls(key)).toEqual([])
          expect(f.attempts).toEqual([])
          expect(h.lifecycle.deferred(key)).toEqual({ due: false })
          expect(h.lifecycle.owner(key)).toBe('free')
          expect(getFailureCount(key)).toBe(failures)
        }
        expect(f.clientRequests).toHaveLength(blocked === 'not up during client creation' ? 1 : 0)

        // Recover halfway between ticks; both text and the separate Enter
        // must fit within the next retry interval from this transition.
        await h.clock.advance(NOT_NOW_RETRY_MS[0] / 2)
        const upAt = h.clock.now(), nextTick = NOT_NOW_RETRY_MS[0] * 4
        setUp(true); h.p(key).latched = false
        h.p(key).keyHook = params => { if (params.key === 'Enter') f.connect(); return undefined }
        await h.clock.advanceTo(nextTick - 1)
        expect(h.keyCalls(key)).toEqual([])
        await h.clock.advance(1)
        expect(h.keyCalls(key).map(c => c.params.text ?? c.params.key)).toEqual([f.command])
        expect(h.lifecycle.owner(key)).toBe('reconnect')
        await h.clock.advance(ENTER_DELAY_MS)
        expect(h.keyCalls(key).map(c => [c.at, c.params.text ?? c.params.key])).toEqual([
          [nextTick, f.command], [nextTick + ENTER_DELAY_MS, 'Enter'],
        ])
        expect(h.keyCalls(key).at(-1)!.at - upAt).toBeLessThanOrEqual(NOT_NOW_RETRY_MS[0])
        expect(f.attempts).toEqual([{ started: nextTick, finished: nextTick + ENTER_DELAY_MS, result: 'success' }])
        expect(getSessionByPersona(key)?.connected).toBe(true)
        expect(getSessionByPersona(key)).not.toBe(f.prior)
        expect(h.lifecycle.deferred(key)).toBeUndefined()
        expect(h.lifecycle.owner(key)).toBe('free')
        expect(getFailureCount(key)).toBe(failures)
        await h.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
        expect(f.attempts).toHaveLength(1)
        expect([h.restarts, f.recovery.triggers, h.errors]).toEqual([[], [], []])
        assertNoLeak({ calls: h.calls, events: h.events, attempts: f.attempts, recovery: f.recovery.captured() })
      } finally { await f.cleanup() }
    },
  )

  test.each(['engine', 'lifecycle timer'] as const)('%s: accepted reconnect keys without a fresh session retain the next retry', async owner => {
    const f = await fixture(owner), { h, key } = f
    try {
      await f.startReconnect()
      await f.advanceUntil(() => f.attempts.length === 1)
      expect(f.reconnectKeys().map(c => c.params.text ?? c.params.key)).toEqual([f.command, 'Enter'])
      expect(h.queue.openCount(key)).toBe(owner === 'engine' ? 1 : 0)
      expect(h.events.filter(e => e.type === 'item-delivered')).toEqual([])
      if (owner === 'engine') expect(h.records(key).filter(r => r.kind === 'sent' || r.kind === 'delivered')).toEqual([])
      expect(getSessionByPersona(key)).toBe(f.prior)
      expect(f.prior.connected).toBe(false)
      f.noRestart()
      const finished = f.attempts[0]!.finished
      await h.clock.advanceTo(finished + NOT_NOW_RETRY_MS[0] - 1)
      expect(f.reconnectKeys()).toHaveLength(2)
      // Allow a normal engine poll and the separate text-to-Enter delay.
      await h.clock.advance(1 + DELIVERY_ROW_POLL_MS * 2 + ENTER_DELAY_MS)
      expect(f.reconnectKeys().map(c => c.params.text ?? c.params.key)).toEqual([f.command, 'Enter', f.command, 'Enter'])
      expect(f.reconnectKeys()[2]!.at).toBeGreaterThanOrEqual(finished + NOT_NOW_RETRY_MS[0])
      expect(f.attempts[0]!.result).toBe('transient')
      expect(h.lifecycle.deferred(key)).toBeDefined()
      expect(h.queue.openCount(key)).toBe(owner === 'engine' ? 1 : 0)
      expect(h.events.filter(e => e.type === 'item-delivered')).toEqual([])
      if (owner === 'engine') expect(h.records(key).filter(r => r.kind === 'sent' || r.kind === 'delivered')).toEqual([])
      f.noRestart()
    } finally { await f.cleanup() }
  })

  test.each(['engine', 'lifecycle timer'] as const)('%s: a fresh session during the first wait clears the retry and permits delivery', async owner => {
    const f = await fixture(owner), { h, key } = f
    try {
      await f.startReconnect()
      // The registration happens after Enter, while confirmation should still
      // own the reconnect lease. Before the fix it has already reported success.
      await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.events.filter(e => e.type === 'item-delivered')).toEqual([])
      if (owner === 'engine') expect(h.records(key).filter(r => r.kind === 'sent' || r.kind === 'delivered')).toEqual([])
      const fresh = f.connect()
      expect(fresh).not.toBe(f.prior)
      expect(getSessionByPersona(key)).toBe(fresh)
      expect(fresh.connected).toBe(true)
      await f.advanceUntil(() => f.attempts.length === 1)
      expect(f.attempts[0]!.result).toBe('success')
      expect(h.lifecycle.deferred(key)).toBeUndefined()
      if (owner === 'lifecycle timer') await h.accept('queued while disconnected', key)
      h.engine.wake(key)
      await f.advanceUntil(() => h.queue.openCount(key) === 0)
      expect(h.textCalls(key).map(c => c.params.text)).toEqual([f.command, 'queued while disconnected'])
      expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1])
      await h.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
      expect(f.attempts).toHaveLength(1)
      expect(h.lifecycle.deferred(key)).toBeUndefined()
      expect(h.lifecycle.owner(key)).toBe('free')
      f.noRestart()
    } finally { await f.cleanup() }
  })
})

test('a reconnect timer outlived by a six-second AD read resumes its retained command once and shuts down', async () => {
  const h = await harness()
  await h.accept('delivery before reconnect')
  const p = h.p()
  p.connected = false
  p.autoReceipt = false
  p.box = 'delivery before reconnect'
  await h.queue.append('alpha', sentRecord(1, 1, 'text', { part: 1, at: 0, session_id: p.row.session_id, transcript_path: p.path, transcript_size: 0 }))
  expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(false)
  await h.advance(RECEIPT_WAIT_MS + 1000)
  expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(true)
  expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', key: 'Enter' }])

  // Let the lifecycle timer be the next driver, with the previous delivery
  // reconciled and a reconnect text already retained in the terminal.
  for (const timer of h.clock.pending()) h.clock.clearTimeout(timer)
  const command = `/mcp reconnect ${MCP_SERVER_NAME}`
  p.box = command
  h.lifecycle.rememberReconnectInput('alpha', { session: p.row.session_id })
  let reads = 0, reading = 0, maxReading = 0, callbacks = 0, settled = false
  const submitted: string[] = []
  const get = h.client().get.bind(h.client())
  h.client().get = async params => {
    reads++; reading++; maxReading = Math.max(maxReading, reading)
    try {
      if (reads === 1) await new Promise<void>(resolve => h.clock.setTimeout(resolve, 6000))
      return await get(params)
    } finally { reading-- }
  }
  p.keyHook = params => { if (params.key === 'Enter') submitted.push(p.box); return undefined }
  h.lifecycle.setReconnect(async key => {
    callbacks++
    expect(await h.lifecycle.recoverBeforeReconnect(key)).toBe(true)
    await h.client().sendKeys({ instance_id: 'cscb_alpha', key: 'Enter' })
    h.lifecycle.clearReconnectInput(key)
    h.lifecycle.clearDeferred(key)
    settled = true
  })
  h.lifecycle.defer('alpha')
  await h.clock.advance(NOT_NOW_RETRY_MS[0])
  expect([callbacks, reads, settled]).toEqual([1, 1, false])
  await h.clock.advance(6000)
  for (let turn = 0; !settled && turn < 100; turn++) await new Promise<void>(resolve => setImmediate(resolve))
  expect(settled).toBe(true)
  expect(submitted).toEqual([command])
  expect([callbacks, maxReading, p.box]).toEqual([1, 1, ''])
  expect(h.textCalls()).toEqual([])
  expect(h.queue.openCount('alpha')).toBe(1)
  expect(h.errors).toEqual([])
  let stopped = false
  const stopping = h.engine.stop().then(() => { stopped = true })
  await h.clock.flush()
  expect(stopped).toBe(true)
  await stopping
})

// b.r6d: covered custody is independent of transcript receipts and raw keys.
import { makeBusyHarness, type BusyHarness } from './test-helpers/busy-send.ts'
const busyHarnesses: BusyHarness[] = []
afterEach(async () => { for (const h of busyHarnesses.splice(0)) await h.cleanup() })
async function busy(options: Parameters<typeof makeBusyHarness>[0] = {}) { const h = await makeBusyHarness(options); busyHarnesses.push(h); return h }

describe('b.1w4 deferred covered reconnect ownership', () => {
  // Port the Bug artifact's two :613 gaps and both retry-owner controls.
  // The parked engine may keep running or yield to the lifecycle timer.
  test.each(['no open head', 'ready engine'] as const)('%s: a deferred covered reconnect still has an owner that retries', async parked => {
    const retries: Array<{ key: string; at: number; owner: string; deferred: { due: boolean } | undefined }> = []
    let h!: EngineHarness
    h = await harness({ reconnect: async (key, _client, beforeCall) => {
      beforeCall()
      retries.push({ key, at: h.clock.now(), owner: h.lifecycle.owner(key), deferred: h.lifecycle.deferred(key) })
    } })
    h.p().row.busy_send = 'covered'; h.p().connected = false
    // An empty queue makes no AD read. Publish the successful actual Launch,
    // just as startup does, without deriving identity from configuration.
    if (parked === 'no open head') recordRunningAgentLaunch('alpha', 'claude')
    if (parked !== 'no open head') await h.accept('released reply')
    h.engine.wake('alpha'); await h.tick()
    expect(retries).toEqual([])
    if (parked === 'no open head') expect(h.engine.running('alpha')).toBe(false)
    h.lifecycle.defer('alpha')
    expect(h.lifecycle.deferred('alpha')).toEqual({ due: false })
    await h.advance(NOT_NOW_RETRY_MS[0] + DELIVERY_ROW_POLL_MS * 2)
    expect(h.errors).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(parked === 'no open head' ? 0 : 1)
    expect(h.keyCalls()).toEqual([])
    expect(retries.length).toBeGreaterThanOrEqual(1)
    expect(retries.every(retry => retry.key === 'alpha' && retry.at >= NOT_NOW_RETRY_MS[0])).toBe(true)
    expect(retries.map(({ owner, deferred }) => ({ owner, deferred })))
      .toEqual(retries.map(() => ({ owner: 'free', deferred: { due: false } })))
    // Engine and timer may hand over ownership, but never run the same retry twice.
    expect(new Set(retries.map(retry => retry.at)).size).toBe(retries.length)
  })

  test('an input-held control draft still suppresses both reconnect owners', async () => {
    const h = await harness()
    h.p().row.busy_send = 'covered'; h.p().connected = false
    await h.accept('released reply')
    h.lifecycle.holdInput('alpha')
    h.engine.wake('alpha'); await h.tick()
    h.lifecycle.defer('alpha')
    await h.advance(NOT_NOW_RETRY_MS[0] + DELIVERY_ROW_POLL_MS * 2)
    expect(h.calls.filter(call => call.verb === 'reconnect')).toEqual([])
    expect(h.keyCalls()).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.errors).toEqual([])
  })
})

describe('b.r6d covered factory custody', () => {
  test('b.6hj connected route_unavailable retries after releasing delivery ownership, then never pause-loops that identity', async () => {
    let h!: EngineHarness, reconnects = 0
    const client = makeStubClient({
      getFn: () => h.p().row,
      sendKeysResult: cannedBusyResult({ reason: 'route_unavailable', wait: { reason: 'route_unavailable', since: '' } }),
      getDeliveryResult: cannedDeliveryLookup(cannedBusyResult({ reason: 'route_unavailable', wait: { reason: 'route_unavailable', since: '' } })),
    })
    h = await harness({ clientFor: async () => client, reconnect: async key => {
      expect(h.lifecycle.owner(key)).toBe('free')
      reconnects++
      const request = h.lifecycle.coveredReconnect(key)!
      expect(request).toBeDefined()
      h.lifecycle.finishCoveredReconnect(key, request)
    } })
    h.p().row.busy_send = 'covered'
    await h.accept('head'); await h.accept('tail')
    await h.tick()
    expect(h.p().connected).toBe(true)
    expect(h.lifecycle.coveredReconnect('alpha')).toBeDefined()
    expect(reconnects).toBe(0)
    await h.advance(NOT_NOW_RETRY_MS[0] - 1); expect(reconnects).toBe(0)
    await h.advance(1); expect(reconnects).toBe(1)
    await h.advance(NOT_NOW_RETRY_MS[0] * 3); expect(reconnects).toBe(1)
    expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(2)
  })

  test('b.6hj disconnected covered FIFO does not send until reconnect restores MCP', async () => {
    let h!: EngineHarness
    const sent: string[] = []
    const client = makeStubClient({ getFn: () => h.p().row, sendKeysFn: params => {
      sent.push(params.text!)
      return cannedBusyResult({ class: 'delivered_confirmed', final: true })
    } })
    h = await harness({ clientFor: async () => client, reconnect: async key => { h.p(key).connected = true; h.lifecycle.clearDeferred(key) } })
    h.p().row.busy_send = 'covered'; h.p().connected = false
    await h.accept('first'); await h.accept('second')
    h.lifecycle.defer('alpha')
    await h.tick(); expect(sent).toEqual([])
    await h.advance(NOT_NOW_RETRY_MS[0] + DELIVERY_ROW_POLL_MS * 3)
    expect(sent).toEqual(['first', 'second'])
    expect(h.queue.openCount('alpha')).toBe(0)
  })
  test('covered waiting row without launch identity still sends', async () => {
    const h = await busy()
    delete h.row.launch_started_at
    expect(h.row.state).toBe('waiting')
    expect('launch_token' in h.row).toBe(false)
    expect('launch_started_at' in h.row).toBe(false)
    expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.sendKeysCalls[0]).toMatchObject({ instance_id: h.row.instance_id, send_mode: 'steer_turn' })
    expect(h.intent()).toBeDefined()
    expect('launch_token' in h.intent()).toBe(false)
  })

  test.each(['not_covered'] as const)('coverage %s preserves the legacy dispatch without a submission', async coverage => {
    const h = await busy(); h.row = { ...h.row, busy_send: coverage }
    expect(await h.step()).toBe('legacy')
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.records().map(r => r.kind)).toEqual(['accepted', 'fixed'])
  })

  test('covered construction sends exact fixed text and durable pair, with no raw-key options', async () => {
    const h = await busy()
    h.script.sendKeysFn = params => {
      expect(h.records().at(-1)).toMatchObject({ kind: 'submitted', caller_uuid: params.caller_uuid, delivery_request_id: params.delivery_request_id })
      return cannedBusyResult()
    }
    expect(await h.step()).toBe('waiting')
    const intent = h.intent()
    expect(h.calls.sendKeysCalls).toEqual([{ instance_id: h.row.instance_id, text: h.queue.item('alpha', h.seq)!.fixed!.parts[0],
      send_mode: 'steer_turn', confirmed_delivery: true, caller_uuid: h.queue.callerUuid!(), delivery_request_id: intent.delivery_request_id }])
    expect(intent.delivery_request_id).toBe('cscb/alpha/' + h.queue.item('alpha', h.seq)!.accepted.item_id + '/1')
    expect(h.calls.readPaneCalls).toEqual([])
    expect(h.completions).toBe(0)
  })

  test.each(['fresh-read', 'post-journal'] as const)('conversation change at %s still submits to AD custody', async boundary => {
    const h = await busy(); let reads = 0
    h.read(async () => ++reads >= (boundary === 'fresh-read' ? 1 : 2) ? { ...h.row, session_id: 'session-b' } : h.row)
    expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
  })

  test('missing matching client fails closed and notifies once without recording or typing', async () => {
    const h = await busy()
    const client = { ...h.client, getDelivery: undefined }
    expect(await h.step({ client: async () => client })).toBe('blocked')
    await h.advance()
    expect(await h.step({ client: async () => client })).toBe('blocked')
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.records().map(r => r.kind)).toEqual(['accepted', 'fixed'])
    expect(h.notices).toEqual(['matching AD client required'])
  })

  const waits = ['turn_running', 'dialog', 'compaction', 'earlier_message', 'handover_in_progress', 'agent_starting', 'launch_ended', 'route_unavailable', 'readiness_unknown', 'input_unresolved', 'awaiting_proof']
  test.each(waits)('Held %s retains FIFO head and polls the same pair without typing or completion', async reason => {
    const h = await busy()
    h.script.sendKeysResult = cannedBusyResult({ reason, wait: { reason, since: '2026-11-13T00:00:00Z' } })
    await h.step()
    const intent = h.intent()
    h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult({ reason, wait: { reason, since: '2026-11-13T00:00:00Z' } }))
    await h.advance(); expect(await h.step()).toBe('waiting')
    await h.advance(); expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toEqual(Array(2).fill({ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }))
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.completions).toBe(0)
    expect(h.notices).toEqual([])
    expect(h.infos).toEqual([
      `covered-delivery-held: request=${intent.delivery_request_id} class=held reason=${reason} wait_reason=${reason}`,
      ...(reason === 'route_unavailable' ? [h.module.COVERED_ROUTE_RECONNECT_LOG] : []),
    ])
    expect(h.logs).toEqual([]); assertNoLeak([h.infos, h.logs])
  })

  test('found non-final answers log each distinct class, reason and wait reason once per pair', async () => {
    const h = await busy()
    h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step())
    const intent = h.intent(), before = h.records()
    const answer = cannedBusyResult({ class: 'held', reason: 'custody_retained', wait: { reason: 'turn_running', since: '' } })
    const prefix = `covered-delivery-held: request=${intent.delivery_request_id}`
    for (const change of [{}, {}, { wait: { reason: 'launch_ended', since: '' } }, { class: 'queued' as const },
      { reason: 'queue_pending' }, { wait: { reason: 'launch_ended', since: 'changed timestamp only' } }]) {
      Object.assign(answer, change)
      h.script.getDeliveryResult = cannedDeliveryLookup(answer)
      await h.advance(); expect(await h.step()).toBe('waiting')
    }
    expect(h.infos).toEqual([
      `${prefix} class=held reason=custody_retained wait_reason=turn_running`,
      `${prefix} class=held reason=custody_retained wait_reason=launch_ended`,
      `${prefix} class=queued reason=custody_retained wait_reason=launch_ended`,
      `${prefix} class=queued reason=queue_pending wait_reason=launch_ended`,
    ])
    expect(h.records()).toEqual(before)
    expect(h.calls.getDeliveryCalls).toEqual(Array(6).fill({ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }))
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.logs).toEqual([]); expect(h.notices).toEqual([]); expect(h.completions).toBe(0)
  })

  test.each([null, undefined])('found non-final answer without wait (%s) logs none', async wait => {
    const h = await busy()
    h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step())
    const answer = cannedBusyResult({ reason: 'custody_retained', wait: null })
    if (wait === undefined) Reflect.deleteProperty(answer, 'wait')
    h.script.getDeliveryResult = cannedDeliveryLookup(answer)
    await h.advance(); expect(await h.step()).toBe('waiting')
    expect(h.infos).toEqual([`covered-delivery-held: request=${h.intent().delivery_request_id} class=held reason=custody_retained wait_reason=none`])
  })

  test('found route_unavailable logs held before the existing reconnect line and request', async () => {
    const h = await busy()
    h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step())
    h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult({ reason: 'custody_retained', wait: { reason: 'route_unavailable', since: '' } }))
    let reconnects = 0
    const intent = h.intent()
    for (let tick = 0; tick < 2; tick++) {
      await h.advance()
      expect(await h.step({ requestReconnect: (identity, session) => {
        expect(h.infos).toEqual([
          `covered-delivery-held: request=${intent.delivery_request_id} class=held reason=custody_retained wait_reason=route_unavailable`,
          h.module.COVERED_ROUTE_RECONNECT_LOG,
        ])
        expect(identity).toBe(JSON.stringify([intent.caller_uuid, intent.delivery_request_id]))
        expect(session).toBe(intent.session_id)
        reconnects++
      } })).toBe('waiting')
    }
    expect(reconnects).toBe(2)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.logs).toEqual([]); expect(h.notices).toEqual([])
  })

  test('held log builder escapes AD metadata and request controls into one unambiguous line', async () => {
    const h = await busy()
    expect(h.module.buildCoveredDeliveryHeldLog('request\n\r\t\u001b\u007f\u0085\u2028\u202e',
      { class: 'queued', reason: 'reason\n class=forged', wait: { reason: 'wait\\value', since: '' } })).toBe(
      'covered-delivery-held: request=request\\u000a\\u000d\\u0009\\u001b\\u007f\\u0085\\u2028\\u202e class=queued reason=reason\\u000a\\u0020class\\u003dforged wait_reason=wait\\u005cvalue')
    h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step())
    h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult({ reason: 'reason\n\r\u001b', wait: { reason: 'wait\u0085\u2028', since: '' } }))
    await h.advance(); expect(await h.step()).toBe('waiting')
    expect(h.infos).toEqual([`covered-delivery-held: request=${h.intent().delivery_request_id} class=held reason=reason\\u000a\\u000d\\u001b wait_reason=wait\\u0085\\u2028`])
  })
  test.each(['queued', 'sent_unconfirmed'] as const)('non-Final %s is custody, never a receipt', async klass => {
    const h = await busy(); h.script.sendKeysResult = cannedBusyResult({ class: klass })
    expect(await h.step()).toBe('waiting')
    expect(h.queue.openCount('alpha')).toBe(1); expect(h.completions).toBe(0)
  })

  test('Held custody survives pause/resume and records only the hand-over Result launch', async () => {
    const h = await busy()
    h.script.sendKeysResult = cannedBusyResult({ launch_token: null })
    h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult({ launch_token: null }))
    await h.step()
    const intent = h.intent()
    for (const state of ['ended', 'pending', 'waiting'] as const) {
      h.row = { ...h.row, state }
      await h.advance()
      expect(await h.step()).toBe('waiting')
    }
    h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult({ class: 'delivered_confirmed', final: true,
      reason: 'exact_intake', wait: null, launch_token: 'resumed-launch', session_id: 'result-session' }))
    await h.advance()
    expect(await h.step()).toBe('delivered')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toEqual(Array(4).fill({ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }))
    expect(h.records().at(-1)).toMatchObject({ kind: 'delivered', ad: { launch_token: 'resumed-launch', session_id: 'result-session' } })
  })

  // SR-3.3a/3.5/5.1/6.2/6.3 final reasons, plus unknown future reasons.
  test.each([
    ['delivered_confirmed', 'exact_intake', 'delivered'],
    ['delivered_confirmed', 'wait_turn_raced', 'delivered'],
    ['sent_unconfirmed', 'handed_over_not_proven', 'delivered'],
    ['sent_unconfirmed', 'wait_turn_raced', 'delivered'],
    ['sent_unconfirmed', 'confirmation_off', 'blocked'],
    ['sent_unconfirmed', 'launch_ended', 'blocked'],
    ['sent_unconfirmed', 'transport_uncertain', 'blocked'],
    ['sent_unconfirmed', 'admission_unknown', 'blocked'],
    ['sent_unconfirmed', 'future_reason', 'blocked'],
    ['not_started', 'record_deleted', 'blocked'],
    ['not_started', 'conversation_replaced', 'blocked'],
  ] as const)('Final %s/%s becomes %s without resend', async (klass, reason, action) => {
    const h = await busy()
    h.script.sendKeysResult = cannedBusyResult({ class: klass, final: true, reason, wait: null })
    expect(await h.step()).toBe(action)
    expect(h.queue.openCount('alpha')).toBe(action === 'delivered' ? 0 : 1)
    expect(h.completions).toBe(action === 'delivered' ? 1 : 0)
    expect(h.notices.length).toBe(action === 'blocked' ? 1 : 0)
    if (action === 'blocked') {
      await h.advance(600000); expect(await h.step()).toBe('blocked')
      expect(h.notices).toHaveLength(1)
    } else expect(h.records().at(-1)).toMatchObject({ kind: 'delivered', ad: { launch_token: 'launch-a', session_id: 'session' } })
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.infos.filter(line => line.startsWith('covered-delivery-held:'))).toEqual([])
  })

  test.each(['record_deleted', 'conversation_replaced'])('Final safe not_started/%s retries only after 60 seconds with a new ID', async reason => {
    const h = await busy()
    h.script.sendKeysResult = cannedBusyResult({ class: 'not_started', final: true, reason, resend_safe: true, retry_with: 'new_id', wait: null })
    expect(await h.step()).toBe('waiting'); const first = h.intent()
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS - 1); await h.step()
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    await h.advance(1); await h.step()
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    expect(h.calls.sendKeysCalls[1]!.delivery_request_id).not.toBe(first.delivery_request_id)
    expect(h.calls.sendKeysCalls[1]!.caller_uuid).toBe(first.caller_uuid)
    expect(h.infos).toEqual([])
  })
  test.each([
    { resend_safe: false, retry_with: 'new_id' },
    { resend_safe: true, retry_with: 'none' },
  ] as const)('not_started needs both safety facts %j', async facts => {
    const h = await busy()
    h.script.sendKeysResult = cannedBusyResult({ class: 'not_started', final: true, reason: 'record_deleted', wait: null, ...facts })
    expect(await h.step()).toBe('blocked')
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
  })

  test.each(['agent_command', 'steer_unsupported', 'text_bytes', 'prompt_size', 'text_kind', 'id_conflict', 'retention_expired', 'future_reason'])('CantSend %s blocks and notifies once even with retry facts', async reason => {
    const h = await busy(); h.script.sendKeysError = errCantSend({ reason, resend_safe: true, retry_with: 'new_send', limit: { actual: 2, allowed: 1 } })
    expect(await h.step()).toBe('blocked')
    expect(h.records().at(-1)).toMatchObject({ kind: 'submission-blocked', reason: 'cant_send:' + reason })
    await h.advance(600000); expect(await h.step()).toBe('blocked')
    expect(h.calls.sendKeysCalls).toHaveLength(1); expect(h.notices).toHaveLength(1)
  })
  test.each(['held_count', 'held_bytes'])('capacity %s backs off 5/10/20/40/60/60 seconds with distinct IDs', async reason => {
    const h = await busy(); h.script.sendKeysError = errCantSend({ reason, resend_safe: true, retry_with: 'new_send' })
    await h.step()
    for (const [index, delay] of NOT_NOW_RETRY_MS.concat([60000]).entries()) {
      const count = h.calls.sendKeysCalls.length
      await h.advance(delay - 1); await h.step(); expect(h.calls.sendKeysCalls).toHaveLength(count)
      await h.advance(1); await h.step(); expect(h.calls.sendKeysCalls).toHaveLength(count + 1)
    }
    expect(new Set(h.calls.sendKeysCalls.map(p => p.delivery_request_id)).size).toBe(h.calls.sendKeysCalls.length)
    expect(h.calls.getDeliveryCalls).toEqual([]); expect(h.notices).toEqual([])
  })
  test.each(['held_count', 'held_bytes', 'agent_not_covered'])('CantSend %s without safe/new_send facts blocks', async reason => {
    const h = await busy(); h.script.sendKeysError = errCantSend({ reason })
    expect(await h.step()).toBe('blocked')
  })
  test.each([undefined, 'covered', 'not_covered'] as const)('agent_not_covered fallback requires a fresh uncovered row (%s)', async coverage => {
    const h = await busy(); let reads = 0
    h.read(async () => ++reads <= 2 ? h.row : coverage === undefined ? undefined : { ...h.row, busy_send: coverage })
    h.script.sendKeysError = errCantSend({ reason: 'agent_not_covered', resend_safe: true, retry_with: 'new_send' })
    expect(await h.step()).toBe(coverage === 'not_covered' ? 'legacy' : 'waiting')
    expect(h.records().at(-1)!.kind).toBe('refused')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
  })

  test.each(['local-budget', 'uncertain-dispatch'] as const)('%s retires only a proven unsent intent', async mode => {
    const h = await busy()
    if (mode === 'local-budget') h.call(async () => { throw new DeliveryBudgetWait(1) })
    else h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step())
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(mode === 'local-budget' ? 1 : 0)
    h.call(async (_verb, run) => run(h.client)); h.script.sendKeysError = undefined
    if (mode === 'uncertain-dispatch') h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult())
    await h.advance(); await h.step()
    expect(h.calls.getDeliveryCalls).toHaveLength(mode === 'local-budget' ? 0 : 1)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
  })
  test.each(['send-keys', 'get-delivery'] as const)('malformed %s blocks durably instead of NOT_NOW retries', async verb => {
    const h = await busy()
    if (verb === 'send-keys') h.script.sendKeysError = errInvalidFlags(verb)
    else { await h.step(); await h.advance(); h.script.getDeliveryError = errInvalidFlags(verb) }
    expect(await h.step()).toBe('blocked')
    expect(h.notices).toHaveLength(1)
    h.resetAdapter(); await h.advance(600000); expect(await h.step()).toBe('blocked')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.notices).toHaveLength(2)
    expect(h.notices[1]).toEqual(h.notices[0])
    await h.step(); expect(h.notices).toHaveLength(2)
    expect(h.logs.join()).toContain('CSCB bug: malformed covered')
  })
  test.each(['unknown', 'retention_expired'] as const)('%s lookup remains lookup-only through restart and capability loss', async lookup => {
    const h = await busy(); await h.step(); const intent = h.intent()
    h.resetAdapter(); h.row = { ...h.row, busy_send: 'not_covered' }
    h.script.getDeliveryResult = cannedDeliveryLookup(null, lookup)
    expect(await h.step()).toBe('waiting')
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); await h.step()
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toEqual(Array(2).fill({ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }))
    expect(h.notices).toHaveLength(1); expect(h.queue.openCount('alpha')).toBe(1)
  })

  test('pre-send read failure is proven local refusal and can use a new ID', async () => {
    const h = await busy(); let reads = 0
    h.read(async () => { if (++reads === 2) throw new Error('fresh row unavailable'); return h.row })
    await expectRejectionToThrow(h.step(), 'fresh row unavailable')
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.records().at(-1)!.kind).toBe('refused')
    await h.advance(); await h.step()
    expect(h.calls.sendKeysCalls).toHaveLength(1); expect(h.calls.getDeliveryCalls).toEqual([])
    expect(h.calls.sendKeysCalls[0]!.delivery_request_id).toContain('/retry-')
  })
})

describe('b.r6d regression: production engine path selection', () => {
  test('b.r6d C4 a private caller temp fsync failure retains accepted work without covered submission', async () => {
    const paths = new Map<number, string>()
    const seam = { ...fs,
      openSync(...args: Parameters<typeof fs.openSync>) { const fd = fs.openSync(...args); paths.set(fd, String(args[0])); return fd },
      fsyncSync(fd: number) { if (paths.get(fd)?.includes('caller-uuid.') && paths.get(fd)?.endsWith('.tmp')) throw new Error('caller temp fsync'); fs.fsyncSync(fd) },
    } as typeof fs
    const h = await harness({ queueFs: seam })
    h.p().row.busy_send = 'covered'
    await h.accept()
    await h.tick()
    expect(h.keyCalls()).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
    expect(h.records().some(record => record.kind === 'submitted')).toBe(false)
    expect(h.errors.some(error => error instanceof Error && error.message.includes('caller temp fsync'))).toBe(true)
  })
  test.each(['outstanding', 'delivered', 'refused', 'blocked'] as const)('b.r6d C2 shared custody predicate distinguishes %s history', async state => {
    const { hasUnresolvedCoveredCustody } = await import('../src/covered-delivery.ts')
    const h = await harness(), item = await h.accept('firstsecond', 'alpha', ['first', 'second'])
    const seq = item.accepted.seq
    await h.queue.append('alpha', { v: 1, kind: 'submitted', seq, attempt: 1, part: 1, at: 1000,
      caller_uuid: h.queue.callerUuid!(), delivery_request_id: 'predicate-request', instance_id: 'cscb_alpha', launch_token: 'launch-a', session_id: 'session' })
    if (state === 'delivered') await h.queue.append('alpha', { v: 1, kind: 'delivered', seq, part: 1, at: 1001, receipt: { path: 'AD', uuid: 'request' } })
    if (state === 'refused') await h.queue.append('alpha', { v: 1, kind: 'refused', seq, attempt: 1, at: 1001 })
    if (state === 'blocked') await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq, attempt: 1, at: 1001, reason: 'uncertain' })
    expect(hasUnresolvedCoveredCustody(h.queue.item('alpha', seq)!)).toBe(state === 'outstanding' || state === 'blocked')
  })
  test.each(['coverage-change', 'safe-refusal'] as const)('b.r6d C2 completed covered part permits multipart legacy %s without resending part 1', async mode => {
    const h = await harness(), client = h.client(), row = h.p().row
    row.busy_send = 'covered'
    const legacySend = client.sendKeys.bind(client), coveredTexts: string[] = []
    client.sendKeys = async params => {
      if (!params.send_mode) return legacySend(params)
      coveredTexts.push(params.text!)
      if (params.text === 'second') {
        row.busy_send = 'not_covered'
        throw errCantSend({ reason: 'agent_not_covered', resend_safe: true, retry_with: 'new_send' })
      }
      if (mode === 'coverage-change') row.busy_send = 'not_covered'
      return cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'confirmed', wait: null })
    }
    const item = await h.accept('firstsecond', 'alpha', ['first', 'second'])
    await h.tick()
    expect(h.queue.item('alpha', item.accepted.seq)!.records.some(r => r.kind === 'delivered' && r.part === 1)).toBe(true)
    await h.until(() => h.queue.item('alpha', item.accepted.seq)!.delivered)
    expect(coveredTexts).toEqual(mode === 'safe-refusal' ? ['first', 'second'] : ['first'])
    expect(h.textCalls().map(call => call.params.text)).toEqual(['second'])
    expect(h.keyCalls().filter(call => call.params.key === 'Enter')).toHaveLength(1)
    expect(h.events.filter(event => event.type === 'item-delivered')).toHaveLength(1)
    if (mode === 'safe-refusal') expect(h.records().some(r => r.kind === 'refused')).toBe(true)
  })
  test('b.r6d C2 unresolved covered custody still prevents raw replay and FIFO overtaking', async () => {
    const h = await harness(), client = h.client(), covered: string[] = []
    h.p().row.busy_send = 'covered'
    client.sendKeys = async params => { covered.push(params.text!); throw errCallTimeout('send-keys') }
    client.getDelivery = async () => cannedDeliveryLookup(null, 'unknown')
    await h.accept('first'); await h.accept('second')
    await h.tick(); h.p().row.busy_send = 'not_covered'
    await h.advance(120000)
    expect(covered).toEqual(['first']); expect(h.queue.openCount('alpha')).toBe(2)
    expect(h.records().some(r => r.kind === 'delivered')).toBe(false)
  })
  test.each(['not_covered', 'covered'] as const)('fresh get busy_send=%s selects the appropriate transport', async coverage => {
    const calls = makeStubCallLog()
    const script = { ...calls, sendKeysResult: cannedBusyResult() }
    const client = makeStubClient(script)
    const h = await harness({ clientFor: async () => client })
    const row = { ...h.p().row, busy_send: coverage }
    client.get = async params => { calls.getCalls.push(params); return row }
    await h.accept('original bytes')
    await h.tick()
    if (coverage === 'covered') {
      expect(calls.sendKeysCalls[0]).toMatchObject({ send_mode: 'steer_turn', confirmed_delivery: true })
      expect(calls.sendKeysCalls).toEqual([{ instance_id: row.instance_id, text: 'original bytes', send_mode: 'steer_turn', confirmed_delivery: true,
        caller_uuid: h.queue.callerUuid!(), delivery_request_id: 'cscb/alpha/' + h.queue.item('alpha', 1)!.accepted.item_id + '/1' }])
      expect(h.records().some(r => r.kind === 'submitted')).toBe(true)
      expect(h.queue.openCount('alpha')).toBe(1)
    } else expect(calls.sendKeysCalls[0]).toEqual({ instance_id: row.instance_id, text: 'original bytes', no_enter: true })
  })

  test.each(['before-text', 'before-enter'] as const)('capability change %s prevents stale raw-key dispatch', async boundary => {
    const h = await harness(); const client = h.client(); let keys = 0
    client.sendKeys = async params => { keys++; h.calls.push({ key: 'alpha', verb: 'send-keys', at: h.clock.now(), params }); return {} }
    let reads = 0
    client.get = async () => ({ ...h.p().row, busy_send: ++reads >= (boundary === 'before-text' ? 2 : 4) ? 'covered' : 'not_covered' })
    await h.accept(); await h.tick(); await h.advance(ENTER_DELAY_MS + 1)
    expect(h.keyCalls().filter(c => c.params.key)).toEqual([])
    if (boundary === 'before-text') expect(h.keyCalls().filter(c => c.params.no_enter)).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(1)
  })
})

describe('b.b7m unknown covered delivery recovery', () => {
  const delivered = () => cannedBusyResult({ class: 'delivered_confirmed', final: true, wait: null })
  async function uncertain() {
    const h = await busy()
    h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step())
    h.script.sendKeysError = undefined
    h.script.getDeliveryResult = cannedDeliveryLookup(null, 'unknown')
    await h.advance()
    return h
  }
  test.each(['not-ready', 'missing-row', 'throwing-read', 'changed-guard'] as const)('F1 transient %s waits without notice or spent budget, then recovers', async mode => {
    const h = await uncertain()
    if (mode === 'not-ready') h.ready(false)
    else h.read(async () => {
      if (mode === 'throwing-read') throw new Error('fresh row unavailable')
      if (mode === 'changed-guard') h.ready(false)
      return mode === 'missing-row' ? undefined : h.row
    })
    expect(await h.step()).toBe('waiting')
    expect(h.notices).toEqual([])
    expect(h.infos).toEqual([])
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS - 1)
    expect(await h.step()).toBe('waiting')
    expect(h.calls.getDeliveryCalls).toHaveLength(1)
    h.ready(true); h.read(async () => h.row); h.script.sendKeysResult = delivered()
    await h.advance(1); expect(await h.step()).toBe('delivered')
    expect(h.notices).toEqual([])
    expect(h.infos).toEqual([h.module.buildCoveredUnknownRepeatLog(h.intent().delivery_request_id, 1)])
  })
  test('F1 a transient wait followed by exhausted repeats posts exactly one notice', async () => {
    const h = await uncertain()
    h.ready(false); await h.step(); h.ready(true)
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS)
    h.script.sendKeysError = errCallTimeout('send-keys')
    for (const delay of NOT_NOW_RETRY_MS) { await expectRejectionToThrow(h.step()); await h.advance(delay) }
    await h.step(); await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); await h.step()
    expect(h.notices).toHaveLength(1)
    expect(h.calls.sendKeysCalls).toHaveLength(1 + h.module.COVERED_UNKNOWN_REPEAT_LIMIT)
  })
  test.each(['uncovered', 'fresh-uncovered', 'missing-fixed'] as const)('F1 %s exhausts repeat authority permanently and shares bound notice dedup', async mode => {
    const h = await uncertain()
    if (mode === 'uncovered') h.row = { ...h.row, busy_send: 'not_covered' }
    if (mode === 'fresh-uncovered') h.read(async () => ({ ...h.row, busy_send: 'not_covered' }))
    const step = () => h.step(mode === 'missing-fixed' ? { item: { ...h.queue.item('alpha', h.seq)!, fixed: undefined } } : {})
    expect(await step()).toBe('waiting')
    expect(h.notices).toHaveLength(1)
    h.row = { ...h.row, busy_send: 'covered' }; h.read(async () => h.row)
    h.script.sendKeysResult = delivered()
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.notices).toHaveLength(1)
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); await step()
    expect(h.notices).toHaveLength(1)
    h.script.getDeliveryResult = cannedDeliveryLookup(delivered())
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('delivered')
    expect(h.records().some(r => ['refused', 'submission-blocked', 'sent'].includes(r.kind))).toBe(false)
  })
  test('F1 the bound and a later uncovered lookup share one notice', async () => {
    const h = await uncertain(); h.script.sendKeysError = errCallTimeout('send-keys')
    for (const delay of NOT_NOW_RETRY_MS) { await expectRejectionToThrow(h.step()); await h.advance(delay) }
    await h.step()
    h.row = { ...h.row, busy_send: 'not_covered' }
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); await h.step()
    expect(h.notices).toHaveLength(1)
    h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult({ class: 'sent_unconfirmed', final: true, reason: 'admission_unknown', wait: null }))
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('blocked')
    expect(h.notices).toHaveLength(1)
  })
  test('F1 a missing-client notice for a submitted pair also forbids later repeats', async () => {
    const h = await uncertain()
    expect(await h.step({ client: async () => ({ ...h.client, getDelivery: undefined }) })).toBe('blocked')
    expect(h.notices).toHaveLength(1)
    h.script.sendKeysResult = delivered()
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    h.script.getDeliveryResult = cannedDeliveryLookup(delivered())
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('delivered')
    expect(h.notices).toHaveLength(1)
  })
  test.each(['budget', 'client', 'wrapper'] as const)('F2 pre-dispatch %s failures spend no repeat slots or info lines', async mode => {
    const h = await uncertain()
    h.call(async (verb, run) => {
      if (verb === 'send-keys') throw mode === 'budget' ? new DeliveryBudgetWait(1) : new Error(`${mode} unavailable before dispatch`)
      return run(h.client)
    })
    for (const delay of NOT_NOW_RETRY_MS) { await expectRejectionToThrow(h.step()); await h.advance(delay) }
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.infos).toEqual([]); expect(h.notices).toEqual([])
    h.call(async (_verb, run) => run(h.client)); h.script.sendKeysResult = delivered()
    expect(await h.step()).toBe('delivered')
    expect(h.infos).toEqual([h.module.buildCoveredUnknownRepeatLog(h.intent().delivery_request_id, 1)])
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
  })
  test.each(['uncertain', 'refused'] as const)('F3 slow %s failures wait the full backoff after completion', async mode => {
    const h = await uncertain()
    let duration: number = NOT_NOW_RETRY_MS[0]
    h.script.sendKeysFn = async () => {
      await h.advance(duration)
      throw mode === 'uncertain' ? errCallTimeout('send-keys') : errCantSend({ reason: 'held_count', resend_safe: true, retry_with: 'new_send' })
    }
    for (const [index, delay] of NOT_NOW_RETRY_MS.entries()) {
      duration = delay
      if (mode === 'uncertain') await expectRejectionToThrow(h.step())
      else expect(await h.step()).toBe('waiting')
      expect(h.calls.sendKeysCalls).toHaveLength(index + 2)
      expect(await h.step()).toBe('waiting')
      await h.advance(delay - 1); expect(await h.step()).toBe('waiting')
      expect(h.calls.getDeliveryCalls).toHaveLength(index + 1)
      await h.advance(1)
    }
    expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1 + h.module.COVERED_UNKNOWN_REPEAT_LIMIT)
    expect(h.notices).toHaveLength(1)
  })
  test('U1 repeats exact params without new custody records, then delivers FIFO successor', async () => {
    const h = await uncertain(), original = { ...h.calls.sendKeysCalls[0]! }
    const next = await h.queue.accept('alpha', injectedInput({ text: 'FIFO successor' }))
    if (next.status !== 'accepted') throw new Error('accept failed')
    await h.queue.append('alpha', { v: 1, kind: 'fixed', seq: next.seq, parts: ['FIFO successor'] })
    h.script.sendKeysResult = delivered()
    expect(await h.step()).toBe('delivered')
    expect(h.calls.sendKeysCalls).toEqual([original, original])
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
    expect(h.notices).toEqual([])
    await h.advance()
    expect(await h.step({ item: h.queue.item('alpha', next.seq)! })).toBe('delivered')
    expect(h.calls.sendKeysCalls.map(p => p.text)).toEqual([original.text, original.text, 'FIFO successor'])
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([h.seq, next.seq])
    expect(h.queue.openCount('alpha')).toBe(0)
  })
  test('U2 a held repeat is reconciled by found lookups without further repeats', async () => {
    const h = await uncertain()
    h.script.sendKeysResult = cannedBusyResult()
    expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult())
    await h.advance(NOT_NOW_RETRY_MS[0]); expect(await h.step()).toBe('waiting')
    h.script.getDeliveryResult = cannedDeliveryLookup(delivered())
    await h.advance(); expect(await h.step()).toBe('delivered')
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    expect(h.calls.getDeliveryCalls).toHaveLength(3)
    expect(h.completions).toBe(1)
  })
  test('U3 five uncertain repeats back off, then hold with one notice and lookup-only recovery', async () => {
    const h = await uncertain(), original = { ...h.calls.sendKeysCalls[0]! }
    expect(h.module.COVERED_UNKNOWN_REPEAT_LIMIT).toBe(5)
    h.script.sendKeysError = errCallTimeout('send-keys')
    for (const [index, delay] of NOT_NOW_RETRY_MS.entries()) {
      await expectRejectionToThrow(h.step())
      expect(h.calls.sendKeysCalls).toHaveLength(index + 2)
      expect(h.calls.getDeliveryCalls).toHaveLength(index + 1)
      expect(h.notices).toEqual([])
      await h.advance(delay - 1); expect(await h.step()).toBe('waiting')
      expect(h.calls.sendKeysCalls).toHaveLength(index + 2)
      await h.advance(1)
    }
    expect(await h.step()).toBe('waiting')
    for (let cycle = 0; cycle < 2; cycle++) { await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('waiting') }
    expect(h.calls.sendKeysCalls).toEqual(Array(6).fill(original))
    expect(h.calls.getDeliveryCalls).toHaveLength(8)
    expect(h.infos).toHaveLength(5)
    h.infos.forEach((line, i) => { expect(line).toBe(h.module.buildCoveredUnknownRepeatLog(original.delivery_request_id!, i + 1)); expect(line).not.toContain(original.text!) })
    expect(h.logs.filter(line => line.includes('repeat limit'))).toHaveLength(1)
    expect(h.notices).toHaveLength(1)
    assertNoLeak([h.infos, h.logs, h.notices])
    expect(h.records().filter(r => ['refused', 'submission-blocked', 'sent'].includes(r.kind))).toEqual([])
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    h.script.getDeliveryResult = cannedDeliveryLookup(delivered())
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('delivered')
    expect(h.calls.sendKeysCalls).toHaveLength(6)
  })
  test.each(['held_count', 'held_bytes', 'agent_not_covered'])('U4 repeat %s backs off without retiring original or using legacy', async reason => {
    const h = await uncertain()
    h.script.sendKeysError = errCantSend({ reason, resend_safe: true, retry_with: 'new_send' })
    expect(await h.step()).toBe('waiting')
    await h.advance(NOT_NOW_RETRY_MS[0] - 1); expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    await h.advance(1); expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toEqual(Array(3).fill(h.calls.sendKeysCalls[0]))
    expect(h.logs).toContain(h.module.buildCoveredRepeatRefusalLog(h.intent().delivery_request_id, reason))
    assertNoLeak([h.logs, h.infos, h.notices])
    expect(h.records().filter(r => ['refused', 'submission-blocked', 'sent'].includes(r.kind))).toEqual([])
    expect(h.notices).toEqual([])
  })
  test.each([
    { reason: 'retention_expired', resend_safe: true },
    { reason: 'id_conflict', resend_safe: true },
    { reason: 'held_count', resend_safe: false },
  ])('U4 unsafe repeat refusal %j blocks durably once', async details => {
    const h = await uncertain()
    h.script.sendKeysError = errCantSend({ ...details, retry_with: 'new_send' })
    expect(await h.step()).toBe('blocked')
    await h.advance(600000); expect(await h.step()).toBe('blocked')
    expect(h.records().filter(r => r.kind === 'submission-blocked')).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
    expect(h.notices).toHaveLength(1)
    expect(h.calls.sendKeysCalls).toHaveLength(2)
  })
  test('U4 malformed repeat blocks as a CSCB bug', async () => {
    const h = await uncertain(); h.script.sendKeysError = errInvalidFlags('send-keys')
    expect(await h.step()).toBe('blocked')
    expect(h.logs.join()).toContain('CSCB bug: malformed covered send-keys')
    expect(h.records().filter(r => r.kind === 'submission-blocked')).toHaveLength(1)
    expect(h.notices).toHaveLength(1)
  })
  test('U4 Final not_started from the repeat preserves the new-ID path', async () => {
    const h = await uncertain()
    h.script.sendKeysResult = cannedBusyResult({ class: 'not_started', final: true, resend_safe: true, retry_with: 'new_id', wait: null })
    expect(await h.step()).toBe('waiting')
    expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    h.script.sendKeysResult = delivered()
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('delivered')
    expect(h.calls.sendKeysCalls[2]!.delivery_request_id).toContain('/retry-')
  })
  test('U5 a late original and repeat share one AD Message and one delivered record', async () => {
    const h = await busy(), owners = new Map<string, ReturnType<typeof delivered>>()
    const admit = (params: typeof h.calls.sendKeysCalls[number]) => {
      const pair = JSON.stringify([params.caller_uuid, params.delivery_request_id])
      if (!owners.has(pair)) owners.set(pair, delivered())
      return owners.get(pair)!
    }
    h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step())
    const lateOriginal = h.calls.sendKeysCalls[0]!
    h.script.sendKeysError = undefined
    h.script.sendKeysFn = admit
    h.script.getDeliveryFn = params => cannedDeliveryLookup(owners.get(JSON.stringify([params.caller_uuid, params.delivery_request_id])) ?? null, owners.size ? 'found' : 'unknown')
    await h.advance(); expect(await h.step()).toBe('delivered')
    admit(lateOriginal)
    expect(owners.size).toBe(1)
    expect(h.calls.sendKeysCalls).toEqual([lateOriginal, lateOriginal])
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
    expect(h.completions).toBe(1)
  })
  test.each(['uncovered', 'not-ready', 'fresh-uncovered', 'guard-changed'] as const)('U6 %s keeps lookup-only', async mode => {
    const h = await uncertain()
    if (mode === 'uncovered') h.row = { ...h.row, busy_send: 'not_covered' }
    if (mode === 'not-ready') h.ready(false)
    if (mode === 'fresh-uncovered') h.read(async () => ({ ...h.row, busy_send: 'not_covered' }))
    if (mode === 'guard-changed') h.read(async () => { h.ready(false); return h.row })
    expect(await h.step()).toBe('waiting')
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toHaveLength(2)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
  })
  test('U7 a genuinely new Pair starts its own same-pair repeat allowance', async () => {
    const h = await uncertain()
    h.script.sendKeysError = errCallTimeout('send-keys')
    for (const delay of NOT_NOW_RETRY_MS) { await expectRejectionToThrow(h.step()); await h.advance(delay) }
    expect(await h.step()).toBe('waiting')
    h.script.getDeliveryResult = cannedDeliveryLookup(delivered())
    await h.advance(h.module.COVERED_DELIVERY_RETRY_MS); expect(await h.step()).toBe('delivered')
    const next = await h.queue.accept('alpha', injectedInput({ text: 'next head' }))
    if (next.status !== 'accepted') throw new Error('accept failed')
    await h.queue.append('alpha', { v: 1, kind: 'fixed', seq: next.seq, parts: ['next head'] })
    const stepNext = () => h.step({ item: h.queue.item('alpha', next.seq)! })
    await h.advance(); await expectRejectionToThrow(stepNext())
    h.script.sendKeysError = undefined; h.script.sendKeysResult = delivered()
    h.script.getDeliveryResult = cannedDeliveryLookup(null, 'unknown')
    await h.advance(); expect(await stepNext()).toBe('delivered')
    expect(h.calls.sendKeysCalls.slice(-2).map(p => p.delivery_request_id)).toEqual(Array(2).fill(h.calls.sendKeysCalls.at(-1)!.delivery_request_id))
    expect(h.queue.openCount('alpha')).toBe(0)
  })
  test('U7 observing another gated target does not reset an unresolved Pair repeat deadline or spent allowance', async () => {
    const h = await uncertain()
    h.script.sendKeysError = errCallTimeout('send-keys')
    const next = await h.queue.accept('alpha', injectedInput({ text: 'other target' }))
    if (next.status !== 'accepted') throw new Error('accept failed')
    await h.queue.append('alpha', { v: 1, kind: 'fixed', seq: next.seq, parts: ['other target'] })
    const observeNext = () => h.step({ item: h.queue.item('alpha', next.seq)!, ready: () => false })
    await expectRejectionToThrow(h.step())
    const calls = h.calls.sendKeysCalls.length
    await observeNext()
    await h.advance(NOT_NOW_RETRY_MS[0] - 1)
    expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(calls)
    await h.advance(1)
    for (const delay of NOT_NOW_RETRY_MS.slice(1)) {
      await expectRejectionToThrow(h.step())
      await observeNext(); await h.advance(delay)
    }
    expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1 + h.module.COVERED_UNKNOWN_REPEAT_LIMIT)
    await observeNext(); await h.advance(h.module.COVERED_DELIVERY_RETRY_MS)
    expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1 + h.module.COVERED_UNKNOWN_REPEAT_LIMIT)
    expect(h.notices).toHaveLength(1)
    expect(h.calls.sendKeysCalls.every(p => p.delivery_request_id === h.intent().delivery_request_id)).toBe(true)
  })
})

describe('b.r6d covered journal failure boundaries', () => {
  test.each(['before-send', 'after-send'] as const)('process loss %s repeats the same pair after unknown and delivers after durable queue reopen', async boundary => {
    const h = await busy()
    if (boundary === 'before-send') {
      await h.queue.append('alpha', { v: 1, kind: 'submitted', seq: h.seq, part: 1, attempt: 1, at: 1000,
        caller_uuid: h.queue.callerUuid!(), delivery_request_id: 'cscb/alpha/crash/1', instance_id: h.row.instance_id, launch_token: 'launch-a', session_id: h.row.session_id })
    } else { h.script.sendKeysError = errCallTimeout('send-keys'); await expectRejectionToThrow(h.step()) }
    const pair = h.intent()
    await h.restart()
    h.script.getDeliveryResult = cannedDeliveryLookup(null, 'unknown')
    h.script.sendKeysError = undefined
    h.script.sendKeysResult = cannedBusyResult({ class: 'delivered_confirmed', final: true, wait: null })
    expect(await h.step()).toBe('delivered')
    expect(h.calls.sendKeysCalls).toHaveLength(boundary === 'after-send' ? 2 : 1)
    expect(h.calls.sendKeysCalls.at(-1)).toMatchObject({ caller_uuid: pair.caller_uuid, delivery_request_id: pair.delivery_request_id, text: h.queue.item('alpha', h.seq)!.fixed!.parts[0] })
    expect(h.calls.getDeliveryCalls).toEqual([{ caller_uuid: pair.caller_uuid, delivery_request_id: pair.delivery_request_id }])
    expect(h.queue.openCount('alpha')).toBe(0)
  })

  test('a completed handover recovered after a lost send reply completes once without sending again', async () => {
    const h = await busy(); h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step())
    await h.restart()
    h.script.getDeliveryResult = cannedDeliveryLookup(cannedBusyResult({ class: 'sent_unconfirmed', final: true, reason: 'handed_over_not_proven', wait: null }))
    expect(await h.step()).toBe('delivered')
    expect(h.calls.sendKeysCalls).toHaveLength(1); expect(h.completions).toBe(1)
    expect(h.queue.openCount('alpha')).toBe(0)
  })

  test('coverage loss during the submitted fsync retires the unsent intent before any AD dispatch', async () => {
    const paths = new Map<number, string>()
    let h: BusyHarness | undefined, changed = false
    const synced = (fd: number) => {
      const path = paths.get(fd)
      if (h && !changed && path?.endsWith('.jsonl') && fs.readFileSync(path, 'utf8').includes('"kind":"submitted"')) {
        changed = true; h.row = { ...h.row, busy_send: 'not_covered' }
      }
    }
    // The durable journal syncs through fsyncSync or the callback fsync.
    const seam = { ...fs,
      openSync(...args: Parameters<typeof fs.openSync>) { const fd = fs.openSync(...args); paths.set(fd, String(args[0])); return fd },
      fsyncSync(fd: number) { fs.fsyncSync(fd); synced(fd) },
      fsync(fd: number, done: (error: NodeJS.ErrnoException | null) => void) { fs.fsync(fd, error => { if (!error) synced(fd); done(error) }) },
    } as typeof fs
    h = await busy({ fs: seam })
    expect(await h.step()).toBe('waiting')
    expect(changed).toBe(true)
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.records().at(-1)!.kind).toBe('refused')
  })

  test.each(['submitted', 'delivered'] as const)('%s sync failure cannot report completion or authorize replay', async kind => {
    const h = await busy()
    const original = h.queue.append.bind(h.queue)
    let fail = true
    h.queue.append = async (key, record) => { if (record.kind === kind && fail) throw new Error('EIO journal'); await original(key, record) }
    const final = cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'exact_intake', wait: null })
    h.script.sendKeysResult = final
    await expectRejectionToThrow(h.step(), 'EIO journal')
    expect(h.completions).toBe(0)
    expect(h.calls.sendKeysCalls).toHaveLength(kind === 'submitted' ? 0 : 1)
    fail = false; await h.restart()
    h.script.getDeliveryResult = cannedDeliveryLookup(final)
    await h.step()
    expect(h.calls.getDeliveryCalls).toHaveLength(kind === 'delivered' ? 1 : 0)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
  })

  test('caller UUID persistence failure holds before submitted and send', async () => {
    const h = await busy()
    h.queue.callerUuid = () => { throw new Error('EIO caller identity') }
    await expectRejectionToThrow(h.step(), 'EIO caller identity')
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.records().map(r => r.kind)).toEqual(['accepted', 'fixed'])
    expect(h.completions).toBe(0)
  })

  test('an old accepted record gets a stable delivery ID across compaction/reopen', async () => {
    const h = await busy()
    const { item_id: _ignored, ...oldAccepted } = h.queue.item('alpha', h.seq)!.accepted
    const oldItem = { ...h.queue.item('alpha', h.seq)!, accepted: oldAccepted }
    const oldId = h.module.queueItemId(oldItem)
    expect(oldId).toMatch(/^[a-f0-9]{64}$/)
    await h.queue.compact('alpha'); await h.restart()
    expect(h.module.queueItemId({ ...h.queue.item('alpha', h.seq)!, accepted: oldAccepted })).toBe(oldId)
    await h.step({ item: oldItem })
    expect(h.calls.sendKeysCalls[0]!.delivery_request_id).toBe('cscb/alpha/' + oldId + '/1')
  })

  test('legacy ambiguous input is blocked with no new busy-send custody', async () => {
    const h = await busy()
    await h.queue.append('alpha', { v: 1, kind: 'sent', seq: h.seq, attempt: 1, part: 1, send_kind: 'text', at: 1000, session_id: h.row.session_id, transcript_path: '', transcript_size: 0 })
    expect(await h.step()).toBe('blocked')
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.records().some(r => r.kind === 'submitted')).toBe(false)
  })
})

const LEGACY_RECEIPT_BODY_MARKER = 'synthetic-cy9-receipt-private-body'
function auditLegacyDiagnostics(captured: unknown): void {
  assertNoLeak(captured)
  expect(inspect(captured, { depth: null })).not.toContain(LEGACY_RECEIPT_BODY_MARKER)
}
function expectNoRecoveryCommand(notice: string): void {
  expect(clearLatchTermsIn(notice)).toEqual([])
  expect(abandonMessageTermsIn(notice)).toEqual([])
}

describe('b.cy9 legacy input at a covered Launch', () => {
  async function legacy(session = 'old-session') {
    const h = await busy({ input: slackInput({ text: `${LEGACY_RECEIPT_BODY_MARKER} M1` }) })
    legacyDiagnosticAudits.push(() => auditLegacyDiagnostics({ logs: h.logs, infos: h.infos,
      notices: h.noticeDetails.map(n => h.module.buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, n.legacyTs, n.legacyHoldKind)) }))
    await h.queue.append('alpha', { v: 1, kind: 'sent', seq: h.seq, attempt: 1, part: 1, send_kind: 'text', at: 1000,
      session_id: session, transcript_path: '', transcript_size: 0 })
    return h
  }
  test('different-session plain sent is released through the durable covered intent', async () => {
    const h = await legacy()
    h.script.sendKeysFn = params => {
      expect(h.intent()).toMatchObject({ attempt: 2, session_id: h.row.session_id, delivery_request_id: params.delivery_request_id })
      return cannedBusyResult()
    }
    expect(await h.step()).toBe('waiting')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.sendKeysCalls[0]).toMatchObject({ send_mode: 'steer_turn', confirmed_delivery: true, delivery_request_id: h.intent().delivery_request_id })
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.notices).toEqual([])
  })
  test.each(['same session unreadable', 'unknown outcome', 'legacy custody block', 'released legacy custody block', 'missing sent session', 'empty row session', 'item unknownSend'] as const)(
    '%s is held, notices once per head, and makes the same decision after journal replay', async mode => {
      const h = await legacy(mode === 'same session unreadable' ? 'session' : mode === 'missing sent session' ? '' : 'old-session')
      if (mode === 'unknown outcome') await h.queue.append('alpha', { v: 1, kind: 'sent', seq: h.seq, attempt: 2, at: 1000, unknown_outcome: true, quarantine: { path: '/scratch/quarantine', line: 1 } })
      if (mode.includes('custody block')) {
        await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq: h.seq, attempt: 1, at: 1000, reason: 'ad-input-unconfirmed' })
        if (mode === 'released legacy custody block') await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq: h.seq, attempt: 1, at: 1001, reason: 'ad-input-new-launch' })
      }
      if (mode === 'empty row session') h.row.session_id = ''
      const step = () => h.step(mode === 'item unknownSend' ? { item: { ...h.queue.item('alpha', h.seq)!, unknownSend: true } } : {})
      for (let run = 0; run < 2; run++) {
        expect(await step()).toBe('blocked')
        expect(h.noticeDetails).toHaveLength(run + 1)
        expect(h.logs).toHaveLength(run + 1)
        await h.advance()
        expect(await step()).toBe('blocked')
        expect(h.noticeDetails).toHaveLength(run + 1)
        expect(h.logs).toHaveLength(run + 1)
        expect(h.noticeDetails.at(-1)).toMatchObject({ legacyTs: slackInput().ts })
        expect(h.logs.at(-1)).toContain(slackInput().ts!)
        expect(h.calls.sendKeysCalls).toEqual([])
        expect(h.records().filter(r => r.kind === 'submitted')).toEqual([])
        await h.restart()
      }
      assertNoLeak([h.logs, h.noticeDetails])
    })
  test.each(['before intent', 'before send'] as const)('fresh row reverting to the legacy session %s prevents dispatch', async boundary => {
    const h = await legacy(); let reads = 0
    h.read(async () => ++reads >= (boundary === 'before intent' ? 1 : 2) ? { ...h.row, session_id: 'old-session' } : h.row)
    expect(await h.step()).toBe('blocked')
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.noticeDetails).toHaveLength(1)
    if (boundary === 'before intent') expect(h.records().filter(r => r.kind === 'submitted')).toEqual([])
    else expect(h.records().filter(r => r.kind === 'refused')).toHaveLength(1)
    // An explicitly retired, unsent intent grants no future release proof.
    h.row.session_id = 'old-session'; h.read(async () => h.row)
    await h.advance()
    expect(await h.step()).toBe('blocked')
    expect(h.calls.sendKeysCalls).toEqual([])
  })
  test.each(['next_step', 'after_turn'] as const)('crash after released intent recovers the unseen saved Pair at %s', async timing => {
    const h = await legacy()
    const ad = makeCoveredAdSim({ row: () => h.row, now: h.clock.now })
    h.script.sendKeysFn = ad.sendKeysFn; h.script.getDeliveryFn = ad.getDeliveryFn
    const step = (extra: Parameters<typeof h.step>[0] = {}) => h.step({ busySendTiming: timing, ...extra })
    // Cancellation models process loss: the live catch cannot append refusal.
    let current = true
    h.read(async () => { if (h.intent()) { current = false; throw Error('simulated crash after intent') }; return h.row })
    await expectRejectionToThrow(step({ current: () => current }))
    const intent = h.intent()
    expect(intent).toBeDefined()
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
    await h.restart()
    // Even a same-session row now cannot re-evaluate the old legacy hold.
    h.row.session_id = 'old-session'; h.read(async () => h.row)
    expect(ad.result({ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id })).toBeUndefined()
    expect(await step()).toBe('waiting')
    expect(h.calls.getDeliveryCalls).toEqual([{ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }])
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.sendKeysCalls[0]).toMatchObject({ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id,
      send_mode: timing === 'after_turn' ? 'wait_turn' : 'steer_turn' })
    expect(ad.admissions.map(m => m.pair)).toEqual([{ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }])
    expect(ad.batches).toEqual([])
    const taken = timing === 'after_turn' ? ad.turnEnd() : ad.boundary()
    expect(taken.map(m => m.body)).toEqual([h.queue.item('alpha', h.seq)!.fixed!.parts[0]!])
    await h.advance()
    expect(await step()).toBe('delivered')
    expect(h.records().filter(r => r.kind === 'submitted')).toEqual([intent])
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
    expect(ad.admissions).toHaveLength(1)
    expect(ad.batches.flat()).toHaveLength(1)
    expect(h.notices).toEqual([])
    expect(h.calls.sendKeysCalls).toHaveLength(1)
  })
})

describe('b.cy9 round 2 receipt decision at a covered Launch', () => {
  async function fixture(rig: 'adapter' | 'engine', timing: 'next_step' | 'after_turn' = 'next_step', recordedPath = true, observe = true, text = `${LEGACY_RECEIPT_BODY_MARKER} M1`, beforeSend = '') {
    const notices: string[] = [], infos: string[] = [], calls = makeStubCallLog()
    const input = slackInput({ text })
    let engine: EngineHarness | undefined, adapter: BusyHarness | undefined, current = true, stopping: Promise<void> | undefined
    const script: StubClientOptions = { ...calls, getFn: () => adShapedRow(engine!.p().row) }
    if (rig === 'engine') engine = await harness({ onInfo: (_key, message) => infos.push(message), busySendTiming: () => timing, clientFor: async () => makeStubClient(script),
      onCoveredBlocked: (key, _reason, ts, _seq, kind) => notices.push(buildCoveredDeliveryBlockedNotice({ key }, ts, kind)) })
    else adapter = await busy({ input })
    const queue = () => engine?.queue ?? adapter!.queue
    const row = engine?.p().row ?? adapter!.row
    const path = engine?.p().path ?? join(adapter!.root, 'legacy-session.jsonl')
    writeTranscript(path, endedTurn())
    if (beforeSend) fs.appendFileSync(path, beforeSend)
    Object.assign(row, { busy_send: 'covered', session_id: 'legacy-session', jsonl_path: recordedPath ? path : '', transcript_status: 'present' })
    delete row.launch_started_at
    const accepted = engine ? await engine.queue.accept('alpha', input) : undefined
    if (accepted && accepted.status !== 'accepted') throw Error('fixture acceptance failed')
    const seq = accepted?.seq ?? adapter!.seq
    if (engine) await queue().append('alpha', fixedRecord(seq, [accepted!.item!.accepted.text]))
    await queue().append('alpha', sentRecord(seq, 1, 'text', { at: 0, session_id: row.session_id, transcript_path: recordedPath ? path : '', transcript_size: statSync(path).size }))
    const item = () => queue().item('alpha', seq)!
    const records = () => engine?.records() ?? adapter!.records()
    const selectedScript = engine ? script : adapter!.script
    const selectedCalls = engine ? calls : adapter!.calls
    const clock = engine?.clock ?? adapter!.clock
    const renderedNotices = () => engine ? notices : adapter!.noticeDetails.map(n => buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, n.legacyTs, n.legacyHoldKind))
    const diagnostics = () => ({ logs: adapter?.logs ?? [], infos: adapter?.infos ?? infos, errors: engine?.errors ?? [], notices: renderedNotices() })
    legacyDiagnosticAudits.push(() => auditLegacyDiagnostics(diagnostics()))
    let ordinal = 1, pendingRead = false
    async function observePending(launch: string | null = '1970-01-01T00:00:00.500Z') {
      Object.assign(row, { state: 'pending', launch_started_at: launch })
      adapter?.ready(false)
      if (engine) { await clock.advance(DELIVERY_ROW_POLL_MS); await engine.tick() }
      else await adapter!.step({ busySendTiming: timing })
      row.state = 'waiting'; delete row.launch_started_at; adapter?.ready(true)
      pendingRead = true
    }
    if (observe) await observePending()
    return { engine, adapter, observePending, row, path, seq, item, queue, records, script: selectedScript, calls: selectedCalls,
      clock, diagnostics, notices: renderedNotices,
      simulator() {
        const ad = makeCoveredAdSim({ row: () => row, now: clock.now }), lookupOutcomes: string[] = []
        selectedScript.sendKeysFn = ad.sendKeysFn
        selectedScript.getDeliveryFn = async pair => { const answer = await ad.getDeliveryFn(pair); if (!(answer instanceof Error)) lookupOutcomes.push(answer.lookup); return answer }
        return Object.assign(ad, { lookupOutcomes, release: () => timing === 'after_turn' ? ad.turnEnd() : ad.boundary() })
      },
      async step(target = seq) { if (pendingRead && engine) { pendingRead = false; await clock.advance(DELIVERY_ROW_POLL_MS) }; if (engine) await engine.tick(); else await adapter!.step({ item: queue().item('alpha', target)!, busySendTiming: timing, current: () => current }) },
      cancel() { current = false; if (engine) stopping = engine.engine.stop() },
      async restart() { await stopping; current = true; if (engine) await engine.restartServer(); else await adapter!.restart() },
      async next() { const r = await queue().accept('alpha', injectedInput({ text: `${LEGACY_RECEIPT_BODY_MARKER} M${++ordinal}` })); if (r.status !== 'accepted') throw Error('fixture accept'); await queue().append('alpha', fixedRecord(r.seq, [r.item!.accepted.text])); return r.seq },
    }
  }
  function expectTranscriptWarning(notice: string, log: string, ts: string) {
    expect(notice).toContain('will not clear on its own')
    expect(notice).toBe(buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, ts, 'required-transcript-failure'))
    expectNoRecoveryCommand(notice)
    expect(log).toContain(`ts=${ts}`)
    expect(log).toMatch(/without a valid read or (?:a )?full receipt.*will not clear on its own/i)
    expect(log).toMatch(/check the bot terminal/i)
    expect(log.indexOf(ABANDON_MESSAGE_COMMAND)).toBeGreaterThan(log.toLowerCase().indexOf('check the bot terminal'))
  }

  function incompleteCandidates(line: string) {
    return JSON.parse(line.match(/ incomplete=(\[.*\]) branch=receipt-incomplete$/)![1]!)
  }

  const preWindowDamage = `{${LEAK_SENTINEL} parser-private-detail α🙂\n{}\n`
  const preWindowCut = `{"type":"assistant","uuid":"${LEAK_SENTINEL}","message":`
  for (const rig of ['engine', 'adapter'] as const) for (const timing of ['next_step', 'after_turn'] as const) {
    test.each(['P0', 'P1', 'P2', 'P3', 'P4'] as const)(`b.8ss ${rig} ${timing} %s keeps resend and receipt custody`, async variant => {
      const prefix = variant === 'P1' || variant === 'P2' ? preWindowDamage : variant === 'P4' ? preWindowCut : ''
      const h = await fixture(rig, timing, true, true, undefined, prefix)
      if (variant === 'P3') fs.appendFileSync(h.path, preWindowDamage)
      if (variant === 'P2' || variant === 'P4') appendTranscript(h.path, [{ ...promptEntry(h.item().fixed!.parts[0]), uuid: 'b8ss-own-receipt' }])
      const ad = h.simulator()
      if (variant === 'P3' || variant === 'P4') {
        const next = await h.next()
        for (let life = 0; life < 2; life++) {
          await h.step()
          const line = h.diagnostics().infos.filter(line => line.endsWith('branch=receipt-incomplete')).at(-1)!
          expect(incompleteCandidates(line)).toContainEqual(expect.objectContaining({ path: h.path, required: true, reasons: ['malformed'] }))
          expect(h.notices().at(-1)).toBe(buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, h.item().accepted.ts, 'required-transcript-failure'))
          expect(h.calls.sendKeysCalls).toEqual([])
          expect(h.records().filter(r => r.kind === 'submitted' || r.kind === 'delivered')).toEqual([])
          expect(h.queue().item('alpha', next)!.delivered).toBe(false)
          fs.appendFileSync(h.path, '{}\n')
          if (life === 0) await h.restart()
        }
        return
      }
      await h.step()
      expect(h.calls.sendKeysCalls).toHaveLength(variant === 'P2' ? 0 : 1)
      if (variant === 'P2') {
        expect(h.item().records.filter(r => r.kind === 'delivered')).toMatchObject([{ receipt: { uuid: 'b8ss-own-receipt' } }])
        expect(h.item().records.filter(r => r.kind === 'submitted')).toEqual([])
      } else {
        const intent = h.item().records.find(r => r.kind === 'submitted')!
        expect(intent).toBeDefined()
        // Restart with the intent already durable: reconcile its Pair, never
        // mint another resend ID or return to legacy text/Enter.
        await h.restart(); await h.step()
        expect(h.item().records.filter(r => r.kind === 'submitted')).toEqual([intent])
        expect(h.calls.sendKeysCalls).toHaveLength(1)
        ad.release()
        await h.clock.advance(DELIVERY_ROW_POLL_MS * 2); await h.step()
        expect(h.item().delivered).toBe(true)
        expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
        expect(h.calls.sendKeysCalls).toHaveLength(1)
      }
      expect(h.notices()).toEqual([])
      expect(h.diagnostics().infos.filter(line => line.startsWith('covered-legacy-held:'))).toEqual([])
      expect(h.calls.sendKeysCalls.every(call => call.confirmed_delivery === true && call.delivery_request_id && !call.key && !call.no_enter)).toBe(true)
      assertNoLeak(h.diagnostics())
    })
  }

  for (const caller of ['report', 'submission'] as const) test(`b.8ss ${caller} diagnostics omit pre-window damage while another candidate holds`, async () => {
    const h = await fixture('adapter', 'next_step', true, true, undefined, preWindowDamage)
    const history = join(h.adapter!.root, 'unfinished-history.jsonl')
    fs.writeFileSync(history, '{"unfinished":')
    h.row.prior_sessions = [{ session_id: 'prior', jsonl_path: history }] as GetResult['prior_sessions']
    const { makeAdapter, infos, logs, notices } = await legacyReporter(h, 'incomplete')
    const adapter = makeAdapter()
    const invoke = async () => {
      const input = { key: 'alpha', row: adShapedRow(h.row), item: h.item(), part: 1 }
      if (caller === 'report') expect(adapter.reportLegacyHold(input)).toBe(true)
      else expect(await adapter.step({ ...input, row: { ...input.row, session_id: 'different-session' },
        readRow: async () => adShapedRow(h.row), ready: () => true, client: async () => h.adapter!.client,
        call: (_verb, run) => run(h.adapter!.client), delivered: () => { throw Error('unexpected legacy delivery') },
      })).toBe('blocked')
    }
    await invoke()
    expect(incompleteCandidates(infos.at(-1)!)).toEqual([
      { path: history, origins: ['prior'], required: true, basis: 'history-unknown', reasons: ['unfinished'] },
    ])
    expect(notices).toEqual([buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, h.item().accepted.ts, 'receipt-undecided')])
    await invoke()
    expect(infos).toHaveLength(1); expect(logs).toHaveLength(1); expect(notices).toHaveLength(1)
    // New in-window damage still upgrades this same branch once.
    fs.appendFileSync(h.path, preWindowDamage)
    await invoke()
    expect(incompleteCandidates(infos.at(-1)!)).toEqual([
      { path: h.path, origins: ['current', 'sent'], required: true, basis: 'current', reasons: ['malformed'] },
      { path: history, origins: ['prior'], required: true, basis: 'history-unknown', reasons: ['unfinished'] },
    ])
    expectTranscriptWarning(notices.at(-1)!, logs.at(-1)!, h.item().accepted.ts)
    await invoke()
    expect(infos).toHaveLength(2); expect(logs).toHaveLength(2); expect(notices).toHaveLength(2)
    expect(h.calls.sendKeysCalls).toEqual([])
    assertNoLeak({ infos, logs, notices })
    expect(inspect({ infos, logs, notices }, { depth: null })).not.toContain('parser-private-detail')
  })

  test.each(['first check', 'unfinished', 'no later launch'] as const)(
    'engine b.ebb: malformed resumed line warns once per life (previous state: %s)', async previous => {
      const h = await fixture('engine', 'next_step', true, previous !== 'no later launch')
      const ts = h.item().accepted.ts, next = await h.next()
      expect(h.item().records.find(r => r.kind === 'sent')).toMatchObject({
        session_id: h.row.session_id, transcript_path: h.path, transcript_size: statSync(h.path).size,
      })
      // The resumed session writes its first line directly onto a cut JSON fragment.
      fs.appendFileSync(h.path, `{"type":"assistant","uuid":"${LEAK_SENTINEL}","message":{"role":"assis`)
      const resume = () => appendTranscript(h.path, [promptEntry('resumed unrelated prompt')])
      if (previous !== 'unfinished') resume()
      const branches = () => h.diagnostics().infos.filter(line => line.startsWith('covered-legacy-held:'))
      const errors = h.engine!.errors
      const earlier = previous === 'first check' ? 0 : 1
      if (earlier) {
        await h.step()
        expect(h.notices()).toEqual([buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, ts, 'receipt-undecided')])
        expect(errors).toHaveLength(1)
        expect(describeThrownValue(errors[0])).not.toContain(ABANDON_MESSAGE_COMMAND)
        if (previous === 'unfinished') {
          expect(incompleteCandidates(branches()[0])).toMatchObject([{ path: h.path, reasons: ['unfinished'] }])
          resume()
        } else {
          expect(branches()[0]).toEndWith('branch=no-observed-later-launch')
          await h.observePending()
        }
      }
      for (let life = 1; life <= 2; life++) {
        if (life === 2) { await h.restart(); await h.step() }
        else await h.clock.advance(DELIVERY_ROW_POLL_MS)
        const count = earlier + life
        expect(h.notices()).toHaveLength(count)
        expect(errors).toHaveLength(count)
        expect(errors.at(-1)).toBeInstanceOf(Error)
        const rendered = describeThrownValue(errors.at(-1))
        expect(rendered).toContain(ABANDON_MESSAGE_COMMAND)
        expectTranscriptWarning(h.notices().at(-1)!, rendered, ts)
        expect(incompleteCandidates(branches().at(-1)!)).toMatchObject([
          { path: h.path, required: true, basis: 'current', reasons: ['malformed'] },
        ])
        await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
        // A change of failure reason must not start another warning episode.
        if (life === 2) { fs.unlinkSync(h.path); await h.clock.advance(DELIVERY_ROW_POLL_MS) }
        await h.step()
        expect(branches()).toHaveLength(count)
        expect(h.notices()).toHaveLength(count)
        expect(errors).toHaveLength(count)
        expect(h.calls.sendKeysCalls).toEqual([])
        expect(h.records().filter(r => ['submitted', 'delivered', 'abandoned'].includes(r.kind))).toEqual([])
        expect(h.queue().openCount('alpha')).toBe(2)
        expect(h.queue().item('alpha', next)?.delivered).toBe(false)
      }
      expect(h.notices().join('\n')).not.toContain(h.path)
      expect(inspect(h.diagnostics(), { depth: null })).not.toContain('resumed unrelated prompt')
    })

  test('engine b.ebb: malformed required history alone keeps the ordinary retry notice', async () => {
    const h = await fixture('engine')
    const history = join(h.engine!.root, 'unknown-bound.jsonl')
    h.row.prior_sessions = [{ session_id: 'old', jsonl_path: history }] as GetResult['prior_sessions']
    fs.writeFileSync(history, `{${LEAK_SENTINEL}\n`)
    await h.step()
    const line = h.diagnostics().infos.find(line => line.endsWith('branch=receipt-incomplete'))
    expect(incompleteCandidates(line!)).toMatchObject([
      { path: history, required: true, basis: 'history-unknown', reasons: ['malformed'] },
    ])
    expect(h.notices()).toEqual([buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, h.item().accepted.ts, 'receipt-undecided')])
    expect(h.engine!.errors).toHaveLength(1)
    expect(describeThrownValue(h.engine!.errors[0])).not.toContain(ABANDON_MESSAGE_COMMAND)
    expect(h.calls.sendKeysCalls).toEqual([])
  })

  test('engine b.ebb: a full receipt after a malformed line still delivers without warning or resend', async () => {
    const h = await fixture('engine')
    fs.appendFileSync(h.path, `{${LEAK_SENTINEL}\n`)
    appendTranscript(h.path, [{ ...promptEntry(h.item().fixed!.parts[0]), uuid: 'after-damage' }])
    await h.step()
    expect(h.item().records.filter(r => r.kind === 'delivered')).toMatchObject([{ receipt: { path: h.path, uuid: 'after-damage' } }])
    expect(h.calls.sendKeysCalls).toEqual([])
    expect(h.notices()).toEqual([])
    expect(h.engine!.errors).toEqual([])
    expect(h.diagnostics().infos.filter(line => line.startsWith('covered-legacy-held:'))).toEqual([])
  })

  for (const rig of ['adapter', 'engine'] as const) for (const timing of ['next_step', 'after_turn'] as const) {
    test.each([false, true])(`${rig} ${timing}: round 3 AD-shaped pending to waiting (received=%p)`, async received => {
      const h = await fixture(rig, timing)
      if (received) appendTranscript(h.path, [{ ...promptEntry(h.item().fixed!.parts[0]), uuid: 'r3-legacy-receipt' }])
      const ad = h.simulator()
      await h.step()
      expect(h.row.state).toBe('waiting')
      expect('launch_started_at' in h.row).toBe(false)
      expect(h.calls.sendKeysCalls).toHaveLength(received ? 0 : 1)
      expect(h.item().records.filter(r => r.kind === 'submitted')).toHaveLength(received ? 0 : 1)
      if (!received) {
        ad.release(); await h.clock.advance(DELIVERY_ROW_POLL_MS); await h.step()
        expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
      } else expect(h.item().records.filter(r => r.kind === 'delivered')).toMatchObject([{ receipt: { uuid: 'r3-legacy-receipt' } }])
      expect(h.calls.sendKeysCalls).toHaveLength(received ? 0 : 1)
      expect(h.notices()).toEqual([])
    })
    test.each([false, true])(`${rig} ${timing}: round 3 restart after pending observation (received=%p)`, async received => {
      const h = await fixture(rig, timing)
      if (received) appendTranscript(h.path, [{ ...promptEntry(h.item().fixed!.parts[0]), uuid: 'r3-restart-receipt' }])
      await h.queue().compact('alpha')
      await h.restart()
      const ad = h.simulator()
      await h.step()
      expect(h.calls.sendKeysCalls).toHaveLength(received ? 0 : 1)
      if (!received) { ad.release(); await h.clock.advance(DELIVERY_ROW_POLL_MS); await h.step() }
      expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
      expect(h.notices()).toEqual([])
    })
    test.each(['never pending', 'restart before pending', 'earlier row', 'earlier session', 'earlier instance', 'before send'] as const)(
      `${rig} ${timing}: round 3 %s holds with branch metadata`, async mode => {
        const h = await fixture(rig, timing, true, !['never pending', 'restart before pending', 'before send'].includes(mode))
        if (mode === 'earlier row') h.row.started_at = '1970-01-02T00:00:00Z'
        if (mode === 'earlier session') {
          h.row.session_id = 'another-session'
          await h.queue().append('alpha', sentRecord(h.seq, 2, 'text', { at: 0, session_id: h.row.session_id, transcript_path: h.path }))
        }
        if (mode === 'earlier instance') h.row.instance_id = 'cscb_another'
        if (mode === 'before send') await h.observePending('1970-01-01T00:00:00.000Z')
        if (mode === 'restart before pending' || mode === 'earlier row') await h.restart()
        await h.step()
        expect(h.notices()).toHaveLength(rig === 'engine' && mode === 'earlier instance' ? 0 : 1)
        await h.clock.advance(DELIVERY_ROW_POLL_MS); await h.step()
        expect(h.calls.sendKeysCalls).toEqual([])
        expect(h.item().records.filter(r => r.kind === 'submitted' || r.kind === 'delivered')).toEqual([])
        const branch = h.diagnostics().infos.filter(line => line.startsWith('covered-legacy-held:'))
        if (rig === 'engine' && mode === 'earlier instance') {
          // The engine rejects a foreign Full Row before receipt/absence policy.
          expect(h.notices()).toEqual([])
          expect(branch).toEqual([])
        } else {
          expect(h.notices()).toHaveLength(1)
          expect(h.notices()[0]).toContain('will check it again')
          expect(branch).toEqual([`covered-legacy-held: persona=alpha seq=${h.seq} ts=${h.item().accepted.ts} branch=no-observed-later-launch`])
        }
      })
    test(`${rig} ${timing}: round 3 failed observation write cannot authorize a resend after restart`, async () => {
      const h = await fixture(rig, timing, true, false), append = h.queue().append.bind(h.queue())
      h.queue().append = async (key, record, current) => {
        if (record.kind === 'legacy-launch-observed') throw Error('synthetic observation fsync failure')
        await append(key, record, current)
      }
      try { await h.observePending() } catch { /* adapter propagates; engine retains the read failure */ }
      h.row.state = 'waiting'; delete h.row.launch_started_at
      expect(h.records().some(r => r.kind === 'legacy-launch-observed')).toBe(false)
      await h.restart(); await h.step()
      expect(h.calls.sendKeysCalls).toEqual([])
      expect(h.item().records.filter(r => r.kind === 'submitted' || r.kind === 'delivered')).toEqual([])
      expect(h.notices()).toHaveLength(1)
      expect(h.diagnostics().infos.some(line => line.includes('branch=no-observed-later-launch'))).toBe(true)
    })
    test(`${rig} ${timing}: not received resends once through a durable intent`, async () => {
      const h = await fixture(rig, timing)
      h.script.sendKeysFn = params => {
        expect(h.records().filter(r => r.kind === 'submitted')).toMatchObject([{ seq: h.seq, attempt: 2, delivery_request_id: params.delivery_request_id }])
        return cannedBusyResult()
      }
      await h.step(); await h.step()
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(h.calls.sendKeysCalls[0]).toMatchObject({ send_mode: timing === 'after_turn' ? 'wait_turn' : 'steer_turn', confirmed_delivery: true })
      expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
      expect(h.notices()).toEqual([])
    })
    test(`${rig} ${timing}: received records typed delivery without a Pair and advances the successor`, async () => {
      const h = await fixture(rig, timing), next = await h.next()
      h.script.sendKeysFn = () => {
        expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
        return cannedBusyResult()
      }
      const receipt = { ...promptEntry(h.item().fixed!.parts[0]), uuid: 'legacy-receipt' }
      appendTranscript(h.path, [receipt])
      await h.step()
      expect(h.item().records.filter(r => r.kind === 'delivered')).toMatchObject([{ receipt: { path: h.path, uuid: 'legacy-receipt' } }])
      expect(h.item().records.filter(r => r.kind === 'submitted')).toEqual([])
      if (rig === 'adapter') { expect(h.calls.sendKeysCalls).toEqual([]); await h.step(next) }
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(h.calls.sendKeysCalls[0]!.send_mode).toBe(timing === 'after_turn' ? 'wait_turn' : 'steer_turn')
      expect(h.records().filter(r => r.kind === 'submitted').map(r => r.seq)).toEqual([next])
      expect(h.notices()).toEqual([])
      if (h.engine) expect(h.engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([h.seq])
    })
    test.each(['missing', 'unreadable', 'unparseable', 'partial line', 'no path', 'missing sent session', 'missing row session', 'same life', 'same life fallback', 'later same-life attempt', 'missing launch', 'invalid launch', 'unknown outcome', 'custody block', 'released custody block'] as const)(`${rig} ${timing}: %s stays held once without exposing a command`, async mode => {
      const noObservation = ['missing launch', 'invalid launch', 'same life', 'same life fallback'].includes(mode)
      const h = await fixture(rig, timing, mode !== 'no path', !noObservation)
      if (mode.startsWith('same life')) await h.observePending('1970-01-01T00:00:00.000Z')
      if (mode === 'missing launch') await h.observePending(null)
      if (mode === 'invalid launch') await h.observePending('invalid')
      await h.next()
      if (mode === 'missing') fs.unlinkSync(h.path)
      if (mode === 'unreadable') { fs.unlinkSync(h.path); fs.mkdirSync(h.path) }
      if (mode === 'unparseable') fs.appendFileSync(h.path, `{${LEAK_SENTINEL} parser-private-detail\n`)
      if (mode === 'partial line') fs.appendFileSync(h.path, `{"unfinished":"${LEAK_SENTINEL}`)
      if (mode === 'missing row session') h.row.session_id = ''
      if (mode === 'missing sent session') await h.queue().append('alpha', sentRecord(h.seq, 2, 'text', { at: 0, session_id: '', transcript_path: h.path, transcript_size: statSync(h.path).size }))
      if (mode === 'later same-life attempt') await h.queue().append('alpha', sentRecord(h.seq, 2, 'text', { at: 600, session_id: h.row.session_id, transcript_path: h.path, transcript_size: statSync(h.path).size }))
      if (mode === 'same life fallback') {
        await h.queue().append('alpha', { v: 1, kind: 'submitted', seq: h.seq, part: 1, attempt: 2, at: 0,
          caller_uuid: h.queue().callerUuid!(), delivery_request_id: 'synthetic-refused-pair', instance_id: h.row.instance_id, session_id: h.row.session_id })
        await h.queue().append('alpha', refusedRecord(h.seq, 2))
        await h.queue().append('alpha', sentRecord(h.seq, 3, 'text', { at: 1, session_id: h.row.session_id, transcript_path: h.path, transcript_size: statSync(h.path).size }))
      }
      if (mode === 'unknown outcome') await h.queue().append('alpha', { v: 1, kind: 'sent', seq: h.seq, attempt: 2, at: 0, unknown_outcome: true, quarantine: { path: '/synthetic/quarantine', line: 1 } })
      if (mode.includes('custody block')) {
        await h.queue().append('alpha', { v: 1, kind: 'submission-blocked', seq: h.seq, attempt: 1, at: 0, reason: 'ad-input-unconfirmed' })
        if (mode === 'released custody block') await h.queue().append('alpha', { v: 1, kind: 'submission-blocked', seq: h.seq, attempt: 1, at: 1, reason: 'ad-input-new-launch' })
      }
      if (mode === 'unknown outcome' || mode.includes('custody block')) appendTranscript(h.path, [promptEntry(h.item().fixed!.parts[0])])
      // An empty reference already failed on the fixture's pending-row step.
      // Every other qualifying failure was introduced after that observation.
      if (mode !== 'no path') await h.step()
      const logs = () => h.adapter?.logs ?? h.engine!.errors.map(describeThrownValue)
      expect(h.notices()).toHaveLength(1)
      expect(logs()).toHaveLength(1)
      expect(h.notices()[0]).toContain(h.item().accepted.ts!)
      expect(h.notices()[0]).toContain('held-legacy entry in docs/troubleshooting.md')
      expectNoRecoveryCommand(h.notices()[0]!)
      if (mode === 'unknown outcome' || mode.includes('custody block')) expect(h.notices()[0]).toContain('will not resend it automatically')
      else if (['missing', 'unreadable', 'unparseable', 'no path'].includes(mode)) {
        expectTranscriptWarning(h.notices()[0]!, logs()[0]!, h.item().accepted.ts)
      } else { expect(h.notices()[0]).toContain('will check it again'); expect(h.notices()[0]).not.toContain('will not resend') }
      const branch = mode === 'unknown outcome' ? 'unknown-outcome' : mode.includes('custody block') ? 'custody-block' :
        mode.includes('session') ? 'no-session' : ['same life', 'same life fallback', 'later same-life attempt', 'missing launch', 'invalid launch'].includes(mode) ? 'no-observed-later-launch' : 'receipt-incomplete'
      const branches = () => h.diagnostics().infos.filter(line => line.startsWith('covered-legacy-held:') && line.endsWith('branch=' + branch))
      expect(branches()).toHaveLength(1)
      if (branch === 'receipt-incomplete') {
        const reasons = mode === 'missing' || mode === 'no path' ? ['missing'] : mode === 'unreadable' ? ['io'] : mode === 'unparseable' ? ['malformed'] : ['unfinished']
        expect(incompleteCandidates(branches()[0]!)).toContainEqual(expect.objectContaining({
          path: mode === 'no path' ? '' : h.path, required: true, basis: 'current', reasons,
        }))
      }
      await h.step()
      expect(h.notices()).toHaveLength(1)
      expect(logs()).toHaveLength(1)
      expect(branches()).toHaveLength(1)
      expect(h.calls.sendKeysCalls).toEqual([])
      expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(mode === 'same life fallback' ? 1 : 0)
      assertNoLeak(h.diagnostics())
      expect(inspect(h.diagnostics(), { depth: null })).not.toMatch(/parser-private-detail|exception-private-detail|SyntaxError|Unexpected token/)
    })
    test.each(['before intent', 'after intent', 'after send'] as const)(`${rig} ${timing}: restart %s preserves the decision and Pair boundary`, async boundary => {
      const h = await fixture(rig, timing)
      const ad = h.simulator()
      const append = h.queue().append.bind(h.queue())
      let interrupted = false
      h.queue().append = async (key, record, keepGoing) => {
        if (record.kind === 'submitted' && boundary === 'before intent' && !interrupted) { interrupted = true; h.cancel(); throw Error('synthetic process loss') }
        await append(key, record, keepGoing)
        if (record.kind === 'submitted' && boundary === 'after intent' && !interrupted) { interrupted = true; h.cancel(); throw Error('synthetic process loss') }
      }
      h.script.sendKeysFn = async params => {
        const answer = await ad.sendKeysFn(params)
        if (boundary === 'after send' && !interrupted) {
          interrupted = true; ad.release()
          appendTranscript(h.path, [promptEntry(h.item().fixed!.parts[0])]); h.cancel(); throw Error('synthetic process loss')
        }
        return answer
      }
      try { await h.step() } catch { /* adapter propagates cancellation; engine owns it */ }
      expect(interrupted).toBe(true)
      const intent = h.item().records.find(r => r.kind === 'submitted')
      expect(h.item().records.filter(r => r.kind === 'refused')).toEqual([])
      await h.restart()
      await h.step()
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(h.calls.sendKeysCalls[0]!.send_mode).toBe(timing === 'after_turn' ? 'wait_turn' : 'steer_turn')
      const intents = h.item().records.filter(r => r.kind === 'submitted')
      expect(intents).toHaveLength(1)
      const saved = intents[0]!
      if (saved.kind !== 'submitted') throw Error('fixture intent missing')
      expect(ad.admissions.map(m => m.pair)).toEqual([{ caller_uuid: saved.caller_uuid, delivery_request_id: saved.delivery_request_id }])
      if (boundary === 'after intent') expect(ad.lookupOutcomes[0]).toBe('unknown')
      if (intent?.kind === 'submitted') {
        expect(intents).toEqual([intent])
        expect(h.calls.getDeliveryCalls).toEqual([{ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }])
      }
      if (boundary !== 'after send') expect(ad.batches).toEqual([])
      ad.release()
      await h.clock.advance(DELIVERY_ROW_POLL_MS)
      if (!h.item().delivered) await h.step()
      expect(ad.batches.flat().map(m => m.body)).toEqual([h.item().fixed!.parts[0]!])
      expect(h.item().records.filter(r => r.kind === 'delivered')).toMatchObject([{ receipt: { path: 'agent-director:get-delivery', uuid: saved.delivery_request_id } }])
      expect(h.item().records.filter(r => r.kind === 'submitted')).toEqual([saved])
      expect(ad.admissions).toHaveLength(1)
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(h.notices()).toEqual([])
    })
    test(`${rig} ${timing}: legacy head and three successors keep Pair and completion order`, async () => {
      const h = await fixture(rig, timing), seqs = [h.seq, await h.next(), await h.next(), await h.next()]
      const ad = h.simulator()
      const bodies = seqs.map(seq => h.queue().item('alpha', seq)!.fixed!.parts[0]!)
      expect(new Set(bodies).size).toBe(4)
      for (const seq of seqs) await h.step(seq)
      expect(h.records().filter(r => r.kind === 'submitted').map(r => r.seq)).toEqual(seqs)
      expect(ad.admissions.map(m => m.body)).toEqual(bodies)
      expect(h.calls.sendKeysCalls.every(p => p.send_mode === (timing === 'after_turn' ? 'wait_turn' : 'steer_turn'))).toBe(true)
      expect(ad.batches).toEqual([])
      expect(ad.release().map(m => m.body)).toEqual(bodies)
      await h.clock.advance(DELIVERY_ROW_POLL_MS)
      for (const seq of seqs) if (!h.queue().item('alpha', seq)!.delivered) await h.step(seq)
      expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual(seqs)
      expect(ad.batches.flat().map(m => m.body)).toEqual(bodies)
      expect(ad.admissions).toHaveLength(4)
      expect(new Set(h.calls.sendKeysCalls.map(p => p.delivery_request_id)).size).toBe(4)
      expect(h.calls.sendKeysCalls).toHaveLength(4)
      expect(h.notices()).toEqual([])
    })
    test(`${rig} ${timing}: restart before intent reads a newly arrived legacy receipt`, async () => {
      const h = await fixture(rig, timing), append = h.queue().append.bind(h.queue())
      let interrupted = false
      h.queue().append = async (key, record, keepGoing) => {
        if (record.kind === 'submitted' && !interrupted) { interrupted = true; h.cancel(); throw Error('synthetic process loss') }
        await append(key, record, keepGoing)
      }
      try { await h.step() } catch { /* cancellation */ }
      expect(interrupted).toBe(true)
      appendTranscript(h.path, [{ ...promptEntry(h.item().fixed!.parts[0]), uuid: 'late-legacy-receipt' }])
      await h.restart(); await h.step()
      expect(h.calls.sendKeysCalls).toEqual([])
      expect(h.item().records.filter(r => r.kind === 'submitted')).toEqual([])
      expect(h.item().records.filter(r => r.kind === 'delivered')).toMatchObject([{ receipt: { uuid: 'late-legacy-receipt' } }])
      expect(h.notices()).toEqual([])
    })
  }
  for (const timing of ['next_step', 'after_turn'] as const) test.each([false, true])(
    `engine ${timing}: round 3 shared pending observation survives restart before engine reads (received=%p)`, async received => {
      const h = await fixture('engine', timing, true, false)
      h.engine!.p().up = false
      h.engine!.lifecycle.observeRow('alpha', { ...h.row, state: 'pending', launch_started_at: '1970-01-01T00:00:00.500Z' })
      await h.clock.flush()
      expect(h.calls.getCalls).toEqual([])
      expect(h.item().records.filter(r => r.kind === 'legacy-launch-observed')).toHaveLength(1)
      if (received) appendTranscript(h.path, [{ ...promptEntry(h.item().fixed!.parts[0]), uuid: 'shared-launch-receipt' }])
      h.engine!.p().up = true
      await h.restart()
      const ad = h.simulator()
      await h.step()
      expect(h.calls.sendKeysCalls).toHaveLength(received ? 0 : 1)
      if (!received) { ad.release(); await h.clock.advance(DELIVERY_ROW_POLL_MS); await h.step() }
      expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
      expect(h.notices()).toEqual([])
    })
  for (const timing of ['next_step', 'after_turn'] as const) test(
    `engine ${timing}: round 3 cached waiting read waits for a shared pending observation write`, async () => {
      const h = await fixture('engine', timing, true, false)
      await h.step()
      expect(h.notices()).toHaveLength(1)
      h.engine!.lifecycle.observeRow('alpha', { ...h.row, state: 'pending', launch_started_at: '1970-01-01T00:00:00.500Z' })
      const ad = h.simulator()
      // No clock advance/flush: the cached row must await the shared write.
      await h.step()
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      ad.release(); await h.clock.advance(DELIVERY_ROW_POLL_MS); await h.step()
      expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
      expect(h.notices()).toHaveLength(1)
    })
  test.each([false, true])('engine: a decidable plain send waits silently for readiness (received=%p)', async received => {
    const h = await fixture('engine')
    if (received) appendTranscript(h.path, [promptEntry(h.item().fixed!.parts[0])])
    h.engine!.p().connected = false
    await h.step()
    expect(h.notices()).toEqual([])
    expect(h.calls.sendKeysCalls).toEqual([])
    h.engine!.p().connected = true
    await h.step()
    expect(h.calls.sendKeysCalls).toHaveLength(received ? 0 : 1)
    expect(h.item().records.filter(r => r.kind === (received ? 'delivered' : 'submitted'))).toHaveLength(1)
    expect(h.notices()).toEqual([])
  })
  async function legacyReporter(h: Awaited<ReturnType<typeof fixture>>, mode: 'incomplete' | 'io' | 'unavailable') {
    const { createDeliveryReceiptReader, createQueueDeliveryReceiptReader } = await import('../src/delivery-receipt.ts')
    const infos: string[] = [], logs: string[] = [], notices: string[] = []
    const makeAdapter = () => {
      const reader = mode === 'io' ? createDeliveryReceiptReader({ fs: { ...fs,
        statSync: ((...args: Parameters<typeof fs.statSync>) => {
          if (args[0] === h.path) throw Object.assign(Error(`exception-private-detail ${LEAK_SENTINEL}`), { code: 'EACCES' })
          return fs.statSync(...args)
        }) as typeof fs.statSync,
      } }) : createQueueDeliveryReceiptReader(h.queue(), 'alpha')
      return h.adapter!.module.createCoveredDelivery({ queue: h.queue(), now: h.clock.now,
        ...(mode !== 'unavailable' ? { readLegacyReceipt: ({ row, item, part }) => reader.read(CLAUDE_PROFILE.deliveryTranscript, row, item, part) } : {}),
        info: (_key, message) => infos.push(message), log: (_key, message) => logs.push(message),
        notify: (key, _reason, ts, _seq, kind) => notices.push(buildCoveredDeliveryBlockedNotice({ key }, ts, kind)),
      })
    }
    legacyDiagnosticAudits.push(() => auditLegacyDiagnostics({ infos, logs, notices }))
    return { makeAdapter, infos, logs, notices }
  }

  test('b.ebb direct report upgrades each item once for the same persona', async () => {
    const h = await fixture('adapter', 'next_step', true, false)
    const next = await h.next()
    await h.queue().append('alpha', sentRecord(next, 1, 'text', {
      at: 0, session_id: h.row.session_id, transcript_path: h.path, transcript_size: statSync(h.path).size,
    }))
    const { makeAdapter, notices, logs, infos } = await legacyReporter(h, 'incomplete')
    const adapter = makeAdapter()
    const seqs = [h.seq, next]
    const report = (seq: number) => adapter.reportLegacyHold({
      key: 'alpha', row: adShapedRow(h.row), item: h.queue().item('alpha', seq)!, part: 1,
    })
    const timestamps = seqs.map(seq => h.queue().item('alpha', seq)!.accepted.ts)
    expect(timestamps[0]).not.toBe(timestamps[1])
    for (const seq of seqs) expect(report(seq)).toBe(true)
    expect(notices).toEqual(timestamps.map(ts => buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, ts, 'receipt-undecided')))
    expect(logs).toHaveLength(2)
    expect(infos).toHaveLength(2)

    fs.appendFileSync(h.path, `{${LEAK_SENTINEL}\n`)
    await adapter.observeLegacyLaunch('alpha', { ...h.row, state: 'pending', launch_started_at: '1970-01-01T00:00:00.500Z' })
    for (const [i, seq] of seqs.entries()) {
      expect(report(seq)).toBe(true)
      expect(notices).toHaveLength(3 + i)
      expect(logs).toHaveLength(3 + i)
      expect(infos).toHaveLength(3 + i)
      expectTranscriptWarning(notices.at(-1)!, logs.at(-1)!, timestamps[i])
      expect(infos.at(-1)).toContain(`seq=${seq} ts=${timestamps[i]}`)
    }
    for (const seq of seqs) expect(report(seq)).toBe(true)
    expect(notices).toHaveLength(4)
    expect(logs).toHaveLength(4)
    expect(infos).toHaveLength(4)
  })

  for (const caller of ['report', 'submission'] as const) for (const mode of ['incomplete', 'io', 'unavailable'] as const) {
    const branch = mode === 'unavailable' ? 'receipt-unavailable' : 'receipt-incomplete'
    test(`b.ehq diagnostics: ${caller} ${mode} ${branch} includes safe detail and preserves branch/process notice dedup`, async () => {
      const h = await fixture('adapter')
      // Both malformed and unfinished reasons must survive; neither raw line
      // nor parser error text may cross the log/notice boundary.
      fs.appendFileSync(h.path, `{${LEAK_SENTINEL} parser-private-detail\n{"unfinished":"${LEAK_SENTINEL}`)
      const gone = join(h.adapter!.root, 'permanently-gone-history.jsonl')
      h.row.prior_sessions = [{ session_id: 'prior', jsonl_path: gone }] as GetResult['prior_sessions']
      const { makeAdapter, infos, logs, notices } = await legacyReporter(h, mode)
      let adapter = makeAdapter()
      const invoke = async () => {
        const input = { key: 'alpha', row: adShapedRow(h.row), item: h.item(), part: 1 }
        if (caller === 'report') expect(adapter.reportLegacyHold(input)).toBe(true)
        else {
          // Initial report sees another session and releases. submit()'s fresh
          // AD row returns to the legacy session, exercising its own hold call.
          expect(await adapter.step({ ...input, row: { ...input.row, session_id: 'different-session' },
            readRow: async () => adShapedRow(h.row), ready: () => true, client: async () => h.adapter!.client,
            call: (_verb, run) => run(h.adapter!.client), delivered: () => { throw Error('unexpected legacy delivery') },
          })).toBe('blocked')
        }
      }
      for (let life = 0; life < 2; life++) {
        await invoke()
        const lines = infos.filter(line => line.endsWith(`branch=${branch}`))
        expect(lines).toHaveLength(life + 1)
        const detail = JSON.parse(lines.at(-1)!.match(/ incomplete=(\[.*\]) branch=/)![1]!)
        expect(detail).toEqual(mode === 'unavailable' ? [] : [
          { path: h.path, origins: ['current', 'sent'], required: true, basis: 'current', reasons: mode === 'io' ? ['io'] : ['malformed', 'unfinished'] },
          { path: gone, origins: ['prior'], required: false, basis: 'history-gone', reasons: ['missing'] },
        ])
        expect(notices).toHaveLength(life + 1)
        expect(logs).toHaveLength(life + 1)
        if (mode === 'unavailable') {
          expect(notices.at(-1)).toContain('will check it again')
          expect(logs.at(-1)).not.toContain(ABANDON_MESSAGE_COMMAND)
        } else expectTranscriptWarning(notices.at(-1)!, logs.at(-1)!, h.item().accepted.ts)
        await invoke()
        expect(infos.filter(line => line.endsWith(`branch=${branch}`))).toHaveLength(life + 1)
        expect(notices).toHaveLength(life + 1)
        expect(logs).toHaveLength(life + 1)
        // A different branch logs once for this item, without a second notice.
        const noSession = { key: 'alpha', row: { ...adShapedRow(h.row), session_id: '' }, item: h.item(), part: 1 }
        expect(adapter.reportLegacyHold(noSession)).toBe(true)
        expect(infos.filter(line => line.endsWith('branch=no-session'))).toHaveLength(life + 1)
        expect(adapter.reportLegacyHold(noSession)).toBe(true)
        await invoke()
        expect(infos.filter(line => line.endsWith('branch=no-session'))).toHaveLength(life + 1)
        expect(infos.filter(line => line.endsWith(`branch=${branch}`))).toHaveLength(life + 1)
        expect(notices).toHaveLength(life + 1)
        expect(logs).toHaveLength(life + 1)
        await h.restart()
        adapter = makeAdapter()
      }
      expect(h.calls.sendKeysCalls).toEqual([])
      expect(h.records().filter(r => r.kind === 'submitted')).toEqual([])
      assertNoLeak({ infos, logs, notices })
      expect(inspect({ infos, logs, notices }, { depth: null })).not.toMatch(/parser-private-detail|exception-private-detail|SyntaxError|Unexpected token/)
      expect(inspect({ infos, logs, notices }, { depth: null })).not.toContain(h.item().fixed!.parts[0]!)
      expect(notices.join('\n')).not.toContain(h.path)
      expect(notices.join('\n')).not.toContain(gone)
    })
  }
  for (const timing of ['next_step', 'after_turn'] as const) for (const restartAfterIntent of [false, true]) {
    test.each(['gone', 'malformed', 'unfinished'] as const)(`engine b.ehq: ${timing} irrelevant %s history resends once (restart after intent=${restartAfterIntent})`, async mode => {
      const h = await fixture('engine', timing), ad = h.simulator()
      const history = join(h.engine!.root, 'irrelevant-history.jsonl')
      h.row.prior_sessions = [{ session_id: 'old-history', jsonl_path: history,
        // Missing metadata must not turn gone history into a required path.
        ...(mode === 'gone' ? {} : { recorded_at: '1969-12-31T23:59:00Z' }),
      }] as GetResult['prior_sessions']
      if (mode === 'malformed') fs.writeFileSync(history, `{${LEAK_SENTINEL} parser-private-detail\n`)
      if (mode === 'unfinished') fs.writeFileSync(history, `{"unfinished":"${LEAK_SENTINEL}`)
      let interrupted = false
      const durableIntents: QueueRecord[] = [], append = h.queue().append.bind(h.queue())
      h.queue().append = async (key, record, keepGoing) => {
        await append(key, record, keepGoing)
        if (record.kind === 'submitted') {
          durableIntents.push(record)
          if (restartAfterIntent && !interrupted) { interrupted = true; h.cancel(); throw Error('synthetic process loss after intent') }
        }
      }
      await h.step()
      if (restartAfterIntent) {
        expect(interrupted).toBe(true)
        expect(h.calls.sendKeysCalls).toEqual([])
        expect(h.item().records.filter(r => r.kind === 'submitted')).toHaveLength(1)
        await h.restart(); await h.step()
      }
      const intent = h.item().records.find(r => r.kind === 'submitted')!
      expect(intent).toMatchObject({ kind: 'submitted', attempt: 2, part: 1 })
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(h.calls.sendKeysCalls[0]).toMatchObject({ delivery_request_id: intent.kind === 'submitted' ? intent.delivery_request_id : '',
        confirmed_delivery: true, send_mode: timing === 'after_turn' ? 'wait_turn' : 'steer_turn', text: h.item().fixed!.parts[0] })
      expect(ad.admissions.map(m => m.body)).toEqual([h.item().fixed!.parts[0]!])
      await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(h.item().records.filter(r => r.kind === 'submitted')).toEqual([intent])
      expect(ad.release().map(m => m.body)).toEqual([h.item().fixed!.parts[0]!])
      await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(h.item().records.filter(r => r.kind === 'delivered')).toMatchObject([{ receipt: { path: 'agent-director:get-delivery' } }])
      expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
      // Reopen may compact delivered items away. Observe all durable intent
      // appends across process lives instead of expecting retained tombstones.
      await h.restart(); await h.step(); await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(durableIntents).toEqual([intent])
      expect(h.queue().openCount('alpha')).toBe(0)
      expect(h.engine!.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([h.seq])
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(ad.admissions).toHaveLength(1)
      expect(ad.batches.flat()).toHaveLength(1)
      expect(h.notices()).toEqual([])
      expect(h.diagnostics().infos.filter(line => line.startsWith('covered-legacy-held:'))).toEqual([])
      expect(h.engine!.errors).toHaveLength(restartAfterIntent ? 1 : 0)
      assertNoLeak(h.diagnostics())
    })
    test(`engine b.ehq: ${timing} 16:16 prefix plus /exit resends the full part once and drains successors (restart after intent=${restartAfterIntent})`, async () => {
      const full = '<channel source="slack-channel-router" chat_id="C0B2A9D2THT" channel_name="horde" message_id="1797178526.313279" user="horde_dev_pgm" user_id="U0CE1M3N1LL" ts="1797178526.313279" thread_ts="1797174531.846719" via="mention"><@U0C7KSD3U0J> pgm is parked. Go ahead.</channel>'
      const h = await fixture('engine', timing, true, false, full), ad = h.simulator()
      const sent = h.item().records.find(r => r.kind === 'sent')!
      expect(sent).toMatchObject({ transcript_path: h.path, transcript_size: statSync(h.path).size })
      if (sent.kind !== 'sent' || !('transcript_size' in sent)) throw Error('fixture sent record missing')
      expect(sent.transcript_size).toBeGreaterThan(0)
      const prefix = Buffer.from(full).subarray(0, 209).toString('utf8')
      expect(Buffer.byteLength(prefix)).toBe(209)
      const cut = prefix + '/exit'
      appendTranscript(h.path, [{ ...promptEntry(cut), uuid: 'incident-cut-plus-exit' }])
      const suffixBytes = fs.readFileSync(h.path).subarray(sent.transcript_size).toString('utf8')
      expect(JSON.parse(suffixBytes).message.content).toBe(cut)
      expect(suffixBytes.endsWith('\n')).toBe(true)
      const present = join(h.engine!.root, 'present-prior.jsonl')
      const gone = [join(h.engine!.root, 'gone-prior-1.jsonl'), join(h.engine!.root, 'gone-prior-2.jsonl')]
      writeTranscript(present, endedTurn())
      h.row.prior_sessions = [present, ...gone].map((jsonl_path, i) => ({ session_id: `prior-${i}`, jsonl_path })) as GetResult['prior_sessions']
      await h.observePending()
      expect(h.item().records.filter(r => r.kind === 'legacy-launch-observed')).toMatchObject([{ session_id: h.row.session_id }])
      const next = [await h.next(), await h.next()]
      const seqs = [h.seq, ...next]
      const bodies = seqs.map(seq => h.queue().item('alpha', seq)!.fixed!.parts[0]!)
      let interrupted = false
      const durableIntents: QueueRecord[] = [], append = h.queue().append.bind(h.queue())
      h.queue().append = async (key, record, keepGoing) => {
        await append(key, record, keepGoing)
        if (record.kind === 'submitted') {
          durableIntents.push(record)
          if (restartAfterIntent && !interrupted) { interrupted = true; h.cancel(); throw Error('synthetic process loss after incident intent') }
        }
      }
      await h.step()
      if (restartAfterIntent) {
        expect(interrupted).toBe(true)
        expect(h.calls.sendKeysCalls).toEqual([])
        await h.restart(); await h.step()
      }
      const intent = h.item().records.find(r => r.kind === 'submitted')!
      expect(intent).toMatchObject({ attempt: 2, part: 1 })
      expect(ad.admissions.map(m => m.body)).toEqual(bodies)
      expect(h.records().filter(r => r.kind === 'submitted').map(r => r.seq)).toEqual(seqs)
      expect(h.calls.sendKeysCalls.map(p => p.text)).toEqual(bodies)
      expect(h.calls.sendKeysCalls.every(p => p.confirmed_delivery && p.send_mode === (timing === 'after_turn' ? 'wait_turn' : 'steer_turn'))).toBe(true)
      expect(ad.release().map(m => m.body)).toEqual(bodies)
      await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual(seqs)
      expect(h.engine!.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual(seqs)
      expect(h.item().records.filter(r => r.kind === 'submitted')).toEqual([intent])
      expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
      await h.restart(); await h.step(); await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(durableIntents.filter(r => r.seq === h.seq)).toEqual([intent])
      expect(durableIntents.map(r => r.seq)).toEqual(seqs)
      expect(h.queue().openCount('alpha')).toBe(0)
      expect(h.engine!.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual(seqs)
      expect(h.calls.sendKeysCalls).toHaveLength(3)
      expect(new Set(h.calls.sendKeysCalls.map(p => p.delivery_request_id)).size).toBe(3)
      expect(ad.admissions).toHaveLength(3)
      expect(ad.batches.flat().map(m => m.body)).toEqual(bodies)
      expect(gone.map(path => fs.existsSync(path))).toEqual([false, false])
      expect(h.notices()).toEqual([])
      expect(h.diagnostics().infos.filter(line => line.startsWith('covered-legacy-held:'))).toEqual([])
      assertNoLeak(h.diagnostics())
      expect(inspect(h.diagnostics(), { depth: null })).not.toContain(cut)
      expect(inspect(h.diagnostics(), { depth: null })).not.toContain(full)
    })
  }
  for (const timing of ['next_step', 'after_turn'] as const) {
    for (const pathKind of ['current', 'recorded', 'history'] as const) test.each(['missing', 'io', 'malformed', 'unfinished', 'complete'] as const)(`engine b.ehq: ${timing} required ${pathKind} path recovers on its scheduled check (%s)`, async mode => {
      const h = await fixture('engine', timing), ad = h.simulator()
      const secondary = pathKind === 'current' ? h.path : join(h.engine!.root, 'secondary-candidate.jsonl')
      // Current and distinct recorded send paths remain required even if AD
      // also lists them as pre-send history. Neither can be downgraded.
      h.row.prior_sessions = [{ session_id: 'saved-history', jsonl_path: secondary, recorded_at: pathKind === 'history' ? '2026-05-24T12:00:00Z' : '1969-12-31T23:59:00Z' }]
      if (pathKind === 'recorded') await h.queue().append('alpha', sentRecord(h.seq, 2, 'text', { at: 0, session_id: h.row.session_id, transcript_path: secondary, transcript_size: 0 }))
      if ((mode === 'missing' || mode === 'io') && fs.existsSync(secondary)) fs.unlinkSync(secondary)
      if (mode === 'io') fs.mkdirSync(secondary)
      // Keep damage inside the first send's window on the current path;
      // replacing its longer prefix with a short broken line would predate it.
      if (mode === 'malformed') fs.appendFileSync(secondary, '{broken\n')
      if (mode === 'unfinished') fs.writeFileSync(secondary, '{"unfinished":')
      if (mode === 'complete') writeTranscript(secondary, endedTurn())
      await h.step()
      // b.ehq releases gone prior-only history even with an archive time;
      // existing post-send history still requires repair before resending.
      const needsRepair = mode !== 'complete' && !(pathKind === 'history' && mode === 'missing')
      if (needsRepair) {
        expect(h.calls.sendKeysCalls).toEqual([])
        expect(h.records().filter(r => r.kind === 'submitted')).toEqual([])
        expect(h.notices()).toHaveLength(1)
        if (mode === 'unfinished' || pathKind === 'history') expect(h.notices()[0]).toContain('will check it again')
        else expectTranscriptWarning(h.notices()[0]!, describeThrownValue(h.engine!.errors[0]), h.item().accepted.ts)
        // Replace damaged bytes atomically; appended data cannot repair an
        // earlier malformed line. Keep this same engine/Launch throughout.
        const replacement = join(h.engine!.root, 'repaired-secondary.jsonl')
        writeTranscript(replacement, endedTurn())
        if (mode === 'io') fs.rmdirSync(secondary)
        fs.renameSync(replacement, secondary)
        await h.clock.advance(DELIVERY_ROW_POLL_MS)
      }
      expect(h.notices()).toHaveLength(needsRepair ? 1 : 0)
      expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(h.calls.sendKeysCalls[0]!.send_mode).toBe(timing === 'after_turn' ? 'wait_turn' : 'steer_turn')
      expect(ad.admissions.map(m => m.body)).toEqual([h.item().fixed!.parts[0]!])
      expect(ad.release().map(m => m.body)).toEqual([h.item().fixed!.parts[0]!])
      await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(h.item().records.filter(r => r.kind === 'delivered')).toHaveLength(1)
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(ad.admissions).toHaveLength(1)
      expect(ad.batches.flat()).toHaveLength(1)
      expect(h.notices()).toHaveLength(needsRepair ? 1 : 0)
    })
    test.each([false, true])(`engine repair 2: ${timing} hold recovers on its scheduled check (received=%p)`, async received => {
      const h = await fixture('engine', timing), next = await h.next()
      h.script.sendKeysResult = cannedBusyResult({ class: 'delivered_confirmed', final: true })
      fs.unlinkSync(h.path)
      await h.step()
      expect(h.notices()).toHaveLength(1)
      expectTranscriptWarning(h.notices()[0]!, describeThrownValue(h.engine!.errors[0]), h.item().accepted.ts)
      expect(h.calls.sendKeysCalls).toEqual([])
      expect(h.records().filter(r => r.kind === 'submitted' || r.kind === 'delivered')).toEqual([])
      writeTranscript(h.path, endedTurn())
      if (received) appendTranscript(h.path, [{ ...promptEntry(h.item().fixed!.parts[0]), uuid: 'repaired-receipt' }])
      // No manual tick/advance helper: only the production-scheduled timer
      // can revisit this head after its undecided-hold notice was posted.
      await h.engine!.clock.advance(DELIVERY_ROW_POLL_MS)
      const submitted = h.records().filter(r => r.kind === 'submitted')
      expect(submitted.map(r => r.seq)).toEqual(received ? [next] : [h.seq, next])
      expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([h.seq, next])
      expect(h.calls.sendKeysCalls).toHaveLength(received ? 1 : 2)
      expect(h.calls.sendKeysCalls.every(p => p.send_mode === (timing === 'after_turn' ? 'wait_turn' : 'steer_turn'))).toBe(true)
      const receipt = h.item().records.find(r => r.kind === 'delivered')
      expect(receipt).toMatchObject({ receipt: received ? { path: h.path, uuid: 'repaired-receipt' } : { path: 'agent-director:get-delivery' } })
      expect(h.engine!.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([h.seq, next])
      await h.engine!.clock.advance(DELIVERY_ROW_POLL_MS * 2)
      expect(h.notices()).toHaveLength(1)
      expect(h.calls.sendKeysCalls).toHaveLength(received ? 1 : 2)
      assertNoLeak(h.notices())
    })
    test(`engine repair 2: ${timing} full receipt waits for a later Launch`, async () => {
      const h = await fixture('engine', timing, true, false), next = await h.next()
      await h.observePending('1970-01-01T00:00:00.000Z')
      appendTranscript(h.path, [{ ...promptEntry(h.item().fixed!.parts[0]), uuid: 'same-life-receipt' }])
      h.script.sendKeysResult = cannedBusyResult({ class: 'delivered_confirmed', final: true })
      await h.step()
      expect(h.notices()).toHaveLength(1)
      expect(h.notices()[0]).toContain('will check it again')
      expect(h.records().filter(r => r.kind === 'submitted' || r.kind === 'delivered')).toEqual([])
      expect(h.calls.sendKeysCalls).toEqual([])
      await h.engine!.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.records().filter(r => r.kind === 'submitted' || r.kind === 'delivered')).toEqual([])
      await h.observePending()
      await h.engine!.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.item().records.filter(r => r.kind === 'delivered')).toMatchObject([{ receipt: { uuid: 'same-life-receipt', path: h.path } }])
      expect(h.records().filter(r => r.kind === 'submitted').map(r => r.seq)).toEqual([next])
      expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([h.seq, next])
      expect(h.calls.sendKeysCalls).toHaveLength(1)
      expect(h.notices()).toHaveLength(1)
      assertNoLeak(h.notices())
    })
  }
})


describe('b.ebb multipart legacy reporting after recovery', () => {
  async function multipartHold(part: number, blocked: boolean, beforeSend = '', timing: 'next_step' | 'after_turn' = 'next_step') {
    const callbacks: { key: string; reason: string; ts?: string; seq?: number; kind?: CoveredLegacyHoldKind }[] = []
    const calls = makeStubCallLog()
    const script: StubClientOptions = { ...calls, getFn: () => adShapedRow(h.p().row) }
    const h = await harness({
      ...(beforeSend ? { clientFor: async () => makeStubClient(script), busySendTiming: () => timing } : {}),
      onCoveredBlocked: (key, reason, ts, seq, kind) => callbacks.push({ key, reason, ts, seq, kind }),
    })
    legacyDiagnosticAudits.push(() => auditLegacyDiagnostics({ callbacks, errors: h.errors }))
    const { row, path } = h.p()
    Object.assign(row, { busy_send: 'covered', started_at: '1970-01-01T00:00:00.000Z' })
    const parts = [`${LEGACY_RECEIPT_BODY_MARKER} first`, `${LEGACY_RECEIPT_BODY_MARKER} second`]
    const { seq, ts } = (await h.accept(parts.join(''), 'alpha', parts)).accepted
    // The delivered prefix has a healthy transcript. Only the outstanding
    // part's recorded path vetoes a resend on the later same-session launch.
    if (part === 2) {
      await h.queue.append('alpha', sentRecord(seq, 1, 'text', {
        part: 1, at: 0, session_id: row.session_id, transcript_path: path, transcript_size: statSync(path).size,
      }))
      appendTranscript(path, [{ ...promptEntry(parts[0]), uuid: 'first-take-in' }])
      await h.queue.append('alpha', deliveredRecord(seq, 1, { part: 1, receipt: { path, uuid: 'first-take-in' } }))
    }
    const recorded = join(h.root, 'outstanding-part.jsonl')
    writeTranscript(recorded, endedTurn())
    if (beforeSend) fs.appendFileSync(recorded, beforeSend)
    await h.queue.append('alpha', sentRecord(seq, part, 'text', {
      part, at: 2, session_id: row.session_id, transcript_path: recorded, transcript_size: statSync(recorded).size,
    }))
    await h.queue.append('alpha', { v: 1, kind: 'legacy-launch-observed', seq, at: 3,
      instance_id: row.instance_id, row_started_at: row.started_at, session_id: row.session_id })
    if (blocked) await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq, attempt: part + 1, at: 4,
      reason: 'damaged-submission: pair unknown; automatic resend forbidden' })
    return { h, callbacks, recorded, seq, ts, calls, script }
  }

  test.each(['next_step', 'after_turn'] as const)('b.8ss multipart %s releases only the outstanding part after old damage', async timing => {
    const { h, callbacks, seq, calls, script } = await multipartHold(2, false, '{old broken α🙂\n{}\n', timing)
    const next = (await h.accept('multipart successor')).accepted.seq
    const ad = makeCoveredAdSim({ row: () => h.p().row, now: h.clock.now })
    script.sendKeysFn = ad.sendKeysFn; script.getDeliveryFn = ad.getDeliveryFn
    await h.tick()
    expect(h.records().filter(r => r.kind === 'submitted').map(r => [r.seq, r.part])).toEqual([[seq, 2], [next, 1]])
    expect(h.records().filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[seq, 1]])
    expect(calls.sendKeysCalls).toHaveLength(2)
    await h.restartServer(); await h.tick()
    expect(calls.sendKeysCalls).toHaveLength(2)
    if (timing === 'after_turn') ad.turnEnd(); else ad.boundary()
    await h.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[seq, 1], [seq, 2], [next, 1]])
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(calls.sendKeysCalls).toHaveLength(2)
    expect(callbacks).toEqual([]); expect(h.errors).toEqual([])
  })

  for (const initial of ['malformed', 'unfinished'] as const) test.each([[2, true], [1, true], [2, false]] as const)(
    `${initial} part %i with durable block=%p reports only the current legacy hold`, async (part, blocked) => {
      const { h, callbacks, recorded, seq, ts } = await multipartHold(part, blocked)
      fs.appendFileSync(recorded, `{"type":"assistant","uuid":"${LEAK_SENTINEL}`)
      const resume = () => appendTranscript(recorded, [promptEntry('unrelated resumed input')])
      if (initial === 'malformed') resume()
      const expected: CoveredLegacyHoldKind[] = []
      const check = () => {
        // Include generic callbacks, whose legacy timestamp and kind are absent.
        expect(callbacks).toEqual(expected.map(kind => ({ key: 'alpha', reason: expect.any(String), ts, seq, kind })))
        expect(h.keyCalls()).toEqual([])
        expect(h.records().filter(r => r.kind === 'submitted')).toEqual([])
        expect(h.queue.openCount('alpha')).toBe(1)
      }
      for (let life = 0; life < 2; life++) {
        const unfinished = life === 0 && initial === 'unfinished'
        await h.restartServer()
        await h.tick()
        expected.push(unfinished ? 'receipt-undecided' : 'required-transcript-failure')
        check()
        await h.advance(3 * DELIVERY_ROW_POLL_MS)
        check()
        if (unfinished) {
          resume()
          await h.clock.advance(DELIVERY_ROW_POLL_MS)
          expected.push('required-transcript-failure')
          check()
          await h.advance(3 * DELIVERY_ROW_POLL_MS)
          check()
        }
      }
    })
})

test('b.sj1 a durable-only covered block reports the exact blocked notice once after restart', async () => {
  const { buildCoveredDeliveryBlockedNotice } = await import('../src/covered-delivery.ts')
  const notices: string[] = [], calls = makeStubCallLog()
  let h!: EngineHarness
  const client = makeStubClient({ ...calls, getFn: () => h.p().row })
  h = await harness({ clientFor: async () => client,
    onCoveredBlocked: (key, _reason, ts, _seq, kind) => notices.push(buildCoveredDeliveryBlockedNotice({ key }, ts, kind)) })
  h.p().row.busy_send = 'covered'
  const item = await h.accept('private durable block')
  await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq: item.accepted.seq, attempt: 1, at: h.clock.now(), reason: 'cant_send:text_bytes' })
  await h.restartServer()
  const before = h.records() // Reopen/compaction metadata precedes the reporting-only check.
  await h.tick()
  expect(notices).toEqual([buildCoveredDeliveryBlockedNotice({ key: 'alpha' })])
  await h.advance(DELIVERY_STUCK_AFTER_MS * 2)
  expect(notices).toEqual([buildCoveredDeliveryBlockedNotice({ key: 'alpha' })])
  expect(h.records()).toEqual(before)
  expect(h.queue.openCount('alpha')).toBe(1)
  expect(calls.sendKeysCalls).toEqual([])
  expect(calls.getDeliveryCalls).toEqual([])
  expect(h.errors).toEqual([])
  assertNoLeak({ notices, events: h.events })
  expect(JSON.stringify(notices)).not.toContain(item.accepted.text)
})

describe('b.cy9 R1 covered legacy reporting through the production engine', () => {
  test.each(['retained custody', 'durable custody', 'durable plain', 'disconnected', 'missing marker', 'relay off', 'unfixed', 'missing client', 'onRow hold', 'covered block'] as const)(
    '%s reports once per head and process without send permission, including reopen', async mode => {
      const { makeInputHoldFixture } = await import('./test-helpers/ad-input-holds.ts')
      const { buildCoveredDeliveryBlockedNotice } = await import('../src/covered-delivery.ts')
      const root = fs.mkdtempSync(join(tmpdir(), 'legacy-hold-report-'))
      const disk = await makeInputHoldFixture(root, () => 0)
      const notices: string[] = [], custody: unknown[][] = [], calls = makeStubCallLog()
      let h!: EngineHarness
      const client = makeStubClient({ ...calls, getFn: () => h.p().row })
      if (mode === 'missing client') Object.assign(client, { getDelivery: undefined })
      const options: Parameters<typeof makeEngineHarness>[0] = {
        clientFor: async () => client, inputHolds: disk.store,
        onCoveredBlocked: (key, _reason, ts, _seq, kind) => notices.push(buildCoveredDeliveryBlockedNotice({ key }, ts, kind)),
        onSubmissionUnconfirmed: (...args) => { custody.push(args) },
        onRow: () => mode === 'onRow hold',
      }
      try {
        h = await harness(options)
        Object.assign(h.p().row, { busy_send: 'covered', started_at: '1970-01-01T00:00:00.000Z' })
        if (mode === 'disconnected') h.p().connected = false
        if (mode === 'missing marker') h.p().row.labels = {}
        if (mode === 'relay off') h.p().row.relay_mode = 'off'
        const accepted = await h.queue.accept('alpha', slackInput())
        if (accepted.status !== 'accepted') throw Error('fixture acceptance failed')
        const { seq } = accepted, item = accepted.item!
        if (mode !== 'unfixed') await h.queue.append('alpha', fixedRecord(seq, [item.accepted.text]))
        await h.queue.append('alpha', sentRecord(seq, 1, 'text', { at: 0, session_id: h.p().row.session_id, transcript_path: '', transcript_size: 0 }))
        if (mode !== 'durable plain') await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq, attempt: 1, at: 0, reason: 'ad-input-unconfirmed' })
        if (mode === 'covered block') await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq, attempt: 1, at: 0, reason: 'damaged-submission' })
        disk.store.load('alpha')
        if (mode.startsWith('durable')) {
          expect(disk.store.markUncertain('alpha', { instanceId: h.p().row.instance_id, sessionId: h.p().row.session_id,
            rowStartedAt: h.p().row.started_at, launchStartedAt: h.p().row.launch_started_at ?? null },
            'submission_unconfirmed', { seq, part: 1, attempt: 1 }).ok).toBe(true)
        }
        const custodyRecords = () => h.records().filter(r => r.kind === 'sent' || r.kind === 'submission-blocked')
        const history = custodyRecords()
        for (let run = 0; run < 2; run++) {
          await h.tick()
          expect(notices).toHaveLength(run + 1)
          await h.advance(3000)
          expect(notices).toEqual(Array.from({ length: run + 1 }, () => buildCoveredDeliveryBlockedNotice({ key: 'alpha' }, item.accepted.ts,
            mode === 'durable plain' ? 'receipt-undecided' : 'unknown-outcome')))
          expect(notices.at(-1)).toContain(item.accepted.ts)
          expectNoRecoveryCommand(notices.at(-1)!)
          expect(notices.at(-1)).toContain('held-legacy entry in docs/troubleshooting.md')
          expect(calls.sendKeysCalls).toEqual([])
          expect(custodyRecords()).toEqual(history)
          expect(h.records().filter(r => ['submitted', 'delivered', 'refused'].includes(r.kind))).toEqual([])
          expect(h.queue.openCount('alpha')).toBe(1)
          expect(h.errors.filter(e => !(e instanceof Error && e.message.includes('unresolved legacy input')))).toEqual([])
          if (mode.startsWith('durable')) expect(h.lifecycle.inputHeld('alpha')).toBe(true)
          if (run === 0) {
            options.inputHolds = disk.fresh()
            options.inputHolds.load('alpha')
            await h.restartServer()
          }
        }
        expect(custody).toEqual([])
        expect(await h.engine.abandonHead('alpha', seq)).toBe('abandoned')
        expect(h.records().filter(r => r.kind === 'delivered' || r.kind === 'submitted')).toEqual([])
        expect(calls.sendKeysCalls).toEqual([])
        if (mode.startsWith('durable')) expect(options.inputHolds!.get('alpha').kind).toBe('record')
        assertNoLeak([notices, custody, h.errors])
      } finally { fs.rmSync(root, { recursive: true, force: true }) }
    })
})

describe('b.r6d regression: covered production engine outcomes', () => {
  async function preparingCovered(resolveUserName: () => Promise<string>) {
    const calls = makeStubCallLog(), getAt: number[] = [], sendAt: number[] = []
    const terminal = cannedBusyResult({ class: 'delivered_confirmed', final: true, reason: 'exact_intake', wait: null })
    const script = { ...calls, sendKeysResult: terminal, getDeliveryResult: cannedDeliveryLookup(terminal) }
    const client = makeStubClient(script)
    const h = await harness({ clientFor: async () => client, preparation: { resolveUserName } })
    client.get = async params => {
      calls.getCalls.push(params); getAt.push(h.clock.now())
      return { ...h.p().row, busy_send: 'covered' }
    }
    const send = client.sendKeys.bind(client)
    client.sendKeys = async params => { sendAt.push(h.clock.now()); return send(params) }
    const accepted = await h.queue.accept('alpha', slackInput())
    if (accepted.status !== 'accepted') throw new Error('fixture Slack acceptance failed')
    return { h, client, calls, script, getAt, sendAt, terminal, item: accepted.item! }
  }

  test.each([0, 500])('b.9ty: covered fixation during the first tick sends after %s ms without a row poll', async delay => {
    const name = Promise.withResolvers<string>(), reading = Promise.withResolvers<void>()
    const { h, client, calls, sendAt, item } = await preparingCovered(() => name.promise)
    const preparing = h.preparation.prepare('alpha', item)
    const get = client.get.bind(client)
    let first = true
    client.get = async params => {
      if (first) {
        first = false; reading.resolve()
        if (delay === 0) { name.resolve('sender'); await preparing }
      }
      return get(params)
    }
    const ticking = h.tick()
    await reading.promise
    if (delay > 0) {
      await h.clock.flush()
      expect(h.queue.item('alpha', item.accepted.seq)!.fixed).toBeUndefined()
      expect(calls.sendKeysCalls).toEqual([])
      h.clock.setTimeout(() => name.resolve('sender'), delay)
      await h.clock.advance(delay - 1)
      expect(calls.sendKeysCalls).toEqual([])
      await h.clock.advance(1)
    }
    await preparing; await ticking
    expect(h.clock.now()).toBe(delay)
    expect(h.queue.item('alpha', item.accepted.seq)!.fixed).toBeDefined()
    expect(calls.sendKeysCalls).toHaveLength(1)
    expect(sendAt).toEqual([delay])
    expect(calls.sendKeysCalls[0]).toMatchObject({ send_mode: 'steer_turn', confirmed_delivery: true })
    expect(calls.sendKeysCalls[0]).not.toHaveProperty('no_enter')
    expect(calls.sendKeysCalls[0]).not.toHaveProperty('key')
    expect(h.errors).toEqual([])
  })

  test.each(['rejected', 'retry-pending'] as const)('b.9ty: %s covered preparation keeps poll cadence and never submits', async outcome => {
    const name = Promise.withResolvers<string>()
    const { h, calls, getAt, item } = await preparingCovered(() => name.promise)
    h.failAppend('fixed')
    const preparing = h.preparation.prepare('alpha', item).catch(error => error)
    const prepare = h.preparation.prepare.bind(h.preparation), prepareAt: number[] = []
    h.preparation.prepare = (key, item) => { prepareAt.push(h.clock.now()); return prepare(key, item) }
    const ticking = outcome === 'rejected' ? h.tick() : undefined
    await h.clock.flush()
    name.resolve('sender')
    expect(await preparing).toMatchObject({ code: 'ENOSPC' })
    if (ticking) await ticking
    else await h.tick()
    expect(h.preparation.owns('alpha', item.accepted.seq)).toBe(true)
    expect(prepareAt).toEqual([0])
    for (let poll = 1; poll <= 3; poll++) {
      await h.clock.advance(DELIVERY_ROW_POLL_MS - 1)
      expect(getAt).toHaveLength(poll)
      await h.clock.advance(1)
      expect(getAt).toEqual(Array.from({ length: poll + 1 }, (_, i) => i * DELIVERY_ROW_POLL_MS))
      expect(prepareAt).toEqual(getAt)
    }
    expect(h.queue.item('alpha', item.accepted.seq)!.fixed).toBeUndefined()
    expect(h.records().filter(r => r.kind === 'submitted')).toEqual([])
    expect(calls.sendKeysCalls).toEqual([])
    expect(calls.getDeliveryCalls).toEqual([])
    expect(h.errors).toHaveLength(outcome === 'rejected' ? 1 : 0)
  })

  test('b.9ty: one covered delivery stays within the pre-fix AD call count', async () => {
    const name = Promise.withResolvers<string>()
    const { h, calls, item } = await preparingCovered(() => name.promise)
    const preparing = h.preparation.prepare('alpha', item)
    const ticking = h.tick()
    await h.clock.flush()
    name.resolve('sender')
    await preparing; await ticking
    // The base needs one initial get, one post-fixation poll and two guarded
    // gets before its single send. Allow that baseline without requiring it.
    await h.clock.advance(DELIVERY_ROW_POLL_MS)
    expect(calls.getCalls.length).toBeLessThanOrEqual(4)
    expect(calls.sendKeysCalls).toHaveLength(1)
    expect(calls.getDeliveryCalls).toEqual([])
    expect(calls.readPaneCalls).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(h.errors).toEqual([])
  })

  test('b.9ty: same-run fixation preserves covered FIFO and one durable submission per item', async () => {
    const name = Promise.withResolvers<string>()
    const { h, calls, client, item } = await preparingCovered(() => name.promise)
    const ad = makeCoveredAdSim({ row: () => ({ ...h.p().row, busy_send: 'covered' }), now: h.clock.now })
    client.sendKeys = params => { calls.sendKeysCalls.push(params); return ad.client.sendKeys(params) }
    client.getDelivery = params => { calls.getDeliveryCalls.push(params); return ad.client.getDelivery(params) }
    const successor = await h.accept('FIFO successor')
    const preparing = h.preparation.prepare('alpha', item)
    const ticking = h.tick()
    await h.clock.flush()
    name.resolve('sender')
    await preparing; await ticking
    await h.clock.advance(DELIVERY_ROW_POLL_MS)
    const fixedHead = h.queue.item('alpha', item.accepted.seq)!.fixed!.parts[0]
    expect(calls.sendKeysCalls.map(p => p.text)).toEqual([fixedHead, 'FIFO successor'])
    expect(h.records().filter(r => r.kind === 'submitted').map(r => r.seq)).toEqual([item.accepted.seq, successor.accepted.seq])
    await h.clock.advance(DELIVERY_ROW_POLL_MS * 2)
    expect(calls.sendKeysCalls.map(p => p.text)).toEqual([fixedHead, 'FIFO successor'])
    expect(h.queue.item('alpha', successor.accepted.seq)!.delivered).toBe(false)
    expect(ad.boundary().map(m => m.body)).toEqual([fixedHead, 'FIFO successor'])
    await h.clock.advance(DELIVERY_ROW_POLL_MS * 3)
    expect(calls.sendKeysCalls.map(p => p.text)).toEqual([fixedHead, 'FIFO successor'])
    expect(h.records().filter(r => r.kind === 'submitted').map(r => r.seq)).toEqual([item.accepted.seq, successor.accepted.seq])
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([item.accepted.seq, successor.accepted.seq])
    expect(h.records().filter(r => r.kind === 'sent')).toEqual([])
    expect(h.queue.openCount('alpha')).toBe(0)
    expect(h.errors).toEqual([])
  })

  test('covered reply loss after acceptance recovers by lookup across restart with FIFO and one send per item', async () => {
    let loseReply = true
    const acceptedInAd: string[] = [], calls = makeStubCallLog()
    const terminal = cannedBusyResult({ class: 'sent_unconfirmed', final: true, reason: 'wait_turn_raced', wait: null })
    const client = makeStubClient({ ...calls,
      sendKeysFn(params) {
        acceptedInAd.push(params.text!)
        if (loseReply) { loseReply = false; return errTmuxUnresponsive('send-keys') }
        return terminal
      },
      getDeliveryFn: () => cannedDeliveryLookup(terminal),
    })
    const h = await harness({ clientFor: async () => client })
    client.get = async () => ({ ...h.p().row, busy_send: 'covered' })
    await h.accept('faulted head'); await h.accept('FIFO successor'); await h.tick()
    expect(acceptedInAd).toEqual(['faulted head'])
    expect(h.queue.openCount('alpha')).toBe(2)
    const intent = h.records().find(r => r.kind === 'submitted')!
    await h.restartServer()
    await h.until(() => h.queue.openCount('alpha') === 0)
    expect(calls.getDeliveryCalls).toEqual([{ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }])
    expect(acceptedInAd).toEqual(['faulted head', 'FIFO successor'])
    expect(calls.sendKeysCalls.every(p => p.send_mode === 'steer_turn' && !p.key && !p.no_enter)).toBe(true)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2])
    expect(h.records().filter(r => r.kind === 'sent')).toEqual([])
  })

  test.each((['wait_turn_raced', 'admission_unknown'] as const).flatMap(reason =>
    (['next_step', 'after_turn'] as const).map(timing => [reason, timing] as const),
  ))('covered %s at %s reports unconfirmed hand-over as info and failure as error', async (reason, timing) => {
    const infos: string[] = []
    const client = makeStubClient({ sendKeysResult: cannedBusyResult({ class: 'sent_unconfirmed', final: true, reason, wait: null }) })
    const h = await harness({ clientFor: async () => client, busySendTiming: () => timing, onInfo: (_key, message) => infos.push(message) })
    client.get = async () => ({ ...h.p().row, busy_send: 'covered' })
    await h.accept(); await h.tick()
    if (reason === 'wait_turn_raced') {
      expect(infos).toEqual(['wait_turn_raced: hand-over is unconfirmed; the agent may not have taken it in; CSCB records it delivered and will not resend it automatically'])
      expect(infos).toEqual([COVERED_WAIT_TURN_RACED_LOG])
      expect(infos.join()).not.toMatch(/Error| at /)
      expect(h.errors).toEqual([])
    } else {
      expect(infos).toEqual([])
      expect(h.errors).toHaveLength(1)
      expect(h.errors[0]).toBeInstanceOf(Error)
      expect(String(h.errors[0])).toContain('final-sent_unconfirmed')
    }
    assertNoLeak({ infos, errors: h.errors })
  })

  test.each(([
    ['held', false, 'route_unavailable', false],
    ['queued', false, 'awaiting_proof', false],
    ['sent_unconfirmed', false, 'awaiting_proof', false],
    ['delivered_confirmed', true, 'exact_intake', true],
    ['delivered_confirmed', true, 'wait_turn_raced', true],
    ['sent_unconfirmed', true, 'handed_over_not_proven', true],
    ['sent_unconfirmed', true, 'wait_turn_raced', true],
    ['sent_unconfirmed', true, 'launch_ended', false],
    ['sent_unconfirmed', true, 'admission_unknown', false],
    ['sent_unconfirmed', true, 'confirmation_off', false],
    ['not_started', true, 'record_deleted', false],
    ['not_started', true, 'conversation_replaced', false],
  ] as const).flatMap(row => (['next_step', 'after_turn'] as const).map(timing => [...row, timing] as const)))('%s Final=%s reason=%s completes=%s timing=%s via covered transport only', async (klass, final, reason, complete, timing) => {
    const calls = makeStubCallLog(), notices: string[] = []
    const client = makeStubClient({ ...calls, sendKeysResult: cannedBusyResult({ class: klass, final, reason, wait: final ? null : { reason, since: '2026-11-13T00:00:00Z' } }) })
    const h = await harness({ clientFor: async () => client, busySendTiming: () => timing, onCoveredBlocked: (_key, reason) => notices.push(reason) })
    client.get = async () => ({ ...h.p().row, busy_send: 'covered' })
    await h.accept(); await h.tick()
    expect(calls.sendKeysCalls).toHaveLength(1)
    expect(calls.sendKeysCalls[0]).toMatchObject({ send_mode: timing === 'after_turn' ? 'wait_turn' : 'steer_turn', confirmed_delivery: true })
    expect(calls.sendKeysCalls[0]).not.toHaveProperty('no_enter')
    expect(calls.sendKeysCalls[0]).not.toHaveProperty('key')
    expect(h.queue.openCount('alpha')).toBe(complete ? 0 : 1)
    expect(h.events.filter(e => e.type === 'item-delivered')).toHaveLength(complete ? 1 : 0)
    expect(notices).toHaveLength(final && !complete ? 1 : 0)
    expect(h.restarts).toEqual([])
  })

  test('whole-item notification follows both durable part receipts and fires once', async () => {
    const calls = makeStubCallLog()
    const client = makeStubClient({ ...calls, sendKeysResult: cannedBusyResult({ class: 'sent_unconfirmed', final: true, reason: 'handed_over_not_proven', wait: null }) })
    const h = await harness({ clientFor: async () => client })
    client.get = async () => ({ ...h.p().row, busy_send: 'covered' })
    await h.accept('two parts', 'alpha', ['first', 'second']); await h.tick()
    expect(calls.sendKeysCalls[0]).toMatchObject({ text: 'first', send_mode: 'steer_turn' })
    expect(h.events.filter(e => e.type === 'delivered')).toHaveLength(2)
    expect(h.events.filter(e => e.type === 'item-delivered')).toHaveLength(1)
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(calls.sendKeysCalls.map(p => p.text)).toEqual(['first', 'second'])
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(2)
    expect(h.events.filter(e => e.type === 'item-delivered')).toHaveLength(1)
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(calls.sendKeysCalls).toHaveLength(2)
    expect(h.events.filter(e => e.type === 'item-delivered')).toHaveLength(1)
  })
})

async function acceptReaction(h: EngineHarness, overrides: Partial<ReactionAcceptedInput> = {}): Promise<number> {
  const result = await h.queue.accept('alpha', reactionInput(overrides))
  if (result.status !== 'accepted') throw new Error('fixture reaction acceptance failed')
  return result.seq
}
const withdraw = (h: EngineHarness, seq: number) => h.queue.append('alpha', { v: 1, kind: 'withdrawn', seq, reason: 'server-post', at: h.clock.now() })
const journalShape = (h: EngineHarness) => h.records().map(r => ['compact' in r ? r.compact : r.kind, r.seq])

describe('Reaction Items in the FIFO', () => {
  // The file-level hook still owns cleanup; these captures are in memory.
  const checked: EngineHarness[] = []
  afterEach(() => { for (const h of checked.splice(0)) assertNoLeak([h.errors, h.events, h.calls, h.order], 'reaction FIFO captures') })
  async function reactionHarness() { const h = await harness(); checked.push(h); return h }
  const ready = (p: Partial<DeliveryPolicyKnowledge['p']>, extra: Partial<DeliveryPolicyKnowledge>): DeliveryPolicyKnowledge => ({
    p: { accepted: [], fixed: [], sent: [], refused: [], delivered: [], ...p },
    e: { ...createDeliveryPolicyState(), sessionSeen: 'session' },
    r: { ...createDeliveryReading(), row: 'waiting', relay: true, marker: true, mcp: true, up: true, session: 'session', gate: 'delivery' },
    g: { owner: 'free', stage: 'none', deferred: false, due: false }, writer: { kind: 'none' }, compact: 'none', ...extra,
  })
  test.each([
    ['an explicit withdrawn head passes to its fixed successor', { accepted: [1, 2], fixed: [2], withdrawn: [1] }, {}, [2, 1], 'recordSend'],
    ['an absent withdrawn field keeps the head', { accepted: [1, 2], fixed: [1, 2] }, {}, [1, 1], 'recordSend'],
    ['unsorted acceptance is taken in ascending order past a withdrawn item', { accepted: [5, 3, 4], fixed: [4, 5], withdrawn: [3] }, {}, [4, 1], 'recordSend'],
    ['a delivered head and a withdrawn item pass to the next item', { accepted: [1, 2, 3], fixed: [1, 3], delivered: [[1, 1]], withdrawn: [2] }, {}, [3, 1], 'recordSend'],
    ['a multipart successor continues at its next part', { accepted: [1, 2], fixed: [2], delivered: [[2, 1]], withdrawn: [1] }, { parts: { 1: 1, 2: 2 } }, [2, 2], 'recordSend'],
    ['a withdrawn first item ignores bounded MaxParts', { accepted: [1, 2], fixed: [2], withdrawn: [1] }, { MaxParts: 3 }, [2, 1], 'recordSend'],
    ['all-withdrawn work has no target', { accepted: [1, 2], withdrawn: [1, 2] }, {}, NO_DELIVERY_PAIR, 'wait'],
  ] as [string, Partial<DeliveryPolicyKnowledge['p']>, Partial<DeliveryPolicyKnowledge>, DeliveryPair, 'recordSend' | 'fixText' | 'wait'][])('pure policy: %s', (_, p, extra, target, action) => {
    const k = ready(p, extra)
    expect(selectDeliveryTarget(k)).toEqual(target)
    expect(decideEngine(k)).toBe(action)
    const free = { ...k, r: { ...k.r, gate: 'free' } }
    expect(decideEngine(free)).toBe(action === 'recordSend' ? 'requestGate' : action)
    // The gate grants a pending delivery request only for a send this same target permits.
    expect(decideGate({ ...free, e: { ...k.e, request: 'delivery' } })).toBe(action === 'recordSend' ? 'grantDelivery' : 'cancelRequest')
  })

  test.each(['live', 'restarted'] as const)('a withdrawn reaction head is passed for its fixed successor (%s)', async via => {
    const h = await reactionHarness()
    expect(await acceptReaction(h)).toBe(1)
    await withdraw(h, 1)
    await h.clock.advance(5000)
    await h.accept('successor')
    if (via === 'restarted') await h.restartServer()
    await start(h)
    expect(h.engine.snapshot('alpha')!.p).toMatchObject(via === 'live' ? { accepted: [1, 2], fixed: [2], withdrawn: [1] } : { accepted: [2], fixed: [2], withdrawn: [] })
    expect(h.engine.snapshot('alpha')!.e.target).toEqual([2, 1])
    // Status facts come from the successor only: its seq, age and a count of one.
    expect(h.engine.status('alpha')).toMatchObject({ key: 'alpha', seq: 2, count: 1, ageMs: 0 })
    await delivered(h)
    expect(h.keyCalls().map(c => c.params.key ?? c.params.text)).toEqual(['successor', 'Enter'])
    expect(journalShape(h).filter(([, seq]) => seq === 1)).toEqual(via === 'live' ? [['accepted', 1], ['withdrawn', 1]] : [['reaction-key', 1]])
    expect(h.records().filter(r => r.kind === 'sent' || r.kind === 'delivered' || r.kind === 'fixed').map(r => r.seq)).toEqual([2, 2, 2])
    expect(h.events.filter(e => 'seq' in e && e.seq === 1)).toEqual([])
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => 'seq' in e && e.seq)).toEqual([2])
    expect(h.queue.item('alpha', 1)?.delivered).toBe(via === 'live' ? false : undefined)
    expect(h.errors).toEqual([])
  })

  test.each(['live', 'restarted'] as const)('an all-withdrawn queue (%s) starts no engine, takes no lease or keys, and passes reconnect recovery', async via => {
    const h = await reactionHarness()
    await acceptReaction(h); await acceptReaction(h, { emoji: 'eyes' })
    await withdraw(h, 1); await withdraw(h, 2)
    if (via === 'restarted') await h.restartServer()
    expect(h.queue.openCount('alpha')).toBe(0)
    h.engine.wake('alpha')
    await start(h)
    await h.clock.advance(RECEIPT_WAIT_MS)
    expect(h.engine.running('alpha')).toBe(false)
    expect(h.engine.status('alpha')).toBeUndefined()
    expect(h.engine.snapshot('alpha')).toBeUndefined()
    expect(h.lifecycle.owner('alpha')).toBe('free')
    expect(await h.engine.recoverBeforeReconnect('alpha')).toBe(true)
    expect(await h.lifecycle.recoverBeforeReconnect('alpha')).toBe(true)
    expect(h.engine.running('alpha')).toBe(false)
    expect(h.calls).toEqual([])
    expect(h.clock.pendingCount()).toBe(0)
    expect(journalShape(h)).toEqual(via === 'live'
      ? [['accepted', 1], ['accepted', 2], ['withdrawn', 1], ['withdrawn', 2]]
      : [['reaction-key', 1], ['reaction-key', 2], ['allocation', 2]])
    expect(h.events).toEqual([])
    expect(h.errors).toEqual([])
  })

  test.each(['fixed', 'withdrawn'] as const)('an unowned accepted-only reaction head holds a later fixed item until it is durably %s', async outcome => {
    const h = await reactionHarness()
    await acceptReaction(h)
    await h.accept('successor')
    await start(h)
    await h.advance(RECEIPT_WAIT_MS)
    expect(h.preparation.owns('alpha', 1)).toBe(false)
    expect(h.engine.running('alpha')).toBe(true)
    expect(h.engine.snapshot('alpha')!.e.target).toEqual([1, 1])
    expect(h.engine.status('alpha')).toMatchObject({ seq: 1, count: 2 })
    expect(h.keyCalls()).toEqual([])
    expect(h.lifecycle.owner('alpha')).toBe('free')
    expect(h.records().filter(r => r.kind !== 'accepted').map(r => [r.kind, r.seq])).toEqual([['fixed', 2]])
    expect(h.order).not.toContain('lookup')
    await h.queue.append('alpha', outcome === 'fixed' ? fixedRecord(1, ['reaction text']) : { v: 1, kind: 'withdrawn', seq: 1, reason: 'server-post', at: h.clock.now() })
    h.engine.wake('alpha')
    await delivered(h)
    const seqs = outcome === 'fixed' ? [1, 2] : [2]
    expect(h.textCalls().map(c => c.params.text)).toEqual(outcome === 'fixed' ? ['reaction text', 'successor'] : ['successor'])
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual(seqs)
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => 'seq' in e && e.seq)).toEqual(seqs)
    expect(h.errors).toEqual([])
  })

  test('reconnect recovery passes a withdrawn head and reconciles its successor\'s retained draft first', async () => {
    const h = await reactionHarness(), p = h.p()
    await acceptReaction(h)
    await withdraw(h, 1)
    await h.accept('retained draft')
    p.connected = false
    p.box = 'retained draft'
    await h.queue.append('alpha', sentRecord(2, 1, 'text', { part: 1, at: 0, session_id: p.row.session_id, transcript_path: p.path, transcript_size: 0 }))
    expect(await h.lifecycle.recoverBeforeReconnect('alpha')).toBe(false)
    expect(h.queue.item('alpha', 2)?.delivered).toBe(false)
    expect(h.keyCalls().map(c => c.params)).toEqual([{ instance_id: 'cscb_alpha', key: 'Enter' }])
    await h.advance(DELIVERY_ROW_POLL_MS)
    expect(await h.lifecycle.recoverBeforeReconnect('alpha')).toBe(true)
    expect(h.queue.item('alpha', 2)?.delivered).toBe(true)
    expect(h.textCalls()).toEqual([])
    expect(journalShape(h).filter(([, seq]) => seq === 1)).toEqual([['accepted', 1], ['withdrawn', 1]])
    expect(h.errors).toEqual([])
  })
})
