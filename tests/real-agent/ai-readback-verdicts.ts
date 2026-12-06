/** Pure CLI verdicts shared by marked-image controls and host regressions. */
export const AC15_DENIED_REASON = /^non-reply tool action observed$/
const recordPrefix = 'recorded: AI current-turn field comparison '

interface ReadbackResult {
  exitCode: number | null
  stdout: { toString(): string }
  stderr: { toString(): string }
}
interface ReadbackIdentity {
  seq: number
  part: number
  receipt_uuid: string
  session_id: string
  actual_model: string
}

export function rejectedReadback(result: ReadbackResult, reason: RegExp): boolean {
  // console.error terminates CLI reasons with LF; keep anchored reasons exact.
  return result.exitCode === 1 && reason.test(result.stderr.toString().trimEnd())
    && !result.stdout.toString().includes(recordPrefix)
}

export function acceptedReadback(result: ReadbackResult, expected: ReadbackIdentity): boolean {
  if (result.exitCode !== 0) return false
  const record = result.stdout.toString().split('\n').find(line => line.startsWith(recordPrefix))
  if (!record) return false
  try {
    const parsed = JSON.parse(record.slice(recordPrefix.length))
    return (Object.keys(expected) as (keyof ReadbackIdentity)[]).every(key => parsed[key] === expected[key])
  } catch { return false }
}
