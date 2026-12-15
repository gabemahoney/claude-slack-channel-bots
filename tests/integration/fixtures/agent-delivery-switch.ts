/** Test 74's mixed-route evidence. Importing this module performs no IO or client discovery. */
import { existsSync, realpathSync, lstatSync, openSync, closeSync, fstatSync, ftruncateSync, readFileSync, writeFileSync, constants } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'

type Fact = Record<string, any>
export interface SwitchItem { name: string; channel: string; ts: string; route: 'covered' | 'typed'; open?: boolean }
export interface SwitchCall { pos: number; at: number; parent: number; pid: number; verb: string; instance: string; args: string[] }
export interface SwitchLife { pid: number; startTicks: string; tmux_session_id: string; tmux_socket: string | null; tmux_session_name: string }
export interface LaunchOutcome { at: number; parent: number; verb: string; outcome: string }
export interface SwitchSnapshot {
  at: number; row: Fact; queue: Fact[]; hooks: Fact[]; results: Fact[]; transcript: Fact[]
  calls: SwitchCall[]; launches: Fact[]; items: SwitchItem[]; life: SwitchLife | null
  trail: Fact[]; launchOutcomes: LaunchOutcome[]
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
class SwitchEvidenceError extends Error {}
function need(value: unknown, label: string): asserts value { if (!value) throw new SwitchEvidenceError(label) }
function only<T>(values: T[], label: string): T { need(values.length === 1, label); return values[0]! }
function arg(args: string[], key: string): string | undefined {
  const at = args.indexOf(key)
  return at < 0 ? args.find(w => w.startsWith(key + '='))?.slice(key.length + 1) : args[at + 1]
}
const optionCount = (args: string[], key: string) => args.filter(w => w === key || w.startsWith(key + '=')).length
function flag(args: string[], key: string): boolean {
  const flags = args.filter(w => w === key || w.startsWith(key + '='))
  if (flags.length !== 1) return false
  if (flags[0] !== key) return flags[0] === key + '=true'
  const next = args[args.indexOf(key) + 1]
  return next === undefined || next.startsWith('--') || next === 'true'
}
function item(s: SwitchSnapshot, name: string) {
  const expected = only(s.items.filter(r => r.name === name), 'item expectation')
  const accepted = only(s.queue.filter(r => r.kind === 'accepted' && !r.compact && r.channel === expected.channel && r.ts === expected.ts), 'accepted identity')
  const facts = s.queue.filter(r => r.seq === accepted.seq)
  const fixed = facts.filter(r => r.kind === 'fixed')
  need(fixed.length <= 1 && (!fixed.length || fixed[0]!.parts?.length === 1), 'single fixed part')
  const text: string | undefined = fixed[0]?.parts[0]
  const hooks = text === undefined ? [] : s.hooks.filter(h => h.text_hash === hash(text))
  const sends = text === undefined ? [] : s.calls.filter(c => c.verb === 'send-keys' && arg(c.args, '--text') === text)
  return { expected, accepted, facts, text, hooks, sends }
}
export function assertIdentity(s: SwitchSnapshot): void {
  const r = s.row
  need(typeof r.instance_id === 'string' && r.instance_id === `cscb_${r.labels?.persona}` && r.labels?.service === 'cscb', 'row identity')
  need(r.agent === 'claude' && typeof r.session_id === 'string' && r.session_id.length > 0 &&
    typeof r.jsonl_path === 'string' && r.jsonl_path.length > 0 && ['covered', 'not_covered'].includes(r.busy_send), 'row conversation')
  need(s.launches.length > 0 && s.launches.every(l => l.instance_id === r.instance_id), 'worker launches')
  // The shim samples time before flock. Independent reads may append in the
  // opposite order; positions, not sampled times, order the complete log.
  need(s.calls.every((c, i) => c.instance === r.instance_id && c.parent > 0 && c.pid > 0 && Number.isFinite(c.at) &&
    (i === 0 || c.pos > s.calls[i - 1]!.pos)), 'call provenance')
  if (s.life) need(Number.isSafeInteger(s.life.pid) && s.life.pid > 0 && /^[0-9]+$/.test(s.life.startTicks) &&
    /^\$[0-9]+$/.test(s.life.tmux_session_id) && s.life.tmux_session_name === r.tmux_session_name &&
    s.life.tmux_socket === (r.tmux_socket ?? null), 'worker process identity')
  else need(['ended', 'missing'].includes(r.state), 'live worker missing')
}
function sameLife(a: SwitchLife | null, b: SwitchLife | null): boolean {
  return !!a && !!b && (['pid', 'startTicks', 'tmux_session_id', 'tmux_socket', 'tmux_session_name'] as const).every(k => a[k] === b[k])
}
/** These are post-return server lines, not guesses from shim call starts. */
export function readLaunchOutcomes(log: string, ref: string, instance: string, parent: number): LaunchOutcome[] {
  const bodies = new Map([
    [`[slack] spawnForPersona: spawned ${ref} instanceId=${instance}`, ['spawn', 'ok']],
    [`[slack] spawnForPersona: ErrInstanceIdCollision for ${ref} — fetching current state`, ['spawn', 'ErrInstanceIdCollision']],
    [`[slack] spawnForPersona: resumed ${ref}`, ['resume', 'ok']],
  ])
  return log.split('\n').flatMap(line => {
    const m = /^\[([^\]]+)\] (.*)$/.exec(line), match = m && bodies.get(m[2]!)
    if (!match) return []
    const at = Date.parse(m![1]!)
    need(Number.isFinite(at) && parent > 0, 'launch outcome stamp')
    return [{ at, parent, verb: match[0]!, outcome: match[1]! }]
  })
}
function launchPairs(s: SwitchSnapshot) {
  const calls = s.calls.filter(c => ['spawn', 'resume'].includes(c.verb))
  need(calls.every((c, i) => i === 0 || c.at >= calls[i - 1]!.at), 'launch call order')
  let last = -1
  const paired = calls.map((call, i) => {
    const delivery = arg(call.args, '--delivery')
    need((delivery === 'typed' || delivery === 'busy_send') && optionCount(call.args, '--delivery') === 1,
      'launch delivery selection')
    need(optionCount(call.args, '--send-mode') === (delivery === 'busy_send' ? 1 : 0) &&
      (delivery !== 'busy_send' || arg(call.args, '--send-mode') === 'steer_turn'), 'launch timing selection')
    need(['--confirmed-delivery', '--confirm-from-transcripts', '--busy-send-timing', '--allow-pending'].every(flag => optionCount(call.args, flag) === 0),
      'launch default or input override')
    const match = only(s.launchOutcomes.map((result, index) => ({ result, index })).filter(({ result }) =>
      result.parent === call.parent && result.verb === call.verb && result.at + 1 > call.at && result.at <= s.at &&
      (!calls[i + 1] || result.at <= calls[i + 1]!.at)), 'paired launch outcome')
    need(match.index > last, 'launch outcome order'); last = match.index
    if (call.verb === 'resume' && match.result.outcome === 'ok') {
      const moves = s.trail.filter(t => t.event === 'ad.resume.moved_to_pending' && t.source === 'ad_resume' &&
        t.instance_id === s.row.instance_id && t.session_id === s.row.session_id &&
        Date.parse(t.ts) + 1 > call.at && Date.parse(t.ts) <= match.result.at)
      only(moves, 'resume launch trail')
      need(!s.trail.some(t => t.event === 'ad.resume.restored' && t.instance_id === s.row.instance_id &&
        Date.parse(t.ts) + 1 > call.at && (!calls[i + 1] || Date.parse(t.ts) <= calls[i + 1]!.at)), 'resume was restored')
    }
    return { call, result: match.result }
  })
  need(paired.length === s.launchOutcomes.length, 'orphan launch outcome')
  return paired
}
/** Exact invocation-PID pairing, using the shared reconnect observer's time rule. */
export function sendOutcome(s: SwitchSnapshot, call: SwitchCall): Fact {
  const next = s.calls.find(c => c.pos > call.pos && c.verb === 'send-keys')
  need(!next || next.at >= call.at, 'send call order')
  const result = only(s.trail.filter(t => t.event === 'ad.send_keys.called' && t.source === 'ad_send_keys' &&
    t.instance_id === call.instance && t.caller_pid === call.pid && Date.parse(t.ts) + 1 > call.at &&
    Date.parse(t.ts) <= (next?.at ?? s.at)), 'paired send outcome')
  need(typeof result.outcome === 'string', 'send outcome')
  return result
}
// b.7gi: the RC's no-Enter text waits for ready plus 1.5 s (bounded, about
// 12 s) and then returns ok, well inside Test 74's waits, so the typed
// transaction normally has no refusal. This AD state guard, before all input,
// stays the only proven pre-input refusal. An ErrSubmissionUnconfirmed name
// alone does NOT prove not_started; a new retryable outcome needs its forwarded
// structured proof before it is added here.
function preInputRefusal(result: Fact): boolean {
  return result.outcome === 'ErrSpawnNotInteractive' && result.row_state === 'pending' && result.allow_pending === false
}
function sameConversation(a: SwitchSnapshot, b: SwitchSnapshot): void {
  assertIdentity(a); assertIdentity(b)
  for (const key of ['instance_id', 'session_id', 'jsonl_path', 'cwd']) need(a.row[key] === b.row[key], 'conversation changed')
}
function resultFor(s: SwitchSnapshot, intent: Fact): Fact {
  const o = only(s.results.filter(o => o.caller_uuid === intent.caller_uuid && o.delivery_request_id === intent.delivery_request_id), 'pair observation')
  const r = o.result
  need(o.lookup === 'found' && Number.isFinite(o.at) && o.at >= intent.at && o.at <= s.at && r &&
    r.caller_uuid === intent.caller_uuid && r.request_id === intent.delivery_request_id && r.instance_id === s.row.instance_id, 'result binding')
  return r
}
export function assertWaitingItem(s: SwitchSnapshot, name: string, held: boolean): void {
  const x = item(s, name)
  need(!x.facts.some(r => ['sent', 'delivered', 'refused', 'submission-blocked'].includes(r.kind)) && !x.hooks.length, 'waiting item took input')
  const intents = x.facts.filter(r => r.kind === 'submitted')
  if (!held) { need(!intents.length && !x.sends.length, 'queued item sent'); return }
  const intent = only(intents, 'held intent'), r = resultFor(s, intent)
  need(intent.instance_id === s.row.instance_id && intent.session_id === s.row.session_id && intent.part === 1 &&
    r.class === 'held' && r.final === false && r.resend_safe === false && r.launch_token === null, 'real held result')
  const send = only(x.sends, 'one held send')
  assertCoveredCall(send, intent)
  need(sendOutcome(s, send).outcome === 'ok', 'held admission outcome')
}
export function assertHeldItems(s: SwitchSnapshot, names: string[]): void {
  need(names.length >= 2 && new Set(names).size === names.length, 'several held items')
  const intents = names.map(name => {
    assertWaitingItem(s, name, true)
    return only(item(s, name).facts.filter(r => r.kind === 'submitted'), 'held intent')
  })
  need(new Set(intents.map(r => JSON.stringify([r.caller_uuid, r.delivery_request_id]))).size === names.length, 'distinct held Pairs')
  let previous = -1, previousSend = -1
  for (const [index, intent] of intents.entries()) {
    const position = s.queue.indexOf(intent), send = only(item(s, names[index]!).sends, 'held send')
    need(position > previous && send.pos > previousSend, 'held Pair order')
    previous = position; previousSend = send.pos
  }
}
function assertCoveredCall(c: SwitchCall, intent: Fact): void {
  need(arg(c.args, '--send-mode') === 'steer_turn' && flag(c.args, '--confirmed-delivery') &&
    optionCount(c.args, '--text') === 1 && optionCount(c.args, '--send-mode') === 1 &&
    optionCount(c.args, '--caller-uuid') === 1 && optionCount(c.args, '--delivery-request-id') === 1 &&
    optionCount(c.args, '--key') === 0 && optionCount(c.args, '--no-enter') === 0 &&
    arg(c.args, '--caller-uuid') === intent.caller_uuid && arg(c.args, '--delivery-request-id') === intent.delivery_request_id &&
    c.at >= intent.at, 'covered call binding')
}
export function assertUnlaunched(a: SwitchSnapshot, b: SwitchSnapshot, names: string[], heldHead: boolean): void {
  sameConversation(a, b)
  need(b.row.busy_send === a.row.busy_send && sameLife(a.life, b.life) &&
    b.launches.length === a.launches.length && b.row.state === 'working', 'configuration caused Launch or coverage change')
  const mark = Math.max(0, ...a.calls.map(c => c.pos))
  need(!b.calls.some(c => c.pos > mark && ['spawn', 'resume', 'send-keys'].includes(c.verb)), 'input or Launch before restart')
  names.forEach(name => assertWaitingItem(b, name, heldHead))
}
export function assertSwitched(a: SwitchSnapshot, b: SwitchSnapshot, delivery: 'typed' | 'busy_send'): void {
  sameConversation(a, b)
  need(b.row.busy_send === (delivery === 'typed' ? 'not_covered' : 'covered') &&
    a.life && b.life && !sameLife(a.life, b.life) &&
    BigInt(b.life.startTicks) > BigInt(a.life.startTicks), 'switch publication')
  const mark = Math.max(0, ...a.calls.map(c => c.pos))
  const pairs = launchPairs(b).filter(p => p.call.pos > mark)
  need(pairs.length === 2 && pairs[0]!.call.verb === 'spawn' && pairs[0]!.result.outcome === 'ErrInstanceIdCollision' &&
    !pairs[0]!.call.args.some(w => w === '--reuse-finished' || w.startsWith('--reuse-finished=')), 'one plain collision probe')
  const { call: launch, result } = pairs[1]!
  need(result.outcome === 'ok' && launch.verb === 'resume' && arg(launch.args, '--delivery') === delivery &&
    b.calls.some(c => c.verb === 'get' && c.parent === launch.parent && c.pos > pairs[0]!.call.pos && c.pos < launch.pos), 'explicit switching Resume')
  need(b.launches.length === a.launches.length + 1, 'one new worker')
  need(a.launches.every((l, i) => JSON.stringify(l) === JSON.stringify(b.launches[i])), 'worker history changed')
  const worker = b.launches.at(-1)!
  need(worker.cwd === b.row.cwd && worker.argv.filter((w: string) => w === '--resume' || w.startsWith('--resume=')).length === 1 &&
    arg(worker.argv, '--resume') === b.row.session_id, 'resumed worker identity')
}
export function assertSafeFallback(before: SwitchSnapshot, after: SwitchSnapshot, name: string): void {
  assertWaitingItem(before, name, true)
  const old = only(item(before, name).facts.filter(r => r.kind === 'submitted'), 'original held intent')
  retiredBeforeTyped(after, old, item(after, name))
}
function retiredBeforeTyped(s: SwitchSnapshot, old: Fact, x: ReturnType<typeof item>): void {
  const r = resultFor(s, old)
  need(r.class === 'not_started' && r.final === true && r.reason === 'delivery_switched' &&
    r.resend_safe === true && r.retry_with === 'new_id', 'safe final retirement')
  const refusal = only(x.facts.filter(f => f.kind === 'refused' && f.attempt === old.attempt), 'durable refusal')
  const typed = x.sends.filter(c => arg(c.args, '--send-mode') !== 'steer_turn')
  need(Number.isFinite(refusal.at) && typed.length > 0 && refusal.at <= typed[0]!.at &&
    x.facts.indexOf(refusal) < x.facts.findIndex(f => f.kind === 'sent'), 'refusal before typed fallback')
  typedTransaction(s, x)
}
/** One actual text/Enter transaction; at most one proven, durably refused text
 * may precede it. An uncertain send or a retype is never erased by a receipt. */
function typedTransaction(s: SwitchSnapshot, x: ReturnType<typeof item>, takeAt = Infinity): number[] {
  const texts = x.sends.filter(c => arg(c.args, '--send-mode') !== 'steer_turn')
  const intents = x.facts.filter(f => f.kind === 'sent')
  need(texts.length >= 1 && texts.length <= 2 && intents.length === texts.length, 'bounded typed attempts')
  const claimed: number[] = []
  for (const [i, text] of texts.entries()) {
    const intent = intents[i]!, nextText = s.calls.find(c => c.pos > text.pos && c.verb === 'send-keys' && arg(c.args, '--text') !== undefined)
    need(intent.send_kind === 'text' && intent.part === 1 && intent.session_id === s.row.session_id &&
      intent.transcript_path === s.row.jsonl_path && intent.at <= text.at && text.at <= takeAt &&
      (!intents[i + 1] || text.at < intents[i + 1]!.at) &&
      intents.filter(f => f.attempt === intent.attempt).length === 1 && flag(text.args, '--no-enter') &&
      optionCount(text.args, '--text') === 1 && optionCount(text.args, '--key') === 0 &&
      optionCount(text.args, '--send-mode') === 0 && optionCount(text.args, '--confirmed-delivery') === 0, 'typed intent binding')
    const keys = s.calls.filter(c => c.pos > text.pos && (!nextText || c.pos < nextText.pos) && c.verb === 'send-keys')
    const outcome = sendOutcome(s, text), refusals = x.facts.filter(f => f.kind === 'refused' && f.attempt === intent.attempt)
    claimed.push(text.pos)
    if (i < texts.length - 1) {
      const refused = only(refusals, 'typed durable refusal')
      need(preInputRefusal(outcome) && keys.length === 0 && refused.at + 1 >= Date.parse(outcome.ts) &&
        refused.at >= text.at && refused.at <= intents[i + 1]!.at, 'safe typed retry')
    } else {
      need(outcome.outcome === 'ok' && !refusals.length, 'one actual typed handover')
      const enter = only(keys, 'one typed Enter')
      need(arg(enter.args, '--key') === 'Enter' && optionCount(enter.args, '--key') === 1 &&
        optionCount(enter.args, '--text') === 0 && optionCount(enter.args, '--send-mode') === 0 &&
        optionCount(enter.args, '--no-enter') === 0 && optionCount(enter.args, '--confirmed-delivery') === 0 &&
        enter.at <= takeAt && sendOutcome(s, enter).outcome === 'ok', 'typed Enter outcome')
      claimed.push(enter.pos)
    }
  }
  need(!x.facts.some(f => f.kind === 'submission-blocked'), 'uncertain typed handover')
  return claimed
}
/** Mixed routes use the existing stub audit; the native task-notification oracle is unchanged. */
export async function assertReceived(s: SwitchSnapshot, name: string, stop = true): Promise<number> {
  const { coveredPartCompletion } = await import('./stub-submission-audit.ts')
  const x = item(s, name)
  need(typeof x.text === 'string', 'fixed text')
  const take = only(x.hooks.filter(h => h.command === 'submitted'), 'unique worker take-in')
  need(take.instance_id === s.row.instance_id && take.session_id === s.row.session_id &&
    Number(take.at) * 1000 >= x.accepted.received_at, 'take-in ownership')
  const receipt = only(x.hooks.filter(h => ['receipt', 'receipt-only'].includes(h.command)), 'unique worker receipt')
  need(receipt.instance_id === take.instance_id && receipt.session_id === take.session_id && Number(receipt.at) >= Number(take.at), 'receipt ownership')
  const native = only(s.transcript.filter(t => t.type === 'user' && t.message?.role === 'user' && t.message.content === x.text), 'unique exact transcript receipt')
  need(native.sessionId === take.session_id && typeof native.uuid === 'string' && native.uuid.length > 0 &&
    Date.parse(native.timestamp) >= Number(take.at) * 1000, 'transcript receipt binding')
  const delivered = only(x.facts.filter(f => f.kind === 'delivered' && f.part === 1), 'durable delivery')
  let boundary = Number(receipt.at) * 1000
  if (x.expected.route === 'covered') {
    const intent = only(x.facts.filter(f => f.kind === 'submitted'), 'one covered intent')
    const r = resultFor(s, intent)
    need(r.final === true && ['delivered_confirmed', 'sent_unconfirmed'].includes(r.class) &&
      (r.class !== 'sent_unconfirmed' || ['handed_over_not_proven', 'wait_turn_raced'].includes(r.reason)) &&
      r.session_id === take.session_id && typeof r.launch_token === 'string' && r.launch_token.length > 0 &&
      delivered.ad?.launch_token === r.launch_token, 'AD receipt result')
    need(!x.facts.some(f => ['sent', 'refused'].includes(f.kind)), 'covered item used typed')
    const send = only(x.sends, 'one covered send')
    assertCoveredCall(send, intent)
    need(sendOutcome(s, send).outcome === 'ok', 'covered admission outcome')
    const complete = coveredPartCompletion({ ...s.row, busy_send: 'covered' } as any, s.queue, s.hooks as any, delivered, x.text, stop)
    need(complete !== undefined, 'covered completion'); boundary = complete
    const wake = only(x.hooks.filter(h => h.command === 'covered-take-in'), 'real callback take-in')
    need(wake.instance_id === take.instance_id && wake.session_id === take.session_id && Number(wake.at) <= Number(take.at), 'wake binding')
  } else {
    const prior = x.facts.filter(f => f.kind === 'submitted')
    const covered = x.sends.filter(c => arg(c.args, '--send-mode') === 'steer_turn')
    need(prior.length === (['pretyped', 'posttyped'].includes(name) ? 1 : 0) && covered.length === prior.length, 'no extra original sends')
    if (prior.length) {
      assertCoveredCall(covered[0]!, prior[0]!)
      need(sendOutcome(s, covered[0]!).outcome === 'ok', 'original admission outcome')
      retiredBeforeTyped(s, prior[0]!, x)
    }
    need(delivered.receipt?.path === s.row.jsonl_path && delivered.receipt?.uuid === native.uuid, 'typed durable receipt')
    typedTransaction(s, x, Number(take.at) * 1000)
    if (stop) {
      const end = only(x.hooks.filter(h => h.event === 'Stop' && ['receipt', 'stop'].includes(h.command)), 'typed Stop')
      need(end.instance_id === take.instance_id && end.session_id === take.session_id && Number(end.at) >= Number(receipt.at), 'Stop binding')
      boundary = Number(end.at) * 1000
    }
  }
  return boundary
}
export async function assertHistory(s: SwitchSnapshot): Promise<void> {
  const { auditSubmissions } = await import('./stub-submission-audit.ts')
  assertIdentity(s)
  const accepts = s.queue.filter(f => f.kind === 'accepted' && !f.compact)
  need(accepts.length === s.items.length && new Set(accepts.map(a => a.seq)).size === accepts.length, 'exact acceptance count')
  need(auditSubmissions(s.queue as any, s.hooks as any).length === 0, 'submission audit')
  let previousSeq = 0
  for (const expected of s.items) {
    const x = item(s, expected.name)
    need(x.accepted.seq > previousSeq, 'acceptance FIFO'); previousSeq = x.accepted.seq
    await assertReceived(s, expected.name, !expected.open)
  }
  // Typed still waits for the predecessor's Stop before successor input.
  {
    const end = await assertReceived(s, 'pretyped'), next = item(s, 'posttyped')
    need(next.hooks.filter(h => ['submitted', 'covered-take-in'].includes(h.command)).every(h => Number(h.at) * 1000 >= end), 'successor overtook Stop')
  }
  // Busy Send may hand both Messages over in one wake with a common Stop.
  const { coveredPairOrder } = await import('./stub-submission-audit.ts')
  need(coveredPairOrder({ ...s.row, busy_send: 'covered' } as any, s.queue, s.hooks as any,
    ['prebusy', 'postbusy'].map(name => item(s, name).accepted.seq), true), 'busy Pair completion order')
  const claimed = s.items.flatMap(e => {
    const x = item(s, e.name), covered = x.sends.filter(c => arg(c.args, '--send-mode') === 'steer_turn').map(c => c.pos)
    return e.route === 'typed' ? [...covered, ...typedTransaction(s, x)] : covered
  })
  const sends = s.calls.filter(c => c.verb === 'send-keys')
  need(new Set(claimed).size === claimed.length && claimed.length === sends.length && sends.every(c => claimed.includes(c.pos)), 'unaccounted send-keys')
  const outcomes = sends.map(c => sendOutcome(s, c))
  need(outcomes.every((o, i) => i === 0 || s.trail.indexOf(o) > s.trail.indexOf(outcomes[i - 1]!)), 'send outcome order')
  const launches = launchPairs(s)
  need(launches.length === 5 && launches.filter(p => p.result.outcome === 'ok').length === 3 &&
    launches[0]!.call.verb === 'spawn' && launches[0]!.result.outcome === 'ok' && s.launches.length === 3, 'whole launch history')
  for (const [index, delivery] of [[1, 'typed'], [3, 'busy_send']] as const) {
    need(launches[index]!.call.verb === 'spawn' && launches[index]!.result.outcome === 'ErrInstanceIdCollision' &&
      launches[index + 1]!.call.verb === 'resume' && launches[index + 1]!.result.outcome === 'ok' &&
      arg(launches[index + 1]!.call.args, '--delivery') === delivery, 'whole switching sequence')
  }
}

/** Select a control from fresh worker facts, preserving the saved evidence. */
export async function selectRelease(s: SwitchSnapshot, fresh: { row: Fact; hooks: Fact[]; life: SwitchLife }, name: string): Promise<Fact> {
  const { pairReceipt } = await import('./stub-submission-audit.ts')
  const x = item(s, name)
  need(fresh.row.instance_id === s.row.instance_id && fresh.row.session_id === s.row.session_id &&
    fresh.row.jsonl_path === s.row.jsonl_path && fresh.row.busy_send === s.row.busy_send && sameLife(s.life, fresh.life), 'fresh control binding')
  // receipt-only already wrote its transcript. Normalize only for the shared
  // pairing selector; the original observations remain unchanged.
  const selected = pairReceipt(s.queue as any, fresh.hooks.map(h => h.command === 'receipt-only' ? { ...h, command: 'receipt' } : h) as any,
    { channel: x.expected.channel, ts: x.expected.ts }, s.row as any)
  need(typeof x.text === 'string' && selected?.text_hash === hash(x.text) && selected.session_id === s.row.session_id &&
    selected.instance_id === s.row.instance_id && (selected as Fact).pid === fresh.life.pid, 'release binding')
  return selected
}

/** Diagnostic vocabularies: each printed string field passes only through its
 * own finite list; anything else prints as "other". */
export const DIAGNOSE_VOCABULARY = {
  item: ['baseline', 'openbusy', 'pretyped', 'posttyped', 'opentyped', 'prebusy', 'postbusy'],
  route: ['covered', 'typed'],
  rowState: ['pending', 'working', 'waiting', 'idle', 'paused', 'ended', 'missing', 'failed'],
  busySend: ['covered', 'not_covered'],
  relayMode: ['on', 'off', 'fallen_back'],
  recordKind: ['accepted', 'fixed', 'sent', 'submitted', 'submission-blocked', 'delivered', 'refused', 'noticed',
    'reply-reminder', 'withdrawn', 'abandoned', 'released', 'hold-withdrawn', 'parked'],
  key: ['Enter', 'Escape', 'Tab', 'BSpace', 'C-c', 'C-u'],
  sendMode: ['steer_turn', 'immediate'],
  outcome: ['ok', 'ErrSubmissionUnconfirmed', 'ErrSpawnNotInteractive', 'ErrSpawnNotFound', 'ErrSendKeysWhileRelayed',
    'ErrRelayFallenBack', 'ErrDialogMaybeOpen', 'ErrPaneChanged', 'ErrCantSend', 'ErrTmuxSendKeys', 'ErrTmuxCaptureFailed',
    'ErrTmuxUnresponsive', 'ErrCallTimeout', 'ErrInvalidFlags', 'ErrInternal', 'ErrUnknownErrorName'],
  hookCommand: ['submitted', 'receipt', 'receipt-only', 'receipt-mismatch', 'stop', 'working', 'covered-take-in',
    'covered-end-take-in', 'ordinary-receipt', 'ordinary-stop', 'subagent', 'main-agent', 'term-resistant', 'term-normal',
    'permission-1', 'permission-2', 'complete-1', 'complete-2', 'fallback-1', 'fallback-2'],
  hookEvent: ['none', 'UserPromptSubmit', 'Stop', 'PermissionRequest', 'FileChanged', 'hook-exited'],
  verb: ['spawn', 'resume', 'get', 'send-keys', 'kill', 'list', 'status', 'pause', 'help', 'version'],
  source: ['slack', 'interject', 'cron', 'reaction'],
} as const satisfies Record<string, readonly string[]>
/** A timed-out wait's bounded metadata summary. It distinguishes "CSCB never
 * sent", "AD returned an uncertain/refused outcome" and "the worker never took
 * it in" without any message text, hash, identifier, path, reason or argument value. */
export function diagnoseSwitch(s: SwitchSnapshot, name?: string): Fact {
  const pick = (list: keyof typeof DIAGNOSE_VOCABULARY) => (v: unknown): string | undefined =>
    v === undefined ? undefined : (DIAGNOSE_VOCABULARY[list] as readonly string[]).includes(v as string) ? v as string : 'other'
  const count = (v: unknown) => Number.isSafeInteger(v) ? v as number : undefined
  const flags = (c: SwitchCall) => ({
    text: optionCount(c.args, '--text') > 0, no_enter: optionCount(c.args, '--no-enter') > 0,
    key: pick('key')(arg(c.args, '--key')), send_mode: pick('sendMode')(arg(c.args, '--send-mode')),
    confirmed_delivery: optionCount(c.args, '--confirmed-delivery') > 0, allow_pending: optionCount(c.args, '--allow-pending') > 0,
  })
  const outcome = (c: SwitchCall) => {
    try { const r = sendOutcome(s, c); return { outcome: pick('outcome')(r.outcome), row_state: pick('rowState')(r.row_state) } }
    catch { return { outcome: 'unpaired' } }
  }
  const hook = (h: Fact) => ({ command: pick('hookCommand')(h.command), event: pick('hookEvent')(h.event) })
  const sends = s.calls.filter(c => c.verb === 'send-keys').slice(-6)
  let target: Fact | undefined
  if (name !== undefined) {
    try {
      const x = item(s, name)
      target = { name: pick('item')(name), route: pick('route')(x.expected.route), fixed: typeof x.text === 'string',
        records: x.facts.map(f => ({ kind: pick('recordKind')(f.kind), attempt: count(f.attempt), has_reason: typeof f.reason === 'string' })),
        worker: x.hooks.map(hook),
        sends: x.sends.map(c => ({ ...flags(c), ...outcome(c) })) }
    } catch (error) { target = { name: pick('item')(name), unavailable: error instanceof SwitchEvidenceError ? 'evidence' : 'error' } }
  }
  const r = s.row
  return {
    snapshot_age_ms: Date.now() - s.at,
    row: { state: pick('rowState')(r.state), busy_send: pick('busySend')(r.busy_send), relay_mode: pick('relayMode')(r.relay_mode),
      turn_starts: count(r.turn_starts), launch_token: typeof r.launch_token === 'string' && r.launch_token.length > 0 },
    worker_alive: s.life !== null,
    item: target,
    // Acceptances also name their source and whether CSCB injected them as a reply reminder.
    queue_tail: s.queue.slice(-12).map(f => f.kind === 'accepted'
      ? { kind: 'accepted', source: pick('source')(f.source), reminder: f.reminder_for !== undefined }
      : { kind: pick('recordKind')(f.kind) }),
    last_sends: sends.map(c => ({ ...flags(c), ...outcome(c) })),
    worker_tail: s.hooks.slice(-8).map(hook),
    call_verbs_after_last_send: s.calls.filter(c => !sends.length || c.pos > sends[sends.length - 1]!.pos).map(c => pick('verb')(c.verb)),
  }
}

/** Descriptor-safe scratch readers; outputs may only replace regular files in that tree. */
function fenced(root: string, path: string): string {
  need(resolve(path).startsWith(root + sep) && realpathSync(join(path, '..')).startsWith(root + sep), 'scratch path')
  try {
    const st = lstatSync(path) // lstat sees dangling symlinks too.
    need(st.isFile() && !st.isSymbolicLink() && st.nlink === 1, 'scratch file')
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  return path
}
function read(root: string, path: string): string {
  const fd = openSync(fenced(root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try { const st = fstatSync(fd); need(st.isFile() && st.size <= 16 * 1024 * 1024, 'bounded evidence'); return readFileSync(fd, 'utf8') }
  finally { closeSync(fd) }
}
/** Do not truncate until the opened descriptor itself has passed validation. */
export function writeEvidence(root: string, path: string, text: string, append = false): void {
  const fd = openSync(fenced(root, path), constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW |
    constants.O_NONBLOCK | (append ? constants.O_APPEND : 0), 0o600)
  try {
    const st = fstatSync(fd)
    need(st.isFile() && st.nlink === 1, 'scratch output descriptor')
    if (!append) ftruncateSync(fd, 0)
    writeFileSync(fd, text)
  } finally { closeSync(fd) }
}
export function publishControl(root: string, path: string, text: string): void {
  // The same validated descriptor supplies both duplicate check and append.
  const fd = openSync(fenced(root, path), constants.O_RDWR | constants.O_CREAT | constants.O_APPEND |
    constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
  try {
    const st = fstatSync(fd)
    need(st.isFile() && st.nlink === 1 && st.size <= 16 * 1024 * 1024, 'scratch control descriptor')
    const old = readFileSync(fd, 'utf8')
    if (text.startsWith('receipt:')) need(!old.split('\n').includes(text), 'duplicate release')
    writeFileSync(fd, text + '\n')
  } finally { closeSync(fd) }
}
const lines = (text: string): Fact[] => text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(l => JSON.parse(l))

async function observeLife(row: Fact): Promise<SwitchLife> {
  const { captureLiveLife } = await import('./ended-life.ts')
  const life = captureLiveLife(row as any)
  // Process metadata only; never environment or terminal contents.
  const stat = readFileSync(`/proc/${life.pid}/stat`, 'utf8')
  const startTicks = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19]!
  need(/^[0-9]+$/.test(startTicks), 'process start identity')
  return { ...life, startTicks }
}

async function run(): Promise<void> {
  // This is the executable boundary. No package/client import precedes it.
  if (!existsSync('/etc/cscb-ci-image')) { console.error('FAIL: agent-delivery-switch: requires CI image'); process.exit(2) }
  const [command, key, dir, ...args] = process.argv.slice(2)
  need(key && /^[a-z0-9_]+$/.test(key) && dir, 'arguments')
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  need(realpathSync(process.env.HOME!).startsWith(root + sep) && realpathSync(dir).startsWith(root + sep) &&
    realpathSync(process.env.SLACK_STATE_DIR!).startsWith(root + sep), 'scenario containment')
  const path = (name: string) => { need(/^[a-z0-9.-]+$/.test(name), 'evidence name'); return fenced(root, join(dir, name)) }
  const load = (name: string): SwitchSnapshot => JSON.parse(read(root, path(name + '.json')))
  if (command === 'capture') {
    const { readWorkerEvidence, observeHeldResults } = await import('./stub-submission-audit.ts')
    const { shimWords } = await import('./transcript-receipts.ts')
    const queue = lines(read(root, path('history.jsonl')))
    const worker = await readWorkerEvidence(key)
    const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
    const { Client } = await import(import.meta.resolve('agent-director', join(pkg, 'src/agent-director-client.ts')))
    const client = await Client.create({ createIfMissing: false, callTimeoutMs: 5000, logger: { debug() {}, info() {}, warn() {}, error() {} } })
    let results
    try { results = await observeHeldResults(client, queue) } finally { client.close() }
    const calls = read(root, path('calls.tsv')).trim().split('\n').filter(Boolean).map(line => {
      const [pos, at, parent, verb, instance, argv, pid] = line.split('\t')
      need(argv !== undefined && pid !== undefined, 'call projection')
      return { pos: Number(pos), at: Number(at) * 1000, parent: Number(parent), pid: Number(pid), verb: verb!, instance: instance!, args: shimWords(argv) }
    })
    const row = worker.row as Fact
    const life = ['ended', 'missing'].includes(row.state) ? null : await observeLife(row)
    const s: SwitchSnapshot = { at: Date.now(), row, queue, hooks: worker.hooks, results, life,
      transcript: lines(read(root, row.jsonl_path)), calls,
      trail: lines(read(root, args[3]!)), // scenario.sh's AD root is shell-local.
      launchOutcomes: readLaunchOutcomes(read(root, join(process.env.SLACK_STATE_DIR!, 'server.log')), args[2]!, row.instance_id, Number(args[1])),
      launches: lines(read(root, join(root, 'bin/stub-claude-launches.jsonl'))).filter(l => l.instance_id === row.instance_id),
      items: lines(read(root, path('items.jsonl'))) as SwitchItem[] }
    assertIdentity(s)
    writeEvidence(root, path(args[0]! + '.json'), JSON.stringify(s) + '\n')
  } else if (command === 'check') {
    const [name, mode, ...rest] = args, s = load(name!)
    if (mode === 'state') need(s.row.state === rest[0] && s.row.busy_send === rest[1], 'state and coverage')
    else if (mode === 'accepted') item(s, rest[0]!)
    else if (mode === 'taken') need(item(s, rest[0]!).hooks.filter(h => h.command === 'submitted').length === 1, 'taken')
    else if (mode === 'held-many') assertHeldItems(s, rest)
    else if (mode === 'held' || mode === 'queued') assertWaitingItem(s, rest[0]!, mode === 'held')
    else if (mode === 'received') await assertReceived(s, rest[0]!, rest[1] !== 'open')
    else if (mode === 'unchanged') assertUnlaunched(load(rest[0]!), s, rest.slice(2), rest[1] === 'held')
    else if (mode === 'switched') { need(rest[1] === 'typed' || rest[1] === 'busy_send', 'delivery'); assertSwitched(load(rest[0]!), s, rest[1]) }
    else if (mode === 'fallback') assertSafeFallback(load(rest[0]!), s, rest[1]!)
    else if (mode === 'history') await assertHistory(s)
    else throw new Error('unknown check')
  } else if (command === 'release') {
    const { readWorkerEvidence } = await import('./stub-submission-audit.ts')
    const s = load(args[0]!), kind = args[2]
    need(kind === 'receipt' || kind === 'receipt-only', 'release kind')
    const life = await observeLife(s.row), fresh = await readWorkerEvidence(key)
    const latest = await observeLife(fresh.row)
    need(sameLife(life, latest), 'worker changed during release observation')
    const selected = await selectRelease(s, { ...fresh, life: latest }, args[1]!)
    const control = fenced(root, join(root, 'bin', `stub-claude-hooks.${s.row.session_id}`))
    const commandText = kind === 'receipt' ? `receipt:${selected.text_hash}` : kind
    // Never repeat an uncertain control publication.
    publishControl(root, control, commandText)
  } else if (command === 'diagnose') {
    // Failure-only (t74_wait timeout) and metadata-only: kinds, flags, names
    // and outcomes. Never message text, hashes, ids, paths or argument values.
    process.stdout.write(JSON.stringify(diagnoseSwitch(load(args[0]!), args[1] || undefined)) + '\n')
  } else throw new Error('unknown command')
}
if (import.meta.main) {
  try { await run() }
  catch (error) {
    // Only our fixed assertion labels may cross the output boundary; never
    // release raw package, client, filesystem or parse errors.
    console.error('FAIL: agent-delivery-switch: ' + (error instanceof SwitchEvidenceError ? error.message : 'evidence unreadable'))
    process.exitCode = 1
  }
}
