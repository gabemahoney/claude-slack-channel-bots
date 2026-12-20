/**
 * Server and CLI share this format without loading the AD client. The
 * server supplies already described failures. A store failureLine goes
 * once to the caller's server logger, never to this two-log sink.
 *
 * SPDX-License-Identifier: MIT
 */

import { join } from 'node:path'

import {
  isHandoffBindingInWindow,
  type HandoffBinding,
  type HandoffDiscard,
  type HandoffNotAppliedReason,
} from './handoff-binding.ts'
import { appendLogLine } from './logging.ts'
import { renderLogMessageText } from './persona-connection-errors.ts'
import { retiredKeyRef } from './retired-keys.ts'

export const HANDOFF_OUTCOME_LOG_FILE_NAME = 'clean_restart.log'
export const HANDOFF_ACCEPTED_PREFIX = '[slack] handoff accepted:'
export const HANDOFF_FAILED_PREFIX = '[slack] handoff failed:'
export const HANDOFF_UNKNOWN_PREFIX = '[slack] handoff unknown:'
export const HANDOFF_NOT_APPLIED_PREFIX = '[slack] handoff not applied:'

/** Keep the request ID first, so matching it never searches inside an arbitrary agent ID or key. */
function outcomeLead(prefix: string, key: string, binding: HandoffBinding): string {
  const request = JSON.stringify(renderLogMessageText(binding.requestId))
  const source = JSON.stringify(renderLogMessageText(binding.fromAgent))
  return `${prefix} request_id=${request} ${retiredKeyRef(key)} from_agent=${source} — `
}

export function handoffAcceptedLine(key: string, binding: HandoffBinding): string {
  return outcomeLead(HANDOFF_ACCEPTED_PREFIX, key, binding) +
    'AD now records the Adopted Session for the Original AD; its get shows whether the Persona reported in'
}

const RESUME_ERROR_CONTINUATION = 'continuing with the existing resume-error handling'

export function handoffFailedLine(
  key: string, binding: HandoffBinding, description: string, failure: 'adoption-refusal' | 'failed',
): string {
  const next = failure === 'adoption-refusal' ? 'continuing with one ordinary resume' : RESUME_ERROR_CONTINUATION
  return outcomeLead(HANDOFF_FAILED_PREFIX, key, binding) + `${renderLogMessageText(description)}; ${next}`
}

export function handoffUnknownLine(key: string, binding: HandoffBinding, description?: string): string {
  const detail = renderLogMessageText(description) || 'no answer came'
  return outcomeLead(HANDOFF_UNKNOWN_PREFIX, key, binding) + `${detail}; ${RESUME_ERROR_CONTINUATION}`
}

export function handoffNotAppliedLine(
  key: string, binding: HandoffBinding, reason: HandoffNotAppliedReason, nowMs: number,
): string {
  const trigger = isHandoffBindingInWindow(binding, nowMs) ? reason : 'past-window'
  const lead = outcomeLead(HANDOFF_NOT_APPLIED_PREFIX, key, binding)
  if (typeof trigger === 'object') return lead + `Launch Attempt ended with ${renderLogMessageText(trigger.action)}`
  switch (trigger) {
    case 'past-window': return lead + `past its Binding Window of ${binding.windowMs} ms`
    case 'key-not-configured-at-start': return lead + 'key not configured at start'
    case 'persona-state-torn-down': return lead + 'persona state torn down'
    case 'replaced': return lead + 'replaced by a later Handoff Restart'
    case 'cleared': return lead + 'cleared by an ordinary Named Restart'
  }
}

export type HandoffOutcomeSink = (line: string) => void

export interface HandoffOutcomeSinkDeps {
  stateDir: string
  log: (line: string) => void
  append?: typeof appendLogLine
  now?: () => number
}

/** The existing console redirect owns server.log. Neither destination depends on the other. */
export function createHandoffOutcomeSink(deps: HandoffOutcomeSinkDeps): HandoffOutcomeSink {
  const path = join(deps.stateDir, HANDOFF_OUTCOME_LOG_FILE_NAME)
  const append = deps.append ?? appendLogLine
  return line => {
    try { append(path, line, deps.now?.()) } catch { /* still try the server log */ }
    try { deps.log(line) } catch { /* best effort */ }
  }
}

/** Report each discard at its mutation time, even if its write failed or another sink call threw. */
export function reportHandoffDiscards(sink: HandoffOutcomeSink | undefined, discarded: readonly HandoffDiscard[]): void {
  if (!sink) return
  for (const { key, binding, reason, at } of discarded) {
    try { sink(handoffNotAppliedLine(key, binding, reason, at)) } catch { /* best effort */ }
  }
}
