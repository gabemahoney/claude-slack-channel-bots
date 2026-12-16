/** Import-safe independent audit of the actual queue, shim and native rollout.
 * Delivery assertions never require assistant prose or turn completion. */
import { completeShimLog, refusedTextSends, shimWords } from '../integration/fixtures/transcript-receipts.ts'
import type { CodexRollout } from './codex-evidence.ts'
import { requireHarnessEvidence } from './codex-failure.ts'

export function codexShimCalls(log: string) {
  return completeShimLog(log).split('\n').filter(line => line.startsWith('call\t')).map(line => {
    const fields = line.split('\t')
    requireHarnessEvidence(fields.length === 6 && Number.isFinite(Number(fields[1])), 'invalid shim call', 'shim-call-invalid')
    const words = shimWords(fields[5]!)
    const arg = (key: string) => { const i = words.indexOf(key); return i < 0 ? undefined : words[i + 1] }
    return { at: Number(fields[1]) * 1000, pid: Number(fields[2]), parent: Number(fields[3]), words,
      instance: arg('--instance-id'), text: arg('--text'), key: arg('--key'), noEnter: words.includes('--no-enter') }
  })
}

export function auditCodexDelivery(options: {
  journal: any[]; completedPrefix?: any[]; rollout: CodexRollout; path: string; instance: string; shim: string; events: any[]; key: string; log: string
}) {
  const { rollout, path, instance, events } = options
  // A send can precede AD's rollout path publication. Only the engine's
  // independent reference binds that later full path to this exact session.
  const lateReference = events.some(e => e.type === 'transcript-reference' && e.key === options.key
    && e.instance === instance && e.instanceId === instance && e.sessionId === rollout.session && e.path === path)
  // b.e37 permits an empty session at pre-input waiting. It is bound later
  // only by this instance's reference plus its earlier waiting observation.
  const lateSession = (send: any) => send.session_id === '' && send.transcript_path === '' && lateReference
    && events.some(e => e.type === 'launch-first-waiting' && e.instance === instance && e.key === options.key
      && e.sessionId === '' && Number.isFinite(e.at) && e.at <= send.at)
  const ownSend = (send: any) => typeof rollout.session === 'string' && rollout.session.length > 0
    && typeof path === 'string' && path.length > 0 && (send.session_id === rollout.session || lateSession(send))
    && typeof send.transcript_path === 'string' && (send.transcript_path === path || lateReference)
    && Number.isFinite(send.at) && Number.isSafeInteger(send.transcript_size) && send.transcript_size >= 0
    && (send.transcript_path !== path || send.transcript_size <= rollout.size)
  const inWindow = (send: any, record: CodexRollout['records'][number], acceptedAt: number) => ownSend(send)
    && record.at !== undefined && Number.isFinite(record.at) && send.at >= acceptedAt && send.at <= record.at
    && Number.isSafeInteger(record.offset) && record.offset >= 0
    // Known paths retain their EOF. A late path uses its own zero floor and
    // send timestamp; another file's pre-send EOF is not transferable.
    && (send.transcript_path !== path || send.transcript_size <= record.offset)
  // queue startup compacts delivered items during the real
  // harness crash. Audit their actual earlier journal alongside the surviving
  // suffix; never restore these historical records to the production queue.
  const prefix = options.completedPrefix ?? []
  const lastPrefixSeq = prefix.filter(r => r.kind === 'accepted' && !r.compact).at(-1)?.seq ?? -1
  const journal = [...prefix, ...options.journal.filter(r => r.seq > lastPrefixSeq)]
  requireHarnessEvidence(!rollout.incomplete, 'partial native transcript', 'gate-rollout-incomplete')
  const accepted = journal.filter(r => r.kind === 'accepted' && !r.compact)
  requireHarnessEvidence(accepted.length > 0, 'empty delivery audit', 'gate-delivery-audit-empty')
  const calls = codexShimCalls(options.shim).filter(c => c.instance === instance && c.words.includes('send-keys'))
  const firstReceipts: number[] = []
  let duplicates = 0, previousJournalIndex = -1, previousEventAt = -Infinity, previousReceipt = -1
  for (const a of accepted) {
    const fixed = journal.filter(r => r.seq === a.seq && r.kind === 'fixed')
    requireHarnessEvidence(fixed.length === 1 && fixed[0].parts.length > 0, 'missing/ambiguous fixed item', 'gate-fixed-item-ambiguous')
    let lastDeliveredAt = -Infinity
    for (const [index, text] of fixed[0].parts.entries()) {
      const part = index + 1
      const sends = journal.filter(r => r.seq === a.seq && r.part === part && r.kind === 'sent' && !r.unknown_outcome)
      const delivered = journal.filter(r => r.seq === a.seq && r.part === part && r.kind === 'delivered')
      requireHarnessEvidence(sends.length && delivered.length === 1, 'open item or missing send', 'gate-send-or-delivery-missing')
      const d = delivered[0]
      requireHarnessEvidence(d.receipt.path === path, 'foreign receipt path', 'gate-receipt-path-mismatch')
      const receipt = rollout.records.find(r => r.offset === d.receipt.offset)
      requireHarnessEvidence(receipt?.type === 'response_item' && receipt.role === 'user' && receipt.text === text
        && receipt.at !== undefined && receipt.at >= a.received_at && receipt.at <= d.at, 'receipt is not exact own user take-in', 'gate-receipt-takein-mismatch')
      requireHarnessEvidence(sends.some(s => inWindow(s, receipt, a.received_at)), 'receipt has no own send window', 'gate-receipt-send-window-missing')
      const copies = rollout.records.filter(r => r.type === 'response_item' && r.role === 'user' && r.text === text
        && sends.some(s => inWindow(s, r, a.received_at)))
      requireHarnessEvidence(copies.length > 0 && copies[0]!.offset > previousReceipt, 'first receipts are out of acceptance order', 'gate-first-receipts-out-of-order')
      firstReceipts.push(copies[0]!.offset); previousReceipt = copies[0]!.offset; duplicates += copies.length - 1
      for (const send of sends) {
        requireHarnessEvidence(ownSend(send) && send.at >= a.received_at && send.at <= d.at, 'foreign or invalid send window', 'gate-send-window-invalid')
        requireHarnessEvidence(journal.indexOf(send) > previousJournalIndex && send.at >= previousEventAt, 'next send preceded predecessor message-delivered', 'gate-send-before-predecessor-delivery')
        if (send.send_kind !== 'enter') requireHarnessEvidence(calls.some(c => c.text === text && c.noEnter && c.at >= send.at
          && c.at >= previousEventAt && c.at <= d.at), 'durable text has no actual shim send', 'gate-durable-text-shim-send-missing')
      }
      const actual = calls.filter(c => c.text === text)
      requireHarnessEvidence(actual.every(c => c.at >= previousEventAt), 'actual next text preceded predecessor message-delivered', 'gate-actual-text-before-predecessor-delivery')
      previousJournalIndex = journal.indexOf(d)
      lastDeliveredAt = Math.max(lastDeliveredAt, d.at)
    }
    const deliveredEvents = events.filter(e => e.type === 'item-delivered' && e.seq === a.seq && e.instance === instance)
    requireHarnessEvidence(deliveredEvents.length === 1 && deliveredEvents[0].at >= lastDeliveredAt, 'message-delivered event missing', 'gate-delivered-event-missing')
    const location = a.source === 'slack' ? `chat_id=${JSON.stringify(a.channel)}` : `sender=${JSON.stringify(a.sender)}`
    const logs = options.log.split('\n').filter(line => line.includes('[slack] message-delivered:')
      && line.includes(`(key=${options.key})`) && line.includes(`source=${a.source} ${location} ts=${JSON.stringify(a.ts)} `))
    requireHarnessEvidence(logs.length === 1 && logs[0]!.includes(` at=${deliveredEvents[0].at} `), 'official message-delivered diagnostic missing or ambiguous', 'gate-delivered-diagnostic-ambiguous')
    const loggedAt = Date.parse(/^\[([^\]]+)\]/.exec(logs[0]!)?.[1] ?? '')
    requireHarnessEvidence(Number.isFinite(loggedAt) && loggedAt >= deliveredEvents[0].at, 'official diagnostic time invalid', 'gate-diagnostic-time-invalid')
    previousEventAt = loggedAt
  }
  return { duplicates, firstReceipts, items: accepted.length }
}

/** b.88t: queue startup compaction drops an open item's refused sent/refused
 * pairs. For one recovery audit, add back the pairs observed before the
 * restart only for attempts the restarted journal no longer holds at all and
 * that its compacted watermark covers. Nothing is inferred from a missing
 * record, repeated records stay repeated (refusedTextSends then excuses
 * nothing), and the result is never written to the production queue. */
export function withCompactedRefusals(before: any[], after: any[], seq: number): any[] {
  const item = after.filter(r => r.kind === 'accepted' && r.seq === seq && !r.compact)
  const watermark = item.length === 1 ? item[0].attempt_high_watermark : undefined
  if (!Number.isSafeInteger(watermark)) return after
  const own = (rows: any[], attempt: number) => rows.filter(r => (r.kind === 'sent' || r.kind === 'refused') && r.seq === seq && r.attempt === attempt)
  const restored: any[] = []
  for (const attempt of new Set(before.filter(r => r.kind === 'refused' && r.seq === seq).map(r => r.attempt))) {
    if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > watermark || own(after, attempt).length) continue
    restored.push(...own(before, attempt))
  }
  return restored.length ? [...after, ...restored] : after
}

export function assertCodexRecovery(journal: any[], seq: number, kind: 'retype' | 'no-retype' | 'enter', shim: string, instance: string) {
  const sends = journal.filter(r => r.seq === seq && r.kind === 'sent' && !r.unknown_outcome)
  const fixed = journal.find(r => r.seq === seq && r.kind === 'fixed')
  const calls = codexShimCalls(shim).filter(c => c.instance === instance)
  requireHarnessEvidence(fixed && sends.length, 'recovery item missing', 'recovery-item-missing')
  const sent = calls.filter(c => fixed.parts.includes(c.text))
  // b.88t: a text send AD refused typed nothing. As in the receipt audit, a
  // call is excused only inside its own part's refused text attempt window,
  // one call per refusal; every count below uses the remaining typed calls.
  const refused = new Set<number>()
  fixed.parts.forEach((text: string, index: number) => {
    const own = sent.flatMap((c, i) => c.text === text ? [i] : [])
    for (const k of refusedTextSends(journal, seq, index + 1, own.map(i => sent[i]!))) refused.add(own[k]!)
  })
  const texts = sent.filter((_, i) => !refused.has(i))
  const delivered = journal.find(r => r.seq === seq && r.kind === 'delivered' && r.part === 1)
  requireHarnessEvidence(delivered, 'recovery delivery missing', 'recovery-delivery-missing')
  if (kind === 'retype') requireHarnessEvidence(sends.some(r => r.send_kind === 'retype') && texts.length >= 2
    && texts.some(c => c.at <= delivered.at && sends.some(r => r.send_kind === 'retype' && c.at >= r.at)), 'lost text was not retyped', 'recovery-lost-text-not-retyped')
  if (kind === 'enter') requireHarnessEvidence(sends.some(r => r.send_kind === 'enter' && r.at <= delivered.at) && texts.length === 1
    && calls.some(c => c.key === 'Enter' && sends.some(r => r.send_kind === 'enter' && c.at >= r.at && c.at <= delivered.at)), 'durable recovery Enter missing', 'recovery-enter-missing')
  if (kind === 'no-retype') requireHarnessEvidence(sends.every(r => r.send_kind !== 'retype') && texts.length === 1, 'exact body was retyped', 'recovery-exact-body-retyped')
}
