/** Pure verdicts for test-73; no agent, filesystem or transport access. */
export const KILL_RESUME_ITERATIONS = 20
export const KILL_RESUME_POLL_MS = 250
export const KILL_RESUME_OBSERVE_MS = 30_000
export const KILL_RESUME_FORCE_OBSERVE_MS = 20_000
export const KILL_RESUME_KILL_OFFSET_MS = 200
export function watchDelayMs(index: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= KILL_RESUME_ITERATIONS) throw new Error('invalid iteration')
  return Math.round(index * 500 / (KILL_RESUME_ITERATIONS - 1))
}
/** Validate journal evidence against the settings actually passed to this launch. */
export function assertKillResumeWatchRoute(watch: { path: string; route: string }, argv: readonly string[]) {
  const index = argv.indexOf('--settings')
  if (index < 0 || !argv[index + 1]) throw new Error('launch has no settings')
  const entries = JSON.parse(argv[index + 1]!).hooks?.FileChanged
  if (!Array.isArray(entries) || !entries.some(e => Array.isArray(e.hooks) && e.hooks.length > 0)) throw new Error('launch has no FileChanged command')
  const matchers = entries.filter(e => Array.isArray(e.hooks) && e.hooks.length === 0 && typeof e.matcher === 'string' && e.matcher.startsWith('/'))
  const expected = matchers.length === 0 ? 'session-start' : 'settings-matcher'
  if ((expected === 'settings-matcher' && !matchers.some(e => e.matcher === watch.path)) || watch.route !== expected) {
    throw new Error('watch route does not match launch settings')
  }
  return expected
}
export interface StubSubmission { command: string; event: string; pid: number; session_id: string }
export function isConsumedKillResumeTake(takes: readonly StubSubmission[], launch: { pid: number; session: string } | undefined): boolean {
  const take = takes[0]
  return !!launch && takes.length === 1 && take!.command === 'submitted' && take!.event === 'UserPromptSubmit'
    && take!.pid === launch.pid && take!.session_id === launch.session
}
export function classifyKillResume(answer: any, takes: readonly StubSubmission[], launch: { pid: number; token: string; session: string } | undefined,
  wakeChanges: { mtime_ns: string }[] = [], registeredMs?: number) {
  const result = answer?.lookup === 'found' ? answer.result : undefined
  if (!launch) return 'other'
  const ownTake = isConsumedKillResumeTake(takes, launch)
  if (result?.final === true && ownTake && result.launch_token === launch.token && result.session_id === launch.session
    && (result.class === 'delivered_confirmed'
      || (result.class === 'sent_unconfirmed' && ['handed_over_not_proven', 'wait_turn_raced'].includes(result.reason)))) return 'delivered-new-launch'
  if (result?.class === 'not_started' && result.final === true && result.resend_safe === true
    && result.retry_with === 'new_id' && takes.length === 0) return 'finalized-resend-safe'
  if (result?.final === false && takes.length === 0) {
    if (Number.isFinite(registeredMs) && wakeChanges.length > 0
      && wakeChanges.every(change => Number(change.mtime_ns) / 1e6 < registeredMs!)) return 'lost-startup-wake'
    return 'stuck-nonfinal'
  }
  return 'other'
}
