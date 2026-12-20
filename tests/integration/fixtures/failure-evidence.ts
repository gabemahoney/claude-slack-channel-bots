/** Bounded failure logs only: no credentials/config, native processes or agent state. */
import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, relative, resolve, sep } from 'node:path'
import { debugLogRedactor } from '../../real-agent/real-debug-log.ts'

const LOG_BYTES = 4 * 1024 * 1024
const SCRIPT_BYTES = 16 * 1024 * 1024
const LINE_BYTES = 64 * 1024
const TRUNCATED = '--- failure evidence truncated: script byte limit ---\n'
// Leave room for the shell's fixed startup/failure marker too.
const OUTPUT_RESERVE = 256
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const FILE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

interface FailureEvidenceOptions {
  root: string
  stateDirs: readonly string[]
  currentState: string
  shimLog: string
  adRoot?: string
}

/** Descriptor-relative traversal pins ancestors and never follows a link within root. */
function inDirectory<T>(root: string, rootFd: number, path: string, read: (fd: number) => T): T {
  const within = relative(root, resolve(path))
  if (within === '..' || within.startsWith(`..${sep}`) || within.startsWith(sep)) throw new Error('Unsafe evidence directory')
  const opened: number[] = []
  let fd = rootFd
  try {
    for (const part of within ? within.split(sep) : []) {
      fd = openSync(`/proc/self/fd/${fd}/${part}`, DIRECTORY_FLAGS)
      opened.push(fd)
    }
    return read(fd)
  } finally { for (const handle of opened.reverse()) closeSync(handle) }
}

/** Read a bounded snapshot only after verifying the no-follow descriptor is regular. */
function recentFile(directoryFd: number, name: string, budget: { remaining: number }): { bytes: Buffer; truncated: boolean } {
  const fd = openSync(`/proc/self/fd/${directoryFd}/${name}`, FILE_FLAGS)
  try {
    const before = fstatSync(fd)
    if (!before.isFile() || before.nlink !== 1 || !Number.isSafeInteger(before.size)) throw new Error('Unsafe evidence file')
    const length = Math.min(budget.remaining, before.size), start = before.size - length
    // Charge attempted bytes too, so an unstable file cannot multiply the read budget.
    budget.remaining -= length
    const bytes = Buffer.alloc(length)
    let read = 0
    while (read < length) {
      const count = readSync(fd, bytes, read, length - read, start + read)
      if (!count) throw new Error('Incomplete evidence read')
      read += count
    }
    const after = fstatSync(fd)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error('Changed evidence file')
    return { bytes, truncated: start > 0 }
  } finally { closeSync(fd) }
}

/** One byte-limited, line-framed sink, shared by every selected log. */
function createEvidenceOutput(env: Record<string, string | undefined>, emit: (text: string) => void) {
  const redact = debugLogRedactor(env), decoder = new TextDecoder('utf-8', { fatal: true })
  let emitted = 0, full = false
  const output = (text: string): boolean => {
    if (full) return false
    const bytes = Buffer.byteLength(text)
    if (emitted + bytes > SCRIPT_BYTES - OUTPUT_RESERVE) {
      emit(TRUNCATED); emitted += Buffer.byteLength(TRUNCATED); full = true
      return false
    }
    emit(text); emitted += bytes
    return true
  }
  const marker = (text: string) => output(`  | [failure evidence ${text}]\n`)
  const lines = (bytes: Buffer, truncated: boolean): void => {
    // A tail can start inside a credential or a UTF-8 sequence. Never emit that fragment.
    let start = truncated ? bytes.indexOf(10) + 1 : 0
    if (truncated) { marker('truncated: older bytes and first partial line withheld'); if (!start) return }
    while (start < bytes.length && !full) {
      const end = bytes.indexOf(10, start)
      if (end < 0) { marker('incomplete trailing line withheld'); break }
      if (end + 1 - start > LINE_BYTES) marker('oversized line withheld')
      else {
        try {
          const text = redact(decoder.decode(bytes.subarray(start, end)))
          if (Buffer.byteLength(text) + 1 > LINE_BYTES) marker('oversized redacted line withheld')
          else output(`  | ${text}\n`)
        } catch { marker('invalid text line withheld') }
      }
      start = end + 1
    }
  }
  return { get full() { return full }, output, marker, lines }
}
type EvidenceOutput = ReturnType<typeof createEvidenceOutput>

function keepLog(out: EvidenceOutput, fd: number, name: string, budget: { remaining: number }, label: string): void {
  if (!out.output(`--- failure evidence begin: ${label} ---\n`)) return
  try {
    const recent = recentFile(fd, name, budget)
    out.lines(recent.bytes, recent.truncated)
  } catch { out.marker('source skipped: unavailable or unsafe') }
  out.output(`--- failure evidence end: ${label} ---\n`)
}

function keepState(out: EvidenceOutput, root: string, rootFd: number, path: string, ordinal: number): void {
  try {
    inDirectory(root, rootFd, path, fd => {
      const rotations = readdirSync(`/proc/self/fd/${fd}`).filter(name => /^server\.log\.[1-9][0-9]*$/.test(name))
        .sort((a, b) => { const left = BigInt(a.slice(11)), right = BigInt(b.slice(11)); return left < right ? -1 : left > right ? 1 : 0 })
      const budget = { remaining: LOG_BYTES }
      for (const name of ['server.log', ...rotations]) {
        if (out.full) break
        if (!budget.remaining) { out.marker('truncated: older server log generations withheld'); break }
        keepLog(out, fd, name, budget, `server state=${ordinal} generation=${name === 'server.log' ? '0' : name.slice(11)}`)
      }
    })
  } catch { out.marker(`state=${ordinal} skipped: unavailable or unsafe`) }
}

/** Diagnostic-only output. Mask every complete line before it reaches the runner. */
export function collectFailureEvidence(options: FailureEvidenceOptions, env: Record<string, string | undefined>, emit: (text: string) => void): void {
  const out = createEvidenceOutput(env, emit)
  let rootFd: number | undefined
  try {
    if (!options.root || resolve(options.root) === sep) throw new Error('Missing scenario root')
    const root = resolve(options.root)
    rootFd = openSync(root, DIRECTORY_FLAGS)
    const dirs = [...new Set(options.stateDirs.map(path => resolve(path)))]
    const current = resolve(options.currentState || root)
    const ordered = [...(dirs.includes(current) ? [current] : []), ...dirs.slice().reverse().filter(path => path !== current)]
    const state = (path: string) => keepState(out, root, rootFd!, path, dirs.indexOf(path) + 1)
    // Prioritize the failing state and original AD chronology before older states.
    if (ordered[0]) state(ordered[0])
    if (!out.full && options.shimLog) {
      try {
        if (basename(options.shimLog) !== 'agent-director-shim.log') throw new Error('Unexpected shim log')
        inDirectory(root, rootFd, dirname(options.shimLog), fd => keepLog(out, fd, 'agent-director-shim.log', { remaining: LOG_BYTES }, 'agent-director shim'))
      } catch { out.marker('shim skipped: unavailable or unsafe') }
    }
    if (!out.full && options.adRoot) {
      try {
        inDirectory(root, rootFd, options.adRoot, fd => keepLog(out, fd, 'ad-trail.jsonl', { remaining: LOG_BYTES }, 'agent-director trail'))
      } catch { out.marker('trail skipped: unavailable or unsafe') }
    }
    if (!out.full && options.shimLog) {
      try {
        if (basename(options.shimLog) !== 'agent-director-shim.log') throw new Error('Unexpected shim log')
        inDirectory(root, rootFd, dirname(options.shimLog), fd => keepLog(out, fd, 'agent-director-shim.log.ends', { remaining: LOG_BYTES }, 'agent-director shim ends'))
      } catch { out.marker('shim ends skipped: unavailable or unsafe') }
    }
    for (const path of ordered.slice(1)) { if (out.full) break; state(path) }
  } catch { out.marker('incomplete: scenario logs unavailable') }
  finally { if (rootFd !== undefined) closeSync(rootFd) }
}

if (import.meta.main) {
  const [, , root, shimLog, currentState, adRoot, ...stateDirs] = process.argv
  try {
    collectFailureEvidence({ root, shimLog, currentState, adRoot, stateDirs }, process.env, text => { writeFileSync(1, text) })
  } catch {
    // The shell redirects only this safe stdout to its stderr; Bun's stderr is withheld.
    process.exitCode = 1
  }
}
