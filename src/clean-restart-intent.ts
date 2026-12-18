/** Operator-only notification before a named restart stops any row. No AD state or calls. */
import type { Persona } from './config.ts'
import { dialPersonaOperator, type ClearLatchDialAnswer, type ClearLatchRequest } from './clear-latch.ts'
import { INTERJECT_BODY_CAP_BYTES, isLocalAddress } from './interject.ts'
import { describeThrownValue } from './persona-connection-errors.ts'
import { renderPersonaRef } from './persona-identity.ts'

export const NAMED_RESTART_ROUTE = '/named-restart'
export const NAMED_RESTART_WAIT_MS = 30_000

/** One POST. An ordinary restart sends only the key, including for the persona's own ID. */
export function dialNamedRestart(
  port: number,
  key: string,
  request?: ClearLatchRequest,
  fromAgent?: string,
): Promise<ClearLatchDialAnswer> {
  return dialPersonaOperator(port, NAMED_RESTART_ROUTE, key, request, fromAgent)
}

/** An ordinary restart needs only success and the exact applied key. Pure. */
export function namedRestartAcknowledged(answer: ClearLatchDialAnswer, key: string): boolean {
  if (answer.status !== 200) return false
  try {
    const body = JSON.parse(answer.body)
    return body !== null && body.ok === true && body.persona === key
  } catch { return false }
}

/** The server mints a lowercase UUIDv4 with crypto.randomUUID() for each handoff. */
const HANDOFF_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export type HandoffAnswer =
  | { kind: 'accepted'; requestId: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'unsupported' }

/**
 * Only a complete echo authorizes a handoff stop. A key-only 200 may be
 * from an older server. Return only the correlation ID or the refusal
 * reason for the CLI's safe renderer, never the response body.
 */
export function parseHandoffAnswer(answer: ClearLatchDialAnswer, key: string, fromAgent: string): HandoffAnswer {
  if (typeof answer?.body !== 'string' || typeof answer.status !== 'number') return { kind: 'unsupported' }
  let body: unknown
  try { body = JSON.parse(answer.body) } catch { return { kind: 'unsupported' } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { kind: 'unsupported' }
  const { ok, persona, from_agent, request_id, error } = body as Record<string, unknown>
  if (answer.status !== 200) {
    return typeof error === 'string' && error.trim() !== ''
      ? { kind: 'refused', reason: error }
      : { kind: 'unsupported' }
  }
  if (ok !== true || persona !== key || from_agent !== fromAgent ||
      typeof request_id !== 'string' || !HANDOFF_REQUEST_ID.test(request_id)) return { kind: 'unsupported' }
  return { kind: 'accepted', requestId: request_id }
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
  log?: (line: string) => void
}

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status })
}

/** Shares the operator listener's method, loopback, body cap and redaction boundaries. */
export async function handleNamedRestart(req: Request, remoteAddress: string | null | undefined, deps: NamedRestartDeps): Promise<Response> {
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
    deps.markIntentionallyStopped(persona.key)
  } catch (err) {
    try { (deps.log ?? console.error)(namedRestartIntentFailedLine(persona, describeThrownValue(err))) } catch { /* preserve refusal */ }
    return json(500, { error: 'Internal Server Error' })
  }
  return json(200, { ok: true, persona: persona.key })
}
