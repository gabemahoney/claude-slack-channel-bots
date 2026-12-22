/** Delivery reporting consumes durable facts and never authorizes keys. */
import { createQueueItemReader, watchQueueItems, isClosedOnlyByDelivery, isDeliveryStallItem, isOpenItem, itemOpenedAt, slackKeyString, type SlackKey, type QueueEvent, type QueueItem, type DeliveryQueue, type AcceptedRecord } from './delivery-queue.ts'
import type { PersonaNoticeOptions, PostedPersonaNotice } from './persona-notifier.ts'
import type { PersonaStatusListener } from './persona-connections.ts'
import { AD_ERROR_CLASSES, type DeliveryStallErrorClass } from './ad-error-class.ts'
import { buildMessageAbandonedLine } from './persona-diagnostics.ts'
import { correctPostedNotice, type OriginalConversationPoster, type NoticeCorrectionOutcome } from './notice-correction.ts'
import type { DeliveryEngineEvent, DeliveryReason, DeliveryStatus, DeliveryStallDetail, CoveredDeliveryStatus } from './delivery-engine.ts'
import type { PersonaEpisodes } from './persona-episodes.ts'
import { buildAdInputOutcomeLine, buildAdDeliveryRefusalLine } from './ad-input-notices.ts'
import { CONFLICT_NOTICE_HUMAN_ONLY_LINE } from './conflict-latch.ts'
import { DELIVERY_ROW_POLL_MS, DELIVERY_STUCK_AFTER_MS } from './delivery-constants.ts'
import { escapeSlackControlCharacters } from './slack-text-escape.ts'
import { redactSlackLogText } from './slack-log-redaction.ts'
import { personaKey, renderPersonaRef } from './persona-identity.ts'
import { runOutsideAttempts } from './unavailable-retry.ts'
import { armNeverEarlyWait } from './ad-settings.ts'
import { DEFAULT_MESSAGES_WAITING_GRACE_PERIOD } from './config.ts'
import { MESSAGE_NOT_SAVED, MESSAGE_RECEIVED, MESSAGE_DELIVERED, MESSAGE_RETYPED, MESSAGE_NOT_TAKEN_IN, MESSAGE_PARTIAL_RECEIPT, DELIVERY_STUCK, QUEUE_RECORD_UNREADABLE, QUEUE_UNWRITABLE, QUEUE_KEPT, deliveryIdentity, buildDeliveryDiagnostic, queueErrorCode, type DeliveryDiagnosticClass } from './persona-diagnostics.ts'

export { DELIVERY_DIAGNOSTIC_CLASSES, MESSAGE_NOT_SAVED, MESSAGE_RECEIVED, MESSAGE_DELIVERED, MESSAGE_RETYPED, MESSAGE_NOT_TAKEN_IN, MESSAGE_PARTIAL_RECEIPT, DELIVERY_STUCK, MESSAGES_WAITING, QUEUE_RECORD_UNREADABLE, QUEUE_UNWRITABLE, QUEUE_KEPT, SYSTEM_PROMPT_UNWRITABLE, deliveryIdentity, buildDeliveryDiagnostic, queueErrorCode } from './persona-diagnostics.ts'
const safe = (text: string): string => redactSlackLogText(text).replace(/[\r\n]/g, ' ')
const slack = (text: string): string => escapeSlackControlCharacters(safe(text))
export function deliveryAge(ageMs: number): string {
  const seconds = Math.max(0, Math.floor(ageMs / 1000))
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
}
/** Strictly more than fifteen minutes, sampled by existing delivery polls. */
export const HANDOVER_HOLD_ALERT_AFTER_MS = 15 * 60_000
export function buildHandoverHoldNotice(persona: string, ageMs: number, count: number): string {
  // The derived key is also a CLI target and needs no shell escaping.
  const restart = `claude-slack-channel-bots clean_restart ${personaKey(persona)}`
  return `:warning: *Handover held* — ${escapeSlackControlCharacters(renderPersonaRef(persona))} has been held by agent-director for ${deliveryAge(ageMs)}; ${count} message(s) are held. End this persona's Launch with \`${restart}\`, or use agent-director pause then resume for this persona. ${CONFLICT_NOTICE_HUMAN_ONLY_LINE}`
}
export function buildHandoverHoldClearedNotice(persona: string): string {
  return `:white_check_mark: *Handover hold cleared* — ${escapeSlackControlCharacters(persona)} is no longer held for handover.`
}
/** The one permitted dispatch excerpt, at first actual Slack typing. */
export function buildDeliveryDispatchLine(persona: string, accepted: AcceptedRecord): string {
  return `[slack] dispatch: persona=${safe(persona)} ${deliveryIdentity(accepted)} text=${JSON.stringify(safe(accepted.text.slice(0, 80)))}`
}
export function buildMessageNotSavedNotice(persona: string, sender: string): string {
  return `:warning: *Message not saved* — a message from ${slack(sender)} for ${slack(persona)} could not be saved. Slack will send it again a few times; it is delivered if one copy is saved, otherwise it is lost and should be sent again. Further messages to this persona may fail the same way until storing works; server.log counts them. Check the server's disk.`
}
export function buildMessageSavedAfterRetryNotice(persona: string, sender: string): string {
  return `:white_check_mark: *Message saved after retry* — the message from ${slack(sender)} for ${slack(persona)} was saved after a retry. No resend is needed.`
}
export function buildMessageAbandonedNotice(persona: string, sender: string, mayStillArrive = false): string {
  if (mayStillArrive) return `:warning: *Message not delivered* — CSCB stopped delivering the message from ${slack(sender)} for ${escapeSlackControlCharacters(persona)}; its text is kept. It may still arrive because agent-director may already hold it.`
  return `:warning: *Message not delivered* — the message from ${slack(sender)} for ${escapeSlackControlCharacters(persona)} was not delivered. An operator stopped its delivery; its text is kept.`
}
export function buildStorageNoticeRecoveryLine(persona: string, identity: SlackKey, operation: 'edit' | 'correction', result: NoticeCorrectionOutcome): string {
  return buildDeliveryDiagnostic(MESSAGE_NOT_SAVED, persona,
    `chat_id=${JSON.stringify(safe(identity.chat_id))} ts=${JSON.stringify(safe(identity.ts))} edited_ts=${JSON.stringify(identity.edited_ts === undefined ? null : safe(identity.edited_ts))}`,
    `recovery=${operation} outcome=${result.outcome}${result.outcome === 'failed' || result.outcome === 'unknown' ? ` reason=${safe(result.reason)}` : ''}`)
}
export type DeliveryStuckReason = 'relay-off' | 'mcp' | 'refused' | 'transcript' | 'queue-unwritable' | 'not-taken-in' | 'dialog-hold' | 'relay-fallen-back' | 'relay-held' | 'covered-held' | 'stalled'
export const DELIVERY_RELAY_FALLEN_BACK_REMEDY = 'agent-director holds input because a permission relay fell back without an answer recorded through agent-director. CSCB has kept the queued message and continues retrying with backoff. A human must inspect the request and answer it or record its outside answer through agent-director. See the Delivery stuck entry in docs/troubleshooting.md.'
export const DELIVERY_RELAY_HELD_REMEDY = 'agent-director holds input while a permission relay hook may still answer or deliver a recorded verdict. CSCB has kept the queued message and continues retrying with backoff. A human must check the matching permission request: answer it if undecided, or wait for delivery confirmation if a verdict is already recorded. If it falls back, follow the Delivery stuck entry in docs/troubleshooting.md.'
export type { DeliveryStallDetail } from './delivery-engine.ts'
export type DeliveryStallReason =
  | { kind: 'wait'; engine: DeliveryReason; adWait?: string; detail?: DeliveryStallDetail }
  | { kind: 'error'; errorClass: DeliveryStallErrorClass }
export interface DeliveryStallNoticeDetails { ts: string; stallMs: number; reason: DeliveryStallReason }
export type DeliveryHeadNoticeKind = 'covered-blocked' | 'held-legacy' | 'messages-waiting' | 'ad-delivery-unconfirmed' | 'message-not-taken-in' | 'order-break'
const COVERED_IDLE_WAITS = ['readiness_unknown', 'handover_in_progress', 'awaiting_proof', 'input_unresolved', 'earlier_message', 'route_unavailable']
const AD_STALL_WAITS = [...COVERED_IDLE_WAITS, 'turn_running', 'dialog', 'compaction', 'agent_starting', 'launch_ended']
const ENGINE_STALL_REASONS: readonly DeliveryReason[] = ['state', 'marker', 'mcp', 'relay-off', 'held', 'covered-held', 'dialog-hold', 'relay-fallen-back', 'relay-held', 'transcript-unreadable', 'queue-unwritable', 'not-now', 'receipt', 'backoff']
function safeAdStallWait(wait?: string): string { return wait === undefined ? 'none' : AD_STALL_WAITS.includes(wait) ? wait : 'unknown' }
export function renderDeliveryStallReason(reason: DeliveryStallReason): string {
  if (reason.kind === 'error') {
    const allowed: readonly string[] = [...AD_ERROR_CLASSES, 'TypeError', 'RangeError', 'Error']
    return `error=${allowed.includes(reason.errorClass) ? reason.errorClass : 'unknown-error'}`
  }
  const engine = ENGINE_STALL_REASONS.includes(reason.engine) ? reason.engine : 'state'
  const detail = ['prepare', 'receipt-only', 'gate', 'poll'].includes(reason.detail ?? '') ? ` (${reason.detail})` : ''
  return engine === 'covered-held' ? `${engine}; agent-director wait=${safeAdStallWait(reason.adWait)}` : `${engine}${detail}`
}
export function deliveryStuckRemedy(reason: DeliveryStuckReason, key: string, count: number, adWait?: string): string {
  const attach = `\`tmux attach -t =slack_bot_${key}\``
  switch (reason) {
    case 'relay-fallen-back': return DELIVERY_RELAY_FALLEN_BACK_REMEDY
    case 'relay-held': return DELIVERY_RELAY_HELD_REMEDY
    case 'relay-off': return `Its permission relay is off. Restart the persona's bot.`
    case 'mcp': return `It is not connected to this server over MCP. Type \`/mcp reconnect slack-channel-router\` in its terminal, or restart the persona's bot.`
    case 'refused': return `agent-director keeps refusing to type into it. Check its state with \`agent-director get --instance-id cscb_${key}\`.`
    case 'transcript': return `Its transcript can't be read, so CSCB can't confirm delivery and keeps offering the message. Check that the transcript exists and that the server's user can read it.`
    case 'queue-unwritable': return `CSCB can't write its queue file, so it types nothing more for this persona until it can. Check the server's disk.`
    case 'not-taken-in': return `It doesn't take the message in: CSCB has typed it ${count} times and keeps offering it. Attach with ${attach} to see why, or restart the persona's bot.`
    case 'dialog-hold': return `agent-director won't type into it until it can prove an answered permission prompt is gone. A Codex subagent's denied prompt stays held until the bot ends; from agent-director 0.18 a Claude subagent's clears when that subagent stops. Restart the persona's bot.`
    case 'covered-held': return `agent-director holds the message (wait=${slack(adWait ?? 'unknown')}) and the agent is idle; check \`agent-director get --instance-id cscb_${key}\` and agent-director's errors.log; restarting the persona's bot re-arms its wake.`
    case 'stalled': return 'CSCB has kept the queued message. See the Delivery stuck entry in docs/troubleshooting.md.'
  }
}
export function buildDeliveryStuckNotice(persona: string, key: string, count: number, ageMs: number, reason: DeliveryStuckReason, typedCount: number, partialReceipt = false, adWait?: string, details?: DeliveryStallNoticeDetails): string {
  // The caller chooses the idle remedy only from an authoritative waiting row.
  // The builder also fails safely when a structured reason cannot support it.
  if (details && reason === 'covered-held' && (details.reason.kind !== 'wait' || details.reason.engine !== 'covered-held' || !COVERED_IDLE_WAITS.includes(details.reason.adWait ?? ''))) reason = 'stalled'
  const head = details ? `Head Slack ts ${slack(details.ts)} has made no delivery progress for ${deliveryAge(details.stallMs)}. Reason: ${renderDeliveryStallReason(details.reason)}. ` : ''
  const remedyWait = details?.reason.kind === 'wait' ? safeAdStallWait(details.reason.adWait) : adWait
  return `:warning: *Delivery stuck* — ${count} message(s) for ${slack(persona)} are waiting; the oldest has waited ${deliveryAge(ageMs)}. ${head}${partialReceipt ? 'The text arrived cut off; the full message is still queued. ' : ''}${deliveryStuckRemedy(reason, key, typedCount, remedyWait)} ${CONFLICT_NOTICE_HUMAN_ONLY_LINE}`
}
export function buildMessageNotTakenInNotice(persona: string, sender: string, partialReceipt = false): string {
  return `:warning: *Message not taken in* — the message from ${slack(sender)} for ${slack(persona)} is still queued. ${partialReceipt ? 'The text arrived cut off; the full message is kept. ' : ''}CSCB keeps offering it (again at least every 15 minutes while it can type it) until the bot's transcript shows it. Later messages for this persona wait behind it. The bot may see it more than once.`
}
export const MESSAGES_WAITING_STATES = ['down', 'down at its restart limit', 'down with automatic restarts off', 'latched', 'held on invalid flags', 'held after a failed kill', 'waiting on an old life', 'waiting for its upgrade replacement'] as const
export type MessagesWaitingState = typeof MESSAGES_WAITING_STATES[number]
const IMMEDIATE_MESSAGES_WAITING_STATES: readonly MessagesWaitingState[] = ['latched', 'held on invalid flags', 'held after a failed kill']
export interface DeliveryReportState {
  up: boolean; latched?: boolean; invalidFlags?: boolean; killFailed?: boolean; oldLife?: boolean; upgrade?: boolean
  atRestartLimit?: boolean; restartsOff?: boolean; outage?: boolean; prompt?: boolean; launch?: boolean
}
export function messagesWaitingState(status: DeliveryStatus, state: DeliveryReportState): MessagesWaitingState | undefined {
  if (!state.up) return undefined
  if (state.latched || status.latched) return 'latched'
  if (state.invalidFlags) return 'held on invalid flags'
  if (state.killFailed) return 'held after a failed kill'
  if (state.oldLife) return 'waiting on an old life'
  if (state.upgrade) return 'waiting for its upgrade replacement'
  if (status.row !== 'ended' && status.row !== 'missing' && status.row !== 'absent') return undefined
  return state.atRestartLimit ? 'down at its restart limit' : state.restartsOff ? 'down with automatic restarts off' : 'down'
}
export function buildMessagesWaitingNotice(persona: string, count: number, ageMs: number, state: MessagesWaitingState): string {
  return `:warning: *Messages waiting* — ${count} message(s) for ${slack(persona)} are waiting; the oldest has waited ${deliveryAge(ageMs)}. The persona is ${state}. The messages are kept and delivered once the persona is up.`
}
export function buildQueueRecordUnreadableNotice(persona: string, count: number, path: string): string {
  return `:warning: *Queue record unreadable* — ${count} queued message(s) for ${slack(persona)} could not be read at start and will not be delivered. Their bytes are kept in \`${slack(path)}\`. Ask the senders to send them again.`
}
function stuckReason(reason: DeliveryReason, status?: DeliveryStatus): DeliveryStuckReason {
  if (reason === 'covered-held') return status?.row === 'waiting' && COVERED_IDLE_WAITS.includes(status.adWait ?? '') ? 'covered-held' : 'stalled'
  if (reason === 'transcript-unreadable') return 'transcript'
  if (reason === 'not-now') return 'refused'
  if ((reason === 'receipt' || reason === 'backoff') && (status?.retypeCount ?? 0) > 0) return 'not-taken-in'
  return ['relay-off', 'mcp', 'queue-unwritable', 'dialog-hold', 'relay-fallen-back', 'relay-held'].includes(reason) ? reason as DeliveryStuckReason : 'stalled'
}
export interface DeliveryReportingDeps {
  queue: DeliveryQueue; episodes: PersonaEpisodes
  postOriginalNotice: OriginalConversationPoster
  persona(key: string): { name: string; key: string } | undefined
  state(key: string): DeliveryReportState
  log(line: string): void
  notify(key: string, text: string, options?: PersonaNoticeOptions): void | Promise<unknown>
  /**
   * The queued acknowledgement stage, for a Slack item that is open or closed
   * only by delivery (not withdrawn, abandoned or still held); `finalReceipt`
   * is true when it is reported with the item's final receipt, before
   * `delivered`. Reporting reads no reaction value: the acknowledgement owner
   * decides whether a closed item still gets one.
   */
  queued?(key: string, item: QueueItem, finalReceipt?: boolean): void | Promise<void>
  delivered?(key: string, item: QueueItem): void | Promise<void>
  stuckAfterMs?: number
  messagesWaitingGracePeriod?: number
  /** Current local engine facts, with the same sequence semantics as waiting events; no I/O. */
  reportingStatus?(key: string): DeliveryStatus | undefined
  now?: () => number
}
export function createDeliveryReporting(deps: DeliveryReportingDeps) {
  // Corruption-only reporting needs neither queue enumeration nor timers.
  // Resolve the shared episode clock only when a Head actually needs it.
  const now = deps.now ?? (() => deps.episodes.clock.now())
  const clock = {
    setTimeout: (run: () => void, delayMs: number) => deps.episodes.clock.setTimeout(run, delayMs),
    clearTimeout: (timer: unknown) => deps.episodes.clock.clearTimeout(timer),
  }
  let stopped = false
  const forgotten = new Set<string>()
  interface WaitingNotice { seq: number; episode: number; startedAt: number; cancel?: () => void }
  const waitingNotices = new Map<string, WaitingNotice>()
  const waitingGraceMs = (deps.messagesWaitingGracePeriod ?? DEFAULT_MESSAGES_WAITING_GRACE_PERIOD) * 1000
  function cancelWaiting(key: string): void {
    const pending = waitingNotices.get(key)
    waitingNotices.delete(key); pending?.cancel?.()
  }
  function fireWaiting(key: string, owned: WaitingNotice): void {
    owned.cancel = undefined
    if (stopped || forgotten.has(key) || !deps.persona(key) || deps.episodes.isClosed() || waitingNotices.get(key) !== owned || deps.episodes.view(key, 'messages-waiting')?.episode !== owned.episode) return
    const fresh = deps.reportingStatus?.(key)
    if (fresh?.seq === owned.seq) observeWaiting(key, fresh)
    else if (fresh) move(key, fresh.seq)
  }
  function observeWaiting(key: string, status: DeliveryStatus): void {
    if (!waitingGraceMs) return // Zero retains the existing synchronous waiting-event path.
    move(key, status.seq)
    const pending = waitingNotices.get(key), item = deps.queue.item(key, status.seq)
    if (!item || !isOpenItem(item)) { if (pending?.seq === status.seq) cancelWaiting(key); return }
    const state = deps.state(key), waiting = messagesWaitingState(status, state)
    // Service eligibility and unknown/starting AD facts do not prove recovery.
    // Only a positively reported running bot without a qualifying hold resets
    // the pre-notice clock. Keep the posted episode's existing lifetime.
    if (!waiting) {
      if (state.up && ['waiting', 'working', 'ask_user', 'check_permission'].includes(status.row ?? '')) cancelWaiting(key)
      return
    }
    if (deps.episodes.begin(key, 'messages-waiting') === 'closed' || deps.episodes.hasPosted(key, 'messages-waiting')) return
    const episode = deps.episodes.view(key, 'messages-waiting')!
    let current = waitingNotices.get(key)
    if (!current) {
      current = { seq: status.seq, episode: episode.episode, startedAt: deps.episodes.clock.now() }
      waitingNotices.set(key, current)
      const owned = current
      deps.episodes.whenClosed(key, 'messages-waiting', () => { if (waitingNotices.get(key) === owned) cancelWaiting(key) })
    }
    const post = IMMEDIATE_MESSAGES_WAITING_STATES.includes(waiting) || deps.episodes.clock.now() - current.startedAt >= waitingGraceMs
    if (post) {
      cancelWaiting(key)
      const ageMs = Math.max(0, deps.episodes.clock.now() - itemOpenedAt(item))
      if (deps.episodes.post(key, 'messages-waiting', buildMessagesWaitingNotice(ref(key), deps.queue.openCount(key), ageMs, waiting))) noticePosted(key, status.seq, 'messages-waiting')
    } else if (!current.cancel) {
      const owned = current
      current.cancel = runOutsideAttempts(() => armNeverEarlyWait(deps.episodes.clock, owned.startedAt, waitingGraceMs, () => protect(() => fireWaiting(key, owned))))
    }
  }
  interface Stall {
    read: ReturnType<typeof createQueueItemReader>; initialized: boolean
    items: Map<number, QueueItem>; positions: number[]; delivered: Map<number, Set<number>>
    observations: Map<number, { reason: DeliveryStallReason; status?: DeliveryStatus }>
    head?: number; startedAt: number; notified: boolean; timer?: unknown
    abort: AbortController; unregister(): void; unwatch?: () => void
  }
  const stalls = new Map<string, Stall>()
  const alertedAtStartup = new Set<string>()
  const pendingFindings: QueueEvent[] = []
  let findingFlushPending = false
  const received = new Set<string>(), completed = new Set<string>(), failures = new Map<string, number>(), unwritable = new Set<string>(), heads = new Map<string, number>()
  const recoveredQueued = new Set<string>()
  const abandoned = new Set<string>()
  interface StorageWarning {
    slackKey: SlackKey; posting: boolean; ready: boolean; correcting: boolean
    post?: PostedPersonaNotice; abort: AbortController; dispose(): void; correct(): void
  }
  const storageWarnings = new Map<string, Set<StorageWarning>>()
  const originalPosts = new Map<string, Set<() => void>>()
  const ref = (key: string) => { const p = deps.persona(key); return p ? renderPersonaRef(p.name, key) : `key=${key}` }
  const protect = (run: () => unknown) => { try { const result = run(); if (result && typeof (result as Promise<unknown>).catch === 'function') void (result as Promise<unknown>).catch(() => {}) } catch { /* reporting cannot interrupt durability */ } }
  function log(kind: DeliveryDiagnosticClass, key: string, identity: string, detail = '') { protect(() => deps.log(buildDeliveryDiagnostic(kind, ref(key), identity, detail))) }
  function move(key: string, seq?: number) {
    if (heads.get(key) === seq) return
    heads.delete(key); if (seq !== undefined) heads.set(key, seq)
    cancelWaiting(key); deps.episodes.end(key, 'messages-waiting')
  }
  function endHandoverHold(key: string): void {
    if (deps.episodes.hasPosted(key, 'handover-hold')) {
      const name = deps.persona(key)?.name ?? key
      const text = buildHandoverHoldClearedNotice(name)
      runOutsideAttempts(() => {
        deps.episodes.post(key, 'handover-hold', text, 'cleared')
        deps.episodes.post(key, 'handover-hold', text, 'box-admin-cleared', { boxAdmin: true })
      })
    }
    deps.episodes.end(key, 'handover-hold')
  }
  function observeHandoverHold(key: string, status?: CoveredDeliveryStatus): void {
    // Missing facts (e.g. a read error) neither prove a clear nor raise an
    // alert. No reporting timer or additional AD read is introduced.
    if (!status) return
    if (status.covered === false || status.handoverInProgress === false || status.awaitingTurnStart === 0) {
      endHandoverHold(key)
      return
    }
    if (status.covered !== true || status.handoverInProgress !== true || !((status.awaitingTurnStart ?? 0) > 0)) return
    if (deps.episodes.begin(key, 'handover-hold') === 'closed') return
    const episode = deps.episodes.view(key, 'handover-hold')!
    const duration = deps.episodes.clock.now() - episode.startedAt
    if (duration <= HANDOVER_HOLD_ALERT_AFTER_MS || deps.episodes.hasPosted(key, 'handover-hold')) return
    const text = buildHandoverHoldNotice(deps.persona(key)?.name ?? key, duration, deps.queue.openCount(key))
    runOutsideAttempts(() => {
      deps.episodes.post(key, 'handover-hold', text)
      deps.episodes.post(key, 'handover-hold', text, 'box-admin', { boxAdmin: true })
    })
  }
  function resetStall(key: string, s: Stall, head: number | undefined, at: number): void {
    if (s.timer !== undefined) clock.clearTimeout(s.timer)
    s.timer = undefined
    s.abort.abort(); s.abort = new AbortController()
    s.head = head; s.startedAt = at; s.notified = false
    deps.episodes.end(key, 'delivery-stuck')
  }
  function refreshStall(key: string, s: Stall): QueueItem | undefined {
    const changed = s.read(), at = now()
    let progressAt: number | undefined
    if (changed.reset) { s.items.clear(); s.positions.length = 0 }
    for (const item of changed.items) {
      const seq = item.accepted.seq, seen = s.delivered.get(seq)
      const delivered = new Set<number>()
      for (const record of item.records) if (record.kind === 'delivered') {
        delivered.add(record.part)
        // `record.at` was chosen before the journal's fsync. Progress begins
        // only when that durable publication reaches this local observer.
        if (s.initialized && seen && !seen.has(record.part)) progressAt = at
      }
      s.delivered.set(seq, delivered)
      const included = isDeliveryStallItem(item)
      let lo = 0, hi = s.positions.length
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (s.positions[mid]! < seq) lo = mid + 1; else hi = mid }
      if (included) {
        if (s.positions[lo] !== seq) s.positions.splice(lo, 0, seq)
        s.items.set(seq, item)
      } else {
        if (s.positions[lo] === seq) s.positions.splice(lo, 1)
        s.items.delete(seq); s.observations.delete(seq)
        if (item.delivered || item.withdrawn || item.abandoned) s.delivered.delete(seq)
      }
    }
    s.initialized = true
    const head = s.items.get(s.positions[0]!)
    if (head?.accepted.seq !== s.head) resetStall(key, s, head?.accepted.seq, at)
    else if (progressAt !== undefined) resetStall(key, s, s.head, Math.max(s.startedAt, progressAt))
    return head
  }
  function enroll(key: string): Stall | undefined {
    if (stopped || deps.episodes.isClosed?.() || forgotten.has(key)) return
    if (!deps.persona(key)) { forgetStall(key); return }
    let s = stalls.get(key)
    if (!s) {
      s = { read: createQueueItemReader(deps.queue, key), initialized: false, items: new Map(), positions: [], delivered: new Map(), observations: new Map(), startedAt: now(), notified: false, abort: new AbortController(), unregister: () => {} }
      stalls.set(key, s)
      s.unregister = deps.episodes.whenForgotten(key, () => forgetStall(key))
      s.unwatch = watchQueueItems(deps.queue, key, () => protect(() => check(key)))
    }
    return s
  }
  function forgetStall(key: string): void {
    const s = stalls.get(key)
    if (!s) return
    stalls.delete(key)
    if (s.timer !== undefined) clock.clearTimeout(s.timer)
    s.abort.abort(); s.unregister(); s.unwatch?.()
    deps.episodes.end(key, 'delivery-stuck')
  }
  function armStall(key: string, s: Stall): void {
    if (s.timer !== undefined || s.head === undefined || stopped || s.notified && s.unwatch) return
    const remaining = (deps.stuckAfterMs ?? DELIVERY_STUCK_AFTER_MS) - (now() - s.startedAt)
    s.timer = clock.setTimeout(() => {
      s.timer = undefined
      protect(() => check(key))
    }, Math.max(1, s.unwatch ? remaining : Math.min(DELIVERY_ROW_POLL_MS, remaining > 0 ? remaining : DELIVERY_ROW_POLL_MS)))
  }
  function postStall(key: string, s: Stall, item: QueueItem): void {
    if (s.notified || now() - s.startedAt < (deps.stuckAfterMs ?? DELIVERY_STUCK_AFTER_MS)) return
    const observation = s.observations.get(item.accepted.seq), reason = observation?.reason ?? { kind: 'wait' as const, engine: 'state' as const }
    const status = observation?.status, ageMs = Math.max(0, now() - itemOpenedAt(item)), stallMs = Math.max(0, now() - s.startedAt)
    const remedy = reason.kind === 'error' ? 'stalled' : stuckReason(reason.engine, status)
    const details = { ts: item.accepted.ts, stallMs, reason }
    s.notified = true // Reserve before a re-entrant/held sink, never once per failed poll.
    const signal = s.abort.signal
    deps.episodes.begin(key, 'delivery-stuck')
    log(DELIVERY_STUCK, key, deliveryIdentity(item.accepted), `reason=${reason.kind === 'error' ? `error error_class=${reason.errorClass}` : reason.engine} age_ms=${ageMs}${reason.kind === 'wait' && reason.engine === 'covered-held' ? ` ad_wait=${safeAdStallWait(reason.adWait)}` : ''}`)
    deps.episodes.post(key, 'delivery-stuck', buildDeliveryStuckNotice(ref(key), key, deps.queue.openCount(key), ageMs, remedy, (status?.retypeCount ?? item.retypeCount) + 1, !!status?.partialReceipt, status?.adWait, details), undefined,
      { tracking: { signal, canPost: () => !signal.aborted && !stopped && stalls.get(key) === s && !!deps.persona(key), onPosted: () => {} } })
  }
  function check(key: string): void {
    const s = enroll(key)
    if (!s) return
    const pending = waitingNotices.get(key)
    if (pending) {
      const item = deps.queue.item(key, pending.seq)
      if (!item || !isOpenItem(item)) move(key)
    }
    // Queue emptiness, not absence of a Stall Head, clears the persona hold.
    if (deps.queue.openCount(key) === 0) endHandoverHold(key)
    const item = refreshStall(key, s)
    if (!item) {
      if (s.timer !== undefined) clock.clearTimeout(s.timer)
      s.timer = undefined
      return
    }
    postStall(key, s, item); armStall(key, s)
  }
  function noticePosted(key: string, seq: number, _kind: DeliveryHeadNoticeKind): void {
    const s = enroll(key)
    if (!s) return
    refreshStall(key, s)
    if (s.head === seq) {
      s.notified = true; s.abort.abort()
      if (s.timer !== undefined && s.unwatch) { clock.clearTimeout(s.timer); s.timer = undefined }
    }
    armStall(key, s)
  }
  function observeStall(key: string, seq: number, reason: DeliveryStallReason, status?: DeliveryStatus): void {
    const s = enroll(key)
    if (!s) return
    refreshStall(key, s)
    if (s.items.has(seq)) s.observations.set(seq, { reason, status })
    check(key)
  }
  /** `finalReceipt`: called from the item's final-delivery reporting, before its delivered stage. */
  function receivedItem(key: string, item: QueueItem, mode: 'live' | 'recovered' = 'live', finalReceipt = false): void {
    if (stopped) return
    forgotten.delete(key); check(key)
    if (item.abandoned || deps.queue.item(key, item.accepted.seq)?.abandoned) return
    // Reaction intake logs its own reaction-received line once, at a new
    // store; a Reaction Item gets no message-received line and no queued
    // acknowledgement reaction, from preparation, recovery or final delivery.
    if (item.accepted.source === 'reaction') return
    // Intake calls this after its aggregate ack decision. Recovery stays
    // detached, so a stuck Slack edit never holds acknowledgement/preparation.
    if (item.accepted.source === 'slack' && item.accepted.key) {
      for (const warning of storageWarnings.get(key) ?? []) {
        if (slackKeyString(warning.slackKey) !== slackKeyString(item.accepted.key)) continue
        warning.ready = true
        warning.correct()
      }
    }
    if (item.hold && item.hold.state !== 'released') return
    const id = `${key}:${item.accepted.seq}`
    if (mode === 'recovered') recoveredQueued.add(id)
    if (!received.has(id)) {
      received.add(id); log(MESSAGE_RECEIVED, key, deliveryIdentity(item.accepted))
    }
    // Log lifetime is the server run; reaction lifetime is one persona life.
    // The tracker deduplicates successful stages and permits restoration/retry.
    if (recoveredQueued.has(id) && !deps.state(key).up) return
    recoveredQueued.delete(id)
    // An item closed only by delivery is passed too; the acknowledgement owner
    // decides whether it still gets its Queued Reaction.
    if (item.accepted.source === 'slack' && (isOpenItem(item) || isClosedOnlyByDelivery(item))) protect(() => deps.queued?.(key, item, finalReceipt))
  }
  function reconcileQueued(key: string): void {
    if (stopped) return
    forgotten.delete(key); check(key)
    if (!deps.persona(key) || !deps.state(key).up) return
    // One pass when the current life becomes usable, detached from Slack and
    // delivery. Unreported intake still belongs to its normal post-ack path.
    for (const item of deps.queue.items(key)) {
      if (received.has(`${key}:${item.accepted.seq}`) && item.accepted.source === 'slack' && (isOpenItem(item) || isClosedOnlyByDelivery(item))) {
        recoveredQueued.delete(`${key}:${item.accepted.seq}`)
        protect(() => deps.queued?.(key, item))
      }
    }
  }
  /** A reply saved as a hold is received only at its release. Intake reports
   * the hold's store after its aggregate ack decision, and an exact save
   * corrects a posted warning then, as receivedItem does for other saves. */
  function holdStored(key: string): void {
    if (stopped) return
    forgotten.delete(key); check(key)
    for (const warning of storageWarnings.get(key) ?? []) {
      if (!deps.queue.lookupSlackKey(key, warning.slackKey)) continue
      warning.ready = true
      warning.correct()
    }
  }
  function postStorageWarning(key: string, event: Extract<QueueEvent, { type: 'store-failed' }>): void {
    const kind = 'message-not-saved', sender = event.user ?? event.bot_id ?? 'unknown'
    if (deps.episodes.begin(key, kind) === 'closed' || deps.episodes.hasPosted(key, kind)) return
    const text = buildMessageNotSavedNotice(ref(key), sender)
    if (!event.slackKey) { deps.episodes.post(key, kind, text); return }
    const slackKey = { ...event.slackKey }
    const abort = new AbortController()
    let unregister = () => {}
    const active = () => !abort.signal.aborted && deps.episodes.teardownWindowState(key) === 'none'
    const warning: StorageWarning = {
      slackKey, posting: false, ready: false, correcting: false, abort,
      dispose() {
        abort.abort(); unregister()
        const warnings = storageWarnings.get(key)
        warnings?.delete(warning)
        if (warnings?.size === 0) storageWarnings.delete(key)
      },
      correct() {
        if (!active() || !warning.ready || !warning.post || warning.correcting) return
        warning.correcting = true
        protect(() => correctPostedNotice(warning.post!, buildMessageSavedAfterRetryNotice(ref(key), sender), {
          clock: deps.episodes.clock, signal: abort.signal, isActive: active,
          logOutcome: (operation, result) => protect(() => deps.log(buildStorageNoticeRecoveryLine(ref(key), slackKey, operation, result))),
        }).finally(warning.dispose))
      },
    }
    const warnings = storageWarnings.get(key) ?? new Set<StorageWarning>()
    storageWarnings.set(key, warnings); warnings.add(warning)
    unregister = deps.episodes.whenForgotten(key, warning.dispose)
    const posted = deps.episodes.post(key, kind, text, undefined, { tracking: {
      signal: abort.signal,
      canPost() {
        if (!active() || deps.queue.lookupSlackKey(key, slackKey)) { warning.dispose(); return false }
        warning.posting = true
        return true
      },
      onPosted(post) { if (!active()) return; warning.post = post; warning.correct() },
      onPostFailed() {
        warning.posting = false
        if (deps.queue.lookupSlackKey(key, slackKey)) warning.dispose()
      },
    } })
    if (!posted) warning.dispose()
  }
  function queueEvent(event: QueueEvent): void {
    if (stopped) return
    const key = event.key
    if (event.type === 'stored' || event.type === 'holds-resolved') check(key)
    switch (event.type) {
      case 'stored':
        failures.delete(key); deps.episodes.end(key, 'message-not-saved')
        for (const warning of storageWarnings.get(key) ?? []) {
          if (!warning.posting && deps.queue.lookupSlackKey(key, warning.slackKey)) warning.dispose()
        }
        return
      case 'writable': unwritable.delete(key); return
      case 'store-failed': {
        const count = (failures.get(key) ?? 0) + 1; failures.set(key, count)
        const source = event.source ?? 'slack'
        const identity = deliveryIdentity({ ...event, source, ts: event.ts ?? '' })
        log(MESSAGE_NOT_SAVED, key, identity, `count=${count} path=${JSON.stringify(event.path ?? '')} code=${queueErrorCode(event.error)}`)
        if (source === 'slack') postStorageWarning(key, event)
        return
      }
      case 'append-failed':
        if (!unwritable.has(key)) { unwritable.add(key); log(QUEUE_UNWRITABLE, key, `path=${JSON.stringify(event.path ?? '')} code=${queueErrorCode(event.error)}`) }
        return
      case 'record-unreadable':
        log(QUEUE_RECORD_UNREADABLE, key, `line=${event.line} path=${JSON.stringify(event.quarantinePath)}`)
        pendingFindings.push(event)
        if (!findingFlushPending) {
          findingFlushPending = true
          queueMicrotask(() => { findingFlushPending = false; protect(() => startupFindings(pendingFindings.splice(0))) })
        }
        return
      case 'retained': log(QUEUE_KEPT, key, `count=${event.count}`); return
      case 'recovery-failed': case 'compaction-failed': return
    }
  }
  function startupFindings(events: readonly QueueEvent[]): void {
    if (stopped) return
    const groups = new Map<string, { count: number; path: string }>()
    for (const e of events) if (e.type === 'record-unreadable' && e.alert) { const g = groups.get(e.key) ?? { count: 0, path: e.quarantinePath }; g.count++; groups.set(e.key, g) }
    for (const [key, g] of groups) if (!alertedAtStartup.has(key)) { alertedAtStartup.add(key); protect(() => deps.notify(key, buildQueueRecordUnreadableNotice(ref(key), g.count, g.path))) }
  }
  function postAbandoned(key: string, accepted: AcceptedRecord, text: string): void {
    const abort = new AbortController(), posts = originalPosts.get(key) ?? new Set<() => void>()
    const active = () => !abort.signal.aborted && deps.episodes.teardownWindowState(key) === 'none'
    let unregister = () => {}
    const dispose = () => {
      abort.abort(); unregister(); posts.delete(dispose)
      if (posts.size === 0 && originalPosts.get(key) === posts) originalPosts.delete(key)
    }
    originalPosts.set(key, posts); posts.add(dispose)
    unregister = deps.episodes.whenForgotten(key, dispose)
    if (!active()) { dispose(); return }
    try {
      void deps.postOriginalNotice(key, { channel: accepted.channel!, ...(accepted.thread_ts ? { parent: accepted.thread_ts } : {}) }, text,
        { clock: deps.episodes.clock, signal: abort.signal, isActive: active }).finally(dispose).catch(() => {})
    } catch { dispose() /* reporting cannot interrupt durability */ }
  }
  function engineEvent(event: DeliveryEngineEvent): void {
    const key = event.key
    if (stopped || forgotten.has(key)) return
    if (event.type === 'covered-status') { observeHandoverHold(key, event.status); return }
    if (event.type === 'error') { observeStall(key, event.seq, { kind: 'error', errorClass: event.errorClass }); return }
    if (event.type === 'poll') { observeStall(key, event.seq, { kind: 'wait', engine: event.reason, ...(event.detail ? { detail: event.detail } : {}), ...(event.status?.adWait ? { adWait: event.status.adWait } : {}) }, event.status); if (event.status) observeWaiting(key, event.status); return }
    if (event.type === 'waiting') observeStall(key, event.seq, { kind: 'wait', engine: event.reason, ...(event.status?.adWait ? { adWait: event.status.adWait } : {}) }, event.status)
    else check(key)
    if (event.type === 'input-target-changed') {
      deps.episodes.deliveryInputRefusals.retarget(key, event.seq, event.part)
      return
    }
    if (event.type === 'input-call-succeeded') {
      deps.episodes.deliveryInputRefusals.end(key, event.seq, event.part)
      return
    }
    if (event.type === 'input-refused') {
      const { refusal } = event
      if (deps.episodes.deliveryInputRefusals.begin(key, event.seq, event.part, refusal.kind)) {
        deps.log(refusal.kind === 'not_started'
          ? buildAdInputOutcomeLine({ personaRef: key, site: 'delivery', facts: refusal.facts })
          : buildAdDeliveryRefusalLine(key, refusal.kind))
      }
      return
    }
    if (event.type === 'launch-observed' || event.type === 'launch-first-waiting') {
      deps.log(`[slack] delivery-${event.type}: ${JSON.stringify({ key, session_id: event.sessionId, at: event.at })}`)
      return
    }
    if (event.type === 'transcript-reference') {
      deps.log(`[slack] delivery-transcript-reference: ${JSON.stringify({ key: safe(key), instance_id: safe(event.instanceId), session_id: safe(event.sessionId), jsonl_path: safe(event.path), at: event.at })}`)
      return
    }
    if (event.type === 'marker-missing' || event.type === 'delivered') return
    const item = deps.queue.item(key, event.seq)
    if (!item) return
    const identity = deliveryIdentity(item.accepted), id = `${key}:${event.seq}`
    if (event.type === 'item-abandoned') {
      if (!item.abandoned || abandoned.has(id)) return
      deps.episodes.deliveryInputRefusals.end(key, event.seq)
      abandoned.add(id); recoveredQueued.delete(id)
      protect(() => deps.log(buildMessageAbandonedLine(ref(key), item.accepted, event.at)))
      const head = heads.get(key), reported = head === undefined ? undefined : deps.queue.item(key, head)
      if (!reported || !isOpenItem(reported)) move(key)
      const mayStillArrive = item.records.some(r => r.kind === 'submitted' && !item.records.some(refusal => refusal.kind === 'refused' && refusal.attempt === r.attempt))
      const a = item.accepted, text = buildMessageAbandonedNotice(ref(key), a.user ?? a.bot_id ?? a.sender ?? 'unknown', mayStillArrive)
      if (a.source === 'slack') protect(() => postAbandoned(key, a, text))
      else protect(() => deps.notify(key, text))
      return
    }
    if (item.abandoned) return
    if (event.type === 'item-delivered') {
      if (!item.delivered || completed.has(id)) return
      deps.episodes.deliveryInputRefusals.end(key, event.seq)
      completed.add(id)
      receivedItem(key, item, 'live', true)
      log(MESSAGE_DELIVERED, key, identity, `at=${event.at} wait_ms=${event.waitMs}`)
      // Episodes follow the engine's reported item: they end once it is no
      // longer open, and its next waiting fact names the new target. Another
      // item's completion leaves a still-open reported item's episodes.
      const head = heads.get(key), reported = head === undefined ? undefined : deps.queue.item(key, head)
      if (!reported || !isOpenItem(reported)) move(key)
      protect(() => deps.delivered?.(key, item)); return
    }
    if (event.type === 'first-typed') {
      if (item.accepted.source === 'slack') protect(() => deps.log(buildDeliveryDispatchLine(ref(key), item.accepted)))
      return
    }
    if (event.type === 'retyped') { log(MESSAGE_RETYPED, key, identity, `retype_count=${event.count}`); return }
    if (event.type === 'partial-receipt') {
      log(MESSAGE_PARTIAL_RECEIPT, key, identity, `part=${event.part} expected_bytes=${event.expectedBytes} received_bytes=${event.receivedBytes} typed but cut off; full text remains queued`)
      return
    }
    if (event.type === 'first-unconfirmed-retype') {
      log(MESSAGE_NOT_TAKEN_IN, key, identity)
      noticePosted(key, event.seq, 'message-not-taken-in')
      protect(() => deps.notify(key, buildMessageNotTakenInNotice(ref(key), item.accepted.user ?? item.accepted.bot_id ?? item.accepted.sender ?? 'unknown', !!event.partialReceipt))); return
    }
    if (event.type !== 'waiting' || !event.status || !isOpenItem(item)) return
    if (waitingGraceMs) { observeWaiting(key, event.status); return }
    const status = event.status, state = deps.state(key)
    move(key, event.seq)
    if (!state.up) return
    const waiting = messagesWaitingState(status, state)
    if (waiting) {
      deps.episodes.begin(key, 'messages-waiting')
      if (deps.episodes.post(key, 'messages-waiting', buildMessagesWaitingNotice(ref(key), status.count, status.ageMs, waiting))) noticePosted(key, event.seq, 'messages-waiting')
    }
  }
  function forget(key: string): void {
    cancelWaiting(key)
    forgotten.add(key); forgetStall(key)
    deps.episodes.end(key, 'handover-hold')
    move(key)
    deps.episodes.deliveryInputRefusals.end(key)
    for (const warning of storageWarnings.get(key) ?? []) warning.dispose()
    for (const dispose of originalPosts.get(key) ?? []) dispose()
    failures.delete(key); unwritable.delete(key); heads.delete(key)
  }
  protect(() => { for (const key of deps.queue.keys()) check(key) })
  return {
    // A refusal ends service-age observations while keeping accepted work and
    // exact-key storage-warning recovery intact.
    suspend: (key: string) => protect(() => { forgetStall(key); move(key) }),
    check: (key: string) => protect(() => check(key)),
    noticePosted: (key: string, seq: number, kind: DeliveryHeadNoticeKind) => protect(() => noticePosted(key, seq, kind)),
    stop() {
      stopped = true
      for (const key of new Set([...stalls.keys(), ...storageWarnings.keys(), ...originalPosts.keys(), ...heads.keys()])) forget(key)
    },
    received: (key: string, item: QueueItem, mode: 'live' | 'recovered' = 'live') => protect(() => receivedItem(key, item, mode)),
    holdStored: (key: string) => protect(() => holdStored(key)),
    reconcileQueued: (key: string) => protect(() => reconcileQueued(key)),
    queueEvent: (event: QueueEvent) => protect(() => queueEvent(event)),
    engineEvent: (event: DeliveryEngineEvent) => protect(() => engineEvent(event)),
    startupFindings, forget,
  }
}

/**
 * The connection status listener that restores retained queued
 * acknowledgements once a persona's connection is up, with its usable client:
 * `reconcileQueued` on the reporting `reporting()` returns at that status
 * (none yet: nothing). It retries a failed or client-less queued add,
 * including one for an item closed only by delivery. Production composes it
 * into the connection manager's `onStatus`; a harness uses the same listener.
 */
export function createQueuedRestorationListener(reporting: () => Pick<ReturnType<typeof createDeliveryReporting>, 'reconcileQueued'> | undefined): PersonaStatusListener {
  return (key, status) => { if (status.state === 'up') reporting()?.reconcileQueued(key) }
}
