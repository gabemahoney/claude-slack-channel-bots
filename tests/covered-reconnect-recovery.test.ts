import { requireClaudePersona, refusedPersona } from './test-helpers/persona-config.ts'
import { type SendKeysParams, type Client } from 'agent-director'
import { observeRunningAgentRow } from '../src/running-agent.ts'
import { bindHandoff, expectHandoffLines } from './test-helpers/recovery-harness.ts'
import { readHandoffBindings } from './test-helpers/retired-keys.ts'
import { errResumeFromMismatch, errSpawnNotFound } from './test-helpers/agent-director-stub.ts'
import { handoffAcceptedLine, handoffFailedLine, handoffNotAppliedLine, handoffUnknownLine } from '../src/handoff-outcome.ts'
import { describeReportedAdFailure } from '../src/ad-error-class.ts'
import { requestResumeConnectionRead, _forceResumeForPersona } from '../src/session-manager.ts'
import { LATCH_CASE_LEFTOVER, LATCH_ROW_STATE_NO_ROW, REFUSED_OPERATION_PLAIN_SPAWN } from '../src/conflict-latch.ts'
import { markedSessionInUse, SESSION_IN_USE_DIAGNOSTIC_MARKERS } from './test-helpers/agent-director-stub.ts'
import { PERSONA_EPISODE_KINDS } from '../src/persona-episodes.ts'
import { createBusySendTimingStore, launchedBusySendTiming, setBusySendTimingStore } from '../src/busy-send-timing.ts'
import { errCantSend, errDeliveryMissing, errDeliveryUnsupported, cannedBusyResult, cannedDeliveryLookup, cannedSpawnResult, cannedStatusResult, errCallTimeout, errConfigMalformed, errTmuxNotAvailable, errCwdNotFound, errInstanceIdCollision, errInvalidFlags, errJsonlMissing, errJsonlNeverWritten, errNoSessionId, errSpawnNotPausable, errSpawnNotPausableExitUncertain, errTmuxSessionConflict, errTmuxSessionCreate, errTmuxCaptureFailed, errTmuxSessionCreate as refusalResumeFailure, type PersonaGetResultOverrides } from './test-helpers/agent-director-stub.ts'
import { sentinelInMessage, assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
/** Production engine + server adapter, retained journals and authoritative AD facts. */
import { describe, expect, test, afterEach } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { _registerLaunchForTests, cancelWorkingRowWait, isLaunchInFlight, launchForLiveRowSequence, setPersonaEligibilityQuery, spawnForPersona, whenLaunchSettled } from '../src/session-manager.ts'
import { createLiveRowSequenceStop } from '../src/live-row-sequence.ts'
import { _buildReconnectSessionAdapter, _setDeliveryLifecycle } from '../src/server.ts'
import { applyDeliveryOwnRowRead, clearNotConnectedEpisodes, readPersonaOwnRow, forgetNotConnectedEpisode, reconnectMcpWithCause, restartCapReachedNoticeText, setDeliveryPersonaLookup, startupSessionManager, launchSession, waitForWaitingAndReconnectWithCause, SPAWN_ACTION_RECONNECT_DISABLED, carriedDeadEvidenceOf, AGENT_SWITCH_WHY, MCP_URL_DIFFER_WHY, setSystemPromptPreparer } from '../src/session-manager.ts'
import { createDeliveryAdScope } from '../src/delivery-ad-scope.ts'
import { createDeliveryLifecycle, NOT_NOW_RETRY_MS } from '../src/delivery-lifecycle.ts'
import { RESTART_FAILURE_CAP, recordLaunchResultOutsideRestartWork, scheduleRestart } from '../src/restart.ts'
import { getFailureCount, nextBackoffDelay, recordFailure } from '../src/backoff.ts'
import { type CoveredReconnectRun, type CoveredReconnectRequest } from '../src/delivery-lifecycle.ts'
import { runWithOwnRowRecoveryScope, UNAVAILABLE_RETRY_CAUSE_READ_ERROR, UNAVAILABLE_RETRY_CEILING_S, UNAVAILABLE_RETRY_MODE_FULL, UNAVAILABLE_RETRY_STOP_LATCHED } from '../src/unavailable-retry.ts'
import { createCoveredReconnect } from '../src/covered-delivery.ts'
import { RESUME_REFUSALS, callCounts, expectPrivateResume, expectResumeHeld } from './test-helpers/recovery-harness.ts'
import { resumeRefusal, makeStubClient, cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { currentAttemptLastError, runInAttempt, runOutsideAttempts } from '../src/unavailable-retry.ts'
import { DELIVERY_ROW_POLL_MS } from '../src/delivery-engine.ts'
import { COVERED_RECONNECT_RECONCILE_MS, NOT_NOW_RETRY_MS as REFUSAL_RETRY_MS, ENTER_DELAY_MS as REFUSAL_ENTER_DELAY_MS } from '../src/delivery-constants.ts'
import { TYPED_RECONNECT_CONFIRM_MS, TYPED_RECONNECT_POLL_MS } from '../src/delivery-constants.ts'
import { buildCoveredRecoveryUnconfirmedNotice, COVERED_DELIVERY_RETRY_MS } from '../src/covered-delivery.ts'
import { latchRowStateRead, LATCH_RECHECK_INTERVAL_MS, launchStartNotRecordedNoticeText } from '../src/conflict-latch.ts'
import { registerSession, unregisterSession } from '../src/registry.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { expectPendingOnlyWatch, makeRecoveryHarness, personaOf, personaRow, recordCallOrder, retryNow, retryWaitMs } from './test-helpers/recovery-harness.ts'
import { COVERED_AD_VERSION, PRE_AGENT_DELIVERY_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { CI_AD_RUNTIME_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { makeTransport, makeSessionServer } from './test-helpers/persona-routing-harness.ts'
import { cannedReadPaneResult } from './test-helpers/ad-results.ts'
import { PROBE_PANE_READ_LINES } from '../src/pane-read.ts'
import { heldStep, holdFirstSync } from './test-helpers/durable-io.ts'
import { makeCoveredAdSim, type CoveredAdSim } from './test-helpers/covered-ad-sim.ts'
import { createPersonaBringUpController } from '../src/persona-bringup-controller.ts'
import { checkLaunchConfigDir } from '../src/session-manager.ts'
import { PersonaSlackTokens } from '../src/persona-credentials.ts'
import { makeConnectionHarness } from './test-helpers/persona-connection-harness.ts'
import { makeDeferredWebApiCall } from './test-helpers/slack-stub.ts'
import { APP_TOKEN_PREFIX, BOT_TOKEN_PREFIX, fakeToken, writeCredentialsFile } from './test-helpers/credentials.ts'
import { injectedInput } from './test-helpers/delivery-queue.ts'
import { dirname, relative } from 'node:path'

describe('b.k9t covered reconnect keeps its current lease', () => {
  // All controlled AD/Slack waits are microtask-only and finite. The normal
  // Bun case timeout also bounds the harness's real scratch-journal I/O.
  async function step<T>(work: Promise<T>, stage: string): Promise<T> {
    let result: { value: T } | { error: unknown } | undefined
    work.then(value => { result = { value } }, error => { result = { error } })
    for (let turn = 0; turn < 30_000 && !result; turn++) await Promise.resolve()
    if (!result) throw new Error(`b.k9t controlled step did not settle: ${stage}`)
    if ('error' in result) throw result.error
    return result.value
  }

  const windows = ['completed pause', 'pause in flight', 'pause_in_progress', 'pause_uncertain', 'exit_uncertain', 'genuine end during pause'] as const
  const cases = windows.flatMap(window => (window === 'genuine end during pause' ? ['ended'] as const : ['ended', 'missing'] as const)
    .map(endedState => ({ window, endedState })))
  test.each(cases)('$window: confirmed credentials change resumes once despite $endedState and a queued engine tick', async ({ window, endedState }) => {
    const holdPause = window === 'pause in flight' || window === 'genuine end during pause'
    const refusal = window === 'pause_in_progress' || window === 'pause_uncertain' || window === 'exit_uncertain' ? window : undefined
    const h = makeRecoveryHarness({ personas: [{}], harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    const root = dirname(h.home)
    const conn = makeConnectionHarness([persona], root, { files: true })
    const postPause = heldStep(), postPauseEntered = heldStep(), resume = heldStep(), resumeEntered = heldStep()
    const pause = heldStep(), pauseEntered = heldStep()
    const preparation = heldStep(), preparationEntered = heldStep()
    const auth = makeDeferredWebApiCall()
    let engine: EngineHarness | undefined
    const preparedOwners: string[] = []
    let paused = false, postPauseRead = false
    let reconnectLease: (() => void) | undefined
    let launch: ReturnType<typeof h.launch> | undefined
    let changing: ReturnType<ReturnType<typeof createPersonaBringUpController>['changeCredentials']> | undefined
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'k9t-kept-conversation' })
    const bringup = createPersonaBringUpController({
      dryRun: false, clock: h.clock, log: line => h.lines.push(line), checkConfigDir: checkLaunchConfigDir,
      connections: { ...conn.connections, status: conn.manager.status, stop: conn.manager.stop },
      appliedPersonas: () => h.config.personas,
      onLeftUp: () => { unregisterSession(key); engine!.p(key).connected = false },
      launch: () => { launch = h.launch(key); return launch },
    })
    conn.onStatus = (k, status) => bringup.onConnectionStatus(k, status)
    h.script({ binaryVersion: COVERED_AD_VERSION,
      spawnFn: () => { throw errInstanceIdCollision() },
      getFn: () => row,
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: async params => {
        expect(params).toEqual({ instance_id: row.instance_id, only_if_waiting: true })
        // In the genuine-end control AD is still waiting when pause starts;
        // the test delivers the independent end while this call is held.
        if (window !== 'genuine end during pause') row = { ...row, state: 'ended' }
        paused = true
        if (holdPause) { pauseEntered.release(); await pause.promise }
        if (refusal) throw refusal === 'exit_uncertain' ? errSpawnNotPausableExitUncertain() : errSpawnNotPausable('pause', refusal)
        return {}
      },
      resumeFn: async () => {
        resumeEntered.release(); await resume.promise
        row = { ...row, state: 'waiting' }
        registerSession(persona.working_directory, key, makeTransport('k9t-resumed'), makeSessionServer([]))
        engine!.p(key).connected = true
        return { instance_id: row.instance_id }
      },
    })
    const get = h.stub.client.get.bind(h.stub.client)
    h.stub.client.get = async params => {
      if (paused && !postPauseRead && !holdPause) {
        postPauseRead = true
        if (refusal) {
          // Deliver the dead row through the production shared own-row reader
          // while the refusal branch's first get is still outstanding. No
          // resumePending assignment has run, and its ready() check is next.
          row = { ...row, state: endedState }
          await readPersonaOwnRow(key, { site: 'reconnect', what: 'concurrent refusal-row observation' })
        }
        postPauseEntered.release()
        await postPause.promise
      }
      return get(params)
    }
    try {
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client,
        onRow: applyDeliveryOwnRowRead, scheduleRestart,
        // A real accepted Head still awaiting preparation keeps the engine's
        // acquired lease observable, without a fake acquire or engine policy.
        prepare: () => { preparedOwners.push(engine!.lifecycle.owner(key)); preparationEntered.release(); return preparation.promise },
      })
      const life = engine.lifecycle
      const acquire = life.acquire.bind(life)
      life.acquire = (k, owner) => {
        const lease = acquire(k, owner)
        if (k === key && owner === 'reconnect' && !reconnectLease) reconnectLease = lease
        return lease
      }
      _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
      life.observeRow(key, row)
      expect(await step(bringup.bringUp(persona, h.config.personas), 'initial Slack bring-up')).toMatchObject({ outcome: 'up' })
      registerSession(persona.working_directory, key, makeTransport('k9t-before'), makeSessionServer([]))
      const accepted = await engine.queue.accept(key, injectedInput({ text: 'queued during credentials recovery' }))
      expect(accepted.status).toBe('accepted')

      const next = new PersonaSlackTokens(fakeToken(BOT_TOKEN_PREFIX, 'k9t-next-bot'), fakeToken(APP_TOKEN_PREFIX, 'k9t-next-app'))
      conn.slack.addCredentials(key, 'confirmed-change', next, { authTest: [auth.outcome] })
      writeCredentialsFile(root, relative(root, persona.credentials_file), { bot_token: next.botToken, app_token: next.appToken })
      changing = bringup.changeCredentials(persona, h.config.personas, conn.manager)
      // Refuse the old connection while the confirmed replacement is held,
      // then let the real status listener start the bring-up launch.
      conn.stub(persona).script.connect.push({ kind: 'platform', error: 'invalid_auth' })
      conn.stub(persona).socket.drop()
      await step(conn.clock.flush(), 'old connection refusal')
      expect(bringup.state(key)?.outcome).toBe('broken')
      auth.settle()
      expect(await step(changing, 'confirmed credentials swap')).toEqual({ kind: 'swapped', cameBackUp: true })
      await step(holdPause ? pauseEntered.promise : postPauseEntered.promise, `${window} boundary entered`)
      expect(h.lines.some(line => line.includes('up after its confirmed credentials change'))).toBe(true)
      expect(life.coveredReconnectRun(key)?.resumePending === true).toBe(window === 'completed pause')
      expect(reconnectLease).toBeDefined()
      if (window === 'genuine end during pause') expect(row.state).toBe('waiting')

      // Any own-row reader can publish this fact before reconnect's held get.
      row = { ...row, state: endedState }
      applyDeliveryOwnRowRead(key, row)
      const tick = engine.tick(key)
      await step(Promise.race([tick, preparationEntered.promise]), 'engine tick reached lease boundary')
      const ownerDuringTick = life.owner(key)
      const exactLeaseDuringTick = life.ownsLease(key, reconnectLease)
      pause.release(); postPause.release()
      // Baseline returns transient here; fixed code reaches the held resume.
      await step(Promise.race([launch!, resumeEntered.promise]), 'resume or reconnect outcome')
      expect({ ownerDuringTick, exactLeaseDuringTick, resumes: h.stub.calls.resumeCalls.length })
        .toEqual({ ownerDuringTick: 'reconnect', exactLeaseDuringTick: true, resumes: 1 })
      expect(life.owner(key)).toBe('reconnect')
      expect(life.ownsLease(key, reconnectLease)).toBe(true)
      expect(preparedOwners).toEqual([])
      // A second dead-state transition while the resume call is outstanding
      // is still this run's own paused Conversation.
      row = { ...row, state: endedState === 'ended' ? 'missing' : 'ended' }
      applyDeliveryOwnRowRead(key, row)
      await step(engine.tick(key), 'engine tick during pending resume')
      expect(life.owner(key)).toBe('reconnect')
      expect(life.ownsLease(key, reconnectLease)).toBe(true)
      expect(preparedOwners).toEqual([])
      expect(h.stub.calls.sendKeysCalls).toEqual([])
      resume.release()
      expect(await step(launch!, 'credentials launch completed')).toEqual({ key, action: 'reconnected' })
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: persona.agent_delivery, send_mode: 'steer_turn' }])
      expect(row.session_id).toBe('k9t-kept-conversation')
      expect(h.stub.calls.pauseCalls).toHaveLength(1)
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.deferred(key)).toBeUndefined()
      expect(h.restartAsks).toEqual([])
      expect(h.controller.isArmed(key)).toBe(false)
      expect(h.errors.filter(line => line.includes('Scheduling restart'))).toEqual([])
      expect(h.clock.pending().filter(timer => timer.delayMs === NOT_NOW_RETRY_MS[0])).toEqual([])
      preparation.release(); await step(tick, 'queued tick completed')

      // Once resume returned, an ordinary subsequent end must revoke leases.
      life.observeRow(key, row)
      const release = life.acquire(key, 'reconnect')!
      expect(release).toBeDefined()
      applyDeliveryOwnRowRead(key, { ...row, state: 'ended' })
      expect(life.owner(key)).toBe('free')
      expect(life.ownsLease(key, release)).toBe(false)
      await step(engine.tick(key), 'engine proceeds after genuine end')
      expect(preparedOwners).toEqual(['delivery'])
    } finally {
      if (!auth.settled) auth.settle()
      pause.release(); postPause.release(); resume.release(); preparation.release()
      if (changing) await step(changing, 'cleanup credentials swap')
      if (launch) await step(launch, 'cleanup launch')
      bringup.cancelAll(); await step(conn.manager.stopAll(), 'cleanup Slack')
      assertNoLeak([h.captured(), conn.lines, conn.statuses, engine?.errors])
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); unregisterSession(key); h.cleanup()
      expect(h.clock.pendingCount()).toBe(0)
      expect(conn.clock.pendingCount()).toBe(0)
    }
  })

  test.each(['different session', 'resume returned', 'retired run'] as const)('%s end releases the reconnect lease for queued delivery', async boundary => {
    const preparedOwners: string[] = []
    const engine = await makeEngineHarness({ prepare: async key => { preparedOwners.push(engine.lifecycle.owner(key)) } })
    const life = engine.lifecycle, key = 'alpha', row = { ...engine.p(key).row, busy_send: 'covered' as const }
    try {
      life.observeRow(key, row)
      const run = life.beginCoveredReconnect(key, row.session_id)!
      run.resumePending = true
      let release = life.acquire(key, 'reconnect')!
      if (boundary === 'resume returned') {
        // A+ also protects resumePending=false before pause returns. Model
        // actual successful completion: retire the run and release its lease,
        // then prove a later unrelated lease is invalidated by a genuine end.
        run.resumePending = false
        life.finishCoveredReconnectRun(key, run)
        release()
        release = life.acquire(key, 'reconnect')!
      }
      if (boundary === 'retired run') life.finishCoveredReconnectRun(key, run)
      Object.assign(engine.p(key).row, row, { state: 'ended', ...(boundary === 'different session' ? { session_id: 'independent-conversation' } : {}) })
      life.observeRow(key, engine.p(key).row)
      expect(life.owner(key)).toBe('free')
      expect(life.ownsLease(key, release)).toBe(false)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      // A real engine tick can now take the free lease to prepare its Head.
      expect((await engine.queue.accept(key, injectedInput({ text: 'ordinary queued work' }))).status).toBe('accepted')
      await engine.tick()
      expect(preparedOwners).toEqual(['delivery'])
      expect(life.owner(key)).toBe('free')
    } finally { await engine.cleanup() }
  })
})

function expectOwnPairReceipts(engine: EngineHarness, key: string, ad: CoveredAdSim) {
  for (const message of ad.admissions.filter(message => message.result.class === 'delivered_confirmed')) {
    const receipts = engine.records(key).filter(record => record.kind === 'delivered' && record.receipt.uuid === message.pair.delivery_request_id)
    expect(receipts).toEqual([expect.objectContaining({ ad: {
      launch_token: message.result.launch_token, session_id: message.result.session_id, evidence_kind: message.result.evidence_kind,
    } })])
  }
}

describe('Agent Delivery switches preserve queued custody', () => {
  // Compose the existing owners once; each case supplies its own AD answers,
  // durability gates and assertions rather than another delivery policy.
  function makeSwitchComposition(agentDelivery: 'busy_send' | 'typed') {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ personas: [{ agent_delivery: agentDelivery }], deliveryScope: scope, harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    return {
      h, key, persona, scope, adapter,
      async start(row: ReturnType<typeof personaRow>, options: Pick<NonNullable<Parameters<typeof makeEngineHarness>[0]>, 'queueFs' | 'onEvent' | 'busySendTiming'> = {}) {
        engine = await makeEngineHarness({ keys: [key], clock: h.clock, ...options,
          clientFor: async () => h.stub.client, onRow: applyDeliveryOwnRowRead,
          reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
        })
        _setDeliveryLifecycle(engine.lifecycle)
        row = { ...row, jsonl_path: engine.p(key).path, transcript_status: 'present' }
        Object.assign(engine.p(key).row, row)
        return { engine, row }
      },
      async cleanup() {
        try {
          // Both captures must be checked while their written files exist.
          assertNoLeak([h.captured(), engine?.errors, engine?.events, ...(engine ? [writtenFile(engine.root)] : [])])
        } finally {
          try { await engine?.cleanup() }
          finally {
            _setDeliveryLifecycle(undefined)
            unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
          }
        }
      },
    }
  }

  test.each([
    ...(['safe Final', 'unknown'] as const).flatMap(outcome => [false, true].map(timingIoFailure => ({ outcome, timingIoFailure, mode: 'ordinary' }))),
    ...['adopt', 'refuse'].map(mode => ({ outcome: 'safe Final', timingIoFailure: false, mode })),
  ])('Busy Send to Typed ($mode) reconciles $outcome with timing I/O failure=$timingIoFailure before pending text', async ({ outcome, timingIoFailure, mode }) => {
    const composition = makeSwitchComposition('busy_send')
    const { h, key, persona, scope, adapter } = composition
    const binding = mode === 'ordinary' ? undefined : bindHandoff(h, key)
    const mismatch = binding && errResumeFromMismatch(binding.fromAgent)
    let timingBroken = false
    const timingStore = createBusySendTimingStore({ read: () => undefined, write() { if (timingBroken) throw Error('inert timing record write failure') } })
    setBusySendTimingStore(timingStore)
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'delivery-switch-conversation' })
    let session = registerSession(persona.working_directory, key, makeTransport('before-switch'), makeSessionServer([]))
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let switched = false
    const ad = makeCoveredAdSim({ row: () => row, now: h.clock.now })
    const refusal = holdFirstSync(() => engine?.records(key).some(r => r.kind === 'refused') === true, { armed: false })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => row, statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, state: 'ended' }; session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: params => {
        if (mode === 'refuse' && params.resume_from) throw mismatch
        expect(params).toEqual({ instance_id: row.instance_id, delivery: 'typed',
          ...(mode === 'adopt' ? { resume_from: binding!.fromAgent } : {}) })
        switched = true
        const outstanding = ad.held()
        ad.endConversation('delivery_switched')
        if (outcome === 'unknown') for (const message of outstanding) ad.lookup(message.pair, cannedDeliveryLookup(null, 'unknown'))
        row = { ...row, state: 'waiting', busy_send: 'not_covered',
          ...(mode === 'adopt' ? { session_id: 'adopted-conversation' } : {}) }
        session = registerSession(persona.working_directory, key, makeTransport('after-switch'), makeSessionServer([]))
        engine!.p(key).connected = true
        return { instance_id: row.instance_id }
      },
      sendKeysFn: async params => {
        if (params.send_mode) {
          const answer = await ad.sendKeysFn(params)
          if (answer instanceof Error) return answer
          if (params.text === 'receipted part') ad.boundary()
          return ad.result({ caller_uuid: params.caller_uuid!, delivery_request_id: params.delivery_request_id! })!
        }
        // This assertion runs at the actual typed boundary, not after drain.
        expect(switched).toBe(true)
        expect(engine!.order).toContain('append:refused:1')
        expect(engine!.records(key).filter(r => r.kind === 'refused')).toEqual([
          expect.objectContaining({ seq: 1, attempt: 2 }),
          expect.objectContaining({ seq: 2, attempt: 1 }),
        ])
        return engine!.client(key).sendKeys(params)
      },
      getDeliveryFn: params => { expect(ad.message(params)).toBeDefined(); return ad.getDeliveryFn(params) },
    })
    try {
      ;({ engine, row } = await composition.start(row, { queueFs: refusal.io.fs, busySendTiming: launchedBusySendTiming }))
      const head = await engine.accept('multipart original', key, ['receipted part', 'pending part\n🙂'])
      await engine.accept('queued successor', key)
      await engine.tick(key)
      expect(ad.admissions.map(message => message.body)).toEqual(['receipted part', 'pending part\n🙂', 'queued successor'])
      expect(ad.held().map(message => message.body)).toEqual(['pending part\n🙂', 'queued successor'])
      expect(engine.records(key).filter(r => r.kind === 'delivered')).toEqual([
        expect.objectContaining({ seq: head.accepted.seq, part: 1, receipt: { path: 'agent-director:get-delivery', uuid: h.stub.calls.sendKeysCalls[0]!.delivery_request_id } }),
      ])
      expect(engine.records(key).filter(r => r.kind === 'submitted').map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2], [2, 1]])
      expect(engine.queue.openCount(key)).toBe(2)
      const conversation = row.session_id
      if (timingIoFailure) { timingBroken = true; timingStore.begin(key, 'after_turn') }
      persona.agent_delivery = 'typed'
      expect(row.busy_send).toBe('covered')
      session.connected = false; engine.p(key).connected = false
      expect(await scope.run(key, h.stub.client as unknown as Client, () => {}, () => adapter(key))).toBe('success')
      const ordinary = { instance_id: row.instance_id, delivery: 'typed' } as const
      expect(h.stub.calls.resumeCalls).toEqual(binding
        ? [{ ...ordinary, resume_from: binding.fromAgent }, ...(mode === 'refuse' ? [ordinary] : [])] : [ordinary])
      expect(row.session_id).toBe(mode === 'adopt' ? 'adopted-conversation' : conversation)
      if (binding) expectHandoffLines(h, mode === 'adopt' ? handoffAcceptedLine(key, binding)
        : handoffFailedLine(key, binding, describeReportedAdFailure(mismatch!), 'adoption-refusal'))
      expect(row.busy_send).toBe('not_covered')
      const callsAtSwitch = structuredClone(h.stub.calls.sendKeysCalls)
      if (outcome === 'unknown') {
        await engine.advance(COVERED_DELIVERY_RETRY_MS * 3)
        expect(h.stub.calls.sendKeysCalls).toEqual(callsAtSwitch)
        expect(h.stub.calls.getDeliveryCalls.length).toBeGreaterThan(0)
        expect(engine.records(key).filter(r => r.kind === 'refused')).toEqual([])
        expect(engine.records(key).filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1]])
        expect(engine.records(key).filter(r => r.kind === 'submitted').map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2], [2, 1]])
        expect(engine.queue.openCount(key)).toBe(2)
      } else {
        refusal.state.armed = true
        // The real journal has written refusal bytes but cannot publish the
        // durable decision until its held fsync returns.
        await h.clock.advance(DELIVERY_ROW_POLL_MS * 4)
        expect(refusal.io.held()).toBe(1)
        expect(engine.order).not.toContain('append:refused:1')
        expect(engine.queue.item(key, 1)!.records.some(r => r.kind === 'refused')).toBe(false)
        expect(h.stub.calls.sendKeysCalls).toEqual(callsAtSwitch)
        await h.clock.advance(COVERED_DELIVERY_RETRY_MS)
        expect(h.stub.calls.sendKeysCalls).toEqual(callsAtSwitch)
        refusal.gate.release()
        await h.clock.flush()
        await engine.until(() => engine!.queue.openCount(key) === 0)
        expect(engine.textCalls(key).map(c => c.params.text)).toEqual(['pending part\n🙂', 'queued successor'])
        expect(engine.keyCalls(key).map(c => c.params.key ?? c.params.text)).toEqual(['pending part\n🙂', 'Enter', 'queued successor', 'Enter'])
        expect(h.stub.calls.sendKeysCalls.filter(p => p.send_mode).map(p => p.text)).toEqual(['receipted part', 'pending part\n🙂', 'queued successor'])
        expect(engine.records(key).filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2], [2, 1]])
        expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
        const afterDrain = structuredClone(h.stub.calls.sendKeysCalls)
        await engine.advance(COVERED_DELIVERY_RETRY_MS * 2)
        expect(h.stub.calls.sendKeysCalls).toEqual(afterDrain)
      }
      expect(h.stub.calls.pauseCalls).toHaveLength(1)
      expectOwnPairReceipts(engine, key, ad)
      expect(h.stub.calls.spawnCalls).toEqual([])
      expect(h.stub.calls.readPaneCalls).toEqual([])
      // Unknown custody deliberately reports its hold through onError.
      expect(engine.errors).toEqual(outcome === 'unknown' ? [
        new Error('lookup-unknown: outcome unknown; automatic resend forbidden'),
      ] : [])
    } finally {
      refusal.gate.release()
      setBusySendTimingStore(undefined)
      await composition.cleanup()
    }
  })

  test.each((['unsent', 'plain sent', 'unknown outcome'] as const).flatMap(pending => (['next_step', 'after_turn'] as const).map(timing => ({ pending, timing }))))('Typed to Busy Send resumes the Conversation with an $pending head, $timing', async ({ pending, timing }) => {
    const composition = makeSwitchComposition('typed')
    const { h, key, persona } = composition
    let row = personaRow(h, key, { busy_send: 'not_covered', session_id: 'typed-switch-conversation' })
    let session = registerSession(persona.working_directory, key, makeTransport('typed-before'), makeSessionServer([]))
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let switched = false
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => row, statusFn: () => cannedStatusResult({ state: row.state }),
      spawnFn: () => { throw errInstanceIdCollision() },
      resumeFn: params => {
        expect(params).toEqual({ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' })
        switched = true
        row = { ...row, state: 'waiting', busy_send: 'covered' }
        session = registerSession(persona.working_directory, key, makeTransport('busy-after'), makeSessionServer([]))
        engine!.p(key).connected = true
        return { instance_id: row.instance_id }
      },
      sendKeysFn: params => {
        if (!params.send_mode) {
          expect(switched).toBe(false)
          return engine!.client(key).sendKeys(params)
        }
        expect(switched).toBe(true)
        expect(params).toMatchObject({ send_mode: timing === 'after_turn' ? 'wait_turn' : 'steer_turn', confirmed_delivery: true })
        return cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id,
          class: 'delivered_confirmed', final: true, reason: 'delivered', wait: null })
      },
    })
    try {
      ;({ engine, row } = await composition.start(row, {
        busySendTiming: () => timing,
        onEvent: event => { if (event.type === 'delivered' && event.part === 1 && event.seq === 1) engine!.p(key).up = false },
      }))
      await engine.accept('multipart original', key, ['typed receipt', 'waiting part\n🙂'])
      await engine.accept('waiting successor', key)
      await engine.tick(key)
      await engine.until(() => engine!.records(key).some(r => r.kind === 'delivered'))
      expect(engine.records(key).filter(r => r.kind === 'delivered')).toEqual([
        expect.objectContaining({ seq: 1, part: 1, receipt: { path: engine.p(key).path, uuid: expect.any(String), offset: expect.any(Number) } }),
      ])
      if (pending !== 'unsent') {
        engine.p(key).autoReceipt = false; engine.p(key).up = true
        await engine.until(() => engine!.keyCalls(key).filter(c => c.params.key === 'Enter').length === 2)
        expect(engine.records(key).filter(r => r.kind === 'sent').map(r => [r.seq, 'part' in r ? r.part : undefined])).toEqual([[1, 1], [1, 2]])
      }
      if (pending === 'unknown outcome') await engine.queue.append(key, { v: 1, kind: 'sent', seq: 1,
        attempt: engine.queue.item(key, 1)!.nextAttempt, at: engine.clock.now(), unknown_outcome: true,
        quarantine: { path: engine.root + '/synthetic-quarantine', line: 1 } })
      expect(engine.queue.openCount(key)).toBe(2)
      const beforeSwitch = structuredClone(h.stub.calls.sendKeysCalls), conversation = row.session_id
      h.config.personas = [{ ...requireClaudePersona(persona), agent_delivery: 'busy_send' }]
      expect(row.busy_send).toBe('not_covered')
      // AD reports the previous launch ended; the production collision ladder
      // resumes that same conversation with the replacement applied entry.
      row = { ...row, state: 'ended' }; session.connected = false; engine.p(key).connected = false
      expect(await h.drive(h.launch(key))).toEqual({ key, action: 'resumed' })
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' }])
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.calls.spawnCalls[0]!.delivery).toBe('busy_send')
      expect(row.session_id).toBe(conversation)
      expect(row.busy_send).toBe('covered')
      engine.p(key).up = true
      if (pending === 'unknown outcome') {
        await engine.advance(COVERED_DELIVERY_RETRY_MS * 3)
        expect(h.stub.calls.sendKeysCalls).toEqual(beforeSwitch)
        expect(engine.records(key).filter(r => r.kind === 'submitted' || r.kind === 'refused')).toEqual([])
        expect(engine.records(key).filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1]])
        expect(engine.queue.openCount(key)).toBe(2)
      } else {
        await engine.until(() => engine!.queue.openCount(key) === 0)
        expect(h.stub.calls.sendKeysCalls.slice(beforeSwitch.length).map(p => [p.text, p.send_mode])).toEqual([
          ['waiting part\n🙂', timing === 'after_turn' ? 'wait_turn' : 'steer_turn'], ['waiting successor', timing === 'after_turn' ? 'wait_turn' : 'steer_turn'],
        ])
        expect(engine.records(key).filter(r => r.kind === 'submitted').map(r => [r.seq, r.part])).toEqual([[1, 2], [2, 1]])
        expect(engine.records(key).filter(r => r.kind === 'refused')).toEqual([])
        expect(engine.records(key).filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2], [2, 1]])
        expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
        const afterDrain = structuredClone(h.stub.calls.sendKeysCalls)
        await engine.advance(COVERED_DELIVERY_RETRY_MS * 2)
        expect(h.stub.calls.sendKeysCalls).toEqual(afterDrain)
      }
      expect(h.stub.calls.getDeliveryCalls).toEqual([])
      expect(h.stub.calls.readPaneCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([])
    } finally {
      await composition.cleanup()
    }
  })

  test('agent_not_covered racing the Typed Launch requires durable refusal and a fresh uncovered row before FIFO fallback', async () => {
    const composition = makeSwitchComposition('busy_send')
    const { h, key, persona } = composition
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'racing-switch-conversation' })
    let session = registerSession(persona.working_directory, key, makeTransport('race-before'), makeSessionServer([]))
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    const answer = heldStep(), trace: string[] = []
    let inFlight = false, switched = false, rejected = false
    const refusal = holdFirstSync(() => engine?.records(key).some(r => r.kind === 'refused') === true, { armed: false })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => {
        if (rejected) {
          expect(row.busy_send).toBe('not_covered')
          expect(engine!.order).toContain('append:refused:1')
          trace.push('fresh-uncovered')
        }
        return row
      },
      statusFn: () => cannedStatusResult({ state: row.state }),
      spawnFn: () => { throw errInstanceIdCollision() },
      resumeFn: params => {
        expect(params).toEqual({ instance_id: row.instance_id, delivery: 'typed' })
        trace.push('launch-typed'); switched = true
        row = { ...row, state: 'waiting', busy_send: 'not_covered' }
        session = registerSession(persona.working_directory, key, makeTransport('race-after'), makeSessionServer([]))
        engine!.p(key).connected = true
        return { instance_id: row.instance_id }
      },
      sendKeysFn: async params => {
        if (params.send_mode) {
          if (params.text === 'earlier receipt') return cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id,
            class: 'delivered_confirmed', final: true, reason: 'delivered', wait: null })
          trace.push('covered-dispatch'); inFlight = true
          await answer.promise
          expect(switched).toBe(true)
          rejected = true; trace.push('cant-send')
          throw errCantSend({ reason: 'agent_not_covered', resend_safe: true, retry_with: 'new_send' })
        }
        expect(trace.indexOf('fresh-uncovered')).toBeGreaterThan(trace.indexOf('cant-send'))
        expect(engine!.order).toContain('append:refused:1')
        trace.push('typed')
        return engine!.client(key).sendKeys(params)
      },
    })
    try {
      ;({ engine, row } = await composition.start(row, { queueFs: refusal.io.fs }))
      await engine.accept('multipart original', key, ['earlier receipt', 'racing part\n🙂'])
      await engine.accept('racing successor', key)
      const work = engine.tick(key)
      // Use timer turns while the AD answer is held; awaiting tick would wait
      // for the very reply this case is arranging to race with the Launch.
      await h.clock.advance(DELIVERY_ROW_POLL_MS * 4)
      expect(inFlight).toBe(true)
      expect(engine.records(key).filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1]])
      expect(engine.records(key).filter(r => r.kind === 'submitted').map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2]])
      const conversation = row.session_id
      h.config.personas = [{ ...requireClaudePersona(persona), agent_delivery: 'typed' }]
      expect(row.busy_send).toBe('covered')
      row = { ...row, state: 'ended' }; session.connected = false; engine.p(key).connected = false
      expect(await h.drive(h.launch(key))).toEqual({ key, action: 'resumed' })
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'typed' }])
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.calls.spawnCalls[0]!.delivery).toBe('typed')
      expect(row.session_id).toBe(conversation)
      expect(row.busy_send).toBe('not_covered')
      expect(trace).toEqual(['covered-dispatch', 'launch-typed'])
      refusal.state.armed = true
      answer.release()
      await h.clock.flush()
      expect(refusal.io.held()).toBe(1)
      expect(engine.queue.item(key, 1)!.records.some(r => r.kind === 'refused')).toBe(false)
      expect(engine.keyCalls(key)).toEqual([])
      const heldCalls = structuredClone(h.stub.calls.sendKeysCalls)
      await h.clock.advance(COVERED_DELIVERY_RETRY_MS)
      expect(h.stub.calls.sendKeysCalls).toEqual(heldCalls)
      refusal.gate.release()
      await work
      await h.clock.flush()
      await engine.until(() => engine!.queue.openCount(key) === 0)
      expect(trace.slice(0, 4)).toEqual(['covered-dispatch', 'launch-typed', 'cant-send', 'fresh-uncovered'])
      expect(h.stub.calls.sendKeysCalls.filter(p => p.send_mode).map(p => p.text)).toEqual(['earlier receipt', 'racing part\n🙂'])
      expect(engine.textCalls(key).map(c => c.params.text)).toEqual(['racing part\n🙂', 'racing successor'])
      expect(engine.keyCalls(key).map(c => c.params.key ?? c.params.text)).toEqual(['racing part\n🙂', 'Enter', 'racing successor', 'Enter'])
      expect(engine.records(key).filter(r => r.kind === 'refused')).toEqual([expect.objectContaining({ seq: 1, attempt: 2 })])
      expect(engine.records(key).filter(r => r.kind === 'delivered').map(r => [r.seq, r.part])).toEqual([[1, 1], [1, 2], [2, 1]])
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
      const afterDrain = structuredClone(h.stub.calls.sendKeysCalls)
      await engine.advance(COVERED_DELIVERY_RETRY_MS * 2)
      expect(h.stub.calls.sendKeysCalls).toEqual(afterDrain)
      expect(h.stub.calls.getDeliveryCalls).toEqual([])
      expect(h.stub.calls.readPaneCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([])
      expect(engine.errors).toEqual([])
    } finally {
      answer.release(); refusal.gate.release()
      await composition.cleanup()
    }
  })
})

describe('standalone reconnect and launch ownership', () => {
  test.each(['acknowledged', 'replaced', 'cleared'] as const)(
    'a handoff %s during initial recovery cannot change the standalone reconnect in progress', async change => {
      const h = makeRecoveryHarness({ harnessNow: true, personas: [{}] })
      const key = h.keys[0]!, start = h.clock.now()
      const entry = change === 'acknowledged' ? undefined : bindHandoff(h, key)
      const life = createDeliveryLifecycle({ clock: h.clock })
      const recovery = heldStep()
      let entered = false
      life.setRecovery(async () => { entered = true; await recovery.promise; return true })
      let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
      h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => row,
        pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
        resumeFn: () => { row = { ...row, state: 'waiting' }; return { instance_id: row.instance_id } },
      })
      const ordinary = { instance_id: row.instance_id, delivery: personaOf(h, key).agent_delivery, send_mode: 'steer_turn' } as const
      const reconnect = () => reconnectMcpWithCause(key, latchRowStateRead('waiting'))
      _setDeliveryLifecycle(life)
      const first = reconnect()
      try {
        await h.clock.flush()
        expect(entered).toBe(true)
        expect(h.stub.calls.getCalls).toEqual([])
        expect(h.clock.now()).toBe(start)
        if (change === 'cleared') expect(h.retiredKeys.removeHandoffBinding(key, entry!.requestId).outcome).toBe('written')
        const current = change === 'cleared' ? undefined : bindHandoff(h, key, 'later')
        const writes = h.retiredKeyWrites.length
        recovery.release()
        const result = await first
        assertNoLeak([result, h.captured()])
        expect(result).toEqual({ outcome: 'ok' })
        expect(h.stub.calls.resumeCalls).toStrictEqual([ordinary])
        expect(h.retiredKeyWrites).toHaveLength(writes)
        expect(h.retiredKeys.handoffBinding(key)).toEqual(current)
        expect(readHandoffBindings(h.stateDir)).toEqual(current ? new Map([[key, current]]) : new Map())
        expectHandoffLines(h)

        const next = await reconnect()
        assertNoLeak([next, h.captured()])
        expect(next).toEqual({ outcome: 'ok' })
        expect(h.stub.calls.resumeCalls).toStrictEqual([ordinary, current ? { ...ordinary, resume_from: current.fromAgent } : ordinary])
        expect(h.retiredKeyWrites).toHaveLength(writes + (current ? 1 : 0))
        expect(h.retiredKeys.handoffBinding(key)).toBeUndefined()
        expect(readHandoffBindings(h.stateDir)).toEqual(new Map())
        expectHandoffLines(h, ...(current ? [handoffAcceptedLine(key, current)] : []))
      } finally {
        recovery.release()
        await Promise.allSettled([first])
        await life.stop(); _setDeliveryLifecycle(undefined); clearNotConnectedEpisodes()
        try { assertNoLeak([h.captured(), h.stub.calls.resumeCalls]) } finally { h.cleanup() }
      }
    },
  )

  test.each(['absent', 'ended', 'unreadable', 'latched', 'disabled', 'ordinary success', 'unconfirmed'] as const)(
    '%s without resume keeps the request for an independent launch', async reason => {
      const h = makeRecoveryHarness({ harnessNow: true })
      const key = h.keys[0]!, persona = personaOf(h, key)
      const binding = bindHandoff(h, key)
      const life = createDeliveryLifecycle({ clock: h.clock })
      _setDeliveryLifecycle(life)
      try {
        const row = personaRow(h, key, { state: reason === 'ended' ? 'ended' : 'waiting',
          busy_send: reason === 'ordinary success' || reason === 'unconfirmed' ? 'not_covered' : 'covered' })
        if (reason === 'latched') h.latchSet.set(key, { latchCase: LATCH_CASE_LEFTOVER,
          refusedOperation: REFUSED_OPERATION_PLAIN_SPAWN, rowState: LATCH_ROW_STATE_NO_ROW })
        if (reason === 'ordinary success') h.connectOnNextEnter(key)
        h.script({ binaryVersion: reason === 'disabled' ? PRE_AGENT_DELIVERY_AD_VERSION : COVERED_AD_VERSION,
          getFn: () => reason === 'absent' ? errSpawnNotFound() : reason === 'unreadable' ? errCallTimeout('get') : row })
        const work = reconnectMcpWithCause(key, latchRowStateRead('waiting'))
        await h.clock.flush()
        if (reason === 'ordinary success' || reason === 'unconfirmed') await h.clock.advance(REFUSAL_ENTER_DELAY_MS)
        if (reason === 'unconfirmed') await h.clock.advance(TYPED_RECONNECT_CONFIRM_MS + TYPED_RECONNECT_POLL_MS)
        const result = await work
        assertNoLeak({ captured: h.captured(), result })
        if (reason === 'absent' || reason === 'ended') expect(result.outcome).toBe('dead-session')
        else if (reason === 'unreadable') expect(result).toEqual({ outcome: 'profile-skipped' })
        else if (reason === 'ordinary success') expect(result).toEqual({ outcome: 'ok' })
        else if (reason === 'unconfirmed') expect(result.outcome).toBe('connection-unconfirmed')
        else expect(result).toEqual({ outcome: 'transient', ...(reason === 'latched' ? { latched: true } : {}),
          ...(reason === 'disabled' ? { retryDisabled: true } : {}) })
        expect(h.stub.calls.resumeCalls).toEqual([])
        expect(h.retiredKeys.handoffBinding(key)).toEqual(binding)
        expectHandoffLines(h)
        if (reason === 'ended') {
          expect((await _forceResumeForPersona(persona, h.config)).result.action).toBe('resumed')
          expect(h.stub.calls.resumeCalls[0]?.resume_from).toBe(binding.fromAgent)
          expectHandoffLines(h, handoffAcceptedLine(key, binding))
        }
      } finally {
        await life.stop(); _setDeliveryLifecycle(undefined); clearNotConnectedEpisodes()
        try { assertNoLeak(h.captured()) } finally { h.cleanup() }
      }
    },
  )

  test.each(['direct', 'ladder', 'late success', 'late refusal'] as const)(
    '%s keeps the actual covered answer separate from later eligibility and resume accounting', async mode => {
      const h = makeRecoveryHarness({ harnessNow: true, personas: [{}] })
      const key = h.keys[0]!, persona = personaOf(h, key)
      const life = createDeliveryLifecycle({ clock: h.clock })
      const binding = mode === 'ladder' ? undefined : bindHandoff(h, key)
      const refusal = errResumeFromMismatch('source')
      let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
      let next: typeof binding
      h.script({ binaryVersion: COVERED_AD_VERSION,
        spawnFn: () => { next = bindHandoff(h, key, 'nested'); throw errInstanceIdCollision() },
        getFn: () => row,
        pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
        resumeFn: () => {
          if (mode.startsWith('late')) h.config.personas[0] = refusedPersona(persona)
          if (mode === 'late refusal') throw refusal
          return { instance_id: row.instance_id }
        },
      })
      _setDeliveryLifecycle(life)
      try {
        const result = mode === 'ladder' ? await h.launch(key) : await reconnectMcpWithCause(key, latchRowStateRead('waiting'))
        assertNoLeak({ result, captured: h.captured() })
        expect(h.stub.calls.resumeCalls.map(c => c.resume_from)).toEqual([binding?.fromAgent])
        expect(h.retiredKeys.handoffBinding(key)).toEqual(next)
        if (binding) expectHandoffLines(h, mode === 'late refusal'
          ? handoffFailedLine(key, binding, describeReportedAdFailure(refusal), 'adoption-refusal')
          : handoffAcceptedLine(key, binding))
        else expectHandoffLines(h)
        if (mode === 'ladder') expect(result).toEqual({ key, action: 'reconnected' })
        else expect(result).toMatchObject({ outcome: mode === 'direct' ? 'ok' : 'transient' })
        const before = structuredClone(h.stub.calls)
        requestResumeConnectionRead(key)
        await h.clock.flush()
        expect(h.stub.calls).toEqual(before)
        expect(h.stub.calls.getCalls).toHaveLength(mode === 'ladder' ? 4 : 3)
        expect([getFailureCount(key), h.notices, h.stub.calls.sendKeysCalls]).toEqual([0, [], []])
      } finally { await life.stop(); _setDeliveryLifecycle(undefined); h.cleanup() }
    },
  )
})

describe('b.1w4 reconnect regression', () => {
  test.each(['restart-required', 'stale conversation', 'exhausted resume'] as const)('A: retryDisabled from %s is never answered or counted as retrying and promises no timer', async reason => {
    const h = makeRecoveryHarness({ personas: [{}], harnessNow: true })
    const key = h.keys[0]!
    const row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    // The stale route belongs to the ladder's first row. AD replaces that
    // conversation before reconnect's required fresh read.
    let starting = false, startupReads = 0
    h.script({ binaryVersion: reason === 'restart-required' ? PRE_AGENT_DELIVERY_AD_VERSION : COVERED_AD_VERSION,
      spawnFn: () => { throw errInstanceIdCollision() },
      getFn: () => reason === 'stale conversation' && starting && startupReads++ === 0 ? { ...row, session_id: 'old-conversation' } : row,
      statusFn: () => cannedStatusResult({ state: 'waiting' }),
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const arrange = () => {
      if (reason === 'stale conversation') {
        life.observeRow(key, { state: 'waiting', session_id: 'old-conversation' })
        life.requestCoveredReconnect(key, 'old-route', 'old-conversation')
      }
      if (reason === 'exhausted resume') {
        const run = life.beginCoveredReconnect(key, row.session_id)!
        run.resumeAttempt = { instance: row.instance_id, rowStartedAt: row.started_at, unknown: true, reconcileBy: h.clock.now() - 1 }
      }
    }
    try {
      const binding = bindHandoff(h, key)
      arrange()
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient', retryDisabled: true })
      expect(h.retiredKeys.handoffBinding(key)).toEqual(binding)
      expectHandoffLines(h)
      arrange(); starting = true
      const result = await startupSessionManager(h.config, { concurrency: 1 })
      expect(result.perPersona).toHaveLength(1)
      expect(result.perPersona).toEqual([{ key, action: SPAWN_ACTION_RECONNECT_DISABLED }])
      expect(h.retiredKeys.handoffBinding(key)).toBeUndefined()
      expectHandoffLines(h, handoffNotAppliedLine(key, binding, { action: SPAWN_ACTION_RECONNECT_DISABLED }, h.clock.now()))
      expect({ notReconnected: result.notReconnected, succeeded: result.succeeded, failed: result.failed })
        .toEqual({ notReconnected: 1, succeeded: 0, failed: 0 })
      expect(life.deferred(key)).toBeUndefined()
      expect(h.controller.isArmed(key)).toBe(false)
      expect(h.stub.calls.pauseCalls).toEqual([]); expect(h.stub.calls.resumeCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.sendKeysCalls).toEqual([])
      assertNoLeak([result, h.errors, h.notices])
      expect({
        retrying: result.retrying,
        retryingPersonas: result.perPersona.filter(p => p.action === 'retrying'),
        timerPromises: h.errors.filter(line => line.includes('the per-persona deferred-reconnect timer owns its retry')),
      }).toEqual({ retrying: 0, retryingPersonas: [], timerPromises: [] })
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['wait result', 'working ladder', 'launchSession waiting', 'launchSession working'] as const)('A: %s preserves disabled reconnect metadata without claiming success or a retry owner', async entry => {
    const h = makeRecoveryHarness({ personas: [{}], harnessNow: true })
    const key = h.keys[0]!
    const waiting = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    let reads = 0
    h.script({ binaryVersion: PRE_AGENT_DELIVERY_AD_VERSION,
      spawnFn: () => { throw errInstanceIdCollision() },
      // Only the collision ladder sees working. Its sweep/status and fresh
      // upgrade/reconnect reads then observe AD's waiting transition.
      getFn: () => ++reads === 1 && (entry === 'working ladder' || entry === 'launchSession working') ? { ...waiting, state: 'working' } : waiting,
      statusFn: () => cannedStatusResult({ state: 'waiting' }),
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    try {
      if (entry === 'wait result') {
        expect(await waitForWaitingAndReconnectWithCause(key, h.config))
          .toEqual({ outcome: 'transient', retryDisabled: true, lastRead: latchRowStateRead('waiting') })
      } else if (entry === 'working ladder') {
        expect(await h.drive(h.launch(key))).toEqual({ key, action: SPAWN_ACTION_RECONNECT_DISABLED })
      } else {
        expect(await h.drive(launchSession(key, h.config))).toBe('skipped')
      }
      expect(getFailureCount(key)).toBe(0)
      expect(h.controller.isArmed(key)).toBe(false); expect(life.deferred(key)).toBeUndefined()
      expect(h.stub.calls.pauseCalls).toEqual([]); expect(h.stub.calls.resumeCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.sendKeysCalls).toEqual([])
      expect(h.errors.filter(line => line.includes('the per-persona deferred-reconnect timer owns its retry'))).toEqual([])
      assertNoLeak([h.errors, h.notices])
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['wait result', 'waiting ladder', 'working ladder', 'launchSession waiting', 'launchSession working'] as const)('profile-skipped propagates through %s without success, notices or timers', async entry => {
    const h = makeRecoveryHarness({ personas: [{}], harnessNow: true })
    const key = h.keys[0]!, life = createDeliveryLifecycle({ clock: h.clock })
    const row = personaRow(h, key, { state: entry.endsWith('working') || entry === 'working ladder' ? 'working' : 'waiting', agent: CODEX_PROFILE.agent })
    h.script({ spawnFn: () => { throw errInstanceIdCollision() }, getResult: row, statusResult: cannedStatusResult({ state: row.state }) })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    try {
      if (entry === 'wait result') expect((await h.drive(waitForWaitingAndReconnectWithCause(key, h.config))).outcome).toBe('profile-skipped')
      else if (entry.startsWith('launchSession')) expect(await h.drive(launchSession(key, h.config))).toBe('skipped')
      else expect(await h.drive(h.launch(key))).toEqual({ key, action: 'profile-skipped' })
      expect([h.stub.calls.pauseCalls, h.stub.calls.resumeCalls, h.stub.calls.killCalls, h.stub.calls.sendKeysCalls, h.stub.calls.readPaneCalls, h.notices]).toEqual([[], [], [], [], [], []])
      expect([getFailureCount(key), h.controller.isArmed(key), life.deferred(key)]).toEqual([0, false, undefined])
      expect(h.errors.some(line => line.includes('the per-persona deferred-reconnect timer owns its retry'))).toBe(false)
      assertNoLeak(h.captured())
    } finally { await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined); h.cleanup() }
  })

  test('B: exit_uncertain follows the known-cause row reread without a raw covered-reconnect error log', async () => {
    const h = makeRecoveryHarness({ personas: [{}], harnessNow: true })
    const key = h.keys[0]!
    let paused = false, afterPauseReads = 0
    const row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (paused) afterPauseReads++; return { ...row, state: paused ? 'working' : 'waiting' } },
      pauseFn: () => { paused = true; throw errSpawnNotPausableExitUncertain() },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    try {
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(life.deferred(key)).toEqual({ due: false })
      expect(life.owner(key)).toBe('free')
      expect(h.stub.calls.resumeCalls).toEqual([]); expect(h.stub.calls.sendKeysCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.spawnCalls).toEqual([])
      expect(getFailureCount(key)).toBe(0)
      assertNoLeak([h.errors, h.notices])
      expect({ afterPauseReads, rawFailures: h.errors.filter(line => line.includes('ErrSpawnNotPausable')) })
        .toEqual({ afterPauseReads: 1, rawFailures: [] })
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })
})

describe('reconnect adapter captured deferral ownership', () => {
  test.each([false, true].flatMap(captured => [false, true].map(recoveryResult => [captured, recoveryResult] as const)))('an invocation with prior covered work=%p preserves a newer run deadline across recovery=%p', async (captured, recoveryResult) => {
    const h = makeRecoveryHarness({ personas: [{ agent: 'codex' }], harnessNow: true })
    const key = h.keys[0]!, life = createDeliveryLifecycle({ clock: h.clock })
    const row = personaRow(h, key, { state: 'waiting', agent: 'claude', busy_send: 'covered' })
    const entered = Promise.withResolvers<void>(), recovered = Promise.withResolvers<boolean>()
    h.script({ getFn: () => row })
    _setDeliveryLifecycle(life)
    setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    if (captured) {
      life.requestCoveredReconnect(key, 'old-route', row.session_id)
      life.beginCoveredReconnect(key, row.session_id)
    }
    let recoveryCalls = 0
    life.setRecovery(async () => { if (++recoveryCalls === 1) { entered.resolve(); return recovered.promise }; return false })
    const work = _buildReconnectSessionAdapter(undefined, k => h.latch.isLatched(k), k => personaOf(h, k))(key)
    try {
      await entered.promise
      const oldRun = life.coveredReconnectRun(key)
      if (oldRun) life.finishCoveredReconnectRun(key, oldRun)
      life.requestCoveredReconnect(key, 'new-route', row.session_id)
      const request = life.coveredReconnect(key)!, run = life.beginCoveredReconnect(key, row.session_id)!
      run.retryDelayMs = 60_000
      life.defer(key)
      const dueAt = h.clock.now() + run.retryDelayMs
      // Finish the older await partway through the new run's selected delay.
      // Its transient result must not restart that delay from this time.
      await h.clock.advance(run.retryDelayMs / 3)
      recovered.resolve(recoveryResult)
      expect(await work).toBe('transient')
      expect(life.coveredReconnect(key)).toBe(request)
      expect(life.coveredReconnectRun(key)).toBe(run)
      await h.clock.advanceTo(dueAt - 1)
      expect(life.deferred(key)).toEqual({ due: false })
      await h.clock.advance(1)
      expect(life.deferred(key)).toEqual({ due: true })
      expect(life.coveredReconnect(key)).toBe(request)
      expect(life.coveredReconnectRun(key)).toBe(run)
      expect(h.stub.calls.getCalls).toEqual([{ instance_id: row.instance_id }])
      expect([h.stub.calls.statusCalls, h.stub.calls.sendKeysCalls, h.stub.calls.pauseCalls,
        h.stub.calls.resumeCalls, h.stub.calls.spawnCalls, h.stub.calls.killCalls]).toEqual([[], [], [], [], [], []])
      expect(h.notices).toEqual([])
    } finally {
      recovered.resolve(false)
      await work
      await life.stop()
      _setDeliveryLifecycle(undefined)
      setDeliveryPersonaLookup(() => undefined)
      try { assertNoLeak(h.captured()) } finally { h.cleanup() }
    }
  })

  test.each([false, true])('a replacement lifecycle keeps its deadline when old recovery resolves %p', async recoveryResult => {
    const h = makeRecoveryHarness({ personas: [{ agent: 'codex' }], harnessNow: true })
    const key = h.keys[0]!, oldLife = createDeliveryLifecycle({ clock: h.clock }), newer = createDeliveryLifecycle({ clock: h.clock })
    const row = personaRow(h, key, { state: 'waiting', agent: 'claude', busy_send: 'covered' })
    const entered = Promise.withResolvers<void>(), recovered = Promise.withResolvers<boolean>()
    h.script({ getFn: () => row, statusFn: () => cannedStatusResult({ state: 'waiting' }) })
    _setDeliveryLifecycle(oldLife)
    setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    oldLife.setRecovery(async () => { entered.resolve(); return recovered.promise })
    const work = _buildReconnectSessionAdapter(undefined, k => h.latch.isLatched(k), k => personaOf(h, k))(key)
    try {
      await entered.promise
      _setDeliveryLifecycle(newer)
      newer.setRecovery(async () => false)
      newer.requestCoveredReconnect(key, 'new-route', row.session_id)
      const request = newer.coveredReconnect(key)!, run = newer.beginCoveredReconnect(key, row.session_id)!
      run.retryDelayMs = 60_000
      newer.defer(key)
      const dueAt = h.clock.now() + run.retryDelayMs
      await h.clock.advance(run.retryDelayMs / 3)
      recovered.resolve(recoveryResult)
      expect(await work).toBe('transient')
      expect(newer.coveredReconnect(key)).toBe(request)
      expect(newer.coveredReconnectRun(key)).toBe(run)
      await h.clock.advanceTo(dueAt - 1)
      expect(newer.deferred(key)).toEqual({ due: false })
      await h.clock.advance(1)
      expect(newer.deferred(key)).toEqual({ due: true })
      expect(newer.coveredReconnect(key)).toBe(request)
      expect(newer.coveredReconnectRun(key)).toBe(run)
      expect(h.stub.calls.getCalls).toEqual([{ instance_id: row.instance_id }])
      expect([h.stub.calls.statusCalls, h.stub.calls.sendKeysCalls, h.stub.calls.pauseCalls,
        h.stub.calls.resumeCalls, h.stub.calls.spawnCalls, h.stub.calls.killCalls]).toEqual([[], [], [], [], [], []])
      expect(h.notices).toEqual([])
    } finally {
      recovered.resolve(false)
      await work
      await oldLife.stop(); await newer.stop()
      _setDeliveryLifecycle(undefined)
      setDeliveryPersonaLookup(() => undefined)
      try { assertNoLeak(h.captured()) } finally { h.cleanup() }
    }
  })

  test.each([false, true])('unchanged ordinary recovery still defers when recovery resolves %p', async recoveryResult => {
    const h = makeRecoveryHarness({ personas: [{ agent: 'codex' }], harnessNow: true })
    const key = h.keys[0]!, life = createDeliveryLifecycle({ clock: h.clock })
    const row = personaRow(h, key, { state: 'waiting', agent: 'claude', busy_send: 'covered' })
    h.script({ getFn: () => row, statusFn: () => cannedStatusResult({ state: 'waiting' }) })
    _setDeliveryLifecycle(life)
    setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    let recoveryCalls = 0
    life.setRecovery(async () => ++recoveryCalls === 1 ? recoveryResult : false)
    try {
      expect(await _buildReconnectSessionAdapter(undefined, k => h.latch.isLatched(k), k => personaOf(h, k))(key)).toBe('transient')
      expect(life.coveredReconnect(key)).toBeUndefined()
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.deferred(key)).toEqual({ due: false })
      await h.clock.advance(NOT_NOW_RETRY_MS[0] - 1)
      expect(life.deferred(key)).toEqual({ due: false })
      await h.clock.advance(1)
      expect(life.deferred(key)).toEqual({ due: true })
      expect(recoveryCalls).toBe(recoveryResult ? 2 : 1)
      expect(h.stub.calls.getCalls).toEqual([{ instance_id: row.instance_id }])
      expect(h.stub.calls.statusCalls).toEqual(recoveryResult ? [{ instance_id: row.instance_id }] : [])
      expect([h.stub.calls.sendKeysCalls, h.stub.calls.pauseCalls, h.stub.calls.resumeCalls,
        h.stub.calls.spawnCalls, h.stub.calls.killCalls, h.notices]).toEqual([[], [], [], [], [], []])
    } finally {
      await life.stop()
      _setDeliveryLifecycle(undefined)
      setDeliveryPersonaLookup(() => undefined)
      try { assertNoLeak(h.captured()) } finally { h.cleanup() }
    }
  })
})

describe('reconnect await-boundary ownership', () => {
  test.each((['adapter-status', 'prompt-pane', 'prompt-pane-gone', 'direct-row', 'wait-status'] as const)
    .flatMap(boundary => (['newer work', 'replacement lifecycle', 'unchanged work'] as const)
      .map(change => [boundary, change] as const)))('%s: %s retains exact custody and its deadline', async (boundary, change) => {
    const h = makeRecoveryHarness({ personas: [{ agent: 'codex' }], harnessNow: true })
    const key = h.keys[0]!, oldLife = createDeliveryLifecycle({ clock: h.clock })
    const current = change === 'replacement lifecycle' ? createDeliveryLifecycle({ clock: h.clock }) : oldLife
    const unchanged = change === 'unchanged work'
    const prompt = boundary === 'adapter-status' || boundary.startsWith('prompt-pane')
    const row = personaRow(h, key, { state: prompt ? 'ask_user' : 'waiting', agent: 'claude', busy_send: 'covered' })
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    let held = false, recoveryCalls = 0
    const barrier = async () => {
      if (held) return
      held = true
      entered.resolve()
      await release.promise
    }
    h.script({
      getResult: row,
      statusResult: cannedStatusResult({ state: row.state }),
      readPaneFn: async () => {
        if (boundary.startsWith('prompt-pane')) await barrier()
        // Only AD's outcome matters; CSCB never interprets this pane text.
        if (boundary === 'prompt-pane-gone') throw errTmuxCaptureFailed()
        return cannedReadPaneResult('opaque fixture')
      },
    })
    if (boundary === 'direct-row') {
      const get = h.stub.client.get.bind(h.stub.client)
      h.stub.client.get = async params => { const answer = await get(params); await barrier(); return answer }
    } else if (boundary === 'adapter-status' || boundary === 'wait-status') {
      const status = h.stub.client.status.bind(h.stub.client)
      h.stub.client.status = async params => { const answer = await status(params); await barrier(); return answer }
    }
    _setDeliveryLifecycle(oldLife)
    setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    oldLife.requestCoveredReconnect(key, 'original-route', row.session_id)
    const originalRequest = oldLife.coveredReconnect(key)!, originalRun = oldLife.beginCoveredReconnect(key, row.session_id)!
    originalRun.retryDelayMs = 60_000
    oldLife.defer(key)
    // Unchanged direct/wait work must reach recovery and defer normally. A
    // stale continuation must stop before that next recovery call.
    oldLife.setRecovery(async () => ++recoveryCalls <= (boundary === 'wait-status' ? 0 : 1))
    const work = boundary === 'direct-row' ? reconnectMcpWithCause(key, latchRowStateRead('waiting')) :
      boundary === 'wait-status' ? waitForWaitingAndReconnectWithCause(key, h.config) :
      _buildReconnectSessionAdapter(undefined, k => h.latch.isLatched(k), k => personaOf(h, k))(key)
    try {
      await entered.promise
      if (!unchanged) {
        if (current !== oldLife) _setDeliveryLifecycle(current)
        else oldLife.finishCoveredReconnectRun(key, originalRun)
        current.requestCoveredReconnect(key, 'new-route', row.session_id)
      }
      const request = current.coveredReconnect(key)!, run = current.beginCoveredReconnect(key, row.session_id)!
      run.retryDelayMs = 60_000
      current.defer(key)
      const originalDeadline = h.clock.now() + run.retryDelayMs
      expect(run.request).toBe(request)
      if (unchanged) { expect(request).toBe(originalRequest); expect(run).toBe(originalRun) }
      else { expect(request).not.toBe(originalRequest); expect(run).not.toBe(originalRun) }
      await h.clock.advance(run.retryDelayMs / 3)
      release.resolve()
      const answer = await work
      if (unchanged && boundary === 'prompt-pane-gone') {
        expect(answer).toEqual({ outcome: 'escalate-dead', deadEvidence: carriedDeadEvidenceOf('prompt-row-tmux-gone') })
      } else if (boundary === 'direct-row' || boundary === 'wait-status') {
        expect(answer).toEqual({ outcome: 'transient', ...(!unchanged ? { retryDisabled: true } : {}),
          ...(boundary === 'wait-status' ? { lastRead: latchRowStateRead('waiting') } : {}) })
      } else expect(answer).toBe('transient')
      expect(current.coveredReconnect(key)).toBe(request)
      expect(current.coveredReconnectRun(key)).toBe(run)
      expect(run.resumeAttempt).toBeUndefined()
      // Stale work preserves the original deadline. An unchanged continuation
      // still owns its normal deferral, selected when the held call finishes.
      const dueAt = originalDeadline + (unchanged && boundary !== 'prompt-pane-gone' ? run.retryDelayMs / 3 : 0)
      await h.clock.advanceTo(dueAt - 1)
      expect(current.deferred(key)).toEqual({ due: false })
      await h.clock.advance(1)
      expect(current.deferred(key)).toEqual({ due: true })
      expect(current.coveredReconnect(key)).toBe(request)
      expect(current.coveredReconnectRun(key)).toBe(run)
      expect(h.stub.calls.getCalls).toEqual([{ instance_id: row.instance_id }])
      expect(h.stub.calls.statusCalls).toEqual(boundary === 'direct-row' ? [] : [{ instance_id: row.instance_id }])
      const paneRead = boundary.startsWith('prompt-pane') || (unchanged && boundary === 'adapter-status')
      expect(h.stub.calls.readPaneCalls).toEqual(paneRead ? [{ instance_id: row.instance_id, n_lines: PROBE_PANE_READ_LINES }] : [])
      expect(h.stub.calls.findMissingCalls).toHaveLength(boundary === 'wait-status' || (unchanged && boundary === 'prompt-pane-gone') ? 1 : 0)
      expect(recoveryCalls).toBe(boundary === 'wait-status' ? Number(unchanged) : boundary === 'direct-row' && unchanged ? 2 : 1)
      expect([h.stub.calls.sendKeysCalls, h.stub.calls.pauseCalls, h.stub.calls.resumeCalls,
        h.stub.calls.spawnCalls, h.stub.calls.killCalls]).toEqual([[], [], [], [], []])
      expect(h.notices).toHaveLength(unchanged && prompt && boundary !== 'prompt-pane-gone' ? 1 : 0)
    } finally {
      release.resolve()
      await work
      await oldLife.stop()
      if (current !== oldLife) await current.stop()
      _setDeliveryLifecycle(undefined)
      setDeliveryPersonaLookup(() => undefined)
      forgetNotConnectedEpisode(key)
      try { assertNoLeak(h.captured()) } finally { h.cleanup() }
    }
  })
})

describe('covered no-transcript reuse during another launch', () => {
  async function flushLaunches(): Promise<void> {
    for (let turn = 0; turn < 30; turn++) await Promise.resolve()
  }

  /** Bound held-call observations and cleanup without introducing real-delay polling. */
  async function launchStep<T>(promise: Promise<T>, stage: string): Promise<T> {
    let result: { value: T } | { error: unknown } | undefined
    promise.then(value => { result = { value } }, error => { result = { error } })
    for (let batch = 0; batch < 1_000 && result === undefined; batch++) await flushLaunches()
    if (result === undefined) throw new Error(`covered launch did not settle: ${stage}`)
    if ('error' in result) throw result.error
    return result.value
  }

  function launchCase() {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true, resumeEnabled: false })
    const key = h.keys[0]!, persona = personaOf(h, key)
    const row = personaRow(h, key, { state: 'ended', busy_send: 'covered', session_id: 'covered-launch', transcript_status: 'never_written' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'route', row.session_id)
    _setDeliveryLifecycle(life)
    setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const spawn = () => spawnForPersona(persona, h.config, false)
    const sequence = (stop = createLiveRowSequenceStop()) =>
      launchForLiveRowSequence(persona, h.config, { kind: 'reuse', lastRead: latchRowStateRead('ended'), stop })
    const cleanup = async () => {
      await life.stop()
      _setDeliveryLifecycle(undefined)
      clearNotConnectedEpisodes()
      try { assertNoLeak(h.captured()) } finally { h.cleanup() }
    }
    return { h, key, row, life, spawn, sequence, cleanup }
  }

  function overlap(nested = false) {
    const s = launchCase()
    const { h, key, row } = s
    const plain = heldStep(), reuse = heldStep(), plainEntered = heldStep(), reuseEntered = heldStep()
    let collisionRead = nested
    h.script({
      binaryVersion: COVERED_AD_VERSION,
      getFn: () => {
        // The collision ladder awaits reconnect on a waiting row. Its fresh read sees the end.
        if (!collisionRead) return row
        collisionRead = false
        return { ...row, state: 'waiting' }
      },
      resumeFn: () => { throw errJsonlNeverWritten() },
      spawnFn: async params => {
        if (params.reuse_finished) {
          reuseEntered.release()
          await reuse.promise
        } else {
          if (nested) throw errInstanceIdCollision()
          plainEntered.release()
          await plain.promise
        }
        return cannedSpawnResult(row.instance_id)
      },
    })
    const first = s.spawn()
    const reconnect = nested ? undefined : plainEntered.promise.then(() => reconnectMcpWithCause(key, latchRowStateRead('ended')))
    const cleanup = async () => {
      plain.release()
      reuse.release()
      try { await launchStep(Promise.allSettled([first, reconnect]), 'overlap cleanup') }
      finally { await launchStep(s.cleanup(), 'composition cleanup') }
    }
    return { ...s, first, reconnect, plain, reuse, reuseEntered, cleanup }
  }

  async function finishPlainFirst(s: ReturnType<typeof overlap>) {
    await s.reuseEntered.promise
    s.plain.release()
    expect(await s.first).toEqual({ key: s.key, action: 'spawned' })
    expect(isLaunchInFlight(s.key)).toBe(true)
    s.reuse.release()
    expect(await s.reconnect).toEqual({ outcome: 'ok' })
  }

  test('a predecessor that settled during reuse cannot absorb the next spawn or carry its cancellation forward', async () => {
    const s = overlap()
    try {
      expect(cancelWorkingRowWait(s.key)).toBe(true)
      await finishPlainFirst(s)
      const inFlight = isLaunchInFlight(s.key)
      const later = s.spawn()
      const cancelled = cancelWorkingRowWait(s.key)
      expect(await later).toEqual({ key: s.key, action: 'spawned' })
      expect({ inFlight, cancelled, spawns: s.h.stub.calls.spawnCalls.map(p => p.reuse_finished === true) })
        .toEqual({ inFlight: false, cancelled: true, spawns: [false, true, false] })
      expect(isLaunchInFlight(s.key)).toBe(false)
    } finally { await s.cleanup() }
  })

  test('reuse finishing first restores the pending launch and teardown can stop a sequence waiting on it', async () => {
    const s = overlap()
    const stop = createLiveRowSequenceStop()
    let entry: ReturnType<typeof s.sequence> | undefined
    try {
      await launchStep(s.reuseEntered.promise, 'reuse entered')
      entry = s.sequence(stop)
      await flushLaunches()
      s.reuse.release()
      expect(await launchStep(s.reconnect!, 'reconnect completed')).toEqual({ outcome: 'ok' })
      expect(isLaunchInFlight(s.key)).toBe(true)
      stop.stop('teardown')
      expect(await launchStep(entry, 'sequence stopped')).toEqual({ key: s.key, action: 'not-launched', reason: 'stopped' })
      expect(s.h.stub.calls.spawnCalls).toHaveLength(2)
      expect(isLaunchInFlight(s.key)).toBe(true)
      s.plain.release()
      expect(await launchStep(s.first, 'plain completed')).toEqual({ key: s.key, action: 'spawned' })
      expect(isLaunchInFlight(s.key)).toBe(false)
    } finally {
      stop.stop('teardown'); s.plain.release(); s.reuse.release()
      try { await launchStep(Promise.allSettled([entry]), 'sequence cleanup') }
      finally { await s.cleanup() }
    }
  })

  test('a reconnect nested in the collision ladder drains its outer launch before the barrier resolves', async () => {
    const s = overlap(true)
    let drained: Promise<boolean> | undefined
    try {
      await launchStep(s.reuseEntered.promise, 'nested reuse entered')
      drained = whenLaunchSettled(s.key).then(() => isLaunchInFlight(s.key))
      s.reuse.release()
      expect(await launchStep(drained, 'nested drain')).toBe(false)
      expect(await launchStep(s.first, 'outer launch')).toEqual({ key: s.key, action: 'reconnected' })
      expect(s.h.stub.calls.resumeCalls).toHaveLength(1)
      expect(s.h.reuseSpawns()).toHaveLength(1)
      expect(isLaunchInFlight(s.key)).toBe(false)
    } finally {
      s.plain.release(); s.reuse.release()
      try { await launchStep(Promise.allSettled([drained]), 'nested barrier cleanup') }
      finally { await s.cleanup() }
    }
  })

  test.each(['fulfilled', 'rejected'] as const)('b.ckq: a %s launch left registered cannot spin the drain', async outcome => {
    const s = launchCase()
    const promise = outcome === 'fulfilled'
      ? Promise.resolve({ key: s.key, action: 'spawned' as const })
      : Promise.reject(new Error('inert retained launch rejection'))
    const release = _registerLaunchForTests(s.key, promise)
    try {
      await launchStep(Promise.allSettled([promise]), 'retained promise already settled')
      await launchStep(whenLaunchSettled(s.key), 'retained registration barrier')
      expect(isLaunchInFlight(s.key)).toBe(true) // Only its owner may remove it.
      expect(s.h.stub.calls.spawnCalls).toEqual([])
      expect(s.h.stub.calls.killCalls).toEqual([])
    } finally {
      release()
      await launchStep(s.cleanup(), 'retained-registration cleanup')
    }
  })

  // Park adapters after the upgrade check. A new adapter started once the
  // predecessor is registered would defer before reaching status.
  function parkedAdapters(firstReuse: 'collision' | 'success') {
    const s = launchCase()
    const { h, key, row } = s
    const gate = () => ({ entered: heldStep(), done: heldStep() })
    const plain = gate(), first = gate(), second = gate()
    const statuses: ReturnType<typeof gate>[] = []
    let nextStatus = 0
    const pending: Promise<unknown>[] = []
    let state = row.state
    const reuses = [first, second]
    h.script({
      binaryVersion: COVERED_AD_VERSION,
      getFn: () => ({ ...row, state }),
      statusFn: () => cannedStatusResult({ state }),
      resumeFn: () => { throw errJsonlNeverWritten() },
      spawnFn: async params => {
        const call = params.reuse_finished ? reuses.shift()! : plain
        call.entered.release()
        await call.done.promise
        if (call === first && firstReuse === 'collision') throw errInstanceIdCollision()
        return cannedSpawnResult(row.instance_id)
      },
    })
    const status = h.stub.client.status.bind(h.stub.client)
    h.stub.client.status = async params => {
      const call = statuses[nextStatus++]!
      call.entered.release()
      await call.done.promise
      return status(params)
    }
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    async function park() {
      const call = gate()
      statuses.push(call)
      const result = adapter(key)
      pending.push(result)
      await launchStep(call.entered.promise, 'adapter status entered')
      return { result, resume(next: 'ended' | 'missing') { state = next; call.done.release() } }
    }
    const cleanup = async () => {
      for (const call of [plain, first, second, ...statuses]) call.done.release()
      try { await launchStep(Promise.allSettled(pending), 'parked adapters cleanup') }
      finally { await launchStep(s.cleanup(), 'parked composition cleanup') }
    }
    return { ...s, park, first, second, plain, pending, cleanup }
  }

  // Straddle the sequence's result mapping and its caller's finally. Each
  // row must work regardless of which promise's reactions run first.
  test.each([
    ['collision', 4], ['collision', 5], ['collision', 6],
    ['success', 2], ['success', 3], ['success', 4],
  ] as const)('sequence %s and covered reuse settling %i microtasks apart allow a fresh spawn', async (outcome, offset) => {
    const s = parkedAdapters(outcome)
    try {
      const reconnect = await s.park()
      const sequence = s.sequence()
      s.pending.push(sequence)
      await s.first.entered.promise
      const joined = s.spawn()
      reconnect.resume('ended')
      await s.second.entered.promise
      s.first.done.release()
      for (let i = 0; i < offset; i++) await Promise.resolve()
      s.second.done.release()
      const { key } = s
      expect(await sequence).toEqual(outcome === 'collision'
        ? { key, action: 'not-launched', reason: 'reuse-collision' } : { key, action: 'spawned' })
      expect(await joined).toEqual({ key, action: outcome === 'collision' ? 'retrying' : 'spawned' })
      expect(await reconnect.result).toBe('success')
      const inFlight = isLaunchInFlight(key)
      s.plain.done.release()
      const later = await s.spawn()
      expect({ inFlight, later, calls: s.h.stub.calls.spawnCalls.map(p => !!p.reuse_finished) })
        .toEqual({ inFlight: false, later: { key, action: 'spawned' }, calls: [true, true, false] })
    } finally { await s.cleanup() }
  })

  test('two overlapping reuses across covered-run retirement leave the plain launch joinable until it settles', async () => {
    const s = parkedAdapters('collision')
    try {
      const r1 = await launchStep(s.park(), 'first adapter parked'), r2 = await launchStep(s.park(), 'second adapter parked')
      const launch = s.spawn()
      s.pending.push(launch)
      await launchStep(s.plain.entered.promise, 'plain launch entered')
      r1.resume('ended')
      await launchStep(s.first.entered.promise, 'first reuse entered')
      // A+ keeps the current covered run's exact lease across dead-row reads.
      // Explicitly retire that run; the next observation may then invalidate
      // its lease while its already-registered reuse launch remains pending.
      const retired = s.life.coveredReconnectRun(s.key)!
      expect(retired).toBeDefined()
      expect(s.life.owner(s.key)).toBe('reconnect')
      s.life.finishCoveredReconnectRun(s.key, retired)
      expect(s.life.coveredReconnectRun(s.key)).toBeUndefined()
      r2.resume('missing')
      await launchStep(s.second.entered.promise, 'second reuse entered after retirement')
      expect(s.life.coveredReconnectRun(s.key)).toBeDefined()
      expect(s.life.coveredReconnectRun(s.key)).not.toBe(retired)
      // Cancelling earlier would also invalidate the parked status reads.
      expect(cancelWorkingRowWait(s.key)).toBe(true)
      s.first.done.release()
      expect(await launchStep(r1.result, 'retired reconnect completed')).toBe('transient')
      s.second.done.release()
      expect(await launchStep(r2.result, 'second reconnect completed')).toBe('success')
      const inFlight = isLaunchInFlight(s.key)
      let answered = false
      const joined = s.spawn().then(result => { answered = true; return result })
      s.pending.push(joined)
      const cancelledAgain = cancelWorkingRowWait(s.key)
      await launchStep(s.h.clock.flush(), 'joined launch remains pending')
      const beforeRelease = { inFlight, answered, cancelledAgain }
      s.plain.done.release()
      expect(await launchStep(launch, 'plain launch completed')).toEqual({ key: s.key, action: 'spawned' })
      const result = await launchStep(joined, 'joined plain launch completed')
      expect({ ...beforeRelease, result, calls: s.h.stub.calls.spawnCalls.map(p => !!p.reuse_finished) })
        .toEqual({ inFlight: true, answered: false, cancelledAgain: false, result: { key: s.key, action: 'spawned' }, calls: [false, true, true] })
      expect(isLaunchInFlight(s.key)).toBe(false)
      const fresh = s.spawn()
      s.pending.push(fresh)
      expect(cancelWorkingRowWait(s.key)).toBe(true)
      expect(await launchStep(fresh, 'fresh launch after overlap')).toEqual({ key: s.key, action: 'spawned' })
    } finally { await launchStep(s.cleanup(), 'two-reuse cleanup') }
  })

  // A spin on settled promises starves even Bun's test timeout. Bound the child
  // from the parent and require proof that the selected test ran to completion.
  const watchdogMs = 3_000
  const starvationCase = 'the live-row sequence completes a second reuse after overlapping launches settle'
  test(starvationCase, async () => {
    if (process.env['CSCB_LAUNCH_WATCHDOG_PID'] !== undefined) {
      expect(process.env['CSCB_LAUNCH_WATCHDOG_PID']).toBe(String(process.ppid))
      const s = overlap()
      try {
        await finishPlainFirst(s)
        const result = await s.sequence()
        expect(result).toEqual({ key: s.key, action: 'spawned' })
        expect(s.h.reuseSpawns()).toHaveLength(2)
        process.stdout.write('sequence completed second reuse\n')
      } finally { await s.cleanup() }
      return
    }
    const home = mkdtempSync(join(tmpdir(), 'covered-launch-'))
    try {
      const child = spawnSync(process.execPath, ['test', import.meta.path, '-t', starvationCase], {
        cwd: join(import.meta.dir, '..'), timeout: watchdogMs, killSignal: 'SIGKILL', encoding: 'utf8',
        env: hostSafeChildEnv(home, { tools: [], extras: {
          SLACK_STATE_DIR: join(home, 'state'), TMPDIR: home, CSCB_LAUNCH_WATCHDOG_PID: String(process.pid),
        } }),
      })
      expect(child.signal).toBeNull()
      expect(child.error).toBeUndefined()
      expect(child.status, child.stderr).toBe(0)
      expect(child.stdout).toContain('sequence completed second reuse')
    } finally { rmSync(home, { recursive: true, force: true }) }
  }, watchdogMs + 2_000)
})

describe('b.6hj CR1 interrupted conditional reconnect', () => {
  test('b.r1h retains a completed pause while ineligible and resumes without pausing again', async () => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'completed-pause' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'original', row.session_id)
    let eligible = true
    const pauseRowStates: string[] = []
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => row,
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        pauseRowStates.push(row.state)
        row = { ...row, state: 'ended' }
        if (pauseRowStates.length === 1) eligible = false
        // A repeated pause replays success, including on the finished row.
        return {}
      },
      resumeFn: params => ({ instance_id: params.instance_id }),
    })
    const order = recordCallOrder(h)
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    setPersonaEligibilityQuery(() => eligible)
    const recovered: Awaited<ReturnType<typeof reconnectMcpWithCause>>[] = []
    life.setReconnect(async k => { recovered.push(await reconnectMcpWithCause(k, latchRowStateRead('ended'))) })
    try {
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      expect(order).toEqual(['get', 'get', 'pause'])
      expect(row.state).toBe('ended')
      expect(life.coveredReconnectRun(key)).toBeDefined()
      expect(life.deferred(key)).toEqual({ due: false })
      expect(h.stub.calls.resumeCalls).toEqual([])
      order.length = 0
      eligible = true
      // One finite fake-clock step drives the retained lifecycle retry; no
      // unresolved gate or polling loop can keep this test waiting forever.
      await h.clock.advance(NOT_NOW_RETRY_MS[0])
      expect(recovered).toEqual([{ outcome: 'ok' }])
      expect(pauseRowStates).toEqual(['waiting'])
      expect(order).toEqual(['get', 'get', 'get', 'resume'])
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: personaOf(h, key).agent_delivery, send_mode: 'steer_turn' }])
      expect(row.session_id).toBe('completed-pause')
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.deferred(key)).toBeUndefined()
      expect(h.stub.calls.spawnCalls).toEqual([]); expect(h.stub.calls.killCalls).toEqual([])
      expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak(h.captured())
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      setPersonaEligibilityQuery(undefined); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['ended', 'pending'] as const)('no-transcript reuse preserves launch failure policy with the row %s', async failedState => {
    // After reconnect hands off, ordinary restart policy replaces finished
    // rows here. This also proves the covered continuation never resumes again.
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true, resumeEnabled: false })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'cr5-counted', transcript_status: 'never_written' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    const reuseTimes: number[] = []
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => row,
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => { expect(params.only_if_waiting).toBe(true); row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { throw errJsonlNeverWritten() },
      spawnFn: params => {
        // The ordinary collision ladder first attempts its plain spawn.
        if (!params.reuse_finished) throw errInstanceIdCollision()
        expect(params.instance_id).toBe(row.instance_id); expect(params.agent).toBe(row.agent)
        reuseTimes.push(h.clock.now())
        if (reuseTimes.length === 1) row = { ...row, state: failedState, launch_started_at: new Date(h.clock.now()).toISOString() }
        throw errTmuxSessionCreate()
      },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    life.setReconnect(async k => { await adapter(k) })
    try {
      await reconnectMcpWithCause(key, latchRowStateRead('waiting'))
      expect(getFailureCount(key)).toBe(1)
      expectPendingOnlyWatch(h, key)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.coveredReconnect(key)).toBeUndefined()
      expect(life.deferred(key)).toBeUndefined()
      // No reconnect-cadence launch competes with the pending-only owner.
      await h.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
      expect(reuseTimes).toHaveLength(1)
      if (failedState === 'pending') {
        for (let refused = 0; refused < 3; refused++) {
          const view = h.controller.view(key)!
          expect(view.dueAt! - h.clock.now()).toBe(refused === 0 ? retryWaitMs(0) - NOT_NOW_RETRY_MS[0] * 2 : retryWaitMs(refused))
          await retryNow(h, key)
          expect(reuseTimes).toHaveLength(1); expect(getFailureCount(key)).toBe(1)
          expectPendingOnlyWatch(h, key)
        }
        row = { ...row, state: 'ended' }
      }
      for (let count = 1; count < RESTART_FAILURE_CAP; count++) {
        const before = reuseTimes.length
        const dueAt = h.controller.view(key)!.dueAt!
        await h.clock.advance(dueAt - h.clock.now() - 1)
        expect(reuseTimes).toHaveLength(before)
        await h.clock.advance(1); await h.settle()
        expect(reuseTimes).toHaveLength(count + 1)
        expect(getFailureCount(key)).toBe(count + 1)
        // Counting also feeds the existing restart backoff arithmetic.
        expect(nextBackoffDelay(key, 1)).toBe(2 ** (count + 1))
      }
      expect(h.capReached).toEqual([key])
      expect(h.notices.filter(n => n.text === restartCapReachedNoticeText())).toHaveLength(1)
      expect(h.controller.isArmed(key)).toBe(false)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length]).toEqual([1, 1])
      expect(reuseTimes).toHaveLength(RESTART_FAILURE_CAP)
      const calls = structuredClone(h.stub.calls), notices = structuredClone(h.notices)
      await h.clock.advance(retryWaitMs(20) * 2)
      expect(h.stub.calls).toEqual(calls); expect(h.notices).toEqual(notices)
      expect(h.capReached).toEqual([key]); expect(life.deferred(key)).toBeUndefined()
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.errors, h.notices])
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test('no-transcript reuse hold retires only its matching covered owner', async () => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'cr5-held', transcript_status: 'never_written' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'original', row.session_id)
    let newer: ReturnType<typeof life.coveredReconnect>
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => row,
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { throw errJsonlNeverWritten() },
      spawnFn: () => {
        life.requestCoveredReconnect(key, 'newer', row.session_id)
        newer = life.coveredReconnect(key)
        throw errInvalidFlags()
      },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    life.setReconnect(async k => { await adapter(k) })
    try {
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toMatchObject({ outcome: 'transient', retryDisabled: true })
      expect(h.invalidFlagsHold.isHeld(key)).toBe(true)
      expect(getFailureCount(key)).toBe(0); expect(h.controller.isArmed(key)).toBe(false)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.coveredReconnect(key)).toBe(newer)
      expect(life.deferred(key)).toBeUndefined()
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(retryWaitMs(20) * 2)
      expect(h.stub.calls).toEqual(calls)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 1])
      assertNoLeak([h.errors, h.notices])
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['timeout', 'unclassified', 'collision', 'directory', 'latched', 'stopping'] as const)('no-transcript reuse keeps the %s outcome under launch policy', async outcome => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'cr5-outcome', transcript_status: 'never_written' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    const recheck = outcome === 'stopping' ? h.recheckAnswers('0.1.0') : undefined
    const retryOwned = ['timeout', 'unclassified', 'collision'].includes(outcome)
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => row,
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => { expect(params.only_if_waiting).toBe(true); row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { throw errJsonlNeverWritten() },
      spawnFn: () => {
        if (outcome === 'timeout') throw errCallTimeout('spawn')
        if (outcome === 'unclassified') throw new Error('unclassified reuse control')
        if (outcome === 'collision') throw errInstanceIdCollision()
        if (outcome === 'directory') throw errCwdNotFound()
        if (outcome === 'latched') throw errTmuxSessionConflict('spawn', 'not-this-launch')
        throw errInvalidFlags('spawn')
      },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    life.setReconnect(async k => { await adapter(k) })
    try {
      const answer = await reconnectMcpWithCause(key, latchRowStateRead('waiting'))
      expect(answer).toMatchObject({ outcome: 'transient', retryDisabled: true })
      if (outcome === 'latched') expect(answer).toMatchObject({ latched: true })
      if (outcome === 'stopping') { expect(answer).toMatchObject({ stopping: true }); expect(recheck!.stops).toHaveLength(1) }
      expect(getFailureCount(key)).toBe(outcome === 'directory' ? 1 : 0)
      expect(h.controller.isArmed(key)).toBe(retryOwned)
      if (retryOwned) expect(h.controller.view(key)).toMatchObject({ mode: 'full', dueAt: retryWaitMs(0) })
      expect(life.coveredReconnectRun(key)).toBeUndefined(); expect(life.deferred(key)).toBeUndefined()
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(retryOwned ? NOT_NOW_RETRY_MS[0] * 2 : retryWaitMs(20) * 2)
      expect(h.stub.calls).toEqual(calls)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 1])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.errors, h.notices])
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each([
    ['startup', errJsonlNeverWritten, 'fallback'], ['startup', errJsonlNeverWritten, 'normal'], ['route', errJsonlNeverWritten, 'normal'],
    ['startup', errJsonlMissing, 'normal'], ['startup', errNoSessionId, 'normal'],
    ['startup', errJsonlMissing, 'teardown'], ['startup', errJsonlMissing, 'conversation-change'],
    ['startup', errJsonlMissing, 'retry-diagnosis'], ['startup', errJsonlMissing, 'cap-during-diagnosis'],
  ] as const)('%s hands the definite no-transcript refusal %s to same-id reuse (%s)', async (trigger, refusal, guard) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    const binding = guard === 'fallback' ? bindHandoff(h, key) : undefined
    const mismatch = binding && errResumeFromMismatch(binding.fromAgent)
    const oldSession = 'cr-jsonl-old'
    let row = personaRow(h, key, { busy_send: 'covered', session_id: oldSession, transcript_status: 'never_written' })
    let resumed = false, spawned = false, registered = false, diagnosisRefused = false, capRecorded = false
    const order: string[] = []
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let session = registerSession(persona.working_directory, key, makeTransport('cr-jsonl-old'), makeSessionServer([]))
    const held = () => cannedBusyResult({ instance_id: row.instance_id, session_id: oldSession, class: 'held', final: false,
      reason: trigger === 'route' ? 'route_unavailable' : 'launch_ended', wait: { reason: trigger === 'route' ? 'route_unavailable' : 'launch_ended', since: '' } })
    const ad = makeCoveredAdSim({ row: () => row, now: h.clock.now })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => {
        if (resumed && !spawned) {
          order.push('diagnosis-get')
          if (guard === 'teardown') engine!.lifecycle.forget(key)
          if (guard === 'conversation-change') row = { ...row, state: 'waiting', session_id: 'independent-conversation' }
          if (guard === 'retry-diagnosis' && !diagnosisRefused) { diagnosisRefused = true; throw errCallTimeout('get') }
          if (guard === 'cap-during-diagnosis' && !capRecorded) {
            capRecorded = true
            for (let count = 0; count < RESTART_FAILURE_CAP; count++) recordLaunchResultOutsideRestartWork(key, false)
          }
        }
        return row
      },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true); order.push('pause')
        row = { ...row, state: 'ended' }; session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: params => {
        if (params.resume_from) throw mismatch
        order.push('resume'); resumed = true
        if (refusal === errNoSessionId) row = { ...row, session_id: '' }
        throw refusal()
      },
      spawnFn: params => {
        expect(params.instance_id).toBe(row.instance_id); expect(params.agent).toBe(row.agent); expect(params.reuse_finished).toBe(true)
        if (guard === 'retry-diagnosis') {
          expect(order.slice(0, 2)).toEqual(['pause', 'resume'])
          expect(diagnosisRefused).toBe(true)
          expect(order.filter(step => step === 'resume')).toHaveLength(1)
        } else expect(order).toEqual(refusal === errJsonlMissing ? ['pause', 'resume', 'diagnosis-get'] : ['pause', 'resume'])
        order.push('reuse'); spawned = true
        ad.endConversation('conversation_replaced')
        row = { ...row, state: 'pending', session_id: '' }
        return cannedSpawnResult(row.instance_id)
      },
      sendKeysFn: async params => {
        const answer = await ad.sendKeysFn(params)
        if (answer instanceof Error) return answer
        const pair = { caller_uuid: params.caller_uuid!, delivery_request_id: params.delivery_request_id! }
        if (!spawned) return ad.setResult(pair, held())
        expect(registered).toBe(true)
        expect(ad.admissions.slice(0, 2).map(message => message.pair.delivery_request_id)).not.toContain(params.delivery_request_id!)
        ad.boundary()
        return ad.result(pair)!
      },
      getDeliveryFn: params => {
        expect(ad.message(params)).toBeDefined()
        // AD closes Held requests when reuse publishes a fresh conversation.
        // Only this explicit safe-new-id result allows the head to be offered anew.
        return ad.getDeliveryFn(params)
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
      await engine.accept('head', key); await engine.accept('tail', key); await engine.tick(key)
      expect(ad.admissions.map(message => message.body)).toEqual(['head', 'tail'])
      const originals = ad.admissions.map(message => message.pair)
      if (trigger === 'startup') await reconnectMcpWithCause(key, latchRowStateRead('waiting'), undefined, { isStartup: true })
      if (guard === 'cap-during-diagnosis') {
        expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 0])
        expect(getFailureCount(key)).toBe(RESTART_FAILURE_CAP)
        expect(h.capReached).toEqual([key]); expect(h.notices.map(n => n.text)).toEqual([restartCapReachedNoticeText()])
        expect(engine.lifecycle.coveredReconnectRun(key)).toBeUndefined(); expect(engine.lifecycle.deferred(key)).toBeUndefined()
        const launchCalls = () => [h.stub.calls.pauseCalls, h.stub.calls.resumeCalls, h.stub.calls.spawnCalls, h.stub.calls.sendKeysCalls]
        const calls = structuredClone(launchCalls())
        await h.clock.advance(COVERED_RECONNECT_RECONCILE_MS * 2)
        expect(launchCalls()).toEqual(calls)
        // The queued original request keeps its lookup custody after the
        // launch cap. Its getDelivery stub above verifies the exact pair.
        expect(h.stub.calls.getDeliveryCalls.length).toBeGreaterThan(0)
        expect(getFailureCount(key)).toBe(RESTART_FAILURE_CAP)
        expect(h.notices.map(n => n.text)).toEqual([restartCapReachedNoticeText()])
        expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
        return
      }
      if (guard === 'teardown' || guard === 'conversation-change') {
        expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 0])
        expect(h.notices).toEqual([])
        expect(engine.lifecycle.deferred(key)).toBeUndefined()
        return
      }
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.stub.calls.spawnCalls).toHaveLength(1)
      expect(h.stub.calls.resumeCalls.map(c => c.resume_from)).toEqual(binding ? [binding.fromAgent, undefined] : [undefined])
      if (binding) expectHandoffLines(h, handoffFailedLine(key, binding, describeReportedAdFailure(mismatch!), 'adoption-refusal'))
      else expectHandoffLines(h)
      expect(h.stub.calls.pauseCalls).toHaveLength(1)
      expect(h.stub.calls.sendKeysCalls).toHaveLength(2)
      expect(engine.lifecycle.coveredReconnectRun(key)).toBeUndefined()
      expect(engine.lifecycle.coveredReconnect(key)).toBeUndefined()
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      row = { ...row, state: 'waiting', session_id: 'cr-jsonl-new' }
      session = registerSession(persona.working_directory, key, makeTransport('cr-jsonl-new'), makeSessionServer([]))
      forgetNotConnectedEpisode(key); registered = true; engine.p(key).connected = true
      for (let elapsed = 0; elapsed < COVERED_DELIVERY_RETRY_MS * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.stub.calls.sendKeysCalls.map(call => call.text)).toEqual(['head', 'tail', 'head', 'tail'])
      for (const original of originals) expect(h.stub.calls.sendKeysCalls.filter(call => call.caller_uuid === original.caller_uuid && call.delivery_request_id === original.delivery_request_id)).toHaveLength(1)
      expect(engine.records(key).filter(record => record.kind === 'refused').map(record => record.seq)).toEqual([1, 2])
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
      expect(engine.queue.openCount(key)).toBe(0)
      expectOwnPairReceipts(engine, key, ad)
      expect(engine.lifecycle.coveredReconnectRun(key)).toBeUndefined()
      expect(engine.lifecycle.coveredReconnect(key)).toBeUndefined()
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      expect(h.notices.map(n => n.text)).not.toContain(buildCoveredRecoveryUnconfirmedNotice({ key, name: persona.name }))
      expect(h.notices).toHaveLength(refusal === errJsonlMissing ? 1 : 0)
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(COVERED_RECONNECT_RECONCILE_MS * 2)
      expect(h.stub.calls).toEqual(calls)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, binding ? 2 : 1, 1])
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.captured(), engine.errors, engine.events, writtenFile(engine.root)])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  // R5-CR4: the covered reconnect's no-transcript reuse after ErrJsonlMissing
  // reports on the row its diagnosis get read (the newest read before the
  // reuse), not on the matching row its resume was decided on; a diagnosis
  // that read no row gives the no-row clause. The run above, to its reuse.
  test.each([
    ['the other Agent\'s row', 'switch'],
    ['an unreadable Agent\'s row', 'switch'],
    ['its matching row', 'same'],
    ['no row', 'no-row'],
  ] as const)('R5-CR4: startup hands ErrJsonlMissing to same-id reuse and the diagnosis get reads %s: the reuse\'s history clause follows that read', async (label, clause) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    const oldSession = 'cr-r5-old'
    let row = personaRow(h, key, { busy_send: 'covered', session_id: oldSession, transcript_status: 'never_written' })
    let original: SendKeysParams | undefined, resumed = false, spawned = false
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    const session = registerSession(persona.working_directory, key, makeTransport('cr-r5-old'), makeSessionServer([]))
    const held = () => cannedBusyResult({ instance_id: row.instance_id, session_id: oldSession, class: 'held', final: false, reason: 'launch_ended', wait: { reason: 'launch_ended', since: '' } })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => {
        if (!resumed || spawned) return row
        // the diagnosis get, after the resume answered ErrJsonlMissing and before the reuse.
        if (clause === 'no-row') return errSpawnNotFound()
        if (clause === 'same') return row
        return label === 'an unreadable Agent\'s row' ? { ...row, agent: undefined } as unknown as typeof row : { ...row, agent: 'codex' }
      },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => {
        row = { ...row, state: 'ended' }; session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: () => { resumed = true; throw errJsonlMissing() },
      spawnFn: () => {
        spawned = true
        row = { ...row, state: 'pending', session_id: '' }
        return cannedSpawnResult(row.instance_id)
      },
      sendKeysFn: params => {
        if (!original) original = params
        return held()
      },
      getDeliveryFn: () => cannedDeliveryLookup(spawned ? cannedBusyResult({ instance_id: row.instance_id, session_id: oldSession,
        class: 'not_started', final: true, reason: 'conversation_replaced', resend_safe: true, retry_with: 'new_id' }) : held()),
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
      await engine.accept('head', key); await engine.tick(key)
      await reconnectMcpWithCause(key, latchRowStateRead('waiting'), undefined, { isStartup: true })
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 2 && !spawned; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length, h.stub.calls.spawnCalls.length]).toEqual([1, 1, 1])
      expect(h.stub.calls.spawnCalls[0]).toMatchObject({ instance_id: row.instance_id, reuse_finished: true })
      const lines = h.errors.filter(line => line.includes('reuseSpawnForPersona: reuse-spawned ') && line.includes(`instanceId=${row.instance_id} `))
      expect(lines).toHaveLength(1)
      const switchClause = 'earlier history and records stay inspectable; an Agent switch starts a new life and never resumes the earlier conversation, even after switching back'
      if (clause === 'switch') expect(lines[0]!.endsWith(`; ${switchClause}`)).toBe(true)
      else if (clause === 'same') expect(lines[0]!.endsWith('; its Claude row retains its AD life and prior sessions')).toBe(true)
      else expect(lines[0]!.endsWith('; the id had no row when last read (an ordinary fresh spawn), so no prior sessions are kept')).toBe(true)
      assertNoLeak([h.errors, engine.errors, h.notices])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test('unknown-resume reconciliation budget is pinned', () => { expect(COVERED_RECONNECT_RECONCILE_MS).toBe(60_000) })

  test.each(['startup', 'route', 'empty', 'empty-unreadable', 'bound route'] as const)('%s stops unknown-resume polling when every pending observation was missed', async entry => {
    const trigger = entry === 'bound route' ? 'route' : entry
    const empty = trigger.startsWith('empty')
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'cr1-missed-pending', state_changed_at: '2026-12-02T12:00:00Z' })
    let registered = false, releaseCustody = trigger !== 'route'
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let session = registerSession(persona.working_directory, key, makeTransport('cr1-missed-old'), makeSessionServer([]))
    const result = (final = false) => cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id,
      class: final ? 'delivered_confirmed' : 'held', final, reason: final ? 'delivered' : trigger === 'route' ? 'route_unavailable' : 'launch_ended',
      wait: final ? null : { reason: trigger === 'route' ? 'route_unavailable' : 'launch_ended', since: '' } })
    const binding = entry === 'bound route' ? bindHandoff(h, key) : undefined
    const timeout = errCallTimeout('resume')
    const ad = makeCoveredAdSim({ row: () => row, now: h.clock.now })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { expect(row.state).not.toBe('pending'); return row },
      statusFn: () => { if (registered && trigger === 'empty-unreadable') throw errCallTimeout('status'); return cannedStatusResult({ state: row.state }) },
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, state: 'ended', ended_at: '2026-12-02T12:00:01Z' }
        session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: () => {
        // AD completes the launch and MCP registers before the timeout reply;
        // no reader ever saw the pending launch's now-omitted start.
        row = { ...row, state: 'waiting', ended_at: undefined, launch_started_at: undefined, state_changed_at: '2026-12-02T12:00:03Z' }
        session = registerSession(persona.working_directory, key, makeTransport('cr1-missed-new'), makeSessionServer([]))
        forgetNotConnectedEpisode(key)
        registered = true; engine!.p(key).connected = true
        if (releaseCustody) ad.boundary()
        throw timeout
      },
      sendKeysFn: async params => {
        expect(registered).toBe(false)
        const answer = await ad.sendKeysFn(params)
        if (answer instanceof Error) return answer
        return ad.setResult({ caller_uuid: params.caller_uuid!, delivery_request_id: params.delivery_request_id! }, result())
      },
      getDeliveryFn: params => {
        expect(ad.message(params)).toBeDefined()
        return ad.getDeliveryFn(params)
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(h, k))
      if (!empty) {
        await engine.accept('head', key); await engine.accept('tail', key); await engine.tick(key)
        expect(h.stub.calls.sendKeysCalls).toHaveLength(2)
        expect(ad.held().map(message => message.body)).toEqual(['head', 'tail'])
      }
      if (trigger !== 'route') expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      // A newer identity must survive the old operation's terminal cleanup.
      if (empty) engine.lifecycle.requestCoveredReconnect(key, 'newer-request', row.session_id)
      const newerRequest = empty ? engine.lifecycle.coveredReconnect(key) : undefined
      // Well beyond the intended finite reconciliation window; all progress
      // is autonomous, including the lifecycle's empty-queue timer handoff.
      for (let elapsed = 0; elapsed < COVERED_RECONNECT_RECONCILE_MS * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.notices).toHaveLength(1)
      expect(h.notices[0]!.text.toLowerCase()).toContain('unconfirmed')
      expect(h.notices[0]!.text.toLowerCase()).not.toContain('not connected')
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      if (empty) expect(engine.lifecycle.coveredReconnect(key)).toBe(newerRequest)
      const exhaustedRun = engine.lifecycle.coveredReconnectRun(key)!
      expect(exhaustedRun.exhausted).toBe(true)
      engine.lifecycle.finishCoveredReconnectRun(key, exhaustedRun)
      expect(engine.lifecycle.coveredReconnectRun(key)).toBe(exhaustedRun)
      releaseCustody = true
      ad.boundary()
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length]).toEqual([1, 1])
      expect(h.stub.calls.sendKeysCalls.map(call => call.text)).toEqual(empty ? [] : ['head', 'tail'])
      expect(h.stub.calls.resumeCalls[0]?.resume_from).toBe(binding?.fromAgent)
      if (binding) expectHandoffLines(h, handoffUnknownLine(key, binding, describeReportedAdFailure(timeout)))
      expectOwnPairReceipts(engine, key, ad)
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual(empty ? [] : [1, 2])
      if (!empty) expect(engine.records(key).filter(r => r.kind === 'submitted')).toHaveLength(2)
      expect(engine.queue.openCount(key)).toBe(0)
      const calls = structuredClone(h.stub.calls)
      forgetNotConnectedEpisode(key)
      const oldest = ad.admissions[0]?.pair
      if (oldest) engine.lifecycle.requestCoveredReconnect(key, JSON.stringify([oldest.caller_uuid, oldest.delivery_request_id]), row.session_id)
      engine.lifecycle.defer(key); engine.lifecycle.engineRunning(key, false)
      expect(await adapter(key)).toBe('transient')
      for (let elapsed = 0; elapsed < COVERED_RECONNECT_RECONCILE_MS * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.stub.calls).toEqual(calls)
      expect(h.notices).toHaveLength(1)
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.captured(), engine.errors, engine.events, writtenFile(engine.root)])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each([
    ['startup', 'before'], ['startup', 'after'], ['route', 'before'], ['route', 'after'],
  ] as const)('%s reconciles an unknown resume with registration %s the timeout settles', async (trigger, registration) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0 })
    const key = h.keys[0]!, persona = personaOf(h, key)
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'cr1-unknown', state_changed_at: '2026-12-02T12:00:00Z' })
    let recovered = false
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let session = registerSession(persona.working_directory, key, makeTransport('cr1-old'), makeSessionServer([]))
    const result = (final = false) => cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id,
      class: final ? 'delivered_confirmed' : 'held', final, reason: final ? 'delivered' : trigger === 'route' ? 'route_unavailable' : 'launch_ended',
      wait: final ? null : { reason: trigger === 'route' ? 'route_unavailable' : 'launch_ended', since: '' } })
    const ad = makeCoveredAdSim({ row: () => row, now: h.clock.now })
    const register = () => {
      recovered = true
      row = { ...row, state: 'waiting', launch_started_at: undefined, state_changed_at: '2026-12-02T12:00:03Z' }
      // The production registration promotes a new entry, then resets its notice episode.
      session = registerSession(persona.working_directory, key, makeTransport('cr1-new'), makeSessionServer([]))
      forgetNotConnectedEpisode(key)
      engine!.p(key).connected = true
      ad.boundary()
    }
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => row, statusFn: () => cannedStatusResult({ state: row.state, launch_started_at: row.launch_started_at }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, state: 'ended', ended_at: '2026-12-02T12:00:01Z', state_changed_at: '2026-12-02T12:00:01Z' }
        session.connected = false; engine!.p(key).connected = false
        return {}
      },
      resumeFn: async () => {
        // An ordinary own-row poll can observe AD's pending launch while the resume is outstanding.
        row = { ...row, state: 'pending', ended_at: undefined, launch_started_at: '2026-12-02T12:00:02Z' }
        applyDeliveryOwnRowRead(key, await h.stub.client.get({ instance_id: row.instance_id }))
        if (registration === 'before') register()
        throw errCallTimeout('resume')
      },
      sendKeysFn: async params => {
        expect(recovered).toBe(false)
        const answer = await ad.sendKeysFn(params)
        if (answer instanceof Error) return answer
        return ad.setResult({ caller_uuid: params.caller_uuid!, delivery_request_id: params.delivery_request_id! }, result())
      },
      getDeliveryFn: params => {
        expect(ad.message(params)).toBeDefined()
        return ad.getDeliveryFn(params)
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(h, k))
      await engine.accept('head', key); await engine.accept('tail', key); await engine.tick(key)
      expect(h.stub.calls.sendKeysCalls).toHaveLength(2)
      expect(ad.held().map(message => message.body)).toEqual(['head', 'tail'])
      if (trigger === 'startup') {
        session.connected = false; engine.p(key).connected = false
        expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      } else {
        for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 2; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      }
      expect(h.stub.calls.resumeCalls).toHaveLength(1)
      if (registration === 'after') register()
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 6; elapsed += DELIVERY_ROW_POLL_MS) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect([h.stub.calls.pauseCalls.length, h.stub.calls.resumeCalls.length]).toEqual([1, 1])
      expect(engine.lifecycle.coveredReconnectRun(key)).toBeUndefined()
      expect(engine.lifecycle.coveredReconnect(key)).toBeUndefined()
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      expect(h.stub.calls.sendKeysCalls.map(call => call.text)).toEqual(['head', 'tail'])
      expectOwnPairReceipts(engine, key, ad)
      expect(engine.records(key).filter(r => r.kind === 'submitted')).toHaveLength(2)
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
      expect(engine.queue.openCount(key)).toBe(0)
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(NOT_NOW_RETRY_MS[0] * 6)
      expect(h.stub.calls).toEqual(calls)
      expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([h.errors, engine.errors])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['launch_ended', 'route_unavailable'] as const)('engine retains autonomous resume through repeated same-conversation %s results', async reason => {
    const scope = createDeliveryAdScope()
    const recovery = makeRecoveryHarness({ deliveryScope: scope, sessionRestartDelay: 0, healthCheckInterval: 0 })
    const key = recovery.keys[0]!, persona = personaOf(recovery, key)
    let row = personaRow(recovery, key, { busy_send: 'covered', session_id: 'cr1-session' })
    let attempts = 0, recovered = false, endedReads = 0
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    const session = registerSession(persona.working_directory, key, makeTransport('cr1-route'), makeSessionServer([]))
    const result = (why: string, final = false) => cannedBusyResult({ instance_id: row.instance_id, session_id: row.session_id,
      class: final ? 'delivered_confirmed' : 'held', final, reason: why, wait: final ? null : { reason: why, since: '' } })
    const ad = makeCoveredAdSim({ row: () => row, now: recovery.clock.now })
    recovery.script({
      binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (attempts === 1 && row.state === 'ended') endedReads++; return row },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, state: 'ended' }; session.connected = false
        engine!.p(key).connected = false
        return {}
      },
      resumeFn: () => {
        if (++attempts === 1) return errTmuxSessionCreate()
        recovered = true; row = { ...row, state: 'waiting' }; session.connected = true
        engine!.p(key).connected = true
        ad.boundary()
        return { instance_id: row.instance_id }
      },
      sendKeysFn: async params => {
        expect(recovered).toBe(false)
        const answer = await ad.sendKeysFn(params)
        if (answer instanceof Error) return answer
        return ad.setResult({ caller_uuid: params.caller_uuid!, delivery_request_id: params.delivery_request_id! }, result('route_unavailable'))
      },
      getDeliveryFn: params => {
        expect(ad.message(params)).toBeDefined()
        if (!ad.result(params)!.final) ad.setResult(params, result(attempts ? reason : 'route_unavailable'))
        return ad.getDeliveryFn(params)
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(recovery, k))
      engine = await makeEngineHarness({ keys: [key], clock: recovery.clock,
        clientFor: async () => recovery.stub.client, scheduleRestart,
        onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, beforeCall, async () => { await adapter(k) }),
      })
      _setDeliveryLifecycle(engine.lifecycle); setDeliveryPersonaLookup(k => personaOf(recovery, k))
      expect([recovery.config.session_restart_delay, recovery.config.health_check_interval]).toEqual([0, 0])
      await engine.accept('head', key); await engine.accept('tail', key)
      await engine.tick(key)
      expect(recovery.stub.calls.sendKeysCalls).toHaveLength(2)
      expect(ad.held().map(message => message.body)).toEqual(['head', 'tail'])
      // All further progress is driven by the injected timer, with no new message or health check.
      for (let elapsed = 0; elapsed < NOT_NOW_RETRY_MS[0] * 6; elapsed += DELIVERY_ROW_POLL_MS) await recovery.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(attempts).toBe(2)
      expect(endedReads).toBeGreaterThanOrEqual(2)
      expect(recovery.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(recovery.stub.calls.sendKeysCalls.map(call => call.text)).toEqual(['head', 'tail'])
      expectOwnPairReceipts(engine, key, ad)
      expect(engine.records(key).filter(r => r.kind === 'submitted')).toHaveLength(2)
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2])
      expect(engine.queue.openCount(key)).toBe(0)
      expect(engine.lifecycle.deferred(key)).toBeUndefined()
      expect(engine.lifecycle.coveredReconnect(key)).toBeUndefined()
      await recovery.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
      expect([recovery.stub.calls.pauseCalls.length, recovery.stub.calls.resumeCalls.length]).toEqual([1, 2])
      expect(recovery.stub.calls.killCalls).toEqual([]); expect(recovery.stub.calls.readPaneCalls).toEqual([])
      assertNoLeak([recovery.errors, engine.errors])
    } finally {
      await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      unregisterSession(key); clearNotConnectedEpisodes(); recovery.cleanup()
    }
  })

  test.each([false, true])('startup retries a failed launch that leaves the conversation ended (new ACK during failed call=%s)', async acknowledged => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    let later: ReturnType<typeof bindHandoff> | undefined
    const key = h.keys[0]!
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'cr1-session' }), attempts = 0
    const life = createDeliveryLifecycle({ clock: h.clock })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => row, statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => {
        if (++attempts === 1) {
          if (acknowledged) later = bindHandoff(h, key, 'during-resume')
          return errTmuxSessionCreate()
        }
        row = { ...row, state: 'waiting' }
        return { instance_id: row.instance_id }
      },
    })
    try {
      const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
      life.setReconnect(async k => { await adapter(k) })
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient' })
      // The no-engine lifecycle timer must finish the startup reconnect on its own.
      // Recording that failure is accounting only. The next independent call can spend the ACK.
      expect(h.retiredKeys.handoffBinding(key)).toEqual(later)
      expectHandoffLines(h)
      await h.clock.advance(NOT_NOW_RETRY_MS[0] * 4)
      expect(h.stub.calls.resumeCalls.map(call => call.resume_from)).toEqual([undefined, later?.fromAgent])
      if (later) expectHandoffLines(h, handoffAcceptedLine(key, later))
      else expectHandoffLines(h)
      expect(attempts).toBe(2)
      expect(h.stub.calls.pauseCalls).toHaveLength(1)
      expect(life.deferred(key)).toBeUndefined()
      expect(h.stub.calls.sendKeysCalls).toEqual([])
      assertNoLeak(h.errors)
    } finally { await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined); clearNotConnectedEpisodes(); h.cleanup() }
  })
})

// b.1w4 C and Decision 3 option 2: one counter above both retry owners,
// and one installed kill-failure hold below every reconnect entry.
import { makeRefusalHarness, REFUSAL_KIND, REFUSAL_CAUSES, type RefusalHarness } from './test-helpers/covered-reconnect-refusals.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
const refusalHarnesses: RefusalHarness[] = []
afterEach(async () => { for (const f of refusalHarnesses.splice(0).reverse()) await f.cleanup() })
async function refusalHarness(options: Parameters<typeof makeRefusalHarness>[0] = {}) {
  const f = await makeRefusalHarness(options); refusalHarnesses.push(f); return f
}
async function refuse(f: RefusalHarness, count: number, key = 'alpha') {
  for (let i = 0; i < count; i++) await f.run(key)
  await f.h.clock.flush()
}
const sampledCounts = (f: RefusalHarness) => f.refusalLines().map(line => Number(line.match(/count[=: ]+(\d+)/)?.[1]))
function expectNoRefusalRecoveryMutations(f: RefusalHarness) {
  expect(f.h.stub.calls.killCalls).toEqual([])
  expect(f.h.stub.calls.spawnCalls).toEqual([])
  expect(f.h.stub.calls.resumeCalls).toEqual([])
  expect(f.h.stub.calls.sendKeysCalls).toEqual([])
  expect(f.h.restartAsks).toEqual([])
  if (f.engine) expect(f.engine.restarts).toEqual([])
}

describe('b.1w4 C counted covered-pause refusals', () => {
  test.each([...REFUSAL_CAUSES])('%s logs only refusal 1 and each fifth with cumulative count, without raw error duplicates', async cause => {
    const f = await refusalHarness({ cause })
    await refuse(f, 10)
    expect(f.pauses).toHaveLength(10)
    expect(sampledCounts(f)).toEqual([1, 5, 10])
    expect(f.refusalLines()).toEqual([1, 5, 10].map(count => f.api.buildCoveredReconnectRefusalLog?.('alpha', cause === 'future-cause' ? 'unknown' : cause, count, REFUSAL_RETRY_MS[Math.min(count - 1, REFUSAL_RETRY_MS.length - 1)]!) ?? ''))
    expect(f.refusalLines().every(line => line.includes(`cause=${cause === 'future-cause' ? 'unknown' : cause}`))).toBe(true)
    expect(f.h.errors.filter(line => line.includes('ErrSpawnNotPausable'))).toEqual([])
    expect(f.api.COVERED_RECONNECT_REFUSAL_LOG_EVERY).toBe(5)
    expect(f.count()).toBe(10)
    expectNoRefusalRecoveryMutations(f)
  })

  test.each([...REFUSAL_CAUSES])('%s posts exactly once at refusal five through its episode and persona Notice Destination', async cause => {
    const f = await refusalHarness({ cause })
    let clears = 0
    const clearDeferred = f.life.clearDeferred.bind(f.life)
    f.life.clearDeferred = key => { clears++; clearDeferred(key) }
    await refuse(f, 4)
    expect(f.posts).toEqual([]); expect(f.notifier.totalPosts()).toBe(0)
    expectNoRefusalRecoveryMutations(f)
    await refuse(f, 1)
    expectNoRefusalRecoveryMutations(f)
    expect(f.posts).toHaveLength(1)
    expect(f.posts[0]).toMatchObject({ key: 'alpha', kindOpen: true })
    const text = f.api.buildCoveredReconnectRefusedNotice?.(personaOf(f.h, 'alpha'), cause === 'future-cause' ? 'unknown' : cause)
    expect(f.posts[0]!.text).toBe(text!)
    expect(f.notifier.posts('alpha')).toMatchObject([{ channel: personaOf(f.h, 'alpha').permission_prompts,
      text: formatPersonaNotice(personaOf(f.h, 'alpha'), text!) }])
    expect(f.notifier.posts('beta')).toEqual([])
    expect(f.api.COVERED_RECONNECT_REFUSAL_NOTICE_AFTER).toBe(5)
    await refuse(f, 7)
    expect(f.posts).toHaveLength(1); expect(f.notifier.totalPosts()).toBe(1)
    expect(clears).toBe(0)
    expect(f.life.coveredReconnectRun('alpha')?.exhausted).toBeUndefined()
    expect(f.life.deferred('alpha')).toBeDefined()
    expectNoRefusalRecoveryMutations(f)
  })

  test.each(['timer', 'engine'] as const)('%s owner uses refusal-count 5/10/20/40/60-second spacing and keeps retrying at the ceiling', async owner => {
    const f = await refusalHarness({ engine: owner === 'engine' })
    if (f.engine) { await f.engine.accept('queued work'); f.engine.engine.wake('alpha'); await f.engine.tick() }
    expect(await f.run()).toEqual({ outcome: 'transient' })
    expectNoRefusalRecoveryMutations(f)
    for (let completed = 1; completed <= 9; completed++) {
      const before = f.pauses.length, lastAt = f.pauses.at(-1)!.at
      const delay = REFUSAL_RETRY_MS[Math.min(completed - 1, REFUSAL_RETRY_MS.length - 1)]!
      await f.advance(delay - 1)
      expect(f.pauses).toHaveLength(before)
      await f.advance(1)
      expect(f.pauses).toHaveLength(before + 1)
      expect(f.pauses.at(-1)!.at - lastAt).toBe(delay)
      expect(f.life.deferred('alpha')).toBeDefined()
      expect(f.life.coveredReconnectRun('alpha')?.exhausted).toBeUndefined()
      expectNoRefusalRecoveryMutations(f)
    }
    expect(f.count()).toBe(10)
    expect(f.posts).toHaveLength(1)
    expect(await f.run()).toEqual({ outcome: 'transient' })
    expect(getFailureCount('alpha')).toBe(0)
    if (f.engine) expect(f.engine.queue.openCount('alpha')).toBe(1)
    expectNoRefusalRecoveryMutations(f)
  })

  test('owner swap and an intermediate plain defer retain one refusal count, selected delay and notice episode', async () => {
    const f = await refusalHarness({ engine: true })
    await f.engine!.accept('head'); f.engine!.engine.wake('alpha'); await f.engine!.tick()
    await f.run(); await f.advance(REFUSAL_RETRY_MS[0])
    expect(f.pauses).toHaveLength(2)
    // Abandoning the open head transfers the reconnect to the lifecycle timer.
    expect(await f.engine!.engine.abandonHead('alpha', 1)).toBe('abandoned')
    await f.h.clock.flush()
    f.life.defer('alpha')
    const before = f.pauses.length
    await f.advance(REFUSAL_RETRY_MS[1] - 1)
    expect(f.pauses).toHaveLength(before)
    await f.advance(1)
    expect(f.pauses).toHaveLength(before + 1)
    expect(f.count()).toBe(3)
    await f.advance(REFUSAL_RETRY_MS[2]); await f.advance(REFUSAL_RETRY_MS[3])
    expect(f.count()).toBe(5); expect(f.posts).toHaveLength(1)
    expect(sampledCounts(f)).toEqual([1, 5])
    expectNoRefusalRecoveryMutations(f)
  })

  test('a cause change or plain defer does not restart the count or duplicate the notice', async () => {
    const f = await refusalHarness()
    await refuse(f, 4)
    f.setCause('turn_pending'); f.life.defer('alpha')
    await refuse(f, 1)
    expect(f.count()).toBe(5); expect(f.posts).toHaveLength(1)
    const episode = f.episodes.view('alpha', REFUSAL_KIND)?.episode
    f.setCause('pause_in_progress'); await refuse(f, 5)
    expect(f.count()).toBe(10); expect(f.posts).toHaveLength(1)
    expect(f.episodes.view('alpha', REFUSAL_KIND)?.episode).toBe(episode)
    expectNoRefusalRecoveryMutations(f)
  })

  test.each(['pause accepted', 'reconnect success', 'new conversation', 'new run'] as const)('%s clears count, backoff and episode; the next refusal starts at one', async progress => {
    const f = await refusalHarness()
    await refuse(f, 5)
    const old = f.life.coveredReconnectRun('alpha')!
    const oldEpisode = f.episodes.view('alpha', REFUSAL_KIND)?.episode
    if (progress === 'pause accepted' || progress === 'reconnect success') {
      f.setCause(undefined)
      if (progress === 'pause accepted') f.setResumeError(refusalResumeFailure())
      await f.run()
    } else if (progress === 'new conversation') {
      const row = { ...f.rows.get('alpha')!, session_id: 'new-conversation' }
      f.rows.set('alpha', row); f.life.observeRow('alpha', row)
    } else f.life.finishCoveredReconnectRun('alpha', old)
    expect(f.count()).toBe(0); expect(f.open()).toBe(false)
    expect((f.life.coveredReconnectRun('alpha') as { retryDelayMs?: number } | undefined)?.retryDelayMs).toBeUndefined()
    f.setResumeError(undefined); f.setCause('pause_uncertain')
    // A failed resume has its own retained continuation; start a fresh pause run.
    if (progress === 'pause accepted') {
      const retained = f.life.coveredReconnectRun('alpha')!
      expect(retained).toBeDefined()
      f.life.finishCoveredReconnectRun('alpha', retained)
    }
    f.rows.set('alpha', { ...f.rows.get('alpha')!, state: 'waiting' })
    await f.run()
    expect(f.count()).toBe(1); expect(f.posts).toHaveLength(1)
    expect(f.episodes.view('alpha', REFUSAL_KIND)?.episode).not.toBe(oldEpisode)
    const at = f.pauses.at(-1)!.at
    await f.advance(REFUSAL_RETRY_MS[0])
    expect(f.pauses.at(-1)!.at - at).toBe(REFUSAL_RETRY_MS[0])
    expect(f.count()).toBe(2)
  })

  test('b.r1h remembered pause clears prior refusals before a failed resume', async () => {
    const f = await refusalHarness()
    await refuse(f, 5)
    const run = f.life.coveredReconnectRun('alpha')!
    expect(f.count()).toBe(5); expect(f.open()).toBe(true)
    f.setCause(undefined)
    f.setBeforePause(key => f.hold(key))
    expect(await f.run()).toEqual({ outcome: 'transient' })
    expect(run.resumePending).toBe(true)
    expect(f.h.stub.calls.pauseCalls).toHaveLength(6)
    expect(f.h.stub.calls.resumeCalls).toEqual([])
    // Native completion while held must not clear reporting before the
    // current continuation regains readiness through the wrapped path.
    expect({ count: f.count(), open: f.open(), retryDelayMs: run.retryDelayMs }).toEqual({
      count: 5, open: true, retryDelayMs: REFUSAL_RETRY_MS.at(-1),
    })
    f.setBeforePause(undefined)
    f.setResumeError(refusalResumeFailure())
    f.release()
    await f.advance(REFUSAL_RETRY_MS.at(-1)!)
    expect(f.h.stub.calls.pauseCalls).toHaveLength(6)
    expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
    expect(f.life.coveredReconnectRun('alpha')).toBe(run)
    expect({ count: f.count(), open: f.open(), retryDelayMs: run.retryDelayMs }).toEqual({
      count: 0, open: false, retryDelayMs: undefined,
    })
    // A failed resume now uses ordinary reconnect spacing, not the old
    // refusal episode's ceiling, and still never pauses again.
    await f.advance(REFUSAL_RETRY_MS[0] - 1)
    expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
    await f.advance(1)
    expect(f.h.stub.calls.resumeCalls).toHaveLength(2)
    expect(f.h.stub.calls.pauseCalls).toHaveLength(6)
  })

  test('fresh same-conversation finished evidence clears refusal state before checked resume', async () => {
    const f = await refusalHarness()
    await refuse(f, 5)
    f.setBeforePause(key => { f.rows.set(key, { ...f.rows.get(key)!, state: 'ended' }) })
    const before = f.pauses.length
    expect(await f.run()).toEqual({ outcome: 'ok' })
    expect(f.pauses).toHaveLength(before + 1)
    expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
    expect(f.count()).toBe(0); expect(f.open()).toBe(false)
    expect(f.life.coveredReconnectRun('alpha')).toBeUndefined()
    expect(f.life.deferred('alpha')).toBeUndefined()
    expect(f.posts).toHaveLength(1)
  })

  test('a stale completion cannot clear a newer run, its delay or its notice episode', async () => {
    const f = await refusalHarness()
    await refuse(f, 5)
    const old = f.life.coveredReconnectRun('alpha')!
    f.life.finishCoveredReconnectRun('alpha', old)
    expect(f.count()).toBe(0); expect(f.open()).toBe(false)
    await refuse(f, 5)
    const current = f.life.coveredReconnectRun('alpha')!
    const episode = f.episodes.view('alpha', REFUSAL_KIND)?.episode
    f.tracker?.clear('alpha', old, 'pause accepted')
    expect(f.count()).toBe(5); expect(f.open()).toBe(true)
    expect(f.life.coveredReconnectRun('alpha')).toBe(current)
    expect(f.episodes.view('alpha', REFUSAL_KIND)?.episode).toBe(episode)
    const at = f.pauses.at(-1)!.at
    await f.advance(REFUSAL_RETRY_MS.at(-1)!)
    expect(f.pauses.at(-1)!.at - at).toBe(REFUSAL_RETRY_MS.at(-1)!)
    expect(f.posts).toHaveLength(2)
    expectNoRefusalRecoveryMutations(f)
  })

  test('a late successful pause from an invalidated run cannot clear the replacement conversation refusal episode', async () => {
    const f = await refusalHarness()
    await refuse(f, 5)
    let release!: () => void, entered!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const reached = new Promise<void>(resolve => { entered = resolve })
    f.setCause(undefined)
    f.setBeforePause(async () => { entered(); await blocked })
    const staleWork = f.run()
    await reached
    try {
      const fresh = { ...f.rows.get('alpha')!, session_id: 'replacement-conversation' }
      f.rows.set('alpha', fresh); f.life.observeRow('alpha', fresh)
      expect(f.count()).toBe(0); expect(f.open()).toBe(false)
      f.setBeforePause(undefined); f.setCause('pause_uncertain')
      await refuse(f, 5)
      const replacement = f.life.coveredReconnectRun('alpha')!
      const episode = f.episodes.view('alpha', REFUSAL_KIND)?.episode
      release(); await staleWork
      expect(f.count()).toBe(5); expect(f.open()).toBe(true)
      expect(f.life.coveredReconnectRun('alpha')).toBe(replacement)
      expect(f.episodes.view('alpha', REFUSAL_KIND)?.episode).toBe(episode)
      expect(f.posts).toHaveLength(2)
      expectNoRefusalRecoveryMutations(f)
      expect(replacement.resumePending).toBeUndefined()
      const pauses = f.h.stub.calls.pauseCalls.length
      await f.advance(REFUSAL_RETRY_MS.at(-1)!)
      expect(f.h.stub.calls.pauseCalls).toHaveLength(pauses + 1)
      expect(f.h.stub.calls.pauseCalls.at(-1)).toEqual({ instance_id: fresh.instance_id, only_if_waiting: true })
      expect(f.count()).toBe(6)
      expect(replacement.resumePending).toBeUndefined()
      expectNoRefusalRecoveryMutations(f)
    } finally { release(); await staleWork }
  })

  test.each(['forget', 'shutdown'] as const)('%s clears the refusal episode and cancels further retry work', async stop => {
    const f = await refusalHarness()
    await refuse(f, 5)
    if (stop === 'forget') f.life.forget('alpha')
    else await f.life.stop()
    expect(f.count()).toBe(0); expect(f.open()).toBe(false)
    if (stop === 'forget') f.episodes.forget('alpha')
    else f.episodes.close()
    const attempts = f.pauses.length
    await f.advance(REFUSAL_RETRY_MS.at(-1)! * 3)
    expect(f.pauses).toHaveLength(attempts)
    expect(f.posts).toHaveLength(1)
    expectNoRefusalRecoveryMutations(f)
    if (stop === 'forget') {
      f.life.activate('alpha')
      await refuse(f, 1)
      expect(f.count()).toBe(1); expect(f.posts).toHaveLength(1)
      await refuse(f, 4)
      expect(f.count()).toBe(5); expect(f.posts).toHaveLength(2)
    }
  })

  test('persona counts, notice episodes and retry delays are independent', async () => {
    const f = await refusalHarness()
    await refuse(f, 5, 'alpha'); await refuse(f, 1, 'beta')
    expect([f.count('alpha'), f.count('beta')]).toEqual([5, 1])
    expect(f.posts.map(p => p.key)).toEqual(['alpha'])
    const alphaAttempts = f.pauses.filter(p => p.key === 'alpha').length
    await f.advance(REFUSAL_RETRY_MS[0])
    expect(f.pauses.filter(p => p.key === 'alpha')).toHaveLength(alphaAttempts)
    expect(f.pauses.filter(p => p.key === 'beta')).toHaveLength(2)
    expectNoRefusalRecoveryMutations(f)
  })
})

describe('b.1w4 :613 installed kill-failure alert guard', () => {
  test('b.r1h retains a completed pause when an alert makes the normally returning pause not ready', async () => {
    const f = await refusalHarness()
    f.setCause(undefined)
    const key = 'alpha', session = f.rows.get(key)!.session_id
    const pauseRowStates: string[] = []
    f.setBeforePause(k => {
      pauseRowStates.push(f.rows.get(k)!.state)
      if (pauseRowStates.length === 1) f.hold(k)
    })
    const order = recordCallOrder(f.h)
    expect(await f.run(key)).toEqual({ outcome: 'transient' })
    expect(order).toEqual(['get', 'get', 'pause'])
    expect(f.rows.get(key)!.state).toBe('ended')
    expect(f.alerts.isOpen(key)).toBe(true)
    expect(f.life.coveredReconnectRun(key)).toBeDefined()
    expect(f.h.stub.calls.resumeCalls).toEqual([])
    order.length = 0
    f.release(key)
    await f.advance(NOT_NOW_RETRY_MS[0])
    expect(pauseRowStates).toEqual(['waiting'])
    // Ending the alert also runs its existing get/status recovery check.
    expect(order).toEqual(['get', 'status', 'get', 'get', 'get', 'resume'])
    expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: f.rows.get(key)!.instance_id, only_if_waiting: true }])
    expect(f.h.stub.calls.resumeCalls).toEqual([{ instance_id: f.rows.get(key)!.instance_id, delivery: personaOf(f.h, key).agent_delivery, send_mode: 'steer_turn' }])
    expect(f.rows.get(key)).toMatchObject({ state: 'waiting', session_id: session })
    expect(f.life.coveredReconnectRun(key)).toBeUndefined()
    expect(f.life.deferred(key)).toBeUndefined()
    expect(f.h.stub.calls.spawnCalls).toEqual([]); expect(f.h.stub.calls.killCalls).toEqual([])
    expect(f.h.stub.calls.sendKeysCalls).toEqual([]); expect(f.h.stub.calls.readPaneCalls).toEqual([])
  })

  test.each(['direct', 'timer'] as const)('%s entry stays transient and performs no pause/resume/keys while held; a sibling proceeds and ending the alert releases retry', async entry => {
    const f = await refusalHarness()
    for (const [key, row] of f.rows) observeRunningAgentRow(key, row)
    f.hold('alpha'); expect(f.alerts.isOpen('alpha')).toBe(true)
    f.setCause(undefined)
    if (entry === 'direct') expect(await f.run()).toEqual({ outcome: 'transient' })
    else { f.life.defer('alpha'); await f.advance(REFUSAL_RETRY_MS[0] + DELIVERY_ROW_POLL_MS) }
    expect(f.h.stub.calls.pauseCalls).toEqual([])
    expect(f.h.stub.calls.resumeCalls).toEqual([]); expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    expect(f.life.deferred('alpha')).toBeDefined()
    expect(await f.run('beta')).toEqual({ outcome: 'ok' })
    expect(f.h.stub.calls.pauseCalls.map(p => p.instance_id)).toEqual(['cscb_beta'])
    f.release('alpha'); expect(f.alerts.isOpen('alpha')).toBe(false)
    await f.advance(REFUSAL_RETRY_MS[0] + DELIVERY_ROW_POLL_MS)
    expect(f.h.stub.calls.pauseCalls.filter(p => p.instance_id === 'cscb_alpha')).toHaveLength(1)
    expect(f.h.stub.calls.resumeCalls.filter(p => p.instance_id === 'cscb_alpha')).toHaveLength(1)
    expect(f.h.stub.calls.sendKeysCalls).toEqual([])
  })

  test.each(['recovery', 'fresh get', 'pause'] as const)('an alert opening during awaited %s stops subsequent reconnect mutations and preserves retry', async step => {
    const f = await refusalHarness()
    for (const [key, row] of f.rows) observeRunningAgentRow(key, row)
    f.setCause(undefined)
    let reads = 0
    f.setBeforeRead(() => { reads++; if (step === 'fresh get') f.hold() })
    if (step === 'recovery') f.life.setRecovery(async () => { await Promise.resolve(); f.hold(); return true })
    if (step === 'pause') f.setBeforePause(async () => { await Promise.resolve(); f.hold() })
    expect(await f.run()).toEqual({ outcome: 'transient' })
    expect(f.h.stub.calls.pauseCalls).toHaveLength(step === 'pause' ? 1 : 0)
    expect(reads).toBe(step === 'recovery' ? 0 : step === 'fresh get' ? 1 : 2)
    expect(f.h.stub.calls.resumeCalls).toEqual([]); expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    expect(f.life.deferred('alpha')).toBeDefined()
    expect(f.alerts.isOpen('alpha')).toBe(true)
  })

  test('engine retry rechecks an alert opened during its awaited recovery, and resumes after the alert ends', async () => {
    const f = await refusalHarness({ engine: true })
    f.setCause(undefined)
    await f.engine!.accept('queued work'); f.engine!.engine.wake('alpha'); await f.engine!.tick()
    f.life.setRecovery(async key => { await Promise.resolve(); if (key === 'alpha') f.hold(key); return true })
    f.life.defer('alpha')
    await f.advance(REFUSAL_RETRY_MS[0])
    expect(f.h.stub.calls.pauseCalls).toEqual([])
    expect(f.alerts.isOpen('alpha')).toBe(true)
    expect(f.h.stub.calls.resumeCalls).toEqual([]); expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    expect(f.life.deferred('alpha')).toBeDefined()
    expect(await f.run('beta')).toEqual({ outcome: 'ok' })
    f.life.setRecovery(async () => true); f.release('alpha')
    await f.advance(REFUSAL_RETRY_MS[0] + DELIVERY_ROW_POLL_MS)
    expect(f.h.stub.calls.pauseCalls.filter(p => p.instance_id === 'cscb_alpha')).toHaveLength(1)
    expect(f.h.stub.calls.resumeCalls.filter(p => p.instance_id === 'cscb_alpha')).toHaveLength(1)
  })

  test.each(['before text', 'before Enter'] as const)('legacy reconnect rechecks an alert opened %s and preserves the guarded continuation', async step => {
    const f = await refusalHarness()
    f.rows.set('alpha', { ...f.rows.get('alpha')!, busy_send: 'not_covered' })
    let reads = 0
    f.setBeforeRead(key => { if (key === 'alpha' && ++reads === (step === 'before text' ? 2 : 3)) f.hold(key) })
    const work = f.run()
    await f.h.clock.flush(); await f.advance(REFUSAL_ENTER_DELAY_MS)
    expect(await work).toEqual({ outcome: 'transient' })
    expect(reads).toBe(step === 'before text' ? 2 : 3)
    expect(f.h.stub.calls.sendKeysCalls.filter(call => call.key === 'Enter')).toEqual([])
    expect(f.h.stub.calls.sendKeysCalls.filter(call => call.no_enter)).toHaveLength(step === 'before text' ? 0 : 1)
    expect(f.h.stub.calls.pauseCalls).toEqual([]); expect(f.h.stub.calls.resumeCalls).toEqual([])
    expect(f.life.deferred('alpha')).toBeDefined()
  })

})

// ---------------------------------------------------------------------------
// SR-4.7 leaves switches already visible before the pause to a real Launch.
// SR-4.6 / SR-4.8 still decide on the fresh finished same-session row after it. A
// different Row Agent (or, for Codex, a missing Bot MCP URL label) is not
// resumed: one line and the shared finished replacement, a reuse naming the
// Bot's Agent, under this run's ownership; only this run's continuation is
// retired and a newer request survives. An unreadable Agent defers with its
// one line and no launch. A matching Codex row resumes with the instance id only;
// Claude also passes current delivery and Busy Send timing at the call boundary.
// ---------------------------------------------------------------------------

import { CLAUDE_PROFILE, CODEX_PROFILE, agentProfileFor, type SupportedAgent } from '../src/agent-profiles.ts'
import { botSystemPromptPath, createLaunchPromptPreparer } from '../src/bot-system-prompt.ts'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { personaPromptFilePath, renderPersonaRef } from '../src/persona-identity.ts'
import { TAG_DESCRIPTION } from '../src/tag-description.ts'
import { BOT_MCP_URL_LABEL_KEY, botMcpUrl, botMcpUrlLabelValue } from '../src/bot-mcp-url.ts'
import { agentSwitchFreshStartLine, agentUnreadableDeferLine, mcpUrlFreshStartLine } from '../src/live-row-sequence.ts'

describe('the covered reconnect\'s Agent decisions before and after its pause', () => {
  const OTHER = { [CLAUDE_PROFILE.agent]: CODEX_PROFILE.agent, [CODEX_PROFILE.agent]: CLAUDE_PROFILE.agent } as Record<SupportedAgent, SupportedAgent>

  type IdentityChange = Pick<PersonaGetResultOverrides, 'agent' | 'labels'>
  type IdentityOf = (h: ReturnType<typeof makeRecoveryHarness>, key: string) => IdentityChange
  const promptChanges = ['own path', 'own mode', 'inherited path', 'inherited mode', 'operator content'] as const
  type PromptChange = typeof promptChanges[number]

  /** Prior Launch materialization followed by an already-applied next-Launch change. */
  function changedPrompt(h: ReturnType<typeof makeRecoveryHarness>, key: string, change: PromptChange,
    prepare: ReturnType<typeof createLaunchPromptPreparer>, preparations: string[]) {
    const persona = personaOf(h, key)
    const a = join(h.stateDir, 'operator-a.md'), b = join(h.stateDir, 'operator-b.md')
    writeFileSync(a, 'v1'); writeFileSync(b, 'v2')
    h.config.append_system_prompt_file = a; h.config.system_prompt_mode = 'append'
    persona.append_system_prompt_file = a; persona.system_prompt_mode = 'append'
    persona.own_settings = { ...persona.own_settings,
      append_system_prompt_file: !change.startsWith('inherited'),
      system_prompt_mode: !change.startsWith('inherited') }
    const paths = [personaPromptFilePath(h.stateDir, key), botSystemPromptPath(h.stateDir)]
    const bytes = () => paths.map(path => readFileSync(path))
    prepare(persona, { verb: 'spawn' })
    const before = bytes()
    expect(before.every(value => value.equals(Buffer.from(`${TAG_DESCRIPTION}\n\nv1`)))).toBe(true)
    switch (change) {
      case 'own path': persona.append_system_prompt_file = b; break
      case 'own mode': persona.system_prompt_mode = 'none'; break
      case 'inherited path': h.config.append_system_prompt_file = b; persona.append_system_prompt_file = b; break
      case 'inherited mode': h.config.system_prompt_mode = 'none'; persona.system_prompt_mode = 'none'; break
      case 'operator content': writeFileSync(a, 'v2'); break
    }
    const expectedPersona = change.endsWith('mode') ? TAG_DESCRIPTION : `${TAG_DESCRIPTION}\n\nv2`
    const expectedShared = change === 'inherited mode' ? TAG_DESCRIPTION
      : `${TAG_DESCRIPTION}\n\n${change === 'inherited path' || change === 'operator content' ? 'v2' : 'v1'}`
    let resumeChecks = 0
    const resumeFailures: unknown[] = []
    return { preparations, resumeFailures, resumeChecks: () => resumeChecks,
      retained: () => bytes().map((value, i) => value.equals(before[i]!)),
      refreshed: () => bytes().map((value, i) => value.equals(Buffer.from([expectedPersona, expectedShared][i]!))),
      atResume() {
        resumeChecks++
        // Preserve the assertion for the test to rethrow: the production AD
        // error handler must not consume it or turn it into a retry/error log.
        // Compare booleans so failure output never contains prompt bytes.
        try {
          expect({ retained: this.retained(), coveredResumePreparations: preparations.filter(verb => verb === 'resume').length })
            .toEqual({ retained: [true, true], coveredResumePreparations: 0 })
        } catch (error) { resumeFailures.push(error) }
      },
    }
  }

  /** Change identity at a specified read/pause, or queue a newer request during replacement/reporting. */
  async function coveredRun(agent: SupportedAgent, overrides: IdentityOf, options: { newerAtRead?: boolean; newerAtSpawn?: boolean; newerAtNotice?: boolean; afterPause?: IdentityOf; beforePauseRead?: IdentityOf; startup?: boolean; promptChange?: PromptChange; freshLaunch?: boolean } = {}) {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true, personas: [{ agent }, {}] })
    const key = h.keys[0]!
    const prepare = createLaunchPromptPreparer({ appliedConfig: () => h.config, stateDir: h.stateDir, removeLegacyReplyHooks: () => {}, log: line => h.errors.push(line) })
    const preparations: string[] = []
    setSystemPromptPreparer(Object.assign((...args: Parameters<typeof prepare>) => {
      preparations.push(args[1]?.verb ?? 'spawn')
      return prepare(...args)
    }, { stateDir: prepare.stateDir }))
    const prompt = options.promptChange ? changedPrompt(h, key, options.promptChange, prepare, preparations) : undefined
    const url: Record<string, string> = agentProfileFor(agent).mcpUrlChangeStartsNewConversation ? { [BOT_MCP_URL_LABEL_KEY]: botMcpUrlLabelValue(botMcpUrl(h.config)) } : {}
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'covered-switch', labels: { ...personaRow(h, key).labels, ...url }, ...overrides(h, key) })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'original', row.session_id)
    const request = life.coveredReconnect(key)!
    let newer: ReturnType<typeof life.coveredReconnect>
    let reads = 0
    h.script({ binaryVersion: COVERED_AD_VERSION, getFn: () => {
      if (++reads === 2 && options.beforePauseRead) row = { ...row, ...options.beforePauseRead(h, key) }
      if (reads === 2 && options.newerAtRead) { life.requestCoveredReconnect(key, 'newer', row.session_id); newer = life.coveredReconnect(key) }
      return row
    },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: params => {
        expect(params.only_if_waiting).toBe(true)
        row = { ...row, ...options.afterPause?.(h, key), state: 'ended' }
        return {}
      },
      spawnFn: params => {
        if (options.freshLaunch) return cannedSpawnResult(params.instance_id)
        if (!params.reuse_finished) throw errInstanceIdCollision()
        if (options.newerAtSpawn) { life.requestCoveredReconnect(key, 'newer', row.session_id); newer = life.coveredReconnect(key) }
        row = { ...row, state: 'waiting', agent, session_id: 'replacement-session' }
        return cannedSpawnResult(params.instance_id)
      },
      resumeFn: params => { prompt?.atResume(); return { instance_id: params.instance_id } },
    })
    const order = recordCallOrder(h)
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    const log = console.error
    console.error = (...args: unknown[]) => {
      log(...args)
      if (options.newerAtNotice && String(args[0]).includes('raising a not-connected notice')) {
        life.requestCoveredReconnect(key, 'newer', row.session_id); newer = life.coveredReconnect(key)
      }
    }
    let result: Awaited<ReturnType<typeof reconnectMcpWithCause>> | undefined
    let startup: Awaited<ReturnType<typeof startupSessionManager>> | undefined
    try {
      if (options.startup || options.freshLaunch) startup = await startupSessionManager({ ...h.config, personas: [personaOf(h, key)] }, { concurrency: 1 })
      else result = await reconnectMcpWithCause(key, latchRowStateRead('waiting'))
    } finally { console.error = log }
    return { h, key, life, result, request, order, row: () => row,
      startup, prompt,
      setIdentity: (identity: IdentityChange) => { row = { ...row, ...identity } },
      newer: () => newer, ref: renderPersonaRef(personaOf(h, key).name, key) }
  }

  async function done(f: Awaited<ReturnType<typeof coveredRun>>) {
    try { assertNoLeak([f.h.errors, f.h.notices]) } finally {
      await f.life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined); setSystemPromptPreparer(undefined)
      clearNotConnectedEpisodes(); f.h.cleanup()
    }
  }

  const switchAndUrlLines = (f: Awaited<ReturnType<typeof coveredRun>>) => f.h.errors.filter(line => line.startsWith(`[slack] spawnForPersona: ${f.ref} agent changed from `) || line === agentUnreadableDeferLine(f.ref) || line === mcpUrlFreshStartLine(f.ref))

  const waitingSwitches: { agent: SupportedAgent; rowAgent: SupportedAgent; template: string; line: string }[] = [
    { agent: 'claude', rowAgent: 'codex', template: 'slack-channel-bot', line: '[slack] reconnect: "test_bot_1" (key=test_bot_1) agent switch from "codex" to "claude" waits for its next Launch (clean_restart test_bot_1) — leaving the running conversation unchanged' },
    { agent: 'codex', rowAgent: 'claude', template: 'slack-channel-bot-codex', line: '[slack] reconnect: "test_bot_1" (key=test_bot_1) agent switch from "claude" to "codex" waits for its next Launch (clean_restart test_bot_1) — leaving the running conversation unchanged' },
  ]
  const waitingNotice = ':warning: Persona "test_bot_1" (key=test_bot_1) is not connected. Restart the persona with `claude-slack-channel-bots clean_restart test_bot_1` to reconnect it. If `session_restart_delay` is 0, use `claude-slack-channel-bots clean_restart --server`. Queued messages are kept until it is connected again.'


  async function expectSkipped(f: Awaited<ReturnType<typeof coveredRun>>, order: string[], outcome: 'profile-skipped' | 'transient' = 'profile-skipped') {
    expect(f.result).toEqual({ outcome })
    expect(f.order).toEqual(order)
    expect([f.h.stub.calls.resumeCalls, f.h.stub.calls.spawnCalls, f.h.stub.calls.killCalls,
      f.h.stub.calls.sendKeysCalls, f.h.stub.calls.readPaneCalls, f.h.notices]).toEqual([[], [], [], [], [], []])
    expect(f.h.stub.calls.pauseCalls).toHaveLength(order.filter(call => call === 'pause').length)
    expect(switchAndUrlLines(f)).toEqual([])
    if (f.newer()) expect(f.life.coveredReconnectRun(f.key)?.request).toBe(f.request)
    else expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
    expect(f.life.coveredReconnect(f.key)).toBe(f.newer())
    // The timer accompanies the newer request; the obsolete caller cannot cancel it.
    expect(f.life.deferred(f.key)).toEqual(f.newer() ? { due: false } : undefined)
    expect(f.life.owner(f.key)).toBe('free')
    expect(f.h.controller.isArmed(f.key)).toBe(false)
    expect(getFailureCount(f.key)).toBe(0)
    const calls = structuredClone(f.h.stub.calls)
    await f.h.clock.advance(COVERED_RECONNECT_RECONCILE_MS + COVERED_DELIVERY_RETRY_MS)
    expect(f.h.stub.calls).toEqual(calls)
  }

  test.each(waitingSwitches)('a $agent Bot keeps the observed $rowAgent conversation until a real Launch', async ({ agent, rowAgent, line }) => {
    const f = await coveredRun(agent, () => ({ agent: rowAgent }))
    try {
      if (rowAgent === CODEX_PROFILE.agent) { await expectSkipped(f, ['get']); return }
      // The existing Claude-running/configured-Codex pre-pause decision is unchanged.
      expect(f.result).toEqual({ outcome: 'transient', retryDisabled: true })
      expect(f.order).toEqual(['get', 'get'])
      expect([f.h.stub.calls.pauseCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.spawnCalls,
        f.h.stub.calls.killCalls, f.h.stub.calls.sendKeysCalls, f.h.stub.calls.readPaneCalls]).toEqual([[], [], [], [], [], []])
      expect(f.h.errors.filter(text => text.includes('agent switch from'))).toEqual([line])
      expect(switchAndUrlLines(f)).toEqual([])
      expect(f.h.notices.map(n => n.text)).toEqual([waitingNotice])
      expect(f.row()).toMatchObject({ session_id: 'covered-switch', state: 'waiting', agent: rowAgent })
      expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
      expect(f.life.coveredReconnect(f.key)).toBeUndefined()
      expect(f.life.deferred(f.key)).toBeUndefined()
      expect(f.life.owner(f.key)).toBe('free')
      expect(f.h.controller.isArmed(f.key)).toBe(false)
      expect(getFailureCount(f.key)).toBe(0)
    } finally { await done(f) }
  })

  test.each([CODEX_PROFILE.agent, undefined, 'unsupported-private-agent'])('unknown-to-%p row observation skips before pause without printing identity', async rowAgent => {
    const f = await coveredRun(CODEX_PROFILE.agent, () => ({ agent: rowAgent as SupportedAgent }))
    try {
      await expectSkipped(f, ['get'])
      expect(JSON.stringify([f.h.errors, f.h.notices])).not.toContain('unsupported-private-agent')
    } finally { await done(f) }
  })

  test.each([CODEX_PROFILE.agent, undefined])('the last pre-pause read changes to %p and preserves a newer request', async rowAgent => {
    const f = await coveredRun(CLAUDE_PROFILE.agent, () => ({ agent: CLAUDE_PROFILE.agent }), {
      beforePauseRead: () => ({ agent: rowAgent }), newerAtRead: true,
    })
    try {
      // The new request revokes the earlier run before it can publish a profile decision.
      await expectSkipped(f, ['get', 'get'], 'transient')
      expect(f.life.coveredReconnect(f.key)).toBe(f.newer())
      expect(f.newer()).toEqual({ identity: 'newer', session: 'covered-switch' })
      expect(f.newer()).not.toBe(f.request)
    } finally { await done(f) }
  })

  test('a superseded transcript diagnosis preserves the newer deadline and recovery runs exactly when due', async () => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'diagnosis-supersession' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'original', row.session_id)
    let reads = 0, resumes = 0
    let newer: ReturnType<typeof life.coveredReconnect>
    let deferredDuringDiagnosis: ReturnType<typeof life.deferred>
    const deadlineMs = 60_000 // An explicit test deadline, independent of the ordinary retry delay.
    const wakeups: number[] = []
    const recovered: Awaited<ReturnType<typeof reconnectMcpWithCause>>[] = []
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => {
        if (++reads === 4) {
          life.requestCoveredReconnect(key, 'newer', row.session_id)
          newer = life.coveredReconnect(key)
          life.coveredReconnectRun(key)!.retryDelayMs = deadlineMs
          life.defer(key)
          deferredDuringDiagnosis = life.deferred(key)
        }
        return row
      },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => {
        if (++resumes === 1) throw errJsonlMissing()
        row = { ...row, state: 'waiting' }
        return cannedSpawnResult(row.instance_id)
      },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    life.setReconnect(async k => {
      wakeups.push(h.clock.now())
      recovered.push(await reconnectMcpWithCause(k, latchRowStateRead('ended')))
    })
    try {
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient', retryDisabled: true })
      expect(deferredDuringDiagnosis).toEqual({ due: false })
      expect(newer).toEqual({ identity: 'newer', session: row.session_id })
      expect(life.coveredReconnect(key)).toBe(newer)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.owner(key)).toBe('free')
      expect(reads).toBe(4)
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' }])
      expect(h.stub.calls.spawnCalls).toEqual([])
      expect(h.controller.isArmed(key)).toBe(false)
      expect(life.deferred(key)).toEqual({ due: false })
      await h.clock.advanceTo(deadlineMs - 1)
      expect(wakeups).toEqual([])
      expect(reads).toBe(4)
      expect(life.deferred(key)).toEqual({ due: false })
      await h.clock.advance(1)
      expect(wakeups).toEqual([deadlineMs])
      expect(recovered).toEqual([{ outcome: 'ok' }])
      expect(reads).toBe(7)
      expect(h.stub.calls.resumeCalls).toEqual(Array.from({ length: 2 }, () => ({ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' })))
      expect(h.stub.calls.pauseCalls).toEqual(Array.from({ length: 2 }, () => ({ instance_id: row.instance_id, only_if_waiting: true })))
      expect([h.stub.calls.spawnCalls, h.stub.calls.killCalls, h.stub.calls.sendKeysCalls]).toEqual([[], [], []])
      expect(life.coveredReconnect(key)).toBeUndefined()
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.deferred(key)).toBeUndefined()
      expect(life.owner(key)).toBe('free')
      expect(h.controller.isArmed(key)).toBe(false)
      await h.clock.advance(deadlineMs)
      expect(wakeups).toEqual([deadlineMs])
      assertNoLeak(h.captured())
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each(['independent recovery', 'CONFIG outside attempts', 'ENVIRONMENT outside attempts'] as const)
  ('the %s retry owner retires the competing superseded diagnosis deadline', async owner => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'diagnosis-policy-owner' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'original', row.session_id)
    let reads = 0
    let newer: ReturnType<typeof life.coveredReconnect>
    let deferredDuringDiagnosis: ReturnType<typeof life.deferred>
    const deadlineMs = 1_000 // Deliberately earlier than the policy owner's backoff.
    let obsoleteAttemptHadArmedError: boolean | undefined
    const wakeups: number[] = []
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (reads === 5) throw errCallTimeout('get'); return row },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { throw errJsonlMissing() },
    })
    const get = h.stub.client.get
    h.stub.client.get = async params => {
      const read = ++reads
      const answer = await get(params)
      if (read === 4) {
        life.requestCoveredReconnect(key, 'newer', row.session_id)
        newer = life.coveredReconnect(key)
        life.coveredReconnectRun(key)!.retryDelayMs = deadlineMs
        life.defer(key)
        deferredDuringDiagnosis = life.deferred(key)
        if (owner === 'CONFIG outside attempts') throw errConfigMalformed()
        if (owner === 'ENVIRONMENT outside attempts') throw errTmuxNotAvailable()
        // A real wrapped failure in another async-local context owns the
        // retry; the obsolete caller's last-error record cannot see it.
        await runOutsideAttempts(() => runInAttempt(key, 'recovery', () =>
          readPersonaOwnRow(key, { site: 'independent recovery', what: 'get' })))
        obsoleteAttemptHadArmedError = currentAttemptLastError(key)?.armed === true
      }
      return answer
    }
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    life.setReconnect(async k => {
      wakeups.push(h.clock.now())
      await reconnectMcpWithCause(k, latchRowStateRead('ended'))
    })
    try {
      const reconnect = () => reconnectMcpWithCause(key, latchRowStateRead('waiting'))
      const result = await (owner === 'independent recovery'
        ? runInAttempt(key, 'recovery', reconnect)
        : runOutsideAttempts(reconnect))
      expect(result).toEqual({ outcome: 'transient', retryDisabled: true })
      expect(obsoleteAttemptHadArmedError).toBe(owner === 'independent recovery' ? false : undefined)
      expect(deferredDuringDiagnosis).toEqual({ due: false })
      expect(newer).toEqual({ identity: 'newer', session: row.session_id })
      expect(life.coveredReconnect(key)).toBe(newer)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.owner(key)).toBe('free')
      expect(life.deferred(key)).toBeUndefined()
      expect(reads).toBe(owner === 'independent recovery' ? 5 : 4)
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' }])
      expect([h.stub.calls.spawnCalls, h.stub.calls.killCalls, h.stub.calls.sendKeysCalls, h.stub.calls.readPaneCalls]).toEqual([[], [], [], []])
      const retry = h.controller.view(key)
      expect(retry).toMatchObject({ phase: 'waiting', mode: 'full', dueAt: retryWaitMs(0), refusals: 0 })
      expect(h.controller.isArmed(key)).toBe(true)
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(deadlineMs)
      expect(wakeups).toEqual([])
      expect(h.stub.calls).toEqual(calls)
      expect(h.controller.view(key)).toEqual(retry)
      await h.clock.advanceTo(retryWaitMs(0) - 1)
      expect(wakeups).toEqual([])
      expect(h.stub.calls).toEqual(calls)
      expect(h.controller.view(key)).toEqual(retry)
      expect(life.coveredReconnect(key)).toBe(newer)
      expect(life.deferred(key)).toBeUndefined()
      assertNoLeak(h.captured())
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test('a stopped retry with stale armed history preserves the newer diagnosis deadline', async () => {
    const h = makeRecoveryHarness({ sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered', session_id: 'diagnosis-stopped-owner' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'original', row.session_id)
    let reads = 0, resumes = 0
    let newer: ReturnType<typeof life.coveredReconnect>
    let deferredDuringDiagnosis: ReturnType<typeof life.deferred>
    let ownershipDuringDiagnosis: { beforeStop: boolean; afterStop: boolean; historyBeforeStop: boolean | undefined; historyAfterStop: boolean | undefined } | undefined
    const deadlineMs = 1_000
    const wakeups: number[] = []
    const recovered: Awaited<ReturnType<typeof reconnectMcpWithCause>>[] = []
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (reads === 5) throw errCallTimeout('get'); return row },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => {
        if (++resumes === 1) throw errJsonlMissing()
        row = { ...row, state: 'waiting' }
        return cannedSpawnResult(row.instance_id)
      },
    })
    const get = h.stub.client.get
    h.stub.client.get = async params => {
      const read = ++reads
      const answer = await get(params)
      if (read === 4) {
        life.requestCoveredReconnect(key, 'newer', row.session_id)
        newer = life.coveredReconnect(key)
        life.coveredReconnectRun(key)!.retryDelayMs = deadlineMs
        life.defer(key)
        deferredDuringDiagnosis = life.deferred(key)
        // This error is in the SAME attempt. Stopping its real controller
        // removes ownership without rewriting the attempt's error history.
        await readPersonaOwnRow(key, { site: 'same recovery', what: 'get' })
        const beforeStop = h.controller.isArmed(key), historyBeforeStop = currentAttemptLastError(key)?.armed
        h.controller.stop(key, 'stopped during diagnosis')
        ownershipDuringDiagnosis = { beforeStop, historyBeforeStop,
          afterStop: h.controller.isArmed(key), historyAfterStop: currentAttemptLastError(key)?.armed }
      }
      return answer
    }
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    life.setReconnect(async k => {
      wakeups.push(h.clock.now())
      recovered.push(await reconnectMcpWithCause(k, latchRowStateRead('ended')))
    })
    try {
      expect(await runInAttempt(key, 'recovery', () => reconnectMcpWithCause(key, latchRowStateRead('waiting'))))
        .toEqual({ outcome: 'transient', retryDisabled: true })
      expect(deferredDuringDiagnosis).toEqual({ due: false })
      expect(ownershipDuringDiagnosis).toEqual({ beforeStop: true, afterStop: false, historyBeforeStop: true, historyAfterStop: true })
      expect(newer).toEqual({ identity: 'newer', session: row.session_id })
      expect(life.coveredReconnect(key)).toBe(newer)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.owner(key)).toBe('free')
      expect(life.deferred(key)).toEqual({ due: false })
      expect(h.controller.isArmed(key)).toBe(false)
      expect(reads).toBe(5)
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' }])
      expect(h.stub.calls.spawnCalls).toEqual([])
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(deadlineMs - 1)
      expect(wakeups).toEqual([])
      expect(h.stub.calls).toEqual(calls)
      expect(life.deferred(key)).toEqual({ due: false })
      await h.clock.advance(1)
      expect(wakeups).toEqual([deadlineMs])
      expect(recovered).toEqual([{ outcome: 'ok' }])
      expect(reads).toBe(8)
      expect(h.stub.calls.pauseCalls).toEqual(Array.from({ length: 2 }, () => ({ instance_id: row.instance_id, only_if_waiting: true })))
      expect(h.stub.calls.resumeCalls).toEqual(Array.from({ length: 2 }, () => ({ instance_id: row.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' })))
      expect([h.stub.calls.spawnCalls, h.stub.calls.killCalls, h.stub.calls.sendKeysCalls, h.stub.calls.readPaneCalls]).toEqual([[], [], [], []])
      expect(life.coveredReconnect(key)).toBeUndefined()
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.deferred(key)).toBeUndefined()
      expect(life.owner(key)).toBe('free')
      expect(h.controller.isArmed(key)).toBe(false)
      await h.clock.advance(retryWaitMs(0))
      expect(wakeups).toEqual([deadlineMs])
      expect(reads).toBe(8)
      assertNoLeak(h.captured())
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes(); h.cleanup()
    }
  })

  test.each([CODEX_PROFILE.agent, undefined])('a changed %p final finished row prevents resume or replacement after the completed pause', async rowAgent => {
    const f = await coveredRun(CLAUDE_PROFILE.agent, () => ({ agent: CLAUDE_PROFILE.agent }), { afterPause: () => ({ agent: rowAgent }) })
    try {
      await expectSkipped(f, ['get', 'get', 'pause', 'get'])
      expect(f.row()).toMatchObject({ state: 'ended', session_id: 'covered-switch', agent: rowAgent })
    } finally { await done(f) }
  })

  test('an unknown identity can recover on its next ordinary known-Claude observation', async () => {
    const f = await coveredRun(CLAUDE_PROFILE.agent, () => ({ agent: undefined }))
    try {
      await expectSkipped(f, ['get'])
      f.setIdentity({ agent: CLAUDE_PROFILE.agent })
      // Existing ordinary observation seam, no extra AD call or config fallback.
      observeRunningAgentRow(f.key, f.row())
      expect(await reconnectMcpWithCause(f.key, latchRowStateRead('waiting'))).toEqual({ outcome: 'ok' })
      expect(f.order).toEqual(['get', 'get', 'get', 'pause', 'get', 'resume'])
      expect(f.h.stub.calls.pauseCalls).toHaveLength(1)
      expect(f.h.stub.calls.resumeCalls).toEqual([{ instance_id: `cscb_${f.key}`, delivery: 'busy_send', send_mode: 'steer_turn' }])
    } finally { await done(f) }
  })

  test.each(waitingSwitches)('startup preserves non-success for $rowAgent recovery; independent death applies the configured $agent', async ({ agent, rowAgent, template, line }) => {
    const f = await coveredRun(agent, () => ({ agent: rowAgent }), { startup: true })
    try {
      const skipped = rowAgent === CODEX_PROFILE.agent
      expect(f.startup?.perPersona).toEqual([{ key: f.key, action: skipped ? 'profile-skipped' : 'reconnect-disabled' }])
      expect([f.startup?.notReconnected, f.startup?.succeeded, f.startup?.failed, f.startup?.retrying]).toEqual([1, 0, 0, 0])
      expect(f.h.errors.filter(text => text.includes('agent switch from'))).toEqual(skipped ? [] : [line])
      expect(f.h.notices.map(n => n.text)).toEqual(skipped ? [] : [waitingNotice])
      expect([f.h.stub.calls.pauseCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.killCalls]).toEqual([[], [], []])
      expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
      expect(f.h.stub.calls.spawnCalls[0]?.reuse_finished).toBeUndefined()
      expect(f.row()).toMatchObject({ state: 'waiting', session_id: 'covered-switch', agent: rowAgent })
      expect(f.life.coveredReconnectRun(f.key)).toBeUndefined()
      const deferredAfterSkip = f.life.deferred(f.key)
      f.h.script({ binaryVersion: COVERED_AD_VERSION,
        getFn: () => ({ ...f.row(), state: 'ended' }),
        spawnFn: params => { if (!params.reuse_finished) throw errInstanceIdCollision(); return cannedSpawnResult(params.instance_id) },
      })
      expect(await f.h.drive(f.h.launch(f.key))).toMatchObject({ key: f.key, action: 'spawned' })
      expect(f.h.stub.calls.resumeCalls).toEqual([])
      expect(f.h.stub.calls.spawnCalls.filter(p => p.reuse_finished).map(p => ({ instance_id: p.instance_id, agent: p.agent, template: p.template })))
        .toEqual([{ instance_id: `cscb_${f.key}`, agent, template }])
      expect(deferredAfterSkip).toBeUndefined()
    } finally { await done(f) }
  })

  test('matching Claude rows still pause once and resume the exact same session', async () => {
    const f = await coveredRun(CLAUDE_PROFILE.agent, () => ({ agent: CLAUDE_PROFILE.agent }))
    try {
      expect(f.result).toEqual({ outcome: 'ok' })
      expect(f.order).toEqual(['get', 'get', 'pause', 'get', 'resume'])
      expect(f.h.stub.calls.resumeCalls).toEqual([{ instance_id: `cscb_${f.key}`, delivery: 'busy_send', send_mode: 'steer_turn' }])
      expect([f.h.stub.calls.spawnCalls, switchAndUrlLines(f)]).toEqual([[], []])
    } finally { await done(f) }
  })

  test.each(['runtime', 'startup'].flatMap(entry => promptChanges.map(change => [entry, change] as const)))
  ('b.wnx: %s covered recovery retains both prompt files after %s changes', async (entry, change) => {
    const f = await coveredRun(CLAUDE_PROFILE.agent, () => ({ agent: CLAUDE_PROFILE.agent }), { startup: entry === 'startup', promptChange: change })
    try {
      const prompt = f.prompt!
      expect(prompt.resumeChecks()).toBe(1)
      expect(f.order).toEqual(entry === 'startup'
        ? ['spawn', 'get', 'get', 'get', 'pause', 'get', 'resume']
        : ['get', 'get', 'pause', 'get', 'resume'])
      expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: `cscb_${f.key}`, only_if_waiting: true }])
      expect(f.h.stub.calls.resumeCalls).toEqual([{ instance_id: `cscb_${f.key}`, delivery: 'busy_send', send_mode: 'steer_turn' }])
      expect([f.h.stub.calls.killCalls, f.h.stub.calls.sendKeysCalls, f.h.stub.calls.readPaneCalls]).toEqual([[], [], []])
      expect(f.row().session_id).toBe('covered-switch')
      if (entry === 'startup') {
        expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
        expect(f.h.stub.calls.spawnCalls[0]?.reuse_finished).toBeUndefined()
        expect(f.startup?.perPersona).toEqual([{ key: f.key, action: 'reconnected' }])
      } else {
        expect(f.result).toEqual({ outcome: 'ok' })
        expect(f.h.stub.calls.spawnCalls).toEqual([])
      }
      if (prompt.resumeFailures.length) throw prompt.resumeFailures[0]
      expect(prompt.retained()).toEqual([true, true])
      expect(prompt.preparations).toEqual(entry === 'startup' ? ['spawn'] : [])
    } finally { await done(f) }
  })

  test.each([...promptChanges])('b.wnx control: a genuine fresh Launch refreshes prompt files after %s changes', async change => {
    const f = await coveredRun(CLAUDE_PROFILE.agent, () => ({ agent: CLAUDE_PROFILE.agent }), { freshLaunch: true, promptChange: change })
    try {
      expect(f.startup?.perPersona).toEqual([{ key: f.key, action: 'spawned' }])
      expect(f.prompt!.refreshed()).toEqual([true, true])
      expect(f.prompt!.retained()[0]).toBe(false)
      expect(f.prompt!.preparations).toEqual(['spawn'])
      expect(f.h.stub.calls.spawnCalls).toHaveLength(1)
      expect(f.h.stub.calls.spawnCalls[0]?.reuse_finished).toBeUndefined()
      expect([f.h.stub.calls.pauseCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.killCalls, f.h.stub.calls.sendKeysCalls]).toEqual([[], [], [], []])
    } finally { await done(f) }
})


})

describe('Agent Delivery at the covered reconnect resume boundary', () => {
  test.each(['typed', 'busy_send', 'removed', 'refused'] as const)('a covered row keeps the covered path while the applied entry becomes %s during pause', async next => {
    const h = makeRecoveryHarness({ personas: [{ agent_delivery: 'busy_send' }, { agent_delivery: 'typed' }], harnessNow: true })
    const [key, peer] = h.keys as [string, string], original = personaOf(h, key)
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    h.script({ getFn: () => row, pauseFn: async () => { entered.resolve(); await release.promise; row = { ...row, state: 'ended' }; return {} } })
    _setDeliveryLifecycle(life)
    try {
      const work = reconnectMcpWithCause(key, latchRowStateRead('waiting'))
      await entered.promise
      h.config.personas = next === 'removed' ? h.config.personas.filter(p => p.key !== key) : h.config.personas.map(p => p.key !== key ? p
        : next === 'refused' ? refusedPersona(original) : { ...requireClaudePersona(original), agent_delivery: next })
      release.resolve()
      const result = await work
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: row.instance_id, only_if_waiting: true }])
      if (next === 'typed' || next === 'busy_send') {
        expect(result).toEqual({ outcome: 'ok' })
        expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: next, ...(next === 'busy_send' ? { send_mode: 'steer_turn' } : {}) }])
        for (const field of ['confirmed_delivery', 'confirm_from_transcripts']) expect(Object.hasOwn(h.stub.calls.resumeCalls[0]!, field)).toBe(false)
        if (next === 'typed') expect(Object.hasOwn(h.stub.calls.resumeCalls[0]!, 'send_mode')).toBe(false)
      } else {
        expect(result.outcome).toBe('transient')
        expect(h.stub.calls.resumeCalls).toEqual([])
      }
      expect(h.stub.calls.spawnCalls).toEqual([]); expect(h.stub.calls.killCalls).toEqual([])
      // Initial routing, pre-pause confirmation, then the observed end. A
      // refusal stops before the last read; the removed-key case still
      // observes the end but must retire its covered continuation without launch.
      expect(h.stub.calls.getCalls).toEqual(Array.from({ length: next === 'refused' ? 2 : 3 }, () => ({ instance_id: row.instance_id })))
      expect(getFailureCount(key)).toBe(0); expect(h.controller.isArmed(key)).toBe(false)
      expect(life.deferred(key)).toBeUndefined()
      h.script({})
      expect((await h.launch(peer)).action).toBe('spawned')
      assertNoLeak(h.captured())
    } finally { release.resolve(); await life.stop(); _setDeliveryLifecycle(undefined); h.cleanup() }
  })

  test.each([errDeliveryMissing, errDeliveryUnsupported])('%p hands a covered resume failure to one pending-only owner with a fixed-name diagnostic', async build => {
    const h = makeRecoveryHarness({ personas: [{ agent_delivery: 'typed' }], harnessNow: true, sessionRestartDelay: 0, healthCheckInterval: 0 })
    const key = h.keys[0]!
    let row = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    const name = build().errName, rejected = 'recognizable-rejected-delivery'
    const error = build('resume', `${rejected} ${sentinelInMessage('covered-launch')}`)
    Object.defineProperty(error, 'details', { get() { throw new Error('must not read rejected details') } })
    h.script({ getFn: () => row, statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { row = { ...row, state: 'pending', launch_started_at: new Date(h.clock.now()).toISOString() }; throw error },
    })
    _setDeliveryLifecycle(life)
    life.setReconnect(async k => { await reconnectMcpWithCause(k, latchRowStateRead('pending')) })
    try {
      expect(await reconnectMcpWithCause(key, latchRowStateRead('waiting'))).toEqual({ outcome: 'transient', retryDisabled: true })
      expect(h.stub.calls.resumeCalls).toEqual([{ instance_id: row.instance_id, delivery: 'typed' }])
      expect(getFailureCount(key)).toBe(1)
      expectPendingOnlyWatch(h, key)
      expect(life.coveredReconnectRun(key)).toBeUndefined(); expect(life.deferred(key)).toBeUndefined()
      expect(h.notices).toHaveLength(1); expect(h.notices[0]!.text).toContain(name)
      expect(h.errors.filter(line => line.includes('a counted launch failure'))).toHaveLength(1)
      expect(JSON.stringify([h.errors, h.notices, h.startupErrors()])).not.toContain(rejected)
      await h.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
      await retryNow(h, key)
      expect(h.stub.calls.resumeCalls).toHaveLength(1)
      expect(h.stub.calls.spawnCalls).toEqual([]); expect(h.stub.calls.killCalls).toEqual([]); expect(h.stub.calls.deleteCalls).toEqual([])
      expect(getFailureCount(key)).toBe(1)
      assertNoLeak(h.captured())
    } finally { await life.stop(); _setDeliveryLifecycle(undefined); h.cleanup() }
  })
})


describe('covered reconnect resume preparation', () => {
  function heldCoveredResume(cause: Parameters<typeof resumeRefusal>[0]) {
    const h = makeRecoveryHarness({ harnessNow: true, latchRecheck: true, resumeEnabled: true })
    const key = h.keys[0]!, refusal = resumeRefusal(cause)
    const original = personaRow(h, key, { state: 'waiting', busy_send: 'covered' })
    let row = original
    const life = createDeliveryLifecycle({ clock: h.clock })
    life.requestCoveredReconnect(key, 'first', row.session_id)
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    life.setReconnect(async k => { await adapter(k) })
    _setDeliveryLifecycle(life)
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    h.script({
      binaryVersion: COVERED_AD_VERSION, getFn: () => row, statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: async () => { entered.resolve(); await release.promise; throw refusal.error },
    })
    recordFailure(key)
    return {
      h, key, refusal, original, life, entered, release, get row() { return row },
      async cleanup() {
        release.resolve()
        await h.controller.whenRunSettled(key)
        await life.stop()
        _setDeliveryLifecycle(undefined)
        h.cleanup()
      },
    }
  }

  test('a full retry reports the covered post-pause refusal after a competing latch', async () => {
    const [cause] = RESUME_REFUSALS[0]
    const fixture = heldCoveredResume(cause)
    const { h, key, life, entered, release, original, refusal } = fixture
    try {
      observeRunningAgentRow(key, original)
      // Fire before the independent deferred reconnect can take this request.
      h.controller.runNow(key, { kind: UNAVAILABLE_RETRY_CAUSE_READ_ERROR }, 'covered reconnect')
      const settled = h.controller.whenRunSettled(key)
      await Promise.race([entered.promise, settled])
      expect(h.controller.view(key)).toMatchObject({ phase: 'running', mode: UNAVAILABLE_RETRY_MODE_FULL })
      const run = life.coveredReconnectRun(key)!
      expect(run.resumeAttempt).toBeDefined()
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: original.instance_id, only_if_waiting: true }])
      expect(fixture.row).toEqual({ ...original, state: 'ended' })
      const before = callCounts(h)
      // The recovery upgrade read precedes the adapter's own upgrade/status checks and the covered path.
      expect(before).toEqual({ statusCalls: 2, getCalls: 5, pauseCalls: 1, resumeCalls: 1 })
      h.latchSet.setLaunchStartNotRecorded(key, latchRowStateRead('pending'))
      expect(h.stops).toEqual([{ key, reason: UNAVAILABLE_RETRY_STOP_LATCHED }])
      expect(h.latchRecheck.isArmed(key)).toBe(true)
      expect(h.episodeNotices).toEqual([{ key, text: launchStartNotRecordedNoticeText(key) }])
      release.resolve()
      await settled
      expectResumeHeld(h, key, cause, refusal, 1, 1)
      expect(run.resumeAttempt).toBeUndefined()
      expect(run.resumePending).toBe(false)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.coveredReconnect(key)).toBeUndefined()
      expect(life.deferred(key)).toBeUndefined()
      expect(h.clock.pendingCount()).toBe(0)
      await h.advance(3 * Math.max(COVERED_RECONNECT_RECONCILE_MS, LATCH_RECHECK_INTERVAL_MS, UNAVAILABLE_RETRY_CEILING_S * 1000))
      expect(callCounts(h)).toEqual(before)
      expect(h.attempts).toHaveLength(1)
      expect(h.clock.pendingCount()).toBe(0)
      expectResumeHeld(h, key, cause, refusal, 1, 1)
    } finally {
      await fixture.cleanup()
    }
  })

  test.each(RESUME_REFUSALS.flatMap(([cause]) =>
    (['same', 'newer request', 'retired run', 'cancelled', 'replaced attempt', 'forgotten', 'stopped'] as const)
      .map(change => [cause, change] as const),
  ))('%s at dispatch with %s respects run and caller ownership', async (cause, change) => {
    const fixture = heldCoveredResume(cause)
    const { h, key, refusal, original, life, entered, release } = fixture
    let current = true
    try {
      const work = runWithOwnRowRecoveryScope(key, { owner: {}, goes: () => current },
        () => reconnectMcpWithCause(key, latchRowStateRead('waiting')))
      await Promise.race([entered.promise, work])
      const before = callCounts(h)
      expect(before).toEqual({ getCalls: 3, pauseCalls: 1, resumeCalls: 1 })
      expect(h.stub.calls.pauseCalls).toEqual([{ instance_id: original.instance_id, only_if_waiting: true }])
      const run = life.coveredReconnectRun(key)!
      expect(run.resumeAttempt).toBeDefined()
      let newer: CoveredReconnectRequest | undefined, replacement: CoveredReconnectRun | undefined
      if (change === 'newer request') {
        life.requestCoveredReconnect(key, 'second', fixture.row.session_id)
        newer = life.coveredReconnect(key)
        expect(newer?.identity).toBe('second')
      }
      if (change === 'retired run') {
        life.finishCoveredReconnectRun(key, run)
        replacement = life.beginCoveredReconnect(key, fixture.row.session_id)
        expect(replacement).not.toBe(run)
      }
      if (change === 'cancelled') current = false
      if (change === 'replaced attempt') run.resumeAttempt = { ...run.resumeAttempt! }
      if (change === 'forgotten') { life.forget(key); life.activate(key) }
      if (change === 'stopped') await life.stop()
      const attempt = run.resumeAttempt
      release.resolve()
      const answer = await work
      if (change === 'same' || change === 'newer request') {
        expect(answer).toEqual({ outcome: 'transient', retryDisabled: true, latched: true })
        expect(run.resumeAttempt).toBeUndefined()
        expect(run.resumePending).toBe(false)
        expect(life.coveredReconnectRun(key)).toBeUndefined()
        expect(life.deferred(key)).toBeUndefined()
        await h.advance(3 * COVERED_RECONNECT_RECONCILE_MS)
        expect(life.coveredReconnect(key)).toBe(newer)
        expectResumeHeld(h, key, cause, refusal, 1)
      } else {
        expect(run.resumeAttempt).toBe(attempt)
        if (replacement) expect(life.coveredReconnectRun(key)).toBe(replacement)
        // A newer owner may still have legitimate work. Once it also stops,
        // no late completion can recreate the old attempt or its deadline.
        await life.stop()
        await h.advance(3 * COVERED_RECONNECT_RECONCILE_MS)
        expect(h.clock.pendingCount()).toBe(0)
        expect(h.latch.isLatched(key)).toBe(false)
        expect(h.episodeNotices).toEqual([])
        expect(getFailureCount(key)).toBe(1)
      }
      expect(fixture.row).toEqual({ ...original, state: 'ended' })
      expect(callCounts(h)).toEqual(before)
      expectPrivateResume(h, refusal, answer)
    } finally {
      await fixture.cleanup()
    }
  })

  // The inner reconnect returns before the outer caller claims the refusal.
  test.each(RESUME_REFUSALS.flatMap(([cause]) =>
    (['before dispatch', 'new request', 'cancelled', 'replaced', 'forgotten'] as const)
      .map(change => [cause, change] as const),
  ))('%s checks ownership again at the claim boundary (%s)', async (cause, change) => {
    const run = createCoveredReconnect(), refusal = resumeRefusal(cause)
    let row = cannedGetResult({ instance_id: 'cscb_alpha', state: 'waiting', busy_send: 'covered' })
    const continuation: CoveredReconnectRun = { session: row.session_id, resumePending: false }
    let caller = true, request = true, take: (() => string | undefined) | undefined
    const calls: string[] = []
    const answer = await run({
      key: 'alpha', row, continuation, client: makeStubClient({ binaryVersion: COVERED_AD_VERSION }),
      ready: () => caller && request, current: () => caller && request, resumeCallerCurrent: () => caller,
      readRow: async () => {
        calls.push('get')
        if (change === 'before dispatch' && row.state === 'ended') request = false
        return row
      },
      pause: async () => { calls.push('pause'); row = { ...row, state: 'ended' } },
      resume: async () => { calls.push('resume'); throw refusal.error },
      onResumeRefused: claim => { take = claim }, log: assertNoLeak, notify: assertNoLeak,
    })
    expect(refusal.descriptionReads()).toEqual({ errDescription: 0, message: 0 })
    if (change === 'before dispatch') {
      expect(answer).toBe('deferred')
      expect(calls).toEqual(['get', 'pause', 'get'])
      expect(take).toBeUndefined()
      return
    }
    expect(answer).toBe('resume-refused')
    expect(calls).toEqual(['get', 'pause', 'get', 'resume'])
    if (change === 'new request') request = false
    if (change === 'cancelled') caller = false
    if (change === 'replaced') continuation.resumeAttempt = { ...continuation.resumeAttempt! }
    if (change === 'forgotten') run.forget('alpha')
    const attempt = continuation.resumeAttempt
    expect(take!()).toBe(change === 'new request' ? cause : undefined)
    expect(continuation.resumeAttempt).toBe(change === 'new request' ? undefined : attempt)
    expect(continuation.resumePending).toBe(change !== 'new request')
    expect(take!()).toBeUndefined()
  })
})

describe('b.rdy covered reconnect session-in-use refusal', () => {
  test.each(['timer', 'engine', 'cancel'] as const)('%s keeps a definite pending resume and conversation custody with one owner', async owner => {
    const f = await refusalHarness({ engine: owner !== 'timer' })
    const key = 'alpha', sessionId = SESSION_IN_USE_DIAGNOSTIC_MARKERS.session_id
    f.rows.set(key, { ...f.rows.get(key)!, session_id: sessionId })
    if (f.engine) f.engine.p(key).row.session_id = sessionId
    const original = structuredClone(f.rows.get(key)!)
    f.setCause(undefined)
    f.setResumeError(markedSessionInUse())
    const expectNoRefusalReporting = () => {
      expect(f.posts).toEqual([])
      expect(Object.values(f.notifier.allPosts()).flat()).toEqual([])
      expect(f.h.notices).toEqual([])
      expect(f.h.outageNotices).toEqual([])
      expect(f.h.episodeNotices).toEqual([])
      expect(f.h.lostMessageNotices).toEqual([])
      expect(f.h.startupErrors()).toEqual([])
      expect(f.count(key)).toBe(0)
      expect(f.open(key)).toBe(false)
      for (const episodes of [f.episodes, f.h.episodes]) for (const kind of PERSONA_EPISODE_KINDS) {
        expect(episodes.count(key, kind)).toBe(0)
        expect(episodes.isOpen(key, kind)).toBe(false)
      }
      expect(f.h.slowRecovery.count(key)).toBe(0)
      expect(f.h.slowRecovery.isOpen(key)).toBe(false)
      expect(f.h.unclassifiedErrorOpen(key)).toBe(false)
      expect(f.h.killFailureOpen(key)).toBe(false)
      expect(f.h.latch.isLatched(key)).toBe(false)
      // A silent-resume increment emits this diagnostic even below the
      // fallback threshold. Check the existing observation, not private maps.
      expect(f.h.errors.filter(line => line.includes('ended before reporting in'))).toEqual([])
      const diagnostics = JSON.stringify([f.h.lines, f.h.errors, f.posts, f.notifier.allPosts(), f.notifier.logs, f.h.startupErrors()])
      for (const marker of Object.values(SESSION_IN_USE_DIAGNOSTIC_MARKERS)) expect(diagnostics).not.toContain(marker)
    }
    if (f.engine) {
      await f.engine.accept('retained work')
      f.engine.engine.wake(key)
      await f.engine.tick(key)
    }
    const queued = structuredClone(f.engine?.queue.items(key) ?? [])
    if (f.engine) expect(queued).toHaveLength(1)
    expect(await f.run(key)).toEqual({ outcome: 'transient' })
    expect(f.h.stub.calls.pauseCalls).toEqual([{ instance_id: original.instance_id, only_if_waiting: true }])
    expect(f.h.stub.calls.resumeCalls).toEqual([{ instance_id: original.instance_id, delivery: 'busy_send', send_mode: 'steer_turn' }])
    const run = f.life.coveredReconnectRun(key)
    expect(run?.resumePending).toBe(true)
    expect(run?.resumeAttempt?.unknown).toBe(false)
    expect(run?.resumeAttempt?.reconcileBy).toBeUndefined()
    expect(f.life.deferred(key)).toBeDefined()
    expect(f.h.controller.isArmed(key)).toBe(false)
    expect(getFailureCount(key)).toBe(0)
    expect(f.rows.get(key)).toEqual({ ...original, state: 'ended' })
    if (f.engine) expect(f.engine.queue.items(key)).toEqual(queued)
    expect(f.h.stub.calls.spawnCalls).toEqual([])
    expect(f.h.stub.calls.killCalls).toEqual([])
    expect(f.h.stub.calls.deleteCalls).toEqual([])
    expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    expect(f.h.errors.some(line => line.includes('ErrSessionInUse') || line.includes('session-in-use'))).toBe(true)
    expectNoRefusalReporting()
    // Settle any incorrectly registered unreported launch against the same
    // ended row via the existing delivery observer. A refusal made no launch.
    applyDeliveryOwnRowRead(key, f.rows.get(key)!)
    expectNoRefusalReporting()
    f.setResumeError(undefined)
    if (owner === 'cancel') {
      f.life.forget(key)
      expect(f.life.coveredReconnectRun(key)).toBeUndefined()
      expect(f.life.deferred(key)).toBeUndefined()
      await f.advance(NOT_NOW_RETRY_MS[0] * 2)
      expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
      expect(f.engine!.queue.items(key)).toEqual(queued)
    } else {
      await f.advance(NOT_NOW_RETRY_MS[0] - 1)
      expect(f.h.stub.calls.resumeCalls).toHaveLength(1)
      await f.advance(1)
      expect(f.h.stub.calls.resumeCalls).toHaveLength(2)
      expect(f.life.coveredReconnectRun(key)).toBeUndefined()
      expect(f.life.deferred(key)).toBeUndefined()
      expect(f.rows.get(key)?.session_id).toBe(original.session_id)
      if (f.engine) expect(f.engine.queue.items(key)).toEqual(queued)
    }
    expect(f.h.stub.calls.pauseCalls).toHaveLength(1)
    expect(f.h.stub.calls.spawnCalls).toEqual([])
    expect(f.h.stub.calls.killCalls).toEqual([])
    expect(getFailureCount(key)).toBe(0)
    expectNoRefusalReporting()
  })
})
