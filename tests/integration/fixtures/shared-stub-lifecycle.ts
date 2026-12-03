/** Observer-only covered reconnect barrier. Never releases or resumes work. */
export interface LifecycleSnapshot {
  row: { instance_id: string; session_id: string; state: string; cwd: string; labels: { persona: string; service: string } }
  life?: { pid: number; launch: string }
  connections: { session_id: string; worker: number }[]
  controls: number; cursor: number
}
/** Independent whitelist: values from errors, hooks or AD never pass through. */
export function lifecycleProjection(value: Record<string, unknown>): Record<string, unknown> {
  const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 'invalid'
  const word = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_$.:+-]{1,80}$/.test(v) && !/(?:xox|xapp-)/.test(v) ? v : 'invalid'
  const vocabulary: Record<string, readonly string[]> = {
    event: ['hook', 'ad-call', 'ad-read', 'prior-worker', 'life-unavailable', 'none', 'UserPromptSubmit', 'FileChanged', 'Stop'],
    state: ['waiting', 'working', 'ask_user', 'check_permission', 'pending', 'missing', 'ended'],
    verb: ['pause', 'resume', 'get'], phase: ['call', 'result'],
    process: ['alive', 'gone'],
    command: ['submitted', 'covered-take-in', 'receipt', 'receipt-only', 'stop', 'ordinary-receipt', 'ordinary-stop', 'receipt-mismatch'],
  }
  const out: Record<string, unknown> = {}
  for (const key of ['event', 'command', 'verb', 'phase', 'state', 'process', 'at', 'pid', 'child_pid', 'launch', 'session_id', 'text_hash', 'controls', 'cursor', 'connections', 'result_class', 'status']) {
    if (value[key] === undefined) continue
    if (key in vocabulary) out[key] = vocabulary[key]!.includes(value[key] as string) ? value[key] : 'other'
    else if (['pid', 'child_pid', 'controls', 'cursor', 'connections', 'status'].includes(key)) out[key] = number(value[key])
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
export function installLifecycleTrace(prototype: any, append: (row: object) => void, now = Date.now): void {
  const covered = new Set<string>()
  for (const verb of ['get', 'pause', 'resume']) {
    const original = prototype[verb]
    if (typeof original !== 'function') throw new Error('lifecycle verb unavailable')
    prototype[verb] = async function(this: unknown, ...args: any[]) {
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
          ...(verb === 'get' ? { state: result.state, session_id: result.session_id } : {}) })
        return result
      } catch (error) {
        if (enabled) trace({ phase: 'result', result_class: /^Err[A-Za-z0-9]{1,64}$/.test((error as any)?.name) ? (error as any).name : 'unknown-error' })
        throw error
      }
    }
  }
}
export async function waitForCoveredReconnect(before: LifecycleSnapshot, deps: {
  observe(): Promise<LifecycleSnapshot>; now(): number; sleep(ms: number): Promise<unknown>
  trace(snapshot: LifecycleSnapshot): void; timeoutMs?: number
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
    const fresh = current.connections.some(c => c.worker === life?.pid &&
      !before.connections.some(old => old.session_id === c.session_id))
    if (['waiting', 'working', 'ask_user', 'check_permission'].includes(b.state) && life &&
      life.pid !== before.life?.pid && fresh && current.cursor === current.controls) return current
    if (!['waiting', 'working', 'ask_user', 'check_permission', 'pending', 'missing', 'ended'].includes(b.state)) throw new Error('reconnect-state')
    if (deps.now() >= deadline) throw new Error('reconnect-timeout')
    await deps.sleep(Math.min(100, deadline - deps.now()))
  }
}
