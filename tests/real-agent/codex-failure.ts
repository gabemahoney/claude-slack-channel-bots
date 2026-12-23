/** Closed, import-safe diagnostics. No native error text or values cross here.
 * AD constructor identity is supplied by the guarded packed-package driver. */
import { constants } from 'node:os'

export const ORACLE_REASONS = ['answer-not-json', 'read-back-differs', 'exchange-failed-or-model-changed',
  'unexpected-tool', 'native-shell', 'positive-usage-missing', 'duplicate-takeins-differ',
  'native-turn-failed', 'model-mismatch', 'native-turn-invalid'] as const
export const ORACLE_FALLBACK_REASON = 'oracle-rejected'

export const CODEX_FAILURE_REASONS = [
  ORACLE_FALLBACK_REASON, 'unclassified-harness-error', 'observation-bound-exceeded',
  'ad-get-failed', 'ad-send-keys-failed', 'ad-kill-failed', 'ad-find-missing-failed', 'ad-spawn-failed', 'ad-close-failed', 'ad-client-create-failed',
  'ad-row-identity-mismatch', 'rollout-path-unavailable', 'rollout-path-resolution-failed', 'rollout-read-failed',
  'rollout-observation-bound-exceeded', 'rollout-session-invalid', 'rollout-record-damaged',
  'rollout-session-ownership-mismatch', 'rollout-session-ownership-missing', 'rollout-session-ownership-absent-at-eof',
  'native-row-restart-required', 'unexpected-mcp-reconnect', 'queue-acceptance-missing', 'durable-send-missing',
  'final-rollout-incomplete', 'final-rollout-model-mismatch', 'final-rollout-usage-missing', 'native-rollouts-missing',
  'whole-text-fault-unconsumed', 'crash-input-pair-not-durable', 'crash-boundary-not-before-enter', 'crash-sigkill-unconfirmed',
  'gate-items-still-open', 'gate-inventory-incomplete', 'crash-worker-boundary-escaped', 'ai-criterion-or-trial-invalid',
  'ai-conversation-not-fresh', 'ai-corpus-incomplete', 'production-wrapper-mismatch', 'multipart-durable-part-missing',
  'multipart-submission-order-mismatch', 'multipart-part-count-mismatch', 'second-dm-submission-missing', 'ai-items-still-open',
  'input-path-unavailable', 'input-path-resolution-failed', 'input-record-damaged', 'input-read-failed', 'input-not-array', 'driver-command-invalid',
  'ad-client-contract-invalid', 'private-directory-ancestor-invalid', 'private-directory-invalid', 'scratch-lifecycle-unprepared',
  'login-or-shim-contract-invalid', 'codex-home-mode-invalid', 'native-codex-version-mismatch',
  'shim-call-invalid', 'gate-rollout-incomplete', 'gate-delivery-audit-empty', 'gate-fixed-item-ambiguous',
  'gate-send-or-delivery-missing', 'gate-receipt-path-mismatch', 'gate-receipt-takein-mismatch', 'gate-receipt-send-window-missing',
  'gate-first-receipts-out-of-order', 'gate-send-window-invalid', 'gate-send-before-predecessor-delivery',
  'gate-durable-text-shim-send-missing', 'gate-actual-text-before-predecessor-delivery', 'gate-delivered-event-missing',
  'gate-delivered-diagnostic-ambiguous', 'gate-diagnostic-time-invalid', 'recovery-item-missing', 'recovery-delivery-missing',
  'recovery-lost-text-not-retyped', 'recovery-enter-missing', 'recovery-exact-body-retyped',
  'multipart-successor-before-acknowledgement', 'multipart-unacknowledged-part-replaced', 'independent-reference-tag-invalid',
  'ai-corpus-criterion-invalid', 'ai-body-recipe-invalid', 'multipart-acknowledgement-count-mismatch',
  'multipart-part-byte-bound-exceeded', 'multipart-part-identity-mismatch', 'multipart-acknowledgement-not-json',
  'multipart-acknowledgement-mismatch', 'multipart-acknowledgement-order-mismatch', 'multipart-boundaries-mismatch', 'multipart-reassembly-mismatch',
  'crash-protocol-invalid', 'crash-worker-exited-before-boundary', 'crash-marker-boundary-mismatch',
  'crash-boundary-observation-bound-exceeded', 'crash-checkpoint-invalid',
] as const
export type CodexFailureReason = typeof CODEX_FAILURE_REASONS[number] | typeof ORACLE_REASONS[number]
export const IDENTITY_FIELDS = ['instance_id', 'agent', 'labels.tag_prompt', 'relay_mode', 'cwd'] as const
export const ERROR_CLASSES = ['other', 'ErrDialogMaybeOpen', 'ErrInvalidFlags', 'ErrSendKeysWhileRelayed', 'ErrRelayFallenBack'] as const
export const AD_ERROR_NAMES = [
  'ErrCallerCwdUnreachable', 'ErrCwdMissing', 'ErrCwdNotAPath', 'ErrSpawnDeniedFlag', 'ErrReservedEnvKey', 'ErrAgentMissing', 'ErrAgentInvalid', 'ErrAgentArgsMismatch', 'ErrPermissionsUnsupported', 'ErrTmuxSessionNameEmpty', 'ErrTmuxSessionNameInvalid', 'ErrTmuxSessionNameTooLong', 'ErrOldLayout', 'ErrUnknownVerb', 'ErrRowChanged', 'ErrTemplateUnreadable', 'ErrTemplateAgentMissing',
  'ErrStoreBusy', 'ErrTrailWrite', 'ErrCantSend', 'ErrExperimentalAgentDisabled',
  'ErrAgentCapabilityUnsupported', 'ErrModelMissing', 'ErrHostCredentialMissing', 'ErrSubmissionUnconfirmed',
  'ErrTooManyIds', 'ErrInternal', 'ErrConfigMalformed', 'ErrSchemaMismatch',
  'ErrSchemaMigrationRequired', 'ErrStoreOpen', 'ErrClientClosed', 'ErrBunVersionTooOld',
  'ErrSystemInstallNotFound', 'ErrSystemInstallTooOld', 'ErrSystemInstallUnreachable', 'ErrSystemInstallDisappeared',
  'ErrTmuxNotAvailable', 'ErrTmuxSessionCreate', 'ErrDeliveryMissing', 'ErrDeliveryUnsupported',
  'ErrTmuxSendKeys', 'ErrTmuxCaptureFailed', 'ErrTmuxKillFailed', 'ErrTmuxUnresponsive',
  'ErrTmuxSessionConflict', 'ErrUnknownErrorName', 'ErrCwdNotFound', 'ErrCwdNotADirectory',
  'ErrCallTimeout', 'ErrConsumerSignal', 'ErrInstanceIdCollision', 'ErrSpawnNotFound', 'ErrSpawnNotInteractive',
  'ErrSendKeysWhileRelayed', 'ErrDialogMaybeOpen', 'ErrPaneChanged', 'ErrNoSessionId',
  'ErrJsonlMissing', 'ErrJsonlNeverWritten', 'ErrSpawnNotResumable', 'ErrResumeFromMismatch', 'ErrSessionInUse', 'ErrSpawnNotPausable',
  'ErrInvalidFlags', 'ErrAlreadyDecided', 'ErrNoOpenPermissionRequest', 'ErrRelayModeOff',
  'ErrRelayFallenBack', 'ErrRelayModeInvalid', 'ErrTemplateMalformed', 'ErrTemplateExists',
  'ErrTemplateNotFound', 'ErrTemplateNameUnsafe',
] as const
type AdName = typeof AD_ERROR_NAMES[number]
export const TRANSIENT_AD_READ_CLASSES = ['ErrStoreBusy', 'ErrCallTimeout', 'ErrTmuxUnresponsive'] as const
type AdConstructors = Partial<Record<AdName | 'AgentDirectorError', abstract new (...args: any[]) => Error>>
export type AdInstanceCheck = (value: unknown, constructor: any) => boolean
export interface CodexFailure {
  errorClass: typeof ERROR_CLASSES[number]; reason: CodexFailureReason; detail: Record<string, any>
}
function isErrnoName(value: unknown): value is string {
  return typeof value === 'string' && (value === 'unknown-errno' || Object.hasOwn(constants.errno, value))
}
const errnoReasons: readonly string[] = ['rollout-path-resolution-failed', 'rollout-read-failed', 'input-path-resolution-failed', 'input-read-failed']
const adReasons: readonly string[] = ['ad-get-failed', 'ad-send-keys-failed', 'ad-kill-failed', 'ad-find-missing-failed', 'ad-spawn-failed', 'ad-close-failed', 'ad-client-create-failed']
export const MAX_ROLLOUT_BYTES = 33554432

/** Stage evidence only: neither a timeout nor an oracle rejection proves its cause. */
export function codexTrialStop(reason: CodexFailureReason, stage: 'scenario' | 'prepare' | 'cleanup' = 'scenario') {
  if (stage === 'cleanup') return 'cleanup'
  if (reason === 'native-turn-failed' || reason === 'native-turn-invalid') return 'turn-failed'
  if (['observation-bound-exceeded', 'rollout-observation-bound-exceeded', 'crash-boundary-observation-bound-exceeded'].includes(reason)) return 'bound'
  if (ORACLE_REASONS.includes(reason as any) || reason === ORACLE_FALLBACK_REASON
    || ['multipart-acknowledgement-count-mismatch', 'multipart-part-byte-bound-exceeded',
      'multipart-part-identity-mismatch', 'multipart-acknowledgement-not-json', 'multipart-acknowledgement-mismatch',
      'multipart-acknowledgement-order-mismatch', 'multipart-boundaries-mismatch', 'multipart-reassembly-mismatch'].includes(reason)) return 'oracle'
  if (adReasons.includes(reason) || reason === 'ad-row-identity-mismatch' || reason === 'ad-client-contract-invalid') return 'ad'
  if (['queue-acceptance-missing', 'durable-send-missing', 'gate-items-still-open', 'ai-items-still-open',
    'production-wrapper-mismatch', 'multipart-durable-part-missing', 'multipart-submission-order-mismatch',
    'multipart-part-count-mismatch', 'second-dm-submission-missing',
    'multipart-successor-before-acknowledgement', 'multipart-unacknowledged-part-replaced',
    'gate-delivery-audit-empty', 'gate-fixed-item-ambiguous', 'gate-send-or-delivery-missing',
    'gate-receipt-path-mismatch', 'gate-receipt-takein-mismatch', 'gate-receipt-send-window-missing',
    'gate-first-receipts-out-of-order', 'gate-send-window-invalid', 'gate-send-before-predecessor-delivery',
    'gate-durable-text-shim-send-missing', 'gate-actual-text-before-predecessor-delivery', 'gate-delivered-event-missing',
    'gate-delivered-diagnostic-ambiguous', 'gate-diagnostic-time-invalid', 'recovery-item-missing', 'recovery-delivery-missing',
    'recovery-lost-text-not-retyped', 'recovery-enter-missing', 'recovery-exact-body-retyped'].includes(reason)) return 'cscb'
  if (reason === 'unclassified-harness-error') return stage === 'prepare' ? 'lifecycle' : undefined
  return CODEX_FAILURE_REASONS.includes(reason as any) ? 'lifecycle' : undefined
}

/** Reject accessors/extra keys and copy primitives before any serialization. */
export function fixedObject(value: unknown, keys: readonly string[]): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid diagnostic schema')
  const descriptors = Object.getOwnPropertyDescriptors(value)
  if (Reflect.ownKeys(descriptors).length !== keys.length || keys.some(key => !Object.hasOwn(descriptors, key) || !('value' in descriptors[key]!))) throw new Error('invalid diagnostic schema')
  return Object.fromEntries(keys.map(key => [key, descriptors[key]!.value]))
}
export function boundedInteger(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max
}
function detailFor(reason: CodexFailureReason, value: unknown): Record<string, any> {
  if (adReasons.includes(reason)) {
    const d = fixedObject(value, ['adErrorClass'])
    if (d.adErrorClass !== 'unknown-ad-error' && !AD_ERROR_NAMES.includes(d.adErrorClass)) throw new Error('invalid diagnostic schema')
    return { adErrorClass: d.adErrorClass }
  }
  if (errnoReasons.includes(reason)) {
    const d = fixedObject(value, ['code'])
    if (!isErrnoName(d.code)) throw new Error('invalid diagnostic schema')
    return { code: d.code }
  }
  if (reason === 'ad-row-identity-mismatch') {
    const d = fixedObject(value, ['fields'])
    if (!Array.isArray(d.fields) || d.fields.length > IDENTITY_FIELDS.length
      || d.fields.some((field: unknown) => !IDENTITY_FIELDS.includes(field as any))
      || new Set(d.fields).size !== d.fields.length) throw new Error('invalid diagnostic schema')
    return { fields: IDENTITY_FIELDS.filter(field => d.fields.includes(field)) }
  }
  if (reason === 'rollout-path-unavailable' || reason === 'input-path-unavailable') {
    const d = fixedObject(value, ['condition'])
    const allowed = reason === 'rollout-path-unavailable' ? ['jsonl-path-missing', 'session-id-missing', 'outside-sessions-root'] : ['input-path-missing', 'outside-scratch-root']
    if (!allowed.includes(d.condition)) throw new Error('invalid diagnostic schema')
    return { condition: d.condition }
  }
  if (reason === 'rollout-record-damaged') {
    const d = fixedObject(value, ['offset'])
    if (!boundedInteger(d.offset, MAX_ROLLOUT_BYTES)) throw new Error('invalid diagnostic schema')
    return { offset: d.offset }
  }
  fixedObject(value, [])
  return {}
}
export function projectCodexFailure(value: unknown): CodexFailure {
  const v = fixedObject(value, ['errorClass', 'reason', 'detail'])
  if (!ERROR_CLASSES.includes(v.errorClass) || (!CODEX_FAILURE_REASONS.includes(v.reason) && !ORACLE_REASONS.includes(v.reason))) throw new Error('invalid diagnostic schema')
  return { errorClass: v.errorClass, reason: v.reason, detail: detailFor(v.reason, v.detail) }
}
export type CodexHarnessError = Error & { readonly diagnostic: CodexFailure }
/** Lazily allocate the private brand registry; importing this module does no work. */
function harnessErrorRegistry(create = false): WeakSet<object> | undefined {
  let registry = Object.getOwnPropertyDescriptor(harnessErrorRegistry, 'registry')?.value as WeakSet<object> | undefined
  if (!registry && create) {
    registry = new WeakSet<object>()
    Object.defineProperty(harnessErrorRegistry, 'registry', { value: registry })
  }
  return registry
}
export function isCodexHarnessError(value: unknown): value is CodexHarnessError {
  return value !== null && typeof value === 'object' && (harnessErrorRegistry()?.has(value) ?? false)
}
export function harnessError(reason: CodexFailureReason, detail: Record<string, unknown> = {}, message: string = reason): CodexHarnessError {
  const error = Object.assign(new Error(message), { diagnostic: projectCodexFailure({ errorClass: 'other', reason, detail }) })
  harnessErrorRegistry(true)!.add(error)
  return error
}
export function requireHarnessEvidence(value: unknown, message: string, reason: CodexFailureReason): asserts value {
  if (!value) throw harnessError(reason, {}, message)
}
export function errnoDetail(error: unknown) {
  let code: unknown
  try { code = (error as { code?: unknown })?.code } catch { /* unknown errno */ }
  return { code: isErrnoName(code) ? code : 'unknown-errno' }
}

// Literal constructor references: never infer a declared class from its name.
function adConstructors({
  ErrCallerCwdUnreachable, ErrCwdMissing, ErrCwdNotAPath, ErrSpawnDeniedFlag, ErrReservedEnvKey, ErrAgentMissing, ErrAgentInvalid, ErrAgentArgsMismatch, ErrPermissionsUnsupported, ErrTmuxSessionNameEmpty, ErrTmuxSessionNameInvalid, ErrTmuxSessionNameTooLong, ErrOldLayout, ErrUnknownVerb, ErrRowChanged, ErrTemplateUnreadable, ErrTemplateAgentMissing,
  ErrStoreBusy, ErrTrailWrite, ErrCantSend, ErrExperimentalAgentDisabled,
  ErrAgentCapabilityUnsupported, ErrModelMissing, ErrHostCredentialMissing, ErrSubmissionUnconfirmed,
  ErrTooManyIds, ErrInternal, ErrConfigMalformed, ErrSchemaMismatch,
  ErrSchemaMigrationRequired, ErrStoreOpen, ErrClientClosed, ErrBunVersionTooOld,
  ErrSystemInstallNotFound, ErrSystemInstallTooOld, ErrSystemInstallUnreachable, ErrSystemInstallDisappeared,
  ErrTmuxNotAvailable, ErrTmuxSessionCreate, ErrDeliveryMissing, ErrDeliveryUnsupported,
  ErrTmuxSendKeys, ErrTmuxCaptureFailed, ErrTmuxKillFailed, ErrTmuxUnresponsive,
  ErrTmuxSessionConflict, ErrUnknownErrorName, ErrCwdNotFound, ErrCwdNotADirectory,
  ErrCallTimeout, ErrConsumerSignal, ErrInstanceIdCollision, ErrSpawnNotFound, ErrSpawnNotInteractive,
  ErrSendKeysWhileRelayed, ErrDialogMaybeOpen, ErrPaneChanged, ErrNoSessionId,
  ErrJsonlMissing, ErrJsonlNeverWritten, ErrSpawnNotResumable, ErrResumeFromMismatch, ErrSessionInUse, ErrSpawnNotPausable,
  ErrInvalidFlags, ErrAlreadyDecided, ErrNoOpenPermissionRequest, ErrRelayModeOff,
  ErrRelayFallenBack, ErrRelayModeInvalid, ErrTemplateMalformed, ErrTemplateExists,
  ErrTemplateNotFound, ErrTemplateNameUnsafe,
}: AdConstructors): [AdName, AdConstructors[AdName]][] {
  return [
    ['ErrCallerCwdUnreachable', ErrCallerCwdUnreachable],
    ['ErrCwdMissing', ErrCwdMissing],
    ['ErrCwdNotAPath', ErrCwdNotAPath],
    ['ErrSpawnDeniedFlag', ErrSpawnDeniedFlag],
    ['ErrReservedEnvKey', ErrReservedEnvKey],
    ['ErrAgentMissing', ErrAgentMissing],
    ['ErrAgentInvalid', ErrAgentInvalid],
    ['ErrAgentArgsMismatch', ErrAgentArgsMismatch],
    ['ErrPermissionsUnsupported', ErrPermissionsUnsupported],
    ['ErrTmuxSessionNameEmpty', ErrTmuxSessionNameEmpty],
    ['ErrTmuxSessionNameInvalid', ErrTmuxSessionNameInvalid],
    ['ErrTmuxSessionNameTooLong', ErrTmuxSessionNameTooLong],
    ['ErrOldLayout', ErrOldLayout],
    ['ErrUnknownVerb', ErrUnknownVerb],
    ['ErrRowChanged', ErrRowChanged],
    ['ErrTemplateUnreadable', ErrTemplateUnreadable],
    ['ErrTemplateAgentMissing', ErrTemplateAgentMissing],
    ['ErrStoreBusy', ErrStoreBusy], ['ErrTrailWrite', ErrTrailWrite],
    ['ErrCantSend', ErrCantSend], ['ErrExperimentalAgentDisabled', ErrExperimentalAgentDisabled],
    ['ErrAgentCapabilityUnsupported', ErrAgentCapabilityUnsupported], ['ErrModelMissing', ErrModelMissing],
    ['ErrHostCredentialMissing', ErrHostCredentialMissing], ['ErrSubmissionUnconfirmed', ErrSubmissionUnconfirmed],
    ['ErrTooManyIds', ErrTooManyIds], ['ErrInternal', ErrInternal],
    ['ErrConfigMalformed', ErrConfigMalformed], ['ErrSchemaMismatch', ErrSchemaMismatch],
    ['ErrSchemaMigrationRequired', ErrSchemaMigrationRequired], ['ErrStoreOpen', ErrStoreOpen],
    ['ErrClientClosed', ErrClientClosed], ['ErrBunVersionTooOld', ErrBunVersionTooOld],
    ['ErrSystemInstallNotFound', ErrSystemInstallNotFound], ['ErrSystemInstallTooOld', ErrSystemInstallTooOld],
    ['ErrSystemInstallUnreachable', ErrSystemInstallUnreachable], ['ErrSystemInstallDisappeared', ErrSystemInstallDisappeared],
    ['ErrTmuxNotAvailable', ErrTmuxNotAvailable], ['ErrTmuxSessionCreate', ErrTmuxSessionCreate],
    ['ErrDeliveryMissing', ErrDeliveryMissing], ['ErrDeliveryUnsupported', ErrDeliveryUnsupported],
    ['ErrTmuxSendKeys', ErrTmuxSendKeys], ['ErrTmuxCaptureFailed', ErrTmuxCaptureFailed],
    ['ErrTmuxKillFailed', ErrTmuxKillFailed], ['ErrTmuxUnresponsive', ErrTmuxUnresponsive],
    ['ErrTmuxSessionConflict', ErrTmuxSessionConflict], ['ErrUnknownErrorName', ErrUnknownErrorName],
    ['ErrCwdNotFound', ErrCwdNotFound], ['ErrCwdNotADirectory', ErrCwdNotADirectory],
    ['ErrCallTimeout', ErrCallTimeout], ['ErrConsumerSignal', ErrConsumerSignal], ['ErrInstanceIdCollision', ErrInstanceIdCollision],
    ['ErrSpawnNotFound', ErrSpawnNotFound], ['ErrSpawnNotInteractive', ErrSpawnNotInteractive],
    ['ErrSendKeysWhileRelayed', ErrSendKeysWhileRelayed], ['ErrDialogMaybeOpen', ErrDialogMaybeOpen],
    ['ErrPaneChanged', ErrPaneChanged], ['ErrNoSessionId', ErrNoSessionId],
    ['ErrJsonlMissing', ErrJsonlMissing], ['ErrJsonlNeverWritten', ErrJsonlNeverWritten],
    ['ErrSpawnNotResumable', ErrSpawnNotResumable], ['ErrResumeFromMismatch', ErrResumeFromMismatch],
    ['ErrSessionInUse', ErrSessionInUse], ['ErrSpawnNotPausable', ErrSpawnNotPausable],
    ['ErrInvalidFlags', ErrInvalidFlags], ['ErrAlreadyDecided', ErrAlreadyDecided],
    ['ErrNoOpenPermissionRequest', ErrNoOpenPermissionRequest], ['ErrRelayModeOff', ErrRelayModeOff],
    ['ErrRelayFallenBack', ErrRelayFallenBack], ['ErrRelayModeInvalid', ErrRelayModeInvalid],
    ['ErrTemplateMalformed', ErrTemplateMalformed], ['ErrTemplateExists', ErrTemplateExists],
    ['ErrTemplateNotFound', ErrTemplateNotFound], ['ErrTemplateNameUnsafe', ErrTemplateNameUnsafe],
  ]
}
export function adErrorName(error: unknown, constructors: AdConstructors, isInstance: AdInstanceCheck): AdName | 'unknown-ad-error' {
  for (const [name, constructor] of adConstructors(constructors)) {
    try { if (constructor && isInstance(error, constructor)) return name } catch { /* fixed fallback */ }
  }
  return 'unknown-ad-error'
}
export function mapCodexFailure(error: unknown, constructors: AdConstructors = {}, isInstance: AdInstanceCheck = () => false): CodexFailure {
  try {
    if (isCodexHarnessError(error)) return projectCodexFailure(error.diagnostic)
    const name = adErrorName(error, constructors, isInstance)
    const errorClass = ERROR_CLASSES.find(value => value === name) ?? 'other'
    // A declared AD class cannot borrow an oracle reason from its payload.
    const { AgentDirectorError } = constructors
    if (name !== 'unknown-ad-error' || AgentDirectorError && isInstance(error, AgentDirectorError)) return { errorClass, reason: 'unclassified-harness-error', detail: {} }
    const reason = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'reason')?.value : undefined
    return { errorClass, reason: ORACLE_REASONS.includes(reason) ? reason : 'unclassified-harness-error', detail: {} }
  } catch { return { errorClass: 'other', reason: 'unclassified-harness-error', detail: {} } }
}
export type AdFailureVerb = 'get' | 'send-keys' | 'kill' | 'find-missing' | 'spawn' | 'close' | 'client-create'
export function matchingFailureLatch<T extends { error: unknown }>(latch: T | undefined, error: unknown): T | undefined {
  return latch !== undefined && Object.is(latch.error, error) ? latch : undefined
}
export function createCodexFailureContext(constructors: AdConstructors, isInstance: AdInstanceCheck) {
  // Production delivery interprets AD's real classes. Remember a diagnostic
  // beside a rejection, never replace the value the engine receives.
  const associated = new WeakMap<object, CodexFailure>()
  let primitive: { error: unknown; diagnostic: CodexFailure } | undefined
  // Private identities bind structural summaries to the observation that made
  // them. Only the changed/not-changed result leaves this tracker.
  let observedInstance: unknown
  let observedRow: { instance: unknown; rowInstance: unknown; session: unknown; path: unknown } | undefined
  function observeInstance(instance: unknown): boolean {
    if (Object.is(observedInstance, instance)) return false
    observedInstance = instance
    observedRow = undefined
    return true
  }
  function observeRow(instance: unknown, row: any): boolean {
    const next = { instance, rowInstance: row?.instance_id, session: row?.session_id, path: row?.jsonl_path }
    const changed = observedRow === undefined || !Object.is(observedRow.instance, next.instance)
      || !Object.is(observedRow.rowInstance, next.rowInstance) || !Object.is(observedRow.session, next.session)
      || !Object.is(observedRow.path, next.path)
    observeInstance(instance)
    observedRow = next
    return changed
  }
  const object = (error: unknown): error is object => error !== null && (typeof error === 'object' || typeof error === 'function')
  const known = (error: unknown) => object(error) ? associated.get(error) : primitive && Object.is(primitive.error, error) ? primitive.diagnostic : undefined
  function map(error: unknown): CodexFailure {
    return projectCodexFailure(known(error) ?? mapCodexFailure(error, constructors, isInstance))
  }
  function transientRead(error: unknown): typeof TRANSIENT_AD_READ_CLASSES[number] | undefined {
    if (!object(error)) return undefined
    const diagnostic = associated.get(error)
    if (diagnostic?.reason !== 'ad-get-failed' && diagnostic?.reason !== 'ad-find-missing-failed') return undefined
    return TRANSIENT_AD_READ_CLASSES.find(name => name === diagnostic.detail.adErrorClass)
  }
  async function adCall<T>(verb: AdFailureVerb, call: () => Promise<T>): Promise<T> {
    try { return await call() }
    catch (error) {
      const mapped = mapCodexFailure(error, constructors, isInstance)
      // A nested multipart completion or AD call already owns its cause.
      if (!known(error) && mapped.reason === 'unclassified-harness-error') {
        const diagnostic = projectCodexFailure({ ...mapped, reason: `ad-${verb}-failed`,
          detail: { adErrorClass: adErrorName(error, constructors, isInstance) } })
        if (object(error)) associated.set(error, diagnostic)
        else primitive = { error, diagnostic }
      }
      throw error
    }
  }
  return { map, adCall, transientRead, matchingLatch: matchingFailureLatch, observeInstance, observeRow }
}
