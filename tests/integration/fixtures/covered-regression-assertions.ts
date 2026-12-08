/** Pure observers of the Round 8 native covered boundaries. No transport. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { assertCoveredSendFault, callArgument, trueCallFlag } from './real-case-assertions.ts'
import { jsonLines, readShimLog, shimCommand, shimWords } from './transcript-receipts.ts'

function check(value: unknown, reason: string): asserts value { if (!value) throw new Error(reason) }
type Call = { at: number; pid?: string; ppid?: string; words: string[] }
/** Deterministic local abandonment starts before AD admission, independently
 * of the native leg's actual retained non-Final copy. */
export function coveredUnadmittedProof(journal: any[], calls: Call[], faults: Call[], row: any, lookup: any, instance: string, seq: number) {
  check(row?.instance_id === instance && row.busy_send === 'covered' && row.agent === 'claude', 'missing own actual covered row')
  check(lookup?.lookup === 'unknown' && lookup.result == null, 'pre-admission control unexpectedly has an AD Result')
  const proof = assertCoveredSendFault(journal, calls, faults, instance, 'unknown-untyped')
  check(proof.intent.seq === seq && proof.intent.session_id === row.session_id, 'pre-admission fault belongs to another item/session')
  const records = journal.filter(r => r.seq === seq)
  check(records.filter(r => r.kind === 'accepted' && !r.compact).length === 1
    && records.filter(r => r.kind === 'fixed' && r.parts.length === 1).length === 1
    && records.filter(r => r.kind === 'submitted').length === 1
    && !records.some(r => ['sent', 'delivered', 'abandoned', 'refused'].includes(r.kind)), 'pre-admission history not open/exact')
  const sends = calls.filter(c => shimCommand(c.words).verb === 'send-keys' && callArgument(c, '--instance-id') === instance)
  check(sends.length === 1 && trueCallFlag(sends[0]!, '--confirmed-delivery')
    && !sends[0]!.words.some(w => /^--(?:key|no-enter)(?:=|$)/.test(w)), 'pre-admission input repeated or used raw keys')
  return proof
}
export function coveredHeadProof(journal: any[], calls: Call[], row: any, lookup: any, instance: string, seq: number, final: boolean) {
  check(row?.instance_id === instance && row.busy_send === 'covered' && row.agent === 'claude', 'missing own actual covered row')
  const records = journal.filter(r => r.seq === seq)
  const accepted = records.filter(r => r.kind === 'accepted' && !r.compact)
  const fixed = records.filter(r => r.kind === 'fixed')
  const submitted = records.filter(r => r.kind === 'submitted')
  const delivered = records.filter(r => r.kind === 'delivered')
  check(accepted.length === 1 && fixed.length === 1 && fixed[0].parts.length === 1 && submitted.length === 1, 'missing exact single-part custody history')
  const intent = submitted[0], result = lookup?.result
  check(intent.instance_id === instance && intent.session_id === row.session_id, 'submitted intent has foreign ownership/session')
  // Held/queued copies have not been issued and have no Result session.
  // Their corrected custody oracle belongs to the real-native heavy leg.
  check(final || result?.class === 'sent_unconfirmed', 'unissued custody belongs to the native oracle')
  check(lookup?.lookup === 'found' && result?.instance_id === instance && result.caller_uuid === intent.caller_uuid
    && result.request_id === intent.delivery_request_id && result.session_id === row.session_id, 'foreign/missing AD Result')
  check(result.final === final, 'wrong AD Final boundary')
  const sends = calls.filter(c => shimCommand(c.words).verb === 'send-keys' && callArgument(c, '--instance-id') === instance)
  check(sends.every(c => callArgument(c, '--send-mode') === 'steer_turn' && trueCallFlag(c, '--confirmed-delivery')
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
    check(result.class === 'sent_unconfirmed' && typeof result.launch_token === 'string' && result.launch_token.length > 0 && delivered.length === 0
      && !records.some(r => r.kind === 'abandoned'), 'non-Final head was closed')
  }
  return { records, text: fixed[0].parts[0], intent }
}

export function coveredAbandonmentProof(journal: any[], history: any[], calls: Call[], takes: any[], instance: string, seq: number, session: string, successorHash: string) {
  const records = journal.filter(r => r.seq === seq)
  check(history.length >= 3 && JSON.stringify(records.slice(0, history.length)) === JSON.stringify(history), 'abandonment lost original text/history')
  const abandoned = records.filter(r => r.kind === 'abandoned')
  check(abandoned.length === 1 && abandoned[0].v === 1 && Number.isFinite(abandoned[0].at)
    && !records.some(r => r.kind === 'delivered'), 'local abandonment was not durable/exact or falsely delivered')
  const text = records.find(r => r.kind === 'fixed')?.parts?.[0]
  check(typeof text === 'string', 'abandoned fixed bytes missing')
  const hash = createHash('sha256').update(text).digest('hex')
  check(/^[a-f0-9]{64}$/.test(successorHash) && successorHash !== hash, 'missing independent successor identity')
  check(takes.filter(r => r.instance_id === instance && r.session_id === session && r.command === 'covered-take-in'
    && r.text_hash === successorHash).length === 1, 'successor intake missing, foreign or duplicated')
  const copies = takes.filter(r => r.instance_id === instance && r.session_id === session
    && r.command === 'covered-take-in' && r.text_hash === hash)
  check(copies.length <= 1, 'AD delivered more than one retained copy')
  check(!calls.some(c => c.at >= abandoned[0].at && shimCommand(c.words).verb?.includes('cancel')), 'abandonment attempted AD cancellation')
  check(!calls.some(c => c.at >= abandoned[0].at && shimCommand(c.words).verb === 'send-keys'
    && callArgument(c, '--instance-id') === instance && callArgument(c, '--text') === text), 'CSCB resubmitted abandoned work')
  return { copies: copies.length, seq, retained: true }
}

export function assertUnrelatedTmuxUntouched(lines: string[], targets: string[]) {
  check(targets.length >= 3 && targets.every(t => typeof t === 'string' && t.length > 0), 'missing unrelated session identity')
  const reads = new Set(['display-message', 'list-sessions', 'list-panes', 'list-windows', 'show-options', 'has-session'])
  for (const line of lines) {
    if (!line.startsWith('call\t')) continue
    const words = shimWords(line.split('\t')[5]!)
    let i = 0
    while (i < words.length && words[i]!.startsWith('-')) {
      if (['-S', '-L', '-f', '-T'].includes(words[i]!)) i += 2
      else i++
    }
    if (reads.has(words[i]!)) continue
    check(!words.some(word => targets.some(target => {
      const plain = word.replace(/^=/, '')
      return plain === target || plain.startsWith(target + ':') || plain.startsWith(target + '.')
    })), 'covered rename acted on an unrelated session')
  }
}

if (import.meta.main) {
  check(existsSync('/etc/cscb-ci-image'), 'covered regression observers require the CI image')
  const [phase, directory, state, key, instance, shim] = process.argv.slice(2)
  if (phase === 'unrelated') {
    const { targets, mark, log } = JSON.parse(readFileSync(join(directory!, 'unrelated.json'), 'utf8'))
    assertUnrelatedTmuxUntouched(readShimLog(log).split('\n').slice(mark), targets)
    console.log('recorded: covered rename unrelated-session action count=0')
    process.exit(0)
  }
  const row = JSON.parse(readFileSync(join(directory!, 'row.json'), 'utf8'))
  const journal = jsonLines(join(state!, 'queue', key! + '.jsonl'))
  const seq = Number(readFileSync(join(directory!, 'seq'), 'utf8'))
  const servers = new Set(readFileSync(join(directory!, 'server'), 'utf8').trim().split(/\s+/))
  const calls = readShimLog(shim!).split('\n').filter(l => l.startsWith('call\t')).map(line => {
    const f = line.split('\t'); return { at: Number(f[1]) * 1000, pid: f[2], ppid: f[3], words: shimWords(f[5]!) }
  }).filter(c => servers.has(c.ppid!))
  if (phase === 'unadmitted') {
    const faults = readShimLog(shim!).split('\n').filter(l => l.startsWith('fault\t')).map(line => {
      const f = line.split('\t'); return { at: Number(f[1]) * 1000, pid: f[2], words: shimWords(f[5]!) }
    })
    coveredUnadmittedProof(journal, calls, faults, row, JSON.parse(readFileSync(join(directory!, 'lookup.json'), 'utf8')), instance!, seq)
    console.log('recorded: covered local abandonment precondition: counted pre-admission fault, actual unknown lookup')
  } else if (phase === 'final' || phase === 'completed') {
    const proof = coveredHeadProof(journal, calls, row, JSON.parse(readFileSync(join(directory!, 'lookup.json'), 'utf8')), instance!, seq, true)
    if (phase === 'final') {
      const native = jsonLines(row.jsonl_path)
      check(!native.some(r => r.type === 'user' && r.message?.content === proof.text), 'covered Final waited for or forged a legacy receipt')
    }
    if (phase === 'completed') writeFileSync(join(directory!, 'successor-hash'), createHash('sha256').update(proof.text).digest('hex'))
    console.log('recorded: covered current-state ' + JSON.stringify({ phase, seq, instance_id: instance, busy_send: row.busy_send }))
  } else if (phase === 'abandoned') {
    const proof = coveredAbandonmentProof(journal, JSON.parse(readFileSync(join(directory!, 'head-history.json'), 'utf8')), calls,
      jsonLines(join(directory!, 'takes.jsonl')), instance!, seq, row.session_id, readFileSync(join(directory!, 'successor-hash'), 'utf8').trim())
    console.log('recorded: local covered abandonment; local history retained ' + JSON.stringify(proof))
  } else throw new Error('unknown covered regression observer')
}
