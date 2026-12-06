/** Import-safe evidence for test-107. Native transcripts, never terminal text. */
import type { ReceiptAdapters, TranscriptEntry } from '../integration/fixtures/transcript-receipts.ts'
import { nativeInputAdmission, nativeInputObservation } from './native-input-proof.ts'

export const LEGACY_NATIVE_INPUT = 'legacy normalization fixture'
export const LEGACY_NATIVE_ACK = 'LEGACY-NATIVE-ACK'

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason)
}

export function legacyNativeReady(row: any, instance: string, cwd: string, before?: any) {
  nativeInputAdmission(row, { instance, cwd }, before)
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
