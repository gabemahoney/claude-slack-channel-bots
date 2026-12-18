import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { createDeliveryQueue, createQueueItemReader, type DeliveryQueueOptions, type QueueRecord } from '../src/delivery-queue.ts'
import { createThreadMemory, type ThreadMemory } from '../src/thread-memory.ts'
import * as attribution from '../src/test-stall-attribution.ts'
import { acceptedRecord, deliveredRecord, fixedRecord, heldSlackInput, memoryHold, queuePath, seedQueue, unknownRootPostHold } from './test-helpers/delivery-queue.ts'
import { joinRecord, seedThreads, threadHeader, threadJoin } from './test-helpers/thread-memory.ts'
import { COMPACTION_JOIN, COMPACTION_PUMP_LIMIT, compactionProbe, compactionSlack, compactionTurn } from './test-helpers/delivery-queue-compaction.ts'
import { durableIo, heldStep } from './test-helpers/durable-io.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'

type Queue = ReturnType<typeof createDeliveryQueue>
/** Evaluate only the real retention adapters; importing server.ts is unnecessary. */
function retentionAdapters() {
  const source = ts.createSourceFile('server.ts', readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const adapters = new Map<string, string>()
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createDeliveryQueue') {
      const options = node.arguments[0]
      if (options && ts.isObjectLiteralExpression(options)) for (const property of options.properties) {
        if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) adapters.set(property.name.text, property.initializer.getText(source))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  const retained = adapters.get('threadJoinSaved')
  if (!retained) throw new Error('missing server retention adapter')
  // The fallback exercises the pre-fix source, which has no reuse proof.
  const current = adapters.get('threadJoinSavedCurrent') ?? '() => () => false'
  const js = ts.transpileModule(`let threadMemory, deliveryQueue;
    const retained = (${retained}), current = (${current});
    return { retained, current, set(memory, queue) { threadMemory = memory; deliveryQueue = queue } };`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
  const actual = new Function(js)() as {
    retained: NonNullable<DeliveryQueueOptions['threadJoinSaved']>
    current(key: string): () => boolean
    set(memory: ThreadMemory | undefined, queue: Queue | undefined): void
  }
  const calls: unknown[] = []
  captured.push({ retentionCalls: calls })
  return { ...actual, retained(key: string) {
    const saved = actual.retained(key)
    return (channel: string, fact: Parameters<typeof saved>[1]) => {
      const result = saved(channel, fact)
      calls.push({ key, channel, fact, result })
      return result
    }
  } }
}

const roots: string[] = [], queues: Queue[] = []
const captured: unknown[] = [], consoleOutput: unknown[][] = [], restoreConsole: Array<() => void> = []
beforeEach(() => {
  for (const method of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    const spy = spyOn(console, method).mockImplementation((...args: unknown[]) => { consoleOutput.push(args) })
    restoreConsole.push(() => spy.mockRestore())
  }
})
afterEach(async () => {
  try { await Promise.all(queues.splice(0).map(queue => queue.stop())) }
  finally {
    try { assertNoLeak({ consoleOutput, captured, journals: roots.map(root => writtenFile(root)) }) }
    finally {
      for (const restore of restoreConsole.splice(0)) restore()
      consoleOutput.length = 0; captured.length = 0
      for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
    }
  }
})

async function fixture(holdCount: number, closedCount: number, reuse = true,
  options: Pick<DeliveryQueueOptions, 'fs' | 'measureTimings' | 'monotonicNow'> = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'queue-retention-cost-')); roots.push(stateDir)
  const records: QueueRecord[] = []
  for (let seq = 1; seq <= holdCount; seq++) records.push(acceptedRecord(seq, heldSlackInput(memoryHold(1000), compactionSlack(seq)), 1000))
  for (let seq = holdCount + 1; seq <= holdCount + closedCount; seq++) records.push(
    acceptedRecord(seq, { ...compactionSlack(seq), via: 'mention', thread_join: COMPACTION_JOIN }, 1000), fixedRecord(seq), deliveredRecord(seq))
  seedQueue(stateDir, records)
  const adapters = retentionAdapters()
  let enabled = false, maintain = false, builds = 0, entries = 0, queries = 0, sliceBuilds = 0, sliceQueries = 0
  const buildsByKey = new Map<string, number>()
  const queueEvents: unknown[] = [], memoryEvents: unknown[] = []
  captured.push({ queueEvents, memoryEvents })
  let ready = true, stamp: ReturnType<Parameters<typeof createThreadMemory>[0]['stamp']>
  const memory = createThreadMemory({ stateDir, appliedKeys: () => [], markerKeys: () => [],
    authorityReady: () => ready, stamp: () => stamp, threadHybridChannels: () => [],
    setCreated: () => ({ kind: 'saved' }), clearCreated: () => ({ kind: 'saved' }),
    onEvent: event => { memoryEvents.push(event) },
    heldStamps(key) {
      const holds = queue.memoryHoldStamps!(key)
      if (enabled) { builds++; entries += holds.length; sliceBuilds++; buildsByKey.set(key, (buildsByKey.get(key) ?? 0) + 1) }
      return holds
    },
  })
  const queue = createDeliveryQueue({ stateDir, now: () => 1000, canMaintain: () => maintain, ...options,
    onEvent: event => { queueEvents.push(event) },
    threadJoinSaved(key) {
      if (!enabled) return () => false // Preserve closed evidence during setup's load/compaction.
      const saved = adapters.retained(key)
      return (channel, fact) => {
        const result = saved(channel, fact)
        queries++; if (sliceBuilds) sliceQueries++
        return result
      }
    },
    threadJoinSavedCurrent: key => reuse ? adapters.current(key) : () => false,
  })
  queues.push(queue); adapters.set(memory, queue)
  await queue.start(); maintain = true
  await queue.loadForRecovery!('alpha', () => true)
  expect(queue.startupFindings()).toEqual([])
  enabled = true
  return { queue, memory, adapters, stateDir,
    counts: () => ({ builds, entries, queries }),
    buildsFor: (key: string) => buildsByKey.get(key) ?? 0,
    slice: () => ({ builds: sliceBuilds, queries: sliceQueries }),
    resetSlice() { sliceBuilds = 0; sliceQueries = 0 },
    authority(value: boolean) { ready = value },
    stamp(value: typeof stamp) { stamp = value },
  }
}

function capturePass(h: Awaited<ReturnType<typeof fixture>>, key = 'alpha') {
  const saved = h.adapters.retained(key), current = h.adapters.current(key)
  return { current, query: () => saved(compactionSlack(1).channel!, COMPACTION_JOIN) }
}

async function untilMicrotask(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < COMPACTION_PUMP_LIMIT; turn++) {
    if (done()) return
    await Promise.resolve()
  }
  throw new Error('pending-hold phase was not reached')
}

test.each(['build count', 'charged build'] as const)('real queue/Thread Memory retention adapter: %s', async check => {
  const holds = 4096, closed = 1024, h = await fixture(holds, closed)
  const buildSlices: Array<{ builds: number; queries: number }> = []
  const start = spyOn(attribution, 'testSyncWorkStart').mockImplementation(() => { h.resetSlice(); return undefined })
  const end = spyOn(attribution, 'testSyncWorkEnd').mockImplementation((_, marker) => {
    if (marker === 'queue-compact-selection' && h.slice().builds) buildSlices.push(h.slice())
  })
  try { await h.queue.compact('alpha') } finally { start.mockRestore(); end.mockRestore() }
  if (check === 'build count') {
    expect(h.counts().builds).toBe(1)
    expect(h.counts().entries).toBe(holds)
    expect(h.counts().queries).toBeGreaterThanOrEqual(closed)
  } else {
    expect(buildSlices.length).toBeGreaterThan(0)
    // A whole hold build is indivisible, but consumes the slice: no next
    // selection lookup runs until the event loop gets its turn.
    expect(buildSlices.every(slice => slice.builds === 1 && slice.queries === 1)).toBe(true)
  }
  expect(h.queue.items('alpha')).toHaveLength(holds + closed)
})

test('a retention adapter without a reuse proof refreshes and still makes progress after charged builds', async () => {
  const closed = 2, h = await fixture(4096, closed, false)
  // A work-count watchdog stops a repeated-build/requery loop without a
  // wall-clock assertion or an unresolved compaction left for teardown.
  await h.queue.compact('alpha', () => h.counts().builds <= closed)
  expect(h.counts().builds).toBe(closed)
  expect(h.counts().queries).toBe(closed)
})

test('real retention passes rebuild once per hold change, and read authority/stamps live', async () => {
  const h = await fixture(1, 0), channel = compactionSlack(1).channel!
  let saved = h.adapters.retained('alpha'), current = h.adapters.current('alpha'), changes = 0
  function refresh() {
    if (!current()) { saved = h.adapters.retained('alpha'); current = h.adapters.current('alpha') }
  }
  function query() { return saved(channel, COMPACTION_JOIN) }
  expect(query()).toBe(false)
  for (let pass = 0; pass < 10; pass++) {
    await compactionTurn(); refresh()
    for (let item = 0; item < 100; item++) expect(query()).toBe(false)
  }
  expect(h.counts().builds).toBe(1 + changes)
  // Same-persona stores are serialized behind an actual compact(). Exercise
  // retention-changing awaits on its real pass adapter without holding that
  // writer, so public hold mutations can commit before the next lookup.
  await compactionTurn()
  await h.queue.resolveHolds('alpha', [{ seq: 1, outcome: 'withdrawn', at: 1001 }]); changes++
  expect(current()).toBe(false); refresh()
  expect(query()).toBe(true)
  expect(h.counts().builds).toBe(1 + changes)
  await compactionTurn()
  expect((await h.queue.accept('alpha', heldSlackInput(memoryHold(1000), compactionSlack(2)))).status).toBe('accepted'); changes++
  expect(current()).toBe(false); refresh()
  expect(query()).toBe(false)
  expect(h.counts().builds).toBe(1 + changes)
  // Only held-stamp membership is cached. Both authority inputs are live
  // even when the hold generation and the retained predicate are unchanged.
  await h.queue.resolveHolds('alpha', [{ seq: 2, outcome: 'released', at: 1002 }]); changes++
  refresh(); expect(query()).toBe(true)
  expect(h.counts().builds).toBe(1 + changes)
  await compactionTurn(); h.authority(false)
  expect(current()).toBe(true); expect(query()).toBe(false)
  h.authority(true); h.stamp({ kind: 'decided', ...COMPACTION_JOIN.stamp })
  expect(query()).toBe(false)
  h.stamp(undefined); expect(query()).toBe(true)
  expect(h.counts().builds).toBe(1 + changes)
  h.adapters.set(undefined, h.queue)
  expect(current()).toBe(false)
})

test('an unchanged held-stamp pass reads newly loaded and removed saved joins live', async () => {
  const h = await fixture(1, 0), channel = compactionSlack(1).channel!
  const saved = h.adapters.retained('alpha'), current = h.adapters.current('alpha')
  expect(saved(channel, COMPACTION_JOIN)).toBe(false)
  const fact = threadJoin({ at: COMPACTION_JOIN.at })
  seedThreads(h.stateDir, [threadHeader(), joinRecord(fact)])
  await compactionTurn(); h.memory.readAtStart()
  expect(current()).toBe(true)
  expect(saved(channel, COMPACTION_JOIN)).toBe(true)
  expect((await h.memory.remove('alpha')).kind).toBe('saved')
  expect(current()).toBe(true)
  expect(saved(channel, COMPACTION_JOIN)).toBe(false)
})

test.each(['saved-and-parked', 'storage-failure', 'construction-failure'] as const)(
  'pending retention proof covers preparing, transfer and storing: %s', async ending => {
    const firstGate = heldStep(), secondGate = heldStep()
    const firstReached = Promise.withResolvers<void>(), secondReached = Promise.withResolvers<void>()
    let syncs = 0, decisionSeen = false, constructionArmed = false, ticks = 0
    let h: Awaited<ReturnType<typeof fixture>> | undefined, construction: ReturnType<typeof capturePass> | undefined
    let transferCurrent: boolean | undefined, constructionMembership: boolean | undefined
    const io = durableIo({ before(step) {
      if (step.op !== 'fsync' || !step.path.endsWith('/queue/alpha.jsonl')) return
      if (++syncs === 1) { firstReached.resolve(); return firstGate.promise }
      if (syncs === 2) { secondReached.resolve(); return secondGate.promise }
    } })
    h = await fixture(0, 0, true, { fs: io.fs, measureTimings: true, monotonicNow() {
      // The second decision prepares while the first store's fsync is held.
      // Its timing starts at construction, after preparing removal and before
      // storing placement. This existing synchronous seam observes that gap.
      if (h && constructionArmed && !construction && h.queue.memoryHoldStamps!('alpha').length === 0) {
        transferCurrent = prepared!.current()
        construction = capturePass(h)
        constructionMembership = construction.query()
        if (ending === 'construction-failure') throw new Error('fixture construction failed')
      }
      return ++ticks
    } })
    const queue = h.queue
    let first: Promise<unknown> | undefined, pending: Promise<unknown> | undefined
    let prepared: ReturnType<typeof capturePass> | undefined
    try {
      first = queue.accept('alpha', compactionSlack(10))
      await Promise.race([firstReached.promise, first])
      expect(syncs).toBe(1)
      const before = capturePass(h)
      expect(before.query()).toBe(true)
      const hold = ending === 'saved-and-parked' ? unknownRootPostHold(1000) : memoryHold(1000)
      const input = heldSlackInput(hold, compactionSlack(11))
      pending = queue.acceptDecided('alpha', input.key, () => {
        decisionSeen = true
        return { store: input }
      }, { channel: input.channel!, root: hold.thread_ts })
      await untilMicrotask(() => decisionSeen && queue.memoryHoldStamps!('alpha').length === 1)
      expect(decisionSeen).toBe(true)
      // The first batch is still held; this input has no sequence/storing
      // entry yet. Only the preparing-add invalidation can revoke this proof.
      expect(queue.unresolvedHolds('alpha')).toEqual([])
      expect(before.current()).toBe(false)
      prepared = capturePass(h)
      expect(prepared.query()).toBe(false)
      expect(prepared.current()).toBe(true)
      constructionArmed = true
      firstGate.release()
      expect(await first).toMatchObject({ status: 'accepted' })
      if (ending === 'construction-failure') {
        expect(await pending).toMatchObject({ status: 'failed' })
      } else {
        await Promise.race([secondReached.promise, pending])
        expect(syncs).toBe(2)
        expect(construction).toBeDefined()
        // This proof was captured after preparing removal. Only storing
        // placement can invalidate it before the second fsync completes.
        expect(construction!.current()).toBe(false)
        expect(queue.unresolvedHolds('alpha')).toMatchObject([{ memoryDependent: true }])
        const storing = capturePass(h)
        expect(storing.query()).toBe(false)
        if (ending === 'storage-failure') secondGate.fail(new Error('fixture storage failed'))
        else secondGate.release()
        expect(await pending).toMatchObject({ status: ending === 'storage-failure' ? 'failed' : 'accepted' })
        expect(storing.current()).toBe(false)
      }
      expect(construction).toBeDefined()
      expect(transferCurrent).toBe(false)
      expect(constructionMembership).toBe(true)
      const after = capturePass(h)
      expect(after.query()).toBe(ending !== 'saved-and-parked')
      if (ending === 'saved-and-parked') {
        expect(await queue.resolveHolds('alpha', [{ seq: 2, outcome: 'parked', at: 1001 }])).toHaveLength(1)
        expect(after.current()).toBe(false)
        expect(capturePass(h).query()).toBe(false)
        expect(queue.unresolvedHolds('alpha')).toMatchObject([{ on: 'memory', memoryDependent: true }])
      } else {
        expect(queue.memoryHoldStamps!('alpha')).toEqual([])
        expect(queue.item('alpha', 2)).toBeUndefined()
      }
    } finally {
      firstGate.release(); secondGate.release()
      await Promise.allSettled([first, pending])
      await io.idle()
    }
    expect(io.held()).toBe(0)
    expect(io.paths.size).toBe(0)
  },
)

test('unexpected decision-group failure invalidates preparing retention during final cleanup', async () => {
  const h = await fixture(0, 0), input = heldSlackInput(memoryHold(1000), compactionSlack(12))
  const before = capturePass(h)
  expect(before.query()).toBe(true)
  let reached = false, prepared: ReturnType<typeof capturePass> | undefined, additionCurrent: boolean | undefined, preparedMembership: boolean | undefined
  const stringify = JSON.stringify
  const fault = spyOn(JSON, 'stringify').mockImplementation(((...args: Parameters<typeof JSON.stringify>) => {
    const value = args[0]
    // A one-shot dependency-bookkeeping fault after the valid decision has
    // become preparing retention, before it enters a commit batch.
    if (!reached && Array.isArray(value) && value.length === 2 && value[0] === input.channel && value[1] === input.hold!.thread_ts) {
      reached = true
      additionCurrent = before.current()
      prepared = capturePass(h)
      preparedMembership = prepared.query()
      throw new Error('fixture decision-group failure')
    }
    return stringify(...args)
  }) as typeof JSON.stringify)
  try {
    expect(await h.queue.acceptDecided('alpha', input.key, () => ({ store: input, afterStore() {},
      effectThread: { channel: input.channel!, root: input.hold!.thread_ts } }), undefined)).toMatchObject({ status: 'failed' })
  } finally { fault.mockRestore() }
  expect(reached).toBe(true)
  expect(additionCurrent).toBe(false)
  expect(preparedMembership).toBe(false)
  expect(prepared).toBeDefined()
  expect(prepared!.current()).toBe(false)
  expect(h.queue.memoryHoldStamps!('alpha')).toEqual([])
  expect(capturePass(h).query()).toBe(true)
  expect(h.queue.items('alpha')).toEqual([])
})

test('beta hold changes preserve alpha proof and build count while beta refreshes', async () => {
  const h = await fixture(1, 0)
  const alpha = capturePass(h), beta = capturePass(h, 'beta')
  expect(alpha.query()).toBe(false); expect(beta.query()).toBe(true)
  const alphaBuilds = h.buildsFor('alpha'), betaBuilds = h.buildsFor('beta')
  expect((await h.queue.accept('beta', heldSlackInput(memoryHold(1000), compactionSlack(2)))).status).toBe('accepted')
  expect(alpha.current()).toBe(true)
  expect(alpha.query()).toBe(false)
  expect(h.buildsFor('alpha')).toBe(alphaBuilds)
  expect(beta.current()).toBe(false)
  expect(capturePass(h, 'beta').query()).toBe(false)
  expect(h.buildsFor('beta')).toBe(betaBuilds + 1)
})

test('first public recovery replay invalidates a predicate captured before its holds were loaded', async () => {
  const h = await fixture(0, 0), before = capturePass(h, 'gamma')
  expect(before.query()).toBe(true)
  seedQueue(h.stateDir, [acceptedRecord(1, heldSlackInput(unknownRootPostHold(1000), compactionSlack(3)), 1000)], 'gamma')
  expect(await h.queue.loadForRecovery!('gamma', () => true)).toBe(1)
  expect(before.current()).toBe(false)
  expect(capturePass(h, 'gamma').query()).toBe(false)
  expect(h.queue.unresolvedHolds('gamma')).toMatchObject([{ on: 'post', root_unknown: true, memoryDependent: true }])
})

test('cancellation at the charged-build yield stops retention queries and preserves disk and readers', async () => {
  const probe = compactionProbe(), io = durableIo()
  let pending: Promise<void> | undefined, done = false, alive = true, reached = false
  try {
    const h = await fixture(4096, 1024, true, { fs: io.fs }), queue = h.queue
    const bytes = readFileSync(queuePath(h.stateDir)), item = queue.item('alpha', 1), closed = queue.item('alpha', 4097)
    captured.push({ beforeCancellationJournal: bytes })
    const reader = createQueueItemReader(queue, 'alpha'), initial = reader(), count = queue.openCount('alpha')
    expect(initial.reset).toBe(true)
    probe.arm()
    pending = queue.compact('alpha', () => alive).then(() => { done = true })
    for (let turn = 0; turn < COMPACTION_PUMP_LIMIT && !done; turn++) {
      await compactionTurn()
      if (!probe.paused) continue
      if (h.counts().builds > 0) { reached = true; alive = false; break }
      probe.release()
    }
    expect(reached).toBe(true)
    expect(probe.paused).toBe(true)
    const queries = h.counts().queries
    expect(queries).toBeGreaterThan(0)
    probe.release()
    // A missing cancellation check must fail the work-cessation assertion,
    // while the finite pump still drains the mutant for reliable teardown.
    for (let turn = 0; turn < COMPACTION_PUMP_LIMIT && !done; turn++) {
      await compactionTurn()
      if (probe.paused) probe.release()
    }
    expect(done).toBe(true)
    await pending
    expect(h.counts().queries).toBe(queries)
    expect(probe.images).toEqual([])
    expect(readFileSync(queuePath(h.stateDir))).toEqual(bytes)
    expect(queue.item('alpha', 1)).toBe(item)
    expect(queue.item('alpha', 4097)).toBe(closed)
    expect(queue.items('alpha')).toEqual(initial.items)
    expect(queue.openCount('alpha')).toBe(count)
    expect(reader()).toEqual({ reset: false, items: [] })
  } finally {
    alive = false; probe.restore()
    await pending
    await io.idle()
  }
  expect(io.held()).toBe(0)
  expect(io.paths.size).toBe(0)
})
