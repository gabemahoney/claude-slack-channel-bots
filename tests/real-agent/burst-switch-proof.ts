/** Import-safe switch evidence, sharing the native receipt reader. */
import { callArgument } from '../integration/fixtures/real-case-assertions.ts'
import { receiptTakes, shimCommand, type TranscriptEntry } from '../integration/fixtures/transcript-receipts.ts'
import { CUSTODY_TOOL, ownNativeEntries, type CustodyCall, type ToolBarrier } from './covered-custody-proof.ts'
import { assertHeldBurst, burstCheck as check, type HeldBurst, type BurstLookup } from './burst-proof.ts'

export interface SwitchSnapshot {
  journal: any[]; row: any; entries: TranscriptEntry[]; calls: CustodyCall[]; lookups: BurstLookup[]
}
const one = (rows: any[], reason: string) => { check(rows.length === 1, reason); return rows[0] }
const ownSends = (snapshot: SwitchSnapshot, text: string) => snapshot.calls.filter(c => shimCommand(c.words).verb === 'send-keys'
  && callArgument(c, '--instance-id') === snapshot.row.instance_id && callArgument(c, '--text') === text)
function sameConversation(a: any, b: any) {
  check(a.instance_id === b.instance_id && a.agent === 'claude' && b.agent === 'claude'
    && ['session_id', 'jsonl_path', 'cwd'].every(k => typeof a[k] === 'string' && a[k].length && a[k] === b[k]),
  'switch did not preserve the Conversation')
}
/** AD's working answer blocks Typed input. The bounded MCP gate keeps that
 * interval open; its exclusive handler entry may precede transcript flushing. */
export function assertTypedQueue(before: any, journal: any[], seq: number, barrier: ToolBarrier) {
  sameConversation(before, barrier.before.row)
  sameConversation(before, barrier.after.row)
  check(barrier.gate === 'head' && barrier.entered.gate === 'head' && barrier.entered.nonce === barrier.nonce
    && /^[a-f0-9-]{36}$/.test(barrier.nonce) && Number.isFinite(barrier.entered.at)
    && barrier.entered.at <= barrier.before.at && barrier.before.at <= barrier.after.at
    && !barrier.released && !barrier.ended, 'Typed queue lacks a pending native gate')
  for (const observation of [barrier.before, barrier.after]) check(observation.row.state === 'working'
    && observation.row.busy_send === 'not_covered', 'Typed queue lacks actual working Typed coverage')
  const rows = journal.filter(r => r.seq === seq)
  const accepted = one(rows.filter(r => r.kind === 'accepted' && !r.compact), 'missing exact waiting acceptance')
  check(rows.filter(r => r.kind === 'fixed' && r.parts?.length === 1).length === 1
    && Number.isFinite(accepted.received_at) && accepted.received_at >= barrier.before.at
    && accepted.received_at <= barrier.after.at
    && !rows.some(r => ['sent', 'submitted', 'delivered', 'abandoned', 'submission-blocked', 'refused'].includes(r.kind)),
  'Typed return message was not waiting at the switching Launch')
  const own = ownNativeEntries(barrier.after.row, barrier.entries)
  const content = (e: TranscriptEntry): any[] => Array.isArray(e.value.message?.content) ? e.value.message.content : []
  const calls = own.flatMap(e => content(e).filter(b => b.type === 'tool_use'
    && b.name === CUSTODY_TOOL && b.input?.gate === 'head' && b.input?.nonce === barrier.nonce))
  check(calls.length <= 1 && !own.some(e => content(e).some(b => b.type === 'tool_result'
    && calls.some(c => c.id === b.tool_use_id))), 'Typed gate already returned')
}
export function assertTypedSwitch(held: HeldBurst, snapshot: SwitchSnapshot, audit: () => { duplicates: number }) {
  const parts = assertHeldBurst(held)
  sameConversation(held.barrier.after.row, snapshot.row)
  check(snapshot.row.busy_send === 'not_covered', 'switch lacks actual Typed coverage')
  check(snapshot.lookups.length === parts.length, 'switch lacks every old Pair Final')
  const takes = receiptTakes(ownNativeEntries(snapshot.row, snapshot.entries))
  let priorSent = -Infinity, priorTake = -1, priorDelivered = -Infinity
  for (const [index, part] of parts.entries()) {
    const records = snapshot.journal.filter(r => r.seq === part.seq)
    const intent = one(records.filter(r => r.kind === 'submitted'), 'switch resubmitted an old Pair')
    check(intent.delivery_request_id === part.intent.delivery_request_id
      && intent.caller_uuid === part.intent.caller_uuid, 'switch replaced the original Pair')
    const lookup = snapshot.lookups[index]!, r = lookup.value?.result
    check(lookup.value?.lookup === 'found' && r?.instance_id === held.instance
      && r.caller_uuid === intent.caller_uuid && r.request_id === intent.delivery_request_id
      && r.final === true && r.class === 'not_started' && r.reason === 'delivery_switched'
      && r.resend_safe === true && r.retry_with === 'new_id',
    'old Held Pair lacks its safe switch Final')
    const refusal = one(records.filter(r => r.kind === 'refused' && r.attempt === intent.attempt), 'switch lacks each durable refusal')
    const sent = one(records.filter(r => r.kind === 'sent'), 'switch typed more than once or used recovery Enter')
    const done = one(records.filter(r => r.kind === 'delivered'), 'switch lacks exactly one typed completion')
    check(sent.send_kind === 'text' && sent.session_id === snapshot.row.session_id && sent.part === 1
      && Number.isFinite(refusal.at) && refusal.at <= sent.at && sent.at >= priorSent && sent.at >= priorDelivered
      && snapshot.journal.indexOf(refusal) < snapshot.journal.indexOf(sent), 'typed send overtook its refusal or predecessor')
    const sends = ownSends(snapshot, part.text)
    const typed = sends.filter(c => !callArgument(c, '--delivery-request-id'))
    check(typed.length === 1 && typed[0]!.words.includes('--no-enter') && typed[0]!.at >= refusal.at,
      'switch typed transaction missing or duplicated')
    const nextText = snapshot.calls.filter(c => shimCommand(c.words).verb === 'send-keys'
      && callArgument(c, '--instance-id') === snapshot.row.instance_id && callArgument(c, '--text')
      && !callArgument(c, '--delivery-request-id') && c.at > typed[0]!.at).sort((a, b) => a.at - b.at)[0]
    const enters = snapshot.calls.filter(c => shimCommand(c.words).verb === 'send-keys'
      && callArgument(c, '--instance-id') === snapshot.row.instance_id && callArgument(c, '--key') === 'Enter'
      && c.at >= typed[0]!.at && (!nextText || c.at < nextText.at))
    check(enters.length === 1, 'typed transaction lacks exactly one Enter')
    const covered = sends.filter(c => callArgument(c, '--delivery-request-id'))
    check(covered.length === 1 && callArgument(covered[0]!, '--delivery-request-id') === intent.delivery_request_id
      && covered[0]!.at <= refusal.at, 'old Pair was dispatched again after switching')
    const matched = takes.map((take, i) => ({ take, i })).filter(({ take }) => take.kind === 'take-in' && take.text === part.text)
    check(matched.length === 1 && matched[0]!.i > priorTake, 'switch has missing, extra or reordered typed receipt')
    const take = matched[0]!.take
    check(done.receipt?.path === take.path && (done.receipt.uuid ? done.receipt.uuid === take.uuid
      : done.receipt.offset === take.offset) && done.ad === undefined, 'typed completion lacks its own native receipt')
    check(!takes.some(t => t.kind === 'covered-take-in' && t.text === part.text), 'old Held Pair was also taken in covered')
    priorSent = sent.at; priorDelivered = done.at; priorTake = matched[0]!.i
  }
  check(audit().duplicates === 0, 'shared switch audit found extra take-in')
  return { refused: parts.length, typed: parts.length }
}
export function assertCoveredReturn(before: any, snapshot: SwitchSnapshot, seq: number,
  audit: () => { duplicates: number }) {
  sameConversation(before, snapshot.row)
  check(snapshot.row.busy_send === 'covered', 'switch back lacks actual Busy Send coverage')
  assertCoveredItems(snapshot, [seq])
  check(audit().duplicates === 0, 'switch back repeated a completed part')
}
export function assertNoCompletedResend(before: SwitchSnapshot, after: SwitchSnapshot, seqs: number[]) {
  sameConversation(before.row, after.row)
  const facts = (s: SwitchSnapshot) => s.journal.filter(r => seqs.includes(r.seq)
    && ['sent', 'submitted', 'delivered', 'refused'].includes(r.kind))
  check(JSON.stringify(facts(before)) === JSON.stringify(facts(after)), 'switch back reopened completed queue work')
  const texts = before.journal.filter(r => r.kind === 'fixed' && seqs.includes(r.seq)).flatMap(r => r.parts)
  const sends = (s: SwitchSnapshot) => s.calls.filter(c => shimCommand(c.words).verb === 'send-keys'
    && callArgument(c, '--instance-id') === before.row.instance_id && texts.includes(callArgument(c, '--text')))
  check(JSON.stringify(sends(before)) === JSON.stringify(sends(after)), 'switch back resent completed work')
}
function assertCoveredItems(snapshot: SwitchSnapshot, seqs: number[]) {
  const takes = receiptTakes(ownNativeEntries(snapshot.row, snapshot.entries))
  let previous = -1
  seqs.forEach((seq, index) => {
    const rows = snapshot.journal.filter(r => r.seq === seq)
    const fixed = one(rows.filter(r => r.kind === 'fixed'), 'missing fixed covered text')
    check(fixed.parts?.length === 1, 'covered switch item is not one part')
    const intent = one(rows.filter(r => r.kind === 'submitted'), 'covered switch repeated submission')
    const done = one(rows.filter(r => r.kind === 'delivered'), 'covered switch missing completion')
    const found = snapshot.lookups[index]?.value, r = found?.result
    check(found?.lookup === 'found' && r?.caller_uuid === intent.caller_uuid && r.request_id === intent.delivery_request_id
      && r.instance_id === snapshot.row.instance_id && r.session_id === snapshot.row.session_id
      && r.final === true && (r.class === 'delivered_confirmed' || r.class === 'sent_unconfirmed'
        && ['handed_over_not_proven', 'wait_turn_raced'].includes(r.reason)), 'covered switch lacks own completing Final')
    check(done.receipt?.path === 'agent-director:get-delivery' && done.receipt.uuid === intent.delivery_request_id
      && typeof r.launch_token === 'string' && r.launch_token.length > 0
      && done.ad?.launch_token === r.launch_token && done.ad.session_id === r.session_id
      && done.ad.evidence_kind === (r.evidence_kind ?? null), 'covered switch completion has foreign binding')
    const sends = ownSends(snapshot, fixed.parts[0]).filter(c => callArgument(c, '--delivery-request-id'))
    check(sends.length === 1 && callArgument(sends[0]!, '--delivery-request-id') === intent.delivery_request_id,
      'covered switch dispatched more than once')
    const matched = takes.map((t, i) => ({ t, i })).filter(({ t }) => t.text === fixed.parts[0])
    check(matched.length === 1 && matched[0]!.t.kind === 'covered-take-in' && matched[0]!.i > previous,
      'covered switch intake missing, repeated or reordered')
    previous = matched[0]!.i
  })
  const completions = snapshot.journal.filter(r => r.kind === 'delivered' && seqs.includes(r.seq))
  check(completions.length === seqs.length && completions.every((r, i) => r.seq === seqs[i]), 'covered switch completion order changed')
}
export function assertLegacySwitch(before: { row: any; journal: any[]; seqs: number[] }, snapshot: SwitchSnapshot,
  audit: () => { duplicates: number }) {
  const head = before.seqs[0]!, prior = before.journal.filter(r => r.seq === head)
  const sent = one(prior.filter(r => r.kind === 'sent'), 'legacy precondition lacks one sent head')
  check(sent.send_kind === 'text' && sent.session_id === before.row.session_id && before.row.busy_send === 'not_covered'
    && !prior.some(r => ['delivered', 'submitted', 'submission-blocked'].includes(r.kind)), 'legacy head is not pending Typed input')
  check(before.seqs.length >= 3 && snapshot.row.instance_id === before.row.instance_id
    && snapshot.row.agent === 'claude' && snapshot.row.busy_send === 'covered'
    && typeof snapshot.row.session_id === 'string' && snapshot.row.session_id !== sent.session_id,
  'legacy sent does not belong to the previous session')
  for (const seq of before.seqs.slice(1)) check(!before.journal.some(r => r.seq === seq
    && ['sent', 'submitted', 'delivered'].includes(r.kind)), 'legacy successor was not waiting')
  check(snapshot.journal.filter(r => r.kind === 'sent' && before.seqs.includes(r.seq)).length === 1,
    'legacy work used new typed keys after the switch')
  const intents = snapshot.journal.filter(r => r.kind === 'submitted' && before.seqs.includes(r.seq))
  check(intents.length === before.seqs.length && intents.every((r, i) => r.seq === before.seqs[i]), 'legacy head blocked or reordered its successors')
  assertCoveredItems(snapshot, before.seqs)
  check(audit().duplicates === 0, 'legacy switch duplicated intake')
}
