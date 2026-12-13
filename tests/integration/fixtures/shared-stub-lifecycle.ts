import { createHash } from 'node:crypto'

/** Observer-only covered reconnect barrier. Never releases or resumes work. */
export interface LifecycleSnapshot {
  row: { instance_id: string; session_id: string; state: string; cwd: string; labels: { persona: string; service: string } }
  life?: { pid: number; launch: string }
  connections: { session_id: string; worker: number }[]
  controls: number; cursor: number
  observedAt?: number
  hooks?: Record<string, unknown>[]
  submittedAt?: number[]
  reconnectedAt?: number
}
export interface ReconnectReceipt {
  instance_id: string; session_id: string; pid: number; text_hash: string; at: string
  covered: boolean; wake_ended: boolean; restart_at: number
}
/** A later Stop closes this worker's wake even if it has not been replaced
 * yet. Neither historical take-ins nor a replacement life authorize release. */
function outstandingOldWake(before: LifecycleSnapshot, current: LifecycleSnapshot, stop: number): boolean {
  if (stop < 0 || !before.life || current.life?.pid !== before.life.pid) return false
  const hooks = current.hooks ?? [], boundary = hooks[stop]!
  const own = (h: Record<string, unknown>) => h.instance_id === before.row.instance_id &&
    h.session_id === before.row.session_id && h.pid === before.life!.pid
  return hooks.slice(stop + 1).some((h, index) => own(h) && h.command === 'covered-take-in' && h.event === 'FileChanged' &&
    typeof h.text_hash === 'string' && /^[a-f0-9]{64}$/.test(h.text_hash) && h.text_hash !== boundary.text_hash &&
    Number.isFinite(Number(h.at)) && Number(h.at) >= Number(boundary.at) &&
    !hooks.slice(stop + index + 2).some(later => own(later) && later.event === 'Stop'))
}
/** Only registered hook evidence authorizes releasing a residual old wake.
 * A working row alone is never proof that this Held Message was taken in. */
export function oldWorkerWakeAfterReceipt(before: LifecycleSnapshot, current: LifecycleSnapshot, receipt: ReconnectReceipt): boolean {
  if (!receipt.covered || !receipt.wake_ended || receipt.instance_id !== before.row.instance_id ||
    receipt.session_id !== before.row.session_id || receipt.pid !== before.life?.pid ||
    !/^[a-f0-9]{64}$/.test(receipt.text_hash) || !Number.isFinite(Number(receipt.at))) throw Error('reconnect-receipt')
  const hooks = current.hooks ?? []
  const stop = hooks.findIndex(h => h.command === 'receipt' && h.event === 'Stop' &&
    h.instance_id === receipt.instance_id && h.session_id === receipt.session_id && h.pid === receipt.pid &&
    h.text_hash === receipt.text_hash && h.at === receipt.at)
  if (stop < 0) throw Error('reconnect-receipt')
  return outstandingOldWake(before, current, stop)
}
/** SR-15.2(f): an AD take-in after restart is allowed only for a Pair already
 * submitted before restart. New submissions await this persona's MCP connect. */
export function assertReconnectSubmissionGate(current: LifecycleSnapshot, restartAt: number): void {
  if (!Number.isFinite(restartAt)) throw Error('reconnect-restart-time')
  if ((current.submittedAt ?? []).some(at => !Number.isFinite(at) ||
    at >= restartAt && (current.reconnectedAt === undefined || at < current.reconnectedAt))) {
    throw Error('submission-before-mcp-reconnect')
  }
}
const SELF_EXIT_REASONS = ['hook-settings', 'cursor', 'control', 'receipt-mismatch', 'duplicate-held-input',
  'fixture-io', 'malformed-wake', 'nonzero-hook', 'closed-stdin', 'sentinel', 'pause', 'linger'] as const
const EXIT_CAUSES: readonly string[] = ['normal', 'exit-unattributed', ...SELF_EXIT_REASONS.map(r => `self-exit:${r}`)]
/** Join only this predecessor's facts in the marked window. These records
 * diagnose exits; neither they nor this summary authorize a receipt/recovery. */
export function reconnectWindowSummary(input: {
  covered: boolean; before: LifecycleSnapshot; after?: LifecycleSnapshot
  from: number; to: number; exits: Record<string, unknown>[]; observations: Record<string, unknown>[]
}) {
  if (!input.covered) return undefined
  const { before, after, from, to } = input
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) throw Error('reconnect-window')
  const sessionHash = createHash('sha256').update(before.row.session_id).digest('hex')
  const within = (at: unknown): at is number => typeof at === 'number' && Number.isFinite(at) && at >= from && at <= to
  const exits = input.exits.filter(r => Number.isSafeInteger(r.pid) && Number(r.pid) > 0 && r.pid === before.life?.pid && r.session_hash === sessionHash &&
    typeof r.at === 'string' && /^\d{1,16}(?:\.\d{1,9})?$/.test(r.at) && within(Number(r.at) * 1000) &&
    EXIT_CAUSES.includes(r.cause as string)).sort((a, b) => Number(a.at) - Number(b.at))
  const cause = exits[0]?.cause as string | undefined
  const a = before.row, b = after?.row
  const replacement = !!(b && b.instance_id === a.instance_id && b.session_id === a.session_id && b.cwd === a.cwd &&
    b.labels.persona === a.labels.persona && b.labels.service === 'cscb' &&
    ['waiting', 'working', 'ask_user', 'check_permission'].includes(b.state) && after?.life &&
    after.life.pid !== before.life?.pid && Number.isSafeInteger(after.cursor) && after.cursor >= before.cursor &&
    after.cursor === after.controls && after.connections.some(c => c.worker === after.life?.pid &&
      !before.connections.some(old => old.session_id === c.session_id)))
  const observations = input.observations.filter(r => within(r.at))
  const operations = observations.filter(r => r.event === 'ad-call' && ['pause', 'resume'].includes(r.verb as string) &&
    ['call', 'result'].includes(r.phase as string)).slice(-32).map(r => ({ verb: r.verb as string, phase: r.phase as string,
      ...(r.phase === 'result' ? { result: r.result_class === 'ok' ? 'ok' : 'error' } : {}), at: r.at as number }))
  const failures = observations.filter(r => r.event === 'server-reconnect').slice(-32).map(r => ({
    at: r.at as number, result_class: ['restart-required', 'malformed-pause'].includes(r.result_class as string) ||
      /^Err[A-Za-z0-9]{1,64}$/.test(String(r.result_class)) && !/(?:xox|xapp)/i.test(String(r.result_class)) ? String(r.result_class) : 'unknown-error',
  }))
  return { class: cause === 'exit-unattributed' ? 'stub-exit-unattributed' : cause?.startsWith('self-exit:') ? `stub-${cause}` :
    cause === 'normal' ? 'stub-normal-exit' : replacement ? 'replacement-live' : operations.length ? 'ad-operation-observed' :
      'no durable pause/resume evidence in window',
    ...(cause ? { cause, pid: before.life!.pid, session_hash: sessionHash, exit_at: Number(exits[0]!.at) * 1000 } : {}),
    from, to, replacement_live: replacement, ad_operations: operations, server_failures: failures }
}
/** Independent whitelist: values from errors, hooks or AD never pass through. */
export function lifecycleProjection(value: Record<string, unknown>): Record<string, unknown> {
  const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 'invalid'
  const word = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_$.:+-]{1,80}$/.test(v) && !/(?:xox|xapp-)/.test(v) ? v : 'invalid'
  const vocabulary: Record<string, readonly string[]> = {
    event: ['hook', 'ad-call', 'ad-read', 'server-reconnect', 'prior-worker', 'life-unavailable', 'none', 'UserPromptSubmit', 'FileChanged', 'Stop'],
    state: ['waiting', 'working', 'ask_user', 'check_permission', 'pending', 'missing', 'ended'],
    verb: ['pause', 'resume', 'get'], phase: ['call', 'result'],
    process: ['alive', 'gone'],
    process_liveness: ['alive', 'exited', 'unknown'],
    failure_reason: ['absent', 'present'],
    command: ['submitted', 'covered-take-in', 'covered-end-take-in', 'receipt', 'receipt-only', 'stop', 'ordinary-receipt', 'ordinary-stop', 'receipt-mismatch'],
  }
  const out: Record<string, unknown> = {}
  for (const key of ['event', 'command', 'verb', 'phase', 'state', 'process', 'process_liveness', 'failure_reason', 'prior_sessions', 'started_at', 'launch_started_at', 'state_changed_at', 'ended_at', 'last_seen_at', 'at', 'pid', 'child_pid', 'launch', 'session_id', 'text_hash', 'controls', 'cursor', 'connections', 'result_class', 'status']) {
    if (value[key] === undefined) continue
    if (key in vocabulary) out[key] = vocabulary[key]!.includes(value[key] as string) ? value[key] : 'other'
    else if (['pid', 'child_pid', 'controls', 'cursor', 'connections', 'status', 'prior_sessions'].includes(key)) out[key] = number(value[key])
    else if (key.endsWith('_at')) out[key] = typeof value[key] === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value[key] as string) ? value[key] : 'invalid'
    else if (key === 'text_hash') out[key] = /^[a-f0-9]{64}$/.test(String(value[key])) ? value[key] : 'invalid'
    else if (key === 'session_id') out[key] = /^[a-f0-9-]{36}$/.test(String(value[key])) ? value[key] : 'invalid'
    else if (key === 'at') out[key] = typeof value[key] === 'number' ? number(value[key])
      : /^\d{1,16}(\.\d{1,9})?$/.test(String(value[key])) ? value[key] : 'invalid'
    else out[key] = word(value[key])
  }
  return out
}
/** Transparent test instrumentation: preserve this, arguments, return values
 * and error identity. Only covered rows arm pause/resume recording. */
export function installLifecycleTrace(client: any, append: (row: object) => void, now = Date.now): void {
  const covered = new Set<string>()
  for (const verb of ['get', 'pause', 'resume']) {
    const original = client[verb]
    if (typeof original !== 'function') throw new Error('lifecycle verb unavailable')
    client[verb] = async function(this: unknown, ...args: any[]) {
      const id = args[0]?.instance_id
      const target = typeof id === 'string' && /^cscb_[a-z0-9_]+$/.test(id)
      const enabled = target && covered.has(id)
      const trace = (facts: object) => {
        // Diagnostics must not change the call, even if the trace disk fails.
        try { append({ ...lifecycleProjection({ event: 'ad-call', verb, at: now(), ...facts }),
          instance_id: typeof id === 'string' && !/(?:xox|xapp)/.test(id) ? id : 'invalid' }) } catch {}
      }
      if (enabled && verb !== 'get') trace({ phase: 'call' })
      try {
        const result = await original.apply(this, args)
        const currentCovered = target && result?.instance_id === id && result.busy_send === 'covered'
        if (verb === 'get' && target && result?.instance_id === id) {
          if (currentCovered) covered.add(id)
          else covered.delete(id)
        }
        if (verb === 'get' ? currentCovered : enabled) trace({ phase: 'result', result_class: 'ok',
          ...(verb === 'get' ? { state: result.state, session_id: result.session_id,
            process_liveness: result.process_liveness, started_at: result.started_at,
            launch_started_at: result.launch_started_at, state_changed_at: result.state_changed_at,
            ended_at: result.ended_at, last_seen_at: result.last_seen_at,
            prior_sessions: Array.isArray(result.prior_sessions) ? result.prior_sessions.length : undefined,
            failure_reason: result.failure_reason == null ? 'absent' : 'present' } : {}) })
        return result
      } catch (error) {
        if (enabled) trace({ phase: 'result', result_class: /^Err[A-Za-z0-9]{1,64}$/.test((error as any)?.name) ? (error as any).name : 'unknown-error' })
        throw error
      }
    }
  }
}
/** Existing server logs expose failures, never successful individual verbs.
 * Keep only their time/class; the free-form description is discarded. */
export function reconnectLogProjection(line: string, key: string): Record<string, unknown>[] {
  const match = /^\[(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\] \[slack\] (covered reconnect|reconnect) persona=([a-z0-9_]+): (.*)$/.exec(line)
  if (!match || match[3] !== key) return []
  const reason = match[4]!
  let result: string
  if (match[2] === 'covered reconnect') {
    const name = /^(Err[A-Za-z0-9]{1,64})(?:\s|$)/.exec(reason)?.[1]
    result = name && !/(?:xox|xapp)/i.test(name) ? name : 'unknown-error'
  } else if (reason === 'covered reconnect unavailable: restart the persona') result = 'restart-required'
  else if (reason === 'CSCB bug: malformed covered pause; retry disabled') result = 'malformed-pause'
  else return []
  return [lifecycleProjection({ event: 'server-reconnect', at: Date.parse(match[1]!), phase: 'result', result_class: result })]
}
export async function waitForCoveredReconnect(before: LifecycleSnapshot, deps: {
  observe(): Promise<LifecycleSnapshot>; now(): number; sleep(ms: number): Promise<unknown>
  trace(snapshot: LifecycleSnapshot): void; timeoutMs?: number
  afterReceipt?: ReconnectReceipt
  restartAt?: number
}): Promise<LifecycleSnapshot> {
  const deadline = deps.now() + (deps.timeoutMs ?? 20000)
  for (;;) {
    const current = await deps.observe()
    deps.trace(current)
    const a = before.row, b = current.row
    if (b.instance_id !== a.instance_id || b.session_id !== a.session_id || b.cwd !== a.cwd ||
      b.labels.persona !== a.labels.persona || b.labels.service !== 'cscb') throw new Error('reconnect-identity')
    if (![current.cursor, current.controls].every(n => Number.isSafeInteger(n) && n >= 0) ||
      current.cursor > current.controls || current.cursor < before.cursor) throw new Error('reconnect-cursor')
    const life = current.life
    if (deps.restartAt !== undefined) assertReconnectSubmissionGate(current, deps.restartAt)
    if (deps.afterReceipt) {
      assertReconnectSubmissionGate(current, deps.afterReceipt.restart_at)
      if (oldWorkerWakeAfterReceipt(before, current, deps.afterReceipt)) return current
    }
    const fresh = current.connections.some(c => c.worker === life?.pid &&
      !before.connections.some(old => old.session_id === c.session_id))
    if (['waiting', 'working', 'ask_user', 'check_permission'].includes(b.state) && life &&
      life.pid !== before.life?.pid && fresh && current.cursor === current.controls) return current
    if (!['waiting', 'working', 'ask_user', 'check_permission', 'pending', 'missing', 'ended'].includes(b.state)) throw new Error('reconnect-state')
    if (deps.now() >= deadline) {
      const old = before.life?.pid
      const stop = (current.hooks ?? []).reduce((last, h, index) => h.event === 'Stop' && h.pid === old &&
        h.instance_id === before.row.instance_id && h.session_id === before.row.session_id &&
        Number(h.at) * 1000 >= (before.observedAt ?? Infinity) ? index : last, -1)
      const deferred = outstandingOldWake(before, current, stop)
      throw Object.assign(new Error('reconnect-timeout'), { facts: { check: 'reconnect-timeout',
        cause: deferred ? 'deferred-by-old-worker-wake' : !life ? 'worker-not-live' :
          life.pid === old ? 'prior-worker-still-live' : !fresh ? 'new-mcp-connection-missing' : 'controls-not-consumed',
        pid: life?.pid ?? 0, connections: current.connections.length, cursor: current.cursor, controls: current.controls } })
    }
    await deps.sleep(Math.min(100, deadline - deps.now()))
  }
}
