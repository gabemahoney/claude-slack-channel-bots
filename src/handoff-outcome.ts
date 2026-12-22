/**
 * The server builds and the CLI parses the same request-correlated lines
 * without loading the AD client. The server supplies described failures.
 * Only the sink writes logs. A store failureLine goes once to the caller's
 * server logger, never to this two-log sink.
 *
 * SPDX-License-Identifier: MIT
 */

import { join } from 'node:path'

import {
  HANDOFF_RESTART_AGENT_REASON,
  isHandoffBindingInWindow,
  type HandoffBinding,
  type HandoffDiscard,
  type HandoffNotAppliedReason,
} from './handoff-binding.ts'
import { appendLogLine } from './logging.ts'
import { renderLogMessageText } from './persona-connection-errors.ts'
import { PERSONA_KEY_RE } from './persona-identity.ts'
import { retiredKeyRef } from './retired-keys.ts'

export const HANDOFF_OUTCOME_LOG_FILE_NAME = 'clean_restart.log'
export const HANDOFF_ACCEPTED_PREFIX = '[slack] handoff accepted:'
export const HANDOFF_FAILED_PREFIX = '[slack] handoff failed:'
export const HANDOFF_UNKNOWN_PREFIX = '[slack] handoff unknown:'
export const HANDOFF_NOT_APPLIED_PREFIX = '[slack] handoff not applied:'

const OUTCOME_PREFIXES = [
  ['accepted', HANDOFF_ACCEPTED_PREFIX],
  ['failed', HANDOFF_FAILED_PREFIX],
  ['unknown', HANDOFF_UNKNOWN_PREFIX],
  ['not applied', HANDOFF_NOT_APPLIED_PREFIX],
] as const

/** Keep the request ID first. Use the same field order and delimiters to build the parser. */
function outcomeFields(request: string, persona: string, source: string): string {
  return ` request_id=${request} ${persona} from_agent=${source} — `
}

function outcomeLead(prefix: string, key: string, binding: HandoffBinding): string {
  const request = JSON.stringify(renderLogMessageText(binding.requestId))
  const source = JSON.stringify(renderLogMessageText(binding.fromAgent))
  return prefix + outcomeFields(request, retiredKeyRef(key), source)
}

const ACCEPTED_DETAIL = 'AD now records the Adopted Session for the Original AD; its get shows whether the Persona reported in'
const ORDINARY_CONTINUATION = '; continuing with one ordinary resume'
const RESUME_ERROR_CONTINUATION = '; continuing with the existing resume-error handling'

export function handoffAcceptedLine(key: string, binding: HandoffBinding): string {
  return outcomeLead(HANDOFF_ACCEPTED_PREFIX, key, binding) + ACCEPTED_DETAIL
}

export function handoffFailedLine(
  key: string, binding: HandoffBinding, description: string, failure: 'adoption-refusal' | 'failed',
): string {
  const next = failure === 'adoption-refusal' ? ORDINARY_CONTINUATION : RESUME_ERROR_CONTINUATION
  return outcomeLead(HANDOFF_FAILED_PREFIX, key, binding) + renderLogMessageText(description) + next
}

export function handoffUnknownLine(key: string, binding: HandoffBinding, description?: string): string {
  const detail = renderLogMessageText(description) || 'no answer came'
  return outcomeLead(HANDOFF_UNKNOWN_PREFIX, key, binding) + detail + RESUME_ERROR_CONTINUATION
}

const ACTION_LEAD = 'Launch Attempt ended with '
const WINDOW_LEAD = 'past its Binding Window of '
const DISCARD_DETAILS = {
  'key-not-configured-at-start': 'key not configured at start',
  'persona-state-torn-down': 'persona state torn down',
  replaced: 'replaced by a later Handoff Restart',
  cleared: 'cleared by an ordinary Named Restart',
  'unsupported-agent': HANDOFF_RESTART_AGENT_REASON,
}

export function handoffNotAppliedLine(
  key: string, binding: HandoffBinding, reason: HandoffNotAppliedReason, nowMs: number,
): string {
  const trigger = isHandoffBindingInWindow(binding, nowMs) ? reason : 'past-window'
  const lead = outcomeLead(HANDOFF_NOT_APPLIED_PREFIX, key, binding)
  if (typeof trigger === 'object') return lead + ACTION_LEAD + renderLogMessageText(trigger.action)
  if (trigger === 'past-window') return lead + WINDOW_LEAD + `${binding.windowMs} ms`
  return lead + DISCARD_DETAILS[trigger]
}

/** Diagnostic evidence only. Even an accepted request says nothing about report-in. */
export interface HandoffOutcome {
  readonly kind: typeof OUTCOME_PREFIXES[number][0]
  readonly requestId: string
  readonly detail: string
}

// Match whole JSON strings, then let JSON.parse validate and decode escapes.
const QUOTED = String.raw`"(?:[^"\\]|\\.)*"`
const OUTCOME_FIELDS = new RegExp('^' + outcomeFields(`(${QUOTED})`, `persona=(${QUOTED}|[^" ]+)`, `(${QUOTED})`))

/** Check for truncation only after the prefix has established the kind. */
function completeDetail(kind: HandoffOutcome['kind'], detail: string): boolean {
  switch (kind) {
    case 'accepted': return detail === ACCEPTED_DETAIL
    case 'failed': return detail.endsWith(ORDINARY_CONTINUATION) || detail.endsWith(RESUME_ERROR_CONTINUATION)
    case 'unknown': return detail.length > RESUME_ERROR_CONTINUATION.length && detail.endsWith(RESUME_ERROR_CONTINUATION)
    case 'not applied':
      return Object.values(DISCARD_DETAILS).includes(detail) ||
        (detail.startsWith(ACTION_LEAD) && detail.length > ACTION_LEAD.length) ||
        (detail.startsWith(WINDOW_LEAD) && /^[1-9]\d* ms$/.test(detail.slice(WINDOW_LEAD.length)))
  }
}

/**
 * Parse one complete builder payload or timestamped record without its terminator.
 * File readers must discard any unterminated tail before calling this parser.
 */
export function parseHandoffOutcomeLine(line: string, requestId: string): HandoffOutcome | undefined {
  if (!requestId || /[\r\n\u2028\u2029]/.test(line)) return
  const stamp = /^\[([+\-\d][^\]]*Z)\] /.exec(line)
  if (stamp) line = line.slice(stamp[0].length)
  const prefix = OUTCOME_PREFIXES.find(([, text]) => line.startsWith(text))
  if (!prefix) return
  if (stamp) {
    const time = Date.parse(stamp[1])
    if (!Number.isFinite(time) || new Date(time).toISOString() !== stamp[1]) return
  }
  const [kind, text] = prefix
  const fields = OUTCOME_FIELDS.exec(line.slice(text.length))
  if (!fields) return
  const [lead, request, key, source] = fields
  try {
    if (JSON.parse(request) !== requestId) return
    JSON.parse(source)
    if (key.startsWith('"')) JSON.parse(key)
    else if (!PERSONA_KEY_RE.test(key)) return
  } catch {
    return
  }
  const detail = line.slice(text.length + lead.length)
  if (!completeDetail(kind, detail)) return
  return { kind, requestId, detail }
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
