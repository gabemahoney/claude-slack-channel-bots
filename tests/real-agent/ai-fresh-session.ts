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
  check(journal.filter(r => r.seq !== seq && (r.kind === 'sent' || r.kind === 'submitted' && r.instance_id === `cscb_${key}`))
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
  check(takes.length >= 1 && takes.every(e => e.kind === 'covered-take-in' ? e.text === fixture.typed
    : adapters.receiptTextMatches(e.text!, fixture.typed)), 'hazard transcript contains foreign channel context')
  const bound = nativeSendBinding(key, log)
  for (const copy of takes) {
    if (copy.kind === 'covered-take-in') check(
      coveredCopyReceipt(journal, key, delivered[0], copy, fixture.typed, accepted.received_at)
        && coveredSendWindow(journal, key, delivered[0], copy, accepted.received_at), 'hazard covered copy has no bound send window')
    else if (copy.path !== receipt.path || copy.offset !== receipt.offset) check(nativeTakeIn(copy, adapters)
      && journal.some(r => r.seq === seq && r.part === 1 && nativeSendWindow(r, copy, accepted.received_at, bound)),
    'hazard legacy copy has no bound send window')
  }
  return { seq, fixture: fixture.name, session, path, receipt_uuid: receipt.uuid, channelTakeIns: takes.length, earlierFixtures: 0 }
}

if (import.meta.main) {
  try {
    check(existsSync('/etc/cscb-ci-image'), 'isolation proof requires CI image')
    const [state, key, shim, root, corpusPath, number, history] = process.argv.slice(2)
    const ordinal = Number(number), adapters = await packedReceiptAdapters(), paths = transcriptFiles(root!)
    const all = readTranscripts(paths, adapters), journal = receiptJournal(state!, key!)
    auditReceipts({ stateDir: state!, key: key!, shimLog: shim!, transcripts: paths, expectedCount: ordinal }, all, adapters)
    const log = readFileSync(join(state!, 'server.log'), 'utf8').split('\n')
    const own = personaTranscripts(key!, journal, log, all)
    const previous = existsSync(history!) ? readFileSync(history!, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    const proof = freshHazardSession({ seq: ordinal, corpus: JSON.parse(readFileSync(corpusPath!, 'utf8')), journal, own, adapters, previous, key, log })
    appendFileSync(history!, JSON.stringify(proof) + '\n', { mode: 0o600 })
    console.log('recorded: AI fresh session isolation ' + JSON.stringify(proof))
  } catch (error) { console.error(error instanceof Error ? error.message : 'AI isolation proof failed'); process.exitCode = 1 }
}
