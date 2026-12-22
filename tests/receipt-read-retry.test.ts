import { expect, test } from 'bun:test'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { readReceiptRow, readAdFixture, retryAdRead, isStoreBusyEnvelope } from './integration/fixtures/ad-read-retry.ts'
import { AgentDirectorError } from '../src/agent-director-errors.ts'
import { errStoreBusy, errCallTimeout, errInternal } from './test-helpers/agent-director-stub.ts'
import { expectRejection } from './test-helpers/promise-assertions.ts'

const isBusy = (error: unknown) => isStoreBusyEnvelope(error, AgentDirectorError)
function clock() {
  const time = createFakeClock()
  const waits: number[] = []
  return { now: time.now, sleep: async (ms: number) => { waits.push(ms); await time.advance(ms) }, waits }
}

test('receipt read recovers from one native ErrStoreBusy inside its window', async () => {
  const time = clock(), row = { state: 'waiting', session_id: 'receipt-session' }
  let calls = 0
  const read = async () => {
    if (++calls === 1) { const error = errStoreBusy(); assertNoLeak(error); throw error }
    return row
  }
  expect(await readReceiptRow(read, 20000, isBusy, time)).toBe(row)
  expect(calls).toBe(2)
  expect(time.waits).toEqual([250])
})

test('receipt read stops after five busy answers and preserves the final envelope', async () => {
  const time = clock(), error = errStoreBusy()
  let calls = 0
  const result = readReceiptRow(async () => { calls++; throw error }, 20000, isBusy, time)
  const rejected = await expectRejection(result)
  assertNoLeak(rejected)
  expect(rejected).toBe(error)
  expect(calls).toBe(5)
  expect(time.waits).toEqual([250, 250, 250, 250])
})

test('receipt retry clamps sleep and starts no read at the deadline', async () => {
  const time = clock()
  let calls = 0
  const result = readReceiptRow(async () => { calls++; throw errStoreBusy() }, 100, isBusy, time)
  const rejected = await expectRejection(result)
  assertNoLeak(rejected)
  expect(rejected).toBeInstanceOf(Error)
  expect(calls).toBe(1)
  expect(time.waits).toEqual([100])
  assertNoLeak(await expectRejection(readReceiptRow(async () => { calls++; return {} }, 100, isBusy, time)))
  expect(calls).toBe(1)
})

test.each(['get', 'get-many', 'list', 'status', 'pause'])('%s only retries native busy envelopes on permitted reads', async verb => {
  for (const error of [errStoreBusy(verb), errCallTimeout(verb), errInternal(), { errName: 'ErrStoreBusy' }]) {
    let calls = 0
    const time = clock()
    const result = retryAdRead(verb, async () => { calls++; throw error }, isBusy, Infinity, () => undefined, time)
    const rejected = await expectRejection(result)
    assertNoLeak(rejected)
    expect(rejected).toBe(error)
    expect(calls).toBe(verb !== 'pause' && isBusy(error) ? 5 : 1)
  }
})

test.each(['get', 'get-many', 'list', 'status'])('general fixture %s recovers without changing the answer', async verb => {
  const time = clock(), answer = { state: 'waiting' }
  let calls = 0
  const result = await readAdFixture(verb, async () => {
    if (++calls === 1) throw errStoreBusy(verb)
    return answer
  }, 20000, isBusy, time)
  expect(result).toBe(answer)
  expect(calls).toBe(2)
  expect(time.waits).toEqual([250])
})
