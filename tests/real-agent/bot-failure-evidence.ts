/** Test 78 failure snapshots and slow-turn diagnostics. Importing performs no I/O or native calls. */
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { BOT_LEGS, BOT_SLACK_TOOLS, recentReasons } from '../integration/fixtures/codex-bot-records.ts'
import { readCodexCapture } from './codex-guards.ts'
import { projectCodexRollout } from './codex-evidence.ts'
import { debugLogRedactor } from './real-debug-log.ts'
import { scrubDiagnosticText } from './ai-failure-diagnostics.ts'

export const BOT_FAILURE_DIRECTORY = 'test-78-fmk-real-codex-bot.sh.evidence'
export const BOT_FAILURE_FILE_BYTES = 1024 * 1024
export const BOT_FAILURE_TOTAL_BYTES = 4 * 1024 * 1024
export const BOT_FAILURE_MAX_FILES = 128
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
  leg?: LegWindow
}, env: NodeJS.ProcessEnv): Promise<{ files: number; bytes: number; incomplete: boolean }> {
  const root = realpathSync(options.root), destination = resolve(options.directory)
  // The caller supplies a new snapshot, never overlays another leg or follows
  // an existing parent alias. A failed snapshot remains available to the scan.
  if (realpathSync(dirname(destination)) !== dirname(destination)) throw new Error('unsafe-evidence-destination')
  const slowOnly = options.leg?.slowOnly
  if (!slowOnly) mkdirSync(destination, { mode: 0o700 })
  let files = 0, bytes = 0, visited = 0, incomplete = false
  const debug = debugLogRedactor(env)
  const redact = (text: string) => options.redact(scrubDiagnosticText(text.split('\n').map(debug).join('\n'), env))
  const underRoot = (path: string) => {
    const part = relative(root, path)
    return part !== '' && !part.startsWith('..') && !part.startsWith('/') && realpathSync(path) === path
  }
  const keep = (name: string, text: string) => {
    if (files >= BOT_FAILURE_MAX_FILES || bytes >= BOT_FAILURE_TOTAL_BYTES) { incomplete = true; return }
    text = redact(text)
    const length = Buffer.byteLength(text)
    if (length > BOT_FAILURE_FILE_BYTES || bytes + length > BOT_FAILURE_TOTAL_BYTES) { text = WITHHELD; incomplete = true }
    if (bytes + Buffer.byteLength(text) > BOT_FAILURE_TOTAL_BYTES) return
    const path = join(destination, name)
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try { writeFileSync(fd, text) } finally { closeSync(fd) }
    files++; bytes += Buffer.byteLength(text)
  }
  const read = (path: string, log = false) => {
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
      if (log) {
        if (offset) data = data.subarray(data.includes(10) ? data.indexOf(10) + 1 : data.length)
        if (data.length && data.at(-1) !== 10) { data = data.subarray(0, data.lastIndexOf(10) + 1); incomplete = true }
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } finally { closeSync(fd) }
  }
  const copy = (source: string, name: string, log = false) => {
    try {
      // Keep a marker at the original path; do not even open credential/key bytes.
      if (/\.credentials\.json$|\.(?:key|pem|csr|srl)$|\/(?:config\.toml|settings\.json)$/.test(source)) keep(name, '[credential material withheld]\n')
      else keep(name, read(source, log))
    } catch { incomplete = true; keep(name, WITHHELD) }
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
        const rollout = projectCodexRollout(readCodexCapture(home, binding.path), binding.session)
        sessions.add(binding.session)
        if (rollout.incomplete) incomplete = true
        tails.push(...slowTurns(rollout, window, latest))
      } catch { incomplete = true }
    }
    if (current) visit({ ...current, instance: 'cscb_codex78' }, true)
    try {
      const saved = JSON.parse(read(join(root, 'codex-bot/bindings.json')))
      if (!Array.isArray(saved) || saved.length > BOT_FAILURE_MAX_FILES) throw new Error()
      for (const binding of saved) visit(binding, !current && binding === saved.at(-1))
    } catch { incomplete = true }
    if (!tails.length) return
    if (slowOnly) mkdirSync(destination, { mode: 0o700 })
    if (tails.length > BOT_FAILURE_SUMMARY_ROWS) incomplete = true
    tails.sort((a, b) => a.startedAt - b.startedAt)
    keep('codex-rollout-tail.json', JSON.stringify(tails.slice(-BOT_FAILURE_SUMMARY_ROWS)) + '\n')
  }
  if (slowOnly) {
    retainTails()
    return { files, bytes, incomplete }
  }
  // Keep the small projections before bulk evidence. A missing assertion
  // stream (e.g. a shell failure) cannot borrow reasons from a previous leg.
  let reasons = ''
  try {
    const leg = basename(destination)
    if (leg !== 'exit' && !BOT_LEGS.some(name => name === leg)) throw new Error()
    reasons = read(join(root, `bot-reasons-${leg}.log`), true)
  } catch { incomplete = true }
  const failedLeg = basename(destination) === 'exit' ? env.BOT_ABORT_AFTER_LEG : undefined
  keep('reasons.json', JSON.stringify(recentReasons(reasons, failedLeg)) + '\n')
  const summary = (name: string, project: () => unknown[]) => {
    try {
      const rows = project()
      if (rows.length > BOT_FAILURE_SUMMARY_ROWS) incomplete = true
      keep(name, JSON.stringify(rows.slice(-BOT_FAILURE_SUMMARY_ROWS)) + '\n')
    } catch { incomplete = true; keep(name, '{"unavailable":true}\n') }
  }
  summary('slack-api.json', () => slackSummary(read(join(root, 'real-slack-stub/record.jsonl'), true)))
  let current: { session: string; path: string } | undefined
  for (const id of ['cscb_codex78', 'cscb_peer78']) {
    try {
      const text = await options.row(id)
      if (Buffer.byteLength(text) > BOT_FAILURE_FILE_BYTES) throw new Error()
      const value = JSON.parse(text)
      if (value.instance_id !== id) throw new Error()
      if (id === 'cscb_codex78' && value.agent === 'codex' && value.session_id && value.jsonl_path) {
        current = { session: value.session_id, path: value.jsonl_path }
      }
      keep(`ad-${id}.json`, JSON.stringify(value, (key, item) =>
        /token|secret|password|credential|authorization|cookie/i.test(key) ? '[credential field withheld]' : item) + '\n')
    } catch { incomplete = true; keep(`ad-${id}.json`, '{"unavailable":true}\n') }
  }
  retainTails(current)
  summary('codex-tools.json', () => {
    // During the Claude switch the current row belongs to the stub. Use
    // only the last Codex binding previously recorded by the AD observer.
    const home = join(options.home, '.codex')
    if (!underRoot(home)) throw new Error()
    const binding = current ?? JSON.parse(read(join(root, 'codex-bot/bindings.json'))).at(-1)
    if ((!current && binding?.instance !== 'cscb_codex78') || typeof binding?.session !== 'string'
      || typeof binding.path !== 'string' || !binding.path.endsWith('.jsonl')) throw new Error()
    const result = toolSummary(readCodexCapture(home, binding.path), binding.session)
    if (result.incomplete) incomplete = true
    return result.rows
  })
  copy(join(options.stateDir, 'server.log'), 'server.log', true)
  copy(options.shimLog, 'agent-director-shim.log', true)
  if (existsSync(options.shimLog + '.send-exits')) copy(options.shimLog + '.send-exits', 'agent-director-shim.log.send-exits', true)
  const walk = (path: string, name: string, depth = 0) => {
    if (++visited > BOT_FAILURE_MAX_FILES || depth > 8 || bytes >= BOT_FAILURE_TOTAL_BYTES) { incomplete = true; return }
    try {
      if (!underRoot(path)) throw new Error()
      const stat = lstatSync(path)
      if (stat.isDirectory()) {
        mkdirSync(join(destination, name), { recursive: true, mode: 0o700 })
        // Generated names are ASCII. Foreign/credential-shaped names never leave scratch.
        for (const entry of readdirSync(path).sort()) {
          // The remote export validator refuses these basenames regardless of
          // contents. Omit the entire entry before inspecting or copying it.
          if (entry === 'auth.json' || entry === '.codex') continue
          if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(entry) || redact(entry) !== entry) { incomplete = true; continue }
          walk(join(path, entry), `${name}/${entry}`, depth + 1)
          if (visited >= BOT_FAILURE_MAX_FILES) { incomplete = true; break }
        }
      } else if (stat.isFile()) copy(path, name, /\.(?:log|out)$/.test(path))
      else throw new Error()
    } catch { incomplete = true }
  }
  walk(join(root, 'codex-bot'), 'codex-bot')
  return { files, bytes, incomplete }
}

if (import.meta.main) {
  try {
    if (!existsSync('/etc/cscb-ci-image')) throw new Error()
    const { codexContainment, under } = await import('./codex-guards.ts')
    const paths = codexContainment(process.env, realpathSync)
    const [directory, stateDir, shimLog, startUs, endUs, mode] = process.argv.slice(2)
    const leg = startUs ? { from: Math.floor(Number(startUs) / 1000), until: Math.floor(Number(endUs) / 1000),
      slowOnly: mode === 'slow-only' } : undefined
    if (leg && (!Number.isSafeInteger(leg.from) || !Number.isSafeInteger(leg.until) || leg.from > leg.until)) throw new Error()
    if (!directory || !stateDir || !shimLog || !under(paths.root, stateDir) || !under(paths.root, shimLog)) throw new Error()
    const pkg = realpathSync(process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots')
    if (!under('/test-repo/node_modules', pkg)) throw new Error()
    const { redactSlackLogText } = await import(join(pkg, 'src/slack-log-redaction.ts'))
    const binary = join(paths.home, '.config/agent-director/bin/agent-director.real')
    if (!under(paths.home, realpathSync(binary))) throw new Error()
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
        return Buffer.concat(chunks).toString('utf8')
      } finally { clearTimeout(timer) }
    }
    const result = await captureBotFailureEvidence({ root: paths.root, home: paths.home, directory, stateDir, shimLog, leg, row, redact: redactSlackLogText }, process.env)
    if (result.incomplete) console.error('recorded: codex-bot failure evidence incomplete')
  } catch {
    console.error('recorded: codex-bot failure evidence unavailable'); process.exitCode = 1
  }
}
