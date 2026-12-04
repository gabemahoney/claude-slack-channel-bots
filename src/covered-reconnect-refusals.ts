/** Count actual conditional-pause refusals without changing recovery authority. */
import type { CoveredReconnectRun } from './delivery-lifecycle.ts'
import { NOT_NOW_RETRY_MS } from './delivery-constants.ts'
import { PERSONA_EPISODE_KIND_COVERED_RECONNECT_REFUSED, type PersonaEpisodes } from './persona-episodes.ts'
import { renderPersonaRef } from './persona-identity.ts'
import { describeLogMessage } from './persona-connection-errors.ts'

export const COVERED_RECONNECT_REFUSAL_LOG_EVERY = 5
export const COVERED_RECONNECT_REFUSAL_NOTICE_AFTER = 5

function refusalCause(cause: string): string {
  return ['pause_uncertain', 'exit_uncertain', 'pause_in_progress', 'not_waiting', 'turn_pending', 'agent_not_covered'].includes(cause) ? cause : 'unknown'
}

export function buildCoveredReconnectRefusalLog(key: string, cause: string, count: number, delayMs: number): string {
  return `[slack] covered reconnect persona=${key}: conditional pause refused (cause=${refusalCause(cause)}, count=${count}); reconnect deferred; retry in ${delayMs}ms; queued messages kept`
}

export function buildCoveredReconnectRefusalNoticeRoutingLog(key: string, count: number, muted: boolean): string {
  return `[slack] covered reconnect persona=${key}: refusal notice ${muted ? 'muted by submitted teardown' : 'handed to persona notifier'}; refusals=${count}; automatic retries continue`
}

export function buildCoveredReconnectRefusalClearedLog(key: string, count: number, reason: string): string {
  return `[slack] covered reconnect persona=${key}: refusal episode cleared after ${count} refusal(s); reason=${describeLogMessage(reason)}`
}

export function buildCoveredReconnectRefusedNotice(persona: { key: string; name?: string }, cause: string): string {
  const ref = persona.name === undefined ? `persona=${persona.key}` : renderPersonaRef(persona.name, persona.key)
  const label = refusalCause(cause)
  const reason = label === 'pause_uncertain' || label === 'exit_uncertain'
    ? `agent-director hasn't confirmed its previous agent exited (cause=${label}), and retrying can't clear that; restart it.`
    : label === 'not_waiting' || label === 'turn_pending'
      ? `agent-director reported it busy or a turn pending (cause=${label}); if this persists, restart it.`
      : label === 'pause_in_progress'
        ? `agent-director reported its previous pause still in progress (cause=${label}); if this persists, restart it.`
        : `agent-director refused its conditional pause (cause=${label}); check server.log and, if this persists, restart it.`
  return `:warning: Persona ${ref} can't reconnect: ${reason} CSCB keeps retrying every 60 seconds and keeps queued messages.`
}

export interface CoveredReconnectRefusals {
  /** Returns the next delay; never grants permission to resume, kill or resend. */
  noteRefused(key: string, run: CoveredReconnectRun, cause: string): number
  /** A stale run cannot clear its replacement's count or notice. */
  clear(key: string, run: CoveredReconnectRun, reason: string): void
}

export function createCoveredReconnectRefusals(deps: {
  episodes: PersonaEpisodes
  log(line: string): void
  persona(key: string): { key: string; name?: string } | undefined
}): CoveredReconnectRefusals {
  const { episodes } = deps, kind = PERSONA_EPISODE_KIND_COVERED_RECONNECT_REFUSED
  const runs = new Map<string, { run: CoveredReconnectRun; detach(): void }>()
  const log = (line: string): void => { try { deps.log(line) } catch { /* reporting never stops recovery */ } }
  const api: CoveredReconnectRefusals = {
    noteRefused(key, run, cause) {
      if (episodes.isClosed()) return NOT_NOW_RETRY_MS[0]
      const prior = runs.get(key)
      if (prior?.run !== run) {
        if (prior) api.clear(key, prior.run, 'new covered reconnect run')
        const entry = { run, detach: () => {} }
        runs.set(key, entry)
        entry.detach = episodes.whenForgotten(key, () => {
          if (runs.get(key) !== entry) return
          runs.delete(key)
          delete run.retryDelayMs
          delete run.onRetired
        })
        run.onRetired = () => api.clear(key, run, 'covered reconnect run retired')
      }
      const count = episodes.addCount(key, kind)
      const delayMs = NOT_NOW_RETRY_MS[Math.min(count - 1, NOT_NOW_RETRY_MS.length - 1)]!
      run.retryDelayMs = delayMs
      if (count === 1 || count % COVERED_RECONNECT_REFUSAL_LOG_EVERY === 0) log(buildCoveredReconnectRefusalLog(key, cause, count, delayMs))
      if (count >= COVERED_RECONNECT_REFUSAL_NOTICE_AFTER && episodes.begin(key, kind) !== 'closed' && !episodes.hasPosted(key, kind)) {
        let persona: { key: string; name?: string } = { key }
        try { persona = deps.persona(key) ?? persona } catch { /* retain the key-only reference */ }
        if (episodes.post(key, kind, buildCoveredReconnectRefusedNotice(persona, cause))) {
          const muted = episodes.teardownWindowState(key) === 'submitted'
          log(buildCoveredReconnectRefusalNoticeRoutingLog(key, count, muted))
        }
      }
      return delayMs
    },
    clear(key, run, reason) {
      const entry = runs.get(key)
      if (entry?.run !== run) return
      runs.delete(key)
      entry.detach()
      delete run.retryDelayMs
      delete run.onRetired
      const count = episodes.resetCount(key, kind)
      episodes.end(key, kind)
      if (count > 0) log(buildCoveredReconnectRefusalClearedLog(key, count, reason))
    },
  }
  return api
}
