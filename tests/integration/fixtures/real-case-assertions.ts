/** Lane-1 scenario assertions, not transport or production matching (b.omv SR-14). */
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { GetResult } from 'agent-director'
import type { TranscriptEntry } from './transcript-receipts.ts'
import { auditReceipts, receiptAuditMode, captureReceiptJournal, durableCoveredReceipt, jsonLines, packedReceiptAdapters, personaTranscripts, readTranscripts, readShimLog, receiptJournal, receiptTakes, receiptsRecord, shimSends, shimWords, shimCommand, transcriptFiles, workloadItem, workloadItems } from './transcript-receipts.ts'
import { assertBusyProof, emitBusyProofFailure, pollBusyProof, type BusyProofSnapshot } from './busy-proof.ts'
import { coveredCallResults, coveredBatchSlotCount, type CoveredCallResult } from './transcript-receipts.ts'
function check(value: unknown, reason: string): asserts value { if (!value) throw new Error(reason) }
/** Exit status for a case whose complete receipt audit does not pass yet; its
 * own proof has not run. real_wait_delivery (receipts_pending) polls it like a
 * failed `ready` audit, under the same watchdogs; any other failure is the
 * case's verdict. */
const RECEIPTS_PENDING_EXIT = 75
class ReceiptsPending extends Error {}
const BACKGROUND_SLEEP_EXIT = 2
class BackgroundSleep extends Error {}
type KeyCall = { at: number; words: string[]; pid?: string; ppid?: string; offset?: number }
export function callArgument(call: KeyCall, flag: string): string | undefined {
  const { args } = shimCommand(call.words), at = args.indexOf(flag)
  return at >= 0 ? args[at + 1] : args.find(word => word.startsWith(flag + '='))?.slice(flag.length + 1)
}
/** Native busy-send booleans use =true; conditional pause/reuse use a bare
 * flag. Ambiguous, false or unknown values cannot prove either operation. */
export function trueCallFlag(call: KeyCall, flag: string): boolean {
  const { args } = shimCommand(call.words)
  const entries = args.flatMap((word, at) => word === flag || word.startsWith(flag + '=') ? [{ word, at }] : [])
  if (entries.length !== 1) return false
  const { word, at } = entries[0]!
  return word === flag + '=true' || (word === flag && (args[at + 1] === undefined || args[at + 1]!.startsWith('--')))
}

/** An actual Launch and authoritative row, never coverage alone. */
function assertNativeDeliveryArgs(call: KeyCall, delivery: string, timing?: string) {
  check(timing === 'next_step' || timing === 'after_turn' || (delivery === 'typed' && timing === undefined),
    'expected Busy Send timing must be next_step or after_turn')
  const { args } = shimCommand(call.words)
  const values = (flag: string) => args.flatMap((word, i) => word === flag ? [args[i + 1]]
    : word.startsWith(flag + '=') ? [word.slice(flag.length + 1)] : [])
  check(JSON.stringify(values('--delivery')) === JSON.stringify([delivery]), 'Launch delivery is absent, duplicated or wrong')
  check(!args.some(w => ['--confirmed-delivery', '--confirm-from-transcripts', '--busy-send-timing', '--allow-pending', '--confirmation-timeout', '--wait-for-delivery']
    .some(flag => w === flag || w.startsWith(flag + '='))), 'Launch carries a forbidden default or input override')
  const mode = delivery === 'busy_send' ? [timing === 'after_turn' ? 'wait_turn' : 'steer_turn'] : []
  check(JSON.stringify(values('--send-mode')) === JSON.stringify(mode), 'Launch timing is absent, stale or wrong for its delivery')
}
export function assertDeliveryLaunch(row: any, calls: KeyCall[], instance: string, delivery: string, templates: Record<string, string>, timing?: string) {
  check(delivery === 'typed' || delivery === 'busy_send', 'invalid expected delivery')
  check(row?.instance_id === instance && row.agent === 'claude' && typeof row.session_id === 'string' && row.session_id.length > 0,
    'delivery row has no own native session')
  check(['waiting', 'working'].includes(row.state) && row.busy_send === (delivery === 'typed' ? 'not_covered' : 'covered'),
    'delivery row has wrong coverage/state')
  const launch = calls.filter(c => ['spawn', 'resume'].includes(shimCommand(c.words).verb!) && callArgument(c, '--instance-id') === instance).at(-1)
  check(launch && callArgument(launch, '--delivery') === delivery, 'actual Launch omitted its own explicit delivery')
  assertNativeDeliveryArgs(launch, delivery, timing)
  if (shimCommand(launch.words).verb === 'spawn') check(callArgument(launch, '--template') === templates[delivery], 'actual spawn selected wrong Template')
  return launch
}

export function assertDeliveryResume(before: any, after: any, calls: KeyCall[], instance: string, delivery: string, templates: Record<string, string>, serverLog = '', route = 'server-start', timing?: string) {
  check(before?.instance_id === instance && typeof before.session_id === 'string' && before.session_id.length > 0
    && typeof before.jsonl_path === 'string' && before.jsonl_path.length > 0
    && after?.session_id === before.session_id && after.jsonl_path === before.jsonl_path, 'resume changed native conversation')
  check(Number.isFinite(before.fixture_observed_at_ms), 'resume is missing its observation boundary')
  const newer = calls.filter(c => c.at >= before.fixture_observed_at_ms)
  check(route === 'server-start' || route === 'forced-before-start', 'unknown resume proof route')
  const own = newer.filter(c => callArgument(c, '--instance-id') === instance && ['spawn', 'resume'].includes(shimCommand(c.words).verb!))
  const resumes = own.filter(c => shimCommand(c.words).verb === 'resume'), probes = own.filter(c => shimCommand(c.words).verb === 'spawn')
  check(resumes.length > 0, 'fresh fallback cannot prove a resume')
  check(resumes.length === 1 && probes.length <= 1, 'resume proof has extra Launches')
  const launch = assertDeliveryLaunch(after, resumes, instance, delivery, templates, timing)
  check(shimCommand(launch.words).verb === 'resume', 'fresh fallback cannot prove a resume')
  if (route === 'forced-before-start') check(Number.isFinite(after.fixture_observed_at_ms) && after.fixture_observed_at_ms > launch.at,
    'forced resume lacks its final observation boundary')
  if (probes.length) {
    const probe = probes[0]!, args = shimCommand(probe.words).args
    assertNativeDeliveryArgs(probe, delivery, timing)
    check(Number.isFinite(probe.at) && Number.isFinite(launch.at), 'resume probe has no finite call times')
    if (route === 'server-start') check(newer.indexOf(probe) < newer.indexOf(launch) && probe.at < launch.at,
      'spawn probe did not precede resume')
    else check(newer.indexOf(launch) < newer.indexOf(probe) && launch.at < probe.at && own.at(-1) === probe
      && probe.at < after.fixture_observed_at_ms, 'forced startup probe did not follow its resume before observation')
    check(!args.some(w => w === '--reuse-finished' || w.startsWith('--reuse-finished='))
      && callArgument(probe, '--template') === templates[delivery] && callArgument(probe, '--delivery') === delivery,
      'resume probe is not the expected plain spawn')
    const key = instance.startsWith('cscb_') ? instance.slice(5) : undefined
    const startUs = Math.round(probe.at * 1000), endUs = Math.round((route === 'server-start' ? launch.at : after.fixture_observed_at_ms) * 1000)
    // Server stamps denote whole milliseconds; shim calls have microseconds.
    // Preserve the server-start interval. Forced startup needs the entire
    // stamp strictly between its trailing probe and final row observation.
    check(key && serverLog.split('\n').some(line => {
      const match = line.match(/^\[(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\] \[slack\] spawnForPersona: ErrInstanceIdCollision for "(?:[^"\\]|\\.)*" \(key=([^\s)]+)\) — fetching current state$/)
      if (!match || match[2] !== key) return false
      const at = Date.parse(match[1]!)
      return Number.isFinite(at) && new Date(at).toISOString() === match[1] && (route === 'server-start'
        ? at * 1000 >= startUs && (at + 1) * 1000 <= endUs
        : at * 1000 > startUs && (at + 1) * 1000 < endUs)
    }), 'spawn probe lacks bound collision evidence')
  }
  return launch
}

/** A fresh Launch may have no transcript. Only a refreshed, same-session row
 * and the completed native setup turn can become the pre-resume snapshot. */
export function assertCompletedResumeSeed(initial: any, row: any, all: TranscriptEntry[], instance: string, seed: string) {
  check(initial?.instance_id === instance && initial.agent === 'claude' && typeof initial.session_id === 'string' && initial.session_id.length > 0
    && row?.instance_id === instance && row.agent === 'claude' && row.session_id === initial.session_id
    && ['waiting', 'working'].includes(row.state) && ['covered', 'not_covered'].includes(initial.busy_send)
    && row.busy_send === initial.busy_send && typeof row.jsonl_path === 'string' && row.jsonl_path.length > 0,
    'seed has no own same-session transcript/coverage')
  const native = all.filter(e => e.path === row.jsonl_path && e.value?.sessionId === row.session_id && e.value.isSidechain !== true)
  const covered = initial.busy_send === 'covered'
  const seeds = covered ? receiptTakes(native).filter(e => e.kind === 'covered-take-in')
    : native.filter(e => e.value.type === 'user' && e.value.message?.content === seed)
  check(seeds.length === 1 && (!covered || seeds[0]!.text === seed), 'native setup input missing or duplicated')
  check(native.some(e => e.offset > seeds[0]!.offset && e.value.type === 'assistant' && !e.value.isApiErrorMessage
    && ['end_turn', 'stop_sequence'].includes(e.value.message?.stop_reason)
    && Array.isArray(e.value.message?.content)
    && e.value.message.content.some((b: any) => b.type === 'text' && typeof b.text === 'string' && b.text.trim().length > 0)), 'native setup turn incomplete')
}

/** Stub-worker integration proof of the covered reconnect route. Refused
 * attempts in a wedge are not worker Launches; actual argv/count remains exact. */
export function assertCoveredLifecycle(before: any, after: any, allCalls: KeyCall[], workers: any[], instance: string, templates: Record<string, string>) {
  for (const row of [before, after]) check(row?.instance_id === instance && row.agent === 'claude' && row.state === 'waiting'
    && row.busy_send === 'covered' && typeof row.session_id === 'string' && row.session_id.length > 0
    && typeof row.jsonl_path === 'string' && row.jsonl_path.length > 0, 'covered lifecycle lacks its own waiting covered row')
  check(after.session_id === before.session_id && after.jsonl_path === before.jsonl_path, 'covered reconnect changed native conversation')
  for (const row of [before, after]) {
    const process = row.fixture_process_identity
    check(process?.instance_id === row.instance_id && process.session_id === row.session_id && process.tmux_session_name === row.tmux_session_name
      && row.process_liveness === 'alive' && Number.isSafeInteger(process.pid)
      && process.pid > 0 && process.pid === process.pane_pid && /^[0-9]+$/.test(String(process.proc_starttime))
      && String(process.proc_starttime) === String(process.pane_starttime) && /^%[0-9]+$/.test(process.pane_id)
      && /^[a-f0-9]{16}$/.test(process.launch_token), 'covered lifecycle lacks verified fixture process identity')
  }
  check(before.fixture_process_identity.pid !== after.fixture_process_identity.pid
    && before.fixture_process_identity.launch_token !== after.fixture_process_identity.launch_token, 'covered reconnect did not replace its worker')
  check(Number.isFinite(before.fixture_observed_at_ms) && /^[1-9][0-9]*$/.test(after.fixture_server_pid), 'covered reconnect lacks observation/caller boundary')
  const calls = allCalls.filter(c => c.at >= before.fixture_observed_at_ms && c.ppid === after.fixture_server_pid
    && callArgument(c, '--instance-id') === instance)
  const allowed = new Set(['get', 'get-many', 'status', 'list', 'sweep', 'spawn', 'pause', 'resume'])
  check(calls.every(c => allowed.has(shimCommand(c.words).verb!) || (before.fixture_fifo_drain === true
    && shimCommand(c.words).verb === 'send-keys' && ['steer_turn', 'wait_turn'].includes(callArgument(c, '--send-mode') ?? '')
    && trueCallFlag(c, '--confirmed-delivery') && !!callArgument(c, '--caller-uuid') && !!callArgument(c, '--delivery-request-id')
    && !c.words.some(w => /^--(?:key|no-enter|allow-pending|expect-pane-sha256)(?:=|$)/.test(w)))), 'covered reconnect used keys or destructive recovery')
  const pauses = calls.filter(c => shimCommand(c.words).verb === 'pause')
  const resumes = calls.filter(c => shimCommand(c.words).verb === 'resume')
  const probes = calls.filter(c => shimCommand(c.words).verb === 'spawn')
  const retry = before.fixture_wedged === true
  check(pauses.length >= 1 && resumes.length >= 1 && (retry || (pauses.length === 1 && resumes.length === 1)), 'covered reconnect lacks its exact pause/resume route')
  check(pauses.every(c => trueCallFlag(c, '--only-if-waiting')), 'covered reconnect pause was not conditional')
  check(pauses[0]!.at <= resumes[0]!.at && (!retry || Number.isFinite(before.fixture_unwedged_at_ms)
    && resumes.some(c => c.at >= before.fixture_unwedged_at_ms)), 'covered reconnect order/recovery boundary is missing')
  if (!retry) {
    check(probes.length <= 1 && probes.every(c => c.at <= pauses[0]!.at && !c.words.some(w => w.startsWith('--reuse-finished'))), 'covered reconnect has extra/fresh fallback probes')
  } else {
    const routes = calls.filter(c => ['spawn', 'pause', 'resume'].includes(shimCommand(c.words).verb!))
    check(JSON.stringify(routes.map(c => shimCommand(c.words).verb)) === JSON.stringify(['spawn', 'pause', 'resume', 'spawn', 'resume']),
      'covered wedge must have exactly initial collision/pause/resume then recovery collision/resume')
    check(routes.every((c, i) => i === 0 || c.at >= routes[i - 1]!.at)
      && routes[2]!.at < before.fixture_unwedged_at_ms && routes[3]!.at >= before.fixture_unwedged_at_ms,
      'covered wedge probes/routes cross the wrong attempt boundary')
    check(probes.every(c => !c.words.some(w => /^--reuse-finished(?:=|$)/.test(w))), 'covered wedge probe used reuse')
    const evidence = before.fixture_wedge_evidence
    check(evidence?.instance_id === instance && evidence.failed_resume_at >= routes[2]!.at
      && evidence.failed_resume_at <= before.fixture_unwedged_at_ms
      && evidence.recovery_at >= before.fixture_unwedged_at_ms && evidence.recovery_at <= routes[3]!.at
      && JSON.stringify(evidence.collision_times?.length) === '2'
      && evidence.collision_times[0] >= routes[0]!.at && evidence.collision_times[0] <= routes[1]!.at
      && evidence.collision_times[1] >= routes[3]!.at && evidence.collision_times[1] <= routes[4]!.at,
      'covered wedge lacks exact failed-resume/recovery/collision observations')
  }
  for (const call of [...probes, ...resumes]) {
    check(callArgument(call, '--delivery') === 'busy_send', 'covered reconnect Launch lost its explicit delivery')
    if (shimCommand(call.words).verb === 'spawn') check(callArgument(call, '--template') === templates.busy_send, 'covered reconnect probe selected wrong Template')
  }
  const own = workers.filter(w => w.instance_id === instance)
  check(Number.isSafeInteger(before.fixture_worker_launch_count) && own.length === before.fixture_worker_launch_count + 1,
    'covered reconnect did not make exactly one actual worker Launch')
  const argv: string[] = own.at(-1)?.argv ?? []
  const ids = argv.flatMap((word, i) => word === '--resume' ? [argv[i + 1]] : word.startsWith('--resume=') ? [word.slice(9)] : [])
  check(ids.length === 1 && ids[0] === before.session_id, 'covered reconnect worker did not natively resume the original session')
  return { pauses: pauses.length, resumes: resumes.length, workers: 1, instance_id: instance, session_id: after.session_id, busy_send: after.busy_send }
}

/** Production diagnostics only; no pane parsing or inferred process state. */
export function coveredWedgeEvidence(log: string, key: string, since: number) {
  const events = log.split('\n').flatMap(line => {
    const match = /^\[([^\]]+)\] (.*)$/.exec(line)
    const at = match ? Date.parse(match[1]!) : NaN
    return Number.isFinite(at) && at >= since ? [{ at, text: match![2]! }] : []
  })
  const failed = events.filter(e => e.text.startsWith(`[slack] persona-episodes: persona=${key} tmux-unresponsive started — resume failed: ErrTmuxUnresponsive `))
  const recovery = events.filter(e => e.text.startsWith(`[slack] unavailable-retry: persona=${key} retry 1 — rerunning its recovery`))
  const collisions = events.filter(e => e.text.startsWith('[slack] spawnForPersona: ErrInstanceIdCollision ')
    && e.text.includes(`(key=${key}) — fetching current state`))
  check(failed.length === 1 && recovery.length === 1 && collisions.length === 2, 'covered wedge production attempt diagnostics are missing/ambiguous')
  return { instance_id: 'cscb_' + key, failed_resume_at: failed[0]!.at, recovery_at: recovery[0]!.at, collision_times: collisions.map(e => e.at) }
}
/** Bind a consumed fault to the actual covered send and its
 * pre-existing durable intent. No native screen or inferred state. */
export function assertCoveredSendFault(journal: any[], calls: KeyCall[], faults: KeyCall[], instance: string, action = 'unknown-typed') {
  const fault = faults.find(f => shimCommand(f.words).verb === 'send-keys' && f.words[1] === 'send_mode=steer_turn'
    && f.words[2] === action && Number(f.words[3]) > 0 && f.pid)
  check(fault, 'covered send reply fault not consumed')
  const send = calls.find(c => c.pid === fault.pid && c.at <= fault.at && shimCommand(c.words).verb === 'send-keys'
    && callArgument(c, '--instance-id') === instance && callArgument(c, '--send-mode') === 'steer_turn')
  check(send, 'covered reply fault has no matching send call')
  const intent = journal.find(r => r.kind === 'submitted' && r.instance_id === instance
    && r.caller_uuid === callArgument(send, '--caller-uuid') && r.delivery_request_id === callArgument(send, '--delivery-request-id')
    && r.at <= send.at)
  check(intent, 'covered reply fault has no durable intent')
  const text = journal.find(r => r.kind === 'fixed' && r.seq === intent.seq)?.parts?.[intent.part - 1]
  check(typeof text === 'string' && callArgument(send, '--text') === text, 'covered reply fault sent different fixed text')
  return { fault, send, intent, text }
}

/** One pre-kill barrier on the faulted part. A consumed fault, Final Result,
 * queue activity or completed CSCB journal cannot substitute for exact intake.
 * Keep this source in one helper until AD offers a per-message intake fact. */
export function assertCoveredFaultBoundary(journal: any[], calls: KeyCall[], faults: KeyCall[], instance: string,
  results: CoveredCallResult[], entries?: TranscriptEntry[]) {
  const binding = assertCoveredSendFault(journal, calls, faults, instance)
  const { send, intent, text, fault } = binding
  const finished = results.filter(r => r.pid === send.pid && r.ppid === send.ppid && r.started_ms === send.at
    && r.call_offset === send.offset && r.at >= fault.at)
  check(finished.length === 1, 'faulted covered real call finish missing or ambiguous')
  const result = finished[0]!
  const pair = { caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }
  if (entries === undefined) return { result, seq: intent.seq, part: intent.part, ...pair }
  check(typeof intent.session_id === 'string' && intent.session_id.length > 0, 'faulted part has no original native session')
  const matches = receiptTakes(entries).filter(e => e.kind === 'covered-take-in' && e.text === text
    && e.value?.sessionId === intent.session_id && basename(e.path, '.jsonl') === intent.session_id
    && !e.path.includes('/subagents/') && Number.isFinite(e.at) && e.at >= intent.at)
  check(matches.length === 1, 'faulted part exact native intake missing or duplicated in original session')
  const take = matches[0]!
  return { result, seq: intent.seq, part: intent.part, ...pair, session_id: intent.session_id,
    offset: take.offset, uuid: take.value?.uuid, batch_slots: coveredBatchSlotCount(take) }
}

export interface CoveredProofContracts {
  refusalRetryMs: readonly number[]
  postedBlockedNotice(persona: {key: string; name: string}): string
}
/** Read policy from the package under test, not the checkout beside /tests. */
async function packedCoveredProofContracts(): Promise<CoveredProofContracts> {
  const pkg=resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots')
  const [{NOT_NOW_RETRY_MS},{buildCoveredDeliveryBlockedNotice},{formatPersonaNotice}]=await Promise.all([
    import(join(pkg,'src/delivery-constants.ts')), import(join(pkg,'src/covered-delivery.ts')),
    import(join(pkg,'src/persona-notifier.ts')),
  ])
  return {refusalRetryMs:NOT_NOW_RETRY_MS,
    postedBlockedNotice:persona=>formatPersonaNotice(persona,buildCoveredDeliveryBlockedNotice(persona))}
}

function pairMatches(call: KeyCall, intent: any) {
  return callArgument(call, '--caller-uuid') === intent.caller_uuid
    && callArgument(call, '--delivery-request-id') === intent.delivery_request_id
}
function expectedHeldSendMode(value: string): 'steer_turn' | 'wait_turn' {
  check(value === 'steer_turn' || value === 'wait_turn', 'covered hold lacks its expected launched send mode')
  return value
}
/** Hold assertions share one timeline/pair policy. Closeout reconstructs
 * custody as of decide, excluding later completion from the live-pair query. */
function assertHeldCoveredSends(journal: any[], calls: KeyCall[], instance: string, item: any, parts: string[], mark: number,
  through: number, repeatLimit: number, expectedMode: 'steer_turn' | 'wait_turn', reason: string): number {
  check(Number.isFinite(mark) && through >= mark, reason)
  const bindings: {intent: any; refusal?: any}[] = [], pairs = new Set<string>()
  for (let part = 1; part <= parts.length; part++) {
    check(!journal.some(r => r.kind === 'delivered' && r.seq === item.seq && r.part === part
      && (!Number.isFinite(r.at) || r.at <= through)), reason)
    const intents = journal.filter(r => r.kind === 'submitted' && r.seq === item.seq && r.part === part
      && (!Number.isFinite(r.at) || r.at <= through)).sort((a,b) => a.at-b.at)
    const partBindings = intents.map(intent => {
      check(intent.instance_id === instance && Number.isFinite(intent.at) && intent.at >= item.received_at
        && typeof intent.caller_uuid === 'string' && intent.caller_uuid.length > 0
        && typeof intent.delivery_request_id === 'string' && intent.delivery_request_id.length > 0, reason)
      const pair = JSON.stringify([intent.caller_uuid,intent.delivery_request_id])
      check(!pairs.has(pair), reason); pairs.add(pair)
      const refused = journal.filter(r => r.kind === 'refused' && r.seq === item.seq && r.attempt === intent.attempt)
      check(refused.length <= 1 && refused.every(r => Number.isFinite(r.at) && r.at >= intent.at), reason)
      return {intent,refusal:refused.find(r => r.at <= through)}
    })
    // Resolve the sole live intent independently of any matching call. Every
    // transition to another pair requires a prior, strictly earlier refusal.
    check(partBindings.filter(b => !b.refusal).length <= 1, reason)
    for (let i = 1; i < partBindings.length; i++) check(partBindings[i-1]!.refusal
      && partBindings[i-1]!.refusal.at < partBindings[i]!.intent.at, reason)
    bindings.push(...partBindings)
  }
  const sends = calls.filter(c => c.words.includes('send-keys')
    && (!Number.isFinite(c.at) || (c.at >= mark && c.at <= through))), counts = new Map<string,number>()
  for (const send of sends) {
    const args = shimCommand(send.words).args
    check(Number.isFinite(send.at) && shimCommand(send.words).verb === 'send-keys' && callArgument(send,'--instance-id') === instance
      && callArgument(send, '--send-mode') === expectedMode && trueCallFlag(send,'--confirmed-delivery')
      && !args.some(w => ['--no-enter','--key'].some(flag => w === flag || w.startsWith(flag+'='))), reason)
    const selected = bindings.filter(b => pairMatches(send,b.intent))
    check(selected.length === 1, reason)
    const {intent,refusal} = selected[0]!
    check(send.at >= intent.at && callArgument(send,'--text') === parts[intent.part-1]
      && (!refusal || send.at < refusal.at), reason)
    const pair = JSON.stringify([intent.caller_uuid,intent.delivery_request_id]), count = (counts.get(pair)??0)+1
    counts.set(pair,count)
    check(count <= 1+repeatLimit, reason)
  }
  return sends.length
}
async function packedCoveredRepeatLimit(): Promise<number> {
  const {COVERED_UNKNOWN_REPEAT_LIMIT} = await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'),'src/covered-delivery.ts'))
  return COVERED_UNKNOWN_REPEAT_LIMIT
}

function assertCoveredPairSends(calls: KeyCall[], instance: string, intent: any, text: string) {
  // Count by pair OR exact bytes across all instances: changing either owner
  // cannot hide an extra delivery attempt.
  const sends = calls.filter(c => shimCommand(c.words).verb === 'send-keys')
  const owned = sends.filter(c => callArgument(c, '--text') === text || pairMatches(c, intent))
  check(owned.length > 0 && owned.every(c => pairMatches(c, intent)
    && callArgument(c, '--instance-id') === instance && callArgument(c, '--text') === text
    && callArgument(c, '--send-mode') === 'steer_turn'), 'covered repeat changed pair, target or fixed text')
  check(!sends.some(c => c.at >= intent.at && callArgument(c, '--instance-id') === instance
    && (c.words.includes('--key') || c.words.includes('--no-enter'))), 'covered send used legacy key recovery')
}
function assertCoveredReceipt(journal: any[], intent: any) {
  // The preceding complete receipt audit proves actual-session ownership and
  // exact native text. This scenario proof binds its own pair; the session
  // sampled before dispatch need not be AD's eventual hand-over session.
  const deliveries = journal.filter(r => r.kind === 'delivered' && r.seq === intent.seq && r.part === intent.part)
  check(deliveries.length === 1, 'covered send needs exactly one durable AD receipt')
  check(deliveries.some(r => r.receipt?.path === 'agent-director:get-delivery' && r.receipt.uuid === intent.delivery_request_id
    && typeof r.ad?.session_id === 'string' && r.ad.session_id.length > 0)
    && !journal.some(r => r.kind === 'refused' && r.seq === intent.seq && r.attempt === intent.attempt),
    'covered send lacks its durable AD receipt')
  return deliveries[0]!
}
export function assertOneCoveredSend(journal: any[], calls: KeyCall[], faults: KeyCall[], instance: string, restart: number) {
  const { fault, send, intent, text } = assertCoveredSendFault(journal, calls, faults, instance, 'delay=10000')
  check(Number.isFinite(restart) && restart > fault.at, 'crash proof lacks a post-fault restart boundary')
  check(send.ppid && calls.some(c => c.at >= restart && c.ppid && c.ppid !== send.ppid
    && shimCommand(c.words).verb === 'get-delivery' && pairMatches(c, intent)),
    'covered crash has no post-restart pair lookup')
  assertCoveredPairSends(calls, instance, intent, text)
  assertCoveredReceipt(journal, intent)
}

/** Each refusal must retire its own pre-existing intent; only the last intent
 * may be taken in. A post-relaunch mark intentionally starts a new episode. */
export function assertCoveredRefusals(journal: any[], calls: KeyCall[], faults: KeyCall[], instance: string, seq: number, count: number, contracts: Pick<CoveredProofContracts, 'refusalRetryMs'>) {
  check(Number.isSafeInteger(count) && count > 0, 'invalid covered refusal count')
  const refusedFaults = faults.filter(f => f.words[2] === 'cant-send=held_count')
  check(refusedFaults.length === count, 'covered refusal fault count differs')
  const bindings = refusedFaults.map(f => assertCoveredSendFault(journal, calls, [f], instance, 'cant-send=held_count'))
  check(bindings.every(b => b.intent.seq === seq && b.intent.part === bindings[0]!.intent.part), 'covered refusal consumed by another item')
  const intents = journal.filter(r => r.kind === 'submitted' && r.seq === seq && r.part === bindings[0]!.intent.part
    && r.at >= bindings[0]!.intent.at).sort((a,b) => a.at-b.at)
  check(intents.length === count + 1, 'covered refusal has extra or missing accepted intents')
  check(new Set(intents.map(r => r.delivery_request_id)).size === intents.length, 'covered refusal reused a request id')
  for (let i=0;i<intents.length;i++) {
    const intent = intents[i]!, refusal = journal.filter(r => r.kind === 'refused' && r.seq === seq && r.attempt === intent.attempt)
    check(intent.instance_id === instance && intent.caller_uuid === intents[0]!.caller_uuid, 'covered refusal changed pair owner')
    if (i) {
      check(/\/retry-\d+$/.test(intent.delivery_request_id), 'covered retry lacks a new retry-N request id')
      check(intent.at-intents[i-1]!.at >= contracts.refusalRetryMs[Math.min(i-1,contracts.refusalRetryMs.length-1)]!, 'covered refusal retry gap below backoff')
    }
    if (i<count) {
      const binding = bindings[i]!
      check(binding.intent === intent && refusal.length === 1 && refusal[0].at >= binding.fault.at
        && refusal[0].at <= intents[i+1]!.at, 'covered refusal lacks its ordered refused record')
    } else {
      check(refusal.length === 0, 'covered final intent was refused')
      const text = journal.find(r => r.kind === 'fixed' && r.seq === seq)?.parts?.[intent.part-1]
      check(calls.filter(c => shimCommand(c.words).verb === 'send-keys' && callArgument(c,'--instance-id') === instance && pairMatches(c,intent)
        && callArgument(c,'--text') === text && callArgument(c, '--send-mode') === 'steer_turn').length === 1,
        'covered final intent lacks exactly one accepted send')
      assertCoveredReceipt(journal,intent)
    }
  }
}

export function assertCoveredReset(journal: any[], waiting: LaunchObservation[], seq: number, key: string, restart: number, contracts: Pick<CoveredProofContracts, 'refusalRetryMs'>) {
  const launch = waiting.find(w => w.key === key && w.at >= restart)
  check(launch, 'covered reset lacks the relaunched session observation')
  const intents = journal.filter(r => r.kind === 'submitted' && r.seq === seq && r.at >= restart).sort((a,b)=>a.at-b.at)
  check(intents.length >= 2 && intents.every(r=>r.session_id === launch.session_id), 'covered reset intent carries an old session')
  check(intents[1]!.at-intents[0]!.at >= contracts.refusalRetryMs[0]! && intents[1]!.at-intents[0]!.at < contracts.refusalRetryMs[2]!,
    'covered reset retained or skipped the base retry step')
}

export function assertCoveredHoldWindow(calls: KeyCall[], instance: string, hold: number, duration: number) {
  check(Number.isFinite(hold) && duration > 0, 'invalid covered hold window')
  check(!calls.some(c => c.at >= hold && c.at < hold+duration && callArgument(c,'--instance-id') === instance
    && ['pause', 'resume'].includes(shimCommand(c.words).verb!)), 'covered reconnect occurred inside delivery hold')
}

/** A call start alone is not admission proof. The adapter logs this line
 * only after processing the Pair's own non-Final Result. Use the end of the
 * logger's millisecond interval when comparing it with a durable intent. */
function coveredRecoveryResultAt(intent: any, repeats: KeyCall[], key: string, serverLog: string): number {
  if (!/^[A-Za-z0-9_./:-]+$/.test(intent.delivery_request_id)) return Infinity
  const prefix = `[slack] delivery persona=${key}: covered-delivery-held: request=${intent.delivery_request_id} `
  const observations = serverLog.split('\n').flatMap(line => {
    const at = logLineAt(line), body = line.slice(line.indexOf('] ') + 2)
    if (!Number.isFinite(at) || !body.startsWith(prefix) || !repeats.some(send => send.at <= at)
      || !/^class=(held|queued|sent_unconfirmed) reason=\S+ wait_reason=\S+$/.test(body.slice(prefix.length))) return []
    return [at + LOG_STAMP_MS]
  })
  return Math.min(...observations)
}

/** Same-pair recovery never grants a new delivery identity. The caller also
 * runs the complete shared receipt audit, including exact native takes/FIFO. */
export function assertCoveredUnknownRecovery(journal: any[], calls: KeyCall[], faults: KeyCall[], instance: string,
  seq: number, notices: any[], key: string, contracts: Pick<CoveredProofContracts, 'postedBlockedNotice'>, followSeq: number, serverLog = '') {
  const {fault, intent, text} = assertCoveredSendFault(journal, calls, faults, instance, 'unknown-untyped')
  check(intent.seq === seq, 'covered recovery fault belongs to another item')
  assertCoveredPairSends(calls, instance, intent, text)
  const repeats = calls.flatMap((lookup, index) => lookup.at >= fault.at && shimCommand(lookup.words).verb === 'get-delivery'
    && pairMatches(lookup, intent) ? calls.slice(index + 1).filter(send => send.at >= lookup.at && send.at > fault.at
      && shimCommand(send.words).verb === 'send-keys' && pairMatches(send, intent)) : [])
  check(repeats.length > 0, 'covered unknown recovery has no same-pair repeat after lookup')
  const delivered = assertCoveredReceipt(journal, intent)
  const fixed = journal.find(r => r.kind === 'fixed' && r.seq === followSeq)
  const follow = journal.filter(r => r.kind === 'delivered' && r.seq === followSeq)
  check(followSeq > seq && fixed?.parts?.length > 0 && fixed.parts.every((_: unknown, i: number) => {
    const own = follow.filter(r => r.part === i + 1)
    return own.length === 1 && Number.isFinite(own[0].at) && own[0].at >= delivered.at
      && journal.indexOf(own[0]) > journal.indexOf(delivered)
  }), 'covered follow-up was not delivered after recovered head')
  const submitted = journal.filter(r => r.kind === 'submitted' && r.seq === followSeq)
  const resultAt = coveredRecoveryResultAt(intent, repeats, key, serverLog)
  check(submitted.length > 0 && submitted.every(r => Number.isFinite(r.at) && (r.at >= resultAt ||
    r.at >= delivered.at && journal.indexOf(r) > journal.indexOf(delivered) && repeats.some(send => send.at <= delivered.at))),
    'covered follow-up was submitted before recovered head was Proven')
  for (let part = 1; part <= fixed.parts.length; part++) {
    const own = submitted.filter(r => r.part === part && r.instance_id === instance
      && typeof r.caller_uuid === 'string' && r.caller_uuid.length > 0 && typeof r.delivery_request_id === 'string'
      && follow.some(done => done.part === part && done.receipt?.uuid === r.delivery_request_id))
    check(own.length === 1, 'covered follow-up lacks its own Pair receipt')
    assertCoveredReceipt(journal, own[0])
  }
  check(!notices.some(r => r.event === 'api' && r.method === 'chat.postMessage' && r.label === key.replaceAll('_','')
    && Date.parse(r.ts) >= fault.at && r.response_ts
    && r.text === contracts.postedBlockedNotice({key,name:key})), 'covered unknown recovery posted a blocked notice')
  return {intent, text}
}
export function assertCoveredLostReply(journal: any[], calls: KeyCall[], faults: KeyCall[], instance: string) {
  const { fault, send, intent, text } = assertCoveredSendFault(journal, calls, faults, instance)
  check(calls.some(c => c.at >= fault.at && shimCommand(c.words).verb === 'get-delivery'
    && callArgument(c, '--caller-uuid') === intent.caller_uuid && callArgument(c, '--delivery-request-id') === intent.delivery_request_id),
    'covered lost reply was not recovered by pair lookup')
  const sends = calls.filter(c => shimCommand(c.words).verb === 'send-keys' && callArgument(c, '--instance-id') === instance)
  check(sends.filter(c => callArgument(c, '--text') === text ||
    (callArgument(c, '--caller-uuid') === intent.caller_uuid && callArgument(c, '--delivery-request-id') === intent.delivery_request_id)).length === 1,
    'covered lost reply was resent')
  check(!sends.some(c => c.at >= send.at && (c.words.includes('--key') || c.words.includes('--no-enter'))),
    'covered lost reply used legacy key recovery')
  check(journal.some(r => r.kind === 'delivered' && r.seq === intent.seq && r.part === intent.part
    && r.receipt?.path === 'agent-director:get-delivery' && r.receipt.uuid === intent.delivery_request_id
    && r.ad?.session_id === intent.session_id), 'covered lost reply lacks its durable AD receipt')
}
function recoveryKey(call: KeyCall, instance: string) {
  return call.words.includes('send-keys') && call.words.includes(instance)
    && (call.words.includes('--no-enter') || (call.words.includes('--key') && call.words.includes('Enter')))
}

/** Unknown text can be completed by Enter; the first actual recovery key owns the backoff. */
export function assertUnknownKeyRecovery(calls: KeyCall[], fault: KeyCall, instance: string) {
  const after = calls.filter(call => call.at > fault.at)
  const next = after.find(call => recoveryKey(call, instance))
  check(next && next.at - fault.at >= 10000, 'unknown send recovered without the existing backoff')
  check(!after.some(call => call.words.includes('read-pane')), 'unknown recovery read native pane text')
}

/** A missed Enter needs a durable Enter attempt and its actual guarded key call. */
export function assertSwallowedEnterRecovery(journal: any[], calls: KeyCall[], faults: KeyCall[], seq: number, instance: string) {
  const sent = journal.filter(record => record.kind === 'sent' && record.seq === seq)
  const text = sent.filter(record => record.send_kind !== 'enter')
  const enter = sent.filter(record => record.send_kind === 'enter')
  const fixed = journal.find(record => record.kind === 'fixed' && record.seq === seq)
  check(enter.some(retry => text.some(typed => typed.part === retry.part && typed.session_id === retry.session_id
    && typed.at <= retry.at && faults.some(fault => {
      if (!fault.pid || fault.at < typed.at || fault.at >= retry.at
        || fault.words[1] !== 'key=Enter' || fault.words[2] !== 'swallow') return false
      const swallowed = calls.find(call => call.pid === fault.pid && call.at <= fault.at && call.at >= typed.at
        && recoveryKey(call, instance) && call.words.includes('--key') && call.words.includes('Enter'))
      if (!swallowed) return false
      const preceding = calls.filter(call => call.at < swallowed.at && recoveryKey(call, instance)).at(-1)
      // A reminder (or another part) can consume a global fault in this same
      // time window. Require this exact durable part's text and the consuming PID.
      if (!preceding || preceding.at < typed.at || !preceding.words.includes('--no-enter')
        || !fixed?.parts?.[typed.part - 1]
        || preceding.words[preceding.words.indexOf('--text') + 1] !== fixed.parts[typed.part - 1]) return false
      const recovery = calls.find(call => call.at > fault.at && recoveryKey(call, instance))
      return recovery && recovery.at - fault.at >= 10000 && recovery.at >= retry.at
        && recovery.words.includes('--key') && recovery.words.includes('Enter')
    }))), 'swallowed Enter has no observed durable Enter-only recovery under the existing backoff')
}

type LaunchObservation = { key: string; session_id: string; at: number }

/** The retained AD rows must prove resume, not a fresh/reused conversation. */
export function assertSameConversationReplyPermission(
  before: Pick<GetResult, 'instance_id' | 'session_id'>,
  after: Pick<GetResult, 'instance_id' | 'session_id' | 'agent_args'>,
  instance: string,
  replyRule: string,
) {
  check(before?.instance_id === instance && after?.instance_id === instance,
    'reply permission resume has the wrong AD instance')
  check(typeof before.session_id === 'string' && before.session_id.trim().length > 0
    && after.session_id === before.session_id, 'reply permission proof requires the same native session')
  const args = after.agent_args
  check(Array.isArray(args) && args.filter(arg => arg === '--allowedTools').length === 1
    && args[args.indexOf('--allowedTools') + 1] === replyRule,
    'resumed AD row lacks the exact reply permission pair')
}

/** The request token of the recorded Deny click for this instance; the
 * action_id is `perm_deny_<instance>_<token>` (src/permission-action-id.ts). */
export function denyClickToken(click: any, instance: string): string {
  const actions = click?.interactive?.actions
  check(Array.isArray(actions) && actions.length === 1, 'deny click has no single action')
  const id = actions[0]?.action_id, prefix = `perm_deny_${instance}_`
  check(typeof id === 'string' && id.startsWith(prefix), 'deny click is not a Deny for this instance')
  const token = id.slice(prefix.length)
  check(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(token), 'deny click has no request token')
  return token
}

/** AD's turn_end proof covers only a request created before the whole UTC
 * second its SubagentStop hook started (AD internal/store/request_proof.go,
 * TestTurnEndCutsAtTheHookStart). The subagent cannot stop before its Deny
 * arrives, so a Deny sent once the request's recorded second has passed makes
 * the request eligible. Throws `denial pending` until then; anything but the
 * still-undecided subagent probe of this token is a hard mismatch. */
export function assertDenialEligible(token: string, permission: any, nowMs: number) {
  check(permission?.request_token === token, 'subagent request read has the wrong token')
  check(typeof permission.tool_input === 'string' && permission.tool_input.includes('subagent-deny-probe'),
    'subagent request is not the subagent probe')
  check(permission.decision === null && permission.proven_gone_at === null, 'subagent request is no longer open')
  const requested = typeof permission.requested_at === 'string' ? Date.parse(permission.requested_at) : NaN
  check(Number.isFinite(requested), 'subagent request has no readable requested_at')
  check(Number.isFinite(nowMs) && Math.floor(nowMs / 1000) > Math.floor(requested / 1000),
    'denial pending: the request\'s recorded second has not passed')
  return { requested_at: permission.requested_at, denied_after_ms: nowMs }
}

/** agent-director >= 0.18 (00418da2): a Claude subagent's denied request is
 * proven gone (`turn_end`) at its SubagentStop, so the live row holds no
 * dialog. `permission` is `get-permission` for the token, read before `row`. */
export function assertSubagentProvenGone(token: string, permission: any, row: any, instance: string) {
  check(permission?.request_token === token, 'denied request read has the wrong token')
  check(permission.decision === 'deny', 'denied subagent request is not recorded as denied')
  check(typeof permission.tool_input === 'string' && permission.tool_input.includes('subagent-deny-probe'),
    'denied request is not the subagent probe')
  check(permission.proven_gone_how === 'turn_end' && typeof permission.proven_gone_at === 'string'
    && Number.isFinite(Date.parse(permission.proven_gone_at)) && permission.unproven_since === null,
    'denied subagent request was not proven gone at turn end')
  check(row?.instance_id === instance && row.state === 'waiting', 'AD row is not the waiting persona')
  check(Array.isArray(row.unproven_requests) && row.unproven_requests.length === 0, 'AD row still holds an unproven request')
  return { proven_gone_at: permission.proven_gone_at, decided_at: permission.decided_at ?? null }
}

/** SR-16: each report must name its Head, follow a full no-Progress Stall,
 * and occur once in that Stall. Inputs accepted during the denied request's
 * AD-reported open interval additionally require exact delivery after closeout.
 * Earlier/later items retain the general checks, without inheriting that proof.
 * `thresholdMs` comes from the package under test (or its explicit CI override).
 */
function assertNoStuck(log: string, key: string, thresholdMs: number, records: any[], deniedDialog?: { requestedAt: string; provenGoneAt: string }) {
  const events = log.split('\n').flatMap((line, index) => {
    const match = line.match(/^\[([^\]]+)\] \[slack\] (message-received|message-delivered|delivery-stuck): (.*)$/)
    return match ? [{ at: Date.parse(match[1]!), kind: match[2], body: match[3]!, index }] : []
  })
  const proofAt = deniedDialog === undefined ? undefined : Date.parse(deniedDialog.provenGoneAt)
  const requestedAt = deniedDialog === undefined ? undefined : Date.parse(deniedDialog.requestedAt)
  if (deniedDialog !== undefined) check(Number.isFinite(proofAt) && Number.isFinite(requestedAt) && requestedAt! < proofAt!,
    'dialog-hold allowance has no readable AD request/proof interval')
  const journalAcceptance = (body: string) => records.find(record => record.kind === 'accepted' && !record.compact
    && body.includes(` source=${record.source} `) && body.includes(` ts=${JSON.stringify(record.ts)} `)
    && body.includes(record.source === 'slack' || record.source === 'reaction'
      ? ` chat_id=${JSON.stringify(record.channel ?? '')} ` : ` sender=${JSON.stringify(record.sender ?? '')} `))
  const progress = records.filter(record => record.kind === 'delivered' && Number.isFinite(record.at))
    .filter((record, index, all) => all.findIndex(other => other.seq === record.seq && other.part === record.part) === index)
    .map(record => {
      // Only completion reporting proves observation of these parts. Merged
      // receipt-history order is not original append order after compaction.
      // Its log position is a deadline, never the numeric reset time.
      const publishedBy = events.find(event => event.kind === 'message-delivered'
        && event.body.includes(`(key=${key}) `) && journalAcceptance(event.body)?.seq === record.seq)?.index ?? Infinity
      return { record, publishedBy }
    })
  const noticed = new Map<string, { event: typeof events[number]; used: Set<typeof progress[number]> }>()
  const reasons = new Set(['held', 'state', 'marker', 'covered-held', 'receipt', 'backoff', 'not-now', 'relay-off', 'mcp',
    'queue-unwritable', 'dialog-hold', 'transcript-unreadable', 'error'])
  for (const event of events.filter(event => event.kind === 'delivery-stuck')) {
    const notice = event.body.match(/^(persona=.+? sender_id="(?:[^"\\]|\\.)*") reason=([a-z-]+)(?: .*)?$/)
    check(notice && reasons.has(notice[2]!) && Number.isFinite(event.at), 'Delivery stuck has no safe reason or exact item identity')
    const identity = notice[1]!
    check(identity.includes(`(key=${key}) `), 'Delivery stuck names another persona')
    const accepted = events.filter(other => other.kind === 'message-received' && other.body === identity)
    check(accepted.length === 1 && Number.isFinite(accepted[0]!.at), 'Delivery stuck item lacks one exact acceptance')
    const receivedAt = accepted[0]!.at
    // Journal times precede durable publication and the reporter's local
    // Head/Progress reset. Diagnostic lines can follow that reset, so they
    // cannot tighten this necessary (never sufficient) no-early bound.
    // Historical log-only replays retain their original diagnostic bound.
    const journal = journalAcceptance(identity)
    const openedAt = journal ? journal.received_at : receivedAt
    check(Number.isFinite(openedAt), 'Delivery stuck item has no readable journal acceptance time')
    // A successor's Stall starts when the earlier Head closes, not at its old acceptance.
    const earlier = events.filter(other => other.kind === 'message-received' && (other.at < receivedAt || other.at === receivedAt && events.indexOf(other) < events.indexOf(accepted[0]!))
      && other.body.includes(`(key=${key}) `))
    const selectedAt = Math.max(openedAt, ...earlier.map(other => {
      const close = events.find(done => done.kind === 'message-delivered' && done.body.startsWith(other.body + ' '))
      const predecessor = journalAcceptance(other.body)
      const parts = predecessor ? progress.filter(part => part.record.seq === predecessor.seq) : []
      const closedAt = parts.length ? Math.max(...parts.map(part => part.record.at)) : close?.at
      check(close && closedAt !== undefined && closedAt <= event.at, 'Delivery stuck names an item behind an open Head')
      return parts.length && !parts.every(part => part.publishedBy < event.index) ? openedAt : closedAt
    }))
    const lastProgress = Math.max(selectedAt, ...progress.filter(part => part.publishedBy < event.index)
      .map(part => part.record.at).filter(at => at >= selectedAt && at <= event.at))
    check(event.at - lastProgress >= thresholdMs, 'Delivery stuck before a full no-Progress Stall')
    const previous = noticed.get(identity)
    if (previous) {
      // An unproven part may have published after the previous notice even
      // when its timestamp is older. Allow it to explain one reset, choosing
      // the earliest publication deadline so later gaps retain their options.
      const reset = progress.filter(part => !previous.used.has(part) && part.publishedBy > previous.event.index
        && part.record.at <= event.at - thresholdMs)
        .sort((a, b) => a.publishedBy - b.publishedBy || a.record.at - b.record.at)[0]
      check(event.at - previous.event.at >= thresholdMs && reset, 'second Delivery stuck for the same item and Stall')
      previous.used.add(reset); previous.event = event
    } else noticed.set(identity, { event, used: new Set() })
    const delivered = events.filter(other => other.kind === 'message-delivered' && other.body.startsWith(identity + ' '))
    check(delivered.every(other => other.at >= event.at), 'Delivery stuck names a closed item')
    if (requestedAt !== undefined && proofAt !== undefined && receivedAt >= requestedAt && receivedAt < proofAt) {
      check(delivered.length === 1, 'dialog-hold item was not delivered exactly once')
      const completion = delivered[0]!, timing = completion.body.slice(identity.length).match(/^ at=(\d+) wait_ms=(\d+)$/)
      check(timing && Number.isFinite(completion.at) && completion.at > proofAt
        && Number.isSafeInteger(Number(timing[1])) && Number(timing[1]) > proofAt && completion.at >= event.at,
        'dialog-hold item was not delivered after the denied request was proven gone')
    }
  }
}

/** Bind first-waiting evidence to this persona and its durable AD session. */
export function assertFirstLaunchWaiting(waiting: LaunchObservation[], sent: { session_id?: string; at: number }[], key: string, start: number, textAt: number): LaunchObservation {
  check(waiting.some(r => r.key === key && r.at >= start && r.at <= textAt), 'actual first-waiting launch observation missing')
  check(sent.length > 0, 'fresh launch sends do not match AD waiting session')
  const observations = sent.map((send, index) => {
    // AD can publish waiting before its session ID. Bind every attempt to
    // its own prior observation, including reoffers after a session change.
    const observed = waiting.find(r => r.key === key && typeof r.session_id === 'string' && r.session_id.length > 0
      && r.session_id === send.session_id && Number.isFinite(r.at) && r.at >= start
      && Number.isFinite(send.at) && r.at <= send.at && (index > 0 || r.at <= textAt))
    check(observed, 'fresh launch sends do not match AD waiting session')
    return observed
  })
  return observations[0]!
}

/** Journal intents whose keys were not definitely refused by AD. Refusals
 * identify their own seq/attempt; current journals omit part on refusals. */
function typedSends(journal: readonly any[], seq: number): any[] {
  return journal.filter(record => record.kind === 'sent' && record.seq === seq
    && !journal.some(refusal => refusal.kind === 'refused' && refusal.seq === record.seq
      && record.attempt !== undefined && refusal.attempt === record.attempt
      && (refusal.part === undefined || refusal.part === record.part)))
}

/** Restart resets the first receipt/retry wait to 10s. The next retype has
 * two 30s waits, separated by its durable guarded Enter recovery. Checking
 * those stages distinguishes a reset from retaining the old 60s/120s slot. */
export function assertResetKeyRecovery(journal: any[], calls: KeyCall[], faults: KeyCall[], waiting: LaunchObservation[], seq: number, instance: string) {
  const sent = typedSends(journal, seq)
  const observed = waiting.filter(row => 'cscb_' + row.key === instance && row.session_id === sent.at(-1)?.session_id
    && row.at <= sent.at(-1)?.at).at(-1)
  check(observed, 'reset lacks an AD first-waiting observation')
  const newer = sent.filter(record => record.at >= observed.at)
  check(newer.length === 4 && newer.map(record => record.send_kind).join(',') === 'enter,retype,enter,retype',
    'reset requires the durable Enter/text/Enter/text recovery sequence')
  const [initial, first, recovery, second] = newer
  const old = sent.filter(record => record.at < observed.at && record.send_kind !== 'enter')
  check(old.length >= 3 && old.every(record => record.at < initial.at && record.part === initial.part),
    'reset did not interrupt a growing retry episode for this part')
  check(newer.every(record => record.part === initial.part && record.session_id === initial.session_id
    && record.session_id), 'reset stages have inconsistent part/session identity')
  const keys = calls.filter(call => recoveryKey(call, instance)
    && call.words[call.words.indexOf('--instance-id') + 1] === instance && call.at >= initial.at)
  const enterCall = (record: any, end: number) => keys.find(call => call.at >= record.at && call.at < end
    && call.words.includes('--key') && call.words.includes('Enter'))
  const textCall = (record: any, end: number) => keys.find(call => call.at >= record.at && call.at < end && call.words.includes('--no-enter'))
  // The last retype's key precedes its own delivery and any later item's first
  // durable send (sends persist before keys), so a later item's text, such as
  // a reply reminder's, cannot stand in for it.
  const secondEnd = Math.min(...journal.filter(record => record.at >= second.at
    && ((record.kind === 'delivered' && record.seq === seq && record.part === second.part)
      || (record.kind === 'sent' && record.seq !== seq))).map(record => record.at))
  const initialKey = enterCall(initial, first.at), firstKey = textCall(first, recovery.at)
  const recoveryKeyCall = enterCall(recovery, second.at), secondKey = textCall(second, secondEnd)
  check(initialKey && firstKey && recoveryKeyCall && secondKey, 'reset stages lack actual persona key calls')
  const normalEnter = keys.find(call => call.at > firstKey.at && call.at < recovery.at
    && call.words.includes('--key') && call.words.includes('Enter'))
  check(normalEnter && normalEnter.at - firstKey.at >= 500, 'reset text lacks its guarded delayed Enter')
  check(faults.some(fault => fault.at >= firstKey.at && fault.at < normalEnter.at
    && !!fault.pid && fault.pid === firstKey.pid
    && shimCommand(fault.words).verb === 'send-keys' && fault.words[1] === 'no_enter' && fault.words[2] === 'swallow'),
    'reset first retype was not swallowed by the injected text fault')
  const stages = [first.at - initialKey.at, recovery.at - normalEnter.at, second.at - recoveryKeyCall.at]
  for (const [n, elapsed] of stages.entries()) {
    const [minimum, nextSlot] = n === 0 ? [10000, 30000] : [30000, 60000]
    check(elapsed >= minimum! && elapsed < nextSlot!, 'reset retained or skipped a backoff stage: ' + n)
  }
  check(!calls.some(call => call.at >= initial.at && call.at <= secondKey.at && call.words.includes('read-pane')),
    'reset recovery read native pane text')
  return { session: initial.session_id, stages, sends: newer.map(record => ({ kind: record.send_kind, at: record.at })) }
}

const isTypedReconnect = (call: KeyCall) => shimCommand(call.words).verb === 'send-keys' && callArgument(call, '--text')?.startsWith('/mcp reconnect') === true
export function coveredReconnectPairs(calls: KeyCall[], instance: string, after = -Infinity, before = Infinity) {
  const pairs: Array<{ pause: KeyCall; resume: KeyCall }> = []
  let pause: KeyCall | undefined
  for (const call of calls) {
    if (callArgument(call, '--instance-id') !== instance || !Number.isFinite(call.at) || call.at < after || call.at >= before) continue
    if (shimCommand(call.words).verb === 'pause') pause = trueCallFlag(call, '--only-if-waiting') ? call : undefined
    if (shimCommand(call.words).verb === 'resume' && pause && call.at >= pause.at) { pairs.push({ pause, resume: call }); pause = undefined }
  }
  return pairs
}
/** Start of a server-log line's stamp in ms; NaN unless the line has the
 * logger's millisecond ISO stamp (`Date.now()`, src/logging.ts). The stamp is
 * floored: the event lies somewhere in [start, start + 1), while shim times
 * keep microseconds, so ordering against a shim time must use the whole
 * interval. */
function logLineAt(line: string): number {
  const stamp = /^\[(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\] /.exec(line)?.[1]
  return stamp === undefined ? NaN : Date.parse(stamp)
}
const LOG_STAMP_MS = 1
/** Failure-only projection of recorded calls. Never include shim parent argv,
 * environment/agent arguments, text, paths or other free-form values. */
function reconnectCallEvidence(calls: KeyCall[], key: string, after: number) {
  const flags = new Set(['--store-path', '--home', '--tmux-command', '--create-if-missing', '--instance-id', '--cwd', '--agent', '--template',
    '--relay-mode', '--only-if-waiting', '--reuse-finished', '--text', '--send-mode', '--confirmed-delivery', '--caller-uuid', '--delivery-request-id',
    '--no-enter', '--key', '--allow-pending', '--n-lines', '--request-token', '--expect-pane-sha256', '--env', '--extra-env', '--agent-args'])
  const booleans = new Set(['--create-if-missing', '--only-if-waiting', '--reuse-finished', '--confirmed-delivery', '--no-enter', '--allow-pending'])
  const verbs = new Set(['pause', 'resume', 'spawn', 'send-keys', 'status', 'get', 'list', 'get-many', 'find-missing', 'sweep', 'read-pane',
    'kill', 'get-delivery', 'get-permission', 'decide', 'make-template', 'list-subagents', 'record-pane-answer'])
  return calls.filter(c => Number.isFinite(c.at) && c.at >= after && callArgument(c, '--instance-id') === 'cscb_' + key).map(c => {
    const command = shimCommand(c.words), safe: string[] = [], verb = verbs.has(command.verb!) ? command.verb : '[redacted]'
    for (let at = 0; at < c.words.length; at++) {
      const word = c.words[at]!, flag = word.split('=', 1)[0]!
      if (word === command.verb) { safe.push(verb!); continue }
      if (!flags.has(flag)) { safe.push('[redacted]'); continue }
      const equals = word.indexOf('='), value = equals >= 0 ? word.slice(equals + 1) : undefined
      if (booleans.has(flag)) {
        safe.push(value === undefined ? flag : flag + '=' + (['true', 'false'].includes(value) ? value : '[redacted]'))
      } else {
        safe.push(flag, '[redacted]')
        if (equals < 0 && c.words[at + 1] !== undefined) at++
      }
    }
    return { at: c.at, verb, words: safe }
  })
}
/** test-37 reconnect proof for the item whose first fixed part is `fixedText`:
 * Covered sends normally require a conditional pause, ordered resume and fresh
 * MCP connection. A definite no-transcript resume refusal instead requires its
 * same-id reuse call and successful reuse log before the fresh connection.
 * Every reconnect operation remains outside the gate-held interval. A gated
 * covered send with no pair may use the native path below only with its own
 * confirmed delivery identity and no own pause/resume/spawn or typed reconnect
 * in [holdStart, the send), counting unusable call times as inside. A partial
 * CSCB reconnect never qualifies as native recovery.
 * Uncovered sends require
 * a typed `/mcp reconnect` in [after, the item's first text call).
 * A gate-held case (covered or uncovered) passes `holdStart`, the consumed
 * delay fault's time (`after` is its release). It always fails for a reconnect typed inside
 * [holdStart, after). Its only other accepted path is the native client's own
 * MCP re-init, which CSCB rightly does not type over (b.88t decision 7, a
 * proof change the user approved): every condition fails closed.
 * - no CSCB "reconnecting MCP server" line whose stamp's millisecond could
 *   fall in [holdStart, the text call), including any such line without a
 *   parseable stamp;
 * - a stamped `Session connected` line for this key whose whole stamp
 *   millisecond lies in [after, the text call).
 */
export function assertReconnectProof(fixedText: string, calls: KeyCall[], logLines: string[], key: string, after: number, holdStart?: number) {
  check(typeof fixedText === 'string' && fixedText.length > 0, 'reconnect target not fixed')
  const sent = calls.find(c => c.words.includes('--text') && c.words[c.words.indexOf('--text') + 1] === fixedText)
  check(sent && Number.isFinite(sent.at), 'delivery was not typed')
  check(Number.isFinite(after), 'invalid reconnect mark')
  const gated = holdStart !== undefined
  if (gated) {
    check(Number.isFinite(holdStart) && holdStart >= 0 && holdStart < after, 'invalid gate hold interval')
    // NaN times count as inside the hold.
    check(!calls.some(c => isTypedReconnect(c) && !(c.at < holdStart || c.at >= after)), 'MCP reconnect typed inside the gate hold')
  }
  const covered = ['steer_turn', 'wait_turn'].includes(callArgument(sent, '--send-mode') ?? '')
  if (covered) {
    check(trueCallFlag(sent, '--confirmed-delivery'), 'covered send is not confirmed-delivery=true')
    const instance = 'cscb_' + key
    check(callArgument(sent, '--instance-id') === instance && !!callArgument(sent, '--caller-uuid') && !!callArgument(sent, '--delivery-request-id'), 'covered send identity missing or foreign')
    if (gated) check(!calls.some(c => callArgument(c, '--instance-id') === instance && ['pause', 'resume', 'spawn'].includes(shimCommand(c.words).verb!) && !(c.at < holdStart! || c.at >= after)), 'covered reconnect inside the gate hold')
    check(!calls.some(c => callArgument(c, '--instance-id') === instance && shimCommand(c.words).verb === 'pause'
      && c.at >= after && c.at < sent.at && !trueCallFlag(c, '--only-if-waiting')), 'covered reconnect used an unconditional pause')
    const pairs = coveredReconnectPairs(calls, instance, after, sent.at)
    if (gated && pairs.length === 0) {
      check(!calls.some(c => callArgument(c, '--instance-id') === instance
        && ['pause', 'resume', 'spawn'].includes(shimCommand(c.words).verb!)
        && !(c.at < holdStart! || c.at >= sent.at)), 'native recovery window holds a partial CSCB reconnect')
      check(!calls.some(c => isTypedReconnect(c) && !(c.at < holdStart! || c.at >= sent.at)), 'native recovery window holds a typed MCP reconnect')
    } else {
      check(pairs.length > 0, 'covered delivery lacks conditional pause then resume')
      const pair = pairs.at(-1)!, lines = logLines.map(line => ({ line, at: logLineAt(line) }))
      let launchAt = pair.resume.at
      // Server logs record the native no-launch class and the completed reuse;
      // neither a screen nor a guessed agent state supplies this evidence.
      const refused = lines.filter(l => /\[slack\] spawnForPersona: Err(?:NoSessionId|JsonlNeverWritten|JsonlMissing) message=/.test(l.line)
        && l.line.includes(`on resume for `) && l.line.includes(`(key=${key})`)
        && Number.isFinite(l.at) && l.at >= pair.resume.at && l.at + LOG_STAMP_MS <= sent.at)
      const spawns = calls.filter(c => shimCommand(c.words).verb === 'spawn' && callArgument(c, '--instance-id') === instance
        && Number.isFinite(c.at) && c.at >= pair.resume.at && c.at < sent.at)
      if (refused.length || spawns.length) {
        check(spawns.length === 1 && trueCallFlag(spawns[0]!, '--reuse-finished'), 'covered no-transcript resume lacks one same-id reuse spawn')
        const spawn = spawns[0]!
        check(refused.some(l => l.at + LOG_STAMP_MS <= spawn.at), 'covered reuse lacks a definite no-transcript resume refusal')
        const reused = lines.find(l => l.line.includes('[slack] reuseSpawnForPersona: reuse-spawned ')
          && l.line.includes(`(key=${key}) instanceId=${instance} `) && Number.isFinite(l.at)
          && l.at >= spawn.at && l.at + LOG_STAMP_MS <= sent.at)
        check(reused, 'covered reuse lacks its successful same-id launch log')
        launchAt = reused.at + LOG_STAMP_MS
      }
      const connected = lines.find(l =>
        l.line.includes('[slack] Session connected: persona ') && l.line.includes(`(key=${key})`) &&
        Number.isFinite(l.at) && l.at >= launchAt && l.at + LOG_STAMP_MS <= sent.at)
      check(connected, 'covered delivery lacks fresh MCP connection after its launch')
      return { path: 'covered' as const, at: pair.pause.at, sent: sent.at }
    }

  }
  const typed = calls.filter(c => isTypedReconnect(c) && c.at >= after && c.at < sent.at)
  if (typed.length >= 1) return { path: 'typed' as const, at: typed[0]!.at, sent: sent.at }
  check(gated, 'delivery preceded its reconnect or reconnect violated the hold interval')
  check(/^[a-z0-9_]+$/.test(key), 'invalid reconnect key')
  const lines = logLines.map(line => ({ line, at: logLineAt(line) }))
  // A stamp's interval that overlaps [holdStart, text call) at all counts as
  // inside (NaN counts too); a connect counts only if its whole interval lies
  // in [after, text call).
  check(!lines.some(l => l.line.includes('reconnecting MCP server') && !(l.at + LOG_STAMP_MS <= holdStart! || l.at >= sent.at)),
    'native recovery window holds a CSCB MCP reconnect that was not typed')
  const connected = lines.filter(l => l.line.includes('[slack] Session connected: persona ') && l.line.includes(`(key=${key})`)
    && Number.isFinite(l.at) && l.at >= after && l.at + LOG_STAMP_MS <= sent.at)
  check(connected.length >= 1, 'gate-held delivery has neither a typed reconnect nor a native MCP session reconnect after the hold')
  return { path: 'native' as const, at: connected[0]!.at, sent: sent.at }
}

type StubSocketRecord = { event?: unknown; label?: unknown; ticket?: unknown }
/** The Slack stub's complete record lines (a line still being appended is
 * left for the next read); a malformed complete line fails. */
export function stubSocketRecords(text: string): StubSocketRecord[] {
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => {
    let row: unknown
    try { row = JSON.parse(line) } catch { row = undefined }
    check(row !== null && typeof row === 'object' && !Array.isArray(row), 'malformed stub record')
    return row as StubSocketRecord
  })
}
const isTicket = (ticket: unknown): ticket is string => typeof ticket === 'string' && /^[A-Za-z0-9_-]+$/.test(ticket)
/** Tickets of every socket the stub has opened for `label`: test-37's
 * baseline, taken after the old server stopped. */
export function socketTickets(records: StubSocketRecord[], label: string): string[] {
  const opens = records.filter(r => r.event === 'ws-open' && r.label === label)
  check(opens.every(r => isTicket(r.ticket)), 'stub socket record without a ticket')
  return opens.map(r => r.ticket as string)
}
/** test-37's restart wait: a socket for `label` opened after the baseline
 * and not closed. The stub's `push()` sends to the newest open socket for the
 * label, so this is the socket the next DM reaches. */
export function hasNewOpenSocket(records: StubSocketRecord[], label: string, before: string[]): boolean {
  check(Array.isArray(before) && before.every(isTicket), 'invalid socket baseline')
  const closed = new Set(records.filter(r => r.event === 'ws-close' && r.label === label).map(r => r.ticket))
  return records.some(r => r.event === 'ws-open' && r.label === label && isTicket(r.ticket)
    && !before.includes(r.ticket) && !closed.has(r.ticket))
}

/** The `call` lines of an agent-director shim log, or of a copy of some of them. */
export function shimCalls(text: string): KeyCall[] {
  let offset = 0
  return text.split('\n').flatMap(l => {
    offset += Buffer.byteLength(l) + 1
    if (!l.startsWith('call\t')) return []
    const f=l.split('\t'); return [{ at:Number(f[1])*1000, pid:f[2], ppid:f[3], offset, words:shimWords(f[5]!) }]
  })
}
function blocks(e:any):any[] { return e.value?.type==='assistant'&&Array.isArray(e.value?.message?.content)?e.value.message.content:[] }

type TemplateProfile = { readonly templateName: string; readonly agent: string; readonly templates?: readonly { name: string; delivery?: string }[] }
export type MemoryLaunch = {
  key: string; rule: string; configDir: string; otherRule: string; replyRule: string; kind: string
  claudeProfile: TemplateProfile; codexProfile: TemplateProfile
}
/** One leg's CSCB-parented calls: Claude's template allows reply alone;
 * Codex's installed template has no permission overlays or agent arguments.
 * A `spawn` leg needs a template and launches the persona only by plain spawn,
 * with its config directory and exactly its own rule; a `resume` leg only by a
 * resume that carries its current Claude delivery/timing and no prompt or
 * permission overrides. Codex's separate template carries no delivery. */
export function assertMemoryLaunchAllow(calls: readonly KeyCall[], e: MemoryLaunch) {
  const globals=['--store-path','--home','--tmux-command','--create-if-missing'], instance='cscb_'+e.key
  check(e.rule&&e.configDir&&e.otherRule&&e.rule!==e.otherRule,'memory-allow needs two distinct persona rules and a config directory')
  check(e.kind==='spawn'||e.kind==='resume','memory-allow takes a launch kind, spawn or resume')
  const shapes=calls.map(c=>{
    let i=0
    while(globals.some(f=>c.words[i]===f||c.words[i]?.startsWith(f+'='))) i+=c.words[i]!.includes('=')?1:2
    const words=c.words.slice(i), end=words.indexOf('--'), flags=end<0?words:words.slice(0,end)
    return {verb:words[0],words,flags,values:(flag:string)=>flags.flatMap((w,n)=>w===flag&&n+1<flags.length?[flags[n+1]!]:[])}
  })
  const exactly=(values:string[],rule:string)=>values.length===1&&values[0]===rule
  const templates=shapes.filter(s=>s.verb==='make-template')
  check(e.kind==='resume'||templates.length>0,'no recorded make-template')
  let claudeTemplates=0
  for(const s of templates) {
    const variant = e.claudeProfile.templates?.find(t => exactly(s.values('--name'),t.name))
    if(variant&&exactly(s.values('--agent'),e.claudeProfile.agent)) {
      claudeTemplates++
      check(exactly(s.values('--delivery'),variant.delivery!),'Claude template has wrong delivery')
      check(exactly(s.values('--allow'),e.replyRule),'template allow is not the reply rule alone')
    } else {
      check(exactly(s.values('--name'),e.codexProfile.templateName)&&exactly(s.values('--agent'),e.codexProfile.agent),'unrecognized installed template')
      check(!s.flags.some(w=>['--delivery','--allow','--deny','--ask','--agent-args'].some(f=>w===f||w.startsWith(f+'=')))&&!s.words.includes('--'),
        'Codex template carries permissions or agent arguments')
    }
    check(!s.flags.some(w=>['--agent-args','--send-mode','--confirmed-delivery','--confirm-from-transcripts'].some(f=>w===f||w.startsWith(f+'=')))&&!s.words.includes('--'),
      'boot template carries persona arguments or delivery defaults')
  }
  check(e.kind==='resume'&&templates.length===0||templates.length===3&&claudeTemplates===2&&new Set(templates.map(s=>s.values('--name')[0])).size===3,
    'boot templates missing, extra or duplicated')
  const launches=shapes.filter(s=>(s.verb==='spawn'||s.verb==='resume')&&s.values('--instance-id').includes(instance))
  check(launches.length>0,'persona has no recorded '+e.kind)
  if(e.kind==='resume') {
    check(launches.every(s=>s.verb==='resume'&&JSON.stringify(s.words)===JSON.stringify(['resume','--instance-id',instance,'--delivery','busy_send','--send-mode','steer_turn'])),
      'persona launch was not a resume with current Claude delivery and timing alone')
  } else {
    check(launches.every(s=>s.verb==='spawn'&&!s.flags.includes('--reuse-finished')),'persona launch was not a plain spawn')
    check(launches.every(s=>s.values('--extra-env').includes('CLAUDE_CONFIG_DIR='+e.configDir)),'spawn lacks the persona config directory')
    check(!launches.some(s=>s.values('--allow').includes(e.otherRule)),"spawn carries another persona's rule")
    check(launches.every(s=>exactly(s.values('--allow'),e.rule)),'spawn allow is not exactly the persona rule')
  }
  for (const s of launches) assertNativeDeliveryArgs({ at: 0, words: s.words }, 'busy_send', 'next_step')
  return { templates: templates.length, launches: launches.length }
}

/** A main-session Read of exactly <note> at or after <mark>, and its tool result.
 * `own`: a result that is no error and returns <nonce>. `denied`: no result
 * returns <nonce>, and no record in <all> (subagents included) holds it.
 * `attempted`: the result exists. */
export function assertMemoryRead(own: readonly TranscriptEntry[], all: readonly TranscriptEntry[], outcome: 'own'|'denied'|'attempted', note: string, nonce: string, mark: number) {
  check(Number.isFinite(mark)&&mark>0&&(outcome==='attempted'||nonce.length>0),'invalid memory case arguments')
  const path=resolve(note), main=own.filter(e=>e.value?.isSidechain!==true)
  const reads=main.filter(e=>e.at>=mark).flatMap(e=>blocks(e).filter((b:any)=>b.type==='tool_use'&&b.name==='Read'
    &&typeof b.input?.file_path==='string'&&resolve(b.input.file_path)===path&&typeof b.id==='string').map((b:any)=>({path:e.path,id:b.id})))
  const results=main.filter(e=>e.value?.type==='user'&&Array.isArray(e.value.message?.content)).flatMap(e=>
    e.value.message.content.filter((b:any)=>b.type==='tool_result'&&reads.some((r:any)=>r.path===e.path&&r.id===b.tool_use_id))
      .map((b:any)=>({block:b,entry:e})))
  check(results.length>0,'no completed Read of the case note in its window')
  const returned=(r:any)=>JSON.stringify([r.block.content,r.entry.value.toolUseResult??null]).includes(nonce)
  if(outcome==='own') check(results.some((r:any)=>r.block.is_error!==true&&returned(r)),'own memory note Read did not return its nonce')
  if(outcome==='denied') {
    check(!results.some(returned),'denied Read returned the other note')
    check(!all.some(e=>JSON.stringify(e.value).includes(nonce)),"the other persona's note nonce appears in this persona's transcripts")
  }
  return { reads: reads.length, results: results.length }
}

type ReplyPostRecord = { event?: unknown; method?: unknown; channel?: unknown; thread_ts?: unknown; text?: unknown }
interface ExpectedReplyPost {
  channel: string
  thread_ts?: string | null
  threadRule?: 'exact' | 'any'
  text?: string
  json?: Record<string, unknown>
}
function equalPostJSON(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true
  if (actual === null || expected === null || typeof actual !== 'object' || typeof expected !== 'object') return false
  if (Array.isArray(actual) || Array.isArray(expected)) {
    return Array.isArray(actual) && Array.isArray(expected) && actual.length === expected.length
      && expected.every((value, index) => equalPostJSON(actual[index], value))
  }
  const a = actual as Record<string, unknown>, e = expected as Record<string, unknown>
  return Object.keys(a).length === Object.keys(e).length
    && Object.keys(e).every(key => Object.hasOwn(a, key) && equalPostJSON(a[key], e[key]))
}
/** Scenario posts gate only: receipt-backed native read-back remains a separate
 * proof. Default destinations stay exact; new read-back gates opt into any
 * thread in their expected channel. Inputs are parsed data, never file paths. */
export function assertReplyPosts(records: readonly ReplyPostRecord[], wanted: readonly ExpectedReplyPost[],
  missingReason = 'reply destination/thread/text/count mismatch'): void {
  for (const w of wanted) check(w.threadRule === undefined || w.threadRule === 'exact' || w.threadRule === 'any', 'invalid reply post thread rule')
  const matches = (p: ReplyPostRecord, w: ExpectedReplyPost): boolean => {
    if (p.channel !== w.channel || (w.threadRule !== 'any' && (p.thread_ts ?? '') !== (w.thread_ts ?? ''))) return false
    const expected = w.json
    if (!expected) return p.text === w.text
    if (typeof p.text !== 'string') return false
    try {
      const value: unknown = JSON.parse(p.text)
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(expected).every(key => equalPostJSON((value as Record<string, unknown>)[key], expected[key]))
    } catch { return false }
  }
  const remaining = records.filter(p => p.event === 'api' && p.method === 'chat.postMessage')
  for (const w of wanted) {
    const index = remaining.findIndex(p => matches(p, w))
    check(index >= 0, missingReason)
    remaining.splice(index, 1)
  }
  const texts = wanted.flatMap(w => w.text ? [w.text] : [])
  check(!remaining.some(p => typeof p.text === 'string' && texts.includes(p.text) && !wanted.some(w => matches(p, w))), 'wrong-target reply')
}

async function main() {
const [command, state, key, shim, root, arg = '', arg2 = '', arg3 = '', arg4 = '', arg5 = ''] = process.argv.slice(2)
function journal() { return jsonLines(join(state!, 'queue', `${key}.jsonl`)) }
function cumulativeJournal() { return receiptJournal(state!, key!) }
function calls() { return shimCalls(readShimLog(shim!)) }
function faultsSince(mark: string): KeyCall[] {
  const lines=readShimLog(shim!).split('\n').filter(Boolean), start=Number(mark)
  check(Number.isSafeInteger(start)&&start>=0&&start<=lines.length,'invalid covered fault mark')
  return lines.slice(start).filter(l=>l.startsWith('fault\t')).map(l=>{const f=l.split('\t');return {at:Number(f[1])*1000,pid:f[2],words:shimWords(f[5]!)}})
}
function firstWaiting(): LaunchObservation[] {
  return readFileSync(join(state!, 'server.log'), 'utf8').split('\n').flatMap(line => {
    const marker = 'delivery-launch-first-waiting: ', index = line.indexOf(marker)
    return index < 0 ? [] : [JSON.parse(line.slice(index + marker.length))]
  })
}
async function entries() { return readTranscripts(transcriptFiles(root!), await packedReceiptAdapters()) }
async function confirmReceipts(expectedCount?: number) {
  const adapters = await packedReceiptAdapters(), transcripts = transcriptFiles(root!)
  // This read is newer than the caller's ready audit and can hold work
  // accepted since, such as a reply reminder still in flight. Nothing is
  // filtered: the caller re-polls this whole audit until it passes. Cases run
  // their own proof only after a passing audit, so every item the audit read
  // was complete. The proof's newer reads of the journal, shim and faults may
  // hold later work, which each proof excludes by scoping to its own item,
  // fault or bounded time window; checks that later evidence can only make
  // fail, never pass (such as unknown-proof's no read-pane after the fault),
  // stay unscoped.
  try { return { ...auditReceipts({ stateDir: state!, key: key!, shimLog: shim!, transcripts, expectedCount, ...receiptAuditMode() }, readTranscripts(transcripts, adapters), adapters), transcripts: transcripts.length } }
  catch (error) { throw new ReceiptsPending('receipts pending: '+(error instanceof Error?error.message:'unknown')) }
}
try {
  check(existsSync('/etc/cscb-ci-image'), 'scenario assertions require the CI image')
  if (command === 'accepted' || command === 'delivered') {
    const j=cumulativeJournal(), a=workloadItems(j)
    check(a.length>=Number(arg), 'not enough accepted items')
    if(command==='delivered') for(const i of a.slice(0,Number(arg))) {
      const f=j.find(r=>r.kind==='fixed'&&r.seq===i.seq)
      check(f?.parts?.every((_:unknown,n:number)=>j.some(r=>r.kind==='delivered'&&r.seq===i.seq&&r.part===n+1)), 'prefix not yet delivered')
    }
  } else if(command==='before-pause-transcript') {
    const row=JSON.parse(readFileSync(arg,'utf8'))
    check(row.instance_id==='cscb_'+key&&row.transcript_status==='present',
      'before-pause transcript must be present after the receipted Claude turn')
    console.log('recorded: before-pause transcript present')
  } else if(command==='down-start') {
    // Journal and diagnostic counts are cumulative. Retain the completed
    // pre-pause work as a baseline; the shim has its separate DOWN_MARK.
    const j=cumulativeJournal()
    writeFileSync(arg+'.down-start',JSON.stringify({accepted:workloadItems(j).map(r=>r.seq),
      sent:j.filter(r=>r.kind==='sent').length,delivered:j.filter(r=>r.kind==='delivered').length,
      logLines:readFileSync(join(state!,'server.log'),'utf8').split('\n').filter(Boolean).length}))
  } else if(command==='down') {
    const before=JSON.parse(readFileSync(arg,'utf8')), after=JSON.parse(readFileSync(arg+'.end','utf8'))
    const hasMissing=[before,after].some(row=>row.state==='missing')
    if(hasMissing) {
      // A missing row alone proves no successful pause. This scenario owns
      // the pause; its success marker is written only after AD returned 0.
      check(existsSync(arg+'.pause-succeeded')&&readFileSync(arg+'.pause-succeeded','utf8').trim()==='cscb_'+key,'DOWN missing row lacks successful own pause')
      const paused=JSON.parse(readFileSync(arg+'.before-pause','utf8'))
      check(paused.instance_id==='cscb_'+key&&paused.session_id,'DOWN pause lacks its native session')
      for(const field of ['session_id','started_at','launch_started_at','launch_token']) check(paused[field]===before[field],'native session or launch changed after pause')
    }
    for(const row of [before,after]) check(row.instance_id==='cscb_'+key&&(row.state==='ended'||(hasMissing&&row.state==='missing')),'DOWN interval has a live or wrong native row')
    check(before.session_id&&(before.state==='missing'||before.ended_at),'DOWN interval lacks the paused native session')
    for(const field of ['session_id','started_at','ended_at','launch_started_at','launch_token']) check(before[field]===after[field],'native launch changed during DOWN interval')
    const baseline=JSON.parse(readFileSync(arg+'.down-start','utf8'))
    const j=cumulativeJournal(), all=workloadItems(j), accepted=all.filter(r=>!baseline.accepted.includes(r.seq))
    check(baseline.accepted.every((seq:number)=>all.some(r=>r.seq===seq)),'DOWN interval lost baseline acceptance')
    check(accepted.length===Number(arg3),'DOWN interval acceptance count differs')
    for(const [source,count] of [['slack',10],['interject',2],['cron',1]] as const) check(accepted.filter(r=>r.source===source).length===count,'DOWN interval source count differs: '+source)
    check(j.filter(r=>r.kind==='sent').length===baseline.sent,'send recorded during DOWN interval')
    check(j.filter(r=>r.kind==='delivered').length===baseline.delivered,'delivery recorded during DOWN interval')
    const lines=readShimLog(shim!).split('\n').filter(Boolean), mark=Number(arg2)
    check(Number.isSafeInteger(mark)&&mark>=0&&mark<=lines.length,'invalid DOWN interval shim mark')
    const interval=lines.slice(mark).map(line=>{const f=line.split('\t');return {kind:f[0],pid:f[2],ppid:f[3],parent:f[4],words:shimWords(f[5]!)}})
    const verb=(words:string[])=>shimCommand(words).verb
    const calls=interval.filter(r=>r.kind==='call')
    check(!calls.some(r=>verb(r.words)==='send-keys'),'keys typed during DOWN interval')
    const launches=calls.filter(r=>['spawn','resume'].includes(verb(r.words)!))
    check(launches.length>0,'DOWN interval never exercised relaunch')
    for(const call of launches) {
      const index=interval.indexOf(call), next=interval.findIndex((r,i)=>i>index&&r.kind==='call'&&r.pid===call.pid)
      const effects=interval.slice(index+1,next<0?undefined:next)
      check(effects.some(f=>f.kind==='fault'&&f.pid===call.pid&&f.ppid===call.ppid&&f.parent===call.parent&&shimCommand(f.words).verb===verb(call.words)&&f.words[1]==='*'&&f.words[2]==='unknown-untyped'&&Number(f.words[3])>0),'unblocked native launch during DOWN interval')
    }
    const log=readFileSync(join(state!,'server.log'),'utf8').split('\n').filter(Boolean)
    check(log.length>=baseline.logLines,'DOWN interval lost diagnostic baseline')
    check(!log.slice(baseline.logLines).some(line=>line.includes('message-delivered:')&&line.includes('(key='+key+')')),'delivery logged during DOWN interval')
    console.log('recorded: DOWN interval '+JSON.stringify({accepted:accepted.length,slack:10,interject:2,cron:1,refused_launches:launches.length,successful_launches:0,sends:0,deliveries:0}))
  } else if(command==='no-send') {
    const row=arg2&&existsSync(arg2)?JSON.parse(readFileSync(arg2,'utf8')):undefined
    if(row?.busy_send!=='covered') {
      check(!calls().some(c=>c.at>=Number(arg)&&c.words.includes('send-keys')), 'keys typed during a hold')
    } else {
      check(row.instance_id==='cscb_'+key&&Number.isFinite(Number(arg)), 'covered hold lacks its own row or mark')
      const j=cumulativeJournal(),item=workloadItem(j,Number(arg3)),fixed=j.find(r=>r.kind==='fixed'&&r.seq===item.seq)
      check(Array.isArray(fixed?.parts)&&fixed.parts.length>0,'held item has no fixed parts')
      const own=personaTranscripts(key!,j,readFileSync(join(state!,'server.log'),'utf8').split('\n'),await entries())
        .filter(e=>e.value?.isSidechain!==true)
      check(!j.some(r=>r.kind==='delivered'&&r.seq===item.seq)
        &&!receiptTakes(own).some(e=>fixed.parts.includes(e.text)),
        'held item reached the agent during the permission hold')
      const sendCount=assertHeldCoveredSends(j,calls(),row.instance_id,item,fixed.parts,Number(arg),Infinity,
        await packedCoveredRepeatLimit(),expectedHeldSendMode(arg4),'keys typed during a hold')
      console.log('recorded: covered permission hold '+JSON.stringify({ordinal:Number(arg3),sends:sendCount,deliveries:0,takes:0}))
    }
  } else if(command==='held-after-decision') {
    const row=JSON.parse(readFileSync(arg3,'utf8'))
    check(row?.busy_send==='covered'&&row.instance_id==='cscb_'+key,'held-after-decision requires a covered row')
    const j=cumulativeJournal(),item=workloadItem(j,Number(arg)),fixed=j.find(r=>r.kind==='fixed'&&r.seq===item.seq)
    check(Array.isArray(fixed?.parts)&&fixed.parts.length>0,'held item has no fixed parts')
    const prefix='perm_allow_'+row.instance_id+'_'
    const pushed=jsonLines(arg2).filter(r=>r.event==='push'&&r.event_type==='block_actions'&&r.label===key!.replaceAll('_','')
      &&Array.isArray(r.actions)&&r.actions.length===1&&typeof r.actions[0]?.action_id==='string'&&r.actions[0].action_id.startsWith(prefix)).at(-1)
    const token=pushed?.actions[0].action_id.slice(prefix.length)
    const decisions=calls().filter(c=>pushed&&Number.isFinite(c.at)&&c.at>=Date.parse(pushed.ts)&&shimCommand(c.words).verb==='decide'
      &&callArgument(c,'--request-token')===token&&callArgument(c,'--decision')==='allow')
    check(typeof token==='string'&&token.length>0&&decisions.length===1,'held item lacks its Allow decision')
    const decision=decisions[0]!,mark=Number(arg4)
    check(arg4!==''&&Number.isFinite(mark)&&mark<=decision.at,'held closeout lacks its original hold mark')
    const own=personaTranscripts(key!,j,readFileSync(join(state!,'server.log'),'utf8').split('\n'),await entries())
      .filter(e=>e.value?.isSidechain!==true),nativeTakes=receiptTakes(own)
    check(!nativeTakes.some(e=>fixed.parts.includes(e.text)&&(!Number.isFinite(e.at)||e.at<=decision.at)),
      'held item reached the agent during the permission hold')
    const completions=fixed.parts.map((_:string,index:number)=>{
      const delivered=j.filter(r=>r.kind==='delivered'&&r.seq===item.seq&&r.part===index+1)
      check(delivered.length===1&&Number.isFinite(delivered[0].at)&&delivered[0].at>decision.at,
        'held item has no unique durable completion after decision')
      return delivered[0]
    })
    assertHeldCoveredSends(j,calls(),row.instance_id,item,fixed.parts,mark,decision.at,
      await packedCoveredRepeatLimit(),expectedHeldSendMode(arg5),'held item reached the agent during the permission hold')
    for(const [index,text] of fixed.parts.entries()) {
      const takes=nativeTakes.filter(e=>e.kind==='covered-take-in'&&e.text===text&&durableCoveredReceipt(j,key!,completions[index],e))
      check(takes.length===1&&Number.isFinite(takes[0]!.at)&&takes[0]!.at>decision.at,'held item lacks an exact covered take-in after decision')
    }
    console.log('recorded: held item delivered and taken in after permission decision '+JSON.stringify({ordinal:Number(arg)}))
  } else if(command==='open') {
    const j=cumulativeJournal(),seq=workloadItem(j,Number(arg)).seq,f=j.find(r=>r.seq===seq&&r.kind==='fixed')
    check(f?.parts?.some((_:unknown,n:number)=>!j.some(r=>r.seq===seq&&r.kind==='delivered'&&r.part===n+1)),'expected head is already complete')
  } else if(command==='no-enter-fault') {
    check(readShimLog(shim!).split('\n').filter(l=>l.startsWith('fault\t')&&shimWords(l.split('\t')[5]!)[1]==='no_enter').length>=Number(arg),'text fault not yet applied')
  } else if(command==='enter-fault') {
    check(readShimLog(shim!).split('\n').filter(l=>l.startsWith('fault\t')&&shimWords(l.split('\t')[5]!)[1]==='key=Enter').length>=Number(arg),'Enter fault not yet applied')
  } else if(command==='covered-send-fault') {
    assertCoveredSendFault(cumulativeJournal(),calls(),faultsSince(arg),'cscb_'+key,arg2||'unknown-typed')
  } else if(command==='covered-call-finished'||command==='covered-pre-kill-intake') {
    const path=shim+'.results', results=existsSync(path)?coveredCallResults(readFileSync(path,'utf8')):[]
    const proof=assertCoveredFaultBoundary(cumulativeJournal(),calls(),faultsSince(arg),'cscb_'+key,results,
      command==='covered-pre-kill-intake'?await entries():undefined)
    const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    const nativeId=(v:unknown)=>typeof v==='string'&&uuid.test(v)?v:'<withheld>'
    console.log('recorded: '+command+' '+JSON.stringify({...proof, caller_uuid:nativeId(proof.caller_uuid),
      delivery_request_id:typeof proof.delivery_request_id==='string'
        && /^cscb\/[a-z0-9_]{1,49}\/(?:[0-9a-f-]{36}|[0-9a-f]{64})\/[1-9][0-9]*(?:\/retry-[1-9][0-9]*)?$/.test(proof.delivery_request_id)
        ?proof.delivery_request_id:'<withheld>',
      ...('session_id' in proof?{session_id:nativeId(proof.session_id),uuid:nativeId(proof.uuid)}:{})}))
  } else if(command==='covered-refusal-fault') {
    const f=faultsSince(arg).filter(f=>f.words[2]==='cant-send=held_count')
    check(f.length>=Number(arg2),'covered refusal fault not yet consumed')
    for(const fault of f) assertCoveredSendFault(cumulativeJournal(),calls(),[fault],'cscb_'+key,'cant-send=held_count')
  } else if(command==='covered-crash-proof') {
    const result=await confirmReceipts(2)
    assertOneCoveredSend(cumulativeJournal(),calls(),faultsSince(arg),'cscb_'+key,Number(arg2))
    check(result.duplicates===0,'covered crash produced duplicate take-ins')
    console.log('recorded: covered crash recovered by post-restart lookup, same-pair sends, one delivery and no duplicates')
  } else if(command==='covered-refusal-proof'||command==='covered-reset-proof') {
    const count=Number(arg),result=await confirmReceipts(count),j=cumulativeJournal(),seq=workloadItem(j,count).seq
    const contracts=await packedCoveredProofContracts()
    assertCoveredRefusals(j,calls(),faultsSince(arg2),'cscb_'+key,seq,command==='covered-reset-proof'?1:Number(arg3),contracts)
    if(command==='covered-reset-proof') assertCoveredReset(j,firstWaiting(),seq,key!,Number(arg3),contracts)
    check(result.duplicates===0,'covered refusal produced duplicate take-ins')
    console.log('recorded: '+command+' fresh retry intents, exact receipt FIFO, no duplicates')
  } else if(command==='covered-hold-window') {
    assertCoveredHoldWindow(calls(),'cscb_'+key,Number(arg),Number(arg2))
    console.log('recorded: no covered pause or resume inside delivery hold')
  } else if(command==='covered-unknown-recovery-proof') {
    const count=Number(arg);check(Number.isSafeInteger(count)&&count>0,'covered recovery needs a positive head ordinal')
    const result=await confirmReceipts(count+1), j=cumulativeJournal()
    assertCoveredUnknownRecovery(j,calls(),faultsSince(arg2),'cscb_'+key,workloadItem(j,count).seq,
      jsonLines(arg3),key!,await packedCoveredProofContracts(),workloadItem(j,count+1).seq,readFileSync(join(state!,'server.log'),'utf8'))
    check(result.duplicates===0,'covered unknown recovery produced duplicate take-ins')
    console.log('recorded: covered unknown recovered by same-pair repeat after lookup, one delivery, no blocked notice or duplicates, follow-up FIFO complete')
  } else if(command==='covered-lost-reply-proof') {
    const count=Number(arg);check(Number.isSafeInteger(count)&&count>0,'covered proof needs a positive original count')
    const result=await confirmReceipts(count)
    assertCoveredLostReply(cumulativeJournal(),calls(),faultsSince(arg2),'cscb_'+key)
    check(result.duplicates===0,'covered lost reply produced duplicate take-ins')
    console.log('recorded: covered lost reply recovered by lookup, no resend or duplicates, exact receipt FIFO complete')
  } else if(command==='fault') {
    check(readShimLog(shim!).split('\n').filter(l=>l.startsWith('fault\t')&&shimWords(l.split('\t')[5]!)[2]===arg).length>=Number(arg2||1), 'fault not yet consumed')
  } else if(command==='fidelity-shapes') {
    const j=cumulativeJournal();for(const [ordinal,bytes] of [[9,850],[10,1400],[11,1900]] as const) {
      const seq=workloadItem(j,ordinal).seq
      const f=j.find(r=>r.kind==='fixed'&&r.seq===seq);check(f?.parts?.length===1&&Buffer.byteLength(f.parts[0])===bytes,'single-part native fidelity size differs')
    }
  } else if(command==='fidelity-attributes') {
    const j=cumulativeJournal()
    for(const [ordinal,attribute,expected] of [[20,'user','Dom &#8206;Moorman'],
      [21,'attachments','Re&#769;sume&#769;.pdf (application/pdf, 123 bytes)']] as const) {
      const item=workloadItem(j,ordinal), fixed=j.find(r=>r.kind==='fixed'&&r.seq===item.seq)
      check(fixed?.parts?.length>0,'attribute fidelity input has no fixed parts')
      for(const part of fixed.parts) {
        check(part.includes(attribute+'="'+expected+'"'),'native attribute fidelity value differs')
        check(!/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2028\u2029]/u.test(part)&&part.normalize('NFC')===part,
          'native attribute fidelity part is rewrite-unstable')
      }
    }
    console.log('recorded: native attribute values confirmed: display name and NFD attachment')
  } else if(command==='unknown-proof') {
    await confirmReceipts()
    const faults=readShimLog(shim!).split('\n').filter(l=>l.startsWith('fault\t')).map(l=>{const f=l.split('\t');return {at:Number(f[1])*1000,words:shimWords(f[5]!)}})
    const f=faults.find(f=>f.words[2]===arg);check(f,'unknown fault was not applied')
    assertUnknownKeyRecovery(calls(),f,'cscb_'+key)
    console.log('recorded: unknown outcome confirmed by exact receipt after guarded recovery '+arg)
  } else if(command==='reset-spacing') {
    await confirmReceipts()
    const faults=readShimLog(shim!).split('\n').filter(l=>l.startsWith('fault\t')).map(l=>{const f=l.split('\t');return {at:Number(f[1])*1000,pid:f[2],words:shimWords(f[5]!)}})
    const waiting=readFileSync(join(state!,'server.log'),'utf8').split('\n').flatMap(line=>{
      const marker='delivery-launch-first-waiting: ', index=line.indexOf(marker)
      return index < 0 ? [] : [JSON.parse(line.slice(index+marker.length))]
    })
    const j=cumulativeJournal(), seq=workloadItem(j,Number(arg)).seq
    const proof=assertResetKeyRecovery(j,calls(),faults,waiting,seq,'cscb_'+key)
    console.log('recorded: restart reset guarded recovery '+JSON.stringify(proof))
  } else if(command==='key-proof') {
    // Keep first for every arg2 (enter, retype, spacing): only retype is unit-sliced.
    await confirmReceipts()
    const j=cumulativeJournal(), seq=workloadItem(j,Number(arg)).seq, s=j.filter(r=>r.kind==='sent'&&r.seq===seq)
    const text=s.filter(r=>r.send_kind!=='enter')
    if(arg2==='enter') {
      const faults=readShimLog(shim!).split('\n').filter(l=>l.startsWith('fault\t')).map(l=>{const f=l.split('\t');return {at:Number(f[1])*1000,pid:f[2],words:shimWords(f[5]!)}})
      assertSwallowedEnterRecovery(j,calls(),faults,seq,'cscb_'+key)
    }
    if(arg2==='retype') check(text.length>=2, 'missed text was not retyped')
    if(arg2==='spacing') {
      check(text.length>=4, 'three swallowed texts did not produce three retypes')
      for(let i=1;i<4;i++) check(text[i].at-text[i-1].at >= [10000,30000,60000][i-1]!, 'retype spacing below growing backoff')
      check(j.filter(r=>r.kind==='noticed'&&r.seq===seq).length===1, 'not-taken-in notice not once')
    }
    console.log('recorded: key proof '+JSON.stringify({ordinal:Number(arg),seq,sends:s.map(r=>({kind:r.send_kind,at:r.at}))}))
  } else if(command==='cron') {
    const a=cumulativeJournal().filter(r=>r.kind==='accepted'&&r.source==='cron'&&!r.compact)
    check(a.length===Number(arg), 'cron fire count differs')
    check(a.every((r,i)=>r.ts&&(!i||Number(r.ts)>Number(a[i-1].ts))), 'cron fire timestamps missing or unordered')
    console.log('recorded: cron fires '+JSON.stringify(a.map(r=>({seq:r.seq,ts:r.ts,received_at:r.received_at}))))
  } else if(command==='fault-at') {
    const f=readShimLog(shim!).split('\n').filter(l=>l.startsWith('fault\t')&&shimWords(l.split('\t')[5]!)[2]===arg).at(-1);check(f,'fault not found');console.log(Number(f.split('\t')[1])*1000)
  } else if(command==='reconnect-proof') {
    const j=cumulativeJournal(),target=workloadItem(j,Number(arg))
    const fixed=j.find(r=>r.kind==='fixed'&&r.seq===target?.seq);check(fixed,'reconnect target not fixed')
    // arg3, given only by the gate-held case, is its hold start (see assertReconnectProof).
    const hold=arg3===''?undefined:Number(arg3)
    const ownCalls = calls(), submitted=j.find(r=>r.kind==='submitted'&&r.seq===target.seq&&r.part===1)
    if(submitted) check(ownCalls.some(c=>callArgument(c,'--instance-id')==='cscb_'+key&&callArgument(c,'--caller-uuid')===submitted.caller_uuid&&callArgument(c,'--delivery-request-id')===submitted.delivery_request_id&&callArgument(c,'--text')===fixed.parts?.[0]),'covered reconnect send lacks matching durable intent')
    const proof=assertReconnectProof(fixed.parts?.[0],ownCalls,readFileSync(join(state!,'server.log'),'utf8').split('\n'),key!,Number(arg2),hold)
    const inHold=hold===undefined?'':', none typed inside the hold from '+arg3
    console.log(proof.path==='covered'?'recorded: covered MCP reconnect precedes item '+arg+' after hold '+arg2+inHold:proof.path==='typed'?'recorded: MCP reconnect precedes item '+arg+' after hold '+arg2+inHold
      :'recorded: native MCP session reconnect precedes item '+arg+' after hold '+arg2+inHold+'; no CSCB reconnect in the window')
  } else if(command==='reconnects') {
    // 4 typed variants; 3 only when the gate-held case proved the native path
    // (cases 1, 2 and 5 each proved their own typed reconnect in disjoint windows).
    const want=arg===''?4:Number(arg);check(want===4||want===3,'invalid reconnect variant count')
    if(arg2==='covered') check(coveredReconnectPairs(calls(),'cscb_'+key).length>=want,'not all covered MCP reconnect variants completed')
    else check(calls().filter(isTypedReconnect).length>=want,'not all MCP reconnect variants typed')
  } else if(command==='socket-tickets'||command==='socket-reopened') {
    // arg: the Slack stub's record file; arg2: the persona label;
    // socket-reopened's arg3: socket-tickets' JSON output after the stop.
    check(arg!==''&&arg2!=='','socket query needs a record file and a label')
    const records=stubSocketRecords(readFileSync(arg,'utf8'))
    if(command==='socket-tickets') console.log(JSON.stringify(socketTickets(records,arg2)))
    else {
      let before:unknown;try{before=JSON.parse(arg3)}catch{before=undefined}
      check(Array.isArray(before),'invalid socket baseline')
      check(hasNewOpenSocket(records,arg2,before as string[]),'restarted server has no new open Slack socket')
    }
  } else if(command==='no-shell') {
    check(!(await entries()).some(e=>e.value?.type==='user'&&JSON.stringify(e.value.message?.content).includes('<bash-input>')), 'body entered native bash-input mode')
  } else if(command==='active-tool'||command==='busy-proof'||command==='busy-proof-wait') {
    const adapters=await packedReceiptAdapters(), all=await entries(), j=cumulativeJournal()
    const own=personaTranscripts(key!,j,readFileSync(join(state!,'server.log'),'utf8').split('\n'),all)
      .filter(e=>e.value?.isSidechain!==true)
    const results=(id:string,path:string)=>own.filter(e=>e.path===path&&e.value?.type==='user'&&Array.isArray(e.value.message?.content)
      &&e.value.message.content.some((b:any)=>b.type==='tool_result'&&b.tool_use_id===id))
    if(command==='active-tool') {
      if(own.some(e=>blocks(e).some((b:any)=>b.type==='tool_use'&&b.name==='Bash'&&b.input?.command===arg&&b.input.run_in_background===true)))
        throw new BackgroundSleep('agent ran the requested sleep in the background')
      const uses=own.flatMap(e=>blocks(e).filter((b:any)=>b.type==='tool_use'&&b.name==='Bash'&&b.input?.command===arg&&typeof b.id==='string')
        .map((b:any)=>({entry:e,id:b.id}))).filter(u=>results(u.id,u.entry.path).length===0)
      check(uses.length===1,'named Bash tool is not uniquely active')
      const {entry:e,id}=uses[0]!, observed_at=Date.now()
      check(Number.isFinite(e.at)&&e.at<=observed_at&&typeof e.value?.uuid==='string','active tool has no reliable timestamp/identity')
      writeFileSync(arg2,JSON.stringify({path:e.path,uuid:e.value.uuid,offset:e.offset,id,at:e.at,observed_at,command:arg}))
      console.log('recorded: active tool '+JSON.stringify({id,at:e.at,observed_at}))
    } else {
      let latestAll=all, proofSeq=Number(arg2)
      const prove=(snapshot:BusyProofSnapshot)=>{
        const seq=workloadItem(snapshot.journal,Number(arg2)).seq
        proofSeq=seq
        const timing=snapshot.selected.busy_send_timing
        if(timing!==undefined){
          const intent=snapshot.journal.find(r=>r.kind==='submitted'&&r.seq===seq&&r.part===1)
          const sends=shimSends(readShimLog(shim!)).filter(c=>shimCommand(c.words).verb==='send-keys'
            &&callArgument(c,'--caller-uuid')===intent?.caller_uuid&&callArgument(c,'--delivery-request-id')===intent?.delivery_request_id)
          check(sends.length>0&&sends.every(c=>callArgument(c,'--send-mode')===(timing==='after_turn'?'wait_turn':'steer_turn')), 'busy timing send mode differs from launched choice')
        }
        return assertBusyProof(snapshot,seq,
        ()=>auditReceipts({stateDir:state!,key:key!,shimLog:shim!,transcripts:transcriptFiles(root!),expectedCount:Number(arg2),...receiptAuditMode()},latestAll,adapters),
        adapters.receiptTextMatches)
      }
      const initial={selected:JSON.parse(readFileSync(arg,'utf8')),journal:j,own}
      let first=true
      const read=async()=>{
        if(first){first=false;return initial}
        latestAll=await entries()
        const journal=cumulativeJournal()
        return {selected:initial.selected,journal,own:personaTranscripts(key!,journal,
          readFileSync(join(state!,'server.log'),'utf8').split('\n'),latestAll).filter(e=>e.value?.isSidechain!==true)}
      }
      const result=command==='busy-proof-wait'
        ? await pollBusyProof(read,prove,(snapshot,timing,error)=>emitBusyProofFailure(snapshot,proofSeq,timing,error))
        : prove(initial)
      console.log('recorded: busy take-in '+JSON.stringify(result))
    }
  } else if(command==='permission'||command==='subagent-permission') {
    const prompts=jsonLines(arg).filter(r=>r.event==='api'&&r.method==='chat.postMessage'&&r.text?.startsWith('🤖🛠️ permission request:'))
    check(prompts.length>=(command==='permission'?1:2),'permission relay has not posted the request')
    const needle=command==='permission'?'permission-probe':'subagent-deny-probe'
    check((await entries()).some(e=>blocks(e).some((b:any)=>b.type==='tool_use'&&b.input?.command?.includes(needle))), 'requested permission tool not observed')
  } else if(command==='permission-held') {
    const prompt=jsonLines(arg).find(r=>r.event==='api'&&r.method==='chat.postMessage'&&r.text?.startsWith('🤖🛠️ permission request:'))
    check(prompt&&Date.now()-Date.parse(prompt.ts)>=4000,'permission hold has not exceeded the lowered stuck interval')
  } else if(command==='relay-action') {
    const candidates=jsonLines(arg).filter(r=>r.event==='api'&&r.method==='chat.postMessage'&&r.label===key!.replaceAll('_','')&&r.response_ts&&Array.isArray(r.blocks))
    let selected:any, action:any
    for(const post of candidates)for(const block of post.blocks)for(const button of block.elements??[]) {
      if(button.type==='button'&&button.text?.text?.toLowerCase()===arg2) {
        selected=post;action={type:'button',action_id:button.action_id,...(block.block_id?{block_id:block.block_id}:{}),...(button.value!==undefined?{value:button.value}:{})}
      }
    }
    check(selected&&action,'actual relay button not posted')
    console.log(JSON.stringify({label:selected.label,interactive:{type:'block_actions',user:{id:arg3},channel:{id:selected.channel},message:{ts:selected.response_ts},actions:[action]}}))
  } else if(command==='relay-decision') {
    const p=jsonLines(arg).filter(r=>r.event==='push'&&r.event_type==='block_actions').at(-1)
    check(p,'relay action was not sent')
    check(calls().some(c=>c.at>=Date.parse(p.ts)&&c.words.includes('decide')&&c.words[c.words.indexOf('--decision')+1]===arg2),'CSCB did not decide the relayed permission action')
    console.log('recorded: permission '+arg2+' flowed through CSCB relay')
  } else if(command==='deny-token') {
    let click:unknown;try{click=JSON.parse(readFileSync(arg,'utf8'))}catch{click=undefined}
    console.log(denyClickToken(click,'cscb_'+key))
  } else if(command==='denial-eligible') {
    // arg: the Deny click (not yet sent); arg2: get-permission for its token, read now.
    let click:unknown;try{click=JSON.parse(readFileSync(arg,'utf8'))}catch{click=undefined}
    let request:unknown;try{request=JSON.parse(readFileSync(arg2,'utf8'))}catch{throw new Error('subagent request read could not be read')}
    console.log('recorded: subagent denial eligible for turn-end proof '+JSON.stringify(assertDenialEligible(denyClickToken(click,'cscb_'+key),request,Date.now())))
  } else if(command==='subagent-proven-gone') {
    // arg: the Deny click; arg2: get-permission for its token; arg3: get for the row, read after.
    const read=(path:string)=>{try{return JSON.parse(readFileSync(path,'utf8'))}catch{throw new Error('subagent proof AD reads could not be read')}}
    let click:unknown;try{click=JSON.parse(readFileSync(arg,'utf8'))}catch{click=undefined}
    const token=denyClickToken(click,'cscb_'+key)
    const proof=assertSubagentProvenGone(token,read(arg2),read(arg3),'cscb_'+key)
    console.log('recorded: denied subagent request proven gone at turn end '+JSON.stringify(proof))
  } else if(command==='no-stuck') {
    // Both checks enforce SR-16. The second also keeps the exact Deny/AD closeout proof.
    let deniedDialog: { requestedAt: string; provenGoneAt: string } | undefined
    if(arg!==''||arg2!==''||arg3!=='') {
      const [click,request,row]=[arg,arg2,arg3].map(path=>JSON.parse(readFileSync(path,'utf8')))
      const proof=assertSubagentProvenGone(denyClickToken(click,'cscb_'+key),request,row,'cscb_'+key)
      deniedDialog={requestedAt:request.requested_at,provenGoneAt:proof.proven_gone_at}
    }
    const {DELIVERY_STUCK_AFTER_MS}=await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'),'src/delivery-constants.ts'))
    const configPath=join(state!,'config.json')
    const override=existsSync(configPath)?JSON.parse(readFileSync(configPath,'utf8')).test_timer_overrides?.delivery_stuck_after_ms:undefined
    const threshold=override??DELIVERY_STUCK_AFTER_MS
    check(Number.isSafeInteger(threshold)&&threshold>0,'invalid Delivery stuck threshold')
    const records=existsSync(join(state!,'queue',`${key}.jsonl`))?cumulativeJournal():[]
    assertNoStuck(readFileSync(join(state!,'server.log'),'utf8'),key!,threshold,records,deniedDialog)
  } else if(command==='mention-body') {
    const j=cumulativeJournal(), a=j.filter(r=>r.kind==='accepted'&&!r.compact), m=a.find(r=>r.text.includes('<!here>'))
    check(m,'mention not stored');const f=j.find(r=>r.kind==='fixed'&&r.seq===m.seq)
    check(f?.parts.join('').includes(`<@${arg}> <!here> &lt;b&gt; <https://example.com|link>`),'mention body lost another mention, here or markup')
  } else if(command==='covered-lifecycle') {
    const { AGENT_DELIVERY_TEMPLATE_NAMES } = await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'), 'src/agent-director-client.ts'))
    const before = JSON.parse(readFileSync(arg, 'utf8')), after = JSON.parse(readFileSync(arg2, 'utf8'))
    if (before.fixture_wedged === true) before.fixture_wedge_evidence = coveredWedgeEvidence(readFileSync(join(state!, 'server.log'), 'utf8'), key!, before.fixture_observed_at_ms)
    const proof = assertCoveredLifecycle(before, after, calls(), jsonLines(arg3), 'cscb_'+key, AGENT_DELIVERY_TEMPLATE_NAMES)
    check(existsSync(after.jsonl_path), 'covered reconnect transcript missing')
    console.log('recorded: covered lifecycle '+JSON.stringify(proof))
  } else if(command==='delivery-launch' || command==='delivery-resume') {
    const { AGENT_DELIVERY_TEMPLATE_NAMES } = await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'), 'src/agent-director-client.ts'))
    const before = JSON.parse(readFileSync(arg, 'utf8'))
    const after = command === 'delivery-resume' ? JSON.parse(readFileSync(arg2, 'utf8')) : before
    const delivery = command === 'delivery-resume' ? arg3 : arg2
    const timing = (command === 'delivery-resume' ? arg5 : arg3) || undefined
    const launch = command === 'delivery-resume'
      ? assertDeliveryResume(before, after, calls(), 'cscb_'+key, delivery, AGENT_DELIVERY_TEMPLATE_NAMES, readFileSync(join(state!,'server.log'),'utf8'), arg4 || 'server-start', timing)
      : assertDeliveryLaunch(after, calls(), 'cscb_'+key, delivery, AGENT_DELIVERY_TEMPLATE_NAMES, timing)
    if (command === 'delivery-resume') check(typeof after.jsonl_path === 'string' && existsSync(after.jsonl_path), 'native resume transcript missing')
    console.log('recorded: delivery lifecycle '+JSON.stringify({phase:command,delivery,timing,instance_id:after.instance_id,
      session_id:after.session_id,busy_send:after.busy_send,verb:shimCommand(launch.words).verb,at:launch.at}))
  } else if(command==='resume-seed') {
    const initial = JSON.parse(readFileSync(arg,'utf8')), row = JSON.parse(readFileSync(arg2,'utf8'))
    assertCompletedResumeSeed(initial, row, await entries(), 'cscb_'+key, arg3)
    check(existsSync(row.jsonl_path), 'native setup transcript missing')
    console.log('recorded: unlabelled setup turn completed before resume')
  } else if(command==='covered-answer') {
    await confirmReceipts()
    const row=JSON.parse(readFileSync(arg2,'utf8')), j=cumulativeJournal(), item=workloadItem(j,Number(arg))
    check(row.instance_id==='cscb_'+key && row.busy_send==='covered' && row.session_id
      && typeof row.jsonl_path==='string' && existsSync(row.jsonl_path), 'answer is not covered or lacks its transcript')
    const fixed=j.find(r=>r.kind==='fixed'&&r.seq===item.seq), all=await entries()
    check(fixed?.parts?.length>0,'covered answer has no fixed parts')
    for (const [index,text] of fixed.parts.entries()) {
      const delivered=j.filter(r=>r.kind==='delivered'&&r.seq===item.seq&&r.part===index+1)
      check(delivered.length===1,'covered answer has no unique durable completion')
      const takes=receiptTakes(all).filter(e=>e.kind==='covered-take-in'&&e.text===text&&e.path===row.jsonl_path&&e.value.sessionId===row.session_id
        && durableCoveredReceipt(j,key!,delivered[0],e))
      check(takes.length===1,'covered answer lacks bound native take-in and AD delivery receipt')
      const take=takes[0]!, intent=j.find(r=>r.kind==='submitted'&&r.seq===item.seq&&r.part===index+1
        &&r.delivery_request_id===delivered[0].receipt.uuid&&r.session_id===row.session_id)
      check(intent && calls().some(c=>shimCommand(c.words).verb==='send-keys'&&callArgument(c,'--instance-id')===row.instance_id
        &&['steer_turn', 'wait_turn'].includes(callArgument(c, '--send-mode') ?? '')&&callArgument(c,'--caller-uuid')===intent.caller_uuid
        &&callArgument(c,'--delivery-request-id')===intent.delivery_request_id), 'covered answer has no identity-bound Busy Send call')
      check(all.some(e=>e.path===take.path&&e.offset>take.offset&&e.at>=take.at&&e.value.type==='assistant'
        &&e.value.sessionId===row.session_id&&e.value.isSidechain!==true&&!e.value.isApiErrorMessage&&['end_turn','stop_sequence'].includes(e.value.message?.stop_reason)
        &&blocks(e).some(b=>b.type==='text'&&typeof b.text==='string'&&b.text.trim().length>0)), 'covered native answer not complete')
    }
    console.log('recorded: covered native completed answer '+JSON.stringify({ordinal:Number(arg),session_id:row.session_id}))
  } else if(command==='same-conversation-resume') {
    const [before,after] = [arg,arg2].map(path => JSON.parse(readFileSync(path,'utf8')))
    check(before?.instance_id==='cscb_'+key && after?.instance_id===before.instance_id, 'resume has the wrong AD instance')
    check(typeof before.session_id==='string' && before.session_id.trim().length>0 && after.session_id===before.session_id,
      'resume did not preserve the native conversation')
    console.log('recorded: same native conversation resumed')
  } else if(command==='reply-permission-resume') {
    const { REPLY_TOOL_ALLOW_RULE } = await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'),'src/agent-director-template.ts'))
    const [before,after] = [arg,arg2].map(path => {
      try { return JSON.parse(readFileSync(path,'utf8')) }
      catch { throw new Error('reply permission resume AD rows could not be read') }
    })
    assertSameConversationReplyPermission(before,after,'cscb_'+key,REPLY_TOOL_ALLOW_RULE)
    console.log('recorded: same native session resumed with exact reply permission pair')
  } else if(command==='launches') {
    const launch=calls().filter(c=>c.words.includes('spawn')||c.words.includes('resume'))
    check(launch.some(c=>c.words.includes('spawn')), 'no fresh launch')
    check(!launch.some(c=>c.words.some(w=>/--[a-z-]*channels\b/.test(w))), 'channel launch flag')
    if(arg==='resume') check(launch.some(c=>c.words.includes('resume')), 'resume never exercised')
    const templates=calls().filter(c=>c.words.includes('make-template'))
    check(templates.length>0,'no recorded template')
    const all=templates.map(c=>c.words.join(' ')).join('\n')
    for(const expected of ['DISABLE_AUTOUPDATER','CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY','CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION']) check(all.includes(expected)||launch.some(c=>c.words.some(w=>w.includes(expected))), 'missing launch disable setting '+expected)
    console.log('recorded: launches '+JSON.stringify(launch.map(c=>({at:c.at,verb:c.words.includes('resume')?'resume':'spawn'}))))
  } else if(command==='memory-allow') {
    // shim: one leg's CSCB-parented calls; arg: this persona's Memory-Read Rule,
    // arg2: its config directory, arg3: another persona's rule, arg4: spawn or resume.
    const { REPLY_TOOL_ALLOW_RULE } = await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'),'src/agent-director-template.ts'))
    const { CLAUDE_PROFILE, CODEX_PROFILE } = await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'),'src/agent-profiles.ts'))
    const shown=assertMemoryLaunchAllow(calls(),{key:key!,rule:arg,configDir:arg2,otherRule:arg3,replyRule:REPLY_TOOL_ALLOW_RULE,kind:arg4,
      claudeProfile:CLAUDE_PROFILE,codexProfile:CODEX_PROFILE})
    console.log('recorded: memory launch allow '+JSON.stringify({key,kind:arg4,template_allow:[REPLY_TOOL_ALLOW_RULE],...(arg4==='spawn'?{spawn_allow:[arg]}:{}),...shown}))
  } else if(command==='memory-own'||command==='memory-denied'||command==='memory-attempted') {
    // memory-attempted takes note and mark; the others note, nonce and mark.
    const outcome=command==='memory-own'?'own':command==='memory-denied'?'denied':'attempted'
    const all=await entries(), log=readFileSync(join(state!,'server.log'),'utf8').split('\n')
    const own=personaTranscripts(key!,cumulativeJournal(),log,all)
    const shown=assertMemoryRead(own,all,outcome,arg,outcome==='attempted'?'':arg2,Number(outcome==='attempted'?arg2:arg3))
    if(outcome==='own') console.log('recorded: memory own-note read '+JSON.stringify({key,...shown}))
    if(outcome==='denied') console.log('recorded: memory other-note read denied '+JSON.stringify({key,...shown,entries:all.length}))
  } else if(command==='first-launch') {
    const { personaKey } = await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'), 'src/persona-identity.ts'))
    const config=JSON.parse(readFileSync(join(state!,'config.json'),'utf8'))
    const delivery=config.personas.find((p:any)=>personaKey(p.name)===key)?.agent_delivery
    check(delivery==='typed'||delivery==='busy_send','fresh launch has no configured delivery mode')
    if(delivery==='busy_send') {
      const start=Number(arg), j=cumulativeJournal()
      const item=j.find(r=>r.kind==='accepted'&&!r.compact&&r.received_at>=start)
      const fixed=j.find(r=>r.kind==='fixed'&&r.seq===item?.seq)
      check(fixed?.parts?.length===1,'fresh launch has no single fixed message')
      const intents=j.filter(r=>r.kind==='submitted'&&r.seq===item.seq&&r.part===1&&r.at>=start)
      check(intents.length>0,'fresh launch has no durable Busy Send submission')
      const completed=j.filter(r=>r.kind==='delivered'&&r.seq===item.seq&&r.part===1
        &&r.receipt?.path==='agent-director:get-delivery'&&typeof r.receipt.uuid==='string')
      check(completed.length===1,'fresh launch has no matching Busy Send completion')
      const intent=intents.find(r=>r.delivery_request_id===completed[0].receipt.uuid)
      check(intent,'fresh launch has no durable Busy Send submission for its completion')
      const refused=(prior:any,index:number)=>j.some((r:any,i:number)=>r.kind==='refused'&&r.seq===item.seq
        &&r.attempt===prior.attempt&&(r.part===undefined||r.part===prior.part)&&i>index&&i<j.indexOf(intent))
      check(intents.every(prior=>prior===intent||refused(prior,j.indexOf(prior))),
        'fresh launch has an unrefused orphan Busy Send intent')
      check(!j.some(r=>r.kind==='refused'&&r.seq===item.seq&&r.attempt===intent.attempt
        &&(r.part===undefined||r.part===intent.part)),'fresh launch completed a refused Busy Send intent')
      check(intent.instance_id==='cscb_'+key && typeof intent.session_id==='string'&&intent.session_id.length>0
        && typeof intent.caller_uuid==='string'&&intent.caller_uuid.length>0
        && typeof intent.delivery_request_id==='string'&&intent.delivery_request_id.length>0
        && calls().some(c=>c.at>=start&&shimCommand(c.words).verb==='send-keys'
          &&callArgument(c,'--instance-id')===intent.instance_id&&['steer_turn', 'wait_turn'].includes(callArgument(c, '--send-mode') ?? '')
          &&callArgument(c,'--caller-uuid')===intent.caller_uuid&&callArgument(c,'--delivery-request-id')===intent.delivery_request_id
          &&callArgument(c,'--text')===fixed.parts[0]),'fresh launch has no identity-bound Busy Send call')
      console.log('recorded: fresh-launch Busy Send '+JSON.stringify({submissions:intents.length}))
    } else {
      const c=calls(), start=Number(arg), s=c.filter(c=>c.at>=start&&c.words.includes('send-keys')&&c.words.includes('cscb_'+key))
      const text=s.filter(c=>c.words.includes('--no-enter')&&c.words.includes('--text'))
      const enter=s.filter(c=>c.words.includes('--key')&&c.words.includes('Enter'))
      check(text.length>=1&&enter.length>=1,'fresh launch has no text/Enter attempt')
      const j=cumulativeJournal(), item=j.find(r=>r.kind==='accepted'&&!r.compact&&r.received_at>=start), fixed=j.find(r=>r.kind==='fixed'&&r.seq===item?.seq)
      check(fixed?.parts?.length===1&&text.every(t=>t.words[t.words.indexOf('--text')+1]===fixed.parts[0]),'fresh launch text does not match its first message')
      check(!j.some(r=>r.kind==='sent'&&r.seq===item.seq&&r.send_kind==='enter'),'fresh launch needed an Enter-only recovery')
      const waiting=assertFirstLaunchWaiting(firstWaiting(),j.filter(r=>r.kind==='sent'&&r.seq===item.seq),key!,start,text[0]!.at)
      let pending:typeof text[number]|undefined
      const pauses:number[]=[]
      for(const send of s) {
        if(text.includes(send)) pending=send
        if(enter.includes(send)) {
          check(pending,'fresh launch needed an Enter-only retry')
          check(send.at-pending.at>=500,'text/Enter pause shorter than 0.5 seconds')
          pauses.push(send.at-pending.at);pending=undefined
        }
      }
      console.log('recorded: fresh-launch timing '+JSON.stringify({after_waiting_ms:text[0]!.at-waiting.at,enter_ms:pauses,text_attempts:text.length,duplicate_text_attempts:text.length-1}))
    }
  } else if(command==='posts') {
    const wanted=JSON.parse(readFileSync(arg2,'utf8'))
    assertReplyPosts(jsonLines(arg),wanted,arg3||undefined)
  } else if(command==='receipts') {
    // transcript-receipts audit's check and recorded line, as a delivery
    // wait's -- assertion: it exits 75 while receipts are pending.
    const count=Number(arg);check(Number.isSafeInteger(count)&&count>0,'receipts needs a positive original count')
    const result=await confirmReceipts(count)
    console.log(receiptsRecord(result,result.transcripts))
  } else if(command==='at-least-one-duplicate') {
    check((await confirmReceipts()).duplicates>=1,'intended duplicate was not observed')
  } else if(command==='corpus-wrapper') {
    const corpus=JSON.parse(readFileSync(arg,'utf8')), j=cumulativeJournal(), items=workloadItems(j)
    for(const [i,row] of corpus.entries()) {
      const accepted=items[i],fixed=j.find(r=>r.kind==='fixed'&&r.seq===accepted?.seq)
      check(accepted?.channel===row.msg.chat_id&&accepted.ts===row.msg.ts,'corpus input identity changed')
      check(fixed?.parts?.length===1&&fixed.parts[0]===row.typed,'production wrapper differs for '+row.name)
    }
    console.log('recorded: actual intake fixed every corpus wrapper byte for byte')
  } else if(command==='readback') {
    const expected=JSON.parse(readFileSync(arg,'utf8')), all=await entries()
    const replies=all.filter(e=>e.value?.type==='assistant').flatMap(e=>blocks(e).flatMap((b:any)=>b.type==='text'?[b.text]:b.type==='tool_use'&&b.name?.endsWith('__reply')?[b.input?.text]:[]))
    let found=false
    for(const text of replies) {
      try {
        const value=JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g,''))
        if(value.case!==expected.case) continue
        const stable=(v:any):string=>JSON.stringify(v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(stable(v[k]))])):Array.isArray(v)?v.map(x=>JSON.parse(stable(x))):v)
        check(JSON.stringify(value)===JSON.stringify(expected)||Object.keys(expected).every(k=>stable(value[k])===stable(expected[k])),'AI read-back field differs')
        console.log('recorded: AI field comparison '+JSON.stringify(value));found=true
      } catch(e) { if(e instanceof Error&&e.message==='AI read-back field differs') throw e }
    }
    check(found,'no JSON read-back for this case')
  } else if(command==='selfcheck') {
    const dir=join(state!,'receipt-controls');mkdirSync(join(dir,'queue'),{recursive:true})
    // These first-launch controls exercise the Typed text/Enter path.
    writeFileSync(join(dir,'config.json'),JSON.stringify({personas:[{
      name:'control',agent: 'claude',agent_delivery:'typed',credentials_file:join(dir,'control-credentials.json'),
      working_directory:dir,channels:[{id:'C0CONTROL1',delivery:'all'}],
      dm:{enabled:false},permission_prompts:'C0CONTROL1',
    }]}))
    const adapters=await packedReceiptAdapters(), transcript=join(dir,'session-control.jsonl'), log=join(dir,'shim.log')
    const texts=['<channel>one</channel>','<channel>two</channel>']
    // These are deliberately synthetic harness controls, never evidence for
    // a real-agent acceptance case. Every negative starts from this passing
    // production contract, including scoped attempts and both diagnostics.
    // Negative controls intentionally mutate journal shapes and identities.
    const records:any[]=texts.flatMap((text,i)=>[
      {v:1,kind:'accepted',seq:i+1,source:'slack',text,ts:'1792000000.000001',channel:'C0CONTROL'+i,user:'U0CONTROL',received_at:900},
      {v:1,kind:'fixed',seq:i+1,parts:[text]},
      {v:1,kind:'sent',seq:i+1,part:1,attempt:1,send_kind:'text',at:2000+i*20000,session_id:'session-control',transcript_path:transcript,transcript_size:0},
      {v:1,kind:'delivered',seq:i+1,part:1,at:3000+i*20000,receipt:{path:transcript,uuid:'r'+i}},
    ])
    const originalTakes=texts.map((text,i)=>({type:'user',uuid:'r'+i,sessionId:'session-control',timestamp:new Date(2500+i*20000).toISOString(),message:{role:'user',content:text}}))
    const diagnostic=(kind:string,i:number,at:number)=>`[${new Date(at).toISOString()}] [slack] ${kind}: persona="control" (key=control) source=slack chat_id="C0CONTROL${i}" ts="1792000000.000001" sender_id="U0CONTROL"`
    const originalLines=texts.flatMap((_,i)=>[diagnostic('message-received',i,1000),diagnostic('message-delivered',i,i===0?20000:24000)])
    const write=(j=records,takes=originalTakes,sendTimes=[2000,22000],lines=originalLines,instanceIds=['cscb_control','cscb_control'],takePath=transcript)=>{
      writeFileSync(join(dir,'queue','control.jsonl'),j.map(r=>JSON.stringify(r)).join('\n')+'\n')
      mkdirSync(resolve(takePath,'..'),{recursive:true})
      writeFileSync(takePath,takes.map(r=>JSON.stringify(r)).join('\n')+'\n')
      writeFileSync(log,texts.map((t,i)=>`call\t${sendTimes[i]!/1000}\t1\t1\tbun\tsend-keys --instance-id ${instanceIds[i]} --text ${t.replaceAll('<','\\<').replaceAll('>','\\>')} --no-enter`).join('\n')+'\n')
      writeFileSync(join(dir,'server.log'),lines.join('\n')+'\n')
    }
    const audit=(path=transcript)=>auditReceipts({stateDir:dir,key:'control',shimLog:log,transcripts:[path]},readTranscripts([path],adapters),adapters)
    write();const positive=audit();check(positive.items===2,'positive receipt control failed')
    check(positive.timings[0]?.delivery_ms===19000,'19-second logged delivery latency was not 19000ms')
    console.log('recorded: positive receipt control passed; logged delivery_ms=19000')
    const foreignPath=join(dir,'foreign','session-control.jsonl')
    const controls:[string,()=>void,string?][]=[
      ['missing receipt',()=>write(records,[originalTakes[0]!])],
      ['out of order',()=>write(records,[{...originalTakes[1]!,timestamp:new Date(2500).toISOString()},{...originalTakes[0]!,timestamp:new Date(22500).toISOString()}])],
      ['premature send',()=>write(records,originalTakes,[2000,19000])],
      ['open item',()=>write(records.filter(r=>!(r.kind==='delivered'&&r.seq===2)))],
      ['other persona send',()=>write(records,originalTakes,[2000,22000],originalLines,['cscb_control','cscb_other'])],
      ['other persona session',()=>write(records.map(r=>r.kind==='sent'?{...r,session_id:'other-session',transcript_path:join(dir,'other-session.jsonl')}:r))],
      ['other transcript directory',()=>write(records,originalTakes,[2000,22000],originalLines,undefined,foreignPath),foreignPath],
      ['other embedded session',()=>write(records,originalTakes.map(r=>({...r,sessionId:'other-session'})))],
      ['missing received diagnostic',()=>write(records,originalTakes,[2000,22000],originalLines.filter(l=>!l.includes('message-received')))],
      ['missing delivered diagnostic',()=>write(records,originalTakes,[2000,22000],originalLines.filter(l=>!l.includes('message-delivered')))],
      ['other persona diagnostic',()=>write(records,originalTakes,[2000,22000],originalLines.map(l=>l.replace('(key=control)','(key=other)')))],
      ['same timestamp other channel diagnostic',()=>write(records,originalTakes,[2000,22000],originalLines.map(l=>l.replace('chat_id="C0CONTROL1"','chat_id="C0CONTROL0"')))],
      ['negative received timing',()=>write(records,originalTakes,[2000,22000],originalLines.map(l=>l.includes('message-received')?l.replace('1970-01-01T00:00:01.000Z','1969-12-31T23:59:59.000Z'):l))],
      ['invalid received timing',()=>write(records,originalTakes,[2000,22000],originalLines.map(l=>l.includes('message-received')?l.replace(/\[[^\]]+\]/,'[invalid]'):l))],
      ['negative typing measurement',()=>write(records,originalTakes,[500,22000])],
      ['invalid typing measurement',()=>write(records,originalTakes,[NaN,22000])],
      ['negative delivery measurement',()=>write(records,originalTakes,[2000,22000],originalLines.map(l=>l.includes('message-delivered')?l.replace('1970-01-01T00:00:20.000Z','1970-01-01T00:00:00.500Z'):l))],
      ['invalid delivery timing',()=>write(records,originalTakes,[2000,22000],originalLines.map(l=>l.includes('message-delivered')?l.replace(/\[[^\]]+\]/,'[invalid]'):l))],
    ]
    for(const [name,mutate,path] of controls) {
      write();check(audit().items===2,`${name} baseline failed`);mutate()
      let reason='';try{audit(path)}catch(error){reason=error instanceof Error?error.message:String(error)}check(reason,`${name} was accepted`)
      if(name==='premature send')check(reason==='Successor send preceded prior receipt/delivery log','premature send failed for another reason')
      console.log('recorded: receipt control rejected '+name)
    }
    write(records,[originalTakes[0]!,{...originalTakes[0]!,uuid:'duplicate',timestamp:new Date(4000).toISOString()},originalTakes[1]!]);check(audit().duplicates===1,'duplicate was rejected or not counted')
    console.log('recorded: receipt duplicate counted without failure')
    const retryRecords=records.flatMap(r=>r.kind==='delivered'&&r.seq===1?[
      {...records[2],send_kind:'retype',attempt:2,at:2100},
      {...records[2],send_kind:'enter',attempt:3,at:12800},{...r,at:13000},
    ]:[r])
    write(retryRecords,[{...originalTakes[0]!,timestamp:new Date(12950).toISOString()},originalTakes[1]!])
    const originalShim=readFileSync(log,'utf8').trimEnd().split('\n')
    const duplicateText=originalShim[0]!.replace('call\t2\t1\t', 'call\t2.1\t2\t')+'\n'
    const swallowedCall='call\t2.499\t3\t1\tbun\tsend-keys --instance-id cscb_control --key Enter\n'
    const enterCall='call\t12.9\t4\t1\tbun\tsend-keys --instance-id cscb_control --key Enter\n'
    const enterFault='fault\t2.5\t3\t1\tbun\tsend-keys key=Enter swallow 1\n'
    // Chronological calls, including the actual swallowed PID, and a real
    // 10-second recovery gap. A later item's text cannot supply the backoff.
    const retryShim=originalShim[0]+'\n'+duplicateText+swallowedCall+enterFault+enterCall+originalShim[1]+'\n'
    writeFileSync(log,retryShim)
    const keyProof=()=>Bun.spawnSync([process.execPath,import.meta.path,'key-proof',dir,'control',log,dir,'1','enter'])
    check(keyProof().exitCode===0,'Enter-only recovery rejected a permitted duplicate text attempt')
    writeFileSync(log,retryShim.replace(enterFault,''))
    // Exit 1, not RECEIPTS_PENDING_EXIT: the receipts pass, so only the own proof can fail.
    const missedEnter=keyProof()
    check(missedEnter.exitCode===1&&Buffer.from(missedEnter.stderr).toString().includes('swallowed Enter has no observed durable Enter-only recovery'),
      'Enter-only recovery passed without the injected missed Enter')
    console.log('recorded: Enter-only recovery accepts duplicate text and requires the swallowed Enter')
    const invoke=(name:string,...args:string[])=>Bun.spawnSync([process.execPath,import.meta.path,name,dir,'control',log,dir,...args])
    const expectControl=(name:string,run:()=>ReturnType<typeof invoke>,reason?:string,exitCode=1)=>{
      const result=run(), error=Buffer.from(result.stderr).toString()
      // Rejections use 1 unless explicitly testing a distinct terminal code;
      // neither is receipts pending.
      check(reason?result.exitCode===exitCode&&error.includes(reason):result.exitCode===0,`${name} control failed: ${error}`)
      console.log(`recorded: ${reason?'rejected':'passed'} ${name}`)
    }
    const downDir=join(dir,'down'), downRow=join(downDir,'row.json'), downLog=join(downDir,'shim.log')
    mkdirSync(join(downDir,'queue'),{recursive:true})
    const paused={instance_id:'cscb_control',state:'ended',session_id:'paused-session',started_at:'start',ended_at:'end'}
    const downItems=Array.from({length:13},(_,i)=>({v:1,kind:'accepted',seq:i+1,source:i<10?'slack':i<12?'interject':'cron',received_at:2000+i}))
    const downCalls='call\t1\t8\t1\tbun\tspawn --instance-id cscb_control\n'
      +'call\t2\t9\t1\tbun\t--store-path /scratch/store spawn --instance-id cscb_control\n'
      +'fault\t2.1\t9\t1\tbun\tspawn \\* unknown-untyped 999999\n'
      +'call\t3\t10\t1\tbun\tresume --instance-id cscb_control\n'
      +'fault\t3.1\t10\t1\tbun\tresume \\* unknown-untyped 999998\n'
    const writeDown=(rows:any[]=downItems,log=downCalls,after=paused,diagnostics='')=>{
      writeFileSync(downRow,JSON.stringify(paused));writeFileSync(downRow+'.end',JSON.stringify(after))
      writeFileSync(downRow+'.down-start',JSON.stringify({accepted:[],sent:0,delivered:0,logLines:0}))
      writeFileSync(join(downDir,'queue','control.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n')+'\n')
      writeFileSync(downLog,log);writeFileSync(join(downDir,'server.log'),diagnostics)
    }
    const downProof=()=>Bun.spawnSync([process.execPath,import.meta.path,'down',downDir,'control',downLog,downDir,downRow,'1','13'])
    writeDown();expectControl('DOWN accepts all 13 with only refused launches',downProof)
    const downControls:[string,()=>void,string][]=[
      ['successful spawn',()=>writeDown(downItems,downCalls.replace(/^fault\t2\.1[^\n]+\n/m,'')),'unblocked native launch'],
      ['successful resume',()=>writeDown(downItems,downCalls.replace(/^fault\t3\.1[^\n]+\n/m,'')),'unblocked native launch'],
      ['typed launch fault',()=>writeDown(downItems,downCalls.replaceAll('unknown-untyped','unknown-typed')),'unblocked native launch'],
      ['successful no-op launch',()=>writeDown(downItems,downCalls.replaceAll('unknown-untyped','swallow')),'unblocked native launch'],
      ['another process launch fault',()=>writeDown(downItems,downCalls.replace('fault\t2.1\t9\t','fault\t2.1\t99\t')),'unblocked native launch'],
      ['another verb launch fault',()=>writeDown(downItems,downCalls.replace('spawn \\*','resume \\*')),'unblocked native launch'],
      ['stale launch fault before call',()=>{const lines=downCalls.trimEnd().split('\n');writeDown(downItems,[lines[0],lines[2],lines[1],...lines.slice(3)].join('\n')+'\n')},'unblocked native launch'],
      ['exhausted launch fault',()=>writeDown(downItems,downCalls.replace('999999','0')),'unblocked native launch'],
      ['no relaunch exercise',()=>writeDown(downItems,downCalls.split('\n')[0]+'\n'),'never exercised relaunch'],
      ['native bot came up',()=>writeDown(downItems,downCalls,{...paused,state:'waiting'}),'live or wrong native row'],
      ['native bot restarted then ended',()=>writeDown(downItems,downCalls,{...paused,session_id:'new-session'}),'native launch changed'],
      ['wrong native row',()=>writeDown(downItems,downCalls,{...paused,instance_id:'cscb_other'}),'live or wrong native row'],
      ['early send call',()=>writeDown(downItems,downCalls+'call\t4\t11\t1\tbun\t--store-path /scratch/store send-keys --instance-id cscb_control --key Enter\n'),'keys typed'],
      ['early journal send',()=>writeDown([...downItems,{kind:'sent',seq:1,at:4000}]),'send recorded'],
      ['early journal delivery',()=>writeDown([...downItems,{kind:'delivered',seq:1,at:4000}]),'delivery recorded'],
      ['early delivery log',()=>writeDown(downItems,downCalls,paused,'[slack] message-delivered: persona="control" (key=control)\n'),'delivery logged'],
      ['partial queued prefix',()=>writeDown(downItems.slice(0,7)),'acceptance count differs'],
      ['wrong intake source',()=>writeDown(downItems.map(r=>r.source==='cron'?{...r,source:'slack'}:r)),'source count differs'],
    ]
    for(const [name,mutate,reason] of downControls) {
      writeDown();mutate();expectControl('DOWN '+name,downProof,reason)
    }
    const call=(at:number,words:string)=>`call\t${at/1000}\t1\t1\tbun\tsend-keys --instance-id cscb_control ${words}\n`
    const textCall=(at:number)=>call(at,'--text '+texts[0]!.replaceAll('<','\\<').replaceAll('>','\\>')+' --no-enter')
    const writeLaunch=(duplicate=false,textAt=2000,enterAt=2500,duplicateEnter=3500)=>{
      const takes=[originalTakes[0]!,...(duplicate?[{...originalTakes[0]!,uuid:'launch-duplicate',timestamp:new Date(3500).toISOString()}]:[])]
      const attempts=records.slice(0,4)
      if(duplicate)attempts.push({...records[2],send_kind:'retype',attempt:2,at:3000})
      write(attempts,takes)
      writeFileSync(log,textCall(textAt)+call(enterAt,'--key Enter')+(duplicate?textCall(3000)+call(duplicateEnter,'--key Enter'):''))
      writeFileSync(join(dir,'server.log'),originalLines.slice(0,2).join('\n')+'\n[slack] delivery-launch-first-waiting: '+JSON.stringify({key:'control',session_id:'session-control',at:1000})+'\n')
    }
    writeLaunch();check(audit().items===1,'first-launch baseline lacks valid receipt identities')
    expectControl('first-launch baseline',()=>invoke('first-launch','0'))
    writeLaunch(true);check(audit().duplicates===1,'first-launch duplicate not counted')
    expectControl('first-launch full text/Enter duplicate',()=>invoke('first-launch','0'))
    writeFileSync(log,readFileSync(log,'utf8')+call(4000,'--key Enter'))
    expectControl('first-launch Enter-only retry',()=>invoke('first-launch','0'),'Enter-only retry')
    writeLaunch(true)
    const launchJournal=join(dir,'queue','control.jsonl')
    writeFileSync(launchJournal,readFileSync(launchJournal,'utf8')+JSON.stringify({...records[2],send_kind:'enter',attempt:3,at:3500})+'\n')
    expectControl('first-launch recorded Enter recovery',()=>invoke('first-launch','0'),'Enter-only recovery')
    writeLaunch(false,1000,1500)
    expectControl('first-launch immediate AD waiting readiness',()=>invoke('first-launch','0'))
    writeLaunch(false,999,1500)
    expectControl('first-launch before AD waiting',()=>invoke('first-launch','0'),'first-waiting launch observation missing')
    writeLaunch(false,2000,2499)
    expectControl('first-launch 499ms pause',()=>invoke('first-launch','0'),'pause shorter than 0.5 seconds')
    writeLaunch(true,2000,2500,3499)
    expectControl('first-launch duplicate 499ms pause',()=>invoke('first-launch','0'),'pause shorter than 0.5 seconds')
    writeLaunch()
    writeFileSync(join(dir,'server.log'),readFileSync(join(dir,'server.log'),'utf8').replace('"key":"control"','"key":"other"'))
    expectControl('first-launch other persona waiting',()=>invoke('first-launch','0'),'first-waiting launch observation missing')
    writeLaunch()
    writeFileSync(join(dir,'server.log'),readFileSync(join(dir,'server.log'),'utf8').replace('"session_id":"session-control"','"session_id":"other-session"'))
    expectControl('first-launch other AD session',()=>invoke('first-launch','0'),'sends do not match AD waiting session')

    const resetRecords=[records[0],records[1],...[
      [2000,'text'],[22500,'retype'],[83000,'retype'],
      [101000,'enter'],[111000,'retype'],[141500,'enter'],[171500,'retype'],
    ].map(([at,send_kind],i)=>({...records[2],at,send_kind,attempt:i+1})),{...records[3],at:173000}]
    const writeReset=(patch:{waitingAt?:number;initialKey?:boolean;session?:string;late?:boolean;missingRetype?:boolean;laterTextOnly?:boolean}={})=>{
      // Move all later evidence together so the late control fails on backoff,
      // while the baseline proves 10s, 30s and 30s with a 500ms guarded Enter.
      const at=(time:number)=>time+(patch.late&&time>=111000?20000:0)
      const lines=[diagnostic('message-received',0,1000),diagnostic('message-delivered',0,at(174000)),
        ...[1000,patch.waitingAt??100000].map(time=>'[slack] delivery-launch-first-waiting: '+JSON.stringify({key:'control',session_id:patch.session??'session-control',at:time}))]
      write(resetRecords.filter(r=>!(patch.missingRetype&&r.kind==='sent'&&r.at===171500)).map(r=>r.at===undefined?r:{...r,at:at(r.at)}),
        [{...originalTakes[0]!,timestamp:new Date(at(172500)).toISOString()}],undefined,lines)
      writeFileSync(log,[textCall(2000),call(2500,'--key Enter'),textCall(22500),call(23000,'--key Enter'),
        textCall(83000),call(83500,'--key Enter'),`call\t99\t1\t1\tbun\tresume --instance-id cscb_control\n`,
        patch.initialKey===false?'':call(101000,'--key Enter'),textCall(at(111000)),
        `fault\t${at(111000)/1000}\t1\t1\tbun\tsend-keys no_enter swallow 1\n`,
        call(at(111500),'--key Enter'),call(at(141500),'--key Enter'),patch.laterTextOnly?'':textCall(at(171500)),call(at(172000),'--key Enter'),
        // A later item's text after this item's delivery, as a reply reminder's would be.
        patch.laterTextOnly?call(180000,'--text '+texts[1]!.replaceAll('<','\\<').replaceAll('>','\\>')+' --no-enter'):''].join(''))
    }
    writeReset()
    expectControl('same-session AD waiting resets unconfirmed retry spacing',()=>invoke('reset-spacing','1'))
    for(const [name,patch,reason] of [
      ['no new waiting',{waitingAt:1000},'durable Enter/text/Enter/text recovery sequence'],
      ['no initial recovery key',{initialKey:false},'reset stages lack actual persona key calls'],
      ['foreign AD session',{session:'other-session'},'reset lacks an AD first-waiting observation'],
      ['old retry backoff',{late:true},'reset retained or skipped a backoff stage: 0'],
      ['missing retype',{missingRetype:true},'durable Enter/text/Enter/text recovery sequence'],
      ['last retype key only from a later item',{laterTextOnly:true},'reset stages lack actual persona key calls'],
    ] as const) {
      writeReset(patch)
      expectControl('reset-spacing '+name,()=>invoke('reset-spacing','1'),reason)
    }
    const expectPending=(name:string,...args:string[])=>{
      const result=invoke(name,...args), error=Buffer.from(result.stderr).toString()
      check(result.exitCode===RECEIPTS_PENDING_EXIT&&error.includes('receipts pending: '),`${name} pending receipts control failed: ${error}`)
      console.log(`recorded: ${name} pending receipts exit `+RECEIPTS_PENDING_EXIT)
    }
    // A valid reset whose item has not logged its delivery yet is pending, not failed.
    writeReset()
    writeFileSync(join(dir,'server.log'),readFileSync(join(dir,'server.log'),'utf8').split('\n').filter(l=>!l.includes('message-delivered:')).join('\n'))
    expectPending('reset-spacing','1')
    // Receipt-only tails: pending while an item lacks its delivery log; only
    // the duplicate check has a verdict of its own once receipts pass.
    write(records,[originalTakes[0]!,{...originalTakes[0]!,uuid:'duplicate',timestamp:new Date(4000).toISOString()},originalTakes[1]!])
    expectControl('at-least-one-duplicate observed copy',()=>invoke('at-least-one-duplicate'))
    expectControl('receipts exact original count',()=>invoke('receipts','2'))
    expectControl('receipts without a count',()=>invoke('receipts'),'receipts needs a positive original count')
    // The count reaches the audit: complete receipts for two originals stay pending for three.
    expectPending('receipts','3')
    write()
    expectControl('at-least-one-duplicate without a copy',()=>invoke('at-least-one-duplicate'),'intended duplicate was not observed')
    write(records,originalTakes,[2000,22000],originalLines.filter(l=>!l.includes('message-delivered')))
    expectPending('at-least-one-duplicate')
    expectPending('receipts','2')

    const checkpoint=join(dir,'active-tool.json'), base=Date.now()-3500
    let checkpointDelay=0
    const afterCheckpoint=(at:number)=>base+at+checkpointDelay
    const entry=(type:string,uuid:string,at:number,message:any)=>({type,uuid,sessionId:'session-control',timestamp:new Date(base+at).toISOString(),message})
    const tool=entry('assistant','sleep-use',3000,{id:'sleep-message',role:'assistant',content:[{type:'tool_use',id:'sleep-id',name:'Bash',input:{command:'sleep 20'}}],stop_reason:'tool_use'})
    const result=entry('user','sleep-result',23000,{role:'user',content:[{type:'tool_result',tool_use_id:'sleep-id',content:''}]})
    const end=(at:number,id:string)=>entry('assistant',id,at,{id,role:'assistant',content:[],stop_reason:'end_turn'})
    const writeBusy=(mode:'active'|'same'|'next'|'late'='same',resultAt=23000,receiptSession='session-control',resultId='sleep-id')=>{
      const next=mode==='next'||mode==='late',takeAt=next?24500:22500
      const j=records.map(r=>({...r,...(r.kind==='accepted'?{received_at:r.seq===2?afterCheckpoint(4000):base+900}:{}),
        ...('at' in r?{at:r.seq===2?afterCheckpoint(r.kind==='delivered'?takeAt+500:r.at):base+r.at}:{})}))
      const takes=originalTakes.map((r,i)=>({...r,sessionId:i===1?receiptSession:r.sessionId,timestamp:new Date(i===1?afterCheckpoint(takeAt):base+2500).toISOString()}))
      const done={...result,timestamp:new Date(afterCheckpoint(resultAt)).toISOString(),message:{...result.message,content:[{...result.message.content[0],tool_use_id:resultId}]}}
      const events=mode==='active'?[takes[0]!,tool]:[takes[0]!,tool,done,...(next?[end(24000+checkpointDelay,'sleep-turn-end')]:[]),
        ...(mode==='late'?[end(24200+checkpointDelay,'extra-turn-end')]:[]),takes[1]!,end((next?26000:24000)+checkpointDelay,'final-turn-end')]
      events.sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp))
      const lines=texts.flatMap((_,i)=>[diagnostic('message-received',i,i===1?afterCheckpoint(4000):base+1000),diagnostic('message-delivered',i,i===1?afterCheckpoint(takeAt+1000):base+20000)])
      write(j,events as typeof originalTakes,[base+2000,afterCheckpoint(22000)],lines)
    }
    writeBusy('active')
    const addBackground=(command:string,patch:Record<string,unknown>={})=>{
      const rows=jsonLines(transcript)
      rows.push({...tool,...patch,uuid:'background-sleep-use',message:{...tool.message,content:[{type:'tool_use',id:'background-sleep-id',name:'Bash',input:{command,run_in_background:true}}]}})
      // Background Bash returns immediately; a result must not hide this
      // terminal choice from the observer (decision 37).
      rows.push({...result,...patch,uuid:'background-sleep-result',message:{...result.message,content:[{type:'tool_result',tool_use_id:'background-sleep-id',content:'background task started'}]}})
      writeFileSync(transcript,rows.map(r=>JSON.stringify(r)).join('\n')+'\n')
    }
    addBackground('sleep 20')
    expectControl('background named sleep is terminal',()=>invoke('active-tool','sleep 20',checkpoint),'agent ran the requested sleep in the background',BACKGROUND_SLEEP_EXIT)
    writeFileSync(transcript,jsonLines(transcript).filter(e=>e.uuid!=='sleep-use').map(e=>JSON.stringify(e)).join('\n')+'\n')
    expectControl('completed background named sleep is terminal',()=>invoke('active-tool','sleep 20',checkpoint),'agent ran the requested sleep in the background',BACKGROUND_SLEEP_EXIT)
    const backgroundRows=jsonLines(transcript)
    backgroundRows.push(entry('assistant','background-final',24000,{role:'assistant',content:[{type:'text',text:'background sleep finished'}],stop_reason:'end_turn'}))
    writeFileSync(transcript,backgroundRows.map(e=>JSON.stringify(e)).join('\n')+'\n')
    expectControl('completed background stays terminal after final text',()=>invoke('active-tool','sleep 20',checkpoint),'agent ran the requested sleep in the background',BACKGROUND_SLEEP_EXIT)
    check(!existsSync(checkpoint),'background sleep wrote a checkpoint')
    writeBusy('active');addBackground('sleep 19')
    expectControl('background different command leaves foreground sleep active',()=>invoke('active-tool','sleep 20',checkpoint))
    writeBusy('active');addBackground('sleep 20',{isSidechain:true})
    expectControl('sidechain background leaves foreground sleep active',()=>invoke('active-tool','sleep 20',checkpoint))
    writeBusy('active');addBackground('sleep 20',{sessionId:'foreign-session'})
    const foreignBackground=join(dir,'foreign-session.jsonl'), mixedBackground=jsonLines(transcript)
    const isForeignBackground=(e:any)=>e.sessionId==='foreign-session'
    writeFileSync(foreignBackground,mixedBackground.filter(isForeignBackground).map(e=>JSON.stringify(e)).join('\n')+'\n')
    writeFileSync(transcript,mixedBackground.filter(e=>!isForeignBackground(e)).map(e=>JSON.stringify(e)).join('\n')+'\n')
    expectControl('foreign persona background leaves foreground sleep active',()=>invoke('active-tool','sleep 20',checkpoint))
    rmSync(foreignBackground)
    writeBusy('active')
    expectControl('active named sleep',()=>invoke('active-tool','sleep 20',checkpoint))
    // Keep the actual checkpoint produced by the precondition. The following
    // controls are synthetic fixture mutations, never real acceptance evidence.
    // Anchor later events to its observation, so subprocess startup cannot
    // overtake the synthetic acceptance; keep the tool and its prefix intact.
    const observedAt=JSON.parse(readFileSync(checkpoint,'utf8')).observed_at
    check(Number.isFinite(observedAt),'active control checkpoint lacks an observation timestamp')
    checkpointDelay=observedAt-(base+3500)
    writeBusy('same');check(audit().items===2,'busy baseline lacks valid receipt identities')
    expectControl('busy same-turn receipt',()=>invoke('busy-proof',checkpoint,'2'))
    expectControl('completed sleep precondition',()=>invoke('active-tool','sleep 20',checkpoint),'not uniquely active')
    writeBusy('next')
    expectControl('busy next-turn receipt',()=>invoke('busy-proof',checkpoint,'2'))
    const repeatBoundary=(id:string,at:number)=>{
      const rows=jsonLines(transcript), repeated=rows.find(e=>e.message?.id===id)
      check(repeated,'turn-boundary control missing')
      rows.push({...repeated,uuid:id+'-stream-copy',timestamp:new Date(afterCheckpoint(at)).toISOString()})
      rows.sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp))
      writeFileSync(transcript,rows.map(e=>JSON.stringify(e)).join('\n')+'\n')
    }
    repeatBoundary('sleep-turn-end',24200)
    expectControl('busy duplicate streaming turn boundary',()=>invoke('busy-proof',checkpoint,'2'))
    writeBusy('late')
    expectControl('busy later-than-next receipt',()=>invoke('busy-proof',checkpoint,'2'),'later than the next turn')
    repeatBoundary('extra-turn-end',27000)
    expectControl('busy late boundary copied after receipt',()=>invoke('busy-proof',checkpoint,'2'),'later than the next turn')
    writeBusy('same',4000)
    expectControl('tool completion/acceptance race',()=>invoke('busy-proof',checkpoint,'2'),'tool finished before acceptance')
    writeBusy('same',23000,'session-control','other-tool-id')
    expectControl('unrelated tool result',()=>invoke('busy-proof',checkpoint,'2'),'no unique matching result')
    writeBusy('same',23000,'other-session')
    expectControl('busy foreign receipt session',()=>invoke('busy-proof',checkpoint,'2'),'no exact transcript receipt')
    writeBusy('active')
    expectControl('busy no matching result yet',()=>invoke('busy-proof',checkpoint,'2'),'no unique matching result')
    writeFileSync(transcript,jsonLines(transcript).map(e=>JSON.stringify(e.uuid==='sleep-use'?{...e,sessionId:'other-session'}:e)).join('\n')+'\n')
    expectControl('active tool foreign session',()=>invoke('active-tool','sleep 20',checkpoint),'not uniquely active')
    writeBusy()
    const busyEntries=jsonLines(transcript)
    writeFileSync(transcript,busyEntries.map(e=>JSON.stringify(e.uuid==='sleep-result'?{...e,timestamp:'invalid'}:e)).join('\n')+'\n')
    expectControl('busy invalid result timestamp',()=>invoke('busy-proof',checkpoint,'2'),'tool finished before acceptance')
    writeBusy()
    writeFileSync(transcript,jsonLines(transcript).filter(e=>e.message?.stop_reason!=='end_turn').map(e=>JSON.stringify(e)).join('\n')+'\n')
    expectControl('busy no completed turn evidence',()=>invoke('busy-proof',checkpoint,'2'),'completed tool turn evidence missing')

    // Exercise the packed queue's real compact/start behavior, rather than
    // replacing expected counts with the remaining open subset (decision 16).
    const compactDir=join(dir,'real-compaction');mkdirSync(compactDir)
    const {createDeliveryQueue}=await import(join(resolve(process.env.CSCB_PKG_DIR??'/test-repo/node_modules/claude-slack-channel-bots'),'src/delivery-queue.ts'))
    let queue=createDeliveryQueue({stateDir:compactDir,now:()=>1000})
    await queue.start()
    const compactTranscript=join(compactDir,'compact-session.jsonl'), compactShim=join(compactDir,'shim.log')
    const compactTakes:any[]=[], compactLines:string[]=[], compactCalls:string[]=[]
    const sources=['slack','slack','interject','cron','slack']
    for(const [i,source] of sources.entries()) {
      const seq=i+1, ts=`1792000000.${String(seq).padStart(6,'0')}`, received=1000+10000*i
      const channel='C0COMPACT',sender=source==='cron'?'cscb-cron:control':'control', user='U0COMPACT'
      const parts=seq===2?[`<channel>${seq}:part1</channel>`,`<channel>${seq}:part2</channel>`]:[`<channel>${seq}</channel>`]
      const accepted=await queue.accept('control',{source,text:`message${seq}`,ts,received_at:received,
        ...(source==='slack'?{channel,channel_type:'channel',user,via:'all',key:{chat_id:channel,ts,...(seq===2?{edited_ts:'1792000001.000002'}:{})}}:{sender})})
      check(accepted.status==='accepted'&&accepted.seq===seq,'real compact queue acceptance failed')
      const actualTs=accepted.item.accepted.ts
      await queue.append('control',{v:1,kind:'fixed',seq,parts})
      for(const [p,text] of parts.entries()) {
        const at=received+1000+1000*p,uuid=`compact-${seq}-${p}`
        await queue.append('control',{v:1,kind:'sent',seq,part:p+1,attempt:p+1,send_kind:'text',at,session_id:'compact-session',transcript_path:compactTranscript,transcript_size:0})
        compactTakes.push({type:'user',uuid,sessionId:'compact-session',timestamp:new Date(at+200).toISOString(),message:{role:'user',content:text}})
        compactCalls.push(`call\t${at/1000}\t1\t1\tbun\tsend-keys --instance-id cscb_control --text ${text.replaceAll('<','\\<').replaceAll('>','\\>')} --no-enter`)
        if(seq!==5)await queue.append('control',{v:1,kind:'delivered',seq,part:p+1,at:at+300,receipt:{path:compactTranscript,uuid}})
      }
      for(const kind of ['message-received','message-delivered'])compactLines.push(`[${new Date(received+(kind==='message-received'?0:4000)).toISOString()}] [slack] ${kind}: persona="control" (key=control) source=${source} ${source==='slack'?'chat_id':'sender'}=${JSON.stringify(source==='slack'?channel:sender)} ts=${JSON.stringify(actualTs)} sender_id=${JSON.stringify(source==='slack'?user:sender)}`)
    }
    writeFileSync(compactTranscript,compactTakes.map(r=>JSON.stringify(r)).join('\n')+'\n')
    writeFileSync(compactShim,compactCalls.join('\n')+'\n')
    writeFileSync(join(compactDir,'server.log'),compactLines.join('\n')+'\n')
    const compactQueue=join(compactDir,'queue/control.jsonl'), historyPath=join(compactDir,'receipt-history/control.jsonl')
    const auditCompact=()=>auditReceipts({stateDir:compactDir,key:'control',shimLog:compactShim,transcripts:[compactTranscript],expectedCount:5},readTranscripts([compactTranscript],adapters),adapters)
    const rejectCompact=(name:string,reason?:string)=>{
      let failure='';try{auditCompact()}catch(e){failure=e instanceof Error?e.message:String(e)}
      check(failure&&(!reason||failure.includes(reason)),`${name} accepted or failed for the wrong reason: ${failure}`)
      console.log('recorded: compacted receipt control rejected '+name)
    }
    const beforeCompact=readFileSync(compactQueue,'utf8')
    captureReceiptJournal(compactDir,'control')
    check(readFileSync(compactQueue,'utf8')===beforeCompact,'receipt capture mutated actual durable queue')
    await queue.compact('control')
    check(jsonLines(compactQueue).filter(r=>r.compact==='key').length===2,'real queue did not compact completed Slack keys')
    check(jsonLines(compactQueue).filter(r=>r.kind==='accepted'&&!r.compact).length===1,'real queue did not keep its open head')
    // A completed historical copy may never close an item that is open now.
    const openHistory=readFileSync(historyPath,'utf8')
    writeFileSync(historyPath,openHistory+JSON.stringify({v:1,kind:'delivered',seq:5,part:1,at:42300,receipt:{path:compactTranscript,uuid:'compact-5-0'}})+'\n')
    rejectCompact('current open item versus stale completed history','still open')
    writeFileSync(historyPath,openHistory)
    const invokeCompact=(name:string,...args:string[])=>Bun.spawnSync([process.execPath,import.meta.path,name,compactDir,'control',compactShim,compactDir,...args])
    expectControl('cumulative five acceptances with compacted/injected prefixes',()=>invokeCompact('accepted','5'))
    expectControl('cumulative prefix stops at current open item',()=>invokeCompact('delivered','5'),'prefix not yet delivered')
    expectControl('raw open head survives stale archive',()=>invokeCompact('open','5'))
    await queue.append('control',{v:1,kind:'delivered',seq:5,part:1,at:42300,receipt:{path:compactTranscript,uuid:'compact-5-0'}})
    captureReceiptJournal(compactDir,'control')
    // test-101's post-kill check: an item completed before the kill must fail open.
    expectControl('open rejects a head completed before the check',()=>invokeCompact('open','5'),'expected head is already complete')
    await queue.stop()
    queue=createDeliveryQueue({stateDir:compactDir,now:()=>50000});await queue.start()
    try {
      // Pending reminder metadata survives restart; completed message bodies must not.
      const reminderFields=['v','kind','seq','at','delivered_at','state','row_state','session_id','launch_started_at','delivery_attempts']
      check(jsonLines(compactQueue).every(r=>r.compact||(r.kind==='reply-reminder'&&r.state==='observed'&&Object.keys(r).every(k=>reminderFields.includes(k)))),'real restart retained a completed full item')
      check(auditCompact().items===5,'real queue compaction lost original five-item count')
      expectControl('cumulative delivered prefix after actual restart',()=>invokeCompact('delivered','5'))
      const compactBytes=readFileSync(compactQueue,'utf8'), historyBytes=readFileSync(historyPath,'utf8')
      auditCompact();auditCompact()
      check(readFileSync(historyPath,'utf8')===historyBytes&&readFileSync(compactQueue,'utf8')===compactBytes,'repeated evidence reads changed queue or duplicated archived records')
      const saveRows=(path:string,rows:any[])=>writeFileSync(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n')
      const historical=jsonLines(historyPath), compacted=jsonLines(compactQueue)
      const negatives:[string,()=>void,string?][]=[
        ['missing archive',()=>rmSync(historyPath),'unambiguous observed acceptance'],
        ['missing multipart receipt',()=>saveRows(historyPath,historical.filter(r=>!(r.seq===2&&r.kind==='delivered'&&r.part===2))),'observed durable completion'],
        ['missing injected fixed parts',()=>saveRows(historyPath,historical.filter(r=>!(r.seq===3&&r.kind==='fixed'))),'unambiguous observed fixed parts'],
        ['missing injected acceptance',()=>saveRows(historyPath,historical.filter(r=>!(r.seq===3&&r.kind==='accepted'))),'unambiguous observed acceptance'],
        ['missing cron durable receipt',()=>saveRows(historyPath,historical.filter(r=>!(r.seq===4&&r.kind==='delivered'))),'observed durable completion'],
        ['missing allocation for removed injected items',()=>saveRows(compactQueue,compacted.filter(r=>r.compact!=='allocation'))],
        ['contradictory archived acceptance',()=>saveRows(historyPath,[...historical,{...historical.find(r=>r.seq===1&&r.kind==='accepted'),text:'contradiction'}]),'unambiguous observed acceptance'],
        ['contradictory archived fixed text',()=>saveRows(historyPath,[...historical,{v:1,kind:'fixed',seq:1,parts:['contradiction']}]),'unambiguous observed fixed parts'],
        ['wrong archived session',()=>saveRows(historyPath,historical.map(r=>r.kind==='sent'?{...r,session_id:'foreign-session'}:r)),'no exact transcript receipt'],
        ['wrong archived transcript directory',()=>saveRows(historyPath,historical.map(r=>r.kind==='sent'?{...r,transcript_path:join(compactDir,'foreign','compact-session.jsonl')}:r)),'no exact transcript receipt'],
        ['counterfeit durable receipt identity',()=>saveRows(historyPath,historical.map(r=>r.kind==='delivered'&&r.seq===1?{...r,receipt:{path:compactTranscript,uuid:'counterfeit'}}:r)),'Durable receipt'],
        ['multipart send before prior part receipt',()=>writeFileSync(compactShim,compactCalls.map((l,i)=>i===2?l.replace(/^call\t[^\t]+/,'call\t12.1'):l).join('\n')+'\n'),'Successor send'],
        ['successor send before previous item delivery',()=>writeFileSync(join(compactDir,'server.log'),compactLines.map((l,i)=>i===1?l.replace('00:00:05.000Z','00:00:15.000Z'):l).join('\n')+'\n'),'Successor send'],
        ['out of accept order after compaction',()=>saveRows(compactTranscript,compactTakes.map((e,i)=>({...e,timestamp:i===0?new Date(12300).toISOString():i===1?new Date(2200).toISOString():e.timestamp})))],
        ['multipart receipt order after compaction',()=>saveRows(compactTranscript,compactTakes.map((e,i)=>({...e,timestamp:i===1?new Date(13300).toISOString():i===2?new Date(12200).toISOString():e.timestamp}))),'out of accept order'],
      ]
      for(const field of ['chat_id','ts','edited_ts','received_at','delivered_at'])negatives.push([`counterfeit compact key ${field}`,()=>saveRows(compactQueue,compacted.map(r=>r.compact==='key'&&r.seq===1?
        ['received_at','delivered_at'].includes(field)?{...r,[field]:r[field]+1}:{...r,key:{...r.key,[field]:'counterfeit'}}:r)),'disagrees'])
      for(const [name,mutate,reason] of negatives) {
        writeFileSync(compactQueue,compactBytes);writeFileSync(historyPath,historyBytes)
        writeFileSync(join(compactDir,'server.log'),compactLines.join('\n')+'\n')
        writeFileSync(compactShim,compactCalls.join('\n')+'\n');saveRows(compactTranscript,compactTakes)
        check(auditCompact().items===5,`${name} compact baseline failed`);mutate();rejectCompact(name,reason)
      }
      writeFileSync(compactQueue,compactBytes);writeFileSync(historyPath,historyBytes)
      writeFileSync(join(compactDir,'server.log'),compactLines.join('\n')+'\n')
      writeFileSync(compactShim,compactCalls.join('\n')+'\n');saveRows(compactTranscript,[compactTakes[0],{...compactTakes[0],uuid:'compact-duplicate',timestamp:new Date(2300).toISOString()},...compactTakes.slice(1)])
      check(auditCompact().items===5&&auditCompact().duplicates===1,'compacted duplicate changed item count or failed audit')
      console.log('recorded: real packed queue compact/restart retains five acceptances, multipart/injected order, single flight and duplicate accounting')
    } finally {await queue.stop()}
    rmSync(dir,{recursive:true,force:true})
  } else throw new Error('unknown lane-1 assertion')
} catch(error) {
  if (command === 'reconnect-proof') {
    try {
      check(typeof key === 'string' && Number.isFinite(Number(arg2)), 'unusable evidence mark')
      console.log('recorded: reconnect-proof AD calls ' + JSON.stringify(reconnectCallEvidence(calls(), key, Number(arg2))))
    } catch { console.log('recorded: reconnect-proof AD calls unavailable') }
  }
  console.error('real-case-assertions: '+(error instanceof Error?error.message:'unknown'));process.exit(error instanceof ReceiptsPending?RECEIPTS_PENDING_EXIT:error instanceof BackgroundSleep?BACKGROUND_SLEEP_EXIT:1)
}

}
if (import.meta.main) await main()
