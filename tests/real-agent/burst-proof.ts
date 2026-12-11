/** Import-safe native burst oracle. AD owns state; native records prove intake only. */
import { receiptTakes, type TranscriptEntry } from '../integration/fixtures/transcript-receipts.ts'
import { CUSTODY_TOOL, ownNativeEntries, pendingToolProof, type ToolBarrier } from './covered-custody-proof.ts'

export function burstCheck(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason)
}
export interface BurstLookup { value: any; at: number }
export interface HeldBurst {
  instance: string
  launch: string
  seqs: number[]
  journal: any[]
  lookups: BurstLookup[]
  barrier: ToolBarrier
}
const pairKey = (r: any) => JSON.stringify([r.caller_uuid, r.delivery_request_id ?? r.request_id])
export function burstParts(journal: any[], seqs: readonly number[]) {
  burstCheck(seqs.length >= 3 && new Set(seqs).size === seqs.length, 'burst needs at least three distinct items')
  return seqs.map(seq => {
    const records = journal.filter(r => r.seq === seq)
    const accepted = records.filter(r => r.kind === 'accepted' && !r.compact)
    const fixed = records.filter(r => r.kind === 'fixed')
    const intents = records.filter(r => r.kind === 'submitted')
    burstCheck(accepted.length === 1 && fixed.length === 1 && fixed[0].parts?.length === 1
      && intents.length === 1 && intents[0].part === 1, 'burst lacks one acceptance, fixed part and Pair per item')
    burstCheck(typeof fixed[0].parts[0] === 'string' && fixed[0].parts[0].length > 0, 'burst has invalid fixed text')
    return { seq, records, accepted: accepted[0], text: fixed[0].parts[0] as string, intent: intents[0] }
  })
}
function boundResult(intent: any, lookup: BurstLookup, instance: string) {
  const r = lookup?.value?.result
  burstCheck(lookup?.value?.lookup === 'found' && r?.instance_id === instance
    && r.caller_uuid === intent.caller_uuid && r.request_id === intent.delivery_request_id,
  'missing or foreign exact Pair Result')
  return r
}
export function assertHeldBurst(checkpoint: HeldBurst) {
  const { journal, seqs, barrier, instance, lookups } = checkpoint
  pendingToolProof(barrier, instance)
  const parts = burstParts(journal, seqs)
  burstCheck(typeof checkpoint.launch === 'string' && checkpoint.launch.length > 0, 'missing independent seed launch binding')
  burstCheck(parts.every((p, i) => i === 0 || p.seq > parts[i - 1]!.seq), 'burst acceptance order changed')
  const intents = journal.filter(r => r.kind === 'submitted' && seqs.includes(r.seq))
  burstCheck(intents.every((r, i) => pairKey(r) === pairKey(parts[i]!.intent))
    && new Set(intents.map(pairKey)).size === parts.length, 'burst Pair order changed or duplicated')
  burstCheck(lookups.length === parts.length, 'missing Held before release')
  // Include generous envelope space as well as every UTF-8 wrapped part and
  // AD separator. This controlled burst must fit a single 9,600-byte prompt.
  const bytes = 1024 + parts.reduce((n, p, i) => n + Buffer.byteLength(p.text)
    + Buffer.byteLength(`\n\n[agent-director: message ${i + 1} of ${parts.length}]\n`), 0)
  burstCheck(bytes < 9600 && new Set(parts.map(p => p.text)).size === parts.length, 'burst exceeds prompt limit or has ambiguous text')
  parts.forEach((p, i) => {
    const found = lookups[i]!, r = boundResult(p.intent, found, instance)
    burstCheck(r.class === 'held' && r.final === false, 'missing Held before release')
    burstCheck(p.intent.instance_id === instance && p.intent.session_id === barrier.after.row.session_id
      && (r.session_id === undefined || r.session_id === p.intent.session_id)
      && (r.launch_token === null || r.launch_token === checkpoint.launch), 'Held belongs to a foreign Conversation')
    burstCheck(Number.isFinite(p.accepted.received_at) && barrier.before.at <= p.accepted.received_at
      && p.accepted.received_at <= p.intent.at && p.intent.at <= found.at && found.at <= barrier.after.at,
    'Held admission was outside the selected tool barrier')
    burstCheck(!p.records.some(r => ['sent', 'delivered', 'refused', 'abandoned', 'submission-blocked'].includes(r.kind)),
      'Held burst already escaped custody')
  })
  return parts
}
const blocks = (e: TranscriptEntry): any[] => Array.isArray(e.value?.message?.content) ? e.value.message.content : []
const terminal = (e: TranscriptEntry) => e.value.type === 'assistant'
  && ['end_turn', 'stop_sequence', 'refusal'].includes(e.value.message?.stop_reason)
  && !blocks(e).some(b => b.type === 'tool_use')
export function assertBurstFinal(held: HeldBurst, snapshot: {
  journal: any[]; row: any; entries: TranscriptEntry[]; lookups: BurstLookup[]
}, timing: 'next_step' | 'after_turn', audit: () => { duplicates: number }) {
  assertHeldBurst(held)
  const { row, journal, entries, lookups } = snapshot
  burstCheck(row.instance_id === held.instance && row.session_id === held.barrier.after.row.session_id
    && row.jsonl_path === held.barrier.after.row.jsonl_path && row.busy_send === 'covered', 'burst changed Conversation')
  const parts = burstParts(journal, held.seqs), original = burstParts(held.journal, held.seqs)
  const own = ownNativeEntries(row, entries), takes = receiptTakes(own)
  burstCheck(lookups.length === parts.length, 'missing completing Pair Result')
  const receipts = parts.map((p, i) => {
    burstCheck(pairKey(p.intent) === pairKey(original[i]!.intent), 'burst changed Pair after release')
    const r = boundResult(p.intent, lookups[i]!, held.instance)
    burstCheck(r.final === true && (r.class === 'delivered_confirmed' || r.class === 'sent_unconfirmed'
      && ['handed_over_not_proven', 'wait_turn_raced'].includes(r.reason)), 'Pair has no completing Final')
    const delivered = p.records.filter(r => r.kind === 'delivered')
    burstCheck(delivered.length === 1 && delivered[0].part === 1
      && delivered[0].receipt?.path === 'agent-director:get-delivery'
      && delivered[0].receipt.uuid === p.intent.delivery_request_id
      && delivered[0].ad?.session_id === r.session_id && r.session_id === row.session_id
      && r.launch_token === held.launch
      && delivered[0].ad.launch_token === r.launch_token
      && delivered[0].ad.evidence_kind === (r.evidence_kind ?? null), 'completion lacks its own Pair binding')
    burstCheck(!p.records.some(r => ['sent', 'refused', 'abandoned', 'submission-blocked'].includes(r.kind)), 'burst took an alternative route')
    const matched = takes.filter(t => t.kind === 'covered-take-in' && t.text === p.text)
    burstCheck(matched.length === 1 && Number.isFinite(matched[0]!.at)
      && matched[0]!.at >= held.barrier.after.at, 'missing, foreign or extra take-in')
    return matched[0]!
  })
  const first = receipts[0]!
  burstCheck(typeof first.value.uuid === 'string' && first.value.uuid.length > 0
    && receipts.every(t => t.path === first.path && t.offset === first.offset && t.value.uuid === first.value.uuid),
  'burst split across two hand-overs')
  const slots = takes.filter(t => t.path === first.path && t.offset === first.offset)
  burstCheck(slots.length === parts.length && slots.every((t, i) => t.text === parts[i]!.text), 'swapped order or foreign batch slot')
  const completions = journal.filter(r => r.kind === 'delivered' && held.seqs.includes(r.seq))
  burstCheck(completions.every((r, i) => r.seq === parts[i]!.seq), 'durable completions changed Pair order')
  const gate = (name: string) => own.flatMap(e => blocks(e).filter(b => b.type === 'tool_use'
    && b.name === CUSTODY_TOOL && b.input?.gate === name && b.input?.nonce === held.barrier.nonce)
    .map(b => ({ entry: e, id: b.id })))
  const seeds = gate('seed'), heads = gate('head')
  burstCheck(seeds.length === 1 && heads.length === 1, 'missing sequential native tool steps')
  const seed = seeds[0]!, head = heads[0]!
  const starts = own.flatMap(e => blocks(e).filter(b => b.type === 'tool_use' && b.name === 'Bash'
    && b.input?.command === 'printf burst-start').map(b => ({ entry: e, block: b })))
  burstCheck(starts.length === 1 && starts[0]!.block.input.run_in_background !== true
    && starts[0]!.entry.offset < seed.entry.offset, 'missing initial foreground tool step')
  const results = own.filter(e => blocks(e).some(b => b.type === 'tool_result' && b.tool_use_id === seed.id))
  burstCheck(results.length === 1 && seed.entry.offset < results[0]!.offset
    && results[0]!.offset < head.entry.offset && seed.entry.at <= held.barrier.before.at,
  'selected native tool boundary is missing')
  const headResults = own.filter(e => blocks(e).some(b => b.type === 'tool_result' && b.tool_use_id === head.id))
  burstCheck(headResults.length === 1 && headResults[0]!.offset > head.entry.offset, 'continuing tool did not complete')
  const ends = own.filter(e => e.offset > seed.entry.offset && e.offset < first.offset && terminal(e))
  if (timing === 'next_step') {
    burstCheck(first.value.type === 'attachment' && results[0]!.offset < first.offset
      && first.at >= results[0]!.at && first.offset < head.entry.offset && ends.length === 0
      && !own.some(e => e.offset > seed.entry.offset && e.offset < first.offset
        && blocks(e).some(b => b.type === 'tool_use')), 'next_step missed the selected boundary in the running turn')
  } else {
    const messages = new Set(ends.map(e => e.value.message?.id ?? e.value.uuid))
    burstCheck(first.value.type === 'user' && messages.size === 1 && headResults[0]!.offset < ends[0]!.offset
      && Number.isFinite(ends[0]!.at) && ends[0]!.at <= first.at,
      'after_turn was not one turn-end wake')
  }
  // Caller supplies the shared full-queue audit with exactOneTakeIn enabled.
  burstCheck(audit().duplicates === 0, 'shared audit found extra take-in')
  return { parts: parts.length, native_batch_uuid: first.value.uuid, timing }
}
