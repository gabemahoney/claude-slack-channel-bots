import { refusePersona, supportedPersonaFor, refusedPersona, makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { type ConfiguredPersona, isSupportedPersona, type Persona } from '../src/config.ts'
import { expectNoMetadata } from './test-helpers/server-post.ts'
import { cannedListResult, cannedDecideResult, stubCallCount, cannedGetResultPlural, cannedGetPermissionResponse, cannedListRow, cannedPermissionRequest, errAlreadyDecided, errAmbiguousRequest, errGeneric, errInvalidFlags, errNoOpenPermissionRequest, errPermissionRequestNotFound, errRelayFallenBack, makeStubResolveSystemBinary, type StubResolveSystemBinaryOutcome } from './test-helpers/agent-director-stub.ts'
import { makeReloadHarness, type ReloadRun } from './test-helpers/reload-harness.ts'
/**
 * permission-click-handler.test.ts — click → decide path under
 * the request_token / plural-projection wire (component 2 rewrite), resolved by
 * persona.
 *
 * Contract pins:
 *   - decide() is the ONLY AD call. No pre-decide get(); no `tokenStillOpen`
 *     branch. Every click code path calls decide(request_token) exactly once.
 *   - Composite-key routing: live entry lookup is keyed on
 * (instance_id, request_token).
 *   - Stale click (no live entry): decide still fires; a complete inbound
 *     channel/ts pair lets the handler repaint the discovered copy.
 *   - Happy path: decide → chat.update verdict text → markHandled
 * ONLY after the chat.update lands.
 *   - Happy path with chat.update failing (scripted on the stub) →
 *     markHandled NOT called; one token-safe log line; nothing leaks.
 *   - ErrAlreadyDecided → buttonless stale-copy repaint, no markHandled
 * mutation or repeated decision.
 *   - ErrRelayFallenBack → log + buttonless human permission-recovery
 * repaint + no markHandled + no retry.
 *   - ErrNoOpenPermissionRequest → one named log line + buttonless "click
 *     not applied" repaint + no markHandled + no retry (never the generic
 *     `decide failed` drop).
 *   - ErrInvalidFlags / ErrAmbiguousRequest → log + no retry + no
 * chat.update.
 *   - ErrInvalidFlags additionally makes exactly one immediate agent-director
 * version re-check, after its log line; its log
 *     line, trail result_class, no-retry and no-render are unchanged.
 * The handler starts the re-check and does not wait on it
 *     (a re-check that never settles does not hold the click's return, so
 *     the Slack ack is not delayed). No other decide error makes a re-check.
 * - Unknown decide error → log + no chat.update.
 *   - Sibling independence: clicking one of two siblings on the same spawn
 * leaves the sibling's entry / messageTs untouched.
 *   - Malformed action_id returns false (caller keeps looking), before the
 *     receiving persona is resolved.
 *
 * Persona pins:
 *   - Two personas, A and B, each with its own `makeStubSlack` Web stub and
 *     a destination channel that differs from its key. Prompts are seeded
 *     through a poller tick, so they post on A's stub to A's destination.
 *   - A click on A's prompt resolves and updates through A's client only;
 *     B's stub sees no call.
 *   - Outage flags raised by decide land under the persona key, never the
 *     channel ID.
 *   - A click with no live entry and no payload channel, received for an
 *     applied persona, is still decided.
 *   - An unresolvable receiving persona is logged and bypassed; a click whose
 *     instance is not `cscb_<receiving key>` fails closed; a persona with no
 *     client gets decide but no update and no markHandled.
 *   - Trail `channel` fields keep holding Slack channel IDs.
 *
 * DM prompt pins (DM part exception):
 *   - A third persona, D, has DMs on, a `dm.contact` and
 *     `permission_prompts: 'dm'`. Its prompt is seeded through a poller tick,
 *     which opens the DM on D's stub and records the opened `D…` ID as the
 *     entry's conversation.
 *   - A click on D's DM prompt is decided once and makes exactly one
 *     `chat.update` on that `D…` conversation and ts, through D's client only.
 *   - With D's applied persona then switched to DMs off and a channel
 *     destination, the click still makes that one update in the DM and
 *     nothing else: no post, no `conversations.open` (an update is not a post).
 *   - A's channel prompt and D's DM prompt, clicked in one run, each update
 *     through their own client.
 * - In-place changes : with B's channel dropped from `channels` and
 *     its destination moved, or D's `dm.contact` changed, a click on the
 *     prompt posted before the change still makes its one update where it
 *     was posted, through the persona's client, with no post and no open;
 *     A's prompt clicked in the same run is unaffected.
 *
 * SPDX-License-Identifier: MIT
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ErrSystemInstallDisappeared, ErrTmuxNotAvailable, type Client, type DecideParams, type DecideResult } from 'agent-director'
import { NO_OPEN_REQUEST_TEXT, handlePermissionClick, type ClickDeps } from '../src/permission-click-handler.ts'
import { buildRelayFallenBackClickDiagnostic } from '../src/permission-notices.ts'
import type { AdVersionRecheckTrigger } from '../src/ad-error-class.ts'
import {
  AD_VERSION_RECHECK_TIME_LIMIT_MS,
  RECHECK_OUTCOME_NOT_RUNNING,
  installAdVersionRecheck,
  resetAdVersionRecheckForTests,
} from '../src/ad-version-gate.ts'
import { encodePermissionActionId } from '../src/permission-action-id.ts'
import { REDACTED_TOKEN_PLACEHOLDER, REDACTED_URL_PLACEHOLDER } from '../src/slack-log-redaction.ts'
import { personaKeyFromActionId } from './test-helpers/action-id-key.ts'
import {
  _resetPollerState,
  RELAY_FALLEN_BACK_TEXT,
  forgetPersonaPrompts,
  getLivePermission,
  stopPermissionPoller,
} from '../src/permission-poller.ts'
import { _resetTrailFdForTests } from '../src/permission-trail.ts'
import type { GetPermissionParams } from '../src/agent-director-client.ts'
import type { PersonaConnectionStatus } from '../src/persona-connections.ts'
import { createPersonaUpPredicate } from '../src/persona-start.ts'
import { personaInstanceId, renderPersonaRef } from '../src/persona-identity.ts'
import { createPersonaDestinations } from '../src/persona-destination.ts'
import { createPersonaDestinationHold } from '../src/persona-destination-hold.ts'
import { CODEX_BOTS_VERSION } from './test-helpers/agent-director-versions.ts'
import { createFakeClock, type FakeClock } from './test-helpers/fake-clock.ts'
import { makeDeferredWebApiCall, makeStubSlack, openedDm, type StubSlack } from './test-helpers/slack-stub.ts'
import {
  APP_TOKEN_PREFIX,
  BOT_TOKEN_PREFIX,
  LEAK_SENTINEL,
  REDACTED_SENTINEL_TAIL,
  assertNoLeak,
  fakeToken,
  sentinelInMessage,
} from './test-helpers/credentials.ts'
import {
  makePersonaClients,
  makeTrailCapture,
  posts,
  slackCalls,
  startManualPoller,
  updates as updatesOn,
  type ManualInterval,
  type PersonaClients,
} from './test-helpers/permission-relay-harness.ts'
import {
  _resetOutageState,
  getOutageFlags,
  initOutageState,
} from '../src/outage-state.ts'

// ---------------------------------------------------------------------------
// SLACK_STATE_DIR isolation — default emitTrail in the click handler would
// otherwise land on the operator's real ~/.config/claude-slack-channel-bots/.
// ---------------------------------------------------------------------------

let trailTempDir: string
let origStateDir: string | undefined

beforeAll(() => {
  trailTempDir = mkdtempSync(join(tmpdir(), 'click-trail-isolation-'))
  origStateDir = process.env['SLACK_STATE_DIR']
  process.env['SLACK_STATE_DIR'] = trailTempDir
})

afterAll(() => {
  if (origStateDir === undefined) delete process.env['SLACK_STATE_DIR']
  else process.env['SLACK_STATE_DIR'] = origStateDir
  _resetTrailFdForTests()
  rmSync(trailTempDir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Shared fixtures — no inline magic strings
// ---------------------------------------------------------------------------

/** Persona A's name; its key (hashed form) differs from its destination channel. */
const PERSONA_A_NAME = 'Ops Review Bot'
/** Persona B's name. */
const PERSONA_B_NAME = 'Build Bot'
/** Persona A's destination (`permission_prompts`) channel. */
const CHANNEL_A = 'C0OPSREVIEW'
/** Persona B's destination channel. */
const CHANNEL_B = 'C0BUILDBOT'
/** Persona D's name: DMs on, prompts to its DM with its contact. */
const PERSONA_D_NAME = 'Inbox Bot'
/** Persona D's one channel; its prompt destination once DMs are turned off. */
const CHANNEL_D = 'C0INBOXBOT'
/** Persona D's `dm.contact`. */
const CONTACT_D = 'U0OPERATOR1'
/** The DM conversation `conversations.open` returns for D's contact. */
const DM_D = 'D0INBOXDM1'
/** B's only channel and destination after an in-place change moves it off CHANNEL_B. */
const CHANNEL_B_MOVED = 'C0BUILDNEW'
/** D's `dm.contact` after an in-place change. */
const CONTACT_D_MOVED = 'U0OPERATOR2'
const TOKEN_A = '11111111-1111-4111-8111-111111111111'
const TOKEN_B = '22222222-2222-4222-8222-222222222222'
const TOKEN_C = '33333333-3333-4333-8333-333333333333'
/** A key naming no applied persona. */
const UNKNOWN_KEY = 'no_such_persona'


const ALLOWED_TEXT = '*Permission* — Allowed'
const DENIED_TEXT = '*Permission* — Denied by operator'
const AGENTS = ['claude', 'codex'] as const

/** Build the selected persona through the existing supported-persona fixture. */
function useAgent(agent: Persona['agent']) {
  h.personaA = makeMultiPersonaConfig([
    { name: PERSONA_A_NAME, agent, channels: [{ id: CHANNEL_A, delivery: 'all' }] },
  ], h.dir).personas[0]!
  h.applyPersona(h.personaA)
}

// ---------------------------------------------------------------------------
// Two-persona harness
// ---------------------------------------------------------------------------

interface Harness {
  dir: string
  personaA: Persona
  personaB: Persona
  /** DMs on, `dm.contact` set, prompts to its DM (`permission_prompts: 'dm'`). */
  personaD: Persona
  instanceA: string
  instanceB: string
  instanceD: string
  stubA: StubSlack
  stubB: StubSlack
  stubD: StubSlack
  /** Each persona's own stub client; `setUnavailable` makes one unavailable, `calls` records every key asked for. */
  clients: PersonaClients
  /** Every key `getPersona` was asked for, in order. */
  getPersonaCalls: string[]
  getPersona: (key: string) => Persona | undefined
  /** Replace the applied persona with this key, as a reload would (read by `getPersona` from then on). */
  applyPersona: (persona: ConfiguredPersona) => void
  removePersona: (key: string) => void
}

let h: Harness

function makeHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'click-persona-'))
  const config = makeMultiPersonaConfig(
    [
      { name: PERSONA_A_NAME, channels: [{ id: CHANNEL_A, delivery: 'all' }] },
      { name: PERSONA_B_NAME, channels: [{ id: CHANNEL_B, delivery: 'all' }] },
      {
        name: PERSONA_D_NAME,
        channels: [{ id: CHANNEL_D, delivery: 'all' }],
        dm: { enabled: true, contact: CONTACT_D },
        permission_prompts: 'dm',
      },
    ],
    dir,
  )
  const [personaA, personaB, personaD] = config.personas as [Persona, Persona, Persona]
  // Scripted Slack failures carry the sentinel wherever a real error can hold secrets.
  const stubA = makeStubSlack({ leakMarker: LEAK_SENTINEL })
  const stubB = makeStubSlack({ leakMarker: LEAK_SENTINEL })
  const stubD = makeStubSlack({ leakMarker: LEAK_SENTINEL })
  const stubs = new Map([[personaA.key, stubA], [personaB.key, stubB], [personaD.key, stubD]])
  const clients = makePersonaClients((key) => stubs.get(key))
  const byKey = new Map<string, ConfiguredPersona>(config.personas.map((p) => [p.key, p]))
  const getPersonaCalls: string[] = []
  return {
    dir,
    personaA,
    personaB,
    personaD,
    instanceA: personaInstanceId(personaA.key),
    instanceB: personaInstanceId(personaB.key),
    instanceD: personaInstanceId(personaD.key),
    stubA,
    stubB,
    stubD,
    clients,
    getPersonaCalls,
    getPersona: (key) => { getPersonaCalls.push(key); const p = byKey.get(key); return p && isSupportedPersona(p) ? p : undefined },
    applyPersona: (persona) => { byKey.set(persona.key, persona) },
    removePersona: (key) => { byKey.delete(key) },
  }
}

/**
 * Click-handler deps for persona A receiving the click, through the
 * harness's `clientFor` / `getPersona`. Overrides win (an explicit
 * `receivingPersonaKey: undefined` clears the receiving key).
 */
function clickDeps(overrides: Partial<ClickDeps> = {}): ClickDeps {
  return {
    receivingPersonaKey: h.personaA.key,
    clientFor: h.clients.clientFor,
    getPersona: h.getPersona,
    ...overrides,
  }
}

beforeEach(() => {
  _resetTrailFdForTests()
  h = makeHarness()
  // Initialize outage-state so withOutageDetection (used in the poller) does
  // not throw during seedLiveEntry ticks. Per-test calls to initOutageState
  // below override this with the decide-stub for click-handler assertions.
  initOutageState({ getClient: () => ({} as unknown as Client), notify: () => {} })
})

afterEach(() => {
  stopPermissionPoller()
  _resetPollerState()
  _resetOutageState()
  resetAdVersionRecheckForTests()
  rmSync(h.dir, { recursive: true, force: true })
})

/**
 * Run one poller tick over one `check_permission` spawn per `[persona,
 * requests]` pair, as a spawn of that persona writes it, whose open rows are
 * `requests`. The poller posts each prompt through the persona's client (the
 * harness stub) to its destination (its channel, or its DM, opened first) and
 * records the live entries.
 */
async function runSeedTick(
  spawns: Array<[Persona, ReturnType<typeof cannedPermissionRequest>[]]>,
): Promise<ManualInterval[]> {
  const getClient = () => ({
    list: async () => (cannedListResult({
      spawns: spawns.map(([persona]) => cannedListRow({ state: 'check_permission', agent: persona.agent }, persona, h.dir)),
    })),
    get: async ({ instance_id }: { instance_id: string }) => {
      const [persona, requests] = spawns.find(([p]) => personaInstanceId(p.key) === instance_id)!
      return cannedGetResultPlural(
        { state: 'check_permission', agent: persona.agent, permission_requests: requests },
        persona,
        h.dir,
      )
    },
  })
  initOutageState({ getClient: () => getClient() as unknown as Client, notify: () => {} })
  const ivl = startManualPoller({ serverLabelValue: '0123456789ab', getClient: getClient as never, clientFor: h.clients.clientFor, getPersona: h.getPersona, getPersonaConfig: () => null })
  await ivl.tick()
  return ivl.pending
}

/**
 * Seed a single live entry under the composite key
 * (cscb_<persona key>, requestToken) by running one poller tick. The prompt
 * posts on the persona's stub; the click handler's updates then accumulate
 * on the same stub's `calls.update`.
 */
async function seedLiveEntry(opts: {
  persona?: Persona
  requestToken: string
  requestId?: number
  toolInput?: string
}): Promise<{ pending: ManualInterval[] }> {
  const pending = await runSeedTick([[opts.persona ?? h.personaA, [
    cannedPermissionRequest({
      request_token: opts.requestToken,
      request_id: opts.requestId ?? 1,
      ...(opts.toolInput === undefined ? {} : { tool_input: opts.toolInput }),
    }),
  ]]])
  return { pending }
}

/**
 * Seed TWO live entries on persona A's spawn under different request_tokens.
 * Used to assert sibling independence on click. Pins both tokens to
 * known constants so the test can target a specific sibling.
 */
async function seedTwoSiblings(opts: {
  tokenA: string
  tokenB: string
}): Promise<{ pending: ManualInterval[] }> {
  const pending = await runSeedTick([[h.personaA, [
    cannedPermissionRequest({
      request_token: opts.tokenA,
      request_id: 1,
      tool_name: 'Bash',
      tool_input: JSON.stringify({ command: 'ls /tmp' }),
    }),
    cannedPermissionRequest({
      request_token: opts.tokenB,
      request_id: 2,
      tool_name: 'Edit',
      tool_input: JSON.stringify({ file_path: '/etc/hosts' }),
    }),
  ]]])
  return { pending }
}

/**
 * Build a decide-capturing client. Default behavior is to resolve with `{}`;
 * pass `throwOn` to inject an error on every call. The `calls` array is
 * mutated in place so individual tests can assert the decide-wire shape.
 */
function makeDecideStub(opts: { throwOn?: Error; delivery?: 'delivered' | 'not_confirmed' } = {}): {
  client: { decide: (params: DecideParams) => Promise<DecideResult> }
  calls: DecideParams[]
  unexpectedCalls: Array<{ method: string; params: unknown[] }>
} {
  const calls: DecideParams[] = []
  const unexpectedCalls: Array<{ method: string; params: unknown[] }> = []
  return {
    client: new Proxy({
      decide: async (params: DecideParams): Promise<DecideResult> => {
        calls.push(params)
        if (opts.throwOn) throw opts.throwOn
        return cannedDecideResult(opts.delivery)
      },
    }, {
      get(target, key, receiver) {
        if (Reflect.has(target, key) || typeof key !== 'string') return Reflect.get(target, key, receiver)
        return (...params: unknown[]) => {
          unexpectedCalls.push({ method: key, params })
          throw new Error(`unexpected AD method: ${key}`)
        }
      },
    }),
    calls,
    unexpectedCalls,
  }
}

// b.sh3 A2: the first call represents a performed post whose response was
// lost. Its timestamp is deliberately unknown to CSCB until a click supplies it.
const LOST_COPY = { channel: 'C0ORIGINAL', messageTs: '1700000000.000001' }
const RETRY_COPY_TS = '1700000000.000002'
const STALE_COPY_TEXT = '*Permission* — Already answered; this copy is stale'

async function duplicatePromptScenario(opts: { agent?: Persona['agent']; dm?: boolean; moved?: boolean; retry?: boolean; pending?: boolean; originalOnly?: boolean; shortRetry?: boolean; decideWait?: Promise<void> } = {}) {
  if (opts.agent) useAgent(opts.agent)
  const persona = opts.dm ? h.personaD : h.personaA
  const stub = opts.dm ? h.stubD : h.stubA
  const instance = personaInstanceId(persona.key)
  const knownChannel = opts.dm ? DM_D : opts.moved ? CHANNEL_B_MOVED : CHANNEL_A
  const lost = { ...LOST_COPY, channel: opts.dm ? DM_D : CHANNEL_A }
  const trail = makeTrailCapture()
  const logs: unknown[][] = []
  const log = (...args: unknown[]) => { logs.push(args) }
  const clock = createFakeClock()
  const hold = createPersonaDestinationHold({
    destinations: createPersonaDestinations({ log: line => log(line), getPersonaConfig: () => null }),
    getPersona: h.getPersona, clientFor: h.clients.clientFor, clock, log: line => log(line),
  })
  let permission: ReturnType<typeof cannedPermissionRequest> & { decision_reason: 'operator' | null } = {
    ...cannedPermissionRequest({ request_token: TOKEN_A, tool_name: 'Bash', tool_input: JSON.stringify({ command: 'printf original-copy-request' }) }), decision_reason: null,
  }
  const sibling = cannedPermissionRequest({ request_token: TOKEN_B, request_id: 2, tool_name: 'Edit', tool_input: JSON.stringify({ file_path: '/work/sibling.ts' }) })
  const neighbour = cannedPermissionRequest({ request_token: TOKEN_C, tool_name: 'Read', tool_input: JSON.stringify({ file_path: '/work/neighbour.ts' }) })
  const decisions: DecideParams[] = []
  const permissionCalls: unknown[] = []
  const rowCalls: unknown[] = []
  const accepted: Array<'allow' | 'deny'> = []
  let signalDecideStarted!: () => void
  const decideStarted = new Promise<void>(resolve => { signalDecideStarted = resolve })
  let mainVisible = true
  let includeSibling = false
  let mainNotFound = false
  let neighbourVisible = true
  const servingStatus = { state: 'up', identity: { botUserId: 'U0COPYBOT', botId: 'B0COPYBOT' } } as PersonaConnectionStatus
  const statuses = new Map<string, PersonaConnectionStatus | undefined>([[persona.key, servingStatus], [h.personaB.key, servingStatus]])
  const outcomeUp = new Set([persona.key, h.personaB.key])
  const isPersonaUp = createPersonaUpPredicate({ status: key => statuses.get(key) }, {
    isUp: key => outcomeUp.has(key), isApplied: key => h.getPersona(key) !== undefined,
  })
  const client = {
    list: async () => { rowCalls.push('list'); return cannedListResult({ spawns: [persona, h.personaB].map(p => cannedListRow({ state: 'check_permission', agent: p.agent }, p, h.dir)) }) },
    get: async ({ instance_id }: { instance_id: string }) => {
      rowCalls.push({ instance_id })
      return instance_id === instance
        ? cannedGetResultPlural({ state: 'check_permission', agent: persona.agent, permission_requests: [...(mainVisible ? [permission] : []), ...(includeSibling ? [sibling] : [])] }, persona, h.dir)
        : cannedGetResultPlural({ state: 'check_permission', permission_requests: neighbourVisible ? [neighbour] : [] }, h.personaB, h.dir)
    },
    decide: async (params: DecideParams) => {
      decisions.push(params)
      if (accepted.length) throw errAlreadyDecided()
      accepted.push(params.decision as 'allow' | 'deny')
      permission = { ...permission, decision: params.decision as 'allow' | 'deny',
        decision_reason: params.decision === 'deny' ? 'operator' : null,
        delivery: opts.pending ? 'not_confirmed' : 'delivered' }
      signalDecideStarted()
      if (opts.decideWait) await opts.decideWait
      return cannedDecideResult(opts.pending ? 'not_confirmed' : 'delivered')
    },
    getPermission: async (params: GetPermissionParams) => {
      permissionCalls.push(params)
      if (params.request_token === TOKEN_C) return cannedGetPermissionResponse({ request_token: TOKEN_C })
      if (mainNotFound) throw errPermissionRequestNotFound()
      return cannedGetPermissionResponse(permission)
    },
  }
  if (opts.dm) stub.script.open.push(openedDm(DM_D))
  stub.script.post.push({ kind: 'network' })
  if (opts.retry === false) stub.script.post.push(...Array.from({ length: 4 }, () => ({ kind: 'network' as const })))
  else {
    if (opts.shortRetry) stub.script.post.push({ kind: 'platform', error: 'invalid_blocks' })
    stub.script.post.push({ kind: 'ok', result: { ts: RETRY_COPY_TS } })
  }
  initOutageState({ getClient: () => client as unknown as Client, notify: () => {} })
  const ivl = startManualPoller({ serverLabelValue: '0123456789ab', getClient: () => client as unknown as Client, clientFor: h.clients.clientFor,
    getPersona: h.getPersona, getPersonaConfig: () => null, destinationHold: hold, emitTrail: trail.emit, log,
    isPersonaUp })
  await ivl.tick()
  expect(getLivePermission(instance, TOKEN_A)).toBeUndefined()
  expect(posts(stub)[0]?.channel).toBe(lost.channel)
  if (opts.moved) h.applyPersona({ ...persona, permission_prompts: knownChannel,
    channels: persona.channels.map(channel => ({ ...channel, id: knownChannel })) })
  // Permit the old baseline's definite-failure hold too: these click regressions
  // must reach the retry and fail on rendering, independently of the new policy.
  if (!opts.originalOnly) {
    await clock.advance(5000)
    await ivl.tick()
    if (opts.retry !== false) {
      includeSibling = true
      await ivl.tick()
    }
  }
  const originalBlocks = structuredClone(posts(stub)[0]!.blocks)
  const originalCopy = { ...lost, messageBlocks: originalBlocks, requestSection: postedRequest(stub) }
  const retryCopy = { channel: knownChannel, messageTs: RETRY_COPY_TS,
    get requestSection() { return postedRequest(stub, opts.shortRetry ? 2 : 1) }, messageBlocks: posts(stub)[opts.shortRetry ? 2 : 1]?.blocks }
  const siblingEntry = getLivePermission(instance, TOKEN_B)
  const neighbourEntry = getLivePermission(h.instanceB, TOKEN_C)
  const postCount = posts(stub).length
  const openCount = stub.calls.conversationsOpen.length
  const deps = clickDeps({ receivingPersonaKey: persona.key, emitTrail: trail.emit, log })
  return {
    stub, instance, persona, lost: originalCopy, retryCopy, knownChannel, trail, logs, clock, hold, ivl,
    decisions, permissionCalls, rowCalls, accepted, siblingEntry, neighbourEntry, servingStatus, decideStarted,
    click: (decision: 'allow' | 'deny', context: Parameters<typeof handlePermissionClick>[2] = originalCopy) => handlePermissionClick(encodePermissionActionId(decision, instance, TOKEN_A), deps, context),
    resolve: (delivery: 'delivered' | 'fallen_back') => { permission = { ...permission, delivery }; mainVisible = false },
    closeProjection: () => { mainVisible = false },
    notFound: () => { mainNotFound = true; mainVisible = false },
    closeNeighbour: () => { neighbourVisible = false },
    setConnectionStatus: (status: PersonaConnectionStatus | undefined) => { statuses.set(persona.key, status) },
    setBringUpOutcome: (up: boolean) => { if (up) outcomeUp.add(persona.key); else outcomeUp.delete(persona.key) },
    checkIsolation(neighbourClosed = false) {
      expect(getLivePermission(instance, TOKEN_B)).toBe(siblingEntry)
      expect(getLivePermission(h.instanceB, TOKEN_C)).toBe(neighbourClosed ? undefined : neighbourEntry)
      expect(updatesOn(h.stubB)).toEqual(neighbourClosed
        ? [copyVerdictUpdate({ channel: CHANNEL_B, messageTs: neighbourEntry!.messageTs, requestSection: postedRequest(h.stubB) }, ALLOWED_TEXT)] : [])
      expect(posts(h.stubB)).toHaveLength(1)
      expect(h.stubB.calls.conversationsOpen).toEqual([])
      expect(posts(stub)).toHaveLength(postCount)
      expect(stub.calls.conversationsOpen).toHaveLength(openCount)
      assertNoLeak({ logs, trail: trail.events, calls: stub.calls, decisions, permissionCalls })
    },
  }
}

/** Capture the actual posted request, independently of any later AD row. */
function postedRequest(stub: StubSlack, index = 0): unknown {
  const blocks = posts(stub)[index]!.blocks as unknown[]
  expect(blocks[0]).toMatchObject({ type: 'section', text: { type: 'mrkdwn' } })
  return structuredClone(blocks[0])
}

type ExpectedCopy = { channel: string; messageTs: string; requestSection: unknown }

function copyVerdictUpdate(target: ExpectedCopy, text: string) {
  return { channel: target.channel, ts: target.messageTs, text,
    blocks: [target.requestSection, { type: 'section', text: { type: 'mrkdwn', text } }] }
}

function expectCopyRepaints(stub: StubSlack, targets: ExpectedCopy[], text: string) {
  const calls = updatesOn(stub)
  expect(calls).toHaveLength(targets.length)
  expect(calls.map(c => [c.channel, c.ts]).sort()).toEqual(targets.map(t => [t.channel, t.messageTs]).sort())
  for (const call of calls) {
    const target = targets.find(t => t.channel === call.channel && t.messageTs === call.ts)!
    expect(call).toEqual(copyVerdictUpdate(target, text))
    expectNoMetadata(call)
    expect(JSON.stringify(call.blocks)).not.toMatch(/<@|<!here>|<!channel>/)
  }
}

describe('b.sh3 A2 duplicate permission copies', () => {
  test.each(['delivered', 'not_confirmed'] as const)('refusal during an awaited click suppresses late %s service and preserves other tracked state', async delivery => {
    const held = Promise.withResolvers<void>()
    const s = await duplicatePromptScenario({ originalOnly: true, pending: delivery === 'not_confirmed', decideWait: held.promise })
    const click = s.click('allow')
    await s.decideStarted
    h.applyPersona(refusedPersona(s.persona))
    const decisions = s.decisions.slice(), before = updatesOn(s.stub).slice()
    s.closeNeighbour()
    try { await s.ivl.tick() } finally { held.resolve(); await click }
    expect(s.decisions).toEqual(decisions)
    expect(updatesOn(s.stub)).toEqual(before)
    expect(getLivePermission(s.instance, TOKEN_B)).toBe(s.siblingEntry)
    expect(getLivePermission(h.instanceB, TOKEN_C)).toBeUndefined()
    await s.click('deny')
    expect(s.decisions).toEqual(decisions)
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_C }])
    assertNoLeak({ logs: s.logs, trail: s.trail.events })
  })

  test('b.v34 full lost original and short retry keep their own requests after a failed click update and poller retry', async () => {
    const s = await duplicatePromptScenario({ shortRetry: true, moved: true })
    expect(posts(s.stub)).toHaveLength(4) // lost full, rejected full, short retry, sibling
    expect(s.lost.requestSection).not.toEqual(s.retryCopy.requestSection)
    expect(JSON.stringify(s.lost.requestSection)).toContain('original-copy-request')
    expect(JSON.stringify(s.retryCopy.requestSection)).toContain('invalid_blocks')
    expect(JSON.stringify(s.retryCopy.requestSection)).not.toContain('original-copy-request')
    s.stub.script.update.push({ kind: 'network' }) // the tracked short copy fails first
    await s.click('allow') // discovers the lost original from its own message.blocks
    const expected = [copyVerdictUpdate(s.retryCopy, ALLOWED_TEXT), copyVerdictUpdate(s.lost, ALLOWED_TEXT)]
    expect(s.decisions).toEqual([{ instance_id: s.instance, request_token: TOKEN_A, decision: 'allow' }])
    expect(updatesOn(s.stub)).toEqual(expected)
    expect(s.permissionCalls).toEqual([])
    expect(getLivePermission(s.instance, TOKEN_A)?.handled).toBe(false)
    s.closeProjection()
    await s.ivl.tick()
    expect(updatesOn(s.stub)).toEqual([...expected, expected[0]])
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }])
    expect(s.decisions).toHaveLength(1)
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    s.checkIsolation()
  })

  test.each([
    { delivery: 'delivered', payload: 'missing', drop: false },
    { delivery: 'delivered', payload: 'missing', drop: true },
    { delivery: 'delivered', payload: 'different', drop: false },
    { delivery: 'delivered', payload: 'different', drop: true },
    { delivery: 'not_confirmed', payload: 'missing', drop: false },
    { delivery: 'not_confirmed', payload: 'missing', drop: true },
    { delivery: 'not_confirmed', payload: 'different', drop: false },
    { delivery: 'not_confirmed', payload: 'different', drop: true },
  ] as const)('b.v34 CR1-1: delayed $delivery response with $payload payload preserves the short request (closing sweep=$drop)', async ({ delivery, payload, drop }) => {
    const held = Promise.withResolvers<void>()
    const pending = delivery === 'not_confirmed'
    const s = await duplicatePromptScenario({ shortRetry: true, pending, decideWait: held.promise })
    const target = { channel: s.retryCopy.channel, messageTs: s.retryCopy.messageTs,
      requestSection: structuredClone(s.retryCopy.requestSection) }
    const expected = copyVerdictUpdate(target, ALLOWED_TEXT)
    expect(JSON.stringify(target.requestSection)).toContain('invalid_blocks')
    expect(target.requestSection).not.toEqual(s.lost.requestSection)
    const context = { channel: target.channel, messageTs: target.messageTs,
      ...(payload === 'different' ? { messageBlocks: s.lost.messageBlocks } : {}) }
    // The raw payload is weaker than the known short copy. Hold the response
    // after AD records the decision, so a closing sweep can remove that copy.
    const click = s.click('allow', context)
    await s.decideStarted
    try {
      expect(s.decisions).toEqual([{ instance_id: s.instance, request_token: TOKEN_A, decision: 'allow' }])
      expect(s.permissionCalls).toEqual([])
      expect(updatesOn(s.stub)).toEqual([])
      if (drop) {
        s.resolve('delivered')
        await s.ivl.tick()
        expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
        expect(updatesOn(s.stub)).toEqual([expected])
        expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }])
      } else {
        expect(getLivePermission(s.instance, TOKEN_A)).toBeDefined()
      }
    } finally {
      held.resolve()
      await click
    }
    if (pending) {
      // This delayed response predates the poller's delivered observation.
      // Reconcile once more to exercise the snapshot it re-registered.
      expect(updatesOn(s.stub)).toEqual(drop ? [expected] : [])
      s.resolve('delivered')
      await s.ivl.tick()
    }
    expect(s.decisions).toEqual([{ instance_id: s.instance, request_token: TOKEN_A, decision: 'allow' }])
    expect(s.accepted).toEqual(['allow'])
    expect(s.permissionCalls).toEqual(Array.from({ length: Number(drop) + Number(pending) }, () => ({ request_token: TOKEN_A })))
    // Every edit, including one after entry removal, must use this copy's
    // original short section. Neither the rejected input nor payload wins.
    expect(updatesOn(s.stub).at(-1)).toEqual(expected)
    const expectedUpdates = drop ? [expected, expected] : [expected]
    expect(updatesOn(s.stub)).toEqual(expectedUpdates)
    for (const update of updatesOn(s.stub)) {
      expect(JSON.stringify(update.blocks)).not.toContain('original-copy-request')
      expectNoMetadata(update)
    }
    const renders = s.trail.events.filter(event => event.event === 'cscb.chat_update.attempted')
    expect(renders.map(event => ({ channel: event.channel, ts: event['message_ts'], text: event['text'], blocks: event['blocks'] })))
      .toEqual(expectedUpdates)
    s.checkIsolation()
  })

  test.each(['delivered', 'not_confirmed'] as const)('b.sh3 deferred retry post preserves the clicked original and %s delivery state', async delivery => {
    const pending = delivery === 'not_confirmed'
    const s = await duplicatePromptScenario({ originalOnly: true, pending })
    const retry = makeDeferredWebApiCall()
    s.stub.script.post.splice(0, 1, retry.outcome)
    await s.clock.advance(5000)
    await s.ivl.tick() // The retry is issued, but Slack has not returned its ts.
    expect(posts(s.stub)).toHaveLength(2)
    expect(posts(s.stub).map(call => call.channel)).toEqual([s.lost.channel, s.knownChannel])
    expect(retry.settled).toBe(false)
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    expect(s.permissionCalls).toEqual([])
    if (!pending) s.stub.script.update.push({ kind: 'network' })
    await s.click('allow')
    expect(s.decisions).toEqual([{ instance_id: s.instance, request_token: TOKEN_A, decision: 'allow' }])
    expect(s.accepted).toEqual(['allow'])
    expect(s.permissionCalls).toEqual([])
    expect(updatesOn(s.stub)).toEqual(pending ? [] : [copyVerdictUpdate(s.lost, ALLOWED_TEXT)])
    expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ handled: false })
    if (pending) expect(getLivePermission(s.instance, TOKEN_A)?.awaitingDelivery).toBe(true)
    retry.settle({ kind: 'ok', result: { ts: RETRY_COPY_TS } })
    // fire() in tick runs synchronously while the old tick is still in flight;
    // its settle window lets that held tick finish, without starting a new one.
    await s.ivl.tick()
    const afterRegistration = {
      awaitingDelivery: getLivePermission(s.instance, TOKEN_A)?.awaitingDelivery,
      reads: s.permissionCalls.slice(), updates: updatesOn(s.stub).slice(),
    }
    if (pending) {
      await s.ivl.tick()
      expect(updatesOn(s.stub)).toEqual([])
      s.stub.script.update.push({ kind: 'network' })
    }
    const pendingReads = s.permissionCalls.slice()
    s.resolve('delivered')
    await s.ivl.tick()
    const closureUpdates = updatesOn(s.stub).slice(pending ? 0 : 1)
    const readsAfterClosure = s.permissionCalls.slice()
    if (pending) await s.ivl.tick() // Retry only the original's rejected closure update.
    const finalUpdates = updatesOn(s.stub).slice()
    const finalReads = s.permissionCalls.slice()
    const remainingEntry = getLivePermission(s.instance, TOKEN_A)
    await s.ivl.tick()
    if (pending) {
      expect(afterRegistration).toEqual({ awaitingDelivery: true,
        reads: [{ request_token: TOKEN_A }], updates: [] })
      expect(pendingReads).toEqual([{ request_token: TOKEN_A }, { request_token: TOKEN_A }])
    } else {
      expect(afterRegistration.reads).toEqual([])
      expect(afterRegistration.updates).toEqual([copyVerdictUpdate(s.lost, ALLOWED_TEXT)])
      expect(pendingReads).toEqual([])
    }
    const originalUpdate = copyVerdictUpdate(s.lost, ALLOWED_TEXT)
    const retryUpdate = copyVerdictUpdate(s.retryCopy, ALLOWED_TEXT)
    expect(closureUpdates).toHaveLength(2)
    expect(closureUpdates).toEqual(expect.arrayContaining([originalUpdate, retryUpdate]))
    expect(readsAfterClosure).toEqual([...pendingReads, { request_token: TOKEN_A }])
    expect(finalUpdates).toEqual(pending
      ? [...closureUpdates, originalUpdate] : [originalUpdate, ...closureUpdates])
    expect(finalReads).toEqual(pending
      ? [...readsAfterClosure, { request_token: TOKEN_A }] : readsAfterClosure)
    expect(s.trail.events.filter(e => e.event === 'cscb.chat_update.attempted').map(e => e['ok']))
      .toEqual([false, true, true])
    expect(remainingEntry).toBeUndefined()
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    expect(updatesOn(s.stub)).toEqual(finalUpdates)
    expect(s.permissionCalls).toEqual(finalReads)
    expect(s.decisions).toHaveLength(1)
    expect(s.accepted).toEqual(['allow'])
    expect(getLivePermission(h.instanceB, TOKEN_C)).toBe(s.neighbourEntry)
    expect(updatesOn(h.stubB)).toEqual([])
    expect(posts(h.stubB)).toHaveLength(1)
    expect(posts(s.stub)).toHaveLength(2)
    expect(s.stub.calls.conversationsOpen).toEqual([])
    expect(h.stubB.calls.conversationsOpen).toEqual([])
    assertNoLeak({ logs: s.logs, trail: s.trail.events, calls: s.stub.calls, decisions: s.decisions, permissionCalls: s.permissionCalls })
  })

  test.each([
    ['forget', 'delivered'], ['forget', 'not_confirmed'],
    ['remove', 'delivered'], ['remove', 'not_confirmed'],
  ] as const)('b.sh3 deferred decide after persona %s ignores late %s response while a healthy neighbour closes', async (operation, delivery) => {
    let releaseDecide!: () => void
    const decideWait = new Promise<void>(resolve => { releaseDecide = resolve })
    const s = await duplicatePromptScenario({ originalOnly: true, pending: delivery === 'not_confirmed', decideWait })
    const click = s.click('allow')
    await s.decideStarted
    try {
      expect(s.decisions).toEqual([{ instance_id: s.instance, request_token: TOKEN_A, decision: 'allow' }])
      expect(s.accepted).toEqual(['allow'])
      expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
      expect(updatesOn(s.stub)).toEqual([])
      expect(s.permissionCalls).toEqual([])
      forgetPersonaPrompts(s.persona.key)
      if (operation === 'remove') {
        h.removePersona(s.persona.key)
        h.clients.setUnavailable(s.persona.key)
        s.setConnectionStatus(undefined)
        s.setBringUpOutcome(false)
      }
      s.closeProjection()
      s.closeNeighbour()
      await s.ivl.tick() // A blocked decide must not block another persona's closure.
      expect(s.permissionCalls).toEqual([{ request_token: TOKEN_C }])
      s.checkIsolation(true)
    } finally {
      releaseDecide()
      await click
    }
    const afterDecide = {
      entryRecreated: getLivePermission(s.instance, TOKEN_A) !== undefined,
      updates: updatesOn(s.stub).slice(), reads: s.permissionCalls.slice(),
    }
    const laterTicks = []
    for (let tick = 0; tick < 3; tick++) {
      if (tick === 1) s.resolve('delivered')
      if (tick === 2) s.notFound() // Even a missing AD request must not leave an orphan read loop.
      await s.ivl.tick()
      laterTicks.push({ entryRecreated: getLivePermission(s.instance, TOKEN_A) !== undefined,
        updates: updatesOn(s.stub).slice(), reads: s.permissionCalls.slice() })
    }
    s.checkIsolation(true)
    expect(s.decisions).toHaveLength(1)
    expect(s.accepted).toEqual(['allow'])
    const forgotten = { entryRecreated: false, updates: [], reads: [{ request_token: TOKEN_C }] }
    expect(afterDecide).toEqual(forgotten)
    expect(laterTicks).toEqual([forgotten, forgotten, forgotten])
  })

  test('pin: exports the exact buttonless stale-copy text without blocking baseline behavior tests on a missing export', async () => {
    const exports = await import('../src/permission-click-handler.ts')
    expect(Reflect.get(exports, 'ALREADY_ANSWERED_PROMPT_TEXT')).toBe(STALE_COPY_TEXT)
  })

  test.each(AGENTS.flatMap(agent => (['allow', 'deny'] as const).map(decision => [agent, decision] as const)))('%s lost original clicked first (%s): one decision repaints both copies, leaving siblings alone', async (agent, decision) => {
    const s = await duplicatePromptScenario({ agent, moved: true })
    const rowsBefore = s.rowCalls.slice()
    expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ messageTs: RETRY_COPY_TS })
    expect(await s.click(decision)).toBe(true)
    expect(s.decisions).toEqual([{ instance_id: s.instance, request_token: TOKEN_A, decision }])
    expect(s.accepted).toEqual([decision])
    expect(s.permissionCalls).toEqual([]) // no pre-decide get
    expect(s.rowCalls).toEqual(rowsBefore)
    expectCopyRepaints(s.stub, [s.lost, s.retryCopy], decision === 'allow' ? ALLOWED_TEXT : DENIED_TEXT)
    s.checkIsolation()
  })

  test.each(['allow', 'deny'] as const)('known retry clicked first (%s): opposing late original click stays stale after live entry drops', async decision => {
    const s = await duplicatePromptScenario()
    await s.click(decision, s.retryCopy)
    expectCopyRepaints(s.stub, [s.retryCopy], decision === 'allow' ? ALLOWED_TEXT : DENIED_TEXT)
    // No update to the undiscovered timestamp before the event supplies it.
    s.closeProjection()
    await s.ivl.tick()
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    const before = updatesOn(s.stub).length
    const readsBefore = s.permissionCalls.length
    await s.click(decision === 'allow' ? 'deny' : 'allow')
    expect(s.accepted).toEqual([decision])
    expect(s.decisions.map(c => c.decision)).toEqual([decision, decision === 'allow' ? 'deny' : 'allow'])
    expect(s.permissionCalls).toHaveLength(readsBefore)
    expect(updatesOn(s.stub).slice(before)).toEqual([copyVerdictUpdate(s.lost, STALE_COPY_TEXT)])
    expect(s.trail.events.filter(e => e.event === 'cscb.ad_decide.attempted').map(e => e['result_class'])).toEqual(['ok', 'ErrAlreadyDecided'])
    s.checkIsolation()
  })

  test.each(AGENTS.flatMap(agent => (['delivered', 'fallen_back'] as const).map(delivery => [agent, delivery] as const)))('%s unconfirmed original-copy click retains all copies and polls once per request until %s', async (agent, delivery) => {
    const s = await duplicatePromptScenario({ agent, pending: true })
    const rowsBefore = s.rowCalls.slice()
    await s.click('allow')
    expect(s.rowCalls).toEqual(rowsBefore)
    expect(updatesOn(s.stub)).toEqual([])
    expect(s.permissionCalls).toEqual([])
    expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ handled: false, awaitingDelivery: true })
    for (let i = 0; i < 2; i++) {
      await s.ivl.tick()
      expect(s.permissionCalls).toHaveLength(i + 1)
      expect(updatesOn(s.stub)).toEqual([])
    }
    s.resolve(delivery)
    await s.ivl.tick()
    expect(s.permissionCalls).toEqual(Array.from({ length: 3 }, () => ({ request_token: TOKEN_A })))
    expectCopyRepaints(s.stub, [s.lost, s.retryCopy], delivery === 'delivered' ? ALLOWED_TEXT : RELAY_FALLEN_BACK_TEXT)
    if (delivery === 'fallen_back') {
      expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ handled: false })
      await s.ivl.tick()
      expect(updatesOn(s.stub)).toHaveLength(2)
      expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ handled: false })
      expect(s.permissionCalls).toEqual(Array.from({ length: 4 }, () => ({ request_token: TOKEN_A })))
    }
    expect(s.decisions).toHaveLength(1)
    s.checkIsolation()
  })

  test('unconfirmed click with only the discovered lost copy is retained for delivered reconciliation', async () => {
    const s = await duplicatePromptScenario({ retry: false, pending: true })
    await s.click('deny')
    expect(updatesOn(s.stub)).toEqual([])
    expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ awaitingDelivery: true, handled: false })
    s.resolve('delivered')
    await s.clock.advance(10000) // old baseline's second hold is not the reason to fail
    await s.ivl.tick()
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }])
    expectCopyRepaints(s.stub, [s.lost], DENIED_TEXT)
    s.checkIsolation()
  })

  test.each(['update-rejects', 'client-unavailable'] as const)('b.sh3 delivered click on the only lost original reconciles after %s without a second decide', async failure => {
    const s = await duplicatePromptScenario({ originalOnly: true })
    expect(posts(s.stub)).toHaveLength(1)
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    if (failure === 'update-rejects') s.stub.script.update.push({ kind: 'network' })
    else h.clients.setUnavailable(s.persona.key)
    expect(await s.click('allow')).toBe(true)
    expect(s.decisions).toEqual([{ instance_id: s.instance, request_token: TOKEN_A, decision: 'allow' }])
    expect(s.accepted).toEqual(['allow'])
    expect(s.permissionCalls).toEqual([])
    const firstUpdateCount = failure === 'update-rejects' ? 1 : 0
    expect(updatesOn(s.stub)).toHaveLength(firstUpdateCount)
    if (failure === 'update-rejects') {
      expectCopyRepaints(s.stub, [s.lost], ALLOWED_TEXT)
      expect(s.trail.events.find(e => e.event === 'cscb.chat_update.attempted')).toMatchObject({ ok: false })
    }
    h.clients.setUnavailable(s.persona.key, false)
    s.closeProjection()
    await s.ivl.tick()
    expect(updatesOn(s.stub)).toHaveLength(firstUpdateCount + 1)
    expect(updatesOn(s.stub).at(-1)).toEqual(copyVerdictUpdate(s.lost, ALLOWED_TEXT))
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }])
    expect(s.decisions).toHaveLength(1)
    await s.ivl.tick()
    expect(updatesOn(s.stub)).toHaveLength(firstUpdateCount + 1)
    expect(s.permissionCalls).toHaveLength(1)
    expect(s.decisions).toHaveLength(1)
    s.checkIsolation()
  })

  test.each([0, 1])('copy update failure at position %i still tries the other copy and reconciles the failed rendering', async failureIndex => {
    const s = await duplicatePromptScenario()
    const expected = [s.retryCopy, s.lost].map(target => copyVerdictUpdate(target, ALLOWED_TEXT))
    s.stub.script.update.push(...Array.from({ length: failureIndex }, () => ({ kind: 'ok' as const })), { kind: 'network' })
    await s.click('allow')
    expect(updatesOn(s.stub)).toHaveLength(2)
    expect(updatesOn(s.stub)).toEqual(expected)
    const failed = s.trail.events.find(e => e.event === 'cscb.chat_update.attempted' && e['ok'] === false)!
    expect(failed).toBeDefined()
    expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ handled: false })
    s.closeProjection()
    await s.ivl.tick()
    expect(s.decisions).toHaveLength(1)
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }])
    expect(updatesOn(s.stub)).toEqual([...expected, expected[failureIndex]])
    expect(s.trail.events.filter(e => e.event === 'cscb.chat_update.attempted').map(e => ({
      channel: e.channel, ts: e['message_ts'], text: e['text'], ok: e['ok'],
    }))).toEqual([
      ...expected.map((call, index) => ({ channel: call.channel, ts: call.ts, text: call.text, ok: index !== failureIndex })),
      { channel: failed.channel, ts: failed['message_ts'], text: ALLOWED_TEXT, ok: true },
    ])
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    s.checkIsolation()
  })

  test.each([
    ['closed-projection', 0], ['closed-projection', 1], ['not-found', 0], ['not-found', 1],
  ] as const)('b.sh3 poller %s retains copy update failure at position %i and retries only that target', async (closure, failureIndex) => {
    const s = await duplicatePromptScenario({ pending: true })
    await s.click('allow')
    const entry = getLivePermission(s.instance, TOKEN_A)!
    expect(entry).toMatchObject({ handled: false, awaitingDelivery: true })
    expect(updatesOn(s.stub)).toEqual([])
    expect(s.permissionCalls).toEqual([])
    s.resolve('delivered')
    if (closure === 'not-found') s.notFound()
    const text = closure === 'not-found' ? '*Permission* — Denied (closed)' : ALLOWED_TEXT
    const targets = [s.retryCopy, s.lost]
    const expected = targets.map(target => copyVerdictUpdate(target, text))
    s.stub.script.update.push(...Array.from({ length: failureIndex }, () => ({ kind: 'ok' as const })), { kind: 'network' })
    await s.ivl.tick()
    expect(updatesOn(s.stub)).toEqual(expected) // Both targets were tried despite either one's rejection.
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }])
    expect(getLivePermission(s.instance, TOKEN_A)).toBe(entry)
    expect(entry.handled).toBe(false)
    expect(s.decisions).toEqual([{ instance_id: s.instance, request_token: TOKEN_A, decision: 'allow' }])
    s.checkIsolation()
    await s.ivl.tick()
    expect(updatesOn(s.stub)).toEqual([...expected, expected[failureIndex]])
    expect(s.trail.events.filter(e => e.event === 'cscb.chat_update.attempted').map(e => ({
      channel: e.channel, ts: e['message_ts'], text: e['text'], ok: e['ok'],
    }))).toEqual([
      ...expected.map((call, index) => ({ channel: call.channel, ts: call.ts, text: call.text, ok: index !== failureIndex })),
      { channel: expected[failureIndex]!.channel, ts: expected[failureIndex]!.ts, text, ok: true },
    ])
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }, { request_token: TOKEN_A }])
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    expect(s.decisions).toHaveLength(1)
    s.checkIsolation()
    await s.ivl.tick()
    expect(updatesOn(s.stub)).toEqual([...expected, expected[failureIndex]])
    expect(s.permissionCalls).toHaveLength(2)
    expect(s.decisions).toHaveLength(1)
    s.checkIsolation()
  })

  test('DM destination changes never reroute retained copies or open another DM', async () => {
    const s = await duplicatePromptScenario({ dm: true, pending: true })
    await s.click('allow')
    h.applyPersona({ ...s.persona, permission_prompts: CHANNEL_D, dm: { ...s.persona.dm, enabled: false, contact: CONTACT_D_MOVED } })
    s.resolve('delivered')
    await s.ivl.tick()
    expectCopyRepaints(s.stub, [s.lost, s.retryCopy], ALLOWED_TEXT)
    s.checkIsolation()
  })

  test('a not-up persona retains both copies while its healthy neighbour closes, then reconciles when both production up inputs recover', async () => {
    const s = await duplicatePromptScenario({ pending: true })
    await s.click('allow')
    const entry = getLivePermission(s.instance, TOKEN_A)!
    const originalPosts = posts(s.stub).slice()
    s.setConnectionStatus(undefined)
    s.setBringUpOutcome(false)
    s.resolve('delivered')
    s.closeNeighbour()
    await s.ivl.tick()
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_C }])
    expectCopyRepaints(h.stubB, [{ channel: CHANNEL_B, messageTs: s.neighbourEntry!.messageTs, requestSection: postedRequest(h.stubB) }], ALLOWED_TEXT)
    expect(updatesOn(s.stub)).toEqual([])
    expect(posts(s.stub)).toEqual(originalPosts)
    expect(getLivePermission(s.instance, TOKEN_A)).toBe(entry)
    expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ awaitingDelivery: true })
    s.checkIsolation(true)
    s.setConnectionStatus(s.servingStatus) // A serving connection alone is insufficient without bring-up outcome up.
    await s.ivl.tick()
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_C }])
    expect(updatesOn(s.stub)).toEqual([])
    expect(posts(s.stub)).toEqual(originalPosts)
    expect(getLivePermission(s.instance, TOKEN_A)).toBe(entry)
    expect(entry.awaitingDelivery).toBe(true)
    s.checkIsolation(true)
    s.setBringUpOutcome(true)
    await s.ivl.tick()
    expect(s.permissionCalls).toEqual([{ request_token: TOKEN_C }, { request_token: TOKEN_A }])
    expectCopyRepaints(s.stub, [s.lost, s.retryCopy], ALLOWED_TEXT)
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    expect(s.decisions).toHaveLength(1)
    s.checkIsolation(true)
  })

  test.each(['forget', 'reset'] as const)('%s removes every retained copy while an unrelated persona continues', async operation => {
    const s = await duplicatePromptScenario({ pending: true })
    await s.click('allow')
    if (operation === 'forget') forgetPersonaPrompts(s.persona.key)
    else _resetPollerState()
    expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
    if (operation === 'forget') expect(getLivePermission(h.instanceB, TOKEN_C)).toBe(s.neighbourEntry)
    s.resolve('delivered')
    await s.ivl.tick()
    expect(updatesOn(s.stub)).toEqual([])
    expect(s.permissionCalls).toEqual([])
    expect(s.decisions).toHaveLength(1)
    assertNoLeak({ logs: s.logs, trail: s.trail.events, calls: s.stub.calls })
  })

  test.each([
    ['ErrAlreadyDecided', errAlreadyDecided, STALE_COPY_TEXT],
    ['ErrNoOpenPermissionRequest', errNoOpenPermissionRequest, NO_OPEN_REQUEST_TEXT],
    ['ErrRelayFallenBack', errRelayFallenBack, RELAY_FALLEN_BACK_TEXT],
  ] as const)('%s repaints a clicked untracked copy with no extra AD call or Slack post', async (_name, makeError, text) => {
    await seedLiveEntry({ requestToken: TOKEN_A, toolInput: JSON.stringify({ command: 'printf old-message-request' }) })
    const clicked = { ...LOST_COPY, messageBlocks: structuredClone(posts(h.stubA)[0]!.blocks), requestSection: postedRequest(h.stubA) }
    stopPermissionPoller()
    _resetPollerState()
    const decide = makeDecideStub({ throwOn: makeError() })
    const trail = makeTrailCapture()
    const logs: unknown[][] = []
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(encodePermissionActionId('deny', h.instanceA, TOKEN_A), clickDeps({ emitTrail: trail.emit, log: (...args) => { logs.push(args) } }), clicked)
    expect(decide.calls).toEqual([{ instance_id: h.instanceA, request_token: TOKEN_A, decision: 'deny' }])
    expectCopyRepaints(h.stubA, [clicked], text)
    expect(slackCalls(h.stubA)).toBe(2) // one original post, one repaint
    expect(slackCalls(h.stubB, h.stubD)).toBe(0)
    assertNoLeak({ logs, trail: trail.events, calls: h.stubA.calls })
  })

  test('ErrAlreadyDecided with no context and no known target stays decide-only', async () => {
    const decide = makeDecideStub({ throwOn: errAlreadyDecided() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(encodePermissionActionId('deny', h.instanceA, TOKEN_A), clickDeps())
    expect(decide.calls).toHaveLength(1)
    expect(slackCalls(h.stubA, h.stubB, h.stubD)).toBe(0)
  })

  test.each([
    ['ErrNoOpenPermissionRequest', errNoOpenPermissionRequest, NO_OPEN_REQUEST_TEXT],
    ['ErrRelayFallenBack', errRelayFallenBack, RELAY_FALLEN_BACK_TEXT],
  ] as const)('%s repaints both clicked and tracked copies without treating the refusal as an applied verdict', async (name, makeError, text) => {
    const s = await duplicatePromptScenario()
    const decide = makeDecideStub({ throwOn: makeError() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await s.click('deny')
    expect(decide.calls).toHaveLength(1)
    const targets = [s.lost, s.retryCopy]
    expectCopyRepaints(s.stub, targets, text)
    expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ handled: false })
    if (name === 'ErrRelayFallenBack') {
      expect(s.permissionCalls).toEqual([])
      s.resolve('fallen_back')
      await s.ivl.tick()
      expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }])
      // Existing poller reconciliation repeats the click handler's repaint.
      // Every copy in both batches must carry the same shared text and section.
      expectCopyRepaints(s.stub, [...targets, ...targets], RELAY_FALLEN_BACK_TEXT)
      expect(getLivePermission(s.instance, TOKEN_A)).toMatchObject({ handled: false })
      s.notFound()
      await s.ivl.tick()
      expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }, { request_token: TOKEN_A }])
      expect(updatesOn(s.stub)).toHaveLength(6)
      for (const call of updatesOn(s.stub).slice(4)) {
        expect(call.text).toBe('*Permission* — Denied (closed)')
        const target = targets.find(t => t.channel === call.channel && t.messageTs === call.ts)!
        expect(call).toEqual(copyVerdictUpdate(target, '*Permission* — Denied (closed)'))
      }
      expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
      expect(decide.calls).toHaveLength(1)
    } else {
      s.notFound()
      await s.ivl.tick()
      expect(s.permissionCalls).toEqual([{ request_token: TOKEN_A }])
      const finalUpdates = updatesOn(s.stub).slice(targets.length)
      expect(finalUpdates).toHaveLength(targets.length)
      for (const call of finalUpdates) {
        const target = targets.find(t => t.channel === call.channel && t.messageTs === call.ts)!
        expect(call).toEqual(copyVerdictUpdate(target, '*Permission* — Denied (closed)'))
      }
      expect(getLivePermission(s.instance, TOKEN_A)).toBeUndefined()
      expect(decide.calls).toHaveLength(1)
    }
    s.checkIsolation()
  })

  test.each([
    {}, { channel: 'C0UNPAIRED' }, { messageTs: 'unpaired-ts' },
    { channel: '', messageTs: 'unpaired-ts' }, { channel: 'C0UNPAIRED', messageTs: '' },
    { channel: 12, messageTs: 'unpaired-ts' }, { channel: 'C0UNPAIRED', messageTs: 12 },
  ])('malformed click context %j never mixes a discovered field with the tracked primary', async context => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const entry = getLivePermission(h.instanceA, TOKEN_A)!
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(encodePermissionActionId('allow', h.instanceA, TOKEN_A), clickDeps(), context as never)
    expect(decide.calls).toHaveLength(1)
    expectCopyRepaints(h.stubA, [{ channel: entry.channelId, messageTs: entry.messageTs, requestSection: postedRequest(h.stubA) }], ALLOWED_TEXT)
  })

  test.each(['invalid-action', 'wrong-persona'] as const)('%s with a valid target discovers and updates nothing', async scenario => {
    const decide = makeDecideStub()
    const trail = makeTrailCapture()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const action = scenario === 'invalid-action' ? 'invalid-action' : encodePermissionActionId('allow', h.instanceA, TOKEN_A)
    await handlePermissionClick(action, clickDeps({ receivingPersonaKey: h.personaB.key, emitTrail: trail.emit, log: () => {} }), LOST_COPY)
    expect(decide.calls).toEqual([])
    expect(slackCalls(h.stubA, h.stubB, h.stubD)).toBe(0)
    expect(getLivePermission(h.instanceA, TOKEN_A)).toBeUndefined()
    assertNoLeak(trail.events)
  })
})

// ---------------------------------------------------------------------------
// Malformed action_id — parse first
// ---------------------------------------------------------------------------

describe('handlePermissionClick — non-matching action ids', () => {
  test('returns false on non-perm action id; no AD or chat call', async () => {
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []
    const handled = await handlePermissionClick(
      'some_other_action',
      clickDeps({ receivingPersonaKey: undefined, log: (...args) => { logs.push(args) } }),
    )
    expect(handled).toBe(false)
    expect(decide.calls).toHaveLength(0)
    expect(slackCalls(h.stubA)).toBe(0)
    expect(slackCalls(h.stubB)).toBe(0)
    // Parse first: no bypass log line, and the persona is never resolved.
    expect(logs).toHaveLength(0)
    expect(h.getPersonaCalls).toHaveLength(0)
    expect(h.clients.calls).toHaveLength(0)
  })

  test('returns false on perm action id missing the cscb_ prefix; no AD or chat call', async () => {
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []
    const handled = await handlePermissionClick(
      `perm_allow_NOT_CSCB_PREFIX_${TOKEN_A}`,
      clickDeps({ receivingPersonaKey: undefined, log: (...args) => { logs.push(args) } }),
    )
    expect(handled).toBe(false)
    expect(decide.calls).toHaveLength(0)
    expect(slackCalls(h.stubA)).toBe(0)
    expect(slackCalls(h.stubB)).toBe(0)
    expect(logs).toHaveLength(0)
    expect(h.getPersonaCalls).toHaveLength(0)
  })

  test('returns false on perm action id with non-UUID trailing segment', async () => {
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []
    const handled = await handlePermissionClick(
      `perm_allow_${h.instanceA}_42`,
      clickDeps({ receivingPersonaKey: undefined, log: (...args) => { logs.push(args) } }),
    )
    expect(handled).toBe(false)
    expect(decide.calls).toHaveLength(0)
    expect(slackCalls(h.stubA)).toBe(0)
    expect(slackCalls(h.stubB)).toBe(0)
    // Parse first: a malformed perm_ id never reaches the bypass log line.
    expect(logs).toHaveLength(0)
    expect(h.getPersonaCalls).toHaveLength(0)
  })

  test('a malformed perm_ id is not handled even when a receiving persona is known', async () => {
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const handled = await handlePermissionClick(`perm_deny_${h.instanceA}_42`, clickDeps())
    expect(handled).toBe(false)
    expect(decide.calls).toHaveLength(0)
    expect(slackCalls(h.stubA)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Happy path — decide → chat.update → markHandled
// ---------------------------------------------------------------------------

describe('handlePermissionClick — happy path', () => {
  test.each(AGENTS.flatMap(agent => (['allow', 'deny'] as const).map(decision => [agent, decision] as const)))('%s %s recorded but not_confirmed leaves the prompt unhandled for polling', async (agent, decision) => {
    useAgent(agent)
    await seedLiveEntry({ requestToken: TOKEN_A })
    const decide = makeDecideStub({ delivery: 'not_confirmed' })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    expect(await handlePermissionClick(encodePermissionActionId(decision, h.instanceA, TOKEN_A), clickDeps())).toBe(true)
    expect(decide.calls).toEqual([{ instance_id: h.instanceA, request_token: TOKEN_A, decision }])
    expect(updatesOn(h.stubA)).toEqual([])
    expect(updatesOn(h.stubB)).toEqual([])
    expect(getLivePermission(h.instanceA, TOKEN_A)).toMatchObject({ handled: false, awaitingDelivery: true })
  })

  test.each(AGENTS.flatMap(agent => (['delivered', 'fallen_back'] as const).map(outcome => [agent, outcome] as const)))('%s posted child prompt → parent Stop → not_confirmed click → %s resolution', async (agent, outcome) => {
    useAgent(agent)
    let permission = cannedPermissionRequest({ request_token: TOKEN_A, request_id: 1 })
    const sibling = cannedPermissionRequest({ request_token: TOKEN_B, request_id: 2, tool_name: 'Edit', tool_input: JSON.stringify({ file_path: '/work/sibling.ts' }) })
    let parentState: 'check_permission' | 'waiting' | 'ask_user' | 'working' = 'check_permission'
    const identity = { agent, session_id: 'original-live-session', started_at: '2026-05-24T11:59:00Z' }
    const rowCalls: unknown[] = []
    const decideCalls: DecideParams[] = []
    const permissionCalls: unknown[] = []
    const client = {
      list: async () => { rowCalls.push('list'); return cannedListResult({ spawns: [cannedListRow({ ...identity, state: parentState }, h.personaA, h.dir)] }) },
      get: async () => {
        const row = cannedGetResultPlural({ ...identity, state: parentState,
          permission_requests: parentState === 'check_permission' ? [permission, sibling] : [],
          unproven_requests: [permission, sibling],
        }, h.personaA, h.dir)
        rowCalls.push(row)
        return row
      },
      decide: async (params: DecideParams) => {
        decideCalls.push(params)
        permission = { ...permission, decision: 'allow', delivery: 'not_confirmed' }
        return cannedDecideResult('not_confirmed')
      },
      getPermission: async (params: unknown) => {
        permissionCalls.push(params)
        return cannedGetPermissionResponse({ ...permission, decision_reason: null })
      },
    }
    initOutageState({ getClient: () => client as unknown as Client, notify: () => {} })
    const ivl = startManualPoller({ serverLabelValue: '0123456789ab', getClient: () => client as unknown as Client, clientFor: h.clients.clientFor, getPersona: h.getPersona, getPersonaConfig: () => null })
    await ivl.tick()
    const original = getLivePermission(h.instanceA, TOKEN_A)!
    const siblingEntry = getLivePermission(h.instanceA, TOKEN_B)!
    expect(posts(h.stubA)).toHaveLength(2)
    // AD still publishes the same undecided child after the parent's Stop,
    // ask_user and next turn. No child id or main-turn eligibility is invented.
    const child = { ...permission }
    for (const state of ['waiting', 'ask_user', 'working'] as const) {
      parentState = state
      await ivl.tick()
      expect(permission).toEqual(child)
      expect(permission).toMatchObject({ tool_use_id: null, hook_alive: true, decision: null, proven_gone_at: null })
      expect(JSON.parse(permission.tool_input)).toEqual({ command: 'ls /tmp' })
      expect(getLivePermission(h.instanceA, TOKEN_A)).toBe(original)
      expect(original.handled).toBe(false)
    }
    expect(permissionCalls).toEqual([])
    const rowsBefore = rowCalls.slice()
    expect(await handlePermissionClick(encodePermissionActionId('allow', h.instanceA, TOKEN_A), clickDeps())).toBe(true)
    expect(rowCalls).toEqual(rowsBefore)
    expect(decideCalls).toEqual([{ instance_id: h.instanceA, request_token: TOKEN_A, decision: 'allow' }])
    for (let tick = 0; tick < 3; tick++) {
      await ivl.tick()
      expect(updatesOn(h.stubA)).toEqual([])
      expect(posts(h.stubA)).toHaveLength(2)
      expect(getLivePermission(h.instanceA, TOKEN_A)).toBe(original)
      expect(original).toMatchObject({ handled: false, awaitingDelivery: true })
      expect(getLivePermission(h.instanceA, TOKEN_B)).toBe(siblingEntry)
      expect(slackCalls(h.stubB, h.stubD)).toBe(0)
    }
    expect(permissionCalls).toEqual(Array.from({ length: 3 }, () => ({ request_token: TOKEN_A })))
    permission = { ...permission, delivery: outcome }
    await ivl.tick()
    if (outcome === 'fallen_back') {
      expectCopyRepaints(h.stubA, [{ channel: CHANNEL_A, messageTs: original.messageTs, requestSection: postedRequest(h.stubA) }], RELAY_FALLEN_BACK_TEXT)
      expect(getLivePermission(h.instanceA, TOKEN_A)).toBe(original)
      expect(original.handled).toBe(false)
      await ivl.tick()
      expect(updatesOn(h.stubA)).toHaveLength(1)
      expect(getLivePermission(h.instanceA, TOKEN_A)).toBe(original)
      expect(original.handled).toBe(false)
      permission = { ...permission, pane_answer: 'sent', decision_reason: 'pane' }
      await ivl.tick()
    }
    expect(updatesOn(h.stubA).at(-1)).toEqual(copyVerdictUpdate({ channel: CHANNEL_A, messageTs: original.messageTs, requestSection: postedRequest(h.stubA) }, ALLOWED_TEXT))
    expect(updatesOn(h.stubA)).toHaveLength(outcome === 'fallen_back' ? 2 : 1)
    expect(posts(h.stubA)).toHaveLength(2)
    expect(getLivePermission(h.instanceA, TOKEN_A)).toBeUndefined()
    expect(getLivePermission(h.instanceA, TOKEN_B)).toBe(siblingEntry)
    expect(slackCalls(h.stubB, h.stubD)).toBe(0)
    expect(decideCalls).toHaveLength(1)
    expect(rowCalls.filter(row => row !== 'list')).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...identity, state: 'working', unproven_requests: expect.arrayContaining([expect.objectContaining({ request_token: TOKEN_A, proven_gone_at: null })]) }),
    ]))
    assertNoLeak({ decideCalls, permissionCalls, rowCalls, calls: h.stubA.calls })
  })

  test.each(AGENTS.flatMap(agent => (['allow', 'deny'] as const).map(decision => [agent, decision] as const)))('%s %s → decide → original-copy update → markHandled only after Slack succeeds', async (agent, decision) => {
    useAgent(agent)
    await seedLiveEntry({ requestToken: TOKEN_A })
    const entryBefore = getLivePermission(h.instanceA, TOKEN_A)
    expect(entryBefore).toBeDefined()
    const messageTs = entryBefore!.messageTs

    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const update = makeDeferredWebApiCall()
    h.stubA.script.update.push(update.outcome)
    const click = handlePermissionClick(
      encodePermissionActionId(decision, h.instanceA, TOKEN_A),
      clickDeps(),
    )
    await createFakeClock().flush()
    expect(h.stubA.calls.update).toHaveLength(1)
    expect(entryBefore!.handled).toBe(false)
    update.settle({ kind: 'ok' })
    const handled = await click

    expect(handled).toBe(true)
    expect(decide.calls).toHaveLength(1)
    expect(decide.calls[0]).toEqual({
      instance_id: h.instanceA,
      decision,
      // request_token is unconditionally on the wire.
      request_token: TOKEN_A,
    } as DecideParams & { request_token: string })

    const updates = updatesOn(h.stubA)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.channel).toBe(CHANNEL_A)
    expect(updates[0]!.ts).toBe(messageTs)
    const verdict = decision === 'allow' ? ALLOWED_TEXT : DENIED_TEXT
    expect(updates[0]!.text).toBe(verdict)
    expect(updates[0]!.blocks).toEqual([postedRequest(h.stubA), { type: 'section', text: { type: 'mrkdwn', text: verdict } }])
    expectNoMetadata(updates[0]!)
    // Nothing went through persona B's client.
    expect(slackCalls(h.stubB)).toBe(0)
    // The update was resolved through A's key.
    expect(h.clients.calls.at(-1)).toBe(h.personaA.key)

    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(true)
    assertNoLeak({ calls: decide.calls, slack: h.stubA.calls })
  })

  test('B\'s prompt clicked on B → updates through B\'s client only', async () => {
    await seedLiveEntry({ persona: h.personaB, requestToken: TOKEN_B })
    const messageTs = getLivePermission(h.instanceB, TOKEN_B)!.messageTs
    const updatesOnABefore = h.stubA.calls.update.length
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })

    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceB, TOKEN_B),
      clickDeps({ receivingPersonaKey: h.personaB.key }),
    )

    expect(decide.calls).toHaveLength(1)
    expect(decide.calls[0]!.instance_id).toBe(h.instanceB)
    expect(h.stubB.calls.update).toHaveLength(1)
    expect(h.stubB.calls.update[0]!.channel).toBe(CHANNEL_B)
    expect(h.stubB.calls.update[0]!.ts).toBe(messageTs)
    expect(h.stubA.calls.update.length).toBe(updatesOnABefore)
    expect(slackCalls(h.stubA)).toBe(0)
    expect(getLivePermission(h.instanceB, TOKEN_B)?.handled).toBe(true)
  })

  test.each<[{ kind: 'platform'; error: string } | { kind: 'network' }, string]>([
    [{ kind: 'platform', error: 'message_not_found' }, 'message_not_found'],
    [{ kind: 'network' }, 'network_error'],
  ])('chat.update fails (%o) → markHandled NOT called; ok=false trail with the error class; one token-safe log line', async (outcome, errorClass) => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    h.stubA.script.update.push(outcome)
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })

    const trail = makeTrailCapture()
    const logs: unknown[][] = []
    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit, log: (...args: unknown[]) => logs.push(args) }),
    )

    expect(result).toBe(true)
    // decide still landed before chat.update was attempted.
    expect(decide.calls).toHaveLength(1)
    // chat.update was attempted once, through A's client, and failed.
    expect(h.stubA.calls.update).toHaveLength(1)
    expect(h.stubA.calls.update[0]!.channel).toBe(CHANNEL_A)
    // handled stays false — markHandled is only called on update success.
    const entry = getLivePermission(h.instanceA, TOKEN_A)
    expect(entry).toBeDefined()
    expect(entry?.handled).toBe(false)
    // failures land in BOTH server.log (via logDeps) and the trail JSONL.
    const closure = trail.events.find(e => e.event === 'cscb.chat_update.attempted')
    expect(closure).toBeDefined()
    expect(closure!['ok']).toBe(false)
    expect(closure!['error']).toBe(errorClass)
    expect(closure!['triggered_by']).toBe('click_handler')
    // One line, token-safe: the platform reason, never the raw error.
    expect(logs).toHaveLength(1)
    expect(logs[0]).toHaveLength(1)
    const line = String(logs[0]![0])
    expect(line).toContain(`decision chat.update failed for ${h.instanceA}`)
    if (outcome.kind === 'platform') expect(line).toContain(`(reason=${outcome.error}): Error code=slack_webapi_platform_error`)
    else {
      expect(line).not.toContain('(reason=')
      expect(line).toContain(': Error code=slack_webapi_request_error')
    }
    assertNoLeak({ logs, trail: trail.events }, 'click update failure')
    // Persona B's client saw nothing.
    expect(slackCalls(h.stubB)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// A prompt in a persona's DM — (DM part exception)
// ---------------------------------------------------------------------------

/**
 * Seed persona D's prompt for `requestToken` through a poller tick (alone, or
 * beside other spawns): the poller opens D's DM with its contact on D's stub,
 * which answers `DM_D`, and posts the prompt there. Returns D's live entry
 * and how many calls D's stub had logged by then.
 */
async function seedDmPrompt(
  requestToken: string,
  others: Array<[Persona, ReturnType<typeof cannedPermissionRequest>[]]> = [],
): Promise<{ entry: NonNullable<ReturnType<typeof getLivePermission>>; seedCalls: number }> {
  h.stubD.script.open.push(openedDm(DM_D))
  await runSeedTick([...others, [h.personaD, [cannedPermissionRequest({ request_token: requestToken, tool_name: 'Bash', tool_input: JSON.stringify({ command: 'printf dm-original-request' }) })]]])
  // Precondition: the prompt lives in the opened DM, posted through D's client.
  expect(h.stubD.callLog.map((c) => c.method)).toEqual(['conversations.open', 'chat.postMessage'])
  expect(h.stubD.calls.conversationsOpen).toEqual([{ users: CONTACT_D }])
  expect(posts(h.stubD).map((p) => p.channel)).toEqual([DM_D])
  const entry = getLivePermission(h.instanceD, requestToken)!
  expect(entry.personaKey).toBe(h.personaD.key)
  expect(entry.channelId).toBe(DM_D)
  return { entry, seedCalls: h.stubD.callLog.length }
}

/** D as applied after DMs were turned off: the switch off and prompts to its channel. */
const withDmsOff = (persona: Persona): Persona => ({
  ...persona,
  dm: { enabled: false, contact: CONTACT_D },
  permission_prompts: CHANNEL_D,
})

describe('handlePermissionClick — a prompt in a persona\'s DM', () => {
  test.each<{ label: string; change?: (p: Persona) => Persona }>([
    { label: 'DMs on' },
    { label: 'DMs turned off after the prompt was posted', change: withDmsOff },
    {
      label: '`dm.contact` changed in place after the prompt was posted',
      change: (p) => ({ ...p, dm: { enabled: true, contact: CONTACT_D_MOVED } }),
    },
  ])('$label → an allow click is decided once; exactly one chat.update on the DM conversation and ts through D\'s own client; no post, no conversations.open, no call on another client', async ({ change }) => {
    const { entry, seedCalls } = await seedDmPrompt(TOKEN_A)
    if (change) h.applyPersona(change(h.personaD))
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const trail = makeTrailCapture()
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceD, TOKEN_A),
      clickDeps({ receivingPersonaKey: h.personaD.key, emitTrail: trail.emit, log: (...args) => { logs.push(args) } }),
      { channel: DM_D, messageTs: entry.messageTs, user: CONTACT_D },
    )

    expect(result).toBe(true)
    expect(decide.calls).toEqual([
      { instance_id: h.instanceD, decision: 'allow', request_token: TOKEN_A } as DecideParams & { request_token: string },
    ])
    // D's client made exactly one call after the seed: the update, in the DM, at the prompt's ts.
    const clickCalls = h.stubD.callLog.slice(seedCalls)
    expect(clickCalls.map((c) => c.method)).toEqual(['chat.update'])
    const update = clickCalls[0]!.args as { channel: string; ts: string; text: string }
    expect(update.channel).toBe(entry.channelId)
    expect(update.channel).toBe(DM_D)
    expect(update.ts).toBe(entry.messageTs)
    expect(update.text).toBe(ALLOWED_TEXT)
    expect(updatesOn(h.stubD)).toEqual([copyVerdictUpdate({ channel: DM_D, messageTs: entry.messageTs, requestSection: postedRequest(h.stubD) }, ALLOWED_TEXT)])
    expect(h.clients.calls.at(-1)).toBe(h.personaD.key)
    // No other client saw anything.
    expect(h.stubA.callLog).toEqual([])
    expect(h.stubB.callLog).toEqual([])
    // The trail names the DM conversation, and the click posted nothing.
    const closure = trail.events.filter((e) => e.event === 'cscb.chat_update.attempted')
    expect(closure).toHaveLength(1)
    expect(closure[0]!.channel).toBe(DM_D)
    expect(closure[0]!['verdict_tag']).toBe('click_handler_allow')
    expect(closure[0]!['ok']).toBe(true)
    expect(trail.events.find((e) => e.event === 'cscb.chat_post.attempted')).toBeUndefined()
    expect(getLivePermission(h.instanceD, TOKEN_A)?.handled).toBe(true)
    // Nothing logged: a DMs-off refusal would add a line.
    expect(logs).toEqual([])
    assertNoLeak({ logs, trail: trail.events }, 'DM prompt click')
  })

  test('two personas: A\'s channel prompt and D\'s DM prompt, each clicked on its own connection → each update through its own client, in its own conversation', async () => {
    const { entry: entryD, seedCalls } = await seedDmPrompt(TOKEN_B, [
      [h.personaA, [cannedPermissionRequest({ request_token: TOKEN_A })]],
    ])
    const entryA = getLivePermission(h.instanceA, TOKEN_A)!
    expect(entryA.channelId).toBe(CHANNEL_A)
    const seedCallsA = h.stubA.callLog.length
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })

    await handlePermissionClick(
      encodePermissionActionId('deny', h.instanceD, TOKEN_B),
      clickDeps({ receivingPersonaKey: h.personaD.key }),
    )
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ receivingPersonaKey: h.personaA.key }),
    )

    expect(decide.calls.map((c) => c.instance_id)).toEqual([h.instanceD, h.instanceA])
    expect(h.stubD.callLog.slice(seedCalls).map((c) => ({ method: c.method, args: c.args }))).toEqual([
      { method: 'chat.update', args: expect.objectContaining({ channel: DM_D, ts: entryD.messageTs, text: DENIED_TEXT }) },
    ])
    expect(h.stubA.callLog.slice(seedCallsA).map((c) => ({ method: c.method, args: c.args }))).toEqual([
      { method: 'chat.update', args: expect.objectContaining({ channel: CHANNEL_A, ts: entryA.messageTs, text: ALLOWED_TEXT }) },
    ])
    expect(h.stubB.callLog).toEqual([])
    expectCopyRepaints(h.stubD, [{ channel: DM_D, messageTs: entryD.messageTs, requestSection: postedRequest(h.stubD) }], DENIED_TEXT)
    expectCopyRepaints(h.stubA, [{ channel: CHANNEL_A, messageTs: entryA.messageTs, requestSection: postedRequest(h.stubA) }], ALLOWED_TEXT)
    expect(postedRequest(h.stubD)).not.toEqual(postedRequest(h.stubA))
    expect(getLivePermission(h.instanceD, TOKEN_B)?.handled).toBe(true)
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Prompts posted before an in-place change
// ---------------------------------------------------------------------------

describe('handlePermissionClick — a prompt posted before an in-place change', () => {
  // An in-place change replaces the persona's applied entry (read by
  // `getPersona` at each click); a prompt posted before it stays where it was.
  // (D's DM prompt after a `dm.contact` change is a row of the DM table above.)
  test('B\'s channel prompt, after its channel leaves `channels` and `permission_prompts` names another channel → a click on its connection is decided once and makes one chat.update where the prompt was posted, through its own client; no post, no conversations.open', async () => {
    await runSeedTick([[h.personaB, [cannedPermissionRequest({ request_token: TOKEN_B })]]])
    const entry = getLivePermission(h.instanceB, TOKEN_B)!
    expect(entry.channelId).toBe(CHANNEL_B)
    const seedCalls = h.stubB.callLog.length

    h.applyPersona({ ...h.personaB, channels: [{ id: CHANNEL_B_MOVED, delivery: 'all' }], permission_prompts: CHANNEL_B_MOVED })
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const trail = makeTrailCapture()
    const logs: unknown[][] = []

    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceB, TOKEN_B),
      clickDeps({ receivingPersonaKey: h.personaB.key, emitTrail: trail.emit, log: (...args) => { logs.push(args) } }),
      { channel: entry.channelId, messageTs: entry.messageTs },
    )

    expect(decide.calls).toEqual([
      { instance_id: h.instanceB, decision: 'allow', request_token: TOKEN_B },
    ] as Array<DecideParams & { request_token: string }>)
    expect(h.stubB.callLog.slice(seedCalls).map((c) => ({ method: c.method, args: c.args }))).toEqual([
      { method: 'chat.update', args: expect.objectContaining({ channel: CHANNEL_B, ts: entry.messageTs, text: ALLOWED_TEXT }) },
    ])
    expectCopyRepaints(h.stubB, [{ channel: CHANNEL_B, messageTs: entry.messageTs, requestSection: postedRequest(h.stubB) }], ALLOWED_TEXT)
    // No other persona's client saw anything, and the click path posted nothing.
    expect(h.stubA.callLog).toEqual([])
    expect(h.stubD.callLog).toEqual([])
    expect(trail.events.find((e) => e.event === 'cscb.chat_post.attempted')).toBeUndefined()
    expect(getLivePermission(h.instanceB, TOKEN_B)?.handled).toBe(true)
    // Nothing logged: a refused (posting-scope or instance) click would add a line.
    expect(logs).toEqual([])
    assertNoLeak({ logs, trail: trail.events }, 'in-place change click')
  })
})

// ---------------------------------------------------------------------------
// decide-wire invariant
// ---------------------------------------------------------------------------

describe('handlePermissionClick — decide-wire invariant', () => {
  test('every decide call carries a non-empty request_token matching the action_id', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps(),
    )
    expect(decide.calls).toHaveLength(1)
    const wire = decide.calls[0] as DecideParams & { request_token: string }
    expect(typeof wire.request_token).toBe('string')
    expect(wire.request_token.length).toBeGreaterThan(0)
    expect(wire.request_token).toBe(TOKEN_A)
  })
})

// ---------------------------------------------------------------------------
// stale click semantics (no live entry but decide STILL fires)
// ---------------------------------------------------------------------------

describe('handlePermissionClick — stale click', () => {
  test.each(['channel', 'dm'] as const)('a valid %s prompt survives confirmed off/destination changes and restart while ordinary tools remain refused', async destination => {
    const config = makeReloadHarness()
    let run: ReloadRun | undefined
    try {
      const alpha = config.persona('alpha', destination === 'dm'
        ? { dm: { enabled: true, contact: CONTACT_D }, permission_prompts: 'dm' } : {})
      const beta = config.persona('beta'); config.materialize(alpha, beta)
      config.writeConfig({ personas: [alpha, beta] })
      const opts = { dryRun: false, realLifecycle: true, slack: {
        alpha: { appId: 'A0PROMPTA', botUserId: 'U0PROMPTA', botId: 'B0PROMPTA', teamId: 'T0PROMPT' },
        beta: { appId: 'A0PROMPTB', botUserId: 'U0PROMPTB', botId: 'B0PROMPTB', teamId: 'T0PROMPT' },
      } }
      run = await config.startDetecting(opts); expect(run.outcome?.kind).toBe('applied')
      const checkSecrecy = () => assertNoLeak({ ...run!.captured(), server: config.serverSideFiles(
        config.paths.config, alpha.credentials_file, beta.credentials_file,
      ) })
      checkSecrecy()
      const original = run.serverConfig()!.personas[0]!, instance = personaInstanceId(original.key)
      const getPersona = (key: string) => supportedPersonaFor(run!.serverConfig(), key)
      const clientFor = (key: string) => run!.connections.clientFor(key)
      const decide = makeDecideStub()
      const ad = { ...decide.client,
        list: async () => cannedListResult({ spawns: [cannedListRow({ state: 'check_permission' }, original, config.root)] }),
        get: async () => cannedGetResultPlural({ state: 'check_permission', permission_requests: [TOKEN_A, TOKEN_B].map(request_token => cannedPermissionRequest({ request_token })) }, original, config.root),
      }
      initOutageState({ getClient: () => ad as unknown as Client, notify: () => {} })
      const poller = startManualPoller({ serverLabelValue: '0123456789ab', getClient: () => ad as unknown as Client, clientFor, getPersona, getPersonaConfig: () => run!.serverConfig() })
      await poller.tick()
      const posted = getLivePermission(instance, TOKEN_A)!, unclicked = getLivePermission(instance, TOKEN_B)!
      expect(posted).toBeDefined(); expect(unclicked).toBeDefined()
      expect(run.stub('alpha').calls.postMessage).toHaveLength(2)
      run.registerSession('alpha'); const session = run.session('alpha'), socket = run.stub('alpha').socket
      const cp = run.checkpoint(), timeline = run.lifecycle.timeline.length, calls = run.composition!.calls.length
      const adCalls = stubCallCount(run.composition!.agentDirector)
      const clients = { alpha: clientFor(config.key('alpha')), beta: clientFor(config.key('beta')) }
      const sockets = ['alpha', 'beta'].map(name => run!.stub(name).sockets.map(s => ({ starts: s.startCalls, disconnects: s.disconnectCalls })))
      const betaSocket = run.stub('beta').socket
      config.writeConfig({ personas: [{ ...alpha,
        channels: [...alpha.channels!.map(c => ({ ...c, delivery: 'off' as const })), { id: CHANNEL_B_MOVED, delivery: 'all' }],
        permission_prompts: CHANNEL_B_MOVED, dm: { enabled: false },
      }, beta] })
      await run.ticks.tick()
      expect(config.pendingExists()).toBe(true)
      expect(run.since(cp).lifecycle).toEqual([])
      expect(run.since(cp).slackBuilds).toBe(0); expect(run.since(cp).slackCalls).toEqual([])
      expect(run.composition!.calls.slice(calls)).toEqual([])
      checkSecrecy() // The preview must still exist when its bytes are checked.
      config.confirm(); await run.ticks.tick()
      expect(run.since(cp).lifecycle).toEqual([{ op: 'update-in-place', key: original.key, via: 'apply', settings:
        destination === 'dm' ? ['channels', 'delivery', 'permission_prompts', 'dm.enabled', 'dm.contact'] : ['channels', 'delivery', 'permission_prompts'],
      }])
      expect(run.lifecycle.timeline.slice(timeline)).toEqual([
        { op: 'update-in-place', key: original.key, phase: 'start' },
        { op: 'update-in-place', key: original.key, phase: 'settled' },
      ])
      expect(run.composition!.calls.slice(calls)).toEqual([['destinations.forget', original.key]])
      expect(stubCallCount(run.composition!.agentDirector)).toBe(adCalls)
      expect(run.since(cp).slackBuilds).toBe(0); expect(run.since(cp).slackCalls).toEqual([])
      expect(clientFor(config.key('alpha'))).toBe(clients.alpha); expect(clientFor(config.key('beta'))).toBe(clients.beta)
      expect(run.stub('beta').socket).toBe(betaSocket)
      expect(['alpha', 'beta'].map(name => run!.stub(name).sockets.map(s => ({ starts: s.startCalls, disconnects: s.disconnectCalls })))).toEqual(sockets)
      checkSecrecy()
      expect(run.session('alpha')).toBe(session); expect(run.stub('alpha').socket).toBe(socket)
      expect(run.controller.sharedChannels()!.choice(original.key, alpha.channels![0]!.id)).toBe('off')
      expect((await run.callTool('alpha', 'reply', { reply_in: 'channel', chat_id: posted.channelId, text: 'ordinary reply' })).isError).toBe(true)
      const deps = { receivingPersonaKey: original.key, getPersona, clientFor, log: () => {}, emitTrail: () => {} }
      expect(await handlePermissionClick(encodePermissionActionId('allow', instance, TOKEN_A), { ...deps, receivingPersonaKey: config.key('beta') })).toBe(true)
      expect(decide.calls).toEqual([])
      expect(await handlePermissionClick(encodePermissionActionId('allow', instance, TOKEN_A), deps)).toBe(true)
      expect(run.stub('alpha').calls.update).toHaveLength(1)
      expect(run.stub('alpha').calls.update[0]).toMatchObject({ channel: posted.channelId, ts: posted.messageTs })
      expect(run.stub('alpha').calls.postMessage).toHaveLength(2)
      checkSecrecy()
      stopPermissionPoller(); _resetPollerState(); await run.stop()
      run = await config.startDetecting(opts); expect(run.outcome?.kind).toBe('applied')
      checkSecrecy()
      expect(getLivePermission(instance, TOKEN_B)).toBeUndefined()
      initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
      expect(await handlePermissionClick(encodePermissionActionId('deny', instance, TOKEN_B), deps, { channel: unclicked.channelId })).toBe(true)
      expect(decide.calls).toEqual([
        { instance_id: instance, request_token: TOKEN_A, decision: 'allow' },
        { instance_id: instance, request_token: TOKEN_B, decision: 'deny' },
      ])
      expect(run.stub('alpha').calls.update).toEqual([])
      expect(run.stub('alpha').calls.postMessage).toEqual([])
      expect(run.stub('beta').calls.update).toEqual([])
      run.registerSession('alpha')
      expect((await run.callTool('alpha', 'reply', { reply_in: 'channel', chat_id: unclicked.channelId, text: 'ordinary reply after restart' })).isError).toBe(true)
      checkSecrecy()
    } finally {
      stopPermissionPoller(); _resetPollerState(); await run?.stop(); await config.cleanup()
    }
  })

  test('no live entry for (instance, token) → decide STILL fires with decoded token; NO chat.update', async () => {
    // Do NOT seed an entry. The poller-state is empty; the click is stale.
    // The receiving persona resolves, so decide still fires.
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_C),
      clickDeps({ log: () => { /* swallow */ } }),
      { channel: CHANNEL_A },
    )

    expect(result).toBe(true)
    // decide STILL fires on stale clicks — AD is the source of truth.
    expect(decide.calls).toHaveLength(1)
    expect(decide.calls[0]).toEqual({
      instance_id: h.instanceA,
      decision: 'allow',
      request_token: TOKEN_C,
    } as DecideParams & { request_token: string })
    // No chat.update from the click handler — the poller's reconciliation
    // tick surfaces the closure.
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
  })

  test('seeded entry on a DIFFERENT token → that other entry untouched; clicked token still fires decide', async () => {
    // Seed token A live; click token C (not in map). This makes sure the
    // composite-key lookup miss is taken on the click's token, not on the
    // instance_id alone.
    await seedLiveEntry({ requestToken: TOKEN_A })
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('deny', h.instanceA, TOKEN_C),
      clickDeps({ log: () => { /* swallow */ } }),
      { channel: CHANNEL_A },
    )
    expect(decide.calls).toHaveLength(1)
    expect((decide.calls[0] as DecideParams & { request_token: string }).request_token).toBe(TOKEN_C)
    // The seeded sibling on TOKEN_A is untouched: no chat.update against
    // its messageTs, handled=false.
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// decide-error handling
// ---------------------------------------------------------------------------

describe('handlePermissionClick — decide-error handling', () => {
  test('ErrAlreadyDecided → stale clicked-copy repaint, no markHandled, returns true', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const entry = getLivePermission(h.instanceA, TOKEN_A)!
    const decide = makeDecideStub({ throwOn: errAlreadyDecided() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ log: (...args: unknown[]) => logs.push(args) }),
      { channel: entry.channelId, messageTs: entry.messageTs },
    )

    expect(result).toBe(true)
    expect(decide.calls).toHaveLength(1)
    expectCopyRepaints(h.stubA, [{ channel: entry.channelId, messageTs: entry.messageTs, requestSection: postedRequest(h.stubA) }], STALE_COPY_TEXT)
    expect(h.stubB.calls.update).toHaveLength(0)
    // markHandled was NOT called: the entry remains pristine.
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)
    // ErrAlreadyDecided is swallowed silently — no log fires.
    expect(logs).toHaveLength(0)
  })

  test('ErrInvalidFlags → logged once, no retry, no chat.update; returns true', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const decide = makeDecideStub({ throwOn: errInvalidFlags() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ log: (...args: unknown[]) => logs.push(args) }),
    )

    expect(result).toBe(true)
    // exactly one decide attempt — no retry.
    expect(decide.calls).toHaveLength(1)
    // exactly one log entry.
    expect(logs).toHaveLength(1)
    // The log message names the failing errName.
    expect(String(logs[0]!.join(' '))).toContain('ErrInvalidFlags')
    // No chat.update from the click handler.
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    // No markHandled mutation.
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)
  })

  test('ErrAmbiguousRequest → logged once, no retry, no chat.update; returns true', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const decide = makeDecideStub({ throwOn: errAmbiguousRequest() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ log: (...args: unknown[]) => logs.push(args) }),
    )

    expect(result).toBe(true)
    expect(decide.calls).toHaveLength(1)
    expect(logs).toHaveLength(1)
    expect(String(logs[0]!.join(' '))).toContain('ErrAmbiguousRequest')
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)
  })

  test('unknown (non-AgentDirectorError) → logged, no chat.update, returns true', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const decide = makeDecideStub({ throwOn: new Error('something exploded') })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ log: (...args: unknown[]) => logs.push(args) }),
    )

    expect(result).toBe(true)
    expect(decide.calls).toHaveLength(1)
    expect(logs).toHaveLength(1)
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)
  })

  // the catch-all line logs the error's description
  // (type, safe code, the message logged redacted, frames), never the error
  // itself ( section 0, operator decision B1).
  /** A ticket URL shaped like Slack's Socket Mode WebSocket URL, holding the leak sentinel. */
  /** A non-agent-director decide error whose message and properties carry fake tokens. */
  const sentinelDecideError = (): Error =>
    Object.assign(new Error(`socket closed ${sentinelInMessage('msg')}`), {
      code: 'ECONNRESET',
      detail: fakeToken(APP_TOKEN_PREFIX, 'detail'),
      note: LEAK_SENTINEL,
    })

  /** Click allow on A's seeded prompt with decide rejecting `err`; returns the log calls and trail. */
  async function clickWithFailingDecide(err: Error): Promise<{ result: boolean; logs: unknown[][]; trail: ReturnType<typeof makeTrailCapture> }> {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const decide = makeDecideStub({ throwOn: err })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []
    const trail = makeTrailCapture()
    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ log: (...args: unknown[]) => logs.push(args), emitTrail: trail.emit }),
    )
    return { result, logs, trail }
  }

  // An agent-director errName is logged only when it passes
  // `isSafeIdentifier`, with its redacted description; a token-shaped one
  // falls back to the description.
  test.each([
    {
      label: 'a non-AgentDirectorError carrying fake tokens',
      makeErr: sentinelDecideError,
      desc: `Error code=ECONNRESET message="socket closed ${REDACTED_SENTINEL_TAIL}" at `,
    },
    {
      label: 'an AgentDirectorError with a token-shaped errName',
      makeErr: () => errGeneric('decide', fakeToken(BOT_TOKEN_PREFIX, 'errname'), 'transient'),
      desc: 'AgentDirectorError message="<redacted-token> transient" at ',
    },
  ])('$label → one "decide failed" line naming its type, safe code and redacted message; no log line or Slack call leaks', async ({ makeErr, desc }) => {
    const { result, logs } = await clickWithFailingDecide(makeErr())

    expect(result).toBe(true)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toHaveLength(1)
    expect(String(logs[0]![0])).toStartWith(`[slack] permission-click: decide failed for ${h.instanceA}: ${desc}`)
    expect(h.stubA.calls.update).toHaveLength(0)
    assertNoLeak({ logs, slack: h.stubA.web.callLog })
  })

  test('an AgentDirectorError with a safe errName → one "decide failed" line that is the errName and its redacted description, no frames; nothing leaks', async () => {
    const err = errGeneric('decide', 'ErrDaemonBusy', `retry later ${sentinelInMessage('desc')}`)
    const { result, logs } = await clickWithFailingDecide(err)

    expect(result).toBe(true)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toHaveLength(1)
    expect(String(logs[0]![0])).toBe(
      `[slack] permission-click: decide failed for ${h.instanceA}: ErrDaemonBusy message="retry later ${REDACTED_SENTINEL_TAIL}"`,
    )
    assertNoLeak({ logs, slack: h.stubA.web.callLog })
  })

  // / the trail's raw_error_message
  // is recorded with URL-like and token-like text replaced, on
  // both the `other` branch and the ad/tmux carve-out.
  const redactableText = (): string => `via https://files.example.test/upload?id=7 ${fakeToken(APP_TOKEN_PREFIX, 'msg')}`
  test.each([
    { label: 'a non-AgentDirectorError', resultClass: 'other', makeErr: () => new Error(`socket closed ${redactableText()}`) },
    {
      label: 'ErrSystemInstallDisappeared (carve-out)',
      resultClass: 'ErrSystemInstallDisappeared',
      makeErr: () => new ErrSystemInstallDisappeared('decide', `/opt/ad ${redactableText()}`),
    },
    {
      label: 'ErrTmuxNotAvailable (carve-out)',
      resultClass: 'ErrTmuxNotAvailable',
      makeErr: () => new ErrTmuxNotAvailable('decide', 'ErrTmuxNotAvailable', `tmux not found ${redactableText()}`),
    },
  ])('$label whose message holds a URL and a fake token → its cscb.ad_decide.attempted event records the message redacted', async ({ resultClass, makeErr }) => {
    const { logs, trail } = await clickWithFailingDecide(makeErr())

    const events = trail.events.filter((e) => e.event === 'cscb.ad_decide.attempted')
    expect(events).toHaveLength(1)
    expect(events[0]!['result_class']).toBe(resultClass)
    expect(String(events[0]!['raw_error_message'])).toContain(`via ${REDACTED_URL_PLACEHOLDER} ${REDACTED_TOKEN_PLACEHOLDER}`)
    assertNoLeak({ logs, trail: trail.events, slack: h.stubA.web.callLog })
  })
})

// ---------------------------------------------------------------------------
// ErrRelayFallenBack (AD 0.10.0) surfaced, session untouched
// ---------------------------------------------------------------------------

describe('handlePermissionClick — ErrRelayFallenBack', () => {
  test('pins the relay-fallen-back click diagnostic bytes', () => {
    expect(buildRelayFallenBackClickDiagnostic('cscb_example', 'request-example')).toBe('[slack] permission-click: ErrRelayFallenBack from decide for cscb_example (request_token=request-example) — permission relay fell back; a human must inspect the request and answer or record its answer through agent-director; see the Delivery stuck entry in docs/troubleshooting.md')
  })

  test.each([...AGENTS])('%s native fallback repaints the original buttonless, preserves trail dispatch and leaves the entry unhandled', async agent => {
    useAgent(agent)
    await seedLiveEntry({ requestToken: TOKEN_A })
    const messageTs = getLivePermission(h.instanceA, TOKEN_A)!.messageTs
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: errRelayFallenBack() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({
        emitTrail: trail.emit,
        log: (...args: unknown[]) => logs.push(args),
      }),
      { channel: CHANNEL_A },
    )

    expect(result).toBe(true)
    // Codex Escape can make the relay unavailable. It proves neither an
    // elapsed window nor an answerable prompt. No retry or alternative deny.
    expect(decide.calls).toEqual([{ instance_id: h.instanceA, request_token: TOKEN_A, decision: 'allow' }])

    // The operator's click is surfaced, not swallowed: one chat.update over
    // the original prompt message, carrying the human recovery text and no
    // actions block (the buttons are now inert).
    const updates = updatesOn(h.stubA)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.channel).toBe(CHANNEL_A)
    expect(updates[0]!.ts).toBe(messageTs)
    expect(updates[0]!.text).toBe(RELAY_FALLEN_BACK_TEXT)
    expect(updates[0]!.blocks).toEqual([postedRequest(h.stubA), { type: 'section', text: { type: 'mrkdwn', text: RELAY_FALLEN_BACK_TEXT } }])
    expectNoMetadata(updates[0]!)
    // The repaint went through A's client only.
    expect(slackCalls(h.stubB, h.stubD)).toBe(0)

    // The decide attempt is classified, not bucketed into 'other'.
    const decided = trail.events.find((e) => e.event === 'cscb.ad_decide.attempted')
    expect(decided!['result_class']).toBe('ErrRelayFallenBack')
    expect('raw_error_message' in decided!).toBe(false)

    // The repaint is recorded under its own non-verdict tag.
    const closure = trail.events.find((e) => e.event === 'cscb.chat_update.attempted')
    expect(closure).toBeDefined()
    expect(closure!['verdict_tag']).toBe('click_handler_relay_fallen_back')
    expect(closure!['triggered_by']).toBe('click_handler')
    expect(closure!['ok']).toBe(true)
    expect(closure!.message_ts).toBe(messageTs)
    expect(closure!.request_token).toBe(TOKEN_A)
    expect(closure!.channel).toBe(CHANNEL_A)

    // A later AD reconciliation may render over it; refusal supplies no proof.
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)

    // Loud, not silent: the operator-facing repaint is accompanied by a log.
    expect(logs).toHaveLength(1)
    expect(logs).toEqual([[buildRelayFallenBackClickDiagnostic(h.instanceA, TOKEN_A)]])
    expect(decide.unexpectedCalls).toEqual([])
    expect(trail.events.filter(e => e.event === 'cscb.ad_decide.attempted')).toHaveLength(1)
    assertNoLeak({ logs, trail: trail.events, calls: decide.calls, slack: h.stubA.calls })
  })

  test('stale click (no live entry) → decide fires once, no chat.update, returns true', async () => {
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: errRelayFallenBack() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })

    const logs: unknown[][] = []
    const result = await handlePermissionClick(
      encodePermissionActionId('deny', h.instanceA, TOKEN_C),
      clickDeps({
        emitTrail: trail.emit,
        log: (...args) => { logs.push(args) },
      }),
      { channel: CHANNEL_A },
    )

    expect(result).toBe(true)
    expect(decide.calls).toHaveLength(1)
    // Nothing to repaint — there is no Slack message this handler owns.
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    expect(trail.events.find((e) => e.event === 'cscb.chat_update.attempted')).toBeUndefined()
    const decided = trail.events.find((e) => e.event === 'cscb.ad_decide.attempted')
    expect(decided!['result_class']).toBe('ErrRelayFallenBack')
    expect(logs.map(args => args.join(' '))).toEqual([buildRelayFallenBackClickDiagnostic(h.instanceA, TOKEN_C)])
    assertNoLeak({ logs, trail: trail.events })
  })
})

// ---------------------------------------------------------------------------
// ErrNoOpenPermissionRequest surfaced, never silently dropped (b.ya4)
// ---------------------------------------------------------------------------

describe('handlePermissionClick — ErrNoOpenPermissionRequest', () => {
  test('repaints the prompt buttonless through A\'s client, emits the no-open-request trail pair, logs one line and leaves the entry unhandled', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const messageTs = getLivePermission(h.instanceA, TOKEN_A)!.messageTs
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: errNoOpenPermissionRequest() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('deny', h.instanceA, TOKEN_A),
      clickDeps({
        emitTrail: trail.emit,
        log: (...args: unknown[]) => logs.push(args),
      }),
      { channel: CHANNEL_A },
    )

    expect(result).toBe(true)
    // One decide, no retry: agent-director refused every verdict on this request.
    expect(decide.calls).toHaveLength(1)

    // The operator sees the click did not land: one chat.update over the
    // original prompt message, with the refusal text and no actions block.
    const updates = updatesOn(h.stubA)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.channel).toBe(CHANNEL_A)
    expect(updates[0]!.ts).toBe(messageTs)
    // True whether AD still lists the request (AD issue #51) or has none.
    expect(NO_OPEN_REQUEST_TEXT).toBe(
      '*Permission* — click not applied: agent-director refused it (no open request it will answer); watch this prompt for its verdict or a pane notice',
    )
    expect(updates[0]!.text).toBe(NO_OPEN_REQUEST_TEXT)
    const blocks = updates[0]!.blocks as Array<{ type: string; text?: { text: string } }>
    expect(blocks.find((b) => b.type === 'actions')).toBeUndefined()
    expect(updates[0]!.blocks).toEqual([postedRequest(h.stubA), { type: 'section', text: { type: 'mrkdwn', text: NO_OPEN_REQUEST_TEXT } }])
    expectNoMetadata(updates[0]!)
    expect(slackCalls(h.stubB)).toBe(0)

    // The decide attempt is classified by name, not bucketed into 'other'.
    const decided = trail.events.find((e) => e.event === 'cscb.ad_decide.attempted')
    expect(decided!['result_class']).toBe('ErrNoOpenPermissionRequest')
    expect(decided!['decision']).toBe('deny')
    expect('raw_error_message' in decided!).toBe(false)

    // The repaint is recorded under its own non-verdict tag.
    const closure = trail.events.find((e) => e.event === 'cscb.chat_update.attempted')
    expect(closure).toBeDefined()
    expect(closure!['verdict_tag']).toBe('click_handler_no_open_request')
    expect(closure!['triggered_by']).toBe('click_handler')
    expect(closure!['ok']).toBe(true)
    expect(closure!.message_ts).toBe(messageTs)
    expect(closure!.request_token).toBe(TOKEN_A)
    expect(closure!.channel).toBe(CHANNEL_A)

    // Not a verdict: the entry stays tracked and unhandled, so the poller's
    // later closure or fallback rendering may still land on the message.
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)

    // Loud, not silent: exactly one named line, not the generic `decide failed`.
    expect(logs).toHaveLength(1)
    const line = String(logs[0]!.join(' '))
    expect(line).toStartWith(
      `[slack] permission-click: ErrNoOpenPermissionRequest from decide for ${h.instanceA} (request_token=${TOKEN_A})` +
        ' — agent-director refused it (no open request it will answer); the click was not applied: ',
    )
    expect(line).not.toContain('decide failed')
    assertNoLeak({ logs, trail: trail.events, slack: h.stubA.web.callLog })
  })

  test('stale click (no live entry) → decide fires once, no chat.update, one named line, returns true', async () => {
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: errNoOpenPermissionRequest() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_C),
      clickDeps({
        emitTrail: trail.emit,
        log: (...args: unknown[]) => logs.push(args),
      }),
      { channel: CHANNEL_A },
    )

    expect(result).toBe(true)
    expect(decide.calls).toHaveLength(1)
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    expect(trail.events.find((e) => e.event === 'cscb.chat_update.attempted')).toBeUndefined()
    const decided = trail.events.find((e) => e.event === 'cscb.ad_decide.attempted')
    expect(decided!['result_class']).toBe('ErrNoOpenPermissionRequest')
    expect(logs).toHaveLength(1)
    expect(String(logs[0]!.join(' '))).toContain('ErrNoOpenPermissionRequest from decide')
  })
})

// ---------------------------------------------------------------------------
// sibling independence on click
// ---------------------------------------------------------------------------

describe('handlePermissionClick — sibling independence', () => {
  test('two sibling rows seeded; clicking one updates only the clicked entry', async () => {
    await seedTwoSiblings({ tokenA: TOKEN_A, tokenB: TOKEN_B })

    const entryABefore = getLivePermission(h.instanceA, TOKEN_A)
    const entryBBefore = getLivePermission(h.instanceA, TOKEN_B)
    expect(entryABefore).toBeDefined()
    expect(entryBBefore).toBeDefined()
    expect(entryABefore!.messageTs).not.toBe(entryBBefore!.messageTs)
    const tsA = entryABefore!.messageTs
    const tsB = entryBBefore!.messageTs

    // Click sibling A.
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps(),
    )

    // Exactly one decide call, carrying A's token.
    expect(decide.calls).toHaveLength(1)
    expect((decide.calls[0] as DecideParams & { request_token: string }).request_token).toBe(TOKEN_A)

    // Exactly one chat.update — against A's messageTs only.
    const updates = updatesOn(h.stubA)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.ts).toBe(tsA)
    // No update targeted B's messageTs.
    expect(updates.find((u) => u.ts === tsB)).toBeUndefined()

    // A is markHandled; B is untouched.
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(true)
    expect(getLivePermission(h.instanceA, TOKEN_B)?.handled).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Smoke: helper-only stubs reach reasonable round-trip behavior — guard rail
// against accidental regressions in the fixture helpers themselves.
// ---------------------------------------------------------------------------

describe('handlePermissionClick — helper sanity', () => {
  test('cannedGetResultPlural seed yields a getLivePermission entry under the composite key', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A, requestId: 17 })
    const entry = getLivePermission(h.instanceA, TOKEN_A)
    expect(entry).toBeDefined()
    expect(entry?.instanceId).toBe(h.instanceA)
    expect(entry?.requestToken).toBe(TOKEN_A)
    expect(entry?.requestId).toBe(17)
    expect(entry?.handled).toBe(false)
  })

  test('the seed posts through A\'s stub to A\'s destination channel; keys differ from channel IDs', async () => {
    expect(h.personaA.key).not.toBe(CHANNEL_A)
    expect(h.personaB.key).not.toBe(CHANNEL_B)
    expect(h.instanceA).toBe(`cscb_${h.personaA.key}`)
    await seedLiveEntry({ requestToken: TOKEN_A })
    const entry = getLivePermission(h.instanceA, TOKEN_A)!
    expect(entry.personaKey).toBe(h.personaA.key)
    expect(entry.channelId).toBe(CHANNEL_A)
    expect(h.stubA.calls.postMessage).toHaveLength(1)
    expect(h.stubA.calls.postMessage[0]!.channel).toBe(CHANNEL_A)
    expect(slackCalls(h.stubB)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Permission trail — cscb.chat_update.attempted (click-handler-triggered)
// ---------------------------------------------------------------------------

describe('trail events — cscb.chat_update.attempted (click-handler-triggered)', () => {
  test('Allow click → ok=true, verdict_tag=click_handler_allow, triggered_by=click_handler', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const entry = getLivePermission(h.instanceA, TOKEN_A)!
    const trail = makeTrailCapture()
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit }),
    )
    const closure = trail.events.find(e => e.event === 'cscb.chat_update.attempted')
    expect(closure).toBeDefined()
    expect(closure!['verdict_tag']).toBe('click_handler_allow')
    expect(closure!['triggered_by']).toBe('click_handler')
    expect(closure!['ok']).toBe(true)
    // `channel` keeps its meaning: the entry's Slack channel, never the persona key.
    expect(closure!.channel).toBe(CHANNEL_A)
    expect(closure!.channel).not.toBe(h.personaA.key)
    expect(closure!.message_ts).toBe(entry.messageTs)
    expect(typeof closure!['text']).toBe('string')
    expect(Array.isArray(closure!['blocks'])).toBe(true)
    expect(closure!.request_token).toBe(TOKEN_A)
  })

  test('Deny click → ok=true, verdict_tag=click_handler_deny', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const trail = makeTrailCapture()
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('deny', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit }),
    )
    const closure = trail.events.find(e => e.event === 'cscb.chat_update.attempted')
    expect(closure!['verdict_tag']).toBe('click_handler_deny')
    expect(closure!['triggered_by']).toBe('click_handler')
    expect(closure!['ok']).toBe(true)
    expect(closure!.channel).toBe(CHANNEL_A)
  })

  test('request_token correlation: trail event request_token matches decoded action_id', async () => {
    await seedLiveEntry({ requestToken: TOKEN_C })
    const trail = makeTrailCapture()
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_C),
      clickDeps({ emitTrail: trail.emit }),
    )
    const closure = trail.events.find(e => e.event === 'cscb.chat_update.attempted')
    expect(closure!.request_token).toBe(TOKEN_C)
    expect(closure!.instance_id).toBe(h.instanceA)
  })
})

// ---------------------------------------------------------------------------
// Permission trail — cscb.click_handler.invoked
// ---------------------------------------------------------------------------

describe('trail events — cscb.click_handler.invoked', () => {
  const USER = 'U_OPERATOR'

  test('live_pending=true when a LivePermission entry exists at click time', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const entry = getLivePermission(h.instanceA, TOKEN_A)!
    const trail = makeTrailCapture()
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const actionId = encodePermissionActionId('allow', h.instanceA, TOKEN_A)
    await handlePermissionClick(
      actionId,
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A, messageTs: entry.messageTs, user: USER },
    )
    const invoked = trail.events.find(e => e.event === 'cscb.click_handler.invoked')
    expect(invoked).toBeDefined()
    expect(invoked!['live_pending']).toBe(true)
    expect(invoked!['decision']).toBe('allow')
    expect(invoked!.instance_id).toBe(h.instanceA)
    expect(invoked!.request_token).toBe(TOKEN_A)
    // `channel` keeps its meaning: the payload's Slack channel, never the persona key.
    expect(invoked!.channel).toBe(CHANNEL_A)
    expect(invoked!.channel).not.toBe(h.personaA.key)
    expect(invoked!.message_ts).toBe(entry.messageTs)
    expect(invoked!['user']).toBe(USER)
    expect(invoked!['raw_action_id']).toBe(actionId)
  })

  test('live_pending=false when no LivePermission entry exists at click time', async () => {
    // No seed — the live map is empty.
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const trail = makeTrailCapture()
    const actionId = encodePermissionActionId('deny', h.instanceA, TOKEN_A)
    await handlePermissionClick(
      actionId,
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A, messageTs: '0000.0000', user: USER },
    )
    const invoked = trail.events.find(e => e.event === 'cscb.click_handler.invoked')
    expect(invoked).toBeDefined()
    expect(invoked!['live_pending']).toBe(false)
    expect(invoked!['decision']).toBe('deny')
    expect(invoked!.instance_id).toBe(h.instanceA)
    expect(invoked!.request_token).toBe(TOKEN_A)
    expect(invoked!.channel).toBe(CHANNEL_A)
  })

  test('decode failure path does NOT emit cscb.click_handler.invoked', async () => {
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const trail = makeTrailCapture()
    const handled = await handlePermissionClick(
      'foreign_bot_action',
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A, messageTs: '0.0', user: USER },
    )
    expect(handled).toBe(false)
    const invoked = trail.events.find(e => e.event === 'cscb.click_handler.invoked')
    expect(invoked).toBeUndefined()
    // Defense in depth: the decide call must also NOT fire on decode failure.
    expect(decide.calls).toHaveLength(0)
  })

  test('emitted once per call (no duplicate emissions per click)', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const trail = makeTrailCapture()
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )
    const invoked = trail.events.filter(e => e.event === 'cscb.click_handler.invoked')
    expect(invoked).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Permission trail — cscb.ad_decide.attempted
// ---------------------------------------------------------------------------

describe('trail events — cscb.ad_decide.attempted', () => {
  const USER = 'U_OPERATOR'

  test('happy path → result_class="ok" with submitted decision', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const trail = makeTrailCapture()
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )
    const event = trail.events.find(e => e.event === 'cscb.ad_decide.attempted')
    expect(event).toBeDefined()
    expect(event!['result_class']).toBe('ok')
    expect(event!['decision']).toBe('allow')
    expect(event!.instance_id).toBe(h.instanceA)
    expect(event!.request_token).toBe(TOKEN_A)
    expect('raw_error_message' in event!).toBe(false)
  })

  test('happy path → submitted decision recorded for deny', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const trail = makeTrailCapture()
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('deny', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )
    const event = trail.events.find(e => e.event === 'cscb.ad_decide.attempted')
    expect(event!['decision']).toBe('deny')
    expect(event!['result_class']).toBe('ok')
  })

  test('ErrAlreadyDecided → result_class="ErrAlreadyDecided", no raw_error_message', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: errAlreadyDecided() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )
    const event = trail.events.find(e => e.event === 'cscb.ad_decide.attempted')
    expect(event!['result_class']).toBe('ErrAlreadyDecided')
    expect('raw_error_message' in event!).toBe(false)
  })

  test('ErrInvalidFlags → result_class="ErrInvalidFlags", no raw_error_message', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: errInvalidFlags() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit, log: () => { /* swallow */ } }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )
    const event = trail.events.find(e => e.event === 'cscb.ad_decide.attempted')
    expect(event!['result_class']).toBe('ErrInvalidFlags')
    expect('raw_error_message' in event!).toBe(false)
  })

  test('ErrAmbiguousRequest → result_class="ErrAmbiguousRequest", no raw_error_message', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: errAmbiguousRequest() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit, log: () => { /* swallow */ } }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )
    const event = trail.events.find(e => e.event === 'cscb.ad_decide.attempted')
    expect(event!['result_class']).toBe('ErrAmbiguousRequest')
    expect('raw_error_message' in event!).toBe(false)
  })

  test('generic Error → result_class="other" with raw_error_message', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: new Error('network timeout') })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit, log: () => { /* swallow */ } }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )
    const event = trail.events.find(e => e.event === 'cscb.ad_decide.attempted')
    expect(event!['result_class']).toBe('other')
    expect(event!['raw_error_message']).toBe('network timeout')
  })

  test('request_token correlates with click_handler.invoked from ', async () => {
    await seedLiveEntry({ requestToken: TOKEN_B })
    const trail = makeTrailCapture()
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_B),
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )
    const invoked = trail.events.find(e => e.event === 'cscb.click_handler.invoked')
    const decided = trail.events.find(e => e.event === 'cscb.ad_decide.attempted')
    expect(invoked!.request_token).toBe(TOKEN_B)
    expect(decided!.request_token).toBe(TOKEN_B)
    // click_handler.invoked is emitted BEFORE ad_decide.attempted.
    const idxInv = trail.events.indexOf(invoked!)
    const idxDec = trail.events.indexOf(decided!)
    expect(idxInv).toBeLessThan(idxDec)
  })
})

// ---------------------------------------------------------------------------
// decide ErrInvalidFlags makes one
// immediate agent-director version re-check; everything else is unchanged
// ---------------------------------------------------------------------------

describe('handlePermissionClick — decide ErrInvalidFlags version re-check', () => {
  const USER = 'U_OPERATOR'

  /**
   * Install the real runtime re-check (the default `ClickDeps.recheckAdVersion`
   * path, `triggerAdVersionRecheck`) over a stub `resolveSystemBinary` whose
   * every call lands in `calls`. By default the stub answers with the
   * baseline version, so a triggered re-check passes; `outcomes` scripts the
   * stub's answers instead (e.g. a call that never settles). The fake clock
   * moves only when a test advances it, so no timed re-check runs unless a
   * test asks. `resetAdVersionRecheckForTests` in `afterEach` removes it.
   */
  function installCountingRecheck(outcomes?: readonly StubResolveSystemBinaryOutcome[]): {
    calls: Array<object | undefined>
    recheckLogs: string[]
    stops: number[]
    startupErrors: string[]
    clock: FakeClock
  } {
    const calls: Array<object | undefined> = []
    const recheckLogs: string[] = []
    const stops: number[] = []
    const startupErrors: string[] = []
    const clock = createFakeClock()
    const installed = installAdVersionRecheck({
      resolveSystemBinary: makeStubResolveSystemBinary({ calls, outcomes }),
      baselineVersion: CODEX_BOTS_VERSION,
      recordStartupError: (classLabel) => { startupErrors.push(classLabel) },
      stop: (code) => { stops.push(code) },
      log: (line) => { recheckLogs.push(line) },
      clock,
    })
    expect(installed).toBeDefined()
    return { calls, recheckLogs, stops, startupErrors, clock }
  }

  test('ErrInvalidFlags → exactly one re-check; log line, trail result_class, no retry and no render unchanged', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const recheck = installCountingRecheck()
    const trail = makeTrailCapture()
    const decide = makeDecideStub({ throwOn: errInvalidFlags() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit, log: (...args: unknown[]) => logs.push(args) }),
      { channel: CHANNEL_A, messageTs: 'TS', user: USER },
    )

    expect(result).toBe(true)
    // The handler does not wait on the re-check; let it settle (the stub
    // resolve answers on a microtask, the fake clock's time limit never fires)
    // before checking what it did.
    await recheck.clock.flush()
    // Exactly one immediate re-check, through the installed re-check's one call.
    expect(recheck.calls).toHaveLength(1)
    // The re-check passed: nothing stopped, no startup-errors entry.
    expect(recheck.stops).toHaveLength(0)
    expect(recheck.startupErrors).toHaveLength(0)
    // Today's one log line, word for word.
    expect(logs).toEqual([[
      `[slack] permission-click: ErrInvalidFlags from decide for ${h.instanceA} (request_token=${TOKEN_A})`,
    ]])
    // Trail result_class unchanged; no raw message.
    const decided = trail.events.filter(e => e.event === 'cscb.ad_decide.attempted')
    expect(decided).toHaveLength(1)
    expect(decided[0]!['result_class']).toBe('ErrInvalidFlags')
    expect('raw_error_message' in decided[0]!).toBe(false)
    // No retry.
    expect(decide.calls).toHaveLength(1)
    // No render and no markHandled.
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    expect(trail.events.filter(e => e.event === 'cscb.chat_update.attempted')).toHaveLength(0)
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)
  })

  test('ErrInvalidFlags with ClickDeps.recheckAdVersion → the injected trigger runs once, after the log line', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const installed = installCountingRecheck()
    const decide = makeDecideStub({ throwOn: errInvalidFlags() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const order: string[] = []
    const recheckAdVersion: AdVersionRecheckTrigger = async () => {
      order.push('recheck')
      return { kind: RECHECK_OUTCOME_NOT_RUNNING }
    }

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ recheckAdVersion, log: () => { order.push('log') } }),
    )

    expect(result).toBe(true)
    expect(order).toEqual(['log', 'recheck'])
    // The injected trigger replaces the default: the installed re-check is not called.
    expect(installed.calls).toHaveLength(0)
    expect(decide.calls).toHaveLength(1)
  })

  /**
   * Bun's own per-test time limit for the never-settles case. The handler
   * returns within a few ms when it does not wait on the re-check; if it did
   * wait, the awaited call would never settle (the fake clock is not moved
   * until after it returns), and this limit fails the test instead of letting
   * it hang the run. It is the runner's bound, not a timer the test races.
   */
  const NEVER_SETTLES_TEST_LIMIT_MS = 1000

  test('ErrInvalidFlags with a re-check whose call never settles (default path) → the handler still returns true at once (the ack is not held)', async () => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    // The production default: no ClickDeps.recheckAdVersion, so the step
    // triggers the installed re-check, whose one resolve call never settles.
    const recheck = installCountingRecheck([{ never: true }])
    const decide = makeDecideStub({ throwOn: errInvalidFlags() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ log: () => { /* swallow */ } }),
    )

    // The handler returned while the re-check's call is still pending and
    // the clock has not moved: it did not wait on the re-check.
    expect(result).toBe(true)
    expect(recheck.clock.now()).toBe(0)
    expect(recheck.clock.firedCount()).toBe(0)
    expect(recheck.calls).toHaveLength(1)
    expect(recheck.stops).toHaveLength(0)
    expect(decide.calls).toHaveLength(1)

    // The call's time limit on the injected clock ends the hung call: only
    // that limit timer fires (the timed re-check is due later), no second
    // call is made and nothing stops.
    const fired = await recheck.clock.advance(AD_VERSION_RECHECK_TIME_LIMIT_MS)
    expect(fired).toBe(1)
    expect(recheck.calls).toHaveLength(1)
    expect(recheck.stops).toHaveLength(0)
    expect(recheck.startupErrors).toHaveLength(0)
    expect(decide.calls).toHaveLength(1)
  }, { timeout: NEVER_SETTLES_TEST_LIMIT_MS })

  test.each([
    ['ErrAmbiguousRequest', () => errAmbiguousRequest()],
    ['ErrAlreadyDecided', () => errAlreadyDecided()],
    ['ErrRelayFallenBack', () => errRelayFallenBack()],
    ['ErrNoOpenPermissionRequest', () => errNoOpenPermissionRequest()],
    ['a generic AgentDirectorError', () => errGeneric('decide', 'ErrSomethingElse')],
    ['a non-AgentDirectorError', () => new Error('network timeout')],
  ] as Array<[string, () => Error]>)('%s → no re-check', async (_label, build) => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    const recheck = installCountingRecheck()
    const decide = makeDecideStub({ throwOn: build() })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    let injectedCalls = 0

    const result = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ log: () => { /* swallow */ } }),
    )
    // The injected seam must stay silent too.
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({
        recheckAdVersion: async () => { injectedCalls++; return { kind: RECHECK_OUTCOME_NOT_RUNNING } },
        log: () => { /* swallow */ },
      }),
    )

    expect(result).toBe(true)
    expect(recheck.calls).toHaveLength(0)
    expect(injectedCalls).toBe(0)
    expect(decide.calls).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
// component 5 — wrapper outage short-circuit, keyed by persona
// ---------------------------------------------------------------------------

describe('handlePermissionClick — wrapper outage short-circuit', () => {
  test('ErrSystemInstallDisappeared → ad-unreachable flag raised under A\'s key; no per-event logDeps call; returns true', async () => {
    const BINARY = '/usr/local/bin/agent-director'
    const err = new ErrSystemInstallDisappeared('spawn', BINARY)
    const decide = makeDecideStub({ throwOn: err })
    await seedLiveEntry({ requestToken: TOKEN_A })
    const notices: Array<{ key: string; text: string }> = []
    initOutageState({
      getClient: () => decide.client as unknown as Client,
      notify: (key, text) => { notices.push({ key, text }) },
    })
    const logCalls: unknown[][] = []
    const handled = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ log: (...args) => { logCalls.push(args) } }),
      { channel: CHANNEL_A },
    )
    expect(handled).toBe(true)
    // The wrapper raised ad-unreachable under the persona key...
    expect(getOutageFlags(h.personaA.key).has('ad-unreachable')).toBe(true)
    // ...and nothing under the channel ID or the other persona.
    expect(getOutageFlags(CHANNEL_A).size).toBe(0)
    expect(getOutageFlags(h.personaB.key).size).toBe(0)
    // The onset notice is addressed to A's key.
    expect(notices.map((n) => n.key)).toEqual([h.personaA.key])
    // The per-event logDeps branch (ErrInvalidFlags / ErrAmbiguousRequest / generic log)
    // must NOT fire — the ad/tmux short-circuit returns before those branches.
    expect(logCalls).toHaveLength(0)
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(slackCalls(h.stubB)).toBe(0)
  })

  test('carve-out trail entry carries result_class=ErrSystemInstallDisappeared + raw_error_message', async () => {
    const BINARY = '/usr/local/bin/agent-director'
    const err = new ErrSystemInstallDisappeared('spawn', BINARY)
    const decide = makeDecideStub({ throwOn: err })
    await seedLiveEntry({ requestToken: TOKEN_A })
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const trail = makeTrailCapture()
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A },
    )
    // Exactly one cscb.ad_decide.attempted entry should land — the carve-out
    // emits before the early return. result_class names the typed AD error
    // (not the generic 'other' bucket); raw_error_message preserves the
    // forensic context the loud Slack alert can't carry by itself.
    const adDecides = trail.events.filter(e => e['event'] === 'cscb.ad_decide.attempted')
    expect(adDecides).toHaveLength(1)
    expect(adDecides[0]!['result_class']).toBe('ErrSystemInstallDisappeared')
    expect(adDecides[0]!['raw_error_message']).toBe(err.message)
    expect(adDecides[0]!['instance_id']).toBe(h.instanceA)
    expect(adDecides[0]!['request_token']).toBe(TOKEN_A)
    expect(getOutageFlags(h.personaA.key).has('ad-unreachable')).toBe(true)
    expect(getOutageFlags(CHANNEL_A).size).toBe(0)
  })

  test('carve-out trail entry for ErrTmuxNotAvailable: result_class=ErrTmuxNotAvailable + raw_error_message; flag under A\'s key', async () => {
    const ErrTmuxCtor = (await import('agent-director')).ErrTmuxNotAvailable
    const err = new ErrTmuxCtor('spawn', 'ErrTmuxNotAvailable', 'tmux not found on PATH')
    const decide = makeDecideStub({ throwOn: err })
    await seedLiveEntry({ requestToken: TOKEN_A })
    const notices: Array<{ key: string; text: string }> = []
    initOutageState({
      getClient: () => decide.client as unknown as Client,
      notify: (key, text) => { notices.push({ key, text }) },
    })
    const trail = makeTrailCapture()
    await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_A),
      clickDeps({ emitTrail: trail.emit }),
      { channel: CHANNEL_A },
    )
    const adDecides = trail.events.filter(e => e['event'] === 'cscb.ad_decide.attempted')
    expect(adDecides).toHaveLength(1)
    expect(adDecides[0]!['result_class']).toBe('ErrTmuxNotAvailable')
    expect(adDecides[0]!['raw_error_message']).toBe(err.message)
    expect(getOutageFlags(h.personaA.key).has('tmux-unavailable')).toBe(true)
    expect(getOutageFlags(CHANNEL_A).size).toBe(0)
    expect(getOutageFlags(h.personaB.key).size).toBe(0)
    expect(notices.map((n) => n.key)).toEqual([h.personaA.key])
  })
})

// ---------------------------------------------------------------------------
// Unresolvable receiving persona — log and bypass
// ---------------------------------------------------------------------------

describe('handlePermissionClick — log-and-bypass (unresolvable receiving persona)', () => {
  const GHOST_INSTANCE = personaInstanceId('ghost_persona')

  test.each([
    { label: 'no receiving key', instance: 'A', receiving: () => undefined },
    { label: 'an unknown receiving key', instance: 'A', receiving: () => UNKNOWN_KEY },
    {
      label: 'an instance id that maps to no applied persona',
      instance: 'ghost',
      receiving: (actionId: string) => personaKeyFromActionId(actionId),
    },
  ] as const)('$label → 0 decide calls, no Slack call, no outage flag, diagnostic log emitted', async ({ instance, receiving }) => {
    // A live prompt exists on A, and the payload names A's channel: neither
    // is enough to resolve the persona.
    await seedLiveEntry({ requestToken: TOKEN_A })
    const callsA = slackCalls(h.stubA)
    const clientForBefore = h.clients.calls.length
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logLines: string[] = []
    const instanceId = instance === 'A' ? h.instanceA : GHOST_INSTANCE
    const ACTION_ID = encodePermissionActionId('allow', instanceId, TOKEN_A)
    const handled = await handlePermissionClick(
      ACTION_ID,
      clickDeps({
        receivingPersonaKey: receiving(ACTION_ID),
        log: (...args) => { logLines.push(args.map(String).join(' ')) },
      }),
      { channel: CHANNEL_A },
    )
    expect(handled).toBe(true)
    expect(decide.calls).toHaveLength(0)
    // No Slack call through any persona's client.
    expect(slackCalls(h.stubA)).toBe(callsA)
    expect(slackCalls(h.stubB)).toBe(0)
    expect(h.clients.calls.length).toBe(clientForBefore)
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)
    // No orphan outage flag under any key or channel, including '<unknown>'.
    for (const key of [h.personaA.key, h.personaB.key, CHANNEL_A, CHANNEL_B, UNKNOWN_KEY, 'ghost_persona', '<unknown>', 'undefined']) {
      expect(getOutageFlags(key).size).toBe(0)
    }
    // One diagnostic log line carrying the action_id and request_token.
    expect(logLines).toHaveLength(1)
    expect(logLines[0]).toContain(ACTION_ID)
    expect(logLines[0]).toContain(TOKEN_A)
  })
})

describe('handlePermissionClick — no channel anywhere, receiving persona known', () => {
  test('no live entry and no payload channel, received for applied A → exactly one decide with the token, no update, no bypass log line', async () => {
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logs: unknown[][] = []
    const handled = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceA, TOKEN_C),
      clickDeps({ log: (...args) => { logs.push(args) } }),
    )
    expect(handled).toBe(true)
    expect(decide.calls).toEqual([
      { instance_id: h.instanceA, decision: 'allow', request_token: TOKEN_C } as DecideParams & { request_token: string },
    ])
    expect(slackCalls(h.stubA, h.stubB)).toBe(0)
    expect(logs).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Mismatch — a click for B's instance received as A's fails closed (ENG-4)
// ---------------------------------------------------------------------------

describe('handlePermissionClick — instance / receiving persona mismatch (fail closed)', () => {
  test('click for cscb_<B key> delivered as A\'s → not decided, no chat.update, logged naming both keys', async () => {
    await seedLiveEntry({ persona: h.personaB, requestToken: TOKEN_B })
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const trail = makeTrailCapture()
    const logLines: string[] = []
    const handled = await handlePermissionClick(
      encodePermissionActionId('allow', h.instanceB, TOKEN_B),
      clickDeps({
        receivingPersonaKey: h.personaA.key,
        emitTrail: trail.emit,
        log: (...args) => { logLines.push(args.map(String).join(' ')) },
      }),
      { channel: CHANNEL_A },
    )
    expect(handled).toBe(true)
    expect(decide.calls).toHaveLength(0)
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    expect(getLivePermission(h.instanceB, TOKEN_B)?.handled).toBe(false)
    expect(trail.events.find((e) => e.event === 'cscb.ad_decide.attempted')).toBeUndefined()
    expect(trail.events.find((e) => e.event === 'cscb.chat_update.attempted')).toBeUndefined()
    for (const key of [h.personaA.key, h.personaB.key, CHANNEL_A, CHANNEL_B]) {
      expect(getOutageFlags(key).size).toBe(0)
    }
    expect(logLines).toHaveLength(1)
    expect(logLines[0]).toContain(h.personaA.key)
    expect(logLines[0]).toContain(h.personaB.key)
    expect(logLines[0]).toContain(renderPersonaRef(h.personaA.name, h.personaA.key))
    expect(logLines[0]).toContain(TOKEN_B)
  })
})

// ---------------------------------------------------------------------------
// Client unavailable — decide, but no update and no markHandled
// ---------------------------------------------------------------------------

describe('handlePermissionClick — persona client unavailable', () => {
  test.each(['allow', 'deny'] as const)('%s on A\'s live prompt with no client for A → decide once, no chat.update, no markHandled, one log line', async (decision) => {
    await seedLiveEntry({ requestToken: TOKEN_A })
    h.clients.setUnavailable(h.personaA.key)
    const decide = makeDecideStub()
    initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
    const logLines: string[] = []
    const handled = await handlePermissionClick(
      encodePermissionActionId(decision, h.instanceA, TOKEN_A),
      clickDeps({ log: (...args) => { logLines.push(args.map(String).join(' ')) } }),
      { channel: CHANNEL_A },
    )
    expect(handled).toBe(true)
    expect(decide.calls).toHaveLength(1)
    expect(decide.calls[0]).toEqual({
      instance_id: h.instanceA,
      decision,
      request_token: TOKEN_A,
    } as DecideParams & { request_token: string })
    expect(h.clients.calls.at(-1)).toBe(h.personaA.key)
    expect(h.stubA.calls.update).toHaveLength(0)
    expect(h.stubB.calls.update).toHaveLength(0)
    expect(slackCalls(h.stubB)).toBe(0)
    expect(getLivePermission(h.instanceA, TOKEN_A)?.handled).toBe(false)
    expect(logLines).toHaveLength(1)
    expect(logLines[0]).toContain(renderPersonaRef(h.personaA.name, h.personaA.key))
    expect(logLines[0]).toContain(TOKEN_A)
  })
})

test.each(['delivered', 'error'] as const)('eligibility lost while decide awaits suppresses the %s continuation', async outcome => {
  await seedLiveEntry({ requestToken: TOKEN_A })
  let config: import('../src/config.ts').PersonaConfig = makeMultiPersonaConfig([h.personaA, h.personaB], h.dir)
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const decide = makeDecideStub()
  const original = decide.client.decide
  decide.client.decide = async params => { entered(); await held; if (outcome === 'error') throw errNoOpenPermissionRequest(); return original(params) }
  initOutageState({ getClient: () => decide.client as unknown as Client, notify: () => {} })
  const entry = getLivePermission(h.instanceA, TOKEN_A)
  expect(entry).toBeDefined()
  const before = structuredClone(entry!)
  const pending = handlePermissionClick(encodePermissionActionId('allow', h.instanceA, TOKEN_A), clickDeps({ getPersona: key => supportedPersonaFor(config, key) }))
  await started
  config = { ...config, personas: [refusePersona(h.personaA), h.personaB] }
  release()
  expect(await pending).toBe(true)
  expect(updatesOn(h.stubA)).toEqual([])
  expect(getLivePermission(h.instanceA, TOKEN_A)).toEqual(before)
  assertNoLeak({ updates: updatesOn(h.stubA), calls: decide.calls })
})
