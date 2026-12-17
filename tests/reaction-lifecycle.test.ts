/**
 * Reaction lifetime at runtime (SR-3.1, SR-5.5 and their SR-11.1 coverage):
 * what Slack shows on a persona's own messages when its Queued Reaction
 * (`queued_ack_reaction`) or Delivered Reaction (`ack_reaction`) changes.
 *
 * A confirmed change, to the persona's own value or to the top-level default
 * it inherits, takes effect at the persona's next Launch or at the next server
 * start, whichever comes first. Until then the persona keeps the reactions it
 * was started or last launched with. Every case runs production compositions
 * over the reload harness: the real launch path and lifecycle composition over
 * the stub agent-director row table, the real preparation and delivery engines
 * over the durable queue on the run's fake clock, and the delivery reporting
 * `server.ts` composes, with both acknowledgement stages
 * (`deliveryReporting`). Each reaction asserted is a `reactions.add` or
 * `reactions.remove` call on the persona's own Slack stub, on the persona's
 * own message.
 *
 * Covered elsewhere and not repeated here: the record matrix at each Launch
 * Call end, its no-end controls and the one-Persona-per-call cases
 * (launch-contract.test.ts), the record module itself
 * (persona-reactions.test.ts), and a reaction-only confirmation's
 * no-lifecycle evidence (reload-apply.test.ts).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { _resetAckTracker } from '../src/ack-tracker.ts'
import type { PersonaConfigInput, PersonaInput } from '../src/config.ts'
import { personaInstanceId } from '../src/persona-identity.ts'
import { _resetReactionsInForce, reactionsInForceOf, type ReactionsInForce } from '../src/persona-reactions.ts'
import { LAUNCH_RESUMED_UNREPORTED } from '../src/restart.ts'
import { cannedReadPaneResult } from './test-helpers/ad-results.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { queuePath, readQueue, slackInput } from './test-helpers/delivery-queue.ts'
import { threadFsControls } from './test-helpers/thread-memory.ts'
import { previewReload } from './test-helpers/reload-confirmation.ts'
import {
  makeReloadHarness,
  type AgentDirectorConversation,
  type ReloadHarness,
  type ReloadLifecycleRecord,
  type ReloadRun,
  type ReloadRunOptions,
} from './test-helpers/reload-harness.ts'
import { membershipPage } from './test-helpers/shared-channels.ts'
import { makeChannelMessage, type StubSlack } from './test-helpers/slack-stub.ts'
import { IDLE_PANE } from './test-helpers/working-row-panes.ts'

/** A configuration's top-level settings: everything but `personas`. */
type TopLevel = Partial<Omit<PersonaConfigInput, 'personas'>>

/** A persona's two reaction names, as its feedback on Slack shows them. */
interface Names {
  readonly queued: string
  readonly delivered: string
}

let h: ReloadHarness

beforeEach(() => {
  _resetReactionsInForce()
  _resetAckTracker()
  // Every persona gets its own claude_config_dir, so each launch has a known directory.
  h = makeReloadHarness({ personaConfigDirs: true })
})

afterEach(async () => {
  await h.cleanup()
  _resetReactionsInForce()
  _resetAckTracker()
})

/** The most virtual time one wait for receipt-backed delivery may drive `run.clock` (`run.delivery.until`). */
const DRIVE_LIMIT_MS = 60_000
/** Each case's wall-clock bound: up to two runs, each with real journal I/O and launches. */
const CASE_TIMEOUT_MS = 30_000
/** The sender of every message. */
const SENDER = 'U0RLDSENDER1'
/** The Slack app of charlie, the persona an apply adds (the harness gives start-time personas theirs). */
const CHARLIE_APP_ID = 'A0RLDCHARLIE'
/** The ts of each message a case sends. */
const TS = {
  first: '1700000600.000100',
  second: '1700000600.000200',
  queued: '1700000600.000300',
  after: '1700000600.000400',
  neighbour: '1700000600.000500',
} as const

/**
 * Every run's options, fresh for each run because the stub consumes its pane
 * answers: the real launch path (`spawnForPersona` over the row table, with
 * the real lifecycle composition); a start pass that meets a live row
 * reconnects it, and the reconnect's Enter registers the instance's MCP
 * session; the real delivery engines; and `server.ts`'s delivery reporting.
 */
function runOptions(extra: ReloadRunOptions = {}): ReloadRunOptions {
  return {
    realLaunch: true,
    onReconnectEnter: (_key, register) => { register() },
    agentDirector: { readPaneResults: [cannedReadPaneResult(IDLE_PANE)] },
    delivery: true,
    deliveryReporting: true,
    ...extra,
  }
}

function configOf(top: TopLevel, personas: PersonaInput[]): PersonaConfigInput {
  return { ...top, personas }
}

/** The persona's own channel (`h.persona` gives each name one, the same on every call). */
function ownChannel(name: string): string {
  return h.persona(name).channels![0]!.id
}

/** Each persona's MCP session registered and its own channel's membership verified, as a started instance has them. */
async function connect(run: ReloadRun, personas: readonly PersonaInput[]): Promise<void> {
  for (const persona of personas) {
    run.registerSession(persona.name)
    run.stub(persona.name).script.inventory.push(membershipPage(persona.channels!.map((c) => c.id)))
  }
  await run.membershipClock.runNext()
}

/** A started run whose first detection check finds nothing pending, its personas then connected. */
async function settled(run: ReloadRun, personas: readonly PersonaInput[]): Promise<ReloadRun> {
  await run.ticks.tick()
  expect(h.pendingExists()).toBe(false)
  await connect(run, personas)
  return run
}

/** A running server over `personas`: their files, the record and the configuration file written byte-equal, then a start with detection. */
async function running(top: TopLevel, personas: PersonaInput[], extra: ReloadRunOptions = {}): Promise<ReloadRun> {
  h.materialize(...personas)
  h.writeRecord(configOf(top, personas))
  h.writeConfig(configOf(top, personas))
  return settled(await h.startDetecting(runOptions(extra)), personas)
}

/** `SENDER`'s message `ts` in the persona's own channel, through its socket, the routing, intake and post-ack preparation. */
async function send(run: ReloadRun, name: string, ts: string): Promise<void> {
  const prepared = run.deliver(name, makeChannelMessage({ channel: ownChannel(name), user: SENDER, text: textAt(ts), ts }))
  // Acceptance finishes its real journal I/O before post-ack preparation asks Slack.
  await run.clock.flush()
  await prepared
}

/** The seqs the persona's engine reported delivered, in order. */
function itemsDelivered(run: ReloadRun, name: string): number[] {
  return run.delivery!.events.flatMap((e) => (e.type === 'item-delivered' && e.key === h.key(name) ? [e.seq] : []))
}

/** Drive receipt-backed delivery on the run's clock until the persona's item `seq` is delivered. */
async function deliverThrough(run: ReloadRun, name: string, seq: number): Promise<void> {
  await run.delivery!.until(() => itemsDelivered(run, name).includes(seq), DRIVE_LIMIT_MS)
}

/** Event-loop turns until `condition` holds (each reaction is an asynchronous Web API call), then assert it. */
async function until(condition: () => boolean): Promise<void> {
  for (let turn = 0; turn < 1000 && !condition(); turn++) await new Promise<void>((resolve) => setImmediate(resolve))
  expect(condition()).toBe(true)
}

/** Every reaction call on `stub` (every client of one persona's credentials in one run), as `<add|remove> <name> <channel> <ts>`, in call order. */
function reactionsShown(stub: StubSlack): string[] {
  return stub.callLog.flatMap((call) => {
    if (call.method !== 'reactions.add' && call.method !== 'reactions.remove') return []
    const { name, channel, timestamp } = call.args as { name: string; channel: string; timestamp: string }
    return [`${call.method === 'reactions.add' ? 'add' : 'remove'} ${name} ${channel} ${timestamp}`]
  })
}

/** Reaction calls on the persona's message `ts`, in its own channel. */
function on(name: string, ts: string, ...calls: string[]): string[] {
  return calls.map((call) => `${call} ${ownChannel(name)} ${ts}`)
}

/** A message's whole feedback: its Queued Reaction at intake, then, at its final receipt, that one removed and its Delivered Reaction added. */
function fedBack(name: string, ts: string, names: Names): string[] {
  return on(name, ts, `add ${names.queued}`, `remove ${names.queued}`, `add ${names.delivered}`)
}

/** Send the persona's message `ts`, then drive it to delivery: its whole feedback is on Slack once its stage calls settle. */
async function sendAndDeliver(run: ReloadRun, name: string, ts: string, seq: number): Promise<void> {
  const shown = reactionsShown(run.stub(name)).length
  await send(run, name, ts)
  await deliverThrough(run, name, seq)
  await until(() => reactionsShown(run.stub(name)).length === shown + 3)
}

function inForce(names: Names): ReactionsInForce {
  return { queued_ack_reaction: names.queued, ack_reaction: names.delivered }
}

/** The persona's Reactions In Force record alone: undefined when none is kept (no applied fallback). */
function recordOf(name: string): ReactionsInForce | undefined {
  return reactionsInForceOf(h.key(name), undefined)
}

/** The applied persona's Effective reactions. */
function appliedOf(run: ReloadRun, name: string): ReactionsInForce {
  const persona = run.serverConfig()!.personas.find((p) => p.key === h.key(name))!
  return { queued_ack_reaction: persona.queued_ack_reaction, ack_reaction: persona.ack_reaction }
}

/** The Queued Reaction name intake stored on the persona's item `seq`. */
function storedQueuedName(run: ReloadRun, name: string, seq: number) {
  return run.queue.items(h.key(name)).find((item) => item.accepted.seq === seq)?.accepted.queued_ack_reaction
}

/** The persona's item `seq` has its fixed parts. */
function isFixed(run: ReloadRun, name: string, seq: number): boolean {
  return run.queue.items(h.key(name)).find((item) => item.accepted.seq === seq)?.fixed !== undefined
}

/** The persona's agent-director instance calls from index `from`: `<verb> <result>`, a reuse spawn as `reuse-spawn`. */
function instanceCallsSince(run: ReloadRun, name: string, from: number): string[] {
  return run.composition!.instanceCallsOf(name).slice(from).map((c) => `${c.reuse === true ? 'reuse-spawn' : c.verb} ${c.result}`)
}

function launchesOf(run: ReloadRun, name: string): ReloadLifecycleRecord[] {
  return run.lifecycle.records.filter((r) => r.op === 'launch' && r.key === h.key(name))
}

/** Nothing failed or leaked: no delivery error, session-manager notice or Slack post, and no secret in anything captured. */
function quiet(run: ReloadRun): void {
  expect(run.delivery!.errors).toEqual([])
  expect(run.sessionNotices).toEqual([])
  expect(run.slackPosts()).toEqual([])
  assertNoLeak(run.captured())
}

/**
 * The operator's confirmation of `config`: detection writes the pending file,
 * everything the run captured (that file included) is leak checked while it
 * exists, then the confirmation renames it to the apply file, which the next
 * check applies. The case awaits `applying` and checks for leaks again after.
 */
async function confirmChecked(run: ReloadRun, config: PersonaConfigInput): Promise<{ applying: Promise<void> }> {
  await previewReload(h, run, config)
  h.confirm()
  return { applying: run.ticks.tick() }
}

/** Where the persona's engine typed its item `seq`: the distinct session and transcript its `sent` records name. */
function sentTo(name: string, seq: number): AgentDirectorConversation[] {
  const targets = new Map<string, AgentDirectorConversation>()
  for (const record of readQueue(h.stateDir, h.key(name))) {
    if (record.kind !== 'sent' || record.seq !== seq || !('session_id' in record)) continue
    targets.set(`${record.session_id} ${record.transcript_path}`, { sessionId: record.session_id, transcript: record.transcript_path })
  }
  return [...targets.values()]
}

/** The persona's conversation now (`h.conversationOf`): a nonempty session ID, and the transcript every one of its own messages so far was typed into. */
function conversationOf(name: string, ...seqs: number[]): AgentDirectorConversation {
  const conversation = h.conversationOf(name)
  expect(conversation).toBeDefined()
  expect(typeof conversation!.sessionId).toBe('string')
  expect(conversation!.sessionId.length).toBeGreaterThan(0)
  for (const seq of seqs) expect(sentTo(name, seq)).toEqual([conversation!])
  return conversation!
}

/** A conversation's transcript text now. */
function historyOf(conversation: AgentDirectorConversation): string {
  return readFileSync(conversation.transcript, 'utf8')
}

/** The message text `send` gives `ts`. */
function textAt(ts: string): string {
  return `the message at ${ts}`
}

/** One kind of confirmed change: bravo's own reactions, or the top-level defaults alpha and bravo both inherit. */
interface ReactionChange {
  readonly label: string
  /** The top-level settings before (1) and after (2) the change. */
  readonly top: (version: 1 | 2) => TopLevel
  /** bravo's own reaction settings before and after. */
  readonly bravo: (version: 1 | 2) => Partial<PersonaInput>
  /** alpha's own reaction settings, the same before and after. */
  readonly alpha: Partial<PersonaInput>
  /** bravo's Effective names before and after. */
  readonly bravoNames: (version: 1 | 2) => Names
  /** alpha's Effective names before and after: they change only when alpha inherits the changed defaults. */
  readonly alphaNames: (version: 1 | 2) => Names
}

const CHANGES: ReactionChange[] = [
  {
    label: "bravo's own queued_ack_reaction and ack_reaction",
    top: () => ({}),
    bravo: (v) => ({ queued_ack_reaction: `bravo_queued_${v}`, ack_reaction: `bravo_done_${v}` }),
    alpha: { queued_ack_reaction: 'alpha_queued', ack_reaction: 'alpha_done' },
    bravoNames: (v) => ({ queued: `bravo_queued_${v}`, delivered: `bravo_done_${v}` }),
    alphaNames: () => ({ queued: 'alpha_queued', delivered: 'alpha_done' }),
  },
  {
    label: 'the top-level queued_ack_reaction and ack_reaction that alpha and bravo inherit',
    top: (v) => ({ queued_ack_reaction: `top_queued_${v}`, ack_reaction: `top_done_${v}` }),
    bravo: () => ({}),
    alpha: {},
    bravoNames: (v) => ({ queued: `top_queued_${v}`, delivered: `top_done_${v}` }),
    alphaNames: (v) => ({ queued: `top_queued_${v}`, delivered: `top_done_${v}` }),
  },
]

describe('delivery reporting in a running server', () => {
  test('one failed queue append produces one message-not-saved diagnostic with count 1', async () => {
    const io = threadFsControls(h.stateDir)
    const run = await running({}, [h.persona('alpha')], { threadMemory: { queueFs: io.fs } })
    io.fail('writeSync', 'alpha', { times: 1, match: path => path === queuePath(h.stateDir) })

    const result = await run.queue.accept(h.key('alpha'), slackInput())
    expect(result.status).toBe('failed')
    expect(run.queueEvents.filter(event => event.type === 'store-failed')).toHaveLength(1)
    const failed = run.logs.filter(line => line.includes('message-not-saved'))
    expect(failed).toHaveLength(1)
    expect(failed[0]).toContain('count=1 ')
    assertNoLeak(run.captured())
  })

  test('one reconnect makes one restoration pass and retries the failed queued reaction', async () => {
    const run = await running({}, [h.persona('alpha', { queued_ack_reaction: 'eyes' })], {
      slack: { alpha: { reactionsAdd: [{ kind: 'platform', error: 'invalid_name' }] } },
    })
    const key = h.key('alpha')
    await send(run, 'alpha', TS.queued)
    await run.acksSettled()
    expect(reactionsShown(run.stub('alpha'))).toEqual(on('alpha', TS.queued, 'add eyes'))

    // A successful retry can hide a second pass through the ack tracker's deduplication.
    // Count the queue scans during a single reconnect and verify the new up notification.
    const { manager, statuses } = run.connections
    const before = statuses.length
    const items = run.queue.items
    let scans = 0
    run.queue.items = k => {
      if (k === key) scans++
      return items(k)
    }
    try {
      const tokens = run.connections.tokens(run.connections.p('alpha'))
      expect((await manager.reconnectCredentials(key, tokens)).kind).toBe('swapped')
    } finally {
      run.queue.items = items
    }
    expect(statuses.slice(before).map(([k, status]) => [k, status.state])).toEqual([[key, 'up']])
    expect(scans).toBe(1)
    await run.acksSettled()
    expect(reactionsShown(run.stub('alpha'))).toEqual(on('alpha', TS.queued, 'add eyes', 'add eyes'))
    quiet(run)
  })
})

describe("a confirmed reaction change reaches Slack at bravo's next Launch: a same-conversation resume of the same instance", () => {
  test.each(CHANGES)(
    "$label change: bravo's messages keep the started names until the resume; a message queued before it keeps its queued name and gets the new delivered name; later messages get the new names; alpha keeps its record",
    async (change) => {
      const alpha = h.persona('alpha', change.alpha)
      const bravo = h.persona('bravo', change.bravo(1))
      const run = await running(change.top(1), [alpha, bravo])
      const bravoKey = h.key('bravo')
      const [started, next] = [change.bravoNames(1), change.bravoNames(2)]
      const alphaStarted = change.alphaNames(1)
      expect(recordOf('bravo')).toEqual(inForce(started))
      expect(recordOf('alpha')).toEqual(inForce(alphaStarted))

      // Before the change: the start record's names.
      await sendAndDeliver(run, 'bravo', TS.first, 1)
      expect(reactionsShown(run.stub('bravo'))).toEqual(fedBack('bravo', TS.first, started))

      // The confirmed change is applied at once and launches nothing.
      const callsFrom = run.composition!.instanceCallsOf('bravo').length
      const { applying } = await confirmChecked(run, configOf(change.top(2), [alpha, h.persona('bravo', change.bravo(2))]))
      await applying
      expect(appliedOf(run, 'bravo')).toEqual(inForce(next))
      expect(appliedOf(run, 'alpha')).toEqual(inForce(change.alphaNames(2)))
      expect(instanceCallsSince(run, 'bravo', callsFrom)).toEqual([])
      expect(recordOf('bravo')).toEqual(inForce(started))

      // After the change and before any Launch: still the started names.
      await sendAndDeliver(run, 'bravo', TS.second, 2)
      expect(reactionsShown(run.stub('bravo')).slice(3)).toEqual(fedBack('bravo', TS.second, started))

      // A message queued, and not yet delivered, before the Launch: intake stored the started queued name.
      await send(run, 'bravo', TS.queued)
      await until(() => reactionsShown(run.stub('bravo')).length === 7)
      expect(reactionsShown(run.stub('bravo')).slice(6)).toEqual(on('bravo', TS.queued, `add ${started.queued}`))
      expect(storedQueuedName(run, 'bravo', 3)).toBe(started.queued)
      expect(itemsDelivered(run, 'bravo')).toEqual([1, 2])

      // bravo's instance ends; its next Launch resumes the same instance and conversation. (No engine
      // turn runs while the row reads ended, so delivery never sees an ended life.) Its conversation so far:
      // one session, and the transcript both delivered messages were typed into.
      const conversation = conversationOf('bravo', 1, 2)
      const history = historyOf(conversation)
      expect(history).toContain(textAt(TS.first))
      expect(history).not.toContain(textAt(TS.queued))
      h.seedRow(bravo, { state: 'ended' })
      expect(await run.relaunch('bravo')).toBe(LAUNCH_RESUMED_UNREPORTED)
      expect(instanceCallsSince(run, 'bravo', callsFrom)).toEqual(['spawn ErrInstanceIdCollision', 'resume ok'])
      expect(run.composition!.agentDirector.resumeCalls.map((call) => call.instance_id)).toEqual([personaInstanceId(bravoKey)])
      expect(h.rowOf('bravo')).toMatchObject({ state: 'waiting' })
      expect(h.conversationOf('bravo')).toEqual(conversation)
      // The Launch Call's end replaced bravo's record with the Persona it launched with; alpha's is untouched.
      expect(recordOf('bravo')).toEqual(inForce(next))
      expect(recordOf('alpha')).toEqual(inForce(alphaStarted))

      // The resumed instance reports in; the queued message is delivered on the same conversation, appended
      // to its history: its started queued name removed, the new delivered name added.
      run.registerSession('bravo')
      await deliverThrough(run, 'bravo', 3)
      await until(() => reactionsShown(run.stub('bravo')).length === 9)
      expect(reactionsShown(run.stub('bravo')).slice(6)).toEqual(
        on('bravo', TS.queued, `add ${started.queued}`, `remove ${started.queued}`, `add ${next.delivered}`),
      )
      expect(conversationOf('bravo', 3)).toEqual(conversation)
      expect(historyOf(conversation).startsWith(history)).toBe(true)
      expect(historyOf(conversation).slice(history.length)).toContain(textAt(TS.queued))
      expect(run.delivery!.transcripts('bravo')).toEqual([conversation.transcript])

      // A message after the Launch: the new names throughout.
      await sendAndDeliver(run, 'bravo', TS.after, 4)
      expect(reactionsShown(run.stub('bravo')).slice(9)).toEqual(fedBack('bravo', TS.after, next))

      // alpha, never launched again, keeps the names it started with, even where it inherits the changed defaults.
      await sendAndDeliver(run, 'alpha', TS.neighbour, 1)
      expect(reactionsShown(run.stub('alpha'))).toEqual(fedBack('alpha', TS.neighbour, alphaStarted))
      expect(reactionsShown(run.stub('bravo'))).toHaveLength(12)
      expect(itemsDelivered(run, 'bravo')).toEqual([1, 2, 3, 4])
      quiet(run)
    },
    CASE_TIMEOUT_MS,
  )
})

describe('a confirmed reaction change reaches Slack at the next server start, which keeps each instance and its conversation', () => {
  test.each(CHANGES)(
    "$label change, then a plain restart: the start records the resolved names before any bring-up; the restart reconnects the same rows; a message queued before it keeps its queued name and gets the new delivered name; later messages, and alpha's, get the names the start resolved",
    async (change) => {
      const alpha = h.persona('alpha', change.alpha)
      const bravo = h.persona('bravo', change.bravo(1))
      const first = await running(change.top(1), [alpha, bravo])
      const [started, next] = [change.bravoNames(1), change.bravoNames(2)]

      await sendAndDeliver(first, 'bravo', TS.first, 1)
      expect(reactionsShown(first.stub('bravo'))).toEqual(fedBack('bravo', TS.first, started))

      // The confirmed change, applied and launched nowhere: bravo keeps its started record.
      const changed = [alpha, h.persona('bravo', change.bravo(2))]
      const { applying } = await confirmChecked(first, configOf(change.top(2), changed))
      await applying
      expect(recordOf('bravo')).toEqual(inForce(started))

      // A message queued, and fixed by post-ack preparation, before the restart; it is not delivered.
      await send(first, 'bravo', TS.second)
      await until(() => reactionsShown(first.stub('bravo')).length === 4 && isFixed(first, 'bravo', 2))
      expect(reactionsShown(first.stub('bravo')).slice(3)).toEqual(on('bravo', TS.second, `add ${started.queued}`))
      expect(storedQueuedName(first, 'bravo', 2)).toBe(started.queued)
      expect(itemsDelivered(first, 'bravo')).toEqual([1])
      const rows = { alpha: h.rowOf('alpha'), bravo: h.rowOf('bravo') }
      // bravo's conversation before the restart: one session, and the transcript its first message was typed into.
      const conversation = conversationOf('bravo', 1)
      const history = historyOf(conversation)
      expect(history).toContain(textAt(TS.first))
      expect(history).not.toContain(textAt(TS.second))
      quiet(first)
      await first.stop()

      // A plain server restart over the same directories. A new process starts with no acknowledgement
      // state; the harness keeps that module's state across runs, so the case clears it. Slack still shows
      // the started queued name on the queued message, so it answers the new process's add of that name
      // `already_reacted`.
      _resetAckTracker()
      let atBringUp: Record<'alpha' | 'bravo', ReactionsInForce | undefined> | undefined
      const second = await h.startDetecting(runOptions({
        beforeStartBringUp: () => { atBringUp = { alpha: recordOf('alpha'), bravo: recordOf('bravo') } },
        slack: { bravo: { reactionsAdd: [{ kind: 'platform', error: 'already_reacted' }] } },
      }))
      // main()'s last start step (`deliveryPreparation.recover()` in server.ts): the preparation reports
      // every open item received, which runs its queued stage with its stored name, and wakes its engine.
      // The start itself wakes only items already sent, and the message queued before the restart was not.
      await second.prepareQueued()
      await settled(second, changed)
      // Each record was set from the resolved configuration before any bring-up, queue or replay callback ran.
      expect(atBringUp).toEqual({ alpha: inForce(change.alphaNames(2)), bravo: inForce(next) })
      // The start pass met each live row and reconnected it: no Launch, the same instance, row and conversation.
      for (const name of ['alpha', 'bravo']) {
        expect(launchesOf(second, name)).toEqual([{ op: 'launch', key: h.key(name), via: 'start', action: 'reconnected' }])
        expect(instanceCallsSince(second, name, 0)).toEqual(['spawn ErrInstanceIdCollision'])
      }
      expect({ alpha: h.rowOf('alpha'), bravo: h.rowOf('bravo') }).toEqual(rows)
      expect(recordOf('bravo')).toEqual(inForce(next))

      // The message queued before the restart, delivered by the new process through bravo's own new client
      // on the same conversation: the same session, and the same transcript, its history from before the
      // restart kept and the message appended after it. The new process's queued stage asked for the stored
      // started name (Slack already showed it), and at the final receipt that name was removed and the new
      // delivered name added.
      await deliverThrough(second, 'bravo', 2)
      expect(conversationOf('bravo', 2)).toEqual(conversation)
      expect(historyOf(conversation).startsWith(history)).toBe(true)
      expect(historyOf(conversation).slice(history.length)).toContain(textAt(TS.second))
      expect(second.delivery!.transcripts('bravo')).toEqual([conversation.transcript])
      await until(() => reactionsShown(second.stub('bravo')).length === 3)
      expect(reactionsShown(second.stub('bravo'))).toEqual(
        on('bravo', TS.second, `add ${started.queued}`, `remove ${started.queued}`, `add ${next.delivered}`),
      )

      // A message after the start: the new names throughout.
      await sendAndDeliver(second, 'bravo', TS.after, 3)
      expect(reactionsShown(second.stub('bravo')).slice(3)).toEqual(fedBack('bravo', TS.after, next))
      // alpha's first message after the start: the names the start resolved for it.
      await sendAndDeliver(second, 'alpha', TS.neighbour, 1)
      expect(reactionsShown(second.stub('alpha'))).toEqual(fedBack('alpha', TS.neighbour, change.alphaNames(2)))

      // The stopped run's clients made no call after the stop.
      expect(reactionsShown(first.stub('bravo'))).toHaveLength(4)
      expect(reactionsShown(first.stub('alpha'))).toEqual([])
      expect(itemsDelivered(second, 'bravo')).toEqual([2, 3])
      quiet(second)
    },
    CASE_TIMEOUT_MS,
  )
})

describe('a persona a confirmed apply adds has no record until its first Launch Call ends, and its feedback meanwhile uses its Effective values', () => {
  test(
    "charlie, added with its own Queued Reaction and the inherited Delivered Reaction: a message stored while its spawn is held gets charlie's own queued name; the Launch Call's end records its Effective values; at the final receipt the inherited delivered name; alpha untouched",
    async () => {
      const top = { queued_ack_reaction: 'top_queued', ack_reaction: 'top_done' }
      const alpha = h.persona('alpha', { queued_ack_reaction: 'alpha_queued', ack_reaction: 'alpha_done' })
      const run = await running(top, [alpha])
      const charlie = h.persona('charlie', { queued_ack_reaction: 'charlie_queued' })
      const charlieKey = h.key('charlie')
      const charlieId = personaInstanceId(charlieKey)
      const effective: Names = { queued: 'charlie_queued', delivered: 'top_done' }
      // charlie's first credentials file, written while the run is live, registers its own Slack stub. Its
      // app ID lets membership verify the installation, as the start-time personas' stubs have one; without
      // it the scan's revalidation opens a second connection and retires it.
      h.rotateCredentials(charlie, { slack: { appId: CHARLIE_APP_ID } })
      h.makeWorkingDirectory(charlie)

      const spawns = run.composition!.holdSpawns((id) => id === charlieId)
      let applying: Promise<void> = Promise.resolve()
      try {
        applying = (await confirmChecked(run, configOf(top, [alpha, charlie]))).applying
        await spawns.entered(charlieId)
        expect(appliedOf(run, 'charlie')).toEqual(inForce(effective))
        expect(recordOf('charlie')).toBeUndefined()

        // charlie's connection is up while its first Launch Call is held; its channel's membership is then
        // verified on that same connection.
        const label = h.credentialsLabel('charlie')
        const connected = [`built ${label}`, `started ${label}`, `connected ${label}`]
        expect(run.socketActivity('charlie')).toEqual(connected)
        expect(run.isUp('charlie')).toBe(true)
        run.stub('charlie').script.inventory.push(membershipPage([ownChannel('charlie')]))
        run.membershipScanner.request(charlieKey)
        await run.membershipClock.runNext()
        expect(run.socketActivity('charlie')).toEqual(connected)

        // A message stored before any Launch Call end: intake stores, and the queued stage shows, charlie's own name.
        await send(run, 'charlie', TS.first)
        expect(storedQueuedName(run, 'charlie', 1)).toBe(effective.queued)
        await until(() => reactionsShown(run.stub('charlie')).length === 1)
        expect(reactionsShown(run.stub('charlie'))).toEqual(on('charlie', TS.first, `add ${effective.queued}`))
        expect(recordOf('charlie')).toBeUndefined()

        // The Launch Call returns: its end records the Persona charlie launched with.
        spawns.release(charlieId)
        await applying
        expect(instanceCallsSince(run, 'charlie', 0)).toEqual(['spawn ok'])
        expect(recordOf('charlie')).toEqual(inForce(effective))

        run.registerSession('charlie')
        await deliverThrough(run, 'charlie', 1)
        await until(() => reactionsShown(run.stub('charlie')).length === 3)
        expect(reactionsShown(run.stub('charlie'))).toEqual(fedBack('charlie', TS.first, effective))

        expect(reactionsShown(run.stub('alpha'))).toEqual([])
        expect(recordOf('alpha')).toEqual(inForce({ queued: 'alpha_queued', delivered: 'alpha_done' }))
        quiet(run)
      } finally {
        spawns.releaseAll()
        await applying
      }
    },
    CASE_TIMEOUT_MS,
  )
})
