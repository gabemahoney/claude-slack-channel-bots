/** Heavy Claude debug sink. Raw stderr stays in memory; only credential-masked
 * lines reach disk. No debug text is used for agent state or test verdicts. */
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, writeFileSync } from 'node:fs'
import { open, rename, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const MAX_LINE_BYTES = 64 * 1024
interface SensitiveSpan { start: number; end: number; replacement: string }

/** Union original-line matches, so masking one value cannot expose another's tail. */
function maskSensitiveSpans(line: string, spans: SensitiveSpan[]): string {
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: SensitiveSpan[] = []
  for (const span of spans) {
    const last = merged.at(-1)
    if (last && span.start < last.end) {
      if (span.end > last.end) { last.end = span.end; last.replacement = '[redacted]' }
    } else merged.push(span)
  }
  const parts: string[] = []
  let start = 0
  for (const span of merged) {
    parts.push(line.slice(start, span.start), span.replacement)
    start = span.end
  }
  return parts.join('') + line.slice(start)
}

export function debugLogRedactor(env: Record<string, string | undefined>) {
  const secrets = [...new Set(Object.entries(env)
    .filter(([name, value]) => /KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL/i.test(name) && value)
    .flatMap(([, value]) => [value!, JSON.stringify(value).slice(1, -1)]))].sort((a, b) => b.length - a.length)
  return (line: string): string => {
    if (/authorization|x-api-key|cookie/i.test(line)) return '[credential header withheld]'
    const spans: SensitiveSpan[] = []
    for (const match of line.matchAll(/(?:xox[a-z]-|xapp-|sk-ant-)[A-Za-z0-9_-]+/g)) {
      spans.push({ start: match.index!, end: match.index! + match[0].length, replacement: '[redacted]' })
    }
    for (const match of line.matchAll(/(?:https?|wss?):\/\/[^\s"'`<>]+/gi)) {
      spans.push({ start: match.index!, end: match.index! + match[0].length, replacement: '[redacted URL]' })
    }
    for (const secret of secrets) {
      for (let start = line.indexOf(secret); start >= 0; start = line.indexOf(secret, start + 1)) {
        spans.push({ start, end: start + secret.length, replacement: '[redacted]' })
      }
    }
    return maskSensitiveSpans(line, spans)
  }
}

/** Failure-only scenario evidence. Read only the selected regular files, and
 * redact in memory before creating any retained file. Missing files are normal
 * for failures before startup; unsafe paths or I/O failures report incompleteness. */
export function captureScenarioEvidence(options: { directory: string; stateDirs: readonly string[]; shimLog: string }, env: Record<string, string | undefined>): void {
  const redact = debugLogRedactor(env)
  let failed = false
  const present = (path: string, directory = false): boolean => {
    try {
      const stat = lstatSync(path)
      if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('Unsafe evidence source')
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed = true
      return false
    }
  }
  const keep = (source: string, relative: string) => {
    if (!present(source)) return
    try {
      const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      let content: string
      try {
        if (!fstatSync(fd).isFile()) throw new Error('Unsafe evidence source')
        content = readFileSync(fd, 'utf8').split('\n').map(redact).join('\n')
      } finally { closeSync(fd) }
      const destination = join(options.directory, relative)
      mkdirSync(dirname(destination), { recursive: true, mode: 0o700 })
      const output = openSync(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      try { writeFileSync(output, content) } finally { closeSync(output) }
    } catch { failed = true }
  }
  for (const stateDir of new Set(options.stateDirs)) {
    if (!present(stateDir, true)) continue
    const name = basename(stateDir)
    keep(join(stateDir, 'server.log'), join(name, 'server.log'))
    for (const journal of ['queue', 'receipt-history']) {
      const directory = join(stateDir, journal)
      if (!present(directory, true)) continue
      try {
        for (const file of readdirSync(directory)) {
          if (file.endsWith('.jsonl')) keep(join(directory, file), join(name, journal, file))
        }
      } catch { failed = true }
    }
  }
  if (options.shimLog) {
    keep(options.shimLog, 'agent-director-shim.log')
    const capture = options.shimLog + '.forced-resume'
    if (present(capture, true)) {
      keep(join(capture, 'resume-driver.out'), 'resume-driver.out')
      const reply = join(capture, 'reply')
      if (present(reply, true)) {
        // AD writes a success envelope to stdout and a refusal to stderr.
        for (const stream of ['stdout', 'stderr']) keep(join(reply, stream), 'resume-ad.' + stream)
      }
    }
  }
  if (failed) throw new Error('Scenario evidence incomplete')
}

const RESUME_LOG_BYTES = 16 * 1024
const RESUME_PROCESS_LIMIT = 256

/** Live failure log only. Keep free-form AD notes, launch arguments and
 * environment out of the job log even when the row contains them. */
export function resumeDiagnostics(capture: string, ticks: number, env: Record<string, string | undefined>, proc = '/proc', nowMs = Date.now()): string {
  const redact = debugLogRedactor(env)
  const lines: string[] = []
  const adFields = new Set(['instance_id', 'agent', 'state', 'displayed_state', 'session_id', 'process_liveness',
    'started_at', 'launch_started_at', 'ended_at', 'tmux_session_name', 'pre_trust', 'err_name', 'err_description'])
  for (const name of ['resume-driver.out', 'reply/stdout', 'reply/stderr', 'get.json']) {
    const label = 'recorded: resume ' + name
    try {
      const path = join(capture, name)
      if (!lstatSync(dirname(path)).isDirectory()) throw new Error()
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      // The full get row may contain long arguments. Bound its input as for
      // the admission diagnostic and apply the smaller cap to the projection.
      const bytes = Buffer.alloc((name === 'get.json' ? 1024 * 1024 : RESUME_LOG_BYTES) + 1)
      let size: number
      try {
        if (!fstatSync(fd).isFile()) throw new Error()
        size = readSync(fd, bytes, 0, bytes.length, 0)
      } finally { closeSync(fd) }
      // Never cut through a secret before masking it. The private EXIT
      // collector retains the full redacted streams for later inspection.
      const truncated = size === bytes.length
      const end = truncated ? bytes.lastIndexOf(10, size - 2) + 1 : size
      const text = bytes.toString('utf8', 0, end)
      if (name === 'resume-driver.out') {
        // Production stderr may be the only evidence before the awaited
        // resume returns. Keep every line, including a final fragment.
        const driver = text.split('\n')
        if (driver.at(-1) === '') driver.pop()
        for (const line of driver) lines.push(label + ' ' + redact(line))
      } else if (text.trim()) {
        const row = JSON.parse(text)
        const selected = Object.entries(row).filter(([key, value]) => adFields.has(key) && typeof value === 'string')
        const json = JSON.stringify(Object.fromEntries(selected))
        lines.push(label + ' ' + (Buffer.byteLength(json) > RESUME_LOG_BYTES ? '[oversized]' : redact(json)))
      }
      if (truncated) lines.push(label + ' [truncated]')
      else if (name === 'resume-driver.out' ? !size : !text.trim()) lines.push(label + ' [empty]')
    } catch (error) {
      lines.push(label + ((error as NodeJS.ErrnoException).code === 'ENOENT' ? ' [absent]' : ' [unavailable]'))
    }
  }
  // The heavy image need not have procps. Only stat fields 1–5 and 22
  // are needed. A process can exit between listing it and reading stat.
  lines.push('recorded: resume processes pid ppid pgid stat etimes comm')
  try {
    // Container uptime can be shorter than the start ticks in field 22.
    // Use the same boot epoch and CLK_TCK as the scenario's PID records.
    const boot = /^btime\s+(\d+)$/m.exec(readFileSync(join(proc, 'stat'), 'utf8'))
    if (!boot || !Number.isSafeInteger(ticks) || ticks <= 0) throw new Error()
    const sinceBootMs = nowMs - Number(boot[1]) * 1000
    const pids = readdirSync(proc).filter(pid => /^\d+$/.test(pid)).sort((a, b) => Number(b) - Number(a))
    for (const pid of pids.slice(0, RESUME_PROCESS_LIMIT)) {
      let stat: string
      try { stat = readFileSync(join(proc, pid, 'stat'), 'utf8') } catch { continue }
      const close = stat.lastIndexOf(')')
      const comm = stat.slice(stat.indexOf('(') + 1, close)
      const fields = stat.slice(close + 2).split(' ')
      const elapsed = Math.max(0, Math.floor((sinceBootMs - Number(fields[19]) * 1000 / ticks) / 1000))
      lines.push(`${pid} ${fields[1]} ${fields[2]} ${fields[0]} ${elapsed} ${redact(comm)}`)
    }
    if (pids.length > RESUME_PROCESS_LIMIT) lines.push('recorded: resume processes [truncated]')
  } catch {
    lines.push('recorded: resume processes [unavailable]')
  }
  // Embedded line separators must never introduce a trial accounting line.
  return lines.map(line => line.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, '?')).join('\n')
}

export interface DebugStatus {
  opened: boolean; complete: boolean; failed: boolean; drained: boolean
  drained_bytes: number; dropped_lines: number; dropped_bytes: number
}
interface DebugSinkOptions {
  open?: () => Promise<void>
  close?: () => Promise<void>
  onStatus?: (status: DebugStatus) => void
  bufferBytes?: number
}
const DEBUG_BUFFER_BYTES = 256 * 1024

/** Drain independently of asynchronous file I/O. The bounded queue includes
 * the in-flight line; overflow and sink failures discard evidence, never input.
 * A stalled writer may outlive EOF, with drained=true and complete=false. */
export async function keepDebugLog(chunks: AsyncIterable<Uint8Array>, emit: (line: string) => void | Promise<void>, env: Record<string, string | undefined>, options: DebugSinkOptions = {}): Promise<DebugStatus> {
  const status: DebugStatus = { opened: false, complete: false, failed: false, drained: false, drained_bytes: 0, dropped_lines: 0, dropped_bytes: 0 }
  const notify = () => { try { options.onStatus?.({ ...status }) } catch { /* Missing metadata is incomplete evidence. */ } }
  const queue: string[] = [], limit = options.bufferBytes ?? DEBUG_BUFFER_BYTES
  let buffered = 0, writing: Promise<void> | undefined
  const drop = (line: string) => { status.dropped_lines++; status.dropped_bytes += Buffer.byteLength(line) }
  const fail = () => {
    status.failed = true
    for (const line of queue.splice(0)) { drop(line); buffered -= Buffer.byteLength(line) }
    notify()
  }
  const pump = () => {
    if (writing || !status.opened || status.failed || !queue.length) return
    const line = queue.shift()!
    writing = Promise.resolve().then(() => emit(line)).catch(() => { drop(line); fail() }).finally(() => {
      buffered -= Buffer.byteLength(line); writing = undefined; pump()
    })
  }
  const enqueue = (line: string) => {
    const bytes = Buffer.byteLength(line)
    if (status.failed || buffered + bytes > limit) { drop(line); return }
    queue.push(line); buffered += bytes; pump()
  }
  notify()
  const opening = Promise.resolve().then(() => options.open?.()).then(() => { status.opened = true; notify(); pump() }).catch(fail)
  const redact = debugLogRedactor(env), decoder = new TextDecoder()
  let pending = '', oversized = false
  const push = (text: string, end = false) => {
    const lines = text.split('\n')
    for (const [index, piece] of lines.entries()) {
      if (oversized) status.dropped_bytes += Buffer.byteLength(piece)
      else {
        pending += piece
        if (Buffer.byteLength(pending) > MAX_LINE_BYTES) {
          status.dropped_bytes += Buffer.byteLength(pending)
          pending = ''; oversized = true; status.dropped_lines++
        }
      }
      if (index < lines.length - 1 || end) {
        if (oversized && index < lines.length - 1) status.dropped_bytes++
        if (pending || oversized || index < lines.length - 1) enqueue(oversized ? '[oversized debug line withheld]\n' : redact(pending) + '\n')
        pending = ''; oversized = false
      }
    }
  }
  try {
    for await (const chunk of chunks) {
      status.drained_bytes += chunk.byteLength
      try { push(decoder.decode(chunk, { stream: true })) } catch { fail() }
    }
    push(decoder.decode(), true)
    status.drained = true
  } catch { fail() }
  notify()
  await opening
  while (writing) await writing
  try { await options.close?.() } catch { fail() }
  status.complete = status.opened && status.drained && !status.failed && status.dropped_lines === 0
  notify()
  return status
}

/** Only fixed metadata is inspected at teardown; never debug or pane text. */
export function debugEvidenceIncomplete(directory: string): boolean {
  let statusCount = 0
  const incomplete = (directory: string): boolean => {
    const previousStatusCount = statusCount
    const entries = readdirSync(directory, { withFileTypes: true })
    if (entries.some(entry => entry.isSymbolicLink())) return true
    const directories = entries.filter(entry => entry.isDirectory())
    const names = entries.filter(entry => entry.isFile()).map(entry => entry.name)
    const statuses = names.filter(name => name.endsWith('.log.status.json'))
    statusCount += statuses.length
    if (names.some(name => name !== 'server.log' && name !== 'agent-director-shim.log' && /\.log(?:\.expected)?$/.test(name) && !names.includes(name.replace(/\.expected$/, '') + '.status.json'))) return true
    if (directories.some(entry => incomplete(join(directory, entry.name)))) return true
    if (statuses.some(name => {
      if (!lstatSync(join(directory, name)).isFile()) return true
      const status = JSON.parse(readFileSync(join(directory, name), 'utf8')) as DebugStatus
      return status.opened !== true || status.complete !== true || status.failed !== false || status.drained !== true
        || status.dropped_lines !== 0 || status.dropped_bytes !== 0 || !Number.isSafeInteger(status.drained_bytes) || status.drained_bytes < 0
        || !lstatSync(join(directory, name.slice(0, -'.status.json'.length))).isFile()
    })) return true
    // Only the selected state/journal subtrees may lack native metadata. An
    // empty invocation must still fail even beside another complete invocation.
    const stateEvidence = (names.length > 0 || directories.length > 0)
      && names.every(name => name === 'server.log')
      && directories.every(entry => entry.name === 'queue' || entry.name === 'receipt-history')
    const journalEvidence = ['queue', 'receipt-history'].includes(basename(directory))
      && !directories.length && names.every(name => name.endsWith('.jsonl'))
    return statusCount === previousStatusCount && !stateEvidence && !journalEvidence
  }
  try { return incomplete(directory) || statusCount === 0 } catch { return true }
}

/** The real asynchronous file/status adapter, also exercised with scratch files. */
export async function captureDebugLog(path: string | undefined, chunks: AsyncIterable<Uint8Array>, env: Record<string, string | undefined>): Promise<DebugStatus> {
  let file: FileHandle | undefined, publishing = Promise.resolve()
  const onStatus = (status: DebugStatus) => {
    if (!path) return
    // Separate async writes keep even a stalled status file off the reader.
    publishing = publishing.then(async () => {
      await writeFile(path + '.status.json.next', JSON.stringify(status) + '\n', { mode: 0o600, flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW })
      await rename(path + '.status.json.next', path + '.status.json')
    }).catch(() => {})
  }
  const status = await keepDebugLog(chunks, async line => { await file!.writeFile(line) }, env, {
    open: async () => {
      if (!path) throw new Error('Debug path unavailable')
      file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    },
    close: async () => { await file?.close() }, onStatus,
  })
  await publishing
  return status
}

if (import.meta.main) {
  if (!existsSync('/etc/cscb-ci-image')) process.exit(1)
  if (process.argv[2] === 'check') {
    if (!process.argv[3] || debugEvidenceIncomplete(process.argv[3])) console.log('recorded: evidence incomplete (Claude debug)')
  } else if (process.argv[2] === 'resume') {
    console.log(resumeDiagnostics(process.argv[3]!, Number(process.argv[4]), process.env))
  } else if (process.argv[2] === 'scenario') {
    const [, , , directory, shimLog, ...stateDirs] = process.argv
    try {
      if (!directory || shimLog === undefined) throw new Error('Missing evidence path')
      captureScenarioEvidence({ directory, shimLog, stateDirs }, process.env)
    } catch {
      console.error('recorded: evidence incomplete (scenario logs)')
      process.exitCode = 1
    }
  } else await captureDebugLog(process.argv[2], Bun.stdin.stream(), process.env)
}
