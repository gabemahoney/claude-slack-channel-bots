import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { captureMcpDeliveryEpoch, clearMcpDeliveryState, forgetMcpDeliveryState, hasDeliveryReceiptSinceMcpConnected, noteDeliveryReceiptConfirmed, noteMcpConnected } from '../src/mcp-delivery-state.ts'
import { makeBusyHarness, type BusyHarness } from './test-helpers/busy-send.ts'
import { cannedBusyResult, cannedDeliveryLookup } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

const KEY = 'alpha', OTHER = 'beta'
const harnesses: BusyHarness[] = []
beforeEach(clearMcpDeliveryState)
afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    try { assertNoLeak([h.calls, h.logs, h.infos, h.notices, h.records()]) }
    finally { await h.cleanup() }
  }
  clearMcpDeliveryState()
})
async function harness() { const h = await makeBusyHarness(); harnesses.push(h); return h }

describe('receipt memory epochs', () => {
  test('absent and captured are false; matching confirmation is idempotent and key-local', () => {
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    const epoch = captureMcpDeliveryEpoch(KEY), other = captureMcpDeliveryEpoch(OTHER)
    expect(captureMcpDeliveryEpoch(KEY)).toBe(epoch)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    noteDeliveryReceiptConfirmed(OTHER, epoch)
    expect(hasDeliveryReceiptSinceMcpConnected(OTHER)).toBe(false)
    noteDeliveryReceiptConfirmed(KEY, epoch); noteDeliveryReceiptConfirmed(KEY, epoch)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(true)
    expect(hasDeliveryReceiptSinceMcpConnected(OTHER)).toBe(false)
    noteDeliveryReceiptConfirmed(OTHER, other)
    expect(hasDeliveryReceiptSinceMcpConnected(OTHER)).toBe(true)
  })

  test.each(['connect', 'replacement', 'forget', 'forget-readd', 'clear'] as const)('%s invalidates a late completion; only a current later observation confirms', boundary => {
    const old = captureMcpDeliveryEpoch(KEY), other = captureMcpDeliveryEpoch(OTHER)
    noteDeliveryReceiptConfirmed(KEY, old); noteDeliveryReceiptConfirmed(OTHER, other)
    if (boundary === 'clear') clearMcpDeliveryState()
    else if (boundary.startsWith('forget')) forgetMcpDeliveryState(KEY)
    else { noteMcpConnected(KEY); if (boundary === 'replacement') noteMcpConnected(KEY) }
    if (boundary === 'forget-readd') captureMcpDeliveryEpoch(KEY)
    noteDeliveryReceiptConfirmed(KEY, old)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    expect(hasDeliveryReceiptSinceMcpConnected(OTHER)).toBe(boundary !== 'clear')
    const current = captureMcpDeliveryEpoch(KEY)
    expect(current).not.toBe(old)
    noteDeliveryReceiptConfirmed(KEY, current)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(true)
  })
})

/** The real consumer records observation time, then only completes after the
 * real journal append. The engine's supplied closure is covered in its suite. */
function confirmation(h: BusyHarness) {
  const counts = { prepared: 0, completed: 0 }
  return {
    counts,
    prepareReceiptConfirmation() {
      counts.prepared++
      const epoch = captureMcpDeliveryEpoch(KEY)
      return () => {
        expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
        counts.completed++
        noteDeliveryReceiptConfirmed(KEY, epoch)
      }
    },
  }
}

describe('covered result observation and durable completion', () => {
  test.each(['send', 'lookup'] as const)('a connection while %s is pending precedes the observed result epoch', async via => {
    const h = await harness(), hook = confirmation(h)
    const entered = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>()
    if (via === 'send') h.script.sendKeysFn = async () => { entered.resolve(); await answer.promise; return cannedBusyResult({ class: 'delivered_confirmed', final: true, wait: null }) }
    else {
      h.script.sendKeysResult = cannedBusyResult()
      expect(await h.step(hook)).toBe('waiting')
      await h.advance()
      h.script.getDeliveryFn = async () => { entered.resolve(); await answer.promise; return cannedDeliveryLookup(cannedBusyResult({ class: 'delivered_confirmed', final: true, wait: null })) }
    }
    const delivering = h.step(hook)
    await entered.promise
    expect(hook.counts).toEqual({ prepared: 0, completed: 0 })
    noteMcpConnected(KEY)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    answer.resolve()
    expect(await delivering).toBe('delivered')
    expect(hook.counts).toEqual({ prepared: 1, completed: 1 })
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(true)
    expect(h.completions).toBe(1)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toHaveLength(via === 'send' ? 0 : 1)
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([expect.objectContaining({ receipt: { path: 'agent-director:get-delivery', uuid: h.intent().delivery_request_id } })])
    if (via === 'lookup') expect(h.calls.getDeliveryCalls[0]).toEqual({ caller_uuid: h.intent().caller_uuid, delivery_request_id: h.intent().delivery_request_id })
  })

  test.each(['connect', 'forget', 'clear', 'none'] as const)('%s while delivered append waits cannot credit the wrong epoch', async boundary => {
    const h = await harness(), hook = confirmation(h)
    h.script.sendKeysResult = cannedBusyResult({ class: 'delivered_confirmed', final: true, wait: null })
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const append = h.queue.append.bind(h.queue)
    h.queue.append = async (key, record) => {
      if (record.kind === 'delivered') { entered.resolve(); await release.promise }
      await append(key, record)
    }
    const delivering = h.step(hook)
    await entered.promise
    expect(hook.counts).toEqual({ prepared: 1, completed: 0 })
    expect(h.completions).toBe(0)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    expect(h.records().filter(r => r.kind === 'delivered')).toEqual([])
    if (boundary === 'connect') noteMcpConnected(KEY)
    if (boundary === 'forget') { forgetMcpDeliveryState(KEY); captureMcpDeliveryEpoch(KEY) }
    if (boundary === 'clear') clearMcpDeliveryState()
    release.resolve()
    expect(await delivering).toBe('delivered')
    expect(h.completions).toBe(1)
    expect(hook.counts).toEqual({ prepared: 1, completed: 1 })
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(boundary === 'none')
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toEqual([])
  })

  test('rejected append confirms nothing; a genuinely new lookup captures the current epoch', async () => {
    const h = await harness(), hook = confirmation(h)
    const result = cannedBusyResult({ class: 'delivered_confirmed', final: true, wait: null })
    h.script.sendKeysResult = result
    h.script.getDeliveryResult = cannedDeliveryLookup(result)
    const append = h.queue.append.bind(h.queue)
    let fail = true
    h.queue.append = async (key, record) => {
      if (fail && record.kind === 'delivered') throw new Error('injected receipt append failure')
      await append(key, record)
    }
    await expectRejectionToThrow(h.step(hook), 'injected receipt append failure')
    const intent = h.intent()
    expect(hook.counts).toEqual({ prepared: 1, completed: 0 })
    expect(h.completions).toBe(0)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    noteMcpConnected(KEY); fail = false
    await h.advance()
    expect(await h.step(hook)).toBe('delivered')
    expect(hook.counts).toEqual({ prepared: 2, completed: 1 })
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(true)
    expect(h.completions).toBe(1)
    expect(h.intent()).toEqual(intent)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toEqual([{ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }])
    clearMcpDeliveryState(); await h.restart()
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    expect(h.queue.openCount(KEY)).toBe(0)
  })

  test.each([
    ['sent_unconfirmed', true, 'handed_over_not_proven', 'delivered'],
    ['sent_unconfirmed', true, 'wait_turn_raced', 'delivered'],
    ['sent_unconfirmed', true, 'transport_uncertain', 'blocked'],
    ['sent_unconfirmed', false, 'awaiting_proof', 'waiting'],
    ['delivered_confirmed', false, 'awaiting_proof', 'waiting'],
    ['queued', false, 'turn_running', 'waiting'],
    ['held', false, 'dialog', 'waiting'],
  ] as const)('%s final=%s reason=%s never prepares a confirmation', async (klass, final, reason, action) => {
    const h = await harness(), hook = confirmation(h)
    h.script.sendKeysResult = cannedBusyResult({ class: klass, final, reason, wait: final ? null : { reason, since: '' } })
    expect(await h.step(hook)).toBe(action)
    expect(hook.counts).toEqual({ prepared: 0, completed: 0 })
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    expect(h.completions).toBe(action === 'delivered' ? 1 : 0)
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(action === 'delivered' ? 1 : 0)
    expect(h.records().filter(r => r.kind === 'submitted')).toHaveLength(1)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toEqual([])
  })

  test('unknown lookup preserves the pair and never prepares confirmation', async () => {
    const h = await harness(), hook = confirmation(h)
    h.script.sendKeysResult = cannedBusyResult()
    expect(await h.step(hook)).toBe('waiting')
    const intent = h.intent()
    h.script.getDeliveryResult = cannedDeliveryLookup(null, 'unknown')
    h.ready(false); await h.advance()
    expect(await h.step(hook)).toBe('waiting')
    expect(hook.counts).toEqual({ prepared: 0, completed: 0 })
    expect(h.completions).toBe(0)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
    expect(h.calls.sendKeysCalls).toHaveLength(1)
    expect(h.calls.getDeliveryCalls).toEqual([{ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }])
    expect(h.intent()).toEqual(intent)
  })

  test.each(['delivered_confirmed', 'sent_unconfirmed'] as const)('optional consumer absent: final %s still advances durably', async klass => {
    const h = await harness()
    h.script.sendKeysResult = cannedBusyResult({ class: klass, final: true, reason: klass === 'sent_unconfirmed' ? 'handed_over_not_proven' : 'exact_intake', wait: null })
    expect(await h.step()).toBe('delivered')
    expect(h.completions).toBe(1)
    expect(h.queue.openCount(KEY)).toBe(0)
    expect(h.records().filter(r => r.kind === 'delivered')).toHaveLength(1)
    expect(hasDeliveryReceiptSinceMcpConnected(KEY)).toBe(false)
  })
})
