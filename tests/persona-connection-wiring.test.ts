import { expectResolution } from './test-helpers/promise-assertions.ts'
import { personaInputOf, requireSupportedPersona } from './test-helpers/persona-config.ts'
import { createPersonaUpPredicate } from '../src/persona-start.ts'

test('the up predicate checks current eligibility even with stale serving and bring-up facts', () => {
  let eligible = true
  const up = createPersonaUpPredicate({ status: () => ({ state: 'up', identity: { botUserId: 'U_REFUSED_TEST', botId: 'B_REFUSED_TEST' } }) }, {
    isUp: () => true, isApplied: () => true, isEligible: () => eligible,
  })
  expect(up('alpha')).toBe(true)
  eligible = false
  expect(up('alpha')).toBe(false)
  const throwing = createPersonaUpPredicate({ status: () => ({ state: 'up', identity: { botUserId: 'U_REFUSED_TEST', botId: 'B_REFUSED_TEST' } }) }, {
    isUp: () => true, isApplied: () => true, isEligible: () => { throw new Error('unavailable declaration') },
  })
  expect(throwing('alpha')).toBe(false)
})
import { cannedDecideResult } from './test-helpers/agent-director-stub.ts'
/**
 * persona-connection-wiring.test.ts — Each persona's connection feeds its own
 * pipeline and click handler, and the server's Slack seams resolve to the
 * persona's own clients (wiring with
 * with to).
 *
 * for a `message` and an `app_mention`,
 * the envelope's `is_ext_shared_channel` reaches the routing intake exactly as
 * the envelope carried it in each of its four forms (`false`, `true`, a
 * non-boolean, absent, which arrives as absent), with no other envelope field;
 * a flag set only on the event arrives as absent; and the RAW intake line has
 * the same text for every form, in its 0.11.1 format, with no envelope field.
 * How the routing uses the flag is covered in tests/persona-routing.test.ts
 * and tests/delivery-decision-fungible.test.ts.
 *
 * SR-1.3: a `reaction_added` or `reaction_removed` event goes to the reaction
 * intake (`receiveReaction`) once, with the event and its own ack unchanged,
 * the receiving persona's key and the envelope flag in each of its forms; the
 * router writes no RAW line for it and never acks it for the intake. Over the
 * real routing, the reaction decision asks the manager's own Run Bot
 * Identities. How the intake decides, stores and acks is covered in
 * tests/persona-routing.test.ts.
 *
 * Code under test (never `src/server.ts`, which is only read as text):
 * - `src/persona-event-router.ts` `createPersonaEventRouter`: the handler the
 *   connection manager forwards every `message`, `app_mention`,
 *   `reaction_added`, `reaction_removed` and `interactive` event to, with the
 *   receiving persona's key;
 * - `src/persona-start.ts` `createPersonaClientLookup` (`clientFor`, whose
 *   serving rule is driven through the real manager's statuses),
 *   `createPersonaIdentityLookup` and `createPersonaUpFlushListener`;
 * - `src/message-archive.ts` `createPersonaNameResolverSource` and
 *   `createPersonaArchiveWriter`.
 *
 * Real collaborators: the connection manager (`persona-connections.ts`) over
 * the shared stub factory and a fake clock
 * (`tests/test-helpers/persona-connection-harness.ts`), `persona-routing.ts`
 * built as the server builds it
 * (`tests/test-helpers/persona-routing-managed.ts`), `handlePermissionClick`,
 * the permission poller, the persona notifier and the registry's session
 * server.
 *
 * Carries pinned here:
 * - section 7: each connection's receiver passes its own persona key, and one
 *   event no longer reaches every persona (the single-socket fan-out is gone);
 * - section 6: a click arriving on persona B's connection for A's prompt is not
 *   decided (real `handlePermissionClick`, receiving key B);
 * - section 3: `clientFor` serves on `up`, `lost` and a `reopen` retry, and
 *   nothing on `connecting`, a bring-up retry, `broken` (also after a refused
 *   reopen, where the manager still holds the Web client), `stopped`, an
 *   unknown key or dry run;
 * - section 3 / README "File attachment fails after a long wait": `reply`
 *   uploads go through the manager's long-lived client, built with the 30 s
 *   options;
 * - decisions 12 and 15: the production factory hands the socket logger
 *   of `socketModeClientOptions()` to the real
 *   `SocketModeClient` and its own `apps.connections.open` client. Against
 *   local stand-ins (port 0, fake tokens), a real client whose pings get no
 *   pong puts one or more copies of only the pong-timeout line in the
 *   persona's log, and one whose handshake is refused puts nothing there
 *   and nothing on the console from the library's ticket-bearing error lines.
 *   The production factory's real validation and long-lived WebClients hold
 *   their redacting logger, so a Slack warning holding an upload URL and a
 *   fake token reaches the console with both replaced;
 * - section 2: a persona's held notices are flushed on its transition to `up`,
 *   and only that persona's (the hold-and-flush walk-through is in
 *   tests/persona-bringup.test.ts).
 *
 * The server's own wiring of these seams (`main()` and module scope) is
 * audited in tests/server-startup-wiring.test.ts.
 *
 * Isolation: every path is under a `mkdtempSync` directory
 * removed after each test; `SLACK_STATE_DIR` points into it for the trail;
 * `SLACK_DRY_RUN` is cleared for the tool cases and restored. Tokens are
 * sentinel-bearing fakes; captured log lines are leak-checked. No server is
 * started and nothing reaches Slack.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'bun:sqlite'
import type { Client as AdClient, DecideParams } from 'agent-director'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { SocketModeClient, type Logger } from '@slack/socket-mode'
import { WebClient, WebClientEvent, retryPolicies, type WebClientOptions } from '@slack/web-api'
import * as slackRetryPolicy from '../src/persona-slack-clients.ts'
import { watchWebClientAuth } from '../src/persona-web-api-watch.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'

import type { Persona } from '../src/config.ts'
import { createChannelDeliveryStore } from '../src/channel-delivery.ts'
import { makeSharedAuthority } from './test-helpers/shared-channels.ts'
import { observedMembership } from './test-helpers/persona-routing-harness.ts'
import { credentialsFilesToProtect, DEFAULT_REPLY_CHUNK_LIMIT, DEFAULT_REPLY_CHUNK_MODE } from '../src/config.ts'
import { assertSendable } from '../src/lib.ts'
import { createPersonaEventRouter, type PersonaEventRouterDeps } from '../src/persona-event-router.ts'
import { createPersonaUpFlushListener } from '../src/persona-start.ts'
import {
  dryRunPersonaIdentity,
  type PersonaConnectionStatus,
  type PersonaSocketEventName,
  type PersonaSocketEventPayload,
} from '../src/persona-connections.ts'
import {
  PRODUCTION_SLACK_CLIENT_FACTORY,
  longLivedWebClientOptions,
  socketModeClientOptions,
  validationWebClientOptions,
} from '../src/persona-slack-clients.ts'
import type { PersonaRouting } from '../src/persona-routing.ts'
import { createPersonaNotifier } from '../src/persona-notifier.ts'
import { encodePermissionActionId } from '../src/permission-action-id.ts'
import { ALREADY_ANSWERED_PROMPT_TEXT, NO_OPEN_REQUEST_TEXT, handlePermissionClick } from '../src/permission-click-handler.ts'
import { RELAY_FALLEN_BACK_TEXT } from '../src/permission-notices.ts'
import { SLACK_SECTION_TEXT_MAX, _resetPollerState, getLivePermission, stopPermissionPoller } from '../src/permission-poller.ts'
import { _resetTrailFdForTests } from '../src/permission-trail.ts'
import { _resetOutageState, initOutageState } from '../src/outage-state.ts'
import {
  ID_ONLY_NAME_RESOLVER,
  createPersonaArchiveWriter,
  createPersonaNameResolverSource,
  openArchiveDatabase,
  type NameResolverWebClient,
} from '../src/message-archive.ts'
import { createSessionServer, registerSession, type SessionToolDeps } from '../src/registry.ts'
import { consumeAck } from '../src/ack-tracker.ts'
import { personaInstanceId, renderPersonaRef } from '../src/persona-identity.ts'
import { makeConnectionHarness, type ConnectionHarness } from './test-helpers/persona-connection-harness.ts'
import type { PersonaSpec } from './test-helpers/persona-config.ts'
import {
  ENVELOPE_FLAG_FORMS,
  makeAppMention,
  makeChannelMessage,
  makeReaction,
  makeStubSlack,
  type EnvelopeFlagForm,
  type SlackEvent,
} from './test-helpers/slack-stub.ts'
import {
  makeTrailCapture,
  posts,
  slackCalls,
  startManualPoller,
  updates,
  type TrailCapture,
} from './test-helpers/permission-relay-harness.ts'
import {
  NEVER_FIRE_RESTART_DELAY_S,
  makeRestartDeps,
  makeSessionServer,
  makeTransport,
  resetRoutingState,
  waitFor,
} from './test-helpers/persona-routing-harness.ts'
import { initRestart } from '../src/restart.ts'
import { cannedGetPermissionResponse, cannedGetResultPlural, cannedListRow, cannedPermissionRequest, errAlreadyDecided, errNoOpenPermissionRequest, errRelayFallenBack } from './test-helpers/agent-director-stub.ts'
import {
  APP_TOKEN_PREFIX,
  BOT_TOKEN_PREFIX,
  LEAK_SENTINEL,
  REDACTED_SENTINEL_TAIL,
  assertNoLeak,
  fakeToken,
  sentinelInMessage,
} from './test-helpers/credentials.ts'
import { makeManagedRouting } from './test-helpers/persona-routing-managed.ts'
import { outputDuringAsync, socketLogLine, ticketUrl } from './test-helpers/slack-logger-probes.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ALPHA = 'Alpha Bot'
const BETA = 'Beta Bot'
/** A's home channel (`all`), A's prompt destination. */
const CA = 'C0WIREA01'
/** B's home channel (`all`), B's prompt destination. */
const CB = 'C0WIREB01'
/** A channel both personas hear (`all` for both). */
const CS = 'C0WIRESH1'
/** A request token (UUIDv4 shape, as the action-ID regex needs). */
const REQUEST_TOKEN = '44444444-4444-4444-8444-444444444444'
const CLICKER = 'U0CLICKER1'
const PROMPT_TS = '1700000000.777777'

/**
 * A thrown error's message: `text`, then the leak marker only inside a fake
 * token and a Socket Mode ticket URL (`sentinelInMessage`), the shapes
 * `redactSlackLogText` replaces. A log line keeps the message, so it shows
 * the marker only if redaction is skipped.
 */
function markedMessage(text: string): string {
  return `${text} (${sentinelInMessage('thrown')})`
}

/** The `message="…"` field a log line carries for `markedMessage(text)`: both shapes redacted. */
function redactedMessageField(text: string): string {
  return `message="${text} (${REDACTED_SENTINEL_TAIL})"`
}

const SPECS: PersonaSpec[] = [
  { name: ALPHA, channels: [{ id: CA, delivery: 'all' }, { id: CS, delivery: 'all' }], permission_prompts: CA },
  { name: BETA, channels: [{ id: CB, delivery: 'all' }, { id: CS, delivery: 'all' }], permission_prompts: CB },
]

let dir: string
let consoleLines: string[]
let consoleSpy: ReturnType<typeof spyOn>
let harnesses: ConnectionHarness[]
let savedStateDir: string | undefined
let savedDryRun: string | undefined
let openDbs: Database[]
let openClients: Client[]
let managedRoutings: ReturnType<typeof makeManagedRouting>[]

beforeAll(() => {
  savedStateDir = process.env['SLACK_STATE_DIR']
})

afterAll(() => {
  if (savedStateDir === undefined) delete process.env['SLACK_STATE_DIR']
  else process.env['SLACK_STATE_DIR'] = savedStateDir
  _resetTrailFdForTests()
})

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'persona-connection-wiring-')))
  // The default permission trail (poller) writes under SLACK_STATE_DIR: keep it in the temp dir.
  process.env['SLACK_STATE_DIR'] = join(dir, 'state')
  _resetTrailFdForTests()
  savedDryRun = process.env['SLACK_DRY_RUN']
  delete process.env['SLACK_DRY_RUN']
  harnesses = []
  openDbs = []
  openClients = []
  managedRoutings = []
  resetRoutingState()
  initRestart(makeRestartDeps({ restartDelayS: NEVER_FIRE_RESTART_DELAY_S }))
  consoleLines = []
  consoleSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleLines.push(args.map(String).join(' '))
  })
})

afterEach(async () => {
  try {
    for (const h of harnesses.splice(0)) {
      await h.manager.stopAll()
      assertNoLeak({ lines: h.lines }, 'manager lines')
    }
    for (const managed of managedRoutings.splice(0)) await managed.close()
    for (const client of openClients.splice(0)) await client.close()
    for (const db of openDbs.splice(0)) db.close()
    stopPermissionPoller()
    _resetPollerState()
    _resetOutageState()
    resetRoutingState()
  } finally {
    consoleSpy.mockRestore()
    if (savedDryRun === undefined) delete process.env['SLACK_DRY_RUN']
    else process.env['SLACK_DRY_RUN'] = savedDryRun
    _resetTrailFdForTests()
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A two-persona harness (A, B) tracked for cleanup. */
function harness(opts: Parameters<typeof makeConnectionHarness>[2] = {}): ConnectionHarness & { A: Persona; B: Persona } {
  const h = makeConnectionHarness(SPECS, dir, opts)
  harnesses.push(h)
  return Object.assign(h, { A: h.p(ALPHA), B: h.p(BETA) })
}

/** Real shared choices and independent current membership for the routing
 * consumers. Configured channels alone never authorize intake. */
function managedRouting(h: ConnectionHarness, opts: Parameters<typeof makeManagedRouting>[2] = {}) {
  const config = h.config!
  const store = createChannelDeliveryStore(makeSharedAuthority(dir, {
    ...config, personas: config.personas.map(requireSupportedPersona).map(personaInputOf),
  }))
  const managed = makeManagedRouting(h, dir, {
    getChannelDelivery: () => store,
    membership: observedMembership({ [h.p(ALPHA).key]: [CA, CS], [h.p(BETA).key]: [CB, CS] }),
    ...opts,
  })
  managedRoutings.push(managed)
  return managed
}

/** Bring A and B up; both must be up. */
async function bringUpBoth(h: ConnectionHarness & { A: Persona; B: Persona }): Promise<void> {
  for (const p of [h.A, h.B]) expect(await h.bringUp(p)).toMatchObject({ state: 'up' })
}

/** The router's routing intakes: `receive` for messages and mentions, `receiveReaction` for reactions. */
type RouterIntakes = Pick<PersonaRouting, 'receive' | 'receiveReaction'>

/** One intake call a recording intake saw. */
interface IntakeCall {
  event: unknown
  key: unknown
}

/**
 * An intake that records each call (event and the receiver argument as given)
 * and acks: `calls` for `receive`, `reactions` for `receiveReaction`, kept
 * apart so a delegation to the wrong one shows.
 */
function recordingIntake(): RouterIntakes & { calls: IntakeCall[]; reactions: IntakeCall[] } {
  const calls: IntakeCall[] = []
  const reactions: IntakeCall[] = []
  return {
    calls,
    reactions,
    receive: async (event, ack, key) => {
      calls.push({ event, key })
      await ack()
    },
    receiveReaction: async (event, ack, key) => {
      reactions.push({ event, key })
      await ack()
    },
  }
}

/** One intake call the flag-recording intake saw. */
interface FlagIntakeCall {
  event: unknown
  /** The second argument, as given. */
  ack: unknown
  key: unknown
  /** The fourth argument, the envelope flag: undefined when absent. */
  flag: unknown
  provenance: Parameters<PersonaRouting['receive']>[4]
  /** How many arguments the call had. */
  arity: number
  /** Every argument but the ack, for the no-envelope-field checks. */
  data: unknown[]
}

/**
 * An intake that records each call with every argument as given (the envelope
 * flag included), `calls` for `receive` and `reactions` for
 * `receiveReaction`, and acks; with `ackReactions: false` the reaction intake
 * never acks, so any ack the envelope gets is the router's.
 */
function flagIntake({ ackReactions = true } = {}): RouterIntakes & { calls: FlagIntakeCall[]; reactions: FlagIntakeCall[] } {
  const calls: FlagIntakeCall[] = []
  const reactions: FlagIntakeCall[] = []
  const recorder = (into: FlagIntakeCall[], acks: boolean) =>
    async (...args: Parameters<PersonaRouting['receive']> | Parameters<PersonaRouting['receiveReaction']>): Promise<void> => {
      const [event, ack, key, flag] = args
      // Only `receive` takes the issuing connection's provenance, as its fifth argument.
      const provenance = (args as unknown[])[4] as FlagIntakeCall['provenance']
      into.push({ event, ack, key, flag, provenance, arity: args.length, data: args.filter((arg) => arg !== ack) })
      if (acks) await ack()
    }
  return { calls, reactions, receive: recorder(calls, true), receiveReaction: recorder(reactions, ackReactions) }
}

/** A Slack reaction event name the manager forwards. */
type ReactionEventName = Extract<PersonaSocketEventName, 'reaction_added' | 'reaction_removed'>
const REACTION_EVENTS: ReactionEventName[] = ['reaction_added', 'reaction_removed']

/** A person who reacts (no persona's bot). */
const REACTOR = 'U0WIREREACT'
/** The reacted message's ts. */
const REACTED_TS = '1700000000.888888'

/**
 * A reaction event on a message in `CS`: `overrides` replace its fields and
 * `item` its item's.
 */
function reactionEvent(type: ReactionEventName, overrides: Record<string, unknown> = {}, item: Record<string, unknown> = {}): SlackEvent {
  return makeReaction(type, {
    user: REACTOR,
    reaction: 'thumbsup',
    item_user: 'U0WIREBOTA',
    event_ts: '1700000001.000001',
    ...overrides,
  }, { channel: CS, ts: REACTED_TS, ...item })
}

/** One click-handler call a spy saw. */
interface ClickCall {
  actionId: string
  deps: Parameters<typeof handlePermissionClick>[1]
  context: Parameters<typeof handlePermissionClick>[2]
}

/** A click-handler spy answering `handled(actionId)` (default: not handled). */
function clickSpy(handled: (actionId: string) => boolean | Promise<boolean> = () => false): {
  calls: ClickCall[]
  handleClick: typeof handlePermissionClick
} {
  const calls: ClickCall[] = []
  return {
    calls,
    handleClick: async (actionId, deps, context) => {
      calls.push({ actionId, deps, context })
      return handled(actionId)
    },
  }
}

/** Build the event router over the harness's seams and plug it into the manager. */
function plugRouter(
  h: ConnectionHarness,
  routing: RouterIntakes,
  extra: Partial<PersonaEventRouterDeps> = {},
): { logs: string[]; trail: TrailCapture; router: ReturnType<typeof createPersonaEventRouter> } {
  const logs: string[] = []
  const trail = makeTrailCapture()
  const router = createPersonaEventRouter({
    routing,
    clientFor: h.clientFor,
    getPersona: (key) => h.getPersona(key),
    log: (line) => void logs.push(line),
    emitTrail: trail.emit,
    ...extra,
  })
  h.onEvent = router
  return { logs, trail, router }
}

/** A recording ack for a direct router call. */
function recordingAck(): { ack: PersonaSocketEventPayload['ack']; count: () => number } {
  let n = 0
  return { ack: async () => { n++ }, count: () => n }
}

/** An interactive `block_actions` payload with these action IDs. */
function blockActions(actionIds: readonly string[], channel = CA, messageBlocks?: unknown): Record<string, unknown> {
  return {
    type: 'block_actions',
    user: { id: CLICKER },
    channel: { id: channel },
    message: { ts: PROMPT_TS, ...(messageBlocks === undefined ? {} : { blocks: messageBlocks }) },
    actions: actionIds.map((action_id) => ({ action_id })),
  }
}

// ---------------------------------------------------------------------------
// `message` and `app_mention` on each connection
// ---------------------------------------------------------------------------

describe('each connection\'s inbound events reach the intake with its own persona key', () => {
  test.each<[PersonaSocketEventName, (overrides: Record<string, unknown>) => SlackEvent]>([
    ['message', (o) => makeChannelMessage(o)],
    ['app_mention', (o) => makeAppMention(o)],
  ])('a `%s` event on A\'s connection reaches the intake once, with A\'s key alone, and is acked once on A\'s socket; the same on B\'s names only B', async (eventName, build) => {
    const h = harness()
    await bringUpBoth(h)
    const intake = recordingIntake()
    const { logs } = plugRouter(h, intake)

    const onA = build({ channel: CS, text: 'first' })
    await h.stub(h.A).socket.deliver(onA)

    expect(intake.calls).toEqual([{ event: onA, key: h.A.key }])
    expect(intake.reactions).toEqual([])
    expect(h.stub(h.A).socket.acks).toHaveLength(1)
    expect(h.stub(h.B).socket.acks).toHaveLength(0)
    const raw = logs.filter((l) => l.startsWith(`[slack] RAW ${eventName} event`))
    expect(raw).toHaveLength(1)
    expect(raw[0]).toContain(`persona=${h.A.key}:`)

    const onB = build({ channel: CS, text: 'second' })
    await h.stub(h.B).socket.deliver(onB)

    expect(intake.calls.map((c) => c.key)).toEqual([h.A.key, h.B.key])
    expect(intake.calls[1]!.event).toEqual(onB)
    expect(h.stub(h.A).socket.acks).toHaveLength(1)
    expect(h.stub(h.B).socket.acks).toHaveLength(1)
    assertNoLeak({ logs })
  })

  test('the single-socket fan-out is gone: a message in a channel both personas hear (`all`), received on A\'s connection, reaches A\'s session only; the same on B\'s reaches B\'s only (real persona-routing)', async () => {
    const h = harness()
    await bringUpBoth(h)
    const { routing, logs, queue: sessions } = managedRouting(h)
    plugRouter(h, routing)

    const first = makeChannelMessage({ channel: CS, text: 'for whoever received it' })
    await h.stub(h.A).socket.deliver(first)

    expect(sessions.items(h.A.key).map(n => ({ channel: n.accepted.channel, ts: n.accepted.ts, key: n.accepted.key, text: n.accepted.text, via: n.accepted.via }))).toEqual([
      { channel: CS, ts: first.ts as string, key: { chat_id: CS, ts: first.ts as string }, text: first.text as string, via: 'receive_all_shared' },
    ])
    const acceptedA = structuredClone(sessions.items(h.A.key))
    expect(sessions.items(h.B.key)).toEqual([])
    // The user-name lookup ran on the receiving persona's client only.
    expect(h.stub(h.A).calls.usersInfo).toHaveLength(1)
    expect(slackCalls(h.stub(h.B))).toBe(1) // B's own auth.test at bring-up, nothing since
    expect(h.stub(h.A).socket.acks).toHaveLength(1)

    const second = makeChannelMessage({ channel: CS, text: 'again' })
    await h.stub(h.B).socket.deliver(second)

    expect(sessions.items(h.B.key).map(n => ({ channel: n.accepted.channel, ts: n.accepted.ts, key: n.accepted.key, text: n.accepted.text, via: n.accepted.via }))).toEqual([
      { channel: CS, ts: second.ts as string, key: { chat_id: CS, ts: second.ts as string }, text: second.text as string, via: 'receive_all_shared' },
    ])
    expect(sessions.items(h.A.key)).toEqual(acceptedA)
    expect(h.stub(h.B).calls.usersInfo).toHaveLength(1)
    expect(h.stub(h.B).socket.acks).toHaveLength(1)
    expect(h.stub(h.A).socket.acks).toHaveLength(1)
    assertNoLeak({ logs })
  })

  test('an event with no body is acked once and dropped: nothing is archived or delivered and no Slack call is made', async () => {
    const h = harness()
    await bringUpBoth(h)
    const archived: string[] = []
    const { routing, queue: sessions } = managedRouting(h, { archive: (key) => void archived.push(key) })
    const { router } = plugRouter(h, routing)
    const before = slackCalls(h.stub(h.A), h.stub(h.B))
    const ack = recordingAck()

    await router(h.A.key, 'message', { ack: ack.ack })

    expect(ack.count()).toBe(1)
    expect(archived).toEqual([])
    expect(sessions.keys().flatMap(key => sessions.items(key))).toEqual([])
    expect(slackCalls(h.stub(h.A), h.stub(h.B))).toBe(before)
  })

  test('an event name the router does not handle is acked once and ignored, even carrying a reaction event: neither intake, no click handler, no trail event', async () => {
    const h = harness()
    const intake = recordingIntake()
    const click = clickSpy()
    const { router, logs, trail } = plugRouter(h, intake, { handleClick: click.handleClick })
    const ack = recordingAck()

    await router(h.A.key, 'channel_created' as PersonaSocketEventName, {
      ack: ack.ack,
      event: reactionEvent('reaction_added'),
      body: blockActions([encodePermissionActionId('allow', personaInstanceId(h.A.key), REQUEST_TOKEN)]),
    })

    expect(ack.count()).toBe(1)
    expect(intake.calls).toEqual([])
    expect(intake.reactions).toEqual([])
    expect(click.calls).toEqual([])
    expect(trail.events).toEqual([])
    expect(logs).toEqual([`[slack] persona=${h.A.key}: ignoring unexpected channel_created event`])
  })

  test('a throw while handling A\'s event is logged with A\'s key and its message redacted, token-safely, never reaches the manager, and B\'s events are still delivered', async () => {
    const h = harness()
    await bringUpBoth(h)
    const intake = recordingIntake()
    // Throw for A only, with a code and a message carrying the marker in a token and a URL.
    const throwing: RouterIntakes = {
      receive: async (event, ack, key) => {
        if (key === h.A.key) throw Object.assign(new Error(markedMessage('boom')), { code: 'EBOOM' })
        return intake.receive(event, ack, key)
      },
      receiveReaction: intake.receiveReaction,
    }
    const { logs } = plugRouter(h, throwing)

    await h.stub(h.A).socket.deliver(makeChannelMessage({ channel: CS }))
    const onB = makeChannelMessage({ channel: CS })
    await h.stub(h.B).socket.deliver(onB)

    const failed = logs.filter((l) => l.includes('event handling failed'))
    expect(failed).toHaveLength(1)
    expect(failed[0]).toStartWith(`[slack] persona=${h.A.key}: message event handling failed: Error code=EBOOM`)
    expect(failed[0]).toContain(redactedMessageField('boom'))
    expect(intake.calls).toEqual([{ event: onB, key: h.B.key }])
    expect(h.stub(h.B).socket.acks).toHaveLength(1)
    // The router caught it: the manager logged no handler failure.
    expect(h.lines.filter((l) => l.includes('event handler failed'))).toEqual([])
    assertNoLeak({ logs, lines: h.lines })
  })

  test('a click handler throw is logged with the persona key, the action\'s place in the payload and its message redacted, token-safely', async () => {
    const h = harness()
    await bringUpBoth(h)
    const { logs } = plugRouter(h, recordingIntake(), {
      handleClick: async () => {
        throw new Error(markedMessage('click failed'))
      },
    })

    await h.stub(h.B).socket.deliverInteractive(blockActions(['foreign_action']))

    const failed = logs.filter((l) => l.includes('handling failed'))
    expect(failed).toHaveLength(1)
    expect(failed[0]).toStartWith(`[slack] persona=${h.B.key}: interactive action 1 of 1 handling failed: Error`)
    expect(failed[0]).toContain(redactedMessageField('click failed'))
    expect(h.lines.filter((l) => l.includes('event handler failed'))).toEqual([])
    assertNoLeak({ logs })
  })
})

describe('a throwing logger never skips an intake, an action or an ack (b.aos)', () => {
  /** Plug the router with a logger that records each line, then throws. */
  function plugThrowing(h: ConnectionHarness, routing: RouterIntakes, extra: Partial<PersonaEventRouterDeps> = {}) {
    const logs: string[] = []
    const plugged = plugRouter(h, routing, { log: (line) => { logs.push(line); throw new Error('log sink closed') }, ...extra })
    return { ...plugged, logs }
  }

  test.each<[PersonaSocketEventName, (overrides: Record<string, unknown>) => SlackEvent]>([
    ['message', (o) => makeChannelMessage(o)],
    ['app_mention', (o) => makeAppMention(o)],
  ])('a `%s` event still reaches the intake and is acked once after the RAW line throws', async (eventName, build) => {
    const h = harness()
    const intake = recordingIntake()
    const { router, logs } = plugThrowing(h, intake)
    const event = build({ channel: CS })
    const ack = recordingAck()

    expect(await expectResolution(router(h.A.key, eventName, { ack: ack.ack, event }) as Promise<void>)).toBeUndefined()

    expect(intake.calls).toEqual([{ event, key: h.A.key }])
    expect(ack.count()).toBe(1)
    expect(logs.filter((l) => l.startsWith(`[slack] RAW ${eventName} event`))).toHaveLength(1)
    assertNoLeak({ logs })
  })

  test('an unknown event name is still acked once', async () => {
    const h = harness()
    const intake = recordingIntake()
    const { router, logs } = plugThrowing(h, intake)
    const ack = recordingAck()

    expect(await expectResolution(router(h.A.key, 'channel_created' as PersonaSocketEventName, { ack: ack.ack }) as Promise<void>)).toBeUndefined()

    expect(ack.count()).toBe(1)
    expect(intake.calls).toEqual([])
    expect(intake.reactions).toEqual([])
    expect(logs).toEqual([`[slack] persona=${h.A.key}: ignoring unexpected channel_created event`])
  })

  test('an intake throw still resolves the handler, so the manager logs no handler failure', async () => {
    const h = harness()
    await bringUpBoth(h)
    const { logs } = plugThrowing(h, { receive: async () => { throw new Error('intake failed') }, receiveReaction: recordingIntake().receiveReaction })

    await h.stub(h.A).socket.deliver(makeChannelMessage({ channel: CS }))

    expect(logs.filter((l) => l.includes('message event handling failed'))).toHaveLength(1)
    expect(h.lines.filter((l) => l.includes('event handler failed'))).toEqual([])
    assertNoLeak({ logs, lines: h.lines })
  })

  test('a throw on action 1 still lets action 2 run, and the payload is acked once after both', async () => {
    const h = harness()
    const order: string[] = []
    const click = clickSpy((actionId) => {
      order.push(actionId)
      if (actionId === 'first_action') throw new Error('click failed')
      return true
    })
    const { router, logs } = plugThrowing(h, recordingIntake(), { handleClick: click.handleClick })

    expect(await expectResolution(router(h.A.key, 'interactive', {
      ack: async () => void order.push('ack'),
      body: blockActions(['first_action', 'second_action']),
    }) as Promise<void>)).toBeUndefined()

    expect(order).toEqual(['first_action', 'second_action', 'ack'])
    expect(logs.filter((l) => l.includes('interactive action 1 of 2 handling failed'))).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// the envelope flag at the intake
// ---------------------------------------------------------------------------

describe('the envelope flag reaches the intake exactly as sent, and the RAW line is unchanged', () => {
  /** A value carried only by envelope fields, so any of them reaching the intake or the RAW line shows. */
  const ENVELOPE_MARK = 'EC0WIREENVELOPEONLY'
  /** Envelope fields beside the flag, as Slack's Events API payload carries them, each holding the mark. */
  const MARKED_ENVELOPE = { event_context: ENVELOPE_MARK, authorizations: [{ team_id: ENVELOPE_MARK, is_bot: true }] }
  /** Texts only the envelope holds: the mark, the flag's name and the stub's default envelope values. */
  const ENVELOPE_ONLY_TEXTS = [ENVELOPE_MARK, 'is_ext_shared_channel', 'event_callback', 'A0STUB0001', 'Ev0STUB']

  type Build = (overrides: Record<string, unknown>) => SlackEvent
  const EVENTS: [PersonaSocketEventName, Build][] = [
    ['message', (o) => makeChannelMessage(o)],
    ['app_mention', (o) => makeAppMention(o)],
  ]
  /** Each flag form and the flag value the intake must receive for it (absent arrives as absent). */
  const FORMS: [EnvelopeFlagForm, unknown][] = [
    ['false', false],
    ['true', true],
    ['non-boolean', 'false'],
    ['absent', undefined],
  ]

  /** The intake's data arguments hold no envelope field: no envelope-only text in them. */
  function expectNoEnvelopeField(call: FlagIntakeCall): void {
    const text = JSON.stringify(call.data)
    for (const envelopeText of ENVELOPE_ONLY_TEXTS) expect(text).not.toContain(envelopeText)
  }

  test.each(EVENTS.flatMap(([eventName, build]) => FORMS.map(([form, flag]) => [eventName, form, flag, build] as const)))(
    'a `%s` event whose envelope flag is %s reaches the intake once with the event unchanged, the receiving persona\'s key and the flag exactly as sent, and nothing else of the envelope',
    async (_eventName, form, flag, build) => {
      const h = harness()
      await bringUpBoth(h)
      const intake = flagIntake()
      const { logs } = plugRouter(h, intake)
      const event = build({ channel: CS, text: `flag ${form}` })
      const sent = structuredClone(event)

      await h.stub(h.A).socket.deliver(event, { ...MARKED_ENVELOPE, ...ENVELOPE_FLAG_FORMS[form] })

      expect(intake.calls).toHaveLength(1)
      const [call] = intake.calls
      expect(call!.event).toBe(event)
      expect(call!.event).toEqual(sent)
      expect(call!.key).toBe(h.A.key)
      expect(call!.flag).toBe(flag)
      expect(call!.arity).toBe(5)
      expect(call!.provenance).toEqual({ ...h.manager.provenance(h.A.key)!, isCurrent: expect.any(Function) })
      expect(call!.provenance?.isCurrent()).toBe(true)
      expectNoEnvelopeField(call!)
      expect(h.stub(h.A).socket.acks).toHaveLength(1)
      assertNoLeak({ logs })
    },
  )

  test.each(EVENTS)('control: a `%s` event carrying `is_ext_shared_channel: false` on the event, with the envelope\'s flag removed, reaches the intake with the flag absent (read from the envelope only)', async (_eventName, build) => {
    const h = harness()
    await bringUpBoth(h)
    const intake = flagIntake()
    const { logs } = plugRouter(h, intake)
    const event = build({ channel: CS, is_ext_shared_channel: false })

    await h.stub(h.A).socket.deliver(event, ENVELOPE_FLAG_FORMS.absent)

    expect(intake.calls).toHaveLength(1)
    expect(intake.calls[0]!.event).toBe(event)
    expect(intake.calls[0]!.key).toBe(h.A.key)
    expect(intake.calls[0]!.flag).toBeUndefined()
    assertNoLeak({ logs })
  })

  test.each(EVENTS)('a `%s` listener argument with no envelope (`body`) reaches the intake with the flag absent', async (eventName, build) => {
    const h = harness()
    const intake = flagIntake()
    const { router, logs } = plugRouter(h, intake)
    const event = build({ channel: CS })
    const ack = recordingAck()

    await router(h.A.key, eventName, { event, ack: ack.ack })

    expect(intake.calls).toHaveLength(1)
    expect(intake.calls[0]!.event).toBe(event)
    expect(intake.calls[0]!.key).toBe(h.A.key)
    expect(intake.calls[0]!.flag).toBeUndefined()
    expect(ack.count()).toBe(1)
    assertNoLeak({ logs })
  })

  test.each(EVENTS)('the RAW intake line of one `%s` event has the same 0.11.1 text for all four flag forms and holds no envelope field', async (eventName, build) => {
    const h = harness()
    await bringUpBoth(h)
    const { logs } = plugRouter(h, flagIntake())
    const event = build({ channel: CS, text: 'one event, four envelopes' })
    const json = JSON.stringify(event)
    // Short enough that the line's 300-character cut keeps the whole event.
    expect(json.length).toBeLessThan(300)
    const expected = `[slack] RAW ${eventName} event persona=${h.A.key}: ${json}`

    for (const [form] of FORMS) await h.stub(h.A).socket.deliver(event, { ...MARKED_ENVELOPE, ...ENVELOPE_FLAG_FORMS[form] })

    const raw = logs.filter((l) => l.startsWith('[slack] RAW '))
    expect(raw).toEqual(FORMS.map(() => expected))
    for (const envelopeText of ENVELOPE_ONLY_TEXTS) expect(raw.join('\n')).not.toContain(envelopeText)
    assertNoLeak({ logs })
  })

  test.each(REACTION_EVENTS.flatMap((eventName) => FORMS.map(([form, flag]) => [eventName, form, flag] as const)))(
    'a `%s` event whose envelope flag is %s reaches the reaction intake once with the event unchanged, the receiving persona\'s key and the flag exactly as sent, and nothing else of the envelope; no message intake, click handler or line, RAW included',
    async (eventName, form, flag) => {
      const h = harness()
      await bringUpBoth(h)
      const intake = flagIntake()
      const click = clickSpy()
      const { logs } = plugRouter(h, intake, { handleClick: click.handleClick })
      const event = reactionEvent(eventName)
      const sent = structuredClone(event)

      await h.stub(h.A).socket.deliver(event, { ...MARKED_ENVELOPE, ...ENVELOPE_FLAG_FORMS[form] })

      expect(intake.reactions).toHaveLength(1)
      const [call] = intake.reactions
      expect(call!.event).toBe(event)
      expect(call!.event).toEqual(sent)
      expect(call!.key).toBe(h.A.key)
      expect(call!.flag).toBe(flag)
      expect(call!.arity).toBeLessThanOrEqual(4)
      expectNoEnvelopeField(call!)
      expect(intake.calls).toEqual([])
      expect(click.calls).toEqual([])
      // The intake's one ack is A's socket's own; B's socket is untouched.
      expect(h.stub(h.A).socket.acks).toHaveLength(1)
      expect(h.stub(h.B).socket.acks).toHaveLength(0)
      expect(logs).toEqual([])
    },
  )

  test.each(REACTION_EVENTS)('control: a `%s` event carrying `is_ext_shared_channel: false` on the event, with the envelope\'s flag removed, reaches the reaction intake with the flag absent (read from the envelope only)', async (eventName) => {
    const h = harness()
    await bringUpBoth(h)
    const intake = flagIntake()
    plugRouter(h, intake)
    const event = reactionEvent(eventName, { is_ext_shared_channel: false })

    await h.stub(h.A).socket.deliver(event, ENVELOPE_FLAG_FORMS.absent)

    expect(intake.reactions).toHaveLength(1)
    expect(intake.reactions[0]!.event).toBe(event)
    expect(intake.reactions[0]!.flag).toBeUndefined()
  })

  test.each(REACTION_EVENTS)('a `%s` listener argument with no envelope (`body`) reaches the reaction intake with its own ack and the flag absent, and the router acks nothing for an intake that does not ack', async (eventName) => {
    const h = harness()
    const intake = flagIntake({ ackReactions: false })
    const { router, logs } = plugRouter(h, intake)
    const event = reactionEvent(eventName)
    const ack = recordingAck()

    await router(h.A.key, eventName, { event, ack: ack.ack })

    expect(intake.reactions).toHaveLength(1)
    expect(intake.reactions[0]!.event).toBe(event)
    expect(intake.reactions[0]!.ack).toBe(ack.ack)
    expect(intake.reactions[0]!.key).toBe(h.A.key)
    expect(intake.reactions[0]!.flag).toBeUndefined()
    expect(ack.count()).toBe(0)
    expect(logs).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// reactions on each connection
// ---------------------------------------------------------------------------

describe('each connection\'s reaction events reach the reaction intake with its own persona key', () => {
  test('real routing over the manager: a person\'s reaction to A\'s message received on A\'s connection is stored for A alone; B\'s bot reacting to it (a Run Bot Identity the manager confirmed) and B\'s connection receiving the same reaction store nothing; each envelope is acked once on its own socket', async () => {
    const h = harness()
    await bringUpBoth(h)
    // A serves CS: a stored choice and verified membership (a reaction needs both).
    const { routing, logs, queue } = managedRouting(h)
    plugRouter(h, routing)
    const aBot = h.identityFor(h.A.key)!.botUserId
    const bBot = h.identityFor(h.B.key)!.botUserId
    const bCallsBefore = slackCalls(h.stub(h.B))

    const personTs = '1700000001.000001'
    await h.stub(h.A).socket.deliver(reactionEvent('reaction_added', { item_user: aBot, event_ts: personTs }))
    await h.stub(h.A).socket.deliver(reactionEvent('reaction_added', { item_user: aBot, user: bBot, event_ts: '1700000001.000002' }))
    await h.stub(h.B).socket.deliver(reactionEvent('reaction_removed', { item_user: aBot, event_ts: '1700000001.000003' }))

    expect(queue.items(h.A.key)!.map((i) => [i.accepted.source, i.accepted.ts])).toEqual([['reaction', personTs]])
    expect(queue.items(h.B.key)).toEqual([])
    expect(h.stub(h.A).socket.acks).toHaveLength(2)
    expect(h.stub(h.B).socket.acks).toHaveLength(1)
    expect(slackCalls(h.stub(h.B))).toBe(bCallsBefore)
    expect(logs.filter((l) => l.includes('RAW'))).toEqual([])
    assertNoLeak({ logs })
  })

  test('a throw from the reaction intake on A\'s connection is logged with A\'s key and its message redacted, token-safely, is not acked by the router, never reaches the manager, and B\'s reactions still reach the intake', async () => {
    const h = harness()
    await bringUpBoth(h)
    const intake = recordingIntake()
    const throwing: RouterIntakes = {
      receive: intake.receive,
      receiveReaction: async (event, ack, key) => {
        if (key === h.A.key) throw Object.assign(new Error(markedMessage('boom')), { code: 'EBOOM' })
        return intake.receiveReaction(event, ack, key)
      },
    }
    const { logs } = plugRouter(h, throwing)

    await h.stub(h.A).socket.deliver(reactionEvent('reaction_added'))
    const onB = reactionEvent('reaction_removed')
    await h.stub(h.B).socket.deliver(onB)

    const failed = logs.filter((l) => l.includes('event handling failed'))
    expect(failed).toHaveLength(1)
    expect(failed[0]).toStartWith(`[slack] persona=${h.A.key}: reaction_added event handling failed: Error code=EBOOM`)
    expect(failed[0]).toContain(redactedMessageField('boom'))
    expect(h.stub(h.A).socket.acks).toHaveLength(0)
    expect(intake.reactions).toEqual([{ event: onB, key: h.B.key }])
    expect(intake.calls).toEqual([])
    expect(h.stub(h.B).socket.acks).toHaveLength(1)
    expect(h.lines.filter((l) => l.includes('event handler failed'))).toEqual([])
    assertNoLeak({ logs, lines: h.lines })
  })
})

// ---------------------------------------------------------------------------
// `interactive` on each connection
// ---------------------------------------------------------------------------

describe('interactive payloads reach the click handler with the receiving persona\'s key', () => {
  test('a payload on A\'s connection: one block_action.received per action with the envelope, each action to the click handler with A\'s key and the server lookups, and one ack', async () => {
    const h = harness()
    await bringUpBoth(h)
    const click = clickSpy()
    const { trail } = plugRouter(h, recordingIntake(), { handleClick: click.handleClick })
    const permAction = encodePermissionActionId('allow', personaInstanceId(h.A.key), REQUEST_TOKEN)

    const messageBlocks = [{ type: 'section', text: { type: 'mrkdwn', text: '🤖🛠️ *Bash*\n`printf router-forwarding`' } }]
    await h.stub(h.A).socket.deliverInteractive(blockActions(['foreign_action', permAction], CA, messageBlocks))

    expect(trail.events.map((e) => [e.event, e['raw_action_id'], e['channel'], e['message_ts'], e['user']])).toEqual([
      ['cscb.block_action.received', 'foreign_action', CA, PROMPT_TS, CLICKER],
      ['cscb.block_action.received', permAction, CA, PROMPT_TS, CLICKER],
    ])
    expect(click.calls.map((c) => c.actionId)).toEqual(['foreign_action', permAction])
    for (const call of click.calls) {
      expect(call.deps.receivingPersonaKey).toBe(h.A.key)
      expect(call.deps.clientFor).toBe(h.clientFor)
      expect(call.deps.emitTrail).toBe(trail.emit)
      expect(call.context).toEqual({ channel: CA, messageTs: PROMPT_TS, user: CLICKER, messageBlocks })
    }
    expect(h.stub(h.A).socket.acks).toHaveLength(1)
    expect(h.stub(h.B).socket.acks).toHaveLength(0)
  })

  test('the same payload on B\'s connection names B as the receiving persona', async () => {
    const h = harness()
    await bringUpBoth(h)
    const click = clickSpy()
    plugRouter(h, recordingIntake(), { handleClick: click.handleClick })

    await h.stub(h.B).socket.deliverInteractive(blockActions(['foreign_action']))

    expect(click.calls.map((c) => c.deps.receivingPersonaKey)).toEqual([h.B.key])
    expect(h.stub(h.B).socket.acks).toHaveLength(1)
    expect(h.stub(h.A).socket.acks).toHaveLength(0)
  })

  test('the first handled action ends the payload: later actions get no trail event and no handler call, and the payload is acked once', async () => {
    const h = harness()
    await bringUpBoth(h)
    const click = clickSpy(() => true)
    const { trail } = plugRouter(h, recordingIntake(), { handleClick: click.handleClick })

    await h.stub(h.A).socket.deliverInteractive(blockActions(['first_action', 'second_action']))

    expect(click.calls.map((c) => c.actionId)).toEqual(['first_action'])
    expect(trail.events.map((e) => e['raw_action_id'])).toEqual(['first_action'])
    expect(h.stub(h.A).socket.acks).toHaveLength(1)
  })

  test('a payload with no actions is acked once and calls nothing', async () => {
    const h = harness()
    await bringUpBoth(h)
    const click = clickSpy()
    const { trail } = plugRouter(h, recordingIntake(), { handleClick: click.handleClick })

    await h.stub(h.A).socket.deliverInteractive(blockActions([]))

    expect(click.calls).toEqual([])
    expect(trail.events).toEqual([])
    expect(h.stub(h.A).socket.acks).toHaveLength(1)
  })

  test('a throw on action 1 is logged with its place in the payload and its message redacted, token-safely, and action 2 is still handled', async () => {
    const h = harness()
    const click = clickSpy((actionId) => {
      if (actionId === 'first_action') throw Object.assign(new Error(markedMessage('click failed')), { code: 'EBOOM' })
      return true
    })
    const { router, logs, trail } = plugRouter(h, recordingIntake(), { handleClick: click.handleClick })

    await router(h.A.key, 'interactive', { ack: recordingAck().ack, body: blockActions(['first_action', 'second_action']) })

    expect(click.calls.map((c) => [c.actionId, c.deps.receivingPersonaKey])).toEqual([
      ['first_action', h.A.key],
      ['second_action', h.A.key],
    ])
    expect(trail.events.map((e) => e['raw_action_id'])).toEqual(['first_action', 'second_action'])
    const failed = logs.filter((l) => l.includes('handling failed'))
    expect(failed).toHaveLength(1)
    expect(failed[0]).toStartWith(`[slack] persona=${h.A.key}: interactive action 1 of 2 handling failed: Error code=EBOOM`)
    expect(failed[0]).toContain(redactedMessageField('click failed'))
    assertNoLeak({ logs })
  })

  test.each<[string, (actionId: string) => boolean]>([
    ['action 2 is handled', (id) => id === 'second_action'],
    ['every action throws', () => { throw new Error('click failed') }],
    ['no action is handled', () => false],
  ])('the payload is acked exactly once, after its handling, when %s', async (_label, outcome) => {
    const h = harness()
    const order: string[] = []
    const click = clickSpy((actionId) => {
      order.push(actionId)
      return outcome(actionId)
    })
    const { router } = plugRouter(h, recordingIntake(), { handleClick: click.handleClick })

    await router(h.A.key, 'interactive', {
      ack: async () => void order.push('ack'),
      body: blockActions(['first_action', 'second_action']),
    })

    expect(order).toEqual(['first_action', 'second_action', 'ack'])
  })
})

// ---------------------------------------------------------------------------
// section 6 carry: the fail-closed click, end to end
// ---------------------------------------------------------------------------

describe('section 6 carry: a click is decided only through the persona whose connection received it (real handlePermissionClick)', () => {
  /**
   * Bring A and B up, seed a live prompt for A through a poller tick (posted
   * on A's long-lived client via `clientFor`), and install an agent-director
   * fake whose `decide` calls are recorded.
   */
  async function seedPromptForA(opts: { error?: Error; delivery?: 'delivered' | 'not_confirmed' } = {}) {
    const h = harness()
    await bringUpBoth(h)
    const decideCalls: DecideParams[] = []
    const request = cannedPermissionRequest({ request_token: REQUEST_TOKEN, tool_name: 'Bash', tool_input: JSON.stringify({ command: 'printf restart-payload-request' }) })
    const adCalls: string[] = []
    let requestVisible = true
    const ad = {
      list: async () => { adCalls.push('list'); return { spawns: [cannedListRow({ state: 'check_permission' }, h.A, dir)] } },
      get: async () => { adCalls.push('get'); return cannedGetResultPlural({ state: 'check_permission', permission_requests: requestVisible ? [request] : [] }, h.A, dir) },
      getPermission: async ({ request_token }: { request_token: string }) => {
        adCalls.push(`getPermission:${request_token}`)
        return cannedGetPermissionResponse({ request_token, decision: 'allow', delivery: 'delivered' })
      },
      decide: async (params: DecideParams) => {
        decideCalls.push(params)
        adCalls.push('decide')
        if (opts.error) throw opts.error
        return cannedDecideResult(opts.delivery)
      },
    }
    initOutageState({ getClient: () => ad as unknown as AdClient, notify: () => {} })
    const poller = startManualPoller({ serverLabelValue: '0123456789ab',
      getClient: (() => ad) as never,
      clientFor: h.clientFor,
      getPersona: (key) => h.getPersona(key),
      getPersonaConfig: () => h.config,
      // Both personas were brought up above.
      isPersonaUp: () => true,
    })
    await poller.tick()
    const prompt = posts(h.stub(h.A))
    expect(prompt.map((c) => c.channel)).toEqual([CA])
    const instanceA = personaInstanceId(h.A.key)
    const live = getLivePermission(instanceA, REQUEST_TOKEN)
    expect(live).toBeDefined()
    const { trail } = plugRouter(h, recordingIntake())
    return { h, decideCalls, instanceA, live: live!, trail, ad, adCalls, closeRequest: () => { requestVisible = false } }
  }

  test.each([
    { label: 'delivered allow', decision: 'allow' as const, text: '*Permission* — Allowed' },
    { label: 'delivered deny', decision: 'deny' as const, text: '*Permission* — Denied by operator' },
    { label: 'ErrAlreadyDecided', decision: 'deny' as const, error: errAlreadyDecided, text: ALREADY_ANSWERED_PROMPT_TEXT },
    { label: 'ErrNoOpenPermissionRequest', decision: 'deny' as const, error: errNoOpenPermissionRequest, text: NO_OPEN_REQUEST_TEXT },
    { label: 'ErrRelayFallenBack', decision: 'deny' as const, error: errRelayFallenBack, text: RELAY_FALLEN_BACK_TEXT },
  ])('b.v34 restart: $label gets its request only from raw message.blocks through the real router', async ({ decision, text, error }) => {
    const { h, instanceA, live, decideCalls, adCalls, trail } = await seedPromptForA({ error: error?.() })
    const postedBlocks = structuredClone(posts(h.stub(h.A))[0]!.blocks) as Array<Record<string, unknown>>
    const requestSection = structuredClone(postedBlocks[0])
    // Arbitrary envelope and block fields are never reflected in updates or trail.
    postedBlocks[0]!['accessory'] = { envelope_only: LEAK_SENTINEL }
    postedBlocks[0]!['block_id'] = LEAK_SENTINEL
    ;(postedBlocks[0]!['text'] as Record<string, unknown>)['envelope_only'] = LEAK_SENTINEL
    stopPermissionPoller()
    _resetPollerState()
    expect(getLivePermission(instanceA, REQUEST_TOKEN)).toBeUndefined()
    const beforeAd = adCalls.length
    const bCalls = slackCalls(h.stub(h.B))
    await h.stub(h.A).socket.deliverInteractive({
      ...blockActions([encodePermissionActionId(decision, instanceA, REQUEST_TOKEN)], live.channelId),
      message: { ts: live.messageTs, blocks: postedBlocks, metadata: { envelope_only: LEAK_SENTINEL } },
      response_url: `https://example.test/?ticket=${LEAK_SENTINEL}`,
      envelope_only: LEAK_SENTINEL,
    })
    expect(decideCalls).toEqual([{ instance_id: instanceA, request_token: REQUEST_TOKEN, decision }])
    expect(adCalls.slice(beforeAd)).toEqual(['decide'])
    expect(h.stub(h.A).socket.acks).toHaveLength(1)
    expect(slackCalls(h.stub(h.B))).toBe(bCalls)
    const expectedBlocks = [requestSection, { type: 'section', text: { type: 'mrkdwn', text } }]
    expect(updates(h.stub(h.A))).toEqual([{ channel: live.channelId, ts: live.messageTs, text, blocks: expectedBlocks }])
    const renders = trail.events.filter(e => e.event === 'cscb.chat_update.attempted')
    expect(renders).toHaveLength(1)
    expect(renders[0]!['blocks']).toEqual(expectedBlocks)
    expect(posts(h.stub(h.A))).toHaveLength(1)
    expect(h.stub(h.A).calls.conversationsOpen).toEqual([])
    assertNoLeak({ consoleLines, trail: trail.events, updates: updates(h.stub(h.A)) })
  })

  test('b.v34 restart: a not_confirmed click retains the payload request until poller delivery without another decide', async () => {
    const { h, instanceA, live, decideCalls, adCalls, ad, closeRequest, trail } = await seedPromptForA({ delivery: 'not_confirmed' })
    const messageBlocks = structuredClone(posts(h.stub(h.A))[0]!.blocks) as unknown[]
    stopPermissionPoller()
    _resetPollerState()
    const beforeAd = adCalls.length
    await h.stub(h.A).socket.deliverInteractive({
      ...blockActions([encodePermissionActionId('allow', instanceA, REQUEST_TOKEN)], live.channelId),
      message: { ts: live.messageTs, blocks: messageBlocks },
    })
    expect(adCalls.slice(beforeAd)).toEqual(['decide'])
    expect(updates(h.stub(h.A))).toEqual([])
    expect(getLivePermission(instanceA, REQUEST_TOKEN)).toMatchObject({ handled: false, awaitingDelivery: true })
    closeRequest()
    const poller = startManualPoller({ serverLabelValue: '0123456789ab', getClient: () => ad as unknown as AdClient,
      clientFor: h.clientFor, getPersona: key => h.getPersona(key), getPersonaConfig: () => h.config,
      isPersonaUp: () => true, emitTrail: trail.emit })
    await poller.tick()
    expect(decideCalls).toEqual([{ instance_id: instanceA, request_token: REQUEST_TOKEN, decision: 'allow' }])
    expect(adCalls.slice(beforeAd).filter(c => c.startsWith('getPermission:'))).toEqual([`getPermission:${REQUEST_TOKEN}`])
    const text = '*Permission* — Allowed'
    expect(updates(h.stub(h.A))).toEqual([{ channel: live.channelId, ts: live.messageTs, text,
      blocks: [messageBlocks[0], { type: 'section', text: { type: 'mrkdwn', text } }] }])
    expect(getLivePermission(instanceA, REQUEST_TOKEN)).toBeUndefined()
    expect(posts(h.stub(h.A))).toHaveLength(1)
    expect(updates(h.stub(h.B))).toEqual([])
    assertNoLeak({ consoleLines, trail: trail.events, calls: h.stub(h.A).calls })
  })

  test.each([
    { label: 'missing', flow: 'poller retry', blocks: () => undefined },
    { label: 'malformed envelope', flow: 'click then poller', blocks: () => ({ envelope_only: LEAK_SENTINEL }) },
    { label: 'malformed section', flow: 'poller then click', blocks: () => [{ type: 'section', text: { type: 'plain_text', text: '🤖🛠️ *Bash*' }, envelope_only: LEAK_SENTINEL }] },
    { label: 'oversized', flow: 'click', blocks: () => [{ type: 'section', text: { type: 'mrkdwn', text: '🤖🛠️ *Bash*\n' + 'x'.repeat(SLACK_SECTION_TEXT_MAX) }, envelope_only: LEAK_SENTINEL }] },
    { label: 'legacy notice only', flow: 'click', blocks: () => [{ type: 'section', text: { type: 'mrkdwn', text: RELAY_FALLEN_BACK_TEXT }, envelope_only: LEAK_SENTINEL }] },
  ] as const)('b.v34 defensive restart: $label blocks render verdict only and log once across $flow', async ({ blocks, flow }) => {
    // A second click in the reverse-order case gets a newer delivered result.
    const decideOptions: { delivery: 'delivered' | 'not_confirmed' } = {
      delivery: flow.startsWith('poller') ? 'not_confirmed' : 'delivered',
    }
    const { h, instanceA, live, decideCalls, adCalls, ad, closeRequest, trail } = await seedPromptForA(decideOptions)
    const stub = h.stub(h.A)
    const bCalls = slackCalls(h.stub(h.B))
    stopPermissionPoller()
    _resetPollerState()
    const beforeAd = adCalls.length
    const unavailableBlocks = blocks()
    const payload = {
      ...blockActions([encodePermissionActionId('allow', instanceA, REQUEST_TOKEN)], live.channelId),
      message: { ts: live.messageTs, ...(unavailableBlocks === undefined ? {} : { blocks: unavailableBlocks }), envelope_only: LEAK_SENTINEL },
      envelope_only: LEAK_SENTINEL,
    }
    const text = '*Permission* — Allowed'
    const expectedUpdate = { channel: live.channelId, ts: live.messageTs, text,
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] }
    const requestLogs = () => consoleLines.filter(line => /request/i.test(line) && /section/i.test(line))
    if (flow === 'click then poller') stub.script.update.push({ kind: 'network' })
    await stub.socket.deliverInteractive(payload)
    expect(decideCalls).toEqual([{ instance_id: instanceA, request_token: REQUEST_TOKEN, decision: 'allow' }])
    expect(adCalls.slice(beforeAd)).toEqual(['decide'])
    expect(stub.socket.acks).toHaveLength(1)
    if (decideOptions.delivery === 'not_confirmed') {
      expect(updates(stub)).toEqual([])
      expect(requestLogs()).toEqual([]) // The poller must supply the first diagnostic.
      expect(getLivePermission(instanceA, REQUEST_TOKEN)).toMatchObject({ awaitingDelivery: true, handled: false })
    } else {
      expect(updates(stub)).toEqual([expectedUpdate])
      expect(requestLogs()).toHaveLength(1)
    }
    if (flow !== 'click') {
      closeRequest()
      const poller = startManualPoller({ serverLabelValue: '0123456789ab', getClient: () => ad as unknown as AdClient,
        clientFor: h.clientFor, getPersona: key => h.getPersona(key), getPersonaConfig: () => h.config,
        isPersonaUp: () => true, emitTrail: trail.emit })
      if (flow.startsWith('poller')) stub.script.update.push({ kind: 'network' })
      await poller.tick()
      expect(requestLogs()).toHaveLength(1)
      expect(adCalls.slice(beforeAd)).toEqual(['decide', 'list', 'get', `getPermission:${REQUEST_TOKEN}`])
      if (flow.startsWith('poller')) {
        expect(updates(stub)).toEqual([expectedUpdate])
        expect(getLivePermission(instanceA, REQUEST_TOKEN)?.handled).toBe(false)
        if (flow === 'poller retry') await poller.tick()
        else {
          decideOptions.delivery = 'delivered'
          await stub.socket.deliverInteractive(payload)
        }
      }
    }
    const repeated = flow !== 'click'
    const clickCount = flow === 'poller then click' ? 2 : 1
    expect(decideCalls).toEqual(Array.from({ length: clickCount }, () => ({ instance_id: instanceA, request_token: REQUEST_TOKEN, decision: 'allow' })))
    const closingCalls = flow === 'click' ? [] : ['list', 'get', `getPermission:${REQUEST_TOKEN}`]
    expect(adCalls.slice(beforeAd)).toEqual(['decide', ...closingCalls,
      ...(flow === 'poller retry' ? closingCalls : flow === 'poller then click' ? ['decide'] : [])])
    expect(stub.socket.acks).toHaveLength(clickCount)
    const expectedUpdates = repeated ? [expectedUpdate, expectedUpdate] : [expectedUpdate]
    expect(updates(stub)).toEqual(expectedUpdates)
    const renders = trail.events.filter(event => event.event === 'cscb.chat_update.attempted')
    expect(renders.map(event => ({ channel: event.channel, ts: event['message_ts'], text: event['text'], blocks: event['blocks'] })))
      .toEqual(expectedUpdates)
    expect(renders.map(event => event['ok'])).toEqual(repeated ? [false, true] : [true])
    expect(renders.map(event => event['triggered_by'])).toEqual(flow === 'poller retry' ? ['poller', 'poller']
      : flow === 'poller then click' ? ['poller', 'click_handler'] : flow === 'click then poller' ? ['click_handler', 'poller'] : ['click_handler'])
    expect(requestLogs()).toHaveLength(1)
    expect(requestLogs()[0]).not.toContain('envelope_only')
    expect(posts(stub)).toHaveLength(1)
    expect(stub.calls.conversationsOpen).toEqual([])
    expect(slackCalls(h.stub(h.B))).toBe(bCalls)
    expect(updates(h.stub(h.B))).toEqual([])
    assertNoLeak({ consoleLines, trail: trail.events, calls: stub.calls, decideCalls })
  })

  test('a click on B\'s connection for A\'s prompt (action naming cscb_<A>) is logged and not decided; no message is updated and A\'s prompt stays live', async () => {
    const { h, decideCalls, instanceA, trail } = await seedPromptForA()
    const actionId = encodePermissionActionId('allow', instanceA, REQUEST_TOKEN)
    const updatesBefore = [updates(h.stub(h.A)).length, updates(h.stub(h.B)).length]

    await h.stub(h.B).socket.deliverInteractive(blockActions([actionId]))

    expect(decideCalls).toEqual([])
    const refused = consoleLines.filter((l) => l.includes('not deciding'))
    expect(refused).toHaveLength(1)
    expect(refused[0]).toContain(`click for ${instanceA} received for ${renderPersonaRef(h.B.name, h.B.key)}`)
    expect([updates(h.stub(h.A)).length, updates(h.stub(h.B)).length]).toEqual(updatesBefore)
    expect(getLivePermission(instanceA, REQUEST_TOKEN)).toBeDefined()
    expect(trail.events.filter((e) => e.event === 'cscb.ad_decide.attempted')).toEqual([])
    expect(h.stub(h.B).socket.acks).toHaveLength(1)
    assertNoLeak({ consoleLines })
  })

  test('control: the same click on A\'s connection is decided once and its verdict update goes through A\'s client only', async () => {
    const { h, decideCalls, instanceA, live } = await seedPromptForA()
    const actionId = encodePermissionActionId('allow', instanceA, REQUEST_TOKEN)
    const bCallsBefore = slackCalls(h.stub(h.B))

    await h.stub(h.A).socket.deliverInteractive({
      ...blockActions([actionId], live.channelId),
      message: { ts: live.messageTs },
    })

    expect(decideCalls).toEqual([{ instance_id: instanceA, decision: 'allow', request_token: REQUEST_TOKEN } as DecideParams])
    expect(updates(h.stub(h.A)).map((c) => ({ channel: c.channel, ts: c.ts, text: c.text }))).toEqual([
      { channel: live.channelId, ts: live.messageTs, text: '*Permission* — Allowed' },
    ])
    expect(slackCalls(h.stub(h.B))).toBe(bCallsBefore)
    expect(h.stub(h.A).socket.acks).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// carry: `clientFor` and the identity getter by connection status
// ---------------------------------------------------------------------------

describe('carry: clientFor serves A\'s long-lived client only while A is serving', () => {
  test('up: clientFor(A) is the one long-lived Web client the manager built for A (not the validation client), distinct from B\'s', async () => {
    const h = harness()
    await bringUpBoth(h)

    const a = h.clientFor(h.A.key)
    expect(a).toBeDefined()
    expect(a).toBe(h.manager.webClient(h.A.key)!)
    expect(h.slack.buildsOf(h.A.key, 'web')).toHaveLength(1)
    expect(h.slack.buildsOf(h.A.key, 'web')[0]!.hasToken(h.tokens(h.A).botToken)).toBe(true)
    expect(h.clientFor(h.B.key)).toBe(h.manager.webClient(h.B.key)!)
    expect(h.clientFor(h.B.key)).not.toBe(a)
  })

  test('lost, then retrying a reopen: clientFor(A) keeps serving the same client (the Web API does not need the socket); B is unaffected', async () => {
    const h = harness()
    await bringUpBoth(h)
    const a = h.manager.webClient(h.A.key)!

    h.stub(h.A).script.connect.push({ kind: 'never' }, { kind: 'network' })
    h.stub(h.A).socket.drop()
    expect(h.manager.status(h.A.key)).toEqual({ state: 'lost' })
    expect(h.clientFor(h.A.key)).toBe(a)
    expect(h.identityFor(h.A.key)).toEqual({ botUserId: h.stub(h.A).identity.botUserId, botId: h.stub(h.A).identity.botId, teamId: h.stub(h.A).identity.teamId })

    // The hung reopen is abandoned 10 s in; the retry at +5 s fails (network).
    await h.clock.advance(10_000)
    await h.clock.advance(5_000)
    expect(h.manager.status(h.A.key)).toMatchObject({ state: 'retrying', phase: 'reopen' })
    expect(h.clientFor(h.A.key)).toBe(a)
    expect(h.identityFor(h.A.key)?.botUserId).toBe(h.stub(h.A).identity.botUserId)
    expect(h.clientFor(h.B.key)).toBe(h.manager.webClient(h.B.key)!)
  })

  test('broken after a refused reopen: the manager still holds A\'s Web client, but clientFor(A) and the identity getter answer nothing', async () => {
    const h = harness()
    await bringUpBoth(h)
    h.stub(h.A).script.connect.push({ kind: 'platform', error: 'invalid_auth' })

    h.stub(h.A).socket.drop()
    await h.clock.flush()

    expect(h.manager.status(h.A.key)).toMatchObject({ state: 'broken', phase: 'reopen' })
    expect(h.manager.webClient(h.A.key)).toBeDefined()
    expect(h.manager.identity(h.A.key)).toBeDefined()
    expect(h.clientFor(h.A.key)).toBeUndefined()
    expect(h.identityFor(h.A.key)).toBeUndefined()
    expect(h.clientFor(h.B.key)).toBeDefined()
  })

  test.each<[string, Parameters<typeof makeConnectionHarness>[2], string]>([
    ['broken at bring-up (auth.test refused)', { stubOptions: { [ALPHA]: { authTest: [{ kind: 'platform', error: 'invalid_auth' }] } } }, 'broken'],
    ['retrying its bring-up (auth.test unreachable)', { stubOptions: { [ALPHA]: { authTest: [{ kind: 'network' }] } } }, 'retrying'],
    ['retrying its bring-up (socket start unreachable after a valid auth.test)', { stubOptions: { [ALPHA]: { connect: [{ kind: 'network' }] } } }, 'retrying'],
  ])('%s: clientFor(A) and the identity getter answer nothing', async (_label, opts, state) => {
    const h = harness(opts)
    expect(await h.bringUp(h.A)).toMatchObject({ state })
    expect(await h.bringUp(h.B)).toMatchObject({ state: 'up' })

    expect(h.clientFor(h.A.key)).toBeUndefined()
    expect(h.identityFor(h.A.key)).toBeUndefined()
    expect(h.clientFor(h.B.key)).toBeDefined()
  })

  test('a bring-up retry that succeeds makes clientFor(A) serve', async () => {
    const h = harness({ stubOptions: { [ALPHA]: { authTest: [{ kind: 'network' }] } } })
    expect(await h.bringUp(h.A)).toMatchObject({ state: 'retrying', phase: 'bring-up', retryInMs: 5_000 })
    expect(h.clientFor(h.A.key)).toBeUndefined()

    await h.clock.advance(5_000)

    expect(h.manager.status(h.A.key)).toMatchObject({ state: 'up' })
    expect(h.clientFor(h.A.key)).toBe(h.manager.webClient(h.A.key)!)
  })

  test('connecting: clientFor(A) answers nothing while the first attempt is in flight', async () => {
    const h = harness({ stubOptions: { [ALPHA]: { authTest: [{ kind: 'never' }] } } })
    const pending = h.bringUp(h.A)
    await h.clock.flush()

    expect(h.manager.status(h.A.key)).toEqual({ state: 'connecting' })
    expect(h.clientFor(h.A.key)).toBeUndefined()
    expect(h.identityFor(h.A.key)).toBeUndefined()

    await h.manager.stop(h.A.key)
    await pending
  })

  test('stopped, an unknown key, and a managed persona no longer in the applied config: nothing', async () => {
    const h = harness()
    await bringUpBoth(h)

    expect(h.clientFor('no_such_persona')).toBeUndefined()
    expect(h.identityFor('no_such_persona')).toBeUndefined()

    h.config = { ...h.config!, personas: [h.B] }
    expect(h.manager.webClient(h.A.key)).toBeDefined()
    expect(h.clientFor(h.A.key)).toBeUndefined()
    expect(h.identityFor(h.A.key)).toBeUndefined()
    expect(h.clientFor(h.B.key)).toBeDefined()

    h.config = { ...h.config, personas: [h.A, h.B] }
    await h.manager.stop(h.A.key)
    expect(h.statuses.filter(([key]) => key === h.A.key).at(-1)?.[1]).toEqual({ state: 'stopped' })
    expect(h.clientFor(h.A.key)).toBeUndefined()
    expect(h.identityFor(h.A.key)).toBeUndefined()
  })

  test('the identity getter returns A\'s and B\'s own, distinct identities (bot user ID and bot ID)', async () => {
    const h = harness()
    await bringUpBoth(h)

    const a = h.identityFor(h.A.key)
    const b = h.identityFor(h.B.key)
    expect(a).toEqual({ botUserId: h.stub(h.A).identity.botUserId, botId: h.stub(h.A).identity.botId, teamId: h.stub(h.A).identity.teamId })
    expect(b).toEqual({ botUserId: h.stub(h.B).identity.botUserId, botId: h.stub(h.B).identity.botId, teamId: h.stub(h.B).identity.teamId })
    expect(a!.botUserId).not.toBe(b!.botUserId)
    expect(a!.botId).not.toBe(b!.botId)
  })

  test('dry run: every persona is up with no Web client, so clientFor answers nothing; the identity getter gives each persona its placeholder', async () => {
    const h = harness({ dryRun: true })
    await bringUpBoth(h)

    for (const p of [h.A, h.B]) {
      expect(h.manager.status(p.key)).toMatchObject({ state: 'up' })
      expect(h.clientFor(p.key)).toBeUndefined()
      expect(h.identityFor(p.key)).toEqual(dryRunPersonaIdentity(p.key))
    }
    expect(h.identityFor(h.A.key)).toEqual({ botUserId: `U000DRY_${h.A.key}`, botId: `B000DRY_${h.A.key}` })
    expect(h.identityFor(h.A.key)).not.toEqual(h.identityFor(h.B.key))
    expect(h.identityFor('no_such_persona')).toBeUndefined()
    expect(h.slack.builds).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// carry: `reply` uploads on the long-lived client (README 30 s note)
// ---------------------------------------------------------------------------

/** A's session server with an MCP client connected to it, sending from `<dir>/state/inbox`. */
async function openReplySession(
  h: ConnectionHarness & { A: Persona; B: Persona },
  { getPersona, clientFor }: Pick<SessionToolDeps, 'getPersona' | 'clientFor'>,
): Promise<{ client: Client; stateDir: string; inboxDir: string }> {
  const stateDir = join(dir, 'state')
  const inboxDir = join(stateDir, 'inbox')
  mkdirSync(inboxDir, { recursive: true })
  const deps: SessionToolDeps = {
    assertSendable: (p) => assertSendable(p, stateDir, inboxDir, credentialsFilesToProtect(h.config!.personas, join(stateDir, 'config.json'))),
    getReplySettings: () => ({ reply_chunk_limit: DEFAULT_REPLY_CHUNK_LIMIT, reply_chunk_mode: DEFAULT_REPLY_CHUNK_MODE }),
    getPersona,
    clientFor,
    inboxDir,
    resolveUserName: async (_key, userId) => userId,
    consumeAck,
    serverPort: 0,
  }
  const entry = registerSession(h.A.working_directory, h.A.key, makeTransport(`mcp-${h.A.key}`), makeSessionServer([]))
  const server = createSessionServer(entry, deps)
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'wiring-test', version: '1.0.0' }, { capabilities: {} })
  await client.connect(clientTransport)
  openClients.push(client)
  return { client, stateDir, inboxDir }
}

describe('carry: reply file uploads go through the manager\'s long-lived client (README "File attachment fails after a long wait")', () => {
  test('each persona\'s long-lived Web client is built once with longLivedWebClientOptions(): a 30 s timeout, safe write retry hook, retained 429 waits and a logger of its own', async () => {
    const h = harness()
    await bringUpBoth(h)
    const { logger: _fresh, ...expected } = longLivedWebClientOptions()
    const exactOptions = { timeout: 30_000, attachOriginalToWebAPIRequestError: false, rejectRateLimitedCalls: false,
      retryConfig: { ...retryPolicies.tenRetriesInAboutThirtyMinutes, onFailedAttempt: slackRetryPolicy.stopUnsafeSlackRetry } }

    const loggers: unknown[] = []
    const retryConfigs: unknown[] = []
    for (const p of [h.A, h.B]) {
      const builds = h.slack.buildsOf(p.key, 'web')
      expect(builds).toHaveLength(1)
      const { logger, ...options } = builds[0]!.options
      expect(options).toStrictEqual(expected)
      // The README note depends on these exact values.
      expect(options).toStrictEqual(exactOptions)
      expect(typeof logger?.warn).toBe('function')
      loggers.push(logger)
      retryConfigs.push(options.retryConfig)
    }
    expect(loggers[0]).not.toBe(loggers[1])
    expect(retryConfigs[0]).not.toBe(retryConfigs[1])
  })

  test('a reply with a file, through clientFor, uploads on A\'s long-lived client and on no other client', async () => {
    const h = harness()
    await bringUpBoth(h)
    const { client, inboxDir } = await openReplySession(h, { getPersona: (key) => h.getPersona(key), clientFor: h.clientFor })
    const file = join(inboxDir, 'report.txt')
    writeFileSync(file, 'report')
    const webA = h.manager.webClient(h.A.key)!
    const uploadSpy = spyOn(webA, 'filesUploadV2')
    const postSpy = spyOn(webA.chat, 'postMessage')
    const bBefore = slackCalls(h.stub(h.B))

    const result = (await client.callTool({ name: 'reply', arguments: { chat_id: CA, text: 'attached', files: [file] } })) as {
      isError?: boolean
      content: Array<{ text: string }>
    }

    expect(result.isError).toBeUndefined()
    expect(postSpy).toHaveBeenCalledTimes(1)
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    const posted = (await postSpy.mock.results[0]!.value) as { ts: string }
    expect(uploadSpy.mock.calls[0]![0]).toEqual({
      channel_id: CA,
      file_uploads: [{ file, filename: 'report.txt' }],
      thread_ts: posted.ts,
    } as never)
    expect(h.stub(h.A).calls.filesUploadV2).toHaveLength(1)
    expect(slackCalls(h.stub(h.B))).toBe(bBefore)
    assertNoLeak({ result, consoleLines })
  })

  // Library integration: what the real WebClient's filesUploadV2 sends for the reply's arguments.
  test('a reply with a mention and two files, on a real long-lived WebClient against a local Slack Web API: each upload URL is asked for under the file\'s own name, and one completion shares both files in the text\'s thread with the mention', async () => {
    const h = harness()
    const mention = '<@U0WIREM01>'
    const postedTs = '1800000000.000001'
    const calls: Array<{ method: string; params: Record<string, string> }> = []
    const uploaded: string[] = []
    const issuedNames: Record<string, string> = {}
    const api = serveSlackApi(async req => {
      const url = new URL(req.url)
      if (url.pathname.startsWith('/upload/')) {
        await req.arrayBuffer()
        uploaded.push(url.pathname)
        return new Response('OK')
      }
      const method = url.pathname.replace(/^\/api\//, '')
      const params = Object.fromEntries(new URLSearchParams(await req.text()))
      calls.push({ method, params })
      switch (method) {
        case 'chat.postMessage':
          return Response.json({ ok: true, channel: params['channel'], ts: postedTs })
        case 'files.getUploadURLExternal': {
          const id = `F0WIRE${calls.length}`
          issuedNames[id] = params['filename']!
          return Response.json({ ok: true, upload_url: `${url.origin}/upload/${id}`, file_id: id })
        }
        case 'files.completeUploadExternal':
          return Response.json({ ok: true, files: (JSON.parse(params['files']!) as Array<{ id: string; title: string }>).map(f => ({ id: f.id, title: f.title })) })
        default:
          return Response.json({ ok: true })
      }
    })
    try {
      const web = PRODUCTION_SLACK_CLIENT_FACTORY.createWebClient(fakeToken(BOT_TOKEN_PREFIX, 'reply'), {
        ...longLivedWebClientOptions(),
        slackApiUrl: api.url,
      }) as WebClient
      const { client, inboxDir } = await openReplySession(h, {
        getPersona: (key) => (key === h.A.key ? h.A : undefined),
        clientFor: (key) => (key === h.A.key ? web : undefined),
      })
      const files = ['plan.md', 'diagram.png'].map(name => {
        const path = join(inboxDir, name)
        writeFileSync(path, name)
        return path
      })

      let result: unknown
      const output = await outputDuringAsync(async () => {
        result = await client.callTool({ name: 'reply', arguments: { chat_id: CA, text: `${mention} here is the plan`, files } })
      })

      assertNoLeak({ result, calls, output })
      expect(output).toEqual([])
      expect((result as { isError?: boolean }).isError).toBeUndefined()
      const urlRequests = calls.filter(c => c.method === 'files.getUploadURLExternal')
      expect(urlRequests.map(c => c.params['filename']).sort()).toEqual(['diagram.png', 'plan.md'])
      expect(uploaded).toHaveLength(2)
      const completions = calls.filter(c => c.method === 'files.completeUploadExternal')
      expect(completions).toHaveLength(1)
      const completion = completions[0]!.params
      expect(completion['channel_id']).toBe(CA)
      expect(completion['thread_ts']).toBe(postedTs)
      expect(completion['initial_comment']).toBe(mention)
      const shared = JSON.parse(completion['files']!) as Array<{ id: string; title: string }>
      expect(Object.fromEntries(shared.map(f => [f.id, f.title]))).toEqual(issuedNames)
      expect(calls.map(c => c.method)).toEqual([
        'chat.postMessage',
        'files.getUploadURLExternal',
        'files.getUploadURLExternal',
        'files.completeUploadExternal',
      ])
    } finally {
      api.server.stop(true)
    }
  })
})

// ---------------------------------------------------------------------------
// decisions 12 and 15: the Slack libraries' own log output
// ---------------------------------------------------------------------------

/**
 * The Socket Mode library's "WebSocket error!" line text under Bun: the
 * handshake's WebSocket URL with its connection ticket (sentinel-bearing) and
 * a fake token.
 */
const WS_ERROR_TEXT =
  `WebSocket connection to '${ticketUrl('wss://wss-primary.slack.invalid')}' failed: Expected 101 status code ` +
  fakeToken(APP_TOKEN_PREFIX, 'ws-error')

type RetryWireStep = 'success' | 'timeout' | 'drop' | 'rate-limit' | 'platform' | number

/** Real HTTP faults, including a completed request whose response is lost.
 * Node's server permits destroying a socket without synthesizing an HTTP 500.
 * Scripts always end in success so an unsafe baseline resend settles promptly. */
async function retryWire(scripts: Record<string, RetryWireStep[]>) {
  const calls: Array<{ method: string; attempt: number; text: string | null }> = []
  const attempts = new Map<string, number>()
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const method = request.url!.replace(/^\/api\//, '')
      const attempt = (attempts.get(method) ?? 0) + 1
      attempts.set(method, attempt)
      calls.push({ method, attempt, text: new URLSearchParams(body).get('text') })
      const step = scripts[method]?.[attempt - 1] ?? 'success'
      if (step === 'timeout') return // Slack performed the write; the response never arrives.
      if (step === 'drop') { request.socket.destroy(); return }
      response.setHeader('content-type', 'application/json')
      if (step === 'rate-limit') {
        response.writeHead(429, { 'retry-after': '0' })
        response.end(JSON.stringify({ ok: false, error: 'ratelimited' }))
      } else if (typeof step === 'number') {
        response.writeHead(step)
        response.end(JSON.stringify({ error: sentinelInMessage('HTTP-body') }))
      } else {
        response.end(JSON.stringify(step === 'platform' ? { ok: false, error: 'invalid_auth' } : {
          ok: true, channel: CA, ts: '1700000000.000001', user: { id: 'U0RETRY01' }, messages: [],
        }))
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing retry probe loopback address')
  return {
    calls,
    url: `http://127.0.0.1:${address.port}/api/`,
    async close() {
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      server.closeAllConnections()
      await closed
    },
  }
}

/** The 250 ms timeout bounds a deliberately unanswered local request, not a
 * product deadline. All retry backoff is probe-local (1 ms); the production
 * hook and full retry count are retained through the public constructor. */
function retryProbeOptions(url: string): WebClientOptions {
  const production = longLivedWebClientOptions(url)
  return { ...production, timeout: 250,
    retryConfig: { ...retryPolicies.tenRetriesInAboutThirtyMinutes, ...production.retryConfig,
      minTimeout: 1, maxTimeout: 1, randomize: false } }
}

function settleRetryProbe<T>(promise: Promise<T>) {
  return promise.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error: error as { code?: string; original?: unknown } }))
}

describe('b.sh3 real SDK retry boundary', () => {
  test.each([
    ['performed post with lost response', ['timeout', 'success'], 1, 'slack_webapi_request_error'],
    ['connection drop', ['drop', 'success'], 1, 'slack_webapi_request_error'],
    ...[401, 403, 404, 500, 502, 503].map(status => [`HTTP ${status}`, [status, 'success'], 1, 'slack_webapi_http_error']),
    ['200 platform refusal', ['platform', 'success'], 1, 'slack_webapi_platform_error'],
    ['429 then success', ['rate-limit', 'success'], 2, undefined],
    ['429 then lost response', ['rate-limit', 'timeout', 'success'], 2, 'slack_webapi_request_error'],
    ['429 then HTTP 500', ['rate-limit', 500, 'success'], 2, 'slack_webapi_http_error'],
  ] as Array<[string, RetryWireStep[], number, string | undefined]>)('%s: raw long-lived post sends only the safe attempts', async (_name, steps, expectedRequests, expectedCode) => {
    const api = await retryWire({ 'chat.postMessage': steps })
    try {
      // Only existing public exports: this proves the baseline duplicate on behaviour.
      const web = new WebClient(fakeToken(BOT_TOKEN_PREFIX, 'retry-wire'), retryProbeOptions(api.url))
      const rates: number[] = []
      web.on(WebClientEvent.RATE_LIMITED, seconds => { rates.push(seconds) })
      let settled!: Awaited<ReturnType<typeof settleRetryProbe>>
      const output = await outputDuringAsync(async () => {
        settled = await settleRetryProbe(web.chat.postMessage({ channel: CA, text: 'one logical post' }))
      })
      assertNoLeak({ calls: api.calls, output, rates })
      // A settled result and this count are the boundary; no post-result sleep.
      expect(api.calls).toHaveLength(expectedRequests)
      expect(api.calls.every(call => call.text === 'one logical post')).toBe(true)
      expect(rates).toEqual(steps.includes('rate-limit') ? [0] : [])
      expect(settled.ok).toBe(expectedCode === undefined)
      if (!settled.ok) {
        expect(settled.error.code).toBe(expectedCode)
        expect(settled.error.original).toBeUndefined()
        if (expectedCode === 'slack_webapi_request_error') assertNoLeak(settled.error)
      }
    } finally { await api.close() }
  })

  test('an unwrapped read uses the safe default after an HTTP error', async () => {
    const api = await retryWire({ 'users.info': [500, 'success'] })
    try {
      const web = new WebClient(fakeToken(BOT_TOKEN_PREFIX, 'bare-read'), retryProbeOptions(api.url))
      let settled!: Awaited<ReturnType<typeof settleRetryProbe>>
      const output = await outputDuringAsync(async () => { settled = await settleRetryProbe(web.users.info({ user: 'U0RETRY01' })) })
      assertNoLeak({ output, calls: api.calls })
      expect(api.calls).toHaveLength(1)
      expect(settled.ok).toBe(false)
      if (!settled.ok) expect(settled.error.code).toBe('slack_webapi_http_error')
    } finally { await api.close() }
  })

  test.each([
    ['users.info', 'timeout'], ['users.info', 500],
    ['conversations.history', 'drop'], ['conversations.history', 503],
    ['users.info', 'rate-limit'], ['conversations.history', 'rate-limit'],
  ] as Array<['users.info' | 'conversations.history', RetryWireStep]>)('watched %s retains retries after %s', async (method, failure) => {
    const api = await retryWire({ [method]: [failure, 'success'] })
    try {
      const refused: unknown[] = []
      const raw = new WebClient(fakeToken(BOT_TOKEN_PREFIX, 'read-retry'), retryProbeOptions(api.url))
      const web = watchWebClientAuth(raw, outcome => { refused.push(outcome) })
      const output = await outputDuringAsync(async () => {
        const result = method === 'users.info' ? await web.users.info({ user: 'U0RETRY01' })
          : await web.conversations.history({ channel: CA })
        expect(result.ok).toBe(true)
      })
      assertNoLeak({ output, refused, calls: api.calls })
      expect(api.calls.map(call => call.method)).toEqual([method, method])
      expect(refused).toEqual([])
    } finally { await api.close() }
  })

  test.each([['read first', false], ['write first', true]] as const)('public apiCall read/write failures retain separate policy through a concurrency-one queue (%s)', async (_order, writeFirst) => {
    const api = await retryWire({ 'users.info': [500, 'success'], 'chat.postMessage': ['drop', 'success'] })
    try {
      const refused: unknown[] = []
      const web = watchWebClientAuth(new WebClient(fakeToken(BOT_TOKEN_PREFIX, 'queued-retry'), {
        ...retryProbeOptions(api.url), maxRequestConcurrency: 1,
      }), outcome => { refused.push(outcome) })
      let read!: Awaited<ReturnType<typeof settleRetryProbe>>, write!: Awaited<ReturnType<typeof settleRetryProbe>>
      const output = await outputDuringAsync(async () => {
        const startRead = () => settleRetryProbe(web.apiCall('users.info', { user: 'U0RETRY01' }))
        const startWrite = () => settleRetryProbe(web.apiCall('chat.postMessage', { channel: CA, text: 'one logical post' }))
        const first = writeFirst ? startWrite() : startRead()
        const second = writeFirst ? startRead() : startWrite()
        const results = await Promise.all([first, second])
        ;[read, write] = writeFirst ? [results[1]!, results[0]!] : [results[0]!, results[1]!]
      })
      assertNoLeak({ output, refused, calls: api.calls })
      expect(api.calls.filter(call => call.method === 'chat.postMessage')).toHaveLength(1)
      expect(api.calls.filter(call => call.method === 'users.info')).toHaveLength(2)
      expect(read.ok).toBe(true)
      expect(write.ok).toBe(false)
      if (!write.ok) { expect(write.error.code).toBe('slack_webapi_request_error'); expect(write.error.original).toBeUndefined() }
      expect(refused).toEqual([])
    } finally { await api.close() }
  })

  test('positive Retry-After holds the SDK queue until its scheduled delay is released', async () => {
    const clock = createFakeClock(), scheduled = Promise.withResolvers<void>()
    const api = serveSlackApi(() => {
      calls++
      return calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': '1' } }) : Response.json({ ok: true })
    })
    let calls = 0, active: Promise<unknown> | undefined
    const realSetTimeout = globalThis.setTimeout
    const timer = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === 1000) {
        const id = clock.setTimeout(() => callback(...args), delay)
        scheduled.resolve()
        return id
      }
      return realSetTimeout(callback, delay, ...args)
    }) as typeof setTimeout)
    try {
      const web = watchWebClientAuth(new WebClient(fakeToken(BOT_TOKEN_PREFIX, 'rate-wait'), retryProbeOptions(api.url)), () => {})
      const output = await outputDuringAsync(async () => {
        const pending = settleRetryProbe(web.chat.postMessage({ channel: CA, text: 'rate limited' }))
        active = pending
        await scheduled.promise
        expect(calls).toBe(1)
        expect(clock.pending().map(wait => wait.delayMs)).toEqual([1000])
        await clock.advance(999)
        expect(calls).toBe(1)
        await clock.advance(1)
        expect((await pending).ok).toBe(true)
      })
      assertNoLeak(output)
      expect(calls).toBe(2)
      expect(clock.pendingCount()).toBe(0)
    } finally {
      timer.mockRestore()
      await clock.advance(1000)
      await active
      api.server.stop(true)
    }
  })

  test('watch retains original promise/error identity and its auth-refusal latch', async () => {
    const failure = Object.assign(new Error(sentinelInMessage('watch-error')), { code: 'slack_webapi_request_error' })
    const stub = makeStubSlack({ leakMarker: LEAK_SENTINEL, post: [{ kind: 'reject', value: failure }, { kind: 'platform', error: 'token_revoked' }] })
    const original = spyOn(stub.web.chat, 'postMessage')
    const refused: unknown[] = []
    const web = watchWebClientAuth(stub.web, outcome => { refused.push(outcome) })
    try {
      const output = await outputDuringAsync(async () => {
        const promise = web.chat.postMessage({ channel: CA, text: 'identity' })
        expect(promise === original.mock.results[0]!.value).toBe(true)
        let caught: unknown
        try { await promise } catch (error) { caught = error }
        expect(caught === failure).toBe(true)
        await settleRetryProbe(web.chat.postMessage({ channel: CA, text: 'auth refusal' }))
        await settleRetryProbe(web.users.info({ user: 'U0RETRY01' }))
      })
      assertNoLeak({ output, refused })
      expect(refused).toMatchObject([{ slackError: 'token_revoked', method: 'chat.postMessage' }])
      expect(refused).toHaveLength(1)
      expect(stub.calls.postMessage).toHaveLength(2)
      expect(stub.calls.usersInfo).toHaveLength(0)
    } finally { original.mockRestore() }
  })
})

/** The logger a real Socket Mode client holds, and the one its own `apps.connections.open` WebClient holds. */
function loggersOf(client: SocketModeClient): { own: unknown; webClient: unknown } {
  const inner = client as unknown as { logger: unknown; webClient: { logger: unknown } }
  return { own: inner.logger, webClient: inner.webClient.logger }
}

/**
 * A local stand-in for Slack's Web API (port 0): every request is answered
 * with `answer`, or with what `answer` returns for it. The caller stops it.
 */
function serveSlackApi(
  answer: Record<string, unknown> | ((req: Request) => Response | Promise<Response>),
): { server: ReturnType<typeof Bun.serve>; url: string } {
  const fetch = typeof answer === 'function' ? answer : () => Response.json(answer)
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch })
  return { server, url: `http://127.0.0.1:${server.port}/api/` }
}

/**
 * A local WebSocket endpoint over raw TCP (port 0): `silent` completes the
 * handshake and then answers no frame, so the client's pings get no pong
 * (Bun.serve would answer them itself); `refuse` answers the handshake with
 * a 400. `closeAll` closes every accepted connection. The caller stops it.
 */
function rawWebSocketEndpoint(mode: 'silent' | 'refuse'): { port: number; closeAll(): void; stop(): void } {
  const sockets: { end(): void }[] = []
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open(socket) {
        sockets.push(socket)
      },
      data(socket, data) {
        const key = /sec-websocket-key:\s*(\S+)/i.exec(data.toString('latin1'))?.[1]
        if (key === undefined) return
        if (mode === 'refuse') {
          socket.write('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n')
          return
        }
        const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      },
    },
  })
  return {
    port: server.port,
    closeAll: () => sockets.forEach(socket => socket.end()),
    stop: () => server.stop(true),
  }
}

// What the manager builds each socket client with is checked in tests/persona-connections.test.ts
// (the connection-leg occasion table); these cases take the production factory's real clients.
describe('decisions 12 and 15: the production factory\'s real socket client holds its persona\'s socket logger, each real Web API client a redacting logger', () => {
  test('the production factory hands socketModeClientOptions() to a real SocketModeClient unchanged: the client and its apps.connections.open WebClient hold the persona\'s socket logger, and the library\'s own WebSocket error line writes nothing', async () => {
    const A = harness().A
    const lines: string[] = []
    const options = socketModeClientOptions(fakeToken(APP_TOKEN_PREFIX, 'production'), A, line => void lines.push(line))
    let client: SocketModeClient | undefined

    const output = await outputDuringAsync(() => {
      client = PRODUCTION_SLACK_CLIENT_FACTORY.createSocketClient(options) as SocketModeClient
      // The library's own `error` listener (SocketModeClient.js: "WebSocket error! …") logs through it.
      client.emit('error', new Error(WS_ERROR_TEXT))
    })

    assertNoLeak({ output, lines })
    expect(client).toBeInstanceOf(SocketModeClient)
    expect(loggersOf(client!).own).toBe(options.logger as Logger)
    expect(loggersOf(client!).webClient).toBe(options.logger as Logger)
    expect(output).toEqual([])
    expect(lines).toEqual([])

    // Control: the same options without the logger fall back to the library's console logger, which writes the line.
    const { logger: _logger, ...withoutLogger } = socketModeClientOptions(fakeToken(APP_TOKEN_PREFIX, 'control'), A, () => {})
    const control = new SocketModeClient(withoutLogger)
    expect((await outputDuringAsync(() => control.emit('error', new Error(WS_ERROR_TEXT)))).length).toBeGreaterThan(0)
  })

  // Rows: what the local WebSocket endpoint does, and the texts the persona's log then gets.
  test.each<[string, 'silent' | 'refuse', string[]]>([
    ['never answers the client\'s pings: one or more copies of only the pong-timeout line', 'silent', ["A pong wasn't received from the server before the timeout of 30ms!"]],
    ['refuses the handshake: nothing of the library\'s ticket-bearing error lines', 'refuse', []],
  ])('a real SocketModeClient from the production factory, against a local endpoint that %s, and nothing on the console', async (_label, mode, texts) => {
    const A = harness().A
    const endpoint = rawWebSocketEndpoint(mode)
    const api = serveSlackApi({ ok: true, url: ticketUrl(`ws://127.0.0.1:${endpoint.port}`) })
    const lines: string[] = []
    let lineSeen!: () => void
    const firstLine = new Promise<void>(resolve => (lineSeen = resolve))
    const options = socketModeClientOptions(fakeToken(APP_TOKEN_PREFIX, 'probe'), A, line => {
      lines.push(line)
      lineSeen()
    })
    // What the library hands the logger, recorded before the logger decides.
    const libraryLines: unknown[][] = []
    const logger = options.logger!
    for (const method of ['debug', 'info', 'warn', 'error'] as const) {
      const decide = logger[method]
      logger[method] = (...args: unknown[]) => {
        libraryLines.push(args)
        decide(...args)
      }
    }
    try {
      const output = await outputDuringAsync(async () => {
        const client = PRODUCTION_SLACK_CLIENT_FACTORY.createSocketClient({
          ...options,
          clientPingTimeout: 30,
          clientOptions: { ...options.clientOptions, slackApiUrl: api.url },
        })
        const started = client.start().then(() => 'connected', () => 'closed')
        if (mode === 'silent') {
          await firstLine
          endpoint.closeAll()
        }
        expect(await started).toBe('closed')
      })

      assertNoLeak({ output, lines })
      expect(output).toEqual([])
      if (mode === 'silent') {
        expect(lines.length).toBeGreaterThan(0)
        for (const line of lines) expect(line).toBe(socketLogLine(A, texts[0]!))
      } else {
        expect(lines).toEqual(texts.map(text => socketLogLine(A, text)))
      }
      // The library did log its ticket-bearing error lines; the logger dropped them.
      if (mode === 'refuse') expect(libraryLines.filter(args => String(args[0]).includes(LEAK_SENTINEL)).length).toBeGreaterThan(0)
    } finally {
      endpoint.closeAll()
      endpoint.stop()
      api.server.stop(true)
    }
  })

  // Rows: the client kind, the production factory's constructor for it and its option builder.
  test.each<[string, (token: string, options: WebClientOptions) => unknown, () => WebClientOptions]>([
    ['validation', PRODUCTION_SLACK_CLIENT_FACTORY.createValidationClient, validationWebClientOptions],
    ['long-lived', PRODUCTION_SLACK_CLIENT_FACTORY.createWebClient, longLivedWebClientOptions],
  ])('the production factory\'s real %s WebClient holds its redacting logger, and a Slack warning holding an upload URL and a fake token reaches the console redacted', async (_kind, create, build) => {
    const warning = `superseded, see https://files.slack.invalid/upload/v1/${LEAK_SENTINEL} ${fakeToken(BOT_TOKEN_PREFIX, 'warning')}`
    const api = serveSlackApi({ ok: true, user_id: 'U0WIRE01', bot_id: 'B0WIRE01', response_metadata: { warnings: [warning] } })
    try {
      const options = build()
      const client = create(fakeToken(BOT_TOKEN_PREFIX, 'probe'), { ...options, slackApiUrl: api.url }) as WebClient

      const output = await outputDuringAsync(() => client.auth.test())

      assertNoLeak(output)
      expect((client as unknown as { logger: unknown }).logger).toBe(options.logger)
      // The library passes each warning to warn as forEach does: the warning, its index and the array.
      expect(output).toEqual([
        {
          method: 'warn',
          args: [
            '[WARN] ',
            'web-api:WebClient',
            'superseded, see <redacted-url> <redacted-token>',
            '0',
            expect.stringContaining("'superseded, see <redacted-url> <redacted-token>'"),
          ],
        },
      ])
    } finally {
      api.server.stop(true)
    }
  })
})

// ---------------------------------------------------------------------------
// held notices flushed on each transition to up
// ---------------------------------------------------------------------------

describe('the up listener flushes exactly the persona that came up', () => {
  test('the listener flushes the key on `up` only, never on any other status', () => {
    const flushed: string[] = []
    const listener = createPersonaUpFlushListener({ flush: async (key) => void flushed.push(key) })
    const others: PersonaConnectionStatus[] = [
      { state: 'connecting' },
      { state: 'lost' },
      { state: 'stopped' },
      { state: 'retrying', phase: 'reopen', outcome: { kind: 'slack-unreachable' } as never, retryInMs: 5_000, nextAttemptAt: 5_000 },
      { state: 'broken', phase: 'bring-up', outcome: { kind: 'credentials-refused' } as never },
    ]
    for (const status of others) expect(listener('key_a', status)).toBeUndefined()
    expect(flushed).toEqual([])

    listener('key_b', { state: 'up', identity: { botUserId: 'U0B', botId: 'B0B' } })
    listener('key_b', { state: 'up', identity: { botUserId: 'U0B', botId: 'B0B' } })
    expect(flushed).toEqual(['key_b', 'key_b'])
  })

  /** A real notifier over the harness's clientFor, with the up listener installed. */
  function notifierHarness(opts: Parameters<typeof makeConnectionHarness>[2] = {}) {
    const h = harness(opts)
    const logs: string[] = []
    const notifier = createPersonaNotifier({
      getPersona: (key) => h.getPersona(key),
      clientFor: h.clientFor,
      getPersonaConfig: () => h.config,
      isDryRun: () => false,
      log: (line) => void logs.push(line),
    })
    h.onStatus = createPersonaUpFlushListener(notifier)
    return { h, notifier, logs }
  }

  test('a persona broken at bring-up keeps its notice held; nothing posts on any client', async () => {
    const { h, notifier } = notifierHarness({ stubOptions: { [ALPHA]: { authTest: [{ kind: 'platform', error: 'invalid_auth' }] } } })
    await notifier.notify(h.A.key, 'never posted')
    expect(await h.bringUp(h.A)).toMatchObject({ state: 'broken' })
    await h.bringUp(h.B)
    await h.clock.flush()

    expect(posts(h.stub(h.A))).toEqual([])
    expect(posts(h.stub(h.B))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// the archive name lookups use the receiving persona's client
// ---------------------------------------------------------------------------

describe('archive rows are written with the receiving persona\'s name resolver', () => {
  interface ArchiveRowView {
    channel_id: string
    channel_name: string
    sender_id: string
    sender_name: string
  }

  function archiveHarness(opts: Parameters<typeof makeConnectionHarness>[2] = {}) {
    const h = harness(opts)
    const db = openArchiveDatabase(join(dir, 'archive', 'messages.db'))
    openDbs.push(db)
    const errors: unknown[] = []
    const write = createPersonaArchiveWriter(db, createPersonaNameResolverSource(h.clientFor), (err) => void errors.push(err))
    const { routing } = managedRouting(h, { archive: write })
    const { router } = plugRouter(h, routing)
    const rows = () => db.query('SELECT channel_id, channel_name, sender_id, sender_name FROM messages ORDER BY timestamp').all() as ArchiveRowView[]
    return { h, db, errors, router, rows }
  }

  test('a message received on A\'s connection is archived with names looked up on A\'s client (B\'s makes no call); the same message received on B\'s is looked up on B\'s client and stored once', async () => {
    const { h, rows, errors } = archiveHarness()
    await bringUpBoth(h)
    const bBefore = slackCalls(h.stub(h.B))
    const event = makeChannelMessage({ channel: CS })
    const row = { channel_id: CS, channel_name: `stub-${CS.toLowerCase()}`, sender_id: event.user as string, sender_name: 'stub-user' }

    await h.stub(h.A).socket.deliver(event)
    await waitFor(() => rows().length > 0)

    expect(rows()).toEqual([row])
    expect(h.stub(h.A).calls.conversationsInfo).toEqual([{ channel: CS }, { channel: CS }])
    expect(h.stub(h.A).calls.usersInfo.length).toBeGreaterThanOrEqual(1)
    expect(slackCalls(h.stub(h.B))).toBe(bBefore)

    await h.stub(h.B).socket.deliver(event)
    await waitFor(() => h.stub(h.B).calls.conversationsInfo.length > 0)

    expect(h.stub(h.B).calls.conversationsInfo).toEqual([{ channel: CS }, { channel: CS }])
    expect(h.stub(h.A).calls.conversationsInfo).toHaveLength(2)
    expect(rows()).toEqual([row])
    expect(errors).toEqual([])
  })

  test('each persona\'s resolver is built at most once: two messages in one channel on A\'s connection look the channel up once on A\'s client (its cache survives), and A\'s and B\'s resolvers differ', async () => {
    const { h, rows } = archiveHarness()
    await bringUpBoth(h)
    // The archive resolver and durable preparation each cache one channel lookup.
    const archiveLookups = () => h.stub(h.A).calls.conversationsInfo.length

    await h.stub(h.A).socket.deliver(makeChannelMessage({ channel: CA, ts: '1700000001.000001' }))
    await waitFor(() => rows().length === 1)
    await h.stub(h.A).socket.deliver(makeChannelMessage({ channel: CA, ts: '1700000001.000002' }))
    await waitFor(() => rows().length === 2)

    expect(rows()).toHaveLength(2)
    expect(archiveLookups()).toBe(2)

    const source = createPersonaNameResolverSource(h.clientFor)
    expect(source.resolverFor(h.A.key)).toBe(source.resolverFor(h.A.key))
    expect(source.resolverFor(h.A.key)).not.toBe(source.resolverFor(h.B.key))
  })

  test.each<[string, boolean]>([
    ['not up (never brought up)', false],
    ['in dry run', true],
  ])('with no client for the receiving persona (%s) the row is still written, with IDs for names, and no Slack call is made on any client', async (_label, dryRun) => {
    const { h, router, rows, errors } = archiveHarness({ dryRun })
    if (dryRun) await bringUpBoth(h)
    const event = makeChannelMessage({ channel: CA })

    await router(h.A.key, 'message', { event, ack: recordingAck().ack })
    await waitFor(() => rows().length > 0)

    expect(rows()).toEqual([
      { channel_id: CA, channel_name: CA, sender_id: event.user as string, sender_name: event.user as string },
    ])
    if (!dryRun) expect(slackCalls(h.stub(h.A), h.stub(h.B))).toBe(0)
    else expect(h.slack.builds).toEqual([])
    expect(errors).toEqual([])
  })

  test('a persona with no client gets the ID-only resolver, which is not kept: once its client appears the real one is built', async () => {
    const h = harness()
    const source = createPersonaNameResolverSource(h.clientFor)
    expect(source.resolverFor(h.A.key)).toBe(ID_ONLY_NAME_RESOLVER)

    await h.bringUp(h.A)

    const resolver = source.resolverFor(h.A.key)
    expect(resolver).not.toBe(ID_ONLY_NAME_RESOLVER)
    expect(await resolver.resolveChannelName(CA)).toBe(`stub-${CA.toLowerCase()}`)
    expect(h.stub(h.A).calls.conversationsInfo).toEqual([{ channel: CA }])
  })

  test('a failing resolver source reaches onError and never throws into delivery', () => {
    const db = openArchiveDatabase(join(dir, 'archive', 'failing.db'))
    openDbs.push(db)
    const errors: unknown[] = []
    const write = createPersonaArchiveWriter(db, {
      resolverFor: () => {
        throw new Error(`resolver failed ${LEAK_SENTINEL}`)
      },
    }, (err) => void errors.push(err))

    expect(() => write('key_a', makeChannelMessage({ channel: CA }))).not.toThrow()
    expect(errors).toHaveLength(1)
  })

  test('the resolver source asks clientFor on every call and hands the resolver only that persona\'s client', async () => {
    const asked: string[] = []
    const clients: Record<string, NameResolverWebClient> = {}
    const h = harness()
    await bringUpBoth(h)
    for (const p of [h.A, h.B]) clients[p.key] = h.clientFor(p.key) as unknown as NameResolverWebClient
    const source = createPersonaNameResolverSource((key) => {
      asked.push(key)
      return clients[key]
    })

    await source.resolverFor(h.B.key).resolveUserName('U0SOMEONE')
    source.resolverFor(h.B.key)

    expect(asked).toEqual([h.B.key, h.B.key])
    expect(h.stub(h.B).calls.usersInfo).toEqual([{ user: 'U0SOMEONE' }])
    expect(h.stub(h.A).calls.usersInfo).toEqual([])
  })
})
