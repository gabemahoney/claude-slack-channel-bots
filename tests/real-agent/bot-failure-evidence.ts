/** Test 78 failure snapshots and slow-turn diagnostics. Importing performs no I/O or native calls. */
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { BOT_GOAL_HELPER_FILE, botGoalHelperJournal, BOT_LEGS, BOT_SLACK_TOOLS, botAssertionState, botSelector, botReadinessReason, botShimOptions, recentReasons } from '../integration/fixtures/codex-bot-records.ts'
import { shimCommand, shimWords } from '../integration/fixtures/transcript-receipts.ts'
import { readCodexCapture, type CodexCaptureScan } from './codex-guards.ts'
import { projectCodexRollout } from './codex-evidence.ts'
import { debugLogRedactor } from './real-debug-log.ts'
import { scrubDiagnosticText, isCredentialDetectorFault } from './ai-failure-diagnostics.ts'

import type { BotRetentionFailureClass, BotScanFacts } from './codex-bot-catalogue.ts'

export const BOT_FAILURE_DIRECTORY = 'test-78-fmk-real-codex-bot.sh.evidence'
export const BOT_FAILURE_FILE_BYTES = 1024 * 1024
export const BOT_FAILURE_TOTAL_BYTES = 4 * 1024 * 1024
export const BOT_FAILURE_MAX_FILES = 128
// Strict-leg writers always create these raw streams; queue-journal is the
// selected saved observation or its live own-queue fallback. Both AD answers,
// the bound rollout set and the admitted tree must also be inspectable.
export const BOT_PROBE_REQUIRED_INPUTS = ['reasons', 'stub-record', 'queue-journal', 'bindings', 'server-log', 'shim-log',
  'send-exit-log', 'launch-args', 'bot-tree', 'ad-codex', 'ad-peer', 'rollout'] as const
// A journal observation exists only after an assertion failure; additional
// Bot files are scenario-dependent. Present admitted files are still required
// to scan. Rollout tails are derived and normally absent for short turns.
export const BOT_PROBE_OPTIONAL_INPUTS = ['journal-observation', 'additional-bot-files', 'rollout-tail'] as const

const WITHHELD = '[evidence unavailable or over limit]\n'

// Only reviewed identifiers leave scratch. In particular, never trust a
// plausible-looking method, tool name, error string or approval from a row.
const SLACK_METHODS = new Set([
  'apps.connections.open', 'auth.test', 'bots.info', 'users.info', 'users.conversations',
  'chat.postMessage', 'chat.postEphemeral', 'chat.update', 'chat.delete', 'conversations.open',
  'conversations.info', 'conversations.history', 'conversations.replies', 'reactions.add',
  'reactions.remove', 'files.getUploadURLExternal', 'files.completeUploadExternal',
])
const NATIVE_TOOLS = ['exec', 'exec_command', 'write_stdin', 'apply_patch', 'shell', 'shell_command', 'update_plan',
  'request_user_input', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource', 'tool_search']
export const BOT_FAILURE_SUMMARY_ROWS = 512

const JOURNAL_KINDS = new Set(['accepted', 'fixed', 'sent', 'submitted', 'submission-blocked', 'refused',
  'delivered', 'legacy-launch-observed', 'reply-reminder', 'noticed', 'abandoned', 'withdrawn',
  'released', 'hold-withdrawn', 'parked'])

/** The caller supplies codex78's observed journal, never a combined persona history.
 * Keep physical order and duplicate intents; no text, identity or path leaves it. */
export function botJournalSummary(journal: readonly any[]) {
  const rows: Record<string, string | number>[] = []
  let incomplete = false
  for (const record of journal) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) { incomplete = true; continue }
    if (record.instance_id !== undefined && record.instance_id !== 'cscb_codex78') continue
    const row: Record<string, string | number> = {}
    if (record.kind !== undefined) row.kind = JOURNAL_KINDS.has(record.kind) ? record.kind : 'unknown'
    if (row.kind === 'accepted' && record.compact !== undefined) {
      if (['key', 'reaction-key', 'allocation'].includes(record.compact)) row.compact = record.compact
      else incomplete = true
    }
    if (row.kind === 'reply-reminder' && record.state !== undefined) {
      if (['observed', 'replied', 'cancelled', 'nudged'].includes(record.state)) row.state = record.state
      else incomplete = true
    }
    for (const key of ['seq', 'part', 'attempt']) {
      if (record[key] === undefined) continue
      if (Number.isSafeInteger(record[key]) && record[key] >= (key === 'seq' ? 0 : 1)) row[key] = record[key]
      else incomplete = true
    }
    if (record.send_kind !== undefined) {
      if (['text', 'enter', 'retype'].includes(record.send_kind)) row.send_kind = record.send_kind
      else incomplete = true
    }
    rows.push(row)
    if (rows.length > BOT_FAILURE_SUMMARY_ROWS) { rows.shift(); incomplete = true }
  }
  return { rows, incomplete }
}

type JournalObservation = { line: number } & (ReturnType<typeof botJournalSummary> | { unavailable: true })
// This envelope stays private. Only the selected observation's projected rows
// leave scratch, after its assertion is independently checked as unresolved.
function journalObservations(value: unknown): JournalObservation[] {
  const object = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v)
  if (!object(value) || Object.keys(value as object).some(key => key !== 'observations')) throw new Error()
  const rows = (value as any).observations
  if (!Array.isArray(rows) || rows.length > BOT_FAILURE_SUMMARY_ROWS) throw new Error()
  const seen = new Set<number>()
  for (const row of rows) {
    if (!object(row) || !Number.isSafeInteger(row.line) || row.line < 1 || seen.has(row.line)) throw new Error()
    seen.add(row.line)
    if (row.unavailable === true && Object.keys(row).every(key => ['line', 'unavailable'].includes(key))) continue
    if (Object.keys(row).some(key => !['line', 'rows', 'incomplete'].includes(key))
      || !Array.isArray(row.rows) || row.rows.length > BOT_FAILURE_SUMMARY_ROWS || typeof row.incomplete !== 'boolean') throw new Error()
  }
  return rows
}

/** Call only after recording the assertion failure. A later failed write cannot
 * make an earlier line's snapshot authoritative for the new failure. */
export function botJournalObservations(reasons: string, previous: unknown, journal: readonly any[] | undefined) {
  if (!reasons.endsWith('\n')) throw new Error()
  const state = botAssertionState(reasons), line = reasons.split('\n').length - 1
  if (!state.unresolved.has(line)) throw new Error()
  const entries = previous === undefined ? [] : journalObservations(previous)
  const observations = entries.filter(row => row.line !== line && state.unresolved.has(row.line))
  observations.push({ line, ...(journal === undefined ? { unavailable: true as const } : botJournalSummary(journal)) })
  // Keep the headline's sticky observation even when other failures fill the cap.
  const selected = observations.find(row => row.line === state.selected?.line)
  const bounded: JournalObservation[] = []
  let bytes = Buffer.byteLength('{"observations":[]}')
  for (const entry of [...(selected ? [selected] : []), ...observations.filter(row => row !== selected).reverse()]) {
    const length = Buffer.byteLength(JSON.stringify(entry)) + 1
    if (bounded.length >= BOT_FAILURE_SUMMARY_ROWS || bytes + length > BOT_FAILURE_FILE_BYTES) continue
    bounded.push(entry); bytes += length
  }
  return { observations: bounded.sort((a, b) => a.line - b.line) }
}

/** Decode the original quoted words before redaction can break quoting.
 * These are attempted calls, never proof of caller ownership or success. */
function launchSummary(log: string) {
  const rows = []
  for (const line of log.split('\n')) {
    const fields = line.split('\t')
    if (fields[0] !== 'call') continue
    if (fields.length !== 6) throw new Error()
    const { verb, args } = shimCommand(shimWords(fields[5]))
    if (verb !== 'spawn' && verb !== 'resume') continue
    const { option, flag } = botShimOptions(args)
    const instance = option('--instance-id'), agent = verb === 'spawn' ? option('--agent') : undefined
    const reuse = flag('--reuse-finished')
    const atUs = Number(fields[1].replace('.', '')), pid = Number(fields[2]), parent = Number(fields[3])
    if (!/^\d+\.\d{6}$/.test(fields[1]) || ![atUs, pid, parent].every(n => Number.isSafeInteger(n) && n > 0)
      || (instance !== 'cscb_codex78' && instance !== 'cscb_peer78')
      || (verb === 'spawn' && agent !== 'codex' && agent !== 'claude')
      || (reuse && verb !== 'spawn')) throw new Error()
    rows.push({ atUs, pid, parent, instance, verb, agent, reuse })
  }
  return rows
}

function slackSummary(text: string) {
  const rows = []
  for (const line of text.split('\n')) {
    if (!line) continue
    const r = JSON.parse(line)
    if (r?.event !== 'api') continue
    rows.push({
      method: SLACK_METHODS.has(r.method) ? r.method : 'unknown',
      channel: ['C0CODEX78', 'D0CODEX78', 'C0PEER78'].includes(r.channel) ? r.channel : null,
      thread_ts: typeof r.thread_ts === 'string' && /^\d{10}\.\d{6}$/.test(r.thread_ts) ? r.thread_ts : null,
      result: r.answer === 'ok' ? 'ok' : 'error',
      textBytes: typeof r.text === 'string' ? Buffer.byteLength(r.text) : null,
    })
  }
  return rows
}

function toolName(name: unknown) {
  if (typeof name !== 'string') return 'unknown'
  if (NATIVE_TOOLS.includes(name) || BOT_SLACK_TOOLS.includes(name)) return name
  for (const server of ['slack-channel-router', 'slack_channel_router', 'slack']) {
    const prefix = `mcp__${server}__`
    if (name.startsWith(prefix) && BOT_SLACK_TOOLS.includes(name.slice(prefix.length))) return name
  }
  return 'unknown'
}

type ToolSummary = { tool: string; approval: 'allow' | 'deny' | 'unknown'; outcome: 'missing' | 'ok' | 'error' | 'unknown' }
function toolSummary(bytes: Buffer, session: string) {
  // Independently verify the session header, including duplicate/foreign
  // headers, before using any output. Never serialize an input object.
  const rollout = projectCodexRollout(bytes, session)
  const calls = new Map<string, ToolSummary>()
  for (const record of rollout.records) {
    if (record.type !== 'response_item' && record.type !== 'event_msg') continue
    const payload = JSON.parse(bytes.subarray(record.offset, record.end).toString('utf8')).payload
    const item = record.type === 'event_msg' && payload?.type === 'item_completed' && payload.item?.type === 'McpToolCall'
      ? payload.item : undefined
    const p = item ? { type: 'mcp_tool_call_end', call_id: item.id, invocation: item, result: item.result,
      success: item.status === 'completed' && !item.error && Array.isArray(item.result?.content) } : payload
    if (typeof p?.call_id !== 'string' || !p.call_id) continue
    const mcp = record.type === 'event_msg' && ['mcp_tool_call_begin', 'mcp_tool_call_end'].includes(p.type)
    const request = record.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(p.type)
    // Native events and response items can describe the same call.
    if (mcp || request) {
      const name = mcp ? `mcp__${p.invocation?.server}__${p.invocation?.tool}`
        : p.namespace ? `${p.namespace}__${p.name}` : p.name
      const tool = toolName(name), previous = calls.get(p.call_id)
      if (!previous) calls.set(p.call_id, { tool, approval: 'unknown', outcome: 'missing' })
      else if (previous.tool === 'unknown' || (mcp && tool !== 'unknown')) previous.tool = tool
    }
    const call = calls.get(p.call_id)
    if (!call) continue
    const decision = p.approval_decision ?? p.approval ?? p.decision
    if (['allow', 'approved', 'accept', 'approved_for_session'].includes(decision)) call.approval = 'allow'
    if (['deny', 'denied', 'decline', 'rejected'].includes(decision)) call.approval = 'deny'
    if (record.type === 'event_msg' && p.type === 'exec_command_end' && Number.isInteger(p.exit_code)) {
      call.outcome = p.exit_code === 0 ? 'ok' : 'error'
    }
    const mcpEnd = mcp && p.type === 'mcp_tool_call_end'
    if (!mcpEnd && (record.type !== 'response_item' || !['function_call_output', 'custom_tool_call_output'].includes(p.type))) continue
    let output = mcpEnd ? p.result?.Ok ?? p.result : p.output
    if (typeof output === 'string') {
      try { output = JSON.parse(output) } catch { /* opaque native output */ }
    }
    if (p.success === false || output?.Err != null || output?.isError === true || output?.is_error === true || output?.error != null) call.outcome = 'error'
    else if (call.outcome !== 'error' && (p.success === true || Array.isArray(output?.content))) call.outcome = 'ok'
    else if (typeof output === 'string' && /^(?:[^\n]* failed: )?rejected by user\b/.test(output)) {
      call.approval = 'deny'; call.outcome = 'error'
    } else if (typeof output === 'string' && /^(?:tool call error:|[^\n]* failed:)/.test(output)) call.outcome = 'error'
    else if (call.outcome === 'missing') call.outcome = 'unknown'
  }
  return { rows: [...calls.values()], incomplete: rollout.incomplete }
}

/** Private typed safety causes survive fallback errors, never inferred from
 * messages. Scan refusal outranks detector refusal; either outranks ordinary
 * failures. Preserve the first cause within the winning safety class. */
export function createBotRetentionTrace(onFailure?: (kind: BotRetentionFailureClass) => void) {
  const causes = new Map<unknown, BotRetentionFailureClass>()
  let securityCause: { kind: 'credential-scan' | 'credential-detector'; error: unknown } | undefined
  const note = (error: unknown, kind: BotRetentionFailureClass) => {
    if (kind === 'credential-scan') {
      if (securityCause?.kind !== 'credential-scan') securityCause = { kind, error }
    } else if (kind === 'credential-detector') securityCause ??= { kind, error }
    if (!causes.has(error)) causes.set(error, kind)
  }
  return {
    note,
    at<T>(kind: BotRetentionFailureClass, run: () => T): T {
      try { return run() } catch (error) { note(error, kind); throw error }
    },
    async waiting<T>(kind: BotRetentionFailureClass, run: () => Promise<T>): Promise<T> {
      try { return await run() } catch (error) { note(error, kind); throw error }
    },
    failure(error: unknown) {
      const kind = securityCause?.kind ?? causes.get(error) ?? 'unknown'
      try { onFailure?.(kind) } catch { /* Observation cannot change retention's rejection. */ }
      return kind
    },
  }
}

type LegWindow = { from: number; until: number; slowOnly: boolean }
type Tail = {
  startedAt: number; elapsedMs: number; status: 'complete' | 'aborted' | 'superseded' | 'open'
  events: { kind: string; afterMs: number }[]
}

// Even syntactically valid native identifiers and event names may contain
// secrets. Export only timings and these fixed event kinds. Never copy payloads.
const EVENT_KINDS = new Set(['task_started', 'task_complete', 'turn_aborted', 'item_started', 'item_completed',
  'token_count', 'user_message', 'agent_message', 'agent_reasoning', 'mcp_tool_call_begin', 'mcp_tool_call_end',
  'exec_command_begin', 'exec_command_end', 'stream_error', 'error', 'warning', 'context_compacted'])

function slowTurns(rollout: ReturnType<typeof projectCodexRollout>, window: LegWindow, latest: boolean) {
  const tails: Tail[] = []
  let active: { id: string; start: number; events: Tail['events'] } | undefined
  const finish = (at: number, status: Tail['status']) => {
    if (!active) return
    const elapsedMs = at - active.start
    if (elapsedMs > 60_000 && at > window.from && (status !== 'open' || latest || active.start >= window.from))
      tails.push({ startedAt: active.start, elapsedMs, status, events: active.events })
    active = undefined
  }
  for (const r of rollout.records) {
    if (r.type !== 'event_msg' || r.at === undefined || !Number.isSafeInteger(r.at) || r.at < 0 || r.at > window.until) continue
    if (r.kind === 'task_started') {
      finish(r.at, 'superseded')
      if (r.turn) active = { id: r.turn, start: r.at, events: [] }
    }
    if (!active || r.at < active.start || (r.turn !== undefined && r.turn !== active.id)) continue
    active.events.push({ kind: EVENT_KINDS.has(r.kind) ? r.kind : 'unknown', afterMs: r.at - active.start })
    if (active.events.length > 16) active.events.shift()
    if (r.kind === 'task_complete' && r.turn === active.id) finish(r.at, 'complete')
    if (r.kind === 'turn_aborted') finish(r.at, 'aborted')
  }
  finish(window.until, 'open')
  return tails
}

/** Complete lines only when bounded: never cut a token then try to redact it.
 * No links, credential files, TLS material, native homes or raw transcripts. */
export async function captureBotFailureEvidence(options: {
  root: string; home: string; directory: string; stateDir: string; shimLog: string
  row: (id: string) => Promise<string>; redact: (text: string) => string
  scan?: CodexCaptureScan
  stage?: (name: string, text: string) => void
  scanOnly?: boolean
  leg?: LegWindow; retentionTrace?: ReturnType<typeof createBotRetentionTrace>
}, env: NodeJS.ProcessEnv): Promise<{ files: number; bytes: number; incomplete: boolean; scanComplete?: boolean }> {
  const trace = options.retentionTrace ?? createBotRetentionTrace()
  const root = trace.at('capture-root', () => realpathSync(options.root)), destination = resolve(options.directory)
  // The caller supplies a new snapshot, never overlays another leg or follows
  // an existing parent alias. A failed snapshot remains available to the scan.
  if (!options.scanOnly) {
    const parent = trace.at('capture-parent', () => realpathSync(dirname(destination)))
    trace.at('capture-parent-alias', () => { if (parent !== dirname(destination)) throw new Error('unsafe-evidence-destination') })
  }
  const slowOnly = options.leg?.slowOnly
  if (!options.scanOnly && !slowOnly && !options.stage) mkdirSync(destination, { mode: 0o700 })
  let files = 0, bytes = 0, visited = 0, incomplete = false
  const scanned = new Set<string>()
  let scanAvailable = true
  const unavailable = () => { scanAvailable = false }
  const result = () => ({ files, bytes, incomplete, ...(options.scanOnly ? {
    scanComplete: scanAvailable && BOT_PROBE_REQUIRED_INPUTS.every(role => scanned.has(role)),
  } : {}) })
  const privateRoots = [join(options.home, '.codex'), join(options.home, '.claude')]
  const hideRoots = (text: string) => privateRoots.reduce((value, root) => value.replaceAll(root, '[agent-folder]'), text)
  const debug = trace.at('redactor-execution', () => debugLogRedactor(env))
  const redact = (text: string) => trace.at('redactor-execution', () => {
    let scrubbed: string
    try { scrubbed = scrubDiagnosticText(text.split('\n').map(debug).join('\n'), env) }
    catch (error) { if (isCredentialDetectorFault(error)) trace.note(error, 'credential-detector'); throw error }
    const redacted = options.redact(scrubbed)
    return typeof redacted === 'string' ? hideRoots(redacted) : redacted
  })
  const scan = (value: string | Buffer, artifact: BotScanFacts['scanArtifact'] = 'other') => trace.at('credential-scan', () => options.scan?.(value, artifact))
  const underRoot = (path: string) => {
    const part = relative(root, path)
    return part !== '' && !part.startsWith('..') && !part.startsWith('/') && realpathSync(path) === path
  }
  const keep = (name: string, text: string, artifact: BotScanFacts['scanArtifact'] = 'other') => {
    scan(name, 'artifact-name')
    scan(text, artifact)
    if (files >= BOT_FAILURE_MAX_FILES || bytes >= BOT_FAILURE_TOTAL_BYTES) { incomplete = true; return }
    // Redacting encoded JSON can consume the backslash before a closing quote.
    // Scrub decoded strings (including keys) and only then serialize them.
    const structured = (value: any): any => typeof value === 'string' ? redact(value)
      : Array.isArray(value) ? value.map(structured)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) =>
        [redact(key), /token|secret|password|credential|authorization|cookie/i.test(key) ? '[credential field withheld]'
          : key === 'readiness_unavailable' ? botReadinessReason(item)
          : key === 'launches' && Array.isArray(item) ? structured(item.map(botSelector)) : structured(item)]))
      : value
    if (name === 'codex-bot/launches.jsonl' && text !== WITHHELD) {
      try {
        if (!text.endsWith('\n')) throw new Error()
        text = text.slice(0, -1).split('\n').map(line => JSON.stringify(structured(botSelector(JSON.parse(line)))) + '\n').join('')
      } catch { text = WITHHELD; incomplete = true }
    } else if (name.endsWith('.json') && text !== WITHHELD && text !== '[credential material withheld]\n') {
      try { text = JSON.stringify(structured(JSON.parse(text))) + (text.endsWith('\n') ? '\n' : '') }
      catch { text = WITHHELD; incomplete = true }
    } else text = redact(text)
    const length = Buffer.byteLength(text)
    if (length > BOT_FAILURE_FILE_BYTES || bytes + length > BOT_FAILURE_TOTAL_BYTES) { text = WITHHELD; incomplete = true }
    if (bytes + Buffer.byteLength(text) > BOT_FAILURE_TOTAL_BYTES) return
    scan(text, artifact)
    if (options.scanOnly) { files++; bytes += Buffer.byteLength(text); return }
    if (options.stage) {
      trace.at('stage-sink', () => options.stage!(name, text))
      files++; bytes += Buffer.byteLength(text)
      return
    }
    const path = join(destination, name)
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try { writeFileSync(fd, text) } finally { closeSync(fd) }
    files++; bytes += Buffer.byteLength(text)
  }
  const read = (path: string, log = false, artifact: BotScanFacts['scanArtifact'] = 'other') => {
    if (!underRoot(path)) throw new Error()
    const before = lstatSync(path)
    if (!before.isFile() || before.nlink !== 1) throw new Error()
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.nlink !== 1) throw new Error()
      if (!log && stat.size > BOT_FAILURE_FILE_BYTES) throw new Error()
      const offset = Math.max(0, stat.size - BOT_FAILURE_FILE_BYTES), buffer = Buffer.alloc(Math.min(stat.size, BOT_FAILURE_FILE_BYTES))
      let length = 0
      while (length < buffer.length) {
        const n = readSync(fd, buffer, length, buffer.length - length, offset + length)
        if (!n) break
        length += n
      }
      const after = lstatSync(path), final = fstatSync(fd)
      if (!after.isFile() || after.dev !== stat.dev || after.ino !== stat.ino || after.nlink !== 1
        || !underRoot(path) || (!log && (length !== stat.size || final.size !== stat.size || final.mtimeMs !== stat.mtimeMs))) throw new Error()
      if (offset) incomplete = true
      // Drop partial boundary lines before decoding. A byte limit may
      // split a multibyte Slack message even when all intact rows are valid.
      let data = buffer.subarray(0, length)
      scan(data, artifact)
      scanned.add(artifact)
      if (log) {
        if (offset) data = data.subarray(data.includes(10) ? data.indexOf(10) + 1 : data.length)
        if (data.length && data.at(-1) !== 10) { data = data.subarray(0, data.lastIndexOf(10) + 1); incomplete = true }
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } finally { closeSync(fd) }
  }
  const rawRead = read
  const checkedRead: typeof read = (...args) => {
    try { return rawRead(...args) } catch (error) { unavailable(); throw error }
  }
  const copy = (source: string, name: string, log = false, artifact: BotScanFacts['scanArtifact'] = 'bot-tree') => {
    try {
      // Keep a marker at the original path; do not even open credential/key bytes.
      if (/\.credentials\.json$|\.(?:key|pem|csr|srl)$|\/(?:config\.toml|settings\.json)$/.test(source)) keep(name, '[credential material withheld]\n', artifact)
      else keep(name, checkedRead(source, log, artifact), artifact)
    } catch { incomplete = true; keep(name, WITHHELD, artifact) }
  }
  // A leg may span a fresh Conversation. Read each AD-bound session once for
  // this projection, including the current failed row if observation stopped early.
  const retainTails = (current?: { session: string; path: string }) => {
    const window = options.leg
    if (!window) return
    const home = join(options.home, '.codex'), tails: Tail[] = []
    const sessions = new Set<string>()
    const visit = (binding: any, latest: boolean) => {
      try {
        if (binding?.instance !== 'cscb_codex78' || typeof binding.session !== 'string'
          || typeof binding.path !== 'string' || !binding.path.endsWith('.jsonl') || !underRoot(home)) throw new Error()
        if (sessions.has(binding.session)) return
        const bytes = readCodexCapture(home, binding.path, options.scan)
        scan(bytes, 'rollout')
        scanned.add('rollout')
        const rollout = projectCodexRollout(bytes, binding.session)
        sessions.add(binding.session)
        if (rollout.incomplete) incomplete = true
        tails.push(...slowTurns(rollout, window, latest))
      } catch { unavailable(); incomplete = true }
    }
    if (current) visit({ ...current, instance: 'cscb_codex78' }, true)
    try {
      const saved = JSON.parse(checkedRead(join(root, 'codex-bot/bindings.json'), false, 'bindings'))
      if (!Array.isArray(saved) || saved.length > BOT_FAILURE_MAX_FILES) throw new Error()
      for (const binding of saved) visit(binding, !current && binding === saved.at(-1))
    } catch { unavailable(); incomplete = true }
    if (!tails.length) return
    if (!options.scanOnly && slowOnly && !options.stage) mkdirSync(destination, { mode: 0o700 })
    if (tails.length > BOT_FAILURE_SUMMARY_ROWS) incomplete = true
    tails.sort((a, b) => a.startedAt - b.startedAt)
    keep('codex-rollout-tail.json', JSON.stringify(tails.slice(-BOT_FAILURE_SUMMARY_ROWS)) + '\n')
  }
  if (slowOnly) {
    retainTails()
    return result()
  }
  // Keep the small projections before bulk evidence. A missing assertion
  // stream (e.g. a shell failure) cannot borrow reasons from a previous leg.
  let reasons = ''
  try {
    const leg = basename(destination)
    if (leg !== 'exit' && !BOT_LEGS.some(name => name === leg)) throw new Error()
    reasons = checkedRead(join(root, `bot-reasons-${leg}.log`), true, 'reasons')
  } catch { incomplete = true }
  const failedLeg = basename(destination) === 'exit' ? env.BOT_ABORT_AFTER_LEG : undefined
  keep('reasons.json', JSON.stringify(recentReasons(reasons, failedLeg)) + '\n', 'reasons')
  const summary = (name: string, project: () => unknown[]) => {
    try {
      const rows = project()
      if (rows.length > BOT_FAILURE_SUMMARY_ROWS) incomplete = true
      keep(name, JSON.stringify(rows.slice(-BOT_FAILURE_SUMMARY_ROWS)) + '\n')
    } catch { incomplete = true; keep(name, '{"unavailable":true}\n') }
  }
  summary('slack-api.json', () => slackSummary(checkedRead(join(root, 'real-slack-stub/record.jsonl'), true, 'stub-record')))
  summary('journal-summary.json', () => {
    const leg = basename(destination)
    if (leg !== 'exit' && !BOT_LEGS.some(name => name === leg)) throw new Error()
    // Prefer the exact receipt observation that failed, before cleanup or queue
    // compaction. Shell failures without an observation use the current own file.
    const saved = join(root, `codex-bot/journal-${leg}.json`)
    // lstat distinguishes genuine absence from dangling or otherwise unsafe
    // entries. Never substitute live evidence for an invalid existing snapshot.
    let present = true
    try { lstatSync(saved) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') present = false; else { unavailable(); throw error } }
    const observations = present ? journalObservations(JSON.parse(checkedRead(saved, false, 'queue-journal'))) : []
    const assertionText = checkedRead(join(root, `bot-reasons-${leg}.log`), false, 'reasons')
    if (assertionText && !assertionText.endsWith('\n')) throw new Error()
    const selected = botAssertionState(assertionText).selected
    const observation = selected && observations.find(row => row.line === selected.line)
    if (selected && (!observation || 'unavailable' in observation)) throw new Error()
    const projected = observation && 'rows' in observation ? botJournalSummary(observation.rows)
      : botJournalSummary(checkedRead(join(options.stateDir, 'queue/codex78.jsonl'), false, 'queue-journal').split('\n').filter(Boolean).map(line => JSON.parse(line)))
    if (projected.incomplete || observation && 'incomplete' in observation && observation.incomplete) incomplete = true
    return projected.rows
  })
  const helperJournal = join(root, BOT_GOAL_HELPER_FILE)
  if (existsSync(helperJournal)) summary('goal-helper.json', () => botGoalHelperJournal(checkedRead(helperJournal)))
  let current: { session: string; path: string } | undefined
  for (const id of ['cscb_codex78', 'cscb_peer78']) {
    try {
      const text = await options.row(id)
      scan(text, 'ad-get')
      if (Buffer.byteLength(text) > BOT_FAILURE_FILE_BYTES) throw new Error()
      const value = JSON.parse(text)
      if (value.instance_id !== id) throw new Error()
      scanned.add(id === 'cscb_codex78' ? 'ad-codex' : 'ad-peer')
      if (id === 'cscb_codex78' && value.agent === 'codex' && value.session_id && value.jsonl_path) {
        current = { session: value.session_id, path: value.jsonl_path }
      }
      if (options.scanOnly && id === 'cscb_codex78' && !current) unavailable()
      keep(`ad-${id}.json`, JSON.stringify(value) + '\n', 'ad-get')
    } catch { unavailable(); incomplete = true; keep(`ad-${id}.json`, '{"unavailable":true}\n', 'ad-get') }
  }
  retainTails(current)
  summary('codex-tools.json', () => {
    // During the Claude switch the current row belongs to the stub. Use
    // only the last Codex binding previously recorded by the AD observer.
    const home = join(options.home, '.codex')
    if (!underRoot(home)) throw new Error()
    const binding = current ?? JSON.parse(checkedRead(join(root, 'codex-bot/bindings.json'), false, 'bindings')).at(-1)
    if ((!current && binding?.instance !== 'cscb_codex78') || typeof binding?.session !== 'string'
      || typeof binding.path !== 'string' || !binding.path.endsWith('.jsonl')) throw new Error()
    let bytes: Buffer
    try { bytes = readCodexCapture(home, binding.path, options.scan) }
    catch (error) { unavailable(); throw error }
    scan(bytes, 'rollout')
    scanned.add('rollout')
    const result = toolSummary(bytes, binding.session)
    if (result.incomplete) incomplete = true
    return result.rows
  })
  copy(join(options.stateDir, 'server.log'), 'server.log', true, 'server-log')
  let shim: string | undefined
  try { shim = checkedRead(options.shimLog, true, 'shim-log') } catch { incomplete = true }
  keep('agent-director-shim.log', shim ?? WITHHELD, 'shim-log')
  summary('launch-summary.json', () => {
    if (shim === undefined) throw new Error()
    return launchSummary(shim)
  })
  if (options.scanOnly || existsSync(options.shimLog + '.send-exits')) copy(options.shimLog + '.send-exits', 'agent-director-shim.log.send-exits', true, 'send-exit-log')
  const walk = (path: string, name: string, depth = 0) => {
    if (++visited > BOT_FAILURE_MAX_FILES || depth > 8 || bytes >= BOT_FAILURE_TOTAL_BYTES) { unavailable(); incomplete = true; return }
    try {
      if (!underRoot(path)) throw new Error()
      const stat = lstatSync(path)
      if (stat.isDirectory()) {
        if (!options.scanOnly && !options.stage) mkdirSync(join(destination, name), { recursive: true, mode: 0o700 })
        // Generated names are ASCII. Foreign/credential-shaped names never leave scratch.
        for (const entry of readdirSync(path).sort()) {
          // The remote export validator refuses these basenames regardless of
          // contents. Omit the entire entry before inspecting or copying it.
          if (entry === 'auth.json' || entry === '.codex') continue
          if (['exit', ...BOT_LEGS].some(leg => entry === `journal-${leg}.json`)) continue
          if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(entry) || redact(entry) !== entry) { incomplete = true; continue }
          walk(join(path, entry), `${name}/${entry}`, depth + 1)
          if (visited >= BOT_FAILURE_MAX_FILES) { unavailable(); incomplete = true; break }
        }
      } else if (stat.isFile()) copy(path, name, /\.(?:log|out)$/.test(path), name === 'codex-bot/launches.jsonl' ? 'launch-args' : name === 'codex-bot/bindings.json' ? 'bindings' : 'bot-tree')
      else throw new Error()
    } catch { unavailable(); incomplete = true }
  }
  scanned.add('bot-tree')
  walk(join(root, 'codex-bot'), 'codex-bot')
  return result()
}

/** The one Test 78 owner keeps generations and pending exports in memory
 * across CLI invocations. Only bounded commands travel over this socket. */
export async function botLoginRequest(root: string, command: string, args: string[] = []) {
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(join(root, 'login.sock'))
    const refuse = () => { socket.destroy(); reject(new Error('private-evidence-required')) }
    let response = ''
    socket.on('error', refuse)
    socket.setTimeout(60000, refuse)
    socket.on('connect', () => socket.end(JSON.stringify([command, ...args])))
    socket.on('data', data => { response += data; if (response.length > 2) refuse() })
    socket.on('end', () => response === 'ok' ? resolve() : refuse())
  })
}

export function exportBotEvidence(pending: Map<string, Map<string, string>>, scan: (text: string) => void) {
  for (const [directory, files] of pending) {
    scan(directory)
    for (const [name, text] of files) { scan(name); scan(text) }
    if (realpathSync(dirname(directory)) !== dirname(directory)) throw new Error('unsafe-evidence-destination')
  }
  for (const [directory, files] of pending) {
    if (!files.size) continue
    mkdirSync(directory, { mode: 0o700 })
    for (const [name, text] of files) {
      const path = join(directory, name)
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      if (realpathSync(dirname(path)) !== dirname(path)) throw new Error('unsafe-evidence-destination')
      writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
    }
  }
}

export async function stageBotEvidence(paths: { root: string; home: string }, args: string[],
    scan: CodexCaptureScan, stage: (name: string, text: string) => void, onStopped: () => void,
    onFailure?: (kind: BotRetentionFailureClass) => void, probe: boolean | 'failure' = false,
    sharedTrace?: ReturnType<typeof createBotRetentionTrace>) {
  const trace = sharedTrace ?? createBotRetentionTrace(onFailure)
  // Read the full diagnostic population before any ordinary retention sink.
  // Availability remains best-effort here; a sticky refusal never does.
  if (!probe && scan.inspect) {
    try { await stageBotEvidence(paths, args, scan, () => { throw new Error() }, onStopped, onFailure, 'failure', trace) }
    catch (error) { scan(''); if (scan.headerAvailable?.() === false) throw error }
  }
  try {
    const { under } = await trace.waiting('stage-import', () => import('./codex-guards.ts'))
    const [abort, directory, stateDir, shimLog, startUs, endUs, mode] = trace.at('stage-arguments', () => [...args])
    const name = trace.at('stage-arguments', () => basename(directory!))
    trace.at('stage-destination', () => {
      if (directory !== join('/test-results', BOT_FAILURE_DIRECTORY, name)
        || !(name === 'exit' || BOT_LEGS.some(value => value === name))) throw new Error()
    })
    const leg = trace.at('stage-window', () => {
      const value = startUs ? { from: Math.floor(Number(startUs) / 1000), until: Math.floor(Number(endUs) / 1000),
        slowOnly: mode === 'slow-only' } : undefined
      if (probe === true && (!value || value.slowOnly)) throw new Error()
      if (value && (!Number.isSafeInteger(value.from) || !Number.isSafeInteger(value.until) || value.from > value.until)) throw new Error()
      return value
    })
    trace.at('stage-input-containment', () => {
      if (!directory || !stateDir || !shimLog || !under(paths.root, stateDir) || !under(paths.root, shimLog)) throw new Error()
    })
    const pkg = trace.at('package-resolution', () => realpathSync(process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'))
    trace.at('package-containment', () => { if (!under('/test-repo/node_modules', pkg)) throw new Error() })
    const { redactSlackLogText } = await trace.waiting('redactor-load', () => import(join(pkg, 'src/slack-log-redaction.ts')))
    const binary = join(paths.home, '.config/agent-director/bin/agent-director.real')
    const resolvedBinary = trace.at('ad-binary-resolution', () => realpathSync(binary))
    trace.at('ad-binary-containment', () => { if (!under(paths.home, resolvedBinary)) throw new Error() })
    const checkedScan = Object.assign((value: string | Buffer, artifact: BotScanFacts['scanArtifact'] = 'other') =>
      trace.at('credential-scan', () => probe && scan.inspect ? scan.inspect(value, artifact) : scan(value, artifact)),
      { header: scan.header, canMask: scan.canMask, headerAvailable: scan.headerAvailable })
    const row = async (id: string) => {
      const child = Bun.spawn([binary, 'get', '--instance-id', id], { stdout: 'pipe', stderr: 'ignore',
        env: { ...process.env, NODE_EXTRA_CA_CERTS: undefined, HTTPS_PROXY: undefined, NO_PROXY: undefined } })
      const timer = setTimeout(() => child.kill(), 10000)
      try {
        const chunks: Uint8Array[] = []; let bytes = 0
        for await (const chunk of child.stdout) {
          bytes += chunk.length
          if (bytes > BOT_FAILURE_FILE_BYTES) { child.kill(); throw new Error() }
          chunks.push(chunk)
        }
        if (await child.exited !== 0) throw new Error()
        const text = Buffer.concat(chunks).toString('utf8')
        checkedScan(text, 'ad-get')
        if (name === 'exit' && id === 'cscb_codex78') {
          const value = JSON.parse(text)
          if (value.instance_id === id && value.cwd === join(paths.root, 'work', 'codex78')
              && ['codex', 'claude'].includes(value.agent) && value.state === 'ended') onStopped()
        }
        return text
      } finally { clearTimeout(timer) }
    }
    const result = await captureBotFailureEvidence({ root: paths.root, home: paths.home, directory: directory!, stateDir: stateDir!, shimLog: shimLog!,
      leg, row, scan: checkedScan, stage, scanOnly: !!probe, redact: redactSlackLogText, retentionTrace: trace }, { ...process.env, BOT_ABORT_AFTER_LEG: abort })
    // Capture may replace an unavailable projection with a marker. A probe
    // must surface any sticky scanner refusal swallowed by that fallback.
    if (probe) {
      trace.at('credential-scan', () => scan(''))
      if (scan.headerAvailable?.() === false) throw new Error('probe-header-unavailable')
      if (probe === true && result.scanComplete !== true) throw new Error('probe-input-unavailable')
    }
    return result
  } catch (error) { trace.failure(error); throw error }
}

if (import.meta.main) {
  try {
    if (!existsSync('/etc/cscb-ci-image')) throw new Error()
    const { codexContainment } = await import('./codex-guards.ts')
    const paths = codexContainment(process.env, realpathSync)
    await botLoginRequest(paths.root, 'retain', [process.env.BOT_ABORT_AFTER_LEG ?? '', ...process.argv.slice(2)])
  } catch {
    console.error('recorded: codex-bot failure evidence unavailable'); process.exitCode = 1
  }
}
