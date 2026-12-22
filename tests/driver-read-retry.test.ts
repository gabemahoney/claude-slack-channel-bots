/** Offline driver observations: injected native errors and virtual time only. */
import { expect, test } from 'bun:test'
import { readDriverRow, waitForDriverState } from './integration/fixtures/driver-read-retry.ts'
import { isStoreBusyEnvelope } from './integration/fixtures/ad-read-retry.ts'
import { AgentDirectorError } from '../src/agent-director-errors.ts'
import { cannedGetResult, errStoreBusy, errInternal } from './test-helpers/agent-director-stub.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { expectRejection } from './test-helpers/promise-assertions.ts'

const isBusy = (error: unknown) => isStoreBusyEnvelope(error, AgentDirectorError)
function clock(start = 0) {
  const time = createFakeClock({ start }), waits: number[] = []
  return { now: time.now, advance: time.advance, waits,
    sleep: async (ms: number) => { waits.push(ms); await time.advance(ms) } }
}
type Row = ReturnType<typeof cannedGetResult>
function observe(kind: 'read' | 'wait', read: () => Promise<Row>, deadline: number, time: ReturnType<typeof clock>) {
  return kind === 'read' ? readDriverRow(read, deadline, isBusy, time)
    : waitForDriverState(read, ['waiting'], deadline, isBusy, time)
}

test.each(['read', 'wait'] as const)('driver %s recovers from busy and returns the identical row object', async kind => {
  const time = clock(), row = cannedGetResult({ instance_id: 'cscb_driver', state: 'waiting' })
  let calls = 0
  const result = await observe(kind, async () => {
    if (++calls === 1) throw errStoreBusy()
    return row
  }, 1000, time)
  expect(result).toBe(row)
  expect(calls).toBe(2)
  expect(time.waits).toEqual([250])
})

test.each(['read', 'wait'] as const)('driver %s exhausts five busy reads and preserves the final native error identity', async kind => {
  const time = clock(), errors = Array.from({ length: 5 }, () => errStoreBusy())
  let calls = 0
  const rejected = await expectRejection(observe(kind, async () => { throw errors[calls++]! }, 5000, time))
  assertNoLeak(rejected)
  expect(rejected).toBe(errors[4])
  expect(calls).toBe(5)
  expect(time.waits).toEqual([250, 250, 250, 250])
})

test.each(['read', 'wait'] as const)('driver %s lets a non-busy rejection escape unchanged', async kind => {
  const time = clock(), error = errInternal()
  let calls = 0
  const rejected = await expectRejection(observe(kind, async () => { calls++; throw error }, 5000, time))
  assertNoLeak(rejected)
  expect(rejected).toBe(error)
  expect(calls).toBe(1)
  expect(time.waits).toEqual([])
})

test.each(['read', 'wait'] as const)('driver %s starts no read at or after the deadline', async kind => {
  for (const start of [100, 101]) {
    const time = clock(start)
    let calls = 0
    const rejected = await expectRejection(observe(kind, async () => {
      calls++; return cannedGetResult({ instance_id: 'cscb_driver', state: 'waiting' })
    }, 100, time))
    assertNoLeak(rejected)
    expect(rejected).toBeInstanceOf(Error)
    expect(calls).toBe(0)
    expect(time.waits).toEqual([])
  }
})

test.each(['read', 'wait'] as const)('driver %s rejects an expected state completing at or after its deadline', async kind => {
  for (const cost of [100, 101]) {
    const time = clock()
    let calls = 0
    const rejected = await expectRejection(observe(kind, async () => {
      calls++; await time.advance(cost)
      return cannedGetResult({ instance_id: 'cscb_driver', state: 'waiting' })
    }, 100, time))
    assertNoLeak(rejected)
    expect(rejected).toBeInstanceOf(Error)
    expect((rejected as Error).message).toBe('AD read deadline expired')
    expect(calls).toBe(1)
    expect(time.waits).toEqual([])
  }
})

test('driver wait keeps busy retries and wrong-state polling inside one deadline with clamped cadence', async () => {
  const time = clock(), starts: number[] = []
  const rejected = await expectRejection(waitForDriverState(async () => {
    starts.push(time.now())
    await time.advance(10)
    if (starts.length === 1) throw errStoreBusy()
    return cannedGetResult({ instance_id: 'cscb_driver', state: 'working' })
  }, ['waiting'], 600, isBusy, time))
  assertNoLeak(rejected)
  expect((rejected as Error).message).toBe('AD row never reached the expected state')
  expect(starts).toEqual([0, 260, 520])
  expect(time.waits).toEqual([250, 250, 70])
  expect(time.now()).toBe(600)
})
