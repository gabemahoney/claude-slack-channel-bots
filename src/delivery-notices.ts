/** Delivery reporting consumes durable facts and never authorizes keys. */
import { isOpenItem, slackKeyString, type SlackKey, type QueueEvent, type QueueItem, type DeliveryQueue, type AcceptedRecord } from './delivery-queue.ts'
import type { PostedPersonaNotice } from './persona-notifier.ts'
import { buildMessageAbandonedLine } from './persona-diagnostics.ts'
import { correctPostedNotice, type OriginalConversationPoster, type NoticeCorrectionOutcome } from './notice-correction.ts'
import type { DeliveryEngineEvent, DeliveryReason, DeliveryStatus } from './delivery-engine.ts'
import type { PersonaEpisodes } from './persona-episodes.ts'
import { buildAdInputOutcomeLine, buildAdDeliveryRefusalLine } from './ad-input-notices.ts'
import { CONFLICT_NOTICE_HUMAN_ONLY_LINE } from './conflict-latch.ts'
import { DELIVERY_STUCK_AFTER_MS } from './delivery-constants.ts'
import { escapeSlackControlCharacters } from './slack-text-escape.ts'
import { redactSlackLogText } from './slack-log-redaction.ts'
import { renderPersonaRef } from './persona-identity.ts'
import { MESSAGE_NOT_SAVED, MESSAGE_RECEIVED, MESSAGE_DELIVERED, MESSAGE_RETYPED, MESSAGE_NOT_TAKEN_IN, MESSAGE_PARTIAL_RECEIPT, DELIVERY_STUCK, QUEUE_RECORD_UNREADABLE, QUEUE_UNWRITABLE, QUEUE_KEPT, deliveryIdentity, buildDeliveryDiagnostic, queueErrorCode, type DeliveryDiagnosticClass } from './persona-diagnostics.ts'

export { DELIVERY_DIAGNOSTIC_CLASSES, MESSAGE_NOT_SAVED, MESSAGE_RECEIVED, MESSAGE_DELIVERED, MESSAGE_RETYPED, MESSAGE_NOT_TAKEN_IN, MESSAGE_PARTIAL_RECEIPT, DELIVERY_STUCK, MESSAGES_WAITING, QUEUE_RECORD_UNREADABLE, QUEUE_UNWRITABLE, QUEUE_KEPT, SYSTEM_PROMPT_UNWRITABLE, deliveryIdentity, buildDeliveryDiagnostic, queueErrorCode } from './persona-diagnostics.ts'
const safe = (text: string): string => redactSlackLogText(text).replace(/[\r\n]/g, ' ')
const slack = (text: string): string => escapeSlackControlCharacters(safe(text))
export function deliveryAge(ageMs: number): string {
  const seconds = Math.max(0, Math.floor(ageMs / 1000))
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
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
export type DeliveryStuckReason = 'relay-off' | 'mcp' | 'refused' | 'transcript' | 'queue-unwritable' | 'not-taken-in' | 'dialog-hold' | 'covered-held'
export function deliveryStuckRemedy(reason: DeliveryStuckReason, key: string, count: number, adWait?: string): string {
  const attach = `\`tmux attach -t =slack_bot_${key}\``
  switch (reason) {
    case 'relay-off': return `Its permission relay is off. Restart the persona's bot.`
    case 'mcp': return `It is not connected to this server over MCP. Type \`/mcp reconnect slack-channel-router\` in its terminal, or restart the persona's bot.`
    case 'refused': return `agent-director keeps refusing to type into it. Check its state with \`agent-director get --instance-id cscb_${key}\`.`
    case 'transcript': return `Its transcript can't be read, so CSCB can't confirm delivery and keeps offering the message. Check that the transcript exists and that the server's user can read it.`
    case 'queue-unwritable': return `CSCB can't write its queue file, so it types nothing more for this persona until it can. Check the server's disk.`
    case 'not-taken-in': return `It doesn't take the message in: CSCB has typed it ${count} times and keeps offering it. Attach with ${attach} to see why, or restart the persona's bot.`
    case 'dialog-hold': return `agent-director won't type into it until it can prove an answered permission prompt is gone. A Codex subagent's denied prompt stays held until the bot ends; from agent-director 0.18 a Claude subagent's clears when that subagent stops. Restart the persona's bot.`
    case 'covered-held': return `agent-director holds the message (wait=${slack(adWait ?? 'unknown')}) and the agent is idle; check \`agent-director get --instance-id cscb_${key}\` and agent-director's errors.log; restarting the persona's bot re-arms its wake.`
  }
}
export function buildDeliveryStuckNotice(persona: string, key: string, count: number, ageMs: number, reason: DeliveryStuckReason, typedCount: number, partialReceipt = false, adWait?: string): string {
  return `:warning: *Delivery stuck* — ${count} message(s) for ${slack(persona)} are waiting; the oldest has waited ${deliveryAge(ageMs)}. ${partialReceipt ? 'The text arrived cut off; the full message is still queued. ' : ''}${deliveryStuckRemedy(reason, key, typedCount, adWait)} ${CONFLICT_NOTICE_HUMAN_ONLY_LINE}`
}
export function buildMessageNotTakenInNotice(persona: string, sender: string, partialReceipt = false): string {
  return `:warning: *Message not taken in* — the message from ${slack(sender)} for ${slack(persona)} is still queued. ${partialReceipt ? 'The text arrived cut off; the full message is kept. ' : ''}CSCB keeps offering it (again at least every 15 minutes while it can type it) until the bot's transcript shows it. Later messages for this persona wait behind it. The bot may see it more than once.`
}
export const MESSAGES_WAITING_STATES = ['down', 'down at its restart limit', 'down with automatic restarts off', 'latched', 'held on invalid flags', 'held after a failed kill', 'waiting on an old life', 'waiting for its upgrade replacement'] as const
export type MessagesWaitingState = typeof MESSAGES_WAITING_STATES[number]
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
function stuckReason(reason: DeliveryReason, status: DeliveryStatus): DeliveryStuckReason | undefined {
  if (reason === 'covered-held') return status.row === 'waiting' && ['readiness_unknown', 'handover_in_progress', 'awaiting_proof', 'input_unresolved', 'earlier_message', 'route_unavailable'].includes(status.adWait ?? '') ? 'covered-held' : undefined
  if (reason === 'transcript-unreadable') return 'transcript'
  if (reason === 'not-now') return 'refused'
  if ((reason === 'receipt' || reason === 'backoff') && status.retypeCount > 0) return 'not-taken-in'
  return ['relay-off', 'mcp', 'queue-unwritable', 'dialog-hold'].includes(reason) ? reason as DeliveryStuckReason : undefined
}
export interface DeliveryReportingDeps {
  queue: DeliveryQueue; episodes: PersonaEpisodes
  postOriginalNotice: OriginalConversationPoster
  persona(key: string): { name: string; key: string } | undefined
  state(key: string): DeliveryReportState
  log(line: string): void
  notify(key: string, text: string): void | Promise<unknown>
  queued?(key: string, item: QueueItem): void | Promise<void>
  delivered?(key: string, item: QueueItem): void | Promise<void>
  stuckAfterMs?: number
  now?: () => number
}
export function createDeliveryReporting(deps: DeliveryReportingDeps) {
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
    deps.episodes.end(key, 'delivery-stuck'); deps.episodes.end(key, 'messages-waiting')
  }
  function receivedItem(key: string, item: QueueItem, mode: 'live' | 'recovered' = 'live'): void {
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
    if (item.accepted.source === 'slack' && isOpenItem(item)) protect(() => deps.queued?.(key, item))
  }
  function reconcileQueued(key: string): void {
    if (!deps.persona(key) || !deps.state(key).up) return
    // One pass when the current life becomes usable, detached from Slack and
    // delivery. Unreported intake still belongs to its normal post-ack path.
    for (const item of deps.queue.items(key)) {
      if (received.has(`${key}:${item.accepted.seq}`) && item.accepted.source === 'slack' && isOpenItem(item)) {
        recoveredQueued.delete(`${key}:${item.accepted.seq}`)
        protect(() => deps.queued?.(key, item))
      }
    }
  }
  /** A reply saved as a hold is received only at its release. Intake reports
   * the hold's store after its aggregate ack decision, and an exact save
   * corrects a posted warning then, as receivedItem does for other saves. */
  function holdStored(key: string): void {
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
    const key = event.key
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
      receivedItem(key, item)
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
      protect(() => deps.notify(key, buildMessageNotTakenInNotice(ref(key), item.accepted.user ?? item.accepted.bot_id ?? item.accepted.sender ?? 'unknown', !!event.partialReceipt))); return
    }
    if (event.type !== 'waiting' || !event.status || !isOpenItem(item)) return
    const status = event.status, state = deps.state(key)
    move(key, event.seq)
    if (!state.up) return
    const waiting = messagesWaitingState(status, state)
    if (waiting) { deps.episodes.begin(key, 'messages-waiting'); deps.episodes.post(key, 'messages-waiting', buildMessagesWaitingNotice(ref(key), status.count, status.ageMs, waiting)); return }
    if (state.outage || state.prompt || state.launch || status.row === 'pending' || status.row === 'check_permission' || status.row === 'working' && (status.receiptWorking || status.dialogMaybeOpen || event.reason === 'receipt')) return
    const reason = stuckReason(event.reason, status)
    if (!reason || status.ageMs <= (deps.stuckAfterMs ?? DELIVERY_STUCK_AFTER_MS)) return
    const begun = deps.episodes.begin(key, 'delivery-stuck')
    if (begun === 'begun') log(DELIVERY_STUCK, key, identity, `reason=${reason} age_ms=${status.ageMs}${reason === 'covered-held' ? ` ad_wait=${safe(status.adWait!)}` : ''}`)
    deps.episodes.post(key, 'delivery-stuck', buildDeliveryStuckNotice(ref(key), key, status.count, status.ageMs, reason, status.retypeCount + 1, !!status.partialReceipt, status.adWait))
  }
  return { received: (key: string, item: QueueItem, mode: 'live' | 'recovered' = 'live') => protect(() => receivedItem(key, item, mode)), holdStored: (key: string) => protect(() => holdStored(key)), reconcileQueued: (key: string) => protect(() => reconcileQueued(key)), queueEvent: (event: QueueEvent) => protect(() => queueEvent(event)), engineEvent: (event: DeliveryEngineEvent) => protect(() => engineEvent(event)), startupFindings, forget(key: string) {
    deps.episodes.deliveryInputRefusals.end(key)
    for (const warning of storageWarnings.get(key) ?? []) warning.dispose()
    for (const dispose of originalPosts.get(key) ?? []) dispose()
    failures.delete(key); unwritable.delete(key); heads.delete(key)
  } }
}
