/** Fixture records, never pane contents or agent readiness. */
import { createHash } from 'node:crypto'

export interface QueueRow {
  kind: string; seq: number; compact?: string; parts?: string[]; channel?: string; ts?: string
  sender?: string; reminder_for?: unknown; part?: number; attempt?: number; send_kind?: string; at?: number; released_at?: number
  instance_id?: string; session_id?: string; delivery_request_id?: string
  receipt?: { path: string; uuid?: string }; ad?: { session_id?: string }
  hold?: { on: 'memory' | 'post'; root_unknown?: boolean }
}
export interface HookRecord {
  command: string; event?: string; text_hash?: string; at?: string; instance_id?: string; session_id?: string; wake_id?: string
}
export interface SubmissionIssue {
  reason: string; identity: string; at: string; matches: { seq: number; part: number; sent: QueueRow[] }[]
}
export function textHash(text: string): string { return createHash('sha256').update(text).digest('hex') }

function identities(queue: QueueRow[]) {
  queue = [...new Map(queue.map(row => [JSON.stringify(row), row])).values()]
  const accepted = new Set(queue.filter(r => r.kind === 'accepted' && !r.compact).map(r => r.seq))
  const parts = new Map<string, { identity: string; seq: number; part: number; sent: QueueRow[] }>()
  for (const row of queue) if (row.kind === 'fixed' && accepted.has(row.seq)) {
    row.parts?.forEach((text, i) => {
      const identity = textHash(text), key = `${row.seq}:${i + 1}:${identity}`
      parts.set(key, { identity, seq: row.seq, part: i + 1,
        sent: queue.filter(r => r.kind === 'sent' && r.seq === row.seq) })
    })
  }
  return [...parts.values()]
}
export function auditSubmissions(queue: QueueRow[], hooks: HookRecord[]): SubmissionIssue[] {
  const parts = identities(queue), submitted = hooks.filter(r => r.command === 'submitted')
  const mapped = submitted.map(row => ({ row,
    matches: parts.filter(p => p.identity === row.text_hash).map(({ identity: _, ...part }) => part) }))
  const counts = new Map<string, number>()
  for (const { matches } of mapped) if (matches.length === 1) {
    const key = `${matches[0]!.seq}:${matches[0]!.part}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return mapped.flatMap(({ row, matches }) => {
    const reason = matches.length !== 1 ? (matches.length ? 'ambiguous' : 'unmatched') :
      counts.get(`${matches[0]!.seq}:${matches[0]!.part}`)! > 1 ? 'duplicate' : undefined
    return reason ? [{ reason, identity: row.text_hash ?? 'absent', at: row.at ?? 'absent', matches }] : []
  })
}
function unfinishedAccepted(queue: QueueRow[], receipts: HookRecord[], parts: ReturnType<typeof identities>, row?: WorkerRow, hooks: HookRecord[] = []): QueueRow[] {
  const accepted = [...new Map(queue.filter(r => r.kind === 'accepted' && !r.compact).map(r => [r.seq, r])).values()]
  return accepted.filter(item => {
    const facts = queue.filter(r => r.seq === item.seq)
    if (facts.some(r => ['withdrawn', 'abandoned', 'hold-withdrawn'].includes(r.kind))) return false
    const hold = item.hold
    const resolved = facts.some(r => ['released', 'fixed', 'sent', 'delivered'].includes(r.kind) ||
      (r.kind === 'accepted' && r.released_at !== undefined))
    // Unresolved Memory Holds (including parked unknown-root Post Holds) do
    // not occupy FIFO. An unresolved Post Hold still blocks later work.
    if (hold && !resolved && (hold.on === 'memory' ||
      (hold.root_unknown && facts.some(r => r.kind === 'parked')))) return false
    const fixed = facts.find(r => r.kind === 'fixed')
    if (!fixed) return true // Preparation has not completed; the item is still unfinished.
    return parts.filter(p => p.seq === item.seq).some(p =>
      !receipts.some(h => h.text_hash === p.identity && (row?.busy_send !== 'covered' ||
        facts.some(r => r.kind === 'submitted' && 'session_id' in r && r.session_id === h.session_id &&
          'instance_id' in r && r.instance_id === h.instance_id && r.part === p.part))) &&
      !(row?.busy_send === 'covered'
        ? facts.some(r => r.kind === 'delivered' && r.part === p.part &&
          coveredReceiptPart(row, queue, hooks, r, fixed.parts![p.part - 1]!)?.event === 'none' &&
          coveredPartCompletion(row, queue, hooks, r, fixed.parts![p.part - 1]!) !== undefined)
        : facts.some(r => r.kind === 'delivered' && r.part === p.part)))
  }).sort((a, b) => a.seq - b.seq)
}
/** Input observations only: collecting these never adds an AD read or authorizes a receipt. */
export interface ReceiptQueueRead {
  file: 'live' | 'archive'
  read_started_at: number; read_finished_at: number
  before: ReceiptFileIdentity | null; after: ReceiptFileIdentity | null; path_after: ReceiptFileIdentity | null
  bytes: number; complete_bytes: number; last_line_complete: boolean | null
  absent?: boolean
}
interface ReceiptFileIdentity { dev: number; ino: number; size: number; mtime_ms: number }
export interface ReceiptPairingEvidence {
  local_hooks: HookRecord[]
  read_order: { stage: string; started_at: number; finished_at: number }[]
  queue_reads: ReceiptQueueRead[]
  redact: (text: string) => string
}
export function pairReceipt(queue: QueueRow[], hooks: HookRecord[], target?: { channel: string; ts: string }, row?: WorkerRow,
  evidence?: ReceiptPairingEvidence): HookRecord | undefined {
  try { return pairReceiptInput(queue, hooks, target, row) }
  catch (error) {
    // Rendering and stderr failures must never replace the original error.
    try {
      if (evidence) console.error('stub-receipt-evidence: ' + JSON.stringify(receiptFailureEvidence(queue, hooks, target, row, evidence, error)))
    } catch { /* observation only */ }
    throw error
  }
}
function pairReceiptInput(queue: QueueRow[], hooks: HookRecord[], target?: { channel: string; ts: string }, row?: WorkerRow): HookRecord | undefined {
  if (row?.busy_send === 'covered') hooks = hooks.filter(h => h.instance_id === row.instance_id)
  const submitted = hooks.filter(r => r.command === 'submitted'), receipts = hooks.filter(r => r.command === 'receipt' || row?.busy_send === 'covered' && r.command === 'receipt-only')
  // Check all submission identities even when older accepted rows compacted.
  if (submitted.some((r, i) => submitted.findIndex(s => s.text_hash === r.text_hash) !== i)) {
    throw new Error('already-receipted-or-duplicate submission')
  }
  const duplicates = auditSubmissions(queue, hooks).filter(issue => issue.reason === 'duplicate')
  if (duplicates.length) throw Object.assign(new Error('duplicate accepted item submission'), { issues: duplicates })
  const held = submitted.find(h => (row?.busy_send !== 'covered' || h.session_id === row.session_id) &&
    !receipts.some(receipt => receipt.text_hash === h.text_hash && (row?.busy_send !== 'covered' || receipt.session_id === h.session_id)))
  if (!held) return undefined
  const parts = identities(queue), matches = parts.filter(p => p.identity === held.text_hash)
  if (matches.length !== 1) throw new Error('text-matching-no-unique-accepted-item')
  const wanted = target ? queue.filter(r => r.kind === 'accepted' && !r.compact && r.channel === target.channel && r.ts === target.ts) :
    unfinishedAccepted(queue, receipts, parts, row, hooks).slice(0, 1)
  if (new Set(wanted.map(r => r.seq)).size !== 1 || !wanted.some(r => r.seq === matches[0]!.seq)) {
    throw Object.assign(new Error('not-yet-released item held instead of requested item'), {
      issues: [{ reason: 'not-yet-released', identity: held.text_hash, at: held.at,
        matches: matches.map(({ identity: _, ...part }) => part) }],
    })
  }
  return held
}

/** Closed metadata projection: never pass text, free errors or arbitrary fields to stderr. */
function receiptMetadata(value: object, fields: string[], redact: (text: string) => string): Record<string, unknown> {
  const enums: Record<string, readonly string[]> = {
    kind: ['accepted', 'fixed', 'sent', 'submitted', 'delivered', 'refused', 'withdrawn', 'abandoned', 'hold-withdrawn', 'released', 'parked', 'reply-reminder'],
    command: ['submitted', 'receipt'], event: ['UserPromptSubmit', 'FileChanged', 'Stop', 'none'],
    compact: ['key', 'allocation'], send_kind: ['text', 'enter'],
  }
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields.includes(key)).map(([key, value]) => {
    const valid = enums[key] ? enums[key].includes(value) : key === 'text_hash' ? typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) :
      key === 'busy_send' ? typeof value === 'string' :
      key === 'session_id' ? typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value) :
      key === 'instance_id' ? typeof value === 'string' && /^cscb_[a-z0-9_]+$/.test(value) :
      key === 'channel' ? typeof value === 'string' && /^[CDG][A-Z0-9]+$/.test(value) :
      typeof value === 'number' && Number.isFinite(value) || typeof value === 'string' && /^\d{1,16}(\.\d{1,9})?$/.test(value)
    return [key, valid ? evidenceWord(value, redact) : invalidEvidence(value)]
  }))
}
function receiptQueueImage(queue: QueueRow[], redact: (text: string) => string): object[] {
  const grouped = new Map<number, QueueRow[]>()
  for (const row of queue) {
    if (!grouped.has(row.seq)) grouped.set(row.seq, [])
    grouped.get(row.seq)!.push(row)
  }
  return [...grouped].map(([seq, rows]) => ({ seq: receiptMetadata({ seq }, ['seq'], redact).seq,
    storage: [...new Set(rows.filter(r => r.kind === 'accepted').map(r => !r.compact ? 'full' :
      ['key', 'allocation'].includes(r.compact) ? r.compact : invalidEvidence(r.compact)))],
    state: rows.map(r => receiptMetadata(r, ['kind', 'compact', 'received_at', 'released_at', 'delivered_at',
      'at', 'channel', 'ts', 'part', 'attempt', 'send_kind', 'instance_id', 'session_id'], redact)),
    fixed_parts: rows.filter(r => r.kind === 'fixed').flatMap(r => r.parts?.map((text, i) => typeof text === 'string'
      ? { part: i + 1, bytes: Buffer.byteLength(text), text_hash: textHash(text) }
      : { part: i + 1, invalid: invalidEvidence(text) }) ?? []),
  }))
}
function receiptFailureEvidence(queue: QueueRow[], all: HookRecord[], target: { channel: string; ts: string } | undefined,
  row: WorkerRow | undefined, evidence: ReceiptPairingEvidence, error: unknown): object {
  const covered = row?.busy_send === 'covered'
  const hooks = covered ? all.filter(h => h.instance_id === row.instance_id) : all
  const submitted = hooks.filter(h => h.command === 'submitted'), receipts = hooks.filter(h => h.command === 'receipt')
  const held = submitted.filter(h => (!covered || h.session_id === row?.session_id) &&
    !receipts.some(r => r.text_hash === h.text_hash && (!covered || r.session_id === h.session_id)))
  const parts = identities(queue)
  const hook = (h: HookRecord) => receiptMetadata(h, ['command', 'event', 'text_hash', 'at', 'instance_id', 'session_id'], evidence.redact)
  const projectedHooks = (hs: HookRecord[]) => hs.filter(h => ['submitted', 'receipt'].includes(h.command)).map(hook)
  const reason = error instanceof Error ? error.message.split(' ')[0]! : ''
  const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null
  const fileIdentity = (v: ReceiptFileIdentity | null) => v &&
    ({ dev: number(v.dev), ino: number(v.ino), size: number(v.size), mtime_ms: number(v.mtime_ms) })
  return { event: 'receipt-pairing-failure',
    reason: ['already-receipted-or-duplicate', 'duplicate', 'text-matching-no-unique-accepted-item', 'not-yet-released'].includes(reason) ? reason : 'pairing-error',
    row: receiptMetadata(row ?? {}, ['instance_id', 'session_id', 'busy_send'], evidence.redact), route: covered ? 'covered' : 'legacy',
    target: target ? receiptMetadata(target, ['channel', 'ts'], evidence.redact) : null,
    read_order: evidence.read_order.map(r => ({
      stage: ['local-hooks', 'queue', 'all-session-hooks', 'reuse-local-hooks'].includes(r.stage) ? r.stage : 'invalid',
      started_at: number(r.started_at), finished_at: number(r.finished_at) })),
    queue_reads: evidence.queue_reads.map(r => ({ file: ['live', 'archive'].includes(r.file) ? r.file : 'invalid',
      read_started_at: number(r.read_started_at), read_finished_at: number(r.read_finished_at),
      before: fileIdentity(r.before), after: fileIdentity(r.after), path_after: fileIdentity(r.path_after),
      bytes: number(r.bytes), complete_bytes: number(r.complete_bytes),
      last_line_complete: typeof r.last_line_complete === 'boolean' ? r.last_line_complete : null,
      ...(r.absent === true ? { absent: true } : {}) })),
    local_hooks: projectedHooks(evidence.local_hooks), all_session_hooks: covered ? projectedHooks(all) : null,
    held: held.map(h => { const matches = parts.filter(p => p.identity === h.text_hash)
      .map(p => ({ seq: receiptMetadata(p, ['seq'], evidence.redact).seq, part: p.part }))
      return { ...hook(h), match_count: matches.length, matches } }),
    identity_counts: { full_accepted: new Set(queue.filter(r => r.kind === 'accepted' && !r.compact).map(r => r.seq)).size,
      fixed_parts: parts.length, submitted: submitted.length, receipt: receipts.length, held: held.length },
    identities: parts.map(p => ({ seq: receiptMetadata(p, ['seq'], evidence.redact).seq, part: p.part, text_hash: p.identity })),
    queue: receiptQueueImage(queue, evidence.redact),
  }
}

/** Route selection is always an observed AD row, never a queue-shape guess.
 * Older AD rows omit busy_send and therefore use its legacy input contract. */
export interface WorkerEvidence { row: WorkerRow; hooks: HookRecord[]; results?: DeliveryObservation[] }
export interface WorkerRow { busy_send?: string; instance_id: string; session_id: string; jsonl_path?: string }
export interface DeliveryObservation {
  caller_uuid: string; delivery_request_id: string; at: number
  lookup: string; result: null | { caller_uuid?: string; request_id?: string; instance_id?: string;
    class: string; final: boolean; resend_safe: boolean; launch_token?: string | null }
}
/** AD's confirmed pair names exactly one Message, not one Result per hash.
 * Repeated observations of the same owner may be deduplicated; different
 * queue item/part owners must never share that evidence. */
function confirmedPairsHaveSingleOwner(queue: readonly any[]): boolean {
  const owners = new Map<string, string>()
  for (const intent of queue) {
    if (intent.kind !== 'submitted' || typeof intent.caller_uuid !== 'string' || !intent.caller_uuid ||
      typeof intent.delivery_request_id !== 'string' || !intent.delivery_request_id) continue
    // AD canonicalizes caller UUID hex case; Message IDs remain case-sensitive.
    const pair = JSON.stringify([intent.caller_uuid.toLowerCase(), intent.delivery_request_id])
    const owner = JSON.stringify([intent.seq, intent.part])
    if (owners.has(pair) && owners.get(pair) !== owner) return false
    owners.set(pair, owner)
  }
  return true
}
/** get-delivery reads AD's durable Result by the exact confirmed pair. It
 * starts no work (AD 4f2b16da pkg/api/get_delivery.go). Intent is not proof. */
export async function observeHeldResults(client: { getDelivery?(pair: { caller_uuid: string; delivery_request_id: string }): Promise<any> },
  queue: readonly any[], now = Date.now): Promise<DeliveryObservation[]> {
  if (!confirmedPairsHaveSingleOwner(queue)) throw new Error('ambiguous confirmed pair ownership')
  const intents = queue.filter(r => r.kind === 'submitted')
  if (intents.length > 256) throw new Error('excessive delivery observations')
  const pairs = [...new Map(intents.filter(r => typeof r.caller_uuid === 'string' && typeof r.delivery_request_id === 'string')
    .map(r => [JSON.stringify([r.caller_uuid, r.delivery_request_id]), r])).values()]
  if (!pairs.length) return []
  if (!client.getDelivery) throw new Error('durable delivery lookup unavailable')
  const observations: DeliveryObservation[] = []
  const deadline = now() + 20000
  for (const { caller_uuid, delivery_request_id } of pairs) {
    if (now() >= deadline) throw new Error('delivery observation deadline')
    const answer = await client.getDelivery({ caller_uuid, delivery_request_id })
    observations.push({ caller_uuid, delivery_request_id, at: now(), lookup: answer?.lookup, result: answer?.result ?? null })
  }
  return observations
}
export function coveredReceiptPart(row: WorkerRow, queue: readonly any[], hooks: HookRecord[], delivered: any, text: string): HookRecord | undefined {
  if (row.busy_send !== 'covered' || delivered.receipt?.path !== 'agent-director:get-delivery' ||
    typeof delivered.receipt.uuid !== 'string' || !delivered.receipt.uuid || !Number.isFinite(delivered.at)) return undefined
  const intent = queue.find(r => r.kind === 'submitted' && r.seq === delivered.seq && r.part === delivered.part &&
    r.delivery_request_id === delivered.receipt.uuid && r.instance_id === row.instance_id &&
    r.session_id === delivered.ad?.session_id && Number.isFinite(r.at) && r.at <= delivered.at &&
    !queue.some(other => other.kind === 'refused' && other.seq === r.seq && other.attempt === r.attempt))
  if (!intent) return undefined
  return hooks.find(h => h.command === 'submitted' && h.instance_id === intent.instance_id && h.session_id === intent.session_id &&
    h.text_hash === textHash(text) && Number.isFinite(Number(h.at)) && Number(h.at) * 1000 >= intent.at)
}
export function workerTypedPart(row: WorkerRow, queue: readonly any[], hooks: HookRecord[], seq: number): boolean {
  if (row.busy_send !== 'covered') return queue.some(r => r.kind === 'sent' && r.seq === seq)
  const fixed = queue.find(r => r.kind === 'fixed' && r.seq === seq)
  return fixed?.parts?.length === 1 && queue.some(r => r.kind === 'submitted' && r.seq === seq && r.part === 1 &&
    r.instance_id === row.instance_id && r.session_id === row.session_id && Number.isFinite(r.at) &&
    typeof r.delivery_request_id === 'string' && r.delivery_request_id.length > 0 &&
    !queue.some(other => other.kind === 'refused' && other.seq === seq && other.attempt === r.attempt) &&
    hooks.some(h => h.command === 'submitted' && h.instance_id === r.instance_id && h.session_id === r.session_id &&
      h.text_hash === textHash(fixed.parts[0]) && Number.isFinite(Number(h.at)) && Number(h.at) * 1000 >= r.at))
}

/** New evidence has an explicit wake identity. For old ordinary records,
 * the stub publishes the whole callback prefix before worker submissions.
 * A later callback therefore bounds the next wake; without callbacks only
 * an own-hash Stop is admissible. Never borrow across that boundary. */
function stopOfWake(take: HookRecord, stop: HookRecord, hooks: HookRecord[], manual: boolean): boolean {
  if (typeof take.wake_id === 'string' && take.wake_id.length > 0) return stop.wake_id === take.wake_id
  if (stop.wake_id) return false
  if (manual) return stop.text_hash === take.text_hash
  const position = hooks.indexOf(take)
  const callbacks = hooks.map((h, index) => ({ h, index })).filter(({ h }) =>
    h.instance_id === take.instance_id && h.session_id === take.session_id && h.command === 'covered-take-in')
  const own = callbacks.filter(({ h, index }) => h.text_hash === take.text_hash && index <= position)
  if (own.length !== 1) return stop.text_hash === take.text_hash
  const next = callbacks.find(({ index }) => index > position)?.index ?? Infinity
  return hooks.indexOf(stop) < next
}
/** Receipt evidence follows the worker take-in, not AD's earlier UPS sighting.
 * Manual FIFO additionally waits for its Stop control; receipt-only can prove
 * receipt without claiming the turn ended. Ordinary receipt is emitted only
 * after append_user_receipt by the covered ordinary transport. */
export function coveredPartCompletion(row: WorkerRow, queue: readonly any[], hooks: HookRecord[], delivered: any,
  text: string, requireStop = false): number | undefined {
  const take = coveredReceiptPart(row, queue, hooks, delivered, text)
  if (!take || !['none', 'UserPromptSubmit'].includes(take.event ?? '')) return undefined
  const manual = take.event === 'UserPromptSubmit'
  const receipt = hooks.find(h => h.instance_id === take.instance_id && h.session_id === take.session_id &&
    h.text_hash === take.text_hash && Number.isFinite(Number(h.at)) && Number(h.at) >= Number(take.at) &&
    (manual ? ['receipt', 'receipt-only'].includes(h.command) : h.command === 'ordinary-receipt' && h.event === 'none'))
  if (!receipt) return undefined
  let completed = Math.max(delivered.at, Number(receipt.at) * 1000)
  if (requireStop) {
    const stop = hooks.find(h => h.instance_id === take.instance_id && h.session_id === take.session_id &&
      (manual ? ['receipt', 'stop'].includes(h.command) : h.command === 'ordinary-stop') && stopOfWake(take, h, hooks, manual) && h.event === 'Stop' &&
      Number.isFinite(Number(h.at)) && Number(h.at) >= Number(receipt.at))
    if (!stop) return undefined
    // FIFO's boundary is receipt + Stop, not when CSCB happened to journal
    // its independent AD delivery observation.
    completed = Math.max(Number(receipt.at) * 1000, Number(stop.at) * 1000)
  }
  return completed
}
function coveredItemCompletion(row: WorkerRow, queue: readonly any[], hooks: HookRecord[], seq: number, requireStop = false): number | undefined {
  const fixed = queue.find(r => r.kind === 'fixed' && r.seq === seq)
  if (!fixed?.parts?.length) return undefined
  const completed = fixed.parts.map((text: string, index: number) => {
    const times = queue.filter(r => r.kind === 'delivered' && r.seq === seq && r.part === index + 1)
      .map(r => coveredPartCompletion(row, queue, hooks, r, text, requireStop)).filter((at): at is number => at !== undefined)
    return times.length ? Math.max(...times) : undefined
  })
  return completed.every((at: number | undefined) => at !== undefined) ? Math.max(...completed) : undefined
}
/** Observable SR-15 facts only. Pair order is physical submitted-record order,
 * including Memory Hold release; current harness lookups cannot establish the
 * engine's historical Proven/Uncertain state. Engine tests own that invariant. */
export function coveredPairOrder(row: WorkerRow, queue: readonly any[], hooks: HookRecord[], seqs: readonly number[],
  complete: boolean, failure: (reason: string) => void = () => {}): boolean {
  const reject = (reason: string) => { failure(reason); return false }
  const scoped = queue.filter(r => seqs.includes(r.seq))
  if (!confirmedPairsHaveSingleOwner(queue) || scoped.some(r => ['refused', 'sent', 'submission-blocked'].includes(r.kind))) return reject('count/head-binding')
  const parts = scoped.filter(r => r.kind === 'fixed').flatMap(r => (r.parts ?? []).map((text: string, i: number) => ({ seq: r.seq, part: i + 1, text })))
  if (seqs.some(seq => scoped.filter(r => r.seq === seq && r.kind === 'fixed').length > 1) ||
    new Set(parts.map(p => textHash(p.text))).size !== parts.length) return reject('count/head-binding')
  const pairs = scoped.filter(r => r.kind === 'submitted')
  if (complete && (!parts.length || pairs.length !== parts.length || seqs.some(seq => !parts.some(p => p.seq === seq)))) return reject('count/head-binding')
  if (parts.some(p => pairs.filter(r => r.seq === p.seq && r.part === p.part).length > 1) ||
    scoped.some(r => r.kind === 'delivered' && !pairs.some(p => p.seq === r.seq && p.part === r.part))) return reject('count/head-binding')
  const worker = hooks.filter(h => h.instance_id === row.instance_id && parts.some(p => textHash(p.text) === h.text_hash))
  if (auditSubmissions(scoped, worker).length || worker.some(h => ['submitted', 'covered-take-in', 'receipt', 'receipt-only', 'ordinary-receipt'].includes(h.command) &&
    !pairs.some(p => parts.some(part => part.seq === p.seq && part.part === p.part && textHash(part.text) === h.text_hash)))) return reject('count/head-binding')
  const streams: (number | undefined)[][] = [[], [], [], [], []]
  const deliveredOrder: number[] = []
  for (const intent of pairs) {
    const part = parts.find(p => p.seq === intent.seq && p.part === intent.part)
    if (!part || intent.instance_id !== row.instance_id || typeof intent.session_id !== 'string' || !intent.session_id || !Number.isFinite(intent.at)) return reject('count/head-binding')
    const hs = worker.filter(h => h.text_hash === textHash(part.text))
    if (hs.some(h => h.session_id !== intent.session_id || !Number.isFinite(Number(h.at)))) return reject('count/head-binding')
    const takes = hs.filter(h => h.command === 'covered-take-in'), submits = hs.filter(h => h.command === 'submitted')
    const receipts = hs.filter(h => ['receipt', 'receipt-only', 'ordinary-receipt'].includes(h.command))
    const deliveries = scoped.filter(r => r.kind === 'delivered' && r.seq === intent.seq && r.part === intent.part)
    if (takes.length > 1 || submits.length > 1 || receipts.length > 1 || deliveries.length > 1 ||
      (complete && (submits.length !== 1 || receipts.length !== 1 || deliveries.length !== 1))) return reject('count/head-binding')
    const take = takes[0], submit = submits[0], receipt = receipts[0], delivered = deliveries[0]
    if ((take && Number(take.at) * 1000 < intent.at) || (submit && Number(submit.at) * 1000 < intent.at) ||
      (take && submit && Number(take.at) > Number(submit.at)) ||
      (receipt && (!submit || Number(receipt.at) < Number(submit.at))) ||
      (receipt && !(submit!.event === 'UserPromptSubmit' ? ['receipt', 'receipt-only'].includes(receipt.command) : receipt.command === 'ordinary-receipt' && receipt.event === 'none')) ||
      (delivered && (!Number.isFinite(delivered.at) || !coveredReceiptPart(row, queue, hooks, delivered, part.text)))) return reject('count/head-binding')
    // An own Stop cannot be hidden by borrowing a later Stop of the batch.
    const ownStops = hs.filter(h => h.event === 'Stop' && ['receipt', 'stop', 'ordinary-stop'].includes(h.command))
    if (ownStops.some(h => !receipt || Number(h.at) < Number(receipt.at))) return reject('overtake')
    const completion = delivered && receipt ? coveredPartCompletion(row, queue, hooks, delivered, part.text, complete) : undefined
    if (complete && completion === undefined) return reject('count/head-binding')
    streams[0]!.push(take ? Number(take.at) : undefined)
    streams[1]!.push(submit ? Number(submit.at) : undefined)
    streams[2]!.push(receipt ? Number(receipt.at) : undefined)
    streams[3]!.push(delivered?.at)
    streams[4]!.push(completion)
    if (delivered) deliveredOrder.push(queue.indexOf(delivered))
  }
  // Missing take-in callbacks are permitted for a terminal-entered manual head.
  // Other observed streams must be prefixes; holes cannot hide overtaking.
  for (const [i, times] of streams.entries()) {
    let previous = -Infinity, missing = false
    for (const at of times) {
      if (at === undefined) { if (i !== 0 && i !== 4) missing = true; continue }
      if (!Number.isFinite(at) || at < previous || missing) return reject('overtake')
      previous = at
    }
  }
  if (deliveredOrder.some((at, i) => i > 0 && at < deliveredOrder[i - 1]!)) return reject('overtake')
  return true
}
/** Covered assertions never erase refused/foreign/early custody attempts from
 * a negative check. Positive evidence binds request, part, exact worker hash
 * and session. The caller runs its original jq predicate on legacy rows. */
export function coveredScenarioAssertion(mode: string, row: WorkerRow, queue: readonly any[], hooks: HookRecord[],
  args: readonly string[], reference: readonly any[] = [], results: readonly DeliveryObservation[] = [],
  failure: (reason: string) => void = () => {}): boolean {
  const reject = (reason: string) => { failure(reason); return false }
  const accepted = queue.filter(r => r.kind === 'accepted' && !r.compact)
  const seqAt = (ts: string) => {
    const items = accepted.filter(r => r.ts === ts)
    return items.length === 1 ? items[0].seq as number : undefined
  }
  const undispatched = (seq: number) => Number.isSafeInteger(seq) && !queue.some(r => r.seq === seq &&
    ['sent', 'submitted', 'delivered'].includes(r.kind)) && !hooks.some(h => h.command === 'submitted' && h.instance_id === row.instance_id &&
      queue.some(r => r.kind === 'fixed' && r.seq === seq && r.parts?.some((text: string) => textHash(text) === h.text_hash)))
  if (mode === 'undispatched') return args.length > 0 && args.every(arg => undispatched(Number(arg)))
  if (mode === 'pending') { const seq = seqAt(args[0]!); return seq !== undefined && undispatched(seq) }
  if (mode === 'held-items') {
    const [holderText, ...targets] = args, holder = Number(holderText)
    const text = queue.find(r => r.kind === 'fixed' && r.seq === holder)?.parts?.[0]
    const take = typeof text === 'string' ? hooks.find(h => h.command === 'submitted' && h.event === 'UserPromptSubmit' &&
      h.instance_id === row.instance_id && h.session_id === row.session_id && h.text_hash === textHash(text)) : undefined
    if (!take || hooks.some(h => h.instance_id === row.instance_id && h.session_id === row.session_id &&
      Number(h.at) >= Number(take.at) && h.event === 'Stop')) return reject('count/head-binding')
    return targets.length > 0 && targets.every(arg => {
      const seq = Number(arg), facts = queue.filter(r => r.seq === seq)
      const hashes = facts.filter(r => r.kind === 'fixed').flatMap(r => (r.parts ?? []).map(textHash))
      return Number.isSafeInteger(seq) && seq > holder && accepted.filter(r => r.seq === seq).length === 1 && !facts.some(r => ['sent', 'delivered', 'refused', 'submission-blocked'].includes(r.kind)) &&
        !hooks.some(h => h.instance_id === row.instance_id && ['submitted', 'covered-take-in', 'receipt', 'receipt-only', 'ordinary-receipt'].includes(h.command) && hashes.includes(h.text_hash)) &&
        coveredPairOrder(row, queue, hooks, [seq], false, failure) || reject('overtake')
    })
  }
  if (mode === 'held') {
    if (!confirmedPairsHaveSingleOwner(queue)) return reject('successor-intent')
    const head = seqAt(args[0]!), tail = args[1] === '-' ? undefined : seqAt(args[1]!)
    if (head === undefined || (args[1] !== '-' && tail === undefined) || !workerTypedPart(row, queue, hooks, head)) return reject('count/head-binding')
    const text = queue.find(r => r.kind === 'fixed' && r.seq === head)?.parts?.[0]
    const take = hooks.find(h => h.command === 'submitted' && h.event === 'UserPromptSubmit' &&
      h.instance_id === row.instance_id && h.session_id === row.session_id && h.text_hash === textHash(text))
    if (!take || hooks.some(h => h.instance_id === take.instance_id && h.session_id === take.session_id &&
      h.text_hash === take.text_hash && ['receipt', 'receipt-only'].includes(h.command))) return reject('count/head-binding')
    const successors = accepted.filter(r => r.seq > head && (tail === undefined || r.seq === tail))
    if (!(tail === undefined ? accepted.filter(r => r.seq >= head && r.reminder_for === undefined).length === Number(args[2]) : successors.length === 1)) return reject('count/head-binding')
    if (auditSubmissions(queue.filter(r => r.seq >= head), hooks.filter(h => h.instance_id === row.instance_id &&
      h.command === 'submitted' && Number(h.at) >= Number(take.at))).length) return reject('count/head-binding')
    const seqs = [head, ...successors.map(r => r.seq)]
    if (queue.find(r => r.kind === 'submitted' && seqs.includes(r.seq))?.seq !== head) return reject('successor-intent')
    if (!coveredPairOrder(row, queue, hooks, seqs, false, failure)) return false
    for (const item of successors) {
      const facts = queue.filter(r => r.seq === item.seq), fixed = facts.find(r => r.kind === 'fixed')
      const intents = facts.filter(r => r.kind === 'submitted')
      if (!intents.length) continue
      if (intents.length !== 1 || fixed?.parts?.length !== 1) return reject('successor-intent')
      const intent = intents[0]
      if (intent.session_id !== row.session_id || intent.part !== 1 || !Number.isSafeInteger(intent.attempt) || intent.attempt < 1 ||
        typeof intent.caller_uuid !== 'string' || !intent.caller_uuid || typeof intent.delivery_request_id !== 'string' || !intent.delivery_request_id) return reject('successor-intent')
      // Actual worker take-in already proves acceptance. Otherwise require its
      // own current Held Result, preserving the old durable-custody binding.
      if (hooks.some(h => ['submitted', 'covered-take-in'].includes(h.command) && h.instance_id === row.instance_id &&
        h.session_id === intent.session_id && h.text_hash === textHash(fixed.parts[0]))) continue
      const evidence = results.filter(r => r.caller_uuid === intent.caller_uuid && r.delivery_request_id === intent.delivery_request_id)
      const answer = evidence[0], result = answer?.result
      if (evidence.length !== 1 || !Number.isFinite(answer?.at) || answer!.at < intent.at || answer?.lookup !== 'found' ||
        result?.caller_uuid !== intent.caller_uuid || result?.request_id !== intent.delivery_request_id || result?.instance_id !== row.instance_id ||
        result?.class !== 'held' || result.final !== false || result.resend_safe !== false || result.launch_token !== null) return reject('successor-intent')
    }
    return true
  }
  if (mode === 'completed') { const seq = seqAt(args[0]!); return seq !== undefined && coveredItemCompletion(row, queue, hooks, seq) !== undefined }
  if (mode === 'drained') return accepted.every(item => queue.some(r => r.seq === item.seq && r.kind === 'withdrawn') ||
    coveredItemCompletion(row, queue, hooks, item.seq) !== undefined)
  if (mode === 'fifo') {
    if (!confirmedPairsHaveSingleOwner(queue)) return reject('count/head-binding')
    const head = args[0] === 'open' ? undefined : seqAt(args[0]!)
    if (args[0] !== 'open' && head === undefined) return false
    const seqs: number[] = args[0] === 'open'
      ? reference.filter(r => r.kind === 'accepted' && !r.compact && !reference.some(d => d.kind === 'delivered' && d.seq === r.seq)).map(r => r.seq)
      : accepted.filter(r => r.seq >= head! && r.reminder_for === undefined).map(r => r.seq)
    seqs.sort((a, b) => a - b)
    if (!seqs.length || (args[0] !== 'open' && seqs.length !== Number(args[1]))) return false
    return coveredPairOrder(row, queue, hooks, seqs, true, failure)
  }
  return false
}

/** Complete, bounded records from one regular file. Reads never follow a
 * symlink, and growth/rewrites during the read are retried by the caller. */
async function fixtureRows(path: string, root?: string, limit = 16 * 1024 * 1024): Promise<any[]> {
  const { openSync, closeSync, fstatSync, readSync, realpathSync, constants } = await import('node:fs')
  const { resolve, sep } = await import('node:path')
  if (root && (!resolve(path).startsWith(root + sep) || !realpathSync(path).startsWith(root + sep))) throw new Error('fixture evidence outside scratch')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.size > limit) throw new Error('invalid fixture evidence file')
    const bytes = Buffer.alloc(st.size)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!count) throw new Error('short fixture evidence read')
      offset += count
    }
    const after = fstatSync(fd)
    if (after.size !== st.size || after.mtimeMs !== st.mtimeMs) throw Object.assign(new Error('fixture evidence changed'), { evidenceReason: 'read-instability' })
    const text = bytes.toString('utf8')
    return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
  } finally { closeSync(fd) }
}
export async function readStubHooks(root: string, instance: string): Promise<HookRecord[]> {
  const { readdirSync, realpathSync } = await import('node:fs')
  const { join, sep } = await import('node:path')
  const bin = join(root, 'bin')
  if (!realpathSync(bin).startsWith(root + sep)) throw new Error('stub directory outside scratch')
  const names = readdirSync(bin).filter(name => /^stub-claude-hooks\.[a-f0-9-]{36}\.jsonl$/.test(name))
  if (names.length > 256) throw new Error('excessive worker hook records')
  const hooks: HookRecord[] = []
  for (const name of names) hooks.push(...(await fixtureRows(join(bin, name), root, 1024 * 1024))
    .filter(h => h.instance_id === instance && name === `stub-claude-hooks.${h.session_id}.jsonl`))
  return hooks
}
/** Image-only observer. A bounded AD get selects the route; complete worker
 * records from every conversation preserve receipt evidence across recovery. */
export async function readWorkerEvidence(key: string, queue?: readonly any[]): Promise<WorkerEvidence> {
  const { existsSync, realpathSync } = await import('node:fs')
  const { join } = await import('node:path')
  if (!existsSync('/etc/cscb-ci-image') || !/^[a-z0-9_]+$/.test(key)) throw new Error('worker evidence requires CI image and persona key')
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
  const { Client, AgentDirectorError } = await import(import.meta.resolve('agent-director', join(pkg, 'src/agent-director-client.ts')))
  const { readReceiptRow, isStoreBusyEnvelope } = await import('./ad-read-retry.ts')
  const client = await Client.create({ createIfMissing: false, callTimeoutMs: 5000,
    logger: { debug() {}, info() {}, warn() {}, error() {} } })
  try {
    const row = await readReceiptRow<import('agent-director').GetResult>(() => client.get({ instance_id: `cscb_${key}` }), Date.now() + 5000,
      error => isStoreBusyEnvelope(error, AgentDirectorError),
      { now: () => Date.now(), sleep: ms => Bun.sleep(ms) })
    if (row.instance_id !== `cscb_${key}` || row.agent !== 'claude' || !row.session_id ||
      row.labels?.service !== 'cscb' || row.labels?.persona !== key) throw new Error('worker evidence binding failed')
    if (row.busy_send === 'covered' && queue && !confirmedPairsHaveSingleOwner(queue)) throw new Error('ambiguous confirmed pair ownership')
    return { row, hooks: await readStubHooks(root, row.instance_id), results: row.busy_send === 'covered' && queue
      ? await observeHeldResults(client, queue.filter(r => r.kind === 'submitted' && !queue.some(d =>
        d.seq === r.seq && (d.kind === 'delivered' && d.part === r.part || d.kind === 'refused' && d.attempt === r.attempt)))) : [] }
  } finally { client.close() }
}

const safe = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value :
  typeof value === 'string' && /^[A-Za-z0-9_.:+-]{1,64}$/.test(value) && !/(?:xox|xapp-)/.test(value) ? value : 'invalid'
/** Fixed vocabulary and hashes only. No queue text, free error or AD payload. */
export function scenarioFailureEvidence(reason: string, row?: WorkerRow, queue: readonly any[] = [],
  hooks: HookRecord[] = [], results: readonly DeliveryObservation[] = []): object {
  const digest = (value: unknown) => textHash(typeof value === 'string' ? value : '')
  return { reason: ['successor-intent', 'overtake', 'count/head-binding', 'read-instability'].includes(reason) ? reason : 'count/head-binding',
    instance_hash: digest(row?.instance_id), session_hash: digest(row?.session_id),
    queue: queue.filter(r => ['accepted', 'fixed', 'submitted', 'sent', 'delivered', 'refused'].includes(r.kind)).map(r => ({
      kind: r.kind, seq: safe(r.seq), part: safe(r.part), attempt: safe(r.attempt), at: safe(r.at),
      pair_hash: digest(JSON.stringify([r.caller_uuid, r.delivery_request_id])),
      text_hashes: r.kind === 'fixed' && Array.isArray(r.parts) ? r.parts.map(digest) : undefined })),
    hooks: hooks.map(h => ({ command: ['submitted', 'covered-take-in', 'receipt', 'receipt-only', 'stop', 'ordinary-receipt', 'ordinary-stop'].includes(h.command) ? h.command : 'other',
      event: ['UserPromptSubmit', 'FileChanged', 'Stop', 'none'].includes(h.event ?? '') ? h.event : 'other',
      text_hash: /^[a-f0-9]{64}$/.test(h.text_hash ?? '') ? h.text_hash : digest(h.text_hash), at: safe(h.at), session_hash: digest(h.session_id) })),
    results: results.map(r => ({ pair_hash: digest(JSON.stringify([r.caller_uuid, r.delivery_request_id])), at: safe(r.at),
      lookup: ['found', 'unknown', 'retention_expired'].includes(r.lookup) ? r.lookup : 'invalid',
      class: ['held', 'queued', 'delivered_confirmed', 'sent_unconfirmed', 'not_started'].includes(r.result?.class ?? '') ? r.result?.class : 'invalid' })) }
}
export function formatSubmissionIssues(issues: SubmissionIssue[]): string[] {
  return issues.map(row => 'stub-submission-audit: ' + JSON.stringify({ reason: safe(row.reason), identity: safe(row.identity), at: safe(row.at),
    matches: row.matches.map(m => ({ seq: safe(m.seq), part: safe(m.part), sent: m.sent.map(s => ({
      attempt: safe(s.attempt), send_kind: safe(s.send_kind), at: safe(s.at),
    })) })) }))
}

async function runAudit(): Promise<void> {
  const { existsSync, readFileSync, realpathSync, lstatSync, readdirSync } = await import('node:fs')
  const { join, resolve, sep } = await import('node:path')
  if (!existsSync('/etc/cscb-ci-image')) throw new Error('submission audit requires CI image')
  const [key, bin, ...paths] = process.argv.slice(2)
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  const fenced = (path: string) => {
    if (!resolve(path).startsWith(root + sep) || !realpathSync(path).startsWith(root + sep) || lstatSync(path).isSymbolicLink()) {
      throw new Error('submission audit path outside scratch')
    }
    return path
  }
  const rows = (path: string) => {
    const text = readFileSync(fenced(path), 'utf8')
    return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  const queue: QueueRow[] = paths.filter(path => existsSync(path)).flatMap(rows)
  const hooks: HookRecord[] = readdirSync(fenced(bin!)).filter(name => /^stub-claude-hooks\.[a-f0-9-]{36}\.jsonl$/.test(name))
    .flatMap(name => rows(join(bin!, name))).filter(row => row.instance_id === `cscb_${key}`)
  const issues = auditSubmissions(queue, hooks)
  for (const line of formatSubmissionIssues(issues)) console.error(line)
  process.exitCode = issues.length ? 1 : 0
}

/** Complete fixture observations in the script log, independent of the collector.
 * Free text and unknown fields remain redacted; fixed parts keep their exact
 * SHA-256 identities so the log can still associate them with submissions. */
function invalidEvidence(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined'
  return `invalid:sha256:${textHash(text)}:bytes:${Buffer.byteLength(text)}`
}
function evidenceWord(value: unknown, redact: (text: string) => string): unknown {
  return (typeof value !== 'string' || redact(value) === value) && safe(value) !== 'invalid' ? value : invalidEvidence(value)
}
const controlCommand = /^(?:subagent|main-agent|receipt|receipt-only|receipt:[a-f0-9]{64}|stop|(?:permission|complete|fallback)-[12])$/
export function fixtureEvidenceRow(value: Record<string, unknown>, redact: (text: string) => string): Record<string, unknown> {
  const metadata = new Set(['v', 'kind', 'seq', 'compact', 'source', 'channel', 'channel_type', 'ts', 'user', 'sender',
    'via', 'key', 'received_at', 'released_at', 'delivered_at', 'item_id', 'reminder_for', 'part', 'attempt', 'send_kind',
    'at', 'receipt', 'session_id', 'transcript_path', 'transcript_size', 'unknown_outcome', 'quarantine', 'hold',
    'thread_ts', 'thread_join', 'attempt_high_watermark', 'reason', 'failed_condition', 'command', 'event',
    'instance_id', 'pid', 'text_hash'])
  const scrub = (field: unknown): unknown => typeof field === 'string' ?
    (redact(field) === field ? field : invalidEvidence(field)) : Array.isArray(field) ? field.map(scrub) :
    field && typeof field === 'object' ? Object.fromEntries(Object.entries(field).map(([key, value]) => [redact(key), scrub(value)])) : field
  return Object.fromEntries(Object.entries(value).map(([key, field]) => {
    if (key === 'parts' && Array.isArray(field)) return [key, field.map(text => typeof text === 'string'
      ? { text_hash: textHash(text), bytes: Buffer.byteLength(text) } : invalidEvidence(text))]
    if (key === 'text' && typeof field === 'string') return [key, { text_hash: textHash(field), bytes: Buffer.byteLength(field) }]
    if (!metadata.has(key)) return [redact(key), invalidEvidence(field)]
    if (['kind', 'command', 'event', 'send_kind'].includes(key)) return [key, evidenceWord(field, redact)]
    // Redact string values before JSON encoding, including nested metadata.
    return [key, scrub(field)]
  }))
}
async function runEvidence(): Promise<void> {
  const { existsSync, readFileSync, realpathSync, lstatSync } = await import('node:fs')
  const { basename, resolve, sep } = await import('node:path')
  const [mode, requestedRoot, alpha, bravo, ...paths] = process.argv.slice(2)
  if (mode !== 'evidence') throw new Error('invalid evidence mode')
  const root = realpathSync(requestedRoot!)
  const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
  const { redactSlackLogText } = await import(pkg + '/src/slack-log-redaction.ts')
  for (const path of paths) {
    if (!existsSync(path)) continue // unmatched shell glob
    try {
      if (!resolve(path).startsWith(root + sep) || !realpathSync(path).startsWith(root + sep) ||
        lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) throw new Error('invalid evidence path')
      const file = evidenceWord(basename(path), redactSlackLogText), text = readFileSync(path, 'utf8')
      const lines = text.split('\n')
      for (const [index, line] of lines.entries()) {
        if (!line && index === lines.length - 1) continue
        let value: unknown
        if (basename(path).startsWith('stub-claude-hooks.') && !path.endsWith('.jsonl')) {
          value = { control: controlCommand.test(line) && redactSlackLogText(line) === line ? line : invalidEvidence(line) }
        } else {
          try {
            const row = JSON.parse(line)
            if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('invalid row')
            if (basename(path).startsWith('stub-claude-hooks.') && row.instance_id !== alpha && row.instance_id !== bravo) continue
            value = fixtureEvidenceRow(row, redactSlackLogText)
          } catch { value = { incomplete_or_invalid: true, text_hash: textHash(line), bytes: Buffer.byteLength(line) } }
        }
        console.log('exit-observe: evidence ' + JSON.stringify({ file, line: index + 1, terminated: index < lines.length - 1, value }))
      }
    } catch { console.log('exit-observe: evidence file=unreadable') }
  }
}

/** Diagnostic strings only; never serialize an AD error's payload or stack. */
export function formatFixtureError(error: unknown, redact: (text: string) => string): string {
  try {
    const value = error as { constructor?: { name?: unknown }; errName?: unknown; message?: unknown } | null
    const text = (value: unknown) => typeof value === 'string' ? redact(value) : 'unknown'
    return JSON.stringify({ class: text(value?.constructor?.name), errName: text(value?.errName), message: text(value?.message) })
  } catch { return 'error details unavailable' }
}

if (import.meta.main) {
  let scenarioReason: string | undefined
  let assertionReason: string | undefined
  let scenarioEvidence: { row?: WorkerRow; queue?: any[]; hooks?: HookRecord[]; results?: DeliveryObservation[] } = {}
  let describeError = (_error: unknown) => 'error details unavailable'
  try {
    const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
    const { redactSlackLogText } = await import(pkg + '/src/slack-log-redaction.ts')
    describeError = error => formatFixtureError(error, redactSlackLogText)
    if (process.argv[2] === 'worker-scenario') {
      const { realpathSync } = await import('node:fs')
      const [_, key, path, mode, ...args] = process.argv.slice(2)
      const { row, hooks } = await readWorkerEvidence(key!)
      if (row.busy_send !== 'covered') console.log('legacy')
      else {
        const root = realpathSync(process.env.SCENARIO_ROOT!)
        scenarioEvidence = { row, hooks }
        scenarioReason = 'read-instability'
        const queue = await fixtureRows(path!, root)
        scenarioEvidence.queue = queue
        const reference = mode === 'fifo' && args[0] === 'open' ? await fixtureRows(args[1]!, root) : []
        scenarioReason = 'successor-intent'
        const results = mode === 'held' ? (await readWorkerEvidence(key!, queue)).results ?? [] : []
        scenarioEvidence.results = results
        scenarioReason = 'count/head-binding'
        if (!coveredScenarioAssertion(mode!, row, queue, hooks, args, reference, results, reason => { scenarioReason = assertionReason = reason })) {
          assertionReason ??= 'count/head-binding'
          scenarioReason = assertionReason
          throw new Error('covered scenario evidence failed')
        }
        console.log('covered')
      }
    } else if (process.argv[2] === 'worker-route') {
      const { row } = await readWorkerEvidence(process.argv[3]!)
      console.log(row.busy_send === 'covered' ? 'covered' : 'legacy')
    } else if (process.argv[2] === 'worker-typed' || process.argv[2] === 'worker-receipt') {
      const { realpathSync } = await import('node:fs')
      const [mode, key, seqText, path] = process.argv.slice(2)
      const { row, hooks } = await readWorkerEvidence(key!)
      const queue = await fixtureRows(path!, realpathSync(process.env.SCENARIO_ROOT!))
      const seq = Number(seqText)
      if (!Number.isSafeInteger(seq) || seq < 1) throw new Error('invalid sequence')
      if (mode === 'worker-typed') process.exitCode = workerTypedPart(row, queue, hooks, seq) ? 0 : 1
      else if (row.busy_send !== 'covered') console.log('legacy')
      else {
        const text = queue.find(r => r.kind === 'fixed' && r.seq === seq)?.parts?.[0]
        const delivered = queue.find(r => r.kind === 'delivered' && r.seq === seq && r.part === 1 && coveredReceiptPart(row, queue, hooks, r, text))
        if (!delivered || !row.jsonl_path || delivered.ad.session_id !== row.session_id) throw new Error('missing covered receipt')
        const takes = (await fixtureRows(row.jsonl_path)).filter(r =>
          r.type === 'user' && r.sessionId === row.session_id && r.message?.role === 'user' && r.message?.content === text)
        if (takes.length !== 1) throw new Error('missing unique worker transcript receipt')
        const take = takes[0]
        console.log(JSON.stringify({ seq, part: 1, path: row.jsonl_path, uuid: take.uuid, type: take.type,
          sessionId: take.sessionId, timestamp: take.timestamp, content: take.message.content }))
      }
    } else if (process.argv[2] === 'evidence') {
      const { existsSync } = await import('node:fs')
      if (!existsSync('/etc/cscb-ci-image')) throw new Error('evidence requires CI image')
      await runEvidence()
    } else await runAudit()
  }
  catch (error) {
    if (process.argv[2] === 'worker-scenario') {
      const e = scenarioEvidence
      if ((error as { evidenceReason?: string })?.evidenceReason === 'read-instability') scenarioReason = 'read-instability'
      console.error('stub-submission-audit: ' + JSON.stringify(scenarioFailureEvidence(scenarioReason ?? 'count/head-binding', e.row, e.queue, e.hooks, e.results)))
    }
    console.error('FAIL: stub-submission-audit: ' + (assertionReason ?? 'unreadable or invalid fixture evidence') + ': ' + describeError(error))
    process.exitCode = 1
  }
}
