import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { getFailureCount, recordFailure } from '../src/backoff.ts'
import { MCP_SERVER_NAME } from '../src/config.ts'
import { latchRowStateRead } from '../src/conflict-latch.ts'
import { createDeliveryLifecycle, ENTER_DELAY_MS, NOT_NOW_RETRY_MS } from '../src/delivery-engine.ts'
import * as session from '../src/session-manager.ts'
import { personaInstanceId } from '../src/persona-identity.ts'
import { errCallTimeout, errInstanceIdCollision, errSubmissionUnconfirmed, errTmuxSessionConflict } from './test-helpers/agent-director-stub.ts'
import { installRecoverySubmissionInputServices, makeRecoveryHarness, personaOf, personaRow } from './test-helpers/recovery-harness.ts'
import { makeInputHoldFixture } from './test-helpers/ad-input-holds.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { buildAdInputHoldNotice, buildAdInputOutcomeLine } from '../src/ad-input-notices.ts'
import { submissionUnconfirmedFactsOf } from '../src/ad-error-class.ts'
import { errTmuxUnresponsive } from './test-helpers/agent-director-stub.ts'
import { makeQueue } from './test-helpers/delivery-queue.ts'
import { createInputHoldLoader } from '../src/server.ts'
import { balancedAfter, callArguments, callsOf, indicesOf, mainBody, objectProperties, onlyCallArguments, stripComments } from './test-helpers/source-audit.ts'
import { getSessionByPersona, registerSession, unregisterSession } from '../src/registry.ts'
import { makeTransport, makeSessionServer } from './test-helpers/persona-routing-harness.ts'
import { TYPED_RECONNECT_CONFIRM_MS, TYPED_RECONNECT_POLL_MS } from '../src/delivery-constants.ts'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const uncertain = { outcome: 'submission_unconfirmed', keys_sent: true, submission_confirmed: false, enter_may_have_been_sent: true }
const noInput = { outcome: 'not_started', keys_sent: false, submission_confirmed: false, enter_may_have_been_sent: false }
const command = `/mcp reconnect ${MCP_SERVER_NAME}`
const failedReadCases = (['text', 'enter'] as const).flatMap(step => [
  { step, fault: 'timeout', error: () => errCallTimeout('get') },
  { step, fault: 'refusal', error: () => errTmuxSessionConflict('get', 'different-id') },
])

function fixture(step: 'text' | 'enter', details: unknown = uncertain, readFailure?: Error) {
  const h = makeRecoveryHarness({ harnessNow: true })
  const results: unknown[] = []
  cleanups.push(() => { try { assertNoLeak({ captured: h.captured(), results }) } finally { for (const key of h.keys) unregisterSession(key); h.cleanup() } })
  const key = h.keys[0]!, sibling = h.keys[1]!
  let life = createDeliveryLifecycle({ clock: h.clock })
  session.setDeliveryLifecycle(life)
  cleanups.push(async () => { await life.stop(); session.setDeliveryLifecycle(undefined) })
  const row = personaRow(h, key, { state: 'waiting', relay_mode: 'on', busy_send: 'not_covered' })
  row.labels = { ...row.labels, tag_prompt: '1' }
  const otherRow = personaRow(h, sibling, { state: 'waiting', relay_mode: 'on', busy_send: 'not_covered' })
  otherRow.labels = { ...otherRow.labels, tag_prompt: '1' }
  let failed = false, getsAfterError = 0, failedReads = 0, connectOnEnter = false
  function connect(k = key) {
    return registerSession(personaOf(h, k).working_directory, k, makeTransport('typed-reconnect'), makeSessionServer([]))
  }
  const timeline: string[] = []
  h.script({
    getFn: params => {
      timeline.push('get')
      if (failed) {
        getsAfterError++
        if (getsAfterError === 1 && readFailure) { failedReads++; return readFailure }
      }
      return params.instance_id === personaInstanceId(key) ? row : otherRow
    },
    sendKeysFn: params => {
      timeline.push(params.no_enter ? 'text' : 'Enter')
      if (!failed && (step === 'text' ? params.no_enter : params.key === 'Enter')) { failed = true; return errSubmissionUnconfirmed(details) }
      if (connectOnEnter && params.key === 'Enter') connect(params.instance_id === personaInstanceId(key) ? key : sibling)
      return {}
    },
  })
  async function run(k = key, connected = false) {
    connectOnEnter = connected
    const work = session.reconnectMcpWithCause(k, latchRowStateRead('waiting'))
    await h.clock.flush(); await h.clock.advance(ENTER_DELAY_MS + TYPED_RECONNECT_CONFIRM_MS * 2)
    try { const result = await work; results.push(result); return result }
    catch (error) { results.push(error); throw error }
  }
  return { h, key, sibling, row, run, runConnected: (k = key) => run(k, true), connect, timeline, getsAfterError: () => getsAfterError, failedReads: () => failedReads,
    allowInput() { failed = true },
    life: () => life,
    async restartLifecycle() { await life.stop(); life = createDeliveryLifecycle({ clock: h.clock }); session.setDeliveryLifecycle(life) },
  }
}

describe('b.ehz typed reconnect requires a fresh MCP connection', () => {
  test.each(['absent', 'same connected entry', 'distinct disconnected entry'] as const)('%s after accepted text and Enter retains deferred reconnect', async prior => {
    const f = fixture('text')
    f.allowInput()
    const baseline = prior === 'absent' ? undefined : f.connect()
    let expectedEntry = baseline
    if (prior === 'distinct disconnected entry') f.h.script({ sendKeysFn(params) {
      if (params.key === 'Enter') { expectedEntry = f.connect(); expectedEntry.connected = false }
      return {}
    } })
    f.life().defer(f.key)
    const result = await f.run()
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    expect(getSessionByPersona(f.key)).toBe(expectedEntry)
    if (prior === 'distinct disconnected entry') {
      expect(expectedEntry).not.toBe(baseline)
      expect(expectedEntry?.connected).toBe(false)
    }
    expect({ outcome: String(result.outcome), deferred: f.life().deferred(f.key) !== undefined }).toEqual({ outcome: 'connection-unconfirmed', deferred: true })
    expect(f.life().owner(f.key)).toBe('free')
    expect(f.life().inputHeld(f.key)).toBe(false)
    expect(f.h.stub.calls.readPaneCalls).toEqual([])
    noRestart(f)
  })

  test('a distinct connected entry registered during confirmation clears deferred reconnect', async () => {
    const f = fixture('text')
    const prior = f.connect()
    f.life().defer(f.key)
    f.h.script({ sendKeysFn(params) {
      if (params.key === 'Enter') f.h.clock.setTimeout(() => f.connect(), TYPED_RECONNECT_POLL_MS)
      return {}
    } })
    expect((await f.run()).outcome).toBe('ok')
    expect(getSessionByPersona(f.key)).not.toBe(prior)
    expect(getSessionByPersona(f.key)?.connected).toBe(true)
    expect(f.life().deferred(f.key)).toBeUndefined()
    expect(f.life().owner(f.key)).toBe('free')
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    noRestart(f)
  })
})

describe('b.ehz TR1: typed confirmation deadline', () => {
  test('confirmation and poll defaults are pinned', () => {
    expect(TYPED_RECONNECT_CONFIRM_MS).toBe(10_000)
    expect(TYPED_RECONNECT_POLL_MS).toBe(100)
  })

  test.each(['no connection', 'connection at deadline', 'connection after deadline'] as const)(
    '%s: confirmation is bounded from accepted Enter and makes no further AD call', async evidence => {
      const f = fixture('text'), life = f.life(), clock = f.h.clock
      f.allowInput()
      life.defer(f.key)
      const pauses: number[] = []
      session.setDeliveryLifecycle({ ...life, pause(ms) { pauses.push(ms); return life.pause(ms) } })
      let acceptedAt: number | undefined, settled = false
      f.h.script({ sendKeysFn(params) {
        if (params.key === 'Enter') acceptedAt = clock.now()
        return {}
      } })
      const work = session.reconnectMcpWithCause(f.key, latchRowStateRead('waiting')).then(result => { settled = true; return result })
      await clock.flush()
      expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command])
      await clock.advance(ENTER_DELAY_MS)
      expect(acceptedAt).toBe(ENTER_DELAY_MS)
      expect(settled).toBe(false)
      expect(pauses).toEqual([ENTER_DELAY_MS, TYPED_RECONNECT_POLL_MS])
      const callsAtEnter = f.h.stub.callCount()
      expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
      if (evidence !== 'no connection') clock.setTimeout(() => f.connect(),
        TYPED_RECONNECT_CONFIRM_MS + (evidence === 'connection after deadline' ? TYPED_RECONNECT_POLL_MS : 0))

      await clock.advance(TYPED_RECONNECT_CONFIRM_MS - 1)
      expect(clock.now() - acceptedAt!).toBe(TYPED_RECONNECT_CONFIRM_MS - 1)
      expect(getSessionByPersona(f.key)).toBeUndefined()
      expect(settled).toBe(false)
      expect(life.owner(f.key)).toBe('reconnect')
      expect(f.h.stub.callCount()).toBe(callsAtEnter)
      await clock.advance(1)
      expect(settled).toBe(true)
      const result = await work
      expect(result).toEqual({ outcome: evidence === 'connection at deadline' ? 'ok' : 'connection-unconfirmed' })
      expect(clock.now() - acceptedAt!).toBe(TYPED_RECONNECT_CONFIRM_MS)
      expect(life.owner(f.key)).toBe('free')
      expect(life.deferred(f.key) !== undefined).toBe(evidence !== 'connection at deadline')
      expect(pauses.slice(1)).toEqual(Array(TYPED_RECONNECT_CONFIRM_MS / TYPED_RECONNECT_POLL_MS).fill(TYPED_RECONNECT_POLL_MS))
      if (evidence === 'connection after deadline') {
        expect(getSessionByPersona(f.key)).toBeUndefined()
        await clock.advance(TYPED_RECONNECT_POLL_MS)
        expect(getSessionByPersona(f.key)?.connected).toBe(true)
        expect(await work).toEqual({ outcome: 'connection-unconfirmed' })
        expect(life.deferred(f.key)).toBeDefined()
      }
      expect(f.h.stub.callCount()).toBe(callsAtEnter)
      expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
      expect(clock.pendingCount()).toBe(0)
      noRestart(f)
    },
  )
})

describe('b.ehz round6: impossible confirmation releases the reconnect lease', () => {
  test.each(['still not up', 'refused then up'] as const)('%s: a not-up admission releases the lease before the next periodic reconnect', async state => {
    const f = fixture('text'), clock = f.h.clock, life = f.life()
    f.allowInput()
    f.h.setUp(f.key, false)
    life.defer(f.key)
    recordFailure(f.key)
    const failures = getFailureCount(f.key)
    const admissions: string[] = []
    f.h.script({ sendKeysFn(params) {
      if (params.key === 'Enter') {
        const admission = f.h.admitSession(personaOf(f.h, f.key).working_directory)
        admissions.push(admission.kind)
        if (admission.kind === 'admitted') f.connect()
        else if (state === 'refused then up') f.h.setUp(f.key, true)
      }
      return {}
    } })
    let firstResult: session.ReconnectResult | undefined, finishedAt: number | undefined
    const first = session.reconnectMcpWithCause(f.key, latchRowStateRead('waiting')).then(result => {
      firstResult = result; finishedAt = clock.now(); return result
    })
    await clock.flush()
    await clock.advance(ENTER_DELAY_MS + TYPED_RECONNECT_POLL_MS)
    expect(admissions).toEqual(['not-up'])
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    const firstCheckpoint = { outcome: firstResult?.outcome ?? 'pending', owner: life.owner(f.key),
      deferred: life.deferred(f.key) !== undefined, failures: getFailureCount(f.key) }

    f.h.setUp(f.key, true)
    await clock.advance(NOT_NOW_RETRY_MS[0])
    let secondResult: session.ReconnectResult | undefined
    const second = session.reconnectMcpWithCause(f.key, latchRowStateRead('waiting')).then(result => { secondResult = result; return result })
    await clock.flush()
    await clock.advance(ENTER_DELAY_MS)
    const periodicAttemptFinishedAt = clock.now()
    // Bound and measure the old behavior too, without awaiting a frozen clock.
    if (firstResult === undefined) await clock.advanceTo(ENTER_DELAY_MS + TYPED_RECONNECT_CONFIRM_MS)
    // Compare both attempts together so the pre-fix failure also shows the
    // periodic attempt lost its chance to type while A still held the lease.
    expect({ first: firstCheckpoint, firstElapsedMs: finishedAt === undefined ? 'pending' : finishedAt - ENTER_DELAY_MS,
      second: secondResult?.outcome ?? 'pending',
      keys: f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key) }).toEqual({
      first: { outcome: 'connection-unconfirmed', owner: 'free', deferred: true, failures },
      firstElapsedMs: expect.any(Number),
      second: 'ok', keys: [command, 'Enter', command, 'Enter'],
    })
    expect(await first).toEqual({ outcome: 'connection-unconfirmed' })
    expect(finishedAt!).toBeLessThanOrEqual(ENTER_DELAY_MS + TYPED_RECONNECT_POLL_MS)
    expect(periodicAttemptFinishedAt).toBeLessThan(ENTER_DELAY_MS + TYPED_RECONNECT_CONFIRM_MS)
    expect(await second).toEqual({ outcome: 'ok' })
    expect(admissions).toEqual(['not-up', 'admitted'])
    expect(getFailureCount(f.key)).toBe(failures)
    expect(life.owner(f.key)).toBe('free')
    expect(life.deferred(f.key)).toBeUndefined()
    expect([...f.h.lines, ...f.h.errors].join('\n')).not.toContain('nothing was typed')
    expect([f.h.stub.calls.spawnCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.killCalls, f.h.stub.calls.readPaneCalls]).toEqual([[], [], [], []])
  })

  test.each(['before attempt', 'between text and Enter'] as const)(
    'a not-up refusal %s cannot shorten a later possible confirmation', async refusalAt => {
      const f = fixture('text'), clock = f.h.clock, life = f.life()
      f.allowInput()
      const refuse = () => {
        f.h.setUp(f.key, false)
        expect(f.h.admitSession(personaOf(f.h, f.key).working_directory)).toEqual({ kind: 'not-up', persona: personaOf(f.h, f.key) })
        f.h.setUp(f.key, true)
      }
      if (refusalAt === 'before attempt') refuse()
      let settled = false
      const work = session.reconnectMcpWithCause(f.key, latchRowStateRead('waiting')).then(result => { settled = true; return result })
      await clock.flush()
      expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command])
      if (refusalAt === 'between text and Enter') refuse()
      await clock.advance(ENTER_DELAY_MS)
      const callsAtEnter = f.h.stub.callCount()
      expect(settled).toBe(false)
      await clock.advance(TYPED_RECONNECT_CONFIRM_MS - 1)
      expect(settled).toBe(false)
      expect(life.owner(f.key)).toBe('reconnect')
      expect(f.h.admitSession(personaOf(f.h, f.key).working_directory).kind).toBe('admitted')
      f.connect()
      await clock.advance(1)
      expect(settled).toBe(true)
      expect(await work).toEqual({ outcome: 'ok' })
      expect(life.owner(f.key)).toBe('free')
      expect(life.deferred(f.key)).toBeUndefined()
      expect(f.h.stub.callCount()).toBe(callsAtEnter)
      expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    },
  )
})

describe('b.ehz round8: independent confirmation signals', () => {
  test('down without admission ends confirmation within one poll and retains the deferral', async () => {
    const f = fixture('text'), clock = f.h.clock, life = f.life()
    f.allowInput()
    f.h.setUp(f.key, true)
    life.defer(f.key)
    recordFailure(f.key)
    const failures = getFailureCount(f.key)
    let acceptedAt: number | undefined, finishedAt: number | undefined, result: session.ReconnectResult | undefined
    f.h.script({ sendKeysFn(params) {
      if (params.key === 'Enter') {
        acceptedAt = clock.now()
        // No admitSession call: only the persona-up signal can stop this wait.
        clock.setTimeout(() => f.h.setUp(f.key, false), TYPED_RECONNECT_POLL_MS / 2)
      }
      return {}
    } })
    const work = session.reconnectMcpWithCause(f.key, latchRowStateRead('waiting')).then(value => {
      finishedAt = clock.now(); result = value; return value
    })
    await clock.flush()
    await clock.advance(ENTER_DELAY_MS)
    expect(acceptedAt).toBe(ENTER_DELAY_MS)
    expect(result).toBeUndefined()
    expect(life.owner(f.key)).toBe('reconnect')
    const callsAtEnter = f.h.stub.callCount()
    await clock.advance(TYPED_RECONNECT_POLL_MS - 1)
    expect(result).toBeUndefined()
    await clock.advance(1)
    expect(result).toEqual({ outcome: 'connection-unconfirmed' })
    expect(await work).toEqual({ outcome: 'connection-unconfirmed' })
    expect(finishedAt! - acceptedAt!).toBeLessThanOrEqual(TYPED_RECONNECT_POLL_MS)
    expect(life.deferred(f.key)).toEqual({ due: false })
    expect(life.owner(f.key)).toBe('free')
    expect(getFailureCount(f.key)).toBe(failures)
    expect(getSessionByPersona(f.key)).toBeUndefined()
    expect(f.h.stub.callCount()).toBe(callsAtEnter)
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    expect([f.h.stub.calls.spawnCalls, f.h.stub.calls.resumeCalls, f.h.stub.calls.killCalls, f.h.stub.calls.readPaneCalls]).toEqual([[], [], [], []])
    expect(clock.pendingCount()).toBe(0)
  })

  test('a fresh connection wins over a refusal during the same observed Enter attempt', async () => {
    const f = fixture('text'), clock = f.h.clock, life = f.life()
    f.allowInput()
    f.h.setUp(f.key, true)
    const prior = f.connect(), admissions: string[] = []
    life.defer(f.key)
    let result: session.ReconnectResult | undefined
    f.h.script({ sendKeysFn(params) {
      if (params.key === 'Enter') clock.setTimeout(() => {
        f.h.setUp(f.key, false)
        admissions.push(f.h.admitSession(personaOf(f.h, f.key).working_directory).kind)
        f.h.setUp(f.key, true)
        const admission = f.h.admitSession(personaOf(f.h, f.key).working_directory)
        admissions.push(admission.kind)
        if (admission.kind === 'admitted') f.connect()
      }, TYPED_RECONNECT_POLL_MS / 2)
      return {}
    } })
    const work = session.reconnectMcpWithCause(f.key, latchRowStateRead('waiting')).then(value => { result = value; return value })
    await clock.flush()
    await clock.advance(ENTER_DELAY_MS)
    expect(result).toBeUndefined()
    expect(life.owner(f.key)).toBe('reconnect')
    const callsAtEnter = f.h.stub.callCount()
    await clock.advance(TYPED_RECONNECT_POLL_MS - 1)
    expect(admissions).toEqual(['not-up', 'admitted'])
    expect(getSessionByPersona(f.key)).not.toBe(prior)
    expect(getSessionByPersona(f.key)?.connected).toBe(true)
    expect(result).toBeUndefined()
    await clock.advance(1)
    expect(result).toEqual({ outcome: 'ok' })
    expect(await work).toEqual({ outcome: 'ok' })
    expect(life.deferred(f.key)).toBeUndefined()
    expect(life.owner(f.key)).toBe('free')
    expect(f.h.stub.callCount()).toBe(callsAtEnter)
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    expect(f.h.stub.calls.readPaneCalls).toEqual([])
    expect(clock.pendingCount()).toBe(0)
    noRestart(f)
  })
})

function noRestart(f: ReturnType<typeof fixture>) {
  expect(getFailureCount(f.key)).toBe(0)
  expect(f.h.stub.calls.spawnCalls).toEqual([])
  expect(f.h.stub.calls.resumeCalls).toEqual([])
  expect(f.h.stub.calls.killCalls).toEqual([])
  expect(f.h.notices).toEqual([])
  expect(f.h.triggers).toEqual([])
}

describe('reconnect native submission refusal', () => {
  test.each(failedReadCases)('$step uncertainty stays held when its required fresh get returns $fault', async ({ step, error }) => {
    const f = fixture(step, uncertain, error())
    expect((await f.run()).outcome).toBe('input-unconfirmed')
    expect(f.failedReads()).toBe(1)
    expect(f.getsAfterError()).toBe(1)
    expect(f.timeline.slice(-2)).toEqual([step === 'text' ? 'text' : 'Enter', 'get'])
    expect(f.life().inputHeld(f.key)).toBe(true)
    const calls = [...f.h.stub.calls.sendKeysCalls]
    // The injected failure is one-shot: subsequent reads are ordinary waiting.
    for (const deadline of NOT_NOW_RETRY_MS) {
      await f.h.clock.advance(deadline + ENTER_DELAY_MS)
      expect((await f.run()).outcome).toBe('input-unconfirmed')
      expect(f.h.stub.calls.sendKeysCalls).toEqual(calls)
      expect(f.life().inputHeld(f.key)).toBe(true)
    }
    expect([...f.h.lines, ...f.h.errors].join('\n')).not.toContain('nothing was typed')
    expect(f.h.stub.calls.readPaneCalls).toEqual([])
    noRestart(f)
  })

  test.each(['text', 'enter'] as const)('%s uncertainty returns a held result, reads AD once and never claims no input', async step => {
    const f = fixture(step)
    const result = await f.run()
    expect(result).toMatchObject({ outcome: 'input-unconfirmed', facts: { kind: 'submission_unconfirmed', step, next: 'hold-and-read' } })
    expect(f.getsAfterError()).toBe(1)
    expect([...f.h.lines, ...f.h.errors].join('\n')).not.toContain('nothing was typed')
    const calls = [...f.h.stub.calls.sendKeysCalls]
    await f.h.clock.advance(NOT_NOW_RETRY_MS[0] * 3)
    await f.run()
    expect(f.h.stub.calls.sendKeysCalls).toEqual(calls)
    expect(f.h.stub.calls.readPaneCalls).toEqual([])
    noRestart(f)
  })

  test('validated not_started text retires only that intent; later retry reads AD before typing', async () => {
    const f = fixture('text', noInput)
    expect((await f.run()).outcome).toBe('transient')
    expect(f.getsAfterError()).toBe(1)
    const timeline = f.timeline.length
    expect(f.h.errors.filter(line => line.startsWith('[slack] reconnect:'))).toEqual([buildAdInputOutcomeLine({ personaRef: `persona=${f.key}`, site: 'reconnect', facts: submissionUnconfirmedFactsOf(errSubmissionUnconfirmed(noInput), 'text')!, state: 'waiting' })])
    f.row.state = 'working'; await f.run()
    expect(f.h.stub.calls.sendKeysCalls).toHaveLength(1)
    f.row.state = 'waiting'
    expect((await f.runConnected()).outcome).toBe('ok')
    expect(f.timeline.slice(timeline)[0]).toBe('get')
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, command, 'Enter'])
    noRestart(f)
  })

  test('validated not_started Enter retains its successful text and never retypes it', async () => {
    const f = fixture('enter', noInput)
    expect((await f.run()).outcome).toBe('transient')
    expect(f.h.errors.filter(line => line.startsWith('[slack] reconnect:'))).toEqual([buildAdInputOutcomeLine({ personaRef: `persona=${f.key}`, site: 'reconnect', facts: submissionUnconfirmedFactsOf(errSubmissionUnconfirmed(noInput), 'enter')!, state: 'waiting' })])
    expect((await f.runConnected()).outcome).toBe('ok')
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter', 'Enter'])
    expect(f.life().reconnectInput(f.key)).toBeUndefined()
    noRestart(f)
  })
})

describe('reconnect durable B ruling', () => {
  async function persistent(step: 'text' | 'enter', readFailure?: Error) {
    const f = fixture(step, uncertain, readFailure)
    const disk = await makeInputHoldFixture(f.h.stateDir, f.h.clock.now)
    for (const key of f.h.keys) disk.store.load(key)
    let reset = await installRecoverySubmissionInputServices(f.h, disk.store)
    cleanups.push(() => reset())
    return { ...f, disk, async reload() {
      reset(); await f.restartLifecycle()
      const holds = disk.fresh()
      for (const key of f.h.keys) holds.load(key)
      reset = await installRecoverySubmissionInputServices(f.h, holds)
      return holds
    } }
  }

  test.each(['text', 'enter'] as const)('test-18 generic refused %s retries only Enter with durable sequential revisions', async step => {
    const f = await persistent(step)
    const writes: { step: string; revision: number }[] = [], enters: number[] = []
    const write = f.disk.io.write
    f.disk.io.write = (path, bytes) => {
      write(path, bytes)
      const record = JSON.parse(new TextDecoder().decode(bytes))
      writes.push({ step: record.step, revision: record.revision })
    }
    const advances: { expected: number; step: string; revision: number }[] = []
    const advance = f.disk.store.advance
    f.disk.store.advance = (key, revision, next, outcome) => {
      expect(f.disk.store.get(key)).toMatchObject({ kind: 'record', record: { revision } })
      const saved = advance(key, revision, next, outcome)
      expect(saved.ok).toBe(true)
      if (!saved.ok) throw new Error(saved.code)
      advances.push({ expected: revision, step: next, revision: saved.value.revision })
      return saved
    }
    let textRefused = false, refusedEnters = 0
    f.h.script({ sendKeysFn(params) {
      if (params.no_enter) {
        if (step === 'text' && !textRefused) { textRefused = true; return errTmuxUnresponsive('send-keys') }
        return {}
      }
      const reading = f.disk.fresh().load(f.key)
      expect(reading.kind).toBe('record')
      if (reading.kind !== 'record') throw new Error('expected durable Enter intent')
      expect(reading.record.step).toBe('enter-intent')
      enters.push(reading.record.revision)
      if (refusedEnters++ < 2) return errTmuxUnresponsive('send-keys')
      f.connect()
      return {}
    } })
    const attempts = step === 'text' ? 4 : 3
    for (let attempt = 0; attempt < attempts; attempt++) {
      expect((await f.run()).outcome).toBe(attempt === attempts - 1 ? 'ok' : 'transient')
      expect(f.life().inputHeld(f.key)).toBe(false)
      expect(writes.some(record => record.step === 'uncertain')).toBe(false)
      expect(f.h.episodeNotices).toEqual([])
    }
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter', 'Enter', 'Enter'])
    expect(enters).toEqual(step === 'enter' ? [3, 4, 5] : [2, 3, 4])
    const expectedSteps = step === 'enter' ? ['text-ready', 'enter-intent', 'enter-intent', 'enter-intent'] : ['enter-intent', 'enter-intent', 'enter-intent']
    expect(advances).toEqual(expectedSteps.map((next, i) => ({ expected: i + 1, step: next, revision: i + 2 })))
    expect(f.disk.fresh().load(f.key)).toEqual({ kind: 'clear' })
    expect(existsSync(f.disk.store.path(f.key))).toBe(false)
    expect(f.life().reconnectInput(f.key)).toBeUndefined()
    expect(f.h.stub.calls.spawnCalls).toEqual([])
    expect(f.h.stub.calls.resumeCalls).toEqual([])
    expect(f.h.stub.calls.killCalls).toEqual([])
  })

  test('main wires exactly one production input-hold loader into startup and later input preparation', () => {
    const source = stripComments(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'))
    const main = source.slice(...mainBody(source))
    expect(indicesOf(/\bconst\s+prepareInputHold\s*=\s*createInputHoldLoader\s*\(/g, main)).toHaveLength(1)
    expect(objectProperties(onlyCallArguments(main, 'createInputHoldLoader'))).toEqual(new Map([
      ['getAppliedPersona', 'getAppliedPersona'], ['inputHolds', 'inputHolds'], ['deliveryQueue', 'deliveryQueue!'],
      ['deliveryLifecycle', 'deliveryLifecycle'], ['noticeEpisodes', 'noticeEpisodes'],
    ]))
    const loaderArguments = (code: string) => callsOf(code, 'prepareInputHold').map(at => callArguments(code, at).replace(/\s+/g, ''))
    const startupBodies = indicesOf(/\bfor\s*\(/g, main).map(at => balancedAfter(main, at, '(', ')'))
      .filter(([from, to]) => main.slice(from, to).replace(/\s+/g, '') === 'constpersonaofpersonaConfig.personas.filter(isSupportedPersona)')
      .map(([, to]) => {
        const tail = main.slice(to + 1).trimStart()
        return tail.startsWith('{') ? tail.slice(...balancedAfter(tail, 0, '{', '}'))
          : tail.slice(0, balancedAfter(tail, 0, '(', ')')[1] + 1)
      }).filter(body => callsOf(body, 'prepareInputHold').length > 0)
    expect(startupBodies).toHaveLength(1)
    expect(loaderArguments(startupBodies[0]!)).toEqual(['persona.key'])
    expect(loaderArguments(main)).toEqual(['persona.key', 'key'])
    expect(objectProperties(onlyCallArguments(main, 'setSubmissionInputServices')).get('prepare')).toBe('prepareInputHold')
    const clientFor = objectProperties(onlyCallArguments(main, 'createDeliveryEngines')).get('clientFor')!
    const arrowAt = clientFor.indexOf('=>')
    expect(clientFor.slice(0, arrowAt).replace(/\s+/g, '')).toMatch(/^(?:key|\(key\))$/)
    const clientBody = clientFor.slice(...balancedAfter(clientFor, arrowAt + 2, '{', '}'))
    expect(loaderArguments(clientBody)).toEqual(['key'])
    expect(callsOf(clientBody, 'prepareInputHold')[0]).toBe(clientBody.search(/\S/))
  })

  test.each(['text', 'enter'] as const)('test-18 restart between generic %s refusals removes only the old intent at actual startup', async step => {
    const f = await persistent(step)
    const steps: string[] = [], write = f.disk.io.write
    f.disk.io.write = (path, bytes) => { write(path, bytes); steps.push(JSON.parse(new TextDecoder().decode(bytes)).step) }
    let first = true, refusedEnters = 0
    f.h.script({ sendKeysFn(params) {
      if (first && (step === 'text' ? params.no_enter : params.key === 'Enter')) {
        first = false
        if (params.key === 'Enter') refusedEnters++
        return errTmuxUnresponsive('send-keys')
      }
      if (params.key === 'Enter' && refusedEnters++ < (step === 'enter' ? 2 : 1)) return errTmuxUnresponsive('send-keys')
      if (params.key === 'Enter') f.connect()
      return {}
    } })
    expect((await f.run()).outcome).toBe('transient')
    expect(f.disk.fresh().load(f.key)).toMatchObject({ kind: 'record', record: { step: step === 'text' ? 'text-intent' : 'enter-intent' } })
    expect(f.life().inputHeld(f.key)).toBe(false)
    const holds = await f.reload()
    const queue = await makeQueue(f.h.stateDir)
    cleanups.push(() => queue.stop())
    // Exercise the production factory wired into main above. Older revisions
    // such as ceb15c72 predate that export and cannot run this factory test.
    let eligible = false
    const load = createInputHoldLoader({ inputHolds: holds, deliveryQueue: queue, deliveryLifecycle: f.life(),
      getAppliedPersona: key => eligible ? personaOf(f.h, key) : undefined,
      noticeEpisodes: { begin: (key: string, episode: 'ad-input-unconfirmed') => f.h.episodes.begin(key, episode), post: (key: string, episode: 'ad-input-unconfirmed', text: string) => f.h.episodes.post(key, episode, text) },
    })
    const before = holds.get(f.key)
    load(f.key)
    expect(holds.get(f.key)).toEqual(before)
    expect(f.disk.fresh().load(f.key)).toEqual(before)
    expect(f.life().inputHeld(f.key)).toBe(false)
    expect(f.h.episodeNotices).toEqual([])
    eligible = true
    load(f.key)
    expect(holds.get(f.key)).toEqual({ kind: 'clear' })
    expect(existsSync(holds.path(f.key))).toBe(false)
    expect(f.life().inputHeld(f.key)).toBe(false)
    expect(f.h.episodeNotices).toEqual([])
    expect((await f.run()).outcome).toBe('transient')
    expect(holds.get(f.key)).toMatchObject({ kind: 'record', record: { step: 'enter-intent' } })
    expect(f.life().inputHeld(f.key)).toBe(false)
    expect((await f.runConnected()).outcome).toBe('ok')
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual(step === 'enter' ? [command, 'Enter', command, 'Enter', 'Enter'] : [command, command, 'Enter', 'Enter'])
    expect(f.disk.fresh().load(f.key)).toEqual({ kind: 'clear' })
    expect(f.h.episodeNotices).toEqual([])
    expect(f.life().inputHeld(f.key)).toBe(false)
    expect(steps).not.toContain('uncertain')
  })

  test.each(['text', 'enter'] as const)('test-18 native ambiguous %s control persists uncertain instead of following generic retries', async step => {
    const f = await persistent(step)
    expect((await f.run()).outcome).toBe('input-unconfirmed')
    expect(f.disk.fresh().load(f.key)).toMatchObject({ kind: 'record', record: { step: 'uncertain', outcome: 'submission_unconfirmed' } })
    expect(f.life().inputHeld(f.key)).toBe(true)
    const calls = [...f.h.stub.calls.sendKeysCalls]
    expect((await f.run()).outcome).toBe('input-unconfirmed')
    expect(f.h.stub.calls.sendKeysCalls).toEqual(calls)
    expect(f.h.episodeNotices).toEqual([{ key: f.key, text: buildAdInputHoldNotice(personaOf(f.h, f.key), f.disk.store.path(f.key)) }])
  })

  test.each(['text-intent', 'enter-intent'] as const)('restart with only %s recovers the ordinary reconnect and does not hold', async step => {
    const f = await persistent('text')
    f.allowInput()
    const initial = f.disk.store.begin(f.key, { instanceId: f.row.instance_id, rowStartedAt: f.row.started_at, sessionId: f.row.session_id, launchStartedAt: f.row.launch_started_at ?? null })
    expect(initial.ok).toBe(true)
    if (!initial.ok) throw new Error(initial.code)
    if (step === 'enter-intent') expect(f.disk.store.advance(f.key, initial.value.revision, step).ok).toBe(true)
    await f.reload()
    expect((await f.runConnected()).outcome).toBe('ok')
    // Before b.bvq a CSCB restart lost the in-memory reconnect draft and
    // started the ordinary guarded text/Enter sequence again.
    expect(f.h.stub.calls.sendKeysCalls.map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    expect(f.life().inputHeld(f.key)).toBe(false)
    expect(f.disk.fresh().load(f.key)).toEqual({ kind: 'clear' })
    expect(f.h.episodeNotices).toEqual([])
    noRestart(f)
  })

  test.each(['spawn', 'missing', 'ended'] as const)('uncertain reconnect hold is durably released by %s, including same-session resume', async launch => {
    const f = await persistent('text')
    await f.run(); await f.reload()
    const keys = [...f.h.stub.calls.sendKeysCalls], sessionId = f.row.session_id
    await f.run()
    expect(f.h.stub.calls.sendKeysCalls).toEqual(keys)
    if (launch === 'spawn') f.row.session_id = 'fresh-session'
    else { f.row.state = launch; await f.run() }
    f.row.state = 'waiting'
    expect((await f.runConnected()).outcome).toBe('ok')
    expect(f.row.session_id).toBe(launch === 'spawn' ? 'fresh-session' : sessionId)
    expect(f.h.stub.calls.sendKeysCalls.slice(keys.length).map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    expect(f.disk.fresh().load(f.key)).toEqual({ kind: 'clear' })
    await f.reload()
    expect(f.life().inputHeld(f.key)).toBe(false)
    expect((await f.runConnected()).outcome).toBe('ok')
    noRestart(f)
  })

  test.each(['text', 'enter'] as const)('%s uncertainty writes durable evidence before AD read and notice', async step => {
    const f = await persistent(step)
    const advance = f.disk.store.advance
    f.disk.store.advance = (...args) => {
      const saved = advance(...args)
      if (args[2] === 'uncertain') {
        expect(saved.ok).toBe(true)
        expect(f.disk.fresh().load(f.key)).toEqual(f.disk.store.get(f.key))
        f.timeline.push('durable-uncertain')
      }
      return saved
    }
    session.setSubmissionInputServices({ holds: f.disk.store, log: line => f.h.lines.push(line), notify(key, text) {
      f.timeline.push('notice')
      f.h.episodes.begin(key, 'ad-input-unconfirmed'); f.h.episodes.post(key, 'ad-input-unconfirmed', text)
    } })
    expect((await f.run()).outcome).toBe('input-unconfirmed')
    const failedCall = f.timeline.lastIndexOf(step === 'text' ? 'text' : 'Enter')
    const tail = f.timeline.slice(failedCall + 1)
    expect(tail).toContain('durable-uncertain')
    expect(tail.indexOf('durable-uncertain')).toBeLessThan(tail.indexOf('get'))
    expect(tail.indexOf('durable-uncertain')).toBeLessThan(tail.indexOf('notice'))
    expect(f.h.episodeNotices).toEqual([{ key: f.key, text: buildAdInputHoldNotice(personaOf(f.h, f.key), f.disk.store.path(f.key)) }])
  })

  test.each(['text', 'enter'] as const)('crash immediately after durable %s uncertainty keeps reconnect held after restart', async step => {
    const f = await persistent(step), crash = new Error('simulated CSCB crash after durable uncertainty')
    const advance = f.disk.store.advance
    f.disk.store.advance = (...args) => {
      const saved = advance(...args)
      if (args[2] === 'uncertain') { expect(saved.ok).toBe(true); throw crash }
      return saved
    }
    await expectRejectionToThrow(f.run(), crash.message)
    expect(f.getsAfterError()).toBe(0)
    expect(f.h.episodeNotices).toEqual([])
    const keys = [...f.h.stub.calls.sendKeysCalls]
    const holds = await f.reload()
    expect(holds.get(f.key)).toMatchObject({ kind: 'record', record: { step: 'uncertain' } })
    expect((await f.run()).outcome).toBe('input-unconfirmed')
    await f.h.clock.advance(NOT_NOW_RETRY_MS[0])
    expect((await f.run()).outcome).toBe('input-unconfirmed')
    expect(f.h.stub.calls.sendKeysCalls).toEqual(keys)
    expect(f.life().inputHeld(f.key)).toBe(true)
  })

  test('a spawn reconnect gated by already uncertain delivery never logs that nothing was typed', async () => {
    const f = await persistent('text')
    expect((await f.run()).outcome).toBe('input-unconfirmed')
    f.life().setRecovery(async () => false)
    f.h.script({ spawnError: errInstanceIdCollision() })
    const calls = [...f.h.stub.calls.sendKeysCalls]
    const result = await f.h.launch(f.key)
    expect(result.action).toBe('retrying')
    expect(f.h.stub.calls.sendKeysCalls).toEqual(calls)
    expect([...f.h.lines, ...f.h.errors].join('\n')).not.toContain('nothing was typed')
    expect(f.life().inputHeld(f.key)).toBe(true)
  })

  test.each(failedReadCases)('$step uncertainty and a fresh-get $fault survive a durable reload and ordinary waiting', async ({ step, error }) => {
    const f = await persistent(step, error())
    expect((await f.run()).outcome).toBe('input-unconfirmed')
    expect(f.failedReads()).toBe(1)
    expect(f.life().inputHeld(f.key)).toBe(true)
    const calls = [...f.h.stub.calls.sendKeysCalls]
    const before = f.disk.store.get(f.key)
    expect(before.kind).toBe('record')
    if (before.kind !== 'record') throw new Error('expected durable uncertain input')
    expect(before.record.step).toBe('uncertain')
    const holds = await f.reload()
    expect(holds.get(f.key)).toEqual(before)
    // The failed post-error get has been consumed; these are waiting reads.
    f.row.state = 'waiting'
    for (const deadline of NOT_NOW_RETRY_MS) {
      await f.h.clock.advance(deadline + ENTER_DELAY_MS)
      expect((await f.run()).outcome).toBe('input-unconfirmed')
      expect(f.h.stub.calls.sendKeysCalls).toEqual(calls)
      expect(holds.get(f.key)).toEqual(before)
      expect(f.life().inputHeld(f.key)).toBe(true)
    }
    expect(f.getsAfterError()).toBeGreaterThan(1)
    expect(f.disk.fresh().load(f.key)).toEqual(before)
    expect([...f.h.lines, ...f.h.errors].join('\n')).not.toContain('nothing was typed')
    expect(f.h.stub.calls.readPaneCalls).toEqual([])
    noRestart(f)
  })

  test.each(['text', 'enter'] as const)('%s uncertainty survives a fresh lifecycle and store; posts one hold notice through episodes', async step => {
    const f = await persistent(step)
    await f.run()
    const { buildAdInputHoldNotice } = await import('../src/ad-input-notices.ts')
    const expected = buildAdInputHoldNotice(personaOf(f.h, f.key), f.disk.store.path(f.key))
    expect(f.h.episodeNotices).toEqual([{ key: f.key, text: expected }])
    const calls = [...f.h.stub.calls.sendKeysCalls]
    expect(existsSync(f.disk.store.path(f.key))).toBe(true)
    expect(readFileSync(f.disk.store.path(f.key), 'utf8')).not.toContain(command)
    const holds = await f.reload()
    for (const state of ['working', 'waiting'] as const) { f.row.state = state; await f.h.clock.advance(NOT_NOW_RETRY_MS[0]); await f.run() }
    expect(f.h.stub.calls.sendKeysCalls).toEqual(calls)
    expect(holds.get(f.key).kind).toBe('record')
    expect(f.h.episodeNotices).toHaveLength(1)
    expect((await f.runConnected(f.sibling)).outcome).toBe('ok')
    expect(f.h.stub.calls.sendKeysCalls.filter(p => p.instance_id === personaInstanceId(f.sibling)).map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    noRestart(f)
    assertNoLeak([f.h.episodeNotices, f.h.lines, f.h.errors])
  })

  test.each(['corrupt', 'unreadable'] as const)('%s hold after restart blocks every reconnect key', async fault => {
    const f = await persistent('text'); await f.run()
    const calls = [...f.h.stub.calls.sendKeysCalls]
    if (fault === 'corrupt') writeFileSync(f.disk.store.path(f.key), '{')
    else f.disk.faults.read = true
    const holds = await f.reload()
    expect(holds.get(f.key).kind).toBe('blocked')
    await f.run(); await f.h.clock.advance(NOT_NOW_RETRY_MS[0] * 2)
    expect(f.h.stub.calls.sendKeysCalls).toEqual(calls)
    noRestart(f)
  })

  test('observed AD pending new launch releases the matching control hold', async () => {
    const f = await persistent('enter'); await f.run(); await f.reload()
    const prior = f.h.stub.calls.sendKeysCalls.length
    f.row.state = 'pending'; f.row.launch_started_at = '2026-11-20T03:00:00Z'
    await f.run()
    expect(f.h.stub.calls.sendKeysCalls).toHaveLength(prior)
    expect(existsSync(f.disk.store.path(f.key))).toBe(false)
    f.row.state = 'waiting'; f.row.launch_started_at = null
    expect((await f.runConnected()).outcome).toBe('ok')
    expect(f.h.stub.calls.sendKeysCalls.slice(prior).map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    noRestart(f)
  })

  test('reviewed operator removal while stopped releases the hold on the next load', async () => {
    const f = await persistent('enter'); await f.run()
    await f.life().stop()
    rmSync(f.disk.store.path(f.key))
    await f.reload()
    expect((await f.runConnected()).outcome).toBe('ok')
    expect(f.h.stub.calls.sendKeysCalls.slice(-2).map(p => p.text ?? p.key)).toEqual([command, 'Enter'])
    noRestart(f)
  })

  test.each(['write', 'unsynced'] as const)('intent %s failure never permits input, including after restart', async fault => {
    const f = await persistent('text')
    f.disk.faults[fault] = true
    await f.run()
    expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    expect(f.disk.store.get(f.key).kind).not.toBe('clear')
    await f.reload(); await f.run()
    expect(f.h.stub.calls.sendKeysCalls).toEqual([])
    noRestart(f)
  })
})
