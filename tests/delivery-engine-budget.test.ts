/** The production executor at its per-persona call budget (N3): a key step
 * spends its fresh reads only when the budget also covers its key, and typed
 * text keeps its lease through a budget wait until its Enter. Every timestamp
 * is the injected fake clock's; disk steps settle before virtual time moves. */
import { expectRejection } from './test-helpers/promise-assertions.ts'
import { afterEach, expect, test } from 'bun:test'
import type { SendKeysParams } from 'agent-director'
import { createDeliveryCallBudget, DELIVERY_MAX_AD_CALLS_PER_S, DeliveryBudgetWait, ENTER_DELAY_MS, RECEIPT_WAIT_MS, DELIVERY_ROW_POLL_MS } from '../src/delivery-engine.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { durableIo } from './test-helpers/durable-io.ts'
import { type FakeClock, createFakeClock } from './test-helpers/fake-clock.ts'
import { observeRunningAgentRow, runningAgentOf } from '../src/running-agent.ts'
import { cancelOwnRowSettles, OwnRowSettleCancelled, qualifyOwnRowRead } from '../src/own-row-settle.ts'
import { makeCoveredAdSim } from './test-helpers/covered-ad-sim.ts'
import { makeBusyHarness } from './test-helpers/busy-send.ts'
import { cannedBusyResult, cannedDeliveryLookup, errTmuxUnresponsive, errCallTimeout } from './test-helpers/agent-director-stub.ts'
import { buildCoveredOrderBreakLog, COVERED_DELIVERY_RETRY_MS } from '../src/covered-delivery.ts'
import * as deliveryConstants from '../src/delivery-constants.ts'
import { runInFakeHomeTestCase } from './test-helpers/fake-home-subprocess.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

const harnesses: EngineHarness[] = []
afterEach(async () => { for (const h of harnesses.splice(0).reverse()) await h.cleanup() })
async function harness(options: Parameters<typeof makeEngineHarness>[0] = {}) { const h = await makeEngineHarness(options); harnesses.push(h); return h }

const WINDOW_MS = 10000, LIMIT = DELIVERY_MAX_AD_CALLS_PER_S * 10

// A reconnect regression can spin in clock.flush() or hang engine.stop(),
// starving Bun's timeout. Bound the entire selected case, including cleanup,
// in another process. These focused children take under a second on this box;
// five seconds allows for process startup and disk contention.
const RECONNECT_WATCHDOG_MS = 5_000

type ReconnectEntry = 'lifecycle-timer' | 'queued-engine'
async function reconnectBudgetHarness(entry: ReconnectEntry, waits: number[], cancel = false) {
  const attempts: { key: string; at: number }[] = [], rejected: unknown[] = [], infos: string[] = []
  let h!: EngineHarness, forgotten: Promise<void> | undefined
  h = await makeEngineHarness({ keys: ['alpha', 'beta', 'quiet'],
    onInfo: (_key, message) => infos.push(message),
    reconnect: async (key, _client, beforeCall) => {
      attempts.push({ key, at: h.clock.now() })
      beforeCall()
      // The downstream scope/adapter propagates this real local signal. Keep
      // its producer independent of the scheduling consumer under test.
      const delay = waits[attempts.length - 1]
      if (delay !== undefined) throw new DeliveryBudgetWait(delay)
      if (cancel) {
        forgotten = h.engine.forget(key)
        throw new OwnRowSettleCancelled()
      }
      h.p(key).connected = true
      h.lifecycle.clearDeferred(key)
    },
  })
  // Record rejection at the lifecycle's generic timer-error boundary without
  // replacing the production callback installed by createDeliveryEngines.
  const retry = h.lifecycle.retryReconnect
  h.lifecycle.retryReconnect = async key => {
    try { await retry(key) } catch (error) { rejected.push(error); throw error }
  }
  observeRunningAgentRow('alpha', h.p().row)
  h.p().connected = false
  h.lifecycle.defer('alpha')
  if (entry === 'queued-engine') { await h.accept('held for reconnect'); await h.tick() }
  return { h, attempts, rejected, infos, forgotten: () => forgotten,
    async cleanup() {
      try { await h.cleanup() } finally {
        expect(h.clock.pending()).toEqual([])
        assertNoLeak([infos, rejected, h.errors, h.calls, h.events])
      }
    },
  }
}

const ordinaryReconnectMs = deliveryConstants.NOT_NOW_RETRY_MS[0]
test.each([
  ['lifecycle-timer', 'short', ordinaryReconnectMs / 2],
  ['lifecycle-timer', 'long', ordinaryReconnectMs * 2 + 321],
  ['queued-engine', 'short', ordinaryReconnectMs / 2],
  ['queued-engine', 'long', ordinaryReconnectMs * 2 + 321],
] as const)('b.tz7 %s reconnect uses %s budget delay %i', async (entry, label, delayMs) => {
  const name = `b.tz7 ${entry} reconnect uses ${label} budget delay ${delayMs}`
  await runInFakeHomeTestCase({ testPath: import.meta.path, name, timeoutMs: RECONNECT_WATCHDOG_MS }, async () => {
    const secondDelay = label === 'short' ? ordinaryReconnectMs * 2 + 123 : ordinaryReconnectMs / 2
    const r = await reconnectBudgetHarness(entry, [delayMs, secondDelay]), { h, attempts } = r
    try {
      await h.clock.advance(ordinaryReconnectMs)
      expect(attempts).toEqual([{ key: 'alpha', at: ordinaryReconnectMs }])
      // An active sibling still delivers while alpha waits; quiet never calls
      // AD. Every advance has a fixed endpoint, with no run-until-idle loop.
      await h.accept('independent sibling', 'beta'); await h.tick('beta')
      await h.clock.advance(ENTER_DELAY_MS + DELIVERY_ROW_POLL_MS)
      expect(h.queue.openCount('beta')).toBe(0)
      expect(h.textCalls('beta').map(call => call.params.text)).toEqual(['independent sibling'])
      expect(h.calls.filter(call => call.key === 'quiet')).toEqual([])
      expect(h.clock.pending().map(timer => timer.dueAt)).toEqual([ordinaryReconnectMs + delayMs])
      await h.clock.advanceTo(ordinaryReconnectMs + delayMs - 1)
      // A competing retry owner cannot make the retained deferral due early.
      await h.lifecycle.retryReconnect('alpha')
      expect(attempts).toEqual([{ key: 'alpha', at: ordinaryReconnectMs }])
      await h.clock.advance(1)
      expect(attempts).toEqual([
        { key: 'alpha', at: ordinaryReconnectMs }, { key: 'alpha', at: ordinaryReconnectMs + delayMs },
      ])
      const finalDue = ordinaryReconnectMs + delayMs + secondDelay
      expect(h.clock.pending().map(timer => timer.dueAt)).toEqual([finalDue])
      await h.clock.advanceTo(finalDue - 1)
      await h.lifecycle.retryReconnect('alpha')
      expect(attempts).toHaveLength(2)
      await h.clock.advance(1)
      expect(attempts).toEqual([
        { key: 'alpha', at: ordinaryReconnectMs }, { key: 'alpha', at: ordinaryReconnectMs + delayMs }, { key: 'alpha', at: finalDue },
      ])
      if (entry === 'queued-engine') {
        // The now-connected persona drains through the real executor/receipt.
        for (let step = 0; step < 8 && h.queue.openCount('alpha'); step++) await h.clock.advance(DELIVERY_ROW_POLL_MS)
        expect(h.queue.openCount('alpha')).toBe(0)
        expect(h.textCalls().map(call => call.params.text)).toEqual(['held for reconnect'])
      } else expect(h.calls.filter(call => call.key === 'alpha')).toEqual([])
      expect(h.lifecycle.deferred('alpha')).toBeUndefined()
      expect(h.lifecycle.owner('alpha')).toBe('free')
      expect(r.rejected).toEqual([])
      expect(h.errors).toEqual([])
      expect(r.infos).toEqual([])
      expect(h.events.filter(event => event.type === 'error')).toEqual([])
      expect(h.clock.pending()).toEqual([])
      const calls = [...h.calls]
      await h.clock.advance(WINDOW_MS * 2)
      expect(h.calls).toEqual(calls)
      expect(attempts).toHaveLength(3)
    } finally { await r.cleanup() }
  })
}, RECONNECT_WATCHDOG_MS + 2_000)

test('b.tz7 early target wakes preserve the reconnect budget deadline without AD reads', async () => {
  const name = 'b.tz7 early target wakes preserve the reconnect budget deadline without AD reads'
  await runInFakeHomeTestCase({ testPath: import.meta.path, name, timeoutMs: RECONNECT_WATCHDOG_MS }, async () => {
    const delayMs = ordinaryReconnectMs + DELIVERY_ROW_POLL_MS * 2 + 321
    const r = await reconnectBudgetHarness('queued-engine', [delayMs]), { h, attempts } = r
    try {
      await h.clock.advance(ordinaryReconnectMs)
      expect(attempts).toEqual([{ key: 'alpha', at: ordinaryReconnectMs }])
      const callsBeforeWait = h.calls.filter(call => call.key === 'alpha')
      const dueAt = h.clock.now() + delayMs
      await h.accept('accepted during budget wait')
      h.engine.wake('alpha')
      await h.clock.advance(1)
      await h.tick()
      // Cross the row-cache bound as well: a cache hit on the immediate wake
      // alone would hide the unguarded executor's next native get.
      await h.clock.advanceTo(ordinaryReconnectMs + DELIVERY_ROW_POLL_MS + 1)
      await h.tick()
      expect(h.calls.filter(call => call.key === 'alpha')).toEqual(callsBeforeWait)
      await h.clock.advanceTo(dueAt - 1)
      h.engine.wake('alpha'); await h.tick()
      expect(h.calls.filter(call => call.key === 'alpha')).toEqual(callsBeforeWait)
      expect(attempts).toEqual([{ key: 'alpha', at: ordinaryReconnectMs }])
      expect(h.clock.pending().map(timer => timer.dueAt)).toEqual([dueAt])
      await h.clock.advance(1)
      expect(attempts).toEqual([{ key: 'alpha', at: ordinaryReconnectMs }, { key: 'alpha', at: dueAt }])
      for (let step = 0; step < 12 && h.queue.openCount('alpha'); step++) await h.clock.advance(DELIVERY_ROW_POLL_MS)
      expect(h.queue.openCount('alpha')).toBe(0)
      expect(h.textCalls().map(call => call.params.text)).toEqual(['held for reconnect', 'accepted during budget wait'])
      expect(h.calls.filter(call => call.key !== 'alpha')).toEqual([])
      expect(r.rejected).toEqual([])
      expect(h.errors).toEqual([])
      expect(h.lifecycle.deferred('alpha')).toBeUndefined()
      expect(h.clock.pending()).toEqual([])
    } finally { await r.cleanup() }
  })
}, RECONNECT_WATCHDOG_MS + 2_000)

test.each(['lifecycle-timer', 'queued-engine'] as const)('b.tz7 %s budget retry cancellation never rearms a forgotten persona', async entry => {
  const name = `b.tz7 ${entry} budget retry cancellation never rearms a forgotten persona`
  await runInFakeHomeTestCase({ testPath: import.meta.path, name, timeoutMs: RECONNECT_WATCHDOG_MS }, async () => {
    const delayMs = ordinaryReconnectMs / 2
    const r = await reconnectBudgetHarness(entry, [delayMs], true), { h, attempts } = r
    try {
      await h.clock.advance(ordinaryReconnectMs)
      expect(attempts).toEqual([{ key: 'alpha', at: ordinaryReconnectMs }])
      await h.clock.advance(delayMs - 1)
      expect(attempts).toHaveLength(1)
      await h.clock.advance(1)
      const atBudgetExpiry = [...attempts]
      // Also reach cancellation on the broken scheduler, so its independent
      // silence/cleanup assertions run before the failing timing assertion.
      await h.clock.advanceTo(ordinaryReconnectMs * 3)
      await r.forgotten()
      expect(h.lifecycle.active('alpha')).toBe(false)
      expect(h.lifecycle.deferred('alpha')).toBeUndefined()
      expect(h.lifecycle.owner('alpha')).toBe('free')
      expect(h.clock.pending()).toEqual([])
      const calls = [...h.calls]
      await h.clock.advance(WINDOW_MS * 2)
      expect(h.calls).toEqual(calls)
      expect(attempts).toHaveLength(2)
      expect(r.rejected).toEqual([])
      expect(h.errors).toEqual([])
      expect(r.infos).toEqual([])
      expect(h.events.filter(event => event.type === 'error')).toEqual([])
      expect(atBudgetExpiry).toEqual([
        { key: 'alpha', at: ordinaryReconnectMs }, { key: 'alpha', at: ordinaryReconnectMs + delayMs },
      ])
    } finally { await r.cleanup() }
  })
}, RECONNECT_WATCHDOG_MS + 2_000)

test('b.63q shutdown keeps the Typed draft call budget spent by ordinary delivery', async () => {
  const h = await harness()
  for (let n = 0; n < 20; n++) await h.accept(`budget before shutdown ${n}`)
  h.p().keyHook = params => {
    if (params.key === 'Enter') h.clock.setTimeout(() => h.engine.wake('alpha'), 1)
    return undefined
  }
  await h.tick()
  // Find the real burst's draft whose Enter cannot fit beside its fresh get.
  // Prior production calls, rather than a second synthetic budget, fill it.
  const window = () => h.calls.filter(c => c.at > h.clock.now() - WINDOW_MS)
  while (!(h.engine.snapshot('alpha')?.e.phase === 'enter' && window().length >= LIMIT - 1) && h.clock.now() < WINDOW_MS / 2) await h.clock.advance(100)
  expect(h.engine.snapshot('alpha')?.e.phase).toBe('enter')
  expect(window().length).toBeGreaterThanOrEqual(LIMIT - 1)
  const calls = [...h.calls], keys = [...h.keyCalls()], started = h.clock.now()
  let settled = false
  const settling = h.engine.settleForShutdown().then(() => { settled = true })
  expect(calls[0]!.at + WINDOW_MS - started).toBeGreaterThan(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS)
  await h.clock.advance(deliveryConstants.TYPED_SHUTDOWN_SETTLE_MS)
  expect(settled).toBe(true)
  await settling
  expect(h.calls).toEqual(calls)
  expect(h.keyCalls()).toEqual(keys)
  expect(busiestWindow(h)).toBeLessThanOrEqual(LIMIT)
  expect(h.queue.openCount('alpha')).toBeGreaterThan(0)
  expect(h.clock.pending()).toEqual([])
})

/** The most calls any 10-second window ending at a call holds. */
function busiestWindow(h: EngineHarness): number {
  const calls = h.calls.filter(c => c.key === 'alpha')
  return Math.max(0, ...calls.map(c => calls.filter(x => x.at > c.at - WINDOW_MS && x.at <= c.at).length))
}
/** Each typed text with its Enter and the AD reads made between them. */
function textToEnter(h: EngineHarness) {
  const calls = h.calls.filter(c => c.key === 'alpha')
  return calls.flatMap((call, at) => {
    const params = call.params as SendKeysParams
    if (call.verb !== 'send-keys' || !params.no_enter) return []
    const next = calls.findIndex((c, i) => i > at && c.verb === 'send-keys')
    const enter = next < 0 ? undefined : calls[next]!
    return [{ text: params.text, typedAt: call.at, enter: (enter?.params as SendKeysParams | undefined)?.key, enterAt: enter?.at, reads: calls.slice(at + 1, next < 0 ? undefined : next).filter(c => c.verb === 'get').length }]
  })
}

test('cover waits for a whole step in age order and records nothing', () => {
  let now = 0
  const budget = createDeliveryCallBudget(() => now)
  for (let n = 0; n < LIMIT - 2; n++) { now = n * 100; budget() }
  expect(() => budget.cover(2)).not.toThrow()
  const waitFor = (calls: number) => { try { budget.cover(calls) } catch (error) { if (error instanceof DeliveryBudgetWait) return error.delayMs; throw error } }
  // Three calls need the oldest (t=0) gone, four the next oldest (t=100).
  expect(waitFor(3)).toBe(WINDOW_MS - now)
  expect(waitFor(4)).toBe(100 + WINDOW_MS - now)
  budget(); budget()
  expect(budget).toThrow(DeliveryBudgetWait)
  now = WINDOW_MS
  expect(waitFor(1)).toBeUndefined()
  expect(waitFor(2)).toBe(100)
})

test.each([['claude', false], ['codex', false], ['codex', true]] as const)('%s receipts (disconnected=%s) after a configured switch keep the call budget; each Enter costs only its revalidation read', async (agent, disconnected) => {
  // The first send's durable append separates its gate read from its key.
  // A step retried after a release has no append, so it needs reads and key
  // in a shorter span than the calls leaving a full window: each leaves alone.
  const FSYNC_MS = 3, WAKE_MS = 300, ITEMS = 16, DEADLINE_MS = 120000
  let disk: FakeClock | undefined
  const io = durableIo({ before: () => disk ? new Promise<void>(resolve => { disk!.setTimeout(resolve, FSYNC_MS) }) : undefined })
  const h = await harness({ queueFs: io.fs, configuredAgent: agent === 'claude' ? 'codex' : 'claude', row: { agent } })
  h.p().connected = !disconnected
  h.engine.wake('alpha'); await h.tick(); await h.advance(RECEIPT_WAIT_MS)
  expect(h.calls).toEqual([])
  expect(runningAgentOf('alpha')).toBeUndefined()
  for (let n = 0; n < ITEMS; n++) await h.accept(`burst ${n}`)
  // Each receipt is released at once, and the next message wakes the engine.
  h.p().keyHook = params => { if (params.key === 'Enter') h.clock.setTimeout(() => h.engine.wake('alpha'), WAKE_MS); return undefined }
  disk = h.clock
  const start = h.clock.now()
  h.engine.wake('alpha')
  const leases: { phase?: string; owner: string }[] = []
  while (h.queue.openCount('alpha') > 0 && h.clock.now() < start + DEADLINE_MS && await h.clock.runNext() > 0) {
    leases.push({ phase: h.engine.snapshot('alpha')?.e.phase, owner: h.lifecycle.owner('alpha') })
  }
  const elapsed = h.clock.now() - start, open = h.queue.openCount('alpha')
  disk = undefined
  await h.clock.advance(FSYNC_MS) // let a held disk step finish before cleanup
  expect(busiestWindow(h)).toBe(LIMIT)
  expect(open).toBe(0)
  expect(runningAgentOf('alpha')).toBe(agent)
  // No slower than six calls per delivery at the budget's own rate.
  expect(elapsed).toBeLessThanOrEqual(ITEMS * 6 * 1000 / DELIVERY_MAX_AD_CALLS_PER_S)
  const steps = textToEnter(h)
  expect(steps.map(s => s.text)).toEqual(Array.from({ length: ITEMS }, (_, n) => `burst ${n}`))
  for (const step of steps) expect(step).toMatchObject({ enter: 'Enter', reads: 1 })
  expect(leases.filter(l => l.phase === 'enter').every(l => l.owner === 'delivery')).toBe(true)
  expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual(Array.from({ length: ITEMS }, (_, n) => n + 1))
  expect(h.errors).toEqual([])
  const calls = h.calls.length
  await h.clock.advance(RECEIPT_WAIT_MS)
  expect(h.calls).toHaveLength(calls)
  expect(h.clock.pending()).toEqual([])
})

test.each(['claude', 'codex'] as const)('%s typed text keeps its lease through a budget wait until its Enter', async agent => {
  const h = await harness({ configuredAgent: agent, row: { agent } })
  h.p().connected = agent !== 'codex'
  for (let n = 0; n < 12; n++) await h.accept(`queued ${n}`)
  const samples: { at: number; phase?: string; owner: string; reconnect: boolean }[] = []
  h.engine.wake('alpha')
  for (let turns = 0; h.queue.openCount('alpha') > 0 && turns < 1000; turns++) {
    await h.advance(100)
    // A reconnect may type only while delivery holds no lease.
    const reconnect = h.lifecycle.acquire('alpha', 'reconnect')
    reconnect?.()
    samples.push({ at: h.clock.now(), phase: h.engine.snapshot('alpha')?.e.phase, owner: h.lifecycle.owner('alpha'), reconnect: !!reconnect })
  }
  expect(h.queue.openCount('alpha')).toBe(0)
  expect(busiestWindow(h)).toBe(LIMIT)
  const steps = textToEnter(h)
  const waited = steps.filter(s => s.enterAt! > s.typedAt + ENTER_DELAY_MS)
  expect(waited.length).toBeGreaterThan(0)
  for (const step of waited) {
    const pause = samples.filter(s => s.at > step.typedAt && s.at < step.enterAt!)
    expect(pause.length).toBeGreaterThan(0)
    expect(pause.every(s => s.phase === 'enter' && s.owner === 'delivery' && !s.reconnect)).toBe(true)
  }
  for (const step of steps) expect(step).toMatchObject({ enter: 'Enter', reads: 1 })
  expect(h.errors).toEqual([])
})

test.each(['next_step', 'after_turn'] as const)('covered %s large burst obeys every-call budget and resumes from the Frontier', async timing => {
  let h!: EngineHarness
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  h = await harness({ clientFor: async () => ad.client, busySendTiming: () => timing })
  h.p().row.busy_send = 'covered'; h.p().row.state = 'working'
  const texts = Array.from({ length: 64 }, (_, n) => `budget ${n}`)
  for (const text of texts) await h.accept(text)
  await h.tick()
  const frontier = ad.admissions.length
  expect(frontier).toBeGreaterThanOrEqual(3)
  expect(frontier).toBeLessThan(texts.length)
  expect(ad.calls.length).toBeGreaterThan(0)
  expect(h.lifecycle.owner('alpha')).toBe('free')
  expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
  await h.advance(WINDOW_MS - 1)
  expect(ad.admissions).toHaveLength(frontier)
  await h.until(() => ad.admissions.length === texts.length)
  expect(ad.admissions.map(m => m.body)).toEqual(texts)
  expect(ad.log.sendKeysCalls).toHaveLength(texts.length)
  // A budget wait at a final fresh read may retire a proven-unsent intent.
  // Only those durable refusals may add another Pair for that part.
  const records = h.records()
  const live = records.filter(r => r.kind === 'submitted' && !records.some(refused => refused.kind === 'refused' && refused.seq === r.seq && refused.attempt === r.attempt))
  expect(live.map(r => r.seq)).toEqual(texts.map((_, n) => n + 1))
  for (const intent of records.filter(r => r.kind === 'submitted')) {
    const dispatched = ad.log.sendKeysCalls.some(p => p.caller_uuid === intent.caller_uuid && p.delivery_request_id === intent.delivery_request_id)
    expect(dispatched).toBe(live.includes(intent))
  }
  expect(ad.log.getCalls).toHaveLength(ad.calls.filter(c => c.verb === 'get').length)
  expect(ad.log.getDeliveryCalls).toHaveLength(ad.calls.filter(c => c.verb === 'get-delivery').length)
  expect(ad.log.getCalls.length).toBeGreaterThanOrEqual(texts.length * 2)
  if (timing === 'next_step') ad.boundary(); else ad.turnEnd()
  await h.until(() => h.queue.openCount('alpha') === 0)
  const windows = ad.calls.map(call => ad.calls.filter(c => c.at > call.at - WINDOW_MS && c.at <= call.at).length)
  expect(Math.max(...windows)).toBeLessThanOrEqual(LIMIT)
  expect(Math.max(...windows)).toBeGreaterThanOrEqual(LIMIT - 2)
  expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual(texts.map((_, n) => n + 1))
  expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual(texts.map((_, n) => n + 1))
  expect(ad.log.sendKeysCalls).toHaveLength(texts.length)
  const calls = [...ad.calls]
  h.engine.wake('alpha'); await h.advance(WINDOW_MS)
  expect(ad.calls).toEqual(calls)
  expect(h.errors).toEqual([])
})

test.each(['next_step', 'after_turn'] as const)('covered %s recovery resumes a budget-interrupted Pair sweep exactly once before new work', async timing => {
  let h!: EngineHarness
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  h = await harness({ clientFor: async () => ad.client, busySendTiming: () => timing })
  h.p().row.busy_send = 'covered'; h.p().row.state = 'working'
  const count = LIMIT + 5
  for (let n = 0; n < count; n++) await h.accept(`recovered ${n}`)
  await h.tick(); await h.until(() => ad.admissions.length === count)
  const pairs = ad.admissions.map(message => message.pair)
  await h.accept('new Frontier')
  const offset = ad.calls.length, lookupOffset = ad.log.getDeliveryCalls.length
  // A new process has no proof or retained call budget. The AD inbox survives.
  await h.restartServer(); await h.tick()
  const firstSweep = ad.log.getDeliveryCalls.slice(lookupOffset)
  expect(firstSweep).toEqual(pairs.slice(0, LIMIT - 1))
  expect(ad.calls.slice(offset)).toHaveLength(LIMIT)
  expect(ad.admissions).toHaveLength(count)
  expect(h.lifecycle.owner('alpha')).toBe('free')
  const paused = [...ad.calls]
  await h.advance(WINDOW_MS - 1)
  expect(ad.calls).toEqual(paused)
  await h.advance(1)
  // The resumed sweep visits each remaining Pair once. Its one ordinary
  // poll then revisits only the oldest Held Pair, whose one-second timer is due.
  expect(ad.log.getDeliveryCalls.slice(lookupOffset)).toEqual([...pairs, pairs[0]!])
  expect(ad.admissions.map(message => message.body)).toEqual([...pairs.map((_, n) => `recovered ${n}`), 'new Frontier'])
  const recovery = ad.calls.slice(offset)
  const send = recovery.findIndex(call => call.verb === 'send-keys')
  expect(recovery.slice(0, send).filter(call => call.verb === 'get-delivery').map(call => call.params)).toEqual([...pairs, pairs[0]!])
  await h.advance(DELIVERY_ROW_POLL_MS)
  expect(ad.log.getDeliveryCalls.slice(lookupOffset)).toEqual([...pairs, pairs[0]!, pairs[0]!])
  if (timing === 'next_step') ad.boundary(); else ad.turnEnd()
  await h.until(() => h.queue.openCount('alpha') === 0)
  expect(h.records().filter(record => record.kind === 'delivered').map(record => record.seq)).toEqual(Array.from({ length: count + 1 }, (_, n) => n + 1))
  expect(ad.log.sendKeysCalls).toHaveLength(count + 1)
  const recoveryCalls = ad.calls.slice(offset)
  expect(Math.max(...recoveryCalls.map(call => recoveryCalls.filter(c => c.at > call.at - WINDOW_MS && c.at <= call.at).length))).toBeLessThanOrEqual(LIMIT)
  expect(h.errors).toEqual([])
})

test.each(['next_step', 'after_turn'] as const)('covered %s not_started audit resumes at its budget Frontier without repeating later-Pair lookups', async timing => {
  let h!: EngineHarness
  const notices: string[] = []
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  h = await harness({ clientFor: async () => ad.client, busySendTiming: () => timing,
    onCoveredOrderBreak: (_key, ts) => { notices.push(ts) },
  })
  h.p().row.busy_send = 'covered'; h.p().row.state = 'working'
  const count = LIMIT + 5
  for (let n = 0; n < count; n++) await h.accept(`audit ${n}`)
  await h.tick(); await h.until(() => ad.admissions.length === count)
  const pairs = ad.admissions.map(message => message.pair)
  // Stop ordinary polling while aging the old call window out. Keep the
  // engine's proof, so this exercises a live audit rather than crash recovery.
  h.p().up = false; await h.advance(WINDOW_MS); h.p().up = true
  ad.notStarted(pairs[0]!, 'delivery_switched')
  await h.accept('after audit')
  const offset = ad.calls.length, lookupOffset = ad.log.getDeliveryCalls.length, started = h.clock.now()
  await h.tick()
  expect(ad.log.getDeliveryCalls.slice(lookupOffset)).toEqual(pairs.slice(0, LIMIT - 1))
  expect(ad.calls.slice(offset)).toHaveLength(LIMIT)
  expect(h.records().filter(record => record.kind === 'refused').map(record => record.seq)).toEqual([1])
  expect(ad.admissions).toHaveLength(count)
  expect(h.lifecycle.owner('alpha')).toBe('free')
  const paused = [...ad.calls]
  await h.advance(WINDOW_MS - 1); expect(ad.calls).toEqual(paused)
  await h.advance(1)
  // Oldest unresolved Pair gets its due ordinary poll; the remaining audit
  // continues at Pair LIMIT, not at Pair 2 or from the start of the inbox.
  const pairOrder = ad.log.getDeliveryCalls.slice(lookupOffset).map(pair => pairs.findIndex(expected => expected.caller_uuid === pair.caller_uuid && expected.delivery_request_id === pair.delivery_request_id) + 1)
  expect(pairOrder).toEqual([
    ...Array.from({ length: LIMIT - 1 }, (_, n) => n + 1), 2, ...Array.from({ length: count - LIMIT + 1 }, (_, n) => n + LIMIT),
  ])
  expect(ad.admissions).toHaveLength(count)
  expect(notices).toEqual([h.queue.item('alpha', 1)!.accepted.ts])
  expect(h.errors).toEqual([new Error(buildCoveredOrderBreakLog(pairs[0]!.delivery_request_id, pairs[1]!.delivery_request_id))])
  const pollsOffset = ad.log.getDeliveryCalls.length
  await h.advance(COVERED_DELIVERY_RETRY_MS - WINDOW_MS - 1)
  expect(ad.admissions).toHaveLength(count)
  expect(ad.log.getDeliveryCalls.slice(pollsOffset)).toEqual(Array((COVERED_DELIVERY_RETRY_MS - WINDOW_MS) / DELIVERY_ROW_POLL_MS - 1).fill(pairs[1]!))
  await h.advance(1)
  expect(h.clock.now() - started).toBe(COVERED_DELIVERY_RETRY_MS)
  expect(ad.admissions.map(message => message.body)).toEqual([...pairs.map((_, n) => `audit ${n}`), 'audit 0', 'after audit'])
  expect(ad.admissions.at(-2)!.pair.delivery_request_id).not.toBe(pairs[0]!.delivery_request_id)
  expect(ad.log.sendKeysCalls).toHaveLength(count + 2)
  if (timing === 'next_step') ad.boundary(); else ad.turnEnd()
  await h.until(() => h.queue.openCount('alpha') === 0)
  expect(h.records().filter(record => record.kind === 'delivered').map(record => record.seq)).toEqual([
    ...Array.from({ length: count - 1 }, (_, n) => n + 2), 1, count + 1,
  ])
  expect(notices).toHaveLength(1)
  expect(ad.log.sendKeysCalls).toHaveLength(count + 2)
  const auditCalls = ad.calls.slice(offset)
  expect(Math.max(...auditCalls.map(call => auditCalls.filter(c => c.at > call.at - WINDOW_MS && c.at <= call.at).length))).toBeLessThanOrEqual(LIMIT)
})

// The uncertain lookup takes the last call in a real budget window. The row
// read before repeat must wait on that budget, without installing a 60s hold.
test.each(['next_step', 'after_turn'] as const)('covered %s unknown recovery resumes at budget expiry instead of a read-failure hold', async timing => {
  const h = await makeBusyHarness()
  let now = 1000
  const budget = createDeliveryCallBudget(() => now)
  const step = () => h.step({ busySendTiming: timing, cover: budget.cover })
  const advance = async (ms: number) => { now += ms; await h.advance(ms) }
  h.call(async (_verb, run) => { budget(); return run(h.client) })
  h.read(async () => { budget(); return h.row })
  h.script.getDeliveryResult = cannedDeliveryLookup(null, 'unknown')
  let lost = true
  h.script.sendKeysFn = params => {
    if (lost) { lost = false; return errTmuxUnresponsive('send-keys', 'the keys may have been delivered') }
    return cannedBusyResult({ caller_uuid: params.caller_uuid!, request_id: params.delivery_request_id! })
  }
  try {
    // The old multipart traffic need only fill this persona's budget; it
    // contributes no custody, repeat counter or part retry state to this Pair.
    for (let n = 0; n < LIMIT - 4; n++) budget()
    expect(await expectRejection(step())).toBeInstanceOf(Error)
    const intent = h.intent()
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    // Apply assignment 1's poll spacing even on the original code: this
    // interleaving therefore proves the 60s bug survives that repair alone.
    await advance(h.module.COVERED_DELIVERY_POLL_MS)
    let budgetWait: unknown
    try { await step() } catch (error) { budgetWait = error }
    expect(h.calls.getDeliveryCalls).toHaveLength(1)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.infos.filter(line => line.includes('repeating the same pair'))).toEqual([])
    expect(h.notices).toEqual([])
    await advance(WINDOW_MS - h.module.COVERED_DELIVERY_POLL_MS)
    await step()
    expect(h.calls.getDeliveryCalls).toHaveLength(2)
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    expect(budgetWait).toBeInstanceOf(DeliveryBudgetWait)
    expect(h.calls.sendKeysCalls.every(call => call.caller_uuid === intent.caller_uuid && call.delivery_request_id === intent.delivery_request_id)).toBe(true)
    expect(h.infos.filter(line => line.includes('repeating the same pair'))).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.records().filter(r => ['refused', 'submission-blocked', 'sent'].includes(r.kind))).toEqual([])
    expect(h.notices).toEqual([])
  } finally { await h.cleanup() }
})

// CR-R2-1: reuse the reviewer's real-qualifier interleaving, with recovery
// expectations. Fixed cover(2) cannot bound a variable confirmation loop.
test.each(['next_step', 'after_turn'] as const)('covered %s qualified-read budget pause propagates and resumes at budget expiry', async timing => {
  const h = await makeBusyHarness(), clock = createFakeClock({ start: 1000 })
  const owner = {}
  const budget = createDeliveryCallBudget(clock.now)
  const step = () => h.step({ busySendTiming: timing, cover: budget.cover })
  let budgetInRead = false, recoveryError: unknown, first = true
  h.call(async (_verb, run) => { budget(); return run(h.client) })
  h.read(async () => { budget(); return h.row })
  h.script.sendKeysFn = params => {
    if (first) { first = false; return errTmuxUnresponsive('send-keys', 'the keys may have been delivered') }
    return cannedBusyResult({ caller_uuid: params.caller_uuid!, request_id: params.delivery_request_id! })
  }
  h.script.getDeliveryResult = cannedDeliveryLookup(null, 'unknown')
  try {
    for (let i = 0; i < LIMIT - 6; i++) budget()
    expect(await expectRejection(step())).toBeInstanceOf(Error)
    const intent = h.intent()
    await h.advance(1000); await clock.advance(1000)
    h.read(async () => {
      const read = async () => {
        try { budget() } catch (error) { budgetInRead = error instanceof DeliveryBudgetWait; throw error }
        return { ...h.row, state: 'pending' as const, launch_started_at: null, state_changed_at: new Date(clock.now()).toISOString() }
      }
      return qualifyOwnRowRead(await read(), read, { owner, goes: () => true,
        services: { clock, effectiveWaitMs: () => 100 } })
    })
    const recovery = step().catch(error => { recoveryError = error })
    await clock.flush(); await clock.advance(100); await clock.advance(100); await recovery
    expect(budgetInRead).toBe(true)
    expect(h.calls.getDeliveryCalls).toHaveLength(1)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    h.read(async () => { budget(); return h.row })
    await h.advance(9000); await clock.advance(9000)
    await step()
    expect(h.calls.getDeliveryCalls).toHaveLength(2)
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    expect(recoveryError).toBeInstanceOf(DeliveryBudgetWait)
    expect(h.calls.sendKeysCalls.every(call => call.caller_uuid === intent.caller_uuid && call.delivery_request_id === intent.delivery_request_id)).toBe(true)
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.records().filter(r => ['refused', 'submission-blocked', 'sent'].includes(r.kind))).toEqual([])
    expect(h.notices).toEqual([])
  } finally { cancelOwnRowSettles(owner); await h.cleanup() }
})

test.each(['next_step', 'after_turn'] as const)('covered %s genuine recovery row-read failure retains its 60-second hold', async timing => {
  const h = await makeBusyHarness()
  let first = true
  const step = () => h.step({ busySendTiming: timing })
  h.script.sendKeysFn = params => {
    if (first) { first = false; return errTmuxUnresponsive('send-keys', 'the keys may have been delivered') }
    return cannedBusyResult({ caller_uuid: params.caller_uuid!, request_id: params.delivery_request_id! })
  }
  h.script.getDeliveryResult = cannedDeliveryLookup(null, 'unknown')
  try {
    expect(await expectRejection(step())).toBeInstanceOf(Error)
    await h.advance(h.module.COVERED_DELIVERY_POLL_MS)
    h.read(async () => { throw errCallTimeout('get') })
    expect(await step()).toBe('waiting')
    h.read(async () => h.row)
    await h.advance(COVERED_DELIVERY_RETRY_MS - 1); await step()
    expect(h.calls.getDeliveryCalls).toHaveLength(1)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    await h.advance(1); await step()
    expect(h.calls.getDeliveryCalls).toHaveLength(2)
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    expect(h.notices).toEqual([])
  } finally { await h.cleanup() }
})
