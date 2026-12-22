/** The only native failure/state fields allowed across the container boundary.
 * Both sides validate this vocabulary; no error, pane or transcript is input. */
import { GUIDED_TURN_LIMIT, validGuidedAuth, validGuidedCodex, type GuidedSpec, type GuidedProjection } from './guided-setup.ts'
import { rawViolations } from './guided-files.ts'
import { Redactor } from './redact.ts'
import { CODEX_LOGIN_FAILURE_SITES } from './codex-auth.ts'
import { CODEX_BRIDGE_FAILURE_SITES } from './codex-login-bridge.ts'

// These are also the contained client's failure exit codes. A withheld
// response carries only the code, never an evidence or error payload.
const NATIVE_STATUS = {
  50: 'conversation-policy:transcript-scan-raw-known',
  51: 'conversation-policy:transcript-scan-raw-field',
  52: 'conversation-policy:transcript-scan-raw-slack',
  53: 'conversation-policy:transcript-scan-raw-key',
  54: 'conversation-policy:transcript-scan-raw-jwt',
  55: 'conversation-policy:transcript-scan-raw-mixed',
  60: 'conversation-policy:transcript-scan-decoded-known',
  61: 'conversation-policy:transcript-scan-decoded-field',
  62: 'conversation-policy:transcript-scan-decoded-slack',
  63: 'conversation-policy:transcript-scan-decoded-key',
  64: 'conversation-policy:transcript-scan-decoded-jwt',
  65: 'conversation-policy:transcript-scan-decoded-mixed',
  80: 'conversation-policy', 81: 'scan-finding', 82: 'writer-retirement',
  83: 'scratch-guard', 84: 'raw-scan', 85: 'export', 86: 'prepare',
  87: 'wizard', 88: 'finish', 89: 'seal', 90: 'login-bridge',
  91: 'conversation-policy:transcript-scan',
  92: 'conversation-policy:assistant-request',
  93: 'conversation-policy:assistant-acceptance',
  94: 'conversation-policy:command-bash',
  95: 'conversation-policy:command-other',
  96: 'conversation-policy:path-bash',
  97: 'conversation-policy:path-read',
  98: 'conversation-policy:path-skill',
  99: 'conversation-policy:path-other',
} as const
export type GuidedNativeSite = typeof NATIVE_STATUS[keyof typeof NATIVE_STATUS]

export function nativeFailureSite(code: unknown): GuidedNativeSite | undefined {
  if (typeof code === 'number' && Number.isInteger(code) && Object.hasOwn(NATIVE_STATUS, code)) {
    return NATIVE_STATUS[code as keyof typeof NATIVE_STATUS]
  }
}

export function nativeFailureStatus(site: GuidedNativeSite, secrets: readonly string[]): string | undefined {
  const code = Object.keys(NATIVE_STATUS).find(code => nativeFailureSite(Number(code)) === site)
  return code && !rawViolations(site, secrets) ? code : undefined
}

export const GUIDED_FAILURE_SITES = {
  login: CODEX_LOGIN_FAILURE_SITES,
  bridge: CODEX_BRIDGE_FAILURE_SITES,
  native: Object.values(NATIVE_STATUS),
  phase: [
    'login-missing', 'refresh', 'input-scan', 'output-scan', 'handoff', 'bootstrap', 'install',
    'prepare', 'wizard', 'finish', 'prepare-auth', 'wizard-auth', 'finish-auth', 'reply-scan',
    'finish-scan', 'state-name', 'instructions-name', 'host-operation', 'evidence', 'restore',
  ],
  cleanup: ['cleanup-transport', 'cleanup-output', 'cleanup-timeout', 'cleanup-exit', 'cleanup-incomplete', 'cleanup-sources', 'cleanup-findings'],
  seal: ['seal', 'seal-driver', 'seal-bridge', 'seal-cancelled'],
} as const
type Layer = keyof typeof GUIDED_FAILURE_SITES
type Site<L extends Layer> = typeof GUIDED_FAILURE_SITES[L][number]
export type GuidedHostSite = Site<'phase'>

/** These are secondary details on an already failed check. A broken log
 * sink must not replace that refusal or interrupt retirement. */
export function appendGuidedDetails(lines: readonly string[], log?: { detail(line: string): void }, row?: { notes?: string[] }) {
  for (const line of lines) {
    if (row) (row.notes ??= []).push(line)
    try { log?.detail(line) } catch { /* keep the original failure */ }
  }
}

/** One record per run, shared from admission through retirement. Drain the
 * new facts on the failed row that owns them. A later unsealed close is a
 * consequence, and must not be presented as the cause of a failed phase. */
export class GuidedFailures {
  private readonly first = new Map<Layer, string>()
  private readonly reported = new Set<Layer>()

  private record<L extends Layer>(layer: L, site: Site<L>) {
    const allowed: readonly string[] = GUIDED_FAILURE_SITES[layer]
    if (!this.first.has(layer) && allowed.includes(site)) this.first.set(layer, site)
  }
  login = (site: Site<'login'>) => this.record('login', site)
  bridge = (site: Site<'bridge'>) => this.record('bridge', site)
  phase = (site: GuidedHostSite) => this.record('phase', site)
  cleanup = (site: Site<'cleanup'>) => this.record('cleanup', site)
  seal = (site: Site<'seal'>) => this.record('seal', site)
  native = (result: { code: number; timedOut?: boolean }) => {
    const site = !result.timedOut && nativeFailureSite(result.code)
    if (site) this.record('native', site)
  }

  takeDetails(secrets: readonly string[]): string[] {
    const fields: string[] = [], details: string[] = []
    for (const [layer, site] of this.first) {
      if (this.reported.has(layer)) continue
      this.reported.add(layer)
      if (site === 'bridge-close-unsealed') details.push('bridge-close: bridge-close-unsealed')
      else if (layer === 'cleanup' || (layer === 'seal' && this.first.has('phase'))) details.push(`${layer}: ${site}`)
      else fields.push(`${layer === 'seal' ? 'phase' : layer}=${rawViolations(site, secrets) ? 'unknown' : site}`)
    }
    if (fields.length) details.unshift('first-failure: ' + fields.join(', '))
    return details.filter(line => !rawViolations(line, secrets))
  }
}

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
