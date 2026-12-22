/** Test 41 observations only. These facts never authorize delivery or keys. */
import { boundedInteger, fixedObject } from './codex-failure.ts'
import type { CodexCaptureInput } from './codex-evidence.ts'

export const DELIVERY_SUBSTAGES = ['probe', 'basic', 'burst', 'crash-recovery', 'successor', 'trailing-at', 'trailing-dollar', 'other'] as const
export const DELIVERY_WAIT_REASONS = ['state', 'marker', 'mcp', 'relay-off', 'held', 'covered-held', 'dialog-hold',
  'relay-fallen-back', 'relay-held', 'transcript-unreadable', 'queue-unwritable', 'not-now', 'receipt', 'backoff'] as const
export const DELIVERY_RECORD_KINDS = ['accepted', 'fixed', 'sent', 'delivered', 'refused', 'noticed', 'submission-blocked'] as const
export const RECEIPT_EXPORT_REASONS = ['missing-identity', 'no-sent-inputs', 'unmatched-input', 'ambiguous-match',
  'invalid-shape', 'binding-mismatch', 'redaction-refused', 'capture-unavailable'] as const
export interface DeliveryContext { substage: typeof DELIVERY_SUBSTAGES[number]; seq: number | null; part: number | null }
export interface DeliveryObservation {
  sampledAt: number; source: 'engine' | 'helper' | 'cleanup'
  rolloutSampledAt: number | null; rolloutSource: 'helper' | null
}
const integer = (v: unknown) => boundedInteger(v, Number.MAX_SAFE_INTEGER)
export function projectDeliveryContext(value: unknown): DeliveryContext {
  const v = fixedObject(value, ['substage', 'seq', 'part'])
  if (!DELIVERY_SUBSTAGES.includes(v.substage) || (v.seq !== null && (!integer(v.seq) || v.seq === 0))
    || (v.part !== null && (!integer(v.part) || v.part === 0)) || (v.seq === null) !== (v.part === null)) throw new Error('invalid delivery context')
  return { substage: v.substage, seq: v.seq, part: v.part }
}
export function projectDeliveryObservation(value: unknown): DeliveryObservation | null {
  if (value === null) return null
  const v = fixedObject(value, ['sampledAt', 'source', 'rolloutSampledAt', 'rolloutSource'])
  if (!integer(v.sampledAt) || !['engine', 'helper', 'cleanup'].includes(v.source)
    || (v.rolloutSampledAt === null ? v.rolloutSource !== null : !integer(v.rolloutSampledAt) || v.rolloutSource !== 'helper')) throw new Error('invalid delivery observation')
  return { sampledAt: v.sampledAt, source: v.source, rolloutSampledAt: v.rolloutSampledAt, rolloutSource: v.rolloutSource }
}
export interface ReceiptExportSummary {
  sentInputs: number; matchedInputs: number; unmatchedInputs: number; exactMatches: number[]; complete: boolean
}
interface ExportRefusal { reason: typeof RECEIPT_EXPORT_REASONS[number]; counts: ReceiptExportSummary | null }
function exportRefusals(create = false): WeakMap<object, ExportRefusal> | undefined {
  let registry = Object.getOwnPropertyDescriptor(exportRefusals, 'registry')?.value as WeakMap<object, ExportRefusal> | undefined
  if (!registry && create) {
    registry = new WeakMap()
    Object.defineProperty(exportRefusals, 'registry', { value: registry })
  }
  return registry
}
export function receiptExportRefusal(reason: ExportRefusal['reason'], counts: ReceiptExportSummary | null = null): Error {
  const error = new Error('Codex receipt capture unavailable or invalid')
  exportRefusals(true)!.set(error, { reason, counts })
  return error
}
export function receiptExportDiagnostic(error: unknown) {
  const details = error !== null && typeof error === 'object' ? exportRefusals()?.get(error) : undefined
  const known = details && RECEIPT_EXPORT_REASONS.includes(details.reason)
  const c = known ? details.counts : null
  if (c && (typeof c.complete !== 'boolean' || !integer(c.sentInputs) || !integer(c.matchedInputs) || !integer(c.unmatchedInputs)
    || c.matchedInputs + c.unmatchedInputs !== c.sentInputs)) return { reason: 'capture-unavailable', sentInputs: null, matchedInputs: null, unmatchedInputs: null }
  return { reason: known ? details.reason : 'capture-unavailable',
    sentInputs: c?.sentInputs ?? null, matchedInputs: c?.complete ? c.matchedInputs : null, unmatchedInputs: c?.complete ? c.unmatchedInputs : null }
}
interface Attempt { at: number; sendKind: 'text' | 'enter' | 'retype' | 'unknown'; attempt: number; sessionIdPresent: boolean; pathPresent: boolean }
interface ItemPart {
  seq: number; part: number; kinds: Record<typeof DELIVERY_RECORD_KINDS[number], number>
  attempts: Attempt[]; fixedBytes: number | null; trailingSigil: '@' | '$' | 'other' | null
  waitReasons: typeof DELIVERY_WAIT_REASONS[number][]; exactReceiptMatches: number | null
}
/** Keep summary history through queue compaction. Private texts exist only for
 * joining actual shim sends to their own fixed parts, never in metadata. */
export function createDeliveryMetadata(check: (raw: string) => void) {
  const items = new Map<number, any>(), waits = new Map<number, Set<typeof DELIVERY_WAIT_REASONS[number]>>()
  const matches = new Map<string, number>(), inputs = new Map<string, number>(), pendingMatches = new Map<string, number>()
  return {
    reset() { items.clear(); waits.clear(); matches.clear(); inputs.clear(); pendingMatches.clear() },
    observeJournal(records: readonly any[]) {
      check(JSON.stringify(records))
      const accepted = records.filter(r => r.kind === 'accepted' && !r.compact)
      this.observe(accepted.map(accepted => ({ accepted,
        fixed: records.find(r => r.kind === 'fixed' && r.seq === accepted.seq),
        records: records.filter(r => r.seq === accepted.seq && !(r.kind === 'accepted' && r.compact)) })))
    },
    observe(current: readonly any[]) {
      check(JSON.stringify(current)) // Original private inputs are scanned before projection.
      for (const item of current) {
        if (!integer(item.accepted?.seq) || !item.accepted.seq) throw new Error('invalid delivery item')
        // A compacted dedupe entry cannot erase an earlier full observation.
        if (!item.accepted.compact) {
          const previous = items.get(item.accepted.seq)
          const records = new Map<string, any>()
          for (const group of [previous?.records ?? [], item.records]) {
            const occurrences = new Map<string, number>()
            for (const r of group) {
              const id = ['accepted', 'fixed'].includes(r.kind) ? r.kind : JSON.stringify(r)
              const occurrence = (occurrences.get(id) ?? 0) + 1
              occurrences.set(id, occurrence)
              records.set(`${id}:${occurrence}`, r)
            }
          }
          items.set(item.accepted.seq, structuredClone({ ...item, records: [...records.values()] }))
        }
      }
    },
    wait(event: any) {
      if (event.type !== 'waiting' || !integer(event.seq) || !DELIVERY_WAIT_REASONS.includes(event.reason)) return
      const reasons = waits.get(event.seq) ?? new Set()
      reasons.add(event.reason); waits.set(event.seq, reasons)
    },
    sent(calls: readonly { text: string; at: number }[]): CodexCaptureInput[] {
      for (const item of items.values()) for (const text of item.fixed?.parts ?? []) {
        const times = calls.filter(call => call.text === text).map(call => call.at)
        if (times.length) inputs.set(text, Math.min(...times))
      }
      pendingMatches.clear()
      return [...inputs].map(([text, sentAt]) => ({ text, sentAt }))
    },
    receipt(text: string, at: number) {
      const sentAt = inputs.get(text)
      if (sentAt !== undefined && Number.isFinite(at) && at >= sentAt) pendingMatches.set(text, (pendingMatches.get(text) ?? 0) + 1)
    },
    receipts(summary: ReceiptExportSummary) {
      if (!summary.complete) {
        // A newer partial scan invalidates totals from an older complete one.
        for (const text of inputs.keys()) matches.delete(text)
        return
      }
      for (const text of inputs.keys()) matches.set(text, pendingMatches.get(text) ?? 0)
    },
    project(): { version: 1; items: ItemPart[] } {
      const result: ItemPart[] = []
      for (const [seq, item] of items) {
        const parts = Math.max(1, item.fixed?.parts.length ?? 0)
        for (let part = 1; part <= parts; part++) {
          const text = item.fixed?.parts[part - 1]
          const own = item.records.filter((r: any) => r.part === undefined || r.part === part)
          const kinds = Object.fromEntries(DELIVERY_RECORD_KINDS.map(kind => [kind, own.filter((r: any) => r.kind === kind).length])) as ItemPart['kinds']
          const attempts = own.filter((r: any) => r.kind === 'sent' && integer(r.at) && integer(r.attempt)).map((r: any): Attempt => ({
            at: r.at, sendKind: ['text', 'enter', 'retype'].includes(r.send_kind) ? r.send_kind : 'unknown', attempt: r.attempt,
            sessionIdPresent: !!r.session_id, pathPresent: !!r.transcript_path,
          }))
          result.push({ seq, part, kinds, attempts, fixedBytes: typeof text === 'string' ? Buffer.byteLength(text) : null,
            trailingSigil: typeof text !== 'string' ? null : text.endsWith('@') ? '@' : text.endsWith('$') ? '$' : 'other',
            waitReasons: DELIVERY_WAIT_REASONS.filter(reason => waits.get(seq)?.has(reason)), exactReceiptMatches: matches.get(text) ?? null })
        }
      }
      const output = { version: 1 as const, items: result }
      check(JSON.stringify(output))
      return output
    },
  }
}
