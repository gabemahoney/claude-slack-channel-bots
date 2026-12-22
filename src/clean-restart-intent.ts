/**
 * Operator-only notification before a named restart stops any row. Handoff
 * admission reads only injected server-held facts, then saves the request tuple
 * before marking the intentional stop. No AD calls or retained outcomes.
 */
import type { ConfiguredPersona, Persona, ServerSettings } from './config.ts'
import { agentProfileFor, isSupportedAgent } from './agent-profiles.ts'
import { meetsAdFeatureVersion } from './ad-version-gate.ts'
import { dialPersonaOperator, type ClearLatchDialAnswer, type ClearLatchRequest } from './clear-latch.ts'
import { handoffBindingWindowMs } from './cli-teardown.ts'
import { RESUME_FROM_MIN_VERSION } from './covered-delivery.ts'
import { HANDOFF_RESTART_AGENT_REASON, type HandoffBinding } from './handoff-binding.ts'
import { handoffNotAppliedLine, type HandoffOutcomeSink } from './handoff-outcome.ts'
import { INTERJECT_BODY_CAP_BYTES, isLocalAddress } from './interject.ts'
import { describeThrownValue } from './persona-connection-errors.ts'
import { personaInstanceId, renderPersonaRef } from './persona-identity.ts'
import type { RetiredKeyStore } from './retired-keys.ts'

export const NAMED_RESTART_ROUTE = '/named-restart'
export const NAMED_RELAUNCH_ROUTE = '/named-restart/relaunch'
export const NAMED_RESTART_WAIT_MS = 30_000

export const HANDOFF_RESTART_INVALID_SOURCE_REASON = 'Invalid from_agent: expected a nonempty string'
export const HANDOFF_RESTART_VERSION_REASON = `Handoff Restart requires agent-director ${RESUME_FROM_MIN_VERSION} or later`
export const HANDOFF_RESTART_RESUME_DISABLED_REASON = 'Handoff Restart is unavailable because resume_enabled is false in the running server'
export const HANDOFF_RESTART_RETIRED_KEY_REASON = 'Handoff Restart is unavailable because the persona key is recorded as retired'
export const HANDOFF_RESTART_UNREPORTED_REASON = 'Handoff Restart is unavailable because silent unreported resumes select a fresh fallback'
export const HANDOFF_RESTART_WRITE_FAILED_REASON = 'Could not save the Handoff Binding; acknowledgement refused'

/** One POST. An ordinary restart sends only the key, including for the persona's own ID. */
export function dialNamedRestart(
  port: number,
  key: string,
  request?: ClearLatchRequest,
  fromAgent?: string,
): Promise<ClearLatchDialAnswer> {
  return dialPersonaOperator(port, NAMED_RESTART_ROUTE, key, request, fromAgent)
}

export function dialNamedRelaunch(port: number, key: string, request?: ClearLatchRequest): Promise<ClearLatchDialAnswer> {
  return dialPersonaOperator(port, NAMED_RELAUNCH_ROUTE, key, request)
}

/** Only an exact applied key in a successful acknowledgment confirms the notification. Pure. */
export function namedRestartAcknowledged(answer: ClearLatchDialAnswer, key: string): boolean {
  if (answer.status !== 200) return false
  try {
    const body = JSON.parse(answer.body)
    return body !== null && body.ok === true && body.persona === key
  } catch { return false }
}

/** The server mints a lowercase UUIDv4 with crypto.randomUUID() for each handoff. */
const HANDOFF_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The route's answer to an unexpected failure, which can follow a committed binding. */
const NAMED_RESTART_UNEXPECTED_FAILURE_STATUS = 500
const NAMED_RESTART_UNEXPECTED_FAILURE_REASON = 'Internal Server Error'

/**
 * What an answer shows about the server. `refused`: it saved nothing.
 * `legacy`: an older server, which saved nothing and marked an ordinary stop.
 * `uncertain`: it may have saved the binding.
 */
export type HandoffAnswer =
  | { kind: 'accepted'; requestId: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'legacy' }
  | { kind: 'uncertain' }

/**
 * Only a complete echo authorizes a handoff stop. Acceptance here proves
 * neither adoption nor report-in; the CLI uses the ID to find the server's
 * outcome after the relaunch wait. A non-200 with a reason is a refusal,
 * except a 500 other than the failed write's: the route answers an unexpected
 * failure with 500 after it may have saved. Only a key-only 200 shows an older
 * server. Only the ID or refusal reason leaves this parser.
 */
export function parseHandoffAnswer(answer: ClearLatchDialAnswer, key: string, fromAgent: string): HandoffAnswer {
  const uncertain = { kind: 'uncertain' } as const
  if (typeof answer?.body !== 'string' || typeof answer.status !== 'number') return uncertain
  let body: unknown
  try { body = JSON.parse(answer.body) } catch { return uncertain }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return uncertain
  const fields = body as Record<string, unknown>
  const { ok, persona, from_agent, request_id, error } = fields
  if (answer.status !== 200) {
    if (typeof error !== 'string' || error.trim() === '') return uncertain
    if (answer.status === NAMED_RESTART_UNEXPECTED_FAILURE_STATUS && error !== HANDOFF_RESTART_WRITE_FAILED_REASON) return uncertain
    return { kind: 'refused', reason: error }
  }
  if (ok !== true || persona !== key) return uncertain
  if (!Object.hasOwn(fields, 'from_agent') && !Object.hasOwn(fields, 'request_id')) return { kind: 'legacy' }
  if (from_agent !== fromAgent || typeof request_id !== 'string' || !HANDOFF_REQUEST_ID.test(request_id)) return uncertain
  return { kind: 'accepted', requestId: request_id }
}

/** Never repeats a request argument or a server response. Pure. */
export function namedRestartNotAcknowledgedLine(): string {
  return '[slack] clean_restart: the running server did not acknowledge the named restart; no bots were stopped'
}

/** Printed before stopping a selected Codex bot, while the calling CLI is still alive. */
export const NAMED_RESTART_CODEX_FALLBACK_LINE =
  "[slack] clean_restart: if this CLI exits during its own Codex bot's pause, recovery relies on the next health check (every 120 s by default), then the restart delay; disabled health checks provide no fallback"

/** No response body or failed request value is repeated. Pure. */
export function namedRelaunchNotAcknowledgedLine(persona: Pick<Persona, 'name' | 'key'>): string {
  return `[slack] clean_restart: the running server did not acknowledge the relaunch request for persona ${renderPersonaRef(persona.name, persona.key)}; without a relaunch request, a Codex bot relies on health checks and the restart delay`
}

/** `failure` is described through describeThrownValue before rendering. Pure. */
export function namedRestartIntentFailedLine(persona: Pick<Persona, 'name' | 'key'>, failure: string): string {
  return `[slack] named restart notification for persona ${renderPersonaRef(persona.name, persona.key)} failed: ${failure}`
}

export interface NamedRestartDeps {
  getPersonaConfig: () => { personas: readonly Pick<ConfiguredPersona, 'name' | 'key' | 'agent'>[] } | null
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

export interface NamedRelaunchDeps extends Pick<NamedRestartDeps, 'getPersonaConfig' | 'isShuttingDown' | 'log'> {
  /** Schedule existing restart work without waiting for a launch. */
  scheduleRestart: (key: string) => void
}

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status })
}

/** A logger failure never changes the acknowledgement or the stop mark. */
function logNamedRestartFailure(deps: Pick<NamedRestartDeps, 'log'>, line: string): void {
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
    windowMs: handoffBindingWindowMs(settings.exit_timeout, settings.agent_director_call_timeout_ms, settings.session_restart_delay),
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
  return handleNamedRestartRequest(req, remoteAddress, { restart: deps })
}

/** The post-teardown primitive uses the same validation as the pre-stop notification. */
export async function handleNamedRelaunch(req: Request, remoteAddress: string | null | undefined, deps: NamedRelaunchDeps): Promise<Response> {
  return handleNamedRestartRequest(req, remoteAddress, { relaunch: deps })
}

async function handleNamedRestartRequest(
  req: Request,
  remoteAddress: string | null | undefined,
  phase: { restart: NamedRestartDeps } | { relaunch: NamedRelaunchDeps },
): Promise<Response> {
  const deps = 'restart' in phase ? phase.restart : phase.relaunch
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
    // Post-teardown scheduling never changes the pre-stop binding.
    if ('relaunch' in phase) {
      phase.relaunch.scheduleRestart(persona.key)
      return json(200, { ok: true, persona: persona.key })
    }
    let binding: HandoffBinding | undefined
    if (typeof fromAgent === 'string' && fromAgent !== personaInstanceId(persona.key)) {
      if (!isSupportedAgent(persona.agent) || !agentProfileFor(persona.agent).supportsHandoffRestart) {
        return json(409, { error: HANDOFF_RESTART_AGENT_REASON })
      }
      const saved = saveNamedRestartHandoff(persona.key, fromAgent, phase.restart)
      if ('refused' in saved) return saved.refused
      binding = saved.binding
    } else {
      clearNamedRestartHandoff(persona.key, phase.restart)
    }
    // A committed binding survives a mark failure, as does any old binding's
    // replacement line. Later use/discard owns it; there is no rollback here.
    phase.restart.markIntentionallyStopped(persona.key)
    return json(200, binding
      ? { ok: true, persona: persona.key, from_agent: binding.fromAgent, request_id: binding.requestId }
      : { ok: true, persona: persona.key })
  } catch (err) {
    logNamedRestartFailure(deps, namedRestartIntentFailedLine(persona, describeThrownValue(err)))
    return json(NAMED_RESTART_UNEXPECTED_FAILURE_STATUS, { error: NAMED_RESTART_UNEXPECTED_FAILURE_REASON })
  }
}
