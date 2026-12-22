import type { BusySendTiming } from './config.ts'
import { createDeliveryCallBudget, DeliveryBudgetWait, type DeliveryCallBudget } from './delivery-call-budget.ts'
export { createDeliveryCallBudget, DeliveryBudgetWait, type DeliveryCallBudget } from './delivery-call-budget.ts'
import { createOperationScope } from './operation-scope.ts'
/** Durable one-part-at-a-time delivery executor.
 * All environment access is injected; importing this module does no I/O. */
import type { Client, GetResult, SendKeysParams } from 'agent-director'
import type { AbandonResult, DeliveryQueue, QueueItem, QueueRecord, SentRecord } from './delivery-queue.ts'
import { createQueueItemReader, isDeliveryStallItem, isOpenItem, isQueueItemClosed, itemOpenedAt } from './delivery-queue.ts'
import { createQueueDeliveryReceiptReader, effectiveSends, type DeliveryReceiptReader, type ReceiptObservation } from './delivery-receipt.ts'
import { type DeliveryLifecycle, type DeliveryClock, type DeliveryRowBinding, type CoveredReconnectRequest, type CoveredReconnectRun, systemDeliveryClock, NOT_NOW_RETRY_MS } from './delivery-lifecycle.ts'
import { decideEngine, decideGate, firstSendGate, recoveryEnterGate, latestDeliveryAttempt, retypeGate, selectDeliveryTarget, NO_DELIVERY_PAIR, createDeliveryReading, createDeliveryPolicyState, type DeliveryPair, type DeliveryPolicyEngine, type DeliveryPolicyKnowledge, type DeliveryReading, type DeliveryTimer } from './delivery-policy.ts'
import { deliveryPermissionHoldOf, type DeliveryPermissionHold, deliveryStallErrorClassOf, type DeliveryStallErrorClass, submissionUnconfirmedFactsOf, type SubmissionUnconfirmedFacts, classifyAdError, isAdErrorInstance, classifyWithInvalidFlagsRecheck, type AdCall } from './ad-error-class.ts'
import { ErrInvalidFlags, ErrSpawnNotFound, ErrSpawnNotInteractive, ErrSendKeysWhileRelayed, ErrRelayFallenBack, ErrDialogMaybeOpen, ErrPaneChanged, ErrSystemInstallDisappeared } from './agent-director-errors.ts'
import { ENTER_DELAY_MS, TYPED_SHUTDOWN_SETTLE_MS, RECEIPT_WAIT_MS, RETYPE_BACKOFF_MS, DELIVERY_ROW_POLL_MS } from './delivery-constants.ts'
import { createCoveredDelivery, isCoveredRow, hasUnresolvedCoveredCustody, type CoveredClient, type CoveredLegacyHoldKind } from './covered-delivery.ts'
import { coveredItemBlocked } from './covered-delivery-view.ts'
import { agentProfileForRow } from './agent-profiles.ts'
import { beginRunningAgentRead, observeRunningAgentRow, forgetRunningAgent, runningAgentProfileOf } from './running-agent.ts'
import { captureMcpDeliveryEpoch, noteDeliveryReceiptConfirmed } from './mcp-delivery-state.ts'
import { personaInstanceId } from './persona-identity.ts'
import type { AdInputHoldStore } from './ad-input-holds.ts'
import { AD_INPUT_UNCONFIRMED, captureQueuedInputLaunch, clearDeliveredInputHold, observeQueuedInputLaunch, unresolvedInputBlocks } from './ad-input-custody.ts'
import { qualifyOwnRowRead, cancelOwnRowSettles, OwnRowSettleCancelled, beginOwnRowRead, beginShutdownOwnRowRead, captureOwnRowReadComposition, type OwnRowSettleServices, type OwnRowReadOwnership } from './own-row-settle.ts'
import { captureOwnRowObservation, type OwnRowObservation } from './own-row-observation.ts'
import { runOutsideAttempts, ownRowRetryReadScope, ownRowRetryReadGoes } from './unavailable-retry.ts'
import { buildTypedShutdownEntryLine, buildTypedShutdownEndLine, type TypedShutdownResult, type TypedShutdownOutcome, type TypedShutdownReason } from './delivery-shutdown.ts'

export * from './delivery-policy.ts'
export { createDeliveryLifecycle, NOT_NOW_RETRY_MS } from './delivery-lifecycle.ts'
export type { DeliveryLifecycle, DeliveryClock } from './delivery-lifecycle.ts'

export * from './delivery-constants.ts'
export type DeliveryReason = 'state' | 'marker' | 'mcp' | 'relay-off' | 'held' | 'covered-held' | 'dialog-hold' | 'relay-fallen-back' | 'relay-held' | 'transcript-unreadable' | 'queue-unwritable' | 'not-now' | 'receipt' | 'backoff'
export type DeliveryStallDetail = 'prepare' | 'receipt-only' | 'gate' | 'poll'
/** Reporting only; never an input to delivery policy or permission to type. */
export interface PartialReceiptEvidence { part: number; expectedBytes: number; receivedBytes: number }
/** Safe operational facts; never composer or message body text. */
export interface DeliveryStatus {
  key: string; seq: number; count: number; ageMs: number; retypeCount: number
  row?: string; marker: boolean; relay: boolean; connected: boolean; up: boolean
  latched: boolean; held: boolean; receiptWorking: boolean; dialogMaybeOpen: boolean
  reconnectDeferred: boolean
  adWait?: string
  partialReceipt?: PartialReceiptEvidence
}
/** Persona-wide AD custody facts, independent of the target and Stall Head. */
export interface CoveredDeliveryStatus {
  covered?: boolean
  awaitingTurnStart?: number
  handoverInProgress: boolean | undefined
}
export type DeliveryTextRefusal =
  | { readonly kind: 'not_started'; readonly facts: Extract<SubmissionUnconfirmedFacts, { kind: 'not_started' }> }
  | { readonly kind: 'not-interactive' | 'row-absent' | 'invalid-flags' }
export type DeliveryEngineEvent =
  | { type: 'covered-status'; key: string; status: CoveredDeliveryStatus }
  | { type: 'poll'; key: string; seq: number; reason: DeliveryReason; detail?: DeliveryStallDetail; status?: DeliveryStatus }
  | { type: 'error'; key: string; seq: number; errorClass: DeliveryStallErrorClass }
  | { type: 'input-target-changed'; key: string; seq: number; part: number }
  | { type: 'input-refused'; key: string; seq: number; part: number; refusal: DeliveryTextRefusal }
  | { type: 'input-call-succeeded'; key: string; seq: number; part: number }
  | { type: 'launch-observed'; key: string; sessionId: string; at: number }
  | { type: 'launch-first-waiting'; key: string; sessionId: string; at: number }
  | { type: 'transcript-reference'; key: string; instanceId: string; sessionId: string; path: string; at: number }
  | { type: 'delivered'; key: string; seq: number; part: number }
  | { type: 'item-delivered'; key: string; seq: number; at: number; waitMs: number }
  | { type: 'item-abandoned'; key: string; seq: number; at: number }
  | { type: 'first-typed'; key: string; seq: number; part: number }
  | { type: 'partial-receipt'; key: string; seq: number; part: number; expectedBytes: number; receivedBytes: number }
  | { type: 'retyped'; key: string; seq: number; part: number; count: number }
  | { type: 'first-unconfirmed-retype'; key: string; seq: number; part: number; count: number; partialReceipt?: PartialReceiptEvidence }
  | { type: 'waiting'; key: string; seq: number; reason: DeliveryReason; ageMs: number; status?: DeliveryStatus }
  | { type: 'marker-missing'; key: string }
export type DeliveryClient = Pick<Client, 'get' | 'sendKeys'> & CoveredClient
export interface DeliveryEngineDeps {
  queue: DeliveryQueue; lifecycle: DeliveryLifecycle
  /** Timing for own-row qualification before delivery effects. */
  ownRowSettle?: Partial<OwnRowSettleServices>
  inputHolds?: AdInputHoldStore
  clientFor(key: string): Promise<DeliveryClient>
  /** Production wraps every call in withOutageDetection using this client. */
  call?<T>(key: string, verb: AdCall, client: DeliveryClient, run: (client: DeliveryClient) => Promise<T>, current?: () => boolean): Promise<T>
  busySendTiming?(key: string): BusySendTiming
  instanceId(key: string): string
  persona(key: string): { cwd: string } | undefined
  isUp(key: string): boolean; isLatched(key: string): boolean; isHeld(key: string): boolean; isConnected(key: string): boolean
  /** Captured before shutdown cancels bring-ups. Isolated engines default to
   * the readiness saved with the successful text. */
  isUpForShutdown?(key: string): boolean
  /** Live connection fact independent of the cancelled bring-up controller. */
  isServingForShutdown?(key: string): boolean
  prepare(key: string, item: QueueItem): Promise<void>
  onRow?(key: string, row: GetResult, observation: OwnRowObservation): boolean
  /** shared replacement when a fresh own-row marker is unproved, under the engine's client and call budget. */
  inspectUpgrade?(key: string, row: GetResult, client: DeliveryClient, beforeCall: () => void): Promise<void>
  /** Ask AD's shared sweep to publish a provisional Claude transcript reference. */
  refreshTranscript?(key: string, client: DeliveryClient, beforeCall: () => void, current: () => boolean): Promise<boolean>
  onReadError?(key: string, error: unknown, verb: 'get'): Promise<void>
  onError?(key: string, error: unknown): void
  onInfo?(key: string, message: string): void
  /** One metadata-only entry/end pair for the whole shutdown opportunity. */
  onShutdownInfo?(line: string): void
  onCoveredBlocked?(key: string, reason: string, legacyTs?: string, seq?: number, legacyHoldKind?: CoveredLegacyHoldKind): void
  onCoveredOrderBreak?(key: string, ts: string, seq?: number): void
  onEvent?(event: DeliveryEngineEvent): void
  onSubmissionUnconfirmed?(key: string, facts: SubmissionUnconfirmedFacts, row: GetResult, seq?: number): void
  onKeyError?(key: string, error: unknown, row: GetResult): Promise<void>
  isRestartPendingOrActive(key: string): boolean
  scheduleRestart(key: string, cwd: string): void
  /** Hand actual AD GONE evidence to checked recovery; true transfers ownership. */
  recoverGone?(key: string, row: GetResult): boolean
  /** A fresh get found no row after GONE; true transfers to ordinary recovery. */
  recoverAbsent?(key: string): boolean
  reconnect(key: string, client: DeliveryClient, beforeCall: () => void): Promise<void>
  receiptReader?(): DeliveryReceiptReader
  clock?: DeliveryClock
  /** Optional bounded replay constants. Production never caps retypes. */
  constants?: Partial<{ ENTER_DELAY_MS: number; RECEIPT_WAIT_MS: number; RETYPE_BACKOFF_MS: readonly number[]; NOT_NOW_RETRY_MS: readonly number[]; MaxRetypes: number }>
}
export interface DeliveryEngines {
  abandonHead(key: string, seq: number): Promise<AbandonResult | 'busy'>
  wake(key: string): void
  tick(key: string): Promise<void>
  recoverBeforeReconnect(key: string): Promise<boolean>
  forget(key: string): Promise<void>
  settleForShutdown(): Promise<void>
  stop(): Promise<void>
  running(key: string): boolean
  snapshot(key: string): DeliveryPolicyKnowledge | undefined
  status(key: string): DeliveryStatus | undefined
  /** Read-only facts with the same item identity as waiting/poll events. */
  reportingStatus(key: string): DeliveryStatus | undefined
}
// A key's fresh reads are spent only when the budget also covers the key:
// a read whose key is then refused fills the window that the key waits on.
const KEY_STEP_CALLS = 2 // revalidation get, key
const GATE_STEP_CALLS = 3 // gate observation get, then a key step
/** Policy permission only; operational connectivity remains the actual fact. */
function policyMcpSatisfied(row: GetResult | undefined, connected: boolean): boolean {
  const profile = agentProfileForRow(row?.agent)
  if (!profile) return false
  return profile.recoversOwnMcpSession || connected
}
/** The invocation's captures, including the absence of any covered work. */
export interface McpReconnectOwnership {
  readonly life: DeliveryLifecycle | undefined
  readonly request: CoveredReconnectRequest | undefined
  readonly run: CoveredReconnectRun | undefined
}
/** Ownership is independent of profile permission: an existing read may still
 * have to resolve identity, but it must never adopt another invocation's work. */
export function ownsMcpReconnect(currentLife: DeliveryLifecycle | undefined, key: string,
  captured: McpReconnectOwnership): boolean {
  return currentLife === captured.life && currentLife?.coveredReconnect(key) === captured.request &&
    currentLife?.coveredReconnectRun(key) === captured.run
}
/** Scheduling only: a failed covered Launch must reach its existing fresh-row
 * recovery/reconciliation path after it invalidates key-only identity. This
 * grants no Agent-specific operation; those still require their deciding row. */
export function mayScheduleMcpReconnect(life: DeliveryLifecycle | undefined, key: string,
  request: CoveredReconnectRequest | undefined, run: CoveredReconnectRun | undefined): boolean {
  // A fresh profile permits recovery only for this callback's captured work;
  // it cannot let a stale callback dispatch or re-arm a newer continuation.
  if (life?.coveredReconnect(key) !== request || life?.coveredReconnectRun(key) !== run) return false
  const profile = runningAgentProfileOf(key)
  if (profile) return profile.recoversOwnMcpSession === false
  return !!run?.resumeAttempt && !run.exhausted && life?.active(key) === true
}
/** Retire only the captured MCP continuation. Input and uncertain launches keep custody. */
export function retireProfileSkippedReconnect(life: DeliveryLifecycle | undefined, key: string,
  request: CoveredReconnectRequest | undefined, run: CoveredReconnectRun | undefined): void {
  if (runningAgentProfileOf(key)?.recoversOwnMcpSession === false) return
  if (!life?.active(key) || life.coveredReconnect(key) !== request || life.coveredReconnectRun(key) !== run) return
  life.clearDeferred(key)
  if (!run?.resumeAttempt?.unknown && !run?.exhausted) {
    if (run) life.finishCoveredReconnectRun(key, run)
    // Retiring a run invokes its owner. Do not finish a newer continuation
    // installed by that callback, even when it retained the same request.
    if (life.coveredReconnectRun(key) === undefined && life.coveredReconnect(key) === request && request) life.finishCoveredReconnect(key, request)
  }
}
/** A definite refusal of the *text* call; Enter never removes an earlier text. */
export function deliveryTextWasRefused(error: unknown): boolean {
  if (error instanceof DeliveryBudgetWait) return true
  const facts = submissionUnconfirmedFactsOf(error, 'text')
  if (facts) return facts.kind === 'not_started'
  const cls = classifyAdError(error).errorClass
  return ['CONFLICT', 'UNUSABLE_NAME', 'ENVIRONMENT', 'CONFIG', 'GONE'].includes(cls) || [ErrInvalidFlags, ErrSpawnNotFound, ErrSpawnNotInteractive, ErrSendKeysWhileRelayed, ErrRelayFallenBack, ErrDialogMaybeOpen, ErrPaneChanged, ErrSystemInstallDisappeared].some(c => isAdErrorInstance(error, c))
}
/** First position with an item number at least `seq`. Appends to these ordered
 * summaries are constant work; a changed item never rereads its neighbours. */
function itemPosition<T>(values: readonly T[], seq: number, itemOf: (value: T) => number): number {
  if (!values.length || itemOf(values[values.length - 1]!) < seq) return values.length
  let lo = 0, hi = values.length
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (itemOf(values[mid]!) < seq) lo = mid + 1; else hi = mid }
  return lo
}
function replaceItemRange<T>(values: T[], seq: number, replacements: T[], itemOf: (value: T) => number) {
  const start = itemPosition(values, seq, itemOf), end = itemPosition(values, seq + 1, itemOf)
  // Insert in slices: a long retype history must not overflow argument limits.
  if (end > start) values.splice(start, end - start)
  for (let at = 0; at < replacements.length; at += 1024) values.splice(start + at, 0, ...replacements.slice(at, at + 1024))
  return { start, end, delta: replacements.length - (end - start) }
}
function setItemMember(values: number[], seq: number, present: boolean): void {
  const at = itemPosition(values, seq, n => n)
  if (values[at] === seq) { if (!present) values.splice(at, 1) }
  else if (present) values.splice(at, 0, seq)
}
function createQueueSummary(queue: DeliveryQueue, key: string) {
  const read = createQueueItemReader(queue, key)
  const items = new Map<number, QueueItem>(), open: number[] = [], stallOpen: number[] = [], custody = new Set<number>()
  const p = { accepted: [] as number[], fixed: [] as number[], sent: [] as DeliveryPolicyKnowledge['p']['sent'][number][], refused: [] as number[], delivered: [] as DeliveryPair[], withdrawn: [] as number[] }
  const parts: Record<number, number> = {}, holds: { item: number; kind: 'memory' | 'post' }[] = []
  // Immutable between membership changes, so a new executor can inherit the
  // durable notices without copying a queue-sized list on every blocked wake.
  let notices: number[] = []
  function update(item: QueueItem): boolean {
    const seq = item.accepted.seq, included = item.hold?.state !== 'withdrawn' && !item.abandoned
    items.set(seq, item)
    if (included && unresolvedInputBlocks(item).length) custody.add(seq); else custody.delete(seq)
    setItemMember(open, seq, isOpenItem(item))
    setItemMember(stallOpen, seq, isDeliveryStallItem(item))
    setItemMember(p.accepted, seq, included)
    setItemMember(p.fixed, seq, included && !!item.fixed)
    setItemMember(p.withdrawn, seq, included && !!item.withdrawn)
    if (included) parts[seq] = item.fixed?.parts.length ?? 1; else delete parts[seq]
    const sends: typeof p.sent = [], refused: number[] = [], delivered: DeliveryPair[] = []
    let noticed = false
    if (included) {
      const noKeys = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
      for (const r of item.records) {
        if (r.kind === 'sent') {
          const part = 'part' in r ? r.part : Array.from({ length: parts[seq]! }, (_, n) => n + 1).find(part => !item.records.some(record => record.kind === 'delivered' && record.part === part)) ?? 1
          sends.push({ item: seq, part, offset: 0, how: 'send_kind' in r ? r.send_kind : 'unknown', attempt: r.attempt })
          if (noKeys.has(r.attempt)) refused.push(sends.length)
        } else if (r.kind === 'submitted' && !noKeys.has(r.attempt) && !item.records.some(done => done.kind === 'delivered' && done.part === r.part)) {
          // Custody pins Typed's in-flight target, but never authorizes its
          // transcript/recovery-Enter machinery as an ordinary sent record.
          sends.push({ item: seq, part: r.part, offset: 0, attempt: r.attempt, covered: true })
        } else if (r.kind === 'delivered') delivered.push([r.seq, r.part])
        else if (r.kind === 'noticed') noticed = true
      }
    }
    const range = replaceItemRange(p.sent, seq, sends, send => send.item)
    const first = itemPosition(p.refused, range.start + 1, n => n), last = itemPosition(p.refused, range.end + 1, n => n)
    p.refused.splice(first, last - first)
    if (range.delta) for (let at = first; at < p.refused.length; at++) p.refused[at]! += range.delta
    for (let at = 0; at < refused.length; at++) p.refused.splice(first + at, 0, range.start + refused[at]!)
    replaceItemRange(p.delivered, seq, delivered, pair => pair[0])
    replaceItemRange(holds, seq, included && item.hold?.state === 'unresolved' ? [{ item: seq, kind: item.hold.kind }] : [], hold => hold.item)
    const noticeAt = itemPosition(notices, seq, n => n)
    if ((notices[noticeAt] === seq) !== noticed) {
      notices = [...notices]
      setItemMember(notices, seq, noticed)
    }
    return noticed
  }
  function refresh(): number[] {
    const changed = read()
    if (changed.reset) {
      items.clear(); open.length = 0; stallOpen.length = 0; custody.clear()
      for (const values of Object.values(p)) values.length = 0
      for (const seq of Object.keys(parts)) delete parts[Number(seq)]
      holds.length = 0; notices = []
    }
    const noticed: number[] = []
    for (const item of changed.items.sort((a, b) => a.accepted.seq - b.accepted.seq)) if (update(item)) noticed.push(item.accepted.seq)
    return noticed
  }
  let previousReceiptItem: number | undefined
  function receiptOffsets(target: DeliveryPair | undefined, attempt: number, offset: number): void {
    // Only sends for the old/new receipt item can change their window.
    for (const seq of new Set([previousReceiptItem, target?.[0]])) {
      if (seq === undefined) continue
      for (let at = itemPosition(p.sent, seq, send => send.item); p.sent[at]?.item === seq; at++) {
        const send = p.sent[at]!
        send.offset = target?.[0] === seq && target[1] === send.part && send.attempt! > attempt ? offset : 0
      }
    }
    previousReceiptItem = target?.[0]
  }
  return { p, parts, holds, items, open, stallOpen, custody, refresh, receiptOffsets, get notices() { return notices } }
}
export function createDeliveryEngines(deps: DeliveryEngineDeps): DeliveryEngines {
  const clock = deps.clock ?? systemDeliveryClock, life = deps.lifecycle, constants = deps.constants
  const ms = (name: 'ENTER_DELAY_MS' | 'RECEIPT_WAIT_MS', fallback: number): number => constants?.[name] ?? fallback
  interface State {
    /** Reporting only: never read by delivery policy, gates or retry scheduling. */
    permissionHold?: { kind: DeliveryPermissionHold; seq: number; part: number; row: Pick<GetResult, 'instance_id' | 'started_at' | 'session_id' | 'launch_started_at'> }
    reportWait?: { reason: DeliveryReason; detail?: DeliveryStallDetail }; reportError?: DeliveryStallErrorClass; reportErrorSeq?: number; reportRunObserved?: boolean
    notifiedCustody: Set<string>; queueHeld?: boolean
    queue: ReturnType<typeof createQueueSummary>; noticesInitialized: boolean
    e: DeliveryPolicyEngine; reading: DeliveryReading; row?: GetResult; receipt?: ReceiptObservation; receiptConfirmation?: () => void
    reader: DeliveryReceiptReader; receiptTarget?: DeliveryPair; receiptAttempt?: number; receiptBinding?: DeliveryRowBinding
    deadlines: Partial<Record<DeliveryTimer, number>>; budget: DeliveryCallBudget
    rowAt: number; notNowStep: number; shortNotNowUsed: boolean; retryStep: number; appendRetryStep: number; lastSeq?: number; lastPart?: number; transcriptReference?: string
    partialReceipt?: PartialReceiptEvidence & { seq: number }; partialLaunch?: string; partialAfterAttempts: Map<number, number>
    draft?: { seq: number; part: number; attempt: number; row: GetResult; enterAfter: number; up: boolean }
    shutdownAdmitted?: boolean
    shutdownReadError?: DeliveryStallErrorClass
    pending?: { record: QueueRecord; complete(): void }; lease?: () => void; timer?: unknown; busy?: Promise<void>; wakePending?: OwnRowReadOwnership; stopped: boolean
    relaunch: boolean; restarted?: boolean; gone?: { row: GetResult; handedOff?: boolean }; receiptWorking: boolean; pollAfter: number; snapshot?: DeliveryPolicyKnowledge; lastRetypeEvent?: number; dialogHold: boolean; dialogMaybeOpen: boolean; recoveringReconnect?: boolean
  }
  const states = new Map<string, State>(), budgets = new Map<string, DeliveryCallBudget>()
  const abandonTurns = new Map<string, Promise<void>>()
  const forgetting = new Set<string>()
  const pendingLaunchWrites = new Map<string, Promise<void>>()
  // Reconnect repair can precede the first State/tick. Keep its engine life
  // separately so forget revokes queued work even while no executor exists.
  const keyLifetimes = new Map<string, object>()
  // Executors with no open target retire without polling; an undecided legacy
  // receipt keeps its target open and is checked again on the ordinary timer.
  // Retired executors' queue-derived facts
  // and change cursor live until persona teardown; rebuilds invalidate the
  // cursor inside createQueueItemReader, including while no executor is active.
  const summaries = new Map<string, ReturnType<typeof createQueueSummary>>()
  const covered = createCoveredDelivery({ queue: deps.queue, now: clock.now,
    readLegacyReceipt: ({ key, row, item, part }) => {
      const s = states.get(key)!
      return s.reader.read(agentProfileForRow(row.agent)?.deliveryTranscript, row, item, part,
        deps.receiptReader ? deps.queue.items(key) : undefined, s.partialAfterAttempts.get(item.accepted.seq))
    },
    log: (key, reason) => deps.onError?.(key, new Error(reason)),
    info: deps.onInfo,
    notify: deps.onCoveredBlocked,
    orderBreak: deps.onCoveredOrderBreak,
  })
  let stopped = false, quiescing = false, shutdownSettle: Promise<void> | undefined
  // A tick is awaited work, even when its caller entered through reconnect
  // recovery. Capture the exact caller once; downstream awaits must not adopt
  // a new persona/engine lifetime after that caller has been revoked.
  interface Operation { key: string; ownership: OwnRowReadOwnership; caller: ReturnType<typeof ownRowRetryReadScope>; open: boolean; shutdown?: boolean }
  const operations = createOperationScope<Operation>()
  function currentOperation(key: string): Operation | undefined {
    const operation = operations.getStore()
    return operation?.key === key && operation.open && operation.caller === ownRowRetryReadScope(key) ? operation : undefined
  }
  async function inOperation<T>(key: string, ownership: OwnRowReadOwnership, work: () => Promise<T>, shutdown = false): Promise<T> {
    const operation: Operation = { key, ownership, caller: ownRowRetryReadScope(key), open: true, shutdown }
    try { return await operations.run(operation, work) }
    finally { operation.open = false }
  }
  function operationOwnership(key: string, s?: State): OwnRowReadOwnership {
    const caller = ownRowRetryReadScope(key)
    let lifetime = keyLifetimes.get(key)
    if (!lifetime) { lifetime = {}; keyLifetimes.set(key, lifetime) }
    const ownership = beginOwnRowRead(key, [lifetime, ...(s ? [s] : []), ...(caller ? [caller.owner] : [])])
    const current = (): boolean => {
      try { return !stopped && !quiescing && !s?.stopped && ownership.current() && (caller === undefined || caller.goes()) }
      catch { return false }
    }
    return { owners: ownership.owners, current, check: () => { if (!current()) throw new OwnRowSettleCancelled() } }
  }
  function operationCurrent(key: string): boolean {
    const operation = currentOperation(key)
    return operation ? operation.ownership.current() : ownRowRetryReadGoes(key)
  }
  function inputUp(key: string, s: State): boolean {
    return currentOperation(key)?.shutdown ? s.shutdownAdmitted === true && (deps.isServingForShutdown?.(key) ?? true) : deps.isUp(key)
  }
  function checkOperation(key: string): void { if (!operationCurrent(key)) throw new OwnRowSettleCancelled() }
  const typed = new Set<string>()
  const reportedPartials = new Set<string>()
  function emit(event: DeliveryEngineEvent): void {
    const s = states.get(event.key), hold = s?.permissionHold
    if (s && hold && (
      event.type === 'input-target-changed' && (event.seq !== hold.seq || event.part !== hold.part) ||
      event.type === 'input-call-succeeded' && event.seq === hold.seq && event.part === hold.part ||
      (event.type === 'item-delivered' || event.type === 'item-abandoned') && event.seq === hold.seq
    )) s.permissionHold = undefined
    try { void Promise.resolve(deps.onEvent?.(event)).catch(() => {}) } catch {}
  }
  function budget(key: string): DeliveryCallBudget { let b = budgets.get(key); if (!b) { b = createDeliveryCallBudget(clock.now); budgets.set(key, b) }; return b }
  function create(key: string): State {
    let queue = summaries.get(key)
    if (!queue) { queue = createQueueSummary(deps.queue, key); summaries.set(key, queue) }
    queue.receiptOffsets(undefined, 0, 0)
    const s: State = { notifiedCustody: new Set(), queue, noticesInitialized: false, e: createDeliveryPolicyState(), reading: createDeliveryReading(), reader: deps.receiptReader?.() ?? createQueueDeliveryReceiptReader(deps.queue, key), partialAfterAttempts: new Map(), deadlines: {}, budget: budget(key), rowAt: -Infinity, notNowStep: 0, shortNotNowUsed: false, retryStep: 0, appendRetryStep: 0, stopped: false, relaunch: true, receiptWorking: false, pollAfter: 0, dialogHold: false, dialogMaybeOpen: false }
    states.set(key, s); life.engineRunning(key, true); return s
  }
  function receiptOnly(s: State, head: QueueItem, pair: DeliveryPair): boolean {
    return unresolvedInputBlocks(s.queue.items.get(pair[0]) ?? head, pair[1]).length > 0
  }
  function notifyCustody(key: string, s: State, facts: SubmissionUnconfirmedFacts): void {
    const id = `${s.e.target[0]}:${s.e.target[1]}`
    if (s.notifiedCustody.has(id) || !s.row) return
    s.notifiedCustody.add(id)
    deps.onSubmissionUnconfirmed?.(key, facts, s.row, s.e.target[0])
  }
  function release(s: State): void { s.lease?.(); s.lease = undefined; s.e.request = 'none' }
  function timers(s: State): void { for (const name of Object.keys(s.e.timers) as DeliveryTimer[]) s.e.timers[name] = Math.max(0, (s.deadlines[name] ?? 0) - clock.now()) }
  function refreshQueue(s: State): void {
    const noticed = s.queue.refresh()
    if (!s.noticesInitialized) { s.e.noticed = s.queue.notices; s.noticesInitialized = true }
    else if (noticed.length) s.e.noticed = [...new Set([...s.e.noticed, ...noticed])]
  }
  /** The item and part status reports: the policy's target over fresh queue
   * facts, so an attempt already in flight stays reported when an earlier
   * hold releases. With no selectable target (work blocked behind a Post
   * Hold), the first open item and its first undelivered part. */
  function reportedTarget(key: string, s: State): { head: QueueItem; part: number } | undefined {
    const [seq, part] = selectDeliveryTarget(knowledge(key, s)), target = s.queue.items.get(seq)
    if (target && isOpenItem(target)) return { head: target, part }
    const head = s.queue.items.get(s.queue.open[0]!)
    if (!head) return undefined
    const undelivered = head.fixed?.parts.findIndex((_, index) => !head.records.some(r => r.kind === 'delivered' && r.part === index + 1))
    return { head, part: (undelivered ?? -1) + 1 }
  }
  function status(key: string, s: State): DeliveryStatus | undefined {
    refreshQueue(s)
    const reported = reportedTarget(key, s)
    if (!reported) return undefined
    const { head, part } = reported
    return itemStatus(key, s, head, part, covered.adWait(key, head, part))
  }
  function itemStatus(key: string, s: State, head: QueueItem, part: number, adWait?: string): DeliveryStatus {
    const deferred = life.deferred(key)
    const partial = s.partialReceipt
    const partialReceipt = partial?.seq === head.accepted.seq && partial.part === part
      ? { part: partial.part, expectedBytes: partial.expectedBytes, receivedBytes: partial.receivedBytes } : undefined
    return { key, seq: head.accepted.seq, count: s.queue.open.length, ageMs: Math.max(0, clock.now() - itemOpenedAt(head)), retypeCount: head.retypeCount,
      row: s.restarted === true ? (s.row?.state === 'ended' || s.row?.state === 'missing' ? s.row.state : 'absent') : s.row?.state, marker: s.row?.labels?.tag_prompt === '1', relay: s.row?.relay_mode === 'on', connected: deps.isConnected(key), up: deps.isUp(key),
      latched: deps.isLatched(key), held: deps.isHeld(key), receiptWorking: s.receiptWorking, dialogMaybeOpen: s.dialogMaybeOpen, reconnectDeferred: !!deferred, adWait, partialReceipt }
  }
  /** SR-16's Head is queue order, independent of the dispatch target and
   * SR-15's oldest unfinished Pair. Report only this item's own AD wait. */
  function stallStatus(key: string, s: State): DeliveryStatus | undefined {
    refreshQueue(s)
    const head = s.queue.items.get(s.queue.stallOpen[0]!)
    if (!head) return undefined
    const part = (head.fixed?.parts.findIndex((_, index) => !head.records.some(r => r.kind === 'delivered' && r.part === index + 1)) ?? -1) + 1
    return itemStatus(key, s, head, part, covered.headAdWait(key, head))
  }
  function stallReason(s: State, facts: DeliveryStatus | undefined, reason: DeliveryReason): DeliveryReason {
    const head = facts && s.queue.items.get(facts.seq)
    if (head && coveredItemBlocked(head)) return 'held'
    if (facts?.adWait) return 'covered-held'
    const hold = s.permissionHold
    if ((reason === 'not-now' || reason === 'backoff') && hold && facts?.seq === hold.seq && facts.row === 'waiting' &&
        s.e.target[0] === hold.seq && s.e.target[1] === hold.part && samePermissionHoldLaunch(hold, s.row)) return hold.kind
    return reason
  }
  function samePermissionHoldLaunch(hold: NonNullable<State['permissionHold']>, row?: GetResult): boolean {
    return !!row && hold.row.instance_id === row.instance_id && hold.row.started_at === row.started_at &&
      hold.row.session_id === row.session_id && hold.row.launch_started_at === row.launch_started_at
  }
  function resetPartialLaunch(key: string, s: State): void {
    // AD's observed transition excludes earlier sends even when a resumed
    // conversation keeps its session ID and has no launch timestamp.
    s.partialReceipt = undefined
    s.partialAfterAttempts = new Map(deps.queue.items(key).filter(i => !isQueueItemClosed(i)).map(i => [i.accepted.seq, i.nextAttempt - 1]))
  }
  function observePartialReceipt(key: string, s: State, head: QueueItem, part: number, receipt: ReceiptObservation): void {
    const partial = receipt.receipt ? undefined : receipt.partialReceipt
    s.partialReceipt = partial ? { seq: head.accepted.seq, part, expectedBytes: Buffer.byteLength(head.fixed!.parts[part - 1]!), receivedBytes: partial.receivedBytes } : undefined
    if (!partial || !s.partialReceipt) return
    const identity = JSON.stringify([key, head.accepted.seq, part, partial.uuid ? ['uuid', partial.uuid] : [partial.path, partial.offset]])
    if (reportedPartials.has(identity)) return
    reportedPartials.add(identity)
    emit({ type: 'partial-receipt', key, ...s.partialReceipt })
  }
  function reportCoveredStatus(key: string, s: State): void {
    // Only existing row/Pair knowledge: this report makes no AD call and
    // must precede every Head-specific guard, error or missing-Head return.
    if (!s.row) return
    emit({ type: 'covered-status', key, status: {
      covered: s.row.busy_send === undefined ? undefined : isCoveredRow(s.row), awaitingTurnStart: s.row.delivery?.awaiting_turn_start,
      handoverInProgress: covered.handoverInProgress(key),
    } })
  }
  function wait(key: string, s: State, reason: DeliveryReason): void {
    reportCoveredStatus(key, s)
    const facts = stallStatus(key, s)
    const baseReason = reason
    reason = stallReason(s, facts, reason)
    // Keep the underlying wait so the reporting observation can clear without
    // leaving its derived diagnosis cached in a later ordinary poll.
    s.reportWait = { reason: reason === s.permissionHold?.kind ? baseReason : reason }; s.reportRunObserved = true
    // An adapter cooldown is not evidence that a local dispatch failure has
    // recovered. Retain its safe diagnosis until a substantive result/exit.
    if (reason !== 'covered-held' || facts?.adWait || facts?.seq !== s.reportErrorSeq) s.reportError = undefined
    if (facts) {
      if (s.reportError) emit({ type: 'error', key, seq: facts.seq, errorClass: s.reportError })
      else emit({ type: 'waiting', key, seq: facts.seq, reason, ageMs: facts.ageMs, status: facts })
    }
  }
  function poll(key: string, s: State, reason?: DeliveryReason, detail?: DeliveryStallDetail): void {
    s.reportRunObserved = true
    if (reason) s.reportWait = { reason, ...(detail ? { detail } : {}) }
    try {
      reportCoveredStatus(key, s)
      refreshQueue(s)
      const stallHead = s.queue.items.get(s.queue.stallOpen[0]!)
      // No delivery executor exists behind a Post Hold. Reporting observes its
      // local queue facts independently; do not invent an engine target for it.
      if (stallHead?.hold?.kind === 'post' && stallHead.hold.state === 'unresolved') return
      const facts = stallStatus(key, s), seq = facts?.seq ?? s.queue.stallOpen[0]
      if (seq === undefined) return
      const ownReason = stallReason(s, facts, s.reportWait?.reason ?? 'state')
      if (seq !== s.reportErrorSeq || facts?.adWait || stallHead && coveredItemBlocked(stallHead)) s.reportError = undefined
      if (s.reportError) emit({ type: 'error', key, seq, errorClass: s.reportError })
      else emit({ type: 'poll', key, seq, reason: ownReason, ...(s.reportWait?.detail && ownReason === s.reportWait.reason ? { detail: s.reportWait.detail } : {}), ...(facts ? { status: facts } : {}) })
    } catch { /* reporting cannot interrupt the delivery executor */ }
  }
  function reportError(key: string, s: State, error: unknown): void {
    s.reportError = deliveryStallErrorClassOf(error)
    try { s.reportErrorSeq = stallStatus(key, s)?.seq ?? s.queue.stallOpen[0] }
    catch { s.reportErrorSeq = s.queue.stallOpen[0] }
    poll(key, s)
  }
  function schedule(key: string, s: State, delay = DELIVERY_ROW_POLL_MS): void {
    if (stopped || quiescing || s.stopped || !operationCurrent(key)) return
    if (s.timer !== undefined) clock.clearTimeout(s.timer)
    s.timer = runOutsideAttempts(() => clock.setTimeout(() => { s.timer = undefined; void api.tick(key) }, Math.max(1, delay)))
  }
  async function ad<T>(key: string, s: State, verb: AdCall, run: (client: DeliveryClient) => Promise<T>, sameClient?: DeliveryClient): Promise<T> {
    if (stopped || s.stopped) throw new Error('Delivery stopped')
    const ownership = currentOperation(key)?.ownership ?? operationOwnership(key, s)
    ownership.check()
    const client = sameClient ?? await deps.clientFor(key)
    ownership.check()
    if (stopped || s.stopped) throw new Error('Delivery stopped')
    s.budget()
    try {
      const invoke = (client: DeliveryClient) => { ownership.check(); return run(client) }
      const result = await (deps.call ? deps.call(key, verb, client, invoke, ownership.current) : invoke(client))
      ownership.check()
      return result
    } catch (error) { ownership.check(); throw error }
  }
  async function readRow(key: string, s: State, force = false): Promise<boolean> {
    checkOperation(key)
    const shutdown = currentOperation(key)?.shutdown === true
    if (shutdown) { s.row = undefined; s.shutdownReadError = undefined }
    const savingLaunch = pendingLaunchWrites.get(key)
    if (savingLaunch && !shutdown) { await savingLaunch.catch(() => {}); checkOperation(key) }
    if (clock.now() - s.rowAt < DELIVERY_ROW_POLL_MS && s.row && !force) return true
    s.rowAt = clock.now()
    const runningAgentRead = beginRunningAgentRead(key)
    const current = () => !stopped && !s.stopped && states.get(key) === s && life.active(key) && runningAgentRead.current()
    const ownership = currentOperation(key)?.ownership ?? operationOwnership(key, s)
    const observation = captureOwnRowObservation(key)
    const check = (): void => { ownership.check(); if (!current()) throw new OwnRowSettleCancelled() }
    try {
      check()
      const holds = deps.inputHolds
      const prior = holds?.get(key)
      refreshQueue(s)
      const queuedBeforeRead = captureQueuedInputLaunch([...s.queue.custody].map(seq => s.queue.items.get(seq)!))
      let readClient: DeliveryClient | undefined
      const read = async () => {
        const row = await ad(key, s, 'get', client => {
          readClient ??= client
          return readClient.get({ instance_id: deps.instanceId(key) })
        }, readClient)
        check()
        if (!shutdown && row.instance_id === deps.instanceId(key)) await covered.observeLegacyLaunch(key, row, () => current() && ownership.current())
        check()
        return row
      }
      let row = await read()
      check()
      if (row.instance_id === deps.instanceId(key)) row = await qualifyOwnRowRead(row, read, {
        owner: key, additionalOwners: [s], services: deps.ownRowSettle, ownership,
        goes: () => ownership.current() && deps.persona(key) !== undefined && inputUp(key, s),
      })
      check()
      if (stopped || s.stopped) return false
      // A shutdown read grants only a candidate's guarded Enter. It must not
      // launch, inspect an upgrade, clear custody, notify or schedule recovery.
      if (shutdown) { s.row = row; return true }
      // Freeze latch ownership at response time: onRow runs after custody
      // awaits, and an episode begun after this answer is never its own.
      const ownedAtAnswer = observation.ownsCurrent()
      const answered: OwnRowObservation = { ownsCurrent: () => ownedAtAnswer && observation.ownsCurrent() }
      if (row.instance_id !== deps.instanceId(key)) {
        // Neither a foreign row nor the cached own row can authorize receipts
        // after this failed observation. Keep custody for the next normal poll.
        s.row = undefined
        wait(key, s, 'state')
        return false
      }
      observeRunningAgentRow(key, row)
      const partialLaunch = JSON.stringify([row.session_id, row.launch_started_at])
      if (s.partialLaunch !== undefined && s.partialLaunch !== partialLaunch) resetPartialLaunch(key, s)
      s.partialLaunch = partialLaunch
      if (s.permissionHold && !samePermissionHoldLaunch(s.permissionHold, row)) s.permissionHold = undefined
      s.row = row
      covered.observeRow(key, row)
      if (row.instance_id === deps.instanceId(key)) {
        // Save queued release evidence before the control hold can be unlinked.
        refreshQueue(s)
        if (holds && clearDeliveredInputHold(deps.queue, holds, key)) life.releaseInput(key)
        const released = await observeQueuedInputLaunch(deps.queue, key, row, queuedBeforeRead, {
          binding: prior?.kind === 'record' ? prior.record.binding : undefined, releasedDelivery: holds?.releasedDelivery(key),
        }, () => current() && ownership.current())
        check()
        if (stopped || s.stopped) return false
        if (holds && prior) {
          const observed = holds.observeLaunch(key, { instanceId: row.instance_id, state: row.state, rowStartedAt: row.started_at, sessionId: row.session_id, launchStartedAt: row.launch_started_at }, prior)
          if (observed.ok && observed.value === 'cleared') life.releaseInput(key)
          const held = holds.get(key)
          if (held.kind === 'blocked' || (held.kind === 'record' && held.record.step === 'uncertain')) life.holdInput(key)
        }
        if (released && s.queueHeld) releaseQueueHold(key, s)
        // Receipt-only, input-held and unfixed heads still report covered
        // legacy custody. Reporting grants no lease, keys or receipt authority.
        refreshQueue(s)
        const target = reportedTarget(key, s)
        if (target) covered.reportLegacyHold({ key, row, item: target.head, part: target.part, current: ownership.current })
      }
      if (row.state !== 'waiting' || !row.unproven_requests?.length || row.unproven_requests.some(r => r.decision === null)) s.dialogHold = false
      life.observeRow(key, row)
      if ((row.state === 'ended' || row.state === 'missing') && !life.coveredReconnectRun(key)) restart(key, s)
      if (deps.onRow?.(key, row, answered)) { check(); wait(key, s, 'held'); return false }
      check()
      const markerMissing = row.labels?.tag_prompt !== '1'
      // this fresh own-row get already proves the current
      // marker. Independent send-gate reads still recheck it before keys.
      if (deps.inspectUpgrade && (markerMissing || row.instance_id !== deps.instanceId(key))) {
        if (markerMissing) release(s)
        const client = await deps.clientFor(key)
        check()
        if (stopped || s.stopped) return false
        await deps.inspectUpgrade(key, row, client, s.budget)
        check()
        if (stopped || s.stopped) return false
        if (markerMissing) {
          wait(key, s, 'marker')
          // Replacement may have started. Never continue with the old reading.
          return false
        }
      }
      if (s.e.phase === 'receipt' || s.receiptWorking) {
        if (row.state === 'working') s.receiptWorking = true
        else if (s.receiptWorking) { s.e.phase = 'receipt'; s.deadlines.receipt = clock.now() + ms('RECEIPT_WAIT_MS', RECEIPT_WAIT_MS); s.receiptWorking = false }
      }
      return true
    } catch (error) {
      if (!current()) { s.rowAt = -Infinity; return false }
      if (error instanceof OwnRowSettleCancelled) return false
      if (!ownership.current()) return false
      if (error instanceof DeliveryBudgetWait) throw error
      if (shutdown) { s.shutdownReadError = deliveryStallErrorClassOf(error); return false }
      await deps.onReadError?.(key, error, 'get')
      check()
      if (stopped || s.stopped) return false
      deps.onError?.(key, error)
      if (isAdErrorInstance(error, ErrSpawnNotFound)) {
        if (current() && deps.instanceId(key) === personaInstanceId(key)) forgetRunningAgent(key)
        const gone = s.gone
        life.observeRow(key, { state: 'missing' })
        life.clearDeferred(key)
        if (gone && deps.recoverAbsent) {
          // Absence supersedes the old live-row evidence. Transfer to the
          // ordinary retry owner, which reads AD again before any launch;
          // never kill a replacement using this retained row.
          if (canHandoffGone(key, s) && deps.recoverAbsent(key)) s.gone = undefined
        } else restart(key, s)
        wait(key, s, 'state')
      }
      reportError(key, s, error)
      return false
    } finally {
      runningAgentRead.finish()
    }
  }
  function canHandoffGone(key: string, s: State): boolean {
    return !stopped && !s.stopped && life.active(key) && deps.isUp(key) && !deps.isLatched(key) && !deps.isHeld(key) && life.owner(key) === 'free'
  }
  function handoffGone(key: string, s: State, retry = false): void {
    const gone = s.gone
    if (!gone) return
    if (gone.handedOff && !retry) return
    if (!canHandoffGone(key, s)) return
    // The sequence runs detached. Awaiting it here could join this engine
    // again at its launch/reconnect or while teardown waits for this tick.
    if (deps.recoverGone?.(key, gone.row)) { gone.handedOff = true; life.clearDeferred(key) }
  }
  async function refreshGone(key: string, s: State, retry = false): Promise<void> {
    const gone = s.gone
    if (!gone) return
    if ((gone.handedOff && !retry) || !canHandoffGone(key, s)) return
    // A hold or refused sequence can outlive this AD life. Re-read even
    // inside the row cache window before using its old GONE evidence.
    const fresh = await readRow(key, s, true), row = s.row
    checkOperation(key)
    if (s.gone !== gone) return
    if ((row && (row.session_id !== gone.row.session_id || row.launch_started_at !== gone.row.launch_started_at))) {
      s.gone = undefined; s.restarted = false; return
    }
    if (fresh && row) { gone.row = row; handoffGone(key, s, retry) }
  }
  function restart(key: string, s: State, goneRow?: GetResult): void {
    const p = deps.persona(key)
    if (!p || s.restarted) return
    // GONE bars every further key in this launch, including when someone
    // else already scheduled its restart.
    s.restarted = true; release(s)
    if (goneRow && deps.recoverGone) {
      s.gone = { row: goneRow }
      handoffGone(key, s)
      return
    }
    if (!deps.isRestartPendingOrActive(key)) deps.scheduleRestart(key, p.cwd)
  }
  function build(key: string, s: State): DeliveryPolicyKnowledge {
    timers(s)
    s.e.appendBlocked = !!s.pending && s.e.appendBlocked || deps.queue.isWritable?.(key) === false
    refreshQueue(s)
    s.queue.receiptOffsets(s.receiptTarget, s.receiptAttempt ?? 0, s.reading.records.length)
    if (deps.isConnected(key) && !life.reconnectInput(key) && !life.coveredReconnect(key) && !life.coveredReconnectRun(key)) life.clearDeferred(key)
    s.reading = { ...s.reading, gate: life.owner(key), up: deps.isUp(key) && !!deps.persona(key), latched: deps.isLatched(key), held: deps.isHeld(key) || life.inputHeld(key) || s.restarted === true, mcp: policyMcpSatisfied(s.row, deps.isConnected(key)), relaunch: s.relaunch }
    const k = knowledge(key, s)
    s.snapshot = k; return k
  }
  /** Policy knowledge over the summary and the engine's current state; reads only. */
  function knowledge(key: string, s: State): DeliveryPolicyKnowledge {
    const deferred = life.deferred(key)
    const k: DeliveryPolicyKnowledge = { p: s.queue.p, e: s.e, r: s.reading, g: { owner: life.owner(key), stage: 'none', deferred: !!deferred, due: deferred?.due ?? false }, writer: { kind: s.pending?.record.kind ?? 'none' }, compact: 'none', parts: s.queue.parts, holds: s.queue.holds, MaxRetypes: constants?.MaxRetypes, textFor: pair => s.queue.parts[pair[0]] === undefined ? pair : s.queue.items.get(pair[0])?.fixed?.parts[pair[1] - 1] ?? pair }
    if (s.pending) k.writer.item = s.pending.record.seq
    return k
  }
  function prepareReceiptConfirmation(key: string, s: State): () => void {
    const current = () => !stopped && !s.stopped && states.get(key) === s && life.active(key)
    if (!current()) return () => {}
    const epoch = captureMcpDeliveryEpoch(key)
    return () => { if (current()) noteDeliveryReceiptConfirmed(key, epoch) }
  }
  async function observe(key: string, s: State, head: QueueItem, part: number, force = false): Promise<boolean> {
    if (!await readRow(key, s, force) || !s.row) return false
    checkOperation(key)
    // A fresh capability observation dispatches before any legacy transcript
    // receipt or retype can settle a covered submission.
    if (isCoveredRow(s.row) || hasUnresolvedCoveredCustody(head)) { poll(key, s, 'held', 'receipt-only'); return false }
    let row = s.row
    let profile = agentProfileForRow(row.agent)
    const readReceipt = () => {
      const observation = s.reader.read(profile?.deliveryTranscript, row, head, part, deps.receiptReader ? deps.queue.items(key) : undefined, s.partialAfterAttempts.get(head.accepted.seq))
      s.receiptConfirmation = observation.receipt ? prepareReceiptConfirmation(key, s) : undefined
      return observation
    }
    let receipt = readReceipt()
    // Claude's SessionStart can precede its first transcript write. AD keeps
    // that reference empty until find-missing heals it; get alone cannot.
    // Keep receipts from recorded/prior paths usable without a sweep. Only
    // reconcile after a durable attempt, never before the first input.
    if (!receipt.receipt && deps.refreshTranscript && profile?.deliveryTranscript.canRefresh === true && !row.jsonl_path && row.session_id &&
      row.instance_id === deps.instanceId(key) && !['pending', 'ended', 'missing'].includes(row.state) &&
      (head.unknownSend || effectiveSends(head, part).length > 0)) {
      const client = await deps.clientFor(key)
      checkOperation(key)
      if (stopped || s.stopped || !life.active(key) || !deps.isUp(key) || deps.isLatched(key) || deps.isHeld(key)) return false
      if (!await deps.refreshTranscript(key, client, s.budget, operations.getStore()!.ownership.current)) return false
      checkOperation(key)
      if (stopped || s.stopped || !life.active(key) || !deps.isUp(key) || deps.isLatched(key) || deps.isHeld(key)) return false
      if (!await readRow(key, s, true) || !s.row) return false
      checkOperation(key)
      row = s.row
      profile = agentProfileForRow(row.agent)
      receipt = readReceipt()
    }
    // Preserve an AD binding absent from an earlier durable attempt.
    // This is reference evidence, independent of whether a receipt matched.
    if (row.instance_id === deps.instanceId(key) && row.jsonl_path && row.session_id &&
      s.transcriptReference !== row.jsonl_path && effectiveSends(head, part).some(send => send.transcript_path !== row.jsonl_path)) {
      s.transcriptReference = row.jsonl_path
      emit({ type: 'transcript-reference', key, instanceId: row.instance_id, sessionId: row.session_id, path: row.jsonl_path, at: clock.now() })
    }
    s.receipt = receipt
    s.receiptTarget = [head.accepted.seq, part]; s.receiptAttempt = effectiveSends(head, part).at(-1)?.attempt ?? 0
    observePartialReceipt(key, s, head, part, receipt)
    const text = head.fixed?.parts[part - 1]
    const records = [
      ...(receipt.receipt ? [{ kind: 'take-in', text }] : []),
    ]
    // A shared lifecycle read can see the first binding before our own get.
    // Adopt it with this receipt reading, never with a cached empty row.
    const binding = s.receiptBinding
    if (binding && row.session_id) {
      if (row.instance_id === binding.instance_id && row.started_at === binding.started_at && row.session_id === binding.session_id) {
        s.e.sessionSeen = row.session_id
      }
      s.receiptBinding = undefined
    }
    s.reading = { row: row.state, relay: row.relay_mode === 'on', marker: row.labels?.tag_prompt === '1', mcp: policyMcpSatisfied(row, deps.isConnected(key)), up: deps.isUp(key), latched: deps.isLatched(key), held: deps.isHeld(key), readable: receipt.availability !== 'unreadable', receipts: receipt.receipt ? [records.length] : [], relaunch: s.relaunch, session: row.session_id, gate: life.owner(key), offset: 0, records }
    if (s.restarted === true) s.reading.held = true
    return true
  }
  // A durable append or the text-to-Enter pause may outlive its gate read.
  // Revalidate AD's row and CSCB's lifecycle guards before each unused key.
  async function revalidateKeys(key: string, s: State): Promise<boolean> {
    s.budget.cover(KEY_STEP_CALLS)
    const fresh = await readRow(key, s, true), row = s.row
    checkOperation(key)
    const draft = currentOperation(key)?.shutdown ? s.draft : undefined
    const sameDraft = !currentOperation(key)?.shutdown || !!draft && row &&
      row.instance_id === draft.row.instance_id && row.started_at === draft.row.started_at && row.session_id === draft.row.session_id &&
      row.launch_started_at === draft.row.launch_started_at
    const allowed = fresh && row && sameDraft && life.ownsLease(key, s.lease) &&
      !s.relaunch && row.session_id === s.e.sessionSeen &&
      (s.e.phase === 'recovery-enter' ? recoveryEnterGate : firstSendGate)({ ...s.reading, row: row.state, marker: row.labels?.tag_prompt === '1',
        relay: row.relay_mode === 'on', up: inputUp(key, s), mcp: policyMcpSatisfied(row, deps.isConnected(key)),
        held: deps.isHeld(key) || life.inputHeld(key), latched: deps.isLatched(key) }, s.e)
    if (allowed) return true
    s.e.phase = 'receipt'; s.e.request = 'none'
    s.deadlines.receipt = clock.now() + ms('RECEIPT_WAIT_MS', RECEIPT_WAIT_MS)
    release(s)
    return false
  }
  function queueWrite(s: State, record: QueueRecord, complete: () => void): void { s.pending = { record, complete } }
  function releaseQueueHold(key: string, s: State): void {
    refreshQueue(s)
    if (s.queue.custody.size) return
    s.queueHeld = false
    const held = deps.inputHolds?.get(key)
    if (!held || held.kind === 'clear' || (held.kind === 'record' && held.record.step !== 'uncertain')) life.releaseInput(key)
  }
  function queueRefusal(key: string, s: State): void {
    const [seq] = s.e.target, attempt = s.e.attempt
    queueWrite(s, { v: 1, kind: 'refused', seq, attempt, at: clock.now() }, () => {
      const refused = deps.queue.item(key, seq)?.records.find(r => r.kind === 'sent' && r.attempt === attempt)
      if (refused?.kind === 'sent' && 'send_kind' in refused && refused.send_kind === 'retype') { s.e.retypes[seq] = Math.max(0, (s.e.retypes[seq] ?? 0) - 1); s.retryStep = Math.max(0, s.retryStep - 1) }
      s.e.phase = 'ready'; s.e.request = 'none'; release(s)
    })
  }
  function afterSend(s: State, key: string, sent: SentRecord): void {
    s.e.phase = 'receipt'; s.e.request = 'none'
    const at = clock.now()
    s.deadlines.receipt = at + ms('RECEIPT_WAIT_MS', RECEIPT_WAIT_MS)
    const backoff = constants?.RETYPE_BACKOFF_MS ?? RETYPE_BACKOFF_MS
    s.deadlines.backoff = at + backoff[Math.min(s.retryStep, backoff.length - 1)]!
    if (sent.send_kind === 'retype' && s.lastRetypeEvent !== sent.attempt) { s.lastRetypeEvent = sent.attempt; emit({ type: 'retyped', key, seq: sent.seq, part: sent.part, count: deps.queue.item(key, sent.seq)?.retypeCount ?? s.e.retypes[sent.seq] ?? 0 }) }
  }
  async function keyError(key: string, s: State, error: unknown, textCall: boolean): Promise<void> {
    const ownership = operations.getStore()!.ownership
    ownership.check()
    if (error instanceof DeliveryBudgetWait || error instanceof OwnRowSettleCancelled) throw error
    const row = s.row!
    const facts = submissionUnconfirmedFactsOf(error, textCall ? 'text' : 'enter')
    if (facts) {
      s.permissionHold = undefined
      if (textCall && facts.kind === 'not_started') emit({ type: 'input-refused', key, seq: s.e.target[0], part: s.e.target[1], refusal: { kind: 'not_started', facts } })
      let savedUncertainty = false
      if (facts.kind !== 'not_started') {
        const [seq, part] = s.e.target
        // First effect after classification: synchronously persist uncertainty.
        // This closes the queue-append window without treating ordinary intents
        // as uncertainty. An absent store is supported only by isolated callers.
        const holds = deps.inputHolds
        if (holds) {
          savedUncertainty = holds.markUncertain(key, { instanceId: row.instance_id, rowStartedAt: row.started_at, sessionId: row.session_id, launchStartedAt: row.launch_started_at ?? null }, facts.kind, { seq, part, attempt: s.e.attempt }).ok
          life.holdInput(key)
        }
        const record: QueueRecord = { v: 1, kind: 'submission-blocked', seq, attempt: s.e.attempt, at: clock.now(), reason: AD_INPUT_UNCONFIRMED }
        try { await deps.queue.append(key, record, ownership.current); savedUncertainty = true }
        catch (appendError) { checkOperation(key); queueWrite(s, record, () => {}); deps.onError?.(key, appendError) }
        checkOperation(key)
        s.e.phase = 'receipt'; release(s)
        if (!savedUncertainty) return // Retry persistence before reads or notices.
      }
      // Preserve an explicit native uncertainty answer received within the
      // shutdown window, without another read, notice or retry during stop.
      if (currentOperation(key)?.shutdown) return
      await readRow(key, s, true)
      checkOperation(key)
      if (facts.kind !== 'not_started') {
        notifyCustody(key, s, facts)
        return
      }
      const steps = constants?.NOT_NOW_RETRY_MS ?? NOT_NOW_RETRY_MS
      // Only the first validated no-input text refusal gets a row-poll retry.
      // It spends no ladder slot; a spell begun by another refusal stays there.
      const shortRetry = textCall && s.notNowStep === 0 && !s.shortNotNowUsed
      s.deadlines.notNow = clock.now() + (shortRetry ? DELIVERY_ROW_POLL_MS : steps[Math.min(s.notNowStep++, steps.length - 1)]!)
      if (shortRetry) s.shortNotNowUsed = true
      s.e.phase = textCall ? 'refused' : 'enter'
      // A definite Enter refusal retains the known draft until its retry.
      // Never retry within the same tick or turn it into a receipt timeout.
      if (!textCall) s.deadlines.enterDelay = s.deadlines.notNow
      s.e.request = 'none'
      return
    }
    if (currentOperation(key)?.shutdown) return
    if (textCall) {
      const kind = isAdErrorInstance(error, ErrSpawnNotInteractive) ? 'not-interactive'
        : isAdErrorInstance(error, ErrSpawnNotFound) ? 'row-absent'
        : isAdErrorInstance(error, ErrInvalidFlags) ? 'invalid-flags' : undefined
      // Report before InvalidFlags' existing version re-check can stop us.
      if (kind) emit({ type: 'input-refused', key, seq: s.e.target[0], part: s.e.target[1], refusal: { kind } })
    }
    const hold = deliveryPermissionHoldOf(error), previous = s.permissionHold
    const repeatedHold = hold !== undefined && previous?.kind === hold && previous.seq === s.e.target[0] &&
      previous.part === s.e.target[1] && samePermissionHoldLaunch(previous, row)
    s.permissionHold = hold ? { kind: hold, seq: s.e.target[0], part: s.e.target[1], row: {
      instance_id: row.instance_id, started_at: row.started_at, session_id: row.session_id, launch_started_at: row.launch_started_at,
    } } : undefined
    // Known relay holds use this callback only for diagnosis. Suppressing a
    // duplicate report changes no AD call, durable refusal or retry deadline.
    if (!repeatedHold) await deps.onKeyError?.(key, error, row)
    checkOperation(key)
    if (isAdErrorInstance(error, ErrInvalidFlags) && !deps.onKeyError) await classifyWithInvalidFlagsRecheck(error)
    checkOperation(key)
    if (isAdErrorInstance(error, ErrSpawnNotInteractive) || isAdErrorInstance(error, ErrSpawnNotFound)) {
      if (await readRow(key, s, true)) {
        if (s.row?.state === 'ended' || s.row?.state === 'missing') restart(key, s)
      }
    } else if (classifyAdError(error).errorClass === 'GONE' && !s.relaunch) restart(key, s, row)
    s.dialogMaybeOpen = isAdErrorInstance(error, ErrDialogMaybeOpen)
    if (s.dialogMaybeOpen) {
      const fresh = await readRow(key, s, true)
      checkOperation(key)
      const requests = s.row?.unproven_requests
      s.dialogHold = fresh && s.row?.state === 'waiting' && !!requests?.length && requests.every(r => r.decision !== null)
      if (s.dialogHold) wait(key, s, 'dialog-hold')
    }
    const steps = constants?.NOT_NOW_RETRY_MS ?? NOT_NOW_RETRY_MS
    s.deadlines.notNow = clock.now() + steps[Math.min(s.notNowStep++, steps.length - 1)]!
    if (textCall && deliveryTextWasRefused(error)) s.e.phase = 'refused'
    else { const sent = effectiveSends(deps.queue.item(key, s.e.target[0])!, s.e.target[1]).at(-1); if (sent) afterSend(s, key, sent); s.e.phase = 'receipt'; s.e.request = 'none'; s.deadlines.receipt = clock.now() + ms('RECEIPT_WAIT_MS', RECEIPT_WAIT_MS) }
    wait(key, s, 'not-now')
  }
  async function run(key: string, s: State): Promise<void> {
    const ownership = operations.getStore()!.ownership
    let nextDelay = DELIVERY_ROW_POLL_MS
    let observedPair: DeliveryPair | undefined, readyObserved = false, coveredChecked = false
    async function prepareHead(head: QueueItem): Promise<boolean> {
      poll(key, s, 'state', 'prepare')
      await deps.prepare(key, head)
      ownership.check()
      // Preparation's wake arrives while this run is busy. Rebuild from
      // the durable head now on either transport, unless it still needs retry.
      if (!deps.queue.item(key, head.accepted.seq)?.fixed) return false
      coveredChecked = false
      return true
    }
    try {
      ownership.check()
      // A budget-blocked reconnect owns this persona's next call boundary.
      // Wakes cannot replace its deadline with an ordinary row poll.
      const reconnectDelay = life.deferred(key)?.delayMs
      if (reconnectDelay !== undefined && reconnectDelay > 0) { nextDelay = reconnectDelay; return }
      s.reportRunObserved = false
      if (!s.reportWait) poll(key, s, 'state')
      const stallHead = s.queue.items.get(s.queue.stallOpen[0]!)
      if (stallHead) covered.reportDurableHold({ key, item: stallHead, current: ownership.current })
      // A concurrent local hold may have delayed the GONE handoff. This
      // engine retains it only for the launch whose key call failed.
      await refreshGone(key, s, s.recoveringReconnect)
      ownership.check()
      // Finish our own append/call continuations without replacing the key
      // reading. Every new operation obtains a fresh row and gate grant.
      for (let turns = 0; turns < 40 && !stopped && !s.stopped; turns++) {
        ownership.check()
        let k = build(key, s), pair = selectDeliveryTarget(k), part = pair[1]
        const target = deps.queue.item(key, pair[0])
        const head = target && isOpenItem(target) ? target : undefined
        if (!head && !s.pending) {
          release(s); states.delete(key); life.engineRunning(key, false); return
        }
        if (!s.pending && (!deps.isUp(key) || deps.isLatched(key) || deps.isHeld(key))) { release(s); wait(key, s, 'held'); break }
        if (!s.pending && deps.queue.isWritable?.(key) === false) {
          // Covered Finals are re-fetched, never cached across runs. Repair
          // a failed append's rollback first so the writability guard cannot
          // prevent that fresh lookup and durable retry forever.
          if (s.row && (isCoveredRow(s.row) || head && hasUnresolvedCoveredCustody(head)) && deps.queue.retryPendingWrites) {
            await deps.queue.retryPendingWrites(key, ownership.current)
            ownership.check()
            if (deps.queue.isWritable?.(key) !== false) continue
          }
          release(s); wait(key, s, 'queue-unwritable'); nextDelay = RETYPE_BACKOFF_MS[0]; break
        }
        // Covered dispatch starts after the
        // held and writability gates, before any legacy observation. Typed
        // text keeps its Enter step; pressEnter refuses a covered row itself.
        const coveredHead = head
        if (coveredHead && !receiptOnly(s, coveredHead, pair) && !s.pending && !coveredChecked && s.e.phase !== 'enter' && s.e.phase !== 'recovery-enter') {
          coveredChecked = true
          if (!await readRow(key, s) || !s.row) { release(s); return }
          ownership.check()
          if (isCoveredRow(s.row) || hasUnresolvedCoveredCustody(coveredHead)) {
            const part = (coveredHead.fixed?.parts.findIndex((_, i) => !coveredHead.records.some(r => r.kind === 'delivered' && r.part === i + 1)) ?? 0) + 1
            if (s.e.target[0] !== coveredHead.accepted.seq || s.e.target[1] !== part) emit({ type: 'input-target-changed', key, seq: coveredHead.accepted.seq, part })
            s.e.target = [coveredHead.accepted.seq, part]
            if (life.owner(key) === 'free') s.lease = life.acquire(key, 'delivery')
            if (!s.lease || life.owner(key) !== 'delivery') { wait(key, s, 'held'); return }
            let coveredAction: Awaited<ReturnType<typeof covered.run>>
            let headPreparationPending = false
            try {
              coveredAction = await covered.run({ key, row: s.row, busySendTiming: deps.busySendTiming ? () => deps.busySendTiming!(key) : undefined,
                current: ownership.current,
                client: () => deps.clientFor(key),
                cover: calls => s.budget.cover(calls),
                requestReconnect: (identity, session) => {
                  if (ownership.current() && states.get(key) === s && life.active(key)) life.requestCoveredReconnect(key, identity, session)
                },
                readRow: async () => await readRow(key, s, true) ? s.row : undefined,
                ready: () => ownership.current() && life.active(key) && life.owner(key) === 'delivery' && deps.isUp(key) && !deps.isLatched(key) && !deps.isHeld(key) && !life.inputHeld(key) && policyMcpSatisfied(s.row, deps.isConnected(key)) && s.row?.labels?.tag_prompt === '1' && s.row.relay_mode === 'on' && !['ended', 'missing', 'pending'].includes(s.row.state),
                call: (verb, run) => {
                  if (!s.lease || life.owner(key) !== 'delivery') throw new OwnRowSettleCancelled()
                  return ad(key, s, verb, run)
                },
                prepareReceiptConfirmation: () => prepareReceiptConfirmation(key, s),
                prepare: async item => {
                  poll(key, s, 'state', 'prepare')
                  await deps.prepare(key, item)
                  headPreparationPending = s.queue.stallOpen[0] === item.accepted.seq && !deps.queue.item(key, item.accepted.seq)?.fixed
                },
                delivered: (completed, part) => {
                  emit({ type: 'delivered', key, seq: completed.accepted.seq, part })
                  const item = deps.queue.item(key, completed.accepted.seq)
                  if (item?.delivered) emit({ type: 'item-delivered', key, seq: item.accepted.seq, at: clock.now(), waitMs: Math.max(0, clock.now() - item.accepted.received_at) })
                },
              })
            } finally { release(s); s.e.phase = 'ready' }
            ownership.check()
            if (coveredAction !== 'legacy') {
              if ((!deps.isConnected(key) || life.coveredReconnect(key) || life.coveredReconnectRun(key)) && life.deferred(key)?.due && !s.recoveringReconnect) await life.retryReconnect(key)
              ownership.check()
              nextDelay = life.deferred(key)?.delayMs ?? nextDelay
              if (headPreparationPending && coveredAction === 'waiting') { poll(key, s, 'state', 'prepare'); return }
              wait(key, s, coveredAction === 'blocked' ? 'held' : coveredAction === 'waiting' ? 'covered-held' : 'receipt'); return
            }
            // Reconciliation may have completed several parts or retired
            // switch intents. Rebuild Typed's target before it can type.
            continue
          }
        }
        const observedItem = head
        const observedPart = part
        if (head && (s.lastSeq !== head.accepted.seq || s.lastPart !== part)) {
          emit({ type: 'input-target-changed', key, seq: head.accepted.seq, part })
          // Retype spacing belongs to the FIFO item, spanning its parts.
          if (s.lastSeq !== head.accepted.seq) s.retryStep = 0
          s.lastSeq = head.accepted.seq; s.lastPart = part; s.lastRetypeEvent = undefined; s.e.target = pair; s.notNowStep = 0; s.shortNotNowUsed = false
          s.e.recoveryAttempt = undefined
        }
        if (!s.pending && observedItem && (s.e.phase === 'ready' || s.e.phase === 'receipt' || !s.row)
          && (!observedPair || observedPair[0] !== observedItem.accepted.seq || observedPair[1] !== observedPart || (s.e.phase === 'ready' && !readyObserved))) {
          if (!await observe(key, s, observedItem, observedPart)) { release(s); break }
          ownership.check()
          // Pure transitions and durable appends consume this tick's reading.
          // The gate still obtains its own fresh observation below; do not
          // replace the engine reading again after that independent grant.
          observedPair = [observedItem.accepted.seq, observedPart]; readyObserved = true
          k = build(key, s)
          if (selectDeliveryTarget(k).some((value, i) => value !== pair[i])) { release(s); continue }
        }
        // Legacy uncertainty retains observation and exact receipt settlement,
        // but cannot acquire a typing lease or become recovery Enter/retype.
        const retained = head && receiptOnly(s, head, pair)
        if (retained) { s.queueHeld = true; life.holdInput(key) }
        if (retained && !s.pending && !s.receipt?.receipt) notifyCustody(key, s, { kind: 'unknown', step: 'text', keysSent: 'unknown', issue: 'missing-details', next: 'hold-and-read' })
        if (!s.pending && (retained || life.inputHeld(key)) && !s.receipt?.receipt) { release(s); s.e.phase = 'receipt'; wait(key, s, 'held'); break }
        const action = !s.pending && retained && s.receipt?.receipt ? 'readReceipt' : decideEngine(k)
        if (action === 'commitAppend') {
          const pending = s.pending!
          try {
            await deps.queue.append(key, pending.record, ownership.current)
            ownership.check()
            if (s.pending === pending) s.pending = undefined
            s.e.appendBlocked = false; s.appendRetryStep = 0; pending.complete()
          } catch (error) {
            ownership.check()
            s.e.appendBlocked = true; release(s); wait(key, s, 'queue-unwritable')
            const backoff = constants?.RETYPE_BACKOFF_MS ?? RETYPE_BACKOFF_MS
            s.deadlines.backoff = clock.now() + backoff[Math.min(s.appendRetryStep++, backoff.length - 1)]!
            deps.onError?.(key, error); nextDelay = s.deadlines.backoff - clock.now(); break
          }
          continue
        }
        if (action === 'observeLaunch') {
          if (s.e.phase === 'refused') { queueRefusal(key, s); continue }
          release(s); s.e.phase = 'ready'; s.e.sessionSeen = k.r.session
          s.relaunch = false; s.receiptWorking = false
          s.e.recoveryAttempt = undefined
          s.e.retypes = {}; s.dialogHold = false; s.dialogMaybeOpen = false; s.retryStep = 0; s.notNowStep = 0; s.shortNotNowUsed = false
          s.deadlines.backoff = 0; s.deadlines.notNow = 0; s.deadlines.enterDelay = 0
          continue
        }
        if (action === 'readReceipt') {
          const receipt = s.receipt?.receipt
          if (!receipt) break
          const confirmReceipt = s.receiptConfirmation
          queueWrite(s, { v: 1, kind: 'delivered', seq: pair[0], part, at: clock.now(), receipt: { path: receipt.path, uuid: receipt.uuid, offset: receipt.offset } }, () => {
            confirmReceipt?.()
            const held = deps.inputHolds?.get(key)
            if (held?.kind === 'record' && held.record.delivery?.seq === pair[0] && held.record.delivery.part === part) {
              if (deps.inputHolds!.clear(key, held.record.revision).ok) life.releaseInput(key)
            }
            if (s.queueHeld) releaseQueueHold(key, s)
            // The working extension belongs to this confirmed part. Carrying
            // it into the next head makes its first waiting row start a new
            // receipt timeout before that head has sent any keys.
            s.receiptWorking = false; s.deadlines.receipt = 0
            s.e.phase = 'ready'; s.e.target = NO_DELIVERY_PAIR; release(s)
            emit({ type: 'delivered', key, seq: pair[0], part })
            const item = deps.queue.item(key, pair[0])
            if (item?.delivered) emit({ type: 'item-delivered', key, seq: pair[0], at: clock.now(), waitMs: Math.max(0, clock.now() - itemOpenedAt(item)) })
          }); continue
        }
        if (action === 'fixText') {
          release(s)
          try { if (await prepareHead(head!)) continue } catch (error) { ownership.check(); wait(key, s, 'queue-unwritable'); deps.onError?.(key, error) }
          break
        }
        if (action === 'requestGate') {
          s.budget.cover(GATE_STEP_CALLS)
          s.e.request = 'delivery'
          // Revalidate every unused request against a fresh independent gate
          // observation. The engine's prior external reading stays frozen.
          const saved = s.reading
          if (!await observe(key, s, observedItem!, observedPart, true)) { s.e.request = 'none'; s.reading = saved; break }
          ownership.check()
          const gateKnowledge = build(key, s), choice = decideGate(gateKnowledge)
          if (selectDeliveryTarget(gateKnowledge).some((value, i) => value !== pair[i])) { release(s); continue }
          // A writer failure may have released an already-recorded attempt's
          // lease for a long time. Recover that durable unknown attempt if
          // fresh guards changed; never turn its old intention into keys in
          // a person's composer or a different launch.
          if (s.e.phase === 'text') {
            const sent = effectiveSends(head!, part).at(-1)
            const safe = sent?.send_kind === 'retype' ? retypeGate(gateKnowledge.r, gateKnowledge.e) : firstSendGate(gateKnowledge.r, gateKnowledge.e)
            if (!safe) { s.e.phase = 'ready'; s.e.request = 'none'; release(s); break }
          } else if (['enter', 'recovery-enter'].includes(s.e.phase) && !(s.e.phase === 'recovery-enter' ? recoveryEnterGate : firstSendGate)(gateKnowledge.r, gateKnowledge.e)) {
            s.e.phase = 'receipt'; s.e.request = 'none'; s.deadlines.receipt = clock.now() + ms('RECEIPT_WAIT_MS', RECEIPT_WAIT_MS); release(s); break
          }
          if (choice === 'grantDelivery') {
            s.lease = life.acquire(key, 'delivery')
            if (s.lease) { s.e.request = 'granted'; s.e.keyReading = { ...s.reading }; continue }
          }
          s.e.request = 'none'; poll(key, s, 'state', 'gate'); break
        }
        if (action === 'recordSend' || action === 'recordRecoveryEnter') {
          const retype = (effectiveSends(head!, part).length > 0 || head!.unknownSend)
          const kind = action === 'recordRecoveryEnter' ? 'enter' : retype ? 'retype' : 'text'
          const sent: SentRecord = { v: 1, kind: 'sent', seq: pair[0], part, attempt: head!.nextAttempt, send_kind: kind, at: clock.now(), session_id: s.row!.session_id, transcript_path: s.receipt?.path ?? '', transcript_size: s.receipt?.size ?? 0 }
          if (s.e.target[0] !== pair[0] || s.e.target[1] !== part) emit({ type: 'input-target-changed', key, seq: pair[0], part })
          s.e.target = pair; s.e.attempt = sent.attempt
          queueWrite(s, sent, () => {
            s.e.phase = kind === 'enter' ? 'recovery-enter' : 'text'; s.e.request = 'none'
            if (kind === 'retype') { s.e.retypes[pair[0]] = (s.e.retypes[pair[0]] ?? 0) + 1; s.retryStep++ }
          }); continue
        }
        if (action === 'typeText') {
          if (!await revalidateKeys(key, s)) break
          if (isCoveredRow(s.row!)) { release(s); s.e.phase = 'ready'; break }
          try {
            const params: SendKeysParams = { instance_id: deps.instanceId(key), text: head!.fixed!.parts[part - 1], no_enter: true }
            await ad(key, s, 'send-keys', client => client.sendKeys(params))
            ownership.check()
            s.draft = { seq: pair[0], part, attempt: s.e.attempt, row: { ...s.row! }, enterAfter: clock.now() + ms('ENTER_DELAY_MS', ENTER_DELAY_MS), up: deps.isUp(key) }
            emit({ type: 'input-call-succeeded', key, seq: pair[0], part })
            if (part === 1 && effectiveSends(head!, part).at(-1)?.send_kind === 'text' && !typed.has(`${key}:${pair[0]}`)) { typed.add(`${key}:${pair[0]}`); emit({ type: 'first-typed', key, seq: pair[0], part }) }
            s.dialogMaybeOpen = false
            s.notNowStep = 0; s.shortNotNowUsed = false; s.deadlines.notNow = 0; s.e.phase = 'enter'; s.deadlines.enterDelay = clock.now() + ms('ENTER_DELAY_MS', ENTER_DELAY_MS)
          } catch (error) { await keyError(key, s, error, true) }
          if (s.e.phase === 'enter') { nextDelay = ms('ENTER_DELAY_MS', ENTER_DELAY_MS); break }
          continue
        }
        if (action === 'pressEnter') {
          if (!await revalidateKeys(key, s)) break
          if (isCoveredRow(s.row!)) { release(s); s.e.phase = 'ready'; break }
          const recovery = s.e.phase === 'recovery-enter'
          try {
            await ad(key, s, 'send-keys', client => { s.draft = undefined; return client.sendKeys({ instance_id: deps.instanceId(key), key: 'Enter' }) })
            ownership.check()
            emit({ type: 'input-call-succeeded', key, seq: pair[0], part })
            // The durable intent precedes keys. A restart or any refused or
            // uncertain recovery retries Enter before it can append text.
            if (recovery) s.e.recoveryAttempt = s.e.attempt
          }
          catch (error) { await keyError(key, s, error, false); if (s.pending) continue; break }
          const sentItem = deps.queue.item(key, s.e.target[0]) ?? head!
          const sent = effectiveSends(sentItem, s.e.target[1]).at(-1)
          if (sent) afterSend(s, key, sent)
          else { s.e.phase = 'receipt'; s.deadlines.receipt = clock.now() + ms('RECEIPT_WAIT_MS', RECEIPT_WAIT_MS) }
          break
        }
        if (action === 'recordRefusal') {
          queueRefusal(key, s); continue
        }
        if (action === 'releaseAttempt') {
          release(s); s.e.phase = 'ready'
          // Do not poll a working row with its gate held. Its ten-second
          // receipt deadline restarts when it leaves working.
          if (s.receiptWorking) break
          continue
        }
        if (action === 'recordNotice') {
          // Concrete receipt time must elapse before calling a retype
          // unconfirmed; a receipt arriving meanwhile wins the next choice.
          if (s.e.phase === 'receipt' && (s.deadlines.receipt ?? 0) > clock.now()) { nextDelay = Math.min(DELIVERY_ROW_POLL_MS, s.deadlines.receipt! - clock.now()); break }
          queueWrite(s, { v: 1, kind: 'noticed', seq: pair[0], at: clock.now() }, () => { s.e.noticed = [...s.e.noticed, pair[0]]; emit({ type: 'first-unconfirmed-retype', key, seq: pair[0], part, count: head!.retypeCount, partialReceipt: status(key, s)?.partialReceipt }) }); continue
        }
        if (action === 'deferReconnect') {
          release(s)
          // This tick may be awaited by that same reconnect's recovery hook.
          // Let the enclosing attempt continue instead of joining its promise.
          if (!s.recoveringReconnect) await life.retryReconnect(key)
          ownership.check()
          nextDelay = life.deferred(key)?.delayMs ?? nextDelay
          break
        }
        if (action === 'stopAbsent') { release(s); wait(key, s, 'state'); break }
        if (s.e.phase === 'enter') {
          // A wake can run between a text and its delayed Enter. Keep the
          // key sequence's lease until the Enter (including retry delays).
        } else if (s.e.phase === 'receipt' || s.receiptWorking) {
          if (s.deadlines.receipt !== undefined && clock.now() >= s.deadlines.receipt) { release(s); if (!s.receiptWorking) { s.e.phase = 'ready'; continue } }
          wait(key, s, s.receipt?.availability === 'unreadable' ? 'transcript-unreadable' : 'receipt')
        } else {
          release(s)
          const r = s.reading
          const reason: DeliveryReason = s.dialogHold ? 'dialog-hold' : r.held || r.latched ? 'held' : !r.marker ? 'marker' : !r.relay ? 'relay-off' : r.row !== 'waiting' ? 'state' : !r.mcp ? 'mcp' : s.receipt?.availability === 'unreadable' ? 'transcript-unreadable' : 'backoff'
          wait(key, s, reason); if (reason === 'marker') emit({ type: 'marker-missing', key })
        }
        const due = Object.values(s.deadlines).filter(t => Number.isFinite(t) && t > clock.now()).map(t => t - clock.now())
        nextDelay = Math.min(DELIVERY_ROW_POLL_MS, ...due)
        break
      }
    } catch (error) {
      // Awaited continuations fail with cancellation before reaching here.
      // Keep reporting a synchronous local failure that itself stopped the
      // executor (for example, a durable custody-store failure).
      if (error instanceof OwnRowSettleCancelled || !ownRowRetryReadGoes(key)) { release(s); return }
      // Typed text keeps its lease through a budget wait until its Enter.
      if (error instanceof DeliveryBudgetWait) { if (s.e.phase === 'enter' && life.owner(key) === 'delivery') s.e.request = 'none'; else release(s); nextDelay = error.delayMs }
      else { release(s); reportError(key, s, error); deps.onError?.(key, error) }
    } finally { if (ownership.current() && states.get(key) === s && !stopped && !s.stopped) { if (!s.reportRunObserved) poll(key, s); schedule(key, s, nextDelay) } }
  }
  /** Freeze normal work once; only successful text with no dispatched Enter
   * gets this bounded continuation. Existing sent history remains recovery's
   * authority if we cannot settle, including after a late native call. */
  function settleForShutdown(): Promise<void> {
    if (shutdownSettle) return shutdownSettle
    if (stopped) return Promise.resolve()
    const inComposition = captureOwnRowReadComposition()
    const deadline = clock.now() + TYPED_SHUTDOWN_SETTLE_MS
    // Capture admission synchronously at signal entry. Controller cancellation
    // erases both up outcomes and some holds; neither may admit a new draft.
    const candidates = [...states].filter(([key, s]) => {
      if (!s.draft) return false
      try {
        s.shutdownAdmitted = (deps.isUpForShutdown?.(key) ?? s.draft.up) && !deps.isLatched(key) && !deps.isHeld(key)
      } catch { s.shutdownAdmitted = false }
      return s.shutdownAdmitted
    })
    const results = new Map<State, TypedShutdownResult & { finished: boolean }>(candidates.map(([key, s]) =>
      [s, { key, outcome: 'unsettled', reason: 'guard', finished: false }]))
    const log = (line: string): void => { try { deps.onShutdownInfo?.(line) } catch { /* logging cannot refuse shutdown */ } }
    log(buildTypedShutdownEntryLine(candidates.length))
    quiescing = true
    life.quiesceReconnects()
    for (const s of states.values()) {
      cancelOwnRowSettles(s)
      if (s.timer !== undefined) clock.clearTimeout(s.timer)
      s.timer = undefined; s.wakePending = undefined
    }
    let active = true
    const result = (s: State, reason: TypedShutdownReason, outcome?: TypedShutdownOutcome): void => {
      if (!active) return
      const saved = results.get(s)!
      saved.reason = reason
      if (outcome) saved.outcome = outcome
    }
    const waits = new Map<unknown, () => void>()
    const wait = (delay: number) => new Promise<void>(resolve => {
      const timer = clock.setTimeout(() => { waits.delete(timer); resolve() }, Math.max(0, delay))
      waits.set(timer, resolve)
    })
    const settle = async (key: string, s: State) => {
      const draft = s.draft!
      let dispatched = false
      try {
        // This first await guarantees no AD work before the server completes
        // all synchronous shutdown stops. It also joins the revoked normal tick
        // before taking its lease, bounded by the shared deadline below.
        await s.busy
        if (!inComposition()) throw new OwnRowSettleCancelled()
        const captured = beginShutdownOwnRowRead(key, [s])
        const current = () => active && inComposition() && clock.now() < deadline && !stopped && !s.stopped &&
          states.get(key) === s && (s.draft === draft || dispatched) && captured.current() && life.active(key) && !forgetting.has(key)
        const ownership: OwnRowReadOwnership = { owners: captured.owners, current, check: () => { if (!current()) throw new OwnRowSettleCancelled() } }
        await inOperation(key, ownership, async () => {
          ownership.check()
          const safe = () => {
            const item = deps.queue.item(key, draft.seq)
            const hold = deps.inputHolds?.get(key)
            return current() && !!deps.persona(key) && inputUp(key, s) && !deps.isLatched(key) && !deps.isHeld(key) &&
              !life.inputHeld(key) && policyMcpSatisfied(s.row ?? draft.row, deps.isConnected(key)) && !s.relaunch && !s.restarted && !s.pending &&
              deps.queue.isWritable?.(key) !== false && !!item && isOpenItem(item) &&
              s.e.target[0] === draft.seq && s.e.target[1] === draft.part &&
              !item.records.some(r => r.kind === 'refused' && r.attempt === draft.attempt) &&
              !item.records.some(r => r.kind === 'delivered' && r.part === draft.part) &&
              !hasUnresolvedCoveredCustody(item) && !unresolvedInputBlocks(item, draft.part).length &&
              hold?.kind !== 'blocked' && !(hold?.kind === 'record' && hold.record.step === 'uncertain')
          }
          if (draft.enterAfter > clock.now()) await wait(Math.min(deadline, draft.enterAfter) - clock.now())
          while (safe()) {
            if (!life.ownsLease(key, s.lease)) {
              release(s)
              s.lease = life.acquire(key, 'delivery')
            }
            if (!life.ownsLease(key, s.lease)) { result(s, 'lease'); return }
            // Uses the existing read/key reservation, qualification and gates.
            // No receipt, launch/reconnect recovery or next-item work is run.
            if (await revalidateKeys(key, s)) {
              ownership.check()
              if (!safe() || !life.ownsLease(key, s.lease)) return
              if (isCoveredRow(s.row!)) { result(s, 'coverage'); return }
              try {
                await ad(key, s, 'send-keys', client => {
                  if (!safe() || !life.ownsLease(key, s.lease)) throw new OwnRowSettleCancelled()
                  dispatched = true
                  result(s, 'pending', 'enter-dispatched')
                  s.draft = undefined // Dispatch, even without a reply, consumes the opportunity.
                  return client.sendKeys({ instance_id: deps.instanceId(key), key: 'Enter' })
                })
                result(s, 'accepted')
              } catch (error) {
                ownership.check()
                result(s, deliveryStallErrorClassOf(error))
                await keyError(key, s, error, false)
              }
              return
            }
            ownership.check()
            const row = s.row
            if (!row) { result(s, s.shutdownReadError ?? 'read-refused'); return }
            if (row.instance_id !== draft.row.instance_id || row.started_at !== draft.row.started_at ||
                row.session_id !== draft.row.session_id || row.launch_started_at !== draft.row.launch_started_at) {
              result(s, 'launch-changed', 'cancelled'); return
            }
            result(s, isCoveredRow(row) ? 'coverage' : 'state')
            if (row.state !== 'working' || isCoveredRow(row) || row.labels?.tag_prompt !== '1' || row.relay_mode !== 'on') return
            await wait(Math.min(DELIVERY_ROW_POLL_MS, deadline - clock.now()))
          }
        }, true)
      } catch (error) {
        if (error instanceof OwnRowSettleCancelled) result(s, s.relaunch ? 'launch-changed' : 'read-cancelled', dispatched ? 'enter-dispatched' : 'cancelled')
        else result(s, error instanceof DeliveryBudgetWait ? 'budget' : deliveryStallErrorClassOf(error))
      } finally {
        if (active) results.get(s)!.finished = true
      }
    }
    const timeout = wait(Math.max(0, deadline - clock.now()))
    shutdownSettle = Promise.race([Promise.allSettled(candidates.map(([key, s]) => runOutsideAttempts(() => settle(key, s)))), timeout]).then(() => {}).finally(() => {
      for (const [s, saved] of results) {
        if (s.relaunch && !s.draft) {
          saved.reason = 'launch-changed'
          if (saved.outcome !== 'enter-dispatched') saved.outcome = 'cancelled'
        } else if (!saved.finished) saved.reason = 'deadline'
      }
      active = false
      for (const [timer, resolve] of waits) { clock.clearTimeout(timer); resolve() }
      waits.clear()
      for (const s of states.values()) {
        cancelOwnRowSettles(s); release(s)
        // Revoked calls can finish late. stop() must not join them again;
        // every continuation is fenced by its captured operation ownership.
        s.busy = undefined
      }
      log(buildTypedShutdownEndLine([...results.values()]))
    })
    return shutdownSettle
  }
  const api: DeliveryEngines = {
    settleForShutdown,
    abandonHead(key, seq) {
      const unsafe = (): boolean => {
        const s = states.get(key), owner = life.owner(key)
        return stopped || quiescing || forgetting.has(key) || !!s?.stopped || !!s?.pending ||
          !!s && ['text', 'enter', 'recovery-enter'].includes(s.e.phase) ||
          owner !== 'free' && !(owner === 'delivery' && s?.lease && s.e.phase === 'receipt' && !s.busy)
      }
      // Preserve the refusal seen at arrival: a finishing key must not turn
      // a request made during that key into an abandonment of its draft.
      const busyAtArrival = unsafe()
      const previous = abandonTurns.get(key) ?? Promise.resolve()
      const result = previous.then(async (): Promise<AbandonResult | 'busy'> => {
        await states.get(key)?.busy
        if (busyAtArrival || unsafe()) return 'busy'
        const s = states.get(key)
        if (s?.timer !== undefined) { clock.clearTimeout(s.timer); s.timer = undefined }
        // Keep an owned receipt lease through the durable decision. When
        // free, reserve the same lease so reconnect cannot start keys meanwhile.
        const ownedReceiptLease = s?.lease
        const temporaryLease = ownedReceiptLease ? undefined : life.acquire(key, 'delivery')
        if (!ownedReceiptLease && !temporaryLease && !life.inputHeld(key)) return 'busy'
        try {
          const at = clock.now(), outcome = await deps.queue.abandon(key, seq, at)
          if (outcome !== 'abandoned') return outcome
          covered.abandon(key, seq)
          // A released earlier Memory Hold can precede another item already
          // in flight. Abandoning it must not reset that other item's attempt.
          if (s && !s.stopped && (s.e.target[0] || s.lastSeq) === seq) {
            release(s)
            s.e.target = NO_DELIVERY_PAIR; s.e.phase = 'ready'; s.e.attempt = 0; s.e.recoveryAttempt = undefined
            s.e.keyReading = createDeliveryReading(); delete s.e.retypes[seq]
            s.e.noticed = s.e.noticed.filter(item => item !== seq)
            s.deadlines = {}; s.receipt = undefined; s.receiptTarget = undefined; s.receiptAttempt = undefined
            s.reading.records = []; s.reading.receipts = []; s.receiptWorking = false
            s.partialReceipt = undefined; s.partialAfterAttempts.delete(seq)
            s.lastSeq = undefined; s.lastPart = undefined; s.lastRetypeEvent = undefined
            s.retryStep = 0; s.notNowStep = 0; s.shortNotNowUsed = false; s.appendRetryStep = 0
          }
          if (s) refreshQueue(s)
          // The final open item has no successor to wake. Retire locally,
          // just as an empty tick does, so lifecycle reconnect can own its timer.
          if (s && !s.stopped && !s.pending && deps.queue.openCount(key) === 0) {
            release(s); states.delete(key); life.engineRunning(key, false)
          }
          emit({ type: 'item-abandoned', key, seq, at })
          return outcome
        } finally { temporaryLease?.() }
      })
      const turn = result.then(() => {}, () => {}).finally(() => {
        if (abandonTurns.get(key) === turn) { abandonTurns.delete(key); api.wake(key) }
      })
      abandonTurns.set(key, turn)
      return result
    },
    wake(key) {
      if (stopped || quiescing || forgetting.has(key) || abandonTurns.has(key) || !operationCurrent(key) || !deps.persona(key) || deps.queue.openCount(key) === 0) return
      const s = states.get(key) ?? create(key)
      if (!s.busy) schedule(key, s, 1)
      else {
        // Admission has the same meaning as scheduling the autonomous timer:
        // this wake now belongs to the current engine/persona lifetime. It
        // neither inherits nor replaces the busy tick's cancelled caller.
        s.wakePending = runOutsideAttempts(() => operationOwnership(key, s))
      }
    },
    async tick(key) {
      if (stopped || quiescing || forgetting.has(key) || !operationCurrent(key) || !deps.persona(key)) return
      if (abandonTurns.has(key)) return abandonTurns.get(key)
      let s = states.get(key)
      if (!s) { if (!deps.queue.openCount(key)) return; s = create(key) }
      if (s.busy) return s.busy
      if (s.timer !== undefined) clock.clearTimeout(s.timer); s.timer = undefined
      const ownership = currentOperation(key)?.ownership ?? operationOwnership(key, s)
      s.busy = inOperation(key, ownership, () => run(key, s!)).finally(() => {
        s!.busy = undefined
        const wake = s!.wakePending
        s!.wakePending = undefined
        if (wake?.current() && states.get(key) === s) {
          runOutsideAttempts(() => schedule(key, s!, 1))
        }
      })
      await s.busy
    },
    async recoverBeforeReconnect(key) {
      const ownership = currentOperation(key)?.ownership ?? operationOwnership(key)
      if (!ownership.current()) return false
      if (stopped || forgetting.has(key) || abandonTurns.has(key)) return false
      return inOperation(key, ownership, async () => {
        // Recovery may expose retained work while its journal replacement is
        // still pending. Reconnect owns a retry even when there is no open head;
        // neither an empty queue nor AD waiting authorizes keys before repair.
        if (deps.queue.isWritable?.(key) === false) {
          try { await deps.queue.compact(key, ownership.current) } catch { return false }
          if (!ownership.current()) return false
          if (deps.queue.isWritable?.(key) === false) return false
        }
        const open = deps.queue.items(key).filter(isOpenItem)
        const head = open.find(i => i.unknownSend || i.records.some(r => r.kind === 'sent' && !i.records.some(refusal => refusal.kind === 'refused' && refusal.attempt === r.attempt))) ?? open[0]
        if (!head || (!head.unknownSend && !head.records.some(r => r.kind === 'sent'))) return true
        api.wake(key)
        const s = states.get(key)!
        const reconciled = (): boolean => {
          // Retained GONE must be freshly reconciled by the serialized tick
          // before reconnect may type or retry the checked sequence.
          if (s.gone || deps.queue.isWritable?.(key) === false) return false
          const k = build(key, s), pair = selectDeliveryTarget(k)
          if (pair[0] === 0) return true
          const attempt = latestDeliveryAttempt(k, pair)
          // A failed read can release the lease before the receipt wait ends.
          // Let the engine finish that wait, including a working-row extension.
          return !s.pending && (life.owner(key) !== 'delivery' || life.inputHeld(key)) && (attempt === undefined ||
            (s.e.phase === 'ready' && !s.receiptWorking && !s.relaunch &&
              s.e.sessionSeen === s.row?.session_id && s.e.recoveryAttempt === attempt))
        }
        // A reconnect rerun from this engine cannot wait on its own tick.
        if (s.busy) return reconciled()
        s.recoveringReconnect = true
        try { await api.tick(key) } finally { s.recoveringReconnect = false }
        if (!ownership.current()) return false
        return reconciled()
      })
    },
    async forget(key) {
      forgetting.add(key)
      const lifetime = keyLifetimes.get(key)
      if (lifetime) cancelOwnRowSettles(lifetime)
      keyLifetimes.delete(key)
      covered.forget(key)
      const s = states.get(key)
      if (s) { s.stopped = true; cancelOwnRowSettles(s); if (s.timer !== undefined) clock.clearTimeout(s.timer); release(s) }
      await Promise.allSettled([s?.busy, abandonTurns.get(key)])
      states.delete(key); life.engineRunning(key, false)
      summaries.delete(key); life.forget(key); forgetting.delete(key)
    },
    async stop() { stopped = true; const stoppingLaunchWrites = Promise.allSettled([...pendingLaunchWrites.values()]); const stoppingLife = life.stop(); for (const lifetime of keyLifetimes.values()) cancelOwnRowSettles(lifetime); keyLifetimes.clear(); for (const [key, s] of states) { s.stopped = true; cancelOwnRowSettles(s); if (s.timer !== undefined) clock.clearTimeout(s.timer); release(s); life.engineRunning(key, false) }; await Promise.allSettled([...states.values()].flatMap(s => s.busy ? [s.busy] : []).concat([...abandonTurns.values()])); await stoppingLife; await stoppingLaunchWrites; states.clear(); summaries.clear() },
    running: key => states.has(key),
    snapshot(key) {
      const s = states.get(key), k = s?.snapshot
      if (!s || !k) return undefined
      // Diagnostic callers retain independent policy inputs. Only the engine's
      // private summaries are updated in place between synchronous decisions.
      const items = new Map(s.queue.items), parts = { ...k.parts }
      return { ...k, parts, p: { accepted: [...k.p.accepted], fixed: [...k.p.fixed], sent: k.p.sent.map(send => ({ ...send })), refused: [...k.p.refused], delivered: k.p.delivered.map(pair => [pair[0], pair[1]] as const), ...(k.p.withdrawn ? { withdrawn: [...k.p.withdrawn] } : {}) }, holds: k.holds?.map(hold => ({ ...hold })),
        textFor: pair => parts[pair[0]] === undefined ? pair : items.get(pair[0])?.fixed?.parts[pair[1] - 1] ?? pair }
    },
    status: key => { const s = states.get(key); return s ? status(key, s) : undefined },
    reportingStatus: key => { const s = states.get(key); return s ? stallStatus(key, s) : undefined },
  }
  // Quiescence suppresses new recovery/reporting, never authoritative launch
  // revocation. The durable sent history stays open for restart recovery.
  function revokeShutdownDraft(key: string): void {
    const s = states.get(key)
    if (!s) return
    s.draft = undefined
    s.relaunch = true
    cancelOwnRowSettles(s)
  }
  // Session-manager can read pending while delivery is held for the launch.
  // Pending reads and successful own resumes share the durable writer.
  // Neither observation grants key authority or adds an AD call.
  life.setLaunchObserver((key, observed) => {
    if (quiescing) { revokeShutdownDraft(key); return }
    if (stopped || forgetting.has(key)) return
    let lifetime = keyLifetimes.get(key)
    if (!lifetime) { lifetime = {}; keyLifetimes.set(key, lifetime) }
    const current = () => !stopped && !forgetting.has(key) && keyLifetimes.get(key) === lifetime
    const prior = pendingLaunchWrites.get(key)
    const observation = observed.source === 'pending' ? { ...observed, row: { ...observed.row } } : { ...observed, binding: { ...observed.binding } }
    const saving = (prior?.catch(() => {}) ?? Promise.resolve()).then(() => observation.source === 'pending'
      ? covered.observeLegacyLaunch(key, observation.row, current)
      : covered.observeResumedLaunch(key, observation.binding, observation.startedAfter, current))
    pendingLaunchWrites.set(key, saving)
    void saving.catch(error => { if (current()) deps.onError?.(key, error) }).finally(() => {
      if (pendingLaunchWrites.get(key) === saving) pendingLaunchWrites.delete(key)
    })
  })
  life.setRelaunchObserver((key, row, firstBinding) => {
    if (quiescing) { revokeShutdownDraft(key); return }
    const s = states.get(key)
    if (s) {
      s.draft = undefined
      s.permissionHold = undefined
      resetPartialLaunch(key, s)
      // The lease was revoked even for a late session ID. Only an open
      // receipt wait on that same live row survives, including AD working.
      const waiting = s.receiptWorking || (s.e.phase === 'receipt' && (s.deadlines.receipt ?? 0) > clock.now())
      if (firstBinding && waiting && !s.relaunch && !s.restarted && s.e.sessionSeen === '') {
        release(s)
        s.receiptBinding = firstBinding
      } else {
        s.receiptBinding = undefined
        s.relaunch = true
      }
      if (row.state === 'pending' || (row.session_id !== undefined && row.session_id !== s.gone?.row.session_id)) s.gone = undefined
      s.restarted = !!s.gone
      if (!s.busy) { release(s); schedule(key, s, 1) }
    }
    emit({ type: 'launch-observed', key, sessionId: row.session_id ?? '', at: clock.now() })
  })
  life.setFirstWaitingObserver((key, row) => {
    if (quiescing) return
    const s = states.get(key)
    if (s) { s.restarted = false; s.gone = undefined }
    emit({ type: 'launch-first-waiting', key, sessionId: row.session_id ?? '', at: clock.now() })
  })
  life.setRecovery(api.recoverBeforeReconnect)
  life.setReconnect(key => {
    const ownership = operationOwnership(key)
    return inOperation(key, ownership, async () => {
      if (!ownership.current()) return
      if (stopped || !deps.persona(key) || (deps.isConnected(key) && !life.reconnectInput(key) && !life.coveredReconnect(key) && !life.coveredReconnectRun(key))) { life.clearDeferred(key); return }
      const request = life.coveredReconnect(key), run = life.coveredReconnectRun(key)
      if (!mayScheduleMcpReconnect(life, key, request, run)) { retireProfileSkippedReconnect(life, key, request, run); return }
      // only the latch re-check may call
      // agent-director while latched. Keep the reconnect for after the clear,
      // and while not up; recheck both after client creation awaits.
      if (deps.isLatched(key)) { life.defer(key); return }
      if (deps.isUp?.(key) === false) { life.defer(key); return }
      let client: DeliveryClient
      try { client = await deps.clientFor(key) }
      catch (error) { if (ownership.current()) throw error; return }
      if (!ownership.current()) return
      if (stopped || !life.active(key)) return
      if (!mayScheduleMcpReconnect(life, key, request, run)) { retireProfileSkippedReconnect(life, key, request, run); return }
      if (deps.isLatched(key)) { life.defer(key); return }
      if (deps.isUp?.(key) === false) { life.defer(key); return }
      try {
        await deps.reconnect(key, client, () => { ownership.check(); if (!life.active(key)) throw new OwnRowSettleCancelled(); budget(key)() })
      } catch (error) {
        if (!ownership.current() || error instanceof OwnRowSettleCancelled) return
        if (error instanceof DeliveryBudgetWait) { life.defer(key, error.delayMs); return }
        throw error
      }
    })
  })
  return api
}
