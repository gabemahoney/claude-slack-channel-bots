/** Import-safe evidence for test-107. Native transcripts, never terminal text. */
import type { ReceiptAdapters, TranscriptEntry } from '../integration/fixtures/transcript-receipts.ts'
import { nativeInputAdmission, nativeInputObservation } from './native-input-proof.ts'

export const LEGACY_NATIVE_INPUT = 'legacy normalization fixture'
export const LEGACY_NATIVE_ACK = 'LEGACY-NATIVE-ACK'

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason)
}

export interface LegacyNativeReadiness {
  spawn_returned_at_ms?: number; first_observed_at_ms?: number; ready_observed_at_ms?: number
  checked_at_ms?: number; first_row?: any; first_only?: boolean
}

/** Timing supplements AD admission for this legacy fixture; it infers no TUI state. */
export function legacyNativeReadinessWindow(window: LegacyNativeReadiness) {
  const { spawn_returned_at_ms: spawn, first_observed_at_ms: first, ready_observed_at_ms: ready, checked_at_ms: checked } = window
  check(Number.isSafeInteger(spawn) && spawn! > 0, 'legacy native readiness has no valid spawn time')
  check(Number.isSafeInteger(first) && first! > 0, 'legacy native readiness has no valid first observation time')
  check(Number.isSafeInteger(checked) && checked! >= first!, 'legacy native readiness observation is in the future')
  check(first! >= spawn! + 3000, 'legacy native readiness first observation precedes spawn window')
  if (window.first_only) return
  check(Number.isSafeInteger(ready) && ready! > 0, 'legacy native readiness has no valid second observation time')
  check(ready! <= checked!, 'legacy native readiness observation is in the future')
  check(ready! >= first! + 3000, 'legacy native readiness observation gap is incomplete')
}

export function legacyNativeReady(row: any, instance: string, cwd: string, before?: any, readiness?: LegacyNativeReadiness) {
  nativeInputAdmission(row, { instance, cwd }, before)
  if (readiness) {
    legacyNativeReadinessWindow(readiness)
    if (!readiness.first_only) {
      nativeInputAdmission(readiness.first_row, { instance, cwd })
      nativeInputAdmission(row, { instance, cwd }, readiness.first_row)
    }
  }
}

export function legacyNativeProof(before: any, after: any, entries: readonly TranscriptEntry[], adapters: ReceiptAdapters) {
  legacyNativeReady(before, before.instance_id, before.cwd)
  legacyNativeReady(after, before.instance_id, before.cwd)
  nativeInputObservation(before, after, { instance: before.instance_id, cwd: before.cwd })
  check(Number.isFinite(before.fixture_observed_at_ms), 'legacy input has no admission time')
  const own = entries.filter(e => e.path === after.jsonl_path && e.value?.sessionId === after.session_id
    && e.value.isSidechain !== true && !e.path.includes('/subagents/'))
  const receipts = own.filter(e => e.kind === 'take-in' && typeof e.text === 'string'
    && adapters.receiptTextMatches(e.text, LEGACY_NATIVE_INPUT))
  check(receipts.length === 1, 'legacy native input missing or duplicated')
  const receipt = receipts[0]!
  check(receipt.at >= before.fixture_observed_at_ms && receipt.value.type === 'user'
    && receipt.value.isMeta !== true && typeof receipt.uuid === 'string' && receipt.uuid.length > 0,
  'legacy native receipt is stale or not a user input')
  const completed = own.filter(e => e.offset > receipt.offset && e.at >= receipt.at
    && e.value.type === 'assistant' && !e.value.isApiErrorMessage
    && ['end_turn', 'stop_sequence'].includes(e.value.message?.stop_reason)
    && Array.isArray(e.value.message?.content)
    && e.value.message.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('').trim() === LEGACY_NATIVE_ACK)
  check(completed.length === 1, 'legacy native acknowledgement missing or duplicated')
  return { instance_id: after.instance_id, session_id: after.session_id, receipt_uuid: receipt.uuid,
    inputs: receipts.length, completed_answers: completed.length }
}
