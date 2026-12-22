/**
 * A Persona's one-shot Handoff Binding. The acknowledgement fixes both
 * ends of the window. Reading the clock later never changes the binding.
 *
 * SPDX-License-Identifier: MIT
 */

export const HANDOFF_RESTART_AGENT_REASON = 'Handoff Restart supports Claude Code personas only in this release'

export interface HandoffBinding {
  readonly fromAgent: string
  readonly requestId: string
  readonly acknowledgedAt: string
  readonly windowMs: number
}

export type HandoffBindingRecord = ReadonlyMap<string, HandoffBinding>

/** Launch owners supply the final action. The renderer gives expiry precedence at every discard. */
export type HandoffNotAppliedReason =
  | 'past-window' | 'key-not-configured-at-start' | 'persona-state-torn-down' | 'replaced' | 'cleared' | 'unsupported-agent'
  | { readonly action: string }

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

/** Check at use or discard. The exact end, rollback before acknowledgement and invalid times are outside. */
export function isHandoffBindingInWindow(binding: HandoffBinding, nowMs: number): boolean {
  const elapsed = nowMs - Date.parse(binding.acknowledgedAt)
  return elapsed >= 0 && elapsed < binding.windowMs
}
