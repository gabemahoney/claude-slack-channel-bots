/**
 * delivery-queue-previous-release.test.ts — The previous release replays
 * this release's journal, and this release replays what it adopts (SR-9.2,
 * SR-3.3).
 *
 * An operator who downgrades must not lose accepted work. Over one temp state
 * directory, each queue stopped before the other opens:
 *
 * - this release's intake (`createPersonaRouting().receive`) stores one
 *   channel message fanned out to a persona whose Queued Reaction is an emoji
 *   (a named record) and to one whose Queued Reaction is Off (an Off record:
 *   the field, no name), and a DM to the Off persona; its queue's `accept`
 *   stores an unannotated `interject` record;
 * - 0.18.1's queue replays every one of them with no `record-unreadable`
 *   event and the same items, seqs and texts, and its reader accepts every
 *   journal line;
 * - 0.18.1's `rememberQueuedReaction` on the Off record writes its own name
 *   and keeps `queued_ack_reaction_off: true`; reopened here, that record is
 *   accepted and read as named: the name wins, in the queue and in the
 *   queued acknowledgement stage.
 *
 * The previous release's journal code is a pinned copy, never fetched:
 * `tests/fixtures/delivery-queue-0.18.1/delivery-queue.ts` and
 * `persona-identity.ts` are `git show v0.18.1:src/<file>` byte for byte, each
 * pinned by SHA-256 below so an edit to either fails. To refresh after a
 * release ships before this work, copy both files from the new tag the same
 * way, move the directory to that version and update the pins.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { _resetAckTracker, createQueuedAckCallback } from '../src/ack-tracker.ts'
import { createDeliveryQueue, type DeliveryQueue, type QueueEvent, type QueueItem } from '../src/delivery-queue.ts'
import { createPersonaRouting } from '../src/persona-routing.ts'
import { createChannelDeliveryStore } from '../src/channel-delivery.ts'
import { makeSharedAuthority } from './test-helpers/shared-channels.ts'
import { observedMembership } from './test-helpers/persona-routing-harness.ts'
import { _resetReactionsInForce } from '../src/persona-reactions.ts'
import {
  createDeliveryQueue as createPreviousQueue,
  isQueueRecord as previousIsQueueRecord,
  type DeliveryQueue as PreviousDeliveryQueue,
  type QueueEvent as PreviousQueueEvent,
} from './fixtures/delivery-queue-0.18.1/delivery-queue.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { reactionFields } from './test-helpers/delivery-queue.ts'
import { makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { makeChannelMessage, makeDm } from './test-helpers/slack-stub.ts'

// ---------------------------------------------------------------------------
// The pinned copy
// ---------------------------------------------------------------------------

const PREVIOUS_RELEASE_DIR = join(import.meta.dir, 'fixtures', 'delivery-queue-0.18.1')

/** Each copied file's SHA-256: `git show v0.18.1:src/<file> | sha256sum`. */
const PINNED_SHA256: Readonly<Record<string, string>> = {
  'delivery-queue.ts': '90c084bb8cab440d01a6136a9fd66a4ccefa271a5b95869ad049aee359b33560',
  'persona-identity.ts': '2740eefde95fb30044bc7629a8a413f10cd1e2e8d209740bc32a9c759ce1311b',
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

describe('the pinned copy of 0.18.1', () => {
  test.each(Object.keys(PINNED_SHA256))('%s has its pinned SHA-256', (file) => {
    expect(sha256(readFileSync(join(PREVIOUS_RELEASE_DIR, file)))).toBe(PINNED_SHA256[file]!)
  })
})

// ---------------------------------------------------------------------------
// The rig: one state directory, this release's intake and both queues
// ---------------------------------------------------------------------------

const SHARED_CHANNEL = 'C0SHARED001'
const NAMED_REACTION = 'alpha_queued'
/** The name 0.18.1 adopts onto the Off record: any emoji name would do, as its ack stage passes one. */
const PREVIOUS_ADOPTED = 'eyes'
const BOT_IDENTITY = { botUserId: 'U0BOT00001', botId: 'B0BOT00001' }

let dir: string
let open: Array<{ stop(): Promise<void> }>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'delivery-queue-previous-release-'))
  open = []
})

afterEach(async () => {
  try {
    await Promise.all(open.map((q) => q.stop()))
  } finally {
    _resetAckTracker()
    _resetReactionsInForce()
    rmSync(dir, { recursive: true, force: true })
  }
})

/** The two personas: `alpha` with an emoji Queued Reaction, `bravo` with it Off and DMs on; both take the shared channel with `all`. */
function personas() {
  const config = makeMultiPersonaConfig([
    { name: 'alpha', queued_ack_reaction: NAMED_REACTION, channels: [{ id: SHARED_CHANNEL, delivery: 'all' }] },
    { name: 'bravo', queued_ack_reaction: false, channels: [{ id: SHARED_CHANNEL, delivery: 'all' }], dm: { enabled: true } },
  ], dir)
  const [alpha, bravo] = config.personas
  return { config, alpha: alpha!.key, bravo: bravo!.key }
}

async function openCurrent(events: QueueEvent[] = []): Promise<DeliveryQueue> {
  const q = createDeliveryQueue({ stateDir: dir, onEvent: (e) => void events.push(e) })
  open.push(q)
  await q.start()
  return q
}

async function openPrevious(events: PreviousQueueEvent[]): Promise<PreviousDeliveryQueue> {
  const q = createPreviousQueue({ stateDir: dir, onEvent: (e) => void events.push(e) })
  open.push(q)
  await q.start()
  return q
}

async function stop(q: { stop(): Promise<void> }): Promise<void> {
  await q.stop()
  open = open.filter((other) => other !== q)
}

/** Every line of persona `key`'s journal, parsed. */
function journalLines(key: string): Record<string, unknown>[] {
  return readFileSync(join(dir, 'queue', `${key}.jsonl`), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
}

/** The accepted message records of `key`'s journal (compaction records aside). */
function acceptedLines(key: string): Record<string, unknown>[] {
  return journalLines(key).filter((r) => r.kind === 'accepted' && !('compact' in r))
}

/** What a reader keeps of each item that a downgrade must not lose. */
function summary(items: readonly QueueItem[]) {
  return items.map((i) => ({ seq: i.accepted.seq, source: i.accepted.source, text: i.accepted.text, reactions: reactionFields(i.accepted) }))
}

interface Written {
  alpha: string
  bravo: string
  /** Each persona's items as this release's queue replays them after writing. */
  items: Record<string, QueueItem[]>
  /** The seq of bravo's channel record (the Off record of the fanout). */
  offSeq: number
}

/**
 * This release writes the records: intake stores the shared-channel message
 * for both personas and a DM for bravo; the queue stores an unannotated
 * interject record for alpha. The queue is stopped before returning.
 */
async function writeWithThisRelease(): Promise<Written> {
  const { config, alpha, bravo } = personas()
  const q = await openCurrent()
  const logs: string[] = []
  const authority = makeSharedAuthority(dir, { ...config,
    personas: config.personas.map(({ key, index, own_settings, agentStatus, refusal, ...persona }) => persona),
  })
  const choices = createChannelDeliveryStore(authority)
  const routing = createPersonaRouting({
    getChannelDelivery: () => choices,
    membership: observedMembership({ [alpha]: [SHARED_CHANNEL], [bravo]: [SHARED_CHANNEL] }),
    getPersonaConfig: () => config,
    getBotIdentity: () => BOT_IDENTITY,
    queue: q,
    prepare: async () => {},
    archive: () => {},
    log: (line) => void logs.push(line),
    // A persona that is not up schedules no restart for a lost message.
    isPersonaUp: () => false,
  })
  await routing.receive(makeChannelMessage({ channel: SHARED_CHANNEL, ts: '1700000000.000100', text: 'to both' }), () => {}, [alpha, bravo])
  await routing.receive(makeDm({ ts: '1700000000.000200', text: 'a DM to bravo' }), () => {}, bravo)
  const interject = await q.accept(alpha, { source: 'interject', sender: 'operator', text: 'an interjection' })
  if (interject.status !== 'accepted') throw new Error('the interject fixture was not accepted')

  expect({ logs, stored: [alpha, bravo].map((key) => q.items(key).length) }).toEqual({ logs: [], stored: [2, 2] })
  await stop(q)
  assertNoLeak({ logs, journals: [alpha, bravo].map(journalLines) })

  // This release's own replay is the reference: in-memory items keep the
  // undefined-valued keys that a journal line drops.
  const replay = await openCurrent()
  const items = { [alpha]: replay.items(alpha), [bravo]: replay.items(bravo) }
  await stop(replay)
  const off = items[bravo]!.find((i) => i.accepted.channel === SHARED_CHANNEL)
  if (off === undefined) throw new Error("bravo's channel record was not stored")
  return { alpha, bravo, items, offSeq: off.accepted.seq }
}

// ---------------------------------------------------------------------------
// The cases
// ---------------------------------------------------------------------------

describe('0.18.1 replays the records this release writes', () => {
  test("intake's named and Off records and an unannotated interject record are written as this release defines them", async () => {
    const { alpha, bravo } = await writeWithThisRelease()

    expect(acceptedLines(alpha).map((r) => ({ source: r.source, text: r.text, reactions: reactionFields(r) }))).toStrictEqual([
      { source: 'slack', text: 'to both', reactions: { queued_ack_reaction: NAMED_REACTION } },
      { source: 'interject', text: 'an interjection', reactions: {} },
    ])
    expect(acceptedLines(bravo).map((r) => ({ source: r.source, text: r.text, reactions: reactionFields(r) }))).toStrictEqual([
      { source: 'slack', text: 'to both', reactions: { queued_ack_reaction_off: true } },
      { source: 'slack', text: 'a DM to bravo', reactions: { queued_ack_reaction_off: true } },
    ])
  })

  test('every journal line passes 0.18.1’s reader, and its queue replays the same items, seqs and texts with no record-unreadable event', async () => {
    const { alpha, bravo, items } = await writeWithThisRelease()

    for (const key of [alpha, bravo]) expect(journalLines(key).filter((r) => !previousIsQueueRecord(r))).toEqual([])

    const events: PreviousQueueEvent[] = []
    const previous = await openPrevious(events)
    expect(events.filter((e) => e.type === 'record-unreadable')).toEqual([])
    expect(previous.startupFindings()).toEqual([])
    for (const key of [alpha, bravo]) {
      expect(summary(previous.items(key))).toEqual(summary(items[key]!))
      expect(JSON.parse(JSON.stringify(previous.items(key)))).toEqual(JSON.parse(JSON.stringify(items[key]!)))
    }
    expect(summary(previous.items(bravo)).map((i) => i.reactions)).toStrictEqual([{ queued_ack_reaction_off: true }, { queued_ack_reaction_off: true }])
  })
})

describe("0.18.1's adoption of an Off record replays here as named", () => {
  /** Write with this release, then let 0.18.1 adopt `PREVIOUS_ADOPTED` onto bravo's Off channel record and stop. */
  async function adoptWithPreviousRelease(): Promise<Written> {
    const written = await writeWithThisRelease()
    const previous = await openPrevious([])
    expect(await previous.rememberQueuedReaction(written.bravo, written.offSeq, PREVIOUS_ADOPTED)).toBe(PREVIOUS_ADOPTED)
    await stop(previous)
    return written
  }

  test("0.18.1's rememberQueuedReaction writes its name and keeps queued_ack_reaction_off: true", async () => {
    const { bravo, offSeq } = await adoptWithPreviousRelease()

    expect(acceptedLines(bravo).map((r) => ({ seq: r.seq, reactions: reactionFields(r) }))).toStrictEqual([
      { seq: offSeq, reactions: { queued_ack_reaction_off: true, queued_ack_reaction: PREVIOUS_ADOPTED } },
      { seq: offSeq + 1, reactions: { queued_ack_reaction_off: true } },
    ])
  })

  test('reopened here, the record carrying both fields is accepted with no record-unreadable event and keeps its seq and text', async () => {
    const { alpha, bravo, items, offSeq } = await adoptWithPreviousRelease()

    const events: QueueEvent[] = []
    const current = await openCurrent(events)
    expect(events.filter((e) => e.type === 'record-unreadable')).toEqual([])
    expect(current.startupFindings()).toEqual([])
    expect(summary(current.items(alpha))).toEqual(summary(items[alpha]!))
    expect(summary(current.items(bravo))).toEqual([
      { seq: offSeq, source: 'slack', text: 'to both', reactions: { queued_ack_reaction_off: true, queued_ack_reaction: PREVIOUS_ADOPTED } },
      { seq: offSeq + 1, source: 'slack', text: 'a DM to bravo', reactions: { queued_ack_reaction_off: true } },
    ])
  })

  test('reopened here, the record reads as named: rememberQueuedReaction returns its name and the queued stage adds it with the persona Off', async () => {
    const { bravo, offSeq } = await adoptWithPreviousRelease()
    const current = await openCurrent()

    expect(await current.rememberQueuedReaction(bravo, offSeq, 'current_queue')).toBe(PREVIOUS_ADOPTED)

    const adds: Array<{ channel: string; timestamp: string; name: string }> = []
    const queued = createQueuedAckCallback({
      reactionsInForce: () => ({ queued_ack_reaction: false, ack_reaction: false }),
      queue: current,
      clientFor: () => ({
        reactions: {
          add: async (args) => void adds.push(args),
          remove: async () => {},
        },
      }),
    })
    for (const item of current.items(bravo)) await queued(bravo, item)
    expect(adds).toEqual([{ channel: SHARED_CHANNEL, timestamp: '1700000000.000100', name: PREVIOUS_ADOPTED }])
  })
})
