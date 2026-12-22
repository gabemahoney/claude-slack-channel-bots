import { observeRunningAgentRow } from '../src/running-agent.ts'
import type { Client } from 'agent-director'
import { describeReportedAdFailure } from '../src/ad-error-class.ts'
import { _forceResumeForPersona } from '../src/session-manager.ts'
import { handoffAcceptedLine, handoffFailedLine, handoffNotAppliedLine } from '../src/handoff-outcome.ts'
import { errResumeFromMismatch } from './test-helpers/agent-director-stub.ts'
import { bindHandoff, expectHandoffLines } from './test-helpers/recovery-harness.ts'
import { expect, test } from 'bun:test'
import { getFailureCount } from '../src/backoff.ts'
import { MCP_SERVER_NAME } from '../src/config.ts'
import { latchRowStateRead } from '../src/conflict-latch.ts'
import { createDeliveryAdScope } from '../src/delivery-ad-scope.ts'
import { COVERED_RECONNECT_RECONCILE_MS, ENTER_DELAY_MS } from '../src/delivery-constants.ts'
import { DeliveryBudgetWait, DELIVERY_ROW_POLL_MS } from '../src/delivery-engine.ts'
import { createDeliveryLifecycle, NOT_NOW_RETRY_MS } from '../src/delivery-lifecycle.ts'
import { OwnRowSettleCancelled } from '../src/own-row-settle.ts'
import { registerSession, unregisterSession } from '../src/registry.ts'
import {
  applyDeliveryOwnRowRead, clearNotConnectedEpisodes, isLaunchInFlight,
  launchCallWindowOf, ownLaunchRecordOf, reconnectMcpWithCause,
  requestResumeConnectionRead, reuseSpawnForPersona, setDeliveryPersonaLookup,
  setSystemPromptPreparer, thisLaunchRowOf,
} from '../src/session-manager.ts'
import { _buildReconnectSessionAdapter, _setDeliveryLifecycle } from '../src/server.ts'
import {
  cannedSpawnResult, cannedStatusResult, errInstanceIdCollision, errJsonlNeverWritten,
} from './test-helpers/agent-director-stub.ts'
import { COVERED_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { makeInputHoldFixture } from './test-helpers/ad-input-holds.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { runInFakeHomeTestCase } from './test-helpers/fake-home-subprocess.ts'
import { makeSessionServer, makeTransport } from './test-helpers/persona-routing-harness.ts'
import { expectPendingOnlyWatch, installRecoverySubmissionInputServices, makeRecoveryHarness, personaOf, personaRow, retryNow, scriptTimedLaunch } from './test-helpers/recovery-harness.ts'

// A settled-promise spin can starve Bun's own timeout and fake-clock flush.
// Focused children took 150–200 ms on this host. Allow 5 s for server import,
// durable queue I/O and host load; the parent gets another 2 s to reap it.
const WATCHDOG_MS = 5_000
function regression<T extends { name: string }>(cases: readonly T[], body: (input: T) => Promise<void>) {
  test.each([...cases])('$name', async input => {
    const { name } = input
    await runInFakeHomeTestCase({ testPath: import.meta.path, name, timeoutMs: WATCHDOG_MS }, () => body(input))
  }, WATCHDOG_MS + 2_000)
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try { await run(); return undefined } catch (error) { return error }
}

regression((['budget', 'cancel'] as const).flatMap(kind => (['shared', 'covered', 'fallback'] as const).map(site =>
  ({ kind, site, name: `${site} resume deferred by ${kind} preserves the pending call's identity` }))), async ({ site, kind }) => {
  const scope = createDeliveryAdScope()
  const h = makeRecoveryHarness({ deliveryScope: scope, harnessNow: true })
  const key = h.keys[0]!, persona = personaOf(h, key)
  const life = createDeliveryLifecycle({ clock: h.clock })
  const first = bindHandoff(h, key)
  const error = errResumeFromMismatch(first.fromAgent)
  const refusal = handoffFailedLine(key, first, describeReportedAdFailure(error), 'adoption-refusal')
  const signal = kind === 'budget' ? new DeliveryBudgetWait(4321) : new OwnRowSettleCancelled()
  const staged = site === 'fallback'
  let row = personaRow(h, key, { busy_send: 'covered', state: 'waiting', session_id: 'staged-session' })
  let block = site === 'shared'
  const prepared: string[] = []
  const client = h.stub.client as unknown as Client
  const run = async () => site === 'shared' ? _forceResumeForPersona(persona, h.config)
    : reconnectMcpWithCause(key, latchRowStateRead('waiting'))
  try {
    _setDeliveryLifecycle(life)
    setSystemPromptPreparer(p => { prepared.push(p.key); return [] })
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (!staged && row.state === 'ended') block = true; return row },
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: params => {
        if (staged && params.resume_from) { block = true; throw error }
        return { instance_id: row.instance_id }
      },
    })
    const thrown = await caught(() => scope.run(key, client, () => { if (block) throw signal }, run))
    expect(thrown).toBe(signal)
    expect(h.stub.calls.resumeCalls).toHaveLength(staged ? 1 : 0)
    expect(prepared).toEqual([])
    expect(h.retiredKeys.handoffBinding(key)).toEqual(staged ? undefined : first)
    expectHandoffLines(h, ...(staged ? [refusal] : []))
    expect([h.notices, getFailureCount(key), h.controller.isArmed(key)]).toEqual([[], 0, false])
    const before = structuredClone(h.stub.calls)
    const newer = staged ? bindHandoff(h, key, 'later') : undefined
    const expired = !staged && kind === 'cancel'
    if (expired) await h.clock.advance(first.windowMs)
    expect(h.stub.calls).toEqual(before)
    let admissions = 0
    const result = await scope.run(key, client, () => { admissions++ }, run)
    assertNoLeak({ captured: h.captured(), result })
    if (site === 'shared') expect(result).toMatchObject({ called: true, result: { action: 'resumed' } })
    else expect(result).toEqual({ outcome: 'ok' })
    const calls = h.stub.calls
    expect(admissions).toBe(1 + calls.getCalls.length - before.getCalls.length)
    expect(calls.pauseCalls).toHaveLength(site === 'shared' ? 0 : 1)
    expect(calls.resumeCalls).toHaveLength(staged ? 2 : 1)
    expect(calls.resumeCalls.at(-1)).toEqual({ instance_id: row.instance_id, delivery: persona.agent_delivery, send_mode: 'steer_turn',
      ...(!staged && !expired ? { resume_from: first.fromAgent } : {}) })
    // Covered recovery preserves the prompt files through the fallback.
    expect(prepared).toEqual(site === 'shared' ? [key] : [])
    expect(h.retiredKeys.handoffBinding(key)).toEqual(newer)
    expectHandoffLines(h, staged ? refusal : expired ? handoffNotAppliedLine(key, first, 'past-window', h.clock.now())
      : handoffAcceptedLine(key, first))
  } finally {
    setSystemPromptPreparer(undefined)
    await life.stop(); _setDeliveryLifecycle(undefined)
    try { assertNoLeak(h.captured()) } finally { h.cleanup() }
  }
})

regression((['budget', 'cancel'] as const).map(kind => ({ kind, name: `same id reuse propagates ${kind} without an AD outcome` })), async ({ kind }) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, personas: [{}, {}], harnessNow: true })
    const [key, peer] = h.keys as [string, string]
    const signal = kind === 'budget' ? new DeliveryBudgetWait(4321) : new OwnRowSettleCancelled()
    const reuse = (k: string) => reuseSpawnForPersona(personaOf(h, k), h.config, { isStartup: false, lastRead: latchRowStateRead('ended') })
    try {
      // Admitted sibling is the control: the same path really dispatches once.
      expect(await scope.run(peer, h.stub.client as unknown as Client, () => {}, () => reuse(peer))).toEqual({ key: peer, action: 'spawned' })
      const before = structuredClone(h.stub.calls), errors = h.errors.length
      let visits = 0
      const thrown = await caught(() => scope.run(key, h.stub.client as unknown as Client, () => { visits++; throw signal }, () => reuse(key)))
      expect(thrown).toBe(signal)
      expect(visits).toBe(1)
      expect(h.stub.calls).toEqual(before)
      expect(h.errors.slice(errors)).toEqual([])
      expect(h.notices).toEqual([])
      expect(getFailureCount(key)).toBe(0)
      expect(h.controller.isArmed(key)).toBe(false)
      expect(h.unclassifiedErrorOpen(key)).toBe(false)
      expect(isLaunchInFlight(key)).toBe(false)
    } finally { try { assertNoLeak(h.captured()) } finally { h.cleanup() } }
})

regression((['absent', 'pending launch'] as const).map(prior => ({ prior, name: `hook rejected launch preserves ${prior} bookkeeping and skips preparation` })), async ({ prior }) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, harnessNow: true })
    const key = h.keys[0]!, persona = personaOf(h, key)
    const life = createDeliveryLifecycle({ clock: h.clock })
    const reuse = () => reuseSpawnForPersona(persona, h.config, { isStartup: false, lastRead: latchRowStateRead('ended') })
    try {
      if (prior === 'pending launch') {
        scriptTimedLaunch(h, key, { reuse: true })
        // Direct reuse reports the native timeout as failed; its caller owns
        // any retry. The authoritative pending read seeds both launch records.
        expect(await reuse()).toMatchObject({ action: 'failed' })
        expect(thisLaunchRowOf(key)).toBeDefined()
        expect(ownLaunchRecordOf(key)).toBeDefined()
        h.controller.stopAll('seed complete')
      }
      const window = launchCallWindowOf(key), own = ownLaunchRecordOf(key), row = thisLaunchRowOf(key)
      _setDeliveryLifecycle(life)
      life.forget(key)
      const prepared: string[] = [], observed: unknown[] = []
      setSystemPromptPreparer(p => { prepared.push(p.key); return [] })
      life.setLaunchObserver((...args) => observed.push(args))
      const calls = structuredClone(h.stub.calls), errors = h.errors.length
      const signal = new DeliveryBudgetWait(4321)
      const thrown = await caught(() => scope.run(key, h.stub.client as unknown as Client, () => { throw signal }, reuse))
      expect({ prepared, active: life.active(key), window: launchCallWindowOf(key), own: ownLaunchRecordOf(key), row: thisLaunchRowOf(key) })
        .toEqual({ prepared: [], active: false, window, own, row })
      expect(thrown).toBe(signal)
      expect(observed).toEqual([])
      expect(h.stub.calls).toEqual(calls)
      expect(h.errors.slice(errors)).toEqual([])
      expect(getFailureCount(key)).toBe(0)
    } finally {
      setSystemPromptPreparer(undefined)
      await life.stop(); _setDeliveryLifecycle(undefined)
      try { assertNoLeak(h.captured()) } finally { h.cleanup() }
    }
})

regression([{ name: 'hook rejected reuse keeps the prior resume connection observation' }], async () => {
  const scope = createDeliveryAdScope()
  const h = makeRecoveryHarness({ deliveryScope: scope, harnessNow: true })
  const key = h.keys[0]!
  let row = personaRow(h, key, { state: 'ended', session_id: 'prior-resume' })
  h.script({ spawnFn: () => { throw errInstanceIdCollision() }, getFn: () => row,
    resumeFn: () => { row = { ...row, state: 'pending', launch_started_at: new Date(h.clock.now()).toISOString() }; return { instance_id: row.instance_id } },
  })
  try {
    expect(await h.launch(key)).toEqual({ key, action: 'resumed' })
    const signal = new DeliveryBudgetWait(4321)
    const thrown = await caught(() => scope.run(key, h.stub.client as unknown as Client, () => { throw signal },
      () => reuseSpawnForPersona(personaOf(h, key), h.config, { isStartup: false, lastRead: latchRowStateRead('ended') })))
    const reads = h.stub.calls.getCalls.length
    requestResumeConnectionRead(key)
    await h.clock.flush()
    expect(h.stub.calls.getCalls.length - reads).toBe(1)
    expect(thrown).toBe(signal)
    expect(h.stub.calls.resumeCalls).toHaveLength(1)
    expect(h.reuseSpawns()).toEqual([])
  } finally { try { assertNoLeak(h.captured()) } finally { h.cleanup() } }
})

// Force only the selected local boundary. The engine still installs its real
// reconnect callback, catches the signal and owns all subsequent scheduling.
regression((['reuse', 'resume'] as const).map(stage => ({ stage, name: `covered ${stage} budget wait keeps its phase until one retry completes` })), async ({ stage }) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, personas: [{}, {}, {}], sessionRestartDelay: 0, healthCheckInterval: 0, harnessNow: true })
    const [key, peer, empty] = h.keys as [string, string, string]
    const persona = personaOf(h, key)
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'budget-conversation', transcript_status: stage === 'reuse' ? 'never_written' : 'present' })
    const delayMs = 4321, signal = new DeliveryBudgetWait(delayMs)
    let blocked = false, rejected = false, blockedAt = -1
    let runAtHook: ReturnType<ReturnType<typeof createDeliveryLifecycle>['coveredReconnectRun']>
    let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
    let session = registerSession(persona.working_directory, key, makeTransport('before-budget'), makeSessionServer([]))
    const adapter = _buildReconnectSessionAdapter(k => personaOf(h, k))
    const launchTimes: number[] = []
    const connect = () => {
      row = { ...row, state: 'waiting', busy_send: 'not_covered', session_id: stage === 'reuse' ? 'new-budget-conversation' : row.session_id, transcript_status: 'present', jsonl_path: engine!.p(key).path, launch_started_at: new Date(h.clock.now()).toISOString() }
      Object.assign(engine!.p(key).row, row)
      session = registerSession(persona.working_directory, key, makeTransport('after-budget'), makeSessionServer([]))
      engine!.p(key).connected = true
    }
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (stage === 'resume' && row.state === 'ended' && !rejected) blocked = true; return row },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; session.connected = false; engine!.p(key).connected = false; return {} },
      resumeFn: () => {
        if (stage === 'reuse') { blocked = true; throw errJsonlNeverWritten() }
        launchTimes.push(h.clock.now()); connect(); return { instance_id: row.instance_id }
      },
      spawnFn: params => {
        expect(params.reuse_finished).toBe(true); expect(params.instance_id).toBe(row.instance_id)
        launchTimes.push(h.clock.now()); connect(); return cannedSpawnResult(row.instance_id)
      },
      sendKeysFn: params => engine!.client(key).sendKeys(params),
    })
    try {
      engine = await makeEngineHarness({ keys: [key, peer, empty], clock: h.clock,
        clientFor: async k => k === key ? h.stub.client : engine!.client(k), onRow: applyDeliveryOwnRowRead,
        reconnect: (k, client, beforeCall) => scope.run(k, client as unknown as Client, () => {
          if (blocked && !rejected) {
            rejected = true; blockedAt = h.clock.now(); runAtHook = engine!.lifecycle.coveredReconnectRun(key)
            throw signal
          }
          beforeCall()
        }, async () => { await adapter(k) }),
      })
      const life = engine.lifecycle
      _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
      Object.assign(engine.p(peer).row, personaRow(h, peer, { jsonl_path: engine.p(peer).path, transcript_status: 'present' }))
      observeRunningAgentRow(key, row)
      engine.p(key).connected = false; session.connected = false
      await engine.accept('target queued before reconnect', key)
      life.requestCoveredReconnect(key, 'budget-request', row.session_id)
      const request = life.coveredReconnect(key)
      await h.clock.advance(NOT_NOW_RETRY_MS[0])
      expect(rejected).toBe(true)
      expect(life.coveredReconnectRun(key)).toBe(runAtHook)
      expect(life.coveredReconnect(key)).toBe(request)
      expect(runAtHook).toMatchObject({ resumePending: true })
      if (stage === 'reuse') expect(runAtHook?.resumeRefused).toBeDefined()
      else expect(runAtHook?.resumeAttempt).toBeUndefined()
      expect(life.owner(key)).toBe('free')
      expect(isLaunchInFlight(key)).toBe(false)
      expect(getFailureCount(key)).toBe(0)
      expect(h.controller.isArmed(key)).toBe(false)
      expect(engine.errors).toEqual([])
      expect(h.errors.filter(line => /DeliveryBudgetWait|refused for|ended in UNAVAILABLE|recovery unconfirmed/.test(line))).toEqual([])
      const calls = structuredClone(h.stub.calls)
      // A healthy peer delivers while the target waits; the empty peer stays silent.
      await engine.accept('healthy peer work', peer); await engine.tick(peer)
      await h.clock.advanceTo(blockedAt + delayMs - 1)
      expect(h.stub.calls).toEqual(calls)
      expect(launchTimes).toEqual([])
      await h.clock.advance(1)
      expect(launchTimes).toEqual([blockedAt + delayMs])
      expect(h.stub.calls.pauseCalls).toHaveLength(1)
      expect(h.stub.calls.resumeCalls).toHaveLength(1)
      expect(h.reuseSpawns()).toHaveLength(stage === 'reuse' ? 1 : 0)
      expect(life.coveredReconnectRun(key)).toBeUndefined()
      expect(life.coveredReconnect(key)).toBeUndefined()
      expect(life.deferred(key)).toBeUndefined()
      await engine.tick(key)
      for (let step = 0; step < 40 && (engine.queue.openCount(peer) || engine.queue.openCount(key)); step++) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(engine.queue.openCount(peer)).toBe(0)
      expect(engine.queue.openCount(key)).toBe(0)
      expect(engine.events.filter(e => e.type === 'item-delivered').map(e => e.key).sort()).toEqual([key, peer].sort())
      expect(engine.calls.filter(c => c.key === empty)).toEqual([])
      if (stage === 'reuse') {
        // Successful reuse arms the ordinary pending-only watch. This fixture
        // registers MCP directly, so let that watch confirm the live row once
        // before measuring idle silence; no launch or other call is permitted.
        expectPendingOnlyWatch(h, key)
        const watched = structuredClone(h.stub.calls)
        watched.statusCalls.push({ instance_id: row.instance_id })
        await retryNow(h, key)
        expect(h.stub.calls).toEqual(watched)
      }
      expect(h.controller.isArmed(key)).toBe(false)
      const after = structuredClone(h.stub.calls)
      await h.clock.advance(COVERED_RECONNECT_RECONCILE_MS * 2)
      expect(h.stub.calls).toEqual(after)
      expect(h.notices).toEqual([])
      expect(engine.errors).toEqual([])
    } finally {
      try { assertNoLeak([h.captured(), engine?.errors, engine?.events, ...(engine ? [writtenFile(engine.root)] : [])]) }
      finally {
        await engine?.cleanup(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
        unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
      }
    }
})

regression((['reuse', 'resume'] as const).flatMap(stage => (['retained', 'forgotten', 'replaced'] as const).map(owner => ({ stage, owner, name: `covered ${stage} cancellation preserves ${owner} lifecycle ownership` }))), async ({ stage, owner }) => {
    const scope = createDeliveryAdScope()
    const h = makeRecoveryHarness({ deliveryScope: scope, harnessNow: true, sessionRestartDelay: 0, healthCheckInterval: 0 })
    const key = h.keys[0]!
    let row = personaRow(h, key, { busy_send: 'covered', session_id: 'cancel-conversation', transcript_status: 'never_written' })
    const life = createDeliveryLifecycle({ clock: h.clock })
    let cancel = false, rejected = false
    const signal = new OwnRowSettleCancelled()
    h.script({ binaryVersion: COVERED_AD_VERSION,
      getFn: () => { if (stage === 'resume' && row.state === 'ended') cancel = true; return row },
      statusFn: () => cannedStatusResult({ state: row.state }),
      pauseFn: () => { row = { ...row, state: 'ended' }; return {} },
      resumeFn: () => { cancel = true; throw errJsonlNeverWritten() },
    })
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    life.requestCoveredReconnect(key, 'cancel-request', row.session_id)
    const request = life.coveredReconnect(key)
    let acceptedRun: ReturnType<typeof life.coveredReconnectRun>
    let newerRequest: ReturnType<typeof life.coveredReconnect>, newerRun: ReturnType<typeof life.coveredReconnectRun>
    try {
      const thrown = await caught(() => scope.run(key, h.stub.client as unknown as Client, () => {
        if (!cancel) return
        rejected = true; acceptedRun = life.coveredReconnectRun(key)
        if (owner !== 'retained') life.forget(key)
        if (owner === 'replaced') {
          // A new accepted owner already exists when the old catch/finally
          // unwinds. Its identity and retry must survive that stale cleanup.
          life.activate(key)
          life.requestCoveredReconnect(key, 'new-owner', row.session_id)
          newerRequest = life.coveredReconnect(key); newerRun = life.beginCoveredReconnect(key, row.session_id)
        }
        throw signal
      }, () => reconnectMcpWithCause(key, latchRowStateRead('waiting'))))
      expect(rejected).toBe(true)
      expect(thrown).toBe(signal)
      expect(life.owner(key)).toBe('free')
      expect(isLaunchInFlight(key)).toBe(false)
      expect(life.active(key)).toBe(owner !== 'forgotten')
      expect(life.coveredReconnectRun(key)).toBe(owner === 'retained' ? acceptedRun : newerRun)
      expect(life.coveredReconnect(key)).toBe(owner === 'retained' ? request : newerRequest)
      if (owner === 'retained' && stage === 'resume') expect(acceptedRun?.resumeAttempt).toBeUndefined()
      expect(h.stub.calls.resumeCalls).toHaveLength(stage === 'reuse' ? 1 : 0)
      expect(h.reuseSpawns()).toEqual([])
      expect(h.errors.filter(line => /OwnRowSettleCancelled|refused for|ended in UNAVAILABLE|recovery unconfirmed/.test(line))).toEqual([])
      expect(h.notices).toEqual([])
      expect(getFailureCount(key)).toBe(0)
      expect(h.controller.isArmed(key)).toBe(false)
      if (owner !== 'replaced') {
        life.forget(key); life.activate(key)
        life.requestCoveredReconnect(key, 'new-owner', row.session_id)
        newerRequest = life.coveredReconnect(key); newerRun = life.beginCoveredReconnect(key, row.session_id)
      }
      const calls = structuredClone(h.stub.calls)
      await h.clock.advance(COVERED_RECONNECT_RECONCILE_MS * 2)
      expect(life.coveredReconnect(key)).toBe(newerRequest)
      expect(life.coveredReconnectRun(key)).toBe(newerRun)
      expect(h.stub.calls).toEqual(calls)
    } finally {
      await life.stop(); _setDeliveryLifecycle(undefined); setDeliveryPersonaLookup(() => undefined)
      clearNotConnectedEpisodes()
      try { assertNoLeak(h.captured()) } finally { h.cleanup() }
    }
})

// CR1: keep the four actual Typed call boundaries distinct, with just the
// two local signals at each; scheduler-entry/delay permutations live in B.
const typedBoundaries = ['before text get', 'text dispatch', 'before Enter get', 'Enter dispatch'] as const
regression(typedBoundaries.flatMap(boundary => (['budget', 'cancel'] as const).map(kind => ({
  boundary, kind, name: `Typed reconnect propagates ${kind} at ${boundary}`,
}))), async ({ boundary, kind }) => {
  const scope = createDeliveryAdScope()
  const h = makeRecoveryHarness({ deliveryScope: scope, personas: [{ agent_delivery: 'typed' }], harnessNow: true, sessionRestartDelay: 0, healthCheckInterval: 0 })
  const key = h.keys[0]!, persona = personaOf(h, key)
  const row = personaRow(h, key, { busy_send: 'not_covered', transcript_status: 'present' })
  row.labels = { ...row.labels, tag_prompt: '1' }
  const disk = await makeInputHoldFixture(h.stateDir, h.clock.now)
  disk.store.load(key)
  const resetInput = await installRecoverySubmissionInputServices(h, disk.store)
  const delayMs = 4321, signal = kind === 'budget' ? new DeliveryBudgetWait(delayMs) : new OwnRowSettleCancelled()
  const acceptedDraft = boundary === 'before Enter get' || boundary === 'Enter dispatch'
  const escaped: unknown[] = [], attempts: number[] = []
  const native: Array<{ verb: 'get' | 'text' | 'Enter'; at: number }> = []
  let nextBoundary: typeof typedBoundaries[number] | undefined
  let reads = 0, textAccepted = false, rejected = false, blockedAt = -1
  let callsAtHook: typeof h.stub.calls | undefined
  let draftAtHook: ReturnType<ReturnType<typeof createDeliveryLifecycle>['reconnectInput']>
  let engine: Awaited<ReturnType<typeof makeEngineHarness>> | undefined
  const priorConnection = registerSession(persona.working_directory, key, makeTransport('typed-before-local-signal'), makeSessionServer([]))
  priorConnection.connected = false
  let connected = priorConnection
  h.script({
    getFn: () => {
      native.push({ verb: 'get', at: h.clock.now() })
      // Native answers arm the next boundary without replacing the shared
      // reader, outage wrapper, or the production engine's budget callback.
      nextBoundary = ++reads === 1 ? 'before text get' : textAccepted ? 'Enter dispatch' : 'text dispatch'
      return row
    },
    sendKeysFn: params => {
      if (params.no_enter) {
        expect(params.text).toBe(`/mcp reconnect ${MCP_SERVER_NAME}`)
        native.push({ verb: 'text', at: h.clock.now() })
        textAccepted = true; nextBoundary = 'before Enter get'
      } else {
        expect(params.key).toBe('Enter')
        native.push({ verb: 'Enter', at: h.clock.now() })
        connected = registerSession(persona.working_directory, key, makeTransport('typed-after-local-signal'), makeSessionServer([]))
        engine!.p(key).connected = true
      }
      return {}
    },
  })
  try {
    engine = await makeEngineHarness({ keys: [key], clock: h.clock, clientFor: async () => h.stub.client,
      onRow: applyDeliveryOwnRowRead,
      reconnect: async (k, client, beforeCall) => {
        attempts.push(h.clock.now()); reads = 0; nextBoundary = undefined
        try {
          await scope.run(k, client as unknown as Client, () => {
            if (!rejected && nextBoundary === boundary) {
              rejected = true; blockedAt = h.clock.now()
              callsAtHook = structuredClone(h.stub.calls)
              draftAtHook = engine!.lifecycle.reconnectInput(key)
              throw signal
            }
            beforeCall()
          }, async () => { await reconnectMcpWithCause(k, latchRowStateRead('waiting')) })
        } catch (error) {
          // Transparent observation immediately before the real engine catch:
          // require the same object, then leave scheduling to production.
          escaped.push(error)
          throw error
        }
      },
    })
    const life = engine.lifecycle
    _setDeliveryLifecycle(life); setDeliveryPersonaLookup(k => personaOf(h, k), () => h.config)
    row.jsonl_path = engine.p(key).path
    Object.assign(engine.p(key).row, row)
    observeRunningAgentRow(key, row)
    engine.p(key).connected = false
    life.defer(key)
    await h.clock.advance(NOT_NOW_RETRY_MS[0])
    if (acceptedDraft) await h.clock.advance(ENTER_DELAY_MS)
    expect(rejected).toBe(true)
    if (!callsAtHook) throw new Error('Typed boundary did not capture its native calls')
    expect(native.map(call => call.verb)).toEqual([
      'get', ...(boundary === 'before text get' ? [] : ['get'] as const),
      ...(acceptedDraft ? ['text'] as const : []), ...(boundary === 'Enter dispatch' ? ['get'] as const : []),
    ])
    expect(attempts).toEqual([NOT_NOW_RETRY_MS[0]])
    expect(escaped[0]).toBe(signal)
    expect(escaped).toHaveLength(1)
    expect(h.stub.calls).toEqual(callsAtHook)
    expect(life.owner(key)).toBe('free')
    expect(life.inputHeld(key)).toBe(false)
    expect(life.reconnectInput(key)).toBe(acceptedDraft ? draftAtHook : undefined)
    if (acceptedDraft) {
      expect(draftAtHook).toMatchObject({ session: row.session_id, launchStartedAt: row.launch_started_at })
      const saved = disk.store.get(key)
      expect(saved.kind).toBe('record')
      if (saved.kind !== 'record') throw new Error('accepted text draft was discarded')
      expect(saved.record.binding).toMatchObject({ instanceId: row.instance_id, sessionId: row.session_id })
      expect(boundary === 'before Enter get' ? ['text-ready'] : ['text-ready', 'enter-intent']).toContain(saved.record.step)
      expect(saved.record.outcome).toBeNull()
    } else expect(disk.store.get(key)).toEqual({ kind: 'clear' })
    expect(native.filter(call => call.verb === 'text')).toHaveLength(acceptedDraft ? 1 : 0)
    expect(native.filter(call => call.verb === 'Enter')).toHaveLength(0)
    expect(h.errors.filter(line => /UNAVAILABLE|DeliveryBudgetWait|OwnRowSettleCancelled|refused/.test(line))).toEqual([])
    expect(engine.errors).toEqual([])
    expect(h.notices).toEqual([])
    expect(getFailureCount(key)).toBe(0)
    expect(h.controller.isArmed(key)).toBe(false)
    if (kind === 'budget') {
      const due = blockedAt + delayMs
      expect(h.clock.pending().map(timer => timer.dueAt)).toEqual([due])
      await h.clock.advanceTo(due - 1)
      await life.retryReconnect(key)
      expect(attempts).toEqual([NOT_NOW_RETRY_MS[0]])
      expect(h.stub.calls).toEqual(callsAtHook)
      await h.clock.advance(1)
      expect(attempts).toEqual([NOT_NOW_RETRY_MS[0], due])
      await h.clock.advance(ENTER_DELAY_MS)
      expect(native.filter(call => call.verb === 'text')).toEqual([{ verb: 'text', at: acceptedDraft ? NOT_NOW_RETRY_MS[0] : due }])
      expect(native.filter(call => call.verb === 'Enter')).toEqual([{ verb: 'Enter', at: acceptedDraft ? due : due + ENTER_DELAY_MS }])
      expect(connected).not.toBe(priorConnection)
      expect(connected.connected).toBe(true)
      expect(life.reconnectInput(key)).toBeUndefined()
      expect(disk.store.get(key)).toEqual({ kind: 'clear' })
      expect(life.deferred(key)).toBeUndefined()
    } else {
      // Cancellation has no delayMs. A still-current accepted retry owner
      // keeps its original deadline, with no additional timer or delay reset.
      expect(h.clock.pending().map(timer => timer.dueAt)).toEqual([NOT_NOW_RETRY_MS[0] * 2])
      life.forget(key)
    }
    expect(life.owner(key)).toBe('free')
    expect(h.stub.calls.pauseCalls).toHaveLength(0)
    expect(h.stub.calls.resumeCalls).toHaveLength(0)
    expect(h.stub.calls.spawnCalls).toHaveLength(0)
    expect(h.clock.pending()).toEqual([])
    const idle = structuredClone(h.stub.calls)
    await h.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
    expect(h.stub.calls).toEqual(idle)
    expect(h.errors.filter(line => /UNAVAILABLE|DeliveryBudgetWait|OwnRowSettleCancelled|refused/.test(line))).toEqual([])
    expect(engine.errors).toEqual([])
    expect(h.notices).toEqual([])
  } finally {
    try { assertNoLeak([h.captured(), escaped, engine?.events, engine?.errors]) }
    finally {
      resetInput(); await engine?.cleanup(); _setDeliveryLifecycle(undefined)
      setDeliveryPersonaLookup(() => undefined); unregisterSession(key); clearNotConnectedEpisodes(); h.cleanup()
    }
  }
})
