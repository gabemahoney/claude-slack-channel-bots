/** Real journal + covered adapter, synthetic AD custody facts, manual time. */
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GetResult } from 'agent-director'
import type { CoveredClient, CoveredDeliveryStep, CoveredLegacyHoldKind } from '../../src/covered-delivery.ts'
import type { AcceptedInput, DeliveryQueueOptions, SubmittedRecord } from '../../src/delivery-queue.ts'
import { adShapedRow, cannedGetResult, makeStubCallLog, makeStubClient, type StubClientOptions } from './agent-director-stub.ts'
import { createFakeClock } from './fake-clock.ts'
import { injectedInput, makeQueue, readQueue } from './delivery-queue.ts'
import { createQueueDeliveryReceiptReader } from '../../src/delivery-receipt.ts'
import { agentProfileForRow } from '../../src/agent-profiles.ts'

export async function makeBusyHarness(options: { fs?: DeliveryQueueOptions['fs']; input?: AcceptedInput } = {}) {
  const root = fs.mkdtempSync(join(tmpdir(), 'busy-send-'))
  const clock = createFakeClock({ start: 1000 })
  let queue = await makeQueue(root, { ...options, now: clock.now })
  let ready = true, completions = 0
  const logs: string[] = [], infos: string[] = [], notices: string[] = [], calls = makeStubCallLog()
  const noticeDetails: Array<{ reason: string; legacyTs?: string; legacyHoldKind?: CoveredLegacyHoldKind }> = []
  const script: StubClientOptions = { ...calls }
  const client = makeStubClient(script)
  let row = cannedGetResult({ instance_id: 'cscb_alpha', busy_send: 'covered', session_id: 'session' })
  let read: () => Promise<GetResult | undefined> = async () => row
  let call: CoveredDeliveryStep['call'] = async (_verb, run) => run(client)
  const module = await import('../../src/covered-delivery.ts')
  const adapterDeps = () => {
    const reader = createQueueDeliveryReceiptReader(queue, 'alpha')
    return { queue, now: clock.now, readLegacyReceipt: ({ row, item, part }: Pick<CoveredDeliveryStep, 'row' | 'item' | 'part'>) => reader.read(agentProfileForRow(row.agent)?.deliveryTranscript, row, item, part),
      log: (_key: string, reason: string) => logs.push(reason), info: (_key: string, reason: string) => infos.push(reason), notify: (_key: string, reason: string, legacyTs?: string, _seq?: number, legacyHoldKind?: CoveredLegacyHoldKind) => { notices.push(reason); noticeDetails.push({ reason, legacyTs, legacyHoldKind }) } }
  }
  let adapter = module.createCoveredDelivery(adapterDeps())
  const accepted = await queue.accept('alpha', options.input ?? injectedInput({ text: 'exact\n🙂 <tag>\tbytes' }))
  if (accepted.status !== 'accepted') throw new Error('busy fixture acceptance failed')
  const seq = accepted.seq
  await queue.append('alpha', { v: 1, kind: 'fixed', seq, parts: [accepted.item!.accepted.text] })
  return {
    root, clock, get queue() { return queue }, seq, script, calls, client, logs, infos, notices, noticeDetails, module,
    get row() { return row }, set row(value) { row = value },
    get completions() { return completions },
    advance(ms = module.COVERED_DELIVERY_POLL_MS) { return clock.advance(ms) },
    ready(value: boolean) { ready = value },
    read(fn: typeof read) { read = fn }, call(fn: typeof call) { call = fn },
    records() { return readQueue(root) },
    intent() { return queue.item('alpha', seq)!.records.find((r): r is SubmittedRecord => r.kind === 'submitted')! },
    resetAdapter() { adapter = module.createCoveredDelivery(adapterDeps()) },
    step(overrides: Partial<CoveredDeliveryStep> = {}) {
      return adapter.step({ key: 'alpha', row: adShapedRow(row), item: queue.item('alpha', seq)!, part: 1, readRow: async () => { const r = await read(); return r && adShapedRow(r) }, ready: () => ready,
        client: async () => client as CoveredClient, call: (verb, run) => call(verb, run), delivered: () => { completions++ }, ...overrides,
        ...(overrides.row ? { row: adShapedRow(overrides.row) } : {}) })
    },
    async restart() { await queue.stop(); queue = await makeQueue(root, { ...options, now: clock.now }); adapter = module.createCoveredDelivery(adapterDeps()) },
    async cleanup() { await queue.stop(); fs.rmSync(root, { recursive: true, force: true }) },
  }
}
export type BusyHarness = Awaited<ReturnType<typeof makeBusyHarness>>
