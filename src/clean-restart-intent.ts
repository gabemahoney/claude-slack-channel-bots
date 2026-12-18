/**
 * Operator-only notification before a named restart stops any row. Handoff
 * admission reads only injected server-held facts, then saves the request tuple
 * before marking the intentional stop. No AD calls or retained outcomes.
 */
import type { Persona, ServerSettings } from './config.ts'
import { meetsAdFeatureVersion } from './ad-version-gate.ts'
import { dialPersonaOperator, type ClearLatchDialAnswer, type ClearLatchRequest } from './clear-latch.ts'
import { cleanRestartRelaunchWaitMs, teardownBoundMs } from './cli-teardown.ts'
import { RESUME_FROM_MIN_VERSION } from './covered-delivery.ts'
import type { HandoffBinding } from './handoff-binding.ts'
import { handoffNotAppliedLine, type HandoffOutcomeSink } from './handoff-outcome.ts'
import { INTERJECT_BODY_CAP_BYTES, isLocalAddress } from './interject.ts'
import { describeThrownValue } from './persona-connection-errors.ts'
import { renderPersonaRef } from './persona-identity.ts'
import type { RetiredKeyStore } from './retired-keys.ts'

export const NAMED_RESTART_ROUTE = '/named-restart'
export const NAMED_RESTART_WAIT_MS = 30_000

export const HANDOFF_RESTART_INVALID_SOURCE_REASON = 'Invalid from_agent: expected a nonempty string'
export const HANDOFF_RESTART_VERSION_REASON = `Handoff Restart requires agent-director ${RESUME_FROM_MIN_VERSION} or later`
export const HANDOFF_RESTART_RESUME_DISABLED_REASON = 'Handoff Restart is unavailable because resume_enabled is false in the running server'
export const HANDOFF_RESTART_RETIRED_KEY_REASON = 'Handoff Restart is unavailable because the persona key is recorded as retired'
export const HANDOFF_RESTART_UNREPORTED_REASON = 'Handoff Restart is unavailable because silent unreported resumes select a fresh fallback'
export const HANDOFF_RESTART_WRITE_FAILED_REASON = 'Could not save the Handoff Binding; acknowledgement refused'

export function dialNamedRestart(port: number, key: string, request?: ClearLatchRequest): Promise<ClearLatchDialAnswer> {
  return dialPersonaOperator(port, NAMED_RESTART_ROUTE, key, request)
}

/** Only an exact applied key in a successful acknowledgment authorizes the CLI's stop. Pure. */
export function namedRestartAcknowledged(answer: ClearLatchDialAnswer, key: string): boolean {
  if (answer.status !== 200) return false
  try {
    const body = JSON.parse(answer.body)
    return body !== null && body.ok === true && body.persona === key
  } catch { return false }
}

/** Never repeats a request argument or a server response. Pure. */
export function namedRestartNotAcknowledgedLine(): string {
  return '[slack] clean_restart: the running server did not acknowledge the named restart; no bots were stopped'
}

/** `failure` is described through describeThrownValue before rendering. Pure. */
export function namedRestartIntentFailedLine(persona: Pick<Persona, 'name' | 'key'>, failure: string): string {
  return `[slack] named restart notification for persona ${renderPersonaRef(persona.name, persona.key)} failed: ${failure}`
}

export interface NamedRestartDeps {
  getPersonaConfig: () => { personas: readonly Pick<Persona, 'name' | 'key'>[] } | null
  isShuttingDown: () => boolean
  /** Synchronous marking of the exact current unsettled object. Repeated marks are harmless. */
  markIntentionallyStopped: (key: string) => void
  /** Cached facts only: no version probe, row read or server-module import here. */
  getBinaryVersion: () => unknown
  getHandoffSettings: () => Pick<ServerSettings, 'resume_enabled' | 'exit_timeout' | 'agent_director_call_timeout_ms' | 'session_restart_delay'>
  isRetiredKey: (key: string) => boolean
  unreportedResumeFallbackFor: (key: string) => boolean
  /** The installed store and its one outcome sink, shared with lifecycle cleanup. */
  handoffStore: Pick<RetiredKeyStore, 'handoffBinding' | 'putHandoffBinding' | 'removeHandoffBinding'>
  handoffOutcomeSink: HandoffOutcomeSink
  now: () => number
  log?: (line: string) => void
}

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status })
}

/** A logger failure never changes the acknowledgement or the stop mark. */
function logNamedRestartFailure(deps: NamedRestartDeps, line: string): void {
  try { (deps.log ?? console.error)(line) } catch { /* best effort */ }
}

/** Save before the mark; a refusal leaves the earlier live binding untouched. */
function saveNamedRestartHandoff(key: string, fromAgent: string, deps: NamedRestartDeps):
  { binding: HandoffBinding } | { refused: Response } {
  const refuse = (reason: string, status = 409) => ({ refused: json(status, { error: reason }) })
  if (!meetsAdFeatureVersion(deps.getBinaryVersion(), RESUME_FROM_MIN_VERSION)) return refuse(HANDOFF_RESTART_VERSION_REASON)
  const settings = deps.getHandoffSettings()
  if (settings.resume_enabled === false) return refuse(HANDOFF_RESTART_RESUME_DISABLED_REASON)
  if (deps.isRetiredKey(key)) return refuse(HANDOFF_RESTART_RETIRED_KEY_REASON)
  if (deps.unreportedResumeFallbackFor(key)) return refuse(HANDOFF_RESTART_UNREPORTED_REASON)

  const binding: HandoffBinding = {
    fromAgent,
    requestId: crypto.randomUUID(),
    acknowledgedAt: new Date(deps.now()).toISOString(),
    windowMs: teardownBoundMs(settings.exit_timeout, settings.agent_director_call_timeout_ms)
      + cleanRestartRelaunchWaitMs(settings.session_restart_delay),
  }
  const saved = deps.handoffStore.putHandoffBinding(key, binding)
  if (saved.outcome === 'failed') {
    logNamedRestartFailure(deps, saved.failureLine)
    return refuse(HANDOFF_RESTART_WRITE_FAILED_REASON, 500)
  }
  if (saved.previous) {
    try { deps.handoffOutcomeSink(handoffNotAppliedLine(key, saved.previous, 'replaced', deps.now())) } catch { /* best effort */ }
  }
  return { binding }
}

/** A failed clear is held absent by the store and does not refuse an ordinary restart. */
function clearNamedRestartHandoff(key: string, deps: NamedRestartDeps): void {
  const old = deps.handoffStore.handoffBinding(key)
  if (!old) return
  const cleared = deps.handoffStore.removeHandoffBinding(key, old.requestId)
  if (cleared.outcome === 'unchanged') return
  if (cleared.outcome === 'failed') logNamedRestartFailure(deps, cleared.failureLine)
  try { deps.handoffOutcomeSink(handoffNotAppliedLine(key, cleared.removed, 'cleared', deps.now())) } catch { /* best effort */ }
}

/**
 * Preserve the operator checks before handoff validation. After reading the
 * body, decision, binding write, mark and answer are one synchronous stretch.
 */
export async function handleNamedRestart(req: Request, remoteAddress: string | null | undefined, deps: NamedRestartDeps): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'Method Not Allowed' })
  if (!isLocalAddress(remoteAddress ?? '')) return json(403, { error: 'Forbidden' })
  let text: string
  try { text = await req.text() } catch { return json(400, { error: 'Unreadable request body' }) }
  if (Buffer.byteLength(text, 'utf8') > INTERJECT_BODY_CAP_BYTES) return json(400, { error: 'Request body too large' })
  let body: { persona?: unknown; from_agent?: unknown } | null
  try { body = JSON.parse(text) } catch { return json(400, { error: 'Invalid JSON' }) }
  const key = body?.persona
  if (typeof key !== 'string' || key === '') return json(400, { error: 'Missing or invalid persona key' })
  const persona = deps.getPersonaConfig()?.personas.find(p => p.key === key)
  if (!persona) return json(404, { error: 'Persona not found in the applied config' })
  if (deps.isShuttingDown()) return json(503, { error: 'Server is shutting down' })
  const hasFromAgent = body !== null && Object.hasOwn(body, 'from_agent')
  const fromAgent = body?.from_agent
  if (hasFromAgent && (typeof fromAgent !== 'string' || fromAgent === '')) return json(400, { error: HANDOFF_RESTART_INVALID_SOURCE_REASON })
  try {
    let binding: HandoffBinding | undefined
    if (hasFromAgent) {
      const saved = saveNamedRestartHandoff(persona.key, fromAgent as string, deps)
      if ('refused' in saved) return saved.refused
      binding = saved.binding
    } else {
      clearNamedRestartHandoff(persona.key, deps)
    }
    // A committed binding survives a mark failure, as does any old binding's
    // replacement line. Later use/discard owns it; there is no rollback here.
    deps.markIntentionallyStopped(persona.key)
    return json(200, binding
      ? { ok: true, persona: persona.key, from_agent: binding.fromAgent, request_id: binding.requestId }
      : { ok: true, persona: persona.key })
  } catch (err) {
    logNamedRestartFailure(deps, namedRestartIntentFailedLine(persona, describeThrownValue(err)))
    return json(500, { error: 'Internal Server Error' })
  }
}
