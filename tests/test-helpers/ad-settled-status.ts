/** b.qky's measured raw AD resume timeline. State is settled; launch start
 * follows raw state. Only get carries the time of the last raw change.
 * Contract: agent-director/dist/types.d.ts StatusResult (656-727), GetResult. */
import type { StatusResult } from 'agent-director'
import { cannedStatusResult } from './agent-director-stub.ts'

export const RESUME_SETTLE_MS = 1500
export const RESUME_WAITING_AT = 681
export const RESUME_WORKING_AT = 1546
export const RESUME_SETTLED_WORKING_AT = RESUME_WORKING_AT + RESUME_SETTLE_MS
export const RESUME_FIRST_READ_AT = 1202

export function settledResumeStatus(elapsed: number, origin: number): StatusResult {
  return cannedStatusResult({
    state: elapsed < RESUME_SETTLED_WORKING_AT ? 'pending' : 'working',
    launch_started_at: elapsed < RESUME_WAITING_AT ? new Date(origin).toISOString() : undefined,
  })
}

export function resumeRawChangedAt(elapsed: number, origin: number): string {
  return new Date(origin + (elapsed >= RESUME_WORKING_AT ? RESUME_WORKING_AT
    : elapsed >= RESUME_WAITING_AT ? RESUME_WAITING_AT : 0)).toISOString()
}
