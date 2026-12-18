/**
 * A Persona's one-shot Handoff Binding. The acknowledgement fixes both
 * ends of the window. Reading the clock later never changes the binding.
 *
 * SPDX-License-Identifier: MIT
 */

export interface HandoffBinding {
  readonly fromAgent: string
  readonly requestId: string
  readonly acknowledgedAt: string
  readonly windowMs: number
}

export type HandoffBindingRecord = ReadonlyMap<string, HandoffBinding>

/** The trigger for a discard. Only the outcome renderer gives expiry precedence. */
export type HandoffNotAppliedReason = 'past-window' | 'key-not-configured-at-start' | 'persona-state-torn-down' | 'replaced' | 'cleared'

export interface HandoffDiscard {
  readonly key: string
  readonly binding: HandoffBinding
  readonly reason: HandoffNotAppliedReason
  readonly at: number
}

export type HandoffBindingPutResult =
  | { readonly outcome: 'written'; readonly previous: HandoffBinding | undefined }
  | { readonly outcome: 'failed'; readonly failureLine: string }

export type HandoffBindingRemoveResult =
  | { readonly outcome: 'unchanged' }
  | { readonly outcome: 'written'; readonly removed: HandoffBinding }
  | { readonly outcome: 'failed'; readonly removed: HandoffBinding; readonly failureLine: string }

export interface HandoffBindingsStartupResult {
  readonly outcome: 'written' | 'unchanged' | 'failed'
  readonly discarded: readonly HandoffDiscard[]
  readonly failureLine?: string
}

/** A clock rollback before acknowledgement or an unrepresentable instant closes the window. */
export function isHandoffBindingInWindow(binding: HandoffBinding, nowMs: number): boolean {
  const elapsed = nowMs - Date.parse(binding.acknowledgedAt)
  return elapsed >= 0 && elapsed < binding.windowMs
}
