/** Shared ownership of every automatic keystroke. */
import { NOT_NOW_RETRY_MS } from './delivery-constants.ts'
import { ownRowRetryReadGoes, runDetachedRecoveryAttempt, runOutsideAttempts } from './unavailable-retry.ts'

export { NOT_NOW_RETRY_MS } from './delivery-constants.ts'
export interface DeliveryClock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
export const systemDeliveryClock: DeliveryClock = {
  now: Date.now, setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>),
}
export type TypingOwner = 'delivery' | 'reconnect'
export interface DeliveryRowObservation { state: string; instance_id?: string; started_at?: string; session_id?: string; launch_started_at?: string | null }
export interface DeliveryRowBinding { readonly instance_id: string; readonly started_at: string; readonly session_id: string }
type RelaunchObserver = (key: string, row: DeliveryRowObservation, firstBinding?: DeliveryRowBinding) => void
export type DeliveryLaunchObservation =
  | { readonly source: 'pending'; readonly row: DeliveryRowObservation }
  | { readonly source: 'resume-returned'; readonly binding: DeliveryRowBinding; readonly startedAfter: number }
export interface ReconnectInput {
  session: string
  launchStartedAt?: string | null
  /** Process-local identity from before text; absent on a recovered durable draft. */
  connectionBaseline?: { readonly entry: object | undefined }
}
export interface CoveredReconnectRequest { readonly identity: string; readonly session: string }
export interface CoveredReconnectRun {
  readonly session: string
  readonly request?: CoveredReconnectRequest
  /** Selected by actual pause refusals; plain deferrals preserve this spacing. */
  retryDelayMs?: number
  /** Dispose refusal reporting when this run completes or is invalidated. */
  onRetired?(): void
  exhausted?: boolean
  resumePending?: boolean
  /** A refused adoption still owes its ordinary call if local admission had to wait. */
  ordinaryResumePending?: boolean
  resumeRefused?: unknown
  priorConnection?: object
  resumeAttempt?: { instance: string; rowStartedAt: string; pausedAt?: string | null; connection?: object; unknown: boolean; reconcileBy?: number }
  replacementLaunch?: { instance: string; rowStartedAt: string; startedAt: string }
}
export interface DeliveryLifecycle {
  beginCoveredReconnect(key: string, session: string): CoveredReconnectRun | undefined
  coveredReconnectRun(key: string): CoveredReconnectRun | undefined
  finishCoveredReconnectRun(key: string, run: CoveredReconnectRun): void
  requestCoveredReconnect(key: string, identity: string, session: string): void
  coveredReconnect(key: string): CoveredReconnectRequest | undefined
  finishCoveredReconnect(key: string, request: CoveredReconnectRequest): void
  inputHeld(key: string): boolean
  holdInput(key: string): void
  releaseInput(key: string): void
  active(key?: string): boolean
  pause(ms: number): Promise<void>
  activate(key: string): void
  observeRow(key: string, row: DeliveryRowObservation): void
  rowBinding(key: string): DeliveryRowBinding | undefined
  observeResumedLaunch(key: string, binding: DeliveryRowBinding, startedAfter: number): void
  setLaunchObserver(callback: (key: string, observation: DeliveryLaunchObservation) => void): void
  setRelaunchObserver(callback: RelaunchObserver): void
  setFirstWaitingObserver(callback: (key: string, row: DeliveryRowObservation) => void): void
  matchesRow(key: string, row: DeliveryRowObservation): boolean
  hasWaited(key: string): boolean
  owner(key: string): TypingOwner | 'free'
  acquire(key: string, owner: TypingOwner): (() => void) | undefined
  ownsLease(key: string, release: (() => void) | undefined): boolean
  reconnectInput(key: string): ReconnectInput | undefined
  rememberReconnectInput(key: string, input: ReconnectInput): void
  clearReconnectInput(key: string): void
  /** A budget wait also exposes its remaining delay to the queued executor. */
  deferred(key: string): { due: boolean; delayMs?: number } | undefined
  /** An explicit budget delay overrides ordinary reconnect/refusal spacing once. */
  defer(key: string, delayMs?: number): void
  clearDeferred(key: string): void
  engineRunning(key: string, running: boolean): void
  setReconnect(callback: (key: string) => Promise<void>): void
  retryReconnect(key: string): Promise<void>
  setRecovery(callback: (key: string) => Promise<boolean>): void
  recoverBeforeReconnect(key: string): Promise<boolean>
  forget(key: string): void
  quiesceReconnects(): void
  stop(): Promise<void>
}
export function createDeliveryLifecycle(options: {
  clock?: DeliveryClock
  onError?: (error: unknown) => void
}): DeliveryLifecycle {
  const clock = options.clock ?? systemDeliveryClock
  interface State {
    // null means conflicting or incomplete identity while the session was empty.
    unboundRow?: Pick<DeliveryRowBinding, 'instance_id' | 'started_at'> | null
    rowBinding?: DeliveryRowBinding; coveredRun?: CoveredReconnectRun; covered?: CoveredReconnectRequest & { done?: boolean }; inputHeld?: boolean; state?: string; session?: string; launchStartedAt?: string | null; waited: boolean; owner: TypingOwner | 'free'; lease?: object; running: boolean; disabled?: boolean; deferred?: { dueAt: number; budgetWait?: true }; timer?: unknown; reconnecting?: Promise<void>; reconnectInput?: ReconnectInput
  }
  const states = new Map<string, State>()
  let stopped = false, reconnect: ((key: string) => Promise<void>) | undefined, recovery: ((key: string) => Promise<boolean>) | undefined
  let launchObserver: ((key: string, observation: DeliveryLaunchObservation) => void) | undefined
  let relaunchObserver: RelaunchObserver | undefined
  let firstWaitingObserver: ((key: string, row: DeliveryRowObservation) => void) | undefined
  const pauses = new Map<unknown, () => void>()
  function state(key: string): State { let s = states.get(key); if (!s) { s = { waited: false, owner: 'free', running: false }; states.set(key, s) }; return s }
  function cancel(s: State): void { if (s.timer !== undefined) clock.clearTimeout(s.timer); s.timer = undefined }
  // A live status carries no identity. Keep the original empty-session row
  // across those reads, but never bridge a launch boundary or a replacement.
  function observeFirstBinding(s: State, row: DeliveryRowObservation, boundary: boolean): DeliveryRowBinding | undefined {
    if (boundary) { s.unboundRow = undefined; return }
    if (row.session_id === undefined) return
    const prior = s.unboundRow
    const sameRow = !!prior && prior.instance_id === row.instance_id && prior.started_at === row.started_at
    if (row.session_id !== '') {
      s.unboundRow = undefined
      return sameRow ? s.rowBinding : undefined
    }
    if (prior === undefined && row.instance_id && row.started_at) {
      s.unboundRow = { instance_id: row.instance_id, started_at: row.started_at }
    } else if (!sameRow) s.unboundRow = null
  }
  function retireRun(s: State): void {
    const run = s.coveredRun
    s.coveredRun = undefined
    if (!run) return
    const retire = run.onRetired
    delete run.retryDelayMs
    delete run.onRetired
    retire?.()
  }
  function arm(key: string, s: State): void {
    if (!ownRowRetryReadGoes(key)) return
    cancel(s)
    // A retained control draft owns its continuation even if MCP connects
    // before Enter. The engine cannot append delivery text to that draft.
    if (stopped || s.disabled || s.coveredRun?.exhausted || s.inputHeld || !s.deferred || (s.running && !s.reconnectInput) || !reconnect) return
    // Accepted recovery belongs to this lifecycle. Native timers must not
    // retain the initiating retry's authority after that retry stops.
    const delayMs = Math.max(1, s.deferred.dueAt - clock.now())
    s.timer = runOutsideAttempts(() => clock.setTimeout(() => {
      s.timer = undefined
      void api.retryReconnect(key).catch(error => options.onError?.(error)).finally(() => arm(key, s))
    }, delayMs))
  }
  const api: DeliveryLifecycle = {
    beginCoveredReconnect(key, session) {
      if (!ownRowRetryReadGoes(key) || !api.active(key)) return undefined
      const s = state(key)
      if (!s.coveredRun || s.coveredRun.session !== session) { retireRun(s); s.coveredRun = { session, request: api.coveredReconnect(key) } }
      return s.coveredRun
    },
    coveredReconnectRun: key => state(key).coveredRun,
    finishCoveredReconnectRun(key, run) {
      const s = state(key)
      if (s.coveredRun !== run || run.exhausted) return
      retireRun(s)
      if (!api.coveredReconnect(key)) api.clearDeferred(key)
    },
    requestCoveredReconnect(key, identity, session) {
      if (!ownRowRetryReadGoes(key) || !api.active(key)) return
      const s = state(key)
      if (s.coveredRun?.exhausted) return
      if (s.session !== undefined && s.session !== session) return
      if (s.covered?.identity === identity && s.covered.session === session) {
        if (!s.covered.done && !s.deferred) api.defer(key)
        return
      }
      s.covered = { identity, session }
      if (!s.deferred) api.defer(key)
    },
    coveredReconnect(key) { const r = state(key).covered; return r?.done ? undefined : r },
    finishCoveredReconnect(key, request) {
      const s = state(key)
      if (s.covered !== request) return
      s.covered.done = true
      api.clearDeferred(key)
    },
    inputHeld: key => state(key).inputHeld === true,
    holdInput(key) { const s = state(key); s.inputHeld = true; cancel(s) },
    releaseInput(key) { const s = state(key); s.inputHeld = false; arm(key, s) },
    active: key => !stopped && (key === undefined || !state(key).disabled),
    pause(ms) { return new Promise<void>(resolve => { if (stopped) { resolve(); return }; const timer = clock.setTimeout(() => { pauses.delete(timer); resolve() }, ms); pauses.set(timer, resolve) }) },
    activate(key) { state(key).disabled = false },
    observeRow(key, row) {
      const s = state(key)
      // Only actual full rows supply a binding; status never completes one.
      if (row.instance_id !== undefined || row.started_at !== undefined || row.session_id !== undefined) {
        s.rowBinding = row.instance_id && row.started_at && row.session_id
          ? { instance_id: row.instance_id, started_at: row.started_at, session_id: row.session_id } : undefined
      }
      if (s.covered && row.session_id !== undefined && row.session_id !== s.covered.session) {
        s.covered = undefined
        api.clearDeferred(key)
      }
      if (s.coveredRun && row.session_id !== undefined && row.session_id !== s.coveredRun.session) {
        retireRun(s)
        api.clearDeferred(key)
      }
      // AD exposes the launch start only while pending. Keep that fresh row
      // fact across report-in and MCP registration, including during resume.
      if (s.coveredRun?.resumeAttempt && row.state === 'pending' && row.session_id === s.coveredRun.session &&
          row.instance_id && row.started_at && row.launch_started_at) {
        s.coveredRun.replacementLaunch = { instance: row.instance_id, rowStartedAt: row.started_at, startedAt: row.launch_started_at }
      }
      if (row.state === 'pending') launchObserver?.(key, { source: 'pending', row })
      const boundary = ['pending', 'ended', 'missing'].includes(row.state)
      const firstBinding = observeFirstBinding(s, row, boundary)
      const changed = (boundary && row.state !== s.state) ||
        (s.session !== undefined && row.session_id !== undefined && row.session_id !== s.session)
      if (changed) {
        s.waited = false; s.reconnectInput = undefined
        // A covered pause can end this Conversation before its call returns
        // or its refusal is reconciled. Its current reconnect keeps the exact
        // lease through the fresh finished-row read and resume, until finally.
        const coveredReconnectOwnsEnd = (row.state === 'ended' || row.state === 'missing') &&
          api.active(key) && s.owner === 'reconnect' && s.lease !== undefined &&
          s.coveredRun !== undefined && !s.coveredRun.exhausted && s.coveredRun.session === s.session &&
          (row.session_id === undefined || row.session_id === s.coveredRun.session)
        if (!coveredReconnectOwnsEnd) { s.owner = 'free'; s.lease = undefined }
      }
      const firstWaiting = row.state === 'waiting' && !s.waited
      s.state = row.state
      if (row.session_id !== undefined) s.session = row.session_id
      if (row.launch_started_at !== undefined) s.launchStartedAt = row.launch_started_at
      if (row.state === 'waiting') s.waited = true
      if (changed) relaunchObserver?.(key, row, firstBinding)
      if (firstWaiting) firstWaitingObserver?.(key, row)
      if (row.state === 'ended' || row.state === 'missing') {
        // A covered run retains its resume/retry phase through its own pause's end.
        if (!s.coveredRun && !api.coveredReconnect(key)) api.clearDeferred(key)
        s.reconnectInput = undefined
      }
    },
    rowBinding(key) { const b = state(key).rowBinding; return b && { ...b } },
    observeResumedLaunch(key, binding, startedAfter) {
      if (api.active(key)) launchObserver?.(key, { source: 'resume-returned', binding: { ...binding }, startedAfter })
    },
    setLaunchObserver(callback) { launchObserver = callback },
    setRelaunchObserver(callback) { relaunchObserver = callback },
    setFirstWaitingObserver(callback) { firstWaitingObserver = callback },
    matchesRow(key, row) {
      const s = state(key)
      return s.state === row.state && s.session === row.session_id && s.launchStartedAt === row.launch_started_at
    },
    hasWaited: key => state(key).waited,
    owner: key => state(key).owner,
    ownsLease: (key, release) => api.active(key) && release !== undefined && state(key).lease === release,
    acquire(key, owner) {
      const s = state(key)
      if (stopped || s.disabled || s.inputHeld || s.owner !== 'free' || (owner === 'delivery' && s.reconnectInput)) return undefined
      // Delivery revalidates the row before keys. A conflicting empty ID
      // from before this attempt must not disqualify that fresh reading.
      if (owner === 'delivery') s.unboundRow = undefined
      const release = () => { if (s.lease === release) { s.owner = 'free'; s.lease = undefined } }
      s.owner = owner; s.lease = release
      return release
    },
    reconnectInput: key => state(key).reconnectInput,
    rememberReconnectInput(key, input) { if (api.active(key)) state(key).reconnectInput = input },
    clearReconnectInput(key) { state(key).reconnectInput = undefined },
    deferred(key) { const d = state(key).deferred; return d ? { due: clock.now() >= d.dueAt, ...(d.budgetWait ? { delayMs: Math.max(0, d.dueAt - clock.now()) } : {}) } : undefined },
    defer(key, delayMs) {
      if (!ownRowRetryReadGoes(key) || stopped || state(key).disabled || state(key).coveredRun?.exhausted) return
      const s = state(key)
      s.deferred = { dueAt: clock.now() + (delayMs ?? s.coveredRun?.retryDelayMs ?? NOT_NOW_RETRY_MS[0]), ...(delayMs !== undefined ? { budgetWait: true as const } : {}) }
      arm(key, s)
    },
    clearDeferred(key) { const s = state(key); cancel(s); s.deferred = undefined },
    engineRunning(key, running) { const s = state(key); s.running = running; if (running) s.disabled = false; arm(key, s) },
    setReconnect(callback) { reconnect = callback; for (const [key, s] of states) arm(key, s) },
    async retryReconnect(key) {
      if (!ownRowRetryReadGoes(key)) return
      const s = state(key)
      if (stopped || s.disabled || s.coveredRun?.exhausted || s.inputHeld || !s.deferred || s.deferred.dueAt > clock.now() || !reconnect) return
      if (s.reconnecting) return s.reconnecting
      s.deferred = { dueAt: clock.now() + (s.coveredRun?.retryDelayMs ?? NOT_NOW_RETRY_MS[0]) }
      s.reconnecting = runDetachedRecoveryAttempt(key, () => Promise.resolve().then(() => reconnect!(key))).finally(() => { s.reconnecting = undefined })
      await s.reconnecting
    },
    setRecovery(callback) { recovery = callback },
    recoverBeforeReconnect: key => recovery?.(key) ?? Promise.resolve(true),
    forget(key) { const s = state(key); retireRun(s); s.covered = undefined; s.disabled = true; s.rowBinding = undefined; s.unboundRow = undefined; cancel(s); s.deferred = undefined; s.reconnectInput = undefined; s.running = false; s.lease = undefined; s.owner = 'free' },
    // Shutdown delivery keeps its lease until its bounded Enter opportunity
    // ends. Reconnects have no such authority; their engine scopes are revoked.
    quiesceReconnects() { reconnect = undefined; for (const s of states.values()) { cancel(s); s.deferred = undefined; s.reconnecting = undefined } },
    async stop() { stopped = true; for (const s of states.values()) { cancel(s); retireRun(s); s.covered = undefined; s.deferred = undefined } for (const [timer, resolve] of pauses) { clock.clearTimeout(timer); resolve() }; pauses.clear(); await Promise.allSettled([...states.values()].flatMap(s => s.reconnecting ? [s.reconnecting] : [])) },
  }
  return api
}
