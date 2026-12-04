import { describe, expect, test } from 'bun:test'
import { COVERED_RESUME_DEFERRED, COVERED_RESUME_REPLACEMENT, COVERED_RESUME_RESUMED, createCoveredReconnect, type CoveredResumeDecision } from '../src/covered-delivery.ts'
import { createDeliveryLifecycle } from '../src/delivery-lifecycle.ts'
import type { GetResult } from 'agent-director'
import { cannedGetResult, errCallTimeout, errSpawnNotPausableExitUncertain, errTmuxSessionCreate, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { CI_AD_RUNTIME_VERSION, COVERED_AD_VERSION, COVERED_AD_RC_VERSION, DEV_UNPARSEABLE_VERSION } from './test-helpers/agent-director-versions.ts'

function fixture(binaryVersion: string | undefined = COVERED_AD_VERSION, capability = true) {
  const client = { ...makeStubClient(), binaryVersion: binaryVersion as string | undefined, getDelivery: capability ? makeStubClient().getDelivery : undefined }
  const row = cannedGetResult({ instance_id: 'cscb_test', busy_send: 'covered', state: 'waiting' })
  let fresh = row
  const calls: string[] = [], notices: string[] = []
  const run = createCoveredReconnect()
  const input = { key: 'test', row, client, ready: () => true,
    readRow: async () => { calls.push('get'); return fresh },
    pause: async () => { calls.push('pause'); fresh = { ...row, state: 'ended' } },
    resume: async (): Promise<CoveredResumeDecision> => { calls.push('resume'); return COVERED_RESUME_RESUMED },
    log: () => {}, notify: (text: string) => notices.push(text),
  }
  return { input, calls, notices, run: () => run(input) }
}

describe('b.6hj conditional reconnect runtime guard', () => {
  test.each(['waiting', 'working'] as const)('b.1w4 B: exit_uncertain re-reads the still-%s row and answers deferred', async state => {
    const h = fixture()
    h.input.pause = async () => { h.calls.push('pause'); throw errSpawnNotPausableExitUncertain() }
    h.input.readRow = async () => { h.calls.push('get'); return { ...h.input.row, state: h.calls.includes('pause') ? state : 'waiting' } }
    expect(await h.run()).toBe('deferred')
    expect(h.calls).toEqual(['get', 'pause', 'get'])
    expect(h.notices).toEqual([])
  })

  test.each(['missing launch start', 'old launch start', 'old MCP entry'] as const)('unknown resume defers without more mutations with %s', async missing => {
    const h = fixture(), life = createDeliveryLifecycle({})
    const continuation = life.beginCoveredReconnect(h.input.key, h.input.row.session_id)!
    let row = h.input.row, connection = { connected: true }
    const run = createCoveredReconnect()
    const input = { ...h.input, continuation, connection: () => connection,
      readRow: async () => { life.observeRow(h.input.key, row); return row },
      pause: async () => { h.calls.push('pause'); row = { ...row, state: 'ended', ended_at: '2026-12-02T12:00:01Z' } },
      resume: async () => {
        h.calls.push('resume')
        row = { ...row, state: 'pending', launch_started_at: missing === 'missing launch start' ? undefined :
          missing === 'old launch start' ? '2026-12-02T12:00:00Z' : '2026-12-02T12:00:02Z' }
        life.observeRow(h.input.key, row)
        row = { ...row, state: 'waiting', ended_at: undefined, launch_started_at: undefined }
        if (missing !== 'old MCP entry') connection = { connected: true }
        throw errCallTimeout('resume')
      },
    }
    try {
      await expect(run(input)).rejects.toBeInstanceOf(errCallTimeout().constructor)
      expect(await run(input)).toBe('deferred')
      expect(await run(input)).toBe('deferred')
      expect(h.calls).toEqual(['pause', 'resume'])
      // Only a newer AD launch plus a different connected entry resolves uncertainty.
      life.observeRow(h.input.key, { ...row, state: 'pending', launch_started_at: '2026-12-02T12:00:02Z' })
      connection = { connected: true }
      expect(await run(input)).toBe('ok')
      expect(h.calls).toEqual(['pause', 'resume'])
    } finally { await life.stop() }
  })

  test('CR1 definite create failure retries only resume after fresh same-conversation finished evidence', async () => {
    const h = fixture()
    let attempts = 0
    h.input.resume = async () => { h.calls.push('resume'); if (++attempts === 1) throw errTmuxSessionCreate(); return COVERED_RESUME_RESUMED }
    await expect(h.run()).rejects.toBeInstanceOf(errTmuxSessionCreate().constructor)
    expect(await h.run()).toBe('ok')
    expect(h.calls.filter(call => call === 'pause')).toHaveLength(1)
    expect(h.calls).toEqual(['get', 'pause', 'get', 'resume', 'get', 'get', 'resume'])
    expect(h.notices).toEqual([])
  })

  test.each([COVERED_AD_VERSION, COVERED_AD_RC_VERSION])('default factory checks fresh finished row before resume on %s', async version => {
    const h = fixture(version)
    expect(await h.run()).toBe('ok')
    expect(h.calls).toEqual(['get', 'pause', 'get', 'resume'])
    expect(h.notices).toEqual([])
  })
  test.each([CI_AD_RUNTIME_VERSION, DEV_UNPARSEABLE_VERSION, ''])('a client with getDelivery but unsupported binary %s never pauses', async version => {
    const h = fixture(version)
    expect(await h.run()).toBe('restart-required')
    expect(await h.run()).toBe('restart-required')
    expect(h.calls).toEqual([])
    expect(h.notices).toHaveLength(1)
  })
  // SR-4.6: the callback decides on exactly the fresh finished same-session
  // row read after the pause. Only a resume ends the run `ok`; a replacement
  // is a new session, never the old one reconnected; a deferral keeps the
  // completed pause, so a later run reads the row again and pauses no more.
  test('the resume callback is given exactly the fresh finished row read after the pause', async () => {
    const h = fixture()
    const given: unknown[] = []
    let finished: unknown
    h.input.pause = async () => { h.calls.push('pause') }
    h.input.readRow = async () => { h.calls.push('get'); return (finished = h.calls.includes('pause') ? { ...h.input.row, state: 'ended' } : h.input.row) as typeof h.input.row }
    const input = { ...h.input, resume: async (row: GetResult): Promise<CoveredResumeDecision> => { given.push(row); return COVERED_RESUME_RESUMED } }
    expect(await createCoveredReconnect()(input)).toBe('ok')
    expect(given).toHaveLength(1)
    expect(given[0]).toBe(finished)
  })

  test('a replacement answers replacement, never ok, and is not resumed again by a later run', async () => {
    const h = fixture()
    h.input.resume = async (): Promise<CoveredResumeDecision> => { h.calls.push('resume'); return COVERED_RESUME_REPLACEMENT }
    expect(await h.run()).toBe(COVERED_RESUME_REPLACEMENT)
    expect(COVERED_RESUME_REPLACEMENT).toBe('replacement')
    expect(h.calls).toEqual(['get', 'pause', 'get', 'resume'])
    expect(h.notices).toEqual([])
  })

  test('a deferral answers deferred and keeps the completed pause: the next run reads the row again and decides, with no second pause', async () => {
    const h = fixture()
    const decisions: CoveredResumeDecision[] = [COVERED_RESUME_DEFERRED, COVERED_RESUME_RESUMED]
    h.input.resume = async () => { h.calls.push('resume'); return decisions.shift()! }
    expect(await h.run()).toBe('deferred')
    expect(await h.run()).toBe('ok')
    expect(h.calls.filter(call => call === 'pause')).toHaveLength(1)
    // the next run's own read and its fresh finished read, as after a definite create failure (CR1 above).
    expect(h.calls).toEqual(['get', 'pause', 'get', 'resume', 'get', 'get', 'resume'])
    expect([COVERED_RESUME_RESUMED, COVERED_RESUME_DEFERRED]).toEqual(['resumed', 'deferred'])
  })

  test('missing binaryVersion never pauses', async () => {
    const h = fixture(); h.input.client.binaryVersion = undefined
    expect(await h.run()).toBe('restart-required')
    expect(h.calls).toEqual([]); expect(h.notices).toHaveLength(1)
  })
  test('an old client cannot pause even with a covering binary', async () => {
    const h = fixture(COVERED_AD_VERSION, false)
    expect(await h.run()).toBe('restart-required')
    expect(h.calls).toEqual([]); expect(h.notices).toHaveLength(1)
  })
})


import { nativePauseRefusal, REFUSAL_CAUSES } from './test-helpers/covered-reconnect-refusals.ts'
describe('b.1w4 C native pause observation seam', () => {
  test.each([...REFUSAL_CAUSES])('%s reports each actual native refusal once before busy-return or fresh-row recovery', async cause => {
    const h = fixture(), observed: string[] = []
    h.input.pause = async () => { h.calls.push('pause'); throw nativePauseRefusal(cause) }
    const input = { ...h.input, onPauseRefused: (label: string) => observed.push(label) }
    let answer: string | undefined, thrown: unknown
    try { answer = await createCoveredReconnect()(input) } catch (error) { thrown = error }
    expect(observed).toEqual([cause === 'future-cause' ? 'unknown' : cause])
    if (cause === 'future-cause') { expect(thrown).toBeInstanceOf(nativePauseRefusal(cause).constructor); expect(answer).toBeUndefined() }
    else { expect(answer).toBe('deferred'); expect(thrown).toBeUndefined() }
    expect(h.calls.includes('resume')).toBe(false)
  })

  test('successful conditional pause reports progress once before resume', async () => {
    const h = fixture(), progress: string[] = []
    const input = { ...h.input, onPauseAccepted: () => { progress.push('accepted'); expect(h.calls.includes('resume')).toBe(false) } }
    expect(await createCoveredReconnect()(input)).toBe('ok')
    expect(progress).toEqual(['accepted'])
  })
})
