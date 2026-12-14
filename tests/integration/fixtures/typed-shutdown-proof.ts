/** Test 76's private metadata oracle. No TUI, native transcript or live writes.
 * Queue inputs are production-validated snapshots. The only control writes
 * target the contained append-accurate stub, as the former Python oracle did.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'

type Fact = Record<string, any>
interface Call { pos: number; at: number; parent: number; verb: string; identity: string; args: string; pid: number }
class ProofError extends Error {}
function need(ok: unknown, message: string): asserts ok { if (!ok) throw new ProofError(message) }
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const truthy = (value: any): boolean => !!value && (Array.isArray(value) ? value.length > 0 : typeof value === 'object' ? Object.keys(value).length > 0 : true)
const same = (a: string[], b: string[]) => a.length === b.length && a.every((value, i) => value === b[i])
function rows(path: string): Fact[] {
  if (!existsSync(path)) return []
  // A partial append is never evidence. Decode complete bytes strictly.
  const bytes = readFileSync(path), end = bytes.lastIndexOf(10)
  if (end < 0) return []
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end)).split('\n').filter(Boolean).map(line => JSON.parse(line))
}
function item(evidence: string, ts: string, filename = 'queue.jsonl'): [number, string, Fact[]] {
  const queue = rows(join(evidence, filename))
  const accepted = queue.filter(r => r.kind === 'accepted' && !truthy(r.compact) && r.ts === ts)
  need(accepted.length === 1, 'one accepted Slack identity required')
  const seq = accepted[0]!.seq, facts = queue.filter(r => r.seq === seq), fixed = facts.filter(r => r.kind === 'fixed')
  need(fixed.length === 1 && fixed[0]!.parts.length === 1, 'one immutable complete fixed part required')
  return [seq, fixed[0]!.parts[0], facts]
}
const lifecycle = (path: string, identity: string, session: string) => rows(path).filter(r => r.instance_id === identity && r.session_hash === sha(session))
function calls(path: string): Call[] {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines.map(line => {
    const fields = line.split('\t')
    need(fields.length === 7, 'caller projection missing PID')
    const [pos, at, parent, verb, identity, args, pid] = fields
    return { pos: Number(pos), at: Number(at), parent: Number(parent), verb: verb!, identity: identity!, args: args!, pid: Number(pid) }
  })
}
function logAt(evidence: string, body: string): number {
  const matches: number[] = []
  for (const line of readFileSync(join(evidence, 'server.log'), 'utf8').split(/\r?\n/)) {
    const match = /^\[([^\]]+)\] (.*)$/.exec(line)
    if (match?.[2] === body) {
      const at = Date.parse(match[1]!) / 1000
      if (!Number.isFinite(at)) throw new TypeError('invalid timestamp')
      matches.push(at)
    }
  }
  need(matches.length === 1, 'one signal/shutdown log required')
  return matches[0]!
}
function draft(evidence: string, lifePath: string, identity: string, session: string, ts: string): void {
  const [seq, text, facts] = item(evidence, ts), life = lifecycle(lifePath, identity, session)
  const found = life.filter(r => r.event === 'draft-snapshot' && r.input_sha256 === sha(text) && r.input_bytes === Buffer.byteLength(text))
  need(found.length, 'append-accurate draft is not the full fixed original')
  need(facts.some(r => r.kind === 'sent' && r.send_kind === 'text'), 'real send intent missing')
  need(!life.some(r => r.event === 'input-consumed' && r.input_sha256 === sha(text)), 'original was already submitted')
  writeFileSync(join(evidence, 'draft.json'), JSON.stringify({ seq, pid: found.at(-1)!.pid, hash: sha(text), bytes: Buffer.byteLength(text), session_id: session }))
}
function shutdown(evidence: string, lifePath: string, identity: string, session: string, ts: string, serverText: string, leg: string, settleText?: string): void {
  const server = Number(serverText), draftFact: Fact = JSON.parse(readFileSync(join(evidence, 'draft.json'), 'utf8'))
  const allCalls = calls(join(evidence, 'shutdown.calls')), own = allCalls.filter(r => r.parent === server)
  const signal = logAt(evidence, '[slack] Shutting down: received SIGTERM'), complete = logAt(evidence, '[slack] Shutdown complete')
  const pauses = allCalls.filter(r => r.verb === 'pause' && r.parent !== server)
  need(pauses.length === 1 && pauses[0]!.at >= complete, 'CLI pause must follow server shutdown')
  need(!calls(join(evidence, 'empty.calls')).some(r => r.parent === server), 'empty peer made a shutdown AD call')
  const originating = calls(join(evidence, 'before.calls')).filter(r => r.parent === server && r.verb === 'send-keys' && r.args.includes(ts))
  need(originating.length === 1 && originating[0]!.args.includes('--no-enter'), 'one real server-originated Typed text required')
  const keys = own.filter(r => r.verb === 'send-keys'), life = lifecycle(lifePath, identity, session)
  if (leg === 'settled') {
    need(keys.length === 1 && keys[0]!.args.includes('--key Enter') && !keys[0]!.args.includes('--text'), 'shutdown must send exactly one guarded Enter, never text')
    need(signal <= keys[0]!.at && keys[0]!.at < complete && complete <= pauses[0]!.at, 'Enter must precede server exit and CLI pause')
    const consumed = life.filter(r => r.event === 'input-consumed' && Number(r.at) >= signal)
    need(same(consumed.map(r => r.input_sha256), [draftFact.hash, sha('/exit')]), 'full original and standalone /exit required, with no joined or partial prompt')
    need(consumed[0]!.input_bytes === draftFact.bytes, 'original byte count changed')
    const hooks = rows(join(dirname(evidence), 'bin', `stub-claude-hooks.${session}.jsonl`))
    const waiting = hooks.filter(r => r.command === 'shutdown-waiting-hook-start' && Number(r.at) >= signal && Number(r.at) < keys[0]!.at).map(r => Number(r.at))
    need(waiting.length === 1 && own.some(r => r.verb === 'get' && waiting[0]! <= r.at && r.at < keys[0]!.at), 'guarded Enter needs a fresh read after the registered waiting hook')
    need(hooks.some(r => r.command === 'shutdown-turn' && Number(r.at) >= signal), 'submitted turn not opened')
    const workingRow = JSON.parse(readFileSync(join(evidence, 'pause-working.row.json'), 'utf8'))
    const waitingRow = JSON.parse(readFileSync(join(evidence, 'pause-waiting.row.json'), 'utf8'))
    for (const [row, state] of [[workingRow, 'working'], [waitingRow, 'waiting']] as const) {
      need(row.instance_id === identity && row.session_id === session && row.busy_send === 'not_covered' && row.state === state,
        'pause barrier must observe the same uncovered conversation working then waiting')
    }
    const turnStops = hooks.filter(r => r.command === 'shutdown-waiting-hook-start' && Number(r.at) > Number(consumed[0]!.at))
    need(turnStops.length === 1 && complete <= workingRow.at && pauses[0]!.at <= workingRow.at &&
      workingRow.at <= Number(turnStops[0]!.at) && Number(turnStops[0]!.at) <= waitingRow.at && waitingRow.at <= Number(consumed[1]!.at),
      'submitted turn may end only after server exit and working observation, before standalone exit')
    need(!allCalls.some(r => r.verb === 'kill'), 'settled pause escalated to kill')
  } else {
    const settleMs = Number(settleText)
    need(!keys.length, 'working past deadline must not receive a server key')
    need(complete - signal <= settleMs / 1000 + 5, 'server exceeded settling plus normal shutdown bound')
    need(complete - signal >= settleMs / 1000 - 0.2, 'working candidate did not receive its settle opportunity')
    const [, text, facts] = item(evidence, ts, 'at-server-exit.jsonl')
    need(sha(text) === draftFact.hash, 'fixed original changed')
    need(!facts.some(r => ['delivered', 'abandoned', 'refused'].includes(r.kind)), 'interrupted head was closed')
    need(!life.some(r => r.event === 'input-consumed' && r.input_sha256 === sha(text) && Number(r.at) < complete), 'timeout submitted the original')
    need(!life.some(r => r.event === 'input-consumed' && Number(r.at) >= signal), 'working pause must type neither original nor exit')
    const kills = allCalls.filter(r => r.verb === 'kill')
    need(kills.length === 1 && kills[0]!.parent === pauses[0]!.parent && kills[0]!.at >= pauses[0]!.at,
      'working pause must be followed by the same CLI caller kill')
    const cli = readFileSync(join(evidence, 'cli-stop.out'), 'utf8').split(/\r?\n/)
    need(cli.some(line => line.includes(identity) && line.includes('pause failed') && line.includes('ErrSpawnNotPausable') && line.includes('state=working')),
      'timeout pause must report native working-row refusal')
    need(cli.some(line => line.includes(identity) && line.includes('outcome=killed kill_sent=true')),
      'timeout CLI kill must confirm it killed the live worker')
  }
  console.log('recorded: typed-shutdown ' + JSON.stringify({ leg, instance_id: identity, session_id: session, server_pid: server,
    worker_pid: draftFact.pid, seq: draftFact.seq, text_sha256: draftFact.hash, text_bytes: draftFact.bytes,
    signal_at: signal, shutdown_at: complete, pause_at: pauses[0]!.at, server_enters: keys.length, empty_server_calls: 0 }))
}
async function recover(evidence: string, lifePath: string, identity: string, session: string, headTs: string, successorTs: string, binDir: string): Promise<void> {
  const old = JSON.parse(readFileSync(join(evidence, 'draft.json'), 'utf8')).pid
  const expected = [headTs, successorTs].map(ts => sha(item(evidence, ts)[1])), deadline = performance.now() + 110_000
  const released = new Set<string>()
  while (performance.now() < deadline) {
    const fresh = lifecycle(lifePath, identity, session).filter(r => r.event === 'input-consumed' && r.pid !== old)
    const messages = fresh.filter(r => r.input_sha256 !== sha('/mcp reconnect') && r.input_bytes)
    need(same(messages.map(r => r.input_sha256), expected.slice(0, messages.length)), 'recovery duplicated, merged or reordered input')
    for (const r of messages) {
      if (!released.has(r.input_sha256)) {
        appendFileSync(join(binDir, `stub-claude-hooks.${session}`), 'stop\n')
        released.add(r.input_sha256)
      }
    }
    if (messages.length === 2) return
    await Bun.sleep(100)
  }
  throw new ProofError('recovery held the interrupted original or its successor')
}
function final(evidence: string, lifePath: string, identity: string, session: string, headTs: string, successorTs: string): void {
  const old = JSON.parse(readFileSync(join(evidence, 'draft.json'), 'utf8')).pid
  const expected = [headTs, successorTs].map(ts => item(evidence, ts))
  const fresh = lifecycle(lifePath, identity, session).filter(r => r.event === 'input-consumed' && r.pid !== old && r.input_bytes && r.input_sha256 !== sha('/mcp reconnect'))
  need(same(fresh.map(r => r.input_sha256), expected.map(([, text]) => sha(text))), 'original/successor must each submit exactly once FIFO')
  need(new Set(fresh.map(r => r.pid)).size === 1, 'recovery changed worker mid-delivery')
  const launches = calls(join(evidence, 'restart.calls')).filter(r => ['spawn', 'resume'].includes(r.verb) && r.args.includes('--delivery typed'))
  const resumes = launches.filter(r => r.verb === 'resume')
  need(resumes.length === 1 && !launches.some(r => r.args.includes('--reuse-finished')), 'same conversation needs one real Typed resume, never a fresh reuse')
  need(resumes[0]!.at < Number(fresh[0]!.at), 'recovery submitted before later launch')
  const killed = JSON.parse(readFileSync(join(evidence, 'killed.row.json'), 'utf8'))
  const restarted = JSON.parse(readFileSync(join(evidence, 'restarted.row.json'), 'utf8'))
  need(killed.instance_id === identity && restarted.instance_id === identity && killed.session_id === session && restarted.session_id === session &&
    ['ended', 'missing'].includes(killed.state) && restarted.state === 'waiting' && restarted.busy_send === 'not_covered',
    'kill and resume must retain the same conversation in authoritative AD reads')
  const completions: number[] = []
  for (const [, , facts] of expected) {
    need(!facts.some(r => ['abandoned', 'refused'].includes(r.kind)), 'recovery discarded accepted work')
    const delivered = facts.filter(r => r.kind === 'delivered' && r.part === 1 && truthy(r.receipt))
    need(delivered.length === 1, 'exact receipt-backed durable completion missing')
    completions.push(delivered[0]!.at)
  }
  need(completions[0]! <= completions[1]! && completions[0]! / 1000 <= Number(fresh[1]!.at), 'successor arrived before the original durable completion')
  console.log('recorded: typed-shutdown recovery original=1 successor=1 receipt-backed=true FIFO=true')
}
if (import.meta.main) {
  try {
    const [command, evidence, ...args] = process.argv.slice(2)
    if (!evidence) throw new TypeError('missing evidence directory')
    if (command === 'draft') draft(evidence, ...args as [string, string, string, string])
    else if (command === 'shutdown') shutdown(evidence, ...args as [string, string, string, string, string, string, string?])
    else if (command === 'recover') await recover(evidence, ...args as [string, string, string, string, string, string])
    else if (command === 'final') final(evidence, ...args as [string, string, string, string, string])
    else throw new TypeError('unknown command')
  } catch (error) {
    // Only fixed assertion labels may cross the output boundary. Never print
    // raw filesystem, parsing or other evidence errors, or their input values.
    console.error('FAIL: typed-shutdown proof: ' + (error instanceof ProofError ? error.message : 'evidence unreadable'))
    process.exitCode = 1
  }
}
