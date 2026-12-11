/** b.sj1: a recovered Journal must keep the reporter's publication subscription.
 * No engine events mask missing queue notifications after the initial notice. */
import { expect, test } from 'bun:test'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDeliveryQueue } from '../src/delivery-queue.ts'
import { DELIVERY_ROW_POLL_MS, DELIVERY_STUCK_AFTER_MS } from '../src/delivery-constants.ts'
import { buildDeliveryStuckNotice } from '../src/delivery-notices.ts'
import { formatPersonaNotice } from '../src/persona-notifier.ts'
import { makeDeliveryNoticeHarness, type DeliveryNoticeHarness } from './test-helpers/delivery-notices.ts'
import { acceptedRecord, slackInput, fixedRecord, seedQueue, deliveredRecord, queuePath } from './test-helpers/delivery-queue.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { durableIo } from './test-helpers/durable-io.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

test.each(['ordinary-load', 'late-read-recovery', 'damaged-replay-recovery'] as const)('%s: durable Progress alone rearms a new full Stall', async mode => {
  const root = fs.mkdtempSync(join(tmpdir(), 'stall-journal-recovery-'))
  const clock = createFakeClock()
  const input = slackInput({ text: 'private recovered journal body' })
  seedQueue(root, [acceptedRecord(1, input, clock.now()), fixedRecord(1, ['one', 'two', 'three']),
    ...(mode === 'damaged-replay-recovery' ? ['not-json\n'] : [])])
  let readsFail = mode !== 'ordinary-load', refusedReads = 0
  const journalPath = queuePath(root)
  const io = durableIo({ base: { ...fs, readFileSync: ((path: fs.PathOrFileDescriptor, ...args: unknown[]) => {
    if (readsFail && String(path) === journalPath) {
      refusedReads++
      throw Object.assign(new Error('injected startup journal read failure'), { code: 'EIO' })
    }
    return (fs.readFileSync as Function)(path, ...args)
  }) as typeof fs.readFileSync } })
  clock.settleOn(io)
  const queue = createDeliveryQueue({ stateDir: root, now: clock.now, fs: io.fs })
  let n: DeliveryNoticeHarness | undefined
  try {
    await queue.start()
    expect(queue.keys()).toContain('alpha')
    expect(queue.items('alpha')).toHaveLength(mode === 'ordinary-load' ? 1 : 0)
    expect(refusedReads > 0).toBe(mode !== 'ordinary-load')
    // Enroll on the startup Journal before either late load branch replaces it.
    n = await makeDeliveryNoticeHarness({ queue, clock })
    readsFail = false
    await queue.compact('alpha')
    n.reporting.check('alpha') // ordinary recovered enrollment, before any notice
    expect(queue.item('alpha', 1)!.fixed!.parts).toEqual(['one', 'two', 'three'])
    expect(queue.item('alpha', 1)!.delivered).toBe(false)
    const quarantine = fs.readdirSync(join(root, 'queue')).filter(name => name.startsWith('alpha.unreadable-'))
    expect(quarantine).toHaveLength(mode === 'damaged-replay-recovery' ? 1 : 0)
    if (mode === 'damaged-replay-recovery')
      expect(fs.readFileSync(join(root, 'queue', quarantine[0]!), 'utf8')).toBe('not-json\n')

    const expected = (at: number) => formatPersonaNotice(n!.config.personas[0]!, buildDeliveryStuckNotice(n!.ref(), 'alpha', 1,
      at, 'stalled', 1, false, undefined,
      { ts: input.ts!, stallMs: DELIVERY_STUCK_AFTER_MS, reason: { kind: 'wait', engine: 'state' } }))
    await clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(n.h.posts('alpha')).toEqual([])
    await clock.advance(1); await n.flush()
    const first = expected(clock.now())
    expect(n.h.posts('alpha').map(post => post.text)).toEqual([first])
    expect(clock.pendingCount()).toBe(0) // the real subscription now owns rearm

    await clock.advance(DELIVERY_ROW_POLL_MS)
    const progressedAt = clock.now()
    await queue.append('alpha', deliveredRecord(1, progressedAt, { receipt: { path: join(root, 'receipt.jsonl'), uuid: 'recovered-part-one' } }))
    // Only settle publication/I/O. No reporting.check, wait or engine event:
    // the queue subscription itself must see this new durable part.
    await n.flush()
    expect(queue.item('alpha', 1)!.records.filter(record => record.kind === 'delivered')).toHaveLength(1)
    expect(queue.item('alpha', 1)!.delivered).toBe(false)
    expect(queue.openCount('alpha')).toBe(1)
    expect(n.h.posts('alpha').map(post => post.text)).toEqual([first])
    await clock.advance(DELIVERY_STUCK_AFTER_MS - 1)
    expect(n.h.posts('alpha').map(post => post.text)).toEqual([first])
    await clock.advance(1); await n.flush()
    expect(clock.now()).toBe(progressedAt + DELIVERY_STUCK_AFTER_MS)
    const second = expected(clock.now())
    expect(n.h.posts('alpha').map(post => post.text)).toEqual([first, second])
    await clock.advance(30 * 60_000); await n.flush()
    expect(n.h.posts('alpha').map(post => post.text)).toEqual([first, second])
    expect(n.h.posts('beta')).toEqual([])
    expect(n.h.posts('alpha').every(post => post.channel === 'C0ALPHA01')).toBe(true)
    expect(clock.pendingCount()).toBe(0)
    const captured = { posts: n.h.allPosts(), logs: [...n.logs, ...n.h.logs, ...n.rig.lines] }
    assertNoLeak(captured)
    expect(JSON.stringify(captured)).not.toContain(input.text)
    expect(JSON.stringify(n.h.allPosts())).not.toContain(root)
  } finally {
    readsFail = false
    try { await n?.cleanup() }
    finally {
      try { await queue.stop() }
      finally { fs.rmSync(root, { recursive: true, force: true }) }
    }
    await clock.flush()
    expect(clock.pendingCount()).toBe(0)
  }
})
