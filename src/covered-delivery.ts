import type { BusySendTiming } from './config.ts'
/** AD busy-send adapter (SRD t1.kii.kn). No pane reads or transcript receipts.
 * Uncertain custody permits bounded same-pair repeats, never a fresh send ID.
 * All AD calls use the engine's injected client, outage wrapper and budget.
 */
import type { GetResult, SendKeysParams, SendKeysResult } from 'agent-director'
import { createHash } from 'node:crypto'
import type { BusySendClient, BusyDeliveryResult, BusyDeliveryLookup, CantSendDetails } from './ad-busy-send-types.ts'
import type { DeliveryQueue, QueueItem, SubmittedRecord } from './delivery-queue.ts'
import { AD_ERROR_CLASS_LAUNCH_FAILURE, cantSendDetailsOf, classifyAdError, isAdErrorInstance, isInvalidFlagsError, notPausableCauseOf } from './ad-error-class.ts'
import { ErrSpawnNotPausable } from './agent-director-errors.ts'
import type { CoveredReconnectRun } from './delivery-lifecycle.ts'
import { COVERED_RECONNECT_RECONCILE_MS, NOT_NOW_RETRY_MS } from './delivery-constants.ts'
import { meetsAdFeatureVersion } from './ad-version-gate.ts'
import { renderPersonaRef } from './persona-identity.ts'
import { isLegacyInputCustodyReason, unresolvedInputBlocks } from './ad-input-custody.ts'
import { OwnRowSettleCancelled } from './own-row-settle.ts'
import { CONFLICT_NOTICE_HUMAN_ONLY_LINE } from './conflict-latch.ts'

/** Conditional pause additionally requires the matching client and binary. */
export const COVERED_RECONNECT_ONLY_IF_WAITING = true
export const COVERED_RECONNECT_MIN_VERSION = '0.19.0'
export const COVERED_ROUTE_RECONNECT_LOG = 'route_unavailable: requesting conditional covered reconnect'
export function supportsCoveredReconnect(client: BusySendClient & { binaryVersion?: string }): boolean {
  return typeof client.getDelivery === 'function' && meetsAdFeatureVersion(client.binaryVersion, COVERED_RECONNECT_MIN_VERSION)
}
export const COVERED_DELIVERY_POLL_MS = 1000
export const COVERED_DELIVERY_RETRY_MS = 60000
export const COVERED_UNKNOWN_REPEAT_LIMIT = 5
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
  return `:warning: Persona ${ref} is not connected. Restart the persona to reconnect it. Queued messages are kept until it is connected again.`
}
export function buildCoveredRecoveryUnconfirmedNotice(persona: { key: string; name?: string }): string {
  const ref = persona.name === undefined ? `persona=${persona.key}` : renderPersonaRef(persona.name, persona.key)
  return `:warning: Recovery for persona ${ref} is unconfirmed. CSCB has stopped automatic reconnect attempts for this conversation. Queued messages keep their delivery status. Check server.log before restarting the persona.`
}
export function buildCoveredDeliveryBlockedNotice(persona: { key: string; name?: string }, legacyTs?: string): string {
  const ref = persona.name === undefined ? `persona=${persona.key}` : renderPersonaRef(persona.name, persona.key)
  if (legacyTs) return `:warning: Delivery to persona ${ref} is blocked by unresolved legacy input at Slack ts ${legacyTs}. CSCB has kept the queued message and will not resend it automatically. The operator must check the bot terminal and any leftover draft. See the held-legacy entry in docs/troubleshooting.md for recovery. ${CONFLICT_NOTICE_HUMAN_ONLY_LINE}`
  return `:warning: Delivery to persona ${ref} is blocked or its hand-over is unconfirmed. CSCB has kept the queued message and will not resend it automatically. Check server.log before recovering the persona.`
}
export function buildCoveredLegacyHeldLog(item: QueueItem): string {
  return `unresolved legacy input: covered delivery held for operator review seq=${item.accepted.seq} ts=${item.accepted.ts}`
}

/** Completed parts and definitely refused attempts no longer hold custody. */
export function hasUnresolvedCoveredCustody(item: QueueItem): boolean {
  const refused = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
  const delivered = new Set(item.records.flatMap(r => r.kind === 'delivered' ? [r.part] : []))
  return item.records.some(r => (r.kind === 'submission-blocked' && !isLegacyInputCustodyReason(r.reason)) || (r.kind === 'submitted' && !refused.has(r.attempt) && !delivered.has(r.part)))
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
  /** Latest non-final AD wait for this target's current submission, reporting only. */
  adWait(key: string, item: QueueItem, part: number): string | undefined
  forget(key: string): void
}

function checkDeliveryCurrent(input: Pick<CoveredDeliveryStep, 'current'>): void {
  if (input.current?.() === false) throw new OwnRowSettleCancelled()
}

/** Timing is needed only when issuing input, never when reconciling custody. */
function coveredSendMode(input: CoveredDeliveryStep): 'wait_turn' | 'steer_turn' {
  const timing = typeof input.busySendTiming === 'function' ? input.busySendTiming() : input.busySendTiming
  return timing === 'after_turn' ? 'wait_turn' : 'steer_turn'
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
export function createCoveredDelivery(deps: {
  queue: DeliveryQueue; now(): number
  log(key: string, reason: string): void
  info?(key: string, message: string): void
  notify?(key: string, reason: string, legacyTs?: string, seq?: number): void
}): CoveredDelivery {
  const after = new Map<string, number>(), logged = new Set<string>(), retrySteps = new Map<string, number>(), heads = new Map<string, string>()
  const unknownRepeats = new Map<string, Map<string, number>>(), notified = new Set<string>()
  const waits = new Map<string, { itemId: string; part: number; pair: string; reason: string }>()
  const pairId = (submitted: SubmittedRecord) => JSON.stringify([submitted.caller_uuid, submitted.delivery_request_id])
  const noticeId = (input: Pick<CoveredDeliveryStep, 'key'>, submitted: SubmittedRecord) => `${input.key}/${pairId(submitted)}`
  function submittedFor(item: QueueItem, part: number, refusedAttempts = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))): SubmittedRecord | undefined {
    return item.records.filter((r): r is SubmittedRecord => r.kind === 'submitted' && r.part === part && !refusedAttempts.has(r.attempt) && !item.records.some(done => done.kind === 'delivered' && done.part === r.part)).at(-1)
  }
  function clearHead(key: string): void {
    waits.delete(key)
    for (const ids of [logged, notified]) for (const id of ids) if (id.startsWith(`${key}/`)) ids.delete(id)
  }
  function notifyOnce(input: Pick<CoveredDeliveryStep, 'key' | 'item'>, submitted: SubmittedRecord, reason: string): void {
    const id = noticeId(input, submitted)
    if (notified.has(id)) return
    notified.add(id)
    deps.notify?.(input.key, reason, undefined, input.item.accepted.seq)
  }
  function log(key: string, identity: string, reason: string, level: 'error' | 'info' = 'error'): boolean {
    const id = `${key}/${identity}/${reason}`
    if (logged.has(id)) return false
    logged.add(id)
    if (level === 'info') deps.info?.(key, reason)
    else deps.log(key, reason)
    return true
  }
  function setHead(input: Pick<CoveredDeliveryStep, 'key' | 'item'>): void {
    const { key, item } = input, headId = queueItemId(item)
    if (heads.get(key) !== headId) { clearHead(key); heads.set(key, headId); retrySteps.delete(key); unknownRepeats.set(key, new Map()) }
  }
  function legacyHeld(input: Pick<CoveredDeliveryStep, 'item' | 'part'>, row: GetResult): boolean {
    const { item, part } = input
    const refused = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
    const blocks = new Set(item.records.flatMap(r => r.kind === 'submission-blocked' && isLegacyInputCustodyReason(r.reason) ? [r.attempt] : []))
    return item.unknownSend || item.records.some(r => r.kind === 'sent' && !refused.has(r.attempt) &&
      (!('part' in r) || r.part === part) && ('unknown_outcome' in r || !r.session_id ||
        !row.session_id || r.session_id === row.session_id || blocks.has(r.attempt)))
  }
  function reportLegacyHold(input: CoveredLegacyObservation): boolean {
    checkDeliveryCurrent(input)
    // Saved covered custody always reconciles its pair before legacy history.
    if (!isCoveredRow(input.row)) return false
    setHead(input)
    if (submittedFor(input.item, input.part) || !legacyHeld(input, input.row)) return false
    holdLegacy(input)
    return true
  }
  function holdLegacy(input: CoveredLegacyObservation): CoveredDeliveryAction {
    checkDeliveryCurrent(input)
    const reason = buildCoveredLegacyHeldLog(input.item)
    log(input.key, queueItemId(input.item), reason)
    const id = `${input.key}/legacy`
    if (!notified.has(id)) { notified.add(id); deps.notify?.(input.key, reason, input.item.accepted.ts, input.item.accepted.seq) }
    return 'blocked'
  }
  function reportDurableHold(input: Pick<CoveredDeliveryStep, 'key' | 'item' | 'current'> & { row?: GetResult }): boolean {
    checkDeliveryCurrent(input)
    const { item } = input
    const block = item.records.find(r => r.kind === 'submission-blocked' && !isLegacyInputCustodyReason(r.reason))
    if (!block || block.kind !== 'submission-blocked') return false
    // A legacy send needs the fresh row's session test and its own notice first.
    const refused = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
    const delivered = new Set(item.records.flatMap(r => r.kind === 'delivered' ? [r.part] : []))
    const legacy = item.records.some(r => r.kind === 'sent' && !refused.has(r.attempt) && (!('part' in r) || !delivered.has(r.part)))
    if (legacy && (!input.row || legacyHeld({ item, part: 1 }, input.row))) return false
    setHead(input)
    const submitted = item.records.find((r): r is SubmittedRecord => r.kind === 'submitted' && r.attempt === block.attempt)
    if (submitted) notifyOnce(input, submitted, block.reason)
    else {
      const id = `${input.key}/block/${queueItemId(item)}/${block.attempt}`
      if (!notified.has(id)) { notified.add(id); deps.notify?.(input.key, block.reason, undefined, item.accepted.seq) }
    }
    return true
  }
  async function blocked(input: CoveredDeliveryStep, submitted: SubmittedRecord, reason: string): Promise<CoveredDeliveryAction> {
    checkDeliveryCurrent(input)
    log(input.key, submitted.delivery_request_id, reason)
    await deps.queue.append(input.key, { v: 1, kind: 'submission-blocked', seq: submitted.seq, attempt: submitted.attempt, at: deps.now(), reason }, input.current)
    checkDeliveryCurrent(input)
    notifyOnce(input, submitted, reason)
    return 'blocked'
  }
  async function refused(input: CoveredDeliveryStep, submitted: SubmittedRecord): Promise<void> {
    checkDeliveryCurrent(input)
    await deps.queue.append(input.key, { v: 1, kind: 'refused', seq: submitted.seq, attempt: submitted.attempt, at: deps.now() }, input.current)
    checkDeliveryCurrent(input)
  }
  async function result(input: CoveredDeliveryStep, submitted: SubmittedRecord, r: BusyDeliveryResult): Promise<CoveredDeliveryAction> {
    checkDeliveryCurrent(input)
    const handover = r.class === 'sent_unconfirmed' && ['handed_over_not_proven', 'wait_turn_raced'].includes(r.reason)
    if (r.final && (r.class === 'delivered_confirmed' || handover)) {
      if (r.reason === 'wait_turn_raced') log(input.key, submitted.delivery_request_id, 'wait_turn_raced: AD completed the hand-over with its documented turn-boundary race', 'info')
      await deps.queue.append(input.key, { v: 1, kind: 'delivered', seq: submitted.seq, part: submitted.part, at: deps.now(), receipt: { path: 'agent-director:get-delivery', uuid: submitted.delivery_request_id }, ad: { launch_token: r.launch_token, session_id: r.session_id ?? submitted.session_id, evidence_kind: r.evidence_kind ?? null } }, input.current)
      checkDeliveryCurrent(input)
      input.delivered()
      return 'delivered'
    }
    if (r.class === 'not_started' && r.final && r.resend_safe && r.retry_with === 'new_id') {
      await refused(input, submitted)
      checkDeliveryCurrent(input)
      after.set(input.key, deps.now() + COVERED_DELIVERY_RETRY_MS)
      return 'waiting'
    }
    if (r.final) return blocked(input, submitted, `final-${r.class}`)
    log(input.key, pairId(submitted), buildCoveredDeliveryHeldLog(submitted.delivery_request_id, r), 'info')
    const reason = r.wait?.reason ?? r.reason
    const itemId = queueItemId(input.item)
    // An in-flight AD answer must not restore reporting facts after forget.
    if (heads.get(input.key) === itemId) waits.set(input.key, { itemId, part: submitted.part, pair: pairId(submitted), reason })
    if (reason === 'route_unavailable') {
      log(input.key, submitted.delivery_request_id, COVERED_ROUTE_RECONNECT_LOG, 'info')
      input.requestReconnect?.(JSON.stringify([submitted.caller_uuid, submitted.delivery_request_id]), submitted.session_id)
    }
    // Row reads, performed by the engine on every tick, alone drive recovery.
    // launch_ended is a reason to read the row, never proof of agent death.
    return 'waiting'
  }
  function holdUnknown(input: CoveredDeliveryStep, submitted: SubmittedRecord, reason?: string): CoveredDeliveryAction {
    checkDeliveryCurrent(input)
    after.set(input.key, deps.now() + COVERED_DELIVERY_RETRY_MS)
    if (reason !== undefined) {
      unknownRepeats.get(input.key)!.set(pairId(submitted), COVERED_UNKNOWN_REPEAT_LIMIT)
      if (!notified.has(noticeId(input, submitted))) {
        log(input.key, submitted.delivery_request_id, reason)
        notifyOnce(input, submitted, reason)
      }
    }
    return 'waiting'
  }
  async function repeatUnknown(input: CoveredDeliveryStep, submitted: SubmittedRecord): Promise<CoveredDeliveryAction> {
    const { key } = input
    const pair = pairId(submitted)
    const counts = unknownRepeats.get(key)!
    const count = counts.get(pair) ?? 0
    if (count >= COVERED_UNKNOWN_REPEAT_LIMIT) return holdUnknown(input, submitted, buildCoveredUnknownRepeatLimitLog(submitted.delivery_request_id))
    const delay = NOT_NOW_RETRY_MS[Math.min(count, NOT_NOW_RETRY_MS.length - 1)]!
    let dispatched = false
    try {
      const answer = await input.call('send-keys', c => {
        const send_mode = coveredSendMode(input)
        dispatched = true
        counts.set(pair, count + 1)
        log(key, submitted.delivery_request_id, buildCoveredUnknownRepeatLog(submitted.delivery_request_id, count + 1), 'info')
        return c.sendKeys({ instance_id: submitted.instance_id,
          text: input.item.fixed!.parts[submitted.part - 1]!, send_mode, confirmed_delivery: true,
          caller_uuid: submitted.caller_uuid, delivery_request_id: submitted.delivery_request_id })
      })
      checkDeliveryCurrent(input)
      const r = deliveryResult(answer)
      after.set(key, deps.now() + (r ? COVERED_DELIVERY_POLL_MS : delay))
      return r ? result(input, submitted, r) : 'waiting'
    } catch (error) {
      checkDeliveryCurrent(input)
      if (!dispatched) throw error
      after.set(key, deps.now() + delay)
      if (isInvalidFlagsError(error)) return blocked(input, submitted, 'CSCB bug: malformed covered send-keys; automatic retry disabled')
      const details = cantSendDetailsOf(error)
      if (!details) throw error // The original may still commit; retain its custody and backoff.
      if (!details.resend_safe || !['held_count', 'held_bytes', 'agent_not_covered'].includes(details.reason)) return blocked(input, submitted, `cant_send:${details.reason}`)
      log(key, submitted.delivery_request_id, buildCoveredRepeatRefusalLog(submitted.delivery_request_id, details.reason))
      // A refused repeat cannot retire the original, mint a new ID or authorize legacy keys.
      return 'waiting'
    }
  }
  return {
    reportLegacyHold,
    reportDurableHold,
    async step(input) {
      checkDeliveryCurrent(input)
      const { key, item, part, row } = input
      const headId = queueItemId(item)
      setHead(input)
      if (reportLegacyHold(input)) return 'blocked'
      if (item.records.some(r => r.kind === 'submission-blocked' && !isLegacyInputCustodyReason(r.reason))) { reportDurableHold(input); waits.delete(key); return 'blocked' }
      const refusedAttempts = new Set(item.records.flatMap(r => r.kind === 'refused' ? [r.attempt] : []))
      const submitted = submittedFor(item, part, refusedAttempts)
      if (!submitted && !isCoveredRow(row) && unresolvedInputBlocks(item).length) { waits.delete(key); return 'blocked' }
      const prior = waits.get(key)
      if (prior && (prior.part !== part || !submitted || prior.pair !== pairId(submitted))) waits.delete(key)
      if (!submitted && !isCoveredRow(row)) return hasUnresolvedCoveredCustody(item) ? 'blocked' : 'legacy'
      if ((after.get(key) ?? 0) > deps.now()) return 'waiting'
      // Preserve the wait between polls, but never reuse it after an unknown,
      // refused or final answer. Only a new non-final Result can replace it.
      waits.delete(key)
      after.set(key, deps.now() + COVERED_DELIVERY_POLL_MS)
      const client = await input.client()
      checkDeliveryCurrent(input)
      if (typeof client.getDelivery !== 'function') {
        const reason = 'CSCB compatibility bug: covered delivery requires AD E2 client getDelivery; install the matching client'
        if (submitted) holdUnknown(input, submitted, reason)
        else if (log(key, headId, reason)) deps.notify?.(key, 'matching AD client required', undefined, item.accepted.seq)
        return 'blocked'
      }
      if (submitted) {
        // Look up first, including after a crash between intent and send-keys.
        // Unknown permits only bounded repeats of the identical pair and bytes.
        let lookup: BusyDeliveryLookup
        try {
          lookup = await input.call('get-delivery', c => c.getDelivery!({ caller_uuid: submitted.caller_uuid, delivery_request_id: submitted.delivery_request_id }))
          checkDeliveryCurrent(input)
        } catch (error) {
          checkDeliveryCurrent(input)
          if (isInvalidFlagsError(error)) return blocked(input, submitted, 'CSCB bug: malformed covered get-delivery')
          throw error
        }
        const r = deliveryResult(lookup.result)
        if (lookup.lookup === 'found' && r) return result(input, submitted, r)
        if (lookup.lookup === 'unknown') {
          if ((unknownRepeats.get(key)!.get(pairId(submitted)) ?? 0) >= COVERED_UNKNOWN_REPEAT_LIMIT) return holdUnknown(input, submitted, buildCoveredUnknownRepeatLimitLog(submitted.delivery_request_id))
          const noRepeat = 'lookup-unknown: outcome unknown; automatic resend forbidden'
          if (!item.fixed || !isCoveredRow(row)) return holdUnknown(input, submitted, noRepeat)
          if (!input.ready()) return holdUnknown(input, submitted)
          let fresh: GetResult | undefined
          try { fresh = await input.readRow() }
          catch { return holdUnknown(input, submitted) } // The read/outage owner reports its failure.
          if (!fresh) return holdUnknown(input, submitted)
          if (!isCoveredRow(fresh)) return holdUnknown(input, submitted, noRepeat)
          if (!input.ready()) return holdUnknown(input, submitted)
          return repeatUnknown(input, submitted)
        }
        if (log(key, submitted.delivery_request_id, `lookup-${lookup.lookup}: outcome unknown; automatic resend forbidden`)) deps.notify?.(key, 'delivery lookup is unknown; automatic resend forbidden', undefined, item.accepted.seq)
        after.set(key, deps.now() + COVERED_DELIVERY_RETRY_MS)
        return 'waiting'
      }
      if (!item.fixed || !input.ready()) return 'waiting'
      const fresh = await input.readRow()
      if (!fresh || !input.ready()) return 'waiting'
      if (!isCoveredRow(fresh)) return 'legacy'
      // The initial row can already hold legacy input. Recheck the intent's
      // destination after awaits before releasing it into a covered send.
      if (legacyHeld(input, fresh)) return holdLegacy(input)
      // AD owns conversation custody across pause/resume. A waiting/working row has
      // no launch identity; only a handed-over Result supplies launch_token.
      const caller = deps.queue.callerUuid?.()
      if (!caller) { log(key, headId, 'covered delivery held: durable caller UUID unavailable'); return 'blocked' }
      const attempt = item.nextAttempt
      const earlier = item.records.some(r => r.kind === 'submitted' && r.part === part)
      const id = `cscb/${key}/${queueItemId(item)}/${part}${earlier ? `/retry-${attempt}` : ''}`
      const intent: SubmittedRecord = { v: 1, kind: 'submitted', seq: item.accepted.seq, attempt, part, at: deps.now(), caller_uuid: caller, delivery_request_id: id, instance_id: fresh.instance_id, session_id: fresh.session_id }
      await deps.queue.append(key, intent, input.current)
      checkDeliveryCurrent(input)
      // This live caller can prove it has not invoked send-keys yet. Retire
      // that intent if a guard/read/budget refuses before dispatch. A crash
      // here instead leaves the durable intent for lookup/same-pair recovery.
      if (!input.ready()) { await refused(input, intent); return 'waiting' }
      let beforeSend: GetResult | undefined
      try { beforeSend = await input.readRow() }
      catch (error) { await refused(input, intent); throw error }
      if (!beforeSend || !input.ready() || !isCoveredRow(beforeSend)) {
        await refused(input, intent); return 'waiting'
      }
      // A switch back to the legacy conversation after journalling still
      // cannot receive this fresh send. This live caller has sent no keys.
      if (legacyHeld(input, beforeSend)) { await refused(input, intent); return holdLegacy(input) }
      let dispatched = false
      try {
        const answer = await input.call('send-keys', c => {
          const send_mode = coveredSendMode(input)
          dispatched = true
          return c.sendKeys({ instance_id: intent.instance_id, text: item.fixed!.parts[part - 1]!, send_mode, confirmed_delivery: true, caller_uuid: caller, delivery_request_id: id })
        })
        checkDeliveryCurrent(input)
        retrySteps.delete(key)
        const r = deliveryResult(answer)
        return r ? result(input, intent, r) : 'waiting'
      } catch (error) {
        checkDeliveryCurrent(input)
        if (!dispatched) { await refused(input, intent); throw error }
        if (isInvalidFlagsError(error)) return blocked(input, intent, 'CSCB bug: malformed covered send-keys; automatic retry disabled')
        const details = cantSendDetailsOf(error)
        if (!details) throw error // uncertain submission: next step looks up first
        const action = cantSendAction(details)
        if (action === 'blocked') return blocked(input, intent, `cant_send:${details.reason}`)
        if (action === 'reread') {
          await refused(input, intent)
          checkDeliveryCurrent(input)
          const current = await input.readRow()
          checkDeliveryCurrent(input)
          if (!current || isCoveredRow(current)) {
            log(key, id, 'agent_not_covered: waiting for a fresh uncovered row before fallback')
            after.set(key, deps.now() + COVERED_DELIVERY_RETRY_MS)
            return 'waiting'
          }
          return 'legacy'
        }
        await refused(input, intent)
        checkDeliveryCurrent(input)
        const step = retrySteps.get(key) ?? 0
        retrySteps.set(key, step + 1)
        after.set(key, deps.now() + NOT_NOW_RETRY_MS[Math.min(step, NOT_NOW_RETRY_MS.length - 1)]!)
        return 'waiting'
      }
    },
    adWait(key, item, part) {
      const wait = waits.get(key)
      if (!wait || wait.itemId !== queueItemId(item) || wait.part !== part) return undefined
      const submitted = submittedFor(item, part)
      return submitted && wait.pair === pairId(submitted) ? wait.reason : undefined
    },
    forget(key) { after.delete(key); retrySteps.delete(key); unknownRepeats.delete(key); heads.delete(key); clearHead(key) },
  }
}

export type CoveredReconnectAction = 'legacy' | 'ok' | 'deferred' | 'restart-required'
/** Session IDs guard conversation changes, not launches. A fresh finished
 * row permits resume; an unknown resume requires replacement-launch evidence.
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
    pause(): Promise<unknown>; resume(): Promise<unknown>; ready(): boolean
    /** The initiating operation's lifetime, independent of a newer route request. */
    current?(): boolean
    onPauseRefused?(cause: string): void
    onPauseAccepted?(): void
    log(reason: string): void; notify(text: string): void
  }): Promise<CoveredReconnectAction> => {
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
    if (!row || row.session_id !== session || !ready()) return 'deferred'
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
      continuation.priorConnection = input.connection?.()
      try {
        await input.pause()
        if (!ready()) return 'deferred'
        input.onPauseAccepted?.()
        continuation.resumePending = true
      }
      catch (error) {
        if (!ready()) return 'deferred'
        if (isInvalidFlagsError(error)) { current.disabled = true; input.log('CSCB bug: malformed covered pause; retry disabled'); return announce() }
        const cause = notPausableCauseOf(error)
        if (isAdErrorInstance(error, ErrSpawnNotPausable)) input.onPauseRefused?.(cause ?? 'unknown')
        if (cause === 'not_waiting' || cause === 'turn_pending') return 'deferred'
        if (!cause) throw error
        row = await input.readRow()
        if (!row || !ready()) return 'deferred'
        if (cause === 'agent_not_covered') return !isCoveredRow(row) ? 'legacy' : announce()
        // pause_in_progress/pause_uncertain/exit_uncertain: only the row can prove completion.
        if (row.session_id !== session || !['ended', 'missing'].includes(row.state)) return 'deferred'
        input.onPauseAccepted?.()
        continuation.resumePending = true
      }
    }
    row = await input.readRow()
    if (!row || !ready() || row.session_id !== session || !['ended', 'missing'].includes(row.state)) return 'deferred'
    continuation.replacementLaunch = undefined
    continuation.resumeAttempt = { instance: row.instance_id, rowStartedAt: row.started_at,
      pausedAt: row.ended_at ?? row.state_changed_at, connection: continuation.priorConnection, unknown: true }
    try { await input.resume() }
    catch (error) {
      if (input.current?.() === false) return 'deferred'
      // A definite create failure permits a later checked resume; the caller
      // handles definite no-transcript refusals. Other errors stay unknown.
      if (classifyAdError(error).errorClass === AD_ERROR_CLASS_LAUNCH_FAILURE || input.definiteResumeFailure?.(error)) continuation.resumeAttempt.unknown = false
      else continuation.resumeAttempt.reconcileBy = (input.now?.() ?? Date.now()) + COVERED_RECONNECT_RECONCILE_MS
      throw error
    }
    if (input.current?.() === false) return 'deferred'
    continuation.resumePending = false
    continuation.resumeAttempt = undefined
    return 'ok'
  }
  return Object.assign(run, {
    forget(key: string): void { states.delete(key) },
    clear(): void { states.clear() },
  })
}
