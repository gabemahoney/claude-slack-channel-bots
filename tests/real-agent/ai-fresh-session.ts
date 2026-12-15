/**  hazard isolation, checked against packed-production receipts. */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { auditReceipts, packedReceiptAdapters, personaTranscripts, readTranscripts, receiptJournal, receiptTakes, transcriptFiles, workloadItem, type ReceiptAdapters, type TranscriptEntry } from '../integration/fixtures/transcript-receipts.ts'
import { coveredCanonicalReceipt, coveredCopyReceipt, coveredOwnReceipt, coveredSendWindow, coveredTakeInView, nativeSendBinding, nativeSendWindow, nativeTakeIn } from './ai-readback.ts'

function check(value: unknown, reason: string): asserts value { if (!value) throw new Error(reason) }
/** The input `seq` indexes the corpus; proof/history seqs are durable items. */
export function freshHazardSession({ seq: ordinal, corpus, journal, own, adapters, previous, key, log = [] }: {
  seq: number; corpus: any[]; journal: any[]; own: TranscriptEntry[]; adapters: ReceiptAdapters;
  previous: { seq: number; session: string }[]; key?: string; log?: readonly string[]
}) {
  const fixture = corpus[ordinal - 1]
  check(Number.isSafeInteger(ordinal) && (fixture?.name.startsWith('hz_') || fixture?.name === 'ex3_peer_bot_spoof'), 'isolation proof requires hazard case')
  const { seq } = workloadItem(journal, ordinal)
  check(journal.filter(r => r.kind === 'accepted' && !r.compact && r.seq === seq).length === 1,
    'hazard acceptance missing or ambiguous')
  const delivered = journal.filter(r => r.kind === 'delivered' && r.seq === seq && !r.compact)
  check(delivered.length === 1, 'hazard must have one exact durable receipt')
  const covered = coveredCanonicalReceipt(delivered[0])
  const accepted = journal.find(r => r.kind === 'accepted' && !r.compact && r.seq === seq)
  const matches = covered ? receiptTakes(own).filter(e => coveredOwnReceipt(journal, key, delivered[0], e, fixture.typed, accepted.received_at))
    : own.filter(e => e.path === delivered[0].receipt?.path && e.uuid === delivered[0].receipt?.uuid)
  check(matches.length === 1, 'hazard native receipt missing or ambiguous')
  const receipt = covered ? coveredTakeInView(own).find(e => e.path === matches[0]!.path && e.offset === matches[0]!.offset)! : matches[0]!
  check(receipt.kind === 'take-in' && typeof receipt.text === 'string'
    && (covered || adapters.receiptTextMatches(receipt.text, fixture.typed)), 'hazard native receipt missing')
  const session = receipt.value.sessionId, path = receipt.path
  check(typeof session === 'string' && session === basename(path, '.jsonl')
    && (covered || receipt.value.type === 'user') && receipt.value.isSidechain !== true && receipt.value.isMeta !== true
    && !path.includes('/subagents/'), 'invalid hazard native session')
  // b.9n7: only the hazard's own reply reminder may share its session. Its
  // journal fixed parts are the wrapper authority for the context check below.
  const reminders = journal.filter(r => r.kind === 'accepted' && !r.compact && r.reminder_for === seq)
  check(reminders.length <= 1 && reminders.every(r => r.source === 'interject' && r.sender === 'reply-reminder'
    && r.seq > seq && Number.isFinite(r.received_at) && r.received_at >= delivered[0].at), 'invalid hazard reply reminder')
  const reminder = reminders[0]
  const reminderParts = reminder ? journal.find(r => r.kind === 'fixed' && r.seq === reminder.seq)?.parts : []
  check(Array.isArray(reminderParts) && (!reminder || reminderParts.length > 0)
    && reminderParts.every((text: unknown) => typeof text === 'string' && text.length > 0), 'hazard reminder wrapper missing')
  check(journal.filter(r => r.seq !== seq && r.seq !== reminder?.seq
    && (r.kind === 'sent' || r.kind === 'submitted' && r.instance_id === `cscb_${key}`))
    .every(r => r.session_id !== session), 'hazard reused earlier delivery session')
  check(previous.every(p => p.seq !== seq && p.session !== session), 'hazard session repeated')
  const native = own.filter(e => e.path === path)
  const contexts = receiptTakes(native)
  for (const [index, row] of corpus.entries()) if (index !== ordinal - 1) {
    check(!contexts.some(e => typeof e.text === 'string' && adapters.receiptTextMatches(e.text, row.typed)), 'hazard transcript contains another fixture wrapper')
    check(!native.some(e => JSON.stringify(e.value).includes(row.msg.message_id ?? row.msg.ts)), 'hazard transcript contains another fixture message identity')
  }
  // The packed matcher unwraps native pasted_content before comparing. A
  // text-prefix check would miss valid receipts or foreign pasted wrappers.
  const takes = contexts.filter(e => typeof e.text === 'string' && e.text.includes('<channel '))
  const matchesText = (entry: TranscriptEntry, text: string) => entry.kind === 'covered-take-in' ? entry.text === text
    : adapters.receiptTextMatches(entry.text!, text)
  const reminderPart = (entry: TranscriptEntry) => reminderParts.findIndex((text: string) => matchesText(entry, text))
  check(takes.length >= 1 && takes.every(e => matchesText(e, fixture.typed)
    || reminder && reminderPart(e) >= 0 && Number.isFinite(e.at) && e.at >= reminder.received_at
      && e.at >= receipt.at && e.offset > receipt.offset), 'hazard transcript contains foreign channel context')
  const bound = nativeSendBinding(key, log)
  for (const copy of takes) {
    const isHazard = matchesText(copy, fixture.typed), item = isHazard ? accepted : reminder
    const part = isHazard ? 1 : reminderPart(copy) + 1, text = isHazard ? fixture.typed : reminderParts[part - 1]
    const completion = isHazard ? delivered[0] : journal.find(r => r.kind === 'delivered' && !r.compact && r.seq === item.seq && r.part === part)
    if (copy.kind === 'covered-take-in') check(
      completion && coveredCopyReceipt(journal, key, completion, copy, text, item.received_at)
        && coveredSendWindow(journal, key, completion, copy, item.received_at), 'hazard covered copy has no bound send window')
    else if (!(isHazard ? copy.path === receipt.path && copy.offset === receipt.offset
      : copy.path === completion?.receipt?.path && (completion.receipt.uuid ? copy.uuid === completion.receipt.uuid
        : copy.offset === completion.receipt.offset))) check(nativeTakeIn(copy, adapters)
      && journal.some(r => r.seq === item.seq && r.part === part && nativeSendWindow(r, copy, item.received_at, bound)),
    isHazard ? 'hazard legacy copy has no bound send window' : 'hazard reminder copy has no bound send window')
  }
  return { seq, fixture: fixture.name, session, path, receipt_uuid: receipt.uuid, channelTakeIns: takes.length, earlierFixtures: 0 }
}

if (import.meta.main) {
  // Same assertion contract as real-case-assertions.ts / real_wait_delivery.
  const RECEIPTS_PENDING_EXIT = 75
  class ReceiptsPending extends Error {}
  try {
    check(existsSync('/etc/cscb-ci-image'), 'isolation proof requires CI image')
    const [state, key, shim, root, corpusPath, number, history] = process.argv.slice(2)
    const ordinal = Number(number), adapters = await packedReceiptAdapters(), paths = transcriptFiles(root!)
    let all: TranscriptEntry[]
    try { all = readTranscripts(paths, adapters) } catch {
      // Only a skipped incomplete final line distinguishes this retry from
      // a malformed complete record or another terminal reader error. Never
      // prove isolation using the permissive reader's incomplete prefix.
      readTranscripts(paths, adapters, true)
      throw new ReceiptsPending('incomplete native transcript snapshot')
    }
    // receiptJournal restores compacted evidence in first-observed order.
    // Live reminder state instead follows the queue's physical append order.
    check(/^[a-z0-9_]+$/.test(key ?? ''), 'Invalid receipt persona key')
    const queuePath = join(state!, 'queue', key! + '.jsonl')
    function queueSnapshot() {
      const text = readFileSync(queuePath, 'utf8'), lines = text.split('\n')
      const records = lines.flatMap((line, index) => {
        if (!line) return []
        try { return [JSON.parse(line)] } catch (error) {
          if (index === lines.length - 1 && !text.endsWith('\n')) throw new ReceiptsPending('incomplete live queue snapshot')
          throw error
        }
      })
      return { text, records }
    }
    const currentQueue = queueSnapshot()
    function readJournal() {
      try { return receiptJournal(state!, key!) } catch (error) {
        // A concurrent append can begin after our validated queue snapshot.
        // Revalidate it before treating a journal-reader error as terminal.
        if (queueSnapshot().text !== currentQueue.text) throw new ReceiptsPending('journal changed during snapshot read')
        throw error
      }
    }
    const journal = readJournal(), logPath = join(state!, 'server.log'), logSnapshot = readFileSync(logPath, 'utf8')
    if (logSnapshot && !logSnapshot.endsWith('\n')) throw new ReceiptsPending('incomplete server log snapshot')
    const log = logSnapshot.split('\n'), own = personaTranscripts(key!, journal, log, all)
    try {
      auditReceipts({ stateDir: state!, key: key!, shimLog: shim!, transcripts: paths, expectedCount: ordinal }, all, adapters)
    } catch (error) { throw new ReceiptsPending(error instanceof Error ? error.message : 'receipt audit failed') }
    // The audit re-reads the queue. A newer acceptance or reminder observation
    // must be audited together with a fresh transcript snapshot on the retry.
    if (queueSnapshot().text !== currentQueue.text || JSON.stringify(readJournal()) !== JSON.stringify(journal)
      || readFileSync(logPath, 'utf8') !== logSnapshot) throw new ReceiptsPending('live evidence changed during receipt audit')
    const previous = existsSync(history!) ? readFileSync(history!, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    const proof = freshHazardSession({ seq: ordinal, corpus: JSON.parse(readFileSync(corpusPath!, 'utf8')), journal, own, adapters, previous, key, log })
    const candidate = currentQueue.records.filter(r => r.kind === 'reply-reminder' && r.seq === proof.seq).at(-1)
      ?? journal.filter(r => r.kind === 'reply-reminder' && r.seq === proof.seq).at(-1)
    const item = journal.find(r => r.kind === 'accepted' && !r.compact && r.seq === proof.seq)
    // An observed waiting row cannot arm a nudge without another working
    // observation. This scenario sends no further input before stopping it.
    // Slack journal items carry no reminder opt-out flag: absent facts wait.
    const settled = candidate ? ['replied', 'cancelled', 'nudged'].includes(candidate.state)
      || candidate.state === 'observed' && candidate.row_state === 'waiting' : item.source !== 'slack'
    if (!settled) throw new ReceiptsPending('hazard reply reminder is unsettled')
    if (candidate?.state === 'nudged' && !journal.some(r => r.kind === 'accepted' && !r.compact
      && r.reminder_for === proof.seq)) throw new ReceiptsPending('hazard reminder acceptance missing')
    appendFileSync(history!, JSON.stringify(proof) + '\n', { mode: 0o600 })
    console.log('recorded: AI fresh session isolation ' + JSON.stringify(proof))
  } catch (error) {
    const pending = error instanceof ReceiptsPending
    console.error((pending ? 'receipts pending: ' : '') + (error instanceof Error ? error.message : 'AI isolation proof failed'))
    process.exitCode = pending ? RECEIPTS_PENDING_EXIT : 1
  }
}
