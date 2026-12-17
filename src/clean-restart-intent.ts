/** Operator-only named-restart notifications. No AD state reads or calls. */
import type { Persona } from './config.ts'
import { dialPersonaOperator, type ClearLatchDialAnswer, type ClearLatchRequest } from './clear-latch.ts'
import { INTERJECT_BODY_CAP_BYTES, isLocalAddress } from './interject.ts'
import { describeThrownValue } from './persona-connection-errors.ts'
import { renderPersonaRef } from './persona-identity.ts'

export const NAMED_RESTART_ROUTE = '/named-restart'
export const NAMED_RELAUNCH_ROUTE = '/named-restart/relaunch'
export const NAMED_RESTART_WAIT_MS = 30_000

export function dialNamedRestart(port: number, key: string, request?: ClearLatchRequest): Promise<ClearLatchDialAnswer> {
  return dialPersonaOperator(port, NAMED_RESTART_ROUTE, key, request)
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
  getPersonaConfig: () => { personas: readonly Pick<Persona, 'name' | 'key'>[] } | null
  isShuttingDown: () => boolean
  /** Synchronous marking of the exact current unsettled object. Repeated marks are harmless. */
  markIntentionallyStopped: (key: string) => void
  log?: (line: string) => void
}

export interface NamedRelaunchDeps extends Omit<NamedRestartDeps, 'markIntentionallyStopped'> {
  /** Schedule existing restart work without waiting for a launch. */
  scheduleRestart: (key: string) => void
}

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status })
}

/** Shares the operator listener's method, loopback, body cap and redaction boundaries. */
export async function handleNamedRestart(req: Request, remoteAddress: string | null | undefined, deps: NamedRestartDeps): Promise<Response> {
  return handleNamedRestartRequest(req, remoteAddress, deps, deps.markIntentionallyStopped)
}

/** The post-teardown primitive uses the same validation as the pre-stop notification. */
export async function handleNamedRelaunch(req: Request, remoteAddress: string | null | undefined, deps: NamedRelaunchDeps): Promise<Response> {
  return handleNamedRestartRequest(req, remoteAddress, deps, deps.scheduleRestart)
}

async function handleNamedRestartRequest(
  req: Request,
  remoteAddress: string | null | undefined,
  deps: Omit<NamedRestartDeps, 'markIntentionallyStopped'>,
  notify: (key: string) => void,
): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'Method Not Allowed' })
  if (!isLocalAddress(remoteAddress ?? '')) return json(403, { error: 'Forbidden' })
  let text: string
  try { text = await req.text() } catch { return json(400, { error: 'Unreadable request body' }) }
  if (Buffer.byteLength(text, 'utf8') > INTERJECT_BODY_CAP_BYTES) return json(400, { error: 'Request body too large' })
  let key: unknown
  try { key = JSON.parse(text)?.persona } catch { return json(400, { error: 'Invalid JSON' }) }
  if (typeof key !== 'string' || key === '') return json(400, { error: 'Missing or invalid persona key' })
  const persona = deps.getPersonaConfig()?.personas.find(p => p.key === key)
  if (!persona) return json(404, { error: 'Persona not found in the applied config' })
  if (deps.isShuttingDown()) return json(503, { error: 'Server is shutting down' })
  try {
    notify(persona.key)
  } catch (err) {
    try { (deps.log ?? console.error)(namedRestartIntentFailedLine(persona, describeThrownValue(err))) } catch { /* preserve refusal */ }
    return json(500, { error: 'Internal Server Error' })
  }
  return json(200, { ok: true, persona: persona.key })
}
