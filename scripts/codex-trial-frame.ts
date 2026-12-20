/** The job owns both end records. It merges the scenario streams before
 * emitting any stdout and writes its stderr fence only after the reporter
 * has exited. Neither channel can advance again until the host replies. */
export const MATRIX_BUFFER_BYTES = 8 * 1024 ** 2
const INVALID = { ok: false, reason: 'Incomplete or unsafe Codex trial output' } as const
const RESULT = 'real-agent-result: '
type FrameRead = typeof INVALID | { ok: true; frame?: { text: string; result: string } }

export function codexTrialFrames(trials: readonly { script: string; trial: number }[]) {
  let index = 0, total = 0, failed = false
  let output = '', pending = '', fence = '', result = ''
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  function refuse() { failed = true; return INVALID }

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
    if (failed || !trial || total > MATRIX_BUFFER_BYTES) return refuse()
    const end = `cscb-trial-end ${trial.script}:${trial.trial}\n`
    try {
      if (channel === 'stderr') {
        fence += Buffer.from(bytes).toString('latin1')
        if (!end.startsWith(fence)) return refuse()
      } else if (!stdout(bytes)) return refuse()
      if (!result || fence !== end) return { ok: true }
      if (decoder.decode() || pending) return refuse()
      const frame = { text: output, result }
      index++
      output = pending = fence = result = ''
      return { ok: true, frame }
    } catch { return refuse() }
  }
  return { push, complete: () => !failed && index === trials.length && index > 0 }
}
