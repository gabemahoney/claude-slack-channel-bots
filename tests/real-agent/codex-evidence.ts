import { receiptExportRefusal, type ReceiptExportSummary } from './codex-delivery-diagnostics.ts'
/** Offline evidence checks for D1. Synthetic controls are never native provenance.
 * Raw rollout objects and the Codex home must remain inside the container. */
import { harnessError } from './codex-failure.ts'
export interface CodexRecord {
  offset: number; end: number; at?: number; type: string; kind: string
  session?: string; turn?: string; model?: string; role?: string; text?: string
  tool?: string; failed?: boolean; completionError?: true
  usage?: { input: number; output: number; cache_read: number; cache_creation: number }
}
export interface CodexRollout {
  session: string; size: number; incomplete: boolean; records: CodexRecord[]
  binding?: { instance: string; path: string }
}
const object = (v: unknown): Record<string, any> | undefined => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : undefined
const safeId = (v: unknown): string | undefined => typeof v === 'string' && /^[A-Za-z0-9._:/-]+$/.test(v) ? v : undefined

/** Allowlist metadata; never project config, headers, auth, cwd or raw objects. */
export function projectCodexRollout(bytes: Buffer, session: string, progress?: (summary: {
  incomplete: boolean; recordCount: number; lastRecordKind: string | null; lastRecordOffset: number | null
}) => void): CodexRollout {
  if (!safeId(session)) throw harnessError('rollout-session-invalid', {}, 'invalid rollout session')
  const records: CodexRecord[] = []
  let offset = 0, owner: string | undefined, incomplete = false
  const publish = () => progress?.({ incomplete, recordCount: records.length,
    lastRecordKind: records.at(-1)?.kind ?? null, lastRecordOffset: records.at(-1)?.offset ?? null })
  publish()
  while (offset < bytes.length) {
    const newline = bytes.indexOf(10, offset)
    if (newline < 0) { incomplete = true; break }
    const end = newline + 1
    let value: any
    try { value = JSON.parse(bytes.subarray(offset, newline).toString('utf8')) } catch { throw harnessError('rollout-record-damaged', { offset }, 'damaged rollout record') }
    const p = object(value.payload), type = typeof value.type === 'string' ? value.type : 'unknown'
    if (type === 'session_meta') {
      const id = safeId(p?.id)
      if (!id || id !== session || owner !== undefined) throw harnessError('rollout-session-ownership-mismatch', {}, 'rollout session ownership mismatch')
      owner = id
    }
    if (owner === undefined) throw harnessError('rollout-session-ownership-missing', {}, 'rollout has no session ownership')
    const at = typeof value.timestamp === 'number' ? value.timestamp : Date.parse(value.timestamp ?? '')
    const r: CodexRecord = { offset, end, type, kind: safeId(p?.type) ?? type }
    if (Number.isFinite(at)) r.at = at
    const turn = safeId(p?.turn_id)
    if (turn) r.turn = turn
    if (type === 'session_meta') r.session = owner
    if (type === 'turn_context') r.model = safeId(p?.model)
    if (/refusal|classifier|fallback|error|abort/i.test(r.kind)) r.failed = true
    // Serving turns can succeed without prose. Preserve only the error's
    // presence, separately from the failure kinds used by the read-back oracle.
    if (type === 'event_msg' && p?.type === 'task_complete' && p.error != null) r.completionError = true
    if (type === 'response_item' && /(?:_call|tool_use)$/.test(r.kind)) r.tool = safeId(p?.name) ?? r.kind
    if (Array.isArray(p?.content) && p.content.some((b: any) => /^(?:tool_use|server_tool_use)$/.test(b?.type ?? ''))) r.tool = 'tool_use'
    if (Array.isArray(p?.content) && p.content.some((b: any) => b?.type === 'refusal')) r.failed = true
    if (type === 'response_item' && p?.type === 'message' && ['user', 'assistant'].includes(p.role)) {
      r.role = p.role
      const blockType = p.role === 'user' ? 'input_text' : 'output_text'
      if (Array.isArray(p.content) && p.content.length && p.content.every((b: any) => b?.type === blockType && typeof b.text === 'string')) r.text = p.content.map((b: any) => b.text).join('')
    }
    if (type === 'event_msg' && p?.type === 'token_count') {
      const u = object(p.info?.total_token_usage)
      if (u && ['input_tokens', 'output_tokens', 'cached_input_tokens'].every(k => Number.isSafeInteger(u[k]) && u[k] >= 0)) {
        r.usage = { input: u.input_tokens, output: u.output_tokens, cache_read: u.cached_input_tokens, cache_creation: 0 }
      }
    }
    records.push(r); offset = end
    publish()
  }
  publish()
  if (owner !== session) throw harnessError('rollout-session-ownership-absent-at-eof', {}, 'rollout has no session ownership')
  return { session, size: bytes.length, incomplete, records }
}

export interface CodexWindow { session: string; offset: number; sentAt: number; text: string; model: string }

/** Independently require own post-send take-in, pinned turn context, assistant
 * output and native turn completion. A receipt alone is never a completed turn. */
export function completedCodexTurn(rollout: CodexRollout, window: CodexWindow) {
  if (rollout.session !== window.session || rollout.incomplete || !Number.isSafeInteger(window.offset) || window.offset < 0 || window.offset > rollout.size || !Number.isFinite(window.sentAt)) throw new Error('invalid completion evidence window')
  const after = rollout.records.filter(r => r.offset >= window.offset)
  const receiptIndex = after.findIndex(r => r.type === 'response_item' && r.role === 'user' && r.text === window.text && r.at !== undefined && r.at >= window.sentAt)
  if (receiptIndex < 0) throw new Error('no exact post-send user take-in')
  const receipt = after[receiptIndex]!
  const previousStart = after.slice(0, receiptIndex).map(r => r.type === 'event_msg' && r.kind === 'task_started').lastIndexOf(true)
  const nextReceipt = after.findIndex((r, i) => i > receiptIndex && r.type === 'response_item' && r.role === 'user')
  const nextStart = after.findIndex((r, i) => i > receiptIndex && r.type === 'event_msg' && r.kind === 'task_started')
  const end = Math.min(...[nextReceipt, nextStart, after.length].filter(i => i >= 0))
  const turn = after.slice(previousStart >= 0 ? previousStart : 0, end)
  const starts = turn.filter(r => r.type === 'event_msg' && r.kind === 'task_started')
  if (starts.length !== 1 || !starts[0]!.turn || starts[0]!.at === undefined || starts[0]!.at! < window.sentAt) throw new Error('native turn start identity missing')
  const contexts = turn.filter(r => r.type === 'turn_context')
  if (!contexts.length || contexts.some(r => r.model !== window.model || r.at === undefined || r.at < window.sentAt)) throw new Error('missing or mismatched rollout model')
  const assistant = turn.filter(r => r.offset > receipt.offset && r.type === 'response_item' && r.role === 'assistant' && r.text !== undefined)
  if (!assistant.length || assistant.some(r => r.at === undefined || r.at < window.sentAt)) throw new Error('no current native assistant output')
  const completion = turn.find(r => r.type === 'event_msg' && r.kind === 'task_complete' && r.offset > assistant.at(-1)!.offset && r.at !== undefined && r.at >= assistant.at(-1)!.at!)
  if (!completion || completion.at! > window.sentAt + 180000) throw new Error('native turn incomplete within bound')
  const ids = [...starts, ...contexts, ...assistant, completion].flatMap(r => r.turn ? [r.turn] : [])
  if (!completion.turn || new Set(ids).size !== 1) throw new Error('native turn identity mismatch')
  if (turn.some(r => r.failed || r.type === 'event_msg' && ['error', 'turn_aborted'].includes(r.kind))) throw new Error('native turn failed')
  return { receipt, completion, send: { session: window.session, at: window.sentAt, offset: window.offset }, model: window.model, answer: assistant.map(r => r.text).join(''),
    tokens: turn.filter(r => r.usage && r.offset > receipt.offset && r.offset <= completion.offset).at(-1)?.usage }
}

/** A terminal marker establishes failure finality, never acceptance. Bind it to
 * the exact post-send receipt and its own started turn, stopping at the next
 * input/start. Unlabelled markers belong only to that bounded interval and
 * cannot supply the identity required for successful completion. */
function terminalCodexTurn(rollout: CodexRollout, window: CodexWindow) {
  if (rollout.session !== window.session || !Number.isSafeInteger(window.offset) || window.offset < 0 || window.offset > rollout.size || !Number.isFinite(window.sentAt)) return
  const after = rollout.records.filter(r => r.offset >= window.offset)
  const receiptIndex = after.findIndex(r => r.type === 'response_item' && r.role === 'user' && r.text === window.text && r.at !== undefined && r.at >= window.sentAt)
  if (receiptIndex < 0) return
  const startIndex = after.slice(0, receiptIndex).map(r => r.type === 'event_msg' && r.kind === 'task_started').lastIndexOf(true)
  const start = after[startIndex]
  if (!start?.turn || start.at === undefined || start.at < window.sentAt) return
  const next = after.findIndex((r, i) => i > receiptIndex && (r.type === 'response_item' && r.role === 'user' || r.type === 'event_msg' && r.kind === 'task_started'))
  const turn = after.slice(startIndex, next < 0 ? undefined : next)
  const terminal = turn.some(r => r.offset > after[receiptIndex]!.offset && r.type === 'event_msg'
    && ['task_complete', 'error', 'turn_aborted'].includes(r.kind) && (r.turn === undefined || r.turn === start.turn))
  return terminal ? turn : undefined
}

/** Undefined means pending. Every established terminal rejection is fatal;
 * successful evidence still passes every assertion in completedCodexTurn. */
export function observeCodexTurn(rollout: CodexRollout, window: CodexWindow) {
  // The next read may finish the trailing JSONL append. Even an earlier own
  // terminal marker cannot make this partial snapshot final evidence.
  if (rollout.incomplete) return
  try { return completedCodexTurn(rollout, window) }
  catch {
    const turn = terminalCodexTurn(rollout, window)
    if (!turn) return
    const modelMismatch = turn.some(r => r.type === 'turn_context' && r.model !== undefined && r.model !== window.model)
    const failed = turn.some(r => r.failed)
    throw Object.assign(new Error('native terminal turn rejected'), {
      reason: modelMismatch ? 'model-mismatch' : failed ? 'native-turn-failed' : 'native-turn-invalid',
      fields: [modelMismatch ? 'model' : failed ? 'turn' : 'completion'],
    })
  }
}

export function safeCodexEvents(rollout: CodexRollout) {
  return rollout.records.map(({ offset, end, at, type, kind, session, turn, model, role, usage }) => ({ offset, end, at, type, kind, session, turn, model, role, usage }))
}

/** Bind only after genuine input publishes the authoritative session/path.
 * A later observation may neither change a case's identity nor reuse another
 * case's conversation. The caller owns the history; importing does no I/O. */
export function bindCodexConversation(history: ReadonlyMap<string, CodexRollout>, data: CodexRollout, instance: string, path: string): CodexRollout {
  if (!instance || !path || !data.session) throw new Error('Codex conversation identity unavailable')
  for (const prior of history.values()) {
    if (!prior.binding) continue
    if (prior.binding.instance === instance) {
      if (prior.session !== data.session || prior.binding.path !== path) throw new Error('Codex conversation identity changed')
    } else if (prior.session === data.session || prior.binding.path === path) throw new Error('Codex conversation reused across cases')
  }
  return { ...data, binding: { instance, path } }
}

export const CODEX_CAPTURE_MAX_BYTES = 128 * 1024
export const CODEX_CAPTURE_TRANSFORMATIONS = [
  'Keep original type, timestamp, payload envelope, role, content representation and text-block boundaries.',
  'Keep text only when the complete content equals an independently supplied synthetic input with an actual own-instance shim send.',
  'Require one content or message representation; validate it once and emit that same representation. Refuse ambiguous or malformed message shapes.',
  'Replace session, turn and other identity values with stable local placeholders; preserve presence and null.',
  'Allow envelope type/timestamp/payload; payload type/role/content or message; text-block type/text; optional id/uuid/session_id/turn_id at each level. Omit every other key.',
  'Allow response_item/event_msg and message/user_message; roles user/assistant/developer/system; block types input_text/output_text/text. Do not normalize text or timestamps.',
  'Retain session_meta only as a minimal negative control with its id replaced; do not retain other unrelated records.',
] as const
export interface CodexCaptureInput { text: string; sentAt: number }

/** Parse actual native bytes independently of both production receipt parsing
 * and projectCodexRollout. Output is a safe projection, never reconstructed
 * from the flattened observer. No raw bytes, arbitrary error text or private
 * identity values escape this function, including on malformed input. */
export function projectCodexReceiptCapture(bytes: Buffer, session: string, inputs: readonly CodexCaptureInput[], observedAt: number,
  onSummary?: (summary: ReceiptExportSummary) => void, onUserReceipt?: (text: string, at: number) => void) {
  const matched = new Set<number>(), exactMatches = inputs.length <= 128 ? inputs.map(() => 0) : []
  let complete = false
  const summary = (): ReceiptExportSummary => ({ sentInputs: inputs.length, matchedInputs: matched.size,
    unmatchedInputs: inputs.length - matched.size, exactMatches: [...exactMatches], complete })
  const refuse: (reason?: Parameters<typeof receiptExportRefusal>[0]) => never = (reason = 'invalid-shape') => {
    const counts = summary(); onSummary?.(counts); throw receiptExportRefusal(reason, counts)
  }
  if (!inputs.length) refuse('no-sent-inputs')
  if (!safeId(session) || !Number.isSafeInteger(observedAt) || observedAt < 0 || bytes.length > 32 * 1024 * 1024
    || !inputs.length || inputs.length > 128 || inputs.some(input => typeof input.text !== 'string' || !input.text.length
      || Buffer.byteLength(input.text) > 16384 || !Number.isFinite(input.sentAt) || input.sentAt < 0 || input.sentAt > observedAt)) refuse()
  const identities = new Map<string, string>([[session, 'capture-session']])
  const identity = (value: unknown, name: string) => {
    if (value === null) return null
    if (typeof value !== 'string' || !value.length || value.length > 512) return refuse()
    if (name === 'session_id' && value !== session) return refuse('binding-mismatch')
    if (!identities.has(value)) identities.set(value, `capture-id-${identities.size}`)
    return identities.get(value)!
  }
  const ids = (from: Record<string, any>, to: Record<string, any>) => {
    for (const key of ['id', 'uuid', 'session_id', 'turn_id']) if (Object.hasOwn(from, key)) to[key] = identity(from[key], key)
  }
  const records: { offset: number; end: number; input: number | null; record: Record<string, any> }[] = []
  let offset = 0, count = 0, owner = false, outputBytes = 0
  while (offset < bytes.length) {
    const newline = bytes.indexOf(10, offset)
    if (newline < 0 || newline - offset > 1024 * 1024 || ++count > 100000) refuse()
    let value: Record<string, any> | undefined
    try { value = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, newline)))) }
    catch { refuse() }
    if (!value) refuse()
    const p = object(value.payload), end = newline + 1
    if (!p) { if (!owner) refuse(); offset = end; continue }
    const at = typeof value.timestamp === 'number' ? value.timestamp : typeof value.timestamp === 'string' ? Date.parse(value.timestamp) : NaN
    let projected: Record<string, any> | undefined, input: number | null = null
    const timestampSafe = typeof value.timestamp === 'number' && Number.isSafeInteger(value.timestamp) && value.timestamp >= 0
      || typeof value.timestamp === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value.timestamp)
    if (value.type === 'session_meta') {
      if (p.id !== session) refuse('binding-mismatch')
      if (owner || !timestampSafe || !Number.isFinite(at) || at > observedAt) refuse()
      owner = true
      projected = { type: value.type, timestamp: value.timestamp, payload: { id: 'capture-session' } }
    } else {
      if (!owner) refuse()
      const hasContent = Object.hasOwn(p, 'content'), hasMessage = Object.hasOwn(p, 'message')
      if (hasContent && hasMessage) refuse('ambiguous-match')
      // Select once: a fallback field must never authorize a different value
      // at emission. Parsed JSON has no getters or subsequent mutations.
      const selected = hasContent ? { field: 'content', value: p.content }
        : hasMessage ? { field: 'message', value: p.message } : undefined
      let text: string | undefined
      if (selected) {
        if (typeof selected.value === 'string') text = selected.value
        else if (selected.field === 'content' && Array.isArray(selected.value) && selected.value.length
          && selected.value.every(block => object(block) && typeof block.text === 'string')) text = selected.value.map(block => block.text).join('')
        else if (['message', 'user_message'].includes(p.type)) refuse()
      }
      // Diagnostic receipt counts use the profile's input_text shape, without
      // changing the independent exporter's historical matching predicates.
      const inputBlocks = Array.isArray(p.content) ? p.content.filter(block => object(block)?.type === 'input_text' && typeof block.text === 'string') : []
      const receiptText = typeof p.content === 'string' ? p.content : inputBlocks.length ? inputBlocks.map(block => block.text).join('') : undefined
      if (value.type === 'response_item' && p.type === 'message' && p.role === 'user' && receiptText !== undefined
        && Number.isFinite(at) && at <= observedAt) {
        onUserReceipt?.(receiptText, at)
        const receiptIndex = inputs.findIndex(candidate => candidate.text === receiptText && at >= candidate.sentAt)
        if (receiptIndex >= 0) exactMatches[receiptIndex]!++
      }
      const index = inputs.findIndex(candidate => candidate.text === text && Number.isFinite(at) && at >= candidate.sentAt && at <= observedAt)
      if (index >= 0) {
        // Refuse an unreviewed matched shape instead of inventing a native
        // envelope or retaining an arbitrary discriminator from private data.
        if (!timestampSafe || !['response_item', 'event_msg'].includes(value.type) || !['message', 'user_message'].includes(p.type)) refuse()
        const payload: Record<string, any> = { type: p.type }
        if (Object.hasOwn(p, 'role')) {
          if (!['user', 'assistant', 'developer', 'system'].includes(p.role)) refuse()
          payload.role = p.role
        }
        if (typeof selected!.value === 'string') payload[selected!.field] = selected!.value
        else payload[selected!.field] = selected!.value.map((block: Record<string, any>) => {
          if (!['input_text', 'output_text', 'text'].includes(block.type)) return refuse()
          const b: Record<string, any> = { type: block.type, text: block.text }
          ids(block, b)
          return b
        })
        ids(p, payload)
        projected = { type: value.type, timestamp: value.timestamp, payload }
        ids(value, projected)
        input = index
        if (value.type === 'response_item' && p.role === 'user' || value.type === 'event_msg' && p.type === 'user_message') matched.add(index)
      }
    }
    if (projected) {
      const record = { offset, end, input, record: projected }
      outputBytes += Buffer.byteLength(JSON.stringify(record)) + 1
      if (outputBytes > CODEX_CAPTURE_MAX_BYTES || records.length >= 512) refuse()
      records.push(record)
    }
    offset = end
  }
  if (!owner) refuse()
  complete = true
  if (matched.size !== inputs.length) refuse('unmatched-input')
  onSummary?.(summary())
  return { version: 1, session: 'capture-session', observedAt, size: bytes.length,
    windows: inputs.map(({ sentAt }, input) => ({ input, sentAt })), transformations: CODEX_CAPTURE_TRANSFORMATIONS, records }
}

/** Test 78 adds an independently observed dispatch EOF and a closed source
 * window. Keep the historical v1 transformation and its provenance unchanged.
 * This is observation only: no receipt parser or completed-turn oracle runs. */
export function projectBoundedCodexReceiptCapture(bytes: Buffer, session: string,
    input: CodexCaptureInput & { offset: number; until: number }, observedAt: number) {
  const refuse = () => { throw new Error('Codex bounded receipt capture unavailable or invalid') }
  if (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > bytes.length
      || input.offset > 0 && bytes[input.offset - 1] !== 10
      || !Number.isSafeInteger(input.until) || input.until < input.sentAt || input.until > observedAt) refuse()
  const projection = projectCodexReceiptCapture(bytes, session, [input], observedAt)
  const records = projection.records.filter(r => {
    if (r.input === null) return true
    const at = typeof r.record.timestamp === 'number' ? r.record.timestamp : Date.parse(r.record.timestamp)
    return r.offset >= input.offset && at <= input.until
  })
  if (!records.some(r => r.input === 0 && (r.record.type === 'response_item' && r.record.payload.role === 'user'
      || r.record.type === 'event_msg' && r.record.payload.type === 'user_message'))) refuse()
  return { ...projection, version: 2, windows: [{ input: 0, sentAt: input.sentAt, offset: input.offset, until: input.until }],
    transformations: [...CODEX_CAPTURE_TRANSFORMATIONS,
      'Keep only matching native envelopes at or after the independently observed dispatch EOF and within its closed source-time window.'], records }
}
