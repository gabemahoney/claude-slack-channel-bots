/** The only native failure/state fields allowed across the container boundary.
 * Both sides validate this vocabulary; no error, pane or transcript is input. */
import { GUIDED_TURN_LIMIT, validGuidedAuth, validGuidedCodex, type GuidedSpec, type GuidedProjection } from './guided-setup.ts'
import { rawViolations } from './guided-files.ts'
import { Redactor } from './redact.ts'

export const GUIDED_STEPS = [
  'prepare', 'prepare-install', 'prepare-trust', 'skill', 'wizard-spawn',
  'wizard-turn', 'wizard-deadline', 'turn-limit', 'not-ready', 'token-boundary',
  'credentials-terminal', 'credentials-file', 'wizard-summary', 'server-start',
  'bot-waiting', 'bot-agent', 'finish', 'cleanup',
] as const
export type GuidedStep = typeof GUIDED_STEPS[number]
export const GUIDED_PHASES = ['prepare', 'wizard', 'finish', 'cleanup'] as const
export type GuidedPhase = typeof GUIDED_PHASES[number]
export const GUIDED_AD_STATES = ['pending', 'waiting', 'working', 'ask_user', 'check_permission', 'ended', 'missing'] as const
export const GUIDED_READINESS = ['skillUsed', 'credentialHandoff', 'loginHandoff', 'recommendedPolicy', 'generatedSetupReady'] as const
export const GUIDED_STATE_MAX_BYTES = 8 * 1024
type Unknown = 'unknown'
type Readiness = Record<typeof GUIDED_READINESS[number], boolean | Unknown>
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const member = <T extends string>(value: unknown, values: readonly T[]): T | Unknown =>
  typeof value === 'string' && values.includes(value as T) ? value as T : 'unknown'
const number = (value: unknown): number | Unknown =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= GUIDED_TURN_LIMIT ? value : 'unknown'
const identifier = (value: unknown): string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : 'unknown'
const timestamp = (value: unknown): string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19) ? value : 'unknown'

export function guidedFailureMetadata(value: unknown, secrets: readonly string[] = []) {
  const v = object(value), ready = object(v.readiness)
  // Even an otherwise valid enum/numeric value cannot echo a known secret.
  const clean = <T extends string | number | boolean>(v: T): T | Unknown => rawViolations(String(v), secrets) ? 'unknown' : v
  const readiness = Object.fromEntries(GUIDED_READINESS.map(key =>
    [key, clean(typeof ready[key] === 'boolean' ? ready[key] as boolean : 'unknown')])) as Readiness
  return {
    phase: clean(member(v.phase, GUIDED_PHASES)), step: clean(member(v.step, GUIDED_STEPS)),
    turn: clean(number(v.turn)), turnLimit: clean(v.turnLimit === GUIDED_TURN_LIMIT ? GUIDED_TURN_LIMIT : 'unknown'),
    wizardState: clean(member(v.wizardState, GUIDED_AD_STATES)), readiness,
  }
}

export function guidedFailureReason(phase: GuidedPhase, value: unknown, secrets: readonly string[]) {
  const d = guidedFailureMetadata(value, secrets)
  return `Guided Setup ${phase} failed at ${d.step} (turn ${d.turn}/${d.turnLimit}; wizard AD state ${d.wizardState}; `
    + GUIDED_READINESS.map(key => `${key}=${d.readiness[key]}`).join('; ') + '); raw output withheld'
}

/** Whitelist first, then scan before AND after redaction. A finding withholds
 * the artifact, even when redaction could hide it. No raw state file is copied. */
export function safeGuidedState(value: unknown, secrets: readonly string[], spec?: GuidedSpec): string | undefined {
  const v = object(value)
  if (v.codex !== undefined && (!spec || !validGuidedCodex(spec, v.codex))) return undefined
  if (v.auth !== undefined && (!spec || !validGuidedAuth(spec, v.auth, 'partial'))) return undefined
  const row = (value: unknown) => {
    const r = object(value)
    return { instance_id: identifier(r.instance_id), session_id: identifier(r.session_id),
      state: member(r.state, GUIDED_AD_STATES), launch_started_at: timestamp(r.launch_started_at), state_changed_at: timestamp(r.state_changed_at) }
  }
  const projected = { ...guidedFailureMetadata(v), wizard: row(v.wizard), bot: row(v.bot),
    codex: v.codex, auth: v.auth,
    startedAt: timestamp(v.startedAt), updatedAt: timestamp(v.updatedAt) }
  const text = JSON.stringify(projected, null, 2) + '\n'
  if (Buffer.byteLength(text) > GUIDED_STATE_MAX_BYTES || rawViolations(text, secrets)) return undefined
  const redactor = new Redactor()
  for (const secret of secrets) redactor.addSecret(secret)
  const redacted = redactor.redact(text)
  if (rawViolations(redacted, secrets)) return undefined
  return redacted
}

/** The host accepts only the bounded JSON text exported by the driver. */
export function readGuidedState(value: unknown, secrets: readonly string[], spec?: GuidedSpec, finish?: GuidedProjection): string | undefined {
  if (typeof value !== 'string' || Buffer.byteLength(value) > GUIDED_STATE_MAX_BYTES || rawViolations(value, secrets)) return undefined
  try {
    const parsed = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const text = safeGuidedState(parsed, secrets, spec)
    if (finish && (!spec || !validGuidedCodex(spec, finish.codex) || !validGuidedCodex(spec, parsed.codex) || text !== value
      || !validGuidedAuth(spec, finish.auth) || !validGuidedAuth(spec, parsed.auth)
      || JSON.stringify(parsed.auth) !== JSON.stringify(finish.auth)
      || parsed.phase !== 'finish' || parsed.wizard?.instance_id !== finish.wizard.instance
      || parsed.wizard?.session_id !== finish.wizard.session || parsed.bot?.instance_id !== finish.bot.instance
      || parsed.bot?.session_id !== finish.bot.session)) return undefined
    return text
  } catch { return undefined }
}

export function guidedDiagnosticExport(state: unknown, secrets: readonly string[]) {
  const s = object(state), value = { ...s, wizardState: object(s.wizard).state }
  return { diagnostics: guidedFailureMetadata(value, secrets), stateProjection: safeGuidedState(value, secrets, s.spec as GuidedSpec | undefined) }
}
