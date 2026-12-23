/** The job owns both end records. It merges the scenario streams before
 * emitting any stdout and writes its stderr fence only after the reporter
 * has exited. Neither channel can advance again until the host replies. */
export const MATRIX_BUFFER_BYTES = 8 * 1024 ** 2
const INVALID = { ok: false, reason: 'Incomplete or unsafe Codex trial output' } as const
const RESULT = 'real-agent-result: '
export const CODEX_TRIAL_STOP_WORDS = ['turn-failed', 'bound', 'oracle', 'cscb', 'ad', 'lifecycle', 'cleanup'] as const
type FrameRead = (typeof INVALID & { stop?: typeof CODEX_TRIAL_STOP_WORDS[number] }) | { ok: true; frame?: { text: string; result: string } }

export function codexTrialFrames(trials: readonly { script: string; trial: number }[]) {
  let index = 0, total = 0, failed = false
  let output = '', pending = '', fence = '', result = ''
  const closed = new Set<'stdout' | 'stderr'>()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  function refuse() { failed = true; return INVALID }
  function complete() { return !failed && index === trials.length && index > 0 }

  function endStream(channel: 'stdout' | 'stderr') {
    if (failed || closed.has(channel)) return refuse().ok
    closed.add(channel)
    try {
      // Stdout may end without a result on a stop. A closed stderr, however,
      // cannot finish a missing/truncated fence on a later stdout read.
      if (channel === 'stdout' && (decoder.decode() || pending)) return refuse().ok
      const trial = trials[index]
      if (channel === 'stderr' && trial && fence !== `cscb-trial-end ${trial.script}:${trial.trial}\n`) return refuse().ok
      if (closed.size === 2 && !complete()) return refuse().ok
      return true
    } catch { return refuse().ok }
  }

  function stdout(bytes: Uint8Array) {
    if (result) return false
    const text = decoder.decode(bytes, { stream: true })
    output += text
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      pending += lines[i]
      if (i === lines.length - 1) break
      if (pending.startsWith('real-agent-result')) {
        if (!pending.startsWith(RESULT) || i !== lines.length - 2 || lines[i + 1] ||
            bytes.at(-1) !== 10) return false
        result = pending
      }
      pending = ''
    }
    return true
  }

  function push(channel: 'stdout' | 'stderr', bytes: Uint8Array): FrameRead {
    const trial = trials[index]
    total += bytes.length
    if (failed || closed.has(channel) || !trial || total > MATRIX_BUFFER_BYTES) return refuse()
    const end = `cscb-trial-end ${trial.script}:${trial.trial}\n`
    try {
      if (channel === 'stderr') {
        fence += Buffer.from(bytes).toString('latin1')
        const stops = CODEX_TRIAL_STOP_WORDS.map(stop => ({ stop, fence: `cscb-trial-stop ${trial.script}:${trial.trial} ${stop}\n${end}` }))
        const stopped = stops.find(candidate => candidate.fence === fence)
        if (stopped) {
          refuse()
          return result ? INVALID : { ...INVALID, stop: stopped.stop }
        }
        if (!end.startsWith(fence) && !stops.some(candidate => candidate.fence.startsWith(fence))) return refuse()
      } else if (!stdout(bytes)) return refuse()
      if (!result || fence !== end) return { ok: true }
      if (decoder.decode() || pending) return refuse()
      const frame = { text: output, result }
      index++
      output = pending = fence = result = ''
      return { ok: true, frame }
    } catch { return refuse() }
  }
  return { push, endStream, complete }
}
