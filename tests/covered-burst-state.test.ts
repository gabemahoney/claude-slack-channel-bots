import { afterEach, describe, expect, test } from 'bun:test'
import type { SendKeysParams } from 'agent-director'
import type { SubmittedRecord } from '../src/delivery-queue.ts'
import type { BusyDeliveryLookup, BusyDeliveryResult } from '../src/ad-busy-send-types.ts'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { makeCoveredAdSim, type CoveredPair } from './test-helpers/covered-ad-sim.ts'
import { cannedDeliveryLookup, errCallTimeout, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { heldSlackInput, postHold } from './test-helpers/delivery-queue.ts'
import { makeDeliveryNoticeHarness } from './test-helpers/delivery-notices.ts'
import { failFileSyncs } from './test-helpers/durable-io.ts'

type Timing = 'next_step' | 'after_turn'
const rigs: EngineHarness[] = []
afterEach(async () => { await Promise.all(rigs.splice(0).map(h => h.cleanup())) })
async function rig(timing: Timing, options: Pick<NonNullable<Parameters<typeof makeEngineHarness>[0]>, 'queueFs'> = {}) {
  let h!: EngineHarness
  const notices: string[] = [], noticeTimes: number[] = [], info: string[] = []
  const hooks: {
    get?: () => void
    send?: (params: SendKeysParams) => Promise<BusyDeliveryResult | Error | undefined>
    lookup?: (pair: CoveredPair) => Promise<BusyDeliveryLookup | Error | undefined>
  } = {}
  const sends: { at: number; params: SendKeysParams }[] = []
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  const client = makeStubClient({
    getFn: () => { hooks.get?.(); return h.p().row },
    async sendKeysFn(params) {
      sends.push({ at: h.clock.now(), params: structuredClone(params) })
      const answer = await hooks.send?.(params)
      return answer ?? ad.sendKeysFn(params)
    },
    async getDeliveryFn(pair) { return await hooks.lookup?.(pair) ?? ad.getDeliveryFn(pair) },
  })
  h = await makeEngineHarness({ ...options, busySendTiming: () => timing, clientFor: async () => client,
    onInfo: (_key, message) => info.push(message), onCoveredBlocked: (_key, message) => { notices.push(message); noticeTimes.push(h.clock.now()) } })
  rigs.push(h); h.p().row.busy_send = 'covered'; h.p().row.state = 'working'
  return { h, ad, hooks, sends, notices, noticeTimes, info }
}
type Rig = Awaited<ReturnType<typeof rig>>
const intents = (h: EngineHarness) => h.records().filter((r): r is SubmittedRecord => r.kind === 'submitted')
async function seed(r: Rig, timing: Timing, order: number[]) {
  for (const seq of order) {
    const item = r.h.queue.item('alpha', seq)!
    const s: SubmittedRecord = { v: 1, kind: 'submitted', seq, part: 1, attempt: item.nextAttempt, at: 1000,
      caller_uuid: r.h.queue.callerUuid!(), delivery_request_id: `cscb/alpha/state-${seq}/1`,
      instance_id: r.h.p().row.instance_id, session_id: r.h.p().row.session_id }
    await r.h.queue.append('alpha', s)
    await r.ad.sendKeysFn({ instance_id: s.instance_id, caller_uuid: s.caller_uuid, delivery_request_id: s.delivery_request_id,
      text: item.fixed!.parts[0], send_mode: timing === 'next_step' ? 'steer_turn' : 'wait_turn', confirmed_delivery: true })
  }
  r.ad.calls.length = 0
}

describe.each(['next_step', 'after_turn'] as const)('SR-15 per-Pair state (%s)', timing => {
  test('recovery looks up before each same-Pair repeat and enforces the five-repeat backoff bound', async () => {
    const r = await rig(timing), { h, ad, hooks, sends, notices, noticeTimes } = r
    await h.accept('unknown'); await h.accept('behind'); await seed(r, timing, [1])
    const pair = ad.admissions[0]!.pair
    ad.lookup(pair, cannedDeliveryLookup(null, 'unknown'))
    const observations: string[] = []
    hooks.lookup = async p => { observations.push(`lookup:${p.delivery_request_id}`); return undefined }
    hooks.send = async p => { observations.push(`repeat:${p.delivery_request_id}`); return errCallTimeout('send-keys') }
    await h.tick(); await h.advance(200000)
    expect(sends).toHaveLength(5)
    expect(sends.every(s => s.params.caller_uuid === pair.caller_uuid && s.params.delivery_request_id === pair.delivery_request_id)).toBe(true)
    const gaps = sends.slice(1).map((s, n) => s.at - sends[n]!.at)
    for (const [n, expected] of [5000, 10000, 20000, 40000].entries()) {
      expect(gaps[n]!).toBeGreaterThanOrEqual(expected); expect(gaps[n]!).toBeLessThanOrEqual(expected + 1000)
    }
    for (let n = 0; n < observations.length; n++) if (observations[n]!.startsWith('repeat:')) expect(observations[n - 1]).toBe(`lookup:${pair.delivery_request_id}`)
    expect(intents(h)).toHaveLength(1)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('repeat limit')
    expect(noticeTimes[0]! - sends[4]!.at).toBeGreaterThanOrEqual(60000)
    expect(noticeTimes[0]! - sends[4]!.at).toBeLessThanOrEqual(61000)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    await h.restartServer(); await h.tick(); await h.advance(1000)
    expect(sends).toHaveLength(6)
    expect(sends[5]!.params.delivery_request_id).toBe(pair.delivery_request_id)
  })

  test.each(['Held', 'completed'] as const)('an unknown Pair is never repeated behind a Proven later Pair (%s), even with a released earlier item', async later => {
    const r = await rig(timing), { h, ad, sends, notices } = r
    for (const body of ['released earlier', 'unknown B', 'Proven C']) await h.accept(body)
    await seed(r, timing, [2, 3])
    if (later === 'completed') await h.queue.append('alpha', { v: 1, kind: 'delivered', seq: 3, part: 1, at: 0,
      receipt: { path: 'agent-director:get-delivery', uuid: ad.admissions[1]!.pair.delivery_request_id },
      ad: { launch_token: 'later-own-launch', session_id: h.p().row.session_id, evidence_kind: 'exact_intake' } })
    ad.lookup(ad.admissions[0]!.pair, cannedDeliveryLookup(null, 'unknown'))
    await h.tick(); await h.advance(60000)
    expect(sends).toEqual([])
    expect(h.records().filter(r => r.kind === 'submission-blocked').map(r => r.seq)).toEqual([2])
    expect(notices).toHaveLength(1)
    expect(intents(h).map(s => s.seq)).toEqual([2, 3])
  })

  test('unknown repeat counts survive another Pair becoming the engine target', async () => {
    const r = await rig(timing), { h, ad, hooks, sends } = r
    await h.accept('first'); await h.accept('second'); await seed(r, timing, [1, 2])
    const [a, b] = ad.admissions
    ad.lookup(a!.pair, cannedDeliveryLookup(null, 'unknown')); ad.lookup(b!.pair, cannedDeliveryLookup(null, 'unknown'))
    hooks.send = async () => errCallTimeout('send-keys')
    await h.tick(); await h.advance(16000)
    expect(sends.filter(s => s.params.delivery_request_id === a!.pair.delivery_request_id)).toHaveLength(3)
    expect(sends.filter(s => s.params.delivery_request_id === b!.pair.delivery_request_id)).toHaveLength(0)
    ad.lookup(a!.pair)
    await h.advance(65000)
    expect(sends.some(s => s.params.delivery_request_id === b!.pair.delivery_request_id)).toBe(true)
    // Losing A's proof again cannot reset its already spent repeat allowance.
    ad.lookup(a!.pair, cannedDeliveryLookup(null, 'unknown'))
    h.p().row.session_id = 'changed-session'
    await h.advance(200000)
    expect(sends.filter(s => s.params.delivery_request_id === a!.pair.delivery_request_id).length).toBeLessThanOrEqual(5)
    expect(sends.filter(s => s.params.delivery_request_id === b!.pair.delivery_request_id).length).toBeLessThanOrEqual(5)
    expect(intents(h)).toHaveLength(2)
  })

  test('adWait belongs to the oldest unresolved Pair in Pair order, not queue order or the latest Held reply', async () => {
    const r = await rig(timing), { h, ad } = r
    for (const body of ['A', 'B', 'C']) await h.accept(body)
    await seed(r, timing, [2, 3, 1])
    ad.setResult(ad.admissions[0]!.pair, { wait: { reason: 'turn_running', since: '' } })
    ad.setResult(ad.admissions[1]!.pair, { wait: { reason: 'earlier_message', since: '' } })
    ad.setResult(ad.admissions[2]!.pair, { wait: { reason: 'permission_request', since: '' } })
    await h.tick()
    expect(h.engine.status('alpha')?.adWait).toBe('turn_running')
    ad.setResult(ad.admissions[0]!.pair, { class: 'delivered_confirmed', final: true, reason: 'exact_intake', launch_token: 'B-launch', wait: null })
    await h.advance(1000)
    expect(h.engine.status('alpha')?.adWait).toBe('earlier_message')
  })

  test('blocked notices deduplicate independently for each Pair', async () => {
    const r = await rig(timing), { h, ad, notices } = r
    await h.accept('A'); await h.accept('B'); await seed(r, timing, [1, 2])
    for (const m of ad.admissions) ad.setResult(m.pair, { class: 'not_started', final: true, reason: 'unsafe_stop', resend_safe: false, retry_with: 'none', wait: null })
    await h.tick(); await h.advance(10000)
    expect(h.records().filter(r => r.kind === 'submission-blocked').map(r => r.seq)).toEqual([1, 2])
    expect(notices).toHaveLength(2)
  })

  test('Q1: a change seen on the last pre-dispatch read revalidates earlier Pairs once per observation epoch', async () => {
    const r = await rig(timing), { h, ad, hooks, sends } = r
    await h.accept('earlier A'); await h.accept('earlier B'); await seed(r, timing, [1, 2]); await h.tick()
    let changed = false, changedAt = -1
    hooks.get = () => {
      // The intent exists; this is the final pre-dispatch read for item 3.
      if (!changed && intents(h).some(s => s.seq === 3)) { changed = true; changedAt = ad.calls.length; h.p().row.session_id = 'new-session' }
    }
    // Add fresh work after a Held result already established proof for item 1.
    await h.accept('new part'); await h.accept('newest'); await h.advance(2000)
    expect(changed).toBe(true)
    const newSends = sends.filter(s => s.params.text === 'new part')
    expect(newSends).toHaveLength(1)
    const afterChange = ad.calls.slice(changedAt)
    const sendAt = afterChange.findIndex(c => c.verb === 'send-keys' && (c.params as SendKeysParams).text === 'new part')
    expect(afterChange.slice(0, sendAt).filter(c => c.verb === 'get-delivery').map(c => (c.params as CoveredPair).delivery_request_id)).toEqual(ad.admissions.slice(0, 2).map(m => m.pair.delivery_request_id))
    for (const earlier of ad.admissions.slice(0, 2)) {
      const lookupAt = afterChange.findIndex(c => c.verb === 'get-delivery' && (c.params as CoveredPair).delivery_request_id === earlier.pair.delivery_request_id)
      expect(lookupAt).toBeGreaterThanOrEqual(0)
      expect(sendAt).toBeGreaterThan(lookupAt)
    }
    const afterSweep = ad.calls.length
    await h.advance(2000)
    expect(ad.calls.slice(afterSweep).filter(c => c.verb === 'get-delivery').map(c => (c.params as CoveredPair).delivery_request_id)).toEqual(Array(2).fill(ad.admissions[0]!.pair.delivery_request_id))
    expect(ad.admissions.map(m => m.body)).toEqual(['earlier A', 'earlier B', 'new part', 'newest'])
    expect(sends).toHaveLength(2)
  })

  test.each(['submitted', 'delivered'] as const)('a failed %s append resumes without losing sibling custody or repeating delivery', async kind => {
    const { h, ad, sends } = await rig(timing)
    for (const body of ['A', 'B', 'C']) await h.accept(body)
    if (kind === 'submitted') h.failAppend('submitted')
    await h.tick()
    if (kind === 'submitted') expect(sends).toEqual([])
    await h.advance(5000)
    expect(ad.admissions.map(m => m.body)).toEqual(['A', 'B', 'C'])
    if (kind === 'delivered') h.failAppend('delivered')
    ad.turnEnd(); await h.advance(1000)
    await h.advance(10000)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2, 3])
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2, 3])
    expect(sends).toHaveLength(3)
    expect(h.errors.length).toBeGreaterThan(0)
  })

  test.each(['submitted', 'delivered'] as const)('a real queue fsync failure while saving %s preserves ordered custody on retry', async kind => {
    let fail = false
    const { h, ad, sends } = await rig(timing, { queueFs: failFileSyncs(() => fail, 'EIO covered fsync') })
    for (const body of ['A', 'B', 'C']) await h.accept(body)
    // Arm after caller identity publication, so the failed sync belongs to
    // the intent/completion journal, rather than the independent UUID file.
    h.queue.callerUuid!()
    if (kind === 'submitted') fail = true
    await h.tick()
    if (kind === 'submitted') expect(sends).toEqual([])
    fail = false; await h.advance(10000)
    expect(ad.admissions.map(m => m.body)).toEqual(['A', 'B', 'C'])
    if (kind === 'delivered') fail = true
    ad.turnEnd(); await h.advance(1000)
    if (kind === 'delivered') expect(h.events.filter(e => e.type === 'item-delivered')).toEqual([])
    fail = false; await h.advance(10000)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2, 3])
    expect(h.events.filter(e => e.type === 'item-delivered').map(e => e.seq)).toEqual([1, 2, 3])
    expect(sends).toHaveLength(3)
    expect(h.errors.length).toBeGreaterThan(0)
  })

  test('a lost admission reply is looked up before successors and never creates a second intake', async () => {
    const { h, ad, sends } = await rig(timing)
    ad.loseNextReply()
    for (const body of ['A', 'B', 'C']) await h.accept(body)
    await h.tick()
    expect(ad.admissions.map(m => m.body)).toEqual(['A'])
    await h.advance(1000)
    expect(ad.admissions.map(m => m.body)).toEqual(['A', 'B', 'C'])
    const first = ad.admissions[0]!.pair.delivery_request_id
    const lookupAt = ad.calls.findIndex(c => c.verb === 'get-delivery' && (c.params as CoveredPair).delivery_request_id === first)
    const successorAt = ad.calls.findIndex(c => c.verb === 'send-keys' && (c.params as SendKeysParams).text === 'B')
    expect(lookupAt).toBeGreaterThanOrEqual(0); expect(successorAt).toBeGreaterThan(lookupAt)
    ad.turnEnd(); await h.advance(1000)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2, 3])
    expect(sends).toHaveLength(3)
  })

  test('abandoning one of several Held Pairs keeps sibling proof, waits and completions', async () => {
    const { h, ad, sends } = await rig(timing)
    for (const body of ['A', 'B', 'C']) await h.accept(body)
    await h.tick()
    expect(ad.held()).toHaveLength(3)
    const first = ad.admissions[0]!.pair.delivery_request_id
    expect(await h.engine.abandonHead('alpha', 1)).toBe('abandoned')
    const after = ad.calls.length
    ad.turnEnd(); await h.advance(1000)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([2, 3])
    expect(ad.calls.slice(after).filter(c => c.verb === 'get-delivery').every(c => (c.params as CoveredPair).delivery_request_id !== first)).toBe(true)
    expect(h.records().filter(r => r.kind === 'refused')).toEqual([])
    expect(sends).toHaveLength(3)
  })

  test.each(['uncertain', 'blocked', 'held legacy', 'Post Hold'] as const)('abandoning %s removes only its barrier and lets successors submit and complete', async kind => {
    const r = await rig(timing), { h, ad, sends } = r
    if (kind === 'Post Hold') {
      const input = heldSlackInput(postHold(h.clock.now()))
      await h.queue.acceptDecided('alpha', input.key, () => ({ store: input }), undefined)
    } else await h.accept('abandon me')
    await h.accept('surviving B'); await h.accept('surviving C')
    if (kind === 'held legacy') await h.queue.append('alpha', { v: 1, kind: 'sent', seq: 1, part: 1, attempt: 1,
      send_kind: 'text', at: 0, session_id: h.p().row.session_id, transcript_path: '', transcript_size: 0 })
    if (kind === 'uncertain' || kind === 'blocked') {
      await seed(r, timing, [1])
      ad.lookup(ad.admissions[0]!.pair, cannedDeliveryLookup(null, 'retention_expired'))
      if (kind === 'blocked') await h.queue.append('alpha', { v: 1, kind: 'submission-blocked', seq: 1, attempt: 1, at: 0, reason: 'operator block' })
    }
    await h.tick()
    expect(sends).toEqual([])
    expect(await h.engine.abandonHead('alpha', 1)).toBe('abandoned')
    const after = ad.calls.length
    h.engine.wake('alpha'); await h.tick(); await h.advance(1000)
    expect(ad.admissions.slice(kind === 'uncertain' || kind === 'blocked' ? 1 : 0).map(m => m.body)).toEqual(['surviving B', 'surviving C'])
    if (kind === 'uncertain' || kind === 'blocked') expect(ad.calls.slice(after).filter(c => c.verb === 'get-delivery').every(c => (c.params as CoveredPair).delivery_request_id !== ad.admissions[0]!.pair.delivery_request_id)).toBe(true)
    ad.turnEnd(); await h.advance(1000)
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([2, 3])
    expect(h.records().filter(r => r.kind === 'refused' && r.seq === 1)).toEqual([])
  })

  test('forget cancels a deferred old-lifetime Final; a new lifetime re-looks up each Pair', async () => {
    const r = await rig(timing), { h, ad, hooks } = r
    await h.accept('A'); await h.accept('B'); await seed(r, timing, [1, 2])
    let release!: (value: BusyDeliveryLookup) => void, entered = false
    const deferred = new Promise<BusyDeliveryLookup>(resolve => { release = resolve })
    hooks.lookup = async () => { entered = true; return deferred }
    const tick = h.tick()
    await h.clock.flush(); expect(entered).toBe(true)
    const forgetting = h.engine.forget('alpha')
    ad.turnEnd()
    release(cannedDeliveryLookup(ad.result(ad.admissions[0]!.pair)!))
    await tick; await forgetting
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    expect(h.events.filter(e => e.type === 'item-delivered')).toEqual([])
    expect(h.engine.status('alpha')).toBeUndefined()
    hooks.lookup = undefined; ad.calls.length = 0
    h.engine.wake('alpha'); await h.tick()
    expect(ad.calls.filter(c => c.verb === 'get-delivery').map(c => (c.params as CoveredPair).delivery_request_id)).toEqual(ad.admissions.map(m => m.pair.delivery_request_id))
    expect(h.records().filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2])
  })
})

describe('SR-15.11 abandonment notice meaning', () => {
  test.each(['held', 'uncertain', 'never submitted'] as const)('%s custody reports the appropriate local outcome without exposing message text', async kind => {
    const r = await makeDeliveryNoticeHarness()
    try {
      const item = await r.accept({ text: 'PRIVATE submitted message' })
      await r.queue.append(r.alpha, { v: 1, kind: 'fixed', seq: item.accepted.seq, parts: ['PRIVATE submitted message'] })
      if (kind !== 'never submitted') await r.queue.append(r.alpha, { v: 1, kind: 'submitted', seq: item.accepted.seq, part: 1, attempt: 1, at: 0,
        caller_uuid: r.queue.callerUuid!(), delivery_request_id: 'cscb/notice/part/1', instance_id: `cscb_${r.alpha}`, session_id: 'session' })
      if (kind === 'uncertain') await r.queue.append(r.alpha, { v: 1, kind: 'submission-blocked', seq: item.accepted.seq, attempt: 1, at: 0, reason: 'lookup-unknown' })
      expect(await r.queue.abandon(r.alpha, item.accepted.seq, r.h.clock.now())).toBe('abandoned')
      r.reporting.engineEvent({ type: 'item-abandoned', key: r.alpha, seq: item.accepted.seq, at: r.h.clock.now() })
      await r.flush()
      const text = r.h.posts(r.alpha).map(p => p.text).join('\n')
      if (kind === 'never submitted') expect(text).toContain('was not delivered')
      else { expect(text).toMatch(/may still arrive/i); expect(text).toMatch(/stopped.*deliver/i) }
      expect(text).not.toContain('PRIVATE submitted message')
      expect(text).not.toContain('abandon-message')
    } finally { await r.cleanup() }
  })
})
