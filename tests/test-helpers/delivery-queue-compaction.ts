import { spyOn } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import * as journal from '../../src/durable-journal.ts'
import * as attribution from '../../src/test-stall-attribution.ts'
import type { QueueRecord, SubmittedRecord } from '../../src/delivery-queue.ts'
import { acceptedRecord, deliveredRecord, fixedRecord, heldSlackInput, injectedInput, memoryHold, noticedRecord, reactionInput, releasedRecord, sentRecord, slackInput, withdrawnRecord } from './delivery-queue.ts'
import { THREAD_ROOTS, THREAD_STAMP } from './thread-memory.ts'

export const COMPACTION_TIME = 1000
export const COMPACTION_JOIN = { thread_ts: THREAD_ROOTS.primary, stamp: { ...THREAD_STAMP }, at: COMPACTION_TIME }
const stamp = (seq: number) => `1700000000.${String(seq).padStart(6, '0')}`
export const compactionSlack = (seq: number) => slackInput({ ts: stamp(seq), key: { chat_id: 'C0TEST001', ts: stamp(seq) } })
export const compactionPair = (seq: number): SubmittedRecord => ({
  v: 1, kind: 'submitted', seq, attempt: 1, part: 1, at: COMPACTION_TIME - seq,
  caller_uuid: '4a3f1860-d64c-4e91-bd42-e64cd2be3faf', delivery_request_id: `cscb/alpha/pair-${seq}/1`,
  instance_id: 'cscb_alpha', session_id: 'session',
})

/** Frozen legacy input, deliberately neither item nor timestamp order. */
export function compactionControlRecords(injected: boolean, pairs = true): QueueRecord[] {
  const accept = (seq: number, input = compactionSlack(seq)) => acceptedRecord(seq, input, COMPACTION_TIME)
  const records: QueueRecord[] = [
    accept(3), accept(2), accept(1, heldSlackInput(memoryHold(COMPACTION_TIME), compactionSlack(1))),
    fixedRecord(6, ['first outcome\né🙂']), accept(6), fixedRecord(6, ['ignored second outcome']),
    { v: 1, kind: 'abandoned', seq: 6, at: 1001 },
    fixedRecord(2, ['unfinished', 'second']), fixedRecord(3), compactionPair(2), compactionPair(3), deliveredRecord(3),
    releasedRecord(1, 1002), fixedRecord(1), compactionPair(1),
    accept(4, { ...compactionSlack(4), via: 'mention', thread_join: COMPACTION_JOIN }), fixedRecord(4), sentRecord(4), deliveredRecord(4),
    { v: 1, kind: 'reply-reminder', seq: 4, at: 1000, delivered_at: 1000, state: 'observed', delivery_attempts: [1], session_id: 'session' },
    // A delivered reminder whose terminal fact was torn: observed must become nudged.
    ...(injected ? [accept(5, injectedInput({ ts: stamp(5), reminder_for: 4 })), fixedRecord(5), deliveredRecord(5)] : []),
    accept(7), fixedRecord(7), deliveredRecord(7),
    accept(8, reactionInput()), fixedRecord(8), deliveredRecord(8),
    accept(9, heldSlackInput(memoryHold(COMPACTION_TIME), compactionSlack(9))), withdrawnRecord(9, 1003),
    { v: 1, kind: 'accepted', seq: 10, compact: 'key', key: compactionSlack(10).key!, received_at: 1000, delivered_at: 1001 },
    { v: 1, kind: 'accepted', seq: 11, compact: 'reaction-key', reaction_key: reactionInput({ ts: stamp(11) }).reaction_key, received_at: 1000, closed_at: 1001 },
    accept(12, reactionInput({ ts: stamp(12) })), { v: 1, kind: 'withdrawn', seq: 12, at: 1001, reason: 'server-post' },
    accept(13), sentRecord(13, 4), { v: 1, kind: 'refused', seq: 13, attempt: 4, at: 1001 },
    { v: 1, kind: 'accepted', seq: 20, compact: 'allocation', ...(injected ? { injected_ts: '1700000009.999999' } : {}) },
  ]
  return pairs ? records : records.filter(record => record.kind !== 'submitted')
}

/** Many small retained records plus a long single-item history; no giant native stringify. */
export function largeCompactionRecords(): QueueRecord[] {
  const records: QueueRecord[] = []
  for (let seq = 1; seq <= 4096; seq++) records.push(acceptedRecord(seq, injectedInput({ ts: stamp(seq), text: `item ${seq}: ` + 'é🙂'.repeat(20) }), 1000))
  records.push(fixedRecord(1), fixedRecord(2), compactionPair(2), compactionPair(1))
  for (let i = 0; i < 4096; i++) records.push(noticedRecord(1, 1000 + i))
  return records
}

const nativeImmediate = globalThis.setImmediate
export const compactionTurn = () => new Promise<void>(resolve => nativeImmediate(resolve))
/** Maximum probe-held preparation continuations released by one pump.
 * Current fixtures need at most 1000 releases, unchanged by extra native turns;
 * 4096 is the next power of two above four times that measured maximum.
 * Native I/O waits never consume this deterministic work budget. */
export const COMPACTION_PUMP_LIMIT = 4096

/** Hold callbacks only in the explicitly owned compaction's async context.
 * run() owns preparation/rewrite and their async continuations. Hooks launching
 * independent work must use outside() around the launch (including registering
 * its continuations), so that work does not inherit ownership. Exiting restores
 * the compaction's context; its subsequent yields remain owned. Preparation and
 * rewrite boundaries stay distinct, and all filesystem work stays real. */
export function compactionProbe() {
  let armed = false, writing = false
  const owner = new AsyncLocalStorage<boolean>()
  const outside = <T>(operation: () => T): T => owner.exit(operation)
  const pending: Array<{ resume(): void; kind: 'paused' | 'rewrite' }> = []
  let changed = Promise.withResolvers<void>()
  const notify = () => { const previous = changed; changed = Promise.withResolvers<void>(); previous.resolve() }
  const images: Array<{ path: string; chunks: readonly Uint8Array[]; chunked: boolean }> = []
  let onRewrite: (() => void) | undefined
  const create = journal.createDurableJournal
  const factory = spyOn(journal, 'createDurableJournal').mockImplementation(options => {
    const actual = create(options)
    return { ...actual,
      rewrite(...args: Parameters<typeof actual.rewrite>) {
        if (armed && owner.getStore()) { writing = true; images.push({ path: args[0], chunks: [args[1]], chunked: false }); notify(); outside(() => onRewrite?.()) }
        return actual.rewrite(...args)
      },
      rewriteChunks(...args: Parameters<typeof actual.rewriteChunks>) {
        if (armed && owner.getStore()) { writing = true; images.push({ path: args[0], chunks: args[1], chunked: true }); notify(); outside(() => onRewrite?.()) }
        return actual.rewriteChunks(...args)
      },
    }
  })
  const immediate = spyOn(globalThis, 'setImmediate').mockImplementation(((callback: (...args: unknown[]) => void, ...args: unknown[]) => {
    if (!armed || !owner.getStore()) return nativeImmediate(callback, ...args)
    const held = { resume: () => owner.run(true, () => callback(...args)), kind: writing ? 'rewrite' as const : 'paused' as const }
    pending.push(held); notify()
    // The owned journal yield/failure callbacks ignore the Immediate handle.
    // A resource-free handle keeps cancellation available without a native hop.
    return { ref() { return this }, unref() { return this }, hasRef: () => false,
      [Symbol.dispose]() { const index = pending.indexOf(held); if (index >= 0) pending.splice(index, 1) },
    }
  }) as typeof setImmediate)
  return {
    images,
    outside,
    run<T>(operation: () => T): T { return owner.run(true, operation) },
    get paused() { return pending.length > 0 },
    get writing() { return writing },
    async next(work: Promise<unknown>): Promise<'paused' | 'rewrite' | 'done'> {
      for (;;) {
        const notification = changed.promise
        if (pending.length) return pending[0]!.kind
        if (!armed) { await work; return 'done' }
        // Includes load/rollback I/O before the first preparation yield.
        const event = await Promise.race([notification.then(() => 'changed'), work.then(() => 'done')])
        if (event === 'done') return 'done'
      }
    },
    arm(beforeRewrite?: () => void) { armed = true; writing = false; images.length = 0; onRewrite = beforeRewrite },
    release() { pending.shift()?.resume() },
    restore() { armed = false; for (const held of pending.splice(0)) held.resume(); notify(); immediate.mockRestore(); factory.mockRestore() },
  }
}

/** Visit each held yield. A false callback leaves that yield held for an
 * assertion/cancellation; otherwise the bound counts only released yields.
 * Owned rewrite callbacks have their own bound and never invoke the preparation
 * callback. Actual I/O waits use work/notifications, not native polling. */
export async function pumpCompactionPreparation(probe: Pick<ReturnType<typeof compactionProbe>, 'next' | 'release'>, work: Promise<unknown>,
  paused: () => void | boolean | Promise<void | boolean> = () => {}, limit = COMPACTION_PUMP_LIMIT) {
  let released = 0, rewritten = 0
  for (;;) {
    const step = await probe.next(work)
    if (step === 'rewrite') {
      if (rewritten === limit) throw new Error('compaction rewrite yield limit exceeded')
      probe.release(); rewritten++; continue
    }
    if (step !== 'paused') { await work; return }
    if (released === limit) throw new Error('compaction preparation yield limit exceeded')
    if (await paused() === false) return
    probe.release(); released++
  }
}

/** Count preparation input visits, ordering key accesses and encoding calls.
 * Proxies preserve the records/keys' values and only observe seq reads on the
 * pass's item view. Map.get observes the physical-order comparator's keys.
 * Two key accesses per merge output is conservative; comparator-free tail
 * copies do not add accesses. Iterator visits cover the long-history walks. */
export function compactionWorkCounter() {
  let phase = '', active = false, visits = 0, itemKeys = 0, positionKeys = 0, records = 0, fragments = 0, maxFragment = 0
  const samples: Array<{ phase: string; visits: number; itemKeys: number; positionKeys: number; records: number; fragments: number; maxFragment: number }> = []
  const scope = spyOn(attribution, 'createTestSyncWorkScope').mockImplementation(() => ({
    phase(next) { phase = next }, pause() {}, resume() {}, stop() { phase = '' },
  }))
  const start = spyOn(attribution, 'testSyncWorkStart').mockImplementation(() => {
    active = phase === 'queue-phase-selection' || phase === 'queue-phase-stringify'
    return undefined
  })
  const end = spyOn(attribution, 'testSyncWorkEnd').mockImplementation((_, marker) => {
    active = false
    if (marker !== 'queue-compact-selection' && marker !== 'queue-compact-stringify') return
    samples.push({ phase: marker, visits, itemKeys, positionKeys, records, fragments, maxFragment })
    visits = itemKeys = positionKeys = records = fragments = maxFragment = 0
  })
  const selecting = () => active && phase === 'queue-phase-selection'
  const acceptedViews = new WeakMap<object, object>()
  const itemViews = new WeakMap<object, object>(), observedItems = new WeakSet<object>()
  function observeItem(item: object) {
    if (observedItems.has(item)) return item
    const previous = itemViews.get(item)
    if (previous) return previous
    const view = new Proxy(item, { get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver)
      if (key !== 'accepted' || typeof value !== 'object' || value === null) return value
      let view = acceptedViews.get(value)
      if (!view) {
        view = new Proxy(value, { get(target, key, receiver) {
          if (selecting() && key === 'seq') itemKeys++
          return Reflect.get(target, key, receiver)
        } })
        acceptedViews.set(value, view)
      }
      return view
    } })
    itemViews.set(item, view); observedItems.add(view)
    return view
  }
  function observe<T extends Iterator<unknown>>(iterator: T): T {
    const next = iterator.next.bind(iterator)
    Object.defineProperty(iterator, 'next', { value() {
      const result = next()
      if (selecting() && !result.done) {
        visits++
        if (result.value && typeof result.value === 'object' && 'accepted' in result.value) result.value = observeItem(result.value)
      }
      return result
    } })
    return iterator
  }
  const arrayIterator = Array.prototype[Symbol.iterator], values = Map.prototype.values, keys = Map.prototype.keys
  const arrays = spyOn(Array.prototype, Symbol.iterator).mockImplementation(function<T>(this: T[]) { return observe(arrayIterator.call(this)) })
  const mapValues = spyOn(Map.prototype, 'values').mockImplementation(function<K, V>(this: Map<K, V>) { return observe(values.call(this)) })
  const mapKeys = spyOn(Map.prototype, 'keys').mockImplementation(function<K, V>(this: Map<K, V>) { return observe(keys.call(this)) })
  const get = Map.prototype.get
  const mapGet = spyOn(Map.prototype, 'get').mockImplementation(function<K, V>(this: Map<K, V>, key: K) {
    if (selecting() && key && typeof key === 'object' && 'kind' in key) positionKeys++
    return get.call(this, key)
  })
  const stringify = JSON.stringify, encodeInto = TextEncoder.prototype.encodeInto
  const json = spyOn(JSON, 'stringify').mockImplementation(((...args: Parameters<typeof JSON.stringify>) => {
    if (active && phase === 'queue-phase-stringify') records++
    return stringify(...args)
  }) as typeof JSON.stringify)
  const encoder = spyOn(TextEncoder.prototype, 'encodeInto').mockImplementation(function(this: TextEncoder, source: string, destination: Uint8Array) {
    if (active && phase === 'queue-phase-stringify') { fragments++; maxFragment = Math.max(maxFragment, source.length) }
    return encodeInto.call(this, source, destination)
  })
  return { samples, restore() {
    active = false
    encoder.mockRestore(); json.mockRestore(); mapGet.mockRestore(); mapKeys.mockRestore(); mapValues.mockRestore(); arrays.mockRestore()
    end.mockRestore(); start.mockRestore(); scope.mockRestore()
  } }
}
