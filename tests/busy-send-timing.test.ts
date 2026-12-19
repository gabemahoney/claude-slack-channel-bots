import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { makeEngineHarness } from './test-helpers/delivery-engine.ts'
import { makeRecoveryHarness } from './test-helpers/recovery-harness.ts'
import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePersonaConfigBytes } from '../src/config.ts'
import { BUSY_SEND_TIMING_RECORD_FAILED, BUSY_SEND_TIMING_RECORD_RECOVERED, busySendTimingRecordLog, createBusySendTimingStore, launchWithBusySendTiming, openBusySendTimingStore, setBusySendTimingStore } from '../src/busy-send-timing.ts'
import { makePersona } from './test-helpers/persona-config.ts'
import { makeBusyHarness } from './test-helpers/busy-send.ts'
import { cannedBusyResult, cannedDeliveryLookup, errCallTimeout, makeStubClient, makeStubCallLog } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak, sentinelInMessage, writtenFile } from './test-helpers/credentials.ts'
import { makeCoveredAdSim } from './test-helpers/covered-ad-sim.ts'
const roots: string[] = []
afterEach(() => { setBusySendTimingStore(undefined); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function scratch() { const root = mkdtempSync(join(tmpdir(), 'busy-timing-')); roots.push(root); return root }

test.each([undefined, 'next_step', 'after_turn'] as const)('timing %s loads from input and an older applied record without inheritance', timing => {
  const root = scratch()
  const input = { personas: [makePersona({ name: 'alpha', ...(timing ? { busy_send_timing: timing } : {}) }, root), makePersona({ name: 'bravo' }, root)] }
  for (const record of [false, true]) {
    const config = parsePersonaConfigBytes(JSON.stringify(input), join(root, record ? 'config.json.last-applied' : 'config.json'), root, { home: root, record })
    expect(config.personas.map(p => p.busy_send_timing ?? 'next_step')).toEqual([timing ?? 'next_step', 'next_step'])
    assertNoLeak(config)
  }
})
test.each(['Next_step', '', 1, false, null, [], {}, sentinelInMessage('invalid-timing')].map(value => ({ value })))('invalid timing rejects the whole file without echoing input', ({ value }) => {
  const root = scratch(), input = { personas: [makePersona({}, root), { ...makePersona({ name: 'bravo' }, root), busy_send_timing: value }] }
  let error: unknown
  try { parsePersonaConfigBytes(JSON.stringify(input), 'config.json', root, { home: root }) } catch (e) { error = e }
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toContain('busy_send_timing')
  assertNoLeak(error)
})
test.each(['typed', undefined, 'invalid'])('timing requires busy_send, even on refused delivery %s', agent_delivery => {
  const root = scratch()
  const input = { personas: [{ ...makePersona({}, root), agent_delivery, busy_send_timing: 'next_step' }] }
  expect(() => parsePersonaConfigBytes(JSON.stringify(input), 'config.json', root, { home: root })).toThrow('busy_send_timing is valid only when agent_delivery is "busy_send".')
  assertNoLeak(input)
})
test('timing is persona-only', () => {
  const root = scratch(), input = { personas: [makePersona({}, root)], busy_send_timing: 'after_turn' }
  expect(() => parsePersonaConfigBytes(JSON.stringify(input), 'config.json', root, { home: root })).toThrow('unknown top-level field(s)')
  assertNoLeak(input)
})

test.each(['next_step', 'after_turn'] as const)('%s applies to both the first send and lookup-unknown same-pair repeat', async timing => {
  const h = await makeBusyHarness()
  try {
    h.script.sendKeysError = errCallTimeout('send-keys')
    await expectRejectionToThrow(h.step({ busySendTiming: timing }))
    const first = h.calls.sendKeysCalls[0]!
    h.script.sendKeysError = undefined
    h.script.getDeliveryResult = cannedDeliveryLookup(undefined, 'unknown')
    await h.advance()
    await h.step({ busySendTiming: timing })
    expect(h.calls.sendKeysCalls).toHaveLength(2)
    expect(h.calls.sendKeysCalls[1]).toEqual(first)
    expect(first.send_mode).toBe(timing === 'after_turn' ? 'wait_turn' : 'steer_turn')
    expect(first.confirmed_delivery).toBe(true)
    expect(h.calls.readPaneCalls).toEqual([])
  } finally { await h.cleanup() }
})
test('launched timing persists across reconnecting CSCB and stays independent by persona', async () => {
  const root = scratch(), store = openBusySendTimingStore(root)
  setBusySendTimingStore(store)
  expect(store.timing('alpha')).toBe('next_step')
  await launchWithBusySendTiming('alpha', 'after_turn', async () => {}, () => false)
  expect(openBusySendTimingStore(root).timing('alpha')).toBe('after_turn')
  expect(store.timing('bravo')).toBe('next_step')
  await expectRejectionToThrow(launchWithBusySendTiming('alpha', 'next_step', async () => { throw Error('collision') }, () => false), 'collision')
  expect(store.timing('alpha')).toBe('after_turn')
  assertNoLeak(writtenFile(join(root, 'busy-send-timing.json')))
})

test('timing is recorded before dispatch and retained on an uncertain Launch without a pending marker', async () => {
  const root = scratch(), store = openBusySendTimingStore(root)
  setBusySendTimingStore(store)
  await expectRejectionToThrow(launchWithBusySendTiming('alpha', 'after_turn', async () => {
    expect(openBusySendTimingStore(root).timing('alpha')).toBe('after_turn')
    expect(JSON.parse(readFileSync(join(root, 'busy-send-timing.json'), 'utf8'))).toEqual({ alpha: { timing: 'after_turn' } })
    throw Error('timeout')
  }, () => true), 'timeout')
  expect(store.timing('alpha')).toBe('after_turn')
  assertNoLeak(writtenFile(join(root, 'busy-send-timing.json')))
})
test.each(['read', 'corrupt', 'write'] as const)('%s failure never blocks the real Launch wrapper or covered engine delivery', async fault => {
  const h = makeRecoveryHarness({ personas: [{ agent_delivery: 'busy_send', busy_send_timing: 'after_turn' }] })
  const key = h.keys[0]!, lines: string[] = []
  const store = createBusySendTimingStore({
    read: () => { if (fault === 'read') throw Error(sentinelInMessage('read')); return fault === 'corrupt' ? sentinelInMessage('corrupt') : undefined },
    write: () => { if (fault === 'write') throw Error(sentinelInMessage('write')) },
  }, { appliedTiming: () => 'after_turn', log: (_key, line) => lines.push(line) })
  setBusySendTimingStore(store)
  let engine!: Awaited<ReturnType<typeof makeEngineHarness>>
  const calls = makeStubCallLog(), client = makeStubClient({ ...calls, getFn: () => engine.p(key).row,
    sendKeysResult: cannedBusyResult({ class: 'delivered_confirmed', final: true, wait: null }) })
  try {
    expect((await h.launch(key)).action).toBe('spawned')
    expect(h.stub.calls.spawnCalls).toHaveLength(1)
    engine = await makeEngineHarness({ keys: [key], clientFor: async () => client, busySendTiming: k => store.timing(k) })
    engine.p(key).row.busy_send = 'covered'
    await engine.accept('still delivered with configured timing', key)
    await engine.tick(key); await engine.until(() => engine.queue.openCount(key) === 0)
    expect(calls.sendKeysCalls).toHaveLength(1)
    expect(calls.sendKeysCalls[0]).toMatchObject({ send_mode: 'wait_turn', confirmed_delivery: true })
    expect(engine.errors).toEqual([])
    expect(lines).toEqual([busySendTimingRecordLog(key, false)])
    assertNoLeak([lines, h.captured(), engine.events, engine.errors, calls])
  } finally { await engine?.cleanup(); h.cleanup() }
})
test.each(['covered final', 'Typed switch'] as const)('timing I/O failure cannot block read-only custody reconciliation: %s', async outcome => {
  let broken = false, timingReads = 0
  const lines: string[] = [], store = createBusySendTimingStore({ read: () => undefined, write() { if (broken) throw Error('inert write refusal') } },
    { log: (_key, line) => lines.push(line) })
  const calls = makeStubCallLog()
  let h!: Awaited<ReturnType<typeof makeEngineHarness>>
  const ad = makeCoveredAdSim({ row: () => h.p().row, now: () => h.clock.now() })
  const client = makeStubClient({ ...calls, getFn: () => h.p().row,
    sendKeysFn: params => {
      if (params.send_mode) return ad.sendKeysFn(params)
      if (params.no_enter) {
        const item = h.queue.items('alpha').find(item => item.fixed?.parts.includes(params.text!))!
        const submissions = item.records.filter(record => record.kind === 'submitted')
        expect(submissions).toHaveLength(1)
        expect(item.records).toContainEqual(expect.objectContaining({ kind: 'refused', attempt: submissions[0]!.attempt }))
      }
      return h.client().sendKeys(params)
    },
    getDeliveryFn: ad.getDeliveryFn,
  })
  h = await makeEngineHarness({ clientFor: async () => client, busySendTiming: key => { timingReads++; return store.timing(key) } })
  try {
    h.p().row.busy_send = 'covered'
    const texts = ['accepted before timing I/O failure', 'accepted successor']
    for (const text of texts) await h.accept(text)
    await h.tick()
    expect(calls.sendKeysCalls).toHaveLength(2)
    expect(ad.held().map(message => message.body)).toEqual(texts)
    broken = true; store.begin('alpha', 'after_turn')
    if (outcome === 'Typed switch') { h.p().row.busy_send = 'not_covered'; ad.endConversation('delivery_switched') }
    else ad.boundary()
    const reads = timingReads, lookups = calls.getDeliveryCalls.length
    await h.until(() => outcome === 'Typed switch' ? h.records().filter(r => r.kind === 'refused').length === texts.length : h.queue.openCount('alpha') === 0)
    expect(calls.getDeliveryCalls.slice(lookups)).toEqual(ad.admissions.map(message => message.pair))
    expect(timingReads).toBe(reads)
    // Reconciliation needs no timing read. Typed work may already have begun
    // in the same run, after its own refusal, without another covered dispatch.
    expect(calls.sendKeysCalls.filter(params => params.send_mode)).toHaveLength(2)
    if (outcome === 'Typed switch') {
      expect(h.records().filter(r => r.kind === 'refused').map(r => r.seq)).toEqual([1, 2])
      await h.until(() => h.queue.openCount('alpha') === 0)
      expect(h.textCalls().map(call => call.params.text)).toEqual(texts)
      expect(h.keyCalls().map(call => call.params.key ?? call.params.text)).toEqual([texts[0], 'Enter', texts[1], 'Enter'])
      expect(calls.sendKeysCalls.filter(params => params.send_mode)).toHaveLength(2)
      expect(timingReads).toBe(reads)
    }
    expect(h.errors).toEqual([])
    expect(lines).toEqual([busySendTimingRecordLog('alpha', false)])
    assertNoLeak([lines, h.errors, h.events, calls])
  } finally { await h.cleanup() }
})
test('record failures log once per persona and episode, recover explicitly, and leave its neighbour unchanged', () => {
  let broken = false
  const lines: string[] = [], store = createBusySendTimingStore({ read: () => undefined, write() { if (broken) throw Error(sentinelInMessage('write')) } },
    { appliedTiming: () => 'next_step', log: (_key, line) => lines.push(line) })
  store.begin('bravo', 'after_turn')
  broken = true; store.begin('alpha', 'after_turn')
  for (let tick = 0; tick < 6; tick++) {
    expect(store.timing('alpha')).toBe('next_step')
    expect(store.timing('bravo')).toBe('after_turn')
  }
  expect(lines).toEqual([busySendTimingRecordLog('alpha', false)])
  broken = false
  expect(store.timing('alpha')).toBe('after_turn')
  expect(store.timing('alpha')).toBe('after_turn')
  expect(lines).toEqual([busySendTimingRecordLog('alpha', false), busySendTimingRecordLog('alpha', true)])
  broken = true; store.begin('alpha', 'next_step')
  expect(lines).toEqual([busySendTimingRecordLog('alpha', false), busySendTimingRecordLog('alpha', true), busySendTimingRecordLog('alpha', false)])
  expect(lines[0]).toContain(BUSY_SEND_TIMING_RECORD_FAILED)
  expect(lines[1]).toContain(BUSY_SEND_TIMING_RECORD_RECOVERED)
  assertNoLeak(lines)
})
test('a corrupt record is retried and recovery persists the attempted Launch timing', async () => {
  let bytes = 'not JSON', broken = true
  const lines: string[] = [], io = { read: () => broken ? bytes : '{}', write: (value: string) => { bytes = value } }
  const store = createBusySendTimingStore(io, { appliedTiming: () => 'next_step', log: (_key, line) => lines.push(line) })
  setBusySendTimingStore(store)
  await launchWithBusySendTiming('alpha', 'after_turn', async () => {}, () => false)
  expect(store.timing('alpha')).toBe('next_step')
  expect(lines).toEqual([busySendTimingRecordLog('alpha', false)])
  broken = false
  expect(store.timing('alpha')).toBe('after_turn')
  expect(JSON.parse(bytes)).toEqual({ alpha: { timing: 'after_turn' } })
  expect(lines).toEqual([busySendTimingRecordLog('alpha', false), busySendTimingRecordLog('alpha', true)])
  assertNoLeak([bytes, lines])
})
test('opening stays lazy for Typed-only service; a symlinked record uses applied timing without reading its target', () => {
  const root = scratch(), target = join(root, 'untrusted.json'), lines: string[] = []
  writeFileSync(target, sentinelInMessage('do-not-read'))
  symlinkSync(target, join(root, 'busy-send-timing.json'))
  const store = openBusySendTimingStore(root, { appliedTiming: () => 'after_turn', log: (_key, line) => lines.push(line) })
  expect(lines).toEqual([])
  expect(store.timing('alpha')).toBe('after_turn')
  expect(store.timing('alpha')).toBe('after_turn')
  expect(lines).toEqual([busySendTimingRecordLog('alpha', false)])
  assertNoLeak(lines)
})

test('a definite refusal during a read failure preserves the previously unreadable snapshot on recovery', async () => {
  let broken = true
  const store = createBusySendTimingStore({ read() { if (broken) throw Error('inert read failure'); return '{"alpha":{"timing":"after_turn"}}' }, write() {} })
  setBusySendTimingStore(store)
  await expectRejectionToThrow(launchWithBusySendTiming('alpha', 'next_step', async () => { throw Error('definite refusal') }, () => false), 'definite refusal')
  broken = false
  expect(store.timing('alpha')).toBe('after_turn')
})

test('a sibling recovering the shared file cannot erase the refused Launch prior timing', () => {
  let broken = true, bytes = '{"alpha":{"timing":"after_turn"}}'
  const store = createBusySendTimingStore({ read() { if (broken) throw Error('inert read failure'); return bytes }, write(value) { bytes = value } })
  const alpha = store.begin('alpha', 'next_step')
  broken = false
  store.begin('bravo', 'after_turn')
  alpha.rollback()
  expect(store.timing('alpha')).toBe('after_turn')
  expect(store.timing('bravo')).toBe('after_turn')
  expect(createBusySendTimingStore({ read: () => bytes, write() {} }).timing('alpha')).toBe('after_turn')
  assertNoLeak(bytes)
})
