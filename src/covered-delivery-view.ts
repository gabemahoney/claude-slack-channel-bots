/** Journal-backed covered custody views. Queue position and Pair position are
 * different orders when a Memory Hold is released behind accepted Messages. */
import type { DeliveryQueue, QueueItem, SubmittedRecord, SubmissionBlockedRecord } from './delivery-queue.ts'
import { isQueueItemClosed } from './delivery-queue.ts'
import { isLegacyInputCustodyReason } from './ad-input-custody.ts'

export interface CoveredPair {
  intent: SubmittedRecord
  item: QueueItem
  refused: boolean
  completed: boolean
  blocked: boolean
}
export function coveredPairId(intent: SubmittedRecord): string {
  return JSON.stringify([intent.caller_uuid, intent.delivery_request_id])
}
export function coveredBlock(item: QueueItem): SubmissionBlockedRecord | undefined {
  return item.records.find((r): r is SubmissionBlockedRecord => r.kind === 'submission-blocked' && !isLegacyInputCustodyReason(r.reason) &&
    !item.records.some(done => done.kind === 'refused' && done.attempt === r.attempt) &&
    !item.records.some(intent => intent.kind === 'submitted' && intent.attempt === r.attempt &&
      item.records.some(done => done.kind === 'delivered' && done.part === intent.part)))
}
export function coveredItemBlocked(item: QueueItem): boolean { return coveredBlock(item) !== undefined }
export function coveredPairs(queue: DeliveryQueue, key: string): CoveredPair[] {
  const items = queue.items(key), bySeq = new Map(items.map(item => [item.accepted.seq, {
    item,
    refused: new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : [])),
    delivered: new Set(item.records.flatMap(r => r.kind === 'delivered' ? [r.part] : [])),
    blocked: new Set(item.records.flatMap(r => r.kind === 'submission-blocked' ? [r.attempt] : [])),
  }]))
  // Injected queues can provide this optional view. Real queues always do:
  // per-item snapshots alone cannot recover interleaved journal order.
  const intents = queue.submittedPairs?.(key) ?? items.flatMap(item => item.records.filter((r): r is SubmittedRecord => r.kind === 'submitted'))
  return intents.flatMap(intent => {
    const facts = bySeq.get(intent.seq), item = facts?.item
    if (!facts || !item || item.abandoned || item.withdrawn || item.hold?.state === 'withdrawn') return []
    return [{ intent, item,
      refused: facts.refused.has(intent.attempt),
      completed: facts.delivered.has(intent.part),
      blocked: facts.blocked.has(intent.attempt),
    }]
  })
}
export function pairHasCustody(pair: CoveredPair): boolean { return !pair.refused && !pair.completed }
export function pairNeedsCompletion(pair: CoveredPair): boolean { return pairHasCustody(pair) && !pair.blocked }
export function coveredSubmittedFor(item: QueueItem, part: number): SubmittedRecord | undefined {
  const refused = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
  if (item.abandoned || item.records.some(r => r.kind === 'delivered' && r.part === part)) return undefined
  return item.records.filter((r): r is SubmittedRecord => r.kind === 'submitted' && r.part === part && !refused.has(r.attempt)).at(-1)
}
export function coveredCanComplete(pairs: readonly CoveredPair[], intent: SubmittedRecord): boolean {
  const at = pairs.findIndex(pair => coveredPairId(pair.intent) === coveredPairId(intent))
  return at >= 0 && pairs.slice(0, at).every(pair => !pairNeedsCompletion(pair))
}
export type CoveredFrontier = { item: QueueItem; part: number; stopped?: 'post-hold' | 'blocked' } | undefined
export function coveredFrontier(items: readonly QueueItem[]): CoveredFrontier {
  for (const item of items) {
    if (isQueueItemClosed(item) || item.hold?.state === 'withdrawn' || item.hold?.state === 'unresolved' && item.hold.kind === 'memory') continue
    if (item.hold?.state === 'unresolved') return { item, part: 1, stopped: 'post-hold' }
    if (coveredItemBlocked(item)) return { item, part: 1, stopped: 'blocked' }
    for (let part = 1; part <= (item.fixed?.parts.length ?? 1); part++) {
      if (!item.records.some(r => r.kind === 'delivered' && r.part === part) && !coveredSubmittedFor(item, part)) return { item, part }
    }
  }
}
