import { readFileSync, readlinkSync } from 'node:fs'

// The CLI harness and its cleanup have separate 2 s and 1 s bounds, leaving
// room for this wait within Bun's default 5 s test timeout.
const DEFAULT_TIMEOUT_MS = 1_000
const POLL_INTERVAL_MS = 10
let procMatchesPidNamespace: boolean | undefined

function isProcessGone(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && (error.code === 'ENOENT' || error.code === 'ESRCH')
}

function processState(stat: string): string {
  // Command names can contain ') '; the final delimiter precedes the state.
  return /^\) ([A-Za-z]) /.exec(stat.slice(stat.lastIndexOf(') ')))?.[1] ?? 'unknown'
}

/** Accept only a missing process or a killed process awaiting reaping. */
export function isProcessStopped(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH') return true
    throw error
  }
  // Check kill first, and never read a foreign PID from a host-mounted /proc.
  procMatchesPidNamespace ??= readlinkSync('/proc/self') === String(process.pid)
  if (!procMatchesPidNamespace) return false
  try {
    return processState(readFileSync(`/proc/${pid}/stat`, 'utf8')) === 'Z'
  } catch (error) {
    // An open/read reap race needs a fresh kill ESRCH observation on the next poll.
    if (isProcessGone(error)) return false
    throw error
  }
}

export interface DescendantExitOptions {
  readStat?: (path: string) => string
  timeoutMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Shared by the real CLI signal cases and their deterministic regression cases.
 * Socket disconnection and CLI exit do not prove that every descendant stopped.
 * Poll all recorded PIDs against one deadline, yielding between observations.
 */
export async function expectDescendantsStopped(pids: readonly number[], options: DescendantExitOptions = {}): Promise<void> {
  const readStat = options.readStat ?? ((path: string) => readFileSync(path, 'utf8'))
  const now = options.now ?? (() => performance.now())
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => { setTimeout(resolve, ms) }))
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new Error('Descendant exit timeout must be finite and non-negative')
  const deadline = now() + timeoutMs

  while (true) {
    const survivors: string[] = []
    for (const pid of pids) {
      let stat: string
      try {
        stat = readStat(`/proc/${pid}/stat`)
      } catch (error) {
        // Read directly, accepting ENOENT or ESRCH from the open/read reap race.
        if (isProcessGone(error)) continue
        throw new Error(`Could not read state of descendant PID ${pid}`)
      }
      // The command name may contain ') '; use its last delimiter and expose
      // only a single state letter, never raw stat content or error text.
      const state = processState(stat)
      // A killed orphan can remain a zombie until the container's init reaps it.
      if (state !== 'Z') survivors.push(`PID ${pid} state ${state}`)
    }
    if (survivors.length === 0) return
    const remainingMs = deadline - now()
    if (remainingMs <= 0) throw new Error(`Descendants still live at exit deadline: ${survivors.join(', ')}`)
    await sleep(Math.min(POLL_INTERVAL_MS, remainingMs))
  }
}
