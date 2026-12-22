/** Shared-mode controls for the existing registered-hook stub, image only.
 * setup <work> selects displayed-states BEFORE that worker is launched.
 * permission-1|permission-2 <work> <key> queues each permission once/session.
 * receipt <work> <key> [<accepted-identity-json> <queue-archive>] releases
 * only the held submission matching that accepted item (or the FIFO head).
 * Its wake_ended result distinguishes a Message receipt from the shared Stop.
 * outcome <work> <key> <token> reads AD's decision/delivery, never decides it.
 * complete-1|complete-2 <work> <key> <token>, once AD reads that observed
 * request allow/delivered: ends the allowed turn through the registered Stop
 * hook, from a later whole second than AD recorded the request, and waits for
 * AD itself to read waiting. Once per session, no retry.
 * notice-setup <work> selects ordinary at-once receipts BEFORE launch.
 * notice-end|notice-ended|notice-resume <work> <key> <evidence-file>:
 * graceful sentinel through fresh AD waiting, then verified ended; recheck;
 * or one normal AD resume, verified waiting in the SAME conversation.
 * Requires applied automatic restarts off and the exact configured scratch
 * work/key. Evidence is exclusive and metadata only. Only a validated
 * not_started refusal permits one same-sentinel re-issue after fresh checks.
 * Resume selects at-once to avoid replaying displayed-state controls retained
 * for that conversation. Do permission phases before this notice/recovery leg.
 * All control paths, including the stub's hook TMPDIR, are fenced to scratch.
 * HOME and AD's real image store stay unchanged. No pane or store writes.
 * 30 s process deadline; 5 s AD calls; metadata-only stdout, redacted failure
 * naming only a fixed step label and the last bound row's state, then one
 * metadata line of fixed labels, command, key, counts, times and validated AD
 * err_name (plus outcome/keys_sent for ErrSubmissionUnconfirmed). No raw errors.
 * Package resolution/imports run inside that redacted boundary, after setup's
 * early return; the attempted-input classifier loads only for notice-end.
 * A pairing failure also emits one hash-only record of the exact receipt inputs.
 * notice-resume also accepts the same-session row a server start already
 * resumed, without resuming it again.
 */
import { existsSync, realpathSync, lstatSync, readFileSync, openSync, closeSync, fstatSync, readSync, writeSync, renameSync, constants } from 'node:fs'
import { join, resolve, sep } from 'node:path'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: shared-stub-permission: refused outside the CI image')
  process.exit(2)
}
const { readReceiptRow, isStoreBusyEnvelope } = await import('./ad-read-retry.ts')
const { captureLiveLife, waitForLifeExit, pidAlive } = await import('./ended-life.ts')
const { pairReceipt, auditSubmissions, formatSubmissionIssues, readStubHooks, textHash } = await import('./stub-submission-audit.ts')
const { waitForCoveredReconnect, oldWorkerWakeAfterReceipt, installLifecycleTrace, reconnectLogProjection, reconnectWindowSummary } = await import('./shared-stub-lifecycle.ts')
// Runtime package loads belong inside run's redacted failure boundary, after
// setup's early return. Reporting must also work when loading AD itself fails.
let AgentDirectorError: typeof import('agent-director').AgentDirectorError | undefined
let submissionUnconfirmedFactsOf: typeof import('../../../src/ad-error-class.ts').submissionUnconfirmedFactsOf

// The redacted failure line's fixed step label and last bound AD row state.
let failureStep = 'prerequisites'
let failureState: string | undefined
// Observer-only failure metadata: fixed labels, validated commands and keys,
// counts, times and validated AD error facts. Never free-text error fields,
// pane text, message contents or tokens.
let failureFacts: Record<string, string | number> = {}

function requireFact(value: unknown, check: string): asserts value {
  if (!value) { failureFacts.check = check; throw new Error('shared stub prerequisite or binding failed') }
}
function noticeFact(check: string, value: unknown): asserts value {
  failureFacts.check = check
  requireFact(value, check)
}
// The exit barrier's own labels (ExitBarrierError.facts: its cause, tmux exit
// status and diagnostic label) name the underlying failure; failureMetadata
// still redacts any value outside its label set.
function barrierFacts(error: unknown): Record<string, string | number> {
  const facts = (error as { facts?: unknown } | null)?.facts
  if (!facts || typeof facts !== 'object') return { barrier: 'unlabelled' }
  // Only ended-life.ts's fact names; failureMetadata still redacts each value.
  const names = ['barrier', 'query', 'status', 'tmux', 'errno', 'session', 'process']
  return Object.fromEntries(Object.entries(facts).filter(([name, value]) =>
    names.includes(name) && (typeof value === 'string' || typeof value === 'number')))
}
function adFailureFacts(error: unknown): Record<string, string> {
  if (!AgentDirectorError || !(error instanceof AgentDirectorError)) return { err_name: 'none' }
  const name = error.errName
  const facts: Record<string, string> = { err_name: typeof name === 'string' && /^Err[A-Za-z0-9]{1,60}$/.test(name) ? name : 'invalid' }
  if (name === 'ErrSubmissionUnconfirmed') {
    const details = error.errDetails
    const outcome = details?.outcome, keys = details?.keys_sent
    facts.outcome = typeof outcome === 'string' && ['not_started', 'partial_input_unconfirmed', 'submission_unconfirmed', 'gateway_refused'].includes(outcome) ? outcome : 'invalid'
    facts.keys_sent = typeof keys === 'boolean' ? String(keys) : 'invalid'
  }
  return facts
}
function reconnectFailureFacts(error: unknown): Record<string, string | number> {
  const checks = ['reconnect-identity', 'reconnect-cursor', 'reconnect-state', 'reconnect-timeout',
    'reconnect-receipt', 'reconnect-restart-time', 'submission-before-mcp-reconnect']
  if (!(error instanceof Error) || !checks.includes(error.message)) return {}
  const out: Record<string, string | number> = { check: error.message }
  const facts = (error as Error & { facts?: Record<string, unknown> }).facts
  if (facts && ['deferred-by-old-worker-wake', 'worker-not-live', 'prior-worker-still-live',
    'new-mcp-connection-missing', 'controls-not-consumed'].includes(facts.cause as string)) out.cause = facts.cause as string
  for (const name of ['pid', 'connections', 'cursor', 'controls']) {
    if (typeof facts?.[name] === 'number' && Number.isSafeInteger(facts[name]) && facts[name] >= 0) out[name] = facts[name]
  }
  return out
}
function failureMetadata(): string | undefined {
  if (!Object.keys(failureFacts).length) return undefined
  const fields = Object.entries({ ...failureFacts, ad_state: failureState ?? 'unknown' })
  return 'shared-stub-permission: failure metadata ' + fields.map(([name, value]) => `${name}=${typeof value === 'number'
    ? (Number.isFinite(value) ? value : 'invalid')
    : (name === 'err_name' ? /^(?:Err[A-Za-z0-9]{1,60}|none|invalid)$/ : /^[a-z0-9_.:-]{1,64}$/).test(value) ? value : 'invalid'}`).join(' ')
}
function scratchPath(root: string, path: string, directory = false): string {
  requireFact(resolve(path).startsWith(root + sep), "scratch-path")
  const parent = realpathSync(directory ? path : join(path, '..'))
  requireFact(parent.startsWith(root + sep) || (!directory && parent === root), "scratch-parent")
  if (existsSync(path)) {
    const st = lstatSync(path)
    requireFact(!st.isSymbolicLink() && (directory ? st.isDirectory() : st.isFile()), "scratch-type")
  } else requireFact(!directory, "scratch-directory-absent")
  return path
}
function boundedText(path: string, absent = false, limit = 1024 * 1024,
  diagnostic?: (facts: Omit<import('./stub-submission-audit.ts').ReceiptQueueRead, 'file'>) => void): string {
  const started = diagnostic ? Date.now() : 0
  if (absent && !existsSync(path)) {
    try { diagnostic?.({ absent: true, read_started_at: started, read_finished_at: Date.now(),
      before: null, after: null, path_after: null, bytes: 0, complete_bytes: 0, last_line_complete: null }) }
    catch { /* observation only */ }
    return ''
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  let before: ReturnType<typeof fstatSync> | undefined, bytes: Buffer | undefined
  try {
    const st = fstatSync(fd)
    requireFact(st.isFile() && st.size <= limit, "bounded-file")
    before = st
    bytes = Buffer.alloc(st.size)
    requireFact(readSync(fd, bytes, 0, bytes.length, 0) === bytes.length, "bounded-read")
    return bytes.toString('utf8')
  } finally {
    if (diagnostic) {
      // Inspect the descriptor actually read and whether the path was replaced.
      // These best-effort facts never alter the bytes or the reader's verdict.
      try {
        const metadata = (st: ReturnType<typeof fstatSync> | undefined) => st ?
          { dev: Number(st.dev), ino: Number(st.ino), size: Number(st.size), mtime_ms: Number(st.mtimeMs) } : null
        let after: ReturnType<typeof fstatSync> | undefined, pathAfter: ReturnType<typeof lstatSync> | undefined
        try { after = fstatSync(fd) } catch { /* retain the other observations */ }
        try { pathAfter = lstatSync(path) } catch { /* retain the descriptor observations */ }
        diagnostic({ read_started_at: started, read_finished_at: Date.now(),
          before: metadata(before), after: metadata(after), path_after: metadata(pathAfter),
          bytes: bytes?.length ?? 0, complete_bytes: bytes ? bytes.lastIndexOf(10) + 1 : 0,
          last_line_complete: bytes ? bytes.length === 0 || bytes.at(-1) === 10 : null })
      } catch { /* observation only */ }
    }
    closeSync(fd)
  }
}
function appendControl(path: string, text: string): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NONBLOCK | constants.O_NOFOLLOW, 0o600)
  try {
    requireFact(fstatSync(fd).isFile() && fstatSync(fd).size < 1024 * 1024, "control-file")
    requireFact(writeSync(fd, text) === Buffer.byteLength(text), "control-write")
  } finally { closeSync(fd) }
}
async function retainQueueSnapshot(root: string, queuePath: string, archive: string, deadline: number): Promise<void> {
  const prior = scratchPath(root, archive)
  const observation = scratchPath(root, archive + '.receipt-observation.jsonl')
  const merged = scratchPath(root, archive + '.receipt-merged.jsonl')
  const live = boundedText(queuePath)
  const writeFile = (path: string, text: string) => {
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NONBLOCK | constants.O_NOFOLLOW, 0o600)
    try {
      requireFact(fstatSync(fd).isFile(), "snapshot-file")
      requireFact(writeSync(fd, text) === Buffer.byteLength(text), "snapshot-write")
    } finally { closeSync(fd) }
  }
  // A separate observation preserves the merger's one-acceptance-per-input
  // contract. Never append a second observation into an existing snapshot.
  writeFile(observation, live.slice(0, live.lastIndexOf('\n') + 1))
  writeFile(merged, '')
  const output = openSync(merged, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    requireFact(Date.now() < deadline, "snapshot-deadline")
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'fmk-texts.ts'), 'sharedQueueSnapshot',
      observation, ...(existsSync(prior) ? [prior] : [])], { stdin: 'ignore', stdout: output, stderr: 'ignore' })
    // The merge shares the existing submission deadline, with no new retry.
    const timer = setTimeout(() => child.kill(), deadline - Date.now())
    try { requireFact(await child.exited === 0, "snapshot-merge") }
    finally { clearTimeout(timer) }
    boundedText(merged)
    renameSync(merged, prior)
  } finally { closeSync(output) }
}
function writeNoticeEvidence(path: string, value: object, exclusive = false): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW |
    (exclusive ? constants.O_CREAT | constants.O_EXCL : 0), 0o600)
  try {
    requireFact(fstatSync(fd).isFile() && fstatSync(fd).size < 1024 * 1024, "evidence-file")
    // Append a small operation journal. An interrupted action stays requested;
    // neither it nor a previous successful action may be submitted twice.
    const text = JSON.stringify(value) + '\n'
    requireFact(writeSync(fd, text, fstatSync(fd).size, 'utf8') === Buffer.byteLength(text), "evidence-write")
  } finally { closeSync(fd) }
}
type NoticeClient = Pick<import('agent-director').Client, 'get' | 'sendKeys' | 'resume'>
async function noticeControl(client: NoticeClient, command: string, id: string, key: string, work: string,
  evidence: string, modes: string, stubText: string, bound: (row: Awaited<ReturnType<NoticeClient['get']>>) => void) {
  const read = async (deadline = Date.now() + 5000) => {
    failureFacts.check = 'ad-read'
    const get = () => client.get({ instance_id: id })
    // Preserve the existing final observation: one plain attempt at/after its deadline.
    const row = Date.now() >= deadline ? await get() : await readReceiptRow(get, deadline,
      error => isStoreBusyEnvelope(error, AgentDirectorError!),
      { now: () => Date.now(), sleep: ms => Bun.sleep(ms) })
    bound(row); return row
  }
  const first = await read()
  const clean = (row: typeof first) => noticeFact('clean-requests', row.permission_requests.length === 0 && row.unproven_requests.length === 0)
  const identity = { instance_id: id, session_id: first.session_id, key, work }
  let oldLife: ReturnType<typeof captureLiveLife>
  const save = (phase: string, row: typeof first, exclusive = false) =>
    writeNoticeEvidence(evidence, { ...identity, phase, state: row.state, last_seen_at: row.last_seen_at, old_life: oldLife }, exclusive)
  let startupResumed = false
  let coveredEndTaken: (() => boolean) | undefined
  let coveredResumeTaken: ((row: typeof first) => boolean) | undefined
  if (command === 'notice-end') {
    noticeFact('end-waiting', first.state === 'waiting'); clean(first)
    noticeFact('evidence-absent', !existsSync(evidence))
    // Take the literal from the verified fixture, not a second sentinel spelling.
    const sentinel = /^SENTINEL="([^"\r\n]+)"$/m.exec(stubText)?.[1]
    noticeFact('sentinel', sentinel)
    const readEndWaiting = async () => {
      const row = await read()
      noticeFact('end-fresh-session', row.session_id === first.session_id)
      noticeFact('end-fresh-waiting', row.state === 'waiting'); clean(row)
      failureFacts.check = 'end-live-life'
      try { return { row, life: captureLiveLife(row) } }
      catch (error) { Object.assign(failureFacts, barrierFacts(error)); throw error }
    }
    const { row: fresh, life } = await readEndWaiting()
    oldLife = life
    if (first.busy_send === 'covered') {
      noticeFact('end-route', fresh.busy_send === 'covered')
      const record = scratchPath(realpathSync(process.env.SCENARIO_ROOT!),
        join(modes, '..', `stub-claude-hooks.${first.session_id}.jsonl`))
      const before = boundedText(record, true), hash = textHash(sentinel)
      noticeFact('end-hook-history', !before || before.endsWith('\n'))
      coveredEndTaken = () => {
        const current = boundedText(record, true)
        noticeFact('end-hook-history', current.startsWith(before))
        return current.slice(before.length).split('\n').slice(0, -1).filter(Boolean).map(line => JSON.parse(line))
          .filter(h => h.command === 'covered-end-take-in' && h.event === 'FileChanged' &&
            h.instance_id === id && h.session_id === first.session_id && h.pid === oldLife.pid && h.text_hash === hash).length === 1
      }
    }
    save('end-requested', fresh, true)
    failureFacts.check = 'send-keys'
    try { await client.sendKeys({ instance_id: id, text: sentinel }) }
    catch (error) {
      // The production decoder requires the native error class and consistent
      // typed facts, including submission_confirmed=false and Enter not sent.
      // No other refusal grants another send; the second call has no retry
      // handler, and the operation journal remains a single end-requested entry.
      if (adFailureFacts(error).err_name !== 'ErrSubmissionUnconfirmed' ||
        submissionUnconfirmedFactsOf(error, 'text')?.kind !== 'not_started') throw error
      await readEndWaiting()
      failureFacts.check = 'send-keys'
      await client.sendKeys({ instance_id: id, text: sentinel })
    }
  } else {
    failureFacts.check = 'journal-read'
    const journal = boundedText(evidence)
    noticeFact('journal-shape', journal.endsWith('\n'))
    const events = journal.trim().split('\n').map(line => JSON.parse(line))
    noticeFact('journal-shape', events.length === 2 && events[0].phase === 'end-requested' && events[1].phase === 'ended')
    noticeFact('journal-states', events[0].state === 'waiting' && events[1].state === 'ended')
    noticeFact('journal-identity', events.every(event => event.instance_id === id && event.session_id === first.session_id &&
      event.key === key && event.work === work))
    oldLife = events[0].old_life
    noticeFact('journal-life', oldLife && oldLife.tmux_session_name === first.tmux_session_name &&
      typeof oldLife.tmux_session_id === 'string' && /^\$[0-9]+$/.test(oldLife.tmux_session_id) &&
      oldLife.tmux_socket === (first.tmux_socket ?? null) && Number.isSafeInteger(oldLife.pid) && oldLife.pid > 0 &&
      events.every(event => event.old_life?.tmux_session_name === oldLife.tmux_session_name &&
        event.old_life?.tmux_session_id === oldLife.tmux_session_id &&
        event.old_life?.tmux_socket === oldLife.tmux_socket && event.old_life?.pid === oldLife.pid))
    const stillEnded = first.state === 'ended' && events[1].last_seen_at === first.last_seen_at
    if (command === 'notice-ended') {
      noticeFact('ended-state', stillEnded); clean(first)
      console.log(JSON.stringify({ ...identity, state: first.state })); return
    }
    noticeFact('notice-command', command === 'notice-resume')
    if (first.state === 'ended') {
      noticeFact('ended-state', stillEnded); clean(first)
      // Displayed-state commands start reading at zero on resume. Keep their
      // evidence intact, but select ordinary receipts so no permission replays.
      appendControl(modes, 'at-once\t' + work + '\n')
      failureFacts.check = 'old-life-exit'
      try { await waitForLifeExit(oldLife) }
      catch (error) {
        failureStep = 'old life exit barrier'
        Object.assign(failureFacts, barrierFacts(error))
        throw new Error('old life exit barrier failed')
      }
      const fresh = await read()
      noticeFact('resume-fresh-ended', fresh.state === 'ended' && fresh.last_seen_at === first.last_seen_at); clean(fresh)
      if (first.busy_send === 'covered') {
        noticeFact('resume-route', fresh.busy_send === 'covered')
        const root = realpathSync(process.env.SCENARIO_ROOT!)
        const record = scratchPath(root, join(modes, '..', `stub-claude-hooks.${first.session_id}.jsonl`))
        const queuePath = scratchPath(root, join(process.env.SLACK_STATE_DIR!, 'queue', key + '.jsonl'))
        const records = (text: string) => text.split('\n').slice(0, -1).filter(Boolean).map(line => JSON.parse(line))
        const before = boundedText(record, true), resumedAt = Date.now()
        noticeFact('resume-hook-history', !before || before.endsWith('\n'))
        const earlierRequests = new Set(records(boundedText(queuePath, true))
          .filter(r => r.kind === 'submitted').map(r => r.delivery_request_id))
        let worker: ReturnType<typeof captureLiveLife> | undefined
        coveredResumeTaken = row => {
          failureFacts.check = 'resume-live-life'
          const live = captureLiveLife(row)
          noticeFact('resume-worker', live.pid !== oldLife.pid && live.tmux_session_id !== oldLife.tmux_session_id &&
            (!worker || (live.pid === worker.pid && live.tmux_session_id === worker.tmux_session_id)))
          worker = live
          const current = boundedText(record, true)
          noticeFact('resume-hook-history', current.startsWith(before))
          const hooks = records(current.slice(before.length)).filter(h => h.command === 'covered-take-in' &&
            h.event === 'FileChanged' && h.instance_id === id && h.session_id === first.session_id && h.pid === live.pid)
          const queue = records(boundedText(queuePath, true))
          // A new AD request intent binds the exact part to this conversation;
          // the worker's decoded FileChanged body independently proves take-in.
          return queue.some(r => r.kind === 'submitted' && r.instance_id === id && r.session_id === first.session_id &&
            typeof r.delivery_request_id === 'string' && !!r.delivery_request_id && !earlierRequests.has(r.delivery_request_id) &&
            typeof r.caller_uuid === 'string' && !!r.caller_uuid && Number.isFinite(r.at) && r.at >= resumedAt &&
            Number.isSafeInteger(r.part) && r.part > 0 &&
            !queue.some(other => other.kind === 'refused' && other.seq === r.seq && other.attempt === r.attempt) &&
            queue.some(fixed => fixed.kind === 'fixed' && fixed.seq === r.seq && typeof fixed.parts?.[r.part - 1] === 'string' &&
              hooks.some(h => h.text_hash === textHash(fixed.parts[r.part - 1]) && Number.isFinite(Number(h.at)) && Number(h.at) * 1000 >= r.at)))
        }
      }
      save('resume-requested', fresh)
      // AD owns the launch and refuses any still-held/conflicting session. Any
      // error (including an uncertain create) fails without automatic retry.
      failureFacts.check = 'resume-call'
      await client.resume({ instance_id: id, delivery: 'busy_send' })
    } else {
      // A server start resumes an ended row itself, in the same conversation
      // (bound above). Observe that launch to waiting; never resume it again.
      // Its stub must already run ordinary receipts, or controls would replay.
      startupResumed = true
      const selected = boundedText(modes).split('\n').filter(line => line.split('\t')[1] === work).at(-1)
      noticeFact('startup-resume-mode', selected === 'at-once\t' + work)
      noticeFact('startup-resume-state', first.state === 'pending' ||
        (['working', 'waiting'].includes(first.state) && first.last_seen_at !== events[1].last_seen_at))
      clean(first)
    }
  }
  const wanted = command === 'notice-end' ? 'ended' : 'waiting'
  const passing = command === 'notice-end' ? ['waiting'] : startupResumed ? ['pending', 'working'] : ['ended', 'pending']
  // One last read at the deadline, so a transition during the final sleep is
  // seen rather than reported as unobserved.
  const deadline = Date.now() + 20000
  let last: boolean
  do {
    last = Date.now() >= deadline
    const row = await read(deadline)
    if (row.state === wanted) {
      clean(row)
      save(command === 'notice-end' ? 'ended' : 'resumed', row)
      console.log(JSON.stringify({ ...identity, state: row.state }))
      return
    }
    if (command === 'notice-end' && row.state === 'working' && coveredEndTaken) {
      noticeFact('end-take-in', row.busy_send === 'covered' && coveredEndTaken())
      clean(row)
    } else if (command === 'notice-resume' && !startupResumed && row.state === 'working' && coveredResumeTaken) {
      noticeFact('resume-take-in', row.busy_send === 'covered' && coveredResumeTaken(row))
      clean(row)
    } else noticeFact('transition-state', passing.includes(row.state))
    if (!last) await Bun.sleep(100)
  } while (!last)
  failureFacts.check = 'transition-timeout'
  throw new Error('notice worker transition not observed')
}
/** A restart can defer its reconnect until the held head fires Stop. Observe
 * that owner's new launch/connection before the next strict receipt call. */
async function reconnectControl(client: Pick<NoticeClient, 'get'>, command: string, first: any,
  root: string, bin: string, work: string, key: string, evidenceArg: string, receiptArg?: string) {
  if (first.busy_send !== 'covered') { console.log('legacy'); return }
  const { lifecycleProjection } = await import('./shared-stub-lifecycle.ts')
  const evidence = scratchPath(root, evidenceArg), tracePath = scratchPath(root, evidence + '.trace.jsonl')
  const control = scratchPath(root, join(bin, `stub-claude-hooks.${first.session_id}`))
  const mcp = scratchPath(root, join(bin, `stub-mcp-sessions.${textHash(work)}.jsonl`))
  const callTrace = scratchPath(root, join(root, 'evidence/covered-lifecycle.jsonl'))
  const receipt = receiptArg ? JSON.parse(receiptArg) as import('./shared-stub-lifecycle.ts').ReconnectReceipt : undefined
  const seen = new Set<string>()
  const observations: Record<string, unknown>[] = []
  let priorLife: { pid: number; launch: string } | undefined
  const trace = (value: object) => {
    const safe = lifecycleProjection(value as Record<string, unknown>)
    observations.push(safe)
    const line = JSON.stringify(safe)
    appendControl(tracePath, line + '\n')
    console.error('stub-lifecycle: ' + line)
  }
  const rows = (text: string) => text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
  const saveSummary = (summary: object) => {
    const path = scratchPath(root, evidence + '.summary.json'), temp = scratchPath(root, path + '.tmp')
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NONBLOCK | constants.O_NOFOLLOW, 0o600)
    try {
      requireFact(fstatSync(fd).isFile(), "summary-file")
      const text = JSON.stringify(summary) + '\n'
      requireFact(writeSync(fd, text) === Buffer.byteLength(text), "summary-write")
    } finally { closeSync(fd) }
    renameSync(temp, path)
    console.error('stub-lifecycle-summary: ' + JSON.stringify(summary))
  }
  let observeBy: number | undefined
  const observe = async (initial?: any): Promise<import('./shared-stub-lifecycle.ts').LifecycleSnapshot> => {
    const deadline = observeBy ?? Date.now() + 5000
    const get = () => client.get({ instance_id: first.instance_id })
    // The owner's final observation remains one plain attempt, including a busy failure.
    const row = initial ?? (Date.now() >= deadline ? await get() : await readReceiptRow(get, deadline,
      error => isStoreBusyEnvelope(error, AgentDirectorError!),
      { now: () => Date.now(), sleep: ms => Bun.sleep(ms) }))
    failureState = ['waiting', 'working', 'ask_user', 'check_permission', 'pending', 'missing', 'ended'].includes(row.state) ? row.state : 'invalid'
    requireFact(row.instance_id === first.instance_id && row.agent === 'claude' && row.busy_send === 'covered', "reconnect-row")
    const identity = { instance_id: row.instance_id, session_id: row.session_id, state: row.state,
      cwd: realpathSync(row.cwd), labels: { persona: row.labels?.persona, service: row.labels?.service } }
    requireFact(identity.cwd === work && identity.labels.persona === key && identity.labels.service === 'cscb', "reconnect-binding")
    if (priorLife) trace({ event: 'prior-worker', at: Date.now(), pid: priorLife.pid, launch: priorLife.launch,
      process: pidAlive(priorLife.pid) ? 'alive' : 'gone' })
    let life: { pid: number; launch: string } | undefined
    if (['waiting', 'working', 'ask_user', 'check_permission'].includes(row.state)) {
      try { const live = captureLiveLife(row); life = { pid: live.pid, launch: live.tmux_session_id } }
      catch { trace({ event: 'life-unavailable', at: Date.now(), state: row.state }) }
    }
    const controlsText = boundedText(control, true)
    const controls = controlsText.split('\n').slice(0, -1).length
    const cursorText = boundedText(scratchPath(root, control + '.cursor'), true)
    requireFact(cursorText === '' && controls === 0 || /^(0|[1-9][0-9]{0,8})\n$/.test(cursorText), "reconnect-control-cursor")
    const cursor = cursorText ? Number(cursorText.trim()) : 0
    const connections = rows(boundedText(mcp, true)).filter(r => r.event === 'connected').map(r => {
      requireFact(typeof r.session_id === 'string' && /^[a-f0-9-]{36}$/.test(r.session_id), "reconnect-mcp-session")
      let worker = 0
      if (Number.isSafeInteger(r.pid) && r.pid > 0) {
        try {
          const stat = readFileSync(`/proc/${r.pid}/stat`, 'utf8'), fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')
          if (fields[0] !== 'Z') worker = Number(fields[1])
        } catch {} // An old MCP child may already have exited.
      }
      return { session_id: r.session_id, worker }
    })
    const hooks = rows(boundedText(scratchPath(root, control + '.jsonl'), true))
    for (const hook of hooks) {
      const projected = lifecycleProjection({ event: 'hook', ...hook })
      const line = JSON.stringify(projected)
      if (!seen.has(line)) { seen.add(line); trace(projected) }
    }
    for (const call of rows(boundedText(callTrace, true, 4 * 1024 * 1024)).filter(r => r.instance_id === first.instance_id)) {
      const projected = lifecycleProjection({ event: 'ad-call', ...call }), line = JSON.stringify(projected)
      if (!seen.has(line)) { seen.add(line); trace(projected) }
    }
    // Read submissions before their connection-log cutoff. A registration
    // and legal submission between reads can then only leave the queue
    // snapshot behind, never combine a new submission with an older cutoff.
    const queue = receipt ? rows(boundedText(scratchPath(root, join(process.env.SLACK_STATE_DIR!, 'queue', `${key}.jsonl`)), true)) : []
    const serverLog = scratchPath(root, join(process.env.SLACK_STATE_DIR!, 'server.log'))
    let reconnectedAt: number | undefined
    for (const line of boundedText(serverLog, true, 16 * 1024 * 1024).split('\n').slice(0, -1)) {
      // Only the timestamp of this persona's registered MCP connection. No
      // raw log text enters observations, errors or the saved mark.
      if (receipt && line.includes('[slack] Session connected: persona ') && line.includes(` (key=${key}) cwd=`)) {
        const stamp = /^\[([^\]]+)\]/.exec(line)?.[1], at = stamp ? Date.parse(stamp) : NaN
        if (Number.isFinite(at) && at >= receipt.restart_at) reconnectedAt ??= at
      }
      for (const projected of reconnectLogProjection(line, key)) {
        const safe = JSON.stringify(projected)
        if (!seen.has(safe)) { seen.add(safe); trace(projected) }
      }
    }
    return { row: identity, life, connections, controls, cursor, observedAt: Date.now(),
      hooks: hooks.map(h => ({ ...lifecycleProjection(h), instance_id: h.instance_id === first.instance_id ? first.instance_id : 'foreign' })),
      submittedAt: queue.filter(r => r.kind === 'submitted').map(r => r.at), reconnectedAt }
  }
  const saveRead = (s: import('./shared-stub-lifecycle.ts').LifecycleSnapshot) => trace(lifecycleProjection({
    event: 'ad-read', at: Date.now(), state: s.row.state, session_id: s.row.session_id,
    pid: s.life?.pid, launch: s.life?.launch, controls: s.controls, cursor: s.cursor,
    connections: s.connections.length,
  }))
  if (command === 'reconnect-mark') {
    requireFact(!existsSync(evidence), "reconnect-mark-absent")
    const before = await observe(first)
    requireFact(before.life && !['pending', 'ended', 'missing'].includes(first.state), "reconnect-mark-life")
    saveRead(before)
    const { hooks: _hooks, submittedAt: _submitted, reconnectedAt: _reconnected, ...mark } = before
    writeNoticeEvidence(evidence, mark, true)
  } else {
    const saved = rows(boundedText(evidence))
    requireFact(saved.length === 1 && saved[0].row?.instance_id === first.instance_id && saved[0].row?.cwd === work, "reconnect-mark-binding")
    const before = saved[0]
    priorLife = before.life
    let last: import('./shared-stub-lifecycle.ts').LifecycleSnapshot | undefined
    try {
      if (command === 'reconnect-observe') { last = await observe(first); saveRead(last) }
      else {
        const after = await waitForCoveredReconnect(before, { observe, trace: s => { last = s; saveRead(s) },
          now: () => {
            const now = Date.now()
            observeBy ??= now + 20000 // Same start and default window as waitForCoveredReconnect.
            return now
          }, sleep: ms => Bun.sleep(ms), restartAt: receipt?.restart_at,
          afterReceipt: command === 'reconnect-tail' ? receipt : undefined })
        requireFact(after.row.session_id === before.row.session_id, "reconnect-session")
        if (command === 'reconnect-tail') {
          console.log(oldWorkerWakeAfterReceipt(before, after, receipt!) ? 'old-wake' : 'reconnected')
          return
        }
      }
    } finally {
      // Collect even when the barrier fails. This journal is ours, beside the
      // scratch stub; AD is consulted only through the existing client verbs.
      // A diagnostic failure cannot change the barrier/receipt's verdict.
      try {
        const exits = rows(boundedText(scratchPath(root, join(bin, 'stub-claude-exits.jsonl')), true, 65536))
        const summary = reconnectWindowSummary({ covered: true, before, after: last,
          from: before.observedAt, to: Date.now(), exits, observations })
        saveSummary(summary!)
      } catch {
        try { saveSummary({ collection: 'unavailable' }) }
        catch { console.error('stub-lifecycle-summary: {"collection":"unavailable"}') }
      }
    }
  }
  console.log('covered')
}
async function run() {
  failureStep = 'prerequisites'
  failureState = undefined
  failureFacts = {}
  const [binArg, command, workArg, key, token, archive] = process.argv.slice(2)
  requireFact(binArg && workArg && ['setup', 'permission-1', 'permission-2', 'receipt', 'outcome',
    'complete-1', 'complete-2', 'notice-setup', 'notice-end', 'notice-ended', 'notice-resume', 'reconnect-mark', 'reconnect-wait', 'reconnect-observe', 'reconnect-tail'].includes(command), "arguments")
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  const bin = realpathSync(scratchPath(root, binArg, true))
  const work = realpathSync(scratchPath(root, workArg, true))
  const tmp = realpathSync(scratchPath(root, process.env.TMPDIR!, true))
  requireFact(tmp.startsWith(root + sep), "scratch-tmp")
  const stub = scratchPath(root, join(bin, 'claude'))
  const stubText = boundedText(stub)
  requireFact(stubText === readFileSync(join(import.meta.dir, 'stub-claude.sh'), 'utf8'), "stub-identity")
  const modes = scratchPath(root, join(bin, 'stub-claude-modes'))
  if (command === 'setup' || command === 'notice-setup') {
    requireFact(!key && !/[\r\n\t]/.test(work), "setup-arguments")
    const mode = command === 'setup' ? 'displayed-states' : 'at-once'
    appendControl(modes, mode + '\t' + work + '\n')
    console.log(JSON.stringify({ mode, work }))
    return
  }
  requireFact(key && /^[a-z0-9_]+$/.test(key), "persona-key")
  const selected = boundedText(modes).split('\n').filter(line => line.split('\t')[1] === work).at(-1)
  const notice = command.startsWith('notice-')
  if (notice) requireFact(process.argv.slice(2).length === 5, "notice-arguments")
  requireFact(selected === 'displayed-states\t' + work || (notice && selected === 'at-once\t' + work), "selected-mode")
  const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
  const { personaInstanceId } = await import(join(pkg, 'src/persona-identity.ts'))
  const { redactSlackLogText } = await import(join(pkg, 'src/slack-log-redaction.ts'))
  if (notice) {
    failureStep = 'notice prerequisites'
    const stateDir = scratchPath(root, process.env.SLACK_STATE_DIR!, true)
    const configPath = scratchPath(root, join(stateDir, 'config.json'))
    const recordPath = scratchPath(root, join(stateDir, 'config.json.last-applied'))
    const { parseSharedChannelState, sharedAppliedConfig } = await import(join(pkg, 'src/shared-channels.ts'))
    const state = parseSharedChannelState(Buffer.from(boundedText(recordPath)), recordPath, { sourcePath: configPath })
    requireFact(state, "applied-state")
    const applied = sharedAppliedConfig(state, configPath)
    requireFact(applied.session_restart_delay === 0 && applied.personas.some((p: any) =>
      p.key === key && realpathSync(p.working_directory) === work), "automatic-restarts-off")
    requireFact(token && !resolve(token).startsWith(realpathSync(stateDir) + sep), "notice-evidence-path")
    scratchPath(root, token)
    const evidenceParent = realpathSync(join(token, '..')), realState = realpathSync(stateDir)
    requireFact(evidenceParent !== realState && !evidenceParent.startsWith(realState + sep), "notice-evidence-parent")
  }
  failureStep = 'agent-director client'
  const { Client, AgentDirectorError: NativeAgentDirectorError } = await import(import.meta.resolve('agent-director', join(pkg, 'src/agent-director-client.ts')))
  AgentDirectorError = NativeAgentDirectorError
  if (command === 'notice-end') {
    failureStep = 'agent-director error classifier'
    const classifier = await import(join(pkg, 'src/ad-error-class.ts'))
    submissionUnconfirmedFactsOf = classifier.submissionUnconfirmedFactsOf
  }
  failureStep = 'agent-director client'
  const client = await Client.create({ createIfMissing: false, callTimeoutMs: 5000,
    logger: { debug() {}, info() {}, warn() {}, error() {} } })
  try {
    // Only this helper's client is instrumented, after its image/scratch guards.
    // Scenarios without a recovery evidence directory retain their normal path.
    if (existsSync(join(root, 'evidence'))) {
      const callTrace = scratchPath(root, join(root, 'evidence/covered-lifecycle.jsonl'))
      installLifecycleTrace(client, row => appendControl(callTrace, JSON.stringify(row) + '\n'))
    }
    const id = personaInstanceId(key)
    failureStep = 'session binding'
    const first = await readReceiptRow(() => client.get({ instance_id: id }), Date.now() + 5000,
      error => isStoreBusyEnvelope(error, AgentDirectorError!),
      { now: () => Date.now(), sleep: ms => Bun.sleep(ms) })
    const session = first.session_id
    requireFact(/^[a-f0-9-]{36}$/.test(session), "session-id")
    if (command.startsWith('reconnect-')) {
      failureStep = 'covered reconnect observer'
      requireFact(token && (archive ? ['reconnect-tail', 'reconnect-wait'].includes(command) && process.argv.slice(2).length === 6 :
        command !== 'reconnect-tail' && process.argv.slice(2).length === 5), "reconnect-arguments")
      await reconnectControl(client, command, first, root, bin, work, key, token, archive)
      return
    }
    const bind = (row: typeof first) => {
      failureState = typeof row?.state === 'string' && /^[a-z_]{1,32}$/.test(row.state) ? row.state : 'invalid'
      requireFact(row.instance_id === id && row.session_id === session && row.agent === 'claude' &&
        row.labels.persona === key && row.labels.service === 'cscb' && realpathSync(row.cwd) === work &&
        (notice || !['pending', 'missing', 'ended'].includes(row.state)), "session-binding")
      return row
    }
    bind(first)
    failureStep = 'transcript identity'
    const transcript = boundedText(first.jsonl_path)
    requireFact(transcript.split('\n').filter(Boolean).some(line => {
      const row = JSON.parse(line)
      return row.type === 'summary' && row.summary === 'stub-claude session' && row.leafUuid === session
    }), "transcript-marker")
    if (notice) {
      // Stub transcript convention is fixture identity evidence, never a source
      // of readiness. Preserve AD's actual reference and same session on resume.
      const expected = join(process.env.HOME!, '.claude', 'projects', work.replace(/[/._]/g, '-'), session + '.jsonl')
      requireFact(realpathSync(first.jsonl_path) === realpathSync(expected), "transcript-path")
      failureStep = 'notice control'
      failureFacts = { command, key }
      await noticeControl(client, command, id, key, work, token!, modes, stubText, row => {
        bind(row)
        requireFact(row.jsonl_path === first.jsonl_path, "transcript-unchanged")
      })
      return
    }
    if (command === 'outcome') {
      failureStep = 'permission outcome'
      requireFact(token, "outcome-token")
      const result = await client.getPermission({ request_token: token })
      // A token must first have been observed for this exact scratch session.
      const observed = scratchPath(root, join(bin, `stub-claude-hooks.${session}.observed`))
      requireFact(boundedText(observed).split('\n').includes(token), "outcome-observed")
      bind(await readReceiptRow(() => client.get({ instance_id: id }), Date.now() + 5000,
      error => isStoreBusyEnvelope(error, AgentDirectorError!),
      { now: () => Date.now(), sleep: ms => Bun.sleep(ms) }))
      console.log(JSON.stringify({ instance_id: id, session_id: session, request_token: token,
        decision: result.decision, delivery: result.delivery }))
      return
    }
    const complete = command.startsWith('complete-')
    failureStep = 'hook control files'
    requireFact(complete ? token : command === 'receipt' || !token, "control-token")
    const control = scratchPath(root, join(bin, `stub-claude-hooks.${session}`))
    const record = scratchPath(root, control + '.jsonl')
    const observed = scratchPath(root, control + '.observed')
    for (const n of ['1', '2']) for (const suffix of ['out', 'err']) scratchPath(root, `${control}.${n}.${suffix}`)
    const commands = boundedText(control, true).split('\n').filter(Boolean)
    if (command !== 'receipt') requireFact(!commands.includes(command), "control-not-repeated")
    const records = () => boundedText(record, true).split('\n').filter(Boolean).map(line => JSON.parse(line))
    // Each read keeps only record counts, its time and the last record's time.
    const observe = () => {
      const all = records(), at = all.at(-1)?.at
      Object.assign(failureFacts, { submitted: all.filter(r => r.command === 'submitted').length,
        receipt: all.filter(r => r.command === 'receipt' || first.busy_send === 'covered' && r.command === 'receipt-only').length,
        wake_stops: all.filter(r => r.event === 'Stop' && ['receipt', 'stop', 'ordinary-stop'].includes(r.command)).length, records_read_at: Date.now(),
        last_record_at: at === undefined ? 'absent' : typeof at === 'string' && /^\d{1,12}(\.\d{1,9})?$/.test(at) ? at : 'invalid' })
      return all
    }
    const released = (r: any) => r.command === 'receipt' || first.busy_send === 'covered' && r.command === 'receipt-only'
    const prior = records().filter(r => command === 'receipt' ? released(r) : r.command === command).length
    failureFacts = { command, prior, bound: 'submission', deadline_ms: 20000 }
    const waitStarted = Date.now(), deadline = waitStarted + 20000
    let releaseHash: string | undefined
    if (command === 'receipt') {
      // A durable queue ACK can precede typing. Wait for this stub's recorded
      // submission, never a pane. A previously queued, unobserved release is
      // not retried: it might still execute.
      requireFact(commands.filter(c => c === 'receipt' || c.startsWith('receipt:') || first.busy_send === 'covered' && c === 'receipt-only').length === prior, "receipt-control-count")
      const queuePath = scratchPath(root, join(process.env.SLACK_STATE_DIR!, 'queue', `${key}.jsonl`))
      const queue = (reads: import('./stub-submission-audit.ts').ReceiptQueueRead[]) => [queuePath, ...(archive ? [scratchPath(root, archive)] : [])].flatMap(path => {
        const text = boundedText(path, true, 1024 * 1024, facts => reads.push({ file: path === queuePath ? 'live' : 'archive', ...facts }))
        return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
      })
      const target = token ? JSON.parse(token) : undefined
      if (target) requireFact(typeof target.channel === 'string' && typeof target.ts === 'string', "receipt-target")
      const held = async () => {
        const readOrder: import('./stub-submission-audit.ts').ReceiptPairingEvidence['read_order'] = []
        const queueReads: import('./stub-submission-audit.ts').ReceiptQueueRead[] = []
        failureFacts.held_read = 'hooks'
        failureFacts.read_instability ??= 0
        const localStart = Date.now(), current = observe()
        readOrder.push({ stage: 'local-hooks', started_at: localStart, finished_at: Date.now() })
        failureFacts.held_read = 'queue'
        const queueStart = Date.now(), rows = queue(queueReads)
        readOrder.push({ stage: 'queue', started_at: queueStart, finished_at: Date.now() })
        const allStart = Date.now()
        let all = current
        if (first.busy_send === 'covered') {
          failureFacts.held_read = 'hooks'
          try { all = await readStubHooks(root, id) }
          catch (error) {
            if ((error as { evidenceReason?: string } | null)?.evidenceReason !== 'read-instability') throw error
            failureFacts.read_instability = Number(failureFacts.read_instability) + 1
            return undefined // Existing 100 ms poll and 20 s deadline apply.
          }
        }
        readOrder.push({ stage: first.busy_send === 'covered' ? 'all-session-hooks' : 'reuse-local-hooks',
          started_at: allStart, finished_at: Date.now() })
        // The scenario archive preserves accepts removed by compaction.
        if (archive) {
          failureFacts.held_read = 'audit'
          const issues = auditSubmissions(rows, all)
          for (const line of formatSubmissionIssues(issues)) console.error(line)
          requireFact(!issues.length, "submission-audit")
        }
        failureFacts.held_read = 'pair'
        try { return pairReceipt(rows, all, target, first, {
          local_hooks: current, read_order: readOrder, queue_reads: queueReads, redact: redactSlackLogText,
        }) }
        catch (error) {
          failureFacts.held_read = 'audit'
          const issues = (error as { issues?: import('./stub-submission-audit.ts').SubmissionIssue[] }).issues ?? auditSubmissions(rows, all)
          for (const line of formatSubmissionIssues(issues)) console.error(line)
          failureFacts.held_read = 'pair'
          const reason = (error as Error).message.split(' ')[0]!
          failureFacts.pairing = /^[a-z-]+$/.test(reason) ? reason : 'invalid'
          throw error
        }
      }
      failureStep = 'receipt: no submitted record'
      let submission
      while (!(submission = await held())) {
        failureFacts.elapsed_ms = Date.now() - waitStarted
        requireFact(Date.now() < deadline, "receipt-submission-timeout")
        bind(await readReceiptRow(() => client.get({ instance_id: id }), deadline,
          error => isStoreBusyEnvelope(error, AgentDirectorError!),
          { now: () => Date.now(), sleep: ms => Bun.sleep(ms) }))
        failureFacts.ad_read_at = Date.now()
        await Bun.sleep(100)
      }
      releaseHash = submission.text_hash
      requireFact(releaseHash && /^[a-f0-9]{64}$/.test(releaseHash), "receipt-hash")
      // Publish one validated snapshot before this release can permit compaction.
      if (archive) await retainQueueSnapshot(root, queuePath, archive, deadline)
    }
    if (complete) {
      // Only this session's observed request, decided allow and delivered to
      // its registered hook, may end the simulated turn.
      failureStep = 'completion permission'
      requireFact(commands.includes(`permission-${command.slice(-1)}`), "permission-control")
      requireFact(boundedText(observed).split('\n').includes(token!), "permission-observed")
      const result = await client.getPermission({ request_token: token })
      requireFact(result.request_token === token && result.decision === 'allow' && result.delivery === 'delivered' &&
        JSON.parse(result.tool_input).command === `printf fixture-${command.slice(-1)}`, "permission-allow-delivered")
      // AD's Stop proves a request's dialog gone only when the request was
      // recorded in an earlier whole second than the hook started (its turn-end
      // cut). A Stop in that same second leaves it unproven, and AD refuses
      // every later send-keys to this worker (ErrDialogMaybeOpen).
      const recorded = Date.parse(result.requested_at)
      requireFact(Number.isFinite(recorded), "permission-time")
      const later = Math.floor(recorded / 1000) * 1000 + 1000
      while (Date.now() < later) await Bun.sleep(later - Date.now())
    }
    // A completion's waiting must follow its Stop, never precede it.
    failureStep = 'control append'
    requireFact(!complete || bind(await readReceiptRow(() => client.get({ instance_id: id }), Date.now() + 5000,
      error => isStoreBusyEnvelope(error, AgentDirectorError!),
      { now: () => Date.now(), sleep: ms => Bun.sleep(ms) })).state !== 'waiting', "completion-not-waiting")
    bind(await readReceiptRow(() => client.get({ instance_id: id }), Date.now() + 5000,
      error => isStoreBusyEnvelope(error, AgentDirectorError!),
      { now: () => Date.now(), sleep: ms => Bun.sleep(ms) }))
    appendControl(control, (releaseHash ? `receipt:${releaseHash}` : command) + '\n')
    failureStep = 'registered hook evidence'
    // The appended control's evidence has its own bound, not what the
    // submission wait left. One last pass after it expires reads the records
    // again for diagnostics; no AD read starts once that bound has expired.
    const started = Date.now(), observeBy = started + 20000
    Object.assign(failureFacts, { bound: 'observation', elapsed_ms: 0 })
    let last: boolean
    do {
      last = Date.now() >= observeBy
      const events = observe().filter(r => command === 'receipt' ? released(r) : r.command === command)
      requireFact(events.length <= prior + 1, "control-event-count")
      if (last) break
      const row = bind(await readReceiptRow(() => client.get({ instance_id: id }), observeBy,
        error => isStoreBusyEnvelope(error, AgentDirectorError!),
          { now: () => Date.now(), sleep: ms => Bun.sleep(ms) }))
      Object.assign(failureFacts, { ad_read_at: Date.now(), elapsed_ms: Date.now() - started })
      if (events.length === prior + 1) {
        requireFact(events.at(-1).instance_id === id && events.at(-1).session_id === session, "control-event-binding")
        if (command === 'receipt') {
          requireFact(events.at(-1).text_hash === releaseHash, "receipt-event-hash")
          const event = events.at(-1)
          if (first.busy_send === 'covered') requireFact(Number.isSafeInteger(event.pid) && event.pid > 0 &&
            typeof event.at === 'string' && /^\d{1,16}(?:\.\d{1,9})?$/.test(event.at), 'receipt-event-life')
          console.log(JSON.stringify({ instance_id: id, session_id: session, command, state: row.state,
            ...(first.busy_send === 'covered' ? { pid: event.pid, at: event.at, text_hash: releaseHash } : {}),
            wake_ended: events.at(-1).event === 'Stop', covered: first.busy_send === 'covered' }))
          return
        }
        if (complete) {
          requireFact(events.at(-1).event === 'Stop', "completion-stop")
          if (row.state === 'waiting') {
            console.log(JSON.stringify({ instance_id: id, session_id: session, command, request_token: token, state: row.state }))
            return
          }
        } else {
          const requests = row.permission_requests.filter((r: any) => JSON.parse(r.tool_input).command === `printf fixture-${command.slice(-1)}`)
          if (requests.length === 1) {
            const request = requests[0]
            appendControl(observed, request.request_token + '\n')
            console.log(JSON.stringify({ instance_id: id, session_id: session, command, request_token: request.request_token, delivery: request.delivery }))
            return
          }
          requireFact(requests.length === 0, "permission-request-count")
        }
      }
      if (!last) await Bun.sleep(100)
    } while (!last)
    throw new Error('registered hook not observed')
  } finally { await client.close() }
}

const watchdog = setTimeout(() => {
  console.error(`FAIL: shared-stub-permission: overall deadline (step=${failureStep} state=${failureState ?? 'unknown'})`)
  const metadata = failureMetadata(); if (metadata) console.error(metadata)
  process.exit(1)
}, 30000)
try { await run() }
catch (error) {
  Object.assign(failureFacts, adFailureFacts(error))
  Object.assign(failureFacts, { check: failureFacts.check ?? failureStep.replace(/[^a-z0-9]+/g, '-') }, reconnectFailureFacts(error))
  console.error(`FAIL: shared-stub-permission: prerequisites, session binding or registered hook evidence failed (step=${failureStep} state=${failureState ?? 'unknown'})`)
  const metadata = failureMetadata(); if (metadata) console.error(metadata)
  process.exitCode = 1
}
finally { clearTimeout(watchdog) }
