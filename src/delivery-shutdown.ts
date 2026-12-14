import type { DeliveryStallErrorClass } from './ad-error-class.ts'
import { renderLogMessageText } from './persona-connection-errors.ts'

export const TYPED_SHUTDOWN_LOG_PREFIX = '[slack] typed-shutdown-settle:'
export type TypedShutdownOutcome = 'enter-dispatched' | 'unsettled' | 'cancelled'
export type TypedShutdownReason = DeliveryStallErrorClass | 'accepted' | 'pending' | 'guard' | 'lease' | 'state' | 'coverage' | 'read-refused' | 'read-cancelled' | 'launch-changed' | 'deadline' | 'budget'
export interface TypedShutdownResult { key: string; outcome: TypedShutdownOutcome; reason: TypedShutdownReason }

export function buildTypedShutdownEntryLine(candidates: number): string {
  return `${TYPED_SHUTDOWN_LOG_PREFIX} begin candidates=${candidates}`
}
export function buildTypedShutdownEndLine(results: readonly TypedShutdownResult[]): string {
  return `${TYPED_SHUTDOWN_LOG_PREFIX} end outcomes=${JSON.stringify(results.map(result => ({
    persona: renderLogMessageText(result.key), outcome: result.outcome, reason_class: result.reason,
  })))}`
}
