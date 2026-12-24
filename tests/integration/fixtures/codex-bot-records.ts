/** Test 78 acceptance oracles. Importing performs no I/O or native calls.
 * Inputs remain private; return values/errors contain only fixed labels/counts. */
import { isDeepStrictEqual } from 'node:util'
import { accessSync, lstatSync, appendFileSync, closeSync, constants, fstatSync, openSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { projectCodexRollout, projectBoundedCodexReceiptCapture, type CodexRollout, type CodexWindow } from '../../real-agent/codex-evidence.ts'
import { MAX_ROLLOUT_BYTES } from '../../real-agent/codex-failure.ts'
import { CODEX_NATIVE, type verifyCodexInstall } from '../../real-agent/codex-guards.ts'
import { BOT_LEGS, BOT_EVIDENCE_FAILURE_REASONS, BOT_UNKNOWN_REASON, BOT_OUTPUT_COUNT_MAX, BOT_OUTPUT_OVER_LIMIT, BOT_UNMATCHED_OUTPUT_MAX,
  type BotLeg, type BotOutputPopulation, type BotUnmatchedOutput } from '../../real-agent/codex-bot-catalogue.ts'
export { BOT_LEGS, BOT_EVIDENCE_FAILURE_REASONS, BOT_UNKNOWN_REASON, type BotLeg } from '../../real-agent/codex-bot-catalogue.ts'

export function requireEvidence(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason)
}
export type ParseReceipt = (value: unknown) => { kind: string; text?: string; uuid?: string }
export interface NativeBinding { instance: string; session: string; path: string; bytes: Buffer }
export interface NativeTake { session: string; path: string; offset: number; at: number; uuid?: string; text: string }

/** Read only the supported interactive launch grammar. AD appends paired -c
 * hook settings and readiness options after CSCB's self-contained options. */
export function verifyLaunchArguments(args: readonly string[], key: string) {
  const resume = args[0] === 'resume'
  if (resume) requireEvidence(/^[A-Za-z0-9_-]+$/.test(args[1] ?? ''), 'resume-session-missing')
  const options = args.slice(resume ? 2 : 0)
  requireEvidence(options.length > 0, 'launch-options-missing')
  for (let i = 0; i < options.length; i++) {
    const option = options[i]
    if (/^--(?:config|disable|model)=.+/s.test(option)) continue
    if (['--no-daemon', '--no-alt-screen', '--dangerously-bypass-hook-trust'].includes(option)) continue
    if (option === '-c' && /^[A-Za-z_][\w.]*=.+/s.test(options[i + 1] ?? '')) { i++; continue }
    if (option === '--enable' && options[i + 1] === 'write_stdin_approval') { i++; continue }
    throw new Error('unexpected-native-launch-argument')
  }
  requireEvidence(options.some(arg => arg.includes('.tools.reply.approval_mode="approve"'))
    && options.some(arg => arg.includes('X-CSCB-Persona') && arg.includes(`"${key}"`)), 'native-policy-missing')
  return { resume }
}

// AD 0.21.2 codexgoals.go:113-149 emits canonical pairs (codexargs.go:24).
// This grammar is separate from the unchanged interactive launch grammar.
export function verifyBotGoalHelperArguments(args: readonly string[]) {
  const refuse = () => requireEvidence(false, 'unexpected-native-launch-argument')
  if (args[0] !== '--strict-config' || args.slice(-3).join('\0') !== '--enable\0goals\0app-server') refuse()
  for (let i = 1; i < args.length - 3; i += 2) {
    const option = args[i], value = args[i + 1]
    if (i + 1 >= args.length - 3 || typeof value !== 'string') refuse()
    if (option === '--config') {
      const separator = value.indexOf('=')
      if (separator <= 0 || separator === value.length - 1) refuse()
    } else if (option === '--enable' || option === '--disable') {
      if (!value || value === 'goals') refuse()
    } else refuse()
  }
}
export const BOT_GOAL_HELPER_FILE = 'bot-goal-helper.jsonl'
export const BOT_GOAL_HELPER_OUTCOMES = ['helper-accepted', 'rejected-grammar', 'rejected-guard'] as const
export type BotGoalHelperOutcome = typeof BOT_GOAL_HELPER_OUTCOMES[number]
export type BotGoalHelperRow = { outcome: BotGoalHelperOutcome; at: number; instance: 'cscb_codex78' }
export function botGoalHelperJournal(text: string): BotGoalHelperRow[] {
  const rows: BotGoalHelperRow[] = []
  requireEvidence(Buffer.byteLength(text) <= 131072 && (!text || text.endsWith('\n')), 'private-evidence-required')
  for (const line of text.split('\n').filter(Boolean)) {
    let value: any
    try { value = JSON.parse(line) } catch { throw new Error('private-evidence-required') }
    requireEvidence(value && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).sort().join(',') === 'at,instance,outcome'
      && BOT_GOAL_HELPER_OUTCOMES.some(outcome => outcome === value.outcome)
      && Number.isSafeInteger(value.at) && value.at > 0 && value.instance === 'cscb_codex78', 'private-evidence-required')
    rows.push({ outcome: value.outcome, at: value.at, instance: 'cscb_codex78' })
  }
  return rows
}
export function recordBotGoalHelper(root: string | undefined, outcome: BotGoalHelperOutcome, at: number) {
  try {
    requireEvidence(typeof root === 'string' && root.startsWith('/') && realpathSync(root) === root, 'private-evidence-required')
    const directory = lstatSync(root)
    requireEvidence(directory.isDirectory() && directory.uid === process.getuid!() && (directory.mode & 0o777) === 0o700, 'private-evidence-required')
    const text = JSON.stringify({ outcome, at, instance: 'cscb_codex78' }) + '\n'
    botGoalHelperJournal(text)
    const fd = openSync(join(root, BOT_GOAL_HELPER_FILE), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
    try {
      const file = fstatSync(fd)
      requireEvidence(file.isFile() && file.nlink === 1 && file.uid === process.getuid!() && (file.mode & 0o777) === 0o600 && file.size + Buffer.byteLength(text) <= 131072, 'private-evidence-required')
      appendFileSync(fd, text)
    } finally { closeSync(fd) }
  } catch { throw new Error('private-evidence-required') }
}
export async function selectBotGoalHelper(args: readonly string[], io: {
  image: boolean; env: Record<string, string | undefined>; containment(): void
  verify(): string | Promise<string>; record(outcome: BotGoalHelperOutcome): void
}) {
  let outcome: BotGoalHelperOutcome = 'rejected-guard'
  try {
    const { SCENARIO_ROOT: root, HOME: home, CODEX_HOME: codexHome } = io.env
    requireEvidence(io.image && !!root && !!home && home.startsWith(root + '/') && codexHome === home + '/.codex', 'private-evidence-required')
    io.containment()
    outcome = 'rejected-grammar'
    verifyBotGoalHelperArguments(args)
    outcome = 'rejected-guard'
    const native = await io.verify()
    requireEvidence(native === CODEX_NATIVE, 'private-evidence-required')
    outcome = 'helper-accepted'
    return native
  } catch { throw new Error(outcome === 'rejected-grammar' ? 'unexpected-native-launch-argument' : 'private-evidence-required') }
  finally { io.record(outcome) }
}
export function verifyBotGoalHelperWindow(rows: readonly BotGoalHelperRow[], launches: readonly any[], since: number, until: number, state: string) {
  const events = botGoalHelperJournal(rows.map(row => JSON.stringify(row) + '\n').join(''))
  const resumes = launches.filter(row => row.instance === 'cscb_codex78' && row.resume === true)
  requireEvidence(state === 'waiting' && Number.isSafeInteger(since) && Number.isSafeInteger(until) && since <= until
    && events.length === resumes.length && events.every(row => row.outcome === 'helper-accepted' && row.at >= since && row.at <= until)
    && resumes.every((launch, index) => Number.isSafeInteger(launch.at) && launch.at >= since && launch.at <= until
      && events[index].at <= launch.at && (index === 0 || events[index].at > resumes[index - 1].at)), 'transition-resume-missing')
}

export const BOT_COMPLETION_MS = 180_000

/** Serving turns can end after a Slack tool result without terminal prose.
 * Require the own started/context/receipt/completion chain and real usage;
 * never manufacture an assistant answer to fit the D1 readback oracle. */
export function completedServingTurn(rollout: CodexRollout, window: CodexWindow) {
  requireEvidence(rollout.session === window.session && !rollout.incomplete && Number.isSafeInteger(window.offset)
    && window.offset >= 0 && window.offset <= rollout.size && Number.isFinite(window.sentAt), 'completion-window-invalid')
  const after = rollout.records.filter(r => r.offset >= window.offset)
  const index = after.findIndex(r => r.type === 'response_item' && r.role === 'user' && r.text === window.text && r.at! >= window.sentAt)
  requireEvidence(index >= 0, 'completion-input-missing')
  const receipt = after[index]
  const startIndex = after.slice(0, index).map(r => r.type === 'event_msg' && r.kind === 'task_started').lastIndexOf(true)
  requireEvidence(startIndex >= 0, 'completion-start-missing')
  const next = after.findIndex((r, i) => i > index && (r.role === 'user' || r.kind === 'task_started'))
  const turn = after.slice(startIndex, next < 0 ? undefined : next), start = turn[0]
  const contexts = turn.filter(r => r.type === 'turn_context')
  const completed = turn.filter(r => r.type === 'event_msg' && r.kind === 'task_complete')
  requireEvidence(start.turn && start.at! >= window.sentAt && contexts.length > 0 && contexts.every(r => r.model === window.model && r.at! >= window.sentAt)
    && completed.length === 1 && !completed[0].completionError && completed[0].turn === start.turn && completed[0].offset > receipt.offset
    && completed[0].at! >= receipt.at! && completed[0].at! <= window.sentAt + BOT_COMPLETION_MS
    && turn.every(r => r.turn === undefined || r.turn === start.turn) && !turn.some(r => r.failed), 'completion-chain-invalid')
  const terminal = turn.filter(r => r.offset > receipt.offset && r.offset < completed[0].offset)
  requireEvidence(terminal.every(r => Number.isFinite(r.at) && r.at! >= receipt.at! && r.at! <= completed[0].at!), 'completion-time-invalid')
  requireEvidence(terminal.some(r => r.role === 'assistant' || r.kind === 'function_call_output' || r.kind === 'custom_tool_call_output'), 'completion-output-missing')
  const usage = terminal.filter(r => r.usage).at(-1)?.usage
  requireEvidence(usage && usage.input > 0 && usage.output > 0, 'completion-usage-missing')
  return { receipt, completion: completed[0], answer: terminal.filter(r => r.role === 'assistant').map(r => r.text ?? '').join('') }
}

export function nativeRecords(binding: NativeBinding, parse: ParseReceipt) {
  let rollout: ReturnType<typeof projectCodexRollout>
  try { rollout = projectCodexRollout(binding.bytes, binding.session) } catch { throw new Error('native-ownership-invalid') }
  requireEvidence(!rollout.incomplete, 'native-record-incomplete')
  const takes: NativeTake[] = []
  const raw: { offset: number; at: number; value: any }[] = []
  let offset = 0
  for (const line of binding.bytes.toString('utf8').split('\n').slice(0, -1)) {
    let value: any
    try { value = JSON.parse(line) } catch { throw new Error('native-record-invalid') }
    const at = typeof value.timestamp === 'number' ? value.timestamp : Date.parse(value.timestamp ?? '')
    const result = parse(value)
    if (result.kind === 'take-in') {
      requireEvidence(Number.isFinite(at) && typeof result.text === 'string', 'native-take-invalid')
      takes.push({ session: binding.session, path: binding.path, offset, at, text: result.text!, uuid: result.uuid })
    }
    raw.push({ offset, at, value }); offset += Buffer.byteLength(line) + 1
  }
  return { rollout, takes, raw }
}

/** Match by the original input, even if an earlier leg's acceptance arrives
 * late. Reminders follow that input. The two file turns are independent.
 * Recovery reuses only the server-restart input it explicitly checkpoints. */
export function botCompletionSeqs(journal: readonly any[], inputs: readonly any[], leg: string | undefined, targetTs?: string) {
  requireEvidence(BOT_LEGS.some(name => name === leg), 'unknown-leg')
  const accepted = journal.filter(r => r.kind === 'accepted' && !r.compact)
  const owned = new Set(inputs.filter(i => i.key === 'codex78' && i.accepted && (leg === 'mcp-recovery'
    ? i.leg === 'restart-server' && i.ts === targetTs
    : i.leg === leg && (leg !== 'files' || !targetTs || i.ts === targetTs))).map(i => i.ts))
  const seqs = new Set<number>()
  for (const item of accepted) {
    if (item.reminder_for !== undefined) continue
    if (item.source === 'slack' ? owned.has(item.ts)
      : leg === 'schedule-interject' && ['cron', 'interject'].includes(item.source)) seqs.add(item.seq)
  }
  for (const item of accepted) if (seqs.has(item.reminder_for)) seqs.add(item.seq)
  return seqs
}

/** Current inputs own their receipt chain and FIFO. Across legs, count only
 * successful typed sends for duplicate detection. The final audit omits the
 * selection and verifies every chain, including reminders, together. */
export function verifyBotReceipts(input: {
  instance: string; journal: readonly any[]; bindings: readonly NativeBinding[]; parse: ParseReceipt; model: string
  sends: readonly { text: string; at: number; instanceId?: string }[]
  completionSeqs?: ReadonlySet<number>
}) {
  const { journal, instance } = input
  const accepted = journal.filter(r => r.kind === 'accepted' && !r.compact).sort((a, b) => a.seq - b.seq)
  requireEvidence(accepted.length > 0 && new Set(accepted.map(r => r.seq)).size === accepted.length, 'accepted-history-invalid')
  requireEvidence(input.bindings.length > 0 && input.bindings.every(b => b.instance === instance && b.session && b.path)
    && new Set(input.bindings.map(b => b.session)).size === input.bindings.length
    && new Set(input.bindings.map(b => b.path)).size === input.bindings.length, 'native-binding-invalid')
  const native = input.bindings.map(b => ({ binding: b, ...nativeRecords(b, input.parse) }))
  let previousAt = -Infinity, previousDelivered = -Infinity, parts = 0
  const used = new Set<string>(), completions: { seq: number; session: string; turn: string; startOffset: number; endOffset: number; at: number; receiptAt: number; text: string }[] = []
  const owned = accepted.filter(item => !input.completionSeqs || input.completionSeqs.has(item.seq))
  const attributed = (text: string, receivedAt: number) =>
    input.sends.filter(s => s.instanceId === instance && s.text === text && s.at >= receivedAt)
  // A historical input may still be queued or have no durable receipt. Its
  // fixed text can nevertheless identify two successful sends, even on a leg
  // with no inputs yet. Refused attempts never enter input.sends.
  for (const item of accepted) {
    const fixed = journal.filter(r => r.kind === 'fixed' && r.seq === item.seq)
    if (input.completionSeqs && !input.completionSeqs.has(item.seq)) {
      for (const row of fixed) if (Array.isArray(row.parts)) {
        for (const text of row.parts) requireEvidence(attributed(text, item.received_at).length <= 1, 'attributed-send-invalid')
      }
      continue
    }
    requireEvidence(Number.isSafeInteger(item.seq) && Number.isFinite(item.received_at), 'acceptance-invalid')
    if (item.reminder_for !== undefined) requireEvidence(item.source === 'interject' && item.sender === 'reply-reminder'
      && accepted.some(other => other.seq === item.reminder_for && other.source === 'slack' && other.seq < item.seq), 'reminder-provenance-invalid')
    requireEvidence(fixed.length === 1 && Array.isArray(fixed[0].parts) && fixed[0].parts.length > 0, 'fixed-parts-missing')
    for (const [index, text] of fixed[0].parts.entries()) {
      const part = index + 1
      const sends = journal.filter(r => r.kind === 'sent' && r.seq === item.seq && r.part === part)
      const delivered = journal.filter(r => r.kind === 'delivered' && r.seq === item.seq && r.part === part)
      requireEvidence(sends.length === 1 && sends[0].send_kind === 'text' && !sends[0].unknown_outcome, 'duplicate-or-uncertain-send')
      requireEvidence(delivered.length === 1, 'durable-receipt-missing-or-duplicate')
      const sent = sends[0], done = delivered[0]
      requireEvidence(Number.isFinite(sent.at) && sent.at >= item.received_at && sent.at >= previousDelivered
        && Number.isFinite(done.at) && done.at >= sent.at, 'typed-fifo-invalid')
      const owner = native.find(n => n.binding.path === done.receipt?.path)
      requireEvidence(owner && typeof sent.session_id === 'string' && typeof sent.transcript_path === 'string'
        && Number.isSafeInteger(sent.transcript_size) && sent.transcript_size >= 0
        && (!sent.session_id || sent.session_id === owner.binding.session)
        && (!sent.transcript_path || sent.transcript_path === owner.binding.path), 'durable-session-mismatch')
      const hits = native.flatMap(n => n.takes).filter(t => t.text === text && t.at >= item.received_at)
      requireEvidence(hits.length === 1, 'native-take-missing-or-duplicate')
      const take = hits[0], identity = `${take.path}:${take.offset}`
      requireEvidence(take.path === done.receipt.path && take.session === owner.binding.session
        && done.receipt.offset === take.offset && (!done.receipt.uuid || done.receipt.uuid === take.uuid)
        && !used.has(identity) && take.offset >= sent.transcript_size
        && take.at >= previousAt && take.at >= sent.at && take.at <= done.at, 'receipt-binding-or-order-invalid')
      const typed = attributed(text, item.received_at)
      requireEvidence(typed.length === 1 && typed[0].at >= previousDelivered && typed[0].at <= take.at, 'attributed-send-invalid')
      used.add(identity); previousAt = take.at; previousDelivered = done.at; parts++
      let complete: ReturnType<typeof completedServingTurn>
      try { complete = completedServingTurn(owner.rollout, { session: owner.binding.session,
        offset: sent.transcript_size ?? 0, sentAt: sent.at, text, model: input.model }) }
      catch { throw new Error('native-completion-invalid') }
      requireEvidence(complete.receipt.offset === take.offset, 'completion-receipt-mismatch')
      completions.push({ seq: item.seq, session: take.session, turn: complete.completion.turn!,
        startOffset: take.offset, endOffset: complete.completion.offset, at: complete.completion.at!, receiptAt: take.at, text: complete.answer })
    }
  }
  return { originals: owned.filter(a => a.reminder_for === undefined).length,
    reminders: owned.filter(a => a.reminder_for !== undefined).length, parts, duplicates: 0, completions }
}

export function verifyCodeModeHost(path: string) {
  try {
    requireEvidence(lstatSync(path).isFile(), 'code-mode-host-unavailable')
    accessSync(path, constants.X_OK)
  } catch { throw new Error('code-mode-host-unavailable') }
}

const router = 'slack-channel-router'
// Codex sanitizes the model-visible namespace but preserves the server name.
const routerNamespace = 'mcp__slack_channel_router'
type ToolRecord = { at: number; value: any }
type NativeTool = { name: string; output: any; arguments: string; at: number; resultAt: number }
type IndexedToolRecord = ToolRecord & { index: number }
type ToolStart = { tool: NativeTool; lower: number; upper: number; times: number[]; indices: number[] }

function nativeInvocation(row: IndexedToolRecord) {
  const p = row.value.payload
  if (row.value.type !== 'event_msg') return
  if (p?.type === 'mcp_tool_call_begin' || p?.type === 'mcp_tool_call_end')
    return { id: p.call_id, call: p.invocation, begin: p.type === 'mcp_tool_call_begin' }
  if (['item_started', 'item_completed'].includes(p?.type) && p.item?.type === 'McpToolCall')
    return { id: p.item.id, call: p.item, begin: p.type === 'item_started' }
}

/** The caller supplies the own receipt/completion offset slice. Do not time-
 * filter an observed lifecycle event out of that population in exact mode. */
function verifyNativeLifecycleRows(rows: readonly IndexedToolRecord[], since: number, until: number,
  owner: { session: string; turn: string }) {
  const starts = new Map<string, IndexedToolRecord>()
  for (const row of rows) {
    const p = row.value.payload, invocation = nativeInvocation(row)
    const response = row.value.type === 'response_item'
      && ['function_call', 'custom_tool_call', 'function_call_output', 'custom_tool_call_output'].includes(p?.type)
    const mcpEvent = typeof p?.type === 'string' && p.type.startsWith('mcp_tool_call_')
    // Recognize the class before admitting its event grammar or envelope.
    const mcpItem = p?.item?.type === 'McpToolCall'
    if (!response && !invocation && !mcpEvent && !mcpItem) continue
    requireEvidence((!(mcpEvent || mcpItem) || invocation) && Number.isFinite(row.at) && row.at >= since && row.at <= until,
      'native-tool-result-invalid')
    for (const fields of [row.value, p]) {
      requireEvidence((fields.turn_id === undefined || fields.turn_id === owner.turn)
        && (fields.thread_id === undefined || fields.thread_id === owner.session)
        && (fields.session_id === undefined || fields.session_id === owner.session), 'native-tool-result-invalid')
    }
    if (!invocation) continue
    const { id, call, begin } = invocation
    // Only legacy begin and completed-item timing are established by the
    // supported captures. An observed item-start variant is not discarded.
    requireEvidence(p.type !== 'item_started' && p.turn_id === owner.turn && (!p.type.startsWith('item_') || p.thread_id === owner.session)
      && typeof id === 'string' && id && call?.server === router && typeof call.tool === 'string'
      && call.arguments && typeof call.arguments === 'object' && !Array.isArray(call.arguments), 'native-tool-result-invalid')
    if (begin) {
      requireEvidence(!starts.has(id), 'native-tool-result-invalid')
      starts.set(id, row)
    }
  }
  return starts
}

function nativeStart(row: IndexedToolRecord, request: IndexedToolRecord, paired: IndexedToolRecord,
  begin: IndexedToolRecord | undefined, nested: boolean): Omit<ToolStart, 'tool'> {
  const p = row.value.payload, q = request.value.payload
  const timing = p.type === 'item_completed' && (p.started_at_ms !== undefined || p.completed_at_ms !== undefined)
  if (timing) requireEvidence(Number.isFinite(p.started_at_ms) && Number.isFinite(p.completed_at_ms)
    && Math.min(request.at, begin?.at ?? request.at) <= p.started_at_ms
    && p.started_at_ms <= p.completed_at_ms && p.completed_at_ms <= row.at,
    'native-tool-result-invalid')
  if (begin) {
    const invocation = nativeInvocation(begin)!.call, call = nativeInvocation(row)!.call
    requireEvidence(begin.index < row.index && begin.at <= row.at && begin.at <= paired.at
      && (!nested || (request.index < begin.index && request.at <= begin.at))
      && invocation.server === call.server && invocation.tool === call.tool
      && isDeepStrictEqual(invocation.arguments, call.arguments), 'native-tool-result-invalid')
    if (timing) requireEvidence(p.started_at_ms <= begin.at && begin.at <= p.completed_at_ms, 'native-tool-result-invalid')
  }
  // A direct request proves invocation even when no begin was persisted.
  // Nested calls need their own begin or native item timing. A sole legacy
  // child can still be ordered against disjoint cells by its enclosing bounds.
  const indices = [...(!nested ? [request.index] : []), ...(begin ? [begin.index] : [])]
  const times = timing ? [p.started_at_ms] : begin ? [Math.min(begin.at, nested ? begin.at : request.at)] : nested ? [] : [request.at]
  requireEvidence(!nested || (!q.namespace && q.name === 'exec'), 'native-tool-result-invalid')
  return { lower: indices.length ? Math.min(...indices) : request.index,
    upper: indices.length ? Math.max(...indices) : row.index, indices, times }
}

/** Every pair must have unambiguous, consistent start evidence. End order
 * and a shared enclosing-cell timestamp never decide nested start order. */
function orderNativeInvocations(calls: readonly ToolStart[]) {
  const before = (a: ToolStart, b: ToolStart) => {
    const directions = new Set<number>()
    if (a.upper < b.lower) directions.add(-1)
    if (b.upper < a.lower) directions.add(1)
    for (const left of a.indices) for (const right of b.indices) directions.add(Math.sign(left - right))
    for (const left of a.times) for (const right of b.times) if (left !== right) directions.add(Math.sign(left - right))
    requireEvidence(directions.size === 1 && !directions.has(0), 'native-tool-result-invalid')
    return [...directions][0]
  }
  const ordered = [...calls].sort(before)
  for (let i = 0; i < ordered.length; i++) for (let j = i + 1; j < ordered.length; j++)
    requireEvidence(before(ordered[i], ordered[j]) === -1, 'native-tool-result-invalid')
  return ordered.map(call => call.tool)
}

/** Codex 0.166.0 persists either a legacy end or a completed MCP item.
 * Only these carry the actual MCP result. A Code Mode cell has its own
 * independent id, so bind its exec-UUID children by turn and enclosing
 * request/output pair. Exact mode closes observed starts and returns proven
 * invocation order; non-strict consumers retain completion order. Never
 * interpret the model's code or printed output. */
export function verifyNativeTools(raw: readonly ToolRecord[], since: number, until: number,
  names: readonly string[], owner: { session: string; turn: string; exact?: boolean }) {
  requireEvidence(Number.isFinite(since) && Number.isFinite(until) && until >= since && owner.turn && owner.session, 'tool-window-invalid')
  const rows = raw.filter(r => owner.exact || (r.at >= since && r.at <= until)).map((r, index) => ({ ...r, index }))
  const starts = owner.exact ? verifyNativeLifecycleRows(rows, since, until, owner) : new Map<string, IndexedToolRecord>()
  const requests = new Map<string, typeof rows[number]>(), results = new Map<string, typeof rows[number]>()
  for (const row of rows) {
    if (row.value.type !== 'response_item') continue
    const p = row.value.payload
    const target = ['custom_tool_call', 'function_call'].includes(p?.type) ? requests
      : ['custom_tool_call_output', 'function_call_output'].includes(p?.type) ? results : undefined
    if (!target) continue
    requireEvidence(typeof p.call_id === 'string' && p.call_id && !target.has(p.call_id), 'native-tool-result-invalid')
    target.set(p.call_id, row)
  }
  const cells = [...requests.values()].filter(r => {
    const q = r.value.payload
    return q.type === 'custom_tool_call' && q.name === 'exec' && !q.namespace
  })
  const outputs: NativeTool[] = [], invocations: ToolStart[] = [], seen = new Set<string>(), usedCells = new Set<string>()
  for (const row of rows) {
    const p = row.value.payload
    if (row.value.type !== 'event_msg') continue
    const legacy = p?.type === 'mcp_tool_call_end'
    const call = legacy ? p.invocation : p?.type === 'item_completed' && p.item?.type === 'McpToolCall' ? p.item : undefined
    if (!call || (!owner.exact && !names.includes(call.tool))) continue
    requireEvidence(!owner.exact || names.includes(call.tool), 'native-tool-result-invalid')
    const id = legacy ? p.call_id : call.id
    requireEvidence(p.turn_id === owner.turn && (legacy || p.thread_id === owner.session)
      && call.server === router && typeof id === 'string' && id.length > 0 && !seen.has(id), 'native-tool-result-invalid')
    seen.add(id)
    const output = legacy ? p.result?.Ok : call.result
    requireEvidence((legacy ? p.result?.Err === undefined : call.status === 'completed' && !call.error)
      && Array.isArray(output?.content) && (output.isError === undefined || output.isError === false)
      && !output.is_error && !output.error && call.arguments && typeof call.arguments === 'object'
      && !Array.isArray(call.arguments), 'native-tool-result-invalid')

    const nested = /^exec-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
    const matches = nested ? cells.filter(c => c.index < row.index && (results.get(c.value.payload.call_id)?.index ?? -1) > row.index)
      : [requests.get(id)]
    const request = matches[0]
    requireEvidence(request && matches.length === 1, 'native-tool-result-missing')
    const q = request.value.payload, paired = results.get(q.call_id)
    requireEvidence(paired && paired.value.payload.type === (nested ? 'custom_tool_call_output' : 'function_call_output')
      && paired.value.payload.success !== false && paired.value.payload.output != null
      && request.index < row.index && row.index < paired.index
      && request.at <= row.at && row.at <= paired.at, 'native-tool-result-missing')
    if (nested) {
      requireEvidence(!requests.has(id) && !results.has(id), 'native-tool-result-invalid')
      usedCells.add(q.call_id)
    } else {
      let args: unknown
      try { args = JSON.parse(q.arguments) } catch { throw new Error('native-tool-result-invalid') }
      requireEvidence(q.type === 'function_call' && q.namespace === routerNamespace && q.name === call.tool
        && isDeepStrictEqual(args, call.arguments), 'native-tool-result-invalid')
    }
    const tool = { name: call.tool, output, arguments: JSON.stringify(call.arguments), at: request.at, resultAt: row.at }
    outputs.push(tool)
    if (owner.exact) invocations.push({ tool, ...nativeStart(row, request, paired, starts.get(id), nested) })
  }
  requireEvidence(names.every(name => outputs.some(o => o.name === name)), 'native-tool-result-missing')
  if (owner.exact) for (const id of results.keys())
    requireEvidence(requests.has(id), 'native-tool-result-invalid')
  if (owner.exact) for (const id of starts.keys())
    requireEvidence(seen.has(id), 'native-tool-result-missing')
  for (const request of requests.values()) {
    const q = request.value.payload
    if (owner.exact) {
      requireEvidence(q.type === 'custom_tool_call' ? q.name === 'exec' && !q.namespace
        : q.namespace === routerNamespace && names.includes(q.name), 'native-tool-result-invalid')
      const paired = results.get(q.call_id)
      requireEvidence(paired && paired.value.payload.type === (q.type === 'custom_tool_call' ? 'custom_tool_call_output' : 'function_call_output')
        && paired.value.payload.output != null && paired.value.payload.success !== false
        && request.index < paired.index && request.at <= paired.at, 'native-tool-result-missing')
      if (q.type === 'custom_tool_call') requireEvidence(usedCells.has(q.call_id), 'native-tool-result-missing')
    }
    if (q.type === 'function_call' && q.namespace === routerNamespace && (owner.exact || names.includes(q.name))) {
      requireEvidence(!owner.exact || names.includes(q.name), 'native-tool-result-invalid')
      requireEvidence(seen.has(q.call_id), 'native-tool-result-missing')
    }
  }
  return owner.exact ? orderNativeInvocations(invocations) : outputs
}

export function verifyReplyEffects(calls: readonly NativeTool[], records: readonly any[], input: {
  label: string; channel: string; thread: string; text: string; since: number
}) {
  const replies = calls.filter(c => c.name === 'reply')
  // The tools exercise explicitly asks for two distinct Slack posts.
  const expected = input.text === 'TOOLS78-DONE' ? [{ ...input, text: 'TOOLS78-FIRST', thread: null }, input] : [input]
  requireEvidence(replies.length === expected.length, 'reply-destination-or-count-invalid')
  return expected.map(target => {
    const matching = replies.filter(c => {
      const args = JSON.parse(c.arguments)
      const destination = target.thread === null
        ? args.reply_in === 'channel' && !Object.hasOwn(args, 'thread_ts')
        : args.reply_in === 'thread' && args.thread_ts === target.thread
      return args.chat_id === target.channel && destination && args.text === target.text
    })
    const post = verifySlackReply(records, target)
    requireEvidence(matching.length === 1 && Date.parse(post.ts) >= matching[0].at
      && Date.parse(post.ts) <= matching[0].resultAt, 'reply-destination-or-count-invalid')
    return post
  }).at(-1)
}

export function verifyToolEffects(operations: readonly any[], outputs: readonly { name: string; output: any }[], channel: string, incomingTs: string) {
  const posts = operations.filter(r => r.method === 'chat.postMessage' && r.channel === channel && r.text === 'TOOLS78-FIRST')
  requireEvidence(posts.length === 1 && typeof posts[0].response_ts === 'string', 'own-post-missing')
  requireEvidence(operations.some(r => r.method === 'chat.update' && r.channel === channel && r.message_ts === posts[0].response_ts
    && r.text === 'TOOLS78-EDITED'), 'edit-effect-missing')
  requireEvidence(operations.some(r => r.method === 'reactions.add' && r.channel === channel && r.name === 'white_check_mark'
    && r.timestamp === incomingTs), 'native-reaction-effect-missing')
  requireEvidence(operations.some(r => r.method === 'conversations.history' && r.channel === channel), 'history-request-missing')
  // The existing opt-in history fixture records posts, not subsequent edits.
  const histories = outputs.filter(r => r.name === 'fetch_messages').flatMap(r => r.output.content).filter(r => r.type === 'text')
  requireEvidence(histories.some(r => {
    try {
      const messages = JSON.parse(r.text)
      return Array.isArray(messages) && messages.some(m => m.ts === posts[0].response_ts && m.text === 'TOOLS78-FIRST')
    } catch { return false }
  }), 'history-content-missing')
}

export function verifyLongInstruction(bytes: Buffer, signature: string) {
  const marker = Buffer.from(signature), offset = bytes.indexOf(marker)
  requireEvidence(signature.length > 8 && bytes.length < 131072 && offset > 16384
    && bytes.indexOf(marker, offset + marker.length) === -1, 'long-prompt-tail-missing')
}

export interface ExpectedSlackOutput {
  method: 'chat.postMessage' | 'files.completeUploadExternal'
  label: string; channel: string; thread: string | null; since: number; until: number
  text?: string; fileIds?: readonly string[]
  startupFact?: boolean
  startupKind?: 'jsonl-non-persistent'
  startupAgent?: 'codex' | 'claude'
}

/** The class is the startup record envelope, not a Slack-body heuristic.
 * The root attribute is compared with the configured Agent Folder only. */
export function startupStorageOutputs(log: string, personas: readonly {
  label: string; channel: string; root: string; text?: string
}[], window: { since: number; until: number }): ExpectedSlackOutput[] {
  const facts: { root: string; at: number }[] = []
  for (const line of log.split('\n')) {
    const record = /^\[([^\]]+)\] \[jsonl-non-persistent\] /.exec(line)
    if (!record) continue
    const root = /(?:^| )root=("(?:[^"\\]|\\.)*")$/.exec(line)
    try { if (root) facts.push({ root: JSON.parse(root[1]!), at: Date.parse(record[1]!) }) } catch { /* Invalid fact never registers a warning. */ }
  }
  return personas.map(persona => {
    const hits = facts.filter(fact => fact.root === persona.root && Number.isFinite(fact.at)
      && fact.at >= window.since && fact.at <= window.until)
    return { method: 'chat.postMessage', label: persona.label, channel: persona.channel, thread: null,
      startupKind: 'jsonl-non-persistent', since: hits.length === 1 ? hits[0]!.at : window.since, until: window.until,
      startupFact: hits.length === 1 }
  })
}

/** Rebuild only in the private oracle; closed persisted registrations carry no body or root. */
export function privateSlackOutputs(outputs: readonly ExpectedSlackOutput[], body: (label: string, agent?: 'codex' | 'claude') => string): ExpectedSlackOutput[] {
  return outputs.map(output => output.startupKind === 'jsonl-non-persistent' ? { ...output, text: body(output.label, output.startupAgent) } : output)
}

/** Initial preparation precedes the first writer and owner activation. Reject
 * any preexisting bytes instead of borrowing an earlier start's evidence. */
export function initialStartupMark(since: number, log: Buffer, slack: Buffer): BotStartupMark {
  requireEvidence(Number.isSafeInteger(since) && log.length === 0 && slack.length === 0, 'routing-expectations-missing')
  return { since, agent: 'codex', log: transitionMark(log), slack: transitionMark(slack) }
}

export interface BotStartupWindow { since: number; until: number; agent: 'codex' | 'claude' }
export interface BotStartupMark {
  since: number; agent: 'codex' | 'claude'
  log: ReturnType<typeof transitionMark>; slack: ReturnType<typeof transitionMark>
}

/** Prefix digests bind facts and posts to this start. The only persisted folder
 * selection is a closed Agent token; roots and bodies stay in the caller. */
export function registerStartupWarnings(mark: BotStartupMark, until: number, log: Buffer, slack: Buffer,
    previous: readonly BotStartupWindow[], personas: readonly { label: string; channel: string; root: string; text: string }[]) {
  requireEvidence((mark.agent === 'codex' || mark.agent === 'claude') && Number.isSafeInteger(mark.since)
    && Number.isSafeInteger(until) && mark.since <= until
    && previous.every((window, i) => window.since <= window.until && window.until < mark.since
      && (i === 0 || previous[i - 1]!.until < window.since)), 'routing-expectations-missing')
  const facts = transitionSuffix(log, mark.log).join('\n')
  const posts = transitionSuffix(slack, mark.slack).map(line => JSON.parse(line)).filter(row => row.event === 'api')
  const outputs = startupStorageOutputs(facts, personas, { since: mark.since, until }).map(output => ({ ...output, startupAgent: mark.agent }))
  for (const output of outputs) {
    requireEvidence(output.startupFact === true, 'routing-expectations-missing')
    const text = personas.find(persona => persona.label === output.label)!.text
    requireEvidence(posts.filter(post => matchesSlackOutput(post, { ...output, text })).length === 1, 'output-destination-or-count-invalid')
  }
  return { outputs, window: { since: mark.since, until, agent: mark.agent } }
}

/** All message posts and completed file shares, not a text/thread-filtered
 * subset. Each expected effect comes from an asserted own turn, AD-bound
 * permission prompt or the exact waiting post of a queued switch. */
function matchesSlackOutput(post: any, output: ExpectedSlackOutput) {
  const at = Date.parse(post.ts)
  return (!Object.hasOwn(output, 'startupFact') || output.startupFact === true && post.server_post === true)
    && post.method === output.method && post.label === output.label && post.channel === output.channel
    && (post.thread_ts ?? null) === output.thread && post.answer === 'ok' && at >= output.since && at <= output.until
    && (output.method === 'chat.postMessage' ? post.text === output.text : JSON.stringify(post.file_ids) === JSON.stringify(output.fileIds))
}
export function verifyOutputPopulation(records: readonly any[], expected: readonly ExpectedSlackOutput[],
    onFailure?: (population: BotOutputPopulation, reason: string) => void) {
  const posts = records.filter(r => r.event === 'api' && ['chat.postMessage', 'files.completeUploadExternal'].includes(r.method))
  const observe = (reason: string) => {
    if (!onFailure) return
    try {
      const bounded = (n: number) => n > BOT_OUTPUT_COUNT_MAX ? BOT_OUTPUT_OVER_LIMIT : n
      let matched = 0, omitted = 0
      const unmatched: BotUnmatchedOutput[] = [], consumed = new Set<number>()
      for (const post of posts) {
        const index = expected.findIndex((output, index) => !consumed.has(index) && matchesSlackOutput(post, output))
        if (index !== -1) { consumed.add(index); matched++; continue }
        if (unmatched.length >= BOT_UNMATCHED_OUTPUT_MAX) { omitted++; continue }
        // file_evidence records the received marker as a boolean. The client
        // label alone cannot distinguish a model call from a server notice.
        const poster = typeof post.server_post !== 'boolean' ? 'other' : post.server_post ? 'server'
          : post.label === 'codex78' ? 'codex-bot' : post.label === 'peer78' ? 'peer' : 'other'
        unmatched.push({ method: post.method === 'chat.postMessage' ? 'postMessage' : 'completeUploadExternal',
          result: post.answer === 'ok' ? 'ok' : 'failed', poster, noticeKind: poster === 'server' ? 'unrecorded' : null,
          destination: !expected.some(output => output.channel === post.channel) ? 'other'
            : typeof post.channel === 'string' && post.channel.startsWith('D') ? 'expected-dm' : 'expected-channel' })
      }
      onFailure({ outputCount: bounded(posts.length), expectedOutputCount: bounded(expected.length),
        outputBreakdown: { matched: bounded(matched), unmatched, omitted: bounded(omitted) } }, reason)
    } catch { /* Failure-only observation never changes the population verdict. */ }
  }
  if (posts.length !== expected.length) observe('unexpected-output-count')
  requireEvidence(posts.length === expected.length, 'unexpected-output-count')
  const matched = new Set<number>()
  for (const output of expected) {
    if (!(Number.isFinite(output.since) && Number.isFinite(output.until) && output.since <= output.until)) observe('output-window-invalid')
    requireEvidence(Number.isFinite(output.since) && Number.isFinite(output.until) && output.since <= output.until, 'output-window-invalid')
    const hits = posts.map((post, index) => ({ post, index })).filter(({ post }) => matchesSlackOutput(post, output))
    if (!(hits.length === 1 && !matched.has(hits[0].index))) observe('output-destination-or-count-invalid')
    requireEvidence(hits.length === 1 && !matched.has(hits[0].index), 'output-destination-or-count-invalid')
    matched.add(hits[0].index)
  }
}

export function verifyRouting(journals: Record<string, readonly any[]>, records: readonly any[], expected: readonly { key: string; ts: string; channel: string; accepted: boolean }[], outputs: readonly ExpectedSlackOutput[] = [],
    onPopulationFailure?: (population: BotOutputPopulation, reason: string) => void) {
  requireEvidence(expected.length > 0, 'routing-expectations-missing')
  for (const input of expected) {
    for (const [key, journal] of Object.entries(journals)) {
      const hits = journal.filter(r => r.kind === 'accepted' && !r.compact && r.source === 'slack' && r.ts === input.ts)
      requireEvidence(hits.length === (key === input.key && input.accepted ? 1 : 0)
        && hits.every(r => r.channel === input.channel), 'cross-bot-or-duplicate-intake')
    }
    requireEvidence(!records.some(r => r.event === 'api' && r.method === 'chat.postMessage' && r.thread_ts === input.ts
      && (r.label !== input.key || r.channel !== input.channel || !input.accepted)), 'cross-bot-post')
  }
  verifyOutputPopulation(records, outputs, onPopulationFailure)
}

export function verifySlackReply(records: readonly any[], input: {
  label: string; channel: string; thread: string | null; text: string; since: number
}) {
  const posts = records.filter(r => r.event === 'api' && r.method === 'chat.postMessage' && r.text === input.text && Date.parse(r.ts) >= input.since)
  requireEvidence(posts.length === 1 && posts[0].answer === 'ok' && posts[0].label === input.label
    && posts[0].channel === input.channel && (posts[0].thread_ts ?? null) === input.thread, 'reply-destination-or-count-invalid')
  return posts[0]
}

export function verifyReactions(records: readonly any[], input: { label: string; channel: string; ts: string; queued: string; delivered: string }) {
  const sequence: number[] = []
  for (const name of [input.queued, input.delivered]) {
    const hits = records.filter(r => r.event === 'api' && r.method === 'reactions.add' && r.timestamp === input.ts && r.name === name)
    requireEvidence(hits.length === 1 && hits[0].label === input.label && hits[0].channel === input.channel && hits[0].answer === 'ok', 'reaction-binding-invalid')
    requireEvidence(Number.isSafeInteger(hits[0].seq) && hits[0].seq > 0, 'reaction-sequence-invalid')
    sequence.push(hits[0].seq)
  }
  requireEvidence(sequence[0] < sequence[1], 'reaction-order-invalid')
}

export function verifyDeliveryMode(mode: string, entries: readonly { ts: string; answer: string }[], journal: readonly any[], completions: readonly { seq: number; receiptAt: number }[]) {
  requireEvidence(['strict', 'open'].includes(mode) && entries.length === 6 && new Set(entries.map(e => e.ts)).size === 6, 'delivery-mode-population-invalid')
  let previousSeq = -1, previousTake = -Infinity
  for (const [i, entry] of entries.entries()) {
    const route = i < 3 ? 'channel' : 'dm', channel = i < 3 ? 'C0CODEX78' : 'D0CODEX78'
    const hits = journal.filter(r => r.kind === 'accepted' && !r.compact && r.source === 'slack' && r.ts === entry.ts)
    requireEvidence(entry.answer === `${mode.toUpperCase()}78-${route.toUpperCase()}-${i % 3 + 1}` && hits.length === 1 && hits[0].channel === channel, 'delivery-mode-destination-invalid')
    const done = completions.filter(c => c.seq === hits[0].seq)
    requireEvidence(done.length === 1 && hits[0].seq > previousSeq && Number.isFinite(done[0].receiptAt) && done[0].receiptAt >= previousTake,
      'delivery-mode-order-invalid')
    previousSeq = hits[0].seq; previousTake = done[0].receiptAt
  }
}

export interface SwitchQueued { row: any; item: any; observedAt: number; records: any[] }
/** The shared waiting-notice matcher returns the successful root post's
 * identity. Bind it to this push and retain exactly its observed payload/time. */
export function switchWaitingOutput(queued: SwitchQueued, records: readonly any[], mark: number, identity: any): ExpectedSlackOutput {
  const { item, observedAt } = queued, label = 'codex78', channel = 'C0CODEX78'
  const episode = records.filter(r => r.seq > mark)
  const pushes = episode.filter(r => r.event === 'push')
  const posts = episode.filter(r => r.event === 'api' && r.method === 'chat.postMessage')
  const push = pushes[0], post = posts[0], at = Date.parse(post?.ts)
  requireEvidence(Number.isSafeInteger(mark) && mark >= 0 && item.channel === channel
    && pushes.length === 1 && push.event_type === 'message' && push.label === label && push.channel === channel && push.event_ts === item.ts
    && posts.length === 1 && episode.indexOf(push) < episode.indexOf(post) && push.seq < post.seq
    && identity?.label === label && identity.channel === channel && post.seq === identity.seq
    && typeof identity.ts === 'string' && /^\d+\.\d+$/.test(identity.ts) && post.response_ts === identity.ts
    && post.label === label && post.channel === channel && post.thread_ts === undefined && post.status === 200
    && post.answer === 'ok' && post.args_token_like === false && typeof post.text === 'string' && post.text.length > 0
    && at >= item.received_at && at <= observedAt, 'switch-waiting-notice-invalid')
  return { method: 'chat.postMessage', label, channel, thread: null, text: post.text, since: at, until: at }
}

export function verifySwitchQueued(before: any, row: any, journal: readonly any[], ts: string, at: number): SwitchQueued {
  requireEvidence(before?.instance_id && row?.instance_id === before.instance_id && row.agent === before.agent
    && row.session_id && row.session_id === before.session_id && row.started_at === before.started_at && row.state === 'ended', 'switch-old-life-not-ended')
  const items = journal.filter(r => r.kind === 'accepted' && !r.compact && r.source === 'slack' && r.ts === ts)
  requireEvidence(items.length === 1 && Number.isSafeInteger(items[0].seq) && items[0].seq > 0
    && Number.isFinite(at) && Number.isFinite(items[0].received_at) && items[0].received_at <= at,
    'switch-queued-input-missing')
  const item = items[0]
  const records = journal.filter(r => r.seq === item.seq)
  requireEvidence(records.every(r => ['accepted', 'fixed'].includes(r.kind))
    && records.filter(r => r.kind === 'accepted' && !r.compact).length === 1, 'switch-input-already-dispatched')
  return { row, item, observedAt: at, records }
}

/** Both Agent directions use the same durable/typed receipt contract. Native
 * Codex completion/tools are additionally checked by verifyBotReceipts/reply;
 * the approved Claude stub proves exact structured take-in and AD waiting. */
export function verifySwitchDelivery(input: {
  before: any; after: any; queued: SwitchQueued; agent: string; journal: readonly any[];
  launch: ReturnType<typeof verifySwitchLaunch>
  takes: readonly NativeTake[]; sends: readonly { text: string; at: number; instanceId?: string }[]
}, isQueueRecord: (record: unknown) => boolean) {
  const { before, after, queued, journal, takes, sends, launch } = input
  // Recovery may add the queue's attempt watermark; receiptJournal uses the
  // same normalization. Every original identity/payload field must survive.
  const acceptance = (item: any) => JSON.stringify({ ...item, attempt_high_watermark: undefined })
  requireEvidence(queued?.item && queued?.row, 'switch-queued-proof-missing')
  const retained = verifySwitchQueued(before, queued.row, queued.records, queued.item.ts, queued.observedAt)
  requireEvidence(acceptance(retained.item) === acceptance(queued.item), 'switch-queued-input-changed')
  requireEvidence(retained.records.every(r => r.kind !== 'accepted' || r.compact === undefined || isQueueRecord(r)),
    'switch-queued-input-changed')
  // AD persists whole seconds. The insertion interval must intersect the
  // independently proved reuse call/return, even in the checkpoint second.
  const start = Date.parse(after?.started_at ?? '')
  requireEvidence(['claude', 'codex'].includes(input.agent) && after.agent === input.agent && before.agent !== after.agent
    && after.state === 'waiting' && before.instance_id === after.instance_id && before.session_id && after.session_id
    && before.session_id !== after.session_id && before.jsonl_path !== after.jsonl_path && after.jsonl_path
    && Number.isFinite(start) && after.started_at !== before.started_at && launch?.calledAt >= queued.observedAt
    && launch.calledAt < start + 1000 && start <= launch.returnedAt && launch.calledAt < launch.returnedAt + 1, 'agent-switch-not-fresh')
  const accepted = journal.filter(r => r.kind === 'accepted' && !r.compact && r.seq === queued.item.seq)
  requireEvidence(accepted.length === 1 && acceptance(accepted[0]) === acceptance(queued.item), 'switch-queued-input-changed')
  const records = journal.filter(r => r.seq === queued.item.seq).filter(r => {
    if (r.kind !== 'reply-reminder' && !(r.kind === 'accepted' && r.compact !== undefined)) return true
    requireEvidence(isQueueRecord(r), 'switch-queued-input-lost')
    return false
  })
  const fixed = records.filter(r => r.kind === 'fixed')
  const saved = retained.records.filter(r => r.kind === 'fixed')
  requireEvidence(records.every(r => ['accepted', 'fixed', 'sent', 'delivered'].includes(r.kind))
    && fixed.length === 1 && Array.isArray(fixed[0].parts) && fixed[0].parts.length > 0
    && (!saved.length || (saved.length === 1 && JSON.stringify(saved[0].parts) === JSON.stringify(fixed[0].parts)))
    && fixed[0].parts.every((p: unknown) => typeof p === 'string' && p.length > 0)
    && launch.typed.length === fixed[0].parts.length && records.length === 2 + fixed[0].parts.length * 2, 'switch-queued-input-lost')
  let previous = Math.max(queued.observedAt, launch.returnedAt)
  for (const [index, text] of fixed[0].parts.entries()) {
    const part = index + 1, sent = records.filter(r => r.kind === 'sent' && r.part === part), done = records.filter(r => r.kind === 'delivered' && r.part === part)
    const hits = takes.filter(t => t.text === text && t.at >= queued.item.received_at)
    requireEvidence(sent.length === 1 && done.length === 1 && hits.length === 1, 'switch-receipt-missing-or-duplicate')
    const s = sent[0], d = done[0], take = hits[0]
    requireEvidence(s.send_kind === 'text' && !s.unknown_outcome && Number.isFinite(s.at) && s.at >= start && s.at >= previous
      && typeof s.session_id === 'string' && typeof s.transcript_path === 'string' && Number.isSafeInteger(s.transcript_size) && s.transcript_size >= 0
      && (!s.session_id || s.session_id === after.session_id) && (!s.transcript_path || s.transcript_path === after.jsonl_path)
      && take.session === after.session_id && take.path === after.jsonl_path && Number.isFinite(take.at) && take.at >= s.at
      && Number.isFinite(d.at) && d.at >= take.at && Number.isSafeInteger(take.offset) && take.offset >= s.transcript_size
      && d.receipt?.path === take.path && d.receipt?.offset === take.offset && (!d.receipt.uuid || d.receipt.uuid === take.uuid), 'switch-receipt-wrong-life')
    const typed = sends.filter(s => s.instanceId === after.instance_id && s.text === text && s.at >= queued.item.received_at)
    requireEvidence(typed.length === 1 && typed[0].at === launch.typed[index].at && typed[0].at >= s.at
      && typed[0].at <= take.at && launch.typed[index].enterAt < take.at + 1, 'switch-send-wrong-life')
    previous = d.at
  }
  return queued.item.seq as number
}

export function verifyContinuation(before: any, after: any, oldFact: string, newAnswer: string, fresh = false) {
  requireEvidence(before?.instance_id && before.instance_id === after?.instance_id && before.session_id && after.session_id
    && (fresh ? before.session_id !== after.session_id : before.session_id === after.session_id), 'conversation-identity-invalid')
  requireEvidence(oldFact.length > 8 && (fresh ? !newAnswer.includes(oldFact) : newAnswer.includes(oldFact)), 'conversation-behavior-invalid')
}

/** Readiness may have no conversation. Freshness is checked only after the
 * first real input has a receipt and completion in this AD-observed session. */
export function verifyFreshConversation(before: any, after: any, complete: { session: string } | undefined) {
  requireEvidence(before.instance_id && before.instance_id === after.instance_id && before.agent === 'codex' && after.agent === 'codex'
    && before.session_id && after.session_id && after.jsonl_path && before.session_id !== after.session_id
    && after.state === 'waiting' && complete?.session === after.session_id, 'fresh-conversation-missing')
}

/** Only the validated selector identity belongs in diagnostics. */
export function botSelector(value: any) {
  const { at, instance, resume, session } = value
  requireEvidence(Number.isSafeInteger(at) && at > 0 && instance === 'cscb_codex78'
    && typeof resume === 'boolean' && (resume ? typeof session === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(session) : session === null),
    'transition-resume-missing')
  return { at, instance, resume, session }
}

export function botReadinessReason(value: unknown) {
  if (value === undefined) return null
  return value === 'executable_unavailable' || value === 'resume_goal' || value === 'version_unqualified' ? value : 'unknown'
}

// Mark bytes, not just counts or timestamps. Neither the AD trail nor the
// command line log belongs in the saved row.
export function transitionMark(bytes: Buffer) {
  requireEvidence(bytes.length === 0 || bytes.at(-1) === 10, 'transition-boundary-lost')
  return { size: bytes.length, sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex') }
}
export function transitionBoundary(files: Record<string, string> & { shim: string }, read: (path: string) => Buffer) {
  const shim = read(files.shim)
  const marks = Object.fromEntries(Object.entries(files).map(([name, file]) =>
    [name, transitionMark(name === 'shim' ? shim : read(file))]))
  return { marks, shimLines: shim.toString('utf8').split('\n').length - 1 }
}
export function transitionSuffix(bytes: Buffer, mark: ReturnType<typeof transitionMark>) {
  requireEvidence(Number.isSafeInteger(mark?.size) && mark.size >= 0 && mark.size <= bytes.length
    && transitionMark(bytes.subarray(0, mark.size)).sha256 === mark.sha256
    && (bytes.length === 0 || bytes.at(-1) === 10), 'transition-boundary-lost')
  return bytes.subarray(mark.size).toString('utf8').split('\n').filter(Boolean)
}

/** Ignore native arguments after the separator and reject ambiguous options. */
export function botShimOptions(args: string[]) {
  const options = args.includes('--') ? args.slice(0, args.indexOf('--')) : args
  const option = (name: string) => {
    const hits = options.flatMap((word, i) => word === name ? [options[i + 1]] : word.startsWith(name + '=') ? [word.slice(name.length + 1)] : [])
    requireEvidence(!hits.length || (hits.length === 1 && hits[0]), 'transition-boundary-lost')
    return hits[0]
  }
  const flag = (name: string) => {
    const hits = options.filter(w => w === name || w.startsWith(name + '='))
    const next = options[options.indexOf(name) + 1]
    requireEvidence(!hits.length || (hits.length === 1 && hits[0] === name && (next === undefined || next.startsWith('--'))),
      'transition-boundary-lost')
    return hits.length === 1
  }
  return { option, flag }
}

/** Match the provenance filter's lines back to this exact append window.
 * Preserve order and multiplicity, including when commands are identical. */
export function markedCalls(shim: string[], calls: string, decode: (text: string) => { verb?: string; args: string[] }) {
  requireEvidence(!calls || calls.endsWith('\n'), 'transition-boundary-lost')
  let next = 0
  return calls.split('\n').filter(Boolean).map(line => {
    const index = shim.indexOf(line, next), fields = line.split('\t')
    requireEvidence(index >= 0 && fields[0] === 'call' && fields.length === 6, 'transition-boundary-lost')
    next = index + 1
    const { verb, args } = decode(fields[5])
    return { verb, ...botShimOptions(args), at: Number(fields[1]) * 1000, parent: Number(fields[3]), exitId: fields.slice(1, 4).join('\t') }
  })
}

function launchOutcomes(server: string[]) {
  const id = 'cscb_codex78', ref = '"codex78" (key=codex78)'
  return server.flatMap(line => {
    const m = /^\[([^\]]+)\] \[slack\] (.*)$/.exec(line)
    if (!m) return []
    const body = m[2], at = Date.parse(m[1])
    if (body === `spawnForPersona: spawned ${ref} instanceId=${id}`) return [{ kind: 'spawn', at }]
    if (body === `spawnForPersona: resumed ${ref}`) return [{ kind: 'resume', at }]
    if (body.startsWith(`reuseSpawnForPersona: reuse-spawned ${ref} instanceId=${id} — `)) return [{ kind: 'reuse', at }]
    if (body === `spawnForPersona: ErrInstanceIdCollision for ${ref} — fetching current state`) return [{ kind: 'collision', at }]
    return []
  })
}

/** One startup collision on the ended row, then the selected same-ID reuse.
 * AD emits reused even on a later failure, so require CSCB's post-return
 * success as well. Only times, never the shim argv, survive in the proof. */
export function verifySwitchLaunch(input: {
  before: any; agent: string; queued: SwitchQueued; serverPid: number; calls: ReturnType<typeof markedCalls>
  server: string[]; trail: any[]; selectors: any[]; exits: Map<string, number>
}) {
  const { before, agent, queued, serverPid, server, trail, selectors, exits } = input
  const id = before.instance_id
  const calls = input.calls.filter(c => ['spawn', 'resume', 'send-keys'].includes(c.verb ?? '') && c.option('--instance-id') === id)
  const [initial, reuse, ...sends] = calls
  requireEvidence(id === 'cscb_codex78' && Number.isSafeInteger(serverPid) && serverPid > 0
    && calls.every(c => c.parent === serverPid && c.at >= queued.observedAt)
    && initial?.verb === 'spawn' && initial.option('--agent') === agent && !initial.flag('--reuse-finished')
    && reuse?.verb === 'spawn' && reuse.option('--agent') === agent && reuse.flag('--reuse-finished')
    && sends.length > 0 && sends.length % 2 === 0 && sends.every(c => c.verb === 'send-keys' && exits.get(c.exitId) === 0),
    'switch-launch-invalid')
  const outcomes = launchOutcomes(server)
  const changes = trail.filter(r => r.instance_id === id &&
    ['ad.resume.moved_to_pending', 'ad.resume.restored', 'ad.spawn.reused', 'ad.spawn.reuse_restored', 'ad.spawn.created'].includes(r.event))
  const move = changes[0], calledAt = reuse.at, returnedAt = outcomes[1]?.at
  requireEvidence(outcomes.length === 2 && outcomes[0].kind === 'collision' && outcomes[1].kind === 'reuse'
    && initial.at < outcomes[0].at + 1 && outcomes[0].at <= calledAt && initial.at < calledAt
    && changes.length === 1 && move.event === 'ad.spawn.reused' && move.source === 'ad_spawn'
    && move.prior_state === 'ended' && move.archived_session_id === before.session_id
    && calledAt < Date.parse(move.ts) + 1 && Date.parse(move.ts) <= returnedAt && returnedAt < sends[0].at
    && selectors.length === (agent === 'codex' ? 1 : 0)
    && selectors.every(s => !s.resume && s.instance === id && s.at + 1 > calledAt && s.at <= sends[0].at), 'switch-launch-invalid')
  const typed = []
  for (let i = 0; i < sends.length; i += 2) {
    const text = sends[i], enter = sends[i + 1]
    requireEvidence(text.flag('--no-enter') && text.option('--text') && !text.option('--key')
      && enter.option('--key') === 'Enter' && !enter.option('--text') && !enter.flag('--no-enter') && text.at < enter.at, 'switch-send-wrong-life')
    typed.push({ at: text.at, enterAt: enter.at })
  }
  return { calledAt, returnedAt, typed }
}

export function verifyLifecycleTransition(input: {
  before: any; after: any; since: number; until: number; takeAt: number; kind: string; completedSession: string
  launches: readonly { at: number; instance: string; resume: boolean; session: string | null }[]
  trail: readonly any[]; resumeCalls: readonly number[]; successes: readonly number[]
}) {
  const { before, after, since, until, takeAt, kind, launches, resumeCalls, successes } = input
  requireEvidence(['server', 'clean', 'stop-start', 'death'].includes(kind) && [since, takeAt, until].every(Number.isFinite)
    && since <= takeAt && takeAt <= until, 'transition-window-invalid')
  // started_at identifies the row insertion. Only a fresh replacement changes it.
  requireEvidence(before.instance_id === 'cscb_codex78' && before.instance_id === after.instance_id
    && before.agent === 'codex' && after.agent === 'codex' && before.state === 'waiting' && after.state === 'waiting'
    && before.session_id && before.session_id === after.session_id && input.completedSession === before.session_id
    && before.jsonl_path && before.jsonl_path === after.jsonl_path && before.started_at === after.started_at
    && Date.parse(before.started_at) <= since, 'transition-conversation-changed')
  const events = input.trail.filter(r => r.instance_id === before.instance_id &&
    ['ad.resume.moved_to_pending', 'ad.resume.restored', 'ad.spawn.reused', 'ad.spawn.reuse_restored'].includes(r.event))
  if (kind === 'server') {
    requireEvidence(!launches.length && !events.length && !resumeCalls.length && !successes.length, 'server-restarted-native-launch')
    return
  }
  // AD emits moved_to_pending even on some failures. Require the CSCB
  // post-return success for the sole call. Trail timestamps round down to ms.
  const move = events[0], call = resumeCalls[0], success = successes[0]
  requireEvidence(events.length === 1 && move.event === 'ad.resume.moved_to_pending' && move.source === 'ad_resume'
    && move.session_id === before.session_id && ['ended', 'missing'].includes(move.prior_state)
    && resumeCalls.length === 1 && successes.length === 1 && since <= call && call < Date.parse(move.ts) + 1
    && Date.parse(move.ts) <= success && success <= takeAt, 'native-relaunch-missing')
  requireEvidence(launches.length === 1 && launches[0].instance === after.instance_id && launches[0].resume === true
    && launches[0].session === before.session_id && launches[0].at >= Math.floor(call) && launches[0].at <= takeAt,
    'transition-resume-missing')
}

// In serving order. Only these three leg/input pairs earn Start credit.
export function botStarts() {
  return [
    { kind: 'spawn', leg: 'delivery-strict' },
    { kind: 'resume', leg: 'restart-clean' },
    { kind: 'reuse', leg: 'switch-codex' },
  ] as const
}
type BotStart = ReturnType<typeof botStarts>[number]
type Install = NonNullable<ReturnType<typeof verifyCodexInstall>>
type FirstRun = { id: string; began: number; install: Install }
type Observation = {
  journal: readonly any[]
  bindings: readonly NativeBinding[]
  result: ReturnType<typeof verifyBotReceipts>
}
const FIRST_RUN = 'recorded: codex-bot first-run '
const FIRST_CHECK = 'recorded: codex-bot first-delivery '

/** A leg can fail before its check runs, or on a later independent
 * assertion. Preserve the first check's verdict in the latter case. */
export function missingFirstFailure(start: BotStart, log: string) {
  const prefix = FIRST_CHECK + JSON.stringify(start).slice(0, -1) + ','
  if (!log.startsWith(prefix) && !log.includes('\n' + prefix)) return FIRST_CHECK + JSON.stringify({ ...start, verdict: 'FAIL' })
}

/** The expected release must come from the independent install check (on the
 * host, the CI image proof). Never infer it from this log or a banner. */
function checkRun(run: FirstRun, release: Install['release']) {
  requireEvidence(typeof run?.id === 'string' && /^[a-f0-9]{24}$/.test(run.id)
    && Number.isSafeInteger(run.began) && run.began > 0
    && typeof release?.version === 'string' && CODEX_NATIVE === `/opt/codex/${release.version}/codex`
    && isDeepStrictEqual(run, { id: run.id, began: run.began, install: { selected: CODEX_NATIVE, release } }),
    'first-delivery-run-invalid')
}

export function firstRunLine(run: FirstRun) {
  checkRun(run, run.install.release)
  return FIRST_RUN + JSON.stringify(run)
}

export function verifiedBotSelector(run: FirstRun, install: Install, selector: ReturnType<typeof botSelector>) {
  checkRun(run, install.release)
  requireEvidence(install.selected === CODEX_NATIVE && selector.at >= run.began, 'first-delivery-run-invalid')
  return { ...selector, run: run.id, install }
}

/** Use the binding's position in the append-only AD registry, never a
 * session, path, native ID, input or derivative of private content. */
function firstReceipt({ journal, bindings, result }: Observation, seq: number) {
  const completed = result.completions.filter(c => c.seq === seq)
  const delivered = journal.filter(r => r.kind === 'delivered' && r.seq === seq)
  const c = completed[0], d = delivered[0]
  const binding = bindings.findIndex(b => b.session === c?.session && b.path === d?.receipt?.path)
  requireEvidence(completed.length === 1 && delivered.length === 1 && d.part === 1 && binding >= 0
    && d.receipt.offset === c.startOffset && d.at >= c.receiptAt, 'first-delivery-receipt-invalid')
  return { seq: c.seq, binding: binding + 1, offset: c.startOffset, at: c.receiptAt, deliveredAt: d.at, completedAt: c.at }
}

/** This is also the copied-log schema. Reconstruct every field, keeping
 * unrelated strings and unknown keys out of the result and diagnostics. */
function checkedFirst(row: any, start: BotStart, run: FirstRun, previous: number, until: number) {
  const receipt = row?.receipt
  requireEvidence(receipt && [row.calledAt, row.selectedAt, row.returnedAt, row.textAt, row.enterAt,
    receipt.at, receipt.deliveredAt, receipt.completedAt].every(t => Number.isFinite(t) && previous <= t && t <= until)
    && [row.firstSeq, row.binding, receipt.offset, row.selectedAt, row.returnedAt,
      receipt.at, receipt.deliveredAt, receipt.completedAt].every(n => Number.isSafeInteger(n) && n > 0)
    // Only the shim retains fractional milliseconds. Never round two shim calls.
    && row.calledAt < row.textAt && row.textAt < row.enterAt
    && Math.floor(row.calledAt) <= row.selectedAt && Math.floor(row.calledAt) <= row.returnedAt
    && row.selectedAt <= row.textAt && row.returnedAt < row.textAt
    && Math.floor(row.enterAt) <= receipt.at && receipt.at <= receipt.deliveredAt && receipt.at <= receipt.completedAt
    && receipt.completedAt <= row.textAt + BOT_COMPLETION_MS && receipt.offset < MAX_ROLLOUT_BYTES,
    'first-delivery-proof-invalid')
  const safe = { ...start, verdict: 'PASS', run: run.id, version: run.install.release.version,
    instance: 'cscb_codex78', calledAt: row.calledAt, selectedAt: row.selectedAt, returnedAt: row.returnedAt,
    dispatch: 1, firstSeq: row.firstSeq as number, binding: row.binding as number, textAt: row.textAt, enterAt: row.enterAt,
    receipt: { seq: row.firstSeq as number, binding: row.binding as number, offset: receipt.offset as number,
      at: receipt.at as number, deliveredAt: receipt.deliveredAt as number, completedAt: receipt.completedAt as number } }
  requireEvidence(isDeepStrictEqual(row, safe), 'first-delivery-proof-invalid')
  return safe
}

/** Scan by position so irrelevant lines allocate no copies. Keep scanning
 * after the last required verdict for failures or conflicting evidence. */
function firstDeliveryRecords(log: string, starts: readonly BotStart[]) {
  const evidence: string[] = [], count = 2 + 2 * starts.length
  // Capture diagnostics use first-delivery-* and native-* in this same log.
  // Select only proof tags and complete paired verdicts, never those diagnostics.
  const required = [FIRST_RUN, FIRST_CHECK, 'recorded: codex-bot native=']
  const verdicts = starts.map(s => `recorded: codex-bot ${s.leg} PASS`)
  const failed = BOT_LEGS.map(leg => `recorded: codex-bot ${leg} FAIL`)
  for (let pos = 0; pos < log.length;) {
    const newline = log.indexOf('\n', pos), end = newline < 0 ? log.length : newline
    // Poll diagnostics start with "recorded: codex-bot poll" and may resolve.
    requireEvidence(!log.startsWith('FAIL: codex-bot', pos), 'first-delivery-proof-invalid')
    if (log.startsWith('recorded: codex-bot ', pos)) {
      requireEvidence(!failed.some(prefix => log.startsWith(prefix, pos)), 'first-delivery-proof-invalid')
      if (required.some(prefix => log.startsWith(prefix, pos))
        || verdicts.some(line => end - pos === line.length && log.startsWith(line, pos))) {
        requireEvidence(evidence.length < count && end - pos <= 2048, 'first-delivery-proof-invalid')
        evidence.push(log.slice(pos, end))
      }
    }
    pos = end + 1
  }
  requireEvidence(evidence.length === count, 'first-delivery-proof-invalid')
  return evidence
}

/** Validate the same closed, ordered, single-run population on both sides
 * of export. Canonical lines reject duplicate JSON keys and trailing bytes. */
export function verifyBotFirstDeliveries(log: string, verifiedRelease: Install['release'], from: number, until: number) {
  const starts = botStarts()
  const evidence = firstDeliveryRecords(log, starts)
  const decode = (line: string, prefix: string) => {
    requireEvidence(line?.startsWith(prefix), 'first-delivery-proof-invalid')
    try {
      const value = JSON.parse(line.slice(prefix.length))
      if (line === prefix + JSON.stringify(value)) return value
    } catch { /* remote bytes never become diagnostics */ }
    throw new Error('first-delivery-proof-invalid')
  }
  const run: FirstRun = decode(evidence[1], FIRST_RUN)
  checkRun(run, verifiedRelease)
  requireEvidence(evidence[0] === `recorded: codex-bot native=${JSON.stringify(verifiedRelease)} model=gpt-6.1-sol`
    && Number.isSafeInteger(from) && Number.isSafeInteger(until) && from <= run.began && run.began <= until,
    'first-delivery-run-invalid')
  let previous = run.began, seq = 0, binding = 0
  const checks = starts.map((start, i) => {
    const check = checkedFirst(decode(evidence[2 + 2 * i], FIRST_CHECK), start, run, previous, until)
    requireEvidence(evidence[3 + 2 * i] === `recorded: codex-bot ${start.leg} PASS` && check.firstSeq > seq && check.binding > binding
      && (i > 0 || (check.firstSeq === 1 && check.binding === 1)), 'first-delivery-proof-invalid')
    previous = Math.max(check.receipt.deliveredAt, check.receipt.completedAt)
    seq = check.firstSeq
    binding = check.binding
    return check
  })
  return { run, checks }
}

export function recheckBotFirstDeliveries(summary: ReturnType<typeof verifyBotFirstDeliveries>, run: FirstRun,
    observed: Observation, launches: readonly any[]) {
  requireEvidence(isDeepStrictEqual(summary.run, run), 'first-delivery-run-invalid')
  for (const check of summary.checks) {
    const own = launches.filter(s => s.at === check.selectedAt)
    requireEvidence(own.length === 1 && own[0].run === run.id && isDeepStrictEqual(own[0].install, run.install)
      && botSelector(own[0]).resume === (check.kind === 'resume'), 'first-delivery-launch-invalid')
    const first = observed.journal.find(r => r.kind === 'sent' && r.at >= check.calledAt)
    requireEvidence(first?.seq === check.firstSeq && first.part === 1 && check.returnedAt <= first.at && first.at <= check.textAt
      && isDeepStrictEqual(firstReceipt(observed, check.firstSeq), check.receipt), 'first-delivery-receipt-invalid')
  }
}

type BotDispatchInput = {
  kind: string; leg?: string; ts?: string; inputs: readonly any[]; run: FirstRun; before: any; after: any
  journal: readonly any[]; calls: ReturnType<typeof markedCalls>; serverPid: number; server: string[]; trail: any[]; selectors: any[]
  exits: Map<string, number>; observedAt: number
}

/** Receipt-independent facts shared by F and capture. The marked window
 * begins before the actual Start, including the initial collision on reuse. */
function botDispatchContext(input: BotDispatchInput, requireWaiting: boolean) {
  const { run, kind, before, after, selectors, serverPid, server, journal } = input
  const start = botStarts().find(s => s.kind === kind && s.leg === input.leg), id = 'cscb_codex78', selector = selectors[0]
  requireEvidence(start && selectors.length === 1 && selector.run === run.id
    && selector.install && isDeepStrictEqual(selector.install, run.install), 'first-delivery-run-invalid')
  checkRun(run, selector.install.release)
  const launch = botSelector(selector)
  const calls = input.calls.filter(c => ['spawn', 'resume', 'send-keys'].includes(c.verb ?? '') && c.option('--instance-id') === id)
  const index = calls.findIndex(c => c.verb === 'send-keys')
  const starts = calls.slice(0, index), call = starts.at(-1), text = calls[index], enter = calls[index + 1]
  requireEvidence(index > 0 && call && text && enter?.verb === 'send-keys'
    && calls.slice(index).every(c => c.verb === 'send-keys') && Number.isSafeInteger(serverPid) && serverPid > 0
    && calls.every(c => c.parent === serverPid && c.at >= run.began)
    && after.instance_id === id && after.agent === 'codex'
    && (requireWaiting ? after.state === 'waiting' : ['waiting', 'working', 'check_permission', 'ended'].includes(after.state))
    && after.session_id && after.jsonl_path && launch.resume === (kind === 'resume'), 'first-delivery-launch-invalid')
  const calledAt = call.at, outcomes = launchOutcomes(server)
  requireEvidence(outcomes.length === starts.length && outcomes.at(-1)?.kind === kind
    && (index === 1 || (index === 2 && starts[0].verb === 'spawn' && starts[0].option('--agent') === 'codex'
      && !starts[0].flag('--reuse-finished') && outcomes[0].kind === 'collision'
      && starts[0].at < calledAt && starts[0].at < outcomes[0].at + 1 && outcomes[0].at <= calledAt)), 'first-delivery-launch-invalid')
  const returnedAt = outcomes.at(-1)!.at, first = journal.find(r => r.kind === 'sent' && r.at >= calledAt)
  const expected = input.inputs.slice(kind === 'resume' ? before.inputCount : 0)
    .find(i => i.key === 'codex78' && i.leg === start.leg && i.accepted)
  const ts = requireWaiting ? input.ts : expected?.ts
  const items = journal.filter(r => r.kind === 'accepted' && !r.compact && r.ts === ts), item = items[0]
  requireEvidence(items.length === 1 && expected?.ts === ts && item.channel === 'C0CODEX78'
    && item.source === 'slack' && first?.seq === item.seq && first.part === 1 && first.at >= returnedAt,
    'first-delivery-dispatch-invalid')
  return { start, id, launch, calls, index, call, text, enter, calledAt, returnedAt, first, item, expected }
}
type BotDispatchContext = ReturnType<typeof botDispatchContext>

function verifyBotDispatchLifecycle(input: BotDispatchInput, dispatch: BotDispatchContext,
    bounds: { takeAt: number; until: number; session: string; prior?: any; capture: boolean }) {
  const { before, after, kind, trail, selectors } = input
  const { id, index, call, calledAt, returnedAt, item, launch } = dispatch
  if (kind === 'reuse') return verifySwitchLaunch({ ...input, before: bounds.prior, queued: before, agent: 'codex', selectors: [launch] })
  if (kind === 'resume') {
    requireEvidence(call.verb === 'resume' && Number.isSafeInteger(before.inputCount) && before.inputCount > 0
      && item.received_at >= returnedAt, 'first-delivery-launch-invalid')
    verifyLifecycleTransition({ before, after: bounds.capture ? { ...after, state: 'waiting' } : after,
      since: before.observedAt, until: bounds.until, takeAt: bounds.takeAt, kind: 'clean', completedSession: bounds.session,
      launches: [launch], trail, resumeCalls: [calledAt], successes: [returnedAt] })
  } else {
    const inserted = Date.parse(after.started_at)
    requireEvidence(index === 1 && call.verb === 'spawn' && call.option('--agent') === 'codex' && !call.flag('--reuse-finished')
      && before.instance_id === id && before.agent === 'codex' && before.state === 'waiting' && before.started_at === after.started_at
      && (!before.session_id || before.session_id === after.session_id) && (!before.jsonl_path || before.jsonl_path === after.jsonl_path)
      && calledAt < inserted + 1000 && inserted <= returnedAt && item.received_at >= returnedAt && item.seq === 1
      && !trail.some(r => r.instance_id === id && ['ad.spawn.reused', 'ad.spawn.reuse_restored',
        'ad.resume.moved_to_pending', 'ad.resume.restored'].includes(r.event)), 'first-delivery-launch-invalid')
  }
}

function verifyBotDispatchKeys(input: BotDispatchInput, dispatch: BotDispatchContext, fixedText: unknown) {
  const { id, text, enter, first, calls, index } = dispatch
  const keys = input.trail.filter(r => r.event === 'ad.send_keys.called' && r.instance_id === id), sends = calls.slice(index)
  requireEvidence(text.option('--text') === fixedText && text.flag('--no-enter') && !text.option('--key')
    && enter.option('--key') === 'Enter' && !enter.option('--text') && !enter.flag('--no-enter')
    && text.at >= first.at && keys.length === sends.length && [text, enter].every((c, i) => {
      const key = keys[i]
      return !c.flag('--allow-pending') && input.exits.get(c.exitId) === 0 && key.source === 'ad_send_keys'
        && key.allow_pending === false && key.outcome === 'ok' && key.row_state === 'waiting'
        && c.at < Date.parse(key.ts) + 1 && Date.parse(key.ts) <= (sends[i + 1]?.at ?? input.observedAt)
    }), 'first-delivery-dispatch-invalid')
}

/** F retains its native receipt/completion predicates and their ordering.
 * Only the independent Start/dispatch facts are shared with capture. */
export function botFirstDeliveryLine(input: Observation & BotDispatchInput & { ts: string; switched?: any }) {
  const dispatch = botDispatchContext(input, true)
  const { run, kind, before, after, journal, switched } = input
  const { start, id, launch, calledAt, returnedAt, first, item, text, enter } = dispatch
  const receipt = firstReceipt(input, item.seq), binding = input.bindings[receipt.binding - 1]
  requireEvidence(binding.instance === id && binding.session === after.session_id && binding.path === after.jsonl_path,
    'first-delivery-receipt-invalid')
  const reuse = verifyBotDispatchLifecycle(input, dispatch, { takeAt: receipt.at, until: receipt.completedAt,
    session: binding.session, prior: switched?.before, capture: false })
  if (kind === 'reuse') {
    requireEvidence(isDeepStrictEqual(switched.launch, reuse) && isDeepStrictEqual(switched.queued, before)
      && before.item.seq === item.seq && before.item.ts === input.ts && switched.after.started_at === after.started_at
      && switched.after.session_id === after.session_id && switched.after.jsonl_path === after.jsonl_path,
      'first-delivery-launch-invalid')
  }
  verifyBotDispatchKeys(input, dispatch, journal.find(r => r.kind === 'fixed' && r.seq === item.seq)?.parts[0])
  return FIRST_CHECK + JSON.stringify(checkedFirst({ ...start, verdict: 'PASS', run: run.id, version: run.install.release.version,
    instance: id, calledAt, selectedAt: launch.at, returnedAt, dispatch: 1, firstSeq: first.seq,
    binding: receipt.binding, textAt: text.at, enterAt: enter.at, receipt }, start, run, run.began, input.observedAt))
}

/** Private checkpoint, independent of receipt credit, answers and oracle PASS.
 * The agent may have become busy after the independently waiting dispatch. */
export function botCaptureCheckpoint(input: BotDispatchInput & { prior?: any }) {
  const dispatch = botDispatchContext(input, false)
  const { kind, run, before, after, observedAt, journal } = input
  const { start, id, launch, calls, index, calledAt, returnedAt, first, item, text, enter } = dispatch
  requireEvidence(calls.every(c => c.at <= observedAt) && returnedAt >= calledAt
    && launch.at >= Math.floor(calledAt) && launch.at <= text.at && returnedAt < text.at
    && typeof after.session_id === 'string' && typeof after.jsonl_path === 'string', 'first-delivery-launch-invalid')
  const fixed = journal.filter(r => r.kind === 'fixed' && r.seq === first.seq)
  requireEvidence(Number.isSafeInteger(first.seq) && first.seq > 0 && fixed.length === 1
    && Array.isArray(fixed[0].parts) && fixed[0].parts.length === 1
    && typeof fixed[0].parts[0] === 'string' && fixed[0].parts[0].length > 0
    && Number.isFinite(first.at) && first.at <= text.at && first.send_kind === 'text' && !first.unknown_outcome
    && Number.isSafeInteger(first.transcript_size) && first.transcript_size >= 0
    && typeof first.session_id === 'string' && (!first.session_id || first.session_id === after.session_id)
    && typeof first.transcript_path === 'string' && (!first.transcript_path || first.transcript_path === after.jsonl_path)
    && (first.session_id && first.transcript_path || first.transcript_size === 0), 'first-delivery-dispatch-invalid')
  // Resume shares botDispatchContext's single-call or collision-prefix contract.
  if (kind === 'reuse') requireEvidence(input.prior && before.item.seq === first.seq && before.item.ts === item.ts
    && after.session_id !== input.prior.session_id, 'first-delivery-launch-invalid')
  verifyBotDispatchLifecycle(input, dispatch, { takeAt: observedAt, until: observedAt,
    session: after.session_id, prior: input.prior, capture: true })
  verifyBotDispatchKeys(input, dispatch, fixed[0].parts[0])
  requireEvidence(text.at < enter.at, 'first-delivery-dispatch-invalid')
  const next = calls[index + 2]
  // Close before the next workload input, even if its text matches. An
  // unrecognized first receipt must never borrow a later successful receipt.
  const until = next ? Math.ceil(next.at) - 1 : observedAt
  requireEvidence(Number.isSafeInteger(observedAt) && until >= enter.at && until <= observedAt, 'first-delivery-dispatch-invalid')
  return { ...start, run: run.id, version: run.install.release.version, instance: id, session: after.session_id as string,
    path: after.jsonl_path as string, selectedAt: launch.at, calledAt, returnedAt,
    firstSeq: first.seq as number, textAt: text.at, enterAt: enter.at, observedAt,
    input: { text: fixed[0].parts[0] as string, sentAt: enter.at, offset: first.transcript_size as number, until } }
}

/** Retired bytes are read through the existing stable regular-file boundary.
 * Identity and unsafe content stay private; only local, ordered bindings leave.
 * A refused/partial Start is diagnostic and cannot establish native PASS. */
export function collectBotReceiptCaptures(checkpoints: readonly ReturnType<typeof botCaptureCheckpoint>[],
    read: (path: string) => Buffer, scan: (value: string | Buffer) => void, observedAt: number) {
  requireEvidence(checkpoints.length <= 3, 'first-delivery-proof-invalid')
  const history: typeof checkpoints[number][] = [], captures: unknown[] = [], missing: string[] = []
  for (const start of botStarts()) {
    const own = checkpoints.filter(c => c.kind === start.kind && c.leg === start.leg)
    if (own.length !== 1) { missing.push(start.kind); continue }
    const c = own[0]
    try {
      requireEvidence(c.instance === 'cscb_codex78' && /^[a-f0-9]{24}$/.test(c.run)
        && CODEX_NATIVE === `/opt/codex/${c.version}/codex`
        && [c.selectedAt, c.calledAt, c.returnedAt, c.textAt, c.enterAt, c.observedAt].every(Number.isFinite)
        && c.calledAt <= c.selectedAt && c.selectedAt <= c.textAt && c.returnedAt < c.textAt
        && c.textAt < c.enterAt && c.enterAt <= c.observedAt && c.observedAt <= observedAt
        && c.input.sentAt === c.enterAt && c.input.until <= c.observedAt
        && Number.isSafeInteger(c.firstSeq) && c.firstSeq > 0, 'first-delivery-proof-invalid')
      requireEvidence(history.every(p => p.run === c.run && p.observedAt <= c.calledAt
        && (p.session !== c.session && p.path !== c.path || c.kind === 'resume'
          && p.session === c.session && p.path === c.path && p.input.offset < c.input.offset
          && p.input.until < c.input.sentAt)), 'first-delivery-proof-invalid')
      const bytes = read(c.path)
      scan(bytes)
      const projection = projectBoundedCodexReceiptCapture(bytes, c.session, c.input, observedAt)
      const safe = { ...start, run: c.run, version: c.version, instance: 'cscb_codex78', binding: botStarts().findIndex(s => s.kind === c.kind) + 1,
        selectedAt: c.selectedAt, calledAt: c.calledAt, returnedAt: c.returnedAt, dispatch: 1, firstSeq: c.firstSeq,
        textAt: c.textAt, enterAt: c.enterAt, checkpointAt: c.observedAt, projection }
      scan(JSON.stringify(safe)); captures.push(safe); history.push(c)
    } catch { missing.push(start.kind) }
  }
  return { version: 1, coverage: missing.length ? 'partial' : 'complete', nativeVerdict: 'separate', missing, captures }
}

export const BOT_POLL_ID = /^[1-9]\d{0,9}-[1-9]\d{0,9}$/

/** Only a retry in the same poll can resolve a failure. One-shot successes
 * have nothing to clear. Never journal the assertion arguments. */
export function recordBotAssertion(root: string, leg: string | undefined, reason: string | null, poll?: string) {
  if (leg !== 'exit' && !BOT_LEGS.some(name => name === leg)) return
  const prefix = poll && BOT_POLL_ID.test(poll) ? poll + '\t' : ''
  try {
    const fd = openSync(join(root, `bot-reasons-${leg}.log`),
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
    try {
      const stat = fstatSync(fd)
      if (stat.isFile() && stat.nlink === 1) appendFileSync(fd, prefix + (reason === null ? 'ok' : botReasonLiteral(reason)) + '\n')
    } finally { closeSync(fd) }
  } catch { /* diagnostics must never change the original assertion result */ }
}

export function botReasonLiteral(value: unknown) {
  return BOT_EVIDENCE_FAILURE_REASONS.find(reason => reason === value) ?? BOT_UNKNOWN_REASON
}

/** Private observation positions let journal evidence follow the same unresolved
 * assertions as the headline. Positions and poll identifiers are never exported. */
export function botAssertionState(text: string) {
  type Observation = { line: number; reason: string }
  const active = new Map<string, Observation>()
  const recent = new Set<string>()
  let unexpected: Observation | undefined
  const stale: Observation[] = []
  for (const [index, line] of text.split('\n').entries()) {
    if (!line || line === 'ok') continue
    const tab = line.indexOf('\t')
    const poll = tab > 0 && BOT_POLL_ID.test(line.slice(0, tab)) ? line.slice(0, tab) : ''
    const outcome = poll ? line.slice(tab + 1) : line
    // Reinsert on failure to keep the newest unresolved observation last.
    // Untagged failures share a slot that no successful poll can clear.
    active.delete(poll)
    if (outcome === 'ok') continue
    const reason = botReasonLiteral(outcome)
    const observation = { line: index + 1, reason }
    if (!poll && reason.startsWith('unexpected-tool-prompt:')) unexpected ??= observation
    if (!poll && reason.startsWith('stale-tool-prompt:')) stale.push(observation)
    active.set(poll, observation)
    recent.delete(reason)
    recent.add(reason)
  }
  const selected = stale[0] ?? unexpected ?? [...active.values()].at(-1)
  const unresolved = new Map([...active.values(), ...(unexpected ? [unexpected] : []), ...stale].map(value => [value.line, value]))
  return { selected, unresolved, recent: [...recent].slice(-5), stale }
}

/** Shared by the CI headline and private failure snapshot. */
export function recentReasons(text: string, failedLeg?: string) {
  const { selected, recent, stale } = botAssertionState(text)
  // Preserve repeated prompts as separate observations, even after a successful retry.
  if (stale.length) return { reason: stale[0]!.reason, recent, stale: stale.slice(-512).map(value => value.reason) }
  const reason = selected?.reason ?? BOT_UNKNOWN_REASON
  // A failed leg can end the script without a more specific exit assertion.
  // Only the shell's closed leg name can supply that fallback.
  if (reason === BOT_UNKNOWN_REASON && BOT_LEGS.some(name => name === failedLeg)) {
    return { reason: 'aborted-after-failed-leg', failedLeg, recent }
  }
  return { reason, recent }
}

/** Return the matched constant, never arbitrary exception text or properties. */
export function botEvidenceFailureReason(error: unknown): string {
  try {
    const message = error instanceof Error ? error.message : undefined
    return botReasonLiteral(message)
  } catch { return BOT_UNKNOWN_REASON }
}

export type McpAccess = { kind: 'access'; at: number; line: number; session: string | null; method: string }
export type McpAdmission = { kind: 'admitted'; at: number; line: number; session: string; persona: string }
export type McpLogEvent = McpAccess | McpAdmission | { kind: 'initialized'; at: number; line: number; session: string }
export interface BotServerIdentity { pid: number; startTicks: string; port: number; observedAt: number }

/** Timestamped production logging.ts lines, not terminal text or a new seam. */
export function mcpLogEvents(text: string): McpLogEvent[] {
  requireEvidence(!text || text.endsWith('\n'), 'mcp-recovery-log-invalid')
  const events: McpLogEvent[] = []
  for (const [line, raw] of text.split('\n').entries()) {
    if (!raw.includes('[slack] HTTP ') && !raw.includes('[registry] Mapped MCP session ID ')
      && !/\[slack\] Session ".*" initialized/.test(raw)) continue
    const timed = /^\[([^\]]+)\] (.*)$/.exec(raw), at = Date.parse(timed?.[1] ?? '')
    requireEvidence(timed && Number.isFinite(at), 'mcp-recovery-log-invalid')
    const access = /^\[slack\] HTTP ([A-Z]+) (\/[^ ]*) session=(\(none\)|[A-Za-z0-9_-]{1,128})$/.exec(timed[2])
    const admitted = /^\[registry\] Mapped MCP session ID "([A-Za-z0-9_-]{1,128})" to persona=([a-z0-9_-]+)$/.exec(timed[2])
    const initialized = /^\[slack\] Session "([A-Za-z0-9_-]{1,128})" initialized$/.exec(timed[2])
    requireEvidence(access || admitted || initialized, 'mcp-recovery-log-invalid')
    if (access && access[2] === '/mcp') events.push({ kind: 'access', at, line, method: access[1], session: access[3] === '(none)' ? null : access[3] })
    if (admitted) events.push({ kind: 'admitted', at, line, session: admitted[1], persona: admitted[2] })
    if (initialized) events.push({ kind: 'initialized', at, line, session: initialized[1] })
  }
  requireEvidence(events.every((e, i) => i === 0 || e.at >= events[i - 1].at), 'mcp-recovery-log-invalid')
  return events
}

export function lastMcpAdmission(log: string, key: string): McpAdmission {
  const admission = mcpLogEvents(log).filter((e): e is McpAdmission => e.kind === 'admitted' && e.persona === key).at(-1)
  requireEvidence(admission, 'mcp-recovery-old-admission-missing')
  return admission
}

/** Correlate anonymous init accesses only where the trace is unambiguous.
 * Each first access with a newly issued ID consumes one outstanding init.
 * Overlapping anonymous inits stay unbound for the entire ambiguous group;
 * neither proximity nor the order in which their responses finish resolves it. */
function mcpInitializers(events: McpLogEvent[], previous: McpLogEvent[]) {
  const seen = new Set(previous.flatMap(e => e.session === null ? [] : [e.session]))
  const initializers = new Map<string, McpAccess | undefined>()
  let pending: McpAccess[] = [], ambiguous = false
  for (const event of events) {
    if (event.kind !== 'access') continue
    if (event.method === 'POST' && event.session === null) { pending.push(event); if (pending.length > 1) ambiguous = true }
    if (event.session !== null && !seen.has(event.session)) {
      seen.add(event.session)
      initializers.set(event.session, !ambiguous && pending.length === 1 ? pending[0] : undefined)
      pending.shift()
      if (pending.length === 0) ambiguous = false
    }
  }
  return initializers
}

/** Existing access/admission records plus actual own-turn native evidence.
 * The observer supplies a log slice cut while the old server was stopped.
 * A changed server process has a fresh in-memory registry: server.ts's
 * unknown-session route is pinned by server-startup-wiring.test.ts. */
export function verifyMcpRecovery(input: {
  key: string; before: { server: BotServerIdentity; native: any; log: string; session: string }
  after: { server: BotServerIdentity; native: any; log: string }
  journal: readonly any[]; seq: number; turn: string; takeAt: number; completeAt: number
  native: readonly { at: number; value: any }[]; slack: readonly any[]; replyText: string
}) {
  const { before, after, key, takeAt, completeAt } = input
  for (const s of [before.server, after.server]) requireEvidence(Number.isSafeInteger(s.pid) && s.pid > 0
    && /^[1-9][0-9]*$/.test(s.startTicks) && Number.isSafeInteger(s.port) && s.port > 0 && s.port <= 65535
    && Number.isFinite(s.observedAt), 'mcp-recovery-server-identity-invalid')
  requireEvidence(before.server.pid !== after.server.pid || before.server.startTicks !== after.server.startTicks, 'mcp-recovery-server-unchanged')
  requireEvidence(before.server.port === after.server.port, 'mcp-recovery-port-changed')
  requireEvidence(before.native.instance_id === `cscb_${key}` && before.native.instance_id === after.native.instance_id
    && before.native.agent === 'codex' && after.native.agent === 'codex' && before.native.session_id
    && before.native.session_id === after.native.session_id && before.native.started_at && before.native.started_at === after.native.started_at
    && before.native.jsonl_path && before.native.jsonl_path === after.native.jsonl_path, 'mcp-recovery-native-changed')
  const previous = mcpLogEvents(before.log), old = lastMcpAdmission(before.log, key)
  requireEvidence(old.session === before.session && old.at <= before.server.observedAt, 'mcp-recovery-old-admission-missing')
  const accepted = input.journal.filter(r => r.kind === 'accepted' && !r.compact && r.received_at >= before.server.observedAt).sort((a, b) => a.seq - b.seq)
  const item = accepted.find(r => r.seq === input.seq)
  requireEvidence(item && item === accepted[0] && item.source === 'slack', 'mcp-recovery-input-not-first')
  const delivered = input.journal.filter(r => r.kind === 'delivered' && r.seq === input.seq)
  requireEvidence(after.server.observedAt > before.server.observedAt && Number.isFinite(takeAt) && Number.isFinite(completeAt)
    && item.received_at >= after.server.observedAt && takeAt >= item.received_at && completeAt >= takeAt
    && delivered.length === 1 && delivered[0].at >= takeAt && delivered[0].at <= completeAt, 'mcp-recovery-input-order-invalid')
  const events = mcpLogEvents(after.log).filter(e => e.at <= completeAt)
  const lost = events.find((e): e is McpAccess => e.kind === 'access' && e.method === 'POST' && e.session === old.session && e.at >= takeAt)
  requireEvidence(lost, 'mcp-recovery-old-session-missing')
  const mapped = events.filter((e): e is McpAdmission => e.kind === 'admitted' && e.persona === key)
  if (mapped.length === 0 && events.some(e => e.kind === 'admitted' && e.line > lost.line)) throw new Error('mcp-recovery-persona-changed')
  requireEvidence(mapped.length > 0, 'mcp-recovery-new-admission-missing')
  requireEvidence(mapped.length === 1, 'mcp-recovery-new-admission-ambiguous')
  const admitted = mapped[0]
  requireEvidence(admitted.session !== old.session, 'mcp-recovery-session-reused')
  const init = mcpInitializers(events, previous).get(admitted.session)
  requireEvidence(init, 'mcp-recovery-init-unbound')
  requireEvidence(init.at > takeAt, 'mcp-recovery-init-before-input')
  const initialized = events.filter(e => e.kind === 'initialized' && e.session === admitted.session)
  requireEvidence(init.line > lost.line && initialized.length === 1 && initialized[0].line > init.line
    && admitted.line > initialized[0].line, 'mcp-recovery-init-order-invalid')

  const slack = input.slack.filter(r => Date.parse(r.ts) >= after.server.observedAt && Date.parse(r.ts) <= completeAt)
  let call: NativeTool, post: any
  try {
    const calls = verifyNativeTools(input.native, takeAt, completeAt, ['reply'], { session: after.native.session_id, turn: input.turn })
    post = verifyReplyEffects(calls, slack, { label: key, channel: item.channel, thread: item.ts, text: input.replyText, since: takeAt })
    call = calls[0]
  } catch { throw new Error('mcp-recovery-reply-missing') }
  requireEvidence(!slack.some(r => r.event === 'api' && r.method === 'chat.postMessage' && r !== post
    && (r.label === key || r.thread_ts === item.ts)), 'mcp-recovery-cross-post')
  const postAt = Date.parse(post.ts)
  const request = events.filter((e): e is McpAccess => e.kind === 'access' && e.method === 'POST'
    && (e.session === old.session || e.session === admitted.session) && e.at >= call.at && e.at <= postAt).at(-1)
  requireEvidence(request && request.session === admitted.session && request.line > admitted.line && postAt <= call.resultAt
    && !events.some(e => e.kind === 'access' && e.method === 'POST' && e.session === old.session
      && e.line > admitted.line && e.at <= call.resultAt), 'mcp-recovery-reply-session-invalid')
  return { serverChanged: true, samePort: true, inputBeforeInit: true, oldSessionUsed: true,
    reinitialized: true, samePersona: true, replyOnNewSession: true }
}

type ParseAction = (id: string) => { instanceId: string; requestToken: string; decision: string } | null
type ToolTurn = { phase: string; attachmentTs?: string; item: { channel: string; ts: string; received_at: number }; records: readonly any[] }

export const BOT_SLACK_TOOLS = ['reply', 'react', 'edit_message', 'fetch_messages', 'download_attachment', 'set_channel_delivery']
/** Native operations requested by each turn, independent of permission evidence. */
export function requestedTools(phase: string) {
  if (phase === 'upload') return []
  if (phase === 'download') return ['download_attachment']
  requireEvidence(phase === 'exercise' || phase === 'restore', 'tool-permission-invalid')
  return phase === 'exercise' ? ['edit_message', 'react', 'fetch_messages', 'set_channel_delivery'] : ['set_channel_delivery']
}

function sameRequest(a: any, b: any) {
  return a.request_token === b?.request_token && a.request_id === b.request_id && a.requested_at === b.requested_at
    && a.tool_name === b.tool_name && a.tool_input === b.tool_input
}

/** Failure cleanup only: deny an unexpected router request once. A denial
 * preserves the sticky failed leg; it never qualifies a prompt-free turn. */
export function staleToolName(request: any) {
  return BOT_SLACK_TOOLS.find(t => request.tool_name === `${routerNamespace}__${t}`)
}
export function isRouterToolRequest(request: any) {
  return typeof request?.tool_name === 'string' && request.tool_name.startsWith(`${routerNamespace}__`)
    && request.tool_name.length > `${routerNamespace}__`.length
}
export function staleToolDenial(row: any, request: any, records: readonly any[], parseAction: ParseAction) {
  requireEvidence(row.instance_id === 'cscb_codex78' && row.agent === 'codex' && row.state === 'check_permission'
    && row.permission_requests.filter((r: any) => sameRequest(r, request) && r.decision == null && r.hook_alive).length === 1,
    'permission-request-missing')
  const requestedAt = Date.parse(request.requested_at)
  requireEvidence(isRouterToolRequest(request) && request.request_token && Number.isSafeInteger(request.request_id)
    && request.request_id > 0 && Number.isFinite(requestedAt) && request.decision == null && request.hook_alive === true,
    'tool-permission-invalid')
  try { JSON.parse(request.tool_input) } catch { throw new Error('tool-permission-invalid') }
  const prompts = records.filter(r => r.event === 'api' && r.method === 'chat.postMessage' && Date.parse(r.ts) >= requestedAt
    && r.blocks?.some((b: any) => b.elements?.some((e: any) => parseAction(e.action_id ?? '')?.requestToken === request.request_token)))
  const prompt = prompts[0]
  requireEvidence(prompts.length === 1 && prompt.label === 'codex78' && prompt.channel === 'C0CODEX78'
    && prompt.thread_ts === undefined && prompt.answer === 'ok' && prompt.response_ts
    && prompt.blocks.some((b: any) => b.text?.text?.includes(request.tool_name)), 'permission-destination-invalid')
  const buttons = prompt.blocks.flatMap((b: any) => b.elements ?? [])
  const buttonFor = (decision: 'allow' | 'deny') => buttons.find((b: any) => {
    const action = parseAction(b.action_id ?? '')
    return b.type === 'button' && action?.decision === decision && action.instanceId === 'cscb_codex78'
      && action.requestToken === request.request_token
  })
  const allow = buttonFor('allow'), deny = buttonFor('deny')
  requireEvidence(buttons.length === 2 && allow && deny, 'permission-action-missing')
  const click = { label: prompt.label, interactive: { type: 'block_actions', user: { id: 'U0HUMAN78' },
    channel: { id: prompt.channel }, message: { ts: prompt.response_ts }, actions: [{ type: 'button', action_id: deny.action_id }] } }
  return { click, reason: botReasonLiteral('stale-tool-prompt:' + (staleToolName(request) ?? 'unknown')) }
}

/** Read complete per-turn populations: preapproval removes permissions,
 * never native calls, their order, exact arguments or successful results. */
export function verifyPromptFreeTools(turn: ToolTurn, row: { permission_requests: readonly unknown[]; unproven_requests: readonly unknown[] },
  native: readonly NativeTool[], trail: readonly any[]) {
  const { phase, item } = turn
  const names = requestedTools(phase)
  const current = turn.records.filter(r => Date.parse(r.ts) >= item.received_at)
  const events = trail.filter(r => r.instance_id === 'cscb_codex78' && Date.parse(r.ts) >= item.received_at)
  requireEvidence(row.permission_requests.length === 0 && row.unproven_requests.length === 0
    && !current.some(r => r.event === 'api' && r.method === 'chat.postMessage' && r.blocks?.some((b: any) => b.elements?.length))
    && !current.some(r => r.event === 'push' && r.event_type === 'block_actions')
    && !events.some(r => r.event_name === 'PermissionRequest' || r.hook_event === 'PermissionRequest' || r.event === 'ad.decide.called'),
    'tool-permission-count-invalid')
  requireEvidence(events.some(r => r.event === 'ad.hook.fired' && r.event_name === 'Stop'), 'ad-completion-trail-missing')
  const expected = phase === 'exercise' ? ['reply', ...names, 'reply'] : [...names, 'reply']
  requireEvidence(isDeepStrictEqual(native.map(c => c.name), expected), 'native-tool-result-invalid')
  const posts = current.filter(r => r.event === 'api' && r.method === 'chat.postMessage' && r.label === 'codex78'
    && r.channel === item.channel && r.thread_ts === undefined && r.answer === 'ok' && r.text === 'TOOLS78-FIRST')
  for (const call of native) {
    if (call.name === 'reply') continue // Destination, files and text are bound by the existing reply/file oracles.
    let args: any
    try { args = JSON.parse(call.arguments) } catch { throw new Error('native-tool-result-invalid') }
    const valid = call.name === 'edit_message' ? posts.length === 1 && !!posts[0].response_ts
        && isDeepStrictEqual(args, { chat_id: item.channel, message_id: posts[0].response_ts, text: 'TOOLS78-EDITED' })
      : call.name === 'react' ? isDeepStrictEqual(args, { chat_id: item.channel, message_id: item.ts, emoji: 'white_check_mark' })
      : call.name === 'fetch_messages' ? args?.channel === item.channel && Object.keys(args).every(k => ['channel', 'limit'].includes(k))
      : call.name === 'download_attachment' ? !!turn.attachmentTs
        && isDeepStrictEqual(args, { chat_id: item.channel, message_id: turn.attachmentTs })
      : args?.channel === item.channel && args.intent === 'assignment' && args.delivery === (phase === 'restore' ? 'all' : 'mentions')
        && typeof args.attempt_id === 'string' && args.attempt_id.trim() && Object.keys(args).length === 4
    requireEvidence(valid, 'native-tool-result-invalid')
  }
}

export function verifyPermission(input: {
  before: any; after: any; instance: string; command: string; decision: 'allow' | 'deny'; prompt: any; click: any; effect: boolean
  parseAction: ParseAction
}) {
  const { before, after, prompt, click } = input
  requireEvidence(before?.request_token && before.request_token === after?.request_token && before.decision == null
    && after.decision === input.decision && after.delivery === 'delivered', 'permission-decision-invalid')
  let tool: any
  try { tool = JSON.parse(before.tool_input) } catch { throw new Error('permission-command-invalid') }
  const command = Array.isArray(tool?.command) ? tool.command.at(-1) : tool?.command ?? tool?.cmd
  requireEvidence(command === input.command, 'permission-command-invalid')
  const blocks = prompt?.blocks
  requireEvidence(Array.isArray(blocks) && blocks.some((b: any) => typeof b?.text?.text === 'string' && b.text.text.includes(input.command)), 'permission-summary-invalid')
  const actions = blocks.flatMap((b: any) => Array.isArray(b.elements) ? b.elements : [])
  requireEvidence(actions.some((a: any) => {
    const parsed = typeof a.action_id === 'string' ? input.parseAction(a.action_id) : null
    return parsed !== null && parsed.requestToken === before.request_token && parsed.instanceId === input.instance && parsed.decision === input.decision
      && click?.event === 'push' && click.actions?.some((clicked: any) => clicked.action_id === a.action_id) && click.message_ts === prompt.response_ts
  }), 'permission-click-invalid')
  requireEvidence(input.effect === (input.decision === 'allow'), 'permission-effect-invalid')
}

export function verifyLegs(records: readonly any[]) {
  requireEvidence(records.length === BOT_LEGS.length, 'required-leg-missing-or-duplicate')
  for (const leg of BOT_LEGS) requireEvidence(records.filter(r => r.leg === leg && r.verdict === 'PASS').length === 1, 'required-leg-failed')
  return { legs: BOT_LEGS.length, verdict: 'PASS' as const }
}

/** Fixed failures only, never echo an arbitrary native/Slack/credential value. */
export function safeLegResult(leg: string, passed: boolean) {
  requireEvidence((BOT_LEGS as readonly string[]).includes(leg), 'unknown-leg')
  return { leg: leg as BotLeg, verdict: passed ? 'PASS' : 'FAIL' }
}
