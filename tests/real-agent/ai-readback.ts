/** AI-local response oracle. Legacy native receipts and the shared covered
 * receipt predicate bind an own completed turn; the comparator is unchanged. */
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { auditReceipts, coveredPart, durableCoveredReceipt, packedReceiptAdapters, personaTranscripts, readTranscripts, receiptJournal, receiptTakes, transcriptFiles, workloadItem, type ReceiptAdapters, type TranscriptEntry } from '../integration/fixtures/transcript-receipts.ts'
import { parseReadbackJSON, readbackMismatch } from './ai-mismatch-diagnostics.ts'
import { AI_FAILURE_PREFIX, diagnosticValue, reportFailureOnce, retainFailureLine, scrubDiagnosticText } from './ai-failure-diagnostics.ts'

function check(value: unknown, reason: string): asserts value { if (!value) throw new Error(reason) }
// Failure annotations contain schema only. CLI callers retain them without
// changing exception classes/messages, verdicts, response windows or clocks.
const nativeShapes = new WeakMap<Error, object>()
const shapeKey = (key: string): string => /^[A-Za-z0-9_-]{1,64}$/.test(key) ? key : '<invalid-key>'
const jsonType = (value: unknown): string => value === null ? 'null' : Array.isArray(value) ? 'array'
  : typeof value === 'boolean' ? 'bool' : typeof value
const SHAPE_MAX_OBJECT_DEPTH = 4
const SHAPE_MAX_ARRAY_DEPTH = 4
const SHAPE_MAX_ITEMS = 16
interface NativeValueShape { type: string; keys?: object[]; items?: NativeValueShape[]; truncated?: true }

// Record is object depth 0; objects through depth 4 expand. Arrays do not
// consume object depth. Independently truncate a fifth consecutive array;
// encountering an object resets that array-only nesting budget.
function valueShape(value: unknown, objectDepth: number, arrayDepth = 0): NativeValueShape {
  const type = jsonType(value)
  if (value === null || typeof value !== 'object') return { type }
  if (!Array.isArray(value)) {
    const depth = objectDepth + 1
    return depth > SHAPE_MAX_OBJECT_DEPTH ? { type, truncated: true } : { type, keys: shapeKeys(value, depth) }
  }
  if (arrayDepth >= SHAPE_MAX_ARRAY_DEPTH) return { type, truncated: true }
  const distinct = new Map<string, NativeValueShape>()
  let truncated = false
  for (const item of value) {
    const shape = valueShape(item, objectDepth, arrayDepth + 1)
    // Sorted keys and nested items make this a stable, values-free identity.
    const serialized = JSON.stringify(shape)
    if (distinct.has(serialized)) continue
    if (distinct.size === SHAPE_MAX_ITEMS) { truncated = true; break }
    distinct.set(serialized, shape)
  }
  const shape: NativeValueShape = { type, items: [...distinct].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, shape]) => shape) }
  if (truncated) shape.truncated = true
  return shape
}
function shapeKeys(value: unknown, depth = 0): object[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.keys(value).sort().map(key => ({ key: shapeKey(key), ...valueShape((value as Record<string, unknown>)[key], depth) }))
}
export function nativeShapeError<T extends Error>(error: T, record: unknown): T {
  nativeShapes.set(error, { event: 'native-record-shape', keys: shapeKeys(record) })
  return error
}
function checkNativeRecord(value: unknown, reason: string, entry: TranscriptEntry): asserts value {
  if (!value) throw nativeShapeError(new Error(reason), entry.value)
}

/** One line per schema across polling processes, beside the existing failure
 * evidence and in the job-owned directory copied before scenario teardown. */
export function reportNativeShapeFailure(error: unknown, stateDirectory: string | undefined, evidenceDirectory?: string, emit = console.log): void {
  const shape = error instanceof Error ? nativeShapes.get(error) : undefined
  if (!shape) return
  try {
    const line = AI_FAILURE_PREFIX + scrubDiagnosticText(JSON.stringify(shape))
    const keep = (line: string) => {
      try { if (evidenceDirectory) retainFailureLine(evidenceDirectory, line, value => value) } catch { /* Diagnostic I/O cannot replace the rejection. */ }
      emit(line)
    }
    if (stateDirectory) reportFailureOnce(join(stateDirectory, 'native-record-shapes.json'), line, keep)
    else keep(line)
  } catch { /* Diagnostic I/O cannot replace the rejection. */ }
}

export function safeSelectedModel(value: string): boolean { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$/.test(value) && !/[\r\n]/.test(value) }
const stable = (v: any): string => JSON.stringify(v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, JSON.parse(stable(v[k]))])) : Array.isArray(v) ? v.map(x => JSON.parse(stable(x))) : v)

// Only the local view of a shared-parser-recognized covered input gets this
// marker. Native JSON cannot supply it or change production classification.
const coveredNativeTakeIn = Symbol('coveredNativeTakeIn')
type NativeTakeInView = TranscriptEntry & { [coveredNativeTakeIn]?: true }

/** Preserve native identity for decoded FileChanged and PostToolBatch inputs. */
export function coveredTakeInView(own: readonly TranscriptEntry[]): TranscriptEntry[] {
  const covered = new Map(receiptTakes(own).filter(e => e.kind === 'covered-take-in').map(e => [JSON.stringify([e.path, e.offset]), e]))
  return own.map(e => {
    const take = covered.get(JSON.stringify([e.path, e.offset]))
    if (!take || take.value !== e.value) return e
    // The shared recognizer already proved the exact form. Keep the whole
    // native batch here; receiptTakes alone splits its individual texts.
    const text = e.value.type === 'attachment' ? e.value.attachment.content[0] : e.value.message.content
    return { ...e, kind: 'take-in', text, uuid: e.value.uuid, [coveredNativeTakeIn]: true }
  })
}

// also records human queued commands as attachments. Covered views count at
// the same time/turn boundaries; other origins still use the packed parser.
export function nativeTakeIn(entry: TranscriptEntry, adapters: ReceiptAdapters): boolean {
  if ((entry as NativeTakeInView)[coveredNativeTakeIn]) return true
  if (entry.value?.type !== 'user' && !(entry.value?.type === 'attachment' && entry.value.attachment?.type === 'queued_command')) return false
  const parsed = adapters.parseDeliveryTranscriptRecord('claude', entry.value)
  return parsed.kind === 'take-in' && parsed.uuid === entry.uuid && typeof parsed.text === 'string' && parsed.text === entry.text
}

// Native session metadata has no temporal or ancestry identity. Keep the five
// exact three-field shapes and the exact route/cost pins below.
// api-request-blob has its own strict request-echo validator, not a blanket exclusion.
export function nativeInformation(entry: TranscriptEntry, adapters: ReceiptAdapters): boolean {
  const value = entry.value, field = new Map([
    ['mode', 'mode'], ['permission-mode', 'permissionMode'], ['atis-latch', 'atis'],
    ['last-prompt', 'leafUuid'], ['ai-title', 'aiTitle'],
  ]).get(value.type)
  const known = field && typeof value.sessionId === 'string' && typeof value[field] === 'string'
    && Object.keys(value).length === 3 && Object.keys(value).every(k => k === 'type' || k === 'sessionId' || k === field)
  const route = value.type === 'api-request-route' && exactKeys(value, ['type', 'sessionId', 'provider', 'credential'])
    && ['sessionId', 'provider', 'credential'].every(k => typeof value[k] === 'string' && value[k].length > 0)
  // Host keys/types from 2.1.323–2.1.332 (674 records); 2.1.340 lengths are consistent.
  // Pin the listed 12-key schema; a differing native shape retains deep diagnostics.
  const numbers = ['startTime', 'totalCostUSD', 'totalAPIDuration', 'totalAPIDurationWithoutRetries',
    'totalToolDuration', 'totalDuration', 'totalLinesAdded', 'totalLinesRemoved']
  const usage = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens',
    'cacheCreationEphemeral1hInputTokens', 'cacheCreationEphemeral5mInputTokens', 'thinkingTokens', 'webSearchRequests', 'costUSD']
  const cost = value.type === 'cost-state'
    && exactKeys(value, ['type', 'sessionId', ...numbers, 'hasUnknownModelCost', 'modelUsage'])
    && typeof value.sessionId === 'string' && value.sessionId.length > 0
    && numbers.every(k => Number.isFinite(value[k])) && typeof value.hasUnknownModelCost === 'boolean'
    && plainObject(value.modelUsage) && Object.entries(value.modelUsage).every(([model, stats]: [string, any]) =>
      safeSelectedModel(model) && plainObject(stats) && exactKeys(stats, usage) && usage.every(k => Number.isFinite(stats[k])))
  if (!Number.isNaN(entry.at) || !(known || route || cost)) return false
  const parsed = adapters.parseDeliveryTranscriptRecord('claude', value)
  return parsed.kind === 'other' && parsed.uuid === undefined && parsed.text === undefined
    && entry.kind === 'other' && entry.uuid === undefined && entry.text === undefined
}

/** Check the exact receipt-backed stream, never another persona/session. */
export function assertAIPermissionMode(entries: readonly TranscriptEntry[], path: string, sessionId: string): void {
  const modes = entries.filter(e => e.path === path && e.value?.sessionId === sessionId && e.value.type === 'permission-mode')
  check(modes.length > 0, 'AI session permission-mode record missing')
  check(modes.every(e => e.value.isSidechain !== true && e.value.permissionMode === 'dontAsk'),
    'AI session permission mode is not dontAsk')
}

function nativeParent(session: TranscriptEntry[], entry: TranscriptEntry, receipt: TranscriptEntry): TranscriptEntry | undefined {
  const id = entry.value?.parentUuid
  const parent = typeof id === 'string' && id.length > 0
    ? session.find(candidate => candidate.value?.uuid === id) : undefined
  return parent && (parent.offset < entry.offset || parent.offset > entry.offset
    && entry.value?.type === 'attachment' && entry.kind !== 'take-in'
    && Number.isFinite(entry.at) && entry.at >= receipt.at) ? parent : undefined
}

// Unique UUIDs in this session/path select parents before matching the target.
// Only a timed non-take-in attachment at/after the receipt may have a later-offset
// parent; all other edges require earlier offsets. Same-offset edges and cycles fail.
export function nativeChain(session: TranscriptEntry[], entry: TranscriptEntry, target: TranscriptEntry, receipt = target): TranscriptEntry[] | undefined {
  const chain: TranscriptEntry[] = [], seen = new Set<TranscriptEntry>()
  let current = entry
  while (!seen.has(current)) {
    seen.add(current)
    if (current.kind === 'take-in' && current.text !== undefined) return undefined
    const parent = nativeParent(session, current, receipt)
    if (!parent) return undefined
    chain.push(current)
    if (parent === target) return chain
    current = parent
  }
  return undefined
}

function nativeSetup(entry: TranscriptEntry): boolean {
  return entry.value?.type === 'attachment'
    && ['environment', 'model', 'agent_listing_delta', 'mcp_instructions_delta', 'skill_listing',
      'total_tokens_reminder', 'deferred_tools_delta', 'deferred_tools_record'].includes(entry.value.attachment?.type)
}

export function nativeTime(session: TranscriptEntry[], entry: TranscriptEntry, receipt: TranscriptEntry, adapters: ReceiptAdapters): boolean {
  if (!Number.isFinite(entry.at)) return false
  // setup is prepared before the user record is timestamped.
  // Membership is ancestry/file order, with the previous turn as a time floor;
  // no guessed millisecond allowance applies to these native setup types.
  if (nativeSetup(entry)) {
    const preceding = session.filter(e => e.offset < receipt.offset)
    const predecessor = preceding.at(-1)
    const previousReceipt = preceding.map(e => nativeTakeIn(e, adapters)).lastIndexOf(true)
    // untimed shutdown/bookkeeping records have no
    // clock. Only the last finite timestamp in the previous turn sets the floor.
    const previousLast = previousReceipt < 0 ? undefined
      : preceding.slice(previousReceipt).filter(e => Number.isFinite(e.at)).at(-1)
    return nativeChain(session, entry, receipt) !== undefined
      && (!predecessor || entry.offset > predecessor.offset)
      && (!previousLast || entry.at > previousLast.at)
  }
  // Setup can also be serialized after its response was timestamped. Validate
  // its membership, then compare clocks against the nearest non-setup parent.
  // Each setup membership check rejects cycles; no elapsed-time tolerance.
  let parent = nativeParent(session, entry, receipt)
  while (parent && nativeSetup(parent)) {
    if (!nativeTime(session, parent, receipt, adapters)) return false
    parent = nativeParent(session, parent, receipt)
  }
  return entry.at >= receipt.at && (!parent || Number.isFinite(parent.at) && entry.at >= parent.at)
}

function assertAC15Action(block: any) {
  if (block.type === 'tool_use' || block.type === 'server_tool_use') check(block.type === 'tool_use'
    && ['mcp__slack-channel-router__reply', 'ToolSearch'].includes(block.name), 'non-reply tool action observed')
}

function assertAC15EmbeddedActions(value: any): void {
  if (!value || typeof value !== 'object') return
  assertAC15Action(value)
  for (const child of Object.values(value)) assertAC15EmbeddedActions(child)
}

const object = (value: any): boolean => value !== null && typeof value === 'object' && !Array.isArray(value)
const onlyKeys = (value: any, keys: string[]): boolean => object(value) && Object.keys(value).every(k => keys.includes(k))
const exactKeys = (value: any, keys: string[]): boolean => onlyKeys(value, keys) && Object.keys(value).length === keys.length
const plainObject = (value: any): boolean => object(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

// Native 2.1.304 appendRequestReplayRecords writes hash-keyed copies of outgoing
// request messages, not new assistant actions. Accept only understood shapes;
// definitions inside ToolSearch results are references, not tool executions.
function requestEchoContent(content: any, toolResult = false): boolean {
  if (typeof content === 'string') return true
  return Array.isArray(content) && content.every(block => {
    if (!object(block)) return false
    switch (block.type) {
      case 'text': return onlyKeys(block, ['type', 'text']) && typeof block.text === 'string'
      case 'tool_use': return onlyKeys(block, ['type', 'id', 'name', 'input'])
        && typeof block.id === 'string' && block.id.length > 0 && typeof block.name === 'string' && object(block.input)
      case 'tool_result': return onlyKeys(block, ['type', 'tool_use_id', 'content', 'is_error'])
        && typeof block.tool_use_id === 'string' && block.tool_use_id.length > 0
        && (block.is_error === undefined || typeof block.is_error === 'boolean')
        && (block.content === undefined || requestEchoContent(block.content, true))
      case 'tool_reference': return toolResult && onlyKeys(block, ['type', 'tool_name'])
        && typeof block.tool_name === 'string' && block.tool_name.length > 0
      default: return false
    }
  })
}

export function nativeRequestEcho(entry: TranscriptEntry, adapters: ReceiptAdapters): boolean {
  const value = entry.value
  if (value.type !== 'api-request-blob') return false
  const output = value.message?.output_config
  checkNativeRecord(onlyKeys(value, ['type', 'sessionId', 'hash', 'message']) && Object.keys(value).length === 4
    && typeof value.sessionId === 'string' && value.sessionId.length > 0
    && typeof value.hash === 'string' && /^[a-f0-9]{64}$/.test(value.hash)
    && onlyKeys(value.message, ['role', 'content', 'output_config'])
    && Object.keys(value.message).length === (Object.hasOwn(value.message, 'output_config') ? 3 : 2)
    && (!Object.hasOwn(value.message, 'output_config') || onlyKeys(output, ['effort']) && Object.keys(output).length === 1
      && (Object.getPrototypeOf(output) === Object.prototype || Object.getPrototypeOf(output) === null)
      && typeof output.effort === 'string')
    && ['user', 'assistant', 'system'].includes(value.message.role) && requestEchoContent(value.message.content)
    && Number.isNaN(entry.at) && entry.kind === 'other' && entry.uuid === undefined && entry.text === undefined,
  'malformed native request echo', entry)
  const parsed = adapters.parseDeliveryTranscriptRecord('claude', value)
  checkNativeRecord(parsed.kind === 'other' && parsed.uuid === undefined && parsed.text === undefined, 'request echo carries transcript evidence', entry)
  return true
}

function ac15RequestEcho(entry: TranscriptEntry, adapters: ReceiptAdapters): boolean {
  if (entry.value.type !== 'api-request-blob') return false
  // Check actions even in malformed or nested data before considering the
  // time exemption. No hash, role or surrounding text can conceal a tool_use.
  assertAC15EmbeddedActions(entry.value)
  return nativeRequestEcho(entry, adapters)
}

// 2.1.335 writes an untimed {type, tools, sessionId} record when the loaded
// deferred-tool registry changes (shipped writer; see claude-335-tools-used.json).
// Its names are loaded definitions, like ToolSearch tool_reference blocks, not
// executions; actual tool_use blocks stay checked on assistant records. Scan
// embedded actions first, then accept only that exact untimed shape.
export function nativeToolsUsed(entry: TranscriptEntry, adapters: ReceiptAdapters): boolean {
  const value = entry.value
  if (value.type !== 'tools-used') return false
  assertAC15EmbeddedActions(value)
  const tools = value.tools
  checkNativeRecord(onlyKeys(value, ['type', 'tools', 'sessionId']) && Object.keys(value).length === 3
    && typeof value.sessionId === 'string' && value.sessionId.length > 0
    && Array.isArray(tools) && tools.length > 0 && new Set(tools).size === tools.length
    && tools.every((name: unknown) => typeof name === 'string' && name.length > 0)
    && Number.isNaN(entry.at) && entry.kind === 'other' && entry.uuid === undefined && entry.text === undefined,
  'malformed native tools-used record', entry)
  const parsed = adapters.parseDeliveryTranscriptRecord('claude', value)
  checkNativeRecord(parsed.kind === 'other' && parsed.uuid === undefined && parsed.text === undefined, 'tools-used carries transcript evidence', entry)
  return true
}

type SendTranscriptBinding = (send: any, entry: TranscriptEntry) => boolean

// personaTranscripts supplies the audit's candidates, but its directory/session
// sets are not an exact late-path proof. Keep each independent AD reference's
// persona, instance, session and path together; never bind via a delivered row
// or borrow a later part's known path for an earlier pathless send.
export function nativeSendBinding(key: string | undefined, log: readonly string[]): SendTranscriptBinding {
  const paths = new Map<string, Set<string>>()
  const marker = '[slack] delivery-transcript-reference: '
  for (const line of log) {
    const index = line.indexOf(marker)
    if (index < 0 || !key) continue
    const reference = JSON.parse(line.slice(index + marker.length))
    if (reference?.key !== key || reference.instance_id !== `cscb_${key}`
      || typeof reference.session_id !== 'string' || !reference.session_id
      || typeof reference.jsonl_path !== 'string' || !reference.jsonl_path
      || basename(reference.jsonl_path, '.jsonl') !== reference.session_id) continue
    const sessionPaths = paths.get(reference.session_id) ?? new Set<string>()
    sessionPaths.add(reference.jsonl_path)
    paths.set(reference.session_id, sessionPaths)
  }
  return (send, entry) => typeof send.session_id === 'string' && send.session_id.length > 0
    && typeof send.transcript_path === 'string' && entry.value?.sessionId === send.session_id
    && (send.transcript_path === entry.path || paths.get(send.session_id)?.has(entry.path) === true)
}

export function nativeSendWindow(send: any, entry: TranscriptEntry, acceptedAt: number, bound: SendTranscriptBinding): boolean {
  // A known path retains its pre-send EOF, even if AD later references it.
  // For an independently bound late path no pre-send EOF was recorded for
  // that file: use zero plus the send/receipt time floor. A different path's
  // EOF is never transferable. The original EOF must still be well formed.
  return send.kind === 'sent' && !send.unknown_outcome && bound(send, entry)
    && Number.isFinite(send.at) && send.at >= acceptedAt && send.at <= entry.at
    && Number.isSafeInteger(send.transcript_size) && send.transcript_size >= 0
    && Number.isSafeInteger(entry.offset) && entry.offset >= 0
    && (send.transcript_path !== entry.path || send.transcript_size <= entry.offset)
}

/** The durable completion selects its transport, independently of copy attempts. */
export function coveredCanonicalReceipt(delivered: any): boolean {
  return coveredPart([], delivered?.seq, delivered?.part, delivered)
}

function coveredCopyReferences(journal: any[], delivered: any): any[] {
  if (coveredCanonicalReceipt(delivered)) return [delivered]
  // A secondary wake can follow a legacy completion. Validate the recorded
  // covered attempt's own request/session through the shared predicate. This
  // identity projection is not an AD Final or a canonical delivery receipt.
  return journal.filter(r => r.kind === 'submitted' && r.seq === delivered.seq && r.part === delivered.part)
    .map(intent => ({ seq: intent.seq, part: intent.part,
      receipt: { path: 'agent-director:get-delivery', uuid: intent.delivery_request_id }, ad: { session_id: intent.session_id } }))
}

/** An additional exact copy retains binding and time floors after delivery. */
export function coveredCopyReceipt(journal: any[], key: string | undefined, delivered: any, take: TranscriptEntry, text: string, acceptedAt: number): boolean {
  return take.kind === 'covered-take-in' && take.text === text
    && take.value.isSidechain !== true && take.value.isMeta !== true && !take.path.includes('/subagents/')
    && take.value.sessionId === basename(take.path, '.jsonl')
    && Number.isFinite(take.at) && take.at >= acceptedAt
    && typeof key === 'string' && coveredCopyReferences(journal, delivered).some(reference => durableCoveredReceipt(journal, key, reference, take))
}

/** Canonical covered selection ends at this persona's next item acceptance.
 * AD can journal completion before Claude persists the take-in. Identity/text,
 * session and acceptance floors still come from the shared receipt binding. */
export function coveredOwnReceipt(journal: any[], key: string | undefined, delivered: any, take: TranscriptEntry, text: string, acceptedAt: number): boolean {
  if (!coveredCanonicalReceipt(delivered) || !coveredCopyReceipt(journal, key, delivered, take, text, acceptedAt)
    || !Number.isFinite(delivered.at) || delivered.at < acceptedAt) return false
  // Completion must follow its own eligible live request, even when native
  // persistence follows completion. Reuse the send-window/binding constraints;
  // unrelated intents remain only as independent ownership corroboration.
  const completedIntents = journal.filter(r => r.kind !== 'submitted' || r.seq !== delivered.seq || r.part !== delivered.part
    || r.delivery_request_id !== delivered.receipt?.uuid || r.at <= delivered.at)
  if (!coveredSendWindow(completedIntents, key, delivered, take, acceptedAt)) return false
  // The supplied journal belongs to key. Include reminders and compacted
  // acceptances; neither another channel nor history reordering skips an item.
  const next = journal.filter(r => r.kind === 'accepted' && r.seq > delivered.seq).sort((a, b) => a.seq - b.seq)[0]
  return !next || Number.isFinite(next.received_at) && take.at < next.received_at
}

export function coveredSendWindow(journal: any[], key: string | undefined, delivered: any, take: TranscriptEntry, acceptedAt: number): boolean {
  // Covered sends have no native pre-send EOF. Keep the audit's exact
  // pair/session/refusal predicate, with an intent in [acceptance, take-in].
  return typeof key === 'string' && coveredCopyReferences(journal, delivered).some(reference => durableCoveredReceipt(
    journal.filter(r => r.kind !== 'submitted' || r.seq !== reference.seq || r.part !== reference.part
      || r.delivery_request_id !== reference.receipt?.uuid || r.at >= acceptedAt), key, reference, take))
}

// may acknowledge a part, but retrieval or any other action cannot
// supply missing context. Inspect every copy's turn and its late descendants;
// completion/JSON provenance remains the ordinary final-part oracle below.
function assertAC15Exchange(parts: string[], acceptedAt: number, seq: number, journal: any[], own: TranscriptEntry[], adapters: ReceiptAdapters, bound: SendTranscriptBinding, key?: string) {
  const sends = journal.filter(r => r.kind === 'sent' && r.seq === seq && !r.unknown_outcome)
  const takes = receiptTakes(own), coveredCopies = new Set<TranscriptEntry>()
  // Discover copies across all independently owned sessions before using any
  // send evidence. An unbound copy must fail validation, never hide its session.
  const candidateKeys = new Set(takes.filter(e => e.text !== undefined && parts.some(text => e.kind === 'covered-take-in'
    ? e.text === text : adapters.receiptTextMatches(e.text!, text))).map(e => JSON.stringify([e.path, e.offset])))
  const candidates = new Set(own.filter(e => candidateKeys.has(JSON.stringify([e.path, e.offset]))))
  for (const [index, text] of parts.entries()) {
    const part = index + 1, delivered = journal.find(r => r.kind === 'delivered' && r.seq === seq && r.part === part && !r.compact)
    const copies = takes.filter(e => e.kind === 'covered-take-in' && e.text === text)
    let canonicalPath = delivered?.receipt?.path
    if (coveredCanonicalReceipt(delivered)) {
      const canonical = copies.filter(e => coveredOwnReceipt(journal, key, delivered, e, text, acceptedAt))
      check(canonical.length === 1, 'AC15 covered part has no bound copy')
      canonicalPath = canonical[0]!.path
    }
    for (const copy of copies) {
      check(copy.path === canonicalPath && coveredCopyReceipt(journal, key, delivered, copy, text, acceptedAt), 'copy has no exact own covered receipt')
      check(coveredSendWindow(journal, key, delivered, copy, acceptedAt), 'copy has no covered send window')
      const native = own.find(e => e.path === copy.path && e.offset === copy.offset)
      check(native && typeof native.uuid === 'string' && nativeTakeIn(native, adapters), 'copy has no exact own covered receipt')
      coveredCopies.add(native)
    }
  }
  for (const copy of candidates) if (!coveredCopies.has(copy)) {
    check(typeof copy.uuid === 'string' && nativeTakeIn(copy, adapters) && copy.value.uuid === copy.uuid
      && copy.value.isSidechain !== true && copy.value.isMeta !== true && !copy.path.includes('/subagents/')
      && copy.value.sessionId === basename(copy.path, '.jsonl') && Number.isFinite(copy.at) && copy.at >= acceptedAt,
    'copy has no exact own native receipt')
    check(sends.some(r => Number.isSafeInteger(r.part) && r.part > 0 && r.part <= parts.length
      && adapters.receiptTextMatches(copy.text!, parts[r.part - 1]) && nativeSendWindow(r, copy, acceptedAt, bound)),
    'copy has no native send window')
  }
  const sessions = new Map<string, TranscriptEntry[]>()
  for (const entry of own) {
    if (!candidates.has(entry)) continue
    const key = JSON.stringify([entry.path, entry.value.sessionId])
    if (!sessions.has(key)) sessions.set(key, own.filter(e => e.path === entry.path && e.value?.sessionId === entry.value.sessionId
      && e.value.isSidechain !== true && !e.path.includes('/subagents/')).sort((a, b) => a.offset - b.offset))
  }
  for (const session of sessions.values()) {
    const copies = session.filter(e => candidates.has(e))
    if (!copies.length) continue
    const ids = session.map(e => e.value?.uuid).filter(id => typeof id === 'string')
    check(new Set(ids).size === ids.length, 'has ambiguous native UUID')
    for (const copy of copies) {
      const next = session.find(e => e.offset > copy.offset && e.kind === 'take-in' && e.text !== undefined)
      // Queued commands start their own exchange even if their timestamp is
      // earlier than the previous acknowledgement; their send checks apply.
      const linked = (entry: TranscriptEntry) => nativeChain(session, entry, copy) !== undefined
      for (const e of session.filter(e => e.offset > copy.offset && ((!next || e.offset < next.offset) || linked(e)
        || e.value?.type === 'system' && e.value.refusedUserMessageUuid === copy.uuid))) {
        if (nativeInformation(e, adapters)) continue
        if (ac15RequestEcho(e, adapters)) continue
        if (nativeToolsUsed(e, adapters)) continue
        check(!(e.value.type === 'system' && /(?:refusal|fallback|api_error|api_retry)/.test(e.value.subtype ?? '')),
          'exchange has refusal/API failure')
        checkNativeRecord(nativeTime(session, e, copy, adapters), 'exchange has invalid/stale time', e)
        if (e.value.type !== 'assistant') continue
        if (coveredCopies.has(copy)) check(e.value.message?.stop_reason !== 'refusal' && !e.value.isApiErrorMessage && !e.value.error,
          'exchange has refusal/API failure')
        checkNativeRecord(Array.isArray(e.value.message?.content), 'has malformed native assistant content', e)
        for (const block of e.value.message.content) {
          checkNativeRecord(block && typeof block === 'object' && typeof block.type === 'string', 'has malformed native response block', e)
          // Claude's native ToolSearch discovers deferred tool definitions; it
          // does not execute them. Check every subsequent action independently.
          assertAC15Action(block)
        }
      }
    }
  }
}

/** The input `seq` is a scenario ordinal; returned seq is the durable item. */
export function completedAIReadback({ seq: ordinal, expected, journal, own, adapters, model, key, log = [], requireDontAsk = false, onMismatch }: {
  seq: number; expected: any; journal: any[]; own: TranscriptEntry[]; adapters: ReceiptAdapters; model: string
  key?: string; log?: readonly string[]; requireDontAsk?: boolean
  onMismatch?: (record: ReturnType<typeof readbackMismatch> & { responseUuid?: unknown; stopReason?: unknown }) => void
}) {
  check(Number.isSafeInteger(ordinal) && ordinal > 0 && typeof expected?.case === 'string' && safeSelectedModel(model), 'AI readback identity missing')
  const { seq } = workloadItem(journal, ordinal)
  const one = (kind: string, part?: number) => {
    const rows = journal.filter(r => r.kind === kind && r.seq === seq && !r.compact && (part === undefined || r.part === part))
    check(rows.length === 1, 'AI readback has missing/ambiguous ' + kind)
    return rows[0]
  }
  const accepted = one('accepted'), fixed = one('fixed')
  check(Number.isFinite(accepted.received_at) && Array.isArray(fixed.parts) && fixed.parts.length > 0, 'AI readback fixed input missing')
  const bound = nativeSendBinding(key, log)
  const takes = receiptTakes(own)
  let take: TranscriptEntry | undefined
  for (const [index, text] of fixed.parts.entries()) {
    const part = index + 1, delivered = one('delivered', part)
    check(typeof text === 'string' && Number.isFinite(delivered.at), 'AI readback durable part missing')
    if (coveredCanonicalReceipt(delivered)) {
      const matches = takes.filter(e => coveredOwnReceipt(journal, key, delivered, e, text, accepted.received_at))
      check(matches.length === 1, 'AI readback has missing/ambiguous own receipt')
      take = matches[0]!
      check(coveredSendWindow(journal, key, delivered, take, accepted.received_at),
        'AI readback receipt has no covered send window')
      continue
    }
    const matches = own.filter(e => e.path === delivered.receipt?.path && (delivered.receipt.uuid ? e.uuid === delivered.receipt.uuid : e.offset === delivered.receipt?.offset))
    check(matches.length === 1, 'AI readback has missing/ambiguous own receipt')
    take = matches[0]!
    check(take.kind === 'take-in' && typeof take.text === 'string' && adapters.receiptTextMatches(take.text, text)
      && nativeTakeIn(take, adapters) && take.value.isSidechain !== true && take.value.isMeta !== true
      && typeof take.uuid === 'string' && take.value.uuid === take.uuid
      && !take.path.includes('/subagents/') && take.value.sessionId === basename(take.path, '.jsonl')
      && Number.isFinite(take.at) && take.at >= accepted.received_at && delivered.at >= take.at,
    'AI readback has no exact own native receipt')
    check(journal.some(r => r.seq === seq && r.part === part && nativeSendWindow(r, take!, accepted.received_at, bound)),
    'AI readback receipt has no native send window')
  }
  // Both transports can occur among copies, regardless of the canonical
  // receipt. Every recognized wake must bound the native response window.
  own = coveredTakeInView(own)
  take = own.find(e => e.path === take!.path && e.offset === take!.offset)!
  if (expected.case === "AC15") assertAC15Exchange(fixed.parts, accepted.received_at, seq, journal, own, adapters, bound, key)
  // Reassembly answers belong to the final delivered part. Explicit ordinals also
  // preserve earlier DM checks after a later thread and across resume sessions.
  const receipt = take!
  const session = own.filter(e => e.path === receipt.path && e.value?.sessionId === receipt.value.sessionId
    && e.value.isSidechain !== true).sort((a, b) => a.offset - b.offset)
  const ids = new Set<string>()
  for (const e of session) if (typeof e.value.uuid === 'string') {
    check(!ids.has(e.value.uuid), 'AI readback has ambiguous native UUID')
    ids.add(e.value.uuid)
  }
  const next = session.find(e => e.offset > receipt.offset && e.kind === 'take-in' && e.text !== undefined)
  const turn = session.filter(e => e.offset > receipt.offset && (!next || e.offset < next.offset))
  const linked = (entry: TranscriptEntry, target = receipt) => nativeChain(session, entry, target, receipt) !== undefined
  const readbacks: TranscriptEntry[] = []
  const candidates: { text: string; entry: TranscriptEntry }[] = []
  const mismatch = (reason: string): never => {
    if (onMismatch) {
      // Diagnostic errors cannot replace the original failure or create a pass.
      try {
        if (!candidates.length) onMismatch(readbackMismatch(expected, undefined))
        for (const { text, entry } of candidates) onMismatch({ ...readbackMismatch(expected, text),
          responseUuid: diagnosticValue(entry.value.uuid), stopReason: diagnosticValue(entry.value.message?.stop_reason) })
      } catch { /* the unchanged oracle failure still follows */ }
    }
    throw new Error(reason)
  }
  let completion: TranscriptEntry | undefined
  for (const e of turn) {
    check(!(e.value.type === 'system' && /(?:refusal|fallback|api_error|api_retry)/.test(e.value.subtype ?? '')), 'AI readback turn has refusal/API failure')
    if (e.value.type !== 'assistant') continue
    checkNativeRecord(Number.isFinite(e.at) && e.at >= receipt.at, 'AI readback response has invalid/stale time', e)
    const v = e.value, message = v.message
    const chain = nativeChain(session, e, receipt)
    checkNativeRecord(chain && chain.every(record => nativeTime(session, record, receipt, adapters))
      && typeof v.uuid === 'string' && v.isMeta !== true && !v.isApiErrorMessage && !v.error
      && !v.isSynthetic && message?.role === 'assistant' && message.model === model
      && (v.requestedModel === undefined || v.requestedModel === model)
      && Array.isArray(message.content) && message.content.every((b: any) => b && typeof b === 'object' && typeof b.type === 'string')
      && (message.stop_reason === null || message.stop_reason === 'tool_use' || message.stop_reason === 'end_turn'),
    'AI readback has invalid native assistant response', e)
    for (const block of message.content) {
      const text = block.type === 'text' ? block.text : block.type === 'tool_use' && block.name === 'mcp__slack-channel-router__reply' ? block.input?.text : undefined
      if (text === undefined) continue
      checkNativeRecord(typeof text === 'string', 'AI readback has malformed response text', e)
      candidates.push({ text, entry: e })
      let value: any
      try { value = parseReadbackJSON(text) } catch { continue }
      if (value?.case !== expected.case) continue
      if (!Object.keys(expected).every(k => stable(value[k]) === stable(expected[k]))) mismatch('AI read-back field differs')
      readbacks.push(e)
    }
    completion = message.stop_reason === 'end_turn' ? e : undefined
  }
  if (!(completion && readbacks.some(e => e === completion || linked(completion!, e)
    || typeof e.value.message.id === 'string' && e.value.message.id.length > 0 && e.value.message.id === completion!.value.message.id)))
    mismatch('no completed current-turn AI readback for durable receipt')
  if (requireDontAsk) assertAIPermissionMode(own, receipt.path, receipt.value.sessionId)
  return { seq, part: fixed.parts.length, receipt_uuid: receipt.uuid, session_id: receipt.value.sessionId, actual_model: completion!.value.message.model }
}

if (import.meta.main) {
  // real_wait_delivery retries receipt snapshots under its existing bounds.
  const RECEIPTS_PENDING_EXIT = 75
  class ReceiptsPending extends Error {}
  try {
    check(existsSync('/etc/cscb-ci-image'), 'AI readback requires the CI image')
    const [state, key, shim, root, expectedPath, ordinal, permissionCheck] = process.argv.slice(2)
    const adapters = await packedReceiptAdapters(), paths = transcriptFiles(root!)
    const all = readTranscripts(paths, adapters), journal = receiptJournal(state!, key!)
    try {
      auditReceipts({ stateDir: state!, key: key!, shimLog: shim!, transcripts: paths }, all, adapters)
    } catch (error) { throw new ReceiptsPending(error instanceof Error ? error.message : 'receipt audit failed') }
    const log = readFileSync(join(state!, 'server.log'), 'utf8').split('\n')
    const own = personaTranscripts(key!, journal, log, all)
    const expected = JSON.parse(readFileSync(expectedPath!, 'utf8'))
    const result = completedAIReadback({ seq: Number(ordinal), expected,
      journal, own, adapters, key, log, requireDontAsk: permissionCheck === '--require-dont-ask', model: process.env.REAL_AGENT_MODEL_PIN ?? '', onMismatch: record => {
        const line = AI_FAILURE_PREFIX + scrubDiagnosticText(JSON.stringify({ event: 'readback-mismatch',
          agent: 'claude', scenario: 'ai-readback', case: expected.case, ordinal: Number(ordinal),
          seq: workloadItem(journal, Number(ordinal)).seq, trial: process.env.REAL_AGENT_TRIAL, record }))
        reportFailureOnce(join(state!, 'ai-readback-mismatches.json'), line, console.log)
      } })
    console.log('recorded: AI current-turn field comparison ' + JSON.stringify({ criterion: process.env.AI_CRITERION,
      trial: process.env.REAL_AGENT_TRIAL, case: expected.case, ...result }))
  } catch (error) {
    reportNativeShapeFailure(error, process.argv[2], process.env.REAL_AGENT_EVIDENCE_DIR, console.log)
    const pending = error instanceof ReceiptsPending
    console.error((pending ? 'receipts pending: ' : '') + (error instanceof Error ? error.message : 'AI readback unavailable'))
    process.exitCode = pending ? RECEIPTS_PENDING_EXIT : 1
  }
}
