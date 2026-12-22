/** Failure-only evidence. Never supplies an oracle answer or changes a wait. */
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import type * as CredentialText from '../../ci-live/lib/credential-text.ts'
import type { TranscriptEntry } from '../integration/fixtures/transcript-receipts.ts'
import { claudeWakePrefix, claudeWakeSuffix, claudeWakeEvent, coveredBatchSlotCount } from '../integration/fixtures/transcript-receipts.ts'
import { taskNotificationFields } from './native-task-notification.ts'
import { CODEX_FAILURE_MODES, readCodexFailureSnapshot, projectCodexFailureSnapshot, projectCodexScanProbe, checkCodexFailureSnapshotScope } from './codex-failure-snapshot.ts'

export class DetectorFault extends Error {}
export const isCredentialDetectorFault = (error: unknown): boolean => error instanceof DetectorFault

// The AD gate runs Test 0's busy-proof assertions with only tests/ staged.
// Load on demand and keep detector failures distinct from missing evidence.
function runDetector<T>(run: (detector: typeof CredentialText) => T, valid: (value: T) => boolean): T {
  let result: T
  try {
    const detector: typeof CredentialText = require(join(import.meta.dir, '../../ci-live/lib/credential-text.ts'))
    if (typeof detector.containsCredential !== 'function' || typeof detector.decodeDiagnosticEscapes !== 'function'
      || !(detector.TOKEN_SHAPE instanceof RegExp) || !detector.TOKEN_SHAPE.global) throw new Error()
    result = run(detector)
  } catch { throw new DetectorFault('Credential detector failed (credential-text.ts)') }
  if (!valid(result)) {
    // A scan must finish synchronously. A rejection may quote the scan inputs.
    try { void Promise.prototype.then.call(result, undefined, () => {}) } catch { /* Non-Promise results also fail below. */ }
    throw new DetectorFault('Invalid credential detector result')
  }
  return result
}

export const decodeDiagnosticEscapes: typeof CredentialText.decodeDiagnosticEscapes =
  (...args) => runDetector(d => d.decodeDiagnosticEscapes(...args), value => value === null || typeof value === 'string')
export const AI_FAILURE_PREFIX = 'real-agent-failure-evidence: '
const sensitiveCredentialKey = /key|token|secret|password|credential/i
const WITHHELD = '{"redacted":"[REDACTED]"}'

function diagnosticSecrets(env: NodeJS.ProcessEnv) {
  return Object.entries(env).filter(([key, value]) => value && sensitiveCredentialKey.test(key)).map(([, value]) => value!)
}
const containsCredential: typeof CredentialText.containsCredential =
  (...args) => runDetector(d => d.containsCredential(...args), value => typeof value === 'boolean')

/** Refuse an unsafe finished line instead of editing JSON syntax or a protocol prefix. */
export function checkedDiagnosticText(text: string): string {
  if (containsCredential(text, { known: diagnosticSecrets(process.env) })) throw new Error('Unsafe diagnostic output')
  return text
}

export function scrubDiagnosticText(text: string, env: NodeJS.ProcessEnv = process.env): string {
  const original = text
  const secrets = diagnosticSecrets(env)
  // Keep inline redaction for literal values and token shapes. Withhold the
  // complete diagnostic for credential fields or any remaining encoded value.
  for (const secret of secrets.sort((a, b) => b.length - a.length)) {
    for (const spelling of [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]) text = text.split(spelling).join('[REDACTED]')
  }
  text = runDetector(d => text.replace(d.TOKEN_SHAPE, '[REDACTED]'), value => typeof value === 'string')
  // A mask can itself erase part of a credential name.
  if (text !== original && containsCredential(original, { mode: 'fields' })) return WITHHELD
  return containsCredential(text, { known: secrets }) ? WITHHELD : text
}

function diagnosticString(value: unknown): string {
  if (typeof value === 'string') return /^[A-Za-z0-9_.:/<>-]{0,256}$/.test(value) ? scrubDiagnosticText(value) : '<string withheld>'
  return value === null ? '<null>' : Array.isArray(value) ? '<array>' : `<${typeof value}>`
}
/** Metadata errors must never serialize arbitrary objects or message content. */
export function diagnosticValue(value: unknown): unknown {
  return value === null || typeof value === 'boolean' || typeof value === 'number' ? value : diagnosticString(value)
}

function withDiagnosticFile<T>(path: string, flags: number, use: (fd: number) => T): T {
  const fd = openSync(path, flags | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid!()) throw new Error('Unsafe or unreadable output entry')
    return use(fd)
  } finally { closeSync(fd) }
}

export function reportFailureOnce(path: string, message: string, emit: (message: string) => void): void {
  try {
    checkedDiagnosticText(message)
    if (existsSync(path)) {
      const added = withDiagnosticFile(path, constants.O_RDWR, fd => {
        const seen: unknown = JSON.parse(readFileSync(fd, 'utf8'))
        if (!Array.isArray(seen) || !seen.every(item => typeof item === 'string') || seen.includes(message)) return false
        const serialized = checkedDiagnosticText(JSON.stringify([...seen, message]))
        ftruncateSync(fd, 0)
        writeFileSync(fd, serialized)
        return true
      })
      if (!added) return
    } else {
      const serialized = checkedDiagnosticText(JSON.stringify([message]))
      withDiagnosticFile(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, fd => writeFileSync(fd, serialized))
    }
  } catch { return } // Missing diagnostics must not replace the original rejection.
  emit(message)
}

const fields = (value: any, names: readonly string[], project = diagnosticValue) =>
  Object.fromEntries(names.filter(key => value?.[key] !== undefined).map(key => [key, project(value[key])]))
const errorScalarFields = ['type', 'name', 'code', 'error_type', 'errorType', 'status', 'status_code', 'statusCode',
  'http_status', 'httpStatus', 'http_status_code', 'httpStatusCode', 'retryable', 'is_retryable', 'isRetryable',
  'retry_after', 'retryAfter', 'retry_after_ms', 'retryAfterMs', 'attempt', 'retry_attempt', 'errno', 'turn_kind'] as const
// Codex 0.159.2's externally tagged variants (protocol/src/codex_error_info.rs).
// Unit variants are strings; these variants carry non-text metadata objects.
const codexErrorVariants = ['http_connection_failed', 'response_stream_connection_failed', 'response_stream_disconnected',
  'response_too_many_failed_attempts', 'active_turn_not_steerable'] as const
const nestedErrorFields = ['error', 'cause', 'response', 'codex_error_info', ...codexErrorVariants] as const
function errorMetadata(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return diagnosticValue(value)
  if (depth >= 8) return '<error depth limit>'
  return errorFields(value, depth + 1)
}
/** Keep error classification/status/retry facts, never messages, response bodies,
 * headers or arbitrary object keys. This is diagnostic evidence, not a retry rule. */
function errorFields(value: any, depth = 0): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return { ...fields(value, errorScalarFields),
    ...Object.fromEntries(nestedErrorFields.filter(key => value[key] !== undefined)
      .map(key => [key, errorMetadata(value[key], depth)])),
    ...Object.fromEntries(['message', 'details', 'additional_details', 'stack'].filter(key => value[key] !== undefined)
      .map(key => [key, '<text withheld>'])) }
}
const identityFields = ['type', 'subtype', 'uuid', 'parentUuid', 'sessionId', 'session_id', 'agentId', 'agent_id', 'parentAgentId', 'isSidechain',
  'requestedModel', 'isMeta', 'isApiErrorMessage', 'error', 'isSynthetic', 'refusedUserMessageUuid', 'sourceToolAssistantUUID',
  'toolDenialKind', 'toolDenialEndsTurn', 'toolDenialMonitorBlocked', 'toolDenialUnanswered', 'toolEndsTurn', 'permissionMode',
  'stop_reason', 'terminal_reason', 'is_error', 'toolUseID', 'parentToolUseID', 'version'] as const
const MAX_RETAINED_TEXT_CHARS = 4096
function retainedText(value: unknown): unknown {
  if (typeof value !== 'string') return diagnosticValue(value)
  // Scrub before bounding: slicing a credential first could hide its spelling
  // from both this scrubber and the coordinator's final redaction pass.
  const text = scrubDiagnosticText(value), suffix = '[truncated]'
  return text.length <= MAX_RETAINED_TEXT_CHARS ? text : text.slice(0, MAX_RETAINED_TEXT_CHARS - suffix.length) + suffix
}
const MAX_TOOL_INPUT_DEPTH = 4
const MAX_TOOL_INPUT_ENTRIES = 16
const MAX_TOOL_INPUT_NODES = 64
const MAX_TOOL_INPUT_JSON_CHARS = 16384
const MAX_RECORD_JSON_CHARS = 32768
const MAX_RECORD_BLOCKS = 32
function isSensitiveToolText(text: string): boolean {
  return sensitiveCredentialKey.test(text) || /authorization|cookie/i.test(text)
}
function retainedToolString(value: string): unknown {
  // Do not interpret shell quoting or partial assignments. Withhold the entire
  // credential-bearing string/key before a cut could hide its context.
  return isSensitiveToolText(value) ? '[REDACTED: credential-bearing string]' : retainedText(value)
}
function retainedToolInput(input: unknown): unknown {
  let remaining = MAX_TOOL_INPUT_NODES
  function project(value: unknown, depth: number, sensitive = false): unknown {
    if (remaining-- <= 0) return '[truncated]'
    // Hide a sensitive field's entire scalar/subtree before any serialization
    // or cut, including opaque credentials unknown to the environment scrubber.
    if (sensitive) return '[REDACTED]'
    if (typeof value === 'string') return retainedToolString(value)
    if (value === null || typeof value !== 'object') return diagnosticValue(value)
    if (depth >= MAX_TOOL_INPUT_DEPTH) return '[truncated]'
    const entries = Object.entries(value), kept: [string, unknown][] = []
    for (const [key, item] of entries.slice(0, MAX_TOOL_INPUT_ENTRIES)) {
      if (remaining <= 0) break
      const scrubbedKey = isSensitiveToolText(key) ? key : scrubDiagnosticText(key)
      kept.push([String(retainedToolString(scrubbedKey)), project(item, depth + 1, isSensitiveToolText(scrubbedKey))])
    }
    const limited = kept.length < entries.length
    return Array.isArray(value) ? [...kept.map(([, item]) => item), ...(limited ? ['[truncated]'] : [])]
      : Object.fromEntries([...kept, ...(limited ? [['[truncated]', true]] : [])])
  }
  // Preserve the existing textual scrub too, but fail closed if it damages JSON.
  const serialized = scrubDiagnosticText(JSON.stringify(project(input, 0)))
  if (serialized.length <= MAX_TOOL_INPUT_JSON_CHARS) {
    try { return JSON.parse(serialized) }
    catch { /* No preview: malformed redacted JSON has no safe retained text. */ }
  }
  return { truncated: true }
}
/** One aggregate cap covers metadata and every text/tool block together.
 * Keep whole scrubbed blocks in order; never slice serialized JSON. */
function boundedRecord(record: any, rawContent?: unknown): any {
  if (Array.isArray(rawContent) && rawContent.length > MAX_RECORD_BLOCKS) record.truncated = true
  const blocks = record.message?.content ?? record.payload?.content
  const size = () => {
    const serialized = JSON.stringify(record)
    return Math.max(serialized.length, scrubDiagnosticText(serialized).length)
  }
  if (size() > MAX_RECORD_JSON_CHARS) {
    record.truncated = true
    if (Array.isArray(blocks)) while (blocks.length && size() > MAX_RECORD_JSON_CHARS) blocks.pop()
    // Oversized metadata alone cannot bypass the shared bound.
    if (size() > MAX_RECORD_JSON_CHARS) return { truncated: true }
  }
  return record
}
function contentMetadata(content: unknown, assistant = false): unknown {
  if (!Array.isArray(content)) return typeof content === 'string' ? '<text withheld>' : diagnosticValue(content)
  return content.slice(0, MAX_RECORD_BLOCKS).map(b => ({ ...fields(b, ['type', 'id', 'name', 'tool_use_id', 'is_error']),
    ...(assistant && b?.type === 'text' ? { text: retainedText(b.text) } : {}),
    ...(assistant && b?.type === 'tool_use' && ['mcp__slack-channel-router__reply', 'mcp__slack-channel-router__edit_message'].includes(b.name)
      ? { input: Object.fromEntries(['chat_id', 'message_id', 'text'].filter(key => b.input?.[key] !== undefined)
        .map(key => [key, retainedText(b.input[key])])) } : {}),
    ...(assistant && b?.type === 'tool_use' && !['mcp__slack-channel-router__reply', 'mcp__slack-channel-router__edit_message'].includes(b.name)
      ? { input: retainedToolInput(b.input) } : {}) }))
}
/** Native notification linkage is metadata; summary/result/body text is never retained. */
export function notificationMetadata(content: unknown) {
  const notification = taskNotificationFields(content)
  return notification && Object.fromEntries(Object.entries(notification).map(([key, value]) => [key, diagnosticValue(value)]))
}
/** Structural measurement only: hook context and its linked tool id stay private. */
function attachmentMetadata(value: any) {
  const a = value?.attachment, base = fields(a, ['type', 'agentId', 'taskId', 'status', 'commandMode', 'source_uuid'])
  if (value?.type !== 'attachment' || a?.type !== 'hook_additional_context') return base
  const content = Array.isArray(a.content) ? a.content : undefined, ownKeys = Object.keys(a)
  const kept = content?.slice(0, MAX_RECORD_BLOCKS) ?? []
  return { ...base, ...fields(a, ['hookEvent', 'hookName']),
    contentElementCount: content?.length ?? null,
    contentElementTypes: kept.map((element: unknown) => element === null ? 'null' : Array.isArray(element) ? 'array' : typeof element),
    contentStartsWithADMessage: kept.map((element: unknown) => typeof element === 'string' && element.startsWith('[agent-director: message 1 of ')),
    ownKeys: ownKeys.slice(0, MAX_RECORD_BLOCKS).map(diagnosticValue),
    ...(ownKeys.length > MAX_RECORD_BLOCKS || (content?.length ?? 0) > MAX_RECORD_BLOCKS ? { truncated: true } : {}),
  }
}
export function projectClaudeFailure(entry: TranscriptEntry) {
  const v = entry.value, m = v?.message
  return boundedRecord({ stream: basename(entry.path), sidechain: entry.path.includes('/subagents/'), offset: entry.offset,
    batch_slots: coveredBatchSlotCount(entry),
    ...(v?.type === 'queue-operation' ? { operation: ['enqueue', 'dequeue', 'remove', 'popAll'].includes(v.operation) ? v.operation : 'unrecognized' } : {}),
    at: Number.isFinite(entry.at) ? entry.at : null, ...fields(v, identityFields), ...errorFields(v),
    origin: fields(v?.origin, ['kind', 'subkind', 'producer', 'runId']),
    toolUseResult: fields(v?.toolUseResult, ['agentId', 'status', 'isAsync', 'resolvedModel', 'canContinueAgent']),
    permissionDecision: typeof v?.permissionDecision === 'object' ? fields(v.permissionDecision, ['behavior', 'type', 'decision']) : diagnosticValue(v?.permissionDecision),
    toolResultRemedy: fields(v?.toolResultRemedy, ['kind']),
    data: fields(v?.data, ['type', 'subtype', 'agentId', 'status', 'tool_name', 'tool_use_id', 'decision', 'behavior']),
    attachment: attachmentMetadata(v),
    request: fields(v?.request, ['subtype', 'tool_name', 'tool_use_id', 'request_id']),
    permission_denials: Array.isArray(v?.permission_denials) ? v.permission_denials.map((d: unknown) => fields(d, ['tool_name', 'tool_use_id'])) : undefined,
    notification: notificationMetadata(v?.type === 'attachment' && v.attachment?.type === 'queued_command' ? v.attachment.prompt : m?.content),
    message: { ...fields(m, ['id', 'role', 'model', 'stop_reason']), ...errorFields(m),
      contentStartsWithClaudeWakePrefix: typeof m?.content === 'string' && m.content.startsWith(claudeWakePrefix),
      contentEndsWithClaudeWakeSuffix: typeof m?.content === 'string' && m.content.endsWith(claudeWakeSuffix),
      claudeWakeEvent: claudeWakeEvent(m?.content) ?? 'unrecognized',
      content: contentMetadata(m?.content, v?.type === 'assistant' && m?.role === 'assistant') } }, m?.content)
}
export function projectCodexFailure(entry: TranscriptEntry) {
  const v = entry.value, p = v?.payload
  return boundedRecord({ stream: basename(entry.path), offset: entry.offset, at: Number.isFinite(entry.at) ? entry.at : null,
    ...fields(v, identityFields), ...errorFields(v), payload: { ...fields(p, [...identityFields, 'id', 'role', 'model', 'turn_id', 'call_id', 'name',
      'status', 'decision', 'approval', 'request_id', 'thread_id', 'parent_thread_id']), ...errorFields(p), content: contentMetadata(p?.content) } }, p?.content)
}
const AD_STATES = ['pending', 'waiting', 'working', 'ask_user', 'check_permission', 'ended', 'missing', 'paused']
/** Only AD contract fields leave the container. Native pane text is never read. */
export function projectFailureState(row: unknown, key?: string) {
  const value = row && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : undefined
  const state = typeof value?.state === 'string' && AD_STATES.includes(value.state) ? value.state : 'unreadable'
  const projected = {
    ...(key !== undefined && { key: diagnosticString(key) }),
    ...(value ? { state, ...fields(value, ['family_state', 'transcript_status'], diagnosticString) } : { unavailable: true }),
  }
  checkedDiagnosticText(JSON.stringify(projected))
  return projected
}
/** Reads only JSONL below the scenario's isolated transcript directory. No
 * auth/config path or symlink is read. Partial/malformed records stay visible. */
export async function scenarioFailureRecords(root: string, agent: 'claude' | 'codex') {
  const { transcriptFiles } = await import('../integration/fixtures/transcript-receipts.ts')
  const records: unknown[] = []
  for (const path of transcriptFiles(root)) {
    let offset = 0
    let text: string
    try { text = readFileSync(path, 'utf8') }
    catch { records.push({ stream: diagnosticValue(basename(path)), unavailable: true }); continue }
    for (const line of text.split('\n')) {
      if (line) {
        try {
          const value = JSON.parse(line), at = typeof value.timestamp === 'number' ? value.timestamp : Date.parse(value.timestamp ?? '')
          const entry = { path, offset, at, value, kind: 'other' }
          records.push(boundedRecord({ ...((agent === 'claude' ? projectClaudeFailure : projectCodexFailure)(entry)), stream: relative(root, path).split('/').map(part => diagnosticValue(part)).join('/') }))
        } catch (error) {
          if (error instanceof DetectorFault) throw error
          records.push({ stream: diagnosticValue(basename(path)), offset, malformed: true })
        }
      }
      offset += Buffer.byteLength(line) + 1
    }
  }
  return records
}

/** All attempts/copies for the selected item, including late linked responses.
 * Bounded, scrubbed assistant text and tool inputs accompany metadata. Reply
 * and edit inputs retain only destination/text fields. Prompts, config, login
 * files and tool results stay withheld. An absent send is never a pass. */
export function claudeFailureRecords(journal: any[], entries: TranscriptEntry[], seq: number) {
  const windows = journal.filter(r => r.kind === 'sent' && r.seq === seq && typeof r.transcript_path === 'string' && Number.isFinite(r.transcript_size))
  return entries.filter(e => windows.some(w => e.path === w.transcript_path && e.offset >= w.transcript_size)).map(projectClaudeFailure)
}

function emitRecord(record: object, emit: (line: string) => void) {
  emit(checkedDiagnosticText(AI_FAILURE_PREFIX + scrubDiagnosticText(JSON.stringify(record))))
}
/** A closed event can precede login completion; richer evidence still waits
 * for certification. Refuse unsafe fields rather than redact a proof record. */
export function emitCodexFailureSnapshot(scenario: string, snapshot: unknown, emit: (line: string) => void = console.log) {
  if (scenario !== 'test-41-fmk-real-codex' && scenario !== 'test-78-fmk-real-codex-bot') throw new Error('Invalid snapshot scope')
  const value = projectCodexFailureSnapshot(snapshot)
  checkCodexFailureSnapshotScope(scenario, value)
  const line = checkedDiagnosticText(AI_FAILURE_PREFIX + JSON.stringify({ scenario, trial: '', agent: 'codex',
    event: 'codex-failure-snapshot', snapshot: value }))
  emit(line)
}
/** A clean probe is evidence of a scan, never an assertion failure. */
export function emitCodexScanProbe(scenario: string, probe: unknown, emit: (line: string) => void = console.log) {
  if (scenario !== 'test-78-fmk-real-codex-bot') throw new Error('Invalid snapshot scope')
  const value = projectCodexScanProbe(probe)
  emit(checkedDiagnosticText(AI_FAILURE_PREFIX + JSON.stringify({ scenario, trial: '', agent: 'codex', event: 'codex-scan-probe', probe: value })))
}
export function emitFailureEvidence(scope: Record<string, unknown>, records: unknown[], emit = console.log) {
  emitRecord({ ...scope, event: 'failure', records: records.length }, emit)
  for (const record of records) emitRecord({ ...scope, event: 'transcript', record }, emit)
}

export async function captureFailureEvidence(agent: 'claude' | 'codex', root: string, scope: Record<string, unknown>, states: string, emit = console.log, snapshotDirectory?: string) {
  emitFailureEvidence({ ...scope, agent }, await scenarioFailureRecords(root, agent), emit)
  let snapshots: unknown[] = []
  try { snapshots = readFileSync(states, 'utf8').split('\n').filter(Boolean).map(line => {
    const value = JSON.parse(line)
    return { ...projectFailureState(value), ...fields(value, ['key', 'instance'], diagnosticString) }
  }) }
  catch (error) {
    if (error instanceof DetectorFault) throw error
    // Missing AD state remains explicit even when transcript capture succeeds.
  }
  for (const state of snapshots.length ? snapshots : [{ unavailable: true }]) emitRecord({ ...scope, agent, event: 'ad-state', state }, emit)
  if (agent === 'codex' && snapshotDirectory !== undefined) {
    for (const mode of CODEX_FAILURE_MODES) {
      const result = readCodexFailureSnapshot(join(snapshotDirectory, `codex-failure-${mode}.json`))
      emitRecord({ ...scope, agent, event: 'codex-failure-snapshot',
        ...(result.status === 'valid' ? { snapshot: result.value } : { status: result.status }) }, emit)
    }
  }
}

/** Called by the coordinator before deleting a failed job's container. The
 * coordinator's mask also knows the Codex login's original/refreshed tokens. */
export function retainFailureLine(output: string, line: string, redact: (value: string) => string, context: Record<string, unknown> = {}, known: readonly string[] = []): boolean {
  if (!line.startsWith(AI_FAILURE_PREFIX)) return false
  const value = { ...JSON.parse(line.slice(AI_FAILURE_PREFIX.length)), ...context }
  const safe = redact(scrubDiagnosticText(JSON.stringify(value)))
  const record = (containsCredential(safe, { known: [...diagnosticSecrets(process.env), ...known] }) ? WITHHELD : safe) + '\n'
  try {
    const parent = lstatSync(output)
    if (!parent.isDirectory() || parent.uid !== process.getuid!() || realpathSync.native(output) !== resolve(output)) throw new Error()
    withDiagnosticFile(join(output, 'real-agent-failures.jsonl'), constants.O_WRONLY | constants.O_CREAT, fd => writeFileSync(fd, record))
  } catch { throw new Error('Unsafe or unreadable output entry') }
  return true
}

if (import.meta.main) {
  try {
    if (!existsSync('/etc/cscb-ci-image')) throw new Error('CI image required')
    const [command, agent, root, scenario, trial, states, snapshotDirectory] = process.argv.slice(2)
    if (command === 'state') {
      const value = JSON.parse(readFileSync(root!, 'utf8'))
      console.log(JSON.stringify(projectFailureState(value, scenario)))
    } else if (command === 'capture' && (agent === 'claude' || agent === 'codex')) {
      await captureFailureEvidence(agent, root!, { scenario, trial }, states!, console.log, snapshotDirectory)
    } else throw new Error('Unknown diagnostic command')
  } catch (error) {
    if (error instanceof DetectorFault) process.exitCode = 1
    if (process.argv[2] === 'state') {
      console.log(JSON.stringify({ unavailable: true }))
      process.exitCode = 1
    } else {
      try { emitFailureEvidence({ agent: diagnosticValue(process.argv[3]), scenario: diagnosticValue(process.argv[5]), unavailable: true }, []) }
      catch { process.exitCode = 1 }
    }
  }
}
