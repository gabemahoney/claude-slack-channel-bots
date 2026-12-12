/** Native evidence only: no transport, terminal parsing or state synthesis.
 * The head clauses are from b49fea93 covered-regression-assertions.ts:10-42;
 * only the pre-issue binding changes under MI decision 8 (option A).
 */
import { createHash } from 'node:crypto'
import { callArgument, trueCallFlag } from '../integration/fixtures/real-case-assertions.ts'
import { receiptTakes, shimCommand, type TranscriptEntry } from '../integration/fixtures/transcript-receipts.ts'
export { coveredAbandonmentProof } from '../integration/fixtures/covered-regression-assertions.ts'

/** Only these fixed oracle reasons may enter the scenario log. */
export class CustodyEvidenceError extends Error {}
function check(value: unknown, reason: string): asserts value { if (!value) throw new CustodyEvidenceError(reason) }
export type CustodyCall = { at: number; ppid?: string; words: string[] }
export type RowObservation = { row: any; at: number }
export type ToolBarrier = {
  before: RowObservation; after: RowObservation; lookupAt: number
  gate: 'seed' | 'head'; nonce: string; entered: { gate: string; nonce: string; at: number }
  released: boolean; ended: boolean; entries: readonly TranscriptEntry[]
  released_other?: Partial<Record<'seed' | 'head', boolean>>
}
export const CUSTODY_TOOL = 'mcp__custody_gate__hold'
export const custodyHash = (text: string) => createHash('sha256').update(text).digest('hex')

export function ownNativeEntries(row: any, entries: readonly TranscriptEntry[]) {
  check(typeof row?.session_id === 'string' && row.session_id.length > 0
    && typeof row.jsonl_path === 'string' && row.jsonl_path.length > 0, 'missing native conversation')
  return entries.filter(e => e.path === row.jsonl_path && e.value?.sessionId === row.session_id
    && e.value.isSidechain !== true && !e.path.includes('/subagents/'))
}

/** The file is an MCP handler observation, not a synthetic AD hook or receipt.
 * Job-3 (Claude 2.1.339) entered the gate without flushing its tool_use. The
 * server's exclusive link-create admits exactly one call: a valid pending
 * entry can stand alone only without conflicting or completed native evidence,
 * observed foreign callers or main-session delegation in this row's bracket.
 * An unflushed foreign call with no transcript remains unattributed.
 */
export function pendingToolProof(barrier: ToolBarrier, instance: string) {
  const { before, after, entered, gate, nonce } = barrier
  // Diagnose native auto-backgrounding even if its synthesized result has
  // already let the authoritative row leave working. Every old check below
  // remains required; this preflight never establishes a pending barrier.
  if (typeof after?.row?.session_id === 'string' && typeof after.row.jsonl_path === 'string') {
    const own = ownNativeEntries(after.row, barrier.entries)
    const ids = new Set(own.flatMap(e => e.value.type === 'assistant' && Array.isArray(e.value.message?.content)
      ? e.value.message.content.filter((b: any) => b.type === 'tool_use' && b.name === CUSTODY_TOOL
        && b.input?.gate === gate && b.input?.nonce === nonce).map((b: any) => b.id) : []))
    check(!own.some(e => Array.isArray(e.value.message?.content) && e.value.message.content.some((b: any) => {
      if (b.type !== 'tool_result' || !ids.has(b.tool_use_id)) return false
      const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content)
        ? b.content.filter((p: any) => p.type === 'text' && typeof p.text === 'string').map((p: any) => p.text).join('\n') : ''
      return /\bmoved to (?:the )?background\b/i.test(text)
    })), 'native gate auto-backgrounded')
  }
  check(Number.isFinite(before.at) && before.at <= barrier.lookupAt && barrier.lookupAt <= after.at,
    'barrier observations do not bracket lookup')
  for (const observation of [before, after]) {
    const row = observation.row
    check(row?.instance_id === instance && row.agent === 'claude' && row.busy_send === 'covered'
      && row.state === 'working', 'barrier lacks own authoritative working row')
    for (const field of ['session_id', 'jsonl_path', 'cwd']) {
      check(typeof row[field] === 'string' && row[field].length > 0 && row[field] === before.row[field],
        'barrier changed native conversation')
    }
  }
  check(entered?.gate === gate && entered.nonce === nonce && /^[a-f0-9-]{36}$/.test(nonce)
    && Number.isFinite(entered.at) && entered.at <= before.at && !barrier.released && !barrier.ended,
    'native gate is absent, foreign or no longer pending')
  const own = ownNativeEntries(after.row, barrier.entries)
  const uses = own.flatMap(e => e.value.type === 'assistant' && e.value.message?.role === 'assistant'
    && !e.value.isApiErrorMessage && Array.isArray(e.value.message.content)
    ? e.value.message.content.filter((b: any) => b.type === 'tool_use' && b.name === CUSTODY_TOOL
      && b.input?.gate === gate && b.input?.nonce === nonce).map((b: any) => ({ entry: e, id: b.id })) : [])
  check(uses.length <= 1, 'native gate tool call missing or duplicated')
  if (uses.length === 0) {
    const blocks = (e: TranscriptEntry): any[] => Array.isArray(e.value.message?.content) ? e.value.message.content : []
    check(!before.row.isSidechain && !after.row.isSidechain && !after.row.jsonl_path.includes('/subagents/')
      && !barrier.entries.some(e => e.path === after.row.jsonl_path && e.value?.sessionId === after.row.session_id
        && e.value.isSidechain === true), 'native gate entry has a sidechain conversation')
    const ownSet = new Set(own)
    check(!barrier.entries.some(e => !ownSet.has(e) && e.value?.type === 'assistant'
      && blocks(e).some(b => b.type === 'tool_use' && b.name === CUSTODY_TOOL
        && (b.input?.gate === gate || b.input?.nonce === nonce))), 'native gate entry has a foreign custody call')
    // The barrier carries no seed-send time. Use the authoritative covered row's
    // launch/start as the conservative lower bound; an unknown start excludes
    // no observed delegation. Old delegation before that start is unrelated.
    const start = Date.parse(after.row.launch_started_at ?? after.row.started_at)
    check(!own.some(e => e.value.type === 'assistant'
      && (!Number.isFinite(e.at) || e.at <= entered.at && (!Number.isFinite(start) || e.at >= start))
      && blocks(e).some(b => b.type === 'tool_use' && ['Task', 'Agent'].includes(b.name))),
    'native gate entry has main-session delegation')
    const custodyUses = own.flatMap(e => e.value.type === 'assistant'
      ? blocks(e).filter(b => b.type === 'tool_use' && b.name === CUSTODY_TOOL) : [])
    const toolUses = own.flatMap(e => blocks(e).filter(b => b.type === 'tool_use'))
    const results = own.flatMap(e => blocks(e).filter(b => b.type === 'tool_result').map(block => ({ entry: e, block })))
    const completedResults = new Set<any>()
    const conflictingUses = custodyUses.filter(use => {
      if (gate !== 'head' || use.input?.gate !== 'seed' || use.input?.nonce !== nonce
        || barrier.released_other?.seed !== true || typeof use.id !== 'string' || use.id.length === 0
        || toolUses.filter(call => call.id === use.id).length !== 1) return true
      const bound = results.filter(result => result.block.tool_use_id === use.id)
      if (bound.length !== 1 || !Number.isFinite(bound[0]!.entry.at) || bound[0]!.entry.at >= entered.at) return true
      const result = bound[0]!.block, content = result.content
      const text = typeof content === 'string' ? content : Array.isArray(content) && content.length === 1
        && content[0]?.type === 'text' ? content[0].text : undefined
      // Exact success response from custody-gate-mcp.ts's hold handler.
      if (result.is_error !== undefined && result.is_error !== false
        || text !== 'The requested gate was released. Acknowledge and end your turn.') return true
      completedResults.add(result)
      return false
    })
    // Only the released seed with one prior successful own result is complete.
    check(conflictingUses.length === 0, 'native gate entry conflicts with a custody tool call')
    check(!own.some(e => blocks(e).some(b => {
      if (b.type !== 'tool_result' || completedResults.has(b)) return false
      const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content)
        ? b.content.filter((p: any) => p.type === 'text' && typeof p.text === 'string').map((p: any) => p.text).join('\n') : ''
      return /\b(?:mcp__custody_gate__hold|custody_gate[\/._ ]hold|native gate|requested gate was released|invalid gate request)\b/i.test(text)
    })), 'native gate entry has a custody tool result')
    const afterEntry = own.filter(e => e.value.type === 'assistant' && (!Number.isFinite(e.at) || e.at >= entered.at))
    check(!afterEntry.some(e => ['end_turn', 'stop_sequence'].includes(e.value.message?.stop_reason)),
      'native gate entry turn already ended')
    check(!afterEntry.some(e => e.value.isApiErrorMessage || e.value.error || e.value.isSynthetic
      || e.value.message?.model === '<synthetic>'), 'native gate entry has an API-error or synthetic assistant')
    return { tool_id: null, tool_uuid: null, session_id: after.row.session_id, evidence: 'gate-entry' as const }
  }
  const use = uses[0]!
  check(typeof use.id === 'string' && use.id.length > 0 && typeof use.entry.value.uuid === 'string'
    && use.entry.value.uuid.length > 0 && Number.isFinite(use.entry.at) && use.entry.at <= before.at,
    'native gate lacks timed tool identity')
  check(!own.some(e => Array.isArray(e.value.message?.content)
    && e.value.message.content.some((b: any) => b.type === 'tool_result' && b.tool_use_id === use.id)),
  'native gate already has a tool result')
  check(!own.some(e => e.offset > use.entry.offset && e.value.type === 'assistant'
    && ['end_turn', 'stop_sequence'].includes(e.value.message?.stop_reason)), 'native gate turn already ended')
  return { tool_id: use.id, tool_uuid: use.entry.value.uuid, session_id: after.row.session_id, evidence: 'transcript' as const }
}

export function seedBindingProof(lookup: any, pair: { caller_uuid: string; delivery_request_id: string }, row: any) {
  const r = lookup?.result
  check(lookup?.lookup === 'found' && r?.caller_uuid === pair.caller_uuid && r.request_id === pair.delivery_request_id
    && r.instance_id === row.instance_id && r.session_id === row.session_id && r.final === true
    && (r.class === 'delivered_confirmed' || r.class === 'sent_unconfirmed'
      && ['handed_over_not_proven', 'wait_turn_raced'].includes(r.reason))
    && typeof r.launch_token === 'string' && r.launch_token.length > 0, 'seed lacks exact issued launch/session binding')
  return r.launch_token as string
}

export function coveredCustodyProof(journal: any[], calls: CustodyCall[], row: any, lookup: any,
  instance: string, seq: number, final: boolean, launch: string, barrier?: ToolBarrier, sendMode: 'steer_turn' | 'wait_turn' = 'steer_turn') {
  check(row?.instance_id === instance && row.busy_send === 'covered' && row.agent === 'claude', 'missing own actual covered row')
  check(typeof row.session_id === 'string' && row.session_id.length > 0, 'missing own session')
  const records = journal.filter(r => r.seq === seq)
  const accepted = records.filter(r => r.kind === 'accepted' && !r.compact)
  const fixed = records.filter(r => r.kind === 'fixed')
  const submitted = records.filter(r => r.kind === 'submitted')
  const delivered = records.filter(r => r.kind === 'delivered')
  check(accepted.length === 1 && fixed.length === 1 && fixed[0].parts.length === 1 && submitted.length === 1, 'missing exact single-part custody history')
  const intent = submitted[0], result = lookup?.result
  check(intent.instance_id === instance && intent.session_id === row.session_id, 'submitted intent has foreign ownership/session')
  check(lookup?.lookup === 'found' && result?.instance_id === instance && result.caller_uuid === intent.caller_uuid
    && result.request_id === intent.delivery_request_id, 'foreign/missing AD Result')
  check(result.final === final, 'wrong AD Final boundary')
  check(typeof launch === 'string' && launch.length > 0, 'missing independent launch binding')
  // Every non-Final checkpoint is taken while the seed is still pending,
  // independently of whether AD has already issued the copy.
  if (!final) {
    check(barrier && barrier.gate === 'seed', 'non-Final custody needs a live seed barrier')
    pendingToolProof(barrier, instance)
    check(barrier.after.row.session_id === row.session_id && barrier.after.row.jsonl_path === row.jsonl_path
      && barrier.before.at <= accepted[0].received_at && accepted[0].received_at <= intent.at
      && intent.at <= barrier.lookupAt, 'custody admission was outside the native barrier')
  }
  // AD 3c6291e9 docs/caller-contract.md, "Message Results", lines 593-594:
  // `instance_id`: the original target. `launch_token` (null) and `session_id`
  // (omitted) name the launch and session it was actually handed to, once it is.
  if (!final && ['held', 'queued'].includes(result.class)) {
    check((result.session_id === undefined || result.session_id === row.session_id)
      && (result.launch_token === null || result.launch_token === launch), 'unissued Result carries a foreign binding')
  } else {
    check(result.session_id === row.session_id && result.launch_token === launch, 'issued Result lacks exact session/launch binding')
  }
  const sends = calls.filter(c => shimCommand(c.words).verb === 'send-keys' && callArgument(c, '--instance-id') === instance)
  check(sends.every(c => callArgument(c, '--send-mode') === sendMode && trueCallFlag(c, '--confirmed-delivery')
    && !shimCommand(c.words).args.some(a => ['--key', '--no-enter'].some(f => a === f || a.startsWith(f + '=')))), 'covered path used raw keys')
  const own = calls.filter(c => shimCommand(c.words).verb === 'send-keys' &&
    (callArgument(c, '--delivery-request-id') === intent.delivery_request_id || callArgument(c, '--text') === fixed[0].parts[0]))
  check(own.length === 1 && callArgument(own[0]!, '--instance-id') === instance && callArgument(own[0]!, '--caller-uuid') === intent.caller_uuid
    && callArgument(own[0]!, '--text') === fixed[0].parts[0] && own[0]!.at >= intent.at, 'send lacks its exact durable intent')
  check(!records.some(r => ['sent', 'refused', 'submission-blocked'].includes(r.kind)), 'covered history escaped into legacy or refused work')
  if (final) {
    check(result.class === 'delivered_confirmed' || result.class === 'sent_unconfirmed'
      && ['handed_over_not_proven', 'wait_turn_raced'].includes(result.reason), 'Final is not a completing hand-over')
    check(delivered.length === 1 && delivered[0].receipt?.path === 'agent-director:get-delivery'
      && delivered[0].receipt.uuid === intent.delivery_request_id && delivered[0].ad?.session_id === result.session_id
      && delivered[0].ad.launch_token === result.launch_token && delivered[0].ad.evidence_kind === (result.evidence_kind ?? null), 'delivered record is not bound to AD Final')
  } else {
    check(['held', 'queued', 'sent_unconfirmed'].includes(result.class) && delivered.length === 0
      && !records.some(r => r.kind === 'abandoned'), 'non-Final head was closed')
  }
  return { records, text: fixed[0].parts[0] as string, intent }
}

export function nativeCustodyTakes(row: any, entries: readonly TranscriptEntry[], journal: any[]) {
  const takes = receiptTakes(ownNativeEntries(row, entries)).filter(e => e.kind === 'covered-take-in')
  return takes.flatMap(e => {
    const matches = journal.filter(r => r.kind === 'fixed' && r.parts?.includes(e.text))
    if (!matches.length) return [] // harness seed, outside the CSCB queue
    check(matches.length === 1 && typeof e.text === 'string' && typeof e.value.uuid === 'string'
      && e.value.uuid.length > 0 && Number.isFinite(e.at), 'ambiguous or untimed native intake')
    const intent = journal.find(r => r.seq === matches[0].seq && r.kind === 'submitted')
    check(intent && intent.session_id === row.session_id && e.at >= intent.at, 'stale/foreign native intake')
    return [{ instance_id: row.instance_id, session_id: row.session_id, command: 'covered-take-in',
      text_hash: custodyHash(e.text), at: e.at }]
  })
}

export function noLegacyHeadReceipt(row: any, entries: readonly TranscriptEntry[], text: string) {
  check(!ownNativeEntries(row, entries).some(e => e.value.type === 'user' && e.value.message?.content === text),
    'covered Final waited for or forged a legacy receipt')
}

function noOpenCustodyWork(journal: any[]) {
  for (const a of journal.filter(r => r.kind === 'accepted' && !r.compact)) {
    const records = journal.filter(r => r.seq === a.seq)
    if (records.some(r => r.kind === 'abandoned')) continue
    const fixed = records.filter(r => r.kind === 'fixed').at(-1)
    check(fixed && new Set(records.filter(r => r.kind === 'delivered').map(r => r.part)).size === fixed.parts.length,
      'queue still has incomplete work')
  }
}

export function custodyQuiet(journal: any[], row: any, successor: number, reminderJournal = journal) {
  check(row?.state === 'waiting' && row.busy_send === 'covered' && row.delivery?.held_count === 0
    && row.delivery.handover_count === 0 && row.delivery.awaiting_turn_start === 0
    && row.delivery.startup_wait === null, 'AD still has native work')
  noOpenCustodyWork(journal)
  const reminder = reminderJournal.filter(r => r.seq === successor && r.kind === 'reply-reminder').at(-1)
  check(reminder && (reminder.state === 'observed' && reminder.row_state === 'waiting'
    || ['nudged', 'replied', 'cancelled'].includes(reminder.state)), 'successor reminder is not quiescent')
}

/** Used only behind the driver's explicit restart checkpoint. The saved quiet
 * journal binds native text to its original intent; only the live compact key
 * proves current durability. Compaction legitimately drops nudged reminders.
 */
export function compactedSuccessorProof(journal: any[], row: any, entries: readonly TranscriptEntry[],
  saved: { seq: number; hash: string; received_at: number; delivered_at: number }, quiet: any,
  key: { chat_id: string; ts: string }) {
  check(Number.isSafeInteger(saved?.seq) && saved.seq >= 0 && /^[a-f0-9]{64}$/.test(saved.hash)
    && Number.isFinite(saved.received_at) && Number.isFinite(saved.delivered_at), 'missing saved successor identity')
  const prior = quiet.journal.filter((r: any) => r.seq === saved.seq)
  const accepted = prior.filter((r: any) => r.kind === 'accepted' && !r.compact)
  check(accepted.length === 1 && accepted[0].key?.chat_id === key.chat_id && accepted[0].key?.ts === key.ts
    && accepted[0].received_at === saved.received_at
    && prior.some((r: any) => r.kind === 'fixed' && r.parts?.length === 1 && custodyHash(r.parts[0]) === saved.hash)
    && prior.some((r: any) => r.kind === 'delivered' && r.at === saved.delivered_at), 'saved successor differs from pre-restart evidence')
  custodyQuiet(quiet.journal, quiet.row.row, saved.seq)
  const keys = journal.filter(r => r.kind === 'accepted' && r.compact === 'key'
    && (r.seq === saved.seq || r.key?.chat_id === key.chat_id && r.key?.ts === key.ts))
  check(keys.length === 1 && keys[0].seq === saved.seq && keys[0].key?.chat_id === key.chat_id && keys[0].key?.ts === key.ts
    && keys[0].received_at === saved.received_at && Number.isFinite(keys[0].delivered_at)
    && keys[0].delivered_at >= keys[0].received_at && keys[0].delivered_at === saved.delivered_at,
  'successor compact key missing, duplicated or changed')
  check(!journal.some(r => r.seq === saved.seq && !(r.kind === 'accepted' && ['key', 'allocation'].includes(r.compact)
    || r.kind === 'reply-reminder' && prior.some((p: any) => JSON.stringify(p) === JSON.stringify(r))))
    && !journal.some(r => r.kind === 'accepted' && !r.compact && r.key?.chat_id === key.chat_id && r.key?.ts === key.ts),
  'successor reopened or delivered again after restart')
  noOpenCustodyWork(journal)
  check(row.instance_id === quiet.row.row.instance_id && row.session_id === quiet.row.row.session_id,
    'restart changed successor native ownership')
  const takes = nativeCustodyTakes(row, entries, [...journal, ...prior])
  const count = (rows: any[]) => rows.filter(t => t.text_hash === saved.hash).length
  check(count(quiet.takes) === 1 && count(takes) === count(quiet.takes), 'successor native intake changed after restart')
  return takes
}

export function abandonmentSurfaceProof(journal: any[], api: any[], seq: number, expected: {
  notice: string; plainNotice: string; channel: string; ts: string; label: string
}) {
  const notices = api.filter(r => r.event === 'api' && r.method === 'chat.postMessage' && r.text === expected.notice)
  check(notices.length > 0, `abandonment notice missing (observed count: ${notices.length})`)
  check(notices.length === 1, `abandonment notice duplicated (observed count: ${notices.length})`)
  check(notices[0].channel === expected.channel && notices[0].label === expected.label
    && (notices[0].thread_ts ?? '') === '', `abandonment notice misrouted (observed count: ${notices.length})`)
  const plain = api.filter(r => r.event === 'api' && r.method === 'chat.postMessage' && r.text === expected.plainNotice)
  check(plain.length === 0, `plain abandonment notice forbidden (observed count: ${plain.length})`)
  const reactions = api.filter(r => r.event === 'api' && r.timestamp === expected.ts && r.channel === expected.channel)
  check(reactions.filter(r => r.method === 'reactions.add' && r.name === 'c8_queued').length === 1
    && !reactions.some(r => r.method === 'reactions.add' && r.name === 'c8_done'
      || r.method === 'reactions.remove' && r.name === 'c8_queued'), 'abandoned head reaction claimed delivery')
  check(!journal.some(r => r.reminder_for === seq), 'abandoned head acquired a reply reminder')
}
