/** b.cy9 CR1: real resume/status readers, with no full pending get. */
import { expect, test } from 'bun:test'
import { inspect } from 'node:util'
import { makeEngineHarness, type EngineHarness } from './test-helpers/delivery-engine.ts'
import { makeRecoveryHarness, personaOf, personaRow } from './test-helpers/recovery-harness.ts'
import { adShapedRow, cannedStatusResult, errInstanceIdCollision, errSpawnNotResumable } from './test-helpers/agent-director-stub.ts'
import { makeCoveredAdSim } from './test-helpers/covered-ad-sim.ts'
import { sentRecord } from './test-helpers/delivery-queue.ts'
import { appendTranscript, promptEntry } from './test-helpers/working-row-panes.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { buildCoveredDeliveryBlockedNotice } from '../src/covered-delivery.ts'
import { DELIVERY_ROW_POLL_MS } from '../src/delivery-constants.ts'
import { readPersonaOwnRow, readPersonaOwnRowStatus, setDeliveryLifecycle, spawnForPersona } from '../src/session-manager.ts'

const RESUME_BODY_MARKER = 'synthetic-cy9-resume-private-body'
function auditResumeDiagnostics(captured: unknown): void {
  assertNoLeak(captured)
  expect(inspect(captured, { depth: null })).not.toContain(RESUME_BODY_MARKER)
}

type Timing = 'next_step' | 'after_turn'
type Mode = 'status only' | 'status-get race' | 'reported before reply' | 'refused' | 'wrong response' | 'in-flight'
async function fixture(timing: Timing, mode: Mode = 'status only') {
  const recovery = makeRecoveryHarness({ harnessNow: true, resumeEnabled: true, personas: [{ key: 'alpha' }] })
  let engine!: EngineHarness
  const ad = makeCoveredAdSim({ row: () => adShapedRow(engine.p().row), now: recovery.clock.now })
  const infos: string[] = [], notices: unknown[] = []
  engine = await makeEngineHarness({ clock: recovery.clock, busySendTiming: () => timing, clientFor: async () => ad.client,
    onInfo: (_key, line) => infos.push(line), onCoveredBlocked: (key, reason, ts, seq, kind) => notices.push({ reason, ts, seq, kind, text: buildCoveredDeliveryBlockedNotice({ key }, ts, kind) }) })
  setDeliveryLifecycle(engine.lifecycle)
  const row = engine.p().row
  engine.p().up = false
  row.busy_send = 'covered'
  const item = await engine.accept(RESUME_BODY_MARKER + ' M1')
  await engine.queue.append('alpha', sentRecord(item.accepted.seq, 1, 'text', {
    at: 0, session_id: row.session_id, transcript_path: engine.p().path, transcript_size: 0 }))
  await recovery.clock.advance(DELIVERY_ROW_POLL_MS)
  const resumeEntered = Promise.withResolvers<void>(), resumeReleased = Promise.withResolvers<void>()
  let resumed = false, reported = false, pendingGets = 0, statusReads = 0
  recovery.script({
    spawnFn: () => errInstanceIdCollision(),
    getFn: () => {
      if (resumed && !reported) pendingGets++
      return personaRow(recovery, 'alpha', { state: resumed ? reported ? 'waiting' : 'pending' : 'missing',
        started_at: row.started_at, session_id: row.session_id, jsonl_path: engine.p().path,
        transcript_status: 'present', busy_send: 'covered',
        ...(resumed && !reported ? { launch_started_at: new Date(recovery.clock.now()).toISOString() } : {}) })
    },
    resumeFn: () => {
      if (mode === 'refused') return errSpawnNotResumable()
      resumed = true
      if (mode === 'reported before reply') reported = true
      resumeEntered.resolve()
      const result = { instance_id: mode === 'wrong response' ? 'cscb_foreign' : 'cscb_alpha' }
      return mode === 'in-flight' ? resumeReleased.promise.then(() => result) : result
    },
    statusFn: () => {
      statusReads++
      if (reported) return cannedStatusResult({ state: 'waiting' })
      if (mode === 'status-get race') reported = true
      return cannedStatusResult({ state: 'pending', launch_started_at: new Date(recovery.clock.now()).toISOString() })
    },
  })
  return { engine, recovery, row, item, ad, infos, notices,
    resumeEntered: resumeEntered.promise, releaseResume: () => resumeReleased.resolve(),
    pendingGets: () => pendingGets, statusReads: () => statusReads,
    async launch() { return spawnForPersona(personaOf(recovery, 'alpha'), recovery.config, false) },
    async status() { return readPersonaOwnRowStatus('alpha', { site: 'b.cy9 CR1', what: 'status after resume' }) },
    report() { reported = true; row.state = 'waiting'; delete row.launch_started_at },
    async deliver() { engine.p().up = true; await engine.tick() },
    async complete() {
      if (timing === 'after_turn') ad.turnEnd(); else ad.boundary()
      await recovery.clock.advance(DELIVERY_ROW_POLL_MS)
      await engine.tick()
    },
    async cleanup() {
      try { auditResumeDiagnostics({ infos, notices, errors: engine.errors, recovery: recovery.captured() }) }
      finally {
        setDeliveryLifecycle(undefined)
        try { await engine.cleanup() } finally { recovery.cleanup() }
      }
    },
  }
}

for (const timing of ['next_step', 'after_turn'] as const) {
  for (const mode of ['status only', 'status-get race', 'reported before reply'] as const) test.each([false, true])(
    `b.cy9 CR1 ${timing}: ${mode}, received=%p`, async received => {
      const h = await fixture(timing, mode)
      try {
        if (received) appendTranscript(h.engine.p().path, [{ ...promptEntry(h.engine.queue.item('alpha', h.item.accepted.seq)!.fixed!.parts[0]), uuid: 'synthetic-legacy-receipt' }])
        expect((await h.launch()).action).toBe('resumed')
        await h.status()
        if (mode === 'status-get race') {
          const read = await readPersonaOwnRow('alpha', { site: 'b.cy9 CR1', what: 'get after status' })
          expect(read.kind).toBe('row')
          if (read.kind === 'row') { expect(read.row.state).toBe('waiting'); expect(read.row.launch_started_at).toBeUndefined() }
        }
        h.report()
        await h.deliver()
        expect(h.pendingGets()).toBe(0)
        expect(h.statusReads()).toBe(1)
        expect(h.recovery.stub.calls.getCalls).toHaveLength(mode === 'status-get race' ? 2 : 1)
        expect(h.engine.records().filter(r => r.kind === 'legacy-launch-observed')).toHaveLength(1)
        expect(h.ad.log.sendKeysCalls).toHaveLength(received ? 0 : 1)
        if (!received) await h.complete()
        expect(h.engine.queue.item('alpha', h.item.accepted.seq)!.delivered).toBe(true)
        expect(h.ad.log.sendKeysCalls).toHaveLength(received ? 0 : 1)
        expect(h.notices).toEqual([])
      } finally { await h.cleanup() }
    })

  test.each([false, true])(`b.cy9 CR1 ${timing}: successful resume evidence survives restart, received=%p`, async received => {
    const h = await fixture(timing, 'reported before reply')
    try {
      if (received) appendTranscript(h.engine.p().path, [promptEntry(h.engine.queue.item('alpha', h.item.accepted.seq)!.fixed!.parts[0])])
      expect((await h.launch()).action).toBe('resumed')
      await h.engine.clock.flush()
      expect(h.engine.records().filter(r => r.kind === 'legacy-launch-observed')).toHaveLength(1)
      h.report()
      await h.engine.restartServer()
      setDeliveryLifecycle(h.engine.lifecycle)
      await h.deliver()
      expect(h.ad.log.sendKeysCalls).toHaveLength(received ? 0 : 1)
      if (!received) await h.complete()
      expect(h.engine.queue.item('alpha', h.item.accepted.seq)!.delivered).toBe(true)
      expect(h.notices).toEqual([])
    } finally { await h.cleanup() }
  })

  test(`b.cy9 TR2 ${timing}: a send during an in-flight resume cannot use its later reply time`, async () => {
    const h = await fixture(timing, 'in-flight')
    const launching = h.launch()
    try {
      await h.resumeEntered
      const startedAt = h.engine.clock.now()
      await h.engine.clock.advance(DELIVERY_ROW_POLL_MS)
      const sentAt = h.engine.clock.now()
      await h.engine.queue.append('alpha', sentRecord(h.item.accepted.seq, 2, 'text', {
        at: sentAt, session_id: h.row.session_id, transcript_path: h.engine.p().path, transcript_size: 0 }))
      await h.engine.clock.advance(DELIVERY_ROW_POLL_MS)
      const returnedAt = h.engine.clock.now()
      expect(startedAt).toBeLessThan(sentAt)
      expect(sentAt).toBeLessThan(returnedAt)
      h.releaseResume()
      expect((await launching).action).toBe('resumed')
      h.report(); await h.deliver()
      await h.engine.clock.advance(DELIVERY_ROW_POLL_MS)
      await h.engine.tick()
      expect(h.engine.queue.item('alpha', h.item.accepted.seq)!.delivered).toBe(false)
      expect(h.ad.log.sendKeysCalls).toEqual([])
      expect(h.engine.records().filter(r => r.kind === 'submitted' || r.kind === 'delivered')).toEqual([])
      expect(h.notices).toMatchObject([{ ts: h.item.accepted.ts, seq: h.item.accepted.seq, kind: 'receipt-undecided' }])
      expect(h.notices).toHaveLength(1)
      expect(h.infos.filter(line => line.endsWith('branch=no-observed-later-launch'))).toHaveLength(1)
    } finally {
      h.releaseResume()
      try { await launching } finally { await h.cleanup() }
    }
  })

  test.each(['refused', 'wrong response', 'changed row', 'changed session', 'send after call'] as const)(
    `b.cy9 CR1 ${timing}: ${'%s'} cannot credit a later launch`, async scenario => {
      const h = await fixture(timing, scenario === 'refused' || scenario === 'wrong response' ? scenario : 'reported before reply')
      try {
        await h.launch()
        if (scenario === 'changed row') h.row.started_at = '1970-01-02T00:00:00Z'
        if (scenario === 'changed session') h.row.session_id = 'synthetic-new-session'
        if (scenario === 'changed session' || scenario === 'send after call') await h.engine.queue.append('alpha', sentRecord(h.item.accepted.seq, 2, 'text', {
          at: scenario === 'send after call' ? h.engine.clock.now() : 0, session_id: h.row.session_id, transcript_path: h.engine.p().path }))
        h.report(); await h.deliver()
        expect(h.ad.log.sendKeysCalls).toEqual([])
        expect(h.engine.queue.item('alpha', h.item.accepted.seq)!.delivered).toBe(false)
        expect(h.notices).toHaveLength(1)
      } finally { await h.cleanup() }
    })
}
