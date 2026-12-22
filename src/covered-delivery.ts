import type { BusySendTiming } from './config.ts'
import { DeliveryBudgetWait } from './delivery-call-budget.ts'
/** AD busy-send adapter (SRD t1.kii.kn). No pane reads; covered Pairs use AD receipts.
 * Uncertain custody permits bounded same-pair repeats, never a fresh send ID.
 * All AD calls use the engine's injected client, outage wrapper and budget.
 */
import type { GetResult, SendKeysParams, SendKeysResult } from 'agent-director'
import { createHash } from 'node:crypto'
import type { BusySendClient, BusyDeliveryResult, BusyDeliveryLookup, CantSendDetails } from './ad-busy-send-types.ts'
import type { DeliveryQueue, QueueItem, SentRecord, SubmittedRecord, UnknownSentRecord } from './delivery-queue.ts'
import { AD_ERROR_CLASS_LAUNCH_FAILURE, cantSendDetailsOf, classifyAdError, isAdErrorInstance, isInvalidFlagsError, notPausableCauseOf, resumePreparationCauseOf, type ResumePreparationCause } from './ad-error-class.ts'
import { ErrSpawnNotPausable } from './agent-director-errors.ts'
import type { CoveredReconnectRun, DeliveryRowBinding, DeliveryRowObservation } from './delivery-lifecycle.ts'
import { COVERED_RECONNECT_RECONCILE_MS, NOT_NOW_RETRY_MS } from './delivery-constants.ts'
import { meetsAdFeatureVersion } from './ad-version-gate.ts'
import { personaInstanceId, renderPersonaRef } from './persona-identity.ts'
import { ABANDON_MESSAGE_COMMAND } from './abandon-message.ts'
import { isLegacyInputCustodyReason, unresolvedInputBlocks } from './ad-input-custody.ts'
import { agentProfileForRow, busySendModeFor } from './agent-profiles.ts'
import { OwnRowSettleCancelled } from './own-row-settle.ts'
import { parseLaunchStart } from './pending-row.ts'
import type { ReceiptCandidateObservation, ReceiptObservation } from './delivery-receipt.ts'
import { CONFLICT_NOTICE_HUMAN_ONLY_LINE } from './conflict-latch.ts'
import { coveredPairs, coveredPairId, coveredCanComplete, coveredFrontier, coveredSubmittedFor, coveredBlock, coveredItemBlocked, pairHasCustody, pairNeedsCompletion } from './covered-delivery-view.ts'

/** Conditional pause additionally requires the matching client and binary. */
export const COVERED_RECONNECT_ONLY_IF_WAITING = true
export const COVERED_RECONNECT_MIN_VERSION = '0.19.0'
/** Resume From is gated per handoff, independently of the startup floors. */
export const RESUME_FROM_MIN_VERSION = '0.22.0'
export const COVERED_ROUTE_RECONNECT_LOG = 'route_unavailable: requesting conditional covered reconnect'
export function supportsCoveredReconnect(client: BusySendClient & { binaryVersion?: string }): boolean {
  return typeof client.getDelivery === 'function' && meetsAdFeatureVersion(client.binaryVersion, COVERED_RECONNECT_MIN_VERSION)
}
export const COVERED_DELIVERY_POLL_MS = 1000
export const COVERED_DELIVERY_RETRY_MS = 60000
export const COVERED_UNKNOWN_REPEAT_LIMIT = 5
// SR-15.6 completes these Finals locally even though AD cannot prove take-in.
export const COVERED_WAIT_TURN_RACED_LOG = 'wait_turn_raced: hand-over is unconfirmed; the agent may not have taken it in; CSCB records it delivered and will not resend it automatically'
export function buildCoveredDeliveryHeldLog(requestId: string, result: Pick<BusyDeliveryResult, 'class' | 'reason' | 'wait'>): string {
  // AD supplies these values. Keep field boundaries and every control/line
  // separator inert, including backslashes that could imitate our escapes.
  const field = (value: string) => value.replace(/[^A-Za-z0-9_./:-]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
  return `covered-delivery-held: request=${field(requestId)} class=${field(result.class)} reason=${field(result.reason)} wait_reason=${field(result.wait?.reason ?? 'none')}`
}
export function buildCoveredUnknownRepeatLog(requestId: string, count: number): string {
  return `lookup-unknown: repeating the same pair (${count}/${COVERED_UNKNOWN_REPEAT_LIMIT}) (${requestId})`
}
export function buildCoveredUnknownRepeatLimitLog(requestId: string): string {
  return `lookup-unknown: same-pair repeat limit reached; holding for operator (${requestId})`
}
export function buildCoveredRepeatRefusalLog(requestId: string, reason: string): string {
  return `cant_send:${reason}: same-pair repeat refused; original outcome unknown (${requestId})`
}
export function buildCoveredRestartNotice(persona: { key: string; name?: string }): string {
  const ref = persona.name === undefined ? `persona=${persona.key}` : renderPersonaRef(persona.name, persona.key)
  return `:warning: Persona ${ref} is not connected. Restart the persona with \`claude-slack-channel-bots clean_restart ${persona.key}\` to reconnect it. If \`session_restart_delay\` is 0, use \`claude-slack-channel-bots clean_restart --server\`. Queued messages are kept until it is connected again.`
}
export function buildCoveredRecoveryUnconfirmedNotice(persona: { key: string; name?: string }): string {
  const ref = persona.name === undefined ? `persona=${persona.key}` : renderPersonaRef(persona.name, persona.key)
  return `:warning: Recovery for persona ${ref} is unconfirmed. CSCB has stopped automatic reconnect attempts for this conversation. Queued messages keep their delivery status. Check server.log before restarting the persona.`
}
export type CoveredLegacyHoldKind = 'receipt-undecided' | 'required-transcript-failure' | 'unknown-outcome'
export function buildCoveredDeliveryBlockedNotice(persona: { key: string; name?: string }, legacyTs?: string, legacyHoldKind: CoveredLegacyHoldKind = 'unknown-outcome'): string {
  const ref = persona.name === undefined ? `persona=${persona.key}` : renderPersonaRef(persona.name, persona.key)
  if (!legacyTs) return `:warning: Delivery to persona ${ref} is blocked or its hand-over is unconfirmed. CSCB has kept the queued message and will not resend it automatically. Check server.log before recovering the persona.`
  const lead = `:warning: Delivery to persona ${ref} is blocked by unresolved legacy input at Slack ts ${legacyTs}. CSCB has kept the queued message`
  const recovery = `the held-legacy entry in docs/troubleshooting.md for recovery. ${CONFLICT_NOTICE_HUMAN_ONLY_LINE}`
  if (legacyHoldKind === 'required-transcript-failure') return `${lead}. A required transcript is missing, unreadable or malformed. CSCB will keep checking, but without a valid read or a full receipt this hold will not clear on its own. Check the bot terminal and resolve any leftover draft. If this head is still stuck, follow ${recovery}`
  if (legacyHoldKind === 'receipt-undecided') return `${lead} and will check it again. See ${recovery}`
  return `${lead} and will not resend it automatically. The operator must check the bot terminal and any leftover draft. See ${recovery}`
}
export function buildCoveredLegacyHeldLog(item: QueueItem, kind?: CoveredLegacyHoldKind): string {
  const head = `seq=${item.accepted.seq} ts=${item.accepted.ts}`
  if (kind === 'required-transcript-failure') return `unresolved legacy input: ${head} required transcript missing, unreadable or malformed. Without a valid read or full receipt, this hold will not clear on its own. Check the bot terminal, resolve any draft, then run ${ABANDON_MESSAGE_COMMAND} for this head.`
  return `unresolved legacy input: covered delivery held for operator review ${head}`
}
export function buildCoveredLegacyBranchLog(input: {
  key: string; seq: number; ts: string; branch: string; candidates?: readonly ReceiptCandidateObservation[]
}): string {
  const field = (value: string) => value.replace(/[^A-Za-z0-9_.:-]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
  // Project only metadata: receipt records and parser/exception text must
  // never enter this line. Keep path identity exact with inert ASCII JSON.
  const incomplete = input.branch === 'receipt-incomplete' || input.branch === 'receipt-unavailable'
    ? ' incomplete=' + JSON.stringify((input.candidates ?? []).filter(candidate => candidate.reasons.length).map(candidate => ({
      path: candidate.path, origins: candidate.origins, required: candidate.required, basis: candidate.basis, reasons: candidate.reasons,
    }))).replace(/[\u007f-\uffff]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')) : ''
  return `covered-legacy-held: persona=${field(input.key)} seq=${input.seq} ts=${field(input.ts)}${incomplete} branch=${field(input.branch)}`
}
export function buildCoveredOrderBreakLog(earlier: string, later: string): string {
  const field = (value: string) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
  return `covered-delivery-order-break: earlier_request=${field(earlier)} later_request=${field(later)}`
}
export function buildCoveredOrderBreakNotice(persona: { key: string; name?: string }, ts: string): string {
  const ref = persona.name === undefined ? `persona=${persona.key}` : renderPersonaRef(persona.name, persona.key)
  return `:warning: Delivery order changed for persona ${ref}. The message at Slack ts ${ts} may arrive after a later message. CSCB has kept it for delivery. Check server.log for the affected requests.`
}

/** Completed parts and definitely refused attempts no longer hold custody. */
export function hasUnresolvedCoveredCustody(item: QueueItem): boolean {
  if (item.abandoned || item.withdrawn) return false
  const refused = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
  const delivered = new Set(item.records.flatMap(r => r.kind === 'delivered' ? [r.part] : []))
  return coveredItemBlocked(item) || item.records.some(r => r.kind === 'submitted' && !refused.has(r.attempt) && !delivered.has(r.part))
}

export function isCoveredRow(row: GetResult): boolean { return row.busy_send === 'covered' }
export function queueItemId(item: QueueItem): string {
  // Adopt old accepted records without rewriting immutable intake. The digest
  // is stable through compaction/restart and exposes no Slack text or IDs.
  return item.accepted.item_id ?? createHash('sha256').update(JSON.stringify([
    item.accepted.seq, item.accepted.received_at, item.accepted.ts, item.accepted.text,
  ])).digest('hex')
}
export interface CoveredClient extends BusySendClient {
  sendKeys(params: SendKeysParams): Promise<SendKeysResult>
}
export type CoveredDeliveryAction = 'legacy' | 'waiting' | 'delivered' | 'blocked'
export interface CoveredDeliveryStep {
  busySendTiming?: BusySendTiming | (() => BusySendTiming)
  key: string; row: GetResult; item: QueueItem; part: number
  readRow(): Promise<GetResult | undefined>
  ready(): boolean
  /** Exact awaited operation lifetime, separate from permission to send keys. */
  current?(): boolean
  call<T>(verb: 'send-keys' | 'get-delivery', run: (client: CoveredClient) => Promise<T>): Promise<T>
  /** Capability check before journalling or sending with the older client. */
  client(): Promise<CoveredClient>
  /** Capture evidence at observation; complete only after its durable append. */
  prepareReceiptConfirmation?(): () => void
  /** Reserve room without spending calls, before durable unsent intent. */
  cover?(calls: number): void
  delivered(): void
  requestReconnect?(identity: string, session: string): void
}
type CoveredLegacyObservation = Pick<CoveredDeliveryStep, 'key' | 'row' | 'item' | 'part' | 'current'>
export interface CoveredDelivery {
  /** Metadata-only hold reporting; never requires permission or capability to send. */
  reportLegacyHold(input: CoveredLegacyObservation): boolean
  /** Replay an already-durable block without keys, queue writes or an AD call. */
  reportDurableHold(input: Pick<CoveredDeliveryStep, 'key' | 'item' | 'current'> & { row?: GetResult }): boolean
  step(input: CoveredDeliveryStep): Promise<CoveredDeliveryAction>
  run(input: CoveredDeliveryRun): Promise<CoveredDeliveryAction>
  observeRow(key: string, row: GetResult): void
  /** Save pending evidence before qualification can replace it with a ready row. */
  observeLegacyLaunch(key: string, row: DeliveryRowObservation, current?: () => boolean): Promise<void>
  observeResumedLaunch(key: string, binding: DeliveryRowBinding, startedAfter: number, current?: () => boolean): Promise<void>
  abandon(key: string, seq: number): void
  /** Latest non-final AD wait for this target's current submission, reporting only. */
  adWait(key: string, item: QueueItem, part: number): string | undefined
  /** Persona-wide reporting: any still-held Pair with this observed AD wait,
   * including locally blocked Pairs and differing queue/Pair orders. Unknown
   * attempts/missing Results yield undefined unless another Pair proves a hold. */
  handoverInProgress(key: string): boolean | undefined
  /** Reporting only: this Head's own oldest Pair, never another item's wait. */
  headAdWait(key: string, item: QueueItem): string | undefined
  forget(key: string): void
}
export interface CoveredDeliveryRun extends Omit<CoveredDeliveryStep, 'item' | 'part' | 'delivered'> {
  prepare(item: QueueItem): Promise<void>
  delivered(item: QueueItem, part: number): void
}

function checkDeliveryCurrent(input: Pick<CoveredDeliveryStep, 'current'>): void {
  if (input.current?.() === false) throw new OwnRowSettleCancelled()
}

/** Timing is needed only when issuing input, never when reconciling custody. */
function coveredSendMode(input: CoveredDeliveryStep): 'wait_turn' | 'steer_turn' {
  const timing = typeof input.busySendTiming === 'function' ? input.busySendTiming() : input.busySendTiming
  return busySendModeFor(timing ?? 'next_step')
}

/** Pure refusal policy. A retry additionally requires AD's explicit safety facts. */
export function cantSendAction(details: CantSendDetails): 'reread' | 'retry' | 'blocked' {
  if (!details.resend_safe) return 'blocked'
  if (details.reason === 'agent_not_covered' && details.retry_with === 'new_send') return 'reread'
  if (['held_count', 'held_bytes'].includes(details.reason) && details.retry_with === 'new_send') return 'retry'
  // agent_command, steer_unsupported, text_bytes, prompt_size, text_kind,
  // id_conflict, retention_expired and unknown future reasons require repair.
  return 'blocked'
}
function deliveryResult(value: unknown): BusyDeliveryResult | undefined {
  if (!value || typeof value !== 'object') return undefined
  // SR-5.1 returns the current Result. Accept the client's envelope too until
  // E2 settles its return type; never fall back to legacy success semantics.
  const r = ('result' in value ? value.result : value) as BusyDeliveryResult | undefined
  if (!r || !['held', 'queued', 'delivered_confirmed', 'sent_unconfirmed', 'not_started'].includes(r.class) ||
    typeof r.final !== 'boolean' || typeof r.resend_safe !== 'boolean' || typeof r.reason !== 'string') return undefined
  return r
}
interface CoveredPartState { after: number; retry: number }
interface CoveredPairState {
  /** Reporting only: last attempted AD observation, unknown until a Result.
   * Never used as delivery acceptance proof or to authorize a call. */
  handover?: boolean
  after: number; uncertainAfter: number; repeatAfter: number; unknown: boolean; repeats: number; checkedEpoch: number; repeatDisabled: boolean
  wait?: string; logged: Set<string>; notified: boolean
}
interface ResendAudit { intent: SubmittedRecord; pending: Set<string>; announced: boolean }
interface CoveredPersonaState {
  epoch: number; observation?: { session: string; covered: boolean }
  proven: Set<string>; parts: Map<string, CoveredPartState>; pairs: Map<string, CoveredPairState>
  legacy: Set<string>; legacyBranches: Set<string>; audits: Map<string, ResendAudit>; auditBuilt: Set<string>
}
interface CoveredStepControl { lookupOnly?: boolean; force?: boolean; reconcileBlocked?: boolean }

export function createCoveredDelivery(deps: {
  queue: DeliveryQueue; now(): number
  /** Typed receipt matching only before a legacy part's first covered intent. */
  readLegacyReceipt?(input: CoveredLegacyObservation): ReceiptObservation
  log(key: string, reason: string): void
  info?(key: string, message: string): void
  notify?(key: string, reason: string, legacyTs?: string, seq?: number, legacyHoldKind?: CoveredLegacyHoldKind): void
  orderBreak?(key: string, ts: string, seq?: number): void
}): CoveredDelivery {
  const states = new Map<string, CoveredPersonaState>()
  function state(key: string): CoveredPersonaState {
    let s = states.get(key)
    if (!s) {
      s = { epoch: 0, proven: new Set(), parts: new Map(), pairs: new Map(), legacy: new Set(), legacyBranches: new Set(), audits: new Map(), auditBuilt: new Set() }
      states.set(key, s)
    }
    return s
  }
  const partId = (item: QueueItem, part: number) => queueItemId(item) + '/' + part
  function partState(key: string, item: QueueItem, part: number): CoveredPartState {
    const s = state(key), id = partId(item, part)
    let p = s.parts.get(id)
    if (!p) { p = { after: 0, retry: 0 }; s.parts.set(id, p) }
    return p
  }
  function pairState(key: string, intent: SubmittedRecord): CoveredPairState {
    const s = state(key), id = coveredPairId(intent)
    let p = s.pairs.get(id)
    if (!p) { p = { after: 0, uncertainAfter: 0, repeatAfter: 0, unknown: false, repeats: 0, checkedEpoch: -1, repeatDisabled: false, logged: new Set(), notified: false }; s.pairs.set(id, p) }
    return p
  }
  const pairsFor = (key: string) => coveredPairs(deps.queue, key)
  function observeRow(key: string, row: GetResult): void {
    const s = state(key), next = { session: row.session_id, covered: isCoveredRow(row) }, prior = s.observation
    // Proof is re-established against an observation epoch, not compared with
    // the immutable intent session forever after a replacement.
    if (prior && (prior.session !== next.session || prior.covered !== next.covered)) { s.epoch++; s.proven.clear() }
    s.observation = next
  }
  async function observeLegacyLaunch(key: string, row: DeliveryRowObservation, current?: () => boolean): Promise<void> {
    checkDeliveryCurrent({ current })
    const at = row.state === 'pending' ? parseLaunchStart(row.launch_started_at) : undefined
    if (at === undefined || !row.instance_id || !row.started_at || !row.session_id) return
    await saveLaunch(key, { instance_id: row.instance_id, started_at: row.started_at, session_id: row.session_id }, at, undefined, current)
  }
  async function observeResumedLaunch(key: string, binding: DeliveryRowBinding, startedAfter: number, current?: () => boolean): Promise<void> {
    await saveLaunch(key, binding, startedAfter, 'resume-returned', current)
  }
  async function saveLaunch(key: string, binding: DeliveryRowBinding, at: number, source: 'resume-returned' | undefined, current?: () => boolean): Promise<void> {
    checkDeliveryCurrent({ current })
    if (!Number.isFinite(at) || at < 0 || binding.instance_id !== personaInstanceId(key) || !binding.session_id || parseLaunchStart(binding.started_at) === undefined) return
    for (const item of deps.queue.items(key)) {
      if (item.delivered || item.abandoned || item.withdrawn || !item.records.some(r => r.kind === 'sent' && 'session_id' in r && r.session_id === binding.session_id)) continue
      if (item.records.some(r => r.kind === 'legacy-launch-observed' && r.at === at && r.source === source &&
          r.instance_id === binding.instance_id && r.row_started_at === binding.started_at && r.session_id === binding.session_id)) continue
      await deps.queue.append(key, { v: 1, kind: 'legacy-launch-observed', seq: item.accepted.seq, at,
        instance_id: binding.instance_id, row_started_at: binding.started_at, session_id: binding.session_id, ...(source ? { source } : {}) }, current)
      checkDeliveryCurrent({ current })
    }
  }
  // Resume preserves started_at and session_id. Reuse changes that binding;
  // a later send in a resumed row still needs an observation newer than itself.
  function observedLaunch(item: QueueItem, row: GetResult): number | undefined {
    const observations = item.records.flatMap(r => r.kind === 'legacy-launch-observed' && r.instance_id === row.instance_id &&
      r.row_started_at === row.started_at && r.session_id === row.session_id ? [r.at] : [])
    return observations.length ? Math.max(...observations) : undefined
  }
  function liveInput(input: CoveredDeliveryStep): CoveredDeliveryStep {
    const owner = state(input.key), current = input.current
    return { ...input, current: () => states.get(input.key) === owner && current?.() !== false &&
      !deps.queue.item(input.key, input.item.accepted.seq)?.abandoned }
  }
  async function readFresh(input: CoveredDeliveryStep): Promise<GetResult | undefined> {
    const row = await input.readRow()
    checkDeliveryCurrent(input)
    if (row) { await observeLegacyLaunch(input.key, row, input.current); checkDeliveryCurrent(input); observeRow(input.key, row) }
    return row
  }
  function log(input: CoveredDeliveryStep, intent: SubmittedRecord, reason: string, info = false): boolean {
    const p = pairState(input.key, intent)
    if (p.logged.has(reason)) return false
    p.logged.add(reason)
    if (info) deps.info?.(input.key, reason)
    else deps.log(input.key, reason)
    return true
  }
  function notifyOnce(input: Pick<CoveredDeliveryStep, 'key' | 'item'>, intent: SubmittedRecord, reason: string): void {
    const p = pairState(input.key, intent)
    if (p.notified) return
    p.notified = true
    deps.notify?.(input.key, reason, undefined, input.item.accepted.seq)
  }
  function legacyDecision(input: CoveredLegacyObservation): { held: boolean; receipt?: ReceiptObservation['receipt']; checked?: boolean; holdKind?: CoveredLegacyHoldKind; branch?: string; candidates?: readonly ReceiptCandidateObservation[] } {
    const row = input.row
    const { item, part } = input
    // An unrefused intent takes only Pair lookup after a crash: its covered
    // copy may itself appear in the typed transcript. A definitely unsent,
    // refused intent grants no release proof (including Typed fallback).
    if (coveredSubmittedFor(item, part)) return { held: false }
    const refused = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
    const blocks = new Set(item.records.flatMap(r => r.kind === 'submission-blocked' && isLegacyInputCustodyReason(r.reason) ? [r.attempt] : []))
    const sends = item.records.filter((r): r is SentRecord | UnknownSentRecord => r.kind === 'sent' && !refused.has(r.attempt) && (!('part' in r) || r.part === part))
    if (item.unknownSend || sends.some(r => 'unknown_outcome' in r)) return { held: true, holdKind: 'unknown-outcome', branch: 'unknown-outcome' }
    if (sends.some(r => blocks.has(r.attempt))) return { held: true, holdKind: 'unknown-outcome', branch: 'custody-block' }
    if (sends.some(r => !('session_id' in r) || !r.session_id || !row.session_id)) return { held: true, holdKind: 'receipt-undecided', branch: 'no-session' }
    const sameSession = sends.filter((r): r is SentRecord => 'session_id' in r && r.session_id === row.session_id)
    if (!sameSession.length) return { held: false }
    // AD's later Launch gates every same-session judgment. This is Typed's
    // receipt-gated retype rule, not positive proof that an old process exited.
    const launch = observedLaunch(item, row)
    if (launch === undefined || sameSession.some(r => launch <= r.at)) return { held: true, holdKind: 'receipt-undecided', branch: 'no-observed-later-launch' }
    const observation = item.fixed ? deps.readLegacyReceipt?.(input) : undefined
    // Reuse Typed's exact match/credit rules; absence additionally needs
    // complete required references/files. Gone or provably pre-send history
    // cannot veto it. Every undecided check can try the read again.
    if (observation?.receipt) return { held: false, receipt: observation.receipt, checked: true }
    const failedTranscript = !observation?.complete && observation?.candidates?.some(candidate =>
      candidate.required && (candidate.basis === 'current' || candidate.basis === 'recorded-send') &&
      candidate.reasons.some(reason => reason === 'missing' || reason === 'io' || reason === 'malformed'))
    return { held: !observation?.complete, checked: true, holdKind: failedTranscript ? 'required-transcript-failure' : 'receipt-undecided',
      branch: observation ? 'receipt-incomplete' : 'receipt-unavailable', candidates: observation?.candidates }
  }
  function holdLegacy(input: CoveredLegacyObservation, kind: CoveredLegacyHoldKind = 'unknown-outcome', branch = 'unknown-outcome', candidates?: readonly ReceiptCandidateObservation[]): CoveredDeliveryAction {
    checkDeliveryCurrent(input)
    const { legacy: seen, legacyBranches: branches } = state(input.key)
    const id = queueItemId(input.item), branchId = id + '/' + branch
    // An unfinished line can become malformed within the same receipt-incomplete
    // branch. Refresh both the diagnostic and the operator warning once.
    const failureId = id + '/required-transcript-failure'
    const firstFailure = kind === 'required-transcript-failure' && !branches.has(failureId)
    if (firstFailure) branches.add(failureId)
    if (firstFailure || !branches.has(branchId)) {
      branches.add(branchId)
      deps.info?.(input.key, buildCoveredLegacyBranchLog({ key: input.key, seq: input.item.accepted.seq, ts: input.item.accepted.ts, branch, candidates }))
    }
    if (firstFailure || !seen.has(id)) {
      seen.add(id)
      const reason = buildCoveredLegacyHeldLog(input.item, kind)
      deps.log(input.key, reason)
      deps.notify?.(input.key, reason, input.item.accepted.ts, input.item.accepted.seq, kind)
    }
    return 'blocked'
  }
  function reportLegacyHold(input: CoveredLegacyObservation): boolean {
    checkDeliveryCurrent(input)
    observeRow(input.key, input.row)
    if (!isCoveredRow(input.row) || input.item.abandoned || coveredSubmittedFor(input.item, input.part)) return false
    const decision = legacyDecision(input)
    if (!decision.held) return false
    holdLegacy(input, decision.holdKind, decision.branch, decision.candidates)
    return true
  }
  function reportDurableHold(input: Pick<CoveredDeliveryStep, 'key' | 'item' | 'current'> & { row?: GetResult }): boolean {
    checkDeliveryCurrent(input)
    const { item } = input, block = coveredBlock(item)
    if (!block || item.abandoned || item.withdrawn || item.delivered) return false
    // Legacy custody needs its fresh session comparison and its own notice.
    const refused = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
    const delivered = new Set(item.records.flatMap(r => r.kind === 'delivered' ? [r.part] : []))
    const legacy = item.records.some(r => r.kind === 'sent' && !refused.has(r.attempt) && (!('part' in r) || !delivered.has(r.part)))
    if (legacy) {
      if (!input.row) return false
      // A stopped frontier has no dispatch part. Check the first undelivered
      // part, as the engine does when reporting the legacy hold.
      let part = 1
      while (delivered.has(part)) part++
      if (legacyDecision({ ...input, row: input.row, part }).held) return false
    }
    const intent = item.records.find((r): r is SubmittedRecord => r.kind === 'submitted' && r.attempt === block.attempt)
    if (intent) notifyOnce(input, intent, block.reason)
    else {
      const seen = state(input.key).legacy, id = 'block/' + queueItemId(item) + '/' + block.attempt
      if (!seen.has(id)) { seen.add(id); deps.notify?.(input.key, block.reason, undefined, item.accepted.seq) }
    }
    return true
  }
  async function blocked(input: CoveredDeliveryStep, intent: SubmittedRecord, reason: string): Promise<CoveredDeliveryAction> {
    checkDeliveryCurrent(input)
    const s = state(input.key), p = pairState(input.key, intent)
    // A failed block append must leave uncertainty, never the old proof or a
    // checked epoch that would hide the unfinished transition on the next run.
    s.proven.delete(coveredPairId(intent)); p.checkedEpoch = -1; p.wait = undefined
    log(input, intent, reason)
    const item = deps.queue.item(input.key, intent.seq)!
    if (!item.records.some(r => r.kind === 'submission-blocked' && r.attempt === intent.attempt)) {
      await deps.queue.append(input.key, { v: 1, kind: 'submission-blocked', seq: intent.seq, attempt: intent.attempt, at: deps.now(), reason }, input.current)
      checkDeliveryCurrent(input)
    }
    p.checkedEpoch = s.epoch; p.repeatDisabled = true; p.after = deps.now() + COVERED_DELIVERY_RETRY_MS
    notifyOnce(input, intent, reason)
    return 'blocked'
  }
  async function refused(input: CoveredDeliveryStep, intent: SubmittedRecord): Promise<void> {
    checkDeliveryCurrent(input)
    const s = state(input.key), id = coveredPairId(intent), p = pairState(input.key, intent)
    s.proven.delete(id); p.checkedEpoch = -1; p.wait = undefined
    await deps.queue.append(input.key, { v: 1, kind: 'refused', seq: intent.seq, attempt: intent.attempt, at: deps.now() }, input.current)
    checkDeliveryCurrent(input)
    s.proven.delete(id); s.pairs.delete(id); s.auditBuilt.add(id)
  }
  function orderBreak(key: string, audit: ResendAudit, later: SubmittedRecord): void {
    if (audit.announced) return
    const item = deps.queue.item(key, audit.intent.seq)
    if (!item || item.abandoned) return
    audit.announced = true
    deps.log(key, buildCoveredOrderBreakLog(audit.intent.delivery_request_id, later.delivery_request_id))
    deps.orderBreak?.(key, item.accepted.ts, item.accepted.seq)
  }
  function beginAudit(key: string, intent: SubmittedRecord): void {
    const s = state(key), id = coveredPairId(intent), pairs = pairsFor(key)
    if (s.audits.has(id)) return
    const audit: ResendAudit = { intent, pending: new Set(), announced: false }
    const at = pairs.findIndex(pair => coveredPairId(pair.intent) === id)
    for (const later of pairs.slice(at + 1)) {
      if (later.refused) continue
      if (later.completed) orderBreak(key, audit, later.intent)
      else audit.pending.add(coveredPairId(later.intent))
    }
    s.audits.set(id, audit); s.auditBuilt.add(id)
  }
  function observeAuditResult(key: string, intent: SubmittedRecord, notStarted: boolean): void {
    const id = coveredPairId(intent)
    for (const audit of state(key).audits.values()) if (audit.pending.has(id)) {
      if (!notStarted) orderBreak(key, audit, intent)
      audit.pending.delete(id)
    }
  }
  function rebuildAudits(key: string): void {
    const s = state(key), pairs = pairsFor(key)
    for (const pair of pairs) {
      const id = coveredPairId(pair.intent)
      if (pair.refused && !pair.completed && !s.auditBuilt.has(id) &&
          !pairs.some(next => next.intent.seq === pair.intent.seq && next.intent.part === pair.intent.part && pairHasCustody(next))) beginAudit(key, pair.intent)
    }
    const liveIds = new Set(pairs.filter(pairHasCustody).map(pair => coveredPairId(pair.intent)))
    for (const [id, audit] of s.audits) {
      const item = deps.queue.item(key, audit.intent.seq)
      if (!item || item.abandoned || item.records.some(r => r.kind === 'delivered' && r.part === audit.intent.part)) { s.audits.delete(id); continue }
      for (const pending of audit.pending) if (!liveIds.has(pending)) audit.pending.delete(pending)
    }
  }
  function allProven(key: string, except?: SubmittedRecord): boolean {
    const s = state(key), omitted = except && coveredPairId(except)
    return pairsFor(key).filter(pairHasCustody).every(pair => coveredPairId(pair.intent) === omitted || s.proven.has(coveredPairId(pair.intent)))
  }
  function mayRepeat(key: string, intent: SubmittedRecord): 'yes' | 'wait' | 'block' {
    const s = state(key), pairs = pairsFor(key), at = pairs.findIndex(pair => coveredPairId(pair.intent) === coveredPairId(intent))
    if (pairs.slice(at + 1).some(pair => !pair.refused && (pair.completed || s.proven.has(coveredPairId(pair.intent))))) return 'block'
    return pairs.slice(0, at).filter(pairHasCustody).every(pair => s.proven.has(coveredPairId(pair.intent))) ? 'yes' : 'wait'
  }
  async function result(input: CoveredDeliveryStep, intent: SubmittedRecord, r: BusyDeliveryResult): Promise<CoveredDeliveryAction> {
    checkDeliveryCurrent(input)
    const s = state(input.key), id = coveredPairId(intent), p = pairState(input.key, intent)
    // A validated new Result can end a reporting hold even if its durable
    // delivery transition later waits/fails. This retains no acceptance proof.
    const wait = r.wait?.reason ?? r.reason
    p.handover = r.final ? false : !wait || wait === 'unknown' ? undefined : wait === 'handover_in_progress'
    const safeNotStarted = r.class === 'not_started' && r.final && r.resend_safe && r.retry_with === 'new_id'
    observeAuditResult(input.key, intent, r.class === 'not_started')
    if (safeNotStarted) {
      await refused(input, intent)
      s.parts.delete(partId(input.item, intent.part))
      partState(input.key, input.item, intent.part).after = deps.now() + COVERED_DELIVERY_RETRY_MS
      beginAudit(input.key, intent)
      return 'waiting'
    }
    const handover = r.class === 'sent_unconfirmed' && ['handed_over_not_proven', 'wait_turn_raced'].includes(r.reason)
    const completes = r.final && (r.class === 'delivered_confirmed' || handover)
    // Install acceptance proof only after the required Operator barrier is
    // durable. A failed append forces a fresh lookup, without caching a Final.
    if (r.final && !completes) await blocked(input, intent, 'final-' + r.class)
    s.proven.add(id); p.checkedEpoch = s.epoch
    p.unknown = false; p.repeatAfter = 0; p.uncertainAfter = 0
    s.parts.delete(partId(input.item, intent.part))
    if (completes) {
      p.wait = undefined
      // A later Final is deliberately not cached. Re-fetch it when all earlier
      // completion dependencies have resolved, even in this same engine run.
      if (!coveredCanComplete(pairsFor(input.key), intent)) return 'waiting'
      if (r.reason === 'wait_turn_raced') log(input, intent, COVERED_WAIT_TURN_RACED_LOG, true)
      const confirmReceipt = r.class === 'delivered_confirmed' ? input.prepareReceiptConfirmation?.() : undefined
      await deps.queue.append(input.key, { v: 1, kind: 'delivered', seq: intent.seq, part: intent.part, at: deps.now(),
        receipt: { path: 'agent-director:get-delivery', uuid: intent.delivery_request_id },
        ad: { launch_token: r.launch_token, session_id: r.session_id ?? intent.session_id, evidence_kind: r.evidence_kind ?? null } }, input.current)
      confirmReceipt?.()
      checkDeliveryCurrent(input)
      s.pairs.delete(id); s.proven.delete(id)
      input.delivered()
      return 'delivered'
    }
    if (r.final) return 'blocked'
    p.wait = r.wait?.reason ?? r.reason
    log(input, intent, buildCoveredDeliveryHeldLog(intent.delivery_request_id, r), true)
    if (p.wait === 'route_unavailable') {
      log(input, intent, COVERED_ROUTE_RECONNECT_LOG, true)
      input.requestReconnect?.(id, intent.session_id)
    }
    return 'waiting'
  }
  function holdUnknown(input: CoveredDeliveryStep, intent: SubmittedRecord, reason?: string): CoveredDeliveryAction {
    checkDeliveryCurrent(input)
    const p = pairState(input.key, intent)
    p.handover = undefined
    p.wait = undefined; p.after = deps.now() + COVERED_DELIVERY_RETRY_MS
    if (reason !== undefined) {
      p.repeatDisabled = true
      if (!p.notified) { log(input, intent, reason); notifyOnce(input, intent, reason) }
    }
    return 'waiting'
  }
  async function repeatUnknown(input: CoveredDeliveryStep, intent: SubmittedRecord): Promise<CoveredDeliveryAction> {
    const p = pairState(input.key, intent), count = p.repeats
    const authority = mayRepeat(input.key, intent)
    if (authority === 'block') return blocked(input, intent, 'lookup-unknown: later Pair accepted; automatic resend forbidden')
    if (p.repeatDisabled || count >= COVERED_UNKNOWN_REPEAT_LIMIT) return holdUnknown(input, intent, buildCoveredUnknownRepeatLimitLog(intent.delivery_request_id))
    if (authority === 'wait') return holdUnknown(input, intent)
    const delay = NOT_NOW_RETRY_MS[Math.min(count, NOT_NOW_RETRY_MS.length - 1)]!
    let dispatched = false
    try {
      const answer = await input.call('send-keys', c => {
        checkDeliveryCurrent(input)
        if (!input.ready()) throw new OwnRowSettleCancelled()
        // A pre-dispatch row observation may have revoked predecessor proof.
        if (mayRepeat(input.key, intent) !== 'yes') throw new OwnRowSettleCancelled()
        const send_mode = coveredSendMode(input)
        p.handover = undefined
        dispatched = true; p.repeats++
        log(input, intent, buildCoveredUnknownRepeatLog(intent.delivery_request_id, p.repeats), true)
        return c.sendKeys({ instance_id: intent.instance_id, text: input.item.fixed!.parts[intent.part - 1]!, send_mode,
          confirmed_delivery: true, caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id })
      })
      checkDeliveryCurrent(input)
      const r = deliveryResult(answer)
      p.after = deps.now() + (r ? COVERED_DELIVERY_POLL_MS : delay)
      if (!r) p.repeatAfter = p.uncertainAfter = p.after
      return r ? result(input, intent, r) : 'waiting'
    } catch (error) {
      checkDeliveryCurrent(input)
      if (!dispatched) throw error
      p.after = deps.now() + delay
      p.repeatAfter = p.uncertainAfter = p.after
      if (isInvalidFlagsError(error)) return blocked(input, intent, 'CSCB bug: malformed covered send-keys; automatic retry disabled')
      const details = cantSendDetailsOf(error)
      if (!details) throw error
      if (!details.resend_safe || !['held_count', 'held_bytes', 'agent_not_covered'].includes(details.reason)) return blocked(input, intent, 'cant_send:' + details.reason)
      log(input, intent, buildCoveredRepeatRefusalLog(intent.delivery_request_id, details.reason))
      return 'waiting'
    }
  }
  async function lookup(input: CoveredDeliveryStep, intent: SubmittedRecord, control: CoveredStepControl): Promise<CoveredDeliveryAction> {
    const s = state(input.key), p = pairState(input.key, intent)
    // Recovery/revalidation and batch flushes may skip routine/Operator
    // holds, but never an Uncertain call's minimum observation spacing.
    if (p.uncertainAfter > deps.now() || !control.force && p.after > deps.now()) return 'waiting'
    input.cover?.(1) // A budget pause starts no observation and retains its place.
    // The next attempted observation supersedes acceptance proof even if the
    // call fails. The poll cooldown cannot authorize successor dispatch.
    s.proven.delete(coveredPairId(intent))
    p.handover = undefined
    p.wait = undefined; p.uncertainAfter = p.after = deps.now() + COVERED_DELIVERY_POLL_MS
    let found: BusyDeliveryLookup
    try {
      found = await input.call('get-delivery', c => c.getDelivery!({ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id }))
      checkDeliveryCurrent(input)
    } catch (error) {
      checkDeliveryCurrent(input)
      p.uncertainAfter = p.after = deps.now() + COVERED_DELIVERY_POLL_MS
      if (isInvalidFlagsError(error)) return blocked(input, intent, 'CSCB bug: malformed covered get-delivery')
      throw error
    }
    p.uncertainAfter = p.after = deps.now() + COVERED_DELIVERY_POLL_MS
    p.checkedEpoch = s.epoch
    const r = deliveryResult(found.result)
    if (found.lookup === 'found' && r) return result(input, intent, r)
    s.proven.delete(coveredPairId(intent))
    p.unknown = found.lookup === 'unknown'
    if (found.lookup !== 'unknown') {
      const reason = 'lookup-' + found.lookup + ': outcome unknown; automatic resend forbidden'
      if (log(input, intent, reason)) deps.notify?.(input.key, 'delivery lookup is unknown; automatic resend forbidden', undefined, input.item.accepted.seq)
      p.after = deps.now() + COVERED_DELIVERY_RETRY_MS
      return 'waiting'
    }
    if (control.lookupOnly) return 'waiting'
    return recoverUnknown(input, intent)
  }
  async function recoverUnknown(input: CoveredDeliveryStep, intent: SubmittedRecord): Promise<CoveredDeliveryAction> {
    const p = pairState(input.key, intent)
    if (mayRepeat(input.key, intent) === 'block') return blocked(input, intent, 'lookup-unknown: later Pair accepted; automatic resend forbidden')
    if (p.repeatAfter > deps.now()) { p.after = p.repeatAfter; return 'waiting' }
    if (p.repeatDisabled || p.repeats >= COVERED_UNKNOWN_REPEAT_LIMIT) return holdUnknown(input, intent, buildCoveredUnknownRepeatLimitLog(intent.delivery_request_id))
    const noRepeat = 'lookup-unknown: outcome unknown; automatic resend forbidden'
    if (!input.item.fixed || !isCoveredRow(input.row)) return holdUnknown(input, intent, noRepeat)
    if (!input.ready()) return holdUnknown(input, intent)
    // Keep a local budget pause outside the row-read failure hold. Reserve
    // the fresh read and repeat together, as for other key steps.
    input.cover?.(2)
    let fresh: GetResult | undefined
    try { fresh = await readFresh(input) } catch (error) {
      checkDeliveryCurrent(input)
      if (error instanceof DeliveryBudgetWait || error instanceof OwnRowSettleCancelled) throw error
      return holdUnknown(input, intent)
    }
    if (!fresh) return holdUnknown(input, intent)
    if (!isCoveredRow(fresh)) return holdUnknown(input, intent, noRepeat)
    if (!input.ready()) return holdUnknown(input, intent)
    return repeatUnknown(input, intent)
  }
  async function submit(input: CoveredDeliveryStep): Promise<CoveredDeliveryAction> {
    const { key, item, part } = input
    if (!item.fixed || !input.ready() || !allProven(key)) return 'waiting'
    const retry = partState(key, item, part)
    if (retry.after > deps.now()) return 'waiting'
    if ([...state(key).audits.values()].some(a => a.pending.size)) return 'waiting'
    input.cover?.(3) // first fresh get, post-fsync get, send
    const fresh = await readFresh(input)
    if (!fresh || !input.ready()) return 'waiting'
    if (!isCoveredRow(fresh)) return 'legacy'
    if (!allProven(key)) return 'waiting'
    const legacy = legacyDecision({ ...input, row: fresh })
    if (legacy.held) return holdLegacy(input, legacy.holdKind, legacy.branch, legacy.candidates)
    if (legacy.receipt) {
      const receipt = legacy.receipt
      await deps.queue.append(key, { v: 1, kind: 'delivered', seq: item.accepted.seq, part, at: deps.now(),
        receipt: { path: receipt.path, uuid: receipt.uuid, offset: receipt.offset } }, input.current)
      checkDeliveryCurrent(input)
      input.delivered()
      return 'delivered'
    }
    const caller = deps.queue.callerUuid?.()
    if (!caller) {
      const seen = state(key).legacy, id = queueItemId(item) + '/caller'
      if (!seen.has(id)) { seen.add(id); deps.log(key, 'covered delivery held: durable caller UUID unavailable') }
      return 'blocked'
    }
    const attempt = item.nextAttempt, earlier = item.records.some(r => r.kind === 'submitted' && r.part === part)
    const id = 'cscb/' + key + '/' + queueItemId(item) + '/' + part + (earlier ? '/retry-' + attempt : '')
    const intent: SubmittedRecord = { v: 1, kind: 'submitted', seq: item.accepted.seq, attempt, part, at: deps.now(),
      caller_uuid: caller, delivery_request_id: id, instance_id: fresh.instance_id, session_id: fresh.session_id }
    await deps.queue.append(key, intent, input.current)
    checkDeliveryCurrent(input)
    if (!input.ready()) { await refused(input, intent); return 'waiting' }
    let beforeSend: GetResult | undefined
    try { beforeSend = await readFresh(input) } catch (error) { await refused(input, intent); throw error }
    if (!beforeSend || !input.ready() || !isCoveredRow(beforeSend) || !allProven(key, intent)) { await refused(input, intent); return 'waiting' }
    // Revalidate the release against the last row without reading receipts
    // after the durable intent. Only the pre-intent decision grants a resend.
    const refusedAttempts = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
    const legacySends = item.records.filter((r): r is SentRecord => r.kind === 'sent' && !('unknown_outcome' in r) && r.part === part && !refusedAttempts.has(r.attempt))
    const retargeted = legacySends.some(r => r.session_id === beforeSend.session_id && r.session_id !== fresh.session_id)
    const launch = observedLaunch(item, beforeSend)
    const oldLife = legacy.checked && (launch === undefined || legacySends.some(r => r.session_id === beforeSend.session_id && launch <= r.at))
    if (!beforeSend.session_id || retargeted || oldLife) { await refused(input, intent); return holdLegacy(input, 'receipt-undecided', !beforeSend.session_id ? 'no-session' : 'no-observed-later-launch') }
    return dispatch(input, intent, retry)
  }
  async function dispatch(input: CoveredDeliveryStep, intent: SubmittedRecord, retry: CoveredPartState): Promise<CoveredDeliveryAction> {
    const { key, item, part } = input
    let dispatched = false
    try {
      const answer = await input.call('send-keys', c => {
        checkDeliveryCurrent(input)
        if (!input.ready() || !allProven(key, intent)) throw new OwnRowSettleCancelled()
        pairState(key, intent).handover = undefined
        const send_mode = coveredSendMode(input)
        dispatched = true
        return c.sendKeys({ instance_id: intent.instance_id, text: item.fixed!.parts[part - 1]!, send_mode,
          confirmed_delivery: true, caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id })
      })
      checkDeliveryCurrent(input)
      pairState(key, intent).after = deps.now() + COVERED_DELIVERY_POLL_MS
      const r = deliveryResult(answer)
      if (!r) pairState(key, intent).uncertainAfter = pairState(key, intent).after
      return r ? result(input, intent, r) : 'waiting'
    } catch (error) {
      checkDeliveryCurrent(input)
      if (!dispatched) { await refused(input, intent); throw error }
      pairState(key, intent).uncertainAfter = pairState(key, intent).after = deps.now() + COVERED_DELIVERY_POLL_MS
      if (isInvalidFlagsError(error)) return blocked(input, intent, 'CSCB bug: malformed covered send-keys; automatic retry disabled')
      const details = cantSendDetailsOf(error)
      if (!details) throw error
      const action = cantSendAction(details)
      if (action === 'blocked') return blocked(input, intent, 'cant_send:' + details.reason)
      await refused(input, intent)
      if (action === 'reread') {
        const current = await readFresh(input)
        if (!current || isCoveredRow(current) || pairsFor(key).some(pair => pair.intent.seq < item.accepted.seq && pairHasCustody(pair))) {
          retry.after = deps.now() + COVERED_DELIVERY_RETRY_MS
          return 'waiting'
        }
        return 'legacy'
      }
      retry.after = deps.now() + NOT_NOW_RETRY_MS[Math.min(retry.retry++, NOT_NOW_RETRY_MS.length - 1)]!
      return 'waiting'
    }
  }
  async function step(raw: CoveredDeliveryStep, control: CoveredStepControl = {}): Promise<CoveredDeliveryAction> {
    let input = liveInput(raw)
    checkDeliveryCurrent(input)
    await observeLegacyLaunch(input.key, input.row, input.current)
    checkDeliveryCurrent(input)
    input = { ...input, item: { ...input.item, records: deps.queue.item(input.key, input.item.accepted.seq)?.records ?? input.item.records } }
    const { key, item, part, row } = input
    observeRow(key, row)
    const intent = coveredSubmittedFor(item, part)
    if (reportLegacyHold(input)) return 'blocked'
    if (coveredItemBlocked(item) && !control.reconcileBlocked) { reportDurableHold(input); return 'blocked' }
    if (!intent && !isCoveredRow(row)) return hasUnresolvedCoveredCustody(item) || unresolvedInputBlocks(item).length ? 'blocked' : 'legacy'
    if (!intent && !input.ready()) return 'waiting'
    const client = await input.client()
    checkDeliveryCurrent(input)
    if (typeof client.getDelivery !== 'function') {
      const reason = 'CSCB compatibility bug: covered delivery requires AD E2 client getDelivery; install the matching client'
      if (intent) holdUnknown(input, intent, reason)
      else {
        const seen = state(key).legacy, id = queueItemId(item) + '/client'
        if (!seen.has(id)) { seen.add(id); deps.log(key, reason); deps.notify?.(key, 'matching AD client required', undefined, item.accepted.seq) }
      }
      return 'blocked'
    }
    return intent ? lookup(input, intent, control) : submit(input)
  }
  function inputFor(run: CoveredDeliveryRun, pair: { item: QueueItem; part: number }): CoveredDeliveryStep {
    return { ...run, ...pair, delivered: () => run.delivered(pair.item, pair.part) }
  }
  async function reconcile(run: CoveredDeliveryRun, seen: Set<string>): Promise<void> {
    const key = run.key
    // Recovery and changed-observation sweeps are bounded by durable Pair
    // membership and the AD budget, not the ordinary Held polling rule.
    for (const pair of pairsFor(key).filter(pairHasCustody)) {
      const p = pairState(key, pair.intent)
      if (p.checkedEpoch === state(key).epoch || p.uncertainAfter > deps.now()) continue
      await step(inputFor(run, { item: pair.item, part: pair.intent.part }), { force: true, lookupOnly: true, reconcileBlocked: true })
      seen.add(coveredPairId(pair.intent))
    }
  }
  async function auditResends(run: CoveredDeliveryRun, seen: Set<string>): Promise<boolean> {
    const s = state(run.key)
    rebuildAudits(run.key)
    for (const audit of s.audits.values()) for (const id of [...audit.pending]) {
      const pair = pairsFor(run.key).find(pair => coveredPairId(pair.intent) === id && pairHasCustody(pair))
      if (!pair) { audit.pending.delete(id); continue }
      if (seen.has(id) || pairState(run.key, pair.intent).after > deps.now()) continue
      await step(inputFor(run, { item: pair.item, part: pair.intent.part }), { lookupOnly: true, reconcileBlocked: true })
      seen.add(id)
    }
    return [...s.audits.values()].every(audit => audit.pending.size === 0)
  }
  async function poll(run: CoveredDeliveryRun, seen: Set<string>): Promise<CoveredDeliveryAction> {
    let completed = false, flush = false
    while (true) {
      const pair = pairsFor(run.key).find(pairNeedsCompletion)
      if (!pair) break
      const id = coveredPairId(pair.intent)
      if (seen.has(id) && !flush || !flush && pairState(run.key, pair.intent).after > deps.now()) break
      const action = await step(inputFor(run, { item: pair.item, part: pair.intent.part }), { force: flush })
      seen.add(id)
      const remains = pairsFor(run.key).some(next => coveredPairId(next.intent) === id && pairNeedsCompletion(next))
      if (remains) break
      completed ||= action === 'delivered'; flush = true
    }
    // An Uncertain successor is recovery work, not routine Held polling.
    // Its bounded same-Pair repeat may proceed once all predecessors are
    // Proven, even when the oldest accepted Message is still Held.
    for (const pair of pairsFor(run.key).filter(pair => pairNeedsCompletion(pair) && !state(run.key).proven.has(coveredPairId(pair.intent)))) {
      const id = coveredPairId(pair.intent)
      if (seen.has(id) || pairState(run.key, pair.intent).after > deps.now() || mayRepeat(run.key, pair.intent) === 'wait') continue
      const action = await step(inputFor(run, { item: pair.item, part: pair.intent.part }))
      completed ||= action === 'delivered'; seen.add(id)
    }
    // A blocked Uncertain Pair remains lookup-only custody, even though it no
    // longer holds completion dependencies of already submitted successors.
    for (const pair of pairsFor(run.key).filter(pair => pairHasCustody(pair) && pair.blocked && !state(run.key).proven.has(coveredPairId(pair.intent)))) {
      if (seen.has(coveredPairId(pair.intent)) || pairState(run.key, pair.intent).after > deps.now()) continue
      await step(inputFor(run, { item: pair.item, part: pair.intent.part }), { lookupOnly: true, reconcileBlocked: true })
    }
    return completed ? 'delivered' : 'waiting'
  }
  async function run(input: CoveredDeliveryRun): Promise<CoveredDeliveryAction> {
    const readRow = input.readRow
    input = { ...input, readRow: async () => {
      const row = await readRow()
      if (row) input.row = row
      return row
    } }
    checkDeliveryCurrent(input); observeRow(input.key, input.row)
    const seen = new Set<string>()
    rebuildAudits(input.key)
    await reconcile(input, seen)
    // The mandatory sweep has checked every later Pair before granting any
    // repeat. Reuse only this run's unknown observation, never a cached Final.
    for (const pair of pairsFor(input.key).filter(pairNeedsCompletion)) {
      const id = coveredPairId(pair.intent), p = pairState(input.key, pair.intent)
      if (!seen.has(id) || !p.unknown || p.repeatAfter > deps.now() || mayRepeat(input.key, pair.intent) === 'wait') continue
      await recoverUnknown(liveInput(inputFor(input, { item: pair.item, part: pair.intent.part })), pair.intent)
    }
    let outcome = await poll(input, seen)
    if (!await auditResends(input, seen)) return 'waiting'
    // No artificial covered window: durable progress advances the Frontier,
    // while each external call still goes through the caller's AD budget.
    while (isCoveredRow(input.row)) {
      checkDeliveryCurrent(input)
      if (!allProven(input.key)) return outcome
      const frontier = coveredFrontier(deps.queue.items(input.key))
      if (!frontier) return outcome
      if (frontier.stopped) { reportDurableHold({ ...input, item: frontier.item }); return 'blocked' }
      let { item, part } = frontier
      if (reportLegacyHold({ ...input, item, part })) return 'blocked'
      if (!item.fixed) {
        await input.prepare(item); checkDeliveryCurrent(input)
        const fresh = deps.queue.item(input.key, item.accepted.seq)
        if (fresh?.withdrawn || fresh?.abandoned) continue
        if (!fresh?.fixed) return 'waiting'
        item = fresh
      }
      if (unresolvedInputBlocks(item).length) return holdLegacy({ ...input, item, part })
      if (!input.ready() || partState(input.key, item, part).after > deps.now()) return outcome
      const action = await step(inputFor(input, { item, part }))
      if (action === 'legacy' || action === 'blocked') return action
      outcome = action === 'delivered' ? 'delivered' : outcome
      const fresh = deps.queue.item(input.key, item.accepted.seq)!
      const intent = coveredSubmittedFor(fresh, part)
      if (!fresh.records.some(r => r.kind === 'delivered' && r.part === part) && (!intent || !state(input.key).proven.has(coveredPairId(intent)))) return outcome
      if (!await auditResends(input, seen)) return 'waiting'
    }
    return pairsFor(input.key).some(pairHasCustody) ? 'waiting' :
      deps.queue.items(input.key).some(hasUnresolvedCoveredCustody) ? 'blocked' : 'legacy'
  }
  return {
    step, run, observeRow, observeLegacyLaunch, observeResumedLaunch, reportLegacyHold, reportDurableHold,
    adWait(key) {
      const pair = pairsFor(key).find(pairNeedsCompletion)
      return pair ? state(key).pairs.get(coveredPairId(pair.intent))?.wait : undefined
    },
    handoverInProgress(key) {
      const s = states.get(key)
      let unknown = false
      for (const pair of pairsFor(key).filter(pairHasCustody)) {
        const observed = s?.pairs.get(coveredPairId(pair.intent))?.handover
        if (observed === true) return true
        if (observed === undefined) unknown = true
      }
      return unknown ? undefined : false
    },
    headAdWait(key, item) {
      if (coveredItemBlocked(item)) return undefined
      const refused = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
      const delivered = new Set(item.records.flatMap(r => r.kind === 'delivered' ? [r.part] : []))
      const intent = item.records.find((r): r is SubmittedRecord => r.kind === 'submitted' && !refused.has(r.attempt) && !delivered.has(r.part))
      return intent ? state(key).pairs.get(coveredPairId(intent))?.wait : undefined
    },
    abandon(key, seq) {
      const s = states.get(key), item = deps.queue.item(key, seq)
      if (!s || !item) return
      for (const record of item.records) if (record.kind === 'submitted') {
        const id = coveredPairId(record)
        s.proven.delete(id); s.pairs.delete(id); s.audits.delete(id)
        for (const audit of s.audits.values()) audit.pending.delete(id)
      }
      for (let part = 1; part <= (item.fixed?.parts.length ?? 1); part++) s.parts.delete(partId(item, part))
      s.legacy.delete(queueItemId(item))
      for (const id of s.legacyBranches) if (id.startsWith(queueItemId(item) + '/')) s.legacyBranches.delete(id)
    },
    forget(key) { states.delete(key) },
  }
}

/** The resume callback resumed the paused session (with the profile-selected native parameters). */
export const COVERED_RESUME_RESUMED = 'resumed'
/** The resume callback made no resume: the row differs from the Bot (its Agent, or its Bot MCP URL), so its owner replaces it. */
export const COVERED_RESUME_REPLACEMENT = 'replacement'
/** The resume callback made no launch now: a later run decides on a fresh row. */
export const COVERED_RESUME_DEFERRED = 'deferred'
/** What the resume callback decided on the fresh finished same-session row it was given. */
export type CoveredResumeDecision = typeof COVERED_RESUME_RESUMED | typeof COVERED_RESUME_REPLACEMENT | typeof COVERED_RESUME_DEFERRED | 'profile-skipped'

/** Whether the already-read row permits a conditional recovery pause. */
export type CoveredPauseDecision = 'ready' | 'deferred' | 'restart-required'

/**
 * `replacement`: the paused session was not resumed and its owner replaces
 * the row with a new session; never a reconnect of the old session.
 * `resume-refused`: only the caller that still owns the attempt may take
 * the refusal, even when a newer request is waiting on the same run.
 */
export type CoveredReconnectAction = 'legacy' | 'ok' | 'deferred' | 'restart-required' | 'profile-skipped' | typeof COVERED_RESUME_REPLACEMENT
  | 'resume-refused'
/** Session IDs guard conversation changes, not launches. A fresh finished
 * row permits resume; an unknown resume requires replacement-launch evidence.
 * The resume callback decides on that row: it resumes, asks for a
 * replacement or defers, and only a resume ends the run as `ok`.
 */
export function createCoveredReconnect(options: { onlyIfWaiting?: boolean } = {}) {
  const states = new Map<string, CoveredReconnectRun & { disabled: boolean; announced: boolean }>()
  const run = async (input: {
    key: string; row: GetResult; readRow(): Promise<GetResult | undefined>
    client: BusySendClient & { binaryVersion?: string }
    continuation?: CoveredReconnectRun
    now?(): number
    definiteResumeFailure?(error: unknown): boolean
    connection?(): { connected: boolean } | undefined
    /** Decide on the run's fresh row before pausing; a waiting switch needs a real Launch. */
    beforePause?(row: GetResult): CoveredPauseDecision
    /** Report native completion before a wrapper's post-call guards can reject. */
    pause(onCompleted: () => void): Promise<unknown>
    /** Decide on the fresh finished same-session row read after the pause, and resume only when it permits. */
    resume(row: GetResult, continuation: CoveredReconnectRun, ready: () => boolean): Promise<CoveredResumeDecision>
    ready(): boolean
    /** Whether the original route can still consume an ordinary answer. */
    current?(): boolean
    /** A dispatched refusal still belongs to its caller across a route change. */
    resumeCallerCurrent?(): boolean
    onResumeRefused?(take: () => ResumePreparationCause | undefined): void
    onPauseRefused?(cause: string): void
    onPauseAccepted?(): void
    log(reason: string): void; notify(text: string): void
  }): Promise<CoveredReconnectAction> => {
    const profile = agentProfileForRow(input.row.agent)
    if (!profile || profile.recoversOwnMcpSession) return 'profile-skipped'
    if (!isCoveredRow(input.row)) { states.delete(input.key); return 'legacy' }
    const session = input.row.session_id
    let state = states.get(input.key)
    if (!state || state.session !== session) { state = { session, disabled: false, announced: false, resumePending: false }; states.set(input.key, state) }
    const current = state
    const continuation = input.continuation ?? current
    const ready = () => states.get(input.key) === current && !continuation.exhausted && input.ready()
    const announce = () => {
      if (states.get(input.key) !== current) return 'deferred' as const
      if (!current.announced) { current.announced = true; input.log('covered reconnect unavailable: restart the persona'); input.notify(buildCoveredRestartNotice({ key: input.key })) }
      return 'restart-required' as const
    }
    if (!ready()) return 'deferred'
    if (!(options.onlyIfWaiting ?? COVERED_RECONNECT_ONLY_IF_WAITING) || current.disabled || !supportsCoveredReconnect(input.client)) return announce()
    let row = await input.readRow()
    if (!row) return 'deferred'
    const freshProfile = agentProfileForRow(row.agent)
    if (!freshProfile || freshProfile.recoversOwnMcpSession) return 'profile-skipped'
    if (row.session_id !== session || !ready()) return 'deferred'
    if (!isCoveredRow(row)) return 'legacy'
    const attempt = continuation.resumeAttempt
    if (attempt?.unknown) {
      // A timed-out verb may still be running. Neither a live row nor the
      // previous MCP connected flag grants permission to pause or resume again.
      const launch = continuation.replacementLaunch
      const pausedAt = Date.parse(attempt.pausedAt ?? '')
      const newRow = row.instance_id !== attempt.instance || Date.parse(row.started_at) > Date.parse(attempt.rowStartedAt)
      const newerLaunch = pausedAt > 0 && launch?.instance === row.instance_id && launch.rowStartedAt === row.started_at &&
        Date.parse(launch.startedAt) > pausedAt
      const connection = input.connection?.()
      if (['waiting', 'working', 'ask_user', 'check_permission'].includes(row.state) && (newRow || newerLaunch) &&
          connection?.connected && connection !== attempt.connection) {
        continuation.resumePending = false
        continuation.resumeAttempt = undefined
        return 'ok'
      }
      return 'deferred'
    }
    if (!continuation.resumePending) {
      const decision = input.beforePause?.(row)
      if (decision === 'restart-required') return announce()
      if (decision === 'deferred') return 'deferred'
      continuation.priorConnection = input.connection?.()
      const rememberPaused = () => { continuation.resumePending = true }
      try {
        await input.pause(rememberPaused)
        // Keep the completed pause even if this run must defer before resume.
        rememberPaused()
        if (!ready()) return 'deferred'
        input.onPauseAccepted?.()
      }
      catch (error) {
        if (error instanceof DeliveryBudgetWait || error instanceof OwnRowSettleCancelled) throw error
        if (!ready()) return 'deferred'
        if (isInvalidFlagsError(error)) { current.disabled = true; input.log('CSCB bug: malformed covered pause; retry disabled'); return announce() }
        const cause = notPausableCauseOf(error)
        if (isAdErrorInstance(error, ErrSpawnNotPausable)) input.onPauseRefused?.(cause ?? 'unknown')
        if (cause === 'not_waiting' || cause === 'turn_pending') return 'deferred'
        if (!cause) throw error
        row = await input.readRow()
        if (!row) return 'deferred'
        const refusalProfile = agentProfileForRow(row.agent)
        if (!refusalProfile || refusalProfile.recoversOwnMcpSession) return 'profile-skipped'
        if (!ready()) return 'deferred'
        if (cause === 'agent_not_covered') return !isCoveredRow(row) ? 'legacy' : announce()
        // pause_in_progress/pause_uncertain/exit_uncertain: only the row can prove completion.
        if (row.session_id !== session || !['ended', 'missing'].includes(row.state)) return 'deferred'
        input.onPauseAccepted?.()
        continuation.resumePending = true
      }
    } else {
      // A deferred native success still needs the guarded refusal cleanup.
      input.onPauseAccepted?.()
    }
    row = await input.readRow()
    if (!row) return 'deferred'
    const finishedProfile = agentProfileForRow(row.agent)
    if (!finishedProfile || finishedProfile.recoversOwnMcpSession) return 'profile-skipped'
    if (!ready() || row.session_id !== session || !['ended', 'missing'].includes(row.state)) return 'deferred'
    const priorReplacementLaunch = continuation.replacementLaunch, priorResumeAttempt = continuation.resumeAttempt
    continuation.replacementLaunch = undefined
    const resumeAttempt = continuation.resumeAttempt = { instance: row.instance_id, rowStartedAt: row.started_at,
      pausedAt: row.ended_at ?? row.state_changed_at, connection: continuation.priorConnection, unknown: true }
    let decided: CoveredResumeDecision
    // The callback decides on exactly this row; no other read stands in for it.
    try { decided = await input.resume(row, continuation, ready) }
    catch (error) {
      if (error instanceof DeliveryBudgetWait || error instanceof OwnRowSettleCancelled) {
        // The pending call (possibly the ordinary fallback) did not run.
        // Keep its kind and the accepted pause, without inventing uncertainty.
        if (continuation.resumeAttempt === resumeAttempt) {
          continuation.resumeAttempt = priorResumeAttempt
          continuation.replacementLaunch = priorReplacementLaunch
        }
        throw error
      }
      const cause = resumePreparationCauseOf(error)
      if (cause !== undefined) {
        // A newer request can share this run. Check the dispatched attempt
        // here and again when its caller takes the refusal after the await.
        const ownsAttempt = () => states.get(input.key) === current && !continuation.exhausted &&
          continuation.resumeAttempt === resumeAttempt && (input.resumeCallerCurrent ?? input.current)?.() !== false
        if (ownsAttempt()) input.onResumeRefused?.(() => {
          if (!ownsAttempt()) return undefined
          continuation.resumeAttempt = undefined
          continuation.resumePending = false
          return cause
        })
        return 'resume-refused'
      }
      if (input.current?.() === false) return 'deferred'
      // A definite create failure permits a later checked resume; the caller
      // handles definite no-transcript refusals. Other errors stay unknown.
      if (classifyAdError(error).errorClass === AD_ERROR_CLASS_LAUNCH_FAILURE || input.definiteResumeFailure?.(error)) continuation.resumeAttempt.unknown = false
      else continuation.resumeAttempt.reconcileBy = (input.now?.() ?? Date.now()) + COVERED_RECONNECT_RECONCILE_MS
      throw error
    }
    if (input.current?.() === false) return 'deferred'
    if (decided !== COVERED_RESUME_RESUMED) {
      // No resume was made, so none of this attempt can still be running.
      continuation.resumeAttempt = undefined
      if (decided === 'profile-skipped') return 'profile-skipped'
      // Deferred keeps the completed pause: a later run reads the row again.
      if (decided !== COVERED_RESUME_REPLACEMENT) return 'deferred'
      // The old session is not reconnected; its owner replaces the row.
      continuation.resumePending = false
      return COVERED_RESUME_REPLACEMENT
    }
    continuation.resumePending = false
    continuation.resumeAttempt = undefined
    return 'ok'
  }
  return Object.assign(run, {
    forget(key: string): void { states.delete(key) },
    clear(): void { states.clear() },
  })
}
