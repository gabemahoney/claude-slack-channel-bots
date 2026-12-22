/** Private failure-only evidence. Reads a frozen summary, never a rollout. */
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { boundedInteger, fixedObject, IDENTITY_FIELDS, MAX_ROLLOUT_BYTES, projectCodexFailure, type CodexFailure } from './codex-failure.ts'
import { projectDeliveryContext, projectDeliveryObservation, type DeliveryContext, type DeliveryObservation } from './codex-delivery-diagnostics.ts'
import { BOT_LEGS, BOT_EVIDENCE_FAILURE_REASONS, BOT_UNKNOWN_REASON, BOT_OUTPUT_COUNT_MAX, BOT_OUTPUT_OVER_LIMIT, BOT_UNMATCHED_OUTPUT_MAX, BOT_OUTPUT_METHODS, BOT_OUTPUT_RESULTS,
  BOT_OUTPUT_POSTERS, BOT_OUTPUT_DESTINATIONS, BOT_RETENTION_FAILURE_CLASSES,
  BOT_SCAN_REFUSALS, BOT_SCAN_ARTIFACTS, BOT_SCAN_FIELDS, BOT_SCAN_LENGTHS, BOT_SCAN_LINE_MAX,
  BOT_HEADER_ACCOUNT, BOT_HEADER_USER, botHeaderFactRank, BOT_SCAN_MATCH_MAX, BOT_SCAN_MATCH_COUNT_MAX, type BotScanDiagnostics, type BotScanMatch,
  type BotScanFacts, type BotLeg, type BotOutputCount, type BotOutputPopulation, type BotUnmatchedOutput, type BotRetentionFailureClass } from './codex-bot-catalogue.ts'

export const CODEX_FAILURE_MODES = ['ai', 'gate', 'observe', 'crash-worker', 'start', 'deliver', 'recover', 'unknown'] as const
export type CodexFailureMode = typeof CODEX_FAILURE_MODES[number]
export const CODEX_FAILURE_STATES = ['pending', 'waiting', 'working', 'ask_user', 'check_permission', 'ended', 'missing', 'paused', 'unreadable'] as const
export const CODEX_RECORD_KINDS = ['session_meta', 'turn_context', 'message', 'task_started', 'task_complete', 'token_count',
  'item_completed', 'thread_settings_applied', 'world_state', 'error', 'turn_aborted', 'function_call', 'function_call_output',
  'custom_tool_call', 'custom_tool_call_output', 'user_shell_command', 'unknown'] as const
export interface CodexRolloutSummary {
  size: number; incomplete: boolean | null; recordCount: number
  lastRecordKind: typeof CODEX_RECORD_KINDS[number] | null; lastRecordOffset: number | null
}
export interface CodexRowSummary {
  state: typeof CODEX_FAILURE_STATES[number]; matched: Record<typeof IDENTITY_FIELDS[number], boolean>
  jsonlPathPresent: boolean; sessionIdPresent: boolean
}
interface LegacyCodexFailureSnapshot {
  version: 1; mode: CodexFailureMode; failure: CodexFailure
  rollout: CodexRolloutSummary | null; row: CodexRowSummary | null
}
const LEGACY_CODEX_FAILURE_ORIGINS = ['lifecycle-reject', 'observer', 'owner-handler-retention',
  'owner-handler-publication', 'owner-handler-other', 'finish-refused', 'publication-scan'] as const
export const CODEX_OWNER_HANDLER_ORIGINS = ['owner-handler-inactive', 'owner-handler-closed', 'owner-handler-authority',
  'owner-handler-stopped-selector', 'owner-handler-lifecycle'] as const
export const CODEX_FAILURE_ORIGINS = ['lifecycle-reject', 'observer', 'owner-handler-retention',
  'owner-handler-publication', 'owner-handler-other', 'finish-refused', 'publication-scan',
  'owner-handler-inactive', 'owner-handler-closed', 'owner-handler-authority', 'owner-handler-stopped-selector', 'owner-handler-lifecycle'] as const
// Fixed CLI/owner protocol operation names; never retain an unrecognized input.
export const CODEX_OWNER_OPERATIONS = [
  'abort', 'adopt-instructions', 'capture', 'check', 'continuation', 'delivery-mode',
  'download-unavailable', 'drain', 'edit-instructions', 'expect-input', 'failure-snapshot', 'files',
  'final', 'finish', 'fresh-row', 'guard', 'helper-check', 'helper-mark',
  'instruction', 'instruction-blocked', 'instruction-session', 'launched', 'leg', 'mcp-recovery',
  'no-permission', 'peer', 'permission-click', 'permission-done', 'permission-open', 'prepare',
  'reactions', 'ready', 'receipt', 'recovery-mark', 'recovery-restarted', 'recovery-stopped',
  'reminders', 'reply', 'retain', 'routing', 'row', 'same-row',
  'scan-probe', 'selector', 'selector-helper', 'serve-login', 'server-stopped', 'source-count',
  'source-order', 'startup-warnings', 'stopped', 'switch', 'switch-checkpoint', 'switch-pause-refused',
  'switch-queued', 'switch-stopped', 'terminal', 'tool-open', 'tools', 'transition',
  'transition-mark', 'upload', 'usage', 'watch-launch',
] as const
export type CodexOwnerOperation = typeof CODEX_OWNER_OPERATIONS[number] | 'unknown'
export function codexOwnerOperation(value: unknown): CodexOwnerOperation {
  return CODEX_OWNER_OPERATIONS.find(op => op === value) ?? 'unknown'
}
export type CodexFailureOrigin = typeof CODEX_FAILURE_ORIGINS[number]
interface BotFailureBoundary extends Omit<LegacyCodexFailureSnapshot, 'version'> {
  leg: BotLeg | null; botReason: string | null
  boundary: 'failure' | 'bridge-fail' | 'capture'; origin: CodexFailureOrigin | null; captureCount: number | null
}
interface PopulationBoundary extends BotFailureBoundary {
  outputCount: BotOutputCount | null; expectedOutputCount: BotOutputCount | null
  outputBreakdown: BotOutputPopulation['outputBreakdown'] | null; retentionFailureClass: BotRetentionFailureClass | null
}
export type CodexFailureSnapshot = (PopulationBoundary & { version: 7; ownerOp: CodexOwnerOperation | null; observation: DeliveryObservation | null; deliveryContext: DeliveryContext } & NullableScanFacts & NullableScanDiagnostics) | LegacyCodexFailureSnapshot | (BotFailureBoundary & { version: 2 }) |
  (PopulationBoundary & { version: 3 }) | (PopulationBoundary & { version: 4 } & NullableScanFacts) |
  (PopulationBoundary & { version: 5 } & NullableScanFacts & NullableScanDiagnostics) |
  (PopulationBoundary & { version: 6; ownerOp: CodexOwnerOperation | null } & NullableScanFacts & NullableScanDiagnostics)
export type NullableScanFacts = { [K in keyof BotScanFacts]: BotScanFacts[K] | null }
export function emptyBotScanFacts(): NullableScanFacts {
  return { scanRefusal: null, scanArtifact: null, scanField: null, scanLength: null, scanLine: null }
}
export const SCAN_FACT_FIELDS = ['scanRefusal', 'scanArtifact', 'scanField', 'scanLength', 'scanLine'] as const
export function projectBotScanFacts(value: unknown): NullableScanFacts {
  const v = fixedObject(value, SCAN_FACT_FIELDS)
  if (v.scanRefusal === null) {
    if (SCAN_FACT_FIELDS.some(key => v[key] !== null)) throw new Error('invalid absent scan facts')
    return { ...emptyBotScanFacts() }
  }
  const known = ['known-literal', 'known-json-escaped', 'known-uri-encoded'].includes(v.scanRefusal)
  if (!BOT_SCAN_REFUSALS.includes(v.scanRefusal) || !BOT_SCAN_ARTIFACTS.includes(v.scanArtifact) ||
      (known ? !BOT_SCAN_FIELDS.includes(v.scanField) || !BOT_SCAN_LENGTHS.includes(v.scanLength) ||
        v.scanLine !== null && (!boundedInteger(v.scanLine, BOT_SCAN_LINE_MAX) || v.scanLine === 0)
        : v.scanField !== null || v.scanLength !== null || v.scanLine !== null)) throw new Error('invalid scan facts')
  return { scanRefusal: v.scanRefusal, scanArtifact: v.scanArtifact, scanField: v.scanField, scanLength: v.scanLength, scanLine: v.scanLine }
}
export type NullableScanDiagnostics = { [K in keyof BotScanDiagnostics]: BotScanDiagnostics[K] | null }
export const SCAN_DIAGNOSTIC_FIELDS = ['headerAccount', 'headerUser', 'scanMatchCount', 'scanMatchSet'] as const
export function emptyBotScanDiagnostics(): NullableScanDiagnostics {
  return { headerAccount: null, headerUser: null, scanMatchCount: null, scanMatchSet: null }
}
export function projectBotScanDiagnostics(value: unknown): NullableScanDiagnostics {
  const v = fixedObject(value, SCAN_DIAGNOSTIC_FIELDS)
  if (SCAN_DIAGNOSTIC_FIELDS.every(key => v[key] === null)) return emptyBotScanDiagnostics()
  if (!BOT_HEADER_ACCOUNT.includes(v.headerAccount) || !BOT_HEADER_USER.includes(v.headerUser)
    || !boundedInteger(v.scanMatchCount, BOT_SCAN_MATCH_COUNT_MAX) || !Array.isArray(v.scanMatchSet)
    || v.scanMatchSet.length !== Math.min(v.scanMatchCount, BOT_SCAN_MATCH_MAX)) throw new Error('invalid scan diagnostics')
  const distinct = new Set<string>()
  for (const tuple of v.scanMatchSet) {
    if (!Array.isArray(tuple) || tuple.length !== 4 || !BOT_SCAN_ARTIFACTS.includes(tuple[0]) || !BOT_SCAN_FIELDS.includes(tuple[1])
      || !['known-literal', 'known-json-escaped', 'known-uri-encoded'].includes(tuple[2]) || !BOT_SCAN_LENGTHS.includes(tuple[3])
      || distinct.has(JSON.stringify(tuple))) throw new Error('invalid scan match tuple')
    distinct.add(JSON.stringify(tuple))
  }
  if (v.scanMatchCount <= BOT_SCAN_MATCH_MAX && v.headerUser.startsWith('known-') && v.headerUser !== 'known-account' && !v.scanMatchSet.some((tuple: BotScanMatch) =>
      tuple[0] === 'rollout' && tuple[1] === v.headerUser.slice(6))) throw new Error('missing header class refusal')
  return { headerAccount: v.headerAccount, headerUser: v.headerUser, scanMatchCount: v.scanMatchCount,
    scanMatchSet: v.scanMatchSet.map((tuple: BotScanMatch): BotScanMatch => [...tuple]) }
}
export function botScanDiagnosticsAdvance(previous: NullableScanDiagnostics, next: NullableScanDiagnostics) {
  if ((previous.scanMatchCount === null) !== (next.scanMatchCount === null)) return false
  if (previous.scanMatchCount === null) return true
  if (next.scanMatchCount! < previous.scanMatchCount || previous.scanMatchSet!.some((tuple, i) =>
      JSON.stringify(tuple) !== JSON.stringify(next.scanMatchSet![i]))) return false
  return (['headerAccount', 'headerUser'] as const).every(key => previous[key] === next[key] ||
    botHeaderFactRank(next[key]!) > botHeaderFactRank(previous[key]!))
}
export function projectCodexScanProbe(value: unknown) {
  const version = Object.getOwnPropertyDescriptor(value ?? {}, 'version')?.value
  const v = fixedObject(value, ['version', 'leg', 'scanProbe', ...(version >= 5 ? SCAN_DIAGNOSTIC_FIELDS : [])])
  if (![4, 5, 6].includes(v.version) || v.leg !== 'delivery-strict' || v.scanProbe !== 'clean') throw new Error('invalid scan probe')
  if (version === 4) return { version: 4 as const, leg: 'delivery-strict' as const, scanProbe: 'clean' as const }
  const diagnostics = projectBotScanDiagnostics(Object.fromEntries(SCAN_DIAGNOSTIC_FIELDS.map(key => [key, v[key]])))
  if (diagnostics.headerAccount === null || diagnostics.headerAccount === 'unmaskable' || diagnostics.headerUser === 'unmaskable' || diagnostics.scanMatchCount !== 0) throw new Error('invalid clean scan diagnostics')
  return { version: version as 5 | 6, leg: 'delivery-strict' as const, scanProbe: 'clean' as const, ...diagnostics }
}

const OUTPUT_BREAKDOWN_FIELDS = ['matched', 'unmatched', 'omitted'] as const
const UNMATCHED_FIELDS = ['method', 'result', 'poster', 'noticeKind', 'destination'] as const
function outputCount(value: unknown): value is BotOutputCount {
  return value === BOT_OUTPUT_OVER_LIMIT || boundedInteger(value, BOT_OUTPUT_COUNT_MAX)
}
function outputSum(a: BotOutputCount, b: BotOutputCount): BotOutputCount {
  return a === BOT_OUTPUT_OVER_LIMIT || b === BOT_OUTPUT_OVER_LIMIT || a + b > BOT_OUTPUT_COUNT_MAX ? BOT_OUTPUT_OVER_LIMIT : a + b
}
/** Reject instead of repairing private or host population observations. */
export function projectBotOutputPopulation(value: unknown, allowEqual = false): BotOutputPopulation {
  const p = fixedObject(value, ['outputCount', 'expectedOutputCount', 'outputBreakdown'])
  const b = fixedObject(p.outputBreakdown, OUTPUT_BREAKDOWN_FIELDS)
  if (!outputCount(p.outputCount) || !outputCount(p.expectedOutputCount) || !outputCount(b.matched) || !outputCount(b.omitted) ||
      !Array.isArray(b.unmatched) || b.unmatched.length > BOT_UNMATCHED_OUTPUT_MAX ||
      b.omitted !== 0 && b.unmatched.length !== BOT_UNMATCHED_OUTPUT_MAX ||
      outputSum(b.matched, outputSum(b.unmatched.length, b.omitted)) !== p.outputCount ||
      !allowEqual && p.outputCount !== BOT_OUTPUT_OVER_LIMIT && p.outputCount === p.expectedOutputCount) throw new Error('invalid output population')
  const unmatched: BotUnmatchedOutput[] = []
  for (const value of b.unmatched) {
    const row = fixedObject(value, UNMATCHED_FIELDS)
    if (!BOT_OUTPUT_METHODS.includes(row.method) || !BOT_OUTPUT_RESULTS.includes(row.result) ||
        !BOT_OUTPUT_POSTERS.includes(row.poster) || !BOT_OUTPUT_DESTINATIONS.includes(row.destination) ||
        (row.poster === 'server' ? row.noticeKind !== 'unrecorded' : row.noticeKind !== null)) throw new Error('invalid unmatched output')
    unmatched.push({ method: row.method, result: row.result, poster: row.poster, noticeKind: row.noticeKind, destination: row.destination })
  }
  return { outputCount: p.outputCount, expectedOutputCount: p.expectedOutputCount,
    outputBreakdown: { matched: b.matched, unmatched, omitted: b.omitted } }
}
const MAX_SNAPSHOT_BYTES = 4096, MAX_SIZE = 2147483647
export function codexFailureMode(value: unknown): CodexFailureMode {
  return CODEX_FAILURE_MODES.includes(value as any) ? value as CodexFailureMode : 'unknown'
}
export function codexRecordKind(value: unknown): typeof CODEX_RECORD_KINDS[number] {
  return CODEX_RECORD_KINDS.includes(value as any) ? value as typeof CODEX_RECORD_KINDS[number] : 'unknown'
}
export function emptyRolloutSummary(size: number): CodexRolloutSummary {
  return { size: Math.min(size, MAX_SIZE), incomplete: null, recordCount: 0, lastRecordKind: null, lastRecordOffset: null }
}
export function projectCodexRowSummary(row: any, instance: string, work: string): CodexRowSummary | null {
  if (!row || typeof row !== 'object') return null
  return { state: CODEX_FAILURE_STATES.includes(row.state) ? row.state : 'unreadable',
    matched: { instance_id: row.instance_id === instance, agent: row.agent === 'codex', 'labels.tag_prompt': row.labels?.tag_prompt === '1',
      relay_mode: row.relay_mode === 'on', cwd: row.cwd === work },
    jsonlPathPresent: !!row.jsonl_path, sessionIdPresent: !!row.session_id }
}
export function projectCodexFailureSnapshot(value: unknown): CodexFailureSnapshot {
  const version = Object.getOwnPropertyDescriptor(value ?? {}, 'version')?.value
  if (version === 7) {
    const v = fixedObject(value, ['version', 'mode', 'failure', 'rollout', 'row', 'observation', 'deliveryContext',
      'leg', 'botReason', 'boundary', 'origin', 'captureCount', 'outputCount', 'expectedOutputCount', 'outputBreakdown', 'retentionFailureClass', 'ownerOp',
      ...SCAN_FACT_FIELDS, ...SCAN_DIAGNOSTIC_FIELDS])
    if (v.mode !== 'gate') throw new Error('invalid delivery snapshot scope')
    const { observation: rawObservation, deliveryContext, ...common } = v
    const base = projectCodexFailureSnapshot({ ...common, version: 6 })
    if (base.version !== 6) throw new Error('invalid delivery snapshot version')
    checkCodexFailureSnapshotScope('test-41-fmk-real-codex', base)
    const observation = projectDeliveryObservation(rawObservation)
    if ((base.row === null) !== (observation === null)) throw new Error('invalid delivery snapshot observation')
    if (base.rollout === null ? observation?.rolloutSampledAt != null || observation?.rolloutSource != null
      : observation?.rolloutSampledAt == null || observation.rolloutSource === null) throw new Error('invalid delivery rollout observation')
    return { ...base, version: 7, observation, deliveryContext: projectDeliveryContext(deliveryContext) }
  }
  const v = fixedObject(value, ['version', 'mode', 'failure', 'rollout', 'row',
    ...(version === 2 || version === 3 || version === 4 || version === 5 || version === 6 ? ['leg', 'botReason', 'boundary', 'origin', 'captureCount'] : []),
    ...(version === 3 || version === 4 || version === 5 || version === 6 ? ['outputCount', 'expectedOutputCount', 'outputBreakdown', 'retentionFailureClass'] : []),
    ...(version >= 4 ? SCAN_FACT_FIELDS : []), ...(version >= 5 ? SCAN_DIAGNOSTIC_FIELDS : []), ...(version === 6 ? ['ownerOp'] : [])])
  if (![1, 2, 3, 4, 5, 6].includes(v.version) || !CODEX_FAILURE_MODES.includes(v.mode)) throw new Error('invalid failure snapshot')
  if ((version === 2 || version === 3 || version === 4 || version === 5 || version === 6) && (
    (v.leg !== null && !BOT_LEGS.includes(v.leg)) || (v.botReason !== null &&
      v.botReason !== BOT_UNKNOWN_REASON && !BOT_EVIDENCE_FAILURE_REASONS.includes(v.botReason)) ||
    (v.leg === null) !== (v.botReason === null) ||
    !['failure', 'bridge-fail', 'capture'].includes(v.boundary) ||
    (v.boundary === 'bridge-fail' ? !(version === 6 ? CODEX_FAILURE_ORIGINS : LEGACY_CODEX_FAILURE_ORIGINS).includes(v.origin) : v.origin !== null) ||
    (v.boundary === 'capture' ? !boundedInteger(v.captureCount, 3) : v.captureCount !== null)
  )) throw new Error('invalid failure snapshot')
  if (version === 6) {
    const owner = v.boundary === 'bridge-fail' && typeof v.origin === 'string' && v.origin.startsWith('owner-handler-')
    if (owner ? v.ownerOp !== 'unknown' && !CODEX_OWNER_OPERATIONS.includes(v.ownerOp) : v.ownerOp !== null) throw new Error('invalid owner operation')
  }
  let population: BotOutputPopulation | null = null
  if (version === 3 || version === 4 || version === 5 || version === 6) {
    const leglessPopulation = v.leg === null && v.botReason === null && ['gate', 'observe'].includes(v.mode) &&
      (v.outputCount !== null || v.expectedOutputCount !== null || v.outputBreakdown !== null)
    if (v.botReason === 'unexpected-output-count' || version >= 4 &&
        ['output-destination-or-count-invalid', 'output-window-invalid'].includes(v.botReason) || leglessPopulation) population = projectBotOutputPopulation({
      outputCount: v.outputCount, expectedOutputCount: v.expectedOutputCount, outputBreakdown: v.outputBreakdown,
    }, version >= 4 && v.botReason !== 'unexpected-output-count')
    else if (v.outputCount !== null || v.expectedOutputCount !== null || v.outputBreakdown !== null) throw new Error('invalid failure population scope')
    if (v.boundary === 'bridge-fail' && v.origin === 'owner-handler-retention'
      ? !BOT_RETENTION_FAILURE_CLASSES.includes(v.retentionFailureClass) : v.retentionFailureClass !== null) throw new Error('invalid retention failure class')
  }
  let rollout: CodexRolloutSummary | null = null, row: CodexRowSummary | null = null
  if (v.rollout !== null) {
    const r = fixedObject(v.rollout, ['size', 'incomplete', 'recordCount', 'lastRecordKind', 'lastRecordOffset'])
    if (!boundedInteger(r.size, MAX_SIZE) || !boundedInteger(r.recordCount, MAX_ROLLOUT_BYTES)
      || (r.incomplete !== null && typeof r.incomplete !== 'boolean')
      || (r.lastRecordKind !== null && !CODEX_RECORD_KINDS.includes(r.lastRecordKind))
      || (r.lastRecordOffset !== null && !boundedInteger(r.lastRecordOffset, MAX_ROLLOUT_BYTES))) throw new Error('invalid failure snapshot')
    rollout = { size: r.size, incomplete: r.incomplete, recordCount: r.recordCount, lastRecordKind: r.lastRecordKind, lastRecordOffset: r.lastRecordOffset }
  }
  if (v.row !== null) {
    const r = fixedObject(v.row, ['state', 'matched', 'jsonlPathPresent', 'sessionIdPresent'])
    const matched = fixedObject(r.matched, IDENTITY_FIELDS)
    if (!CODEX_FAILURE_STATES.includes(r.state) || IDENTITY_FIELDS.some(field => typeof matched[field] !== 'boolean')
      || typeof r.jsonlPathPresent !== 'boolean' || typeof r.sessionIdPresent !== 'boolean') throw new Error('invalid failure snapshot')
    row = { state: r.state, matched: matched as CodexRowSummary['matched'], jsonlPathPresent: r.jsonlPathPresent, sessionIdPresent: r.sessionIdPresent }
  }
  const common = { mode: v.mode, failure: projectCodexFailure(v.failure), rollout, row }
  if (version === 1) return { version: 1, ...common }
  const boundary = { ...common, leg: v.leg, botReason: v.botReason, boundary: v.boundary, origin: v.origin, captureCount: v.captureCount }
  const extended = { ...boundary,
    outputCount: population?.outputCount ?? null, expectedOutputCount: population?.expectedOutputCount ?? null,
    outputBreakdown: population?.outputBreakdown ?? null, retentionFailureClass: v.retentionFailureClass }
  if (version === 2) return { version: 2, ...boundary }
  if (version === 3) return { version: 3, ...extended }
  const scan = projectBotScanFacts(Object.fromEntries(SCAN_FACT_FIELDS.map(key => [key, v[key]])))
  if (v.botReason === 'credential-probe-match' && scan.scanRefusal === null ||
      v.botReason === 'credential-probe-unavailable' && scan.scanRefusal !== null) throw new Error('invalid probe failure facts')
  if (version === 4) return { version: 4, ...extended, ...scan }
  const diagnostics = projectBotScanDiagnostics(Object.fromEntries(SCAN_DIAGNOSTIC_FIELDS.map(key => [key, v[key]])))
  if (scan.scanRefusal === null && diagnostics.scanMatchCount !== null && diagnostics.scanMatchCount !== 0 ||
      scan.scanField !== null && !diagnostics.scanMatchCount) throw new Error('invalid scan match scope')
  if (scan.scanField !== null && !diagnostics.scanMatchSet?.some(tuple => tuple[0] === scan.scanArtifact && tuple[1] === scan.scanField
      && tuple[2] === scan.scanRefusal && tuple[3] === scan.scanLength)) throw new Error('missing first scan tuple')
  return version === 6 ? { version: 6, ...extended, ...scan, ...diagnostics, ownerOp: v.ownerOp }
    : { version: 5, ...extended, ...scan, ...diagnostics }
}

/** Test 41 has null Bot diagnostics and no Test 78 publication boundary. */
export function checkCodexFailureSnapshotScope(scenario: string, value: CodexFailureSnapshot) {
  if (value.version === 7) {
    if (scenario !== 'test-41-fmk-real-codex') throw new Error('invalid failure snapshot scope')
    return
  }
  if (scenario !== 'test-41-fmk-real-codex' && scenario !== 'test-78-fmk-real-codex-bot' ||
      scenario === 'test-41-fmk-real-codex' && value.version !== 1 &&
      (value.leg !== null || value.botReason !== null || value.boundary !== 'failure' || (value.version === 3 || value.version === 4 || value.version === 5 || value.version === 6) &&
        (value.outputCount !== null || value.expectedOutputCount !== null || value.outputBreakdown !== null || value.retentionFailureClass !== null) ||
        (value.version === 4 || value.version === 5 || value.version === 6) && SCAN_FACT_FIELDS.some(key => value[key] !== null) ||
        (value.version === 5 || value.version === 6) && SCAN_DIAGNOSTIC_FIELDS.some(key => value[key] !== null))) throw new Error('invalid failure snapshot scope')
  if (scenario === 'test-78-fmk-real-codex-bot' && (value.version === 5 || value.version === 6) && value.headerAccount === null) throw new Error('missing Bot scan diagnostics')
}
function privateFolder(path: string) {
  const stat = lstatSync(path)
  // Ignore inherited S_ISGID under a setgid parent, as in the Codex home check.
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o700 || realpathSync(path) !== resolve(path)) throw new Error('unsafe failure snapshot directory')
}
function privateFile(stat: import('node:fs').Stats) {
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || (stat.mode & 0o7777) !== 0o600) throw new Error('unsafe failure snapshot file')
}
export function publishCodexFailureSnapshot(stateDir: string, value: unknown): void {
  const safe = projectCodexFailureSnapshot(value), text = JSON.stringify(safe)
  if (Buffer.byteLength(text) > MAX_SNAPSHOT_BYTES) throw new Error('failure snapshot exceeds bound')
  // The driver supplies its already-contained stateDir; reject redirected parents.
  const parent = lstatSync(stateDir)
  if (!parent.isDirectory() || parent.uid !== process.getuid!() || realpathSync(stateDir) !== resolve(stateDir)) throw new Error('unsafe failure snapshot parent')
  const folder = join(stateDir, 'failure-evidence')
  try { mkdirSync(folder, { mode: 0o700 }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  privateFolder(folder)
  const file = join(folder, `codex-failure-${safe.mode}.json`)
  try { privateFile(lstatSync(file)) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const temporary = join(folder, `.failure-${randomBytes(12).toString('hex')}.tmp`)
  let fd: number | undefined
  try {
    fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    privateFile(fstatSync(fd))
    writeFileSync(fd, text)
    closeSync(fd); fd = undefined
    privateFolder(folder)
    renameSync(temporary, file)
  } finally {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(temporary) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}
export function readCodexFailureSnapshot(file: string): { status: 'valid' | 'missing' | 'invalid'; value?: CodexFailureSnapshot } {
  let fd: number | undefined
  try {
    privateFolder(dirname(file))
    const before = lstatSync(file)
    privateFile(before)
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = fstatSync(fd)
    privateFile(opened)
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size > MAX_SNAPSHOT_BYTES) return { status: 'invalid' }
    const bytes = Buffer.alloc(MAX_SNAPSHOT_BYTES + 1), n = readSync(fd, bytes, 0, bytes.length, 0), after = fstatSync(fd)
    if (n !== opened.size || n > MAX_SNAPSHOT_BYTES || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) return { status: 'invalid' }
    const value = projectCodexFailureSnapshot(JSON.parse(bytes.subarray(0, n).toString('utf8')))
    if (basename(file) !== `codex-failure-${value.mode}.json`) return { status: 'invalid' }
    return { status: 'valid', value }
  } catch (error) { return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid' } }
  finally { if (fd !== undefined) closeSync(fd) }
}
