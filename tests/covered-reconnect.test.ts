import { describe, expect, test } from 'bun:test'
import { createCoveredReconnect } from '../src/covered-delivery.ts'
import { createDeliveryLifecycle } from '../src/delivery-lifecycle.ts'
import { cannedGetResult, errCallTimeout, errTmuxSessionCreate, makeStubClient } from './test-helpers/agent-director-stub.ts'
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
    resume: async () => { calls.push('resume') },
    log: () => {}, notify: (text: string) => notices.push(text),
  }
  return { input, calls, notices, run: () => run(input) }
}

describe('b.6hj conditional reconnect runtime guard', () => {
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
    h.input.resume = async () => { h.calls.push('resume'); if (++attempts === 1) throw errTmuxSessionCreate() }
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
