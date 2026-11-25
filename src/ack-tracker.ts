/**
 * Per-persona Slack acknowledgement lifecycle.
 * Durable acceptance requests queued; durable final receipts request delivered.
 * Each message serializes only its own Slack mutations, independently of delivery.
 * Replies, reactions and teardown cancel pending stages synchronously and clean
 * up the captured reaction/client after outstanding mutations settle.
 *
 * Each stage reads the persona's own Reaction In Force (`getReaction(key)`),
 * an emoji name or Off. The queued stage uses the record's stored name first;
 * a record marked `queued_ack_reaction_off` with no name gets nothing, and
 * only an unannotated record adopts the persona's current Queued Reaction
 * (nothing when that is Off). A delivered stage whose Delivered Reaction is
 * Off makes no Slack call: it marks the entry delivered, keeps ownership of
 * the recorded Queued Reaction for the first reply to remove, and records that
 * no Delivered Reaction was added. Only then may a queued stage that runs
 * after the final receipt (first or as a retry) still add the Queued Reaction,
 * unless the reply already answered the entry; a Delivered Reaction added or
 * being added blocks every later queued stage, so queued never downgrades it.
 *
 * SPDX-License-Identifier: MIT
 */
import type { PersonaReaction } from './config.ts'
import { isOpenItem, type AcceptedRecord, type DeliveryQueue, type QueueItem } from './delivery-queue.ts'

export const EARLY_REPLY_EXPIRY_MS = 24 * 60 * 60 * 1000
const ACK_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000

type Stage = 'queued' | 'delivered'
/** `kept`: every answering reaction's own emoji, which cleanup releases but never removes. */
interface Identity { personaKey: string; createdAt: number; kept: Set<string> }
interface AckEntry extends Identity {
  answered: boolean
  legacy: boolean
  pending: number
  delivered?: boolean
  /** The final receipt was reported with the Delivered Reaction Off: no Delivered Reaction was added. */
  noDeliveredReaction?: boolean
  stages: Partial<Record<Stage, Promise<void>>>
}
interface Reaction {
  name?: string
  prepare?(): Promise<boolean>
  add(): Promise<unknown>
  remove(): Promise<unknown>
  mayHaveApplied?(error: unknown): boolean
}
interface AckSlot {
  entry?: AckEntry
  visible?: Reaction & { owner: AckEntry; unconfirmed?: boolean }
  tail?: Promise<void>
}
export interface DeliveryAckDeps {
  /**
   * Persona `key`'s Reaction In Force for this stage: an emoji name, `false`
   * for Off, or undefined when there is no persona (no reaction at all).
   */
  getReaction(key: string): PersonaReaction | undefined
  /** Production supplies the queue for adopting older accepted records. */
  queue?: Pick<DeliveryQueue, 'rememberQueuedReaction'>
  clientFor(key: string): {
    reactions: {
      add(args: { channel: string; timestamp: string; name: string }): Promise<unknown>
      remove(args: { channel: string; timestamp: string; name: string }): Promise<unknown>
    }
  } | undefined
}

const slots = new Map<string, AckSlot>()
const successfulReplies = new Map<string, Identity>()
// A lower bound, including forgotten/replaced entries until the next sweep.
// Keeping it early costs a sweep; keeping it late would change expiry.
let earliestExpiry = Infinity
const makeKey = (personaKey: string, channelId: string, messageTs: string) => JSON.stringify([personaKey, channelId, messageTs])
function newEntry(personaKey: string, legacy = false): AckEntry {
  const createdAt = Date.now()
  earliestExpiry = Math.min(earliestExpiry, createdAt + ACK_EXPIRY_MS)
  return { personaKey, createdAt, kept: new Set(), answered: false, legacy, pending: 0, stages: {} }
}
function slotFor(key: string): AckSlot {
  let slot = slots.get(key)
  if (!slot) { slot = {}; slots.set(key, slot) }
  return slot
}

/** Keep the mutation chain across teardown/re-add so old cleanup cannot remove
 * a new life's reaction. Failed removal stays visible and blocks replacement. */
function serialize(key: string, slot: AckSlot, run: () => Promise<void>): Promise<void> {
  const work = (slot.tail ?? Promise.resolve()).then(run).catch(() => {}).finally(() => {
    if (slot.tail === work) slot.tail = undefined
    if (!slot.tail && !slot.entry && !slot.visible && slots.get(key) === slot) slots.delete(key)
  })
  slot.tail = work
  return work
}
async function removeVisible(slot: AckSlot): Promise<boolean> {
  const reaction = slot.visible
  if (!reaction) return true
  if (reaction.name === undefined || !reaction.owner.kept.has(reaction.name)) {
    try { await reaction.remove() } catch { return false }
  }
  slot.visible = undefined
  return true
}
function cleanup(key: string, slot: AckSlot, entry: AckEntry): Promise<void> {
  return serialize(key, slot, async () => {
    if (slot.visible?.owner === entry) await removeVisible(slot)
  })
}
function pruneExpired(): void {
  const now = Date.now()
  if (now <= earliestExpiry) return
  earliestExpiry = Infinity
  for (const [key, reply] of successfulReplies) {
    if (reply.createdAt < now - EARLY_REPLY_EXPIRY_MS) successfulReplies.delete(key)
    else earliestExpiry = Math.min(earliestExpiry, reply.createdAt + EARLY_REPLY_EXPIRY_MS)
  }
  for (const [key, slot] of slots) {
    const entry = slot.entry
    if (entry && !slot.tail && entry.createdAt < now - ACK_EXPIRY_MS) {
      slot.entry = undefined
      void cleanup(key, slot, entry)
    } else if (entry) earliestExpiry = Math.min(earliestExpiry, entry.createdAt + ACK_EXPIRY_MS)
  }
}

function restoreQueued(key: string, personaKey: string, priorQueued?: Reaction): AckSlot {
  const slot = slotFor(key)
  if (!slot.entry) {
    slot.entry = newEntry(personaKey)
    // Intent is durable; Slack success is not. Retain possible ownership even
    // before a usable client exists, so a correlated reply can clean it up.
    if (!slot.visible && priorQueued) slot.visible = { ...priorQueued, owner: slot.entry, unconfirmed: true }
    const reply = successfulReplies.get(key)
    if (reply) { slot.entry.answered = true; slot.entry.kept = new Set(reply.kept) }
  }
  return slot
}

function addStage(personaKey: string, channelId: string, messageTs: string, stage: Stage, reaction: Reaction, priorQueued?: Reaction): Promise<void> {
  pruneExpired()
  const key = makeKey(personaKey, channelId, messageTs)
  if (successfulReplies.has(key) && !priorQueued) return Promise.resolve()
  const slot = restoreQueued(key, personaKey, priorQueued), entry = slot.entry!
  if (stage === 'delivered') {
    entry.delivered = true
    entry.noDeliveredReaction = false
  }
  if (entry.answered) return cleanup(key, slot, entry)
  if (entry.stages[stage]) return entry.stages[stage]!
  // A delayed acceptance notification must never downgrade delivery. With no
  // Delivered Reaction added (Off at the final receipt) it still adds the
  // Queued Reaction, which then stays until the first reply.
  if (stage === 'queued' && entry.delivered && !entry.noDeliveredReaction) return entry.stages.delivered ?? Promise.resolve()
  entry.pending++
  const live = () => slot.entry === entry && !entry.answered
  const work = serialize(key, slot, async () => {
    let established = false
    try {
      if (!live()) return
      if (reaction.prepare && !await reaction.prepare()) return
      if (!live()) return
      const sameReaction = slot.visible?.owner === entry && reaction.name !== undefined && slot.visible.name === reaction.name
      if (sameReaction && !slot.visible!.unconfirmed) { established = true; return }
      if (!sameReaction && slot.visible && !await removeVisible(slot)) return
      if (!live()) return
      try {
        await reaction.add()
        slot.visible = { ...reaction, owner: entry }
        established = true
      } catch (error) {
        // A lost HTTP response is not proof the add failed. Require removal
        // before another stage, even when Slack may not have applied this one.
        if (reaction.mayHaveApplied?.(error)) slot.visible = { ...reaction, owner: entry, unconfirmed: true }
      }
      // A reply/teardown can arrive during add, including in the same millisecond.
      if (!live()) await removeVisible(slot)
    } finally {
      entry.pending--
      // A rejected queued add (or legacy metadata write) must remain retryable.
      // Keep delivered intent even on failure, so queued cannot downgrade it.
      if (stage === 'queued' && !established && entry.stages.queued === work) delete entry.stages.queued
    }
  })
  entry.stages[stage] = work
  return work
}

function platformError(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('data' in error)) return undefined
  const data = error.data
  return typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string' ? data.error : undefined
}
function slackReaction(web: NonNullable<ReturnType<DeliveryAckDeps['clientFor']>>, channel: string, timestamp: string, name: string): Reaction {
  const args = { channel, timestamp, name }
  return {
    name,
    add: async () => {
      try { await web.reactions.add(args) } catch (error) { if (platformError(error) !== 'already_reacted') throw error }
    },
    remove: async () => {
      try { await web.reactions.remove(args) } catch (error) { if (platformError(error) !== 'no_reaction') throw error }
    },
    mayHaveApplied: error => typeof error === 'object' && error !== null && 'code' in error &&
      (error.code === 'slack_webapi_request_error' || error.code === 'slack_webapi_http_error'),
  }
}
/** The recorded Queued Reaction of `accepted`, whose ownership a stage restores; its removal asks for a client only when it runs. */
function priorQueuedOf(deps: DeliveryAckDeps, key: string, accepted: AcceptedRecord, web?: ReturnType<DeliveryAckDeps['clientFor']>): Reaction | undefined {
  const queuedName = accepted.queued_ack_reaction
  if (!queuedName || !accepted.channel) return undefined
  return {
    name: queuedName,
    add: async () => {},
    remove: async () => {
      const owner = web ?? deps.clientFor(key)
      if (!owner) throw new Error('Reaction client unavailable')
      await slackReaction(owner, accepted.channel!, accepted.ts, queuedName).remove()
    },
  }
}

/**
 * The queued stage's name for `accepted`: its stored name (which wins over
 * `queued_ack_reaction_off`); nothing for a record marked Off; for an
 * unannotated record, the persona's current Queued Reaction In Force, nothing
 * when that is Off or absent.
 */
function queuedStageName(deps: DeliveryAckDeps, key: string, accepted: AcceptedRecord): string | undefined {
  if (accepted.queued_ack_reaction) return accepted.queued_ack_reaction
  if (accepted.queued_ack_reaction_off === true) return undefined
  return deps.getReaction(key) || undefined
}

/** Whether a queued stage may still run for the delivered message `slotKey`: no Delivered Reaction was added and no reply answered it. */
function lateQueuedAllowed(slotKey: string): boolean {
  const entry = slots.get(slotKey)?.entry
  return entry?.noDeliveredReaction === true && !entry.answered
}

/**
 * The delivered stage with the Delivered Reaction Off: no Slack call and no
 * client. Restore ownership of the recorded Queued Reaction `prior` (if any),
 * mark the entry delivered and record that no Delivered Reaction was added,
 * so the first correlated reply removes what is showing. When that reply
 * already answered the message, remove the recorded Queued Reaction now, as
 * `addStage` cleans up an answered entry.
 */
function markDeliveredWithoutReaction(personaKey: string, channelId: string, messageTs: string, prior?: Reaction): Promise<void> {
  pruneExpired()
  const key = makeKey(personaKey, channelId, messageTs)
  const slot = restoreQueued(key, personaKey, prior), entry = slot.entry!
  entry.delivered = true
  entry.noDeliveredReaction = true
  return entry.answered ? cleanup(key, slot, entry) : Promise.resolve()
}

function createAckCallback(deps: DeliveryAckDeps, stage: Stage): (key: string, item: QueueItem) => Promise<void> {
  return async (key, item) => {
    const accepted = item.accepted
    if (accepted.source !== 'slack' || !accepted.channel) return
    if (stage === 'delivered' ? !item.delivered : !isOpenItem(item) && !(item.delivered && lateQueuedAllowed(makeKey(key, accepted.channel, accepted.ts)))) return
    const queuedName = accepted.queued_ack_reaction
    const name = stage === 'queued' ? queuedStageName(deps, key, accepted) : deps.getReaction(key)
    if (name === false) {
      await markDeliveredWithoutReaction(key, accepted.channel, accepted.ts, priorQueuedOf(deps, key, accepted))
      return
    }
    if (!name) return
    const web = deps.clientFor(key)
    const prior = priorQueuedOf(deps, key, accepted, web)
    if (!web) {
      if (prior) {
        pruneExpired()
        const slot = restoreQueued(makeKey(key, accepted.channel, accepted.ts), key, prior)
        if (stage === 'delivered') slot.entry!.delivered = true
      }
      return
    }
    const reaction = slackReaction(web, accepted.channel, accepted.ts, name)
    if (stage === 'queued' && !queuedName && deps.queue) {
      // Only older journals need a rewrite. New intake persists this name in
      // its existing acceptance write, before reporting can call Slack.
      reaction.prepare = async () => {
        const stored = await deps.queue!.rememberQueuedReaction(key, accepted.seq, name)
        if (!stored) return false
        Object.assign(reaction, slackReaction(web, accepted.channel!, accepted.ts, stored))
        return true
      }
    }
    await addStage(key, accepted.channel, accepted.ts, stage, reaction, prior)
  }
}

export const createQueuedAckCallback = (deps: DeliveryAckDeps) => createAckCallback(deps, 'queued')
export const createDeliveryAckCallback = (deps: DeliveryAckDeps) => createAckCallback(deps, 'delivered')

/** Compatibility for callers that supply their own Slack mutation closures. */
export function addDeliveryAck(personaKey: string, channelId: string, messageTs: string, add: () => Promise<unknown>, remove: () => Promise<unknown>): Promise<void> {
  return addStage(personaKey, channelId, messageTs, 'delivered', { add, remove })
}

/** Legacy manually tracked entries have no captured reaction. Production uses
 * the stage callbacks, which always retain the actual emoji and owning client. */
export function trackAck(personaKey: string, channelId: string, messageTs: string): void {
  pruneExpired()
  slotFor(makeKey(personaKey, channelId, messageTs)).entry = newEntry(personaKey, true)
}

export function consumeAck(personaKey: string, channelId: string, messageTs: string): boolean
export function consumeAck(personaKey: string, channelId: string, messageTs: string, removeLegacy: () => Promise<unknown>, kept?: string): Promise<void>
/** Called only after a successful reply post/upload or react (the react tool
 * records through claimReactAnswer). Cancel future stages now; cleanup stays
 * serialized but the tool must not wait for Slack reactions. `kept` is a
 * react's own emoji: an ack stage with that name is released, not removed,
 * even after an earlier answer. The fallback closure is used exclusively for
 * legacy trackAck entries. */
export function consumeAck(personaKey: string, channelId: string, messageTs: string, removeLegacy?: () => Promise<unknown>, kept?: string): boolean | Promise<void> {
  pruneExpired()
  const { consumed, work } = recordAnswer(personaKey, makeKey(personaKey, channelId, messageTs), removeLegacy, kept)
  return removeLegacy ? work : consumed
}

/**
 * A successful react's answer: consumeAck's record with `kept`, in the same
 * synchronous step as checking whether this persona already held an answer
 * with that emoji for the message in the early-answer memory (never the
 * longer-lived stage state). Returns that `alreadyHeld`: false when this call's
 * answer is the first. Cleanup is detached, so the result never waits on Slack.
 */
export function claimReactAnswer(personaKey: string, channelId: string, messageTs: string, kept: string, removeLegacy?: () => Promise<unknown>): boolean {
  pruneExpired()
  const key = makeKey(personaKey, channelId, messageTs)
  const alreadyHeld = successfulReplies.get(key)?.kept.has(kept) ?? false
  void recordAnswer(personaKey, key, removeLegacy, kept).work
  return alreadyHeld
}

/** consumeAck's record after pruning, shared with claimReactAnswer so both
 * read and write one kept-answer memory. `work` never rejects. */
function recordAnswer(personaKey: string, key: string, removeLegacy?: () => Promise<unknown>, kept?: string): { consumed: boolean; work: Promise<void> } {
  const slot = slots.get(key), entry = slot?.entry
  const keptNames = successfulReplies.get(key)?.kept ?? new Set<string>()
  if (kept !== undefined) { keptNames.add(kept); entry?.kept.add(kept) }
  const createdAt = Date.now()
  successfulReplies.set(key, { personaKey, createdAt, kept: keptNames })
  earliestExpiry = Math.min(earliestExpiry, createdAt + EARLY_REPLY_EXPIRY_MS)
  let consumed = false, work = Promise.resolve()
  if (slot && entry && !entry.answered) {
    consumed = entry.legacy || entry.pending > 0 || slot.visible?.owner === entry
    entry.answered = true
    work = entry.legacy && removeLegacy
      ? serialize(key, slot, async () => { await removeLegacy() })
      : cleanup(key, slot, entry)
  }
  return { consumed, work }
}

export function forgetPersonaAcks(personaKey: string): void {
  for (const [key, reply] of successfulReplies) if (reply.personaKey === personaKey) successfulReplies.delete(key)
  for (const [key, slot] of slots) {
    const entry = slot.entry
    if (entry?.personaKey === personaKey) {
      slot.entry = undefined
      void cleanup(key, slot, entry)
    }
  }
}

/** Test isolation; cancel in-flight work before dropping its slots. */
export function _resetAckTracker(): void {
  for (const slot of slots.values()) slot.entry = undefined
  slots.clear()
  successfulReplies.clear()
  earliestExpiry = Infinity
}
